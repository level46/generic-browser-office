/** Conditional formatting: rules that colour cells by their values (sheet.cf). Installed into App. */
import { txt } from '../../../shared/lang.js';
import { FError, compare, evaluate, shiftFormula } from '../engine/formula.js';
import { isFormula, parseLiteral, parseRange, rangeText } from '../engine/workbook.js';
import { fromInput, toEditText } from '../locale.js';
import { dialog, el, row, select } from '../ui.js';

const HEX = /^#[0-9a-f]{6}$/i;

export const CF_KINDS = [
  ['gt', txt('Größer als')],
  ['lt', txt('Kleiner als')],
  ['ge', txt('Größer oder gleich')],
  ['le', txt('Kleiner oder gleich')],
  ['eq', txt('Gleich')],
  ['ne', txt('Ungleich')],
  ['between', txt('Zwischen')],
  ['text', txt('Text enthält')],
  ['past', txt('Datum liegt vor heute')],
  ['today', txt('Datum ist heute')],
  ['next7', txt('Datum in den nächsten 7 Tagen')],
  ['dup', txt('Doppelte Werte')],
  ['blank', txt('Ist leer')],
  ['notblank', txt('Ist nicht leer')],
  ['top', txt('Die größten … Werte')],
  ['bottom', txt('Die kleinsten … Werte')],
  ['above', txt('Über dem Durchschnitt')],
  ['below', txt('Unter dem Durchschnitt')],
  ['formula', txt('Formel ist wahr')],
  ['scale', txt('Farbskala')],
  ['bar', txt('Datenbalken')],
];
const NEEDS = { gt: 1, lt: 1, ge: 1, le: 1, eq: 1, ne: 1, between: 2, text: 1, top: 1, bottom: 1, formula: 1 };

export const CF_STYLES = [
  ['red', txt('Hellrot, dunkelroter Text'), { fill: '#ffc7ce', color: '#9c0006' }],
  ['yellow', txt('Gelb, dunkelgelber Text'), { fill: '#ffeb9c', color: '#9c5700' }],
  ['green', txt('Grün, dunkelgrüner Text'), { fill: '#c6efce', color: '#006100' }],
  ['redtext', txt('Roter Text'), { color: '#c00000' }],
  ['bold', txt('Fett'), { b: true }],
  ['grey', txt('Grau, durchgestrichen'), { color: '#808080', s: true }],
  ['custom', txt('Eigene Farben …'), null],
];
const SCALES = [
  ['gyr', txt('Grün – Gelb – Rot'), ['#63be7b', '#ffeb84', '#f8696b']],
  ['ryg', txt('Rot – Gelb – Grün'), ['#f8696b', '#ffeb84', '#63be7b']],
  ['wg', txt('Weiß – Grün'), ['#fcfcff', '#63be7b']],
  ['wr', txt('Weiß – Rot'), ['#fcfcff', '#f8696b']],
];
const BARS = [['#638ec6', txt('Blau')], ['#63c384', txt('Grün')], ['#ff555a', txt('Rot')], ['#ffb628', 'Orange']];

const mix = (a, b, t) => {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (s) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
  return '#' + ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0');
};
const keyOf = (v) => (typeof v === 'string' ? 's' + v.toLowerCase() : typeof v + String(v));
const todaySerial = () => {
  const d = new Date();
  return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 86400000);
};

/** A safe copy of a rule's cell style (it comes from the stored table). */
function cleanCfStyle(st) {
  const out = {};
  if (st?.fill && HEX.test(st.fill)) out.fill = st.fill;
  if (st?.color && HEX.test(st.color)) out.color = st.color;
  if (st?.b) out.b = true;
  if (st?.i) out.i = true;
  if (st?.s) out.s = true;
  return out;
}

export const condFormat = {
  /** Work out what the rules of the current sheet need (ranges, duplicates, averages, …), once per change. */
  prepareCf() {
    const key = this.si + ':' + this.wb.gen;
    if (this.cfKey === key) return;
    this.cfKey = key;
    this.cfMemo = new Map();
    const si = this.si;
    this.cfRules = this.sheet.cf
      .map((rule) => {
        const rc = parseRange(rule.ref);
        if (!rc) return null;
        // Whole columns: only the used part.
        const r2 = Math.min(rc.r2, Math.max(rc.r1, this.sheet.maxRow));
        const c2 = Math.min(rc.c2, Math.max(rc.c1, this.sheet.maxCol));
        const p = { rule, rc, style: cleanCfStyle(rule.style) };
        const kind = rule.kind;
        if (['dup', 'top', 'bottom', 'above', 'below', 'scale', 'bar'].includes(kind)) {
          const vals = [];
          for (let r = rc.r1; r <= r2; r++) for (let c = rc.c1; c <= c2; c++) vals.push(this.wb.getValue(si, r, c));
          const nums = vals.filter((v) => typeof v === 'number');
          if (kind === 'dup') {
            p.counts = new Map();
            for (const v of vals) if (v !== null && v !== '') p.counts.set(keyOf(v), (p.counts.get(keyOf(v)) ?? 0) + 1);
          } else if (kind === 'top' || kind === 'bottom') {
            const n = Math.max(1, Math.floor(Number(rule.v1) || 10));
            const sorted = [...nums].sort((a, b) => (kind === 'top' ? b - a : a - b));
            p.limit = sorted.length ? sorted[Math.min(n, sorted.length) - 1] : null;
          } else if (kind === 'above' || kind === 'below') {
            p.avg = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
          } else {
            p.min = nums.length ? Math.min(...nums) : 0;
            p.max = nums.length ? Math.max(...nums) : 0;
          }
        }
        return p;
      })
      .filter(Boolean);
  },

  /** Formatting the rules give (r, c): { style, bar?, barColor? } or null. */
  cfFor(r, c, v) {
    if (!this.cfRules?.length) return null;
    const k = r + ',' + c;
    if (this.cfMemo.has(k)) return this.cfMemo.get(k);
    let out = null;
    for (const p of this.cfRules) {
      const rc = p.rc;
      if (r < rc.r1 || r > rc.r2 || c < rc.c1 || c > rc.c2) continue;
      const res = this.cfApply(p, r, c, v);
      if (!res) continue;
      out ??= { style: {} };
      // The first rule that sets something wins, like in Excel.
      for (const [key, val] of Object.entries(res.style ?? {})) if (!(key in out.style)) out.style[key] = val;
      if (res.bar !== undefined && out.bar === undefined) Object.assign(out, { bar: res.bar, barColor: res.barColor });
    }
    this.cfMemo.set(k, out);
    return out;
  },

  cfApply(p, r, c, v) {
    const { rule, style } = p;
    const blank = v === null || v === '';
    const value = (raw) => {
      if (raw === undefined || raw === null) return null;
      if (!isFormula(raw)) return parseLiteral(String(raw));
      const ast = this.wb.parse(shiftFormula(raw, r - p.rc.r1, c - p.rc.c1));
      return ast instanceof FError ? ast : evaluate(ast, this.wb.contextFor(this.si, r, c));
    };
    const cmp = (x) => (x === null || x instanceof FError || blank ? null : compare(v, x));
    let hit = false;
    switch (rule.kind) {
      case 'gt': hit = cmp(value(rule.v1)) > 0; break;
      case 'lt': hit = (cmp(value(rule.v1)) ?? 0) < 0; break;
      case 'ge': hit = (cmp(value(rule.v1)) ?? -1) >= 0; break;
      case 'le': { const d = cmp(value(rule.v1)); hit = d !== null && d <= 0; break; }
      case 'eq': hit = cmp(value(rule.v1)) === 0; break;
      case 'ne': { const d = cmp(value(rule.v1)); hit = d !== null && d !== 0; break; }
      case 'between': {
        const a = value(rule.v1);
        const b = value(rule.v2);
        const [lo, hi] = compare(a, b) <= 0 ? [a, b] : [b, a];
        hit = !blank && compare(v, lo) >= 0 && compare(v, hi) <= 0;
        break;
      }
      case 'text': hit = !blank && String(v).toLowerCase().includes(String(rule.v1 ?? '').toLowerCase()); break;
      case 'past': hit = typeof v === 'number' && Math.floor(v) < todaySerial(); break;
      case 'today': hit = typeof v === 'number' && Math.floor(v) === todaySerial(); break;
      case 'next7': { const t = todaySerial(); hit = typeof v === 'number' && Math.floor(v) >= t && Math.floor(v) <= t + 7; break; }
      case 'dup': hit = !blank && (p.counts.get(keyOf(v)) ?? 0) > 1; break;
      case 'blank': hit = blank; break;
      case 'notblank': hit = !blank; break;
      case 'top': hit = typeof v === 'number' && p.limit !== null && v >= p.limit; break;
      case 'bottom': hit = typeof v === 'number' && p.limit !== null && v <= p.limit; break;
      case 'above': hit = typeof v === 'number' && p.avg !== null && v > p.avg; break;
      case 'below': hit = typeof v === 'number' && p.avg !== null && v < p.avg; break;
      case 'formula': {
        const x = value(rule.v1);
        hit = x === true || (typeof x === 'number' && x !== 0);
        break;
      }
      case 'scale': {
        if (typeof v !== 'number') return null;
        const colors = (rule.colors ?? []).filter((x) => HEX.test(x));
        if (colors.length < 2) return null;
        const t = p.max === p.min ? 0.5 : (v - p.min) / (p.max - p.min);
        let fill;
        if (colors.length === 2) fill = mix(colors[0], colors[1], t);
        else fill = t < 0.5 ? mix(colors[0], colors[1], t * 2) : mix(colors[1], colors[2], (t - 0.5) * 2);
        return { style: { fill } };
      }
      case 'bar': {
        if (typeof v !== 'number') return null;
        const lo = Math.min(0, p.min);
        const span = p.max - lo || 1;
        const color = HEX.test(rule.color ?? '') ? rule.color : '#638ec6';
        return { style: {}, bar: Math.max(0, Math.min(100, ((v - lo) / span) * 100)), barColor: color + '99' };
      }
    }
    return hit ? { style } : null;
  },

  /** The list of rules on this sheet, with a form to add one. */
  openCfDialog() {
    this.commitEdit();
    const list = el('ul', { class: 'cf-list' });
    const describe = (rule) => {
      const name = CF_KINDS.find(([k]) => k === rule.kind)?.[1] ?? rule.kind;
      const v = (x) => (x === undefined ? '' : toEditText(String(x)));
      const val = NEEDS[rule.kind] === 2 ? txt` ${v(rule.v1)} und ${v(rule.v2)}` : NEEDS[rule.kind] ? ` ${v(rule.v1)}` : '';
      return `${rule.ref}: ${name}${val}`;
    };
    const swatch = (rule) => {
      const st = cleanCfStyle(rule.style);
      if (rule.kind === 'scale') return el('span', { class: 'cf-sw', style: { background: `linear-gradient(90deg, ${(rule.colors ?? []).filter((x) => HEX.test(x)).join(',')})` } });
      if (rule.kind === 'bar') return el('span', { class: 'cf-sw', style: { background: `linear-gradient(90deg, ${HEX.test(rule.color) ? rule.color : '#638ec6'} 60%, transparent 60%)` } });
      return el('span', { class: 'cf-sw', style: { background: st.fill ?? 'transparent', color: st.color ?? 'inherit', fontWeight: st.b ? '700' : '400' } }, 'Abc');
    };
    const fill = () => {
      list.replaceChildren(
        ...this.sheet.cf.map((rule, i) =>
          el('li', {},
            swatch(rule),
            el('span', { class: 'cf-text' }, describe(rule)),
            el('button', { type: 'button', class: 'wb-btn', title: txt('Regel löschen'), 'aria-label': txt('Regel löschen'), onclick: () => {
              this.structural(() => this.sheet.cf.splice(i, 1));
              fill();
            } }, '×'),
          ),
        ),
      );
      if (!this.sheet.cf.length) list.append(el('li', { class: 'tdlg-hint' }, txt('Noch keine Regeln auf diesem Blatt.')));
    };
    fill();

    const sel = this.clampSel();
    const ref = el('input', { value: rangeText(sel), spellcheck: 'false' });
    const kind = select({}, CF_KINDS, 'gt');
    const v1 = el('input', { placeholder: txt('Wert, z. B. 100 oder =B1') });
    const v2 = el('input', { placeholder: txt('bis') });
    const fmt = select({}, CF_STYLES.map(([k, l]) => [k, l]), 'red');
    const fillIn = el('input', { type: 'color', value: '#ffc7ce' });
    const colorIn = el('input', { type: 'color', value: '#9c0006' });
    const custom = el('div', { class: 'tdlg-colors' }, el('label', {}, txt('Füllung '), fillIn), el('label', {}, 'Text ', colorIn));
    const scale = select({}, SCALES.map(([k, l]) => [k, l]), 'gyr');
    const bar = select({}, BARS.map(([c, l]) => [c, l]), BARS[0][0]);
    const err = el('p', { class: 'home-error', role: 'alert' });
    const rows = {
      v1: row(txt('Wert'), v1),
      v2: row(txt('und'), v2),
      fmt: row('Format', fmt),
      scale: row(txt('Farben'), scale),
      bar: row(txt('Farbe'), bar),
    };
    const sync = () => {
      const k = kind.value;
      rows.v1.hidden = !NEEDS[k];
      rows.v2.hidden = NEEDS[k] !== 2;
      rows.fmt.hidden = k === 'scale' || k === 'bar';
      custom.hidden = rows.fmt.hidden || fmt.value !== 'custom';
      rows.scale.hidden = k !== 'scale';
      rows.bar.hidden = k !== 'bar';
      v1.placeholder = k === 'text' ? txt('z. B. dringend') : k === 'formula' ? txt('z. B. =$C2="erledigt"') : k === 'top' || k === 'bottom' ? txt('Anzahl, z. B. 3') : txt('Wert, z. B. 100 oder =B1');
    };
    kind.onchange = fmt.onchange = sync;
    const add = () => {
      err.textContent = '';
      const rc = parseRange(ref.value);
      if (!rc) return (err.textContent = txt('Bitte einen Zellbereich wie B2:B30 angeben.')), false;
      const k = kind.value;
      const rule = { ref: rangeText(rc), kind: k };
      if (NEEDS[k]) {
        if (!v1.value.trim()) return (err.textContent = txt('Bitte einen Wert angeben.')), false;
        rule.v1 = k === 'text' ? v1.value.trim() : fromInput(v1.value.trim());
        if (k === 'formula' && !isFormula(rule.v1)) rule.v1 = fromInput('=' + v1.value.trim());
      }
      if (NEEDS[k] === 2) {
        if (!v2.value.trim()) return (err.textContent = txt('Bitte beide Werte angeben.')), false;
        rule.v2 = fromInput(v2.value.trim());
      }
      if (k === 'scale') rule.colors = SCALES.find(([x]) => x === scale.value)[2];
      else if (k === 'bar') rule.color = bar.value;
      else rule.style = fmt.value === 'custom' ? { fill: fillIn.value, color: colorIn.value } : CF_STYLES.find(([x]) => x === fmt.value)[2];
      this.structural(() => this.sheet.cf.push(rule));
      fill();
      return false; // stay open to see it in the list
    };
    dialog(
      txt('Bedingte Formatierung'),
      [
        list,
        el('h3', {}, txt('Neue Regel')),
        row(txt('Zellen'), ref),
        row(txt('Regel'), kind),
        rows.v1,
        rows.v2,
        rows.fmt,
        custom,
        rows.scale,
        rows.bar,
        err,
      ],
      [{ label: txt('Fertig') }, { label: txt('Regel hinzufügen'), primary: true, onclick: add }],
      { wide: true, onclose: () => this.viewport.focus({ preventScroll: true }) },
    );
    sync();
  },
};
