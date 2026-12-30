/**
 * Faces of the evaluated solid, from its triangles: the flat region around a clicked triangle and
 * its outline (for push/pull and for drawing on a face), feature edges (the lines drawn on screen,
 * on paper, and snapped to), and silhouettes for drawings.
 */
import { v3 } from './model.js';

const triNormal = (pos, tri, t) => {
  const a = tri[t * 3] * 3, b = tri[t * 3 + 1] * 3, c = tri[t * 3 + 2] * 3;
  const ab = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
  const ac = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
  const n = v3.cross(ab, ac);
  const l = v3.len(n);
  return l > 1e-12 ? [n[0] / l, n[1] / l, n[2] / l] : [0, 0, 0];
};
const P = (pos, i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];

/** Edge → triangles map (vertices are shared in manifold output). */
export function adjacency(tri) {
  const edges = new Map();
  const n = tri.length / 3;
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 3; k++) {
      const a = tri[t * 3 + k], b = tri[t * 3 + ((k + 1) % 3)];
      const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      const list = edges.get(key);
      if (list) list.push(t); else edges.set(key, [t]);
    }
  }
  return edges;
}

/** A plane basis for normal n: u horizontal (or X for floors and ceilings), v = n × u. */
export function planeBasis(n) {
  let u;
  if (Math.abs(n[2]) > 0.999) u = [1, 0, 0];
  else u = v3.norm(v3.cross([0, 0, 1], n));
  if (n[2] < -0.999) u = [1, 0, 0];
  const v = v3.cross(n, u);
  return { u, v };
}

/**
 * The flat face around triangle t0: triangles reached across edges that lie in the same plane.
 * Returns { tris, normal, origin, u, v, loops: [[[x, y] …] …] (outer first, counter-clockwise),
 * area } or null for a degenerate triangle. 2D points are in the (u, v) basis around `origin`.
 */
export function faceRegion(solid, t0, adj = null) {
  const { pos, tri } = solid;
  const n = triNormal(pos, tri, t0);
  if (!v3.len(n)) return null;
  const origin = P(pos, tri[t0 * 3]);
  const d0 = v3.dot(n, origin);
  const scale = Math.max(1, ...origin.map(Math.abs));
  const tol = 1e-5 * scale + 1e-4;
  adj ||= adjacency(tri);
  const inRegion = new Set([t0]);
  const stack = [t0];
  while (stack.length) {
    const t = stack.pop();
    for (let k = 0; k < 3; k++) {
      const a = tri[t * 3 + k], b = tri[t * 3 + ((k + 1) % 3)];
      const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      for (const o of adj.get(key) || []) {
        if (inRegion.has(o)) continue;
        const m = triNormal(pos, tri, o);
        if (v3.dot(m, n) < 0.99999) continue;
        if (Math.abs(v3.dot(n, P(pos, tri[o * 3])) - d0) > tol) continue;
        inRegion.add(o);
        stack.push(o);
      }
    }
  }
  // Boundary: directed edges of the region whose reverse is not in the region.
  const directed = new Map();
  for (const t of inRegion) for (let k = 0; k < 3; k++) directed.set(`${tri[t * 3 + k]},${tri[t * 3 + ((k + 1) % 3)]}`, [tri[t * 3 + k], tri[t * 3 + ((k + 1) % 3)]]);
  const next = new Map();
  for (const [key, [a, b]] of directed) if (!directed.has(`${b},${a}`)) next.set(a, b);
  const { u, v } = planeBasis(n);
  const to2 = (i) => { const p = v3.sub(P(pos, i), origin); return [v3.dot(p, u), v3.dot(p, v)]; };
  const loops = [];
  const seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let cur = start, guard = 0;
    while (!seen.has(cur) && guard++ < 1e6) { seen.add(cur); loop.push(to2(cur)); cur = next.get(cur); if (cur === undefined) break; }
    const simple = simplify(loop);
    if (simple.length >= 3) loops.push(simple);
  }
  const areaOf = (l) => { let s = 0; for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; s += p[0] * q[1] - q[0] * p[1]; } return s / 2; };
  loops.sort((a, b) => Math.abs(areaOf(b)) - Math.abs(areaOf(a)));
  const area = loops.reduce((s, l) => s + areaOf(l), 0);
  return { tris: inRegion, normal: n, origin, u, v, loops, area: Math.abs(area) };
}

/** Drop points that lie on the straight line between their neighbours. */
export function simplify(loop) {
  let pts = loop;
  for (let pass = 0; pass < 2; pass++) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      if (Math.abs(cross) / l > 1e-4 * Math.max(1, l)) out.push(b);
    }
    pts = out;
  }
  return pts;
}

/**
 * Feature edges: where the surface bends by more than `angle` degrees (and open edges). Returns a
 * Float32Array of segment end points [x0 y0 z0 x1 y1 z1 …].
 */
export function featureEdges(solid, angle = 20, adj = null) {
  const { pos, tri } = solid;
  adj ||= adjacency(tri);
  const cos = Math.cos((angle * Math.PI) / 180);
  const out = [];
  const normals = new Map();
  const nrm = (t) => { let n = normals.get(t); if (!n) { n = triNormal(pos, tri, t); normals.set(t, n); } return n; };
  for (const [key, ts] of adj) {
    if (ts.length === 2 && v3.dot(nrm(ts[0]), nrm(ts[1])) > cos) continue;
    const a = Math.floor(key / 4294967296), b = key % 4294967296;
    out.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
  }
  return new Float32Array(out);
}

/** Silhouette edges seen along direction d (from the eye into the scene): front meets back face. */
export function silhouetteEdges(solid, d, adj = null) {
  const { pos, tri } = solid;
  adj ||= adjacency(tri);
  const out = [];
  for (const [key, ts] of adj) {
    if (ts.length !== 2) continue;
    const s0 = v3.dot(triNormal(pos, tri, ts[0]), d), s1 = v3.dot(triNormal(pos, tri, ts[1]), d);
    if ((s0 < 0) === (s1 < 0)) continue;
    const a = Math.floor(key / 4294967296), b = key % 4294967296;
    out.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
  }
  return new Float32Array(out);
}
