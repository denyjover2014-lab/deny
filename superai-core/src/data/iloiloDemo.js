// Demo world: a simplified Diversion Road corridor across the Diversion Bridge, with its junctions,
// shelters, helicopter landing zones and a wharf. Coordinates are metres east (x) / south (z) of the
// same city origin the full Iloilo 3D app uses, so layers from it line up. Lane counts follow the app's
// traced streets; everything else (shelter capacities, LZ and wharf details) is ILLUSTRATIVE until
// replaced through the adapter below with official CDRRMO / PAF / PN / DPWH data.
import { RoadNetwork } from '../sim/roads.js';

export const PROVENANCE = { LIVE: 'Live', HIST: 'Historical', EST: 'Estimated', SIM: 'Simulation', ILLUS: 'Illustrative' };

export function buildDemo() {
  const net = new RoadNetwork();
  const N = (id, x, z) => net.addNode(id, x, z);
  // Diversion Road (Sen. B. Aquino Jr. Ave), north to south, and the bridge
  N('ave_n', -1600, -900); N('pison', -1575, -760); N('box_n', -1540, -624); N('bridge_n', -1529, -554);
  N('bridge_s', -1496, -433); N('box_s', -1475, -376); N('genluna', -1460, -330); N('ave_s', -1440, -200);
  // cross streets
  N('esr_e', -1430, -640); N('pison_w', -1700, -770); N('box_s_w', -1600, -360); N('box_s_e', -1380, -400);
  N('gl_w', -1580, -300); N('gl_e', -1320, -350);
  const ave = { name: 'Sen. B. Aquino Jr. Ave', vmax: 13.9 };
  net.addStreet('ave_n', 'pison', { ...ave, lanes: 3 });
  net.addStreet('pison', 'box_n', { ...ave, lanes: 3 });
  net.addStreet('box_n', 'bridge_n', { ...ave, lanes: 4 });
  const deck = net.addStreet('bridge_n', 'bridge_s', { name: 'Diversion Bridge', vmax: 13.9, lanes: 4 });
  net.addStreet('bridge_s', 'box_s', { ...ave, lanes: 3, lanesBack: 2 });
  net.addStreet('box_s', 'genluna', { ...ave, lanes: 3 });
  net.addStreet('genluna', 'ave_s', { ...ave, lanes: 3 });
  net.addStreet('box_n', 'esr_e', { name: 'East Service Road', lanes: 1, vmax: 8.3 });
  net.addStreet('pison', 'pison_w', { name: 'Donato Pison Ave', lanes: 2, vmax: 11.1 });
  net.addStreet('box_s', 'box_s_w', { name: 'Infante Ave', lanes: 1, vmax: 8.3 });
  net.addStreet('box_s', 'box_s_e', { name: 'Iloilo River approach', lanes: 1, vmax: 8.3 });
  net.addStreet('genluna', 'gl_w', { name: 'General Luna St', lanes: 2, vmax: 11.1 });
  net.addStreet('genluna', 'gl_e', { name: 'General Luna St', lanes: 2, vmax: 11.1 });
  // signals: phase 0 = the avenue, phase 1 = the cross streets
  for (const id of ['box_n', 'box_s', 'genluna', 'pison']) {
    const n = net.nodes.get(id), avenue = n.inn.filter(i => /Aquino|Diversion/.test(net.links[i].name));
    net.addSignal(id, { phase0: avenue, green: [30, 20], offset: id === 'genluna' ? 12 : 0 });
  }
  const bounds = { minX: -1900, minZ: -1100, maxX: -1100, maxZ: 0 };
  return {
    net, bounds, deck,
    shelters: [ // [x, z, name, capacity] — illustrative
      [-1690, -700, 'Mandurriao evacuation centre (illustrative)', 800], [-1350, -250, 'City Proper school shelter (illustrative)', 1200]],
    landingZones: [ // open fields a PAF helicopter can use — illustrative
      { id: 'lz1', x: -1650, z: -820, name: 'Sports field (illustrative)', size: 60 }, { id: 'lz2', x: -1380, z: -300, name: 'Plaza (illustrative)', size: 40 }],
    wharves: [ { id: 'w1', x: -1300, z: -470, name: 'River wharf (illustrative)', depthAtMLLW: 1.6 } ],
    walkerSpawns: [[-1520, -600], [-1480, -400], [-1600, -720]],
    floodZones: [ { id: 'fz_low', x: -1470, z: -360, r: 70, ground: 1.4, name: 'Low ground south of the bridge' },
      { id: 'fz_esr', x: -1480, z: -640, r: 60, ground: 1.8, name: 'East Service Road dip' } ],
  };
}

// Drop-in adapter for real data: a GeoJSON FeatureCollection with
//   LineString roads: properties { name, lanes, lanes_backward?, maxspeed (km/h), oneway, signal_at_end? }
//   Point features:   properties { kind: 'shelter' | 'lz' | 'wharf', name, capacity?, depth_mllw? }
// toLocal([lon, lat]) -> [x, z] converts to the app's metres (pass the app's own projection).
export function fromGeoJSON(fc, toLocal) {
  const net = new RoadNetwork(), key = p => Math.round(p[0] * 2) + ',' + Math.round(p[1] * 2);
  const node = p => { const k = key(p); if (!net.nodes.has(k)) net.addNode(k, p[0], p[1]); return k; };
  const out = { net, shelters: [], landingZones: [], wharves: [], walkerSpawns: [], floodZones: [] };
  for (const f of fc.features || []) {
    const g = f.geometry, pr = f.properties || {};
    if (g && g.type === 'LineString') {
      const P = g.coordinates.map(toLocal);
      for (let i = 0; i + 1 < P.length; i++) {
        if (Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]) < 0.5) continue;
        net.addStreet(node(P[i]), node(P[i + 1]), { name: pr.name || '', lanes: +pr.lanes || 1, lanesBack: +pr.lanes_backward || undefined, vmax: (+pr.maxspeed || 40) / 3.6, oneway: pr.oneway === 'yes' || pr.oneway === true });
      }
    } else if (g && g.type === 'Point') {
      const [x, z] = toLocal(g.coordinates);
      if (pr.kind === 'shelter') out.shelters.push([x, z, pr.name || 'Shelter', +pr.capacity || 0]);
      else if (pr.kind === 'lz') out.landingZones.push({ id: pr.id || 'lz' + out.landingZones.length, x, z, name: pr.name || 'LZ', size: +pr.size || 40 });
      else if (pr.kind === 'wharf') out.wharves.push({ id: pr.id || 'w' + out.wharves.length, x, z, name: pr.name || 'Wharf', depthAtMLLW: +pr.depth_mllw || 1 });
    }
  }
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const n of net.nodes.values()) { x0 = Math.min(x0, n.x); z0 = Math.min(z0, n.z); x1 = Math.max(x1, n.x); z1 = Math.max(z1, n.z); }
  out.bounds = { minX: x0 - 200, minZ: z0 - 200, maxX: x1 + 200, maxZ: z1 + 200 };
  return out;
}
