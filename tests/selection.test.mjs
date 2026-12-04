import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, beforeEach, test } from 'node:test';
import { createServer } from 'vite';

// Load the app's TypeScript and the real Autark packages without starting a browser or HTTP listener.
const server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: 'custom' });
after(() => server.close());
const { NamedSelection: Selection } = await server.ssrLoadModule('@urban-toolkit/autk-core');
const state = await server.ssrLoadModule('/src/state.ts');
const actions = await server.ssrLoadModule('/src/selection.ts');
const sql = await server.ssrLoadModule('/src/sql.ts');
const { encode, decode } = await server.ssrLoadModule('/src/urlstate.ts');
const { LOOKUP, MENUS, restoreState } = await server.ssrLoadModule('/src/link.ts');
const { S, queries, tpl, hooks, newQuery } = state;
const hoods = JSON.parse(await readFile(new URL('../public/data/neighborhoods.geojson', import.meta.url), 'utf8'));
const ring = [[-74.01, 40.74], [-74, 40.74], [-74, 40.75], [-74.01, 40.75], [-74.01, 40.74]];
const hood = id => ({ kind: 'feature', layer: sql.NEIGHBORHOODS, id });
const settle = () => new Promise(resolve => queueMicrotask(resolve));
let refreshes;

beforeEach(() => {
  queries.length = 0;
  Object.assign(S, {
    activeId: 0, nextId: 1, role: 'pickup', shiftDown: false,
    domain: [1356998400, 1359676800], rawHoods: hoods, hoods,
    hoodNames: hoods.features.map(f => f.properties.name),
  });
  tpl.win = { start: 1357603200, end: 1357689600 };
  tpl.rec = { days: Array(7).fill(true), hours: Array(24).fill(true) };
  refreshes = [];
  hooks.refresh = async () => { refreshes.push(queries.map(q => ({ id: q.id, empty: q.sel.isEmpty }))); };
});

test('picking creates separate queries; Shift groups places and undo removes the newest addition', async () => {
  actions.toggleHood(0);
  await settle();
  actions.toggleHood(1);
  await settle();
  assert.equal(queries.length, 2);
  assert.notEqual(queries[0].sel.color, queries[1].sel.color);
  S.shiftDown = true;
  actions.addPolygon(ring);
  await settle();
  assert.equal(queries[1].sel.places.length, 2);
  actions.undo();
  await settle();
  assert.deepEqual(queries[1].sel.places, [hood(hoods.features[1].properties.id)]);
  assert.equal(refreshes.length, 4);
});

test('removing the last place refreshes once, after the query has been removed', async () => {
  actions.toggleHood(0);
  await settle();
  refreshes.length = 0;
  actions.toggleHood(0);
  await settle();
  assert.equal(queries.length, 0);
  assert.deepEqual(refreshes, [[]]);
});

test('undo removes an emptied query even when it is the only query', async () => {
  actions.addPolygon(ring);
  await settle();
  refreshes.length = 0;
  actions.undo();
  await settle();
  assert.equal(queries.length, 0);
  assert.deepEqual(refreshes, [[]]);
});

test('arrows use drawn regions and undo leaves the other queries intact', async () => {
  actions.addPolygon(ring);
  await settle();
  actions.addArrow([-74.005, 40.745], [-74.002, 40.748]);
  await settle();
  assert.equal(queries.length, 2);
  const flow = queries[1].sel.flows[0];
  assert.deepEqual(flow.from, queries[0].sel.places[0]);
  assert.deepEqual(flow.to, queries[0].sel.places[0]);
  refreshes.length = 0;
  actions.undo();
  await settle();
  assert.equal(queries.length, 1);
  assert.equal(S.activeId, queries[0].id);
  assert.deepEqual(refreshes, [[{ id: queries[0].id, empty: false }]]);
});

test('SQL preserves pickup, dropoff, either-end and directional-flow semantics', () => {
  const q = { sel: new Selection('Test', '#336699'), role: 'pickup' };
  q.sel.addPlace(hood(3));
  q.sel.addPlace(hood(7));
  assert.equal(sql.regionSql(q), '"pu_nbhd" IN (3, 7)');
  q.role = 'dropoff';
  assert.equal(sql.regionSql(q), '"do_nbhd" IN (3, 7)');
  q.role = 'both';
  assert.equal(sql.regionSql(q), '("pu_nbhd" IN (3, 7) OR "do_nbhd" IN (3, 7))');
  q.sel.addFlow({ from: hood(1), to: hood(2), a: [0, 0], b: [1, 1] });
  assert.equal(sql.regionSql(q), '(("pu_nbhd" IN (3, 7) OR "do_nbhd" IN (3, 7)) OR ("pu_nbhd" IN (1) AND "do_nbhd" IN (2)))');
});

test('drawn places and flow endpoints request the correct cached region tables', () => {
  const q = { sel: new Selection('Test', '#336699'), role: 'dropoff' };
  const region = { kind: 'region', ring };
  q.sel.addPlace(region);
  q.sel.addFlow({ from: region, to: region, a: ring[0], b: ring[2] });
  const tables = sql.neededTables(q);
  assert.equal(tables.length, 2);
  const pickup = tables.find(([name]) => name.startsWith('reg_pu_'));
  const dropoff = tables.find(([name]) => name.startsWith('reg_do_'));
  assert.match(pickup[1], /ST_Point\("px", "py"\)/);
  assert.match(dropoff[1], /ST_Point\("dx", "dy"\)/);
  assert.equal(sql.regionSql(q), `((id IN (SELECT id FROM ${dropoff[0]})) OR ((id IN (SELECT id FROM ${pickup[0]})) AND (id IN (SELECT id FROM ${dropoff[0]}))))`);
});

test('a shape that crosses itself is refused, when drawn and in a link', () => {
  const bowTie = [[-74.01, 40.74], [-74, 40.75], [-74, 40.74], [-74.01, 40.75], [-74.01, 40.74]];
  assert.match(sql.regionProblem(bowTie), /self-intersect/);
  assert.equal(sql.regionProblem(ring), undefined);
  // The refusal is written to the page's status line, which a test without a page stands in for.
  const said = [];
  globalThis.document = { querySelector: () => ({ set textContent(text) { said.push(text); }, classList: { toggle() {} } }) };
  try { actions.addPolygon(bowTie); } finally { delete globalThis.document; }
  assert.equal(queries.length, 0);
  assert.match(said[0], /crosses itself/);
  actions.addPolygon(ring);
  assert.equal(queries.length, 1);
});

function view() {
  return {
    dataset: 'january', queries, activeId: S.activeId, time: tpl,
    role: 'both', basemap: 'gray', show: 'heat', attr: 'duration', estimate: true,
    brush: { h0: 7, h1: 9, v0: 2, v1: 12 },
  };
}

test('URL round trip preserves selections, arrows, colors, times, recurrence and display settings', async () => {
  const q = newQuery();
  q.sel.addPlace(hood(1));
  q.sel.addPlace({ kind: 'region', ring });
  q.role = 'both';
  q.rec.days[0] = false;
  q.rec.hours[0] = false;
  actions.addArrow([-74.005, 40.745], [-74.002, 40.748]);
  await settle();
  const text = encode(view(), LOOKUP);
  const restored = decode(text, MENUS(), LOOKUP);
  assert.ok(restored);
  assert.equal(encode(restored, LOOKUP), text);
  assert.deepEqual(restored.queries[0].sel.places, q.sel.places);
  assert.deepEqual(restored.queries[0].win, q.win);
  assert.deepEqual(restored.queries[0].rec, q.rec);
  assert.equal(restored.queries[0].sel.color, q.sel.color);
  assert.equal(restored.queries[0].role, q.role);
  assert.deepEqual(restored.queries[1].sel.flows[0].from, restored.queries[0].sel.places[1]);
  assert.equal(restored.queries[1].sel.undo(), true);
  assert.equal(restored.queries[1].sel.isEmpty, true);
});

test('queries restored from a URL still refresh when their selections are edited', async () => {
  actions.addPolygon(ring);
  await settle();
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { hash: '#' + encode(view(), LOOKUP) } });
  try {
    assert.equal(restoreState(), true);
    refreshes.length = 0;
    queries[0].sel.addPlace(hood(1));
    await settle();
    assert.deepEqual(refreshes, [[{ id: queries[0].id, empty: false }]]);
  } finally {
    if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
    else delete globalThis.location;
  }
});
