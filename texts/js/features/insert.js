/**
 * Einfügen: footnotes (a number in the text, the note in data-note; listed below the text and
 * real footnotes in Word), special characters and emoji, the header and footer dialog.
 */
import { txt } from '../../../shared/lang.js';
import { SPECIAL_CHARS, normalizeHf } from '../model.js';
import { dialog, el, row, select } from '../../../tables/js/ui.js';

const ALIGN_OPTIONS = [['left', txt('Links')], ['center', txt('Mitte§centre')], ['right', txt('Rechts')]];

export const insert = {
  /** Ask for the note and put a footnote at the caret (or edit `sup`). */
  editFootnote(sup = null) {
    this.rememberSelection();
    const ta = el('textarea', { class: 'tdlg-text', rows: '4', maxlength: '2000', 'aria-label': txt('Text der Fußnote') });
    ta.value = sup?.dataset.note ?? '';
    const actions = [
      { label: txt('Abbrechen') },
      {
        label: sup ? txt('Speichern') : txt('Einfügen'),
        primary: true,
        onclick: () => {
          const text = ta.value.trim();
          if (!text) return false;
          if (sup) this.mutate(() => (sup.dataset.note = text));
          else this.insertFootnote(text);
        },
      },
    ];
    if (sup) actions.unshift({ label: txt('Fußnote löschen'), onclick: () => this.mutate(() => sup.remove()) });
    dialog(sup ? txt`Fußnote ${sup.textContent}` : txt('Fußnote einfügen'), [
      ta,
      el('p', { class: 'tdlg-hint' }, txt('Die Nummer steht im Text, die Fußnoten stehen unter dem Text. In Word-Dateien werden es echte Fußnoten unten auf der Seite.')),
    ], actions, { onclose: () => this.el.focus({ preventScroll: true }) });
    ta.focus();
  },

  insertFootnote(text) {
    this.focus();
    const sup = document.createElement('sup');
    sup.className = 'fn';
    sup.setAttribute('contenteditable', 'false');
    sup.dataset.note = text;
    sup.textContent = '0';
    this.mutate(() => {
      const sel = document.getSelection();
      const r = sel.getRangeAt(0);
      r.collapse(false);
      r.insertNode(sup);
      r.setStartAfter(sup);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      this.numberFootnotes();
    });
  },

  footnoteClick(e) {
    const sup = e.target.closest?.('sup.fn');
    if (!sup || !this.el.contains(sup)) return false;
    e.preventDefault();
    this.editFootnote(sup);
    return true;
  },

  /** A footnote from the list below the text. */
  footnoteAt(i) {
    const sup = this.el.querySelectorAll('sup.fn')[i];
    if (sup) this.editFootnote(sup);
  },

  openSpecialChars() {
    this.rememberSelection();
    let close;
    const body = SPECIAL_CHARS.map(([title, chars]) => [
      el('h3', {}, title),
      el('div', { class: 'sc-grid' }, ...chars.split(' ').map((c) => el('button', {
        type: 'button', class: 'sc', title: c, onclick: () => {
          close();
          this.insertText(c);
        },
      }, c))),
    ]);
    ({ close } = dialog(txt('Sonderzeichen'), body.flat(), [{ label: txt('Schließen') }], { wide: true, onclose: () => this.el.focus({ preventScroll: true }) }));
  },

  openHfDialog() {
    const hf = this.hf ?? { head: '', foot: '', headAlign: 'center', footAlign: 'center', skipFirst: false };
    const head = el('input', { value: hf.head, maxlength: '300', placeholder: txt('z. B. {Titel}'), 'aria-label': txt('Kopfzeile') });
    const foot = el('input', { value: hf.foot, maxlength: '300', placeholder: txt('z. B. Seite {Seite} von {Seiten}'), 'aria-label': txt('Fußzeile') });
    const headAlign = select({ 'aria-label': txt('Ausrichtung der Kopfzeile') }, ALIGN_OPTIONS, hf.headAlign);
    const footAlign = select({ 'aria-label': txt('Ausrichtung der Fußzeile') }, ALIGN_OPTIONS, hf.footAlign);
    const skip = el('input', { type: 'checkbox', checked: hf.skipFirst });
    let last = foot;
    for (const x of [head, foot]) x.addEventListener('focus', () => (last = x));
    const field = (label, code) => el('button', {
      type: 'button', class: 'pill hf-field', onmousedown: (e) => e.preventDefault(), onclick: () => {
        const at = last.selectionStart ?? last.value.length;
        last.setRangeText(code, at, last.selectionEnd ?? at, 'end');
        last.focus();
      },
    }, label);
    dialog(txt('Kopf- und Fußzeile'), [
      el('div', { class: 'hf-row' }, el('span', {}, txt('Kopfzeile')), head, headAlign),
      el('div', { class: 'hf-row' }, el('span', {}, txt('Fußzeile')), foot, footAlign),
      el('div', { class: 'hf-fields' }, el('span', { class: 'tdlg-hint' }, txt('Einsetzen:')), field(txt('Seitenzahl'), txt('{Seite}')), field(txt('Seitenanzahl'), txt('{Seiten}')), field(txt('Datum'), txt('{Datum}')), field(txt('Titel'), txt('{Titel}'))),
      el('label', { class: 'tdlg-check' }, skip, txt('Nicht auf der ersten Seite')),
      el('p', { class: 'tdlg-hint' }, txt('Erscheint auf jeder Seite, beim Drucken (in Chrome und Edge) und in Word-Dateien.')),
    ], [
      { label: txt('Entfernen'), onclick: () => this.setHf(null) },
      { label: txt('Abbrechen') },
      {
        label: txt('Übernehmen'),
        primary: true,
        onclick: () => this.setHf(normalizeHf({ head: head.value, foot: foot.value, headAlign: headAlign.value, footAlign: footAlign.value, skipFirst: skip.checked })),
      },
    ], { wide: true, onclose: () => this.el.focus({ preventScroll: true }) });
    (this.hf ? head : foot).focus();
  },
};

export { row };
