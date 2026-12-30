/**
 * The same presentation in two windows: their changes are merged per slide and per element
 * (deck.js mergeDecks), so nothing is lost.
 */
import { txt } from '../../../shared/lang.js';
import { mergeDecks, normalizeDeck, clone } from '../deck.js';
import { getPresentation, savePresentation } from '../store.js';

export const sync = {
  /**
   * Another window saved: take its version and put our unsaved changes on top of it, then save
   * that. doc: its version if we have it already.
   */
  async mergeRemote(doc = null) {
    if (this.saving) return this.mergeAndSave(doc); // part of a save that met a conflict
    return (this.saving = this.mergeAndSave(doc).finally(() => (this.saving = null)));
  },

  resolveConflict() {
    return this.mergeRemote();
  },

  async mergeAndSave(doc) {
    const id = this.docId;
    try {
      const remote = doc ?? (await getPresentation(id));
      if (id !== this.docId) return;
      this.commitText(false);
      const merged = normalizeDeck(mergeDecks(this.base, this.deck, normalizeDeck(remote.data)));
      const sel = this.selected;
      const multi = [...this.multi];
      const at = this.slide?.id;
      this.deck = merged;
      this.base = normalizeDeck(remote.data);
      this.version = remote.version;
      const i = merged.slides.findIndex((s) => s.id === at);
      this.current = i >= 0 ? i : Math.min(this.current, merged.slides.length - 1);
      this.selected = this.el(sel) ? sel : null;
      this.multi = new Set(multi.filter((x) => this.el(x)));
      this.renderAll();
      if (this.view && this.view !== 'normal') this.setView(this.view);
      // Our changes on top of theirs go out now; what is changed meanwhile goes with the next save.
      const sent = clone(this.deck);
      this.dirty = false;
      this.saved(await savePresentation(id, { name: this.name, data: sent, version: this.version }), sent);
      if (!this.dirty) this.onSaved(txt('Mit den Änderungen aus dem anderen Fenster zusammengeführt'));
    } catch (err) {
      if (err.status !== 409) return this.notSaved(err);
      // Changed again meanwhile: the next round merges once more.
      this.dirty = true;
      this.saveFailed = false;
      this.saveSoon(300);
    }
  },
};
