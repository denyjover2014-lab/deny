// Try the Commander's LLM tier against a real local model, from the command line:
//   ollama pull qwen2.5:3b && ollama serve
//   node tools/llm-check.mjs qwen2.5:3b [http://localhost:11434/api/chat]
// Builds the city, asks a few questions and prints, for each, whether the model's summary passed the
// guardrail (every number must come from a tool result or the rule-based briefing) and what it wrote.
import { readFileSync } from 'fs';
import { buildCity } from '../src/data/cityWorld.js';
import { cityMesh, prepareCity, applyCityMesh } from '../src/ai/cityMesh.js';
import { makeTools } from '../src/ai/tools.js';
import { Commander, ollamaLLM } from '../src/ai/commander.js';

const model = process.argv[2] || 'qwen2.5:3b', url = process.argv[3] || 'http://localhost:11434/api/chat';
const W = prepareCity(buildCity(JSON.parse(readFileSync(new URL('../src/data/city/iloilo.json', import.meta.url))))), M = cityMesh(W);
const tools = makeTools({ world: W, mesh: M, getStats: () => [], getState: () => null, capacity: 1000 });
const C = new Commander({ tools, mesh: M, world: W, actions: { setInputs: o => { M.set(o); applyCityMesh(M, W); } }, llm: ollamaLLM({ url, model }) });
let pass = 0; const Q = ['1948 earthquake', 'reset', 'rain 40 mm for 2 h', 'grid down', 'EV status', 'relief'];
for (const q of Q) {
  const t = Date.now(), b = await C.ask(q);
  if (b.by === 'LLM (grounded)') pass++;
  console.log(`\n## ${q}  (${Date.now() - t} ms)  ${b.by}\n${b.summary ? 'LLM: ' + b.summary : 'rules: ' + b.lines.map(l => l.text).join(' ')}`);
}
console.log(`\n${pass} of ${Q.length} answers from ${model} passed the guardrail.`);
