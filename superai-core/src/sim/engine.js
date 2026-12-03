// Tier 0 — the reflex kernel. One deterministic, allocation-free step function over flat typed arrays
// (Structure-of-Arrays). It runs in the simulation worker for the live view and, unchanged, in
// headless sandboxes for What-If rollouts, so "what the AI tested" is exactly "what you will see".
import { mulberry32 } from '../core/prng.js';
import { idmAccel, mobilWantsChange, IDM_DEFAULTS } from './idm.js';
import { SpatialHash } from './spatialHash.js';

export const KIND = { NONE: 0, CAR: 1, JEEPNEY: 2, MOTO: 3, WALKER: 4, EMS: 5 };
const LEN = [0, 4.5, 7.0, 2.1, 0.5, 5.5];
const V0 = [0, 13.9, 11.1, 15.3, 1.3, 16.7];   // desired speeds, m/s (50, 40, 55 km/h, walking 1.3 m/s, 60)
export const STRIDE = 6;                         // snapshot floats per agent: x, z, yaw, kind, state, speed

export class SimEngine {
  constructor(net, { capacity = 4096, seed = 1, dt = 0.1, vehicles = 600, walkers = 0, bounds, flow = null } = {}) {
    this.net = net; this.N = capacity; this.dt = dt; this.t = 0; this.seed = seed; this.rng = mulberry32(seed);
    const N = capacity;
    this.kind = new Uint8Array(N); this.state = new Uint8Array(N);
    this.link = new Int32Array(N).fill(-1); this.next = new Int32Array(N).fill(-1); this.lane = new Uint8Array(N);
    this.s = new Float32Array(N); this.v = new Float32Array(N); this.v0 = new Float32Array(N);
    this.lat = new Float32Array(N); this.x = new Float32Array(N); this.z = new Float32Array(N); this.yaw = new Float32Array(N);
    this.wait = new Float32Array(N); this.lcT = new Float32Array(N); this.active = new Uint8Array(N);
    this.order = new Int32Array(N); this.bucketStart = null; this.bucketKey = new Int32Array(N);
    // 5 m cells: walker separation looks 1.5 m around, so a query touches at most 4 cells even inside a crowd
    this.flow = flow; this.hash = new SpatialHash({ cell: 5, capacity: N, ...(bounds || {}) });
    this.kpi = { exited: 0, arrived: 0, delay: 0, stoppedShare: 0, meanSpeed: 0, ped: 0, veh: 0 };
    this.targetVehicles = vehicles; this.targetWalkers = walkers;
    this.sources = []; this.sinks = new Set();
    for (const L of net.links) { const a = net.nodes.get(L.from), b = net.nodes.get(L.to);
      if (a.inn.length + a.out.length <= 2 && a.inn.every(i => net.links[i].twin === L.idx || net.links[i].to === a.id)) this.sources.push(L.idx);
      if (b.inn.length + b.out.length <= 2) this.sinks.add(L.idx); }
    if (!this.sources.length) this.sources = net.links.map(l => l.idx);
    this.walkerSpawns = []; this.entries = new Uint32Array(net.links.length);   // vehicles that entered each link (for KPIs and tests)
    this._p = { x: 0, z: 0, yaw: 0 };
    this.fill();
  }

  // ---- spawning: keep the target numbers of vehicles and walkers in the network
  fill() {
    let veh = 0, ped = 0; for (let i = 0; i < this.N; i++) if (this.active[i]) { if (this.kind[i] === KIND.WALKER) ped++; else veh++; }
    // vehicles enter only where a lane start is free; a few blocked entries end this round, they do not stop walkers spawning
    let misses = this.sources.length * 2;
    for (let i = 0; i < this.N && veh < this.targetVehicles && misses > 0; i++) { if (this.active[i]) continue; if (this.spawnVehicle(i)) veh++; else misses--; }
    if (this.walkerSpawns.length) for (let i = 0; i < this.N && ped < this.targetWalkers; i++) { if (this.active[i]) continue; this.spawnWalker(i); ped++; }
  }
  pickKind() { const r = this.rng(); return r < 0.55 ? KIND.CAR : r < 0.8 ? KIND.JEEPNEY : KIND.MOTO; }
  spawnVehicle(i, kindOverride) {
    const r = this.rng, Lidx = this.sources[Math.floor(r() * this.sources.length)], L = this.net.links[Lidx]; if (L.capacity <= 0) return false;
    const lane = Math.floor(r() * L.lanes), kind = kindOverride || this.pickKind();
    // only where the lane start is free (no spawning on top of a queue)
    for (let j = 0; j < this.N; j++) if (this.active[j] && this.link[j] === Lidx && this.lane[j] === lane && this.s[j] < LEN[kind] + LEN[this.kind[j]] + 4) return false;
    this.active[i] = 1; this.kind[i] = kind; this.link[i] = Lidx; this.lane[i] = lane; this.s[i] = 0; this.v[i] = 5;
    this.v0[i] = V0[kind] * (0.85 + 0.3 * r()); this.lat[i] = this.net.laneOffset(L, lane); this.wait[i] = 0; this.lcT[i] = r();
    this.next[i] = this.chooseNext(Lidx); this.state[i] = 0; return true;
  }
  spawnWalker(i) {
    const r = this.rng, p = this.walkerSpawns[Math.floor(r() * this.walkerSpawns.length)];
    this.active[i] = 1; this.kind[i] = KIND.WALKER; this.link[i] = -1; this.x[i] = p[0] + (r() - 0.5) * 20; this.z[i] = p[1] + (r() - 0.5) * 20;
    this.v[i] = 0; this.v0[i] = V0[KIND.WALKER] * (0.8 + 0.4 * r()); this.state[i] = 0; this.wait[i] = 0;
  }

  // ---- route choice at the end of a link: lanes and the AI's avoid-weights decide
  chooseNext(Lidx) {
    if (this.sinks.has(Lidx)) return -1;   // at the edge of the map: leave
    const ex = this.net.exits(Lidx); if (!ex.length) return -1; if (ex.length === 1) return ex[0];
    let tot = 0; const w = ex.map(o => { const L = this.net.links[o]; const v = L.lanes * L.capacity * Math.exp(-3 * L.avoid); tot += v; return v; });
    let u = this.rng() * tot; for (let k = 0; k < ex.length; k++) { u -= w[k]; if (u <= 0) return ex[k]; } return ex[ex.length - 1];
  }

  // ---- lane buckets: vehicles ordered by position within each (link, lane), O(N) + small sorts
  buildBuckets() {
    const N = this.N, LL = this.net.links.length * 8;
    if (!this.bucketStart || this.bucketStart.length !== LL + 1) { this.bucketStart = new Int32Array(LL + 1); this.bucketCount = new Int32Array(LL); }
    const cnt = this.bucketCount; cnt.fill(0);
    for (let i = 0; i < N; i++) { if (!this.active[i] || this.kind[i] === KIND.WALKER) { this.bucketKey[i] = -1; continue; } const k = this.link[i] * 8 + Math.min(7, this.lane[i]); this.bucketKey[i] = k; cnt[k]++; }
    const st = this.bucketStart; let acc = 0; for (let k = 0; k < LL; k++) { st[k] = acc; acc += cnt[k]; } st[LL] = acc; cnt.fill(0);
    for (let i = 0; i < N; i++) { const k = this.bucketKey[i]; if (k >= 0) this.order[st[k] + cnt[k]++] = i; }
    for (let k = 0; k < LL; k++) { const a = st[k], b = st[k + 1]; if (b - a > 1) { // insertion sort by s, descending (leader first)
      for (let x = a + 1; x < b; x++) { const it = this.order[x], sv = this.s[it]; let y = x - 1; while (y >= a && this.s[this.order[y]] < sv) { this.order[y + 1] = this.order[y]; y--; } this.order[y + 1] = it; } } }
  }
  // the vehicle at the back of a lane (smallest s), or -1
  tail(Lidx, lane) { const k = Lidx * 8 + Math.min(7, lane), a = this.bucketStart[k], b = this.bucketStart[k + 1]; return b > a ? this.order[b - 1] : -1; }
  // leader/follower of position s in a lane (by binary search over the sorted bucket)
  around(Lidx, lane, s) { const k = Lidx * 8 + Math.min(7, lane); let a = this.bucketStart[k], b = this.bucketStart[k + 1]; let lead = -1, fol = -1;
    for (let x = a; x < b; x++) { const j = this.order[x]; if (this.s[j] >= s) lead = j; else { fol = j; break; } } return [lead, fol]; }

  gapAhead(i) { // bumper gap to whatever is ahead (vehicle in lane, next link's tail, red light, blocked entry) and its speed
    const L = this.net.links[this.link[i]], li = this.lane[i], s = this.s[i], k = L.idx * 8 + Math.min(7, li);
    const a = this.bucketStart[k], b = this.bucketStart[k + 1]; let lead = -1;
    for (let x = a; x < b; x++) { const j = this.order[x]; if (j === i) break; lead = j; }
    let gap = Infinity, vl = 0;
    if (lead >= 0) { gap = this.s[lead] - LEN[this.kind[lead]] - s; vl = this.v[lead]; }
    else {
      const toEnd = L.len - s, nx = this.next[i];
      const lamp = this.net.lamp(L.idx, this.t);
      if (lamp === 'R' || (lamp === 'Y' && toEnd > (this.v[i] * this.v[i]) / (2 * IDM_DEFAULTS.b) + 1)) { gap = toEnd - 1; vl = 0; }
      if (nx >= 0) { const NL = this.net.links[nx], nl = Math.min(li, NL.lanes - 1), t = this.tail(nx, nl);
        if (t >= 0) { const g = toEnd + this.s[t] - LEN[this.kind[t]]; if (g < gap) { gap = g; vl = this.v[t]; } }
        if (NL.capacity <= 0 && toEnd < gap) { gap = toEnd - 1; vl = 0; } }
      else if (!this.sinks.has(L.idx) && toEnd - 1 < gap) { gap = toEnd - 1; vl = 0; }   // a dead end: stop at it
    }
    return [gap, vl];
  }

  peopleAhead(i, L) { // a person within 6 m ahead in this vehicle's lane band: stop for them (zebra yielding, never drive into a person)
    let block = Infinity; const x = this.x[i], z = this.z[i], ux = L.ux, uz = L.uz;
    this.hash.forEachNear(x, z, 9, j => { if (this.kind[j] !== KIND.WALKER) return; const dx = this.x[j] - x, dz = this.z[j] - z, al = dx * ux + dz * uz; if (al < 0 || al > 8) return; if (Math.abs(-dx * uz + dz * ux) < 1.6) block = Math.min(block, al - LEN[this.kind[i]] / 2 - 0.8); });
    return block;
  }

  step() {
    const dt = this.dt, net = this.net, N = this.N, P = this._p;
    this.hash.build(this.x, this.z, N, this.active);
    this.buildBuckets();
    let moving = 0, stopped = 0, vsum = 0, veh = 0, ped = 0;
    // 1) vehicles: IDM car-following against the leader, the next link's tail, red lights and people
    for (let i = 0; i < N; i++) {
      if (!this.active[i] || this.kind[i] === KIND.WALKER) continue; veh++;
      const L = net.links[this.link[i]], [gap0, vl] = this.gapAhead(i), ped = this.peopleAhead(i, L);
      let gap = gap0, dv = this.v[i] - vl; if (ped < gap) { gap = ped; dv = this.v[i]; }
      const v0 = Math.min(this.v0[i], L.vmax * 1.15) * Math.max(0.05, L.capacity);
      const acc = idmAccel(this.v[i], v0, gap, dv);
      let v = this.v[i] + acc * dt; if (v < 0) v = 0;
      let ds = v * dt; if (gap < Infinity && ds > Math.max(0, gap)) { ds = Math.max(0, gap); v = Math.min(v, ds / dt); }  // never into the body ahead
      this.v[i] = v; this.s[i] += ds;
      if (v < 0.3) { stopped++; this.wait[i] += dt; this.kpi.delay += dt; } else { moving++; }
      vsum += v;
    }
    // 2) lane changes (MOBIL), each vehicle considers it about once a second
    for (let i = 0; i < N; i++) {
      if (!this.active[i] || this.kind[i] === KIND.WALKER) continue; const L = net.links[this.link[i]]; if (L.lanes < 2) continue;
      this.lcT[i] -= dt; if (this.lcT[i] > 0) continue; this.lcT[i] = 1;
      const [g, vl] = this.gapAhead(i), aSelf = idmAccel(this.v[i], this.v0[i], g, this.v[i] - vl);
      for (const d of [-1, 1]) { const nl = this.lane[i] + d; if (nl < 0 || nl >= L.lanes) continue;
        const [ld, fo] = this.around(L.idx, nl, this.s[i]);
        const gNew = ld >= 0 ? this.s[ld] - LEN[this.kind[ld]] - this.s[i] : L.len - this.s[i] + 50, vNew = ld >= 0 ? this.v[ld] : this.v[i];
        if (gNew < 2 || (fo >= 0 && this.s[i] - LEN[this.kind[i]] - this.s[fo] < 2)) continue;
        const aNew = idmAccel(this.v[i], this.v0[i], gNew, this.v[i] - vNew);
        const aF = fo >= 0 ? idmAccel(this.v[fo], this.v0[fo], ld >= 0 ? this.s[ld] - LEN[this.kind[ld]] - this.s[fo] : Infinity, 0) : 0;
        const aFNew = fo >= 0 ? idmAccel(this.v[fo], this.v0[fo], this.s[i] - LEN[this.kind[i]] - this.s[fo], this.v[fo] - this.v[i]) : 0;
        if (mobilWantsChange(aSelf, aNew, 0, 0, aF, aFNew)) { this.lane[i] = nl; break; } }
    }
    // 3) link transfers (a sink at the map's edge: the vehicle leaves and a new one comes in elsewhere), positions
    for (let i = 0; i < N; i++) {
      if (!this.active[i] || this.kind[i] === KIND.WALKER) continue; let L = net.links[this.link[i]];
      while (this.s[i] >= L.len) {
        const nx = this.next[i];
        if (nx < 0) { if (this.sinks.has(L.idx)) { this.active[i] = 0; this.kind[i] = 0; this.kpi.exited++; } else { this.s[i] = L.len - 0.01; this.v[i] = 0; } break; }
        this.s[i] -= L.len; this.link[i] = nx; L = net.links[nx]; this.entries[nx]++; this.lane[i] = Math.min(this.lane[i], L.lanes - 1); this.next[i] = this.chooseNext(nx);
      }
      if (!this.active[i]) continue;
      const target = net.laneOffset(L, this.lane[i]); this.lat[i] += (target - this.lat[i]) * Math.min(1, dt * 1.5);
      this.x[i] = L.ax + L.ux * this.s[i] + L.nx * this.lat[i]; this.z[i] = L.az + L.uz * this.s[i] + L.nz * this.lat[i]; this.yaw[i] = Math.atan2(L.ux, L.uz);
      this.state[i] = this.v[i] < 0.3 ? 1 : 0;
    }
    // 4) walkers: flow field toward shelters, kept apart by the spatial hash
    if (this.flow) { const F = this.flow;
      for (let i = 0; i < N; i++) {
        if (!this.active[i] || this.kind[i] !== KIND.WALKER) continue; ped++;
        const c = F.idx(this.x[i], this.z[i]); if (c < 0) { this.active[i] = 0; this.kind[i] = 0; continue; }
        if (F.dist[c] === 0 || F.dist[c] < F.cell) { this.active[i] = 0; this.kind[i] = 0; this.kpi.arrived++; continue; }
        let dx = F.dirX[c], dz = F.dirZ[c]; let sx = 0, sz = 0; const x = this.x[i], z = this.z[i];
        this.hash.forEachNear(x, z, 1.5, j => { if (j === i || this.kind[j] !== KIND.WALKER) return; const ex = x - this.x[j], ez = z - this.z[j], d = Math.hypot(ex, ez); if (d > 0 && d < 0.9) { sx += ex / d * (0.9 - d); sz += ez / d * (0.9 - d); } });
        const sp = this.v0[i] * (F.cost[c] > 1 ? 1 / F.cost[c] : 1);
        dx = dx * sp + sx * 2; dz = dz * sp + sz * 2; this.x[i] += dx * dt; this.z[i] += dz * dt; if (dx || dz) this.yaw[i] = Math.atan2(dx, dz);
        this.v[i] = Math.hypot(dx, dz); this.state[i] = 0;
      } }
    this.t += dt;
    const k = this.kpi; k.veh = veh; k.ped = ped; k.stoppedShare = veh ? stopped / veh : 0; k.meanSpeed = veh ? vsum / veh : 0;
    if (Math.round(this.t / dt) % 10 === 0) this.fill();
  }

  run(seconds) { const n = Math.round(seconds / this.dt); for (let k = 0; k < n; k++) this.step(); return this.kpi; }

  // Packed frame for the renderer: STRIDE floats per slot (inactive slots have kind 0).
  snapshot(out) {
    const N = this.N, buf = out && out.length === N * STRIDE ? out : new Float32Array(N * STRIDE);
    for (let i = 0, o = 0; i < N; i++, o += STRIDE) { buf[o] = this.x[i]; buf[o + 1] = this.z[i]; buf[o + 2] = this.yaw[i]; buf[o + 3] = this.active[i] ? this.kind[i] : 0; buf[o + 4] = this.state[i]; buf[o + 5] = this.v[i]; }
    return buf;
  }

  // Per-link state for Tier 1 (the blackboard): vehicles, mean speed, queue (standing vehicles), density per lane-km.
  linkStats() {
    const S = this.net.links.map(L => ({ idx: L.idx, name: L.name, n: 0, vs: 0, queue: 0, len: L.len, lanes: L.lanes, capacity: L.capacity }));
    for (let i = 0; i < this.N; i++) if (this.active[i] && this.kind[i] !== KIND.WALKER) { const s = S[this.link[i]]; s.n++; s.vs += this.v[i]; if (this.v[i] < 0.3) s.queue++; }
    for (const s of S) { s.meanV = s.n ? s.vs / s.n : null; s.density = s.n / (s.len / 1000) / s.lanes; delete s.vs; }
    return S;
  }
}
