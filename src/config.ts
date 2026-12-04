// Constants and the basemap choices. Change a look or a limit here.
import * as d3 from 'd3';
import { TILE_SOURCES } from '@urban-toolkit/autk-map';

// ---------- constants ----------
// Colors for queries (regions, arrows and chart lines). Blue and orange are left out on purpose: as in TaxiVis they
// are the pickup and dropoff dots on the map, and a query must not look like one of them.
export const PALETTE = ['#2ca02c', '#9467bd', '#8c564b', '#e377c2', '#008b8b', '#b8860b'];
export const PICKUP_COLOR = '#1f77b4';
export const DROPOFF_COLOR = '#ff7f0e';
export const HEAT_RAMP = d3.interpolateYlOrRd;     // heat maps: few trips pale yellow, many dark red
export const ALL_COLOR = '#555555';
export const POINT_LIMIT = 20000;           // trips drawn per query
export const POINT_SIZE = 22;               // map metres
export const HEAT_RES = 640;                // the heat map is a HEAT_RES x HEAT_RES grid over the neighborhoods' extent
export const SCATTER_N = 4000;              // trips sampled per query for the scatter plot
// Autk-map's raster quad maps texture row 0 to the bbox's minimum y, so row 0 is the south edge. If a heat map ever
// shows upside down, this is the switch.
export const HEAT_ROW0_IS_SOUTH = true;
export const MANHATTAN = [-74.03, 40.69, -73.90, 40.88];   // lon/lat box the view starts on
export const PICK_LAYER = 'neighborhoods';
export const NY_WALL = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 1000;

export const gray = (v: number) => ({ r: v, g: v, b: v, alpha: 1 });
// OSM context for the "Gray vectors" basemap, bottom to top (extracted by scripts/osm-layers.mjs; Manhattan only).
export const OSM_LAYERS: ['surface' | 'water' | 'parks' | 'roads', ReturnType<typeof gray>][] = [
  ['surface', gray(236)], ['water', gray(204)], ['parks', gray(224)], ['roads', gray(255)],
];
export const BASEMAPS = {
  gray: { label: 'Gray tiles', source: {
    urlTemplate: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles: Esri, HERE, Garmin, OpenStreetMap contributors, and the GIS User Community', maxZoom: 16 } },
  vector: { label: 'Gray vectors (Manhattan)', source: null },
  osm: { label: 'OpenStreetMap', source: TILE_SOURCES.openStreetMap },
} as const;
export type Basemap = keyof typeof BASEMAPS;
