// Tier 1 agent: the Traffic Doctor. Reads link states from the blackboard, finds the worst queue,
// proposes concrete interventions (more green for the queued approach, a contraflow lane borrowed from
// the quiet direction, steering traffic off the jammed link), tests every one in What-If rollouts, and
// recommends only those that cut delay by at least a tenth.
import { runRollouts } from './whatIf.js';

export function findHotspot(stats) {
  let best = null; for (const s of stats) if (s.n && (!best || s.queue > best.queue)) best = s; return best && best.queue > 0 ? best : null;
}

export function proposeFixes(world, hot) {
  const net = world.net, L = net.links[hot.idx], fixes = [], end = net.nodes.get(L.to);
  if (end.signal) {
    const ph = end.signal.phaseOf(L.idx);
    fixes.push({ id: 'green+' + L.idx, label: `+10 s green for ${L.name || 'the queued approach'} at its lights`, kind: 'signal',
      apply: w => { const sig = w.net.nodes.get(L.to).signal; sig.green[ph] += 10; sig.green[1 - ph] = Math.max(10, sig.green[1 - ph] - 5); } });
  }
  if (L.twin >= 0 && net.links[L.twin].lanes > 1) {
    fixes.push({ id: 'contra' + L.idx, label: `contraflow: one lane borrowed from the other direction of ${L.name || 'this street'}`, kind: 'lanes',
      apply: w => { const A = w.net.links[L.idx], B = w.net.links[L.twin]; if (B.lanes > 1) { B.lanes -= 1; A.lanes += 1; } } });
  }
  const start = net.nodes.get(L.from), alts = start.out.filter(o => o !== L.idx && o !== L.twin);
  if (alts.length) fixes.push({ id: 'steer' + L.idx, label: `steer traffic away from ${L.name || 'the jammed street'}`, kind: 'route', apply: w => { w.net.links[L.idx].avoid = 1; } });
  return fixes;
}

export function diagnose({ buildWorld, stats, seed = 7, vehicles = 400, seconds = 150, minGain = 0.1 }) {
  const world = buildWorld(), hot = findHotspot(stats); if (!hot) return { hot: null, tested: [], recommended: [] };
  const fixes = proposeFixes(world, hot), res = runRollouts({ buildWorld, seed, vehicles, seconds, interventions: fixes });
  const recommended = res.ranked.filter(r => r.delayChange <= -minGain);
  return { hot, baseline: res.baseline, tested: res.ranked, recommended };
}
