/** Sorting, filtering and find & replace. Installed into App (see app.js). */
import { txt, LANG } from '../../../shared/lang.js';
import { FError, compare, shiftFormula } from '../engine/formula.js';
import { isFormula, parseRange, rangeText } from '../engine/workbook.js';
import { colToName, parseKey } from '../engine/refs.js';
import { formatValue } from '../io.js';
import { fromInput, toEditText } from '../locale.js';
import { dialog, el, row, select } from '../ui.js';

const BLANK = txt('(Leer)');
const norm = (s) => s.toLocaleLowerCase(LANG);

export const sortFilter = {
  // ------------------------------------------------------------ ranges

  /** The block of filled cells around (r, c), like Excel's current region. */
  currentRegion(r, c) {
    const has = (rr, cc) => rr >= 0 && cc >= 0 && !!this.sheet.get(rr, cc)?.raw;
    let rc = { r1: r, r2: r, c1: c, c2: c };
    for (let grew = true, n = 0; grew && n < 10000; n++) {
      grew = false;
      const { r1, r2, c1, c2 } = rc;
      const rowHas = (rr) => { for (let cc = c1 - 1; cc <= c2 + 1; cc++) if (has(rr, cc)) return true; return false; };
      const colHas = (cc) => { for (let rr = r1 - 1; rr <= r2 + 1; rr++) if (has(rr, cc)) return true; return false; };
      if (r1 > 0 && rowHas(r1 - 1)) (rc.r1--, (grew = true));
      if (rowHas(r2 + 1)) (rc.r2++, (grew = true));
      if (c1 > 0 && colHas(c1 - 1)) (rc.c1--, (grew = true));
      if (colHas(c2 + 1)) (rc.c2++, (grew = true));
    }
    return rc;
  },

  /** The range to sort: the selection if it is more than one cell, otherwise the data around the active cell. */
  sortTarget() {
    const sel = this.clampSel();
    if (sel.r1 !== sel.r2 || sel.c1 !== sel.c2) return sel;
    return this.currentRegion(this.anchor.r, this.anchor.c);
  },

  /** Whether the first row of a range looks like headings (text over numbers, or bold). */
  guessHeader(rc) {
    if (rc.r2 <= rc.r1) return false;
    let text = 0;
    let other = 0;
    let bold = 0;
    let differs = false;
    for (let c = rc.c1; c <= rc.c2; c++) {
      const v = this.wb.getValue(this.si, rc.r1, c);
      const below = this.wb.getValue(this.si, rc.r1 + 1, c);
      if (typeof v === 'string' && v !== '') text++;
      else if (v !== null) other++;
      if (this.sheet.get(rc.r1, c)?.style?.b) bold++;
      if (typeof v === 'string' && below !== null && typeof below !== 'string') differs = true;
    }
    return bold > 0 || (text > 0 && other === 0 && differs);
  },

  // ------------------------------------------------------------ sorting

  /** Sort the rows of rc by keys [{ c, dir: 1|-1 }]; header rows stay on top. One undo step. */
  sortRows(rc, keys, header) {
    const first = rc.r1 + (header ? 1 : 0);
    if (first > rc.r2) return;
    if (this.sheet.merges.some((m) => m.r2 >= first && m.r1 <= rc.r2 && m.c2 >= rc.c1 && m.c1 <= rc.c2))
      return this.toast(txt('Bereiche mit verbundenen Zellen lassen sich nicht sortieren.'));
    const rows = [];
    for (let r = first; r <= rc.r2; r++) rows.push(r);
    const val = (r, c) => {
      const v = this.wb.getValue(this.si, r, c);
      return v instanceof FError ? null : v;
    };
    const sorted = [...rows].sort((a, b) => {
      for (const k of keys) {
        const x = val(a, k.c);
        const y = val(b, k.c);
        const bx = x === null || x === '';
        const by = y === null || y === '';
        if (bx !== by) return bx ? 1 : -1; // empty cells go last, whichever the order
        const d = typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y, LANG, { sensitivity: 'base', numeric: true }) : compare(x, y);
        if (d) return d * k.dir;
      }
      return a - b;
    });
    if (sorted.every((r, i) => r === rows[i])) return this.toast(txt('Schon sortiert.'));
    const changes = [];
    sorted.forEach((from, i) => {
      const to = rows[i];
      for (let c = rc.c1; c <= rc.c2; c++) {
        const cell = this.sheet.get(from, c);
        // Formulas move with their row, like copying them there.
        changes.push({ sheet: this.si, r: to, c, cell: cell ? { ...cell, raw: isFormula(cell.raw) ? shiftFormula(cell.raw, to - from, 0) : cell.raw } : undefined });
      }
    });
    // Hidden rows stay hidden at their place; the cells are what moves.
    this.applyChanges(changes);
    this.anchor = { r: rc.r1, c: this.anchor.c };
    this.focus = { r: rc.r2, c: rc.c2 };
    this.anchor = { r: rc.r1, c: rc.c1 };
    this.update();
  },

  quickSort(dir) {
    this.commitEdit();
    const rc = this.sortTarget();
    if (rc.r1 === rc.r2) return this.toast(txt('Zum Sortieren eine Liste mit mehreren Zeilen auswählen.'));
    const c = Math.min(Math.max(this.anchor.c, rc.c1), rc.c2);
    this.sortRows(rc, [{ c, dir }], this.guessHeader(rc));
  },

  openSortDialog() {
    this.commitEdit();
    const rc = this.sortTarget();
    const refIn = el('input', { value: rangeText(rc), spellcheck: 'false' });
    const header = el('input', { type: 'checkbox', checked: this.guessHeader(rc) });
    const levels = el('div', { class: 'sort-levels' });
    const colOptions = (r) => {
      const opts = [];
      for (let c = r.c1; c <= r.c2; c++) {
        const h = header.checked ? formatValue(this.wb.getValue(this.si, r.r1, c), this.sheet.get(r.r1, c)?.fmt) : '';
        opts.push([String(c), txt`Spalte ${colToName(c)}${h ? ` (${h.slice(0, 30)})` : ''}`]);
      }
      return opts;
    };
    const levelRows = [];
    const addLevel = (c, dir = 1) => {
      const r = parseRange(refIn.value) ?? rc;
      const colSel = select({}, [['', '–'], ...colOptions(r)], c === undefined ? '' : String(c));
      const dirSel = select({}, [['1', txt('Aufsteigend (A → Z)')], ['-1', txt('Absteigend (Z → A)')]], String(dir));
      levelRows.push([colSel, dirSel]);
      levels.append(el('div', { class: 'sort-level' }, el('span', {}, levelRows.length === 1 ? txt('Sortieren nach') : txt('dann nach')), colSel, dirSel));
    };
    const rebuild = () => {
      const keep = levelRows.map(([a, b]) => [a.value, b.value]);
      levelRows.length = 0;
      levels.replaceChildren();
      keep.forEach(([c, d]) => addLevel(c === '' ? undefined : Number(c), Number(d)));
    };
    header.onchange = refIn.onchange = rebuild;
    addLevel(Math.min(Math.max(this.anchor.c, rc.c1), rc.c2));
    addLevel();
    addLevel();
    const err = el('p', { class: 'home-error', role: 'alert' });
    dialog(
      txt('Sortieren'),
      [row(txt('Bereich'), refIn), el('label', { class: 'tdlg-check' }, header, txt(' Erste Zeile enthält Überschriften')), levels, err],
      [
        { label: txt('Abbrechen') },
        {
          label: txt('Sortieren'),
          primary: true,
          onclick: () => {
            const r = parseRange(refIn.value);
            if (!r) return (err.textContent = txt('Bitte einen Bereich wie A1:D20 angeben.')), false;
            const keys = levelRows.filter(([a]) => a.value !== '').map(([a, b]) => ({ c: Number(a.value), dir: Number(b.value) }));
            if (!keys.length) return (err.textContent = txt('Bitte eine Spalte wählen.')), false;
            this.sortRows(r, keys, header.checked);
          },
        },
      ],
      { onclose: () => this.viewport.focus({ preventScroll: true }) },
    );
  },

  // ------------------------------------------------------------ filter

  filterHeader() {
    const f = this.sheet.filter;
    if (!f) return null;
    const rc = parseRange(f.ref);
    return rc ? { r: rc.r1, c1: rc.c1, c2: rc.c2 } : null;
  },

  /** Rows the filter hides: below the header, every row whose value in a filtered column is unticked. */
  computeFilter() {
    this.filtered = new Set();
    const h = this.filterHeader();
    const hide = this.sheet.filter?.hide;
    if (!h || !hide) return;
    const cols = Object.entries(hide)
      .filter(([, list]) => Array.isArray(list) && list.length)
      .map(([c, list]) => [Number(c), new Set(list.map(String))]);
    if (!cols.length) return;
    const last = this.filterLastRow(h);
    for (let r = h.r + 1; r <= last; r++)
      for (const [c, set] of cols)
        if (set.has(this.filterText(r, c))) {
          this.filtered.add(r);
          break;
        }
  },

  /** The list under the filter ends at the first empty row, like in Excel (rows added right below join it). */
  filterLastRow(h) {
    const filled = (r) => {
      for (let c = h.c1; c <= h.c2; c++) if (this.sheet.get(r, c)?.raw || this.wb.isSpilled(this.si, r, c)) return true;
      return false;
    };
    let r = h.r;
    while (r < this.sheet.maxRow && filled(r + 1)) r++;
    return r;
  },

  filterText(r, c) {
    const v = this.wb.getValue(this.si, r, c);
    const t = v === null || v === '' ? '' : formatValue(v, this.sheet.get(r, c)?.fmt);
    return t === '' ? BLANK : t;
  },

  toggleFilter() {
    this.commitEdit();
    if (this.sheet.filter) return this.structural(() => (this.sheet.filter = null));
    const sel = this.clampSel();
    const rc = sel.r1 !== sel.r2 || sel.c1 !== sel.c2 ? sel : this.currentRegion(this.anchor.r, this.anchor.c);
    if (!this.sheet.get(rc.r1, rc.c1)?.raw && rc.r1 === rc.r2 && rc.c1 === rc.c2)
      return this.toast(txt('Zuerst eine Zelle in der Liste wählen (oder die Überschriften markieren).'));
    this.structural(() => (this.sheet.filter = { ref: rangeText({ r1: rc.r1, r2: rc.r1, c1: rc.c1, c2: rc.c2 }), hide: {} }));
    this.toast(txt('Filter an: über die Pfeile in der Überschrift auswählen, was zu sehen ist.'));
  },

  clearFilters() {
    if (!this.sheet.filter) return;
    this.structural(() => (this.sheet.filter.hide = {}));
  },

  /** The popup of a filter button: sort, and tick which values to show. */
  openFilterMenu(c, btn) {
    this.closeFilterMenu();
    const h = this.filterHeader();
    if (!h) return;
    const last = this.filterLastRow(h);
    const counts = new Map();
    for (let r = h.r + 1; r <= last; r++) {
      // Rows other columns hide don't count here, like in Excel.
      if (this.sheet.hiddenRows.has(r)) continue;
      const t = this.filterText(r, c);
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const hidden = new Set((this.sheet.filter.hide?.[c] ?? []).map(String));
    for (const t of hidden) if (!counts.has(t)) counts.set(t, 0);
    const values = [...counts.keys()].sort((a, b) => (a === BLANK ? 1 : b === BLANK ? -1 : a.localeCompare(b, LANG, { numeric: true })));
    const boxes = new Map();
    const search = el('input', { type: 'search', placeholder: txt('Suchen …'), class: 'fm-search' });
    const all = el('input', { type: 'checkbox' });
    const listEl = el('div', { class: 'fm-list' });
    const syncAll = () => {
      const shown = [...boxes.values()].filter((b) => !b.closest('label').hidden);
      all.checked = shown.every((b) => b.checked);
      all.indeterminate = !all.checked && shown.some((b) => b.checked);
    };
    for (const t of values) {
      const b = el('input', { type: 'checkbox', checked: !hidden.has(t), onchange: syncAll });
      boxes.set(t, b);
      listEl.append(el('label', {}, b, el('span', {}, t), el('small', {}, String(counts.get(t)))));
    }
    all.onchange = () => {
      for (const b of boxes.values()) if (!b.closest('label').hidden) b.checked = all.checked;
    };
    search.oninput = () => {
      const q = norm(search.value);
      for (const [t, b] of boxes) b.closest('label').hidden = q !== '' && !norm(t).includes(q);
      syncAll();
    };
    syncAll();
    const close = () => this.closeFilterMenu();
    const sortBy = (dir) => {
      close();
      this.sortRows({ r1: h.r, r2: last, c1: h.c1, c2: h.c2 }, [{ c, dir }], true);
    };
    const apply = () => {
      const q = search.value.trim() !== '';
      // With a search, show only what is ticked among the matches.
      const hide = [...boxes].filter(([, b]) => !b.checked || (q && b.closest('label').hidden)).map(([t]) => t);
      close();
      this.structural(() => {
        const next = { ...(this.sheet.filter.hide ?? {}) };
        if (hide.length) next[c] = hide;
        else delete next[c];
        this.sheet.filter = { ...this.sheet.filter, hide: next };
      });
    };
    const menu = el('div', { id: 'filtermenu', role: 'dialog', 'aria-label': txt`Filter Spalte ${colToName(c)}` },
      el('button', { type: 'button', class: 'fm-item', onclick: () => sortBy(1) }, txt('A → Z sortieren')),
      el('button', { type: 'button', class: 'fm-item', onclick: () => sortBy(-1) }, txt('Z → A sortieren')),
      el('hr'),
      search,
      el('label', { class: 'fm-all' }, all, el('span', {}, txt('(Alle auswählen)'))),
      listEl,
      el('div', { class: 'fm-actions' },
        el('button', { type: 'button', class: 'pill', onclick: close }, txt('Abbrechen')),
        el('button', { type: 'button', class: 'pill primary', onclick: apply }, 'OK'),
      ),
    );
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') (e.stopPropagation(), close());
      if (e.key === 'Enter' && e.target === search) apply();
    });
    document.body.appendChild(menu);
    const box = btn.getBoundingClientRect();
    const w = menu.offsetWidth;
    menu.style.left = Math.max(4, Math.min(box.right - w, window.innerWidth - w - 4)) + 'px';
    menu.style.top = Math.min(box.bottom + 2, window.innerHeight - menu.offsetHeight - 4) + 'px';
    this.filterMenu = menu;
    this.filterMenuAway = (e) => !menu.contains(e.target) && close();
    setTimeout(() => window.addEventListener('mousedown', this.filterMenuAway, true), 0);
    search.focus();
  },

  closeFilterMenu() {
    if (!this.filterMenu) return;
    this.filterMenu.remove();
    this.filterMenu = null;
    window.removeEventListener('mousedown', this.filterMenuAway, true);
    this.viewport.focus({ preventScroll: true });
  },

  // ------------------------------------------------------------ find & replace

  openFind(replace = false) {
    this.commitEdit();
    let bar = this.findBar;
    if (!bar) {
      const q = el('input', { type: 'search', placeholder: txt('Suchen'), 'aria-label': txt('Suchen'), spellcheck: 'false' });
      const rep = el('input', { placeholder: txt('Ersetzen durch'), 'aria-label': txt('Ersetzen durch'), spellcheck: 'false' });
      const info = el('span', { class: 'fb-info', 'aria-live': 'polite' });
      const opt = (label) => el('input', { type: 'checkbox', 'aria-label': label });
      const caseBox = opt(txt('Groß-/Kleinschreibung'));
      const wholeBox = opt(txt('Ganzer Zellinhalt'));
      const allBox = opt(txt('Alle Blätter'));
      const formulaBox = opt(txt('Auch in Formeln'));
      const btn = (label, title, onclick) => el('button', { type: 'button', title, onclick }, label);
      const repRow = el('div', { class: 'fb-row' }, rep, btn(txt('Ersetzen'), txt('Den Treffer ersetzen'), () => this.replaceOne()), btn(txt('Alle'), txt('Alle Treffer ersetzen'), () => this.replaceAll()));
      bar = this.findBar = el('div', { id: 'findbar', role: 'search' },
        el('div', { class: 'fb-row' },
          q,
          info,
          btn('↑', txt('Vorheriger Treffer (⇧Enter)'), () => this.findStep(-1)),
          btn('↓', txt('Nächster Treffer (Enter)'), () => this.findStep(1)),
          btn('⇄', txt('Ersetzen ein/aus'), () => (repRow.hidden = !repRow.hidden)),
          btn('×', txt('Schließen (Esc)'), () => this.closeFind()),
        ),
        repRow,
        el('div', { class: 'fb-row fb-opts' },
          el('label', {}, caseBox, txt(' Groß/klein')),
          el('label', {}, wholeBox, txt(' Ganze Zelle')),
          el('label', {}, allBox, txt(' Alle Blätter')),
          el('label', {}, formulaBox, txt(' In Formeln')),
        ),
      );
      this.find = { q, rep, info, caseBox, wholeBox, allBox, formulaBox, repRow, hits: [], i: -1 };
      const research = () => this.findSearch();
      q.oninput = research;
      for (const b of [caseBox, wholeBox, allBox, formulaBox]) b.onchange = research;
      bar.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') (e.preventDefault(), this.closeFind());
        else if (e.key === 'Enter' && e.target === q) (e.preventDefault(), this.findStep(e.shiftKey ? -1 : 1));
        else if (e.key === 'Enter' && e.target === rep) (e.preventDefault(), this.replaceOne());
      });
      document.getElementById('sheet-view').appendChild(bar);
    }
    bar.hidden = false;
    this.find.repRow.hidden = !replace;
    const cur = this.sheet.get(this.anchor.r, this.anchor.c);
    if (!this.find.q.value && cur?.raw && !isFormula(cur.raw)) this.find.q.value = formatValue(this.wb.getValue(this.si, this.anchor.r, this.anchor.c), cur.fmt);
    this.find.q.focus();
    this.find.q.select();
    this.findSearch();
  },

  closeFind() {
    if (!this.findBar) return;
    this.findBar.hidden = true;
    this.viewport.focus({ preventScroll: true });
  },

  /** Text of a cell to search: what it shows, or its formula. */
  findTextOf(si, r, c, cell) {
    if (this.find.formulaBox.checked && isFormula(cell.raw)) return toEditText(cell.raw, cell.fmt);
    return formatValue(this.wb.getValue(si, r, c), cell.fmt);
  },

  findMatcher() {
    const f = this.find;
    const q = f.q.value;
    if (!q) return null;
    const cs = f.caseBox.checked;
    const needle = cs ? q : norm(q);
    return (text) => {
      const t = cs ? text : norm(text);
      return f.wholeBox.checked ? t === needle : t.includes(needle);
    };
  },

  findSearch() {
    const f = this.find;
    const match = this.findMatcher();
    f.hits = [];
    if (match) {
      const sheets = f.allBox.checked ? this.wb.sheets.map((_, i) => i) : [this.si];
      for (const si of sheets) {
        const list = [];
        for (const [k, cell] of this.wb.sheets[si].cells) {
          if (!cell.raw) continue;
          const [r, c] = parseKey(k);
          if (match(this.findTextOf(si, r, c, cell))) list.push({ si, r, c });
        }
        list.sort((a, b) => a.r - b.r || a.c - b.c);
        f.hits.push(...list);
      }
    }
    // Start at the first hit from the active cell on.
    const a = this.anchor;
    f.i = f.hits.findIndex((h) => h.si > this.si || (h.si === this.si && (h.r > a.r || (h.r === a.r && h.c >= a.c))));
    if (f.i < 0 && f.hits.length) f.i = 0;
    this.findShow(false);
  },

  findStep(d) {
    const f = this.find;
    if (!f.hits.length) return this.findSearch();
    f.i = (f.i + d + f.hits.length) % f.hits.length;
    this.findShow(true);
  },

  findShow(go = true) {
    const f = this.find;
    f.info.textContent = f.q.value ? (f.hits.length ? txt`${f.i + 1} von ${f.hits.length}` : txt('Keine Treffer')) : '';
    const h = f.hits[f.i];
    if (!h || !go) {
      if (h && !go && (h.si !== this.si || h.r !== this.anchor.r || h.c !== this.anchor.c)) this.findGo(h);
      return;
    }
    this.findGo(h);
  },

  findGo(h) {
    if (h.si !== this.si) this.loadSheet(h.si);
    // A hit in a hidden row or column can't be shown; say so.
    if (this.isRowHidden(h.r) || this.sheet.hiddenCols.has(h.c)) this.toast(txt`${colToName(h.c)}${h.r + 1} ist ausgeblendet.`);
    this.select({ r: h.r, c: h.c });
  },

  /** The cell's content with the search text replaced, or null if it doesn't change. */
  replacedRaw(cell) {
    const f = this.find;
    const q = f.q.value;
    const edit = toEditText(cell.raw, cell.fmt);
    if (isFormula(cell.raw) && !f.formulaBox.checked) return null;
    let next;
    if (f.wholeBox.checked) {
      const same = f.caseBox.checked ? edit === q : norm(edit) === norm(q);
      if (!same) return null;
      next = f.rep.value;
    } else {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), f.caseBox.checked ? 'g' : 'gi');
      next = edit.replace(re, () => f.rep.value);
    }
    return next === edit ? null : fromInput(next);
  },

  replaceOne() {
    const f = this.find;
    const h = f.hits[f.i];
    if (!h) return this.findSearch();
    const cell = this.wb.sheets[h.si].get(h.r, h.c);
    const raw = cell && this.replacedRaw(cell);
    if (raw === null || raw === undefined) return this.findStep(1);
    this.applyChanges([{ sheet: h.si, r: h.r, c: h.c, cell: { ...cell, raw } }]);
    const pos = f.i;
    this.findSearch();
    f.i = Math.min(pos, f.hits.length - 1);
    this.findShow(true);
  },

  replaceAll() {
    const f = this.find;
    const changes = [];
    for (const h of f.hits) {
      const cell = this.wb.sheets[h.si].get(h.r, h.c);
      const raw = cell && this.replacedRaw(cell);
      if (raw !== null && raw !== undefined) changes.push({ sheet: h.si, r: h.r, c: h.c, cell: { ...cell, raw } });
    }
    if (!changes.length) return (f.info.textContent = txt('Nichts zu ersetzen'));
    this.applyChanges(changes);
    this.toast(txt`${changes.length} ${changes.length === 1 ? txt('Zelle') : txt('Zellen')} geändert.`);
    this.findSearch();
  },
};
