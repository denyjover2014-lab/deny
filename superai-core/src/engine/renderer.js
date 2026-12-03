// LAYER 1 — the thin main-thread renderer. It never simulates and never builds geometry: the city's
// layers arrive from the simulation worker as ready-made Float32Arrays (one merged mesh per layer, one draw
// call each), and each frame it copies the worker's packed agent array into instance matrices.
//   buildings: flat-shaded OSM footprints; roads: one ribbon mesh recoloured per street when floods or a
//   quake change its capacity; flood: the app's hazard-class grid as a water texture at the current level.
import { Scene, PerspectiveCamera, WebGLRenderer, Color, HemisphereLight, DirectionalLight, MeshLambertMaterial, MeshBasicMaterial,
  Mesh, BoxGeometry, CylinderGeometry, SphereGeometry, InstancedMesh, Matrix4, Quaternion, Vector3, Euler, BufferGeometry, Float32BufferAttribute,
  LineBasicMaterial, Line, QuadraticBezierCurve3, DynamicDrawUsage, RingGeometry, DoubleSide, PlaneGeometry, DataTexture, RGBAFormat, LinearFilter, Fog } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { classDepth } from '../ai/cityMesh.js';

const KINDS = [ // kind id -> geometry size [w, h, l] and colour
  null, { w: 1.8, h: 1.4, l: 4.5, c: 0xd9dee5 }, { w: 2.1, h: 2.3, l: 7.0, c: 0xf2b134 }, { w: 0.8, h: 1.4, l: 2.1, c: 0x3b4b5c },
  { w: 0.5, h: 1.7, l: 0.5, c: 0x2b8a3e, person: true }, { w: 2.0, h: 2.3, l: 5.5, c: 0xe03131 }];
const STRIDE = 6, ROAD = new Color(0x5f6874);
// road colour by share of normal capacity: closed (quake or deep water), closed to light vehicles, one lane each way, slower
const capColour = c => (c >= 1 ? ROAD : c <= 0 ? new Color(0xe03131) : c <= 0.15 ? new Color(0x1c7ed6) : c <= 0.5 ? new Color(0xf08c00) : new Color(0x74c0fc));

export class CityRenderer {
  constructor(canvas) {
    this.r = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.scene = new Scene(); this.scene.background = new Color(0xdfe7ee); this.scene.fog = new Fog(0xdfe7ee, 6000, 22000);
    this.cam = new PerspectiveCamera(45, 1, 2, 30000); this.cam.position.set(-1150, 620, -60);
    this.ctl = new OrbitControls(this.cam, canvas); this.ctl.target.set(-1505, 0, -512); this.ctl.maxPolarAngle = 1.45; this.ctl.maxDistance = 16000; this.ctl.update();
    this.scene.add(new HemisphereLight(0xffffff, 0x8a9aa8, 1.5)); const sun = new DirectionalLight(0xffffff, 1.4); sun.position.set(-3000, 6000, 2500); this.scene.add(sun);
    this.inst = []; this.arcs = []; this._m = new Matrix4(); this._q = new Quaternion(); this._e = new Euler(); this._p = new Vector3(); this._s = new Vector3(1, 1, 1); this._c = new Color();
    this.resize(); addEventListener('resize', () => this.resize());
  }
  resize() { const c = this.r.domElement, w = c.clientWidth || innerWidth, h = c.clientHeight || innerHeight; this.r.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); }

  layer(arr, material, y = 0) { if (!arr || !arr.length) return null; const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(arr, 3)); const m = new Mesh(g, material); m.position.y = y; m.matrixAutoUpdate = false; m.updateMatrix(); this.scene.add(m); return m; }

  setWorld(w, N) {
    const g = w.geo, flat = c => new MeshBasicMaterial({ color: c, side: DoubleSide });
    this.layer(g.land, flat(0xe6e9e1)); this.layer(g.green, flat(0xc6dcb4)); this.layer(g.water, flat(0x9cc3df)); this.layer(g.rivers, flat(0x9cc3df));
    // roads: per-vertex colour so each street can be recoloured without rebuilding anything
    this.roads = this.layer(g.roads, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }));
    const col = new Float32Array(g.roads.length); for (let i = 0; i < col.length; i += 3) { col[i] = ROAD.r; col[i + 1] = ROAD.g; col[i + 2] = ROAD.b; }
    this.roads.geometry.setAttribute('color', new Float32BufferAttribute(col, 3)); this.roadRanges = g.roadRanges;
    this.layer(g.buildings, new MeshLambertMaterial({ color: 0xd8d2c8, flatShading: true, side: DoubleSide }));
    // flood: the hazard-class grid as a texture, alpha = water depth at the current flood level
    const f = w.flood; this.floodGrid = f;
    this.floodTex = new DataTexture(new Uint8Array(f.nx * f.nz * 4), f.nx, f.nz, RGBAFormat); this.floodTex.magFilter = LinearFilter; this.floodTex.minFilter = LinearFilter;
    const fp = new Mesh(new PlaneGeometry(f.nx * f.cell, f.nz * f.cell), new MeshBasicMaterial({ map: this.floodTex, transparent: true, depthWrite: false, side: DoubleSide }));
    fp.rotation.x = Math.PI / 2;   // local +y becomes world +z, so texture row j is the grid row at z0 + j·cell
    fp.position.set(f.x0 + f.nx * f.cell / 2, 0.3, f.z0 + f.nz * f.cell / 2); fp.visible = false; this.scene.add(fp); this.floodPlane = fp; this.floodLevel = 0;
    // places: open spaces, landing zones, the wharf, entry gates, pumping stations, EV chargers
    const marks = (list, geo, colour, y) => { const m = new InstancedMesh(geo, new MeshLambertMaterial({ color: colour }), Math.max(1, list.length)); list.forEach((p, k) => { this._m.makeTranslation(p[0], y, p[1]); m.setMatrixAt(k, this._m); }); m.count = list.length; this.scene.add(m); return m; };
    marks(w.shelters.map(s => [s[0], s[1]]), new CylinderGeometry(12, 12, 2, 16), 0x2f9e44, 1);
    for (const z of w.landingZones) { const m = new Mesh(new RingGeometry(z.size / 4, z.size / 3, 32), new MeshBasicMaterial({ color: 0xffa94d, side: DoubleSide })); m.rotation.x = -Math.PI / 2; m.position.set(z.x, 0.4, z.z); this.scene.add(m); }
    marks(w.wharves.map(q => [q.x, q.z]), new BoxGeometry(40, 3, 14), 0x1c7ed6, 1.5);
    marks(w.gates.map(q => [q.x, q.z]), new BoxGeometry(14, 14, 14), 0x7048e8, 7);
    this.pumps = marks(w.pumps.map(q => [q.x, q.z]), new BoxGeometry(24, 10, 24), 0x1864ab, 5);
    this.ev = marks(w.ev.map(q => [q.x, q.z]), new CylinderGeometry(6, 6, 18, 12), 0x12b886, 9);
    // agents: one InstancedMesh per kind
    this.inst = KINDS.map(k => { if (!k) return null; const geo = k.person ? new CylinderGeometry(k.w / 2, k.w / 2, k.h, 6) : new BoxGeometry(k.w, k.h, k.l);
      const m = new InstancedMesh(geo, new MeshLambertMaterial({ color: 0xffffff }), N); m.instanceMatrix.setUsage(DynamicDrawUsage); m.count = 0; m.frustumCulled = false; m.userData.k = k; this.scene.add(m); return m; });
    // signal heads: one InstancedMesh, positions from the worker
    const H = w.heads, nH = H.length / 2; this.heads = new InstancedMesh(new SphereGeometry(1.6, 8, 6), new MeshBasicMaterial({ color: 0xffffff }), Math.max(1, nH)); this.heads.count = nH;
    for (let h = 0; h < nH; h++) { this._m.makeTranslation(H[h * 2], 6, H[h * 2 + 1]); this.heads.setMatrixAt(h, this._m); } this.scene.add(this.heads);
  }

  updateAgents(buf) {
    const counts = new Int32Array(KINDS.length), N = buf.length / STRIDE;
    for (let i = 0, o = 0; i < N; i++, o += STRIDE) {
      const k = buf[o + 3] | 0; if (!k) continue; const M = this.inst[k]; if (!M) continue; const d = M.userData.k, j = counts[k]++;
      this._e.set(0, buf[o + 2], 0); this._q.setFromEuler(this._e); this._p.set(buf[o], d.h / 2, buf[o + 1]); this._m.compose(this._p, this._q, this._s); M.setMatrixAt(j, this._m);
      M.setColorAt(j, this._c.set(buf[o + 4] === 1 && k !== 4 ? 0xc92a2a : d.c));   // standing vehicles in red: queues show at a glance
    }
    for (let k = 1; k < KINDS.length; k++) { const M = this.inst[k]; if (!M) continue; M.count = counts[k]; M.instanceMatrix.needsUpdate = true; if (M.instanceColor) M.instanceColor.needsUpdate = true; }
    return counts;
  }

  updateLamps(lamps) { const col = { G: 0x2f9e44, Y: 0xfab005, R: 0xe03131 };
    for (let h = 0; h < lamps.length && h < this.heads.count; h++) this.heads.setColorAt(h, this._c.set(col[lamps[h]] || 0xffffff));
    if (this.heads.instanceColor) this.heads.instanceColor.needsUpdate = true; }

  // capacity changes from the Causal Mesh: recolour those streets (both directions share one ribbon)
  updateCapacity(changes) {
    if (!this.roads) return; const a = this.roads.geometry.getAttribute('color'), R = this.roadRanges;
    for (const c of changes) { const s = R[c.idx * 2], n = R[c.idx * 2 + 1]; if (s < 0) continue; const k = capColour(c.to); for (let v = s; v < s + n; v++) a.setXYZ(v, k.r, k.g, k.b); }
    a.needsUpdate = true;
  }

  // the mesh changed: water over the hazard classes at the current flood level, pumps and chargers dark without the grid
  updateFlood(nodes) {
    const get = id => { const n = nodes.find(m => m.id === id); return n ? n.value : undefined; };
    const F = get('flood_level') || 0, grid = get('grid_ok') !== false;
    if (this.pumps) { this.pumps.material.color.set(grid ? 0x1864ab : 0x868e96); this.ev.material.color.set(grid ? 0x12b886 : 0x868e96); }
    if (!this.floodTex || F === this.floodLevel) return; this.floodLevel = F; this.floodPlane.visible = F > 0;
    const f = this.floodGrid, d = this.floodTex.image.data;
    for (let i = 0; i < f.grid.length; i++) { const m = classDepth(f.grid[i], F), o = i * 4; d[o] = 40; d[o + 1] = 120; d[o + 2] = 220; d[o + 3] = m > 0 ? Math.min(170, 40 + m * 120) : 0; }
    this.floodTex.needsUpdate = true;
  }

  // X-ray: a glowing arc for each causal action (bottleneck -> reroute, relief corridor, ...), fading out
  addArc(from, to, color = 0x22d3ee) {
    const a = new Vector3(from[0], 5, from[1]), b = new Vector3(to[0], 5, to[1]), mid = a.clone().add(b).multiplyScalar(0.5); mid.y = Math.max(60, a.distanceTo(b) * 0.3);
    const pts = new QuadraticBezierCurve3(a, mid, b).getPoints(64), line = new Line(new BufferGeometry().setFromPoints(pts), new LineBasicMaterial({ color, transparent: true, opacity: 1 }));
    this.scene.add(line); this.arcs.push({ line, t0: performance.now() });
  }

  target() { return [this.ctl.target.x, this.ctl.target.z]; }
  goto(x, z, dist) {
    const dx = this.cam.position.x - this.ctl.target.x, dy = this.cam.position.y - this.ctl.target.y, dz = this.cam.position.z - this.ctl.target.z, l = Math.hypot(dx, dy, dz) || 1, k = dist ? dist / l : Math.min(1, 900 / l);
    this.ctl.target.set(x, 0, z); this.cam.position.set(x + dx * k, dy * k, z + dz * k); this.ctl.update();
  }

  render() {
    const now = performance.now();
    for (let i = this.arcs.length - 1; i >= 0; i--) { const a = this.arcs[i], k = (now - a.t0) / 15000; if (k >= 1) { this.scene.remove(a.line); a.line.geometry.dispose(); this.arcs.splice(i, 1); } else a.line.material.opacity = 1 - k; }
    this.ctl.update(); this.r.render(this.scene, this.cam); return this.r.info.render.calls;
  }
}
