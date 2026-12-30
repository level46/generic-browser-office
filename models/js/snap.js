/**
 * Snapping, as in SketchUp: corners (endpoints), midpoints and edges of what is drawn, the red,
 * green and blue axes from the last point, faces, and the grid on the ground. Works in screen
 * pixels so it feels the same at every zoom.
 */
import { txt } from '../../shared/lang.js';
import { v3 } from './model.js';

const AXES = [[[1, 0, 0], txt('rot'), 0xd33b3b], [[0, 1, 0], txt('grün'), 0x2f9e44], [[0, 0, 1], txt('blau'), 0x2f6fd3]];
export const AXIS_COLORS = AXES.map((a) => a[2]);

/** Projection to screen pixels, fast, for many points. */
function projector(view) {
  const cam = view.camera;
  cam.updateMatrixWorld();
  const m = cam.projectionMatrix.clone().multiply(cam.matrixWorldInverse).elements;
  const W = view.width, H = view.height;
  return (x, y, z) => {
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (w <= 1e-9) return null;
    return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * 0.5 * W, (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5 * H];
  };
}

/**
 * Snap the screen point. opts:
 *   anchor   last point (for axis inference)
 *   lock     axis index locked with an arrow key or Shift, or a direction [x, y, z]
 *   plane    { o, n } to draw on when nothing else is hit
 *   points   extra points to snap to (the tool's own)
 *   faces    false: do not stick to faces
 *   grid     grid step for the ground plane
 * Returns { p, kind, label, hit, color }.
 */
export function snap(view, sx, sy, opts = {}) {
  const { anchor = null, lock = null, plane = null, points = [], faces = true, grid = 0, extraEdges = null } = opts;
  const proj = projector(view);
  const hit = view.pick(sx, sy, { ghosts: view.showCuts });
  const R_END = 13, R_MID = 11, R_EDGE = 8, R_AXIS = 10;

  // A locked direction: only the line through the anchor counts.
  if (anchor && lock !== null) {
    const dir = Array.isArray(lock) ? lock : AXES[lock][0];
    let p = view.onLine(sx, sy, anchor, dir);
    // Still snap along the line to a corner whose projection is near.
    const c = nearestCorner(view, proj, sx, sy, points, R_END, extraEdges);
    if (c) p = v3.add(anchor, v3.scale(v3.norm(dir), v3.dot(v3.sub(c.p, anchor), v3.norm(dir))));
    return { p, kind: 'axis', label: Array.isArray(lock) ? txt('Gesperrt') : txt`Auf ${AXES[lock][1]}er Achse`, hit, color: Array.isArray(lock) ? 0xc026d3 : AXES[lock][2], axis: lock };
  }

  const corner = nearestCorner(view, proj, sx, sy, points, R_END, extraEdges);
  if (corner) return { p: corner.p, kind: 'end', label: corner.label || txt('Endpunkt'), hit, color: 0x2f9e44 };

  // Midpoints and edges of feature lines.
  const edges = [view.edgePos, extraEdges].filter(Boolean);
  let bestMid = null, bestEdge = null;
  for (const e of edges) {
    for (let i = 0; i < e.length; i += 6) {
      const a = proj(e[i], e[i + 1], e[i + 2]), b = proj(e[i + 3], e[i + 4], e[i + 5]);
      if (!a || !b) continue;
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      const dm = Math.hypot(mx - sx, my - sy);
      if (dm < R_MID && (!bestMid || dm < bestMid.d)) bestMid = { d: dm, p: [(e[i] + e[i + 3]) / 2, (e[i + 1] + e[i + 4]) / 2, (e[i + 2] + e[i + 5]) / 2] };
      const abx = b[0] - a[0], aby = b[1] - a[1], l2 = abx * abx + aby * aby;
      if (l2 < 4) continue;
      const t = Math.max(0, Math.min(1, ((sx - a[0]) * abx + (sy - a[1]) * aby) / l2));
      const de = Math.hypot(a[0] + abx * t - sx, a[1] + aby * t - sy);
      if (de < R_EDGE && (!bestEdge || de < bestEdge.d)) bestEdge = { d: de, a: [e[i], e[i + 1], e[i + 2]], b: [e[i + 3], e[i + 4], e[i + 5]] };
    }
  }
  if (bestMid) return { p: bestMid.p, kind: 'mid', label: txt('Mittelpunkt'), hit, color: 0x22a3c4 };

  // From the anchor along an axis.
  if (anchor) {
    let best = null;
    AXES.forEach(([dir, name, color], i) => {
      const q = view.onLine(sx, sy, anchor, dir);
      const s = view.toScreen(q);
      const d = Math.hypot(s.x - sx, s.y - sy);
      if (d < R_AXIS && v3.dist(q, anchor) > 1e-6 && (!best || d < best.d)) best = { d, p: q, label: txt`Auf ${name}er Achse`, color, axis: i };
    });
    if (best) return { p: best.p, kind: 'axis', label: best.label, hit, color: best.color, axis: best.axis };
  }

  if (bestEdge) {
    const dir = v3.sub(bestEdge.b, bestEdge.a);
    let p = view.onLine(sx, sy, bestEdge.a, dir);
    const t = Math.max(0, Math.min(1, v3.dot(v3.sub(p, bestEdge.a), dir) / (v3.dot(dir, dir) || 1)));
    p = v3.add(bestEdge.a, v3.scale(dir, t));
    return { p, kind: 'edge', label: txt('Auf Kante'), hit, color: 0xd33b3b };
  }

  if (hit && faces) return { p: hit.point, kind: 'face', label: hit.kind === 'flat' ? txt('Auf Skizze') : txt('Auf Fläche'), hit, color: 0x2f6fd3 };

  const pl = plane || { o: [0, 0, view.groundZ || 0], n: [0, 0, 1] };
  let p = view.onPlane(sx, sy, pl.o, pl.n);
  if (!p) return { p: null, kind: 'none', label: '', hit };
  if (grid > 0 && Math.abs(pl.n[2]) > 0.999) p = [Math.round(p[0] / grid) * grid, Math.round(p[1] / grid) * grid, p[2]];
  return { p, kind: 'plane', label: '', hit, color: 0x777777 };
}

function nearestCorner(view, proj, sx, sy, points, R, extraEdges) {
  let best = null;
  const consider = (x, y, z, label) => {
    const s = proj(x, y, z);
    if (!s) return;
    const d = Math.hypot(s[0] - sx, s[1] - sy);
    if (d < R && (!best || d < best.d - 0.5)) best = { d, p: [x, y, z], label };
  };
  for (const e of [view.edgePos, extraEdges].filter(Boolean)) for (let i = 0; i < e.length; i += 3) consider(e[i], e[i + 1], e[i + 2]);
  for (const f of view.result?.flats || []) for (const loop of f.outline) for (const p of loop) consider(p[0], p[1], p[2]);
  for (const p of points) consider(p[0], p[1], p[2], p.label);
  consider(0, 0, 0, txt('Ursprung'));
  return best;
}
