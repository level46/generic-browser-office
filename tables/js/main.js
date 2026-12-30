/**
 * Tabellen: the list of your tables (#),
 * and the editor (#<id>).
 */
import '../../shared/start.js';
import { txt, LOCALE, EN } from '../../shared/lang.js';
import { App } from './app.js';
import { countByFolder, folderChips, folderIcon, inFolder, loadFolders, openFolderMenu } from '../../shared/folders.js';
import { TEMPLATES } from './templates.js';
import { dialog, row } from './ui.js';
import { readFile } from './io.js';
import { copyWorkbook, createWorkbook, deleteWorkbook, getWorkbook, listWorkbooks } from './store.js';

// The English version writes dates and euros in another way.
if (EN) for (const o of document.querySelectorAll('#fmt [data-en]')) o.value = o.dataset.en;

const $ = (id) => document.getElementById(id);
const app = new App();
app.onImport = importFile;

let tables = [];
let openDoc = null; // the table open in the editor: { id, name }

const show = (view) => {
  document.body.dataset.view = view;
  // The editor's own heading and the list heading may need refitting.
  dispatchEvent(new Event('resize'));
};

const currentId = () => {
  const id = Number(location.hash.slice(1));
  return Number.isInteger(id) && id > 0 ? id : null;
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
  const byOwner = tables;
  if (folders && folderFilter !== null && folderFilter !== 'none' && !folders.folders.some((f) => f.id === folderFilter)) folderFilter = null;
  if (folders) folderChips($('folder-chips'), folders, countByFolder(folders, 'workbooks', byOwner), folderFilter, (value) => {
    folderFilter = value;
    renderList();
  });
  const list = folders ? byOwner.filter((x) => inFolder(folders, 'workbooks', x, folderFilter)) : byOwner;

  const empty = $('home-empty');
  empty.hidden = list.length > 0;
  empty.textContent = txt('Noch keine Tabellen. Lege eine neue an oder importiere eine Datei.');
  if (!list.length && byOwner.length) empty.textContent = folderFilter === 'none' ? txt('Alle Tabellen liegen in Ordnern.') : txt('In diesem Ordner sind keine Tabellen.');
  $('home-list').replaceChildren(
    ...list.map((w) => {
      return el('li', {},
        el('a', { class: 'wb-open', href: `#${w.id}`, title: txt`Zuletzt geändert ${fmtDate(w.updated_at)}` },
          el('span', { class: 'wb-icon', 'aria-hidden': 'true' }),
          el('span', { class: 'wb-text' },
            el('span', { class: 'wb-name' }, w.name),
            el('span', { class: 'wb-meta' }, fmtDate(w.updated_at)),
            folders?.folderOf('workbooks', w.id) && folderFilter === null ? el('span', { class: 'wb-tag wb-folder' }, folderIcon(12), folders.folderOf('workbooks', w.id).name) : null,
          ),
        ),
        folders ? el('button', { class: 'wb-btn', type: 'button', title: txt('In Ordner …'), 'aria-label': txt`${w.name} in einen Ordner legen`, onclick: (e) => openFolderMenu(e.currentTarget, folders, 'workbooks', w.id, reloadFolders) }, folderIcon()) : null,
        el('button', { class: 'wb-btn', type: 'button', title: txt('Kopie anlegen'), 'aria-label': txt`Kopie von ${w.name} anlegen`, onclick: (e) => cloneTable(w, e.currentTarget) }, COPY_ICON()),
        el('button', {
          class: 'wb-btn wb-del', type: 'button',
          title: txt('Löschen'),
          'aria-label': txt`${w.name} löschen`,
          onclick: () => removeTable(w),
        }, '×'),
      );
    }),
  );
}

function COPY_ICON() {
  const span = document.createElement('span');
  span.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
  return span.firstChild;
}

/** "Haushalt" -> "Haushalt (Kopie)", or "(Kopie 2)" etc. if that name is taken already. */
function copyName(name) {
  const base = name.replace(/ \((?:Kopie|copy)(?: \d+)?\)$/, '');
  const taken = new Set(tables.map((t) => t.name));
  let n = 1;
  let candidate;
  do candidate = txt`${base.slice(0, 100)} (Kopie${n > 1 ? ` ${n}` : ''})`;
  while (taken.has(candidate) && ++n);
  return candidate;
}

/** Copy a table from the list: the copy is yours. */
async function cloneTable(w, btn) {
  btn.disabled = true;
  try {
    const doc = await getWorkbook(w.id);
    await copyWorkbook(copyName(w.name), doc.data);
    await loadList();
  } catch (err) {
    homeError(err.message);
  } finally {
    btn.disabled = false;
  }
}

/** The editor's "Speichern unter …": the current contents become a new table of yours, which opens. */
async function saveAs() {
  const name = prompt(txt('Speichern unter – Name der neuen Tabelle:'), copyName(app.filename))?.trim().replace(/\s+/g, ' ');
  if (!name) return;
  if (!app.commitPending()) return;
  const btn = $('btn-saveas');
  btn.disabled = true;
  try {
    await app.flush(); // the original keeps everything typed so far
    const meta = await createWorkbook(name.slice(0, 120), app.wb);
    location.hash = String(meta.id);
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function loadList() {
  try {
    [tables, folders] = await Promise.all([listWorkbooks(), loadFolders().catch(() => folders)]);
    renderList();
    homeError('');
  } catch (err) {
    homeError(err.message);
  }
}

async function removeTable(w) {
  const question = txt`„${w.name}“ löschen?\n\nDas lässt sich nicht rückgängig machen.`;
  if (!confirm(question)) return;
  try {
    await deleteWorkbook(w.id);
    await loadList();
  } catch (err) {
    homeError(err.message);
  }
}


$('btn-saveas').onclick = saveAs;

/** A new table: pick a template and a name. */
function newTable() {
  const name = el('input', { value: txt('Neue Tabelle'), maxlength: '120', 'aria-label': txt('Name der Tabelle') });
  let chosen = TEMPLATES[0];
  const cards = TEMPLATES.map((t) => {
    const b = el('button', { type: 'button', class: 'tpl' + (t === chosen ? ' on' : ''), 'aria-pressed': String(t === chosen), onclick: () => {
      chosen = t;
      for (const x of cards) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      }
      if (!name.dataset.edited) name.value = t.id === 'empty' ? txt('Neue Tabelle') : t.name;
    } }, el('b', {}, t.name), el('span', {}, t.hint));
    return b;
  });
  name.addEventListener('input', () => (name.dataset.edited = '1'));
  dialog(txt('Neue Tabelle'), [el('div', { class: 'tpl-grid' }, ...cards), row('Name', name)], [
    { label: txt('Abbrechen') },
    {
      label: txt('Anlegen'),
      primary: true,
      onclick: (close) => {
        const n = name.value.trim().replace(/\s+/g, ' ');
        if (!n) return false;
        close();
        createWorkbook(n.slice(0, 120), chosen.make())
          .then((meta) => (location.hash = String(meta.id)))
          .catch((err) => homeError(err.message));
      },
    },
  ]);
  name.focus();
  name.select();
}

/** A dropped or chosen file becomes a new table. */
async function importFile(f) {
  const wasSheet = document.body.dataset.view === 'sheet';
  if (wasSheet) {
    if (!app.commitPending()) return;
    await app.flush();
  }
  show('loading');
  try {
    const wb = await readFile(f);
    const name = f.name.replace(/\.(xlsx|xlsm|xls|xlsb|ods|csv)$/i, '') || txt('Importierte Tabelle');
    const meta = await createWorkbook(name.slice(0, 120), wb);
    location.hash = String(meta.id);
  } catch (err) {
    console.error(err);
    alert(txt`„${f.name}“ konnte nicht importiert werden: ${err.message}`);
    route();
  }
}

// ---------------------------------------------------------------- routing

let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const id = currentId();
  if (app.docId !== null && app.docId !== id) {
    const left = await app.leave(() => seq === routeSeq);
    if (seq !== routeSeq) return;
    if (!left) {
      history.replaceState(null, '', `#${app.docId}`);
      return show('sheet');
    }
  }
  if (id === null) {
    document.title = txt('Tabellen');
    show('home');
    await loadList();
    return;
  }
  if (app.docId === id) return show('sheet');
  show('loading');
  try {
    const doc = await getWorkbook(id);
    if (seq !== routeSeq) return;
    openDoc = { id: doc.id, name: doc.name };
    app.openDoc(doc);
    document.title = txt`${doc.name} · Tabellen`;
    show('sheet');
    // The sheet was hidden while loading, where scrolling does nothing: start this table at the top.
    app.viewport.scrollTo(0, 0);
    app.viewport.focus({ preventScroll: true });
  } catch (err) {
    if (seq !== routeSeq) return;
    alert(err.message);
    location.hash = '';
  }
}

addEventListener('hashchange', route);
$('home-new').onclick = newTable;
$('home-import').onclick = () => $('file').click();

// Pick up what was changed in another window when coming back, and now and then while open.
const refresh = () => {
  if (document.hidden) return;
  if (document.body.dataset.view === 'sheet') app.refresh();
  else if (document.body.dataset.view === 'home') loadList();
};
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 30000);

// ---------------------------------------------------------------- theme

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
// Cell colors depend on light/dark (see styleCss), so redraw the grid when it changes, also from another tab.
new MutationObserver(() => app.render()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

route();

// A line under the list's header once the list has scrolled under it (home-scrolled).
document.getElementById('home').addEventListener('scroll', (e) => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0), { passive: true });
