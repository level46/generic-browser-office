/** The spreadsheet UI: virtualized grid, editing, selection, clipboard and toolbar. */
import { txt, txh, LANG, DEC } from '../../shared/lang.js';
import { FError, moveRefs, renameSheetInFormula, shiftFormula, tokenize } from './engine/formula.js';
import { Workbook, Sheet, isFormula, parseLiteral, hasFormatting } from './engine/workbook.js';
import { addr, colToName, parseAddr, parseKey, sheetPrefix } from './engine/refs.js';
import { FONTS, SIZES } from './fonts.js';
import { FUNCTION_NAMES } from './engine/functions.js';
import { locale } from './engine/formula.js';
import { DEFAULT_COL_WIDTH, formatValue, saveCsv, saveFile } from './io.js';
import { isDateFormat } from './numfmt.js';
import { parseDelimited } from './delimited.js';
import { functionName, fromInput, inputFormat, toEditText } from './locale.js';
import { fromData, getWorkbook, saveWorkbook, toData } from './store.js';

/** Outline colours of the ranges a formula uses (see formulaRanges). */
const REF_COLORS = ['#1a73e8', '#8e24aa', '#188038', '#e37400', '#00838f', '#c2185b', '#6d4c41'];

const ROW_H = 24;
const HDR_W = 52;
const HDR_H = 24;
const MIN_ROWS = 200;
const MIN_COLS = 26;

const $ = (id) => document.getElementById(id);
const esc = (s) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const isMac = navigator.platform.toUpperCase().includes('MAC');
/** Function names as German users type them. */
const SHOWN_NAMES = [...new Set(FUNCTION_NAMES.filter((n) => n !== 'TRUE' && n !== 'FALSE').map(functionName))].sort((a, b) => a.localeCompare(b, LANG));

locale.decimal = DEC;

const HEX = /^#[0-9a-f]{6}$/i;


/** Sizes are points like in Excel; 11 pt (Excel's default) is the grid's 13 px. */
const DEFAULT_PT = 11;
const ptToPx = (pt) => (pt * 13) / DEFAULT_PT;
const SAFE_FONT = /^[\w .\-]{1,40}$/;
const fontStack = (name) => FONTS[name] ?? (SAFE_FONT.test(name) ? `"${name}", sans-serif` : undefined);
const validPt = (sz) => (typeof sz === 'number' && sz >= 6 && sz <= 72 ? sz : undefined);
/** Row height a font size needs: rows grow for large text, like in Excel. */
const rowHeightFor = (sz) => Math.max(ROW_H, Math.ceil(ptToPx(sz) * 1.5) + 2);

/** Relative brightness of a #rrggbb color, 0 (black) to 1 (white). */
function lightness(hex) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}
const darkMode = () => document.documentElement.dataset.theme === 'dark';

/** Inline CSS for a cell style. */
function styleCss(st) {
  let css = '';
  if (st.b) css += 'font-weight:700;';
  if (st.i) css += 'font-style:italic;';
  const deco = [st.u && 'underline', st.s && 'line-through'].filter(Boolean).join(' ');
  if (deco) css += `text-decoration:${deco};`;
  // A fill hides the cell's own gridlines, like in Excel.
  const fill = st.fill && HEX.test(st.fill) ? st.fill : undefined;
  const color = st.color && HEX.test(st.color) ? st.color : undefined;
  if (darkMode()) {
    // The grid is dark: keep text on light fills black, and skip near-black text colors on the dark grid.
    if (color && (fill || lightness(color) > 0.25)) css += `color:${color};`;
    else if (!color && fill && lightness(fill) > 0.45) css += 'color:#000;';
  } else if (color) css += `color:${color};`;
  if (['left', 'center', 'right'].includes(st.align)) css += `text-align:${st.align};`;
  const family = st.font && fontStack(st.font);
  if (family) css += `font-family:${family.replace(/"/g, "'")};`;
  const pt = validPt(st.sz);
  if (pt && pt !== DEFAULT_PT) css += `font-size:${ptToPx(pt).toFixed(1)}px;`;
  const b = st.border ?? {};
  if (fill) css += `background:${fill};`;
  const right = b.r && HEX.test(b.r) ? b.r : fill;
  const bottom = b.b && HEX.test(b.b) ? b.b : fill;
  if (right) css += `border-right-color:${right};`;
  if (bottom) css += `border-bottom-color:${bottom};`;
  const shadows = [];
  if (b.t && HEX.test(b.t)) shadows.push(`inset 0 1px 0 ${b.t}`);
  if (b.l && HEX.test(b.l)) shadows.push(`inset 1px 0 0 ${b.l}`);
  if (shadows.length) css += `box-shadow:${shadows.join(',')};`;
  return css;
}

/** Drop empty entries so unstyled cells don't carry `{}` around. */
function cleanStyle(st) {
  const out = {};
  for (const [k, v] of Object.entries(st)) {
    if (v === undefined || v === false) continue;
    if (k === 'border') {
      const b = Object.fromEntries(Object.entries(v).filter(([, c]) => c));
      if (Object.keys(b).length) out.border = b;
    } else (out)[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A copy of a cell's formatting with new content (drops any cached value from an imported file). */
function copyWith(src, raw) {
  const cell = { raw };
  if (src?.fmt) cell.fmt = src.fmt;
  if (src?.style) cell.style = src.style;
  if (src?.xs) cell.xs = src.xs;
  if (src?.note) cell.note = src.note;
  return raw === '' && !hasFormatting(cell) ? undefined : cell;
}

export class App {
  wb;
  si = 0;
  /** The table's name in the family list (also the download file name). */
  filename = '';
  /** The table being edited and the version it is based on. */
  docId = null;
  version = 0;
  saving = null; // the running save (see shared/autosave.js)
  /** Set by main.js: import a file as a new table. */
  onImport = () => {};

  anchor = { r: 0, c: 0 }; // active cell
  focus = { r: 0, c: 0 }; // other end of the selection
  rowCount = MIN_ROWS;
  colCount = MIN_COLS;
  colLeft = [];

  editing = null;
  pointing = null;

  undoStack = [];
  redoStack = [];
  clip = null;
  dirty = false;
  rafPending = false;
  saveTimer = 0;

  viewport = $('viewport');
  content = $('content');
  cellsEl = $('cells');
  layer = $('layer');
  colHdr = $('colhdr-cells');
  rowHdr = $('rowhdr');
  editor = $('editor');
  fx = $('fx');
  nameBox = $('namebox');
  status = $('status');
  tabs = $('tabs');
  fmtSelect = $('fmt');
  suggest = $('suggest');

  constructor() {
    this.wb = new Workbook([txt('Tabelle1')]);
    this.makeFrozen();
    this.bind();
    this.loadSheet(0);
  }

  /** Show a table. */
  openDoc(doc, keepPlace = false) {
    clearTimeout(this.saveTimer);
    const si = this.si;
    const sel = [this.anchor, this.focus];
    const { scrollTop, scrollLeft } = this.viewport;
    this.docId = doc.id;
    this.version = doc.version;
    this.setWorkbook(fromData(doc.data), doc.name);
    if (keepPlace && si < this.wb.sheets.length) {
      this.loadSheet(si);
      [this.anchor, this.focus] = sel;
      this.viewport.scrollTo(scrollLeft, scrollTop);
      this.update();
    }
    this.showSaved('');
  }

  /** True while changes are not yet saved. */
  get unsaved() {
    return this.dirty || !!this.saving;
  }

  showSaved(text, error = false) {
    const el = $('saved');
    el.textContent = text;
    el.classList.toggle('error', error);
  }

  // ---------------------------------------------------------------- helpers

  get sheet() {
    return this.wb.sheets[this.si];
  }

  colWidth(c) {
    if (this.sheet.hiddenCols.has(c)) return 0;
    return this.sheet.colWidths.get(c) ?? DEFAULT_COL_WIDTH;
  }

  isRowHidden(r) {
    return this.sheet.hiddenRows.has(r) || this.filtered.has(r);
  }

  selRect() {
    return {
      r1: Math.min(this.anchor.r, this.focus.r),
      r2: Math.max(this.anchor.r, this.focus.r),
      c1: Math.min(this.anchor.c, this.focus.c),
      c2: Math.max(this.anchor.c, this.focus.c),
    };
  }

  layout() {
    this.colLeft = [0];
    for (let c = 0; c < this.colCount; c++) this.colLeft.push(this.colLeft[c] + this.colWidth(c));
    this.computeFilter();
    this.computeRows();
    this.content.style.width = HDR_W + this.colLeft[this.colCount] + 'px';
    this.content.style.height = HDR_H + this.rowTop(this.rowCount) + 'px';
    this.rowHdr.style.height = this.rowTop(this.rowCount) + 'px';
    this.layoutFrozen();
  }

  /** Rows taller than the default (large fonts, wrapped text) or hidden, and the running top of every row, if there are any. */
  rowHt = new Map();
  tops = null;
  computeRows() {
    this.rowHt = new Map();
    const sheet = this.sheet;
    const grow = (r, h) => h > (this.rowHt.get(r) ?? ROW_H) && this.rowHt.set(r, h);
    for (const [k, cell] of sheet.cells) {
      const st = cell.style;
      if (!st) continue;
      const sz = validPt(st.sz);
      const [r, c] = parseKey(k);
      if (sz && sz > DEFAULT_PT) grow(r, rowHeightFor(sz));
      if (st.wrap && cell.raw !== '' && !sheet.mergeAt(r, c)) grow(r, this.wrapHeight(cell, r, c));
    }
    for (const r of sheet.hiddenRows) this.rowHt.set(r, 0);
    for (const r of this.filtered) this.rowHt.set(r, 0);
    if (!this.rowHt.size) return void (this.tops = null);
    const n = Math.max(this.rowCount, ...this.rowHt.keys()) + 1;
    const tops = new Float64Array(n + 1);
    for (let r = 0; r < n; r++) tops[r + 1] = tops[r] + (this.rowHt.get(r) ?? ROW_H);
    this.tops = tops;
  }

  /** Height a wrapped cell needs for its text in its column. */
  wrapHeight(cell, r, c) {
    const text = formatValue(this.wb.getValue(this.si, r, c), cell.fmt);
    if (!text) return ROW_H;
    const st = cell.style;
    const px = ptToPx(validPt(st.sz) ?? DEFAULT_PT);
    const ctx = (this.measureCtx ??= document.createElement('canvas').getContext('2d'));
    ctx.font = `${st.i ? 'italic ' : ''}${st.b ? '700 ' : ''}${px}px ${(st.font && fontStack(st.font)) || 'system-ui, sans-serif'}`;
    const avail = Math.max(10, (this.sheet.colWidths.get(c) ?? DEFAULT_COL_WIDTH) - 12);
    let lines = 0;
    for (const para of String(text).split('\n')) {
      let line = '';
      lines++;
      for (const word of para.split(/(\s+)/)) {
        const next = line + word;
        if (line && ctx.measureText(next).width > avail) {
          lines++;
          line = word.trimStart();
        } else line = next;
      }
    }
    return Math.min(400, Math.max(ROW_H, Math.ceil(lines * px * 1.3 + 6)));
  }

  rowTop(r) {
    if (!this.tops) return r * ROW_H;
    const n = this.tops.length - 1;
    if (r <= n) return this.tops[r];
    return this.tops[n] + (r - n) * ROW_H;
  }

  rowHeight(r) {
    return this.rowHt.get(r) ?? ROW_H;
  }

  rowAt(y) {
    if (!this.tops) return Math.floor(y / ROW_H);
    let lo = 0;
    let hi = this.tops.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.tops[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  colAt(x) {
    let lo = 0;
    let hi = this.colCount - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.colLeft[mid] <= x) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  ensureSize(r, c) {
    let changed = false;
    if (r >= this.rowCount - 20) {
      this.rowCount = r + 100;
      changed = true;
    }
    if (c >= this.colCount - 2) {
      this.colCount = c + 10;
      changed = true;
    }
    if (changed) this.layout();
  }

  /** Show another sheet. keepEdit: a formula is being edited and references are picked there. */
  loadSheet(si, keepEdit = false) {
    if (!keepEdit) this.commitEdit(false);
    this.si = si;
    this.rowCount = Math.max(MIN_ROWS, this.sheet.maxRow + 100);
    this.colCount = Math.max(MIN_COLS, this.sheet.maxCol + 5);
    this.anchor = { r: 0, c: 0 };
    this.focus = { r: 0, c: 0 };
    this.layout();
    this.viewport.scrollTo(0, 0);
    this.renderTabs();
    this.update();
  }

  setWorkbook(wb, filename) {
    if (this.findBar && !this.findBar.hidden) this.closeFind();
    this.selectedChart = null;
    this.wb = wb;
    this.filename = filename;
    this.undoStack = [];
    this.redoStack = [];
    this.clip = null;
    this.dirty = false;
    this.loadSheet(0);
  }

  // ---------------------------------------------------------------- rendering

  /** Rows hidden by the filter. */
  filtered = new Set();
  chartsDirty = true;

  /** Re-render on the next frame. */
  update() {
    this.chartsDirty = true;
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.render();
    });
  }

  /** Frozen rows/columns of the sheet and the size they take: { r, c, h, w }. */
  frozen() {
    const f = this.sheet.freeze;
    const r = f?.r ?? 0;
    const c = f?.c ?? 0;
    return { r, c, h: r ? this.rowTop(r) : 0, w: c ? this.colLeft[c] ?? 0 : 0 };
  }

  /** Create the layers that show frozen rows/columns (they stay in place with sticky headers). */
  makeFrozen() {
    const mk = (id, parent) => {
      const el = document.createElement('div');
      el.id = id;
      el.className = 'frz';
      parent.appendChild(el);
      return el;
    };
    this.frzTop = mk('frz-top', $('colhdr'));
    this.frzCorner = mk('frz-corner', $('corner'));
    this.frzColHdr = mk('frz-colhdr', $('corner'));
    this.frzRowHdr = mk('frz-rowhdr', $('corner'));
    this.frzLeft = mk('frz-left', this.rowHdr);
    this.rowLabels = document.createElement('div');
    this.rowHdr.prepend(this.rowLabels);
  }

  layoutFrozen() {
    if (!this.frzTop) return;
    const fz = this.frozen();
    const total = this.rowTop(this.rowCount);
    const set = (el, on, w, h) => {
      el.style.display = on ? 'block' : 'none';
      if (on) Object.assign(el.style, { width: w + 'px', height: h + 'px' });
    };
    set(this.frzTop, fz.r > 0, this.colLeft[this.colCount], fz.h);
    set(this.frzLeft, fz.c > 0, fz.w, total);
    set(this.frzCorner, fz.r > 0 && fz.c > 0, fz.w, fz.h);
    set(this.frzColHdr, fz.c > 0, fz.w, HDR_H);
    set(this.frzRowHdr, fz.r > 0, HDR_W, fz.h);
  }

  render() {
    const vp = this.viewport;
    const st = vp.scrollTop;
    const sl = vp.scrollLeft;
    const fz = this.frozen();
    const viewH = vp.clientHeight - HDR_H;
    const viewW = vp.clientWidth - HDR_W;
    const r0 = Math.max(fz.r, this.rowAt(st + fz.h));
    const r1 = Math.min(this.rowCount - 1, this.rowAt(st + viewH) + 1);
    const cVis = Math.max(fz.c, this.colAt(sl + fz.w));
    const c0 = Math.max(fz.c, cVis - 3); // a little extra so overflowing text from the left still shows
    const c1 = Math.min(this.colCount - 1, this.colAt(sl + viewW));
    this.prepareCf();

    const overlays = this.overlaysHtml();
    this.layer.innerHTML = this.cellsHtml(r0, r1, c0, c1, cVis) + overlays;
    if (fz.r) this.frzTop.innerHTML = this.cellsHtml(0, fz.r - 1, c0, c1, cVis) + overlays;
    if (fz.c) this.frzLeft.innerHTML = this.cellsHtml(r0, r1, 0, fz.c - 1, 0) + overlays;
    if (fz.r && fz.c) this.frzCorner.innerHTML = this.cellsHtml(0, fz.r - 1, 0, fz.c - 1, 0) + overlays;
    this.placeEditor(fz);
    if (this.chartsDirty) this.renderCharts();

    const sel = this.selRect();
    const colLabel = (c) => {
      const on = c >= sel.c1 && c <= sel.c2 ? ' sel' : '';
      const w = this.colWidth(c);
      if (!w) return '';
      const mark = this.sheet.hiddenCols.has(c + 1) || (c > 0 && this.sheet.hiddenCols.has(c - 1)) ? ' hidnext' : '';
      return `<div class="h${on}${mark}" data-c="${c}" style="left:${this.colLeft[c]}px;width:${w}px">${colToName(c)}<span class="rz" data-rz="${c}"></span></div>`;
    };
    const rowLabel = (r) => {
      const h = this.rowHeight(r);
      if (!h) return '';
      const on = r >= sel.r1 && r <= sel.r2 ? ' sel' : '';
      const hCss = h === ROW_H ? '' : `;height:${h}px;line-height:${h - 1}px`;
      const mark = this.sheet.hiddenRows.has(r + 1) || (r > 0 && this.sheet.hiddenRows.has(r - 1)) ? ' hidnext' : '';
      return `<div class="h${on}${mark}" data-r="${r}" style="top:${this.rowTop(r)}px${hCss}">${r + 1}</div>`;
    };
    let ch = '';
    for (let c = c0; c <= c1; c++) ch += colLabel(c);
    this.colHdr.innerHTML = ch + this.groupHtml('col', c0, c1);
    let rh = '';
    for (let r = r0; r <= r1; r++) rh += rowLabel(r);
    this.rowLabels.innerHTML = rh + this.groupHtml('row', r0, r1);
    if (fz.c) {
      let h = '';
      for (let c = 0; c < fz.c; c++) h += colLabel(c);
      this.frzColHdr.innerHTML = h;
    }
    if (fz.r) {
      let h = '';
      for (let r = 0; r < fz.r; r++) h += rowLabel(r);
      this.frzRowHdr.innerHTML = h;
    }
    this.renderBars();
    this.renderNote();
  }

  /** The grid cells of rows rA..rB and columns cA..cB, as HTML. */
  cellsHtml(rA, rB, cA, cB, cVis) {
    const sheet = this.sheet;
    const si = this.si;
    let html = '';
    // Merged areas are drawn once, at full size; the cells they cover are left out.
    const merges = sheet.merges.filter((m) => m.r2 >= rA && m.r1 <= rB && m.c2 >= cA && m.c1 <= cB);
    const covered = (r, c) => merges.some((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);
    for (const m of merges) {
      const w = this.colLeft[m.c2 + 1] - this.colLeft[m.c1];
      const h = this.rowTop(m.r2 + 1) - this.rowTop(m.r1);
      if (w && h) html += this.cellHtml(m.r1, m.c1, w, h, { merged: true });
    }
    const filterRow = this.filterHeader();
    for (let r = rA; r <= rB; r++) {
      const rh = this.rowHeight(r);
      if (!rh) continue;
      let skipUntil = -1;
      for (let c = cA; c <= cB; c++) {
        const w = this.colWidth(c);
        if (!w || covered(r, c)) continue;
        const cell = sheet.get(r, c);
        if (c <= skipUntil && (!cell || cell.raw === '') && !this.wb.isSpilled(si, r, c)) continue;
        if (!cell && c < cVis) continue;
        const out = this.cellHtml(r, c, w, rh, { overflow: true });
        html += out.html ?? out;
        if (out.until) skipUntil = out.until;
        if (filterRow && r === filterRow.r && c >= filterRow.c1 && c <= filterRow.c2) {
          const on = sheet.filter.hide?.[c]?.length ? ' on' : '';
          html += txh`<div class="fbtn${on}" data-fc="${c}" style="left:${this.colLeft[c] + w - 19}px;top:${this.rowTop(r) + Math.round((rh - 17) / 2)}px" title="Filtern und sortieren"></div>`;
        }
      }
    }
    return html;
  }

  /** One cell. With overflow, text may run into empty cells to the right: returns { html, until }. */
  cellHtml(r, c, width, height, opts = {}) {
    const sheet = this.sheet;
    const cell = sheet.get(r, c);
    const top = this.rowTop(r);
    const st = cell?.style;
    let cls = 'c';
    let css = '';
    let inner = '';
    let until = 0;
    const hasContent = cell && cell.raw !== '';
    const spilled = !hasContent && this.wb.isSpilled(this.si, r, c);
    if (hasContent || spilled || st) {
      const v = this.wb.getValue(this.si, r, c);
      const cf = this.cfFor(r, c, v);
      if (st || cf) css = styleCss(cf ? { ...(st ?? {}), ...cf.style } : st);
      const text = formatValue(v, cell?.fmt);
      if (st?.cb) {
        const on = v === true || (typeof v === 'number' && v !== 0) || (typeof v === 'string' && v.toUpperCase() === 'TRUE');
        cls += ' cbc';
        inner = `<span class="cbx${on ? ' on' : ''}" data-cb="1"></span>`;
      } else {
        if (typeof v === 'number') cls += ' n';
        else if (v instanceof FError) cls += ' e';
        else if (typeof v === 'boolean') cls += ' b';
        if (st?.wrap) cls += ' wrap';
        else if (opts.overflow && typeof v === 'string' && text && (!st?.align || st.align === 'left')) {
          // Let text spill into empty neighbours, like Excel.
          let cc = c + 1;
          const pt = validPt(st?.sz) ?? DEFAULT_PT;
          const needed = (text.length * 7.5 * pt) / DEFAULT_PT + 8;
          while (width < needed && cc < this.colCount && !this.occupied(r, cc)) width += this.colWidth(cc++);
          if (cc > c + 1) {
            cls += ' ov';
            until = cc - 1;
          }
        }
        inner = esc(text);
        if (st?.va || st?.wrap) inner = `<span class="in">${inner}</span>`;
      }
      if (cf?.bar !== undefined) inner = `<span class="dbar" style="width:${cf.bar.toFixed(1)}%;background:${cf.barColor}"></span>` + inner;
      if (st?.va) cls += ' va-' + (st.va === 'top' ? 't' : st.va === 'middle' ? 'm' : 'b');
      else if (st?.wrap) cls += ' va-b';
      if (spilled) cls += ' sp';
    }
    if (cell?.note) cls += ' note';
    if (opts.merged) cls += ' mg';
    const hCss = height === ROW_H ? '' : `height:${height}px;line-height:${height - 1}px;`;
    const html = `<div class="${cls}" style="left:${this.colLeft[c]}px;top:${top}px;width:${width}px;${hCss}${css}"${cell?.note ? ` title="${esc(cell.note)}"` : ''}>${inner}</div>`;
    return opts.overflow ? { html, until } : html;
  }

  /** Whether a cell shows something (so text from the left can't run over it). */
  occupied(r, c) {
    const cell = this.sheet.get(r, c);
    return (cell && cell.raw !== '') || this.wb.isSpilled(this.si, r, c) || !!this.sheet.mergeAt(r, c);
  }

  /** Selection, copied range, spill area, fill handle and the dropdown button, as HTML. */
  overlaysHtml() {
    let html = '';
    const box = (rc) =>
      `left:${this.colLeft[rc.c1]}px;top:${this.rowTop(rc.r1)}px;width:${this.colLeft[rc.c2 + 1] - this.colLeft[rc.c1]}px;height:${this.rowTop(rc.r2 + 1) - this.rowTop(rc.r1)}px`;
    for (const [i, rc] of this.formulaRanges().entries()) {
      html += `<div class="refrange" style="${box(rc)};--rc:${REF_COLORS[i % REF_COLORS.length]}"></div>`;
    }
    const sel = this.selRect();
    const a = this.anchor;
    const am = this.sheet.mergeAt(a.r, a.c) ?? { r1: a.r, r2: a.r, c1: a.c, c2: a.c };
    const single = sel.r1 >= am.r1 && sel.r2 <= am.r2 && sel.c1 >= am.c1 && sel.c2 <= am.c2;
    if (!single) html += `<div class="selrange" style="${box(sel)}"></div>`;
    html += `<div class="active" style="${box(am)}"></div>`;
    const area = this.wb.spillArea(this.si, a.r, a.c);
    if (area) html += `<div class="spillrange" style="${box(area)}"></div>`;
    if (this.clip && this.clip.sheet === this.si) {
      const o = this.clip.origin;
      const rr = { r1: o.r, c1: o.c, r2: o.r + this.clip.rows.length - 1, c2: o.c + (this.clip.rows[0]?.length ?? 1) - 1 };
      html += `<div class="cliprange" style="${box(rr)}"></div>`;
    }
    if (this.fillPreview) html += `<div class="fillprev" style="${box(this.fillPreview)}"></div>`;
    if (!this.editing) {
      const end = single ? am : sel;
      const x = this.colLeft[Math.min(end.c2, this.colCount - 1) + 1];
      const y = this.rowTop(Math.min(end.r2, this.rowCount - 1) + 1);
      if (end.r2 < this.rowCount - 1 || end.c2 < this.colCount - 1) html += txh`<div class="fillh" style="left:${x - 4}px;top:${y - 4}px" title="Ziehen zum Ausfüllen, Doppelklick füllt bis zum Ende der Liste"></div>`;
      const dv = single && this.dvAt(a.r, a.c);
      if (dv) html += txh`<div class="ddbtn" style="left:${this.colLeft[am.c2 + 1] + 1}px;top:${this.rowTop(am.r1)}px;height:${this.rowTop(am.r2 + 1) - this.rowTop(am.r1)}px" title="Auswahlliste"></div>`;
    }
    return html;
  }

  /**
   * The cell ranges the formula of the active cell (or the one being typed) refers to on this
   * sheet, each once, in the order they appear: they are outlined in colour, like in Excel.
   */
  formulaRanges() {
    const ed = this.editing;
    let text;
    let si = this.si;
    if (ed) {
      text = this.editor.value;
      si = ed.si;
    } else {
      const cell = this.sheet.get(this.anchor.r, this.anchor.c);
      text = cell?.raw;
    }
    if (typeof text !== 'string' || !text.startsWith('=') || text.length > 4000) return [];
    // Half-typed formulas may not tokenize: use the part that does.
    let tokens = null;
    for (let end = text.length; end > 1 && !tokens; end--) {
      try { tokens = tokenize(text.slice(1, end)); } catch { /* shorter */ }
      if (end < text.length - 200) break;
    }
    const out = [];
    const seen = new Set();
    for (const t of tokens ?? []) {
      if (t.type !== 'ref') continue;
      const target = t.sheet === undefined ? si : this.wb.sheets.findIndex((sh) => sh.name.toLowerCase() === t.sheet.toLowerCase());
      if (target !== this.si) continue;
      const b = t.b ?? t.a;
      const r1 = t.a.row ?? 0, r2 = b.row ?? this.rowCount - 1;
      const rc = {
        r1: Math.min(r1, r2), r2: Math.min(Math.max(r1, r2), this.rowCount - 1),
        c1: Math.min(t.a.col, b.col), c2: Math.min(Math.max(t.a.col, b.col), this.colCount - 1),
      };
      if (rc.r1 >= this.rowCount || rc.c1 >= this.colCount) continue;
      const key = `${rc.r1},${rc.c1},${rc.r2},${rc.c2}`;
      if (!seen.has(key)) { seen.add(key); out.push(rc); }
    }
    return out;
  }

  /** The editor goes into the layer of the cell it edits, so frozen cells can be edited too. */
  placeEditor(fz) {
    const ed = this.editor;
    if (!(this.editing && this.editing.si === this.si)) {
      ed.style.display = 'none';
      return;
    }
    const { r, c } = this.editing;
    const inTop = r < fz.r;
    const inLeft = c < fz.c;
    const parent = inTop && inLeft ? $('corner') : inTop ? $('colhdr') : inLeft ? this.rowHdr : this.cellsEl;
    if (ed.parentNode !== parent) {
      const focused = document.activeElement === ed;
      const [s0, s1] = [ed.selectionStart, ed.selectionEnd];
      parent.appendChild(ed);
      if (focused) {
        ed.focus({ preventScroll: true });
        ed.setSelectionRange(s0, s1);
      }
    }
    const dx = parent === this.cellsEl ? 0 : HDR_W;
    const dy = parent === $('corner') || parent === $('colhdr') ? HDR_H : 0;
    const m = this.sheet.mergeAt(r, c);
    ed.style.left = dx + this.colLeft[c] + 'px';
    ed.style.top = dy + this.rowTop(r) + 'px';
    ed.style.height = (m ? this.rowTop(m.r2 + 1) - this.rowTop(m.r1) : this.rowHeight(r)) + 'px';
    const st = this.sheet.get(r, c)?.style ?? {};
    ed.style.fontFamily = (st.font && fontStack(st.font)) || '';
    const pt = validPt(st.sz);
    ed.style.fontSize = pt && pt !== DEFAULT_PT ? ptToPx(pt).toFixed(1) + 'px' : '';
    ed.style.minWidth = (m ? this.colLeft[m.c2 + 1] - this.colLeft[m.c1] : this.colWidth(c)) + 'px';
    ed.style.display = 'block';
  }

  /** Brackets and +/− buttons for grouped rows or columns in the visible part of the header. */
  groupHtml(axis, from, to) {
    let html = '';
    this.sheet.groups.forEach((g, i) => {
      if (g.axis !== axis || g.end < from - 1 || g.start > to + 1) return;
      const btnAt = g.end + 1;
      if (axis === 'row') {
        const y1 = this.rowTop(g.start);
        const y2 = this.rowTop(g.end + 1);
        if (!g.collapsed && y2 > y1) html += `<div class="grp" style="top:${y1 + 3}px;height:${y2 - y1 - 6}px"></div>`;
        html += `<button class="grpbtn" data-g="${i}" style="top:${this.rowTop(btnAt) + Math.round((this.rowHeight(btnAt) - 14) / 2)}px" title="${g.collapsed ? txt('Gruppe einblenden') : txt('Gruppe ausblenden')}">${g.collapsed ? '+' : '−'}</button>`;
      } else {
        const x1 = this.colLeft[g.start];
        const x2 = this.colLeft[Math.min(g.end + 1, this.colCount)];
        if (!g.collapsed && x2 > x1) html += `<div class="grp col" style="left:${x1 + 3}px;width:${x2 - x1 - 6}px"></div>`;
        html += `<button class="grpbtn col" data-g="${i}" style="left:${this.colLeft[Math.min(btnAt, this.colCount)] + 2}px" title="${g.collapsed ? txt('Gruppe einblenden') : txt('Gruppe ausblenden')}">${g.collapsed ? '+' : '−'}</button>`;
      }
    });
    return html;
  }

  renderBars() {
    const sel = this.selRect();
    const single = sel.r1 === sel.r2 && sel.c1 === sel.c2;
    if (document.activeElement !== this.nameBox)
      this.nameBox.value = single ? addr(sel.r1, sel.c1) : addr(sel.r1, sel.c1) + ':' + addr(sel.r2, sel.c2);
    const cell = this.sheet.get(this.anchor.r, this.anchor.c);
    if (!this.editing) this.fx.value = toEditText(cell?.raw ?? '', cell?.fmt);
    this.fmtSelect.value = [...this.fmtSelect.options].some((o) => o.value === (cell?.fmt ?? ''))
      ? cell?.fmt ?? ''
      : 'custom';
    $('title').textContent = this.filename;
    const st = cell?.style ?? {};
    for (const k of ['b', 'i', 'u', 's']) $('st-' + k).classList.toggle('on', !!st[k]);
    // Fonts and sizes from imported files that the lists don't offer get a temporary entry.
    const pick = (sel, value) => {
      sel.querySelector('option.extra')?.remove();
      if (![...sel.options].some((o) => o.value === value)) {
        const o = new Option(value, value);
        o.className = 'extra';
        sel.add(o);
      }
      sel.value = value;
    };
    pick($('st-font'), st.font && fontStack(st.font) ? st.font : '');
    pick($('st-size'), String(validPt(st.sz) ?? DEFAULT_PT));
    for (const a of ['left', 'center', 'right']) $('st-' + a).classList.toggle('on', st.align === a);
    $('st-wrap').classList.toggle('on', !!st.wrap);
    $('st-merge').classList.toggle('on', !!this.sheet.mergeAt(this.anchor.r, this.anchor.c));
    $('st-va').value = st.va ?? '';

    // Quick calculations for the selection
    let sum = 0;
    let count = 0;
    let numCount = 0;
    let min = Infinity;
    let max = -Infinity;
    this.forEachInRect(sel, (r, c) => {
      if (this.isRowHidden(r) || this.sheet.hiddenCols.has(c)) return; // like Excel: only what is visible
      const v = this.wb.getValue(this.si, r, c);
      if (v === null || v === '') return;
      count++;
      if (typeof v === 'number') {
        numCount++;
        sum += v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    });
    const f = (n) => formatValue(n, cell?.fmt && typeof this.wb.getValue(this.si, this.anchor.r, this.anchor.c) === 'number' ? cell.fmt : undefined);
    let s = '';
    if (!single && count > 0) {
      if (numCount > 0)
        s = txh`<span>Summe: <b>${esc(f(sum))}</b></span><span>Mittelwert: <b>${esc(f(sum / numCount))}</b></span><span>Min: <b>${esc(f(min))}</b></span><span>Max: <b>${esc(f(max))}</b></span>`;
      s += txh`<span>Anzahl: <b>${count}</b></span>`;
    }
    this.status.innerHTML = s;
  }

  /** Visit cells in a rect; for big rects only existing cells are visited. */
  forEachInRect(rc, fn, sheet = this.sheet) {
    const area = (rc.r2 - rc.r1 + 1) * (rc.c2 - rc.c1 + 1);
    if (area > sheet.cells.size) {
      for (const k of sheet.cells.keys()) {
        const [r, c] = parseKey(k);
        if (r >= rc.r1 && r <= rc.r2 && c >= rc.c1 && c <= rc.c2) fn(r, c);
      }
    } else {
      for (let r = rc.r1; r <= rc.r2; r++) for (let c = rc.c1; c <= rc.c2; c++) if (sheet.get(r, c)) fn(r, c);
    }
  }

  renderTabs() {
    this.tabs.innerHTML = '';
    this.wb.sheets.forEach((s, i) => {
      const t = document.createElement('button');
      const home = this.editing && this.editing.si === i && i !== this.si;
      t.className = 'tab' + (i === this.si ? ' on' : '') + (home ? ' home' : '');
      t.textContent = s.name;
      t.title = home ? txt('Hier wird gerade die Formel bearbeitet') : txt('Doppelklick zum Umbenennen, Rechtsklick zum Duplizieren oder Löschen');
      t.dataset.i = String(i);
      // While a formula waits for a reference, a tab switches sheets without ending the edit.
      let point = false;
      t.onmousedown = (e) => {
        point = !!this.editing && (this.canPoint() || this.editing.si !== this.si);
        if (point) e.preventDefault(); // keep the focus in the formula
      };
      t.onclick = () => {
        if (point) return i !== this.si && this.pointSheet(i);
        if (i !== this.si) this.loadSheet(i);
      };
      t.ondblclick = () => this.renameSheet(i, t);
      t.oncontextmenu = (e) => {
        e.preventDefault();
        if (Date.now() - this.pressedAt < 1000) return; // already opened by a long press
        this.openTabMenu(e, i);
      };
      this.tabs.appendChild(t);
    });
    const add = document.createElement('button');
    add.className = 'tab add';
    add.textContent = '+';
    add.title = txt('Tabellenblatt hinzufügen');
    add.onclick = () => this.addSheet();
    this.tabs.appendChild(add);
  }

  // ---------------------------------------------------------------- sheets

  addSheet() {
    let n = this.wb.sheets.length + 1;
    while (this.wb.sheetIndex(txt('Tabelle') + n, 0) >= 0) n++;
    this.wb.sheets.push(new Sheet(txt('Tabelle') + n));
    this.markDirty();
    this.loadSheet(this.wb.sheets.length - 1);
  }

  renameSheet(i, tab) {
    const input = document.createElement('input');
    input.className = 'tab-edit';
    input.value = this.wb.sheets[i].name;
    tab.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      const name = input.value.trim().replace(/[\\/?*[\]:]/g, '');
      const old = this.wb.sheets[i].name;
      const taken = this.wb.sheets.some((s, j) => j !== i && s.name.toLowerCase() === name.toLowerCase());
      if (ok && name && name !== old && !taken) {
        this.wb.sheets[i].name = name;
        for (const s of this.wb.sheets)
          for (const [k, cell] of s.cells) {
            const raw = isFormula(cell.raw) ? renameSheetInFormula(cell.raw, old, name) : cell.raw;
            if (raw !== cell.raw) s.cells.set(k, { ...cell, raw }); // never mutate cells in place (undo snapshots share them)
          }
        this.wb.invalidate();
        this.markDirty();
      }
      this.renderTabs();
      this.update();
      this.viewport.focus({ preventScroll: true });
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    };
    input.onblur = () => finish(true);
  }

  /** Menu on a sheet tab: rename, duplicate, delete. */
  openTabMenu(e, i) {
    if (this.editing) this.commitEdit();
    const items = [
      [txt('Umbenennen'), () => {
        const tab = this.tabs.querySelector(`.tab[data-i="${i}"]`);
        if (tab) this.renameSheet(i, tab);
      }],
      [txt('Duplizieren'), () => this.duplicateSheet(i)],
    ];
    if (this.wb.sheets.length > 1) items.push(null, [txt('Löschen'), () => this.deleteSheet(i)]);
    this.showMenu(e, items);
  }

  /** Put a copy of sheet i right after it ("Tabelle1 (Kopie)") and show it. */
  duplicateSheet(i) {
    this.commitEdit();
    const src = this.wb.sheets[i];
    const base = src.name.replace(/ \((?:Kopie|copy)(?: \d+)?\)$/, '').slice(0, 90);
    let n = 1;
    let name;
    do name = txt`${base} (Kopie${n > 1 ? ` ${n}` : ''})`, n++;
    while (this.wb.sheetIndex(name, 0) >= 0);
    const copy = new Sheet(name);
    copy.cells = new Map(src.cells); // cells are never mutated in place, so sharing them is safe
    copy.colWidths = new Map(src.colWidths);
    copy.maxRow = src.maxRow;
    copy.maxCol = src.maxCol;
    this.wb.sheets.splice(i + 1, 0, copy);
    // Sheets after the copy moved one place on: keep undo/redo and the clipboard pointing at the right ones.
    const shift = (s) => (s > i ? s + 1 : s);
    for (const e of [...this.undoStack, ...this.redoStack]) {
      if (e.kind === 'structure') e.sheet = shift(e.sheet);
      else {
        e.changes = e.changes.map((ch) => ({ ...ch, sheet: shift(ch.sheet) }));
        e.inverse = e.inverse.map((ch) => ({ ...ch, sheet: shift(ch.sheet) }));
      }
    }
    if (this.clip) this.clip.sheet = shift(this.clip.sheet);
    this.wb.invalidate();
    this.markDirty();
    this.loadSheet(i + 1);
  }

  deleteSheet(i) {
    if (this.wb.sheets.length < 2) return;
    if (!confirm(txt`Tabellenblatt „${this.wb.sheets[i].name}“ löschen? Das kann nicht rückgängig gemacht werden.`)) return;
    this.wb.sheets.splice(i, 1);
    this.wb.invalidate();
    this.undoStack = [];
    this.redoStack = [];
    this.clip = null;
    this.markDirty();
    this.loadSheet(Math.min(this.si, this.wb.sheets.length - 1));
  }

  // ---------------------------------------------------------------- changes & history

  applyChanges(changes) {
    if (!changes.length) return;
    const inverse = this.wb.apply(changes);
    this.pushHistory({ kind: 'cells', changes, inverse });
    this.afterChange(changes);
  }

  pushHistory(e) {
    this.undoStack.push(e);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }

  afterChange(changes) {
    for (const ch of changes) if (ch.sheet === this.si) this.ensureSize(ch.r, ch.c);
    // A font size may have changed how tall a row is.
    const sized = (cell) => (validPt(cell?.style?.sz) ?? 0) > DEFAULT_PT;
    if (this.sheet.filter || changes.some((ch) => ch.sheet === this.si && (sized(ch.cell) || ch.cell?.style?.wrap || this.rowHt.has(ch.r)))) this.layout();
    this.markDirty();
    this.update();
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return;
    this.redoStack.push(e);
    if (e.kind === 'structure') return this.restoreStructure(e.before, e.sheet, e.selBefore);
    this.wb.apply(e.inverse);
    this.jumpTo(e.inverse);
    this.afterChange(e.inverse);
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return;
    this.undoStack.push(e);
    if (e.kind === 'structure') return this.restoreStructure(e.after, e.sheet, e.selAfter);
    this.wb.apply(e.changes);
    this.jumpTo(e.changes);
    this.afterChange(e.changes);
  }

  restoreStructure(snap, sheet, sel) {
    this.commitEdit(false);
    this.wb.restore(snap);
    if (sheet !== this.si) this.loadSheet(sheet);
    [this.anchor, this.focus] = sel;
    this.afterStructure();
  }

  afterStructure(dropClip = true) {
    if (dropClip) this.clip = null;
    this.rowCount = Math.max(this.rowCount, this.sheet.maxRow + 100);
    this.colCount = Math.max(this.colCount, this.sheet.maxCol + 5);
    this.layout();
    this.markDirty();
    this.scrollIntoView(this.anchor);
    this.update();
  }

  /** Whether the selection covers entire columns (all rows) / entire rows (all columns). */
  isFullCols(sel = this.selRect()) {
    return sel.r1 === 0 && sel.r2 >= this.rowCount - 1;
  }
  isFullRows(sel = this.selRect()) {
    return sel.c1 === 0 && sel.c2 >= this.colCount - 1;
  }

  /** The rows/columns an insert/delete applies to: the selected ones, or the active one for whole-row/column selections. */
  structSpan(axis) {
    const sel = this.selRect();
    const whole = axis === 'row' ? this.isFullCols(sel) : this.isFullRows(sel);
    if (whole) return { start: axis === 'row' ? this.anchor.r : this.anchor.c, n: 1 };
    return axis === 'row' ? { start: sel.r1, n: sel.r2 - sel.r1 + 1 } : { start: sel.c1, n: sel.c2 - sel.c1 + 1 };
  }

  /** Insert rows/columns before or after the selection, or delete the selected ones. */
  insertOrDelete(axis, op) {
    this.commitEdit();
    const { start, n } = this.structSpan(axis);
    const before = this.wb.snapshot();
    const selBefore = [this.anchor, this.focus];
    if (op === 'delete') this.wb.insertOrDelete(this.si, axis, start, -n);
    else this.wb.insertOrDelete(this.si, axis, op === 'before' ? start : start + n, n);
    if (op === 'after') {
      // Select the newly inserted rows/columns.
      const shift = (p) => (axis === 'row' ? { r: p.r + n, c: p.c } : { r: p.r, c: p.c + n });
      if (axis === 'row' ? !this.isFullCols() : !this.isFullRows()) {
        this.anchor = shift(this.anchor);
        this.focus = shift(this.focus);
      }
    }
    this.pushHistory({ kind: 'structure', before, after: this.wb.snapshot(), sheet: this.si, selBefore, selAfter: [this.anchor, this.focus] });
    this.afterStructure();
  }

  // Right-click menu
  menu = $('ctxmenu');

  openMenu(e, what) {
    e.preventDefault();
    this.commitEdit();
    const sel = this.selRect();
    if (what === 'col') {
      const c = this.cellFromEvent(e).c;
      if (!(this.isFullCols(sel) && c >= sel.c1 && c <= sel.c2)) {
        this.anchor = { r: 0, c };
        this.focus = { r: this.rowCount - 1, c };
      }
    } else if (what === 'row') {
      const r = this.cellFromEvent(e).r;
      if (!(this.isFullRows(sel) && r >= sel.r1 && r <= sel.r2)) {
        this.anchor = { r, c: 0 };
        this.focus = { r, c: this.colCount - 1 };
      }
    } else {
      const p = this.cellFromEvent(e);
      if (p.r < sel.r1 || p.r > sel.r2 || p.c < sel.c1 || p.c > sel.c2) this.anchor = this.focus = p;
    }
    this.render();

    const rows = this.structSpan('row').n;
    const cols = this.structSpan('col').n;
    const zeilen = (n) => (n === 1 ? txt('1 Zeile') : txt`${n} Zeilen`);
    const spalten = (n) => (n === 1 ? txt('1 Spalte') : txt`${n} Spalten`);
    const key = (k) => (isMac ? '⌘' + k : txt('Strg+') + k);
    const items = [
      [txt('Ausschneiden'), () => this.menuCopy(true), key('X')],
      [txt('Kopieren'), () => this.menuCopy(false), key('C')],
      [txt('Einfügen'), () => this.menuPaste(false), key('V')],
      [txt('Nur Werte einfügen'), () => this.menuPaste(true)],
    ];
    // Copied whole columns/rows can also go in as new ones, moving the others aside.
    const clip = this.clip;
    if (clip?.whole === 'col' && !clip.cut && what !== 'row')
      items.push([txt`Kopierte ${spalten(clip.rows[0].length)} links einfügen`, () => this.pasteWhole(clip, true)]);
    if (clip?.whole === 'row' && !clip.cut && what !== 'col')
      items.push([txt`Kopierte ${zeilen(clip.rows.length)} oberhalb einfügen`, () => this.pasteWhole(clip, true)]);
    items.push(null);
    const showRows = what !== 'col';
    const showCols = what !== 'row';
    if (showRows)
      items.push(
        [txt`${zeilen(rows)} oberhalb einfügen`, () => this.insertOrDelete('row', 'before')],
        [txt`${zeilen(rows)} unterhalb einfügen`, () => this.insertOrDelete('row', 'after')],
        [txt`${zeilen(rows)} löschen`, () => this.insertOrDelete('row', 'delete')],
      );
    if (showRows && showCols) items.push(null);
    if (showCols)
      items.push(
        [txt`${spalten(cols)} links einfügen`, () => this.insertOrDelete('col', 'before')],
        [txt`${spalten(cols)} rechts einfügen`, () => this.insertOrDelete('col', 'after')],
        [txt`${spalten(cols)} löschen`, () => this.insertOrDelete('col', 'delete')],
      );
    // Hiding and grouping: on the headers.
    for (const axis of what === 'row' ? ['row'] : what === 'col' ? ['col'] : []) {
      const n = axis === 'row' ? zeilen(rows) : spalten(cols);
      items.push(null, [txt`${n} ausblenden`, () => this.hide(axis)]);
      if (this.hasHiddenNear(axis)) items.push([axis === 'row' ? txt('Zeilen einblenden') : txt('Spalten einblenden'), () => this.unhide(axis)]);
      items.push([txt`${n} gruppieren`, () => this.group(axis)]);
      if (this.hasGroup(axis)) items.push([txt('Gruppierung aufheben'), () => this.ungroup(axis)]);
    }
    items.push(null, [txt('Inhalte löschen'), () => this.clearSelection(), txt('Entf')], [txt('Formate löschen'), () => this.clearFormats()]);
    if (what === 'cell') {
      const a = this.anchor;
      const note = this.sheet.get(a.r, a.c)?.note;
      items.push(
        null,
        [note ? txt('Notiz bearbeiten …') : txt('Notiz einfügen …'), () => this.editNote()],
        [this.sheet.mergeAt(a.r, a.c) ? txt('Verbund aufheben') : txt('Zellen verbinden'), () => this.toggleMerge()],
        [txt('Sortieren A → Z'), () => this.quickSort(1)],
        [txt('Sortieren Z → A'), () => this.quickSort(-1)],
        [this.sheet.filter ? txt('Filter aus') : txt('Filter ein'), () => this.toggleFilter()],
      );
      if (this.dvAt(a.r, a.c)) items.push([txt('Auswahlliste bearbeiten …'), () => this.openListDialog()]);
      if (this.sheet.get(a.r, a.c)?.style?.cb) items.push([txt('Kontrollkästchen entfernen'), () => this.removeCheckboxes()]);
    }

    this.showMenu(e, items);
  }

  /** Show the right-click menu at the pointer. items: [label, action, shortcut?] or null for a divider. */
  showMenu(e, items) {
    const m = this.menu;
    m.innerHTML = '';
    for (const it of items) {
      if (!it) {
        m.appendChild(document.createElement('hr'));
        continue;
      }
      const b = document.createElement('button');
      b.setAttribute('role', 'menuitem');
      b.textContent = it[0];
      if (it[2]) {
        const k = document.createElement('kbd');
        k.textContent = it[2];
        b.appendChild(k);
      }
      b.onclick = () => {
        this.closeMenu();
        it[1]();
      };
      m.appendChild(b);
    }
    m.style.display = 'block';
    const w = m.offsetWidth;
    const h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(e.clientX, window.innerWidth - w - 4)) + 'px';
    m.style.top = Math.max(4, Math.min(e.clientY, window.innerHeight - h - 4)) + 'px';
  }

  /** Copy/cut from the menu: our own clipboard always, the system one where the browser allows it. */
  menuCopy(cut) {
    const text = this.takeClip(cut);
    navigator.clipboard?.writeText(text).catch(() => {});
  }

  /** Paste from the menu. Reading the system clipboard may be refused; then use our own copy. */
  async menuPaste(valuesOnly) {
    let text = null;
    try {
      text = await navigator.clipboard.readText();
    } catch {}
    if (text == null || text === '') text = this.clip?.text ?? null;
    if (text == null) return this.toast(txt`Der Browser lässt das Menü nicht einfügen. Bitte ${isMac ? '⌘' : txt('Strg+')}V drücken.`);
    this.pasteText(text, valuesOnly);
  }

  toast(text) {
    let t = $('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.remove('on'), 3500);
  }

  closeMenu() {
    if (this.menu.style.display !== 'block') return;
    this.menu.style.display = 'none';
    this.viewport.focus({ preventScroll: true });
  }

  jumpTo(changes) {
    const first = changes[changes.length - 1];
    if (!first) return;
    if (first.sheet !== this.si) this.loadSheet(first.sheet);
    this.select({ r: first.r, c: first.c });
  }

  markDirty() {
    this.dirty = true;
    this.saveSoon(1000);
  }

  // Saving itself (flush, leave, conflicts): shared/autosave.js.
  docName() { return this.filename; }
  docData() { return toData(this.wb); }
  showDoc(doc, keepPlace) { this.openDoc(doc, keepPlace); }
  saveStatus(text, error) { this.showSaved(text, error); }
  /** False when the entry is not allowed in its cell and stays open. */
  commitPending() {
    finishTyping();
    return this.commitEdit() !== 'kept';
  }

  /** Load the newest version if someone else changed the table and we have nothing unsaved. */
  async refresh() {
    if (this.docId === null || this.unsaved || this.editing) return;
    try {
      const doc = await getWorkbook(this.docId);
      if (doc.id === this.docId && doc.version > this.version && !this.unsaved && !this.editing) this.openDoc(doc, true);
    } catch { /* offline: keep what we have */ }
  }

  rename() {
    const name = prompt(txt('Name der Tabelle:'), this.filename)?.trim().replace(/\s+/g, ' ');
    if (!name || name === this.filename) return;
    this.filename = name.slice(0, 120);
    document.title = txt`${this.filename} · Tabellen`;
    this.markDirty();
    this.update();
  }

  // ---------------------------------------------------------------- selection

  select(p, extend = false) {
    let r = Math.max(0, p.r);
    let c = Math.max(0, p.c);
    this.ensureSize(r, c);
    const m = this.sheet.mergeAt(r, c);
    if (extend) this.focus = { r, c };
    else if (m) {
      // A merged area is selected as a whole, with its top left cell active.
      this.anchor = { r: m.r1, c: m.c1 };
      this.focus = { r: m.r2, c: m.c2 };
      [r, c] = [m.r1, m.c1];
    } else this.anchor = this.focus = { r, c };
    this.scrollIntoView(extend ? this.focus : { r, c });
    this.update();
  }

  /** Where an arrow key goes from p: past hidden rows/columns and out of merged areas. */
  step(p, dr, dc, extend) {
    let { r, c } = p;
    const m = !extend && this.sheet.mergeAt(this.anchor.r, this.anchor.c);
    if (m) {
      // Leave a merged area from its edge.
      if (dr > 0) r = m.r2;
      if (dr < 0) r = m.r1;
      if (dc > 0) c = m.c2;
      if (dc < 0) c = m.c1;
      if (dr === 0) r = m.r1;
      if (dc === 0) c = m.c1;
    }
    if (Math.abs(dr) === 1) r = this.nextVisible('row', r, dr);
    else if (dr) r = Math.max(0, r + dr);
    if (dc) c = this.nextVisible('col', c, dc);
    return { r, c };
  }

  scrollIntoView(p) {
    const vp = this.viewport;
    const fz = this.frozen();
    const viewH = vp.clientHeight - HDR_H;
    const viewW = vp.clientWidth - HDR_W;
    if (p.r >= fz.r) {
      const top = this.rowTop(p.r);
      const rowH = this.rowHeight(p.r);
      if (top - fz.h < vp.scrollTop) vp.scrollTop = top - fz.h;
      else if (top + rowH > vp.scrollTop + viewH) vp.scrollTop = top + rowH - viewH;
    }
    if (p.c >= fz.c) {
      const left = this.colLeft[p.c];
      const w = this.colWidth(p.c);
      if (left - fz.w < vp.scrollLeft) vp.scrollLeft = left - fz.w;
      else if (left + w > vp.scrollLeft + viewW) vp.scrollLeft = Math.min(left - fz.w, left + w - viewW);
    }
  }

  /** The next row/column from i in direction d (±1) that is not hidden. */
  nextVisible(axis, i, d) {
    const hidden = (k) => (axis === 'row' ? this.isRowHidden(k) : this.sheet.hiddenCols.has(k));
    let k = i + d;
    while (k >= 0 && hidden(k) && Math.abs(k - i) < 100000) k += d;
    return k < 0 ? (hidden(0) ? i : 0) : k;
  }

  /** Ctrl/Cmd+arrow: jump to the edge of the current data region. */
  edge(p, dr, dc) {
    const has = (r, c) => !!this.sheet.get(r, c);
    const maxR = Math.max(this.sheet.maxRow, 0);
    const maxC = Math.max(this.sheet.maxCol, 0);
    const inside = (r, c) => r >= 0 && c >= 0 && r <= maxR && c <= maxC;
    let { r, c } = p;
    if (has(r, c) && inside(r + dr, c + dc) && has(r + dr, c + dc)) {
      while (inside(r + dr, c + dc) && has(r + dr, c + dc)) [r, c] = [r + dr, c + dc];
    } else {
      [r, c] = [r + dr, c + dc];
      while (inside(r, c) && !has(r, c)) [r, c] = [r + dr, c + dc];
      if (!inside(r, c)) [r, c] = [dr ? (dr > 0 ? maxR : 0) : p.r, dc ? (dc > 0 ? maxC : 0) : p.c];
    }
    return { r: Math.max(0, r), c: Math.max(0, c) };
  }

  /** Grid position under a screen point; frozen rows/columns are where they are drawn, not where they scrolled to. */
  pointToGrid(clientX, clientY) {
    const vp = this.viewport;
    const box = vp.getBoundingClientRect();
    const fz = this.frozen();
    let x = clientX - box.left - HDR_W;
    let y = clientY - box.top - HDR_H;
    if (!(fz.c && x >= 0 && x < fz.w)) x += vp.scrollLeft;
    if (!(fz.r && y >= 0 && y < fz.h)) y += vp.scrollTop;
    return { x, y };
  }

  cellFromEvent(e) {
    const { x, y } = this.pointToGrid(e.clientX, e.clientY);
    return { r: Math.max(0, Math.min(this.rowCount - 1, this.rowAt(Math.max(0, y)))), c: this.colAt(Math.max(0, x)) };
  }

  // ---------------------------------------------------------------- editing

  startEdit(text, mode = 'edit') {
    const { r, c } = this.anchor;
    const cur = this.sheet.get(r, c);
    const original = cur?.raw ?? '';
    this.editing = { r, c, mode, original, fmt: cur?.fmt, si: this.si };
    this.pointing = null;
    this.editor.value = text ?? toEditText(original, cur?.fmt);
    this.fx.value = this.editor.value;
    this.render();
    this.editor.focus({ preventScroll: true });
    const n = this.editor.value.length;
    this.editor.setSelectionRange(n, n);
    this.sizeEditor();
  }

  /** Put the editor's cursor at a screen x position (the character nearest to it). */
  caretAt(clientX) {
    const ed = this.editor;
    const text = ed.value;
    if (!text) return;
    const cs = getComputedStyle(ed);
    const ctx = (this.measureCtx ??= document.createElement('canvas').getContext('2d'));
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const x = clientX - ed.getBoundingClientRect().left - parseFloat(cs.borderLeftWidth) - parseFloat(cs.paddingLeft) + ed.scrollLeft;
    let pos = text.length;
    for (let i = 0; i < text.length; i++) {
      const mid = (ctx.measureText(text.slice(0, i)).width + ctx.measureText(text.slice(0, i + 1)).width) / 2;
      if (x < mid) {
        pos = i;
        break;
      }
    }
    ed.setSelectionRange(pos, pos);
  }

  sizeEditor() {
    this.editor.style.width = '0px';
    this.editor.style.width = this.editor.scrollWidth + 6 + 'px';
  }

  /** Commit (or cancel) the active edit. Returns true if an edit was active. */
  commitEdit(save = true) {
    const ed = this.editing;
    if (!ed) return false;
    this.editing = null;
    this.pointing = null;
    this.hideSuggest();
    let text = this.editor.value;
    if (this.si !== ed.si) {
      // References were picked on another sheet: go back to the cell being edited.
      this.loadSheet(ed.si);
      this.anchor = { r: ed.r, c: ed.c };
      this.focus = { r: ed.r, c: ed.c };
      this.scrollIntoView(this.anchor);
    }
    if (save && text !== toEditText(ed.original, ed.fmt) && !this.listAllows(ed.r, ed.c, text)) {
      // Not an entry of the cell's list: keep editing, like Excel.
      this.editing = ed;
      this.toast(txt`„${text.trim()}“ steht nicht in der Auswahlliste dieser Zelle.`);
      this.editor.focus({ preventScroll: true });
      return 'kept';
    }
    if (save && text !== toEditText(ed.original, ed.fmt)) {
      if (isFormula(text)) {
        // Auto-close parentheses (function names are upper-cased while converting).
        const open = (text.match(/\(/g)?.length ?? 0) - (text.match(/\)/g)?.length ?? 0);
        if (open > 0) text += ')'.repeat(open);
      }
      const raw = fromInput(text); // German input (1,5 / =SUMME(A1;2)) → stored canonical form
      const cell = this.sheet.get(ed.r, ed.c);
      let fmt = cell?.fmt;
      if (!fmt && !isFormula(raw) && /%\s*$/.test(raw) && typeof parseLiteral(raw) === 'number') fmt = '0%';
      const dateFmt = inputFormat(text);
      if (dateFmt && !(fmt && isDateFormat(fmt))) fmt = dateFmt;
      const next = copyWith(cell, raw);
      if (next && fmt) next.fmt = fmt;
      this.applyChanges([{ sheet: ed.si, r: ed.r, c: ed.c, cell: next }]);
    }
    this.update();
    this.viewport.focus({ preventScroll: true });
    return true;
  }

  onEditorInput(src) {
    const other = src === this.editor ? this.fx : this.editor;
    other.value = src.value;
    this.pointing = null;
    this.sizeEditor();
    this.showSuggest(src);
    this.update();
  }

  /** Whether clicking a cell should insert a reference into the formula being edited. */
  canPoint() {
    const ed = this.editing;
    if (!ed) return false;
    const input = document.activeElement === this.fx ? this.fx : this.editor;
    const v = input.value;
    if (!v.startsWith('=')) return false;
    const caret = input.selectionStart ?? v.length;
    if (this.pointing && this.pointing.end === caret) return true;
    const before = v.slice(0, caret).trimEnd();
    return /[=(;+\-*/^&<>:]$/.test(before);
  }

  insertRef(from, to) {
    const input = document.activeElement === this.fx ? this.fx : this.editor;
    const v = input.value;
    let start;
    let end;
    if (this.pointing) ({ start, end } = this.pointing);
    else start = end = input.selectionStart ?? v.length;
    const r1 = Math.min(from.r, to.r), r2 = Math.max(from.r, to.r);
    const c1 = Math.min(from.c, to.c), c2 = Math.max(from.c, to.c);
    const prefix = this.editing && this.editing.si !== this.si ? sheetPrefix(this.sheet.name) : '';
    const ref = prefix + (r1 === r2 && c1 === c2 ? addr(r1, c1) : addr(r1, c1) + ':' + addr(r2, c2));
    input.value = v.slice(0, start) + ref + v.slice(end);
    this.pointing = { start, end: start + ref.length, from };
    input.setSelectionRange(start + ref.length, start + ref.length);
    this.onEditorInputSync(input);
  }

  /** Switch sheets in the middle of a formula, to pick a reference there. The formula bar keeps the text. */
  pointSheet(si) {
    const input = document.activeElement === this.fx ? this.fx : this.editor;
    const pos = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? pos;
    this.hideSuggest();
    this.loadSheet(si, true);
    if (si === this.editing.si) {
      const { r, c } = this.editing;
      this.anchor = { r, c };
      this.focus = { r, c };
      this.scrollIntoView(this.anchor);
      this.update();
    }
    const target = si === this.editing.si ? input : this.fx;
    target.focus({ preventScroll: true });
    target.setSelectionRange(pos, end);
  }

  onEditorInputSync(src) {
    (src === this.editor ? this.fx : this.editor).value = src.value;
    this.sizeEditor();
    this.update();
  }

  // Function name autocomplete
  suggestIndex = 0;
  showSuggest(input) {
    const v = input.value;
    const caret = input.selectionStart ?? v.length;
    const m = /(?:^=|[=(;+\-*/^&<> ])([A-Za-zÄÖÜäöü]+)$/.exec(v.slice(0, caret));
    if (!v.startsWith('=') || !m) return this.hideSuggest();
    const prefix = m[1].toUpperCase();
    const list = SHOWN_NAMES.filter((n) => n.startsWith(prefix)).slice(0, 8);
    if (!list.length) return this.hideSuggest();
    this.suggestIndex = 0;
    this.suggest.innerHTML = list.map((n, i) => `<div class="${i === 0 ? 'on' : ''}" data-fn="${n}">${n}</div>`).join('');
    const box = input.getBoundingClientRect();
    this.suggest.style.left = box.left + 'px';
    this.suggest.style.top = box.bottom + 2 + 'px';
    this.suggest.style.display = 'block';
    this.suggest.dataset.prefixLen = String(m[1].length);
  }

  hideSuggest() {
    this.suggest.style.display = 'none';
  }

  suggestOpen() {
    return this.suggest.style.display === 'block';
  }

  acceptSuggest(name) {
    const input = document.activeElement === this.fx ? this.fx : this.editor;
    const items = [...this.suggest.children];
    const fn = name ?? items[this.suggestIndex]?.dataset.fn;
    if (!fn) return;
    const caret = input.selectionStart ?? input.value.length;
    const start = caret - Number(this.suggest.dataset.prefixLen);
    input.value = input.value.slice(0, start) + fn + '(' + input.value.slice(caret);
    const pos = start + fn.length + 1;
    input.setSelectionRange(pos, pos);
    this.onEditorInputSync(input);
    this.hideSuggest();
    if (this.editing) this.editing.mode = 'edit';
  }

  // ---------------------------------------------------------------- operations

  clearSelection() {
    const changes = [];
    this.forEachInRect(this.selRect(), (r, c) => {
      const cell = this.sheet.get(r, c);
      changes.push({ sheet: this.si, r, c, cell: copyWith(cell, '') }); // keeps formatting, like Excel
    });
    this.applyChanges(changes);
  }

  /**
   * Re-format every cell in the selection. Huge selections (whole columns/rows) only touch
   * cells that already exist, since formatting a million empty cells isn't useful here.
   */
  formatSelection(update) {
    const sel = this.selRect();
    const changes = [];
    const visit = (r, c) => {
      const cell = this.sheet.get(r, c);
      const next = update({ ...(cell ?? { raw: '' }) }, r, c);
      if (!cell && (!next || !hasFormatting(next))) return;
      changes.push({ sheet: this.si, r, c, cell: next });
    };
    const area = (sel.r2 - sel.r1 + 1) * (sel.c2 - sel.c1 + 1);
    if (area > 5000) this.forEachInRect(sel, visit);
    else for (let r = sel.r1; r <= sel.r2; r++) for (let c = sel.c1; c <= sel.c2; c++) visit(r, c);
    this.applyChanges(changes);
  }

  setFormat(fmt) {
    this.formatSelection((cell) => ({ ...cell, fmt: fmt || undefined }));
  }

  restyle(update) {
    this.commitEdit();
    this.formatSelection((cell, r, c) => ({ ...cell, style: cleanStyle(update({ ...(cell.style ?? {}) }, r, c)) }));
  }

  get activeStyle() {
    return this.sheet.get(this.anchor.r, this.anchor.c)?.style ?? {};
  }

  /** Bold/italic/underline/strikethrough: toggled based on the active cell, like Excel. */
  toggleStyle(key) {
    const on = !this.activeStyle[key];
    this.restyle((st) => ({ ...st, [key]: on }));
  }

  setAlign(align) {
    const next = this.activeStyle.align === align ? undefined : align;
    this.restyle((st) => ({ ...st, align: next }));
  }

  setColor(which, hex) {
    this.restyle((st) => ({ ...st, [which]: hex }));
  }

  setBorders(preset) {
    const sel = this.selRect();
    const black = '#000000';
    this.restyle((st, r, c) => {
      if (preset === 'none') return { ...st, border: undefined };
      const b = { ...(st.border ?? {}) };
      if (preset === 'all') Object.assign(b, { t: black, r: black, b: black, l: black });
      if ((preset === 'outer' || preset === 'top') && r === sel.r1) b.t = black;
      if ((preset === 'outer' || preset === 'bottom') && r === sel.r2) b.b = black;
      if (preset === 'outer' && c === sel.c1) b.l = black;
      if (preset === 'outer' && c === sel.c2) b.r = black;
      return { ...st, border: b };
    });
  }

  /** Remove all formatting (styles and number formats), keeping content. */
  clearFormats() {
    this.commitEdit();
    this.formatSelection((cell) => (cell.raw === '' && !cell.note ? undefined : { raw: cell.raw, cached: cell.cached, note: cell.note }));
  }

  // Color palette popover
  palette = $('palette');
  paletteFor = 'color';

  openPalette(which, button) {
    if (this.palette.style.display === 'block' && this.paletteFor === which) return this.closePalette();
    this.paletteFor = which;
    $('pal-none').textContent = which === 'color' ? txt('Automatisch') : txt('Keine Füllung');
    const box = button.getBoundingClientRect();
    this.palette.style.top = box.bottom + 4 + 'px';
    this.palette.style.display = 'block';
    // Under the button, but kept on screen (on phones the button can sit near the right edge).
    const w = this.palette.offsetWidth;
    this.palette.style.left = Math.max(8, Math.min(box.left, innerWidth - w - 8)) + 'px';
  }

  closePalette() {
    this.palette.style.display = 'none';
  }

  pickColor(hex) {
    this.closePalette();
    if (hex) $(this.paletteFor === 'color' ? 'st-color-bar' : 'st-fill-bar').style.background = hex;
    this.setColor(this.paletteFor, hex);
    this.viewport.focus({ preventScroll: true });
  }

  bindFormatBar() {
    for (const k of ['b', 'i', 'u', 's']) $('st-' + k).onclick = () => this.toggleStyle(k);
    for (const a of ['left', 'center', 'right']) $('st-' + a).onclick = () => this.setAlign(a);
    $('st-color').onclick = (e) => this.openPalette('color', e.currentTarget);
    $('st-fill').onclick = (e) => this.openPalette('fill', e.currentTarget);
    const borders = $('st-border');
    borders.onchange = () => {
      if (borders.value) this.setBorders(borders.value);
      borders.value = '';
      this.viewport.focus({ preventScroll: true });
    };
    $('st-clear').onclick = () => this.clearFormats();
    $('st-wrap').onclick = () => this.toggleWrap();
    $('st-merge').onclick = () => this.toggleMerge();
    const va = $('st-va');
    va.onchange = () => {
      this.setVAlign(va.value);
      this.viewport.focus({ preventScroll: true });
    };
    const fontSel = $('st-font');
    for (const name of Object.keys(FONTS)) fontSel.add(new Option(name, name));
    fontSel.onchange = () => {
      const name = fontSel.value || undefined;
      this.restyle((st) => ({ ...st, font: name }));
      this.viewport.focus({ preventScroll: true });
    };
    const sizeSel = $('st-size');
    for (const n of SIZES) sizeSel.add(new Option(String(n), String(n)));
    sizeSel.onchange = () => {
      const pt = Number(sizeSel.value);
      this.restyle((st) => ({ ...st, sz: pt === DEFAULT_PT ? undefined : pt }));
      this.viewport.focus({ preventScroll: true });
    };

    const COLORS = [
      '#000000', '#434343', '#666666', '#999999', '#cccccc', '#efefef', '#ffffff',
      '#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0',
      '#0070c0', '#002060', '#7030a0', '#f4b183', '#fde9d9', '#fff2cc', '#e2efda',
      '#ddebf7', '#dae3f3', '#ede7f6', '#fce4ec', '#d9d9d9', '#bdd7ee', '#c6e0b4',
    ];
    const grid = $('pal-grid');
    grid.innerHTML = COLORS.map((c) => `<button class="sw" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('');
    grid.onclick = (e) => {
      const c = (e.target).dataset.color;
      if (c) this.pickColor(c);
    };
    $('pal-none').onclick = () => this.pickColor(undefined);
    const custom = $('pal-custom');
    custom.onchange = () => this.pickColor(custom.value);
    window.addEventListener('mousedown', (e) => {
      const t = e.target;
      if (!this.palette.contains(t) && !$('st-color').contains(t) && !$('st-fill').contains(t)) this.closePalette();
    });
  }

  autoSum(fn) {
    const sel = this.selRect();
    const num = (r, c) => typeof this.wb.getValue(this.si, r, c) === 'number';
    if (sel.r1 === sel.r2 && sel.c1 === sel.c2) {
      const { r, c } = this.anchor;
      let rr = r - 1;
      while (rr >= 0 && num(rr, c)) rr--;
      let range = '';
      if (rr < r - 1) range = addr(rr + 1, c) + ':' + addr(r - 1, c);
      else {
        let cc = c - 1;
        while (cc >= 0 && num(r, cc)) cc--;
        if (cc < c - 1) range = addr(r, cc + 1) + ':' + addr(r, c - 1);
      }
      const name = functionName(fn);
      this.startEdit(`=${name}(${range})`, 'edit');
      if (!range) this.editor.setSelectionRange(name.length + 2, name.length + 2);
      return;
    }
    const changes = [];
    if (sel.r2 > sel.r1) {
      for (let c = sel.c1; c <= sel.c2; c++)
        changes.push({ sheet: this.si, r: sel.r2 + 1, c, cell: this.formulaCell(sel.r2 + 1, c, `=${fn}(${addr(sel.r1, c)}:${addr(sel.r2, c)})`, this.sheet.get(sel.r2, c)?.fmt) });
    } else {
      changes.push({ sheet: this.si, r: sel.r1, c: sel.c2 + 1, cell: this.formulaCell(sel.r1, sel.c2 + 1, `=${fn}(${addr(sel.r1, sel.c1)}:${addr(sel.r1, sel.c2)})`, this.sheet.get(sel.r1, sel.c2)?.fmt) });
    }
    this.applyChanges(changes);
  }

  /** New content for an existing cell, keeping its formatting; number format falls back to `fmt`. */
  formulaCell(r, c, raw, fmt) {
    const cell = copyWith(this.sheet.get(r, c), raw);
    cell.fmt ??= fmt;
    return cell;
  }

  fill(dir) {
    const sel = this.selRect();
    const changes = [];
    if (dir === 'down') {
      const srcRow = sel.r1 === sel.r2 ? sel.r1 - 1 : sel.r1;
      if (srcRow < 0) return;
      for (let c = sel.c1; c <= sel.c2; c++) {
        const src = this.sheet.get(srcRow, c);
        for (let r = srcRow + 1; r <= sel.r2; r++)
          changes.push({ sheet: this.si, r, c, cell: src ? copyWith(src, shiftFormula(src.raw, r - srcRow, 0)) : undefined });
      }
    } else {
      const srcCol = sel.c1 === sel.c2 ? sel.c1 - 1 : sel.c1;
      if (srcCol < 0) return;
      for (let r = sel.r1; r <= sel.r2; r++) {
        const src = this.sheet.get(r, srcCol);
        for (let c = srcCol + 1; c <= sel.c2; c++)
          changes.push({ sheet: this.si, r, c, cell: src ? copyWith(src, shiftFormula(src.raw, 0, c - srcCol)) : undefined });
      }
    }
    this.applyChanges(changes);
  }

  // ---------------------------------------------------------------- clipboard

  copy(e, cut) {
    e.clipboardData?.setData('text/plain', this.takeClip(cut));
    e.preventDefault();
  }

  /** Remember the selection for pasting and return it as tab-separated text. */
  takeClip(cut) {
    const sel = this.selRect();
    // Whole columns or rows are copied as such: pasting them keeps the column widths and replaces the target columns/rows.
    const fullCols = this.isFullCols(sel);
    const fullRows = this.isFullRows(sel);
    const whole = fullCols && !fullRows ? 'col' : fullRows && !fullCols ? 'row' : null;
    // Clamp the open-ended direction of whole-column/row selections to used data.
    const r2 = whole === 'row' ? sel.r2 : Math.min(sel.r2, Math.max(this.sheet.maxRow, sel.r1));
    const c2 = whole === 'col' ? sel.c2 : Math.min(sel.c2, Math.max(this.sheet.maxCol, sel.c1));
    const rows = [];
    const lines = [];
    for (let r = sel.r1; r <= r2; r++) {
      const row = [];
      const texts = [];
      for (let c = sel.c1; c <= c2; c++) {
        const cell = this.sheet.get(r, c);
        row.push(cell ? copyWith(cell, cell.raw) : undefined);
        const t = cell ? formatValue(this.wb.getValue(this.si, r, c), cell.fmt) : '';
        texts.push(/[\t\n"]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
      }
      rows.push(row);
      lines.push(texts.join('\t'));
    }
    const text = lines.join('\n');
    const widths = whole === 'col' ? Array.from({ length: c2 - sel.c1 + 1 }, (_, j) => this.sheet.colWidths.get(sel.c1 + j)) : null;
    this.clip = { text, origin: { r: sel.r1, c: sel.c1 }, rows, cut, sheet: this.si, whole, widths };
    this.update();
    return text;
  }

  paste(e) {
    e.preventDefault();
    this.pasteText(e.clipboardData?.getData('text/plain') ?? '');
  }

  /** Paste text at the selection. Our own copy keeps formulas and formatting, unless valuesOnly. */
  pasteText(text, valuesOnly = false) {
    const clip = this.clip;
    if (clip?.whole && clip.text === text && !valuesOnly) return this.pasteWhole(clip);
    const at = this.selRect();
    const changes = [];
    if (clip && clip.text === text && !valuesOnly) {
      const dr = at.r1 - clip.origin.r;
      const dc = at.c1 - clip.origin.c;
      const mover = this.cutMover(clip, dr, dc);
      if (clip.cut) {
        clip.rows.forEach((row, i) =>
          row.forEach((_, j) => changes.push({ sheet: clip.sheet, r: clip.origin.r + i, c: clip.origin.c + j, cell: undefined })),
        );
      }
      const h = clip.rows.length;
      const w = clip.rows[0]?.length ?? 0;
      if (mover) changes.push(...mover.others((si, r, c) => si === this.si && r >= at.r1 && r < at.r1 + h && c >= at.c1 && c < at.c1 + w));
      clip.rows.forEach((row, i) =>
        row.forEach((cell, j) =>
          changes.push({
            sheet: this.si,
            r: at.r1 + i,
            c: at.c1 + j,
            cell: cell ? copyWith(cell, clip.cut ? (mover ? mover.raw(cell.raw) : cell.raw) : shiftFormula(cell.raw, dr, dc)) : undefined,
          }),
        ),
      );
      if (clip.cut) this.clip = null;
    } else {
      if (valuesOnly && clip?.cut && clip.text === text) {
        // Cut + paste values: the cut cells still go away.
        clip.rows.forEach((row, i) =>
          row.forEach((_, j) => changes.push({ sheet: clip.sheet, r: clip.origin.r + i, c: clip.origin.c + j, cell: undefined })),
        );
        this.clip = null;
      }
      parseDelimited(text).forEach((row, i) =>
        row.forEach((field, j) => {
          const existing = this.sheet.get(at.r1 + i, at.c1 + j);
          const cell = copyWith(existing, fromInput(field));
          const fmt = inputFormat(field); // pasted dates stay dates
          if (cell && fmt && !(cell.fmt && isDateFormat(cell.fmt))) cell.fmt = fmt;
          changes.push({ sheet: this.si, r: at.r1 + i, c: at.c1 + j, cell });
        }),
      );
    }
    this.applyChanges(changes);
    const last = changes[changes.length - 1];
    if (last) {
      this.anchor = { r: at.r1, c: at.c1 };
      this.focus = { r: last.r, c: last.c };
      this.update();
    }
  }

  /**
   * For a cut pasted on its own sheet: formulas that point into the cut cells follow them by (dr, dc),
   * in the moved cells themselves and everywhere else. null when nothing needs to follow.
   * others(skip) gives the changes for formulas outside the cut cells, leaving out those skip(sheet, r, c) names.
   */
  cutMover(clip, dr, dc) {
    if (!clip.cut || clip.sheet !== this.si || (dr === 0 && dc === 0)) return null;
    const block = {
      r1: clip.origin.r,
      r2: clip.whole === 'col' ? Infinity : clip.origin.r + clip.rows.length - 1,
      c1: clip.origin.c,
      c2: clip.whole === 'row' ? Infinity : clip.origin.c + (clip.rows[0]?.length ?? 0) - 1,
    };
    const name = this.wb.sheets[clip.sheet].name.toLowerCase();
    const sourceFor = (si) => (sheet) => (sheet === undefined ? si === clip.sheet : sheet.toLowerCase() === name);
    const inBlock = (si, r, c) => si === clip.sheet && r >= block.r1 && r <= block.r2 && c >= block.c1 && c <= block.c2;
    return {
      raw: (raw) => moveRefs(raw, sourceFor(clip.sheet), block, dr, dc),
      others: (skip) => {
        const changes = [];
        this.wb.sheets.forEach((s, si) => {
          for (const [k, cell] of s.cells) {
            if (!isFormula(cell.raw)) continue;
            const [r, c] = parseKey(k);
            if (inBlock(si, r, c) || skip(si, r, c)) continue;
            const raw = moveRefs(cell.raw, sourceFor(si), block, dr, dc);
            if (raw !== cell.raw) changes.push({ sheet: si, r, c, cell: { ...cell, raw } });
          }
        });
        return changes;
      },
    };
  }

  /**
   * Paste copied whole columns (or rows) into the selected ones, starting at the first, with their widths.
   * insert: put them in as new columns left of (rows above) the selection, moving the rest aside.
   */
  pasteWhole(clip, insert = false) {
    this.commitEdit();
    const axis = clip.whole;
    const sel = this.selRect();
    const n = axis === 'col' ? clip.rows[0].length : clip.rows.length;
    const len = axis === 'col' ? clip.rows.length : clip.rows[0].length; // used cells along each column/row
    const at = axis === 'col' ? sel.c1 : sel.r1;
    const tr = axis === 'row' ? at : 0;
    const tc = axis === 'col' ? at : 0;
    const before = this.wb.snapshot();
    const selBefore = [this.anchor, this.focus];
    if (insert) this.wb.insertOrDelete(this.si, axis, at, n);

    const changes = [];
    const inTarget = (r, c) => (axis === 'col' ? c >= tc && c < tc + n : r >= tr && r < tr + n);
    if (clip.cut) {
      clip.rows.forEach((row, i) =>
        row.forEach((_, j) => {
          const r = clip.origin.r + i;
          const c = clip.origin.c + j;
          if (clip.sheet !== this.si || !inTarget(r, c)) changes.push({ sheet: clip.sheet, r, c, cell: undefined });
        }),
      );
    }
    // Whatever the target columns/rows hold beyond the copied part goes, so they end up exactly like the copy.
    for (const [k] of this.sheet.cells) {
      const [r, c] = parseKey(k);
      if (inTarget(r, c) && (axis === 'col' ? r >= len : c >= len)) changes.push({ sheet: this.si, r, c, cell: undefined });
    }
    const dr = tr - clip.origin.r;
    const dc = tc - clip.origin.c;
    const mover = insert ? null : this.cutMover(clip, dr, dc);
    if (mover) changes.push(...mover.others((si, r, c) => si === this.si && inTarget(r, c)));
    clip.rows.forEach((row, i) =>
      row.forEach((cell, j) =>
        changes.push({
          sheet: this.si,
          r: tr + i,
          c: tc + j,
          cell: cell ? copyWith(cell, clip.cut ? (mover ? mover.raw(cell.raw) : cell.raw) : shiftFormula(cell.raw, dr, dc)) : undefined,
        }),
      ),
    );
    this.wb.apply(changes);

    if (axis === 'col') {
      const widths = this.sheet.colWidths;
      if (clip.cut && clip.sheet === this.si) clip.widths.forEach((_, j) => widths.delete(clip.origin.c + j));
      else if (clip.cut) clip.widths.forEach((_, j) => this.wb.sheets[clip.sheet].colWidths.delete(clip.origin.c + j));
      clip.widths.forEach((w, j) => (w == null ? widths.delete(tc + j) : widths.set(tc + j, w)));
    }
    // A cut is used up; after an insert the copied place has moved, so start afresh there too.
    if (clip.cut || insert) this.clip = null;

    this.rowCount = Math.max(this.rowCount, this.sheet.maxRow + 100);
    this.colCount = Math.max(this.colCount, this.sheet.maxCol + 5);
    this.layout();
    if (axis === 'col') {
      this.anchor = { r: 0, c: tc };
      this.focus = { r: this.rowCount - 1, c: tc + n - 1 };
    } else {
      this.anchor = { r: tr, c: 0 };
      this.focus = { r: tr + n - 1, c: this.colCount - 1 };
    }
    this.pushHistory({ kind: 'structure', before, after: this.wb.snapshot(), sheet: this.si, selBefore, selAfter: [this.anchor, this.focus] });
    this.markDirty();
    this.update();
  }

  // ---------------------------------------------------------------- events

  bind() {
    const vp = this.viewport;
    vp.addEventListener('scroll', () => {
      const nearBottom = vp.scrollTop + vp.clientHeight > this.rowTop(this.rowCount) - 400;
      const nearRight = vp.scrollLeft + vp.clientWidth > this.colLeft[this.colCount] - 300;
      if (nearBottom) this.rowCount += 200;
      if (nearRight) this.colCount += 10;
      if (nearBottom || nearRight) this.layout();
      this.render();
    });
    new ResizeObserver(() => this.update()).observe(vp);

    // Mouse selection on the grid, and on the layers that show frozen rows/columns
    for (const el of [this.cellsEl, this.frzTop, this.frzLeft, this.frzCorner]) this.bindCells(el);

    // Header selection, column resizing, groups
    this.colHdr.addEventListener('mousedown', (e) => this.onHeaderDown(e, 'col'));
    this.frzColHdr.addEventListener('mousedown', (e) => (e.stopPropagation(), this.onHeaderDown(e, 'col')));
    this.rowHdr.addEventListener('mousedown', (e) => !e.target.closest('.frz') && this.onHeaderDown(e, 'row'));
    this.frzRowHdr.addEventListener('mousedown', (e) => (e.stopPropagation(), this.onHeaderDown(e, 'row')));
    const onMenu = (what) => (e) => {
      if (what === 'cell' && e.target === this.editor) return;
      if (what === 'row' && e.target.closest('.frz')) return;
      e.stopPropagation();
      if (Date.now() - this.pressedAt < 1000) return e.preventDefault(); // already opened by a long press
      this.openMenu(e, what);
    };
    for (const el of [this.cellsEl, this.frzTop, this.frzLeft, this.frzCorner]) {
      el.addEventListener('contextmenu', onMenu('cell'));
      this.longPress(el, 'cell');
    }
    this.colHdr.addEventListener('contextmenu', onMenu('col'));
    this.frzColHdr.addEventListener('contextmenu', onMenu('col'));
    this.rowHdr.addEventListener('contextmenu', onMenu('row'));
    this.frzRowHdr.addEventListener('contextmenu', onMenu('row'));
    this.longPress(this.colHdr, 'col');
    this.longPress(this.rowLabels, 'row');
    this.longPress(this.tabs, 'tab', (ev) => {
      const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.tab[data-i]');
      if (t) this.openTabMenu(ev, Number(t.dataset.i));
    });
    window.addEventListener('mousedown', (e) => !this.menu.contains(e.target) && this.closeMenu(), true);
    window.addEventListener('blur', () => this.closeMenu());
    vp.addEventListener('scroll', () => this.closeMenu());
    $('corner').addEventListener('mousedown', (e) => {
      if (e.target.closest('.frz')) return;
      e.preventDefault();
      this.selectAll();
    });

    this.bindFormatBar();
    vp.addEventListener('keydown', (e) => this.onGridKey(e));
    this.editor.addEventListener('keydown', (e) => this.onEditorKey(e, this.editor));
    this.fx.addEventListener('keydown', (e) => this.onEditorKey(e, this.fx));
    this.editor.addEventListener('input', () => this.onEditorInput(this.editor));
    this.fx.addEventListener('input', () => this.onEditorInput(this.fx));
    this.fx.addEventListener('focus', () => {
      if (!this.editing) {
        this.startEdit(undefined, 'edit');
        this.fx.focus();
      }
    });
    this.editor.addEventListener('blur', () => setTimeout(() => this.maybeCommitOnBlur(), 0));
    this.fx.addEventListener('blur', () => setTimeout(() => this.maybeCommitOnBlur(), 0));
    this.suggest.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const fn = (e.target).dataset.fn;
      if (fn) this.acceptSuggest(fn);
    });

    this.nameBox.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') return vp.focus();
      if (e.key !== 'Enter') return;
      const [a, b] = this.nameBox.value.toUpperCase().split(':');
      const p1 = parseAddr(a ?? '');
      const p2 = b ? parseAddr(b) : p1;
      if (p1 && p2) {
        this.select(p1);
        this.select(p2, true);
      }
      vp.focus({ preventScroll: true });
    });
    this.nameBox.addEventListener('focus', () => this.nameBox.select());

    document.addEventListener('copy', (e) => !this.isTyping() && this.copy(e, false));
    document.addEventListener('cut', (e) => !this.isTyping() && this.copy(e, true));
    document.addEventListener('paste', (e) => !this.isTyping() && this.paste(e));

    // Toolbar
    $('title').onclick = () => this.rename();
    this.bindFileMenu();
    const fileInput = $('file');
    $('btn-open').onclick = () => fileInput.click();
    fileInput.onchange = () => {
      const f = fileInput.files?.[0];
      if (f) this.onImport(f);
      fileInput.value = '';
    };
    $('btn-save').onclick = () => this.save('xlsx');
    $('btn-csv').onclick = () => this.save('csv');
    $('btn-undo').onclick = () => this.undo();
    $('btn-redo').onclick = () => this.redo();
    const sumSel = $('autosum');
    $('btn-sum').onclick = () => this.autoSum('SUM');
    sumSel.onchange = () => {
      if (sumSel.value) this.autoSum(sumSel.value);
      sumSel.value = '';
    };
    this.fmtSelect.onchange = () => {
      if (this.fmtSelect.value !== 'custom') this.setFormat(this.fmtSelect.value);
      vp.focus({ preventScroll: true });
    };

    // Drag & drop files
    const drop = $('drop');
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      depth++;
      drop.style.display = 'flex';
    });
    window.addEventListener('dragleave', () => {
      if (--depth <= 0) {
        depth = 0;
        drop.style.display = 'none';
      }
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      drop.style.display = 'none';
      const f = e.dataTransfer?.files[0];
      if (f) this.onImport(f);
    });

    this.saveOnLeaving();
    vp.focus();
  }

  /** Clicks, double clicks and taps on the cells of one layer. */
  bindCells(el) {
    const vp = this.viewport;
    // Double-clicks are recognised here, not with the dblclick event: the first click redraws the
    // grid, so the second lands on a new element and Safari and Firefox then report no dblclick.
    let lastDown = null;
    el.addEventListener('mousedown', (e) => {
      if (e.target === this.editor || e.button !== 0) return;
      e.stopPropagation();
      const t = e.target;
      if (t.closest('.chart')) return; // charts handle their own clicks
      if (t.classList.contains('fillh')) return this.startFill(e);
      const p = this.cellFromEvent(e);
      if (t.classList.contains('fbtn')) {
        e.preventDefault();
        this.commitEdit();
        return this.openFilterMenu(Number(t.dataset.fc), t);
      }
      if (t.classList.contains('ddbtn')) {
        e.preventDefault();
        this.commitEdit();
        return this.openDropdown(t);
      }
      const now = Date.now();
      const double = !e.shiftKey && lastDown && now - lastDown.at < 500 && lastDown.r === p.r && lastDown.c === p.c && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 8;
      lastDown = double ? null : { at: now, r: p.r, c: p.c, x: e.clientX, y: e.clientY };
      if (t.dataset.cb && !e.shiftKey && !this.editing) {
        e.preventDefault();
        vp.focus({ preventScroll: true });
        this.select(p);
        lastDown = null;
        return this.toggleCheckboxes({ r1: p.r, r2: p.r, c1: p.c, c2: p.c });
      }
      if (double && !this.editing) {
        e.preventDefault();
        this.select(p);
        if (this.dvAt(this.anchor.r, this.anchor.c)?.list) {
          // Double click on a list cell opens the list.
          this.update();
          return requestAnimationFrame(() => {
            const b = this.layer.querySelector('.ddbtn') ?? this.frzTop.querySelector('.ddbtn');
            if (b) this.openDropdown(b);
          });
        }
        this.startEdit();
        this.caretAt(e.clientX); // like Excel: the cursor goes where you clicked
        return;
      }
      if (this.editing && this.canPoint()) {
        e.preventDefault();
        const input = document.activeElement === this.fx ? this.fx : this.editor;
        const from = e.shiftKey && this.pointing ? this.pointing.from : p;
        this.insertRef(from, p);
        this.drag((ev) => this.insertRef(from, this.cellFromEvent(ev)));
        input.focus();
        return;
      }
      const away = this.editing && this.editing.si !== this.si;
      if (this.commitEdit() === 'kept') return e.preventDefault();
      e.preventDefault();
      vp.focus({ preventScroll: true });
      if (away) return; // the click ended a formula from another sheet; stay on its cell
      this.select(p, e.shiftKey);
      this.drag((ev) => this.select(this.cellFromEvent(ev), true));
    });
    // Touch screens: a double tap edits the cell (the browser would zoom instead).
    let lastTap = null;
    el.addEventListener('touchend', (e) => {
      if (e.target === this.editor || e.touches.length || e.changedTouches.length !== 1) return;
      e.stopPropagation();
      const t = e.changedTouches[0];
      const p = this.cellFromEvent(t);
      const now = Date.now();
      const twice = lastTap && now - lastTap.at < 400 && lastTap.r === p.r && lastTap.c === p.c && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 30;
      lastTap = twice ? null : { at: now, r: p.r, c: p.c, x: t.clientX, y: t.clientY };
      if (!twice || this.editing) return;
      e.preventDefault(); // no zoom, and no mouse events that would end the edit again
      this.select(p);
      this.startEdit();
    });
  }

  /** A press on a column or row header: select it (drag for more), resize, or open/close a group. */
  onHeaderDown(e, axis) {
    const vp = this.viewport;
    const t = e.target;
    if (e.button !== 0) return;
    e.preventDefault();
    this.commitEdit();
    if (t.dataset.g !== undefined) return this.toggleGroup(Number(t.dataset.g));
    if (axis === 'col' && t.dataset.rz !== undefined) return this.resizeCol(Number(t.dataset.rz), e);
    const at = (ev) => this.cellFromEvent(ev);
    const h = t.closest(axis === 'col' ? '[data-c]' : '[data-r]');
    if (!h) return;
    if (axis === 'col') {
      const c = Number(h.dataset.c);
      const last = this.rowCount - 1;
      if (e.shiftKey) this.focus = { r: last, c };
      else {
        this.anchor = { r: 0, c };
        this.focus = { r: last, c };
      }
      this.drag((ev) => {
        this.focus = { r: last, c: at(ev).c };
        this.update();
      });
    } else {
      const r = Number(h.dataset.r);
      const last = this.colCount - 1;
      if (e.shiftKey) this.focus = { r, c: last };
      else {
        this.anchor = { r, c: 0 };
        this.focus = { r, c: last };
      }
      this.drag((ev) => {
        this.focus = { r: at(ev).r, c: last };
        this.update();
      });
    }
    this.update();
    vp.focus({ preventScroll: true });
  }

  /** Run a change to a sheet's settings or many cells as one undoable step. */
  structural(fn) {
    this.commitEdit();
    const before = this.wb.snapshot();
    const selBefore = [this.anchor, this.focus];
    const result = fn();
    if (result === false) return false;
    this.wb.invalidate();
    this.pushHistory({ kind: 'structure', before, after: this.wb.snapshot(), sheet: this.si, selBefore, selAfter: [this.anchor, this.focus] });
    this.afterStructure(false);
    return true;
  }

  /** Touch screens: holding a finger still opens the menu (iPad and iPhone have no right click). */
  pressedAt = 0;
  longPress(el, what, open = (ev) => this.openMenu(ev, what)) {
    let timer = 0;
    let start = null;
    let opened = false;
    const cancel = () => clearTimeout(timer);
    el.addEventListener(
      'touchstart',
      (e) => {
        opened = false;
        cancel();
        if (e.touches.length !== 1 || (what === 'cell' && e.target === this.editor)) return;
        const t = e.touches[0];
        start = { x: t.clientX, y: t.clientY };
        timer = setTimeout(() => {
          opened = true;
          this.pressedAt = Date.now();
          open({ clientX: start.x, clientY: start.y, preventDefault() {} });
        }, 500);
      },
      { passive: true },
    );
    el.addEventListener(
      'touchmove',
      (e) => {
        const t = e.touches[0];
        if (start && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) cancel();
      },
      { passive: true },
    );
    el.addEventListener('touchend', (e) => {
      cancel();
      if (opened) e.preventDefault(); // no click after the press, it would close the menu again
    });
    el.addEventListener('touchcancel', cancel);
  }

  /** The toolbar dropdowns (Datei, Einfügen, Daten, Ansicht). */
  bindFileMenu() {
    for (const wrap of document.querySelectorAll('.toolbar .filemenu')) this.bindPopMenu(wrap.querySelector('button'), wrap.querySelector('.popmenu'));
    const on = (id, fn) => ($(id).onclick = () => fn());
    on('btn-versions', () => this.openVersions());
    on('mi-chart', () => this.openChartDialog());
    on('mi-pivot', () => this.openPivotDialog());
    on('mi-checkbox', () => this.insertCheckboxes());
    on('mi-list', () => this.openListDialog());
    on('mi-note', () => this.editNote());
    on('mi-sort-asc', () => this.quickSort(1));
    on('mi-sort-desc', () => this.quickSort(-1));
    on('mi-sort', () => this.openSortDialog());
    on('mi-filter', () => this.toggleFilter());
    on('mi-filter-clear', () => this.clearFilters());
    on('mi-cf', () => this.openCfDialog());
    on('mi-find', () => this.openFind());
    on('mi-freeze-row', () => this.setFreeze('row'));
    on('mi-freeze-col', () => this.setFreeze('col'));
    on('mi-freeze-here', () => this.setFreeze('here'));
    on('mi-freeze-none', () => this.setFreeze('none'));
    on('mi-unhide-all', () => this.unhideAll());
  }

  bindPopMenu(btn, list) {
    for (const k of list.querySelectorAll('kbd[data-key]')) k.textContent = (isMac ? '⌘' : txt('Strg+')) + k.dataset.key;
    const close = (refocus) => {
      if (list.hidden) return;
      list.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      if (refocus) btn.focus();
    };
    btn.onclick = () => {
      if (!list.hidden) return close(false);
      for (const other of document.querySelectorAll('.toolbar .popmenu')) if (other !== list && !other.hidden) other.previousElementSibling.click();
      this.commitEdit();
      list.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      list.querySelector('button')?.focus();
    };
    list.addEventListener('click', (e) => e.target.closest('button') && close(false));
    list.addEventListener('keydown', (e) => {
      const items = [...list.querySelectorAll('button:not(:disabled)')];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      } else if (e.key === 'Tab') close(false);
    });
    const wrap = btn.parentElement;
    window.addEventListener('mousedown', (e) => !wrap.contains(e.target) && close(false), true);
    window.addEventListener('touchstart', (e) => !wrap.contains(e.target) && close(false), { capture: true, passive: true });
    window.addEventListener('blur', () => close(false));
  }

  isTyping() {
    const a = document.activeElement;
    return !!this.editing || a === this.nameBox || (a instanceof HTMLInputElement && a.classList.contains('tab-edit'));
  }

  maybeCommitOnBlur() {
    const a = document.activeElement;
    if (this.editing && a !== this.editor && a !== this.fx) this.commitEdit();
  }

  drag(onMove) {
    const move = (e) => onMove(e);
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  resizeCol(c, e) {
    const startX = e.clientX;
    const startW = this.colWidth(c);
    document.body.classList.add('resizing');
    const move = (ev) => {
      this.sheet.colWidths.set(c, Math.max(24, startW + ev.clientX - startX));
      this.layout();
      this.render();
    };
    const up = () => {
      document.body.classList.remove('resizing');
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      this.markDirty();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  selectAll() {
    this.commitEdit();
    this.anchor = { r: 0, c: 0 };
    this.focus = { r: Math.max(0, this.sheet.maxRow), c: Math.max(0, this.sheet.maxCol) };
    this.update();
    this.viewport.focus({ preventScroll: true });
  }

  save(kind) {
    this.commitEdit();
    const base = this.filename.replace(/[\\/:*?"<>|]/g, '-') || txt('Tabelle');
    const name = kind === 'csv' ? `${base}-${this.sheet.name}.csv` : base + '.xlsx';
    if (kind === 'csv') return saveCsv(this.wb, this.si, name);
    saveFile(this.wb, name).catch((err) => alert(txt('Herunterladen fehlgeschlagen: ') + err.message));
  }

  // ---------------------------------------------------------------- keyboard

  onGridKey(e) {
    if (e.target !== this.viewport) return; // keys typed into the cell editor bubble up here
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const k = e.key;
    const { r, c } = this.focus;
    const page = Math.max(1, Math.floor((this.viewport.clientHeight - HDR_H) / ROW_H) - 1);
    const moves = {
      ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1],
      PageUp: [-page, 0], PageDown: [page, 0],
    };

    if (this.menu.style.display === 'block' && k === 'Escape') return this.closeMenu();
    if (mod && e.altKey && (e.code === 'Equal' || e.code === 'Minus')) {
      // ⌘⌥= / Ctrl+Alt+= inserts, ⌘⌥- / Ctrl+Alt+- deletes: columns if whole columns are selected, else rows.
      e.preventDefault();
      const axis = this.isFullCols() && !this.isFullRows() ? 'col' : 'row';
      return this.insertOrDelete(axis, e.code === 'Equal' ? 'before' : 'delete');
    }
    if (mod) {
      const lower = k.toLowerCase();
      if (lower === 'z') return e.preventDefault(), e.shiftKey ? this.redo() : this.undo();
      if (lower === 'y') return e.preventDefault(), this.redo();
      if (lower === 'a') return e.preventDefault(), this.selectAll();
      if (lower === 'd') return e.preventDefault(), this.fill('down');
      if (lower === 'b' || lower === 'i' || lower === 'u') return e.preventDefault(), this.toggleStyle(lower);
      if (lower === 's') return e.preventDefault(), this.save('xlsx');
      if (lower === 'o') return e.preventDefault(), $('btn-open').click();
      if (lower === 'f') return e.preventDefault(), this.openFind(false);
      if (lower === 'h' && !isMac) return e.preventDefault(), this.openFind(true);
      if (k in moves && k.startsWith('Arrow')) {
        e.preventDefault();
        const [dr, dc] = moves[k];
        return this.select(this.edge(this.focus, dr, dc), e.shiftKey);
      }
      if (k === 'Home') return e.preventDefault(), this.select({ r: 0, c: 0 }, e.shiftKey);
      if (k === 'End') return e.preventDefault(), this.select({ r: Math.max(0, this.sheet.maxRow), c: Math.max(0, this.sheet.maxCol) }, e.shiftKey);
      return;
    }
    if (k in moves) {
      e.preventDefault();
      const [dr, dc] = moves[k];
      return this.select(this.step({ r, c }, dr, dc, e.shiftKey), e.shiftKey);
    }
    switch (k) {
      case 'Enter':
      case 'Tab': {
        e.preventDefault();
        const sel = this.selRect();
        const multi = sel.r1 !== sel.r2 || sel.c1 !== sel.c2;
        const step = e.shiftKey ? -1 : 1;
        let { r: ar, c: ac } = this.anchor;
        if (k === 'Enter') ar += step;
        else ac += step;
        if (multi) {
          // Move the active cell within the selection.
          if (ar > sel.r2) [ar, ac] = [sel.r1, ac + 1 > sel.c2 ? sel.c1 : ac + 1];
          if (ar < sel.r1) [ar, ac] = [sel.r2, ac - 1 < sel.c1 ? sel.c2 : ac - 1];
          if (ac > sel.c2) [ac, ar] = [sel.c1, ar + 1 > sel.r2 ? sel.r1 : ar + 1];
          if (ac < sel.c1) [ac, ar] = [sel.c2, ar - 1 < sel.r1 ? sel.r2 : ar - 1];
          this.anchor = { r: ar, c: ac };
          this.update();
        } else this.select({ r: ar, c: ac });
        return;
      }
      case 'F2':
        e.preventDefault();
        return this.startEdit();
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        if (this.selectedChart !== null) return this.deleteChart(this.selectedChart);
        return this.clearSelection();
      case ' ':
        if (this.toggleCheckboxes(this.selRect())) return e.preventDefault();
        break;
      case 'Escape':
        this.clip = null;
        return this.update();
      case 'Home':
        e.preventDefault();
        return this.select({ r, c: 0 }, e.shiftKey);
    }
    if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      this.startEdit(k, 'enter');
      this.showSuggest(this.editor);
    }
  }

  onEditorKey(e, input) {
    const k = e.key;
    if (this.suggestOpen()) {
      const items = [...this.suggest.children];
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        items[this.suggestIndex]?.classList.remove('on');
        this.suggestIndex = (this.suggestIndex + (k === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[this.suggestIndex]?.classList.add('on');
        return;
      }
      if (k === 'Tab') {
        e.preventDefault();
        return this.acceptSuggest();
      }
      if (k === 'Escape') {
        e.preventDefault();
        return this.hideSuggest();
      }
    }
    if (k === 'Escape') {
      e.preventDefault();
      this.commitEdit(false);
      return;
    }
    if (k === 'Enter' || k === 'Tab') {
      e.preventDefault();
      if (this.commitEdit() === 'kept') return;
      const { r, c } = this.anchor;
      const step = e.shiftKey ? -1 : 1;
      this.select(k === 'Enter' ? { r: r + step, c } : { r, c: c + step });
      return;
    }
    if (k === 'F2') {
      e.preventDefault();
      if (this.editing) this.editing.mode = this.editing.mode === 'edit' ? 'enter' : 'edit';
      return;
    }
    if (input === this.editor && this.editing?.mode === 'enter' && k.startsWith('Arrow') && !this.canPoint()) {
      e.preventDefault();
      if (this.commitEdit() === 'kept') return;
      const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      const [dr, dc] = d[k];
      this.select({ r: this.anchor.r + dr, c: this.anchor.c + dc });
    }
  }
}

// The editor's features, each in its own file.
import { sheetOps } from './features/sheetops.js';
import { condFormat } from './features/cf.js';
import { sortFilter } from './features/sortfilter.js';
import { fillHandle } from './features/fill.js';
import { charts } from './features/charts.js';
import { pivot } from './features/pivot.js';
import { versions } from './features/versions.js';
import { autosave, finishTyping } from '../../shared/autosave.js';
for (const f of [sheetOps, condFormat, sortFilter, fillHandle, charts, pivot, versions, autosave({ put: saveWorkbook, get: getWorkbook })]) Object.assign(App.prototype, f);
