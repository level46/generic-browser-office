/** Workbook model: sheets of raw cell input with lazily computed, cached values. */
import { ERR, ERROR_CODES, FError, FormulaSyntaxError, adjustRefs, evaluateArray, isRange, maySpill, parseFormula } from './formula.js';
import { addr, cellKey, parseAddr, parseKey } from './refs.js';

/**
 * A cell: `raw` is what the user typed ("=SUM(A1:A3)", "12", "hello").
 * Optional: `fmt` number format code ("0.00", "dd\\.mm\\.yyyy"), `cached` value saved in an
 * imported file (used when a formula uses an unsupported function), `style` (see below) and
 * `xs`, the original .xlsx style of an imported cell (fonts, sizes, …), written back on export.
 *
 * Style: { b, i, u, s: bold/italic/underline/strikethrough, color, fill: "#rrggbb",
 *          align: 'left'|'center'|'right', border: { t, r, b, l: "#rrggbb" } }
 */

/** Whether a cell carries anything worth keeping besides its content. */
export const hasFormatting = (c) => !!(c.fmt || (c.style && Object.keys(c.style).length) || c.xs || c.note);

/**
 * Settings of a sheet besides its cells. Ranges are A1 text ("A1:C10") so they follow inserted and deleted rows/columns.
 *   freeze:     { r, c }  rows above / columns left of that stay put while scrolling
 *   hiddenRows, hiddenCols: Set of indexes
 *   merges:     [{ r1, c1, r2, c2 }]
 *   groups:     [{ axis: 'row'|'col', start, end, collapsed }]
 *   cf:         conditional formats [{ ref, kind, v1?, v2?, style?: { fill, color, b }, colors? }]
 *   dv:         dropdown lists [{ ref, list?: [text], src?: "A1:A5" }]
 *   filter:     { ref: "A1:D1" (the header row), hide: { [col]: [shown texts] } }
 *   charts:     [{ id, type, ref, title, x, y, w, h }]
 */
export const SHEET_PROPS = ['freeze', 'hiddenRows', 'hiddenCols', 'merges', 'groups', 'cf', 'dv', 'filter', 'charts'];

export class Sheet {
  cells = new Map();
  colWidths = new Map();
  maxRow = -1;
  maxCol = -1;
  freeze = null;
  hiddenRows = new Set();
  hiddenCols = new Set();
  merges = [];
  groups = [];
  cf = [];
  dv = [];
  filter = null;
  charts = [];
  constructor(name) {
    this.name = name;
  }

  get(r, c) {
    return this.cells.get(cellKey(r, c));
  }

  /** A deep copy of the settings (for undo and duplicating). */
  props() {
    return structuredClone(Object.fromEntries(SHEET_PROPS.map((k) => [k, this[k]])));
  }

  setProps(p) {
    for (const k of SHEET_PROPS) if (k in p) this[k] = structuredClone(p[k]);
  }

  /** The merged area (r, c) belongs to, or undefined. */
  mergeAt(r, c) {
    return this.merges.find((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);
  }
}

/** "A1:C10" → { r1, c1, r2, c2 }, or null. */
export function parseRange(ref) {
  const [a, b] = String(ref).replace(/\$/g, '').toUpperCase().split(':');
  const p = parseAddr(a ?? '');
  const q = b ? parseAddr(b) : p;
  if (!p || !q) return null;
  return { r1: Math.min(p.r, q.r), c1: Math.min(p.c, q.c), r2: Math.max(p.r, q.r), c2: Math.max(p.c, q.c) };
}
export const rangeText = (rc) => (rc.r1 === rc.r2 && rc.c1 === rc.c2 ? addr(rc.r1, rc.c1) : addr(rc.r1, rc.c1) + ':' + addr(rc.r2, rc.c2));

/** Convert typed (non-formula) input into a value. */
export function parseLiteral(raw) {
  if (raw === '') return null;
  if (raw.startsWith("'")) return raw.slice(1);
  const t = raw.trim();
  if (ERROR_CODES.includes(t)) return new FError(t);
  const u = t.toUpperCase();
  if (u === 'TRUE') return true;
  if (u === 'FALSE') return false;
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?%?$/.test(t)) {
    return t.endsWith('%') ? Number(t.slice(0, -1)) / 100 : Number(t);
  }
  return raw;
}

export const isFormula = (raw) => raw.length > 1 && raw.startsWith('=');

export class Workbook {
  sheets = [];
  cache = new Map();
  asts = new Map();
  evaluating = new Set();

  constructor(sheetNames = ['Sheet1']) {
    this.sheets = sheetNames.map((n) => new Sheet(n));
  }

  sheetIndex(name, current) {
    if (name === undefined) return current;
    const lower = name.toLowerCase();
    return this.sheets.findIndex((s) => s.name.toLowerCase() === lower);
  }

  /** Counts changes, so views can tell when values they worked out are out of date. */
  gen = 0;

  invalidate() {
    this.gen++;
    this.cache.clear();
    this.spills.clear();
    this.spillAreas.clear();
    this.spillsReady.clear();
  }

  /** Values that array formulas spilled into the empty cells next to them: "si:r,c" → value. */
  spills = new Map();
  /** Spill areas: "si:r,c" of the formula → { r1, c1, r2, c2 }. */
  spillAreas = new Map();
  spillsReady = new Set();

  getValue(si, r, c) {
    const sheet = this.sheets[si];
    const cell = sheet?.get(r, c);
    const k = si + ':' + r + ',' + c;
    if (!cell || cell.raw === '') {
      if (!sheet) return null;
      this.ensureSpills(si);
      return this.spills.get(k) ?? null;
    }
    const hit = this.cache.get(k);
    if (hit !== undefined) return hit;

    let v;
    if (!isFormula(cell.raw)) {
      v = parseLiteral(cell.raw);
    } else {
      if (this.evaluating.has(k)) return ERR.CIRC;
      this.evaluating.add(k);
      try {
        const ast = this.parse(cell.raw);
        v = ast instanceof FError ? ast : evaluateArray(ast, this.contextFor(si, r, c));
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        v = ERR.CIRC; // stack exhausted: dependency chain too deep
      } finally {
        this.evaluating.delete(k);
      }
      if (isRange(v)) v = this.spill(si, r, c, v.vals);
      if (v instanceof FError && v.code === '#NAME?' && cell.cached !== undefined) v = cell.cached;
    }
    this.cache.set(k, v);
    return v;
  }

  /** Put an array result into the cells right and below (r, c); #SPILL! when something is in the way. */
  spill(si, r, c, vals) {
    const sheet = this.sheets[si];
    const r2 = r + vals.length - 1;
    const c2 = c + vals[0].length - 1;
    for (let i = r; i <= r2; i++)
      for (let j = c; j <= c2; j++) {
        if (i === r && j === c) continue;
        const other = sheet.get(i, j);
        if ((other && other.raw !== '') || this.spills.has(si + ':' + i + ',' + j)) return ERR.SPILL;
      }
    vals.forEach((row, i) => row.forEach((v, j) => (i || j) && this.spills.set(si + ':' + (r + i) + ',' + (c + j), v)));
    this.spillAreas.set(si + ':' + r + ',' + c, { r1: r, c1: c, r2, c2 });
    return vals[0][0];
  }

  /** Evaluate the formulas of a sheet that may spill, so the cells they fill know their values. */
  ensureSpills(si) {
    if (this.spillsReady.has(si)) return;
    this.spillsReady.add(si);
    for (const [key, cell] of this.sheets[si].cells) {
      if (!isFormula(cell.raw)) continue;
      const ast = this.parse(cell.raw);
      if (ast instanceof FError || !this.spillCheck(cell.raw, ast)) continue;
      const [r, c] = parseKey(key);
      this.getValue(si, r, c);
    }
  }

  spillCache = new Map();
  spillCheck(raw, ast) {
    let v = this.spillCache.get(raw);
    if (v === undefined) {
      if (this.spillCache.size > 20000) this.spillCache.clear();
      this.spillCache.set(raw, (v = maySpill(ast)));
    }
    return v;
  }

  /** The area an array formula at (r, c) fills, or null. */
  spillArea(si, r, c) {
    this.ensureSpills(si);
    this.getValue(si, r, c);
    return this.spillAreas.get(si + ':' + r + ',' + c) ?? null;
  }

  /** Whether (r, c) holds a value spilled from a formula elsewhere. */
  isSpilled(si, r, c) {
    this.ensureSpills(si);
    return this.spills.has(si + ':' + r + ',' + c);
  }

  parse(raw) {
    let ast = this.asts.get(raw);
    if (!ast) {
      try {
        ast = parseFormula(raw.slice(1));
      } catch (e) {
        if (!(e instanceof FormulaSyntaxError)) throw e;
        ast = ERR.ERROR;
      }
      if (this.asts.size > 50000) this.asts.clear();
      this.asts.set(raw, ast);
    }
    return ast;
  }

  contextFor(si, r, c) {
    return {
      here: r === undefined ? undefined : { r, c },
      getValue: (sheet, r, c) => this.getValue(this.sheetIndex(sheet, si), r, c),
      hasSheet: (sheet) => this.sheetIndex(sheet, si) >= 0,
      bounds: (sheet) => {
        const s = this.sheets[this.sheetIndex(sheet, si)];
        return { rows: s ? s.maxRow + 1 : 0, cols: s ? s.maxCol + 1 : 0 };
      },
    };
  }

  /** Set a cell without recording history. */
  setCell(si, r, c, cell) {
    const sheet = this.sheets[si];
    const k = cellKey(r, c);
    if (!cell || (cell.raw === '' && !hasFormatting(cell))) sheet.cells.delete(k);
    else {
      sheet.cells.set(k, cell);
      if (r > sheet.maxRow) sheet.maxRow = r;
      if (c > sheet.maxCol) sheet.maxCol = c;
    }
    this.invalidate();
  }

  /** Apply a batch of changes; returns the inverse batch (for undo). */
  apply(changes) {
    const inverse = [];
    for (const ch of changes) {
      inverse.push({ ...ch, cell: this.sheets[ch.sheet].get(ch.r, ch.c) });
      this.setCell(ch.sheet, ch.r, ch.c, ch.cell);
    }
    return inverse.reverse();
  }

  /** A cheap copy of all sheets' contents, for undoing structural changes. Cells are never mutated in place. */
  snapshot() {
    return {
      // `sheet` ties each entry to its sheet, so a snapshot still fits after sheets were inserted before it.
      sheets: this.sheets.map((s) => ({ sheet: s, cells: new Map(s.cells), colWidths: new Map(s.colWidths), maxRow: s.maxRow, maxCol: s.maxCol, props: s.props() })),
    };
  }

  restore(snap) {
    snap.sheets.forEach((s, i) => {
      const sheet = s.sheet ?? this.sheets[i];
      if (!sheet || !this.sheets.includes(sheet)) return;
      sheet.cells = new Map(s.cells);
      sheet.colWidths = new Map(s.colWidths);
      sheet.maxRow = s.maxRow;
      sheet.maxCol = s.maxCol;
      if (s.props) sheet.setProps(s.props);
    });
    this.invalidate();
  }

  /**
   * Insert (n > 0) or delete (-n) rows or columns at index `at` of sheet `si`.
   * Cells move and formulas on every sheet that point at the moved cells are adjusted.
   */
  insertOrDelete(si, axis, at, n) {
    if (n === 0) return;
    const sheet = this.sheets[si];
    const d = -n;
    const move = (i) => {
      if (n > 0) return i >= at ? i + n : i;
      if (i >= at && i < at + d) return null;
      return i >= at + d ? i - d : i;
    };

    const cells = new Map();
    sheet.maxRow = -1;
    sheet.maxCol = -1;
    for (const [k, cell] of sheet.cells) {
      let [r, c] = parseKey(k);
      const moved = move(axis === 'row' ? r : c);
      if (moved === null) continue;
      if (axis === 'row') r = moved;
      else c = moved;
      cells.set(cellKey(r, c), cell);
      if (r > sheet.maxRow) sheet.maxRow = r;
      if (c > sheet.maxCol) sheet.maxCol = c;
    }
    sheet.cells = cells;

    if (axis === 'col') {
      const widths = new Map();
      for (const [c, w] of sheet.colWidths) {
        const moved = move(c);
        if (moved !== null) widths.set(moved, w);
      }
      sheet.colWidths = widths;
    }

    moveSheetProps(sheet, axis, at, n, move);

    const target = sheet.name.toLowerCase();
    this.sheets.forEach((s, i) => {
      const isTarget = (name) => (name === undefined ? i === si : name.toLowerCase() === target);
      for (const [k, cell] of s.cells) {
        if (!isFormula(cell.raw)) continue;
        const raw = adjustRefs(cell.raw, isTarget, axis, at, n);
        if (raw !== cell.raw) s.cells.set(k, { ...cell, raw });
      }
    });
    this.invalidate();
  }
}

/** Keep a sheet's ranges, hidden rows/columns and groups in place after rows/columns moved. */
function moveSheetProps(sheet, axis, at, n, move) {
  const own = (name) => name === undefined;
  const ref = (text) => {
    const raw = adjustRefs('=' + text, own, axis, at, n);
    return raw.includes('#REF!') ? null : raw.slice(1);
  };
  const rect = (rc) => {
    const moved = ref(rangeText(rc));
    return moved && parseRange(moved);
  };
  const hidden = axis === 'row' ? 'hiddenRows' : 'hiddenCols';
  sheet[hidden] = new Set([...sheet[hidden]].map(move).filter((i) => i !== null));
  sheet.merges = sheet.merges.map(rect).filter(Boolean);
  sheet.groups = sheet.groups
    .map((g) => {
      if (g.axis !== axis) return g;
      const keep = [];
      for (let i = g.start; i <= g.end; i++) if (move(i) !== null) keep.push(move(i));
      // Rows inserted inside a group join it.
      return keep.length ? { ...g, start: Math.min(...keep), end: n > 0 && g.end >= at && g.start < at ? g.end + n : Math.max(...keep) } : null;
    })
    .filter(Boolean);
  const withRef = (list) => list.map((x) => ({ ...x, ref: ref(x.ref) })).filter((x) => x.ref);
  sheet.cf = withRef(sheet.cf);
  sheet.dv = withRef(sheet.dv).map((d) => (d.src ? { ...d, src: ref(d.src) ?? d.src } : d));
  sheet.charts = withRef(sheet.charts);
  if (sheet.filter) {
    const f = ref(sheet.filter.ref);
    if (!f) sheet.filter = null;
    else {
      const hide = {};
      for (const [c, list] of Object.entries(sheet.filter.hide ?? {})) {
        const m = axis === 'col' ? move(Number(c)) : Number(c);
        if (m !== null) hide[m] = list;
      }
      sheet.filter = { ...sheet.filter, ref: f, hide };
    }
  }
  if (sheet.freeze) {
    const k = axis === 'row' ? 'r' : 'c';
    const f = sheet.freeze[k];
    if (f > at) sheet.freeze = { ...sheet.freeze, [k]: n > 0 ? f + n : Math.max(at, f + n) };
  }
}
