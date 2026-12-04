// The map: gray basemap, OSM vectors, neighborhoods to pick, and the layers each refresh rebuilds (regions, arrows, a heat
// map, pickup and dropoff dots). Reads the answers; asks no questions.
import * as d3 from 'd3';
import type { Feature, FeatureCollection, Geometry, Point } from 'geojson';
import { BASEMAPS, Basemap, DROPOFF_COLOR, HEAT_RAMP, HEAT_RES, HEAT_ROW0_IS_SOUTH, MANHATTAN, OSM_LAYERS, PICKUP_COLOR, PICK_LAYER, POINT_SIZE, gray } from './config';
import { $, Result, S, hoodFeature, queries, rgb } from './state';
import { saveState } from './link';
import { cell } from './timecard';
import { renderBasemapButtons } from './panels';
import { ColorMapDomainStrategy } from '@urban-toolkit/autk-core';
import type { ColorHEX, LonLat, Place } from '@urban-toolkit/autk-core';
import { lonLatToMerc } from './proj';

// ---------- layers ----------
export function featureCollection<G extends Geometry>(features: Feature<G>[]): FeatureCollection<G> { return { type: 'FeatureCollection', features }; }

let dynamicLayers: string[] = [];                              // layers rebuilt on every refresh

export function removeLayers(ids: string[]) { for (const id of ids) { try { S.map.removeLayer(id); } catch { /* not there */ } } }

export const plane = (ring: LonLat[]) => ring.map(([lon, lat]) => lonLatToMerc(lon, lat));

/** A place of a selection as a map feature: the neighborhood's own geometry, or the drawn region in the map plane. */
export function shapeFeature(place: Place): Feature<Geometry> | undefined {
  if (place.kind === 'feature') return hoodFeature.get(Number(place.id));
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [plane(place.ring)] } };
}

/** An arrow as three line segments in the map plane: the shaft and two barbs. */
export function arrowLines(a: LonLat, b: LonLat): Feature<Geometry>[] {
  const [ax, ay] = lonLatToMerc(a[0], a[1]), [bx, by] = lonLatToMerc(b[0], b[1]);
  const angle = Math.atan2(by - ay, bx - ax), len = Math.hypot(bx - ax, by - ay);
  const head = Math.min(len * 0.25, 700);
  const barb = (d: number): number[] => [bx + head * Math.cos(angle + d), by + head * Math.sin(angle + d)];
  const line = (...c: number[][]): Feature<Geometry> => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } });
  return [line([ax, ay], [bx, by]), line(barb(Math.PI - 0.45), [bx, by], barb(Math.PI + 0.45))];
}

/**
 * The density of all the queries that are shown as a heat map, summed, as one RGBA raster colored with HEAT_RAMP. The ramp
 * follows the square root of the count, relative to the busiest cell, so the shape shows even where one cell is far
 * busier than the rest. (A raster whose length is 4 x cells is read by autk-map as ready-made RGBA bytes.)
 */
/**
 * The heat map as one scalar band: the square root of each cell's share of the busiest cell, 0 where there is no trip. The map
 * colors it with `HEAT_COLORS` and makes it more opaque where there are more trips (`HEAT_OPACITY`), so empty cells vanish.
 */
export function heatCollection(grids: [number, number, number][][]): FeatureCollection<null> {
  const sum = new Float32Array(HEAT_RES * HEAT_RES);
  for (const cells of grids) for (const [i, j, n] of cells) sum[j * HEAT_RES + i] += n;
  let max = 1;
  for (const v of sum) if (v > max) max = v;
  const band = new Float32Array(HEAT_RES * HEAT_RES);
  for (let j = 0; j < HEAT_RES; j++) {
    const row = HEAT_ROW0_IS_SOUTH ? j : HEAT_RES - 1 - j;
    for (let i = 0; i < HEAT_RES; i++) band[row * HEAT_RES + i] = Math.sqrt(sum[j * HEAT_RES + i] / max);
  }
  return {
    type: 'FeatureCollection', bbox: S.heatBbox,
    features: [{ type: 'Feature', geometry: null, properties: { rasterResX: HEAT_RES, rasterResY: HEAT_RES, band_1: band } }],
  } as unknown as FeatureCollection<null>;
}
/** The legend's ramp (`HEAT_RAMP` from 0.12 up), as the stops of a sequential color map over the band's [0, 1]. */
const HEAT_COLORS = {
  type: 'sequential' as const,
  colors: d3.range(0, 1.001, 0.125).map(t => d3.color(HEAT_RAMP(0.12 + 0.88 * t))!.formatHex() as ColorHEX),
  domainSpec: { type: ColorMapDomainStrategy.USER as const, params: [0, 1] },
};
/** Opacity grows with the band from 0 (no trips), steeply at first so that sparse cells still show. */
const HEAT_OPACITY = { mode: 'far-zero' as const, zeroCenter: 0, opacityMin: 0, opacityMax: 1, gamma: 0.5 };

export function updateMapLayers(results: Result[]) {
  removeLayers(dynamicLayers);
  dynamicLayers = [];
  const add = (id: string) => dynamicLayers.push(id);
  // regions first, so arrows and points draw over them
  for (const r of results) {
    if (!r.q) continue;
    const feats = r.q.sel.places.map(shapeFeature).filter((f): f is Feature<Geometry> => !!f);
    if (!feats.length) continue;
    const id = `region-${r.q.id}`;
    S.map.loadCollection(id, { collection: featureCollection(feats), type: 'polygons' });
    S.map.updateRenderInfo(id, { color: rgb(r.color), opacity: 0.28, isColorMap: false });
    add(id);
  }
  for (const r of results) {
    if (!r.q || !r.q.sel.flows.length) continue;
    const id = `flows-${r.q.id}`;
    // the places an arrow joins are tinted too, so it is clear what it connects
    const ends = r.q.sel.flows.flatMap(f => [f.from, f.to]).map(shapeFeature).filter((f): f is Feature<Geometry> => !!f);
    S.map.loadCollection(`${id}-ends`, { collection: featureCollection(ends), type: 'polygons' });
    S.map.updateRenderInfo(`${id}-ends`, { color: rgb(r.color), opacity: 0.18, isColorMap: false });
    add(`${id}-ends`);
    S.map.loadCollection(id, { collection: featureCollection(r.q.sel.flows.flatMap(f => arrowLines(f.a, f.b))), type: 'polylines' });
    S.map.updateRenderInfo(id, { color: rgb(r.color), opacity: 1, polylinesWidth: 90, isColorMap: false });
    add(id);
  }
  // one heat map for every query shown that way, then the dots: pickups blue, dropoffs orange, whichever query they belong to
  const heats = results.filter(r => r.heat).map(r => r.heat!);
  if (heats.length) {
    const heat = heatCollection(heats);
    S.map.loadCollection('heat', { collection: heat, type: 'raster', property: 'band_1' });
    S.map.updateColorMap('heat', { colorMap: HEAT_COLORS });
    S.map.updateRaster('heat', { collection: heat, property: 'band_1', transferFunction: HEAT_OPACITY });
    S.map.updateRenderInfo('heat', { opacity: 0.9 });
    add('heat');
  }
  for (const [kind, color] of [[0, PICKUP_COLOR], [1, DROPOFF_COLOR]] as const) {
    const pts = results.flatMap(r => r.points.filter(p => p[2] === kind));
    if (!pts.length) continue;
    const id = kind === 0 ? 'trips-pickups' : 'trips-dropoffs';
    const feats: Feature<Point>[] = pts.map(([x, y]) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: lonLatToMerc(x, y) }, properties: {},
    }));
    S.map.loadCollection(id, { collection: featureCollection(feats), type: 'points' });
    S.map.updateRenderInfo(id, { color: rgb(color), opacity: 0.7, pointSize: POINT_SIZE, isColorMap: false });
    add(id);
  }
}

export function setBasemap(name: Basemap) {
  S.basemap = name;
  const vector = name === 'vector';
  for (const [layer] of OSM_LAYERS) S.map.updateRenderInfo(`osm-${layer}`, { isSkip: !vector });
  removeLayers(['base']);
  const source = BASEMAPS[name].source;
  if (source) S.map.loadTiles('base', { source });
  renderBasemapButtons();
  saveState();
}

export function fitManhattan() {
  const [x0, y0] = lonLatToMerc(MANHATTAN[0], MANHATTAN[1]);
  const [x1, y1] = lonLatToMerc(MANHATTAN[2], MANHATTAN[3]);
  S.map.fitBounds([x0, y0, x1, y1]);
}

/** The layers that are always there: OSM vectors (bottom), then the neighborhoods you pick from. */
export async function addLayers() {
  for (const [name, color] of OSM_LAYERS) {      // loaded first: layers draw in the order they are added
    const fc = await (await fetch(`/data/osm-${name}.geojson`)).json();
    S.map.loadCollection(`osm-${name}`, { collection: fc, type: name });
    S.map.updateRenderInfo(`osm-${name}`, { color, opacity: 1, isColorMap: false });
  }
  S.map.loadCollection(PICK_LAYER, { collection: S.hoods, type: 'polygons' });
  S.map.updateRenderInfo(PICK_LAYER, { color: gray(120), opacity: 0.1, isColorMap: false, isClick: true });
  fitManhattan();
  S.map.draw();
}
