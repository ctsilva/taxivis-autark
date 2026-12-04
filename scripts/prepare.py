"""Prepare the trips table for the browser: clean, sample, add derived columns, write CSV + meta.json.

    .venv/bin/python scripts/prepare.py --rate 0.10 --out public/data/trips-2013-01-10pct.csv

Input: either a merged TaxiVis CSV (trip + fare joined), by default ~/data/FOIL2013/processed/2013_01_merged.csv, or
the raw FOIL trip and fare files, which are joined here (--trips / --fares):

    .venv/bin/python scripts/prepare.py --trips ~/data/FOIL2013/Tripdata_2013/trip_data_2.csv \\
      --fares ~/data/FOIL2013/Faredata_2013/trip_fare_2.csv --rate 1 --start 2013-02-04 --end 2013-02-11 \\
      --out public/data/trips-2013-02-04-week.csv

Each output CSV gets a metadata file next to it (<name>.meta.json); public/data/datasets.json lists what the page offers.
Uses DuckDB (pip install duckdb); the neighborhood join needs DuckDB's spatial extension (downloaded once).
"""
import argparse, json, os, time
import duckdb

ap = argparse.ArgumentParser()
ap.add_argument('--src', default=os.path.expanduser('~/data/FOIL2013/processed/2013_01_merged.csv'))
ap.add_argument('--trips', help='raw FOIL trip_data file (use with --fares instead of --src)')
ap.add_argument('--fares', help='raw FOIL trip_fare file')
ap.add_argument('--regions', default='public/data/neighborhoods.geojson')
ap.add_argument('--out', default='public/data/trips-2013-01-10pct.csv')
ap.add_argument('--rate', type=float, default=0.10, help='fraction of trips kept (1 = all)')
ap.add_argument('--seed', type=int, default=42)
ap.add_argument('--start', default='2013-01-01', help='first day kept')
ap.add_argument('--end', default='2013-02-01', help='day after the last day kept')
a = ap.parse_args()

con = duckdb.connect()
con.execute('INSTALL spatial; LOAD spatial;')
t0 = time.time()
def log(m): print(f'[{time.time() - t0:6.1f}s] {m}', flush=True)

# Neighborhood bounds, padded a little: the bbox the clean step keeps.
con.execute(f"CREATE TABLE nb AS SELECT CAST(id AS SMALLINT) id, geom FROM ST_Read('{a.regions}')")
x0, y0, x1, y1 = con.execute('SELECT min(ST_XMin(geom)), min(ST_YMin(geom)), max(ST_XMax(geom)), max(ST_YMax(geom)) FROM nb').fetchone()
x0, y0, x1, y1 = x0 - .05, y0 - .05, x1 + .05, y1 + .05
log(f'bbox {x0:.3f},{y0:.3f} .. {x1:.3f},{y1:.3f}')

if a.trips:
    # Raw files: filter each to the days wanted first (the files hold a whole month), then join on the trip's identity.
    lo, hi = f"TIMESTAMP '{a.start}'", f"TIMESTAMP '{a.end}'"
    con.execute(f"""CREATE TABLE tr AS SELECT medallion, hack_license, vendor_id, CAST(pickup_datetime AS TIMESTAMP) pickup_t,
        CAST(dropoff_datetime AS TIMESTAMP) dropoff_t, passenger_count passengers, trip_distance distance,
        pickup_longitude px, pickup_latitude py, dropoff_longitude dx, dropoff_latitude dy
      FROM read_csv('{a.trips}', header=true, normalize_names=true)
      WHERE CAST(pickup_datetime AS TIMESTAMP) >= {lo} AND CAST(pickup_datetime AS TIMESTAMP) < {hi}""")
    con.execute(f"""CREATE TABLE fa AS SELECT medallion, hack_license, vendor_id, CAST(pickup_datetime AS TIMESTAMP) pickup_t,
        fare_amount fare, tip_amount tip
      FROM read_csv('{a.fares}', header=true, normalize_names=true)
      WHERE CAST(pickup_datetime AS TIMESTAMP) >= {lo} AND CAST(pickup_datetime AS TIMESTAMP) < {hi}""")
    con.execute("""CREATE TABLE raw AS SELECT tr.pickup_t, tr.dropoff_t, px, py, dx, dy, distance, fa.fare, fa.tip, passengers
      FROM tr JOIN fa USING (medallion, hack_license, vendor_id, pickup_t)""")
    log(f"trips {con.execute('SELECT count(*) FROM tr').fetchone()[0]:,}, fares {con.execute('SELECT count(*) FROM fa').fetchone()[0]:,}")
else:
    con.execute(f"""
CREATE TABLE raw AS SELECT
  CAST(pickup_time AS TIMESTAMP) pickup_t, CAST(dropoff_time AS TIMESTAMP) dropoff_t,
  pickup_long px, pickup_lat py, dropoff_long dx, dropoff_lat dy,
  distance, fare_amount fare, tip_amount tip, passengers
FROM read_csv('{a.src}', header=true, columns={{
  'pickup_time':'VARCHAR','dropoff_time':'VARCHAR','pickup_long':'DOUBLE','pickup_lat':'DOUBLE',
  'dropoff_long':'DOUBLE','dropoff_lat':'DOUBLE','id_taxi':'VARCHAR','distance':'DOUBLE',
  'fare_amount':'DOUBLE','surcharge':'DOUBLE','mta_tax':'DOUBLE','tip_amount':'DOUBLE',
  'tolls_amount':'DOUBLE','payment_type':'VARCHAR','passengers':'INTEGER','f1':'INTEGER',
  'f2':'INTEGER','f3':'INTEGER','f4':'INTEGER'}})""")
total = con.execute('SELECT count(*) FROM raw').fetchone()[0]
log(f'read {total:,} rows')

con.execute(f"""
CREATE TABLE clean AS SELECT *, CAST(date_diff('second', pickup_t, dropoff_t) AS INTEGER) duration FROM raw
WHERE pickup_t >= TIMESTAMP '{a.start}' AND pickup_t < TIMESTAMP '{a.end}'
  AND px BETWEEN {x0} AND {x1} AND dx BETWEEN {x0} AND {x1}
  AND py BETWEEN {y0} AND {y1} AND dy BETWEEN {y0} AND {y1}
  AND distance > 0 AND distance <= 100 AND fare >= 0 AND fare <= 500
  AND date_diff('second', pickup_t, dropoff_t) BETWEEN 1 AND 14400""")
kept = con.execute('SELECT count(*) FROM clean').fetchone()[0]
log(f'clean: kept {kept:,}, dropped {total - kept:,}')

sample = '' if a.rate >= 1 else f'USING SAMPLE {a.rate * 100}% (bernoulli, {a.seed})'
con.execute(f'CREATE TABLE s AS SELECT * FROM clean {sample}')
n = con.execute('SELECT count(*) FROM s').fetchone()[0]
log(f'sampled {n:,}')

# Neighborhood ids by spatial join (0 = outside every neighborhood).
for pre, x, y in (('pu', 'px', 'py'), ('do', 'dx', 'dy')):
    con.execute(f'ALTER TABLE s ADD COLUMN rid BIGINT')
    con.execute('UPDATE s SET rid = rowid')
    con.execute(f"""CREATE TABLE j AS SELECT s.rid, min(nb.id) nid FROM s
                    JOIN nb ON ST_Contains(nb.geom, ST_Point(s.{x}, s.{y})) GROUP BY s.rid""")
    con.execute(f'ALTER TABLE s ADD COLUMN {pre}_nbhd SMALLINT')
    con.execute(f'UPDATE s SET {pre}_nbhd = coalesce((SELECT nid FROM j WHERE j.rid = s.rid), 0)')
    con.execute('DROP TABLE j; ALTER TABLE s DROP COLUMN rid')
    log(f'{pre}_nbhd done')

con.execute(f"""COPY (
  SELECT CAST(row_number() OVER (ORDER BY pickup_t, px, py) - 1 AS INTEGER) id,
    strftime(pickup_t, '%Y-%m-%d %H:%M:%S') pickup_t,   -- dropoff time is not needed: duration is kept
   
    round(px, 5) px, round(py, 5) py, round(dx, 5) dx, round(dy, 5) dy, pu_nbhd, do_nbhd,
    duration, round(distance, 2) distance, round(fare, 2) fare, round(tip, 2) tip, passengers,
    CAST(dayofweek(pickup_t) AS TINYINT) dow, CAST(hour(pickup_t) AS TINYINT) AS "hour"
  FROM s ORDER BY pickup_t, px, py) TO '{a.out}' (HEADER, DELIMITER ',')""")
size = os.path.getsize(a.out)
stats = con.execute("""SELECT count(*), sum(pu_nbhd = 0), sum(do_nbhd = 0) FROM s""").fetchone()
meta = {'file': os.path.basename(a.out), 'source': os.path.basename(a.trips or a.src), 'rate': a.rate, 'scale': 1 / a.rate,
        'seed': a.seed, 'start': a.start, 'end': a.end, 'rows': stats[0], 'bbox': [x0, y0, x1, y1],
        'dropped': total - kept, 'raw_rows': total, 'pickups_outside_neighborhoods': stats[1],
        'dropoffs_outside_neighborhoods': stats[2], 'dow': '0 = Sunday', 'bytes': size}
json.dump(meta, open(os.path.splitext(a.out)[0] + '.meta.json', 'w'), indent=1)
log(f'wrote {a.out} ({size / 1e6:.1f} MB), {stats[1]:,} pickups and {stats[2]:,} dropoffs outside neighborhoods')
