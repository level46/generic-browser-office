/**
 * Word (.docx) without libraries: a .docx file is a ZIP of XML parts, like .xlsx.
 *
 * writeDocx(root) turns the editor's (cleaned) HTML into a document Word, Pages and
 * LibreOffice open: paragraphs, title and subtitle, headings 1–4, quotes, lists (nested),
 * checklists, tables, pictures, links, page breaks, alignment, indents, line and paragraph
 * spacing, columns, character formatting (bold, italic, underline, strikethrough, colour,
 * highlight, font, size), footnotes, comments, tracked changes, the table of contents, and
 * header and footer with page numbers – on the text's page format and with its own styles.
 *
 * readDocx(bytes) does the reverse for the same set and returns { html, page, hf, comments,
 * track }; anything else in a Word file (text boxes, shapes, …) is left out. Pictures come back
 * as data: URLs, which the app turns into files before saving.
 */
import { txt, LOCALE } from '../../shared/lang.js';
import { readZip, writeZip } from '../../tables/js/zip.js';
import { parseXml, kid, kids, escapeXml } from '../../tables/js/xlsx.js';
import { normalizePage, pageFromWord, sectPrXml, textWidth } from './page.js';
import { LINE_FACTOR, hfTokens, newCommentId, normalizeComments, normalizeHf, STYLE_DEFAULTS, styleOf } from './model.js';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const EMU_PER_PX = 9525; // 914400 EMU per inch at 96 px per inch
/** Width of the text area in px (96 per inch) for a page format. */
const textWidthPx = (page) => (textWidth(page) / 2.54) * 96;
const DEFAULT_FONT = 'Calibri';
export const DEFAULT_PT = 11;

// ---------------------------------------------------------------- colours and sizes

/** "#abc", "rgb(1, 2, 3)", "red" -> "AABBCC" (null for none/transparent). */
function hexColor(css) {
  if (!css) return null;
  const s = css.trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{6})$/);
  if (m) return m[1].toUpperCase();
  m = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (m) return (m[1] + m[1] + m[2] + m[2] + m[3] + m[3]).toUpperCase();
  m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (m) {
    if (m[4] !== undefined && Number(m[4]) === 0) return null;
    return [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  const named = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080', orange: 'FFA500', purple: '800080' };
  return named[s] ?? null;
}

const KEYWORD_PT = { 'xx-small': 7, 'x-small': 7.5, small: 10, medium: 12, large: 13.5, 'x-large': 18, 'xx-large': 24, 'xxx-large': 36 };
/** A CSS font-size in points (relative sizes against `base`). */
export function toPt(css, base = DEFAULT_PT) {
  if (!css) return null;
  const s = css.trim().toLowerCase();
  if (KEYWORD_PT[s]) return KEYWORD_PT[s];
  const m = s.match(/^([\d.]+)(pt|px|em|rem|%)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return { pt: n, px: n * 0.75, em: n * base, rem: n * DEFAULT_PT, '%': (n / 100) * base }[m[2]];
}

const firstFamily = (css) => css?.split(',')[0].trim().replace(/^["']|["']$/g, '') || null;

// ---------------------------------------------------------------- write

/**
 * root: an element holding the text (cleaned HTML). images: async (src) -> { bytes, type, width, height }.
 * Returns the .docx file as bytes.
 */
export async function writeDocx(root, loadImage, title = '', pageFormat = null, extra = {}) {
  const page = normalizePage(pageFormat);
  const TEXT_WIDTH_PX = textWidthPx(page);
  const hf = normalizeHf(extra.hf);
  const comments = normalizeComments(extra.comments);
  const styles = extra.styles ?? null;
  const footnotes = []; // [id, text]
  const commentIds = new Map(); // cid -> Word id
  // First and last mark of each comment, so its range starts and ends there.
  const firstMark = new Map();
  const lastMark = new Map();
  for (const sp of root.querySelectorAll('span.cmt[data-cid]')) {
    if (!comments.some((c) => c.id === sp.dataset.cid)) continue;
    if (!firstMark.has(sp.dataset.cid)) firstMark.set(sp.dataset.cid, sp);
    lastMark.set(sp.dataset.cid, sp);
  }
  const headings = [...root.querySelectorAll('h1, h2, h3')].filter((h) => !h.closest('.toc') && h.textContent.trim());
  let revId = 1;
  const wordDate = (iso) => (iso && !Number.isNaN(new Date(iso).getTime()) ? new Date(iso).toISOString().replace(/\.\d+Z$/, 'Z') : new Date().toISOString().replace(/\.\d+Z$/, 'Z'));
  const author = (by) => escapeXml(by || txt('Unbekannt'));
  const rels = []; // [id, type, target, external]
  const media = []; // [path, bytes]
  const nums = []; // [numId, abstractId]
  const relId = () => `rId${rels.length + 10}`;
  const addRel = (type, target, external = false) => {
    const id = relId();
    rels.push([id, type, target, external]);
    return id;
  };
  const imageCache = new Map();
  let drawingId = 1;

  const runProps = (fmt) => {
    let x = '';
    if (fmt.font) x += `<w:rFonts w:ascii="${escapeXml(fmt.font)}" w:hAnsi="${escapeXml(fmt.font)}" w:cs="${escapeXml(fmt.font)}"/>`;
    if (fmt.b) x += '<w:b/><w:bCs/>';
    if (fmt.i) x += '<w:i/><w:iCs/>';
    if (fmt.s) x += '<w:strike/>';
    if (fmt.color) x += `<w:color w:val="${fmt.color}"/>`;
    if (fmt.sz) x += `<w:sz w:val="${Math.round(fmt.sz * 2)}"/><w:szCs w:val="${Math.round(fmt.sz * 2)}"/>`;
    if (fmt.hl) x += `<w:shd w:val="clear" w:color="auto" w:fill="${fmt.hl}"/>`;
    if (fmt.u) x += '<w:u w:val="single"/>';
    if (fmt.vert) x += `<w:vertAlign w:val="${fmt.vert}"/>`;
    return x ? `<w:rPr>${x}</w:rPr>` : '';
  };
  const textRun = (text, fmt) =>
    `<w:r>${runProps(fmt)}${text
      .split('\t')
      .map((part) => (part ? (fmt.del ? `<w:delText xml:space="preserve">${escapeXml(part)}</w:delText>` : `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`) : ''))
      .join('<w:tab/>')}</w:r>`;

  /** Formatting an element adds to what it inherits. */
  function fmtOf(el, base) {
    const f = { ...base };
    const tag = el.tagName;
    if (tag === 'B' || tag === 'STRONG' || tag === 'TH') f.b = true;
    if (tag === 'I' || tag === 'EM') f.i = true;
    if (tag === 'U') f.u = true;
    if (tag === 'S') f.s = true;
    if (tag === 'SUB') f.vert = 'subscript';
    if (tag === 'SUP') f.vert = 'superscript';
    if (tag === 'A') {
      f.u = true;
      f.color = f.color ?? '0563C1';
    }
    const st = el.style;
    if (st.fontWeight) f.b = /bold|[6-9]00/.test(st.fontWeight);
    if (st.fontStyle) f.i = st.fontStyle === 'italic' || st.fontStyle === 'oblique';
    const deco = st.textDecorationLine || st.textDecoration;
    if (deco) {
      if (deco.includes('underline')) f.u = true;
      if (deco.includes('line-through')) f.s = true;
      if (deco === 'none') f.u = f.s = false;
    }
    const color = hexColor(st.color);
    if (color) f.color = color;
    const hl = hexColor(st.backgroundColor);
    if (hl && hl !== 'FFFFFF') f.hl = hl;
    const pt = toPt(st.fontSize, f.sz ?? DEFAULT_PT);
    if (pt) f.sz = Math.round(pt * 2) / 2;
    const family = firstFamily(st.fontFamily);
    if (family) f.font = family;
    return f;
  }

  async function imageRun(img) {
    const src = img.getAttribute('src');
    let entry = imageCache.get(src);
    if (!entry) {
      let data;
      try {
        data = await loadImage(src);
      } catch {
        return '';
      }
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/webp': 'png' }[data.type] ?? 'png';
      const path = `media/image${media.length + 1}.${ext}`;
      media.push([`word/${path}`, data.bytes]);
      entry = { id: addRel(`${R}/image`, path), width: data.width || 300, height: data.height || 200 };
      imageCache.set(src, entry);
    }
    // Shown width: the style's px or % of the text width, at most the text width.
    let w = entry.width;
    const sw = img.style.width;
    if (sw.endsWith('%')) w = (parseFloat(sw) / 100) * TEXT_WIDTH_PX;
    else if (sw.endsWith('px')) w = parseFloat(sw);
    w = Math.min(w, TEXT_WIDTH_PX);
    const h = w * (entry.height / entry.width);
    const cx = Math.round(w * EMU_PER_PX);
    const cy = Math.round(h * EMU_PER_PX);
    const id = drawingId++;
    const name = escapeXml(img.getAttribute('alt') || txt`Bild ${id}`);
    return (
      '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="${name}"/>` +
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      `<pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${entry.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    );
  }

  /** Runs for the inline content of an element. */
  async function runs(el, fmt) {
    let x = '';
    for (const n of el.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        const text = n.nodeValue.replace(/[\r\n]+/g, ' ');
        if (text) x += textRun(text, fmt);
      } else if (n.nodeType === Node.ELEMENT_NODE) {
        const tag = n.tagName;
        if (tag === 'BR') x += '<w:r><w:br/></w:r>';
        else if (tag === 'IMG') x += await imageRun(n);
        else if (tag === 'SUP' && n.classList.contains('fn')) {
          const id = footnotes.length + 1;
          footnotes.push([id, n.dataset.note || '']);
          x += `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`;
        } else if ((tag === 'INS' || tag === 'DEL') && n.classList.contains('tc')) {
          const w = tag === 'INS' ? 'ins' : 'del';
          x += `<w:${w} w:id="${revId++}" w:author="${author(n.dataset.by)}" w:date="${wordDate(n.dataset.at)}">${await runs(n, { ...fmtOf(n, fmt), del: tag === 'DEL' })}</w:${w}>`;
        } else if (tag === 'SPAN' && n.dataset.cid && firstMark.has(n.dataset.cid)) {
          const cid = n.dataset.cid;
          if (!commentIds.has(cid)) commentIds.set(cid, commentIds.size);
          const id = commentIds.get(cid);
          if (firstMark.get(cid) === n) x += `<w:commentRangeStart w:id="${id}"/>`;
          x += await runs(n, fmtOf(n, fmt));
          if (lastMark.get(cid) === n) x += `<w:commentRangeEnd w:id="${id}"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;
        }
        else if (tag === 'A' && /^(https?:|mailto:)/i.test(n.getAttribute('href') || '')) {
          const id = addRel(`${R}/hyperlink`, n.getAttribute('href'), true);
          x += `<w:hyperlink r:id="${id}" w:history="1">${await runs(n, fmtOf(n, fmt))}</w:hyperlink>`;
        } else if (/^(P|H1|H2|H3|H4|BLOCKQUOTE)$/.test(tag)) {
          // Paragraphs inside a list item or cell: one paragraph with line breaks.
          x += (x ? '<w:r><w:br/></w:r>' : '') + (await runs(n, fmtOf(n, fmt)));
        } else if (!/^(UL|OL|TABLE|HR)$/.test(tag)) x += await runs(n, fmtOf(n, fmt));
      }
    }
    return x;
  }

  const ALIGN = { left: 'left', start: 'left', center: 'center', right: 'right', end: 'right', justify: 'both' };
  /** <w:pPr>: extra (pStyle, numPr) first, then spacing, indent and alignment – Word wants this order. */
  function paraProps(el, extra = '', ind = null) {
    let x = extra;
    const lh = Number(el.style?.lineHeight);
    const before = el.style?.marginTop ? toPt(el.style.marginTop) : null;
    const after = el.style?.marginBottom ? toPt(el.style.marginBottom) : null;
    if (lh || before !== null || after !== null) {
      x += `<w:spacing${before !== null ? ` w:before="${Math.round(before * 20)}"` : ''}${after !== null ? ` w:after="${Math.round(after * 20)}"` : ''}${lh ? ` w:line="${Math.round((240 * lh) / LINE_FACTOR)}" w:lineRule="auto"` : ''}/>`;
    }
    const indent = el.style?.marginLeft ? parseFloat(el.style.marginLeft) : 0;
    if (ind) x += ind;
    else if (indent && !extra.includes('w:numPr')) x += `<w:ind w:left="${Math.round(indent * 15)}"/>`;
    const jc = ALIGN[el.style?.textAlign];
    if (jc && jc !== 'left') x += `<w:jc w:val="${jc}"/>`;
    return x ? `<w:pPr>${x}</w:pPr>` : '';
  }

  const STYLE = { H1: 'Heading1', H2: 'Heading2', H3: 'Heading3', H4: 'Heading4', BLOCKQUOTE: 'Quote' };
  const styleIdOf = (el) => (el.tagName === 'P' ? (el.classList.contains('title') ? 'Title' : el.classList.contains('subtitle') ? 'Subtitle' : null) : STYLE[el.tagName]);

  async function paragraph(el, fmt, pre = '') {
    const id = styleIdOf(el);
    const style = id ? `<w:pStyle w:val="${id}"/>` : '';
    return `<w:p>${paraProps(el, style + pre)}${await runs(el, fmt)}</w:p>`;
  }

  async function list(el, level, fmt) {
    if (el.classList.contains('checklist')) {
      // Word has no simple checklist: each item starts with a box (☐ or ☒).
      let x = '';
      for (const li of el.children) {
        if (li.tagName !== 'LI') continue;
        const inline = li.cloneNode(true);
        for (const nested of inline.querySelectorAll(':scope > ul, :scope > ol')) nested.remove();
        const box = li.classList.contains('checked') ? '☒' : '☐';
        const props = paraProps(li, '<w:pStyle w:val="ListParagraph"/>', `<w:ind w:left="${360 * (level + 1)}" w:hanging="360"/>`);
        x += `<w:p>${props}${textRun(box + '\t', { font: 'Segoe UI Symbol' })}${await runs(inline, fmtOf(li, li.classList.contains('checked') ? { ...fmt, s: true } : fmt))}</w:p>`;
        for (const nested of li.querySelectorAll(':scope > ul, :scope > ol')) x += await list(nested, level + 1, fmt);
      }
      return x;
    }
    // Every list gets its own numbering, so numbered lists start at 1 (or their start).
    const numId = nums.length + 1;
    const start = Number(el.getAttribute('start')) || 1;
    nums.push([numId, el.tagName === 'OL' ? 1 : 0, start]);
    let x = '';
    for (const li of el.children) {
      if (li.tagName === 'UL' || li.tagName === 'OL') {
        x += await list(li, level + 1, fmt);
        continue;
      }
      // An item's own text is one paragraph; nested lists follow as their own paragraphs.
      const inline = li.cloneNode(true);
      for (const nested of inline.querySelectorAll(':scope > ul, :scope > ol')) nested.remove();
      x += `<w:p>${paraProps(li, `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${Math.min(level, 8)}"/><w:numId w:val="${numId}"/></w:numPr>`)}${await runs(inline, fmtOf(li, fmt))}</w:p>`;
      for (const nested of li.querySelectorAll(':scope > ul, :scope > ol')) x += await list(nested, level + 1, fmt);
    }
    return x;
  }

  async function table(el, fmt) {
    const rows = [...el.querySelectorAll(':scope > tbody > tr, :scope > thead > tr, :scope > tr')];
    const cols = Math.max(...rows.map((tr) => [...tr.children].reduce((n, c) => n + (Number(c.getAttribute('colspan')) || 1), 0)), 1);
    const colW = Math.floor(((TEXT_WIDTH_PX / 96) * 1440) / cols); // twips across the text width
    let x =
      '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/>' +
      '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`).join('') + '</w:tblBorders>' +
      '<w:tblLook w:val="04A0"/></w:tblPr><w:tblGrid>' + `<w:gridCol w:w="${colW}"/>`.repeat(cols) + '</w:tblGrid>';
    for (const tr of rows) {
      x += '<w:tr>';
      for (const cell of tr.children) {
        const span = Number(cell.getAttribute('colspan')) || 1;
        const fill = hexColor(cell.style.backgroundColor);
        x += `<w:tc><w:tcPr><w:tcW w:w="${colW * span}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr>`;
        const cellFmt = fmtOf(cell, fmt);
        const inner = await blocks(cell, cellFmt);
        x += inner || '<w:p/>';
        x += '</w:tc>';
      }
      x += '</w:tr>';
    }
    return x + '</w:tbl><w:p/>';
  }

  // Header and footer parts, referenced from every section.
  let hfRefs = '';
  const hfPart = (kind, text, align) => {
    const runsXml = hfTokens(text).map((t) =>
      t.text !== undefined ? textRun(t.text, {})
      : t.field === 'page' ? '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>'
      : t.field === 'pages' ? '<w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>1</w:t></w:r></w:fldSimple>'
      : t.field === 'title' ? `<w:fldSimple w:instr=" TITLE "><w:r><w:t xml:space="preserve">${escapeXml(title)}</w:t></w:r></w:fldSimple>`
      : textRun(new Date().toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' }), {})).join('');
    const tag = kind === 'header' ? 'hdr' : 'ftr';
    return HEAD + `<w:${tag} xmlns:w="${W}" xmlns:r="${R}"><w:p><w:pPr><w:pStyle w:val="${kind === 'header' ? 'Header' : 'Footer'}"/>${align !== 'left' ? `<w:jc w:val="${align}"/>` : ''}</w:pPr>${runsXml}</w:p></w:${tag}>`;
  };
  const hfFiles = [];
  if (hf?.head.trim()) {
    hfRefs += `<w:headerReference w:type="default" r:id="${addRel(`${R}/header`, 'header1.xml')}"/>`;
    hfFiles.push(['word/header1.xml', hfPart('header', hf.head, hf.headAlign), 'header']);
  }
  if (hf?.foot.trim()) {
    hfRefs += `<w:footerReference w:type="default" r:id="${addRel(`${R}/footer`, 'footer1.xml')}"/>`;
    hfFiles.push(['word/footer1.xml', hfPart('footer', hf.foot, hf.footAlign), 'footer']);
  }
  let sections = 0;
  const sectPr = (cols) => {
    const first = sections++ === 0;
    return `<w:sectPr>${hfRefs}${first ? '' : '<w:type w:val="continuous"/>'}${sectPrXml(page)}${cols > 1 ? `<w:cols w:num="${cols}" w:space="567"/>` : ''}${first && hf?.skipFirst ? '<w:titlePg/>' : ''}</w:sectPr>`;
  };

  /** The table of contents as it is now (Word can update it with its own command later). */
  const tocXml = () => {
    const tw = Math.round((TEXT_WIDTH_PX / 96) * 1440);
    let x = `<w:p><w:pPr><w:pStyle w:val="TOCHeading"/></w:pPr>${textRun(txt('Inhalt'), {})}</w:p>`;
    headings.forEach((h, i) => {
      const pg = extra.tocPages?.[i];
      x += `<w:p><w:pPr><w:pStyle w:val="TOC${h.tagName[1]}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${tw}"/></w:tabs></w:pPr>${textRun(h.textContent.trim(), {})}${pg ? `<w:r><w:tab/></w:r>${textRun(String(pg), {})}` : ''}</w:p>`;
    });
    return x;
  };

  /** Block-level content of `parent`; loose inline content becomes paragraphs. */
  async function blocks(parent, fmt) {
    let x = '';
    let loose = null;
    let since = false; // content since the last section break
    const flushLoose = async () => {
      if (loose) x += `<w:p>${paraProps(parent)}${await runs(loose, fmt)}</w:p>`;
      loose = null;
    };
    for (const n of parent.childNodes) {
      const tag = n.nodeType === Node.ELEMENT_NODE ? n.tagName : '';
      if (tag === 'SECTION' && parent === root) {
        // Columns: a section of their own, between continuous section breaks.
        await flushLoose();
        if (since) x += `<w:p><w:pPr>${sectPr(1)}</w:pPr></w:p>`;
        x += await blocks(n, fmt);
        x += `<w:p><w:pPr>${sectPr(Number(n.className.slice(4)) || 2)}</w:pPr></w:p>`;
        since = false;
        continue;
      }
      if (tag === 'DIV' && n.classList.contains('toc')) {
        await flushLoose();
        x += tocXml();
        since = true;
        continue;
      }
      if (/^(P|H1|H2|H3|H4|BLOCKQUOTE|UL|OL|TABLE|HR)$/.test(tag)) {
        await flushLoose();
        since = true;
        if (tag === 'UL' || tag === 'OL') x += await list(n, 0, fmt);
        else if (tag === 'TABLE') x += await table(n, fmt);
        else if (tag === 'HR') {
          x += n.classList.contains('pagebreak')
            ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
            : '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr></w:pPr></w:p>';
        } else if (tag === 'BLOCKQUOTE' && n.querySelector('p, h1, h2, h3, h4, ul, ol, table')) x += await blocks(n, fmtOf(n, fmt));
        else x += await paragraph(n, fmtOf(n, fmt));
      } else {
        if (!loose) loose = document.createElement('span');
        loose.append(n.cloneNode(true));
        since = true;
      }
    }
    await flushLoose();
    return x;
  }

  const body = await blocks(root, {});
  const docXml =
    HEAD +
    `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
    `<w:body>${body || '<w:p/>'}${sectPr(1)}</w:body></w:document>`;

  // Footnotes, comments and settings (tracking on, footnote separators).
  const parts = [...hfFiles];
  if (footnotes.length) {
    addRel(`${R}/footnotes`, 'footnotes.xml');
    const sep = (type, id, el) => `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${el}/></w:r></w:p></w:footnote>`;
    parts.push(['word/footnotes.xml',
      HEAD + `<w:footnotes xmlns:w="${W}" xmlns:r="${R}">` + sep('separator', -1, 'separator') + sep('continuationSeparator', 0, 'continuationSeparator') +
      footnotes.map(([id, text]) => `<w:footnote w:id="${id}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>${textRun(' ' + text, {})}</w:p></w:footnote>`).join('') +
      '</w:footnotes>', 'footnotes']);
  }
  if (commentIds.size) {
    addRel(`${R}/comments`, 'comments.xml');
    const para = (text, first) => `<w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>${first ? '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>' : ''}${textRun(text, {})}</w:p>`;
    parts.push(['word/comments.xml',
      HEAD + `<w:comments xmlns:w="${W}">` +
      [...commentIds].map(([cid, id]) => {
        const c = comments.find((x) => x.id === cid);
        const name = author(c.by);
        return `<w:comment w:id="${id}" w:author="${name}" w:date="${wordDate(c.at)}" w:initials="${escapeXml(name.charAt(0))}">` +
          para(c.text || '…', true) + c.replies.map((r) => para(`${author(r.by)}: ${r.text}`, false)).join('') + '</w:comment>';
      }).join('') + '</w:comments>', 'comments']);
  }
  addRel(`${R}/settings`, 'settings.xml');
  parts.push(['word/settings.xml',
    HEAD + `<w:settings xmlns:w="${W}">${extra.track ? '<w:trackRevisions/>' : ''}<w:defaultTabStop w:val="709"/>` +
    (footnotes.length ? '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>' : '') +
    '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>', 'settings']);
  const PART_TYPES = {
    header: 'header+xml', footer: 'footer+xml', footnotes: 'footnotes+xml', comments: 'comments+xml', settings: 'settings+xml',
  };

  const docRels =
    HEAD +
    `<Relationships xmlns="${PKG}">` +
    `<Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/>` +
    rels.map(([id, type, target, ext]) => `<Relationship Id="${id}" Type="${type}" Target="${escapeXml(target)}"${ext ? ' TargetMode="External"' : ''}/>`).join('') +
    '</Relationships>';

  const exts = new Set(media.map(([p]) => p.split('.').pop()));
  const types =
    HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    [...exts].map((e) => `<Default Extension="${e}" ContentType="image/${e}"/>`).join('') +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    parts.map(([path, , kind]) => `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${PART_TYPES[kind]}"/>`).join('') +
    '</Types>';

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core =
    HEAD +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${escapeXml(title)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>` +
    '</cp:coreProperties>';

  return writeZip([
    ['[Content_Types].xml', types],
    ['_rels/.rels', HEAD + `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
    ['docProps/core.xml', core],
    ['word/document.xml', docXml],
    ['word/_rels/document.xml.rels', docRels],
    ['word/styles.xml', stylesXml(styles)],
    ['word/numbering.xml', numberingXml(nums)],
    ...parts.map(([path, xml]) => [path, xml]),
    ...media,
  ]);
}

/** Character properties of a paragraph style, with the text's own changes (model.js). */
function styleRpr(styles, key, extra = '') {
  const s = styleOf(styles, key);
  const d = STYLE_DEFAULTS[key];
  let x = '';
  if (s.font) x += `<w:rFonts w:ascii="${escapeXml(s.font)}" w:hAnsi="${escapeXml(s.font)}" w:cs="${escapeXml(s.font)}"/>`;
  if (s.b) x += '<w:b/><w:bCs/>';
  else if (d.b) x += '<w:b w:val="0"/><w:bCs w:val="0"/>';
  if (s.i) x += '<w:i/><w:iCs/>';
  if (s.color.toLowerCase() !== '#000000') x += `<w:color w:val="${s.color.slice(1).toUpperCase()}"/>`;
  x += `<w:sz w:val="${Math.round(s.pt * 2)}"/><w:szCs w:val="${Math.round(s.pt * 2)}"/>`;
  return `<w:rPr>${extra}${x}</w:rPr>`;
}

function stylesXml(styles = null) {
  const para = (id, name, key, pPr, opts = '') =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>${opts}<w:qFormat/>` +
    `<w:pPr>${pPr}</w:pPr>${styleRpr(styles, key)}</w:style>`;
  const heading = (n, space) => para(`Heading${n}`, `heading ${n}`, `h${n}`, `<w:keepNext/><w:spacing w:before="${space}" w:after="80"/><w:outlineLvl w:val="${n - 1}"/>`, '<w:uiPriority w:val="9"/>');
  const p = styleOf(styles, 'p');
  const font = escapeXml(p.font || DEFAULT_FONT);
  const plain = (id, name, pPr, rPr, type = 'paragraph') =>
    `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${type === 'paragraph' ? '<w:basedOn w:val="Normal"/>' : ''}${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:rPr>${rPr}</w:rPr></w:style>`;
  const toc = (n) => plain(`TOC${n}`, `toc ${n}`, `<w:spacing w:after="60"/><w:ind w:left="${(n - 1) * 240}"/>`, '');
  return (
    HEAD +
    `<w:styles xmlns:w="${W}">` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>${p.b ? '<w:b/>' : ''}${p.i ? '<w:i/>' : ''}${p.color !== '#000000' ? `<w:color w:val="${p.color.slice(1).toUpperCase()}"/>` : ''}<w:sz w:val="${p.pt * 2}"/><w:szCs w:val="${p.pt * 2}"/><w:lang w:val="${LOCALE}"/></w:rPr></w:rPrDefault>` +
    '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    para('Title', 'Title', 'title', '<w:spacing w:after="40" w:line="240" w:lineRule="auto"/>') +
    para('Subtitle', 'Subtitle', 'subtitle', '<w:spacing w:after="200"/>') +
    heading(1, 240) + heading(2, 200) + heading(3, 160) + heading(4, 120) +
    `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BBBBBB"/></w:pBdr><w:ind w:left="567"/></w:pPr>${styleRpr(styles, 'blockquote')}</w:style>` +
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="40"/><w:contextualSpacing/></w:pPr></w:style>' +
    plain('Header', 'header', '<w:spacing w:after="0"/>', '<w:color w:val="555555"/><w:sz w:val="18"/><w:szCs w:val="18"/>') +
    plain('Footer', 'footer', '<w:spacing w:after="0"/>', '<w:color w:val="555555"/><w:sz w:val="18"/><w:szCs w:val="18"/>') +
    plain('FootnoteText', 'footnote text', '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/>', '<w:sz w:val="19"/><w:szCs w:val="19"/>') +
    plain('FootnoteReference', 'footnote reference', '', '<w:vertAlign w:val="superscript"/>', 'character') +
    plain('CommentText', 'annotation text', '<w:spacing w:line="240" w:lineRule="auto"/>', '<w:sz w:val="20"/><w:szCs w:val="20"/>') +
    plain('CommentReference', 'annotation reference', '', '<w:sz w:val="16"/><w:szCs w:val="16"/>', 'character') +
    plain('TOCHeading', 'TOC Heading', '<w:keepNext/><w:spacing w:before="240" w:after="120"/>', '<w:b/><w:bCs/><w:sz w:val="26"/><w:szCs w:val="26"/>') +
    toc(1) + toc(2) + toc(3) +
    '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr><w:pPr><w:spacing w:after="0"/></w:pPr></w:style>' +
    '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
    '</w:styles>'
  );
}

function numberingXml(nums) {
  const BULLETS = ['•', '◦', '▪'];
  const NUMFMT = ['decimal', 'lowerLetter', 'lowerRoman'];
  const lvl = (i, ordered) =>
    `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? NUMFMT[i % 3] : 'bullet'}"/>` +
    `<w:lvlText w:val="${ordered ? `%${i + 1}.` : BULLETS[i % 3]}"/><w:lvlJc w:val="left"/>` +
    `<w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr>${ordered ? '' : '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr>'}</w:lvl>`;
  const abstract = (id, ordered) =>
    `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${Array.from({ length: 9 }, (_, i) => lvl(i, ordered)).join('')}</w:abstractNum>`;
  return (
    HEAD +
    `<w:numbering xmlns:w="${W}">` +
    abstract(0, false) + abstract(1, true) +
    nums
      .map(([id, abs, start]) =>
        `<w:num w:numId="${id}"><w:abstractNumId w:val="${abs}"/>` +
        (abs === 1 ? `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride>` : '') +
        '</w:num>')
      .join('') +
    '</w:numbering>'
  );
}

// ---------------------------------------------------------------- read

const HIGHLIGHT = {
  yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF', blue: '0000FF', red: 'FF0000',
  darkBlue: '000080', darkCyan: '008080', darkGreen: '008000', darkMagenta: '800080', darkRed: '800000',
  darkYellow: '808000', darkGray: '808080', lightGray: 'C0C0C0', black: '000000', white: 'FFFFFF',
};

const escHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const on = (el) => !!el && !/^(0|false|none)$/i.test(el.attrs.val ?? '1');

function resolve(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/** A .docx file -> cleaned-up HTML for the editor (pictures as data: URLs). */
export async function readDocx(buffer) {
  const files = await readZip(buffer);
  const text = (path) => {
    const bytes = files.get(path);
    return bytes ? new TextDecoder().decode(bytes) : null;
  };
  // The main part is usually word/document.xml; the package relationships say for sure.
  let mainPath = 'word/document.xml';
  const pkgRels = text('_rels/.rels');
  if (pkgRels) {
    const main = kids(parseXml(pkgRels), 'Relationship').find((r) => r.attrs.Type?.endsWith('/officeDocument'));
    if (main) mainPath = resolve('', main.attrs.Target);
  }
  const docSrc = text(mainPath);
  if (!docSrc) throw new Error(txt('Keine Word-Datei (word/document.xml fehlt)'));
  const body = kid(parseXml(docSrc), 'body');
  // The page format of the (last) section: size, orientation and margins.
  const sect = body && kid(body, 'sectPr');
  const page = pageFromWord(sect && kid(sect, 'pgSz')?.attrs, sect && kid(sect, 'pgMar')?.attrs) ?? normalizePage();
  const TEXT_WIDTH_PX = textWidthPx(page);
  const relsPath = mainPath.replace(/[^/]+$/, (f) => `_rels/${f}.rels`);
  const rels = new Map();
  const relsSrc = text(relsPath);
  if (relsSrc) for (const r of kids(parseXml(relsSrc), 'Relationship')) rels.set(r.attrs.Id, r.attrs);

  // Paragraph styles: id -> name, to find headings and quotes.
  const styleNames = new Map();
  const stylesPath = [...rels.values()].find((r) => r.Type?.endsWith('/styles'));
  const stylesSrc = stylesPath && text(resolve(mainPath, stylesPath.Target));
  if (stylesSrc) for (const s of kids(parseXml(stylesSrc), 'style')) styleNames.set(s.attrs.styleId, (kid(s, 'name')?.attrs.val || '').toLowerCase());

  // Numbering: numId -> abstract levels -> bullet or not.
  const numbering = new Map();
  const numRel = [...rels.values()].find((r) => r.Type?.endsWith('/numbering'));
  const numSrc = numRel && text(resolve(mainPath, numRel.Target));
  if (numSrc) {
    const root = parseXml(numSrc);
    const abstracts = new Map(kids(root, 'abstractNum').map((a) => [a.attrs.abstractNumId, a]));
    for (const n of kids(root, 'num')) {
      const abs = abstracts.get(kid(n, 'abstractNumId')?.attrs.val);
      const levels = new Map(kids(abs, 'lvl').map((l) => [Number(l.attrs.ilvl), kid(l, 'numFmt')?.attrs.val ?? 'decimal']));
      numbering.set(n.attrs.numId, levels);
    }
  }

  const partOf = (type) => {
    const rel = [...rels.values()].find((r) => r.Type?.endsWith(type));
    const src = rel && text(resolve(mainPath, rel.Target));
    return src ? parseXml(src) : null;
  };
  /** Plain text of the paragraphs in an element (for footnotes and comments). */
  const plainText = (el) => kids(el, 'p').map((p) => textOf(p).trim()).filter(Boolean).join('\n');
  function textOf(el) {
    let t = '';
    for (const c of el.children ?? []) {
      if (c.name === 't' || c.name === 'delText') t += c.text;
      else if (c.name === 'tab') t += ' ';
      else if (c.name === 'br') t += ' ';
      else if (c.name !== 'footnoteRef' && c.name !== 'annotationRef') t += textOf(c);
    }
    return t;
  }

  // Footnotes and comments.
  const footnoteText = new Map();
  for (const f of kids(partOf('/footnotes'), 'footnote')) if (!f.attrs.type || f.attrs.type === 'normal') footnoteText.set(f.attrs.id, plainText(f));
  const comments = [];
  const commentMap = new Map(); // Word id -> our id
  for (const c of kids(partOf('/comments'), 'comment')) {
    const id = newCommentId() + comments.length.toString(36);
    commentMap.set(c.attrs.id, id);
    const at = c.attrs.date && !Number.isNaN(new Date(c.attrs.date).getTime()) ? new Date(c.attrs.date).toISOString() : '';
    comments.push({ id, by: c.attrs.author || '', at, text: plainText(c), replies: [] });
  }
  const openComments = [];
  const settings = partOf('/settings');
  const track = !!(settings && kid(settings, 'trackRevisions'));

  // Header and footer of the (last) section: their text, with page numbers as placeholders.
  function hfText(el) {
    let out = '';
    let field = null; // inside a complex field: what it shows
    const walk = (node) => {
      for (const c of node.children ?? []) {
        if (c.name === 'fldSimple') {
          const instr = (c.attrs.instr || '').trim().split(/\s+/)[0].toUpperCase();
          out += instr === 'PAGE' ? txt('{Seite}') : instr === 'NUMPAGES' ? txt('{Seiten}') : instr === 'TITLE' ? txt('{Titel}') : textOf(c);
        } else if (c.name === 'fldChar') {
          if (c.attrs.fldCharType === 'begin') field = { instr: '', shown: false };
          else if (c.attrs.fldCharType === 'separate' && field) {
            const instr = field.instr.trim().split(/\s+/)[0].toUpperCase();
            if (instr === 'PAGE') out += txt('{Seite}');
            else if (instr === 'NUMPAGES') out += txt('{Seiten}');
            else if (instr === 'TITLE') out += txt('{Titel}');
            else field.shown = true;
            field.sep = true;
          } else if (c.attrs.fldCharType === 'end') field = null;
        } else if (c.name === 'instrText' && field) field.instr += c.text;
        else if (c.name === 't') {
          if (!field || (field.sep && field.shown)) out += c.text;
        } else if (c.name === 'tab') out += ' ';
        else walk(c);
      }
    };
    for (const p of kids(el, 'p')) {
      if (out) out += ' ';
      walk(p);
    }
    return out.replace(/\s+/g, ' ').trim();
  }
  let hf = null;
  if (sect) {
    const part = (kind, type) => {
      const ref = kids(sect, `${kind}Reference`).find((r) => r.attrs.type === type);
      const rel = ref && rels.get(ref.attrs.id);
      const src = rel && text(resolve(mainPath, rel.Target));
      return src ? parseXml(src) : null;
    };
    const head = part('header', 'default');
    const foot = part('footer', 'default');
    const alignOf = (x) => ({ center: 'center', right: 'right', end: 'right' })[kid(kid(kids(x, 'p')[0], 'pPr'), 'jc')?.attrs.val] ?? 'left';
    hf = normalizeHf({
      head: head ? hfText(head) : '',
      foot: foot ? hfText(foot) : '',
      headAlign: head ? alignOf(head) : 'center',
      footAlign: foot ? alignOf(foot) : 'center',
      // "Not on the first page" is a setting of the first section.
      skipFirst: !!kid(findDeep(body, 'sectPr') ?? sect, 'titlePg'),
    });
  }

  const imageData = (rid) => {
    const rel = rels.get(rid);
    if (!rel) return null;
    const path = resolve(mainPath, rel.Target);
    const bytes = files.get(path);
    if (!bytes) return null;
    const ext = path.split('.').pop().toLowerCase();
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext];
    if (!type) return null; // emf/wmf and the like can't be shown in a browser
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${type};base64,${btoa(bin)}`;
  };

  /** Character formatting of a run as CSS. */
  function runCss(rPr) {
    if (!rPr) return { css: '', tags: [] };
    const css = [];
    const tags = [];
    if (on(kid(rPr, 'b'))) tags.push('b');
    if (on(kid(rPr, 'i'))) tags.push('i');
    const u = kid(rPr, 'u');
    if (u && u.attrs.val !== 'none') tags.push('u');
    if (on(kid(rPr, 'strike')) || on(kid(rPr, 'dstrike'))) tags.push('s');
    const va = kid(rPr, 'vertAlign')?.attrs.val;
    if (va === 'superscript') tags.push('sup');
    if (va === 'subscript') tags.push('sub');
    const color = kid(rPr, 'color')?.attrs.val;
    if (color && /^[0-9a-f]{6}$/i.test(color) && color.toUpperCase() !== '000000') css.push(`color: #${color.toLowerCase()}`);
    const hl = kid(rPr, 'highlight')?.attrs.val;
    const shd = kid(rPr, 'shd')?.attrs.fill;
    const bg = HIGHLIGHT[hl] ?? (shd && /^[0-9a-f]{6}$/i.test(shd) && shd.toUpperCase() !== 'FFFFFF' ? shd : null);
    if (bg) css.push(`background-color: #${bg.toLowerCase()}`);
    const sz = Number(kid(rPr, 'sz')?.attrs.val);
    if (sz && sz / 2 !== DEFAULT_PT) css.push(`font-size: ${sz / 2}pt`);
    const fonts = kid(rPr, 'rFonts');
    const font = fonts?.attrs.ascii || fonts?.attrs.hAnsi;
    if (font && font !== DEFAULT_FONT && /^[\w .\-]{1,40}$/.test(font)) css.push(`font-family: ${font}`);
    return { css: css.join('; '), tags };
  }

  const wrap = (html, { css, tags }) => {
    let out = html;
    for (const t of tags) out = `<${t}>${out}</${t}>`;
    return css ? `<span style="${css}">${out}</span>` : out;
  };

  let pageBreakAfter = false;
  let tocPlaced = false;
  /** Inline HTML of a paragraph's runs, links and pictures. */
  function inline(el) {
    let html = '';
    for (const c of el.children) {
      if (c.name === 'commentRangeStart') {
        const id = commentMap.get(c.attrs.id);
        if (id) openComments.push(id);
      } else if (c.name === 'commentRangeEnd') {
        const i = openComments.indexOf(commentMap.get(c.attrs.id));
        if (i >= 0) openComments.splice(i, 1);
      } else if (c.name === 'ins' || c.name === 'del') {
        const inner = inline(c);
        const at = c.attrs.date && !Number.isNaN(new Date(c.attrs.date).getTime()) ? ` data-at="${new Date(c.attrs.date).toISOString().replace(/\.\d+Z$/, 'Z')}"` : '';
        if (inner) html += `<${c.name} class="tc" data-by="${escHtml(c.attrs.author || '')}"${at}>${inner}</${c.name}>`;
      } else if (c.name === 'r') {
        let t = '';
        for (const part of c.children) {
          if (part.name === 't' || part.name === 'delText') t += escHtml(part.text);
          else if (part.name === 'footnoteReference') {
            const note = footnoteText.get(part.attrs.id);
            if (note !== undefined) t += `<sup class="fn" contenteditable="false" data-note="${escHtml(note)}">1</sup>`;
          }
          else if (part.name === 'tab') t += ' ';
          else if (part.name === 'br') {
            if (part.attrs.type === 'page') pageBreakAfter = true;
            else t += '<br>';
          } else if (part.name === 'drawing' || part.name === 'pict') {
            const blip = findDeep(part, 'blip') ?? findDeep(part, 'imagedata');
            const rid = blip?.attrs.embed ?? blip?.attrs.id;
            const src = rid && imageData(rid);
            const ext = findDeep(part, 'extent');
            const widthPx = ext ? Math.round(Number(ext.attrs.cx) / EMU_PER_PX) : 0;
            if (src) t += `<img src="${src}"${widthPx ? ` style="width: ${Math.min(100, Math.round((widthPx / TEXT_WIDTH_PX) * 100))}%"` : ''}>`;
          }
        }
        if (t) {
          let piece = wrap(t, runCss(kid(c, 'rPr')));
          for (const id of openComments) piece = `<span class="cmt" data-cid="${id}">${piece}</span>`;
          html += piece;
        }
      } else if (c.name === 'hyperlink') {
        const rel = rels.get(c.attrs.id);
        const inner = inline(c);
        html += rel?.TargetMode === 'External' && /^(https?:|mailto:)/i.test(rel.Target) ? `<a href="${escHtml(rel.Target)}">${inner}</a>` : inner;
      } else if (c.name === 'smartTag' || c.name === 'sdt' || c.name === 'sdtContent' || c.name === 'fldSimple') {
        html += inline(c);
      }
    }
    return html;
  }

  function findDeep(el, name) {
    for (const c of el.children) {
      if (c.name === name) return c;
      const f = findDeep(c, name);
      if (f) return f;
    }
    return null;
  }

  const ALIGN = { center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify' };

  /** Block HTML for the children of body or a table cell. */
  /** Paragraph CSS: alignment, line spacing, space before and after. */
  function paraCss(pPr) {
    const css = [];
    const align = ALIGN[kid(pPr, 'jc')?.attrs.val];
    if (align) css.push(`text-align: ${align}`);
    const sp = kid(pPr, 'spacing')?.attrs;
    if (sp) {
      const line = Number(sp.line);
      if (line && (!sp.lineRule || sp.lineRule === 'auto')) {
        const lh = Math.round(Math.min(5, Math.max(0.8, (line / 240) * LINE_FACTOR)) * 1000) / 1000;
        if (Math.abs(lh - 1.38) > 0.02) css.push(`line-height: ${lh}`);
      }
      for (const [k, prop] of [['before', 'margin-top'], ['after', 'margin-bottom']]) {
        const v = Number(sp[k]);
        if (sp[k] !== undefined && Number.isFinite(v) && v >= 0 && v <= 2880 && !sp[`${k}Autospacing`]) css.push(`${prop}: ${Math.round(v / 2) / 10}pt`);
      }
    }
    return css.length ? ` style="${css.join('; ')}"` : '';
  }

  function blocks(parent) {
    const out = [];
    const listStack = []; // [{ tag, level }]
    let inCheck = false;
    let sectStart = 0;
    const closeCheck = () => {
      if (inCheck) out.push('</ul>');
      inCheck = false;
    };
    const closeNumbered = () => {
      while (listStack.length) out.push(`</li></${listStack.pop().tag}>`);
    };
    const closeLists = (level = -1) => {
      if (level < 0) closeCheck();
      while (listStack.length && listStack[listStack.length - 1].level > level) out.push(`</li></${listStack.pop().tag}>`);
    };
    /** At the end of a section with columns, its paragraphs go into a <section>. */
    const endSection = (sectPr) => {
      if (parent !== body || !sectPr) return;
      const cols = Number(kid(sectPr, 'cols')?.attrs.num) || 1;
      closeLists();
      if (cols > 1 && out.length > sectStart) out.splice(sectStart, out.length - sectStart, `<section class="cols${Math.min(3, cols)}">${out.slice(sectStart).join('')}</section>`);
      sectStart = out.length;
    };
    for (const el of parent.children) {
      if (el.name === 'sdt') {
        const content = kid(el, 'sdtContent');
        if (content) out.push(blocks(content));
        continue;
      }
      if (el.name === 'tbl') {
        closeLists();
        out.push(tableHtml(el));
        continue;
      }
      if (el.name !== 'p') continue;
      pageBreakAfter = false;
      const pPr = kid(el, 'pPr');
      const styleName = styleNames.get(kid(pPr, 'pStyle')?.attrs.val) ?? '';
      const css = paraCss(pPr);
      let content = inline(el) || '<br>';
      const sectPr = kid(pPr, 'sectPr');
      if (sectPr && content === '<br>') {
        endSection(sectPr);
        continue;
      }
      // "☐ Milch": an item of a checklist.
      const box = textOf(el).trim().charAt(0);
      if (/[☐☒☑]/.test(box) && !kid(pPr, 'numPr')) {
        closeNumbered();
        if (!inCheck) out.push('<ul class="checklist">');
        inCheck = true;
        content = content.replace(/[☐☒☑](\s|&nbsp;)?/, '').replace(/<span[^>]*><\/span>/g, '');
        if (box !== '☐') content = content.replace(/<\/?s>/g, ''); // ticked items are struck through anyway
        content ||= '<br>';
        out.push(`<li${box === '☐' ? '' : ' class="checked"'}${css}>${content}</li>`);
        endSection(sectPr);
        continue;
      }
      closeCheck();
      const numPr = kid(pPr, 'numPr');
      const numId = kid(numPr, 'numId')?.attrs.val;
      if (numPr && numId && numId !== '0') {
        const level = Number(kid(numPr, 'ilvl')?.attrs.val ?? 0);
        const tag = numbering.get(numId)?.get(level) === 'bullet' ? 'ul' : 'ol';
        const top = listStack[listStack.length - 1];
        if (top && top.level === level && top.tag === tag) out.push('</li>');
        else if (top && top.level >= level) {
          closeLists(level);
          const now = listStack[listStack.length - 1];
          if (now && now.level === level && now.tag === tag) out.push('</li>');
          else {
            if (now && now.level === level) out.push(`</li></${listStack.pop().tag}>`);
            out.push(`<${tag}>`);
            listStack.push({ tag, level });
          }
        } else {
          out.push(`<${tag}>`);
          listStack.push({ tag, level });
        }
        out.push(`<li${css}>${content}`);
      } else {
        closeLists();
        let tag = 'p';
        let cls = '';
        const m = styleName.match(/^heading (\d)$/);
        if (m) tag = `h${Math.min(4, Number(m[1]))}`;
        else if (styleName === 'title') cls = ' class="title"';
        else if (styleName === 'subtitle') cls = ' class="subtitle"';
        else if (/quote/.test(styleName)) tag = 'blockquote';
        else if (/^toc /.test(styleName) || styleName === 'toc heading') {
          // A table of contents: ours goes in its place and fills itself from the headings.
          if (!tocPlaced && parent === body) {
            closeLists();
            out.push('<div class="toc"></div>');
          }
          tocPlaced = true;
          continue;
        }
        // A paragraph that only holds a page break is just the break.
        if (!(pageBreakAfter && content === '<br>')) out.push(`<${tag}${cls}${css}>${content}</${tag}>`);
      }
      if (pageBreakAfter) {
        closeLists();
        out.push('<hr class="pagebreak">');
      }
      endSection(sectPr);
    }
    closeLists();
    if (parent === body) endSection(kid(body, 'sectPr'));
    return out.join('');
  }

  function tableHtml(tbl) {
    let html = '<table><tbody>';
    for (const tr of kids(tbl, 'tr')) {
      html += '<tr>';
      for (const tc of kids(tr, 'tc')) {
        const span = Number(kid(kid(tc, 'tcPr'), 'gridSpan')?.attrs.val) || 1;
        const fill = kid(kid(tc, 'tcPr'), 'shd')?.attrs.fill;
        const bg = fill && /^[0-9a-f]{6}$/i.test(fill) && fill.toUpperCase() !== 'FFFFFF' ? ` style="background-color: #${fill.toLowerCase()}"` : '';
        // A cell with one paragraph keeps just its text; several stay paragraphs.
        const paras = kids(tc, 'p');
        const inner = paras.length === 1 && !kid(tc, 'tbl') ? inline(paras[0]) : blocks(tc);
        html += `<td${span > 1 ? ` colspan="${span}"` : ''}${bg}>${inner || '<br>'}</td>`;
      }
      html += '</tr>';
    }
    return html + '</tbody></table>';
  }

  const html = blocks(body);
  const used = new Set([...html.matchAll(/data-cid="(c[a-z0-9]+)"/g)].map((x) => x[1]));
  return { html, page, hf, comments: normalizeComments(comments.filter((c) => used.has(c.id))), track };
}
