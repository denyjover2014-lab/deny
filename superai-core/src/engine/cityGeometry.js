// Geometry for the city layers, built in the simulation worker (so the page stays responsive) and handed
// to the renderer as transferable Float32Arrays: one merged buffer per layer, one draw call each.
//   buildings: extruded OSM footprints (walls + roof, courtyards as holes), flat-shaded, no normals needed
//   roads: a ribbon per street along its curve, with the index range of each link so floods can recolour it
//   land, water, parks: triangulated polygons; rivers: ribbons of the app's traced river widths
import { ShapeUtils } from 'three/src/extras/ShapeUtils.js';
import { Vector2 } from 'three/src/math/Vector2.js';

const ring = flat => { const r = []; for (let i = 0; i < flat.length; i += 2) r.push(new Vector2(flat[i], flat[i + 1])); return r; };
function pushPoly(out, rings, y) {   // rings[0] outer, the rest holes; flat [x, z, ...]
  const outer = ring(rings[0]), holes = rings.slice(1).map(ring).filter(h => h.length >= 3); if (outer.length < 3) return;
  let tris; try { tris = ShapeUtils.triangulateShape(outer, holes); } catch (e) { return; }
  const all = outer.concat(...holes);
  for (const t of tris) for (const k of t) out.push(all[k].x, y, all[k].y);
}

export function buildingGeometry(buildings) {
  const pos = [];
  for (const b of buildings) {
    const h = b[0], rings = b.slice(1); if (!rings[0] || rings[0].length < 6) continue;
    for (const r of rings) for (let i = 0; i < r.length; i += 2) {
      const j = (i + 2) % r.length, ax = r[i], az = r[i + 1], bx = r[j], bz = r[j + 1];
      pos.push(ax, 0, az, bx, 0, bz, bx, h, bz, ax, 0, az, bx, h, bz, ax, h, az);
    }
    pushPoly(pos, rings, h);
  }
  return new Float32Array(pos);
}

export function polygonGeometry(polys, y) { const pos = []; for (const p of polys) pushPoly(pos, p, y); return new Float32Array(pos); }

// ribbon along a polyline P=[[x,z],...] of half-width hw (or per-point widths w[i])
function ribbon(out, P, hw, y, w) {
  for (let i = 0; i + 1 < P.length; i++) {
    const [ax, az] = P[i], [bx, bz] = P[i + 1], l = Math.hypot(bx - ax, bz - az); if (l < 0.01) continue;
    const nx = -(bz - az) / l, nz = (bx - ax) / l, ha = w ? w[i] / 2 : hw, hb = w ? w[i + 1] / 2 : hw;
    out.push(ax + nx * ha, y, az + nz * ha, bx + nx * hb, y, bz + nz * hb, bx - nx * hb, y, bz - nz * hb, ax + nx * ha, y, az + nz * ha, bx - nx * hb, y, bz - nz * hb, ax - nx * ha, y, az - nz * ha);
  }
}

// roads: one ribbon per street (two-way links drawn once at full width); ranges[link] = [firstVertex, count]
export function roadGeometry(links) {
  const pos = [], ranges = new Int32Array(links.length * 2).fill(-1);
  for (const L of links) {
    if (L.twin >= 0 && L.twin < L.idx) { ranges[L.idx * 2] = ranges[L.twin * 2]; ranges[L.idx * 2 + 1] = ranges[L.twin * 2 + 1]; continue; }
    const P = L.px ? Array.from(L.px, (x, i) => [x, L.pz[i]]) : [[L.ax, L.az], [L.ax + L.ux * L.len, L.az + L.uz * L.len]];
    const lanesBack = L.twin >= 0 ? links[L.twin].lanes : 0, hw = Math.max(2.5, (L.lanes + lanesBack) * 3.3 / 2 + 0.5);
    const start = pos.length / 3;
    if (L.twin >= 0) { // centre line between the two directions; ribbon spans both
      const off = (L.lanes - lanesBack) * 3.3 / 2, Q = P.map((p, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [p[0] - (b[1] - a[1]) / l * off, p[1] + (b[0] - a[0]) / l * off]; });
      ribbon(pos, Q, hw, 0.05);
    } else ribbon(pos, P, hw, 0.05);
    ranges[L.idx * 2] = start; ranges[L.idx * 2 + 1] = pos.length / 3 - start;
  }
  return { pos: new Float32Array(pos), ranges };
}

export function riverGeometry(rivers) { const pos = []; for (const r of rivers) ribbon(pos, r.p.map(q => [q[0], q[1]]), 0, 0.02, r.p.map(q => q[2] || 20)); return new Float32Array(pos); }

export function cityLayers(city, links) {
  const roads = roadGeometry(links);
  return {
    buildings: buildingGeometry(city.buildings),
    land: polygonGeometry(city.land.map(r => [r.flat()]), -0.3),
    water: polygonGeometry(city.water, -0.1),
    rivers: riverGeometry(city.rivers),
    green: polygonGeometry(city.green, -0.05),
    roads: roads.pos, roadRanges: roads.ranges,
  };
}
