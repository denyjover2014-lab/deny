// LAYER 2 — the Causal Mesh: one directed graph that links every domain, so a change anywhere
// (rain, tide, an earthquake, a grid outage) flows through to what it causes (drain overload, flood
// depth, road and bridge capacity, EMS demand, the relief mode), each value carrying its provenance.
// Model nodes are deterministic functions of their inputs; explain(id) walks the chain back to the
// observed or assumed inputs, which is what the Commander and the X-ray view show.
import { PROVENANCE as PV } from '../data/iloiloDemo.js';

const RANK = { [PV.LIVE]: 0, [PV.HIST]: 1, [PV.EST]: 2, [PV.ILLUS]: 3, [PV.SIM]: 4 };

export class CausalMesh {
  constructor() { this.nodes = new Map(); this.order = null; this.listeners = []; }

  input(id, value, { unit = '', provenance = PV.EST, label = id, source = '' } = {}) {
    this.nodes.set(id, { id, kind: 'input', value, unit, provenance, label, source, inputs: [] }); this.order = null; return this;
  }
  model(id, inputs, fn, { unit = '', label = id, note = '' } = {}) {
    this.nodes.set(id, { id, kind: 'model', inputs, fn, unit, label, note, value: undefined, provenance: PV.EST }); this.order = null; return this;
  }

  // Topological order (Kahn); throws on a cycle, which would make the mesh ambiguous.
  _sort() {
    const indeg = new Map(), out = new Map();
    for (const n of this.nodes.values()) { indeg.set(n.id, 0); out.set(n.id, []); }
    for (const n of this.nodes.values()) for (const i of n.inputs) { if (!this.nodes.has(i)) throw new Error(`causal mesh: ${n.id} needs unknown ${i}`); indeg.set(n.id, indeg.get(n.id) + 1); out.get(i).push(n.id); }
    const q = [...indeg].filter(([, d]) => d === 0).map(([id]) => id), order = [];
    while (q.length) { const id = q.shift(); order.push(id); for (const o of out.get(id)) { indeg.set(o, indeg.get(o) - 1); if (indeg.get(o) === 0) q.push(o); } }
    if (order.length !== this.nodes.size) throw new Error('causal mesh: cycle detected');
    this.order = order; return order;
  }

  // Set observed values and recompute everything downstream. A model value is only as trustworthy as its
  // weakest input: its provenance is the weakest of theirs, and never better than Estimated.
  set(changes = {}) {
    for (const [id, v] of Object.entries(changes)) {
      const n = this.nodes.get(id); if (!n || n.kind !== 'input') throw new Error(`causal mesh: ${id} is not an input`);
      if (v && typeof v === 'object' && 'value' in v) { n.value = v.value; if (v.provenance) n.provenance = v.provenance; if (v.source) n.source = v.source; } else n.value = v;
    }
    return this.recompute();
  }
  recompute() {
    for (const id of this.order || this._sort()) {
      const n = this.nodes.get(id); if (n.kind !== 'model') continue;
      const ins = n.inputs.map(i => this.nodes.get(i));
      n.value = n.fn(...ins.map(i => i.value));
      let worst = PV.EST; for (const i of ins) if (RANK[i.provenance] > RANK[worst]) worst = i.provenance; n.provenance = worst;
    }
    for (const f of this.listeners) f(this);
    return this;
  }
  get(id) { const n = this.nodes.get(id); return n ? n.value : undefined; }
  onChange(f) { this.listeners.push(f); }

  // The chain behind a value: every node it depends on, inputs first, each with value and provenance.
  explain(id) {
    const seen = new Set(), chain = [];
    const visit = k => { if (seen.has(k)) return; seen.add(k); const n = this.nodes.get(k); for (const i of n.inputs) visit(i); chain.push({ id: k, label: n.label, value: n.value, unit: n.unit, provenance: n.provenance, kind: n.kind, note: n.note || n.source || '' }); };
    visit(id); return chain;
  }
}

// Flood depth -> share of normal road capacity, after the MMDA flood gauge the Iloilo app uses:
// gutter to half-knee (8–10 in) passable to all; half-tire to knee (13–19 in) not light vehicles; 26 in and over: none.
export function floodCapacity(depthCm) {
  if (depthCm < 10) return 1;
  if (depthCm < 26) return 0.6;      // gutter to half-knee: everyone, slowly
  if (depthCm < 50) return 0.25;     // half-tire to knee: trucks and high jeepneys only
  if (depthCm < 66) return 0.1;
  return 0;                          // tire, waist, chest: no vehicles
}

// The standard Iloilo mesh, built on a demo world (zones, bridge) or a real one from the adapter.
export function iloiloMesh(world) {
  const M = new CausalMesh();
  M.input('rain_mmph', 0, { unit: 'mm/h', provenance: PV.EST, label: 'Rain rate', source: 'PAGASA / AirGradient gauge when connected' })
   .input('tide_m', 0.6, { unit: 'm', provenance: PV.EST, label: 'Tide height', source: 'Iloilo tide table (hunas/taob)' })
   .input('quake_mag', 0, { unit: 'Mw', provenance: PV.SIM, label: 'Earthquake magnitude', source: 'scenario' })
   .input('quake_km', 30, { unit: 'km', provenance: PV.SIM, label: 'Distance to epicentre', source: 'scenario' })
   .input('wind_kt', 8, { unit: 'kt', provenance: PV.EST, label: 'Wind', source: 'PAGASA' })
   .input('grid_ok', true, { label: 'Power grid up', provenance: PV.EST, source: 'MORE Power status when connected' });
  // drains lose capacity when the high tide backs up the outfalls (taob)
  M.model('drain_mmph', ['tide_m'], t => 12 * (t > 1.2 ? Math.max(0.3, 1 - (t - 1.2) * 0.9) : 1), { unit: 'mm/h', label: 'Drain capacity', note: 'about 12 mm/h at low tide; less as the tide backs up the outfalls' });
  M.model('runoff_mmph', ['rain_mmph', 'drain_mmph'], (r, d) => Math.max(0, r - d), { unit: 'mm/h', label: 'Water the drains cannot take' });
  for (const z of world.floodZones || []) {
    M.model('flood_' + z.id, ['runoff_mmph', 'tide_m'], (ro, t) => Math.max(0, ro * 2.4 * (z.ground < 1.6 ? 1.5 : 1) + (t > z.ground ? (t - z.ground) * 100 : 0)), { unit: 'cm', label: 'Flood depth · ' + z.name });
    M.model('cap_' + z.id, ['flood_' + z.id], floodCapacity, { label: 'Road capacity · ' + z.name });
  }
  M.model('mmi', ['quake_mag', 'quake_km'], (m, km) => (m > 0 ? Math.max(0, Math.min(10, 1.5 * m - 3.2 * Math.log10(Math.max(1, km)) + 0.9)) : 0), { label: 'Shaking intensity (MMI-like)', note: 'simple attenuation; replace with the PHIVOLCS relation used in the app' });
  M.model('bridge_cap', ['mmi'], i => (i >= 8 ? 0 : i >= 7 ? 0.5 : 1), { label: 'Bridge capacity', note: 'closed for inspection at VIII+, one lane each way at VII' });
  M.model('ems_calls_ph', ['mmi', 'flood_' + ((world.floodZones || [])[0] || { id: 'x' }).id].filter(k => M.nodes.has(k) || k === 'mmi'), (i, f = 0) => Math.round(3 + Math.max(0, i - 5) ** 2 * 6 + f / 10), { unit: 'calls/h', label: 'EMS calls expected' });
  M.model('shelter_power', ['grid_ok'], ok => (ok ? 'grid' : 'rooftop solar + EV battery backup'), { label: 'Shelter power' });
  M.model('relief_mode', ['bridge_cap', 'wind_kt', 'rain_mmph', 'tide_m'], (b, w, r, t) => (b >= 0.5 ? 'road' : w < 35 && r < 30 ? 'air (PAF helicopter)' : t >= 0.8 ? 'sea (PN boat)' : 'wait for conditions'), { label: 'Relief mode' });
  return M.recompute();
}

// Push the mesh's road consequences into the road network (what the simulation drives on).
export function applyMeshToNetwork(M, world) {
  const net = world.net, changes = [];
  for (const L of net.links) {
    let cap = 1;
    if (/Diversion Bridge/.test(L.name)) cap = Math.min(cap, M.get('bridge_cap'));
    for (const z of world.floodZones || []) {
      const mx = L.ax + L.ux * L.len / 2, mz = L.az + L.uz * L.len / 2;
      if (Math.hypot(mx - z.x, mz - z.z) < z.r + L.len / 2) cap = Math.min(cap, M.get('cap_' + z.id));
    }
    if (L.capacity !== cap) { changes.push({ idx: L.idx, from: L.capacity, to: cap }); L.capacity = cap; }
  }
  return changes;
}
