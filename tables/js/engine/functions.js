/** Built-in spreadsheet functions. */
import { EN } from '../../../shared/lang.js';
import {
  ERR, FError, isRange, scalar, toNum, toStr, toBool, compare, parseNumberText,
} from './formula.js';
import { dateSerial, parseDateInput, serialToDate } from './dates.js';
import { formatNumber } from '../numfmt.js';

// --- helpers ---------------------------------------------------------------

/** Collect numbers like SUM does: ranges contribute only numeric cells, direct args are coerced. */
function numbers(args) {
  const out = [];
  for (const a of args) {
    if (isRange(a)) {
      for (const row of a.vals)
        for (const v of row) {
          if (v instanceof FError) return v;
          if (typeof v === 'number') out.push(v);
        }
    } else if (a !== null) {
      const n = toNum(a);
      if (n instanceof FError) return n;
      out.push(n);
    }
  }
  return out;
}

function flat(a) {
  return isRange(a) ? a.vals.flat() : [a];
}

function rangeOf(a) {
  return isRange(a) ? a : { kind: 'range', vals: [[a]] };
}

/** Wrap a numeric aggregate. */
const agg = (f) => (args) => {
  const ns = numbers(args);
  return ns instanceof FError ? ns : f(ns);
};

/** Wrap a function taking scalar numbers. */
const numFn = (f, min, max = min) => (args) => {
  if (args.length < min || args.length > max) return ERR.VALUE;
  const ns = [];
  for (const a of args) {
    const n = toNum(scalar(a));
    if (n instanceof FError) return n;
    ns.push(n);
  }
  return f(...ns);
};

const strArg = (a) => {
  const v = scalar(a);
  return v instanceof FError ? v : toStr(v);
};

const roundTo = (n, d, mode) => {
  const f = Math.pow(10, Math.trunc(d));
  const x = Math.abs(n) * f;
  // Nudge to counter binary floating point error (e.g. 1.005 * 100 = 100.49999...).
  const eps = 1e-9;
  const r = mode === 'round' ? Math.round(x + eps) : mode === 'up' ? Math.ceil(x - eps) : Math.floor(x + eps);
  return (Math.sign(n) * r) / f;
};

/** Build a predicate from a SUMIF/COUNTIF criteria value like ">5", "<>x", "a*". */
export function criteria(c) {
  if (typeof c === 'number') return (v) => typeof v === 'number' && v === c;
  if (typeof c === 'boolean') return (v) => v === c;
  if (c === null || c instanceof FError) return (v) => v === null || v === '';
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c);
  const op = m[1] ?? '=';
  const rest = m[2];
  const parsed = parseNumberText(rest);
  const n = Number.isNaN(parsed) || rest.trim().endsWith('%') ? null : parsed;
  if (n !== null) {
    return (v) => {
      if (typeof v !== 'number') return op === '<>';
      switch (op) {
        case '=': return v === n;
        case '<>': return v !== n;
        case '<': return v < n;
        case '>': return v > n;
        case '<=': return v <= n;
        default: return v >= n;
      }
    };
  }
  if (op === '=' || op === '<>') {
    const neg = op === '<>';
    if (rest === '') return (v) => (v === null || v === '') !== neg;
    const re = new RegExp(
      '^' + rest.replace(/~([*?])|([*?])|[.+^${}()|[\]\\]/g, (s, esc, wild) =>
        esc ? '\\' + esc : wild ? (wild === '*' ? '[\\s\\S]*' : '[\\s\\S]') : '\\' + s,
      ) + '$',
      'i',
    );
    return (v) => (typeof v === 'string' && re.test(v)) !== neg;
  }
  return (v) => {
    if (typeof v !== 'string') return false;
    const d = compare(v, rest);
    return op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0;
  };
}

function ifAgg(args, kind) {
  if (args.length < 2 || args.length > 3) return ERR.VALUE;
  const range = rangeOf(args[0]);
  const crit = scalar(args[1]);
  if (crit instanceof FError) return crit;
  const pred = criteria(crit);
  const target = args[2] !== undefined ? rangeOf(args[2]) : range;
  let sum = 0;
  let count = 0;
  range.vals.forEach((row, r) =>
    row.forEach((v, c) => {
      if (!pred(v)) return;
      if (kind === 'count') return void count++;
      const t = target.vals[r]?.[c];
      if (typeof t === 'number') {
        sum += t;
        count++;
      }
    }),
  );
  if (kind === 'count') return count;
  if (kind === 'sum') return sum;
  return count ? sum / count : ERR.DIV0;
}

const excelEpoch = Date.UTC(1899, 11, 30);
function nowSerial(d, withTime) {
  const local = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
  const serial = (local - excelEpoch) / 86400000;
  return withTime ? serial : Math.floor(serial);
}

// --- function table --------------------------------------------------------

export const FUNCS = {
  SUM: agg((ns) => ns.reduce((a, b) => a + b, 0)),
  PRODUCT: agg((ns) => ns.reduce((a, b) => a * b, 1)),
  AVERAGE: agg((ns) => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : ERR.DIV0)),
  MIN: agg((ns) => (ns.length ? Math.min(...ns) : 0)),
  MAX: agg((ns) => (ns.length ? Math.max(...ns) : 0)),
  MEDIAN: agg((ns) => {
    if (!ns.length) return ERR.NUM;
    const s = [...ns].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }),
  COUNT: (args) => {
    let n = 0;
    for (const a of args) {
      if (isRange(a)) n += a.vals.flat().filter((v) => typeof v === 'number').length;
      else if (a !== null && !(a instanceof FError) && !(toNum(a) instanceof FError)) n++;
    }
    return n;
  },
  COUNTA: (args) => args.reduce((n, a) => n + flat(a).filter((v) => v !== null).length, 0),
  COUNTBLANK: (args) => args.reduce((n, a) => n + flat(a).filter((v) => v === null || v === '').length, 0),
  SUMIF: (args) => ifAgg(args, 'sum'),
  COUNTIF: (args) => ifAgg(args, 'count'),
  AVERAGEIF: (args) => ifAgg(args, 'avg'),
  SUMPRODUCT: (args) => {
    if (!args.length) return ERR.VALUE;
    const rs = args.map(rangeOf);
    const rows = rs[0].vals.length;
    const cols = rs[0].vals[0]?.length ?? 0;
    if (rs.some((r) => r.vals.length !== rows || (r.vals[0]?.length ?? 0) !== cols)) return ERR.VALUE;
    let sum = 0;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        let p = 1;
        for (const rg of rs) {
          const v = rg.vals[r][c];
          if (v instanceof FError) return v;
          p *= typeof v === 'number' ? v : 0;
        }
        sum += p;
      }
    return sum;
  },

  ABS: numFn(Math.abs, 1),
  INT: numFn(Math.floor, 1),
  SQRT: numFn((n) => (n < 0 ? ERR.NUM : Math.sqrt(n)), 1),
  POWER: numFn((a, b) => {
    const r = Math.pow(a, b);
    return Number.isFinite(r) ? r : ERR.NUM;
  }, 2),
  MOD: numFn((n, d) => (d === 0 ? ERR.DIV0 : n - d * Math.floor(n / d)), 2),
  ROUND: numFn((n, d = 0) => roundTo(n, d, 'round'), 1, 2),
  ROUNDUP: numFn((n, d = 0) => roundTo(n, d, 'up'), 1, 2),
  ROUNDDOWN: numFn((n, d = 0) => roundTo(n, d, 'down'), 1, 2),
  PI: numFn(() => Math.PI, 0),
  EXP: numFn(Math.exp, 1),
  LN: numFn((n) => (n <= 0 ? ERR.NUM : Math.log(n)), 1),
  LOG10: numFn((n) => (n <= 0 ? ERR.NUM : Math.log10(n)), 1),
  RAND: numFn(() => Math.random(), 0),

  AND: (args) => {
    let res = true;
    for (const a of args)
      for (const v of flat(a)) {
        if (v === null || (isRange(a) && typeof v === 'string')) continue;
        const b = toBool(v);
        if (b instanceof FError) return b;
        res &&= b;
      }
    return res;
  },
  OR: (args) => {
    let res = false;
    for (const a of args)
      for (const v of flat(a)) {
        if (v === null || (isRange(a) && typeof v === 'string')) continue;
        const b = toBool(v);
        if (b instanceof FError) return b;
        res ||= b;
      }
    return res;
  },
  NOT: (args) => {
    if (args.length !== 1) return ERR.VALUE;
    const b = toBool(scalar(args[0]));
    return b instanceof FError ? b : !b;
  },
  TRUE: () => true,
  FALSE: () => false,

  CONCAT: (args) => {
    let s = '';
    for (const a of args)
      for (const v of flat(a)) {
        if (v instanceof FError) return v;
        s += toStr(v);
      }
    return s;
  },
  CONCATENATE: (args) => {
    let s = '';
    for (const a of args) {
      const v = strArg(a);
      if (v instanceof FError) return v;
      s += v;
    }
    return s;
  },
  LEN: (args) => {
    const s = strArg(args[0] ?? null);
    return s instanceof FError ? s : s.length;
  },
  UPPER: (args) => {
    const s = strArg(args[0] ?? null);
    return s instanceof FError ? s : s.toUpperCase();
  },
  LOWER: (args) => {
    const s = strArg(args[0] ?? null);
    return s instanceof FError ? s : s.toLowerCase();
  },
  TRIM: (args) => {
    const s = strArg(args[0] ?? null);
    return s instanceof FError ? s : s.trim().replace(/ +/g, ' ');
  },
  LEFT: (args) => {
    const s = strArg(args[0] ?? null);
    const n = args.length > 1 ? toNum(scalar(args[1])) : 1;
    if (s instanceof FError) return s;
    if (n instanceof FError) return n;
    return n < 0 ? ERR.VALUE : s.slice(0, n);
  },
  RIGHT: (args) => {
    const s = strArg(args[0] ?? null);
    const n = args.length > 1 ? toNum(scalar(args[1])) : 1;
    if (s instanceof FError) return s;
    if (n instanceof FError) return n;
    return n < 0 ? ERR.VALUE : n === 0 ? '' : s.slice(-n);
  },
  MID: (args) => {
    if (args.length !== 3) return ERR.VALUE;
    const s = strArg(args[0]);
    const start = toNum(scalar(args[1]));
    const n = toNum(scalar(args[2]));
    if (s instanceof FError) return s;
    if (start instanceof FError) return start;
    if (n instanceof FError) return n;
    if (start < 1 || n < 0) return ERR.VALUE;
    return s.substr(start - 1, n);
  },
  SUBSTITUTE: (args) => {
    if (args.length < 3) return ERR.VALUE;
    const [s, from, to] = args.slice(0, 3).map(strArg);
    if (s instanceof FError) return s;
    if (from instanceof FError) return from;
    if (to instanceof FError) return to;
    return from === '' ? s : s.split(from).join(to);
  },

  ISBLANK: (args) => scalar(args[0] ?? null) === null,
  ISNUMBER: (args) => typeof scalar(args[0] ?? null) === 'number',
  ISTEXT: (args) => typeof scalar(args[0] ?? null) === 'string',
  ISERROR: (args) => scalar(args[0] ?? null) instanceof FError,
  NA: () => ERR.NA,

  TODAY: () => nowSerial(new Date(), false),
  NOW: () => nowSerial(new Date(), true),

  VLOOKUP: (args) => lookup(args, 'v'),
  HLOOKUP: (args) => lookup(args, 'h'),
  MATCH: (args) => {
    if (args.length < 2) return ERR.VALUE;
    const look = scalar(args[0]);
    if (look instanceof FError) return look;
    const list = flat(args[1]);
    const type = args.length > 2 ? toNum(scalar(args[2])) : 1;
    if (type instanceof FError) return type;
    if (type === 0) {
      const i = list.findIndex((v) => v !== null && !(v instanceof FError) && compare(v, look) === 0 && typeof v === typeof look);
      return i < 0 ? ERR.NA : i + 1;
    }
    let best = -1;
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (v === null || v instanceof FError) continue;
      const d = compare(v, look);
      if (type > 0 ? d <= 0 : d >= 0) best = i;
      else break;
    }
    return best < 0 ? ERR.NA : best + 1;
  },
  INDEX: (args) => {
    if (args.length < 2) return ERR.VALUE;
    const rg = rangeOf(args[0]);
    let r = toNum(scalar(args[1]));
    let c = args.length > 2 ? toNum(scalar(args[2])) : 1;
    if (r instanceof FError) return r;
    if (c instanceof FError) return c;
    if (rg.vals.length === 1 && args.length === 2) [r, c] = [1, r];
    const v = rg.vals[r - 1]?.[c - 1];
    return v === undefined ? ERR.REF : v;
  },
};

function lookup(args, dir) {
  if (args.length < 3) return ERR.VALUE;
  const look = scalar(args[0]);
  if (look instanceof FError) return look;
  let vals = rangeOf(args[1]).vals;
  if (dir === 'h') vals = vals[0]?.map((_, c) => vals.map((row) => row[c])) ?? [];
  const idx = toNum(scalar(args[2]));
  if (idx instanceof FError) return idx;
  const approx = args.length > 3 ? toBool(scalar(args[3])) : true;
  if (approx instanceof FError) return approx;
  if (idx < 1) return ERR.VALUE;
  if (idx > (vals[0]?.length ?? 0)) return ERR.REF;
  let hit = -1;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i][0];
    if (v === null || v instanceof FError) continue;
    const d = compare(v, look);
    if (!approx) {
      if (d === 0 && typeof v === typeof look) {
        hit = i;
        break;
      }
    } else if (d <= 0) hit = i;
    else break;
  }
  return hit < 0 ? ERR.NA : vals[hit][idx - 1] ?? 0;
}


// --- more functions: several conditions, dates, text, lookups and arrays ----

const arr = (vals) => ({ kind: 'range', vals });
const rowsOf = (a) => rangeOf(a).vals;
const width = (m) => m[0]?.length ?? 0;
const isVector = (m) => m.length === 1 || width(m) === 1;

/** A number argument; text like "31.12.2026" counts as the date it shows. */
function num(a) {
  const v = scalar(a);
  if (typeof v === 'string') {
    const d = parseDateInput(v);
    if (d) return d.serial;
  }
  return toNum(v);
}
const nums = (args, n) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    const v = args[i] === undefined || args[i] === null ? 0 : num(args[i]);
    if (v instanceof FError) return v;
    out.push(v);
  }
  return out;
};
const optNum = (a, dflt) => (a === undefined || a === null ? dflt : num(a));

/** SUMIFS & co.: pairs of (range, criteria) that must all hold. */
function ifsMatch(pairs) {
  const ranges = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const crit = scalar(pairs[i + 1]);
    if (crit instanceof FError) return crit;
    ranges.push([rowsOf(pairs[i]), criteria(crit)]);
  }
  if (!ranges.length || pairs.length % 2) return ERR.VALUE;
  const [first] = ranges[0];
  if (ranges.some(([m]) => m.length !== first.length || width(m) !== width(first))) return ERR.VALUE;
  return (r, c) => ranges.every(([m, pred]) => pred(m[r][c]));
}

function ifsAgg(args, kind) {
  const hasTarget = kind !== 'count';
  const target = hasTarget ? rowsOf(args[0]) : null;
  const ok = ifsMatch(hasTarget ? args.slice(1) : args);
  if (ok instanceof FError) return ok;
  const shape = rowsOf(hasTarget ? args[1] : args[0]);
  if (target && (target.length !== shape.length || width(target) !== width(shape))) return ERR.VALUE;
  let count = 0;
  const picked = [];
  shape.forEach((row, r) =>
    row.forEach((_, c) => {
      if (!ok(r, c)) return;
      if (!target) return void count++;
      const v = target[r][c];
      if (typeof v === 'number') picked.push(v);
    }),
  );
  if (kind === 'count') return count;
  if (kind === 'sum') return picked.reduce((a, b) => a + b, 0);
  if (kind === 'avg') return picked.length ? picked.reduce((a, b) => a + b, 0) / picked.length : ERR.DIV0;
  if (kind === 'max') return picked.length ? Math.max(...picked) : 0;
  return picked.length ? Math.min(...picked) : 0;
}

const datePart = (f) => (args) => {
  const n = num(args[0] ?? null);
  if (n instanceof FError) return n;
  if (n < 0) return ERR.NUM;
  return f(serialToDate(Math.floor(n)), n);
};
const timePart = (f) => (args) => {
  const n = num(args[0] ?? null);
  if (n instanceof FError) return n;
  if (n < 0) return ERR.NUM;
  const secs = Math.round((n - Math.floor(n)) * 86400) % 86400;
  return f(secs);
};

function weekday(serial, type = 1) {
  const d = serialToDate(Math.floor(serial)).getUTCDay(); // 0 = Sunday
  if (type === 1 || type === 17) return d + 1;
  if (type === 2 || type === 11) return ((d + 6) % 7) + 1;
  if (type === 3) return (d + 6) % 7;
  if (type >= 12 && type <= 16) return ((d - (type - 10) + 7) % 7) + 1;
  return null;
}

function isoWeek(serial) {
  const d = serialToDate(Math.floor(serial));
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  const thursday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day + 3);
  const jan1 = Date.UTC(new Date(thursday).getUTCFullYear(), 0, 1);
  return Math.floor((thursday - jan1) / 86400000 / 7) + 1; // week 1 has the year's first Thursday
}

function addMonths(serial, months) {
  const d = serialToDate(Math.floor(serial));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return dateSerial(y, m + 1, Math.min(d.getUTCDate(), last));
}

/** German TEXT() format codes (TT.MM.JJJJ, #.##0,00) → the codes numfmt.js understands. */
function textFormat(fmt) {
  if (EN) return fmt;
  let out = '';
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch === '"') {
      const j = fmt.indexOf('"', i + 1);
      const end = j < 0 ? fmt.length : j;
      out += fmt.slice(i, end + 1);
      i = end;
    } else if (ch === '\\') {
      out += fmt.slice(i, i + 2);
      i++;
    } else out += ch === 'J' ? 'y' : ch === 'j' ? 'y' : ch === 'T' ? 'd' : ch === 't' ? 'd' : ch;
  }
  const isDate = /[dmyhs]/i.test(out.replace(/"[^"]*"/g, ''));
  if (!isDate) {
    if (out.includes(',')) out = out.replace(/[.,]/g, (c) => (c === ',' ? '.' : ','));
    else if (/#\.##0/.test(out)) out = out.replace(/\./g, ',');
  }
  return out;
}

function findText(args, caseSensitive) {
  const what = strArg(args[0] ?? null);
  const s = strArg(args[1] ?? null);
  const start = optNum(args[2], 1);
  if (what instanceof FError) return what;
  if (s instanceof FError) return s;
  if (start instanceof FError) return start;
  if (start < 1 || start > s.length + 1) return ERR.VALUE;
  let i;
  if (caseSensitive) i = s.indexOf(what, start - 1);
  else {
    const re = new RegExp(what.replace(/~([*?])|([*?])|[.+^${}()|[\]\\]/g, (m, esc, wild) => (esc ? '\\' + esc : wild ? (wild === '*' ? '[\\s\\S]*' : '[\\s\\S]') : '\\' + m)), 'i');
    const m = re.exec(s.slice(start - 1));
    i = m ? m.index + start - 1 : -1;
  }
  return i < 0 ? ERR.VALUE : i + 1;
}

/** Rows of an array as keys, for UNIQUE. */
const rowKey = (row) => row.map((v) => (typeof v === 'string' ? 's' + v.toLowerCase() : typeof v + String(v))).join('\u0000');
const transpose = (m) => (m[0] ?? []).map((_, c) => m.map((row) => row[c]));

function sortRows(rows, keys) {
  // keys: [{ get(rowIndex) → value, dir }]
  const idx = rows.map((_, i) => i);
  idx.sort((a, b) => {
    for (const k of keys) {
      const x = k.get(a);
      const y = k.get(b);
      const blankX = x === null || x === '';
      const blankY = y === null || y === '';
      if (blankX !== blankY) return blankX ? 1 : -1; // blanks last either way, like Excel
      const d = compare(x, y);
      if (d) return d * k.dir;
    }
    return a - b;
  });
  return idx.map((i) => rows[i]);
}

function stats(args) {
  const ns = numbers(args);
  if (ns instanceof FError) return ns;
  const mean = ns.reduce((a, b) => a + b, 0) / ns.length;
  return { ns, ss: ns.reduce((a, b) => a + (b - mean) ** 2, 0) };
}

Object.assign(FUNCS, {
  SUMIFS: (args) => ifsAgg(args, 'sum'),
  COUNTIFS: (args) => ifsAgg(args, 'count'),
  AVERAGEIFS: (args) => ifsAgg(args, 'avg'),
  MAXIFS: (args) => ifsAgg(args, 'max'),
  MINIFS: (args) => ifsAgg(args, 'min'),

  DATE: (args) => {
    const n = nums(args, 3);
    if (n instanceof FError) return n;
    let [y, m, d] = n.map(Math.trunc);
    if (y < 1900) y += 1900;
    const s = dateSerial(y, m, d);
    return s < 0 ? ERR.NUM : s;
  },
  TIME: (args) => {
    const n = nums(args, 3);
    if (n instanceof FError) return n;
    const secs = Math.trunc(n[0]) * 3600 + Math.trunc(n[1]) * 60 + Math.trunc(n[2]);
    return secs < 0 ? ERR.NUM : (secs % 86400) / 86400;
  },
  YEAR: datePart((d) => d.getUTCFullYear()),
  MONTH: datePart((d) => d.getUTCMonth() + 1),
  DAY: datePart((d) => d.getUTCDate()),
  HOUR: timePart((s) => Math.floor(s / 3600)),
  MINUTE: timePart((s) => Math.floor(s / 60) % 60),
  SECOND: timePart((s) => s % 60),
  WEEKDAY: (args) => {
    const n = num(args[0] ?? null);
    const t = optNum(args[1], 1);
    if (n instanceof FError) return n;
    if (t instanceof FError) return t;
    return weekday(n, t) ?? ERR.NUM;
  },
  WEEKNUM: (args) => {
    const n = num(args[0] ?? null);
    const t = optNum(args[1], 1);
    if (n instanceof FError) return n;
    if (t instanceof FError) return t;
    if (t === 21) return isoWeek(n);
    const d = serialToDate(Math.floor(n));
    const jan1 = dateSerial(d.getUTCFullYear(), 1, 1);
    const startDay = t === 1 || t === 17 ? 0 : t === 2 || t === 11 ? 1 : t >= 12 && t <= 16 ? t - 10 : null;
    if (startDay === null) return ERR.NUM;
    const offset = (serialToDate(jan1).getUTCDay() - startDay + 7) % 7;
    return Math.floor((Math.floor(n) - jan1 + offset) / 7) + 1;
  },
  ISOWEEKNUM: (args) => {
    const n = num(args[0] ?? null);
    return n instanceof FError ? n : isoWeek(n);
  },
  EDATE: (args) => {
    const n = nums(args, 2);
    return n instanceof FError ? n : addMonths(n[0], Math.trunc(n[1]));
  },
  EOMONTH: (args) => {
    const n = nums(args, 2);
    if (n instanceof FError) return n;
    const d = serialToDate(Math.floor(n[0]));
    return dateSerial(d.getUTCFullYear(), d.getUTCMonth() + 2 + Math.trunc(n[1]), 0);
  },
  DAYS: (args) => {
    const n = nums(args, 2);
    return n instanceof FError ? n : Math.floor(n[0]) - Math.floor(n[1]);
  },
  DATEDIF: (args) => {
    const n = nums(args, 2);
    if (n instanceof FError) return n;
    const unit = strArg(args[2] ?? null);
    if (unit instanceof FError) return unit;
    const [a, b] = n.map((x) => Math.floor(x));
    if (a > b) return ERR.NUM;
    const s = serialToDate(a);
    const e = serialToDate(b);
    let months = (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + e.getUTCMonth() - s.getUTCMonth();
    if (e.getUTCDate() < s.getUTCDate()) months--;
    switch (unit.toUpperCase()) {
      case 'Y': return Math.floor(months / 12);
      case 'M': return months;
      case 'D': return b - a;
      case 'YM': return months % 12;
      case 'MD': {
        const prev = e.getUTCDate() >= s.getUTCDate() ? 0 : new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), 0)).getUTCDate();
        return e.getUTCDate() - s.getUTCDate() + prev;
      }
      case 'YD': {
        let start = dateSerial(e.getUTCFullYear(), s.getUTCMonth() + 1, s.getUTCDate());
        if (start > b) start = dateSerial(e.getUTCFullYear() - 1, s.getUTCMonth() + 1, s.getUTCDate());
        return b - start;
      }
      default: return ERR.NUM;
    }
  },
  NETWORKDAYS: (args) => {
    const n = nums(args, 2);
    if (n instanceof FError) return n;
    const holidays = new Set(args[2] === undefined ? [] : flat(args[2]).filter((v) => typeof v === 'number').map(Math.floor));
    let [a, b] = n.map(Math.floor);
    const sign = a > b ? -1 : 1;
    if (a > b) [a, b] = [b, a];
    let count = 0;
    for (let d = a; d <= b && count < 100000; d++) {
      const w = serialToDate(d).getUTCDay();
      if (w !== 0 && w !== 6 && !holidays.has(d)) count++;
    }
    return count * sign;
  },

  TEXT: (args) => {
    if (args.length !== 2) return ERR.VALUE;
    const v = scalar(args[0]);
    const fmt = strArg(args[1]);
    if (v instanceof FError) return v;
    if (fmt instanceof FError) return fmt;
    const n = typeof v === 'string' ? num(v) : toNum(v);
    if (n instanceof FError) return toStr(v);
    return formatNumber(textFormat(fmt), n) ?? toStr(n);
  },
  VALUE: (args) => {
    const n = num(args[0] ?? null);
    return n;
  },
  TEXTJOIN: (args) => {
    if (args.length < 3) return ERR.VALUE;
    const sep = strArg(args[0]);
    const skip = toBool(scalar(args[1]));
    if (sep instanceof FError) return sep;
    if (skip instanceof FError) return skip;
    const parts = [];
    for (const a of args.slice(2))
      for (const v of flat(a)) {
        if (v instanceof FError) return v;
        const s = toStr(v);
        if (s !== '' || !skip) parts.push(s);
      }
    return parts.join(sep);
  },
  PROPER: (args) => {
    const s = strArg(args[0] ?? null);
    return s instanceof FError ? s : s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  },
  FIND: (args) => findText(args, true),
  SEARCH: (args) => findText(args, false),
  REPLACE: (args) => {
    if (args.length !== 4) return ERR.VALUE;
    const s = strArg(args[0]);
    const n = nums(args.slice(1, 3), 2);
    const t = strArg(args[3]);
    if (s instanceof FError) return s;
    if (n instanceof FError) return n;
    if (t instanceof FError) return t;
    if (n[0] < 1 || n[1] < 0) return ERR.VALUE;
    return s.slice(0, n[0] - 1) + t + s.slice(n[0] - 1 + n[1]);
  },
  REPT: (args) => {
    const s = strArg(args[0] ?? null);
    const n = num(args[1] ?? null);
    if (s instanceof FError) return s;
    if (n instanceof FError) return n;
    return n < 0 || s.length * n > 32767 ? ERR.VALUE : s.repeat(Math.floor(n));
  },
  EXACT: (args) => {
    const a = strArg(args[0] ?? null);
    const b = strArg(args[1] ?? null);
    if (a instanceof FError) return a;
    if (b instanceof FError) return b;
    return a === b;
  },

  ISEVEN: (args) => {
    const n = num(args[0] ?? null);
    return n instanceof FError ? n : Math.trunc(n) % 2 === 0;
  },
  ISODD: (args) => {
    const n = num(args[0] ?? null);
    return n instanceof FError ? n : Math.abs(Math.trunc(n) % 2) === 1;
  },
  SIGN: numFn(Math.sign, 1),
  CEILING: numFn((n, s = 1) => (s === 0 ? 0 : Math.ceil(n / s - 1e-12) * s), 1, 2),
  FLOOR: numFn((n, s = 1) => (s === 0 ? ERR.DIV0 : Math.floor(n / s + 1e-12) * s), 1, 2),
  LARGE: (args) => {
    const ns = numbers([args[0] ?? null]);
    const k = num(args[1] ?? null);
    if (ns instanceof FError) return ns;
    if (k instanceof FError) return k;
    const s = [...ns].sort((a, b) => b - a);
    return k < 1 || k > s.length ? ERR.NUM : s[Math.ceil(k) - 1];
  },
  SMALL: (args) => {
    const ns = numbers([args[0] ?? null]);
    const k = num(args[1] ?? null);
    if (ns instanceof FError) return ns;
    if (k instanceof FError) return k;
    const s = [...ns].sort((a, b) => a - b);
    return k < 1 || k > s.length ? ERR.NUM : s[Math.ceil(k) - 1];
  },
  RANK: (args) => {
    const n = num(args[0] ?? null);
    const ns = numbers([args[1] ?? null]);
    const asc = optNum(args[2], 0);
    if (n instanceof FError) return n;
    if (ns instanceof FError) return ns;
    if (asc instanceof FError) return asc;
    if (!ns.includes(n)) return ERR.NA;
    return 1 + ns.filter((x) => (asc ? x < n : x > n)).length;
  },
  STDEV: (args) => {
    const s = stats(args);
    if (s instanceof FError) return s;
    return s.ns.length < 2 ? ERR.DIV0 : Math.sqrt(s.ss / (s.ns.length - 1));
  },
  VAR: (args) => {
    const s = stats(args);
    if (s instanceof FError) return s;
    return s.ns.length < 2 ? ERR.DIV0 : s.ss / (s.ns.length - 1);
  },
  ROWS: (args) => rowsOf(args[0] ?? null).length,
  COLUMNS: (args) => width(rowsOf(args[0] ?? null)),

  XLOOKUP: (args) => {
    if (args.length < 3) return ERR.VALUE;
    const look = scalar(args[0]);
    if (look instanceof FError) return look;
    const keys = rowsOf(args[1]);
    const ret = rowsOf(args[2]);
    const mode = optNum(args[4], 0);
    const search = optNum(args[5], 1);
    if (mode instanceof FError) return mode;
    if (search instanceof FError) return search;
    if (!isVector(keys)) return ERR.VALUE;
    const byRow = width(keys) === 1; // a column of keys: return the matching row
    const list = byRow ? keys.map((r) => r[0]) : keys[0];
    if (byRow ? ret.length !== list.length : width(ret) !== list.length) return ERR.VALUE;
    const pred = mode === 2 && typeof look === 'string' ? criteria('=' + look) : null;
    let hit = -1;
    let best = null;
    const order = list.map((_, i) => i);
    if (search < 0) order.reverse();
    for (const i of order) {
      const v = list[i];
      if (v === null || v instanceof FError) continue;
      if (pred ? pred(v) : compare(v, look) === 0 && (typeof v === typeof look || (v === '' && look === null))) {
        hit = i;
        break;
      }
      if ((mode === -1 || mode === 1) && typeof v === typeof look) {
        const d = compare(v, look);
        if ((mode === -1 && d < 0 && (best === null || compare(v, list[best]) > 0)) || (mode === 1 && d > 0 && (best === null || compare(v, list[best]) < 0))) best = i;
      }
    }
    if (hit < 0) hit = best ?? -1;
    if (hit < 0) return args[3] !== undefined && args[3] !== null ? args[3] : ERR.NA;
    const out = byRow ? [ret[hit]] : ret.map((row) => [row[hit]]);
    return out.length === 1 && out[0].length === 1 ? out[0][0] : arr(out);
  },

  UNIQUE: (args) => {
    let m = rowsOf(args[0] ?? null);
    const byCol = toBool(scalar(args[1] ?? false));
    const once = toBool(scalar(args[2] ?? false));
    if (byCol instanceof FError) return byCol;
    if (once instanceof FError) return once;
    if (byCol) m = transpose(m);
    const counts = new Map();
    for (const row of m) counts.set(rowKey(row), (counts.get(rowKey(row)) ?? 0) + 1);
    const seen = new Set();
    const out = [];
    for (const row of m) {
      const k = rowKey(row);
      if (seen.has(k) || (once && counts.get(k) > 1)) continue;
      seen.add(k);
      out.push(row);
    }
    if (!out.length) return ERR.CALC ?? ERR.VALUE;
    return arr(byCol ? transpose(out) : out);
  },
  SORT: (args) => {
    let m = rowsOf(args[0] ?? null);
    const idx = optNum(args[1], 1);
    const dir = optNum(args[2], 1);
    const byCol = toBool(scalar(args[3] ?? false));
    if (idx instanceof FError) return idx;
    if (dir instanceof FError) return dir;
    if (byCol instanceof FError) return byCol;
    if (byCol) m = transpose(m);
    if (idx < 1 || idx > width(m)) return ERR.VALUE;
    const sorted = sortRows(m, [{ get: (i) => m[i][idx - 1], dir: dir < 0 ? -1 : 1 }]);
    return arr(byCol ? transpose(sorted) : sorted);
  },
  SORTBY: (args) => {
    const m = rowsOf(args[0] ?? null);
    const keys = [];
    for (let i = 1; i < args.length; i += 2) {
      const by = rowsOf(args[i]);
      const dir = optNum(args[i + 1], 1);
      if (dir instanceof FError) return dir;
      if (by.length !== m.length || width(by) !== 1) return ERR.VALUE;
      keys.push({ get: (r) => by[r][0], dir: dir < 0 ? -1 : 1 });
    }
    if (!keys.length) return ERR.VALUE;
    return arr(sortRows(m, keys));
  },
  FILTER: (args) => {
    const m = rowsOf(args[0] ?? null);
    const inc = rowsOf(args[1] ?? null);
    const pick = (v) => v !== null && v !== '' && !(v instanceof FError) && toBool(v) === true;
    let out;
    if (width(inc) === 1 && inc.length === m.length) out = m.filter((_, r) => pick(inc[r][0]));
    else if (inc.length === 1 && width(inc) === width(m)) out = m.map((row) => row.filter((_, c) => pick(inc[0][c]))).filter((row) => row.length);
    else return ERR.VALUE;
    if (!out.length || !out[0].length) return args[2] !== undefined ? args[2] : ERR.CALC ?? ERR.VALUE;
    return arr(out);
  },
  SEQUENCE: (args) => {
    const rows = optNum(args[0], 1);
    const cols = optNum(args[1], 1);
    const start = optNum(args[2], 1);
    const step = optNum(args[3], 1);
    for (const v of [rows, cols, start, step]) if (v instanceof FError) return v;
    if (rows < 1 || cols < 1 || rows * cols > 100000) return ERR.VALUE;
    return arr(Array.from({ length: Math.floor(rows) }, (_, r) => Array.from({ length: Math.floor(cols) }, (_, c) => start + (r * Math.floor(cols) + c) * step)));
  },
  TRANSPOSE: (args) => arr(transpose(rowsOf(args[0] ?? null))),
});

export const LAZY_FUNCS = {
  IFS: (args, ev) => {
    if (args.length < 2 || args.length % 2) return ERR.VALUE;
    for (let i = 0; i < args.length; i += 2) {
      const c = toBool(scalar(ev(args[i])));
      if (c instanceof FError) return c;
      if (c) return ev(args[i + 1]) ?? 0;
    }
    return ERR.NA;
  },
  SWITCH: (args, ev) => {
    if (args.length < 3) return ERR.VALUE;
    const v = scalar(ev(args[0]));
    if (v instanceof FError) return v;
    let i = 1;
    for (; i + 1 < args.length; i += 2) {
      const c = scalar(ev(args[i]));
      if (!(c instanceof FError) && compare(v, c) === 0 && typeof v === typeof c) return ev(args[i + 1]) ?? 0;
    }
    return i < args.length ? ev(args[i]) ?? 0 : ERR.NA;
  },
  CHOOSE: (args, ev) => {
    const n = toNum(scalar(ev(args[0])));
    if (n instanceof FError) return n;
    const i = Math.trunc(n);
    if (i < 1 || i >= args.length) return ERR.VALUE;
    return ev(args[i]) ?? 0;
  },
  ROW: (args, ev, ctx) => {
    const n = args[0];
    if (!n) return ctx.here ? ctx.here.r + 1 : ERR.VALUE;
    if (n.t === 'ref') return n.r + 1;
    if (n.t === 'range') return n.r1 === n.r2 ? n.r1 + 1 : arr(Array.from({ length: Math.min(n.r2, n.r1 + 9999) - n.r1 + 1 }, (_, i) => [n.r1 + i + 1]));
    return ERR.VALUE;
  },
  COLUMN: (args, ev, ctx) => {
    const n = args[0];
    if (!n) return ctx.here ? ctx.here.c + 1 : ERR.VALUE;
    if (n.t === 'ref') return n.c + 1;
    if (n.t === 'range') return n.c1 === n.c2 ? n.c1 + 1 : arr([Array.from({ length: n.c2 - n.c1 + 1 }, (_, i) => n.c1 + i + 1)]);
    return ERR.VALUE;
  },
  IF: (args, ev) => {
    if (args.length < 1 || args.length > 3) return ERR.VALUE;
    const c = toBool(scalar(ev(args[0])));
    if (c instanceof FError) return c;
    if (c) return args.length > 1 ? ev(args[1]) ?? 0 : true;
    return args.length > 2 ? ev(args[2]) ?? 0 : false;
  },
  IFERROR: (args, ev) => {
    if (args.length !== 2) return ERR.VALUE;
    const v = ev(args[0]);
    return scalar(v) instanceof FError ? ev(args[1]) : v;
  },
  IFNA: (args, ev) => {
    if (args.length !== 2) return ERR.VALUE;
    const v = ev(args[0]);
    const s = scalar(v);
    return s instanceof FError && s.code === '#N/A' ? ev(args[1]) : v;
  },
};

export const FUNCTION_NAMES = [...Object.keys(FUNCS), ...Object.keys(LAZY_FUNCS)].sort();
