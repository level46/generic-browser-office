/** Dates as Excel keeps them: serial numbers counting days from 30.12.1899, the time of day as the fraction. */

import { EN } from '../../../shared/lang.js';

/** How a typed date is shown. */
export const DATE_FORMAT = EN ? 'dd/mm/yyyy' : 'dd\\.mm\\.yyyy';
// Day, month, year; the English version takes the points as well.
const TYPED = EN
  ? /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{4}|\d{2}))?\.?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  : /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

const EPOCH = Date.UTC(1899, 11, 30);
const DAY = 86400000;

/** Serial number → UTC Date (use the getUTC… methods). */
export const serialToDate = (n) => new Date(EPOCH + Math.round(n * DAY));
/** Year, month (1–12), day → serial number; months and days past the end roll over like Excel's DATE. */
export const dateSerial = (y, m, d) => Math.round((Date.UTC(y, m - 1, d) - EPOCH) / DAY);
export const fromDate = (date) => (date.getTime() - EPOCH) / DAY;

/** Two-digit years like Excel: 00–29 → 2000s, 30–99 → 1900s. */
const fullYear = (y, digits) => (digits <= 2 ? (y < 30 ? 2000 + y : 1900 + y) : y);

/**
 * A date or time typed the German way: "31.12.2026", "31.12.26", "31.12." (this year), "2026-12-31",
 * "13:45", "13:45:30", "31.12.2026 13:45"; in English "31/12/2026", "31/12/26", "31/12". Returns { serial, fmt } or null.
 */
export function parseDateInput(text, today = new Date()) {
  const t = text.trim();
  let m = TYPED.exec(t);
  let y, mo, d, time;
  if (m && !(EN && !m[3] && !t.includes('/'))) {
    d = Number(m[1]);
    mo = Number(m[2]);
    y = m[3] ? fullYear(Number(m[3]), m[3].length) : today.getFullYear();
    time = m[4] !== undefined ? [m[4], m[5], m[6]] : null;
  } else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t))) {
    y = Number(m[1]);
    mo = Number(m[2]);
    d = Number(m[3]);
    time = m[4] !== undefined ? [m[4], m[5], m[6]] : null;
  } else if ((m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t))) {
    const frac = timeFraction(m[1], m[2], m[3]);
    return frac === null ? null : { serial: frac, fmt: m[3] ? 'hh:mm:ss' : 'hh:mm' };
  } else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1900 || y > 9999) return null;
  const serial = dateSerial(y, mo, d);
  if (serialToDate(serial).getUTCDate() !== d) return null; // 31.02. is not a date
  if (!time) return { serial, fmt: DATE_FORMAT };
  const frac = timeFraction(...time);
  return frac === null ? null : { serial: serial + frac, fmt: `${DATE_FORMAT} hh:mm` };
}

function timeFraction(h, mi, s) {
  const [H, M, S] = [Number(h), Number(mi), Number(s ?? 0)];
  if (H > 23 || M > 59 || S > 59) return null;
  return (H * 3600 + M * 60 + S) / 86400;
}
