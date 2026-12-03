// LAYER 1 — the thin main-thread renderer. It never simulates: each frame it copies the worker's packed
// typed array into instance matrices. All roads are one merged mesh; each agent kind is one InstancedMesh;
// signal heads are one InstancedMesh. Named imports keep the Three.js build tree-shaken.
import { Scene, PerspectiveCamera, WebGLRenderer, Color, HemisphereLight, DirectionalLight, PlaneGeometry, MeshLambertMaterial, MeshBasicMaterial,
  Mesh, BoxGeometry, CylinderGeometry, SphereGeometry, InstancedMesh, Matrix4, Quaternion, Vector3, Euler, BufferGeometry, Float32BufferAttribute,
  LineBasicMaterial, Line, QuadraticBezierCurve3, DynamicDrawUsage, RingGeometry, DoubleSide } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const KINDS = [ // kind id -> geometry size [w, h, l] and colour
  null, { w: 1.8, h: 1.4, l: 4.5, c: 0xd9dee5 }, { w: 2.1, h: 2.3, l: 7.0, c: 0xf2b134 }, { w: 0.8, h: 1.4, l: 2.1, c: 0x3b4b5c },
  { w: 0.5, h: 1.7, l: 0.5, c: 0x2b8a3e, person: true }, { w: 2.0, h: 2.3, l: 5.5, c: 0xe03131 }];
const LANE_W = 3.3, STRIDE = 6;

export class CityRenderer {
  constructor(canvas) {
    this.r = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.scene = new Scene(); this.scene.background = new Color(0xe9eef2);
    this.cam = new PerspectiveCamera(45, 1, 1, 8000); this.cam.position.set(-1350, 520, -150);
    this.ctl = new OrbitControls(this.cam, canvas); this.ctl.target.set(-1510, 0, -480); this.ctl.maxPolarAngle = 1.45; this.ctl.update();
    this.scene.add(new HemisphereLight(0xffffff, 0x8a9aa8, 1.6)); const sun = new DirectionalLight(0xffffff, 1.2); sun.position.set(-300, 800, 400); this.scene.add(sun);
    this.inst = []; this.arcs = []; this._m = new Matrix4(); this._q = new Quaternion(); this._e = new Euler(); this._p = new Vector3(); this._s = new Vector3(1, 1, 1); this._c = new Color();
    this.resize(); addEventListener('resize', () => this.resize());
  }
  resize() { const c = this.r.domElement, w = c.clientWidth || innerWidth, h = c.clientHeight || innerHeight; this.r.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); }

  setWorld(w, N) {
    const b = w.bounds, ground = new Mesh(new PlaneGeometry(b.maxX - b.minX + 2000, b.maxZ - b.minZ + 2000), new MeshLambertMaterial({ color: 0xdfe6dc }));
    ground.rotation.x = -Math.PI / 2; ground.position.set((b.minX + b.maxX) / 2, -0.05, (b.minZ + b.maxZ) / 2); this.scene.add(ground);
    // river under the bridge (illustrative band)
    const river = new Mesh(new PlaneGeometry(1400, 90), new MeshLambertMaterial({ color: 0x9cc3df })); river.rotation.x = -Math.PI / 2; river.rotation.z = 0.2; river.position.set(-1512, -0.02, -493); this.scene.add(river);
    // every road in one merged mesh: one draw call
    const pos = [];
    for (const L of w.links) { const wd = L.lanes * LANE_W, o0 = L.oneway ? -wd / 2 : 0, o1 = L.oneway ? wd / 2 : wd, nx = -L.uz, nz = L.ux, bx = L.ax + L.ux * L.len, bz = L.az + L.uz * L.len;
      const A = [L.ax + nx * o0, L.az + nz * o0], B = [bx + nx * o0, bz + nz * o0], C = [bx + nx * o1, bz + nz * o1], D = [L.ax + nx * o1, L.az + nz * o1];
      pos.push(A[0], 0.02, A[1], B[0], 0.02, B[1], C[0], 0.02, C[1], A[0], 0.02, A[1], C[0], 0.02, C[1], D[0], 0.02, D[1]); }
    const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
    this.scene.add(new Mesh(g, new MeshBasicMaterial({ color: 0x5b6470, side: DoubleSide })));
    // places
    for (const s of w.shelters) { const m = new Mesh(new CylinderGeometry(14, 14, 3, 20), new MeshLambertMaterial({ color: 0x2f9e44 })); m.position.set(s[0], 1.5, s[1]); this.scene.add(m); }
    for (const z of w.landingZones) { const m = new Mesh(new RingGeometry(z.size / 3, z.size / 2, 32), new MeshBasicMaterial({ color: 0xffa94d, side: DoubleSide })); m.rotation.x = -Math.PI / 2; m.position.set(z.x, 0.1, z.z); this.scene.add(m); }
    for (const q of w.wharves) { const m = new Mesh(new BoxGeometry(30, 2, 12), new MeshLambertMaterial({ color: 0x1c7ed6 })); m.position.set(q.x, 1, q.z); this.scene.add(m); }
    this.flood = w.floodZones.map(z => { const m = new Mesh(new CylinderGeometry(z.r, z.r, 0.1, 40), new MeshBasicMaterial({ color: 0x339af0, transparent: true, opacity: 0.0 })); m.position.set(z.x, 0.05, z.z); this.scene.add(m); return { z, m }; });
    // agents: one InstancedMesh per kind
    this.inst = KINDS.map(k => { if (!k) return null; const geo = k.person ? new CylinderGeometry(k.w / 2, k.w / 2, k.h, 6) : new BoxGeometry(k.w, k.h, k.l);
      const m = new InstancedMesh(geo, new MeshLambertMaterial({ color: 0xffffff }), N); m.instanceMatrix.setUsage(DynamicDrawUsage); m.count = 0; m.frustumCulled = false; m.userData.k = k; this.scene.add(m); return m; });
    // signal heads: one InstancedMesh for all approaches
    this.sigs = w.signals; const nHeads = w.signals.reduce((a, s) => a + s.inn.length, 0);
    this.heads = new InstancedMesh(new SphereGeometry(1.4, 10, 8), new MeshBasicMaterial({ color: 0xffffff }), Math.max(1, nHeads)); this.heads.count = nHeads; this.scene.add(this.heads);
    let h = 0; for (const s of w.signals) for (const i of s.inn) { const L = w.links[i], x = L.ax + L.ux * (L.len - 6) - L.uz * (L.lanes * LANE_W + 1.5), z = L.az + L.uz * (L.len - 6) + L.ux * (L.lanes * LANE_W + 1.5);
      this._m.makeTranslation(x, 6, z); this.heads.setMatrixAt(h++, this._m); }
    this.links = w.links;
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

  updateLamps(lamps) { let h = 0; const col = { G: 0x2f9e44, Y: 0xfab005, R: 0xe03131 };
    for (let s = 0; s < lamps.length; s++) for (const ch of lamps[s]) this.heads.setColorAt(h++, this._c.set(col[ch] || 0xffffff));
    if (this.heads.instanceColor) this.heads.instanceColor.needsUpdate = true; }

  updateFlood(meshNodes) { for (const f of this.flood || []) { const n = meshNodes.find(m => m.id === 'flood_' + f.z.id), d = n ? n.value : 0; f.m.material.opacity = Math.min(0.6, d / 80); f.m.scale.y = 1 + d; } }

  // X-ray: a glowing arc for each causal action (bottleneck -> reroute, relief corridor, ...), fading out
  addArc(from, to, color = 0x22d3ee) {
    const a = new Vector3(from[0], 2, from[1]), b = new Vector3(to[0], 2, to[1]), mid = a.clone().add(b).multiplyScalar(0.5); mid.y = a.distanceTo(b) * 0.35;
    const pts = new QuadraticBezierCurve3(a, mid, b).getPoints(48), line = new Line(new BufferGeometry().setFromPoints(pts), new LineBasicMaterial({ color, transparent: true, opacity: 1 }));
    this.scene.add(line); this.arcs.push({ line, t0: performance.now() });
  }

  goto(x, z) { const dx = this.cam.position.x - this.ctl.target.x, dz = this.cam.position.z - this.ctl.target.z, dy = this.cam.position.y; this.ctl.target.set(x, 0, z); this.cam.position.set(x + dx, dy, z + dz); this.ctl.update(); }

  render() {
    const now = performance.now();
    for (let i = this.arcs.length - 1; i >= 0; i--) { const a = this.arcs[i], k = (now - a.t0) / 12000; if (k >= 1) { this.scene.remove(a.line); a.line.geometry.dispose(); this.arcs.splice(i, 1); } else a.line.material.opacity = 1 - k; }
    this.ctl.update(); this.r.render(this.scene, this.cam); return this.r.info.render.calls;
  }
}
