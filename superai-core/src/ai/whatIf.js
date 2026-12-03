// Counterfactual What-If rollouts. Each candidate intervention runs in its own fresh, seeded copy of
// the world, fast-forwarded headless; the same seed means the only difference from the baseline is the
// intervention itself. Results are ranked on measured KPIs, never on a model's opinion.
import { SimEngine } from '../sim/engine.js';

export function score(k, vehicles) {
  // lower is better: delay per vehicle-hour dominates, standing share and lost throughput add to it
  return k.delay / Math.max(1, vehicles) + 30 * k.stoppedShare - 0.2 * k.exited;
}

// buildWorld(): returns a fresh world { net, bounds, ... }; interventions: [{ id, label, apply(world, engine) }]
export function runRollouts({ buildWorld, seed = 7, vehicles = 400, warmup = 60, seconds = 180, interventions = [], prepare }) {
  const one = iv => {
    const world = buildWorld(); if (prepare) prepare(world);
    const eng = new SimEngine(world.net, { seed, vehicles, capacity: Math.max(1024, vehicles * 2), bounds: world.bounds });
    eng.run(warmup); const k0 = { ...eng.kpi };
    if (iv) iv.apply(world, eng);
    eng.kpi.delay = 0; eng.kpi.exited = 0; eng.entries.fill(0); eng.run(seconds);
    const k = { delay: eng.kpi.delay, exited: eng.kpi.exited, stoppedShare: eng.kpi.stoppedShare, meanSpeed: eng.kpi.meanSpeed, entries: Array.from(eng.entries) };
    return { id: iv ? iv.id : 'baseline', label: iv ? iv.label : 'No change', kpi: k, score: score(k, vehicles), warm: k0 };
  };
  const base = one(null), results = interventions.map(one);
  for (const r of results) { r.delayChange = base.kpi.delay ? (r.kpi.delay - base.kpi.delay) / base.kpi.delay : 0; r.better = r.score < base.score; }
  results.sort((a, b) => a.score - b.score);
  return { baseline: base, ranked: results, seed, seconds };
}

// Rollouts from the live street: every candidate starts from the same saved state (positions, speeds,
// routes, signals, random-number position), runs `seconds` with its fix, then the fix is undone. Delay is
// measured on the `focus` links around the problem (and citywide, so a fix that only moves the queue shows).
export function runRolloutsFromState({ world, router, demand, state, capacity, seconds = 60, interventions = [], focus = null }) {
  const one = iv => {
    const undo = iv ? iv.apply(world, { router }) : null;
    const eng = new SimEngine(world.net, { capacity: capacity || state.kind.length, seed: 1, vehicles: state.targetVehicles, bounds: world.bounds, router, demand });
    eng.importState(state); const d0 = eng.kpi.delay, e0 = eng.kpi.exited;
    eng.run(seconds);
    let local = 0; if (focus) for (const l of focus) local += eng.linkDelay[l];
    const k = { delay: focus ? local : eng.kpi.delay - d0, cityDelay: eng.kpi.delay - d0, exited: eng.kpi.exited - e0, stoppedShare: eng.kpi.stoppedShare, meanSpeed: eng.kpi.meanSpeed };
    if (undo) undo();
    return { id: iv ? iv.id : 'baseline', label: iv ? iv.label : 'No change', kpi: k, score: k.delay + 0.25 * k.cityDelay };
  };
  const base = one(null), results = interventions.map(one);
  for (const r of results) { r.delayChange = base.kpi.delay ? (r.kpi.delay - base.kpi.delay) / base.kpi.delay : 0; r.cityChange = base.kpi.cityDelay ? (r.kpi.cityDelay - base.kpi.cityDelay) / base.kpi.cityDelay : 0; r.better = r.score < base.score; }
  results.sort((a, b) => a.score - b.score);
  return { baseline: base, ranked: results, seconds };
}
