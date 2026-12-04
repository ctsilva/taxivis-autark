"""Convert the TaxiVis neighborhoods.txt into GeoJSON (public/data/neighborhoods.geojson).

Format of neighborhoods.txt: a count, then per neighborhood: name, number of parts, and per part
the number of points followed by one "lon lat" line per point. There are no ids in the file;
we use the 1-based position in the file (0 means "no neighborhood" in the trips table).
"""
import json, os, sys, tempfile
import duckdb
if len(sys.argv) < 2: sys.exit('usage: regions.py <TaxiVis data/neighborhoods.txt> [out.geojson]')
src = sys.argv[1]
out = sys.argv[2] if len(sys.argv) > 2 else 'public/data/neighborhoods.geojson'
lines = [l.strip() for l in open(src, encoding='utf-8', errors='replace') if l.strip()]
n, i, feats = int(lines[0]), 1, []
for k in range(n):
    name, parts = lines[i], int(lines[i + 1]); i += 2
    polys = []
    for _ in range(parts):
        npts = int(lines[i]); i += 1
        ring = [[float(v) for v in lines[i + j].split()] for j in range(npts)]; i += npts
        if ring[0] != ring[-1]: ring.append(ring[0])
        polys.append([ring])
    geom = ({'type': 'Polygon', 'coordinates': polys[0]} if parts == 1
            else {'type': 'MultiPolygon', 'coordinates': polys})
    feats.append({'type': 'Feature', 'properties': {'id': k + 1, 'name': name}, 'geometry': geom})
assert i == len(lines), (i, len(lines))
# The source polygons are not all valid (11 of 132 self-intersect), and autk-db / DuckDB (GEOS) throws
# "TopologyException: side location conflict" on them. Repair them, keep the polygon parts only.
tmp = tempfile.mkdtemp()
raw = os.path.join(tmp, 'raw.geojson')
json.dump({'type': 'FeatureCollection', 'features': feats}, open(raw, 'w'))
con = duckdb.connect(); con.execute('INSTALL spatial; LOAD spatial;')
rows = con.execute(f"""SELECT id, name, ST_IsValid(geom) AS ok,
    ST_AsGeoJSON(ST_CollectionExtract(ST_MakeValid(geom), 3)) AS g FROM ST_Read('{raw}') ORDER BY id""").fetchall()
fixed = []
for (nid, name, ok, g) in rows:
    geom = json.loads(g)
    assert geom['type'] in ('Polygon', 'MultiPolygon'), (name, geom['type'])
    fixed.append({'type': 'Feature', 'properties': {'id': nid, 'name': name}, 'geometry': geom})
bad = [r[1] for r in rows if not r[2]]
json.dump({'type': 'FeatureCollection', 'features': fixed}, open(out, 'w'))
print(len(fixed), 'neighborhoods;', sum(f['geometry']['type'] == 'MultiPolygon' for f in fixed), 'multipart;',
      len(bad), 'repaired:', ', '.join(bad))
