/**
 * Zeichnen: the list of your pictures (#),
 * and the editor (#<id>). Organised like Tabellen, Texte and Präsentationen. A picture's layers are
 * PNG files; a save writes only the layers that changed, then the layer list.
 */
import '../../shared/start.js';
import { txt, LOCALE } from '../../shared/lang.js';
import { createEditor, blankPainting, paintingFromImage, isMac } from './editor.js';
import { Layer, Painting, makeCanvas, MAX_SIDE } from './painting.js';
import { readOra, writeOra } from './ora.js';
import { finishTyping, settle } from '../../shared/autosave.js';
import { countByFolder, folderChips, folderIcon, inFolder, loadFolders, openFolderMenu } from '../../shared/folders.js';
import { dialog, el, row } from '../../tables/js/ui.js';
import {
  createPainting, deletePainting, getPainting, getVersion, listPaintings, listVersions,
  savePainting, uploadImage,
} from './store.js';

const $ = (id) => document.getElementById(id);
const KIND = 'paintings';
let pictures = [];
let folders = null;
let folderFilter = null;
let openDoc = null;          // { id, name, version, … } of the open picture

const show = (view) => {
  document.body.dataset.view = view;
  dispatchEvent(new Event('resize'));
};
const parseHash = () => {
  const m = location.hash.match(/^#(\d+)$/);
  return m ? Number(m[1]) : null;
};
const fmtDate = (sqlUtc) =>
  new Date(sqlUtc.replace(' ', 'T') + 'Z').toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const icon = (svgPaths) => {
  const span = document.createElement('span');
  span.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${svgPaths}</svg>`;
  return span.firstChild;
};
const COPY_ICON = '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>';

const ed = createEditor({
  changed: () => scheduleSave(),
  newPicture: () => newPictureDialog(),
  openPicture: () => $('open-file').click(),
  download: (type) => download(type),
  versions: () => openVersions(),
  saveAs: () => saveAs(),
});

// ---------------------------------------------------------------- list

function homeError(msg) {
  const p = $('home-error');
  p.textContent = msg;
  p.hidden = !msg;
}

async function reloadFolders() {
  folders = await loadFolders().catch(() => folders);
  renderList();
}

function renderList() {
  const byOwner = pictures;
  if (folders && folderFilter !== null && folderFilter !== 'none' && !folders.folders.some((f) => f.id === folderFilter)) folderFilter = null;
  if (folders) folderChips($('folder-chips'), folders, countByFolder(folders, KIND, byOwner), folderFilter, (value) => { folderFilter = value; renderList(); });
  const list = folders ? byOwner.filter((x) => inFolder(folders, KIND, x, folderFilter)) : byOwner;
  const empty = $('home-empty');
  empty.hidden = list.length > 0;
  empty.textContent = txt('Noch keine Bilder. Lege ein neues an oder öffne ein Foto.');
  if (!list.length && byOwner.length) empty.textContent = folderFilter === 'none' ? txt('Alle Bilder liegen in Ordnern.') : txt('In diesem Ordner sind keine Bilder.');
  $('home-list').replaceChildren(...list.map((d) => {
    const folder = folders?.folderOf(KIND, d.id);
    return el('li', {},
      el('a', { class: 'wb-open', href: `#${d.id}`, title: txt`Zuletzt geändert ${fmtDate(d.updated_at)}` },
        d.thumb ? el('img', { class: 'paint-thumb', src: d.thumb, alt: '', loading: 'lazy' }) : el('span', { class: 'wb-icon', 'aria-hidden': 'true' }),
        el('span', { class: 'wb-text' },
          el('span', { class: 'wb-name' }, d.name),
          el('span', { class: 'wb-meta' }, fmtDate(d.updated_at)),
          folder && folderFilter === null ? el('span', { class: 'wb-tag wb-folder' }, folderIcon(12), folder.name) : null,
        ),
      ),
      folders ? el('button', { class: 'wb-btn', type: 'button', title: txt('In Ordner …'), 'aria-label': txt`${d.name} in einen Ordner legen`, onclick: (e) => openFolderMenu(e.currentTarget, folders, KIND, d.id, reloadFolders) }, folderIcon()) : null,
      el('button', { class: 'wb-btn', type: 'button', title: txt('Kopie anlegen'), 'aria-label': txt`Kopie von ${d.name} anlegen`, onclick: (e) => clonePicture(d, e.currentTarget) }, icon(COPY_ICON)),
      el('button', {
        class: 'wb-btn wb-del', type: 'button',
        title: txt('Löschen'),
        'aria-label': txt`${d.name} löschen`,
        onclick: () => removePicture(d),
      }, '×'),
    );
  }));
}

async function loadList() {
  try {
    [pictures, folders] = await Promise.all([listPaintings(), loadFolders().catch(() => folders)]);
    renderList();
    homeError('');
  } catch (err) {
    homeError(err.message);
  }
}

function copyName(name) {
  const base = name.replace(/ \((?:Kopie|copy)(?: \d+)?\)$/, '');
  const taken = new Set(pictures.map((t) => t.name));
  let n = 1;
  let candidate;
  do candidate = txt`${base.slice(0, 100)} (Kopie${n > 1 ? ` ${n}` : ''})`;
  while (taken.has(candidate) && ++n);
  return candidate;
}

async function clonePicture(d, btn) {
  btn.disabled = true;
  try {
    const doc = await getPainting(d.id);
    // The copy can point at the same layer files: they never change, a new save makes new ones.
    await createPainting(copyName(d.name), doc.data);
    await loadList();
  } catch (err) {
    homeError(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function removePicture(d) {
  const question = txt`„${d.name}“ löschen?\n\nDas lässt sich nicht rückgängig machen.`;
  if (!confirm(question)) return;
  try {
    await deletePainting(d.id);
    await loadList();
  } catch (err) {
    homeError(err.message);
  }
}



// ---------------------------------------------------------------- new and open

const PRESETS = [
  [txt('Bildschirm'), 1920, 1080], [txt('Quadrat'), 1080, 1080], [txt('Handy hoch'), 1080, 1920],
  [txt('Postkarte'), 1800, 1200], [txt('A4 hoch (150 dpi)'), 1240, 1754], [txt('A4 quer (150 dpi)'), 1754, 1240], [txt('Klein'), 800, 600],
];

function newPictureDialog() {
  const name = el('input', { value: txt('Neues Bild'), maxlength: '120', 'aria-label': 'Name' });
  const w = el('input', { type: 'number', min: 1, max: MAX_SIDE, value: 1920, class: 'num' });
  const h = el('input', { type: 'number', min: 1, max: MAX_SIDE, value: 1080, class: 'num' });
  const presets = el('div', { class: 'quick' }, ...PRESETS.map(([label, pw, ph]) => el('button', { type: 'button', class: 'pill', title: `${pw} × ${ph}`, onclick: () => { w.value = pw; h.value = ph; } }, label)));
  const bg = el('select', {}, el('option', { value: '#ffffff' }, txt('Weiß')), el('option', { value: '' }, txt('Durchsichtig')), el('option', { value: 'color2' }, txt('Hintergrundfarbe')), el('option', { value: '#000000' }, txt('Schwarz')));
  dialog(txt('Neues Bild'), [row('Name', name), presets, row(txt('Breite (px)'), w), row(txt('Höhe (px)'), h), row(txt('Hintergrund'), bg)], [
    { label: txt('Abbrechen') },
    { label: txt('Anlegen'), primary: true, onclick: () => {
      const W = Math.round(Number(w.value)), H = Math.round(Number(h.value));
      if (!(W >= 1 && H >= 1 && W <= MAX_SIDE && H <= MAX_SIDE)) { alert(txt`Breite und Höhe: 1 bis ${MAX_SIDE} Pixel`); return false; }
      const background = bg.value === 'color2' ? ed.settings.color2 : bg.value;
      startNew(name.value.trim() || txt('Neues Bild'), blankPainting(W, H, background || null));
    } },
  ]);
  setTimeout(() => name.select(), 30);
}

/** Save a new picture and open it. */
async function startNew(name, painting) {
  show('loading');
  try {
    const data = await serialize(painting);
    const meta = await createPainting(name.slice(0, 120), data);
    pendingPainting = { id: meta.id, painting };
    location.hash = String(meta.id);
  } catch (err) {
    show('home');
    homeError(err.message);
  }
}
let pendingPainting = null;

/** A picture file → a painting: photos become one layer, .ora files keep theirs. */
async function paintingFromFile(file) {
  if (/\.ora$/i.test(file.name) || file.type === 'image/openraster') {
    const ora = await readOra(await file.arrayBuffer());
    if (ora.w > MAX_SIDE || ora.h > MAX_SIDE) throw new Error(txt`Das Bild ist zu groß (höchstens ${MAX_SIDE} × ${MAX_SIDE} Pixel)`);
    const p = new Painting(ora.w, ora.h);
    for (const l of ora.layers) {
      const layer = new Layer(ora.w, ora.h, { name: l.name, opacity: l.opacity, visible: l.visible, blend: l.blend, locked: l.locked });
      layer.ctx.drawImage(l.bitmap, l.x, l.y);
      p.layers.push(layer);
    }
    p.active = p.layers.length - 1;
    return p;
  }
  if (!file.type.startsWith('image/')) throw new Error(txt`„${file.name}“ ist kein Bild`);
  const bmp = await createImageBitmap(file);
  if (bmp.width > MAX_SIDE || bmp.height > MAX_SIDE) {
    // Very large photos are scaled down to fit.
    const k = MAX_SIDE / Math.max(bmp.width, bmp.height);
    const c = makeCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return paintingFromImage(c);
  }
  return paintingFromImage(bmp);
}

async function openFile(file) {
  try {
    const p = await paintingFromFile(file);
    await startNew(file.name.replace(/\.[^.]+$/, '') || txt('Bild'), p);
  } catch (err) {
    show(openDoc ? 'paint' : 'home');
    (openDoc ? alert : homeError)(err.message);
  }
}
$('home-new').addEventListener('click', newPictureDialog);
$('home-open').addEventListener('click', () => $('open-file').click());
$('open-file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) openFile(f);
});
// Drop a picture on the list to open it as a new picture.
$('home').addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
$('home').addEventListener('drop', (e) => {
  const f = e.dataTransfer.files[0];
  if (!f) return;
  e.preventDefault();
  openFile(f);
});

// ---------------------------------------------------------------- saving

const toBlob = (canvas, type = 'image/png', q) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(txt('Das Bild konnte nicht gespeichert werden')))), type, q));

/** Upload the changed layers and a small picture, and return the document data. */
async function serialize(p, { thumb = true } = {}) {
  await Promise.all(p.layers.map(async (l) => {
    if (l.src) return;
    const rev = l.rev;
    const url = await uploadImage(await toBlob(l.canvas));
    // Changed again meanwhile: the next save takes care of it.
    if (l.rev === rev) l.src = url;
    l._uploaded = url;
  }));
  let thumbUrl = p._thumb || null;
  if (thumb || !thumbUrl) thumbUrl = p._thumb = await uploadImage(await toBlob(p.thumbnail(320), 'image/jpeg', 0.85).catch(() => toBlob(p.thumbnail(320))));
  return {
    v: 1, w: p.w, h: p.h,
    layers: p.layers.map((l) => ({ ...l.meta(), src: l.src || l._uploaded || null })),
    thumb: thumbUrl,
  };
}

let saveTimer = 0;
let saving = null;
let dirty = false;
let saveFailed = false; // the last save did not work
let restoring = false; // the next save keeps a version first (after Wiederherstellen)
const setSaved = (text, error = false) => {
  const s = $('saved');
  s.textContent = text;
  s.classList.toggle('error', error);
};
function scheduleSave() {
  if (!openDoc) return;
  dirty = true;
  setSaved(txt('Nicht gespeichert'));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => save(), 2500);
}
/** Save now (waits for a save already running). force: overwrite someone else's newer save. */
async function save(force = false) {
  clearTimeout(saveTimer);
  while (saving) await saving;
  if (!openDoc || !dirty) return;
  const doc = openDoc;
  const p = ed.painting;
  dirty = false;
  const mine = (saving = (async () => {
    setSaved(txt('Speichert …'));
    try {
      const data = await serialize(p);
      const meta = await savePainting(doc.id, force ? { data, force: true } : { data, version: doc.version, snapshot: restoring });
      restoring = false;
      Object.assign(doc, meta);
      saveFailed = false;
      if (!dirty) setSaved(txt('Gespeichert'));
    } catch (err) {
      dirty = true;
      saveFailed = true;
      if (err.status === 409) {
        setSaved(txt('Konflikt'), true);
        if (confirm(txt`Das Bild wurde inzwischen in einem anderen Fenster gespeichert.\n\nOK: deine Fassung trotzdem speichern (die andere bleibt unter Versionen).\nAbbrechen: die neuere Fassung laden.`)) {
          saving = null;
          return save(true);
        }
        dirty = false;
        saveFailed = false;
        openPicture(doc.id, true);
      } else {
        setSaved(err.status === 413 ? txt('Zu groß') : txt('Nicht gespeichert'), true);
        if (err.status === 413) alert(err.message);
        else saveTimer = setTimeout(() => save(), 10000);
      }
    }
  })());
  try { await mine; } finally { if (saving === mine) saving = null; }
}
/** Before leaving the document: save everything. false: that failed, and the person would rather stay. */
async function saveBeforeLeaving(wanted) {
  const doc = openDoc;
  finishTyping();
  ed.finish();
  saveFailed = false;
  const left = await settle({
    here: () => openDoc === doc && wanted(),
    unsaved: () => dirty || !!saving,
    save: async () => { await save(); finishTyping(); ed.finish(); }, // more may have been changed while waiting
    failed: () => saveFailed,
  });
  if (left && openDoc === doc && wanted()) {
    clearTimeout(saveTimer);
    dirty = false;
  }
  return left;
}
addEventListener('visibilitychange', () => { if (document.hidden && dirty) save(); });
addEventListener('beforeunload', (e) => {
  finishTyping();
  if (dirty || saving) { save(); e.preventDefault(); e.returnValue = ''; }
});

// ---------------------------------------------------------------- loading

async function loadLayers(data) {
  const p = new Painting(data.w, data.h);
  await Promise.all(data.layers.map(async (meta, i) => {
    const layer = new Layer(data.w, data.h, { ...meta });
    if (meta.src) {
      const res = await fetch(meta.src);
      if (!res.ok) throw new Error(txt`Ebene „${meta.name}“ konnte nicht geladen werden`);
      layer.ctx.drawImage(await createImageBitmap(await res.blob()), 0, 0);
      layer.src = meta.src;
    }
    p.layers[i] = layer;
  }));
  p.active = p.layers.length - 1;
  p._thumb = data.thumb || null;
  return p;
}

let routeSeq = 0;
async function openPicture(id, reload = false) {
  const seq = ++routeSeq;
  show('loading');
  try {
    let painting;
    let doc;
    if (pendingPainting?.id === id && !reload) {
      doc = await getPainting(id);
      painting = pendingPainting.painting;
      painting._thumb = doc.data.thumb;
      painting.layers.forEach((l, i) => { if (!l.src) l.src = doc.data.layers[i]?.src || null; });
    } else {
      doc = await getPainting(id);
      painting = await loadLayers(doc.data);
    }
    pendingPainting = null;
    if (seq !== routeSeq) return;
    openDoc = { ...doc, data: undefined };
    dirty = false;
    setSaved(txt('Gespeichert'));
    $('title').textContent = doc.name;
    document.title = txt`${doc.name} · Zeichnen`;
    show('paint');
    ed.setPainting(painting);
  } catch (err) {
    if (seq !== routeSeq) return;
    openDoc = null;
    show('home');
    homeError(err.message);
    loadList();
  }
}

async function route() {
  const id = parseHash();
  if (openDoc && openDoc.id !== id) {
    const left = await saveBeforeLeaving(() => parseHash() === id);
    if (parseHash() !== id) return; // went on elsewhere while saving
    if (!left) {
      history.replaceState(null, '', `#${openDoc.id}`);
      return show('paint');
    }
  }
  if (id === null) {
    openDoc = null;
    ++routeSeq;
    document.title = txt('Zeichnen');
    show('home');
    loadList();
    return;
  }
  if (openDoc?.id === id) {
    ++routeSeq; // another picture may still be loading
    return show('paint');
  }
  openPicture(id);
}
addEventListener('hashchange', route);

// Pick up what was changed in another window when coming back, and now and then while open.
// The open picture is only replaced when nothing of yours would be lost (see ed.busy).
const quiet = () => !dirty && !saving && !ed.busy() && !document.querySelector('dialog[open], .popmenu:not([hidden])');
let refreshing = false;
async function refreshPicture() {
  const doc = openDoc;
  if (!doc || refreshing || !quiet()) return;
  refreshing = true;
  try {
    const fresh = await getPainting(doc.id);
    if (openDoc !== doc || fresh.version <= doc.version || !quiet()) return;
    const painting = await loadLayers(fresh.data);
    if (openDoc !== doc || !quiet()) return;
    openDoc = { ...fresh, data: undefined };
    $('title').textContent = fresh.name;
    document.title = txt`${fresh.name} · Zeichnen`;
    ed.setPainting(painting, { keepView: true });
    setSaved(txt('Gespeichert'));
    ed.toast(txt('Das Bild wurde in einem anderen Fenster geändert'));
  } catch { /* offline or gone: keep what we have */ } finally {
    refreshing = false;
  }
}
const refresh = () => {
  if (document.hidden) return;
  if (document.body.dataset.view === 'paint') refreshPicture();
  else if (document.body.dataset.view === 'home' && !document.querySelector('dialog[open]')) loadList();
};
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 30000);
$('btn-back').addEventListener('click', (e) => { e.preventDefault(); location.hash = ''; });

$('title').addEventListener('click', async () => {
  if (!openDoc) return;
  const name = prompt(txt('Name des Bildes:'), openDoc.name)?.trim().replace(/\s+/g, ' ');
  if (!name || name === openDoc.name) return;
  try {
    await save();
    const meta = await savePainting(openDoc.id, { name: name.slice(0, 120), version: openDoc.version });
    Object.assign(openDoc, meta);
    $('title').textContent = openDoc.name;
    document.title = txt`${openDoc.name} · Zeichnen`;
  } catch (err) {
    alert(err.message);
  }
});

// ---------------------------------------------------------------- download, versions, save as

function downloadBlob(blob, filename) {
  const a = el('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const safeName = () => (openDoc?.name || txt('Bild')).replace(/[\\/:*?"<>|]+/g, '-');

async function download(type) {
  const p = ed.painting;
  try {
    if (type === 'ora') {
      const bytes = await writeOra(p, p.flatten(), p.thumbnail(256));
      return downloadBlob(new Blob([bytes], { type: 'image/openraster' }), `${safeName()}.ora`);
    }
    const mime = `image/${type}`;
    // JPEG has no transparency: white shows through.
    const flat = p.flatten(type === 'jpeg' ? '#ffffff' : null);
    downloadBlob(await toBlob(flat, mime, 0.92), `${safeName()}.${type === 'jpeg' ? 'jpg' : type}`);
  } catch (err) {
    alert(err.message);
  }
}

async function saveAs() {
  const name = prompt(txt('Speichern unter – Name des neuen Bildes:'), copyName(openDoc?.name || txt('Bild')))?.trim().replace(/\s+/g, ' ');
  if (!name) return;
  try {
    await save();
    const data = await serialize(ed.painting, { thumb: false });
    const meta = await createPainting(name.slice(0, 120), data);
    pendingPainting = { id: meta.id, painting: ed.painting };
    openDoc = null;
    location.hash = String(meta.id);
  } catch (err) {
    alert(err.message);
  }
}

async function openVersions() {
  if (!openDoc) return;
  await save();
  const list = el('ul', { class: 'versions' }, el('li', { class: 'muted' }, txt('Lädt …')));
  const { close } = dialog(txt('Versionen'), [el('p', { class: 'muted' }, txt('Frühere Fassungen dieses Bildes. Wiederherstellen macht die gewählte Fassung zur aktuellen – die jetzige bleibt hier erhalten.')), list], [{ label: txt('Schließen') }], { wide: true });
  try {
    const versions = await listVersions(openDoc.id);
    if (!versions.length) { list.replaceChildren(el('li', { class: 'muted' }, txt('Noch keine früheren Versionen. Sie entstehen beim Speichern, höchstens etwa eine pro Stunde.'))); return; }
    list.replaceChildren(...versions.map((v) => {
      const img = el('img', { class: 'version-thumb', alt: '' });
      getVersion(openDoc.id, v.id).then((full) => { if (full.data?.thumb) img.src = full.data.thumb; }).catch(() => {});
      return el('li', {}, img,
        el('span', { class: 'wb-text' }, el('span', { class: 'wb-name' }, fmtDate(v.saved_at))),
        el('button', { type: 'button', class: 'pill', onclick: async () => {
          if (!confirm(txt`Die Fassung vom ${fmtDate(v.saved_at)} wiederherstellen?`)) return;
          try {
            const full = await getVersion(openDoc.id, v.id);
            const painting = await loadLayers(full.data);
            ed.setPainting(painting);
            dirty = true;
            restoring = true;
            close();
            await save();
          } catch (err) { alert(err.message); }
        } }, txt('Wiederherstellen')));
    }));
  } catch (err) {
    list.replaceChildren(el('li', { class: 'home-error' }, err.message));
  }
}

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
$('themeBtn').addEventListener('click', () => {
  const order = ['auto', 'light', 'dark'];
  window.appTheme?.set(order[(order.indexOf(window.appTheme.get()) + 1) % order.length]);
});
addEventListener('themechange', () => { renderThemeBtn(); ed.render(); });
renderThemeBtn();

// The list header gets a line once the list scrolls under it.
$('home').addEventListener('scroll', (e) => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0), { passive: true });

// For looking into the editor from the browser console.
window.zeichnen = ed;
void isMac;
route();
