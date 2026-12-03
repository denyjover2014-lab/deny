// The tools the Commander may call. Every number it reports comes from one of these, with the
// provenance of the data behind it: the Commander (rule-based or LLM) never makes a figure up.
import { PROVENANCE as PV } from '../data/iloiloDemo.js';
import { contractNet, reliefAgents } from './swarm.js';
import { diagnose } from './trafficDoctor.js';

const r1 = v => Math.round(v * 10) / 10;

export function makeTools(ctx) {
  // ctx: { world, mesh, getStats(), buildWorld, seed, vehicles } or, for the live city, { world, mesh, getStats(), getState(), router, demand, capacity }
  const T = {
    queryCorridorState: {
      description: 'Vehicles, mean speed (km/h), standing queue and density on the links of a named street.',
      params: { name: 'string (street name, partial match)' },
      run: ({ name = '' } = {}) => {
        const ALIAS = { diversion: 'benigno s. aquino', 'aquino ave': 'benigno s. aquino', 'diversion road': 'benigno s. aquino' };   // the names people use vs the OSM names
        const q0 = String(name).toLowerCase().trim(), q = ALIAS[q0] || ALIAS[q0.replace(/ (rd|road)$/, '')] || q0, S = ctx.getStats().filter(s => !q || (s.name || '').toLowerCase().includes(q));
        if (!S.length) return { value: null, provenance: PV.SIM, source: 'simulation', note: `no street matching "${name}"` };
        const n = S.reduce((a, s) => a + s.n, 0), queue = S.reduce((a, s) => a + s.queue, 0), vs = S.filter(s => s.meanV !== null);
        const kmh = vs.length ? r1((vs.reduce((a, s) => a + s.meanV * s.n, 0) / Math.max(1, vs.reduce((a, s) => a + s.n, 0))) * 3.6) : null;
        return { value: { street: S[0].name, vehicles: n, standing: queue, meanKmh: kmh, links: S.length }, provenance: PV.SIM, source: 'live simulation (Tier 0)' };
      } },
    getCausalChain: {
      description: 'Why a value is what it is: the chain of causes behind a Causal Mesh node, with provenance.',
      params: { node: 'string (mesh node id)' },
      run: ({ node }) => { if (!ctx.mesh.nodes.has(node)) return { value: null, provenance: PV.SIM, note: `unknown node ${node}` }; const c = ctx.mesh.explain(node); return { value: c, provenance: c[c.length - 1].provenance, source: 'Causal Mesh' }; } },
    checkTideClearance: {
      description: 'Water under the keel at a wharf for a boat of given draft at the current tide.',
      params: { wharf: 'string id (optional)', draft: 'number m (default 1.2)' },
      run: ({ wharf, draft = 1.2 } = {}) => {
        const W = (ctx.world.wharves || []).find(w => !wharf || w.id === wharf || w.name === wharf); if (!W) return { value: null, provenance: PV.ILLUS, note: 'no wharf' };
        const tide = ctx.mesh.get('tide_m'), clearance = r1(W.depthAtMLLW + tide - draft);
        return { value: { wharf: W.name, tide, draft, clearance, ok: clearance >= 0.5 }, provenance: ctx.mesh.nodes.get('tide_m').provenance, source: 'tide input + wharf depth (' + PV.ILLUS + ')' };
      } },
    planRelief: {
      description: 'Contract-Net auction: which asset (road convoy, PAF helicopter, PN boat) should carry relief from A to B now.',
      params: { from: '{x,z}', to: '{x,z}', crossesRiver: 'boolean' },
      run: (task) => { const res = contractNet(task, reliefAgents(ctx.world), ctx); return { value: { winner: res.winner, bids: res.bids.map(b => ({ agent: b.label, cost: b.cost !== undefined ? r1(b.cost) : undefined, why: b.why, decline: b.decline })) }, provenance: PV.SIM, source: 'Contract-Net over Causal Mesh state' }; } },
    simulateIntervention: {
      description: 'Find the worst queue now and test fixes for it in What-If rollouts; returns measured delay changes.',
      params: { seconds: 'number (default 150)' },
      run: ({ seconds = 150 } = {}) => {
        const st = ctx.getState && ctx.getState();   // the live city: rollouts start from the street as it is now
        if (ctx.getState && !st) return { value: { hotspot: null, note: 'no live state yet' }, provenance: PV.SIM, source: 'What-If rollouts' };
        const d = st ? diagnose({ world: ctx.world, router: ctx.router, demand: ctx.demand, state: st, capacity: ctx.capacity, stats: ctx.getStats(), seconds })
          : diagnose({ buildWorld: ctx.buildWorld, stats: ctx.getStats(), seed: ctx.seed, vehicles: ctx.vehicles, seconds });
        if (!d.hot) return { value: { hotspot: null }, provenance: PV.SIM, source: 'What-If rollouts' };
        return { value: { hotspot: d.hot.name || 'link ' + d.hot.idx, hotspotIdx: d.hot.idx, standing: d.hot.queue, seconds,
          tested: d.tested.map(t => ({ id: t.id, label: t.label, delayChangePct: Math.round(t.delayChange * 100), cityChangePct: Math.round((t.cityChange || 0) * 100) })), recommended: d.recommended.map(t => t.id) },
          provenance: PV.SIM, source: st ? `What-If rollouts from the live state, ${seconds} s each` : `What-If rollouts, seed ${ctx.seed}, ${seconds} s each` };
      } },
    computeEvacBottlenecks: {
      description: 'Where evacuees are slowest: flow-field cells with the most walkers per square metre.',
      params: {},
      run: () => { const b = ctx.evacBottlenecks ? ctx.evacBottlenecks() : []; return { value: b, provenance: PV.SIM, source: 'flow-field crowd simulation' }; } },
  };
  return T;
}
