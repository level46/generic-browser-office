/**
 * Free transform (Bearbeiten → Frei transformieren, Strg/⌘+T): the selected pixels – or the whole
 * layer – float in a box that can be moved (drag inside), scaled (handles; Shift keeps the shape)
 * and rotated (drag outside the box; Shift in 15° steps). Enter applies, Esc cancels.
 */
import { txt } from '../../shared/lang.js';
import { copyCanvas, makeCanvas, maskArray } from './painting.js';
import { maskBounds } from './pixels.js';

const HANDLE = 6;

export class Transform {
  /** Returns null (with a message) when there is nothing to transform. */
  static start(ed) {
    const p = ed.painting;
    const layer = p.layer;
    if (layer.locked) { ed.toast(txt('Die Ebene ist gesperrt')); return null; }
    const before = copyCanvas(layer.canvas);
    const sel = p.selection;
    let bounds, float, base;
    if (sel) {
      bounds = sel.bounds;
      float = makeCanvas(bounds.w, bounds.h);
      const fg = float.getContext('2d');
      fg.drawImage(before, -bounds.x, -bounds.y);
      fg.globalCompositeOperation = 'destination-in';
      fg.drawImage(sel.canvas, -bounds.x, -bounds.y);
      base = copyCanvas(before);
      const bg = base.getContext('2d');
      bg.globalCompositeOperation = 'destination-out';
      bg.drawImage(sel.canvas, 0, 0);
    } else {
      bounds = maskBounds(maskArray(before), p.w, p.h);
      if (!bounds) { ed.toast(txt('Die Ebene ist leer')); return null; }
      float = makeCanvas(bounds.w, bounds.h);
      float.getContext('2d').drawImage(before, -bounds.x, -bounds.y);
      base = makeCanvas(p.w, p.h);
    }
    return new Transform(ed, layer, before, base, float, bounds, !!sel);
  }

  constructor(ed, layer, before, base, float, bounds, hadSelection) {
    Object.assign(this, { ed, layer, before, base, float, hadSelection });
    this.box = { cx: bounds.x + bounds.w / 2, cy: bounds.y + bounds.h / 2, w: bounds.w, h: bounds.h, rot: 0 };
    this.drag = null;
    this.update();
  }

  /** The transformed pixels drawn into g (picture coordinates). */
  paint(g) {
    const b = this.box;
    g.save();
    g.translate(b.cx, b.cy);
    g.rotate(b.rot);
    g.scale(b.w / this.float.width, b.h / this.float.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(this.float, -this.float.width / 2, -this.float.height / 2);
    g.restore();
  }
  update() {
    const c = this.ed.scratch(this.ed.painting.w, this.ed.painting.h, 'transform');
    const g = c.getContext('2d');
    g.globalCompositeOperation = 'copy';
    g.drawImage(this.base, 0, 0);
    g.globalCompositeOperation = 'source-over';
    this.paint(g);
    this.ed.preview = c;
    this.ed.render();
    this.ed.onTransform?.(this);
  }

  /** Corners and edge middles in picture coordinates: [name, x, y]. */
  handles() {
    const b = this.box;
    const cos = Math.cos(b.rot), sin = Math.sin(b.rot);
    const at = (lx, ly) => [b.cx + lx * cos - ly * sin, b.cy + lx * sin + ly * cos];
    const hw = Math.abs(b.w) / 2, hh = Math.abs(b.h) / 2;
    return [
      ['nw', ...at(-hw, -hh)], ['n', ...at(0, -hh)], ['ne', ...at(hw, -hh)], ['e', ...at(hw, 0)],
      ['se', ...at(hw, hh)], ['s', ...at(0, hh)], ['sw', ...at(-hw, hh)], ['w', ...at(-hw, 0)],
    ];
  }
  /** A point in the box's own coordinates (centre at 0, not rotated). */
  local(p) {
    const b = this.box;
    const dx = p.x - b.cx, dy = p.y - b.cy;
    const cos = Math.cos(-b.rot), sin = Math.sin(-b.rot);
    return { x: dx * cos - dy * sin, y: dx * sin + dy * cos };
  }
  hit(p) {
    const tol = (HANDLE + 4) / this.ed.view.zoom;
    for (const [name, x, y] of this.handles()) if (Math.abs(p.x - x) <= tol && Math.abs(p.y - y) <= tol) return name;
    const l = this.local(p);
    if (Math.abs(l.x) <= Math.abs(this.box.w) / 2 && Math.abs(l.y) <= Math.abs(this.box.h) / 2) return 'move';
    return 'rotate';
  }
  cursorAt(p) {
    const h = this.hit(p);
    return h === 'move' ? 'move' : h === 'rotate' ? 'alias' : /^(n|s)$/.test(h) ? 'ns-resize' : /^(e|w)$/.test(h) ? 'ew-resize' : /^(nw|se)$/.test(h) ? 'nwse-resize' : 'nesw-resize';
  }

  down(p) {
    this.drag = { what: this.hit(p), p0: p, box: { ...this.box }, a0: Math.atan2(p.y - this.box.cy, p.x - this.box.cx) };
  }
  move(p) {
    const d = this.drag;
    if (!d) return;
    const b0 = d.box;
    if (d.what === 'move') {
      this.box = { ...b0, cx: b0.cx + p.x - d.p0.x, cy: b0.cy + p.y - d.p0.y };
    } else if (d.what === 'rotate') {
      let rot = b0.rot + Math.atan2(p.y - b0.cy, p.x - b0.cx) - d.a0;
      if (p.shift) rot = Math.round(rot / (Math.PI / 12)) * (Math.PI / 12);
      this.box = { ...b0, rot };
    } else {
      // Scale: the opposite side or corner stays where it is.
      const cos = Math.cos(b0.rot), sin = Math.sin(b0.rot);
      const toLocal = (q) => { const dx = q.x - b0.cx, dy = q.y - b0.cy; return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos }; };
      const l = toLocal(p);
      const sx = d.what.includes('e') ? 1 : d.what.includes('w') ? -1 : 0;
      const sy = d.what.includes('s') ? 1 : d.what.includes('n') ? -1 : 0;
      let left = -b0.w / 2, right = b0.w / 2, top = -b0.h / 2, bottom = b0.h / 2;
      if (sx === 1) right = l.x; else if (sx === -1) left = l.x;
      if (sy === 1) bottom = l.y; else if (sy === -1) top = l.y;
      let w = right - left, h = bottom - top;
      if (p.shift && sx && sy) {
        const k = Math.max(Math.abs(w / b0.w), Math.abs(h / b0.h));
        w = Math.sign(w || 1) * Math.abs(b0.w) * k;
        h = Math.sign(h || 1) * Math.abs(b0.h) * k;
        if (sx === 1) right = left + w; else left = right - w;
        if (sy === 1) bottom = top + h; else top = bottom - h;
      }
      const mx = (left + right) / 2, my = (top + bottom) / 2;
      this.box = { ...b0, w: right - left, h: bottom - top, cx: b0.cx + mx * cos - my * sin, cy: b0.cy + mx * sin + my * cos };
    }
    this.update();
  }
  up() { this.drag = null; }

  set(props) {
    Object.assign(this.box, props);
    this.update();
  }
  flip(horizontal) {
    if (horizontal) this.box.w = -this.box.w;
    else this.box.h = -this.box.h;
    this.update();
  }

  apply() {
    const { ed, layer, before } = this;
    const g = layer.ctx;
    g.globalCompositeOperation = 'copy';
    g.drawImage(this.base, 0, 0);
    g.globalCompositeOperation = 'source-over';
    this.paint(g);
    let sel;
    if (this.hadSelection) {
      // The selection follows the pixels.
      const c = makeCanvas(ed.painting.w, ed.painting.h);
      const mg = c.getContext('2d');
      this.paint(mg);
      sel = { canvas: c, path: null };
    }
    ed.preview = null;
    ed.painting.commitPixels(layer, before, txt('Transformieren'), null, sel);
  }
  cancel() {
    this.ed.preview = null;
    this.ed.render();
  }

  overlay(g, view) {
    const pts = this.handles().map(([n, x, y]) => [n, view.toScreen(x, y)]);
    const corner = (n) => pts.find((q) => q[0] === n)[1];
    g.save();
    g.beginPath();
    ['nw', 'ne', 'se', 'sw'].forEach((n, i) => { const q = corner(n); if (i) g.lineTo(q.x, q.y); else g.moveTo(q.x, q.y); });
    g.closePath();
    g.strokeStyle = '#fff';
    g.lineWidth = 3;
    g.stroke();
    g.strokeStyle = '#0a84ff';
    g.lineWidth = 1;
    g.stroke();
    for (const [, q] of pts) {
      g.fillStyle = '#fff';
      g.fillRect(q.x - HANDLE / 2, q.y - HANDLE / 2, HANDLE, HANDLE);
      g.strokeRect(q.x - HANDLE / 2 + 0.5, q.y - HANDLE / 2 + 0.5, HANDLE - 1, HANDLE - 1);
    }
    g.restore();
  }
}
