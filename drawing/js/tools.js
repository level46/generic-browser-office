/**
 * The tools. Each gets the editor `ed` (painting, view, settings, helpers) and pointer points in
 * picture coordinates: { x, y, pressure, shift, alt, ctrl }. A tool may show a preview while it
 * works: ed.preview = canvas that stands in for the active layer, and draw extra marks in
 * overlay(g, view) in screen coordinates.
 */
import { txt } from '../../shared/lang.js';
import { floodMask, growMask, hexToRgb, maskBounds, rgbToHex } from './pixels.js';
import { clipRect, copyCanvas, makeCanvas, maskArray, maskCanvas } from './painting.js';

// ---------------------------------------------------------------- brush tips

const tipCache = new Map();
/** A round brush tip: d × d canvas, colour with soft edge (hardness 0…1). */
function tip(d, hardness, color) {
  d = Math.max(1, Math.round(d));
  const key = `${d}|${hardness.toFixed(2)}|${color}`;
  let c = tipCache.get(key);
  if (c) return c;
  if (tipCache.size > 64) tipCache.clear();
  c = makeCanvas(d, d);
  const g = c.getContext('2d');
  const r = d / 2;
  if (hardness >= 0.99 || d <= 2) {
    g.fillStyle = color;
    g.beginPath();
    g.arc(r, r, r, 0, Math.PI * 2);
    g.fill();
  } else {
    const [R, G, B] = hexToRgb(color);
    const grad = g.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, `rgba(${R},${G},${B},1)`);
    grad.addColorStop(Math.max(0.01, hardness), `rgba(${R},${G},${B},1)`);
    grad.addColorStop(1, `rgba(${R},${G},${B},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, d, d);
  }
  tipCache.set(key, c);
  return c;
}

/** All the places a dab at (x, y) appears with the symmetry setting. */
export function mirrored(ed, x, y) {
  const { w, h } = ed.painting;
  const s = ed.settings.symmetry;
  const pts = [[x, y]];
  if (s === 'x' || s === 'xy') pts.push([w - x, y]);
  if (s === 'y' || s === 'xy') pts.push([x, h - y]);
  if (s === 'xy') pts.push([w - x, h - y]);
  if (s === 'radial') {
    const n = Math.max(2, ed.settings.radial | 0);
    const cx = w / 2, cy = h / 2;
    for (let k = 1; k < n; k++) {
      const a = (k * 2 * Math.PI) / n;
      const dx = x - cx, dy = y - cy;
      pts.push([cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)]);
    }
  }
  return pts;
}

/** Grows a rectangle {x0,y0,x1,y1} to hold a dab. */
const grow = (b, x, y, r) => {
  b.x0 = Math.min(b.x0, x - r); b.y0 = Math.min(b.y0, y - r);
  b.x1 = Math.max(b.x1, x + r); b.y1 = Math.max(b.y1, y + r);
};
const boxRect = (b) => ({ x: b.x0 - 2, y: b.y0 - 2, w: b.x1 - b.x0 + 4, h: b.y1 - b.y0 + 4 });

/** The selection-clipped copy of `buffer` (or the buffer itself without a selection). */
function clipped(ed, buffer) {
  const sel = ed.painting.selection;
  if (!sel) return buffer;
  const c = copyCanvas(buffer);
  const g = c.getContext('2d');
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(sel.canvas, 0, 0);
  return c;
}

/** The active layer with a stroke buffer on top: what the layer will look like when the stroke ends. */
function withBuffer(ed, layer, buffer, alpha, op) {
  const c = ed.scratch(layer.canvas.width, layer.canvas.height);
  const g = c.getContext('2d');
  g.globalCompositeOperation = 'copy';
  g.drawImage(layer.canvas, 0, 0);
  g.globalCompositeOperation = op;
  g.globalAlpha = alpha;
  g.drawImage(clipped(ed, buffer), 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  return c;
}

/** Leave pixels outside the selection as they were before (for tools that paint straight onto the layer). */
function keepOutsideSelection(ed, layer, before) {
  const sel = ed.painting.selection;
  if (!sel) return;
  const inside = copyCanvas(layer.canvas);
  const ig = inside.getContext('2d');
  ig.globalCompositeOperation = 'destination-in';
  ig.drawImage(sel.canvas, 0, 0);
  const g = layer.ctx;
  g.globalCompositeOperation = 'copy';
  g.drawImage(before, 0, 0);
  g.globalCompositeOperation = 'destination-out';
  g.drawImage(sel.canvas, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.drawImage(inside, 0, 0);
}

function editable(ed) {
  const l = ed.painting.layer;
  if (!l.visible) { ed.toast(txt('Die Ebene ist ausgeblendet')); return null; }
  if (l.locked) { ed.toast(txt('Die Ebene ist gesperrt')); return null; }
  return l;
}

// ---------------------------------------------------------------- painting with a brush

/**
 * Brush-like tools paint dabs into a buffer the size of the picture; the buffer joins the layer
 * at the end with the tool's opacity, so overlapping dabs within one stroke don't darken.
 */
function brushTool({ id, name, key, icon, kind, options }) {
  let st = null;
  return {
    id, name, key, icon, cursor: 'brush', options,
    down(ed, p) {
      if (p.alt && kind !== 'erase' && kind !== 'clone') return pickColor(ed, p);
      const layer = editable(ed);
      if (!layer) return;
      const s = ed.settings;
      if (kind === 'clone') {
        if (p.alt || !ed.cloneSource) {
          ed.cloneSource = { x: p.x, y: p.y };
          ed.toast(txt('Quelle gesetzt – jetzt an anderer Stelle malen'));
          ed.render();
          return;
        }
      }
      const buffer = ed.scratch(ed.painting.w, ed.painting.h, 'buffer');
      buffer.getContext('2d').clearRect(0, 0, buffer.width, buffer.height);
      st = {
        layer, buffer, g: buffer.getContext('2d'), before: copyCanvas(layer.canvas),
        last: p, rest: 0, box: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
        alpha: s.opacity / 100,
        op: kind === 'erase' ? 'destination-out' : 'source-over',
        color: s.color,
        off: kind === 'clone' ? { x: ed.cloneSource.x - p.x, y: ed.cloneSource.y - p.y } : null,
        timer: null,
      };
      dab(ed, p.x, p.y, p.pressure);
      if (kind === 'airbrush') st.timer = setInterval(() => { dab(ed, st.last.x, st.last.y, st.last.pressure); show(ed); }, 40);
      show(ed);
    },
    move(ed, p) {
      if (!st) return;
      const s = ed.settings;
      const size = Math.max(1, s.size);
      const step = kind === 'pencil' ? 1 : Math.max(1, size * (s.spacing / 100));
      const dx = p.x - st.last.x, dy = p.y - st.last.y;
      const dist = Math.hypot(dx, dy);
      let t = step - st.rest;
      while (t <= dist) {
        const k = t / dist;
        dab(ed, st.last.x + dx * k, st.last.y + dy * k, st.last.pressure + (p.pressure - st.last.pressure) * k);
        t += step;
      }
      st.rest = dist - (t - step);
      st.last = p;
      show(ed);
    },
    up(ed) {
      if (!st) return;
      clearInterval(st.timer);
      const { layer, before, buffer, alpha, op } = st;
      const g = layer.ctx;
      g.globalCompositeOperation = op;
      g.globalAlpha = alpha;
      g.drawImage(clipped(ed, buffer), 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      ed.preview = null;
      ed.painting.commitPixels(layer, before, name, boxRect(st.box));
      st = null;
    },
    cancel(ed) {
      if (!st) return;
      clearInterval(st.timer);
      st = null;
      ed.preview = null;
      ed.render();
    },
    overlay(g, view, ed) {
      if (kind === 'clone' && ed.cloneSource) {
        const at = st?.off ? { x: st.last.x + st.off.x, y: st.last.y + st.off.y } : ed.cloneSource;
        const q = view.toScreen(at.x, at.y);
        g.strokeStyle = '#fff';
        g.lineWidth = 3;
        cross(g, q.x, q.y);
        g.strokeStyle = '#000';
        g.lineWidth = 1;
        cross(g, q.x, q.y);
      }
    },
  };

  function show(ed) {
    ed.preview = withBuffer(ed, st.layer, st.buffer, st.alpha, st.op);
    ed.render();
  }

  function dab(ed, x, y, pressure) {
    const s = ed.settings;
    const pr = s.pressure && pressure > 0 && pressure !== 0.5 ? pressure : 1;
    const size = Math.max(1, s.size * (s.pressure ? 0.15 + 0.85 * pr : 1));
    const g = st.g;
    for (const [px, py] of mirrored(ed, x, y)) {
      grow(st.box, px, py, size / 2 + 1);
      if (kind === 'pencil') {
        g.fillStyle = st.color;
        const d = Math.max(1, Math.round(size));
        g.fillRect(Math.round(px - d / 2), Math.round(py - d / 2), d, d);
        continue;
      }
      const hard = kind === 'marker' ? 0.98 : s.hardness / 100;
      if (kind === 'clone') {
        const d = Math.max(2, Math.round(size));
        const tmp = ed.scratch(d, d, 'clone');
        const tg = tmp.getContext('2d');
        tg.globalCompositeOperation = 'copy';
        tg.drawImage(st.before, px + st.off.x - d / 2, py + st.off.y - d / 2, d, d, 0, 0, d, d);
        tg.globalCompositeOperation = 'destination-in';
        tg.drawImage(tip(d, hard, '#000000'), 0, 0);
        tg.globalCompositeOperation = 'source-over';
        g.globalAlpha = s.flow / 100;
        g.drawImage(tmp, px - d / 2, py - d / 2);
        g.globalAlpha = 1;
        continue;
      }
      const flow = kind === 'airbrush' ? (s.flow / 100) * 0.25 * pr : kind === 'marker' ? 1 : s.flow / 100;
      g.globalAlpha = flow;
      g.drawImage(tip(size, hard, kind === 'erase' ? '#000000' : st.color), px - size / 2, py - size / 2, size, size);
      g.globalAlpha = 1;
    }
  }
}

function cross(g, x, y) {
  g.beginPath();
  g.moveTo(x - 8, y); g.lineTo(x + 8, y);
  g.moveTo(x, y - 8); g.lineTo(x, y + 8);
  g.stroke();
}

// ---------------------------------------------------------------- smudge

function smudgeTool() {
  let st = null;
  const take = (ed, p) => {
    const d = st.d;
    const g = st.carry.getContext('2d');
    g.globalAlpha = 1 - st.strength;
    g.drawImage(st.layer.canvas, p.x - d / 2, p.y - d / 2, d, d, 0, 0, d, d);
    g.globalAlpha = 1;
  };
  return {
    id: 'smudge', name: txt('Wischfinger'), key: 'R', cursor: 'brush', options: ['size', 'hardness', 'strength'],
    icon: '<path d="M8 14V6.5a1.5 1.5 0 0 1 3 0V12M11 11V5.5a1.5 1.5 0 0 1 3 0V11M14 11V7a1.5 1.5 0 0 1 3 0v6c0 4-2.5 7-6 7-2.5 0-4-1-5.5-3L3 13.5a1.4 1.4 0 0 1 2-2L8 14"/>',
    down(ed, p) {
      const layer = editable(ed);
      if (!layer) return;
      const d = Math.max(2, Math.round(ed.settings.size));
      st = { layer, before: copyCanvas(layer.canvas), d, last: p, strength: ed.settings.strength / 100, carry: makeCanvas(d, d), box: { x0: p.x, y0: p.y, x1: p.x, y1: p.y } };
      st.carry.getContext('2d').drawImage(layer.canvas, p.x - d / 2, p.y - d / 2, d, d, 0, 0, d, d);
    },
    move(ed, p) {
      if (!st) return;
      const d = st.d;
      const step = Math.max(1, d / 8);
      const dist = Math.hypot(p.x - st.last.x, p.y - st.last.y);
      const n = Math.max(1, Math.floor(dist / step));
      const mask = tip(d, ed.settings.hardness / 100, '#000000');
      const tmp = ed.scratch(d, d, 'smudge');
      const tg = tmp.getContext('2d');
      for (let i = 1; i <= n; i++) {
        const q = { x: st.last.x + ((p.x - st.last.x) * i) / n, y: st.last.y + ((p.y - st.last.y) * i) / n };
        tg.globalCompositeOperation = 'copy';
        tg.drawImage(st.carry, 0, 0);
        tg.globalCompositeOperation = 'destination-in';
        tg.drawImage(mask, 0, 0);
        const g = st.layer.ctx;
        g.globalAlpha = st.strength;
        g.drawImage(tmp, q.x - d / 2, q.y - d / 2);
        g.globalAlpha = 1;
        take(ed, q);
        grow(st.box, q.x, q.y, d / 2 + 1);
      }
      st.last = p;
      ed.painting.changed('pixels');
    },
    up(ed) {
      if (!st) return;
      keepOutsideSelection(ed, st.layer, st.before);
      ed.painting.commitPixels(st.layer, st.before, txt('Wischfinger'), boxRect(st.box));
      st = null;
    },
    cancel(ed) {
      if (!st) return;
      st.layer.ctx.globalCompositeOperation = 'copy';
      st.layer.ctx.drawImage(st.before, 0, 0);
      st.layer.ctx.globalCompositeOperation = 'source-over';
      st = null;
      ed.painting.changed('pixels');
    },
  };
}

// ---------------------------------------------------------------- colour picker and fill

export function pickColor(ed, p, toSecond = false) {
  const x = Math.floor(p.x), y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= ed.painting.w || y >= ed.painting.h) return;
  const src = ed.settings.sampleAll ? ed.flat() : ed.painting.layer.canvas;
  const [r, g, b, a] = src.getContext('2d').getImageData(x, y, 1, 1).data;
  if (a === 0) return;
  ed.setColor(rgbToHex(r, g, b), toSecond);
}

const pickerTool = {
  id: 'picker', name: txt('Pipette'), key: 'I', cursor: 'crosshair', options: ['sampleAll'],
  icon: '<path d="M14.5 4.5l5 5M17 2.5a2.1 2.1 0 0 1 3 3L17.5 8l-2-2zM15.5 6l-9.5 9.5L5 19l3.5-1 9.5-9.5"/>',
  down(ed, p) { pickColor(ed, p, p.alt); },
  move(ed, p) { pickColor(ed, p, p.alt); },
  up() {},
};

const fillTool = {
  id: 'fill', name: txt('Füllen'), key: 'G', cursor: 'crosshair', options: ['tolerance', 'contiguous', 'sampleAll', 'opacity'],
  icon: '<path d="M5 12l7-7 7 7-7 7z"/><path d="M19.5 15s1.5 2 1.5 3a1.5 1.5 0 0 1-3 0c0-1 1.5-3 1.5-3z"/>',
  down(ed, p) {
    if (p.alt) return pickColor(ed, p);
    const layer = editable(ed);
    if (!layer) return;
    const { w, h } = ed.painting;
    const s = ed.settings;
    const src = s.sampleAll ? ed.flat() : layer.canvas;
    let mask = floodMask(src.getContext('2d').getImageData(0, 0, w, h).data, w, h, p.x, p.y, s.tolerance, s.contiguous);
    mask = growMask(mask, w, h);
    const sel = ed.painting.selectionMask();
    if (sel) for (let i = 0; i < mask.length; i++) mask[i] = Math.min(mask[i], sel[i]);
    const bounds = maskBounds(mask, w, h);
    if (!bounds) return;
    const [r, g, b] = hexToRgb(s.color);
    const img = new ImageData(w, h);
    for (let i = 0, j = 0; i < mask.length; i++, j += 4) if (mask[i]) { img.data[j] = r; img.data[j + 1] = g; img.data[j + 2] = b; img.data[j + 3] = mask[i]; }
    const fill = makeCanvas(w, h);
    fill.getContext('2d').putImageData(img, 0, 0);
    ed.painting.editLayer(layer, txt('Füllen'), (ctx) => {
      ctx.globalAlpha = s.opacity / 100;
      ctx.drawImage(fill, 0, 0);
      ctx.globalAlpha = 1;
    }, bounds);
  },
  move() {},
  up() {},
};

// ---------------------------------------------------------------- drag tools: gradient, shapes

/** A tool that draws one thing from where you press to where you let go, into a buffer. */
function dragTool({ id, name, key, icon, options, draw, label }) {
  let st = null;
  return {
    id, name, key, icon, options, cursor: 'crosshair',
    down(ed, p) {
      if (p.alt && id === 'gradient') return pickColor(ed, p);
      const layer = editable(ed);
      if (!layer) return;
      const buffer = ed.scratch(ed.painting.w, ed.painting.h, 'buffer');
      st = { layer, buffer, a: p, b: p, before: copyCanvas(layer.canvas) };
    },
    move(ed, p) {
      if (!st) return;
      st.b = p;
      const g = st.buffer.getContext('2d');
      g.clearRect(0, 0, st.buffer.width, st.buffer.height);
      draw(g, ed, st.a, p);
      ed.preview = withBuffer(ed, st.layer, st.buffer, ed.settings.opacity / 100, 'source-over');
      ed.render();
    },
    up(ed) {
      if (!st) return;
      const { layer, before, buffer, a, b } = st;
      st = null;
      ed.preview = null;
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1) return ed.render();
      const g = layer.ctx;
      g.globalAlpha = ed.settings.opacity / 100;
      g.drawImage(clipped(ed, buffer), 0, 0);
      g.globalAlpha = 1;
      ed.painting.commitPixels(layer, before, label || name);
    },
    cancel(ed) {
      st = null;
      ed.preview = null;
      ed.render();
    },
    overlay(g, view) {
      if (!st || id !== 'gradient') return;
      const a = view.toScreen(st.a.x, st.a.y), b = view.toScreen(st.b.x, st.b.y);
      g.strokeStyle = '#fff'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke();
    },
  };
}

/** Snap b to 45° steps from a (Shift). */
function snap45(a, b) {
  const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return { ...b, x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
}
/** The box of a shape: Shift makes it square, Alt draws from the centre. */
function shapeBox(a, b) {
  let w = b.x - a.x, h = b.y - a.y;
  if (b.shift) {
    const m = Math.max(Math.abs(w), Math.abs(h));
    w = Math.sign(w || 1) * m;
    h = Math.sign(h || 1) * m;
  }
  return b.alt ? { x: a.x - w, y: a.y - h, w: w * 2, h: h * 2 } : { x: a.x, y: a.y, w, h };
}

function strokeAndFill(g, ed, path) {
  const s = ed.settings;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  if (s.shapeMode !== 'stroke') {
    g.fillStyle = s.shapeMode === 'both' ? s.color2 : s.color;
    g.fill(path);
  }
  if (s.shapeMode !== 'fill') {
    g.strokeStyle = s.color;
    g.lineWidth = Math.max(1, s.size);
    g.stroke(path);
  }
}

const gradientTool = dragTool({
  id: 'gradient', name: txt('Verlauf'), key: 'G', options: ['gradientType', 'gradientColors', 'opacity'],
  icon: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16M4 14h16" opacity=".5"/>',
  draw(g, ed, a, b) {
    if (b.shift) b = snap45(a, b);
    const s = ed.settings;
    const grad = s.gradientType === 'radial'
      ? g.createRadialGradient(a.x, a.y, 0, a.x, a.y, Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)))
      : g.createLinearGradient(a.x, a.y, b.x, b.y);
    const [r, gg, bb] = hexToRgb(s.color);
    grad.addColorStop(0, s.color);
    grad.addColorStop(1, s.gradientColors === 'fade' ? `rgba(${r},${gg},${bb},0)` : s.color2);
    g.fillStyle = grad;
    g.fillRect(0, 0, ed.painting.w, ed.painting.h);
  },
});

const lineTool = dragTool({
  id: 'line', name: txt('Linie'), key: 'L', options: ['size', 'opacity', 'arrow'],
  icon: '<path d="M5 19L19 5"/>',
  draw(g, ed, a, b) {
    if (b.shift) b = snap45(a, b);
    const s = ed.settings;
    g.strokeStyle = s.color;
    g.fillStyle = s.color;
    g.lineWidth = Math.max(1, s.size);
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.stroke();
    if (s.arrow) {
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      const len = Math.max(10, s.size * 4);
      g.beginPath();
      g.moveTo(b.x, b.y);
      g.lineTo(b.x - len * Math.cos(ang - 0.45), b.y - len * Math.sin(ang - 0.45));
      g.lineTo(b.x - len * Math.cos(ang + 0.45), b.y - len * Math.sin(ang + 0.45));
      g.closePath();
      g.fill();
    }
  },
});

const rectTool = dragTool({
  id: 'rect', name: txt('Rechteck'), key: 'U', options: ['shapeMode', 'size', 'radius', 'opacity'],
  icon: '<rect x="4" y="6" width="16" height="12" rx="1.5"/>',
  draw(g, ed, a, b) {
    const r = shapeBox(a, b);
    const path = new Path2D();
    const rad = Math.min(ed.settings.radius, Math.abs(r.w) / 2, Math.abs(r.h) / 2);
    if (rad > 0 && path.roundRect) path.roundRect(Math.min(r.x, r.x + r.w), Math.min(r.y, r.y + r.h), Math.abs(r.w), Math.abs(r.h), rad);
    else path.rect(r.x, r.y, r.w, r.h);
    strokeAndFill(g, ed, path);
  },
});

const ellipseTool = dragTool({
  id: 'ellipse', name: 'Ellipse', key: 'U', options: ['shapeMode', 'size', 'opacity'],
  icon: '<ellipse cx="12" cy="12" rx="8" ry="6"/>',
  draw(g, ed, a, b) {
    const r = shapeBox(a, b);
    const path = new Path2D();
    path.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.abs(r.w / 2), Math.abs(r.h / 2), 0, 0, Math.PI * 2);
    strokeAndFill(g, ed, path);
  },
});

/** Stars, polygons, hearts and arrows as paths in a box. */
export function shapePath(kind, r, points = 5) {
  const p = new Path2D();
  const x = Math.min(r.x, r.x + r.w), y = Math.min(r.y, r.y + r.h), w = Math.abs(r.w), h = Math.abs(r.h);
  const cx = x + w / 2, cy = y + h / 2;
  if (kind === 'star' || kind === 'polygon') {
    const n = Math.max(3, points | 0);
    const steps = kind === 'star' ? n * 2 : n;
    for (let i = 0; i < steps; i++) {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / steps;
      const k = kind === 'star' && i % 2 ? 0.45 : 1;
      const px = cx + (w / 2) * k * Math.cos(a), py = cy + (h / 2) * k * Math.sin(a);
      if (i) p.lineTo(px, py); else p.moveTo(px, py);
    }
    p.closePath();
  } else if (kind === 'heart') {
    p.moveTo(cx, y + h * 0.3);
    p.bezierCurveTo(cx, y, x, y, x, y + h * 0.32);
    p.bezierCurveTo(x, y + h * 0.62, cx, y + h * 0.8, cx, y + h);
    p.bezierCurveTo(cx, y + h * 0.8, x + w, y + h * 0.62, x + w, y + h * 0.32);
    p.bezierCurveTo(x + w, y, cx, y, cx, y + h * 0.3);
    p.closePath();
  } else if (kind === 'arrow') {
    p.moveTo(x, y + h * 0.3); p.lineTo(x + w * 0.6, y + h * 0.3); p.lineTo(x + w * 0.6, y);
    p.lineTo(x + w, cy); p.lineTo(x + w * 0.6, y + h); p.lineTo(x + w * 0.6, y + h * 0.7);
    p.lineTo(x, y + h * 0.7); p.closePath();
  } else if (kind === 'bubble') {
    const rad = Math.min(w, h) * 0.15;
    const bh = h * 0.78;
    p.moveTo(x + rad, y); p.lineTo(x + w - rad, y); p.quadraticCurveTo(x + w, y, x + w, y + rad);
    p.lineTo(x + w, y + bh - rad); p.quadraticCurveTo(x + w, y + bh, x + w - rad, y + bh);
    p.lineTo(x + w * 0.4, y + bh); p.lineTo(x + w * 0.2, y + h); p.lineTo(x + w * 0.25, y + bh);
    p.lineTo(x + rad, y + bh); p.quadraticCurveTo(x, y + bh, x, y + bh - rad);
    p.lineTo(x, y + rad); p.quadraticCurveTo(x, y, x + rad, y); p.closePath();
  }
  return p;
}

const shapeTool = dragTool({
  id: 'shape', name: txt('Form'), key: 'U', options: ['shapeKind', 'shapeMode', 'size', 'opacity'],
  icon: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
  draw(g, ed, a, b) {
    strokeAndFill(g, ed, shapePath(ed.settings.shapeKind, shapeBox(a, b), ed.settings.points));
  },
});

// ---------------------------------------------------------------- text

const textTool = {
  id: 'text', name: 'Text', key: 'T', cursor: 'text', options: ['font', 'fontSize', 'bold', 'italic', 'align'],
  icon: '<path d="M5 6V4.5h14V6M12 4.5v15M9 19.5h6"/>',
  async down(ed, p) {
    if (ed.painting.layer.locked) return ed.toast(txt('Die Ebene ist gesperrt'));
    const text = await ed.askText();
    if (!text) return;
    const s = ed.settings;
    const c = makeCanvas(ed.painting.w, ed.painting.h);
    const g = c.getContext('2d');
    g.font = `${s.italic ? 'italic ' : ''}${s.bold ? 'bold ' : ''}${s.fontSize}px ${s.font}`;
    g.fillStyle = s.color;
    g.textAlign = s.align;
    g.textBaseline = 'top';
    text.split('\n').forEach((line, i) => g.fillText(line, p.x, p.y + i * s.fontSize * 1.2));
    ed.painting.addLayer(`Text: ${text.split('\n')[0].slice(0, 30)}`, { canvas: c, label: 'Text' });
  },
  move() {},
  up() {},
};

// ---------------------------------------------------------------- selections

/** Combine a new shape (mask canvas) with the selection: replace, add (Shift) or subtract (Alt). */
function combine(ed, shape, path, p, label) {
  const { w, h, selection } = ed.painting;
  let mode = ed.settings.selectMode;
  if (p.shift) mode = 'add';
  if (p.alt) mode = 'subtract';
  if (mode === 'replace' || !selection) {
    if (mode === 'subtract') return;
    return ed.painting.setSelection({ canvas: shape, path }, label);
  }
  const c = copyCanvas(selection.canvas);
  const g = c.getContext('2d');
  if (mode === 'intersect') {
    g.globalCompositeOperation = 'destination-in';
  } else {
    g.globalCompositeOperation = mode === 'subtract' ? 'destination-out' : 'source-over';
  }
  g.drawImage(shape, 0, 0);
  const keepPath = selection.path && path && mode === 'add' ? (() => { const pp = new Path2D(selection.path); pp.addPath(path); return pp; })() : null;
  ed.painting.setSelection({ canvas: c, path: keepPath }, label);
  void w; void h;
}

function shapeMask(ed, path) {
  const c = makeCanvas(ed.painting.w, ed.painting.h);
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fill(path);
  return c;
}

function selectTool({ id, name, key, icon, make }) {
  let st = null;
  return {
    id, name, key, icon, cursor: 'crosshair', options: ['selectMode'],
    down(ed, p) { st = { a: p, b: p, pts: [p] }; },
    move(ed, p) {
      if (!st) return;
      st.b = p;
      st.pts.push(p);
      ed.render();
    },
    up(ed, p) {
      if (!st) return;
      const s = st;
      st = null;
      if (id !== 'lasso' && Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) < 2) {
        // A click without dragging drops the selection.
        if (!p.shift && !p.alt) ed.painting.deselect();
        return ed.render();
      }
      if (id === 'lasso' && s.pts.length < 3) return ed.render();
      const path = make(s);
      combine(ed, shapeMask(ed, path), path, p, name);
    },
    cancel(ed) { st = null; ed.render(); },
    overlay(g, view) {
      if (!st) return;
      const path = make(st);
      g.save();
      const m = view.matrix();
      g.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
      g.lineWidth = 1 / view.zoom;
      g.strokeStyle = '#fff';
      g.stroke(path);
      g.setLineDash([4 / view.zoom, 4 / view.zoom]);
      g.strokeStyle = '#000';
      g.stroke(path);
      g.restore();
    },
  };
}

const rectSelect = selectTool({
  id: 'select-rect', name: txt('Rechteckauswahl'), key: 'M',
  icon: '<rect x="4" y="5" width="16" height="14" stroke-dasharray="3 2.5"/>',
  make: ({ a, b }) => { const r = shapeBox(a, b); const p = new Path2D(); p.rect(r.x, r.y, r.w, r.h); return p; },
});
const ellipseSelect = selectTool({
  id: 'select-ellipse', name: txt('Ellipsenauswahl'), key: 'M',
  icon: '<ellipse cx="12" cy="12" rx="8" ry="6.5" stroke-dasharray="3 2.5"/>',
  make: ({ a, b }) => { const r = shapeBox(a, b); const p = new Path2D(); p.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.abs(r.w / 2), Math.abs(r.h / 2), 0, 0, Math.PI * 2); return p; },
});
const lassoSelect = selectTool({
  id: 'lasso', name: 'Lasso', key: 'O',
  icon: '<path d="M7 17c-2-1.5-3-3.3-3-5.2C4 7.5 7.6 4.5 12 4.5s8 2.9 8 6.6-3.6 6.6-8 6.6c-1.2 0-2.3-.2-3.3-.6" stroke-dasharray="3 2.5"/><path d="M8 17c0 1.5-.8 2.6-2 3"/>',
  make: ({ pts }) => { const p = new Path2D(); pts.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y))); p.closePath(); return p; },
});

const wandTool = {
  id: 'wand', name: txt('Zauberstab'), key: 'W', cursor: 'crosshair', options: ['selectMode', 'tolerance', 'contiguous', 'sampleAll'],
  icon: '<path d="M4 20L14 10M15.5 3.5v3M15.5 13.5v3M19.5 8.5h-3M11.5 8.5h-3M18.3 5.7l-1.4 1.4M14.1 9.9l-1.4 1.4M18.3 11.3l-1.4-1.4"/>',
  down(ed, p) {
    const { w, h } = ed.painting;
    const s = ed.settings;
    const src = s.sampleAll ? ed.flat() : ed.painting.layer.canvas;
    const mask = floodMask(src.getContext('2d').getImageData(0, 0, w, h).data, w, h, p.x, p.y, s.tolerance, s.contiguous);
    if (!maskBounds(mask, w, h)) return;
    combine(ed, maskCanvas(mask, w, h), null, p, txt('Zauberstab'));
  },
  move() {},
  up() {},
};

// ---------------------------------------------------------------- move

const moveTool = {
  id: 'move', name: txt('Verschieben'), key: 'V', cursor: 'move', options: [],
  icon: '<path d="M12 3v18M3 12h18M12 3l-2.5 2.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5"/>',
  st: null,
  down(ed, p) {
    const layer = editable(ed);
    if (!layer) return;
    this.st = startMove(ed, layer, p);
  },
  move(ed, p) {
    if (!this.st) return;
    moveTo(ed, this.st, p.x - this.st.a.x, p.y - this.st.a.y, p.shift);
  },
  up(ed) {
    if (!this.st) return;
    finishMove(ed, this.st);
    this.st = null;
  },
  cancel(ed) {
    if (!this.st) return;
    moveTo(ed, this.st, 0, 0);
    this.st = null;
  },
  /** Arrow keys move by one pixel (Shift: ten). */
  nudge(ed, dx, dy) {
    const layer = editable(ed);
    if (!layer) return;
    const st = startMove(ed, layer, { x: 0, y: 0 });
    moveTo(ed, st, dx, dy);
    finishMove(ed, st);
  },
};

function startMove(ed, layer, p) {
  const before = copyCanvas(layer.canvas);
  const sel = ed.painting.selection;
  let float = null, base = before;
  if (sel) {
    float = copyCanvas(before);
    const fg = float.getContext('2d');
    fg.globalCompositeOperation = 'destination-in';
    fg.drawImage(sel.canvas, 0, 0);
    base = copyCanvas(before);
    const bg = base.getContext('2d');
    bg.globalCompositeOperation = 'destination-out';
    bg.drawImage(sel.canvas, 0, 0);
  }
  return { layer, before, float, base, sel, a: p, dx: 0, dy: 0 };
}
function moveTo(ed, st, dx, dy, axis = false) {
  if (axis) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
  st.dx = Math.round(dx);
  st.dy = Math.round(dy);
  const g = st.layer.ctx;
  g.clearRect(0, 0, ed.painting.w, ed.painting.h);
  if (st.float) {
    g.drawImage(st.base, 0, 0);
    g.drawImage(st.float, st.dx, st.dy);
  } else {
    g.drawImage(st.before, st.dx, st.dy);
  }
  ed.moveOffset = st.sel ? { dx: st.dx, dy: st.dy } : null;
  ed.painting.changed('pixels');
}
function finishMove(ed, st) {
  ed.moveOffset = null;
  if (!st.dx && !st.dy) return;
  let sel;
  if (st.sel) {
    const c = makeCanvas(ed.painting.w, ed.painting.h);
    c.getContext('2d').drawImage(st.sel.canvas, st.dx, st.dy);
    let path = null;
    if (st.sel.path) {
      path = new Path2D();
      path.addPath(st.sel.path, new DOMMatrix().translate(st.dx, st.dy));
    }
    sel = { canvas: c, path };
  }
  ed.painting.commitPixels(st.layer, st.before, txt('Verschieben'), null, sel);
}

// ---------------------------------------------------------------- crop, hand and zoom

const cropTool = {
  id: 'crop', name: txt('Zuschneiden'), key: 'C', cursor: 'crosshair', options: ['cropApply'],
  icon: '<path d="M6 2v16h16M2 6h16v16"/>',
  st: null,
  down(ed, p) { this.st = { a: p, b: p, dragging: true }; },
  move(ed, p) {
    if (!this.st?.dragging) return;
    this.st.b = p;
    ed.render();
  },
  up(ed) {
    if (this.st) this.st.dragging = false;
    ed.cropRect = this.rect(ed);
    ed.render();
  },
  rect(ed) {
    if (!this.st) return null;
    const r = shapeBox(this.st.a, this.st.b);
    return clipRect(r, ed.painting.w, ed.painting.h);
  },
  apply(ed) {
    const r = this.rect(ed);
    this.st = null;
    ed.cropRect = null;
    if (r && r.w > 1 && r.h > 1) ed.painting.crop(r);
    ed.fit();
  },
  cancel(ed) { this.st = null; ed.cropRect = null; ed.render(); },
  overlay(g, view, ed) {
    const r = this.rect(ed);
    if (!r) return;
    const a = view.toScreen(r.x, r.y), b = view.toScreen(r.x + r.w, r.y + r.h);
    g.fillStyle = 'rgba(0,0,0,.5)';
    g.beginPath();
    g.rect(0, 0, g.canvas.width, g.canvas.height);
    g.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    g.fill('evenodd');
    g.strokeStyle = '#fff';
    g.lineWidth = 1;
    g.strokeRect(a.x + 0.5, a.y + 0.5, b.x - a.x, b.y - a.y);
    g.fillStyle = '#fff';
    g.font = '12px system-ui';
    g.fillText(`${r.w} × ${r.h}`, a.x + 6, Math.max(14, a.y - 6));
  },
};

const handTool = {
  id: 'hand', name: 'Hand', key: 'H', cursor: 'grab', options: [],
  icon: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5V4a1.5 1.5 0 0 1 3 0v6.5M14 10.5V5.5a1.5 1.5 0 0 1 3 0V12M17 9.5a1.5 1.5 0 0 1 3 0V14c0 4-3 7-7 7-3 0-4.5-1.3-6-3.5L4 13.5a1.4 1.4 0 0 1 2.2-1.7L8 14"/>',
  pan: true,
  down() {}, move() {}, up() {},
};

const zoomTool = {
  id: 'zoom', name: txt('Lupe'), key: 'Z', cursor: 'zoom-in', options: [],
  icon: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5M8 10.5h5M10.5 8v5"/>',
  down(ed, p) { ed.view.zoomAt(p.alt ? 1 / 1.5 : 1.5, ed.view.toScreen(p.x, p.y)); },
  move() {}, up() {},
};

// ---------------------------------------------------------------- the list

export const TOOLS = [
  moveTool,
  rectSelect, ellipseSelect, lassoSelect, wandTool,
  cropTool,
  brushTool({ id: 'brush', name: txt('Pinsel'), key: 'B', kind: 'brush', options: ['size', 'hardness', 'opacity', 'flow', 'pressure', 'symmetry'],
    icon: '<path d="M14.5 4.5l5 5L11 18l-5-5z"/><path d="M6 13c-2 0-3 1.5-3 3.5S2 20 2 20s4 .5 5.5-1 1.5-3 1.5-3"/>' }),
  brushTool({ id: 'pencil', name: txt('Bleistift'), key: 'N', kind: 'pencil', options: ['size', 'opacity', 'pressure', 'symmetry'],
    icon: '<path d="M4 20l1.2-4.4L15.8 5a2 2 0 0 1 2.8 0l.4.4a2 2 0 0 1 0 2.8L8.4 18.8z"/><path d="M14 7l3 3"/>' }),
  brushTool({ id: 'airbrush', name: 'Airbrush', key: 'J', kind: 'airbrush', options: ['size', 'hardness', 'opacity', 'flow', 'pressure', 'symmetry'],
    icon: '<path d="M4 15l7-7 3 3-7 7H4z"/><circle cx="17" cy="5" r=".8"/><circle cx="19.5" cy="8" r=".8"/><circle cx="16" cy="9" r=".8"/><circle cx="20" cy="4" r=".8"/>' }),
  brushTool({ id: 'marker', name: 'Marker', key: 'K', kind: 'marker', options: ['size', 'opacity', 'symmetry'],
    icon: '<path d="M9 15l-3 5h5l2-3M9 15l6-11 4 2.2-6 10.8z"/>' }),
  brushTool({ id: 'eraser', name: txt('Radierer'), key: 'E', kind: 'erase', options: ['size', 'hardness', 'opacity', 'flow', 'pressure', 'symmetry'],
    icon: '<path d="M8.5 19.5h11M4.6 14.6l9-9a2 2 0 0 1 2.8 0l2.5 2.5a2 2 0 0 1 0 2.8l-8.5 8.6H8.5l-3.9-3.9a1.4 1.4 0 0 1 0-1"/>' }),
  smudgeTool(),
  brushTool({ id: 'clone', name: txt('Kopierstempel'), key: 'S', kind: 'clone', options: ['size', 'hardness', 'flow', 'opacity', 'cloneHint'],
    icon: '<path d="M9 13V9a3 3 0 0 1 6 0v4M6 13h12v3H6zM5 19h14"/>' }),
  fillTool, gradientTool,
  lineTool, rectTool, ellipseTool, shapeTool,
  textTool, pickerTool,
  handTool, zoomTool,
];
export const toolById = (id) => TOOLS.find((t) => t.id === id);
