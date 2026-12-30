/**
 * .xlsx reading and writing with cell styles, without libraries: an .xlsx file is a ZIP of XML parts.
 * Fonts (incl. name and size), fills, alignment and borders map to our CellStyle; anything we
 * don't model (vertical alignment, …) is kept in `xs` and written back unchanged.
 * `xs` uses the same shape ExcelJS did ({ font: { name, size }, alignment: { vertical }, … }),
 * so tables imported before keep their extra formatting.
 */
import { txt } from '../../shared/lang.js';
import { FError, shiftFormula, tokenize } from './engine/formula.js';
import { Workbook, Sheet, isFormula, parseLiteral } from './engine/workbook.js';
import { cellKey, parseAddr, parseKey, colToName } from './engine/refs.js';
import { readZip, writeZip } from './zip.js';
import { isDateFormat } from './numfmt.js';

// ---------------------------------------------------------------- colors

const THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'];
// Excel's legacy indexed palette (indexes 8–63; 0–7 repeat the first eight).
const INDEXED = (
  '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 ' +
  '9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF ' +
  '00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 ' +
  '003366 339966 003300 333300 993300 993366 333399 333333'
).split(' ');

function applyTint(hex, tint) {
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(...rgb);
  const min = Math.min(...rgb);
  let l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d) {
    const [r, g, b] = rgb;
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r1, g1, b1].map((v) => Math.round(Math.min(1, Math.max(0, v + m)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function fromXColor(c) {
  if (!c) return undefined;
  let hex;
  if (c.argb) hex = c.argb.length === 8 ? c.argb.slice(2) : c.argb;
  else if (c.theme !== undefined) hex = THEME[c.theme];
  else if (c.indexed !== undefined) hex = c.indexed < 8 ? INDEXED[c.indexed] : INDEXED[c.indexed - 8];
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  if (c.tint) hex = applyTint(hex, c.tint);
  return '#' + hex.toLowerCase();
}

const toXColor = (hex) => ({ argb: 'FF' + hex.slice(1).toUpperCase() });

// ---------------------------------------------------------------- styles

export function fromExcelStyle(st) {
  if (!st || !Object.keys(st).length) return {};
  const style = {};
  const f = st.font;
  if (f?.bold) style.b = true;
  if (f?.italic) style.i = true;
  if (f?.underline) style.u = true;
  if (f?.strike) style.s = true;
  const fc = f?.color;
  // Theme color 1 (dark 1, black) is Excel's automatic text color.
  if (fc && !(fc.theme === 1 && !fc.tint)) {
    const color = fromXColor(fc);
    if (color && color !== '#000000') style.color = color;
  }
  // Font name and size, unless they are Excel's defaults (Calibri 11 / theme font).
  let rest = st;
  if (f && (f.name || f.size)) {
    const font = { ...f };
    if (f.name && !f.scheme && f.name !== 'Calibri' && /^[\w .\-]{1,40}$/.test(f.name)) {
      style.font = f.name;
      delete font.name;
      delete font.family;
    }
    const size = Number(f.size);
    if (size && size !== 11 && size >= 6 && size <= 72) {
      style.sz = size;
      delete font.size;
    }
    rest = { ...st, font };
  }
  const fill = st.fill;
  if (fill?.type === 'pattern' && fill.pattern === 'solid') {
    const color = fromXColor(fill.fgColor);
    if (color) style.fill = color;
  }
  const h = st.alignment?.horizontal;
  if (h === 'left' || h === 'center' || h === 'right') style.align = h;
  else if (h === 'centerContinuous') style.align = 'center';
  const va = st.alignment?.vertical;
  if (va === 'top' || va === 'middle') style.va = va;
  if (st.alignment?.wrapText) style.wrap = true;
  if (st.alignment && (va || st.alignment.wrapText)) {
    const alignment = { ...st.alignment };
    delete alignment.vertical;
    delete alignment.wrapText;
    rest = { ...rest, alignment };
    if (!Object.keys(alignment).length) delete rest.alignment;
  }
  const border = {};
  for (const [side, key] of [['top', 't'], ['right', 'r'], ['bottom', 'b'], ['left', 'l']]) {
    const b = st.border?.[side];
    if (b?.style) border[key] = fromXColor(b.color) ?? '#000000';
  }
  if (Object.keys(border).length) style.border = border;

  const { numFmt: _numFmt, ...extra } = rest;
  return {
    style: Object.keys(style).length ? style : undefined,
    xs: Object.keys(extra).length ? (JSON.parse(JSON.stringify(extra))) : undefined,
  };
}

export function toExcelStyle(cell) {
  const base = (cell.xs ? JSON.parse(JSON.stringify(cell.xs)) : {});
  const st = cell.style ?? {};
  const font = { ...(base.font ?? {}) };
  delete font.bold;
  delete font.italic;
  delete font.underline;
  delete font.strike;
  delete font.color;
  if (st.b) font.bold = true;
  if (st.i) font.italic = true;
  if (st.u) font.underline = true;
  if (st.s) font.strike = true;
  if (st.color) font.color = toXColor(st.color);
  if (st.font) {
    font.name = st.font;
    delete font.scheme; // a scheme would make Excel use the theme font instead
    delete font.family;
  }
  if (st.sz) font.size = st.sz;
  const out = { ...base };
  if (Object.keys(font).length) out.font = font;
  else delete out.font;
  if (st.fill) out.fill = { type: 'pattern', pattern: 'solid', fgColor: toXColor(st.fill) };
  else delete out.fill;
  const alignment = { ...(base.alignment ?? {}) };
  if (st.align) alignment.horizontal = st.align;
  else delete alignment.horizontal;
  // Tables imported before wrap/vertical alignment were editable keep them in xs.
  if (st.va) alignment.vertical = st.va;
  if (st.wrap) alignment.wrapText = true;
  if (Object.keys(alignment).length) out.alignment = alignment;
  else delete out.alignment;
  const border = {};
  for (const [side, key] of [['top', 't'], ['right', 'r'], ['bottom', 'b'], ['left', 'l']]) {
    const color = st.border?.[key];
    if (color) border[side] = { style: base.border?.[side]?.style ?? 'thin', color: toXColor(color) };
  }
  if (Object.keys(border).length) out.border = border;
  else delete out.border;
  if (cell.fmt) out.numFmt = cell.fmt;
  return Object.keys(out).length ? out : undefined;
}


// ---------------------------------------------------------------- XML

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m,
  );

// eslint-disable-next-line no-control-regex
const escapeXml = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`);

const localName = (n) => n.slice(n.indexOf(':') + 1);

/** A tiny XML parser: elements become { name, attrs, children, text } with namespace prefixes dropped. */
function parseXml(src) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<[?!][^>]*>|<(\/?)([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[6] !== undefined) top.text += unescapeXml(m[6]);
    else if (m[3] !== undefined) {
      if (m[2]) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const el = { name: localName(m[3]), attrs: {}, children: [], text: '' };
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) el.attrs[localName(a[1])] = unescapeXml(a[3] ?? a[4]);
      top.children.push(el);
      if (!m[5]) stack.push(el);
    }
  }
  return root.children[0];
}

const kid = (el, name) => el?.children.find((c) => c.name === name);
const kids = (el, name) => el?.children.filter((c) => c.name === name) ?? [];
const flag = (el) => !!el && !/^(0|false)$/i.test(el.attrs.val ?? '1');
const attrNum = (v) => (v === undefined ? undefined : Number(v));

// Shared with the Word reader (texts/js/docx.js).
export { parseXml, kid, kids, flag, escapeXml };

// ---------------------------------------------------------------- read

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

/** Built-in number formats (ids without a <numFmt> entry). Id 14 is the system short date: German style here. */
const BUILTIN_FORMATS = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00',
  12: '# ?/?', 13: '# ??/??', 14: txt('dd\\.mm\\.yyyy'), 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy',
  18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: txt('dd\\.mm\\.yyyy h:mm'),
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@',
};

function textRaw(s) {
  // Keep text text, even if it looks like a number or formula.
  return s.startsWith('=') || s.startsWith("'") || typeof parseLiteral(s) !== 'string' ? "'" + s : s;
}

/** Text of a <si> or <is>: plain <t>, or rich-text runs <r><t>; phonetic hints (<rPh>) are skipped. */
const richText = (el) => (el ? el.children.map((c) => (c.name === 't' ? c.text : c.name === 'r' ? kid(c, 't')?.text ?? '' : '')).join('') : '');

function readColor(el) {
  if (!el || el.attrs.auto === '1') return undefined;
  const c = {};
  if (el.attrs.rgb) c.argb = el.attrs.rgb.toUpperCase();
  else if (el.attrs.theme !== undefined) c.theme = Number(el.attrs.theme);
  else if (el.attrs.indexed !== undefined) c.indexed = Number(el.attrs.indexed);
  else return undefined;
  if (el.attrs.tint) c.tint = Number(el.attrs.tint);
  return c;
}

/** Cell formats from styles.xml, as ExcelJS-style objects plus the number format code. */
function readStyles(root) {
  const fmts = { ...BUILTIN_FORMATS };
  for (const f of kids(kid(root, 'numFmts'), 'numFmt')) fmts[f.attrs.numFmtId] = f.attrs.formatCode;

  const fonts = kids(kid(root, 'fonts'), 'font').map((f) => {
    const font = {};
    if (flag(kid(f, 'b'))) font.bold = true;
    if (flag(kid(f, 'i'))) font.italic = true;
    if (flag(kid(f, 'strike'))) font.strike = true;
    if (flag(kid(f, 'outline'))) font.outline = true;
    const u = kid(f, 'u');
    if (u && u.attrs.val !== 'none') font.underline = !u.attrs.val || u.attrs.val === 'single' ? true : u.attrs.val;
    const va = kid(f, 'vertAlign')?.attrs.val;
    if (va && va !== 'baseline') font.vertAlign = va;
    const size = attrNum(kid(f, 'sz')?.attrs.val);
    if (size) font.size = size;
    const color = readColor(kid(f, 'color'));
    if (color) font.color = color;
    const name = kid(f, 'name')?.attrs.val;
    if (name) font.name = name;
    const family = attrNum(kid(f, 'family')?.attrs.val);
    if (family) font.family = family;
    const scheme = kid(f, 'scheme')?.attrs.val;
    if (scheme) font.scheme = scheme;
    const charset = attrNum(kid(f, 'charset')?.attrs.val);
    if (charset) font.charset = charset;
    return font;
  });

  const fills = kids(kid(root, 'fills'), 'fill').map((f) => {
    const p = kid(f, 'patternFill');
    if (!p || !p.attrs.patternType || p.attrs.patternType === 'none') return undefined;
    const fill = { type: 'pattern', pattern: p.attrs.patternType };
    const fg = readColor(kid(p, 'fgColor'));
    const bg = readColor(kid(p, 'bgColor'));
    if (fg) fill.fgColor = fg;
    if (bg) fill.bgColor = bg;
    return fill;
  });

  const borders = kids(kid(root, 'borders'), 'border').map((b) => {
    const border = {};
    for (const side of ['left', 'right', 'top', 'bottom', 'diagonal']) {
      const s = kid(b, side);
      if (!s?.attrs.style || s.attrs.style === 'none') continue;
      border[side] = { style: s.attrs.style };
      const color = readColor(kid(s, 'color'));
      if (color) border[side].color = color;
      if (side === 'diagonal') {
        if (b.attrs.diagonalUp === '1') border.diagonal.up = true;
        if (b.attrs.diagonalDown === '1') border.diagonal.down = true;
      }
    }
    return Object.keys(border).length ? border : undefined;
  });

  return kids(kid(root, 'cellXfs'), 'xf').map((xf) => {
    const a = xf.attrs;
    const style = {};
    // Font 0 is the workbook's default font: nothing worth keeping.
    if (Number(a.fontId) > 0 && fonts[a.fontId] && Object.keys(fonts[a.fontId]).length) style.font = fonts[a.fontId];
    if (fills[a.fillId]) style.fill = fills[a.fillId];
    if (borders[a.borderId]) style.border = borders[a.borderId];
    const al = kid(xf, 'alignment');
    if (al) {
      const alignment = {};
      const x = al.attrs;
      if (x.horizontal && x.horizontal !== 'general') alignment.horizontal = x.horizontal;
      if (x.vertical) alignment.vertical = x.vertical === 'center' ? 'middle' : x.vertical;
      if (flag({ attrs: { val: x.wrapText ?? '0' } })) alignment.wrapText = true;
      if (flag({ attrs: { val: x.shrinkToFit ?? '0' } })) alignment.shrinkToFit = true;
      if (Number(x.indent)) alignment.indent = Number(x.indent);
      if (Number(x.textRotation)) alignment.textRotation = x.textRotation === '255' ? 'vertical' : Number(x.textRotation);
      if (x.readingOrder === '1' || x.readingOrder === '2') alignment.readingOrder = x.readingOrder === '1' ? 'ltr' : 'rtl';
      if (Object.keys(alignment).length) style.alignment = alignment;
    }
    const pr = kid(xf, 'protection');
    if (pr) {
      const protection = {};
      if (pr.attrs.locked !== undefined) protection.locked = flag({ attrs: { val: pr.attrs.locked } });
      if (pr.attrs.hidden !== undefined) protection.hidden = flag({ attrs: { val: pr.attrs.hidden } });
      if (Object.keys(protection).length) style.protection = protection;
    }
    const code = fmts[a.numFmtId ?? 0];
    return { style, numFmt: code && code !== 'General' ? code : undefined };
  });
}

/** Resolve a relationship target relative to the part that references it. */
function resolvePath(from, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = from.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}


const parseRangeRef = (ref) => {
  const [a, b] = String(ref).split(' ')[0].replace(/\$/g, '').split(':');
  const p = parseAddr(a ?? '');
  const q = b ? parseAddr(b) : p;
  return p && q ? { r1: Math.min(p.r, q.r), c1: Math.min(p.c, q.c), r2: Math.max(p.r, q.r), c2: Math.max(p.c, q.c) } : null;
};
const rangeRef = (rc) => colToName(rc.c1) + (rc.r1 + 1) + (rc.r1 === rc.r2 && rc.c1 === rc.c2 ? '' : ':' + colToName(rc.c2) + (rc.r2 + 1));
/** The first range of an sqref ("A1:B5 D1:D5"), as A1 text. */
const sqrefFirst = (sq) => {
  const rc = parseRangeRef(sq ?? '');
  return rc ? rangeRef(rc) : null;
};
const hexOf = (el) => (el ? fromXColor(readColor(el)) : undefined);

/** Differential formats (used by conditional formatting) as our cell styles. */
function readDxfs(root) {
  return kids(kid(root, 'dxfs'), 'dxf').map((d) => {
    const st = {};
    const font = kid(d, 'font');
    if (font) {
      if (flag(kid(font, 'b'))) st.b = true;
      if (flag(kid(font, 'i'))) st.i = true;
      if (flag(kid(font, 'strike'))) st.s = true;
      const color = hexOf(kid(font, 'color'));
      if (color) st.color = color;
    }
    const pf = kid(kid(d, 'fill'), 'patternFill');
    const fill = hexOf(kid(pf, 'bgColor')) ?? hexOf(kid(pf, 'fgColor'));
    if (fill) st.fill = fill;
    return st;
  });
}

const CELL_IS = { greaterThan: 'gt', lessThan: 'lt', greaterThanOrEqual: 'ge', lessThanOrEqual: 'le', equal: 'eq', notEqual: 'ne', between: 'between' };
/** A value in a conditional format's formula: number, "text", or a formula. */
const cfValue = (text) => {
  if (text === undefined) return undefined;
  const t = text.trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) return t;
  const m = /^"((?:[^"]|"")*)"$/.exec(t);
  if (m) return m[1].replace(/""/g, '"');
  return '=' + t;
};

/** Merges, frozen panes, groups, notes, dropdown lists, the filter and conditional formats of a worksheet. */
function readSheetExtras(ws, sheet, rowLevels, colLevels, path, relsOf, xml, dxfs) {
  for (const m of kids(kid(ws, 'mergeCells'), 'mergeCell')) {
    const rc = parseRangeRef(m.attrs.ref ?? '');
    if (rc && (rc.r2 > rc.r1 || rc.c2 > rc.c1)) sheet.merges.push(rc);
  }
  const pane = kid(kid(kid(ws, 'sheetViews'), 'sheetView'), 'pane');
  if (pane && (pane.attrs.state === 'frozen' || pane.attrs.state === 'frozenSplit')) {
    const fr = Math.round(Number(pane.attrs.ySplit) || 0);
    const fc = Math.round(Number(pane.attrs.xSplit) || 0);
    if (fr || fc) sheet.freeze = { r: Math.min(fr, 200), c: Math.min(fc, 50) };
  }
  // Runs of rows/columns with an outline level become groups.
  const runs = (levels, axis, hidden) => {
    const idx = [...levels.keys()].sort((a, b) => a - b);
    let start = null;
    let prev = null;
    const flush = () => {
      if (start === null) return;
      let collapsed = true;
      for (let i = start; i <= prev; i++) if (!hidden.has(i)) collapsed = false;
      sheet.groups.push({ axis, start, end: prev, collapsed });
    };
    for (const i of idx) {
      if (prev !== null && i === prev + 1) prev = i;
      else {
        flush();
        start = prev = i;
      }
    }
    flush();
  };
  runs(rowLevels, 'row', sheet.hiddenRows);
  runs(colLevels, 'col', sheet.hiddenCols);

  for (const dv of kids(kid(ws, 'dataValidations'), 'dataValidation')) {
    if (dv.attrs.type !== 'list') continue;
    const ref = sqrefFirst(dv.attrs.sqref);
    const f = kid(dv, 'formula1')?.text?.trim();
    if (!ref || !f) continue;
    const m = /^"((?:[^"]|"")*)"$/.exec(f);
    if (m) sheet.dv.push({ ref, list: m[1].replace(/""/g, '"').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 500) });
    else if (/^(?:(?:'(?:[^']|'')+'|[^!]+)!)?\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?$/.test(f)) sheet.dv.push({ ref, src: f.replace(/\$/g, '') });
  }

  const af = kid(ws, 'autoFilter');
  const afRange = af && parseRangeRef(af.attrs.ref ?? '');
  if (afRange) sheet.filter = { ref: rangeRef({ ...afRange, r2: afRange.r1 }), hide: {} };

  for (const block of kids(ws, 'conditionalFormatting')) {
    const ref = sqrefFirst(block.attrs.sqref);
    if (!ref) continue;
    const rules = kids(block, 'cfRule').sort((a, b) => Number(a.attrs.priority ?? 0) - Number(b.attrs.priority ?? 0));
    for (const rule of rules) {
      const a = rule.attrs;
      const fs = kids(rule, 'formula').map((x) => x.text);
      const style = a.dxfId !== undefined ? dxfs[Number(a.dxfId)] : undefined;
      let out = null;
      if (a.type === 'cellIs' && CELL_IS[a.operator]) out = { kind: CELL_IS[a.operator], v1: cfValue(fs[0]), v2: a.operator === 'between' ? cfValue(fs[1]) : undefined };
      else if (a.type === 'containsText' && a.text) out = { kind: 'text', v1: a.text };
      else if (a.type === 'duplicateValues') out = { kind: 'dup' };
      else if (a.type === 'containsBlanks') out = { kind: 'blank' };
      else if (a.type === 'notContainsBlanks') out = { kind: 'notblank' };
      else if (a.type === 'top10') out = { kind: a.bottom === '1' ? 'bottom' : 'top', v1: a.rank ?? '10' };
      else if (a.type === 'aboveAverage') out = { kind: a.aboveAverage === '0' ? 'below' : 'above' };
      else if (a.type === 'expression' && fs[0]) out = { kind: 'formula', v1: '=' + fs[0] };
      else if (a.type === 'colorScale') {
        const colors = kids(kid(rule, 'colorScale'), 'color').map(hexOf).filter(Boolean);
        if (colors.length >= 2) out = { kind: 'scale', colors: colors.slice(0, 3) };
      } else if (a.type === 'dataBar') {
        out = { kind: 'bar', color: hexOf(kid(kid(rule, 'dataBar'), 'color')) ?? '#638ec6' };
      }
      if (!out) continue;
      if (out.v1 === undefined) delete out.v1;
      if (out.v2 === undefined) delete out.v2;
      if (!['scale', 'bar'].includes(out.kind)) out.style = style && Object.keys(style).length ? style : { fill: '#ffc7ce', color: '#9c0006' };
      sheet.cf.push({ ref, ...out });
    }
  }

  // Notes (comments) live in their own part.
  const rels = Object.values(relsOf(path));
  const cpath = rels.find((x) => x.type.endsWith('/comments'))?.path;
  const comments = cpath && xml(cpath);
  for (const cm of kids(kid(comments, 'commentList'), 'comment')) {
    const p = parseAddr(cm.attrs.ref ?? '');
    const text = richText(kid(cm, 'text')).trim();
    if (!p || !text) continue;
    const cell = sheet.get(p.r, p.c) ?? { raw: '' };
    sheet.cells.set(cellKey(p.r, p.c), { ...cell, note: text.slice(0, 2000) });
    sheet.maxRow = Math.max(sheet.maxRow, p.r);
    sheet.maxCol = Math.max(sheet.maxCol, p.c);
  }
}

export async function readXlsx(data) {
  const files = await readZip(data);
  const dec = new TextDecoder();
  const xml = (path) => {
    const bytes = files.get(path);
    return bytes ? parseXml(dec.decode(bytes)) : undefined;
  };
  const relsOf = (path) => {
    const i = path.lastIndexOf('/') + 1;
    const map = {};
    for (const r of kids(xml(path.slice(0, i) + '_rels/' + path.slice(i) + '.rels'), 'Relationship')) {
      if (r.attrs.TargetMode !== 'External') map[r.attrs.Id] = { type: r.attrs.Type ?? '', path: resolvePath(path, r.attrs.Target) };
    }
    return map;
  };

  const rootRel = Object.values(relsOf('')).find((r) => r.type.endsWith('/officeDocument'));
  const wbPath = rootRel?.path ?? 'xl/workbook.xml';
  const wbXml = xml(wbPath);
  if (!wbXml) throw new Error(txt('Keine gültige Excel-Datei (Arbeitsmappe fehlt)'));
  const wbRels = Object.values(relsOf(wbPath));
  const relPath = (suffix) => wbRels.find((r) => r.type.endsWith(suffix))?.path;
  const byId = relsOf(wbPath);

  const date1904 = flag({ attrs: { val: kid(wbXml, 'workbookPr')?.attrs.date1904 ?? '0' } });
  const strings = kids(xml(relPath('/sharedStrings') ?? ''), 'si').map(richText);
  const stylesXml = xml(relPath('/styles') ?? '');
  const xfs = readStyles(stylesXml) ?? [];
  let dxfs;
  const dxfsOf = () => (dxfs ??= readDxfs(stylesXml));

  const wb = new Workbook([]);
  for (const s of kids(kid(wbXml, 'sheets'), 'sheet')) {
    const rel = byId[s.attrs.id];
    if (!rel || !rel.type.endsWith('/worksheet')) continue; // chart sheets, dialog sheets
    const ws = xml(rel.path);
    const sheet = new Sheet(s.attrs.name ?? txt('Tabelle') + (wb.sheets.length + 1));
    wb.sheets.push(sheet);
    if (!ws) continue;
    const shared = {}; // shared formula id → { r, c, text }
    const arrays = []; // areas of array formulas: their other cells are filled by the formula
    const rowLevels = new Map();
    let r = -1;
    for (const row of kids(kid(ws, 'sheetData'), 'row')) {
      r = row.attrs.r ? Number(row.attrs.r) - 1 : r + 1;
      if (row.attrs.hidden === '1' || row.attrs.hidden === 'true') sheet.hiddenRows.add(r);
      if (Number(row.attrs.outlineLevel) > 0) rowLevels.set(r, Number(row.attrs.outlineLevel));
      let c = -1;
      for (const xc of kids(row, 'c')) {
        const pos = xc.attrs.r ? parseAddr(xc.attrs.r) : null;
        if (pos) [r, c] = [pos.r, pos.c];
        else c++;
        const t = xc.attrs.t ?? 'n';
        const v = kid(xc, 'v')?.text;
        let value;
        if (t === 's') value = v === undefined ? undefined : strings[Number(v)] ?? '';
        else if (t === 'str') value = v ?? '';
        else if (t === 'inlineStr') value = richText(kid(xc, 'is'));
        else if (t === 'b') value = v === undefined ? undefined : v === '1' || v === 'true';
        else if (t === 'e') value = v === undefined ? undefined : new FError(v);
        else if (t === 'd') value = v ? (Date.parse(v.endsWith('Z') || /[+-]\d\d:\d\d$/.test(v) ? v : v + 'Z') - EXCEL_EPOCH) / 86400000 : undefined;
        else value = v === undefined || v === '' ? undefined : Number(v);

        const xf = xfs[Number(xc.attrs.s ?? 0)] ?? { style: {} };
        if (typeof value === 'number' && date1904 && isDateFormat(xf.numFmt)) value += 1462;

        let raw = '';
        let cached;
        const f = kid(xc, 'f');
        let formula = f?.text;
        if (f?.attrs.t === 'shared' && f.attrs.si !== undefined) {
          if (formula) shared[f.attrs.si] = { r, c, text: formula };
          else if (shared[f.attrs.si]) {
            const m = shared[f.attrs.si];
            formula = shiftFormula('=' + m.text, r - m.r, c - m.c).slice(1);
          }
        }
        if (f?.attrs.t === 'array' && f.attrs.ref && formula) {
          const area = parseRangeRef(f.attrs.ref);
          if (area && (area.r2 > area.r1 || area.c2 > area.c1)) arrays.push({ ...area, r, c });
        }
        if (formula) {
          raw = '=' + formula;
          cached = value;
        } else if (value === undefined) raw = '';
        else if (typeof value === 'boolean') raw = value ? 'TRUE' : 'FALSE';
        else if (value instanceof FError) raw = value.code;
        else if (typeof value === 'number') raw = String(value);
        else raw = textRaw(value);

        const { style, xs } = fromExcelStyle(xf.style);
        if (raw === '' && !style) continue; // only default formatting: nothing to keep
        const cell = { raw };
        if (xf.numFmt) cell.fmt = xf.numFmt;
        if (cached !== undefined) cell.cached = cached;
        if (style) cell.style = style;
        if (xs) cell.xs = xs;
        sheet.cells.set(cellKey(r, c), cell);
        if (r > sheet.maxRow) sheet.maxRow = r;
        if (c > sheet.maxCol) sheet.maxCol = c;
      }
    }
    const colLevels = new Map();
    for (const col of kids(kid(ws, 'cols'), 'col')) {
      const w = Number(col.attrs.width);
      // A <col> can cover thousands of columns ("the rest of the sheet"): only keep the first few hundred.
      const last = Math.min(Number(col.attrs.max), 255);
      for (let i = Number(col.attrs.min); i <= last; i++) {
        if (col.attrs.hidden === '1' || col.attrs.hidden === 'true') sheet.hiddenCols.add(i - 1);
        if (Number(col.attrs.outlineLevel) > 0) colLevels.set(i - 1, 1);
        if (w && col.attrs.hidden !== '1') sheet.colWidths.set(i - 1, Math.max(24, Math.round(w * 7 + 5)));
      }
    }
    // Cells inside an array formula's area are its results, not content of their own.
    for (const a of arrays)
      for (let i = a.r1; i <= a.r2; i++)
        for (let j = a.c1; j <= a.c2; j++) {
          if (i === a.r && j === a.c) continue;
          const cell = sheet.get(i, j);
          if (!cell) continue;
          if (cell.style || cell.fmt) sheet.cells.set(cellKey(i, j), { ...cell, raw: '', cached: undefined });
          else sheet.cells.delete(cellKey(i, j));
        }
    readSheetExtras(ws, sheet, rowLevels, colLevels, rel.path, relsOf, xml, dxfsOf());
  }
  if (!wb.sheets.length) wb.sheets.push(new Sheet(txt('Tabelle1')));
  return wb;
}

// ---------------------------------------------------------------- write

const EXCEL_ERRORS = new Set(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A']);
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const BUILTIN_IDS = { General: 0, '0': 1, '0.00': 2, '#,##0': 3, '#,##0.00': 4, '0%': 9, '0.00%': 10, '0.00E+00': 11, '@': 49 };

function colorXml(tag, c) {
  if (!c) return '';
  let a = '';
  if (c.argb) a = ` rgb="${escapeXml(c.argb.length === 6 ? 'FF' + c.argb : c.argb)}"`;
  else if (c.theme !== undefined) a = ` theme="${c.theme}"`;
  else if (c.indexed !== undefined) a = ` indexed="${c.indexed}"`;
  else return '';
  if (c.tint) a += ` tint="${c.tint}"`;
  return `<${tag}${a}/>`;
}

function fontXml(f = {}) {
  let x = '<font>';
  if (f.bold) x += '<b/>';
  if (f.italic) x += '<i/>';
  if (f.strike) x += '<strike/>';
  if (f.outline) x += '<outline/>';
  if (f.underline) x += f.underline === true || f.underline === 'single' ? '<u/>' : `<u val="${escapeXml(f.underline)}"/>`;
  if (f.vertAlign) x += `<vertAlign val="${escapeXml(f.vertAlign)}"/>`;
  x += `<sz val="${Number(f.size) || 11}"/>`;
  x += colorXml('color', f.color) || '<color theme="1"/>';
  x += `<name val="${escapeXml(f.name ?? 'Calibri')}"/>`;
  if (f.family || !f.name) x += `<family val="${Number(f.family) || 2}"/>`;
  if (f.charset) x += `<charset val="${Number(f.charset)}"/>`;
  if (f.scheme || !f.name) x += `<scheme val="${escapeXml(f.scheme ?? 'minor')}"/>`;
  return x + '</font>';
}

function fillXml(f) {
  if (f?.type !== 'pattern' || !f.pattern) return null;
  return `<fill><patternFill patternType="${escapeXml(f.pattern)}">${colorXml('fgColor', f.fgColor)}${colorXml('bgColor', f.bgColor) || (f.pattern === 'solid' ? '<bgColor indexed="64"/>' : '')}</patternFill></fill>`;
}

function borderXml(b) {
  if (!b) return null;
  const d = b.diagonal ?? {};
  let x = `<border${d.up ? ' diagonalUp="1"' : ''}${d.down ? ' diagonalDown="1"' : ''}>`;
  for (const side of ['left', 'right', 'top', 'bottom', 'diagonal']) {
    const s = b[side];
    x += s?.style ? `<${side} style="${escapeXml(s.style)}">${colorXml('color', s.color)}</${side}>` : `<${side}/>`;
  }
  return x + '</border>';
}

function alignmentXml(a) {
  if (!a) return '';
  let x = '';
  if (a.horizontal) x += ` horizontal="${escapeXml(a.horizontal)}"`;
  if (a.vertical) x += ` vertical="${a.vertical === 'middle' ? 'center' : escapeXml(a.vertical)}"`;
  if (a.textRotation) x += ` textRotation="${a.textRotation === 'vertical' ? 255 : Number(a.textRotation)}"`;
  if (a.wrapText) x += ' wrapText="1"';
  if (a.indent) x += ` indent="${Number(a.indent)}"`;
  if (a.shrinkToFit) x += ' shrinkToFit="1"';
  if (a.readingOrder) x += ` readingOrder="${a.readingOrder === 'rtl' ? 2 : 1}"`;
  return x ? `<alignment${x}/>` : '';
}

function protectionXml(p) {
  if (!p) return '';
  let x = '';
  if (p.locked !== undefined) x += ` locked="${p.locked ? 1 : 0}"`;
  if (p.hidden !== undefined) x += ` hidden="${p.hidden ? 1 : 0}"`;
  return x ? `<protection${x}/>` : '';
}

/** Collects fonts, fills, borders, number formats and cell formats while the sheets are written. */
class StyleTable {
  fonts = [fontXml()];
  fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  numFmts = new Map(); // code → id
  xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  xfIds = new Map(); // xf xml → index
  dxfs = [];

  /** Index of a differential format (for conditional formatting). */
  dxf(st) {
    return StyleTable.intern(this.dxfs, dxfXml(st));
  }

  static intern(list, xml) {
    let i = list.indexOf(xml);
    if (i < 0) i = list.push(xml) - 1;
    return i;
  }

  /** Index of the cell format for an ExcelJS-style object (0 = default). */
  id(st) {
    if (!st) return 0;
    let numFmtId = 0;
    if (st.numFmt) {
      numFmtId = BUILTIN_IDS[st.numFmt] ?? this.numFmts.get(st.numFmt);
      if (numFmtId === undefined) {
        numFmtId = 164 + this.numFmts.size;
        this.numFmts.set(st.numFmt, numFmtId);
      }
    }
    const fontId = st.font ? StyleTable.intern(this.fonts, fontXml(st.font)) : 0;
    const fx = fillXml(st.fill);
    const fillId = fx ? StyleTable.intern(this.fills, fx) : 0;
    const bx = borderXml(st.border);
    const borderId = bx ? StyleTable.intern(this.borders, bx) : 0;
    const inner = alignmentXml(st.alignment) + protectionXml(st.protection);
    let xf = `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"`;
    if (numFmtId) xf += ' applyNumberFormat="1"';
    if (fontId) xf += ' applyFont="1"';
    if (fillId) xf += ' applyFill="1"';
    if (borderId) xf += ' applyBorder="1"';
    if (st.alignment && inner.startsWith('<alignment')) xf += ' applyAlignment="1"';
    if (st.protection) xf += ' applyProtection="1"';
    xf += inner ? `>${inner}</xf>` : '/>';
    let i = this.xfIds.get(xf);
    if (i === undefined) {
      i = this.xfs.push(xf) - 1;
      this.xfIds.set(xf, i);
    }
    return i;
  }

  xml() {
    const list = (tag, items) => `<${tag} count="${items.length}">${items.join('')}</${tag}>`;
    const fmts = [...this.numFmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`);
    return (
      HEAD +
      `<styleSheet xmlns="${NS}">` +
      (fmts.length ? list('numFmts', fmts) : '') +
      list('fonts', this.fonts) +
      list('fills', this.fills) +
      list('borders', this.borders) +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      list('cellXfs', this.xfs) +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      (this.dxfs.length ? list('dxfs', this.dxfs) : '') +
      '</styleSheet>'
    );
  }
}

/** Functions newer Excel files mark with a prefix (older Excel shows #NAME? instead of misreading them). */
const PREFIXED = {
  XLOOKUP: '_xlfn.XLOOKUP', UNIQUE: '_xlfn.UNIQUE', SORT: '_xlfn._xlws.SORT', SORTBY: '_xlfn.SORTBY', FILTER: '_xlfn._xlws.FILTER',
  SEQUENCE: '_xlfn.SEQUENCE', MAXIFS: '_xlfn.MAXIFS', MINIFS: '_xlfn.MINIFS', IFS: '_xlfn.IFS', SWITCH: '_xlfn.SWITCH',
  TEXTJOIN: '_xlfn.TEXTJOIN', CONCAT: '_xlfn.CONCAT', ISOWEEKNUM: '_xlfn.ISOWEEKNUM', DAYS: '_xlfn.DAYS',
};

/** A formula as Excel stores it: without "=", newer functions prefixed. */
export function excelFormula(raw) {
  const src = raw.slice(1);
  let toks;
  try {
    toks = tokenize(src);
  } catch {
    return src;
  }
  let out = '';
  let last = 0;
  toks.forEach((t, i) => {
    if (t.type !== 'ident' || toks[i + 1]?.type !== 'lp') return;
    const name = t.value.toUpperCase();
    if (!PREFIXED[name]) return;
    out += src.slice(last, t.pos) + PREFIXED[name];
    last = t.end;
  });
  return out + src.slice(last);
}

/** A conditional format value for Excel's <formula>: numbers as they are, text quoted, formulas without "=". */
function cfFormula(v) {
  if (v === undefined || v === null) return '';
  const s = String(v);
  if (s.startsWith('=')) return excelFormula(s);
  if (/^-?\d+(\.\d+)?$/.test(s)) return s;
  return '"' + s.replace(/"/g, '""') + '"';
}
const CF_OPS = { gt: 'greaterThan', lt: 'lessThan', ge: 'greaterThanOrEqual', le: 'lessThanOrEqual', eq: 'equal', ne: 'notEqual', between: 'between' };
const xHex = (hex) => 'FF' + String(hex).slice(1).toUpperCase();

function dxfXml(st = {}) {
  let font = '';
  if (st.b) font += '<b/>';
  if (st.i) font += '<i/>';
  if (st.s) font += '<strike/>';
  if (st.color && /^#[0-9a-f]{6}$/i.test(st.color)) font += `<color rgb="${xHex(st.color)}"/>`;
  const fill = st.fill && /^#[0-9a-f]{6}$/i.test(st.fill) ? `<fill><patternFill><bgColor rgb="${xHex(st.fill)}"/></patternFill></fill>` : '';
  return `<dxf>${font ? `<font>${font}</font>` : ''}${fill}</dxf>`;
}

/** <conditionalFormatting> blocks of a sheet; dxf styles go into the style table. */
function cfXml(sheet, styles) {
  let x = '';
  let priority = 1;
  for (const rule of sheet.cf) {
    const rc = parseRangeRef(rule.ref);
    if (!rc) continue;
    const tl = colToName(rc.c1) + (rc.r1 + 1);
    const dxf = () => ` dxfId="${styles.dxf(rule.style)}"`;
    const p = ` priority="${priority++}"`;
    let body = null;
    switch (rule.kind) {
      case 'gt': case 'lt': case 'ge': case 'le': case 'eq': case 'ne': case 'between':
        body = `<cfRule type="cellIs"${dxf()}${p} operator="${CF_OPS[rule.kind]}"><formula>${escapeXml(cfFormula(rule.v1))}</formula>${rule.kind === 'between' ? `<formula>${escapeXml(cfFormula(rule.v2))}</formula>` : ''}</cfRule>`;
        break;
      case 'text': {
        const t = String(rule.v1 ?? '');
        body = `<cfRule type="containsText"${dxf()}${p} operator="containsText" text="${escapeXml(t)}"><formula>${escapeXml(`NOT(ISERROR(SEARCH("${t.replace(/"/g, '""')}",${tl})))`)}</formula></cfRule>`;
        break;
      }
      case 'past': body = `<cfRule type="expression"${dxf()}${p}><formula>${escapeXml(`AND(ISNUMBER(${tl}),INT(${tl})<TODAY())`)}</formula></cfRule>`; break;
      case 'today': body = `<cfRule type="expression"${dxf()}${p}><formula>${escapeXml(`AND(ISNUMBER(${tl}),INT(${tl})=TODAY())`)}</formula></cfRule>`; break;
      case 'next7': body = `<cfRule type="expression"${dxf()}${p}><formula>${escapeXml(`AND(ISNUMBER(${tl}),INT(${tl})>=TODAY(),INT(${tl})<=TODAY()+7)`)}</formula></cfRule>`; break;
      case 'dup': body = `<cfRule type="duplicateValues"${dxf()}${p}/>`; break;
      case 'blank': body = `<cfRule type="containsBlanks"${dxf()}${p}><formula>${escapeXml(`LEN(TRIM(${tl}))=0`)}</formula></cfRule>`; break;
      case 'notblank': body = `<cfRule type="notContainsBlanks"${dxf()}${p}><formula>${escapeXml(`LEN(TRIM(${tl}))>0`)}</formula></cfRule>`; break;
      case 'top': case 'bottom': body = `<cfRule type="top10"${dxf()}${p} rank="${Math.max(1, Math.floor(Number(rule.v1) || 10))}"${rule.kind === 'bottom' ? ' bottom="1"' : ''}/>`; break;
      case 'above': case 'below': body = `<cfRule type="aboveAverage"${dxf()}${p}${rule.kind === 'below' ? ' aboveAverage="0"' : ''}/>`; break;
      case 'formula': body = `<cfRule type="expression"${dxf()}${p}><formula>${escapeXml(cfFormula(rule.v1))}</formula></cfRule>`; break;
      case 'scale': {
        const colors = (rule.colors ?? []).filter((c) => /^#[0-9a-f]{6}$/i.test(c));
        if (colors.length < 2) break;
        const cfvo = colors.length === 3 ? '<cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/>' : '<cfvo type="min"/><cfvo type="max"/>';
        body = `<cfRule type="colorScale"${p}><colorScale>${cfvo}${colors.map((c) => `<color rgb="${xHex(c)}"/>`).join('')}</colorScale></cfRule>`;
        break;
      }
      case 'bar': {
        const c = /^#[0-9a-f]{6}$/i.test(rule.color ?? '') ? rule.color : '#638ec6';
        body = `<cfRule type="dataBar"${p}><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="${xHex(c)}"/></dataBar></cfRule>`;
        break;
      }
    }
    if (body) x += `<conditionalFormatting sqref="${escapeXml(rangeRef(rc))}">${body}</conditionalFormatting>`;
  }
  return x;
}

function dvXml(sheet) {
  const items = [];
  for (const d of sheet.dv) {
    const rc = parseRangeRef(d.ref);
    if (!rc) continue;
    let f;
    if (Array.isArray(d.list)) {
      // Excel's own lists are comma separated and at most 255 characters long.
      const text = d.list.map((x) => String(x).replace(/,/g, ' ')).join(',');
      if (!text || text.length > 255) continue;
      f = '"' + text.replace(/"/g, '""') + '"';
    } else if (d.src) {
      const m = /^(?:(.+)!)?([A-Za-z]{1,3})(\d+)(?::([A-Za-z]{1,3})(\d+))?$/.exec(d.src);
      if (!m) continue;
      f = (m[1] ? m[1] + '!' : '') + `$${m[2]}$${m[3]}` + (m[4] ? `:$${m[4]}$${m[5]}` : '');
    } else continue;
    items.push(`<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${escapeXml(rangeRef(rc))}"><formula1>${escapeXml(f)}</formula1></dataValidation>`);
  }
  return items.length ? `<dataValidations count="${items.length}">${items.join('')}</dataValidations>` : '';
}

/** Notes as Excel comments: the comments part and the old-style drawing Excel needs to show them. */
function commentParts(sheet, n) {
  const notes = [...sheet.cells].filter(([, c]) => c.note).map(([k, c]) => [parseKey(k), c.note]);
  if (!notes.length) return null;
  const comments =
    HEAD +
    `<comments xmlns="${NS}"><authors><author>Generic Browser Office</author></authors><commentList>` +
    notes.map(([[r, c], note]) => `<comment ref="${colToName(c)}${r + 1}" authorId="0"><text><t xml:space="preserve">${escapeXml(note)}</t></text></comment>`).join('') +
    '</commentList></comments>';
  const shapes = notes
    .map(([[r, c]], i) =>
      `<v:shape id="_x0000_s${1025 + i}" type="#_x0000_t202" style="position:absolute;margin-left:80pt;margin-top:2pt;width:120pt;height:60pt;z-index:${i + 1};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto">` +
      '<v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox>' +
      `<x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${c + 1}, 15, ${r}, 2, ${c + 3}, 15, ${r + 4}, 4</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${r}</x:Row><x:Column>${c}</x:Column></x:ClientData></v:shape>`,
    )
    .join('');
  const vml =
    '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">' +
    '<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="' + n + '"/></o:shapelayout>' +
    '<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>' +
    shapes +
    '</xml>';
  return { comments, vml };
}

export async function writeXlsx(wb) {
  const styles = new StyleTable();
  const strings = new Map(); // text → index
  const str = (s) => {
    let i = strings.get(s);
    if (i === undefined) strings.set(s, (i = strings.size));
    return i;
  };
  const num = (n) => (Number.isFinite(n) ? String(n) : '0');
  const extraFiles = [];
  const types = [];

  const sheetXml = wb.sheets.map((sheet, si) => {
    const n = si + 1;
    const rows = new Map(); // r → [[c, xml]]
    for (const [k, cell] of sheet.cells) {
      const [r, c] = parseKey(k);
      const ref = colToName(c) + (r + 1);
      const s = styles.id(toExcelStyle(cell));
      const sAttr = s ? ` s="${s}"` : '';
      const v = wb.getValue(si, r, c);
      let x;
      if (isFormula(cell.raw)) {
        const area = wb.spillArea(si, r, c);
        // A result that fills several cells is written as an array formula over its area.
        const fAttr = area ? ` t="array" ref="${rangeRef(area)}"` : '';
        const f = `<f${fAttr}>${escapeXml(excelFormula(cell.raw))}</f>`;
        if (v instanceof FError) x = `<c r="${ref}"${sAttr} t="e">${f}<v>${EXCEL_ERRORS.has(v.code) ? v.code : '#VALUE!'}</v></c>`;
        else if (typeof v === 'string') x = `<c r="${ref}"${sAttr} t="str">${f}<v>${escapeXml(v)}</v></c>`;
        else if (typeof v === 'boolean') x = `<c r="${ref}"${sAttr} t="b">${f}<v>${v ? 1 : 0}</v></c>`;
        else if (typeof v === 'number') x = `<c r="${ref}"${sAttr}>${f}<v>${num(v)}</v></c>`;
        else x = `<c r="${ref}"${sAttr}>${f}</c>`;
      } else if (cell.raw === '' || v === null) x = `<c r="${ref}"${sAttr}/>`;
      else if (v instanceof FError) x = `<c r="${ref}"${sAttr} t="e"><v>${EXCEL_ERRORS.has(v.code) ? v.code : '#VALUE!'}</v></c>`;
      else if (typeof v === 'string') x = `<c r="${ref}"${sAttr} t="s"><v>${str(v)}</v></c>`;
      else if (typeof v === 'boolean') x = `<c r="${ref}"${sAttr} t="b"><v>${v ? 1 : 0}</v></c>`;
      else x = `<c r="${ref}"${sAttr}><v>${num(v)}</v></c>`;
      if (!rows.has(r)) rows.set(r, []);
      rows.get(r).push([c, x]);
    }
    // Hidden and grouped rows need a <row> even without cells.
    const rowLevel = new Map();
    const colLevel = new Map();
    for (const g of sheet.groups) for (let i = g.start; i <= g.end; i++) (g.axis === 'row' ? rowLevel : colLevel).set(i, 1);
    for (const r of [...sheet.hiddenRows, ...rowLevel.keys()]) if (!rows.has(r)) rows.set(r, []);
    const data = [...rows.keys()]
      .sort((a, b) => a - b)
      .map((r) => {
        let attrs = `r="${r + 1}"`;
        if (sheet.hiddenRows.has(r)) attrs += ' hidden="1"';
        if (rowLevel.has(r)) attrs += ' outlineLevel="1"';
        return `<row ${attrs}>${rows.get(r).sort((a, b) => a[0] - b[0]).map((e) => e[1]).join('')}</row>`;
      })
      .join('');
    const colIdx = new Set([...sheet.colWidths.keys(), ...sheet.hiddenCols, ...colLevel.keys()]);
    const cols = [...colIdx]
      .sort((a, b) => a - b)
      .map((c) => {
        const w = sheet.colWidths.get(c);
        let x = `<col min="${c + 1}" max="${c + 1}" width="${w ? Math.max(1, (w - 5) / 7).toFixed(2) : '13'}"${w ? ' customWidth="1"' : ''}`;
        if (sheet.hiddenCols.has(c)) x += ' hidden="1"';
        if (colLevel.has(c)) x += ' outlineLevel="1"';
        return x + '/>';
      })
      .join('');
    const f = sheet.freeze;
    let pane = '';
    if (f && (f.r || f.c)) {
      const active = f.r && f.c ? 'bottomRight' : f.r ? 'bottomLeft' : 'topRight';
      pane = `<pane${f.c ? ` xSplit="${f.c}"` : ''}${f.r ? ` ySplit="${f.r}"` : ''} topLeftCell="${colToName(f.c)}${f.r + 1}" activePane="${active}" state="frozen"/><selection pane="${active}"/>`;
    }
    const merges = sheet.merges.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${rangeRef(m)}"/>`).join('')}</mergeCells>` : '';
    let autoFilter = '';
    const fr = sheet.filter && parseRangeRef(sheet.filter.ref);
    if (fr) {
      let last = fr.r1;
      const filled = (r) => {
        for (let c = fr.c1; c <= fr.c2; c++) if (sheet.get(r, c)?.raw) return true;
        return false;
      };
      while (last < sheet.maxRow && filled(last + 1)) last++;
      autoFilter = `<autoFilter ref="${rangeRef({ ...fr, r2: last })}"/>`;
    }
    const outline = rowLevel.size || colLevel.size ? '<sheetPr><outlinePr summaryBelow="1" summaryRight="1"/></sheetPr>' : '';
    const fmtPr = `<sheetFormatPr defaultRowHeight="15"${rowLevel.size ? ' outlineLevelRow="1"' : ''}${colLevel.size ? ' outlineLevelCol="1"' : ''}/>`;
    const notes = commentParts(sheet, n);
    let legacy = '';
    if (notes) {
      extraFiles.push([`xl/comments${n}.xml`, notes.comments], [`xl/drawings/vmlDrawing${n}.vml`, notes.vml]);
      extraFiles.push([
        `xl/worksheets/_rels/sheet${n}.xml.rels`,
        HEAD +
          `<Relationships xmlns="${PKG_REL_NS}">` +
          `<Relationship Id="rId1" Type="${REL_NS}/comments" Target="../comments${n}.xml"/>` +
          `<Relationship Id="rId2" Type="${REL_NS}/vmlDrawing" Target="../drawings/vmlDrawing${n}.vml"/>` +
          '</Relationships>',
      ]);
      types.push(`<Override PartName="/xl/comments${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/>`);
      legacy = '<legacyDrawing r:id="rId2"/>';
    }
    return (
      HEAD +
      `<worksheet xmlns="${NS}" xmlns:r="${REL_NS}">` +
      outline +
      `<sheetViews><sheetView workbookViewId="0"${si === 0 ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews>` +
      fmtPr +
      (cols ? `<cols>${cols}</cols>` : '') +
      `<sheetData>${data}</sheetData>` +
      autoFilter +
      merges +
      cfXml(sheet, styles) +
      dvXml(sheet) +
      legacy +
      '</worksheet>'
    );
  });

  const sst =
    HEAD +
    `<sst xmlns="${NS}" count="${strings.size}" uniqueCount="${strings.size}">` +
    [...strings.keys()].map((s) => `<si><t${/^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : ''}>${escapeXml(s)}</t></si>`).join('') +
    '</sst>';

  const n = wb.sheets.length;
  const sheetRange = Array.from({ length: n }, (_, i) => i + 1);
  // Names Excel uses for filters (so the filter buttons show up there too).
  const filterNames = wb.sheets
    .map((sheet, i) => {
      const fr = sheet.filter && parseRangeRef(sheet.filter.ref);
      if (!fr) return '';
      const name = /^[A-Za-z_][\w.]*$/.test(sheet.name) ? sheet.name : `'${sheet.name.replace(/'/g, "''")}'`;
      return `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${escapeXml(`${name}!$${colToName(fr.c1)}$${fr.r1 + 1}:$${colToName(fr.c2)}$${fr.r1 + 1}`)}</definedName>`;
    })
    .join('');
  const files = [
    [
      '[Content_Types].xml',
      HEAD +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheetRange.map((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
        types.join('') +
        '</Types>',
    ],
    [
      '_rels/.rels',
      HEAD + `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      HEAD +
        `<workbook xmlns="${NS}" xmlns:r="${REL_NS}"><workbookPr/><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
        wb.sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
        '</sheets>' +
        (filterNames ? `<definedNames>${filterNames}</definedNames>` : '') +
        '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      HEAD +
        `<Relationships xmlns="${PKG_REL_NS}">` +
        sheetRange.map((i) => `<Relationship Id="rId${i}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('') +
        `<Relationship Id="rId${n + 1}" Type="${REL_NS}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rId${n + 2}" Type="${REL_NS}/sharedStrings" Target="sharedStrings.xml"/>` +
        '</Relationships>',
    ],
    ...sheetXml.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
    ...extraFiles,
    ['xl/styles.xml', styles.xml()],
    ['xl/sharedStrings.xml', sst],
  ];
  const bytes = await writeZip(files);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
