/**
 * Architecture geometry as plain numbers (no WASM): wall outlines from a centre line, where an
 * opening sits in a wall, and the shapes of roofs. geom.js turns these into solids.
 */
import { polyArea } from './model.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (a) => Math.hypot(a[0], a[1]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
const left = (d) => [-d[1], d[0]];

/** The path without repeated points (and without a closing point equal to the first). */
export function cleanPath(path, closed) {
  const out = [];
  for (const p of path) if (!out.length || len(sub(p, out[out.length - 1])) > 0.01) out.push(p);
  if (closed && out.length > 2 && len(sub(out[0], out[out.length - 1])) < 0.01) out.pop();
  return out;
}

/**
 * The line `d` to the left of the path (negative: to the right), with mitred corners. The mitre is
 * limited so a very sharp corner does not shoot out.
 */
export function offsetPath(path, d, closed) {
  const n = path.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = closed ? path[(i - 1 + n) % n] : path[i - 1];
    const next = closed ? path[(i + 1) % n] : path[i + 1];
    const p = path[i];
    const n1 = prev ? left(norm(sub(p, prev))) : null;
    const n2 = next ? left(norm(sub(next, p))) : null;
    if (!n1 || !n2) { const nn = n1 || n2; out.push([p[0] + nn[0] * d, p[1] + nn[1] * d]); continue; }
    const m = norm([n1[0] + n2[0], n1[1] + n2[1]]);
    const cos = m[0] * n1[0] + m[1] * n1[1];
    const k = d / Math.max(cos, 0.25);
    out.push([p[0] + m[0] * k, p[1] + m[1] * k]);
  }
  return out;
}

/**
 * The floor plan of a wall of thickness t around its centre line: a list of polygons, the first
 * the outline and (for a closed wall) the second the inner hole. All counter-clockwise except holes.
 */
export function wallOutline(path, t, closed) {
  const p = cleanPath(path, closed);
  if (p.length < 2 || (closed && p.length < 3)) return [];
  const a = offsetPath(p, t / 2, closed), b = offsetPath(p, -t / 2, closed);
  if (!closed) {
    const poly = [...a, ...b.reverse()];
    return [polyArea(poly) < 0 ? poly.reverse() : poly];
  }
  // A closed loop: the bigger ring is the outside.
  let outer = a, inner = b;
  if (Math.abs(polyArea(inner)) > Math.abs(polyArea(outer))) [outer, inner] = [inner, outer];
  if (polyArea(outer) < 0) outer = outer.reverse();
  if (polyArea(inner) > 0) inner = inner.reverse();
  return [outer, inner];
}

/** Length of each segment of the centre line, and the whole length. */
export function pathLengths(path, closed) {
  const p = cleanPath(path, closed);
  const segs = [];
  for (let i = 0; i < p.length - (closed ? 0 : 1); i++) segs.push(len(sub(p[(i + 1) % p.length], p[i])));
  return { segs, total: segs.reduce((s, x) => s + x, 0), pts: p };
}

/**
 * Where an opening (`at` mm from the start of the centre line to its left edge, width w) lies:
 * its centre in the plan, the wall direction there, and the segment. Openings that run over a
 * corner are moved back onto one segment.
 */
export function placeOpening(path, closed, opening) {
  const { segs, pts } = pathLengths(path, closed);
  if (!segs.length) return null;
  const mid = opening.at + opening.w / 2;
  let s = 0, i = 0;
  while (i < segs.length - 1 && s + segs[i] < mid) { s += segs[i]; i++; }
  const a = pts[i], b = pts[(i + 1) % pts.length];
  const dir = norm(sub(b, a));
  const half = Math.min(opening.w / 2, segs[i] / 2);
  const along = Math.min(Math.max(mid - s, half), segs[i] - half);
  return { center: [a[0] + dir[0] * along, a[1] + dir[1] * along], dir, seg: i, along, segStart: s, w: half * 2 };
}

/** Distance along the centre line (from its start) of the point on it nearest to p. */
export function projectOnPath(path, closed, p) {
  const { segs, pts } = pathLengths(path, closed);
  let best = { d: Infinity, at: 0, seg: 0 }, s = 0;
  for (let i = 0; i < segs.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ab = sub(b, a), l2 = ab[0] ** 2 + ab[1] ** 2 || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / l2));
    const q = [a[0] + ab[0] * t, a[1] + ab[1] * t];
    const d = len(sub(p, q));
    if (d < best.d) best = { d, at: s + t * segs[i], seg: i };
    s += segs[i];
  }
  return best;
}

/**
 * A roof over the rectangle (0,0)–(w,d) at height 0, with overhang `over` on every side:
 *   { prism: { profile: [[y, z] …], length, along: 'x'|'y' }, at: [x, y] }  extruded profile
 *   { hull: [[x, y, z] …] }                                                 convex hull of points
 *   { box: [w, d, h], at }                                                   flat roof
 * The ridge runs along the longer side. `thick` > 0 makes it a roof surface of that thickness
 * instead of a solid (geom.js takes a copy moved down away).
 */
export function roofShape({ w, d, style = 'gable', pitch = 35, over = 0, thick = 0 }) {
  const W = w + 2 * over, D = d + 2 * over;
  const tan = Math.tan((Math.min(Math.max(pitch, 1), 80) * Math.PI) / 180);
  const at = [-over, -over];
  if (style === 'flat') return { box: [W, D, Math.max(thick, 50)], at };
  const alongX = W >= D;
  const span = alongX ? D : W, length = alongX ? W : D;
  if (style === 'shed') return { prism: { profile: [[0, 0], [span, 0], [span, span * tan]], length, along: alongX ? 'x' : 'y' }, at };
  if (style === 'hip') {
    const h = (span / 2) * tan;
    const inset = Math.min(span / 2, length / 2);
    const base = [[0, 0, 0], [W, 0, 0], [W, D, 0], [0, D, 0]];
    const ridge = alongX ? [[inset, D / 2, h], [W - inset, D / 2, h]] : [[W / 2, inset, h], [W / 2, D - inset, h]];
    return { hull: [...base, ...ridge].map(([x, y, z]) => [x + at[0], y + at[1], z]) };
  }
  // gable (Satteldach)
  return { prism: { profile: [[0, 0], [span, 0], [span / 2, (span / 2) * tan]], length, along: alongX ? 'x' : 'y' }, at };
}

/** Floor area of a room polygon (mm²). */
export const roomArea = (pts) => Math.abs(polyArea(pts));
