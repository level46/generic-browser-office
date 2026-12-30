/**
 * The screen: shows the picture zoomed and moved, on a checkerboard for transparency, with the
 * selection's marching ants and the tools' marks on top. It turns mouse, pen and touch input into
 * picture coordinates for the tools; two fingers zoom and move, as do the wheel and the space bar.
 */
import { makeCanvas, maskArray } from './painting.js';

const MIN_ZOOM = 0.02, MAX_ZOOM = 64;

export class View {
  constructor(canvas, ed) {
    this.canvas = canvas;
    this.ed = ed;
    this.g = canvas.getContext('2d');
    this.zoom = 1;
    this.ox = 0;
    this.oy = 0;
    this.dpr = 1;
    this.comp = null;        // the composed picture at its own size
    this.compDirty = true;
    this.outline = null;     // marching-ants picture for selections without a path
    this.cursor = null;      // last pointer position on screen (for the brush outline)
    this.frame = 0;
    this.ants = 0;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.bindInput();
    setInterval(() => {
      if (this.ed.painting?.selection || this.ed.transform) { this.ants = (this.ants + 1) % 16; this.render(); }
    }, 150);
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * this.dpr)), h = Math.max(1, Math.round(r.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.render();
  }
  get width() { return this.canvas.width / this.dpr; }
  get height() { return this.canvas.height / this.dpr; }

  toScreen(x, y) { return { x: this.ox + x * this.zoom, y: this.oy + y * this.zoom }; }
  toImage(sx, sy) { return { x: (sx - this.ox) / this.zoom, y: (sy - this.oy) / this.zoom }; }
  /** Picture → device pixels, for drawing paths of the picture on the screen canvas. */
  matrix() {
    const k = this.dpr;
    return new DOMMatrix([k * this.zoom, 0, 0, k * this.zoom, k * this.ox, k * this.oy]);
  }

  fit() {
    const p = this.ed.painting;
    if (!p) return;
    this.resize(); // the editor may just have become visible
    const pad = 24;
    const z = Math.min((this.width - pad * 2) / p.w, (this.height - pad * 2) / p.h, 1);
    this.zoom = Math.max(MIN_ZOOM, z);
    this.ox = Math.round((this.width - p.w * this.zoom) / 2);
    this.oy = Math.round((this.height - p.h * this.zoom) / 2);
    this.changed();
  }
  setZoom(z, at = { x: this.width / 2, y: this.height / 2 }) {
    z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    const img = this.toImage(at.x, at.y);
    this.zoom = z;
    this.ox = at.x - img.x * z;
    this.oy = at.y - img.y * z;
    this.changed();
  }
  zoomAt(f, at) { this.setZoom(this.zoom * f, at); }
  panBy(dx, dy) {
    this.ox += dx;
    this.oy += dy;
    this.render();
  }
  changed() {
    this.render();
    this.ed.onZoom?.(this.zoom);
  }

  /** Call when pixels or layers changed. */
  invalidate() {
    this.compDirty = true;
    this.render();
  }
  selectionChanged() {
    const sel = this.ed.painting.selection;
    this.outline = sel && !sel.path ? outlineOf(sel.canvas) : null;
    this.render();
  }

  render() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  draw() {
    const { g, ed } = this;
    const p = ed.painting;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!p) return;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Checkerboard under the picture: transparent areas show it.
    const x = this.ox, y = this.oy, w = p.w * this.zoom, h = p.h * this.zoom;
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.fillStyle = checker(g);
    g.fillRect(x, y, w, h);
    g.restore();

    if (this.compDirty || ed.preview) {
      if (!this.comp || this.comp.width !== p.w || this.comp.height !== p.h) this.comp = makeCanvas(p.w, p.h);
      const cg = this.comp.getContext('2d');
      cg.clearRect(0, 0, p.w, p.h);
      p.composite(cg, ed.preview ? { layer: p.layer, canvas: ed.preview } : null);
      this.compDirty = !!ed.preview;
    }
    g.imageSmoothingEnabled = this.zoom < 2;
    g.imageSmoothingQuality = 'high';
    g.drawImage(this.comp, x, y, w, h);
    g.imageSmoothingEnabled = true;

    // A thin frame shows the picture's edge.
    g.strokeStyle = 'rgba(128,128,128,.6)';
    g.lineWidth = 1;
    g.strokeRect(Math.round(x) - 0.5, Math.round(y) - 0.5, Math.round(w) + 1, Math.round(h) + 1);

    // Pixel grid when zoomed far in.
    if (ed.settings.grid && this.zoom >= 8) {
      g.strokeStyle = 'rgba(128,128,128,.35)';
      g.beginPath();
      const x0 = Math.max(0, Math.floor(-this.ox / this.zoom)), x1 = Math.min(p.w, Math.ceil((this.width - this.ox) / this.zoom));
      const y0 = Math.max(0, Math.floor(-this.oy / this.zoom)), y1 = Math.min(p.h, Math.ceil((this.height - this.oy) / this.zoom));
      for (let i = x0; i <= x1; i++) { const s = Math.round(this.ox + i * this.zoom) + 0.5; g.moveTo(s, y + Math.max(0, (y0) * this.zoom)); g.lineTo(s, this.oy + y1 * this.zoom); }
      for (let j = y0; j <= y1; j++) { const s = Math.round(this.oy + j * this.zoom) + 0.5; g.moveTo(this.ox + x0 * this.zoom, s); g.lineTo(this.ox + x1 * this.zoom, s); }
      g.stroke();
    }

    // Symmetry axes while a painting tool is chosen.
    const sym = ed.settings.symmetry;
    if (sym !== 'none' && ed.tool.cursor === 'brush') {
      g.save();
      g.strokeStyle = 'rgba(215,25,33,.7)';
      g.setLineDash([6, 4]);
      g.beginPath();
      const c = this.toScreen(p.w / 2, p.h / 2);
      if (sym === 'x' || sym === 'xy' || sym === 'radial') { g.moveTo(c.x, y); g.lineTo(c.x, y + h); }
      if (sym === 'y' || sym === 'xy' || sym === 'radial') { g.moveTo(x, c.y); g.lineTo(x + w, c.y); }
      g.stroke();
      g.restore();
    }

    this.drawSelection();
    ed.tool.overlay?.(g, this, ed);
    ed.transform?.overlay(g, this);
    this.drawCursor();
  }

  drawSelection() {
    const { g, ed } = this;
    const sel = ed.painting.selection;
    if (!sel || ed.transform) return;
    const off = ed.moveOffset || { dx: 0, dy: 0 };
    if (sel.path) {
      g.save();
      const m = this.matrix().translate(off.dx, off.dy);
      g.setTransform(m);
      g.lineWidth = 1 / this.zoom;
      g.strokeStyle = '#fff';
      g.stroke(sel.path);
      g.setLineDash([4 / this.zoom, 4 / this.zoom]);
      g.lineDashOffset = -this.ants / this.zoom;
      g.strokeStyle = '#000';
      g.stroke(sel.path);
      g.restore();
    } else if (this.outline) {
      g.save();
      g.imageSmoothingEnabled = false;
      const a = this.toScreen(off.dx, off.dy);
      g.globalAlpha = this.ants % 2 ? 0.95 : 0.75;
      g.drawImage(this.outline, a.x, a.y, ed.painting.w * this.zoom, ed.painting.h * this.zoom);
      g.restore();
    }
  }

  drawCursor() {
    const { g, ed } = this;
    if (!this.cursor || ed.tool.cursor !== 'brush' || ed.transform) return;
    const r = Math.max(1, (ed.settings.size * this.zoom) / 2);
    if (r < 3) return;
    g.save();
    g.beginPath();
    g.arc(this.cursor.x, this.cursor.y, r, 0, Math.PI * 2);
    g.strokeStyle = 'rgba(255,255,255,.9)';
    g.lineWidth = 2;
    g.stroke();
    g.strokeStyle = 'rgba(0,0,0,.9)';
    g.lineWidth = 1;
    g.stroke();
    g.restore();
  }

  // ---------------------------------------------------------------- input

  bindInput() {
    const c = this.canvas;
    const touches = new Map();
    let gesture = null;   // two fingers: { d, mid, zoom }
    let panning = null;   // { x, y }
    let drawing = null;   // pointerId of the pointer that paints
    /** A finger, pen or mouse is down on the picture (painting, moving or zooming). */
    this.pressed = () => drawing !== null || panning !== null || gesture !== null || touches.size > 0;
    let space = false;

    const pt = (e) => {
      const r = c.getBoundingClientRect();
      return { sx: e.clientX - r.left, sy: e.clientY - r.top };
    };
    const imgPt = (e) => {
      const { sx, sy } = pt(e);
      const q = this.toImage(sx, sy);
      return { x: q.x, y: q.y, pressure: e.pointerType === 'pen' ? e.pressure : e.pointerType === 'touch' ? 0.5 : e.pressure || 0.5, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey };
    };
    const ed = this.ed;
    const busy = () => !ed.painting;

    c.addEventListener('pointerdown', (e) => {
      if (busy()) return;
      try { c.setPointerCapture(e.pointerId); } catch { /* not a live pointer */ }
      const { sx, sy } = pt(e);
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: sx, y: sy });
        if (touches.size === 2) {
          // A second finger: stop painting, zoom and move instead.
          if (drawing !== null) { ed.cancelTool(); drawing = null; }
          const [a, b] = [...touches.values()];
          gesture = { d: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, zoom: this.zoom };
          return;
        }
        if (touches.size > 2) return;
      }
      if (e.button === 1 || space || ed.tool.pan) {
        panning = { x: sx, y: sy };
        c.style.cursor = 'grabbing';
        return;
      }
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      drawing = e.pointerId;
      ed.pointerDown(imgPt(e), { sx, sy });
    });

    c.addEventListener('pointermove', (e) => {
      if (busy()) return;
      const { sx, sy } = pt(e);
      this.cursor = e.pointerType === 'touch' ? null : { x: sx, y: sy };
      if (touches.has(e.pointerId)) {
        touches.set(e.pointerId, { x: sx, y: sy });
        if (gesture && touches.size === 2) {
          const [a, b] = [...touches.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          this.ox += mid.x - gesture.mid.x;
          this.oy += mid.y - gesture.mid.y;
          this.setZoom(gesture.zoom * (d / Math.max(1, gesture.d)), mid);
          gesture.mid = mid;
          gesture.zoom = this.zoom;
          gesture.d = d;
          return;
        }
      }
      if (panning) {
        this.panBy(sx - panning.x, sy - panning.y);
        panning = { x: sx, y: sy };
        return;
      }
      if (drawing === e.pointerId) {
        const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        for (const ev of list.length ? list : [e]) ed.pointerMove(imgPt(ev), pt(ev));
      } else {
        ed.hover?.(imgPt(e), { sx, sy });
        if (ed.tool.cursor === 'brush') this.render();
      }
    });

    const end = (e) => {
      touches.delete(e.pointerId);
      if (touches.size < 2) gesture = null;
      if (panning) {
        panning = null;
        c.style.cursor = '';
        ed.updateCursor();
      }
      if (drawing === e.pointerId) {
        drawing = null;
        if (e.type === 'pointercancel') ed.cancelTool();
        else ed.pointerUp(imgPt(e));
      }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => { this.cursor = null; this.render(); });
    c.addEventListener('dblclick', (e) => ed.doubleClick?.(imgPt(e)));

    c.addEventListener('wheel', (e) => {
      if (busy()) return;
      e.preventDefault();
      const { sx, sy } = pt(e);
      if (e.ctrlKey || e.metaKey) this.zoomAt(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.01)), { x: sx, y: sy });
      else this.panBy(-e.deltaX, -e.deltaY);
    }, { passive: false });

    addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !e.repeat && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) {
        space = true;
        c.style.cursor = 'grab';
        e.preventDefault();
      }
    });
    addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        space = false;
        c.style.cursor = '';
        ed.updateCursor();
      }
    });
    // Safari's trackpad pinch.
    c.addEventListener('gesturestart', (e) => e.preventDefault());
  }
}

let checkerPattern = null;
function checker(g) {
  if (checkerPattern) return checkerPattern;
  const c = makeCanvas(16, 16);
  const cg = c.getContext('2d');
  cg.fillStyle = '#fff';
  cg.fillRect(0, 0, 16, 16);
  cg.fillStyle = '#d6d6d6';
  cg.fillRect(0, 0, 8, 8);
  cg.fillRect(8, 8, 8, 8);
  checkerPattern = g.createPattern(c, 'repeat');
  return checkerPattern;
}

/** Edge pixels of a mask as a black-and-white picture (for selections the wand made). */
function outlineOf(maskCanvasEl) {
  const w = maskCanvasEl.width, h = maskCanvasEl.height;
  const m = maskArray(maskCanvasEl);
  const img = new ImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (m[p] < 128) continue;
    const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 || m[p - 1] < 128 || m[p + 1] < 128 || m[p - w] < 128 || m[p + w] < 128;
    if (!edge) continue;
    const i = p * 4;
    const v = (x + y) % 4 < 2 ? 0 : 255;
    img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  const c = makeCanvas(w, h);
  c.getContext('2d').putImageData(img, 0, 0);
  return c;
}
