/**
 * The slide deck: designs (themes), slide templates, deck templates and helpers.
 *
 * A deck is { v: 1, ratio: '16:9' | '4:3', theme, slides: [slide], master?, auto?, music? }.
 *   master: { font?, titleFont?, footer?, num?, date?, skipFirst?, logo?: { src, corner, size } }
 *           – applies to every slide: fonts, a footer line, slide numbers, the date and a logo
 *   auto:   { sec, loop } – the show advances on its own (slides may set their own seconds)
 *   music:  { src, name } – a sound played during the show
 * A slide is { id, bg?, notes, els: [element], hidden?, trans?: { type, dur }, auto?, comments? }.
 *   comments: [{ id, by, at, text, done?, replies: [{ by, at, text }] }]
 * Elements are drawn in order (last on top), positioned in slide units: the slide is W × 900
 * (W = 1600 for 16:9, 1200 for 4:3).
 *   { id, type: 'text' | 'shape' | 'image' | 'table' | 'chart' | 'media', x, y, w, h, rot?, group?,
 *     anim?: { type: 'appear' | 'fade' | 'fly' | 'zoom', dir?, step },   – shown on click number `step`
 *     role?: 'title' | 'subtitle' | 'body'   – takes the design's font, size and colour
 *     html?, size?, font?, color?, align?, valign?   – text (shapes may hold text too)
 *     geom?: see GEOMS, fill?, stroke?, strokeW?, flipH?, flipV?, radius?, shadow?, opacity?
 *     src?, crop?: { l, t, r, b } (fractions), radius? (px or 'circle'), border?: { color, w }   – pictures
 *     rows?: [[{ html }]], cols?: [fractions], header?, tstyle?: 'accent' | 'stripes' | 'plain'   – tables
 *     chart?: { kind: 'column' | 'bar' | 'line' | 'pie' | 'doughnut', labels, series: [{ name, values }], legend? }
 *     media?: 'video' | 'audio', loop?, autoplay? }
 */
import { txt, txh } from '../../shared/lang.js';


export const H = 900;
export const widthOf = (deck) => (deck.ratio === '4:3' ? 1200 : 1600);
/** Slide units to points: the slide is 7.5 in (540 pt) high, like PowerPoint's. */
export const PX_PT = 540 / H;

export const THEMES = {
  klar: { name: txt('Klar'), bg: '#ffffff', text: '#1d1d1d', title: '#000000', accent: '#d71921', font: 'Helvetica, Arial, sans-serif', titleFont: 'Helvetica, Arial, sans-serif', pptFont: 'Arial' },
  nacht: { name: txt('Nacht'), bg: '#0b0b0b', text: '#eeeeee', title: '#ffffff', accent: '#e0262e', font: 'Helvetica, Arial, sans-serif', titleFont: 'Helvetica, Arial, sans-serif', pptFont: 'Arial', dark: true },
  punkte: { name: txt('Punkte'), bg: '#f0f0f0', text: '#1d1d1d', title: '#000000', accent: '#d71921', font: 'Helvetica, Arial, sans-serif', titleFont: "'Courier New', monospace", pptFont: 'Arial', pptTitleFont: 'Courier New', dots: true, upper: true },
  meer: { name: txt('Meer'), bg: '#0f3557', text: '#e6f1f8', title: '#ffffff', accent: '#4fc3f7', font: 'Verdana, sans-serif', titleFont: 'Verdana, sans-serif', pptFont: 'Verdana', dark: true },
  sand: { name: 'Sand', bg: '#f5efe6', text: '#3b2f2f', title: '#2b1f1f', accent: '#c0763a', font: 'Georgia, serif', titleFont: 'Georgia, serif', pptFont: 'Georgia' },
  wald: { name: txt('Wald'), bg: '#1f3a2e', text: '#eaf2e3', title: '#ffffff', accent: '#9ccc65', font: '"Trebuchet MS", sans-serif', titleFont: '"Trebuchet MS", sans-serif', pptFont: 'Trebuchet MS', dark: true },
};
export const themeOf = (deck) => THEMES[deck.theme] ?? THEMES.klar;

/** Default size (slide units) and look per text role. */
export const ROLES = {
  title: { size: 76, bold: true },
  subtitle: { size: 42 },
  body: { size: 38 },
};

export const uid = () => Math.random().toString(36).slice(2, 10);

/**
 * Shapes: label, PowerPoint preset, and the outline as an SVG path in a 100 × 100 box
 * (null: drawn with CSS – rectangles, ellipses – or as a line).
 */
export const GEOMS = {
  rect: { label: txt('Rechteck'), prst: 'rect', path: null },
  roundRect: { label: txt('Abgerundetes Rechteck'), prst: 'roundRect', path: null },
  ellipse: { label: 'Ellipse', prst: 'ellipse', path: null },
  triangle: { label: txt('Dreieck'), prst: 'triangle', path: 'M50 0 100 100H0Z' },
  diamond: { label: txt('Raute'), prst: 'diamond', path: 'M50 0 100 50 50 100 0 50Z' },
  pentagon: { label: txt('Fünfeck'), prst: 'pentagon', path: 'M50 0 100 38 81 100H19L0 38Z' },
  hexagon: { label: txt('Sechseck'), prst: 'hexagon', path: 'M25 0H75L100 50 75 100H25L0 50Z' },
  star5: { label: txt('Stern'), prst: 'star5', path: 'M50 0 61.8 36.2H100L69.1 58.6 80.9 95.1 50 72.7 19.1 95.1 30.9 58.6 0 36.2H38.2Z' },
  heart: { label: txt('Herz'), prst: 'heart', path: 'M50 100C20 76 0 56 0 30 0 13 13 0 28 0 38 0 46 6 50 15 54 6 62 0 72 0 87 0 100 13 100 30 100 56 80 76 50 100Z' },
  bubble: { label: txt('Sprechblase'), prst: 'wedgeRoundRectCallout', path: 'M12 0H88Q100 0 100 12V62Q100 74 88 74H40L18 100 24 74H12Q0 74 0 62V12Q0 0 12 0Z' },
  rightArrow: { label: txt('Blockpfeil'), prst: 'rightArrow', path: 'M0 25H60V0L100 50 60 100V75H0Z' },
  chevron: { label: txt('Winkelpfeil'), prst: 'chevron', path: 'M0 0H70L100 50 70 100H0L30 50Z' },
  plus: { label: 'Plus', prst: 'plus', path: 'M35 0H65V35H100V65H65V100H35V65H0V35H35Z' },
  check: { label: txt('Haken'), prst: null, path: 'M0 55 14 41 36 63 86 0 100 14 36 92Z' },
  line: { label: txt('Linie'), prst: 'line', path: null },
  arrow: { label: txt('Pfeil'), prst: 'line', path: null },
};
export const isLine = (el) => el.type === 'shape' && (el.geom === 'line' || el.geom === 'arrow');

export const TRANSITIONS = { none: txt('Keiner'), fade: txt('Überblenden'), push: txt('Schieben'), wipe: txt('Wischen'), zoom: txt('Zoomen'), cover: txt('Überdecken') };
export const ANIMS = { appear: txt('Erscheinen'), fade: txt('Einblenden§fade'), fly: txt('Hereinfliegen'), zoom: txt('Zoomen') };
export const DIRS = { up: txt('von unten'), down: txt('von oben'), left: txt('von rechts'), right: txt('von links') };

/** Series colours for charts: the design's accent first, then a palette that stays apart for colour-blind eyes. */
export const CHART_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const chartColors = (theme) => [theme.accent, ...CHART_COLORS.filter((c) => c.toLowerCase() !== theme.accent.toLowerCase())];

/** Slide templates: [name, (W) => elements]. */
export const LAYOUTS = [
  [txt('Titelfolie'), (W) => [
    text('title', 120, 300, W - 240, 170, txh('<p>Titel</p>'), { align: 'center', valign: 'bottom' }),
    text('subtitle', 120, 490, W - 240, 100, txh('<p>Untertitel</p>'), { align: 'center' }),
  ]],
  [txt('Titel und Inhalt'), (W) => [
    text('title', 100, 60, W - 200, 140, txh('<p>Titel</p>'), { valign: 'bottom' }),
    text('body', 100, 230, W - 200, 600, txh('<ul><li>Erster Punkt</li><li>Zweiter Punkt</li></ul>')),
  ]],
  [txt('Zwei Spalten'), (W) => [
    text('title', 100, 60, W - 200, 140, txh('<p>Titel</p>'), { valign: 'bottom' }),
    text('body', 100, 230, (W - 260) / 2, 600, txh('<ul><li>Links</li></ul>')),
    text('body', 160 + (W - 260) / 2, 230, (W - 260) / 2, 600, txh('<ul><li>Rechts</li></ul>')),
  ]],
  [txt('Nur Titel'), (W) => [text('title', 100, 60, W - 200, 140, txh('<p>Titel</p>'), { valign: 'bottom' })]],
  [txt('Abschnitt'), (W) => [
    text('title', 120, 340, W - 240, 160, txh('<p>Abschnitt</p>'), { valign: 'middle' }),
    { id: uid(), type: 'shape', geom: 'rect', x: 120, y: 520, w: 160, h: 10, fill: 'accent', stroke: 'none' },
  ]],
  [txt('Bild mit Titel'), (W) => [
    text('title', 100, 60, W - 200, 140, txh('<p>Titel</p>'), { valign: 'bottom' }),
    { id: uid(), type: 'shape', geom: 'roundRect', x: 100, y: 230, w: W - 200, h: 600, fill: '#00000014', stroke: 'none', html: txh('<p>Bild hierher ziehen</p>'), color: 'text', align: 'center' },
  ]],
  [txt('Leer'), () => []],
];

export function text(role, x, y, w, h, html, extra = {}) {
  return { id: uid(), type: 'text', role, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), html, ...extra };
}

export function newSlide(deck, layout = 1) {
  return { id: uid(), notes: '', els: LAYOUTS[layout][1](widthOf(deck)) };
}

export function newDeck(theme = 'klar') {
  const deck = { v: 1, ratio: '16:9', theme, slides: [] };
  deck.slides.push(newSlide(deck, 0));
  return deck;
}

export function newTable(x, y, w, rows, cols) {
  return {
    id: uid(), type: 'table', x, y, w, h: rows * 70,
    rows: Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ html: '' }))),
    cols: Array.from({ length: cols }, () => 1 / cols),
    header: true, tstyle: 'accent', size: 30,
  };
}

export function newChart(x, y, w, h, kind = 'column') {
  return {
    id: uid(), type: 'chart', x, y, w, h,
    chart: { kind, labels: [txt('Frühling'), txt('Sommer'), txt('Herbst'), 'Winter'], series: [{ name: txt('Reihe 1'), values: [4, 7, 5, 2] }, { name: txt('Reihe 2'), values: [3, 5, 6, 4] }], legend: true },
  };
}

/** A design colour name ('accent', 'text', …) or a hex colour (#rrggbb or #rrggbbaa). */
export function colorOf(value, theme) {
  if (!value || value === 'none') return null;
  return theme[value] ?? value;
}

// ---------------------------------------------------------------- loading stored decks

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const OWN_FILE = /^\.\.\/files\/(img|media)\/[0-9a-f-]{36}$/;
const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const COLOR = (v) => (typeof v === 'string' && (HEX.test(v) || ['accent', 'text', 'title', 'bg', 'none'].includes(v)) ? v : undefined);

function normalizeComments(list) {
  if (!Array.isArray(list)) return undefined;
  const out = list.slice(0, 200).filter((c) => c && typeof c.id === 'string').map((c) => ({
    id: c.id.slice(0, 24), by: str(c.by, 200), at: str(c.at, 40), text: str(c.text, 5000), ...(c.done === true ? { done: true } : {}),
    replies: (Array.isArray(c.replies) ? c.replies : []).slice(0, 100).filter((r) => r && typeof r.text === 'string').map((r) => ({ by: str(r.by, 200), at: str(r.at, 40), text: str(r.text, 5000) })),
  }));
  return out.length ? out : undefined;
}

function normalizeEl(e) {
  const el = { ...e, id: typeof e.id === 'string' ? e.id : uid() };
  for (const k of ['x', 'y', 'w', 'h']) el[k] = num(e[k], -20000, 20000, 0);
  if (e.anim && typeof e.anim === 'object' && ANIMS[e.anim.type]) el.anim = { type: e.anim.type, step: Math.round(num(e.anim.step, 1, 99, 1)), ...(DIRS[e.anim.dir] ? { dir: e.anim.dir } : {}) };
  else delete el.anim;
  if (typeof e.group !== 'string') delete el.group;
  if (el.type === 'shape' && !GEOMS[el.geom]) el.geom = 'rect';
  for (const k of ['fill', 'stroke', 'color']) if (k in el && COLOR(el[k]) === undefined) delete el[k];
  if (el.type === 'image' || el.type === 'media') {
    if (!(OWN_FILE.test(el.src || '') || /^(blob:|data:image\/)/.test(el.src || ''))) el.src = '';
    if (el.crop) el.crop = { l: num(el.crop.l, 0, 0.9, 0), t: num(el.crop.t, 0, 0.9, 0), r: num(el.crop.r, 0, 0.9, 0), b: num(el.crop.b, 0, 0.9, 0) };
    if (el.border) el.border = { color: COLOR(el.border.color) ?? '#ffffff', w: num(el.border.w, 0, 60, 0) };
  }
  if (el.type === 'table') {
    const rows = Array.isArray(e.rows) ? e.rows.slice(0, 40) : [];
    const ncols = Math.max(1, Math.min(20, Math.max(1, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)))));
    el.rows = (rows.length ? rows : [[{ html: '' }]]).map((r) => Array.from({ length: ncols }, (_, i) => ({ html: str(r?.[i]?.html, 20000) })));
    const cols = Array.isArray(e.cols) && e.cols.length === ncols ? e.cols.map((c) => num(c, 0.001, 1000, 1 / ncols)) : Array.from({ length: ncols }, () => 1 / ncols);
    const sum = cols.reduce((a, b) => a + b, 0);
    el.cols = cols.map((c) => c / sum);
    el.header = e.header !== false;
    el.tstyle = ['accent', 'stripes', 'plain'].includes(e.tstyle) ? e.tstyle : 'accent';
  }
  if (el.type === 'chart') {
    const c = e.chart && typeof e.chart === 'object' ? e.chart : {};
    const labels = (Array.isArray(c.labels) ? c.labels : []).slice(0, 60).map((l) => str(String(l ?? ''), 80));
    el.chart = {
      kind: ['column', 'bar', 'line', 'pie', 'doughnut'].includes(c.kind) ? c.kind : 'column',
      labels,
      series: (Array.isArray(c.series) ? c.series : []).slice(0, 8).map((s) => ({
        name: str(String(s?.name ?? ''), 80),
        values: labels.map((_, i) => (typeof s?.values?.[i] === 'number' && Number.isFinite(s.values[i]) ? s.values[i] : 0)),
      })),
      legend: c.legend !== false,
    };
    if (!el.chart.series.length) el.chart.series.push({ name: txt('Reihe 1'), values: labels.map(() => 0) });
  }
  if (el.type === 'media') el.media = el.media === 'audio' ? 'audio' : 'video';
  return el;
}

/** Everything a stored deck needs to be safe to work with. */
export function normalizeDeck(data) {
  const deck = { v: 1, ratio: data?.ratio === '4:3' ? '4:3' : '16:9', theme: THEMES[data?.theme] ? data.theme : 'klar', slides: [] };
  for (const s of Array.isArray(data?.slides) ? data.slides : []) {
    const slide = {
      id: typeof s.id === 'string' ? s.id : uid(),
      bg: typeof s.bg === 'string' && /^#[0-9a-f]{6}$/i.test(s.bg) ? s.bg : undefined,
      notes: typeof s.notes === 'string' ? s.notes.slice(0, 20000) : '',
      els: (Array.isArray(s.els) ? s.els : []).filter((e) => e && ['text', 'shape', 'image', 'table', 'chart', 'media'].includes(e.type)).map(normalizeEl),
    };
    if (s.hidden === true) slide.hidden = true;
    if (s.trans && TRANSITIONS[s.trans.type] && s.trans.type !== 'none') slide.trans = { type: s.trans.type, dur: Math.round(num(s.trans.dur, 150, 3000, 600)) };
    if (typeof s.auto === 'number' && s.auto > 0) slide.auto = num(s.auto, 1, 600, 5);
    const comments = normalizeComments(s.comments);
    if (comments) slide.comments = comments;
    deck.slides.push(slide);
  }
  if (!deck.slides.length) deck.slides.push(newSlide(deck, 0));
  const m = data?.master;
  if (m && typeof m === 'object') {
    const master = {};
    for (const k of ['font', 'titleFont']) if (typeof m[k] === 'string' && /^[\w .\-]{1,40}$/.test(m[k])) master[k] = m[k];
    if (typeof m.footer === 'string' && m.footer.trim()) master.footer = m.footer.slice(0, 200);
    for (const k of ['num', 'date', 'skipFirst']) if (m[k] === true) master[k] = true;
    if (m.logo && OWN_FILE.test(m.logo.src || '')) master.logo = { src: m.logo.src, corner: ['tl', 'tr', 'bl', 'br'].includes(m.logo.corner) ? m.logo.corner : 'tr', size: num(m.logo.size, 40, 400, 120) };
    if (Object.keys(master).length) deck.master = master;
  }
  if (data?.auto && typeof data.auto === 'object' && data.auto.sec > 0) deck.auto = { sec: num(data.auto.sec, 1, 600, 5), loop: data.auto.loop === true };
  if (data?.music && OWN_FILE.test(data.music.src || '')) deck.music = { src: data.music.src, name: str(data.music.name, 120) };
  return deck;
}

export const clone = (v) => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------- animations

/**
 * The click steps of a slide: [[element ids shown on click 1], [… on click 2], …], in order of
 * their step numbers (gaps closed).
 */
export function animSteps(slide) {
  const by = new Map();
  for (const el of slide.els) if (el.anim) by.set(el.anim.step, [...(by.get(el.anim.step) ?? []), el.id]);
  return [...by.keys()].sort((a, b) => a - b).map((k) => by.get(k));
}

/** The next free click step on a slide. */
export const nextStep = (slide) => Math.max(0, ...slide.els.map((e) => e.anim?.step ?? 0)) + 1;

/** Slides of the show (hidden ones left out), with their index in the deck. */
export const shownSlides = (deck) => deck.slides.map((s, i) => [s, i]).filter(([s]) => !s.hidden);

// ---------------------------------------------------------------- live editing: three-way merge

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Merge two lists of things with ids: changes on one side win over the base, mine win when both changed. */
function mergeList(base, mine, theirs, mergeItem) {
  const byId = (l) => new Map((l ?? []).map((x) => [x.id, x]));
  const B = byId(base);
  const M = byId(mine);
  const T = byId(theirs);
  // Their order, with what only I added inserted after its neighbour from my list.
  const order = [];
  const seen = new Set();
  for (const x of theirs ?? []) {
    const inBase = B.has(x.id);
    const inMine = M.has(x.id);
    if (inBase && !inMine && same(B.get(x.id), x)) continue; // I deleted it, they didn't change it
    order.push(x.id);
    seen.add(x.id);
  }
  (mine ?? []).forEach((x, i) => {
    if (seen.has(x.id)) return;
    const inBase = B.has(x.id);
    if (inBase && !T.has(x.id) && same(B.get(x.id), x)) return; // they deleted it, I didn't change it
    const prev = (mine ?? [])[i - 1]?.id;
    const at = prev ? order.indexOf(prev) : -1;
    order.splice(at + 1, 0, x.id);
    seen.add(x.id);
  });
  return order.map((id) => {
    const b = B.get(id);
    const m = M.get(id);
    const t = T.get(id);
    if (!m) return t;
    if (!t) return m;
    if (same(m, t)) return m;
    if (b && same(b, m)) return t;
    if (b && same(b, t)) return m;
    return mergeItem ? mergeItem(b, m, t) : m;
  });
}

/**
 * Combine my changes and someone else's since `base` (what both started from): per slide and
 * per element, so two people working on different slides or elements both keep their changes.
 * Where both changed the same thing, mine win.
 */
export function mergeDecks(base, mine, theirs) {
  const pick = (k) => (same(base?.[k], mine[k]) ? theirs[k] : mine[k]);
  const out = { ...theirs, v: 1, ratio: pick('ratio'), theme: pick('theme'), master: pick('master'), auto: pick('auto'), music: pick('music') };
  for (const k of ['master', 'auto', 'music']) if (out[k] === undefined) delete out[k];
  out.slides = mergeList(base?.slides, mine.slides, theirs.slides, (b, m, t) => {
    const s = {};
    for (const k of new Set([...Object.keys(m), ...Object.keys(t)])) {
      if (k === 'els' || k === 'comments') continue;
      s[k] = same(b?.[k], m[k]) ? t[k] : m[k];
      if (s[k] === undefined) delete s[k];
    }
    s.els = mergeList(b?.els, m.els, t.els);
    const comments = mergeList(b?.comments, m.comments, t.comments);
    if (comments.length) s.comments = comments;
    return s;
  });
  return out;
}

// ---------------------------------------------------------------- whole-deck templates

const P = (s) => `<p>${s}</p>`;
const UL = (...items) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;

/** Templates for a new presentation: [name, hint, theme, slides as (W) => [[layout index, title, body?]]]. */
export const DECK_TEMPLATES = [
  [txt('Leer'), txt('Eine Titelfolie'), 'klar', () => [[0, txt('Titel'), txt('Untertitel')]]],
  [txt('Familienabend'), txt('Programm, Spiele, Abstimmung'), 'sand', () => [
    [0, txt('Familienabend'), txt('Freitag, 19 Uhr')],
    [1, txt('Programm'), UL(txt('Essen'), txt('Spiel'), txt('Film oder Quiz'))],
    [2, txt('Wer bringt was mit?'), UL('Snacks: …', txt('Getränke: …')), UL(txt('Spiel: …'), txt('Musik: …'))],
    [4, 'Quiz'],
    [1, txt('Abstimmung: nächstes Mal'), UL(txt('Kino'), txt('Ausflug'), txt('Kochabend'))],
  ]],
  [txt('Urlaubsrückblick'), txt('Reiseziel, Fotos, Highlights'), 'meer', () => [
    [0, txt('Unser Urlaub'), txt('Sommer 2027')],
    [1, txt('Die Reise'), UL(txt('Wann: …'), txt('Wohin: …'), txt('Wie: …'))],
    [5, txt('Ankunft')],
    [5, txt('Ausflug')],
    [2, 'Highlights', UL('…'), UL('…')],
    [0, txt('Danke fürs Zuschauen!'), ''],
  ]],
  [txt('Geburtstag'), txt('Fotos aus dem Jahr, Wünsche'), 'wald', () => [
    [0, txt('Alles Gute!'), txt('zum … Geburtstag')],
    [5, txt('Das war dein Jahr')],
    [1, txt('Was wir an dir mögen'), UL('…', '…', '…')],
    [1, txt('Unsere Wünsche'), UL('…')],
  ]],
  [txt('Referat'), txt('Für die Schule: Gliederung, Quellen'), 'klar', () => [
    [0, txt('Thema des Referats'), txt('Name · Klasse · Datum')],
    [1, txt('Gliederung'), txh('<ol><li>Einleitung</li><li>Hauptteil</li><li>Fazit</li></ol>')],
    [4, txt('Einleitung')],
    [1, txt('Hauptteil'), UL('…')],
    [2, txt('Vergleich'), UL(txt('Vorteile …')), UL(txt('Nachteile …'))],
    [1, txt('Fazit'), UL('…')],
    [1, txt('Quellen'), UL('…')],
  ]],
];

/** A new deck from a template. */
export function deckFromTemplate(i) {
  const [, , theme, make] = DECK_TEMPLATES[i] ?? DECK_TEMPLATES[0];
  const deck = { v: 1, ratio: '16:9', theme, slides: [] };
  for (const [layout, title, body, body2] of make()) {
    const s = newSlide(deck, layout);
    const texts = s.els.filter((e) => e.type === 'text');
    if (texts[0]) texts[0].html = P(title);
    if (texts[1] && body !== undefined) texts[1].html = body.startsWith('<') ? body : P(body);
    if (texts[2] && body2 !== undefined) texts[2].html = body2;
    deck.slides.push(s);
  }
  if (i > 0) deck.master = { num: true, skipFirst: true };
  return deck;
}
