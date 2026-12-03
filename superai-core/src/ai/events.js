// The event bus that connects every SuperAI activity. Each agent publishes what it did or saw as an event,
// with the event that caused it, so one request can be followed down the whole chain:
//   "grid down" -> pumps stopped -> 22 km more streets flooded shut -> routes refreshed -> EMS load up.
// Agents subscribe to the events they care about and react with events of their own. A chain is cut at a
// fixed depth so two agents can never set each other off for ever.
export class EventBus {
  constructor({ max = 400, maxDepth = 8 } = {}) { this.log = []; this.subs = []; this.n = 0; this.max = max; this.maxDepth = maxDepth; this.byId = new Map(); this.clock = () => 0; }

  // pattern: an exact type ('bridge.closed'), a prefix ('bridge.*') or '*'
  on(pattern, fn, who = '') { const s = { pattern, fn, who }; this.subs.push(s); return () => { const i = this.subs.indexOf(s); if (i >= 0) this.subs.splice(i, 1); }; }
  match(p, type) { return p === '*' || p === type || (p.endsWith('.*') && type.startsWith(p.slice(0, -1))); }

  // emit returns the event; listeners run at once, in order, and their own events carry this one as cause
  emit(type, data = {}, { by = 'system', cause = null, text = '', provenance = 'Simulation' } = {}) {
    const parent = cause ? (typeof cause === 'object' ? cause : this.byId.get(cause)) : null, depth = parent ? parent.depth + 1 : 0;
    if (depth > this.maxDepth) return null;
    const e = { id: ++this.n, type, data, by, cause: parent ? parent.id : null, depth, text, provenance, t: this.clock() };
    this.log.unshift(e); this.byId.set(e.id, e);
    if (this.log.length > this.max) { const old = this.log.pop(); this.byId.delete(old.id); }
    for (const s of this.subs.slice()) if (this.match(s.pattern, type) && s.who !== by) { try { s.fn(e); } catch (err) { this.emit('agent.error', { agent: s.who, on: type, error: String(err && err.message || err) }, { by: 'bus', cause: e }); } }
    return e;
  }
  // everything an event set off, depth first: the consequences shown under a briefing
  consequences(id) { const out = [], walk = (pid, d) => { for (const e of this.log.slice().reverse()) if (e.cause === pid) { out.push({ ...e, level: d }); walk(e.id, d + 1); } }; walk(id, 1); return out; }
  // the causes behind an event, oldest first
  chain(id) { const out = []; let e = this.byId.get(id); while (e) { out.unshift(e); e = e.cause ? this.byId.get(e.cause) : null; } return out; }
  recent(n = 30) { return this.log.slice(0, n); }
}
