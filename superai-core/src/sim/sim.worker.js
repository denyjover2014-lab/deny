// Tier 0 in a Web Worker: the engine steps at a fixed dt in real time (x speed) and hands each frame to
// the main thread as a transferred Float32Array (zero-copy). The main thread only draws.
import { SimEngine } from './engine.js';
import { FlowField } from './flowField.js';
import { buildDemo } from '../data/iloiloDemo.js';
import { proposeFixes } from '../ai/trafficDoctor.js';

let world, eng, speed = 1, spare = [], last = 0, acc = 0, statsT = 0, simMs = 0;

function init({ seed = 7, vehicles = 260, capacity = 3000, warmup = 120 } = {}) {
  world = buildDemo();
  const flow = new FlowField({ ...world.bounds, cell: 10 }).compute(world.shelters.map(s => [s[0], s[1]]));
  eng = new SimEngine(world.net, { seed, vehicles, capacity, bounds: world.bounds, flow });
  eng.walkerSpawns = world.walkerSpawns;
  eng.run(warmup);   // start from a populated network, not an empty one
  postMessage({ type: 'ready', N: eng.N, links: world.net.links.map(L => ({ idx: L.idx, ax: L.ax, az: L.az, ux: L.ux, uz: L.uz, len: L.len, lanes: L.lanes, oneway: L.oneway, name: L.name, twin: L.twin, to: L.to })),
    signals: [...world.net.nodes.values()].filter(n => n.signal).map(n => ({ id: n.id, x: n.x, z: n.z, inn: n.inn })),
    shelters: world.shelters, landingZones: world.landingZones, wharves: world.wharves, floodZones: world.floodZones, bounds: world.bounds });
  last = performance.now(); loop();
}

function loop() {
  const now = performance.now(), dtReal = Math.min(0.25, (now - last) / 1000); last = now; acc += dtReal * speed;
  const t0 = performance.now(); let n = 0;
  while (acc >= eng.dt && n < 40) { eng.step(); acc -= eng.dt; n++; }
  simMs = simMs * 0.9 + (performance.now() - t0) * 0.1;
  const buf = spare.pop() || new Float32Array(eng.N * 6); eng.snapshot(buf);
  const lamps = [...world.net.nodes.values()].filter(nd => nd.signal).map(nd => nd.inn.map(i => world.net.lamp(i, eng.t)).join(''));
  postMessage({ type: 'frame', buf, t: eng.t, kpi: { ...eng.kpi }, simMs, lamps }, [buf.buffer]);
  statsT += dtReal; if (statsT > 0.5) { statsT = 0; postMessage({ type: 'stats', stats: eng.linkStats(), crowd: crowding(), kpi: { ...eng.kpi }, t: eng.t }); }
  setTimeout(loop, 16);
}

// Walkers per 10 m cell, densest first: the evacuation bottlenecks the Commander reports.
function crowding() {
  const C = new Map();
  for (let i = 0; i < eng.N; i++) if (eng.active[i] && eng.kind[i] === 4) { const k = Math.floor(eng.x[i] / 10) + ',' + Math.floor(eng.z[i] / 10); C.set(k, (C.get(k) || 0) + 1); }
  return [...C].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => { const [x, z] = k.split(',').map(v => +v * 10 + 5); return { x, z, n }; });
}

onmessage = e => {
  const m = e.data;
  if (m.type === 'init') init(m);
  else if (m.type === 'recycle') spare.push(new Float32Array(m.buf));
  else if (m.type === 'speed') speed = Math.max(0, Math.min(20, m.k));
  else if (m.type === 'capacity') { for (const c of m.changes) world.net.links[c.idx].capacity = c.to; }
  else if (m.type === 'intervention') { // the same fix the brain tested, applied to the live world
    const idx = +String(m.id).replace(/^\D+/, ''), fix = proposeFixes(world, { idx }).find(f => f.id === m.id);
    if (fix) { fix.apply(world); postMessage({ type: 'applied', id: m.id, label: fix.label }); }
  }
  else if (m.type === 'evac') { eng.targetWalkers = m.walkers || 600; eng.fill(); eng.targetWalkers = 0; }   // one wave: arrivals are not replaced
};
