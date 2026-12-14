# TaxiVis in Autark

New York taxi trips from 2013, explored in the browser with [Autark](https://autarkjs.org/): a WebGPU map (`autk-map`), an
in-browser SQL database (`autk-db`, DuckDB) and charts (`autk-plot`). A reimagining of TaxiVis (Ferreira et al., TVCG 2013):
queries are neighborhoods, drawn regions and arrows on the map, each with its own time window, and every view is a SQL answer.

## Running

    npm install
    npm run dev          # http://localhost:5173

That runs on the data in git, a 1% sample of January 2013 (144,897 trips). For the full datasets, download them once
(116 MB compressed, about 470 MB unpacked into `public/data/`) and pick them in the page's "Data" menu:

    npm run fetch-data              # both: the January 10% sample and the blizzard week
    npm run fetch-data -- blizzard  # or only one (ids: jan, blizzard)

Verification:

    npm test             # selection actions, SQL filters, undo and URL restoration
    npm run build        # TypeScript check and production bundle

The tests load the app modules and the Autark packages in Node; they do not exercise WebGPU or browser gestures.

Needs a browser with WebGPU (recent Chrome or Edge). Autark is pinned to `5.0.0-rc.3` in `package.json`.

## Data

| Dataset (id) | File | Trips | Where |
| --- | --- | --- | --- |
| January 2013, 1% sample (`jan1`, the default) | `trips-2013-01-1pct.csv`, 17 MB | 144,897 | in git |
| January 2013, 10% sample (`jan`) | `trips-2013-01-10pct.csv`, 166 MB | 1,443,918 | [release `data-2013`](https://github.com/ctsilva/taxivis-autark/releases/tag/data-2013), `npm run fetch-data` |
| Blizzard week, Feb 4-10 2013, every trip (`blizzard`) | `trips-2013-02-04-week.csv`, 305 MB | 3,185,858 | the same release |

The neighborhoods, the OSM layers (`public/data/osm-*.geojson`, 12 MB), `datasets.json` and the `*.meta.json` files are in
git. The 1% sample is a 10% Bernoulli sample (seed 42) of the 10% file, so its counts are scaled by 100 for the full-data
estimate. Everything else was prepared from the raw records, which you only need to rebuild the files:


    python3 -m venv .venv && .venv/bin/pip install duckdb
    .venv/bin/python scripts/prepare.py     # 10% sample of January 2013 -> public/data/trips-2013-01-10pct.csv + .meta.json
    node scripts/osm-layers.mjs             # OSM water, parks, roads (Manhattan) -> public/data/osm-*.geojson

`prepare.py` reads the 2013 FOIL trip records; by default the January file with trips and fares already joined, at
`~/data/FOIL2013/processed/2013_01_merged.csv` (`--src` to change it).

`public/data/neighborhoods.geojson` is in git. It was converted from the original TaxiVis `data/neighborhoods.txt` with
`scripts/regions.py <neighborhoods.txt>`, which also repairs the 11 polygons that cross themselves.

The second dataset is every trip of one week, Mon Feb 4 to Sun Feb 10 2013, with the Feb 8-9 blizzard in the middle (3.19 million trips, 305 MB; the page needs a few GB of free memory to open it). It is built from the raw FOIL files, which `prepare.py` joins itself:

    .venv/bin/python scripts/prepare.py --trips ~/data/FOIL2013/Tripdata_2013/trip_data_2.csv \
      --fares ~/data/FOIL2013/Faredata_2013/trip_fare_2.csv --rate 1 --start 2013-02-04 --end 2013-02-11 \
      --out public/data/trips-2013-02-04-week.csv

Pick it with the "Data" menu in the page header; the choice is in the URL as `#data=blizzard`, and changing it restarts the page on that dataset. To add another dataset, prepare its CSV and list it in `public/data/datasets.json` (label, title, metadata file, default time window).

The page loads one table, `trips`, one row per trip:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | INTEGER | row number |
| `pickup_t`, `dropoff_t` | TIMESTAMP | New York wall clock, as in the source, no time zone |
| `px`, `py`, `dx`, `dy` | DOUBLE | pickup and dropoff lon/lat |
| `pu_nbhd`, `do_nbhd` | SMALLINT | neighborhood id (0 = none), found when the data is prepared |
| `duration`, `distance`, `fare`, `tip`, `passengers` | numeric | attributes for the histogram and scatter plot; fare per mile is computed from `fare` and `distance` (trips under 0.1 mile have none) |
| `dow`, `hour` | TINYINT | from `pickup_t`, for recurrent selection |

## Using it

| Do this | To get this |
| --- | --- |
| Double-click a neighborhood (Pick tool) | A new query, in the next color (again to remove it) |
| Polygon / Rectangle tool | Draw a region (click corners and double-click or Enter, or drag a rectangle): a new query |
| Arrow tool | Drag from inside one place (a neighborhood or a region you drew) to inside another: trips from the first to the second, as a new query |
| Hold Shift while doing any of these | Add to the active query instead of starting a new one (a union) |
| `Undo` (Cmd/Ctrl-Z) | Remove the last thing added to the active query (an emptied query disappears) |
| Pickups / Dropoffs / Either end | Which end of a trip the active query's neighborhoods must contain |
| `+ New query`, click a query row | Compare several; the row's color is its region, arrow and chart lines |
| Show trips as: Auto / Dots / Heat map | Dots (up to 20,000 trips per query, a random sample above), or one density heat map (yellow to red) of the queries shown that way; Auto switches to the heat map above 20,000 trips |
| Show trips as: Neighborhoods | Color each neighborhood by the trips of all queries that end there (where people go) or start there; the busiest are listed with their counts, and hovering a neighborhood shows its count |
| Attributes card: min / max fields | Keep only the active query's trips with an attribute in that range (duration, distance, fare, tip, fare per mile); empty is no limit |
| `Keep as a range` (scatter plot) | Turn the brushed box's attribute range into a range of the active query |
| The menu on "Trips per hour" | Show the mean of an attribute per hour instead of the count (fare per mile, tip...); hours with no trip leave a gap |
| `Small multiples` (top right of the map) | One small map per day of the active query's time (its window, and the days its recurrent selection keeps), or one per query, each with its own line in a chart by hour of the day. All maps share one color scale and show the area the big map shows |
| `Export CSV` | Download the trips of every query (with its time, ranges and the scatter plot brush), with a `query` column and the neighborhood names; at most 250,000 trips |
| Drag across "Trips per hour" | Set the active query's time window (every query has its own; their windows show as colored bars on the chart) |
| Drag a box on the scatter plot (time of day against an attribute) | Focus the map, the counts and the distribution on those trips; click outside the box to clear it |
| From / To, the arrows, the step | Set the window by hand, or slide it by a step |
| Weekday and hour cells (click or drag), presets | Recurrent selection, also per query: inside the window, count only those weekdays and hours (e.g. Mondays, 8 to 10 h). The time series and the weekly rhythm chart shade what is kept |
| `Esc` | Cancel a shape in progress, then leave the drawing tool, then clear every query |

On the map, as in TaxiVis, dots are colored by trip end, **blue for pickups and orange for dropoffs**, whichever query they belong
to; a query's own color (green, purple, brown, ...) is its region, arrow and chart lines, and avoids blue and orange on purpose.

## How the app uses the selection abstractions

The selection model is Autark's. Four parts, and where each shows up:

| Part | In Autark | Used here |
| --- | --- | --- |
| **Region** | `RegionDrawer` (`autk-map`): polygon, rectangle and arrow tools that report lon/lat | `main.ts`: `new RegionDrawer(...)`, then `events.on('region', ...)` and `events.on('arrow', ...)` call `addPolygon` and `addArrow` |
| **Selection** | `NamedSelection` (`autk-core`): places, flows, a name, a color, `change` events, undo | each `Query` in `src/sql.ts` holds one (`q.sel`); `src/selection.ts` only edits it (`addPlace`, `removePlace`, `addFlow`, `undo`) |
| **Resolver** | `TableLayout` and `selectionSql` (`autk-db`): a selection and a table's layout in, SQL out | `TRIPS` in `src/sql.ts` is the layout of the `trips` table; `regionSql(q)` is one call to `selectionSql` |
| **Consumers** | the map, the plots, `autk-db` read the selection | `src/mapview.ts` draws `q.sel.places` and `q.sel.flows`; `src/engine.ts` asks the database with `regionSql`; the color `q.sel.color` is every chart's color for that query |

Two details worth reading:

- **Change events drive the redraw.** `watch(q)` in `src/state.ts` listens to a selection's `change`, and any edit then calls
  `scheduleRefresh()`. It waits until the current action has finished, so removing an emptied query and editing its selection
  produce one refresh of the final state. Picking, drawing, undo and a query restored from the link all go through it.
- **A page can change how a region is written in SQL.** `selectionSql` writes a region inline by default. TaxiVis asks the same
  region many times (series, weekly, histogram...), so `regionSql` passes a `region` option that points at a table of trip ids
  computed once (`ensureTables` in `src/engine.ts`).

## Files

| File | Role |
| --- | --- |
| `main.ts` | Startup and the refresh loop: a change updates the state, then `refresh()` asks the engine, draws the map and sidebar, and saves the URL. Its header lists the modules below |
| `src/config.ts` | Constants, colors, limits, basemaps: change a look here |
| `src/state.ts` | What the page remembers (`S`, `queries`, `tpl`) and small helpers |
| `src/engine.ts` | The SQL questions per query (series, weekly rhythm, histogram, scatter, dots or heat grid) |
| `src/mapview.ts` | Map layers: basemap, neighborhoods, regions, arrows, heat map, dots |
| `src/panels.ts` | Sidebar: query list, controls, legend, tools, the four charts |
| `src/timecard.ts` | The Time card: window and recurrent selection of the active query |
| `src/selection.ts` | Making queries: edits a query's `NamedSelection` for picks, drawn regions, arrows, undo |
| `src/wire.ts` | Buttons and fields wired to the state |
| `src/link.ts` | Save and restore the view in the URL |
| `src/sql.ts` | Queries -> SQL; the only code that knows the table's columns. A drawn polygon is tested against the trips once into a table of ids (`reg_*`) that every view then joins on |
| `src/urlstate.ts` | The view (queries with their times, display settings) as a readable URL hash (`#q=pickup;hood:midtown;from:...&show=heat`), so a link reproduces it |
| `src/multiples.ts` | The small multiples: a 2D canvas per day or query, and the chart by hour of the day |
| `src/autkplot.ts` | All four charts, drawn with `autk-plot`: the scatter plot, the trips-per-hour and weekly line charts, and the histogram (a bar chart). The line charts and the histogram are plots the app registers with `registerPlot`, and the window and recurrent shading are drawn through an overlay callback the page passes in |
| `src/proj.ts` | The SQL version of the EPSG:3395 projection; the JavaScript one is autk-map's `lonLatToCrs` |
| `scripts/` | Data preparation (above) |
| `tests/` | Selection actions, SQL filters, undo and URL restoration, run in Node |

## License

The code is under the [MIT License](LICENSE). The trip records are the NYC Taxi and Limousine Commission's 2013 data,
and `public/data/neighborhoods.geojson` comes from the original [TaxiVis](https://github.com/vida-nyu/taxivis). The map
layers `public/data/osm-*.geojson` are © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, available
under the Open Database License.
