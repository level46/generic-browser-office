/**
 * Drawings on paper: floor plans (a horizontal cut through a storey, walls filled, what lies below
 * as thin lines, door swings, windows, rooms with their areas, dimensions) and technical views
 * (front, side, top, isometric) with hidden lines removed. Output as SVG or PDF, true to scale.
 *
 * A drawing is a list of primitives in paper millimetres (origin top left):
 *   { t: 'line', a, b, w, color?, dash? }  { t: 'poly', pts, fill?, stroke?, w }  { t: 'text', p, text, size, anchor?, bold? }
 */
import { txt } from '../../shared/lang.js';
import { v3, applyMat4, worldMatrix, polyArea } from './model.js';
import { featureEdges, silhouetteEdges, adjacency } from './faces.js';
import { placeOpening, roomArea } from './arch.js';
import { formatLength, formatArea } from './units.js';

export const PAPERS = { a4: [297, 210], a3: [420, 297] };
const SCALES = [1000, 500, 200, 100, 50, 25, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1];
const scaleText = (k) => (k >= 1 ? `1:${k}` : `${Math.round(1 / k)}:1`);

export const VIEWS = {
  top: { name: txt('Draufsicht'), f: [0, 0, -1], u: [0, 1, 0] },
  front: { name: txt('Vorderansicht'), f: [0, 1, 0], u: [0, 0, 1] },
  back: { name: txt('Rückansicht'), f: [0, -1, 0], u: [0, 0, 1] },
  right: { name: txt('Seitenansicht rechts'), f: [-1, 0, 0], u: [0, 0, 1] },
  left: { name: txt('Seitenansicht links'), f: [1, 0, 0], u: [0, 0, 1] },
  iso: { name: txt('Isometrie'), f: v3.norm([-1, 1, -1]), u: null },
};
function basis(view) {
  const f = view.f;
  const r = v3.norm(v3.cross(f, view.u || [0, 0, 1]));
  const u = view.u || v3.cross(r, f);
  return { r, u, f };
}

// ---------------------------------------------------------------- hidden line removal

/** Visible parts of the solid's edges seen along view (2D segments in model mm, y up). */
export function visibleEdges(solid, viewName, res = 1800) {
  const b = basis(VIEWS[viewName]);
  const { pos, tri } = solid;
  const n = pos.length / 3;
  const P = new Float64Array(n * 3);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, minD = Infinity, maxD = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const x = v3.dot(p, b.r), y = v3.dot(p, b.u), d = v3.dot(p, b.f);
    P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = d;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); minD = Math.min(minD, d); maxD = Math.max(maxD, d);
  }
  if (!n) return { segs: [], box: null };
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const px = span / res;
  const W = Math.ceil((maxX - minX) / px) + 3, H = Math.ceil((maxY - minY) / px) + 3;
  const zb = new Float32Array(W * H).fill(Infinity);
  const X = (x) => (x - minX) / px + 1, Y = (y) => (y - minY) / px + 1;
  for (let t = 0; t < tri.length; t += 3) {
    const ia = tri[t] * 3, ib = tri[t + 1] * 3, ic = tri[t + 2] * 3;
    const ax = X(P[ia]), ay = Y(P[ia + 1]), bx = X(P[ib]), by = Y(P[ib + 1]), cx = X(P[ic]), cy = Y(P[ic + 1]);
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const qx = x + 0.5, qy = y + 0.5;
        const w0 = ((bx - qx) * (cy - qy) - (by - qy) * (cx - qx)) / area;
        const w1 = ((cx - qx) * (ay - qy) - (cy - qy) * (ax - qx)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        const d = w0 * P[ia + 2] + w1 * P[ib + 2] + w2 * P[ic + 2];
        const k = y * W + x;
        if (d < zb[k]) zb[k] = d;
      }
    }
  }
  const adj = adjacency(tri);
  const lines = [featureEdges(solid, 20, adj), silhouetteEdges(solid, b.f, adj)];
  const tol = (maxD - minD) * 0.003 + px * 3;
  const segs = [];
  const seen = new Set();
  for (const e of lines) {
    for (let i = 0; i < e.length; i += 6) {
      const a = [e[i], e[i + 1], e[i + 2]], c = [e[i + 3], e[i + 4], e[i + 5]];
      const key = [a, c].map((p) => p.map((x) => Math.round(x * 1000)).join(',')).sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      const A = [v3.dot(a, b.r), v3.dot(a, b.u), v3.dot(a, b.f)], C = [v3.dot(c, b.r), v3.dot(c, b.u), v3.dot(c, b.f)];
      const lenPx = Math.hypot(X(C[0]) - X(A[0]), Y(C[1]) - Y(A[1]));
      if (lenPx < 0.3) continue;
      const steps = Math.max(2, Math.ceil(lenPx));
      let run = null;
      const push = () => { if (run && run.t1 > run.t0) segs.push([lerp2(A, C, run.t0), lerp2(A, C, run.t1)]); run = null; };
      for (let s = 0; s <= steps; s++) {
        const tt = s / steps;
        const x = Math.floor(X(A[0] + (C[0] - A[0]) * tt)), y = Math.floor(Y(A[1] + (C[1] - A[1]) * tt));
        const d = A[2] + (C[2] - A[2]) * tt;
        let zmin = Infinity;
        for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const xx = x + ox, yy = y + oy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) zmin = Math.min(zmin, zb[yy * W + xx]); }
        const vis = d <= zmin + tol;
        if (vis) { if (!run) run = { t0: tt, t1: tt }; else run.t1 = tt; } else push();
      }
      push();
    }
  }
  return { segs, box: { min: [minX, minY], max: [maxX, maxY] } };
}
const lerp2 = (a, c, t) => [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];

// ---------------------------------------------------------------- layout

function pickScale(w, h, paperW, paperH, preferred) {
  if (preferred) return preferred;
  // The biggest drawing that fits: the smallest scale number first.
  for (const k of [...SCALES].reverse()) if (w / k <= paperW && h / k <= paperH) return k;
  return SCALES[0];
}

function frame(out, paper, title, sub, scale, date) {
  const [W, H] = paper;
  out.push({ t: 'poly', pts: [[8, 8], [W - 8, 8], [W - 8, H - 8], [8, H - 8]], stroke: '#000', w: 0.5, closed: true });
  const bx = W - 98, by = H - 26;
  out.push({ t: 'poly', pts: [[bx, by], [W - 8, by], [W - 8, H - 8], [bx, H - 8]], stroke: '#000', w: 0.35, closed: true });
  out.push({ t: 'line', a: [bx, by + 9], b: [W - 8, by + 9], w: 0.25 });
  out.push({ t: 'text', p: [bx + 3, by + 6.4], text: title, size: 4.2, bold: true });
  out.push({ t: 'text', p: [bx + 3, by + 12.6], text: sub, size: 2.8 });
  out.push({ t: 'text', p: [bx + 3, by + 16.2], text: txt`Maßstab ${scaleText(scale)} · ${date}`, size: 2.5 });
}

/** A dimension line from a to b (paper mm) drawn at offset `off` (paper mm, perpendicular). */
function dimension(out, a, b, offset, text, arch) {
  const d = v3.norm([b[0] - a[0], b[1] - a[1], 0]);
  const n = [-d[1], d[0]];
  const A = [a[0] + n[0] * offset, a[1] + n[1] * offset], B = [b[0] + n[0] * offset, b[1] + n[1] * offset];
  const ext = Math.sign(offset) || 1;
  out.push({ t: 'line', a: [a[0] + n[0] * ext * 1, a[1] + n[1] * ext * 1], b: [A[0] + n[0] * ext * 1.5, A[1] + n[1] * ext * 1.5], w: 0.18 });
  out.push({ t: 'line', a: [b[0] + n[0] * ext * 1, b[1] + n[1] * ext * 1], b: [B[0] + n[0] * ext * 1.5, B[1] + n[1] * ext * 1.5], w: 0.18 });
  out.push({ t: 'line', a: A, b: B, w: 0.25 });
  for (const [p, s] of [[A, 1], [B, -1]]) {
    if (arch) out.push({ t: 'line', a: [p[0] - (d[0] + n[0]) * 1.1, p[1] - (d[1] + n[1]) * 1.1], b: [p[0] + (d[0] + n[0]) * 1.1, p[1] + (d[1] + n[1]) * 1.1], w: 0.35 });
    else out.push({ t: 'poly', pts: [p, [p[0] + d[0] * s * 2.5 + n[0] * 0.8, p[1] + d[1] * s * 2.5 + n[1] * 0.8], [p[0] + d[0] * s * 2.5 - n[0] * 0.8, p[1] + d[1] * s * 2.5 - n[1] * 0.8]], fill: '#000', closed: true });
  }
  // The text sits beside the line, on the side of the measured thing.
  const mid = [(A[0] + B[0]) / 2 - n[0] * 2 * ext, (A[1] + B[1]) / 2 - n[1] * 2 * ext];
  let ang = (Math.atan2(d[1], d[0]) * 180) / Math.PI;
  if (ang > 90.01 || ang < -89.99) ang += 180;
  out.push({ t: 'text', p: mid, text, size: 2.5, anchor: 'middle', rot: ang, middle: true });
}

// ---------------------------------------------------------------- views

/**
 * Technical views of the solid on one sheet: { prims, paper, scale }. views: names from VIEWS,
 * laid out front | right over top (first-angle would be the European habit: top under front).
 */
export function viewsSheet(result, model, { views = ['front', 'right', 'top', 'iso'], paper = 'a4', scale = null, title = txt('Modell'), date = '' } = {}) {
  const [W, H] = PAPERS[paper];
  const solid = result.solid;
  const data = views.map((v) => ({ v, ...visibleEdges(solid, v) })).filter((d) => d.box);
  const prims = [];
  if (!data.length) { frame(prims, [W, H], title, txt('Leeres Modell'), 1, date); return { prims, paper: [W, H], scale: 1 }; }
  // A 2×2 grid; scale so each view fits its cell (with room for dimensions).
  const cols = data.length > 1 ? 2 : 1, rows = Math.ceil(data.length / cols);
  const cellW = (W - 30) / cols, cellH = (H - 50) / rows;
  const fitW = Math.max(...data.map((d) => d.box.max[0] - d.box.min[0])), fitH = Math.max(...data.map((d) => d.box.max[1] - d.box.min[1]));
  const k = pickScale(fitW, fitH, cellW - 24, cellH - 22, scale);
  const unit = model.unit;
  data.forEach((d, i) => {
    const cx = 15 + (i % cols) * cellW + cellW / 2, cy = 14 + Math.floor(i / cols) * cellH + cellH / 2;
    const bw = (d.box.max[0] - d.box.min[0]) / k, bh = (d.box.max[1] - d.box.min[1]) / k;
    const ox = cx - bw / 2, oy = cy + bh / 2;
    const map = (p) => [ox + (p[0] - d.box.min[0]) / k, oy - (p[1] - d.box.min[1]) / k];
    for (const [a, b] of d.segs) prims.push({ t: 'line', a: map(a), b: map(b), w: 0.35 });
    prims.push({ t: 'text', p: [cx, cy - bh / 2 - (d.v === 'iso' ? 4 : 10)], text: VIEWS[d.v].name, size: 3, anchor: 'middle', bold: true });
    if (d.v !== 'iso') {
      dimension(prims, [ox, oy], [ox + bw, oy], 6, formatLength(d.box.max[0] - d.box.min[0], unit), model.kind === 'arch');
      dimension(prims, [ox, oy - bh], [ox, oy], 6, formatLength(d.box.max[1] - d.box.min[1], unit), model.kind === 'arch');
    }
  });
  frame(prims, [W, H], title, txt`Ansichten · Maße in ${unit}`, k, date);
  return { prims, paper: [W, H], scale: k };
}

// ---------------------------------------------------------------- floor plan

/**
 * A floor plan of one storey: plan = geom.planAt(model, z + cutHeight, z); rooms and doors come
 * from the model. Returns { prims, paper, scale }.
 */
export function planSheet(plan, model, storey, { paper = 'a4', scale = null, title = txt('Grundriss'), date = '', hiddenStoreys = new Set() } = {}) {
  const [W, H] = PAPERS[paper];
  const prims = [];
  const pts = [...plan.cut.flat(), ...plan.below.flat()];
  const rooms = model.objects.filter((o) => o.type === 'room' && (!storey || o.storey === storey.id || !o.storey) && !hiddenStoreys.has(o.storey));
  const roomPolys = rooms.map((r) => ({ r, pts: r.pts.map((p) => applyMat4(worldMatrix(model, r.id), [p[0], p[1], 0]).slice(0, 2)) }));
  for (const rp of roomPolys) pts.push(...rp.pts);
  if (!pts.length) { frame(prims, [W, H], title, storey ? storey.name : txt('Grundriss'), 100, date); prims.push({ t: 'text', p: [W / 2, H / 2], text: txt('In diesem Stockwerk ist nichts geschnitten.'), size: 4, anchor: 'middle' }); return { prims, paper: [W, H], scale: 100 }; }
  const min = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))];
  const max = [Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
  const k = pickScale(max[0] - min[0], max[1] - min[1], W - 60, H - 70, scale);
  const bw = (max[0] - min[0]) / k, bh = (max[1] - min[1]) / k;
  const ox = (W - bw) / 2, oy = (H - 30 + bh) / 2;
  const map = (p) => [ox + (p[0] - min[0]) / k, oy - (p[1] - min[1]) / k];
  const unit = model.unit;
  // Rooms first (light fill), then what lies below, then the cut walls on top.
  for (const { r, pts: rp } of roomPolys) prims.push({ t: 'poly', pts: rp.map(map), fill: '#f6efd9', w: 0, closed: true });
  for (const poly of plan.below) prims.push({ t: 'poly', pts: poly.map(map), stroke: '#555', w: 0.18, closed: true });
  const cutPath = plan.cut.map((poly) => poly.map(map));
  if (cutPath.length) prims.push({ t: 'poly', paths: cutPath, fill: '#3a3a3a', stroke: '#000', w: 0.35, closed: true, evenOdd: true });
  // Doors swing, windows show their glass.
  for (const w of model.objects.filter((o) => o.type === 'wall' && (!storey || o.storey === storey.id || !o.storey))) {
    const wm = worldMatrix(model, w.id);
    for (const op of w.openings || []) {
      const p = placeOpening(w.path, w.closed, op);
      if (!p) continue;
      const d = p.dir, n = [-d[1], d[0]];
      const at = (x, y) => map(applyMat4(wm, [p.center[0] + d[0] * x + n[0] * y, p.center[1] + d[1] * x + n[1] * y, 0]));
      if (op.kind === 'door') {
        const hinge = [-p.w / 2, w.t / 2], r = p.w;
        const arc = [];
        for (let i = 0; i <= 16; i++) { const a = (i / 16) * (Math.PI / 2); arc.push(at(hinge[0] + Math.cos(a) * r, hinge[1] + Math.sin(a) * r)); }
        prims.push({ t: 'poly', pts: arc, stroke: '#000', w: 0.18 });
        prims.push({ t: 'line', a: at(hinge[0], hinge[1]), b: at(hinge[0], hinge[1] + r), w: 0.35 });
      } else {
        prims.push({ t: 'line', a: at(-p.w / 2, -w.t / 6), b: at(p.w / 2, -w.t / 6), w: 0.18 });
        prims.push({ t: 'line', a: at(-p.w / 2, w.t / 6), b: at(p.w / 2, w.t / 6), w: 0.18 });
        prims.push({ t: 'line', a: at(-p.w / 2, -w.t / 2), b: at(-p.w / 2, w.t / 2), w: 0.18 });
        prims.push({ t: 'line', a: at(p.w / 2, -w.t / 2), b: at(p.w / 2, w.t / 2), w: 0.18 });
      }
    }
  }
  for (const { r, pts: rp } of roomPolys) {
    const c = centroid(rp);
    const q = map(c);
    prims.push({ t: 'text', p: [q[0], q[1] - 1], text: r.name || txt('Raum'), size: 3, anchor: 'middle', bold: true });
    prims.push({ t: 'text', p: [q[0], q[1] + 3.2], text: formatArea(roomArea(rp), 'm'), size: 2.6, anchor: 'middle' });
  }
  // Overall dimensions, and the model's own dimension lines that lie flat.
  dimension(prims, map([min[0], min[1]]), map([max[0], min[1]]), 10, formatLength(max[0] - min[0], unit), true);
  dimension(prims, map([min[0], max[1]]), map([min[0], min[1]]), 10, formatLength(max[1] - min[1], unit), true);
  for (const dm of model.dims) {
    if (Math.abs(dm.a[2] - dm.b[2]) > 1 || Math.abs(dm.off[2]) > 1) continue;
    const a = map(dm.a), b = map(dm.b), off = [dm.off[0] / k, -dm.off[1] / k];
    const dd = v3.norm([b[0] - a[0], b[1] - a[1], 0]);
    const side = -dd[1] * off[0] + dd[0] * off[1];
    dimension(prims, a, b, side, formatLength(v3.dist(dm.a, dm.b), unit), true);
  }
  frame(prims, [W, H], title, storey ? txt`Grundriss ${storey.name}` : txt('Grundriss'), k, date);
  // North arrow (the +Y axis is north).
  const na = [W - 22, 22];
  prims.push({ t: 'poly', pts: [[na[0], na[1] - 7], [na[0] + 3, na[1] + 4], [na[0], na[1] + 2], [na[0] - 3, na[1] + 4]], fill: '#000', closed: true });
  prims.push({ t: 'text', p: [na[0], na[1] - 9], text: 'N', size: 3.2, anchor: 'middle', bold: true });
  return { prims, paper: [W, H], scale: k };
}

function centroid(pts) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const c = p[0] * q[1] - q[0] * p[1];
    a += c; cx += (p[0] + q[0]) * c; cy += (p[1] + q[1]) * c;
  }
  if (Math.abs(a) < 1e-9) return pts[0];
  return [cx / (3 * a), cy / (3 * a)];
}

// ---------------------------------------------------------------- output

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const f2 = (n) => +n.toFixed(3);

export function toSVG({ prims, paper }) {
  const [W, H] = paper;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}" font-family="Helvetica, Arial, sans-serif">`, `<rect width="${W}" height="${H}" fill="#fff"/>`];
  for (const p of prims) {
    if (p.t === 'line') out.push(`<line x1="${f2(p.a[0])}" y1="${f2(p.a[1])}" x2="${f2(p.b[0])}" y2="${f2(p.b[1])}" stroke="${p.color || '#000'}" stroke-width="${p.w}" stroke-linecap="round"${p.dash ? ` stroke-dasharray="${p.dash}"` : ''}/>`);
    else if (p.t === 'poly') {
      const paths = p.paths || [p.pts];
      const d = paths.map((pts) => `M${pts.map((q) => `${f2(q[0])} ${f2(q[1])}`).join('L')}${p.closed ? 'Z' : ''}`).join('');
      out.push(`<path d="${d}" fill="${p.fill || 'none'}"${p.evenOdd ? ' fill-rule="evenodd"' : ''} stroke="${p.stroke || 'none'}" stroke-width="${p.w || 0}" stroke-linejoin="round"/>`);
    } else if (p.t === 'text') {
      const rot = p.rot ? ` transform="rotate(${f2(-p.rot)} ${f2(p.p[0])} ${f2(p.p[1])})"` : '';
      out.push(`<text x="${f2(p.p[0])}" y="${f2(p.p[1])}" font-size="${p.size}" text-anchor="${p.anchor || 'start'}"${p.middle ? ' dominant-baseline="central"' : ''}${p.bold ? ' font-weight="bold"' : ''}${rot}>${esc(p.text)}</text>`);
    }
  }
  out.push('</svg>');
  return out.join('\n');
}

/** A one-page PDF of the drawing, vector lines and Helvetica text. */
export function toPDF(sheets) {
  sheets = Array.isArray(sheets) ? sheets : [sheets];
  const K = 72 / 25.4;
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add(null), pages = add(null);
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const { prims, paper } of sheets) {
    const [W, H] = paper;
    const X = (x) => f2(x * K), Y = (y) => f2((H - y) * K);
    const c = ['1 J 1 j'];
    for (const p of prims) {
      if (p.t === 'line') c.push(`${f2(p.w * K)} w ${p.dash ? '[3 2] 0 d' : '[] 0 d'} ${X(p.a[0])} ${Y(p.a[1])} m ${X(p.b[0])} ${Y(p.b[1])} l S`);
      else if (p.t === 'poly') {
        const paths = p.paths || [p.pts];
        const path = paths.map((pts) => `${pts.map((q, i) => `${X(q[0])} ${Y(q[1])} ${i ? 'l' : 'm'}`).join(' ')}${p.closed ? ' h' : ''}`).join(' ');
        const fill = p.fill ? hexRgb(p.fill) : null;
        const stroke = p.stroke && p.w ? hexRgb(p.stroke) : null;
        let op = fill && stroke ? (p.evenOdd ? 'B*' : 'B') : fill ? (p.evenOdd ? 'f*' : 'f') : stroke ? 'S' : 'n';
        c.push(`${fill ? `${fill} rg ` : ''}${stroke ? `${stroke} RG ${f2(p.w * K)} w ` : ''}[] 0 d ${path} ${op} 0 0 0 rg 0 0 0 RG`);
      } else if (p.t === 'text') {
        const size = p.size * K;
        const w = textWidth(p.text, p.bold) * size;
        const dx = p.anchor === 'middle' ? -w / 2 : p.anchor === 'end' ? -w : 0;
        const a = ((p.rot || 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
        const dy = p.middle ? -size * 0.35 : 0;
        const x = p.p[0] * K, y = (H - p.p[1]) * K;
        c.push(`BT /${p.bold ? 'F2' : 'F1'} ${f2(size)} Tf ${f2(cos)} ${f2(sin)} ${f2(-sin)} ${f2(cos)} ${f2(x + dx * cos - dy * sin)} ${f2(y + dx * sin + dy * cos)} Tm (${pdfText(p.text)}) Tj ET`);
      }
    }
    const stream = c.join('\n');
    const content = add(`<< /Length ${latin1(stream).length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${f2(W * K)} ${f2(H * K)}] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  objs[pages - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(latin1(out).length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = latin1(out).length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return latin1(out);
}

function latin1(s) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[i] = c < 256 ? c : c === 0x2013 ? 0x96 : c === 0x2014 ? 0x97 : c === 0x20ac ? 0x80 : c === 0x2022 ? 0x95 : 0x3f; }
  return b;
}
const pdfText = (s) => String(s).replace(/[\\()]/g, (c) => `\\${c}`).replace(/[\u00b7]/g, '\u00b7');
const hexRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => f2(v / 255)).join(' '); };
/** Rough Helvetica widths (em) so centred text lands in the middle. */
function textWidth(s, bold) {
  let w = 0;
  for (const ch of s) w += /[il.,:;'|!]/.test(ch) ? 0.28 : /[mwMW]/.test(ch) ? 0.83 : /[A-ZÄÖÜ]/.test(ch) ? 0.68 : /[0-9]/.test(ch) ? 0.556 : ch === ' ' ? 0.278 : 0.53;
  return w * (bold ? 1.05 : 1);
}
