# Iloilo SuperAI Core

The core to grow the Iloilo City 3D Mobility app on. It covers the **whole city**: every street from the app's OpenStreetMap layer, all its buildings, the rivers and the flood hazard map. It also uses the app's calibrated flood, earthquake and energy relations.

The work is split across three threads:
* The simulation runs in its own worker.
* The AI runs in a second worker.
* The main thread only draws.

`npm run build` turns it into **one offline HTML file** (`dist/index.html`, about 3.7 MB, or 1.2 MB gzipped) that opens from `file://` with no server.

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

## The city data

`tools/extract-city.py` reads the main app file and writes `src/data/city/iloilo.json` (3.1 MB). It takes these layers from the app's own data:

* **Roads:** 8,944 OpenStreetMap ways, filtered to drivable streets, with width, kind, lanes and name. They come from the app's embedded bundle, projected with the app's own transform into local metres.
* **Buildings:** 37,391 footprints with heights, including courtyards. Also water bodies, parks and fields, the traced rivers and their widths, the land outline, and the district outlines and centres.
* **Flood hazard map:** the app's flood map, sampled on a 20 m grid and stored run-length encoded. Classes run from 1 (very high) to 4 (low).
* **Water infrastructure:** the DPWH pumping stations (status and reach) and the trunk drains.
* **EV:** the public EV charging sites (DC and AC ports).
* **Traffic gates:** the six entry gates and their shares of incoming traffic.
* **Earthquakes:** the earthquake scenarios (the 1948 repeat, West Panay Fault, the PHIVOLCS blind thrust) and the river crossings.

To re-extract after the app's data changes:

```bash
npm run extract-city
```

`src/data/cityWorld.js` turns this into the simulation world:

* **Street network:** vertices closer than 1.2 m are snapped together. A street is split only at real junctions. Curves are kept as polylines. Only the largest connected part is kept.
  * The result is one connected network: **11,369 nodes and 26,966 directed links**.
* **Signals (estimated):** junctions where two named main roads meet, or a main road meets two side streets, get a signal. There is at most one per 40 m cluster.
  * Approaches shorter than 15 m are not controlled.
  * The city has not published its signal list or timings, so these are **estimated** and marked that way.
* **Entry gates:** placed on the inbound main road nearest each app gate.
* **Bridges:** the links within 22 m of each crossing the app lists.
* **Open spaces for evacuation:** OSM parks and fields of 2,000 m² or more. Overlapping polygons count once.
  * The city's official evacuation centre list is not in the app, so these are **estimated**.
* **Helicopter landing zones:** fields of 3,600 m² or more.
* **Trips:**
  * 40% of trips enter at the gates, split by the app's gate shares. The rest start on the city's own multi-lane streets.
  * Trips end at the gates, the district centres and named places.

## Vehicles plan full routes

`src/sim/router.js` keeps one **shortest-time tree per destination** (reverse Dijkstra over directed links), so one-way streets and closures are respected.

* **Choosing a turn:** at each junction a vehicle takes the exit with the least remaining time to *its own* destination. That is the full route, read one step at a time.
* **Live travel times:** every half-second one tree is re-run with the speeds the simulation measured, so traffic reroutes around queues.
* **Closures:** a closed link (flood, quake, the AI's "steer away") costs infinity, and the vehicles reroute.
* **Speed:** 25 trees take about 250 ms; one tree takes about 10 ms.

Junction behaviour:

* **Junctions without lights:** first come, first served, with a waiting line.
  * The main road keeps going past a side-street waiter for at most 8 s at a time.
  * No vehicle enters a box it cannot leave.

## Models from the main app (Causal Mesh, `src/ai/cityMesh.js`)

These are the relations the main app is calibrated with, not new ones. Where this prototype adds an assumption, the mesh note says so.

| Domain | Relation | Source |
|---|---|---|
| Flood level | Drains take 12 mm/h. Above that the level rises (R − 12)/54 per hour. It recedes over about 2.4 h. Level 1.0 = the flood of 26 September 2025. | App water model |
| Depth on the ground | depth = CD[class] · HW[class] · level, from each class's onset level. | App regression of that day's barangay depths |
| Pumps and drains | A running pumping station takes up to 0.40 m off within its reach. A trunk drain takes up to 0.25 m within 260 m, scaled by how many gravity outfalls are open. | App constants. The outfalls rule (high tide, 1.4 m and above, shuts most) is an **assumption**. |
| Road capacity | MMDA flood gauge: under 4 in, full; under 8 in, 80%; under 13 in, 60%; under 26 in, closed to light vehicles; 26 in and over, closed. | MMDA gauge, as used by the app |
| Earthquake intensity | PEIS = −0.95 + 2.29 M − 2.0 ln R + site. The site term is higher on softer, flood-prone ground. | App attenuation, calibrated so a repeat of 1948 gives IX in the city and the PHIVOLCS M6.3 thrust gives VIII |
| Building damage | The app's fragility curves (complete, extensive, moderate) applied to every footprint, scaled to the app's 60,000-building stock. | App |
| Bridges | Closed at PEIS IX and over. One lane each way pending inspection at VIII. Slower at VII. | **Assumption** of this prototype |
| EMS demand | One call per 40 collapses, per 200 heavily damaged buildings, and per 2 km of closed road. | **Assumption** |
| Energy | Pumping stations and EV chargers need the grid; no generators are in the data. EV load uses 50 kW per DC port and 7.4 kW per AC port. | App sites; the ratings are **assumptions** |

These numbers are calibrated against the app's own results:

* A repeat of 1948 gives **intensity IX** at City Hall and about **7,900 collapsed buildings**, against the app's ~8,500.
* The PHIVOLCS thrust gives **VIII**.
* Rain of 40 mm/h for 2 h gives flood level **1.04**.

These are the app's relations. They are **not** an official PHIVOLCS ground-motion model or a city engineering drainage model. Those would need data the city has not published. When they exist, they replace one `M.model(...)` line each.

## The layers

| Layer | File(s) | What it does |
|---|---|---|
| **1. View** (main thread) | `src/engine/renderer.js`, `cityGeometry.js`, `main.js` | The city's geometry is built **in the simulation worker** and transferred as `Float32Array`s, one merged mesh per layer and one draw call each: land, water, rivers, parks, roads, and buildings (flat-shaded). Road ribbons carry per-vertex colour, so a flooded or closed street is recoloured in place. The flood is drawn as the app's hazard grid, as a water texture at the current level. Agents, signal heads, pumps, chargers and gates are `InstancedMesh`es. |
| **Tier 0: simulation** (sim worker) | `src/sim/*` | ECS with one typed array per field. Fixed 0.1 s step and a seeded PRNG. **IDM** car-following and **MOBIL** lane changes. A **spatial hash** (hashed buckets at city scale). Signals have amber and all-red. Walkers follow a 5 m **flow field** that goes around building footprints and water. The engine state can be exported and restored exactly, PRNG included. |
| **2. Causal Mesh** (brain worker) | `causalMesh.js`, `cityMesh.js` | One graph from rain, tide, quake, wind and the power grid, down to the flood level, closed streets, intensity, damage, bridges, EMS calls, pumps, EV chargers, shelter power and relief mode. Every value carries its provenance, and `explain(id)` returns the chain behind it. |
| **Tier 1: swarm** (brain worker) | `swarm.js`, `trafficDoctor.js`, `whatIf.js` | A blackboard and a Contract-Net auction (road convoy, PAF helicopter, PN boat). The **Traffic Doctor** finds the worst queue and tests fixes in What-If rollouts **from the live street**: every candidate starts from the same saved state, runs 60 s and is undone. The fixes are more green, a traffic enforcer, contraflow, and steering routes away. A fix is applied only if it cuts nearby delay by at least 10%. `undo` reverses it. |
| **Tier 2: Commander** (brain worker) | `commander.js`, `tools.js` | A fixed grammar turns a request into tool calls and a briefing. An optional local LLM can reword the briefing. A guardrail rejects any answer that contains a number that is not in the tool results or the rule-based briefing. |
| **UI** | `src/ui/*` | Command bar (`/` or `Ctrl/Cmd+K`), four modes, one docked inspector, a KPI strip, and a provenance ribbon. |

## Commands

| Command | What happens |
|---|---|
| `1948 earthquake`, `M6.3 thrust earthquake`, `west panay fault quake`, `M7 earthquake + high tide` | Sets the scenario's magnitude, depth and epicentre. Reports intensity at City Hall, building damage, each bridge's state, EMS calls and the relief auction. Bridges close in the live traffic. |
| `rain 40 mm for 2 h`, `rain 60 mm high tide`, `tide 1.9` | Reports flood level, km of streets closed / closed to light vehicles / slower, the deepest street and pumps. Streets close in the live traffic and turn colour on the map. |
| `grid down`, `power back` | Pumping stations and EV chargers stop or restart. Shelter power. |
| `EV status` | Charging sites, points working and load. |
| `fix bottleneck`, `undo` | The Traffic Doctor on the live city, and reversing its fixes. |
| `relief` | City Hall to Mandurriao, across the Iloilo River: all three bids, or why each declined. |
| `evacuate` | 600 walkers from the streets around the view walk to the nearest open spaces, around buildings. |
| `status Diversion`, `status Ledesma` | Vehicles, standing and mean km/h on a street. "Diversion" means Benigno S. Aquino Jr. Avenue. |
| `go to Jaro`, `go to Iloilo Bridge`, `go to SM City` | Moves the camera. It knows districts, named places, gates, bridges, chargers, pumps and street names. |
| `why flood level`, `why relief mode`, `mesh` | The causal chain, or the whole mesh. |
| `speed 4`, `pause`, `reset`, `llm on qwen2.5:3b [url]`, `llm off` | Local commands. |

## The LLM tier with a real model

The test suite runs the Commander against a local HTTP server that speaks Ollama's `/api/chat`. The request format, the parsing, the guardrail and the outage handling are real; only the model is stood in. No model could be downloaded where this was built. To try a real model on your machine:

```bash
ollama pull qwen2.5:3b
```
```bash
npm run llm-check -- qwen2.5:3b
```

The script asks six questions and prints each answer, and whether it passed the guardrail. In the app, type `llm on qwen2.5:3b`. If the page is opened from `file://`, Ollama must allow that origin. Set `OLLAMA_ORIGINS=*` before `ollama serve`.

## Verified (in this repository)

* **Tests:** `npm test` runs 37 tests. The 12 city tests check:
  * the network is connected, with estimated signals;
  * routes go around a closed bridge and come back when it reopens;
  * 1,500 vehicles keep moving for five minutes with routed trips;
  * a saved live state restores exactly;
  * flow fields go around footprints;
  * the flood, gauge and intensity calibrations;
  * rain closes streets and a grid outage stops the pumps;
  * the Commander's city briefings;
  * the LLM over HTTP: a grounded answer is accepted, an invented number is rejected, and a 503 falls back to rules.
* **Node, whole city:**
  * 2,000 vehicles for 12 simulated minutes: about 2.9 ms per 0.1 s step, mean speed about 33 km/h, 7–11% standing, more than 1,000 trips finished, no gridlock.
  * The Traffic Doctor on the live state takes about 5 s in the brain worker.
* **Headless Chromium:** the built file, opened from `file://` with software WebGL (SwiftShader):
  * The city is built in about 1.5 s in the sim worker and 1.4 s in the brain worker. The simulation keeps real time.
  * About 15 draw calls. Every command above produces a briefing, with no console errors.
  * It draws 12–15 fps here, on a CPU renderer drawing 1.26 million building vertices. A real GPU is much faster, but that was not measured here.

## Not done yet

* Signal locations and timings are estimated. Replace them with the city's list when available (`net.addSignal`).
* Evacuation centres are OSM open spaces, not the CDRRMO list. Wharf depth is illustrative.
* Evacuating vehicles and buses do not have their own trips yet. Walkers do.
* The building damage shows as numbers, not on the buildings themselves.
* The flood overlay shows depth by hazard class. The pump and drain relief is applied to the streets but not drawn.
