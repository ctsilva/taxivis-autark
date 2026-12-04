// Extract OSM layers for NYC into static GeoJSON with autk-db in Node, so the browser neither queries Overpass nor
// parses a .pbf on every load. Two sources:
//
//   node scripts/osm-layers.mjs overpass     one Overpass API query for the NYC bbox: land surface, water, parks and
//                                            the major roads only (a tag set), to keep the request small
//   node scripts/osm-layers.mjs [pbf URL]    a local .pbf (a Manhattan extract, mnt.osm.pbf, covers Manhattan only)
//
//   python3 -m http.server 8765 --bind 127.0.0.1 -d <dir with mnt.osm.pbf> &     (Node's fetch cannot read file:// URLs)
//   node scripts/osm-layers.mjs [http://127.0.0.1:8765/mnt.osm.pbf]
//
// Output coordinates are in autk-db's workspace CRS (EPSG:3395 metres), the same as neighborhoods from db.getLayer().
import { writeFileSync, statSync, mkdirSync } from 'node:fs';
// autk-db's Overpass client reads `self` (a browser global) for its cache check; Node has none.
globalThis.self ??= globalThis;
// Overpass servers ask clients to identify themselves and answer 406 to Node's anonymous fetch. Say who we are.
// The NYC query takes minutes on the public server, so its answers are cached on disk (scripts/.overpass-cache,
// delete it to refetch): rerunning the script, after a processing error say, must not hit the server again.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
const CACHE = new URL('./.overpass-cache/', import.meta.url).pathname;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes('overpass') || String(url).includes('/status')) return realFetch(url, init);
  const key = createHash('sha1').update(String(url) + String(init.body ?? '')).digest('hex');
  const file = CACHE + key + '.txt';
  if (existsSync(file)) { console.log(`overpass: cache hit ${key.slice(0, 8)}`); return new Response(readFileSync(file)); }
  const r = await realFetch(url, { ...init, headers: { ...init.headers, 'User-Agent': 'taxivis-autark-prep (one-off layer extraction)' } });
  if (!r.ok) return r;
  const text = await r.text();
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(file, text);
  console.log(`overpass: fetched ${(text.length / 1e6).toFixed(1)} MB, cached ${key.slice(0, 8)}`);
  return new Response(text, { status: 200, headers: r.headers });
};
import { AutkDb } from '@urban-toolkit/autk-db';

const arg = process.argv[2];
const useOverpass = arg === 'overpass';
const src = useOverpass ? undefined : (arg ?? 'http://127.0.0.1:8765/mnt.osm.pbf');
const BBOX = [-74.27, 40.48, -73.68, 40.93];   // NYC, a little wider than the neighborhoods
const MAJOR = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link'];

const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const db = new AutkDb();
await db.init();
// The default precision grid (0.01 m) rejects a few degenerate NYC park polygons; a finer grid keeps them.
await db.setWorkspace('nyc', { coordinateFormat: 'EPSG:3395', precisionGrid: 0.001 });
log('db ready');
await db.loadOsm({
  ...(src ? { pbfFileUrl: src } : {}),
  queryArea: { bbox: BBOX },
  outputTableName: 'table_osm',
  autoLoadLayers: { layers: src ? ['surface', 'water', 'parks', 'roads'] : ['surface', 'water', 'parks'], dropOsmTable: true },
  ...(src ? {} : { tagSets: [{ name: 'roads', type: 'polylines', tags: MAJOR.map((value) => ({ key: 'highway', value })) }] }),
  onProgress: (phase) => log(phase),
});
log('loadOsm done');
mkdirSync('public/data', { recursive: true });
const KEEP = ['name', 'highway', 'leisure', 'natural', 'water'];   // the rest of the OSM tags is most of the file size
for (const meta of db.getLayersMetadata()) {
  const fc = await db.getLayer(meta.name);
  for (const f of fc.features) {
    const p = f.properties ?? {};
    f.properties = Object.fromEntries(KEEP.filter((k) => p[k] != null).map((k) => [k, p[k]]));
  }
  const out = `public/data/osm-${meta.name.replace(/^table_osm_/, '')}.geojson`;
  writeFileSync(out, JSON.stringify(fc));
  log(`${out} (${meta.type}): ${fc.features.length} features, ${(statSync(out).size / 1e6).toFixed(1)} MB`);
}
process.exit(0);
