// Tier 2 — the strategic Commander. It turns a request into tool calls and a briefing.
//   * Offline: a small deterministic intent grammar (always available, always the fallback).
//   * Optional LLM (local Ollama / LM Studio, or an in-browser WebGPU model passed in as `llm`):
//     it may only CALL TOOLS and then summarise; a guardrail rejects any answer that contains a number
//     no tool returned, and the deterministic briefing is shown instead.
// Briefings carry the provenance of every line: Live, Historical, Estimated, Illustrative or Simulation.

import { SCENARIOS } from './superAgents.js';
import { ROSTER } from './roster.js';

const NUM = /-?\d+(?:\.\d+)?/g;
const FIXN = { 'green+': 'More green time', enforcer: 'A traffic enforcer', contra: 'Contraflow', steer: 'Steering routes away' };
const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const peisRoman = I => ROMAN[Math.max(0, Math.min(10, Math.round(I)))];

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
  if (/^(activity|events?|what happened|what('s| is) happening|log)\b/.test(s)) return { kind: 'activity' };
  if (/\b(what (have )?you learn\w*|learned|learnt|memory)\b/.test(s)) return { kind: 'learned' };
  if ((m = s.match(/^autopilot\s*(on|off)?$/))) return { kind: 'autopilot', on: m[1] !== 'off' };
  if ((m = s.match(/^(?:go ?to|fly to)\s+(.+)$/))) return { kind: 'goto', place: m[1] };
  if (/^(plan|prepare|playbook|get ready)\b/.test(s)) return { kind: 'plan', scenario: /quake|earthquake|lindol|1948/.test(s) ? 'earthquake' : /typhoon|bagyo|storm|signal/.test(s) ? 'typhoon' : /flood|rain|baha|ulan/.test(s) ? 'flood' : 'typhoon' };
  if (/\b(forecast|next hours|what happens next|timeline)\b/.test(s)) return { kind: 'forecast' };
  if (/\b(risk|most affected|worst (hit|district))\b/.test(s)) return { kind: 'risk' };
  if (/\b(bulletin|advisory|alert level|alert)\b/.test(s)) return { kind: 'bulletin' };
  if (/\b(ambulances?|responders?|hospitals?|fire ?trucks?|fire station)\b/.test(s)) return { kind: 'responders' };
  if (/^(agents|team|who is working|the team)\b/.test(s)) return { kind: 'agents' };
  if (/^(check|critic|double.?check|what am i missing|what did (we|you) miss)/.test(s)) return { kind: 'check' };
  if ((m = s.match(/^(?:why|explain)\s+(.+)$/))) return { kind: 'why', what: m[1] };
  const preset = /\b1948\b|lady caycay/.test(s) ? '1948' : /west panay|\bfault\b/.test(s) ? 'wpf' : /\bthrust\b/.test(s) ? 'thrust' : undefined;
  if ((m = s.match(/\b(?:m|mag(?:nitude)?\s*)(\d(?:\.\d)?)\b.*\b(?:quake|earthquake|lindol)\b|\b(?:quake|earthquake|lindol)\b.*\b(?:m|mag(?:nitude)?\s*)(\d(?:\.\d)?)\b/)))
    return { kind: 'quake', mag: +(m[1] || m[2]), preset, highTide: /high tide|taob/.test(s) };
  if (/\b(quake|earthquake|lindol)\b/.test(s) && !/^(?:why|explain)/.test(s)) return { kind: 'quake', mag: undefined, preset: preset || 'thrust', highTide: /high tide|taob/.test(s) };
  if ((m = s.match(/\brain\b\D*(\d+(?:\.\d+)?)\s*(?:mm)?/))) { const h = s.match(/(?:for\s*)?(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)\b/); return { kind: 'rain', mmph: +m[1], hours: h ? +h[1] : undefined, highTide: /high tide|taob/.test(s) }; }
  if (/\b(grid|power|brownout|blackout|kuryente)\b/.test(s)) return { kind: 'power', on: !/\b(down|out|off|fail\w*|cut|brownout|blackout|wala)\b/.test(s) };
  if (/\b(ev|evs|charg\w*|electric vehicles?)\b/.test(s)) return { kind: 'ev' };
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
  // world: optional; with a prepared city (world.floodFx) the briefings use the whole-city models
  // bus, learner, agents: optional; with them every request is an event, its consequences are listed, and phrases are learned
  constructor({ tools, mesh, actions = {}, llm = null, world = null, bus = null, learner = null, agents = null }) {
    this.tools = tools; this.mesh = mesh; this.llm = llm; this.world = world; this.history = []; this.bus = bus; this.learner = learner; this.agents = agents; this.cause = null; this.pendingUnknown = null;
    this.actions = actions;
    if (bus && actions.setInputs) { const set = actions.setInputs; this.actions = { ...actions, setInputs: o => { set(o); bus.emit('scenario.set', o, { by: 'commander', cause: this.cause, text: 'Scenario: ' + Object.entries(o).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', ') }); } }; }
  }

  call(name, args) { const t = this.tools[name]; if (!t) return { value: null, note: `no tool ${name}` }; const r = t.run(args || {}); this.history.push({ tool: name, args, result: r }); return r; }

  // several bridges closing (or reopening) for the same reason read as one line
  group(C) { const out = [], seen = new Map();
    for (const e of C) { const key = /^bridge\./.test(e.type) ? e.type + '@' + e.cause : null;
      if (key && seen.has(key)) { const g = seen.get(key); g.names.push(e.data.name); g.text = `${g.names.length} bridges ${e.type === 'bridge.closed' ? 'closed' : 'reopened'}: ${[...new Set(g.names)].join(', ')}`; continue; }
      const g = { e, text: e.text, names: key ? [e.data.name] : [] }; if (key) seen.set(key, g); out.push(g); }
    return out; }
  // how far to indent an event: its ancestors below `from` (or all of them), not counting the internal scenario.set hop
  shown(e, from = null) { const ch = this.bus.chain(e.id); let i = from ? ch.findIndex(x => x.id === from) : 0; if (i < 0) i = 0; return ch.slice(i + (from ? 1 : 0), -1).filter(x => x.type !== 'scenario.set').length + (from ? 1 : 0); }
  async ask(text, opts = {}) {   // opts.at: [x, z] the place the person is looking at (for "evacuate")
    let intent = parseIntent(text), learnedLine = null;
    if (this.learner) {   // words it did not know: use what they meant last time; otherwise remember them until the next request works
      if (intent.kind === 'unknown') { const r = this.learner.recall(text); if (r) { intent = parseIntent(r.command); learnedLine = `Understood "${text}" as "${r.command}" (learned from an earlier request).`; } else this.pendingUnknown = { text, at: Date.now() }; }
      else if (this.pendingUnknown && Date.now() - this.pendingUnknown.at < 180000) { this.learner.learnPhrase(this.pendingUnknown.text, text); learnedLine = `I'll remember that "${this.pendingUnknown.text}" means "${text}".`; this.pendingUnknown = null; }
    }
    const req = this.bus ? this.bus.emit('request', { text, intent: intent.kind }, { by: 'person', text: `"${text}"` }) : null; this.cause = req;
    const b = this.brief(intent, opts); this.cause = null;
    if (learnedLine) b.lines.unshift({ text: learnedLine, provenance: 'Simulation' });
    if (req && !['activity', 'learned'].includes(intent.kind)) { const C = this.bus.consequences(req.id).filter(e => e.type !== 'scenario.set' && e.text); b.chain = C.map(e => ({ type: e.type, by: e.by, text: e.text, level: e.level }));
      for (const g of this.group(C).slice(0, 18)) { const lv = Math.min(3, this.shown(g.e, req.id)); b.lines.push({ text: `${'↳ '.repeat(lv)}${g.e.by}: ${g.text}`, provenance: g.e.provenance || 'Simulation', chain: true, level: lv, by: g.e.by }); }
      b.toolResults.chain = C.map(e => e.text); }
    if (!this.llm) return b;
    try { // the LLM may rephrase the briefing from the SAME tool results, nothing more
      // the model sees the tool results and the deterministic briefing built from them; every number it writes must come from those
      const facts = { ...b.toolResults, briefing: b.lines.map(l => l.text) };
      const ans = await this.llm({ messages: [{ role: 'system', content: 'You brief Iloilo City operations staff. Summarise the facts below in two or three plain sentences. Use only numbers that appear in the facts; do not invent, round differently or convert any number.' }, { role: 'user', content: text }, { role: 'tool', content: JSON.stringify(facts) }] });
      const content = ans && ans.content ? String(ans.content).trim() : '';
      const g = groundedNumbers(content, facts);
      if (content && g.ok) return { ...b, summary: content, by: 'LLM (grounded)' };
      return { ...b, by: 'rules (LLM answer rejected: numbers not from any tool: ' + g.ungrounded.slice(0, 5).join(', ') + ')' };
    } catch (e) { return { ...b, by: 'rules (LLM unavailable: ' + String(e.message || e).slice(0, 80) + ')' }; }
  }

  // Deterministic briefing for an intent: tool calls, scenario changes and the lines to show.
  brief(intent, opts = {}) {
    if (this.world && this.world.floodFx) return this.cityBrief(intent, opts);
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

  // The whole city: the same intents, answered with the app-calibrated models and the live city simulation.
  cityBrief(intent, opts) {
    const lines = [], res = {}, act = this.actions, M = this.mesh, W = this.world; let title = '', arcs = [];
    const L = (text, provenance) => lines.push({ text, provenance }), pv = id => M.nodes.get(id).provenance;
    const r1 = v => Math.round(v * 10) / 10, HALL = [150, 280], ACROSS = [-3900, -1700];   // City Hall; Mandurriao, across the Iloilo River
    const floodLines = () => {
      const F = M.get('flood_level'), fr = M.get('flood_roads');
      L(`Flood level ${F} (1.0 = the 26 September 2025 flood), from the app's water model.`, pv('flood_level'));
      if (F > 0) {
        L(`Roads by the MMDA gauge: ${fr.km_closed} km impassable to all vehicles, ${fr.km_no_light} km closed to light vehicles, ${fr.km_slow} km slower.`, pv('flood_roads'));
        if (fr.deepest) L(`Deepest street: ${fr.deepest}, about ${fr.deepest_in} inches.`, pv('flood_roads'));
      }
      L(`Drains take ${M.get('drain_mmph')} mm/h; ${r1(M.get('runoff_mmph'))} mm/h stands in the streets. Pumping stations running: ${M.get('pumps_online')} of ${W.pumps.length}.`, pv('pumps_online'));
    };
    const relief = () => {
      res.plan = this.call('planRelief', { from: { x: HALL[0], z: HALL[1] }, to: { x: ACROSS[0], z: ACROSS[1] }, crossesRiver: true });
      const w = res.plan.value.winner;
      L(w ? `Relief from City Hall to Mandurriao: ${w.label}, ${w.why}.` : 'No relief asset can make the crossing now; wait for conditions.', 'Simulation');
      for (const bd of res.plan.value.bids) if (bd.decline) L(`${bd.agent}: not possible: ${bd.decline}.`, 'Simulation');
      arcs.push({ from: HALL, to: ACROSS, color: w && /PAF/.test(w.label) ? 0xffb020 : w && /PN/.test(w.label) ? 0x2a8fd6 : 0x2bd67b });
    };
    switch (intent.kind) {
      case 'quake': {
        const q = W.quakes[intent.preset || 'thrust'], mag = intent.mag || q.M;
        act.setInputs && act.setInputs({ quake_mag: mag, quake_depth: q.depth, quake_x: q.x, quake_z: q.z, ...(intent.highTide ? { tide_m: 1.9 } : {}) });
        title = `Earthquake M${mag}${intent.highTide ? ' + high tide' : ''}`;
        res.mmi = this.call('getCausalChain', { node: 'mmi' }); res.damage = this.call('getCausalChain', { node: 'damage' }); res.bridge = this.call('getCausalChain', { node: 'bridge_cap' });
        L(`${q.name}${intent.mag && intent.mag !== q.M ? ` (at M${mag})` : ''}, ${q.depth} km deep.`, intent.preset === '1948' ? 'Historical' : 'Simulation');
        const I = M.get('mmi'), d = M.get('damage');
        L(`Shaking at City Hall: intensity ${peisRoman(I)} (${I}) on the PHIVOLCS scale; up to ${peisRoman(d.maxI)} on the softest ground.`, pv('mmi'));
        L(`Buildings: about ${d.complete} collapsed, ${d.extensive} heavily damaged, ${d.moderate} moderately damaged.`, pv('damage'));
        const bn = b => (W.bridges.filter(o => o.n === b.n).length > 1 ? `${b.n} (${b.river})` : b.n), groups = { 'Closed for inspection': [], 'One lane each way pending inspection': [], 'Open but slower': [] };
        for (const [k, b] of W.bridges.entries()) { const c = M.get('bridge_' + k); if (c < 1) groups[c === 0 ? 'Closed for inspection' : c <= 0.5 ? 'One lane each way pending inspection' : 'Open but slower'].push(bn(b)); }
        for (const [g, list] of Object.entries(groups)) if (list.length) L(`${g}: ${list.join(', ')}.`, pv('bridge_cap'));
        L(`EMS calls expected: ${M.get('ems_calls_ph')} per hour.`, pv('ems_calls_ph'));
        relief();
        break; }
      case 'rain': case 'tide': {
        act.setInputs && act.setInputs(intent.kind === 'rain' ? { rain_mmph: intent.mmph, rain_hours: intent.hours || 2, ...(intent.highTide ? { tide_m: 1.9 } : {}) } : { tide_m: intent.m });
        title = intent.kind === 'rain' ? `Rain ${intent.mmph} mm/h for ${intent.hours || 2} h${intent.highTide ? ' at high tide' : ''}` : `Tide ${intent.m} m`;
        res.flood = this.call('getCausalChain', { node: 'flood_roads' });
        floodLines();
        if (M.get('tide_m') >= 1.4) L(`Tide ${M.get('tide_m')} m: most gravity outfalls are shut (taob); share still open ${Math.round(M.get('outfalls_open') * 100)}%.`, pv('outfalls_open'));
        break; }
      case 'power': {
        act.setInputs && act.setInputs({ grid_ok: intent.on }); title = intent.on ? 'Power back' : 'Grid down';
        res.power = this.call('getCausalChain', { node: 'shelter_power' }); res.ev = this.call('getCausalChain', { node: 'ev_online' });
        L(`Pumping stations running: ${M.get('pumps_online')} of ${W.pumps.length}${intent.on ? '' : ' (none has a generator in the data)'}.`, pv('pumps_online'));
        L(`EV charging points working: ${M.get('ev_online')}; charging load ${M.get('ev_load_kw')} kW.`, pv('ev_online'));
        L(`Shelters run on: ${M.get('shelter_power')}.`, pv('shelter_power'));
        if (M.get('flood_level') > 0) floodLines();
        break; }
      case 'ev': {
        title = 'EV charging'; res.ev = this.call('getCausalChain', { node: 'ev_load_kw' });
        L(`${W.ev.length} public charging sites; ${M.get('ev_online')} points working; load about ${M.get('ev_load_kw')} kW.`, pv('ev_load_kw'));
        for (const e of W.ev.filter(e => e.dc > 0).slice(0, 4)) L(`${e.name}: ${e.dc} DC fast, ${e.ac} AC (${e.price}).`, 'Estimated');
        break; }
      case 'fix': {
        title = 'Traffic Doctor';
        if (this.agents) {   // through the agents: tested with what was learned, applied, then measured and learned from
          const r = this.agents.doctorNow(this.cause), d = r && r.d;
          if (!d) { L(r && r.busy ? 'The Traffic Doctor is busy with a test; ask again in a moment.' : 'No queue worth fixing right now.', 'Simulation'); res.fix = { value: { hotspot: null } }; break; }
          L(`Worst queue: ${d.hot.name || 'link ' + d.hot.idx} (${d.hot.queue} vehicles standing), a ${d.ctx.split('|').join(', ')}.`, 'Simulation');
          for (const t of d.tested) { const k = t.id.replace(/\d+$/, ''), pr = t.prior; L(`${t.label}: delay nearby ${t.delayChange > 0 ? '+' : ''}${Math.round(t.delayChange * 100)}%, citywide ${t.cityChange > 0 ? '+' : ''}${Math.round(t.cityChange * 100)}% in a ${this.agents.seconds || 30} s rollout${d.recommended[0] === t ? ' (applied)' : ''}${pr && pr.tested > 1 ? `; at places like this it has helped ${pr.helped} of ${pr.tested} times` : ''}.`, 'Simulation');
            const tr = this.learner && this.learner.trust(k); if (tr && d.recommended[0] === t) L(`How far to trust that: past predictions for ${FIXN[k] || k} were off by ${Math.round(tr.meanErr * 100)} points on average, right direction ${Math.round(tr.agree * 100)}% of ${tr.n} times.`, 'Simulation'); }
          for (const s2 of d.skipped) L(`Not tested: ${s2.label}; it never helped at places like this (${s2.prior ? s2.prior.tested : 0} tests).`, 'Simulation');
          L(d.recommended.length ? 'I will measure the street a minute from now and learn from what really happened; "undo" reverses the fix.' : 'None of the tested fixes cut delay by a tenth; nothing applied.', 'Simulation');
          res.fix = { value: { hotspot: d.hot.name, standing: d.hot.queue, tested: d.tested.map(t => ({ label: t.label, pct: Math.round(t.delayChange * 100), city: Math.round(t.cityChange * 100) })), skipped: d.skipped.map(x => x.label) } }; break;
        }
        res.fix = this.call('simulateIntervention', { seconds: 60 }); const v = res.fix.value;
        if (!v.hotspot) { L('No queue worth fixing right now.', 'Simulation'); break; }
        L(`Worst queue: ${v.hotspot} (${v.standing} vehicles standing).`, 'Simulation');
        for (const t of v.tested) L(`${t.label}: delay nearby ${t.delayChangePct > 0 ? '+' : ''}${t.delayChangePct}%, citywide ${t.cityChangePct > 0 ? '+' : ''}${t.cityChangePct}% in a ${v.seconds} s rollout from the live street${v.recommended.includes(t.id) ? ' (recommended)' : ''}.`, 'Simulation');
        if (v.recommended.length && act.applyIntervention) { act.applyIntervention(v.recommended[0]); L('Applied the best tested fix to the live city; "undo" reverses it.', 'Simulation'); }
        else L('None of the tested fixes cut delay by a tenth; nothing applied.', 'Simulation');
        break; }
      case 'relief': { title = 'Relief across the river'; relief(); break; }
      case 'evac': {
        const at = opts.at || HALL; title = 'Evacuation';
        const near = W.shelters.map(s => ({ s, d: Math.hypot(s[0] - at[0], s[1] - at[1]) })).sort((a, b) => a.d - b.d).slice(0, 3);
        act.startEvac && act.startEvac(at);
        res.b = this.call('computeEvacBottlenecks');
        L(near.length ? `Walkers leave the streets around the view for the nearest open spaces (from OSM, not the city's official list): ${near.map(n => `${n.s[2].replace(/ \(.*/, '')} ${Math.round(n.d)} m away`).join(', ')}.` : 'No open space near here.', 'Estimated');
        L('They walk a 5 m flow field that goes around buildings and water.', 'Simulation');
        for (const c of (res.b.value || []).slice(0, 3)) L(`Crowding at ${c.x}, ${c.z}: ${c.n} people in 10 m.`, 'Simulation');
        break; }
      case 'status': {
        res.s = this.call('queryCorridorState', { name: intent.street || 'Diversion' }); const v = res.s.value; title = 'Street status';
        L(v ? `${v.street}: ${v.vehicles} vehicles, ${v.standing} standing, ${v.meanKmh ?? '–'} km/h average.` : res.s.note, 'Simulation');
        break; }
      case 'reset': { act.setInputs && act.setInputs({ quake_mag: 0, rain_mmph: 0, rain_hours: 2, tide_m: 0.77, wind_kt: 8, grid_ok: true }); title = 'Back to normal'; L('All scenario inputs reset.', 'Simulation'); break; }
      case 'activity': { title = 'Activity'; const E = this.bus ? this.bus.recent(40).filter(e => e.text && e.type !== 'scenario.set').slice(0, 18).reverse() : [];   // oldest first, so each chain reads downwards
        if (!E.length) L('Nothing has happened yet.', 'Simulation'); for (const e of E) { const lv = Math.min(3, this.shown(e)); lines.push({ text: `${'↳ '.repeat(lv)}${e.by}: ${e.text}`, provenance: e.provenance || 'Simulation', chain: true, level: lv, by: e.by }); }
        res.activity = { value: E.map(e => e.text) }; break; }
      case 'learned': { title = 'What I have learned'; const S = this.learner ? this.learner.summary() : null;
        if (!S || !S.tests && !S.phrases) { L('Nothing yet: I learn from every fix I test or apply, and from requests I first did not understand.', 'Simulation'); break; }
        L(`${S.tests} What-If tests and ${S.outcomes} measured outcomes so far; ${S.phrases} phrases learned.`, 'Simulation');
        for (const f of S.fixes.slice(0, 6)) L(`${FIXN[f.kind] || f.kind} at a ${f.ctx.split('|').join(', ')}: helped in ${f.helped} of ${f.tested} tests${f.applied ? `; applied ${f.applied}×, measured ${f.meanReal > 0 ? '+' : ''}${f.meanReal}% on average` : ''}.`, 'Simulation');
        for (const a of S.accuracy) L(`Predictions for ${FIXN[a.kind] || a.kind}: off by ${a.meanErrPct} points on average; right direction ${a.agreePct}% of ${a.n}.`, 'Simulation');
        for (const [p, c] of S.phraseList) L(`"${p}" means "${c}".`, 'Simulation');
        res.learned = { value: S }; break; }
      case 'autopilot': { title = 'Autopilot ' + (intent.on ? 'on' : 'off'); if (this.agents) this.agents.autopilot = intent.on;
        L(intent.on ? 'The Traffic Doctor will test and apply fixes on its own when a queue lasts 20 s, at most once every 90 s, and learn from the outcome.' : 'The Traffic Doctor acts only when asked ("fix bottleneck").', 'Simulation'); break; }
      case 'plan': { const Sc = SCENARIOS[intent.scenario]; title = 'Plan: ' + intent.scenario;
        if (!this.agents || !this.agents.plan) { L('The Planner is not running.', 'Simulation'); break; }
        act.setInputs && act.setInputs(Sc.inputs(W)); L(`Scenario applied: ${Sc.label}. Say "reset" to go back.`, Sc.provenance);
        const steps = this.agents.plan(this.cause); res.plan = { value: steps };
        steps.forEach((st, i) => L(`${i + 1}. ${st.phase}: ${st.text} (${st.agent})`, 'Simulation'));
        for (const a of this.agents.responderArcs(this.agents.responders())) arcs.push(a);
        break; }
      case 'forecast': { title = 'Forecast'; const f = this.agents && this.agents.forecast ? this.agents.forecast() : null;
        if (!f) { L('No rain above what the drains take (12 mm/h), so nothing to forecast. Try "rain 40 mm for 2 h" first.', 'Estimated'); break; }
        res.forecast = { value: { first: f.first, peak: f.peak, clear: f.clear } };
        L(`Rain ${f.R} mm/h for ${f.H} h, tide ${f.tide} m, ${f.pumps} pumping stations running.`, 'Estimated');
        L(this.agents.forecastText(f) + '.', 'Estimated');
        for (const q of f.pts.filter(q => Number.isInteger(q.h) && (!f.clear || q.h <= f.clear.h))) L(`${q.h} h: level ${q.F}; ${q.closed} km impassable, ${q.noLight} km closed to light vehicles, ${q.slow} km slower.`, 'Estimated');
        break; }
      case 'risk': { title = 'Risk by district'; const R = this.agents && this.agents.risk ? this.agents.risk() : [];
        res.risk = { value: R.map(r => ({ district: r.district, score: r.score })) };
        for (const r of R) L(`${r.district}: ${r.score} of 100${r.why.length ? ' — ' + r.why.join(', ') : ''}.`, 'Estimated');
        L('Index from flooded streets, building damage, responder access and power (prototype weights).', 'Estimated'); break; }
      case 'bulletin': { const a = this.agents && this.agents.advisory ? this.agents.advisory() : null; title = a ? 'Public bulletin: ' + a.name : 'Public bulletin';
        if (a) { res.bulletin = { value: a.lines }; for (const t of a.lines) L(t, 'Simulation'); } break; }
      case 'responders': { title = 'Ambulances and fire trucks'; const R = this.agents && this.agents.responders ? this.agents.responders() : [];
        res.responders = { value: R.map(o => ({ from: o.name, to: o.to.map(t => ({ district: t.district, min: t.min, normal: t.normal })) })) };
        for (const o of R) L(`${o.name} (${o.kind}): ${o.to.map(t => `${t.district} ${t.min === null ? 'no road' : t.min + ' min'}${t.state === 'slow' ? ` (normally ${t.normal})` : ''}`).join(', ')}.`, 'Simulation');
        if (R.length) { for (const a of this.agents.responderArcs(R)) arcs.push(a); L('Travel times from the router, with the live traffic and every closure. Green: normal; orange: much slower; red: no road.', 'Simulation'); }
        else L('No hospital or fire station in the map data.', 'Simulation');
        break; }
      case 'check': { title = 'Critic'; const flags = this.agents && this.agents.check ? this.agents.check() : [];
        res.check = { value: flags.map(f => f.text) };
        if (!flags.length) L('Nothing to flag: the agents agree and no action stands out.', 'Simulation');
        for (const f of flags) { L(f.text + '.', 'Estimated'); if (f.action) L('→ ' + f.action + '.', 'Estimated'); } break; }
      case 'agents': { title = 'The SuperAI team'; const E = this.bus ? this.bus.recent(400) : [];
        for (const a of ROSTER) { const mine = E.filter(e => e.by === a.id && e.text); L(`${a.name}: ${a.role}. ${mine.length ? `${mine.length} recent actions; last: ${mine[0].text}` : 'Nothing yet.'}`, 'Simulation'); }
        break; }
      case 'why': case 'goto': return Commander.prototype.brief.call({ ...this, world: null, call: this.call.bind(this) }, intent, opts);
      default: title = 'Not understood'; L('Try: "1948 earthquake", "M6.5 quake", "rain 50 mm for 3 h", "grid down", "EV status", "fix bottleneck", "relief", "evacuate", "status Diversion", "why flood level", "plan typhoon", "forecast", "risk", "bulletin", "ambulances", "check", "agents", "activity", "what have you learned".', 'Simulation');
        if (this.learner) L('If you say it another way next, I will remember what you meant.', 'Simulation');
    }
    const toolResults = Object.fromEntries(Object.entries(res).map(([k, v]) => [k, v && v.value]));
    return { intent, title, lines, toolResults, arcs, by: 'rules' };
  }
}

// Optional local LLM over Ollama's HTTP API (http://localhost:11434). Used only if the person turns it on.
export function ollamaLLM({ url = 'http://localhost:11434/api/chat', model = 'qwen2.5:3b' } = {}) {
  return async ({ messages }) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: messages.map(m => ({ role: m.role === 'tool' ? 'user' : m.role, content: m.content })), stream: false }) });
    if (!r.ok) throw new Error(`LLM server answered ${r.status}`);
    const j = await r.json(); return { content: j.message && j.message.content, model: j.model };
  };
}
