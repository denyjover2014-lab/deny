// Tier 0 reflex physics: the Intelligent Driver Model (Treiber, Hennecke & Helbing 2000) for
// car-following, and MOBIL (Kesting, Treiber & Helbing 2007) for the lane-change decision.
// Pure functions of numbers: cheap, deterministic, and testable in isolation.

export const IDM_DEFAULTS = {
  a: 1.4,      // max acceleration, m/s²
  b: 2.0,      // comfortable deceleration, m/s²
  T: 1.3,      // safe time headway, s
  s0: 2.0,     // jam distance, m
  delta: 4,    // acceleration exponent
  bMax: 8.0,   // physical braking limit, m/s²
};

// v: own speed, v0: desired speed, gap: bumper-to-bumper distance to leader (Infinity if none),
// dv: own speed minus leader speed (approach rate).
export function idmAccel(v, v0, gap, dv, p = IDM_DEFAULTS) {
  const free = 1 - Math.pow(v / Math.max(v0, 0.1), p.delta);
  if (!(gap < Infinity)) return Math.max(-p.bMax, p.a * free);
  const sStar = p.s0 + Math.max(0, v * p.T + (v * dv) / (2 * Math.sqrt(p.a * p.b)));
  const g = Math.max(gap, 0.01);
  const acc = p.a * (free - (sStar / g) * (sStar / g));
  return Math.max(-p.bMax, acc);
}

// MOBIL: should a vehicle move to the target lane?
//   aSelf / aSelfNew: own acceleration now / after the change
//   aOldFollow / aOldFollowNew: follower in the current lane now / after we leave
//   aNewFollow / aNewFollowNew: follower in the target lane now / after we cut in
export const MOBIL_DEFAULTS = { politeness: 0.3, threshold: 0.2, bSafe: 4.0, bias: 0 };
export function mobilWantsChange(aSelf, aSelfNew, aOldFollow, aOldFollowNew, aNewFollow, aNewFollowNew, p = MOBIL_DEFAULTS) {
  if (aNewFollowNew < -p.bSafe) return false; // would make the new follower brake too hard: unsafe
  const gain = aSelfNew - aSelf + p.politeness * (aNewFollowNew - aNewFollow + aOldFollowNew - aOldFollow);
  return gain > p.threshold + p.bias;
}

// Greenshields: speed falls linearly with density. Used by Tier 1 to read corridor state.
export function greenshieldsSpeed(vFree, density, jamDensity) {
  return Math.max(0, vFree * (1 - Math.min(1, density / jamDensity)));
}
