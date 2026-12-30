/**
 * Format: line and paragraph spacing, checklists, columns, the format painter, the text's
 * paragraph styles (Formatvorlagen), and the shortcuts while typing ("- " starts a list, quotes
 * become „…“, "--" a dash). Also routes the editor's key and click hooks to the features.
 */
import { txt } from '../../../shared/lang.js';
import { PARA_SEL } from '../editor.js';
import { blockShortcut, cssLineHeight, inlineShortcut, normalizeStyles, smartQuote, STYLE_DEFAULTS, styleOf } from '../model.js';
import { FONTS, SIZES } from '../../../tables/js/fonts.js';
import { dialog, el } from '../../../tables/js/ui.js';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

export const format = {
  autoformat: true,
  painter: null, // { inline, block, sticky }

  /** Paragraphs, headings, list items and cells the selection touches. */
  formatBlocks() {
    const sel = document.getSelection();
    if (!sel?.rangeCount) return [];
    const range = sel.getRangeAt(0);
    const all = [...this.el.querySelectorAll(`${PARA_SEL}, li`)].filter((b) => range.intersectsNode(b) && !b.closest('.toc'));
    // A list item's own paragraphs are formatted through the item.
    const out = all.filter((b) => !(b.parentElement?.closest('li') && b.matches(PARA_SEL)));
    const first = this.blockOf(range.startContainer);
    if (first && !out.includes(first)) out.unshift(first);
    return out;
  },

  /** Line spacing as a Word multiple (1, 1.15, 1.5, …); null resets it. */
  setLineSpacing(multiple) {
    this.mutate(() => {
      for (const b of this.formatBlocks()) {
        b.style.lineHeight = multiple ? String(cssLineHeight(multiple)) : '';
        if (!b.getAttribute('style')) b.removeAttribute('style');
      }
    });
  },

  /** Space before or after the paragraphs: 12 pt, none (0), or the usual (null). */
  setParaSpace(which, pt) {
    const prop = which === 'before' ? 'marginTop' : 'marginBottom';
    this.mutate(() => {
      for (const b of this.formatBlocks()) {
        b.style[prop] = pt === null ? '' : `${pt}pt`;
        if (!b.getAttribute('style')) b.removeAttribute('style');
      }
    });
  },

  // ---------------------------------------------------------------- checklists

  /** A click on a checklist item's box ticks it. */
  checkClick(e) {
    const li = e.target.closest?.('ul.checklist > li');
    if (!li || !this.el.contains(li) || e.target !== li) return false;
    const box = li.getBoundingClientRect();
    if (e.clientX > box.left + 2) return false;
    e.preventDefault();
    this.mutate(() => li.classList.toggle('checked'));
    return true;
  },

  // ---------------------------------------------------------------- columns

  /** Two or three columns for the selected paragraphs (1: back to one). */
  setColumns(n) {
    this.mutate(() => {
      const sel = document.getSelection();
      const top = (node) => {
        let x = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        while (x && x.parentElement !== this.el) x = x.parentElement;
        return x && x.parentElement === this.el ? x : null;
      };
      const r = sel?.rangeCount ? sel.getRangeAt(0) : null;
      const a = top(r?.startContainer);
      const b = top(r?.endContainer);
      if (!a || !b) return;
      if (a === b && a.tagName === 'SECTION') {
        if (n === 1) a.replaceWith(...a.childNodes);
        else a.className = `cols${n}`;
        return;
      }
      if (n === 1) {
        for (const s of this.el.querySelectorAll(':scope > section')) if (r.intersectsNode(s)) s.replaceWith(...s.childNodes);
        return;
      }
      const sec = document.createElement('section');
      sec.className = `cols${n}`;
      a.before(sec);
      let x = a;
      while (x) {
        const next = x === b ? null : x.nextElementSibling;
        if (x.tagName === 'SECTION') sec.append(...x.childNodes);
        else if (!x.matches('.toc')) sec.append(x);
        x = next;
      }
      if (!sec.nextElementSibling) sec.after(Object.assign(document.createElement('p'), { innerHTML: '<br>' }));
    });
  },

  columnsAt() {
    const n = this.blockOf(document.getSelection()?.anchorNode)?.closest('section');
    return n ? Number(n.className.slice(4)) || 1 : 1;
  },

  // ---------------------------------------------------------------- format painter

  /** Take the formatting at the caret; the next selection gets it (sticky: until Escape). */
  startPainter(sticky = false) {
    const st = this.state();
    if (!st) return;
    const node = document.getSelection().anchorNode;
    const elx = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const cs = getComputedStyle(elx);
    const block = this.blockOf(node);
    this.painter = {
      sticky,
      inline: {
        b: st.b, i: st.i, u: st.u, s: st.s,
        font: st.font, size: st.size,
        color: cs.color,
        bg: [...ancestors(elx, this.el)].map((n) => n.style?.backgroundColor).find(Boolean) ?? '',
      },
      block: block && !block.matches('li, td, th') ? { kind: st.block, align: block.style.textAlign, lh: block.style.lineHeight, mt: block.style.marginTop, mb: block.style.marginBottom } : null,
    };
    document.body.classList.add('painting');
    this.onPainter?.(true);
  },

  stopPainter() {
    this.painter = null;
    document.body.classList.remove('painting');
    this.onPainter?.(false);
  },

  /** After a selection with the painter: apply what it took. */
  applyPainter() {
    const p = this.painter;
    const sel = document.getSelection();
    if (!p || !sel?.rangeCount || !this.el.contains(sel.anchorNode)) return;
    const wholeBlock = sel.isCollapsed;
    if (wholeBlock) {
      // A click (no selection) formats the word there.
      sel.modify('move', 'backward', 'word');
      sel.modify('extend', 'forward', 'word');
    }
    this.oneStep(() => {
      document.execCommand('styleWithCSS', false, true);
      document.execCommand('removeFormat');
      const st = this.state();
      for (const [k, cmd] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['s', 'strikeThrough']]) {
        if (!!this.state()?.[k] !== !!p.inline[k]) document.execCommand(cmd);
      }
      if (st && p.inline.font !== this.state()?.font) this.setFont(p.inline.font);
      if (p.inline.color && p.inline.color !== 'rgb(0, 0, 0)') document.execCommand('foreColor', false, p.inline.color);
      if (p.inline.bg) document.execCommand('hiliteColor', false, p.inline.bg);
      if (p.block) {
        if (this.state()?.block !== p.block.kind) this.setBlock(p.block.kind);
        for (const b of this.selectedBlocks()) {
          Object.assign(b.style, { textAlign: p.block.align, lineHeight: p.block.lh, marginTop: p.block.mt, marginBottom: p.block.mb });
          if (!b.getAttribute('style')) b.removeAttribute('style');
        }
      }
      // The size last: it rebuilds the spans, which loses the selection.
      if (p.inline.size !== this.state()?.size) this.setSize(p.inline.size);
    });
    if (!p.sticky) this.stopPainter();
  },

  // ---------------------------------------------------------------- paragraph styles

  openStylesDialog() {
    const work = {};
    for (const key of Object.keys(STYLE_DEFAULTS)) work[key] = styleOf(this.styles, key);
    const fontSel = (v) => {
      const s = el('select', { 'aria-label': txt('Schriftart') }, el('option', { value: '' }, txt('Standard (Calibri)')), ...Object.keys(FONTS).filter((f) => f !== 'Calibri').map((f) => el('option', { value: f }, f)));
      s.value = v;
      return s;
    };
    const rows = Object.entries(work).map(([key, s]) => {
      const font = fontSel(s.font);
      const size = el('input', { type: 'number', min: '6', max: '96', step: '0.5', value: String(s.pt), 'aria-label': txt('Größe in Punkt'), list: 'st-sizes' });
      const color = el('input', { type: 'color', value: s.color, 'aria-label': txt('Farbe') });
      const b = el('input', { type: 'checkbox', checked: s.b, 'aria-label': txt('Fett') });
      const i = el('input', { type: 'checkbox', checked: s.i, 'aria-label': txt('Kursiv') });
      const read = () => Object.assign(work[key], { font: font.value, pt: Number(size.value) || STYLE_DEFAULTS[key].pt, color: color.value, b: b.checked, i: i.checked });
      for (const x of [font, size, color, b, i]) x.addEventListener('input', read);
      return el('div', { class: 'st-row' },
        el('span', { class: `st-name st-${key}` }, STYLE_DEFAULTS[key].label),
        font, size, color,
        el('label', { class: 'st-flag', title: txt('Fett') }, b, el('b', {}, 'F')),
        el('label', { class: 'st-flag', title: txt('Kursiv') }, i, el('i', {}, 'K')));
    });
    dialog(txt('Formatvorlagen'), [
      el('p', { class: 'tdlg-hint' }, txt('So sehen die Absatzformate in diesem Text aus. „Text“ gilt für alles, was kein eigenes Format hat. Auch im Word-Export.')),
      el('datalist', { id: 'st-sizes' }, ...SIZES.map((n) => el('option', { value: String(n) }))),
      el('div', { class: 'st-grid' }, ...rows),
    ], [
      { label: txt('Zurücksetzen'), onclick: () => this.setStyles(null) },
      { label: txt('Abbrechen') },
      { label: txt('Übernehmen'), primary: true, onclick: () => this.setStyles(normalizeStyles(work)) },
    ], { wide: true, onclose: () => this.el.focus({ preventScroll: true }) });
  },

  // ---------------------------------------------------------------- typing shortcuts

  /** beforeinput: typographic quotes. */
  beforeTyping(e) {
    if (!this.autoformat || e.inputType !== 'insertText' || (e.data !== '"' && e.data !== "'")) return;
    e.preventDefault();
    document.execCommand('insertText', false, this.smartTyped(e.data));
  },

  smartTyped(text) {
    if (!this.autoformat || (text !== '"' && text !== "'")) return text;
    const sel = document.getSelection();
    const r = sel.getRangeAt(0);
    const n = r.startContainer;
    const prev = n.nodeType === Node.TEXT_NODE ? n.data[r.startOffset - 1] : '';
    return smartQuote(text, prev);
  },

  /** input: "- " lists, "# " headings, "..." → "…" and the like (⌘Z undoes the replacement). */
  afterInput(e) {
    if (e.inputType === 'insertParagraph') {
      // A new checklist item starts unticked.
      const li = this.blockOf(document.getSelection()?.anchorNode)?.closest('ul.checklist > li');
      if (li?.classList.contains('checked') && !li.textContent.trim()) li.classList.remove('checked');
      return;
    }
    if (!this.autoformat || e.inputType !== 'insertText' || !e.data) return;
    const sel = document.getSelection();
    if (!sel?.isCollapsed) return;
    const block = this.blockOf(sel.anchorNode);
    if (!block || block.closest('.toc')) return;
    const r = document.createRange();
    r.setStart(block, 0);
    r.setEnd(sel.anchorNode, sel.anchorOffset);
    const before = r.toString();
    const ch = e.data.slice(-1);
    if (ch === ' ' && block.matches('p') && !block.closest('li, td, th') && !block.classList.length) {
      const shortcut = blockShortcut(before);
      if (shortcut) return this.applyBlockShortcut(block, r, shortcut);
    }
    if (/[ .>)\-]/.test(ch)) {
      const rep = inlineShortcut(before);
      if (rep && sel.anchorNode.nodeType === Node.TEXT_NODE && sel.anchorOffset >= rep.remove) {
        this.checkpoint();
        this.burst = false;
        const t = sel.anchorNode;
        const at = sel.anchorOffset - rep.remove;
        t.replaceData(at, rep.remove, rep.insert);
        sel.collapse(t, at + rep.insert.length);
      }
    }
  },

  applyBlockShortcut(block, markerRange, s) {
    this.checkpoint();
    this.burst = false;
    this.oneStep(() => {
      markerRange.deleteContents();
      for (const t of [...block.childNodes]) if (t.nodeType === Node.TEXT_NODE && !t.length) t.remove();
      if (!block.firstChild) block.append(document.createElement('br'));
      // The first node stays the same when the paragraph becomes a list item or heading: the caret goes before it.
      const anchor = block.firstChild;
      const caretBefore = () => {
        if (!anchor.isConnected) return;
        const r = document.createRange();
        if (anchor.nodeType === Node.TEXT_NODE) r.setStart(anchor, 0);
        else r.setStartBefore(anchor);
        r.collapse(true);
        document.getSelection().removeAllRanges();
        document.getSelection().addRange(r);
      };
      caretBefore();
      if (s.list) {
        this.toggleList(s.list);
        caretBefore();
        const li = anchor.parentElement?.closest('li');
        if (s.list === 'ol' && s.start > 1 && li?.parentElement.children[0] === li) li.parentElement.setAttribute('start', String(s.start));
        if (s.checked) li?.classList.add('checked');
      } else {
        this.setBlock(s.block);
        caretBefore();
      }
    });
  },

  // ---------------------------------------------------------------- hooks

  keyHook(e) {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape' && this.painter) {
      this.stopPainter();
      return true;
    }
    if (mod && e.altKey && (k === 'm' || e.code === 'KeyM')) {
      e.preventDefault();
      this.addComment();
      return true;
    }
    if (mod && e.shiftKey && (k === 'e' || e.code === 'KeyE')) {
      e.preventDefault();
      this.setTrack(!this.track);
      return true;
    }
    if (mod && e.shiftKey && (e.code === 'KeyC')) {
      e.preventDefault();
      this.startPainter();
      return true;
    }
    // "---" and Enter: a line.
    if (e.key === 'Enter' && !e.shiftKey && !mod && this.autoformat) {
      const b = this.blockOf(document.getSelection()?.anchorNode);
      if (b?.matches('p') && b.parentElement === this.el && /^(-{3,}|_{3,}|\*{3,})$/.test(b.textContent.trim())) {
        e.preventDefault();
        this.mutate(() => {
          const p = Object.assign(document.createElement('p'), { innerHTML: '<br>' });
          b.replaceWith(document.createElement('hr'), p);
          const r = document.createRange();
          r.setStart(p, 0);
          document.getSelection().removeAllRanges();
          document.getSelection().addRange(r);
        });
        return true;
      }
    }
    return false;
  },

  clickHook(e) {
    return this.checkClick(e) || this.footnoteClick?.(e) || this.tocClick?.(e) || this.reviewClick?.(e);
  },
};

function* ancestors(node, stop) {
  for (let n = node; n && n !== stop; n = n.parentElement) yield n;
}
