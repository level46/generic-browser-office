/**
 * Pure pixel work for Zeichnen, on RGBA byte arrays (ImageData.data): colour adjustments,
 * filters, flood fill and selection masks. No DOM, so the tests run in Node.
 * Every function that takes `mask` only changes pixels where mask > 0, blending by mask/255.
 */
import { txt } from '../../shared/lang.js';


export const clamp = (v, lo = 0, hi = 255) => (v < lo ? lo : v > hi ? hi : v);

/** Blend `out` back towards `orig` outside the selection (mask 0 keeps orig, 255 keeps out). */
export function applyMask(orig, out, mask) {
  if (!mask) return out;
  for (let i = 0, p = 0; p < mask.length; p++, i += 4) {
    const m = mask[p];
    if (m === 255) continue;
    if (m === 0) {
      out[i] = orig[i]; out[i + 1] = orig[i + 1]; out[i + 2] = orig[i + 2]; out[i + 3] = orig[i + 3];
      continue;
    }
    const k = m / 255;
    for (let c = 0; c < 4; c++) out[i + c] = orig[i + c] + (out[i + c] - orig[i + c]) * k;
  }
  return out;
}

// ---------------------------------------------------------------- colour spaces

export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

export function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

export const hexToRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
export const rgbToHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(clamp(v)).toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------- adjustments (per pixel)

/** Apply fn(r, g, b) -> [r, g, b] to every pixel that is not fully transparent. */
function perPixel(d, fn) {
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const [r, g, b] = fn(d[i], d[i + 1], d[i + 2]);
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
  }
  return d;
}

/** brightness and contrast in -100…100. */
export function brightnessContrast(d, brightness, contrast) {
  const b = brightness * 2.55;
  const c = (contrast / 100) + 1;
  const f = (v) => clamp((v - 128) * c + 128 + b);
  return perPixel(d, (r, g, bl) => [f(r), f(g), f(bl)]);
}

/** hue in degrees (-180…180), saturation and lightness in -100…100. */
export function hueSaturation(d, hue, sat, light) {
  return perPixel(d, (r, g, b) => {
    let [h, s, l] = rgbToHsl(r, g, b);
    h += hue;
    s = sat >= 0 ? s + (1 - s) * (sat / 100) * s : s * (1 + sat / 100);
    l = light >= 0 ? l + (1 - l) * (light / 100) : l * (1 + light / 100);
    return hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1));
  });
}

/** Levels: input black and white points (0…255) and gamma (0.1…10). */
export function levels(d, black, white, gamma) {
  const lut = new Uint8ClampedArray(256);
  const span = Math.max(1, white - black);
  for (let v = 0; v < 256; v++) lut[v] = 255 * Math.pow(clamp((v - black) / span, 0, 1), 1 / gamma);
  return perPixel(d, (r, g, b) => [lut[r], lut[g], lut[b]]);
}

/** Colour balance: shift red, green and blue by -100…100. */
export function colorBalance(d, dr, dg, db) {
  const k = 1.28;
  return perPixel(d, (r, g, b) => [clamp(r + dr * k), clamp(g + dg * k), clamp(b + db * k)]);
}

export const invert = (d) => perPixel(d, (r, g, b) => [255 - r, 255 - g, 255 - b]);
const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
export const grayscale = (d) => perPixel(d, (r, g, b) => { const y = luma(r, g, b); return [y, y, y]; });
export const sepia = (d) => perPixel(d, (r, g, b) => [
  clamp(r * 0.393 + g * 0.769 + b * 0.189), clamp(r * 0.349 + g * 0.686 + b * 0.168), clamp(r * 0.272 + g * 0.534 + b * 0.131),
]);
export const threshold = (d, t) => perPixel(d, (r, g, b) => { const v = luma(r, g, b) >= t ? 255 : 0; return [v, v, v]; });
export function posterize(d, steps) {
  const n = Math.max(2, Math.round(steps)) - 1;
  const f = (v) => Math.round(Math.round((v / 255) * n) * (255 / n));
  return perPixel(d, (r, g, b) => [f(r), f(g), f(b)]);
}

// ---------------------------------------------------------------- filters (neighbourhood)

/**
 * Blur with radius r: three box blurs in a row look like a Gaussian blur. Colour is weighted by
 * alpha (premultiplied), so transparent pixels don't darken the edges.
 */
export function blur(d, w, h, r) {
  r = Math.round(r);
  if (r < 1) return d;
  const n = w * h;
  const ch = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = d[i + 3] / 255;
    ch[0][p] = d[i] * a; ch[1][p] = d[i + 1] * a; ch[2][p] = d[i + 2] * a; ch[3][p] = d[i + 3];
  }
  const tmp = new Float32Array(n);
  const box = (src, rad) => {
    const size = rad * 2 + 1;
    // Horizontal pass into tmp, then vertical pass back into src (edges repeat the last pixel).
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let x = -rad; x <= rad; x++) sum += src[row + clamp(x, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / size;
        sum += src[row + Math.min(w - 1, x + rad + 1)] - src[row + Math.max(0, x - rad)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -rad; y <= rad; y++) sum += tmp[clamp(y, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        src[y * w + x] = sum / size;
        sum += tmp[Math.min(h - 1, y + rad + 1) * w + x] - tmp[Math.max(0, y - rad) * w + x];
      }
    }
  };
  // Three passes with radii that add up to roughly a Gaussian of sigma ≈ r / 2.
  const radii = [Math.max(1, Math.round(r / 2)), Math.max(1, Math.round(r / 2)), Math.max(1, Math.round(r / 3))];
  for (const c of ch) for (const rad of radii) box(c, rad);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = ch[3][p];
    const k = a > 0 ? 255 / a : 0;
    d[i] = ch[0][p] * k; d[i + 1] = ch[1][p] * k; d[i + 2] = ch[2][p] * k; d[i + 3] = a;
  }
  return d;
}

/** 3×3 convolution of the colour channels (alpha stays). */
export function convolve(d, w, h, kernel, { bias = 0, divisor = 1 } = {}) {
  const src = new Uint8ClampedArray(d);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (src[i + 3] === 0) continue;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let ky = -1; ky <= 1; ky++) {
          const yy = clamp(y + ky, 0, h - 1);
          for (let kx = -1; kx <= 1; kx++) {
            const xx = clamp(x + kx, 0, w - 1);
            sum += src[(yy * w + xx) * 4 + c] * kernel[(ky + 1) * 3 + kx + 1];
          }
        }
        d[i + c] = clamp(sum / divisor + bias);
      }
    }
  }
  return d;
}

/** Sharpen by amount 0…100 (a mix between the picture and a sharpened copy). */
export function sharpen(d, w, h, amount) {
  const a = amount / 100;
  return convolve(d, w, h, [0, -a, 0, -a, 1 + 4 * a, -a, 0, -a, 0]);
}
export const emboss = (d, w, h) => convolve(d, w, h, [-2, -1, 0, -1, 1, 1, 0, 1, 2], { bias: 0 });
export function edges(d, w, h) {
  convolve(d, w, h, [-1, -1, -1, -1, 8, -1, -1, -1, -1]);
  return d;
}

/** Random noise of strength 0…100; `seed` makes it repeatable (the preview and the result match). */
export function noise(d, amount, mono = true, seed = 1) {
  let s = seed >>> 0 || 1;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;
  const k = amount * 2.55;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    if (mono) {
      const n = rnd() * k;
      d[i] = clamp(d[i] + n); d[i + 1] = clamp(d[i + 1] + n); d[i + 2] = clamp(d[i + 2] + n);
    } else {
      d[i] = clamp(d[i] + rnd() * k); d[i + 1] = clamp(d[i + 1] + rnd() * k); d[i + 2] = clamp(d[i + 2] + rnd() * k);
    }
  }
  return d;
}

/** Big square pixels of `size`: each block takes its average colour. */
export function pixelate(d, w, h, size) {
  size = Math.max(2, Math.round(size));
  for (let by = 0; by < h; by += size) {
    for (let bx = 0; bx < w; bx += size) {
      const sum = [0, 0, 0, 0];
      let n = 0;
      const ey = Math.min(h, by + size), ex = Math.min(w, bx + size);
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) {
        const i = (y * w + x) * 4;
        const a = d[i + 3];
        sum[0] += d[i] * a; sum[1] += d[i + 1] * a; sum[2] += d[i + 2] * a; sum[3] += a;
        n++;
      }
      const a = sum[3] / n;
      const k = sum[3] ? 1 / sum[3] : 0;
      const px = [sum[0] * k, sum[1] * k, sum[2] * k, a];
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) d.set(px, (y * w + x) * 4);
    }
  }
  return d;
}

/** Darken towards the corners, strength 0…100. */
export function vignette(d, w, h, strength) {
  const cx = w / 2, cy = h / 2;
  const maxR = Math.hypot(cx, cy);
  const k = strength / 100;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const r = Math.hypot(x - cx, y - cy) / maxR;
    const f = 1 - k * Math.pow(clamp((r - 0.35) / 0.65, 0, 1), 1.6);
    d[i] *= f; d[i + 1] *= f; d[i + 2] *= f;
  }
  return d;
}

// ---------------------------------------------------------------- flood fill and selections

/**
 * The pixels like the one at (x, y): a mask (Uint8Array, 255 = chosen). `tolerance` 0…255 is the
 * largest difference in any channel; `contiguous` false picks such pixels everywhere.
 */
export function floodMask(d, w, h, x, y, tolerance = 32, contiguous = true) {
  x = Math.floor(x); y = Math.floor(y);
  const mask = new Uint8Array(w * h);
  if (x < 0 || y < 0 || x >= w || y >= h) return mask;
  const i0 = (y * w + x) * 4;
  const r0 = d[i0], g0 = d[i0 + 1], b0 = d[i0 + 2], a0 = d[i0 + 3];
  const like = (p) => {
    const i = p * 4;
    // Transparent pixels match each other whatever their (invisible) colour.
    if (a0 === 0 && d[i + 3] <= tolerance) return true;
    return Math.abs(d[i] - r0) <= tolerance && Math.abs(d[i + 1] - g0) <= tolerance && Math.abs(d[i + 2] - b0) <= tolerance && Math.abs(d[i + 3] - a0) <= tolerance;
  };
  if (!contiguous) {
    for (let p = 0; p < w * h; p++) if (like(p)) mask[p] = 255;
    return mask;
  }
  // Scanline fill: one stack entry per run, not per pixel.
  const stack = [x, y];
  while (stack.length) {
    const sy = stack.pop(), sx = stack.pop();
    let lx = sx;
    const row = sy * w;
    if (mask[row + lx] || !like(row + lx)) continue;
    while (lx > 0 && !mask[row + lx - 1] && like(row + lx - 1)) lx--;
    let rx = sx;
    while (rx < w - 1 && !mask[row + rx + 1] && like(row + rx + 1)) rx++;
    for (let xx = lx; xx <= rx; xx++) mask[row + xx] = 255;
    for (const ny of [sy - 1, sy + 1]) {
      if (ny < 0 || ny >= h) continue;
      const nrow = ny * w;
      let inRun = false;
      for (let xx = lx; xx <= rx; xx++) {
        const ok = !mask[nrow + xx] && like(nrow + xx);
        if (ok && !inRun) { stack.push(xx, ny); inRun = true; } else if (!ok) inRun = false;
      }
    }
  }
  return mask;
}

/** Grow a mask by one pixel in every direction (closes the hairline gaps a fill leaves at soft edges). */
export function growMask(mask, w, h) {
  const out = new Uint8Array(mask);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (mask[p]) continue;
    if ((x > 0 && mask[p - 1]) || (x < w - 1 && mask[p + 1]) || (y > 0 && mask[p - w]) || (y < h - 1 && mask[p + w])) out[p] = 255;
  }
  return out;
}

/** The smallest rectangle around the mask's chosen pixels, or null when nothing is chosen. */
export function maskBounds(mask, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) if (mask[row + x]) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// ---------------------------------------------------------------- layer blend modes

/** The canvas blend modes, with German names (as in Photoshop) and their OpenRaster names. */
export const BLENDS = [
  ['source-over', 'Normal'], ['multiply', txt('Multiplizieren')], ['screen', txt('Negativ multiplizieren')],
  ['overlay', txt('Ineinanderkopieren')], ['darken', txt('Abdunkeln')], ['lighten', txt('Aufhellen')],
  ['color-dodge', txt('Farbig abwedeln')], ['color-burn', txt('Farbig nachbelichten')], ['hard-light', txt('Hartes Licht')],
  ['soft-light', txt('Weiches Licht')], ['difference', txt('Differenz')], ['exclusion', txt('Ausschluss')],
  ['hue', txt('Farbton')], ['saturation', txt('Sättigung')], ['color', txt('Farbe')], ['luminosity', txt('Luminanz')],
];
export const toOraOp = (blend) => (blend === 'source-over' ? 'svg:src-over' : `svg:${blend}`);
export function fromOraOp(op) {
  const name = String(op || '').replace(/^svg:/, '');
  if (name === 'src-over' || !name) return 'source-over';
  return BLENDS.some(([b]) => b === name) ? name : 'source-over';
}
