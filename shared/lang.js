/**
 * The language: English or German. The texts stand in German where they are used, english.js holds
 * the English for each of them. txt('…') and txt`… ${x}` translate a text, txh does the same for the
 * texts inside a piece of HTML. The pages' own texts are translated here, once, before a document
 * is on the page. What people write themselves is never touched.
 */
import { ENGLISH } from './english.js';

const KEY = 'gbof.lang';
const page = typeof document !== 'undefined';
const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const pickLang = (saved, wish = '') => (saved === 'de' || saved === 'en' ? saved : /^de\b/i.test(wish) ? 'de' : 'en');
// Workers get it in their address (?lang=en), tests in globalThis.GBOF_LANG; without either: German.
export const LANG = page ? pickLang(stored(), navigator.language) : globalThis.GBOF_LANG ?? (/[?&]lang=en\b/.test(globalThis.location?.search ?? '') ? 'en' : 'de');
export const EN = LANG === 'en';
export const LOCALE = EN ? 'en-GB' : 'de-DE';
/** Decimal sign. */
export const DEC = EN ? '.' : ',';
/** Per cent sign, with a space in front in German. */
export const PCT = EN ? '%' : ' %';
export function chooseLang(l) {
  try { localStorage.setItem(KEY, l); } catch { /* private window */ }
  location.reload();
}

// One line each: German = English. {0} stands for what the app puts in; \n is a line break. A key
// with a mark behind it (Teile§drawing) is the same word with another meaning.
export const WORDS = new Map(ENGLISH.split('\n').filter((l) => l.includes(' = ')).map((l) => {
  const i = l.indexOf(' = ');
  return [l.slice(0, i), l.slice(i + 3)].map((s) => s.replaceAll('\\n', '\n'));
}));

const fill = (text, values) => text.replace(/\{(\d)\}/g, (_, n) => values[n]);
const join = (strings) => strings.reduce((a, s, i) => `${a}{${i - 1}}${s}`);
export function txt(text, ...values) {
  if (typeof text !== 'string') return fill(txt(join(text)), values);
  return EN ? WORDS.get(text) ?? text : text.replace(/§\w+$/, '');
}

/** One text between two tags; spaces around it stay. Placeholders are counted anew in each text. */
function piece(text, find) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  const seen = [];
  const key = m[2].replace(/\s+/g, ' ').replace(/\{(\d)\}/g, (_, n) => `{${seen.push(n) - 1}}`);
  const en = key && find(key);
  return en ? m[1] + en.replace(/\{(\d)\}/g, (_, n) => `{${seen[n]}}`) + m[3] : text;
}
const NAMES = /((?:title|aria-label|placeholder|label|alt)=")([^"]*)(")/g;
const word = (k) => WORDS.get(k);
export function txh(html, ...values) {
  const src = typeof html === 'string' ? html : join(html);
  const out = !EN ? src : src.split(/(<[^>]*>)/).map((s) => (s.startsWith('<') ? s.replace(NAMES, (_, a, t, b) => a + piece(t, word) + b) : piece(s, word))).join('');
  return typeof html === 'string' ? out : fill(out, values);
}

if (page) {
  document.documentElement.lang = LANG;
  for (const el of document.querySelectorAll('[contenteditable][lang]')) el.lang = LANG; // for the spell check
  if (EN) {
    const find = (k) => WORDS.get(`${k}§html`) ?? WORDS.get(k) ?? (/^\d+ %$/.test(k) ? k.replace(' ', '') : undefined);
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (!/^(SCRIPT|STYLE)$/.test(n.parentNode.tagName)) { const t = piece(n.data, find); if (t !== n.data) n.data = t; }
    for (const el of document.body.querySelectorAll('[title], [aria-label], [placeholder], [label], [alt], [data-name]')) {
      for (const a of ['title', 'aria-label', 'placeholder', 'label', 'alt', 'data-name']) if (el.hasAttribute(a)) el.setAttribute(a, piece(el.getAttribute(a), find));
    }
    document.title = find(document.title) ?? document.title;
  }
  document.documentElement.classList.remove('wait'); // set by theme.js, so that no German flashes up
}
