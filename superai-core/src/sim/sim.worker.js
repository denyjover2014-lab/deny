// Tier 0 in a Web Worker: the whole city's traffic steps at a fixed dt in real time (× speed) and hands
// each frame to the main thread as a transferred Float32Array (zero-copy). It also builds the city's
// geometry once (buildings, roads, water) so the page never stalls, keeps routes fresh with measured
// travel times, and sends the brain its link states and, every few seconds, a full state for What-Ifs.
import { SimEngine, KIND } from './engine.js';
import { FlowField } from './flowField.js';
import { Router } from './router.js';
import { buildCity, makeDemand } from '../data/cityWorld.js';
import { cityLayers } from '../engine/cityGeometry.js';
import { proposeFixes } from '../ai/trafficDoctor.js';

let world, eng, router, speed = 1, spare = [], last = 0, acc = 0, statsT = 0, stateT = 0, simMs = 0, heads = null;
const applied = new Map();   // live interventions: id -> undo

function init({ city, seed = 7, vehicles = 2000, capacity = 3000, warmup = 60 }) {
  const t0 = performance.now();
  world = buildCity(city); router = new Router(world.net, world.dests.map(d => d.link));
  eng = new SimEngine(world.net, { seed, vehicles, capacity, bounds: world.bounds, router, demand: makeDemand(world) });
  const g = cityLayers(city, world.net.links), net = world.net;
  // signal heads: one per controlled approach, at the stop line on the kerb side
  const H = [], p = { x: 0, z: 0, yaw: 0 }; heads = [];
  for (const n of net.nodes.values()) if (n.signal) for (const i of n.inn) { if (n.signal.free.has(i)) continue; const L = net.links[i]; net.place(L, Math.max(0, L.len - 4), net.laneOffset(L, L.lanes - 1) + 2.5, p); H.push(p.x, p.z); heads.push(i); }
  const bufs = [g.buildings.buffer, g.land.buffer, g.water.buffer, g.rivers.buffer, g.green.buffer, g.roads.buffer, g.roadRanges.buffer];
  postMessage({ type: 'ready', N: eng.N, bounds: world.bounds, geo: g, heads: new Float32Array(H), nLinks: net.links.length,
    nodes: net.nodes.size, signals: heads.length, ev: world.ev, pumps: world.pumps, gates: world.gates, bridges: world.bridges.map(b => ({ n: b.n, p: b.p, links: b.links })),
    flood: { x0: world.flood.x0, z0: world.flood.z0, cell: world.flood.cell, nx: world.flood.nx, nz: world.flood.nz, grid: world.flood.grid },
    shelters: world.shelters, landingZones: world.landingZones, wharves: world.wharves, dests: world.dests.map(d => ({ name: d.name, x: d.x, z: d.z })), buildMs: Math.round(performance.now() - t0) }, bufs);
  for (let k = 0; k < warmup * 10; k++) { eng.step(); if (k % 50 === 0) { router.setMeasured(eng.linkStats()); router.refreshOne(); } }   // start from moving traffic
  last = performance.now(); loop();
}

function lamps() { let s = ''; for (const i of heads) s += world.net.lamp(i, eng.t); return s; }

function loop() {
  const now = performance.now(), dtReal = Math.min(0.25, (now - last) / 1000); last = now; acc += dtReal * speed;
  const t0 = performance.now(); let n = 0;
  while (acc >= eng.dt && n < 40) { eng.step(); acc -= eng.dt; n++; }
  if (n) simMs = simMs * 0.9 + (performance.now() - t0) / n * 0.1;
  const buf = spare.pop() || new Float32Array(eng.N * 6); eng.snapshot(buf);
  postMessage({ type: 'frame', buf, t: eng.t, kpi: { ...eng.kpi }, simMs, lamps: lamps() }, [buf.buffer]);
  statsT += dtReal; stateT += dtReal;
  if (statsT > 0.5) { statsT = 0; const stats = eng.linkStats(); router.setMeasured(stats); router.refreshOne(); postMessage({ type: 'stats', stats, crowd: crowding(), kpi: { ...eng.kpi }, t: eng.t }); }
  if (stateT > 5) { stateT = 0; const st = eng.exportState(); postMessage({ type: 'state', state: st }, SimEngine.STATE.map(k => st[k].buffer)); }
  setTimeout(loop, 16);
}

// Walkers per 10 m cell, densest first: the evacuation bottlenecks the Commander reports.
function crowding() {
  const C = new Map();
  for (let i = 0; i < eng.N; i++) if (eng.active[i] && eng.kind[i] === KIND.WALKER) { const k = Math.floor(eng.x[i] / 10) + ',' + Math.floor(eng.z[i] / 10); C.set(k, (C.get(k) || 0) + 1); }
  return [...C].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => { const [x, z] = k.split(',').map(v => +v * 10 + 5); return { x, z, n }; });
}

// Evacuation around (x, z): a 5 m flow field over the neighbourhood, buildings and water blocked, to the
// open spaces in reach; walkers start on the streets nearby.
function evacuate({ x, z, walkers = 600, radius = 700 }) {
  const near = world.shelters.filter(s => Math.hypot(s[0] - x, s[1] - z) < radius * 2.5).sort((a, b) => Math.hypot(a[0] - x, a[1] - z) - Math.hypot(b[0] - x, b[1] - z)).slice(0, 6);
  if (!near.length) return { ok: false, why: 'no open space within reach' };
  let x0 = x - radius, x1 = x + radius, z0 = z - radius, z1 = z + radius; for (const s of near) { x0 = Math.min(x0, s[0] - 60); x1 = Math.max(x1, s[0] + 60); z0 = Math.min(z0, s[1] - 60); z1 = Math.max(z1, s[1] + 60); }
  const F = new FlowField({ minX: x0, minZ: z0, maxX: x1, maxZ: z1, cell: 5 });
  const inBox = r => { for (let i = 0; i < r.length; i += 2) if (r[i] > x0 && r[i] < x1 && r[i + 1] > z0 && r[i + 1] < z1) return true; return false; };
  for (const b of world.city.buildings) if (inBox(b[1])) F.blockPoly(b[1]);
  for (const w of world.city.water) if (inBox(w[0])) F.blockPoly(w[0]);
  F.compute(near.map(s => [s[0], s[1]]));
  const spawns = [], p = { x: 0, z: 0, yaw: 0 };
  for (const L of world.net.links) { if (Math.hypot(L.ax - x, L.az - z) > radius * 0.7) continue; for (let s = 5; s < L.len; s += 15) { world.net.place(L, s, world.net.laneOffset(L, L.lanes - 1) + 3, p); const c = F.idx(p.x, p.z); if (c >= 0 && F.dist[c] < Infinity) spawns.push([p.x, p.z]); } }
  if (!spawns.length) return { ok: false, why: 'no street near there connects to an open space' };
  eng.flow = F; eng.walkerSpawns = spawns; eng.targetWalkers = walkers; eng.fill(); eng.targetWalkers = 0;
  return { ok: true, shelters: near.map(s => s[2]), spawns: spawns.length };
}

onmessage = e => {
  const m = e.data;
  if (m.type === 'init') init(m);
  else if (m.type === 'recycle') spare.push(new Float32Array(m.buf));
  else if (m.type === 'speed') speed = Math.max(0, Math.min(20, m.k));
  else if (m.type === 'capacity') { for (const c of m.changes) world.net.links[c.idx].capacity = c.to; if (m.changes.length) { router.setMeasured(eng.linkStats()); router.refreshAll(); } }
  else if (m.type === 'intervention') { // the same fix the brain tested, applied to the live city
    const idx = +String(m.id).replace(/^\D+/, ''), fix = proposeFixes(world, { idx }).find(f => f.id === m.id);
    if (fix && !applied.has(m.id)) { applied.set(m.id, fix.apply(world, { router, engine: eng })); const L = world.net.links[idx]; postMessage({ type: 'applied', id: m.id, label: fix.label, x: L.ax + L.ux * L.len, z: L.az + L.uz * L.len }); }
  }
  else if (m.type === 'undo') { for (const [id, undo] of applied) { undo(); postMessage({ type: 'undone', id }); } applied.clear(); }
  else if (m.type === 'evac') postMessage({ type: 'evacStarted', ...evacuate(m) });
};
