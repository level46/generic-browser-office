/**
 * The parts of a text besides its HTML, and the rules that need no browser:
 *
 *   hf        header and footer: { head, foot, headAlign, footAlign, skipFirst }; the texts may hold
 *             the placeholders {Seite}, {Seiten}, {Datum} and {Titel}, or {page}, {pages}, {date} and {title}
 *   styles    the text's own look per paragraph style: { p: { font, pt, color, b, i }, h1: …, … }
 *   comments  [{ id, by, at, text, done?, replies: [{ by, at, text }] }]; the marked text carries
 *             <span class="cmt" data-cid="…"> in the HTML
 *   track     true while changes are tracked (<ins class="tc">, <del class="tc"> in the HTML)
 *
 * Also: the page-break model of the page view (paginate), the print CSS for headers and footers,
 * and the typing shortcuts (autoformat). Tested in test/texts/model.test.js.
 */
import { txt, LOCALE, EN } from '../../shared/lang.js';


// ---------------------------------------------------------------- header and footer

export const PLACEHOLDERS = { '{Seite}': 'page', '{Seiten}': 'pages', '{Datum}': 'date', '{Titel}': 'title', '{page}': 'page', '{pages}': 'pages', '{date}': 'date', '{title}': 'title' };
const ALIGNS = ['left', 'center', 'right'];
const MAX_HF = 300;

/** A valid header/footer setting, or null for none. */
export function normalizeHf(h) {
  if (!h || typeof h !== 'object') return null;
  const str = (v) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').slice(0, MAX_HF) : '');
  const out = {
    head: str(h.head),
    foot: str(h.foot),
    headAlign: ALIGNS.includes(h.headAlign) ? h.headAlign : 'center',
    footAlign: ALIGNS.includes(h.footAlign) ? h.footAlign : 'center',
    skipFirst: h.skipFirst === true,
  };
  return out.head.trim() || out.foot.trim() ? out : null;
}

/** "Seite {Seite} von {Seiten}" -> [{ text: 'Seite ' }, { field: 'page' }, { text: ' von ' }, { field: 'pages' }] */
export function hfTokens(s) {
  const out = [];
  for (const part of String(s ?? '').split(/(\{(?:Seite|Seiten|Datum|Titel|page|pages|date|title)\})/)) {
    if (!part) continue;
    if (PLACEHOLDERS[part]) out.push({ field: PLACEHOLDERS[part] });
    else out.push({ text: part });
  }
  return out;
}

/** The text with its placeholders filled in. */
export function hfText(s, { page = 1, pages = 1, date = '', title = '' } = {}) {
  return hfTokens(s).map((t) => (t.text ?? { page, pages, date, title }[t.field])).join('');
}

const cssString = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** CSS content for a page margin box: strings and page counters. */
function boxContent(s, date, title) {
  const parts = hfTokens(s).map((t) =>
    t.text !== undefined ? cssString(t.text)
    : t.field === 'page' ? 'counter(page)'
    : t.field === 'pages' ? 'counter(pages)'
    : cssString(t.field === 'date' ? date : title));
  return parts.length ? parts.join(' ') : '""';
}

/**
 * @page rules that print the header and footer in the page margins (Chrome and Edge show them;
 * other browsers leave the margins empty).
 */
export function hfPrintCss(hf, { date = '', title = '', font = 'sans-serif' } = {}) {
  if (!hf) return '';
  const box = (where, align, s) => (s.trim() ? `@${where}-${align} { content: ${boxContent(s, date, title)}; font: 9pt ${font}; color: #555; }` : '');
  const rules = box('top', hf.headAlign, hf.head) + box('bottom', hf.footAlign, hf.foot);
  if (!rules) return '';
  const blank = (where, align, s) => (s.trim() ? `@${where}-${align} { content: none; }` : '');
  return `@page { ${rules} }` + (hf.skipFirst ? `@page :first { ${blank('top', hf.headAlign, hf.head)}${blank('bottom', hf.footAlign, hf.foot)} }` : '');
}

// ---------------------------------------------------------------- paragraph styles

/** The styles a text can change, with how they look unless changed. */
export const STYLE_DEFAULTS = {
  p: { label: 'Text', font: '', pt: 11, color: '#000000', b: false, i: false },
  title: { label: txt('Titel'), font: '', pt: 26, color: '#000000', b: false, i: false },
  subtitle: { label: txt('Untertitel'), font: '', pt: 15, color: '#595959', b: false, i: false },
  h1: { label: txt('Überschrift 1'), font: '', pt: 20, color: '#000000', b: true, i: false },
  h2: { label: txt('Überschrift 2'), font: '', pt: 16, color: '#000000', b: true, i: false },
  h3: { label: txt('Überschrift 3'), font: '', pt: 13, color: '#000000', b: true, i: false },
  h4: { label: txt('Überschrift 4'), font: '', pt: 11.5, color: '#000000', b: true, i: true },
  blockquote: { label: txt('Zitat'), font: '', pt: 11, color: '#555555', b: false, i: true },
};
const FONT_NAME = /^[\w .\-]{1,40}$/;
const HEX = /^#[0-9a-f]{6}$/i;

/** Only the changes against STYLE_DEFAULTS, validated; null if there are none. */
export function normalizeStyles(s) {
  if (!s || typeof s !== 'object') return null;
  const out = {};
  for (const [key, def] of Object.entries(STYLE_DEFAULTS)) {
    const v = s[key];
    if (!v || typeof v !== 'object') continue;
    const o = {};
    if (typeof v.font === 'string' && FONT_NAME.test(v.font) && v.font !== def.font) o.font = v.font;
    if (typeof v.pt === 'number' && Number.isFinite(v.pt)) {
      const pt = Math.round(Math.min(96, Math.max(6, v.pt)) * 2) / 2;
      if (pt !== def.pt) o.pt = pt;
    }
    if (typeof v.color === 'string' && HEX.test(v.color) && v.color.toLowerCase() !== def.color) o.color = v.color.toLowerCase();
    for (const k of ['b', 'i']) if (typeof v[k] === 'boolean' && v[k] !== def[k]) o[k] = v[k];
    if (Object.keys(o).length) out[key] = o;
  }
  return Object.keys(out).length ? out : null;
}

/** A style with its changes applied. */
export const styleOf = (styles, key) => ({ ...STYLE_DEFAULTS[key], ...(styles?.[key] ?? {}) });

// ---------------------------------------------------------------- comments

export const COMMENT_ID = /^c[a-z0-9]{1,20}$/;
const MAX_COMMENT = 5000;

/** A valid comment list (empty if none). */
export function normalizeComments(list) {
  if (!Array.isArray(list)) return [];
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const seen = new Set();
  const out = [];
  for (const c of list.slice(0, 500)) {
    if (!c || typeof c !== 'object' || !COMMENT_ID.test(c.id) || seen.has(c.id)) continue;
    seen.add(c.id);
    const replies = (Array.isArray(c.replies) ? c.replies : [])
      .slice(0, 100)
      .filter((r) => r && typeof r === 'object' && typeof r.text === 'string' && r.text.trim())
      .map((r) => ({ by: str(r.by, 200), at: str(r.at, 40), text: str(r.text, MAX_COMMENT) }));
    const o = { id: c.id, by: str(c.by, 200), at: str(c.at, 40), text: str(c.text, MAX_COMMENT), replies };
    if (c.done === true) o.done = true;
    out.push(o);
  }
  return out;
}

export const newCommentId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---------------------------------------------------------------- page view

/**
 * Where the pages break, Word-style: a paragraph, list item or table that doesn't fit on the rest
 * of a page moves to the next one; one taller than a page runs over (its lines are split, as when
 * printing). A heading never stays alone at the bottom of a page.
 *
 * units: [{ top, bottom, forced?, keep?, splittable? }] – positions in px from the top of the sheet,
 *        as laid out without page breaks; forced: a manual page break comes before it; keep: a
 *        heading (stays with what follows).
 * g: { H, T, B, G } – page height, top and bottom margin, and the gap between pages on screen (px).
 *
 * Returns { push: Map(index -> { margin, newPage }), pageOf: [page index per unit], tops, pages,
 *           cuts: [y of page bottoms that run through a unit] }.
 * margin is the space to set above the unit (from the bottom of the one before).
 */
export function paginate(units, g) {
  const EPS = 0.5;
  const area = g.H - g.T - g.B;
  const ctop = (p) => p * (g.H + g.G) + g.T;
  const cbot = (p) => ctop(p) + area;
  const push = new Map();
  const pageOf = [];
  const tops = [];
  const cuts = [];
  const mustPush = new Set();
  // State before each unit, so a heading can be moved after the fact.
  const saved = [];
  let delta = 0; // how far everything from here on has moved down
  let page = 0;
  let pending = 0; // extra room after a unit that runs over pages
  let prevBottom = null; // bottom of the unit before, on screen
  let i = 0;
  while (i < units.length) {
    const u = units[i];
    saved[i] = { delta, page, pending, prevBottom, cuts: cuts.length };
    const h = u.bottom - u.top;
    const natural = u.top + delta;
    let y = natural + pending;
    pending = 0;
    let newPage = false;
    if (i > 0 && (u.forced || mustPush.has(i))) {
      page = Math.max(page + 1, pageIndexAt(y, g));
      y = ctop(page);
      newPage = true;
    } else {
      // Left in a gap between pages: start on the next one.
      while (y >= cbot(page) - EPS) page++;
      if (y < ctop(page)) {
        y = ctop(page);
        newPage = true;
      }
      if (i > 0 && y + h > cbot(page) + EPS && h <= area + EPS && y > ctop(page) + EPS) {
        // Doesn't fit: to the next page – or, if the unit before is a heading on this page, both go.
        const prev = units[i - 1];
        if (prev.keep && !mustPush.has(i - 1) && i - 1 > 0 && pageOf[i - 1] === page && tops[i - 1] > ctop(page) + EPS) {
          mustPush.add(i - 1);
          const s = saved[i - 1];
          ({ delta, page, pending, prevBottom } = s);
          cuts.length = s.cuts;
          push.delete(i - 1);
          push.delete(i);
          i -= 1;
          continue;
        }
        page++;
        y = ctop(page);
        newPage = true;
      }
    }
    if (i > 0 && Math.abs(y - natural) > EPS) {
      push.set(i, { margin: Math.max(0, y - prevBottom), newPage });
      delta += y - natural;
    } else push.delete(i);
    pageOf[i] = page;
    tops[i] = y;
    const bottom = y + h;
    if (bottom > cbot(page) + EPS) {
      // Taller than the rest of the page: its lines continue on the next pages.
      let rest = bottom - cbot(page);
      cuts.push(cbot(page));
      let p = page + 1;
      while (rest > area + EPS) {
        rest -= area;
        cuts.push(cbot(page) + (p - page) * area);
        p++;
      }
      pending = ctop(p) + rest - bottom;
      page = p;
    }
    prevBottom = bottom;
    i++;
  }
  return { push, pageOf, tops, pages: page + 1, cuts };
}

/** The page a y position (px) is on. */
export const pageIndexAt = (y, g) => Math.max(0, Math.floor(y / (g.H + g.G)));

// ---------------------------------------------------------------- typing shortcuts

/**
 * What typing a space after `before` (the paragraph's text up to the caret) turns the paragraph
 * into, or null: "- " a list, "1. " a numbered list, "[ ] " a checklist, "# " a heading, "> " a quote.
 */
export function blockShortcut(before) {
  const t = before.replace(/ /g, ' ');
  if (/^[-*•] $/.test(t)) return { list: 'ul' };
  let m = t.match(/^(\d{1,4})[.)] $/);
  if (m) return { list: 'ol', start: Number(m[1]) };
  m = t.match(/^\[([ xX]?)\] $/);
  if (m) return { list: 'check', checked: m[1].toLowerCase() === 'x' };
  m = t.match(/^(#{1,4}) $/);
  if (m) return { block: `h${m[1].length}` };
  if (t === '> ') return { block: 'blockquote' };
  return null;
}

/**
 * Replacements while typing: `before` is the text up to and including the character just typed.
 * Returns { remove: n characters before the caret, insert: text } or null.
 */
export function inlineShortcut(before) {
  const t = before.replace(/ /g, ' ');
  if (t.endsWith('...')) return { remove: 3, insert: '…' };
  if (/(^|[^-])->$/.test(t)) return { remove: 2, insert: '→' };
  if (/(^|[^<=])<-$/.test(t)) return { remove: 2, insert: '←' };
  if (t.endsWith('=>')) return { remove: 2, insert: '⇒' };
  if (/\(c\)$/i.test(t)) return { remove: 3, insert: '©' };
  if (/\(r\)$/i.test(t)) return { remove: 3, insert: '®' };
  if (/\(tm\)$/i.test(t)) return { remove: 4, insert: '™' };
  // "Wort - " and "Wort -- " become a dash once the space after it is typed.
  const m = t.match(/\S( -{1,2}) $/);
  if (m) return { remove: m[1].length + 1, insert: ' – ' };
  return null;
}

/** Quotation marks: „…“ and ‚…‘ in German, “…” and ‘…’ in English, an apostrophe after a letter. */
export function smartQuote(ch, prev) {
  const opening = !prev || (EN ? /[\s([{ “‘–—-]/ : /[\s([{ „‚–—-]/).test(prev);
  if (ch === '"') return EN ? (opening ? '“' : '”') : opening ? '„' : '“';
  if (ch === "'") return EN ? (opening ? '‘' : '’') : opening ? '‚' : /[\p{L}\p{N}]/u.test(prev) ? '’' : '‘';
  return ch;
}

// ---------------------------------------------------------------- find

/**
 * Where `query` occurs in `text` ([start, end] pairs). Case is ignored unless matchCase; whole:
 * only whole words. Blocks are separated by "\n" in `text`, so no match spans two paragraphs.
 */
export function findAll(text, query, { matchCase = false, whole = false } = {}) {
  if (!query) return [];
  const fold = (s) => (matchCase ? s : [...s].map((c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join(''));
  const hay = fold(text.replace(/ /g, ' '));
  const needle = fold(query.replace(/ /g, ' '));
  const word = /[\p{L}\p{N}_]/u;
  const out = [];
  let i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) {
    const end = i + needle.length;
    if (!whole || (!word.test(hay[i - 1] ?? '') && !word.test(hay[end] ?? ''))) out.push([i, end]);
    i = end > i ? end : i + 1;
  }
  return out;
}

// ---------------------------------------------------------------- inserting

/** Today's date in the forms the Einfügen menu offers. */
export function dateForms(d = new Date()) {
  return [
    d.toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' }),
    d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' }),
    d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  ];
}

export const SPECIAL_CHARS = [
  [txt('Satzzeichen'), '– — „ “ ‚ ‘ » « … · • ¶ § † ‰ ¿ ¡'],
  [txt('Währung und Mathematik'), '€ £ $ ¢ ¥ ° ± × ÷ ≈ ≠ ≤ ≥ ∞ √ ½ ¼ ¾ ² ³ µ π Σ'],
  [txt('Pfeile und Symbole'), '→ ← ↑ ↓ ↔ ⇒ ✓ ✗ ★ ☆ ♥ ☺ ☎ ✉ ✂ ♪ © ® ™ ☐ ☒'],
  [txt('Buchstaben'), 'Ä Ö Ü ä ö ü ß ẞ é è ê à á â ç ñ ø å æ œ ł š č'],
  ['Emoji', '😀 😊 😂 😍 🥳 😎 🙏 👍 👏 ❤️ 🎂 🎉 🎁 🎈 🏠 🚗 ⚽ 🎄 🐣 🌞 ☔ 🍕 🍰 📅 📌'],
];

// ---------------------------------------------------------------- line spacing
// On screen, Word's "single" spacing is about 1.2 times the font size.

export const LINE_FACTOR = 1.2;
export const LINE_SPACINGS = [1, 1.15, 1.5, 2, 2.5, 3];
export const cssLineHeight = (multiple) => Math.round(multiple * LINE_FACTOR * 1000) / 1000;
export const lineMultiple = (css) => Math.round((Number(css) / LINE_FACTOR) * 100) / 100;
