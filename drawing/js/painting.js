/**
 * The picture being edited: its size, layers (bottom first), the active layer, the selection and
 * the undo history. Layers are plain canvases at the picture's size.
 *
 * Every change goes through the history, so undo and redo work for painting, layer changes,
 * selections and whole-picture operations alike. Pixel edits keep only the changed rectangle.
 */
import { txt } from '../../shared/lang.js';
import { maskBounds } from './pixels.js';

export const MAX_SIDE = 8192;
let seq = 0;
export const newId = () => `l${Date.now().toString(36)}${(seq++).toString(36)}`;

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
export function copyCanvas(src) {
  const c = makeCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
export const ctxOf = (c) => c.getContext('2d', { willReadFrequently: false });

export class Layer {
  constructor(w, h, props = {}) {
    this.id = props.id || newId();
    this.name = props.name || txt('Ebene');
    this.canvas = props.canvas || makeCanvas(w, h);
    this.opacity = props.opacity ?? 1;
    this.blend = props.blend || 'source-over';
    this.visible = props.visible ?? true;
    this.locked = props.locked ?? false;
    this.rev = 0;
    this.src = props.src || null;
  }
  /** The saved PNG while the pixels are unchanged; null once they change (rev counts the changes). */
  get src() { return this._src; }
  set src(v) {
    if (v === null) this.rev++;
    this._src = v;
  }
  get ctx() { return this.canvas.getContext('2d'); }
  meta() {
    return { id: this.id, name: this.name, opacity: this.opacity, blend: this.blend, visible: this.visible, locked: this.locked };
  }
}

// ---------------------------------------------------------------- history

const HISTORY_MAX = 60;

export class History {
  constructor(onChange) {
    this.done = [];
    this.undone = [];
    this.onChange = onChange;
  }
  /** entry: { label, undo(), redo() } – already applied. */
  push(entry) {
    this.done.push(entry);
    if (this.done.length > HISTORY_MAX) this.done.shift();
    this.undone = [];
    this.onChange?.();
  }
  undo() {
    const e = this.done.pop();
    if (!e) return false;
    e.undo();
    this.undone.push(e);
    this.onChange?.();
    return true;
  }
  redo() {
    const e = this.undone.pop();
    if (!e) return false;
    e.redo();
    this.done.push(e);
    this.onChange?.();
    return true;
  }
  /** Go to the state right after entry `i` of done (−1 = before everything). */
  jump(i) {
    while (this.done.length - 1 > i && this.undo());
    while (this.done.length - 1 < i && this.undone.length && this.redo());
  }
  clear() {
    this.done = [];
    this.undone = [];
    this.onChange?.();
  }
}

// ---------------------------------------------------------------- the picture

export class Painting {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.layers = [];
    this.active = 0;
    /** null, or { canvas: alpha mask at picture size, path: Path2D outline or null, bounds } */
    this.selection = null;
    this.listeners = new Set();
    this.history = new History(() => this.changed('history'));
  }

  static blank(w, h, background = '#ffffff') {
    const p = new Painting(w, h);
    const l = new Layer(w, h, { name: background ? txt('Hintergrund') : txt('Ebene 1') });
    if (background) {
      const ctx = l.ctx;
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, w, h);
    }
    p.layers.push(l);
    return p;
  }

  /** what: 'pixels' | 'layers' | 'selection' | 'history' | 'size'. */
  changed(what) {
    for (const fn of this.listeners) fn(what);
  }
  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get layer() { return this.layers[this.active]; }
  indexOf(layer) { return this.layers.indexOf(layer); }

  // ------------------------------------------------ compositing

  /** Draw the visible layers onto ctx (picture coordinates). override: { layer, canvas } shows a stand-in. */
  composite(ctx, override = null) {
    for (const l of this.layers) {
      if (!l.visible || l.opacity <= 0) continue;
      ctx.globalAlpha = l.opacity;
      ctx.globalCompositeOperation = l.blend;
      ctx.drawImage(override?.layer === l ? override.canvas : l.canvas, 0, 0);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  /** The flattened picture as a new canvas; background fills transparent areas (for JPEG). */
  flatten(background = null) {
    const c = makeCanvas(this.w, this.h);
    const ctx = c.getContext('2d');
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, this.w, this.h);
    }
    this.composite(ctx);
    return c;
  }
  thumbnail(max = 320) {
    const k = Math.min(1, max / Math.max(this.w, this.h));
    const c = makeCanvas(Math.max(1, Math.round(this.w * k)), Math.max(1, Math.round(this.h * k)));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.flatten(), 0, 0, c.width, c.height);
    return c;
  }

  // ------------------------------------------------ pixel edits with undo

  /**
   * Record a pixel change of `layer`: `before` is a copy of the layer from before the change,
   * rect the area that changed (default: all of it). `sel`, if given, is the new selection
   * (null = none) that belongs to the same step, e.g. after moving the selected pixels.
   */
  commitPixels(layer, before, label, rect = null, sel = undefined) {
    const r = clipRect(rect || { x: 0, y: 0, w: this.w, h: this.h }, this.w, this.h);
    if (!r) return;
    const prev = before.getContext('2d').getImageData(r.x, r.y, r.w, r.h);
    const next = layer.ctx.getImageData(r.x, r.y, r.w, r.h);
    layer.src = null;
    const selBefore = this.selection;
    if (sel !== undefined) {
      if (sel && !sel.bounds) sel.bounds = maskBounds(maskArray(sel.canvas), this.w, this.h);
      if (sel && !sel.bounds) sel = null;
      this.selection = sel;
    }
    const apply = (data, s) => {
      layer.ctx.putImageData(data, r.x, r.y);
      layer.src = null;
      if (sel !== undefined) this.selection = s;
      this.changed('pixels');
      if (sel !== undefined) this.changed('selection');
    };
    this.history.push({ label, undo: () => apply(prev, selBefore), redo: () => apply(next, sel) });
    this.changed('pixels');
    if (sel !== undefined) this.changed('selection');
  }

  /** Change `layer` with fn(ctx), recorded for undo. */
  editLayer(layer, label, fn, rect = null) {
    const before = copyCanvas(layer.canvas);
    fn(layer.ctx, layer);
    this.commitPixels(layer, before, label, rect);
  }

  // ------------------------------------------------ layer list with undo

  /** Run a change of the layer list; undo restores the list and the active layer. */
  layersChange(label, fn) {
    const before = { layers: [...this.layers], active: this.active };
    fn();
    const after = { layers: [...this.layers], active: this.active };
    const set = (s) => {
      this.layers = [...s.layers];
      this.active = Math.min(s.active, this.layers.length - 1);
      this.changed('layers');
    };
    this.history.push({ label, undo: () => set(before), redo: () => set(after) });
    this.changed('layers');
  }

  addLayer(name, { canvas = null, index = this.active + 1, label = txt('Neue Ebene'), ...props } = {}) {
    const l = new Layer(this.w, this.h, { name: name || this.nextName(), canvas, ...props });
    this.layersChange(label, () => {
      this.layers.splice(index, 0, l);
      this.active = index;
    });
    return l;
  }
  nextName() {
    let n = this.layers.length + 1;
    while (this.layers.some((l) => l.name === txt`Ebene ${n}`)) n++;
    return txt`Ebene ${n}`;
  }
  duplicateLayer(i = this.active) {
    const src = this.layers[i];
    return this.addLayer(txt`${src.name} Kopie`, { canvas: copyCanvas(src.canvas), index: i + 1, label: txt('Ebene duplizieren'), opacity: src.opacity, blend: src.blend });
  }
  deleteLayer(i = this.active) {
    if (this.layers.length < 2) return false;
    this.layersChange(txt('Ebene löschen'), () => {
      this.layers.splice(i, 1);
      if (i < this.active) this.active--;
      this.active = Math.max(0, Math.min(this.active, this.layers.length - 1));
    });
    return true;
  }
  moveLayer(from, to) {
    to = Math.max(0, Math.min(this.layers.length - 1, to));
    if (from === to) return;
    this.layersChange(txt('Ebene verschieben'), () => {
      const [l] = this.layers.splice(from, 1);
      this.layers.splice(to, 0, l);
      this.active = to;
    });
  }
  /** Merge layer i into the one below it (keeping the result's look). */
  mergeDown(i = this.active) {
    if (i < 1) return false;
    const top = this.layers[i], below = this.layers[i - 1];
    const merged = new Layer(this.w, this.h, { ...below.meta(), id: newId(), canvas: copyCanvas(below.canvas) });
    const ctx = merged.ctx;
    if (top.visible) {
      ctx.globalAlpha = top.opacity;
      ctx.globalCompositeOperation = top.blend;
      ctx.drawImage(top.canvas, 0, 0);
    }
    this.layersChange(txt('Nach unten zusammenfügen'), () => {
      this.layers.splice(i - 1, 2, merged);
      this.active = i - 1;
    });
    return true;
  }
  flattenAll() {
    const flat = new Layer(this.w, this.h, { name: txt('Hintergrund'), canvas: this.flatten() });
    this.layersChange(txt('Auf eine Ebene reduzieren'), () => {
      this.layers = [flat];
      this.active = 0;
    });
  }
  /** Change layer settings (name, opacity, blend, visible, locked); `merge` joins a run of slider moves into one undo step. */
  setLayer(layer, props, label = txt('Ebeneneigenschaften'), merge = false) {
    const before = {};
    for (const k of Object.keys(props)) before[k] = layer[k];
    Object.assign(layer, props);
    const after = { ...props };
    const last = this.history.done.at(-1);
    if (merge && last?.mergeKey === `${layer.id}:${Object.keys(props).join()}` && !this.history.undone.length) {
      last.after = after;
      last.redo = () => { Object.assign(layer, after); this.changed('layers'); };
    } else {
      this.history.push({
        label,
        mergeKey: `${layer.id}:${Object.keys(props).join()}`,
        undo: () => { Object.assign(layer, before); this.changed('layers'); },
        redo: () => { Object.assign(layer, after); this.changed('layers'); },
      });
    }
    this.changed('layers');
  }

  // ------------------------------------------------ whole-picture changes

  /** Snapshot of everything, for operations that change the size or every layer. */
  snapshot() {
    return {
      w: this.w, h: this.h, active: this.active,
      layers: this.layers.map((l) => ({ layer: l, canvas: l.canvas, src: l.src })),
      selection: this.selection,
    };
  }
  restore(s) {
    this.w = s.w;
    this.h = s.h;
    this.layers = s.layers.map((x) => {
      x.layer.canvas = x.canvas;
      x.layer.src = x.src;
      return x.layer;
    });
    this.active = Math.min(s.active, this.layers.length - 1);
    this.selection = s.selection;
    this.changed('size');
  }
  /** fn() replaces layer canvases (and maybe w/h); undo brings the old ones back. */
  wholeChange(label, fn) {
    const before = this.snapshot();
    for (const l of this.layers) l.canvas = copyCanvas(l.canvas);
    fn();
    for (const l of this.layers) l.src = null;
    const after = this.snapshot();
    this.history.push({ label, undo: () => this.restore(before), redo: () => this.restore(after) });
    this.changed('size');
  }

  /** Every layer to a new size: draw(ctx, oldCanvas) paints the old pixels into the new canvas. */
  remap(label, w, h, draw) {
    if (w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE) throw new Error(txt`Höchstens ${MAX_SIDE} × ${MAX_SIDE} Pixel`);
    this.wholeChange(label, () => {
      for (const l of this.layers) {
        const old = l.canvas;
        const c = makeCanvas(w, h);
        const ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        draw(ctx, old);
        l.canvas = c;
      }
      this.w = w;
      this.h = h;
      this.selection = null;
    });
  }
  resizeImage(w, h) {
    this.remap(txt('Bildgröße ändern'), w, h, (ctx, old) => ctx.drawImage(old, 0, 0, w, h));
  }
  /** New canvas size; ax, ay in 0…1 say where the old picture sits (0.5 = centre). */
  resizeCanvas(w, h, ax = 0.5, ay = 0.5) {
    const dx = Math.round((w - this.w) * ax), dy = Math.round((h - this.h) * ay);
    this.remap(txt('Arbeitsfläche ändern'), w, h, (ctx, old) => ctx.drawImage(old, dx, dy));
  }
  crop(r) {
    r = clipRect(r, this.w, this.h);
    if (!r) return;
    this.remap(txt('Zuschneiden'), r.w, r.h, (ctx, old) => ctx.drawImage(old, -r.x, -r.y));
  }
  /** Rotate the whole picture by 90, 180 or 270 degrees clockwise. */
  rotate(deg) {
    const swap = deg % 180 !== 0;
    const w = swap ? this.h : this.w, h = swap ? this.w : this.h;
    const ow = this.w, oh = this.h;
    this.remap(txt`Drehen ${deg}°`, w, h, (ctx, old) => {
      ctx.translate(w / 2, h / 2);
      ctx.rotate((deg * Math.PI) / 180);
      ctx.drawImage(old, -ow / 2, -oh / 2);
    });
  }
  flip(horizontal, onlyLayer = null) {
    const label = horizontal ? txt('Horizontal spiegeln') : txt('Vertikal spiegeln');
    const draw = (ctx, old) => {
      ctx.translate(horizontal ? this.w : 0, horizontal ? 0 : this.h);
      ctx.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
      ctx.drawImage(old, 0, 0);
    };
    if (onlyLayer) {
      const before = copyCanvas(onlyLayer.canvas);
      const ctx = onlyLayer.ctx;
      ctx.clearRect(0, 0, this.w, this.h);
      ctx.save();
      draw(ctx, before);
      ctx.restore();
      this.commitPixels(onlyLayer, before, txt`Ebene: ${label}`);
    } else {
      this.remap(label, this.w, this.h, draw);
    }
  }

  // ------------------------------------------------ selection with undo

  setSelection(sel, label = txt('Auswahl')) {
    const before = this.selection;
    if (sel && !sel.bounds) {
      sel.bounds = maskBounds(maskArray(sel.canvas), this.w, this.h);
      if (!sel.bounds) sel = null;
    }
    this.selection = sel;
    const set = (s) => { this.selection = s; this.changed('selection'); };
    this.history.push({ label, undo: () => set(before), redo: () => set(sel) });
    this.changed('selection');
  }
  selectAll() {
    const c = makeCanvas(this.w, this.h);
    const ctx = c.getContext('2d');
    ctx.fillRect(0, 0, this.w, this.h);
    const path = new Path2D();
    path.rect(0, 0, this.w, this.h);
    this.setSelection({ canvas: c, path, bounds: { x: 0, y: 0, w: this.w, h: this.h } }, txt('Alles auswählen'));
  }
  deselect() {
    if (this.selection) this.setSelection(null, txt('Auswahl aufheben'));
  }
  invertSelection() {
    const c = makeCanvas(this.w, this.h);
    const ctx = c.getContext('2d');
    ctx.fillRect(0, 0, this.w, this.h);
    if (this.selection) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(this.selection.canvas, 0, 0);
    }
    this.setSelection({ canvas: c, path: null }, txt('Auswahl umkehren'));
  }
  /** The selection as one byte per pixel (255 = selected), or null for "everything". */
  selectionMask() {
    return this.selection ? maskArray(this.selection.canvas) : null;
  }
}

/** Alpha channel of a mask canvas as Uint8Array. */
export function maskArray(canvas) {
  const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const out = new Uint8Array(canvas.width * canvas.height);
  for (let p = 0, i = 3; p < out.length; p++, i += 4) out[p] = d[i];
  return out;
}
/** A mask canvas from a byte mask. */
export function maskCanvas(mask, w, h) {
  const c = makeCanvas(w, h);
  const img = new ImageData(w, h);
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) img.data[i + 3] = mask[p];
  c.getContext('2d').putImageData(img, 0, 0);
  return c;
}

/** The part of r inside w × h, with whole pixels; null if nothing is left. */
export function clipRect(r, w, h) {
  const x0 = Math.max(0, Math.floor(Math.min(r.x, r.x + r.w)));
  const y0 = Math.max(0, Math.floor(Math.min(r.y, r.y + r.h)));
  const x1 = Math.min(w, Math.ceil(Math.max(r.x, r.x + r.w)));
  const y1 = Math.min(h, Math.ceil(Math.max(r.y, r.y + r.h)));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
