/**
 * Writes the finished movie: decodes the sources, draws every picture, mixes the sound, encodes
 * both with the browser's encoders (WebCodecs) and puts them into a file. Everything happens on the
 * device; the finished file is a Blob.
 */
import { txt } from '../../shared/lang.js';
import { autoFps, clipGain, duration, layout, lengthOf, mediaOf, musicGain, outputSize } from './timeline.js';
import { drawMoment } from './compose.js';
import { RATE, VideoReader, canDecodeVideo, nextEvent, openAudio, rateOf } from './decode.js';
import { aacConfig, Mp4Writer } from './mp4.js';
import { WebmWriter } from './webm.js';
import { GifWriter } from './gif.js';
import { BlobSink, toBytes } from './bytes.js';
import { toInt16, wavHeader } from './pcm.js';

export const FORMATS = [
  { id: 'mp4', label: 'MP4 (.mp4)', ext: 'mp4', video: true, audio: true, hint: txt('Läuft überall: Handy, Fernseher, WhatsApp, Computer.') },
  { id: 'mov', label: 'QuickTime (.mov)', ext: 'mov', video: true, audio: true, hint: txt('Für iMovie, Final Cut und andere Programme auf dem Mac.') },
  { id: 'webm', label: 'WebM (.webm)', ext: 'webm', video: true, audio: true, hint: txt('Für Webseiten; nicht auf jedem Gerät abspielbar.') },
  { id: 'gif', label: 'GIF (.gif)', ext: 'gif', video: true, audio: false, hint: txt('Bewegtes Bild ohne Ton, für kurze Ausschnitte.') },
  { id: 'm4a', label: txt('Nur Ton: M4A (.m4a)'), ext: 'm4a', video: false, audio: true, hint: txt('Nur der Ton, klein gespeichert.') },
  { id: 'wav', label: txt('Nur Ton: WAV (.wav)'), ext: 'wav', video: false, audio: true, hint: txt('Nur der Ton, unkomprimiert (etwa 11 MB pro Minute).') },
];
export const SIZES = [2160, 1080, 720, 480];
export const GIF_SIZES = [480, 360, 240];
export const QUALITIES = [['high', txt('Hoch'), 0.17], ['medium', txt('Mittel'), 0.1], ['low', txt('Klein'), 0.05]];
const AUDIO_RATES = { high: 256000, medium: 192000, low: 128000 };

export function videoBitrate(w, h, fps, quality) {
  const bpp = QUALITIES.find((q) => q[0] === quality)[2];
  // Faster pictures differ less from each other, bigger ones need less per pixel.
  return Math.round(w * h * 30 * (fps / 30) ** 0.6 * bpp * (1920 * 1080 / (w * h)) ** 0.2);
}
/** About how large the file gets, in bytes (null: can't say). */
export function estimate(p, o) {
  const d = duration(p);
  if (o.format === 'wav') return d * RATE * 4;
  if (o.format === 'gif') return null;
  const { w, h } = outputSize(p, o.size);
  return (d * ((o.format === 'm4a' ? 0 : videoBitrate(w, h, o.fps || 30, o.quality)) + AUDIO_RATES[o.quality])) / 8;
}

// ---------------------------------------------------------------- what this device can write

const avcLevel = (w, h, fps) => {
  const mb = Math.ceil(w / 16) * Math.ceil(h / 16), rate = mb * fps;
  return [['1e', 1620, 40500], ['1f', 3600, 108000], ['28', 8192, 245760], ['2a', 8704, 522240], ['32', 22080, 589824], ['33', 36864, 983040], ['34', 36864, 2073600], ['3c', 139264, 4177920]].find(([, m, r]) => mb <= m && rate <= r)?.[0] || '3e';
};
async function pickVideo(kind, w, h, fps, bitrate) {
  if (!globalThis.VideoEncoder) return null;
  const level = avcLevel(w, h, fps);
  const list = kind === 'webm' ? [['vp09.00.51.08', 'vp9'], ['vp8', 'vp8'], ['av01.0.13M.08', 'av1']] : [`avc1.6400${level}`, `avc1.4d00${level}`, `avc1.4200${level}`, `avc1.42e0${level}`].map((c) => [c, 'avc1']);
  for (const [codec, name] of list) {
    const config = { codec, width: w, height: h, bitrate, framerate: fps, latencyMode: 'quality', ...(name === 'avc1' ? { avc: { format: 'avc' } } : {}) };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return { config, name }; } catch { /* next */ }
  }
  return null;
}
async function pickAudio(codec, bitrate) {
  if (!globalThis.AudioEncoder) return null;
  const config = { codec: codec === 'aac' ? 'mp4a.40.2' : 'opus', sampleRate: RATE, numberOfChannels: 2, bitrate, ...(codec === 'aac' ? { aac: { format: 'aac' } } : {}) };
  for (const c of [config, { ...config, bitrate: 128000 }]) {
    try { if ((await AudioEncoder.isConfigSupported(c)).supported) return { config: c, name: codec }; } catch { /* next */ }
  }
  return null;
}

/** For each format: { ok, why, note } on this device. */
export async function support() {
  const [avc, vp, aac, opus] = await Promise.all([pickVideo('mp4', 1280, 720, 30, 4e6), pickVideo('webm', 1280, 720, 30, 4e6), pickAudio('aac', 192000), pickAudio('opus', 128000)]);
  const none = txt('Dieser Browser kann keine Videos schreiben. Nimm eine aktuelle Fassung von Safari, Chrome oder Edge.');
  const audioOut = !!(globalThis.AudioDecoder || globalThis.OfflineAudioContext);
  const out = {};
  const opusNote = txt('Dieser Browser kann keinen AAC-Ton schreiben, der Ton wird als Opus gespeichert. Manche Geräte spielen ihn nicht ab; Safari oder Chrome auf Mac, Windows oder Handy schreiben AAC.');
  out.mp4 = !avc ? { ok: false, why: globalThis.VideoEncoder ? txt('Dieses Gerät kann kein H.264 schreiben – WebM geht vielleicht.') : none }
    : aac ? { ok: true } : opus ? { ok: true, note: opusNote } : { ok: false, why: txt('Dieser Browser kann für MP4 keinen Ton schreiben (Safari kann es ab Version 26). QuickTime (.mov) geht.') };
  out.mov = !avc ? { ok: false, why: out.mp4.why } : aac ? { ok: true } : { ok: true, note: txt('Der Ton wird unkomprimiert gespeichert, weil dieser Browser kein AAC schreiben kann.') };
  out.webm = vp && opus ? { ok: true } : { ok: false, why: globalThis.VideoEncoder ? txt('Dieses Gerät kann kein WebM schreiben – MP4 geht.') : none };
  out.gif = { ok: true };
  out.m4a = aac ? { ok: true } : { ok: false, why: txt('Dieser Browser kann keinen AAC-Ton schreiben – WAV geht.') };
  out.wav = { ok: true };
  if (!globalThis.VideoDecoder) out.gif = { ok: false, why: none };
  if (!audioOut) out.wav = { ok: false, why: none };
  return out;
}

const description = (meta) => (meta?.decoderConfig?.description ? toBytes(meta.decoderConfig.description).slice() : null);
/**
 * Encoders put some silence in front of AAC sound (how much differs by browser), which the file has
 * to name so that sound and picture stay together. Measured once with a click.
 */
let aacDelay = null;
async function measureAacDelay(config) {
  if (aacDelay !== null) return aacDelay;
  aacDelay = 0;
  try {
    if (!globalThis.AudioDecoder) return aacDelay;
    const chunks = [];
    let meta = null;
    const enc = new AudioEncoder({ output: (c, m) => { chunks.push(c); meta ||= m?.decoderConfig; }, error: () => {} });
    enc.configure(config);
    const n = 24000, at = 12000;
    const d = new Float32Array(n * 2);
    for (let i = 0; i < 48; i++) d[at + i] = d[n + at + i] = 0.8 * Math.cos((i - 24) / 4) * Math.exp(-(((i - 24) / 8) ** 2));
    const a = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: 0, data: d });
    enc.encode(a);
    a.close();
    await enc.flush();
    enc.close();
    const out = [];
    const dec = new AudioDecoder({ output: (x) => { const b = new Float32Array(x.numberOfFrames); x.copyTo(b, { planeIndex: 0, format: 'f32-planar' }); out.push(...b); x.close(); }, error: () => {} });
    dec.configure({ ...meta, description: aacConfig(description({ decoderConfig: meta })) });
    for (const c of chunks) dec.decode(c);
    await dec.flush();
    dec.close();
    let best = 0;
    for (let i = 1; i < out.length; i++) if (Math.abs(out[i]) > Math.abs(out[best])) best = i;
    const delay = best - (at + 24);
    if (delay > 0 && delay < 5000) aacDelay = delay;
  } catch { /* leave it at none */ }
  return aacDelay;
}

// ---------------------------------------------------------------- the export

export class Cancelled extends Error { constructor() { super(txt('Abgebrochen')); this.name = 'Cancelled'; } }

/**
 * p: the movie; o: { format, size, quality, fps }; files(media) → { blob, tracks, bitmap, buffer() };
 * progress(0 … 1); signal: AbortSignal. Returns { blob, notes: [text] }.
 */
export async function exportMovie(p, o, files, progress = () => {}, signal = null) {
  const lay = layout(p);
  const total = duration(p);
  if (!lay.length) throw new Error(txt('Der Film ist noch leer'));
  const format = FORMATS.find((f) => f.id === o.format);
  const notes = [];
  const readers = new Map();
  const closers = [];
  const check = () => { if (signal?.aborted) throw new Cancelled(); };
  const track = (m, kind) => files(m).tracks?.filter((t) => t.kind === kind) || [];

  try {
    // Every clip has its own reader, so two pieces of one video can overlap in a transition.
    const video = async (e) => {
      const key = `v${e.clip.id}`;
      if (!readers.has(key)) {
        const m = mediaOf(p, e.clip);
        const t = track(m, 'video')[0];
        if (!t || !(await canDecodeVideo(t))) throw new Error(txt`„${m.name}“: dieses Videoformat kann der Browser nicht lesen`);
        readers.set(key, new VideoReader(files(m).blob, t));
      }
      return readers.get(key);
    };
    const audio = async (key, m) => {
      if (readers.has(key)) return readers.get(key);
      let r = null;
      if (m.kind === 'audio') r = await files(m).audio();
      else {
        const list = track(m, 'audio');
        for (const t of list) { r = await openAudio(files(m).blob, t); if (r) break; }
        if (list.length && !r) notes.push(txt`Der Ton von „${m.name}“ hat ein Format, das dieser Browser nicht lesen kann. Er fehlt im Film.`);
      }
      readers.set(key, r);
      return r;
    };
    const drop = (now) => {
      for (const e of lay) {
        if (e.end > now) continue;
        for (const k of [`v${e.clip.id}`, `a${e.clip.id}`]) if (readers.get(k)) { readers.get(k).close(); readers.set(k, null); }
      }
    };

    /** The mixed sound from sample `from` on: [left, right]. */
    const mix = async (from, n) => {
      const L = new Float32Array(n), R = new Float32Array(n);
      const t0 = from / RATE, t1 = (from + n) / RATE;
      const add = async (key, m, start, end, srcAt, gain) => {
        const a = Math.max(0, Math.ceil(start * RATE) - from), b = Math.min(n, Math.floor(end * RATE) - from);
        if (b <= a) return;
        const r = await audio(key, m);
        if (!r) return;
        const [l, rr] = await r.read(srcAt((from + a) / RATE), b - a);
        const STEP = 64;
        for (let i = 0; i < b - a; i += STEP) {
          const g0 = gain((from + a + i) / RATE), g1 = gain((from + a + Math.min(i + STEP, b - a)) / RATE);
          for (let k = i; k < Math.min(i + STEP, b - a); k++) {
            const g = g0 + ((g1 - g0) * (k - i)) / STEP;
            L[a + k] += l[k] * g;
            R[a + k] += rr[k] * g;
          }
        }
      };
      for (const e of lay) {
        const m = mediaOf(p, e.clip);
        if (m.kind !== 'video' || !e.clip.vol || e.end <= t0 || e.start >= t1) continue;
        await add(`a${e.clip.id}`, m, e.start, e.end, (t) => e.clip.in + t - e.start, (t) => clipGain(e, t));
      }
      for (const x of p.music) {
        const end = Math.min(x.start + lengthOf(x), total);
        if (!x.vol || end <= t0 || x.start >= t1) continue;
        await add(`m${x.id}`, mediaOf(p, x), x.start, end, (t) => x.in + t - x.start, (t) => musicGain(x, t, total));
      }
      return [L, R];
    };

    const samples = Math.round(total * RATE);
    if (format.id === 'wav') {
      const sink = new BlobSink();
      for (let at = 0; at < samples; at += RATE) {
        check();
        const n = Math.min(RATE, samples - at);
        const [l, r] = await mix(at, n);
        sink.add(toInt16(l, r));
        drop((at + n) / RATE);
        progress((at + n) / samples);
      }
      return { blob: new Blob([wavHeader(sink.size), ...sink.list()], { type: 'audio/wav' }), notes };
    }

    // Pictures
    const { w, h } = format.video ? outputSize(p, o.size) : { w: 0, h: 0 };
    const rates = p.clips.map((c) => { const m = mediaOf(p, c); return m.kind === 'video' ? rateOf(track(m, 'video')[0] || { table: { n: 0 } }) : 0; });
    const fps = format.id === 'gif' ? 12.5 : o.fps || autoFps(rates);
    const frames = Math.max(1, Math.round(total * fps));
    let canvas, g;
    if (format.video) {
      canvas = new OffscreenCanvas(w, h);
      g = canvas.getContext('2d', { alpha: false, willReadFrequently: format.id === 'gif' });
    }
    const paint = async (t) => {
      const pics = new Map();
      for (const e of lay) {
        if (t < e.start - 1e-6 || (t >= e.end && e !== lay.at(-1))) continue;
        const m = mediaOf(p, e.clip);
        const f = files(m);
        if (m.kind === 'image') { pics.set(e, { img: f.bitmap, w: f.bitmap.width, h: f.bitmap.height, rot: 0 }); continue; }
        const r = await video(e);
        const last = Math.max(e.clip.in, e.clip.out - 0.001);
        const frame = await r.frameAt(Math.min(e.clip.in + (t - e.start), last));
        pics.set(e, { img: frame, w: r.t.showW || frame.displayWidth, h: frame.displayHeight, rot: r.t.rot });
      }
      drawMoment(g, w, h, p, lay, t, (e) => pics.get(e));
    };

    if (format.id === 'gif') {
      const gif = new GifWriter(w, h);
      for (let i = 0; i < frames; i++) {
        check();
        await paint(i / fps);
        gif.frame(g.getImageData(0, 0, w, h).data, 1 / fps);
        drop(i / fps);
        progress((i + 1) / frames);
        if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
      }
      return { blob: gif.finish(), notes };
    }

    // Encoders and the file
    const webm = format.id === 'webm';
    const file = webm ? new WebmWriter() : new Mp4Writer(format.id);
    let failed = null;
    const fail = (e) => { failed ||= e; };
    let vEnc = null, vTrack = null, waitingV = [];
    if (format.video) {
      const pick = await pickVideo(format.id, w, h, fps, videoBitrate(w, h, fps, o.quality));
      if (!pick) throw new Error(txt`Dieses Gerät kann keinen Film mit ${w} × ${h} Punkten und ${fps} Bildern pro Sekunde schreiben. Wähle eine kleinere Größe.`);
      vEnc = new VideoEncoder({
        output: (c, meta) => {
          const data = new Uint8Array(c.byteLength);
          c.copyTo(data);
          if (!vTrack) vTrack = file.addVideo({ codec: pick.name, w, h, description: meta?.decoderConfig?.description ? toBytes(meta.decoderConfig.description).slice() : undefined });
          const s = { pts: c.timestamp / 1e6, dur: 1 / fps, key: c.type === 'key' };
          // The WebM writer orders by time, so it has to know every track before it starts writing.
          if (waitingV) waitingV.push([data, s]); else file.sample(vTrack, data, s);
          vEnc.wake?.();
        },
        error: (e) => { fail(e); vEnc.wake?.(); },
      });
      vEnc.configure(pick.config);
      closers.push(() => vEnc.state !== 'closed' && vEnc.close());
    }
    const abr = AUDIO_RATES[o.quality];
    const pickA = webm ? await pickAudio('opus', Math.min(abr, 192000)) : (await pickAudio('aac', abr)) || (format.id === 'mp4' ? await pickAudio('opus', Math.min(abr, 192000)) : null);
    const pcm = !pickA && format.id === 'mov';
    if (!pickA && !pcm) throw new Error(txt('Dieser Browser kann in dieses Format keinen Ton schreiben'));
    const silent = !p.music.some((x) => x.vol) && !p.clips.some((c) => c.vol && mediaOf(p, c).kind === 'video' && track(mediaOf(p, c), 'audio').length);
    if (silent && !format.video) throw new Error(txt('Der Film hat keinen Ton'));
    let aEnc = null, aTrack = null, waitingA = [];
    if (!silent) {
      if (pcm) aTrack = file.addAudio({ codec: 'pcm', rate: RATE, channels: 2 });
      else {
        const delay = pickA.name === 'aac' ? await measureAacDelay(pickA.config) : 0;
        aEnc = new AudioEncoder({
          output: (c, meta) => {
            const data = new Uint8Array(c.byteLength);
            c.copyTo(data);
            if (!aTrack) {
              const d = pickA.name === 'aac' ? aacConfig(description(meta)) : description(meta) || new Uint8Array([79, 112, 117, 115, 72, 101, 97, 100, 1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0]);
              aTrack = file.addAudio({ codec: pickA.name, description: d, rate: RATE, channels: 2, bitrate: pickA.config.bitrate, delay: pickA.name === 'aac' ? delay : d[10] + d[11] * 256 });
              aTrack.total = samples;
            }
            const len = pickA.name === 'aac' ? 1024 : Math.round(((c.duration || 20000) * RATE) / 1e6);
            const s = webm ? { pts: c.timestamp / 1e6, dur: len / RATE } : { dur: len };
            if (waitingA) waitingA.push([data, s]); else file.sample(aTrack, data, s);
            aEnc.wake?.();
          },
          error: (e) => { fail(e); aEnc.wake?.(); },
        });
        aEnc.configure(pickA.config);
        closers.push(() => aEnc.state !== 'closed' && aEnc.close());
      }
    } else { waitingA = null; }
    const release = () => {
      // Both encoders have started (or are done): hand over what was held back.
      if ((vEnc && !vTrack) || (!silent && !aTrack)) return;
      if (vEnc && waitingV) { const q = waitingV; waitingV = null; for (const [d, s] of q) file.sample(vTrack, d, s); }
      if (waitingA) { const q = waitingA; waitingA = null; for (const [d, s] of q) file.sample(aTrack, d, s); }
    };

    // In steps of half a second: first the sound, then the pictures, so the file is well mixed.
    const step = RATE / 2;
    let at = 0, i = 0;
    while (at < samples || i < frames) {
      check();
      if (failed) throw failed;
      const until = Math.min(at + step, samples);
      if (!silent && until > at) {
        const [l, r] = await mix(at, until - at);
        if (pcm) file.sample(aTrack, toInt16(l, r), { dur: l.length });
        else {
          const d = new Float32Array(l.length * 2);
          for (let k = 0; k < l.length; k++) { d[k] = Math.max(-1, Math.min(1, l[k])); d[l.length + k] = Math.max(-1, Math.min(1, r[k])); }
          const a = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: l.length, numberOfChannels: 2, timestamp: Math.round((at / RATE) * 1e6), data: d });
          aEnc.encode(a);
          a.close();
        }
      }
      at = until;
      if (format.video) {
        while (i < frames && (i / fps < at / RATE || at >= samples)) {
          check();
          if (failed) throw failed;
          await paint(i / fps);
          const f = new VideoFrame(canvas, { timestamp: Math.round((i / fps) * 1e6), duration: Math.round(1e6 / fps) });
          vEnc.encode(f, { keyFrame: i % Math.round(fps * 2) === 0 });
          f.close();
          i++;
          progress(Math.min(0.99, i / frames));
          while (vEnc.encodeQueueSize > 6 && !failed) { await nextEvent(vEnc, 'dequeue'); check(); }
        }
      } else { i = frames; progress(Math.min(0.99, at / samples)); await new Promise((r) => setTimeout(r, 0)); }
      release();
      drop(at / RATE);
    }
    if (vEnc) await vEnc.flush();
    if (aEnc) await aEnc.flush();
    if (failed) throw failed;
    check();
    release();
    const blob = file.finish();
    progress(1);
    return { blob, notes };
  } finally {
    for (const r of readers.values()) r?.close();
    for (const c of closers) { try { c(); } catch { /* already closed */ } }
  }
}
