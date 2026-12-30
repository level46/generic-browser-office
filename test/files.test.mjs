// The offline copy, the pages' files, the data checks and the backup file, and that nothing talks to another server
import { test } from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync, readdirSync, existsSync } from 'node:fs'; import { join } from 'node:path';
import { check } from '../shared/checks.js'; import { pack, unpack } from '../shared/backup.js'; import { cleanName, versionPlan, FILES_IN } from '../shared/db.js'; import { emptyMovie } from '../films/js/timeline.js';
const root = new URL('../', import.meta.url).pathname, read = (f) => readFileSync(join(root, f), 'utf8'), APPS = ['texts', 'tables', 'slides', 'drawing', 'models', 'films'];
const walk = (d) => readdirSync(join(root, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])), files = [...APPS, 'shared', 'icons'].flatMap(walk), pages = ['index.html', 'office.html', ...APPS.map((a) => `${a}/index.html`)];

test('the offline copy has every file of the suite', () => {
  const kept = new Set([...read('sw.js').matchAll(/^ {2}'\.\/(.+)',$/gm)].map((m) => m[1]));
  for (const f of files.filter((f) => /\.(js|css|svg|png|wasm)$/.test(f))) assert.ok(kept.has(f), f);
  for (const f of kept) assert.ok(existsSync(join(root, f)), f);
});
test('files the pages name are there', () => {
  for (const p of pages) for (const m of read(p).matchAll(/(?:src|href)="([^"#:]+)"/g)) assert.ok(existsSync(join(root, p, '..', m[1])), `${p}: ${m[1]}`);
  for (const i of JSON.parse(read('manifest.webmanifest')).icons) assert.ok(existsSync(join(root, i.src)), i.src);
});
test('no other server is asked for anything', () => {
  for (const f of files.filter((f) => /\.(js|css|html)$/.test(f) && !/vendor/.test(f)).concat('sw.js', 'office.html')) for (const m of read(f).matchAll(/(?:fetch|import|url|src|href|WebSocket|sendBeacon)\W{1,4}(https?:)?\/\/\w[^\s"'`)]*/g)) assert.fail(`${f}: ${m[0]}`);
});
test('names and versions', () => {
  assert.equal(cleanName('  a\n b '), 'a b'); assert.throws(() => cleanName('  '));
  assert.equal('x ../files/img/01234567-89ab-cdef-0123-456789abcdef"'.match(FILES_IN)?.length, 1);
  assert.equal(typeof versionPlan, 'function');
});
test('what a backup may bring in', () => {
  const movie = emptyMovie(); assert.equal(check('movies', movie), movie);
  assert.throws(() => check('movies', { ...movie, clips: 'x' })); assert.throws(() => check('letters', {})); assert.throws(() => check('workbooks', { sheets: [] }));
  assert.throws(() => check('workbooks', { sheets: [{ name: 'a', cells: [['x', {}]], widths: [] }] }));
  assert.deepEqual(check('documents', { v: 1, html: '<p>a</p>', other: 1 }), { v: 1, html: '<p>a</p>' });
  assert.throws(() => check('presentations', { v: 1, slides: {} }));
});
test('a backup file comes back the same, and a damaged one is refused', async () => {
  const id = 'img/01234567-89ab-cdef-0123-456789abcdef', blob = new Blob([new Uint8Array([1, 2, 3])]), index = { format: 1, docs: [{ name: 'Ä' }], folders: [], files: [{ key: id, size: 3, type: 'image/png' }, { key: id.replace('0', 'f'), size: 2, type: '' }] };
  const file = pack(index, [blob, new Blob(['ab'])]), back = await unpack(file);
  assert.deepEqual(back.index, index); assert.deepEqual([...new Uint8Array(await back.part(0).arrayBuffer())], [1, 2, 3]); assert.equal(back.part(0).type, 'image/png'); assert.equal(await back.part(1).text(), 'ab');
  await assert.rejects(unpack(file.slice(0, file.size - 1))); await assert.rejects(unpack(new Blob(['PK..'])));
  await assert.rejects(unpack(pack({ ...index, files: [{ key: '../x', size: 5 }] }, [new Blob(['hello'])])));
});
