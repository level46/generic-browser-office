/**
 * Folders (topics) for the office files, shared by the Office start page and the lists of
 * the six apps. A folder holds documents of all kinds together, a document is in at most one folder.
 */
import { txt } from './lang.js';


import * as db from './db.js';

export const KINDS = {
  documents: { app: './texts/', label: 'Text', many: txt('Texte') },
  workbooks: { app: './tables/', label: txt('Tabelle'), many: txt('Tabellen') },
  presentations: { app: './slides/', label: txt('Präsentation'), many: txt('Präsentationen') },
  paintings: { app: './drawing/', label: txt('Bild'), many: txt('Bilder') },
  models: { app: './models/', label: txt('3D-Modell'), many: txt('3D-Modelle') },
  movies: { app: './films/', label: 'Film', many: txt('Filme') },
};

export const FOLDER_ICON = '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>';

/** The folders and which file is in which: { folders, folderOf(kind, id) → folder or null }. */
export async function loadFolders() {
  const { folders, items } = await db.folders();
  const map = new Map(items.map((i) => [`${i.kind}:${i.id}`, i.folder]));
  const byId = new Map(folders.map((f) => [f.id, f]));
  return {
    folders,
    folderOf: (kind, id) => byId.get(map.get(`${kind}:${id}`)) ?? null,
    set(kind, id, folder) {
      if (folder) map.set(`${kind}:${id}`, folder);
      else map.delete(`${kind}:${id}`);
    },
  };
}

export const { createFolder, renameFolder, deleteFolder, putInFolder } = db;

/** Ask for a name and create the folder; returns it, or null if cancelled. */
export async function askNewFolder() {
  const name = prompt(txt('Name des neuen Ordners (z. B. „Urlaub 2027“ oder „Schule“):'))?.trim();
  if (!name) return null;
  try {
    return await createFolder(name);
  } catch (err) {
    alert(err.message);
    return null;
  }
}

/** The folder icon as an element. */
export function folderIcon(size = 18) {
  const span = document.createElement('span');
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">${FOLDER_ICON}</svg>`;
  return span.firstChild;
}

let openMenu = null;
const closeMenu = () => {
  openMenu?.remove();
  openMenu = null;
};
addEventListener('mousedown', (e) => openMenu && !openMenu.contains(e.target) && closeMenu(), true);
addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());
addEventListener('scroll', closeMenu, true);

/**
 * The "In Ordner" menu under `btn` for one file. state: from loadFolders(); onChange() after a
 * change (the folders may have changed too, so reload them there).
 */
export function openFolderMenu(btn, state, kind, id, onChange) {
  closeMenu();
  const current = state.folderOf(kind, id)?.id ?? null;
  const menu = document.createElement('div');
  menu.className = 'folder-menu';
  menu.setAttribute('role', 'menu');
  const item = (label, folder, checked) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(checked));
    b.textContent = label;
    b.onclick = async () => {
      closeMenu();
      try {
        let target = folder;
        if (folder === 'new') {
          const f = await askNewFolder();
          if (!f) return;
          target = f.id;
        }
        await putInFolder(kind, id, target);
        onChange?.();
      } catch (err) {
        alert(err.message);
      }
    };
    return b;
  };
  const title = document.createElement('p');
  title.className = 'folder-menu-title';
  title.textContent = txt('In Ordner');
  menu.append(title);
  for (const f of state.folders) menu.append(item(f.name, f.id, f.id === current));
  menu.append(item(txt('Ohne Ordner'), null, current === null));
  menu.append(document.createElement('hr'), item(txt('Neuer Ordner …'), 'new', false));
  document.body.append(menu);
  const r = btn.getBoundingClientRect();
  menu.style.top = `${Math.min(r.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`;
  menu.style.left = `${Math.max(8, Math.min(r.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
  openMenu = menu;
  menu.querySelector('[aria-checked="true"]')?.focus();
}

/**
 * Filter chips for a list: "Alle Ordner", "Ohne Ordner" and every folder with files of this kind.
 * counts: Map(folderId|'none' → n). pick(value) with value null (all), 'none' or a folder id.
 */
export function folderChips(box, state, counts, current, pick) {
  const used = state.folders.filter((f) => counts.get(f.id));
  box.hidden = !used.length;
  if (!used.length) return box.replaceChildren();
  const chip = (label, value, n) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'folder-chip';
    b.setAttribute('aria-pressed', String(current === value));
    b.append(...(value !== null && value !== 'none' ? [folderIcon(14)] : []), document.createTextNode(label));
    if (n !== undefined) {
      const s = document.createElement('span');
      s.textContent = n;
      b.append(s);
    }
    b.onclick = () => pick(value);
    return b;
  };
  box.replaceChildren(
    chip(txt('Alle Ordner'), null),
    ...used.map((f) => chip(f.name, f.id, counts.get(f.id))),
    chip(txt('Ohne Ordner'), 'none', counts.get('none') || 0),
  );
}

/** Count the files of a list per folder (and 'none'). */
export function countByFolder(state, kind, list) {
  const counts = new Map();
  for (const d of list) {
    const key = state.folderOf(kind, d.id)?.id ?? 'none';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Does file d pass the folder filter (null = all, 'none', or a folder id)? */
export const inFolder = (state, kind, d, filter) =>
  filter === null || (filter === 'none' ? !state.folderOf(kind, d.id) : state.folderOf(kind, d.id)?.id === filter);
