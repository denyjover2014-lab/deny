// Main thread: draw and listen. Tier 0 (simulation) and Tiers 1–2 (mesh, doctor, commander) live in two
// Web Workers; this file only routes messages between them and the view.
import './ui/styles.css';
import SimWorker from './sim/sim.worker.js?worker&inline';
import BrainWorker from './ai/brain.worker.js?worker&inline';
import { CityRenderer } from './engine/renderer.js';
import { CommandBar } from './ui/commandBar.js';
import { PanelManager } from './ui/panelManager.js';

const $ = s => document.querySelector(s);
const view = new CityRenderer($('#gl'));
const sim = new SimWorker(), brain = new BrainWorker();
const state = { frames: 0, drawn: 0, fps: 0, simMs: 0, t: 0, kpi: {}, counts: [], calls: 0, pending: null, briefings: 0, lastBriefing: null, applied: [], errors: [] };
window.__app = state;   // read by the headless checks

const panels = new PanelManager({ app: $('#app'), dock: $('#dock'), modes: $('#modes'), ribbon: $('#ribbon') });
const toast = msg => { const d = document.createElement('div'); d.textContent = msg; $('#toast').append(d); setTimeout(() => d.remove(), 4000); };
let askId = 0;
const cmdbar = new CommandBar($('#cmd'), { suggestions: () => panels.suggestions(), onRun: run });
$('#ask').addEventListener('click', () => cmdbar.open());
$('#dock-t').addEventListener('click', () => { panels.toggle(); requestAnimationFrame(() => view.resize()); });
$('#dock').addEventListener('click', e => { const b = e.target.closest('[data-run]'); if (b) run(b.dataset.run); });

// Local commands are handled here; everything else is a question for the Commander.
function run(text) {
  const s = text.trim().toLowerCase(); let m;
  if ((m = s.match(/^speed\s+(\d+(?:\.\d+)?)$/))) { sim.postMessage({ type: 'speed', k: +m[1] }); toast(`Simulation ×${m[1]}`); return; }
  if (s === 'pause') { sim.postMessage({ type: 'speed', k: 0 }); toast('Paused'); return; }
  if (s === 'mesh') { brain.postMessage({ type: 'meshView', show: true }); state.showMesh = true; return; }
  if ((m = s.match(/^mode\s+(\w+)/))) { panels.setMode(Object.keys({ mobility: 1, environment: 1, crisis: 1, studio: 1 }).find(k => k.startsWith(m[1])) || 'mobility'); return; }
  if ((m = s.match(/^llm\s+(on|off)\s*(\S*)/))) { brain.postMessage({ type: 'llm', on: m[1] === 'on', model: m[2] || 'qwen2.5:3b', url: 'http://localhost:11434/api/chat' }); return; }
  panels.show('Thinking…', `<p class="hint">${text.replace(/</g, '&lt;')}</p>`);
  brain.postMessage({ type: 'ask', id: ++askId, text });
}

sim.onmessage = e => {
  const m = e.data;
  if (m.type === 'frame') {
    if (state.pending) sim.postMessage({ type: 'recycle', buf: state.pending.buffer }, [state.pending.buffer]);   // newer frame wins; give the old buffer back
    state.pending = m.buf; state.frames++; state.t = m.t; state.kpi = m.kpi; state.simMs = m.simMs; state.lamps = m.lamps;
  } else if (m.type === 'ready') {
    view.setWorld(m, m.N); state.ready = true; state.N = m.N;
  } else if (m.type === 'stats') {
    brain.postMessage({ type: 'stats', stats: m.stats, crowd: m.crowd });
  } else if (m.type === 'applied') {
    state.applied.push(m.id); toast('Applied: ' + m.label);
  }
};
brain.onmessage = e => {
  const m = e.data;
  if (m.type === 'capacity') sim.postMessage({ type: 'capacity', changes: m.changes });
  else if (m.type === 'intervention') sim.postMessage({ type: 'intervention', id: m.id });
  else if (m.type === 'evac') sim.postMessage({ type: 'evac', walkers: m.walkers });
  else if (m.type === 'goto') view.goto(m.x, m.z);
  else if (m.type === 'mesh') { view.updateFlood(m.nodes); if (state.showMesh) { state.showMesh = false; panels.meshView(m.nodes); } }
  else if (m.type === 'llm') toast(m.on ? `Local LLM on (${m.model}); answers are checked against tool results` : 'Rules-only Commander');
  else if (m.type === 'briefing') {
    state.briefings++; state.lastBriefing = m.briefing; panels.briefing(m.briefing, m.ms);
    for (const a of m.briefing.arcs || []) view.addArc(a.from, a.to, a.color);
  }
};
for (const w of [sim, brain]) w.onerror = e => { state.errors.push(String(e.message || e)); toast('Worker error: ' + (e.message || e)); };
sim.postMessage({ type: 'init', seed: 7, vehicles: 260, capacity: 3000 });

// The render loop: draw the newest frame once, then hand its buffer back to the worker.
const kpiEl = $('#kpis'); let fpsN = 0, fpsT = performance.now(), kpiT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (!state.ready) return;
  if (state.pending) { const buf = state.pending; state.pending = null; state.counts = Array.from(view.updateAgents(buf)); sim.postMessage({ type: 'recycle', buf: buf.buffer }, [buf.buffer]); state.drawn++; }
  if (state.lamps) view.updateLamps(state.lamps);
  state.calls = view.render(); fpsN++;
  if (now - fpsT > 1000) { state.fps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now; }
  if (now - kpiT > 500) { kpiT = now; const k = state.kpi, c = state.counts;
    kpiEl.innerHTML = `<span>t <b>${Math.floor(state.t / 60)}:${String(Math.floor(state.t % 60)).padStart(2, '0')}</b></span><span>vehicles <b>${k.veh ?? 0}</b></span><span>walkers <b>${c[4] ?? 0}</b></span><span>standing <b>${Math.round((k.stoppedShare || 0) * 100)}%</b></span><span>mean <b>${((k.meanSpeed || 0) * 3.6).toFixed(0)} km/h</b></span><span>sim <b>${state.simMs.toFixed(1)} ms</b></span><span>fps <b>${state.fps}</b></span><span>draws <b>${state.calls}</b></span>`; }
}
requestAnimationFrame(frame);
