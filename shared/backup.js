/**
 * All documents in one file and back. The file: the line "GBOF1", the length of the index in
 * bytes and a line end, the index as JSON, then the pictures, videos and meshes one after the
 * other. Everything stays a Blob, so that films don't have to fit into memory.
 */
import { txt } from './lang.js';
import * as db from './db.js';
import { check } from './checks.js';

const MAGIC = 'GBOF1\n';
const FORMAT = 1;

/** { index, parts } → one Blob. index.files must describe the parts in their order. */
export function pack(index, parts) {
  const json = new TextEncoder().encode(JSON.stringify(index));
  return new Blob([MAGIC, `${json.length}\n`, json, ...parts], { type: 'application/octet-stream' });
}
/** The index, and part(i) for the i-th file. Throws when the file is something else or cut off. */
export async function unpack(blob) {
  const bad = () => new db.StoreError(txt('Das ist keine Sicherung aus dieser Office-Suite'), 400);
  const head = await blob.slice(0, 40).text();
  const m = /^GBOF1\n(\d{1,12})\n/.exec(head);
  if (!m) throw bad();
  const start = m[0].length, end = start + Number(m[1]);
  let index;
  try { index = JSON.parse(await blob.slice(start, end).text()); } catch { throw bad(); }
  if (index?.format !== FORMAT || !Array.isArray(index.docs) || !Array.isArray(index.folders) || !Array.isArray(index.files)) throw bad();
  let at = end;
  const places = index.files.map((f) => {
    if (!f || !/^(img|media|mesh)\/[0-9a-f-]{36}$/.test(f.key) || !Number.isInteger(f.size) || f.size < 0) throw bad();
    const from = at;
    at += f.size;
    return [from, at, String(f.type || '')];
  });
  if (at !== blob.size) throw new db.StoreError(txt('Die Sicherung ist unvollständig'), 400);
  return { index, part: (i) => blob.slice(...places[i]) };
}

/** Everything as one Blob. Earlier versions stay out. */
export async function makeBackup() {
  const { docs, folders } = await db.everything();
  const keys = [...new Set(docs.flatMap((d) => [...JSON.stringify(d.data).matchAll(db.FILES_IN)].map((m) => m[1])))];
  const files = [], parts = [];
  for (const key of keys) {
    const blob = await db.getFile(`../files/${key}`);
    if (!blob) continue;
    files.push({ key, size: blob.size, type: blob.type });
    parts.push(blob);
  }
  const index = {
    format: FORMAT, made: new Date().toISOString(),
    folders: folders.map((f) => ({ id: f.id, name: f.name })),
    docs: docs.map(({ kind, name, uid, version, created_at, updated_at, folder, data }) => ({ kind, name, uid, version, created_at, updated_at, folder, data })),
    files,
  };
  return pack(index, parts);
}

const DAY = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;
/**
 * Read a backup in. Nothing here is replaced: a document that is here in the same state is left
 * out, one that has changed since comes in beside it as a copy. → { added, copies, same, bad }
 */
export async function readBackup(blob, copyName = (n) => n) {
  const { index, part } = await unpack(blob);
  const out = { added: 0, copies: 0, same: 0, bad: 0 };
  const have = new Map((await db.everything()).docs.map((d) => [d.uid, d]));
  // Folders are matched by name.
  const here = new Map((await db.folders()).folders.map((f) => [f.name.toLowerCase(), f.id]));
  const folderOf = new Map();
  const take = [];
  for (const d of index.docs) {
    const old = have.get(d?.uid);
    if (old && old.version === d.version && old.updated_at === d.updated_at) { out.same += 1; continue; }
    try { take.push([{ ...d, data: check(d.kind, d.data), name: db.cleanName(d.name) }, old]); } catch { out.bad += 1; }
  }
  // Files first, so that a document never comes without its pictures.
  const needed = new Set(take.flatMap(([d]) => [...JSON.stringify(d.data).matchAll(db.FILES_IN)].map((m) => m[1])));
  for (const [i, f] of index.files.entries()) if (needed.has(f.key) && !(await db.hasFile(f.key))) await db.addFile(f.key, part(i));
  for (const [d, old] of take) {
    let folder = null;
    const name = index.folders.find((f) => f?.id === d.folder)?.name;
    if (typeof name === 'string' && name.trim()) {
      if (!folderOf.has(name)) folderOf.set(name, here.get(name.trim().toLowerCase()) ?? (await db.createFolder(name)).id);
      folder = folderOf.get(name);
    }
    const time = (v) => (DAY.test(v) ? v : undefined);
    const more = { folder, ...(time(d.updated_at) && { updated_at: d.updated_at }), ...(time(d.created_at) && { created_at: d.created_at }) };
    // The same document keeps its mark, so that reading the file twice doesn't double it.
    if (!old && typeof d.uid === 'string' && d.uid.length <= 40) Object.assign(more, { uid: d.uid, version: Number.isInteger(d.version) ? d.version : 1 });
    await db.create(d.kind, old ? copyName(d.name) : d.name, d.data, more);
    out[old ? 'copies' : 'added'] += 1;
  }
  return out;
}
