/**
 * Everything the apps keep, in this browser's IndexedDB: documents of all six kinds, their earlier
 * versions, folders, and the files inside documents (pictures, videos, sounds, 3D meshes).
 * The service worker (/sw.js) answers the addresses ../files/<kind>/<id> from the same database.
 * All app pages lie one folder below the root, so these relative addresses work wherever the
 * suite is hosted, and documents can move to another address in a backup.
 */
import { txt } from './lang.js';

export const DB_NAME = 'gbof';
export const KINDS = ['documents', 'workbooks', 'presentations', 'paintings', 'models', 'movies'];
export const KEEP_DAYS = 60;
export const KEEP_MAX = 50;
const HOUR = 3600e3;
const FILE = /^(?:\.\.|\.)\/files\/((?:img|media|mesh)\/[0-9a-f-]{36})$/;
/** Every address of a file inside stored data. */
export const FILES_IN = /\.\.\/files\/((?:img|media|mesh)\/[0-9a-f-]{36})/g;

/** An error with the status numbers the editors know: 404 gone, 409 changed in another window, 507 no room. */
export class StoreError extends Error {
  constructor(message, status, body = {}) { super(message); this.status = status; this.body = body; }
}
const TEXT = {
  gone: txt('Diese Datei gibt es nicht mehr'), changed: txt('Die Datei wurde inzwischen in einem anderen Fenster geändert'),
  full: txt('Der Speicherplatz für diese Seite ist voll. Lösche etwas, das du nicht mehr brauchst.'),
  none: txt('Der Browser lässt hier keine Daten speichern (vielleicht ein privates Fenster)'),
};
const problem = (e) => (e instanceof StoreError ? e : e?.name === 'QuotaExceededError' ? new StoreError(TEXT.full, 507) : new StoreError(e?.message || TEXT.none, 0));

let opening = null;
export function openDb() {
  return (opening ||= new Promise((resolve, reject) => {
    let r;
    try { r = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('docs', { keyPath: 'id', autoIncrement: true }).createIndex('kind', 'kind');
      // The contents lie apart, so that lists don't have to read them.
      d.createObjectStore('data', { keyPath: 'id' });
      d.createObjectStore('versions', { keyPath: 'id', autoIncrement: true }).createIndex('doc', 'doc');
      d.createObjectStore('folders', { keyPath: 'id', autoIncrement: true });
      d.createObjectStore('files', { keyPath: 'key' });
    };
    r.onsuccess = () => {
      const d = r.result;
      d.onversionchange = () => { d.close(); opening = null; };
      d.onclose = () => { opening = null; };
      resolve(d);
    };
    r.onerror = () => reject(r.error);
  }).catch((e) => { opening = null; throw new StoreError(TEXT.none, 0, { cause: String(e) }); }));
}

const wait = (q) => new Promise((resolve, reject) => { q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error); });
/** One transaction over `stores`; work(s) gets them by name and may only wait for database requests. */
async function run(stores, mode, work) {
  const d = await openDb();
  try {
    const t = d.transaction(stores, mode);
    const done = new Promise((resolve, reject) => { t.oncomplete = resolve; t.onabort = t.onerror = () => reject(t.error); });
    done.catch(() => {});
    let out;
    try { out = await work(Object.fromEntries(stores.map((n) => [n, t.objectStore(n)]))); } catch (e) { try { t.abort(); } catch { /* over already */ } throw e; }
    await done;
    return out;
  } catch (e) { throw problem(e); }
}

const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const age = (sql) => Date.now() - Date.parse(`${sql.replace(' ', 'T')}Z`);
export function cleanName(v, max = 120) {
  const name = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '';
  if (!name) throw new StoreError(txt('Der Name fehlt'), 400);
  return name;
}
const plain = (data) => JSON.parse(JSON.stringify(data));
const thumbOf = (data) => (typeof data?.thumb === 'string' ? data.thumb : null);

/** What to do with the earlier versions (oldest first) when a document is saved: keep the present state too, and which to drop. */
export function versionPlan(versions, always = false) {
  const last = versions.at(-1);
  const keep = always || !last || age(last.kept_at) > HOUR;
  const drop = versions.filter((v) => age(v.kept_at) > KEEP_DAYS * 24 * HOUR);
  const rest = versions.length - drop.length + (keep ? 1 : 0);
  if (rest > KEEP_MAX) drop.push(...versions.filter((v) => !drop.includes(v)).slice(0, rest - KEEP_MAX));
  return { keep, drop };
}

// ---------------------------------------------------------------- documents

const newest = (a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id;
export const list = (kind) => run(['docs'], 'readonly', async (s) => (await wait(s.docs.index('kind').getAll(kind))).sort(newest));

export const get = (kind, id) => run(['docs', 'data'], 'readonly', async (s) => {
  const [doc, body] = await Promise.all([wait(s.docs.get(id)), wait(s.data.get(id))]);
  if (!doc || doc.kind !== kind || !body) throw new StoreError(TEXT.gone, 404);
  return { ...doc, data: body.data };
});

export async function create(kind, name, data, more = {}) {
  askToKeep();
  const at = now();
  const doc = { kind, name: cleanName(name), uid: crypto.randomUUID(), version: 1, created_at: at, updated_at: at, folder: null, thumb: thumbOf(data), ...more };
  const body = plain(data);
  return run(['docs', 'data'], 'readwrite', async (s) => {
    doc.id = await wait(s.docs.add(doc));
    await wait(s.data.put({ id: doc.id, data: body }));
    return doc;
  });
}

/** Save { name?, data?, version, force?, snapshot? }: only on top of the version the window has loaded, unless forced. */
export async function save(kind, id, body) {
  const data = body.data === undefined ? undefined : plain(body.data);
  const name = body.name === undefined ? undefined : cleanName(body.name);
  return run(['docs', 'data', 'versions'], 'readwrite', async (s) => {
    const doc = await wait(s.docs.get(id));
    if (!doc || doc.kind !== kind) throw new StoreError(TEXT.gone, 404);
    if (!body.force && body.version !== doc.version) throw new StoreError(TEXT.changed, 409, { current: doc });
    if (data !== undefined) {
      const before = await wait(s.data.get(id));
      const plan = versionPlan(await versionHeads(s.versions, id), body.snapshot === true || body.force === true);
      if (plan.keep && before) await wait(s.versions.add({ doc: id, name: doc.name, version: doc.version, saved_at: doc.updated_at, kept_at: now(), data: before.data }));
      for (const v of plan.drop) s.versions.delete(v.id);
      s.data.put({ id, data });
      doc.thumb = thumbOf(data);
    }
    if (name !== undefined) doc.name = name;
    doc.version += 1;
    doc.updated_at = now();
    await wait(s.docs.put(doc));
    return doc;
  });
}

/** The versions of a document without their contents, oldest first. */
function versionHeads(store, id) {
  return new Promise((resolve, reject) => {
    const out = [];
    const q = store.index('doc').openCursor(IDBKeyRange.only(id));
    q.onerror = () => reject(q.error);
    q.onsuccess = () => {
      const c = q.result;
      if (!c) { resolve(out); return; }
      const { data, ...head } = c.value;
      out.push(head);
      c.continue();
    };
  });
}

export const remove = (kind, id) => run(['docs', 'data', 'versions'], 'readwrite', async (s) => {
  for (const v of await versionHeads(s.versions, id)) s.versions.delete(v.id);
  s.data.delete(id);
  await wait(s.docs.delete(id));
});

export const versions = (kind, id) => run(['versions'], 'readonly', async (s) => (await versionHeads(s.versions, id)).reverse());
export const version = (kind, id, vid) => run(['versions'], 'readonly', async (s) => {
  const v = await wait(s.versions.get(vid));
  if (!v || v.doc !== id) throw new StoreError(txt('Diese Version gibt es nicht mehr'), 404);
  return v;
});

/** What an app's store.js needs for its kind of document. */
export const storeFor = (kind) => ({
  list: () => list(kind),
  get: (id) => get(kind, id),
  create: (name, data) => create(kind, name, data),
  save: (id, body) => save(kind, id, body),
  remove: (id) => remove(kind, id),
  versions: (id) => versions(kind, id),
  version: (id, vid) => version(kind, id, vid),
});

// ---------------------------------------------------------------- folders

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
export const folders = () => run(['folders', 'docs'], 'readonly', async (s) => {
  const [all, docs] = await Promise.all([wait(s.folders.getAll()), wait(s.docs.getAll())]);
  return { folders: all.sort(byName), items: docs.filter((d) => d.folder).map((d) => ({ kind: d.kind, id: d.id, folder: d.folder })) };
});
async function freeName(store, name, except = 0) {
  if ((await wait(store.getAll())).some((f) => f.id !== except && f.name.toLowerCase() === name.toLowerCase())) throw new StoreError(txt('Es gibt schon einen Ordner mit diesem Namen'), 409);
}
export const createFolder = (v) => run(['folders'], 'readwrite', async (s) => {
  const f = { name: cleanName(v, 60), created_at: now() };
  await freeName(s.folders, f.name);
  f.id = await wait(s.folders.add(f));
  return f;
});
export const renameFolder = (id, v) => run(['folders'], 'readwrite', async (s) => {
  const name = cleanName(v, 60);
  await freeName(s.folders, name, id);
  const f = await wait(s.folders.get(id));
  if (!f) throw new StoreError(txt('Diesen Ordner gibt es nicht mehr'), 404);
  await wait(s.folders.put({ ...f, name }));
});
export const deleteFolder = (id) => run(['folders', 'docs'], 'readwrite', async (s) => {
  for (const d of await wait(s.docs.getAll())) if (d.folder === id) s.docs.put({ ...d, folder: null });
  await wait(s.folders.delete(id));
});
export const putInFolder = (kind, id, folder) => run(['docs'], 'readwrite', async (s) => {
  const d = await wait(s.docs.get(id));
  if (!d) throw new StoreError(TEXT.gone, 404);
  await wait(s.docs.put({ ...d, folder }));
});

// ---------------------------------------------------------------- files

/** Keep a picture ('img'), a video or sound ('media') or a mesh ('mesh'); returns its address for documents. */
export async function putFile(blob, kind = 'img') {
  askToKeep();
  const key = `${kind}/${crypto.randomUUID()}`;
  await run(['files'], 'readwrite', (s) => wait(s.files.put({ key, blob, at: Date.now() })));
  return `../files/${key}`;
}
export async function getFile(address) {
  const key = FILE.exec(address)?.[1];
  return (key && (await run(['files'], 'readonly', (s) => wait(s.files.get(key))))?.blob) || null;
}

/**
 * Forget files no document and no version uses any more. Files of the last day stay: a window may
 * still hold them in its undo steps, or be about to save them.
 */
export const tidy = () => run(['data', 'versions', 'files'], 'readwrite', async (s) => {
  const used = new Set();
  for (const store of [s.data, s.versions]) {
    await new Promise((resolve, reject) => {
      const q = store.openCursor();
      q.onerror = () => reject(q.error);
      q.onsuccess = () => {
        const c = q.result;
        if (!c) { resolve(); return; }
        for (const m of JSON.stringify(c.value.data).matchAll(FILES_IN)) used.add(m[1]);
        c.continue();
      };
    });
  }
  let gone = 0;
  await new Promise((resolve, reject) => {
    const q = s.files.openCursor();
    q.onerror = () => reject(q.error);
    q.onsuccess = () => {
      const c = q.result;
      if (!c) { resolve(); return; }
      if (!used.has(c.key) && Date.now() - c.value.at > 24 * HOUR) { c.delete(); gone += 1; }
      c.continue();
    };
  });
  return gone;
});

// ---------------------------------------------------------------- for the backup

export const everything = () => run(['docs', 'data', 'folders'], 'readonly', async (s) => {
  const [docs, data, all] = await Promise.all([wait(s.docs.getAll()), wait(s.data.getAll()), wait(s.folders.getAll())]);
  const by = new Map(data.map((d) => [d.id, d.data]));
  return { folders: all, docs: docs.map((d) => ({ ...d, data: by.get(d.id) })) };
});
export const hasFile = (key) => run(['files'], 'readonly', async (s) => (await wait(s.files.getKey(key))) !== undefined);
export const addFile = (key, blob) => run(['files'], 'readwrite', (s) => wait(s.files.put({ key, blob, at: Date.now() })));

// ---------------------------------------------------------------- keeping it

let asked = false;
/** Ask the browser not to clear this data by itself when room gets short. */
function askToKeep() {
  if (asked) return;
  asked = true;
  navigator.storage?.persist?.().catch(() => {});
}
