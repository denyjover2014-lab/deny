// The SuperAI agents, wired to each other through the event bus. None of them calls another directly: each
// one publishes what it saw or did, and the ones that care react. A change anywhere runs down the chain:
//   scenario (quake, rain, tide, grid)  -> Watcher: what changed in the Causal Mesh
//     bridge.closed / bridge.opened      -> Router: routes refreshed; Relief: who can still reach the far bank
//     flood.rising / roads.closed        -> Router; EMS: calls per hour
//     grid.down                          -> Energy: pumps and chargers out, shelters on backup
//     quake.felt (VII and over)          -> EMS, Relief, Evacuation advice
//   traffic (live stats)                 -> Traffic watcher: a queue that lasts -> traffic.hotspot
//     traffic.hotspot (autopilot on)     -> Traffic Doctor: What-If tests from the live street -> fix.applied
//     fix.applied                        -> Outcome agent: measures the street a minute later -> fix.outcome
//     fix.tested / fix.outcome           -> Learner: what works where, and how far to trust the predictions
//   crowding (live walkers)              -> Evacuation: crowd.dense, with the next open space to send people to
import { findHotspot, diagnose } from './trafficDoctor.js';
import { Learner, FIX_NAMES } from './learner.js';
import { roadTime } from './swarm.js';

const r1 = v => Math.round(v * 10) / 10;
const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'], peis = I => ROMAN[Math.max(0, Math.min(10, Math.round(I)))];

export function wireAgents({ bus, mesh, world, router, demand, tools, actions, learner, getState, getStats, capacity = 3000, autopilot = true, seconds = 30 }) {
  const A = { autopilot, seconds, busy: false, lastDoctor: -1e9, watch: null, pending: [], hotSince: new Map(), lastCrowd: 0 };
  const snap = () => ({ F: mesh.get('flood_level'), roads: mesh.get('flood_roads'), mmi: mesh.get('mmi'), bridges: world.bridges.map((b, k) => mesh.get('bridge_' + k)), grid: mesh.get('grid_ok'), pumps: mesh.get('pumps_online'), ems: mesh.get('ems_calls_ph'), relief: mesh.get('relief_mode'), ev: mesh.get('ev_online') });
  let before = snap();

  // ---- Watcher: after any scenario change, publish what changed, each as its own event caused by the scenario
  bus.on('scenario.set', e => {
    const now = snap(), c = e;
    if (now.mmi > 0 && now.mmi !== before.mmi) bus.emit('quake.felt', { mmi: now.mmi, peis: peis(now.mmi), damage: mesh.get('damage') }, { by: 'watcher', cause: c, text: `Shaking ${peis(now.mmi)} at City Hall`, provenance: 'Simulation' });
    now.bridges.forEach((v, k) => { const was = before.bridges[k]; if (v === was) return; const b = world.bridges[k];
      bus.emit(v < was ? 'bridge.closed' : 'bridge.opened', { name: b.n, capacity: v, links: b.links.length }, { by: 'watcher', cause: c, text: `${b.n}: ${v === 0 ? 'closed' : v < 1 ? Math.round(v * 100) + '% capacity' : 'open again'}` }); });
    if (now.F !== before.F) bus.emit(now.F > before.F ? 'flood.rising' : 'flood.receding', { level: now.F, from: before.F }, { by: 'watcher', cause: c, text: `Flood level ${before.F} → ${now.F}`, provenance: 'Estimated' });
    // any change on the MMDA gauge, not only fully impassable streets: stopped pumps mostly push streets from "slower" to "closed to light vehicles"
    const R = now.roads, Rb = before.roads, kc = R.km_closed, kb = Rb.km_closed;
    if (kc !== kb || R.km_no_light !== Rb.km_no_light || R.km_slow !== Rb.km_slow) {
      const parts = [kc !== kb && `impassable ${kb} → ${kc} km`, R.km_no_light !== Rb.km_no_light && `closed to light vehicles ${Rb.km_no_light} → ${R.km_no_light} km`, kc === kb && R.km_no_light === Rb.km_no_light && `slower ${Rb.km_slow} → ${R.km_slow} km`].filter(Boolean);
      bus.emit('roads.closed', { km: kc, from: kb, noLight: R.km_no_light, slow: R.km_slow, deepest: R.deepest }, { by: 'watcher', cause: c, text: 'Streets ' + parts.join(', '), provenance: 'Estimated' }); }
    if (now.grid !== before.grid) bus.emit(now.grid ? 'grid.up' : 'grid.down', { pumps: now.pumps, ev: now.ev }, { by: 'watcher', cause: c, text: now.grid ? 'Power back' : 'Power grid down', provenance: 'Estimated' });
    now.relief = mesh.get('relief_mode');   // the Router may have found (or lost) the road to the far bank meanwhile
    if (now.relief !== before.relief) bus.emit('relief.mode', { mode: now.relief, from: before.relief }, { by: 'watcher', cause: c, text: now.relief === 'road' ? 'Relief can go by road again' : `Relief mode: ${now.relief}` });
    before = now;
    // every direct reaction has run: the agents that weigh the whole picture (risk, critic, advisory) go now
    bus.emit('city.settled', {}, { by: 'watcher', cause: c });
  }, 'watcher');

  // ---- Router: any closure or reopening means new shortest-time trees (the sim worker refreshes its own copy)
  const HALL = { x: 150, z: 280 }, FAR = { x: -3900, z: -1700 }, farRoad = () => { const t = roadTime({ from: HALL, to: FAR }, { world, router }); if (t !== undefined && mesh.get('far_bank_road') !== (t !== null)) mesh.set({ far_bank_road: t !== null }); };
  farRoad();
  const reroute = e => { if (A.rerouted === e.cause) return; A.rerouted = e.cause; const t0 = Date.now(); router.refreshAll(); farRoad(); bus.emit('routes.refreshed', { trees: router.dest.length, ms: Date.now() - t0 }, { by: 'router', cause: e, text: `Routes to ${router.dest.length} destinations recomputed around the closures` }); };
  bus.on('bridge.*', reroute, 'router'); bus.on('roads.closed', reroute, 'router');

  // ---- Energy: the grid feeds the pumps and the chargers; shelters fall back to solar and EV batteries
  bus.on('grid.down', e => { bus.emit('energy.backup', { pumps: mesh.get('pumps_online'), ev: mesh.get('ev_online'), shelters: mesh.get('shelter_power') }, { by: 'energy', cause: e, text: `Pumps 0 of ${world.pumps.length}, EV chargers off, shelters on ${mesh.get('shelter_power')}`, provenance: 'Estimated' }); }, 'energy');
  bus.on('grid.up', e => { bus.emit('energy.restored', { pumps: mesh.get('pumps_online'), ev: mesh.get('ev_online') }, { by: 'energy', cause: e, text: `Pumps ${mesh.get('pumps_online')} running, ${mesh.get('ev_online')} charging points back`, provenance: 'Estimated' }); }, 'energy');

  // ---- EMS: demand follows damage and closed roads
  const ems = e => { const n = mesh.get('ems_calls_ph'); if (A.emsLast === n) return; A.emsLast = n; bus.emit('ems.load', { callsPerHour: n }, { by: 'ems', cause: e, text: `EMS calls expected: ${n} per hour`, provenance: 'Simulation' }); };
  bus.on('quake.felt', ems, 'ems'); bus.on('roads.closed', ems, 'ems');

  // ---- Relief: after every scenario change, once the Router has run, re-run the auction for the far bank
  const auction = () => tools.planRelief.run({ from: HALL, to: FAR, crossesRiver: true }).value;
  // a new asset, or the same one with the trip a fifth longer or shorter, is news; anything less is not
  const same = (a, b) => (a && a.label) === (b && b.label) && (!a || !a.minutes || !b.minutes || Math.abs(a.minutes - b.minutes) / b.minutes < 0.2);
  A.reliefLast = auction().winner;
  const relief = e => { const r = auction(), w = r.winner; if (same(w, A.reliefLast)) return; A.reliefLast = w;
    bus.emit('relief.planned', { winner: w && w.label, why: w && w.why, declined: r.bids.filter(b => b.decline).map(b => b.agent + ': ' + b.decline) }, { by: 'relief', cause: e, text: w ? `Relief to Mandurriao: ${w.label} (${w.why})` : 'No relief asset can cross now' }); };
  bus.on('city.settled', relief, 'relief');   // after the Router: the convoy bids with the routes as they now are

  // ---- Evacuation: strong shaking -> advise people out to open spaces; dense crowds -> point to the next open space
  bus.on('quake.felt', e => { if (e.data.mmi < 7.5) return; bus.emit('evac.advised', { peis: e.data.peis }, { by: 'evacuation', cause: e, text: `Intensity ${e.data.peis}: people should leave buildings for open spaces once the shaking stops ("evacuate" walks them there)` }); }, 'evacuation');

  // ---- Learner: every tested and every measured fix
  bus.on('fix.outcome', e => { const d = e.data; learner.recordOutcome(d.kind, d.ctx, d.predicted, d.realised); bus.emit('learned', { kind: d.kind, ctx: d.ctx, prior: learner.prior(d.kind, d.ctx), trust: learner.trust(d.kind) }, { by: 'learner', cause: e, text: `Learned: ${FIX_NAMES[d.kind] || d.kind} at a ${d.ctx.split('|').join(', ')}: predicted ${Math.round(d.predicted * 100)}%, measured ${Math.round(d.realised * 100)}%` }); }, 'learner');

  // ---- live traffic and crowds, called on every stats message (about every 0.5 s of real time)
  A.tick = (stats, crowd, t) => {
    // queues that last 20 s or more become hotspots
    A.t = t; const byIdx = new Map(stats.map(s => [s.idx, s]));
    const hot = findHotspot(stats); if (hot) { const k = hot.idx, s0 = A.hotSince.get(k) ?? t; if (!A.hotSince.has(k)) A.hotHist = []; A.hotSince.set(k, s0); A.hotHist.push(hot.queue); for (const key of A.hotSince.keys()) if (key !== k) A.hotSince.delete(key);
      if (t - s0 >= 20 && !A.busy && t - A.lastDoctor > 90 && A.autopilot) { A.lastDoctor = t; A.hotSince.delete(k); const pre = A.hotHist.reduce((a, b) => a + b, 0) / A.hotHist.length; const e = bus.emit('traffic.hotspot', { idx: k, name: hot.name || 'link ' + k, standing: hot.queue, stuck: hot.stuck || 0, for: Math.round(t - s0) }, { by: 'traffic watcher', text: `Queue on ${hot.name || 'a street'} for ${Math.round(t - s0)} s (${hot.queue} standing)` }); A.pending.push({ e, hot, t, pre }); } }
    else A.hotSince.clear();
    // outcome of applied fixes: queue on the focus links before vs a minute after
    // (the queue on the hotspot itself: averaged over the 20 s it was watched before the fix, and over 50–60 s after)
    if (A.watch) { const W = A.watch, q = W.focus.reduce((a, l) => a + (byIdx.get(l)?.queue || 0), 0); if (t >= W.t0 + 50) W.post.push(q);
      if (t >= W.t0 + 60 && W.post.length) { const mean = a => a.reduce((x, y) => x + y, 0) / a.length, pre = Math.max(1, W.pre), post = mean(W.post), realised = (post - pre) / pre;
        bus.emit('fix.outcome', { id: W.id, kind: W.kind, ctx: W.ctx, predicted: W.predicted, realised: Math.round(realised * 100) / 100, pre: r1(pre), post: r1(post) }, { by: 'outcome', cause: W.cause, text: `A minute after "${W.label}": vehicles standing on the street ${r1(pre)} → ${r1(post)} (${realised > 0 ? '+' : ''}${Math.round(realised * 100)}%, measured on the live street)` });
        A.watch = null; } }
    // crowds
    const c = crowd && crowd[0]; if (c && c.n >= 8 && t - A.lastCrowd > 30) { A.lastCrowd = t; const next = world.shelters.map(s => ({ s, d: Math.hypot(s[0] - c.x, s[1] - c.z) })).sort((a, b) => a.d - b.d)[1];
      bus.emit('crowd.dense', { x: c.x, z: c.z, n: c.n, next: next && next.s[2] }, { by: 'evacuation', text: `${c.n} people in 10 m at ${c.x}, ${c.z}${next ? `; send the next wave to ${next.s[2].replace(/ \(.*/, '')} (${Math.round(next.d)} m)` : ''}` }); }
  };

  // ---- the Traffic Doctor: on autopilot for lasting queues, or when the person asks ("fix bottleneck")
  A.runDoctor = job => {
    const state = getState(); if (!state || A.busy) return null; A.busy = true;
    try { const d = diagnose({ world, router, demand, state, capacity, stats: getStats(), seconds, learner, hot: job.hot });
      const ev = bus.emit('fix.tested', { hot: d.hot.name, ctx: d.ctx, tested: d.tested.map(t => ({ id: t.id, label: t.label, pct: Math.round(t.delayChange * 100) })), skipped: d.skipped.map(s => s.label) }, { by: 'traffic doctor', cause: job.e,
        text: d.tested.length ? `Tested ${d.tested.length} fix${d.tested.length > 1 ? 'es' : ''} from the live street: ${d.tested.map(t => `${FIX_NAMES[Learner.kind(t.id)]} ${t.delayChange > 0 ? '+' : ''}${Math.round(t.delayChange * 100)}%`).join(', ')}${d.skipped.length ? `; skipped ${d.skipped.length} that never helped at places like this` : ''}` : 'Nothing worth testing here' });
      const best = d.recommended[0];
      if (best) { actions.applyIntervention(best.id); const ap = bus.emit('fix.applied', { id: best.id, label: best.label, predicted: r1(best.delayChange) }, { by: 'traffic doctor', cause: ev, text: `Applied: ${best.label} (What-If ${Math.round(best.delayChange * 100)}%)` });
        A.watch = { id: best.id, label: best.label, kind: Learner.kind(best.id), ctx: d.ctx, predicted: best.delayChange, focus: [job.hot.idx], t0: A.t ?? 0, pre: job.pre ?? job.hot.queue, post: [], cause: ap }; }
      else bus.emit('fix.none', {}, { by: 'traffic doctor', cause: ev, text: 'No fix cleared the 10% bar; nothing applied' });
      return { d, best };
    } finally { A.busy = false; }
  };
  A.runPending = () => { const job = A.pending.shift(); return job ? !!A.runDoctor(job) : false; };
  A.doctorNow = cause => { const hot = findHotspot(getStats()); if (!hot) return { d: null }; return A.runDoctor({ e: cause, hot, pre: hot.queue }) || { d: null, busy: true }; };
  return A;
}
