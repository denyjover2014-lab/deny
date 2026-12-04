// Main thread: draw and listen. Tier 0 (simulation) and Tiers 1–2 (mesh, doctor, commander) live in two
// Web Workers; this file only routes messages between them and the view.
import './ui/styles.css';
import SimWorker from './sim/sim.worker.js?worker&inline';
import BrainWorker from './ai/brain.worker.js?worker&inline';
import { CityRenderer } from './engine/renderer.js';
import { CommandBar } from './ui/commandBar.js';
import { PanelManager } from './ui/panelManager.js';
import { ROSTER } from './ai/roster.js';
import { esc } from './ui/commandBar.js';
import city from './data/city/iloilo.json';   // extracted from the main app by tools/extract-city.py

const $ = s => document.querySelector(s);
const view = new CityRenderer($('#gl'));
const sim = new SimWorker(), brain = new BrainWorker(); window.__workers = { sim, brain };   // for the headless checks
const MEM_KEY = 'iloilo-superai-memory-v1', AUTO = new Set(['traffic.hotspot', 'fix.applied', 'fix.none', 'fix.outcome', 'learned', 'crowd.dense', 'advisory.issued']);
const state = { events: [], frames: 0, drawn: 0, fps: 0, simMs: 0, t: 0, kpi: {}, counts: [], calls: 0, pending: null, briefings: 0, lastBriefing: null, applied: [], errors: [] };
window.__app = state; window.__view = view;   // read by the headless checks

const panels = new PanelManager({ app: $('#app'), dock: $('#dock'), modes: $('#modes'), ribbon: $('#ribbon') });
const toast = msg => { const d = document.createElement('div'); d.textContent = msg; $('#toast').append(d); setTimeout(() => d.remove(), 4000); };
let askId = 0;
const cmdbar = new CommandBar($('#cmd'), { suggestions: () => panels.suggestions(), onRun: run });
$('#ask').addEventListener('click', () => cmdbar.open());
$('#alert').addEventListener('click', () => run('bulletin'));

// ---- the Agents page: the alert and bulletin, risk by district, and every agent with what it did last
const ago = ms => (ms < 60000 ? Math.round(ms / 1000) + ' s' : Math.round(ms / 60000) + ' min') + ' ago';
panels.agentsView = () => {
  const a = state.advisory, now = Date.now();
  const alert = a ? `<div class="bulletin" data-level="${a.level}"><b>${esc(a.name)}</b>${a.why ? `<p><b>${esc(a.why[0].toUpperCase() + a.why.slice(1))}.</b></p>` : ''}${a.lines.slice(1, -1).map(t => `<p>${esc(t)}</p>`).join('')}<small>${esc(a.lines[a.lines.length - 1])}</small></div>`
    : '<div class="bulletin" data-level="0"><b>Normal</b><p>No hazard in effect. Try "plan typhoon".</p></div>';
  const risk = state.risk ? `<h3>Risk by district</h3><div class="risk">${state.risk.map(r => `<div class="bar" title="${esc(r.why.join(', ') || 'low')}"><span>${esc(r.district)}</span><i style="--w:${r.score}%;--c:${r.score >= 60 ? '#e03131' : r.score >= 35 ? '#f76707' : r.score >= 15 ? '#fab005' : '#2f9e44'}"></i><b>${r.score}</b></div>`).join('')}</div>` : '';
  const cards = ROSTER.map(g => { const mine = state.events.filter(e => e.by === g.id && e.text), last = mine[mine.length - 1], live = last && now - last.at < 20000;
    return `<div class="agent" data-g="${g.group}"><div class="hd"><span class="dot${live ? ' live' : ''}"></span><b>${esc(g.name)}</b><small>${mine.length || ''}</small></div><p>${esc(g.role)}</p>${last ? `<q>${esc(last.text)}</q><small>${ago(now - last.at)}</small>` : ''}</div>`; }).join('');
  return `${alert}${risk}<h3>The team <small>${ROSTER.length} agents · sense · think · act</small></h3><div class="agents">${cards}</div>`;
};
setInterval(() => panels.refreshAgents(), 2000);
$('#dock-t').addEventListener('click', () => { panels.toggle(); requestAnimationFrame(() => view.resize()); });
$('#dock').addEventListener('click', e => { const b = e.target.closest('[data-run]'); if (b) run(b.dataset.run); });

// Local commands are handled here; everything else is a question for the Commander.
function run(text) {
  const s = text.trim().toLowerCase(); let m;
  if ((m = s.match(/^speed\s+(\d+(?:\.\d+)?)$/))) { sim.postMessage({ type: 'speed', k: +m[1] }); toast(`Simulation ×${m[1]}`); return; }
  if (s === 'pause') { sim.postMessage({ type: 'speed', k: 0 }); toast('Paused'); return; }
  if (s === 'mesh') { brain.postMessage({ type: 'meshView', show: true }); state.showMesh = true; return; }
  if ((m = s.match(/^mode\s+(\w+)/))) { panels.setMode(Object.keys({ mobility: 1, environment: 1, crisis: 1, studio: 1 }).find(k => k.startsWith(m[1])) || 'mobility'); return; }
  if ((m = s.match(/^llm\s+(on|off)\s*(\S*)\s*(\S*)/))) { brain.postMessage({ type: 'llm', on: m[1] === 'on', model: m[2] || 'qwen2.5:3b', url: m[3] || 'http://localhost:11434/api/chat' }); return; }
  if (s === 'forget' || s === 'forget what you learned') { brain.postMessage({ type: 'forget' }); toast('Learned memory cleared'); return; }
  if (s === 'undo') { sim.postMessage({ type: 'undo' }); brain.postMessage({ type: 'undo' }); toast('Live fixes undone'); return; }
  if (!state.brainReady) { toast('Still building the city…'); return; }
  panels.show('Thinking…', `<p class="hint">${text.replace(/</g, '&lt;')}</p>`);
  state.asking = true; brain.postMessage({ type: 'ask', id: ++askId, text, at: view.target() });
}

sim.onmessage = e => {
  const m = e.data;
  if (m.type === 'frame') {
    if (state.pending) sim.postMessage({ type: 'recycle', buf: state.pending.buffer }, [state.pending.buffer]);   // newer frame wins; give the old buffer back
    state.pending = m.buf; state.frames++; state.t = m.t; state.kpi = m.kpi; state.simMs = m.simMs; state.lamps = m.lamps;
  } else if (m.type === 'ready') {
    view.setWorld(m, m.N); state.ready = true; state.N = m.N; state.city = { nodes: m.nodes, links: m.nLinks, signals: m.signals, buildMs: m.buildMs };
    toast(`Iloilo City: ${m.nLinks.toLocaleString()} street links, ${m.signals} signal heads, built in ${(m.buildMs / 1000).toFixed(1)} s`);
  } else if (m.type === 'stats') {
    brain.postMessage({ type: 'stats', stats: m.stats, crowd: m.crowd, t: m.t });
  } else if (m.type === 'state') {   // the live street for What-If rollouts: pass the buffers straight on
    brain.postMessage(m, Object.values(m.state).filter(v => ArrayBuffer.isView(v)).map(v => v.buffer)); state.states = (state.states || 0) + 1;
  } else if (m.type === 'evacStarted') {
    state.evac = m; toast(m.ok ? `Evacuation: walkers from ${m.spawns} street points` : 'Evacuation: ' + m.why);
    brain.postMessage({ type: 'simEvent', kind: m.ok ? 'evac.started' : 'evac.failed', by: 'simulation', text: m.ok ? `Walkers set off from ${m.spawns} street points toward ${m.shelters.length} open spaces` : m.why, data: { spawns: m.spawns } });
  } else if (m.type === 'undone') {
    state.applied = state.applied.filter(id => id !== m.id);
  } else if (m.type === 'applied') {
    state.applied.push(m.id); toast('Applied: ' + m.label); view.addArc([m.x - 150, m.z - 150], [m.x, m.z], 0x22d3ee);
  }
};
brain.onmessage = e => {
  const m = e.data;
  if (m.type === 'capacity') { sim.postMessage({ type: 'capacity', changes: m.changes }); view.updateCapacity(m.changes); state.closed = m.changes.filter(c => c.to === 0).length; }
  else if (m.type === 'brainReady') { state.brainReady = true; state.brainMs = m.ms; }
  else if (m.type === 'event') { const ev = m.e; ev.at = Date.now(); state.events.push(ev); if (state.events.length > 300) state.events.shift();
    if (ev.type === 'advisory.issued') { state.advisory = ev.data; const b = $('#alert'); b.dataset.level = ev.data.level; b.textContent = ev.data.name; b.title = ev.text + ' (simulated): click for the bulletin'; }
    else if (ev.type === 'risk.updated') state.risk = ev.data.risk;
    else if (ev.type === 'responders.reach') for (const a of ev.data.arcs) view.addArc(a.from, a.to, a.color);
    if (ev.text) panels.refreshAgents();
    // what the agents do on their own (not in answer to a request) shows as a toast
    if (!state.asking && AUTO.has(ev.type)) toast((ev.by[0].toUpperCase() + ev.by.slice(1)) + ': ' + ev.text); }
  else if (m.type === 'memory') { try { localStorage.setItem(MEM_KEY, JSON.stringify(m.memory)); state.memorySaved = (state.memorySaved || 0) + 1; } catch (e) { /* private mode: learning lasts this session only */ } }
  else if (m.type === 'intervention') sim.postMessage({ type: 'intervention', id: m.id });
  else if (m.type === 'evac') sim.postMessage({ type: 'evac', x: m.x, z: m.z, walkers: m.walkers });
  else if (m.type === 'goto') view.goto(m.x, m.z);
  else if (m.type === 'mesh') { view.updateFlood(m.nodes); if (state.showMesh) { state.showMesh = false; panels.meshView(m.nodes); } }
  else if (m.type === 'llm') toast(m.on ? `Local LLM on (${m.model}); answers are checked against tool results` : 'Rules-only Commander');
  else if (m.type === 'briefing') { state.asking = false;
    state.briefings++; state.lastBriefing = m.briefing; panels.briefing(m.briefing, m.ms);
    for (const a of m.briefing.arcs || []) view.addArc(a.from, a.to, a.color);
  }
};
for (const w of [sim, brain]) w.onerror = e => { state.errors.push(String(e.message || e)); toast('Worker error: ' + (e.message || e)); };
sim.postMessage({ type: 'init', city, seed: 7, vehicles: 2000, capacity: 3000 });
let memory = null; try { memory = JSON.parse(localStorage.getItem(MEM_KEY) || 'null'); } catch (e) { memory = null; }
brain.postMessage({ type: 'init', city, capacity: 3000, memory });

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
    kpiEl.innerHTML = `<span>t <b>${Math.floor(state.t / 60)}:${String(Math.floor(state.t % 60)).padStart(2, '0')}</b></span><span>vehicles <b>${k.veh ?? 0}</b></span><span>walkers <b>${c[4] ?? 0}</b></span><span>trips <b>${k.trips ?? 0}</b></span><span>standing <b>${Math.round((k.stoppedShare || 0) * 100)}%</b></span><span>mean <b>${((k.meanSpeed || 0) * 3.6).toFixed(0)} km/h</b></span><span>sim <b>${state.simMs.toFixed(1)} ms</b></span><span>fps <b>${state.fps}</b></span><span>draws <b>${state.calls}</b></span>`; }
}
requestAnimationFrame(frame);
