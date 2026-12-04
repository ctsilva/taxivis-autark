// Asks the database the questions behind every view: for each query, its hourly series, weekly rhythm, histogram, scatter
// sample, and its trips as dots or as a heat grid. Returns the answers; drawing them is mapview.ts and panels.ts.
import { ALL_COLOR, POINT_LIMIT, SCATTER_N } from './config';
import { $, Result, S, TimeSel, queries, setStatus, tpl } from './state';
import { ATTRS, Query, Role, brushSql, countSql, heatSql, histogramSql, isEmpty, neededTables, pointsSql, regionKey, regionSql, scatterSql, seriesSql, timeSql, weeklySql, windowSql } from './sql';

const madeTables = new Set<string>();                          // region tables already created in the database
const seriesCache = new Map<string, [number, number][]>();     // hourly counts depend only on the region

const sql = async <T>(text: string) => await S.db.rawQuery<T[]>({ query: text, output: { type: 'RETURN_OBJECT' } }) as T[];
const pairs = <T extends object>(rows: T[], a: keyof T, b: keyof T) => rows.map(r => [Number(r[a]), Number(r[b])] as [number, number]);

/** Drawn polygons are tested against the trips once, into a table of ids that every view then joins on. */
async function ensureTables(q: Query) {
  for (const [name, select] of neededTables(q)) {
    if (madeTables.has(name)) continue;
    setStatus('Testing a drawn region against 1.4 million trips...');
    await S.db.rawQuery({ query: select, output: { type: 'CREATE_TABLE', tableName: name } });
    madeTables.add(name);
  }
}

/** One thing to answer: a query, or "all trips" when there is none. */
interface Job { q: Query | null; where: string; role: Role; label: string; color: string; key: string; time: TimeSel }

function jobs(): Job[] {
  const picked = queries.filter(q => !isEmpty(q));
  if (!picked.length) return [{ q: null, where: 'true', role: 'both', label: 'All trips', color: ALL_COLOR, key: 'all', time: tpl }];
  return picked.map(q => ({ q, where: regionSql(q), role: q.role, label: '', color: q.sel.color, key: regionKey(q), time: q }));
}

/** The answers for every query, or null if `isStale()` says a newer request has replaced this one. */
export async function runQueries(isStale: () => boolean): Promise<Result[] | null> {
  for (const q of queries.filter(x => !isEmpty(x))) await ensureTables(q);
  const results: Result[] = [];
  for (const j of jobs()) {
    const { win, rec } = j.time;
    let series = seriesCache.get(j.key);
    if (!series) {
      series = pairs(await sql<{ t: number; n: number }>(seriesSql(j.where)), 't', 'n');
      seriesCache.set(j.key, series);
    }
    if (isStale()) return null;
    const where = `${j.where} AND ${timeSql(win, rec)}`;
    // the weekly rhythm ignores the recurrent selection (it is what the selection picks from), but follows the window
    const weekly = pairs(await sql<{ w: number; n: number }>(weeklySql(`${j.where} AND ${windowSql(win)}`)), 'w', 'n');
    if (isStale()) return null;
    // a brush on the scatter plot narrows everything except the scatter plot itself
    const focused = S.brush ? `${where} AND ${brushSql(ATTRS[S.attr], S.brush)}` : where;
    const count = Number((await sql<{ n: number }>(countSql(focused)))[0].n);
    const hist = pairs(await sql<{ bin: number; n: number }>(histogramSql(ATTRS[S.attr], focused)), 'bin', 'n');
    const scatter = pairs(await sql<{ h: number; v: number }>(scatterSql(ATTRS[S.attr], where, SCATTER_N)), 'h', 'v');
    const asHeat = count > 0 && (S.showMode === 'heat' || (S.showMode === 'auto' && count > POINT_LIMIT));
    const heat = asHeat
      ? (await sql<{ i: number; j: number; n: number }>(heatSql(focused, j.role, S.grid))).map(r => [Number(r.i), Number(r.j), Number(r.n)] as [number, number, number])
      : null;
    const points = count > 0 && !asHeat
      ? (await sql<{ x: number; y: number; k: number }>(pointsSql(focused, j.role, POINT_LIMIT))).map(r => [Number(r.x), Number(r.y), Number(r.k)] as [number, number, number])
      : [];
    if (isStale()) return null;
    results.push({ q: j.q, label: j.label, color: j.color, count, series, weekly, hist, points, scatter, heat });
    if (j.q) (j.q as Query & { count?: number }).count = count;
  }
  return results;
}
