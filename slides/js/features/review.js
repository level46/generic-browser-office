/**
 * Comments on slides (side panel: author, time, replies, done) and find & replace across all
 * slides – text boxes, shapes, table cells and notes.
 */
import { txt, LOCALE } from '../../../shared/lang.js';
import { uid } from '../deck.js';
import { clean } from '../render.js';
import { dialog, el, row } from '../../../tables/js/ui.js';

const $ = (id) => document.getElementById(id);
const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

export const review = {
  toggleComments(on = $('comments').hidden) {
    $('comments').hidden = !on;
    document.body.classList.toggle('comments-open', on);
    this.renderComments();
    this.layout();
  },

  addComment() {
    if ($('comments').hidden) this.toggleComments(true);
    this.addingComment = true;
    this.renderComments();
  },

  renderComments() {
    const box = $('comments-body');
    if (!box || $('comments').hidden) return;
    if (box.contains(document.activeElement) && document.activeElement.matches('textarea')) return;
    const s = this.slide;
    const list = s.comments ?? [];
    const save = (fn) => {
      this.checkpoint();
      fn();
      if (s.comments && !s.comments.length) delete s.comments;
      this.changed(false);
      this.renderThumb(this.current);
      this.renderComments();
      this.onState();
    };
    const writer = (label, onSave) => {
      const ta = el('textarea', { class: 'cmt-input', rows: '3', placeholder: txt('Kommentar zu dieser Folie …'), 'aria-label': label });
      const go = () => {
        const t = ta.value.trim();
        if (t) onSave(t);
        this.addingComment = false;
        this.replyTo = null;
        this.renderComments();
      };
      ta.onkeydown = (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          go();
        } else if (e.key === 'Escape') {
          this.addingComment = false;
          this.replyTo = null;
          this.renderComments();
        }
      };
      queueMicrotask(() => ta.focus());
      return el('div', { class: 'cmt-edit' }, ta, el('div', { class: 'cmt-actions' },
        el('button', { type: 'button', class: 'pill', onclick: () => {
          this.addingComment = false;
          this.replyTo = null;
          this.renderComments();
        } }, txt('Abbrechen')),
        el('button', { type: 'button', class: 'pill primary', onclick: go }, label)));
    };
    const person = (email, at) => el('div', { class: 'cmt-meta' },
      el('span', { class: 'avatar', 'aria-hidden': 'true' }, (email || '?').charAt(0)),
      el('b', {}, email || txt('Jemand')), el('time', {}, when(at)));
    box.replaceChildren(
      el('p', { class: 'cmt-slide' }, txt`Folie ${this.current + 1}`),
      ...list.map((c) => el('div', { class: `cmt-card${c.done ? ' done' : ''}` },
        person(c.by, c.at),
        el('p', { class: 'cmt-text' }, c.text),
        ...c.replies.map((r) => el('div', { class: 'cmt-reply' }, person(r.by, r.at), el('p', { class: 'cmt-text' }, r.text))),
        this.replyTo === c.id
          ? writer(txt('Antworten'), (text) => save(() => c.replies.push({ by: this.me, at: new Date().toISOString(), text })))
          : el('div', { class: 'cmt-actions' },
            c.done ? null : el('button', { type: 'button', class: 'link-btn', onclick: () => {
              this.replyTo = c.id;
              this.renderComments();
            } }, txt('Antworten')),
            el('button', { type: 'button', class: 'link-btn', onclick: () => save(() => (c.done ? delete c.done : (c.done = true))) }, c.done ? txt('Wieder öffnen') : txt('Erledigt')),
            el('button', { type: 'button', class: 'link-btn danger', onclick: () => save(() => (s.comments = list.filter((x) => x !== c))) }, txt('Löschen'))))),
      this.addingComment
        ? writer(txt('Kommentieren'), (text) => save(() => (s.comments = [...list, { id: `c${uid()}`, by: this.me, at: new Date().toISOString(), text, replies: [] }])))
        : el('button', { type: 'button', class: 'pill', onclick: () => this.addComment() }, txt('＋ Kommentar')),
      list.length || this.addingComment ? '' : el('p', { class: 'mo-hint' }, txt('Noch keine Kommentare zu dieser Folie.')),
    );
  },

  // ---------------------------------------------------------------- find and replace

  /** All places a text occurs: [{ slide, label, get, set }] (case-insensitive). */
  findAll(query, matchCase) {
    const out = [];
    if (!query) return out;
    const flags = matchCase ? 'g' : 'gi';
    const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
    const count = (html) => {
      const box = document.createElement('div');
      box.innerHTML = clean(html || '');
      return (box.textContent.match(re) ?? []).length;
    };
    this.deck.slides.forEach((s, i) => {
      for (const e of s.els) {
        if (e.html && count(e.html)) out.push({ slide: i, n: count(e.html), what: 'Text', obj: e, key: 'html' });
        for (const r of e.rows ?? []) for (const c of r) if (c.html && count(c.html)) out.push({ slide: i, n: count(c.html), what: txt('Tabelle'), obj: c, key: 'html' });
      }
      const notes = (s.notes.match(re) ?? []).length;
      if (notes) out.push({ slide: i, n: notes, what: txt('Notizen'), obj: s, key: 'notes', plain: true });
    });
    return out;
  },

  /** Replace in the text nodes only, so the formatting stays. */
  replaceIn(hit, query, by, matchCase) {
    const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
    if (hit.plain) {
      hit.obj[hit.key] = hit.obj[hit.key].replace(re, () => by);
      return;
    }
    const box = document.createElement('div');
    box.innerHTML = clean(hit.obj[hit.key] || '');
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) n.nodeValue = n.nodeValue.replace(re, () => by);
    hit.obj[hit.key] = box.innerHTML;
  },

  openFind() {
    this.commitText();
    const q = el('input', { type: 'search', placeholder: txt('Suchen'), 'aria-label': txt('Suchen') });
    const r = el('input', { placeholder: txt('Ersetzen durch'), 'aria-label': txt('Ersetzen durch') });
    const mc = el('input', { type: 'checkbox' });
    const results = el('ul', { class: 'find-list' });
    const info = el('p', { class: 'tdlg-hint' });
    const run = () => {
      const hits = this.findAll(q.value, mc.checked);
      const total = hits.reduce((n, h) => n + h.n, 0);
      info.textContent = q.value ? (total ? txt`${total} Treffer auf ${new Set(hits.map((h) => h.slide)).size} Folie(n)` : txt('Keine Treffer')) : '';
      results.replaceChildren(...hits.map((h) => el('li', {}, el('button', { type: 'button', class: 'link-btn', onclick: () => this.go(h.slide) }, txt`Folie ${h.slide + 1}`), ` · ${h.what} · ${h.n}×`)));
      return hits;
    };
    q.oninput = run;
    mc.onchange = run;
    dialog(txt('Suchen und Ersetzen'), [row(txt('Suchen'), q), row(txt('Ersetzen durch'), r), el('label', { class: 'tdlg-check' }, mc, txt('Groß-/Kleinschreibung beachten')), info, results], [
      { label: txt('Schließen') },
      {
        label: txt('Alle ersetzen'),
        primary: true,
        onclick: () => {
          const hits = run();
          if (!hits.length) return false;
          const total = hits.reduce((n, h) => n + h.n, 0);
          this.mutateDeck(() => {
            for (const h of hits) this.replaceIn(h, q.value, r.value, mc.checked);
          });
          info.textContent = txt`${total} ersetzt`;
          results.replaceChildren();
          return false;
        },
      },
    ], { wide: true, onclose: () => this.stage.focus({ preventScroll: true }) });
    q.focus();
  },
};
