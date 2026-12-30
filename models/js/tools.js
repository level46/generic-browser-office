/**
 * The tools. Each gets pointer events in screen pixels ({ sx, sy, shift, ctrl, alt, button,
 * touch }) and changes the model through `app.commit` (with undo) or shows a live preview with
 * `app.live`. Typed values (the "Maße" box, like SketchUp's VCB) go to `vcb(text)`.
 *
 * Drawing works on a plane: the face under the first click, or the ground of the active storey.
 * Rectangles become boxes, circles cylinders and outlines extrusions, all flat at first; push/pull
 * gives them height, and pushing into a solid cuts a hole.
 */
import { txt, DEC } from '../../shared/lang.js';
import { makeObject, byId, quat, v3, Q_ID, worldMatrix, invertMat4, applyMat4, cloneObjects, removeObjects, descendants, childrenOf, COLORS, uid, polyArea } from './model.js';
import { planeBasis } from './faces.js';
import { projectOnPath, placeOpening, roomArea } from './arch.js';
import { snap, AXIS_COLORS } from './snap.js';
import { el, select } from '../../tables/js/ui.js';

// ---------------------------------------------------------------- placement helpers

/** World rotation of an object (its groups' rotations included; scale ignored). */
export function worldRot(model, id) {
  let q = [...Q_ID];
  for (let o = byId(model, id); o; o = o.parent ? byId(model, o.parent) : null) q = quat.mul(o.rot, q);
  return q;
}
const parentWorldRot = (model, parent) => (parent ? worldRot(model, parent) : [...Q_ID]);
const parentWorldMat = (model, parent) => (parent ? worldMatrix(model, parent) : null);

/** A world position and rotation → position and rotation inside group `parent`. */
export function toParent(model, parent, pos, rot) {
  const pm = parentWorldMat(model, parent);
  if (!pm) return { pos, rot };
  return { pos: applyMat4(invertMat4(pm), pos), rot: quat.norm(quat.mul(quat.conj(parentWorldRot(model, parent)), rot)) };
}
/** A world direction → the same direction in group `parent`'s axes. */
const dirToParent = (model, parent, d) => (parent ? quat.rotate(quat.conj(parentWorldRot(model, parent)), d) : d);
/** World position of an object's own origin. */
const worldOrigin = (model, id) => applyMat4(worldMatrix(model, id), [0, 0, 0]);

/** The face frame under a pick: { o, n, u, v, onFace, host }. Ground of the storey otherwise. */
function frameAt(app, s) {
  const h = s.hit;
  if (h && (h.kind === 'solid' || h.kind === 'loose')) {
    const n = v3.norm(h.normal);
    const { u, v } = planeBasis(n);
    return { o: s.p, n, u, v, onFace: true, host: h.id };
  }
  if (h && h.kind === 'flat') {
    const q = worldRot(app.model, h.id);
    const n = quat.rotate(q, [0, 0, 1]);
    return { o: s.p, n, u: quat.rotate(q, [1, 0, 0]), v: quat.rotate(q, [0, 1, 0]), onFace: true, host: h.id };
  }
  return { o: s.p, n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], onFace: false, host: null };
}
const groundPlane = (app) => ({ o: [0, 0, app.storeyZ()], n: [0, 0, 1] });
const onPlaneOf = (f, p) => v3.sub(p, v3.scale(f.n, v3.dot(v3.sub(p, f.o), f.n)));
const to2 = (f, p) => { const d = v3.sub(p, f.o); return [v3.dot(d, f.u), v3.dot(d, f.v)]; };
const from2 = (f, x, y) => v3.add(f.o, v3.add(v3.scale(f.u, x), v3.scale(f.v, y)));

/** The object of the current editing context that contains `id` (a group's member selects the group). */
export function contextObject(app, id) {
  let o = byId(app.model, id);
  while (o && (o.parent ?? null) !== (app.ctx ?? null)) o = o.parent ? byId(app.model, o.parent) : null;
  return o?.id ?? null;
}

const circlePts = (r, n = 48) => Array.from({ length: n }, (_, i) => [Math.cos((i / n) * 2 * Math.PI) * r, Math.sin((i / n) * 2 * Math.PI) * r]);

/** Preview outline of a closed 2D polygon on frame f. */
function loopLines(f, pts, color = 0x1d2024) {
  const lines = [];
  for (let i = 0; i < pts.length; i++) lines.push([from2(f, ...pts[i]), from2(f, ...pts[(i + 1) % pts.length]), color]);
  return lines;
}
function loopFace(f, pts, color = 0x5aa0ff, opacity = 0.3) {
  const pos = pts.flatMap((p) => from2(f, ...p));
  const tri = [];
  for (let i = 1; i < pts.length - 1; i++) tri.push(0, i, i + 1);
  return { pos, tri, color, opacity };
}

/** Numbers for the options bar, in the model's unit. */
function lengthInput(app, key, label, { min = 0 } = {}) {
  const inp = el('input', { class: 'num', value: app.fmt(app.settings[key], false), 'aria-label': label });
  inp.addEventListener('change', () => {
    const v = app.parse(inp.value);
    if (Number.isFinite(v) && v >= min) { app.settings[key] = v; app.saveSettings(); }
    inp.value = app.fmt(app.settings[key], false);
  });
  return el('label', { class: 'opt' }, el('span', {}, label), inp, el('span', { class: 'unit' }, app.model.unit));
}
function numberInput(app, key, label, unit = '') {
  const inp = el('input', { class: 'num', value: String(app.settings[key]).replace('.', DEC), 'aria-label': label });
  inp.addEventListener('change', () => {
    const v = Number(inp.value.replace(',', '.'));
    if (Number.isFinite(v)) { app.settings[key] = v; app.saveSettings(); }
    inp.value = String(app.settings[key]).replace('.', DEC);
  });
  return el('label', { class: 'opt' }, el('span', {}, label), inp, unit ? el('span', { class: 'unit' }, unit) : null);
}
function choice(app, key, label, options) {
  const s = select({ 'aria-label': label }, options, app.settings[key]);
  s.addEventListener('change', () => { app.settings[key] = s.value; app.saveSettings(); });
  return el('label', { class: 'opt' }, el('span', {}, label), s);
}
function checkbox(app, key, label) {
  const c = el('input', { type: 'checkbox', checked: !!app.settings[key] });
  c.addEventListener('change', () => { app.settings[key] = c.checked; app.saveSettings(); });
  return el('label', { class: 'opt check' }, c, el('span', {}, label));
}

// ---------------------------------------------------------------- the tools

export function createTools(app) {
  const view = app.view;
  const S = (e, opts = {}) => snap(view, e.sx, e.sy, { grid: app.model.grid, lock: app.lock, ...opts });
  /** Show the snap point and its label, and the line from the anchor. */
  function showSnap(s, extra = {}) {
    const lines = [...(extra.lines || [])];
    const points = [...(extra.points || [])];
    if (s?.p) {
      points.push([s.p, s.color ?? 0x111111]);
      if (extra.anchor) lines.push([extra.anchor, s.p, s.kind === 'axis' ? s.color : 0x111111]);
    }
    view.drawOverlay({ lines, points, faces: extra.faces || [], meshes: extra.meshes || [] });
    app.snapLabel(s?.label || '', s ? view.toScreen(s.p || [0, 0, 0]) : null);
  }
  const clear = () => { view.clearOverlay(); view.highlightFace(null); app.snapLabel(''); };

  const tools = {};

  // ---- select
  tools.select = {
    label: txt('Auswählen'), key: ' ', icon: 'select', group: 'base',
    hint: txt('Klicken wählt aus, Umschalt fügt hinzu. Doppelklick öffnet eine Gruppe. Ziehen über leerer Fläche: Rahmen (Maus) oder drehen (Finger). Die Griffe am Ausgewählten ändern die Größe: an den Seiten in eine Richtung, an den Ecken in alle (Strg: von der Mitte aus).'),
    start() { this.showHandles(); },
    stop() { this.size = null; this.lastSize = null; view.setHandles([]); app.stage().dataset.handle = ''; },
    cancel() { if (this.size) { this.size = null; app.endLive(); this.showHandles(); } },

    // ---- resize handles: the middle of each side and the corners of the selection's box
    handles() {
      const ids = [...app.sel];
      const bb = ids.length ? app.boxOf(ids) : null;
      if (!bb) return [];
      const size = bb.max.map((v, i) => v - bb.min[i]);
      const flat = size.map((v) => v < 1e-6);
      const pick = [(k) => bb.min[k], (k) => (bb.min[k] + bb.max[k]) / 2, (k) => bb.max[k]];
      const out = [];
      const seen = new Set();
      for (const a of [0, 1, 2]) for (const b of [0, 1, 2]) for (const c of [0, 1, 2]) {
        const idx = [a, b, c];
        const mids = idx.filter((v) => v === 1).length;
        if (mids !== 0 && mids !== 2) continue;
        if (mids === 2) {
          const axis = idx.findIndex((v) => v !== 1);
          if (flat[axis]) continue;
          out.push({ p: idx.map((v, k) => pick[v](k)), axis, side: idx[axis] === 2 ? 1 : -1, bb, size });
        } else {
          const p = idx.map((v, k) => pick[v](k));
          const key = p.map((v) => v.toFixed(6)).join();
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ p, corner: idx.map((v) => (v === 2 ? 1 : -1)), bb, size });
        }
      }
      return out;
    },
    showHandles(active = null) {
      if (app.currentToolId?.() !== 'select' || this.size && !active) return;
      this.list = this.size ? [] : this.handles();
      view.setHandles(active ? [{ p: active, on: true }] : () => this.visible().map((h) => ({ p: h.p, corner: !!h.corner })));
    },
    /** The handles that are not crowded: a side that looks thin on screen keeps only its far handles. */
    visible() {
      const list = this.list || [];
      if (!list.length) return list;
      const { bb } = list[0];
      const c = bb.min.map((v, i) => (v + bb.max[i]) / 2);
      const thin = [0, 1, 2].map((k) => {
        const a = [...c], b = [...c]; a[k] = bb.min[k]; b[k] = bb.max[k];
        const sa = view.toScreen(a), sb = view.toScreen(b);
        return Math.hypot(sa.x - sb.x, sa.y - sb.y) < 24;
      });
      return list.filter((h) => (h.corner ? h.corner.every((s, k) => !thin[k] || s > 0) : !(thin[h.axis] && h.side < 0)));
    },
    handleAt(e) {
      const list = this.visible();
      if (!list.length) return null;
      const r = e.touch ? 22 : 9;
      let best = null, bd = r;
      for (const h of list) {
        const s = view.toScreen(h.p);
        if (s.behind) continue;
        const d = Math.hypot(s.x - e.sx, s.y - e.sy);
        // Sides win over corners at the same distance; a nearer handle wins.
        if (d < bd || (d === bd && !h.corner)) { bd = d; best = h; }
      }
      return best;
    },
    cursorFor(h) {
      if (!h) return '';
      const a = view.toScreen(h.p);
      if (h.corner) {
        const c = h.bb.min.map((v, i) => (v + h.bb.max[i]) / 2), b = view.toScreen(c);
        return (a.x - b.x) * (a.y - b.y) > 0 ? 'nwse' : 'nesw';
      }
      const dir = [0, 0, 0]; dir[h.axis] = 1;
      const b = view.toScreen(v3.add(h.p, dir));
      return Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? 'ew' : 'ns';
    },
    /** The scale factors and fixed point for a handle dragged to (sx, sy). */
    resizeTo(h, e) {
      const { bb, size } = h;
      const unit = app.model.kind === 'arch' ? 10 : 0.5;
      const round = (v) => Math.max(unit, Math.round(v / unit) * unit);
      const centre = bb.min.map((v, i) => (v + bb.max[i]) / 2);
      if (!h.corner) {
        const k = h.axis;
        const fromMid = e.ctrl;
        const anchor = [...centre];
        anchor[k] = fromMid ? centre[k] : h.side > 0 ? bb.min[k] : bb.max[k];
        const dir = [0, 0, 0]; dir[k] = 1;
        const p = view.onLine(e.sx, e.sy, h.p, dir);
        let len = (p[k] - anchor[k]) * h.side * (fromMid ? 2 : 1);
        len = round(len);
        const f = [1, 1, 1]; f[k] = len / size[k];
        const shown = size.map((v, i) => v * f[i]);
        return { anchor, f, shown, label: `${[txt('Breite'), txt('Tiefe'), txt('Höhe')][k]} ${app.fmt(len)}` };
      }
      const anchor = e.ctrl ? centre : centre.map((c, i) => (h.corner[i] > 0 ? bb.min[i] : bb.max[i]));
      const diag = v3.sub(h.p, anchor);
      const n = v3.norm(v3.sub(view.eye.toArray(), h.p));
      const p = view.onPlane(e.sx, e.sy, h.p, n) || h.p;
      let k = v3.dot(v3.sub(p, anchor), diag) / Math.max(v3.dot(diag, diag), 1e-12);
      // Round so the longest side gets a round length.
      const big = Math.max(...size);
      k = round(big * k) / big;
      return { anchor, f: [k, k, k], shown: size.map((v) => v * k), label: `${size.map((v) => app.fmt(v * k, false)).join(' × ')} ${app.model.unit}` };
    },
    /** Scale the objects and turn the scale into real sizes where the shape allows it. */
    applySize(m, ids, anchor, f) {
      const before = new Map(ids.map((id) => [id, byId(m, id)?.scl]));
      tools.scale.apply(m, { ids, c: anchor, f });
      for (const id of ids) {
        const o = byId(m, id);
        if (!o?.scl || before.get(id)) continue;
        const [a, b, c] = o.scl;
        const r6 = (v) => Math.round(v * 1e6) / 1e6;
        if (o.type === 'box') { o.size = o.size.map((v, i) => r6(v * o.scl[i])); delete o.scl; }
        else if (o.type === 'cyl' && Math.abs(a - b) < 1e-9) { o.r = r6(o.r * a); if (o.r2 != null) o.r2 = r6(o.r2 * a); o.h = r6(o.h * c); delete o.scl; }
        else if (o.type === 'sphere' && Math.abs(a - b) < 1e-9 && Math.abs(a - c) < 1e-9) { o.r = r6(o.r * a); delete o.scl; }
        else if (o.type === 'extrude') { o.pts = o.pts.map(([x, y]) => [r6(x * a), r6(y * b)]); if (o.holes) o.holes = o.holes.map((hl) => hl.map(([x, y]) => [r6(x * a), r6(y * b)])); o.h = r6(o.h * c); delete o.scl; }
        o.pos = o.pos.map((v) => Math.round(v * 1e6) / 1e6);
      }
    },
    vcb(text) {
      // After dragging a handle, a typed length sets that side exactly (several: x;y;z).
      const last = this.lastSize;
      const ids = [...app.sel];
      if (!last || !ids.length || last.ids.join() !== ids.join()) return false;
      const bb = app.boxOf(ids);
      if (!bb) return false;
      const size = bb.max.map((v, i) => v - bb.min[i]);
      const vals = text.split(/[;×]|\s+x\s+/i).map((s) => app.parse(s.trim())).filter((v) => Number.isFinite(v));
      if (!vals.length || vals.some((v) => v <= 0)) return false;
      let f;
      if (last.axis != null && vals.length === 1) { f = [1, 1, 1]; f[last.axis] = vals[0] / size[last.axis]; }
      else if (vals.length === 1) { const k = vals[0] / Math.max(...size); f = [k, k, k]; }
      else f = [0, 1, 2].map((i) => (vals[i] && size[i] > 1e-9 ? vals[i] / size[i] : 1));
      const centre = bb.min.map((v, i) => (v + bb.max[i]) / 2);
      const anchor = last.axis != null ? centre.map((c, i) => (i === last.axis ? (last.side > 0 ? bb.min[i] : bb.max[i]) : c)) : last.corner ? centre.map((c, i) => (last.corner[i] > 0 ? bb.min[i] : bb.max[i])) : centre;
      app.commit(txt('Größe'), (m) => this.applySize(m, ids, anchor, f));
      return true;
    },

    down(e) {
      const hd = this.handleAt(e);
      if (hd) {
        this.size = { h: hd, ids: [...app.sel], r: null };
        this.showHandles(hd.p);
        return;
      }
      const h = view.pick(e.sx, e.sy, { ghosts: true });
      this.drag = { sx: e.sx, sy: e.sy, hit: h, moved: false };
    },
    move(e) {
      if (this.size) {
        const st = this.size;
        st.r = this.resizeTo(st.h, e);
        const { ids } = st, { anchor, f } = st.r;
        app.live((m) => this.applySize(m, ids, anchor, f));
        const at = anchor.map((a, i) => a + (st.h.p[i] - a) * f[i]);
        this.showHandles(at);
        app.vcb(txt('Größe'), st.r.label);
        return;
      }
      const st = this.drag;
      if (!st || !e.pressed) {
        // Hover: the cursor shows a handle.
        app.stage().dataset.handle = e.touch ? '' : this.cursorFor(this.handleAt(e));
        return;
      }
      const d = Math.hypot(e.sx - st.sx, e.sy - st.sy);
      if (d > 4) st.moved = true;
      if (!st.moved) return;
      if (e.touch || st.hit) {
        if (!st.orbit) st.orbit = { x: st.sx, y: st.sy };
        view.orbit(e.sx - st.orbit.x, e.sy - st.orbit.y);
        st.orbit = { x: e.sx, y: e.sy };
        return;
      }
      app.rubberBand(st.sx, st.sy, e.sx, e.sy);
    },
    up(e) {
      if (this.size) {
        const st = this.size;
        this.size = null;
        app.endLive();
        const changed = st.r && st.r.f.some((x) => Math.abs(x - 1) > 1e-9);
        if (changed) {
          const { anchor, f } = st.r;
          app.commit(txt('Größe'), (m) => this.applySize(m, st.ids, anchor, f));
          this.lastSize = { ids: st.ids, axis: st.h.axis, side: st.h.side, corner: st.h.corner };
          app.vcb(txt('Größe'), `${st.r.shown.map((v) => app.fmt(v, false)).join(' × ')} ${app.model.unit}`);
        }
        this.showHandles();
        return;
      }
      const st = this.drag;
      this.drag = null;
      if (!st) return;
      if (st.moved && !st.hit && !e.touch && !st.orbit) {
        app.rubberBand(null);
        app.selectInRect(st.sx, st.sy, e.sx, e.sy, e.shift);
        return;
      }
      if (st.moved) return;
      const id = st.hit?.id ? contextObject(app, st.hit.id) : null;
      if (st.hit?.id && !id && app.ctx) { app.exitGroup(); return; }
      if (e.shift || e.ctrl) {
        const next = new Set(app.sel);
        if (id) { if (next.has(id)) next.delete(id); else next.add(id); }
        app.setSelection(next);
      } else app.setSelection(id ? [id] : []);
      // A dimension line under the cursor.
      if (!id) { const dim = app.dimAt(e.sx, e.sy); if (dim) app.selectDim(dim); }
    },
    dbl(e) {
      const h = view.pick(e.sx, e.sy, { ghosts: true });
      const id = h?.id ? contextObject(app, h.id) : null;
      const o = id && byId(app.model, id);
      if (o?.type === 'group') app.enterGroup(o.id);
      else if (!h && app.ctx) app.exitGroup();
    },
  };

  // ---- orbit and pan (for touch, and for those who like a tool)
  tools.orbit = {
    label: txt('Drehen'), key: 'o', icon: 'orbit', group: 'view', hint: txt('Ziehen dreht die Ansicht um die Mitte.'),
    down(e) { this.last = { x: e.sx, y: e.sy }; this.pivot = view.pickPoint(e.sx, e.sy); },
    move(e) { if (!e.pressed || !this.last) return; view.orbitAround(this.pivot, e.sx - this.last.x, e.sy - this.last.y); this.last = { x: e.sx, y: e.sy }; },
    up() { this.last = null; },
  };
  tools.pan = {
    label: txt('Verschieben (Ansicht)'), key: 'h', icon: 'pan', group: 'view', hint: txt('Ziehen verschiebt die Ansicht.'),
    down(e) { this.last = { x: e.sx, y: e.sy }; },
    move(e) { if (!e.pressed || !this.last) return; view.pan(e.sx - this.last.x, e.sy - this.last.y); this.last = { x: e.sx, y: e.sy }; },
    up() { this.last = null; },
  };

  // ---- rectangle → flat box
  tools.rect = {
    label: txt('Rechteck'), key: 'r', icon: 'rect', group: 'draw',
    hint: txt('Erste Ecke klicken, dann die zweite – oder Maße eintippen (z. B. 120;80). Auf einer Fläche gezeichnet, liegt es auf ihr.'),
    start() { this.st = null; },
    stop() { this.st = null; clear(); },
    cancel() { this.st = null; clear(); },
    down(e) {
      if (!this.st) {
        const s = S(e, { plane: groundPlane(app) });
        if (!s.p) return;
        this.st = { f: frameAt(app, s), a: s.p };
        return;
      }
      this.finish();
    },
    move(e) {
      if (!this.st) { showSnap(S(e, { plane: groundPlane(app) })); return; }
      const f = this.st.f;
      const s = S(e, { plane: { o: f.o, n: f.n }, faces: false });
      if (!s.p) return;
      const [x, y] = to2(f, onPlaneOf(f, s.p));
      this.st.b = [x, y];
      const pts = [[0, 0], [x, 0], [x, y], [0, y]];
      showSnap(s, { lines: loopLines(f, pts), faces: [loopFace(f, pts)] });
      app.vcb(txt('Maße'), `${app.fmt(Math.abs(x), false)}; ${app.fmt(Math.abs(y), false)}`);
    },
    vcb(text) {
      if (!this.st) return false;
      const [w, h] = app.parseList(text);
      if (!(w > 0 && h > 0)) return false;
      const b = this.st.b || [1, 1];
      this.st.b = [Math.sign(b[0] || 1) * w, Math.sign(b[1] || 1) * h];
      this.finish();
      return true;
    },
    finish() {
      const { f, b } = this.st;
      if (!b || Math.abs(b[0]) < 0.01 || Math.abs(b[1]) < 0.01) return;
      this.st = null;
      clear();
      app.addFlat('box', f, Math.min(0, b[0]), Math.min(0, b[1]), { size: [Math.abs(b[0]), Math.abs(b[1]), 0] });
    },
  };

  // ---- circle → flat cylinder
  tools.circle = {
    label: txt('Kreis'), key: 'c', icon: 'circle', group: 'draw', hint: txt('Mittelpunkt klicken, dann den Radius – oder ihn eintippen.'),
    start() { this.st = null; }, stop() { this.st = null; clear(); }, cancel() { this.st = null; clear(); },
    down(e) {
      if (!this.st) { const s = S(e, { plane: groundPlane(app) }); if (s.p) this.st = { f: frameAt(app, s), c: s.p, r: 0 }; return; }
      this.finish();
    },
    move(e) {
      if (!this.st) { showSnap(S(e, { plane: groundPlane(app) })); return; }
      const f = this.st.f;
      const s = S(e, { plane: { o: f.o, n: f.n }, faces: false, anchor: this.st.c });
      if (!s.p) return;
      const r = v3.dist(onPlaneOf(f, s.p), f.o);
      this.st.r = r;
      const pts = circlePts(r);
      showSnap(s, { lines: loopLines(f, pts), faces: [loopFace(f, pts)], anchor: this.st.c });
      app.vcb('Radius', app.fmt(r, false));
    },
    vcb(text) { if (!this.st) return false; const r = app.parse(text); if (!(r > 0)) return false; this.st.r = r; this.finish(); return true; },
    finish() {
      const { f, r } = this.st;
      if (!(r > 0.01)) return;
      this.st = null;
      clear();
      app.addFlat('cyl', f, 0, 0, { r, h: 0 });
    },
  };

  // ---- line / outline → flat extrusion
  tools.line = {
    label: txt('Linie / Umriss'), key: 'l', icon: 'line', group: 'draw',
    hint: txt('Punkte klicken; auf den ersten Punkt klicken oder Enter schließt den Umriss. Länge eintippen setzt die nächste Strecke.'),
    start() { this.st = null; }, stop() { this.st = null; clear(); }, cancel() { this.st = null; clear(); },
    down(e) {
      const s = this.st ? S(e, { plane: { o: this.st.f.o, n: this.st.f.n }, faces: false, anchor: this.last(), points: this.st.pts.map((p) => from2(this.st.f, ...p)) }) : S(e, { plane: groundPlane(app) });
      if (!s.p) return;
      if (!this.st) { this.st = { f: frameAt(app, s), pts: [[0, 0]] }; return; }
      const p2 = to2(this.st.f, onPlaneOf(this.st.f, s.p));
      if (this.st.pts.length >= 3 && Math.hypot(p2[0], p2[1]) < 1e-6 + (s.kind === 'end' ? 1e-3 : 0)) return this.finish();
      if (s.kind === 'end' && this.st.pts.length >= 3 && v3.dist(s.p, this.st.f.o) < 1e-3) return this.finish();
      this.st.pts.push(p2);
    },
    last() { const st = this.st; return st ? from2(st.f, ...st.pts[st.pts.length - 1]) : null; },
    move(e) {
      if (!this.st) { showSnap(S(e, { plane: groundPlane(app) })); return; }
      const f = this.st.f;
      const s = S(e, { plane: { o: f.o, n: f.n }, faces: false, anchor: this.last(), points: this.st.pts.map((p) => from2(f, ...p)) });
      if (!s.p) return;
      this.cur = to2(f, onPlaneOf(f, s.p));
      const pts = [...this.st.pts, this.cur];
      const lines = [];
      for (let i = 0; i < pts.length - 1; i++) lines.push([from2(f, ...pts[i]), from2(f, ...pts[i + 1])]);
      showSnap(s, { lines });
      const l = this.st.pts[this.st.pts.length - 1];
      app.vcb(txt('Länge'), app.fmt(Math.hypot(this.cur[0] - l[0], this.cur[1] - l[1]), false));
    },
    vcb(text) {
      if (!this.st || !this.cur) return false;
      const len = app.parse(text);
      if (!(len > 0)) return false;
      const l = this.st.pts[this.st.pts.length - 1];
      const d = [this.cur[0] - l[0], this.cur[1] - l[1]];
      const k = len / (Math.hypot(...d) || 1);
      this.st.pts.push([l[0] + d[0] * k, l[1] + d[1] * k]);
      return true;
    },
    keydown(ev) { if (ev.key === 'Enter' && this.st?.pts.length >= 3) { this.finish(); return true; } return false; },
    finish() {
      const { f, pts } = this.st;
      this.st = null;
      clear();
      if (pts.length < 3 || Math.abs(polyArea(pts)) < 1e-3) return;
      app.addFlat('extrude', f, 0, 0, { pts: polyArea(pts) < 0 ? [...pts].reverse() : pts, holes: [], h: 0 });
    },
  };

  // ---- push/pull
  tools.push = {
    label: txt('Drücken/Ziehen'), key: 'p', icon: 'push', group: 'draw',
    hint: txt('Eine Fläche anklicken und ziehen. Hineindrücken schneidet ein Loch. Abstand eintippen, z. B. 20 oder 2,5m.'),
    start() { this.st = null; }, stop() { this.cancel(); },
    cancel() { if (this.st) app.endLive(); this.st = null; clear(); },
    hoverFace(e) {
      const h = view.pick(e.sx, e.sy, { ghosts: view.showCuts });
      if (h?.kind === 'solid') { const r = app.region(h.tri); view.highlightFace(r?.tris); return { h, r }; }
      view.highlightFace(null);
      return h?.kind === 'flat' ? { h, r: null } : null;
    },
    down(e) {
      if (this.st) { this.commit(); return; }
      const got = this.hoverFace(e);
      if (!got) return;
      const { h, r } = got;
      const target = h.id ? byId(app.model, h.id) : null;
      if (h.kind === 'flat' && target) {
        const n = quat.rotate(worldRot(app.model, target.id), [0, 0, 1]);
        this.st = { mode: 'flat', id: target.id, n, p0: h.point, d: 0, sx: e.sx, sy: e.sy };
      } else if (r) {
        this.st = { mode: 'face', id: target?.id || null, n: r.normal, p0: h.point, region: r, back: !!h.back, d: 0, sx: e.sx, sy: e.sy };
      }
      app.vcb(txt('Abstand'), app.fmt(0, false));
    },
    move(e) {
      if (!this.st) { this.hoverFace(e); return; }
      const st = this.st;
      let q = view.onLine(e.sx, e.sy, st.p0, st.n);
      // Snap the height to a corner elsewhere (SketchUp-style inference), else to the grid.
      const s = snap(view, e.sx, e.sy, { faces: false });
      let d = v3.dot(v3.sub(q, st.p0), st.n);
      if (s.kind === 'end' || s.kind === 'mid') d = v3.dot(v3.sub(s.p, st.p0), st.n);
      else if (app.model.grid > 0) d = Math.round(d / app.model.grid) * app.model.grid;
      st.d = d;
      if (Math.hypot(e.sx - st.sx, e.sy - st.sy) > 4) st.dragged = true;
      this.preview();
      app.vcb(txt('Abstand'), app.fmt(d, false));
      view.drawOverlay({ lines: [[st.p0, v3.add(st.p0, v3.scale(st.n, d)), 0xc026d3, true]], points: s.kind === 'end' || s.kind === 'mid' ? [[s.p, 0x2f9e44]] : [] });
    },
    up(e) {
      // Drag and release finishes; a click without dragging waits for a second click.
      if (this.st?.dragged && !e.touch) this.commit();
      else if (this.st?.dragged && e.touch) this.commit();
    },
    vcb(text) {
      const d = app.parse(text);
      if (!Number.isFinite(d)) return false;
      if (this.st) { this.st.d = d; this.commit(); return true; }
      // After a push/pull, typing changes it again (as in SketchUp).
      if (this.lastOp) { app.undo(); this.lastOp.d = d; this.st = this.lastOp; this.commit(); return true; }
      return false;
    },
    preview() { const st = this.st; app.live((m) => this.apply(m, st)); },
    commit() {
      const st = this.st;
      this.st = null;
      app.endLive();
      clear();
      if (!st || Math.abs(st.d) < 1e-6) return;
      let created = null;
      app.commit(txt('Drücken/Ziehen'), (m) => { created = this.apply(m, st); });
      this.lastOp = { ...st };
      if (created) app.setSelection([created]);
    },
    /** Change model m for push/pull state st; returns the id of a new object, if any. */
    apply(m, st) {
      const d = st.d;
      const o = st.id ? byId(m, st.id) : null;
      if (st.mode === 'flat' && o) {
        if (o.type === 'box') o.size[2] = d;
        else if (o.type === 'cyl') o.h = d;
        else if (o.type === 'extrude') o.h = d;
        if (o.onFace) o.op = d < 0 ? 'cut' : 'add';
        return null;
      }
      // A face of a box, cylinder, extrusion or wall: change its size where possible.
      if (o && this.resize(m, o, st)) return null;
      const r = st.region;
      if (!r?.loops.length) return null;
      const parent = o ? o.parent ?? null : app.ctx;
      const place = toParent(m, parent, r.origin, quat.fromBasis(r.u, r.v, r.normal));
      const ex = makeObject('extrude', { pts: r.loops[0], holes: r.loops.slice(1), h: d, op: d < 0 ? 'cut' : 'add', parent, pos: place.pos, rot: place.rot, color: o?.color || COLORS.part, storey: o?.storey });
      ex.name = d < 0 ? txt('Aussparung') : txt('Körper');
      m.objects.push(ex);
      return ex.id;
    },
    /** Move one face of a simple object: true when done that way. */
    resize(m, o, st) {
      if (o.scl && o.scl.some((s) => Math.abs(Math.abs(s) - 1) > 1e-9)) return false;
      const q = worldRot(m, o.id);
      // The object's own outward normal; a cut's surface is seen from the other side.
      let nl = quat.rotate(quat.conj(q), st.n);
      let dd = st.d;
      if (st.back) { nl = nl.map((x) => -x); dd = -dd; }
      const axis = nl.findIndex((x) => Math.abs(Math.abs(x) - 1) < 1e-6);
      if (axis < 0) return false;
      const sign = Math.sign(nl[axis]);
      const shift = (k) => { const dir = quat.rotate(o.rot, [0, 0, 0].map((_, i) => (i === k ? 1 : 0))); o.pos = v3.add(o.pos, v3.scale(dir, -dd)); };
      if (o.type === 'box' && o.size.every((s) => s > 0)) {
        if (o.size[axis] + dd <= 0.01) return false;
        o.size[axis] += dd;
        if (sign < 0) shift(axis);
        return true;
      }
      if ((o.type === 'cyl' || o.type === 'extrude') && axis === 2) {
        if (o.h < 0) { o.pos = v3.add(o.pos, v3.scale(quat.rotate(o.rot, [0, 0, 1]), o.h)); o.h = -o.h; }
        if (o.h + dd <= 0.01) return false;
        o.h += dd;
        if (sign < 0) shift(2);
        return true;
      }
      if (o.type === 'wall' && axis === 2 && sign > 0 && o.h + dd > 1) { o.h += dd; return true; }
      return false;
    },
  };

  // ---- move (and copy)
  tools.move = {
    label: txt('Verschieben'), key: 'm', icon: 'move', group: 'edit',
    hint: txt('Punkt anfassen, Ziel klicken. Strg/⌥ macht eine Kopie; danach „5x“ für eine Reihe oder „/5“ zum Aufteilen. Pfeiltasten sperren eine Achse.'),
    start() { this.st = null; }, stop() { this.cancel(); },
    cancel() { if (this.st) app.endLive(); this.st = null; clear(); },
    down(e) {
      if (this.st) { this.commit(); return; }
      const s = S(e);
      if (!s.p) return;
      let ids = [...app.sel];
      const id = s.hit?.id ? contextObject(app, s.hit.id) : null;
      if (id && !app.sel.has(id)) { ids = [id]; app.setSelection(ids); }
      if (!ids.length) return;
      if (ids.some((x) => byId(app.model, x)?.locked)) { app.toast(txt('Gesperrte Teile lassen sich nicht verschieben')); return; }
      this.st = { base: s.p, ids, delta: [0, 0, 0], copy: e.ctrl || e.alt, sx: e.sx, sy: e.sy };
    },
    move(e) {
      if (!this.st) { showSnap(S(e)); return; }
      const st = this.st;
      if (e.ctrl || e.alt) st.copy = true;
      const s = S(e, { anchor: st.base, faces: true });
      if (!s.p) return;
      st.delta = v3.sub(s.p, st.base);
      if (Math.hypot(e.sx - st.sx, e.sy - st.sy) > 4) st.dragged = true;
      app.live((m) => this.apply(m, st));
      showSnap(s, { anchor: st.base });
      app.vcb(st.copy ? txt('Abstand (Kopie)') : txt('Abstand'), app.fmt(v3.len(st.delta), false));
    },
    up(e) { if (this.st?.dragged) this.commit(); },
    keydown(ev) { if ((ev.key === 'Control' || ev.key === 'Alt') && this.st) { this.st.copy = !this.st.copy; app.toast(this.st.copy ? txt('Kopie') : txt('Verschieben')); return true; } return false; },
    vcb(text) {
      const t = text.trim();
      // "5x" / "/5" after a copy: a row of copies, or copies dividing the distance.
      const mx = t.match(/^(\d+)\s*[x×*]$/i) || t.match(/^[x×*]\s*(\d+)$/i), md = t.match(/^\/\s*(\d+)$/);
      if ((mx || md) && this.lastCopy) {
        const n = Number((mx || md)[1]);
        if (!(n >= 1 && n <= 500)) return false;
        const { ids, delta, made } = this.lastCopy;
        app.undo();
        const step = md ? v3.scale(delta, 1 / n) : delta;
        app.commit(md ? txt`Aufteilen /${n}` : txt`Reihe ${n}×`, (m) => {
          for (let i = 1; i <= n; i++) this.place(m, cloneObjects(m, ids), v3.scale(step, i));
        });
        this.lastCopy = { ids, delta, made };
        return true;
      }
      const vals = app.parseList(t);
      if (!vals.length || vals.some((v) => !Number.isFinite(v))) return false;
      const st = this.st || (this.lastMove && (app.undo(), this.lastMove));
      if (!st) return false;
      if (vals.length >= 2) st.delta = [vals[0], vals[1], vals[2] || 0];
      else {
        const dir = v3.len(st.delta) > 1e-9 ? v3.norm(st.delta) : [1, 0, 0];
        st.delta = v3.scale(dir, vals[0]);
      }
      this.st = st;
      this.commit();
      return true;
    },
    place(m, objs, delta) {
      for (const c of objs) {
        if (!objs.some((x) => x.id === c.parent)) c.pos = v3.add(c.pos, dirToParent(m, c.parent, delta));
        m.objects.push(c);
      }
      return objs;
    },
    apply(m, st) {
      if (st.copy) { this.place(m, cloneObjects(m, st.ids), st.delta); return; }
      for (const id of st.ids) { const o = byId(m, id); if (o) o.pos = v3.add(o.pos, dirToParent(m, o.parent, st.delta)); }
    },
    commit() {
      const st = this.st;
      this.st = null;
      app.endLive();
      clear();
      if (!st || v3.len(st.delta) < 1e-9) return;
      let made = null;
      app.commit(st.copy ? txt('Kopieren') : txt('Verschieben'), (m) => {
        if (st.copy) made = this.place(m, cloneObjects(m, st.ids), st.delta);
        else this.apply(m, st);
      });
      if (st.copy && made) {
        const tops = made.filter((c) => !made.some((x) => x.id === c.parent)).map((c) => c.id);
        app.setSelection(tops);
        this.lastCopy = { ids: st.ids, delta: st.delta, made: tops };
        this.lastMove = null;
      } else { this.lastMove = { ...st }; this.lastCopy = null; }
    },
  };

  // ---- rotate
  tools.rotate = {
    label: txt('Drehen (Objekt)'), key: 'q', icon: 'rotate', group: 'edit',
    hint: txt('Drehpunkt klicken (auf einer Fläche dreht es um deren Senkrechte), dann einen Bezugspunkt, dann den Winkel – oder ihn eintippen. Strg/⌥ dreht eine Kopie; danach „6x“ für einen Kranz.'),
    start() { this.st = null; }, stop() { this.cancel(); },
    cancel() { if (this.st) app.endLive(); this.st = null; clear(); },
    axisFor(s) {
      if (app.lock !== null && !Array.isArray(app.lock)) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]][app.lock];
      // On a face: turn around its perpendicular. On corners, edges and the ground: upright.
      if (s.hit && s.kind === 'face') return v3.norm(s.hit.normal);
      return [0, 0, 1];
    },
    down(e) {
      const st = this.st;
      if (!st) {
        const s = S(e);
        if (!s.p) return;
        let ids = [...app.sel];
        const id = s.hit?.id ? contextObject(app, s.hit.id) : null;
        if (!ids.length && id) { ids = [id]; app.setSelection(ids); }
        if (!ids.length) { app.toast(txt('Erst etwas auswählen')); return; }
        const axis = this.axisFor(s);
        this.st = { c: s.p, axis, ids, phase: 1, angle: 0, copy: e.ctrl || e.alt };
        return;
      }
      if (st.phase === 1) {
        const p = view.onPlane(e.sx, e.sy, st.c, st.axis);
        if (!p || v3.dist(p, st.c) < 1e-6) return;
        st.ref = v3.norm(v3.sub(p, st.c));
        st.phase = 2;
        return;
      }
      this.commit();
    },
    move(e) {
      const st = this.st;
      if (!st) { showSnap(S(e)); return; }
      if (e.ctrl || e.alt) st.copy = true;
      const ring = circlePts(view.dist / 14, 64);
      const { u, v } = planeBasis(st.axis);
      const f = { o: st.c, n: st.axis, u, v };
      const lines = loopLines(f, ring, 0x2f6fd3);
      const p = view.onPlane(e.sx, e.sy, st.c, st.axis);
      if (!p) return;
      if (st.phase === 1) { lines.push([st.c, p, 0x111111, true]); view.drawOverlay({ lines, points: [[st.c, 0x2f6fd3]] }); return; }
      const cur = v3.norm(v3.sub(p, st.c));
      let ang = (Math.atan2(v3.dot(v3.cross(st.ref, cur), st.axis), v3.dot(st.ref, cur)) * 180) / Math.PI;
      const near15 = Math.round(ang / 15) * 15;
      if (Math.abs(ang - near15) < 2.5) ang = near15;
      st.angle = ang;
      lines.push([st.c, v3.add(st.c, v3.scale(st.ref, view.dist / 10)), 0x111111], [st.c, p, 0xc026d3]);
      view.drawOverlay({ lines, points: [[st.c, 0x2f6fd3]] });
      app.live((m) => this.apply(m, st));
      app.vcb(txt('Winkel'), app.fmtA(ang));
    },
    vcb(text) {
      const t = text.trim();
      const mx = t.match(/^(\d+)\s*[x×*]$/i);
      if (mx && this.lastCopy) {
        const n = Number(mx[1]);
        if (!(n >= 1 && n <= 360)) return false;
        const lc = this.lastCopy;
        app.undo();
        app.commit(txt`Kranz ${n}×`, (m) => { for (let i = 1; i <= n; i++) { const c = cloneObjects(m, lc.ids); m.objects.push(...c); this.turn(m, c.filter((x) => !c.some((y) => y.id === x.parent)).map((x) => x.id), lc, lc.angle * i); } });
        return true;
      }
      const a = app.parseAngle(t);
      if (!Number.isFinite(a)) return false;
      const st = this.st?.phase === 2 ? this.st : this.lastRot ? (app.undo(), this.lastRot) : null;
      if (!st) return false;
      st.angle = a;
      this.st = st;
      this.commit();
      return true;
    },
    turn(m, ids, st, angle) {
      const R = quat.axisAngle(st.axis, angle);
      for (const id of ids) {
        const o = byId(m, id);
        if (!o) continue;
        const wo = worldOrigin(m, id);
        const np = v3.add(st.c, quat.rotate(R, v3.sub(wo, st.c)));
        const pr = parentWorldRot(m, o.parent);
        const pm = parentWorldMat(m, o.parent);
        o.pos = pm ? applyMat4(invertMat4(pm), np) : np;
        o.rot = quat.norm(quat.mul(quat.mul(quat.mul(quat.conj(pr), R), pr), o.rot));
      }
    },
    apply(m, st) {
      if (st.copy) { const c = cloneObjects(m, st.ids); m.objects.push(...c); this.turn(m, c.filter((x) => !c.some((y) => y.id === x.parent)).map((x) => x.id), st, st.angle); return; }
      this.turn(m, st.ids, st, st.angle);
    },
    commit() {
      const st = this.st;
      this.st = null;
      app.endLive();
      clear();
      if (!st || Math.abs(st.angle) < 1e-9) return;
      app.commit(st.copy ? txt('Drehen (Kopie)') : txt('Drehen'), (m) => this.apply(m, st));
      if (st.copy) { this.lastCopy = { ...st }; this.lastRot = null; } else { this.lastRot = { ...st }; this.lastCopy = null; }
    },
  };

  // ---- scale
  tools.scale = {
    label: txt('Skalieren'), key: 's', icon: 'scale', group: 'edit',
    hint: txt('Ausgewähltes anfassen und ziehen – oder einen Faktor eintippen (2 oder 0,5; je Achse 1;1;2). Ein Maß mit Einheit (z. B. 80mm) setzt die Größe.'),
    start() { this.st = null; }, stop() { this.cancel(); },
    cancel() { if (this.st) app.endLive(); this.st = null; clear(); },
    down(e) {
      if (this.st) { this.commit(); return; }
      let ids = [...app.sel];
      const h = view.pick(e.sx, e.sy);
      const id = h?.id ? contextObject(app, h.id) : null;
      if (!ids.length && id) { ids = [id]; app.setSelection(ids); }
      if (!ids.length) { app.toast(txt('Erst etwas auswählen')); return; }
      const bb = app.boxOf(ids);
      if (!bb) return;
      const c = bb.min.map((v, i) => (v + bb.max[i]) / 2);
      const n = v3.norm(v3.sub(view.eye.toArray(), c));
      const p = view.onPlane(e.sx, e.sy, c, n);
      if (!p) return;
      this.st = { ids, c, n, r0: Math.max(v3.dist(p, c), 1e-6), f: [1, 1, 1], bb };
    },
    move(e) {
      const st = this.st;
      if (!st) return;
      const p = view.onPlane(e.sx, e.sy, st.c, st.n);
      if (!p) return;
      let k = v3.dist(p, st.c) / st.r0;
      k = Math.round(k * 100) / 100;
      st.f = [k, k, k];
      app.live((m) => this.apply(m, st));
      app.vcb(txt('Faktor'), String(k).replace('.', DEC));
      const { min, max } = st.bb;
      view.drawOverlay({ lines: [[min, [max[0], min[1], min[2]]], [min, [min[0], max[1], min[2]]], [min, [min[0], min[1], max[2]]]], points: [[st.c, 0xc026d3]] });
    },
    up() {},
    vcb(text) {
      const ids = this.st?.ids || [...app.sel];
      if (!ids.length) return false;
      const bb = this.st?.bb || app.boxOf(ids);
      if (!bb) return false;
      const parts = text.split(/[;×]|\s*x\s*/i).map((s) => s.trim()).filter(Boolean);
      const size = bb.max.map((v, i) => v - bb.min[i]);
      const f = parts.map((s, i) => (/[a-z]/i.test(s) ? app.parse(s) / (size[i < 3 ? (parts.length === 1 ? size.indexOf(Math.max(...size)) : i) : 0] || 1) : Number(s.replace(',', '.'))));
      if (!f.length || f.some((x) => !Number.isFinite(x) || x === 0)) return false;
      const ff = f.length === 1 ? [f[0], f[0], f[0]] : [f[0], f[1] ?? 1, f[2] ?? 1];
      this.st = { ids, c: bb.min.map((v, i) => (v + bb.max[i]) / 2), f: ff, bb };
      this.commit();
      return true;
    },
    apply(m, st) {
      for (const id of st.ids) {
        const o = byId(m, id);
        if (!o) continue;
        const wo = worldOrigin(m, id);
        const np = wo.map((v, i) => st.c[i] + (v - st.c[i]) * st.f[i]);
        const pm = parentWorldMat(m, o.parent);
        o.pos = pm ? applyMat4(invertMat4(pm), np) : np;
        // Scale along the object's own axes when it is turned a little only along world axes.
        const q = worldRot(m, id);
        const local = [0, 1, 2].map((k) => { const ax = quat.rotate(q, [0, 0, 0].map((_, i) => (i === k ? 1 : 0))); return Math.abs(ax[0]) * st.f[0] + Math.abs(ax[1]) * st.f[1] + Math.abs(ax[2]) * st.f[2]; });
        o.scl = (o.scl || [1, 1, 1]).map((s, i) => s * local[i]);
      }
    },
    commit() {
      const st = this.st;
      this.st = null;
      app.endLive();
      clear();
      if (!st || st.f.every((x) => Math.abs(x - 1) < 1e-9)) return;
      app.commit(txt('Skalieren'), (m) => this.apply(m, st));
    },
  };

  // ---- tape measure
  tools.tape = {
    label: txt('Messen'), key: 't', icon: 'tape', group: 'edit', hint: txt('Zwei Punkte klicken: zeigt den Abstand und seine Teile entlang der Achsen.'),
    start() { this.st = null; }, stop() { this.st = null; clear(); }, cancel() { this.st = null; clear(); },
    down(e) {
      const s = S(e, { anchor: this.st?.a });
      if (!s.p) return;
      if (!this.st) { this.st = { a: s.p }; return; }
      const d = v3.sub(s.p, this.st.a);
      app.toast(`${app.fmt(v3.len(d))}  (x ${app.fmt(Math.abs(d[0]), false)} · y ${app.fmt(Math.abs(d[1]), false)} · z ${app.fmt(Math.abs(d[2]), false)})`);
      this.st = null;
    },
    move(e) {
      const s = S(e, { anchor: this.st?.a });
      showSnap(s, { anchor: this.st?.a });
      if (this.st && s.p) app.vcb(txt('Abstand'), app.fmt(v3.dist(s.p, this.st.a), false));
      if (!this.st && s.hit?.kind === 'solid') {
        const r = app.region(s.hit.tri);
        if (r) app.vcb(txt('Fläche§area'), app.fmtArea(r.area));
      }
    },
  };

  // ---- dimension
  tools.dim = {
    label: txt('Bemaßung'), key: 'd', icon: 'dim', group: 'edit', hint: txt('Zwei Punkte klicken, dann wohin die Maßlinie soll. Bemaßungen erscheinen auch in Plänen.'),
    start() { this.st = null; }, stop() { this.st = null; clear(); }, cancel() { this.st = null; clear(); },
    down(e) {
      const st = this.st;
      if (!st) { const s = S(e); if (s.p) this.st = { a: s.p }; return; }
      if (!st.b) { const s = S(e, { anchor: st.a }); if (s.p && v3.dist(s.p, st.a) > 1e-6) st.b = s.p; return; }
      const off = this.offset(e);
      this.st = null;
      clear();
      if (off) app.commit(txt('Bemaßung'), (m) => { m.dims.push({ id: uid(), a: st.a, b: st.b, off }); });
    },
    offset(e) {
      const { a, b } = this.st;
      const ab = v3.norm(v3.sub(b, a));
      const n = Math.abs(ab[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
      const p = view.onPlane(e.sx, e.sy, a, v3.norm(v3.cross(ab, v3.cross(n, ab))));
      if (!p) return null;
      const rel = v3.sub(p, a);
      return v3.sub(rel, v3.scale(ab, v3.dot(rel, ab)));
    },
    move(e) {
      const st = this.st;
      if (!st || !st.b) { const s = S(e, { anchor: st?.a }); showSnap(s, { anchor: st?.a }); if (st && s.p) app.vcb(txt('Länge'), app.fmt(v3.dist(st.a, s.p), false)); return; }
      const off = this.offset(e);
      if (!off) return;
      const a2 = v3.add(st.a, off), b2 = v3.add(st.b, off);
      view.drawOverlay({ lines: [[st.a, a2, 0x666666], [st.b, b2, 0x666666], [a2, b2, 0x111111]] });
    },
  };

  // ---- erase
  tools.erase = {
    label: txt('Löschen'), key: 'e', icon: 'erase', group: 'edit', hint: txt('Ein Teil oder eine Bemaßung anklicken, um es zu löschen.'),
    move(e) { const h = view.pick(e.sx, e.sy, { ghosts: true }); const id = h?.id ? contextObject(app, h.id) : null; view.setSelection(id ? [id] : []); },
    down(e) {
      const dim = app.dimAt(e.sx, e.sy);
      if (dim) { app.commit(txt('Bemaßung löschen'), (m) => { m.dims = m.dims.filter((d) => d.id !== dim); }); return; }
      const h = view.pick(e.sx, e.sy, { ghosts: true });
      const id = h?.id ? contextObject(app, h.id) : null;
      if (!id) return;
      if (byId(app.model, id)?.locked) { app.toast(txt('Das Teil ist gesperrt')); return; }
      app.commit(txt('Löschen'), (m) => removeObjects(m, [id]));
      app.setSelection([]);
    },
    stop() { view.setSelection([...app.sel]); },
  };

  // ---- paint
  tools.paint = {
    label: txt('Farbe'), key: 'b', icon: 'paint', group: 'edit', hint: txt('Farbe wählen, dann Teile anklicken.'),
    options() {
      const c = el('input', { type: 'color', value: app.settings.color, 'aria-label': txt('Farbe') });
      c.addEventListener('input', () => { app.settings.color = c.value; app.saveSettings(); });
      const swatches = el('span', { class: 'swatches-row' }, ...[[txt('Wand'), COLORS.wall], [txt('Boden'), COLORS.slab], [txt('Dach'), COLORS.roof], [txt('Holz'), COLORS.wood], [txt('Metall'), COLORS.metal], [txt('Grün'), COLORS.green], [txt('Dunkel'), COLORS.dark], [txt('Bauteil'), COLORS.part]].map(([n, col]) =>
        el('button', { type: 'button', class: 'chip', title: n, style: { background: col }, onclick: () => { app.settings.color = col; c.value = col; app.saveSettings(); } })));
      return [el('label', { class: 'opt' }, el('span', {}, txt('Farbe')), c), swatches];
    },
    down(e) {
      const h = view.pick(e.sx, e.sy, { ghosts: true });
      const id = h?.id ? (app.ctx || e.shift ? h.id : contextObject(app, h.id)) : null;
      if (!id) return;
      const o = byId(app.model, id);
      app.commit(txt('Farbe'), (m) => {
        const targets = o.type === 'group' ? descendants(m, id) : [byId(m, id)];
        for (const t of targets) if (t && t.type !== 'group') t.color = app.settings.color;
      });
    },
  };

  // ================================================================ architecture

  tools.wall = {
    label: txt('Wand'), key: 'w', icon: 'wall', group: 'arch',
    hint: txt('Punkte der Wandmitte klicken; Doppelklick oder Enter beendet, ein Klick auf den ersten Punkt schließt den Raum. Länge eintippen setzt die Strecke.'),
    options: () => [lengthInput(app, 'wallT', txt('Dicke')), lengthInput(app, 'wallH', txt('Höhe')), choice(app, 'wallAlign', txt('Linie'), [['center', txt('Mitte§centre')], ['left', txt('Innenkante links')], ['right', txt('Innenkante rechts')]])],
    start() { this.st = null; }, stop() { this.finish(false); }, cancel() { this.st = null; clear(); },
    pts3() { return this.st ? this.st.pts.map((p) => [p[0], p[1], app.storeyZ()]) : []; },
    down(e) {
      const z = app.storeyZ();
      const s = S(e, { plane: { o: [0, 0, z], n: [0, 0, 1] }, faces: false, anchor: this.st ? this.pts3().at(-1) : null, points: this.pts3() });
      if (!s.p) return;
      const p = [s.p[0], s.p[1]];
      if (!this.st) { this.st = { pts: [p] }; return; }
      const first = this.st.pts[0];
      if (this.st.pts.length >= 3 && Math.hypot(p[0] - first[0], p[1] - first[1]) < 1e-3) { this.finish(true); return; }
      const last = this.st.pts.at(-1);
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-3) this.st.pts.push(p);
    },
    dbl() { if (this.st) { if (this.st.pts.length > 2 && this.st.pts.at(-1)[0] === this.st.pts.at(-2)[0] && this.st.pts.at(-1)[1] === this.st.pts.at(-2)[1]) this.st.pts.pop(); this.finish(false); } },
    move(e) {
      const z = app.storeyZ();
      const s = S(e, { plane: { o: [0, 0, z], n: [0, 0, 1] }, faces: false, anchor: this.st ? this.pts3().at(-1) : null, points: this.pts3() });
      if (!s.p) return;
      if (!this.st) { showSnap(s); return; }
      this.cur = [s.p[0], s.p[1]];
      const pts = [...this.st.pts, this.cur];
      const lines = [];
      const t = app.settings.wallT;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const d = v3.norm([b[0] - a[0], b[1] - a[1], 0]);
        const n = [-d[1] * t / 2, d[0] * t / 2, 0];
        lines.push([[a[0], a[1], z], [b[0], b[1], z], 0x888888, true]);
        lines.push([[a[0] + n[0], a[1] + n[1], z], [b[0] + n[0], b[1] + n[1], z]], [[a[0] - n[0], a[1] - n[1], z], [b[0] - n[0], b[1] - n[1], z]]);
      }
      showSnap(s, { lines });
      const l = this.st.pts.at(-1);
      app.vcb(txt('Länge'), app.fmt(Math.hypot(this.cur[0] - l[0], this.cur[1] - l[1]), false));
    },
    vcb(text) {
      if (!this.st || !this.cur) return false;
      const len = app.parse(text);
      if (!(len > 0)) return false;
      const l = this.st.pts.at(-1);
      const d = [this.cur[0] - l[0], this.cur[1] - l[1]];
      const k = len / (Math.hypot(...d) || 1);
      this.st.pts.push([l[0] + d[0] * k, l[1] + d[1] * k]);
      return true;
    },
    keydown(ev) { if (ev.key === 'Enter' && this.st) { this.finish(false); return true; } return false; },
    finish(closed) {
      const st = this.st;
      this.st = null;
      clear();
      if (!st || st.pts.length < 2) return;
      const t = app.settings.wallT;
      let path = st.pts;
      // Drawn along an inner face: move the centre line by half the thickness.
      if (app.settings.wallAlign !== 'center') {
        const side = app.settings.wallAlign === 'left' ? -1 : 1;
        path = offsetCenter(path, (side * t) / 2, closed);
      }
      const o0 = path[0];
      const z = app.storeyZ();
      app.addObject(makeObject('wall', { path: path.map((p) => [p[0] - o0[0], p[1] - o0[1]]), closed, t, h: app.settings.wallH, pos: [o0[0], o0[1], z], storey: app.storey()?.id }));
    },
  };

  const opening = (kind) => ({
    label: kind === 'door' ? txt('Tür') : txt('Fenster'), key: kind === 'door' ? 'u' : 'f', icon: kind, group: 'arch',
    hint: kind === 'door' ? txt('Auf eine Wand klicken: setzt dort eine Türöffnung.') : txt('Auf eine Wand klicken: setzt dort ein Fenster (Öffnung mit Glas).'),
    options: () => kind === 'door'
      ? [lengthInput(app, 'doorW', txt('Breite')), lengthInput(app, 'doorH', txt('Höhe'))]
      : [lengthInput(app, 'winW', txt('Breite')), lengthInput(app, 'winH', txt('Höhe')), lengthInput(app, 'winSill', txt('Brüstung'))],
    find(e) {
      const h = view.pick(e.sx, e.sy);
      const w = h?.id ? byId(app.model, h.id) : null;
      if (!w || w.type !== 'wall') return null;
      const local = applyMat4(invertMat4(worldMatrix(app.model, w.id)), h.point);
      const proj = projectOnPath(w.path, w.closed, local);
      const width = kind === 'door' ? app.settings.doorW : app.settings.winW;
      return { w, at: proj.at - width / 2, width };
    },
    move(e) {
      const f = this.find(e);
      if (!f) { clear(); return; }
      const { w, at, width } = f;
      const h = kind === 'door' ? app.settings.doorH : app.settings.winH, sill = kind === 'door' ? 0 : app.settings.winSill;
      const p = placeOpening(w.path, w.closed, { at, w: width });
      const wm = worldMatrix(app.model, w.id);
      const c = p.center, d = p.dir, n = [-d[1], d[0]];
      const corners = [[-1, 0], [1, 0], [1, 1], [-1, 1]].map(([s, up]) => applyMat4(wm, [c[0] + (d[0] * s * p.w) / 2 + n[0] * (w.t / 2 + 5), c[1] + (d[1] * s * p.w) / 2 + n[1] * (w.t / 2 + 5), sill + up * h]));
      const lines = corners.map((q, i) => [q, corners[(i + 1) % 4], 0xc026d3]);
      view.drawOverlay({ lines });
      app.vcb(txt('Abstand vom Anfang'), app.fmt(at, false));
    },
    down(e) {
      const f = this.find(e);
      if (!f) { app.toast(txt('Auf eine Wand klicken')); return; }
      const { w, at, width } = f;
      const op = kind === 'door' ? { kind, w: width, h: app.settings.doorH, sill: 0 } : { kind, w: width, h: app.settings.winH, sill: app.settings.winSill };
      app.commit(kind === 'door' ? txt('Tür') : txt('Fenster'), (m) => { const ww = byId(m, w.id); ww.openings = [...(ww.openings || []), { id: uid(), at: Math.max(0, at), ...op }]; });
      app.setSelection([w.id]);
    },
    stop() { clear(); },
  });
  tools.door = opening('door');
  tools.window = opening('window');

  tools.roof = {
    label: txt('Dach'), key: 'k', icon: 'roof', group: 'arch',
    hint: txt('Zwei Ecken über den Wänden klicken (z. B. außen an den Wandecken oben). Neigung und Überstand oben einstellen.'),
    options: () => [choice(app, 'roofStyle', txt('Form'), [['gable', txt('Satteldach')], ['hip', txt('Walmdach')], ['shed', txt('Pultdach')], ['flat', txt('Flachdach')]]), numberInput(app, 'roofPitch', txt('Neigung'), '°'), lengthInput(app, 'roofOver', txt('Überstand')), lengthInput(app, 'roofThick', txt('Stärke (0: voll)'))],
    start() { this.st = null; }, stop() { this.st = null; clear(); }, cancel() { this.st = null; clear(); },
    plane() { const s = app.storey(); return { o: [0, 0, (s ? s.z + s.h : 2750)], n: [0, 0, 1] }; },
    down(e) {
      if (!this.st) {
        const s = S(e, { plane: this.plane() });
        if (!s.p) return;
        this.st = { a: s.p, z: s.p[2] };
        return;
      }
      if (!this.st.b) return;
      const { a, b, z } = this.st;
      this.st = null;
      clear();
      const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]);
      const w = Math.abs(b[0] - a[0]), d = Math.abs(b[1] - a[1]);
      if (w < 10 || d < 10) return;
      app.addObject(makeObject('roof', { w, d, style: app.settings.roofStyle, pitch: app.settings.roofPitch, over: app.settings.roofOver, thick: app.settings.roofThick, pos: [x0, y0, z], storey: app.storey()?.id }));
    },
    move(e) {
      if (!this.st) { showSnap(S(e, { plane: this.plane() })); return; }
      const z = this.st.z;
      const s = S(e, { plane: { o: [0, 0, z], n: [0, 0, 1] }, faces: false, anchor: this.st.a });
      if (!s.p) return;
      this.st.b = [s.p[0], s.p[1], z];
      const a = this.st.a, b = this.st.b;
      const c = [[a[0], a[1], z], [b[0], a[1], z], [b[0], b[1], z], [a[0], b[1], z]];
      showSnap(s, { lines: c.map((p, i) => [p, c[(i + 1) % 4], 0xa5533f]) });
      app.vcb(txt('Maße'), `${app.fmt(Math.abs(b[0] - a[0]), false)}; ${app.fmt(Math.abs(b[1] - a[1]), false)}`);
    },
    vcb(text) {
      if (!this.st) return false;
      const [w, d] = app.parseList(text);
      if (!(w > 0 && d > 0)) return false;
      const a = this.st.a;
      this.st.b = [a[0] + w, a[1] + d, this.st.z];
      this.down({ sx: 0, sy: 0 });
      return true;
    },
  };

  /** Rectangle or outline on the storey's plane, for floor slabs and rooms. */
  const area = (kind) => ({
    label: kind === 'slab' ? txt('Decke/Boden') : txt('Raum'), key: kind === 'slab' ? 'g' : 'n', icon: kind, group: 'arch',
    hint: kind === 'slab' ? txt('Rechteck aufziehen (oder mit „Umriss“ Punkte klicken): eine Bodenplatte unter dem Stockwerk.') : txt('Rechteck aufziehen oder Umriss klicken: ein Raum mit Namen und Fläche (erscheint im Grundriss).'),
    options: () => [choice(app, 'areaShape', txt('Form'), [['rect', txt('Rechteck')], ['poly', txt('Umriss')]]), ...(kind === 'slab' ? [lengthInput(app, 'slabT', txt('Stärke§thick'))] : [])],
    start() { this.st = null; }, stop() { this.st = null; clear(); }, cancel() { this.st = null; clear(); },
    z() { return app.storeyZ() + (kind === 'room' ? 2 : 0); },
    snapAt(e) { const z = this.z(); return S(e, { plane: { o: [0, 0, z], n: [0, 0, 1] }, faces: false, anchor: this.st?.pts.length ? [...this.st.pts.at(-1), z] : null, points: (this.st?.pts || []).map((p) => [p[0], p[1], z]) }); },
    down(e) {
      const s = this.snapAt(e);
      if (!s.p) return;
      const p = [s.p[0], s.p[1]];
      if (!this.st) { this.st = { pts: [p] }; return; }
      if (app.settings.areaShape === 'rect') {
        const a = this.st.pts[0];
        this.finish([[a[0], a[1]], [p[0], a[1]], [p[0], p[1]], [a[0], p[1]]]);
        return;
      }
      const first = this.st.pts[0];
      if (this.st.pts.length >= 3 && Math.hypot(p[0] - first[0], p[1] - first[1]) < 1e-3) { this.finish(this.st.pts); return; }
      this.st.pts.push(p);
    },
    keydown(ev) { if (ev.key === 'Enter' && this.st?.pts.length >= 3) { this.finish(this.st.pts); return true; } return false; },
    move(e) {
      const s = this.snapAt(e);
      if (!s.p) return;
      if (!this.st) { showSnap(s); return; }
      const z = this.z();
      const a = this.st.pts[0];
      const pts = app.settings.areaShape === 'rect' ? [[a[0], a[1]], [s.p[0], a[1]], [s.p[0], s.p[1]], [a[0], s.p[1]]] : [...this.st.pts, [s.p[0], s.p[1]]];
      const f = { o: [0, 0, z], n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] };
      showSnap(s, { lines: loopLines(f, pts, kind === 'room' ? 0x8a6d2b : 0x555555), faces: [loopFace(f, pts, kind === 'room' ? 0xf2d68a : 0xcfc6b8, 0.4)] });
      app.vcb(txt('Fläche§area'), app.fmtArea(Math.abs(polyArea(pts))));
    },
    vcb(text) {
      if (!this.st || app.settings.areaShape !== 'rect') return false;
      const [w, d] = app.parseList(text);
      if (!(w > 0 && d > 0)) return false;
      const a = this.st.pts[0];
      this.finish([[a[0], a[1]], [a[0] + w, a[1]], [a[0] + w, a[1] + d], [a[0], a[1] + d]]);
      return true;
    },
    finish(pts) {
      this.st = null;
      clear();
      if (pts.length < 3 || Math.abs(polyArea(pts)) < 100) return;
      if (polyArea(pts) < 0) pts = [...pts].reverse();
      const o0 = pts[0];
      const local = pts.map((p) => [p[0] - o0[0], p[1] - o0[1]]);
      const z = this.z();
      if (kind === 'slab') app.addObject(makeObject('extrude', { name: txt('Bodenplatte'), pts: local, h: -app.settings.slabT, pos: [o0[0], o0[1], z], color: COLORS.slab, storey: app.storey()?.id }));
      else {
        const n = app.model.objects.filter((o) => o.type === 'room').length + 1;
        app.addObject(makeObject('room', { name: txt`Raum ${n}`, pts: local, pos: [o0[0], o0[1], z], storey: app.storey()?.id }));
      }
    },
  });
  tools.slab = area('slab');
  tools.room = area('room');

  // ================================================================ mechanical

  tools.hole = {
    label: txt('Bohrung'), key: 'j', icon: 'hole', group: 'mech',
    hint: txt('Auf eine Fläche klicken: bohrt dort ein rundes Loch, senkrecht zur Fläche. Durchmesser und Tiefe oben (Tiefe 0: ganz durch).'),
    options: () => [lengthInput(app, 'holeD', txt('Durchmesser')), lengthInput(app, 'holeDepth', txt('Tiefe (0: durch)'))],
    target(e) {
      const s = S(e, { faces: true });
      if (!s.hit || s.hit.kind !== 'solid' || !s.p) return null;
      return { p: s.p, n: v3.norm(s.hit.normal), host: s.hit.id, s };
    },
    move(e) {
      const t = this.target(e);
      if (!t) { clear(); return; }
      const { u, v } = planeBasis(t.n);
      const f = { o: t.p, n: t.n, u, v };
      showSnap(t.s, { lines: loopLines(f, circlePts(app.settings.holeD / 2, 40), 0xc026d3) });
    },
    down(e) {
      const t = this.target(e);
      if (!t) { app.toast(txt('Auf eine Fläche klicken')); return; }
      let depth = app.settings.holeDepth;
      if (!(depth > 0)) depth = this.thickness(t) + 1;
      const n = t.n;
      const { u, v } = planeBasis(n);
      const host = t.host ? byId(app.model, t.host) : null;
      const parent = host ? host.parent ?? null : app.ctx;
      // The cylinder starts just outside the face and goes in along −n.
      const start = v3.add(t.p, v3.scale(n, 0.5));
      const place = toParent(app.model, parent, start, quat.fromBasis(u, v.map((x) => -x), n.map((x) => -x)));
      app.addObject(makeObject('cyl', { name: txt`Bohrung ⌀${app.fmt(app.settings.holeD, false)}`, r: app.settings.holeD / 2, h: depth + 0.5, op: 'cut', parent, pos: place.pos, rot: place.rot, color: host?.color || COLORS.part }), { keepTool: true });
    },
    /** How far the solid goes in behind point t.p along −n. */
    thickness(t) {
      const d = view.castSolid(v3.sub(t.p, v3.scale(t.n, 0.01)), t.n.map((x) => -x));
      return d ?? Math.max(10, ...(app.result?.bbox ? app.result.bbox.max.map((v, i) => v - app.result.bbox.min[i]) : [100]));
    },
    stop() { clear(); },
  };

  tools.boss = {
    label: txt('Schraubdom'), key: 'x', icon: 'boss', group: 'mech',
    hint: txt('Auf eine Fläche klicken (z. B. den Gehäuseboden innen): setzt dort einen Dom für eine Schraube.'),
    options: () => [lengthInput(app, 'bossD', txt('Außen ⌀')), lengthInput(app, 'bossHole', txt('Loch ⌀')), lengthInput(app, 'bossH', txt('Höhe'))],
    target(e) { const s = S(e); if (!s.hit || !s.p) return null; return { p: s.p, n: v3.norm(s.hit.normal), host: s.hit.id, s }; },
    move(e) {
      const t = this.target(e);
      if (!t) { clear(); return; }
      const { u, v } = planeBasis(t.n);
      showSnap(t.s, { lines: loopLines({ o: t.p, n: t.n, u, v }, circlePts(app.settings.bossD / 2, 32), 0xc026d3) });
    },
    down(e) {
      const t = this.target(e);
      if (!t) return;
      const { u, v } = planeBasis(t.n);
      const host = t.host ? byId(app.model, t.host) : null;
      const parent = host ? host.parent ?? null : app.ctx;
      const place = toParent(app.model, parent, t.p, quat.fromBasis(u, v, t.n));
      app.addObject(makeObject('boss', { r: app.settings.bossD / 2, hole: app.settings.bossHole / 2, h: app.settings.bossH, parent, pos: place.pos, rot: place.rot, color: host?.color || COLORS.part }), { keepTool: true });
    },
    stop() { clear(); },
  };

  return tools;
}

/** The centre line of a wall drawn along one of its faces. */
function offsetCenter(path, d, closed) {
  const n = path.length;
  return path.map((p, i) => {
    const prev = closed ? path[(i - 1 + n) % n] : path[i - 1];
    const next = closed ? path[(i + 1) % n] : path[i + 1];
    const norm = (a, b) => { const x = b[0] - a[0], y = b[1] - a[1], l = Math.hypot(x, y) || 1; return [-y / l, x / l]; };
    const n1 = prev ? norm(prev, p) : null, n2 = next ? norm(p, next) : null;
    const nn = n1 && n2 ? (() => { const m = [n1[0] + n2[0], n1[1] + n2[1]]; const l = Math.hypot(...m) || 1; const c = (m[0] / l) * n1[0] + (m[1] / l) * n1[1]; return [m[0] / l / Math.max(c, 0.25), m[1] / l / Math.max(c, 0.25)]; })() : n1 || n2;
    return [p[0] + nn[0] * d, p[1] + nn[1] * d];
  });
}

export const TOOL_ORDER = ['select', 'orbit', 'pan', 'line', 'rect', 'circle', 'push', 'move', 'rotate', 'scale', 'tape', 'dim', 'paint', 'erase', 'wall', 'door', 'window', 'slab', 'room', 'roof', 'hole', 'boss'];
export { roomArea, childrenOf, AXIS_COLORS };
