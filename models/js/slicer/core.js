/**
 * The slicer: a closed triangle mesh (mm, z up) → layers → walls, top/bottom skin, infill, supports
 * and skirt/brim/raft → G-code for a Marlin printer, plus the toolpaths for the preview.
 *
 * Polygons go through Clipper2 in whole micrometres (S = 1000 per mm). Runs in a worker
 * (worker.js) but has no browser dependencies, so the tests run it in Node.
 */
import { txt, DEC } from '../../../shared/lang.js';
import ClipperLib from '../../vendor/clipper.js';

const S = 1000;
export const KINDS = ['outer', 'inner', 'skin', 'infill', 'support', 'skirt'];
const K = Object.fromEntries(KINDS.map((k, i) => [k, i]));

// ---------------------------------------------------------------- polygons

const { Clipper, ClipperOffset, ClipType, PolyType, PolyFillType, JoinType, EndType, PolyTree } = ClipperLib;
const NZ = PolyFillType.pftNonZero;
function bool(type, a, b) {
  const c = new Clipper();
  c.AddPaths(a, PolyType.ptSubject, true);
  if (b?.length) c.AddPaths(b, PolyType.ptClip, true);
  const out = [];
  c.Execute(type, out, NZ, NZ);
  return out;
}
const union = (a, b = null) => (a.length || b?.length ? bool(ClipType.ctUnion, a.length ? a : b, a.length ? b : null) : []);
const inter = (a, b) => (a.length && b.length ? bool(ClipType.ctIntersection, a, b) : []);
const diff = (a, b) => (!a.length ? [] : !b.length ? a : bool(ClipType.ctDifference, a, b));
function grow(p, d, join = JoinType.jtMiter) {
  if (!p.length || Math.abs(d) < 0.5) return p;
  const co = new ClipperOffset(2, 5);
  co.AddPaths(p, join, EndType.etClosedPolygon);
  const out = [];
  co.Execute(out, d);
  return out;
}
const ROUND = JoinType.jtRound;
const area = (p) => Math.abs(Clipper.Area(p));
/** Drops pieces smaller than minArea (µm²) and slivers thinner than w (µm). */
const clean = (p, w, minArea) => grow(grow(p, -w / 2), w / 2).filter((q) => area(q) >= minArea);

/** Outer boundaries with their holes: [[outer, hole, …], …]. */
function islands(paths) {
  if (!paths.length) return [];
  const c = new Clipper();
  c.AddPaths(paths, PolyType.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(ClipType.ctUnion, tree, NZ, NZ);
  const out = [];
  const walk = (node) => {
    for (const outer of node.Childs()) {
      out.push([outer.Contour(), ...outer.Childs().map((h) => h.Contour())]);
      for (const hole of outer.Childs()) walk(hole);
    }
  };
  walk(tree);
  return out;
}

/** Parallel lines across a region (spacing and angle in µm and radians, on a fixed grid so layers stack). */
function hatch(region, spacing, angle) {
  if (!region.length || spacing <= 0) return [];
  const dx = Math.cos(angle), dy = Math.sin(angle), nx = -dy, ny = dx;
  let n0 = Infinity, n1 = -Infinity, d0 = Infinity, d1 = -Infinity;
  for (const p of region) for (const { X: x, Y: y } of p) {
    const n = x * nx + y * ny, d = x * dx + y * dy;
    if (n < n0) n0 = n; if (n > n1) n1 = n; if (d < d0) d0 = d; if (d > d1) d1 = d;
  }
  const lines = [];
  for (let k = Math.ceil(n0 / spacing); k * spacing <= n1; k++) {
    const t = k * spacing;
    lines.push([{ X: Math.round(nx * t + dx * (d0 - 10)), Y: Math.round(ny * t + dy * (d0 - 10)) }, { X: Math.round(nx * t + dx * (d1 + 10)), Y: Math.round(ny * t + dy * (d1 + 10)) }]);
  }
  const c = new Clipper();
  c.AddPaths(lines, PolyType.ptSubject, false);
  c.AddPaths(region, PolyType.ptClip, true);
  const tree = new PolyTree();
  c.Execute(ClipType.ctIntersection, tree, NZ, NZ);
  return Clipper.OpenPathsFromPolyTree(tree).filter((l) => l.length >= 2);
}

// ---------------------------------------------------------------- placing the part

/**
 * Merges the parts, scales them, optionally lays the biggest flat face that the part can stand on
 * onto the bed, and centres it on the bed. → { pos (Float64Array), tri, size, fits }
 */
export function place(parts, { flat = true, scale = 100, bed = [100, 100], height = 105 } = {}) {
  let nv = 0, nt = 0;
  for (const p of parts) { nv += p.pos.length / 3; nt += p.tri.length / 3; }
  const pos = new Float64Array(nv * 3), tri = new Uint32Array(nt * 3);
  let vo = 0, to = 0;
  for (const p of parts) {
    const k = scale / 100;
    for (let i = 0; i < p.pos.length; i++) pos[vo * 3 + i] = p.pos[i] * k;
    for (let i = 0; i < p.tri.length; i++) tri[to + i] = p.tri[i] + vo;
    vo += p.pos.length / 3;
    to += p.tri.length;
  }
  if (flat) {
    const n = biggestBase(pos, tri);
    if (n) rotateOnto(pos, n);
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { if (pos[i + k] < min[k]) min[k] = pos[i + k]; if (pos[i + k] > max[k]) max[k] = pos[i + k]; }
  const shift = [bed[0] / 2 - (min[0] + max[0]) / 2, bed[1] / 2 - (min[1] + max[1]) / 2, -min[2]];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) pos[i + k] += shift[k];
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const fits = size[0] <= bed[0] - 2 && size[1] <= bed[1] - 2 && size[2] <= height;
  return { pos, tri, size, fits };
}

/** The outward normal of the largest flat face that touches the part's outer hull (or null). */
function biggestBase(pos, tri) {
  const groups = new Map();
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t] * 3, b = tri[t + 1] * 3, c = tri[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) continue;
    nx /= l; ny /= l; nz /= l;
    const d = nx * pos[a] + ny * pos[a + 1] + nz * pos[a + 2];
    const key = `${Math.round(nx * 500)},${Math.round(ny * 500)},${Math.round(nz * 500)},${Math.round(d * 20)}`;
    const g = groups.get(key) || { n: [nx, ny, nz], d, area: 0 };
    g.area += l / 2;
    groups.set(key, g);
  }
  const sorted = [...groups.values()].sort((a, b) => b.area - a.area);
  for (const g of sorted.slice(0, 12)) {
    let ok = true;
    for (let i = 0; i < pos.length && ok; i += 3) if (g.n[0] * pos[i] + g.n[1] * pos[i + 1] + g.n[2] * pos[i + 2] > g.d + 0.02) ok = false;
    if (ok) return g.n;
  }
  return null;
}

/** Rotates the points so that direction n points straight down. */
function rotateOnto(pos, n) {
  const [ax, ay, az] = n;
  // Rotation taking n to (0, 0, -1): axis n × (0,0,-1), angle acos(-az).
  const c = -az;
  if (c > 1 - 1e-9) return;
  let kx = -ay, ky = ax, kz = 0;
  const s = Math.hypot(kx, ky);
  if (s < 1e-9) { kx = 1; ky = 0; } else { kx /= s; ky /= s; }
  const sn = c < -1 + 1e-9 ? 0 : s, cs = c;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    const dot = kx * x + ky * y + kz * z;
    const cx = ky * z - kz * y, cy = kz * x - kx * z, cz = kx * y - ky * x;
    if (c < -1 + 1e-9) { pos[i] = 2 * kx * dot - x; pos[i + 1] = 2 * ky * dot - y; pos[i + 2] = 2 * kz * dot - z; continue; }
    pos[i] = x * cs + cx * sn + kx * dot * (1 - cs);
    pos[i + 1] = y * cs + cy * sn + ky * dot * (1 - cs);
    pos[i + 2] = z * cs + cz * sn + kz * dot * (1 - cs);
  }
}

// ---------------------------------------------------------------- slicing

/** The heights of the layer tops: the first layer, then even layers up to the top. */
export function layerTops(top, layer, firstLayer) {
  const zs = [Math.round(firstLayer * 1000) / 1000];
  for (let k = 1; k < 5000; k++) {
    const z = firstLayer + k * layer;
    if (z - layer / 2 >= top - 1e-6) break;
    zs.push(Math.round(z * 1000) / 1000);
  }
  return zs;
}

/** The outlines where planes at the given heights cut the mesh: one list of paths (µm) per height. */
export function sliceMesh(pos, tri, heights) {
  const out = heights.map(() => []);
  const buckets = heights.map(() => []);
  const nv = pos.length / 3;
  const lower = (z) => { let lo = 0, hi = heights.length; while (lo < hi) { const m = (lo + hi) >> 1; if (heights[m] < z) lo = m + 1; else hi = m; } return lo; };
  for (let t = 0; t < tri.length; t += 3) {
    const z0 = pos[tri[t] * 3 + 2], z1 = pos[tri[t + 1] * 3 + 2], z2 = pos[tri[t + 2] * 3 + 2];
    const lo = Math.min(z0, z1, z2), hi = Math.max(z0, z1, z2);
    for (let l = lower(lo); l < heights.length && heights[l] < hi; l++) buckets[l].push(t);
  }
  for (let l = 0; l < heights.length; l++) {
    const z = heights[l];
    const segs = new Map(); // start edge key → { end, x, y }
    const point = (i, j) => {
      const zi = pos[i * 3 + 2], zj = pos[j * 3 + 2];
      const f = (z - zi) / (zj - zi);
      return [pos[i * 3] + (pos[j * 3] - pos[i * 3]) * f, pos[i * 3 + 1] + (pos[j * 3 + 1] - pos[i * 3 + 1]) * f];
    };
    const key = (i, j) => (i < j ? i * nv + j : j * nv + i);
    for (const t of buckets[l]) {
      const v = [tri[t], tri[t + 1], tri[t + 2]];
      let down = null, up = null;
      for (let e = 0; e < 3; e++) {
        const i = v[e], j = v[(e + 1) % 3];
        const ai = pos[i * 3 + 2] > z, aj = pos[j * 3 + 2] > z;
        if (ai && !aj) down = [i, j];
        else if (!ai && aj) up = [i, j];
      }
      if (!down || !up) continue;
      // Walking the triangle in its winding order, the cut runs from where the edge goes down
      // through the plane to where it comes back up: outlines come out anticlockwise, holes clockwise.
      const k0 = key(down[0], down[1]), k1 = key(up[0], up[1]);
      const [x, y] = point(down[0], down[1]);
      segs.set(k0, { end: k1, x, y });
    }
    const loops = [];
    for (const [start, s0] of segs) {
      if (s0.used) continue;
      const loop = [];
      let k = start, s = s0;
      while (s && !s.used) {
        s.used = true;
        loop.push({ X: Math.round(s.x * S), Y: Math.round(s.y * S) });
        k = s.end;
        s = segs.get(k);
      }
      const pts = dedupe(loop);
      if (pts.length >= 3) loops.push(pts);
    }
    out[l] = union(loops);
  }
  return out;
}

/** Removes points that lie within 10 µm of the previous one or on a straight line. */
function dedupe(p) {
  const out = [];
  for (const q of p) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.X - q.X) < 10 && Math.abs(last.Y - q.Y) < 10) continue;
    out.push(q);
  }
  while (out.length > 1 && Math.abs(out[0].X - out[out.length - 1].X) < 10 && Math.abs(out[0].Y - out[out.length - 1].Y) < 10) out.pop();
  // Drop nearly straight middle points (deviation under 3 µm).
  const res = [];
  for (let i = 0; i < out.length; i++) {
    const a = res.length ? res[res.length - 1] : out[out.length - 1], b = out[i], c = out[(i + 1) % out.length];
    const ux = c.X - a.X, uy = c.Y - a.Y, l = Math.hypot(ux, uy);
    if (l > 0 && Math.abs((b.X - a.X) * uy - (b.Y - a.Y) * ux) / l < 3) continue;
    res.push(b);
  }
  return res.length >= 3 ? res : out;
}

// ---------------------------------------------------------------- regions per layer

/**
 * Walls, skin, infill, supports and skirt/brim for every layer (paths in µm).
 * onProgress(fraction) is called along the way.
 */
export function buildLayers(outlines, tops, o, onProgress = () => {}) {
  const w = o.nozzle * S;
  const n = outlines.length;
  const layers = outlines.map((outline, i) => ({ z: tops[i], h: i ? tops[i] - tops[i - 1] : tops[0], outline, islands: [] }));
  // Walls and the area inside them.
  for (let i = 0; i < n; i++) {
    const L = layers[i];
    const all = [];
    for (const isl of islands(L.outline)) {
      const walls = [];
      for (let k = 0; k < o.walls; k++) {
        const p = grow(isl, -(w / 2 + k * w));
        if (!p.length) break;
        walls.push(p);
      }
      const inner = walls.length === o.walls ? grow(isl, -o.walls * w) : [];
      L.islands.push({ outline: isl, walls, inner, travel: grow(isl, -w / 2) });
      all.push(...inner);
    }
    L.inner = union(all);
    if (i % 8 === 0) onProgress(0.1 + 0.3 * (i / n));
  }
  // Top and bottom skin: inner area not covered by enough layers above and below.
  const top = Math.max(1, Math.ceil(o.shell / o.layer - 0.01)), bottom = Math.max(1, Math.ceil(o.shell / o.layer - 0.01));
  for (let i = 0; i < n; i++) {
    const L = layers[i];
    let sparse = L.inner;
    for (let j = i - bottom; j <= i + top && sparse.length; j++) {
      if (j === i) continue;
      sparse = j < 0 || j >= n ? [] : inter(sparse, layers[j].inner);
    }
    sparse = clean(sparse, w, w * w * 4);
    L.sparse = sparse;
    L.skin = diff(L.inner, sparse);
    if (i % 8 === 0) onProgress(0.4 + 0.2 * (i / n));
  }
  // Supports, from the top down.
  if (o.support !== 'none') supports(layers, o, w, onProgress);
  // Skirt or brim around the first layer.
  if (layers.length) {
    const base = union(layers[0].outline, layers[0].support || []);
    if (o.adhesion === 'skirt') layers[0].skirt = [grow(base, 3 * S + w / 2, ROUND), grow(base, 3 * S + w * 1.5, ROUND)];
    else if (o.adhesion === 'brim') {
      layers[0].skirt = [];
      for (let k = Math.round(5 * S / w) - 1; k >= 0; k--) layers[0].skirt.push(grow(layers[0].outline, w / 2 + k * w, ROUND));
    }
  }
  if (layers.length && o.adhesion === 'raft') return [...raftLayers(layers, o, w), ...layers];
  return layers;
}

/** Raft thicknesses (mm): base, interface, two top layers, and the air gap to the part. */
export const RAFT = { base: 0.3, middle: 0.25, top: 0.2, tops: 2, gap: 0.25 };
export const raftHeight = () => RAFT.base + RAFT.middle + RAFT.top * RAFT.tops + RAFT.gap;

/**
 * Layers of a raft under the part: a coarse, thick base with wide lines, a crossing interface and
 * dense top layers. The part's layers are lifted by the raft's height plus an air gap, so it lets go.
 */
function raftLayers(layers, o, w) {
  const margin = 3 * S;
  const bed = [[1 * S, 1 * S], [(o.bed[0] - 1) * S, 1 * S], [(o.bed[0] - 1) * S, (o.bed[1] - 1) * S], [1 * S, (o.bed[1] - 1) * S]].map(([X, Y]) => ({ X, Y }));
  const area = inter(grow(union(layers[0].outline, layers[0].support || []), margin, ROUND), [bed]);
  const lift = raftHeight();
  for (const L of layers) L.z = Math.round((L.z + lift) * 1000) / 1000;
  const raft = [];
  let z = 0;
  const add = (h, ew, spacing, angle, loop, speed) => {
    z += h;
    raft.push({ z: Math.round(z * 1000) / 1000, h, ew, islands: [], skin: [], sparse: [], raft: { area, spacing: spacing * S, angle, loop }, speed, isRaft: true });
  };
  add(RAFT.base, o.nozzle * 1.5, o.nozzle * 4, 0, true, 'first');
  add(RAFT.middle, o.nozzle, o.nozzle * 2, Math.PI / 2, false, 'support');
  for (let k = 0; k < RAFT.tops; k++) add(RAFT.top, o.nozzle, o.nozzle, k % 2 ? -Math.PI / 4 : Math.PI / 4, false, 'skin');
  raft[0].first = true;
  layers[0].first = true;
  return raft;
}

function supports(layers, o, w, onProgress) {
  const n = layers.length;
  const step = o.layer * S * Math.tan((o.supportAngle * Math.PI) / 180);
  const gapXY = 0.5 * S;
  const gapZ = Math.max(1, Math.round(0.2 / o.layer));
  // Gentle slopes overhang by thin slivers per layer: keep them all (only specks go), they add up
  // to a support area further down.
  const over = layers.map((L, i) => (i ? diff(L.outline, grow(layers[i - 1].outline, step)).filter((q) => area(q) > w * w * 0.05) : []));
  let carry = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = i + 1 + gapZ;
    if (k < n && over[k].length) carry = union(carry, over[k]);
    // What hangs over stays wanted further down until the part itself is in the way; the gap to the
    // part is only cut out of each layer's support, not from what is carried down.
    carry = diff(carry, layers[i].outline);
    // Slivers from neighbouring layers lie side by side with small gaps: join what is within 2 mm.
    layers[i].support = diff(grow(grow(carry, S, ROUND), -S, ROUND), grow(layers[i].outline, gapXY));
    if (i % 8 === 0) onProgress(0.6 + 0.2 * (1 - i / n));
  }
  if (o.support === 'bed') {
    let shadow = [];
    for (let i = 0; i < n; i++) {
      shadow = union(shadow, grow(layers[i].outline, gapXY));
      layers[i].support = diff(layers[i].support, shadow);
    }
  }
  for (let i = 0; i < n; i++) {
    const L = layers[i];
    L.support = clean(L.support, w, w * w * 4);
    // Denser roof just under the part.
    const above = [];
    for (let j = i + 1 + gapZ; j <= i + 2 + gapZ && j < n; j++) above.push(...layers[j].outline);
    L.roof = above.length && L.support.length ? inter(L.support, union(above)) : [];
  }
}

// ---------------------------------------------------------------- toolpaths and G-code

/**
 * Plans every layer's moves and writes the G-code.
 * → { gcode, preview: [{ z, segs: Float32Array (x0,y0,x1,y1 …), kinds: Uint8Array }], stats }
 */
export function toGcode(layers, o, onProgress = () => {}) {
  const w = o.nozzle * S;
  const r = o.filament / 2;
  const eRate = (h, ew = o.nozzle) => (ew * h * (o.flow / 100)) / (Math.PI * r * r); // mm of filament per mm of line
  // The fan starts with the part's second layer (after a raft, if there is one).
  const fanLayer = layers.findIndex((L) => !L.isRaft) + 1;
  const out = [];
  const preview = [];
  let x = 0, y = 0, e = 0, retracted = false, time = 0, filament = 0;
  let curF = 0;
  const f3 = (v) => (Math.round(v * 1000) / 1000).toString();
  const f5 = (v) => (Math.round(v * 100000) / 100000).toString();

  const body = [];
  for (let li = 0; li < layers.length; li++) {
    const L = layers[li];
    const first = L.first ?? li === 0;
    const moves = []; // { x, y, kind (-1 = travel), speed, retract }
    let px = x, py = y;
    let island = null;
    const travelTo = (tx, ty, inside) => {
      const d = Math.hypot(tx - px, ty - py);
      if (d < 0.001) return;
      const needRetract = d > 1.5 && !(inside && island && insideTravel(island, px, py, tx, ty));
      moves.push({ x: tx, y: ty, kind: -1, retract: needRetract });
      px = tx; py = ty;
    };
    const line = (tx, ty, kind) => { moves.push({ x: tx, y: ty, kind }); px = tx; py = ty; };
    const loop = (path, kind, seamBack) => {
      if (path.length < 3) return;
      let s = 0, best = Infinity;
      for (let i = 0; i < path.length; i++) {
        const q = path[i];
        const d = seamBack ? -q.Y / S + Math.abs(q.X / S - px) * 0.05 : Math.hypot(q.X / S - px, q.Y / S - py);
        if (d < best) { best = d; s = i; }
      }
      travelTo(path[s].X / S, path[s].Y / S, true);
      for (let i = 1; i <= path.length; i++) { const q = path[(s + i) % path.length]; line(q.X / S, q.Y / S, kind); }
    };
    const loops = (paths, kind, seamBack = false) => {
      const left = paths.slice();
      while (left.length) {
        let bi = 0, bd = Infinity;
        left.forEach((p, i) => { const d = Math.hypot(p[0].X / S - px, p[0].Y / S - py); if (d < bd) { bd = d; bi = i; } });
        loop(left.splice(bi, 1)[0], kind, seamBack);
      }
    };
    const lines = (segs, kind) => {
      const left = segs.slice();
      while (left.length) {
        let bi = 0, bd = Infinity, flip = false;
        for (let i = 0; i < left.length; i++) {
          const a = left[i][0], b = left[i][left[i].length - 1];
          const da = Math.hypot(a.X / S - px, a.Y / S - py), db = Math.hypot(b.X / S - px, b.Y / S - py);
          if (da < bd) { bd = da; bi = i; flip = false; }
          if (db < bd) { bd = db; bi = i; flip = true; }
        }
        let seg = left.splice(bi, 1)[0];
        if (flip) seg = seg.slice().reverse();
        travelTo(seg[0].X / S, seg[0].Y / S, true);
        for (let i = 1; i < seg.length; i++) line(seg[i].X / S, seg[i].Y / S, kind);
      }
    };
    const angle = li % 2 ? Math.PI / 4 : -Math.PI / 4;
    const inset = (p) => grow(p, -(0.5 - 0.15) * w);

    island = null;
    if (L.skirt) for (const ring of L.skirt) loops(ring, K.skirt);
    if (L.raft) {
      const { area, spacing, angle, loop } = L.raft;
      const ew = L.ew * S;
      if (loop) loops(grow(area, -ew / 2), K.skirt);
      lines(hatch(grow(area, -(loop ? ew : ew / 2)), spacing, angle), K.skirt);
    }
    if (L.support?.length) {
      island = null;
      const body0 = grow(L.support, -w / 2);
      loops(body0, K.support);
      const roof = L.roof || [];
      const rest = diff(L.support, roof);
      lines(hatch(inset(grow(rest, -w / 2)), w / (first ? 0.3 : 0.18), 0), K.support);
      if (roof.length) lines(hatch(inset(grow(roof, -w / 2)), w / 0.7, Math.PI / 2), K.support);
    }
    const order = L.islands.slice();
    while (order.length) {
      let bi = 0, bd = Infinity;
      order.forEach((isl, i) => { const q = isl.outline[0][0]; const d = Math.hypot(q.X / S - px, q.Y / S - py); if (d < bd) { bd = d; bi = i; } });
      const isl = order.splice(bi, 1)[0];
      island = isl;
      for (let k = isl.walls.length - 1; k >= 0; k--) loops(isl.walls[k], k ? K.inner : K.outer, k === 0);
      if (isl.inner.length) {
        const skin = inter(L.skin, isl.inner);
        if (skin.length) lines(hatch(inset(skin), w, angle), K.skin);
        if (o.infill > 0) {
          const sparse = inter(L.sparse, isl.inner);
          if (sparse.length) lines(hatch(inset(sparse), w / Math.min(1, o.infill / 100), angle), K.infill);
        }
      }
    }

    // Speeds, slowed down for small layers so the plastic can cool.
    const speedOf = (kind) => (first ? o.speeds.first : L.speed ? o.speeds[L.speed] : o.speeds[KINDS[kind]] || o.speeds.inner);
    let lx = x, ly = y, t = 0;
    for (const m of moves) { const d = Math.hypot(m.x - lx, m.y - ly); t += d / (m.kind < 0 ? o.speeds.travel : speedOf(m.kind)); lx = m.x; ly = m.y; }
    const slow = !first && !L.isRaft && t > 0 && t < o.minLayerTime ? t / o.minLayerTime : 1;

    body.push(`;LAYER:${li}`);
    if (li === fanLayer && o.fan > 0) body.push(`M106 S${Math.round((o.fan / 100) * 255)}`);
    body.push(`G0 F${Math.round(o.speeds.travel * 60)} Z${f3(L.z)}`);
    time += 0.2;
    const segs = [], kinds = [];
    const er = eRate(L.h, L.ew);
    for (const m of moves) {
      const d = Math.hypot(m.x - x, m.y - y);
      if (m.kind < 0) {
        if (m.retract && !retracted && o.retract > 0) { e -= o.retract; body.push(`G1 F${Math.round(o.retractSpeed * 60)} E${f5(e)}`); retracted = true; time += o.retract / o.retractSpeed; }
        body.push(`G0 F${Math.round(o.speeds.travel * 60)} X${f3(m.x)} Y${f3(m.y)}`);
        time += d / o.speeds.travel;
        curF = 0;
      } else {
        if (retracted) { e += o.retract; body.push(`G1 F${Math.round(o.retractSpeed * 60)} E${f5(e)}`); retracted = false; time += o.retract / o.retractSpeed; curF = 0; }
        const v = Math.max(5, speedOf(m.kind) * slow);
        const de = d * er;
        e += de;
        filament += de;
        const F = Math.round(v * 60);
        body.push(`G1${F !== curF ? ` F${F}` : ''} X${f3(m.x)} Y${f3(m.y)} E${f5(e)}`);
        curF = F;
        time += d / v;
        segs.push(x, y, m.x, m.y);
        kinds.push(m.kind);
      }
      x = m.x; y = m.y;
    }
    preview.push({ z: L.z, segs: new Float32Array(segs), kinds: new Uint8Array(kinds) });
    if (li % 8 === 0) onProgress(0.8 + 0.2 * (li / layers.length));
  }

  const grams = filament * Math.PI * r * r * (o.density / 1000);
  const stats = { time: Math.round(time * 1.15 + 120), filament, grams, layers: layers.length };
  const hm = `${Math.floor(stats.time / 3600)} h ${Math.round((stats.time % 3600) / 60)} min`;
  out.push(
    ';FLAVOR:Marlin',
    `;TIME:${stats.time}`,
    `;Filament used: ${(filament / 1000).toFixed(3)}m`,
    `;Layer height: ${o.layer}`,
    `;Generated by Generic Browser Office for ${o.printer} - ${o.material}, ${hm}, ${grams.toFixed(1)} g`,
    `;LAYER_COUNT:${layers.length}`,
    `M104 S${o.temp}`,
    ...(o.bedTemp > 0 ? [`M140 S${o.bedTemp}`, `M190 S${o.bedTemp}`] : []),
    `M109 S${o.temp}`,
    o.start,
    'G92 E0',
    'M107',
    ...body,
    ';End',
    o.end,
    '',
  );
  return { gcode: out.join('\n'), preview, stats };
}

/** True when the straight travel from (ax, ay) to (bx, by) stays inside the island, so no retraction is needed. */
function insideTravel(island, ax, ay, bx, by) {
  const A = { X: ax * S, Y: ay * S }, B = { X: bx * S, Y: by * S };
  for (const p of island.travel) {
    for (let i = 0; i < p.length; i++) {
      const c = p[i], d = p[(i + 1) % p.length];
      if (crosses(A, B, c, d)) return false;
    }
  }
  return island.travel.length > 0;
}
function crosses(a, b, c, d) {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}
const orient = (a, b, c) => Math.sign((b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X));

// ---------------------------------------------------------------- all together

/** Parts ({ pos, tri } in mm) → { gcode, preview, stats, size } or throws with a readable message. */
export function slice(parts, o, onProgress = () => {}) {
  const raft = o.adhesion === 'raft' ? raftHeight() : 0;
  const placed = place(parts, { ...o, height: o.height - raft });
  if (!placed.tri.length) throw new Error(txt('Nichts zum Drucken – das Modell hat noch keine Körper'));
  if (!placed.fits) {
    const s = placed.size.map((v) => v.toFixed(1).replace('.', DEC)).join(' × ');
    throw Object.assign(new Error(txt`Das Teil ist ${s} mm groß – auf den Drucker passen ${o.bed[0] - 2} × ${o.bed[1] - 2} × ${(o.height - raft).toFixed(1).replace('.0', '').replace('.', DEC)} mm${raft ? txt(' (mit Raft)') : ''}. Verkleinere es mit „Maßstab“.`), { size: placed.size });
  }
  onProgress(0.02);
  const tops = layerTops(placed.size[2], o.layer, o.firstLayer);
  const mids = tops.map((z, i) => (i ? z - (z - tops[i - 1]) / 2 : z / 2));
  const outlines = sliceMesh(placed.pos, placed.tri, mids);
  onProgress(0.1);
  const layers = buildLayers(outlines, tops, o, onProgress);
  const res = toGcode(layers, o, onProgress);
  return { ...res, size: placed.size };
}
