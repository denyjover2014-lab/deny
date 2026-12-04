// Tiers 1 and 2 in their own Web Worker: the Causal Mesh, the blackboard, the Traffic Doctor, the
// relief auction and the Commander, for the whole city. What-If rollouts run here too, from the live
// state the simulation worker sends every few seconds, so a fast-forward never stalls the 3D view.
import { buildCity, makeDemand } from '../data/cityWorld.js';
import { cityMesh, prepareCity, applyCityMesh } from './cityMesh.js';
import { Router } from '../sim/router.js';
import { Blackboard } from './swarm.js';
import { makeTools } from './tools.js';
import { proposeFixes } from './trafficDoctor.js';
import { Commander, ollamaLLM } from './commander.js';
import { EventBus } from './events.js';
import { Learner } from './learner.js';
import { wireAgents } from './agents.js';
import { wireSuperAgents } from './superAgents.js';

let world, mesh, router, demand, tools, commander, agents, learner, places = [], stats = [], crowd = [], liveState = null, llm = null, simT = 0, memT = 0;
// events whose details the page draws: the alert badge, the risk bars, the responder arcs
const PAGE_DATA = new Set(['advisory.issued', 'risk.updated', 'responders.reach', 'plan.made']);
const bus = new EventBus(); bus.clock = () => simT;
const board = new Blackboard(), applied = new Map();

function init({ city, capacity = 3000, memory = null }) {
  const t0 = performance.now();
  world = prepareCity(buildCity(city)); mesh = cityMesh(world);
  router = new Router(world.net, world.dests.map(d => d.link)); demand = makeDemand(world);
  tools = makeTools({ world, mesh, getStats: () => stats, getState: () => liveState, router, demand, capacity, evacBottlenecks: () => crowd });
  learner = new Learner(memory);
  agents = wireAgents({ bus, mesh, world, router, demand, tools, actions, learner, getState: () => liveState, getStats: () => stats, capacity, seconds: 30 });
  wireSuperAgents({ bus, mesh, world, router, tools, A: agents });   // forecaster, responders, risk, critic, advisory, planner
  commander = new Commander({ tools, mesh, actions, world, bus, learner, agents });
  // every event goes to the page (activity feed, toasts for what the agents did on their own); memory is saved there
  bus.on('*', e => { postMessage({ type: 'event', e: { id: e.id, type: e.type, by: e.by, text: e.text, cause: e.cause, depth: e.depth, t: Math.round(e.t), provenance: e.provenance, data: PAGE_DATA.has(e.type) ? e.data : undefined } });
    if (learner.dirty && Date.now() - memT > 2000) { memT = Date.now(); postMessage({ type: 'memory', memory: learner.export() }); } }, 'page');
  places = placeList();
  postMessage({ type: 'mesh', nodes: meshView() });
  postMessage({ type: 'brainReady', ms: Math.round(performance.now() - t0), places: places.length });
}

// Everything "go to" can find: districts, named places, gates, bridges, chargers, pumps, then streets.
function placeList() {
  const P = [], c = world.city;
  for (const d of c.districts) if (d.c) P.push({ name: d.n, x: d.c[0], z: d.c[1] });
  for (const p of c.places) P.push({ name: p.n.replace(/^poi:/, ''), x: p.x, z: p.z });
  for (const g of world.gates) P.push({ name: g.name + ' (' + g.road + ')', x: g.x, z: g.z });
  for (const b of world.bridges) P.push({ name: b.n, x: b.p[0], z: b.p[1] });
  for (const e of world.ev) P.push({ name: e.name, x: e.x, z: e.z });
  for (const p of world.pumps) P.push({ name: p.name, x: p.x, z: p.z });
  const seen = new Set();
  for (const L of world.net.links) if (L.name && !seen.has(L.name)) { seen.add(L.name); const p = { x: 0, z: 0, yaw: 0 }; world.net.place(L, L.len / 2, 0, p); P.push({ name: L.name, x: p.x, z: p.z }); }
  return P;
}
function findPlace(q) {
  q = String(q).toLowerCase().replace(/[?.!]/g, '').trim(); if (!q) return null;
  const words = q.split(/\s+/).filter(w => w.length > 2);
  return places.find(p => p.name.toLowerCase().includes(q)) || places.find(p => { const n = p.name.toLowerCase(); return n.length > 3 && q.includes(n); })
    || places.find(p => { const n = p.name.toLowerCase(); return words.length && words.every(w => n.includes(w)); }) || places.find(p => words.some(w => w.length > 3 && p.name.toLowerCase().split(/\W+/).includes(w)));
}

const actions = {
  setInputs(o) { mesh.set(o); const changes = applyCityMesh(mesh, world); if (changes.length) router.refreshAll(); postMessage({ type: 'capacity', changes }); postMessage({ type: 'mesh', nodes: meshView() }); },
  applyIntervention(id) {   // the same fix on the brain's copy, so later rollouts start from the city as it now is
    const idx = +String(id).replace(/^\D+/, ''), fix = proposeFixes(world, { idx }).find(f => f.id === id);
    if (fix && !applied.has(id)) applied.set(id, fix.apply(world, { router }));
    postMessage({ type: 'intervention', id });
  },
  goto(place) { const p = findPlace(place); if (p) postMessage({ type: 'goto', x: p.x, z: p.z, name: p.name }); return !!p; },
  startEvac(at) { postMessage({ type: 'evac', x: at[0], z: at[1], walkers: 600 }); },
};
const meshView = () => [...mesh.nodes.values()].map(n => ({ id: n.id, label: n.label, value: n.value, unit: n.unit, provenance: n.provenance, kind: n.kind, inputs: n.inputs }));

let refreshT = 0;
onmessage = async e => {
  const m = e.data;
  if (m.type === 'init') init(m);
  else if (!world) return;
  else if (m.type === 'stats') { stats = m.stats; crowd = m.crowd || []; simT = m.t || simT; board.write('links', stats, { by: 'tier0' }); if (++refreshT % 2 === 0) { router.setMeasured(stats); router.refreshOne(); }
    agents.tick(stats, crowd, simT); if (agents.pending.length) setTimeout(() => agents.runPending(), 0); }
  else if (m.type === 'simEvent') bus.emit(m.kind, m.data || {}, { by: m.by || 'simulation', text: m.text || '' });
  else if (m.type === 'state') liveState = m.state;
  else if (m.type === 'llm') { llm = m.on ? ollamaLLM({ url: m.url, model: m.model }) : null; postMessage({ type: 'llm', on: !!llm, model: m.model }); }
  else if (m.type === 'undo') { const n = applied.size; for (const u of applied.values()) u(); applied.clear(); if (agents.watch) agents.watch = null; if (n) bus.emit('fix.undone', { n }, { by: 'person', text: `${n} live fix${n > 1 ? 'es' : ''} undone` }); }
  else if (m.type === 'forget') { learner.reset(); postMessage({ type: 'memory', memory: learner.export() }); bus.emit('memory.cleared', {}, { by: 'person', text: 'Learned memory cleared' }); }
  else if (m.type === 'ask') {
    const t0 = performance.now(); commander.llm = llm;
    const b = await commander.ask(m.text, { at: m.at });
    if (learner.dirty) postMessage({ type: 'memory', memory: learner.export() });
    postMessage({ type: 'briefing', id: m.id, briefing: { title: b.title, lines: b.lines, arcs: b.arcs, by: b.by, summary: b.summary, intent: b.intent }, ms: Math.round(performance.now() - t0) });
  }
  else if (m.type === 'meshView') postMessage({ type: 'mesh', nodes: meshView() });
};
