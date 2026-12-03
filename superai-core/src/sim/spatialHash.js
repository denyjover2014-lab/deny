// Uniform 2D spatial hash built in O(N) by counting sort, for neighbour queries in O(1) per agent.
// No per-frame allocation: the arrays are sized once for the capacity and reused.
//   build(xs, zs, n)       bins agents 0..n-1 by cell
//   forEachNear(x, z, r, f) calls f(i) for every agent whose cell overlaps the query square
export class SpatialHash {
  constructor({ cell = 25, minX = -5000, minZ = -5000, maxX = 5000, maxZ = 5000, capacity = 16384 } = {}) {
    this.cell = cell;
    this.minX = minX;
    this.minZ = minZ;
    this.cols = Math.max(1, Math.ceil((maxX - minX) / cell));
    this.rows = Math.max(1, Math.ceil((maxZ - minZ) / cell));
    // a city-sized grid of small cells would need millions of buckets: above 2^18 cells, cells share
    // 2^16 hashed buckets and queries check each item's own cell, so memory stays small and results exact
    this.hashed = this.cols * this.rows > 262144; this.mask = 65535;
    const cells = this.hashed ? 65536 : this.cols * this.rows;
    this.start = new Int32Array(cells + 1);
    this.count = new Int32Array(cells);
    this.items = new Int32Array(capacity);
    this.cellOf = new Int32Array(capacity); this.realCell = new Int32Array(capacity);
    this.n = 0;
  }

  cellIndex(x, z) {
    let c = Math.floor((x - this.minX) / this.cell);
    let r = Math.floor((z - this.minZ) / this.cell);
    if (c < 0) c = 0; else if (c >= this.cols) c = this.cols - 1;
    if (r < 0) r = 0; else if (r >= this.rows) r = this.rows - 1;
    return r * this.cols + c;
  }
  bucket(cellIx) { return this.hashed ? (Math.imul(cellIx, 0x9E3779B1) >>> 16) & this.mask : cellIx; }
  key(x, z) { return this.bucket(this.cellIndex(x, z)); }

  build(xs, zs, n, active) {
    if (n > this.items.length) { this.items = new Int32Array(n * 2); this.cellOf = new Int32Array(n * 2); this.realCell = new Int32Array(n * 2); }
    this.n = n;
    const count = this.count; count.fill(0);
    for (let i = 0; i < n; i++) {
      if (active && !active[i]) { this.cellOf[i] = -1; continue; }
      const ci = this.cellIndex(xs[i], zs[i]), k = this.bucket(ci); this.realCell[i] = ci; this.cellOf[i] = k; count[k]++;
    }
    const start = this.start; let acc = 0;
    for (let k = 0; k < count.length; k++) { start[k] = acc; acc += count[k]; }
    start[count.length] = acc;
    count.fill(0);
    for (let i = 0; i < n; i++) {
      const k = this.cellOf[i]; if (k < 0) continue;
      this.items[start[k] + count[k]++] = i;
    }
  }

  forEachNear(x, z, r, f) {
    const c0 = Math.max(0, Math.floor((x - r - this.minX) / this.cell)), c1 = Math.min(this.cols - 1, Math.floor((x + r - this.minX) / this.cell));
    const r0 = Math.max(0, Math.floor((z - r - this.minZ) / this.cell)), r1 = Math.min(this.rows - 1, Math.floor((z + r - this.minZ) / this.cell));
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const ci = row * this.cols + col, k = this.bucket(ci), s = this.start[k], e = this.start[k + 1];
      if (this.hashed) { for (let j = s; j < e; j++) { const it = this.items[j]; if (this.realCell[it] === ci) f(it); } }
      else for (let j = s; j < e; j++) f(this.items[j]);
    }
  }
}
