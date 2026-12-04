// Four modes instead of a wall of buttons, and one docked inspector whose content follows the selection.
// Every number shown carries a provenance chip (Live / Historical / Estimated / Illustrative / Simulation).
import { esc } from './commandBar.js';
import { ROSTER } from '../ai/roster.js';
const GROUP = Object.fromEntries(ROSTER.map(a => [a.id, a.group]));

export const MODES = {
  mobility: { label: 'Mobility', cmds: [
    { cmd: 'fix bottleneck', hint: 'Traffic Doctor: test fixes from the live street in What-If rollouts, apply the best' },
    { cmd: 'status Diversion', hint: 'Vehicles, queue and speed on Diversion Road (Benigno S. Aquino Jr. Ave)' },
    { cmd: 'go to Iloilo Bridge', hint: 'Fly the camera to a place, bridge, street or district' },
    { cmd: 'undo', hint: 'Reverse the fixes applied to the live city' },
    { cmd: 'autopilot on', hint: 'The Traffic Doctor fixes lasting queues on its own and learns from the outcome' },
    { cmd: 'speed 4', hint: 'Run the simulation 4× real time' }] },
  environment: { label: 'Environment & Energy', cmds: [
    { cmd: 'rain 40 mm for 2 h', hint: 'The app water model: flood level, streets closed by the MMDA gauge, pumps' },
    { cmd: 'rain 60 mm high tide', hint: 'Heavy rain while the tide shuts the outfalls' },
    { cmd: 'grid down', hint: 'Power cut: pumping stations and EV chargers stop' },
    { cmd: 'EV status', hint: 'Public charging sites, points working and load' },
    { cmd: 'why flood level', hint: 'Causal chain behind the flood level' },
    { cmd: 'mesh', hint: 'Show the Causal Mesh' }] },
  crisis: { label: 'Crisis & Relief', cmds: [
    { cmd: '1948 earthquake', hint: 'Repeat of the 1948 Lady Caycay quake: intensity, damage, bridges, EMS, relief' },
    { cmd: 'M6.3 thrust earthquake', hint: 'PHIVOLCS scenario: blind thrust 15 km south-west of the city' },
    { cmd: 'relief', hint: 'Contract-Net auction: convoy, PAF helicopter or PN boat, City Hall to Mandurriao' },
    { cmd: 'evacuate', hint: 'Walkers around the view go to the nearest open spaces, around buildings' },
    { cmd: 'why relief mode', hint: 'Why relief goes by air, sea or road' }] },
  agents: { label: 'Agents', cmds: [
    { cmd: 'plan typhoon', hint: 'Planner: apply a typhoon and get ordered steps, each from the agent that found it' },
    { cmd: 'plan earthquake', hint: 'Planner: a repeat of the 1948 earthquake, step by step' },
    { cmd: 'plan flood', hint: 'Planner: rain like 26 September 2025, step by step' },
    { cmd: 'forecast', hint: 'Forecaster: the storm hour by hour: when streets close, the peak, when they reopen' },
    { cmd: 'risk', hint: 'Risk: one index per district from flood, shaking, access and power' },
    { cmd: 'bulletin', hint: 'Advisory: the public alert level and bulletin (simulated)' },
    { cmd: 'ambulances', hint: 'Responders: hospital and fire station to every district, around closures' },
    { cmd: 'check', hint: 'Critic: what the other agents missed, and what would help most' },
    { cmd: 'agents', hint: 'The whole team and what each did last' }] },
  studio: { label: 'Studio & Ops', cmds: [
    { cmd: 'activity', hint: 'What every agent did, and what set it off' },
    { cmd: 'what have you learned', hint: 'Fixes that work where, how far to trust predictions, learned phrases' },
    { cmd: 'forget', hint: 'Clear what the SuperAI has learned on this computer' },
    { cmd: 'reset', hint: 'Scenario back to normal' },
    { cmd: 'llm on qwen2.5:3b', hint: 'Optional local LLM via Ollama (grounded by a guardrail)' },
    { cmd: 'llm off', hint: 'Rules-only Commander' },
    { cmd: 'pause', hint: 'Pause the simulation' }, { cmd: 'speed 1', hint: 'Real time' }] },
};

const fmt = v => (typeof v === 'number' ? String(Math.round(v * 10) / 10) : v && typeof v === 'object' ? esc(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => `${k.replace(/_/g, ' ')} ${typeof x === 'number' ? Math.round(x * 10) / 10 : x}`).join(', ')) : esc(v));
const LEGEND = `<p class="hint legend"><b style="color:#e03131">■</b> closed <b style="color:#1c7ed6">■</b> closed to light vehicles (flood) <b style="color:#f08c00">■</b> one lane each way <b style="color:#74c0fc">■</b> slower · red vehicles are standing</p>`;

export class PanelManager {
  constructor({ app, dock, modes, ribbon, onMode }) {
    this.app = app; this.dock = dock; this.ribbon = ribbon; this.mode = 'mobility'; this.onMode = onMode; this.mesh = [];
    modes.innerHTML = Object.entries(MODES).map(([k, m]) => `<button data-mode="${k}" aria-pressed="${k === this.mode}">${m.label}</button>`).join('');
    modes.addEventListener('click', e => { const b = e.target.closest('button'); if (b) this.setMode(b.dataset.mode); });
    this.modes = modes; this.home();
  }
  setMode(k) { if (!MODES[k]) return; this.mode = k; for (const b of this.modes.children) b.setAttribute('aria-pressed', b.dataset.mode === k); this.home(); this.onMode && this.onMode(k); }
  suggestions() { const cur = MODES[this.mode].cmds, rest = Object.entries(MODES).filter(([k]) => k !== this.mode).flatMap(([, m]) => m.cmds); return [...cur, ...rest]; }
  open() { this.app.classList.remove('dock-closed'); } toggle() { this.app.classList.toggle('dock-closed'); }

  show(title, html, by = '', view = 'other') { this.view = view; this.dock.innerHTML = `<h2>${esc(title)}</h2>${by ? `<div class="by">${esc(by)}</div>` : ''}${html}`; this.open(); }
  home() {
    const m = MODES[this.mode], extra = this.mode === 'agents' && this.agentsView ? this.agentsView() : LEGEND;
    this.show(m.label, `<p class="hint">Press <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>K</kbd> to ask or command.</p><div class="quick">${m.cmds.map(c => `<button data-run="${esc(c.cmd)}" title="${esc(c.hint)}">${esc(c.cmd)}</button>`).join('')}</div>${extra}`, '', 'home:' + this.mode);
  }
  // the Agents page follows the team live, without losing the reader's place
  refreshAgents() { if (this.view !== 'home:agents') return; const top = this.dock.scrollTop; this.home(); this.dock.scrollTop = top; }
  briefing(b, ms) {
    const lines = b.lines.map(l => {
      if (l.chain && l.by) { const t = l.text.replace(/^(↳ )+/, '').slice(l.by.length + 2);   // the agent chain: indented by depth, the agent as a chip
        return `<div class="line chain" style="--lv:${Math.max(0, (l.level || 1) - 1)}"><span class="who" data-g="${esc(GROUP[l.by] || 'act')}">${esc(l.by)}</span><span>${esc(t)}</span></div>`; }
      const st = l.text.match(/^(\d+)\. (Now|Next hours|After): (.*)$/);   // a Planner step
      if (st) return `<div class="line step"><span class="num">${st[1]}</span><span class="phase" data-p="${esc(st[2])}">${esc(st[2])}</span><span>${esc(st[3])}</span></div>`;
      return `<div class="line"><span class="prov ${esc(l.provenance)}">${esc(l.provenance)}</span><span>${esc(l.text)}</span></div>`; }).join('');
    this.show(b.title, (b.summary ? `<p>${esc(b.summary)}</p>` : '') + lines, `by ${b.by} · ${ms} ms`);
    const worst = ['Illustrative', 'Estimated', 'Historical', 'Live', 'Simulation'].find(p => b.lines.some(l => l.provenance === p));
    this.setRibbon(worst ? `This briefing rests on ${worst.toLowerCase()} data at its weakest.` : '');
  }
  meshView(nodes) {
    this.mesh = nodes;
    const row = n => `<div class="row"><span><span class="prov ${esc(n.provenance)}">${esc(n.provenance[0])}</span> ${esc(n.label)}</span><span class="v">${fmt(n.value)} ${esc(n.unit || '')}</span></div>`;
    this.show('Causal Mesh', `<p class="hint">Inputs</p>${nodes.filter(n => n.kind === 'input').map(row).join('')}<p class="hint">Derived (recomputed in topological order when an input changes)</p>${nodes.filter(n => n.kind !== 'input').map(row).join('')}`);
  }
  setRibbon(text) { this.ribbon.querySelector('.sp').textContent = text; }
}
