// Tiers 1 and 2 in their own Web Worker: the Causal Mesh, the blackboard, the Traffic Doctor, the
// relief auction and the Commander. What-If rollouts run here too, so a 150 s fast-forward never
// stalls the 3D view. Live link states arrive from the simulation worker (via the main thread).
import { buildDemo } from '../data/iloiloDemo.js';
import { iloiloMesh, applyMeshToNetwork } from './causalMesh.js';
import { Blackboard } from './swarm.js';
import { makeTools } from './tools.js';
import { Commander, ollamaLLM } from './commander.js';

const world = buildDemo(), mesh = iloiloMesh(world), board = new Blackboard();
let stats = [], crowd = [], llm = null;
const places = () => {
  const P = [...world.net.nodes.values()].map(n => ({ name: n.id.replace(/_/g, ' '), x: n.x, z: n.z }));
  for (const s of world.shelters) P.push({ name: s[2], x: s[0], z: s[1] });
  for (const z of world.landingZones) P.push({ name: z.name, x: z.x, z: z.z });
  for (const w of world.wharves) P.push({ name: w.name, x: w.x, z: w.z });
  for (const L of world.net.links) if (L.name) P.push({ name: L.name, x: L.ax + L.ux * L.len / 2, z: L.az + L.uz * L.len / 2 });
  return P;
};
const tools = makeTools({ world, mesh, getStats: () => stats, buildWorld: () => { const w = buildDemo(); applyMeshToNetwork(iloiloMesh(w).set(currentInputs()), w); return w; }, seed: 7, vehicles: 260, evacBottlenecks: () => crowd });
function currentInputs() { const o = {}; for (const n of mesh.nodes.values()) if (n.kind === 'input') o[n.id] = n.value; return o; }

const actions = {
  setInputs(o) { mesh.set(o); const changes = applyMeshToNetwork(mesh, world); postMessage({ type: 'capacity', changes }); postMessage({ type: 'mesh', nodes: meshView() }); },
  applyIntervention(id) { postMessage({ type: 'intervention', id }); },
  goto(place) { const q = String(place).toLowerCase(), p = places().find(p => p.name.toLowerCase().includes(q)); if (p) postMessage({ type: 'goto', x: p.x, z: p.z, name: p.name }); return !!p; },
  startEvac() { postMessage({ type: 'evac', walkers: 600 }); },
};
const commander = new Commander({ tools, mesh, actions });
const meshView = () => [...mesh.nodes.values()].map(n => ({ id: n.id, label: n.label, value: n.value, unit: n.unit, provenance: n.provenance, kind: n.kind, inputs: n.inputs }));

onmessage = async e => {
  const m = e.data;
  if (m.type === 'stats') { stats = m.stats; crowd = m.crowd || []; board.write('links', stats, { by: 'tier0' }); }
  else if (m.type === 'llm') { llm = m.on ? ollamaLLM({ url: m.url, model: m.model }) : null; postMessage({ type: 'llm', on: !!llm, model: m.model }); }
  else if (m.type === 'ask') {
    const t0 = performance.now(); commander.llm = llm;
    const b = await commander.ask(m.text);
    postMessage({ type: 'briefing', id: m.id, briefing: { title: b.title, lines: b.lines, arcs: b.arcs, by: b.by, summary: b.summary, intent: b.intent }, ms: Math.round(performance.now() - t0) });
  }
  else if (m.type === 'meshView') postMessage({ type: 'mesh', nodes: meshView() });
};
postMessage({ type: 'mesh', nodes: meshView() });
