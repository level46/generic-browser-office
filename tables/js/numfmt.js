/**
 * Excel number formats ("#,##0.00", "0%", "dd.mm.yyyy", …), displayed the German way
 * ("," decimals, "." thousands, German month and day names) or the British way.
 * Covers the formats people actually use; anything exotic returns null (shown as General).
 */

import { DEC, EN } from '../../shared/lang.js';

const MONTHS = EN ? ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] : ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const DAYS = EN ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] : ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

/** Split a format into sections at ";" outside quotes and brackets. */
function sections(fmt) {
  const out = [];
  let cur = '';
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch === '"') {
      const j = fmt.indexOf('"', i + 1);
      const end = j < 0 ? fmt.length : j;
      cur += fmt.slice(i, end + 1);
      i = end;
    } else if (ch === '\\' || ch === '_' || ch === '*') {
      cur += fmt.slice(i, i + 2);
      i++;
    } else if (ch === '[') {
      const j = fmt.indexOf(']', i);
      const end = j < 0 ? fmt.length : j;
      cur += fmt.slice(i, end + 1);
      i = end;
    } else if (ch === ';') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Tokenize one section into literals and format characters.
 * Returns { tokens: [{ lit } | { code }], cond, elapsed } where code is the raw format text.
 */
function tokenize(sec) {
  const tokens = [];
  let cond = null;
  const lit = (s) => {
    const last = tokens[tokens.length - 1];
    if (last && 'lit' in last) last.lit += s;
    else tokens.push({ lit: s });
  };
  for (let i = 0; i < sec.length; i++) {
    const ch = sec[i];
    if (ch === '"') {
      const j = sec.indexOf('"', i + 1);
      const end = j < 0 ? sec.length : j;
      lit(sec.slice(i + 1, end));
      i = end;
    } else if (ch === '\\') {
      lit(sec[i + 1] ?? '');
      i++;
    } else if (ch === '_') {
      lit(' ');
      i++;
    } else if (ch === '*') {
      i++; // fill character: ignored
    } else if (ch === '[') {
      const j = sec.indexOf(']', i);
      const end = j < 0 ? sec.length : j;
      const inner = sec.slice(i + 1, end);
      if (/^\$/.test(inner)) lit(inner.slice(1).split('-')[0]); // [$€-407]
      else if (/^[<>=]/.test(inner)) cond = inner;
      else if (/^(h+|m+|s+)$/i.test(inner)) tokens.push({ code: '[' + inner.toLowerCase() + ']' });
      // colors ([Red]) and anything else: ignored
      i = end;
    } else tokens.push({ code: ch });
  }
  return { tokens, cond };
}

const isDateCode = (tokens) => tokens.some((t) => 'code' in t && /^([ymdhs]|\[(h+|m+|s+)\])$/i.test(t.code));

function matchesCond(cond, v) {
  const m = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(cond);
  if (!m) return true;
  const n = Number(m[2]);
  return { '<': v < n, '>': v > n, '=': v === n, '<=': v <= n, '>=': v >= n, '<>': v !== n }[m[1]];
}

/** Format number `v` with `fmt`; null when the format can't be handled. */
export function formatNumber(fmt, v) {
  if (!fmt || /^general$/i.test(fmt)) return null;
  const secs = sections(fmt).map(tokenize);
  let sec = secs[0];
  let negSection = false;
  if (secs.some((s) => s.cond)) {
    // [>100]0;[<0]…: first matching condition wins; the last section is the fallback.
    sec = secs.find((s) => !s.cond || matchesCond(s.cond, v)) ?? secs[secs.length - 1];
    negSection = sec !== secs[0] && v < 0;
  } else if (v < 0 && secs.length > 1 && secs[1].tokens.length) {
    sec = secs[1];
    negSection = true;
  } else if (v === 0 && secs.length > 2 && secs[2].tokens.length) sec = secs[2];

  const codes = sec.tokens.filter((t) => 'code' in t).map((t) => t.code).join('');
  if (/general/i.test(codes) || codes.includes('@')) return null;
  if (isDateCode(sec.tokens)) return formatDate(sec.tokens, v);
  return formatPlain(sec.tokens, negSection ? Math.abs(v) : v);
}

// ---------------------------------------------------------------- numbers

function groupThousands(int) {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, EN ? ',' : '.');
}

function formatPlain(tokens, v) {
  // Find the run of digit placeholders; everything else is literal.
  const parts = []; // { lit } or { num } (one number slot)
  let pattern = '';
  let inNum = false;
  for (const t of tokens) {
    if ('lit' in t) {
      if (inNum) parts.push({ num: true });
      inNum = false;
      parts.push({ lit: t.lit });
      continue;
    }
    const c = t.code;
    if (/[0#?.,]/.test(c) || (inNum && /[eE+\-]/.test(c) && /[eE]/.test(pattern + c)) || (inNum && c === '/')) {
      if (!inNum && pattern) return null; // two separate number slots: unsupported
      pattern += c;
      inNum = true;
    } else if (c === '%') {
      if (inNum) parts.push({ num: true });
      inNum = false;
      parts.push({ lit: '%', pct: true });
    } else if (!/[a-z]/i.test(c)) {
      if (inNum) parts.push({ num: true });
      inNum = false;
      parts.push({ lit: c });
    } else return null; // unknown code
  }
  if (inNum) parts.push({ num: true });
  if (!pattern) return parts.map((p) => p.lit ?? '').join('');
  if (pattern.includes('/')) return null; // fractions

  let x = v;
  for (const p of parts) if (p.pct) x *= 100;
  const neg = x < 0;
  x = Math.abs(x);

  let numText;
  const e = /[eE][+-]/.exec(pattern);
  if (e) {
    const mant = pattern.slice(0, e.index);
    const expDigits = (pattern.slice(e.index + 2).match(/0/g) ?? []).length || 1;
    const dot = mant.indexOf('.');
    const decimals = dot < 0 ? 0 : (mant.slice(dot + 1).match(/[0#?]/g) ?? []).length;
    let exp = x === 0 ? 0 : Math.floor(Math.log10(x));
    let m = x / 10 ** exp;
    if (Number(m.toFixed(decimals)) >= 10) {
      exp++;
      m /= 10;
    }
    const sign = exp < 0 ? '-' : pattern[e.index + 1] === '+' ? '+' : '';
    numText = m.toFixed(decimals).replace('.', DEC) + 'E' + sign + String(Math.abs(exp)).padStart(expDigits, '0');
  } else {
    let p = pattern;
    // Trailing commas scale by 1000 each ("#,##0," shows thousands).
    while (p.endsWith(',')) {
      x /= 1000;
      p = p.slice(0, -1);
    }
    const dot = p.indexOf('.');
    const intPat = dot < 0 ? p : p.slice(0, dot);
    const fracPat = dot < 0 ? '' : p.slice(dot + 1).replace(/,/g, '');
    const grouping = intPat.includes(',');
    const minInt = (intPat.match(/0/g) ?? []).length;
    if (x >= 1e21) return null; // toFixed switches to exponent notation
    let [int, frac = ''] = x.toFixed(fracPat.length).split('.');
    if (int === '0' && minInt === 0) int = '';
    int = int.padStart(minInt, '0');
    int = int.padStart((intPat.match(/[0?]/g) ?? []).length, ' '); // "?" pads with spaces
    if (grouping) int = groupThousands(int);
    // "#" drops trailing zeros, "?" turns them into spaces, "0" keeps them.
    const f = frac.split('');
    for (let i = f.length - 1; i >= 0 && f[i] === '0' && fracPat[i] !== '0'; i--) f[i] = fracPat[i] === '?' ? ' ' : '';
    frac = f.join('');
    numText = int + (frac ? DEC + frac : '');
    if (numText === '' && !pattern.includes('?')) numText = '0';
  }
  const body = parts.map((p) => (p.num ? numText : p.lit)).join('');
  return neg && /[1-9]/.test(numText) ? '-' + body : body;
}

// ---------------------------------------------------------------- dates

function formatDate(tokens, v) {
  // Group consecutive identical codes: "yyyy", "mm", "dd", "hh", "AM/PM", ".0".
  const items = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if ('lit' in t) {
      items.push(t);
      continue;
    }
    const c = t.code;
    if (c.startsWith('[')) {
      items.push({ code: c });
      continue;
    }
    const rest = tokens.slice(i).map((x) => ('code' in x ? x.code : '\u0000')).join('');
    const ampm = /^(AM\/PM|am\/pm|A\/P|a\/p)/.exec(rest);
    if (ampm) {
      items.push({ code: 'ampm', short: ampm[1].length === 3 });
      i += ampm[1].length - 1;
      continue;
    }
    const lower = c.toLowerCase();
    if ('ymdhs'.includes(lower)) {
      let n = 1;
      while (tokens[i + n] && tokens[i + n].code?.toLowerCase() === lower) n++;
      items.push({ code: lower, n });
      i += n - 1;
    } else if (c === '.' && tokens[i + 1]?.code === '0') {
      let n = 0;
      while (tokens[i + 1 + n]?.code === '0') n++;
      items.push({ code: 'frac', n });
      i += n;
    } else if (c === '0') {
      items.push({ lit: '0' });
    } else items.push({ lit: c });
  }

  // "m" means minutes right after an hour or right before a second.
  const codeItems = items.filter((x) => x.code);
  codeItems.forEach((it, k) => {
    if (it.code !== 'm' || it.n > 2) return;
    const prev = codeItems[k - 1]?.code;
    const next = codeItems[k + 1]?.code;
    if (prev === 'h' || prev === '[h]' || next === 's' || next === '[s]') it.code = 'min';
  });

  const hasAmPm = items.some((x) => x.code === 'ampm');
  const fracDigits = Math.max(0, ...items.filter((x) => x.code === 'frac').map((x) => x.n));
  // Round to the shown precision (seconds or fractions of them) before splitting the date.
  const unit = 86400 * 10 ** fracDigits;
  const ticks = Math.round(v * unit);
  if (!Number.isFinite(ticks)) return null;
  const dayTicks = Math.floor(ticks / unit);
  const date = new Date(EXCEL_EPOCH + dayTicks * 86400000);
  const secTotal = (ticks - dayTicks * unit) / 10 ** fracDigits;
  const sec = Math.floor(secTotal);
  const frac = Math.round((secTotal - sec) * 10 ** fracDigits);
  const H = Math.floor(sec / 3600);
  const M = Math.floor((sec % 3600) / 60);
  const S = sec % 60;
  const pad = (x, n) => String(x).padStart(n, '0');

  let out = '';
  for (const it of items) {
    if ('lit' in it) {
      out += it.lit;
      continue;
    }
    switch (it.code) {
      case 'y':
        out += it.n <= 2 ? pad(date.getUTCFullYear() % 100, 2) : String(date.getUTCFullYear());
        break;
      case 'm':
        out +=
          it.n === 1 ? date.getUTCMonth() + 1
          : it.n === 2 ? pad(date.getUTCMonth() + 1, 2)
          : it.n === 3 ? MONTHS[date.getUTCMonth()].slice(0, 3)
          : it.n === 5 ? MONTHS[date.getUTCMonth()][0]
          : MONTHS[date.getUTCMonth()];
        break;
      case 'd':
        out +=
          it.n === 1 ? date.getUTCDate()
          : it.n === 2 ? pad(date.getUTCDate(), 2)
          : it.n === 3 ? DAYS[date.getUTCDay()].slice(0, EN ? 3 : 2)
          : DAYS[date.getUTCDay()];
        break;
      case 'h': {
        const h = hasAmPm ? ((H + 11) % 12) + 1 : H;
        out += it.n >= 2 ? pad(h, 2) : h;
        break;
      }
      case 'min':
        out += it.n >= 2 ? pad(M, 2) : M;
        break;
      case 's':
        out += it.n >= 2 ? pad(S, 2) : S;
        break;
      case '[h]':
      case '[hh]':
        out += pad(dayTicks * 24 + H, it.code.length - 2);
        break;
      case '[m]':
      case '[mm]':
        out += pad((dayTicks * 24 + H) * 60 + M, it.code.length - 2);
        break;
      case '[s]':
      case '[ss]':
        out += pad(dayTicks * 86400 + sec, it.code.length - 2);
        break;
      case 'frac':
        out += DEC + pad(frac, it.n);
        break;
      case 'ampm':
        out += H < 12 ? (it.short ? 'A' : 'AM') : it.short ? 'P' : 'PM';
        break;
    }
  }
  return out;
}

/** Whether a format shows dates or times. */
export function isDateFormat(fmt) {
  if (!fmt) return false;
  const sec = sections(fmt)[0];
  return isDateCode(tokenize(sec).tokens);
}
