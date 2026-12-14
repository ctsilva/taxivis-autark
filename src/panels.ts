// The sidebar: the query list, the controls for what a query reads and how trips show, the legend, the drawing tools, and
// the four charts. Each `render...` rebuilds one part from the state.
import * as d3 from 'd3';
import { BASEMAPS, Basemap, DROPOFF_COLOR, HEAT_RAMP, PICKUP_COLOR, POINT_LIMIT } from './config';
import { $, End, S, Show, activeQuery, fmt, hooks, mult, queries, timeOf } from './state';
import { hoodClasses, hoodCounts, setBasemap } from './mapview';
import { DAY_NAMES, recurrentBands, runs, setWindow } from './timecard';
import { ATTRS, Query, Recurrence, Role, TimeWindow, isEmpty, isRecurrent } from './sql';
import { Series, drawHistogramAutk, drawLinesAutk, drawScatterAutk } from './autkplot';
import type { PlotOverlay } from './autkplot';
import type { DrawTool } from '@urban-toolkit/autk-map';

export function render() {
  renderQueries();
  renderHoodTop();
  if (S.showMode === 'hoods') renderLegend();      // the classes change with the counts
  const series: Series[] = S.last.map(r => ({ color: r.color, label: r.label, values: r.series }));
  const { win, rec } = timeOf();
  const windows = queries.filter(q => !isEmpty(q)).map(q => ({ color: q.sel.color, start: q.win.start, end: q.win.end, active: q.id === S.activeId }));
  const m = mult();
  const mean = S.measure !== 'count' ? ATTRS[S.measure] : undefined;
  $('#series-heading').textContent = mean ? `Mean ${lowerFirst(mean.label)}, per hour` : 'Trips per hour';
  // Every hour of the dataset. A count is zero where a query has no trips, so that gaps show on the axis; a mean has no
  // value there, and the line breaks.
  const hours = Array.from({ length: Math.round((S.domain[1] - S.domain[0]) / 3600) }, (_, i) => S.domain[0] + i * 3600);
  drawLinesAutk($('#series'), {
    series: series.map(x => {
      const by = new Map(x.values);
      return { color: x.color, values: hours.map(t => [t, mean ? (by.get(t) ?? NaN) : (by.get(t) ?? 0) * m] as [number, number]) };
    }),
    key: wallIso,
    labels: ['time', mean ? `mean ${lowerFirst(mean.label)}` : 'trips per hour'], height: 190, bottom: 56,
    xTickLabel: dayTicks(hours.length / 24),
    overlay: seriesOverlay(win, windows),
    // the bucket keys are wall-clock timestamps; the window runs from the first hour's start to the last hour's end
    onRange: (from, to) => setWindow(Math.floor(Date.parse(from + 'Z') / 1000 / 3600) * 3600, Math.floor(Date.parse(to + 'Z') / 1000 / 3600) * 3600 + 3600),
  });
  drawLinesAutk($('#weekly'), {
    series: S.last.map(r => {
      const by = new Map(r.weekly);
      return { color: r.color, values: Array.from({ length: 168 }, (_, w) => [w, (by.get(w) ?? 0) * m] as [number, number]) };
    }),
    key: w => String(w).padStart(3, '0'),
    labels: ['day of the week', 'trips'], height: 150, bottom: 40,
    xTickLabel: k => (Number(k) % 24 === 12 ? DAY_NAMES[Math.floor(Number(k) / 24)] : ''),
    overlay: weeklyOverlay(isRecurrent(rec) ? Array.from({ length: 168 }, (_, i) => rec.days[Math.floor(i / 24)] && rec.hours[i % 24]) : null),
  });
  const a = ATTRS[S.attr];
  const hs: Series[] = S.last.map(r => {
    const total = d3.sum(r.hist, h => h[1]) || 1;
    return { color: r.color, label: r.label, values: r.hist.map(([bin, n]) => [bin, n / total] as [number, number]) };
  });
  drawHistogramAutk($('#histogram'), { series: hs, bins: a.bins, width: a.width, label: a.label });
  $('#scatter-heading').textContent = `Time of day and ${a.label.toLowerCase()}`;
  $<HTMLButtonElement>('#clear-brush').disabled = S.brush === null;
  const target = activeQuery();
  const toRange = $<HTMLButtonElement>('#brush-to-range');
  toRange.disabled = S.brush === null || !target || isEmpty(target);
  toRange.textContent = target && !isEmpty(target) ? `Keep as a range of query ${queries.indexOf(target) + 1}` : 'Keep as a range';
  $('#brush-note').textContent = S.brush
    ? `Focused on trips from ${S.brush.h0.toFixed(1)} to ${S.brush.h1.toFixed(1)} h with ${a.label.toLowerCase()} ${d3.format('~s')(S.brush.v0)} to ${d3.format('~s')(S.brush.v1)}.`
    : 'No brush: the plot shows every trip in the queries.';
  drawScatterAutk($('#scatter'), {
    series: S.last.map(r => ({ color: r.color, points: r.scatter })), yMax: a.max, yLabel: a.label, brush: S.brush,
    onBrush: b => { S.brush = b; hooks.refresh(); },
  });
}

const wallIso = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 19);
const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);

/** Labels the midnight of about eight days of the hourly series ("Jan 8"); other hours get no tick. */
function dayTicks(days: number) {
  const every = Math.max(1, Math.ceil(days / 8));
  return (key: string) => {
    if (!key.endsWith('T00:00:00')) return '';
    const day = Math.floor(Date.parse(key + 'Z') / 86400000);
    return day % every === 0 ? dateText(day * 86400) : '';
  };
}

/** Behind the autk-plot time series: the active window, the stretches a recurrent selection keeps, and every query's window as a bar. */
function seriesOverlay(win: TimeWindow, windows: { color: string; start: number; end: number; active: boolean }[]) {
  return (o: PlotOverlay) => {
    const g = d3.select(o.layer);
    const span = (a: number, b: number) => {
      const x0 = o.x(o.rankOf(wallIso(a))), x1 = o.x(o.rankOf(wallIso(b)));
      return { x: x0, width: Math.max(1.5, x1 - x0) };
    };
    const rect = (cls: string, a: number, b: number, y: number, h: number) => {
      const r = span(a, b);
      return g.append('rect').attr('class', cls).attr('x', r.x).attr('width', r.width).attr('y', y).attr('height', h);
    };
    rect('window', win.start, win.end, 0, o.height);
    for (const [a, b] of recurrentBands()) rect('band', a, b, 0, o.height);
    windows.forEach((q, i) => rect('qwindow', q.start, q.end, i * 4, q.active ? 4 : 2.5).attr('fill', q.color));
  };
}

/** Behind the autk-plot weekly chart: the cells a recurrent selection keeps. x positions are the hours of the week. */
function weeklyOverlay(cells: boolean[] | null) {
  return (o: PlotOverlay) => {
    const g = d3.select(o.layer);
    cells?.forEach((on, i) => {
      if (on) g.append('rect').attr('class', 'band').attr('x', o.x(i - 0.5)).attr('width', o.x(1) - o.x(0)).attr('y', 0).attr('height', o.height);
    });
  };
}

export const dateText = (sec: number) => d3.utcFormat('%b %-d')(new Date(sec * 1000));
/** "Jan 8 to Jan 9, weekdays, 7h-9h" */
export function timeText(q: { win: TimeWindow; rec: Recurrence }): string {
  const { win, rec } = q;
  const lastDay = win.end - 1;
  const span = dateText(win.start) === dateText(lastDay) ? dateText(win.start) : `${dateText(win.start)} to ${dateText(lastDay)}`;
  const parts = [span];
  if (isRecurrent(rec)) {
    if (!rec.days.every(Boolean)) parts.push(runs(rec.days, i => DAY_NAMES[i]));
    if (!rec.hours.every(Boolean)) parts.push(runs(rec.hours, i => `${i}h`));
  }
  return parts.join(', ');
}

/** "fare $10 to $50" */
export function rangeText(key: string, [lo, hi]: [number, number]): string {
  const name = lowerFirst(ATTRS[key].label.replace(/ \(.*\)$/, ''));
  const v = (x: number) => String(+x.toFixed(2));
  if (lo <= -RANGE_MAX) return `${name} at most ${v(hi)}`;
  if (hi >= RANGE_MAX) return `${name} at least ${v(lo)}`;
  return `${name} ${v(lo)} to ${v(hi)}`;
}

export function renderQueries() {
  renderRanges();
  const el = $('#queries');
  if (!queries.length) {
    el.innerHTML = '<div class="empty">No query yet: showing all trips. Double-click a neighborhood to start one.</div>';
    return;
  }
  const roleText: Record<Role, string> = { pickup: 'Pickups in', dropoff: 'Dropoffs in', both: 'Trips starting or ending in' };
  el.innerHTML = queries.map((q, i) => {
    const hoodNamesOf = q.sel.places.flatMap(pl => (pl.kind === 'feature' ? [S.hoodNames[Number(pl.id) - 1] ?? `#${pl.id}`] : []));
    const polys = q.sel.places.filter(pl => pl.kind === 'region').length;
    const named = hoodNamesOf.length ? `${hoodNamesOf.slice(0, 3).join(', ')}${hoodNamesOf.length > 3 ? ` and ${hoodNamesOf.length - 3} more` : ''}` : '';
    const bits = [named, polys ? `${polys} drawn region${polys > 1 ? 's' : ''}` : ''].filter(Boolean).join(' + ');
    const flows = q.sel.flows.length ? `${q.sel.flows.length} arrow${q.sel.flows.length > 1 ? 's' : ''} (start region to end region)` : '';
    const ranges = Object.entries(q.ranges ?? {}).map(([k, r]) => rangeText(k, r)).join(', ');
    const places = isEmpty(q) ? 'Double-click a neighborhood, or draw a region or an arrow'
      : [bits ? `${roleText[q.role]}: ${bits}` : '', flows, ranges ? `only ${ranges}` : ''].filter(Boolean).join(' · ');
    const count = q.count === undefined || isEmpty(q) ? '' : `${fmt(q.count * mult())} trips${S.estimate ? ' (est.)' : ''}`;
    return `<div class="query${q.id === S.activeId ? ' active' : ''}" data-id="${q.id}">
      <span class="swatch" style="background:${q.sel.color}"></span><span class="name">Query ${i + 1}</span>
      <span class="count">${count} <button class="x" data-remove="${q.id}" title="Remove this query">&times;</button></span>
      <span class="places">${places}</span><span class="when">${timeText(q)}</span></div>`;
  }).join('');
}

export function renderBasemapButtons() {
  const el = $('#basemap');
  el.replaceChildren(...(Object.keys(BASEMAPS) as Basemap[]).map(name => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = BASEMAPS[name].label; b.setAttribute('aria-pressed', String(name === S.basemap));
    b.addEventListener('click', () => setBasemap(name));
    return b;
  }));
}

export function renderLegend() {
  const stops = d3.range(0, 1.01, 0.25).map(t => `${HEAT_RAMP(0.12 + 0.88 * t)} ${t * 100}%`).join(', ');
  const ramp = `fewer <i class="ramp" style="background:linear-gradient(90deg, ${stops})"></i> more trips`;
  $('#legend').innerHTML = S.showMode === 'hoods'
    ? `<span>trips ${S.hoodEnd === 'pickup' ? 'starting' : 'ending'} in each neighborhood${S.estimate ? ' (est.)' : ''}:</span>${classLegend()}`
    : `<span><i class="dot" style="background:${PICKUP_COLOR}"></i> pickup</span>
    <span><i class="dot" style="background:${DROPOFF_COLOR}"></i> dropoff</span>
    <span class="ramp-label">heat map: ${ramp}</span>`;
}

/** The neighborhood map's classes as swatches with their count ranges ("1-12", ..., "450+"). */
function classLegend(): string {
  const { lows, colors } = hoodClasses;
  if (!lows.length) return '<span>none</span>';
  const m = mult(), f = (n: number) => fmt(n * m);
  return lows.map((lo, k) => {
    const next = lows[k + 1];
    const text = next === undefined ? `${f(lo)}+` : next - 1 > lo ? `${f(lo)}–${f(next - 1)}` : f(lo);
    return `<span class="class"><i class="sw" style="background:${colors[k]}"></i>${text}</span>`;
  }).join('');
}

/** With the neighborhood map: where to count trips, and the busiest neighborhoods with their counts. */
export function renderHoodTop() {
  const el = $('#hood-top');
  el.hidden = S.showMode !== 'hoods';
  if (el.hidden) return;
  const seg = segment<End>([['dropoff', 'Where trips end'], ['pickup', 'Where trips start']], S.hoodEnd, v => { S.hoodEnd = v; renderLegend(); hooks.refresh(); });
  const top = [...hoodCounts].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const total = d3.sum(hoodCounts.values()) || 1;
  const list = document.createElement('ol');
  list.className = 'hood-list';
  for (const [h, n] of top) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = S.hoodNames[h - 1] ?? `#${h}`;
    const v = document.createElement('span');
    v.className = 'n';
    v.textContent = `${fmt(n * mult())} · ${(100 * n / total).toFixed(1)}%`;
    li.append(name, v);
    list.append(li);
  }
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = top.length
    ? 'Busiest neighborhoods, all queries together, with their share of the trips counted. Hover a neighborhood on the map for its count.'
    : 'No trips in a neighborhood.';
  el.replaceChildren(seg, hint, list);
}

/** A row of toggle buttons, one pressed. */
function segment<T extends string>(opts: [T, string][], current: T, choose: (v: T) => void): HTMLElement {
  const seg = document.createElement('div');
  seg.className = 'seg';
  for (const [value, label] of opts) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.setAttribute('aria-pressed', String(value === current));
    b.addEventListener('click', () => choose(value));
    seg.appendChild(b);
  }
  return seg;
}

/**
 * The attribute ranges of the active query: for each attribute, the smallest and largest value a trip may have. An empty
 * field means no limit on that side.
 */
export function renderRanges() {
  const q = activeQuery();
  const usable = !!q && !isEmpty(q);
  $('#ranges-title').textContent = usable ? `Attributes of query ${queries.indexOf(q!) + 1}` : 'Attributes';
  $('#ranges-swatch').style.background = usable ? q!.sel.color : 'transparent';
  const el = $('#ranges');
  if (!usable) {
    el.innerHTML = '<p class="hint">Make a query first; its attribute ranges then keep only the trips within them.</p>';
    return;
  }
  el.replaceChildren(...Object.entries(ATTRS).map(([k, a]) => {
    const row = document.createElement('div');
    row.className = 'range-row';
    const r = q!.ranges?.[k];
    const label = document.createElement('span');
    label.textContent = a.label;
    const input = (side: 0 | 1) => {
      const i = document.createElement('input');
      i.type = 'number'; i.step = 'any'; i.dataset.attr = k; i.dataset.side = String(side);
      i.placeholder = side ? 'max' : 'min';
      i.value = r && Math.abs(r[side]) < RANGE_MAX ? String(r[side]) : '';
      i.setAttribute('aria-label', `${a.label}, ${side ? 'largest' : 'smallest'} value`);
      return i;
    };
    row.append(label, input(0), input(1));
    return row;
  }));
}

/** A side of a range with no limit is stored as -RANGE_MAX or RANGE_MAX. */
export const RANGE_MAX = 1e9;

/** Set (or with two empty sides, drop) one attribute range of the active query, from its row of fields. */
export function readRange(attr: string) {
  const q = activeQuery();
  if (!q) return;
  const field = (side: number) => $<HTMLInputElement>(`#ranges input[data-attr="${attr}"][data-side="${side}"]`).value.trim();
  const lo = field(0), hi = field(1);
  const ranges = { ...(q.ranges ?? {}) };
  if (lo === '' && hi === '') delete ranges[attr];
  else {
    const a = lo === '' ? -RANGE_MAX : Number(lo), b = hi === '' ? RANGE_MAX : Number(hi);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) { renderRanges(); return; }
    ranges[attr] = [a, b];
  }
  q.ranges = Object.keys(ranges).length ? ranges : undefined;
  hooks.refresh();
}

export function renderShow() {
  const opts: [Show, string][] = [['auto', 'Auto'], ['points', 'Dots'], ['heat', 'Heat map'], ['hoods', 'Neighborhoods']];
  const seg = document.createElement('div');
  seg.className = 'seg';
  for (const [value, label] of opts) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.setAttribute('aria-pressed', String(value === S.showMode));
    b.title = value === 'auto' ? `Dots for up to ${fmt(POINT_LIMIT)} trips, a heat map for more`
      : value === 'hoods' ? 'Color each neighborhood by the number of trips that start or end in it' : '';
    b.addEventListener('click', () => { S.showMode = value; renderShow(); renderLegend(); hooks.refresh(); });
    seg.appendChild(b);
  }
  const label = document.createElement('span');
  label.className = 'label'; label.textContent = 'Show trips as';
  $('#show').replaceChildren(label, seg);
}

export function renderRole() {
  const el = $('#role');
  const opts: [Role, string][] = [['pickup', 'Pickups'], ['dropoff', 'Dropoffs'], ['both', 'Either end']];
  const seg = document.createElement('div');
  seg.className = 'seg';
  for (const [value, label] of opts) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.setAttribute('aria-pressed', String(value === S.role));
    b.addEventListener('click', () => {
      S.role = value;
      const q = activeQuery();
      if (q) q.role = value;
      renderRole();
      if (q && !isEmpty(q)) hooks.refresh(); else renderQueries();
    });
    seg.appendChild(b);
  }
  el.replaceChildren(seg);
}

export const TOOLS: [DrawTool, string, string][] = [
  ['none', 'Pick', 'Double-click a neighborhood to make it a query (again to remove it). Shift adds to the active query. Drag to pan, scroll to zoom.'],
  ['polygon', 'Polygon', 'Click to place corners; double-click, Enter or the first corner closes it: a new query. Shift adds to the active query. Esc cancels.'],
  ['rectangle', 'Rectangle', 'Drag a rectangle: a new query, in the next color. Shift adds to the active query.'],
  ['arrow', 'Arrow', 'Drag from inside a place (a neighborhood or any region you drew) to inside another: trips from the first to the second, as a new query.'],
];

export function renderTools() {
  const current = S.drawer.tool;
  $('#tools').replaceChildren(...TOOLS.map(([tool, label]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.setAttribute('aria-pressed', String(tool === current));
    b.addEventListener('click', () => { S.drawer.setTool(tool); renderTools(); });
    return b;
  }));
  $('#tool-hint').textContent = TOOLS.find(t => t[0] === current)![2];
}
