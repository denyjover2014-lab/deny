// Road network: nodes, directed links with lanes, and signal controllers.
// Two-way streets become two directed links that share a centre line; lane k of a directed link
// runs (0.5 + k) lane-widths to the right of that line (right-hand traffic, as in the Philippines).
// Links carry a live `capacity` factor (1 = normal, 0 = closed) that the Causal Mesh lowers for
// floods, quake damage or incidents; the simulation reads it every step.

export const LANE_W = 3.3;

export class RoadNetwork {
  constructor() {
    this.nodes = new Map();   // id -> {id, x, z, out: [linkIdx], inn: [linkIdx], signal}
    this.links = [];          // directed links
    this.byName = new Map();
  }

  addNode(id, x, z) { this.nodes.set(id, { id, x, z, out: [], inn: [], signal: null }); return this; }

  // props: { lanes, lanesBack, vmax (m/s), name, oneway, group }
  addStreet(from, to, props = {}) {
    const a = this.nodes.get(from), b = this.nodes.get(to);
    if (!a || !b) throw new Error(`addStreet: unknown node ${!a ? from : to}`);
    const fwd = this._link(a, b, props.lanes ?? 1, props);
    if (!props.oneway) { const back = this._link(b, a, props.lanesBack ?? props.lanes ?? 1, props, true); fwd.twin = back.idx; back.twin = fwd.idx; }
    return fwd;
  }

  // props.via: intermediate centre-line points [[x, z], ...] for a curved street (the twin runs them backwards)
  _link(a, b, lanes, props, reverse = false) {
    const via = props.via ? (reverse ? props.via.slice().reverse() : props.via) : [];
    const P = [[a.x, a.z], ...via, [b.x, b.z]], px = [], pz = [], cum = [0];
    for (const p of P) { if (px.length && Math.hypot(p[0] - px[px.length - 1], p[1] - pz[pz.length - 1]) < 0.05) continue; px.push(p[0]); pz.push(p[1]); }
    for (let i = 1; i < px.length; i++) cum.push(cum[i - 1] + Math.hypot(px[i] - px[i - 1], pz[i] - pz[i - 1]));
    const len = cum[cum.length - 1];
    if (!(len >= 0.5)) throw new Error('addStreet: zero-length street');
    const d0 = cum[1], ux = (px[1] - px[0]) / d0, uz = (pz[1] - pz[0]) / d0, n = px.length, dn = cum[n - 1] - cum[n - 2];
    const L = { idx: this.links.length, from: a.id, to: b.id, ax: a.x, az: a.z, len, ux, uz, nx: -uz, nz: ux,
      ex: (px[n - 1] - px[n - 2]) / dn, ez: (pz[n - 1] - pz[n - 2]) / dn,           // heading at the far end
      px: n > 2 ? Float64Array.from(px) : null, pz: n > 2 ? Float64Array.from(pz) : null, cum: n > 2 ? Float64Array.from(cum) : null,
      lanes: Math.max(1, lanes | 0), vmax: props.vmax ?? 11.1, name: props.name || '', major: !!props.major,
      group: props.group || props.name || '', twin: -1, capacity: 1, avoid: 0, oneway: !!props.oneway };
    // right-hand normal for heading (ux, uz) in x-east / z-south coordinates is (-uz, ux)
    this.links.push(L); a.out.push(L.idx); b.inn.push(L.idx);
    if (L.name) { if (!this.byName.has(L.name)) this.byName.set(L.name, []); this.byName.get(L.name).push(L.idx); }
    return L;
  }

  // Point at distance s along a link, `off` metres to the right of its centre line; writes out.x, out.z, out.yaw.
  place(L, s, off, out) {
    let ux = L.ux, uz = L.uz, x0 = L.ax, z0 = L.az, d = s;
    if (L.cum) { const C = L.cum; let lo = 0, hi = C.length - 2; if (s >= C[hi]) lo = hi; else while (lo < hi) { const m = (lo + hi + 1) >> 1; if (C[m] <= s) lo = m; else hi = m - 1; }
      const l = C[lo + 1] - C[lo]; ux = (L.px[lo + 1] - L.px[lo]) / l; uz = (L.pz[lo + 1] - L.pz[lo]) / l; x0 = L.px[lo]; z0 = L.pz[lo]; d = s - C[lo]; }
    out.x = x0 + ux * d - uz * off; out.z = z0 + uz * d + ux * off; out.yaw = Math.atan2(ux, uz); return out;
  }

  // Lateral offset of lane k from the centre line (two-way) or from the middle (one-way).
  laneOffset(L, k) { return L.oneway ? (k - (L.lanes - 1) / 2) * LANE_W : (0.5 + k) * LANE_W; }

  pos(L, s, k, out) { return this.place(L, s, this.laneOffset(L, k), out); }

  // A two-phase controller: phase 0 serves the given approach links, phase 1 the rest.
  addSignal(nodeId, { phase0, green = [28, 22], amber = 3, allRed = 2, offset = 0 } = {}) {
    const n = this.nodes.get(nodeId); if (!n) throw new Error(`addSignal: unknown node ${nodeId}`);
    const p0 = new Set((phase0 || []).map(l => (typeof l === 'number' ? l : l.idx)));
    n.signal = { node: nodeId, phaseOf: idx => (p0.has(idx) ? 0 : 1), green: green.slice(), amber, allRed, offset, hold: -1, free: new Set() };
    return n.signal;
  }

  // A signal whose two phases split the approaches by direction: those within 45° of the first approach's
  // axis (either way) go in phase 0, the crossing ones in phase 1. For junctions with no hand-made plan.
  autoSignal(nodeId, opts = {}) {
    const n = this.nodes.get(nodeId), all = n.inn.map(i => this.links[i]), inn = all.filter(L => L.len >= 15); if (inn.length < 2) return null;
    const ref = inn.slice().sort((a, b) => (b.major - a.major) || (b.lanes - a.lanes))[0];
    const phase0 = inn.filter(L => Math.abs(L.ex * ref.ex + L.ez * ref.ez) > 0.7).map(L => L.idx);
    const sig = this.addSignal(nodeId, { phase0, ...opts }); for (const L of all) if (L.len < 15) sig.free.add(L.idx);
    return sig;
  }

  // The kind of junction at a node: 'end' (map edge or dead end), 'pass' (one street continuing), 'junction'.
  nodeKind(n) { const nb = new Set([...n.out.map(i => this.links[i].to), ...n.inn.map(i => this.links[i].from)]); return nb.size <= 1 ? 'end' : nb.size === 2 ? 'pass' : 'junction'; }

  cycle(sig) { return sig.green[0] + sig.green[1] + 2 * (sig.amber + sig.allRed); }

  // 'G', 'Y' or 'R' for an approach link at time t (s). sig.hold >= 0 forces that phase green (EMS pre-emption).
  lamp(linkIdx, t) {
    const L = this.links[linkIdx], sig = this.nodes.get(L.to).signal; if (!sig) return 'G';
    if (sig.free.has(linkIdx)) return 'G';   // short links inside a junction: never stop a vehicle in the middle of it
    const ph = sig.phaseOf(linkIdx);
    if (sig.hold >= 0) return sig.hold === ph ? 'G' : 'R';
    const c = this.cycle(sig), u = (((t + sig.offset) % c) + c) % c;
    const s0 = ph === 0 ? 0 : sig.green[0] + sig.amber + sig.allRed, g = sig.green[ph];
    if (u >= s0 && u < s0 + g) return 'G';
    if (u >= s0 + g && u < s0 + g + sig.amber) return 'Y';
    return 'R';
  }

  // Exits from the end of a link: no U-turn back onto the twin unless it is a dead end; closed links excluded.
  exits(linkIdx) {
    const L = this.links[linkIdx], n = this.nodes.get(L.to);
    const ok = n.out.filter(o => o !== L.twin && this.links[o].capacity > 0);
    if (ok.length) return ok;
    return n.out.filter(o => this.links[o].capacity > 0);
  }
}
