// The whole of Iloilo City as a simulation world, built from the layers tools/extract-city.py pulls out of
// the main app (OpenStreetMap roads and buildings, the flood hazard map, pumping stations, EV chargers,
// entry gates, bridges). Coordinates are the app's local metres (x east, z south), so everything lines up.
import { RoadNetwork } from '../sim/roads.js';
import { PROVENANCE as PV } from './iloiloDemo.js';

const KIND_MAJOR = 1, KIND_ONEWAY = 8, KIND_ONEWAY_REV = 16;

// Snap road vertices that are within `tol` metres of each other into one point id.
function makeSnapper(tol = 1.2) {
  const grid = new Map(), pts = [], key = (i, j) => i * 73856093 ^ j * 19349663;
  return {
    pts,
    id(x, z) {
      const i = Math.floor(x / tol), j = Math.floor(z / tol);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const c = grid.get(key(i + a, j + b)); if (c) for (const id of c) { const p = pts[id]; if (Math.hypot(p[0] - x, p[1] - z) <= tol) return id; } }
      const id = pts.length; pts.push([x, z]); const k = key(i, j); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(id); return id;
    },
  };
}

function laneCount(wd, lanesTag, oneway) {
  if (lanesTag > 0) return Math.max(1, Math.min(4, oneway ? lanesTag : Math.ceil(lanesTag / 2)));
  return Math.max(1, Math.min(4, Math.floor(wd / 3.3 / (oneway ? 1 : 2))));
}
const speedFor = (wd, major) => major ? 13.9 : wd >= 10 ? 11.1 : wd >= 6 ? 8.3 : 5.6;   // m/s: 50, 40, 30, 20 km/h

export function buildCity(city, { signals = true } = {}) {
  const snap = makeSnapper(), names = city.names;
  // 1) every drivable road as a chain of snapped point ids, one-way roads pointing the way traffic goes
  let ways = city.roads.map(([wd, kind, lanesTag, nameIx, flat]) => {
    let ids = []; for (let i = 0; i < flat.length; i += 2) { const id = snap.id(flat[i], flat[i + 1]); if (ids[ids.length - 1] !== id) ids.push(id); }
    if (kind & KIND_ONEWAY_REV) ids.reverse();
    const oneway = !!(kind & (KIND_ONEWAY | KIND_ONEWAY_REV)), major = !!(kind & KIND_MAJOR);
    return { ids, wd, major, oneway, lanes: laneCount(wd, lanesTag, oneway), name: names[nameIx] || '', vmax: speedFor(wd, major) };
  }).filter(w => w.ids.length >= 2);
  // 2) join pieces the map squares cut apart: same street attributes, meeting end to start, nothing else there
  const sig = w => [w.name, w.lanes, w.oneway, w.major, w.vmax].join('|');
  for (let pass = 0; pass < 3; pass++) {
    const touch = new Map(); const add = (id, w) => { if (!touch.has(id)) touch.set(id, []); touch.get(id).push(w); };
    for (const w of ways) for (const id of w.ids) add(id, w);
    const gone = new Set();
    for (const w of ways) {
      if (gone.has(w)) continue;
      for (;;) {
        const end = w.ids[w.ids.length - 1], T = touch.get(end).filter(o => o !== w && !gone.has(o));
        if (T.length !== 1 || touch.get(end).filter(o => !gone.has(o)).length !== 2) break;
        const o = T[0]; if (sig(o) !== sig(w) || o === w) break;
        let next = null;
        if (o.ids[0] === end) next = o.ids; else if (!o.oneway && o.ids[o.ids.length - 1] === end) next = o.ids.slice().reverse(); else break;
        if (next.slice(1).some(id => w.ids.includes(id))) break;   // would make a loop
        w.ids = w.ids.concat(next.slice(1)); gone.add(o); for (const id of next) { const a = touch.get(id); a.push(w); }
      }
    }
    ways = ways.filter(w => !gone.has(w));
  }
  // 3) junctions: road ends and every point two roads share; streets split there
  const use = new Map(); for (const w of ways) w.ids.forEach((id, k) => use.set(id, (use.get(id) || 0) + (k === 0 || k === w.ids.length - 1 ? 2 : 1)));
  const isNode = id => use.get(id) !== 1;
  const net = new RoadNetwork(), P = snap.pts, nodeOf = id => { const k = 'n' + id; if (!net.nodes.has(k)) net.addNode(k, P[id][0], P[id][1]); return k; };
  for (const w of ways) {
    let a = 0;
    for (let k = 1; k < w.ids.length; k++) {
      if (!isNode(w.ids[k]) && k < w.ids.length - 1) continue;
      const via = w.ids.slice(a + 1, k).map(id => P[id]), from = w.ids[a], to = w.ids[k];
      if (from !== to) { let len = 0; for (let q = a; q < k; q++) len += Math.hypot(P[w.ids[q + 1]][0] - P[w.ids[q]][0], P[w.ids[q + 1]][1] - P[w.ids[q]][1]);
        if (len >= 0.5) net.addStreet(nodeOf(from), nodeOf(to), { via, lanes: w.lanes, name: w.name, vmax: w.vmax, oneway: w.oneway, major: w.major }); }
      a = k;
    }
  }
  // 4) signals where two major roads cross (placement estimated: the OSM extract carries no signal tags)
  if (signals) {
    const cand = [];
    for (const n of net.nodes.values()) {
      if (net.nodeKind(n) !== 'junction' || n.inn.length < 3) continue;
      const majors = new Set(n.inn.map(i => net.links[i]).filter(L => L.major).map(L => L.name || L.idx));
      if (majors.size >= 2 || (majors.size >= 1 && n.inn.length >= 4 && n.inn.some(i => !net.links[i].major && net.links[i].lanes >= 2))) cand.push({ n, score: majors.size * 10 + n.inn.length });
    }
    // one controller per junction cluster: big junctions are drawn in OSM as several nodes a few metres apart
    cand.sort((a, b) => b.score - a.score); const placed = [];
    for (const c of cand) { if (placed.some(p => Math.hypot(p.x - c.n.x, p.z - c.n.z) < 40)) continue;
      const s = net.autoSignal(c.n.id, { green: [30, 20], offset: Math.abs(c.n.x * 0.013 + c.n.z * 0.007) % 30 }); if (s) { s.estimated = true; placed.push(c.n); } }
  }
  return finishWorld(largestComponent(net), city);
}

// Keep the largest connected part of the network: fragments the map squares cut off can never be reached.
function largestComponent(net) {
  const comp = new Map(); let best = null, bestN = 0;
  for (const n of net.nodes.values()) { if (comp.has(n.id)) continue; const ids = [n.id], st = [n.id]; comp.set(n.id, ids);
    while (st.length) { const m = net.nodes.get(st.pop()); for (const i of [...m.out, ...m.inn]) { const L = net.links[i]; for (const o of [L.from, L.to]) if (!comp.has(o)) { comp.set(o, ids); ids.push(o); st.push(o); } } }
    if (ids.length > bestN) { bestN = ids.length; best = ids; } }
  if (bestN === net.nodes.size) return net;
  const keep = new Set(best), out = new RoadNetwork();
  for (const id of best) { const n = net.nodes.get(id); out.addNode(id, n.x, n.z); }
  const done = new Set();
  for (const L of net.links) { if (!keep.has(L.from) || done.has(L.idx)) continue; done.add(L.idx); if (L.twin >= 0) done.add(L.twin);
    const via = L.px ? [...L.px].slice(1, -1).map((v, i) => [v, L.pz[i + 1]]) : [];
    const lanesBack = L.twin >= 0 ? net.links[L.twin].lanes : undefined;
    out.addStreet(L.from, L.to, { via, lanes: L.lanes, lanesBack, name: L.name, vmax: L.vmax, oneway: L.twin < 0, major: L.major }); }
  for (const n of net.nodes.values()) if (n.signal && keep.has(n.id)) { const s = out.autoSignal(n.id, { green: n.signal.green, offset: n.signal.offset }); if (s) s.estimated = true; }
  return out;
}

// The rest of the world the AI works with, found on the network.
function finishWorld(net, city) {
  const nearestLink = (x, z, pred = () => true) => { let best = -1, bd = Infinity; for (const L of net.links) { if (!pred(L)) continue; const d = Math.hypot(L.ax - x, L.az - z); if (d < bd) { bd = d; best = L.idx; } } return { idx: best, d: bd }; };
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity; for (const n of net.nodes.values()) { x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x); z0 = Math.min(z0, n.z); z1 = Math.max(z1, n.z); }
  const bounds = { minX: Math.floor(x0 - 50), minZ: Math.floor(z0 - 50), maxX: Math.ceil(x1 + 50), maxZ: Math.ceil(z1 + 50) };
  // entry gates: where trips from the towns around come in (shares from the app's private-vehicle model)
  const towardCity = (L, x, z) => { const c = [150, 280]; return Math.hypot(L.ax + L.ux * L.len - c[0], L.az + L.uz * L.len - c[1]) < Math.hypot(L.ax - c[0], L.az - c[1]); };
  const gates = city.gates.map(g => { const inL = nearestLink(g.x, g.z, L => (L.major || L.lanes >= 2) && towardCity(L)), L = net.links[inL.idx];
    const out = L.twin >= 0 ? L.twin : nearestLink(g.x, g.z, M => (M.major || M.lanes >= 2) && !towardCity(M)).idx; return { ...g, link: inL.idx, out }; });
  // bridges: the river crossings the app lists (with lengths) and the bridges it names on the map
  const distToLink = (L, x, z) => { const P = L.px ? [...L.px].map((v, i) => [v, L.pz[i]]) : [[L.ax, L.az], [L.ax + L.ux * L.len, L.az + L.uz * L.len]]; let d = Infinity;
    for (let i = 0; i + 1 < P.length; i++) { const [ax, az] = P[i], dx = P[i + 1][0] - ax, dz = P[i + 1][1] - az, l2 = dx * dx + dz * dz, t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0; d = Math.min(d, Math.hypot(x - ax - dx * t, z - az - dz * t)); } return d; };
  const bridgeList = city.bridges.map(b => ({ n: b.n, river: b.river, len: b.len, p: b.p }));
  for (const p of city.places) if (p.k === 'b' && !bridgeList.some(b => Math.hypot(b.p[0] - p.x, b.p[1] - p.z) < 150)) bridgeList.push({ n: p.n, river: 'Iloilo River', len: 60, p: [p.x, p.z] });
  const bridges = bridgeList.map(b => ({ ...b, links: net.links.filter(L => distToLink(L, b.p[0], b.p[1]) < 22).map(L => L.idx) })).filter(b => b.links.length);
  // open spaces for evacuation: OSM parks and fields of 2,000 m² or more (estimated: the city's official list is not in the app)
  const area = r => { let s = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) s += r[j] * r[i + 1] - r[i] * r[j + 1]; return Math.abs(s) / 2; };
  const centre = r => { let x = 0, z = 0; for (let i = 0; i < r.length; i += 2) { x += r[i]; z += r[i + 1]; } return [x / (r.length / 2), z / (r.length / 2)]; };
  const open = [];   // largest first; overlapping OSM polygons (a park and the field inside it) count once
  for (const o of city.green.map(p => ({ a: area(p[0]), c: centre(p[0]) })).filter(o => o.a >= 2000).sort((a, b) => b.a - a.a)) if (!open.some(q => Math.hypot(q.c[0] - o.c[0], q.c[1] - o.c[1]) < Math.sqrt(q.a) / 2)) open.push(o);
  const shelters = open.slice(0, 60).map((o, k) => [Math.round(o.c[0]), Math.round(o.c[1]), `Open space ${k + 1} (${Math.round(o.a / 100) * 100} m², from OSM)`, Math.round(o.a / 2)]);
  const landingZones = open.filter(o => o.a >= 3600).slice(0, 12).map((o, k) => ({ id: 'lz' + k, x: Math.round(o.c[0]), z: Math.round(o.c[1]), name: `Field ${k + 1} (${Math.round(o.a / 100) * 100} m², from OSM)`, size: Math.round(Math.sqrt(o.a)) }));
  const muelle = city.pumps.find(p => p.id === 'muelle') || { x: 867, z: 137 };
  const wharves = [{ id: 'w1', x: muelle.x + 20, z: muelle.z - 30, name: 'Muelle Loney river wharf (depth illustrative)', depthAtMLLW: 2.5 }];
  // trip ends: the gates plus the district centres and named places
  const dests = []; const addDest = (name, x, z, kind) => { const n = nearestLink(x, z, L => L.lanes >= 1); if (n.idx >= 0 && n.d < 400 && !dests.some(d => d.link === n.idx)) dests.push({ name, x, z, link: n.idx, kind }); };
  for (const g of gates) dests.push({ name: g.name + ' gate', x: g.x, z: g.z, link: g.out, kind: 'gate', gate: g.id });
  for (const d of city.districts) if (d.c) addDest(d.n, d.c[0], d.c[1], 'district');
  for (const p of city.places) if (p.k === 'p' && p.x > bounds.minX && p.x < bounds.maxX && p.z > bounds.minZ && p.z < bounds.maxZ && dests.length < 28) addDest(p.n, p.x, p.z, 'place');
  return {
    net, bounds, city, gates, bridges, shelters, landingZones, wharves, dests,
    ev: city.ev, pumps: city.pumps, quakes: city.quakes, flood: decodeFlood(city.flood),
    walkerSpawns: [], floodZones: [], provenance: { shelters: PV.EST, landingZones: PV.EST, wharves: PV.ILLUS, signals: PV.EST },
  };
}

// The flood hazard class grid (1 very high ... 4 low, 0 unmapped) at 20 m, run-length decoded.
export function decodeFlood(f) {
  const g = new Uint8Array(f.nx * f.nz); let o = 0; for (let i = 0; i < f.rle.length; i += 2) { g.fill(f.rle[i], o, o + f.rle[i + 1]); o += f.rle[i + 1]; }
  return { ...f, grid: g, at(x, z) { const i = Math.floor((x - f.x0) / f.cell), j = Math.floor((z - f.z0) / f.cell); return i < 0 || j < 0 || i >= f.nx || j >= f.nz ? 0 : g[j * f.nx + i]; } };
}

// Who drives where: 40% of trips come in through the six gates (split by the app's gate shares), the rest
// start on the city's own multi-lane streets; trips end at the gates, district centres and named places.
export function makeDemand(world) {
  const net = world.net, gateW = world.gates.reduce((a, g) => a + (g.share || 1), 0);
  const origins = world.gates.map(g => ({ link: g.link, w: 0.4 * (g.share || 1) / gateW, gate: g.id }));
  const inner = net.links.filter(L => (L.major || L.lanes >= 2) && L.len > 40 && !world.gates.some(g => g.link === L.idx || g.out === L.idx));
  const step = Math.max(1, Math.floor(inner.length / 400));
  for (let k = 0; k < inner.length; k += step) origins.push({ link: inner[k].idx, w: 0.6 / Math.ceil(inner.length / step) });
  const dests = world.dests.map((d, k) => ({ link: d.link, k, w: d.kind === 'gate' ? 1.2 : d.kind === 'district' ? 1.5 : 1 }));
  return { origins, dests };
}
