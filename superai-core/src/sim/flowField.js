// Flow fields for crowds and evacuation: one Dijkstra from all goal cells (shelters) over a grid,
// then every agent just reads the direction of its cell: O(1) per agent per step, whether there are
// 10 or 10,000 evacuees. Blocked cells (water, buildings, flooded streets) are impassable; slow cells
// (debris, shallow water) cost more.
export class FlowField {
  constructor({ minX, minZ, maxX, maxZ, cell = 10 }) {
    this.minX = minX; this.minZ = minZ; this.cell = cell;
    this.cols = Math.ceil((maxX - minX) / cell); this.rows = Math.ceil((maxZ - minZ) / cell);
    const n = this.cols * this.rows;
    this.cost = new Float32Array(n).fill(1);   // Infinity = blocked
    this.dist = new Float64Array(n).fill(Infinity);   // (Float64: a Float32 store rounds below the heap key and the cell is wrongly skipped as stale)
    this.dirX = new Float32Array(n); this.dirZ = new Float32Array(n);
  }
  idx(x, z) {
    const c = Math.floor((x - this.minX) / this.cell), r = Math.floor((z - this.minZ) / this.cell);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return -1;
    return r * this.cols + c;
  }
  centre(i) { return [this.minX + ((i % this.cols) + 0.5) * this.cell, this.minZ + (Math.floor(i / this.cols) + 0.5) * this.cell]; }
  block(x, z, r) { this._paint(x, z, r, Infinity); }
  // block every cell whose centre lies inside a polygon (flat [x, z, ...]): a building footprint, a pond
  blockPoly(f) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity; for (let i = 0; i < f.length; i += 2) { x0 = Math.min(x0, f[i]); x1 = Math.max(x1, f[i]); z0 = Math.min(z0, f[i + 1]); z1 = Math.max(z1, f[i + 1]); }
    const c = this.cell, c0 = Math.max(0, Math.floor((x0 - this.minX) / c)), c1 = Math.min(this.cols - 1, Math.floor((x1 - this.minX) / c)), r0 = Math.max(0, Math.floor((z0 - this.minZ) / c)), r1 = Math.min(this.rows - 1, Math.floor((z1 - this.minZ) / c));
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const x = this.minX + (col + 0.5) * c, z = this.minZ + (row + 0.5) * c; let inside = false;
      for (let i = 0, j = f.length - 2; i < f.length; j = i, i += 2) if ((f[i + 1] > z) !== (f[j + 1] > z) && x < (f[j] - f[i]) * (z - f[i + 1]) / (f[j + 1] - f[i + 1]) + f[i]) inside = !inside;
      if (inside) this.cost[row * this.cols + col] = Infinity;
    }
  }
  slow(x, z, r, k) { this._paint(x, z, r, k); }
  _paint(x, z, r, v) { // every cell the circle overlaps (thin walls and narrow flooded strips included)
    const c = this.cell, c0 = Math.floor((x - r - this.minX) / c), c1 = Math.floor((x + r - this.minX) / c), r0 = Math.floor((z - r - this.minZ) / c), r1 = Math.floor((z + r - this.minZ) / c);
    for (let row = Math.max(0, r0); row <= Math.min(this.rows - 1, r1); row++) for (let col = Math.max(0, c0); col <= Math.min(this.cols - 1, c1); col++) {
      const cx = this.minX + (col + 0.5) * c, cz = this.minZ + (row + 0.5) * c, dx = Math.max(Math.abs(x - cx) - c / 2, 0), dz = Math.max(Math.abs(z - cz) - c / 2, 0);
      if (Math.hypot(dx, dz) <= r) this.cost[row * this.cols + col] = v;
    }
  }
  // Dijkstra with a binary heap from every goal; then each cell points to its cheapest neighbour.
  compute(goals) {
    const n = this.cols * this.rows, d = this.dist; d.fill(Infinity);
    const heap = new MinHeap();
    for (const [x, z] of goals) { const i = this.idx(x, z); if (i >= 0 && this.cost[i] < Infinity) { d[i] = 0; heap.push(0, i); } }
    const C = this.cols, nb = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    while (heap.size) {
      const [du, u] = heap.pop(); if (du > d[u]) continue;
      const ux = u % C, uz = (u / C) | 0;
      for (const [dx, dz, w] of nb) {
        const vx = ux + dx, vz = uz + dz; if (vx < 0 || vz < 0 || vx >= C || vz >= this.rows) continue;
        const v = vz * C + vx, cv = this.cost[v]; if (!(cv < Infinity)) continue;
        if (dx && dz && (!(this.cost[uz * C + vx] < Infinity) || !(this.cost[vz * C + ux] < Infinity))) continue; // no corner cutting
        const nd = du + w * cv; if (nd < d[v]) { d[v] = nd; heap.push(nd, v); }
      }
    }
    for (let i = 0; i < n; i++) {
      this.dirX[i] = 0; this.dirZ[i] = 0; if (!(d[i] < Infinity) || d[i] === 0) continue;
      const ux = i % C, uz = (i / C) | 0; let best = d[i], bx = 0, bz = 0;
      for (const [dx, dz] of nb) { const vx = ux + dx, vz = uz + dz; if (vx < 0 || vz < 0 || vx >= C || vz >= this.rows) continue; const v = vz * C + vx; if (d[v] < best) { best = d[v]; bx = dx; bz = dz; } }
      const l = Math.hypot(bx, bz) || 1; this.dirX[i] = bx / l; this.dirZ[i] = bz / l;
    }
    return this;
  }
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) { const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val); while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; } k[i] = key; v[i] = val; }
  pop() {
    const k = this.k, v = this.v, top = [k[0], v[0]], lk = k.pop(), lv = v.pop();
    if (k.length) { let i = 0; const n = k.length; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; } k[i] = lk; v[i] = lv; }
    return top;
  }
}
