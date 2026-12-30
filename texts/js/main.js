/**
 * Texte: the list of your texts (#),
 * and the editor (#<id>). Organised like Tabellen; changes are saved automatically.
 */
import '../../shared/start.js';
import { txt, LOCALE } from '../../shared/lang.js';
import { Editor } from './editor.js';
import { autosave } from '../../shared/autosave.js';
import { countByFolder, folderChips, folderIcon, inFolder, loadFolders, openFolderMenu } from '../../shared/folders.js';
import { sanitize } from './sanitize.js';
import { readDocx, writeDocx } from './docx.js';
import { createDocument, deleteDocument, getDocument, listDocuments, saveDocument, uploadImage } from './store.js';
import { FONTS, SIZES } from '../../tables/js/fonts.js';
import { renderMarkdown } from '../../shared/markdown.js';
import { MARGINS, SIZES as PAPER, marginPreset, pageLabel } from './page.js';
import { LINE_SPACINGS, cssLineHeight, dateForms } from './model.js';
import { TEMPLATES } from './templates.js';
import { layout } from './features/layout.js';
import { review } from './features/review.js';
import { format } from './features/format.js';
import { insert } from './features/insert.js';
import { find } from './features/find.js';
import { openVersions } from './features/versions.js';
import { dialog, el as uiEl, row } from '../../tables/js/ui.js';

const $ = (id) => document.getElementById(id);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
Object.assign(Editor.prototype, layout, review, format, insert, find, autosave({ put: saveDocument, get: getDocument }));
const editor = new Editor($('paper'));

// Settings of this device: page view, outline, zoom, typing shortcuts.
const PREFS_KEY = 'gbof.texts';
const prefs = (() => {
  try {
    return { pages: true, outline: false, zoom: 1, auto: true, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
  } catch {
    return { pages: true, outline: false, zoom: 1, auto: true };
  }
})();
const savePrefs = () => {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch { /* private mode */ }
};
editor.pageView = prefs.pages;
editor.zoom = prefs.zoom === 'fit' || [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].includes(prefs.zoom) ? prefs.zoom : 1;
editor.autoformat = prefs.auto;

let texts = [];
let openDoc = null; // { id, name }

const show = (view) => {
  document.body.dataset.view = view;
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
  const byOwner = texts;
  if (folders && folderFilter !== null && folderFilter !== 'none' && !folders.folders.some((f) => f.id === folderFilter)) folderFilter = null;
  if (folders) folderChips($('folder-chips'), folders, countByFolder(folders, 'documents', byOwner), folderFilter, (value) => {
    folderFilter = value;
    renderList();
  });
  const list = folders ? byOwner.filter((x) => inFolder(folders, 'documents', x, folderFilter)) : byOwner;
  const empty = $('home-empty');
  empty.hidden = list.length > 0;
  empty.textContent = txt('Noch keine Texte. Lege einen neuen an oder importiere eine Datei.');
  if (!list.length && byOwner.length) empty.textContent = folderFilter === 'none' ? txt('Alle Texte liegen in Ordnern.') : txt('In diesem Ordner sind keine Texte.');
  $('home-list').replaceChildren(
    ...list.map((d) => {
      return el('li', {},
        el('a', { class: 'wb-open', href: `#${d.id}`, title: txt`Zuletzt geändert ${fmtDate(d.updated_at)}` },
          el('span', { class: 'wb-icon', 'aria-hidden': 'true' }),
          el('span', { class: 'wb-text' },
            el('span', { class: 'wb-name' }, d.name),
            el('span', { class: 'wb-meta' }, fmtDate(d.updated_at)),
            folders?.folderOf('documents', d.id) && folderFilter === null ? el('span', { class: 'wb-tag wb-folder' }, folderIcon(12), folders.folderOf('documents', d.id).name) : null,
          ),
        ),
        folders ? el('button', { class: 'wb-btn', type: 'button', title: txt('In Ordner …'), 'aria-label': txt`${d.name} in einen Ordner legen`, onclick: (e) => openFolderMenu(e.currentTarget, folders, 'documents', d.id, reloadFolders) }, folderIcon()) : null,
        el('button', { class: 'wb-btn', type: 'button', title: txt('Kopie anlegen'), 'aria-label': txt`Kopie von ${d.name} anlegen`, onclick: (e) => cloneText(d, e.currentTarget) }, icon(COPY_ICON)),
        el('button', {
          class: 'wb-btn wb-del', type: 'button',
          title: txt('Löschen'),
          'aria-label': txt`${d.name} löschen`,
          onclick: () => removeText(d),
        }, '×'),
      );
    }),
  );
}

/** "Brief" -> "Brief (Kopie)", or "(Kopie 2)" etc. if that name is taken already. */
function copyName(name) {
  const base = name.replace(/ \((?:Kopie|copy)(?: \d+)?\)$/, '');
  const taken = new Set(texts.map((t) => t.name));
  let n = 1;
  let candidate;
  do candidate = txt`${base.slice(0, 100)} (Kopie${n > 1 ? ` ${n}` : ''})`;
  while (taken.has(candidate) && ++n);
  return candidate;
}

async function cloneText(d, btn) {
  btn.disabled = true;
  try {
    const doc = await getDocument(d.id);
    await createDocument(copyName(d.name), doc.data.html, doc.data.page, doc.data);
    await loadList();
  } catch (err) {
    homeError(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function saveAs() {
  const name = prompt(txt('Speichern unter – Name des neuen Texts:'), copyName(editor.name))?.trim().replace(/\s+/g, ' ');
  if (!name) return;
  try {
    await editor.flush();
    const meta = await createDocument(name.slice(0, 120), editor.html(), editor.page, editor.extras());
    location.hash = String(meta.id);
  } catch (err) {
    alert(err.message);
  }
}

async function loadList() {
  try {
    [texts, folders] = await Promise.all([listDocuments(), loadFolders().catch(() => folders)]);
    renderList();
    homeError('');
  } catch (err) {
    homeError(err.message);
  }
}

async function removeText(d) {
  const question = txt`„${d.name}“ löschen?\n\nDas lässt sich nicht rückgängig machen.`;
  if (!confirm(question)) return;
  try {
    await deleteDocument(d.id);
    await loadList();
  } catch (err) {
    homeError(err.message);
  }
}


// ---------------------------------------------------------------- new, import, export

function newText() {
  const name = uiEl('input', { value: txt('Neuer Text'), maxlength: '120', 'aria-label': txt('Name des Texts') });
  let chosen = TEMPLATES[0];
  const cards = TEMPLATES.map((t) => {
    const b = uiEl('button', { type: 'button', class: 'tpl' + (t === chosen ? ' on' : ''), 'aria-pressed': String(t === chosen), onclick: () => {
      chosen = t;
      for (const x of cards) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      }
      if (!name.dataset.edited) name.value = t.id === 'empty' ? txt('Neuer Text') : t.name;
    } }, uiEl('b', {}, t.name), uiEl('span', {}, t.hint));
    return b;
  });
  name.addEventListener('input', () => (name.dataset.edited = '1'));
  dialog(txt('Neuer Text'), [uiEl('div', { class: 'tpl-grid' }, ...cards), row('Name', name)], [
    { label: txt('Abbrechen') },
    {
      label: txt('Anlegen'),
      primary: true,
      onclick: (close) => {
        const n = name.value.trim().replace(/\s+/g, ' ');
        if (!n) return false;
        close();
        const t = chosen.make();
        createDocument(n.slice(0, 120), t.html, t.page ?? null, t)
          .then((meta) => (location.hash = String(meta.id)))
          .catch((err) => homeError(err.message));
      },
    },
  ]);
  name.focus();
  name.select();
}

const escHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Plain text: blank lines separate paragraphs, single line breaks stay. */
const textToHtml = (s) =>
  s.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => `<p>${escHtml(p).replace(/\n/g, '<br>') || '<br>'}</p>`).join('');

/** Upload the data: pictures of imported HTML, so the text only links to them. */
async function uploadPictures(html) {
  const box = document.createElement('div');
  box.innerHTML = sanitize(html, { dataImages: true });
  for (const img of box.querySelectorAll('img[src^="data:"]')) {
    try {
      const blob = await (await fetch(img.src)).blob();
      img.src = await uploadImage(await editor.prepareImage(blob));
    } catch {
      img.remove();
    }
  }
  return sanitize(box.innerHTML);
}

async function importFile(f) {
  if (document.body.dataset.view === 'doc') await editor.flush();
  show('loading');
  try {
    const ext = f.name.split('.').pop().toLowerCase();
    let html;
    let page = null;
    let extra = {};
    if (ext === 'docx') ({ html, page, ...extra } = await readDocx(await f.arrayBuffer()));
    else if (ext === 'md' || ext === 'markdown') html = renderMarkdown(await f.text(), { externalImages: true });
    else if (ext === 'html' || ext === 'htm') html = await f.text();
    else if (ext === 'txt' || f.type.startsWith('text/')) html = textToHtml(await f.text());
    else throw new Error(txt('Dieses Format kann Texte nicht öffnen (Word .docx, .txt, .md oder .html)'));
    html = await uploadPictures(html);
    const name = f.name.replace(/\.[^.]+$/, '') || txt('Importierter Text');
    const meta = await createDocument(name.slice(0, 120), html, page, extra);
    location.hash = String(meta.id);
  } catch (err) {
    console.error(err);
    alert(txt`„${f.name}“ konnte nicht importiert werden: ${err.message}`);
    route();
  }
}

/** Picture bytes for the Word file; WebP becomes PNG (older Word can't show WebP). */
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

async function downloadDocx() {
  const btn = $('btn-docx');
  btn.disabled = true;
  try {
    const box = document.createElement('div');
    box.innerHTML = editor.html();
    const pageOf = (h) => editor.pageNumberOf(h);
    const tocPages = editor.headings().map(pageOf);
    const bytes = await writeDocx(box, loadImage, editor.name, editor.page, { ...editor.extras(), tocPages });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
    a.download = `${editor.name.replace(/[\\/:*?"<>|]+/g, '-') || 'Text'}.docx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (err) {
    console.error(err);
    alert(txt`Die Word-Datei konnte nicht erstellt werden: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- toolbar

/** A dropdown (button + .popmenu): opens below, closes on choosing, Escape or a click elsewhere. */
function popMenu(btn, list, onOpen) {
  const close = (refocus) => {
    if (list.hidden) return;
    list.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (refocus) btn.focus();
  };
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text's selection
  btn.addEventListener('click', () => {
    if (!list.hidden) return close(false);
    editor.rememberSelection();
    onOpen?.();
    list.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    // In the scrolling format bar (phones) the menu is fixed: place it under its button.
    if (getComputedStyle(list).position === 'fixed') {
      const r = btn.getBoundingClientRect();
      list.style.top = `${r.bottom + 6}px`;
      list.style.left = `${Math.max(8, Math.min(r.left, innerWidth - list.offsetWidth - 8))}px`;
    } else list.style.top = list.style.left = '';
  });
  list.addEventListener('mousedown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => e.target.closest('button') && close(false));
  list.addEventListener('keydown', (e) => {
    const items = [...list.querySelectorAll('button:not(:disabled)')].filter((b) => b.offsetParent);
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
for (const k of document.querySelectorAll('kbd[data-key]')) {
  k.textContent = isMac ? '⌘' + k.dataset.key : txt('Strg+') + k.dataset.key.replace('⇧', txt('Umschalt+')).replace('⌥', 'Alt+');
}

// Format bar buttons must not take the focus away from the text.
$('formatbar').addEventListener('mousedown', (e) => {
  if (e.target.closest('button')) e.preventDefault();
});

const fontSel = $('f-font');
for (const name of Object.keys(FONTS)) fontSel.add(new Option(name, name));
const sizeSel = $('f-size');
for (const n of SIZES) sizeSel.add(new Option(String(n), String(n)));
const pick = (sel, value) => {
  sel.querySelector('option.extra')?.remove();
  if (![...sel.options].some((o) => o.value === value)) {
    const o = new Option(value, value);
    o.className = 'extra';
    sel.add(o);
  }
  sel.value = value;
};

$('f-block').onchange = (e) => editor.setBlock(e.target.value);
fontSel.onchange = () => editor.setFont(fontSel.value);
sizeSel.onchange = () => editor.setSize(Number(sizeSel.value));
for (const [id, cmd] of [['f-b', 'bold'], ['f-i', 'italic'], ['f-u', 'underline'], ['f-s', 'strikeThrough'],
  ['f-left', 'justifyLeft'], ['f-center', 'justifyCenter'], ['f-right', 'justifyRight'], ['f-justify', 'justifyFull'],
]) {
  $(id).onclick = () => editor.exec(cmd);
}
$('f-ul').onclick = () => editor.toggleList('ul');
$('f-check').onclick = () => editor.toggleList('check');
$('f-comment').onclick = () => editor.addComment();
$('f-ol').onclick = () => editor.toggleList('ol');
$('f-indent').onclick = () => editor.indent(1);
$('f-outdent').onclick = () => editor.indent(-1);
$('f-link').onclick = () => editor.link();
$('f-image').onclick = () => {
  editor.rememberSelection();
  $('image-file').click();
};
$('image-file').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  editor.insertImages(files);
};

// Table: a size picker, and row/column tools when the caret is in a table.
const pickGrid = $('tbl-pick');
pickGrid.innerHTML = Array.from({ length: 64 }, (_, i) => `<span data-r="${Math.floor(i / 8) + 1}" data-c="${(i % 8) + 1}"></span>`).join('');
const markPick = (r, c) => {
  for (const s of pickGrid.children) s.classList.toggle('on', Number(s.dataset.r) <= r && Number(s.dataset.c) <= c);
  $('tbl-size').textContent = r ? txt`${r} × ${c} Tabelle einfügen` : txt('Tabelle einfügen');
};
pickGrid.addEventListener('mouseover', (e) => e.target.dataset.r && markPick(Number(e.target.dataset.r), Number(e.target.dataset.c)));
pickGrid.addEventListener('mouseleave', () => markPick(0, 0));
const closeTable = popMenu($('f-table'), $('tablemenu'), () => {
  markPick(0, 0);
  $('tbl-ops').hidden = !editor.state()?.table && !editor.savedRange?.startContainer?.parentElement?.closest?.('td, th');
});
pickGrid.addEventListener('click', (e) => {
  if (!e.target.dataset.r) return;
  closeTable(false);
  editor.insertTable(Number(e.target.dataset.r), Number(e.target.dataset.c));
});
$('tbl-ops').addEventListener('click', (e) => {
  const op = e.target.closest('button')?.dataset.op;
  if (op) {
    editor.focus();
    editor.tableOp(op);
  }
});

popMenu($('f-more'), $('moremenu'));
$('moremenu').addEventListener('click', (e) => {
  const cmd = e.target.closest('button')?.dataset.cmd;
  if (!cmd) return;
  if (cmd === 'rule') editor.insertHtml('<hr><p><br></p>');
  else if (cmd === 'pagebreak') editor.insertHtml('<hr class="pagebreak"><p><br></p>');
  else if (cmd === 'removeFormat') {
    editor.exec('removeFormat');
    editor.exec('unlink');
  } else editor.exec(cmd);
});

// ---------------------------------------------------------------- menus: Einfügen, Format, Ansicht, Überprüfen

const menuCheck = (btn, on) => btn && btn.setAttribute('aria-checked', String(!!on));

for (const [i, d] of dateForms().entries()) {
  const b = document.createElement('button');
  b.setAttribute('role', 'menuitem');
  b.textContent = i === 0 ? txt`Datum: ${d}` : d;
  b.onclick = () => editor.insertText(dateForms()[i]);
  $('ins-dates').append(b);
}
popMenu($('btn-ins'), $('insmenu'), () => {
  $('ins-dates').querySelectorAll('button').forEach((b, i) => (b.textContent = i === 0 ? txt`Datum: ${dateForms()[0]}` : dateForms()[i]));
});
$('insmenu').addEventListener('click', (e) => {
  const what = e.target.closest('button')?.dataset.ins;
  if (!what) return;
  if (what === 'image') $('f-image').click();
  else if (what === 'link') editor.link();
  else if (what === 'footnote') editor.editFootnote();
  else if (what === 'toc') editor.insertToc();
  else if (what === 'chars') editor.openSpecialChars();
  else if (what === 'rule') editor.insertHtml('<hr><p><br></p>');
  else if (what === 'pagebreak') editor.insertHtml('<hr class="pagebreak"><p><br></p>');
});

popMenu($('btn-fmt'), $('fmtmenu'), () => {
  const n = editor.columnsAt();
  for (const b of $('fmtmenu').querySelectorAll('[data-cols]')) menuCheck(b, Number(b.dataset.cols) === n);
  menuCheck($('fmtmenu').querySelector('[data-fmt="auto"]'), editor.autoformat);
});
$('fmtmenu').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.cols) return editor.setColumns(Number(b.dataset.cols));
  const f = b.dataset.fmt;
  if (f === 'styles') editor.openStylesDialog();
  else if (f === 'painter') editor.startPainter();
  else if (f === 'auto') {
    editor.autoformat = prefs.auto = !editor.autoformat;
    savePrefs();
  } else if (f === 'removeFormat') {
    editor.exec('removeFormat');
    editor.exec('unlink');
  } else if (f) editor.exec(f);
});

popMenu($('btn-view'), $('viewmenu'), () => {
  menuCheck($('viewmenu').querySelector('[data-view="pages"]'), editor.pageView);
  menuCheck($('viewmenu').querySelector('[data-view="outline"]'), !$('outline').hidden);
  for (const b of $('viewmenu').querySelectorAll('[data-zoom]')) menuCheck(b, String(editor.zoom) === b.dataset.zoom);
});
$('viewmenu').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.zoom) return setZoom(b.dataset.zoom === 'fit' ? 'fit' : Number(b.dataset.zoom));
  if (b.dataset.view === 'pages') {
    editor.pageView = prefs.pages = !editor.pageView;
    savePrefs();
    editor.scheduleLayout(true);
  } else if (b.dataset.view === 'outline') showOutline($('outline').hidden);
});

function setZoom(z) {
  prefs.zoom = z;
  savePrefs();
  editor.setZoom(z);
  $('zoom-sel').value = String(z);
}
$('zoom-sel').value = String(editor.zoom);
$('zoom-sel').onchange = (e) => setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value));

function showOutline(on) {
  $('outline').hidden = !on;
  prefs.outline = on;
  savePrefs();
  editor.renderOutline();
  editor.scheduleLayout(true);
}
$('outline-close').onclick = () => showOutline(false);
$('outline-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-i]');
  if (b) editor.outlineClick(Number(b.dataset.i));
});
let outlineQueued = false;
$('scroller').addEventListener('scroll', () => {
  if (outlineQueued) return;
  outlineQueued = true;
  requestAnimationFrame(() => {
    outlineQueued = false;
    editor.markOutline();
  });
}, { passive: true });

popMenu($('btn-rev'), $('revmenu'), () => menuCheck($('revmenu').querySelector('[data-rev="track"]'), editor.track));
$('revmenu').addEventListener('click', (e) => {
  const r = e.target.closest('button')?.dataset.rev;
  if (r === 'find') editor.openFind(true);
  else if (r === 'comment') editor.addComment();
  else if (r === 'comments') editor.showSide('comments');
  else if (r === 'track') editor.setTrack(!editor.track);
  else if (r === 'changes') editor.showSide('changes');
  else if (r === 'acceptAll') editor.settleAll(true);
  else if (r === 'rejectAll') editor.settleAll(false);
});

// Side panel: comments and changes
for (const b of document.querySelectorAll('#side [data-tab]')) b.onclick = () => editor.showSide(b.dataset.tab);
$('side-close').onclick = () => editor.hideSide();
$('ch-track').onchange = (e) => editor.setTrack(e.target.checked);
$('ch-accept-all').onclick = () => editor.settleAll(true);
$('ch-reject-all').onclick = () => editor.settleAll(false);
$('track-badge').onclick = () => editor.showSide('changes');
editor.onTrack = (on) => {
  $('track-badge').hidden = !on;
  editor.renderSide(true);
};
editor.el.addEventListener('mouseover', (e) => editor.reviewHover(e));

// Line and paragraph spacing
for (const m of LINE_SPACINGS) {
  const b = document.createElement('button');
  b.setAttribute('role', 'menuitemradio');
  b.dataset.lh = String(m);
  b.textContent = txt`Zeilenabstand ${m.toLocaleString(LOCALE, { minimumFractionDigits: 1 })}`;
  $('sp-lines').append(b);
}
popMenu($('f-spacing'), $('spacingmenu'), () => {
  const lh = editor.state()?.lineHeight;
  for (const b of $('sp-lines').children) menuCheck(b, lh ? String(cssLineHeight(Number(b.dataset.lh))) === lh : b.dataset.lh === '1.15');
});
$('spacingmenu').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.lh) return editor.setLineSpacing(Number(b.dataset.lh));
  const sp = b.dataset.sp;
  if (sp === 'reset') {
    editor.setLineSpacing(null);
    editor.setParaSpace('before', null);
    editor.setParaSpace('after', null);
  } else if (sp) {
    const [which, pt] = sp.split(':');
    editor.setParaSpace(which, Number(pt));
  }
});

// Format painter: click takes the formatting once, double-click keeps it until Escape.
let paintClick = 0;
$('f-paint').onclick = () => {
  clearTimeout(paintClick);
  if (editor.painter) return editor.stopPainter();
  paintClick = setTimeout(() => editor.startPainter(false), 220);
};
$('f-paint').ondblclick = () => {
  clearTimeout(paintClick);
  editor.startPainter(true);
};
$('paint-badge').onclick = () => editor.stopPainter();
editor.onPainter = (on) => {
  $('f-paint').classList.toggle('on', on);
  $('paint-badge').hidden = !on;
};
editor.el.addEventListener('mouseup', () => editor.painter && setTimeout(() => editor.applyPainter(), 0));

// Find and replace
$('fb-q').addEventListener('input', () => {
  editor.matchIndex = -1;
  editor.replaced = 0;
  editor.findRun(true);
});
$('fb-q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    editor.findStep(e.shiftKey ? -1 : 1);
  }
});
$('fb-r').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    editor.replaceOne();
    $('fb-r').focus();
  }
});
$('findbar').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    editor.closeFind();
  }
});
$('fb-prev').onclick = () => editor.findStep(-1);
$('fb-next').onclick = () => editor.findStep(1);
$('fb-close').onclick = () => editor.closeFind();
$('fb-one').onclick = () => {
  editor.replaceOne();
  $('fb-r').focus();
};
$('fb-all').onclick = () => {
  editor.replaceAll();
  $('fb-r').focus();
};
$('fb-case').onchange = $('fb-word').onchange = () => editor.findRun(true);
$('fb-toggle').onclick = () => {
  const row = $('fb-replace-row');
  row.hidden = !row.hidden;
  $('fb-toggle').setAttribute('aria-expanded', String(!row.hidden));
  (row.hidden ? $('fb-q') : $('fb-r')).focus();
};
let findTimer = 0;
const prevOnChange = () => {
  if ($('findbar').hidden) return;
  clearTimeout(findTimer);
  findTimer = setTimeout(() => editor.findRun(), 250);
};

// Footnotes below the text, header and footer on the pages
$('fnotes').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-i]');
  if (li) editor.footnoteAt(Number(li.dataset.i));
});
editor.el.addEventListener('dblclick', (e) => {
  if (e.target === editor.el && editor.inHfZone(e.clientY)) {
    e.preventDefault();
    editor.openHfDialog();
  }
});
$('btn-hf').onclick = () => editor.openHfDialog();
$('btn-versions').onclick = () => openVersions(editor);
addEventListener('resize', () => editor.docId !== null && editor.scheduleLayout());
document.fonts?.ready.then(() => editor.scheduleLayout(true));

// Colours
const COLORS = [
  '#000000', '#434343', '#666666', '#999999', '#cccccc', '#efefef', '#ffffff',
  '#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0',
  '#0070c0', '#002060', '#7030a0', '#f4b183', '#fde9d9', '#fff2cc', '#e2efda',
  '#ddebf7', '#dae3f3', '#ede7f6', '#fce4ec', '#d9d9d9', '#bdd7ee', '#c6e0b4',
];
const palette = $('palette');
let paletteFor = 'color';
$('pal-grid').innerHTML = COLORS.map((c) => `<button class="sw" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('');
const openPalette = (which, button) => {
  if (palette.style.display === 'block' && paletteFor === which) return (palette.style.display = 'none');
  editor.rememberSelection();
  paletteFor = which;
  $('pal-none').textContent = which === 'color' ? txt('Automatisch') : txt('Keine Hervorhebung');
  const box = button.getBoundingClientRect();
  palette.style.left = Math.min(box.left, innerWidth - 220) + 'px';
  palette.style.top = box.bottom + 4 + 'px';
  palette.style.display = 'block';
};
const pickColor = (hex) => {
  palette.style.display = 'none';
  if (hex) $(paletteFor === 'color' ? 'f-color-bar' : 'f-hl-bar').style.background = hex;
  editor.setColor(paletteFor, hex ?? null);
};
// The colour buttons apply the last colour; a second click on the arrow area opens the palette.
$('f-color').onclick = (e) => openPalette('color', e.currentTarget);
$('f-hl').onclick = (e) => openPalette('hl', e.currentTarget);
palette.addEventListener('mousedown', (e) => e.target.tagName !== 'INPUT' && e.preventDefault());
$('pal-grid').onclick = (e) => e.target.dataset.color && pickColor(e.target.dataset.color);
$('pal-none').onclick = () => pickColor(undefined);
$('pal-custom').onchange = (e) => pickColor(e.target.value);
addEventListener('mousedown', (e) => {
  if (!palette.contains(e.target) && !e.target.closest('#f-color, #f-hl')) palette.style.display = 'none';
}, true);

// Picture tools
for (const b of document.querySelectorAll('#imgbar [data-w]')) b.onclick = () => editor.imageWidth(Number(b.dataset.w));
for (const b of document.querySelectorAll('#imgbar [data-a]')) b.onclick = () => editor.imageAlign(b.dataset.a);
$('img-del').onclick = () => editor.removeImage();
$('imgbar').addEventListener('mousedown', (e) => e.preventDefault());
editor.onImage = (img) => {
  $('imgbar').hidden = !img;
  if (!img) return;
  const w = img.style.width;
  for (const b of document.querySelectorAll('#imgbar [data-w]')) b.classList.toggle('on', w === `${b.dataset.w}%`);
  const align = editor.blockOf(img)?.style.textAlign || 'left';
  for (const b of document.querySelectorAll('#imgbar [data-a]')) b.classList.toggle('on', b.dataset.a === align);
};

// Reflect where the caret is.
let barQueued = false;
function updateBar() {
  if (barQueued) return;
  barQueued = true;
  requestAnimationFrame(() => {
    barQueued = false;
    const st = editor.state();
    if (!st) return;
    $('f-block').value = st.block;
    $('f-check').classList.toggle('on', !!st.check);
    pick(fontSel, st.font || 'Calibri');
    pick(sizeSel, String(st.size));
    for (const k of ['b', 'i', 'u', 's', 'ul', 'ol', 'link']) $(`f-${k}`).classList.toggle('on', !!st[k]);
    for (const a of ['left', 'center', 'right', 'justify']) $(`f-${a}`).classList.toggle('on', st.align === a);
    $('f-table').classList.toggle('on', st.table);
  });
}
editor.onSelection = updateBar;

// ---------------------------------------------------------------- page setup

const pgInputs = { t: $('pg-t'), b: $('pg-b'), l: $('pg-l'), r: $('pg-r') };
for (const [k, s] of Object.entries(PAPER)) $('pg-size').append(new Option(`${s.label} (${fmtCm(s.w)} × ${fmtCm(s.h)} cm)`, k));
for (const [k, m] of Object.entries(MARGINS)) $('pg-preset').append(new Option(m.label, k));
$('pg-preset').append(new Option(txt('Benutzerdefiniert'), 'custom'));

function fmtCm(n) {
  return n.toLocaleString(LOCALE, { maximumFractionDigits: 2 });
}

function readMargins() {
  const out = {};
  for (const [k, el] of Object.entries(pgInputs)) out[k] = Number.isFinite(el.valueAsNumber) ? el.valueAsNumber : editor.page.margin[k];
  return out;
}

function showMargins(m) {
  for (const [k, el] of Object.entries(pgInputs)) el.value = String(m[k]);
}

function openPageSetup() {
  const p = editor.page;
  $('pg-size').value = p.size;
  for (const r of document.querySelectorAll('input[name="pg-orient"]')) r.checked = r.value === p.orient;
  showMargins(p.margin);
  $('pg-preset').value = marginPreset(p.margin) ?? 'custom';
  $('page-dialog').showModal();
}

$('pg-preset').onchange = () => {
  const m = MARGINS[$('pg-preset').value];
  if (m) showMargins(m);
};
for (const el of Object.values(pgInputs)) el.oninput = () => ($('pg-preset').value = marginPreset(readMargins()) ?? 'custom');
$('pg-cancel').onclick = () => $('page-dialog').close();
$('page-form').onsubmit = () => {
  const orient = document.querySelector('input[name="pg-orient"]:checked')?.value ?? 'portrait';
  editor.setPage({ size: $('pg-size').value, orient, margin: readMargins() });
  updateStatus();
};
$('page-dialog').addEventListener('close', () => editor.el.focus({ preventScroll: true }));

function updateStatus() {
  $('btn-page').textContent = pageLabel(editor.page);
  const n = editor.words();
  $('status').textContent = n === 1 ? txt('1 Wort') : txt`${n.toLocaleString(LOCALE)} Wörter`;
}
let statusTimer = 0;
editor.onChange = () => {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(updateStatus, 300);
  prevOnChange();
};
editor.onOpen = () => {
  $('track-badge').hidden = !editor.track;
  if (editor.painter) editor.stopPainter();
  if (!$('findbar').hidden) editor.closeFind();
  // Comments or changes in the text: show them (on wide screens).
  const hasReview = editor.visibleComments().some((c) => !c.done) || editor.changes().length;
  if (hasReview && innerWidth >= 1100) editor.showSide(editor.changes().length && !editor.visibleComments().length ? 'changes' : 'comments');
  else if (!$('side').hidden && !hasReview) editor.hideSide();
};
editor.onSaved = (text, error = false) => {
  const s = $('saved');
  s.textContent = text;
  s.classList.toggle('error', error);
};

$('btn-undo').onclick = () => editor.undo();
$('btn-redo').onclick = () => editor.redo();
$('btn-open').onclick = () => $('file').click();
$('file').onchange = (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) importFile(f);
};
$('btn-docx').onclick = downloadDocx;
$('btn-print').onclick = () => setTimeout(() => window.print(), 50);
$('btn-saveas').onclick = saveAs;
$('btn-pagesetup').onclick = openPageSetup;
$('btn-page').onclick = openPageSetup;
$('btn-back').onclick = (e) => {
  e.preventDefault();
  location.hash = '';
};
$('title').onclick = () => {
  const name = prompt(txt('Name des Texts:'), editor.name)?.trim().replace(/\s+/g, ' ');
  if (!name || name === editor.name) return;
  editor.name = name.slice(0, 120);
  $('title').textContent = editor.name;
  document.title = txt`${editor.name} · Texte`;
  editor.changed();
};
$('home-new').onclick = newText;
$('home-import').onclick = () => $('file').click();

addEventListener('keydown', (e) => {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (document.body.dataset.view !== 'doc') return;
  const k = e.key.toLowerCase();
  if (mod && k === 's') {
    e.preventDefault();
    downloadDocx();
  } else if (mod && k === 'f' && !e.altKey) {
    e.preventDefault();
    editor.openFind(e.shiftKey);
  } else if (!isMac && e.ctrlKey && k === 'h') {
    e.preventDefault();
    editor.openFind(true);
  } else if (mod && e.altKey && e.code === 'KeyF') {
    e.preventDefault();
    editor.openFind(true);
  }
});

// Files dropped on the page: pictures go into the text, documents become new texts.
const drop = $('drop');
let depth = 0;
const draggingPictures = (e) => [...(e.dataTransfer?.items ?? [])].every((i) => i.kind === 'file' && i.type.startsWith('image/'));
addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  if (document.body.dataset.view === 'doc' && draggingPictures(e)) return;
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
  if (document.body.dataset.view === 'doc' && files.every((f) => f.type.startsWith('image/'))) {
    editor.el.focus();
    return editor.insertImages(files);
  }
  importFile(files[0]);
});

editor.saveOnLeaving();

// ---------------------------------------------------------------- routing

let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const id = currentId();
  if (editor.docId !== null && editor.docId !== id) {
    const left = await editor.leave(() => seq === routeSeq);
    if (seq !== routeSeq) return;
    if (!left) {
      history.replaceState(null, '', `#${editor.docId}`);
      return show('doc');
    }
  }
  if (id === null) {
    document.title = txt('Texte');
    show('home');
    await loadList();
    return;
  }
  if (editor.docId === id) return show('doc');
  show('loading');
  try {
    const doc = await getDocument(id);
    if (seq !== routeSeq) return;
    openDoc = { id: doc.id, name: doc.name };
    editor.open(doc);
    $('title').textContent = doc.name;
    $('saved').textContent = '';
    document.title = txt`${doc.name} · Texte`;
    show('doc');
    if (prefs.outline && innerWidth >= 900) showOutline(true);
    editor.applyPage(); // the header and footer use the name
    editor.scheduleLayout(true);
    updateStatus();
    $('scroller').scrollTop = 0;
    editor.el.focus({ preventScroll: true });
    const sel = document.getSelection();
    sel.selectAllChildren(editor.el);
    sel.collapseToStart();
  } catch (err) {
    if (seq !== routeSeq) return;
    alert(err.message);
    location.hash = '';
  }
}
addEventListener('hashchange', route);

const refresh = () => {
  if (document.hidden) return;
  if (document.body.dataset.view === 'doc') editor.refresh();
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

route();

// A line under the list's header once the list has scrolled under it (home-scrolled).
document.getElementById('home').addEventListener('scroll', (e) => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollTop > 0), { passive: true });
