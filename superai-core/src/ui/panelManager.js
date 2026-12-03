// Four modes instead of a wall of buttons, and one docked inspector whose content follows the selection.
// Every number shown carries a provenance chip (Live / Historical / Estimated / Illustrative / Simulation).
import { esc } from './commandBar.js';

export const MODES = {
  mobility: { label: 'Mobility', cmds: [
    { cmd: 'fix bottleneck', hint: 'Traffic Doctor: test fixes in What-If rollouts, apply the best' },
    { cmd: 'status Aquino', hint: 'Corridor state on Aquino Ave / Diversion Road' },
    { cmd: 'go to bridge', hint: 'Fly the camera to Diversion Bridge' },
    { cmd: 'speed 4', hint: 'Run the simulation 4× real time' }] },
  environment: { label: 'Environment & Energy', cmds: [
    { cmd: 'rain 40 mm high tide', hint: 'Rain at high tide: drains, flood depth, road capacity' },
    { cmd: 'tide 1.9', hint: 'Set the tide (m)' },
    { cmd: 'why flood', hint: 'Causal chain behind the flood depth' },
    { cmd: 'mesh', hint: 'Show the Causal Mesh' }] },
  crisis: { label: 'Crisis & Relief', cmds: [
    { cmd: 'M7.2 earthquake + high tide', hint: 'Quake: bridge capacity, EMS load, relief mode' },
    { cmd: 'relief', hint: 'Contract-Net auction: convoy, PAF helicopter or PN boat' },
    { cmd: 'evacuate', hint: 'Walkers follow the flow field to shelters' },
    { cmd: 'why relief mode', hint: 'Why relief goes by air, sea or road' }] },
  studio: { label: 'Studio & Ops', cmds: [
    { cmd: 'reset', hint: 'Scenario back to normal' },
    { cmd: 'llm on qwen2.5:3b', hint: 'Optional local LLM via Ollama (grounded by a guardrail)' },
    { cmd: 'llm off', hint: 'Rules-only Commander' },
    { cmd: 'pause', hint: 'Pause the simulation' }, { cmd: 'speed 1', hint: 'Real time' }] },
};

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

  show(title, html, by = '') { this.dock.innerHTML = `<h2>${esc(title)}</h2>${by ? `<div class="by">${esc(by)}</div>` : ''}${html}`; this.open(); }
  home() {
    const m = MODES[this.mode];
    this.show(m.label, `<p class="hint">Press <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>K</kbd> to ask or command.</p><div class="quick">${m.cmds.map(c => `<button data-run="${esc(c.cmd)}" title="${esc(c.hint)}">${esc(c.cmd)}</button>`).join('')}</div>`);
  }
  briefing(b, ms) {
    const lines = b.lines.map(l => `<div class="line"><span class="prov ${esc(l.provenance)}">${esc(l.provenance)}</span><span>${esc(l.text)}</span></div>`).join('');
    this.show(b.title, (b.summary ? `<p>${esc(b.summary)}</p>` : '') + lines, `by ${b.by} · ${ms} ms`);
    const worst = ['Illustrative', 'Estimated', 'Historical', 'Live', 'Simulation'].find(p => b.lines.some(l => l.provenance === p));
    this.setRibbon(worst ? `This briefing rests on ${worst.toLowerCase()} data at its weakest.` : '');
  }
  meshView(nodes) {
    this.mesh = nodes;
    const row = n => `<div class="row"><span><span class="prov ${esc(n.provenance)}">${esc(n.provenance[0])}</span> ${esc(n.label)}</span><span class="v">${typeof n.value === 'number' ? Math.round(n.value * 10) / 10 : esc(n.value)} ${esc(n.unit || '')}</span></div>`;
    this.show('Causal Mesh', `<p class="hint">Inputs</p>${nodes.filter(n => n.kind === 'input').map(row).join('')}<p class="hint">Derived (recomputed in topological order when an input changes)</p>${nodes.filter(n => n.kind !== 'input').map(row).join('')}`);
  }
  setRibbon(text) { this.ribbon.querySelector('.sp').textContent = text; }
}
