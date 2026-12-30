/**
 * The start page: the six apps with the number of documents in each, folders (topics), backup. #ordner-<id> shows one folder: its texts, tables and presentations together.
 */
import { KINDS, askNewFolder, deleteFolder, folderIcon, loadFolders, openFolderMenu, putInFolder, renameFolder } from './folders.js';
import './worker.js';
import { txt, LOCALE, LANG, chooseLang } from './lang.js';
import { list, tidy } from './db.js';
import { makeBackup, readBackup } from './backup.js';
import { author, setAuthor } from './author.js';
import { dialog, el } from '../tables/js/ui.js';

const $ = (id) => document.getElementById(id);
const COUNT_IDS = { documents: 'n-texte', workbooks: 'n-tabellen', presentations: 'n-praes', paintings: 'n-zeichnen', models: 'n-modellieren', movies: 'n-filme' };
/** The app tiles' icons, small, for the files in a folder. */
const KIND_ICONS = Object.fromEntries(
  Object.entries(KINDS).map(([k, { app }]) => [k, document.querySelector(`.app-tile[href="${app}"] svg`).outerHTML]),
);
const fmtDate = (sqlUtc) =>
  new Date(sqlUtc.replace(' ', 'T') + 'Z').toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const small = (s) => (LANG === 'en' && !/^3D/.test(s) ? s.toLowerCase() : s); // 1 text, 2 texts
const plural = (n, one, many) => (n === 1 ? `1 ${small(one)}` : `${n} ${small(many)}`);

let files = { documents: [], workbooks: [], presentations: [], paintings: [], models: [], movies: [] };
let state = null;

function showError(id, msg) {
  const p = $(id);
  p.textContent = msg;
  p.hidden = !msg;
}

async function load() {
  try {
    const [d, w, p, z, m, v, f] = await Promise.all([list('documents'), list('workbooks'), list('presentations'), list('paintings'), list('models'), list('movies'), loadFolders()]);
    files = { documents: d, workbooks: w, presentations: p, paintings: z, models: m, movies: v };
    state = f;
    for (const [kind, id] of Object.entries(COUNT_IDS)) $(id).textContent = plural(files[kind].length, KINDS[kind].label, KINDS[kind].many);
    showError('home-error', '');
    render();
  } catch (err) {
    showError('home-error', err.message);
  }
}

/** The files you can open in folder `id`, newest first. */
function filesIn(id) {
  const out = [];
  for (const kind of Object.keys(KINDS)) for (const d of files[kind]) if (state.folderOf(kind, d.id)?.id === id) out.push({ kind, d });
  return out.sort((a, b) => b.d.updated_at.localeCompare(a.d.updated_at));
}

const currentFolder = () => {
  const m = location.hash.match(/^#ordner-(\d+)$/);
  return m && state?.folders.find((f) => f.id === Number(m[1]));
};

function render() {
  if (!state) return;
  const folder = currentFolder();
  $('start').hidden = !!folder;
  $('folder-view').hidden = !folder;
  $('page-title').textContent = folder ? folder.name : 'Office';
  document.title = folder ? `${folder.name} · Office` : 'Office';
  // In a folder an arrow before the title leads back to Office.
  $('back').hidden = !folder;
  if (folder) return renderFolder(folder);
  $('folders-empty').hidden = state.folders.length > 0;
  $('folder-grid').replaceChildren(...state.folders.map((f) => {
    const inside = filesIn(f.id);
    const parts = Object.keys(KINDS).map((k) => [k, inside.filter((x) => x.kind === k).length]).filter(([, n]) => n);
    return el('li', {}, el('a', { class: 'folder-tile', href: `#ordner-${f.id}` },
      folderIcon(30),
      el('span', { class: 'folder-name' }, f.name),
      el('span', { class: 'folder-meta' }, parts.length ? parts.map(([k, n]) => plural(n, KINDS[k].label, KINDS[k].many)).join(' · ') : txt('leer'))));
  }));
}

function renderFolder(folder) {
  const inside = filesIn(folder.id);
  $('folder-empty').hidden = inside.length > 0;
  $('folder-list').replaceChildren(...inside.map(({ kind, d }) => {
    const ic = document.createElement('span');
    ic.innerHTML = KIND_ICONS[kind];
    ic.firstChild.classList.add('kind-icon');
    return el('li', {},
      el('a', { class: 'wb-open', href: `${KINDS[kind].app}#${d.id}` },
        ic.firstChild,
        el('span', { class: 'wb-text' },
          el('span', { class: 'wb-name' }, d.name),
          el('span', { class: 'wb-meta' }, `${KINDS[kind].label} · ${fmtDate(d.updated_at)}`))),
      el('button', { class: 'wb-btn', type: 'button', title: txt('In anderen Ordner …'), 'aria-label': txt`${d.name} in einen anderen Ordner legen`, onclick: (e) => openFolderMenu(e.currentTarget, state, kind, d.id, load) }, folderIcon()),
      el('button', { class: 'wb-btn wb-del', type: 'button', title: txt('Aus dem Ordner nehmen'), 'aria-label': txt`${d.name} aus dem Ordner nehmen`, onclick: () => move(kind, d.id, null) }, '×'));
  }));
}

async function move(kind, id, folder) {
  try {
    await putInFolder(kind, id, folder);
    await load();
  } catch (err) {
    showError('folder-error', err.message);
  }
}

/** Pick files (of all apps) that aren't in this folder yet. */
function openAddDialog(folder) {
  const boxes = [];
  const groups = Object.keys(KINDS).map((kind) => {
    const list = files[kind].filter((d) => state.folderOf(kind, d.id)?.id !== folder.id);
    if (!list.length) return null;
    return [
      el('h3', {}, KINDS[kind].many),
      ...list.map((d) => {
        const cb = el('input', { type: 'checkbox' });
        boxes.push([cb, kind, d]);
        const other = state.folderOf(kind, d.id);
        return el('label', {}, cb, el('span', {}, d.name), el('small', {}, other ? txt`in „${other.name}“` : fmtDate(d.updated_at)));
      }),
    ];
  }).filter(Boolean);
  dialog(txt`Zu „${folder.name}“ hinzufügen`, [
    groups.length ? el('div', { class: 'add-list' }, ...groups.flat()) : el('p', { class: 'tdlg-hint' }, txt('Alle deine Dateien sind schon in diesem Ordner.')),
    el('p', { class: 'tdlg-hint' }, txt('Eine Datei liegt in höchstens einem Ordner; aus einem anderen wird sie hierher verschoben.')),
  ], [
    { label: txt('Abbrechen') },
    {
      label: txt('Hinzufügen'),
      primary: true,
      onclick: (close) => {
        const picked = boxes.filter(([cb]) => cb.checked);
        close();
        Promise.all(picked.map(([, kind, d]) => putInFolder(kind, d.id, folder.id)))
          .catch((err) => showError('folder-error', err.message))
          .then(load);
      },
    },
  ], { wide: true });
}

$('new-folder').onclick = async () => {
  const f = await askNewFolder();
  if (f) {
    await load();
    location.hash = `#ordner-${f.id}`;
  }
};
$('f-add').onclick = () => currentFolder() && openAddDialog(currentFolder());
$('f-rename').onclick = async () => {
  const folder = currentFolder();
  const name = folder && prompt(txt('Neuer Name des Ordners:'), folder.name)?.trim();
  if (!name || name === folder.name) return;
  try {
    await renameFolder(folder.id, name);
    await load();
  } catch (err) {
    showError('folder-error', err.message);
  }
};
$('f-delete').onclick = async () => {
  const folder = currentFolder();
  if (!folder || !confirm(txt`Den Ordner „${folder.name}“ löschen?\n\nDie Dateien darin bleiben erhalten, sie liegen dann nur in keinem Ordner mehr.`)) return;
  try {
    await deleteFolder(folder.id);
    location.hash = '';
    await load();
  } catch (err) {
    showError('folder-error', err.message);
  }
};
addEventListener('hashchange', () => {
  showError('folder-error', '');
  render();
  scrollTo(0, 0);
  $('home').scrollTop = 0;
});
document.addEventListener('visibilitychange', () => !document.hidden && load());
$('home').addEventListener('scroll', (e) => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0), { passive: true });
load().then(dataState);

// ---------------------------------------------------------------- backup, name

const LAST = 'gbof.backup';
const lastBackup = () => { try { return Number(localStorage.getItem(LAST)) || 0; } catch { return 0; } };
const megabytes = (n) => (n < 1e6 ? txt('unter 1 MB') : n < 1e9 ? `${Math.round(n / 1e6)} MB` : `${(n / 1e9).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} GB`);
async function dataState() {
  const at = lastBackup();
  const days = Math.floor((Date.now() - at) / 86400e3);
  const count = Object.values(files).reduce((n, l) => n + l.length, 0);
  const parts = [at ? (days < 1 ? txt('Letzte Sicherung: heute') : days === 1 ? txt('Letzte Sicherung: gestern') : txt`Letzte Sicherung: vor ${days} Tagen`) : count ? txt('Noch nie gesichert') : txt('Noch keine Dateien')];
  const used = (await navigator.storage?.estimate?.().catch(() => null))?.usage;
  if (used && count) parts.push(`belegt ${megabytes(used)}`);
  $('data-state').textContent = parts.join(' · ');
}
$('backup').onclick = async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  $('data-state').textContent = txt('Wird gesichert …');
  try {
    const blob = await makeBackup();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Office ${new Date().toISOString().slice(0, 10)}.gboffice`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    try { localStorage.setItem(LAST, String(Date.now())); } catch { /* private window */ }
    await dataState();
  } catch (err) { $('data-state').textContent = txt`Das Sichern hat nicht geklappt: ${err.message}`; } finally { btn.disabled = false; }
};
$('restore').onclick = () => $('restore-file').click();
$('restore-file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('data-state').textContent = txt('Wird eingelesen …');
  try {
    const r = await readBackup(file, (name) => txt`${name.slice(0, 100)} (Sicherung)`);
    await load();
    $('data-state').textContent = [
      r.added ? plural(r.added, txt('Datei eingelesen'), txt('Dateien eingelesen')) : '',
      r.copies ? txt`${r.copies} als Kopie, weil sie hier inzwischen geändert wurden` : '',
      r.same ? txt`${r.same} waren schon da` : '',
      r.bad ? txt`${r.bad} ließen sich nicht lesen` : '',
    ].filter(Boolean).join(' · ') || txt('Die Sicherung ist leer');
  } catch (err) { $('data-state').textContent = txt`Das Einlesen hat nicht geklappt: ${err.message}`; }
};
for (const b of document.querySelectorAll('.lang button')) {
  b.setAttribute('aria-pressed', String(b.dataset.lang === LANG));
  b.onclick = () => chooseLang(b.dataset.lang);
}
$('author').onclick = () => {
  const name = prompt(txt('Dein Name steht an Kommentaren und verfolgten Änderungen, auch in Word- und PowerPoint-Dateien:'), author());
  if (name !== null) setAuthor(name);
};
// Once a day: forget pictures and videos no document uses any more.
try {
  if (Date.now() - (Number(localStorage.getItem('gbof.tidy')) || 0) > 86400e3) setTimeout(() => tidy().then(() => localStorage.setItem('gbof.tidy', String(Date.now()))).catch(() => {}), 4000);
} catch { /* private window */ }

// Light / dark / automatic (theme.js).
const ICONS = {
  auto: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  dark: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
};
const LABELS = { auto: txt('Design: automatisch'), light: txt('Design: hell'), dark: txt('Design: dunkel') };
function renderThemeBtn() {
  const btn = $('themeBtn');
  const pref = window.appTheme?.get() ?? 'auto';
  btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[pref]}</svg>`;
  btn.setAttribute('aria-label', LABELS[pref]);
  btn.title = LABELS[pref];
}
$('themeBtn').onclick = () => {
  const order = ['auto', 'light', 'dark'];
  window.appTheme?.set(order[(order.indexOf(window.appTheme.get()) + 1) % order.length]);
};
addEventListener('themechange', renderThemeBtn);
addEventListener('storage', renderThemeBtn);
renderThemeBtn();
