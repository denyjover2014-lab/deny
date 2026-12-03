import { describe, it, expect } from 'vitest';
import { SpatialHash } from '../src/sim/spatialHash.js';
import { idmAccel, mobilWantsChange, greenshieldsSpeed } from '../src/sim/idm.js';
import { mulberry32 } from '../src/core/prng.js';
import { FlowField } from '../src/sim/flowField.js';
import { SimEngine, KIND, STRIDE } from '../src/sim/engine.js';
import { buildDemo, fromGeoJSON } from '../src/data/iloiloDemo.js';
import { CausalMesh, iloiloMesh, applyMeshToNetwork, floodCapacity } from '../src/ai/causalMesh.js';
import { contractNet, reliefAgents, Blackboard } from '../src/ai/swarm.js';
import { runRollouts } from '../src/ai/whatIf.js';
import { makeTools } from '../src/ai/tools.js';
import { Commander, parseIntent, groundedNumbers } from '../src/ai/commander.js';

describe('spatial hash', () => {
  it('finds exactly the neighbours brute force finds', () => {
    const r = mulberry32(3), n = 3000, xs = new Float32Array(n), zs = new Float32Array(n);
    for (let i = 0; i < n; i++) { xs[i] = -1000 + r() * 2000; zs[i] = -1000 + r() * 2000; }
    const H = new SpatialHash({ cell: 25, minX: -1100, minZ: -1100, maxX: 1100, maxZ: 1100, capacity: n }); H.build(xs, zs, n);
    for (let q = 0; q < 50; q++) {
      const x = -900 + r() * 1800, z = -900 + r() * 1800, R = 5 + r() * 40, got = new Set();
      H.forEachNear(x, z, R, j => { if (Math.hypot(xs[j] - x, zs[j] - z) <= R) got.add(j); });
      const want = new Set(); for (let j = 0; j < n; j++) if (Math.hypot(xs[j] - x, zs[j] - z) <= R) want.add(j);
      expect([...got].sort()).toEqual([...want].sort());
    }
  });
  it('skips inactive agents', () => {
    const H = new SpatialHash({ cell: 10, minX: 0, minZ: 0, maxX: 100, maxZ: 100, capacity: 3 });
    H.build(new Float32Array([5, 6, 7]), new Float32Array([5, 6, 7]), 3, new Uint8Array([1, 0, 1]));
    const got = []; H.forEachNear(6, 6, 5, j => got.push(j)); expect(got.sort()).toEqual([0, 2]);
  });
});

describe('IDM / MOBIL / Greenshields', () => {
  it('accelerates on a free road and brakes toward a stopped leader', () => {
    expect(idmAccel(5, 14, Infinity, 0)).toBeGreaterThan(0);
    expect(idmAccel(14, 14, Infinity, 0)).toBeCloseTo(0, 5);
    expect(idmAccel(10, 14, 10, 10)).toBeLessThan(-1);
  });
  it('MOBIL refuses an unsafe cut-in and accepts a clear gain', () => {
    expect(mobilWantsChange(0, 1.5, 0, 0, 0, -5)).toBe(false);
    expect(mobilWantsChange(-1, 1, 0, 0.2, 0, -0.1)).toBe(true);
  });
  it('Greenshields speed falls with density', () => { expect(greenshieldsSpeed(60, 0, 150)).toBe(60); expect(greenshieldsSpeed(60, 150, 150)).toBe(0); });
});

describe('simulation engine (Tier 0)', () => {
  const make = seed => { const W = buildDemo(); return new SimEngine(W.net, { seed, vehicles: 300, capacity: 800, bounds: W.bounds }); };
  it('is deterministic: same seed, same world; different seed, different world', () => {
    const a = make(11), b = make(11), c = make(12); a.run(60); b.run(60); c.run(60);
    expect(Array.from(a.snapshot())).toEqual(Array.from(b.snapshot()));
    expect(Array.from(a.snapshot())).not.toEqual(Array.from(c.snapshot()));
  });
  it('keeps vehicles apart in every lane and moves traffic through', () => {
    const e = make(5); e.run(120); e.buildBuckets();
    let overlaps = 0; const LEN = [0, 4.5, 7.0, 2.1, 0.5, 5.5];
    for (let k = 0; k < e.net.links.length * 8; k++) { const a = e.bucketStart[k], b = e.bucketStart[k + 1];
      for (let x = a + 1; x < b; x++) { const lead = e.order[x - 1], fol = e.order[x]; if (e.s[lead] - LEN[e.kind[lead]] - e.s[fol] < -0.5) overlaps++; } }
    expect(overlaps).toBe(0);
    expect(e.kpi.exited).toBeGreaterThan(20);
    expect(e.kpi.meanSpeed).toBeGreaterThan(1);
  });
  it('never lets a vehicle run a red light', () => {
    const e = make(9); let crossedOnRed = 0;
    const prev = new Int32Array(e.N).fill(-1), prevS = new Float32Array(e.N);
    for (let k = 0; k < 1200; k++) {
      for (let i = 0; i < e.N; i++) { prev[i] = e.active[i] ? e.link[i] : -1; prevS[i] = e.s[i]; }
      const lamps = e.net.links.map(L => e.net.lamp(L.idx, e.t));
      e.step();
      for (let i = 0; i < e.N; i++) if (prev[i] >= 0 && e.active[i] && e.link[i] !== prev[i]) { const L = e.net.links[prev[i]]; if (lamps[L.idx] === 'R' && L.len - prevS[i] > 2) crossedOnRed++; }
    }
    expect(crossedOnRed).toBe(0);
  });
  it('a closed link is never entered', () => {
    const W = buildDemo(); W.deck.capacity = 0; W.net.links[W.deck.twin].capacity = 0;
    const e = new SimEngine(W.net, { seed: 3, vehicles: 300, capacity: 800, bounds: W.bounds });
    for (let i = 0; i < e.N; i++) if (e.active[i] && (e.link[i] === W.deck.idx || e.link[i] === W.deck.twin)) { e.active[i] = 0; e.kind[i] = 0; }
    e.run(120); let on = 0; for (let i = 0; i < e.N; i++) if (e.active[i] && (e.link[i] === W.deck.idx || e.link[i] === W.deck.twin)) on++;
    expect(on).toBe(0);
  });
  it('snapshot packs STRIDE floats per slot', () => { const e = make(1); e.run(5); const s = e.snapshot(); expect(s.length).toBe(e.N * STRIDE); expect(s[3]).toBeGreaterThan(0); });
});

describe('flow field (evacuation)', () => {
  it('leads every reachable cell to the goal around a wall, and evacuees arrive', () => {
    const F = new FlowField({ minX: 0, minZ: 0, maxX: 200, maxZ: 200, cell: 10 });
    for (let z = 0; z < 160; z += 10) F.block(100, z, 4);
    F.compute([[180, 20]]);
    expect(F.dist[F.idx(20, 20)]).toBeLessThan(Infinity);
    expect(F.dist[F.idx(20, 20)]).toBeGreaterThan(160 / 10);  // has to go round the wall
    const W = buildDemo(), Fe = new FlowField({ ...W.bounds, cell: 10 }).compute(W.shelters.map(s => [s[0], s[1]]));
    const e = new SimEngine(W.net, { seed: 2, vehicles: 0, walkers: 200, capacity: 600, bounds: W.bounds, flow: Fe });
    e.walkerSpawns = W.walkerSpawns; e.fill(); e.targetWalkers = 0; e.run(400);
    expect(e.kpi.arrived).toBeGreaterThan(150);
  });
});

describe('Causal Mesh', () => {
  it('propagates rain + tide into flood depth and road capacity, with provenance and an explanation', () => {
    const W = buildDemo(), M = iloiloMesh(W);
    expect(M.get('cap_fz_low')).toBe(1);
    M.set({ rain_mmph: 40, tide_m: { value: 1.9, provenance: 'Live', source: 'tide gauge' } });
    expect(M.get('flood_fz_low')).toBeGreaterThan(50);
    expect(M.get('cap_fz_low')).toBeLessThan(0.3);
    expect(M.nodes.get('flood_fz_low').provenance).toBe('Estimated');   // weakest input is the estimated rain
    const chain = M.explain('cap_fz_low').map(c => c.id);
    expect(chain).toEqual(expect.arrayContaining(['rain_mmph', 'tide_m', 'drain_mmph', 'runoff_mmph', 'flood_fz_low', 'cap_fz_low']));
    const ch = applyMeshToNetwork(M, W); expect(ch.length).toBeGreaterThan(0);
  });
  it('closes the bridge at high intensity and rejects cycles', () => {
    const W = buildDemo(), M = iloiloMesh(W); M.set({ quake_mag: 7.4, quake_km: 10 });
    expect(M.get('bridge_cap')).toBe(0); expect(M.get('relief_mode')).toMatch(/air|sea/);
    const C = new CausalMesh(); C.input('a', 1); C.model('b', ['c'], x => x); C.model('c', ['b'], x => x); expect(() => C.recompute()).toThrow(/cycle/);
  });
  it('flood capacity follows the MMDA gauge', () => { expect(floodCapacity(5)).toBe(1); expect(floodCapacity(20)).toBe(0.6); expect(floodCapacity(70)).toBe(0); });
});

describe('Contract-Net relief (Tier 1)', () => {
  const task = { from: { x: -1300, z: -300 }, to: { x: -1650, z: -800 }, crossesRiver: true };
  it('uses the road when the bridge is open, the PAF when it is closed and the weather allows, the PN when only the sea is open', () => {
    const W = buildDemo(), M = iloiloMesh(W), A = reliefAgents(W);
    expect(contractNet(task, A, { mesh: M }).winner.agent).toBe('convoy');
    M.set({ quake_mag: 7.4, quake_km: 10 }); expect(contractNet(task, A, { mesh: M }).winner.agent).toBe('paf');
    M.set({ wind_kt: 45, tide_m: 1.5 }); const r = contractNet(task, A, { mesh: M });
    expect(r.winner.agent).toBe('pn'); expect(r.bids.find(b => b.agent === 'paf').decline).toMatch(/wind/);
    M.set({ tide_m: 0 }); expect(contractNet(task, A, { mesh: M }).winner).toBe(null);
  });
  it('blackboard notifies subscribers', () => { const B = new Blackboard(); let got = null; B.on('q', e => { got = e.value; }); B.write('q', 5); expect(got).toBe(5); expect(B.read('q')).toBe(5); });
});

describe('What-If rollouts', () => {
  it('are deterministic, and a closed bridge in a rollout carries no traffic while the baseline does', () => {
    const args = { buildWorld: buildDemo, seed: 4, vehicles: 250, warmup: 30, seconds: 90,
      interventions: [{ id: 'close', label: 'close the bridge', apply: w => { w.deck.capacity = 0; w.net.links[w.deck.twin].capacity = 0; } }] };
    const a = runRollouts(args), b = runRollouts(args);
    expect(a.ranked[0].kpi).toEqual(b.ranked[0].kpi);
    const W = buildDemo(), d = W.deck.idx, t = W.deck.twin;
    expect(a.baseline.kpi.entries[d] + a.baseline.kpi.entries[t]).toBeGreaterThan(0);
    expect(a.ranked[0].kpi.entries[d] + a.ranked[0].kpi.entries[t]).toBe(0);
  });
});

describe('Commander (Tier 2)', () => {
  const setup = () => { const W = buildDemo(), M = iloiloMesh(W), e = new SimEngine(W.net, { seed: 7, vehicles: 300, capacity: 800, bounds: W.bounds }); e.run(60);
    const tools = makeTools({ world: W, mesh: M, getStats: () => e.linkStats(), buildWorld: buildDemo, seed: 7, vehicles: 300 });
    return { W, M, e, tools, C: new Commander({ tools, mesh: M, actions: { setInputs: o => M.set(o) } }) }; };
  it('parses the briefing-room phrases', () => {
    expect(parseIntent('Run M7.2 earthquake + high tide')).toMatchObject({ kind: 'quake', mag: 7.2, highTide: true });
    expect(parseIntent('rain 40 mm')).toMatchObject({ kind: 'rain', mmph: 40 });
    expect(parseIntent('Fix bottleneck on Diversion Rd').kind).toBe('fix');
    expect(parseIntent('go to Ungka Flyover')).toMatchObject({ kind: 'goto', place: 'ungka flyover' });
  });
  it('runs a quake briefing grounded in the mesh and the auction', async () => {
    const { C, M } = setup(); const b = await C.ask('M7.4 earthquake + high tide');
    expect(M.get('bridge_cap')).toBeLessThan(1); expect(b.lines.length).toBeGreaterThan(2); expect(b.lines.every(l => l.provenance)).toBe(true);
  });
  it('rejects an LLM answer with a number no tool returned, accepts a grounded one', async () => {
    const { tools, M } = setup();
    const liar = new Commander({ tools, mesh: M, actions: {}, llm: async () => ({ content: 'The bridge carries 9999 vehicles an hour.' }) });
    const b1 = await liar.ask('status Aquino'); expect(b1.by).toMatch(/rejected/); expect(b1.summary).toBeUndefined();
    const honest = new Commander({ tools, mesh: M, actions: {}, llm: async ({ messages }) => { const r = JSON.parse(messages[2].content); return { content: `${r.s.vehicles} vehicles on ${r.s.street}.` }; } });
    const b2 = await honest.ask('status Aquino'); expect(b2.by).toBe('LLM (grounded)');
    expect(groundedNumbers('12 cars', { a: 12 }).ok).toBe(true); expect(groundedNumbers('13 cars', { a: 12 }).ok).toBe(false);
  });
  it('the Traffic Doctor tests fixes and reports measured changes', async () => {
    const { C } = setup(); const b = C.brief({ kind: 'fix' });
    expect(b.title).toBe('Traffic Doctor'); expect(b.lines.length).toBeGreaterThan(0);
  });
});

describe('GeoJSON adapter', () => {
  it('builds a network and points from real data', () => {
    const fc = { type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [100, 0], [200, 0]] }, properties: { name: 'Test Ave', lanes: 2, maxspeed: 50 } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [50, 20] }, properties: { kind: 'shelter', name: 'S', capacity: 100 } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [150, 20] }, properties: { kind: 'wharf', name: 'W', depth_mllw: 2 } }] };
    const w = fromGeoJSON(fc, p => p);
    expect(w.net.links.length).toBe(4); expect(w.net.links[0].lanes).toBe(2); expect(w.shelters.length).toBe(1); expect(w.wharves[0].depthAtMLLW).toBe(2);
  });
});

describe('regressions found in the browser run', () => {
  it('walkers spawn even while vehicle entries are blocked', () => {
    const w = buildDemo(), e = new SimEngine(w.net, { seed: 7, vehicles: 2000, capacity: 3000, bounds: w.bounds });
    e.walkerSpawns = w.walkerSpawns; e.targetWalkers = 100; e.fill();
    let ped = 0; for (let i = 0; i < e.N; i++) if (e.active[i] && e.kind[i] === KIND.WALKER) ped++;
    expect(ped).toBe(100);
  });
  it('"why relief mode" is a why question, not a relief request', () => {
    expect(parseIntent('why relief mode').kind).toBe('why');
    expect(parseIntent('relief').kind).toBe('relief');
    for (const t of ['evacuate', 'evacuation now', 'bakwit']) expect(parseIntent(t).kind).toBe('evac');
  });
});

describe('spatial hash, hashed buckets for a city-sized grid', () => {
  it('gives the same neighbours as brute force when cells share buckets', () => {
    const r = mulberry32(5), n = 4000, xs = new Float32Array(n), zs = new Float32Array(n);
    for (let i = 0; i < n; i++) { xs[i] = -9000 + r() * 12000; zs[i] = -10000 + r() * 12000; }
    const H = new SpatialHash({ cell: 5, minX: -9200, minZ: -10200, maxX: 3400, maxZ: 2000, capacity: n }); H.build(xs, zs, n);
    expect(H.hashed).toBe(true); expect(H.start.length).toBe(65537);
    for (let q = 0; q < 200; q++) { const i = Math.floor(r() * n), x = xs[i] + (r() - 0.5) * 6, z = zs[i] + (r() - 0.5) * 6, R = 1 + r() * 9, got = new Set(), want = new Set();
      H.forEachNear(x, z, R, j => { if (got.has(j)) throw new Error('duplicate'); if (Math.hypot(xs[j] - x, zs[j] - z) <= R) got.add(j); });
      for (let j = 0; j < n; j++) if (Math.hypot(xs[j] - x, zs[j] - z) <= R) want.add(j);
      expect([...got].sort()).toEqual([...want].sort()); }
  });
});
