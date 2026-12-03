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
    if (!props.oneway) { const back = this._link(b, a, props.lanesBack ?? props.lanes ?? 1, props); fwd.twin = back.idx; back.twin = fwd.idx; }
    return fwd;
  }

  _link(a, b, lanes, props) {
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
    if (len < 0.5) throw new Error('addStreet: zero-length street');
    const L = { idx: this.links.length, from: a.id, to: b.id, ax: a.x, az: a.z, len, ux: dx / len, uz: dz / len,
      nx: -dz / len, nz: dx / len, lanes: Math.max(1, lanes | 0), vmax: props.vmax ?? 11.1, name: props.name || '',
      group: props.group || props.name || '', twin: -1, capacity: 1, avoid: 0, oneway: !!props.oneway };
    // right-hand normal for heading (ux, uz) in x-east / z-south coordinates is (-uz, ux)
    this.links.push(L); a.out.push(L.idx); b.inn.push(L.idx);
    if (L.name) { if (!this.byName.has(L.name)) this.byName.set(L.name, []); this.byName.get(L.name).push(L.idx); }
    return L;
  }

  // Lateral offset of lane k from the centre line (two-way) or from the middle (one-way).
  laneOffset(L, k) { return L.oneway ? (k - (L.lanes - 1) / 2) * LANE_W : (0.5 + k) * LANE_W; }

  pos(L, s, k, out) {
    const off = this.laneOffset(L, k);
    out.x = L.ax + L.ux * s + L.nx * off; out.z = L.az + L.uz * s + L.nz * off; out.yaw = Math.atan2(L.ux, L.uz);
    return out;
  }

  // A two-phase controller: phase 0 serves the given approach links, phase 1 the rest.
  addSignal(nodeId, { phase0, green = [28, 22], amber = 3, allRed = 2, offset = 0 } = {}) {
    const n = this.nodes.get(nodeId); if (!n) throw new Error(`addSignal: unknown node ${nodeId}`);
    const p0 = new Set((phase0 || []).map(l => (typeof l === 'number' ? l : l.idx)));
    n.signal = { node: nodeId, phaseOf: idx => (p0.has(idx) ? 0 : 1), green: green.slice(), amber, allRed, offset, hold: -1 };
    return n.signal;
  }

  cycle(sig) { return sig.green[0] + sig.green[1] + 2 * (sig.amber + sig.allRed); }

  // 'G', 'Y' or 'R' for an approach link at time t (s). sig.hold >= 0 forces that phase green (EMS pre-emption).
  lamp(linkIdx, t) {
    const L = this.links[linkIdx], sig = this.nodes.get(L.to).signal; if (!sig) return 'G';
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
