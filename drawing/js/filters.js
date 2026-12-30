/**
 * Bild → Anpassungen and Filter: each works on the active layer, only inside the selection when
 * there is one, with a live preview while the dialog is open.
 */
import { txt } from '../../shared/lang.js';
import * as px from './pixels.js';
import { copyCanvas } from './painting.js';
import { dialog, el, row } from '../../tables/js/ui.js';

/** [id, name, params [[key, label, min, max, default, step?]], run(data, w, h, values)] */
export const ADJUSTMENTS = [
  ['brightness', txt('Helligkeit/Kontrast'), [['brightness', txt('Helligkeit'), -100, 100, 0], ['contrast', txt('Kontrast'), -100, 100, 0]],
    (d, w, h, v) => px.brightnessContrast(d, v.brightness, v.contrast)],
  ['hue', txt('Farbton/Sättigung'), [['hue', txt('Farbton'), -180, 180, 0], ['saturation', txt('Sättigung'), -100, 100, 0], ['lightness', txt('Helligkeit'), -100, 100, 0]],
    (d, w, h, v) => px.hueSaturation(d, v.hue, v.saturation, v.lightness)],
  ['levels', txt('Tonwerte'), [['black', txt('Schwarzpunkt'), 0, 254, 0], ['white', txt('Weißpunkt'), 1, 255, 255], ['gamma', 'Gamma', 0.1, 5, 1, 0.05]],
    (d, w, h, v) => px.levels(d, v.black, Math.max(v.black + 1, v.white), v.gamma)],
  ['balance', txt('Farbbalance'), [['r', txt('Rot'), -100, 100, 0], ['g', txt('Grün'), -100, 100, 0], ['b', txt('Blau'), -100, 100, 0]],
    (d, w, h, v) => px.colorBalance(d, v.r, v.g, v.b)],
  ['invert', txt('Umkehren'), [], (d) => px.invert(d)],
  ['gray', txt('Schwarzweiß'), [], (d) => px.grayscale(d)],
  ['sepia', 'Sepia', [], (d) => px.sepia(d)],
  ['threshold', txt('Schwellenwert'), [['t', txt('Schwelle'), 0, 255, 128]], (d, w, h, v) => px.threshold(d, v.t)],
  ['posterize', txt('Tontrennung'), [['steps', txt('Stufen'), 2, 16, 4]], (d, w, h, v) => px.posterize(d, v.steps)],
];

export const FILTERS = [
  ['blur', txt('Weichzeichnen'), [['radius', 'Radius', 1, 60, 4]], (d, w, h, v) => px.blur(d, w, h, v.radius)],
  ['sharpen', txt('Schärfen'), [['amount', txt('Stärke'), 1, 100, 40]], (d, w, h, v) => px.sharpen(d, w, h, v.amount)],
  ['noise', txt('Rauschen'), [['amount', txt('Stärke'), 1, 100, 20], ['mono', txt('Einfarbig'), 0, 1, 1]], (d, w, h, v) => px.noise(d, v.amount, !!v.mono, 7)],
  ['pixelate', txt('Verpixeln'), [['size', txt('Größe'), 2, 100, 10]], (d, w, h, v) => px.pixelate(d, w, h, v.size)],
  ['emboss', txt('Relief'), [], (d, w, h) => px.emboss(d, w, h)],
  ['edges', txt('Kanten finden'), [], (d, w, h) => px.edges(d, w, h)],
  ['vignette', 'Vignette', [['strength', txt('Stärke'), 0, 100, 50]], (d, w, h, v) => px.vignette(d, w, h, v.strength)],
];

export const byId = (id) => [...ADJUSTMENTS, ...FILTERS].find((f) => f[0] === id);

/** Run filter `f` with `values` on the active layer into `target` (a canvas the size of the picture). */
function runInto(ed, f, values, target) {
  const p = ed.painting;
  const layer = p.layer;
  const sel = p.selection;
  const r = sel ? sel.bounds : { x: 0, y: 0, w: p.w, h: p.h };
  const tg = target.getContext('2d');
  tg.globalCompositeOperation = 'copy';
  tg.drawImage(layer.canvas, 0, 0);
  tg.globalCompositeOperation = 'source-over';
  const img = layer.ctx.getImageData(r.x, r.y, r.w, r.h);
  const orig = sel ? new Uint8ClampedArray(img.data) : null;
  f[3](img.data, r.w, r.h, values);
  if (sel) {
    const full = sel.canvas.getContext('2d').getImageData(r.x, r.y, r.w, r.h).data;
    const mask = new Uint8Array(r.w * r.h);
    for (let i = 0; i < mask.length; i++) mask[i] = full[i * 4 + 3];
    px.applyMask(orig, img.data, mask);
  }
  tg.putImageData(img, r.x, r.y);
  return r;
}

/** Apply filter `id`: at once when it has no settings, otherwise in a dialog with a preview. */
export function openFilter(ed, id) {
  const f = byId(id);
  const p = ed.painting;
  const layer = p.layer;
  if (!layer.visible || layer.locked) return ed.toast(layer.locked ? txt('Die Ebene ist gesperrt') : txt('Die Ebene ist ausgeblendet'));
  const values = Object.fromEntries(f[2].map(([k, , , , def]) => [k, def]));
  const apply = () => {
    const before = copyCanvas(layer.canvas);
    const out = copyCanvas(layer.canvas);
    const r = runInto(ed, f, values, out);
    ed.preview = null;
    p.editLayer(layer, f[1], (ctx) => {
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(out, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    }, r);
    void before;
  };
  if (!f[2].length) return apply();

  const preview = () => {
    const c = ed.scratch(p.w, p.h, 'filter');
    runInto(ed, f, values, c);
    ed.preview = c;
    ed.render();
  };
  let timer = 0;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(preview, 60); };
  const controls = f[2].map(([k, label, min, max, def, step = 1]) => {
    if (min === 0 && max === 1 && step === 1) {
      const box = el('input', { type: 'checkbox', checked: !!def, onchange: () => { values[k] = box.checked ? 1 : 0; schedule(); } });
      return row(label, box);
    }
    const num = el('input', { type: 'number', min, max, step, value: def, class: 'num' });
    const range = el('input', { type: 'range', min, max, step, value: def });
    const set = (v) => { values[k] = Math.min(max, Math.max(min, Number(v))); num.value = values[k]; range.value = values[k]; schedule(); };
    range.addEventListener('input', () => set(range.value));
    num.addEventListener('change', () => set(num.value));
    return row(label, el('span', { class: 'slider' }, range, num));
  });
  const previewBox = el('input', { type: 'checkbox', checked: true, onchange: () => { if (previewBox.checked) preview(); else { ed.preview = null; ed.render(); } } });
  let done = false;
  const { dlg } = dialog(f[1], [...controls, row(txt('Vorschau'), previewBox)], [
    { label: txt('Abbrechen') },
    { label: txt('Anwenden'), primary: true, onclick: () => { done = true; clearTimeout(timer); apply(); } },
  ]);
  dlg.classList.add('filter-dlg');
  dlg.addEventListener('close', () => {
    clearTimeout(timer);
    if (!done) { ed.preview = null; ed.render(); }
  });
  preview();
}
