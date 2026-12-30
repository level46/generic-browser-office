/**
 * Sheet settings: hiding and grouping rows/columns, merged cells, frozen panes, notes,
 * checkboxes and dropdown lists. Installed into App (see app.js).
 */
import { txt } from '../../../shared/lang.js';
import { parseRange, rangeText, isFormula } from '../engine/workbook.js';
import { FError } from '../engine/formula.js';
import { addr } from '../engine/refs.js';
import { formatValue } from '../io.js';
import { fromInput, inputFormat } from '../locale.js';
import { dialog, el, row } from '../ui.js';

const inRect = (rc, r, c) => r >= rc.r1 && r <= rc.r2 && c >= rc.c1 && c <= rc.c2;
const overlaps = (a, b) => a.r1 <= b.r2 && a.r2 >= b.r1 && a.c1 <= b.c2 && a.c2 >= b.c1;

export const sheetOps = {
  // ------------------------------------------------------------ hide / show

  /** The selected rows (or columns) as [start, end]. */
  spanOf(axis) {
    const sel = this.selRect();
    if (axis === 'row') return [sel.r1, Math.min(sel.r2, Math.max(sel.r1, this.isFullCols(sel) ? sel.r1 : sel.r2))];
    return [sel.c1, Math.min(sel.c2, Math.max(sel.c1, this.isFullRows(sel) ? sel.c1 : sel.c2))];
  },

  hide(axis) {
    const [a, b] = this.spanOf(axis);
    const set = axis === 'row' ? 'hiddenRows' : 'hiddenCols';
    this.structural(() => {
      for (let i = a; i <= b; i++) this.sheet[set].add(i);
      // Move off the hidden part.
      const next = axis === 'row' ? { r: this.nextVisible('row', b, 1), c: this.anchor.c } : { r: this.anchor.r, c: this.nextVisible('col', b, 1) };
      this.anchor = this.focus = next;
    });
  },

  /** Show hidden rows/columns inside the selection, or right next to it. */
  unhide(axis) {
    const set = axis === 'row' ? 'hiddenRows' : 'hiddenCols';
    const [a, b] = this.spanOf(axis);
    const hidden = this.sheet[set];
    const shown = [...hidden].filter((i) => (i >= a - 1 && i <= b + 1) || (a === b && this.touchesHidden(axis, i, a)));
    if (!shown.length) return this.toast(txt('Hier ist nichts ausgeblendet.'));
    this.structural(() => {
      for (const i of shown) hidden.delete(i);
      for (const g of this.sheet.groups) if (g.axis === axis && shown.some((i) => i >= g.start && i <= g.end)) g.collapsed = false;
    });
  },

  /** Whether index i is part of the hidden block right before or after `at`. */
  touchesHidden(axis, i, at) {
    const hidden = this.sheet[axis === 'row' ? 'hiddenRows' : 'hiddenCols'];
    for (const d of [-1, 1]) {
      let k = at + d;
      while (hidden.has(k)) {
        if (k === i) return true;
        k += d;
      }
    }
    return false;
  },

  hasHiddenNear(axis) {
    const [a, b] = this.spanOf(axis);
    const hidden = this.sheet[axis === 'row' ? 'hiddenRows' : 'hiddenCols'];
    for (const i of hidden) if ((i >= a - 1 && i <= b + 1) || this.touchesHidden(axis, i, a)) return true;
    return false;
  },

  unhideAll() {
    const s = this.sheet;
    if (!s.hiddenRows.size && !s.hiddenCols.size) return this.toast(txt('Es ist nichts ausgeblendet.'));
    this.structural(() => {
      s.hiddenRows.clear();
      s.hiddenCols.clear();
      for (const g of s.groups) g.collapsed = false;
    });
  },

  // ------------------------------------------------------------ groups

  group(axis) {
    const [start, end] = this.spanOf(axis);
    this.structural(() => {
      const groups = this.sheet.groups.filter((g) => g.axis !== axis || g.end < start || g.start > end);
      groups.push({ axis, start, end, collapsed: false });
      this.sheet.groups = groups;
    });
  },

  ungroup(axis) {
    const [start, end] = this.spanOf(axis);
    const hit = this.sheet.groups.filter((g) => g.axis === axis && g.end >= start && g.start <= end);
    if (!hit.length) return this.toast(txt('Hier ist keine Gruppe.'));
    this.structural(() => {
      const set = this.sheet[axis === 'row' ? 'hiddenRows' : 'hiddenCols'];
      for (const g of hit) if (g.collapsed) for (let i = g.start; i <= g.end; i++) set.delete(i);
      this.sheet.groups = this.sheet.groups.filter((g) => !hit.includes(g));
    });
  },

  hasGroup(axis) {
    const [start, end] = this.spanOf(axis);
    return this.sheet.groups.some((g) => g.axis === axis && g.end >= start && g.start <= end);
  },

  toggleGroup(i) {
    const g = this.sheet.groups[i];
    if (!g) return;
    this.structural(() => {
      const set = this.sheet[g.axis === 'row' ? 'hiddenRows' : 'hiddenCols'];
      g.collapsed = !g.collapsed;
      for (let k = g.start; k <= g.end; k++) g.collapsed ? set.add(k) : set.delete(k);
    });
  },

  // ------------------------------------------------------------ merge

  toggleMerge() {
    const sel = this.selRect();
    const sheet = this.sheet;
    const inside = sheet.merges.filter((m) => overlaps(m, sel));
    if (inside.length) {
      return this.structural(() => {
        sheet.merges = sheet.merges.filter((m) => !inside.includes(m));
      });
    }
    if (sel.r1 === sel.r2 && sel.c1 === sel.c2) return this.toast(txt('Zum Verbinden mehrere Zellen auswählen.'));
    if (this.isFullCols(sel) || this.isFullRows(sel)) return this.toast(txt('Ganze Spalten oder Zeilen lassen sich nicht verbinden.'));
    let others = 0;
    this.forEachInRect(sel, (r, c) => (r !== sel.r1 || c !== sel.c1) && sheet.get(r, c)?.raw && others++);
    if (others && !confirm(txt('Beim Verbinden bleibt nur der Inhalt der Zelle oben links erhalten. Trotzdem verbinden?'))) return;
    this.structural(() => {
      this.forEachInRect(sel, (r, c) => {
        if (r === sel.r1 && c === sel.c1) return;
        const cell = sheet.get(r, c);
        this.wb.setCell(this.si, r, c, cell?.style || cell?.fmt ? { raw: '', style: cell.style, fmt: cell.fmt } : undefined);
      });
      sheet.merges.push({ ...sel });
      this.anchor = { r: sel.r1, c: sel.c1 };
      this.focus = { r: sel.r2, c: sel.c2 };
    });
  },

  // ------------------------------------------------------------ freeze

  setFreeze(kind) {
    const a = this.anchor;
    const f = kind === 'row' ? { r: 1, c: 0 } : kind === 'col' ? { r: 0, c: 1 } : kind === 'here' ? { r: a.r, c: a.c } : null;
    if (kind === 'here' && !a.r && !a.c) return this.toast(txt('Zuerst eine Zelle unterhalb/rechts der zu fixierenden Zeilen und Spalten wählen.'));
    this.structural(() => {
      this.sheet.freeze = f && (f.r || f.c) ? f : null;
      if (f) this.viewport.scrollTo(0, 0);
    });
  },

  // ------------------------------------------------------------ text layout

  toggleWrap() {
    const on = !this.activeStyle.wrap;
    this.restyle((st) => ({ ...st, wrap: on }));
  },

  setVAlign(va) {
    this.restyle((st) => ({ ...st, va: va || undefined }));
  },

  // ------------------------------------------------------------ notes

  editNote() {
    this.commitEdit();
    const { r, c } = this.anchor;
    const cell = this.sheet.get(r, c);
    const area = el('textarea', { class: 'tdlg-text', rows: 5, maxlength: 2000, placeholder: txt('z. B. Rechnung liegt im Ordner „Steuer“') });
    area.value = cell?.note ?? '';
    const save = () => {
      const text = area.value.trim();
      const next = { ...(cell ?? { raw: '' }) };
      if (text) next.note = text;
      else delete next.note;
      this.applyChanges([{ sheet: this.si, r, c, cell: next.raw === '' && !next.style && !next.fmt && !next.note && !next.xs ? undefined : next }]);
    };
    const actions = [{ label: txt('Abbrechen') }, { label: txt('Speichern'), primary: true, onclick: save }];
    if (cell?.note) actions.unshift({ label: txt('Löschen'), onclick: () => ((area.value = ''), save()) });
    dialog(txt`Notiz zu ${addr(r, c)}`, [area], actions, { onclose: () => this.viewport.focus({ preventScroll: true }) });
    setTimeout(() => area.focus(), 0);
  },

  /** Screen rectangle of a cell (or its merged area), for popups next to it. */
  cellScreenRect(r, c) {
    const vp = this.viewport.getBoundingClientRect();
    const fz = this.frozen();
    const m = this.sheet.mergeAt(r, c) ?? { r1: r, c1: c, r2: r, c2: c };
    const x = this.colLeft[m.c1] - (m.c1 < fz.c ? 0 : this.viewport.scrollLeft);
    const y = this.rowTop(m.r1) - (m.r1 < fz.r ? 0 : this.viewport.scrollTop);
    return {
      left: vp.left + 52 + x,
      top: vp.top + 24 + y,
      right: vp.left + 52 + x + this.colLeft[m.c2 + 1] - this.colLeft[m.c1],
      bottom: vp.top + 24 + y + this.rowTop(m.r2 + 1) - this.rowTop(m.r1),
    };
  },

  /** The note of the active cell, shown beside it (also on touch screens, where there is no hovering). */
  renderNote() {
    let b = this.noteBubble;
    const { r, c } = this.anchor;
    const note = !this.editing && this.sheet.get(r, c)?.note;
    if (!note) {
      if (b) b.style.display = 'none';
      return;
    }
    if (!b) {
      b = this.noteBubble = el('div', { id: 'notebubble', role: 'note' });
      document.body.appendChild(b);
      b.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.editNote();
      });
    }
    b.textContent = note;
    const rc = this.cellScreenRect(r, c);
    const vp = this.viewport.getBoundingClientRect();
    b.style.display = 'block';
    const w = b.offsetWidth;
    const left = rc.right + 6 + w > window.innerWidth ? rc.left - w - 6 : rc.right + 6;
    b.style.left = Math.max(4, left) + 'px';
    b.style.top = Math.max(vp.top + 24, Math.min(rc.top, vp.bottom - b.offsetHeight - 4)) + 'px';
    b.style.visibility = rc.bottom < vp.top + 24 || rc.top > vp.bottom ? 'hidden' : 'visible';
  },

  // ------------------------------------------------------------ checkboxes

  insertCheckboxes() {
    this.commitEdit();
    const sel = this.selRect();
    const changes = [];
    let kept = 0;
    const visit = (r, c) => {
      const cell = this.sheet.get(r, c);
      const raw = cell?.raw ?? '';
      const v = this.wb.getValue(this.si, r, c);
      // Text and numbers are never overwritten: only empty cells and WAHR/FALSCH get a box.
      if (raw !== '' && typeof v !== 'boolean') return void kept++;
      changes.push({ sheet: this.si, r, c, cell: { ...(cell ?? {}), raw: raw === '' ? 'FALSE' : raw, style: { ...(cell?.style ?? {}), cb: true } } });
    };
    const area = (sel.r2 - sel.r1 + 1) * (sel.c2 - sel.c1 + 1);
    if (area > 5000) return this.toast(txt('Bitte höchstens 5000 Zellen auf einmal.'));
    for (let r = sel.r1; r <= sel.r2; r++) for (let c = sel.c1; c <= sel.c2; c++) visit(r, c);
    if (kept) this.toast(kept === 1 && !changes.length ? txt('Die Zelle hat schon einen Inhalt; Kontrollkästchen kommen nur in leere Zellen.') : txt`${kept} Zellen mit Inhalt bleiben, wie sie sind.`);
    this.applyChanges(changes);
  },

  removeCheckboxes() {
    this.restyle((st) => ({ ...st, cb: undefined }));
  },

  /** Tick (or untick, if all are ticked) the checkboxes in a rectangle. */
  toggleCheckboxes(rc) {
    const boxes = [];
    this.forEachInRect(rc, (r, c) => {
      const cell = this.sheet.get(r, c);
      if (cell?.style?.cb && !isFormula(cell.raw)) boxes.push([r, c, cell, this.wb.getValue(this.si, r, c) === true]);
    });
    if (!boxes.length) return false;
    const on = !boxes.every((b) => b[3]);
    this.applyChanges(boxes.map(([r, c, cell]) => ({ sheet: this.si, r, c, cell: { ...cell, raw: on ? 'TRUE' : 'FALSE' } })));
    return true;
  },

  // ------------------------------------------------------------ dropdown lists

  /** The list rule for (r, c) with its entries, or null. */
  dvAt(r, c) {
    const rule = this.sheet.dv.find((d) => {
      const rc = parseRange(d.ref);
      return rc && inRect(rc, r, c);
    });
    if (!rule) return null;
    return { rule, list: this.dvItems(rule) };
  },

  dvItems(rule) {
    if (Array.isArray(rule.list)) return rule.list.map(String).slice(0, 500);
    if (!rule.src) return [];
    const m = /^(?:(?:'((?:[^']|'')+)'|([^!]+))!)?(.+)$/.exec(rule.src);
    const name = m[1]?.replace(/''/g, "'") ?? m[2];
    const si = name ? this.wb.sheetIndex(name, this.si) : this.si;
    const rc = parseRange(m[3]);
    if (si < 0 || !rc) return [];
    const out = [];
    const sheet = this.wb.sheets[si];
    for (let r = rc.r1; r <= Math.min(rc.r2, rc.r1 + 500); r++)
      for (let c = rc.c1; c <= rc.c2; c++) {
        const v = this.wb.getValue(si, r, c);
        if (v === null || v === '' || v instanceof FError) continue;
        const t = formatValue(v, sheet.get(r, c)?.fmt);
        if (!out.includes(t)) out.push(t);
      }
    return out;
  },

  openDropdown(btn) {
    const { r, c } = this.anchor;
    const dv = this.dvAt(r, c);
    if (!dv) return;
    const current = formatValue(this.wb.getValue(this.si, r, c), this.sheet.get(r, c)?.fmt);
    const items = dv.list.map((t) => [(t === current ? '✓ ' : '') + t, () => this.setListValue(r, c, t)]);
    if (!items.length) items.push([txt('(Die Liste ist leer)'), () => {}]);
    items.push(null, [txt('Leeren'), () => this.setListValue(r, c, '')]);
    const box = btn.getBoundingClientRect();
    this.showMenu({ clientX: box.left - 120, clientY: box.bottom + 2 }, items);
  },

  setListValue(r, c, text) {
    const cell = this.sheet.get(r, c);
    const raw = fromInput(text);
    const next = { ...(cell ?? {}), raw };
    const fmt = inputFormat(text);
    if (fmt && !cell?.fmt) next.fmt = fmt;
    this.applyChanges([{ sheet: this.si, r, c, cell: raw === '' && !cell?.style && !cell?.fmt && !cell?.note ? undefined : next }]);
  },

  /** Whether typed text is allowed in (r, c): cells with a list only take its entries. */
  listAllows(r, c, text) {
    const dv = this.dvAt(r, c);
    if (!dv || text.trim() === '' || isFormula(text)) return true;
    const t = text.trim().toLowerCase();
    return dv.list.some((x) => x.toLowerCase() === t);
  },

  openListDialog() {
    this.commitEdit();
    const sel = this.selRect();
    const existing = this.sheet.dv.find((d) => {
      const rc = parseRange(d.ref);
      return rc && overlaps(rc, sel);
    });
    const ref = el('input', { value: existing?.ref ?? rangeText(this.clampSel(sel)), spellcheck: 'false' });
    const kind = existing?.src ? 'src' : 'list';
    const typeList = el('input', { type: 'radio', name: 'dvk', value: 'list', checked: kind === 'list' });
    const typeSrc = el('input', { type: 'radio', name: 'dvk', value: 'src', checked: kind === 'src' });
    const items = el('textarea', { class: 'tdlg-text', rows: 5, placeholder: txt('Ein Eintrag pro Zeile, z. B.\nOffen\nErledigt\nVerschoben') });
    items.value = (existing?.list ?? []).join('\n');
    const src = el('input', { value: existing?.src ?? '', placeholder: txt('z. B. Kategorien!A1:A20'), spellcheck: 'false' });
    const sync = () => {
      items.hidden = !typeList.checked;
      src.parentElement.hidden = typeList.checked;
    };
    typeList.onchange = typeSrc.onchange = sync;
    const err = el('p', { class: 'home-error', role: 'alert' });
    const body = [
      row(txt('Zellen'), ref),
      el('div', { class: 'tdlg-choice' }, el('label', {}, typeList, txt(' Einträge eingeben')), el('label', {}, typeSrc, txt(' Einträge aus Zellen'))),
      items,
      row(txt('Zellbereich'), src),
      el('p', { class: 'tdlg-hint' }, txt('In diesen Zellen erscheint ein Pfeil mit der Liste. Andere Eingaben werden abgelehnt.')),
      err,
    ];
    const save = () => {
      const rc = parseRange(ref.value);
      if (!rc) return (err.textContent = txt('Bitte einen Zellbereich wie B2:B30 angeben.')), false;
      const rule = { ref: rangeText(rc) };
      if (typeList.checked) {
        rule.list = [...new Set(items.value.split('\n').map((s) => s.trim()).filter(Boolean))].slice(0, 500);
        if (!rule.list.length) return (err.textContent = txt('Bitte mindestens einen Eintrag angeben.')), false;
      } else {
        const m = /^(?:(?:'(?:[^']|'')+'|[^!]+)!)?\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?$/.exec(src.value.trim());
        if (!m) return (err.textContent = txt('Bitte einen Bereich wie A1:A20 oder Tabelle2!A1:A20 angeben.')), false;
        rule.src = src.value.trim().replace(/\$/g, '');
      }
      this.structural(() => {
        this.sheet.dv = this.sheet.dv.filter((d) => {
          const o = parseRange(d.ref);
          return !(o && overlaps(o, rc));
        });
        this.sheet.dv.push(rule);
      });
    };
    const actions = [{ label: txt('Abbrechen') }, { label: txt('Übernehmen'), primary: true, onclick: save }];
    if (existing)
      actions.unshift({
        label: txt('Liste entfernen'),
        onclick: () =>
          this.structural(() => {
            this.sheet.dv = this.sheet.dv.filter((d) => d !== existing);
          }),
      });
    dialog(txt('Auswahlliste'), body, actions, { onclose: () => this.viewport.focus({ preventScroll: true }) });
    sync();
  },

  /** The selection without the endless part of whole columns/rows. */
  clampSel(sel = this.selRect()) {
    return {
      r1: sel.r1,
      c1: sel.c1,
      r2: this.isFullCols(sel) ? Math.max(sel.r1, this.sheet.maxRow) : sel.r2,
      c2: this.isFullRows(sel) ? Math.max(sel.c1, this.sheet.maxCol) : sel.c2,
    };
  },
};
