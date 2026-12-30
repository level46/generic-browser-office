/**
 * The editor around the picture: tool column, tool settings bar, colours, layers, history, the
 * menus, keyboard shortcuts, clipboard and dropping pictures. main.js loads and saves.
 */
import { txt, PCT } from '../../shared/lang.js';
import { BLENDS, hexToRgb, rgbToHex } from './pixels.js';
import { attachTooltips } from '../../shared/tooltip.js';
import { Layer, Painting, clipRect, copyCanvas, makeCanvas, MAX_SIDE } from './painting.js';
import { TOOLS, toolById } from './tools.js';
import { View } from './view.js';
import { Transform } from './transform.js';
import { ADJUSTMENTS, FILTERS, openFilter } from './filters.js';
import { dialog, el, row, select } from '../../tables/js/ui.js';
import { FONTS } from '../../tables/js/fonts.js';

const $ = (id) => document.getElementById(id);
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : txt('Strg+');

const SETTINGS_KEY = 'gbof.drawing';
const DEFAULTS = {
  tool: 'brush', color: '#000000', color2: '#ffffff', size: 12, hardness: 80, opacity: 100, flow: 100, spacing: 12,
  pressure: true, symmetry: 'none', radial: 6, strength: 60, tolerance: 32, contiguous: true, sampleAll: false,
  gradientType: 'linear', gradientColors: 'two', shapeMode: 'stroke', radius: 0, shapeKind: 'star', points: 5, arrow: false,
  font: FONTS.Arial, fontSize: 48, bold: false, italic: false, align: 'left', selectMode: 'replace', grid: true,
  recent: [],
};
const PALETTE = [
  '#000000', '#444444', '#888888', '#bbbbbb', '#ffffff', '#7f1d1d', '#d71921', '#f97316', '#facc15', '#a3e635',
  '#16a34a', '#14b8a6', '#0ea5e9', '#2563eb', '#4f46e5', '#9333ea', '#db2777', '#f9a8d4', '#fde68a', '#92400e',
];

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
}

export function createEditor(hooks) {
  const settings = loadSettings();
  const scratchPool = new Map();
  let toastTimer = 0;
  let saveSettingsTimer = 0;

  const ed = {
    painting: null,
    view: null,
    settings,
    tool: toolById(settings.tool) || toolById('brush'),
    preview: null,
    transform: null,
    cropRect: null,
    cloneSource: null,
    moveOffset: null,
    clipboard: null,

    /** A reusable canvas of the given size (one per name). */
    scratch(w, h, name = 'scratch') {
      const key = `${name}`;
      let c = scratchPool.get(key);
      if (!c || c.width !== w || c.height !== h) {
        c = makeCanvas(w, h);
        scratchPool.set(key, c);
      }
      return c;
    },
    flat() { return ed.painting.flatten(); },
    render() { ed.view.render(); },
    toast(msg) {
      const t = $('toast');
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
    },
    fit() { ed.view.fit(); },
    setColor(hex, second = false) {
      settings[second ? 'color2' : 'color'] = hex;
      if (!second) remember(hex);
      renderColors();
      saveSettings();
    },
    askText,
    cancelTool() { ed.tool.cancel?.(ed); ed.preview = null; ed.render(); },

    pointerDown(p) {
      if (ed.transform) {
        ed.transform.down(p);
        return;
      }
      ed.tool.down(ed, p);
    },
    pointerMove(p) {
      if (ed.transform) return ed.transform.move(p);
      ed.tool.move(ed, p);
    },
    pointerUp(p) {
      if (ed.transform) return ed.transform.up(p);
      ed.tool.up(ed, p);
    },
    hover(p) {
      if (ed.transform) ed.view.canvas.style.cursor = ed.transform.cursorAt(p);
    },
    doubleClick() {
      if (ed.tool.id === 'crop') ed.tool.apply(ed);
      else if (ed.transform) applyTransform();
    },
    updateCursor,
    onZoom(z) { $('zoom-label').textContent = `${Math.round(z * 100)}${PCT}`; },
    onTransform: renderTransformBar,
  };
  ed.view = new View($('stage'), ed);

  function saveSettings() {
    clearTimeout(saveSettingsTimer);
    saveSettingsTimer = setTimeout(() => {
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings })); } catch { /* full or private */ }
    }, 300);
  }
  function remember(hex) {
    settings.recent = [hex, ...settings.recent.filter((c) => c !== hex)].slice(0, 10);
  }

  // ---------------------------------------------------------------- picture

  /** Something is under way that a reload would throw away: a stroke, a selection, a transform, a filter. */
  ed.busy = () => !!(ed.view.pressed?.() || ed.transform || ed.preview || ed.cropRect || ed.painting?.selection);

  /** Apply what is being transformed, before the picture is left. */
  ed.finish = () => applyTransform();

  let unlisten = null;
  /** keepView: show the new picture where the old one was, when it has the same size. */
  ed.setPainting = (p, { keepView = false } = {}) => {
    const old = ed.painting;
    const view = keepView && old && old.w === p.w && old.h === p.h ? { zoom: ed.view.zoom, ox: ed.view.ox, oy: ed.view.oy } : null;
    unlisten?.();
    ed.transform = null;
    ed.preview = null;
    ed.cropRect = null;
    ed.cloneSource = null;
    ed.painting = p;
    unlisten = p.on((what) => {
      if (what === 'selection' || what === 'size') ed.view.selectionChanged();
      if (what !== 'history' && what !== 'selection') ed.view.invalidate();
      if (what === 'size') ed.view.invalidate();
      if (what === 'layers' || what === 'size' || what === 'pixels') renderLayers();
      if (what === 'history') { renderHistory(); hooks.changed?.(); }
      updateButtons();
    });
    ed.view.selectionChanged();
    ed.view.invalidate();
    if (view) Object.assign(ed.view, view);
    else requestAnimationFrame(() => ed.view.fit());
    renderLayers();
    renderHistory();
    updateButtons();
  };

  // ---------------------------------------------------------------- tools

  function renderTools() {
    $('tools').replaceChildren(...TOOLS.map((t) => el('button', {
      type: 'button', class: 'tool' + (t === ed.tool ? ' on' : ''), 'data-tool': t.id,
      'data-tip': t.name, 'data-key': t.key ? t.key.toUpperCase() : null, 'aria-label': t.name, 'aria-pressed': String(t === ed.tool),
      onclick: () => pickTool(t),
    }, svg(t.icon))));
  }
  function pickTool(t) {
    if (ed.transform) applyTransform();
    ed.tool.cancel?.(ed);
    ed.tool = t;
    settings.tool = t.id;
    saveSettings();
    renderTools();
    renderOptions();
    updateCursor();
    ed.render();
  }
  function updateCursor() {
    const c = ed.tool.cursor;
    ed.view.canvas.style.cursor = c === 'brush' ? 'none' : c === 'grab' ? 'grab' : c || 'default';
    if (c === 'brush' && ed.settings.size * ed.view.zoom < 6) ed.view.canvas.style.cursor = 'crosshair';
  }

  // ---------------------------------------------------------------- tool settings bar

  const num = (key, label, min, max, step = 1, suffix = '') => {
    const input = el('input', { type: 'number', min, max, step, value: settings[key], class: 'num', 'aria-label': label });
    const range = el('input', { type: 'range', min, max, step, value: settings[key], 'aria-label': label });
    const set = (v) => {
      settings[key] = Math.min(max, Math.max(min, Number(v) || min));
      input.value = settings[key];
      range.value = settings[key];
      saveSettings();
      updateCursor();
      ed.render();
    };
    input.addEventListener('change', () => set(input.value));
    range.addEventListener('input', () => set(range.value));
    return el('label', { class: 'opt', 'data-opt': key }, el('span', {}, label), range, input, suffix ? el('span', { class: 'unit' }, suffix) : null);
  };
  const check = (key, label) => {
    const box = el('input', { type: 'checkbox', checked: settings[key], onchange: () => { settings[key] = box.checked; saveSettings(); ed.render(); } });
    return el('label', { class: 'opt check' }, box, el('span', {}, label));
  };
  const choice = (key, label, options) => {
    const s = select({ 'aria-label': label, onchange: () => { settings[key] = s.value; saveSettings(); renderOptions(); ed.render(); } }, options, settings[key]);
    return el('label', { class: 'opt' }, label ? el('span', {}, label) : null, s);
  };
  const OPTIONS = {
    size: () => num('size', txt('Größe'), 1, 500, 1, 'px'),
    hardness: () => num('hardness', txt('Härte'), 0, 100, 1, '%'),
    opacity: () => num('opacity', txt('Deckkraft'), 1, 100, 1, '%'),
    flow: () => num('flow', txt('Fluss'), 1, 100, 1, '%'),
    strength: () => num('strength', txt('Stärke'), 1, 100, 1, '%'),
    tolerance: () => num('tolerance', txt('Toleranz'), 0, 255),
    radius: () => num('radius', txt('Ecken'), 0, 500, 1, 'px'),
    fontSize: () => num('fontSize', txt('Größe'), 4, 600, 1, 'px'),
    pressure: () => check('pressure', txt('Stiftdruck')),
    contiguous: () => check('contiguous', txt('Zusammenhängend')),
    sampleAll: () => check('sampleAll', txt('Alle Ebenen')),
    arrow: () => check('arrow', txt('Pfeilspitze')),
    bold: () => check('bold', txt('Fett')),
    italic: () => check('italic', txt('Kursiv')),
    symmetry: () => {
      const parts = [choice('symmetry', txt('Symmetrie'), [['none', txt('Aus')], ['x', txt('Links ↔ rechts')], ['y', txt('Oben ↕ unten')], ['xy', txt('Beide Achsen')], ['radial', txt('Kaleidoskop')]])];
      if (settings.symmetry === 'radial') parts.push(num('radial', txt('Teile§drawing'), 2, 24));
      return parts;
    },
    gradientType: () => choice('gradientType', txt('Art'), [['linear', 'Linear'], ['radial', txt('Kreisförmig')]]),
    gradientColors: () => choice('gradientColors', txt('Farben'), [['two', txt('Vorder- → Hintergrundfarbe')], ['fade', txt('Vordergrundfarbe → durchsichtig')]]),
    shapeMode: () => choice('shapeMode', txt('Malen'), [['stroke', txt('Kontur')], ['fill', txt('Fläche')], ['both', txt('Fläche + Kontur')]]),
    shapeKind: () => {
      const parts = [choice('shapeKind', txt('Form'), [['star', txt('Stern')], ['polygon', txt('Vieleck')], ['heart', txt('Herz')], ['arrow', txt('Pfeil')], ['bubble', txt('Sprechblase')]])];
      if (settings.shapeKind === 'star' || settings.shapeKind === 'polygon') parts.push(num('points', txt('Ecken'), 3, 24));
      return parts;
    },
    font: () => choice('font', txt('Schrift'), Object.entries(FONTS).map(([name, css]) => [css, name])),
    align: () => choice('align', '', [['left', txt('Linksbündig')], ['center', txt('Zentriert')], ['right', txt('Rechtsbündig')]]),
    selectMode: () => {
      const box = el('span', { class: 'seg', role: 'radiogroup', 'aria-label': txt('Auswahl') });
      for (const [v, label, title] of [['replace', '▢', txt('Neue Auswahl')], ['add', '＋', txt('Hinzufügen (Umschalt)')], ['subtract', '−', txt('Abziehen (Alt)')], ['intersect', '∩', txt('Schnittmenge')]]) {
        box.append(el('button', { type: 'button', class: settings.selectMode === v ? 'on' : '', title, 'aria-label': title, 'aria-pressed': String(settings.selectMode === v), onclick: () => { settings.selectMode = v; saveSettings(); renderOptions(); } }, label));
      }
      return el('span', { class: 'opt' }, el('span', {}, txt('Auswahl')), box);
    },
    cropApply: () => [
      el('span', { class: 'hint' }, txt('Rahmen aufziehen, dann zuschneiden')),
      el('button', { type: 'button', onclick: () => ed.tool.cancel(ed) }, txt('Abbrechen')),
      el('button', { type: 'button', class: 'primary', onclick: () => ed.tool.apply(ed) }, txt('Zuschneiden')),
    ],
    cloneHint: () => [
      el('span', { class: 'hint' }, txt`${isMac ? '⌥' : 'Alt'}-Klick setzt die Quelle`),
      el('button', { type: 'button', onclick: () => { ed.cloneSource = null; ed.toast(txt('Tippe auf die Stelle, die kopiert werden soll')); } }, txt('Neue Quelle')),
    ],
  };
  function renderOptions() {
    if (ed.transform) return renderTransformBar(ed.transform);
    const bar = $('optbar');
    const items = [el('span', { class: 'opt-name' }, ed.tool.name)];
    for (const key of ed.tool.options) items.push(...[OPTIONS[key]?.()].flat().filter(Boolean));
    if (!ed.tool.options.length) items.push(el('span', { class: 'hint' }, ed.tool.id === 'move' ? txt('Ziehen verschiebt die Ebene oder die Auswahl · Pfeiltasten: 1 px') : ed.tool.id === 'hand' ? txt('Ziehen verschiebt die Ansicht · auch: Leertaste halten') : txt('Klicken vergrößert · Alt-Klick verkleinert')));
    bar.replaceChildren(...items);
  }

  // ---------------------------------------------------------------- free transform

  function startTransform() {
    if (ed.transform) return;
    ed.tool.cancel?.(ed);
    const t = Transform.start(ed);
    if (!t) return;
    ed.transform = t;
    renderTransformBar(t);
  }
  function applyTransform() {
    const t = ed.transform;
    if (!t) return;
    ed.transform = null;
    t.apply();
    renderOptions();
    updateCursor();
  }
  function cancelTransform() {
    const t = ed.transform;
    if (!t) return;
    ed.transform = null;
    t.cancel();
    renderOptions();
    updateCursor();
  }
  function renderTransformBar(t) {
    const bar = $('optbar');
    const b = t.box;
    const fw = t.float.width, fh = t.float.height;
    const field = (label, value, set, suffix) => {
      const input = el('input', { type: 'number', class: 'num', value: Math.round(value * 10) / 10, step: 1, 'aria-label': label });
      input.addEventListener('change', () => set(Number(input.value)));
      return el('label', { class: 'opt' }, el('span', {}, label), input, el('span', { class: 'unit' }, suffix));
    };
    if (bar.dataset.mode === 'transform' && document.activeElement?.closest('#optbar')) return;
    bar.dataset.mode = 'transform';
    bar.replaceChildren(
      el('span', { class: 'opt-name' }, txt('Transformieren')),
      field(txt('Breite'), (b.w / fw) * 100, (v) => t.set({ w: (fw * v) / 100 }), '%'),
      field(txt('Höhe'), (b.h / fh) * 100, (v) => t.set({ h: (fh * v) / 100 }), '%'),
      field(txt('Drehen'), (b.rot * 180) / Math.PI, (v) => t.set({ rot: (v * Math.PI) / 180 }), '°'),
      el('button', { type: 'button', title: txt('Horizontal spiegeln'), onclick: () => t.flip(true) }, '⇋'),
      el('button', { type: 'button', title: txt('Vertikal spiegeln'), onclick: () => t.flip(false) }, '⇵'),
      el('span', { class: 'hint' }, txt('Ziehen: verschieben · Griffe: Größe · außen: drehen')),
      el('button', { type: 'button', onclick: cancelTransform }, txt('Abbrechen')),
      el('button', { type: 'button', class: 'primary', onclick: applyTransform }, txt('Anwenden')),
    );
  }
  const optbarObserver = new MutationObserver(() => { if (!ed.transform) delete $('optbar').dataset.mode; });
  optbarObserver.observe($('optbar'), { childList: true });

  // ---------------------------------------------------------------- colours

  function renderColors() {
    $('sw-1').style.background = settings.color;
    $('sw-2').style.background = settings.color2;
    $('hex-input').value = settings.color;
    $('color-input').value = settings.color;
    const swatch = (c) => el('button', { type: 'button', class: 'chip', style: { background: c }, title: txt`${c} (Rechtsklick: Hintergrundfarbe)`, 'aria-label': c,
      onclick: () => ed.setColor(c), oncontextmenu: (e) => { e.preventDefault(); ed.setColor(c, true); } });
    $('swatch-grid').replaceChildren(...PALETTE.map(swatch));
    $('swatch-recent').replaceChildren(...settings.recent.map(swatch));
    $('swatch-recent').hidden = !settings.recent.length;
  }
  let colorTarget = 'color';
  $('sw-1').addEventListener('click', () => { colorTarget = 'color'; $('color-input').value = settings.color; $('color-input').click(); });
  $('sw-2').addEventListener('click', () => { colorTarget = 'color2'; $('color-input').value = settings.color2; $('color-input').click(); });
  $('color-input').addEventListener('input', (e) => { settings[colorTarget] = e.target.value; renderColors(); saveSettings(); });
  $('color-input').addEventListener('change', (e) => { if (colorTarget === 'color') ed.setColor(e.target.value); });
  $('hex-input').addEventListener('change', (e) => {
    const v = e.target.value.trim().replace(/^#?/, '#');
    if (/^#[0-9a-f]{6}$/i.test(v)) ed.setColor(v.toLowerCase());
    else if (/^#[0-9a-f]{3}$/i.test(v)) ed.setColor('#' + [...v.slice(1)].map((c) => c + c).join('').toLowerCase());
    else e.target.value = settings.color;
  });
  const swap = () => { [settings.color, settings.color2] = [settings.color2, settings.color]; renderColors(); saveSettings(); };
  const resetColors = () => { settings.color = '#000000'; settings.color2 = '#ffffff'; renderColors(); saveSettings(); };
  $('sw-swap').addEventListener('click', swap);
  $('sw-reset').addEventListener('click', resetColors);

  // ---------------------------------------------------------------- layers

  $('layer-blend').replaceChildren(...BLENDS.map(([v, label]) => el('option', { value: v }, label)));
  $('layer-blend').addEventListener('change', (e) => ed.painting.setLayer(ed.painting.layer, { blend: e.target.value }, txt('Füllmethode')));
  $('layer-opacity').addEventListener('input', (e) => {
    ed.painting.setLayer(ed.painting.layer, { opacity: e.target.value / 100 }, txt('Deckkraft'), true);
    $('layer-opacity-out').textContent = `${e.target.value}${PCT}`;
  });
  const thumbs = new WeakMap();
  function renderLayers() {
    const p = ed.painting;
    if (!p) return;
    const l = p.layer;
    $('layer-blend').value = l.blend;
    $('layer-opacity').value = Math.round(l.opacity * 100);
    $('layer-opacity-out').textContent = `${Math.round(l.opacity * 100)}${PCT}`;
    const tw = 44, th = Math.max(16, Math.round((44 * p.h) / p.w));
    $('layers').replaceChildren(...[...p.layers].reverse().map((layer) => {
      const i = p.indexOf(layer);
      let t = thumbs.get(layer);
      if (!t || t.rev !== layer.rev || t.canvas !== layer.canvas || t.w !== tw) {
        const c = makeCanvas(tw, Math.min(44, th));
        const g = c.getContext('2d');
        g.drawImage(layer.canvas, 0, 0, c.width, c.height);
        t = { rev: layer.rev, canvas: layer.canvas, w: tw, img: c };
        thumbs.set(layer, t);
      }
      const name = el('span', { class: 'ly-name', title: txt('Doppelklick: umbenennen') }, layer.name);
      name.addEventListener('dblclick', () => renameLayer(layer));
      return el('li', { class: 'layer' + (i === p.active ? ' on' : ''), draggable: 'true', 'data-i': i,
        onclick: (e) => { if (!e.target.closest('button')) { p.active = i; renderLayers(); updateButtons(); } } },
        el('button', { type: 'button', class: 'ly-eye' + (layer.visible ? '' : ' off'), title: layer.visible ? txt('Ausblenden') : txt('Einblenden'), 'aria-label': layer.visible ? txt`${layer.name} ausblenden` : txt`${layer.name} einblenden`,
          onclick: () => p.setLayer(layer, { visible: !layer.visible }, layer.visible ? txt('Ebene ausblenden') : txt('Ebene einblenden')) }, layer.visible ? '●' : '○'),
        el('span', { class: 'ly-thumb' }, cloneCanvas(t.img)),
        name,
        el('button', { type: 'button', class: 'ly-lock' + (layer.locked ? ' on' : ''), title: layer.locked ? txt('Entsperren') : txt('Sperren'), 'aria-label': layer.locked ? txt`${layer.name} entsperren` : txt`${layer.name} sperren`,
          onclick: () => p.setLayer(layer, { locked: !layer.locked }, layer.locked ? txt('Ebene entsperren') : txt('Ebene sperren')) }, layer.locked ? '🔒' : '🔓'),
      );
    }));
  }
  const cloneCanvas = (c) => { const n = makeCanvas(c.width, c.height); n.getContext('2d').drawImage(c, 0, 0); return n; };
  // Drag a layer up or down the list.
  let dragFrom = null;
  $('layers').addEventListener('dragstart', (e) => { dragFrom = Number(e.target.closest('li')?.dataset.i); e.dataTransfer.effectAllowed = 'move'; });
  $('layers').addEventListener('dragover', (e) => { if (dragFrom !== null) e.preventDefault(); });
  $('layers').addEventListener('drop', (e) => {
    e.preventDefault();
    const to = Number(e.target.closest('li')?.dataset.i);
    if (dragFrom !== null && !Number.isNaN(to)) ed.painting.moveLayer(dragFrom, to);
    dragFrom = null;
  });
  function renameLayer(layer) {
    const name = prompt(txt('Name der Ebene:'), layer.name)?.trim();
    if (name) ed.painting.setLayer(layer, { name: name.slice(0, 100) }, txt('Ebene umbenennen'));
  }
  $('ly-add').addEventListener('click', () => ed.painting.addLayer());
  $('ly-dup').addEventListener('click', () => ed.painting.duplicateLayer());
  $('ly-up').addEventListener('click', () => ed.painting.moveLayer(ed.painting.active, ed.painting.active + 1));
  $('ly-down').addEventListener('click', () => ed.painting.moveLayer(ed.painting.active, ed.painting.active - 1));
  $('ly-merge').addEventListener('click', () => ed.painting.mergeDown());
  $('ly-del').addEventListener('click', () => ed.painting.deleteLayer());

  // ---------------------------------------------------------------- history

  function renderHistory() {
    const h = ed.painting?.history;
    if (!h) return;
    const items = [el('li', { class: h.done.length === 0 ? 'on' : '', onclick: () => h.jump(-1) }, txt('Geöffnet'))];
    h.done.forEach((e, i) => items.push(el('li', { class: i === h.done.length - 1 ? 'on' : '', onclick: () => h.jump(i) }, e.label)));
    [...h.undone].reverse().forEach((e, k) => items.push(el('li', { class: 'undone', onclick: () => h.jump(h.done.length + k) }, e.label)));
    const list = $('history');
    list.replaceChildren(...items);
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }
  function updateButtons() {
    const p = ed.painting;
    if (!p) return;
    $('btn-undo').disabled = !p.history.done.length;
    $('btn-redo').disabled = !p.history.undone.length;
    $('ly-del').disabled = p.layers.length < 2;
    $('ly-merge').disabled = p.active < 1;
    $('ly-up').disabled = p.active >= p.layers.length - 1;
    $('ly-down').disabled = p.active < 1;
  }
  const undo = () => { if (ed.transform) return cancelTransform(); ed.tool.cancel?.(ed); ed.painting.history.undo(); };
  const redo = () => { if (!ed.transform) ed.painting.history.redo(); };
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);

  // ---------------------------------------------------------------- edit: clipboard

  /** The selected pixels of the active layer (or of all layers) as a canvas, with their place. */
  function copyOut(merged = false) {
    const p = ed.painting;
    const src = merged ? p.flatten() : p.layer.canvas;
    const r = p.selection ? p.selection.bounds : { x: 0, y: 0, w: p.w, h: p.h };
    const c = makeCanvas(r.w, r.h);
    const g = c.getContext('2d');
    g.drawImage(src, -r.x, -r.y);
    if (p.selection) {
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(p.selection.canvas, -r.x, -r.y);
    }
    return { canvas: c, x: r.x, y: r.y };
  }
  async function copy(merged = false) {
    ed.clipboard = copyOut(merged);
    try {
      const blob = await new Promise((r) => ed.clipboard.canvas.toBlob(r, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    } catch { /* the app's own clipboard still works */ }
    ed.toast(txt('Kopiert'));
  }
  function clearSelected(label = txt('Löschen')) {
    const p = ed.painting;
    const layer = p.layer;
    if (layer.locked) return ed.toast(txt('Die Ebene ist gesperrt'));
    p.editLayer(layer, label, (g) => {
      if (p.selection) {
        g.globalCompositeOperation = 'destination-out';
        g.drawImage(p.selection.canvas, 0, 0);
        g.globalCompositeOperation = 'source-over';
      } else g.clearRect(0, 0, p.w, p.h);
    }, p.selection?.bounds);
  }
  function fillSelected(color) {
    const p = ed.painting;
    const layer = p.layer;
    if (layer.locked) return ed.toast(txt('Die Ebene ist gesperrt'));
    p.editLayer(layer, txt('Fläche füllen'), (g) => {
      const c = makeCanvas(p.w, p.h);
      const cg = c.getContext('2d');
      cg.fillStyle = color;
      cg.fillRect(0, 0, p.w, p.h);
      if (p.selection) {
        cg.globalCompositeOperation = 'destination-in';
        cg.drawImage(p.selection.canvas, 0, 0);
      }
      g.drawImage(c, 0, 0);
    }, p.selection?.bounds);
  }
  async function cut() {
    await copy();
    clearSelected(txt('Ausschneiden'));
  }
  /** Paste a picture as a new layer, where it came from (or in the middle), ready to transform. */
  function pasteCanvas(canvas, x = null, y = null, name = txt('Eingefügt')) {
    const p = ed.painting;
    const c = makeCanvas(p.w, p.h);
    let px = x, py = y;
    let w = canvas.width, h = canvas.height;
    // A picture bigger than ours is scaled down to fit.
    const k = Math.min(1, p.w / w, p.h / h);
    w = Math.round(w * k); h = Math.round(h * k);
    if (px === null || px + w > p.w || py + h > p.h || px < 0 || py < 0) { px = Math.round((p.w - w) / 2); py = Math.round((p.h - h) / 2); }
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, px, py, w, h);
    p.addLayer(name, { canvas: c, label: txt('Einfügen') });
    p.selection = null;
    ed.view.selectionChanged();
    startTransform();
  }
  async function paste() {
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find((t) => t.startsWith('image/'));
        if (type) {
          const bmp = await createImageBitmap(await it.getType(type));
          const internal = ed.clipboard && ed.clipboard.canvas.width === bmp.width && ed.clipboard.canvas.height === bmp.height;
          return pasteCanvas(bmp, internal ? ed.clipboard.x : null, internal ? ed.clipboard.y : null);
        }
      }
    } catch { /* no permission or nothing there: use the app's own clipboard */ }
    if (ed.clipboard) pasteCanvas(ed.clipboard.canvas, ed.clipboard.x, ed.clipboard.y);
    else ed.toast(txt('Nichts zum Einfügen'));
  }
  // ⌘V / Strg+V: a picture copied in another app, else what was copied here.
  addEventListener('paste', async (e) => {
    if (!ed.painting || document.body.dataset.view !== 'paint' || /INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
    const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    e.preventDefault();
    if (file) {
      const bmp = await createImageBitmap(file);
      const own = ed.clipboard && ed.clipboard.canvas.width === bmp.width && ed.clipboard.canvas.height === bmp.height;
      return pasteCanvas(bmp, own ? ed.clipboard.x : null, own ? ed.clipboard.y : null);
    }
    if (ed.clipboard) pasteCanvas(ed.clipboard.canvas, ed.clipboard.x, ed.clipboard.y);
    else ed.toast(txt('Nichts zum Einfügen'));
  });

  // ---------------------------------------------------------------- image and layer dialogs

  function sizeDialog(title, { canvasMode }) {
    const p = ed.painting;
    const w = el('input', { type: 'number', min: 1, max: MAX_SIDE, value: p.w, class: 'num' });
    const h = el('input', { type: 'number', min: 1, max: MAX_SIDE, value: p.h, class: 'num' });
    const keep = el('input', { type: 'checkbox', checked: !canvasMode });
    const ratio = p.w / p.h;
    w.addEventListener('input', () => { if (keep.checked) h.value = Math.max(1, Math.round(w.value / ratio)); });
    h.addEventListener('input', () => { if (keep.checked) w.value = Math.max(1, Math.round(h.value * ratio)); });
    let anchor = [0.5, 0.5];
    const grid = el('div', { class: 'anchor' }, ...[0, 0.5, 1].flatMap((ay) => [0, 0.5, 1].map((ax) => {
      const b = el('button', { type: 'button', class: ax === 0.5 && ay === 0.5 ? 'on' : '', 'aria-label': txt('Anker'), onclick: () => {
        anchor = [ax, ay];
        grid.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      } });
      return b;
    })));
    const pct = el('div', { class: 'quick' }, ...[25, 50, 75, 150, 200].map((v) => el('button', { type: 'button', class: 'pill', onclick: () => { w.value = Math.round((p.w * v) / 100); h.value = Math.round((p.h * v) / 100); } }, `${v}${PCT}`)));
    dialog(title, [
      row(txt('Breite (px)'), w), row(txt('Höhe (px)'), h), row(txt('Seitenverhältnis beibehalten'), keep),
      canvasMode ? row(txt('Bild sitzt'), grid) : pct,
    ], [
      { label: txt('Abbrechen') },
      { label: 'OK', primary: true, onclick: () => {
        const nw = Math.round(Number(w.value)), nh = Math.round(Number(h.value));
        if (!(nw >= 1 && nh >= 1 && nw <= MAX_SIDE && nh <= MAX_SIDE)) { ed.toast(txt`1 bis ${MAX_SIDE} Pixel`); return false; }
        if (canvasMode) p.resizeCanvas(nw, nh, anchor[0], anchor[1]);
        else p.resizeImage(nw, nh);
        ed.fit();
      } },
    ]);
  }

  function askText() {
    return new Promise((resolve) => {
      const area = el('textarea', { class: 'tdlg-text', rows: 4, placeholder: txt('Text eingeben …'), style: { fontFamily: settings.font } });
      let value = null;
      dialog('Text', [area, el('p', { class: 'muted' }, txt('Schrift, Größe und Ausrichtung stehen oben in der Leiste; die Farbe ist die Vordergrundfarbe. Der Text kommt als neue Ebene.'))], [
        { label: txt('Abbrechen') },
        { label: txt('Einfügen'), primary: true, onclick: () => { value = area.value.trim() ? area.value : null; } },
      ], { onclose: () => resolve(value) });
      setTimeout(() => area.focus(), 50);
    });
  }

  function addImageLayers(files) {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      createImageBitmap(f).then((bmp) => pasteCanvas(bmp, null, null, f.name.replace(/\.[^.]+$/, '') || txt('Bild')), () => ed.toast(txt`„${f.name}“ ist kein lesbares Bild`));
    }
  }
  $('layer-file').addEventListener('change', (e) => {
    addImageLayers([...e.target.files]);
    e.target.value = '';
  });

  // ---------------------------------------------------------------- menus

  const k = (key) => `${MOD}${key}`;
  const MENUS = [
    [txt('Datei'), [
      [txt('Neues Bild …'), () => hooks.newPicture()],
      [txt('Bild öffnen …'), () => hooks.openPicture()],
      [txt('Bild als Ebene hinzufügen …'), () => $('layer-file').click()],
      '-',
      [txt('Herunterladen als PNG'), () => hooks.download('png'), k('S')],
      [txt('Herunterladen als JPEG'), () => hooks.download('jpeg')],
      [txt('Herunterladen als WebP'), () => hooks.download('webp')],
      [txt('Herunterladen als OpenRaster (.ora, mit Ebenen)'), () => hooks.download('ora')],
      '-',
      [txt('Versionen …'), () => hooks.versions()],
      [txt('Speichern unter …'), () => hooks.saveAs()],
    ]],
    [txt('Bearbeiten'), [
      [txt('Rückgängig'), undo, k('Z')],
      [txt('Wiederholen'), redo, isMac ? '⇧⌘Z' : txt('Strg+Y')],
      '-',
      [txt('Ausschneiden'), cut, k('X')],
      [txt('Kopieren'), () => copy(), k('C')],
      [txt('Alle Ebenen kopieren'), () => copy(true), isMac ? '⇧⌘C' : txt('Strg+Umschalt+C')],
      [txt('Einfügen'), paste, k('V')],
      '-',
      [txt('Mit Vordergrundfarbe füllen'), () => fillSelected(settings.color), isMac ? '⌥⌫' : txt('Alt+Entf')],
      [txt('Mit Hintergrundfarbe füllen'), () => fillSelected(settings.color2)],
      [txt('Löschen'), () => clearSelected(), txt('Entf')],
      '-',
      [txt('Frei transformieren'), startTransform, k('T')],
    ]],
    [txt('Bild'), [
      [txt('Bildgröße …'), () => sizeDialog(txt('Bildgröße'), { canvasMode: false })],
      [txt('Arbeitsfläche …'), () => sizeDialog(txt('Arbeitsfläche'), { canvasMode: true })],
      [txt('Auf Auswahl zuschneiden'), () => { const s = ed.painting.selection; if (!s) return ed.toast(txt('Erst etwas auswählen')); ed.painting.crop(s.bounds); ed.fit(); }],
      '-',
      [txt('90° im Uhrzeigersinn drehen'), () => { ed.painting.rotate(90); ed.fit(); }],
      [txt('90° gegen den Uhrzeigersinn drehen'), () => { ed.painting.rotate(270); ed.fit(); }],
      [txt('180° drehen'), () => ed.painting.rotate(180)],
      [txt('Horizontal spiegeln'), () => ed.painting.flip(true)],
      [txt('Vertikal spiegeln'), () => ed.painting.flip(false)],
      '-',
      [txt('Auf eine Ebene reduzieren'), () => ed.painting.flattenAll()],
    ]],
    [txt('Ebene'), [
      [txt('Neue Ebene'), () => ed.painting.addLayer(), isMac ? '⇧⌘N' : txt('Strg+Umschalt+N')],
      [txt('Ebene duplizieren'), () => ed.painting.duplicateLayer(), k('J')],
      [txt('Ebene löschen'), () => ed.painting.deleteLayer()],
      [txt('Umbenennen …'), () => renameLayer(ed.painting.layer)],
      '-',
      [txt('Nach unten zusammenfügen'), () => ed.painting.mergeDown(), k('E')],
      [txt('Ebene nach oben'), () => ed.painting.moveLayer(ed.painting.active, ed.painting.active + 1)],
      [txt('Ebene nach unten'), () => ed.painting.moveLayer(ed.painting.active, ed.painting.active - 1)],
      '-',
      [txt('Ebene horizontal spiegeln'), () => ed.painting.flip(true, ed.painting.layer)],
      [txt('Ebene vertikal spiegeln'), () => ed.painting.flip(false, ed.painting.layer)],
      [txt('Ebene leeren'), () => clearSelected(txt('Ebene leeren'))],
    ]],
    [txt('Auswahl'), [
      [txt('Alles auswählen'), () => ed.painting.selectAll(), k('A')],
      [txt('Auswahl aufheben'), () => ed.painting.deselect(), k('D')],
      [txt('Auswahl umkehren'), () => ed.painting.invertSelection(), isMac ? '⇧⌘I' : txt('Strg+Umschalt+I')],
      [txt('Auswahl aus Ebene (nicht durchsichtige Pixel)'), selectFromLayer],
    ]],
    [txt('Filter'), [
      ...ADJUSTMENTS.map(([id, name, params]) => [`${name}${params.length ? ' …' : ''}`, () => openFilter(ed, id)]),
      '-',
      ...FILTERS.map(([id, name, params]) => [`${name}${params.length ? ' …' : ''}`, () => openFilter(ed, id)]),
    ]],
    [txt('Ansicht'), [
      [txt('Einpassen'), () => ed.fit(), k('0')],
      [txt('Originalgröße (100 %)'), () => ed.view.setZoom(1), k('1')],
      [txt('Vergrößern'), () => ed.view.zoomAt(1.25, { x: ed.view.width / 2, y: ed.view.height / 2 }), k('+')],
      [txt('Verkleinern'), () => ed.view.zoomAt(0.8, { x: ed.view.width / 2, y: ed.view.height / 2 }), k('−')],
      '-',
      [txt('Pixelraster beim Vergrößern'), () => { settings.grid = !settings.grid; saveSettings(); ed.render(); }],
      [txt('Farben, Ebenen und Verlauf ein/aus'), togglePanels],
    ]],
  ];

  function selectFromLayer() {
    const p = ed.painting;
    const c = makeCanvas(p.w, p.h);
    c.getContext('2d').drawImage(p.layer.canvas, 0, 0);
    p.setSelection({ canvas: c, path: null }, txt('Auswahl aus Ebene'));
  }

  const closers = [];
  function buildMenus() {
    const nav = $('menus');
    nav.replaceChildren(...MENUS.map(([title, items]) => {
      const btn = el('button', { type: 'button', class: 'menubtn', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, title);
      const list = el('div', { class: 'popmenu', role: 'menu', hidden: true }, ...items.map((it) => {
        if (it === '-') return el('hr');
        const [label, fn, key] = it;
        return el('button', { type: 'button', role: 'menuitem', onclick: () => { if (ed.painting) fn(); } }, label, key ? el('kbd', {}, key) : null);
      }));
      const wrap = el('div', { class: 'filemenu' }, btn, list);
      closers.push(popMenu(btn, list));
      return wrap;
    }));
  }

  function popMenu(btn, list) {
    const close = () => { list.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      const open = list.hidden;
      for (const c of closers) c();
      if (open) { list.hidden = false; btn.setAttribute('aria-expanded', 'true'); }
    });
    list.addEventListener('click', (e) => e.target.closest('button') && close());
    addEventListener('pointerdown', (e) => !btn.parentElement.contains(e.target) && close(), true);
    addEventListener('keydown', (e) => e.key === 'Escape' && close());
    return close;
  }

  function togglePanels() {
    const open = !document.body.classList.contains('panels-open');
    document.body.classList.toggle('panels-open', open);
    document.body.classList.toggle('panels-closed', !open);
    $('btn-panels').setAttribute('aria-expanded', String(open));
    requestAnimationFrame(() => ed.view.resize());
  }
  $('btn-panels').addEventListener('click', togglePanels);

  // ---------------------------------------------------------------- zoom buttons

  $('zoom-in').addEventListener('click', () => ed.view.zoomAt(1.25, { x: ed.view.width / 2, y: ed.view.height / 2 }));
  $('zoom-out').addEventListener('click', () => ed.view.zoomAt(0.8, { x: ed.view.width / 2, y: ed.view.height / 2 }));
  $('zoom-label').addEventListener('click', () => (Math.abs(ed.view.zoom - 1) < 0.01 ? ed.fit() : ed.view.setZoom(1)));

  // ---------------------------------------------------------------- keyboard

  addEventListener('keydown', (e) => {
    if (document.body.dataset.view !== 'paint' || !ed.painting) return;
    if (document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t instanceof HTMLElement && (/INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable)) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const handled = () => e.preventDefault();
    if (ed.transform) {
      if (e.key === 'Enter') { handled(); return applyTransform(); }
      if (e.key === 'Escape') { handled(); return cancelTransform(); }
    }
    if (ed.tool.id === 'crop') {
      if (e.key === 'Enter') { handled(); return ed.tool.apply(ed); }
      if (e.key === 'Escape') { handled(); return ed.tool.cancel(ed); }
    }
    if (mod) {
      if (key === 'z' && !e.shiftKey) { handled(); return undo(); }
      if ((key === 'z' && e.shiftKey) || key === 'y') { handled(); return redo(); }
      if (key === 'a') { handled(); return ed.painting.selectAll(); }
      if (key === 'd') { handled(); return ed.painting.deselect(); }
      if (key === 'i' && e.shiftKey) { handled(); return ed.painting.invertSelection(); }
      if (key === 'c') { handled(); return copy(e.shiftKey); }
      if (key === 'x') { handled(); return cut(); }
      if (key === 'v') return; // the paste event handles it
      if (key === 't') { handled(); return startTransform(); }
      if (key === 'j') { handled(); return ed.painting.duplicateLayer(); }
      if (key === 'e') { handled(); return ed.painting.mergeDown(); }
      if (key === 'n' && e.shiftKey) { handled(); return ed.painting.addLayer(); }
      if (key === 's') { handled(); return hooks.download('png'); }
      if (key === '0') { handled(); return ed.fit(); }
      if (key === '1') { handled(); return ed.view.setZoom(1); }
      if (key === '+' || key === '=') { handled(); return ed.view.zoomAt(1.25, { x: ed.view.width / 2, y: ed.view.height / 2 }); }
      if (key === '-') { handled(); return ed.view.zoomAt(0.8, { x: ed.view.width / 2, y: ed.view.height / 2 }); }
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.altKey) { handled(); return clearSelected(); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && e.altKey) { handled(); return fillSelected(settings.color); }
    if (e.key === 'Escape') { ed.tool.cancel?.(ed); return; }
    if (ed.tool.id === 'move' && e.key.startsWith('Arrow')) {
      handled();
      const d = e.shiftKey ? 10 : 1;
      return ed.tool.nudge(ed, e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0);
    }
    if (key === 'x') return swap();
    if (key === 'd') return resetColors();
    if (e.key === '[' || e.key === ']') {
      const f = e.key === ']' ? 1.15 : 1 / 1.15;
      settings.size = Math.max(1, Math.min(500, Math.round(settings.size * f + (e.key === ']' ? 1 : -1))));
      saveSettings();
      renderOptions();
      return ed.render();
    }
    // A tool's letter; pressed again it moves on to the next tool with the same letter.
    const same = TOOLS.filter((x) => x.key.toLowerCase() === key);
    if (same.length) {
      handled();
      const i = same.indexOf(ed.tool);
      pickTool(same[(i + 1) % same.length]);
    }
  });

  // ---------------------------------------------------------------- dropping pictures

  const drop = $('drop');
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const wrap = document.querySelector('.stage-wrap');
  wrap.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; drop.hidden = false; });
  wrap.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  wrap.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; drop.hidden = true; } });
  wrap.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    drop.hidden = true;
    addImageLayers([...e.dataTransfer.files]);
  });

  // ---------------------------------------------------------------- start

  buildMenus();
  renderTools();
  attachTooltips($('tools'));
  renderOptions();
  renderColors();
  updateCursor();
  if (matchMedia('(max-width: 760px)').matches) document.body.classList.add('panels-closed');
  else document.body.classList.add('panels-open');

  return ed;
}

function svg(paths) {
  const span = document.createElement('span');
  span.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  return span.firstChild;
}

/** A new picture: blank, or from an image or a canvas. */
export function blankPainting(w, h, background) { return Painting.blank(w, h, background); }
export function paintingFromImage(img, name = txt('Hintergrund')) {
  const w = Math.min(MAX_SIDE, img.width), h = Math.min(MAX_SIDE, img.height);
  const p = new Painting(w, h);
  const l = new Layer(w, h, { name });
  l.ctx.drawImage(img, 0, 0, w, h);
  p.layers.push(l);
  return p;
}
export { Painting, Layer, copyCanvas, clipRect, hexToRgb, rgbToHex };
