// The event bus that connects the SuperAI's activity, the learner, and the agents reacting to each
// other on the whole city: a request's consequences, the autopilot Traffic Doctor and what it learns.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'fs';
import { buildCity, makeDemand } from '../src/data/cityWorld.js';
import { Router } from '../src/sim/router.js';
import { SimEngine } from '../src/sim/engine.js';
import { cityMesh, prepareCity, applyCityMesh } from '../src/ai/cityMesh.js';
import { makeTools } from '../src/ai/tools.js';
import { proposeFixes } from '../src/ai/trafficDoctor.js';
import { Commander } from '../src/ai/commander.js';
import { EventBus } from '../src/ai/events.js';
import { Learner } from '../src/ai/learner.js';
import { wireAgents } from '../src/ai/agents.js';
import { wireSuperAgents } from '../src/ai/superAgents.js';
import { parseIntent } from '../src/ai/commander.js';

describe('event bus', () => {
  it('links each event to its cause and lists the consequences in order', () => {
    const bus = new EventBus();
    bus.on('a', e => bus.emit('b', {}, { by: 'B', cause: e, text: 'b' }), 'B');
    bus.on('b', e => { bus.emit('c', {}, { by: 'C', cause: e, text: 'c' }); bus.emit('d', {}, { by: 'C', cause: e, text: 'd' }); }, 'C');
    const a = bus.emit('a', {}, { by: 'person', text: 'a' });
    const C = bus.consequences(a.id);
    expect(C.map(e => [e.type, e.level])).toEqual([['b', 1], ['c', 2], ['d', 2]]);
    expect(bus.chain(C[1].id).map(e => e.type)).toEqual(['a', 'b', 'c']);
  });
  it('matches prefixes, skips an agent\'s own events and stops a loop at the depth limit', () => {
    const bus = new EventBus({ maxDepth: 5 }); let n = 0, own = 0;
    bus.on('ping.*', e => { n++; bus.emit('ping.again', {}, { by: 'echo', cause: e }); }, 'pinger');
    bus.on('ping.*', () => own++, 'echo');
    bus.emit('ping.first', {}, { by: 'person' });
    expect(n).toBe(6);                       // depths 0..5, then the chain is cut
    expect(own).toBe(1);                     // 'echo' heard the person's event, never its own
    expect(bus.recent(50).every(e => e.depth <= 5)).toBe(true);
  });
  it('turns an agent\'s error into an event instead of breaking the chain', () => {
    const bus = new EventBus(); bus.on('x', () => { throw new Error('boom'); }, 'bad'); let after = 0; bus.on('x', () => after++, 'good');
    const x = bus.emit('x', {}, { by: 'person' });
    expect(after).toBe(1);
    const err = bus.consequences(x.id).find(e => e.type === 'agent.error'); expect(err.data).toMatchObject({ agent: 'bad', error: 'boom' });
  });
  it('forgets old events past its limit', () => {
    const bus = new EventBus({ max: 10 }); for (let i = 0; i < 25; i++) bus.emit('t'); expect(bus.recent(100).length).toBe(10); expect(bus.byId.size).toBe(10);
  });
});

describe('learner', () => {
  it('orders fixes by their record and stops testing one that never helps here, with rare retries', () => {
    let r = 0.5; const L = new Learner(null, { rng: () => r });
    for (let i = 0; i < 4; i++) { L.recordTest('steer', 'signal|main road|2 lanes', 0.01); L.recordTest('green+', 'signal|main road|2 lanes', -0.2); }
    expect(L.score('green+', 'signal|main road|2 lanes')).toBeGreaterThan(L.score('new', 'signal|main road|2 lanes'));
    expect(L.score('steer', 'signal|main road|2 lanes')).toBeLessThan(0.5);
    expect(L.shouldTest('steer', 'signal|main road|2 lanes')).toBe(false);
    r = 0.1; expect(L.shouldTest('steer', 'signal|main road|2 lanes')).toBe(true);   // one time in five it tries again
    expect(L.shouldTest('steer', 'street|side street|1 lane')).toBe(true);             // another kind of place is new
    expect(L.shouldTest('green+', 'signal|main road|2 lanes')).toBe(true);
  });
  it('compares predictions with measured outcomes', () => {
    const L = new Learner();
    L.recordOutcome('green+', 'x', -0.16, -0.5); L.recordOutcome('green+', 'x', -0.2, 0.1);
    const t = L.trust('green+'); expect(t.n).toBe(2); expect(t.meanErr).toBeCloseTo((0.34 + 0.3) / 2); expect(t.agree).toBe(0.5);
    expect(L.prior('green+', 'x')).toBeNull();          // outcomes alone are not What-If tests
    expect(L.summary().fixes).toEqual([]);
  });
  it('learns phrases, recalls close wordings, and survives a save and load', () => {
    const L = new Learner(); L.learnPhrase('Flood the city a bit!', 'rain 30 mm'); L.learnPhrase('rain 30 mm', 'rain 30 mm');
    expect(L.recall('flood the city a bit')).toMatchObject({ command: 'rain 30 mm', exact: true });
    expect(L.recall('please flood the city a bit')).toMatchObject({ command: 'rain 30 mm', exact: false });
    expect(L.recall('what is the weather')).toBeNull();
    const back = new Learner(JSON.parse(JSON.stringify(L.export())));
    expect(back.recall('flood the city a bit').command).toBe('rain 30 mm'); expect(back.mem.counts.phrases).toBe(1);
    expect(new Learner({ v: 99, phrases: { x: 'y' } }).recall('x')).toBeNull();   // an unknown format is ignored
    back.reset(); expect(back.recall('flood the city a bit')).toBeNull();
  });
});

const city = JSON.parse(readFileSync(new URL('../src/data/city/iloilo.json', import.meta.url)));

describe('agents on the whole city', () => {
  let world, mesh, router, bus, learner, agents, C, sw, sr, eng, stats = [], state = null;
  beforeAll(() => {
    world = prepareCity(buildCity(city)); mesh = cityMesh(world); router = new Router(world.net, world.dests.map(d => d.link));
    sw = buildCity(city); sr = new Router(sw.net, sw.dests.map(d => d.link));
    eng = new SimEngine(sw.net, { seed: 7, vehicles: 2000, capacity: 3000, bounds: sw.bounds, router: sr, demand: makeDemand(sw) });
    bus = new EventBus(); bus.clock = () => eng.t; learner = new Learner(null, { rng: () => 0.5 });
    const actions = {
      setInputs(o) { mesh.set(o); const ch = applyCityMesh(mesh, world); for (const c of ch) sw.net.links[c.idx].capacity = c.to; if (ch.length) { router.refreshAll(); sr.refreshAll(); } },
      applyIntervention(id) { const idx = +id.replace(/^\D+/, ''); for (const [w, r, e] of [[world, router, null], [sw, sr, eng]]) { const f = proposeFixes(w, { idx }).find(f => f.id === id); if (f) f.apply(w, { router: r, engine: e }); } },
      goto: () => true, startEvac: () => {},
    };
    const tools = makeTools({ world, mesh, getStats: () => stats, getState: () => state, router, demand: makeDemand(world), capacity: 3000 });
    agents = wireAgents({ bus, mesh, world, router, demand: makeDemand(world), tools, actions, learner, getState: () => state, getStats: () => stats, capacity: 3000, seconds: 20 });
    wireSuperAgents({ bus, mesh, world, router, tools, A: agents });
    C = new Commander({ tools, mesh, actions, world, bus, learner, agents });
  }, 120000);

  const after = (req, type) => bus.consequences(req.id).filter(e => e.type === type);
  const lastRequest = () => bus.recent(400).find(e => e.type === 'request');

  it('a grid outage in the rain sets off the energy and router agents, all traced to the request', async () => {
    await C.ask('rain 40 mm for 2 h');
    const b = await C.ask('grid down'), req = lastRequest();
    expect(after(req, 'grid.down').length).toBe(1);
    expect(after(req, 'energy.backup')[0].text).toMatch(/Pumps 0 of 7/);
    expect(after(req, 'roads.closed').length).toBe(1);              // stopped pumps close more streets
    expect(after(req, 'routes.refreshed').length).toBe(1);
    expect(after(req, 'roads.closed')[0].text).toMatch(/closed to light vehicles/);
    expect(b.lines.filter(l => l.chain).map(l => l.text)).toContain('↳ watcher: Power grid down');
    expect(b.lines.some(l => l.text.startsWith('↳ ↳ energy:'))).toBe(true);
    await C.ask('reset');
  });
  it('an earthquake closes bridges, refreshes routes once, and plans relief the same way the mesh does', async () => {
    const b = await C.ask('1948 earthquake'), req = lastRequest();
    expect(after(req, 'quake.felt')[0].data.mmi).toBeGreaterThanOrEqual(8.5);
    expect(after(req, 'bridge.closed').length).toBeGreaterThanOrEqual(7);
    expect(after(req, 'routes.refreshed').length).toBe(1);
    expect(after(req, 'evac.advised').length).toBe(1);
    expect(after(req, 'ems.load')[0].data.callsPerHour).toBeGreaterThan(100);
    // the router still finds a road around the closed bridges (along the river, by Diversion Road), so the convoy goes,
    // and the mesh's relief mode says the same
    const plan = after(req, 'relief.planned')[0]; expect(plan.text).toMatch(/road convoy \(by road, about \d+ min around the closures\)/);
    expect(mesh.get('far_bank_road')).toBe(true); expect(mesh.get('relief_mode')).toBe('road');
    expect(b.toolResults.chain.length).toBeGreaterThan(5);
    await C.ask('reset');
  });
  it('learns a wording it did not understand from the next request', async () => {
    expect((await C.ask('make it pour over the city')).title).toBe('Not understood');
    expect((await C.ask('rain 30 mm')).lines[0].text).toMatch(/remember/);
    const b = await C.ask('make it pour over the city'); expect(b.title).toMatch(/Rain 30/); expect(b.lines[0].text).toMatch(/learned/);
    await C.ask('reset');
    expect((await C.ask('activity')).lines.length).toBeGreaterThan(3);
  });
  it('understands the new requests, and "go to" a hospital still moves the camera', () => {
    expect(parseIntent('plan quake')).toEqual({ kind: 'plan', scenario: 'earthquake' });
    expect(parseIntent('prepare for bagyo').scenario).toBe('typhoon');
    expect(parseIntent('ambulances').kind).toBe('responders');
    expect(parseIntent('go to St. Paul’s Hospital').kind).toBe('goto');
    expect(parseIntent('what is the flood risk').kind).toBe('risk');
    expect(parseIntent('what am I missing').kind).toBe('check');
  });
  it('the forecaster gives the storm hour by hour, calibrated like the mesh', async () => {
    const b = await C.ask('rain 40 mm for 2 h'), f = agents.forecast();
    expect(f.peak).toMatchObject({ h: 2, F: 1.04 }); expect(f.first.h).toBeLessThanOrEqual(1); expect(f.clear.h).toBeGreaterThan(2);
    expect(b.lines.some(l => l.by === 'forecaster' && /peak level 1.04 at 2 h/.test(l.text))).toBe(true);
    await C.ask('reset');
  });
  it('a typhoon plan: responders cut off right after the closures, the critic finds generators and dry shelters, the advisory warns', async () => {
    const b = await C.ask('plan typhoon'), req = lastRequest();
    // the router re-prices closed streets on every full refresh, so the cut-off shows at once, not a few seconds later
    const reach = after(req, 'responders.reach')[0]; expect(reach.text).toMatch(/no road to .*Jaro/);
    expect(agents.responders()[0].to.find(t => t.district === 'Jaro').min).toBeNull();
    const flags = after(req, 'critic.flag').map(e => e.data.id); expect(flags).toEqual(expect.arrayContaining(['gensets', 'shelters', 'staging']));
    expect(after(req, 'risk.updated')[0].data.risk[0].score).toBeGreaterThanOrEqual(60);
    const adv = after(req, 'advisory.issued')[0].data; expect(adv.level).toBe(3); expect(adv.lines.at(-1)).toMatch(/not an official/);
    const steps = b.toolResults.plan; expect(steps.length).toBeGreaterThanOrEqual(6);
    const order = { Now: 0, 'Next hours': 1, After: 2 }; expect(steps.map(s => order[s.phase])).toEqual(steps.map(s => order[s.phase]).slice().sort());
    expect(steps.some(s => s.agent === 'critic' && /generators/.test(s.text))).toBe(true);
    expect(new Set(steps.map(s => s.agent)).size).toBeGreaterThanOrEqual(5);
    // after the storm, every agent stands down
    await C.ask('reset'); const back = lastRequest();
    expect(after(back, 'advisory.issued')[0].data.level).toBe(0);
    expect(after(back, 'responders.reach')[0].text).toMatch(/every district again/);
    expect(agents.risk()[0].score).toBeLessThan(15); expect(agents.check()).toEqual([]);
  });
  it('the autopilot finds a live queue, tests fixes, and learns from them', () => {
    let doctor = 0;
    for (let k = 1; k <= 3600 && !learner.mem.counts.outcomes; k++) {
      eng.step();
      if (k % 50 === 0) { sr.setMeasured(eng.linkStats()); sr.refreshOne(); }
      if (k % 5 === 0) { stats = eng.linkStats(); if (k % 50 === 0) state = eng.exportState(); agents.tick(stats, [], eng.t); while (agents.pending.length) { agents.runPending(); doctor++; } }
    }
    const types = bus.recent(400).map(e => e.type);
    expect(doctor).toBeGreaterThan(0);
    expect(types).toContain('traffic.hotspot'); expect(types).toContain('fix.tested');
    expect(learner.mem.counts.tests).toBeGreaterThan(0);
    const tested = bus.recent(400).find(e => e.type === 'fix.tested'); expect(bus.chain(tested.id)[0].type).toBe('traffic.hotspot');
    if (types.includes('fix.applied')) { expect(types).toContain('fix.outcome'); expect(types).toContain('learned'); expect(learner.mem.counts.outcomes).toBe(1); }
  }, 240000);
});
