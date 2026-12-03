#!/usr/bin/env python3
"""Pull the Iloilo City layers out of the main app's single HTML file into src/data/city/iloilo.json.

Everything comes from data the app already bundles, in the app's own local metres (x east, z south):
  * roads and buildings: the OpenStreetMap squares saved in <script id="embedded-bike-network-save">
  * land, rivers, districts, bridges, places: const CITY
  * flood hazard classes: the FLOOD.src picture, sampled onto a 20 m grid
  * pumping stations (DRN_PS), EV chargers (EV_SITES), city entry gates (PV_GATES), quake scenarios (DS_EQ)

Usage: python3 tools/extract-city.py ../iloilo-city-3d-mobility-v19.77-fixes.html src/data/city/iloilo.json
"""
import base64, io, json, math, re, sys

src, dst = sys.argv[1], sys.argv[2]
S = open(src, encoding='utf-8').read()
dec = json.JSONDecoder()

def const_json(name):
    i = S.index('const %s=' % name) + len('const %s=' % name)
    return dec.raw_decode(S[i:])[0]

def js_block(start):
    """The text of a JS array/object literal that starts at `start` (balanced brackets, strings skipped)."""
    i = S.index(start); j = i + len(start) - 1; open_ch = S[j]; close_ch = ']' if open_ch == '[' else '}'
    depth = 0; k = j; q = None
    while True:
        c = S[k]
        if q:
            if c == '\\': k += 1
            elif c == q: q = None
        elif c in '\'"`': q = c
        elif c in '[{': depth += 1
        elif c in ']}':
            depth -= 1
            if depth == 0: return S[j:k + 1]
        k += 1

def js_to_json(t):
    """Good enough for the app's literal tables: quote keys, single to double quotes, drop comments and trailing commas."""
    t = re.sub(r'//[^\n]*', '', t)
    out = []; i = 0; n = len(t)
    while i < n:                       # single-quoted strings -> JSON strings
        c = t[i]
        if c == "'":
            j = i + 1; buf = []
            while t[j] != "'":
                if t[j] == '\\': buf.append(t[j + 1]); j += 2; continue
                buf.append(t[j]); j += 1
            out.append(json.dumps(''.join(buf))); i = j + 1
        elif c == '"':
            j = i + 1
            while t[j] != '"': j += 2 if t[j] == '\\' else 1
            out.append(t[i:j + 1]); i = j + 1
        else: out.append(c); i += 1
    t = ''.join(out)
    t = re.sub(r'([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', t)
    t = re.sub(r',\s*([\]}])', r'\1', t)
    t = re.sub(r'\btrue\b', 'true', t)
    return json.loads(t)

# ---- projection (same as the app's llToLocal / localToLL)
DATA = const_json('DATA'); G = DATA['meta']['geo']
RE = 6378137.0; C0 = math.cos(math.radians(G['lat0'])); MY0 = math.asinh(math.tan(math.radians(G['lat0']))); LON0R = math.radians(G['lon0'])
def ll_to_local(lat, lon):
    e = (math.radians(lon) - LON0R) * RE * C0; n = (math.asinh(math.tan(math.radians(lat))) - MY0) * RE * C0
    return [e - G['oe'], -(n - G['on'])]
def local_to_ll(x, z):
    e = x + G['oe']; n = -z + G['on']
    return [math.degrees(math.atan(math.sinh(n / (RE * C0) + MY0))), G['lon0'] + math.degrees(e / (RE * C0))]

CITY = const_json('CITY')
a = S.index('<script id="embedded-bike-network-save" type="application/json">'); a = S.index('>', a) + 1
B = json.loads(S[a:S.index('</script>', a)])

r1 = lambda v: round(v, 1)
names, name_ix = [''], {'': 0}
def nm(s):
    if s not in name_ix: name_ix[s] = len(names); names.append(s)
    return name_ix[s]

roads, buildings, water, waterlines, green = [], [], [], [], []
for cell in B['map']['cells']:
    d = cell['d']
    for r, rn in zip(d.get('r', []), d.get('rn', [])):
        wd, kind, flat, lanes = r
        if kind & (2 | 32): continue                # footpaths and roads closed to cars stay out of the car network
        roads.append([r1(wd), kind, lanes, nm(rn), [r1(v) for v in flat]])
    for b in d.get('b', []):                     # [height, outer ring, ...courtyard rings]
        buildings.append([r1(b[0])] + [[round(v) for v in ring] for ring in b[1:]])
    for poly in d.get('w', []): water.append([[round(v) for v in ring] for ring in poly])
    for poly in d.get('g', []): green.append([[round(v) for v in ring] for ring in poly])
    for wl in d.get('wl', []): waterlines.append([wl[0], [round(v) for v in wl[1]], wl[2] if len(wl) > 2 else ''])

# ---- flood hazard classes on a 20 m grid (1 very high ... 4 low, 0 unmapped)
FL = js_block('ext: {')
ext = js_to_json(FL)
m = re.search(r"var FLOOD = \{\s*official: '[^']*',\s*src: '(data:image/png;base64,[^']+)'", S)
from PIL import Image
img = Image.open(io.BytesIO(base64.b64decode(m.group(1).split(',', 1)[1]))).convert('RGBA'); W, H = img.size; px = img.load()
RGB = [None, (0, 37, 115), (90, 0, 254), (175, 69, 255), (226, 210, 255)]
xs = [p for r in roads for p in r[4][0::2]]; zs = [p for r in roads for p in r[4][1::2]]
M = 20; X0 = math.floor(min(xs) / M) * M; Z0 = math.floor(min(zs) / M) * M; NX = int((max(xs) - X0) // M) + 1; NZ = int((max(zs) - Z0) // M) + 1
cls = bytearray(NX * NZ)
for j in range(NZ):
    for i in range(NX):
        lat, lon = local_to_ll(X0 + (i + 0.5) * M, Z0 + (j + 0.5) * M)
        c = int((lon - ext['w']) / (ext['e'] - ext['w']) * W); rr = int((ext['n'] - lat) / (ext['n'] - ext['s']) * H)
        if 0 <= c < W and 0 <= rr < H:
            R, Gc, Bc, A = px[c, rr]
            if A >= 128: cls[j * NX + i] = min(range(1, 5), key=lambda k: (R - RGB[k][0]) ** 2 + (Gc - RGB[k][1]) ** 2 + (Bc - RGB[k][2]) ** 2)
rle = []; prev = cls[0]; run = 0
for v in cls:
    if v == prev and run < 65535: run += 1
    else: rle += [prev, run]; prev = v; run = 1
rle += [prev, run]

# ---- small tables
drains = [{'id': q[0], 'name': q[1], 'pts': q[4]} for q in js_to_json(js_block('const DRN_LINES = ['))]
pumps = [{'id': q[0], 'name': q[1], 'status': q[4], 'x': q[5], 'z': q[6], 'R': q[7]} for q in js_to_json(js_block('const DRN_PS = ['))]
evs = []
for e in js_to_json(js_block('const EV_SITES = [')):
    x, z = ll_to_local(*e['ll']); evs.append({'id': e['id'], 'name': e['name'], 'x': r1(x), 'z': r1(z), 'dc': e.get('dc', 0), 'ac': e.get('ac', 0), 'price': e.get('price', '')})
pvb = js_to_json(js_block('const PV_BASE = {'))
gates = [{'id': g['id'], 'name': g['name'], 'road': g['road'], 'from': g['from'], 'x': g['at'][0], 'z': g['at'][1], 'share': pvb['shares'].get(g['id'], 0)} for g in js_to_json(js_block('const PV_GATES = ['))]
quakes = {}
for k, q in js_to_json(js_block('const DS_EQ = {')).items():
    x, z = ll_to_local(q['lat'], q['lon']); quakes[k] = {'name': q['n'], 'M': q['M'], 'depth': q['d'], 'x': round(x), 'z': round(z), 'src': q['src']}

out = {
    'about': 'Extracted from the Iloilo City 3D Mobility app by tools/extract-city.py. Roads and buildings: OpenStreetMap contributors (ODbL). '
             'Flood classes: the hazard map bundled in the app. Pumping stations, EV chargers, gates and quake scenarios: the app\'s own tables and their sources.',
    'geo': G, 'bbox': CITY['bbox'], 'land': CITY['land'], 'rivers': CITY['riv'], 'districts': [{'n': d['n'], 'c': d.get('c'), 'rings': d['rings']} for d in CITY['dist']],
    'bridges': CITY['xings'], 'places': [{'n': p['n'], 'k': p['k'], 'x': p['p'][0], 'z': p['p'][1]} for p in CITY['places']] + [{'n': p['name'], 'k': 'poi:' + p.get('k', ''), 'x': p['p'][0], 'z': p['p'][1]} for p in DATA['pois']],
    'names': names, 'roads': roads, 'buildings': buildings, 'water': water, 'waterlines': waterlines, 'green': green,
    'flood': {'x0': X0, 'z0': Z0, 'cell': M, 'nx': NX, 'nz': NZ, 'rle': rle},
    'pumps': pumps, 'drains': drains, 'ev': evs, 'gates': gates, 'gateDaily': pvb['daily'], 'quakes': quakes,
}
json.dump(out, open(dst, 'w'), separators=(',', ':'))
print('roads', len(roads), 'buildings', len(buildings), 'water', len(water), 'flood grid', NX, 'x', NZ, 'mapped', sum(1 for v in cls if v),
      'pumps', len(pumps), 'ev', len(evs), 'gates', len(gates), 'quakes', list(quakes))
