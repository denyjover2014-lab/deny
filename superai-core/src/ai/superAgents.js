// The agents that weigh the whole picture. Like the others they only talk through the event bus:
//   flood.* / grid.*      -> Forecaster: the storm hour by hour (when streets close, the peak, when they reopen)
//   routes.refreshed      -> Responders: ambulance and fire-truck travel times to every district, and which are cut off
//   city.settled          -> Risk: one index per district from flood, shaking, access and power
//                         -> Critic: checks the other agents and finds the action that would help most
//                         -> Advisory: the public alert level and bulletin
//   (on request)          -> Planner: a scenario turned into ordered steps, each from the agent that found it
// Every number comes from the same app-calibrated models as the rest of the core. The risk weights and the alert
// thresholds are this prototype's own choices, and the bulletin says it is simulated, not an official notice.
import { floodLevelAfter, outfallsOpen, intensity, fragility, classDepth, APP, peis } from './cityMesh.js';
import { LEVELS } from './roster.js';

const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100;
const short = n => String(n).replace(/ \(.*\)$/, '');
const list = a => (a.length <= 2 ? a.join(' and ') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);

function inRing(x, z, ring) { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, zi] = ring[i], [xj, zj] = ring[j]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c; } return c; }

export const SCENARIOS = {
  typhoon: { label: 'Typhoon: rain 50 mm/h for 3 h, wind 70 kt, high tide 1.6 m, power grid down', provenance: 'Illustrative',
    inputs: () => ({ rain_mmph: 50, rain_hours: 3, tide_m: 1.6, wind_kt: 70, grid_ok: false, quake_mag: 0 }) },
  flood: { label: 'Heavy rain: 40 mm/h for 2 h (about the 26 September 2025 flood)', provenance: 'Historical',
    inputs: () => ({ rain_mmph: 40, rain_hours: 2, tide_m: 0.77, wind_kt: 8, grid_ok: true, quake_mag: 0 }) },
  earthquake: { label: 'Repeat of the 1948 “Lady Caycay” earthquake', provenance: 'Historical',
    inputs: w => { const q = w.quakes['1948']; return { quake_mag: q.M, quake_depth: q.depth, quake_x: q.x, quake_z: q.z, rain_mmph: 0, tide_m: 0.77, wind_kt: 8, grid_ok: true }; } },
};

export function wireSuperAgents({ bus, mesh, world, router, tools, A }) {
  const net = world.net, fx = world.floodFx, city = world.city, p = { x: 0, z: 0, yaw: 0 };

  // ---- districts: outlines from the app, each street link and building assigned by its centre
  const D = city.districts.filter(d => d.c && d.rings).map(d => { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const r of d.rings) for (const [x, z] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    return { name: d.n, c: d.c, rings: d.rings, box: [x0, x1, z0, z1], k: world.dests.findIndex(x => x.kind === 'district' && x.name === d.n) }; });
  const districtOf = (x, z) => { for (let i = 0; i < D.length; i++) { const b = D[i].box; if (x >= b[0] && x <= b[1] && z >= b[2] && z <= b[3] && D[i].rings.some(r => inRing(x, z, r))) return i; } return -1; };
  const linkD = new Int8Array(net.links.length).fill(-1), lenD = new Float64Array(D.length);
  for (const L of net.links) { net.place(L, L.len / 2, 0, p); const d = districtOf(p.x, p.z); linkD[L.idx] = d; if (d >= 0) lenD[d] += L.len; }
  const B = world.bld, bldD = new Int8Array(B ? B.x.length : 0), nB = new Float64Array(D.length);
  for (let k = 0; k < bldD.length; k++) { bldD[k] = districtOf(B.x[k], B.z[k]); if (bldD[k] >= 0) nB[bldD[k]]++; }

  // ---- responders: the hospital and the fire station in the app's places, from the nearest street
  const nearest = (x, z) => { let best = -1, bd = Infinity; for (const L of net.links) { if (L.lanes < 1) continue; net.place(L, L.len / 2, 0, p); const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = L.idx; } } return best; };
  const O = city.places.filter(q => /Hospital|Fire Protection/.test(q.n)).map(q => ({ name: q.n, kind: /Hospital/.test(q.n) ? 'ambulance' : 'fire truck', x: q.x, z: q.z, link: nearest(q.x, q.z) }));
  const times = () => O.map(o => D.map(d => (d.k >= 0 ? router.timeTo(d.k, o.link) : Infinity)));
  const normal = times();   // the router starts at free flow on open roads: the trip as it normally is
  const state = (min, nor) => (min === null ? 'cut' : nor && min > nor * 1.5 + 2 ? 'slow' : 'ok');
  A.responders = () => { const T = times();
    return O.map((o, i) => ({ name: o.name, kind: o.kind, x: o.x, z: o.z, to: D.map((d, j) => { const min = Number.isFinite(T[i][j]) ? r1(T[i][j] / 60) : null, nor = Number.isFinite(normal[i][j]) ? r1(normal[i][j] / 60) : null; return { district: d.name, c: d.c, min, normal: nor, state: state(min, nor) }; }) })); };
  const arcColor = { ok: 0x2bd67b, slow: 0xffa94d, cut: 0xff4d4f };
  A.responderArcs = R => R.flatMap(o => o.to.map(t => ({ from: [o.x, o.z], to: t.c, color: arcColor[t.state] })));
  bus.on('routes.refreshed', e => {
    const R = A.responders(), sig = R.map(o => o.to.map(t => t.state).join()).join('|'); if (sig === A.reachSig) return; const was = A.reachSig; A.reachSig = sig;
    const parts = R.map(o => { const cut = o.to.filter(t => t.state === 'cut').map(t => t.district), slow = o.to.filter(t => t.state === 'slow').map(t => `${t.district} ${t.normal} → ${t.min} min`);
      return cut.length || slow.length ? `${short(o.name)}: ${[cut.length && 'no road to ' + list(cut), slow.length && slow.join(', ')].filter(Boolean).join('; ')}` : null; }).filter(Boolean);
    if (!parts.length && !was) return;
    bus.emit('responders.reach', { reach: R, arcs: A.responderArcs(R) }, { by: 'responders', cause: e, text: parts.length ? parts.join('. ') : 'Ambulances and fire trucks reach every district again', provenance: 'Simulation' });
  }, 'responders');

  // ---- Forecaster: the storm hour by hour, with the pumps, drains and tide as they are now
  A.forecast = () => {
    const R = mesh.get('rain_mmph'), H = mesh.get('rain_hours'), tide = mesh.get('tide_m'), pumps = mesh.get('pumps_online');
    if (!(R > APP.drainC)) return null;
    const FH = floodLevelAfter(R, H), pts = [];
    for (let h = 0.5; h <= H + 12 + 1e-9; h += 0.5) { const F = h <= H ? floodLevelAfter(R, h) : floodLevelAfter(0, h - H, FH), s = fx.summary(F, pumps, outfallsOpen(F, tide)); pts.push({ h, F: r2(F), closed: s.km_closed, noLight: s.km_no_light, slow: s.km_slow }); }
    const first = pts.find(q => q.closed + q.noLight > 0) || null, peak = pts.reduce((a, b) => (b.F > a.F ? b : a)), clear = first ? pts.find(q => q.h > peak.h && q.closed + q.noLight === 0) || null : null;
    return { R, H, tide, pumps, first, peak, clear, pts };
  };
  A.forecastText = f => (!f ? '' : f.first
    ? `Streets start closing ${f.first.h} h into the rain; peak level ${f.peak.F} at ${f.peak.h} h with ${f.peak.closed} km impassable; ${f.clear ? `every street passable again about ${f.clear.h - f.H} h after the rain stops` : 'some streets still closed 12 h after the rain stops'}`
    : `Drains and pumps keep every street open to light vehicles; the level peaks at ${f.peak.F} at ${f.peak.h} h`);
  const forecastOn = e => { if (A.fcFor === e.cause) return; A.fcFor = e.cause; const f = A.forecast(); A.lastForecast = f; if (!f) return;
    bus.emit('flood.forecast', { first: f.first, peak: f.peak, clear: f.clear, H: f.H }, { by: 'forecaster', cause: e, text: A.forecastText(f), provenance: 'Estimated' }); };
  bus.on('flood.rising', forecastOn, 'forecaster'); bus.on('grid.*', e => { if (mesh.get('flood_level') > 0) forecastOn(e); }, 'forecaster');

  // ---- Risk: one index per district (prototype weights, see the README)
  let qKey = '', qShare = new Float64Array(D.length);
  const quakeShare = () => { const q = { M: mesh.get('quake_mag'), depth: mesh.get('quake_depth'), x: mesh.get('quake_x'), z: mesh.get('quake_z') }, key = [q.M, q.depth, q.x, q.z].join();
    if (key === qKey) return qShare; qKey = key; qShare = new Float64Array(D.length); if (!(q.M > 0) || !B) return qShare;
    for (let k = 0; k < bldD.length; k++) { const d = bldD[k]; if (d < 0) continue; const f = fragility(intensity(q, B.x[k], B.z[k], B.cls[k]), B.h[k]); qShare[d] += Math.min(1, f.complete + 0.5 * f.extensive); }
    for (let d = 0; d < D.length; d++) qShare[d] /= Math.max(1, nB[d]); return qShare; };
  A.risk = () => {
    const shut = new Float64Array(D.length); for (const L of net.links) { const d = linkD[L.idx]; if (d >= 0 && L.capacity <= 0.15) shut[d] += L.len; }
    const qs = quakeShare(), R = A.responders(), grid = mesh.get('grid_ok');
    return D.map((d, j) => { const flood = shut[j] / Math.max(1, lenD[j]), quake = qs[j];
      // access counts only what the Responders call cut off or much slower, not everyday traffic
      let access = 0, cut = false; for (const o of R) { const t = o.to[j]; if (t.state === 'cut') { cut = true; access = 1; } else if (t.state === 'slow') access = Math.max(access, Math.min(1, (t.min / Math.max(1, t.normal) - 1) / 2)); }
      const score = Math.round(100 * (1 - (1 - flood) * (1 - Math.min(1, 2 * quake)) * (1 - 0.6 * access) * (grid ? 1 : 0.85)));
      const why = [cut && 'no road from the hospital or fire station', flood >= 0.05 && `${Math.round(flood * 100)}% of streets flooded shut`, quake >= 0.05 && `${Math.round(quake * 100)}% of buildings badly damaged`, !cut && access > 0 && 'responders much slower', !grid && 'no grid power'].filter(Boolean);
      return { district: d.name, c: d.c, score, flood: Math.round(flood * 100), quake: Math.round(quake * 100), access: r2(access), cut, why }; }).sort((a, b) => b.score - a.score);
  };
  bus.on('city.settled', e => {
    const R = A.risk(); A.lastRisk = R; const sig = R.map(r => r.district + Math.round(r.score / 5)).join(); if (sig === A.riskSig) return; A.riskSig = sig;
    const top = R[0], text = top.score < 10 ? 'Risk is low in every district' : `Highest risk: ${top.district} ${top.score}${top.why.length ? ` (${top.why.join(', ')})` : ''}${R.slice(1, 3).filter(r => r.score >= 10).map(r => `, ${r.district} ${r.score}`).join('')}`;
    bus.emit('risk.updated', { risk: R.map(r => ({ district: r.district, score: r.score, why: r.why })) }, { by: 'risk', cause: e, text, provenance: 'Estimated' });
  }, 'risk');

  // ---- Critic: what the others missed, and the action that would help most
  const depthAt = (x, z, F) => classDepth(world.flood.at(x, z), F);
  A.dryShelters = F => world.shelters.filter(s => depthAt(s[0], s[1], F) < 0.15).sort((a, b) => b[3] - a[3]);
  A.check = () => {
    const flags = [], F = mesh.get('flood_level'), tide = mesh.get('tide_m'), R = mesh.get('rain_mmph'), grid = mesh.get('grid_ok'), pumps = mesh.get('pumps_online'), ems = mesh.get('ems_calls_ph');
    const shutKm = s => s.km_closed + s.km_no_light;
    if (!grid && F > 0) { const run = world.pumps.filter(q => q.status === 'running').length, out = outfallsOpen(F, tide), gain = r1(shutKm(fx.summary(F, 0, out)) - shutKm(fx.summary(F, run, out)));
      if (gain > 0) flags.push({ id: 'gensets', phase: 'Now', text: `The pumps are off with the grid: generators at the ${run} pumping stations would reopen ${gain} km of streets to light vehicles`, action: `Send generators to the ${run} pumping stations (reopens ${gain} km of streets)` }); }
    if (R > APP.drainC && tide >= 1.4) { const gain = r1(shutKm(fx.summary(F, pumps, outfallsOpen(F, tide))) - shutKm(fx.summary(F, pumps, outfallsOpen(F, 0.77))));
      if (gain > 0) flags.push({ id: 'tide', phase: 'Next hours', text: `High tide (${tide} m) shuts most gravity outfalls: ${gain} km more streets closed than at mean tide`, action: `Expect ${gain} km more closures until the tide falls; keep every pump running through high tide` }); }
    if (F > 0) { const dry = A.dryShelters(F), wet = world.shelters.length - dry.length;
      if (wet) flags.push({ id: 'shelters', phase: 'Now', text: `${wet} of ${world.shelters.length} open spaces for evacuation are under water at this level; send people only to dry ones`, action: `Open the largest dry evacuation spaces: ${list(dry.slice(0, 3).map(s => short(s[2])))}` }); }
    const R2 = A.responders(), amb = R2.find(o => o.kind === 'ambulance'), cut = amb ? amb.to.filter(t => t.state === 'cut').map(t => t.district) : [];
    if (cut.length && ems >= 20) flags.push({ id: 'staging', phase: 'Now', text: `${list(cut)} ${cut.length > 1 ? 'have' : 'has'} no road to ${short(amb.name)} while ${ems} EMS calls per hour are expected`, action: `Stage ambulances and a medical team in ${list(cut)}` });
    const mode = mesh.get('relief_mode'); if (mode !== 'road') { const w = tools.planRelief.run({ from: { x: 150, z: 280 }, to: { x: -3900, z: -1700 }, crossesRiver: true }).value.winner;
      if (!!w === /wait/.test(mode)) flags.push({ id: 'relief', phase: 'Now', text: `The relief mode (${mode}) and the relief auction (${w ? w.label : 'no bidder'}) disagree: check the bidders' limits` }); }
    return flags;
  };
  bus.on('city.settled', e => {
    const flags = A.check(), was = A.flags || []; A.flags = flags;
    for (const f of flags) if (!was.some(g => g.id === f.id && g.text === f.text)) bus.emit('critic.flag', f, { by: 'critic', cause: e, text: f.text + (f.action ? ' → ' + f.action : ''), provenance: 'Estimated' });
    if (!flags.length && was.length) bus.emit('critic.clear', {}, { by: 'critic', cause: e, text: 'Nothing left to flag' });
  }, 'critic');

  // ---- Advisory: the public alert level and bulletin (simulated; not an official notice)
  A.advisory = () => {
    const F = mesh.get('flood_level'), mmi = mesh.get('mmi'), wind = mesh.get('wind_kt'), grid = mesh.get('grid_ok'), fr = mesh.get('flood_roads'), risk = A.lastRisk || A.risk();
    let level = 0; const why = [], up = (l, t) => { level = Math.max(level, l); if (t) why.push(t); };
    if (mmi >= 8) up(3, `strong shaking, intensity ${peis(mmi)}`); else if (mmi >= 6.5) up(2, `shaking, intensity ${peis(mmi)}`); else if (mmi >= 5) up(1, `light shaking, intensity ${peis(mmi)}`);
    if (F >= 1) up(3, `flood level ${F}, as high as 26 September 2025 or higher`); else if (F >= 0.5) up(2, `flood level ${F}`); else if (F > 0) up(1, `flood level ${F}`);
    if (wind >= 64) up(3, `typhoon-force wind, ${wind} kt`); else if (wind >= 34) up(2, `gale-force wind, ${wind} kt`);
    const closed = world.bridges.filter((b, k) => mesh.get('bridge_' + k) === 0).length; if (closed) up(2, `${closed} bridges closed`);
    if (!grid) up(1, 'power grid down');
    const top = risk[0] ? risk[0].score : 0; up(top >= 60 ? 3 : top >= 35 ? 2 : top >= 15 ? 1 : 0);
    const lines = [`${LEVELS[level].name.toUpperCase()}: ${why.length ? why.join('; ') : 'no hazard in effect'}.`];
    const hit = risk.filter(r => r.score >= 15).slice(0, 3); if (hit.length) lines.push(`Most affected: ${hit.map(r => `${r.district} (${r.why[0] || 'risk ' + r.score})`).join(', ')}.`);
    if (F > 0 && fr.km_closed + fr.km_no_light > 0) lines.push(`Stay off flooded streets: ${fr.km_closed} km impassable, ${fr.km_no_light} km closed to light vehicles${fr.deepest ? `; deepest on ${fr.deepest}` : ''}.`);
    const f = A.lastForecast; if (F > 0 && f && f.clear) lines.push(`Streets should be passable again about ${f.clear.h - f.H} h after the rain stops.`);
    if (mmi >= 7.5) lines.push('Once the shaking stops, leave damaged buildings for open spaces, and keep off bridges until they are inspected.');
    if (level >= 2) { const dry = A.dryShelters(F).slice(0, 3); if (dry.length) lines.push(`Evacuation spaces still dry: ${list(dry.map(s => short(s[2])))}.`); }
    if (!grid) lines.push(`Shelters run on ${mesh.get('shelter_power')}.`);
    const mode = mesh.get('relief_mode'); if (mode !== 'road') lines.push(`Relief to the far bank goes by ${mode}.`);
    lines.push('Simulated by the Iloilo SuperAI from this model: not an official PAGASA, PHIVOLCS or CDRRMO notice.');
    return { level, name: LEVELS[level].name, color: LEVELS[level].color, why: why.join('; '), lines };
  };
  bus.on('city.settled', e => {
    const a = A.advisory(), sig = a.level + '|' + a.why; if (sig === A.advSig) return; const first = A.advSig === undefined; A.advSig = sig; A.lastAdvisory = a;
    if (first && a.level === 0) return;
    bus.emit('advisory.issued', a, { by: 'advisory', cause: e, text: a.level ? `${a.name}: ${a.why}` : 'All clear: no hazard in effect', provenance: 'Simulation' });
  }, 'advisory');

  // ---- Planner: after a scenario is applied (through the Commander, so the whole chain runs), ask each agent
  // for its current answer and order the steps; each step names the agent it came from
  A.plan = cause => {
    const steps = [], add = (phase, agent, text) => steps.push({ phase, agent, text });
    const adv = A.advisory(), fc = A.forecast(), flags = A.check(), risk = A.risk(), R = A.responders(), amb = R.find(o => o.kind === 'ambulance');
    const F = mesh.get('flood_level'), mmi = mesh.get('mmi'), closed = world.bridges.filter((b, k) => mesh.get('bridge_' + k) === 0).length;
    if (adv.level) add('Now', 'advisory', `Raise the public alert to ${adv.name} (${adv.why}) and issue the bulletin ("bulletin" shows it)`);
    if (fc && fc.first) add('Now', 'forecaster', `Clear traffic from low streets in the next ${fc.first.h} h, when streets start closing; the peak comes at ${fc.peak.h} h`);
    for (const f of flags) if (f.action) add(f.phase, 'critic', f.action);
    if (closed) add('Now', 'router', `Keep traffic off the ${closed} closed bridges; routes already go around them`);
    if (mesh.get('relief_mode') !== 'road' || closed) { const w = tools.planRelief.run({ from: { x: 150, z: 280 }, to: { x: -3900, z: -1700 }, crossesRiver: true }).value.winner;
      add('Next hours', 'relief', w ? `Send relief to the far bank by ${w.label} (${w.why})` : 'No relief asset can cross now: hold supplies on this side until conditions allow'); }
    const slow = amb ? amb.to.filter(t => t.state === 'slow') : [];
    if (slow.length) add('Next hours', 'responders', `Ambulances slower to ${list(slow.map(t => `${t.district} (${t.normal} → ${t.min} min)`))}: dispatch early`);
    const hit = risk.filter(r => r.score >= 15).slice(0, 3); if (hit.length) add('Next hours', 'risk', `Send field teams first to ${list(hit.map(r => `${r.district} (${r.score})`))}`);
    if (!mesh.get('grid_ok')) add('Next hours', 'energy', `Shelters on ${mesh.get('shelter_power')}; EV chargers are off, so keep vehicle batteries for the shelters`);
    if (mmi >= 7.5) add('Next hours', 'evacuation', 'Walk people from damaged buildings to open spaces once the shaking stops ("evacuate")');
    if (F > 0 && fc && fc.clear) add('After', 'forecaster', `Reopen streets from about ${fc.clear.h - fc.H} h after the rain stops, the deepest last`);
    if (closed) add('After', 'router', `Inspect the ${closed} closed bridges; each one reopened brings back routes across the river`);
    add('After', 'traffic doctor', 'Leave the autopilot on to clear the queues that remain, and "reset" when the event is over');
    const order = { Now: 0, 'Next hours': 1, After: 2 }; steps.sort((a, b) => order[a.phase] - order[b.phase]);
    bus.emit('plan.made', { steps }, { by: 'planner', cause, text: `Plan of ${steps.length} steps from ${new Set(steps.map(x => x.agent)).size} agents` });
    return steps;
  };
  return A;
}
