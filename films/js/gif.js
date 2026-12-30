/**
 * Animated GIFs: each frame gets its own 256 colours (median cut), a light ordered dither, and only
 * stores what changed since the frame before. No DOM (tested in test/films/).
 */
import { BlobSink, Writer } from './bytes.js';

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v - 7.5) * 1.1);

/** At most `max` colours that suit these pixels: { palette: Uint8Array(rgb…), map: 15-bit colour → index }. */
export function quantize(px, max = 255) {
  const count = new Uint32Array(32768);
  const step = px.length > 1.2e6 ? 8 : 4;
  for (let i = 0; i < px.length; i += step) count[((px[i] >> 3) << 10) | ((px[i + 1] >> 3) << 5) | (px[i + 2] >> 3)]++;
  const colors = [];
  for (let c = 0; c < 32768; c++) if (count[c]) colors.push(c);
  const ch = (c, k) => (c >> (10 - 5 * k)) & 31;
  const measure = (list) => {
    let best = 0, axis = 0, n = 0;
    for (let k = 0; k < 3; k++) {
      let lo = 31, hi = 0;
      for (const c of list) { const v = ch(c, k); if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo > best) { best = hi - lo; axis = k; }
    }
    for (const c of list) n += count[c];
    return { list, axis, score: best * Math.sqrt(n), n };
  };
  const cells = [measure(colors)];
  while (cells.length < max) {
    let pick = -1;
    cells.forEach((b, i) => { if (b.score > 0 && (pick < 0 || b.score > cells[pick].score)) pick = i; });
    if (pick < 0) break;
    const b = cells[pick];
    const sorted = b.list.sort((x, y) => ch(x, b.axis) - ch(y, b.axis));
    let sum = 0, cut = 1;
    for (let i = 0; i < sorted.length - 1; i++) { sum += count[sorted[i]]; cut = i + 1; if (sum >= b.n / 2) break; }
    cells.splice(pick, 1, measure(sorted.slice(0, cut)), measure(sorted.slice(cut)));
  }
  const palette = new Uint8Array(cells.length * 3);
  cells.forEach((b, i) => {
    for (let k = 0; k < 3; k++) { let s = 0; for (const c of b.list) s += ch(c, k) * count[c]; const v = s / (b.n || 1); palette[i * 3 + k] = Math.round((v * 255) / 31); }
  });
  // Nearest colour for each 15-bit colour, looked up when first needed.
  const cache = new Int16Array(32768).fill(-1);
  const nearest = (c) => {
    if (cache[c] >= 0) return cache[c];
    const r = (ch(c, 0) * 255) / 31, g = (ch(c, 1) * 255) / 31, b = (ch(c, 2) * 255) / 31;
    let best = 0, dist = Infinity;
    for (let i = 0; i < palette.length; i += 3) {
      const d = 2 * (palette[i] - r) ** 2 + 4 * (palette[i + 1] - g) ** 2 + (palette[i + 2] - b) ** 2;
      if (d < dist) { dist = d; best = i / 3; }
    }
    return (cache[c] = best);
  };
  return { palette, nearest };
}

/** GIF's LZW compression of 8-bit indexes, already cut into sub-blocks. */
export function lzw(index) {
  const out = new Writer(Math.max(1024, index.length >> 1));
  out.u8(8);
  const block = new Uint8Array(255);
  let fill = 0, acc = 0, bits = 0;
  const byte = (b) => { block[fill++] = b; if (fill === 255) { out.u8(255).bytes(block); fill = 0; } };
  const emit = (code, size) => { acc |= code << bits; bits += size; while (bits >= 8) { byte(acc & 255); acc >>>= 8; bits -= 8; } };
  const CLEAR = 256, END = 257;
  // Open-addressing table: key = prefix code and next byte.
  const HASH = 16384;
  const keys = new Int32Array(HASH), vals = new Int16Array(HASH);
  let next = 258, size = 9;
  const reset = () => { keys.fill(-1); next = 258; size = 9; };
  reset();
  emit(CLEAR, 9);
  let prefix = index[0];
  for (let i = 1; i < index.length; i++) {
    const k = (prefix << 8) | index[i];
    let h = ((k * 40503) >>> 4) & (HASH - 1);
    while (keys[h] !== -1 && keys[h] !== k) h = (h + 1) & (HASH - 1);
    if (keys[h] === k) { prefix = vals[h]; continue; }
    emit(prefix, size);
    if (next < 4096) {
      keys[h] = k; vals[h] = next;
      if (next === 1 << size && size < 12) size++;
      next++;
    } else { emit(CLEAR, size); reset(); }
    prefix = index[i];
  }
  emit(prefix, size);
  if (next === 1 << size && size < 12) size++;
  emit(END, size);
  if (bits) byte(acc & 255);
  if (fill) out.u8(fill).bytes(block.subarray(0, fill));
  return out.u8(0).done();
}

export class GifWriter {
  constructor(w, h) {
    this.w = w; this.h = h; this.sink = new BlobSink(); this.prev = null; this.clock = 0; this.time = 0;
    const o = new Writer(32);
    o.str('GIF89a');
    const le = (v) => o.u8(v & 255).u8(v >> 8);
    le(w); le(h);
    o.u8(0x70).u8(0).u8(0);
    o.u8(0x21).u8(0xff).u8(11).str('NETSCAPE2.0').u8(3).u8(1).u8(0).u8(0).u8(0); // loop for ever
    this.sink.add(o.done());
  }
  /** One picture (RGBA pixels), shown for `dur` seconds. */
  frame(px, dur) {
    const { w, h } = this;
    this.time += dur;
    // GIF counts in 1/100 s: carry the rounding over, so the length stays right.
    const delay = Math.max(2, Math.round(this.time * 100) - this.clock);
    this.clock += delay;
    const { palette, nearest } = quantize(px);
    const clear = 255;
    const index = new Uint8Array(w * h);
    const prev = this.prev;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const o = i * 4;
        if (prev && Math.abs(px[o] - prev[o]) + Math.abs(px[o + 1] - prev[o + 1]) + Math.abs(px[o + 2] - prev[o + 2]) < 10) { index[i] = clear; continue; }
        const d = BAYER[((y & 3) << 2) | (x & 3)];
        const c = (v) => { const n = v + d; return n < 0 ? 0 : n > 255 ? 31 : n >> 3; };
        index[i] = nearest((c(px[o]) << 10) | (c(px[o + 1]) << 5) | c(px[o + 2]));
      }
    }
    // What was left out keeps its older pixels, so compare with those next time.
    if (!prev) this.prev = new Uint8ClampedArray(px);
    else for (let i = 0; i < index.length; i++) if (index[i] !== clear) { const o = i * 4; prev[o] = px[o]; prev[o + 1] = px[o + 1]; prev[o + 2] = px[o + 2]; }
    const o = new Writer(1024);
    const le = (v) => o.u8(v & 255).u8(v >> 8);
    o.u8(0x21).u8(0xf9).u8(4).u8(0x05); // keep the picture, transparent colour on
    le(delay);
    o.u8(clear).u8(0);
    o.u8(0x2c); le(0); le(0); le(w); le(h);
    o.u8(0x87); // own colour table with 256 entries
    o.bytes(palette).zeros(768 - palette.length);
    this.sink.add(o.done());
    this.sink.add(lzw(index));
  }
  finish() {
    this.sink.add(new Uint8Array([0x3b]));
    return new Blob(this.sink.list(), { type: 'image/gif' });
  }
}
