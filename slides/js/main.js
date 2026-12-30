/**
 * Präsentationen: the list of your decks (#), the editor (#<id>), and the presenter view (#<id>/vortrag, opened in a second
 * window while presenting). Organised like Tabellen and Texte.
 */
import '../../shared/start.js';
import { txt, LOCALE } from '../../shared/lang.js';
import { DeckEditor } from './editor.js';
import { autosave } from '../../shared/autosave.js';
import { countByFolder, folderChips, folderIcon, inFolder, loadFolders, openFolderMenu } from '../../shared/folders.js';
import { DECK_TEMPLATES, GEOMS, H, LAYOUTS, THEMES, deckFromTemplate, normalizeDeck, shownSlides, widthOf, PX_PT } from './deck.js';
import { deckTheme, renderSlide, scaledSlide } from './render.js';
import { select } from './features/select.js';
import { objects } from './features/objects.js';
import { motion } from './features/motion.js';
import { review } from './features/review.js';
import { views } from './features/views.js';
import { master } from './features/master.js';
import { sync } from './features/sync.js';
import { openVersions } from './features/versions.js';
import { dialog, el as uiEl, row } from '../../tables/js/ui.js';
import { startShow, startPresenter } from './present.js';
import { readPptx, writePptx } from './pptx.js';
import { createPresentation, deletePresentation, getPresentation, listPresentations, savePresentation, uploadImage } from './store.js';
import { FONTS } from '../../tables/js/fonts.js';

const $ = (id) => document.getElementById(id);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
// sync comes last: it merges instead of asking when two windows saved.
Object.assign(DeckEditor.prototype, select, objects, motion, review, views, master, autosave({ put: savePresentation, get: getPresentation }), sync);
const editor = new DeckEditor({ stage: $('stage'), thumbs: $('thumbs'), notes: $('notes') });
const themeOf = deckTheme;

let decks = [];
let openDoc = null;

const show = (view) => {
  document.body.dataset.view = view;
  dispatchEvent(new Event('resize'));
};
/** "#12" -> { id: 12 }, "#12/vortrag" -> { id: 12, presenter: true } */
const parseHash = () => {
  const m = location.hash.match(/^#(\d+)(\/vortrag)?$/);
  return m ? { id: Number(m[1]), presenter: !!m[2] } : { id: null };
};

// ---------------------------------------------------------------- list

const fmtDate = (sqlUtc) =>
  new Date(sqlUtc.replace(' ', 'T') + 'Z').toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = String(v);
    else e.setAttribute(k, String(v));
  }
  for (const k of kids) if (k !== null) e.append(k);
  return e;
}
const icon = (svg) => {
  const span = document.createElement('span');
  span.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${svg}</svg>`;
  return span.firstChild;
};
const COPY_ICON = '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>';

function homeError(msg) {
  const p = $('home-error');
  p.textContent = msg;
  p.hidden = !msg;
}

// Folders (topics; shared/folders.js) and the folder shown.
let folders = null;
let folderFilter = null;
async function reloadFolders() {
  folders = await loadFolders().catch(() => folders);
  renderList();
}

function renderList() {
  const byOwner = decks;
  if (folders && folderFilter !== null && folderFilter !== 'none' && !folders.folders.some((f) => f.id === folderFilter)) folderFilter = null;
  if (folders) folderChips($('folder-chips'), folders, countByFolder(folders, 'presentations', byOwner), folderFilter, (value) => {
    folderFilter = value;
    renderList();
  });
  const list = folders ? byOwner.filter((x) => inFolder(folders, 'presentations', x, folderFilter)) : byOwner;
  const empty = $('home-empty');
  empty.hidden = list.length > 0;
  empty.textContent = txt('Noch keine Präsentationen. Lege eine neue an oder importiere eine PowerPoint-Datei.');
  if (!list.length && byOwner.length) empty.textContent = folderFilter === 'none' ? txt('Alle Präsentationen liegen in Ordnern.') : txt('In diesem Ordner sind keine Präsentationen.');
  $('home-list').replaceChildren(
    ...list.map((d) => {
      return el('li', {},
        el('a', { class: 'wb-open', href: `#${d.id}`, title: txt`Zuletzt geändert ${fmtDate(d.updated_at)}` },
          el('span', { class: 'wb-icon', 'aria-hidden': 'true' }),
          el('span', { class: 'wb-text' },
            el('span', { class: 'wb-name' }, d.name),
            el('span', { class: 'wb-meta' }, fmtDate(d.updated_at)),
            folders?.folderOf('presentations', d.id) && folderFilter === null ? el('span', { class: 'wb-tag wb-folder' }, folderIcon(12), folders.folderOf('presentations', d.id).name) : null,
          ),
        ),
        folders ? el('button', { class: 'wb-btn', type: 'button', title: txt('In Ordner …'), 'aria-label': txt`${d.name} in einen Ordner legen`, onclick: (e) => openFolderMenu(e.currentTarget, folders, 'presentations', d.id, reloadFolders) }, folderIcon()) : null,
        el('button', { class: 'wb-btn', type: 'button', title: txt('Kopie anlegen'), 'aria-label': txt`Kopie von ${d.name} anlegen`, onclick: (e) => cloneDeck(d, e.currentTarget) }, icon(COPY_ICON)),
        el('button', {
          class: 'wb-btn wb-del', type: 'button',
          title: txt('Löschen'),
          'aria-label': txt`${d.name} löschen`,
          onclick: () => removeDeck(d),
        }, '×'),
      );
    }),
  );
}

function copyName(name) {
  const base = name.replace(/ \((?:Kopie|copy)(?: \d+)?\)$/, '');
  const taken = new Set(decks.map((t) => t.name));
  let n = 1;
  let candidate;
  do candidate = txt`${base.slice(0, 100)} (Kopie${n > 1 ? ` ${n}` : ''})`;
  while (taken.has(candidate) && ++n);
  return candidate;
}

async function cloneDeck(d, btn) {
  btn.disabled = true;
  try {
    const doc = await getPresentation(d.id);
    await createPresentation(copyName(d.name), doc.data);
    await loadList();
  } catch (err) {
    homeError(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function saveAs() {
  const name = prompt(txt('Speichern unter – Name der neuen Präsentation:'), copyName(editor.name))?.trim().replace(/\s+/g, ' ');
  if (!name) return;
  try {
    await editor.flush();
    const meta = await createPresentation(name.slice(0, 120), editor.data());
    location.hash = String(meta.id);
  } catch (err) {
    alert(err.message);
  }
}

async function loadList() {
  try {
    [decks, folders] = await Promise.all([listPresentations(), loadFolders().catch(() => folders)]);
    renderList();
    homeError('');
  } catch (err) {
    homeError(err.message);
  }
}

async function removeDeck(d) {
  const question = txt`„${d.name}“ löschen?\n\nDas lässt sich nicht rückgängig machen.`;
  if (!confirm(question)) return;
  try {
    await deletePresentation(d.id);
    await loadList();
  } catch (err) {
    homeError(err.message);
  }
}


// ---------------------------------------------------------------- new, import, export, print

function newDeckPrompt() {
  const name = uiEl('input', { value: txt('Neue Präsentation'), maxlength: '120', 'aria-label': txt('Name der Präsentation') });
  let chosen = 0;
  const cards = DECK_TEMPLATES.map(([title, hint], i) => {
    const b = uiEl('button', { type: 'button', class: 'tpl' + (i === 0 ? ' on' : ''), 'aria-pressed': String(i === 0), onclick: () => {
      chosen = i;
      for (const x of cards) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      }
      if (!name.dataset.edited) name.value = i === 0 ? txt('Neue Präsentation') : title;
    } }, uiEl('b', {}, title), uiEl('span', {}, hint));
    return b;
  });
  name.addEventListener('input', () => (name.dataset.edited = '1'));
  dialog(txt('Neue Präsentation'), [uiEl('div', { class: 'tpl-grid' }, ...cards), row('Name', name)], [
    { label: txt('Abbrechen') },
    {
      label: txt('Anlegen'),
      primary: true,
      onclick: (close) => {
        const n = name.value.trim().replace(/\s+/g, ' ');
        if (!n) return false;
        close();
        createPresentation(n.slice(0, 120), deckFromTemplate(chosen))
          .then((meta) => (location.hash = String(meta.id)))
          .catch((err) => homeError(err.message));
      },
    },
  ]);
  name.focus();
  name.select();
}

async function importFile(f) {
  if (!/\.pptx$/i.test(f.name)) return alert(txt('Präsentationen kann PowerPoint-Dateien (.pptx) öffnen. Ältere .ppt-Dateien bitte zuerst in PowerPoint oder Keynote als .pptx sichern.'));
  if (document.body.dataset.view === 'deck') await editor.flush();
  show('loading');
  try {
    const deck = await readPptx(await f.arrayBuffer());
    // Pictures are kept as files; the deck only links to them.
    const uploaded = new Map();
    for (const s of deck.slides) for (const e of s.els) {
      if ((e.type !== 'image' && e.type !== 'media') || !e.src?.startsWith('data:')) continue;
      if (!uploaded.has(e.src)) {
        const blob = await (await fetch(e.src)).blob();
        uploaded.set(e.src, await uploadImage(blob).catch(() => null));
      }
      e.src = uploaded.get(e.src);
    }
    for (const s of deck.slides) s.els = s.els.filter((e) => (e.type !== 'image' && e.type !== 'media') || e.src);
    if (deck.master?.logo?.src?.startsWith('data:')) {
      const blob = await (await fetch(deck.master.logo.src)).blob();
      deck.master.logo.src = await uploadImage(blob).catch(() => null);
      if (!deck.master.logo.src) delete deck.master.logo;
    }
    const name = f.name.replace(/\.pptx$/i, '') || txt('Importierte Präsentation');
    const meta = await createPresentation(name.slice(0, 120), deck);
    location.hash = String(meta.id);
  } catch (err) {
    console.error(err);
    alert(txt`„${f.name}“ konnte nicht importiert werden: ${err.message}`);
    route();
  }
}

async function loadImage(src) {
  const blob = await (await fetch(src)).blob();
  const bmp = await createImageBitmap(blob);
  let out = blob;
  if (!/^image\/(png|jpeg|gif)$/.test(blob.type)) {
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    out = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  }
  return { bytes: new Uint8Array(await out.arrayBuffer()), type: out.type, width: bmp.width, height: bmp.height };
}

/** Video and sound bytes for the PowerPoint file. */
async function loadMedia(src) {
  const blob = await (await fetch(src)).blob();
  const ext = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'weba' }[blob.type] ?? 'mp4';
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type || 'video/mp4', ext };
}

async function downloadPptx() {
  const btn = $('btn-pptx');
  btn.disabled = true;
  try {
    const bytes = await writePptx(editor.data(), loadImage, editor.name, loadMedia);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }));
    a.download = `${editor.name.replace(/[\\/:*?"<>|]+/g, '-') || txt('Präsentation')}.pptx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (err) {
    console.error(err);
    alert(txt`Die PowerPoint-Datei konnte nicht erstellt werden: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

/** One slide per landscape page; the browser's print dialog can save it as PDF. */
async function printDeck() {
  const deck = editor.data();
  const area = $('print-area');
  const W = widthOf(deck);
  const pageW = 960; // px at 96 dpi: 254 mm
  const pageH = Math.round((pageW * H) / W);
  area.replaceChildren(...shownSlides(deck).map(([s]) => {
    const page = document.createElement('div');
    page.className = 'print-page';
    page.style.width = `${pageW}px`;
    page.style.height = `${pageH}px`;
    page.append(scaledSlide(deck, s, pageW));
    return page;
  }));
  let style = $('print-size');
  if (!style) {
    style = document.createElement('style');
    style.id = 'print-size';
    document.head.append(style);
  }
  style.textContent = `@page { size: 254mm ${((254 * H) / W).toFixed(2)}mm; margin: 0; }`;
  // Pictures must be loaded before the print dialog takes its snapshot.
  await Promise.all([...area.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((r) => (img.onload = img.onerror = r)))));
  await document.fonts?.ready;
  window.print();
}

// ---------------------------------------------------------------- presenting

async function present(from, withPresenter = false) {
  const deck = editor.data();
  let popup = null;
  if (withPresenter) {
    await editor.flush().catch(() => {});
    popup = window.open(`${location.pathname}#${editor.docId}/vortrag`, `vortrag-${editor.docId}`, 'popup,width=1100,height=720');
    if (!popup) alert(txt('Das Fenster für die Vortragsansicht wurde blockiert. Bitte Pop-ups für diese Seite erlauben.'));
  }
  document.documentElement.requestFullscreen?.().catch(() => {});
  startShow(deck, from, {
    id: editor.docId,
    onEnd: (last) => {
      popup?.close();
      editor.go(last);
      $('stage').focus({ preventScroll: true });
    },
  });
}

// ---------------------------------------------------------------- toolbar

function popMenu(btn, list, onOpen) {
  const close = (refocus) => {
    if (list.hidden) return;
    list.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (refocus) btn.focus();
  };
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => {
    if (!list.hidden) return close(false);
    onOpen?.();
    list.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    // In the scrolling format bar (phones) the menu is fixed: place it under its button, on screen.
    if (getComputedStyle(list).position === 'fixed') {
      const r = btn.getBoundingClientRect();
      list.style.top = `${r.bottom + 6}px`;
      list.style.left = `${Math.max(8, Math.min(r.left, innerWidth - list.offsetWidth - 8))}px`;
    } else list.style.top = list.style.left = '';
  });
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => e.target.closest('button') && close(false));
  list.addEventListener('keydown', (e) => {
    const items = [...list.querySelectorAll('button:not(:disabled)')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    }
  });
  addEventListener('mousedown', (e) => !btn.parentElement.contains(e.target) && close(false), true);
  addEventListener('touchstart', (e) => !btn.parentElement.contains(e.target) && close(false), { capture: true, passive: true });
  addEventListener('blur', () => close(false));
  return close;
}

popMenu($('btn-file'), $('filemenu'));
popMenu($('btn-play-more'), $('playmenu'));
for (const k of document.querySelectorAll('kbd[data-key]')) k.textContent = isMac ? '⌘' + k.dataset.key : txt('Strg+') + k.dataset.key.replace('⇧', txt('Umschalt+'));

// New slide: one entry per template, with a small preview.
const slideMenu = $('slidemenu');
slideMenu.replaceChildren(...LAYOUTS.map(([name], i) => {
  const b = el('button', { role: 'menuitem', 'data-layout': i }, name);
  return b;
}));
popMenu($('f-slide'), slideMenu);
slideMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-layout]');
  if (b) editor.addSlide(Number(b.dataset.layout));
});
$('s-add').onclick = () => editor.addSlide(1);
$('s-dup').onclick = () => editor.duplicateSlide();
$('s-del').onclick = () => editor.deleteSlide();
$('s-up').onclick = () => editor.moveSlide(-1);
$('s-down').onclick = () => editor.moveSlide(1);

// Designs
const designList = $('design-list');
const renderDesigns = () => {
  designList.replaceChildren(...Object.entries(THEMES).map(([key, t]) => {
    const sw = el('span', { class: 'design-sw', style: `background:${t.bg};color:${t.title};font-family:${t.titleFont.replace(/"/g, "'")}` }, 'Aa');
    sw.append(el('span', { style: `display:block;width:22px;height:3px;background:${t.accent};margin-top:2px` }));
    return el('button', { role: 'menuitemradio', 'data-theme': key, class: editor.deck?.theme === key ? 'on' : '' }, sw, t.name);
  }));
  for (const b of $('designmenu').querySelectorAll('[data-ratio]')) b.classList.toggle('on', editor.deck?.ratio === b.dataset.ratio);
};
popMenu($('f-design'), $('designmenu'), renderDesigns);
$('designmenu').addEventListener('click', (e) => {
  const t = e.target.closest('[data-theme]');
  if (t) editor.setTheme(t.dataset.theme);
  const r = e.target.closest('[data-ratio]');
  if (r) editor.setRatio(r.dataset.ratio);
});

// Insert
$('f-text').onclick = () => editor.addText();
$('f-image').onclick = () => $('image-file').click();
$('image-file').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  // A selected placeholder ("Bild hierher ziehen") takes the picture.
  const sel = editor.el();
  if (files.length === 1 && editor.isPicturePlaceholder(sel)) return editor.placeImageInto(files[0], sel);
  editor.addImages(files);
};
$('shapemenu').replaceChildren(...Object.entries(GEOMS).map(([key, g]) => {
  const svg = g.path ? `<svg viewBox="-4 -4 108 108" width="22" height="22" aria-hidden="true"><path d="${g.path}" fill="currentColor"/></svg>`
    : key === 'line' ? '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M3 21 21 3" stroke="currentColor" stroke-width="2.4"/></svg>'
    : key === 'arrow' ? '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M3 21 19 5M11 4h9v9" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>'
    : `<svg viewBox="0 0 24 24" width="22" height="22"><rect x="2" y="${key === 'ellipse' ? 2 : 5}" width="20" height="${key === 'ellipse' ? 20 : 14}" rx="${key === 'ellipse' ? 10 : key === 'roundRect' ? 4 : 0}" fill="currentColor"/></svg>`;
  const b = el('button', { role: 'menuitem', 'data-geom': key, title: g.label, 'aria-label': g.label });
  b.innerHTML = svg;
  return b;
}));
popMenu($('f-shape'), $('shapemenu'));
$('shapemenu').addEventListener('click', (e) => {
  const g = e.target.closest('[data-geom]')?.dataset.geom;
  if (g) editor.addShape(g);
});

// Text
$('formatbar').addEventListener('mousedown', (e) => {
  if (e.target.closest('button')) e.preventDefault(); // keep the text selection while editing
});
const fontSel = $('f-font');
for (const name of Object.keys(FONTS)) fontSel.add(new Option(name, name));
const sizeSel = $('f-size');
for (const n of [12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 54, 60, 72, 88, 96]) sizeSel.add(new Option(String(n), String(n)));
const pick = (sel, value) => {
  sel.querySelector('option.extra')?.remove();
  if (![...sel.options].some((o) => o.value === value)) {
    const o = new Option(value, value);
    o.className = 'extra';
    sel.add(o);
  }
  sel.value = value;
};
fontSel.onchange = () => editor.update({ font: fontSel.value || undefined });
sizeSel.onchange = () => editor.update({ size: Math.round(Number(sizeSel.value) / PX_PT) });
$('f-b').onclick = () => editor.textCommand('bold');
$('f-i').onclick = () => editor.textCommand('italic');
$('f-u').onclick = () => editor.textCommand('underline');
for (const a of ['left', 'center', 'right']) $(`f-${a}`).onclick = () => editor.update({ align: a });
$('f-valign').onchange = (e) => editor.update({ valign: e.target.value });
$('f-ul').onclick = () => editor.toggleList('ul');
$('f-ol').onclick = () => editor.toggleList('ol');

// Arrange
popMenu($('f-arrange'), $('arrangemenu'));
$('arrangemenu').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.arrange === 'duplicate') editor.duplicateSelected();
  else if (b.dataset.arrange === 'group') editor.group();
  else if (b.dataset.arrange === 'ungroup') editor.ungroup();
  else if (b.dataset.arrange) editor.arrange(b.dataset.arrange);
  else if (b.dataset.centre) editor.centre(b.dataset.centre);
  else if (b.dataset.align) editor.align(b.dataset.align);
  else if (b.dataset.dist) editor.distribute(b.dataset.dist);
});
$('f-delete').onclick = () => editor.removeSelected();

// Tables, charts, videos and sounds
const pickGrid = $('tbl-pick');
pickGrid.innerHTML = Array.from({ length: 48 }, (_, i) => `<span data-r="${Math.floor(i / 8) + 1}" data-c="${(i % 8) + 1}"></span>`).join('');
const markPick = (r, c) => {
  for (const x of pickGrid.children) x.classList.toggle('on', Number(x.dataset.r) <= r && Number(x.dataset.c) <= c);
  $('tbl-size').textContent = r ? txt`${r} × ${c} Tabelle einfügen` : txt('Tabelle einfügen');
};
pickGrid.addEventListener('mouseover', (e) => e.target.dataset.r && markPick(Number(e.target.dataset.r), Number(e.target.dataset.c)));
const closeTable = popMenu($('f-table'), $('tablemenu'), () => markPick(0, 0));
pickGrid.addEventListener('click', (e) => {
  if (!e.target.dataset.r) return;
  closeTable(false);
  editor.insertTable(Number(e.target.dataset.r), Number(e.target.dataset.c));
});
popMenu($('f-chart'), $('chartmenu'));
$('chartmenu').addEventListener('click', (e) => {
  const k = e.target.closest('[data-chart]')?.dataset.chart;
  if (k) editor.insertChart(k);
});
$('f-media').onclick = () => $('media-file').click();
$('media-file').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  editor.addMedia(files);
};
popMenu($('f-tableops'), $('tableopsmenu'), () => {
  const t = editor.el();
  $('tableopsmenu').querySelector('[data-op="header"]').setAttribute('aria-checked', String(!!t?.header));
  for (const b of $('tableopsmenu').querySelectorAll('[data-op^="style:"]')) b.setAttribute('aria-checked', String(b.dataset.op === `style:${t?.tstyle}`));
});
$('tableopsmenu').addEventListener('click', (e) => {
  const op = e.target.closest('[data-op]')?.dataset.op;
  if (op) editor.tableOp(op);
});
$('f-chartdata').onclick = () => editor.editChart();
$('f-picture').onclick = () => editor.openPictureDialog();
$('f-mediaopts').onclick = () => editor.openMediaDialog();
popMenu($('f-effects'), $('effectsmenu'), () => {
  const e = editor.el();
  const m = $('effectsmenu');
  m.querySelector('[data-fx="shadow"]').setAttribute('aria-checked', String(!!e?.shadow));
  for (const b of m.querySelectorAll('[data-fx^="opacity"]')) b.setAttribute('aria-checked', String(Number(b.dataset.fx.split(':')[1]) === (e?.opacity ?? 1)));
  const rect = e?.geom === 'rect' || e?.geom === 'roundRect';
  for (const x of m.querySelectorAll('.fx-radius')) x.hidden = !rect;
  for (const b of m.querySelectorAll('[data-fx^="radius"]')) b.setAttribute('aria-checked', String(Number(b.dataset.fx.split(':')[1]) === (e?.radius ?? (e?.geom === 'roundRect' ? 20 : 0))));
});
$('effectsmenu').addEventListener('click', (e) => {
  const fx = e.target.closest('[data-fx]')?.dataset.fx;
  if (!fx) return;
  if (fx === 'shadow') return editor.setEffect('shadow', !editor.el()?.shadow);
  const [k, v] = fx.split(':');
  editor.setEffect(k, Number(v));
});

// Views, panels, find, versions, master
popMenu($('btn-view'), $('viewmenu'), () => {
  for (const b of $('viewmenu').querySelectorAll('[data-view]')) b.setAttribute('aria-checked', String(b.dataset.view === editor.view));
  $('viewmenu').querySelector('[data-panel="motion"]').setAttribute('aria-checked', String(!$('motion').hidden));
  $('viewmenu').querySelector('[data-panel="comments"]').setAttribute('aria-checked', String(!$('comments').hidden));
});
$('viewmenu').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b?.dataset.view) editor.setView(b.dataset.view);
  if (b?.dataset.panel === 'motion') editor.toggleMotion();
  if (b?.dataset.panel === 'comments') editor.toggleComments();
});
$('btn-motion').onclick = () => editor.toggleMotion();
$('btn-comments').onclick = () => editor.toggleComments();
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => (b.dataset.close === 'motion' ? editor.toggleMotion(false) : editor.toggleComments(false));
$('btn-find').onclick = () => editor.openFind();
$('btn-versions').onclick = () => openVersions(editor);
$('btn-master').onclick = () => editor.openMaster();
$('s-hide').onclick = () => editor.toggleHidden();
editor.onSlide = () => {
  editor.renderMotion();
  editor.renderComments();
};
$('f-strokew').onchange = (e) => {
  const w = Number(e.target.value);
  const cur = editor.el();
  editor.update(w ? { strokeW: w, stroke: cur?.stroke && cur.stroke !== 'none' ? cur.stroke : 'text' } : { strokeW: 0, stroke: 'none' });
};

// Colours: design colours first (they follow the design), then a fixed palette.
const COLORS = [
  '#000000', '#434343', '#666666', '#999999', '#cccccc', '#efefef', '#ffffff',
  '#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0',
  '#0070c0', '#002060', '#7030a0', '#f4b183', '#fde9d9', '#fff2cc', '#e2efda',
  '#ddebf7', '#dae3f3', '#ede7f6', '#fce4ec', '#d9d9d9', '#bdd7ee', '#c6e0b4',
];
const palette = $('palette');
let paletteFor = null;
$('pal-grid').innerHTML = COLORS.map((c) => `<button class="sw" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('');
const openPalette = (which, button) => {
  if (palette.style.display === 'block' && paletteFor === which) return (palette.style.display = 'none');
  paletteFor = which;
  const theme = themeOf(editor.deck);
  $('pal-theme').innerHTML = ['accent', 'text', 'title', 'bg'].map((k) => `<button class="sw" data-color="${k}" style="background:${theme[k]};color:${theme[k] === theme.bg ? theme.text : theme.bg}" title="Design: ${{ accent: txt('Akzent'), text: 'Text', title: txt('Titel'), bg: txt('Hintergrund') }[k]}">${{ accent: txt('Akzent'), text: 'Text', title: txt('Titel'), bg: txt('Grund') }[k]}</button>`).join('');
  $('pal-none').textContent = which === 'color' || which === 'bg' ? txt('Wie im Design') : txt('Keine');
  const box = button.getBoundingClientRect();
  palette.style.left = `${Math.min(box.left, innerWidth - 220)}px`;
  palette.style.top = `${box.bottom + 4}px`;
  palette.style.display = 'block';
};
const pickColor = (value) => {
  palette.style.display = 'none';
  if (paletteFor === 'bg') {
    const theme = themeOf(editor.deck);
    return editor.setBackground(value ? theme[value] ?? value : null);
  }
  if (paletteFor === 'color') {
    if (editor.editing && value) return editor.textCommand('foreColor', themeOf(editor.deck)[value] ?? value);
    return editor.update({ color: value ?? undefined });
  }
  if (paletteFor === 'fill') return editor.update({ fill: value ?? 'none' });
  if (paletteFor === 'stroke') {
    const cur = editor.el();
    return editor.update(value ? { stroke: value, strokeW: cur?.strokeW || 4 } : { stroke: 'none', strokeW: 0 });
  }
};
$('f-color').onclick = (e) => openPalette('color', e.currentTarget);
$('f-fill').onclick = (e) => openPalette('fill', e.currentTarget);
$('f-stroke').onclick = (e) => openPalette('stroke', e.currentTarget);
$('f-bg').onclick = (e) => openPalette('bg', e.currentTarget);
palette.addEventListener('mousedown', (e) => e.target.tagName !== 'INPUT' && e.preventDefault());
palette.addEventListener('click', (e) => {
  const c = e.target.closest('[data-color]')?.dataset.color;
  if (c) pickColor(c);
});
$('pal-none').onclick = () => pickColor(null);
$('pal-custom').onchange = (e) => pickColor(e.target.value);
addEventListener('mousedown', (e) => {
  if (!palette.contains(e.target) && !e.target.closest('#f-color, #f-fill, #f-stroke, #f-bg')) palette.style.display = 'none';
}, true);

/** Show the tools that fit what is selected. */
function updateBar() {
  if (!editor.deck) return;
  const st = editor.state();
  const theme = themeOf(editor.deck);
  const e = st.el;
  $('text-tools').hidden = !st.text;
  const shape = e?.type === 'shape';
  $('shape-tools').hidden = !shape;
  $('el-tools').hidden = !e && !st.multi;
  $('image-tools').hidden = e?.type !== 'image';
  $('table-tools').hidden = e?.type !== 'table';
  $('chart-tools').hidden = e?.type !== 'chart';
  $('media-tools').hidden = e?.type !== 'media';
  for (const id of ['f-ul', 'f-ol', 'f-valign']) $(id).hidden = e?.type === 'table';
  $('s-hide').classList.toggle('on', !!editor.slide.hidden);
  $('s-hide').title = editor.slide.hidden ? txt('Folie wieder einblenden') : txt('Beim Vorführen ausblenden');
  const open = (editor.slide.comments ?? []).filter((c) => !c.done).length;
  $('n-cmt').textContent = open || '';
  editor.renderMotion();
  $('f-bg-bar').style.background = editor.slide.bg ?? theme.bg;
  if (st.text) {
    pick(fontSel, st.text.font);
    pick(sizeSel, String(st.text.size));
    $('f-valign').value = st.text.valign;
    for (const k of ['b', 'i', 'u']) $(`f-${k}`).classList.toggle('on', !!st.text[k]);
    for (const a of ['left', 'center', 'right']) $(`f-${a}`).classList.toggle('on', st.text.align === a);
    $('f-ul').classList.toggle('on', st.text.ul);
    $('f-ol').classList.toggle('on', st.text.ol);
  }
  if (shape) {
    const line = e.geom === 'line' || e.geom === 'arrow';
    $('f-fill').hidden = line;
    $('f-fill-bar').style.background = (e.fill && e.fill !== 'none' ? theme[e.fill] ?? e.fill : 'transparent');
    $('f-stroke-bar').style.background = (e.stroke && e.stroke !== 'none' ? theme[e.stroke] ?? e.stroke : 'transparent');
    const w = String(e.stroke === 'none' ? 0 : e.strokeW ?? 4);
    $('f-strokew').value = [...$('f-strokew').options].some((o) => o.value === w) ? w : '4';
  }
  $('s-del').disabled = st.slides < 2;
  $('s-up').disabled = st.current === 0;
  $('s-down').disabled = st.current >= st.slides - 1;
}
editor.onState = updateBar;
editor.onView = (name) => {
  document.body.dataset.deckview = name;
  updateBar();
};
document.addEventListener('selectionchange', () => editor.editing && updateBar());
editor.onSaved = (text, error = false) => {
  const s = $('saved');
  s.textContent = text;
  s.classList.toggle('error', error);
};

$('btn-undo').onclick = () => editor.undo();
$('btn-redo').onclick = () => editor.redo();
$('btn-open').onclick = () => $('file').click();
$('home-import').onclick = () => $('file').click();
$('file').onchange = (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) importFile(f);
};
$('btn-pptx').onclick = downloadPptx;
$('btn-print').onclick = () => setTimeout(printDeck, 50);
$('btn-saveas').onclick = saveAs;
$('btn-play').onclick = () => present(editor.current);
$('btn-play-start').onclick = () => present(0);
$('btn-presenter').onclick = () => present(editor.current, true);
$('btn-back').onclick = (e) => {
  e.preventDefault();
  location.hash = '';
};
$('title').onclick = () => {
  const name = prompt(txt('Name der Präsentation:'), editor.name)?.trim().replace(/\s+/g, ' ');
  if (!name || name === editor.name) return;
  editor.name = name.slice(0, 120);
  $('title').textContent = editor.name;
  document.title = txt`${editor.name} · Präsentationen`;
  editor.changed(false);
};
$('home-new').onclick = newDeckPrompt;

addEventListener('keydown', (e) => {
  if (document.body.dataset.view !== 'deck' || document.getElementById('show')) return;
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    downloadPptx();
  } else if (mod && e.key.toLowerCase() === 'p') {
    e.preventDefault();
    printDeck();
  } else if (mod && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    editor.openFind();
  } else if (mod && e.altKey && e.code === 'KeyM') {
    e.preventDefault();
    editor.addComment();
  } else if (e.key === 'F5' || (mod && e.key === 'Enter')) {
    e.preventDefault();
    present(e.shiftKey ? editor.current : 0);
  }
});

// Files dropped on the page: pictures onto the slide (handled by the stage), .pptx imports.
const drop = $('drop');
let depth = 0;
const onlyPictures = (e) => [...(e.dataTransfer?.items ?? [])].every((i) => i.kind === 'file' && i.type.startsWith('image/'));
addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files') || onlyPictures(e)) return;
  depth++;
  drop.style.display = 'flex';
});
addEventListener('dragleave', () => {
  if (--depth <= 0) {
    depth = 0;
    drop.style.display = 'none';
  }
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  depth = 0;
  drop.style.display = 'none';
  const files = [...(e.dataTransfer?.files ?? [])];
  if (!files.length) return;
  if (document.body.dataset.view === 'deck' && files.every((f) => f.type.startsWith('image/'))) return editor.addImages(files);
  importFile(files[0]);
});

editor.saveOnLeaving();

// ---------------------------------------------------------------- routing

let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const { id, presenter } = parseHash();
  if (presenter) {
    show('loading');
    try {
      const doc = await getPresentation(id);
      document.title = txt`Vortrag: ${doc.name}`;
      show('presenter');
      startPresenter($('presenter'), normalizeDeck(doc.data), { id, name: doc.name });
    } catch (err) {
      $('loading').textContent = err.message;
    }
    return;
  }
  if (editor.docId !== null && editor.docId !== id) {
    const left = await editor.leave(() => seq === routeSeq);
    if (seq !== routeSeq) return;
    if (!left) {
      history.replaceState(null, '', `#${editor.docId}`);
      return show('deck');
    }
  }
  if (id === null) {
    document.title = txt('Präsentationen');
    show('home');
    await loadList();
    return;
  }
  if (editor.docId === id) return show('deck');
  show('loading');
  try {
    const doc = await getPresentation(id);
    if (seq !== routeSeq) return;
    openDoc = { id: doc.id, name: doc.name };
    show('deck');
    if (editor.view !== 'normal') editor.setView('normal');
    editor.open(doc);
    $('title').textContent = doc.name;
    $('saved').textContent = '';
    document.title = txt`${doc.name} · Präsentationen`;
    $('stage').focus({ preventScroll: true });
  } catch (err) {
    if (seq !== routeSeq) return;
    alert(err.message);
    location.hash = '';
  }
}
addEventListener('hashchange', route);

const refresh = () => {
  if (document.hidden || document.getElementById('show')) return;
  if (document.body.dataset.view === 'deck') editor.refresh();
  else if (document.body.dataset.view === 'home') loadList();
};
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 30000);

// ---------------------------------------------------------------- theme (light / dark app chrome)

const THEME_ICONS = {
  auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  dark: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
};
const THEME_LABELS = { auto: txt('Design: automatisch'), light: txt('Design: hell'), dark: txt('Design: dunkel') };
function renderThemeBtn() {
  const btn = $('themeBtn');
  const pref = window.appTheme?.get() ?? 'auto';
  btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${THEME_ICONS[pref]}</svg>`;
  btn.setAttribute('aria-label', THEME_LABELS[pref]);
  btn.title = THEME_LABELS[pref];
}
$('themeBtn').onclick = () => {
  const order = ['auto', 'light', 'dark'];
  window.appTheme?.set(order[(order.indexOf(window.appTheme.get()) + 1) % order.length]);
};
addEventListener('themechange', renderThemeBtn);
addEventListener('storage', renderThemeBtn);
renderThemeBtn();

route();

// A line under the list's header once the list has scrolled under it (home-scrolled).
document.getElementById('home').addEventListener('scroll', (e) => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0), { passive: true });
