// Small multiples (TaxiVis's time-space exploration): one small map per day of the active query's time, or one per query,
// side by side over the map, with one line per map in a chart of trips by hour of the day. Every map uses the same color
// scale, so an empty map (a storm, a blackout) is really empty. The maps cover what the big map shows when they are drawn.
import * as d3 from 'd3';
import { HEAT_RAMP, MANHATTAN } from './config';
import { $, S, Split, fmt, hooks, mult, setStatus } from './state';
import { MAX_SLICES, Slice, runMultiples } from './engine';
import { drawLinesAutk } from './autkplot';
import { lonLatToMerc } from './proj';
import type { Grid } from './sql';
import type { Geometry, Position } from 'geojson';

const RES = 120;                          // cells along the longer side of a small map
/** Colors of the days. Blue and orange are kept, since the small maps show no dots. */
const DAY_COLORS = [...d3.schemeTableau10, ...d3.schemeDark2];

let latest = 0;

/** The part of the plane (EPSG:3395) the big map shows, or Manhattan when that cannot be read. */
function viewExtent(): [number, number, number, number] {
  const c = S.map.canvas, w = c.clientWidth, h = c.clientHeight;
  const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => S.map.screenToLonLat(x, y));
  if (w > 0 && h > 0 && corners.every(Boolean)) {
    const pts = corners.map(p => lonLatToMerc(p![0], p![1]));
    return [d3.min(pts, p => p[0])!, d3.min(pts, p => p[1])!, d3.max(pts, p => p[0])!, d3.max(pts, p => p[1])!];
  }
  const [x0, y0] = lonLatToMerc(MANHATTAN[0], MANHATTAN[1]), [x1, y1] = lonLatToMerc(MANHATTAN[2], MANHATTAN[3]);
  return [x0, y0, x1, y1];
}

/** Show the panel, and its buttons, as `S.split` says. */
export function syncSplit() {
  $('#multiples').hidden = S.split === 'off';
  $('#open-multiples').setAttribute('aria-pressed', String(S.split !== 'off'));
  for (const b of document.querySelectorAll<HTMLButtonElement>('#mm-split button')) b.setAttribute('aria-pressed', String(b.dataset.split === S.split));
}

/** Open or close the panel, or change what it splits by. */
export function setSplit(split: Split) {
  S.split = split;
  syncSplit();
  if (split === 'off') latest++;      // drop an answer still on its way
  hooks.refresh();
}

/** Redraw the small multiples for the current queries; called after every refresh while the panel is open. */
export async function renderMultiples() {
  if (S.split === 'off') return;
  const mine = ++latest;
  const [x0, y0, x1, y1] = viewExtent();
  const size = Math.max(x1 - x0, y1 - y0) / RES;
  const grid: Grid = { x0, y0, cw: size, ch: size, res: RES };
  const nx = Math.ceil((x1 - x0) / size), ny = Math.ceil((y1 - y0) / size);
  const out = await runMultiples(S.split, grid, DAY_COLORS, () => mine !== latest);
  if (!out || mine !== latest) return;
  const { slices, more } = out;

  const m = mult();
  const max = d3.max(slices, s => d3.max(s.cells, c => c[2])) ?? 1;
  const box = $('#mm-grid');
  box.replaceChildren(...slices.map(s => tile(s, grid, nx, ny, max, m)));
  const note = !slices.length ? 'No trips in this selection.'
    : S.split === 'day' && slices.length === 1 ? 'One day only: widen the window of the active query (for example "Whole dataset") to compare days. Add a recurrent selection (for example Mondays) to compare those days only.'
    : '';
  $('#mm-note').textContent = [note, more ? `Showing the first ${MAX_SLICES}; ${more} more left out.` : ''].filter(Boolean).join(' ');
  $('#mm-what').textContent = S.split === 'day'
    ? 'One map per day of the active query, in the time it selects.'
    : 'One map per query, each in its own time.';
  drawLinesAutk($('#mm-lines'), {
    series: slices.map(s => ({ color: s.color, values: s.profile.map((n, h) => [h, n * m] as [number, number]) })),
    key: h => String(h).padStart(2, '0'),
    labels: ['hour of the day', 'trips'], height: 150, bottom: 36,
    xTickLabel: k => (Number(k) % 3 === 0 ? `${Number(k)}h` : ''),
  });
  if (slices.length) setStatus(`${$('#status').textContent} · ${slices.length} small map${slices.length > 1 ? 's' : ''}`);
}

/** One small map: a light background, the neighborhoods' outlines, the density cells, and a label. */
function tile(s: Slice, g: Grid, nx: number, ny: number, max: number, m: number): HTMLElement {
  const fig = document.createElement('figure');
  const cap = document.createElement('figcaption');
  const sw = document.createElement('i');
  sw.style.background = s.color;
  const name = document.createElement('span');
  name.textContent = s.label;
  const n = document.createElement('span');
  n.className = 'n';
  n.textContent = `${fmt(s.count * m)} trips${S.estimate ? ' (est.)' : ''}`;
  cap.append(sw, name, n);

  const canvas = document.createElement('canvas');
  const scale = 2;                        // cell pixels, for a crisp map on high-density screens
  canvas.width = nx * scale; canvas.height = ny * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f4f4f1';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const [i, j, c] of s.cells) {
    if (i >= nx || j >= ny) continue;
    ctx.fillStyle = HEAT_RAMP(0.12 + 0.88 * Math.sqrt(c / max));
    ctx.fillRect(i * scale, (ny - 1 - j) * scale, scale, scale);     // j counts from the south
  }
  ctx.strokeStyle = 'rgba(0,0,0,0.25)';
  ctx.lineWidth = 0.6;
  const px = (p: Position) => {
    const [x, y] = lonLatToMerc(p[0], p[1]);
    return [((x - g.x0) / g.cw) * scale, canvas.height - ((y - g.y0) / g.ch) * scale];
  };
  for (const f of S.rawHoods.features) for (const ring of rings(f.geometry)) {
    ctx.beginPath();
    ring.forEach((p, k) => { const [x, y] = px(p); if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.stroke();
  }
  fig.append(cap, canvas);
  return fig;
}

function rings(g: Geometry | null): Position[][] {
  if (!g) return [];
  if (g.type === 'Polygon') return g.coordinates;
  if (g.type === 'MultiPolygon') return g.coordinates.flat();
  return [];
}
