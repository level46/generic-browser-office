/**
 * The files a movie is made of: opening them (what is inside, can this browser use it), keeping them
 * in the browser (shared/db.js), small pictures for the timeline.
 */
import { txt } from '../../shared/lang.js';
import { canDecodeAudio, canDecodeVideo, CODEC_NAMES, BufferReader, readTracks, RATE } from './decode.js';
import { newId } from './timeline.js';
import { getFile, putFile } from '../../shared/db.js';

const BY_EXT = { mov: 'video/quicktime', qt: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heic' };
export const ACCEPT = 'video/*,audio/*,image/*,.mov,.mp4,.m4v,.webm,.mkv,.mp3,.m4a,.wav';
export const typeOf = (file) => {
  const ext = BY_EXT[(file.name || '').split('.').pop().toLowerCase()];
  const t = (file.type || '').toLowerCase();
  return (t === 'video/x-m4v' ? 'video/mp4' : t === 'audio/mp3' ? 'audio/mpeg' : t) || ext || '';
};

// ---------------------------------------------------------------- opening

const problem = (msg) => Object.assign(new Error(msg), { friendly: true });
const waitFor = (el, ok, bad = 'error', ms = 20000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), ms);
  el.addEventListener(ok, () => { clearTimeout(timer); resolve(); }, { once: true });
  el.addEventListener(bad, () => { clearTimeout(timer); reject(el.error || new Error('error')); }, { once: true });
});
/**
 * Call it right before load(): fn runs when the video's first picture is really there. Safari
 * never shows a picture of a video that was told to jump earlier (and drawing it takes a second).
 * The timers are for browsers that don't say, or that load pictures only when asked to jump.
 */
export function onFirstPicture(v, fn) {
  let timer = 0, done = false;
  const go = () => { if (!done) { done = true; clearTimeout(timer); fn(); } };
  const within = (ms) => { clearTimeout(timer); if (!done) timer = setTimeout(go, ms); };
  v.addEventListener('loadedmetadata', () => within(1500), { once: true });
  v.addEventListener('loadeddata', () => (v.requestVideoFrameCallback ? within(500) : go()), { once: true });
  v.requestVideoFrameCallback?.(go);
  return () => { done = true; clearTimeout(timer); };
}
/** A video element showing `url`, ready to seek. */
export async function videoElement(url) {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  const ready = waitFor(v, 'loadedmetadata');
  const shown = new Promise((resolve) => onFirstPicture(v, resolve));
  v.load();
  await ready;
  await shown;
  return v;
}

let ctx = null;
export const decodeWhole = async (blob) => {
  ctx ||= new OfflineAudioContext(2, 1, RATE);
  return ctx.decodeAudioData(await blob.arrayBuffer());
};

/** An opened file: { blob, url, kind, tracks, bitmap, dur, w, h, audio(), warn }. */
async function open(blob, kind, name) {
  const f = { blob, url: URL.createObjectURL(blob), kind, tracks: null, bitmap: null, dur: 0, w: 0, h: 0, warn: '', buffer: null };
  f.audio = async () => new BufferReader(await (f.buffer ||= decodeWhole(blob).catch(() => { f.buffer = null; throw problem(txt`„${name}“: diese Tondatei kann der Browser nicht lesen`); })));
  try {
    if (kind === 'image') {
      f.bitmap = await createImageBitmap(blob);
      f.w = f.bitmap.width; f.h = f.bitmap.height;
    } else if (kind === 'audio') {
      const b = await (await f.audio()).b;
      f.dur = b.duration;
    } else {
      f.tracks = await readTracks(blob);
      if (!f.tracks) throw problem(txt`„${name}“ ist kein Video, das hier geöffnet werden kann. Es gehen MOV, MP4, M4V, WebM und MKV.`);
      const t = f.tracks.find((x) => x.kind === 'video');
      if (!t) throw problem(txt`„${name}“ enthält kein Bild`);
      const codec = CODEC_NAMES[t.fourcc] || t.fourcc;
      const canWrite = await canDecodeVideo(t);
      let el = null;
      try { el = await videoElement(f.url); } catch { /* the browser can't play it */ }
      if (!el && !canWrite) {
        throw problem(txt`„${name}“ ist im Format ${codec} aufgenommen, das dieser Browser auf diesem Gerät nicht abspielen kann.${/HEVC/.test(codec) ? txt(' Safari auf iPhone, iPad und Mac kann es, meist auch Chrome. Oder am iPhone unter Einstellungen → Kamera → Formate „Maximale Kompatibilität“ wählen und neu aufnehmen.') : ''}`);
      }
      const side = t.rot % 180 !== 0;
      f.w = side ? t.h : t.showW || t.w;
      f.h = side ? t.showW || t.w : t.h;
      f.dur = t.dur || el?.duration || 0;
      if (!Number.isFinite(f.dur) || f.dur <= 0) throw problem(txt`„${name}“ enthält keine Bilder`);
      if (!canWrite) f.warn = txt`Lässt sich ansehen, aber nicht exportieren: ${globalThis.VideoDecoder ? txt`${codec} kann dieser Browser nicht entschlüsseln` : txt('dieser Browser kann keine Videos schreiben')}.`;
      const sound = f.tracks.filter((x) => x.kind === 'audio');
      if (!f.warn && sound.length && !(await Promise.all(sound.map(canDecodeAudio))).some(Boolean)) f.warn = txt('Der Ton hat ein Format, das dieser Browser nicht lesen kann. Er fehlt im Export.');
      if (el) { el.removeAttribute('src'); el.load(); }
    }
    return f;
  } catch (e) {
    URL.revokeObjectURL(f.url);
    if (e.friendly) throw e;
    throw problem(kind === 'image' ? txt`„${name}“: dieses Bildformat kann der Browser nicht öffnen${/heic/i.test(blob.type + name) ? txt(' (HEIC geht nur in Safari – sonst als JPEG speichern)') : ''}` : e.message);
  }
}

const MAX_SIDE = 2560;
/** Photos: large ones smaller, and only as JPEG or PNG (iPhone photos are HEIC). */
async function preparePhoto(file, type, name) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { return file; }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  if (k === 1 && file.size < 8e6 && ['image/jpeg', 'image/png', 'image/webp'].includes(type)) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const out = type === 'image/png' ? 'image/png' : 'image/jpeg';
  const blob = await new Promise((r) => c.toBlob(r, out, 0.92));
  if (!blob) throw problem(txt`„${name}“ konnte nicht verkleinert werden`);
  return blob;
}

/** All opened files, by the key their movie entries carry. */
const openFiles = new Map();
export const fileOf = (m) => openFiles.get(m.key) || null;

/** A file the user picked → { media (the movie's entry), file }. */
export async function importFile(file) {
  const type = typeOf(file);
  const kind = type.split('/')[0];
  if (!['video', 'audio', 'image'].includes(kind)) throw problem(txt`„${file.name}“ ist kein Video, Foto oder Ton`);
  const blob = kind === 'image' ? await preparePhoto(file, type, file.name) : file;
  // A file without a type (some .mov files on Windows) gets one, or the browser won't play it.
  const typed = blob.type ? blob : blob.slice(0, blob.size, type);
  const f = await open(typed, kind, file.name);
  const key = newId('f');
  openFiles.set(key, f);
  return {
    file: f,
    media: { id: newId('v'), kind, name: file.name.slice(0, 200), key, src: null, type: (kind === 'image' ? typed.type : type).slice(0, 80), size: typed.size, dur: Math.round(f.dur * 1e4) / 1e4, w: Math.round(f.w), h: Math.round(f.h) },
  };
}

/** Bring up a movie entry's file. */
export async function loadMedia(m) {
  const have = openFiles.get(m.key);
  if (have) return have;
  const blob = m.src && await getFile(m.src);
  if (!blob) throw Object.assign(problem(txt`„${m.name}“ ist nicht mehr da`), { missing: true });
  const f = await open(blob, m.kind, m.name);
  openFiles.set(m.key, f);
  return f;
}

/** Put another file in the place of a missing one. */
export async function relink(m, file) {
  const { media } = await importFile(file);
  if (media.kind !== m.kind) throw problem(txt`„${file.name}“ ist ein anderer Dateityp`);
  if (m.kind !== 'image' && media.dur < m.dur - 0.5) throw problem(txt`„${file.name}“ ist kürzer als „${m.name}“ – bitte dieselbe Datei wählen`);
  return media;
}

/** Keep an opened file in the browser's database; returns its address. */
export const upload = (m) => putFile(fileOf(m).blob, m.kind === 'image' ? 'img' : 'media');

// ---------------------------------------------------------------- pictures for the timeline

const STRIP_H = 72;
/** Small pictures of a file, one every few seconds: { step, list: [canvas], ready }. onready() after each. */
export function strip(m, onready) {
  const f = fileOf(m);
  if (!f) return null;
  if (f.strip) { if (!f.strip.ready) f.strip.watch.add(onready); return f.strip; }
  const n = f.kind === 'image' ? 1 : Math.min(60, Math.max(2, Math.ceil(f.dur)));
  const s = (f.strip = { step: f.kind === 'image' ? 1 : f.dur / n, list: [], ready: false, watch: new Set([onready]), w: Math.max(8, Math.round((STRIP_H * f.w) / f.h)), h: STRIP_H });
  const shot = (img) => {
    const c = document.createElement('canvas');
    c.width = s.w; c.height = s.h;
    c.getContext('2d').drawImage(img, 0, 0, s.w, s.h);
    s.list.push(c);
    for (const fn of s.watch) fn();
  };
  (async () => {
    if (f.kind === 'image') shot(f.bitmap);
    else {
      const v = await videoElement(f.url);
      for (let i = 0; i < n; i++) {
        const sought = waitFor(v, 'seeked');
        v.currentTime = Math.min(f.dur - 0.01, (i + 0.5) * s.step);
        await sought;
        shot(v);
      }
      v.removeAttribute('src');
      v.load();
    }
  })().catch(() => {}).finally(() => { s.ready = true; for (const fn of s.watch) fn(); s.watch.clear(); });
  return s;
}

/** How loud a sound file is over time, 50 values per second (0 … 1). */
export async function peaks(m) {
  const f = fileOf(m);
  if (!f || f.kind !== 'audio') return null;
  if (f.peaks) return f.peaks;
  const { ch, b } = await f.audio();
  const step = Math.round(b.sampleRate / 50);
  const out = new Float32Array(Math.ceil(ch[0].length / step));
  for (let i = 0; i < out.length; i++) { let max = 0; for (let k = i * step; k < (i + 1) * step; k += 4) { const v = Math.abs(ch[0][k] || 0); if (v > max) max = v; } out[i] = max; }
  return (f.peaks = out);
}
