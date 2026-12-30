/**
 * Pivot table: a list summed up by one column (and optionally across another) on a new sheet.
 * The sums are SUMMEWENNS/ZÄHLENWENNS/… formulas, so they follow later changes in the list;
 * the row and column labels are the values found when it was made. Installed into App.
 */
import { txt, LANG } from '../../../shared/lang.js';
import { FError } from '../engine/formula.js';
import { Sheet, parseLiteral, parseRange, rangeText } from '../engine/workbook.js';
import { colToName, sheetPrefix } from '../engine/refs.js';
import { formatValue } from '../io.js';
import { dialog, el, row, select } from '../ui.js';
import { listOf } from './fill.js';

const FUNCS = [
  ['sum', txt('Summe')],
  ['count', txt('Anzahl')],
  ['avg', txt('Mittelwert')],
  ['max', 'Maximum'],
  ['min', 'Minimum'],
];

export const pivot = {
  openPivotDialog() {
    this.commitEdit();
    const sel = this.clampSel();
    const rc = sel.r1 !== sel.r2 || sel.c1 !== sel.c2 ? sel : this.currentRegion(this.anchor.r, this.anchor.c);
    const ref = el('input', { value: rangeText(rc), spellcheck: 'false' });
    const fields = (r) => {
      const out = [];
      for (let c = r.c1; c <= r.c2; c++) {
        const h = formatValue(this.wb.getValue(this.si, r.r1, c), this.sheet.get(r.r1, c)?.fmt);
        out.push([String(c), h ? `${h} (${colToName(c)})` : txt`Spalte ${colToName(c)}`]);
      }
      return out;
    };
    const rowsSel = select({});
    const colsSel = select({});
    const valSel = select({});
    const fnSel = select({}, FUNCS, 'sum');
    const fill = () => {
      const r = parseRange(ref.value) ?? rc;
      const f = fields(r);
      const keep = [rowsSel.value, colsSel.value, valSel.value];
      rowsSel.replaceChildren(...f.map(([v, l]) => el('option', { value: v }, l)));
      colsSel.replaceChildren(el('option', { value: '' }, txt('– keine –')), ...f.map(([v, l]) => el('option', { value: v }, l)));
      valSel.replaceChildren(...f.map(([v, l]) => el('option', { value: v }, l)));
      // Guess: rows by the first text column, values from the last number column.
      const below = (c) => this.wb.getValue(this.si, r.r1 + 1, Number(c));
      rowsSel.value = keep[0] && f.some(([v]) => v === keep[0]) ? keep[0] : f.find(([c]) => typeof below(c) === 'string')?.[0] ?? f[0]?.[0];
      colsSel.value = keep[1] && f.some(([v]) => v === keep[1]) ? keep[1] : '';
      valSel.value = keep[2] && f.some(([v]) => v === keep[2]) ? keep[2] : [...f].reverse().find(([c]) => typeof below(c) === 'number')?.[0] ?? f[f.length - 1]?.[0];
    };
    ref.onchange = fill;
    fill();
    const err = el('p', { class: 'home-error', role: 'alert' });
    dialog(
      txt('Pivot-Tabelle'),
      [
        row(txt('Liste (mit Überschriften)'), ref),
        row(txt('Zeilen'), rowsSel),
        row(txt('Spalten'), colsSel),
        row(txt('Werte'), valSel),
        row(txt('Berechnung'), fnSel),
        el('p', { class: 'tdlg-hint' }, txt('Kommt auf ein neues Blatt. Die Zahlen rechnen mit, wenn sich die Liste ändert; neue Kategorien kommen mit einer neuen Pivot-Tabelle dazu.')),
        err,
      ],
      [
        { label: txt('Abbrechen') },
        {
          label: txt('Erstellen'),
          primary: true,
          onclick: () => {
            const r = parseRange(ref.value);
            if (!r || r.r2 <= r.r1) return (err.textContent = txt('Bitte eine Liste mit Überschrift und mindestens einer Zeile angeben.')), false;
            if (colsSel.value === rowsSel.value) return (err.textContent = txt('Zeilen und Spalten brauchen verschiedene Felder.')), false;
            this.makePivot(r, Number(rowsSel.value), colsSel.value === '' ? null : Number(colsSel.value), Number(valSel.value), fnSel.value);
          },
        },
      ],
      { onclose: () => this.viewport.focus({ preventScroll: true }) },
    );
  },

  makePivot(rc, rowCol, colCol, valCol, fn) {
    const si = this.si;
    const src = this.sheet;
    const first = rc.r1 + 1;
    const last = rc.r2;
    const distinct = (c) => {
      const seen = new Map();
      for (let r = first; r <= last; r++) {
        const v = this.wb.getValue(si, r, c);
        if (v === null || v === '' || v instanceof FError) continue;
        const k = typeof v === 'string' ? 's' + v.toLowerCase() : typeof v + v;
        if (!seen.has(k)) seen.set(k, { v, fmt: src.get(r, c)?.fmt });
      }
      const list = [...seen.values()];
      // Weekdays and months in their order, the rest A to Z.
      const named = list.map((x) => (typeof x.v === 'string' ? listOf(x.v) : null));
      if (named.every((n) => n && n.list === named[0].list)) return list.map((x, i) => [x, named[i].i]).sort((a, b) => a[1] - b[1]).map(([x]) => x);
      return list.sort((a, b) =>
        typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v), LANG, { numeric: true }),
      );
    };
    const rowsList = distinct(rowCol);
    const colsList = colCol === null ? [] : distinct(colCol);
    if (rowsList.length > 2000 || colsList.length > 200) return this.toast(txt('Zu viele verschiedene Werte für eine Pivot-Tabelle.'));
    const prefix = sheetPrefix(src.name);
    const range = (c) => `${prefix}$${colToName(c)}$${first + 1}:$${colToName(c)}$${last + 1}`;
    const header = (c) => formatValue(this.wb.getValue(si, rc.r1, c), src.get(rc.r1, c)?.fmt) || txt`Spalte ${colToName(c)}`;
    const vals = range(valCol);
    const valFmt = src.get(first, valCol)?.fmt;
    const formula = (conds) => {
      const parts = conds.flatMap(([c, ref]) => [range(c), ref]);
      if (fn === 'count') return `=COUNTIFS(${parts.length ? parts.join(',') : `${vals},"<>"`})`;
      const f = { sum: 'SUMIFS', avg: 'AVERAGEIFS', max: 'MAXIFS', min: 'MINIFS' }[fn];
      const body = `${f}(${[vals, ...(parts.length ? parts : [vals, '"<>"'])].join(',')})`;
      return fn === 'avg' ? `=IFERROR(${body},"")` : '=' + body;
    };
    let n = 1;
    let name;
    do name = `Pivot${n > 1 ? ' ' + n : ''}`, n++;
    while (this.wb.sheetIndex(name, 0) >= 0);
    const sheet = new Sheet(name);
    const bold = { b: true };
    const head = { b: true, fill: '#dae3f3', border: { b: '#000000' } };
    const put = (r, c, raw, extra = {}) => {
      const cell = { raw: String(raw), ...extra };
      sheet.cells.set(r + ',' + c, cell);
      sheet.maxRow = Math.max(sheet.maxRow, r);
      sheet.maxCol = Math.max(sheet.maxCol, c);
    };
    const fnName = FUNCS.find(([k]) => k === fn)[1];
    put(0, 0, txt`${fnName} von ${header(valCol)}`, { style: { b: true, sz: 13 } });
    put(1, 0, txt`Quelle: ${src.name}!${rangeText(rc)}`, { style: { color: '#808080', i: true } });
    const top = 3;
    put(top, 0, `${header(rowCol)}${colCol !== null ? ' / ' + header(colCol) : ''}`, { style: head });
    // Text stays text, even if it looks like a number or formula.
    const textOf = (x) =>
      typeof x.v === 'string' ? (x.v.startsWith('=') || typeof parseLiteral(x.v) !== 'string' ? "'" + x.v : x.v) : x.v === true ? 'TRUE' : x.v === false ? 'FALSE' : String(x.v);
    const cols = colCol === null ? [null] : colsList;
    cols.forEach((x, j) => put(top, 1 + j, x === null ? fnName : textOf(x), { style: { ...head, align: 'right' }, ...(x?.fmt ? { fmt: x.fmt } : {}) }));
    const totalCol = 1 + cols.length;
    if (colCol !== null) put(top, totalCol, txt('Gesamt'), { style: { ...head, align: 'right' } });
    rowsList.forEach((x, i) => {
      const r = top + 1 + i;
      put(r, 0, textOf(x), x.fmt ? { fmt: x.fmt, style: { align: 'left' } } : {});
      const rowRef = '$A' + (r + 1);
      cols.forEach((y, j) => {
        const conds = [[rowCol, rowRef]];
        if (y !== null) conds.push([colCol, `${colToName(1 + j)}$${top + 1}`]);
        put(r, 1 + j, formula(conds), valFmt ? { fmt: valFmt } : {});
      });
      if (colCol !== null) put(r, totalCol, formula([[rowCol, rowRef]]), { style: bold, ...(valFmt ? { fmt: valFmt } : {}) });
    });
    const totalRow = top + 1 + rowsList.length;
    put(totalRow, 0, txt('Gesamt'), { style: { b: true, border: { t: '#000000' } } });
    cols.forEach((y, j) => {
      const conds = y === null ? [] : [[colCol, `${colToName(1 + j)}$${top + 1}`]];
      put(totalRow, 1 + j, formula(conds), { style: { b: true, border: { t: '#000000' } }, ...(valFmt ? { fmt: valFmt } : {}) });
    });
    if (colCol !== null) put(totalRow, totalCol, formula([]), { style: { b: true, border: { t: '#000000' } }, ...(valFmt ? { fmt: valFmt } : {}) });
    // The criteria compare with the label cells: "="&A5 matches the label itself (not as a pattern like >5).
    for (const [k, cell] of sheet.cells) {
      if (!cell.raw.startsWith('=')) continue;
      sheet.cells.set(k, { ...cell, raw: cell.raw.replace(/,(\$A\d+|[A-Z]+\$\d+)(?=[,)])/g, (m, ref) => `,"="&${ref}`) });
    }
    sheet.colWidths.set(0, 180);
    for (let j = 1; j <= totalCol; j++) sheet.colWidths.set(j, 110);
    sheet.freeze = { r: top + 1, c: 1 };
    this.wb.sheets.push(sheet);
    this.wb.invalidate();
    this.undoStack = [];
    this.redoStack = [];
    this.markDirty();
    this.loadSheet(this.wb.sheets.length - 1);
    this.toast(txt`Pivot-Tabelle auf dem neuen Blatt „${name}“.`);
  },
};
