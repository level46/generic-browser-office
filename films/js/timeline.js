/**
 * The movie as data, without DOM (tested in test/films/): which clip is shown when, how loud it is,
 * and the edits (split, trim, move …). Times are in seconds. Clips follow each other without gaps;
 * a transition lets a clip overlap the one before it by its length. Every edit changes the given
 * project in place; the editor keeps the undo steps.
 */
import { txt, DEC } from '../../shared/lang.js';

export const MIN_CLIP = 0.1;
export const MAX_IMAGE = 3600;
export const TRANSITIONS = [['none', txt('Harter Schnitt')], ['fade', txt('Überblenden')], ['morph', txt('Verwandeln')], ['black', txt('Über Schwarz')], ['slide', txt('Schieben')], ['wipe', txt('Wischen')]];
/** A sound's own short fade at a hard cut, so nothing clicks. */
const DECLICK = 0.008;

let seq = 0;
export const newId = (p = 'x') => `${p}${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const round = (t) => Math.round(t * 1e4) / 1e4;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export const emptyMovie = (w = 1920, h = 1080) => ({ v: 1, w, h, fps: 0, bg: '#000000', media: [], clips: [], titles: [], music: [], thumb: null });
export const mediaOf = (p, item) => p.media.find((m) => m.id === item.media) || null;
export const lengthOf = (c) => c.out - c.in;

export function newClip(media) {
  return {
    id: newId('c'), media: media.id, in: 0, out: media.kind === 'image' ? 4 : round(Math.max(MIN_CLIP, media.dur)),
    vol: 1, fit: 'contain', rot: 0, fadeIn: 0, fadeOut: 0, trans: { type: 'none', dur: 1 },
  };
}
export const newTitle = (start, dur = 3, text = txt('Titel')) => ({
  id: newId('t'), text, start: round(start), dur, pos: 'bottom', size: 8, color: '#ffffff', bg: 'none', font: 'Arial, Helvetica, sans-serif', fade: true,
});
export const newMusic = (media, start) => ({ id: newId('m'), media: media.id, start: round(start), in: 0, out: round(Math.max(MIN_CLIP, media.dur)), vol: 0.6, fadeIn: 0, fadeOut: 2 });

/** The clips with their place: [{ clip, i, start, end, tin, tout }], tin/tout the overlap at each end. */
export function layout(p) {
  const out = [];
  let t = 0;
  p.clips.forEach((clip, i) => {
    const len = lengthOf(clip);
    let tin = 0;
    if (i && clip.trans.type !== 'none') {
      // At most half of either clip, so a clip never has two transitions at once.
      tin = Math.min(clip.trans.dur, len / 2, lengthOf(p.clips[i - 1]) / 2);
      out[i - 1].tout = tin;
    }
    const start = t - tin;
    out.push({ clip, i, start, end: start + len, tin, tout: 0 });
    t = start + len;
  });
  return out;
}

export function duration(p) {
  const l = layout(p);
  return l.length ? l.at(-1).end : 0;
}

/** What is on screen at t: one entry, or two during a transition (mix 0 → 1 from the first to the second). */
export function at(lay, t) {
  if (!lay.length) return null;
  const last = lay.at(-1);
  if (t >= last.end) return { a: last, b: null, mix: 0 };
  // The last clip that has begun.
  let lo = 0, hi = lay.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lay[mid].start <= t + 1e-9) lo = mid; else hi = mid - 1;
  }
  const cur = lay[lo];
  if (cur.tin && t < cur.start + cur.tin) return { a: lay[lo - 1], b: cur, mix: (t - cur.start) / cur.tin, type: cur.clip.trans.type };
  return { a: cur, b: null, mix: 0 };
}

/**
 * How far a placed clip is faded in at t: 0 (black and silent) to 1. Where a transition joins it to
 * its neighbour there is no fade, and both fades share what the transitions leave.
 */
export function clipFade(e, t) {
  let fi = e.tin ? 0 : e.clip.fadeIn || 0, fo = e.tout ? 0 : e.clip.fadeOut || 0;
  if (!fi && !fo) return 1;
  const k = Math.min(1, (e.end - e.start - e.tin - e.tout) / (fi + fo));
  fi *= k; fo *= k;
  return clamp(Math.min(fi ? (t - e.start) / fi : 1, fo ? (e.end - t) / fo : 1), 0, 1);
}

/** The loudness of a placed clip at t, with its fades and the cross-fade of its transitions. */
export function clipGain(e, t) {
  if (t < e.start || t > e.end) return 0;
  let g = 1;
  const into = t - e.start, left = e.end - t;
  if (e.tin && into < e.tin) g *= Math.sin((into / e.tin) * Math.PI / 2);
  else if (!e.tin && into < DECLICK && e.i) g *= into / DECLICK;
  if (e.tout && left < e.tout) g *= Math.sin((left / e.tout) * Math.PI / 2);
  else if (!e.tout && left < DECLICK) g *= left / DECLICK;
  return g * clipFade(e, t) * e.clip.vol;
}
/** The loudness of a music item at t; it ends with the movie, fading out before that too. */
export function musicGain(m, t, total) {
  const end = Math.min(m.start + lengthOf(m), total);
  if (t < m.start || t > end) return 0;
  let g = m.vol;
  if (m.fadeIn && t - m.start < m.fadeIn) g *= (t - m.start) / m.fadeIn;
  const fo = Math.max(m.fadeOut, DECLICK);
  if (end - t < fo) g *= (end - t) / fo;
  return g;
}

export const titlesAt = (p, t) => p.titles.filter((x) => t >= x.start && t < x.start + x.dur);
export function titleAlpha(x, t) {
  if (!x.fade) return 1;
  const f = Math.min(0.4, x.dur / 3);
  return clamp(Math.min(t - x.start, x.start + x.dur - t) / f, 0, 1);
}

// ---------------------------------------------------------------- edits

/** Cut the clip under t in two; returns the second half, or null when t is too close to an edge. */
export function splitAt(p, t, id = null) {
  const lay = layout(p);
  const inside = lay.filter((e) => t > e.start + MIN_CLIP / 2 && t < e.end - MIN_CLIP / 2);
  const e = inside.find((x) => x.clip.id === id) || inside.at(-1);
  if (!e) return null;
  const cut = round(e.clip.in + (t - e.start));
  if (cut - e.clip.in < MIN_CLIP || e.clip.out - cut < MIN_CLIP) return null;
  const second = { ...structuredClone(e.clip), id: newId('c'), in: cut, fadeIn: 0, trans: { type: 'none', dur: 1 } };
  e.clip.out = cut;
  e.clip.fadeOut = 0;
  p.clips.splice(e.i + 1, 0, second);
  return second;
}

/** Cut a music item in two at t. */
export function splitMusic(p, id, t) {
  const i = p.music.findIndex((m) => m.id === id);
  const m = p.music[i];
  if (!m) return null;
  const cut = round(m.in + (t - m.start));
  if (cut - m.in < MIN_CLIP || m.out - cut < MIN_CLIP) return null;
  const second = { ...m, id: newId('m'), start: round(t), in: cut, fadeIn: 0 };
  m.out = cut;
  m.fadeOut = 0;
  p.music.splice(i + 1, 0, second);
  return second;
}

/** Move an item's start (side 'in') or end ('out') to a source time, inside what the file has. */
export function trim(p, item, side, value) {
  const m = mediaOf(p, item);
  const max = m?.kind === 'image' ? MAX_IMAGE : m?.dur ?? Infinity;
  if (side === 'in') item.in = round(clamp(value, 0, item.out - MIN_CLIP));
  else item.out = round(clamp(value, item.in + MIN_CLIP, Math.max(max, item.in + MIN_CLIP)));
  return item;
}

export function moveClip(p, id, to) {
  const from = p.clips.findIndex((c) => c.id === id);
  if (from < 0) return false;
  const target = clamp(to, 0, p.clips.length - 1);
  if (target === from) return false;
  const [c] = p.clips.splice(from, 1);
  p.clips.splice(target, 0, c);
  return true;
}

/** Take a clip, title or music item out; true when there was one. */
export function removeItem(p, id) {
  for (const list of [p.clips, p.titles, p.music]) {
    const i = list.findIndex((x) => x.id === id);
    if (i >= 0) { list.splice(i, 1); return true; }
  }
  return false;
}

export function duplicateItem(p, id) {
  for (const [list, prefix] of [[p.clips, 'c'], [p.titles, 't'], [p.music, 'm']]) {
    const i = list.findIndex((x) => x.id === id);
    if (i < 0) continue;
    const copy = { ...structuredClone(list[i]), id: newId(prefix) };
    if (prefix !== 'c') copy.start = round(copy.start + (copy.dur ?? lengthOf(copy)));
    list.splice(i + 1, 0, copy);
    return copy;
  }
  return null;
}

/** Forget files that no clip or music uses any more (called when saving). */
export function usedMedia(p) {
  const used = new Set([...p.clips, ...p.music].map((x) => x.media));
  return p.media.filter((m) => used.has(m.id));
}

/** The frame size of an export: the movie's shape with `side` pixels on the short side, even numbers. */
export function outputSize(p, side) {
  const k = side / Math.min(p.w, p.h);
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  return { w: even(p.w * k), h: even(p.h * k) };
}

/** Frame rate for 'like the videos' (fps 0): the fastest one used, between 24 and 60. */
export function autoFps(rates) {
  const top = Math.max(0, ...rates.filter((r) => r > 0 && Number.isFinite(r)));
  if (!top) return 30;
  const known = [24, 25, 30, 50, 60];
  return known.find((k) => top <= k * 1.04) || 60;
}

/** A name as a file name: without what systems don't allow, and without an ending typed along. */
export function fileName(name) {
  const s = String(name || '').replace(/[\x00-\x1f]+/g, ' ').trim().replace(/\.(mp4|m4v|mov|webm|mkv|gif|m4a|wav)$/i, '').replace(/[\\/:*?"<>|]+/g, '-').replace(/^[.\s]+|[.\s]+$/g, '');
  return s.slice(0, 120).trim() || 'Film';
}

/** 83.4 → "1:23,4" (or "1:23" without tenths). */
export function fmtTime(t, tenths = true) {
  const v = Math.max(0, tenths ? Math.floor(t * 10 + 1e-6) / 10 : Math.floor(t + 1e-6));
  const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), s = Math.floor(v % 60);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${h ? `${h}:${p2(m)}` : m}:${p2(s)}${tenths ? `${DEC}${Math.round((v * 10) % 10) % 10}` : ''}`;
}
