// What the page remembers, in one place. Everything that changes while you use it lives in `S`, `queries` and `tpl`;
// the other modules read and write these and then call `hooks.refresh()` to redraw. Nothing here touches the DOM
// (except `setStatus`).
import * as d3 from 'd3';
import { AutkMap } from '@urban-toolkit/autk-map';
import { AutkDb } from '@urban-toolkit/autk-db';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { Basemap, NY_WALL, PALETTE, gray } from './config';
import { Brush, Grid, Measure, Query, Recurrence, Role, TimeWindow, cloneRec } from './sql';
import { RegionDrawer } from '@urban-toolkit/autk-map';
import { NamedSelection } from '@urban-toolkit/autk-core';

export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

export interface Meta { file: string; rate: number; scale: number; rows: number; start: string; end: string }
export interface Dataset { id: string; label: string; title: string; meta: string; window: [string, string] }
export type Show = 'auto' | 'points' | 'heat' | 'hoods';
export type End = 'pickup' | 'dropoff';
/** Small multiples: none, one map per day of the active query's time, or one map per query. */
export type Split = 'off' | 'day' | 'query';
export type TimeSel = { win: TimeWindow; rec: Recurrence };

/** What one query answers, ready to draw (src/engine.ts). */
export interface Result {
  q: (Query & { count?: number }) | null; label: string; color: string; count: number;
  series: [number, number][]; weekly: [number, number][]; hist: [number, number][]; points: [number, number, number][];
  scatter: [number, number][]; heat: [number, number, number][] | null;
  /** Trips per neighborhood id, when the map shows neighborhoods (`S.showMode === 'hoods'`). */
  hoods: [number, number][] | null;
}

export const queries: (Query & { count?: number })[] = [];

/**
 * Time belongs to each query: a window and a recurrent selection inside it. `tpl` is what a new query starts with (the
 * latest time edited) and the time of "All trips" when there is no query. The Time card edits the active query's time.
 */
// The window starts as January 8 and is replaced by the dataset's own default at startup (main.ts).
export const tpl: TimeSel = {
  win: { start: NY_WALL(2013, 1, 8), end: NY_WALL(2013, 1, 9) },  rec: { days: Array(7).fill(true), hours: Array(24).fill(true) },
};

export const S = {
  // data
  datasets: [] as Dataset[],
  dataset: undefined as unknown as Dataset,   // the one loaded; the page reloads to change it
  meta: { file: '', rate: 0.1, scale: 10, rows: 0, start: '2013-01-01', end: '2013-02-01' } as Meta,
  domain: [NY_WALL(2013, 1, 1), NY_WALL(2013, 2, 1)] as [number, number],
  hoodNames: [] as string[],                                  // neighborhood id - 1 -> name
  // what the person chose
  activeId: 0,
  nextId: 1,
  role: 'pickup' as Role,
  attr: 'duration',
  basemap: 'gray' as Basemap,
  estimate: false,
  showMode: 'auto' as Show,       // trips as dots, as a heat map, dots up to POINT_LIMIT and a heat map above, or neighborhoods
  hoodEnd: 'dropoff' as End,      // with neighborhoods: count trips where they end (where people go) or start
  measure: 'count' as Measure,    // the time series: trips per hour, or the mean of an attribute
  split: 'off' as Split,          // small multiples
  brush: null as Brush | null,    // a box on the scatter plot that focuses every other view
  stepSeconds: 86400,             // how far the time arrows move the window
  shiftDown: false,
  // the latest answers
  last: [] as Result[],
  // handles, set at startup
  db: undefined as unknown as AutkDb,
  map: undefined as unknown as AutkMap,
  drawer: undefined as unknown as RegionDrawer,
  hoods: undefined as unknown as FeatureCollection<Geometry>,      // neighborhoods in the map plane (EPSG:3395)
  rawHoods: undefined as unknown as FeatureCollection<Geometry>,   // the same, lon/lat, for hit tests
  grid: undefined as unknown as Grid,                              // the heat map's grid
  heatBbox: [] as number[],
};

export const hoodFeature = new Map<number, Feature<Geometry>>();    // neighborhood id -> feature

/** Set by main.ts, so that any module can ask for a redraw without importing it. */
export const hooks = { refresh: async () => {} };

let refreshPending = false;
/** Finish a selection edit and any query removal before refreshing; one action needs only one refresh. */
export function scheduleRefresh() {
  if (refreshPending) return;
  refreshPending = true;
  queueMicrotask(() => {
    refreshPending = false;
    void hooks.refresh();
  });
}

export const setStatus = (text: string, error = false) => { const el = $('#status'); el.textContent = text; el.classList.toggle('error', error); };
export const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
export const mult = () => (S.estimate ? S.meta.scale : 1);
export const hoodId = (index: number) => Number((S.hoods.features[index].properties as Record<string, unknown> | null)?.id ?? index + 1);
export const rgb = (hex: string) => { const c = d3.rgb(hex); return { r: c.r, g: c.g, b: c.b, alpha: 1 }; };
export const toInput = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16);
export const fromInput = (v: string) => Date.parse(v + ':00Z') / 1000;

export function activeQuery(): (Query & { count?: number }) | undefined { return queries.find(q => q.id === S.activeId); }
/** The time the Time card shows and edits. */
export const timeOf = (): TimeSel => activeQuery() ?? tpl;

/**
 * Any edit of a query's selection redraws the page: the selection says it changed (`events`), and this listens. Every query
 * is watched, whether it was made by a click or read from the URL.
 */
export function watch(q: Query): Query {
  q.sel.events.on('change', scheduleRefresh);
  return q;
}

export function newQuery(): Query {
  const used = new Set(queries.map(q => q.sel.color));
  const color = PALETTE.find(c => !used.has(c)) ?? PALETTE[S.nextId % PALETTE.length];
  const q = watch({ id: S.nextId++, role: S.role, sel: new NamedSelection(`Query ${S.nextId - 1}`, color), win: { ...tpl.win }, rec: cloneRec(tpl.rec) });
  queries.push(q);
  S.activeId = q.id;
  return q;
}
