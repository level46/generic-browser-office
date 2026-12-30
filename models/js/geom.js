/**
 * The model's objects → watertight solids with the manifold library (WASM), and those solids →
 * triangle arrays for the screen and the export. Within a group the "add" parts are joined and the
 * "cut" parts taken away; every triangle remembers which object made it (manifold's original IDs),
 * so a click on the inside of a hole selects the hole.
 *
 * WASM objects must be freed by hand: everything made while building is registered with T() and
 * deleted at the end, except the per-object solids kept in the cache.
 */
import { txt } from '../../shared/lang.js';
import { byId, childrenOf, isHidden, localMatrix, mat4, mulMat4, applyMat4, polyArea } from './model.js';
import { wallOutline, placeOpening, roofShape } from './arch.js';

let W = null;

/** Load the manifold library (browser). */
export async function loadManifold(url = '../vendor/manifold.js') {
  if (W) return W;
  const { default: Module } = await import(url);
  const w = await Module();
  w.setup();
  W = w;
  return w;
}
/** Use an already loaded manifold library (tests). */
export function setManifold(w) { W = w; }
export const manifoldReady = () => !!W;

let garbage = [];
const T = (x) => { if (x) garbage.push(x); return x; };
function sweep(keep) {
  for (const g of garbage) if (!keep.has(g)) { try { g.delete(); } catch { /* already gone */ } }
  garbage = [];
}

/** Segments for a circle of radius r: finer for small parts, capped for big ones. */
function segs(r, fine) {
  const edge = fine ? 0.6 : 60; // mm per segment: 0.6 mm for parts, 6 cm for buildings
  return Math.max(16, Math.min(fine ? 160 : 64, Math.round((2 * Math.PI * Math.abs(r)) / edge / 4) * 4));
}

// ---------------------------------------------------------------- building one object

function cube(sx, sy, sz, ox = 0, oy = 0, oz = 0) {
  return T(T(W.Manifold.cube([sx, sy, sz])).translate([ox, oy, oz]));
}

/** A box sx × sy × sz from the origin, with all edges rounded (r) or the upright edges only (c). */
function shapedBox(sx, sy, sz, r, c, fine, ox = 0, oy = 0, oz = 0) {
  if (!(sx > 0.001 && sy > 0.001 && sz > 0.001)) return null;
  r = Math.min(r || 0, sx / 2 - 0.01, sy / 2 - 0.01, sz / 2 - 0.01);
  c = Math.min(c || 0, sx / 2 - 0.01, sy / 2 - 0.01);
  if (r > 0.01) {
    const s = segs(r, fine);
    const pts = [];
    for (const x of [r, sx - r]) for (const y of [r, sy - r]) for (const z of [r, sz - r]) pts.push(T(T(W.Manifold.sphere(r, s)).translate([x + ox, y + oy, z + oz])));
    return T(W.Manifold.hull(pts));
  }
  if (c > 0.01) {
    const s = segs(c, fine);
    const cs = T(T(T(W.CrossSection.square([sx, sy])).offset(-c, 'Round', 2, s)).offset(c, 'Round', 2, s));
    return T(T(cs.extrude(sz)).translate([ox, oy, oz]));
  }
  return cube(sx, sy, sz, ox, oy, oz);
}

/** Hollow out: subtract the inner solid, open at the top or bottom as asked. */
function hollow(m, inner) {
  return inner ? T(m.subtract(inner)) : m;
}

function profileCS(pts, holes = [], corner = 0, fine) {
  let cs = T(W.CrossSection.evenOdd([pts, ...(holes || [])]));
  if (corner > 0.01) {
    const s = segs(corner, fine);
    cs = T(T(cs.offset(-corner, 'Round', 2, s)).offset(corner, 'Round', 2, s));
  }
  return cs;
}

/**
 * The solid of one object in its own coordinates, plus decoration that is not part of the solid
 * (window glass). null when the object is flat (a sketch or a room) or empty.
 */
function buildSolid(o, ctx) {
  const fine = ctx.fine;
  const shell = o.shell && o.shell.t > 0 ? o.shell : null;
  switch (o.type) {
    case 'box': {
      const s = o.size.map(Math.abs), off = o.size.map((v) => Math.min(0, v));
      let m = shapedBox(s[0], s[1], s[2], o.round, o.corner, fine);
      if (!m) return null;
      if (shell) {
        const t = shell.t;
        const z0 = shell.open === 'bottom' ? -1 : t, z1 = shell.open === 'top' ? s[2] + 1 : s[2] - t;
        m = hollow(m, shapedBox(s[0] - 2 * t, s[1] - 2 * t, z1 - z0, Math.max((o.round || 0) - t, 0), Math.max((o.corner || 0) - t, 0), fine, t, t, z0));
      }
      return { solid: T(m.translate(off)) };
    }
    case 'cyl': {
      const h = o.h, r = Math.abs(o.r), r2 = o.r2 == null ? r : Math.abs(o.r2);
      if (!(Math.abs(h) > 0.001 && (r > 0.001 || r2 > 0.001))) return null;
      const s = segs(Math.max(r, r2), fine);
      let m = T(W.Manifold.cylinder(Math.abs(h), r, r2, s));
      if (shell && r2 === r && r - shell.t > 0.01) {
        const t = shell.t, H = Math.abs(h);
        const z0 = shell.open === 'bottom' ? -1 : t, z1 = shell.open === 'top' ? H + 1 : H - t;
        if (z1 > z0) m = hollow(m, T(T(W.Manifold.cylinder(z1 - z0, r - t, r - t, s)).translate([0, 0, z0])));
      }
      return { solid: h < 0 ? T(m.translate([0, 0, h])) : m };
    }
    case 'sphere': {
      const r = Math.abs(o.r);
      if (!(r > 0.001)) return null;
      return { solid: T(W.Manifold.sphere(r, segs(r, fine))) };
    }
    case 'extrude': {
      if (!(Math.abs(o.h) > 0.001)) return null; // a sketch: shown flat, not a solid
      const cs = profileCS(o.pts, o.holes, o.corner, fine);
      if (cs.isEmpty()) return null;
      const H = Math.abs(o.h);
      let m = T(cs.extrude(H));
      if (shell) {
        const t = shell.t;
        const inner = T(cs.offset(-t, 'Miter', 2));
        const z0 = shell.open === 'bottom' ? -1 : t, z1 = shell.open === 'top' ? H + 1 : H - t;
        if (!inner.isEmpty() && z1 > z0) m = hollow(m, T(T(inner.extrude(z1 - z0)).translate([0, 0, z0])));
      }
      return { solid: o.h < 0 ? T(m.translate([0, 0, o.h])) : m };
    }
    case 'wall': {
      const outline = wallOutline(o.path, o.t, o.closed);
      if (!outline.length || !(o.h > 0.001)) return null;
      let m = T(T(W.CrossSection.evenOdd(outline)).extrude(o.h));
      const extras = [];
      const cuts = [];
      for (const w of o.openings || []) {
        const p = placeOpening(o.path, o.closed, w);
        if (!p || !(w.h > 1)) continue;
        const deg = (Math.atan2(p.dir[1], p.dir[0]) * 180) / Math.PI;
        const depth = o.t + 40;
        cuts.push(T(T(T(cube(p.w, depth, w.h, -p.w / 2, -depth / 2, w.sill)).rotate([0, 0, deg])).translate([p.center[0], p.center[1], 0])));
        if (w.kind === 'window') {
          const g = T(T(T(cube(p.w, 16, w.h, -p.w / 2, -8, w.sill)).rotate([0, 0, deg])).translate([p.center[0], p.center[1], 0]));
          extras.push({ solid: g, color: '#9ec9e6', opacity: 0.35 });
        }
      }
      if (cuts.length) m = T(m.subtract(T(W.Manifold.union(cuts))));
      return { solid: m, extras };
    }
    case 'roof': {
      const shape = roofShape(o);
      let m;
      if (shape.box) m = cube(...shape.box, shape.at[0], shape.at[1], 0);
      else if (shape.hull) m = T(W.Manifold.hull(shape.hull));
      else {
        const { profile, length, along } = shape.prism;
        const ex = T(T(W.CrossSection.evenOdd([profile])).extrude(length));
        // profile (u, v) extruded along w → world: along x: (w, u, v); along y: (u, w, v).
        const M = along === 'x' ? [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1] : [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
        m = T(T(ex.transform(M)).translate([shape.at[0], shape.at[1], 0]));
      }
      if (o.thick > 0 && !shape.box) {
        const drop = o.thick / Math.cos((Math.min(Math.max(o.pitch, 1), 80) * Math.PI) / 180);
        m = T(m.subtract(T(m.translate([0, 0, -drop]))));
      }
      return { solid: m };
    }
    case 'boss': {
      const r = Math.abs(o.r), h = Math.abs(o.h);
      if (!(r > 0.01 && h > 0.01)) return null;
      let m = T(W.Manifold.cylinder(h, r, r, segs(r, fine)));
      if (o.hole > 0.01 && o.hole < r) m = T(m.subtract(T(T(W.Manifold.cylinder(h + 1, o.hole, o.hole, segs(o.hole, fine))).translate([0, 0, 0.01]))));
      return { solid: m };
    }
    case 'mesh': {
      const data = ctx.meshes?.get(o.src);
      if (!data?.solid) return null;
      return { solid: data.solid };
    }
    default:
      return null;
  }
}

// One solid per object, kept between evaluations while its shape stays the same.
const cache = new Map(); // object id → { key, solid, extras, origID }
const owners = new Map(); // manifold original ID → object id

const GEOM_KEYS = ['type', 'size', 'round', 'corner', 'r', 'r2', 'h', 'pts', 'holes', 'path', 'closed', 't', 'openings', 'w', 'd', 'style', 'pitch', 'over', 'thick', 'hole', 'src', 'shell'];
const shapeKey = (o, fine) => JSON.stringify([fine, ...GEOM_KEYS.map((k) => o[k])]);

function leaf(o, ctx) {
  const key = shapeKey(o, ctx.fine);
  const hit = cache.get(o.id);
  if (hit && hit.key === key) return hit;
  if (hit) dropCached(o.id);
  const before = garbage.length;
  let built = null;
  try { built = buildSolid(o, ctx); } catch (err) { console.warn(txt('Form konnte nicht gebaut werden'), o.type, err); }
  let entry = { key, solid: null, extras: [], origID: 0 };
  if (built?.solid && !built.solid.isEmpty()) {
    const solid = built.solid.asOriginal();
    entry = { key, solid, extras: built.extras || [], origID: solid.originalID() };
    owners.set(entry.origID, o.id);
  }
  // What the entry keeps must survive the sweep: take it out of the garbage list.
  const kept = new Set([entry.solid, ...entry.extras.map((e) => e.solid)].filter(Boolean));
  if (o.type === 'mesh') kept.delete(built?.solid); // mesh solids belong to the mesh store
  garbage = garbage.filter((g, i) => i < before || !kept.has(g));
  cache.set(o.id, entry);
  return entry;
}

function dropCached(id) {
  const c = cache.get(id);
  if (!c) return;
  owners.delete(c.origID);
  if (c.solid && c.solid !== undefined) try { c.solid.delete(); } catch { /* */ }
  for (const e of c.extras) try { e.solid.delete(); } catch { /* */ }
  cache.delete(id);
}

/** Forget cached solids of objects that are gone. */
export function pruneCache(model) {
  const alive = new Set(model.objects.map((o) => o.id));
  for (const id of [...cache.keys()]) if (!alive.has(id)) dropCached(id);
}

// ---------------------------------------------------------------- the whole model

function toArrays(m, matrix = null) {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const n = mesh.vertProperties.length / np;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let p = [mesh.vertProperties[i * np], mesh.vertProperties[i * np + 1], mesh.vertProperties[i * np + 2]];
    if (matrix) p = applyMat4(matrix, p);
    pos[i * 3] = p[0]; pos[i * 3 + 1] = p[1]; pos[i * 3 + 2] = p[2];
  }
  return { mesh, pos, tri: new Uint32Array(mesh.triVerts) };
}

/**
 * Evaluate the model. Returns plain arrays (nothing to free):
 *   solid:  { pos, tri, owner (per triangle: index into ids, -1 unknown), back (per triangle: 1 =
 *             surface made by a cut) } — the joined, cut solid of everything visible
 *   ids:    object ids for owner indices
 *   ghosts: [{ id, pos, tri }] the cut parts themselves, in world space (shown faintly)
 *   flats:  [{ id, pos, tri, color, kind }] sketches and rooms, flat
 *   extras: [{ id, pos, tri, color, opacity }] glass
 *   loose:  [{ id, pos, tri, color }] imported meshes that are not closed solids (shown, not cut)
 *   bbox:   { min, max } or null
 */
export function evaluate(model, { hiddenStoreys = new Set(), skip = new Set(), meshes = null } = {}) {
  if (!W) throw new Error(txt('Geometrie noch nicht geladen'));
  const ctx = { fine: model.kind !== 'arch', meshes };
  const ghosts = [], flats = [], extras = [], loose = [];
  const keep = new Set();
  for (const c of cache.values()) { if (c.solid) keep.add(c.solid); for (const e of c.extras) keep.add(e.solid); }
  if (meshes) for (const m of meshes.values()) if (m.solid) keep.add(m.solid);

  function group(parent, world) {
    const adds = [], cuts = [];
    for (const o of childrenOf(model, parent)) {
      if (skip.has(o.id) || isHidden(model, o, hiddenStoreys)) continue;
      const local = localMatrix(o);
      const wm = mulMat4(world, local);
      let m = null;
      if (o.type === 'group') {
        m = group(o.id, wm);
        if (m) m = T(m.transform(local));
      } else if (isFlat(o)) {
        flats.push(flat(o, wm));
        continue;
      } else {
        const c = leaf(o, ctx);
        if (o.type === 'mesh' && !c.solid) {
          const data = meshes?.get(o.src);
          if (data) loose.push({ id: o.id, pos: transformPos(data.pos, wm), tri: data.tri, color: o.color });
          continue;
        }
        if (!c.solid) continue;
        m = T(c.solid.transform(local));
        for (const e of c.extras) if (o.op !== 'cut') { const a = toArrays(e.solid, wm); extras.push({ id: o.id, pos: a.pos, tri: a.tri, color: e.color, opacity: e.opacity }); }
      }
      if (!m || m.isEmpty()) continue;
      if (o.op === 'cut') {
        cuts.push(m);
        const a = toArrays(m, world);
        ghosts.push({ id: o.id, pos: a.pos, tri: a.tri });
      } else adds.push(m);
    }
    if (!adds.length) return null;
    let r = adds.length === 1 ? adds[0] : T(W.Manifold.union(adds));
    if (cuts.length) r = T(r.subtract(cuts.length === 1 ? cuts[0] : T(W.Manifold.union(cuts))));
    return r;
  }

  let result;
  try {
    const top = group(null, mat4());
    result = { solid: empty(), ids: [], ghosts, flats, extras, loose, bbox: null, volume: 0 };
    if (top && !top.isEmpty()) {
      const { mesh, pos, tri } = toArrays(top);
      const ntri = tri.length / 3;
      const owner = new Int32Array(ntri).fill(-1), back = new Uint8Array(ntri);
      const ids = [], index = new Map();
      for (let run = 0; run < mesh.runOriginalID.length; run++) {
        const objId = owners.get(mesh.runOriginalID[run]);
        let k = -1;
        if (objId) { k = index.get(objId); if (k === undefined) { k = ids.length; ids.push(objId); index.set(objId, k); } }
        const isBack = mesh.runFlags?.length ? mesh.runFlags[run] & 1 : 0;
        for (let t = mesh.runIndex[run] / 3; t < mesh.runIndex[run + 1] / 3; t++) { owner[t] = k; back[t] = isBack; }
      }
      const bb = top.boundingBox();
      result = { solid: { pos, tri, owner, back }, ids, ghosts, flats, extras, loose, bbox: { min: [...bb.min], max: [...bb.max] }, volume: top.volume() };
    }
  } finally {
    sweep(keep);
  }
  // The box around flat parts and loose meshes too.
  for (const f of [...flats, ...loose]) result.bbox = growBox(result.bbox, f.pos);
  return result;
}

const empty = () => ({ pos: new Float32Array(0), tri: new Uint32Array(0), owner: new Int32Array(0), back: new Uint8Array(0) });

function growBox(bb, pos) {
  if (!pos.length) return bb;
  const b = bb ? { min: [...bb.min], max: [...bb.max] } : { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { b.min[k] = Math.min(b.min[k], pos[i + k]); b.max[k] = Math.max(b.max[k], pos[i + k]); }
  return b;
}

function transformPos(pos, m) {
  const out = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) { const p = applyMat4(m, [pos[i], pos[i + 1], pos[i + 2]]); out[i] = p[0]; out[i + 1] = p[1]; out[i + 2] = p[2]; }
  return out;
}

/** Flat things: rooms, and rectangles, circles and outlines not pulled up yet (sketches). */
export const isFlat = (o) => o.type === 'room'
  || (o.type === 'extrude' && !(Math.abs(o.h) > 0.001))
  || (o.type === 'box' && !(Math.abs(o.size[2]) > 0.001))
  || (o.type === 'cyl' && !(Math.abs(o.h) > 0.001));

function flatContours(o) {
  if (o.type === 'box') {
    const [x0, x1] = [Math.min(0, o.size[0]), Math.max(0, o.size[0])], [y0, y1] = [Math.min(0, o.size[1]), Math.max(0, o.size[1])];
    return [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];
  }
  if (o.type === 'cyl') {
    const n = segs(o.r, true), r = Math.abs(o.r);
    return [Array.from({ length: n }, (_, i) => [Math.cos((i / n) * 2 * Math.PI) * r, Math.sin((i / n) * 2 * Math.PI) * r])];
  }
  return [o.pts, ...(o.holes || [])];
}

/** A sketch or room as flat triangles in world space. */
function flat(o, wm) {
  const contours = flatContours(o);
  let tris = [];
  try { tris = W.triangulate(contours.map((c) => (polyArea(c) < 0 ? c : c))); } catch { tris = []; }
  const all = contours.flat();
  const pos = new Float32Array(all.length * 3);
  all.forEach((p, i) => { const q = applyMat4(wm, [p[0], p[1], 0]); pos.set(q, i * 3); });
  return { id: o.id, pos, tri: new Uint32Array(tris.flat()), color: o.color, kind: o.type, outline: contours.map((c) => c.map((p) => applyMat4(wm, [p[0], p[1], 0]))) };
}

// ---------------------------------------------------------------- one object alone (properties, export of a part)

/** Volume (mm³) and surface (mm²) of one object's own solid, before cuts by others. */
export function objectStats(model, id, meshes) {
  const o = byId(model, id);
  if (!o || !W) return null;
  const c = leaf(o, { fine: model.kind !== 'arch', meshes });
  sweep(new Set());
  if (!c.solid) return null;
  const s = o.scl ? Math.abs(o.scl[0] * o.scl[1] * o.scl[2]) : 1;
  return { volume: c.solid.volume() * s, area: c.solid.surfaceArea() };
}

/**
 * The model as separate printable parts: every visible top-level part (or group) that adds, with the
 * top-level cuts taken away. [{ id, name, color, pos, tri }] in world space.
 */
export function exportParts(model, { hiddenStoreys = new Set(), meshes = null } = {}) {
  const parts = [];
  for (const o of childrenOf(model, null)) {
    if (o.op === 'cut' || isHidden(model, o, hiddenStoreys) || o.type === 'room') continue;
    const others = new Set(childrenOf(model, null).filter((x) => x.id !== o.id && x.op !== 'cut').map((x) => x.id));
    const r = evaluate(model, { hiddenStoreys, skip: others, meshes });
    if (!r.solid.tri.length) continue;
    parts.push({ id: o.id, name: o.name || txt('Teil'), color: o.color || '#cccccc', pos: r.solid.pos, tri: r.solid.tri });
  }
  return parts;
}

// ---------------------------------------------------------------- slices for floor plans

/**
 * The outline where a horizontal plane at height z cuts the model ([[[x, y] …] …], even-odd), and
 * the outline of everything between z0 and z (seen from above), for floor plans.
 */
export function planAt(model, z, z0, { hiddenStoreys = new Set(), meshes = null } = {}) {
  const ctx = { fine: model.kind !== 'arch', meshes };
  const keep = new Set();
  for (const c of cache.values()) { if (c.solid) keep.add(c.solid); for (const e of c.extras) keep.add(e.solid); }
  if (meshes) for (const m of meshes.values()) if (m.solid) keep.add(m.solid);
  const parts = [];
  const group = (parent) => {
    const adds = [], cuts = [];
    for (const o of childrenOf(model, parent)) {
      if (isHidden(model, o, hiddenStoreys) || o.type === 'room') continue;
      let m = null;
      if (o.type === 'group') { m = group(o.id); if (m) m = T(m.transform(localMatrix(o))); }
      else { const c = leaf(o, ctx); if (c.solid) m = T(c.solid.transform(localMatrix(o))); }
      if (!m || m.isEmpty()) continue;
      (o.op === 'cut' ? cuts : adds).push(m);
    }
    if (!adds.length) return null;
    let r = adds.length === 1 ? adds[0] : T(W.Manifold.union(adds));
    if (cuts.length) r = T(r.subtract(T(W.Manifold.union(cuts))));
    return r;
  };
  try {
    const top = group(null);
    if (!top) return { cut: [], below: [] };
    const cut = T(top.slice(z)).toPolygons().map((p) => p.map((q) => [q[0], q[1]]));
    // What lies between the floor and the cut, projected down: trim above z and below z0.
    const between = T(T(top.trimByPlane([0, 0, -1], -z)).trimByPlane([0, 0, 1], z0 + 1));
    const below = between.isEmpty() ? [] : T(between.project()).toPolygons().map((p) => p.map((q) => [q[0], q[1]]));
    parts.push(top);
    return { cut, below };
  } finally {
    sweep(keep);
  }
}

// ---------------------------------------------------------------- imported meshes

/** Positions and triangles → { pos, tri, solid? }: solid when the mesh is closed (manifold). */
export function meshData(pos, tri) {
  let solid = null;
  try {
    const mesh = new W.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: new Uint32Array(tri) });
    mesh.merge();
    const m = new W.Manifold(mesh);
    if (m.status() === 'NoError' && !m.isEmpty()) solid = m.asOriginal();
    else m.delete();
  } catch { solid = null; }
  return { pos, tri, solid };
}
