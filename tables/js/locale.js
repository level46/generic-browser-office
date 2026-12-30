/**
 * The way formulas and values are typed. German: formulas are shown and typed the way German Excel does it
 * (=SUMME(A1:A3;2,5), WAHR/FALSCH, comma as decimal separator), while the
 * workbook keeps canonical English formulas so .xlsx files stay compatible.
 * In English mode formulas, numbers and dates are shown and typed the British way.
 */
import { DEC, EN } from '../../shared/lang.js';
import { tokenize } from './engine/formula.js';
import { isFormula, parseLiteral } from './engine/workbook.js';
import { DATE_FORMAT, parseDateInput } from './engine/dates.js';
import { formatNumber, isDateFormat } from './numfmt.js';

/** English → German Excel function names. */
export const EN_TO_DE = {
  SUM: 'SUMME', PRODUCT: 'PRODUKT', AVERAGE: 'MITTELWERT', MIN: 'MIN', MAX: 'MAX', MEDIAN: 'MEDIAN',
  COUNT: 'ANZAHL', COUNTA: 'ANZAHL2', COUNTBLANK: 'ANZAHLLEEREZELLEN',
  SUMIF: 'SUMMEWENN', COUNTIF: 'ZÄHLENWENN', AVERAGEIF: 'MITTELWERTWENN', SUMPRODUCT: 'SUMMENPRODUKT',
  ABS: 'ABS', INT: 'GANZZAHL', SQRT: 'WURZEL', POWER: 'POTENZ', MOD: 'REST',
  ROUND: 'RUNDEN', ROUNDUP: 'AUFRUNDEN', ROUNDDOWN: 'ABRUNDEN',
  PI: 'PI', EXP: 'EXP', LN: 'LN', LOG10: 'LOG10', RAND: 'ZUFALLSZAHL',
  AND: 'UND', OR: 'ODER', NOT: 'NICHT', TRUE: 'WAHR', FALSE: 'FALSCH',
  IF: 'WENN', IFERROR: 'WENNFEHLER', IFNA: 'WENNNV',
  CONCAT: 'TEXTKETTE', CONCATENATE: 'VERKETTEN', LEN: 'LÄNGE', UPPER: 'GROSS', LOWER: 'KLEIN',
  TRIM: 'GLÄTTEN', LEFT: 'LINKS', RIGHT: 'RECHTS', MID: 'TEIL', SUBSTITUTE: 'WECHSELN',
  ISBLANK: 'ISTLEER', ISNUMBER: 'ISTZAHL', ISTEXT: 'ISTTEXT', ISERROR: 'ISTFEHLER', NA: 'NV',
  TODAY: 'HEUTE', NOW: 'JETZT',
  VLOOKUP: 'SVERWEIS', HLOOKUP: 'WVERWEIS', MATCH: 'VERGLEICH', INDEX: 'INDEX',
  SUMIFS: 'SUMMEWENNS', COUNTIFS: 'ZÄHLENWENNS', AVERAGEIFS: 'MITTELWERTWENNS', MAXIFS: 'MAXWENNS', MINIFS: 'MINWENNS',
  DATE: 'DATUM', TIME: 'ZEIT', YEAR: 'JAHR', MONTH: 'MONAT', DAY: 'TAG', HOUR: 'STUNDE', MINUTE: 'MINUTE', SECOND: 'SEKUNDE',
  WEEKDAY: 'WOCHENTAG', WEEKNUM: 'KALENDERWOCHE', ISOWEEKNUM: 'ISOKALENDERWOCHE', EDATE: 'EDATUM', EOMONTH: 'MONATSENDE',
  DAYS: 'TAGE', DATEDIF: 'DATEDIF', NETWORKDAYS: 'NETTOARBEITSTAGE',
  TEXT: 'TEXT', VALUE: 'WERT', TEXTJOIN: 'TEXTVERKETTEN', PROPER: 'GROSS2', FIND: 'FINDEN', SEARCH: 'SUCHEN',
  REPLACE: 'ERSETZEN', REPT: 'WIEDERHOLEN', EXACT: 'IDENTISCH',
  ISEVEN: 'ISTGERADE', ISODD: 'ISTUNGERADE', SIGN: 'VORZEICHEN', CEILING: 'OBERGRENZE', FLOOR: 'UNTERGRENZE',
  LARGE: 'KGRÖSSTE', SMALL: 'KKLEINSTE', RANK: 'RANG', STDEV: 'STABW', VAR: 'VARIANZ', ROWS: 'ZEILEN', COLUMNS: 'SPALTEN',
  ROW: 'ZEILE', COLUMN: 'SPALTE', IFS: 'WENNS', SWITCH: 'ERSTERWERT', CHOOSE: 'WAHL',
  XLOOKUP: 'XVERWEIS', UNIQUE: 'EINDEUTIG', SORT: 'SORTIEREN', SORTBY: 'SORTIERENNACH', FILTER: 'FILTER',
  SEQUENCE: 'SEQUENZ', TRANSPOSE: 'MTRANS',
};
export const DE_TO_EN = Object.fromEntries(Object.entries(EN_TO_DE).map(([en, de]) => [de, en]));

/** What a function, an error, a yes or no is called on the page. */
export const functionName = (en) => (EN ? en : EN_TO_DE[en] ?? en);
export const errorName = (code) => (EN ? code : ERRORS_DE[code] ?? code);
export const yesNo = (v) => (EN ? (v ? 'TRUE' : 'FALSE') : v ? 'WAHR' : 'FALSCH');

/** German names of error values, for display. */
export const ERRORS_DE = {
  '#VALUE!': '#WERT!', '#REF!': '#BEZUG!', '#NUM!': '#ZAHL!', '#N/A': '#NV',
  '#CIRC!': '#ZIRKELBEZUG!', '#ERROR!': '#FEHLER!', '#SPILL!': '#ÜBERLAUF!', '#CALC!': '#KALK!',
};

/** Canonical formula → what the user sees in the editor. */
export function localizeFormula(raw) {
  if (!isFormula(raw)) return raw;
  const src = raw.slice(1);
  let toks;
  try {
    toks = tokenize(src);
  } catch {
    return raw;
  }
  let out = '';
  let last = 0;
  toks.forEach((t, i) => {
    let rep;
    if (t.type === 'num') rep = src.slice(t.pos, t.end).replace('.', DEC);
    else if (t.type === 'sep') rep = EN ? ',' : ';';
    else if (t.type === 'ident') {
      const name = t.value.toUpperCase().replace(/^(_XLFN\.|_XLWS\.)+/, '');
      const isFn = toks[i + 1]?.type === 'lp';
      if (isFn || name === 'TRUE' || name === 'FALSE') rep = EN ? name : EN_TO_DE[name];
    }
    if (rep !== undefined) {
      out += src.slice(last, t.pos) + rep;
      last = t.end;
    }
  });
  return '=' + out + src.slice(last);
}

const WORD_START = /[A-Za-z_$À-￿]/;
const WORD = /[A-Za-z_$À-￿][\w$.À-￿]*/y;
const NUMBER = EN ? /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y : /\d+(?:,\d+)?(?:[eE][+-]?\d+)?/y;

/** What the user typed in a formula → canonical formula. English names and "," separators are accepted too. */
export function delocalizeFormula(text) {
  if (!text.startsWith('=')) return text;
  let out = '=';
  let i = 1;
  const s = text;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      // String literal or quoted sheet name: copy verbatim (doubled quotes escape).
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === ch) {
          if (s[j + 1] === ch) {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out += s.slice(i, j);
      i = j;
      continue;
    }
    if (WORD_START.test(ch)) {
      WORD.lastIndex = i;
      const word = WORD.exec(s)[0];
      i += word.length;
      let k = i;
      while (s[k] === ' ') k++;
      const up = word.toUpperCase();
      if (s[k] === '(') out += DE_TO_EN[up] ?? up;
      else if (s[k] !== '!' && (up === 'WAHR' || up === 'FALSCH')) out += DE_TO_EN[up];
      else out += word;
      continue;
    }
    if (/\d/.test(ch)) {
      NUMBER.lastIndex = i;
      const num = NUMBER.exec(s)[0];
      out += num.replace(',', '.');
      i += num.length;
      continue;
    }
    out += ch === ';' ? ',' : ch;
    i++;
  }
  return out;
}

const TYPED_NUMBER = EN ? /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:[eE][+-]?\d+)?%?$/ : /^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)?(?:,\d+)?(?:[eE][+-]?\d+)?%?$/;

/** Parse a German number like "1.234,56" or "12,5%" into canonical text ("1234.56", "12.5%"), or null. */
export function germanNumberToCanonical(text) {
  const t = text.trim();
  if (!/\d/.test(t) || !TYPED_NUMBER.test(t)) return null;
  return EN ? t.replace(/,/g, '') : t.replace(/\./g, '').replace(',', '.');
}

/** User input (German) → canonical raw cell content. */
export function fromInput(text) {
  if (isFormula(text)) return delocalizeFormula(text);
  if (text.startsWith("'") || text.trim() === '') return text;
  const num = germanNumberToCanonical(text);
  if (num !== null) return num;
  const date = parseDateInput(text);
  if (date) return String(date.serial);
  const up = text.trim().toUpperCase();
  if (up === 'WAHR' || up === 'TRUE') return 'TRUE';
  if (up === 'FALSCH' || up === 'FALSE') return 'FALSE';
  // Anything else is text; protect text that would otherwise read as a canonical number (e.g. "1.5").
  return typeof parseLiteral(text) === 'number' ? "'" + text : text;
}

/** The number format a typed date or time needs ("31.12.2026" → dd.mm.yyyy), or undefined. */
export function inputFormat(text) {
  if (isFormula(text) || text.startsWith("'")) return undefined;
  return parseDateInput(text)?.fmt;
}

/** Canonical raw cell content → text shown in the editor / formula bar. */
export function toEditText(raw, fmt) {
  if (isFormula(raw)) return localizeFormula(raw);
  if (raw.startsWith("'")) return raw;
  const v = parseLiteral(raw);
  // Dates are edited as dates, like in Excel.
  if (typeof v === 'number' && fmt && isDateFormat(fmt) && v >= 0) {
    const s = formatNumber(v % 1 ? (v >= 1 ? `${DATE_FORMAT} hh:mm` : 'hh:mm') : DATE_FORMAT, v);
    if (s) return s;
  }
  if (typeof v === 'number') return raw.trim().replace('.', DEC);
  if (typeof v === 'boolean') return yesNo(v);
  return raw;
}
