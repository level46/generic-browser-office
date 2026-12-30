/**
 * Automatic saving. Tables, Texts and Presentations mix autosave() into their editors; Drawing,
 * Models and Films save by themselves and only use settle() and finishTyping().
 *
 * The editor has: docId, version, dirty, saving (the running save or null), pending (files still
 * being kept), saveTimer; docName(), docData() (what to store), showDoc(doc, keepPlace),
 * saveStatus(text, error) and, if needed, commitPending() (finish what is half typed; false when
 * that is not possible) and stored(data) (this is in the database now).
 *
 * Rules that keep work from getting lost:
 *  - one save at a time; whoever wants to save waits for the running one and then saves the rest
 *  - a document is only left when everything is saved, or when the person gives up the rest
 */
import { txt } from './lang.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A full storage or trouble with the database: worth trying again. */
const passes = (status) => !status || status >= 500;

/** Leave the field being typed in, so that it reports its change. */
export function finishTyping() {
  const a = document.activeElement;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(a?.tagName ?? '')) a.blur();
}

/**
 * Before leaving a document: save until nothing is left. Resolves to false when that failed and
 * the person would rather stay. here(): the document is still open and still to be left;
 * save() waits for a running save and saves the rest; failed(): the last save did not work.
 */
export async function settle({ here, unsaved, save, failed }) {
  while (here() && unsaved()) {
    await save();
    if (failed()) break;
  }
  return !here() || !unsaved() || confirm(txt('Die letzten Änderungen konnten nicht gespeichert werden.\n\nOK: trotzdem verlassen (sie gehen verloren).\nAbbrechen: hier bleiben.'));
}

/** put(id, body) and get(id) are the store's. */
export const autosave = ({ put, get, retryAfter = 5000, pendingMax = 30000 }) => ({
  /** Save now; waits for a save that is already running. Never throws: see dirty and saveFailed. */
  async flush() {
    clearTimeout(this.saveTimer);
    const id = this.docId;
    while (this.saving) await this.saving;
    if (id === null || id !== this.docId || !this.dirty) return;
    if (this.pending) return void this.saveSoon(400);
    clearTimeout(this.saveTimer);
    await (this.saving = this.sendSave(id).finally(() => (this.saving = null)));
  },

  saveSoon(delay) {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), delay);
  },

  async sendSave(id) {
    try {
      const body = { name: this.docName(), data: this.docData(), version: this.version };
      this.dirty = false; // changes from here on need another save
      this.saveStatus(txt('Speichert …'));
      this.saved(await put(id, body), body.data);
    } catch (err) {
      if (err.status !== 409) return this.notSaved(err);
      try { await this.resolveConflict(id); } catch (e) { this.notSaved(e); }
    }
  },

  /** Everything up to this save is in the database. */
  saved(meta, data) {
    this.version = meta.version;
    this.stored?.(data);
    this.saveFailed = false;
    this.saveStatus(this.dirty ? txt('Nicht gespeichert') : txt('Gespeichert'));
  },

  notSaved(err) {
    this.dirty = true;
    this.saveFailed = true;
    this.saveStatus(txt`Nicht gespeichert: ${err.message}`, true);
    if (passes(err.status)) this.saveSoon(retryAfter);
  },

  /** Another window saved this document while we were editing it. */
  async resolveConflict(id) {
    const keepMine = confirm(
      txt`„${this.docName()}“ wurde inzwischen in einem anderen Fenster geändert.\n\nOK: die Fassung aus diesem Fenster speichern (die andere bleibt unter Versionen).\nAbbrechen: die andere Fassung laden (die letzten Änderungen hier gehen verloren).`,
    );
    if (keepMine) {
      const body = { name: this.docName(), data: this.docData(), force: true };
      this.dirty = false;
      this.saved(await put(id, body), body.data);
    } else {
      const doc = await get(id);
      this.dirty = false;
      this.saveFailed = false;
      this.showDoc(doc, true);
    }
  },

  /**
   * Close the open document once everything is saved. wanted(): still on the way out (the person
   * may have come back meanwhile). Resolves to false when the document stays open.
   */
  async leave(wanted = () => true) {
    const id = this.docId;
    if (id === null) return true;
    const here = () => this.docId === id && wanted();
    const since = Date.now();
    this.saveFailed = false;
    let kept = this.commitPending?.() === false;
    const ok = !kept && (await settle({
      here,
      unsaved: () => !kept && (this.dirty || !!this.saving || this.pending > 0),
      save: async () => {
        if (this.pending) await sleep(100);
        else await this.flush();
        // More may have been typed while waiting.
        if (here() && this.commitPending?.() === false) kept = true;
      },
      failed: () => kept || (this.pending ? Date.now() - since > pendingMax : this.saveFailed && !this.saving),
    }));
    if (!here()) return this.docId !== id;
    if (!ok || kept) return false;
    clearTimeout(this.saveTimer);
    this.docId = null;
    this.dirty = false;
    return true;
  },

  /** Save when the page is put away or closed, and have the browser ask while something is unsaved. */
  saveOnLeaving() {
    document.addEventListener('visibilitychange', () => document.hidden && this.docId !== null && this.dirty && this.flush());
    const last = () => {
      if (this.docId === null) return false;
      const kept = this.commitPending?.() === false;
      if (this.dirty && !this.saving) this.flush();
      return kept || this.dirty || !!this.saving || this.pending > 0;
    };
    addEventListener('pagehide', last);
    addEventListener('beforeunload', (e) => last() && e.preventDefault());
  },
});
