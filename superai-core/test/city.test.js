// Whole-city tests: the network built from the app's OpenStreetMap layer, route planning, the live-state
// rollouts, the app-calibrated models, the Commander's city briefings and the LLM over real HTTP.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import { createServer } from 'http';
import { buildCity, makeDemand } from '../src/data/cityWorld.js';
import { Router } from '../src/sim/router.js';
import { SimEngine, KIND } from '../src/sim/engine.js';
import { FlowField } from '../src/sim/flowField.js';
import { cityMesh, prepareCity, applyCityMesh, floodLevelAfter, classDepth, gaugeCapacity, intensity, peis } from '../src/ai/cityMesh.js';
import { makeTools } from '../src/ai/tools.js';
import { Commander, parseIntent, ollamaLLM } from '../src/ai/commander.js';

const city = JSON.parse(readFileSync(new URL('../src/data/city/iloilo.json', import.meta.url)));
let W, M;
beforeAll(() => { W = prepareCity(buildCity(city)); M = cityMesh(W); }, 60000);

describe('city network', () => {
  it('is one connected network of the whole city with estimated signals', () => {
    const net = W.net; expect(net.nodes.size).toBeGreaterThan(10000); expect(net.links.length).toBeGreaterThan(25000);
    const seen = new Set(), st = [net.nodes.keys().next().value]; seen.add(st[0]);
    while (st.length) { const n = net.nodes.get(st.pop()); for (const i of [...n.out, ...n.inn]) { const L = net.links[i]; for (const o of [L.from, L.to]) if (!seen.has(o)) { seen.add(o); st.push(o); } } }
    expect(seen.size).toBe(net.nodes.size);
    const sig = [...net.nodes.values()].filter(n => n.signal); expect(sig.length).toBeGreaterThan(100); expect(sig.every(n => n.signal.estimated)).toBe(true);
    expect(W.gates.length).toBe(6); expect(W.bridges.length).toBeGreaterThanOrEqual(7); expect(W.dests.length).toBeGreaterThan(10);
  });
  it('routes go around a closed bridge and come back when it reopens', () => {
    const net = W.net, R = new Router(net, W.dests.map(d => d.link)), k = W.dests.findIndex(d => d.kind === 'district' && /Mandurriao/.test(d.name));
    const start = W.gates.find(g => g.id === 'ungka').link;
    expect(R.timeTo(k, start)).toBeLessThan(Infinity);
    const br = W.bridges.find(b => /Diversion/.test(b.n)), path0 = R.path(k, start);
    const t0 = R.timeTo(k, start);
    for (const l of br.links) net.links[l].capacity = 0; R.setFreeFlow(); R.refreshAll();
    const path1 = R.path(k, start); expect(path1.some(l => br.links.includes(l))).toBe(false); expect(R.timeTo(k, start)).toBeGreaterThanOrEqual(t0);
    for (const l of br.links) net.links[l].capacity = 1; R.setFreeFlow(); R.refreshAll();
    expect(R.timeTo(k, start)).toBeCloseTo(t0, 3);
  });
});

describe('city traffic', () => {
  it('keeps 1,500 vehicles moving for five minutes with routed trips and no gridlock', () => {
    const R = new Router(W.net, W.dests.map(d => d.link)), e = new SimEngine(W.net, { seed: 3, vehicles: 1500, capacity: 2000, bounds: W.bounds, router: R, demand: makeDemand(W) });
    for (let k = 0; k < 3000; k++) { e.step(); if (k % 50 === 0) { R.setMeasured(e.linkStats()); R.refreshOne(); } }
    let stuck = 0; for (let i = 0; i < e.N; i++) if (e.active[i] && e.kind[i] !== KIND.WALKER && e.still[i] > 120) stuck++;
    expect(e.kpi.veh).toBeGreaterThan(1450); expect(e.kpi.trips).toBeGreaterThan(50); expect(e.kpi.meanSpeed * 3.6).toBeGreaterThan(20); expect(stuck).toBeLessThan(5);
  }, 60000);
  it('restores a saved live state exactly, so What-If rollouts start from the street as it is', () => {
    const R = new Router(W.net, W.dests.map(d => d.link)), demand = makeDemand(W), e = new SimEngine(W.net, { seed: 5, vehicles: 800, capacity: 1200, bounds: W.bounds, router: R, demand });
    e.run(60); const st = e.exportState();
    const go = () => { const x = new SimEngine(W.net, { seed: 99, vehicles: 800, capacity: 1200, bounds: W.bounds, router: R, demand }); x.importState(st); x.run(20); return [x.kpi.delay, x.kpi.trips, x.x[7], x.z[7], x.link[11]]; };
    expect(go()).toEqual(go());
  }, 60000);
  it('evacuation flow fields go around building footprints', () => {
    const F = new FlowField({ minX: 0, minZ: 0, maxX: 100, maxZ: 100, cell: 5 });
    F.blockPoly([40, 10, 60, 10, 60, 90, 40, 90]); F.compute([[90, 50]]);
    expect(F.dist[F.idx(50, 50)]).toBe(Infinity); const d = F.dist[F.idx(10, 50)]; expect(d).toBeLessThan(Infinity); expect(d).toBeGreaterThan(80 / 5 * 1.3);   // in cells: well over the 16-cell straight line, so it went round
  });
});

describe('app-calibrated models', () => {
  it('flood level follows the app water model', () => {
    expect(floodLevelAfter(40, 2)).toBeCloseTo(28 / 54 * 2, 2);   // (R − 12)/54 per hour
    expect(floodLevelAfter(10, 5)).toBe(0); expect(floodLevelAfter(200, 10)).toBe(2.5);
    expect(classDepth(1, 1)).toBeCloseTo(0.53 * 1.9, 3); expect(classDepth(4, 1)).toBe(0);   // class 4 floods only from level 1.6
  });
  it('road capacity follows the MMDA flood gauge', () => {
    const inch = 0.0254; expect(gaugeCapacity(3 * inch)).toBe(1); expect(gaugeCapacity(10 * inch)).toBe(0.6); expect(gaugeCapacity(20 * inch)).toBe(0.15); expect(gaugeCapacity(30 * inch)).toBe(0);
  });
  it('a repeat of 1948 gives intensity IX in the city and about 8,000 collapses; the PHIVOLCS thrust gives VIII', () => {
    const q = W.quakes['1948']; M.set({ quake_mag: q.M, quake_depth: q.depth, quake_x: q.x, quake_z: q.z });
    expect(peis(M.get('mmi'))).toBe('IX'); const d = M.get('damage'); expect(d.complete).toBeGreaterThan(6000); expect(d.complete).toBeLessThan(10000);
    expect(M.get('bridge_cap')).toBe(0); expect(M.get('relief_mode')).toMatch(/air|sea|wait/);
    const t = W.quakes.thrust; M.set({ quake_mag: t.M, quake_depth: t.depth, quake_x: t.x, quake_z: t.z });
    expect(peis(M.get('mmi'))).toBe('VIII'); expect(peis(intensity({ M: t.M, depth: t.depth, x: t.x, z: t.z }, 150, 280, 0))).toBe('VIII');
    M.set({ quake_mag: 0 }); expect(M.get('bridge_cap')).toBe(1);
  });
  it('rain closes flooded streets in the live network, pumps help, a grid outage stops them', () => {
    M.set({ rain_mmph: 40, rain_hours: 2, grid_ok: true }); const on = M.get('flood_roads'); const ch = applyCityMesh(M, W);
    expect(ch.some(c => c.to === 0)).toBe(true); expect(on.km_closed).toBeGreaterThan(0);
    M.set({ grid_ok: false }); const off = M.get('flood_roads');
    expect(M.get('pumps_online')).toBe(0); expect(M.get('ev_online')).toBe(0);
    expect(off.km_closed + off.km_no_light).toBeGreaterThanOrEqual(on.km_closed + on.km_no_light);
    M.set({ rain_mmph: 0, grid_ok: true }); applyCityMesh(M, W); expect(W.net.links.every(L => L.capacity === 1)).toBe(true);
  });
});

describe('Commander in the city', () => {
  const setup = () => { const tools = makeTools({ world: W, mesh: M, getStats: () => [], getState: () => null, router: null, demand: null, capacity: 1000 }), done = [];
    return { done, C: new Commander({ tools, mesh: M, world: W, actions: { setInputs: o => { M.set(o); applyCityMesh(M, W); }, startEvac: at => done.push(at), goto: () => true } }) }; };
  it('parses the city intents', () => {
    expect(parseIntent('1948 earthquake')).toMatchObject({ kind: 'quake', preset: '1948' });
    expect(parseIntent('west panay fault quake')).toMatchObject({ kind: 'quake', preset: 'wpf' });
    expect(parseIntent('rain 50 mm for 3 h')).toMatchObject({ kind: 'rain', mmph: 50, hours: 3 });
    expect(parseIntent('grid down')).toMatchObject({ kind: 'power', on: false }); expect(parseIntent('power back up')).toMatchObject({ kind: 'power', on: true });
    expect(parseIntent('EV status').kind).toBe('ev'); expect(parseIntent('evacuate').kind).toBe('evac');
  });
  it('briefs a quake, a flood and an outage from the models, every line with provenance', async () => {
    const { C, done } = setup();
    const q = await C.ask('1948 earthquake'); expect(q.lines.map(l => l.text).join(' ')).toMatch(/intensity IX/); expect(q.lines.some(l => /Closed for inspection/.test(l.text))).toBe(true);
    const r = await C.ask('rain 40 mm for 2 h'); expect(r.lines[0].text).toMatch(/Flood level 1.04/);
    const g = await C.ask('grid down'); expect(g.lines[0].text).toMatch(/0 of 7/);
    const e = await C.ask('evacuate', { at: [-1505, -512] }); expect(done.length).toBe(1); expect(e.lines[0].text).toMatch(/m away/);
    for (const b of [q, r, g, e]) expect(b.lines.every(l => l.provenance)).toBe(true);
    await C.ask('reset'); expect(W.net.links.every(L => L.capacity === 1)).toBe(true);
  });
});

// The LLM tier over real HTTP: a local server speaking Ollama's /api/chat. It stands in for the model
// (no model can be downloaded in the test environment); the request, the parsing and the guardrail are real.
describe('LLM over HTTP (Ollama /api/chat)', () => {
  let server, url, seen = [], mode = 'grounded';
  beforeAll(async () => {
    server = createServer((req, res) => { let body = ''; req.on('data', c => (body += c)); req.on('end', () => {
      const j = JSON.parse(body); seen.push(j);
      if (mode === 'down') { res.writeHead(503); return res.end('model loading'); }
      const facts = JSON.parse(j.messages[2].content), first = facts.briefing[0];
      const content = mode === 'grounded' ? `In short: ${first}` : 'About 12345 people are affected.';
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ model: j.model, message: { role: 'assistant', content }, done: true }));
    }); });
    await new Promise(r => server.listen(0, '127.0.0.1', r)); url = `http://127.0.0.1:${server.address().port}/api/chat`;
  });
  afterAll(() => server.close());
  it('sends an Ollama chat request, accepts a grounded answer, rejects an invented number, survives an outage', async () => {
    const tools = makeTools({ world: W, mesh: M, getStats: () => [], getState: () => null, capacity: 1000 });
    const C = new Commander({ tools, mesh: M, world: W, actions: { setInputs: o => M.set(o) }, llm: ollamaLLM({ url, model: 'qwen2.5:3b' }) });
    const a = await C.ask('1948 earthquake'); expect(a.by).toBe('LLM (grounded)'); expect(a.summary).toMatch(/1948/);
    expect(seen[0]).toMatchObject({ model: 'qwen2.5:3b', stream: false }); expect(seen[0].messages.map(m => m.role)).toEqual(['system', 'user', 'user']);
    mode = 'liar'; const b = await C.ask('1948 earthquake'); expect(b.by).toMatch(/rejected.*12345/); expect(b.summary).toBeUndefined();
    mode = 'down'; const c = await C.ask('1948 earthquake'); expect(c.by).toMatch(/unavailable.*503/);
    M.set({ quake_mag: 0 });
  });
});
