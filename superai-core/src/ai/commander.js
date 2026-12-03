// Tier 2 — the strategic Commander. It turns a request into tool calls and a briefing.
//   * Offline: a small deterministic intent grammar (always available, always the fallback).
//   * Optional LLM (local Ollama / LM Studio, or an in-browser WebGPU model passed in as `llm`):
//     it may only CALL TOOLS and then summarise; a guardrail rejects any answer that contains a number
//     no tool returned, and the deterministic briefing is shown instead.
// Briefings carry the provenance of every line: Live, Historical, Estimated, Illustrative or Simulation.

const NUM = /-?\d+(?:\.\d+)?/g;

export function groundedNumbers(text, toolResults) {
  const allowed = new Set(); const walk = v => { if (v === null || v === undefined) return; if (typeof v === 'number') { allowed.add(String(v)); allowed.add(String(Math.round(v))); allowed.add(v.toFixed(1)); } else if (typeof v === 'string') (v.match(NUM) || []).forEach(n => allowed.add(n)); else if (typeof v === 'object') Object.values(v).forEach(walk); };
  walk(toolResults);
  const bad = (String(text).match(NUM) || []).filter(n => !allowed.has(n) && !allowed.has(String(+n)));
  return { ok: bad.length === 0, ungrounded: bad };
}

// ---- the deterministic grammar: what people ask in briefings, mapped to tools and scenario changes
export function parseIntent(text) {
  const t = String(text || '').trim(), s = t.toLowerCase();
  let m;
  if ((m = s.match(/^(?:why|explain)\s+(.+)$/))) return { kind: 'why', what: m[1] };
  if ((m = s.match(/\b(?:m|mag(?:nitude)?\s*)(\d(?:\.\d)?)\b.*\b(?:quake|earthquake|lindol)\b|\b(?:quake|earthquake|lindol)\b.*\b(?:m|mag(?:nitude)?\s*)(\d(?:\.\d)?)\b/)))
    return { kind: 'quake', mag: +(m[1] || m[2]), highTide: /high tide|taob/.test(s) };
  if ((m = s.match(/\brain\b\D*(\d+(?:\.\d+)?)\s*(?:mm)?/))) return { kind: 'rain', mmph: +m[1], highTide: /high tide|taob/.test(s) };
  if ((m = s.match(/\btide\b\D*(\d+(?:\.\d+)?)/))) return { kind: 'tide', m: +m[1] };
  if (/\b(fix|bottleneck|unjam|decongest|traffic doctor)\b/.test(s)) return { kind: 'fix', street: (s.match(/\bon (.+)$/) || [])[1] || '' };
  if (/\b(relief|supplies|airlift|sealift|paf|navy|pn)\b/.test(s)) return { kind: 'relief' };
  if (/\b(evac\w*|bakwit)/.test(s)) return { kind: 'evac' };
  if ((m = s.match(/^(?:go ?to|show|fly to)\s+(.+)$/))) return { kind: 'goto', place: m[1] };
  if ((m = s.match(/\b(?:status|state|how is|traffic on)\b\s*(?:of|on)?\s*(.*)$/))) return { kind: 'status', street: m[1] || '' };
  if (/\b(reset|clear|normal)\b/.test(s)) return { kind: 'reset' };
  return { kind: 'unknown', text: t };
}

export class Commander {
  // tools: from makeTools; mesh: CausalMesh; actions: { setInputs(obj), goto(place), applyIntervention(id), startEvac() }; llm: optional async ({messages, tools}) => {tool_calls?, content?}
  constructor({ tools, mesh, actions = {}, llm = null }) { this.tools = tools; this.mesh = mesh; this.actions = actions; this.llm = llm; this.history = []; }

  call(name, args) { const t = this.tools[name]; if (!t) return { value: null, note: `no tool ${name}` }; const r = t.run(args || {}); this.history.push({ tool: name, args, result: r }); return r; }

  async ask(text) {
    const intent = parseIntent(text), b = this.brief(intent);
    if (!this.llm) return b;
    try { // the LLM may rephrase the briefing from the SAME tool results, nothing more
      const ans = await this.llm({ messages: [{ role: 'system', content: 'Summarise the tool results for a city operations briefing. Use only numbers present in the tool results.' }, { role: 'user', content: text }, { role: 'tool', content: JSON.stringify(b.toolResults) }] });
      const content = ans && ans.content ? String(ans.content) : '';
      const g = groundedNumbers(content, b.toolResults);
      if (content && g.ok) return { ...b, summary: content, by: 'LLM (grounded)' };
      return { ...b, by: 'rules (LLM answer rejected: numbers not from any tool: ' + g.ungrounded.slice(0, 5).join(', ') + ')' };
    } catch (e) { return { ...b, by: 'rules (LLM unavailable)' }; }
  }

  // Deterministic briefing for an intent: tool calls, scenario changes and the lines to show.
  brief(intent) {
    const lines = [], res = {}, act = this.actions, M = this.mesh; let title = '', arcs = [];
    const L = (text, provenance) => lines.push({ text, provenance });
    switch (intent.kind) {
      case 'quake': {
        act.setInputs && act.setInputs({ quake_mag: intent.mag, quake_km: 25, ...(intent.highTide ? { tide_m: 1.9 } : {}) });
        title = `Earthquake M${intent.mag}${intent.highTide ? ' + high tide' : ''}`;
        res.bridge = this.call('getCausalChain', { node: 'bridge_cap' }); res.relief = this.call('getCausalChain', { node: 'relief_mode' });
        res.plan = this.call('planRelief', { from: { x: -1300, z: -300 }, to: { x: -1650, z: -800 }, crossesRiver: true });
        L(`Shaking about ${M.get('mmi').toFixed(1)} on the intensity scale; Diversion Bridge capacity ${Math.round(M.get('bridge_cap') * 100)}%.`, M.nodes.get('bridge_cap').provenance);
        L(`EMS calls expected: ${M.get('ems_calls_ph')} per hour.`, M.nodes.get('ems_calls_ph').provenance);
        const w = res.plan.value.winner; L(w ? `Relief across the river: ${w.label}, ${w.why}.` : 'No relief asset can make the crossing now; wait for conditions.', 'Simulation');
        for (const bd of res.plan.value.bids) if (bd.decline) L(`${bd.agent}: not possible: ${bd.decline}.`, 'Simulation');
        arcs.push({ from: [-1300, -300], to: [-1650, -800], color: w && w.agent === 'paf' ? 0xffb020 : w && w.agent === 'pn' ? 0x2a8fd6 : 0x2bd67b });
        break; }
      case 'rain': case 'tide': {
        act.setInputs && act.setInputs(intent.kind === 'rain' ? { rain_mmph: intent.mmph, ...(intent.highTide ? { tide_m: 1.9 } : {}) } : { tide_m: intent.m });
        title = intent.kind === 'rain' ? `Rain ${intent.mmph} mm/h${intent.highTide ? ' at high tide' : ''}` : `Tide ${intent.m} m`;
        for (const n of M.nodes.values()) if (n.id.startsWith('flood_')) { res[n.id] = this.call('getCausalChain', { node: n.id }); L(`${n.label}: ${Math.round(n.value)} cm (${Math.round(M.get('cap_' + n.id.slice(6)) * 100)}% road capacity).`, n.provenance); }
        L(`Drains take ${M.get('drain_mmph').toFixed(1)} mm/h now; ${M.get('runoff_mmph').toFixed(1)} mm/h stands in the streets.`, M.nodes.get('runoff_mmph').provenance);
        break; }
      case 'fix': {
        title = 'Traffic Doctor';
        res.fix = this.call('simulateIntervention', { seconds: 150 }); const v = res.fix.value;
        if (!v.hotspot) { L('No queue worth fixing right now.', 'Simulation'); break; }
        L(`Worst queue: ${v.hotspot} (${v.standing} vehicles standing).`, 'Simulation');
        for (const t of v.tested) L(`${t.label}: delay ${t.delayChangePct > 0 ? '+' : ''}${t.delayChangePct}% in a ${res.fix.source.split(', ').pop()} rollout${v.recommended.includes(t.id) ? ' (recommended)' : ''}.`, 'Simulation');
        if (v.recommended.length && act.applyIntervention) { act.applyIntervention(v.recommended[0]); L('Applied the best tested fix to the live map.', 'Simulation'); }
        else L('None of the tested fixes cut delay by a tenth; nothing applied.', 'Simulation');
        break; }
      case 'relief': {
        title = 'Relief routing';
        res.plan = this.call('planRelief', { from: { x: -1300, z: -300 }, to: { x: -1650, z: -800 }, crossesRiver: true });
        const w = res.plan.value.winner; L(w ? `${w.label}: ${w.why}.` : 'No asset can carry relief now.', 'Simulation');
        for (const bd of res.plan.value.bids) L(bd.decline ? `${bd.agent}: declined: ${bd.decline}.` : `${bd.agent}: bid ${bd.cost} min (${bd.why}).`, 'Simulation');
        break; }
      case 'evac': {
        title = 'Evacuation'; act.startEvac && act.startEvac();
        res.b = this.call('computeEvacBottlenecks'); L('Evacuees walk to the nearest open shelter along the flow field.', 'Simulation');
        for (const c of (res.b.value || []).slice(0, 3)) L(`Crowding at ${c.x}, ${c.z}: ${c.n} people in 10 m.`, 'Simulation');
        break; }
      case 'status': {
        res.s = this.call('queryCorridorState', { name: intent.street || 'Aquino' }); const v = res.s.value;
        title = 'Corridor status';
        L(v ? `${v.street}: ${v.vehicles} vehicles, ${v.standing} standing, ${v.meanKmh ?? '–'} km/h average.` : res.s.note, 'Simulation');
        break; }
      case 'why': {
        const node = [...M.nodes.values()].find(n => intent.what.includes(n.id) || n.label.toLowerCase().includes(intent.what.replace(/[?.]/g, '').trim())) || M.nodes.get('relief_mode');
        res.chain = this.call('getCausalChain', { node: node.id }); title = 'Why: ' + node.label;
        for (const c of res.chain.value) L(`${c.label}: ${typeof c.value === 'number' ? Math.round(c.value * 10) / 10 : c.value}${c.unit ? ' ' + c.unit : ''}${c.note ? ' (' + c.note + ')' : ''}`, c.provenance);
        break; }
      case 'goto': { title = 'Go to ' + intent.place; const ok = act.goto ? act.goto(intent.place) : false; L(ok ? 'Camera moved.' : `No place called "${intent.place}" in this world.`, 'Simulation'); break; }
      case 'reset': { act.setInputs && act.setInputs({ quake_mag: 0, rain_mmph: 0, tide_m: 0.6, wind_kt: 8, grid_ok: true }); title = 'Back to normal'; L('All scenario inputs reset.', 'Simulation'); break; }
      default: title = 'Not understood'; L('Try: "M7.2 earthquake + high tide", "rain 40 mm", "fix bottleneck", "relief", "evacuate", "status Aquino", "why relief mode".', 'Simulation');
    }
    const toolResults = Object.fromEntries(Object.entries(res).map(([k, v]) => [k, v && v.value]));
    return { intent, title, lines, toolResults, arcs, by: 'rules' };
  }
}

// Optional local LLM over Ollama's HTTP API (http://localhost:11434). Used only if the person turns it on.
export function ollamaLLM({ url = 'http://localhost:11434/api/chat', model = 'qwen2.5:3b' } = {}) {
  return async ({ messages }) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: messages.map(m => ({ role: m.role === 'tool' ? 'user' : m.role, content: m.content })), stream: false }) });
    const j = await r.json(); return { content: j.message && j.message.content };
  };
}
