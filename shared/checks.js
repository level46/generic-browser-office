/**
 * Is this data an app of the suite could have written? Asked when a backup is read in, which may
 * come from anywhere. What runs in a page is cleaned once more when a document is opened
 * (texts/js/sanitize.js, slides/js/deck.js).
 */
import { txt } from './lang.js';
import { StoreError } from './db.js';

const fail = (msg) => { throw new StoreError(msg, 400); };
const IMG = /^\.\.\/files\/img\/[0-9a-f-]{36}$/;
const FILE = /^\.\.\/files\/(img|media)\/[0-9a-f-]{36}$/;
const MESH = /^\.\.\/files\/mesh\/[0-9a-f-]{36}$/;

// ---------------------------------------------------------------- texts

export function checkDocument(v) {
  if (!v || typeof v !== 'object' || v.v !== 1 || typeof v.html !== 'string') fail(txt('Ungültige Textdaten'));
  const data = { v: 1, html: v.html };
  if (v.page != null) data.page = parsePage(v.page);
  if (v.hf != null) data.hf = parseHf(v.hf);
  if (v.styles != null) data.styles = parseStyles(v.styles);
  if (v.comments != null) data.comments = parseComments(v.comments);
  if (v.track === true) data.track = true;
  return data;
}

const PAGE_SIZES = ['A4', 'A5', 'A3', 'Letter', 'Legal'];

/** Keep only a well-formed page format; the browser normalizes it further. */
function parsePage(p) {
  if (typeof p !== 'object' || !PAGE_SIZES.includes(p.size) || !['portrait', 'landscape'].includes(p.orient)) fail(txt('Ungültiges Seitenformat'));
  const m = p.margin;
  const margin = {};
  for (const k of ['t', 'r', 'b', 'l']) {
    const n = m?.[k];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 10) fail(txt('Ungültige Seitenränder'));
    margin[k] = n;
  }
  return { size: p.size, orient: p.orient, margin };
}

const words = (v, max, what) => {
  if (typeof v !== 'string' || v.length > max) fail(txt`Ungültige Textdaten (${what})`);
  return v;
};
const ALIGNS = ['left', 'center', 'right'];

function parseHf(h) {
  if (typeof h !== 'object' || Array.isArray(h)) fail(txt('Ungültige Kopf- und Fußzeile'));
  const out = { head: words(h.head ?? '', 300, txt('Kopfzeile')), foot: words(h.foot ?? '', 300, txt('Fußzeile')) };
  out.headAlign = ALIGNS.includes(h.headAlign) ? h.headAlign : 'center';
  out.footAlign = ALIGNS.includes(h.footAlign) ? h.footAlign : 'center';
  out.skipFirst = h.skipFirst === true;
  return out;
}

const STYLE_KEYS = ['p', 'title', 'subtitle', 'h1', 'h2', 'h3', 'h4', 'blockquote'];

function parseStyles(s) {
  if (typeof s !== 'object' || Array.isArray(s)) fail(txt('Ungültige Formatvorlagen'));
  const out = {};
  for (const key of STYLE_KEYS) {
    const v = s[key];
    if (v == null) continue;
    if (typeof v !== 'object' || Array.isArray(v)) fail(txt('Ungültige Formatvorlagen'));
    const o = {};
    if (v.font !== undefined) {
      if (typeof v.font !== 'string' || !/^[\w .\-]{1,40}$/.test(v.font)) fail(txt('Ungültige Schriftart'));
      o.font = v.font;
    }
    if (v.pt !== undefined) {
      if (typeof v.pt !== 'number' || !(v.pt >= 6 && v.pt <= 96)) fail(txt('Ungültige Schriftgröße'));
      o.pt = v.pt;
    }
    if (v.color !== undefined) {
      if (typeof v.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(v.color)) fail(txt('Ungültige Farbe'));
      o.color = v.color;
    }
    for (const k of ['b', 'i']) if (typeof v[k] === 'boolean') o[k] = v[k];
    out[key] = o;
  }
  return out;
}

function parseComments(list) {
  if (!Array.isArray(list) || list.length > 500) fail(txt('Ungültige Kommentare'));
  return list.map((c) => {
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !/^c[a-z0-9]{1,20}$/.test(c.id)) fail(txt('Ungültiger Kommentar'));
    const replies = c.replies ?? [];
    if (!Array.isArray(replies) || replies.length > 100) fail(txt('Ungültige Antworten'));
    const o = {
      id: c.id,
      by: words(c.by ?? '', 200, txt('Kommentar')),
      at: words(c.at ?? '', 40, txt('Kommentar')),
      text: words(c.text ?? '', 5000, txt('Kommentar')),
      replies: replies.map((r) => ({ by: words(r?.by ?? '', 200, txt('Antwort')), at: words(r?.at ?? '', 40, txt('Antwort')), text: words(r?.text ?? '', 5000, txt('Antwort')) })),
    };
    if (c.done === true) o.done = true;
    return o;
  });
}

// ---------------------------------------------------------------- tables and presentations

export function checkWorkbook(v) {
  const pairs = (a) => Array.isArray(a) && a.every((p) => Array.isArray(p) && p.length === 2);
  if (!v || typeof v !== 'object' || !Array.isArray(v.sheets) || !v.sheets.length) fail(txt('Ungültige Tabellendaten'));
  for (const s of v.sheets) {
    if (!s || typeof s.name !== 'string' || !pairs(s.cells) || !pairs(s.widths)) fail(txt('Ungültige Tabellendaten'));
    for (const [k, c] of s.cells) if (typeof k !== 'string' || !/^\d+,\d+$/.test(k) || !c || typeof c !== 'object') fail(txt('Ungültige Tabellendaten'));
  }
  return v;
}
export function checkPresentation(v) {
  if (!v || typeof v !== 'object' || v.v !== 1 || !Array.isArray(v.slides) || v.slides.length > 500) fail(txt('Ungültige Foliendaten'));
  return v;
}

// ---------------------------------------------------------------- pictures

const BLENDS = new Set(['source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity']);
export const MAX_SIDE = 8192;

export function checkPainting(v) {
  const bad = () => fail(txt('Ungültige Bilddaten'));
  if (!v || typeof v !== 'object' || v.v !== 1) bad();
  for (const k of ['w', 'h']) if (!Number.isInteger(v[k]) || v[k] < 1 || v[k] > MAX_SIDE) bad();
  if (!Array.isArray(v.layers) || v.layers.length < 1 || v.layers.length > 200) bad();
  if (v.thumb != null && (typeof v.thumb !== 'string' || !IMG.test(v.thumb))) bad();
  for (const l of v.layers) {
    if (!l || typeof l !== 'object' || typeof l.id !== 'string' || l.id.length > 40) bad();
    if (typeof l.name !== 'string' || l.name.length > 100) bad();
    if (l.src != null && (typeof l.src !== 'string' || !IMG.test(l.src))) bad();
    if (typeof l.opacity !== 'number' || !(l.opacity >= 0 && l.opacity <= 1)) bad();
    if (!BLENDS.has(l.blend)) bad();
    if (typeof l.visible !== 'boolean' || typeof l.locked !== 'boolean') bad();
  }
}

// ---------------------------------------------------------------- 3D models

export const TYPES = new Set(['box', 'cyl', 'sphere', 'extrude', 'wall', 'roof', 'boss', 'mesh', 'group', 'room']);
const UNITS = new Set(['mm', 'cm', 'm']);
const MAX_OBJECTS = 5000;
const LIMIT = 1e7; // 10 km in mm: anything bigger is a typo

const finite = (n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= LIMIT;
const vec = (a, n) => Array.isArray(a) && a.length === n && a.every(finite);
const id = (s) => typeof s === 'string' && s.length > 0 && s.length <= 40;
const text = (s, max = 120) => typeof s === 'string' && s.length <= max;
const points = (a, min = 2) => Array.isArray(a) && a.length >= min && a.length <= 20000 && a.every((p) => vec(p, 2));

/** Throws a 400 unless `v` looks like a model the app wrote. Numbers are only checked to be sane. */
export function checkModel(v) {
  const bad = (why = txt('Ungültige Modelldaten')) => fail(why);
  if (!v || typeof v !== 'object' || v.v !== 1) bad();
  if (!UNITS.has(v.unit)) bad();
  if (v.kind !== 'arch' && v.kind !== 'mech') bad();
  if (!finite(v.grid) || v.grid < 0) bad();
  if (v.thumb != null && (typeof v.thumb !== 'string' || !IMG.test(v.thumb))) bad();
  if (!Array.isArray(v.storeys) || v.storeys.length > 50) bad();
  for (const s of v.storeys) if (!s || !id(s.id) || !text(s.name, 60) || !finite(s.z) || !finite(s.h)) bad();
  if (!Array.isArray(v.objects) || v.objects.length > MAX_OBJECTS) bad(txt('Das Modell hat zu viele Teile'));
  const ids = new Set();
  for (const o of v.objects) {
    if (!o || typeof o !== 'object' || !id(o.id) || ids.has(o.id) || !TYPES.has(o.type)) bad();
    ids.add(o.id);
    if (o.name != null && !text(o.name)) bad();
    if (o.parent != null && !id(o.parent)) bad();
    if (o.op != null && o.op !== 'add' && o.op !== 'cut') bad();
    if (o.color != null && !(typeof o.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color))) bad();
    if (!vec(o.pos, 3) || !vec(o.rot, 4)) bad();
    if (o.scl != null && !vec(o.scl, 3)) bad();
    if (o.type === 'mesh' && !(typeof o.src === 'string' && MESH.test(o.src))) bad();
    if ((o.type === 'extrude' || o.type === 'room') && !points(o.pts, 3)) bad();
    if (o.type === 'extrude' && o.holes != null && !(Array.isArray(o.holes) && o.holes.length <= 500 && o.holes.every((h) => points(h, 3)))) bad();
    if (o.type === 'wall') {
      if (!points(o.path, 2) || !finite(o.t) || !finite(o.h)) bad();
      if (o.openings != null && !(Array.isArray(o.openings) && o.openings.length <= 500 && o.openings.every((w) => w && id(w.id) && finite(w.at) && finite(w.w) && finite(w.h) && finite(w.sill)))) bad();
    }
  }
  for (const o of v.objects) if (o.parent != null && !ids.has(o.parent)) bad();
  if (!Array.isArray(v.dims) || v.dims.length > 2000) bad();
  for (const d of v.dims) if (!d || !id(d.id) || !vec(d.a, 3) || !vec(d.b, 3) || !vec(d.off, 3)) bad();
}

// ---------------------------------------------------------------- films

const COLOR = /^#[0-9a-f]{6}$/i;
const MEDIA_KINDS = new Set(['video', 'image', 'audio']);
export const TRANSITIONS = new Set(['none', 'fade', 'morph', 'black', 'slide', 'wipe']);
const MAX_TIME = 24 * 3600;

const time = (n) => typeof n === 'number' && n >= 0 && n <= MAX_TIME;
const level = (n) => typeof n === 'number' && n >= 0 && n <= 4;
const str = (s, max) => typeof s === 'string' && s.length <= max;
const list = (a, max) => Array.isArray(a) && a.length <= max && a.every((x) => x && typeof x === 'object' && id(x.id));

/** Throws a 400 unless `v` looks like a movie the app wrote. */
export function checkMovie(v) {
  const bad = (ok) => { if (!ok) fail(txt('Ungültige Filmdaten')); };
  bad(v && typeof v === 'object' && v.v === 1);
  for (const k of ['w', 'h']) bad(Number.isInteger(v[k]) && v[k] >= 16 && v[k] <= 4096);
  bad(v.fps === 0 || (typeof v.fps === 'number' && v.fps >= 1 && v.fps <= 120)); // 0: like the videos
  bad(COLOR.test(v.bg));
  bad(v.thumb == null || (typeof v.thumb === 'string' && IMG.test(v.thumb)));
  bad(list(v.media, 500) && list(v.clips, 1000) && list(v.titles, 500) && list(v.music, 200));
  const media = new Map();
  for (const m of v.media) {
    bad(MEDIA_KINDS.has(m.kind) && str(m.name, 200) && str(m.key, 80) && str(m.type, 80) && !media.has(m.id));
    bad(m.src === null || (typeof m.src === 'string' && FILE.test(m.src)));
    bad(time(m.dur) && typeof m.size === 'number' && m.size >= 0);
    bad([m.w, m.h].every((n) => Number.isInteger(n) && n >= 0 && n <= 20000));
    media.set(m.id, m.kind);
  }
  for (const c of v.clips) {
    bad(media.has(c.media) && media.get(c.media) !== 'audio');
    bad(time(c.in) && time(c.out) && c.out > c.in && level(c.vol));
    bad((c.fit === 'contain' || c.fit === 'cover') && [0, 90, 180, 270].includes(c.rot));
    bad([c.fadeIn, c.fadeOut].every((n) => n === undefined || time(n))); // older movies have none
    bad(c.trans && TRANSITIONS.has(c.trans.type) && time(c.trans.dur));
  }
  for (const t of v.titles) {
    bad(str(t.text, 1000) && time(t.start) && time(t.dur) && ['top', 'center', 'bottom'].includes(t.pos));
    bad(typeof t.size === 'number' && t.size > 0 && t.size <= 100 && COLOR.test(t.color));
    bad(['none', 'box', 'black'].includes(t.bg) && str(t.font, 200) && typeof t.fade === 'boolean');
  }
  for (const m of v.music) {
    bad(media.has(m.media) && media.get(m.media) !== 'image');
    bad(time(m.start) && time(m.in) && time(m.out) && m.out > m.in && level(m.vol) && time(m.fadeIn) && time(m.fadeOut));
  }
}

/** Check data of one kind; returns what may be kept. */
export function check(kind, data) {
  if (kind === 'documents') return checkDocument(data);
  if (kind === 'workbooks') return checkWorkbook(data);
  if (kind === 'presentations') return checkPresentation(data);
  const one = { paintings: checkPainting, models: checkModel, movies: checkMovie }[kind];
  if (!one) fail(txt('Unbekannte Art von Datei'));
  one(data);
  return data;
}
