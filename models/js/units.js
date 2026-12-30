/**
 * Lengths and angles as people type and read them. Everything is stored in millimetres; a model
 * shows mm, cm or m. Input follows German habits: "2,40" or "2.40", "30cm", "1,5 m", and simple
 * sums such as "240+12" or "3*600". Several values are separated by ";" or "x" ("120;80", "120x80").
 */
import { LOCALE, DEC } from '../../shared/lang.js';


export const UNIT_MM = { mm: 1, cm: 10, m: 1000 };

const UNIT_RE = /^(mm|cm|dm|m|km|°)/i;
const FACTORS = { mm: 1, cm: 10, dm: 100, m: 1000, km: 1e6, '°': 1 };

/**
 * One length typed by a person → millimetres, or NaN. `unit` is the model's unit for plain numbers.
 * Accepts + - * / and parentheses; a unit belongs to the number before it.
 */
export function parseLength(input, unit = 'mm') {
  const src = String(input ?? '').trim().replace(/\s+/g, '').replace(/,/g, '.');
  if (!src) return NaN;
  let i = 0;
  const base = UNIT_MM[unit] || 1;
  const peek = () => src[i];
  function number() {
    const m = src.slice(i).match(/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i);
    if (!m) throw new Error('number');
    i += m[0].length;
    let v = Number(m[0]);
    const u = src.slice(i).match(UNIT_RE);
    if (u) { i += u[0].length; v *= FACTORS[u[0].toLowerCase()]; return { v, scaled: true }; }
    return { v, scaled: false };
  }
  // Returns { v, scaled }: scaled says the value already is in mm (it carried a unit).
  function factor() {
    if (peek() === '-') { i++; const f = factor(); return { v: -f.v, scaled: f.scaled }; }
    if (peek() === '+') { i++; return factor(); }
    if (peek() === '(') {
      i++;
      const e = expr();
      if (peek() !== ')') throw new Error(')');
      i++;
      return e;
    }
    return number();
  }
  const mm = (t) => (t.scaled ? t.v : t.v * base);
  function term() {
    let a = factor();
    while (peek() === '*' || peek() === '/') {
      const op = src[i++];
      const b = factor();
      // A length times a plain number stays a length: "3*600" is 1800 mm in a mm model.
      const plainB = b.scaled ? b.v / base : b.v;
      a = op === '*' ? { v: a.v * plainB, scaled: a.scaled } : { v: a.v / plainB, scaled: a.scaled };
    }
    return a;
  }
  function expr() {
    let a = term();
    while (peek() === '+' || peek() === '-') {
      const op = src[i++];
      const b = term();
      a = { v: op === '+' ? mm(a) + mm(b) : mm(a) - mm(b), scaled: true };
    }
    return a;
  }
  try {
    const r = expr();
    if (i !== src.length) return NaN;
    const v = mm(r);
    return Number.isFinite(v) ? v : NaN;
  } catch {
    return NaN;
  }
}

/** Several values ("120;80", "120 x 80 x 40") → array of mm; NaN entries where unreadable. */
export function parseLengths(input, unit = 'mm') {
  return String(input ?? '').split(/[;×]|\s*x\s*/i).map((s) => s.trim()).filter(Boolean).map((s) => parseLength(s, unit));
}

/** Degrees as typed ("45", "-90°", "22,5") → number, or NaN. */
export function parseAngle(input) {
  const v = parseLength(String(input ?? '').replace(/°/g, ''), 'mm');
  return Number.isFinite(v) ? v : NaN;
}

const DECIMALS = { mm: 1, cm: 1, m: 3 };

/** mm → "240 mm", "24 cm", "2,4 m" in the model's unit (German decimal comma). */
export function formatLength(mm, unit = 'mm', { withUnit = true } = {}) {
  if (!Number.isFinite(mm)) return '–';
  const v = mm / (UNIT_MM[unit] || 1);
  const d = DECIMALS[unit] ?? 1;
  let s = (Math.round(v * 10 ** d) / 10 ** d).toFixed(d).replace(/\.?0+$/, '');
  if (s === '-0') s = '0';
  s = s.replace('.', DEC);
  return withUnit ? `${s} ${unit}` : s;
}

/** mm² → "12,35 m²" (architecture) or "1.250 mm²" / "12,5 cm²". */
export function formatArea(mm2, unit = 'mm') {
  if (!Number.isFinite(mm2)) return '–';
  if (unit === 'm') return `${(mm2 / 1e6).toFixed(2).replace('.', DEC)} m²`;
  if (unit === 'cm') return `${(Math.round(mm2 / 10) / 10).toLocaleString(LOCALE)} cm²`;
  return `${Math.round(mm2).toLocaleString(LOCALE)} mm²`;
}

/** mm³ → "1,2 m³" or "34,5 cm³" (what a print weighs follows from cm³). */
export function formatVolume(mm3, unit = 'mm') {
  if (!Number.isFinite(mm3)) return '–';
  if (unit === 'm') return `${(mm3 / 1e9).toFixed(2).replace('.', DEC)} m³`;
  return `${(Math.round(mm3 / 100) / 10).toLocaleString(LOCALE)} cm³`;
}

export const formatAngle = (deg) => `${(Math.round(deg * 10) / 10).toString().replace('.', DEC)}°`;
