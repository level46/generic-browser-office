// Saving: nothing typed gets lost when a document is left while a save is running
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { autosave, settle } from '../shared/autosave.js';

const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
const fault = (status) => Object.assign(new Error(`Error ${status}`), { status });
const stopped = (timer) => !timer || timer._destroyed;

/** Two stored documents and an editor that has the first one open. put: what happens instead of storing. */
function setup(put = (id, body, store) => store(id, body)) {
  const db = new Map([[1, { id: 1, name: 'A', version: 1, data: 'a1' }], [2, { id: 2, name: 'B', version: 1, data: 'b1' }]]);
  const store = (id, body) => {
    const d = db.get(id);
    if (!body.force && body.version !== d.version) throw fault(409);
    Object.assign(d, { name: body.name, data: body.data, version: d.version + 1 });
    return { version: d.version };
  };
  const ed = {
    docId: null, version: 0, name: '', text: '', cell: null, dirty: false, saving: null, pending: 0, saveTimer: 0, status: '',
    docName() { return this.name; },
    docData() { return this.text; },
    showDoc(d) { this.open(d); },
    saveStatus(t) { this.status = t; },
    open(d) { Object.assign(this, { docId: d.id, version: d.version, name: d.name, text: d.data, dirty: false }); },
    type(t) { this.text = t; this.dirty = true; this.saveSoon(100000); },
    commitPending() {
      if (this.cell === 'not allowed') return false;
      if (this.cell !== null) { this.type(this.cell); this.cell = null; }
      return true;
    },
    ...autosave({ put: async (id, body) => put(id, body, store), get: async (id) => ({ ...db.get(id) }), retryAfter: 100000, pendingMax: 250 }),
  };
  ed.open(db.get(1));
  return { ed, db };
}
/** The first save waits for g. */
const slow = (g) => { let n = 0; return async (id, body, store) => { if (n++ === 0) await g.p; return store(id, body); }; };
let asked;
beforeEach(() => { asked = []; globalThis.confirm = (t) => { asked.push(t); return true; }; globalThis.document = { activeElement: null }; });

describe('leaving a document', () => {
  it('saves what was typed while a save was running, and the half-typed cell', async () => {
    const g = gate(), { ed, db } = setup(slow(g));
    ed.type('a2'); ed.flush(); ed.type('a3'); ed.cell = 'a4';
    const left = ed.leave();
    g.open();
    assert.equal(await left, true);
    assert.equal(db.get(1).data, 'a4'); assert.equal(ed.docId, null); assert.ok(stopped(ed.saveTimer)); assert.deepEqual(asked, []);
  });
  it('saves what is typed while it is already waiting', async () => {
    const g = gate(), { ed, db } = setup(slow(g));
    ed.type('a2');
    const left = ed.leave();
    ed.cell = 'a3';
    g.open();
    assert.equal(await left, true); assert.equal(db.get(1).data, 'a3');
  });
  it('still saves the next document afterwards', async () => {
    const g = gate(), { ed, db } = setup(slow(g));
    ed.type('a2'); ed.flush();
    const left = ed.leave();
    g.open(); await left;
    ed.open(db.get(2)); ed.type('b2'); await ed.flush();
    clearTimeout(ed.saveTimer);
    assert.equal(db.get(1).data, 'a2'); assert.equal(db.get(2).data, 'b2');
  });
  it('keeps the document open when the person comes back while it is being saved', async () => {
    const g = gate(), { ed, db } = setup(slow(g));
    let wanted = true;
    ed.type('a2');
    const left = ed.leave(() => wanted);
    wanted = false; g.open();
    assert.equal(await left, false); assert.equal(ed.docId, 1);
    ed.type('a3'); await ed.flush();
    clearTimeout(ed.saveTimer);
    assert.equal(db.get(1).data, 'a3');
  });
  it('asks when saving fails, and stays with everything if wished', async () => {
    const { ed, db } = setup(async () => { throw fault(507); });
    ed.type('a2');
    globalThis.confirm = (t) => { asked.push(t); return false; };
    assert.equal(await ed.leave(), false);
    assert.deepEqual([ed.docId, ed.text, ed.dirty, asked.length], [1, 'a2', true, 1]); assert.ok(!stopped(ed.saveTimer));
    globalThis.confirm = () => true;
    assert.equal(await ed.leave(), true);
    assert.equal(ed.docId, null); assert.ok(stopped(ed.saveTimer)); assert.equal(db.get(1).data, 'a1');
  });
  it('stays without asking while an entry is not allowed in its cell', async () => {
    const { ed, db } = setup();
    ed.type('a2'); ed.cell = 'not allowed';
    assert.equal(await ed.leave(), false); assert.equal(ed.docId, 1); assert.deepEqual(asked, []);
    ed.cell = null;
    assert.equal(await ed.leave(), true); assert.equal(db.get(1).data, 'a2');
  });
  it('waits for a picture that is still being kept, but not for ever', async () => {
    const { ed, db } = setup();
    ed.pending = 1;
    setTimeout(() => { ed.pending = 0; ed.type('picture'); }, 50);
    assert.equal(await ed.leave(), true); assert.equal(db.get(1).data, 'picture');
    ed.open(db.get(2)); ed.pending = 1;
    assert.equal(await ed.leave(), true); assert.equal(asked.length, 1);
  });
});

describe('saving', () => {
  it('runs one save at a time', async () => {
    let running = 0, most = 0;
    const { ed, db } = setup(async (id, body, store) => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 5)); running--; return store(id, body); });
    const all = [];
    for (const t of ['x', 'y', 'z']) { ed.type(t); all.push(ed.flush()); }
    await Promise.all(all);
    clearTimeout(ed.saveTimer);
    assert.equal(most, 1); assert.equal(db.get(1).data, 'z'); assert.deepEqual(asked, []);
  });
  it('tries again when the storage was full, but not when the document is gone', async () => {
    for (const [status, again] of [[507, true], [0, true], [404, false]]) {
      const { ed } = setup(async () => { throw fault(status); });
      ed.type('a2'); await ed.flush();
      assert.equal(ed.dirty, true); assert.equal(!stopped(ed.saveTimer), again, String(status));
      clearTimeout(ed.saveTimer);
    }
  });
  it('keeps what is typed while a conflict is being settled', async () => {
    const { ed, db } = setup(async (id, body, store) => { if (body.force) ed.type('a3'); return store(id, body); });
    db.get(1).version = 5;
    ed.type('a2'); await ed.flush();
    assert.equal(asked.length, 1); assert.equal(ed.dirty, true);
    await ed.flush();
    clearTimeout(ed.saveTimer);
    assert.equal(db.get(1).data, 'a3');
  });
});

describe('the other apps', () => {
  it('settle saves again until nothing is left, and stops when the document is no longer there', async () => {
    let left = 3, here = true;
    const way = { here: () => here, unsaved: () => left > 0, save: async () => { left--; }, failed: () => false };
    assert.equal(await settle(way), true); assert.equal(left, 0);
    left = 3; way.save = async () => { here = false; };
    await settle(way);
    assert.equal(left, 3); assert.deepEqual(asked, []);
  });
  it('the main file of every app can be read', () => {
    for (const app of ['texts', 'tables', 'slides', 'drawing', 'models', 'films']) execFileSync(process.execPath, ['--check', new URL(`../${app}/js/main.js`, import.meta.url).pathname], { stdio: 'pipe' });
  });
  it('a film is only left when files being opened are in it', () => {
    const main = readFileSync(new URL('../films/js/main.js', import.meta.url), 'utf8'), editor = readFileSync(new URL('../films/js/editor.js', import.meta.url), 'utf8');
    assert.match(main, /unsaved: \(\) => ed\.opening\(\)/); assert.match(main, /docId: \(\) => openDoc\?\.id/);
    assert.match(editor, /hooks\.docId\(\) !== doc\) return note\(''\);/); assert.doesNotMatch(editor, /ed\.movie\) addFiles\(/);
  });
  it('every app leaves a document only by way of settle', () => {
    for (const app of ['drawing', 'models', 'films']) {
      const s = readFileSync(new URL(`../${app}/js/main.js`, import.meta.url), 'utf8'), route = s.slice(s.indexOf('async function route()'));
      assert.match(route.slice(0, route.indexOf('openDoc = null')), /await saveBeforeLeaving\(/, app); assert.match(s, /while \(saving\) await saving;/, app);
    }
    for (const app of ['tables', 'texts', 'slides']) assert.match(readFileSync(new URL(`../${app}/js/main.js`, import.meta.url), 'utf8'), /await (app|editor)\.leave\(/, app);
  });
});
