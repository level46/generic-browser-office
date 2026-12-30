/** Sound as numbers: other sample rates, two channels, raw formats, WAV files. No DOM. */
import { Writer } from './bytes.js';

const TAPS = 12;
/**
 * n samples at rate `to`, starting at source position `pos` (in source samples, may be fractional),
 * from src (whose first sample is source sample `base`). Band-limited (windowed sinc).
 */
export function resample(src, base, pos, from, to, n) {
  const out = new Float32Array(n);
  const step = from / to;
  if (from === to) {
    const at = Math.round(pos) - base;
    for (let i = 0; i < n; i++) out[i] = src[at + i] || 0;
    return out;
  }
  const cut = Math.min(1, to / from);
  const half = Math.ceil(TAPS / cut);
  for (let i = 0; i < n; i++) {
    const x = pos + i * step - base;
    const c = Math.floor(x);
    let sum = 0, norm = 0;
    for (let k = c - half + 1; k <= c + half; k++) {
      const d = (x - k) * cut;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * (x - k)) / half);
      const s = (Math.abs(d) < 1e-9 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d)) * w;
      sum += s * (src[k] || 0);
      norm += s;
    }
    out[i] = sum / norm;
  }
  return out;
}
/** How many source samples resample() needs before and after a stretch. */
export const margin = (from, to) => Math.ceil(TAPS / Math.min(1, to / from)) + 2;

/** Any number of channels → left and right. */
export function toStereo(ch) {
  if (ch.length === 1) return [ch[0], ch[0]];
  if (ch.length === 2) return ch;
  // 5.1 and the like: centre to both sides, a little of the rear, no subwoofer.
  const n = ch[0].length;
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const c = 0.5 * ch[2][i];
    l[i] = 0.7 * ch[0][i] + c + 0.35 * (ch.length >= 6 ? ch[4][i] : 0);
    r[i] = 0.7 * ch[1][i] + c + 0.35 * (ch.length >= 6 ? ch[5][i] : 0);
  }
  return [l, r];
}

/** Raw samples as stored in .mov files → one Float32Array per channel. */
export function decodePcm(d, channels, { bits, little, float }) {
  const size = bits >> 3;
  const n = Math.floor(d.length / size / channels);
  const v = new DataView(d.buffer, d.byteOffset, d.length);
  const read = float ? (bits === 64 ? (o) => v.getFloat64(o, little) : (o) => v.getFloat32(o, little))
    : bits === 16 ? (o) => v.getInt16(o, little) / 32768
      : bits === 24 ? (o) => (little ? (v.getInt8(o + 2) << 16) | v.getUint16(o, true) : (v.getInt8(o) << 16) | v.getUint16(o + 1)) / 8388608
        : bits === 32 ? (o) => v.getInt32(o, little) / 2147483648
          : (o) => v.getInt8(o) / 128;
  return Array.from({ length: channels }, (_, c) => Float32Array.from({ length: n }, (_, i) => read((i * channels + c) * size)));
}

/** Left and right → interleaved 16-bit little-endian. */
export function toInt16(l, r) {
  const out = new Uint8Array(l.length * 4);
  const v = new DataView(out.buffer);
  const s = (x) => Math.round(Math.max(-1, Math.min(1, x)) * 32767);
  for (let i = 0; i < l.length; i++) { v.setInt16(i * 4, s(l[i]), true); v.setInt16(i * 4 + 2, s(r[i]), true); }
  return out;
}

export function wavHeader(dataSize, rate = 48000, channels = 2) {
  const w = new Writer(44);
  const le32 = (v) => { for (let i = 0; i < 4; i++) w.u8(Math.floor(v / 256 ** i) % 256); };
  const le16 = (v) => w.u8(v & 255).u8(v >> 8);
  w.str('RIFF'); le32(dataSize + 36); w.str('WAVEfmt '); le32(16); le16(1); le16(channels); le32(rate); le32(rate * channels * 2); le16(channels * 2); le16(16); w.str('data'); le32(dataSize);
  return w.done();
}
