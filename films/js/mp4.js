/**
 * MP4 and QuickTime (.mov) files: finding the tracks and samples in one (readMp4), and writing one
 * from encoded samples (Mp4Writer). Written for iPhone recordings: rotation, edit lists, HEVC with
 * or without Dolby Vision, several sound tracks, large files (64-bit offsets) and fragmented files.
 * No DOM (tested in test/films/).
 */
import { txt } from '../../shared/lang.js';
import { BlobReader, BlobSink, Writer } from './bytes.js';

// ---------------------------------------------------------------- reading

const typeAt = (d, o) => String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);
const u16 = (d, o) => (d[o] << 8) | d[o + 1];
const u32 = (d, o) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
const i32 = (d, o) => (d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3];
const u64 = (d, o) => u32(d, o) * 2 ** 32 + u32(d, o + 4);
const i64 = (d, o) => i32(d, o) * 2 ** 32 + u32(d, o + 4);

/** The boxes inside d[start..end): [{ type, start, end }] of their contents. */
function boxes(d, start = 0, end = d.length) {
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    let size = u32(d, o), head = 8;
    if (size === 1 && o + 16 <= end) { size = u64(d, o + 8); head = 16; }
    else if (size === 0) size = end - o;
    if (size < head || o + size > end) break;
    out.push({ type: typeAt(d, o + 4), start: o + head, end: o + size });
    o += size;
  }
  return out;
}
const child = (d, box, ...path) => {
  let b = box;
  for (const t of path) {
    b = b && boxes(d, b.start, b.end).find((x) => x.type === t);
    if (!b) return null;
  }
  return b;
};

const hex2 = (n) => n.toString(16).padStart(2, '0').toUpperCase();
/** The codec name WebCodecs wants, from the decoder settings in the file. */
export function codecFrom(kind, d) {
  if (kind === 'avcC') return `avc1.${hex2(d[1])}${hex2(d[2])}${hex2(d[3])}`;
  if (kind === 'hvcC') {
    const space = ['', 'A', 'B', 'C'][d[1] >> 6];
    let compat = u32(d, 2), rev = 0;
    for (let i = 0; i < 32; i++) { rev = ((rev << 1) | (compat & 1)) >>> 0; compat >>>= 1; }
    const cons = [...d.subarray(6, 12)];
    while (cons.length && cons.at(-1) === 0) cons.pop();
    return [`hvc1.${space}${d[1] & 31}`, rev.toString(16).toUpperCase(), `${d[1] & 32 ? 'H' : 'L'}${d[12]}`, ...cons.map((c) => c.toString(16).toUpperCase())].join('.');
  }
  const two = (n) => String(n).padStart(2, '0');
  if (kind === 'vpcC') return `vp09.${two(d[4])}.${two(d[5])}.${two(d[6] >> 4)}`;
  if (kind === 'av1C') return `av01.${d[1] >> 5}.${two(d[1] & 31)}${d[2] & 128 ? 'H' : 'M'}.${d[2] & 64 ? (d[2] & 32 ? '12' : '10') : '08'}`;
  return null;
}

/** esds → { objectType, config }. */
function readEsds(d, start, end) {
  let o = start + 4;
  let objectType = 0, config = null;
  while (o < end) {
    const tag = d[o++];
    let len = 0, b;
    do { b = d[o++]; len = (len << 7) | (b & 127); } while (b & 128 && o < end);
    if (tag === 3) { const f = d[o + 2]; o += 3 + (f & 128 ? 2 : 0) + (f & 64 ? 1 + d[o + 3] : 0) + (f & 32 ? 2 : 0); }
    else if (tag === 4) { objectType = d[o]; o += 13; }
    else if (tag === 5) { config = d.slice(o, o + len); o += len; }
    else o += len;
  }
  return { objectType, config };
}

function videoEntry(d, e) {
  const t = { w: u16(d, e.start + 24), h: u16(d, e.start + 26), fourcc: e.type, codec: null, description: null };
  for (const b of boxes(d, e.start + 78, e.end)) {
    if (['avcC', 'hvcC', 'vpcC', 'av1C'].includes(b.type) && !t.codec) {
      const data = d.slice(b.start, b.end);
      t.codec = codecFrom(b.type, data);
      if (b.type === 'avcC' || b.type === 'hvcC') t.description = data;
    }
  }
  return t;
}

function audioEntry(d, e) {
  const version = u16(d, e.start + 8);
  const t = { channels: u16(d, e.start + 16), rate: u32(d, e.start + 24) >>> 16, fourcc: e.type, codec: null, description: null, pcm: null };
  let bits = u16(d, e.start + 18);
  let o = e.start + 28;
  let flags = null;
  if (version === 1) o += 16;
  if (version === 2) {
    t.rate = Math.round(new DataView(d.buffer, d.byteOffset + e.start + 32, 8).getFloat64(0));
    t.channels = u32(d, e.start + 40);
    bits = u32(d, e.start + 48);
    flags = u32(d, e.start + 52);
    o = e.start + 64;
  }
  const inner = boxes(d, o, e.end);
  const wave = inner.find((b) => b.type === 'wave');
  const all = wave ? [...inner, ...boxes(d, wave.start, wave.end)] : inner;
  const esds = all.find((b) => b.type === 'esds');
  if (e.type === 'mp4a' && esds) {
    const { objectType, config } = readEsds(d, esds.start, esds.end);
    if (objectType === 0x6b || objectType === 0x69) t.codec = 'mp3';
    else if (config?.length) {
      let aot = config[0] >> 3;
      if (aot === 31) aot = 32 + (((config[0] & 7) << 3) | (config[1] >> 5));
      t.codec = `mp4a.40.${aot}`;
      t.description = config;
    }
  } else if (e.type === '.mp3') t.codec = 'mp3';
  else if (e.type === 'Opus') {
    const b = all.find((x) => x.type === 'dOps');
    t.codec = 'opus';
    if (b) {
      // dOps (big-endian) → the OpusHead that decoders expect (little-endian)
      const s = d.subarray(b.start, b.end);
      const h = new Uint8Array(8 + s.length);
      h.set([79, 112, 117, 115, 72, 101, 97, 100, 1, s[1], s[3], s[2], s[7], s[6], s[5], s[4], s[9], s[8], s[10]]);
      h.set(s.subarray(11), 19);
      t.description = h;
    }
  } else if (['sowt', 'twos', 'lpcm', 'in24', 'in32', 'fl32', 'ipcm', 'fpcm'].includes(e.type)) {
    const enda = all.find((b) => b.type === 'enda');
    const pcmC = all.find((b) => b.type === 'pcmC');
    let little = e.type === 'sowt' || (enda && u16(d, enda.start) === 1);
    let float = e.type === 'fl32' || e.type === 'fpcm';
    if (e.type === 'in24') bits = 24;
    if (e.type === 'in32' || e.type === 'fl32') bits = 32;
    if (pcmC) { little = !!(d[pcmC.start + 4] & 1); bits = d[pcmC.start + 5]; }
    if (e.type === 'lpcm' && flags !== null) { float = !!(flags & 1); little = !(flags & 2); }
    t.pcm = { bits, little: !!little, float };
    t.codec = 'pcm';
  }
  return t;
}

function readTrak(d, trak, movieScale) {
  const tkhd = child(d, trak, 'tkhd');
  const mdia = child(d, trak, 'mdia');
  const mdhd = child(d, mdia, 'mdhd');
  const hdlr = child(d, mdia, 'hdlr');
  const stbl = child(d, mdia, 'minf', 'stbl');
  if (!tkhd || !mdhd || !hdlr || !stbl) return null;
  const handler = typeAt(d, hdlr.start + 8);
  if (handler !== 'vide' && handler !== 'soun') return null;
  const v1 = d[tkhd.start] === 1;
  const tk = tkhd.start + (v1 ? 12 : 0);
  const id = u32(d, tkhd.start + (v1 ? 20 : 12));
  const m = [0, 1, 3, 4].map((i) => i32(d, tk + 40 + i * 4) / 65536);
  // How far the picture has to be turned clockwise to stand upright.
  const rot = ((Math.round(Math.atan2(m[1], m[0]) / (Math.PI / 2)) * 90) % 360 + 360) % 360;
  const scale = d[mdhd.start] === 1 ? u32(d, mdhd.start + 20) : u32(d, mdhd.start + 12);
  const stsd = child(d, stbl, 'stsd');
  const entries = stsd ? boxes(d, stsd.start + 8, stsd.end) : [];
  if (!entries.length || !scale) return null;
  const info = handler === 'vide' ? videoEntry(d, entries[0]) : audioEntry(d, entries[0]);

  // The edit list: a delay at the start, then where in the track the movie begins.
  let delay = 0, skip = 0, len = null;
  const elst = child(d, trak, 'edts', 'elst');
  if (elst) {
    const long = d[elst.start] === 1;
    const n = u32(d, elst.start + 4);
    let o = elst.start + 8, real = false;
    for (let i = 0; i < n && o < elst.end; i++) {
      const dur = long ? u64(d, o) : u32(d, o);
      const at = long ? i64(d, o + 8) : i32(d, o + 4);
      if (at < 0) { if (!real) delay += dur / movieScale; }
      else if (!real) { skip = at / scale; len = dur ? dur / movieScale : null; real = true; }
      o += long ? 20 : 12;
    }
  }
  return {
    id, kind: handler === 'vide' ? 'video' : 'audio', enabled: !!(d[tkhd.start + 3] & 1), scale, delay, skip, len, rot,
    showW: u32(d, tk + 76) / 65536, showH: u32(d, tk + 80) / 65536, ...info, table: readTable(d, stbl, info.pcm ? (info.channels * info.pcm.bits) / 8 : 0), raw: null,
  };
}

const full = (d, stbl, type) => {
  const b = child(d, stbl, type);
  return b ? { at: b.start + 8, n: u32(d, b.start + 4), start: b.start, end: b.end } : null;
};

/**
 * The sample tables → typed arrays, in decoding order. Uncompressed sound has a "sample" for every
 * single moment; there each chunk of `frameBytes` pieces becomes one entry.
 */
function readTable(d, stbl, frameBytes = 0) {
  const stsz = child(d, stbl, 'stsz');
  const stts = full(d, stbl, 'stts'), ctts = full(d, stbl, 'ctts'), stsc = full(d, stbl, 'stsc'), stss = full(d, stbl, 'stss');
  const co = full(d, stbl, 'stco') || full(d, stbl, 'co64');
  const long = !child(d, stbl, 'stco');
  const fixed = stsz ? u32(d, stsz.start + 4) : 0;
  const n = stsz ? u32(d, stsz.start + 8) : 0;
  const s = { n, off: new Float64Array(n), size: new Uint32Array(n), dts: new Float64Array(n), cts: new Float64Array(n), dur: new Float64Array(n), key: new Uint8Array(n), chunks: null };
  if (!n) return s;
  if (frameBytes && co && stsc) {
    const rows = [];
    let e = 0, t = 0;
    const step = stts?.n ? u32(d, stts.at + 4) : 1;
    for (let c = 0; c < co.n && t < n; c++) {
      while (e + 1 < stsc.n && u32(d, stsc.at + (e + 1) * 12) <= c + 1) e++;
      const per = Math.min(n - t, u32(d, stsc.at + e * 12 + 4));
      rows.push([long ? u64(d, co.at + c * 8) : u32(d, co.at + c * 4), per * frameBytes, t * step, per * step]);
      t += per;
    }
    const col = (k, A = Float64Array) => A.from(rows, (r) => r[k]);
    return { n: rows.length, off: col(0), size: col(1, Uint32Array), dts: col(2), cts: col(2), dur: col(3), key: new Uint8Array(rows.length).fill(1) };
  }
  for (let i = 0; i < n; i++) s.size[i] = fixed || u32(d, stsz.start + 12 + i * 4);
  let i = 0, t = 0;
  for (let e = 0; stts && e < stts.n; e++) {
    const cnt = u32(d, stts.at + e * 8), delta = u32(d, stts.at + e * 8 + 4);
    for (let k = 0; k < cnt && i < n; k++, i++) { s.dts[i] = t; s.dur[i] = delta; t += delta; }
  }
  s.cts.set(s.dts);
  i = 0;
  // Offsets are read as signed in both versions: QuickTime writes negative ones in version 0.
  for (let e = 0; ctts && e < ctts.n; e++) {
    const cnt = u32(d, ctts.at + e * 8), delta = i32(d, ctts.at + e * 8 + 4);
    for (let k = 0; k < cnt && i < n; k++, i++) s.cts[i] += delta;
  }
  if (stss) for (let e = 0; e < stss.n; e++) { const k = u32(d, stss.at + e * 4) - 1; if (k < n) s.key[k] = 1; }
  else s.key.fill(1);
  i = 0;
  if (co && stsc) {
    let e = 0;
    for (let c = 0; c < co.n && i < n; c++) {
      while (e + 1 < stsc.n && u32(d, stsc.at + (e + 1) * 12) <= c + 1) e++;
      const per = u32(d, stsc.at + e * 12 + 4);
      let off = long ? u64(d, co.at + c * 8) : u32(d, co.at + c * 4);
      for (let k = 0; k < per && i < n; k++, i++) { s.off[i] = off; off += s.size[i]; }
    }
  }
  return s;
}

/** Add the samples of one moof box to the tracks (fragmented files). */
function readMoof(d, moof, moofAt, tracks, trex) {
  for (const traf of boxes(d, moof.start, moof.end).filter((b) => b.type === 'traf')) {
    const tfhd = child(d, traf, 'tfhd');
    if (!tfhd) continue;
    const id = u32(d, tfhd.start + 4);
    const tr = tracks.find((t) => t.id === id);
    if (!tr) continue;
    const f = u32(d, tfhd.start) & 0xffffff;
    const def = { ...(trex.get(id) || { dur: 0, size: 0, flags: 0 }) };
    let o = tfhd.start + 8, base = moofAt;
    if (f & 1) { base = u64(d, o); o += 8; }
    if (f & 2) o += 4;
    if (f & 8) { def.dur = u32(d, o); o += 4; }
    if (f & 16) { def.size = u32(d, o); o += 4; }
    if (f & 32) def.flags = u32(d, o);
    const list = (tr.raw ||= { t: 0, s: [] });
    const tfdt = child(d, traf, 'tfdt');
    if (tfdt) list.t = d[tfdt.start] === 1 ? u64(d, tfdt.start + 4) : u32(d, tfdt.start + 4);
    let pos = base;
    for (const trun of boxes(d, traf.start, traf.end).filter((b) => b.type === 'trun')) {
      const g = u32(d, trun.start) & 0xffffff;
      const n = u32(d, trun.start + 4);
      let p = trun.start + 8, first = null;
      if (g & 1) { pos = base + i32(d, p); p += 4; }
      if (g & 4) { first = u32(d, p); p += 4; }
      for (let i = 0; i < n; i++) {
        let dur = def.dur, size = def.size, flags = i === 0 && first !== null ? first : def.flags, cto = 0;
        if (g & 256) { dur = u32(d, p); p += 4; }
        if (g & 512) { size = u32(d, p); p += 4; }
        if (g & 1024) { flags = u32(d, p); p += 4; }
        if (g & 2048) { cto = i32(d, p); p += 4; }
        list.s.push([pos, size, list.t, list.t + cto, dur, flags & 0x10000 ? 0 : 1]);
        pos += size;
        list.t += dur;
      }
    }
  }
}

/**
 * The video and sound tracks of an MP4/MOV file, or null when it is none. Each track:
 * { kind, codec, description, rot, w, h, rate, channels, pcm, dur, table } and table =
 * { n, off, size, pts, dts, dur (seconds, on the movie's clock), key }.
 */
export async function readMp4(blob) {
  const file = new BlobReader(blob, 64 * 1024);
  let o = 0, moov = null, seen = false;
  const moofs = [];
  while (o + 8 <= file.size) {
    const h = await file.read(o, 16);
    let size = u32(h, 0);
    const type = typeAt(h, 4);
    if (!seen && !['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot', 'styp', 'uuid'].includes(type)) return null;
    seen = true;
    if (size === 1) size = u64(h, 8);
    else if (size === 0) size = file.size - o;
    if (size < 8) break;
    if (type === 'moov') moov = new Uint8Array(await blob.slice(o, o + size).arrayBuffer());
    if (type === 'moof') moofs.push([o, new Uint8Array(await blob.slice(o, o + size).arrayBuffer())]);
    o += size;
  }
  if (!seen) return null;
  if (!moov) throw new Error(txt('Die Videodatei ist unvollständig (das Inhaltsverzeichnis fehlt)'));
  const root = boxes(moov)[0];
  if (!root) throw new Error(txt('Die Videodatei ist beschädigt'));
  const mvhd = child(moov, root, 'mvhd');
  const movieScale = (mvhd && u32(moov, mvhd.start + (moov[mvhd.start] === 1 ? 20 : 12))) || 600;
  const tracks = boxes(moov, root.start, root.end).filter((b) => b.type === 'trak').map((b) => readTrak(moov, b, movieScale)).filter(Boolean);
  if (moofs.length) {
    const mvex = child(moov, root, 'mvex');
    const trex = new Map();
    if (mvex) for (const b of boxes(moov, mvex.start, mvex.end)) if (b.type === 'trex') trex.set(u32(moov, b.start + 4), { dur: u32(moov, b.start + 12), size: u32(moov, b.start + 16), flags: u32(moov, b.start + 20) });
    for (const [at, d] of moofs) readMoof(d, boxes(d)[0], at, tracks, trex);
    for (const t of tracks) {
      const s = t.raw?.s;
      if (!s?.length || t.table.n) continue;
      const col = (k, A = Float64Array) => A.from(s, (x) => x[k]);
      t.table = { n: s.length, off: col(0), size: col(1, Uint32Array), dts: col(2), cts: col(3), dur: col(4), key: col(5, Uint8Array) };
      // Recorders often write an edit without a length.
      t.len = null;
    }
  }
  return tracks.filter((t) => t.table.n).map((t) => finish(t));
}

function finish(t) {
  const s = t.table;
  const shift = t.delay - t.skip;
  const pts = new Float64Array(s.n), dts = new Float64Array(s.n), dur = new Float64Array(s.n);
  let end = 0;
  for (let i = 0; i < s.n; i++) {
    pts[i] = s.cts[i] / t.scale + shift;
    dts[i] = s.dts[i] / t.scale + shift;
    dur[i] = s.dur[i] / t.scale;
    if (pts[i] + dur[i] > end) end = pts[i] + dur[i];
  }
  if (t.len !== null) end = Math.min(end, t.delay + t.len);
  const { raw, table, showW, showH, ...rest } = t;
  // Pixels that are not square: the track says how wide the picture is shown.
  if (rest.kind === 'video' && showW && showH && Math.abs(showW / showH - rest.w / rest.h) > 0.02) rest.showW = Math.round((rest.h * showW) / showH);
  return { ...rest, dur: Math.max(0, end), table: { n: s.n, off: s.off, size: s.size, key: s.key, pts, dts, dur } };
}

// ---------------------------------------------------------------- writing

const box = (type, ...parts) => {
  const w = new Writer(256);
  w.u32(0).str(type);
  for (const p of parts.flat()) w.bytes(p);
  const out = w.done();
  new DataView(out.buffer).setUint32(0, out.length);
  return out;
};
const bytes = (fn, size) => { const w = new Writer(size); fn(w); return w.done(); };
const fbox = (type, version, flags, fn, size) => box(type, bytes((w) => { w.u8(version).u24(flags); fn(w); }, size));
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
const MOVIE_SCALE = 48000;

/** Runs of equal values: [[count, value], …]. */
function runs(values) {
  const out = [];
  for (const v of values) { const l = out.at(-1); if (l && l[1] === v) l[0]++; else out.push([1, v]); }
  return out;
}

/** What an encoder says about its AAC sound → the plain AudioSpecificConfig. Safari wraps it in an ES descriptor. */
export function aacConfig(d) {
  if (!d?.length) return new Uint8Array([0x11, 0x90]); // 48 kHz, stereo
  if (d[0] !== 3) return d;
  const full = new Uint8Array(d.length + 4); // with the version and flags an esds box has in front
  full.set(d, 4);
  return readEsds(full, 0, full.length).config?.slice() || new Uint8Array([0x11, 0x90]);
}

/** AudioSpecificConfig → esds contents. */
function esds(config, bitrate) {
  const tag = (t, body) => { const b = new Uint8Array(body.length + 5); b.set([t, 128, 128, 128, body.length]); b.set(body, 5); return b; };
  const dec = bytes((w) => w.u8(0x40).u8(0x15).u24(0x1800).u32(Math.round(bitrate * 1.5)).u32(bitrate).bytes(tag(5, config)));
  return bytes((w) => w.u32(0).bytes(tag(3, bytes((x) => x.u16(0).u8(0).bytes(tag(4, dec)).bytes(tag(6, new Uint8Array([2])))))));
}

/**
 * Writes one file. Tracks first (addVideo, addAudio), then sample(track, data, { pts, dur, key }) in
 * the order the encoder gives them, then finish() → Blob with the index in front ("fast start").
 */
export class Mp4Writer {
  /** brand: 'mp4', 'mov' or 'm4a' */
  constructor(brand = 'mp4') { this.brand = brand; this.tracks = []; this.sink = new BlobSink(); this.last = null; }
  addVideo({ codec = 'avc1', description, w, h }) {
    const t = { kind: 'video', scale: 90000, codec, description, w, h, s: [], chunks: [], delay: 0 };
    this.tracks.push(t);
    return t;
  }
  /** codec: 'aac', 'opus' or 'pcm' (16-bit little-endian). delay: samples the encoder puts in front. */
  addAudio({ codec, description, rate, channels, bitrate = 192000, delay = 0 }) {
    const t = { kind: 'audio', scale: rate, codec, description, rate, channels, bitrate, s: [], chunks: [], delay };
    this.tracks.push(t);
    return t;
  }
  sample(t, data, { pts = 0, dur, key = true }) {
    const at = this.sink.add(data);
    // dur and pts in seconds; sound is counted in samples (dur = number of samples)
    if (this.last !== t || (t.codec !== 'pcm' && t.chunks.at(-1).n >= 500)) t.chunks.push({ at, n: 0 });
    this.last = t;
    t.chunks.at(-1).n += t.codec === 'pcm' ? dur : 1; // uncompressed sound counts every single moment
    t.s.push({ size: data.length, pts, dur, key });
  }

  stsd(t) {
    if (t.kind === 'video') {
      return box(t.codec, bytes((w) => {
        w.zeros(6).u16(1).zeros(16).u16(t.w).u16(t.h).u32(0x480000).u32(0x480000).u32(0).u16(1).zeros(32).u16(24).u16(0xffff);
      }), box(t.codec === 'hvc1' ? 'hvcC' : 'avcC', t.description), box('colr', bytes((w) => w.str(this.brand === 'mov' ? 'nclc' : 'nclx').u16(1).u16(1).u16(1).bytes(this.brand === 'mov' ? new Uint8Array(0) : new Uint8Array([0])))));
    }
    const head = (version, bits = 16) => bytes((w) => w.zeros(6).u16(1).u16(version).zeros(6).u16(t.channels).u16(bits).u16(version ? 0xfffe : 0).u16(0).u32(t.rate * 65536));
    if (t.codec === 'pcm') return box('sowt', bytes((w) => w.zeros(6).u16(1).zeros(8).u16(t.channels).u16(16).u32(0).u32(t.rate * 65536)));
    if (t.codec === 'opus') {
      const d = t.description; // OpusHead, little-endian
      return box('Opus', head(0), box('dOps', new Uint8Array([0, d[9], d[11], d[10], d[15], d[14], d[13], d[12], d[17], d[16], d[18], ...d.subarray(19)])));
    }
    const es = box('esds', esds(t.description, t.bitrate));
    if (this.brand !== 'mov') return box('mp4a', head(0), es);
    // QuickTime's own form: version 1 with the settings inside a 'wave' box.
    return box('mp4a', head(1), bytes((w) => w.u32(1024).u32(0).u32(0).u32(2)),
      box('wave', box('frma', bytes((w) => w.str('mp4a'))), box('mp4a', new Uint8Array(4)), es, new Uint8Array([0, 0, 0, 8, 0, 0, 0, 0])));
  }

  trak(t, id, base, long) {
    const n = t.s.length;
    let durs, ctts = null, media, skip, show;
    if (t.kind === 'video') {
      // The encoder may reorder frames: decoding times are the sorted display times.
      const pts = t.s.map((s) => Math.round(s.pts * t.scale));
      const dts = Int32Array.from(pts).sort();
      let shift = 0;
      for (let i = 0; i < n; i++) shift = Math.max(shift, dts[i] - pts[i]);
      const last = Math.max(1, Math.round((t.s.reduce((a, s) => (s.pts >= a.pts ? s : a)).dur || 1 / 30) * t.scale));
      durs = Array.from(dts, (v, i) => (i + 1 < n ? dts[i + 1] - v : last));
      const offs = pts.map((p, i) => p - dts[i] + shift);
      if (offs.some((v) => v !== 0)) ctts = runs(offs);
      media = dts[n - 1] + last - dts[0];
      skip = shift;
      show = media / t.scale;
    } else {
      durs = t.s.map((s) => s.dur);
      media = durs.reduce((a, b) => a + b, 0);
      skip = t.delay;
      show = Math.max(0, (t.total ?? media - t.delay)) / t.scale;
      show = Math.min(show, (media - t.delay) / t.scale);
    }
    const qt = this.brand === 'mov';
    const pcm = t.codec === 'pcm';
    const stts = pcm ? [[media, 1]] : runs(durs);
    const keys = t.s.flatMap((s, i) => (s.key ? [i + 1] : []));
    const per = [];
    t.chunks.forEach((c, i) => { if (!per.length || per.at(-1)[1] !== c.n) per.push([i + 1, c.n]); });
    const stbl = box('stbl',
      fbox('stsd', 0, 0, (w) => w.u32(1).bytes(this.stsd(t))),
      fbox('stts', 0, 0, (w) => { w.u32(stts.length); for (const [c, v] of stts) w.u32(c).u32(v); }),
      ctts ? fbox('ctts', 0, 0, (w) => { w.u32(ctts.length); for (const [c, v] of ctts) w.u32(c).u32(v); }) : new Uint8Array(0),
      t.kind === 'video' && keys.length < n ? fbox('stss', 0, 0, (w) => { w.u32(keys.length); for (const k of keys) w.u32(k); }) : new Uint8Array(0),
      fbox('stsc', 0, 0, (w) => { w.u32(per.length); for (const [f, c] of per) w.u32(f).u32(c).u32(1); }),
      fbox('stsz', 0, 0, (w) => { if (pcm) w.u32(t.channels * 2).u32(media); else { w.u32(0).u32(n); for (const s of t.s) w.u32(s.size); } }),
      fbox(long ? 'co64' : 'stco', 0, 0, (w) => { w.u32(t.chunks.length); for (const c of t.chunks) (long ? w.u64(base + c.at) : w.u32(base + c.at)); }),
    );
    const showT = Math.round(show * MOVIE_SCALE);
    const handler = (component, type, name) => fbox('hdlr', 0, 0, (w) => { w.str(component || '\0\0\0\0').str(type).zeros(12); if (qt) w.u8(name.length).str(name); else w.str(name).u8(0); });
    const video = t.kind === 'video';
    return box('trak',
      fbox('tkhd', 0, 3, (w) => {
        w.u32(0).u32(0).u32(id).u32(0).u32(showT).zeros(8).u16(0).u16(video ? 0 : 1).u16(video ? 0 : 0x100).u16(0);
        for (const m of MATRIX) w.u32(m);
        w.u32((t.w || 0) * 65536).u32((t.h || 0) * 65536);
      }),
      box('edts', fbox('elst', 0, 0, (w) => w.u32(1).u32(showT).i32(skip).u32(0x10000))),
      box('mdia',
        fbox('mdhd', 0, 0, (w) => w.u32(0).u32(0).u32(t.scale).u32(media).u16(0x55c4).u16(0)),
        handler(qt ? 'mhlr' : '', video ? 'vide' : 'soun', video ? 'Video' : txt('Ton')),
        box('minf',
          video ? fbox('vmhd', 0, 1, (w) => w.zeros(8)) : fbox('smhd', 0, 0, (w) => w.u32(0)),
          qt ? handler('dhlr', 'url ', txt('Daten')) : new Uint8Array(0),
          box('dinf', fbox('dref', 0, 0, (w) => w.u32(1).bytes(fbox('url ', 0, 1, () => {})))),
          stbl)));
  }

  finish() {
    const tracks = this.tracks.filter((t) => t.s.length).sort((a, b) => (b.kind === 'video') - (a.kind === 'video'));
    const brands = { mp4: ['isom', 0x200, ['isom', 'iso2', 'avc1', 'mp41']], mov: ['qt  ', 0x20050300, ['qt  ']], m4a: ['M4A ', 0, ['M4A ', 'mp42', 'isom']] }[this.brand];
    const ftyp = box('ftyp', bytes((w) => { w.str(brands[0]).u32(brands[1]); for (const b of brands[2]) w.str(b); }));
    const big = this.sink.size + 16 > 0xffffffff;
    const long = this.sink.size > 0xf0000000;
    const head = big ? 16 : 8;
    const index = (base) => {
      const traks = tracks.map((t, i) => this.trak(t, i + 1, base, long));
      const dur = Math.max(...traks.map((d) => u32(d, 8 + 8 + 4 + 16))); // tkhd's length
      return box('moov',
        fbox('mvhd', 0, 0, (w) => { w.u32(0).u32(0).u32(MOVIE_SCALE).u32(dur).u32(0x10000).u16(0x100).zeros(10); for (const m of MATRIX) w.u32(m); w.zeros(24).u32(tracks.length + 1); }),
        ...traks);
    };
    // The index holds file positions that depend on its own length: write it twice.
    const moov = index(ftyp.length + index(0).length + head);
    const mdat = bytes((w) => (big ? w.u32(1).str('mdat').u64(this.sink.size + 16) : w.u32(this.sink.size + 8).str('mdat')));
    return new Blob([ftyp, moov, mdat, ...this.sink.list()], { type: { mp4: 'video/mp4', mov: 'video/quicktime', m4a: 'audio/mp4' }[this.brand] });
  }
}
