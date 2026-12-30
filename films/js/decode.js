/**
 * Pictures and sound out of the source files for the export, with the browser's decoders
 * (WebCodecs): VideoReader gives the picture shown at a time, AudioReader the sound of a stretch
 * at 48 kHz. Both read the file piece by piece, so long videos need little memory.
 */
import { txt } from '../../shared/lang.js';
import { BlobReader } from './bytes.js';
import { readMp4 } from './mp4.js';
import { readWebm } from './webm.js';
import { decodePcm, margin, resample, toStereo } from './pcm.js';

export const RATE = 48000;
export const CODEC_NAMES = { avc1: 'H.264', avc3: 'H.264', hvc1: 'HEVC (H.265)', hev1: 'HEVC (H.265)', dvh1: 'HEVC (Dolby Vision)', dvhe: 'HEVC (Dolby Vision)', vp09: 'VP9', V_VP9: 'VP9', V_VP8: 'VP8', av01: 'AV1', V_AV1: 'AV1', apcn: 'ProRes', apch: 'ProRes', apcs: 'ProRes', apco: 'ProRes', ap4h: 'ProRes', mp4v: 'MPEG-4', jpeg: 'Motion JPEG', mjpa: 'Motion JPEG' };

/** The video and sound tracks of a file, or null when its container is not one we read. */
export async function readTracks(blob) {
  return (await readMp4(blob)) || (await readWebm(blob));
}

/** Frames per second of a video track. */
export const rateOf = (t) => (t.table.n > 1 ? t.table.n / (t.table.dur.reduce((a, b) => a + b, 0) || 1) : 0);

const videoConfig = (t) => ({ codec: t.codec, codedWidth: t.w, codedHeight: t.h, ...(t.description ? { description: t.description } : {}) });

/** Can this device decode the video track? */
export async function canDecodeVideo(t) {
  if (!t.codec || !globalThis.VideoDecoder) return false;
  try { return !!(await VideoDecoder.isConfigSupported(videoConfig(t))).supported; } catch { return false; }
}
const audioConfig = (t) => ({ codec: t.codec, sampleRate: t.rate, numberOfChannels: t.channels, ...(t.description ? { description: t.description } : {}) });
export async function canDecodeAudio(t) {
  if (t.codec === 'pcm') return true;
  if (!t.codec) return false;
  if (globalThis.AudioDecoder) { try { if ((await AudioDecoder.isConfigSupported(audioConfig(t))).supported) return true; } catch { /* not this one */ } }
  return t.codec === 'mp4a.40.2' && !!t.description; // through decodeAudioData, see AdtsReader
}

/** Wait for one of the decoder's or encoder's events; the timer is only a safety net. */
export const nextEvent = (target, name) => new Promise((resolve) => {
  const done = () => { clearTimeout(timer); target.removeEventListener?.(name, done); target.wake = null; resolve(); };
  const timer = setTimeout(done, 250);
  target.addEventListener?.(name, done, { once: true });
  target.wake = done;
});

export class VideoReader {
  constructor(blob, track) {
    this.file = new BlobReader(blob);
    this.t = track;
    this.sorted = Float64Array.from(track.table.pts).sort();
    this.frames = [];
    this.error = null;
    this.next = -1; // the sample to feed next
    this.hold = null;
  }
  /** The time of the picture shown at t. */
  target(t) {
    const s = this.sorted;
    let lo = 0, hi = s.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (s[m] <= t + 1e-4) lo = m; else hi = m - 1; }
    return s[lo];
  }
  /** The key frame decoding has to start from to show the picture of time pts. */
  keyFor(pts) {
    const { key, pts: p, n } = this.t.table;
    let best = 0;
    for (let i = 0; i < n; i++) {
      if (!key[i]) continue;
      if (p[i] <= pts + 1e-6) best = i; else if (i > best) break;
    }
    return best;
  }
  start(k) {
    this.clear();
    if (this.dec && this.dec.state !== 'closed') this.dec.close();
    this.error = null;
    const dec = new VideoDecoder({
      output: (f) => { if (this.dec !== dec) return f.close(); this.frames.push(f); dec.wake?.(); },
      error: (e) => { if (this.dec === dec) { this.error = e; dec.wake?.(); } },
    });
    this.dec = dec;
    dec.configure({ ...videoConfig(this.t), optimizeForLatency: false });
    this.next = k;
    this.from = this.t.table.pts[k];
    this.flushed = false;
    this.fed = -Infinity;
  }
  clear() { for (const f of this.frames) f.close(); this.frames = []; }

  /** The decoded picture shown at time t (a VideoFrame that stays valid until the next call). */
  async frameAt(t) {
    const s = this.t.table;
    const want = this.target(t);
    const us = Math.round(want * 1e6);
    const have = this.frames[0]?.timestamp;
    const back = have === undefined ? want < this.at : us < have - 1000;
    const key = this.next < 0 || back || want > this.fed + 0.5 ? this.keyFor(want) : -1;
    // Start anew when going back, or when a later key frame is a shorter way there.
    if (this.next < 0 || back || (key > this.next)) this.start(key);
    this.at = want;
    for (;;) {
      while (this.frames.length > 1 && this.frames[1].timestamp <= us + 1000) this.frames.shift().close();
      const first = this.frames[0];
      if (first && first.timestamp >= us - 1000) return first;
      if (this.error) throw new Error(txt`Das Video konnte nicht gelesen werden (${this.error.message})`);
      if (this.flushed) { if (first) return first; throw new Error(txt('Das Video enthält an dieser Stelle kein lesbares Bild')); }
      if (this.next < s.n) {
        if (this.dec.decodeQueueSize < 8 && this.frames.length < 4) {
          const i = this.next++;
          // Pictures that belong before the key frame we started at can't be decoded.
          if (s.pts[i] < this.from - 1e-6) continue;
          this.fed = Math.max(this.fed, s.pts[i]);
          const data = await this.file.read(s.off[i], s.size[i]);
          this.dec.decode(new EncodedVideoChunk({ type: s.key[i] ? 'key' : 'delta', timestamp: Math.round(s.pts[i] * 1e6), duration: Math.round(s.dur[i] * 1e6), data }));
          continue;
        }
      } else if (!this.flushing) {
        const dec = this.dec;
        this.flushing = dec.flush().then(() => { if (this.dec === dec) this.flushed = true; }, (e) => { if (this.dec === dec) this.error ||= e; }).finally(() => { this.flushing = null; dec.wake?.(); });
      }
      await nextEvent(this.dec, 'dequeue');
    }
  }
  close() { this.clear(); if (this.dec && this.dec.state !== 'closed') this.dec.close(); this.dec = null; }
}

// ---------------------------------------------------------------- sound

/** A whole file decoded at once (music): read(t, n) → [left, right] at 48 kHz from second t. */
export class BufferReader {
  constructor(buffer) { this.b = buffer; this.ch = toStereo(Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))); }
  async read(t, n) {
    return this.ch.map((c) => resample(c, 0, t * this.b.sampleRate, this.b.sampleRate, RATE, n));
  }
  close() {}
}

/** Shared by the readers below: decoded pieces, kept while they are needed. */
class PieceReader {
  constructor(blob, track) {
    this.file = new BlobReader(blob, 512 * 1024);
    this.t = track;
    this.pieces = []; // { at (sample number), ch }
    this.rate = track.rate;
    this.next = 0;
  }
  sampleBefore(t) {
    const { pts, n } = this.t.table;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (pts[m] <= t) lo = m; else hi = m - 1; }
    return lo;
  }
  put(at, ch) {
    // Rounded times wobble by a sample: join on to the piece before.
    const last = this.pieces.at(-1);
    const end = last && last.at + last.ch[0].length;
    if (last && Math.abs(at - end) < this.rate * 0.004) at = end;
    this.pieces.push({ at, ch: toStereo(ch) });
  }
  async read(t, n) {
    const m = margin(this.rate, RATE);
    // The rate can change with the first decoded piece (HE-AAC), so look at it only after filling.
    const len = n / RATE;
    await this.fill(t - m / this.rate - 0.001, t + len + m / this.rate + 0.001);
    const from = Math.floor(t * this.rate) - m;
    const count = Math.ceil(len * this.rate) + 2 * m + 2;
    const buf = [new Float32Array(count), new Float32Array(count)];
    for (const p of this.pieces) {
      const a = Math.max(from, p.at), b = Math.min(from + count, p.at + p.ch[0].length);
      if (b <= a) continue;
      for (let c = 0; c < 2; c++) buf[c].set(p.ch[c].subarray(a - p.at, b - p.at), a - from);
    }
    this.pieces = this.pieces.filter((p) => p.at + p.ch[0].length > from - this.rate * 0.1);
    return buf.map((b) => resample(b, from, t * this.rate, this.rate, RATE, n));
  }
  covered(from, to) {
    if (!this.pieces.length) return false;
    const last = this.pieces.at(-1);
    return this.pieces[0].at <= from * this.rate + 1 && (last.at + last.ch[0].length) >= to * this.rate - 1;
  }
}

/** Sound decoded with WebCodecs. */
export class AudioReader extends PieceReader {
  start(i) {
    if (this.dec && this.dec.state !== 'closed') this.dec.close();
    this.pieces = [];
    this.next = i;
    this.flushed = false;
    this.error = null;
    const dec = new AudioDecoder({
      output: (d) => {
        if (this.dec === dec) {
          this.rate = d.sampleRate;
          const ch = Array.from({ length: d.numberOfChannels }, (_, c) => {
            const a = new Float32Array(d.numberOfFrames);
            d.copyTo(a, { planeIndex: c, format: 'f32-planar' });
            return a;
          });
          this.put(Math.round((d.timestamp / 1e6) * d.sampleRate), ch);
        }
        d.close();
        dec.wake?.();
      },
      error: (e) => { if (this.dec === dec) { this.error = e; dec.wake?.(); } },
    });
    this.dec = dec;
    dec.configure(audioConfig(this.t));
  }
  async fill(from, to) {
    const s = this.t.table;
    const first = Math.max(from, s.pts[0]);
    const last = Math.min(to, s.pts[s.n - 1] + s.dur[s.n - 1]);
    if (last <= first) return;
    const i = this.sampleBefore(first);
    // Two packets early: sound needs a moment to settle after a jump.
    if (!this.dec || (this.pieces[0] ? this.pieces[0].at > first * this.rate + 1 : i < this.next - 40) || i > this.next + 20) this.start(Math.max(0, i - 2));
    while (!this.covered(first, last)) {
      if (this.error) throw new Error(txt`Der Ton konnte nicht gelesen werden (${this.error.message})`);
      if (this.next < s.n && this.dec.decodeQueueSize < 30) {
        const k = this.next++;
        const data = await this.file.read(s.off[k], s.size[k]);
        this.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(s.pts[k] * 1e6), duration: Math.round(s.dur[k] * 1e6), data }));
        continue;
      }
      if (this.next >= s.n) {
        if (this.flushed) return;
        const dec = this.dec;
        if (!this.flushing) this.flushing = dec.flush().then(() => { if (this.dec === dec) this.flushed = true; }, (e) => { if (this.dec === dec) this.error ||= e; }).finally(() => { this.flushing = null; dec.wake?.(); });
      }
      await nextEvent(this.dec, 'dequeue');
    }
  }
  close() { if (this.dec && this.dec.state !== 'closed') this.dec.close(); this.dec = null; }
}

/** Uncompressed sound in .mov files. */
export class PcmReader extends PieceReader {
  async fill(from, to) {
    const s = this.t.table;
    const i = this.sampleBefore(Math.max(0, from));
    if (i > this.next || !this.pieces.length || this.pieces[0].at > Math.max(from, s.pts[0]) * this.rate + 1) { this.pieces = []; this.next = i; }
    while (this.next < s.n && s.pts[this.next] < to) {
      const k = this.next++;
      const data = await this.file.read(s.off[k], s.size[k]);
      this.put(Math.round(s.pts[k] * this.rate), decodePcm(data, this.t.channels, this.t.pcm));
    }
  }
  close() {}
}

/** AAC for browsers without AudioDecoder (Safari before 26): wrapped as an .aac file for decodeAudioData. */
export class AdtsReader extends PieceReader {
  constructor(blob, track) {
    super(blob, track);
    this.ctx = new OfflineAudioContext(2, 1, track.rate);
  }
  async fill(from, to) {
    const s = this.t.table;
    const c = this.t.description;
    const freq = ((c[0] & 7) << 1) | (c[1] >> 7), chan = (c[1] >> 3) & 15;
    const first = this.sampleBefore(Math.max(from, s.pts[0]));
    if (!this.pieces.length || this.pieces[0].at > Math.max(from, s.pts[0]) * this.rate + 1 || first > this.next) { this.pieces = []; this.next = first; }
    while (this.next < s.n && s.pts[this.next] < to) {
      const a = this.next, lead = Math.max(0, a - 3);
      const b = Math.min(s.n, a + 470); // about 10 s
      const parts = [];
      for (let i = lead; i < b; i++) {
        const len = s.size[i] + 7;
        parts.push(new Uint8Array([0xff, 0xf1, 0x40 | (freq << 2) | (chan >> 2), ((chan & 3) << 6) | (len >> 11), (len >> 3) & 255, ((len & 7) << 5) | 31, 0xfc]), (await this.file.read(s.off[i], s.size[i])).slice());
      }
      const buf = await this.ctx.decodeAudioData(await new Blob(parts).arrayBuffer());
      // Some decoders cut off the start: count from the end.
      const n = Math.min((b - a) * 1024, buf.length);
      this.put(Math.round((s.pts[a] + ((b - a) * 1024 - n) / this.rate) * this.rate), Array.from({ length: buf.numberOfChannels }, (_, k) => buf.getChannelData(k).slice(buf.length - n)));
      this.next = b;
    }
  }
  close() {}
}

/** The reader for a sound track; null when this device can't decode it. */
export async function openAudio(blob, track) {
  if (!(await canDecodeAudio(track))) return null;
  if (track.codec === 'pcm') return new PcmReader(blob, track);
  if (globalThis.AudioDecoder && (await AudioDecoder.isConfigSupported(audioConfig(track)).catch(() => ({}))).supported) return new AudioReader(blob, track);
  return new AdtsReader(blob, track);
}
