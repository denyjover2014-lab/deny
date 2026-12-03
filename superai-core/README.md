# Iloilo SuperAI Core — starter architecture

A small, tested core to grow the Iloilo City 3D Mobility app on. The simulation runs in its own worker, the AI runs in a second worker, and the main thread only draws. `npm run build` turns it into **one offline HTML file** (`dist/index.html`, about 570 kB) that opens from `file://` with no server.

```bash
npm install
```
```bash
npm test
```
```bash
npm run build
```
```bash
npm run dev
```

## The layers

| Layer | File(s) | What it does |
|---|---|---|
| **1. View** (main thread) | `src/engine/renderer.js`, `src/main.js` | Three.js with named imports, so the build drops unused parts. All roads are one merged mesh. Each agent kind is one `InstancedMesh`, and so are all the signal heads. Every frame it copies the newest worker frame into instance matrices and hands the buffer back. Arcs show what each AI action did, then fade out. |
| **Tier 0: simulation** (sim worker) | `src/sim/engine.js`, `spatialHash.js`, `idm.js`, `flowField.js`, `roads.js`, `sim.worker.js` | ECS with one array per field (`Float32Array`/`Uint8Array`). Fixed 0.1 s step and a seeded PRNG, so runs repeat exactly. **IDM** car-following, **MOBIL** lane changes, per-lane buckets sorted by position, and a **counting-sort spatial hash** (O(N) rebuild every step). Signals have phases, amber and all-red. Walkers follow a **Dijkstra flow field** to the shelters. Frames reach the main thread as transferred `Float32Array`s (zero-copy), which then go back to the worker for reuse. |
| **2. Causal Mesh** | `src/ai/causalMesh.js` | One graph linking rain, tide, drains, flood depth, road capacity, quake intensity, bridge capacity, EMS load, shelter power and relief mode. Changing one input recomputes everything downstream in topological order. A cycle throws an error. Each value carries the **provenance** of its weakest input, and `explain(id)` returns the causal chain. |
| **Tier 1: swarm** (brain worker) | `src/ai/swarm.js`, `trafficDoctor.js`, `whatIf.js` | A blackboard and a **Contract-Net** auction: a road convoy, a PAF helicopter and a PN boat bid, or decline because of bridge, wind, rain or tide. The **Traffic Doctor** finds the worst queue and tests fixes (more green, contraflow, steering traffic away) in **What-If rollouts**. These are seeded, headless copies of the world, so the fix is the only thing that differs from the baseline. A fix is applied to the live map only if it cuts delay by at least 10%. |
| **Tier 2: Commander** (brain worker) | `src/ai/commander.js`, `tools.js` | Turns a request into tool calls and a briefing. It works offline by default with a fixed grammar. An optional local LLM (Ollama) can reword the briefing, but a guardrail rejects any answer that contains a number no tool returned. Every line shows its provenance: Live, Historical, Estimated, Illustrative or Simulation. |
| **UI** | `src/ui/commandBar.js`, `panelManager.js`, `styles.css` | A **command bar** (`/` or `Ctrl/Cmd+K`) replaces the toolbar. There are 4 **modes**: Mobility, Environment & Energy, Crisis & Relief, Studio & Ops. **One docked inspector** shows the current briefing or view. A KPI strip runs along the top and a provenance ribbon along the bottom. Layers are placed with a grid and stack on one z-index scale (`--z-map … --z-command`), not on per-component numbers. |

## Commands

| Command | What happens |
|---|---|
| `M7.2 earthquake + high tide` | Sets the quake and tide in the mesh. Reports bridge capacity, EMS calls and the relief auction winner. Draws an arc for the relief route. |
| `rain 40 mm high tide` | Reports flood depth and road capacity per zone, and how much rain the drains take versus how much stands in the streets. Road capacity drops in the sim. |
| `fix bottleneck` | Runs the Traffic Doctor. Lists each fix it tested with the measured change in delay. Applies the best one only if it clears the 10% bar. |
| `relief` | Shows all three bids, or the reason each asset declined. |
| `evacuate` | Sends one wave of 600 walkers along the flow field to the shelters, then reports where people crowd. |
| `status Aquino` | Shows vehicles, how many are standing, and mean km/h on a named street. |
| `why relief mode` | Walks the causal chain back to its inputs, with provenance. |
| `go to bridge` | Moves the camera to the named place. |
| `mesh` | Shows the Causal Mesh. |
| `speed 4`, `pause` | Sim speed (local commands). |
| `reset` | Puts every scenario input back to normal. |
| `llm on qwen2.5:3b`, `llm off` | Turns the optional local LLM on or off. |

## Dropping in your Iloilo data

`src/data/iloiloDemo.js` holds a small **illustrative** network: the Aquino Ave / Diversion Road corridor, the bridge, and cross streets. The positions are copied from the app's local coordinates, and the shelters, landing zones, wharf and flood zones are placeholders. To use your own layers:

```js
import { fromGeoJSON } from './data/iloiloDemo.js';
const world = fromGeoJSON(featureCollection, ([lon, lat]) => [x, z]);   // your projection to metres
```

- **LineString** roads use these properties: `name`, `lanes`, `lanes_backward`, `maxspeed` (km/h) and `oneway`. Each pair of consecutive points becomes a street segment. Points closer than 0.5 m share a node, which is how streets join.
- **Point** features use `kind`: `shelter` (`capacity`), `lz` (`size`, m) or `wharf` (`depth_mllw`, m).
- Signals: `world.net.addSignal(nodeId, { green: [ns, ew], amber, allRed, offset })`.
- Live feeds such as PAGASA rain, the tide table, PHIVOLCS quakes and grid status go in with `mesh.set({ rain_mmph: { value, provenance: 'Live', source: '…' } })`. The input then shows as *Live*. Model outputs show *Estimated* at best, because a formula on top of a live reading is still an estimate, and they drop to the weakest input's level when an input is weaker than that.

## Verified (in this repository)

- `npm test`: 24 tests. They cover the spatial hash against brute force, IDM/MOBIL/Greenshields, deterministic runs, no overlaps, no red-light running, closed links never entered, flow-field routing around a wall, Causal Mesh propagation, provenance and cycle rejection, the Contract-Net, What-If determinism, the Commander grammar and LLM guardrail, the GeoJSON adapter, and regressions found in the browser run.
- `npm run bench`, one CPU core in Node: 260 vehicles ≈ 2.7 ms per simulated second; 260 vehicles + 600 walkers ≈ 11 ms; 400 vehicles + 2,000 walkers ≈ 68 ms, about 15× real time.
- Headless Chromium on the built file from `file://`, with software WebGL: frames arrive, 13–14 draw calls, no console errors, and every command above produces a briefing. The phone layout stacks the inspector under the map.

## Not done yet (honest list)

- The demo network is a corridor, not the whole city. Load the full road graph through `fromGeoJSON`.
- Buildings, terrain, water, EVs, energy and the other layers from the main app are not ported. They belong in the renderer as merged or instanced meshes, and as Causal Mesh inputs.
- The quake-intensity, drain and flood formulas are simple placeholders, clearly labelled in the mesh notes. Replace them with PHIVOLCS / MMDA / city engineering relations.
- Vehicles do not path-find. They choose turns at junctions weighted by lanes, capacity and the AI's avoid-weights. Evacuating vehicles and buses still need routing.
- The LLM tier has only been tested through its guardrail, with stubbed answers. No model ships in the file.
