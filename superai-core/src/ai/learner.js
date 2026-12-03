// What the SuperAI learns as it works, kept between sessions (the page stores it on this computer):
//   * fixes: for each kind of fix and kind of place (signalised or not, main road or side street, lanes),
//     how often a What-If test said it helps, and what really happened on the live street after it was applied.
//     The Traffic Doctor tests the fixes that have worked first, and stops testing a fix that has failed
//     every time at places like this (with an occasional retry, so it can change its mind).
//   * accuracy: how far the What-If predictions were from the measured outcome, per fix kind, so a briefing
//     can say how much to trust the next prediction.
//   * phrases: when a request is not understood and the next one is, the two are remembered together, so
//     the same words work next time.
const norm = t => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s.]/gu, ' ').replace(/\s+/g, ' ').trim();
const words = t => new Set(norm(t).split(' ').filter(w => w.length > 1));

export class Learner {
  constructor(memory = null, { rng = Math.random } = {}) { this.rng = rng; this.reset(); if (memory) this.load(memory); this.dirty = false; }
  reset() { this.mem = { v: 1, fixes: {}, accuracy: {}, phrases: {}, counts: { tests: 0, outcomes: 0, phrases: 0 } }; this.dirty = true; return this; }
  load(m) { if (m && m.v === 1) this.mem = { ...this.mem, ...m, counts: { ...this.mem.counts, ...(m.counts || {}) } }; return this; }
  export() { this.dirty = false; return JSON.parse(JSON.stringify(this.mem)); }

  // the kind of place a fix is tried at
  static context(world, idx) { const net = world.net, L = net.links[idx], end = net.nodes.get(L.to);
    return `${end.signal ? 'signal' : end.inn.length >= 3 ? 'free junction' : 'street'}|${L.major ? 'main road' : 'side street'}|${L.lanes >= 3 ? '3+' : L.lanes} lane${L.lanes > 1 ? 's' : ''}`; }
  static kind(fixId) { return String(fixId).replace(/\d+$/, ''); }
  rec(kind, ctx) { const k = kind + '@' + ctx; return this.mem.fixes[k] || (this.mem.fixes[k] = { kind, ctx, tested: 0, helped: 0, gainSum: 0, applied: 0, real: [] }); }

  // a What-If result: helped means it cleared the bar the Doctor uses (delay down by a tenth or more)
  recordTest(kind, ctx, delayChange, minGain = 0.1) { const r = this.rec(kind, ctx); r.tested++; r.gainSum += -delayChange; if (delayChange <= -minGain) r.helped++; this.mem.counts.tests++; this.dirty = true; return r; }
  // the live outcome of an applied fix: measured change in standing vehicles nearby
  recordOutcome(kind, ctx, predicted, realised) { const r = this.rec(kind, ctx); r.applied++; r.real.push(Math.round(realised * 100) / 100); if (r.real.length > 20) r.real.shift();
    const a = this.mem.accuracy[kind] || (this.mem.accuracy[kind] = { n: 0, absErr: 0, sameSign: 0 }); a.n++; a.absErr += Math.abs(realised - predicted); if (Math.sign(realised) === Math.sign(predicted) || Math.abs(realised) < 0.05) a.sameSign++;
    this.mem.counts.outcomes++; this.dirty = true; return r; }
  // should the Doctor spend a rollout on this fix here? Not if it failed every one of its last 4+ tests, except 1 time in 5.
  shouldTest(kind, ctx) { const r = this.mem.fixes[kind + '@' + ctx]; if (!r || r.tested < 4 || r.helped > 0) return true; return this.rng() < 0.2; }
  // order fixes: the best record first (success rate with a prior of 1 in 2), untried ones in the middle
  score(kind, ctx) { const r = this.mem.fixes[kind + '@' + ctx]; return r ? (r.helped + 1) / (r.tested + 2) : 0.5; }
  prior(kind, ctx) { const r = this.mem.fixes[kind + '@' + ctx]; return r && r.tested ? { tested: r.tested, helped: r.helped, applied: r.applied, meanReal: r.real.length ? r.real.reduce((a, b) => a + b, 0) / r.real.length : null } : null; }
  trust(kind) { const a = this.mem.accuracy[kind]; return a && a.n ? { n: a.n, meanErr: a.absErr / a.n, agree: a.sameSign / a.n } : null; }

  // phrases: remember that `unknown` meant `command`
  learnPhrase(unknown, command) { const k = norm(unknown); if (!k || k === norm(command)) return; this.mem.phrases[k] = norm(command); this.mem.counts.phrases++; this.dirty = true; }
  recall(text) { const k = norm(text); if (this.mem.phrases[k]) return { command: this.mem.phrases[k], from: k, exact: true };
    const W = words(text); let best = null, bs = 0;
    for (const [p, c] of Object.entries(this.mem.phrases)) { const P = words(p); let inter = 0; for (const w of W) if (P.has(w)) inter++; const j = inter / (W.size + P.size - inter || 1); if (j > bs) { bs = j; best = { command: c, from: p, exact: false }; } }
    return bs >= 0.6 ? best : null; }

  summary() { const F = Object.values(this.mem.fixes).filter(r => r.tested).sort((a, b) => b.tested - a.tested);
    return { tests: this.mem.counts.tests, outcomes: this.mem.counts.outcomes, phrases: Object.keys(this.mem.phrases).length,
      fixes: F.map(r => ({ kind: r.kind, ctx: r.ctx, tested: r.tested, helped: r.helped, applied: r.applied, meanReal: r.real.length ? Math.round(r.real.reduce((a, b) => a + b, 0) / r.real.length * 100) : null })),
      accuracy: Object.entries(this.mem.accuracy).map(([k, a]) => ({ kind: k, n: a.n, meanErrPct: Math.round(a.absErr / a.n * 100), agreePct: Math.round(a.sameSign / a.n * 100) })),
      phraseList: Object.entries(this.mem.phrases).slice(-8) }; }
}

export const FIX_NAMES = { 'green+': 'more green time', enforcer: 'a traffic enforcer', contra: 'contraflow', steer: 'steering routes away' };
