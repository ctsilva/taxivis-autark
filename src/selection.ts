// Making queries: double-clicked neighborhoods, drawn regions and arrows, undo, clear. A query holds an autk-core `NamedSelection`
// (places and arrows), so these functions only edit it; the selection reports the change and the page redraws (state.ts, `watch`).
import type { LonLat, Place } from '@urban-toolkit/autk-core';
import { pointInGeometry, pointInRing } from '@urban-toolkit/autk-core';
import { S, activeQuery, hoodId, newQuery, queries, scheduleRefresh, setStatus } from './state';
import { NEIGHBORHOODS, Query, isEmpty, regionProblem } from './sql';

// TaxiVis style: every region you make is its own query, with its own color, so the charts can compare them.
// Hold Shift to add to the active query instead (a union), as the paper's "group".

/** The query a new place goes to: the active one if Shift is held or it is still empty, else a fresh one. */
export function targetQuery(): Query {
  const active = activeQuery();
  if (active && (S.shiftDown || isEmpty(active))) return active;
  const q = newQuery();
  q.role = S.role;
  return q;
}

export function removeQuery(q: Query) {
  queries.splice(queries.indexOf(q), 1);
  if (!queries.some(x => x.id === S.activeId)) S.activeId = queries[queries.length - 1]?.id ?? 0;
  scheduleRefresh();
}

/** A neighborhood as a place of the selection: a feature of the `neighborhoods` layer. */
const hood = (id: number): Place => ({ kind: 'feature', layer: NEIGHBORHOODS, id });

export function toggleHood(index: number) {
  const place = hood(hoodId(index));
  // Picking a neighborhood that already belongs to a query takes it out again.
  const active = activeQuery();
  const holder = S.shiftDown ? (active?.sel.hasPlace(place) ? active : undefined) : queries.find(q => q.sel.hasPlace(place));
  if (holder) {
    holder.sel.removePlace(place);
    if (isEmpty(holder)) removeQuery(holder);
  } else {
    targetQuery().sel.addPlace(place);
  }
}

export function addPolygon(ring: LonLat[]) {
  if (regionProblem(ring)) { setStatus('That shape crosses itself, so it has no inside to ask about. Draw it again without crossing lines.', true); return; }
  targetQuery().sel.addPlace({ kind: 'region', ring });
}

/** What is at a map position: a region drawn in any query (the newest on top), else a neighborhood. */
export function shapeAt(pt: LonLat, among: Query[] = queries): Place | null {
  for (const q of [...among].reverse()) {
    for (const p of [...q.sel.places].reverse()) {
      if (p.kind === 'region' && pointInRing(pt, p.ring)) return p;
    }
  }
  const i = S.rawHoods.features.findIndex(f => pointInGeometry(pt, f.geometry));
  return i >= 0 ? hood(Number((S.rawHoods.features[i].properties as Record<string, unknown> | null)?.id ?? i + 1)) : null;
}

export function addArrow(a: LonLat, b: LonLat) {
  const from = shapeAt(a), to = shapeAt(b);
  if (!from || !to) { setStatus('An arrow must start in one place and end in another: a neighborhood or a region you drew.', true); return; }
  targetQuery().sel.addFlow({ from, to, a, b });
}

export function undo() {
  const q = activeQuery();
  if (!q || !q.sel.undo()) return;
  if (isEmpty(q)) removeQuery(q);
}

export function clearQueries() {
  queries.length = 0; S.activeId = 0;
  scheduleRefresh();
}
