/**
 * Filme: the list of your movies (#), and
 * the editor (#<id>). Organised like Tabellen, Texte and Zeichnen. A save stores the list of clips,
 * titles and music; the videos themselves are kept once, in the background.
 */
import '../../shared/start.js';
import { txt, LOCALE } from '../../shared/lang.js';
import { createEditor } from './editor.js';
import { openExport } from './export-dialog.js';
import { drawMoment } from './compose.js';
import { duration, emptyMovie, fileName, layout, mediaOf, usedMedia } from './timeline.js';
import { fileOf, importFile, loadMedia, strip, typeOf, upload } from './media.js';
import { finishTyping, settle } from '../../shared/autosave.js';
import { countByFolder, folderChips, folderIcon, inFolder, loadFolders, openFolderMenu } from '../../shared/folders.js';
import { dialog, el, row, select } from '../../tables/js/ui.js';
import {
  createMovie, deleteMovie, getKind, getMovie, getVersion, listKind, listMovies, listVersions,
  saveMovie, uploadImage,
} from './store.js';

const $ = (id) => document.getElementById(id);
const KIND = 'movies';
let movies = [];
let folders = null;
let folderFilter = null;
let openDoc = null;          // { id, name, version, … } of the open movie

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
  docId: () => openDoc?.id,
  changed: () => scheduleSave(),
  added: () => startUploads(),
  newMovie: () => newMovieDialog(),
  openVideo: () => $('open-file').click(),
  export: () => openDoc && ed.movie.clips.length && (ed.pause(), openExport(ed.movie, openDoc.name, downloadBlob)),
  office: () => officeDialog(),
  versions: () => openVersions(),
  saveAs: () => saveAs(),
  download: (blob, ext) => downloadBlob(blob, `${safeName()}.${ext}`),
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
  const byOwner = movies;
  if (folders && folderFilter !== null && folderFilter !== 'none' && !folders.folders.some((f) => f.id === folderFilter)) folderFilter = null;
  if (folders) folderChips($('folder-chips'), folders, countByFolder(folders, KIND, byOwner), folderFilter, (value) => { folderFilter = value; renderList(); });
  const list = folders ? byOwner.filter((x) => inFolder(folders, KIND, x, folderFilter)) : byOwner;
  const empty = $('home-empty');
  empty.hidden = list.length > 0;
  empty.textContent = txt('Noch keine Filme. Lege einen neuen an oder öffne ein Video.');
  if (!list.length && byOwner.length) empty.textContent = folderFilter === 'none' ? txt('Alle Filme liegen in Ordnern.') : txt('In diesem Ordner sind keine Filme.');
  $('home-list').replaceChildren(...list.map((d) => {
    const folder = folders?.folderOf(KIND, d.id);
    return el('li', {},
      el('a', { class: 'wb-open', href: `#${d.id}`, title: txt`Zuletzt geändert ${fmtDate(d.updated_at)}` },
        d.thumb ? el('img', { class: 'movie-thumb', src: d.thumb, alt: '', loading: 'lazy' }) : el('span', { class: 'wb-icon', 'aria-hidden': 'true' }),
        el('span', { class: 'wb-text' },
          el('span', { class: 'wb-name' }, d.name),
          el('span', { class: 'wb-meta' }, fmtDate(d.updated_at)),
          folder && folderFilter === null ? el('span', { class: 'wb-tag wb-folder' }, folderIcon(12), folder.name) : null,
        ),
      ),
      folders ? el('button', { class: 'wb-btn', type: 'button', title: txt('In Ordner …'), 'aria-label': txt`${d.name} in einen Ordner legen`, onclick: (e) => openFolderMenu(e.currentTarget, folders, KIND, d.id, reloadFolders) }, folderIcon()) : null,
      el('button', { class: 'wb-btn', type: 'button', title: txt('Kopie anlegen'), 'aria-label': txt`Kopie von ${d.name} anlegen`, onclick: (e) => cloneMovie(d, e.currentTarget) }, icon(COPY_ICON)),
      el('button', {
        class: 'wb-btn wb-del', type: 'button',
        title: txt('Löschen'),
        'aria-label': txt`${d.name} löschen`,
        onclick: () => removeMovie(d),
      }, '×'),
    );
  }));
}

async function loadList() {
  try {
    [movies, folders] = await Promise.all([listMovies(), loadFolders().catch(() => folders)]);
    renderList();
    homeError('');
  } catch (err) {
    homeError(err.message);
  }
}

function copyName(name) {
  const base = name.replace(/ \((?:Kopie|copy)(?: \d+)?\)$/, '');
  const taken = new Set(movies.map((t) => t.name));
  let n = 1;
  let candidate;
  do candidate = txt`${base.slice(0, 100)} (Kopie${n > 1 ? ` ${n}` : ''})`;
  while (taken.has(candidate) && ++n);
  return candidate;
}

async function cloneMovie(d, btn) {
  btn.disabled = true;
  try {
    const doc = await getMovie(d.id);
    // The copy points at the same files: they never change.
    await createMovie(copyName(d.name), doc.data);
    await loadList();
  } catch (err) {
    homeError(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function removeMovie(d) {
  const question = txt`„${d.name}“ löschen?\n\nDas lässt sich nicht rückgängig machen.`;
  if (!confirm(question)) return;
  try {
    await deleteMovie(d.id);
    await loadList();
  } catch (err) {
    homeError(err.message);
  }
}



// ---------------------------------------------------------------- new and open

function newMovieDialog() {
  const name = el('input', { value: txt('Neuer Film'), maxlength: '120', 'aria-label': 'Name' });
  const shape = select({ 'aria-label': 'Format' }, [['auto', txt('Wie das erste Video')], ['1920x1080', txt('Quer 16:9 (Fernseher, Computer)')], ['1080x1920', txt('Hoch 9:16 (Handy)')], ['1080x1080', txt('Quadrat')]], 'auto');
  dialog(txt('Neuer Film'), [row('Name', name), row('Format', shape)], [
    { label: txt('Abbrechen') },
    { label: txt('Anlegen'), primary: true, onclick: () => {
      const [w, h] = shape.value === 'auto' ? [1920, 1080] : shape.value.split('x').map(Number);
      startNew(name.value.trim() || txt('Neuer Film'), emptyMovie(w, h), [], shape.value !== 'auto');
    } },
  ]);
  setTimeout(() => name.select(), 30);
}

/** Save a new movie and open it, then put the picked files in. */
let pendingFiles = null;
const fixedShape = new Set(); // movies whose shape was chosen, so the first video does not change it
async function startNew(name, movie, files = [], fixed = false) {
  if (openDoc && dirty) await save();
  show('loading');
  try {
    const meta = await createMovie(name.slice(0, 120), movie);
    pendingFiles = files.length ? { id: meta.id, files } : null;
    if (fixed) fixedShape.add(meta.id);
    location.hash = String(meta.id);
  } catch (err) {
    show(openDoc ? 'film' : 'home');
    (openDoc ? alert : homeError)(err.message);
  }
}
const openVideos = (files) => {
  const list = [...files].filter((f) => /^(video|image|audio)\//.test(typeOf(f)));
  if (!list.length) return (openDoc ? alert : homeError)(txt('Das ist kein Video. Es gehen MOV, MP4, M4V, WebM und MKV.'));
  homeError('');
  startNew(list[0].name.replace(/\.[^.]+$/, '') || 'Film', emptyMovie(), list);
};
$('home-new').addEventListener('click', newMovieDialog);
$('home-open').addEventListener('click', () => $('open-file').click());
$('open-file').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) openVideos(files);
});
// Drop videos on the list to open them as a new movie.
$('home').addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
$('home').addEventListener('drop', (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  openVideos(e.dataTransfer.files);
});

// ---------------------------------------------------------------- from the other office files

const SOURCES = { presentations: txt('Präsentation'), documents: 'Text', paintings: txt('Bild'), movies: 'Film' };
/** Pick a picture, video or sound that is already in a presentation, a text, a picture or another movie. */
async function officeDialog() {
  const doc = openDoc;
  const box = el('div', {}, el('p', { class: 'tdlg-hint' }, txt('Lädt …')));
  const { close } = dialog(txt('Aus Office hinzufügen'), [box], [{ label: txt('Schließen') }], { wide: true });
  const take = (url, name, kind) => ed.track(fetchFile(url, name, kind));
  const fetchFile = async (url, name, kind) => {
    close();
    ed.note(txt`„${name}“ wird geladen …`);
    try {
      const res = await fetch(url);
      if (!res.ok || res.redirected) throw new Error(txt('Die Datei konnte nicht geladen werden'));
      const blob = await res.blob();
      const { media } = await importFile(new File([blob], name, { type: blob.type || (kind === 'img' ? 'image/png' : 'video/mp4') }));
      if (openDoc?.id !== doc.id) return;
      // Unchanged files are kept already.
      if (media.size === blob.size) media.src = url;
      if (media.src) ed.setSrc(media.key, url);
      ed.addClips([media]);
    } catch (err) { alert(err.message); } finally { ed.note(''); }
  };
  const showDocs = async () => {
    try {
      const lists = await Promise.all(Object.keys(SOURCES).map((k) => listKind(k)));
      const all = Object.keys(SOURCES).flatMap((kind, i) => lists[i].filter((d) => !(kind === 'movies' && d.id === doc.id)).map((d) => ({ kind, d }))).sort((a, b) => b.d.updated_at.localeCompare(a.d.updated_at));
      box.replaceChildren(all.length ? el('ul', { class: 'pick' }, ...all.map(({ kind, d }) => el('li', {}, el('button', { type: 'button', class: 'pick-doc', onclick: () => showFiles(kind, d) }, el('span', {}, d.name), el('small', {}, `${SOURCES[kind]} · ${fmtDate(d.updated_at)}`))))) : el('p', { class: 'tdlg-hint' }, txt('Noch keine Dateien in Office.')));
    } catch (err) { box.replaceChildren(el('p', { class: 'ex-warn' }, err.message)); }
  };
  const showFiles = async (kind, d) => {
    box.replaceChildren(el('p', { class: 'tdlg-hint' }, txt('Lädt …')));
    try {
      const full = await getKind(kind, d.id);
      const back = el('button', { type: 'button', class: 'pill small', onclick: showDocs }, txt('‹ Zurück'));
      if (kind === 'paintings') {
        // The finished picture, all layers together.
        const { Layer, Painting } = await import('../../drawing/js/painting.js');
        const p = new Painting(full.data.w, full.data.h);
        await Promise.all(full.data.layers.map(async (meta, i) => {
          const l = (p.layers[i] = new Layer(p.w, p.h, { ...meta }));
          if (meta.src) l.ctx.drawImage(await createImageBitmap(await (await fetch(meta.src)).blob()), 0, 0);
        }));
        const blob = await new Promise((r) => p.flatten().toBlob(r, 'image/png'));
        const url = URL.createObjectURL(blob);
        box.replaceChildren(back, el('div', { class: 'pick-files', style: { marginTop: '10px' } }, el('button', { type: 'button', onclick: () => { close(); ed.addFiles([new File([blob], `${d.name}.png`, { type: 'image/png' })]); } }, el('img', { src: url, alt: '' }), d.name)));
        return;
      }
      const names = new Map((full.data.media || []).filter((m) => m.src).map((m) => [m.src, m]));
      if (full.data.thumb) names.set(full.data.thumb, null);
      const urls = [...new Set(JSON.stringify(full.data).match(/\.\.\/files\/(?:img|media)\/[0-9a-f-]{36}/g) || [])].filter((u) => names.get(u) !== null);
      const items = await Promise.all(urls.map(async (url, i) => {
        const type = names.get(url)?.type || (url.includes('/img/') ? 'image/' : (await fetch(url, { method: 'HEAD' }).catch(() => null))?.headers.get('content-type') || 'video/');
        const what = type.split('/')[0];
        const name = names.get(url)?.name || `${d.name} – ${{ image: txt('Bild'), video: 'Video', audio: txt('Ton') }[what] || txt('Datei')} ${i + 1}`;
        const pic = what === 'image' ? el('img', { src: url, alt: '', loading: 'lazy' }) : what === 'audio' ? el('span', { class: 'sound', 'aria-hidden': 'true' }, '♪') : el('video', { src: `${url}#t=0.5`, muted: true, preload: 'metadata', playsinline: true });
        return el('button', { type: 'button', onclick: () => take(url, name, url.includes('/img/') ? 'img' : 'media') }, pic, name);
      }));
      box.replaceChildren(back, items.length ? el('div', { class: 'pick-files', style: { marginTop: '10px' } }, ...items) : el('p', { class: 'tdlg-hint' }, txt('Darin sind keine Bilder, Videos oder Töne.')));
    } catch (err) { box.replaceChildren(el('p', { class: 'ex-warn' }, err.message)); }
  };
  showDocs();
}

// ---------------------------------------------------------------- keeping the files

let uploading = false;
let retryTimer = 0;
/** Keep what is not in the database yet, one file after the other. */
async function startUploads() {
  clearTimeout(retryTimer);
  if (uploading) return;
  uploading = true;
  let failed = false;
  try {
    for (;;) {
      const doc = openDoc;
      const m = doc && ed.movie && usedMedia(ed.movie).find((x) => !x.src && fileOf(x) && typeof ed.uploads.get(x.key) !== 'string');
      if (!m) break;
      ed.uploads.set(m.key, 0);
      ed.renderMedia();
      try {
        const src = await upload(m);
        ed.uploads.delete(m.key);
        if (openDoc === doc) { ed.setSrc(m.key, src); scheduleSave(); }
      } catch (err) {
        ed.uploads.set(m.key, err.message);
        failed = true;
        if (openDoc === doc) ed.renderMedia();
      }
    }
  } finally { uploading = false; }
  // Try again later, e.g. when there is room again.
  if (failed) retryTimer = setTimeout(retryUploads, 30000);
}
function retryUploads() {
  for (const [k, v] of ed.uploads) if (typeof v === 'string') ed.uploads.delete(k);
  startUploads();
}
/** Wait until no file is being copied any more. */
async function uploadsDone() {
  if (uploading) setSaved(txt('Speichert …'));
  while (uploading) await new Promise((r) => setTimeout(r, 100));
}
/** Files of the open movie that are not in the database (yet). */
const notKept = () => !!ed.movie && usedMedia(ed.movie).some((m) => !m.src && fileOf(m));

// ---------------------------------------------------------------- saving

/** A small picture of the first clip for the list; keeps the old one while the clip looks the same. */
let thumbFor = '';
async function thumbnail(p) {
  const e = layout(p)[0];
  if (!e) { thumbFor = ''; return null; }
  const m = mediaOf(p, e.clip);
  const key = JSON.stringify([m.key, e.clip.in, e.clip.rot, e.clip.fit, p.w, p.h, p.bg]);
  if (key === thumbFor && p.thumb) return p.thumb;
  const s = strip(m, () => {});
  if (!s?.ready || !s.list.length) { if (s && !s.ready) s.watch.add(() => s.ready && scheduleSave()); return p.thumb || null; }
  const k = 240 / Math.max(p.w, p.h);
  const c = el('canvas', { width: Math.max(2, Math.round(p.w * k)), height: Math.max(2, Math.round(p.h * k)) });
  const img = s.list[Math.min(s.list.length - 1, Math.floor(e.clip.in / s.step))];
  drawMoment(c.getContext('2d'), c.width, c.height, { ...p, titles: [] }, [{ ...e, tin: 0 }], e.start, () => ({ img, w: img.width, h: img.height, rot: 0 }));
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  const url = await uploadImage(blob).catch(() => null);
  if (url) thumbFor = key;
  return url || p.thumb || null;
}
async function serialize(p) {
  p.thumb = await thumbnail(p);
  return structuredClone({ v: 1, w: p.w, h: p.h, fps: p.fps, bg: p.bg, media: usedMedia(p), clips: p.clips, titles: p.titles, music: p.music, thumb: p.thumb });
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
  saveTimer = setTimeout(() => save(), 2000);
}
/** Save now (waits for a save already running). force: overwrite someone else's newer save. */
async function save(force = false) {
  clearTimeout(saveTimer);
  while (saving) await saving;
  if (!openDoc || !dirty) return;
  const doc = openDoc;
  const p = ed.movie;
  dirty = false;
  const mine = (saving = (async () => {
    setSaved(txt('Speichert …'));
    try {
      const data = await serialize(p);
      const meta = await saveMovie(doc.id, force ? { data, force: true } : { data, version: doc.version, snapshot: restoring });
      restoring = false;
      Object.assign(doc, meta);
      saveFailed = false;
      if (!dirty) setSaved(txt('Gespeichert'));
    } catch (err) {
      dirty = true;
      saveFailed = true;
      if (err.status === 409) {
        setSaved(txt('Konflikt'), true);
        if (confirm(txt`Der Film wurde inzwischen in einem anderen Fenster gespeichert.\n\nOK: deine Fassung trotzdem speichern (die andere bleibt unter Versionen).\nAbbrechen: die neuere Fassung laden.`)) {
          saving = null;
          return save(true);
        }
        dirty = false;
        saveFailed = false;
        openMovie(doc.id);
      } else {
        setSaved(err.status === 413 ? txt('Zu groß') : txt('Nicht gespeichert'), true);
        if (err.status === 413 || err.status === 400) alert(err.message);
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
  if (notKept() && !uploading) retryUploads();
  saveFailed = false;
  const left = await settle({
    here: () => openDoc === doc && wanted(),
    unsaved: () => ed.opening() || dirty || !!saving || uploading || notKept(),
    save: async () => {
      // A picked file counts as saved once its copy is in the database and the movie names it.
      if (ed.opening()) await ed.opened();
      else if (uploading) await uploadsDone();
      else if (dirty || saving) await save();
      else saveFailed = true;
      finishTyping(); // more may have been changed while waiting
    },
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
  if (dirty || saving || uploading || ed.opening()) { save(); e.preventDefault(); e.returnValue = ''; }
});

// ---------------------------------------------------------------- loading

/** Bring up the movie's files one by one; the editor shows what is there. */
async function loadFiles(doc) {
  for (const m of usedMedia(ed.movie)) {
    if (openDoc !== doc) return;
    const s = ed.state(m);
    s.failed = '';
    try {
      const f = await loadMedia(m);
      if (!m.w && f.w) { m.w = f.w; m.h = f.h; }
    } catch (err) { s.failed = err.message; }
    if (openDoc === doc) ed.filesChanged();
  }
}

let routeSeq = 0;
async function openMovie(id) {
  const seq = ++routeSeq;
  show('loading');
  try {
    const doc = await getMovie(id);
    if (seq !== routeSeq) return;
    openDoc = { ...doc, data: undefined };
    dirty = false;
    thumbFor = '';
    setSaved(txt('Gespeichert'));
    $('title').textContent = doc.name;
    document.title = txt`${doc.name} · Filme`;
    show('film');
    ed.setMovie(doc.data);
    ed.fixedShape = fixedShape.has(id);
    const mine = openDoc;
    if (pendingFiles?.id === id) {
      const { files } = pendingFiles;
      pendingFiles = null;
      await ed.addFiles(files);
    } else {
      await loadFiles(mine);
      startUploads();
    }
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
    ed.pause();
    const left = await saveBeforeLeaving(() => parseHash() === id);
    if (parseHash() !== id) return; // went on elsewhere while saving
    if (!left) {
      history.replaceState(null, '', `#${openDoc.id}`);
      return show('film');
    }
  }
  if (id === null) {
    openDoc = null;
    ++routeSeq;
    document.title = txt('Filme');
    show('home');
    ed.close();
    loadList();
    return;
  }
  if (openDoc?.id === id) {
    ++routeSeq; // another movie may still be loading
    return show('film');
  }
  openMovie(id);
}
addEventListener('hashchange', route);

// Pick up what was changed in another window when coming back, and now and then while open.
// The open movie is only replaced when nothing of yours would be lost (see ed.busy).
const quiet = () => !dirty && !saving && !uploading && !ed.opening() && !ed.busy() && !document.querySelector('dialog[open], .popmenu:not([hidden])');
let refreshing = false;
async function refreshMovie() {
  const doc = openDoc;
  if (!doc || refreshing || !quiet()) return;
  refreshing = true;
  try {
    const fresh = await getMovie(doc.id);
    if (openDoc !== doc || fresh.version <= doc.version || !quiet()) return;
    openDoc = { ...fresh, data: undefined };
    $('title').textContent = fresh.name;
    document.title = txt`${fresh.name} · Filme`;
    ed.setMovie(fresh.data, { keepTime: true });
    setSaved(txt('Gespeichert'));
    ed.toast(txt('Der Film wurde in einem anderen Fenster geändert'));
    loadFiles(openDoc);
  } catch { /* offline or gone: keep what we have */ } finally {
    refreshing = false;
  }
}
const refresh = () => {
  if (document.hidden) return;
  if (document.body.dataset.view === 'film') refreshMovie();
  else if (document.body.dataset.view === 'home' && !document.querySelector('dialog[open]')) loadList();
};
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 30000);
$('btn-back').addEventListener('click', (e) => { e.preventDefault(); location.hash = ''; });

$('title').addEventListener('click', async () => {
  if (!openDoc) return;
  const name = prompt(txt('Name des Films:'), openDoc.name)?.trim().replace(/\s+/g, ' ');
  if (!name || name === openDoc.name) return;
  try {
    if (dirty || saving) await save();
    const meta = await saveMovie(openDoc.id, { name: name.slice(0, 120), version: openDoc.version });
    Object.assign(openDoc, meta);
    $('title').textContent = openDoc.name;
    document.title = txt`${openDoc.name} · Filme`;
  } catch (err) {
    alert(err.message);
  }
});

// ---------------------------------------------------------------- download, versions, save as

function downloadBlob(blob, filename) {
  const a = el('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
}
const safeName = () => fileName(openDoc?.name);

async function saveAs() {
  const name = prompt(txt('Speichern unter – Name des neuen Films:'), copyName(openDoc?.name || 'Film'))?.trim().replace(/\s+/g, ' ');
  if (!name) return;
  try {
    await ed.opened();
    await uploadsDone(); // or the copy would not know its files
    await save();
    const meta = await createMovie(name.slice(0, 120), await serialize(ed.movie));
    location.hash = String(meta.id);
  } catch (err) {
    alert(err.message);
  }
}

async function openVersions() {
  if (!openDoc) return;
  await save();
  const list = el('ul', { class: 'versions' }, el('li', { class: 'muted' }, txt('Lädt …')));
  const { close } = dialog(txt('Versionen'), [el('p', { class: 'muted' }, txt('Frühere Fassungen dieses Films. Wiederherstellen macht die gewählte Fassung zur aktuellen – die jetzige bleibt hier erhalten.')), list], [{ label: txt('Schließen') }], { wide: true });
  try {
    const versions = await listVersions(openDoc.id);
    if (!versions.length) { list.replaceChildren(el('li', { class: 'muted' }, txt('Noch keine früheren Versionen. Sie entstehen beim Speichern, höchstens etwa eine pro Stunde.'))); return; }
    list.replaceChildren(...versions.map((v) => {
      const img = el('img', { class: 'version-thumb', alt: '' });
      const meta = el('span', { class: 'wb-meta' });
      getVersion(openDoc.id, v.id).then((full) => {
        if (full.data?.thumb) img.src = full.data.thumb;
        meta.textContent = txt`${full.data.clips.length} Clips, ${Math.round(duration(full.data))} s`;
      }).catch(() => {});
      return el('li', {}, img,
        el('span', { class: 'wb-text' }, el('span', { class: 'wb-name' }, fmtDate(v.saved_at)), meta),
        el('button', { type: 'button', class: 'pill', onclick: async () => {
          if (!confirm(txt`Die Fassung vom ${fmtDate(v.saved_at)} wiederherstellen?`)) return;
          try {
            const full = await getVersion(openDoc.id, v.id);
            ed.setMovie(full.data);
            dirty = true;
            restoring = true;
            close();
            await save();
            loadFiles(openDoc);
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
addEventListener('themechange', () => { renderThemeBtn(); ed.draw(); });
renderThemeBtn();

// The list header gets a line once the list scrolls under it.
$('home').addEventListener('scroll', (e) => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0), { passive: true });

// For looking into the editor from the browser console.
window.filme = ed;
route();
