// The view in the URL: save it after each refresh, restore it at startup. The format itself is in urlstate.ts.
import { BASEMAPS, Basemap } from './config';
import { S, Show, Split, queries, tpl, watch } from './state';
import { shapeAt } from './selection';
import { ATTRS, HOUR, TimeWindow } from './sql';
import { Lookup, decode, encode } from './urlstate';

// ---------- URL state ----------
export const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** Neighborhoods are named in the URL by their name (hyphenated), or by number where two names would collide. */
export const LOOKUP: Lookup = {
  hoodToken: id => {
    const s = slug(S.hoodNames[id - 1] ?? '');
    return s && S.hoodNames.filter(n => slug(n) === s).length === 1 ? s : String(id);
  },
  hoodId: tok => {
    if (/^\d+$/.test(tok)) return Number(tok) >= 1 && Number(tok) <= S.hoodNames.length ? Number(tok) : null;
    const i = S.hoodNames.findIndex(n => slug(n) === tok);
    return i >= 0 ? i + 1 : null;
  },
  locate: (pt, qs) => shapeAt(pt, qs),
};
export const MENUS = () => ({ basemap: Object.keys(BASEMAPS), show: ['auto', 'points', 'heat', 'hoods'], attr: Object.keys(ATTRS), measure: Object.keys(ATTRS), split: ['day', 'query'] });
let saveTimer = 0;
/** Put the view in the URL hash (replacing the history entry, so Back still leaves the page). */
export function saveState() {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const hash = '#' + encode({
      dataset: S.dataset.id, queries, activeId: S.activeId, time: tpl, role: S.role, basemap: S.basemap, show: S.showMode, attr: S.attr, estimate: S.estimate, brush: S.brush,
      measure: S.measure, split: S.split, hoodEnd: S.hoodEnd,
    }, LOOKUP);
    try { history.replaceState(null, '', hash); } catch { /* sandboxed frame */ }
  }, 200);
}

/** Apply the state in the hash, if there is one. Returns whether it did. */
export function restoreState(): boolean {
  const s = location.hash.length > 1 ? decode(location.hash.slice(1), MENUS(), LOOKUP) : null;
  if (!s) return false;
  const clamp = (w: TimeWindow): TimeWindow => ({ start: Math.max(S.domain[0], w.start), end: Math.min(S.domain[1], Math.max(w.end, w.start + HOUR)) });
  queries.length = 0;
  for (const q of s.queries) { q.win = clamp(q.win); queries.push(watch(q)); }
  S.activeId = queries.some(q => q.id === s.activeId) ? s.activeId : queries[queries.length - 1]?.id ?? 0;
  S.nextId = queries.length + 1;
  tpl.win = clamp(s.time.win); tpl.rec = s.time.rec;
  S.role = s.role; S.basemap = s.basemap as Basemap; S.showMode = s.show as Show; S.attr = s.attr; S.estimate = s.estimate; S.brush = s.brush;
  S.measure = s.measure ?? 'count'; S.split = (s.split ?? 'off') as Split; S.hoodEnd = s.hoodEnd ?? 'dropoff';
  return true;
}
