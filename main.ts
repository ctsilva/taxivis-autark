// TaxiVis in Autark. Queries are sets of neighborhoods, regions and arrows picked on the map; every view is a SQL answer
// from autk-db.
//
//   src/config.ts     constants and basemaps          src/engine.ts    the SQL questions, per query
//   src/state.ts      what the page remembers         src/mapview.ts   map layers
//   src/selection.ts  making queries                  src/panels.ts    sidebar and charts
//   src/timecard.ts   the Time card                   src/wire.ts      buttons and fields
//   src/link.ts       the view in the URL             src/sql.ts       query model -> SQL
//
// The loop: a change (a pick, a drawn shape, a time edit) updates the state and calls refresh(), which asks the engine,
// draws the answers on the map and in the sidebar, and saves the view to the URL.
import { AutkMap, RegionDrawer } from '@urban-toolkit/autk-map';
import { AutkDb } from '@urban-toolkit/autk-db';
import type { FeatureCollection, Geometry } from 'geojson';
import { HEAT_RES, PALETTE } from './src/config';
import { $, S, activeQuery, fmt, hoodFeature, hoodId, hooks, setStatus, toInput, tpl } from './src/state';
import { runQueries } from './src/engine';
import { addLayers, setBasemap, updateMapLayers } from './src/mapview';
import { restoreState, saveState } from './src/link';
import { syncTime, wireRecurrent } from './src/timecard';
import { addArrow, addPolygon } from './src/selection';
import { render, renderLegend, renderRole, renderShow, renderTools } from './src/panels';
import { renderMultiples, syncSplit } from './src/multiples';
import { wireControls } from './src/wire';
import { Query } from './src/sql';

let latest = 0;       // the newest refresh; an older one that finishes late is dropped

async function refresh() {
  const mine = ++latest;
  syncTime();
  setStatus('Querying...');
  const t0 = performance.now();
  try {
    const results = await runQueries(() => mine !== latest);
    if (!results) return;
    S.last = results;
    updateMapLayers(results);
    render();
    saveState();
    const dots = results.reduce((a, r) => a + r.points.length, 0), maps = results.filter(r => r.heat).length;
    const hoods = S.showMode === 'hoods' ? ', trips per neighborhood' : '';
    setStatus(`${(performance.now() - t0).toFixed(0)} ms · ${fmt(dots)} trips drawn as dots${maps ? `, ${maps} heat map${maps > 1 ? 's' : ''}` : ''}${hoods}${S.brush ? ' · focused by the scatter plot brush' : ''}`);
    if (S.split !== 'off') await renderMultiples();
  } catch (e) {
    console.error(e);
    setStatus('Query failed: ' + (e instanceof Error ? e.message : String(e)), true);
  }
}

/** Which dataset to open: the one the URL names (`#data=blizzard`), else the first listed. Sets S.dataset, S.meta, S.domain. */
async function chooseDataset() {
  S.datasets = await (await fetch('/data/datasets.json')).json();
  const named = new URLSearchParams(location.hash.slice(1)).get('data');
  S.dataset = S.datasets.find(d => d.id === named) ?? S.datasets[0];
  S.meta = { ...S.meta, ...(await (await fetch(`/data/${S.dataset.meta}`)).json()) };
  const day = (iso: string) => Date.parse(iso + 'Z') / 1000;
  S.domain = [day(S.meta.start + 'T00:00'), day(S.meta.end + 'T00:00')];
  tpl.win = { start: day(S.dataset.window[0]), end: day(S.dataset.window[1]) };
  $('#data-title').textContent = S.dataset.title;
  // A dataset is a different table, so changing it starts the page again on that dataset (the old queries do not carry over).
  // Wired before anything loads, so that the menu still works when the chosen dataset cannot be loaded.
  const menu = $<HTMLSelectElement>('#dataset');
  menu.innerHTML = S.datasets.map(d => `<option value="${d.id}">${d.label}</option>`).join('');
  menu.value = S.dataset.id;
  menu.addEventListener('change', () => { location.hash = `#data=${menu.value}`; location.reload(); });
  $('#sample-note').textContent = S.meta.rate < 1
    ? `A ${(S.meta.rate * 100).toFixed(0)}% random sample (${fmt(S.meta.rows)} trips); tick "estimate" to scale counts to the full data.`
    : `Every trip in the data, ${fmt(S.meta.rows)} of them.`;
  $('#scale').textContent = String(S.meta.scale);
  $('#estimate-label').hidden = S.meta.scale === 1;
}

/** The database: neighborhoods and trips loaded as tables, and the neighborhoods as map geometry. */
async function loadData() {
  setStatus('Starting the database...');
  S.db = new AutkDb();
  await S.db.init();
  await S.db.loadGeojson({ geojsonFileUrl: '/data/neighborhoods.geojson', outputTableName: 'neighborhoods' });
  // A dataset that is listed but not downloaded: say how to get it, instead of failing inside the database.
  const head = await fetch(`/data/${S.meta.file}`, { method: 'HEAD' });
  if (!head.ok || (head.headers.get('content-type') ?? '').includes('text/html')) {
    throw new Error(`${S.meta.file} is not downloaded. Run "npm run fetch-data", or pick the included 1% sample in the Data menu.`);
  }
  setStatus(`Loading ${fmt(S.meta.rows)} trips...`);
  await S.db.loadCsv({ csvFileUrl: `/data/${S.meta.file}`, outputTableName: 'trips' });

  S.rawHoods = await (await fetch('/data/neighborhoods.geojson')).json() as FeatureCollection<Geometry>;
  S.hoods = await S.db.getLayer('neighborhoods') as FeatureCollection<Geometry>;
  const hb = (S.hoods.bbox as number[]).slice(0, 4);
  S.heatBbox = hb;
  S.grid = { x0: hb[0], y0: hb[1], cw: (hb[2] - hb[0]) / HEAT_RES, ch: (hb[3] - hb[1]) / HEAT_RES, res: HEAT_RES };
  S.hoods.features.forEach((f, i) => {
    hoodFeature.set(hoodId(i), f);
    S.hoodNames[hoodId(i) - 1] = String((f.properties as Record<string, unknown> | null)?.name ?? `#${hoodId(i)}`);
  });
}

async function main() {
  if (!navigator.gpu) {
    setStatus('This page needs WebGPU (a recent Chrome or Edge).', true);
    return;
  }
  hooks.refresh = refresh;
  await chooseDataset();
  await loadData();

  setStatus('Starting the map...');
  S.map = new AutkMap(document.querySelector('canvas')!);
  await S.map.init();
  await addLayers();
  const restored = restoreState();
  setBasemap(S.basemap);
  // The drawing tool (autk-map) only reports shapes; what they mean is ours: a region joins a query's selection, an arrow too.
  S.drawer = new RegionDrawer(S.map, $('.map'), { color: () => activeQuery()?.sel.color ?? PALETTE[0] });
  S.drawer.events.on('region', ({ ring }) => addPolygon(ring));
  S.drawer.events.on('arrow', ({ from, to }) => addArrow(from, to));

  renderTools();
  renderRole();
  renderShow();
  wireRecurrent();
  wireControls();
  renderLegend();
  syncSplit();                                    // a link may have the small multiples open
  $<HTMLSelectElement>('#attr').value = S.attr;
  $<HTMLInputElement>('#estimate').checked = S.estimate && S.meta.scale !== 1;
  $<HTMLInputElement>('#t-start').min = $<HTMLInputElement>('#t-end').min = toInput(S.domain[0]);
  $<HTMLInputElement>('#t-start').max = $<HTMLInputElement>('#t-end').max = toInput(S.domain[1]);
  if (restored) setStatus('Restored the view from the link...');
  await refresh();
}

main().catch(e => { console.error(e); setStatus('Failed: ' + (e instanceof Error ? e.message : String(e)), true); });
