/* ==================================================================================================
   v19.76 · SuperAI: one mind per person, one simulation clock, messages that do not depend on the camera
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
    // T10 a real earthquake: who does what (pure rules, synthetic contexts)
    { const mk = (o) => { const said = new Set(); const c = Object.assign({ M: 7.8, m: 0, shaking: false, Imax: 9, romanMax: 'IX', tsu: false, col: 12, ext: 40, comp: 900, shelter: 20000, where: 'SW of the city', sch: { n: 73, top: 'EVAC', coast: 6, txt: '73 evacuating' },
        hosp: [{ s: 'A', beds: 700, I: 8, roman: 'VIII', dmg: 0, free: 150, load: 60 }, { s: 'B', beds: 100, I: 9.6, roman: 'X', dmg: 3, free: 20, load: 30 }, { s: 'C', beds: 110, I: 8, roman: 'VIII', dmg: 0, free: 24, load: 40 }] }, o);
        c.heard = k => said.has(k); c.say = k => said.add(k); return c; };
      const act = (out, id) => (out.find(o => o[0] === id) || [0, {}])[1].act;
      const shake = respEvalAll(mk({ shaking: true })), after = respEvalAll(mk({ m: 8 })), tsu = respEvalAll(mk({ m: 3, tsu: true })), light = respEvalAll(mk({ m: 8, Imax: 4, romanMax: 'IV' })), late = respEvalAll(mk({ m: 1500 }));
      const ok10 = act(shake, 'drivers') === 'PULL_OVER' && act(shake, 'eoc') === 'DROP_COVER_HOLD' && act(shake, 'h:A') === 'PROTECT_PATIENTS'
        && act(after, 'eoc') === 'SUSPEND_CLASSES_AND_WORK' && act(after, 'eng') === 'CLOSE_BRIDGES' && act(after, 'drivers') === 'AVOID_BRIDGES' && act(after, 'h:B') === 'EVACUATE_PATIENTS'
        && act(tsu, 'eoc') === 'ORDER_COASTAL_EVACUATION' && act(tsu, 'port') === 'CLEAR_THE_WATERFRONT' && act(tsu, 'drivers') === 'DRIVE_INLAND' && act(tsu, 'students') === 'WALK_INLAND'
        && act(light, 'eoc') === 'MONITOR' && act(light, 'eng') === 'SPOT_CHECK_BRIDGES' && act(light, 'h:A') === 'NORMAL_OPERATIONS' && act(late, 'eoc') === 'RECOMMEND_STATE_OF_CALAMITY' && act(late, 'stores') === 'PRICE_FREEZE';
      const lift = respEvalAll(mk({ m: 380, tsu: true })), okLift = act(lift, 'phivolcs') === 'TSUNAMI_WARNING_LIFTED' && act(lift, 'port') === 'INSPECT_WHARVES' && act(lift, 'students') === 'STAY_WITH_CLASS';
      const jump = respEvalAll(mk({ m: 384 })); const okJump = act(jump, 'ems') === 'TRIAGE_AND_TRANSPORT' && act(jump, 'bfp') === 'SEARCH_AND_RESCUE';
      const full = respEvalAll(mk({ m: 120, hosp: [{ s: 'A', beds: 700, I: 8, roman: 'VIII', dmg: 0, free: 150, load: 900 }, { s: 'C', beds: 110, I: 8, roman: 'VIII', dmg: 0, free: 24, load: 140 }] })), okFull = act(full, 'h:A') === 'SURGE_CAPACITY' && act(full, 'ems') === 'FIELD_TRIAGE';
      const hosp = respEvalAll(mk({ m: 60 })); ok('T10 real earthquake: who does what', ok10 && okJump && okFull && okLift && act(hosp, 'h:C') === 'DIVERT' && act(hosp, 'h:A') === 'MASS_CASUALTY_CODE',
        'shaking: drivers ' + act(shake, 'drivers') + ' · minute 8: city ' + act(after, 'eoc') + ', bridges ' + act(after, 'eng') + ', damaged hospital ' + act(after, 'h:B') + ' · tsunami: ' + act(tsu, 'eoc') + ' · light quake: city ' + act(light, 'eoc') + ' · minute 60: full hospital ' + act(hosp, 'h:C') + ' · day 2: ' + act(late, 'eoc') + ' · all full: hospitals ' + act(full, 'h:A') + ', ICARE ' + act(full, 'ems') + ' · minute 380 after a tsunami warning: ' + act(lift, 'phivolcs') + ', port ' + act(lift, 'port') + ' · clock jumped to minute 384: ICARE ' + act(jump, 'ems') + ', BFP ' + act(jump, 'bfp')); }
    // T11 Air Force and Navy, humanitarian only: asked first, grounded by weather, one helicopter per landing zone, the ship safe from a tsunami
    { const mkEnv = o => { const said = new Set(o.said || []); return Object.assign({ lz: [{ n: 'A', x: 0, z: 0, waiting: 9 }, { n: 'B', x: 3000, z: 0, waiting: 3 }], base: [0, 5000], out: [-9000, 0], sea: [9000, 0], berth: [6000, 0],
        hospitals: [{ n: 'H1', x: 1000, z: 1000, open: true, room: 5 }], rain: 0, need: false, needWhy: 'test', wharfOk: false, heard: k => said.has(k), say: k => said.add(k), said }, o); };
      const run11 = (env, secs, after) => { const A = aidNew(env); let shared = 0; for (let t = 0; t < secs; t += 0.1) { if (after) after(A, env, t); aidStep(A, env, 0.1); const held = A.units.filter(u => u.kind === 'heli' && u.lzI >= 0 && /LZ_REQUEST|FLY_TO_LZ|LOADING/.test(u.st)).map(u => u.lzI);   /* going to, or on, a landing zone */ if (new Set(held).size !== held.length) shared++; const L = A.lz.filter(z => z.lease).map(z => z.lease.holder); if (new Set(L).size !== L.length) shared++; } return { A, shared }; };
      const wait = run11(mkEnv({}), 30), waitOk = !wait.A.requested && wait.A.units.every(u => u.st === 'AT_BASE' || u.st === 'AT_SEA') && wait.A.flown === 0;
      const rain = run11(mkEnv({ need: true, rain: 20 }), 120), rainOk = rain.A.flown === 0 && rain.A.units.filter(u => u.kind === 'heli').every(u => u.history.some(h => h.chose === 'GROUNDED_WEATHER'));
      const tsu = run11(mkEnv({ need: true, wharfOk: true, said: ['TSUNAMI_WARNING'] }), 200), ship = tsu.A.units.find(u => u.kind === 'ship'), lifted = run11(mkEnv({ need: true, wharfOk: true, said: ['TSUNAMI_WARNING'] }), 600, (A, env, t) => { if (t > 100) env.say('TSUNAMI_LIFTED'); }).A.units.find(u => u.kind === 'ship'), tsuOk = ship.st === 'AT_SEA' && ship.history.some(h => h.chose === 'HOLD_IN_DEEP_WATER') && lifted.st === 'RELIEF_HUB';
      const ops = run11(mkEnv({ need: true }), 900, (A, env, t) => { if (t > 60) env.wharfOk = true; }), ship2 = ops.A.units.find(u => u.kind === 'ship'), dest = ops.A.units.filter(u => u.kind === 'heli').flatMap(u => u.history.filter(h => h.chose === 'MEDEVAC').map(h => h.why));
      const opsOk = ops.A.flown === 12 && ops.shared === 0 && ship2.st === 'RELIEF_HUB' && dest.some(w => w.indexOf('H1') >= 0) && dest.some(w => /Navy ship|airport/.test(w)) && ops.A.lz.every(z => z.waiting === 0);
      ok('T11 Air Force and Navy: humanitarian support', waitOk && rainOk && tsuOk && opsOk, 'before the request: ' + (waitOk ? 'all on standby' : 'moved!') + ' · heavy rain: ' + rain.A.flown + ' flown (grounded) · tsunami warning: ship ' + ship.st.toLowerCase() + ', once lifted: ' + lifted.st.toLowerCase() + ' · operations: ' + ops.A.flown + '/12 patients flown, LZ shared ' + ops.shared + ' times, ship ' + ship2.st.toLowerCase() + ', after H1 filled: ' + (dest.find(w => /Navy ship|airport/.test(w)) || 'none').slice(0, 60)); }
    // T12 Tier 3 commander and the Tier 2 verifier (no network: the built-in commander and hostile directives)
    { const W = { v: 1, simMin: 140, mode: 'real', hazards: { quake: { M: 7.2, mmiMax: 8, shaking: false }, tsunamiWarning: true, rainMmH: 10, tideM: 1.4, flooded: ['lz_molo_plaza', 'pump_calajunan'], bridgesClosed: true, collapses: 30 },
        traffic: { cordonVolPct: 100, gates: ['ungka:1', 'tagbak:1'] }, schools: { onCampus: 5000, accounted: 4900, missing: 3, phases: { HANDOVER: 40 }, flooded: [] }, health: { hospitals: ['WVMC:SURGE_CAPACITY:over'] },
        drainage: { pumps: ['calajunan:off', 'mariaclara:off', 'monica:pending', 'muelle:on'] }, resources: { ems: { ambulance: 3, fire: 1 }, afp: { requested: true, helisReady: 2, ship: 'AT_SEA' }, lz: ['lz_freedom_grandstand:40', 'lz_molo_plaza:90', 'lz_jaro_plaza:60:leased'] }, recalled: [],
        catalog: { gates: ['ungka', 'tagbak'], pumps: ['calajunan', 'mariaclara', 'monica', 'muelle'], lz: ['lz_freedom_grandstand', 'lz_molo_plaza', 'lz_jaro_plaza'], schools: ['ALL', 'sch_1'], hospitals: ['WVMC'], coast: ['coast'], port: ['port'], puvLoops: ['ALL'] } };
      const D = (action, targetId, parameter, evidence) => ({ domain: CMD_ACTIONS[action] || 'traffic', action, targetId, parameter, reason: 'test', evidence: evidence || ['hazards'], confidence: 'high' });
      const bad = [D('activate_counterflow', 'Ungka_Flyover_NB', ''), D('assign_heli_lz', 'lz_molo_plaza', 'priority'), D('throttle_cordon', 'ungka', '1.7'), D('throttle_cordon', 'Tagbak_cordon', '0.5'), D('boost_pump_station', 'monica', 'on'), D('boost_pump_station', 'calajunan', 'on'),
        D('deploy_navy_shore_point', 'port', ''), D('dispatch_ems', 'lz_freedom_grandstand', '9'), D('broadcast_evac_advisory', 'coast', 'Go inland', ['hazards.alienInvasion']), Object.assign(D('throttle_cordon', 'ungka', '0.5'), { domain: 'ems' })];
      const vb = cmdVerify(bad.slice(0, 5), W).concat(cmdVerify(bad.slice(5), W)), allRejected = vb.every(v => !v.ok) && !vb.some(v => /More than 8/.test(v.why));
      const good = [D('assign_heli_lz', 'lz_freedom_grandstand', 'priority', ['resources.lz']), D('boost_pump_station', 'mariaclara', 'on', ['drainage.pumps']), D('throttle_cordon', 'ungka', '0.5', ['traffic.gates']), D('dispatch_ems', 'lz_freedom_grandstand', '2', ['resources.ems'])], vg = cmdVerify(good, W), allPassed = vg.every(v => v.ok);
      const dupe = cmdVerify([D('dispatch_ems', 'lz_freedom_grandstand', '3', ['resources.ems']), D('dispatch_ems', 'WVMC', '2', ['resources.ems'])], W), budget = dupe[0].ok && !dupe[1].ok;
      const plan = cmdRules(W), planOk = cmdValid(plan) && cmdVerify(plan.directives, W).every(v => v.ok) && plan.directives.length >= 3 && plan.directives.length <= 6 && plan.directives[0].action === 'broadcast_evac_advisory' && !plan.directives.some(d => d.action === 'deploy_navy_shore_point' || d.targetId === 'calajunan');
      const W2 = JSON.parse(JSON.stringify(W)); W2.hazards.flooded.push('lz_freedom_grandstand'); const stale = !cmdVerify([D('assign_heli_lz', 'lz_freedom_grandstand', 'priority', ['resources.lz'])], W2)[0].ok;
      const strict = (function chk(sc) { if (sc.type === 'object') { if (sc.additionalProperties !== false) return false; const ks = Object.keys(sc.properties); if (ks.length !== sc.required.length || ks.some(k => sc.required.indexOf(k) < 0)) return false; return ks.every(k => chk(sc.properties[k])); } if (sc.type === 'array') return chk(sc.items); return true; })(CMD_SCHEMA);
      const garbage = !cmdValid({ situationAssessment: 'x', priority: 'panic', directives: [], verificationNotes: '' }) && !cmdValid({ directives: [] }) && !cmdValid(null);
      ok('T12 commander and verifier', allRejected && allPassed && budget && planOk && stale && strict && garbage, vb.length + ' hostile directives rejected (' + vb.map(v => v.why.split(':')[0].split(' ').slice(0, 3).join(' ')).join(' · ') + ') · ' + vg.length + ' grounded ones passed · EMS budget enforced · built-in plan: ' + plan.directives.map(d => d.action).join(', ') + ' · a landing zone that flooded meanwhile is refused · schema strict-mode clean'); }
    const passed = R.filter(r => r.pass).length; if (verbose !== false) { try { console.table(R); } catch (e) { } console.log('SuperAI tests: ' + passed + '/' + R.length + ' passed'); }
    return { passed, total: R.length, results: R }; }

  /* ==================================================================================================
     ALL SCHOOLS FOLLOW THE EARTHQUAKE (one school mind each, all on the quake clock)
     ================================================================================================== */
  const SCH = { drill: true, mode: 'real', on: false, list: [], log: [], cdrrmo: { history: [], reports: 0 }, prevEq: 0, linked: null, startedAt: 0, lastTick: -1 };
  const PH = { DCH: ['Drop, cover, hold', '#c92a2a'], AFTER: ['Aftershock: drop, cover, hold', '#c92a2a'], CHECK: ['Teachers check the way out', '#e8590c'], EVAC: ['Evacuating to the open area', '#f08c00'], HEAD: ['Head count', '#fab005'], SEARCH: ['Searching for missing learners', '#c92a2a'],
    RESUME: ['Classes resume after the check', '#2b8a3e'], INSPECT: ['Outside: buildings being inspected', '#1971c2'], RETURN: ['Back in class (inspected)', '#2b8a3e'], HANDOVER: ['Suspended: handing over to fetchers', '#5f3dc4'], INLAND: ['Moving inland (tsunami risk)', '#862e9c'], CLOSED: ['Campus closed: building damage', '#212529'], EMPTY: ['No classes in session: building check', '#868e96'], HOLD: ['Holding learners at school (city order)', '#0b7285'], DEBRIEF: ['Drill over: debrief, back to class', '#2b8a3e'] };
  function inSession(h, lv) { return lv === 'T' ? h >= 7 && h < 20.5 : h >= 6.8 && h < 16.8; }
  function schoolsStart() { const E = DS.eq; let pts = []; try { pts = sc67Pts(); } catch (e) { return; } const h = ((typeof SIM !== 'undefined' ? SIM.t : 9 * 3600) / 3600) % 24;
    SCH.on = true; SCH.log = []; SCH.cdrrmo = { history: [], reports: 0, missing: 0 }; SCH.startedAt = E.t || 0; SCH.lastTick = -1; SCH.prevEq = SC67.hz.eq; const seed = Math.round((E.M || 6) * 1000) ^ Math.round((E.ep ? E.ep[0] : 0)) ^ 197401;
    const dmgAt = (x, z) => ownDamage(E, x, z, 45);   // the school's own main building (the nearest mapped one), not the whole block
    SCH.list = pts.filter(s => !/Upcoming|Closed/i.test(s.st || '')).map(s => { const I = dsI(s.x, s.z), r1 = hash3(seed, s.i, 1), r2 = hash3(seed, s.i, 2), on = SCH.drill || inSession(h, s.lv), present = on ? Math.round(s.en * (0.86 + 0.08 * r1)) : Math.round(s.en * 0.02);
      let coast = false; try { coast = !!sc67Coast(s); } catch (e) { }
      const real = SCH.mode === 'real', dmg = real ? dmgAt(s.x, s.z) : 0, Ir = Math.round(I), evacMin = clampN(2 + Math.sqrt(Math.max(1, present)) / 14, 3, 14) * (1 + 0.15 * r2) + (dmg >= 2 ? 2 : 0), headMin = clampN(2 + present / 2500, 2, 8);
      const miss = real && present > 0 ? Math.round(present * (Ir >= 8 ? 0.004 : Ir >= 7 ? 0.002 : Ir >= 6 ? 0.0008 : 0.0002) * (0.3 + r1)) : 0;
      return { s, i: s.i, n: s.n, x: s.x, z: s.z, I, Ir, roman: dsRoman(I), coast, dmg, on, present, evacMin, headMin, miss, found: 0, accounted: 0, released: 0, phase: 'DCH', history: [], heard: ['cdrrmo:DRILL_DCH'], reported: false, last: null }; });
    SC67.hz.eq = clampN(Math.max(0, ...SCH.list.map(x => x.Ir)), 0, 10); try { if (SC67.el && !SC67.el.hidden) sc67Render(); } catch (e) { }
    const tot = SCH.list.reduce((a, x) => a + x.present, 0);
    decideSch(SCH.cdrrmo, ['M ' + E.M.toFixed(1) + ' earthquake', SCH.list.length + ' schools'], [], 'BROADCAST_DCH', 'City alert on the school radio net: every school drops, covers and holds now (' + tot.toLocaleString() + ' learners on campus)');
    schLog((SCH.mode === 'real' ? '🚨 REAL EARTHQUAKE' : '🔔 DRILL') + ' M' + E.M.toFixed(1) + ': CDRRMO / DepEd alert to ' + SCH.list.length + ' schools. Everyone drops, covers and holds at the same moment (' + tot.toLocaleString() + ' learners on campus' + (SCH.drill ? ', drill mode: classes in session' : ' at ' + String(Math.floor(h)).padStart(2, '0') + ':' + String(Math.floor(h % 1 * 60)).padStart(2, '0')) + ').');
    // a model campus already open joins the city quake; otherwise it is offered (the 3D campus is costly)
    try { const t = controls.target, near = SCH.list.slice().sort((a, b) => Math.hypot(a.x - t.x, a.z - t.z) - Math.hypot(b.x - t.x, b.z - t.z))[0];
      if (SC67.D && SC67.D.kind === 'quake') campusLink(SC67.D.s.i, true); else if (near && controls.getDistance() < 2600 && Math.hypot(near.x - t.x, near.z - t.z) < 1500) schLog('🎬 ' + near.n + ' is near the view: press “Watch the model campus” to see its classrooms run the drill (heavy on slow computers).'); /* the 3D campus is opt-in: it is costly */ } catch (e) { console.warn('v19.75 campus', e); }
    try { respStart(); aidStart(); } catch (e) { console.warn('v19.77 response', e); }
    panel(true, SCH.mode === 'real' ? 'resp' : 'schools'); }
  function schoolsStop() { if (!SCH.on) return; SCH.on = false; RES.on = false; try { aidClear(); AID.A = null; } catch (e) { } SC67.hz.eq = SCH.prevEq || 0; if (SC67.D && SC67.D.lk) { SC67.D.lk = null; sc67Log('The city earthquake was stopped; the drill goes on on its own clock.'); } schLog('Earthquake scenario ended; school drill states cleared.'); try { if (SC67.el && !SC67.el.hidden) sc67Render(); } catch (e) { } render(); }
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
      else if (SCH.mode === 'drill') { ph = 'DEBRIEF'; why = 'Drill over: everyone counted in ' + Math.round(x.evacMin + x.headMin) + ' min; debrief on what was slow, then back to class'; }
      else if (x.miss > x.found && x.dmg < 3 && m < 1 + x.evacMin + x.headMin + 10) { ph = 'SEARCH'; why = x.miss - x.found + ' not yet accounted for: teachers and the school safety team search'; }
      else if (x.dmg >= 3) { ph = 'CLOSED'; why = 'The main school building collapsed: campus closed, USAR requested'; }
      else if (x.coast && x.Ir >= 7 && E.off) { ph = 'INLAND'; why = 'Strong offshore quake near the shore: everyone walks inland to high ground'; }
      else if (SCH.holdUntil > m && x.Ir >= 4) { ph = 'HOLD'; why = 'City order: learners stay at school until minute ' + Math.round(SCH.holdUntil) + ' because the streets are not safe; parents are told by text'; }
      else if (x.Ir >= 5) { ph = 'HANDOVER'; why = 'Intensity V or more: classes suspended; learners signed out to fetchers at the gate'; }
      else { ph = m < 1 + x.evacMin + x.headMin + 30 ? 'INSPECT' : 'RETURN'; why = ph === 'INSPECT' ? 'Intensity IV: outside until the buildings are checked' : 'Buildings checked: back to class'; }
      // the counts follow the phase
      const tE = 1 + x.evacMin, tH = tE + x.headMin;
      if (!x.on) x.accounted = x.present; else if (m < tE) x.accounted = 0; else if (m < tH) x.accounted = Math.round((x.present - x.miss) * clampN((m - tE) / x.headMin, 0, 1)); else { x.found = x.dmg >= 3 ? 0 : Math.round(x.miss * clampN((m - tH) / 10, 0, 1)); x.accounted = x.present - x.miss + x.found; }
      if (ph === 'HANDOVER') x.released = Math.round(x.accounted * clampN((m - tH - 5) / 240, 0, 1));
      if (x.phase !== ph) { x.phase = ph; decideSch(x, saw, heard, ph, why); }
      if (!x.reported && x.on && m >= tH && x.Ir >= 4) { x.reported = true; const miss = x.miss; SCH.cdrrmo.reports++; SCH.cdrrmo.missing += miss; x.heard = ['cdrrmo:DRILL_DCH', 'cdrrmo:ACK_REPORT'];
        decideSch(x, saw, heard, 'REPORT', miss ? 'Radio to CDRRMO: ' + miss + ' learner' + (miss > 1 ? 's' : '') + ' not yet accounted for' : 'Radio to CDRRMO: all ' + x.present.toLocaleString() + ' learners accounted for');
        if (miss || x.dmg >= 3) schLog((x.dmg >= 3 ? '🏚 ' : '❗ ') + x.n + ': ' + (miss ? miss + ' not yet accounted for' : 'all accounted for') + (x.dmg >= 3 ? ' · main building collapsed, USAR requested' : '')); } }
    try { respTick(SCH.dt || 0); SCH.dt = 0; } catch (e) { if ((respTick.err = (respTick.err || 0) + 1) < 3) console.warn('v19.76 response', e); }
    const need = SCH.list.filter(x => x.on && x.Ir >= 4).length; if (SCH.cdrrmo.reports && SCH.cdrrmo.reports === need && !SCH.cdrrmo.all) { SCH.cdrrmo.all = true; decideSch(SCH.cdrrmo, [need + ' reports'], ['schools:REPORT'], 'ALL_REPORTED', 'Every evacuating school has reported: ' + SCH.cdrrmo.missing + ' learners still being looked for'); schLog('📻 All ' + need + ' evacuating schools have reported to CDRRMO.'); } }
  /* ==================================================================================================
     A REAL EARTHQUAKE (not a drill): who does what. Every responder is a mind with pure rules over one context
     (the quake clock, intensity where it stands, the damage, the tsunami risk, and what it has heard); orders
     travel between them as messages. Sources: DS_STEPS (PHIVOLCS, CDRRMO, OCD Region 6, RA 10121), DepEd DO 37 s. 2022,
     RA 7581 (price freeze in a state of calamity), DOH health emergency codes.
     ================================================================================================== */
  const R = (act, why, say) => ({ act, why, say: say || null });
  const tsuOn = c => (c.heard('TSUNAMI_WARNING') || c.heard('TSUNAMI_EVAC')) && !c.heard('TSUNAMI_LIFTED');   /* a warning lasts until PHIVOLCS lifts it */
  const RESP_DEF = [
    { id: 'eoc', ic: '🏛', n: 'City government · Mayor and CDRRMO operations center', grp: 'Government', f: c => {
      if (c.shaking) return R('DROP_COVER_HOLD', 'Shaking: the mayor and staff drop, cover and hold; nobody runs out while the ground moves');
      if (c.tsu) c.say('TSUNAMI_EVAC', 'eoc'); c.say('EOC_ACTIVE', 'eoc'); if (c.Imax >= 5 && c.m >= 5) c.say('SUSPEND', 'eoc'); if (c.Imax >= 5 && c.m >= 15) c.say('DISPATCH', 'eoc'); if (c.Imax >= 5 && c.m >= 60) c.say('OPEN_CENTRES', 'eoc'); if (c.m >= 1440 && c.comp > 50) c.say('CALAMITY', 'eoc');   /* standing orders: once given, they stay given */
      if (c.tsu && c.m < 30) return R('ORDER_COASTAL_EVACUATION', 'Strong offshore quake (M' + c.M.toFixed(1) + '): a tsunami may come in minutes, before any warning; coastal barangays on the strait move inland now, while the operations center goes to red alert', 'TSUNAMI_EVAC');   /* the coast first: the sea does not wait for a meeting */
      if (c.m < 5) return R('ACTIVATE_EOC', 'Shaking stopped: operations center to red alert; radio check with the 180 barangays', 'EOC_ACTIVE');
      if (c.Imax >= 5 && c.m < 15) return R('SUSPEND_CLASSES_AND_WORK', 'Intensity ' + c.romanMax + ' in the city: classes and government work suspended, except response, health and essential services', 'SUSPEND');
      if (c.Imax < 5) return R('MONITOR', 'Light shaking (intensity ' + c.romanMax + '): no suspension; barangays report damage, schools and offices check their buildings');
      if (c.m < 60) return R('DISPATCH_RESPONSE', (c.col ? c.col + ' collapsed and ' + c.ext + ' badly damaged buildings mapped: ' : '') + 'ICARE, BFP and the USAR team sent to the collapse sites', 'DISPATCH');
      if (c.m < 360) return R('RAPID_DAMAGE_ASSESSMENT', 'With OCD Region 6: rapid damage and needs assessment; evacuation centres opened for about ' + c.shelter.toLocaleString() + ' people', 'OPEN_CENTRES');
      if (c.m < 1440) return R('RELIEF_OPERATIONS', 'Water, food and medicine to the evacuation centres; damaged homes marked unsafe');
      return c.comp > 50 ? R('RECOMMEND_STATE_OF_CALAMITY', 'About ' + Math.round(c.comp).toLocaleString() + ' buildings collapsed city-wide: the council recommends a state of calamity (RA 10121) to release quick-response funds', 'CALAMITY')
        : R('RECOVERY', 'Damage is limited: no state of calamity; departments repair and inspect'); } },
    { id: 'phivolcs', ic: '📡', n: 'PHIVOLCS · earthquake and tsunami information', grp: 'Government', f: c => {
      if (c.shaking) return R('RECORDING', 'Seismic stations record the shaking');
      if (c.tsu) c.say('TSUNAMI_WARNING', 'phivolcs'); if (c.tsu && c.m >= 360) c.say('TSUNAMI_LIFTED', 'phivolcs'); if (c.m >= 5) c.say('EQ_INFO', 'phivolcs');
      if (c.tsu && c.m >= 360 && c.m < 400) return R('TSUNAMI_WARNING_LIFTED', 'No dangerous waves for six hours: the tsunami warning is lifted; coastal residents may go home if their houses are safe');
      if (c.tsu && c.m < 360) return R('TSUNAMI_WARNING', 'Offshore magnitude ' + c.M.toFixed(1) + ': tsunami warning for the Iloilo Strait coast until the sea is back to normal', 'TSUNAMI_WARNING');
      if (c.m < 5) return R('PRELIMINARY_INFO', 'Preliminary magnitude and epicentre');
      return R('EARTHQUAKE_INFORMATION', 'Magnitude ' + c.M.toFixed(1) + ', ' + c.where + '; reported intensity ' + c.romanMax + ' in the city; aftershocks are expected', 'EQ_INFO'); } },
    { id: 'bfp', ic: '🚒', n: 'Bureau of Fire Protection · Iloilo City', grp: 'Emergency response', f: c => {
      if (c.shaking) return R('PROTECT_CREWS', 'Crews drop, cover and hold; trucks stay in the bays until the shaking stops');
      if (c.m < 3) return R('TRUCKS_OUT', 'Shaking stopped: trucks out of the station so a damaged bay cannot trap them');
      if (c.col && c.heard('DISPATCH')) return R('SEARCH_AND_RESCUE', 'With the USAR team at ' + c.col + ' collapse sites: shore up, search, extract; ' + (c.heard('POWER_ISOLATED') ? 'power already cut there' : 'asked MORE Power to cut the lines first'));
      return R('FIRE_WATCH', 'After a quake fires start from gas leaks and fallen wires: patrol and stand by'); } },
    { id: 'ems', ic: '🚑', n: 'ICARE ambulances · emergency medical services', grp: 'Emergency response', f: c => {
      if (c.shaking) return R('STOP_SAFELY', 'Ambulances stop at the side, away from bridges and wires');
      if (!c.heard('DISPATCH') && c.Imax >= 5) return R('STAND_BY', 'Crews check in and wait for the operations center to send them where the worst is');
      if (c.Imax < 5) return R('NORMAL_CALLS', 'Light shaking: normal 911 calls');
      if (c.heard('EMS_TASKED') && c.m < 240) return R('TASKED_BY_EOC', 'The operations center sent units to the open space with the most critical patients; triage there, the worst first' + (c.allFull ? ', most treated in field tents' : ''));
      if (c.allFull) return R('FIELD_TRIAGE', 'Every hospital is full: casualties triaged at collection points near the collapses; only the critical go to hospital, the rest are treated in field tents' + (c.heard('BRIDGES_CLOSED') && !c.heard('BRIDGES_REOPENED') ? '; routes avoid the closed bridges' : ''));
      const open = c.hosp.filter(h => h.st === 'MASS_CASUALTY_CODE').map(h => h.s), shut = c.hosp.filter(h => h.st === 'EVACUATE_PATIENTS' || h.st === 'DIVERT').map(h => h.s);
      return R('TRIAGE_AND_TRANSPORT', 'Triage at the collapse sites; the worst first to ' + (open.slice(0, 3).join(', ') || 'the nearest hospital') + (shut.length ? '; not to ' + shut.join(', ') + ' (full or evacuating)' : '') + (c.heard('BRIDGES_CLOSED') ? '; routes avoid the closed bridges' : '')); } },
    { id: 'pnp', ic: '🚓', n: 'Philippine National Police · Iloilo City', grp: 'Emergency response', f: c => {
      if (c.shaking) return R('DROP_COVER_HOLD', 'Officers take cover; patrol cars stop');
      if (tsuOn(c) && c.m < 60) return R('COASTAL_TRAFFIC_INLAND', 'Coastal roads one way inland; nobody allowed toward the shore');
      if (c.m < 60) return R('KEEP_EMERGENCY_LANES', 'Officers at the bridge approaches and big junctions keep a lane open for ambulances and fire trucks' + (c.heard('BRIDGES_CLOSED') ? ' and turn traffic back from closed bridges' : ''));
      return R('SECURE_EVACUATION_CENTRES', 'Security at the evacuation centres and the damaged business districts'); } },
    { id: 'eng', ic: '🌉', n: 'City Engineering and DPWH · bridges and roads', grp: 'Government', f: c => {
      if (c.shaking) return R('WAIT', 'Engineers take cover');
      if (c.Imax >= 6) c.say('BRIDGES_CLOSED', 'eng'); if (c.Imax >= 6 && c.m >= 120) c.say('BRIDGES_REOPENED', 'eng');
      if (c.Imax < 6) return c.m < 60 ? R('SPOT_CHECK_BRIDGES', 'Intensity below VI: quick visual check of the bridges; traffic keeps moving') : R('ALL_CLEAR', 'Bridges checked: no damage');
      if (c.m < 120) return R('CLOSE_BRIDGES', 'Intensity ' + c.romanMax + ': every bridge held until an engineer inspects it', 'BRIDGES_CLOSED');
      return R('REOPEN_CLEARED_BRIDGES', 'Undamaged bridges reopened; damaged ones stay closed and are marked', 'BRIDGES_REOPENED'); } },
    { id: 'power', ic: '⚡', n: 'MORE Power · electricity', grp: 'Essential services', f: c => {
      if (c.shaking) return R('PROTECTION_TRIPS', 'Breakers trip on their own as lines swing');
      if (c.Imax >= 5) c.say('POWER_ISOLATED', 'power');
      if (c.Imax < 5) return R('RESTORE', 'Light shaking: feeders back on after a check');
      if (c.m < 120) return R('ISOLATE_DAMAGED_FEEDERS', 'Power kept off in the collapse areas so fallen wires cannot start fires or electrocute rescuers', 'POWER_ISOLATED');
      return R('RESTORE_BY_PRIORITY', 'Restoring hospitals, water pumps, the operations center and evacuation centres first'); } },
    { id: 'water', ic: '🚰', n: 'Metro Iloilo Water District and the bulk water supplier', grp: 'Essential services', f: c => {
      if (c.shaking || c.Imax < 5) return R('MONITOR', 'Pressure monitoring');
      if (c.m < 60) return R('CHECK_MAINS', 'Pressure drops show broken mains: valves closed to save water');
      return R('WATER_TANKERS', 'Tankers to the hospitals and evacuation centres; boil-water advisory where mains broke'); } },
    { id: 'telco', ic: '📶', n: 'Telecoms', grp: 'Essential services', f: c => c.shaking ? R('ON_BATTERY', 'Cell sites on batteries') : c.Imax < 5 ? R('NORMAL', 'Networks normal')
      : R('KEEP_NETWORKS_UP', 'Generators to the cell sites; text first (calls jam); free calling and charging stations at the evacuation centres') },
    { id: 'port', ic: '⚓', n: 'Philippine Ports Authority · Port of Iloilo', grp: 'Essential services', f: c => {
      if (c.shaking) return R('STOP_CARGO', 'Cranes and cargo handling stop');
      if (tsuOn(c)) return R('CLEAR_THE_WATERFRONT', 'Tsunami warning: everyone off the wharves and inland; vessels that can sail leave for deep water');
      return R('INSPECT_WHARVES', c.Imax >= 6 ? 'Wharves and the fuel depot inspected before any ship berths' : 'Quick wharf check, then operations resume'); } },
    { id: 'stores', ic: '🛒', n: 'Groceries, drugstores and fuel stations', grp: 'Essential services', f: c => {
      if (c.shaking) return R('PROTECT_CUSTOMERS', 'Customers away from shelves and glass');
      if (c.Imax < 5) return R('OPEN', 'Open as usual');
      return c.heard('CALAMITY') ? R('PRICE_FREEZE', 'State of calamity: prices of basic goods frozen for 60 days (RA 7581); stores stay open') : R('STAY_OPEN', 'Essential stores reopen once checked; no panic buying'); } },
    { id: 'schools', ic: '🏫', n: 'Schools (all, from the school drill)', grp: 'Schools', f: c => {
      if (c.shaking) return R('DROP_COVER_HOLD', 'Every school: duck, cover and hold');
      if (c.sch.n === 0) return R('—', 'No schools loaded');
      return R(c.sch.top, c.sch.txt + (c.heard('SUSPEND') ? '; classes suspended by the city: learners go only to their parents or authorised fetchers' : '') + (tsuOn(c) && c.sch.coast ? '; ' + c.sch.coast + ' coastal schools walk inland' : '')); } },
    { id: 'students', ic: '🎒', n: 'Students', grp: 'Schools', f: c => {
      if (c.shaking) return R('DROP_COVER_HOLD', 'Under the desk, hold a leg of it, cover the head; at the gate or on the street: away from walls, posts and glass');
      if (c.m < 2) return R('WAIT_FOR_TEACHER', 'Stay put until the teacher says go; no running, no going back for bags');
      if (tsuOn(c) && c.sch.coast) return R('WALK_INLAND', 'Coastal schools: walk inland with the teacher, holding the younger ones\' hands');
      return R('STAY_WITH_CLASS', 'At the assembly area with the class; text the parents (calls jam); go home only with a parent or fetcher, never alone'); } },
    { id: 'drivers', ic: '🚙', n: 'Drivers · jeepneys, cars, tricycles', grp: 'Drivers', f: c => {
      if (c.shaking) return R('PULL_OVER', 'Slow down and stop at the side, away from bridges, flyovers, posts and wires; stay inside');
      if (tsuOn(c) && c.m < 60) return R('DRIVE_INLAND', 'Away from the shore; never toward the coast to look');
      if (c.heard('BRIDGES_CLOSED') && !c.heard('BRIDGES_REOPENED')) return R('AVOID_BRIDGES', 'Bridges closed for inspection: stay on this side, give way to ambulances and fire trucks; jeepneys drop passengers at the open spaces');
      if (c.heard('PUV_REROUTE')) return R('FOLLOW_REROUTE', 'Jeepneys follow the city\'s rerouted loops around closed bridges and flooded streets');
      return R('DRIVE_SLOWLY', 'Slowly, around debris; keep emergency lanes clear; no sightseeing near collapses'); } },
    { id: 'residents', ic: '🏠', n: 'Families and workers', grp: 'Residents', f: c => {
      if (c.shaking) return R('DROP_COVER_HOLD', 'Drop, cover and hold where they are');
      if (c.heard('EVAC_ADVISORY') && c.m < 240) return R('FOLLOW_CITY_ADVISORY', 'City advisory heard on radio and by text: moving as told, away from the coast and flooded streets');
      if (c.m < 30) return R('GO_TO_OPEN_SPACES', 'Out to the designated open spaces; check for gas leaks; do not re-enter cracked houses' + (c.heard('TSUNAMI_EVAC') ? '; coast: inland now' : ''));
      return c.heard('OPEN_CENTRES') ? R('TO_EVACUATION_CENTRES', 'Families whose houses are unsafe go to the evacuation centres; the rest stay near home and listen to the radio') : R('WAIT_AND_LISTEN', 'Radio and the city\'s page for instructions'); } } ];
  function hospEval(h, c) { // one hospital, by the intensity and damage where it stands and the casualties it can expect
    if (c.shaking) return R('PROTECT_PATIENTS', 'Staff shield patients, hold ventilated patients by hand (bagging), stay away from windows');
    if (c.Imax < 5) return R('NORMAL_OPERATIONS', 'Light shaking: rounds check the building, operations continue');
    if (h.dmg >= 2 || h.I >= 9.5) return R('EVACUATE_PATIENTS', (h.dmg >= 2 ? 'The hospital building is damaged' : 'Extreme shaking') + ' at intensity ' + h.roman + ': patients moved to the grounds and field tents; ER moved outside', 'HOSP_EVAC');
    if (c.m < 10) return R('STRUCTURAL_CHECK', 'Engineers and the facility team check the building before taking casualties');
    if (h.load > h.free && c.allFull) return R('SURGE_CAPACITY', 'Every hospital in the city is over capacity (' + Math.round(h.load) + ' expected here, ' + Math.round(h.free) + ' beds free): no more diverting; beds in corridors and tents, DOH field hospital and transfers out of the city requested', 'HOSP_SURGE');
    if (h.load > h.free) return R('DIVERT', 'Expected casualties (' + Math.round(h.load) + ') exceed free beds (' + Math.round(h.free) + '): asks ICARE to take new patients elsewhere', 'HOSP_FULL');
    return R('MASS_CASUALTY_CODE', 'Code activated: triage area at the entrance, elective surgery cancelled, staff called back; about ' + Math.round(h.free) + ' beds free for ' + Math.round(h.load) + ' expected casualties', 'HOSP_READY'); }
  const RES = { on: false, minds: [], hosp: [], bus: [], log: [] };
  function respEvalAll(c) { // pure: the same context gives the same decisions (tested headless)
    const out = []; c.hosp = c.hosp || []; const up = c.hosp.filter(h => !(h.dmg >= 2 || h.I >= 9.5)); c.allFull = !c.shaking && c.Imax >= 5 && up.length > 0 && up.every(h => h.load > h.free); for (const h of c.hosp) { const r = hospEval(h, c); h.st = r.act; out.push(['h:' + h.s, r]); if (r.say) c.say(r.say, h.s); }
    for (const d of RESP_DEF) { const r = d.f(c); out.push([d.id, r]); if (r.say) c.say(r.say, d.id); } return out; }
  function respCtx() { const E = DS.eq, m = dsMin(E), heardSet = new Set(RES.bus.map(b => b.intent));
    const Is = SCH.list.length ? SCH.list.map(x => x.I) : [dsI(controls.target.x, controls.target.z)], Imax = Math.max(...Is), n = (E.res && E.res.n) || [0, 0, 0, 0];
    const C = { E, M: E.M, m, shaking: E.t < E.dur || aftershockNow(E), Imax, romanMax: dsRoman(Imax), tsu: !!(E.off && E.M >= 7), col: n[3] || 0, ext: n[2] || 0, comp: (E.res && E.res.comp) || 0, shelter: Math.round((E.res && E.res.shelter) || 0), where: (() => { try { return dsBearing(E); } catch (e) { return 'near Iloilo'; } })(),
      hosp: RES.hosp, heard: k => heardSet.has(k), say: (intent, from) => { if (!heardSet.has(intent)) { heardSet.add(intent); RES.bus.push({ intent, from, t: Math.round(E.t), m: Math.round(m) }); } } };
    const ph = {}; let coast = 0; for (const x of SCH.list) { ph[x.phase] = (ph[x.phase] || 0) + 1; if (x.coast) coast++; } const top = Object.keys(ph).sort((a, b) => ph[b] - ph[a])[0] || '—';
    C.sch = { n: SCH.list.length, top, coast, txt: Object.keys(ph).map(k => ph[k] + ' ' + (PH[k] ? PH[k][0].toLowerCase() : k)).join(', ') };
    const inj = ((E.res && E.res.deaths) || 0) * 4.4, beds = RES.hosp.reduce((a, h) => a + h.beds, 0) || 1; for (const h of RES.hosp) { h.free = h.beds * 0.22 * (m > 30 ? 1.25 : 1); h.load = inj * h.beds / beds * clampN(m / 240, 0, 1); }
    return C; }
  function ownDamage(E, x, z, r) { let best = null, bd = r * r; for (const b of E.bld || []) { const dx = b.x - x, dz = b.z - z, d = dx * dx + dz * dz; if (d < bd) { bd = d; best = b; } } return best ? best.st || 0 : 0; }
  function respStart() { RES.on = SCH.mode === 'real'; RES.bus = []; RES.log = []; RES.minds = RESP_DEF.map(d => ({ id: d.id, ic: d.ic, n: d.n, grp: d.grp, history: [], last: null, act: '', why: '' })); RES.hosp = [];
    if (!RES.on) return; const E = DS.eq; let H = []; try { H = CZ_HOSP; } catch (e) { }
    for (const h of H) { const p = h.p || llToLocal(h.ll[0], h.ll[1]), I = dsI(p[0], p[1]), dmg = ownDamage(E, p[0], p[1], 40);
      RES.hosp.push({ s: h.s, n: h.n, beds: h.beds, x: p[0], z: p[1], I, roman: dsRoman(I), dmg, st: '', history: [], last: null }); } }
  function respTick(dt) { if (!RES.on || !DS.eq.on) return; const c = respCtx(), outs = respEvalAll(c); try { cmdTick(); } catch (e) { if ((cmdTick.err = (cmdTick.err || 0) + 1) < 3) console.warn('v19.78 commander', e); } try { aidTick(c, dt || 0); } catch (e) { if ((aidTick.err = (aidTick.err || 0) + 1) < 3) console.warn('v19.77 air and sea support', e); }
    for (const [id, r] of outs) { const mind = id.startsWith('h:') ? RES.hosp.find(h => 'h:' + h.s === id) : RES.minds.find(q => q.id === id); if (!mind) continue; const heard = RES.bus.filter(b => b.from !== (mind.id || mind.s)).slice(-4).map(b => b.from + ':' + b.intent);
      if (mind.act !== r.act) { mind.act = r.act; mind.why = r.why; decideSch(mind, ['intensity ' + c.romanMax + ' (city max)', 'minute ' + Math.round(c.m)], heard, r.act, r.why); if (!c.shaking && !id.startsWith('h:')) RES.log.unshift({ t: Math.round(DS.eq.t), m: Math.round(c.m), txt: (mind.ic || '') + ' ' + mind.n.split(' · ')[0] + ': ' + r.act.replace(/_/g, ' ').toLowerCase() }); if (RES.log.length > 40) RES.log.length = 40; } else mind.why = r.why; } }
  /* ==================================================================================================
     AIR FORCE AND NAVY IN A REAL EARTHQUAKE: humanitarian support only, under civil authority (RA 10121: the
     OCD/RDRRMC asks; the AFP supports). Helicopters do medical evacuation between landing zones the police clear
     and hospitals with room; a Navy ship becomes a relief hub and floating clinic at the port once the wharves are
     safe and there is no tsunami warning. Pure logic (aidStep) over an env, so it is tested headless.
     ================================================================================================== */
  const AID_UNITS = [['bh1', 'S-70i Black Hawk 1', 'PAF', 'heli', 4, { L: 15.4, R: 8.2, blades: 4, c: '#4f5a48', W: 1.25, H: 2.1 }], ['bh2', 'S-70i Black Hawk 2', 'PAF', 'heli', 4, { L: 15.4, R: 8.2, blades: 4, c: '#4f5a48', W: 1.25, H: 2.1 }],
    ['b412', 'Bell 412EPX', 'PAF', 'heli', 3, { L: 12.9, R: 7, blades: 4, c: '#56604d', skids: true }], ['ship', 'Navy ship (relief and medical)', 'Navy', 'ship', 60, null]];
  function aidNew(env) { const A = { units: [], lz: env.lz.map((z, i) => Object.assign({ i, lease: null, waiting: z.waiting, flown: 0 }, z)), log: [], flown: 0, relief: 0, shipPts: 0, requested: false, history: [], last: null, t: 0 };
    for (const [id, n, br, kind, cap, sp] of AID_UNITS) A.units.push({ id, n, br, kind, cap, sp, st: kind === 'heli' ? 'AT_BASE' : 'AT_SEA', x: kind === 'heli' ? env.base[0] : env.sea[0], z: kind === 'heli' ? env.base[1] : env.sea[1], y: 0, from: null, to: null, leg: 0, legT: 0, wait: 0, aboard: 0, sorties: 0, lzI: -1, history: [], last: null });
    return A; }
  function aidRec(A, u, chose, why, saw, heard) { const k = chose + why; if (u.last === k) return; u.last = k; u.history.push({ t: Math.round(A.t * 10) / 10, saw: saw || [], heard: heard || [], chose, why }); if (u.history.length > 12) u.history.shift(); A.log.unshift({ t: Math.round(A.t), txt: (u.br === 'Navy' ? '⚓ ' : '🚁 ') + u.n + ': ' + why }); if (A.log.length > 40) A.log.length = 40; }
  function aidFly(u, to, speed) { u.from = [u.x, u.z]; u.to = to; u.leg = 0; u.legT = Math.max(4, Math.hypot(to[0] - u.x, to[1] - u.z) / speed); }
  function aidMove(u, dt) { if (!u.to) return true; u.leg = Math.min(1, u.leg + dt / u.legT); const k = u.leg < 0.5 ? 2 * u.leg * u.leg : 1 - Math.pow(-2 * u.leg + 2, 2) / 2; u.x = u.from[0] + (u.to[0] - u.from[0]) * k; u.z = u.from[1] + (u.to[1] - u.from[1]) * k; if (u.leg >= 1) { u.to = null; return true; } return false; }
  function aidStep(A, env, dt) { A.t += dt; const heard = env.heard, wx = env.rain || 0;
    // the civil authority asks first
    if (!A.requested && env.need) { A.requested = true; aidRec(A, A, 'REQUEST_AFP_SUPPORT', 'OCD Region 6: city capacity exceeded (' + env.needWhy + '): asks the AFP for air medical evacuation and a Navy ship for relief', [], ['eoc:DISPATCH']); env.say('AFP_REQUEST'); }
    for (const u of A.units) {
      if (u.kind === 'heli') { const heavy = wx >= 15, sv = ['rain ' + Math.round(wx) + ' mm/h'];
        if (!A.requested) { aidRec(A, u, 'STAND_BY', 'On standby at the base: the military moves only when the civil authority asks'); continue; }
        if (heavy && (u.st === 'AT_BASE' || u.st === 'LZ_REQUEST')) { if (u.lzI >= 0) { A.lz[u.lzI].lease = null; u.lzI = -1; } u.st = 'AT_BASE'; aidRec(A, u, 'GROUNDED_WEATHER', 'Heavy rain (' + Math.round(wx) + ' mm/h): too little visibility to land in the city; waiting it out', sv); continue; }
        if (u.st === 'AT_BASE') { if (u.sorties >= 3) { u.wait += dt; aidRec(A, u, 'REFUEL', 'Three runs flown: refuelling and crew rest'); if (u.wait < 20) continue; u.sorties = 0; u.wait = 0; }
          const lz = A.lz.filter(z => !z.lease && z.waiting > 0).sort((a, b) => (b.prio || 0) - (a.prio || 0) || b.waiting - a.waiting)[0]; if (!lz) { aidRec(A, u, 'STAND_BY', 'No landing zone has patients waiting'); continue; }
          lz.lease = { holder: u.id, granted: false, t: A.t }; u.lzI = lz.i; u.st = 'LZ_REQUEST'; aidRec(A, u, 'REQUEST_LANDING_ZONE', 'Asks the police to clear ' + lz.n + ' (' + lz.waiting + ' patients waiting); one helicopter per landing zone', [lz.n + ' ' + lz.waiting + ' waiting'], ['ocd:AFP_REQUEST']); continue; }
        if (u.st === 'LZ_REQUEST') { const lz = A.lz[u.lzI]; if (A.t - lz.lease.t < 6) { aidRec(A, u, 'WAIT_FOR_CLEAR_LZ', 'Police and barangay are moving evacuees back 50 m from ' + lz.n + ' (rotor wash)'); continue; }
          lz.lease.granted = true; aidFly(u, [lz.x, lz.z], 120); u.st = 'FLY_TO_LZ'; aidRec(A, u, 'FLY_TO_LZ', lz.n + ' cleared and leased to this helicopter: flying in', [], ['pnp:LZ_CLEAR']); continue; }
        if (u.st === 'FLY_TO_LZ') { u.y = 120; if (aidMove(u, dt)) { u.st = 'LOADING'; u.wait = 0; u.y = 0; } continue; }
        if (u.st === 'LOADING') { const lz = A.lz[u.lzI]; u.wait += dt; u.y = 0; aidRec(A, u, 'LOAD_PATIENTS', 'On the ground at ' + lz.n + ': loading the most critical patients'); if (u.wait < 8) continue;
          u.aboard = Math.min(u.cap, lz.waiting); lz.waiting -= u.aboard; lz.lease = null;   // the landing zone is released as the helicopter lifts
          const h = env.hospitals.filter(q => q.open && q.room > 0).sort((a, b) => Math.hypot(a.x - u.x, a.z - u.z) - Math.hypot(b.x - u.x, b.z - u.z))[0], ship = A.units.find(q => q.kind === 'ship' && q.st === 'RELIEF_HUB');
          u.dest = h ? { n: h.n, x: h.x, z: h.z, h } : ship ? { n: 'the Navy ship at the port', x: ship.x, z: ship.z, ship } : { n: 'the airport, for transfer to hospitals outside the city', x: env.out[0], z: env.out[1] };
          aidFly(u, [u.dest.x, u.dest.z], 120); u.st = 'FLY_TO_HOSPITAL'; aidRec(A, u, 'MEDEVAC', u.aboard + ' patients aboard; to ' + u.dest.n + (h ? ' (has room)' : ' (every city hospital is full)'), [h ? h.n + ' ' + Math.round(h.room) + ' free' : 'city hospitals full']); continue; }
        if (u.st === 'FLY_TO_HOSPITAL') { u.y = 120; if (aidMove(u, dt)) { u.y = 0; if (u.dest.h) u.dest.h.room -= u.aboard; if (u.dest.ship) u.dest.ship.aboard += u.aboard; A.flown += u.aboard; A.lz[u.lzI].flown += u.aboard; u.aboard = 0; u.sorties++; u.lzI = -1;
            aidRec(A, u, 'HANDOVER', 'Patients handed to ' + u.dest.n + '; ' + A.flown + ' flown so far'); aidFly(u, env.base, 120); u.st = 'RETURN'; } continue; }
        if (u.st === 'RETURN') { u.y = 120; if (aidMove(u, dt)) { u.y = 0; u.st = 'AT_BASE'; } continue; } }
      else { // the Navy ship
        if (!A.requested) { aidRec(A, u, 'ON_PATROL', 'On routine patrol in the strait'); continue; }
        if (heard('TSUNAMI_WARNING') && !heard('TSUNAMI_LIFTED') && u.st !== 'RELIEF_HUB') { u.st = 'AT_SEA'; aidRec(A, u, 'HOLD_IN_DEEP_WATER', 'Tsunami warning: a ship is safest in deep water; it will not enter port until the warning is lifted', ['tsunami warning'], ['phivolcs:TSUNAMI_WARNING']); continue; }
        if (u.st === 'AT_SEA') { if (!env.wharfOk) { aidRec(A, u, 'WAIT_FOR_WHARF', 'Waiting for the port to finish inspecting the wharves', [], ['port:INSPECT_WHARVES']); continue; } aidFly(u, env.berth, 25); u.st = 'TO_PORT'; aidRec(A, u, 'SAIL_TO_PORT', 'Wharves cleared: sailing in with water, food packs, tents and a medical team'); continue; }
        if (u.st === 'TO_PORT') { if (aidMove(u, dt)) { u.st = 'RELIEF_HUB'; u.aboard = u.aboard || 0; env.say('SHIP_READY'); aidRec(A, u, 'RELIEF_HUB', 'Berthed: unloading relief; the ship\'s clinic takes stable patients so hospitals keep beds for the critical'); } continue; }
        if (u.st === 'RELIEF_HUB') { A.relief += Math.round(dt * 40); A.shipPts = u.aboard; } } }
    return A; }
  const AID = { A: null, g: null, meshes: new Map(), env: null };
  function aidLZs() { const P = [['Freedom Grandstand', llToLocal(10.6941, 122.5731)], ['Jaro Plaza', [-1150, -2950]], ['Molo Plaza', [-2590, -15]], ['La Paz Plaza', [60, -1300]], ['Mandurriao Plaza', [-3300, -2400]], ['Villa Arevalo Plaza', [-5590, 1040]]];
    const E = DS.eq, inj = ((E.res && E.res.deaths) || 0) * 4.4 * 0.15, col = (E.bld || []).filter(b => b.st === 3); let tot = 0; const w = P.map(([n, p]) => { const k = 1 + col.filter(b => Math.hypot(b.x - p[0], b.z - p[1]) < 1500).length; tot += k; return k; });
    return P.map(([n, p], i) => ({ n, x: p[0], z: p[1], waiting: Math.max(0, Math.round(inj * w[i] / tot)) })); }   // the critical share of the injured, by the collapses round each open space
  function aidStart() { AID.A = null; if (!RES.on) return; const site = (() => { try { return mil70Site(); } catch (e) { return { O: [1672, 810], t: [0.485, -0.876], n: [0.876, 0.485] }; } })(), W = (a, o) => [site.O[0] + site.t[0] * a + site.n[0] * o, site.O[1] + site.t[1] * a + site.n[1] * o];
    let sea = W(-2600, 700); try { sea = mil70Out(-2600, 700); } catch (e) { }
    AID.env = { lz: aidLZs(), base: llToLocal(10.7330, 122.5450), out: llToLocal(10.7600, 122.4900), sea, berth: W(0, 90), hospitals: [], rain: 0, need: false, needWhy: '', wharfOk: false, heard: () => false, say: () => { } };
    AID.A = aidNew(AID.env); aidBuild(); }
  function aidTick(c, dt) { const A = AID.A; if (!A || !RES.on) return; const env = AID.env; try { env.rain = WX.rain || 0; } catch (e) { }
    const port = RES.minds.find(q => q.id === 'port'); env.heard = c.heard; env.say = k => c.say(k, 'ocd'); env.wharfOk = !c.shaking && c.m >= 120 && !(port && port.act === 'CLEAR_THE_WATERFRONT');
    env.need = !c.shaking && c.m >= 60 && (c.Imax >= 7 || c.allFull || c.col > 0); env.needWhy = (c.col ? c.col + ' collapses' : 'intensity ' + c.romanMax) + (c.allFull ? ', every hospital full' : '');
    env.hospitals = RES.hosp.map(h => ({ n: h.n, x: h.x, z: h.z, open: h.st === 'MASS_CASUALTY_CODE', room: h.free - h.load }));
    aidStep(A, env, dt); }
  function aidBuild() { aidClear(); AID.g = new T.Group(); scene.add(AID.g);
    for (const u of AID.A.units) { let m = null; try { m = u.kind === 'heli' ? mil70Heli(u.sp) : mil70Frigate(); } catch (e) { m = new T.Mesh(new T.BoxGeometry(u.kind === 'heli' ? 14 : 110, u.kind === 'heli' ? 3 : 14, u.kind === 'heli' ? 3 : 15), mat('#56604d')); } AID.g.add(m); AID.meshes.set(u.id, m); }
    for (const z of AID.A.lz) { const ring = new T.Mesh(new T.RingGeometry(18, 21, 48), new T.MeshBasicMaterial({ color: '#f8f9fa', side: T.DoubleSide, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -4 })); ring.rotation.x = -Math.PI / 2; ring.position.set(z.x, 0.3, z.z); AID.g.add(ring); z.ring = ring; } }
  function aidClear() { if (AID.g) { scene.remove(AID.g); AID.g.traverse(o => { if (o.geometry) o.geometry.dispose(); }); } AID.g = null; AID.meshes.clear(); }
  function aidPlace(dt) { const A = AID.A; if (!A || !AID.g) return;
    for (const u of A.units) { const m = AID.meshes.get(u.id); if (!m) continue; const moving = !!u.to; m.position.set(u.x, u.kind === 'heli' ? u.y + (moving ? 0 : 0.2) : 0, u.z);
      if (u.to) m.rotation.set(0, Math.atan2(u.to[0] - u.from[0], u.to[1] - u.from[1]), 0);
      if (m.userData.rot) m.userData.rot.rotation.y += dt * (u.st === 'AT_BASE' && !moving ? 0 : 28); if (m.userData.tr) m.userData.tr.rotation.x += dt * (u.st === 'AT_BASE' ? 0 : 90); }
    for (const z of A.lz) if (z.ring) z.ring.material.color.set(z.lease ? (z.lease.granted ? '#2b8a3e' : '#f08c00') : z.waiting > 0 ? '#f8f9fa' : '#868e96'); }
  function aidLabels(m) { const A = AID.A; if (!A) return;
    for (const z of A.lz) { const p = proj(z.x, 8, z.z); if (!p || m > 20) continue; const txt = 'Ⓗ ' + z.n + ' · ' + z.waiting + ' waiting' + (z.lease ? z.lease.granted ? ' · cleared for ' + z.lease.holder : ' · police clearing' : ''); ctx.font = '700 10px system-ui'; const w = ctx.measureText(txt).width + 12; if (isFree(p[0] - w / 2, p[1] - 9, p[0] + w / 2, p[1] + 8)) placed.push(pill(txt, p[0], p[1], z.lease ? '#2b8a3e' : '#495057', '#fff', '700 10px system-ui', 6, 17)); }
    for (const u of A.units) { const p = proj(u.x, (u.kind === 'heli' ? u.y : 0) + 25, u.z); if (!p) continue; const txt = (u.kind === 'heli' ? '🚁 ' : '⚓ ') + u.n + ' · ' + u.st.replace(/_/g, ' ').toLowerCase() + (u.aboard ? ' · ' + u.aboard + ' patients' : ''); placed.push(pill(txt, p[0], p[1], u.br === 'Navy' ? '#1c3d6e' : '#3b4a2f', '#fff', '700 10px system-ui', 6, 17)); } }
  function aidHtml() { const A = AID.A; if (!A) return ''; const rec = u => u.history.length ? '<span class="mut">' + esc(u.history[u.history.length - 1].why) + '</span>' : '';
    return '<h4>Air Force and Navy · humanitarian support under civil authority</h4><p class="mut">' + (A.requested ? 'Requested by OCD Region 6. ' : 'Not requested yet: the military acts only when the civil authority asks. ') + A.flown + ' patients flown · ' + A.relief.toLocaleString() + ' relief packs unloaded' + (A.shipPts ? ' · ' + A.shipPts + ' patients in the ship\'s clinic' : '') + '</p>'
      + (A.history.length ? '<div class="rec"><b>🏛 OCD Region 6</b> · ' + esc(A.history[A.history.length - 1].why) + '</div>' : '') + A.units.map(u => '<div class="rec" style="border-color:' + (u.br === 'Navy' ? '#1c3d6e' : '#3b4a2f') + '"><b>' + (u.kind === 'heli' ? '🚁 ' : '⚓ ') + esc(u.n) + ' (' + u.br + ')</b> · <b>' + esc(u.st.replace(/_/g, ' ').toLowerCase()) + '</b><br>' + rec(u) + '</div>').join('')
      + '<p class="mut">Landing zones: ' + A.lz.map(z => esc(z.n) + ' ' + z.waiting + ' waiting' + (z.lease ? ' (' + (z.lease.granted ? 'cleared' : 'clearing') + ' for ' + z.lease.holder + ')' : '')).join(' · ') + '</p>'; }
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
  function disposeOwn(o) { if (o.userData && o.userData.shared) return; for (const c of o.children) disposeOwn(c); if (o.geometry) o.geometry.dispose(); const m = o.material; if (m && m !== VMAT && !Array.isArray(m)) { if (m.map) m.map.dispose(); m.dispose(); } }   // only what the lab made: VMAT and the people's parts are shared with the city
  function labStop(quiet) { if (LAB.g) { scene.remove(LAB.g); disposeOwn(LAB.g); } LAB.g = null; LAB.W = null; LAB.meshes.clear(); if (!quiet) render(); invalidate(); }
  /* ---- the lab's view: the app's own detailed models (the fleet jeepney, the van body, the bike and rider, rigged people); simple shapes only if those are missing */
  function mat(c, o) { return new T.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.7 }, o || {})); }
  function vInst(geo, col) { if (!geo.getAttribute('aState')) geo.setAttribute('aState', new T.InstancedBufferAttribute(new Float32Array(2), 2));
    const m = new T.InstancedMesh(geo, VMAT, 1); m.frustumCulled = false; m.count = 1; m.setMatrixAt(0, new T.Matrix4()); m.setColorAt(0, new T.Color(col)); m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; m.castShadow = true; m.receiveShadow = true; m.renderOrder = 10; return m; }
  function paintMat(c, o) { return new T.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }, o || {})); }   // road paint drawn over the road without flicker
  function signTex(lines, bg, fg) { const c = document.createElement('canvas'); c.width = 512; c.height = 512; const x = c.getContext('2d'); x.fillStyle = bg; x.fillRect(0, 0, 512, 512); x.lineWidth = 18; x.strokeStyle = fg; x.strokeRect(24, 24, 464, 464); x.fillStyle = fg; x.textAlign = 'center'; x.textBaseline = 'middle';
    lines.forEach((l, i) => { x.font = (l[1] || 700) + ' ' + l[0] + 'px system-ui,Arial,sans-serif'; x.fillText(l[2], 256, 256 + (i - (lines.length - 1) / 2) * l[0] * 1.15); }); const t = new T.CanvasTexture(c); t.anisotropy = 8; t.colorSpace = T.SRGBColorSpace || t.colorSpace; return t; }
  function labPaint() { const q = LAB.q, yaw = Math.atan2(q.tx, q.tz);
    const flat = (x, z, along, across, m, y) => { const g = new T.PlaneGeometry(across, along); g.rotateX(-Math.PI / 2); const o = new T.Mesh(g, m); const p = labWorld(x, z); o.position.set(p[0], y || 0.035, p[1]); o.rotation.y = yaw; o.receiveShadow = true; LAB.g.add(o); return o; };
    const white = paintMat('#f1f3f5'), yellow = paintMat('#f2c230'), green = paintMat('#2f8f46', { roughness: 0.95 });
    for (let z = 0.25; z < 8; z += 1.0) flat(0, z + 0.25, 3, 0.5, white);   // zebra bars, 3 m long along the road, 0.5 m wide, 0.5 m gaps
    flat(G.STOP, 1.6, 0.3, 3.2, white); flat(-14, 4.0, 26, 1.5, green, 0.03);   // stop line; the green bike lane
    for (let x = -26; x < -2; x += 3) { flat(x, 3.2, 1.6, 0.12, white); } flat(-14, 4.8, 26, 0.12, white); flat(-14, 4.85, 26, 0.1, yellow); flat(-14, 5.0, 26, 0.1, yellow);   // lane line, bike-lane edge, double centre line
    const ps = labWorld(-8, -1.4), pole = new T.Mesh(new T.CylinderGeometry(0.035, 0.035, 2.6, 16), new T.MeshStandardMaterial({ color: '#9aa1a8', roughness: 0.35, metalness: 0.8 })); pole.position.set(ps[0], 1.3, ps[1]); pole.castShadow = true; LAB.g.add(pole);
    const sign = new T.Mesh(new T.PlaneGeometry(0.75, 0.75), new T.MeshStandardMaterial({ map: signTex([[96, 900, 'SCHOOL'], [96, 900, 'ZONE'], [70, 700, '20 kph']], '#f6c915', '#111'), roughness: 0.6, side: T.DoubleSide }));
    sign.position.set(ps[0], 2.35, ps[1]); sign.rotation.y = yaw + Math.PI; sign.castShadow = true; LAB.g.add(sign);
    for (const dx of [-1.6, 1.6]) { const k = labWorld(dx, -0.12), b = new T.Mesh(new T.CylinderGeometry(0.09, 0.11, 0.9, 20), new T.MeshStandardMaterial({ color: '#f1f3f5', roughness: 0.5 })); b.position.set(k[0], 0.45, k[1]); b.castShadow = true; LAB.g.add(b); }   // bollards at the kerb ramp
    }
  function person(a, role, id) { let g = null; try { g = termPerson(LAB.g, id, role); } catch (e) { g = null; }
    if (g) g.userData.shared = true;   // its meshes and materials belong to the app: never disposed here
    if (!g) { g = new T.Group(); const b = new T.Mesh(new T.CapsuleGeometry ? new T.CapsuleGeometry(0.2, 1.0, 8, 16) : new T.CylinderGeometry(0.2, 0.2, 1.4, 16), mat(role === 'enforcer' ? '#1864ab' : '#f8f9fa')); b.position.y = 0.75; g.add(b); LAB.g.add(g); }
    return { g, kind: 'person' }; }
  function wheelsFor(g, R, tw, xw, axles, hub) { const W = []; let geo = null; try { geo = VEH.carWheel(R, tw, 0.24, hub || 'steel'); } catch (e) { return W; }
    for (const z of axles) for (const side of [-1, 1]) { const w = vInst(geo, '#f2f2f2'); w.position.set(side * xw, R, z); w.rotation.y = side < 0 ? Math.PI : 0; g.add(w); W.push(w); } return W; }
  function labMesh(a) { const g = new T.Group(); let o = { g, kind: 'veh', wheels: [], body: null, R: 0.35, spin: 0 };
    try {
      if (a.role === 'DRIVER') { const J = FLEET_JEEP, b = vInst(fleetJeepBody(false), '#b8262b'); g.add(b); o.body = b; o.R = J.R; o.wheels = wheelsFor(g, J.R, J.tw, J.W / 2 - J.tw / 2 - 0.02, J.axles); }
      else if (a.role === 'EMERGENCY') { const S = VEH.specs.VAN, b = vInst(VEH.carBody(S), '#f8f9fa'); g.add(b); o.body = b; o.R = S.R; o.wheels = wheelsFor(g, S.R, S.tw, S.W / 2 - S.tw / 2 - 0.02, [S.zf, S.zr], 'alloy');
        const red = new T.MeshStandardMaterial({ color: '#c92a2a', roughness: 0.5 }); for (const sx of [-1, 1]) { const st = new T.Mesh(new T.BoxGeometry(0.01, 0.16, S.L * 0.86), red); st.position.set(sx * (S.W / 2 + 0.005), 0.98, 0.1); g.add(st); }
        o.bar = []; for (const [sx, c] of [[-0.32, '#ff2d2d'], [0.32, '#2d6bff']]) { const l = new T.Mesh(new T.BoxGeometry(0.5, 0.11, 0.24), new T.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.2, roughness: 0.3 })); l.position.set(sx, 2.02, 0.45); g.add(l); o.bar.push(l); } }
      else if (a.role === 'CYCLIST') { const b = vInst(pgnBikeGeo(), '#2f9e44'); g.add(b); o.body = b; o.kind = 'bike'; }
      else return person(a, a.role === 'ENFORCER' ? 'enforcer' : 'student', a.role === 'ENFORCER' ? 4401 : a.id === 'stu_2' ? 1762 : 1703);
    } catch (e) { if (!labMesh.warned) { labMesh.warned = 1; console.warn('v19.76 lab models (using simple shapes)', e); } while (g.children.length) g.remove(g.children[0]); const box = new T.Mesh(new T.BoxGeometry(a.wid || 0.6, a.h * 0.8, a.len || 1), mat(a.role === 'EMERGENCY' ? '#f8f9fa' : a.role === 'CYCLIST' ? '#2f9e44' : '#b8262b')); box.position.y = a.h * 0.42; box.castShadow = true; g.add(box); }
    LAB.g.add(g); return o; }
  function labPlace(al) { const W = LAB.W, q = LAB.q; if (!W || !q) return; const yaw = Math.atan2(q.tx, q.tz), across = Math.atan2(-q.nx, -q.nz), clockT = W.C.now + W.C.acc, blink = Math.floor(performance.now() / 260) % 2;
    for (const a of W.agents) { const o = LAB.meshes.get(a.id); if (!o) continue; o.g.visible = a.active; if (!a.active) continue;
      const x = a.px + (a.x - a.px) * al, z = a.pz + (a.z - a.pz) * al, p = labWorld(x, z);
      if (o.kind === 'person') { const moving = Math.hypot(a.x - a.px, a.z - a.pz) > 0.004, back = a.z < a.pz - 0.004; o.g.position.set(p[0], 0, p[1]); o.g.rotation.set(0, a.role === 'ENFORCER' ? across + 0.9 : back ? across + Math.PI : across, 0);
        try { termPersonPose(o.g, moving, clockT); const u = o.g.userData; if (u && u.v2) { if (a.role === 'ENFORCER' && a.state === 'WAVE_GO') { u.arms[1].rotation.set(-1.45, 0, -0.1 - 0.35 * Math.sin(clockT * 5)); u.elbows[1].rotation.x = -0.15; u.arms[0].rotation.set(-1.4, 0, 0.6); u.elbows[0].rotation.x = -0.2; }
          else if (a.role === 'STUDENT' && (a.state === 'PEEK' || a.state === 'REQUEST_CROSS')) { u.head.rotation.y = 0.75; if (a.state === 'REQUEST_CROSS') { u.arms[1].rotation.set(-2.6, 0, -0.2); u.elbows[1].rotation.x = -0.2; } }
          else if (a.role === 'STUDENT' && (a.state === 'HOLD_WAIT' || a.state === 'ABORT_EMERGENCY')) u.head.rotation.y = 0.6 * Math.sin(clockT * 0.9); } } catch (e) { }
        continue; }
      o.g.position.set(p[0], 0, p[1]); o.g.rotation.set(0, a.dir < 0 ? yaw + Math.PI : yaw, 0); o.spin += Math.abs(a.x - (o.lx == null ? a.x : o.lx)) / (o.R || 0.35); o.lx = a.x; for (const w of o.wheels) w.rotation.x = o.spin;
      if (o.body) { const st = o.body.geometry.getAttribute('aState'); if (st) { const brake = a.acc < -0.4 || (a.v < 0.05) ? 1 : 0; if (st.array[0] !== brake) { st.array[0] = brake; st.needsUpdate = true; } } }
      if (o.kind === 'bike') o.g.rotation.z = 0;
      if (o.bar) { o.bar[0].material.emissiveIntensity = blink ? 3 : 0.15; o.bar[1].material.emissiveIntensity = blink ? 0.15 : 3; } } }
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
  /* ==================================================================================================
     TIER 3 · THE COMMANDER (v19.78). A slow, asynchronous planner over the fast minds:
       Tier 1  the minds (10 Hz): people, drivers, hospitals, schools, responders, Air Force and Navy
       Tier 2  the verifier (deterministic): checks every directive against the live world before it acts
       Tier 3  the commander (every ~30 scenario minutes or on a new hazard): Claude, ChatGPT, a local model
               or the built-in rule commander, all answering one strict schema
     Directives are advice to the minds, never puppetry: a helicopter still needs its landing-zone lease,
     weather still grounds it, a hospital still diverts when full. The commander can only change what the
     verifier lets through, and every change can be undone.
     ================================================================================================== */
  const CMD_ACTIONS = { throttle_cordon: 'traffic', reroute_puv_loop: 'traffic', activate_counterflow: 'traffic', broadcast_evac_advisory: 'npc_advisory', hold_students_in_place: 'npc_advisory',
    dispatch_ems: 'ems', assign_heli_lz: 'afp_relief', deploy_navy_shore_point: 'afp_relief', boost_pump_station: 'drainage' };
  const CMD_HIGH = { broadcast_evac_advisory: 1, hold_students_in_place: 1, activate_counterflow: 1 };   // always need a person's click
  const CMD_SCHEMA = { type: 'object', additionalProperties: false, required: ['situationAssessment', 'priority', 'directives', 'verificationNotes'],
    properties: { situationAssessment: { type: 'string' }, priority: { type: 'string', enum: ['traffic', 'crowd_safety', 'disaster_rescue', 'multi_crisis'] },
      directives: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['domain', 'action', 'targetId', 'parameter', 'reason', 'evidence', 'confidence'],
        properties: { domain: { type: 'string', enum: ['traffic', 'npc_advisory', 'ems', 'afp_relief', 'drainage'] }, action: { type: 'string', enum: Object.keys(CMD_ACTIONS) }, targetId: { type: 'string' }, parameter: { type: 'string' }, reason: { type: 'string' },
          evidence: { type: 'array', items: { type: 'string' } }, confidence: { type: 'string', enum: ['low', 'medium', 'high'] } } } },
      verificationNotes: { type: 'string' } } };
  const CMD_SYSTEM = 'You are the planning cell of the Iloilo City emergency operations center, working inside a disaster simulator. You receive a compact JSON snapshot of the simulated city. '
    + 'Return directives that reduce harm in the next 30 minutes. Rules: use only ids listed in snapshot.catalog for targetId; cite in evidence the snapshot paths (dot paths such as "hazards.flooded" or "health.hospitals") that justify each directive; '
    + 'prefer few, high-value directives (at most 6); never route anyone, land a helicopter or send a ship into flooded, damaged or tsunami-warned places; the Air Force and Navy act only after resources.afp.requested is true; '
    + 'parameter formats: throttle_cordon "0.0".."1.0" (share of normal inflow kept); dispatch_ems a whole number of units; boost_pump_station "on"; assign_heli_lz "priority"; hold_students_in_place minutes "15".."240"; broadcast_evac_advisory a short message under 140 characters; others "". '
    + 'If nothing should change, return an empty directives list and say why in situationAssessment. A deterministic verifier will reject anything unsafe, ungrounded or outside the catalog.';
  const CMD = { mode: 'advise', provider: 'rules', model: { claude: 'claude-opus-5-5', openai: '', ollama: 'llama3.1' }, endpoint: 'http://localhost:11434', everyMin: 30, ver: 0, inflight: false, last: null, lastMin: -1e9, lastFp: '', log: [], undo: [], pending: [], mem: null, err: '' };
  function cmdKey() { try { return sessionStorage.getItem('sai-cmd-key-' + CMD.provider) || ''; } catch (e) { return ''; } }   // the key lives only for this browser tab
  function cmdSetKey(v) { try { if (v) sessionStorage.setItem('sai-cmd-key-' + CMD.provider, v); else sessionStorage.removeItem('sai-cmd-key-' + CMD.provider); } catch (e) { } }
  /* ---- the snapshot: what Tier 3 may know, compact and grounded (every id it may use is in catalog) */
  function cmdWorld() { const E = DS.eq, depth = (x, z) => { try { return WX.F > 0.0005 ? wxD(x, z) : 0; } catch (e) { return 0; } }, r1 = v => Math.round(v * 10) / 10;
    const lz = AID.A ? AID.A.lz.map(z => ({ id: 'lz_' + z.n.toLowerCase().replace(/[^a-z]+/g, '_').replace(/_+$/, ''), n: z.n, waiting: z.waiting, lease: z.lease ? z.lease.holder : null, depthM: r1(depth(z.x, z.z)), ref: z })) : [];
    let pumps = []; try { pumps = DRN_PS.map(q => ({ id: q[0], on: !!drnOn(q), pending: q[4] !== 'running', depthM: r1(depth(q[5], q[6])) })); } catch (e) { }
    let gates = []; try { gates = PV_GATES.map(g => ({ id: g.id, share: Math.round((PV.set.shares[g.id] || 0) * 100) / 100, k: CMD.gateK && CMD.gateK[g.id] != null ? CMD.gateK[g.id] : 1 })); } catch (e) { }
    let ems = { ambulance: 0, fire: 0 }; try { for (const u of EMS.units) if (u.st === 'avail') { if (/fire|bfp/i.test((u.K && (u.K.short || u.K.n)) || '')) ems.fire++; else ems.ambulance++; } } catch (e) { }
    const eng = RES.minds.find(q => q.id === 'eng'), bridgesClosed = !!(eng && /CLOSE_BRIDGES/.test(eng.act)), heard = new Set(RES.bus.map(b => b.intent)), tsunamiWarning = (heard.has('TSUNAMI_WARNING') || heard.has('TSUNAMI_EVAC')) && !heard.has('TSUNAMI_LIFTED');
    const ship = AID.A && AID.A.units.find(u => u.kind === 'ship'), helis = AID.A ? AID.A.units.filter(u => u.kind === 'heli') : [];
    const sch = { onCampus: 0, accounted: 0, missing: 0, phases: {}, flooded: [] }; for (const x of SCH.list) { sch.onCampus += x.present; sch.accounted += x.accounted; sch.missing += Math.max(0, x.miss - x.found); sch.phases[x.phase] = (sch.phases[x.phase] || 0) + 1; if (depth(x.x, x.z) > 0.3) sch.flooded.push('sch_' + x.i); }
    const W = { v: CMD.ver, simMin: Math.round(dsMin(E)), mode: SCH.mode,
      hazards: { quake: { M: E.M, mmiMax: SCH.list.length ? r1(Math.max(...SCH.list.map(x => x.I))) : 0, shaking: E.t < E.dur }, tsunamiWarning, rainMmH: Math.round((WX && WX.rain) || 0), tideM: (() => { try { return TD.on ? r1(tdL()) : null; } catch (e) { return null; } })(),
        flooded: lz.filter(z => z.depthM > 0.3).map(z => z.id).concat(pumps.filter(p => p.depthM > 0.3).map(p => 'pump_' + p.id)), bridgesClosed, collapses: (E.res && E.res.n && E.res.n[3]) || 0 },
      traffic: { cordonVolPct: (() => { try { return Math.round(PV.set.vol); } catch (e) { return null; } })(), gates: gates.map(g => g.id + ':' + g.k) },
      schools: { onCampus: sch.onCampus, accounted: sch.accounted, missing: sch.missing, phases: sch.phases, flooded: sch.flooded.slice(0, 8) },
      health: { hospitals: RES.hosp.map(h => h.s + ':' + h.st + (h.load > h.free ? ':over' : '')) },
      drainage: { pumps: pumps.map(p => p.id + ':' + (p.pending ? 'pending' : p.on ? 'on' : 'off')) },
      resources: { ems, afp: { requested: !!(AID.A && AID.A.requested), helisReady: helis.filter(u => u.st === 'AT_BASE').length, ship: ship ? ship.st : null }, lz: lz.map(z => z.id + ':' + z.waiting + (z.lease ? ':leased' : '')) },
      recalled: cmdRecall(),
      catalog: { gates: gates.map(g => g.id), pumps: pumps.map(p => p.id), lz: lz.map(z => z.id), schools: ['ALL'].concat(SCH.list.map(x => 'sch_' + x.i)), hospitals: RES.hosp.map(h => h.s), coast: ['coast'], port: ['port'], puvLoops: ['ALL'] } };
    Object.defineProperty(W, '_ref', { value: { lz, pumps, gates } }); return W; }
  function cmdSize(W) { return JSON.stringify(W).length; }   // about four characters a token
  function cmdCompact(W) { const out = JSON.parse(JSON.stringify(W)); if (cmdSize(out) > 3600) { out.catalog.schools = ['ALL'].concat(out.schools.flooded); } if (cmdSize(out) > 3600) out.recalled = out.recalled.slice(0, 1); return out; }   // ~800 tokens
  /* ---- Tier 2: the verifier (pure; tests call it with synthetic worlds) */
  function cmdPath(W, p) { return String(p).split('.').reduce((o, k) => o == null ? undefined : o[k], W); }
  function cmdVerify(dirs, W) { const out = [], seen = new Set(); let emsLeft = (W.resources.ems.ambulance || 0) + (W.resources.ems.fire || 0); const flooded = new Set(W.hazards.flooded || []);
    for (const d of (dirs || []).slice(0, 8)) { const no = r => { out.push({ d, ok: false, why: r }); };
      if (!d || !CMD_ACTIONS[d.action]) { no('Unknown action'); continue; }
      if (CMD_ACTIONS[d.action] !== d.domain) { no('Domain ' + d.domain + ' does not own ' + d.action); continue; }
      const key = d.action + '|' + d.targetId; if (seen.has(key)) { no('Duplicate of an earlier directive'); continue; } seen.add(key);
      const ev = (d.evidence || []).filter(p => cmdPath(W, p) !== undefined); if (!ev.length) { no('Ungrounded: none of its evidence paths (' + ((d.evidence || []).join(', ') || 'none') + ') exist in the snapshot'); continue; }
      const C = W.catalog, inC = (list, id) => (C[list] || []).indexOf(id) >= 0, p = String(d.parameter || '').trim();
      if (d.action === 'activate_counterflow') { no('Not modelled: this simulator has no counterflow lanes, so the directive could not be carried out'); continue; }
      if (d.action === 'throttle_cordon') { if (!inC('gates', d.targetId)) { no('No cordon gate "' + d.targetId + '"'); continue; } const k = Number(p); if (!/^\d*\.?\d+$/.test(p) || !(k >= 0 && k <= 1)) { no('throttle_cordon needs 0.0–1.0'); continue; } if (k < 0.2) { no('Below 0.2 the cordon is nearly shut: ambulances and relief trucks must still get in'); continue; } }
      if (d.action === 'boost_pump_station') { if (!inC('pumps', d.targetId)) { no('No pump station "' + d.targetId + '"'); continue; } const ps = (W.drainage.pumps || []).find(s => s.split(':')[0] === d.targetId) || ''; if (/pending/.test(ps)) { no(d.targetId + ' is not yet handed over: it cannot be run'); continue; } if (/:on$/.test(ps)) { no(d.targetId + ' is already running'); continue; } if (flooded.has('pump_' + d.targetId)) { no(d.targetId + ' is itself under water: crews cannot reach it safely'); continue; } }
      if (d.action === 'assign_heli_lz') { if (!inC('lz', d.targetId)) { no('No landing zone "' + d.targetId + '"'); continue; } if (!W.resources.afp.requested) { no('The Air Force acts only after OCD Region 6 asks: not requested yet'); continue; } if (flooded.has(d.targetId)) { no(d.targetId + ' is flooded: unsafe landing zone'); continue; } if (W.hazards.rainMmH >= 15) { no('Heavy rain: helicopters are grounded'); continue; } }
      if (d.action === 'deploy_navy_shore_point') { if (!inC('port', d.targetId)) { no('Only the port has a berth for the ship in this simulator'); continue; } if (!W.resources.afp.requested) { no('The Navy acts only after OCD Region 6 asks: not requested yet'); continue; } if (W.hazards.tsunamiWarning) { no('Tsunami warning: the ship stays in deep water'); continue; } }
      if (d.action === 'dispatch_ems') { if (!inC('lz', d.targetId) && !inC('hospitals', d.targetId)) { no('No landing zone or hospital "' + d.targetId + '"'); continue; } const n = Number(p); if (!/^\d+$/.test(p) || n < 1) { no('dispatch_ems needs a whole number of units'); continue; } if (n > emsLeft) { no('Only ' + emsLeft + ' units are free'); continue; } emsLeft -= n; }
      if (d.action === 'hold_students_in_place') { if (!inC('schools', d.targetId)) { no('No school "' + d.targetId + '"'); continue; } const n = Number(p); if (!/^\d+$/.test(p) || n < 15 || n > 240) { no('hold_students_in_place needs 15–240 minutes'); continue; } if (!W.schools.onCampus) { no('No learners on campus'); continue; } }
      if (d.action === 'broadcast_evac_advisory') { if (!inC('coast', d.targetId) && !inC('lz', d.targetId) && !inC('schools', d.targetId)) { no('No place "' + d.targetId + '" to advise'); continue; } if (!p || p.length > 140 || /<|>|https?:/i.test(p)) { no('Advisory text must be plain and under 140 characters'); continue; } }
      if (d.action === 'reroute_puv_loop' && !inC('puvLoops', d.targetId)) { no('No jeepney loop "' + d.targetId + '"'); continue; }
      out.push({ d, ok: true, why: 'Grounded in ' + ev.join(', '), high: !!CMD_HIGH[d.action], effect: /reroute_puv_loop|dispatch_ems|deploy_navy_shore_point|broadcast_evac_advisory/.test(d.action) ? 'advisory' : 'applied' }); }
    for (const d of (dirs || []).slice(8)) out.push({ d, ok: false, why: 'More than 8 directives in one cycle' });
    return out; }
  /* ---- a minimal validator for the strict schema (local models do not always obey) */
  function cmdValid(o, s) { s = s || CMD_SCHEMA; if (s.type === 'object') { if (!o || typeof o !== 'object' || Array.isArray(o)) return false; for (const k of s.required || []) if (!(k in o)) return false; for (const k in o) { if (!s.properties[k]) return false; if (!cmdValid(o[k], s.properties[k])) return false; } return true; }
    if (s.type === 'array') return Array.isArray(o) && o.every(v => cmdValid(v, s.items)); if (s.type === 'string') return typeof o === 'string' && (!s.enum || s.enum.indexOf(o) >= 0); return true; }
  /* ---- Tier 3 providers. The built-in commander needs no network; the others send the snapshot (no personal data) to the endpoint you chose */
  function cmdRules(W) { const D = [], bad = cmdBadActions(), add = (action, targetId, parameter, reason, evidence, confidence) => { if (bad.has(action)) return; D.push({ domain: CMD_ACTIONS[action], action, targetId, parameter, reason, evidence, confidence: confidence || 'medium' }); };
    if (W.hazards.tsunamiWarning) add('broadcast_evac_advisory', 'coast', 'Tsunami warning: walk inland now, away from the strait; do not wait to see the sea.', 'Coastal barangays face the strait', ['hazards.tsunamiWarning'], 'high');   /* life safety first */
    for (const s of W.drainage.pumps) { const [id, st] = s.split(':'); if (st === 'off' && !W.hazards.flooded.includes('pump_' + id) && (W.hazards.rainMmH >= 7.5 || W.hazards.flooded.length)) add('boost_pump_station', id, 'on', 'Rain or flooding with a pump idle', ['drainage.pumps', 'hazards.rainMmH'], 'high'); }
    if (W.resources.afp.requested && W.hazards.rainMmH < 15) { const best = W.resources.lz.map(s => s.split(':')).filter(a => !W.hazards.flooded.includes(a[0]) && !a[2] && +a[1] > 0).sort((a, b) => b[1] - a[1])[0]; if (best) add('assign_heli_lz', best[0], 'priority', best[1] + ' critical patients wait there and it is dry', ['resources.lz', 'hazards.flooded'], 'high'); }
    if (W.resources.afp.requested && !W.hazards.tsunamiWarning && W.resources.afp.ship === 'AT_SEA') add('deploy_navy_shore_point', 'port', '', 'No tsunami warning: bring the relief ship to the port', ['hazards.tsunamiWarning', 'resources.afp.ship'], 'medium');
    if (W.hazards.bridgesClosed && W.mode === 'real') for (const g of ['ungka', 'tagbak']) if (W.catalog.gates.includes(g)) add('throttle_cordon', g, '0.5', 'Bridges closed: halve private inflow so ambulances keep moving', ['hazards.bridgesClosed', 'traffic.gates'], 'medium');
    if (W.schools.onCampus && (W.hazards.flooded.length || W.hazards.bridgesClosed) && W.hazards.quake.mmiMax >= 5) add('hold_students_in_place', 'ALL', '120', 'Streets flooded or bridges shut: learners are safer at school than on the road', ['schools.onCampus', 'hazards.bridgesClosed'], 'medium');
    const crit = W.resources.lz.map(s => s.split(':')).filter(a => +a[1] > 0 && !W.hazards.flooded.includes(a[0])).sort((a, b) => b[1] - a[1])[0], free = W.resources.ems.ambulance; if (crit && free > 0) add('dispatch_ems', crit[0], String(Math.min(free, 2)), 'Most critical patients waiting at an open space', ['resources.lz', 'resources.ems'], 'medium');
    D.splice(6); const n = D.length; return { situationAssessment: 'Built-in commander: ' + (n ? n + ' directive' + (n > 1 ? 's' : '') + ' from the rules' + (bad.size ? ' (skipping ' + [...bad].join(', ') + ': poor past outcomes)' : '') : 'nothing to change'), priority: W.hazards.tsunamiWarning || (W.hazards.flooded.length && W.hazards.quake.mmiMax >= 6) ? 'multi_crisis' : W.resources.afp.requested ? 'disaster_rescue' : 'traffic', directives: D, verificationNotes: 'Deterministic rules; same snapshot, same plan.' }; }
  async function cmdCall(W) { const key = cmdKey(), user = JSON.stringify(W), ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 25000);
    try {
      if (CMD.provider === 'claude') { if (!key) throw new Error('Add a Claude API key for this tab');
        const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true' },
          body: JSON.stringify({ model: CMD.model.claude || 'claude-opus-5-5', max_tokens: 4000, fallbacks: 'default', system: CMD_SYSTEM, output_config: { effort: 'low', format: { type: 'json_schema', schema: CMD_SCHEMA } }, messages: [{ role: 'user', content: user }] }) });
        const j = await r.json(); if (!r.ok) throw new Error('Claude ' + r.status + ': ' + ((j.error && j.error.message) || ''));
        if (j.stop_reason === 'refusal') throw new Error('Claude declined this request' + (j.stop_details && j.stop_details.category ? ' (' + j.stop_details.category + ')' : ''));
        if (j.stop_reason === 'max_tokens') throw new Error('Claude ran out of output tokens');
        const t = (j.content || []).find(b => b.type === 'text'); return { text: t ? t.text : '', model: j.model }; }
      if (CMD.provider === 'openai') { if (!key) throw new Error('Add an OpenAI API key for this tab'); if (!CMD.model.openai) throw new Error('Type the OpenAI model name');
        const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
          body: JSON.stringify({ model: CMD.model.openai, messages: [{ role: 'system', content: CMD_SYSTEM }, { role: 'user', content: user }], response_format: { type: 'json_schema', json_schema: { name: 'commander_response', strict: true, schema: CMD_SCHEMA } } }) });
        const j = await r.json(); if (!r.ok) throw new Error('OpenAI ' + r.status + ': ' + ((j.error && j.error.message) || '')); const m = j.choices && j.choices[0] && j.choices[0].message; if (m && m.refusal) throw new Error('Model declined: ' + m.refusal); return { text: m ? m.content : '', model: j.model }; }
      if (CMD.provider === 'ollama') { const r = await fetch(String(CMD.endpoint).replace(/\/+$/, '') + '/api/chat', { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: CMD.model.ollama, stream: false, format: CMD_SCHEMA, messages: [{ role: 'system', content: CMD_SYSTEM }, { role: 'user', content: user }] }) });
        const j = await r.json(); if (!r.ok) throw new Error('Local model ' + r.status + ': ' + (j.error || '')); return { text: j.message ? j.message.content : '', model: j.model }; }
      return { text: JSON.stringify(cmdRules(W)), model: 'built-in rules' };
    } finally { clearTimeout(to); } }
  async function cmdAsk(why) { if (CMD.inflight || !RES.on) return; CMD.inflight = true; CMD.err = ''; CMD.ver++; const sent = cmdCompact(cmdWorld()), t0 = performance.now(), simMin = sent.simMin; render();
    try { const r = await cmdCall(sent); let o = null; try { o = JSON.parse(r.text); } catch (e) { throw new Error('The answer was not JSON'); } if (!cmdValid(o)) throw new Error('The answer does not match the schema');
      const now = cmdWorld(), V = cmdVerify(o.directives, now);   // verified against the world as it is now, not as it was when asked
      CMD.last = { o, V, provider: CMD.provider, model: r.model, ms: Math.round(performance.now() - t0), sentChars: cmdSize(sent), why, simMin, staleMin: Math.max(0, now.simMin - simMin) };
      CMD.lastMin = now.simMin; CMD.lastFp = cmdFp(now).join(','); cmdLog('🧭 ' + (r.model || CMD.provider) + ' · ' + o.directives.length + ' directives, ' + V.filter(v => v.ok).length + ' passed the verifier (' + CMD.last.ms + ' ms)');
      if (CMD.mode === 'auto') for (const v of V) if (v.ok && !v.high) cmdApply(v);
    } catch (e) { CMD.err = String(e.message || e); cmdLog('⚠ ' + CMD.err); }
    finally { CMD.inflight = false; render(); } }
  /* ---- execution, with an undo for each change */
  function cmdApply(v) { if (v.applied || !v.ok) return; const d = v.d, W = cmdWorld(), re = cmdVerify([d], W)[0]; if (!re.ok) { v.ok = false; v.why = 'Re-checked before acting: ' + re.why; render(); return; }   // the world may have moved since
    const say = (k, from) => { if (!RES.bus.some(b => b.intent === k)) RES.bus.push({ intent: k, from: from || 'eoc', t: Math.round(DS.eq.t), m: Math.round(dsMin(DS.eq)) }); };
    try {
      if (d.action === 'throttle_cordon') { CMD.gateK = CMD.gateK || {}; const g = d.targetId, s0 = Object.assign({}, PV.set.shares), v0 = PV.set.vol, k = +d.parameter; CMD.gateK[g] = k; PV.set.shares[g] = (s0[g] || 0) * k; let t0 = 0, t1 = 0; for (const q of PV_GATES) { t0 += s0[q.id] || 0; t1 += PV.set.shares[q.id] || 0; } if (t0 > 0) PV.set.vol = v0 * t1 / t0;   // fewer cars at that gate, the rest unchanged
        CMD.undo.push(() => { PV.set.shares = s0; PV.set.vol = v0; delete CMD.gateK[g]; }); }
      else if (d.action === 'boost_pump_station') { const had = DRN.en[d.targetId], sc = DRN.scen; DRN.en[d.targetId] = true; if (DRN.scen === 'none') DRN.scen = 'custom'; CMD.undo.push(() => { if (had === undefined) delete DRN.en[d.targetId]; else DRN.en[d.targetId] = had; DRN.scen = sc; }); }
      else if (d.action === 'assign_heli_lz') { const z = W._ref.lz.find(q => q.id === d.targetId); if (z) { z.ref.prio = 1; CMD.undo.push(() => { z.ref.prio = 0; }); } }
      else if (d.action === 'deploy_navy_shore_point') { say('NAVY_TO_PORT'); }
      else if (d.action === 'hold_students_in_place') { const until = dsMin(DS.eq) + +d.parameter; SCH.holdUntil = until; say('HOLD_STUDENTS'); CMD.undo.push(() => { SCH.holdUntil = 0; }); }
      else if (d.action === 'broadcast_evac_advisory') { say('EVAC_ADVISORY'); toast('📣 City advisory (' + d.targetId + '): ' + d.parameter); }
      else if (d.action === 'dispatch_ems') { say('EMS_TASKED'); }
      else if (d.action === 'reroute_puv_loop') { say('PUV_REROUTE'); }
      v.applied = true; cmdLog('✔ ' + d.action + ' → ' + d.targetId + (d.parameter ? ' (' + d.parameter + ')' : '')); cmdEpisodeStart(d);
    } catch (e) { v.why = 'Could not apply: ' + e.message; v.ok = false; } render(); }
  function cmdUndoAll() { while (CMD.undo.length) { try { CMD.undo.pop()(); } catch (e) { } } if (CMD.last) for (const v of CMD.last.V) v.applied = false; cmdLog('↩ Every commander change undone'); render(); }
  function cmdLog(t) { CMD.log.unshift({ m: Math.round(dsMin(DS.eq)), t }); if (CMD.log.length > 30) CMD.log.length = 30; }
  /* ---- episodic memory: what was tried, in what situation, and how it went 30 scenario minutes later */
  function cmdFp(W) { return [W.hazards.quake.mmiMax / 10, Math.min(1, W.hazards.rainMmH / 30), Math.min(1, W.hazards.flooded.length / 6), W.hazards.bridgesClosed ? 1 : 0, W.hazards.tsunamiWarning ? 1 : 0, Math.min(1, (W.health.hospitals.filter(s => /over|SURGE|DIVERT/.test(s)).length) / Math.max(1, W.health.hospitals.length))].map(v => Math.round(v * 100) / 100); }
  function cmdMetric(W) { return W.resources.lz.reduce((a, s) => a + (+s.split(':')[1] || 0), 0) + W.schools.missing * 5 + W.health.hospitals.filter(s => /over/.test(s)).length * 50; }   // lower is better
  function cmdMemLoad() { if (CMD.mem) return CMD.mem; try { CMD.mem = JSON.parse(localStorage.getItem('sai-cmd-mem') || '[]'); } catch (e) { CMD.mem = []; } return CMD.mem; }
  function cmdMemSave() { try { localStorage.setItem('sai-cmd-mem', JSON.stringify(CMD.mem.slice(-40))); } catch (e) { } }
  function cmdEpisodeStart(d) { const W = cmdWorld(); CMD.pending.push({ at: W.simMin, fp: cmdFp(W), before: cmdMetric(W), action: d.action, target: d.targetId, M: W.hazards.quake.M }); }
  function cmdEpisodeTick() { if (!CMD.pending.length) return; const W = cmdWorld(); for (let i = CMD.pending.length - 1; i >= 0; i--) { const e = CMD.pending[i]; if (W.simMin - e.at < 30) continue; const after = cmdMetric(W), score = e.before > 0 ? Math.round((e.before - after) / e.before * 100) / 100 : 0;
      cmdMemLoad().push({ fp: e.fp, action: e.action, target: e.target, score, summary: 'M' + e.M.toFixed(1) + ': ' + e.action + ' ' + e.target + ' → load ' + (score >= 0 ? '−' : '+') + Math.abs(Math.round(score * 100)) + '% after 30 min' }); cmdMemSave(); CMD.pending.splice(i, 1); } }
  function cmdRecall() { const mem = cmdMemLoad(); if (!mem.length || !SCH.list.length) return []; let fp; try { fp = cmdFp({ hazards: { quake: { mmiMax: Math.max(...SCH.list.map(x => x.I)) }, rainMmH: (WX && WX.rain) || 0, flooded: [], bridgesClosed: false, tsunamiWarning: false }, health: { hospitals: RES.hosp.map(h => h.st) } }); } catch (e) { return []; }
    const cos = (a, b) => { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return na && nb ? d / Math.sqrt(na * nb) : 0; };
    return mem.map(e => ({ similarity: Math.round(cos(fp, e.fp) * 100) / 100, summary: e.summary })).sort((a, b) => b.similarity - a.similarity).slice(0, 2); }
  function cmdBadActions() { const by = {}; for (const e of cmdMemLoad()) (by[e.action] = by[e.action] || []).push(e.score); const bad = new Set(); for (const k in by) { const s = by[k]; if (s.length >= 2 && s.reduce((a, b) => a + b, 0) / s.length < -0.05) bad.add(k); } return bad; }
  /* ---- when to think: on a new hazard picture, or every CMD.everyMin scenario minutes */
  function cmdTick() { if (CMD.mode === 'off' || !RES.on || !SCH.on || SCH.mode !== 'real' || DS.eq.t < DS.eq.dur) return; cmdEpisodeTick(); if (CMD.inflight) return; const W = cmdWorld(), fp = cmdFp(W).join(',');
    if (W.simMin - CMD.lastMin >= CMD.everyMin) cmdAsk('every ' + CMD.everyMin + ' min'); else if (fp !== CMD.lastFp && W.simMin - CMD.lastMin >= 5) cmdAsk('the hazard picture changed'); }
  function cmdHtml() { const L = CMD.last, opt = (v, n, cur) => '<option value="' + v + '"' + (cur === v ? ' selected' : '') + '>' + n + '</option>', key = cmdKey();
    let h = '<p>Tier 3 plans every ' + CMD.everyMin + ' scenario minutes (or when the hazards change) during a <b>real</b> earthquake. Tier 2 checks each directive against the live city before anything happens: ids must exist, evidence must be in the snapshot, nothing into flooded or warned places, the Air Force and Navy only after OCD asks, and only units that are free.</p>';
    h += '<p>Brain <select data-saisel="prov">' + opt('rules', 'Built-in rules (offline)', CMD.provider) + opt('claude', 'Claude (Anthropic API)', CMD.provider) + opt('openai', 'ChatGPT (OpenAI API)', CMD.provider) + opt('ollama', 'Local model (Ollama)', CMD.provider) + '</select> · Mode <select data-saisel="mode">' + opt('off', 'Off', CMD.mode) + opt('advise', 'Advise (I approve)', CMD.mode) + opt('auto', 'Auto (low-risk only)', CMD.mode) + '</select></p>';
    if (CMD.provider !== 'rules') h += '<p>Model <input data-saiin="model" value="' + esc(CMD.model[CMD.provider] || '') + '" placeholder="' + (CMD.provider === 'openai' ? 'model name' : '') + '" style="width:150px">' + (CMD.provider === 'ollama' ? ' at <input data-saiin="endpoint" value="' + esc(CMD.endpoint) + '" style="width:170px">' : ' Key <input type="password" data-saiin="key" placeholder="' + (key ? 'saved for this tab' : 'paste here') + '" style="width:130px"> <span class="mut">kept only in this tab (sessionStorage); the snapshot goes to ' + (CMD.provider === 'claude' ? 'api.anthropic.com' : 'api.openai.com') + '</span>') + '</p>';
    h += '<p><button data-sai="cmdask"' + (CMD.inflight || !RES.on ? ' disabled' : '') + '>' + (CMD.inflight ? '⏳ Thinking…' : '🧭 Ask the commander now') + '</button> <button data-sai="cmdundo"' + (CMD.undo.length ? '' : ' disabled') + '>↩ Undo all (' + CMD.undo.length + ')</button>' + (RES.on ? '' : ' <span class="mut">Start a real earthquake first.</span>') + '</p>';
    if (CMD.err) h += '<p style="color:#c92a2a">⚠ ' + esc(CMD.err) + '</p>';
    if (L) { h += '<div class="rec"><b>' + esc(L.o.priority.replace(/_/g, ' ')) + '</b> · ' + esc(L.o.situationAssessment) + '<br><span class="mut">' + esc(L.model || L.provider) + ' · ' + L.ms + ' ms · snapshot ' + L.sentChars + ' chars (~' + Math.round(L.sentChars / 4) + ' tokens) · asked because ' + esc(L.why) + (L.staleMin ? ' · world moved ' + L.staleMin + ' min while it thought: re-verified' : '') + '</span></div>';
      h += L.V.map((v, i) => '<div class="rec" style="border-color:' + (v.ok ? '#2b8a3e' : '#c92a2a') + '"><b>' + (v.ok ? '✓' : '✗') + ' ' + esc(v.d.action) + '</b> → ' + esc(v.d.targetId) + (v.d.parameter ? ' (' + esc(v.d.parameter) + ')' : '') + ' · ' + esc(v.d.confidence) + '<br>' + esc(v.d.reason) + '<br><span class="mut">Verifier: ' + esc(v.why) + (v.ok ? ' · ' + (v.effect === 'advisory' ? 'advice to the minds' : 'changes the simulation') + (v.high ? ' · high impact: needs your click' : '') : '') + '</span>' + (v.ok && !v.applied ? ' <button data-sai="cmdapply" data-id="' + i + '">Apply</button>' : v.applied ? ' <b style="color:#2b8a3e">applied</b>' : '') + '</div>').join(''); }
    const mem = cmdMemLoad(); h += '<h4>Memory (' + mem.length + ' episodes)</h4>' + (mem.slice(-5).reverse().map(e => '<div class="mut">' + esc(e.summary) + '</div>').join('') || '<p class="mut">None yet: each applied directive is scored 30 scenario minutes later.</p>');
    return h + '<h4>Log</h4>' + CMD.log.slice(0, 10).map(l => '<div class="mut">min ' + l.m + ' · ' + esc(l.t) + '</div>').join(''); }
  const UI = { el: null, tab: 'schools', open: false, t: 0, lastTest: null };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function css() { if (document.getElementById('sai75css')) return; const s = document.createElement('style'); s.id = 'sai75css';
    s.textContent = '#sai75{position:fixed;left:12px;bottom:12px;width:min(400px,calc(100vw - 24px));max-height:52vh;overflow:auto;z-index:60;background:rgba(255,255,255,.97);border:1px solid #ced4da;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.22);font:12px/1.4 system-ui,sans-serif;color:#1c2430}#sai75 header{position:sticky;top:0;background:#0f2f4f;color:#fff;padding:7px 10px;display:flex;gap:6px;align-items:center;border-radius:11px 11px 0 0}#sai75 header b{flex:1}#sai75 .tb{display:flex;gap:4px;padding:6px 8px;border-bottom:1px solid #e9ecef;background:#f8f9fa;position:sticky;top:32px}#sai75 button{font:inherit;border:1px solid #ced4da;background:#fff;border-radius:7px;padding:3px 8px;cursor:pointer}#sai75 button[aria-pressed=true]{background:#1971c2;color:#fff;border-color:#1971c2}#sai75 header button{background:transparent;color:#fff;border-color:rgba(255,255,255,.4)}#sai75 .bd{padding:8px 10px}#sai75 .row{display:flex;gap:6px;align-items:center;padding:3px 0;border-bottom:1px dashed #eef0f2;cursor:pointer}#sai75 .dot{width:10px;height:10px;border-radius:50%;flex:none}#sai75 .mut{color:#5b6673}#sai75 .rec{border-left:3px solid #ced4da;padding:3px 7px;margin:4px 0;background:#f8f9fa;border-radius:0 6px 6px 0}#sai75 .pass{color:#2b8a3e;font-weight:700}#sai75 .fail{color:#c92a2a;font-weight:700}#sai75 .chips{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0}#sai75 .chip{padding:1px 7px;border-radius:10px;color:#fff;font-size:11px}#sai75b{position:fixed;left:12px;bottom:12px;z-index:59;font:700 12px system-ui;background:#0f2f4f;color:#fff;border:0;border-radius:18px;padding:7px 12px;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}';
    document.head.appendChild(s); }
  function panel(show, tab) { css(); if (tab) UI.tab = tab; UI.open = show == null ? !UI.open : !!show;
    let b = document.getElementById('sai75b'); if (!b) { b = document.createElement('button'); b.id = 'sai75b'; b.type = 'button'; b.textContent = '🧠 SuperAI'; b.title = 'SuperAI: all-schools earthquake drill, the school-crossing lab and its tests'; b.onclick = () => panel(true); document.body.appendChild(b); }
    if (!UI.el) { UI.el = document.createElement('div'); UI.el.id = 'sai75'; UI.el.setAttribute('role', 'dialog'); UI.el.setAttribute('aria-label', 'SuperAI'); document.body.appendChild(UI.el); UI.el.addEventListener('click', onClick);
      UI.el.addEventListener('change', ev => { const t = ev.target; if (t.dataset.saisel === 'prov') { CMD.provider = t.value; CMD.err = ''; } else if (t.dataset.saisel === 'mode') CMD.mode = t.value; else if (t.dataset.saiin === 'key') { cmdSetKey(t.value.trim()); t.value = ''; } else if (t.dataset.saiin === 'model') CMD.model[CMD.provider] = t.value.trim(); else if (t.dataset.saiin === 'endpoint') CMD.endpoint = t.value.trim(); else return; render(); }); }
    UI.el.hidden = !UI.open; b.hidden = UI.open; render(); }
  function onClick(ev) { const t = ev.target.closest('[data-sai]'); if (!t) return; const a = t.getAttribute('data-sai'), id = t.getAttribute('data-id');
    if (a === 'x') return panel(false); if (a === 'tab') { UI.tab = id; return render(); }
    if (a === 'fly') { const x = SCH.list.find(q => q.i === +id); if (x) { flyTo(Object.assign(getView(), { x: x.x, z: x.z, dist: 900, polar: 0.6 }), 900); } return; }
    if (a === 'campus') { const t2 = controls.target, near = SCH.list.slice().sort((p, q) => Math.hypot(p.x - t2.x, p.z - t2.z) - Math.hypot(q.x - t2.x, q.z - t2.z))[0]; if (near) campusLink(near.i); return render(); }
    if (a === 'quake') { try { dsInit(); dsOpen('eq'); dsAct('eqgo'); } catch (e) { console.warn(e); } return; }
    if (a === 'lab') return labStart(id || LAB.scen); if (a === 'labx') return labStop(); if (a === 'sel') { LAB.sel = id; return render(); }
    if (a === 'cmdask') { cmdAsk('you asked'); return; } if (a === 'cmdundo') return cmdUndoAll(); if (a === 'cmdapply') { const v = CMD.last && CMD.last.V[+id]; if (v) cmdApply(v); return; }
    if (a === 'mode') { SCH.mode = id; if (SCH.on) schoolsStart(); UI.tab = id === 'real' ? 'resp' : 'schools'; return render(); }
    if (a === 'drillmode') { SCH.drill = !SCH.drill; if (SCH.on) schoolsStart(); return render(); }
    if (a === 'test') { UI.lastTest = test(); return render(); } }
  function respHtml() { if (SCH.mode !== 'real') return '<p>In a <b>drill</b> only the schools act: no damage, everyone is counted, then a debrief. Choose <b>Real (not a drill)</b> to see what the government, responders, hospitals, schools, students, drivers and essential services do.</p>';
    if (!RES.on) return '<p>When a real earthquake starts, every responder below decides what to do from what it sees and hears: the operations center, PHIVOLCS, BFP, ICARE, PNP, engineers, ' + 'each hospital, schools, students, drivers, power, water, telecoms, the port, stores and families.</p><button data-sai="quake">▶ Start the earthquake now</button>';
    const E = DS.eq, grp = {}; for (const q of RES.minds) (grp[q.grp] = grp[q.grp] || []).push(q);
    void 0; const card = (ic, n, act, why, hist, col) => '<div class="rec" style="border-color:' + col + '"><b>' + ic + ' ' + esc(n) + '</b><br><b style="color:' + col + '">' + esc(String(act).replace(/_/g, ' ').toLowerCase()) + '</b> · ' + esc(why) + (hist && hist.length && hist[hist.length - 1].heard.length ? '<br><span class="mut">Heard: ' + esc(hist[hist.length - 1].heard.join(', ')) + '</span>' : '') + '</div>';
    let h = '<p><b style="color:#c92a2a">🚨 REAL EARTHQUAKE</b> · M' + E.M.toFixed(1) + ' · scenario minute ' + Math.round(dsMin(E)) + (E.t < E.dur ? ' · <b>SHAKING</b>' : '') + ' · messages so far: ' + RES.bus.map(b => esc(b.intent.toLowerCase().replace(/_/g, ' '))).join(' → ') + '</p>';
    const cols = { Government: '#0f2f4f', 'Emergency response': '#c92a2a', Schools: '#1971c2', Drivers: '#5f3dc4', 'Essential services': '#e8590c', Residents: '#2b8a3e' };
    for (const g of ['Government', 'Emergency response']) h += '<h4>' + g + '</h4>' + (grp[g] || []).map(q => card(q.ic, q.n, q.act, q.why, q.history, cols[g])).join('');
    h += '<h4>Hospitals</h4>' + RES.hosp.map(x => card('🏥', x.n + ' (' + x.beds + ' beds, intensity ' + x.roman + (x.dmg >= 2 ? ', its building damaged' : '') + ')', x.st, (x.history[x.history.length - 1] || {}).why || '', null, x.st === 'MASS_CASUALTY_CODE' ? '#1971c2' : x.st === 'NORMAL_OPERATIONS' ? '#2b8a3e' : '#c92a2a')).join('');
    for (const g of ['Schools', 'Drivers', 'Essential services', 'Residents']) h += '<h4>' + g + '</h4>' + (grp[g] || []).map(q => card(q.ic, q.n, q.act, q.why, q.history, cols[g])).join('');
    h += aidHtml();
    return h + '<h4>Timeline</h4>' + RES.log.slice(0, 14).map(l => '<div class="mut">min ' + l.m + ' · ' + esc(l.txt) + '</div>').join(''); }
  function render() { const el = UI.el; if (!el || el.hidden) return; const tb = (k, n) => '<button data-sai="tab" data-id="' + k + '" aria-pressed="' + (UI.tab === k) + '">' + n + '</button>';
    let h = '<header><b>🧠 SuperAI · v19.78</b><button data-sai="x" aria-label="Close">✕</button></header><div class="tb">' + tb('schools', '🏫 Schools') + tb('resp', '🚨 Response') + tb('cmd', '🧭 Commander') + tb('lab', '🚸 Crossing lab') + tb('tests', '✅ Tests') + '</div><div class="bd">';
    if (UI.tab === 'schools') { if (!SCH.on) h += '<p>When an earthquake starts, <b>every school</b> follows the same drill on the same clock: drop, cover and hold → check → evacuate → head count → report to CDRRMO → resume, inspect, hand over or move inland, by the intensity at each gate.</p><button data-sai="quake">▶ Start the earthquake now</button> <span class="mut">(uses the scenario set in the earthquake panel)</span>';
      else { const E = DS.eq, C = schCounts(); h += '<p><b>M' + E.M.toFixed(1) + '</b> · t = ' + E.t.toFixed(0) + ' s · scenario minute ' + Math.round(dsMin(E)) + (E.t < E.dur ? ' · <b style="color:#c92a2a">SHAKING</b>' : aftershockNow(E) ? ' · <b style="color:#c92a2a">AFTERSHOCK</b>' : '') + '</p><div class="chips">' + Object.keys(C.c).map(k => '<span class="chip" style="background:' + PH[k][1] + '">' + C.c[k] + ' · ' + esc(PH[k][0]) + '</span>').join('') + '</div>';
        h += '<p>' + C.pres.toLocaleString() + ' learners on campus · <b>' + C.acc.toLocaleString() + '</b> accounted for' + (C.rel ? ' · ' + C.rel.toLocaleString() + ' handed to fetchers' : '') + ' · CDRRMO reports ' + SCH.cdrrmo.reports + '</p>';
        h += '<p><button data-sai="campus">🎬 Watch the model campus nearest the view</button>' + (SC67.D && SC67.D.lk ? ' <span class="mut">linked: ' + esc(SC67.D.s.n) + '</span>' : '') + '</p>';
        h += SCH.list.slice().sort((a, b) => b.I - a.I).map(x => { const P = PH[x.phase]; return '<div class="row" data-sai="fly" data-id="' + x.i + '"><span class="dot" style="background:' + P[1] + '"></span><span style="flex:1"><b>' + esc(x.n) + '</b><br><span class="mut">' + x.roman + ' · ' + esc(P[0]) + (x.on ? ' · ' + x.accounted.toLocaleString() + '/' + x.present.toLocaleString() : ' · no classes') + (x.dmg >= 2 ? ' · building damaged' : '') + (x.coast ? ' · coastal' : '') + '</span>' + (x.history.length ? '<br><span class="mut">Why: ' + esc(x.history[x.history.length - 1].why) + '</span>' : '') + '</span></div>'; }).join('');
        h += '<h4>Log</h4>' + SCH.log.slice(0, 10).map(l => '<div class="mut">t ' + l.t + ' s · ' + esc(l.txt) + '</div>').join('') + '<h4>CDRRMO</h4>' + SCH.cdrrmo.history.map(r => '<div class="rec">t=' + r.t + 's · <b>' + esc(r.chose) + '</b> · ' + esc(r.why) + '</div>').join(''); } }
    if (UI.tab === 'schools' || UI.tab === 'resp') h += '<p><b>This earthquake is:</b> <button data-sai="mode" data-id="drill" aria-pressed="' + (SCH.mode === 'drill') + '">🔔 A drill</button> <button data-sai="mode" data-id="real" aria-pressed="' + (SCH.mode === 'real') + '">🚨 Real (not a drill)</button> <span class="mut">' + (SCH.mode === 'real' ? 'damage, missing learners, and the whole city response' : 'no damage, everyone counted, then a debrief') + '</span></p>';
    if (UI.tab === 'schools') h += '<p><label><input type="checkbox" data-sai="drillmode"' + (SCH.drill ? ' checked' : '') + '> Classes in session at every school (off: use the simulation clock, so before 7 am or after dismissal only staff are on campus)</label></p>';
    if (UI.tab === 'resp') h += respHtml();
    if (UI.tab === 'cmd') h += cmdHtml();
    if (UI.tab === 'schools' || UI.tab === 'resp' || UI.tab === 'cmd') { }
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
      if (SCH.on) SCH.dt = (SCH.dt || 0) + d;
      if (SCH.on && DS.eq.on && (DS.eq.t < DS.eq.dur || aftershockNow(DS.eq))) schoolsTick();
      if (AID.A) { aidPlace(d); invalidate(); }   // and on every frame while the ground moves, so they all duck together
      if (LAB.W) { labPlace(LAB.W.C.acc / LAB.W.C.stepDt); invalidate(); }
      if (UI.open && performance.now() - UI.t > 500) { UI.t = performance.now(); if (document.activeElement && UI.el && UI.el.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)) { } else render(); }
    } catch (e) { if ((frame.err = (frame.err || 0) + 1) < 4) console.warn('v19.75 SuperAI', e); } }
  function respLabels(m) { if (!RES.on || !SCH.on) return; const col = { PROTECT_PATIENTS: '#c92a2a', EVACUATE_PATIENTS: '#c92a2a', STRUCTURAL_CHECK: '#e8590c', DIVERT: '#e8590c', MASS_CASUALTY_CODE: '#1971c2', SURGE_CAPACITY: '#862e9c', NORMAL_OPERATIONS: '#2b8a3e' };
    for (const h of RES.hosp) { const p = proj(h.x, 4, h.z); if (!p) continue; const c = col[h.st] || '#495057'; ctx.beginPath(); ctx.rect(p[0] - 7, p[1] - 7, 14, 14); ctx.fillStyle = c; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.fillStyle = '#fff'; ctx.fillRect(p[0] - 1.5, p[1] - 5, 3, 10); ctx.fillRect(p[0] - 5, p[1] - 1.5, 10, 3);
      if (m < 12) { const txt = '🏥 ' + h.s + ' · ' + h.st.replace(/_/g, ' ').toLowerCase(); ctx.font = '700 10px system-ui'; const w = ctx.measureText(txt).width + 12; if (isFree(p[0] - w / 2, p[1] + 9, p[0] + w / 2, p[1] + 26)) placed.push(pill(txt, p[0], p[1] + 18, c, '#fff', '700 10px system-ui', 6, 17)); } }
    const ch = llToLocal(10.6969, 122.5640), pe = proj(ch[0], 6, ch[1]), eoc = RES.minds.find(q => q.id === 'eoc'); if (pe && eoc && m < 16) placed.push(pill('🏛 City Hall EOC · ' + eoc.act.replace(/_/g, ' ').toLowerCase(), pe[0], pe[1], '#0f2f4f', '#fff', '700 10.5px system-ui', 7, 18)); }
  function labels(m) { try { schLabels(m); } catch (e) { } try { respLabels(m); } catch (e) { } try { aidLabels(m); } catch (e) { } try { labLabels(m); } catch (e) { } }
  return { commander: { verify: cmdVerify, rules: cmdRules, valid: cmdValid, schema: CMD_SCHEMA, system: CMD_SYSTEM, world: () => cmdWorld(), ask: cmdAsk, state: CMD }, clock, frame, labels, test, makeWorld, run, step, schoolsStart, schoolsStop, campusLink, panel, labStart, labStop, SCH, LAB, SAY };
})();
/* ---- wiring: the earthquake starts and stops the school drill; the labels pass draws the view */
{ const _start = dsEqStart, _stop = dsEqStop, _lab = sc67Labels, _dsf = dsFrame;
  dsEqStart = function () { const r = _start.apply(this, arguments); try { SuperAI.schoolsStart(); } catch (e) { console.warn('v19.75 schools', e); } return r; };
  dsEqStop = function () { try { SuperAI.schoolsStop(); } catch (e) { console.warn('v19.75 schools', e); } return _stop.apply(this, arguments); };
  sc67Labels = function (m) { const r = _lab.apply(this, arguments); SuperAI.labels(m); return r; };
  dsFrame = function (dt, now) { const k = _dsf.call(this, dt, now); SuperAI.frame(dt); return k; };
  setTimeout(() => { try { SuperAI.panel(false); } catch (e) { } }, 1500);
  try { window.SuperAI = SuperAI; Object.defineProperty(SuperAI, 'app', { value: { get DS() { return DS; }, get SC67() { return SC67; }, get SIM() { return SIM; }, dsInit, dsOpen, dsAct: (a, id) => dsAct(a, id), dsEqPreset, sc67Drill, sc67Pts, setView, getView } }); } catch (e) { } }
