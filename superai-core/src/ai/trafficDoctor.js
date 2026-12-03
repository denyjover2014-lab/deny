// Tier 1 agent: the Traffic Doctor. Reads link states from the blackboard, finds the worst queue,
// proposes concrete interventions (more green for the queued approach, a traffic enforcer at a junction
// without lights, a contraflow lane borrowed from the quiet direction, steering routes off the jammed
// link), tests every one in What-If rollouts, and recommends only those that cut delay by at least a tenth.
// Every fix can be undone: apply(world, ctx) returns the function that reverses it.
import { runRollouts, runRolloutsFromState } from './whatIf.js';

// worst place: vehicles standing a long time count most (a red light's ordinary queue counts little)
export function findHotspot(stats) {
  let best = null, bs = 0;
  for (const s of stats) { if (!s.n) continue; const sc = (s.stuck || 0) * 3 + s.queue * 0.5; if (sc > bs) { bs = sc; best = s; } }
  return best && (best.stuck > 0 || best.queue >= 4) ? best : null;
}

export function proposeFixes(world, hot) {
  const net = world.net, L = net.links[hot.idx], fixes = [], end = net.nodes.get(L.to), nm = L.name || 'the queued street';
  const reroute = ctx => { if (ctx && ctx.router) { ctx.router.setFreeFlow(); ctx.router.refreshAll(); } };
  if (end.signal && !end.signal.free.has(L.idx)) {
    const ph = end.signal.phaseOf(L.idx);
    fixes.push({ id: 'green+' + L.idx, label: `+10 s green for ${nm} at its lights`, kind: 'signal',
      apply: w => { const sig = w.net.nodes.get(L.to).signal, g0 = sig.green.slice(); sig.green[ph] += 10; sig.green[1 - ph] = Math.max(10, sig.green[1 - ph] - 5); return () => { sig.green = g0; }; } });
  } else if (!end.signal && end.inn.length >= 3) {
    fixes.push({ id: 'enforcer' + L.idx, label: `a traffic enforcer (temporary signal) at the junction at the end of ${nm}`, kind: 'signal',
      apply: (w, ctx) => { const s = w.net.autoSignal(L.to, { green: [25, 20] }); if (s) s.enforcer = true; ctx && ctx.engine && ctx.engine.refreshJunctions();
        return () => { w.net.nodes.get(L.to).signal = null; ctx && ctx.engine && ctx.engine.refreshJunctions(); }; } });
  }
  if (L.twin >= 0 && net.links[L.twin].lanes > 1) {
    fixes.push({ id: 'contra' + L.idx, label: `contraflow: one lane borrowed from the other direction of ${nm}`, kind: 'lanes',
      apply: w => { const A = w.net.links[L.idx], B = w.net.links[L.twin]; if (B.lanes <= 1) return () => {}; B.lanes -= 1; A.lanes += 1; return () => { B.lanes += 1; A.lanes -= 1; }; } });
  }
  const start = net.nodes.get(L.from), alts = start.out.filter(o => o !== L.idx && o !== L.twin);
  if (alts.length) fixes.push({ id: 'steer' + L.idx, label: `steer routes away from ${nm}`, kind: 'route',
    apply: (w, ctx) => { const A = w.net.links[L.idx], a0 = A.avoid; A.avoid = 1; reroute(ctx); return () => { A.avoid = a0; reroute(ctx); }; } });
  return fixes;
}

// buildWorld mode (small worlds, from scratch) or state mode (the live city: rollouts start from `state`).
// learner (optional): tests the fixes that worked at places like this first, skips ones that never have, and
// records every result so the next diagnosis knows more.
export function diagnose({ buildWorld, stats, seed = 7, vehicles = 400, seconds = 150, minGain = 0.1, world, router, demand, state, capacity, learner = null, hot: given = null }) {
  const hot = given || findHotspot(stats); if (!hot) return { hot: null, tested: [], recommended: [] };
  if (state) {
    const ctx = learner ? learner.constructor.context(world, hot.idx) : '', kind = f => learner.constructor.kind(f.id);
    let fixes = proposeFixes(world, hot), skipped = [];
    if (learner) { skipped = fixes.filter(f => !learner.shouldTest(kind(f), ctx)); fixes = fixes.filter(f => !skipped.includes(f)).sort((a, b) => learner.score(kind(b), ctx) - learner.score(kind(a), ctx)); }
    const focus = nearLinks(world.net, hot.idx, 600);
    const res = runRolloutsFromState({ world, router, demand, state, capacity, seconds, interventions: fixes, focus });
    if (learner) for (const r of res.ranked) { learner.recordTest(kind(r), ctx, r.delayChange, minGain); r.prior = learner.prior(kind(r), ctx); }
    return { hot, ctx, baseline: res.baseline, tested: res.ranked, skipped: skipped.map(f => ({ id: f.id, label: f.label, prior: learner.prior(kind(f), ctx) })), recommended: res.ranked.filter(r => r.delayChange <= -minGain), focus: focus.length, focusLinks: focus };
  }
  const w0 = buildWorld(), fixes = proposeFixes(w0, hot), res = runRollouts({ buildWorld, seed, vehicles, seconds, interventions: fixes });
  return { hot, baseline: res.baseline, tested: res.ranked, recommended: res.ranked.filter(r => r.delayChange <= -minGain) };
}

// links whose start lies within r metres of the hotspot: where a local fix should show
export function nearLinks(net, idx, r) { const H = net.links[idx], x = H.ax + H.ux * H.len, z = H.az + H.uz * H.len; return net.links.filter(L => Math.hypot(L.ax - x, L.az - z) < r).map(L => L.idx); }
