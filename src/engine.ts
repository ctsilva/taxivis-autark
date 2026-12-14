// Asks the database the questions behind every view: for each query, its hourly series, weekly rhythm, histogram, scatter
// sample, and its trips as dots or as a heat grid. Returns the answers; drawing them is mapview.ts and panels.ts.
import { ALL_COLOR, POINT_LIMIT, SCATTER_N } from './config';
import { Result, S, TimeSel, fmt, queries, setStatus, tpl } from './state';
import { ATTRS, EXPORT_COLUMNS, Grid, Query, Role, brushSql, countSql, dayProfileSql, exportSql, heatSql, histogramSql, hoodCountSql, hourProfileSql, isEmpty, neededTables, pointsSql, querySql, regionKey, scatterSql, seriesSql, timeSql, weeklySql, windowSql } from './sql';

const madeTables = new Set<string>();                          // region tables already created in the database
const seriesCache = new Map<string, [number, number][]>();     // hourly counts depend only on the region

const sql = async <T>(text: string) => await S.db.rawQuery<T[]>({ query: text, output: { type: 'RETURN_OBJECT' } }) as T[];
const pairs = <T extends object>(rows: T[], a: keyof T, b: keyof T) => rows.map(r => [Number(r[a]), Number(r[b])] as [number, number]);

/** Drawn polygons are tested against the trips once, into a table of ids that every view then joins on. */
async function ensureTables(q: Query) {
  for (const [name, select] of neededTables(q)) {
    if (madeTables.has(name)) continue;
    setStatus(`Testing a drawn region against ${fmt(S.meta.rows)} trips...`);
    await S.db.rawQuery({ query: select, output: { type: 'CREATE_TABLE', tableName: name } });
    madeTables.add(name);
  }
}

/** One thing to answer: a query, or "all trips" when there is none. `where` is everything but time. */
export interface Job { q: Query | null; where: string; role: Role; label: string; color: string; key: string; time: TimeSel }

export function jobs(): Job[] {
  const picked = queries.filter(q => !isEmpty(q));
  if (!picked.length) return [{ q: null, where: 'true', role: 'both', label: 'All trips', color: ALL_COLOR, key: 'all', time: tpl }];
  return picked.map(q => ({ q, where: querySql(q), role: q.role, label: `Query ${queries.indexOf(q) + 1}`, color: q.sel.color, key: regionKey(q), time: q }));
}

/** A job's filter with its time (`where`), and also narrowed by the scatter plot brush (`focused`). */
function filters(j: Job): { where: string; focused: string } {
  const where = `${j.where} AND ${timeSql(j.time.win, j.time.rec)}`;
  // a brush on the scatter plot narrows everything except the scatter plot itself
  return { where, focused: S.brush ? `${where} AND ${brushSql(ATTRS[S.attr], S.brush)}` : where };
}

/** The answers for every query, or null if `isStale()` says a newer request has replaced this one. */
export async function runQueries(isStale: () => boolean): Promise<Result[] | null> {
  await ensureAllTables();
  const results: Result[] = [];
  for (const j of jobs()) {
    const { win } = j.time;
    const seriesKey = `${j.key}|${S.measure}`;
    let series = seriesCache.get(seriesKey);
    if (!series) {
      series = pairs(await sql<{ t: number; n: number }>(seriesSql(j.where, S.measure)), 't', 'n');
      seriesCache.set(seriesKey, series);
    }
    if (isStale()) return null;
    const { where, focused } = filters(j);
    // the weekly rhythm ignores the recurrent selection (it is what the selection picks from), but follows the window
    const weekly = pairs(await sql<{ w: number; n: number }>(weeklySql(`${j.where} AND ${windowSql(win)}`)), 'w', 'n');
    if (isStale()) return null;
    const count = Number((await sql<{ n: number }>(countSql(focused)))[0].n);
    const hist = pairs(await sql<{ bin: number; n: number }>(histogramSql(ATTRS[S.attr], focused)), 'bin', 'n');
    const scatter = pairs(await sql<{ h: number; v: number }>(scatterSql(ATTRS[S.attr], where, SCATTER_N)), 'h', 'v');
    const asHoods = S.showMode === 'hoods';
    const hoods = asHoods ? pairs(await sql<{ h: number; n: number }>(hoodCountSql(focused, S.hoodEnd)), 'h', 'n') : null;
    const asHeat = !asHoods && count > 0 && (S.showMode === 'heat' || (S.showMode === 'auto' && count > POINT_LIMIT));
    const heat = asHeat
      ? (await sql<{ i: number; j: number; n: number }>(heatSql(focused, j.role, S.grid))).map(r => [Number(r.i), Number(r.j), Number(r.n)] as [number, number, number])
      : null;
    const points = count > 0 && !asHeat && !asHoods
      ? (await sql<{ x: number; y: number; k: number }>(pointsSql(focused, j.role, POINT_LIMIT))).map(r => [Number(r.x), Number(r.y), Number(r.k)] as [number, number, number])
      : [];
    if (isStale()) return null;
    results.push({ q: j.q, label: j.label, color: j.color, count, series, weekly, hist, points, scatter, heat, hoods });
    if (j.q) (j.q as Query & { count?: number }).count = count;
  }
  return results;
}

async function ensureAllTables() {
  for (const q of queries.filter(x => !isEmpty(x))) await ensureTables(q);
}

// ---------- small multiples ----------

/** One small multiple: a map's density grid, a line's trips per hour of the day, a label and a color. */
export interface Slice { label: string; color: string; count: number; cells: [number, number, number][]; profile: number[] }

export const MAX_SLICES = 14;

/**
 * The small multiples: one per day of the active query's time (the days its window covers and its recurrent selection keeps),
 * or one per query. Each is a density grid over `grid` and a profile by hour of the day. Null if a newer request replaced this.
 */
export async function runMultiples(split: 'day' | 'query', grid: Grid, colors: readonly string[], isStale: () => boolean): Promise<{ slices: Slice[]; more: number } | null> {
  await ensureAllTables();
  const all = jobs();
  const slices: Slice[] = [];
  if (split === 'query') {
    for (const [k, j] of all.entries()) {
      if (k >= MAX_SLICES) break;
      const { focused } = filters(j);
      const cells = (await sql<{ i: number; j: number; n: number }>(heatSql(focused, j.role, grid))).map(r => [Number(r.i), Number(r.j), Number(r.n)] as [number, number, number]);
      const profile = Array<number>(24).fill(0);
      for (const r of await sql<{ h: number; n: number }>(hourProfileSql(focused))) profile[Number(r.h)] = Number(r.n);
      if (isStale()) return null;
      slices.push({ label: `${j.label} · ${timeLabel(j.time)}`, color: j.color, count: profile.reduce((a, b) => a + b, 0), cells, profile });
    }
    return { slices, more: Math.max(0, all.length - MAX_SLICES) };
  }
  const active = all.find(j => j.q && j.q.id === S.activeId) ?? all[0];
  const { focused } = filters(active);
  const days = new Map<number, Slice>();
  const dayOf = (d: number) => {
    let s = days.get(d);
    if (!s) { s = { label: dayLabel(d), color: '', count: 0, cells: [], profile: Array<number>(24).fill(0) }; days.set(d, s); }
    return s;
  };
  for (const r of await sql<{ d: number; h: number; n: number }>(dayProfileSql(focused))) {
    const s = dayOf(Number(r.d));
    s.profile[Number(r.h)] = Number(r.n);
    s.count += Number(r.n);
  }
  const keep = [...days.keys()].sort((a, b) => a - b).slice(0, MAX_SLICES);
  const kept = new Set(keep);
  for (const r of await sql<{ d: number; i: number; j: number; n: number }>(heatSql(focused, active.role, grid, true))) {
    if (kept.has(Number(r.d))) days.get(Number(r.d))!.cells.push([Number(r.i), Number(r.j), Number(r.n)]);
  }
  if (isStale()) return null;
  keep.forEach((d, i) => { const s = days.get(d)!; s.color = colors[i % colors.length]; slices.push(s); });
  return { slices, more: Math.max(0, days.size - MAX_SLICES) };
}

const dayLabel = (sec: number) => new Date(sec * 1000).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const timeLabel = (t: TimeSel) => {
  const a = dayLabel(t.win.start), b = dayLabel(t.win.end - 1);
  return a === b ? a : `${a} to ${b}`;
};

// ---------- export ----------

export const EXPORT_LIMIT = 250000;

/**
 * The trips of every query (with its time, its attribute ranges and the scatter plot brush), as CSV text with a `query`
 * column and the neighborhood names. At most EXPORT_LIMIT trips in all; `truncated` says whether some were left out.
 */
export async function exportCsv(hoodName: (id: number) => string): Promise<{ text: string; rows: number; truncated: boolean }> {
  await ensureAllTables();
  const header = ['query', ...EXPORT_COLUMNS, 'pu_name', 'do_name'];
  const lines = [header.join(',')];
  let left = EXPORT_LIMIT, truncated = false;
  const cell = (v: unknown) => { const t = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  for (const j of jobs()) {
    if (left <= 0) { truncated = true; break; }
    const { focused } = filters(j);
    const rows = await sql<Record<string, unknown>>(exportSql(focused, left + 1));
    if (rows.length > left) { truncated = true; rows.length = left; }
    for (const r of rows) {
      lines.push([j.label, ...EXPORT_COLUMNS.map(c => r[c]), hoodName(Number(r.pu_nbhd)), hoodName(Number(r.do_nbhd))].map(cell).join(','));
    }
    left -= rows.length;
  }
  return { text: lines.join('\n') + '\n', rows: lines.length - 1, truncated };
}
