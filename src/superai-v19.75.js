/* ==================================================================================================
   v19.75 · SuperAI: one mind per person, one simulation clock, messages that do not depend on the camera
   --------------------------------------------------------------------------------------------------
   1. CLOCK. saiDt(dt) is the single source of simulation time: it is 0 while the simulation is paused
      (Space) or the tab is hidden. The earthquake timeline (DS.eq.t), every school's drill and the
      SuperAI crossing all advance from it, so pausing or switching tabs keeps them in step.
      Minds think on a fixed 10 Hz tick (an accumulator), so the result does not depend on the frame rate.
   2. ALL SCHOOLS FOLLOW THE EARTHQUAKE. When an earthquake starts (from any button, the chat, or the
      scenario menu), each of the 74 schools gets its own intensity (dsI at its gate), its learners on
      campus at that hour, and the DepEd/CDRRMO sequence on the quake clock: drop, cover and hold while
      the ground shakes → teachers check the way out → evacuate to the open area → head count →
      report to CDRRMO by radio → resume (light shaking), inspect, hand over to fetchers (intensity V+),
      or go inland (strong offshore quake near the shore). Aftershocks send every school back to drop,
      cover and hold together. The school panel's rules get the intensity (SC67.hz.eq), and the 3D
      model campus, if open, runs on the same clock.
   3. SUPERAI CROSSING. A lab at a school gate: a student, a jeepney driver and a cyclist, each with
      its own mind (perception with occlusion → messages → leases → movement checks → decision
      history). Messages carry intent; Hiligaynon/English text is chosen only when drawn.
   4. TESTS. SuperAI.test() runs the crossing cases headless and checks they come out the same at
      any frame rate, paused, at 4×, and with the camera anywhere.
   ================================================================================================== */
function saiDt(dt) { try { if (typeof SIM !== 'undefined' && !SIM.on) return 0; if (typeof document !== 'undefined' && document.hidden) return 0; } catch (e) { } return dt; }
const SuperAI = (() => {
  /* ------------------------------------------------------------------ seeded randomness */
  const hash3 = (seed, key, tick) => { let a = (seed ^ Math.imul((key | 0) + 1, 0x9e3779b1) ^ Math.imul((tick | 0) + 1, 0x85ebca6b)) >>> 0;
    a = Math.imul(a ^ (a >>> 15), a | 1); a ^= a + Math.imul(a ^ (a >>> 7), a | 61); return ((a ^ (a >>> 14)) >>> 0) / 4294967296; };
  const clampN = (v, a, b) => v < a ? a : v > b ? b : v;

  /* ------------------------------------------------------------------ the live clock */
  const clock = { now: 0, tick: 0, stepDt: 0.1, acc: 0, seed: 197401 };
  function advance(C, dt, onTick) { C.acc += dt; let n = 0; while (C.acc >= C.stepDt - 1e-9 && n < 40) { C.acc -= C.stepDt; C.tick++; C.now = Math.round(C.tick * C.stepDt * 1000) / 1000; onTick(); n++; } if (n >= 40) C.acc = 0; return n; }

  /* ------------------------------------------------------------------ the words (only used for drawing) */
  const SAY = {
    ASK_CROSS: ['Manong, tabok lang ko!', 'Sir, may I cross?'], OFFER_YIELD: ['Sige, hulat ko. Tabok na.', "I'll wait. Go ahead."], EXTEND: ['Sige, isa pa. Hulat ko.', "One more? I'll keep waiting."],
    DECLINE: ['Indi ko ka-preno, hulat anay!', "Can't stop in time, wait!"], DECLINE_ENF: ['Ginapalakat kami sang enforcer.', 'The enforcer is waving us on.'], DECLINE_EMS: ['May ambulansya, hulat anay!', 'Ambulance coming, wait!'],
    WARN_OCCUPIED: ['Hulat! Ari pa ko sa kilid sang jeep!', "Wait, I'm still beside the jeep!"], HOLD_OFF: ['Hulat anay, may bike pa.', 'Wait, there is still a bike.'],
    ACCEPT: ['Salamat, Manong!', 'Thanks, crossing now.'], RELEASE: ['Salamat! Lakat na kamo.', 'Thanks! You can go.'], CANCEL: ['Indi na ko makahulat, pasensya.', "Can't hold any longer, sorry."],
    CANCEL_EMS: ['Tabi anay! May ambulansya!', 'Pull aside! Ambulance!'], CANCEL_ENF: ['Ginapalakat ko sang enforcer.', 'The enforcer is waving me on.'], SIREN: ['WIU-WIU-WIU!', '(siren)'],
    DIRECT_GO: ['Sige, lakat ang jeep!', 'Jeep, move along!'], DIRECT_WAIT: ['Hulat anay, estudyante!', 'Student, wait!'], DIRECT_CLEAR: ['Sige, tabok na!', 'Go ahead, cross now!'] };
  const ROLE_COL = { STUDENT: '#1971c2', DRIVER: '#5f3dc4', CYCLIST: '#2b8a3e', EMERGENCY: '#c92a2a', ENFORCER: '#0b4f8a' };

  /* ==================================================================================================
     THE CROSSING WORLD (a school gate, in metres: x along the road, z across it)
       curb z<0 · jeep lane 0..3.2 · bike lane 3.2..4.8 · opposite lane 4.8..8 · far curb z>8
       crosswalk x -1.5..1.5 · stop line x = -4 · vehicles in the near lanes drive toward +x
     ================================================================================================== */
  const G = { CW0: -1.5, CW1: 1.5, STOP: -4, LANES: { JEEP: [0, 3.2], BIKE: [3.2, 4.8], OPP: [4.8, 8] }, FAR: 8.8, CURB: -0.6 };
  const laneOf = z => z < 0 ? null : z < 3.2 ? 'JEEP' : z < 4.8 ? 'BIKE' : z < 8 ? 'OPP' : null;

  function makeWorld(o) {
    o = Object.assign({ seed: 197401, mu: 0.85, rain: 0, jeepV: 30 / 3.6, jeepX: -25, patience: 8, bike: true, bikeX: -22, bikeV: 4.5, bikeAt: 0, bikeStall: 0,
      enforcerAt: -1, enforcerFor: 6, emsAt: -1, student2At: -1, studentCaution: null, maxT: 60 }, o || {});
    const W = { o, C: { now: 0, tick: 0, stepDt: 0.1, acc: 0 }, seed: o.seed >>> 0, agents: [], msgs: [], seq: 1, lseq: 1, leases: new Map(), metrics: { minGap: 99, conflicts: 0, crossedAt: {}, releasedAt: {}, resumeAt: null, expiredAt: null }, grid: new Map(), events: [], done: false, env: { mu: o.mu, rain: o.rain, enforcer: null, walkSignal: 'NONE' } };
    W.rand = (key, salt) => hash3(W.seed ^ (salt | 0), key, 0);
    W.add = a => { a.numId = W.agents.length + 1; a.inbox = []; a.history = []; a.seen = new Set(); a.leases = new Map(); a.perceived = []; a.lod = 1; a.nextThink = 0; a.acc = 0; a.px = a.x; a.pz = a.z; a.v = a.v || 0; a.last = null; a.active = a.active !== false; W.agents.push(a); return a; };
    const r = k => W.rand(k, 77);
    W.add({ id: 'stu_1', role: 'STUDENT', name: 'Kyla', x: 0, z: G.CURB, state: 'APPROACH_CURB', len: 0.5, wid: 0.5, h: 1.5, traits: { caution: o.studentCaution != null ? o.studentCaution : 0.65 + 0.25 * r(1), trust: 0.6 + 0.2 * r(2), urgency: 0.4 + 0.3 * r(3) }, dest: 'the school gate across the road' });
    W.add({ id: 'drv_jeep_1', role: 'DRIVER', name: 'Manong Ramil', kind: 'jeep', x: o.jeepX, z: 1.6, v: o.jeepV, vmax: o.jeepV, dir: 1, len: 6.5, wid: 2.6, h: 2.4, state: 'CRUISE', traits: { patience: o.patience, tReact: 0.65, maxDecel: 4.2, accel: 1.4 } });
    if (o.bike) W.add({ id: 'bik_1', role: 'CYCLIST', name: 'Jerome', x: o.bikeX, z: 4.0, v: o.bikeV, vmax: o.bikeV, dir: 1, len: 1.8, wid: 0.6, h: 1.7, state: 'RIDE_LANE', active: o.bikeAt <= 0, spawnAt: o.bikeAt, stallFor: o.bikeStall, traits: { caution: 0.7, accel: 1.0, maxDecel: 3.0 } });
    if (o.emsAt >= 0) W.add({ id: 'ems_1', role: 'EMERGENCY', name: 'the ambulance', x: 75, z: 6.4, v: 11, vmax: 11, dir: -1, len: 6, wid: 2.3, h: 2.6, state: 'RESPOND', active: false, spawnAt: o.emsAt, traits: { accel: 2, maxDecel: 5 } });
    if (o.student2At >= 0) W.add({ id: 'stu_2', role: 'STUDENT', name: 'Paolo', x: 0.8, z: -1.6, state: 'WALK_TO_CURB', active: false, spawnAfterCross: o.student2At, len: 0.5, wid: 0.5, h: 1.5, traits: { caution: 0.7, trust: 0.65, urgency: 0.5 }, dest: 'the school gate across the road' });
    if (o.enforcerAt >= 0) W.add({ id: 'enf_1', role: 'ENFORCER', name: 'Enforcer Dela Cruz', x: -2.5, z: -1.6, state: 'WATCH', len: 0.5, wid: 0.5, h: 1.7, traits: {} });
    return W; }

  /* ---------------- geometry: line of sight against tall vehicles (2D segment vs rectangle) */
  function segHitsRect(ax, az, bx, bz, x0, z0, x1, z1) { let t0 = 0, t1 = 1; const dx = bx - ax, dz = bz - az;
    const clip = (p, q) => { if (Math.abs(p) < 1e-12) return q >= 0; const t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } return true; };
    return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dz, az - z0) && clip(dz, z1 - az) && t0 <= t1; }
  function rectOf(a) { return [a.x - a.len / 2, a.z - a.wid / 2, a.x + a.len / 2, a.z + a.wid / 2]; }
  function losClear(W, ax, az, bx, bz, ignore) { for (const v of W.agents) { if (!v.active || v.h < 1.5 || v.len < 3 || ignore.indexOf(v) >= 0) continue; const R = rectOf(v); if (segHitsRect(ax, az, bx, bz, R[0], R[1], R[2], R[3])) return false; } return true; }
  const front = a => a.x + a.dir * a.len / 2, rear = a => a.x - a.dir * a.len / 2;
  function ttcCross(a) { // seconds until this vehicle reaches the crosswalk; Infinity if stopped or past it
    if (a.dir > 0) { if (rear(a) > G.CW1 + 0.3) return Infinity; const d = G.CW0 - front(a); if (d <= 0) return 0; return a.v > 0.2 ? d / a.v : Infinity; }
    if (rear(a) < G.CW0 - 0.3) return Infinity; const d = front(a) - G.CW1; if (d <= 0) return 0; return a.v > 0.2 ? d / a.v : Infinity; }

  /* ---------------- the message bus (channels with reach; no camera anywhere) */
  function send(W, from, intent, o) { o = o || {}; const ch = o.channel || 'VOICE', wet = clampN((W.env.rain || 0) / 30, 0, 1);
    const range = ch === 'SIREN' ? 90 : ch === 'AUTHORITY' ? 45 : ch === 'VISUAL' ? 32 : 15 * (1 - 0.4 * wet);
    const m = { msgId: W.seq++, leaseId: o.leaseId || null, fromId: from.id, fromRole: from.role, toIds: o.to || null, channel: ch, intent, x: from.x, z: from.z, tSent: W.C.now, tExpires: W.C.now + (o.ttl || 3.5), key: o.key || intent, deliveredTo: [] };
    for (const t of W.agents) { if (t === from || !t.active) continue; if (m.toIds && m.toIds.indexOf(t.id) < 0) continue; if (o.toRole && t.role !== o.toRole) continue;
      if (Math.hypot(t.x - m.x, t.z - m.z) > range) continue;
      if (ch === 'VISUAL' && !losClear(W, m.x, m.z, t.x, t.z, [from, t])) continue;
      t.inbox.push(m); t.lod = 2; t.nextThink = W.C.tick; m.deliveredTo.push(t.id); }   // an interrupt: the hearer thinks on this tick
    W.msgs.push(m); if (W.msgs.length > 80) W.msgs.shift(); return m; }
  const heardOf = (a, now) => a.inbox.filter(m => m.tExpires > now);

  /* ---------------- decisions: what I saw → what I heard → what I chose → why */
  function decide(W, a, saw, heard, chose, why, extra) { const k = chose + '|' + why; if (a.last === k) return null; a.last = k;
    const rec = Object.assign({ t: Math.round(W.C.now * 10) / 10, saw: saw.slice(0, 5), heard: heard.slice(0, 5), chose, why, outcome: 'pending' }, extra || {}); a.history.push(rec); if (a.history.length > 14) a.history.shift(); return rec; }
  function outcome(a, txt) { for (let i = a.history.length - 1; i >= 0; i--) if (a.history[i].outcome === 'pending') { a.history[i].outcome = txt; } }

  /* ---------------- perception: only what this person can see (occlusion is UNKNOWN, not clear) */
  function perceive(W, a) { const out = [];
    for (const b of W.agents) { if (b === a || !b.active) continue; const d = Math.hypot(b.x - a.x, b.z - a.z); if (d > (b.role === 'EMERGENCY' ? 90 : 40)) continue;
      const vis = b.role === 'EMERGENCY' && d < 90 ? 'DIRECT' : losClear(W, a.x, a.z, b.x, b.z, [a, b]) ? 'DIRECT' : 'OCCLUDED';
      if (vis === 'OCCLUDED') continue;   // nothing is known about it
      out.push({ ref: b, id: b.id, role: b.role, dir: b.dir || 0, x: b.x, z: b.z, v: b.v, acc: b.acc || 0, lane: laneOf(b.z), state: b.state, dist: d, ttc: b.dir ? ttcCross(b) : Infinity, visibility: vis }); }
    a.perceived = out; return out; }
  const sawTxt = p => p.role.toLowerCase() + '(' + p.visibility.toLowerCase() + (p.dir === 0 ? '' : isFinite(p.ttc) ? ', ttc ' + p.ttc.toFixed(1) + ' s' : p.v < 0.2 ? ', stopped' : ', passing') + ')';
  const stopDist = (v, mu, tR, aMax) => { const a = Math.max(1.2, aMax * mu); return v * tR + v * v / (2 * a); };

  /* ---------------- the student */
  function thinkStudent(W, a) { const now = W.C.now, P = perceive(W, a), H = heardOf(a, now), saw = P.map(sawTxt), heard = H.map(m => m.fromRole.toLowerCase() + ':' + m.intent);
    if (a.state === 'WALK_TO_CURB' || a.state === 'DONE') return;
    const ems = P.find(p => p.role === 'EMERGENCY' && p.dist < 45 && (p.ref.x - a.x) * p.ref.dir < 4) || (H.find(m => m.intent === 'SIREN') && !P.some(p => p.role === 'EMERGENCY'));
    if (ems) { if (a.z < 0) { if (a.state !== 'ABORT_EMERGENCY') { for (const L of a.leases.values()) send(W, a, 'CANCEL', { to: [L.holderId], leaseId: L.leaseId }); a.leases.clear(); a.asked = null; } a.state = 'ABORT_EMERGENCY'; a.wantZ = G.CURB; decide(W, a, saw, heard, 'ABORT_EMERGENCY', 'Emergency vehicle approaching: stay on the curb'); return; }
      if (a.state !== 'DONE') { a.state = 'CLEAR_FAST'; decide(W, a, saw, heard, 'CLEAR_FAST', 'Siren while in the road: hurry to the far side'); return; } }
    if (a.state === 'ABORT_EMERGENCY') { a.state = 'APPROACH_CURB'; }
    // lane status, one by one (the per-lane quorum)
    for (const m of H) { if (a.seen.has(m.msgId)) continue; a.seen.add(m.msgId);
      if ((m.intent === 'OFFER_YIELD' || m.intent === 'EXTEND') && (!m.toIds || m.toIds.indexOf(a.id) >= 0)) a.leases.set(m.leaseId, { leaseId: m.leaseId, holderId: m.fromId, tExpires: m.tExpires, cancelled: false });
      if (m.intent === 'CANCEL' || m.intent === 'CANCEL_EMS' || m.intent === 'CANCEL_ENF') { const L = a.leases.get(m.leaseId); if (L) L.cancelled = true; a.asked = null; }
      if (m.intent === 'DECLINE') { a.declinedBy = m.fromId; a.asked = null; } }
    const leaseNow = [...a.leases.values()].find(L => !L.cancelled && (L.tExpires > now || P.some(p => p.id === L.holderId && p.v < 0.3)));   // a promise lasts until the driver cancels it, or drives off
    const st = { JEEP: 'CLEAR', BIKE: 'CLEAR', OPP: 'CLEAR' }, margin = 3.5 + (1 - a.traits.trust) * 1.5;
    for (const p of P) { if (!p.ref.dir || p.role === 'STUDENT') continue; const ln = p.lane; if (!ln) continue;
      if (p.role === 'DRIVER' && ln === 'JEEP') { const mine = leaseNow && leaseNow.holderId === p.id;
        if (mine) st.JEEP = p.v < 1.0 || a.traits.caution < 0.4 ? 'YIELDED_LEASE' : 'STOPPING_LEASE';
        else if (p.ttc === 0 || p.ttc < margin) st.JEEP = 'MOVING'; else if (isFinite(p.ttc) && p.v > 0.2) st.JEEP = st.JEEP === 'CLEAR' ? 'CLEAR_BY_TTC' : st.JEEP;
        else if (!isFinite(p.ttc) && p.v < 0.2 && front(p.ref) < G.CW0 && st.JEEP === 'CLEAR') st.JEEP = 'STOPPED_NO_LEASE'; continue; }
      const blocked = p.ttc === 0 || p.ttc < margin || (p.v < 0.3 && front(p.ref) > G.CW0 - 0.2 && rear(p.ref) < G.CW1 + 0.3 && p.ref.dir > 0) || (p.v < 0.3 && p.ref.dir < 0 && front(p.ref) < G.CW1 + 1 && rear(p.ref) > G.CW0 - 0.3);
      if (blocked) st[ln] = 'OCCUPIED'; }
    if (st.JEEP === 'STOPPED_NO_LEASE') st.JEEP = 'MOVING';   // stopped without a promise could go any time
    if (H.some(m => m.intent === 'WARN_OCCUPIED' && !P.some(p => p.id === m.fromId && rear(p.ref) > G.CW1)) && st.BIKE === 'CLEAR') st.BIKE = 'OCCUPIED';   // a warning counts until I see that rider past
    if (st.BIKE === 'CLEAR' && !losClear(W, a.x, a.z, -14, 4.0, [a])) st.BIKE = 'UNKNOWN';   // the bike lane upstream is hidden (by the jeep)
    if (st.JEEP === 'CLEAR' && !losClear(W, a.x, a.z, -18, 1.6, [a])) st.JEEP = 'UNKNOWN';
    const enfWait = H.find(m => m.intent === 'DIRECT_WAIT'), enfClear = H.find(m => m.intent === 'DIRECT_CLEAR');
    const xtra = { lanes: Object.assign({}, st) };
    if (a.state === 'APPROACH_CURB') { a.state = 'REQUEST_CROSS'; a.asked = now; send(W, a, 'ASK_CROSS', { channel: 'VISUAL', ttl: 4, key: 'ASK_CROSS' }); send(W, a, 'ASK_CROSS', { channel: 'VOICE', ttl: 4, key: 'ASK_CROSS' }); decide(W, a, saw, heard, 'REQUEST_CROSS', 'At the school curb: asking the traffic coming', xtra); return; }
    if (a.state === 'CROSSING' || a.state === 'CLEAR_FAST') { // in the road: keep going, release the lane behind
      for (const L of a.leases.values()) if (!L.released && a.z > G.LANES.JEEP[1] + 1.2) { L.released = true; send(W, a, 'RELEASE', { to: [L.holderId], leaseId: L.leaseId, key: 'RELEASE' }); W.metrics.releasedAt[a.id] = now; decide(W, a, saw, heard, 'RELEASE', 'Out of the jeep lane (+1.2 m): telling the driver to go', xtra); }
      const nl = laneOf(a.z + 0.6); if (nl && nl !== laneOf(a.z) && (st[nl] === 'OCCUPIED' || st[nl] === 'MOVING')) { a.hold = true; decide(W, a, saw, heard, 'HOLD_IN_ROAD', 'Next lane (' + nl.toLowerCase() + ') is not clear: waiting at the lane line', xtra); } else a.hold = false;
      return; }
    if (enfWait && !enfClear) { a.state = 'HOLD_WAIT'; a.wantZ = G.CURB; decide(W, a, saw, heard, 'WAIT_CURB', 'Traffic enforcer signals pedestrians to wait', xtra); return; }
    const jeepOk = st.JEEP === 'CLEAR' || st.JEEP === 'CLEAR_BY_TTC' || st.JEEP === 'YIELDED_LEASE', bikeOk = st.BIKE === 'CLEAR', oppOk = st.OPP === 'CLEAR';
    if (jeepOk && bikeOk && oppOk) { a.state = 'CROSSING'; a.hold = false; if (leaseNow) send(W, a, 'ACCEPT', { to: [leaseNow.holderId], leaseId: leaseNow.leaseId, key: 'ACCEPT' });
      decide(W, a, saw, heard, 'CROSS', leaseNow ? 'Jeep stopped for me and the bike lane is clear' : 'Every lane clear by time-to-collision (≥ ' + margin.toFixed(1) + ' s)', xtra); W.metrics.crossedAt[a.id] = now; return; }
    if (st.JEEP === 'YIELDED_LEASE' && st.BIKE === 'UNKNOWN' && oppOk) { if (a.traits.caution >= 0.5) { a.state = 'PEEK'; a.wantZ = 2.9; decide(W, a, saw, heard, 'PEEK', 'Bike lane hidden behind the stopped jeep: creeping to its front corner to look', xtra); return; }
      a.state = 'CROSSING'; decide(W, a, saw, heard, 'CROSS_GAMBLE', 'Impatient: crossing although the bike lane is hidden', xtra); W.metrics.crossedAt[a.id] = now; return; }
    const why = (st.JEEP === 'YIELDED_LEASE' || st.JEEP === 'STOPPING_LEASE') && !bikeOk ? (st.BIKE === 'UNKNOWN' ? 'The jeep is stopping, but the bike lane is hidden behind it' : 'The jeep is stopping, but the bike lane is still occupied')
      : st.JEEP === 'STOPPING_LEASE' ? 'The jeep promised to wait and is still braking' : !oppOk ? 'Traffic in the opposite lane' : a.declinedBy ? 'The jeep said it cannot stop: waiting for it to pass' : st.JEEP === 'UNKNOWN' ? 'Cannot see the jeep lane' : 'A vehicle in the jeep lane is too close (TTC < ' + margin.toFixed(1) + ' s)';
    const act = a.z > 0.2 ? 'STEP_BACK' : 'WAIT_CURB'; a.state = 'HOLD_WAIT'; a.wantZ = G.CURB;   // a peek that finds the bike lane busy steps back to the curb
    if ((st.JEEP === 'YIELDED_LEASE' || st.JEEP === 'STOPPING_LEASE') && st.BIKE === 'OCCUPIED' && !a.saidHold) { a.saidHold = true; send(W, a, 'HOLD_OFF', { leaseId: leaseNow && leaseNow.leaseId, key: 'HOLD_OFF' }); }
    decide(W, a, saw, heard, act, why, xtra);
    if (!leaseNow && (a.asked == null || now - a.asked > 4) && a.z < 0) { a.asked = now; a.saidHold = false; send(W, a, 'ASK_CROSS', { channel: 'VISUAL', ttl: 4 }); send(W, a, 'ASK_CROSS', { channel: 'VOICE', ttl: 4 }); } }

  /* ---------------- the driver */
  function thinkDriver(W, a) { const now = W.C.now, P = perceive(W, a), H = heardOf(a, now), saw = P.map(sawTxt), heard = H.map(m => m.fromRole.toLowerCase() + ':' + m.intent), env = W.env;
    const dLine = G.STOP - front(a), dStop = stopDist(a.v, env.mu, a.traits.tReact, a.traits.maxDecel), L = [...a.leases.values()][0];
    const ems = P.find(p => p.role === 'EMERGENCY' && p.dist < 45 && (p.ref.x - a.x) * p.ref.dir < 4), enfGo = H.find(m => m.intent === 'DIRECT_GO');
    const pedInLane = W.agents.some(s => s.role === 'STUDENT' && s.active && s.z > G.LANES.JEEP[0] - 0.3 && s.z < G.LANES.JEEP[1] + 1.2 && s.x > G.CW0 - 1 && s.x < G.CW1 + 1);   // the lane plus the release buffer
    const xtra = { dStop: +dStop.toFixed(1), dLine: +dLine.toFixed(1) };
    if (ems && a.state !== 'YIELD_EMERGENCY') { if (L) { send(W, a, 'CANCEL_EMS', { to: L.parties.slice(), leaseId: L.leaseId }); a.leases.clear(); W.leases.delete(L.leaseId); }
      a.state = 'YIELD_EMERGENCY'; decide(W, a, saw, heard, 'YIELD_EMERGENCY', 'Siren: lease cancelled, pulling aside and stopping', xtra); return; }
    if (a.state === 'YIELD_EMERGENCY') { if (ems) return; a.state = 'CRUISE'; decide(W, a, saw, heard, 'RESUME', 'Ambulance has passed', xtra); }
    if (enfGo && L && !pedInLane) { send(W, a, 'CANCEL_ENF', { to: L.parties.slice(), leaseId: L.leaseId }); a.leases.clear(); W.leases.delete(L.leaseId); a.state = 'PROCEED'; decide(W, a, ['enforcer:GO'].concat(saw), heard, 'PROCEED', 'Traffic enforcer directed my lane to move: lease cancelled', xtra); return; }
    // requests
    for (const m of H) { if (m.intent !== 'ASK_CROSS' || a.seen.has('ask' + m.msgId)) continue; a.seen.add('ask' + m.msgId);
      const dup = H.find(q => q !== m && q.intent === 'ASK_CROSS' && q.fromId === m.fromId && q.tSent === m.tSent && q.msgId < m.msgId); if (dup) continue;   // the same ask on two channels
      if (front(a) > G.CW0) continue;   // already at the crossing: nothing to promise
      const cur = [...a.leases.values()][0];
      if (cur) { if (cur.parties.indexOf(m.fromId) >= 0) continue; const budget = (cur.tHold != null ? cur.tHold : now) + cur.patience * 1.6 - now; if (budget > 3) { cur.parties.push(m.fromId); cur.tExpires = Math.max(cur.tExpires, now + 7); send(W, a, 'EXTEND', { to: [m.fromId], leaseId: cur.leaseId, ttl: cur.tExpires - now, key: 'EXTEND' }); decide(W, a, saw, ['student:ASK_CROSS'], 'EXTEND_LEASE', 'Second student asked; still within my patience, holding longer', xtra); }
        else { send(W, a, 'DECLINE', { to: [m.fromId], key: 'CANCEL' }); decide(W, a, saw, ['student:ASK_CROSS'], 'DECLINE', 'Held long enough already; will go after the first student', xtra); } continue; }
      if (a.noOfferUntil > now) { send(W, a, 'DECLINE', { to: [m.fromId], key: 'CANCEL' }); decide(W, a, saw, ['student:ASK_CROSS'], 'DECLINE_PROCEED', 'I just waited my full patience here: going first this time', xtra); continue; }
      if (enfGo) { send(W, a, 'DECLINE', { to: [m.fromId], key: 'DECLINE_ENF' }); decide(W, a, ['enforcer:GO'].concat(saw), ['student:ASK_CROSS'], 'DECLINE_PROCEED', 'Traffic enforcer directed my lane to move', xtra); continue; }
      if (dStop <= dLine) { const tStop = a.v > 0.1 ? 2 * Math.max(0.1, dLine) / a.v : 0, id = 'L' + (W.lseq++) + '_' + a.id, lz = { leaseId: id, holderId: a.id, parties: [m.fromId], zone: 'school_gate', t0: now, patience: a.traits.patience, tExpires: now + tStop + a.traits.patience, released: [] };
        W.leases.set(id, lz); a.leases.set(id, lz); a.state = 'BRAKE_TO_LINE'; send(W, a, 'OFFER_YIELD', { to: [m.fromId], leaseId: id, ttl: lz.tExpires - now, channel: 'VOICE', key: 'OFFER_YIELD' }); send(W, a, 'OFFER_YIELD', { to: [m.fromId], leaseId: id, ttl: lz.tExpires - now, channel: 'VISUAL', key: 'OFFER_YIELD' });
        decide(W, a, ['student(direct, at curb)', 'dLine ' + dLine.toFixed(1) + ' m', 'dStop ' + dStop.toFixed(1) + ' m (μ ' + env.mu.toFixed(2) + ')'], ['student:ASK_CROSS'], 'OFFER_YIELD', 'Room to stop before the school crossing: I will wait', Object.assign({ leaseId: id }, xtra)); }
      else { send(W, a, 'DECLINE', { to: [m.fromId], key: 'DECLINE' }); a.state = 'PROCEED'; decide(W, a, ['student(direct, at curb)', 'dLine ' + dLine.toFixed(1) + ' m', 'dStop ' + dStop.toFixed(1) + ' m (μ ' + env.mu.toFixed(2) + ')'], ['student:ASK_CROSS'], 'DECLINE_PROCEED', 'Stopping distance is longer than the room to the stop line' + (env.mu < 0.6 ? ' on the wet road' : ''), xtra); } }
    const Lz = [...a.leases.values()][0];
    if (Lz) { Lz.accepted = Lz.accepted || []; for (const m of H) { if (m.leaseId !== Lz.leaseId) continue; if ((m.intent === 'RELEASE' || m.intent === 'CANCEL') && Lz.released.indexOf(m.fromId) < 0) Lz.released.push(m.fromId); if (m.intent === 'ACCEPT' && Lz.accepted.indexOf(m.fromId) < 0) Lz.accepted.push(m.fromId); }
      const crossing = Lz.accepted.some(p => Lz.released.indexOf(p) < 0);
      if (Lz.parties.every(p => Lz.released.indexOf(p) >= 0) && !pedInLane) { a.leases.clear(); W.leases.delete(Lz.leaseId); a.state = 'RESUME'; W.metrics.resumeAt = now; outcome(a, 'kept the promise'); decide(W, a, saw, heard, 'RESUME', 'Every student released the lease: driving on', xtra); return; }
      if (now >= Lz.tExpires) { if (pedInLane || (crossing && now < Lz.tExpires + 15)) { decide(W, a, saw, heard, 'HOLD_LEASE', crossing ? 'Patience used up, but a student accepted and is crossing: holding until released' : 'Lease expired but a student is in my lane: still holding', xtra); return; }
        send(W, a, 'CANCEL', { to: Lz.parties.slice(), leaseId: Lz.leaseId, key: 'CANCEL' }); a.leases.clear(); W.leases.delete(Lz.leaseId); a.state = 'RESUME'; a.noOfferUntil = now + 8; W.metrics.expiredAt = W.metrics.expiredAt == null ? now : W.metrics.expiredAt; W.metrics.resumeAt = now;
        decide(W, a, saw, heard, 'CANCEL_LEASE', 'Waited ' + Lz.patience.toFixed(1) + ' s past stopping (my patience) and nobody is in the lane: going', xtra); return; }
      if (a.v < 0.05 && a.state === 'BRAKE_TO_LINE') { a.state = 'HOLD_LEASE'; Lz.tHold = now; Lz.tExpires = Math.max(Lz.tExpires, now + Lz.patience); decide(W, a, saw, heard, 'HOLD_LEASE', 'Stopped at the line, holding for the student', xtra); } } }

  /* ---------------- the cyclist */
  function thinkCyclist(W, a) { const now = W.C.now, P = perceive(W, a), H = heardOf(a, now), saw = P.map(sawTxt), heard = H.map(m => m.fromRole.toLowerCase() + ':' + m.intent);
    if (a.state === 'STALLED' || a.state === 'DONE') return;
    const jeep = W.agents.find(j => j.role === 'DRIVER' && j.active), jeepSeen = P.find(p => p.ref === jeep);
    const jeepBraking = jeepSeen && (jeepSeen.acc < -0.8 || jeepSeen.v < 0.3) && Math.abs(jeepSeen.x - a.x) < 15 && front(jeep) < G.CW1;
    const curbHidden = !losClear(W, a.x, a.z, 0, G.CURB, [a]), pedWaiting = P.some(p => p.role === 'STUDENT' && p.z < 3.2);
    const pedInPath = P.some(p => p.role === 'STUDENT' && p.z > G.LANES.BIKE[0] - 0.9 && p.z < G.LANES.BIKE[1] + 0.5 && (p.ref.state === 'CROSSING' || p.ref.state === 'CLEAR_FAST' || p.ref.state === 'HOLD_IN_ROAD'));
    const dCross = G.CW0 - front(a);
    if (rear(a) > G.CW1 + 0.2) { if (a.state !== 'CLEAR_PASS') { a.state = 'CLEAR_PASS'; outcome(a, 'passed without conflict'); decide(W, a, saw, heard, 'CLEAR_PASS', 'Past the crossing'); } return; }
    if (pedInPath && dCross > 0) { a.state = 'STOP_OR_DISMOUNT'; decide(W, a, saw, heard, 'STOP', 'A student is in or entering the bike lane: stopping before the crosswalk'); return; }
    if ((jeepBraking || a.state === 'SLOW_ANTICIPATE') && dCross < 22 && dCross > -2 && (curbHidden || pedWaiting || a.state === 'SLOW_ANTICIPATE')) { if (a.warnT == null || now - a.warnT >= 2) { a.warnT = now; send(W, a, 'WARN_OCCUPIED', { key: 'WARN_OCCUPIED', ttl: 3.5 }); }
      a.state = 'SLOW_ANTICIPATE'; decide(W, a, (curbHidden ? ['curb(occluded)'] : ['student(at curb)']).concat(saw), heard, 'SLOW_AND_WARN', curbHidden ? 'Jeep braking near the school; the curb is hidden: slowing and calling out' : 'Jeep stopping for a student: slowing and calling out'); return; }
    if (a.state === 'STOP_OR_DISMOUNT' && !pedInPath) { a.state = 'SLOW_ANTICIPATE'; decide(W, a, saw, heard, 'GO_SLOW', 'Path clear again: going on slowly'); return; }
    if (a.state === 'RIDE_LANE') decide(W, a, saw, heard, 'FOLLOW_LANE', 'Riding the bike lane'); }

  /* ---------------- the enforcer and the ambulance (scripted triggers, real messages) */
  function thinkEnforcer(W, a) { const o = W.o, now = W.C.now; if (o.enforcerAt < 0) return;
    if (now >= o.enforcerAt && now < o.enforcerAt + o.enforcerFor) { if (a.state !== 'WAVE_GO' || now - (a.lastSay || 0) > 2) { a.lastSay = now; send(W, a, 'DIRECT_GO', { channel: 'AUTHORITY', toRole: 'DRIVER', ttl: 2.5 }); send(W, a, 'DIRECT_WAIT', { channel: 'AUTHORITY', toRole: 'STUDENT', ttl: 2.5 }); }
      if (a.state !== 'WAVE_GO') { a.state = 'WAVE_GO'; decide(W, a, [], [], 'WAVE_GO', 'Queue building behind the jeep: waving the lane on, holding pedestrians'); } return; }
    if (a.state === 'WAVE_GO') { a.state = 'WATCH'; send(W, a, 'DIRECT_CLEAR', { channel: 'AUTHORITY', toRole: 'STUDENT', ttl: 2 }); decide(W, a, [], [], 'RELEASE_PEDESTRIANS', 'Lane cleared: pedestrians may cross when it is safe'); } }
  function thinkEms(W, a) { if (a.lastSiren == null || W.C.now - a.lastSiren >= 1) { a.lastSiren = W.C.now; } else return; send(W, a, 'SIREN', { channel: 'SIREN', ttl: 1.2, key: 'SIREN' }); if (a.state !== 'RESPOND') return; decide(W, a, [], [], 'RESPOND', 'On a call: siren on'); }

  /* ---------------- movement: each action is executed only if the physics and the occupancy allow */
  function moveVehicle(W, a, dt) { const mu = W.env.mu, aMax = a.traits.maxDecel * mu * (a.role === 'EMERGENCY' ? 1.2 : 1), f = front(a);
    let vt = a.vmax, stopAt = null;
    if (a.role === 'DRIVER') { if (a.state === 'BRAKE_TO_LINE' || a.state === 'HOLD_LEASE') stopAt = G.STOP; if (a.state === 'YIELD_EMERGENCY') vt = 0; }
    if (a.role === 'CYCLIST') { if (a.state === 'SLOW_ANTICIPATE') vt = a.vmax * 0.5; if (a.state === 'STOP_OR_DISMOUNT') stopAt = G.CW0 - 0.4;
      if (a.stallFor > 0 && !a.stalled && f > -0.6) { a.stalled = W.C.now; a.state = 'STALLED'; decide(W, a, [], [], 'STALLED', 'Chain slipped: stuck in the bike lane at the crosswalk'); }
      if (a.state === 'STALLED') { if (W.C.now - a.stalled < a.stallFor) { a.v = 0; a.acc = 0; return; } a.state = 'SLOW_ANTICIPATE'; decide(W, a, [], [], 'GO_SLOW', 'Chain fixed: riding on'); } }
    // the occupancy check: never drive into a crosswalk where a person is in this lane (or about to be)
    const ln = laneOf(a.z), band = G.LANES[ln];
    if (band) { const ped = W.agents.some(s => s.role === 'STUDENT' && s.active && s.state !== 'DONE' && s.z > band[0] - 0.25 && s.z < band[1] + 0.4 && s.x > G.CW0 - 1 && s.x < G.CW1 + 1);
      if (ped && (a.dir > 0 ? f < G.CW0 - 0.3 : f > G.CW1 + 0.3)) { const lim = a.dir > 0 ? G.CW0 - 0.8 : G.CW1 + 0.8; stopAt = stopAt == null ? lim : a.dir > 0 ? Math.min(stopAt, lim) : Math.max(stopAt, lim); } }
    let acc;
    if (stopAt != null && (a.dir > 0 ? f <= stopAt + 0.05 : f >= stopAt - 0.05)) { const s = Math.max(0.02, (stopAt - f) * a.dir); acc = -Math.min(aMax * 1.6, (a.v * a.v) / (2 * s)); if (s < 0.15 && a.v < 0.6) { a.v = 0; acc = 0; } }
    else acc = vt > a.v ? Math.min(a.traits.accel, (vt - a.v) / dt) : Math.max(-aMax, (vt - a.v) / dt);
    a.v = Math.max(0, a.v + acc * dt); a.acc = acc; a.x += a.dir * a.v * dt; }
  function moveStudent(W, a, dt) { const sp = a.state === 'CLEAR_FAST' ? 2.2 : 1.3;
    if (a.state === 'WALK_TO_CURB') { a.z = Math.min(G.CURB, a.z + 1.2 * dt); if (a.z >= G.CURB) { a.state = 'APPROACH_CURB'; a.nextThink = W.C.tick; } return; }
    if ((a.state === 'CROSSING' && !a.hold) || a.state === 'CLEAR_FAST') { a.z += sp * dt; if (a.z >= G.FAR) { a.z = G.FAR; a.state = 'DONE'; outcome(a, 'crossed safely'); decide(W, a, [], [], 'ARRIVED', 'Reached ' + a.dest); } return; }
    if (a.wantZ != null && Math.abs(a.z - a.wantZ) > 0.02) a.z += Math.sign(a.wantZ - a.z) * Math.min(1.0 * dt, Math.abs(a.wantZ - a.z)); }

  /* ---------------- one fixed tick */
  function lodOf(a) { if (a.role === 'STUDENT' || a.role === 'ENFORCER') return 2; if (a.leases && a.leases.size) return 2; if (a.inbox.length) return 2; const d = a.dir > 0 ? G.CW0 - front(a) : front(a) - G.CW1; return d < 35 && d > -10 ? 1 : 0; }
  function step(W) { const C = W.C, now = C.now;
    for (const a of W.agents) { if (!a.active && a.spawnAt != null && a.spawnAt >= 0) { const t0 = a.spawnRel === 'offer' ? null : a.spawnAt; if (t0 != null && now >= t0) { a.active = true; a.nextThink = C.tick; } }
      if (!a.active && a.spawnAfterCross != null) { const c = W.metrics.crossedAt.stu_1; if (c != null && now >= c + a.spawnAfterCross) { a.active = true; a.nextThink = C.tick; } } }
    for (const a of W.agents) { if (!a.active) continue; a.inbox = a.inbox.filter(m => m.tExpires > now); a.lod = lodOf(a); const every = a.lod === 2 ? 1 : a.lod === 1 ? 2 : 10; if (C.tick < a.nextThink) continue; a.nextThink = C.tick + every;
      if (a.role === 'STUDENT') thinkStudent(W, a); else if (a.role === 'DRIVER') thinkDriver(W, a); else if (a.role === 'CYCLIST') thinkCyclist(W, a); else if (a.role === 'ENFORCER') thinkEnforcer(W, a); else if (a.role === 'EMERGENCY') thinkEms(W, a); }
    for (const a of W.agents) { if (!a.active) continue; a.px = a.x; a.pz = a.z; if (a.dir) moveVehicle(W, a, C.stepDt); else if (a.role === 'STUDENT') moveStudent(W, a, C.stepDt); }
    // safety metric: closest approach between a person on foot and a vehicle sharing their lane
    for (const s of W.agents) { if (s.role !== 'STUDENT' || !s.active || s.z < 0 || s.state === 'DONE') continue; for (const v of W.agents) { if (!v.dir || !v.active) continue; const R = rectOf(v), dx = Math.max(R[0] - s.x, 0, s.x - R[2]), dz = Math.max(R[1] - s.z, 0, s.z - R[3]), d = Math.hypot(dx, dz); if (d < W.metrics.minGap) W.metrics.minGap = d; if (d < 0.5 && v.v > 0.3) W.metrics.conflicts++; } }
    const studs = W.agents.filter(a => a.role === 'STUDENT'); if (studs.every(s => s.state === 'DONE' || (!s.active && s.spawnAfterCross == null)) && W.agents.filter(a => a.dir && a.active).every(v => rear(v) * v.dir > 4)) W.done = true;
    if (now >= W.o.maxT) W.done = true; if (W.done && W.doneTick == null) W.doneTick = C.tick; }
  function run(W, frames) { // frames: a list of frame dts (0 = paused frame); repeats until done
    let i = 0, guard = 0; while (!W.done && guard++ < 200000) { const dt = frames[i++ % frames.length]; advance(W.C, dt, () => { if (!W.done) step(W); }); } return W; }
  function summary(W) { return W.agents.map(a => ({ id: a.id, hist: a.history.map(h => h.t + ':' + h.chose + ':' + h.why) })); }

  /* ==================================================================================================
     THE TESTS (headless: no camera, no renderer, no performance.now)
     ================================================================================================== */
  function test(verbose) { const R = [], ok = (name, pass, detail) => { R.push({ test: name, pass: !!pass, detail }); };
    const has = (W, id, chose, why) => { const a = W.agents.find(x => x.id === id); return a && a.history.some(h => h.chose === chose && (!why || h.why.indexOf(why) >= 0)); };
    const firstT = (W, id, chose) => { const a = W.agents.find(x => x.id === id), h = a && a.history.find(h => h.chose === chose); return h ? h.t : null; };
    const fixed = [0.1], ragged = [0.016, 0.033, 0, 0, 0.1, 0.05, 0.007, 0, 0.0167], fast = [0.4], viewer = [];
    // T1 camera, pause and speed invariance
    { const A = run(makeWorld({}), fixed), B = run(makeWorld({}), ragged), Cw = makeWorld({}); let i = 0;
      while (!Cw.done && i < 100000) { const dt = fast[0]; advance(Cw.C, dt, () => { if (!Cw.done) step(Cw); }); try { if (typeof camera !== 'undefined') viewer.push(camera.position.x + (typeof mpp === 'function' ? mpp() : 0)); } catch (e) { } i++; }   // a "view" that reads the camera every frame
      const sa = JSON.stringify(summary(A)), sb = JSON.stringify(summary(B)), sc = JSON.stringify(summary(Cw));
      ok('T1 camera / pause / 4× invariance', sa === sb && sb === sc && A.doneTick === B.doneTick && B.doneTick === Cw.doneTick, 'finished on tick ' + A.doneTick + ' / ' + B.doneTick + ' / ' + Cw.doneTick + (sa === sb && sb === sc ? ' · identical decision histories' : ' · histories differ')); }
    // T2 multiple threat: the jeep stops, the bike beside it is still coming
    { const W = run(makeWorld({}), fixed), s = W.agents[0];
      const pass = has(W, 'drv_jeep_1', 'OFFER_YIELD') && has(W, 'bik_1', 'SLOW_AND_WARN') && has(W, 'stu_1', 'WAIT_CURB', 'The jeep is stopping, but the bike lane') && s.state === 'DONE' && firstT(W, 'stu_1', 'CROSS') >= firstT(W, 'bik_1', 'CLEAR_PASS') - 0.2 && has(W, 'stu_1', 'RELEASE') && W.metrics.conflicts === 0;
      ok('T2 multiple-threat hold', pass, 'offer ' + firstT(W, 'drv_jeep_1', 'OFFER_YIELD') + ' s · bike warns ' + firstT(W, 'bik_1', 'SLOW_AND_WARN') + ' s · bike clear ' + firstT(W, 'bik_1', 'CLEAR_PASS') + ' s · student crosses ' + firstT(W, 'stu_1', 'CROSS') + ' s · closest gap ' + W.metrics.minGap.toFixed(2) + ' m'); }
    // T3 wet road: the same jeep cannot promise
    { const W = run(makeWorld({ mu: 0.40, rain: 20 }), fixed);
      ok('T3 wet-road decline', has(W, 'drv_jeep_1', 'DECLINE_PROCEED') && !has(W, 'drv_jeep_1', 'OFFER_YIELD') && W.agents[0].state === 'DONE' && W.metrics.conflicts === 0, 'jeep: ' + (W.agents[1].history[0] || {}).chose + ' · ' + ((W.agents[1].history[0] || {}).why || '') + ' · student crosses ' + firstT(W, 'stu_1', 'CROSS') + ' s'); }
    // T4 lease expiry on the simulation clock (same tick at any frame rate)
    { const mk = () => makeWorld({ patience: 5, bikeStall: 6.5 }), A = run(mk(), fixed), B = run(mk(), ragged), Cw = run(mk(), fast);
      ok('T4 lease expiry, no deadlock', has(A, 'drv_jeep_1', 'CANCEL_LEASE') && A.metrics.expiredAt != null && A.metrics.expiredAt === B.metrics.expiredAt && B.metrics.expiredAt === Cw.metrics.expiredAt && A.agents[0].state === 'DONE' && A.metrics.conflicts === 0,
        'lease expired at ' + A.metrics.expiredAt + ' s (ragged frames ' + B.metrics.expiredAt + ' s, 4× ' + Cw.metrics.expiredAt + ' s) · student crosses ' + firstT(A, 'stu_1', 'CROSS') + ' s'); }
    // T5 a cyclist arrives in the blind spot after the driver has offered
    { const W = makeWorld({ bike: true, bikeAt: 0.9, bikeX: -16 }); run(W, fixed); const s = W.agents[0], warnT = firstT(W, 'bik_1', 'SLOW_AND_WARN'), cross = firstT(W, 'stu_1', 'CROSS'), peek = firstT(W, 'stu_1', 'PEEK');
      ok('T5 late cyclist', warnT != null && s.history.some(h => h.chose === 'WAIT_CURB' && h.t >= warnT) && cross > warnT && s.state === 'DONE' && W.metrics.conflicts === 0 && W.metrics.minGap > 0.5,
        'bike appears 0.9 s · warns ' + warnT + ' s · student peeks ' + peek + ' s · crosses ' + cross + ' s'); }
    // T6 ambulance mid-negotiation
    { const W = run(makeWorld({ emsAt: 1.0 }), fixed);
      ok('T6 emergency override', has(W, 'stu_1', 'ABORT_EMERGENCY') && has(W, 'drv_jeep_1', 'YIELD_EMERGENCY') && W.agents[0].state === 'DONE' && W.metrics.conflicts === 0, 'student aborts ' + firstT(W, 'stu_1', 'ABORT_EMERGENCY') + ' s · jeep yields ' + firstT(W, 'drv_jeep_1', 'YIELD_EMERGENCY') + ' s · student crosses ' + firstT(W, 'stu_1', 'CROSS') + ' s'); }
    // T7 the enforcer waves the jeep on after it offered
    { const W = run(makeWorld({ enforcerAt: 1.0, enforcerFor: 5 }), fixed);
      ok('T7 enforcer override mid-lease', (has(W, 'drv_jeep_1', 'PROCEED') || has(W, 'drv_jeep_1', 'DECLINE_PROCEED')) && has(W, 'stu_1', 'WAIT_CURB', 'enforcer') && W.agents[0].state === 'DONE' && W.metrics.conflicts === 0, 'jeep goes ' + (firstT(W, 'drv_jeep_1', 'PROCEED') || firstT(W, 'drv_jeep_1', 'DECLINE_PROCEED')) + ' s · student crosses ' + firstT(W, 'stu_1', 'CROSS') + ' s'); }
    // T8 a second student reaches the curb while the first is still in the jeep lane
    { const W = run(makeWorld({ student2At: 0.3, bike: false }), fixed), s2 = W.agents.find(a => a.id === 'stu_2');
      const ext = has(W, 'drv_jeep_1', 'EXTEND_LEASE'), rel2 = W.metrics.releasedAt.stu_2;
      ok('T8 student platoon', s2 && s2.state === 'DONE' && W.metrics.conflicts === 0 && (ext ? W.metrics.resumeAt >= rel2 : has(W, 'drv_jeep_1', 'DECLINE')), (ext ? 'jeep extended the lease; resumed ' + W.metrics.resumeAt + ' s after 2nd release ' + rel2 + ' s' : 'jeep declined the second student') + ' · 2nd crosses ' + firstT(W, 'stu_2', 'CROSS') + ' s'); }
    // T9 same seed, same story; a different seed is still safe
    { const A = run(makeWorld({ seed: 42 }), fixed), B = run(makeWorld({ seed: 42 }), ragged), Cw = run(makeWorld({ seed: 7 }), fixed);
      ok('T9 seeded determinism', JSON.stringify(summary(A)) === JSON.stringify(summary(B)) && Cw.metrics.conflicts === 0 && Cw.agents[0].state === 'DONE', 'seed 42 twice identical; seed 7 crosses ' + firstT(Cw, 'stu_1', 'CROSS') + ' s'); }
    const passed = R.filter(r => r.pass).length; if (verbose !== false) { try { console.table(R); } catch (e) { } console.log('SuperAI tests: ' + passed + '/' + R.length + ' passed'); }
    return { passed, total: R.length, results: R }; }

  /* ==================================================================================================
     ALL SCHOOLS FOLLOW THE EARTHQUAKE (one school mind each, all on the quake clock)
     ================================================================================================== */
  const SCH = { drill: true, on: false, list: [], log: [], cdrrmo: { history: [], reports: 0 }, prevEq: 0, linked: null, startedAt: 0, lastTick: -1 };
  const PH = { DCH: ['Drop, cover, hold', '#c92a2a'], AFTER: ['Aftershock: drop, cover, hold', '#c92a2a'], CHECK: ['Teachers check the way out', '#e8590c'], EVAC: ['Evacuating to the open area', '#f08c00'], HEAD: ['Head count', '#fab005'], SEARCH: ['Searching for missing learners', '#c92a2a'],
    RESUME: ['Classes resume after the check', '#2b8a3e'], INSPECT: ['Outside: buildings being inspected', '#1971c2'], RETURN: ['Back in class (inspected)', '#2b8a3e'], HANDOVER: ['Suspended: handing over to fetchers', '#5f3dc4'], INLAND: ['Moving inland (tsunami risk)', '#862e9c'], CLOSED: ['Campus closed: building damage', '#212529'], EMPTY: ['No classes in session: building check', '#868e96'] };
  function inSession(h, lv) { return lv === 'T' ? h >= 7 && h < 20.5 : h >= 6.8 && h < 16.8; }
  function schoolsStart() { const E = DS.eq; let pts = []; try { pts = sc67Pts(); } catch (e) { return; } const h = ((typeof SIM !== 'undefined' ? SIM.t : 9 * 3600) / 3600) % 24;
    SCH.on = true; SCH.log = []; SCH.cdrrmo = { history: [], reports: 0, missing: 0 }; SCH.startedAt = E.t || 0; SCH.lastTick = -1; SCH.prevEq = SC67.hz.eq; const seed = Math.round((E.M || 6) * 1000) ^ Math.round((E.ep ? E.ep[0] : 0)) ^ 197401;
    const dmgAt = (x, z) => { let st = 0; for (const b of E.bld || []) { if (b.st > st && Math.abs(b.x - x) < 70 && Math.abs(b.z - z) < 70) st = b.st; if (st === 3) break; } return st; };
    SCH.list = pts.filter(s => !/Upcoming|Closed/i.test(s.st || '')).map(s => { const I = dsI(s.x, s.z), r1 = hash3(seed, s.i, 1), r2 = hash3(seed, s.i, 2), on = SCH.drill || inSession(h, s.lv), present = on ? Math.round(s.en * (0.86 + 0.08 * r1)) : Math.round(s.en * 0.02);
      let coast = false; try { coast = !!sc67Coast(s); } catch (e) { }
      const dmg = dmgAt(s.x, s.z), Ir = Math.round(I), evacMin = clampN(2 + Math.sqrt(Math.max(1, present)) / 14, 3, 14) * (1 + 0.15 * r2) + (dmg >= 2 ? 2 : 0), headMin = clampN(2 + present / 2500, 2, 8);
      const miss = present > 0 ? Math.round(present * (Ir >= 8 ? 0.004 : Ir >= 7 ? 0.002 : Ir >= 6 ? 0.0008 : 0.0002) * (0.3 + r1)) : 0;
      return { s, i: s.i, n: s.n, x: s.x, z: s.z, I, Ir, roman: dsRoman(I), coast, dmg, on, present, evacMin, headMin, miss, found: 0, accounted: 0, released: 0, phase: 'DCH', history: [], heard: ['cdrrmo:DRILL_DCH'], reported: false, last: null }; });
    SC67.hz.eq = clampN(Math.max(0, ...SCH.list.map(x => x.Ir)), 0, 10); try { if (SC67.el && !SC67.el.hidden) sc67Render(); } catch (e) { }
    const tot = SCH.list.reduce((a, x) => a + x.present, 0);
    decideSch(SCH.cdrrmo, ['M ' + E.M.toFixed(1) + ' earthquake', SCH.list.length + ' schools'], [], 'BROADCAST_DCH', 'City alert on the school radio net: every school drops, covers and holds now (' + tot.toLocaleString() + ' learners on campus)');
    schLog('🚨 Earthquake M' + E.M.toFixed(1) + ': CDRRMO / DepEd alert to ' + SCH.list.length + ' schools. Everyone drops, covers and holds at the same moment (' + tot.toLocaleString() + ' learners on campus' + (SCH.drill ? ', drill mode: classes in session' : ' at ' + String(Math.floor(h)).padStart(2, '0') + ':' + String(Math.floor(h % 1 * 60)).padStart(2, '0')) + ').');
    // a model campus already open joins the city quake; otherwise it is offered (the 3D campus is costly)
    try { const t = controls.target, near = SCH.list.slice().sort((a, b) => Math.hypot(a.x - t.x, a.z - t.z) - Math.hypot(b.x - t.x, b.z - t.z))[0];
      if (SC67.D && SC67.D.kind === 'quake') campusLink(SC67.D.s.i, true); else if (near && controls.getDistance() < 2600 && Math.hypot(near.x - t.x, near.z - t.z) < 1500) schLog('🎬 ' + near.n + ' is near the view: press “Watch the model campus” to see its classrooms run the drill (heavy on slow computers).'); /* the 3D campus is opt-in: it is costly */ } catch (e) { console.warn('v19.75 campus', e); }
    panel(true, 'schools'); }
  function schoolsStop() { if (!SCH.on) return; SCH.on = false; SC67.hz.eq = SCH.prevEq || 0; if (SC67.D && SC67.D.lk) { SC67.D.lk = null; sc67Log('The city earthquake was stopped; the drill goes on on its own clock.'); } schLog('Earthquake scenario ended; school drill states cleared.'); try { if (SC67.el && !SC67.el.hidden) sc67Render(); } catch (e) { } render(); }
  function campusLink(i, quiet) { const E = DS.eq, x = SCH.list.find(q => q.i === i); sc67Drill(i, 'quake'); const D = SC67.D; if (!D) return;
    D.lk = { t0: 0.5, dur: E.dur, a0: E.after && E.after[0] ? 0.5 + E.after[0][0] : 1e9, as: E.after && E.after[0] ? 0.45 : 0, al: E.after && E.after[0] ? E.after[0][2] + 1 : 8, I: x ? x.Ir : SC67.hz.eq }; D.t = 0.5 + (E.t || 0); SCH.linked = i;
    sc67Log('Linked to the city earthquake: this campus shakes, evacuates and counts heads on the same clock as the other ' + (SCH.list.length - 1) + ' schools.'); if (!quiet) toast('Model campus at ' + (x ? x.n : 'the school') + ' follows the city earthquake.'); }
  function schLog(t) { const E = DS.eq; SCH.log.unshift({ t: Math.round(E.t || 0), txt: t }); if (SCH.log.length > 40) SCH.log.length = 40; }
  function decideSch(m, saw, heard, chose, why) { const E = DS.eq, k = chose + why; if (m.last === k) return; m.last = k; m.history.push({ t: Math.round((E.t || 0) * 10) / 10, min: Math.round(dsMin(E)), saw, heard, chose, why }); if (m.history.length > 12) m.history.shift(); }
  function aftershockNow(E) { for (const a of E.after || []) if (E.t >= a[0] && E.t < a[0] + a[2]) return true; return false; }
  function schoolsTick() { const E = DS.eq; if (!SCH.on || !E.on) return; const mins = dsMin(E), shaking = E.t < E.dur, aft = aftershockNow(E), m = mins;
    for (const x of SCH.list) { let ph, why; const saw = ['intensity ' + x.roman + ' at the gate', x.present.toLocaleString() + ' learners'].concat(x.dmg >= 2 ? ['damaged building nearby'] : []), heard = x.heard;
      if (shaking) { ph = 'DCH'; why = 'Shaking (intensity ' + x.roman + '): duck, cover and hold under the desks'; }
      else if (aft) { ph = 'AFTER'; why = 'Aftershock: everyone crouches where they are, away from walls'; }
      else if (!x.on) { ph = m < 2 ? 'CHECK' : 'EMPTY'; why = 'No classes at this hour: guards and staff check the buildings'; }
      else if (m < 1) { ph = 'CHECK'; why = 'Shaking stopped: teachers check the doors, corridors and stairs'; }
      else if (x.Ir < 4) { ph = m < 3 ? 'CHECK' : 'RESUME'; why = 'Light shaking (intensity ' + x.roman + '): no evacuation; classes go on after the check'; }
      else if (m < 1 + x.evacMin) { ph = 'EVAC'; why = 'Bell: classes out one line at a time to the open area' + (x.dmg >= 2 ? ', using the stairs away from the damaged wing' : ''); }
      else if (m < 1 + x.evacMin + x.headMin) { ph = 'HEAD'; why = 'Advisers count their classes at the assembly area'; }
      else if (x.miss > x.found && x.dmg < 3 && m < 1 + x.evacMin + x.headMin + 10) { ph = 'SEARCH'; why = x.miss - x.found + ' not yet accounted for: teachers and the school safety team search'; }
      else if (x.dmg >= 3) { ph = 'CLOSED'; why = 'A collapsed building nearby: campus closed, USAR requested'; }
      else if (x.coast && x.Ir >= 7 && E.off) { ph = 'INLAND'; why = 'Strong offshore quake near the shore: everyone walks inland to high ground'; }
      else if (x.Ir >= 5) { ph = 'HANDOVER'; why = 'Intensity V or more: classes suspended; learners signed out to fetchers at the gate'; }
      else { ph = m < 1 + x.evacMin + x.headMin + 30 ? 'INSPECT' : 'RETURN'; why = ph === 'INSPECT' ? 'Intensity IV: outside until the buildings are checked' : 'Buildings checked: back to class'; }
      // the counts follow the phase
      const tE = 1 + x.evacMin, tH = tE + x.headMin;
      if (!x.on) x.accounted = x.present; else if (m < tE) x.accounted = 0; else if (m < tH) x.accounted = Math.round((x.present - x.miss) * clampN((m - tE) / x.headMin, 0, 1)); else { x.found = x.dmg >= 3 ? 0 : Math.round(x.miss * clampN((m - tH) / 10, 0, 1)); x.accounted = x.present - x.miss + x.found; }
      if (ph === 'HANDOVER') x.released = Math.round(x.accounted * clampN((m - tH - 5) / 240, 0, 1));
      if (x.phase !== ph) { x.phase = ph; decideSch(x, saw, heard, ph, why); }
      if (!x.reported && x.on && m >= tH && x.Ir >= 4) { x.reported = true; const miss = x.miss; SCH.cdrrmo.reports++; SCH.cdrrmo.missing += miss; x.heard = ['cdrrmo:DRILL_DCH', 'cdrrmo:ACK_REPORT'];
        decideSch(x, saw, heard, 'REPORT', miss ? 'Radio to CDRRMO: ' + miss + ' learner' + (miss > 1 ? 's' : '') + ' not yet accounted for' : 'Radio to CDRRMO: all ' + x.present.toLocaleString() + ' learners accounted for');
        if (miss || x.dmg >= 3) schLog((x.dmg >= 3 ? '🏚 ' : '❗ ') + x.n + ': ' + (miss ? miss + ' not yet accounted for' : 'all accounted for') + (x.dmg >= 3 ? ' · collapsed building nearby, USAR requested' : '')); } }
    const need = SCH.list.filter(x => x.on && x.Ir >= 4).length; if (SCH.cdrrmo.reports && SCH.cdrrmo.reports === need && !SCH.cdrrmo.all) { SCH.cdrrmo.all = true; decideSch(SCH.cdrrmo, [need + ' reports'], ['schools:REPORT'], 'ALL_REPORTED', 'Every evacuating school has reported: ' + SCH.cdrrmo.missing + ' learners still being looked for'); schLog('📻 All ' + need + ' evacuating schools have reported to CDRRMO.'); } }
  function schCounts() { const c = {}; let pres = 0, acc = 0, miss = 0, rel = 0; for (const x of SCH.list) { c[x.phase] = (c[x.phase] || 0) + 1; pres += x.present; acc += x.accounted; miss += Math.max(0, x.present - x.accounted) * (x.accounted > 0 ? 1 : 0); rel += x.released; } return { c, pres, acc, miss, rel }; }

  /* ==================================================================================================
     THE CROSSING LAB IN THE 3D MAP (a view over the same world; the view never changes the minds)
     ================================================================================================== */
  const LAB = { W: null, g: null, q: null, meshes: new Map(), scen: 'T2', sel: 'stu_1', school: null, speed: 1 };
  const SCEN = { T2: ['Multiple threat (jeep + bike)', {}], T3: ['Wet road: jeep cannot stop', { mu: 0.40, rain: 20 }], T4: ['Lease expiry (bike stalls)', { patience: 5, bikeStall: 6.5 }], T5: ['Late cyclist in blind spot', { bikeAt: 0.9, bikeX: -16 }], T6: ['Ambulance mid-negotiation', { emsAt: 1.0 }], T7: ['Enforcer waves jeep on', { enforcerAt: 1.0, enforcerFor: 5 }], T8: ['Second student (platoon)', { student2At: 0.3, bike: false }] };
  function labWorld(x, z) { const q = LAB.q; if (!q) return [x, z]; const k = q.e - z; return [q.x + q.tx * x + q.nx * k, q.z + q.tz * x + q.nz * k]; }
  function labStart(scen) { LAB.scen = scen || LAB.scen; const t = controls.target; let pts = []; try { pts = sc67Pts(); } catch (e) { }
    const s = pts.slice().sort((a, b) => Math.hypot(a.x - t.x, a.z - t.z) - Math.hypot(b.x - t.x, b.z - t.z))[0]; if (!s) { toast('No school found.'); return; }
    const q = scnKerb(s.x, s.z, 260); if (!q) { toast('No street found near ' + s.n + '.'); return; } labStop(true); LAB.q = q; LAB.school = s;
    const o = Object.assign({}, SCEN[LAB.scen][1]); try { if (!('mu' in o) && typeof WX !== 'undefined') { const r = WX.rain || 0; o.rain = r; o.mu = WX.F > 0.3 ? 0.35 : r >= 15 ? 0.40 : r > 0.5 ? 0.55 : 0.85; } } catch (e) { }
    o.maxT = 70; LAB.W = makeWorld(o); LAB.g = new T.Group(); scene.add(LAB.g); labPaint(); for (const a of LAB.W.agents) LAB.meshes.set(a.id, labMesh(a)); labPlace(0);
    const c = labWorld(-4, 3); flyTo(Object.assign(getView(), { x: c[0], z: c[1], dist: 55, polar: 0.95, azim: Math.atan2(q.nx, q.nz) + 0.6 }), 1300); panel(true, 'lab'); invalidate(); }
  function labStop(quiet) { if (LAB.g) { scene.remove(LAB.g); LAB.g.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); } LAB.g = null; LAB.W = null; LAB.meshes.clear(); if (!quiet) render(); invalidate(); }
  function mat(c, o) { return new T.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.7 }, o || {})); }
  function labPaint() { const q = LAB.q, yaw = Math.atan2(-q.tz, q.tx), strip = (x, z, w, d, c, y) => { const m = new T.Mesh(new T.BoxGeometry(w, 0.03, d), mat(c, { roughness: 0.9 })); const p = labWorld(x, z); m.position.set(p[0], y || 0.06, p[1]); m.rotation.y = yaw; LAB.g.add(m); };
    for (let z = 0.3; z < 8; z += 1.0) strip(0, z, 3, 0.5, '#f8f9fa'); strip(G.STOP, 1.6, 0.35, 3.2, '#f8f9fa'); strip(-12, 3.2, 24, 0.12, '#fab005'); strip(-12, 4.8, 24, 0.12, '#f8f9fa'); strip(-12, 4.0, 24, 1.5, '#2f9e44', 0.045);
    const sign = new T.Mesh(new T.CylinderGeometry(0.05, 0.05, 2.4, 6), mat('#868e96')); const p = labWorld(-7, -1.2); sign.position.set(p[0], 1.2, p[1]); LAB.g.add(sign); const pl = new T.Mesh(new T.BoxGeometry(0.06, 0.7, 0.7), mat('#fcc419')); pl.position.set(p[0], 2.3, p[1]); pl.rotation.y = yaw; LAB.g.add(pl); }
  function labMesh(a) { const g = new T.Group();
    if (a.role === 'DRIVER' || a.role === 'EMERGENCY') { const body = new T.Mesh(new T.BoxGeometry(a.len, a.h * 0.75, a.wid), mat(a.role === 'EMERGENCY' ? '#f8f9fa' : '#d9480f')); body.position.y = a.h * 0.45; g.add(body); const roof = new T.Mesh(new T.BoxGeometry(a.len * 0.92, 0.12, a.wid * 1.04), mat(a.role === 'EMERGENCY' ? '#c92a2a' : '#ffd43b')); roof.position.y = a.h * 0.86; g.add(roof);
      const win = new T.Mesh(new T.BoxGeometry(0.05, 0.6, a.wid * 0.85), mat('#1c2a3a')); win.position.set(a.len / 2 + 0.01, a.h * 0.6, 0); g.add(win); g.userData.brake = new T.Mesh(new T.BoxGeometry(0.06, 0.25, a.wid * 0.9), mat('#5c0000', { emissive: '#ff0000', emissiveIntensity: 0 })); g.userData.brake.position.set(-a.len / 2 - 0.02, 0.8, 0); g.add(g.userData.brake); }
    else if (a.role === 'CYCLIST') { const fr = new T.Mesh(new T.BoxGeometry(1.7, 0.08, 0.08), mat('#2b8a3e')); fr.position.y = 0.6; g.add(fr); for (const s of [-0.6, 0.6]) { const w = new T.Mesh(new T.TorusGeometry(0.33, 0.04, 6, 14), mat('#212529')); w.position.set(s, 0.36, 0); g.add(w); } const rd = new T.Mesh(new T.CylinderGeometry(0.2, 0.2, 0.8, 8), mat('#40c057')); rd.position.set(-0.1, 1.15, 0); g.add(rd); const hd = new T.Mesh(new T.SphereGeometry(0.15, 10, 8), mat('#f1c27d')); hd.position.set(-0.05, 1.65, 0); g.add(hd); }
    else { const c = a.role === 'ENFORCER' ? '#1864ab' : a.id === 'stu_2' ? '#e64980' : '#f8f9fa', body = new T.Mesh(new T.CylinderGeometry(0.2, 0.22, a.role === 'ENFORCER' ? 1.3 : 1.05, 10), mat(c)); body.position.y = a.role === 'ENFORCER' ? 0.85 : 0.72; g.add(body); const legs = new T.Mesh(new T.CylinderGeometry(0.16, 0.16, 0.5, 8), mat('#1c2a5a')); legs.position.y = 0.25; g.add(legs); const hd = new T.Mesh(new T.SphereGeometry(0.15, 10, 8), mat('#c68642')); hd.position.y = a.role === 'ENFORCER' ? 1.68 : 1.42; g.add(hd); if (a.role === 'STUDENT') { const bag = new T.Mesh(new T.BoxGeometry(0.18, 0.35, 0.28), mat('#1971c2')); bag.position.set(-0.22, 0.85, 0); g.add(bag); } }
    g.traverse(o => { if (o.isMesh) o.castShadow = true; }); LAB.g.add(g); return g; }
  function labPlace(al) { const W = LAB.W, q = LAB.q; if (!W || !q) return; const yaw = Math.atan2(-q.tz, q.tx);
    for (const a of W.agents) { const g = LAB.meshes.get(a.id); if (!g) continue; g.visible = a.active; const x = a.px + (a.x - a.px) * al, z = a.pz + (a.z - a.pz) * al, p = labWorld(x, z); g.position.set(p[0], 0, p[1]); g.rotation.y = a.dir < 0 ? yaw + Math.PI : a.dir > 0 ? yaw : yaw - Math.PI / 2;
      if (g.userData.brake) g.userData.brake.material.emissiveIntensity = a.acc < -0.5 || (a.v < 0.05 && a.active) ? 2.2 : 0; } }
  function labLabels(m) { const W = LAB.W; if (!W || m > 1.6) return; const now = W.C.now;   // the camera only decides what is drawn
    for (const mg of W.msgs) { if (now - mg.tSent > 2.8 || now < mg.tSent) continue; if (mg.channel === 'VISUAL' && W.msgs.some(o => o !== mg && o.tSent === mg.tSent && o.fromId === mg.fromId && o.intent === mg.intent && o.channel !== 'VISUAL')) continue; const a = W.agents.find(x => x.id === mg.fromId); if (!a) continue;
      const L = SAY[mg.key] || SAY[mg.intent] || [mg.intent, '']; const p = labWorld(a.x, a.z), s = proj(p[0], (a.h || 1.6) + 1.1, p[1]); if (!s) continue; try { talkBubble(L[0], s[0], s[1], ROLE_COL[a.role] || '#333', L[1]); } catch (e) { } }
    if (m < 0.9) for (const a of W.agents) { if (!a.active) continue; const p = labWorld(a.x, a.z), s = proj(p[0], 0.2, p[1]); if (!s) continue; const txt = a.name + ' · ' + a.state.replace(/_/g, ' ').toLowerCase() + (a.dir ? ' · ' + Math.round(a.v * 3.6) + ' km/h' : ''); ctx.font = '600 9.5px system-ui'; const w = ctx.measureText(txt).width + 10; if (isFree(s[0] - w / 2, s[1] + 4, s[0] + w / 2, s[1] + 18)) placed.push(pill(txt, s[0], s[1] + 11, ROLE_COL[a.role] || '#333', '#fff', '600 9.5px system-ui', 5, 14)); } }
  function schLabels(m) { if (!SCH.on) return; for (const x of SCH.list) { const p = proj(x.x, 3, x.z); if (!p) continue; const P = PH[x.phase] || PH.CHECK, r = { L: 9, ML: 8, SM: 7, S: 6 }[x.s.tier] || 6, pulse = x.phase === 'DCH' || x.phase === 'AFTER' ? 2 + 2 * Math.sin(performance.now() / 160) : 0;
      ctx.beginPath(); ctx.arc(p[0], p[1], r + 4 + pulse, 0, 6.283); ctx.strokeStyle = P[1]; ctx.lineWidth = 3; ctx.stroke(); ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 6.283); ctx.fillStyle = P[1]; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
      if (m < (x.s.tier === 'L' ? 14 : 5)) { const txt = '🏫 ' + x.n.replace(/\s*\(.*?\)\s*/g, ' ').trim().slice(0, 34) + ' · ' + x.roman + ' · ' + P[0] + (x.on && x.accounted && x.phase !== 'DCH' ? ' · ' + x.accounted.toLocaleString() + '/' + x.present.toLocaleString() : '');
        ctx.font = '700 10px system-ui'; const w = Math.min(380, ctx.measureText(txt).width + 12); if (isFree(p[0] - w / 2, p[1] - r - 26, p[0] + w / 2, p[1] - r - 8)) placed.push(pill(txt, p[0], p[1] - r - 17, P[1], '#fff', '700 10px system-ui', 6, 17)); } } }

  /* ==================================================================================================
     THE PANEL: all schools · the crossing lab with its inspector · the tests
     ================================================================================================== */
  const UI = { el: null, tab: 'schools', open: false, t: 0, lastTest: null };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function css() { if (document.getElementById('sai75css')) return; const s = document.createElement('style'); s.id = 'sai75css';
    s.textContent = '#sai75{position:fixed;left:12px;bottom:12px;width:min(400px,calc(100vw - 24px));max-height:52vh;overflow:auto;z-index:60;background:rgba(255,255,255,.97);border:1px solid #ced4da;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.22);font:12px/1.4 system-ui,sans-serif;color:#1c2430}#sai75 header{position:sticky;top:0;background:#0f2f4f;color:#fff;padding:7px 10px;display:flex;gap:6px;align-items:center;border-radius:11px 11px 0 0}#sai75 header b{flex:1}#sai75 .tb{display:flex;gap:4px;padding:6px 8px;border-bottom:1px solid #e9ecef;background:#f8f9fa;position:sticky;top:32px}#sai75 button{font:inherit;border:1px solid #ced4da;background:#fff;border-radius:7px;padding:3px 8px;cursor:pointer}#sai75 button[aria-pressed=true]{background:#1971c2;color:#fff;border-color:#1971c2}#sai75 header button{background:transparent;color:#fff;border-color:rgba(255,255,255,.4)}#sai75 .bd{padding:8px 10px}#sai75 .row{display:flex;gap:6px;align-items:center;padding:3px 0;border-bottom:1px dashed #eef0f2;cursor:pointer}#sai75 .dot{width:10px;height:10px;border-radius:50%;flex:none}#sai75 .mut{color:#5b6673}#sai75 .rec{border-left:3px solid #ced4da;padding:3px 7px;margin:4px 0;background:#f8f9fa;border-radius:0 6px 6px 0}#sai75 .pass{color:#2b8a3e;font-weight:700}#sai75 .fail{color:#c92a2a;font-weight:700}#sai75 .chips{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0}#sai75 .chip{padding:1px 7px;border-radius:10px;color:#fff;font-size:11px}#sai75b{position:fixed;left:12px;bottom:12px;z-index:59;font:700 12px system-ui;background:#0f2f4f;color:#fff;border:0;border-radius:18px;padding:7px 12px;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}';
    document.head.appendChild(s); }
  function panel(show, tab) { css(); if (tab) UI.tab = tab; UI.open = show == null ? !UI.open : !!show;
    let b = document.getElementById('sai75b'); if (!b) { b = document.createElement('button'); b.id = 'sai75b'; b.type = 'button'; b.textContent = '🧠 SuperAI'; b.title = 'SuperAI: all-schools earthquake drill, the school-crossing lab and its tests'; b.onclick = () => panel(true); document.body.appendChild(b); }
    if (!UI.el) { UI.el = document.createElement('div'); UI.el.id = 'sai75'; UI.el.setAttribute('role', 'dialog'); UI.el.setAttribute('aria-label', 'SuperAI'); document.body.appendChild(UI.el); UI.el.addEventListener('click', onClick); }
    UI.el.hidden = !UI.open; b.hidden = UI.open; render(); }
  function onClick(ev) { const t = ev.target.closest('[data-sai]'); if (!t) return; const a = t.getAttribute('data-sai'), id = t.getAttribute('data-id');
    if (a === 'x') return panel(false); if (a === 'tab') { UI.tab = id; return render(); }
    if (a === 'fly') { const x = SCH.list.find(q => q.i === +id); if (x) { flyTo(Object.assign(getView(), { x: x.x, z: x.z, dist: 900, polar: 0.6 }), 900); } return; }
    if (a === 'campus') { const t2 = controls.target, near = SCH.list.slice().sort((p, q) => Math.hypot(p.x - t2.x, p.z - t2.z) - Math.hypot(q.x - t2.x, q.z - t2.z))[0]; if (near) campusLink(near.i); return render(); }
    if (a === 'quake') { try { dsInit(); dsOpen('eq'); dsAct('eqgo'); } catch (e) { console.warn(e); } return; }
    if (a === 'lab') return labStart(id || LAB.scen); if (a === 'labx') return labStop(); if (a === 'sel') { LAB.sel = id; return render(); }
    if (a === 'drillmode') { SCH.drill = !SCH.drill; if (SCH.on) schoolsStart(); return render(); }
    if (a === 'test') { UI.lastTest = test(); return render(); } }
  function render() { const el = UI.el; if (!el || el.hidden) return; const tb = (k, n) => '<button data-sai="tab" data-id="' + k + '" aria-pressed="' + (UI.tab === k) + '">' + n + '</button>';
    let h = '<header><b>🧠 SuperAI · v19.75</b><button data-sai="x" aria-label="Close">✕</button></header><div class="tb">' + tb('schools', '🏫 Schools drill') + tb('lab', '🚸 Crossing lab') + tb('tests', '✅ Tests') + '</div><div class="bd">';
    if (UI.tab === 'schools') { if (!SCH.on) h += '<p>When an earthquake starts, <b>every school</b> follows the same drill on the same clock: drop, cover and hold → check → evacuate → head count → report to CDRRMO → resume, inspect, hand over or move inland, by the intensity at each gate.</p><button data-sai="quake">▶ Start the earthquake now</button> <span class="mut">(uses the scenario set in the earthquake panel)</span>';
      else { const E = DS.eq, C = schCounts(); h += '<p><b>M' + E.M.toFixed(1) + '</b> · t = ' + E.t.toFixed(0) + ' s · scenario minute ' + Math.round(dsMin(E)) + (E.t < E.dur ? ' · <b style="color:#c92a2a">SHAKING</b>' : aftershockNow(E) ? ' · <b style="color:#c92a2a">AFTERSHOCK</b>' : '') + '</p><div class="chips">' + Object.keys(C.c).map(k => '<span class="chip" style="background:' + PH[k][1] + '">' + C.c[k] + ' · ' + esc(PH[k][0]) + '</span>').join('') + '</div>';
        h += '<p>' + C.pres.toLocaleString() + ' learners on campus · <b>' + C.acc.toLocaleString() + '</b> accounted for' + (C.rel ? ' · ' + C.rel.toLocaleString() + ' handed to fetchers' : '') + ' · CDRRMO reports ' + SCH.cdrrmo.reports + '</p>';
        h += '<p><button data-sai="campus">🎬 Watch the model campus nearest the view</button>' + (SC67.D && SC67.D.lk ? ' <span class="mut">linked: ' + esc(SC67.D.s.n) + '</span>' : '') + '</p>';
        h += SCH.list.slice().sort((a, b) => b.I - a.I).map(x => { const P = PH[x.phase]; return '<div class="row" data-sai="fly" data-id="' + x.i + '"><span class="dot" style="background:' + P[1] + '"></span><span style="flex:1"><b>' + esc(x.n) + '</b><br><span class="mut">' + x.roman + ' · ' + esc(P[0]) + (x.on ? ' · ' + x.accounted.toLocaleString() + '/' + x.present.toLocaleString() : ' · no classes') + (x.dmg >= 2 ? ' · damage nearby' : '') + (x.coast ? ' · coastal' : '') + '</span>' + (x.history.length ? '<br><span class="mut">Why: ' + esc(x.history[x.history.length - 1].why) + '</span>' : '') + '</span></div>'; }).join('');
        h += '<h4>Log</h4>' + SCH.log.slice(0, 10).map(l => '<div class="mut">t ' + l.t + ' s · ' + esc(l.txt) + '</div>').join('') + '<h4>CDRRMO</h4>' + SCH.cdrrmo.history.map(r => '<div class="rec">t=' + r.t + 's · <b>' + esc(r.chose) + '</b> · ' + esc(r.why) + '</div>').join(''); } }
    if (UI.tab === 'schools') h += '<p><label><input type="checkbox" data-sai="drillmode"' + (SCH.drill ? ' checked' : '') + '> Drill mode: every school has classes in session (off: use the simulation clock, so before 7 am or after dismissal only staff are on campus)</label></p>';
    if (UI.tab === 'schools') { }
    else if (UI.tab === 'lab') { h += '<p>A student, a jeepney driver and a cyclist at the school gate nearest the view. Each has its own mind: what it <i>saw</i> (occluded is unknown) → what it <i>heard</i> → what it <i>chose</i> → <i>why</i>. The road friction comes from the live rain and flood.</p><div class="chips">' + Object.keys(SCEN).map(k => '<button data-sai="lab" data-id="' + k + '" aria-pressed="' + (LAB.W && LAB.scen === k) + '">' + k + ' ' + esc(SCEN[k][0]) + '</button>').join('') + '</div>' + (LAB.W ? '<button data-sai="labx">✕ Remove the lab</button>' : '');
      const W = LAB.W; if (W) { h += '<p class="mut">' + esc(LAB.school.n) + ' · t = ' + W.C.now.toFixed(1) + ' s · μ ' + W.env.mu.toFixed(2) + (W.done ? ' · finished (closest gap ' + W.metrics.minGap.toFixed(2) + ' m, conflicts ' + W.metrics.conflicts + ')' : '') + '</p>';
        h += '<div class="chips">' + W.agents.filter(a => a.active || a.history.length).map(a => '<button data-sai="sel" data-id="' + a.id + '" aria-pressed="' + (LAB.sel === a.id) + '" style="border-color:' + ROLE_COL[a.role] + '">' + esc(a.name) + ' · ' + esc(a.state.toLowerCase().replace(/_/g, ' ')) + '</button>').join('') + '</div>';
        const a = W.agents.find(x => x.id === LAB.sel) || W.agents[0]; h += '<h4>' + esc(a.name) + ' (' + a.role.toLowerCase() + ', thinks at ' + (a.lod === 2 ? '10' : a.lod === 1 ? '5' : '1') + ' Hz)</h4>' + a.history.slice(-5).reverse().map(r => '<div class="rec" style="border-color:' + ROLE_COL[a.role] + '">t=' + r.t + 's · <b>Saw</b>: ' + esc(r.saw.join(', ') || '—') + ' → <b>Heard</b>: ' + esc(r.heard.join(', ') || '—') + ' → <b>Chose</b>: ' + esc(r.chose) + ' → <b>Why</b>: ' + esc(r.why) + (r.outcome !== 'pending' ? ' · <i>' + esc(r.outcome) + '</i>' : '') + '</div>').join('') || '<p class="mut">No decisions yet.</p>'; } }
    else { h += '<p>Each case runs headless on the simulation clock (no camera, no renderer, no wall clock), with fixed frames, ragged frames with pauses, and 4× frames.</p><button data-sai="test">▶ Run the SuperAI tests</button>';
      if (UI.lastTest) h += '<p><b>' + UI.lastTest.passed + '/' + UI.lastTest.total + ' passed</b></p>' + UI.lastTest.results.map(r => '<div class="rec"><span class="' + (r.pass ? 'pass' : 'fail') + '">' + (r.pass ? '✓' : '✗') + '</span> <b>' + esc(r.test) + '</b><br><span class="mut">' + esc(r.detail) + '</span></div>').join(''); }
    el.innerHTML = h + '</div>'; }

  /* ==================================================================================================
     THE FRAME: called once per frame from dsFrame (after the quake clock has moved)
     ================================================================================================== */
  function frame(dt) { const d = saiDt(dt); try {
      advance(clock, d, () => { if (SCH.on && clock.tick % 5 === 0) schoolsTick(); });   // the schools think at 2 Hz on the quake clock
      if (LAB.W && !LAB.W.done) advance(LAB.W.C, d, () => { if (!LAB.W.done) step(LAB.W); });   // the lab world keeps its own fixed-step clock, fed the same simulation time
      if (SCH.on && DS.eq.on && (DS.eq.t < DS.eq.dur || aftershockNow(DS.eq))) schoolsTick();   // and on every frame while the ground moves, so they all duck together
      if (LAB.W) { labPlace(LAB.W.C.acc / LAB.W.C.stepDt); invalidate(); }
      if (UI.open && performance.now() - UI.t > 500) { UI.t = performance.now(); if (document.activeElement && UI.el && UI.el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') { } else render(); }
    } catch (e) { if ((frame.err = (frame.err || 0) + 1) < 4) console.warn('v19.75 SuperAI', e); } }
  function labels(m) { try { schLabels(m); } catch (e) { } try { labLabels(m); } catch (e) { } }
  return { clock, frame, labels, test, makeWorld, run, step, schoolsStart, schoolsStop, campusLink, panel, labStart, labStop, SCH, LAB, SAY };
})();
/* ---- wiring: the earthquake starts and stops the school drill; the labels pass draws the view */
{ const _start = dsEqStart, _stop = dsEqStop, _lab = sc67Labels, _dsf = dsFrame;
  dsEqStart = function () { const r = _start.apply(this, arguments); try { SuperAI.schoolsStart(); } catch (e) { console.warn('v19.75 schools', e); } return r; };
  dsEqStop = function () { try { SuperAI.schoolsStop(); } catch (e) { console.warn('v19.75 schools', e); } return _stop.apply(this, arguments); };
  sc67Labels = function (m) { const r = _lab.apply(this, arguments); SuperAI.labels(m); return r; };
  dsFrame = function (dt, now) { const k = _dsf.call(this, dt, now); SuperAI.frame(dt); return k; };
  setTimeout(() => { try { SuperAI.panel(false); } catch (e) { } }, 1500);
  try { window.SuperAI = SuperAI; Object.defineProperty(SuperAI, 'app', { value: { get DS() { return DS; }, get SC67() { return SC67; }, get SIM() { return SIM; }, dsInit, dsOpen, dsAct: (a, id) => dsAct(a, id), dsEqPreset, sc67Drill, sc67Pts, setView, getView } }); } catch (e) { } }
