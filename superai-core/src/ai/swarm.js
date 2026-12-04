// Tier 1 — the tactical swarm. One shared blackboard every agent reads and writes, and a
// Contract-Net auction for tasks: an announcer posts a task, every capable agent bids its cost (or
// declines with a reason), the cheapest feasible bid wins. Relief, EMS and the Traffic Doctor all use
// the same two mechanisms instead of separate scripts.
import { PROVENANCE as PV } from '../data/iloiloDemo.js';

export class Blackboard {
  constructor() { this.data = new Map(); this.subs = new Map(); this.log = []; }
  write(key, value, { by = 'system', provenance = PV.SIM } = {}) {
    const e = { key, value, by, provenance, t: Date.now() }; this.data.set(key, e);
    this.log.unshift(e); if (this.log.length > 200) this.log.length = 200;
    for (const f of this.subs.get(key) || []) f(e); for (const f of this.subs.get('*') || []) f(e);
    return e;
  }
  read(key) { const e = this.data.get(key); return e ? e.value : undefined; }
  entry(key) { return this.data.get(key); }
  on(key, f) { if (!this.subs.has(key)) this.subs.set(key, []); this.subs.get(key).push(f); return () => { const a = this.subs.get(key); a.splice(a.indexOf(f), 1); }; }
}

// Contract-Net: agents implement bid(task, ctx) -> { cost, why } or { decline: reason }.
export function contractNet(task, agents, ctx) {
  const bids = agents.map(a => { const b = a.bid(task, ctx) || { decline: 'no answer' }; return { agent: a.id, label: a.label, ...b }; });
  const ok = bids.filter(b => !b.decline && Number.isFinite(b.cost)).sort((x, y) => x.cost - y.cost);
  return { task, winner: ok[0] || null, bids };
}

// ---- relief assets (CDRRMO road convoy, PAF helicopter, PN boat): each knows its own limits
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
// road time (s) from task.from to task.to by the live router: null when no road is open, undefined when it cannot tell
// (no router, or no routed destination near task.to)
const near = new WeakMap();
export function roadTime(task, ctx) {
  const w = ctx.world, r = ctx.router; if (!r || !w || !w.dests || !w.net) return undefined;
  let c = near.get(w); if (!c) near.set(w, c = new Map()); const key = task.from.x + ',' + task.from.z + '>' + task.to.x + ',' + task.to.z;
  if (!c.has(key)) { const p = { x: 0, z: 0, yaw: 0 }; let from = -1, bd = Infinity;
    for (const L of w.net.links) { if (L.lanes < 1) continue; w.net.place(L, L.len / 2, 0, p); const d = (p.x - task.from.x) ** 2 + (p.z - task.from.z) ** 2; if (d < bd) { bd = d; from = L.idx; } }
    const k = w.dests.map((d, k) => ({ k, d: Math.hypot(d.x - task.to.x, d.z - task.to.z) })).sort((a, b) => a.d - b.d).find(o => o.d < 800);
    c.set(key, k && from >= 0 ? { from, k: k.k } : null); }
  const o = c.get(key); if (!o) return undefined; const t = r.timeTo(o.k, o.from); return Number.isFinite(t) ? t : null;
}

export function reliefAgents(world) {
  return [
    { id: 'convoy', label: 'CDRRMO road convoy', bid(task, ctx) {
      // with the live router: is there an open road, and how long is it around every closure?
      const road = roadTime(task, ctx);
      if (road !== undefined) { if (road === null) return { decline: 'no open road: the router finds every route closed' };
        const min = road / 60 * 1.3;   // a loaded convoy is slower than the traffic the router measures
        return { cost: min, why: `by road, about ${Math.round(min)} min around the closures`, minutes: Math.round(min) }; }
      const bridge = ctx.mesh.get('bridge_cap'); if (task.crossesRiver && bridge <= 0) return { decline: 'every river bridge is closed (best capacity 0)' };
      const speed = 8 * Math.max(0.2, task.crossesRiver ? bridge : 1);   // m/s
      return { cost: dist(task.from, task.to) * 1.4 / speed / 60, why: `by road at about ${Math.round(speed * 3.6)} km/h` }; } },
    { id: 'paf', label: 'PAF helicopter', bid(task, ctx) {
      const wind = ctx.mesh.get('wind_kt'), rain = ctx.mesh.get('rain_mmph');
      if (wind >= 35) return { decline: `wind ${wind} kt is over the 35 kt limit` };
      if (rain >= 30) return { decline: `rain ${rain} mm/h is too heavy to fly` };
      const lz = (world.landingZones || []).filter(z => z.size >= 30).sort((a, b) => dist(a, task.to) - dist(b, task.to))[0];
      if (!lz) return { decline: 'no landing zone large enough near the destination' };
      return { cost: 25 + dist(task.from, lz) / 55 / 60 + dist(lz, task.to) / 1.3 / 60 / 4, why: `flies to ${lz.name}`, lz: lz.id }; } },
    { id: 'pn', label: 'PN boat (sealift)', bid(task, ctx) {
      const tide = ctx.mesh.get('tide_m'), draft = 1.2;
      const w = (world.wharves || []).sort((a, b) => dist(a, task.to) - dist(b, task.to))[0];
      if (!w) return { decline: 'no wharf near the destination' };
      const clearance = w.depthAtMLLW + tide - draft;
      if (clearance < 0.5) return { decline: `only ${clearance.toFixed(1)} m under the keel at ${w.name} (tide ${tide} m)` };
      return { cost: 40 + dist(task.from, w) / 7 / 60 + dist(w, task.to) / 1.3 / 60 / 4, why: `sails to ${w.name} (${clearance.toFixed(1)} m clearance)`, wharf: w.id }; } },
  ];
}
