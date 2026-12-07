"""Build the Nordschleife track + terrain from real data.

Inputs:
  1. OSM centreline GeoJSON (clockwise loop, ODbL, (c) OpenStreetMap contributors)
  2. A folder of Terrarium elevation tiles at zoom 14 (AWS Open Data "Terrain Tiles")
Outputs:
  src/tracks/nordschleife.json         centreline in metres [x, z, y] + width per point
  assets/terrain/nordschleife.bin      uint16 little-endian heightmap, metres = value * 0.02
  assets/terrain/nordschleife.json     heightmap placement
Usage: python3 build-nordschleife.py track.geojson tiles_dir repo_root
"""
import sys, json, math, os
import numpy as np
from PIL import Image

geo, tiles, root = sys.argv[1:4]
d = json.load(open(geo))
coords = d['geometry']['coordinates']
segs = d['properties']['sourceSegments']
lon0, lat0 = 6.9628, 50.3591
KX = 111320 * math.cos(math.radians(lat0)); KZ = 110574
def to_local(lon, lat): return ((lon - lon0) * KX, -(lat - lat0) * KZ)   # x east, z south (map north = -Z)

# ---------------- heightmap mosaic ----------------
Z = 14
def tile_xy(lon, lat):
    n = 2 ** Z; return (lon + 180) / 360 * n, (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * n
files = [f for f in os.listdir(tiles) if f.startswith(f'{Z}_')]
xs = sorted({int(f.split('_')[1]) for f in files}); ys = sorted({int(f.split('_')[2][:-4]) for f in files})
mos = np.zeros((len(ys) * 256, len(xs) * 256), np.float32)
for f in files:
    _, x, y = f[:-4].split('_'); x, y = int(x), int(y)
    a = np.asarray(Image.open(os.path.join(tiles, f)).convert('RGB')).astype(np.float32)
    h = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    mos[(y - ys[0]) * 256:(y - ys[0] + 1) * 256, (x - xs[0]) * 256:(x - xs[0] + 1) * 256] = h
def dem(lon, lat):
    tx, ty = tile_xy(lon, lat)
    px = (tx - xs[0]) * 256 - 0.5; py = (ty - ys[0]) * 256 - 0.5
    x0 = np.floor(px).astype(int); y0 = np.floor(py).astype(int); fx = px - x0; fy = py - y0
    x0 = np.clip(x0, 0, mos.shape[1] - 2); y0 = np.clip(y0, 0, mos.shape[0] - 2)
    return (mos[y0, x0] * (1 - fx) * (1 - fy) + mos[y0, x0 + 1] * fx * (1 - fy) + mos[y0 + 1, x0] * (1 - fx) * fy + mos[y0 + 1, x0 + 1] * fx * fy)

# local grid, 10 m resolution
RES = 10.0
pts = np.array([to_local(*c) for c in coords])
minx, minz = pts.min(0) - 2600; maxx, maxz = pts.max(0) + 2600
W = int((maxx - minx) / RES) + 1; H = int((maxz - minz) / RES) + 1
gx = minx + np.arange(W) * RES; gz = minz + np.arange(H) * RES
GX, GZ = np.meshgrid(gx, gz)
LON = lon0 + GX / KX; LAT = lat0 - GZ / KZ
height = dem(LON, LAT)
print('grid', W, H, 'height range', height.min(), height.max())

# ---------------- centreline: resample to 2 m, heights smoothed ----------------
P = pts.copy()
# per-vertex width from OSM segments
wid = np.zeros(len(P))
for i, s in enumerate(segs):
    end = segs[i + 1]['fromSegment'] if i + 1 < len(segs) else len(P)
    wid[s['fromSegment']:end + 1] = s['widthM']
# drop duplicate closing point
if np.hypot(*(P[0] - P[-1])) < 0.5: P = P[:-1]; wid = wid[:-1]
seg = np.hypot(*np.diff(np.vstack([P, P[:1]]), axis=0).T); cum = np.r_[0, np.cumsum(seg)]
L = cum[-1]; S = np.arange(0, L, 2.0)
Pc = np.vstack([P, P[:1]]); Wc = np.r_[wid, wid[:1]]
x = np.interp(S, cum, Pc[:, 0]); z = np.interp(S, cum, Pc[:, 1]); w = np.interp(S, cum, Wc)
# light smoothing of the polyline (OSM corners are vertices) - circular moving average, 3 passes
def circ_smooth(a, k):
    return np.convolve(np.r_[a[-k:], a, a[:k]], np.ones(2 * k + 1) / (2 * k + 1), 'valid')
for _ in range(2): x = circ_smooth(x, 3); z = circ_smooth(z, 3)
w = circ_smooth(w, 25)
y = dem(lon0 + x / KX, lat0 - z / KZ)
for _ in range(6): y = circ_smooth(y, 15)      # ~60 m window: removes DEM noise / canopy
print('track length', L, 'elev', y.min(), y.max())
out = {
    'name': 'Nürburgring Nordschleife',
    'attribution': 'Track geometry (c) OpenStreetMap contributors, ODbL. Elevation: AWS Terrain Tiles (SRTM and other open sources).',
    'points': [[round(a, 2), round(b, 2), round(c, 2)] for a, b, c in zip(x, z, y)],
    'widths': [round(v, 1) for v in w],
}
json.dump(out, open(os.path.join(root, 'src/tracks/nordschleife.json'), 'w'), separators=(',', ':'))

# ---------------- heightmap: flatten corridor to road height ----------------
# rasterise distance to track & road height (nearest centreline sample) on the grid
from scipy.ndimage import distance_transform_edt
mask = np.ones((H, W), bool); road_y = np.zeros((H, W), np.float32)
ix = np.clip(((x - minx) / RES).round().astype(int), 0, W - 1); iz = np.clip(((z - minz) / RES).round().astype(int), 0, H - 1)
mask[iz, ix] = False; road_y[iz, ix] = y
dist, (ni, nj) = distance_transform_edt(mask, return_indices=True)
dist *= RES; ry = road_y[ni, nj]
# within 12 m: road height - 0.6 (terrain sits just under the road/verge meshes); 12..60 m: blend back to DEM
t = np.clip((dist - 12) / 48, 0, 1); t = t * t * (3 - 2 * t)
height2 = (ry - 0.6) * (1 - t) + height * t
v = np.clip(np.round(height2 * 50), 0, 65535).astype('<u2')
v.tofile(os.path.join(root, 'assets/terrain/nordschleife.bin'))
json.dump({'minX': float(minx), 'minZ': float(minz), 'res': RES, 'width': W, 'height': H, 'scale': 0.02, 'format': 'uint16le',
           'attribution': 'Elevation: AWS Terrain Tiles (Mapzen/Tilezen, SRTM, EU-DEM and others)'},
          open(os.path.join(root, 'assets/terrain/nordschleife.json'), 'w'))
print('done')
