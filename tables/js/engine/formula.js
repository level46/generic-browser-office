/**
 * A small Excel-compatible formula engine: tokenizer, parser and evaluator.
 * Supports arithmetic, comparison and concatenation operators, cell and range
 * references (including other sheets and whole columns) and a set of common
 * functions (see functions.js).
 */
import { nameToCol, colToName, sheetPrefix } from './refs.js';
import { FUNCS, LAZY_FUNCS } from './functions.js';

export class FError {
  constructor(code) {
    this.code = code;
  }
  toString() {
    return this.code;
  }
}

export const ERR = {
  DIV0: new FError('#DIV/0!'),
  VALUE: new FError('#VALUE!'),
  REF: new FError('#REF!'),
  NAME: new FError('#NAME?'),
  NUM: new FError('#NUM!'),
  NA: new FError('#N/A'),
  CIRC: new FError('#CIRC!'),
  ERROR: new FError('#ERROR!'),
  NULL: new FError('#NULL!'),
  SPILL: new FError('#SPILL!'),
  CALC: new FError('#CALC!'),
};

export const ERROR_CODES = Object.values(ERR).map((e) => e.code);

/** Values are numbers, strings, booleans, FError, or null for an empty cell. */

export const isRange = (a) =>
  typeof a === 'object' && a !== null && !(a instanceof FError) && a.kind === 'range';

// ---------------------------------------------------------------------------
// Tokenizer

const SHEET = `(?:'((?:[^']|'')+)'|([A-Za-z_\\u00C0-\\uFFFF][\\w.\\u00C0-\\uFFFF]*))!`;
const CELL = `(\\$?)([A-Za-z]{1,3})(\\$?)(\\d+)`;
const REF_RE = new RegExp(
  `(?:${SHEET})?(?:${CELL}(?::${CELL})?|(\\$?)([A-Za-z]{1,3}):(\\$?)([A-Za-z]{1,3}))(?![\\w(!.])`,
  'y',
);
const NUM_RE = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const STR_RE = /"((?:[^"]|"")*)"/y;
const ERR_RE = /#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|CIRC!|ERROR!|SPILL!|CALC!)/y;
const IDENT_RE = /[A-Za-z_][\w.]*/y;
const OP_RE = /<=|>=|<>|[-+*/^&=<>%]/y;

export class FormulaSyntaxError extends Error {}

function match(re, src, pos) {
  re.lastIndex = pos;
  return re.exec(src);
}

export function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    let m;
    if ((m = match(STR_RE, src, i))) {
      out.push({ type: 'str', value: m[1].replace(/""/g, '"'), pos: i, end: i + m[0].length });
    } else if ((m = match(REF_RE, src, i))) {
      const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2];
      const sheetText = m[1] !== undefined ? `'${m[1]}'!` : m[2] !== undefined ? m[2] + '!' : '';
      let a;
      let b;
      if (m[4] !== undefined) {
        a = { colAbs: !!m[3], col: nameToCol(m[4]), rowAbs: !!m[5], row: Number(m[6]) - 1 };
        if (m[8] !== undefined) b = { colAbs: !!m[7], col: nameToCol(m[8]), rowAbs: !!m[9], row: Number(m[10]) - 1 };
      } else {
        a = { colAbs: !!m[11], col: nameToCol(m[12]), rowAbs: false, row: null };
        b = { colAbs: !!m[13], col: nameToCol(m[14]), rowAbs: false, row: null };
      }
      out.push({ type: 'ref', sheet, sheetText, a, b, pos: i, end: i + m[0].length });
    } else if ((m = match(NUM_RE, src, i))) {
      out.push({ type: 'num', value: Number(m[0]), pos: i, end: i + m[0].length });
    } else if ((m = match(ERR_RE, src, i))) {
      out.push({ type: 'err', value: ERR_BY_CODE[m[0]], pos: i, end: i + m[0].length });
    } else if ((m = match(IDENT_RE, src, i))) {
      out.push({ type: 'ident', value: m[0], pos: i, end: i + m[0].length });
    } else if ((m = match(OP_RE, src, i))) {
      out.push({ type: 'op', value: m[0], pos: i, end: i + m[0].length });
    } else if (ch === '(') {
      out.push({ type: 'lp', pos: i, end: i + 1 });
    } else if (ch === ')') {
      out.push({ type: 'rp', pos: i, end: i + 1 });
    } else if (ch === ',' || ch === ';') {
      out.push({ type: 'sep', pos: i, end: i + 1 });
    } else {
      throw new FormulaSyntaxError(`Unexpected character "${ch}"`);
    }
    i = out[out.length - 1].end;
  }
  return out;
}

const ERR_BY_CODE = Object.fromEntries(Object.values(ERR).map((e) => [e.code, e]));

// ---------------------------------------------------------------------------
// Parser

const PREC = {
  '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1,
  '&': 2,
  '+': 3, '-': 3,
  '*': 4, '/': 4,
  '^': 5,
};

/** Last row index used for whole-column references before clamping. */
export const MAX_ROW = 1048575;

export function parseFormula(src) {
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const fail = (msg) => {
    throw new FormulaSyntaxError(msg);
  };

  function expr(min) {
    let left = unary();
    for (;;) {
      const t = peek();
      if (!t || t.type !== 'op') break;
      const p = PREC[t.value];
      if (p === undefined || p < min) break;
      next();
      left = { t: 'bin', op: t.value, l: left, r: expr(p + 1) };
    }
    return left;
  }

  function unary() {
    const t = peek();
    if (t && t.type === 'op' && (t.value === '-' || t.value === '+')) {
      next();
      const e = unary();
      return t.value === '-' ? { t: 'neg', e } : e;
    }
    let e = primary();
    for (let p = peek(); p && p.type === 'op' && p.value === '%'; p = peek()) {
      next();
      e = { t: 'pct', e };
    }
    return e;
  }

  function primary() {
    const t = next();
    if (!t) return fail('Unexpected end of formula');
    switch (t.type) {
      case 'num':
        return { t: 'num', v: t.value };
      case 'str':
        return { t: 'str', v: t.value };
      case 'err':
        return { t: 'err', v: t.value };
      case 'ref': {
        if (!t.b) return { t: 'ref', sheet: t.sheet, r: t.a.row, c: t.a.col };
        const r1 = t.a.row ?? 0;
        const r2 = t.b.row ?? MAX_ROW;
        return {
          t: 'range',
          sheet: t.sheet,
          r1: Math.min(r1, r2),
          r2: Math.max(r1, r2),
          c1: Math.min(t.a.col, t.b.col),
          c2: Math.max(t.a.col, t.b.col),
        };
      }
      case 'lp': {
        const e = expr(1);
        if (next()?.type !== 'rp') fail('Missing )');
        return e;
      }
      case 'ident': {
        const upper = t.value.toUpperCase();
        if (peek()?.type === 'lp') {
          next();
          const name = upper.replace(/^(_XLFN\.|_XLWS\.|_XLUDF\.)+/, '');
          const args = [];
          if (peek()?.type === 'rp') {
            next();
            return { t: 'fn', name, args };
          }
          for (;;) {
            const p = peek();
            if (!p) fail('Missing )');
            if (p.type === 'sep' || p.type === 'rp') args.push({ t: 'empty' });
            else args.push(expr(1));
            const s = next();
            if (!s) fail('Missing )');
            if (s.type === 'rp') break;
            if (s.type !== 'sep') fail('Expected , or )');
          }
          return { t: 'fn', name, args };
        }
        if (upper === 'TRUE') return { t: 'bool', v: true };
        if (upper === 'FALSE') return { t: 'bool', v: false };
        return { t: 'err', v: ERR.NAME }; // named ranges are not supported
      }
      default:
        return fail('Unexpected token');
    }
  }

  const node = expr(1);
  if (i < toks.length) fail('Unexpected token after end of formula');
  return node;
}

// ---------------------------------------------------------------------------
// Evaluation

export function evaluateNode(n, ctx) {
  switch (n.t) {
    case 'num':
    case 'str':
    case 'bool':
    case 'err':
      return n.v;
    case 'empty':
      return null;
    case 'ref':
      if (!ctx.hasSheet(n.sheet)) return ERR.REF;
      return ctx.getValue(n.sheet, n.r, n.c);
    case 'range': {
      if (!ctx.hasSheet(n.sheet)) return ERR.REF;
      const b = ctx.bounds(n.sheet);
      const r2 = n.r2 === MAX_ROW ? Math.max(n.r1, b.rows - 1) : n.r2;
      const vals = [];
      for (let r = n.r1; r <= r2; r++) {
        const row = [];
        for (let c = n.c1; c <= n.c2; c++) row.push(ctx.getValue(n.sheet, r, c));
        vals.push(row);
      }
      return { kind: 'range', vals };
    }
    case 'fn': {
      const lazy = LAZY_FUNCS[n.name];
      if (lazy) return lazy(n.args, (a) => evaluateNode(a, ctx), ctx);
      const fn = FUNCS[n.name];
      if (!fn) return ERR.NAME;
      return fn(n.args.map((a) => evaluateNode(a, ctx)));
    }
    case 'neg':
      return unaryOp(evaluateNode(n.e, ctx), (x) => -x);
    case 'pct':
      return unaryOp(evaluateNode(n.e, ctx), (x) => x / 100);
    case 'bin': {
      const l = evaluateNode(n.l, ctx);
      const r = evaluateNode(n.r, ctx);
      if (!isRange(l) && !isRange(r)) return binary(n.op, l, r);
      // Arrays: element by element, a single row/column/value stretched to fit (like Excel 365).
      const a = isRange(l) ? l.vals : [[l]];
      const b = isRange(r) ? r.vals : [[r]];
      const rows = Math.max(a.length, b.length);
      const cols = Math.max(a[0]?.length ?? 0, b[0]?.length ?? 0);
      const at = (m, i, j) => {
        const row = m.length === 1 ? m[0] : m[i];
        if (!row) return ERR.NA;
        const v = row.length === 1 ? row[0] : row[j];
        return v === undefined ? ERR.NA : v;
      };
      const vals = [];
      for (let i = 0; i < rows; i++) {
        const row = [];
        for (let j = 0; j < cols; j++) row.push(binary(n.op, at(a, i, j), at(b, i, j)));
        vals.push(row);
      }
      return { kind: 'range', vals };
    }
  }
}

function unaryOp(v, f) {
  if (isRange(v)) return { kind: 'range', vals: v.vals.map((row) => row.map((x) => unaryOp(x, f))) };
  const n = toNum(v);
  return n instanceof FError ? n : f(n);
}

/** Evaluate a parsed formula to a single value, as a cell would display it. */
export function evaluate(n, ctx) {
  const v = evaluateNode(n, ctx);
  if (isRange(v)) return v.vals.length && v.vals[0].length ? v.vals[0][0] ?? 0 : ERR.VALUE;
  return v === null ? 0 : v;
}

/** Like evaluate, but a result with several values stays an array ({ kind: 'range' }) so it can spill into the cells around. */
export function evaluateArray(n, ctx) {
  const v = evaluateNode(n, ctx);
  if (isRange(v)) {
    if (!v.vals.length || !v.vals[0].length) return ERR.VALUE;
    if (v.vals.length === 1 && v.vals[0].length === 1) return v.vals[0][0] ?? 0;
    return { kind: 'range', vals: v.vals.map((row) => row.map((x) => (x === null ? 0 : x))) };
  }
  return v === null ? 0 : v;
}

/** Whether a formula can give several values (an array that spills). */
export function maySpill(n) {
  switch (n.t) {
    case 'range':
      return true;
    case 'fn':
      return SPILL_FUNCS.has(n.name) || ((n.name === 'IF' || n.name === 'IFERROR') && n.args.some(maySpill));
    case 'neg':
    case 'pct':
      return maySpill(n.e);
    case 'bin':
      return maySpill(n.l) || maySpill(n.r);
    default:
      return false;
  }
}
const SPILL_FUNCS = new Set(['FILTER', 'SORT', 'SORTBY', 'UNIQUE', 'SEQUENCE', 'TRANSPOSE', 'XLOOKUP']);

function binary(op, l, r) {
  if (l instanceof FError) return l;
  if (r instanceof FError) return r;
  if (op === '&') return toStr(l) + toStr(r);
  if (PREC[op] === 1) {
    const c = compare(l, r);
    switch (op) {
      case '=': return c === 0;
      case '<>': return c !== 0;
      case '<': return c < 0;
      case '>': return c > 0;
      case '<=': return c <= 0;
      case '>=': return c >= 0;
    }
  }
  const a = toNum(l);
  if (a instanceof FError) return a;
  const b = toNum(r);
  if (b instanceof FError) return b;
  let res;
  switch (op) {
    case '+': res = a + b; break;
    case '-': res = a - b; break;
    case '*': res = a * b; break;
    case '/':
      if (b === 0) return ERR.DIV0;
      res = a / b;
      break;
    case '^':
      if (a === 0 && b === 0) return ERR.NUM;
      res = Math.pow(a, b);
      break;
    default:
      return ERR.ERROR;
  }
  return Number.isFinite(res) ? res : ERR.NUM;
}

// ---------------------------------------------------------------------------
// Coercion helpers (shared with functions.js)

export function scalar(a) {
  if (!isRange(a)) return a;
  if (a.vals.length === 1 && a.vals[0].length === 1) return a.vals[0][0];
  return ERR.VALUE;
}

/** Locale settings for converting numbers to and from text inside formulas. */
export const locale = { decimal: '.' };

/** Parse number text (honouring the locale's decimal separator and a trailing %), or NaN. */
export function parseNumberText(text) {
  let s = text.trim();
  if (s === '') return NaN;
  const pct = s.endsWith('%');
  if (pct) s = s.slice(0, -1);
  if (locale.decimal === ',' && /^[+-]?(\d{1,3}(\.\d{3})+|\d*)(,\d+)?([eE][+-]?\d+)?$/.test(s) && /\d/.test(s))
    s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return pct ? n / 100 : n;
}

export function toNum(v) {
  if (v instanceof FError) return v;
  if (v === null) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = parseNumberText(v);
  return Number.isNaN(n) ? ERR.VALUE : n;
}

export function formatGeneral(n) {
  if (n === 0) return '0';
  const abs = Math.abs(n);
  const s = abs >= 1e15 || abs < 1e-9 ? n.toExponential(5).replace(/\.?0+e/, 'e') : String(Number(n.toPrecision(15)));
  return locale.decimal === '.' ? s : s.replace('.', locale.decimal);
}

export function toStr(v) {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return formatGeneral(v);
  if (v instanceof FError) return v.code;
  return v;
}

export function toBool(v) {
  if (v instanceof FError) return v;
  if (v === null) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const u = v.toUpperCase();
  if (u === 'TRUE') return true;
  if (u === 'FALSE') return false;
  return ERR.VALUE;
}

const typeRank = (v) =>
  typeof v === 'number' ? 1 : typeof v === 'string' ? 2 : 3;

/** Excel-style comparison: numbers < text < booleans, text case-insensitive. */
export function compare(a, b) {
  if (a instanceof FError || b instanceof FError) return 0;
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === 'string') {
    const x = a.toLowerCase();
    const y = (b).toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const x = Number(a);
  const y = Number(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Reference shifting (used when copying/filling formulas)

function shiftPart(p, dr, dc) {
  const col = p.colAbs ? p.col : p.col + dc;
  if (col < 0) return null;
  let s = (p.colAbs ? '$' : '') + colToName(col);
  if (p.row !== null) {
    const row = p.rowAbs ? p.row : p.row + dr;
    if (row < 0) return null;
    s += (p.rowAbs ? '$' : '') + (row + 1);
  }
  return s;
}

function partText(p) {
  return (p.colAbs ? '$' : '') + colToName(p.col) + (p.row === null ? '' : (p.rowAbs ? '$' : '') + (p.row + 1));
}

/**
 * Adjust references after rows/columns were inserted (n > 0) or deleted (n < 0) at index `at`
 * of a sheet. `isTarget` tells whether a reference's sheet (undefined = the formula's own sheet)
 * is the sheet that changed. References into deleted cells become #REF!; ranges shrink or grow.
 */
export function adjustRefs(
  raw,
  isTarget,
  axis,
  at,
  n,
) {
  if (!raw.startsWith('=') || n === 0) return raw;
  const src = raw.slice(1);
  let toks;
  try {
    toks = tokenize(src);
  } catch {
    return raw;
  }
  const d = -n;
  const get = (p) => (axis === 'row' ? p.row : p.col);
  const set = (p, v) => (axis === 'row' ? { ...p, row: v } : { ...p, col: v });
  let out = '';
  let last = 0;
  for (const t of toks) {
    if (t.type !== 'ref' || !isTarget(t.sheet)) continue;
    let text;
    if (!t.b) {
      const i = get(t.a);
      if (i === null) continue;
      if (n > 0) text = partText(set(t.a, i >= at ? i + n : i));
      else text = i >= at && i < at + d ? null : partText(set(t.a, i >= at + d ? i - d : i));
    } else {
      const i1 = get(t.a);
      const i2 = get(t.b);
      if (i1 === null || i2 === null) continue; // whole-column refs are unaffected by row changes
      const lo = Math.min(i1, i2);
      const hi = Math.max(i1, i2);
      let nlo;
      let nhi;
      if (n > 0) {
        nlo = lo >= at ? lo + n : lo;
        nhi = hi >= at ? hi + n : hi;
      } else {
        nlo = lo < at ? lo : lo >= at + d ? lo - d : at;
        nhi = hi < at ? hi : hi >= at + d ? hi - d : at - 1;
      }
      if (nhi < nlo) text = null;
      else {
        const [pa, pb] = i1 <= i2 ? [set(t.a, nlo), set(t.b, nhi)] : [set(t.a, nhi), set(t.b, nlo)];
        text = partText(pa) + ':' + partText(pb);
      }
    }
    out += src.slice(last, t.pos) + (text === null ? '#REF!' : t.sheetText + text);
    last = t.end;
  }
  return last === 0 ? raw : '=' + out + src.slice(last);
}

/** Point references to sheet `from` at sheet `to` (used when renaming a sheet). */
export function renameSheetInFormula(raw, from, to) {
  if (!raw.startsWith('=')) return raw;
  const src = raw.slice(1);
  let toks;
  try {
    toks = tokenize(src);
  } catch {
    return raw;
  }
  const lower = from.toLowerCase();
  const prefix = sheetPrefix(to);
  let out = '';
  let last = 0;
  for (const t of toks) {
    if (t.type !== 'ref' || t.sheet?.toLowerCase() !== lower) continue;
    out += src.slice(last, t.pos) + prefix + src.slice(t.pos + t.sheetText.length, t.end);
    last = t.end;
  }
  return last === 0 ? raw : '=' + out + src.slice(last);
}

/**
 * Point references at cells that were moved (cut and pasted) by (dr, dc) to their new place.
 * `isSource(sheet)` tells whether a reference's sheet (undefined = the formula's own sheet) is the sheet
 * the cells came from. A reference moves, absolute parts too, only if it lies entirely inside `block`
 * ({ r1, r2, c1, c2 }, inclusive; r2 = Infinity for whole columns, c2 = Infinity for whole rows).
 */
export function moveRefs(raw, isSource, block, dr, dc) {
  if (!raw.startsWith('=') || (dr === 0 && dc === 0)) return raw;
  const src = raw.slice(1);
  let toks;
  try {
    toks = tokenize(src);
  } catch {
    return raw;
  }
  const inside = (p) =>
    p.col !== null &&
    p.col >= block.c1 &&
    p.col <= block.c2 &&
    (p.row === null ? block.r1 === 0 && block.r2 === Infinity : p.row >= block.r1 && p.row <= block.r2);
  const move = (p) => partText({ ...p, col: p.col + dc, row: p.row === null ? null : p.row + dr });
  let out = '';
  let last = 0;
  for (const t of toks) {
    if (t.type !== 'ref' || !isSource(t.sheet) || !inside(t.a) || (t.b && !inside(t.b))) continue;
    out += src.slice(last, t.pos) + t.sheetText + move(t.a) + (t.b ? ':' + move(t.b) : '');
    last = t.end;
  }
  return last === 0 ? raw : '=' + out + src.slice(last);
}

/** Shift relative references in a formula by (dr, dc). Non-formulas are returned unchanged. */
export function shiftFormula(raw, dr, dc) {
  if (!raw.startsWith('=') || (dr === 0 && dc === 0)) return raw;
  const src = raw.slice(1);
  let toks;
  try {
    toks = tokenize(src);
  } catch {
    return raw;
  }
  let out = '';
  let last = 0;
  for (const t of toks) {
    if (t.type !== 'ref') continue;
    out += src.slice(last, t.pos);
    // Whole-column refs keep their row-less form; only columns shift.
    const a = shiftPart(t.a, t.a.row === null ? 0 : dr, dc);
    const b = t.b ? shiftPart(t.b, t.b.row === null ? 0 : dr, dc) : '';
    out += a === null || b === null ? '#REF!' : t.sheetText + a + (t.b ? ':' + b : '');
    last = t.end;
  }
  return '=' + out + src.slice(last);
}
