/**
 * The fill handle: drag the small square at the corner of the selection to continue it —
 * numbers and dates as a series, weekdays and months by name, "Woche 1" → "Woche 2", formulas
 * with their references moving along. Installed into App.
 */
import { shiftFormula } from '../engine/formula.js';
import { isFormula, parseLiteral } from '../engine/workbook.js';
import { serialToDate, dateSerial } from '../engine/dates.js';
import { isDateFormat } from '../numfmt.js';

const LISTS = [
  ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'],
  ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'],
  ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'],
  ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'],
  ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
  ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ['Q1', 'Q2', 'Q3', 'Q4'],
];

/** Keep the case of the original: "MONTAG" → "DIENSTAG", "montag" → "dienstag". */
const sameCase = (model, word) => (model === model.toUpperCase() && model !== model.toLowerCase() ? word.toUpperCase() : model === model.toLowerCase() ? word.toLowerCase() : word);

export function listOf(text) {
  const t = text.trim().toLowerCase();
  for (const list of LISTS) {
    const i = list.findIndex((w) => w.toLowerCase() === t);
    if (i >= 0) return { list, i };
  }
  return null;
}

/**
 * Values for `n` new cells continuing `src` (the source cells along the fill direction, in order).
 * Each source item: { cell, value }. Returns the new cells' raw content and formats, cycling the formats.
 * step(k) gives where the k-th new cell is, relative to the source cell it copies (for formulas).
 */
export function seriesFor(src, n) {
  const len = src.length;
  const raws = src.map((s) => s.cell?.raw ?? '');
  const isDate = (s) => typeof s.value === 'number' && s.cell?.fmt && isDateFormat(s.cell.fmt);
  const out = [];
  const nums = src.every((s) => typeof s.value === 'number' && s.cell && !isFormula(s.cell.raw));

  if (nums && len >= 1) {
    const vals = src.map((s) => s.value);
    if (len === 1 && !isDate(src[0])) {
      for (let k = 0; k < n; k++) out.push(raws[0]); // one number is copied, like Excel
      return out;
    }
    if (src.every(isDate)) {
      // Monthly (or yearly) steps when the days of the month stay the same.
      const ds = vals.map((v) => serialToDate(Math.floor(v)));
      const months = len >= 2 ? (ds[1].getUTCFullYear() - ds[0].getUTCFullYear()) * 12 + ds[1].getUTCMonth() - ds[0].getUTCMonth() : 0;
      if (len >= 2 && months && ds.every((d) => d.getUTCDate() === ds[0].getUTCDate()) && vals.every((v) => v % 1 === vals[0] % 1)) {
        const last = ds[len - 1];
        for (let k = 1; k <= n; k++) {
          const m = last.getUTCMonth() + months * k;
          const lastDay = new Date(Date.UTC(last.getUTCFullYear(), m + 1, 0)).getUTCDate();
          out.push(String(dateSerial(last.getUTCFullYear(), m + 1, Math.min(ds[0].getUTCDate(), lastDay)) + (vals[0] % 1)));
        }
        return out;
      }
    }
    const step = len === 1 ? 1 : (vals[len - 1] - vals[0]) / (len - 1);
    for (let k = 1; k <= n; k++) out.push(String(Number((vals[len - 1] + step * k).toPrecision(15))));
    return out;
  }

  // Names from a list (weekdays, months), or text ending in a number ("Woche 1", "Raum 3a" doesn't count).
  const texts = src.map((s) => (s.cell && !isFormula(s.cell.raw) && typeof s.value === 'string' ? s.value : null));
  if (texts.every((t) => t !== null)) {
    const named = texts.map(listOf);
    if (named.every((x) => x && x.list === named[0].list)) {
      const list = named[0].list;
      const step = len === 1 ? 1 : (((named[len - 1].i - named[0].i) / (len - 1)) % list.length + list.length) % list.length || 1;
      for (let k = 1; k <= n; k++) out.push(sameCase(texts[len - 1], list[(named[len - 1].i + step * k) % list.length]));
      return out;
    }
    const parts = texts.map((t) => /^(.*?)(\d+)(\D*)$/.exec(t));
    if (parts.every((m) => m && m[1] === parts[0][1] && m[3] === parts[0][3])) {
      const ns = parts.map((m) => Number(m[2]));
      const step = len === 1 ? 1 : (ns[len - 1] - ns[0]) / (len - 1);
      const width = parts[len - 1][2].length;
      for (let k = 1; k <= n; k++) {
        const v = Math.round(ns[len - 1] + step * k);
        const digits = String(Math.abs(v)).padStart(parts[len - 1][2].startsWith('0') ? width : 1, '0');
        out.push(parts[0][1] + (v < 0 ? '-' : '') + digits + parts[0][3]);
      }
      return out.map((t) => (typeof parseLiteral(t) === 'string' ? t : "'" + t));
    }
  }
  return null; // copy the source cells over and over (formulas move along)
}

export const fillHandle = {
  /** Drag the fill handle: preview where it fills, fill on release. */
  startFill(e) {
    e.preventDefault();
    this.commitEdit();
    const src = this.fillSource();
    const startAt = Date.now();
    let target = null;
    const move = (ev) => {
      const p = this.cellFromEvent(ev);
      const down = p.r - src.r2;
      const up = src.r1 - p.r;
      const right = p.c - src.c2;
      const left = src.c1 - p.c;
      const best = Math.max(down, up, right, left);
      if (best <= 0) target = null;
      else if (best === down) target = { ...src, r2: p.r, dir: 'down' };
      else if (best === up) target = { ...src, r1: p.r, dir: 'up' };
      else if (best === right) target = { ...src, c2: p.c, dir: 'right' };
      else target = { ...src, c1: p.c, dir: 'left' };
      this.fillPreview = target;
      if (target) this.scrollIntoView({ r: target.dir === 'up' ? target.r1 : target.r2, c: target.dir === 'left' ? target.c1 : target.c2 });
      this.update();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      this.fillPreview = null;
      if (target) this.fillTo(src, target);
      else if (Date.now() - startAt < 400 && this.lastFillClick && Date.now() - this.lastFillClick < 500) this.fillDownToEnd(src);
      else this.update();
      this.lastFillClick = Date.now();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  },

  /** The cells being filled from: the selection (with merged areas whole). */
  fillSource() {
    const sel = this.selRect();
    const m = this.sheet.mergeAt(this.anchor.r, this.anchor.c);
    if (m && sel.r1 >= m.r1 && sel.r2 <= m.r2 && sel.c1 >= m.c1 && sel.c2 <= m.c2) return { ...m };
    return this.clampSel(sel);
  },

  /** Double click on the handle: fill down as far as the column next to it has data. */
  fillDownToEnd(src) {
    const side = src.c1 > 0 && this.sheet.get(src.r2 + 1, src.c1 - 1)?.raw ? src.c1 - 1 : this.sheet.get(src.r2 + 1, src.c2 + 1)?.raw ? src.c2 + 1 : null;
    if (side === null) return this.update();
    let r = src.r2 + 1;
    while (this.sheet.get(r + 1, side)?.raw && r - src.r2 < 100000) r++;
    this.fillTo(src, { ...src, r2: r, dir: 'down' });
  },

  fillTo(src, target) {
    const vertical = target.dir === 'down' || target.dir === 'up';
    const changes = [];
    const lines = vertical ? [src.c1, src.c2] : [src.r1, src.r2];
    for (let line = lines[0]; line <= lines[1]; line++) {
      // The source cells along this column (or row), in fill order.
      const along = [];
      const [a, b] = vertical ? [src.r1, src.r2] : [src.c1, src.c2];
      for (let i = a; i <= b; i++) {
        const [r, c] = vertical ? [i, line] : [line, i];
        along.push({ r, c, cell: this.sheet.get(r, c), value: this.wb.getValue(this.si, r, c) });
      }
      const backwards = target.dir === 'up' || target.dir === 'left';
      if (backwards) along.reverse();
      const count = vertical ? target.r2 - target.r1 + 1 - (src.r2 - src.r1 + 1) : target.c2 - target.c1 + 1 - (src.c2 - src.c1 + 1);
      const series = along.some((s) => s.cell) ? seriesFor(along, count) : null;
      for (let k = 0; k < count; k++) {
        const from = along[k % along.length];
        const pos = backwards ? (vertical ? src.r1 - 1 - k : src.c1 - 1 - k) : vertical ? src.r2 + 1 + k : src.c2 + 1 + k;
        const [r, c] = vertical ? [pos, line] : [line, pos];
        if (this.sheet.mergeAt(r, c)) continue;
        let cell;
        if (!from.cell) cell = undefined;
        else if (series) cell = { ...from.cell, raw: series[k] };
        else cell = { ...from.cell, raw: isFormula(from.cell.raw) ? shiftFormula(from.cell.raw, r - from.r, c - from.c) : from.cell.raw };
        if (cell) delete cell.cached;
        if (cell) delete cell.note; // notes stay with their cell
        changes.push({ sheet: this.si, r, c, cell });
      }
    }
    this.applyChanges(changes);
    this.anchor = { r: target.r1, c: target.c1 };
    this.focus = { r: target.r2, c: target.c2 };
    this.update();
  },
};
