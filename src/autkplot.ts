// The four charts, drawn with autk-plot: scatter plot, trips per hour and weekly rhythm (line charts), histogram (bar chart).
// The scatter plot is autk-plot's own. Autark 5 has no line chart with one line per group and no bar chart with overlaid
// groups, so the line charts and the histogram are plots this app registers (`registerPlot`), with the same axes, labels,
// formats and brushes as the built-in ones.
import * as d3 from 'd3';
import { AutkPlot, PlotEvent, PlotStyle, hasRegisteredPlot, registerPlot } from '@urban-toolkit/autk-plot';
import type { AutkDatum, BrushExtent, PlotDrawContext, UnifiedPlotConfig } from '@urban-toolkit/autk-plot';
import { ColorMapDomainStrategy } from '@urban-toolkit/autk-core';
import type { ColorHEX } from '@urban-toolkit/autk-core';
import type { Brush } from './sql';

/** One line or histogram per query: `values` are [x, y] pairs. */
export interface Series { color: string; label: string; values: [number, number][] }

export interface ScatterOptions {
  series: { color: string; points: [number, number][] }[];   // points: [hour of day, attribute]
  yMax: number;
  yLabel: string;
  /** The brushed rectangle, kept across redraws. */
  brush: Brush | null;
  /** Called with the new rectangle, or null when it is cleared. */
  onBrush: (b: Brush | null) => void;
}

export interface HistogramOptions {
  series: Series[];              // values: [bin index, share of the query's trips]
  bins: number;
  width: number;                 // bin width in the attribute's units
  label: string;
}

/**
 * What an overlay callback gets: an empty SVG group behind the lines (it ignores the pointer), the size of the plot area,
 * and the scales of the latest render. Draw into `layer`; it is cleared before each call.
 */
export interface PlotOverlay {
  layer: SVGGElement;
  /** Size of the plot area in pixels (the layer's origin is its top left corner). */
  width: number;
  height: number;
  /** Pixel position of an x rank (buckets are ranked 0, 1, ... in order) and of a y value. */
  x: (rank: number) => number;
  y: (value: number) => number;
  /** The rank of the first bucket not before `key`, or one past the last. */
  rankOf: (key: string) => number;
}

const PER_QUERY = 1500;      // autk-plot draws one SVG circle per row, so fewer points than the canvas version
const queryNames = (n: number) => Array.from({ length: n }, (_, i) => `Query ${String(i + 1).padStart(2, '0')}`);
const point = (properties: Record<string, unknown>) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [0, 0] }, properties });
/** Colors a plot's marks by query, in the queries' own colors. */
const queryColors = (colors: string[]) => ({
  type: 'categorical' as const, colors: colors as ColorHEX[],
  domainSpec: { type: ColorMapDomainStrategy.USER as const, params: queryNames(colors.length) },
});

/**
 * Calls `done` once a brush gesture ends, with its last extent (null when the brush was cleared). autk-plot reports a brush
 * while it moves; the app runs its query only when the pointer is released. Returns a function that stops listening.
 */
function onBrushEnd(plot: AutkPlot, event: PlotEvent.BRUSH | PlotEvent.BRUSH_X, done: (extent: BrushExtent | null) => void): () => void {
  let pending: BrushExtent | null | undefined;
  plot.events.on(event, ({ extent }) => { pending = extent; });
  // d3-brush ends on mouseup, after pointerup: wait for it, so a click that clears the brush is seen too.
  const up = () => setTimeout(() => {
    if (pending === undefined) return;
    const extent = pending;
    pending = undefined;
    done(extent);
  });
  window.addEventListener('pointerup', up);
  return () => window.removeEventListener('pointerup', up);
}
const stopBrush = new WeakMap<HTMLElement, () => void>();
function replace(el: HTMLElement) {
  stopBrush.get(el)?.();
  stopBrush.delete(el);
  el.replaceChildren();
}

let shown: { key: string; plot: AutkPlot } | null = null;

/**
 * One feature per sampled trip, with the query as the color category. The plot is kept between redraws when the sample is
 * unchanged (a brush does not change it), so that the brush box stays on screen.
 */
export function drawScatterAutk(el: HTMLElement, o: ScatterOptions): void {
  const names = queryNames(o.series.length);
  const rows: { h: number; v: number; query: string }[] = o.series.flatMap((s, i) => s.points.slice(0, PER_QUERY).map(([h, v]) => ({ h, v, query: names[i] })));
  const key = JSON.stringify([o.yLabel, o.yMax, o.series.map(s => [s.color, s.points.length, s.points[0]])]);

  if (shown && shown.key === key && el.contains(el.firstChild)) {
    if (o.brush === null && shown.plot.selection.length) shown.plot.setSelection([]);     // "Clear brush"
    return;
  }

  replace(el);
  shown = null;
  if (!rows.length) return;
  PlotStyle.setHighlightColor('#222222');       // a selected mark takes this color, whatever its query's color is
  const plot = new AutkPlot(el, {
    type: 'scatterplot',
    collection: { type: 'FeatureCollection', features: rows.map(point) },
    attributes: { axis: ['h', 'v'], color: 'query' },
    labels: { axis: ['hour of day', o.yLabel], title: ' ' },
    style: { radius: 2, colorMap: queryColors(o.series.map(s => s.color)) },
    width: Math.max(240, el.clientWidth || 380), height: 210,
    margins: { left: 44, right: 10, top: 14, bottom: 40 },
    events: [PlotEvent.BRUSH],
  });
  shown = { key, plot };

  // A brush reports its box in data units; the query runs once the pointer is released.
  stopBrush.set(el, onBrushEnd(plot, PlotEvent.BRUSH, extent => {
    const x = extent?.data?.x, y = extent?.data?.y;
    if (x?.kind !== 'numeric' || y?.kind !== 'numeric') { o.onBrush(null); return; }
    o.onBrush({ h0: x.range[0], h1: x.range[1], v0: y.range[0], v1: y.range[1] });
  }));
}

// ---- Line charts: one line per query ----------------------------------------------------------------------------------

/** The page's overlay of a line chart, and where the latest render can draw it. */
interface LineState { fn?: (o: PlotOverlay) => void; context?: PlotOverlay }
const lineStates = new WeakMap<HTMLElement, LineState>();
const kept = new WeakMap<HTMLElement, string>();

function drawOverlay(state: LineState) {
  if (!state.context) return;
  state.context.layer.replaceChildren();
  state.fn?.(state.context);
}

/** Rows are one per query and bucket (`key`, its `rank`, `value`, the query's `color`); each query is a path. */
function drawLines({ svg, group, rows, width, height, axisX, axisY, format, xTickLabel }: PlotDrawContext) {
  const keys: string[] = [];
  for (const row of rows) keys[Number(row!.rank)] ??= String(row!.key);
  const x = d3.scalePoint(keys, [0, width]);
  const rank = (r: number) => (keys.length > 1 ? (r * width) / (keys.length - 1) : width / 2);
  const y = d3.scaleLinear([0, d3.max(rows, r => Number(r!.value)) || 1], [height, 0]).nice();

  // The page's marks go first, behind the lines.
  const layer = group.append('g').attr('class', 'taxivis-overlay').style('pointer-events', 'none');
  const host = svg.node()?.parentElement;
  const state = host ? lineStates.get(host) : undefined;
  if (state) {
    state.context = { layer: layer.node()!, width, height, x: rank, y, rankOf: key => d3.bisectLeft(keys, key) };
    drawOverlay(state);
  }

  const byQuery = d3.group(rows, r => String(r!.query));
  const line = d3.line<AutkDatum>(r => rank(Number(r!.rank)), r => y(Number(r!.value)));
  for (const series of byQuery.values()) {
    group.append('path').attr('class', 'taxivis-line').attr('d', line(series))
      .attr('fill', 'none').attr('stroke', String(series[0]!.color)).attr('stroke-width', 1.5);
  }
  // Every row is drawn, as context of the lines: a line chart brushes ranges, not points.
  group.selectAll('circle.autkContext').data(rows).join('circle').attr('class', 'autkContext')
    .attr('cx', r => rank(Number(r!.rank))).attr('cy', r => y(Number(r!.value))).attr('r', 0);

  const labelled = xTickLabel ? keys.filter(k => xTickLabel(k) !== '') : keys;
  axisX(d3.axisBottom(x).tickValues(labelled).tickSizeOuter(0).tickFormat(k => (xTickLabel ? xTickLabel(k) : k)));
  axisY(d3.axisLeft(y).ticks(5).tickSizeInner(-width).tickFormat(format(1)));
}

/** One line per series, in the series' colors. */
export function drawLinesAutk(
  el: HTMLElement,
  o: {
    series: { color: string; values: [number, number][] }[];
    /** Bucket key of an x value: the text the brush reports and `xTickLabel` reads. Keys sort in x order. */
    key: (x: number) => string;
    labels: [string, string]; height: number; bottom: number;
    /** Brushing along x calls this with the range's first and last bucket keys; the chart then has a brush. */
    onRange?: (from: string, to: string) => void;
    /** Tick text from a bucket key; an empty string leaves the tick out. */
    xTickLabel: (key: string) => string;
    /** Draws the page's own marks (a shaded window) behind the lines. Called on every render, even when the chart is kept. */
    overlay?: (o: PlotOverlay) => void;
  },
): void {
  if (!hasRegisteredPlot('taxivis-lines')) registerPlot({ name: 'taxivis-lines', draw: drawLines, topK: false });
  // As with the scatter plot, a chart whose data did not change is kept, so its brush box stays on screen.
  const key = JSON.stringify([o.labels, o.series.map(s => [s.color, s.values.length, s.values[0], s.values[s.values.length - 1]])]);
  const old = lineStates.get(el);
  if (kept.get(el) === key && el.firstChild && old) { old.fn = o.overlay; drawOverlay(old); return; }
  kept.set(el, key);
  replace(el);
  const names = queryNames(o.series.length);
  if (!o.series.some(s => s.values.length)) return;
  lineStates.set(el, { fn: o.overlay });
  const config: UnifiedPlotConfig = {
    type: 'registered', plot: 'taxivis-lines',
    collection: {
      type: 'FeatureCollection',
      features: o.series.flatMap((s, i) => s.values.map(([x, value], rank) => point({ key: o.key(x), rank, value, query: names[i], color: s.color }))),
    },
    attributes: { axis: ['key', 'value'] },
    labels: { axis: o.labels, title: ' ' },
    ticks: { x: { label: o.xTickLabel } },
    width: Math.max(240, el.clientWidth || 380), height: o.height,
    margins: { left: 46, right: 10, top: 10, bottom: o.bottom },
    events: o.onRange ? [PlotEvent.BRUSH_X] : [],
  };
  const plot = new AutkPlot(el, config);
  const onRange = o.onRange;
  if (onRange) {
    stopBrush.set(el, onBrushEnd(plot, PlotEvent.BRUSH_X, extent => {
      const x = extent?.data?.x;
      if (x?.kind === 'categorical' && x.keys.length) onRange(x.keys[0], x.keys[x.keys.length - 1]);
    }));
  }
}

// ---- Histogram: one translucent bar per bin and query, overlaid -------------------------------------------------------

/** Rows are one per query and bin (`bin`, `share`); the plot colors them by query. */
function drawHistogram({ group, rows, width, height, axisX, axisY, format, xTickLabel }: PlotDrawContext) {
  const bins = Array.from(new Set(rows.map(r => String(r!.bin))));
  const x = d3.scaleBand(bins, [0, width]).padding(0);
  const y = d3.scaleLinear([0, d3.max(rows, r => Number(r!.share)) || 1], [height, 0]).nice();
  group.selectAll('rect.autkMark').data(rows).join('rect').attr('class', 'autkMark')
    .attr('x', r => x(String(r!.bin))!).attr('width', x.bandwidth())
    .attr('y', r => y(Number(r!.share))).attr('height', r => height - y(Number(r!.share)));
  const labelled = xTickLabel ? bins.filter(b => xTickLabel(b) !== '') : bins;
  axisX(d3.axisBottom(x).tickValues(labelled).tickSizeOuter(0).tickFormat(b => (xTickLabel ? xTickLabel(b) : b)));
  axisY(d3.axisLeft(y).ticks(4).tickSizeInner(-width).tickFormat(format(1)));
}

/** The histogram, as shares of each query's trips. The bins come from SQL, so there is no transform. */
export function drawHistogramAutk(el: HTMLElement, o: HistogramOptions): void {
  if (!hasRegisteredPlot('taxivis-histogram')) {
    registerPlot({ name: 'taxivis-histogram', draw: drawHistogram, topK: false, markStyle: () => ({ 'fill-opacity': 0.45 }) });
  }
  replace(el);
  const names = queryNames(o.series.length);
  if (!o.series.some(s => s.values.length)) return;
  const features = o.series.flatMap((s, i) => {
    const share = new Map(s.values);
    return Array.from({ length: o.bins }, (_, bin) => point({ bin: String(bin), share: share.get(bin) ?? 0, query: names[i] }));
  });
  const every = Math.max(1, Math.round(o.bins / 6 / 5) * 5);      // about six labeled ticks, on round bins
  new AutkPlot(el, {
    type: 'registered', plot: 'taxivis-histogram',
    collection: { type: 'FeatureCollection', features },
    attributes: { axis: ['bin', 'share'], color: 'query' },
    labels: { axis: [o.label, 'share of trips'], title: ' ' },
    style: { colorMap: queryColors(o.series.map(s => s.color)) },
    ticks: { x: { label: key => (Number(key) % every === 0 ? String(+(Number(key) * o.width).toFixed(2)) : '') }, y: { format: '.0%' } },
    width: Math.max(240, el.clientWidth || 380), height: 150,
    margins: { left: 46, right: 10, top: 10, bottom: 40 },
  });
}
