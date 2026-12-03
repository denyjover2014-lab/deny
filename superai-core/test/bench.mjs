// Headless throughput check for Tier 0: how many milliseconds one simulated second costs at a given load.
import { SimEngine } from '../src/sim/engine.js';
import { FlowField } from '../src/sim/flowField.js';
import { buildDemo } from '../src/data/iloiloDemo.js';
for (const [veh, ped] of [[260, 0], [260, 600], [400, 2000]]) {
  const w = buildDemo(), flow = new FlowField({ ...w.bounds, cell: 10 }).compute(w.shelters.map(s => [s[0], s[1]]));
  const e = new SimEngine(w.net, { seed: 7, vehicles: veh, walkers: 0, capacity: 4096, bounds: w.bounds, flow });
  e.walkerSpawns = w.walkerSpawns; e.run(60); e.targetWalkers = ped; e.fill();
  const t0 = performance.now(); e.run(60); const ms = (performance.now() - t0) / 60;
  console.log(`${veh} vehicles target, ${ped} walkers: ${ms.toFixed(2)} ms per simulated second (${(1000 / ms).toFixed(0)}× real time), active ${e.kpi.veh} veh / ${e.kpi.ped} ped`);
}
