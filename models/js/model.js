/**
 * The model document: what is stored and what undo keeps. A model is a flat list of
 * objects with a `parent` (a group) and a transform; geom.js turns it into solids. World axes are
 * Z up (red X, green Y, blue Z, like SketchUp); all lengths in millimetres.
 *
 *   { v: 1, unit: 'mm'|'cm'|'m', kind: 'arch'|'mech', grid, storeys: [{ id, name, z, h }],
 *     objects: [{ id, type, name, parent, op: 'add'|'cut', color, pos, rot (quaternion), scl?,
 *                 hidden?, locked?, storey?, …type parameters }],
 *     dims: [{ id, a, b, off }], view?, thumb? }
 *
 * Within a group (or the model itself), the "add" parts are joined and then the "cut" parts are
 * taken away from them, so a cut only reaches its own group.
 */
import { txt } from '../../shared/lang.js';


// ---------------------------------------------------------------- small vector and quaternion maths

export const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};

export const Q_ID = [0, 0, 0, 1];

export const quat = {
  mul(a, b) {
    const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
    return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
  },
  axisAngle(axis, deg) {
    const [x, y, z] = v3.norm(axis), h = (deg * Math.PI) / 360, s = Math.sin(h);
    return [x * s, y * s, z * s, Math.cos(h)];
  },
  rotate(q, v) {
    const [x, y, z, w] = q;
    const ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
    return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
  },
  conj: (q) => [-q[0], -q[1], -q[2], q[3]],
  norm(q) { const l = Math.hypot(...q) || 1; return q.map((c) => c / l); },
  /** The rotation taking local X, Y, Z to the (orthonormal) world axes u, v, n. */
  fromBasis(u, v, n) {
    const [m00, m10, m20] = u, [m01, m11, m21] = v, [m02, m12, m22] = n;
    const tr = m00 + m11 + m22;
    let q;
    if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]; }
    else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
    else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]; }
    else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]; }
    return quat.norm(q);
  },
  /** Euler angles in degrees, applied X then Y then Z (as three.js 'XYZ'). */
  fromEuler([ax, ay, az]) {
    return quat.mul(quat.mul(quat.axisAngle([1, 0, 0], ax), quat.axisAngle([0, 1, 0], ay)), quat.axisAngle([0, 0, 1], az));
  },
  toEuler(q) {
    const m = mat3(q);
    const clamp = (x) => Math.max(-1, Math.min(1, x));
    const deg = (r) => (r * 180) / Math.PI;
    const y = Math.asin(clamp(m[2]));
    let x, z;
    if (Math.abs(m[2]) < 0.9999999) { x = Math.atan2(-m[5], m[8]); z = Math.atan2(-m[1], m[0]); }
    else { x = Math.atan2(m[7], m[4]); z = 0; }
    return [deg(x), deg(y), deg(z)].map((d) => Math.round(d * 1000) / 1000 + 0);
  },
};

/** Row-major 3×3 rotation matrix of q: [m00 m01 m02 m10 …]. */
export function mat3([x, y, z, w]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

/** Column-major 4×4 matrix (as manifold and three.js want) for position, rotation and scale. */
export function mat4(pos = [0, 0, 0], rot = Q_ID, scl = [1, 1, 1]) {
  const r = mat3(rot);
  return [
    r[0] * scl[0], r[3] * scl[0], r[6] * scl[0], 0,
    r[1] * scl[1], r[4] * scl[1], r[7] * scl[1], 0,
    r[2] * scl[2], r[5] * scl[2], r[8] * scl[2], 0,
    pos[0], pos[1], pos[2], 1,
  ];
}

export function mulMat4(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
export const applyMat4 = (m, p) => [
  m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
  m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
  m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];
export function invertMat4(m) {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  const d = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * d, (a02 * b10 - a01 * b11 - a03 * b09) * d, (a31 * b05 - a32 * b04 + a33 * b03) * d, (a22 * b04 - a21 * b05 - a23 * b03) * d,
    (a12 * b08 - a10 * b11 - a13 * b07) * d, (a00 * b11 - a02 * b08 + a03 * b07) * d, (a32 * b02 - a30 * b05 - a33 * b01) * d, (a20 * b05 - a22 * b02 + a23 * b01) * d,
    (a10 * b10 - a11 * b08 + a13 * b06) * d, (a01 * b08 - a00 * b10 - a03 * b06) * d, (a30 * b04 - a31 * b02 + a33 * b00) * d, (a21 * b02 - a20 * b04 - a23 * b00) * d,
    (a11 * b07 - a10 * b09 - a12 * b06) * d, (a00 * b09 - a01 * b07 + a02 * b06) * d, (a31 * b01 - a30 * b03 - a32 * b00) * d, (a20 * b03 - a21 * b01 + a22 * b00) * d,
  ];
}

// ---------------------------------------------------------------- 2D polygons

export function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}
export const ccw = (pts) => (polyArea(pts) < 0 ? [...pts].reverse() : pts);

// ---------------------------------------------------------------- documents

let seq = 0;
export const uid = () => `${Date.now().toString(36)}${(seq++ % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`;

export const COLORS = {
  wall: '#ece8df', slab: '#d5ccbe', roof: '#a5533f', glass: '#9ec9e6', room: '#f2e7c9',
  part: '#d9dee5', cut: '#ff8a65', wood: '#c9a27a', metal: '#b8c0c8', green: '#9cc59a', dark: '#4a4f57',
};

/** A new, empty model. arch: a house in metres with a ground floor; mech: a part in millimetres. */
export function newModel(kind = 'mech') {
  if (kind === 'arch') {
    return { v: 1, unit: 'm', kind, grid: 50, storeys: [{ id: 'eg', name: txt('Erdgeschoss'), z: 0, h: 2750 }], objects: [], dims: [] };
  }
  return { v: 1, unit: 'mm', kind, grid: 1, storeys: [], objects: [], dims: [] };
}

const DEFAULTS = {
  box: { size: [100, 100, 100], round: 0, corner: 0 },
  cyl: { r: 50, h: 100 },
  sphere: { r: 50 },
  extrude: { pts: [[0, 0], [100, 0], [100, 100], [0, 100]], holes: [], h: 100, corner: 0 },
  wall: { path: [[0, 0], [4000, 0]], closed: false, t: 240, h: 2500, openings: [] },
  roof: { w: 8000, d: 6000, style: 'gable', pitch: 35, over: 400, thick: 220 },
  boss: { r: 3.5, hole: 1.25, h: 6 },
  room: { pts: [[0, 0], [4000, 0], [4000, 3000], [0, 3000]] },
  group: {},
  mesh: {},
};
const NAMES = {
  box: txt('Quader'), cyl: txt('Zylinder'), sphere: txt('Kugel'), extrude: txt('Körper'), wall: txt('Wand'), roof: txt('Dach'),
  boss: txt('Schraubdom'), mesh: txt('Importiert'), group: txt('Gruppe'), room: txt('Raum'),
};
export const typeName = (t) => NAMES[t] || t;

export function makeObject(type, props = {}) {
  const o = { id: uid(), type, name: NAMES[type] || type, parent: null, op: 'add', pos: [0, 0, 0], rot: [...Q_ID], ...structuredClone(DEFAULTS[type] || {}), ...props };
  if (!o.color && type !== 'group') o.color = type === 'wall' ? COLORS.wall : type === 'roof' ? COLORS.roof : type === 'room' ? COLORS.room : COLORS.part;
  return o;
}

export const byId = (model, id) => model.objects.find((o) => o.id === id) || null;
export const childrenOf = (model, parent) => model.objects.filter((o) => (o.parent ?? null) === (parent ?? null));

export function descendants(model, id) {
  const out = [];
  const walk = (p) => { for (const c of childrenOf(model, p)) { out.push(c); if (c.type === 'group') walk(c.id); } };
  walk(id);
  return out;
}

/** The chain of groups from the top down to (not including) object id. */
export function ancestors(model, id) {
  const out = [];
  let o = byId(model, id);
  while (o?.parent) { o = byId(model, o.parent); if (o) out.unshift(o); }
  return out;
}

export const localMatrix = (o) => mat4(o.pos, o.rot, o.scl || [1, 1, 1]);

/** Local → world matrix of object id (its groups' transforms included). */
export function worldMatrix(model, id) {
  let m = localMatrix(byId(model, id));
  for (let p = byId(model, id)?.parent; p; p = byId(model, p)?.parent) m = mulMat4(localMatrix(byId(model, p)), m);
  return m;
}
/** World matrix of the space an object's position lives in (its parent group's). */
export function parentMatrix(model, id) {
  const p = byId(model, id)?.parent;
  return p ? worldMatrix(model, p) : mat4();
}

/** Is the object (or a group above it) hidden, or on a hidden storey? */
export function isHidden(model, o, hiddenStoreys = new Set()) {
  for (let x = o; x; x = x.parent ? byId(model, x.parent) : null) {
    if (x.hidden) return true;
    if (x.storey && hiddenStoreys.has(x.storey)) return true;
  }
  return false;
}

/** Copies of objects (with their group contents), with new ids, under the same parents. */
export function cloneObjects(model, ids) {
  const map = new Map();
  const out = [];
  const take = (o, parent) => {
    const c = structuredClone(o);
    c.id = uid();
    c.parent = parent;
    if (c.openings) c.openings = c.openings.map((w) => ({ ...w, id: uid() }));
    map.set(o.id, c.id);
    out.push(c);
    if (o.type === 'group') for (const k of childrenOf(model, o.id)) take(k, c.id);
  };
  for (const id of ids) { const o = byId(model, id); if (o) take(o, o.parent ?? null); }
  return out;
}

/** Remove objects and everything in removed groups. */
export function removeObjects(model, ids) {
  const gone = new Set();
  for (const id of ids) { gone.add(id); for (const d of descendants(model, id)) gone.add(d.id); }
  model.objects = model.objects.filter((o) => !gone.has(o.id));
  return gone;
}

/** Height of storey id (or 0): where walls and floors of that storey start. */
export const storeyZ = (model, id) => model.storeys.find((s) => s.id === id)?.z ?? 0;
