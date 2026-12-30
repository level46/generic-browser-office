/**
 * WebM (and Matroska) files: finding the samples in one (readWebm) and writing one (WebmWriter).
 * No DOM (tested in test/films/).
 */
import { txt } from '../../shared/lang.js';
import { BlobReader, BlobSink, Writer, toBytes } from './bytes.js';
import { codecFrom } from './mp4.js';

const ID = {
  EBML: 0x1a45dfa3, Segment: 0x18538067, Info: 0x1549a966, Scale: 0x2ad7b1, Duration: 0x4489, Tracks: 0x1654ae6b, Track: 0xae,
  Num: 0xd7, Uid: 0x73c5, Type: 0x83, Codec: 0x86, Private: 0x63a2, DefaultDur: 0x23e383, Delay: 0x56aa, PreRoll: 0x56bb, Video: 0xe0, W: 0xb0, H: 0xba,
  Audio: 0xe1, Rate: 0xb5, Channels: 0x9f, Bits: 0x6264, Cluster: 0x1f43b675, Time: 0xe7, Simple: 0xa3, Group: 0xa0, Block: 0xa1, BlockDur: 0x9b, Ref: 0xfb,
  Cues: 0x1c53bb6b, Cue: 0xbb, CueTime: 0xb3, CuePos: 0xb7, CueTrack: 0xf7, CueCluster: 0xf1, Lacing: 0x9c,
};

// ---------------------------------------------------------------- reading

/** A variable-length number at o: { v, n } (n bytes), v = -1 for "unknown size". */
function vint(d, o, keep = false) {
  const b = d[o];
  if (!b) return { v: 0, n: 9 };
  let n = 1;
  while (!(b & (0x100 >> n))) n++;
  let v = keep ? b : b & ((0x100 >> n) - 1);
  let ones = !keep && v === (0x100 >> n) - 1;
  for (let i = 1; i < n; i++) { v = v * 256 + d[o + i]; if (d[o + i] !== 255) ones = false; }
  return { v: ones ? -1 : v, n };
}
const uint = (d) => d.reduce((a, b) => a * 256 + b, 0);
const float = (d) => { const v = new DataView(d.buffer, d.byteOffset, d.length); return d.length === 4 ? v.getFloat32(0) : d.length === 8 ? v.getFloat64(0) : 0; };
function elements(d, start = 0, end = d.length) {
  const out = [];
  let o = start;
  while (o < end) {
    const i = vint(d, o, true), s = vint(d, o + i.n);
    const at = o + i.n + s.n;
    if (i.n > 4 || s.v < 0 || at + s.v > end) break;
    out.push({ id: i.v, data: d.subarray(at, at + s.v), at });
    o = at + s.v;
  }
  return out;
}
const get = (list, id) => list.find((e) => e.id === id)?.data;

/** The tracks of a WebM/Matroska file in the form readMp4 gives, or null when it is none. */
export async function readWebm(blob) {
  const file = new BlobReader(blob);
  const h = await file.read(0, 4);
  if (h.length < 4 || new DataView(h.buffer, h.byteOffset, 4).getUint32(0) !== ID.EBML) return null;
  let scale = 1e6, duration = 0, cluster = 0;
  const tracks = new Map();
  let o = 0;
  const block = (d, at, key, dur) => {
    const num = vint(d, 0);
    const t = tracks.get(num.v);
    if (!t) return;
    const rel = (d[num.n] << 24 >> 16) | d[num.n + 1];
    const flags = d[num.n + 2];
    if (flags & 6) { t.laced = true; return; }
    const head = num.n + 3;
    t.s.push([at + head, d.size - head, ((cluster + rel) * scale) / 1e9 - t.delay, dur ? (dur * scale) / 1e9 : 0, (key ?? flags & 128) ? 1 : 0]);
  };
  while (o < file.size) {
    const d = await file.read(o, 12);
    if (d.length < 2) break;
    const i = vint(d, 0, true), s = vint(d, i.n);
    if (i.n > 4) break;
    const at = o + i.n + s.n;
    // Step into the containers that hold everything else.
    if (i.v === ID.Segment || i.v === ID.Cluster) { o = at; continue; }
    if (s.v < 0) break;
    if (i.v === ID.Time) cluster = uint(await file.read(at, s.v));
    else if (i.v === ID.Simple) { const b = (await file.read(at, Math.min(s.v, 12))).slice(); b.size = s.v; block(b, at, null, 0); }
    else if (i.v === ID.Group) {
      const g = elements(await file.read(at, s.v));
      const b = g.find((e) => e.id === ID.Block);
      if (b) { const c = b.data.slice(0, 12); c.size = b.data.length; block(c, at + b.at, !g.some((e) => e.id === ID.Ref), uint(get(g, ID.BlockDur) || [])); }
    } else if (i.v === ID.Info) {
      const e = elements(await file.read(at, s.v));
      scale = uint(get(e, ID.Scale) || [15, 66, 64]);
      const dur = get(e, ID.Duration);
      if (dur) duration = (float(dur) * scale) / 1e9;
    } else if (i.v === ID.Tracks) {
      for (const t of elements(await file.read(at, s.v)).filter((e) => e.id === ID.Track)) {
        const e = elements(t.data);
        const type = uint(get(e, ID.Type) || []);
        if (type !== 1 && type !== 2) continue;
        const name = new TextDecoder().decode(get(e, ID.Codec)).replace(/\0+$/, '');
        const priv = get(e, ID.Private)?.slice() || null;
        const v = elements(get(e, ID.Video) || new Uint8Array(0)), a = elements(get(e, ID.Audio) || new Uint8Array(0));
        const tr = { kind: type === 1 ? 'video' : 'audio', fourcc: name, codec: null, description: null, rot: 0, enabled: true, s: [], delay: uint(get(e, ID.Delay) || []) / 1e9, step: uint(get(e, ID.DefaultDur) || []) / 1e9 };
        if (type === 1) { tr.w = uint(get(v, ID.W) || []); tr.h = uint(get(v, ID.H) || []); } else { tr.rate = Math.round(get(a, ID.Rate) ? float(get(a, ID.Rate)) : 8000); tr.channels = uint(get(a, ID.Channels) || [1]); }
        if (name === 'V_VP8') tr.codec = 'vp8';
        else if (name === 'V_VP9') tr.codec = 'vp09.00.51.08';
        else if (name === 'V_AV1') tr.codec = priv ? codecFrom('av1C', priv) : 'av01.0.08M.08';
        else if (name === 'V_MPEG4/ISO/AVC' && priv) { tr.codec = codecFrom('avcC', priv); tr.description = priv; }
        else if (name === 'V_MPEGH/ISO/HEVC' && priv) { tr.codec = codecFrom('hvcC', priv); tr.description = priv; }
        else if (name === 'A_OPUS') { tr.codec = 'opus'; tr.description = priv; }
        else if (name === 'A_VORBIS') { tr.codec = 'vorbis'; tr.description = priv; }
        else if (name === 'A_MPEG/L3') tr.codec = 'mp3';
        else if (name.startsWith('A_AAC') && priv) { tr.codec = 'mp4a.40.2'; tr.description = priv; }
        tracks.set(uint(get(e, ID.Num) || []), tr);
      }
    }
    o = at + s.v;
  }
  return [...tracks.values()].filter((t) => t.s.length).map(({ s, step, delay, laced, ...t }) => {
    if (laced) t.codec = null; // several packets in one block: not read here
    const n = s.length;
    const col = (k, A = Float64Array) => A.from(s, (x) => x[k]);
    const pts = col(2), dur = col(3);
    const sorted = Float64Array.from(pts).sort();
    const usual = step || (n > 1 ? (sorted[n - 1] - sorted[0]) / (n - 1) : 0.04);
    for (let i = 0; i < n; i++) if (!dur[i]) dur[i] = usual;
    return { ...t, dur: Math.max(sorted[n - 1] + usual, 0) || duration, table: { n, off: col(0), size: col(1, Uint32Array), key: col(4, Uint8Array), pts, dts: pts, dur } };
  });
}

// ---------------------------------------------------------------- writing

const idBytes = (id) => { const b = []; for (let v = id; v; v = Math.floor(v / 256)) b.unshift(v % 256); return b; };
const sizeBytes = (n) => { const w = new Writer(8); return w.u8(1).u24(Math.floor(n / 2 ** 32)).u32(n % 2 ** 32).done(); };
const elem = (id, ...parts) => {
  const body = parts.flat().map(toBytes);
  const len = body.reduce((a, b) => a + b.length, 0);
  const w = new Writer(len + 16);
  w.bytes(idBytes(id)).bytes(sizeBytes(len));
  for (const b of body) w.bytes(b);
  return w.done();
};
const num = (id, v) => { const b = []; let x = v; do { b.unshift(x % 256); x = Math.floor(x / 256); } while (x); return elem(id, new Uint8Array(b)); };
const flt = (id, v) => elem(id, new Writer(8).f64(v).done());
const text = (id, s) => elem(id, new TextEncoder().encode(s));

/**
 * Writes a WebM file: add tracks, then sample(track, data, { pts, dur, key }) with pts in seconds,
 * then finish() → Blob. A new cluster starts at each key frame (or after 5 s without video).
 */
export class WebmWriter {
  constructor() { this.tracks = []; this.sink = new BlobSink(); this.queue = []; this.clusters = []; this.end = 0; }
  addVideo({ codec, w, h, description }) { const t = { kind: 'video', num: this.tracks.length + 1, codec, w, h, description, last: 0, ended: false }; this.tracks.push(t); return t; }
  addAudio({ rate, channels, description }) { const t = { kind: 'audio', num: this.tracks.length + 1, codec: 'opus', rate, channels, description, last: 0, ended: false }; this.tracks.push(t); return t; }

  sample(t, data, { pts, dur = 0, key = true }) {
    t.last = pts;
    this.end = Math.max(this.end, pts + dur);
    this.queue.push({ t, data, pts, key });
    this.write(Math.min(...this.tracks.map((x) => x.last)));
  }
  /** Blocks have to be in the order of time: write those no track can still come before. */
  write(until) {
    if (this.queue.length < 60 && until !== Infinity) return;
    this.queue.sort((a, b) => a.pts - b.pts);
    let n = 0;
    while (n < this.queue.length && this.queue[n].pts < until) n++;
    for (const { t, data, pts, key } of this.queue.splice(0, n)) {
      const ms = Math.max(0, Math.round(pts * 1000));
      const c = this.cluster;
      const videoKey = t.kind === 'video' && key;
      if (!c || (videoKey && ms - c.ms > 500) || ms - c.ms > 30000 || (ms - c.ms > 5000 && !this.tracks.some((x) => x.kind === 'video'))) {
        this.close();
        this.cluster = { ms, parts: [], size: 0, video: videoKey };
      }
      const cur = this.cluster;
      const rel = ms - cur.ms;
      const head = new Writer(16);
      head.u8(ID.Simple).bytes(sizeBytes(data.length + 4)).u8(0x80 | t.num).u16(rel & 0xffff).u8(key ? 0x80 : 0);
      const h = head.done();
      cur.parts.push(h, data);
      cur.size += h.length + data.length;
    }
  }
  close() {
    const c = this.cluster;
    if (!c) return;
    const time = num(ID.Time, c.ms);
    const w = new Writer(32);
    w.bytes(idBytes(ID.Cluster)).bytes(sizeBytes(c.size + time.length)).bytes(time);
    this.clusters.push({ ms: c.ms, at: this.sink.add(w.done()) });
    for (const p of c.parts) this.sink.add(p);
    this.cluster = null;
  }
  finish() {
    this.write(Infinity);
    this.close();
    const ebml = elem(ID.EBML, num(0x4286, 1), num(0x42f7, 1), num(0x42f2, 4), num(0x42f3, 8), text(0x4282, 'webm'), num(0x4287, 4), num(0x4285, 2));
    const info = elem(ID.Info, num(ID.Scale, 1000000), flt(ID.Duration, this.end * 1000), text(0x4d80, txt('Filme')), text(0x5741, txt('Filme')));
    const tracks = elem(ID.Tracks, ...this.tracks.map((t) => elem(ID.Track, num(ID.Num, t.num), num(ID.Uid, t.num), num(ID.Type, t.kind === 'video' ? 1 : 2), num(ID.Lacing, 0),
      text(ID.Codec, { vp8: 'V_VP8', vp9: 'V_VP9', av1: 'V_AV1', opus: 'A_OPUS' }[t.codec]),
      t.description ? elem(ID.Private, t.description) : [],
      t.kind === 'video'
        ? elem(ID.Video, num(ID.W, t.w), num(ID.H, t.h))
        // OpusHead says how many samples the decoder has to drop at the start.
        : [num(ID.Delay, Math.round((((t.description?.[10] || 0) + (t.description?.[11] || 0) * 256) / 48000) * 1e9)), num(ID.PreRoll, 80000000), elem(ID.Audio, flt(ID.Rate, t.rate), num(ID.Channels, t.channels))])));
    const cueTrack = (this.tracks.find((t) => t.kind === 'video') || this.tracks[0]).num;
    // Positions in the index depend on its own length: elements use fixed 8-byte positions, so measure first.
    const cues = (base) => elem(ID.Cues, ...this.clusters.map((c) => elem(ID.Cue, num(ID.CueTime, c.ms), elem(ID.CuePos, num(ID.CueTrack, cueTrack), elem(ID.CueCluster, new Writer(8).u64(base + c.at).done())))));
    const base = info.length + tracks.length + cues(0).length;
    const head = [info, tracks, cues(base)];
    const segment = new Writer(16).bytes(idBytes(ID.Segment)).bytes(sizeBytes(base + this.sink.size)).done();
    return new Blob([ebml, segment, ...head, ...this.sink.list()], { type: this.tracks.some((t) => t.kind === 'video') ? 'video/webm' : 'audio/webm' });
  }
}
