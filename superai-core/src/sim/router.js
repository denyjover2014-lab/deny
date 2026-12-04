// Route planning: one shortest-time tree per destination, over directed links (so one-way streets,
// turn rules and closures are respected). A vehicle at the end of a link takes the exit with the
// least remaining time to its destination. Travel times are live: each refresh re-runs one tree with
// the speeds the simulation measured, so traffic reroutes around queues, floods and closed bridges.
export class Router {
  constructor(net, destLinks) {
    this.net = net; this.dest = destLinks.slice(); const nL = net.links.length, K = this.dest.length;
    this.cost = new Float32Array(nL); this.speed = new Float32Array(nL); this.dist = new Float32Array(K * nL); this.next = 0; this.refreshed = 0;
    this.pred = net.links.map(L => net.nodes.get(L.from).inn);   // links that can lead into L
    this.setFreeFlow(); for (let k = 0; k < K; k++) this.tree(k);
  }
  // seconds to drive a link at its speed limit, plus a little for junctions and signals
  linkCost(L, speed) {
    if (L.capacity <= 0) return Infinity;
    const n = this.net.nodes.get(L.to), extra = n.signal ? 15 : n.inn.length > 2 ? 3 : 0;
    return (L.len / Math.max(0.5, speed * Math.max(0.05, L.capacity)) + extra) * (1 + 2 * (L.avoid || 0));   // avoid: the AI steering traffic away
  }
  setFreeFlow() { for (const L of this.net.links) { this.speed[L.idx] = L.vmax; this.cost[L.idx] = this.linkCost(L, L.vmax); } }
  // costs again from the last known speeds and the links' CURRENT capacity (a closure, a flooded street, a fix)
  recost() { for (const L of this.net.links) this.cost[L.idx] = this.linkCost(L, this.speed[L.idx] || L.vmax); }
  // stats: [{idx, meanV, n}] from the engine; links nobody is on keep their free-flow speed
  setMeasured(stats) {
    for (const L of this.net.links) { this.speed[L.idx] = L.vmax; this.cost[L.idx] = this.linkCost(L, L.vmax); }
    for (const s of stats) if (s.n > 0 && s.meanV !== null) { const L = this.net.links[s.idx], v = Math.min(L.vmax, Math.max(0.5, s.meanV)); this.speed[s.idx] = v; this.cost[s.idx] = this.linkCost(L, v); }
  }
  // reverse Dijkstra from destination k: dist = time from the START of a link to the end of the destination link
  tree(k) {
    const nL = this.net.links.length, D = this.dist.subarray(k * nL, (k + 1) * nL), t = this.dest[k], H = new Heap(nL);
    D.fill(Infinity); if (!(this.cost[t] < Infinity)) return; D[t] = this.cost[t]; H.push(t, D[t]);
    while (H.size) {
      const [l, d] = H.pop(); if (d > D[l]) continue; const L = this.net.links[l];
      for (const p of this.pred[l]) {
        const P = this.net.links[p]; if (P.twin === l && this.net.nodes.get(P.to).out.length > 1) continue;   // no U-turns except at a dead end
        const c = this.cost[p]; if (!(c < Infinity)) continue; const nd = d + c; if (nd < D[p]) { D[p] = nd; H.push(p, D[p]); }   // push the stored (float32) value, or the stale-entry check skips it
      }
    }
    this.refreshed++;
  }
  refreshOne() { const k = this.next; this.next = (this.next + 1) % this.dest.length; this.tree(k); return k; }
  refreshAll() { this.recost(); for (let k = 0; k < this.dest.length; k++) this.tree(k); }
  timeTo(k, l) { return this.dist[k * this.net.links.length + l]; }
  // best exit from the end of link l towards destination k, or -1 if none reaches it
  nextHop(k, l) {
    const nL = this.net.links.length, o = k * nL; let best = -1, bd = Infinity;
    for (const e of this.net.exits(l)) { const d = this.dist[o + e]; if (d < bd) { bd = d; best = e; } }
    return best;
  }
  // the whole route as a list of links (for display and tests)
  path(k, from, max = 5000) { const out = [from]; let l = from; while (l !== this.dest[k] && out.length < max) { l = this.nextHop(k, l); if (l < 0) return null; out.push(l); } return out; }
}

class Heap { // binary min-heap of (id, key)
  constructor(n) { this.id = new Int32Array(Math.max(16, n)); this.key = new Float64Array(Math.max(16, n)); this.size = 0; }
  push(i, k) { if (this.size === this.id.length) { const a = new Int32Array(this.size * 2), b = new Float64Array(this.size * 2); a.set(this.id); b.set(this.key); this.id = a; this.key = b; }
    let c = this.size++; while (c > 0) { const p = (c - 1) >> 1; if (this.key[p] <= k) break; this.id[c] = this.id[p]; this.key[c] = this.key[p]; c = p; } this.id[c] = i; this.key[c] = k; }
  pop() { const r = [this.id[0], this.key[0]], n = --this.size; if (n > 0) { const i = this.id[n], k = this.key[n]; let c = 0;
      for (;;) { let m = 2 * c + 1; if (m >= n) break; if (m + 1 < n && this.key[m + 1] < this.key[m]) m++; if (this.key[m] >= k) break; this.id[c] = this.id[m]; this.key[c] = this.key[m]; c = m; }
      this.id[c] = i; this.key[c] = k; } return r; }
}
