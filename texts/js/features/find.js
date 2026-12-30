/**
 * Suchen und Ersetzen (⌘F): the matches are highlighted without touching the text (CSS Custom
 * Highlights), the current one more strongly; replacing is one undo step.
 */
import { txt } from '../../../shared/lang.js';
import { findAll } from '../model.js';

const $ = (id) => document.getElementById(id);
const BLOCKS = 'p, h1, h2, h3, h4, blockquote, li, td, th';

export const find = {
  matches: [],
  matchIndex: -1,

  openFind(withReplace = false) {
    const bar = $('findbar');
    bar.hidden = false;
    if (withReplace) $('fb-replace-row').hidden = false;
    $('fb-toggle').setAttribute('aria-expanded', String(!$('fb-replace-row').hidden));
    const sel = document.getSelection();
    const picked = sel?.rangeCount && this.el.contains(sel.anchorNode) ? sel.toString().trim() : '';
    if (picked && !picked.includes('\n') && picked.length < 100) $('fb-q').value = picked;
    this.rememberSelection();
    $('fb-q').focus();
    $('fb-q').select();
    this.findRun(true);
  },

  closeFind() {
    $('findbar').hidden = true;
    const cur = this.matches[this.matchIndex];
    this.matches = [];
    this.paintMatches();
    this.el.focus({ preventScroll: true });
    if (cur) {
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(cur);
    }
  },

  /** The text of the editor as one string ("\n" between blocks) and where each piece is. */
  textMap() {
    const pieces = [];
    let text = '';
    let lastBlock = null;
    const walker = document.createTreeWalker(this.el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement.closest('.toc, sup.fn, del.tc') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const block = n.parentElement.closest(BLOCKS);
      if (block !== lastBlock && text) text += '\n';
      lastBlock = block;
      pieces.push({ node: n, start: text.length });
      text += n.data;
    }
    return { text, pieces };
  },

  /** A DOM range for [start, end) of the text map. */
  rangeOf(map, start, end) {
    const at = (pos, isEnd) => {
      let lo = 0;
      let hi = map.pieces.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (map.pieces[mid].start <= pos - (isEnd ? 1 : 0)) lo = mid;
        else hi = mid - 1;
      }
      const p = map.pieces[lo];
      return [p.node, Math.min(p.node.length, pos - p.start)];
    };
    const r = document.createRange();
    r.setStart(...at(start, false));
    r.setEnd(...at(end, true));
    return r;
  },

  findOptions() {
    return { matchCase: $('fb-case').checked, whole: $('fb-word').checked };
  },

  /** Search again (keep: stay near the caret / the current match). */
  findRun(fromCaret = false) {
    if ($('findbar').hidden) return;
    const q = $('fb-q').value;
    const map = this.textMap();
    this.matches = findAll(map.text, q, this.findOptions()).map(([a, b]) => this.rangeOf(map, a, b));
    if (!this.matches.length) this.matchIndex = -1;
    else if (fromCaret || this.matchIndex < 0) {
      const ref = this.savedRange;
      const i = ref ? this.matches.findIndex((m) => m.compareBoundaryPoints(Range.START_TO_START, ref) >= 0) : 0;
      this.matchIndex = i < 0 ? 0 : i;
    } else this.matchIndex = Math.min(this.matchIndex, this.matches.length - 1);
    this.paintMatches();
    this.showMatch();
  },

  paintMatches() {
    if (!window.CSS?.highlights) return;
    CSS.highlights.delete('find');
    CSS.highlights.delete('find-cur');
    if (!this.matches.length) return;
    CSS.highlights.set('find', new Highlight(...this.matches));
    const cur = this.matches[this.matchIndex];
    if (cur) CSS.highlights.set('find-cur', new Highlight(cur));
  },

  showMatch() {
    const q = $('fb-q').value;
    const n = this.matches.length;
    $('fb-info').textContent = !q ? '' : n ? txt`${this.matchIndex + 1} von ${n}` : this.replaced ? txt`${this.replaced} ersetzt` : txt('Keine Treffer');
    $('fb-info').classList.toggle('none', !!q && !n && !this.replaced);
    const cur = this.matches[this.matchIndex];
    if (!cur) return;
    const rect = cur.getBoundingClientRect();
    const sc = $('scroller').getBoundingClientRect();
    if (rect.top < sc.top + 40 || rect.bottom > sc.bottom - 40) {
      $('scroller').scrollBy({ top: rect.top - sc.top - sc.height / 3 });
    }
    // Without highlight support the match is selected instead.
    if (!window.CSS?.highlights) {
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(cur);
    }
  },

  findStep(dir) {
    if (!this.matches.length) return this.findRun();
    this.matchIndex = (this.matchIndex + dir + this.matches.length) % this.matches.length;
    this.paintMatches();
    this.showMatch();
  },

  replaceRange(r, text) {
    r.deleteContents();
    if (text) {
      const t = r.startContainer;
      if (t.nodeType === Node.TEXT_NODE) t.insertData(r.startOffset, text);
      else r.insertNode(document.createTextNode(text));
    }
  },

  replaceOne() {
    const cur = this.matches[this.matchIndex];
    if (!cur) return this.findRun();
    const text = $('fb-r').value;
    this.mutate(() => this.replaceRange(cur, text));
    this.findRun();
  },

  replaceAll() {
    if (!this.matches.length) return;
    const text = $('fb-r').value;
    const n = this.matches.length;
    // From the end, so earlier ranges stay valid.
    this.mutate(() => {
      for (const r of [...this.matches].reverse()) this.replaceRange(r, text);
      this.el.normalize();
    });
    this.matchIndex = -1;
    this.replaced = n;
    this.findRun();
  },
};
