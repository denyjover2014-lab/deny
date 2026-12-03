// Tier 0 — the reflex kernel. One deterministic, allocation-free step function over flat typed arrays
// (Structure-of-Arrays). It runs in the simulation worker for the live view and, unchanged, in
// headless sandboxes for What-If rollouts, so "what the AI tested" is exactly "what you will see".
//
// Vehicles: IDM car-following with a look-ahead along their route (queues, red lights and junctions up to
// ~90 m ahead, across short links), MOBIL lane changes, routes from the Router (shortest live travel time),
// and right of way at junctions without signals (first come, first served, never into a blocked exit).
import { mulberry32 } from '../core/prng.js';
import { idmAccel, mobilWantsChange, IDM_DEFAULTS } from './idm.js';
import { SpatialHash } from './spatialHash.js';

export const KIND = { NONE: 0, CAR: 1, JEEPNEY: 2, MOTO: 3, WALKER: 4, EMS: 5 };
const LEN = [0, 4.5, 7.0, 2.1, 0.5, 5.5];
const V0 = [0, 13.9, 11.1, 15.3, 1.3, 16.7];   // desired speeds, m/s (50, 40, 55 km/h, walking 1.3 m/s, 60)
export const STRIDE = 6;                         // snapshot floats per agent: x, z, yaw, kind, state, speed
const LOOK = 90;                                 // metres of route a driver reads ahead
const BOX = 9;                                   // metres a vehicle needs inside a junction to cross it

export class SimEngine {
  // demand (optional): { origins: [{link, w}], dests: [{link, w}] } with a router: vehicles get routes;
  // without it vehicles enter at the map's edges and pick turns at random (weighted by lanes and capacity).
  constructor(net, { capacity = 4096, seed = 1, dt = 0.1, vehicles = 600, walkers = 0, bounds, flow = null, router = null, demand = null } = {}) {
    this.net = net; this.N = capacity; this.dt = dt; this.t = 0; this.seed = seed; this.rng = mulberry32(seed);
    const N = capacity;
    this.kind = new Uint8Array(N); this.state = new Uint8Array(N);
    this.link = new Int32Array(N).fill(-1); this.next = new Int32Array(N).fill(-1); this.lane = new Uint8Array(N); this.dest = new Int16Array(N).fill(-1);
    this.s = new Float32Array(N); this.v = new Float32Array(N); this.v0 = new Float32Array(N);
    this.lat = new Float32Array(N); this.x = new Float32Array(N); this.z = new Float32Array(N); this.yaw = new Float32Array(N);
    this.wait = new Float32Array(N); this.still = new Float32Array(N); this.lcT = new Float32Array(N); this.active = new Uint8Array(N); this.born = new Float32Array(N);
    this.order = new Int32Array(N); this.bucketStart = null; this.bucketKey = new Int32Array(N);
    // 5 m cells: walker separation looks 1.5 m around, so a query touches at most 4 cells even inside a crowd
    this.flow = flow; this.hash = new SpatialHash({ cell: 5, capacity: N, ...(bounds || {}) });
    this.kpi = { exited: 0, arrived: 0, delay: 0, stoppedShare: 0, meanSpeed: 0, ped: 0, veh: 0, trips: 0, tripTime: 0, handovers: 0, reroutes: 0 };
    this.targetVehicles = vehicles; this.targetWalkers = walkers; this.router = router; this.demand = demand;
    this.sources = []; this.sinks = new Set();
    for (const L of net.links) { const a = net.nodes.get(L.from), b = net.nodes.get(L.to);
      if (a.inn.length + a.out.length <= 2 && a.inn.every(i => net.links[i].twin === L.idx || net.links[i].to === a.id)) this.sources.push(L.idx);
      if (b.inn.length + b.out.length <= 2) this.sinks.add(L.idx); }
    if (!this.sources.length) this.sources = net.links.map(l => l.idx);
    this.walkerSpawns = []; this.entries = new Uint32Array(net.links.length); this.linkDelay = new Float32Array(net.links.length);   // vehicles that entered each link (for KPIs and tests)
    // junction state: who holds each unsignalised junction, since when, until when
    this.nodeIx = new Map(); [...net.nodes.keys()].forEach((id, k) => this.nodeIx.set(id, k));
    const nN = net.nodes.size; this.jHold = new Int32Array(nN).fill(-1); this.jSince = new Float32Array(nN); this.jUntil = new Float32Array(nN).fill(-1); this.jWant = new Float32Array(nN).fill(-9); this.jWaitL = new Int32Array(nN).fill(-1);
    this.junction = new Uint8Array(nN); for (const n of net.nodes.values()) this.junction[this.nodeIx.get(n.id)] = !n.signal && n.inn.length >= 2 && net.nodeKind(n) === 'junction' ? 1 : 0;
    this.linkTo = Int32Array.from(net.links, L => this.nodeIx.get(L.to));
    this.rank = Uint8Array.from(net.links, L => (L.major ? 4 : 0) + Math.min(3, L.lanes));   // main road over side street at free junctions
    this._p = { x: 0, z: 0, yaw: 0 }; this._g = [0, 0];
    this.fill();
  }

  // ---- spawning: keep the target numbers of vehicles and walkers in the network
  fill() {
    let veh = 0, ped = 0; for (let i = 0; i < this.N; i++) if (this.active[i]) { if (this.kind[i] === KIND.WALKER) ped++; else veh++; }
    this.buildBuckets();
    // vehicles enter only where a lane start is free; a few blocked entries end this round, they do not stop walkers spawning
    let misses = Math.max(8, (this.demand ? this.demand.origins.length : this.sources.length) * 2); const used = new Set();
    for (let i = 0; i < this.N && veh < this.targetVehicles && misses > 0; i++) { if (this.active[i]) continue; if (this.spawnVehicle(i, 0, used)) veh++; else misses--; }
    if (this.walkerSpawns.length) for (let i = 0; i < this.N && ped < this.targetWalkers; i++) { if (this.active[i]) continue; this.spawnWalker(i); ped++; }
  }
  pickKind() { const r = this.rng(); return r < 0.55 ? KIND.CAR : r < 0.8 ? KIND.JEEPNEY : KIND.MOTO; }
  pickW(list) { let tot = 0; for (const o of list) tot += o.w; let u = this.rng() * tot; for (const o of list) { u -= o.w; if (u <= 0) return o; } return list[list.length - 1]; }
  spawnVehicle(i, kindOverride, used = new Set()) {
    const r = this.rng; let Lidx, dest = -1;
    if (this.demand && this.router) { const o = this.pickW(this.demand.origins); Lidx = o.link;
      for (let tries = 0; tries < 4 && dest < 0; tries++) { const d = this.pickW(this.demand.dests); if (d.link !== Lidx && this.router.timeTo(d.k, Lidx) < Infinity) dest = d.k; }
      if (dest < 0) return false; }
    else Lidx = this.sources[Math.floor(r() * this.sources.length)];
    const L = this.net.links[Lidx]; if (L.capacity <= 0) return false;
    const lane = Math.floor(r() * L.lanes), kind = kindOverride || this.pickKind(), key = Lidx * 8 + lane;
    if (used.has(key)) return false;
    const t = this.tail(Lidx, lane); if (t >= 0 && this.s[t] < LEN[kind] + LEN[this.kind[t]] + 4) return false;   // only where the lane start is free
    used.add(key);
    this.active[i] = 1; this.kind[i] = kind; this.link[i] = Lidx; this.lane[i] = lane; this.s[i] = 0; this.v[i] = Math.min(5, L.vmax); this.dest[i] = dest;
    this.v0[i] = V0[kind] * (0.85 + 0.3 * r()); this.lat[i] = this.net.laneOffset(L, lane); this.wait[i] = 0; this.still[i] = 0; this.lcT[i] = r(); this.born[i] = this.t;
    this.next[i] = this.chooseNext(Lidx, i); this.state[i] = 0; this.place(i); return true;
  }
  spawnWalker(i) {
    const r = this.rng, p = this.walkerSpawns[Math.floor(r() * this.walkerSpawns.length)];
    this.active[i] = 1; this.kind[i] = KIND.WALKER; this.link[i] = -1; this.x[i] = p[0] + (r() - 0.5) * 20; this.z[i] = p[1] + (r() - 0.5) * 20;
    this.v[i] = 0; this.v0[i] = V0[KIND.WALKER] * (0.8 + 0.4 * r()); this.state[i] = 0; this.wait[i] = 0;
  }

  // ---- route choice at the end of a link: the router's best exit, else lanes and the AI's avoid-weights decide
  chooseNext(Lidx, i = -1) {
    if (i >= 0 && this.dest[i] >= 0 && this.router) {
      if (this.router.dest[this.dest[i]] === Lidx) return -1;            // arrived: this link is the destination
      const h = this.router.nextHop(this.dest[i], Lidx); if (h >= 0) return h;
    }
    if (this.sinks.has(Lidx)) return -1;   // at the edge of the map: leave
    const ex = this.net.exits(Lidx); if (!ex.length) return -1; if (ex.length === 1) return ex[0];
    let tot = 0; const w = ex.map(o => { const L = this.net.links[o]; const v = L.lanes * L.capacity * Math.exp(-3 * L.avoid); tot += v; return v; });
    let u = this.rng() * tot; for (let k = 0; k < ex.length; k++) { u -= w[k]; if (u <= 0) return ex[k]; } return ex[ex.length - 1];
  }
  // the link after `l` on vehicle i's way (used only to look ahead; does not draw random numbers)
  peekNext(i, l) {
    if (this.dest[i] >= 0 && this.router) { if (this.router.dest[this.dest[i]] === l) return -1; return this.router.nextHop(this.dest[i], l); }
    const ex = this.net.exits(l); return ex.length === 1 ? ex[0] : -2;   // -2: unknown (a random turn not yet drawn)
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
  tail(Lidx, lane) { if (!this.bucketStart) return -1; const k = Lidx * 8 + Math.min(7, lane), a = this.bucketStart[k], b = this.bucketStart[k + 1]; return b > a ? this.order[b - 1] : -1; }
  // leader/follower of position s in a lane
  around(Lidx, lane, s) { const k = Lidx * 8 + Math.min(7, lane); let a = this.bucketStart[k], b = this.bucketStart[k + 1]; let lead = -1, fol = -1;
    for (let x = a; x < b; x++) { const j = this.order[x]; if (this.s[j] >= s) lead = j; else { fol = j; break; } } return [lead, fol]; }
  // room left at the start of a lane (metres to the tail's rear), Infinity if empty
  room(Lidx, lane) { const t = this.tail(Lidx, lane); return t < 0 ? Infinity : this.s[t] - LEN[this.kind[t]]; }

  // Right of way at a junction without signals, first come first served: the vehicle holding the junction
  // crosses; when it is free, the approach that has waited longest goes next; one approach may keep
  // following for up to 8 s while another waits. Nobody enters if their exit has no room (don't block the box).
  // `claim` false only checks (used for lane-change thinking).
  mayEnter(i, L, nx, claim = true) {
    const j = this.linkTo[L.idx]; if (!this.junction[j]) return true;
    if (nx >= 0) { const NL = this.net.links[nx]; if (this.room(nx, Math.min(this.lane[i], NL.lanes - 1)) < LEN[this.kind[i]] + 1) return false; }
    const t = this.t, holder = this.jHold[j], held = this.jUntil[j] >= t, waiter = t - this.jWant[j] < 0.5 ? this.jWaitL[j] : -1;
    let ok;
    if (held) ok = holder === L.idx && !(t - this.jSince[j] > 8 && waiter >= 0 && waiter !== L.idx);
    // free junction: first come, first served, except that the main road keeps going past a side-street waiter for up to 8 s at a time
    else ok = waiter < 0 || waiter === L.idx || (this.rank[L.idx] > this.rank[waiter] && (holder !== L.idx || t - this.jSince[j] <= 8));
    if (!claim) return ok;
    if (!ok) { if (waiter < 0) { this.jWaitL[j] = L.idx; } this.jWant[j] = t; return false; }   // first to be refused is first in line
    if (this.jWaitL[j] === L.idx) this.jWaitL[j] = -1;
    if (!held || holder !== L.idx) { if (holder >= 0 && holder !== L.idx) this.kpi.handovers++; this.jHold[j] = L.idx; this.jSince[j] = t; }
    this.jUntil[j] = t + Math.min(4, (BOX + LEN[this.kind[i]]) / Math.max(2.5, this.v[i])); return true;
  }

  // bumper gap to whatever is ahead along the route, and its speed: the leader in lane, red/amber lights,
  // junctions the vehicle may not enter yet, closed links, dead ends, and queues on the next links
  gapAhead(i, claim = true) {
    const out = this._g, li0 = this.lane[i], s = this.s[i], v = this.v[i];
    let L = this.net.links[this.link[i]], k = L.idx * 8 + Math.min(7, li0);
    const a = this.bucketStart[k], b = this.bucketStart[k + 1]; let lead = -1;
    for (let x = a; x < b; x++) { const j = this.order[x]; if (j === i) break; lead = j; }
    if (lead >= 0) { out[0] = this.s[lead] - LEN[this.kind[lead]] - s; out[1] = this.v[lead]; return out; }
    let dist = L.len - s, nx = this.next[i], lane = li0, first = true;
    for (;;) {
      const lamp = this.net.lamp(L.idx, this.t), stopD = (v * v) / (2 * IDM_DEFAULTS.b) + 1;
      if (lamp === 'R' || (lamp === 'Y' && dist > stopD)) { out[0] = dist - 1; out[1] = 0; return out; }
      if (nx === -1) { if (this.sinks.has(L.idx) || (this.dest[i] >= 0 && this.router && this.router.dest[this.dest[i]] === L.idx)) { out[0] = Infinity; out[1] = 0; } else { out[0] = dist - 1; out[1] = 0; } return out; }
      if (nx === -2) { out[0] = Infinity; out[1] = 0; return out; }        // a turn not chosen yet: nothing more to read
      const NL = this.net.links[nx];
      if (NL.capacity <= 0) { out[0] = dist - 1; out[1] = 0; return out; }
      if (first && dist < Math.max(6, stopD + 3) && !this.mayEnter(i, L, nx, claim)) { out[0] = dist - 1; out[1] = 0; return out; }
      lane = Math.min(lane, NL.lanes - 1);
      const t = this.tail(nx, lane);
      if (t >= 0) { out[0] = dist + this.s[t] - LEN[this.kind[t]]; out[1] = this.v[t]; return out; }
      dist += NL.len; if (dist > LOOK) { out[0] = Infinity; out[1] = 0; return out; }
      L = NL; nx = this.peekNext(i, L.idx); first = false;
    }
  }

  peopleAhead(i, L) { // a person within 6 m ahead in this vehicle's lane band: stop for them (zebra yielding, never drive into a person)
    let block = Infinity; const x = this.x[i], z = this.z[i], yw = this.yaw[i], ux = Math.sin(yw), uz = Math.cos(yw), me = LEN[this.kind[i]];
    this.hash.forEachNear(x, z, 9, j => { if (this.kind[j] !== KIND.WALKER) return; const dx = this.x[j] - x, dz = this.z[j] - z, al = dx * ux + dz * uz; if (al < 0 || al > 8) return; if (Math.abs(-dx * uz + dz * ux) < 1.6) block = Math.min(block, al - me / 2 - 0.8); });
    return block;
  }

  place(i) { const L = this.net.links[this.link[i]], p = this.net.place(L, Math.min(this.s[i], L.len), this.lat[i], this._p); this.x[i] = p.x; this.z[i] = p.z; this.yaw[i] = p.yaw; }

  step() {
    const dt = this.dt, net = this.net, N = this.N;
    this.hash.build(this.x, this.z, N, this.active);
    this.buildBuckets();
    let stopped = 0, vsum = 0, veh = 0, ped = 0; const g = this._g;
    // 1) vehicles: IDM car-following against whatever is ahead on the route, and people
    for (let i = 0; i < N; i++) {
      if (!this.active[i] || this.kind[i] === KIND.WALKER) continue; veh++;
      const L = net.links[this.link[i]]; this.gapAhead(i); const ped = this.flow ? this.peopleAhead(i, L) : Infinity;
      let gap = g[0], dv = this.v[i] - g[1]; if (ped < gap) { gap = ped; dv = this.v[i]; }
      const v0 = Math.min(this.v0[i], L.vmax * 1.15) * Math.max(0.05, L.capacity);
      const acc = idmAccel(this.v[i], v0, gap, dv);
      let v = this.v[i] + acc * dt; if (v < 0) v = 0;
      let ds = v * dt; if (gap < Infinity && ds > Math.max(0, gap)) { ds = Math.max(0, gap); v = Math.min(v, ds / dt); }  // never into the body ahead
      this.v[i] = v; this.s[i] += ds;
      if (v < 0.3) { stopped++; this.wait[i] += dt; this.still[i] += dt; this.kpi.delay += dt; this.linkDelay[L.idx] += dt; } else this.still[i] = 0;
      vsum += v;
    }
    // 2) lane changes (MOBIL), each vehicle considers it about once a second
    for (let i = 0; i < N; i++) {
      if (!this.active[i] || this.kind[i] === KIND.WALKER) continue; const L = net.links[this.link[i]]; if (L.lanes < 2) continue;
      this.lcT[i] -= dt; if (this.lcT[i] > 0) continue; this.lcT[i] = 1;
      this.gapAhead(i, false); const aSelf = idmAccel(this.v[i], this.v0[i], g[0], this.v[i] - g[1]);
      for (const d of [-1, 1]) { const nl = this.lane[i] + d; if (nl < 0 || nl >= L.lanes) continue;
        const [ld, fo] = this.around(L.idx, nl, this.s[i]);
        const gNew = ld >= 0 ? this.s[ld] - LEN[this.kind[ld]] - this.s[i] : L.len - this.s[i] + 50, vNew = ld >= 0 ? this.v[ld] : this.v[i];
        if (gNew < 2 || (fo >= 0 && this.s[i] - LEN[this.kind[i]] - this.s[fo] < 2)) continue;
        const aNew = idmAccel(this.v[i], this.v0[i], gNew, this.v[i] - vNew);
        const aF = fo >= 0 ? idmAccel(this.v[fo], this.v0[fo], ld >= 0 ? this.s[ld] - LEN[this.kind[ld]] - this.s[fo] : Infinity, 0) : 0;
        const aFNew = fo >= 0 ? idmAccel(this.v[fo], this.v0[fo], this.s[i] - LEN[this.kind[i]] - this.s[fo], this.v[fo] - this.v[i]) : 0;
        if (mobilWantsChange(aSelf, aNew, 0, 0, aF, aFNew)) { this.lane[i] = nl; break; } }
    }
    // 3) link transfers: on to the next link, out at the destination or the map's edge
    for (let i = 0; i < N; i++) {
      if (!this.active[i] || this.kind[i] === KIND.WALKER) continue; let L = net.links[this.link[i]];
      while (this.s[i] >= L.len) {
        const nx = this.next[i];
        if (nx < 0) {
          const atDest = this.dest[i] >= 0 && this.router && this.router.dest[this.dest[i]] === L.idx;
          if (atDest || this.sinks.has(L.idx)) { this.active[i] = 0; this.kind[i] = 0; this.kpi.exited++; if (atDest) { this.kpi.trips++; this.kpi.tripTime += this.t - this.born[i]; } }
          else { this.s[i] = L.len - 0.01; this.v[i] = 0; }
          break;
        }
        if (net.links[nx].capacity <= 0) { this.s[i] = L.len - 0.01; this.v[i] = 0; if (this.dest[i] >= 0) { this.next[i] = this.chooseNext(L.idx, i); this.kpi.reroutes++; } break; }
        this.s[i] -= L.len; this.link[i] = nx; L = net.links[nx]; this.entries[nx]++; this.lane[i] = Math.min(this.lane[i], L.lanes - 1); this.next[i] = this.chooseNext(nx, i);
      }
      if (!this.active[i]) continue;
      const target = net.laneOffset(L, this.lane[i]); this.lat[i] += (target - this.lat[i]) * Math.min(1, dt * 1.5);
      this.place(i); this.state[i] = this.v[i] < 0.3 ? 1 : 0;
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

  // ---- save / restore the full dynamic state (for What-If rollouts that start from the live street)
  static STATE = ['kind', 'state', 'link', 'next', 'lane', 'dest', 's', 'v', 'v0', 'lat', 'x', 'z', 'yaw', 'wait', 'still', 'lcT', 'active', 'born', 'jHold', 'jSince', 'jUntil', 'jWant', 'jWaitL'];
  exportState() { const o = { t: this.t, rng: this.rng.state, kpi: { ...this.kpi }, targetVehicles: this.targetVehicles, targetWalkers: this.targetWalkers }; for (const k of SimEngine.STATE) o[k] = this[k].slice(); return o; }
  importState(o) { if (o.kind.length !== this.N) throw new Error('importState: capacity differs'); for (const k of SimEngine.STATE) this[k].set(o[k]);
    this.t = o.t; this.rng.state = o.rng; this.kpi = { ...o.kpi }; this.targetVehicles = o.targetVehicles; this.targetWalkers = o.targetWalkers; return this; }
  // after the network changes shape (a signal added or removed), re-read which junctions need right-of-way rules
  refreshJunctions() { for (const n of this.net.nodes.values()) this.junction[this.nodeIx.get(n.id)] = !n.signal && n.inn.length >= 2 && this.net.nodeKind(n) === 'junction' ? 1 : 0; }

  run(seconds) { const n = Math.round(seconds / this.dt); for (let k = 0; k < n; k++) this.step(); return this.kpi; }

  // Packed frame for the renderer: STRIDE floats per slot (inactive slots have kind 0).
  snapshot(out) {
    const N = this.N, buf = out && out.length === N * STRIDE ? out : new Float32Array(N * STRIDE);
    for (let i = 0, o = 0; i < N; i++, o += STRIDE) { buf[o] = this.x[i]; buf[o + 1] = this.z[i]; buf[o + 2] = this.yaw[i]; buf[o + 3] = this.active[i] ? this.kind[i] : 0; buf[o + 4] = this.state[i]; buf[o + 5] = this.v[i]; }
    return buf;
  }

  // Per-link state for Tier 1 (the blackboard), only for links with vehicles on them:
  // vehicles, mean speed, queue (standing vehicles), density per lane-km.
  linkStats() {
    const S = new Map();
    for (let i = 0; i < this.N; i++) if (this.active[i] && this.kind[i] !== KIND.WALKER) { const l = this.link[i]; let s = S.get(l);
      if (!s) { const L = this.net.links[l]; s = { idx: l, name: L.name, n: 0, vs: 0, queue: 0, len: L.len, lanes: L.lanes, capacity: L.capacity }; S.set(l, s); }
      s.n++; s.vs += this.v[i]; if (this.v[i] < 0.3) s.queue++; if (this.still[i] > 45) s.stuck = (s.stuck || 0) + 1; }
    const out = [...S.values()]; for (const s of out) { s.meanV = s.vs / s.n; s.density = s.n / (s.len / 1000) / s.lanes; delete s.vs; }
    return out;
  }
}
