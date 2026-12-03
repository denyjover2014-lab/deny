// Seeded, deterministic random numbers (mulberry32). Every spawn, choice and jitter in the
// simulation draws from one of these, so a run with the same seed replays exactly: the basis
// for replay, "baseline vs intervention" diffs and the What-If rollouts.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Derive an independent stream from a parent seed and a label (e.g. per agent or per rollout).
export function childSeed(seed, label) {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  const s = String(label);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}
