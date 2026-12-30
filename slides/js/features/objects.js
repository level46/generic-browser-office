/**
 * Things to put on a slide besides text and shapes: tables (cells edited in place, rows and
 * columns added and removed), charts (data typed into a small grid), videos and sounds; and the
 * options for pictures (crop, round, frame, shadow, transparency, replace) and shapes (effects).
 */
import { txt, DEC } from '../../../shared/lang.js';
import { H, clone, newChart, newTable, uid } from '../deck.js';
import { prepareImage } from '../editor.js';
import { uploadImage } from '../store.js';
import { dialog, el, row, select as selectEl } from '../../../tables/js/ui.js';

const pct = (v) => Math.round(v * 100);

export const objects = {
  // ---------------------------------------------------------------- tables

  insertTable(rows, cols) {
    const W = this.W;
    const t = newTable(150, 240, W - 300, rows, cols);
    t.h = Math.min(H - 300, rows * 74);
    this.add(t);
    this.startEditing(t.id, null, false, { r: 0, c: 0 });
  },

  /** Row and column changes at the edited cell (or the last cell). */
  tableOp(op) {
    const t = this.el();
    if (t?.type !== 'table') return;
    const cell = this.editingCell ?? { r: t.rows.length - 1, c: t.rows[0].length - 1 };
    this.commitText(false);
    const blank = () => ({ html: '' });
    const ncols = t.rows[0].length;
    this.mutate(() => {
      const rowH = t.h / t.rows.length;
      if (op === 'rowAbove' || op === 'rowBelow') {
        t.rows.splice(cell.r + (op === 'rowBelow' ? 1 : 0), 0, Array.from({ length: ncols }, blank));
        t.h = Math.round(t.h + rowH);
      } else if (op === 'colLeft' || op === 'colRight') {
        const at = cell.c + (op === 'colRight' ? 1 : 0);
        for (const r of t.rows) r.splice(at, 0, blank());
        t.cols.splice(at, 0, 1 / ncols);
      } else if (op === 'delRow' && t.rows.length > 1) {
        t.rows.splice(cell.r, 1);
        t.h = Math.round(t.h - rowH);
      } else if (op === 'delCol' && ncols > 1) {
        for (const r of t.rows) r.splice(cell.c, 1);
        t.cols.splice(cell.c, 1);
      } else if (op === 'header') t.header = !t.header;
      else if (op.startsWith('style:')) t.tstyle = op.slice(6);
      const sum = t.cols.reduce((a, b) => a + b, 0);
      t.cols = t.cols.map((c) => c / sum);
    });
    this.drawSelection();
  },

  /** Tab in a cell: the next one (a new row after the last); Shift+Tab back. */
  tabCell(dir) {
    const t = this.el(this.editing);
    if (!t || !this.editingCell) return;
    const cols = t.rows[0].length;
    let i = this.editingCell.r * cols + this.editingCell.c + dir;
    this.commitText(false);
    if (i >= t.rows.length * cols) {
      t.rows.push(Array.from({ length: cols }, () => ({ html: '' })));
      t.h = Math.round(t.h + t.h / (t.rows.length - 1));
    }
    i = Math.max(0, i);
    this.renderStage();
    this.startEditing(t.id, null, true, { r: Math.floor(i / cols), c: i % cols });
    const node = this.editingNode();
    if (node) {
      const r = document.createRange();
      r.selectNodeContents(node);
      document.getSelection().removeAllRanges();
      document.getSelection().addRange(r);
    }
    this.changed(false);
  },

  // ---------------------------------------------------------------- charts

  insertChart(kind = 'column') {
    const W = this.W;
    const c = newChart(Math.round(W / 2 - 500), 220, 1000, 600, kind);
    this.add(c);
    this.editChart();
  },

  /** The chart's data in a small grid: categories down, series across. */
  editChart() {
    const c = this.el();
    if (c?.type !== 'chart') return;
    const data = clone(c.chart);
    const kind = selectEl({ 'aria-label': txt('Diagrammart') }, [['column', txt('Säulen')], ['bar', txt('Balken')], ['line', txt('Linien')], ['pie', txt('Kreis')], ['doughnut', txt('Ring')]], data.kind);
    const legend = el('input', { type: 'checkbox', checked: data.legend });
    const grid = el('div', { class: 'chart-grid' });
    const draw = () => {
      const cols = data.series.length + 1;
      grid.style.gridTemplateColumns = `repeat(${cols}, minmax(70px, 1fr)) 28px`;
      const cells = [el('span', { class: 'cg-corner' }, '')];
      data.series.forEach((s, k) => {
        const inp = el('input', { value: s.name, 'aria-label': txt`Name der Reihe ${k + 1}` });
        inp.oninput = () => (s.name = inp.value);
        cells.push(inp);
      });
      cells.push(el('button', { type: 'button', class: 'cg-btn', title: txt('Reihe hinzufügen'), onclick: () => {
        if (data.series.length >= 8) return;
        data.series.push({ name: txt`Reihe ${data.series.length + 1}`, values: data.labels.map(() => 0) });
        draw();
      } }, '+'));
      data.labels.forEach((l, i) => {
        const li = el('input', { value: l, 'aria-label': txt`Kategorie ${i + 1}` });
        li.oninput = () => (data.labels[i] = li.value);
        cells.push(li);
        data.series.forEach((s, k) => {
          const v = el('input', { value: String(s.values[i] ?? 0).replace('.', DEC), inputmode: 'decimal', 'aria-label': `${s.name}, ${l}` });
          v.oninput = () => {
            const n = Number(v.value.replace(/\s/g, '').replace(',', '.'));
            s.values[i] = Number.isFinite(n) ? n : 0;
          };
          cells.push(v);
        });
        cells.push(el('button', { type: 'button', class: 'cg-btn', title: txt('Zeile entfernen'), onclick: () => {
          if (data.labels.length < 2) return;
          data.labels.splice(i, 1);
          for (const s of data.series) s.values.splice(i, 1);
          draw();
        } }, '−'));
      });
      grid.replaceChildren(...cells);
    };
    draw();
    const addRow = el('button', { type: 'button', class: 'pill', onclick: () => {
      data.labels.push(txt`Wert ${data.labels.length + 1}`);
      for (const s of data.series) s.values.push(0);
      draw();
    } }, txt('+ Zeile'));
    const delSeries = el('button', { type: 'button', class: 'pill', onclick: () => {
      if (data.series.length > 1) data.series.pop();
      draw();
    } }, txt('− Letzte Reihe'));
    dialog(txt('Diagramm'), [
      row(txt('Art'), kind),
      el('label', { class: 'tdlg-check' }, legend, txt('Legende zeigen')),
      grid,
      el('div', { class: 'cg-actions' }, addRow, delSeries),
      el('p', { class: 'tdlg-hint' }, txt('Kreis- und Ringdiagramme zeigen die erste Reihe. Zahlen mit Komma, z. B. 2,5.')),
    ], [
      { label: txt('Abbrechen') },
      { label: txt('Übernehmen'), primary: true, onclick: () => this.update({ chart: { ...data, kind: kind.value, legend: legend.checked } }) },
    ], { wide: true, onclose: () => this.stage.focus({ preventScroll: true }) });
  },

  // ---------------------------------------------------------------- pictures

  /** Crop, shape, frame, shadow and transparency of the selected picture – shown live. */
  openPictureDialog() {
    const p = this.el();
    if (p?.type !== 'image') return;
    const orig = clone(p);
    this.checkpoint();
    const crop = { l: 0, t: 0, r: 0, b: 0, ...(p.crop ?? {}) };
    const slider = (label, key) => {
      const s = el('input', { type: 'range', min: '0', max: '45', value: String(pct(crop[key])), 'aria-label': label });
      s.oninput = () => {
        // Cropping keeps the picture's scale: the box shrinks with it.
        const before = { ...crop };
        crop[key] = Number(s.value) / 100;
        const fw0 = 1 - before.l - before.r;
        const fh0 = 1 - before.t - before.b;
        const fullW = p.w / fw0;
        const fullH = p.h / fh0;
        p.x = Math.round(p.x + (crop.l - before.l) * fullW);
        p.y = Math.round(p.y + (crop.t - before.t) * fullH);
        p.w = Math.round(fullW * (1 - crop.l - crop.r));
        p.h = Math.round(fullH * (1 - crop.t - crop.b));
        p.crop = { ...crop };
        live();
      };
      return row(label, s);
    };
    const shape = selectEl({ 'aria-label': txt('Form') }, [['', txt('Eckig')], ['24', txt('Abgerundet')], ['circle', txt('Kreis / Oval')]], p.radius === 'circle' ? 'circle' : p.radius ? '24' : '');
    shape.onchange = () => {
      p.radius = shape.value === 'circle' ? 'circle' : shape.value ? 24 : undefined;
      live();
    };
    const fw = selectEl({ 'aria-label': txt('Rahmen') }, [['0', txt('Kein Rahmen')], ['6', txt('Fein')], ['14', txt('Mittel')], ['28', txt('Breit')]], String(p.border?.w ?? 0));
    const fc = el('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(p.border?.color ?? '') ? p.border.color : '#ffffff', 'aria-label': txt('Rahmenfarbe') });
    const frame = () => {
      p.border = Number(fw.value) ? { color: fc.value, w: Number(fw.value) } : undefined;
      live();
    };
    fw.onchange = frame;
    fc.oninput = frame;
    const shadow = el('input', { type: 'checkbox', checked: !!p.shadow });
    shadow.onchange = () => {
      p.shadow = shadow.checked || undefined;
      live();
    };
    const opacity = el('input', { type: 'range', min: '10', max: '100', value: String(pct(p.opacity ?? 1)), 'aria-label': txt('Deckkraft') });
    opacity.oninput = () => {
      p.opacity = Number(opacity.value) >= 100 ? undefined : Number(opacity.value) / 100;
      live();
    };
    const live = () => {
      for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
      this.renderStage();
    };
    const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', hidden: true });
    file.onchange = () => file.files[0] && this.replaceImage(file.files[0], p);
    let ok = false;
    dialog(txt('Bild'), [
      el('h3', {}, txt('Zuschneiden')),
      slider(txt('Links'), 'l'), slider(txt('Oben'), 't'), slider(txt('Rechts'), 'r'), slider(txt('Unten'), 'b'),
      el('h3', {}, txt('Aussehen')),
      row(txt('Form'), shape),
      el('div', { class: 'tdlg-row' }, el('span', {}, txt('Rahmen')), el('span', { class: 'pic-frame' }, fw, fc)),
      row(txt('Deckkraft'), opacity),
      el('label', { class: 'tdlg-check' }, shadow, txt('Schatten')),
      el('button', { type: 'button', class: 'pill', onclick: () => file.click() }, txt('Bild ersetzen …')),
      file,
    ], [
      { label: txt('Zurücksetzen'), onclick: () => {
        for (const k of ['crop', 'radius', 'border', 'shadow', 'opacity']) delete p[k];
        const fw0 = 1 - (orig.crop?.l ?? 0) - (orig.crop?.r ?? 0);
        const fh0 = 1 - (orig.crop?.t ?? 0) - (orig.crop?.b ?? 0);
        p.x = Math.round(orig.x - (orig.crop?.l ?? 0) * (orig.w / fw0));
        p.y = Math.round(orig.y - (orig.crop?.t ?? 0) * (orig.h / fh0));
        p.w = Math.round(orig.w / fw0);
        p.h = Math.round(orig.h / fh0);
        ok = true;
      } },
      { label: txt('Abbrechen') },
      { label: txt('Fertig'), primary: true, onclick: () => (ok = true) },
    ], {
      onclose: () => {
        if (!ok) {
          for (const k of Object.keys(p)) delete p[k];
          Object.assign(p, orig);
          this.undoStack.pop();
        }
        this.renderStage();
        this.renderThumb(this.current);
        if (ok) this.changed(false);
        this.drawSelection();
        this.stage.focus({ preventScroll: true });
      },
    });
  },

  /** A new picture in the same box (keeps its width, adapts the height to the new picture). */
  async replaceImage(file, target = this.el()) {
    if (!target || target.type !== 'image' || !file?.type.startsWith('image/')) return;
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) return;
    this.pending++;
    try {
      const src = await uploadImage(await prepareImage(file, bmp));
      this.mutate(() => {
        target.src = src;
        delete target.crop;
        target.h = Math.round(target.w * (bmp.height / bmp.width));
      });
      this.drawSelection();
    } catch (err) {
      alert(txt`Das Bild konnte nicht gespeichert werden: ${err.message}`);
    } finally {
      this.pending--;
    }
  },

  /** Is this a "Bild hierher ziehen" box? */
  isPicturePlaceholder(e) {
    return e?.type === 'shape' && /Bild hierher|Drag a picture here/.test(e.html || '');
  },

  /** A picture into a placeholder or picture box: it fills the box, cut to its proportions. */
  async placeImageInto(file, target) {
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) return;
    this.pending++;
    try {
      const src = await uploadImage(await prepareImage(file, bmp));
      const box = target.w / target.h;
      const pic = bmp.width / bmp.height;
      const crop = pic > box ? { l: (1 - box / pic) / 2, r: (1 - box / pic) / 2, t: 0, b: 0 } : { t: (1 - pic / box) / 2, b: (1 - pic / box) / 2, l: 0, r: 0 };
      this.mutate(() => {
        const i = this.slide.els.indexOf(target);
        const img = { id: target.id, type: 'image', x: target.x, y: target.y, w: target.w, h: target.h, src, ...(crop.l || crop.t ? { crop } : {}), ...(target.anim ? { anim: target.anim } : {}), ...(target.group ? { group: target.group } : {}) };
        if (target.geom === 'roundRect') img.radius = 24;
        if (target.geom === 'ellipse') img.radius = 'circle';
        if (i >= 0) this.slide.els[i] = img;
        this.selected = img.id;
        this.multi.clear();
      });
      this.drawSelection();
    } catch (err) {
      alert(txt`Das Bild konnte nicht gespeichert werden: ${err.message}`);
    } finally {
      this.pending--;
    }
  },

  // ---------------------------------------------------------------- shape effects

  setEffect(kind, value) {
    if (kind === 'shadow') return this.update({ shadow: value || undefined });
    if (kind === 'opacity') return this.update({ opacity: value >= 1 ? undefined : value });
    if (kind === 'radius') return this.update({ radius: value });
  },

  // ---------------------------------------------------------------- videos and sounds

  async addMedia(files) {
    for (const file of files) {
      const audio = file.type.startsWith('audio/');
      if (!audio && !file.type.startsWith('video/')) continue;
      let w = 960;
      let h = 540;
      if (!audio) {
        // The video's own proportions.
        const dims = await videoSize(file).catch(() => null);
        if (dims) {
          const k = Math.min(1, (this.W * 0.7) / dims.w, (H * 0.7) / dims.h);
          w = Math.round(dims.w * k);
          h = Math.round(dims.h * k);
        }
      } else {
        w = 150;
        h = 150;
      }
      const m = { id: uid(), type: 'media', media: audio ? 'audio' : 'video', x: Math.round((this.W - w) / 2), y: Math.round((H - h) / 2), w, h, src: '' };
      this.add(m);
      this.pending++;
      this.onSaved(txt`„${file.name}“ wird hinzugefügt …`);
      try {
        m.src = await uploadImage(file);
        this.onSaved(txt('Hinzugefügt'));
      } catch (err) {
        this.slide.els = this.slide.els.filter((e) => e !== m);
        alert(txt`„${file.name}“ konnte nicht gespeichert werden: ${err.message}`);
      } finally {
        this.pending--;
        this.renderStage();
        this.renderThumb(this.current);
        this.changed(false);
      }
    }
  },

  openMediaDialog() {
    const m = this.el();
    if (m?.type !== 'media') return;
    const auto = el('input', { type: 'checkbox', checked: !!m.autoplay });
    const loop = el('input', { type: 'checkbox', checked: !!m.loop });
    dialog(m.media === 'audio' ? txt('Ton') : 'Video', [
      el('label', { class: 'tdlg-check' }, auto, txt('Beim Vorführen von selbst starten')),
      el('label', { class: 'tdlg-check' }, loop, txt('Wiederholen')),
      el('p', { class: 'tdlg-hint' }, txt('Beim Vorführen gibt es Knöpfe zum Abspielen. In PowerPoint-Dateien ist die Datei mit drin.')),
    ], [
      { label: txt('Abbrechen') },
      { label: txt('Übernehmen'), primary: true, onclick: () => this.update({ autoplay: auto.checked || undefined, loop: loop.checked || undefined }) },
    ]);
  },
};

function videoSize(file) {
  return new Promise((res, rej) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.preload = 'metadata';
    v.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      v.videoWidth ? res({ w: v.videoWidth, h: v.videoHeight }) : rej(new Error('no size'));
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      rej(new Error('no video'));
    };
    v.src = url;
  });
}
