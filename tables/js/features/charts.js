/**
 * Charts on a sheet (sheet.charts): columns, bars, lines and pie, drawn as SVG over the grid from a
 * range of cells, updated as the cells change. Drag the title bar to move, the corner to resize.
 * Colours: the validated categorical palette (fixed order, light and dark steps).
 */
import { txt, txh, LOCALE, PCT } from '../../../shared/lang.js';
import { FError } from '../engine/formula.js';
import { parseRange, rangeText } from '../engine/workbook.js';
import { formatValue } from '../io.js';
import { dialog, el, row, select } from '../ui.js';

const LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const TYPES = [['col', txt('Säulen')], ['bar', txt('Balken')], ['line', txt('Linien')], ['pie', txt('Kreis')]];
const isDark = () => document.documentElement.dataset.theme === 'dark';
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const fmtNum = (n) => (Math.abs(n) >= 1e6 ? (n / 1e6).toLocaleString(LOCALE, { maximumFractionDigits: 1 }) + txt(' Mio.') : n.toLocaleString(LOCALE, { maximumFractionDigits: 2 }));

/** Nice axis steps: 0, 50, 100, … */
function ticks(min, max) {
  if (min === max) max = min + 1;
  const raw = (max - min) / 5;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out = [];
  for (let v = lo; v <= hi + step / 2; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

export const charts = {
  /** The data of a chart: categories, series [{ name, values }], number format. */
  chartData(chart) {
    const rc = parseRange(chart.ref);
    if (!rc) return null;
    const sheet = this.sheet;
    const r2 = Math.min(rc.r2, Math.max(rc.r1, sheet.maxRow));
    const c2 = Math.min(rc.c2, Math.max(rc.c1, sheet.maxCol));
    const grid = [];
    for (let r = rc.r1; r <= Math.min(r2, rc.r1 + 500); r++) {
      const line = [];
      for (let c = rc.c1; c <= Math.min(c2, rc.c1 + 50); c++) {
        if (this.isRowHidden(r) || sheet.hiddenCols.has(c)) continue; // like Excel: hidden cells are left out
        const v = this.wb.getValue(this.si, r, c);
        line.push({ v: v instanceof FError ? null : v, t: v === null ? '' : formatValue(v, sheet.get(r, c)?.fmt), fmt: sheet.get(r, c)?.fmt });
      }
      if (line.length) grid.push(line);
    }
    if (!grid.length) return null;
    let m = grid;
    if (chart.byRow) m = m[0].map((_, c) => m.map((row) => row[c]));
    const isText = (x) => x && typeof x.v === 'string' && x.v !== '';
    const headRow = m[0].slice(1).some(isText) || (m.length > 1 && m[0].every((x) => !x || x.v === null || isText(x)) && m[0].some(isText));
    const firstCol = m.slice(headRow ? 1 : 0).some((row) => isText(row[0]) || (row[0]?.fmt && /[dmy]/i.test(row[0].fmt)));
    const body = m.slice(headRow ? 1 : 0);
    const categories = body.map((row, i) => (firstCol ? row[0]?.t ?? '' : String(i + 1)));
    const series = [];
    for (let j = firstCol ? 1 : 0; j < (m[0]?.length ?? 0); j++) {
      const values = body.map((row) => (typeof row[j]?.v === 'number' ? row[j].v : null));
      if (values.every((v) => v === null)) continue;
      series.push({ name: headRow ? m[0][j]?.t || txt`Reihe ${series.length + 1}` : txt`Reihe ${series.length + 1}`, values, fmt: body.find((row) => row[j]?.fmt)?.[j]?.fmt });
    }
    return { categories, series };
  },

  /** Draw all charts of the current sheet. */
  renderCharts() {
    this.chartsDirty = false;
    let layer = this.chartLayer;
    if (!layer) {
      layer = this.chartLayer = el('div', { id: 'charts' });
      this.cellsEl.appendChild(layer);
      this.bindCharts(layer);
    }
    const key = (ch) => JSON.stringify(ch);
    const keep = new Map([...layer.children].map((n) => [n.dataset.id, n]));
    const ids = new Set();
    for (const chart of this.sheet.charts) {
      const id = String(chart.id);
      ids.add(id);
      let node = keep.get(id);
      const sig = key(chart) + '|' + this.wb.gen + '|' + isDark() + '|' + this.si;
      if (node && node.dataset.sig === sig) continue;
      const html = this.chartHtml(chart);
      if (!node) {
        node = el('div', { class: 'chart', 'data-id': id });
        layer.appendChild(node);
      }
      node.dataset.sig = sig;
      node.className = 'chart' + (this.selectedChart === chart.id ? ' sel' : '');
      Object.assign(node.style, { left: chart.x + 'px', top: chart.y + 'px', width: chart.w + 'px', height: chart.h + 'px' });
      node.innerHTML = html;
    }
    for (const [id, node] of keep) if (!ids.has(id)) node.remove();
    for (const node of layer.children) node.classList.toggle('sel', String(this.selectedChart) === node.dataset.id);
  },

  chartHtml(chart) {
    const data = this.chartData(chart);
    const title = chart.title ? `<div class="ch-title">${esc(chart.title)}</div>` : '<div class="ch-title ch-empty"></div>';
    const handle = txh('<div class="ch-resize" title="Größe ändern"></div>');
    if (!data || !data.series.length) return title + txh('<div class="ch-none">Keine Zahlen im Bereich ') + esc(chart.ref) + '</div>' + handle;
    const palette = isDark() ? DARK : LIGHT;
    const w = chart.w;
    const h = chart.h - 30;
    let svg;
    let legend = '';
    if (chart.type === 'pie') {
      svg = this.pieSvg(data, w, h, palette);
    } else {
      const series = data.series.slice(0, 8); // more series than colours: only the first eight
      svg = this.axisSvg(chart.type, data.categories, series, w, h - (series.length > 1 ? 22 : 0), palette);
      if (series.length > 1)
        legend = '<div class="ch-legend">' + series.map((s, i) => `<span><i style="background:${palette[i]}"></i>${esc(s.name)}</span>`).join('') + (data.series.length > 8 ? txh('<span>… (nur 8 Reihen)</span>') : '') + '</div>';
    }
    return title + svg + legend + handle;
  },

  axisSvg(type, cats, series, w, h, palette) {
    const all = series.flatMap((s) => s.values).filter((v) => v !== null);
    const t = ticks(Math.min(0, ...all), Math.max(0, ...all));
    const lo = t[0];
    const hi = t[t.length - 1];
    const horizontal = type === 'bar';
    const fmt = (v) => (series[0].fmt ? formatValue(v, series[0].fmt) : fmtNum(v));
    const labelW = horizontal ? Math.min(120, Math.max(30, ...cats.map((c) => c.length * 6.5))) : Math.max(28, ...t.map((v) => fmt(v).length * 6.5));
    const pad = { l: labelW + 8, r: horizontal ? Math.max(12, fmt(hi).length * 3.4 + 4) : 12, t: 8, b: horizontal ? 22 : 26 };
    const pw = Math.max(10, w - pad.l - pad.r);
    const ph = Math.max(10, h - pad.t - pad.b);
    const n = cats.length;
    let out = `<svg class="ch-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">`;
    const val = (v) => (horizontal ? pad.l + ((v - lo) / (hi - lo)) * pw : pad.t + ph - ((v - lo) / (hi - lo)) * ph);
    // Grid and value labels
    for (const v of t) {
      const p = val(v);
      if (horizontal) out += `<line class="ch-grid${v === 0 ? ' base' : ''}" x1="${p}" x2="${p}" y1="${pad.t}" y2="${pad.t + ph}"/><text class="ch-tick" x="${p}" y="${h - 6}" text-anchor="middle">${esc(fmt(v))}</text>`;
      else out += `<line class="ch-grid${v === 0 ? ' base' : ''}" x1="${pad.l}" x2="${pad.l + pw}" y1="${p}" y2="${p}"/><text class="ch-tick" x="${pad.l - 6}" y="${p + 4}" text-anchor="end">${esc(fmt(v))}</text>`;
    }
    const band = (horizontal ? ph : pw) / Math.max(1, n);
    const everyLabel = Math.max(1, Math.ceil((horizontal ? 16 : 60) / band));
    cats.forEach((c, i) => {
      if (i % everyLabel) return;
      const p = (horizontal ? pad.t : pad.l) + band * (i + 0.5);
      const text = c.length > 14 ? c.slice(0, 13) + '…' : c;
      if (horizontal) out += `<text class="ch-tick" x="${pad.l - 6}" y="${p + 4}" text-anchor="end">${esc(text)}</text>`;
      else out += `<text class="ch-tick" x="${p}" y="${h - 8}" text-anchor="middle">${esc(text)}</text>`;
    });
    const zero = val(Math.max(lo, Math.min(0, hi)));
    if (type === 'line') {
      series.forEach((s, j) => {
        const pts = s.values.map((v, i) => (v === null ? null : [pad.l + band * (i + 0.5), val(v)]));
        let d = '';
        let pen = false;
        for (const p of pts) {
          if (!p) { pen = false; continue; }
          d += (pen ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
          pen = true;
        }
        out += `<path d="${d}" fill="none" stroke="${palette[j]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
        pts.forEach((p, i) => {
          if (!p) return;
          if (n <= 40) out += `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="${palette[j]}" stroke="var(--ch-surface)" stroke-width="2"/>`;
          out += `<circle class="ch-hit" cx="${p[0]}" cy="${p[1]}" r="10" data-tip="${esc(`${s.name} · ${cats[i]}: ${fmt(s.values[i])}`)}"/>`;
        });
      });
    } else {
      const k = series.length;
      const inner = band * 0.72;
      const bw = Math.max(1, inner / k - (k > 1 ? 2 : 0)); // 2px gap between neighbouring bars
      series.forEach((s, j) => {
        s.values.forEach((v, i) => {
          if (v === null) return;
          const start = (horizontal ? pad.t : pad.l) + band * i + (band - inner) / 2 + j * (bw + (k > 1 ? 2 : 0));
          const p = val(v);
          const len = Math.abs(p - zero);
          const r = Math.min(4, bw / 2, len); // rounded end, square at the baseline
          const tip = esc(`${k > 1 ? s.name + ' · ' : ''}${cats[i]}: ${fmt(v)}`);
          let d;
          if (horizontal) {
            const x0 = zero;
            const dir = p >= x0 ? 1 : -1;
            const x1 = p;
            d = `M${x0} ${start}H${x1 - dir * r}Q${x1} ${start} ${x1} ${start + r}V${start + bw - r}Q${x1} ${start + bw} ${x1 - dir * r} ${start + bw}H${x0}Z`;
            out += `<path d="${d}" fill="${palette[j]}"/><rect class="ch-hit" x="${Math.min(x0, x1)}" y="${start - 2}" width="${Math.max(len, 6)}" height="${bw + 4}" data-tip="${tip}"/>`;
          } else {
            const y0 = zero;
            const dir = p <= y0 ? 1 : -1; // 1 = up
            const y1 = p;
            d = `M${start} ${y0}V${y1 + dir * r}Q${start} ${y1} ${start + r} ${y1}H${start + bw - r}Q${start + bw} ${y1} ${start + bw} ${y1 + dir * r}V${y0}Z`;
            out += `<path d="${d}" fill="${palette[j]}"/><rect class="ch-hit" x="${start - 2}" y="${Math.min(y0, y1)}" width="${bw + 4}" height="${Math.max(len, 6)}" data-tip="${tip}"/>`;
          }
        });
      });
    }
    return out + '</svg>';
  },

  pieSvg(data, w, h, palette) {
    const s = data.series[0];
    let items = data.categories.map((c, i) => ({ name: c, v: s.values[i] })).filter((x) => x.v !== null && x.v > 0);
    if (items.length > 8) {
      // A ninth colour would be guesswork: the rest goes into "Andere".
      const rest = items.slice(7).reduce((a, b) => a + b.v, 0);
      items = [...items.slice(0, 7), { name: txt('Andere'), v: rest }];
    }
    const total = items.reduce((a, b) => a + b.v, 0);
    if (!total) return txh('<div class="ch-none">Keine positiven Werte</div>');
    const fmt = (v) => (s.fmt ? formatValue(v, s.fmt) : fmtNum(v));
    const legendW = Math.min(180, w * 0.45);
    const R = Math.max(10, Math.min((w - legendW) / 2, h / 2) - 10);
    const cx = R + 10;
    const cy = h / 2;
    let out = `<svg class="ch-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">`;
    let a = -Math.PI / 2;
    items.forEach((it, i) => {
      const frac = it.v / total;
      const b = a + frac * Math.PI * 2;
      const tip = esc(`${it.name}: ${fmt(it.v)} (${(frac * 100).toLocaleString(LOCALE, { maximumFractionDigits: 1 })}${PCT})`);
      if (items.length === 1) out += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="${palette[i]}" data-tip="${tip}" class="ch-slice"/>`;
      else {
        const large = b - a > Math.PI ? 1 : 0;
        const p = (ang) => `${(cx + R * Math.cos(ang)).toFixed(2)} ${(cy + R * Math.sin(ang)).toFixed(2)}`;
        out += `<path class="ch-slice" d="M${cx} ${cy}L${p(a)}A${R} ${R} 0 ${large} 1 ${p(b)}Z" fill="${palette[i]}" stroke="var(--ch-surface)" stroke-width="2" data-tip="${tip}"/>`;
      }
      const y = cy - (items.length * 18) / 2 + i * 18 + 12;
      out += `<rect x="${cx + R + 16}" y="${y - 9}" width="10" height="10" rx="2" fill="${palette[i]}"/><text class="ch-leg" x="${cx + R + 32}" y="${y}">${esc(it.name.length > 18 ? it.name.slice(0, 17) + '…' : it.name)} · ${(frac * 100).toLocaleString(LOCALE, { maximumFractionDigits: 0 })}${PCT}</text>`;
      a = b;
    });
    return out + '</svg>';
  },

  chartAt(node) {
    return this.sheet.charts.find((c) => String(c.id) === node?.dataset.id);
  },

  /** Moving, resizing, selecting, tooltips and the menu of charts. */
  bindCharts(layer) {
    const tip = el('div', { id: 'charttip', role: 'tooltip' });
    document.body.appendChild(tip);
    layer.addEventListener('mousemove', (e) => {
      const t = e.target.closest('[data-tip]');
      if (!t) return void (tip.style.display = 'none');
      tip.textContent = t.dataset.tip;
      tip.style.display = 'block';
      tip.style.left = Math.min(e.clientX + 12, window.innerWidth - tip.offsetWidth - 4) + 'px';
      tip.style.top = e.clientY - 34 + 'px';
    });
    layer.addEventListener('mouseleave', () => (tip.style.display = 'none'));
    layer.addEventListener('pointerdown', (e) => {
      const node = e.target.closest('.chart');
      const chart = this.chartAt(node);
      if (!chart || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.commitEdit();
      this.selectedChart = chart.id;
      this.viewport.focus({ preventScroll: true });
      this.renderCharts();
      const resize = e.target.classList.contains('ch-resize');
      const start = { x: e.clientX, y: e.clientY, cx: chart.x, cy: chart.y, w: chart.w, h: chart.h };
      let moved = false;
      const move = (ev) => {
        const dx = ev.clientX - start.x;
        const dy = ev.clientY - start.y;
        if (!moved && Math.hypot(dx, dy) < 3) return;
        moved = true;
        if (resize) {
          node.style.width = Math.max(220, start.w + dx) + 'px';
          node.style.height = Math.max(160, start.h + dy) + 'px';
        } else {
          node.style.left = Math.max(0, start.cx + dx) + 'px';
          node.style.top = Math.max(0, start.cy + dy) + 'px';
        }
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        if (!moved) return;
        const next = { x: parseFloat(node.style.left), y: parseFloat(node.style.top), w: parseFloat(node.style.width), h: parseFloat(node.style.height) };
        this.structural(() => Object.assign(chart, next));
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    layer.addEventListener('dblclick', (e) => {
      const chart = this.chartAt(e.target.closest('.chart'));
      if (chart) this.openChartDialog(chart);
    });
    layer.addEventListener('contextmenu', (e) => {
      const chart = this.chartAt(e.target.closest('.chart'));
      if (!chart) return;
      e.preventDefault();
      e.stopPropagation();
      this.selectedChart = chart.id;
      this.renderCharts();
      this.showMenu(e, [[txt('Diagramm bearbeiten …'), () => this.openChartDialog(chart)], [txt('Diagramm löschen'), () => this.deleteChart(chart.id)]]);
    });
    window.addEventListener('pointerdown', (e) => {
      if (this.selectedChart !== null && !e.target.closest?.('.chart') && !e.target.closest?.('#ctxmenu')) {
        this.selectedChart = null;
        this.renderCharts();
      }
    }, true);
  },

  selectedChart: null,

  deleteChart(id) {
    this.structural(() => (this.sheet.charts = this.sheet.charts.filter((c) => c.id !== id)));
    this.selectedChart = null;
  },

  /** New chart from the selection (or the data around the active cell), or change an existing one. */
  openChartDialog(chart) {
    this.commitEdit();
    const sel = this.clampSel();
    const rc = chart ? parseRange(chart.ref) : sel.r1 !== sel.r2 || sel.c1 !== sel.c2 ? sel : this.currentRegion(this.anchor.r, this.anchor.c);
    const ref = el('input', { value: chart?.ref ?? rangeText(rc), spellcheck: 'false' });
    const type = select({}, TYPES, chart?.type ?? 'col');
    const title = el('input', { value: chart?.title ?? '', placeholder: txt('z. B. Ausgaben pro Monat'), maxlength: 100 });
    const byRow = el('input', { type: 'checkbox', checked: !!chart?.byRow });
    const err = el('p', { class: 'home-error', role: 'alert' });
    const save = () => {
      const r = parseRange(ref.value);
      if (!r) return (err.textContent = txt('Bitte einen Bereich wie A1:C13 angeben.')), false;
      const props = { ref: rangeText(r), type: type.value, title: title.value.trim(), byRow: byRow.checked || undefined };
      const probe = this.chartData(props);
      if (!probe?.series.length) return (err.textContent = txt('In diesem Bereich stehen keine Zahlen.')), false;
      this.structural(() => {
        if (chart) Object.assign(chart, props);
        else {
          // Put it right of the data, at the top of the visible area.
          // Right of the data if it fits on screen there, otherwise as far right as it fits.
          const vp = this.viewport;
          const w = Math.min(440, Math.max(260, vp.clientWidth - 90));
          const right = vp.scrollLeft + vp.clientWidth - 52 - w - 16;
          const x = Math.max(vp.scrollLeft + 8, Math.min(this.colLeft[Math.min(r.c1 + (r.c2 - r.c1) + 1, this.colCount - 1)] + 16, right));
          const y = Math.max(this.rowTop(r.r1), vp.scrollTop + 8);
          const id = Math.max(0, ...this.sheet.charts.map((c) => Number(c.id) || 0)) + 1;
          this.sheet.charts.push({ id, ...props, x, y, w, h: 280 });
          this.selectedChart = id;
        }
      });
    };
    const actions = [{ label: txt('Abbrechen') }, { label: chart ? txt('Übernehmen') : txt('Einfügen'), primary: true, onclick: save }];
    if (chart) actions.unshift({ label: txt('Löschen'), onclick: () => this.deleteChart(chart.id) });
    dialog(
      chart ? txt('Diagramm') : txt('Diagramm einfügen'),
      [
        row(txt('Daten'), ref),
        row(txt('Art'), type),
        row(txt('Titel'), title),
        el('label', { class: 'tdlg-check' }, byRow, txt(' Reihen in Zeilen statt in Spalten')),
        el('p', { class: 'tdlg-hint' }, txt('Die erste Spalte gibt die Beschriftungen, die erste Zeile die Namen der Reihen. Das Diagramm ändert sich mit den Zahlen.')),
        err,
      ],
      actions,
      { onclose: () => this.viewport.focus({ preventScroll: true }) },
    );
  },
};
