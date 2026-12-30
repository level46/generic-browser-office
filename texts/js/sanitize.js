/**
 * Cleans HTML for the text editor with an allowlist, whenever a text is loaded, pasted or
 * imported. Texts are shared between family members, so nothing in them may run as code:
 * only these elements, attributes and CSS properties survive; everything else is unwrapped
 * (its text kept) or, for scripts and the like, dropped.
 */

const BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'HR']);
const INLINE = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'SPAN', 'A', 'BR', 'IMG', 'SUB', 'SUP']);
const RENAME = { STRIKE: 'S', DEL: 'S', INS: 'U', H5: 'H4', H6: 'H4', TFOOT: 'TBODY', PRE: 'P', ADDRESS: 'P', CAPTION: 'P' };
/** The editor's own classes, per element. */
const CLASSES = { P: ['title', 'subtitle'], UL: ['checklist'], LI: ['checked'], SPAN: ['cmt'], HR: ['pagebreak'] };
const COMMENT_ID = /^c[a-z0-9]{1,20}$/;
const MAX_NOTE = 2000;
/** Dropped with everything inside. */
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD', 'META', 'LINK', 'TITLE', 'SVG', 'MATH', 'TEMPLATE', 'NOSCRIPT', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'CANVAS', 'VIDEO', 'AUDIO', 'MAP', 'XML']);
/** Wrappers that hold blocks (div, section, …): kept as paragraphs if they only hold text. */
const CONTAINERS = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'NAV', 'FIGURE', 'FIGCAPTION', 'CENTER', 'BODY', 'DL', 'DT', 'DD']);
const TEXT_BLOCKS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'LI', 'TD', 'TH']);

const COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+%?\s*)?\)|[a-z]{3,20})$/i;
const FONT_FAMILY = /^[\w\s,'"\-.]{1,120}$/;
const FONT_SIZE = /^(\d{1,3}(\.\d+)?(pt|px|em|rem|%)|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)$/i;
const LENGTH = /^\d{1,4}(\.\d+)?(px|pt|em|%)$/;

/** Allowed CSS properties per kind of element: property -> value test. */
const STYLE_ALL = {
  color: (v) => COLOR.test(v) && v.toLowerCase() !== 'windowtext',
  'background-color': (v) => COLOR.test(v) && !/^(transparent|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\))$/i.test(v),
  'font-family': (v) => FONT_FAMILY.test(v),
  'font-size': (v) => FONT_SIZE.test(v),
  'font-weight': (v) => /^(bold|bolder|normal|[1-9]00)$/i.test(v),
  'font-style': (v) => /^(italic|normal|oblique)$/i.test(v),
  'text-decoration': (v) => /^(none|underline|line-through|underline line-through|line-through underline)( [a-z#\d(),. ]*)?$/i.test(v),
  'text-decoration-line': (v) => /^(none|underline|line-through|underline line-through|line-through underline)$/i.test(v),
};
const STYLE_BLOCK = {
  'text-align': (v) => /^(left|center|right|justify|start|end)$/i.test(v),
  'margin-left': (v) => LENGTH.test(v) && parseFloat(v) <= 600,
  'line-height': (v) => /^\d(\.\d{1,3})?$/.test(v) && Number(v) >= 0.8 && Number(v) <= 5,
  'margin-top': (v) => /^\d{1,3}(\.\d+)?pt$/.test(v) && parseFloat(v) <= 144,
  'margin-bottom': (v) => /^\d{1,3}(\.\d+)?pt$/.test(v) && parseFloat(v) <= 144,
};
const STYLE_IMG = {
  width: (v) => LENGTH.test(v),
};

function cleanStyle(src, tag) {
  if (!src) return '';
  const allowed = { ...STYLE_ALL, ...(tag === 'IMG' ? STYLE_IMG : BLOCKS.has(tag) ? STYLE_BLOCK : {}) };
  const out = [];
  for (const decl of src.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).trim().replace(/\s*!important$/i, '');
    if (!allowed[prop] || /url\(|expression|javascript:|[<>\\]/i.test(value)) continue;
    if (allowed[prop](value)) out.push(`${prop}: ${value}`);
  }
  return out.join('; ');
}

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const OWN_IMAGE = /^\.\.\/files\/img\/[0-9a-f-]{36}$/;
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

/**
 * Clean `html` into a fragment of the given document (default: a new inert one).
 * options.dataImages: keep data: pictures (pasting and importing, before they are uploaded).
 */
export function sanitize(html, options = {}) {
  const src = new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html').body;
  const doc = document.implementation.createHTMLDocument('');
  const out = doc.createElement('div');
  for (const child of [...src.childNodes]) appendClean(child, out, doc, options);
  normalize(out, doc);
  return out.innerHTML;
}

function appendClean(node, parent, doc, options) {
  if (node.nodeType === Node.TEXT_NODE) {
    parent.append(doc.createTextNode(node.nodeValue));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  let tag = node.tagName.toUpperCase();
  if (tag.includes(':')) tag = 'SPAN'; // Word's <o:p> and friends
  if (DROP.has(tag)) return;
  // The editor's own pieces: tracked changes, footnotes, the table of contents, columns.
  if ((tag === 'INS' || tag === 'DEL') && node.classList.contains('tc')) return appendChange(node, tag, parent, doc, options);
  if (tag === 'SUP' && node.classList.contains('fn')) return appendFootnote(node, parent, doc);
  if (tag === 'DIV' && node.classList.contains('toc')) {
    if (parent.tagName === 'DIV' || parent.tagName === 'SECTION') parent.append(tocBox(doc));
    return;
  }
  if (tag === 'SECTION' && /^cols[23]$/.test(node.className) && parent.tagName === 'DIV') {
    const sec = doc.createElement('section');
    sec.className = node.className;
    for (const c of [...node.childNodes]) appendClean(c, sec, doc, options);
    parent.append(sec);
    return;
  }
  tag = RENAME[tag] ?? tag;
  if (tag === 'FONT') return appendFont(node, parent, doc, options);
  if (CONTAINERS.has(tag)) {
    // A div with only text becomes a paragraph; otherwise its children stand on their own.
    const hasBlock = [...node.querySelectorAll('*')].some((e) => BLOCKS.has(RENAME[e.tagName] ?? e.tagName) || CONTAINERS.has(e.tagName));
    if (!hasBlock && node.textContent.trim() !== '' && !TEXT_BLOCKS.has(parent.tagName)) {
      const p = doc.createElement('p');
      const style = cleanStyle(node.getAttribute('style'), 'P');
      if (style) p.setAttribute('style', style);
      for (const c of [...node.childNodes]) appendClean(c, p, doc, options);
      parent.append(p);
    } else for (const c of [...node.childNodes]) appendClean(c, parent, doc, options);
    return;
  }
  if (!BLOCKS.has(tag) && !INLINE.has(tag)) {
    for (const c of [...node.childNodes]) appendClean(c, parent, doc, options);
    return;
  }

  const el = doc.createElement(tag);
  const style = cleanStyle(node.getAttribute('style'), tag);
  if (style) el.setAttribute('style', style);
  const cls = [...node.classList].filter((c) => CLASSES[tag]?.includes(c));
  if (cls.length) el.className = cls.join(' ');
  if (tag === 'SPAN' && cls.includes('cmt')) {
    const id = node.getAttribute('data-cid');
    if (COMMENT_ID.test(id ?? '')) el.setAttribute('data-cid', id);
    else el.classList.remove('cmt');
    if (!el.className) el.removeAttribute('class');
  }
  const align = node.getAttribute('align');
  if (align && BLOCKS.has(tag) && /^(left|center|right|justify)$/i.test(align) && !/text-align/.test(style)) {
    el.style.textAlign = align.toLowerCase();
  }

  if (tag === 'A') {
    const href = (node.getAttribute('href') || '').trim();
    if (!SAFE_HREF.test(href)) return void [...node.childNodes].forEach((c) => appendClean(c, parent, doc, options));
    el.setAttribute('href', href);
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer');
  } else if (tag === 'IMG') {
    const s = (node.getAttribute('src') || '').trim();
    if (!(OWN_IMAGE.test(s) || (options.dataImages && DATA_IMAGE.test(s)))) return;
    el.setAttribute('src', s);
    const alt = node.getAttribute('alt');
    if (alt) el.setAttribute('alt', alt.slice(0, 300));
    const w = node.getAttribute('width');
    if (w && /^\d{1,4}$/.test(w) && !el.style.width) el.style.width = `${w}px`;
  } else if (tag === 'TD' || tag === 'TH') {
    for (const a of ['colspan', 'rowspan']) {
      const v = Number(node.getAttribute(a));
      if (Number.isInteger(v) && v > 1 && v <= 50) el.setAttribute(a, String(v));
    }
  } else if (tag === 'OL') {
    const start = Number(node.getAttribute('start'));
    if (Number.isInteger(start) && start > 1 && start < 100000) el.setAttribute('start', String(start));
    const type = node.getAttribute('type');
    if (type && /^[1aAiI]$/.test(type)) el.setAttribute('type', type);
  }
  if (tag !== 'IMG' && tag !== 'BR' && tag !== 'HR') for (const c of [...node.childNodes]) appendClean(c, el, doc, options);
  parent.append(el);
}

/** A tracked change: who made it and when. */
function appendChange(node, tag, parent, doc, options) {
  const el = doc.createElement(tag);
  el.className = 'tc';
  const by = node.getAttribute('data-by');
  if (by) el.setAttribute('data-by', by.slice(0, 200));
  const at = node.getAttribute('data-at');
  if (at && /^[\dT:.\-+Z]{1,40}$/.test(at)) el.setAttribute('data-at', at);
  for (const c of [...node.childNodes]) appendClean(c, el, doc, options);
  if (el.childNodes.length) parent.append(el);
}

/** A footnote: its number is shown, its text kept in data-note (numbered again by the editor). */
function appendFootnote(node, parent, doc) {
  const note = (node.getAttribute('data-note') ?? '').slice(0, MAX_NOTE);
  const sup = doc.createElement('sup');
  sup.className = 'fn';
  sup.setAttribute('contenteditable', 'false');
  sup.setAttribute('data-note', note);
  sup.textContent = /^\d{1,4}$/.test(node.textContent.trim()) ? node.textContent.trim() : '1';
  parent.append(sup);
}

/** <font face color size> from old editors and Word: a span with the same look. */
function appendFont(node, parent, doc, options) {
  const span = doc.createElement('span');
  const css = [];
  const face = node.getAttribute('face');
  if (face && FONT_FAMILY.test(face)) css.push(`font-family: ${face}`);
  const color = node.getAttribute('color');
  if (color && COLOR.test(color)) css.push(`color: ${color}`);
  const size = { 1: '8pt', 2: '10pt', 3: '12pt', 4: '14pt', 5: '18pt', 6: '24pt', 7: '36pt' }[node.getAttribute('size')];
  if (size) css.push(`font-size: ${size}`);
  const style = cleanStyle([css.join('; '), node.getAttribute('style') || ''].join(';'), 'SPAN');
  if (style) span.setAttribute('style', style);
  for (const c of [...node.childNodes]) appendClean(c, span, doc, options);
  parent.append(span);
}

/** Structure the editor can rely on: text sits in blocks, lists hold items, tables hold cells. */
function normalize(root, doc) {
  // Loose inline content at the top level (and in columns) goes into paragraphs.
  for (const box of [root, ...root.querySelectorAll(':scope > section')]) groupLoose(box, doc);
  normalizeBlocks(root, doc);
  for (const sec of root.querySelectorAll(':scope > section')) if (!sec.children.length) sec.remove();
  if (!root.childNodes.length) root.append(Object.assign(doc.createElement('p'), { innerHTML: '<br>' }));
}

function groupLoose(root, doc) {
  let p = null;
  for (const n of [...root.childNodes]) {
    const block = n.nodeType === Node.ELEMENT_NODE && (BLOCKS.has(n.tagName) || n.tagName === 'SECTION' || (n.tagName === 'DIV' && n.classList.contains('toc')));
    if (block) {
      p = null;
      continue;
    }
    if (n.nodeType === Node.TEXT_NODE && !n.nodeValue.trim() && !p) {
      n.remove();
      continue;
    }
    if (!p) {
      p = doc.createElement('p');
      root.insertBefore(p, n);
    }
    p.append(n);
  }
}

function normalizeBlocks(root, doc) {
  // Blocks nested in paragraphs or headings (from pasted markup) are lifted out.
  for (const el of root.querySelectorAll('p, h1, h2, h3, h4')) {
    for (const inner of el.querySelectorAll('p, h1, h2, h3, h4, ul, ol, table, blockquote, hr')) {
      if (inner.parentNode) el.after(inner);
    }
  }
  // Lists hold only items.
  for (const list of root.querySelectorAll('ul, ol')) {
    for (const n of [...list.childNodes]) {
      if (n.nodeType === Node.ELEMENT_NODE && (n.tagName === 'LI' || n.tagName === 'UL' || n.tagName === 'OL')) continue;
      if (n.nodeType === Node.TEXT_NODE && !n.nodeValue.trim()) {
        n.remove();
        continue;
      }
      const li = doc.createElement('li');
      list.insertBefore(li, n);
      li.append(n);
    }
  }
  for (const li of root.querySelectorAll('li')) {
    if (li.parentElement?.tagName !== 'UL' && li.parentElement?.tagName !== 'OL') {
      const p2 = doc.createElement('p');
      p2.append(...li.childNodes);
      li.replaceWith(p2);
    }
  }
  // Table rows and cells.
  for (const table of root.querySelectorAll('table')) {
    for (const n of [...table.childNodes]) if (n.nodeType !== Node.ELEMENT_NODE || !/^(THEAD|TBODY|TR)$/.test(n.tagName)) n.remove();
    for (const tr of table.querySelectorAll('tr')) {
      for (const n of [...tr.childNodes]) if (n.nodeType !== Node.ELEMENT_NODE || !/^(TD|TH)$/.test(n.tagName)) n.remove();
      if (!tr.children.length) tr.remove();
    }
    if (!table.querySelector('td, th')) table.remove();
    else for (const cell of table.querySelectorAll('td, th')) if (!cell.childNodes.length) cell.append(doc.createElement('br'));
  }
  for (const cell of root.querySelectorAll('td, th, tr, thead, tbody')) {
    if (!cell.closest('table')) cell.replaceWith(...cell.childNodes);
  }
  // Empty blocks get a <br> so the caret can go there.
  for (const el of root.querySelectorAll('p, h1, h2, h3, h4, li, blockquote')) if (!el.childNodes.length) el.append(doc.createElement('br'));
  // Checklists hold no other lists' marks.
  for (const li of root.querySelectorAll('li.checked')) if (!li.parentElement?.classList.contains('checklist')) li.classList.remove('checked');
  for (const el of root.querySelectorAll('[class=""]')) el.removeAttribute('class');
}

function tocBox(doc) {
  const d = doc.createElement('div');
  d.className = 'toc';
  d.setAttribute('contenteditable', 'false');
  return d;
}
