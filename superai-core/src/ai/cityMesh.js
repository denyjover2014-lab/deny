// The Causal Mesh for the whole city, using the relations the main Iloilo app is calibrated with:
//   * flood level: the app's water model (drains take 12 mm/h; above that the level rises (R − 12)/54 per hour;
//     level 1.0 = the 26 September 2025 flood), depth by hazard class from the app's regression of that
//     day's barangay depths, relief from the DPWH pumping stations and trunk drains (app constants);
//   * road passability: the MMDA flood gauge the app uses (13 in: no light vehicles; 26 in: no vehicles);
//   * earthquake intensity: the app's PEIS attenuation, calibrated so a repeat of 1948 gives Intensity IX in
//     the city and the PHIVOLCS M6.3 blind-thrust scenario gives VIII in the west; softer, flood-prone
//     ground shakes harder; building damage from the app's fragility curves, scaled to its 60,000-building stock;
//   * energy: the power grid feeds the pumping stations and the EV chargers.
// Rules that are this prototype's own assumptions say so in their notes.
import { CausalMesh } from './causalMesh.js';
import { PROVENANCE as PV } from '../data/iloiloDemo.js';

export const APP = {
  drainC: 12, riseDiv: 54, recedeH: 2.4, maxLevel: 2.5,                 // flood level dynamics (mm/h, h)
  CD: [0, 0.53, 0.30, 0.27, 0.24], HW: [1, 1.9, 1.25, 0.9, 0.55], ON: [0.25, 0.55, 0.95, 1.6],   // depth by class
  pumpRelief: 0.40, drainRelief: 0.25, drainReach: 260,                  // metres of water pumps / trunk drains take off
  IN: 0.0254, cityBuildings: 60000,
};

// Flood level after `hours` of rain at R mm/h, starting from F0 (the app's update, integrated each minute).
export function floodLevelAfter(R, hours, F0 = 0) {
  let F = F0; const h = 1 / 60, C = APP.drainC;
  for (let t = 0; t < hours - 1e-9; t += h) F = R > C ? Math.min(APP.maxLevel, F + h * (R - C) / APP.riseDiv) : Math.max(0, F - h * F / APP.recedeH * (1 - R / C) - (F < 0.01 ? h : 0));
  return F;
}
// Share of the gravity outfalls still open: the rising river closes them; high tide (taob, 1.4 m+) shuts most of the rest
export const outfallsOpen = (F, tide) => Math.max(0, Math.min(1, 1.3 - F * 0.9)) * (tide >= 1.4 ? 0.3 : 1);
// Depth (m) of standing water on ground of hazard class k (1 very high ... 4 low) at flood level F.
export const classDepth = (k, F) => (k >= 1 && k <= 4 && F >= APP.ON[k - 1] ? APP.CD[k] * APP.HW[k] * F : 0);
// MMDA gauge -> share of normal road capacity
export function gaugeCapacity(depthM) {
  const inch = depthM / APP.IN;
  if (inch < 4) return 1;          // dry to gutter
  if (inch < 8) return 0.8;        // gutter-deep: everyone, slower
  if (inch < 13) return 0.6;       // half-knee: all vehicles can pass
  if (inch < 26) return 0.15;      // half-tire to knee: not passable to light vehicles (trucks, high jeepneys only)
  return 0;                        // tire-deep and over: not passable to any vehicle
}
// PEIS intensity at a point (app formula); site from the flood hazard class under it
export const siteTerm = cls => 0.3 + (cls === 1 ? 0.45 : cls === 2 ? 0.3 : cls === 3 ? 0.15 : cls === 4 ? 0.05 : 0);
export function intensity(q, x, z, cls) { if (!(q.M > 0)) return 0; const R = Math.max(3, Math.hypot(Math.hypot((x - q.x) / 1000, (z - q.z) / 1000), q.depth)); return Math.max(0, -0.95 + 2.29 * q.M - 2.0 * Math.log(R) + siteTerm(cls)); }
const logit = x => 1 / (1 + Math.exp(-x));
export const fragility = (I, h) => { const v = h > 12 ? 0.6 : 1; return { complete: logit((I - 10.0) / 0.55) * v, extensive: logit((I - 9.0) / 0.55) * v, moderate: logit((I - 8.0) / 0.6) }; };
const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
export const peis = I => ROMAN[Math.max(0, Math.min(10, Math.round(I)))];
// prototype rule (assumption): closed at PEIS IX and over (where the app's fragility puts extensive damage at
// even odds or worse), held to one lane each way pending inspection at VIII, slower at VII
export const bridgeCapacity = I => (I >= 8.5 ? 0 : I >= 7.5 ? 0.5 : I >= 6.5 ? 0.8 : 1);

export function cityMesh(world) {
  const M = new CausalMesh(), CH = [150, 280];   // City Hall area, the app's reference point for "intensity in the city"
  const q0 = world.quakes.thrust;
  M.input('rain_mmph', 0, { unit: 'mm/h', provenance: PV.EST, label: 'Rain rate', source: 'PAGASA / AirGradient gauge when connected' })
   .input('rain_hours', 2, { unit: 'h', provenance: PV.EST, label: 'Rain duration', source: 'scenario' })
   .input('tide_m', 0.77, { unit: 'm', provenance: PV.EST, label: 'Tide height', source: 'Iloilo tide table (mean sea level 0.77 m)' })
   .input('quake_mag', 0, { unit: 'Mw', provenance: PV.SIM, label: 'Earthquake magnitude', source: 'scenario' })
   .input('quake_depth', q0.depth, { unit: 'km', provenance: PV.SIM, label: 'Focal depth', source: 'scenario' })
   .input('quake_x', q0.x, { unit: 'm', provenance: PV.SIM, label: 'Epicentre x', source: q0.name })
   .input('quake_z', q0.z, { unit: 'm', provenance: PV.SIM, label: 'Epicentre z', source: q0.name })
   .input('wind_kt', 8, { unit: 'kt', provenance: PV.EST, label: 'Wind', source: 'PAGASA' })
   .input('grid_ok', true, { label: 'Power grid up', provenance: PV.EST, source: 'MORE Power status when connected' })
   .input('far_bank_road', null, { label: 'Open road from City Hall to Mandurriao', provenance: PV.SIM, source: 'the Router agent, after every closure (unknown: use the bridge rule)' })
   .input('ev_util', 0.4, { label: 'Share of EV charging points in use', provenance: PV.EST, source: 'assumption until operators share data' });

  // ---- water
  M.model('drain_mmph', [], () => APP.drainC, { unit: 'mm/h', label: 'Rain the drains take', note: 'app water model constant' });
  M.model('runoff_mmph', ['rain_mmph', 'drain_mmph'], (r, d) => Math.max(0, r - d), { unit: 'mm/h', label: 'Water the drains cannot take' });
  M.model('flood_level', ['rain_mmph', 'rain_hours'], (r, h) => Math.round(floodLevelAfter(r, h) * 100) / 100, { label: 'Flood level (1.0 = 26 Sep 2025)', note: 'app water model: rises (R − 12)/54 per hour' });
  M.model('pumps_online', ['grid_ok'], ok => (ok ? world.pumps.filter(p => p.status === 'running').length : 0), { label: 'Pumping stations running', note: 'they need the grid (no gensets in the data)' });
  M.model('outfalls_open', ['flood_level', 'tide_m'], outfallsOpen, { label: 'Gravity outfalls open', note: 'app: closed by the river as the flood rises; high tide (taob, 1.4 m+) shuts most of the rest (assumption)' });
  const fx = world.floodFx;   // per-link flood exposure, precomputed in prepareCity
  M.model('flood_roads', ['flood_level', 'pumps_online', 'outfalls_open'], (F, p, g) => fx ? fx.summary(F, p, g) : { km_closed: 0, km_no_light: 0, km_slow: 0 }, { label: 'Flooded roads', note: 'MMDA gauge on every street segment' });
  // ---- earthquake
  M.model('mmi', ['quake_mag', 'quake_depth', 'quake_x', 'quake_z'], (m, d, x, z) => Math.round(intensity({ M: m, depth: d, x, z }, CH[0], CH[1], world.flood.at(CH[0], CH[1])) * 10) / 10, { label: 'Intensity at City Hall (PEIS)', note: 'app attenuation: −0.95 + 2.29 M − 2.0 ln R + site' });
  for (const [k, b] of world.bridges.entries()) M.model('bridge_' + k, ['quake_mag', 'quake_depth', 'quake_x', 'quake_z'], (m, d, x, z) => bridgeCapacity(intensity({ M: m, depth: d, x, z }, b.p[0], b.p[1], world.flood.at(b.p[0], b.p[1]))), { label: 'Capacity · ' + b.n, note: 'closed at PEIS IX+, one lane each way pending inspection at VIII, slower at VII (assumption)' });
  const riverBridges = [...world.bridges.entries()].filter(([, b]) => /Iloilo River/.test(b.river)).map(([k]) => 'bridge_' + k);
  M.model('bridge_cap', riverBridges, (...c) => (c.length ? Math.max(...c) : 1), { label: 'Best open Iloilo River crossing', note: 'capacity of the best bridge still open' });
  M.model('damage', ['quake_mag', 'quake_depth', 'quake_x', 'quake_z'], (m, d, x, z) => world.damage ? world.damage({ M: m, depth: d, x, z }) : { complete: 0, extensive: 0, moderate: 0 }, { label: 'Buildings damaged (citywide estimate)', note: 'app fragility curves, scaled to 60,000 buildings' });
  M.model('ems_calls_ph', ['damage', 'flood_roads'], (dm, fr) => Math.round(3 + dm.complete / 40 + dm.extensive / 200 + fr.km_closed * 0.5), { unit: 'calls/h', label: 'EMS calls expected', note: 'assumption: one call per 40 collapses, 200 heavily damaged, 2 km of closed road' });
  // ---- energy
  const ports = world.ev.reduce((a, e) => a + e.dc + e.ac, 0), kwMax = world.ev.reduce((a, e) => a + e.dc * 50 + e.ac * 7.4, 0);
  M.model('ev_online', ['grid_ok'], ok => (ok ? ports : 0), { label: 'EV charging points working', note: `${world.ev.length} public sites from the app` });
  M.model('ev_load_kw', ['grid_ok', 'ev_util'], (ok, u) => (ok ? Math.round(kwMax * u) : 0), { unit: 'kW', label: 'EV charging load', note: 'typical ratings: DC 50 kW, AC 7.4 kW (assumption)' });
  M.model('shelter_power', ['grid_ok'], ok => (ok ? 'grid' : 'rooftop solar + EV battery backup'), { label: 'Shelter power' });
  // road when the router finds an open road (or, without one, a river bridge at half capacity or more); otherwise
  // the same limits the relief auction's bidders use: helicopter in wind under 35 kt and rain under 30 mm/h,
  // boat (1.2 m draft) with at least 0.5 m under the keel at the wharf at this tide
  const wharfDepth = Math.max(0, ...(world.wharves || []).map(w => w.depthAtMLLW));
  M.model('relief_mode', ['bridge_cap', 'wind_kt', 'rain_mmph', 'tide_m', 'far_bank_road'], (b, w, r, t, road) => ((road === null ? b >= 0.5 : road) ? 'road' : w < 35 && r < 30 ? 'air (PAF helicopter)' : wharfDepth + t - 1.2 >= 0.5 ? 'sea (PN boat)' : 'wait for conditions'), { label: 'Relief mode' });
  return M.recompute();
}

// One-off preparation: which hazard class each link sits on, how much pumps and trunk drains help it,
// and a damage estimator over the building footprints.
export function prepareCity(world) {
  const net = world.net, F = world.flood, nL = net.links.length, cls = new Uint8Array(nL), pump = new Float32Array(nL), drain = new Float32Array(nL), km = new Float32Array(nL);
  const p = { x: 0, z: 0, yaw: 0 };
  for (const L of net.links) {
    let worst = 0, wx = 0, wz = 0; for (let s = 0; s <= L.len; s += Math.max(10, L.len / 6)) { net.place(L, s, 0, p); const c = F.at(p.x, p.z); if (c && (!worst || c < worst)) { worst = c; wx = p.x; wz = p.z; } }
    cls[L.idx] = worst; km[L.idx] = L.len / 1000; if (!worst) continue;
    for (const q of world.pumps) { const d = Math.hypot(wx - q.x, wz - q.z); if (q.status === 'running' && d < q.R) pump[L.idx] = Math.max(pump[L.idx], Math.pow(1 - d / q.R, 0.8)); }
    for (const dr of world.city.drains || []) for (let i = 0; i + 1 < dr.pts.length; i++) { const [ax, az] = dr.pts[i], [bx, bz] = dr.pts[i + 1], dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz, t = l2 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wz - az) * dz) / l2)) : 0, d = Math.hypot(wx - ax - dx * t, wz - az - dz * t); if (d < APP.drainReach) drain[L.idx] = Math.max(drain[L.idx], 1 - d / APP.drainReach); }
  }
  const depth = (l, Fl, pumpsOn, outfalls) => Math.max(0, classDepth(cls[l], Fl) - APP.pumpRelief * pump[l] * (pumpsOn > 0 ? 1 : 0) - APP.drainRelief * drain[l] * outfalls);
  world.floodFx = {
    cls, depth,
    capacity: (l, Fl, pumpsOn, outfalls) => gaugeCapacity(depth(l, Fl, pumpsOn, outfalls)),
    summary(Fl, pumpsOn, outfalls) { let c = 0, n = 0, s = 0, worst = null, wd = 0;
      for (let l = 0; l < nL; l++) { if (!cls[l]) continue; const d = depth(l, Fl, pumpsOn, outfalls), cap = gaugeCapacity(d); if (cap === 0) c += km[l]; else if (cap <= 0.15) n += km[l]; else if (cap < 1) s += km[l]; if (d > wd && net.links[l].name) { wd = d; worst = net.links[l].name; } }
      const r = v => Math.round(v * 5) / 10;   // each street counted once, not once per direction
      return { km_closed: r(c), km_no_light: r(n), km_slow: r(s), deepest: worst, deepest_in: Math.round(wd / APP.IN) }; },
  };
  // buildings: footprint centre, height, class under it
  const B = world.city.buildings, bx = new Float32Array(B.length), bz = new Float32Array(B.length), bh = new Float32Array(B.length), bc = new Uint8Array(B.length);
  B.forEach((b, k) => { const r = b[1]; let x = 0, z = 0; for (let i = 0; i < r.length; i += 2) { x += r[i]; z += r[i + 1]; } bx[k] = x / (r.length / 2); bz[k] = z / (r.length / 2); bh[k] = b[0]; bc[k] = F.at(bx[k], bz[k]); });
  world.bld = { x: bx, z: bz, h: bh, cls: bc };   // building centres, heights and hazard class: per-district damage
  world.damage = q => { if (!(q.M > 0)) return { complete: 0, extensive: 0, moderate: 0, maxI: 0 };
    let c = 0, e = 0, m = 0, mx = 0; for (let k = 0; k < B.length; k++) { const I = intensity(q, bx[k], bz[k], bc[k]), f = fragility(I, bh[k]); c += f.complete; e += f.extensive; m += f.moderate; if (I > mx) mx = I; }
    const s = APP.cityBuildings / B.length; return { complete: Math.round(c * s), extensive: Math.round(e * s), moderate: Math.round(m * s), maxI: Math.round(mx * 10) / 10 }; };
  return world;
}

// Push the mesh's consequences into the network: flooded segments by the MMDA gauge, bridges by intensity.
export function applyCityMesh(M, world) {
  const net = world.net, fx = world.floodFx, F = M.get('flood_level'), pumps = M.get('pumps_online'), out = M.get('outfalls_open'), changes = [], bcap = new Map();
  for (const [k, b] of world.bridges.entries()) for (const l of b.links) bcap.set(l, Math.min(bcap.get(l) ?? 1, M.get('bridge_' + k)));
  for (const L of net.links) {
    let cap = fx && F > 0 ? fx.capacity(L.idx, F, pumps, out) : 1;
    if (bcap.has(L.idx)) cap = Math.min(cap, bcap.get(L.idx));
    if (L.capacity !== cap) { changes.push({ idx: L.idx, from: L.capacity, to: cap }); L.capacity = cap; }
  }
  return changes;
}
