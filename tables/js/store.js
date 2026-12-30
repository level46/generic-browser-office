/** The tables kept in this browser (shared/db.js), and how a workbook is written down there. */
import { txt } from '../../shared/lang.js';
import { StoreError, storeFor } from '../../shared/db.js';
import { Workbook, Sheet } from './engine/workbook.js';
import { FError } from './engine/formula.js';
import { parseKey } from './engine/refs.js';

/** A workbook as it is stored: { sheets: [{ name, cells: [["r,c", { r, f?, c?, s?, x? }]], widths: [[col, px]] }] }. */

export function toData(wb) {
  return {
    sheets: wb.sheets.map((s) => ({
      name: s.name,
      cells: [...s.cells].map(([k, c]) => {
        const out = { r: c.raw };
        if (c.fmt) out.f = c.fmt;
        if (c.cached !== undefined && c.cached !== null && !(c.cached instanceof FError)) out.c = c.cached;
        if (c.style) out.s = c.style;
        if (c.xs) out.x = c.xs;
        if (c.note) out.n = c.note;
        return [k, out];
      }),
      widths: [...s.colWidths],
      ...sheetProps(s),
    })),
  };
}

/** The sheet's settings, leaving out what is empty. */
function sheetProps(s) {
  const out = {};
  if (s.freeze && (s.freeze.r || s.freeze.c)) out.freeze = s.freeze;
  if (s.hiddenRows.size) out.hiddenRows = [...s.hiddenRows];
  if (s.hiddenCols.size) out.hiddenCols = [...s.hiddenCols];
  for (const k of ['merges', 'groups', 'cf', 'dv', 'charts']) if (s[k].length) out[k] = s[k];
  if (s.filter) out.filter = s.filter;
  return out;
}

const ints = (v) => (Array.isArray(v) ? v.filter((n) => Number.isInteger(n) && n >= 0 && n < 1e6) : []);
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

const HEX = /^#[0-9a-f]{6}$/i;
const ALIGN = new Set(['left', 'center', 'right']);
const num = (v, lo, hi) => (typeof v === 'number' && v >= lo && v <= hi ? v : undefined);

/** A stored cell style with only what the app itself can set: the styles end up in the page. */
export function readStyle(st) {
  if (!st || typeof st !== 'object') return undefined;
  const out = { ...st };
  if (!ALIGN.has(out.align)) delete out.align;
  for (const k of ['color', 'fill']) if (out[k] !== undefined && !HEX.test(out[k])) delete out[k];
  return Object.keys(out).length ? out : undefined;
}

export function fromData(data) {
  const wb = new Workbook([]);
  for (const s of data.sheets) {
    const sheet = new Sheet(s.name);
    for (const [k, c] of s.cells) {
      const cell = { raw: typeof c.r === 'string' ? c.r : String(c.r ?? ''), fmt: c.f, cached: c.c, style: readStyle(c.s), xs: c.x };
      if (typeof c.n === 'string' && c.n) cell.note = c.n;
      sheet.cells.set(k, cell);
      const [r, col] = parseKey(k);
      sheet.maxRow = Math.max(sheet.maxRow, r);
      sheet.maxCol = Math.max(sheet.maxCol, col);
    }
    for (const [c, w] of s.widths) if (ints([c]).length && num(w, 0, 5000) !== undefined) sheet.colWidths.set(c, w);
    if (s.freeze && typeof s.freeze === 'object') sheet.freeze = { r: ints([s.freeze.r])[0] ?? 0, c: ints([s.freeze.c])[0] ?? 0 };
    sheet.hiddenRows = new Set(ints(s.hiddenRows));
    sheet.hiddenCols = new Set(ints(s.hiddenCols));
    sheet.merges = list(s.merges).filter((m) => ints([m.r1, m.c1, m.r2, m.c2]).length === 4);
    sheet.groups = list(s.groups).filter((g) => (g.axis === 'row' || g.axis === 'col') && ints([g.start, g.end]).length === 2);
    for (const k of ['cf', 'dv', 'charts']) sheet[k] = list(s[k]).filter((x) => typeof x.ref === 'string');
    sheet.charts = sheet.charts.filter((ch) => ['x', 'y', 'w', 'h'].every((k) => num(ch[k], 0, 1e6) !== undefined));
    if (s.filter && typeof s.filter.ref === 'string') sheet.filter = { ref: s.filter.ref, hide: s.filter.hide && typeof s.filter.hide === 'object' ? s.filter.hide : {} };
    wb.sheets.push(sheet);
  }
  if (!wb.sheets.length) wb.sheets.push(new Sheet(txt('Tabelle1')));
  return wb;
}

const store = storeFor('workbooks');
export { StoreError as ApiError };

export const listWorkbooks = store.list;
export const getWorkbook = store.get;
export const createWorkbook = (name, wb) => store.create(name, toData(wb));
/** A new table with the stored contents of another one (data as returned by getWorkbook). */
export const copyWorkbook = store.create;
export const deleteWorkbook = store.remove;
export const saveWorkbook = store.save;
/** Earlier versions of a table (newest first) and one of them with its contents. */
export const listVersions = store.versions;
export const getVersion = store.version;
