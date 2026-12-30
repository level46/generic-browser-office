/**
 * The text editor: a contenteditable "sheet of paper" with formatting commands, its own undo
 * history, pictures (kept as files), tables, autosave with conflict handling, and the
 * toolbar's state. Everything that goes in (loading, pasting, importing) is cleaned by
 * sanitize.js first.
 */
import { txt } from '../../shared/lang.js';
import { sanitize } from './sanitize.js';
import { docData, getDocument, uploadImage } from './store.js';
import { author } from '../../shared/author.js';
import { normalizePage, pageSize } from './page.js';
import { normalizeComments, normalizeHf, normalizeStyles } from './model.js';
import { FONTS } from '../../tables/js/fonts.js';

const $ = (id) => document.getElementById(id);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const BLOCK_SEL = 'p, h1, h2, h3, h4, blockquote, li, td, th';
/** Paragraph-like blocks (not list items or cells). */
export const PARA_SEL = 'p, h1, h2, h3, h4, blockquote';
const MAX_IMAGE_PX = 2000;

/** The text's own font stack, the size it starts with (pt). */
export const DEFAULT_FONT_STACK = 'Calibri, Carlito, "Segoe UI", system-ui, sans-serif';
export const DEFAULT_PT = 11;

export class Editor {
  docId = null;
  version = 0;
  name = '';
  dirty = false;
  saving = null; // the running save (see shared/autosave.js)
  pending = 0; // pictures still uploading
  saveTimer = 0;
  undoStack = [];
  redoStack = [];
  burst = false;
  burstTimer = 0;
  savedRange = null;
  me = author(); // who is writing (for comments and tracked changes)
  hf = null;
  styles = null;
  comments = [];
  track = false;
  noCheckpoint = false;
  onSaved = () => {};

  constructor(el) {
    this.el = el;
    document.execCommand('defaultParagraphSeparator', false, 'p');
    el.addEventListener('beforeinput', (e) => this.onBeforeInput(e));
    el.addEventListener('input', (e) => {
      this.afterInput?.(e);
      this.changed();
    });
    // Pictures change the layout once they have loaded.
    el.addEventListener('load', () => this.scheduleLayout?.(), true);
    el.addEventListener('paste', (e) => this.onPaste(e));
    el.addEventListener('drop', (e) => this.onDrop(e));
    el.addEventListener('keydown', (e) => this.onKey(e));
    el.addEventListener('click', (e) => this.onClick(e));
    document.addEventListener('selectionchange', () => {
      const sel = document.getSelection();
      if (sel?.rangeCount && this.el.contains(sel.anchorNode)) {
        this.savedRange = sel.getRangeAt(0).cloneRange();
        if (!this.typing) this.burst = false; // moving the caret starts a new undo step
        this.onSelection?.();
      }
    });
  }

  // ---------------------------------------------------------------- loading and saving

  open(doc, keepPlace = false) {
    const sel = keepPlace ? this.savePath() : null;
    this.docId = doc.id;
    this.version = doc.version;
    this.name = doc.name;
    this.page = normalizePage(doc.data?.page);
    this.hf = normalizeHf(doc.data?.hf);
    this.styles = normalizeStyles(doc.data?.styles);
    this.comments = normalizeComments(doc.data?.comments);
    this.track = doc.data?.track === true;
    this.el.innerHTML = sanitize(doc.data?.html ?? '');
    this.applyPage();
    this.applyStyles?.();
    this.dirty = false;
    clearTimeout(this.saveTimer);
    if (!keepPlace) {
      this.undoStack = [];
      this.redoStack = [];
    }
    if (sel) this.restorePath(sel);
    this.selectImage(null);
    this.onSelection?.();
    this.onSaved('');
    this.onOpen?.();
    this.scheduleLayout?.(true);
  }

  /** What gets saved: the text, its page format and the rest (header and footer, styles, comments). */
  data() {
    const html = this.html();
    // Comments whose text was deleted go too (they stay in memory, so undo brings them back).
    const used = new Set([...html.matchAll(/data-cid="(c[a-z0-9]+)"/g)].map((m) => m[1]));
    return docData(html, this.page, { hf: this.hf, styles: this.styles, comments: this.comments.filter((c) => used.has(c.id)), track: this.track });
  }

  /** The extra parts of the text, for a copy of it. */
  extras() {
    const d = this.data();
    return { hf: d.hf, styles: d.styles, comments: d.comments, track: d.track };
  }

  /** Change the page format (size, orientation, margins) and save it. */
  setPage(page) {
    this.page = normalizePage(page);
    this.applyPage();
    this.changed();
  }

  /** Size the sheet on screen and the printed page to the page format. */
  applyPage() {
    const { w, h } = pageSize(this.page);
    const m = this.page.margin;
    const pad = `${m.t}cm ${m.r}cm ${m.b}cm ${m.l}cm`;
    Object.assign(this.el.style, { width: `${w}cm`, minHeight: `${h}cm`, padding: pad });
    let css = document.getElementById('page-css');
    if (!css) {
      css = document.createElement('style');
      css.id = 'page-css';
      document.head.append(css);
    }
    css.textContent = `@page { size: ${w}cm ${h}cm; margin: ${pad}; }` + (this.printCss?.() ?? '');
    this.scheduleLayout?.(true);
  }

  /** The text as stored: cleaned, without the editor's own markers. */
  html() {
    const clone = this.el.cloneNode(true);
    for (const img of clone.querySelectorAll('img.sel')) img.classList.remove('sel');
    for (const n of clone.querySelectorAll('.cmt.on, .tc.on')) n.classList.remove('on');
    return sanitize(clone.innerHTML);
  }

  changed() {
    this.scheduleLayout?.();
    this.dirty = true;
    this.saveSoon(1200);
    this.onChange?.();
  }

  // Saving itself (flush, leave, conflicts): shared/autosave.js.
  docName() { return this.name; }
  docData() { return this.data(); }
  showDoc(doc, keepPlace) { this.open(doc, keepPlace); }
  saveStatus(text, error) { this.onSaved(text, error); }

  /** Load a newer version from another window, if we have nothing unsaved. */
  async refresh() {
    if (this.docId === null || this.dirty || this.saving || this.pending || this.burst) return;
    try {
      const doc = await getDocument(this.docId);
      if (doc.id === this.docId && doc.version > this.version && !this.dirty && !this.saving && !this.pending && !this.burst) this.open(doc, true);
    } catch { /* offline: keep what we have */ }
  }

  // ---------------------------------------------------------------- undo history

  /** The caret as a path of child indexes from the editor, so it survives replacing the HTML. */
  savePath() {
    const sel = document.getSelection();
    if (!sel?.rangeCount || !this.el.contains(sel.anchorNode)) return null;
    const path = (node) => {
      const out = [];
      while (node && node !== this.el) {
        out.unshift([...node.parentNode.childNodes].indexOf(node));
        node = node.parentNode;
      }
      return node === this.el ? out : null;
    };
    const a = path(sel.anchorNode);
    const f = path(sel.focusNode);
    return a && f ? { a, ao: sel.anchorOffset, f, fo: sel.focusOffset } : null;
  }

  restorePath(p) {
    if (!p) return;
    const find = (path, offset) => {
      let node = this.el;
      for (const i of path) {
        const next = node.childNodes[i];
        if (!next) return [node, node.childNodes.length];
        node = next;
      }
      const max = node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length;
      return [node, Math.min(offset, max)];
    };
    try {
      const [an, ao] = find(p.a, p.ao);
      const [fn, fo] = find(p.f, p.fo);
      document.getSelection().setBaseAndExtent(an, ao, fn, fo);
    } catch { /* the structure changed too much: leave the caret alone */ }
  }

  capture() {
    return { html: this.el.innerHTML, sel: this.savePath() };
  }

  /** Remember the state before a change (one step per command or typing burst). */
  checkpoint() {
    if (this.noCheckpoint) return;
    const state = this.capture();
    const top = this.undoStack[this.undoStack.length - 1];
    if (top?.html === state.html) return;
    this.undoStack.push(state);
    if (this.undoStack.length > 60) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.capture());
    this.restore(prev);
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.capture());
    this.restore(next);
  }

  restore(state) {
    this.el.innerHTML = state.html;
    this.el.focus({ preventScroll: true });
    this.restorePath(state.sel);
    this.burst = false;
    this.selectImage(null);
    this.changed();
    this.onSelection?.();
  }

  onBeforeInput(e) {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault();
      return e.inputType === 'historyUndo' ? this.undo() : this.redo();
    }
    if (!this.burst) this.checkpoint();
    this.burst = true;
    this.typing = true;
    setTimeout(() => (this.typing = false), 60);
    clearTimeout(this.burstTimer);
    this.burstTimer = setTimeout(() => (this.burst = false), 1000);
    if (this.track && this.trackInput?.(e)) return;
    this.beforeTyping?.(e);
  }

  /** Several changes as one undo step. */
  oneStep(fn) {
    this.focus();
    this.checkpoint();
    this.burst = false;
    const was = this.noCheckpoint;
    this.noCheckpoint = true;
    try {
      fn();
    } finally {
      this.noCheckpoint = was;
    }
    this.changed();
    this.onSelection?.();
  }

  /** Type text at the caret (tracked when changes are tracked). */
  insertText(text) {
    this.focus();
    this.checkpoint();
    this.burst = false;
    if (this.track && this.insertTracked) this.insertTracked(text, true);
    else document.execCommand('insertText', false, text);
    this.changed();
    this.onSelection?.();
  }

  // ---------------------------------------------------------------- commands

  focus() {
    if (!this.el.contains(document.getSelection()?.anchorNode)) {
      this.el.focus({ preventScroll: true });
      if (this.savedRange) {
        const sel = document.getSelection();
        sel.removeAllRanges();
        sel.addRange(this.savedRange);
      }
    }
  }

  /** Keep the selection while a dialog or file picker has the focus. */
  rememberSelection() {
    const sel = document.getSelection();
    if (sel?.rangeCount && this.el.contains(sel.anchorNode)) this.savedRange = sel.getRangeAt(0).cloneRange();
  }

  /** Run a formatting command as one undo step. */
  exec(cmd, value = null) {
    this.focus();
    this.checkpoint();
    this.burst = false;
    document.execCommand('styleWithCSS', false, cmd !== 'formatBlock');
    document.execCommand(cmd, false, value);
    this.changed();
    this.onSelection?.();
  }

  /** A DOM change of our own as one undo step. */
  mutate(fn) {
    this.focus();
    this.checkpoint();
    this.burst = false;
    fn();
    this.changed();
    this.onSelection?.();
  }

  /** Paragraph style: p, h1–h4, blockquote, or title/subtitle (paragraphs with a class). */
  setBlock(kind) {
    const cls = kind === 'title' || kind === 'subtitle' ? kind : '';
    const tag = cls ? 'p' : kind;
    this.oneStep(() => {
      document.execCommand('formatBlock', false, `<${tag}>`);
      for (const b of this.selectedBlocks()) {
        b.classList.remove('title', 'subtitle');
        if (cls && b.tagName === 'P') b.classList.add(cls);
        if (!b.className) b.removeAttribute('class');
      }
    });
  }

  setFont(name) {
    this.exec('fontName', name ? (FONTS[name] ?? name) : DEFAULT_FONT_STACK);
  }

  /** Font size in points. execCommand only knows sizes 1–7, so we mark with 7 and replace it. */
  setSize(pt) {
    this.mutate(() => {
      const before = new Set(this.el.querySelectorAll('font[size="7"], span[style*="xxx-large"]'));
      document.execCommand('styleWithCSS', false, true);
      document.execCommand('fontSize', false, '7');
      for (const node of this.el.querySelectorAll('font[size="7"], span[style*="xxx-large"]')) {
        if (before.has(node)) continue;
        const span = document.createElement('span');
        span.setAttribute('style', node.getAttribute('style') || '');
        span.style.fontSize = pt === DEFAULT_PT ? '' : `${pt}pt`;
        span.append(...node.childNodes);
        node.replaceWith(span);
        if (!span.getAttribute('style')) span.replaceWith(...span.childNodes);
      }
      // Inner spans with their own size would keep it: the new size wins for the selection.
    });
  }

  setColor(which, hex) {
    if (which === 'color') this.exec('foreColor', hex ?? '#000000');
    else {
      this.focus();
      this.checkpoint();
      document.execCommand('styleWithCSS', false, true);
      if (!document.execCommand('hiliteColor', false, hex ?? 'transparent')) document.execCommand('backColor', false, hex ?? 'transparent');
      this.changed();
    }
  }

  /** The blocks the selection touches. */
  selectedBlocks() {
    const sel = document.getSelection();
    if (!sel?.rangeCount) return [];
    const range = sel.getRangeAt(0);
    const first = this.blockOf(range.startContainer);
    const blocks = [...this.el.querySelectorAll(PARA_SEL)].filter((b) => range.intersectsNode(b) && !b.closest('.toc'));
    if (first && !blocks.includes(first) && !first.matches('li, td, th')) blocks.unshift(first);
    return blocks;
  }

  blockOf(node) {
    const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    const b = el?.closest(BLOCK_SEL);
    return b && this.el.contains(b) ? b : null;
  }

  // ---------------------------------------------------------------- lists
  // Chrome's own list commands put lists inside paragraphs, so lists are done here by hand.

  /** Run fn and put the selection back where it was (the text nodes move, they don't change). */
  keepSelection(fn) {
    const sel = document.getSelection();
    const r = sel?.rangeCount ? sel.getRangeAt(0) : null;
    const pos = r && [r.startContainer, r.startOffset, r.endContainer, r.endOffset];
    this.caretTarget = null;
    fn();
    if (pos && pos[0].isConnected && pos[2].isConnected && this.el.contains(pos[0])) {
      try {
        return sel.setBaseAndExtent(...pos);
      } catch { /* moved too far */ }
    }
    // The caret's node went away (an empty item became a paragraph): go to the new place.
    if (this.caretTarget?.isConnected) {
      const range = document.createRange();
      range.selectNodeContents(this.caretTarget);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  /** The list items the selection touches. */
  selectedItems() {
    const sel = document.getSelection();
    if (!sel?.rangeCount) return [];
    const range = sel.getRangeAt(0);
    const first = this.blockOf(range.startContainer)?.closest('li');
    const items = [...this.el.querySelectorAll('li')].filter((li) => range.intersectsNode(li) && (li === first || !li.contains(range.startContainer)));
    // A nested item is selected through its own text, not because its parent item is.
    return items.filter((li) => !items.some((o) => o !== li && li.contains(o) && !o.contains(range.startContainer)) || li === first);
  }

  /** kind: 'ul', 'ol' or 'check' (a checklist: a ul with tick boxes). */
  toggleList(kind) {
    const tag = kind === 'ol' ? 'ol' : 'ul';
    const TAG = tag.toUpperCase();
    const isKind = (l) => l.tagName === TAG && l.classList.contains('checklist') === (kind === 'check');
    const make = () => {
      const n = document.createElement(tag);
      if (kind === 'check') n.className = 'checklist';
      return n;
    };
    this.mutate(() => this.keepSelection(() => {
      const items = this.selectedItems();
      if (items.length) {
        const lists = new Set(items.map((li) => li.parentElement));
        if ([...lists].every(isKind)) {
          for (const li of items) this.itemToParagraph(li);
        } else {
          for (const l of lists) {
            if (isKind(l)) continue;
            const n = make();
            n.append(...l.childNodes);
            if (kind !== 'check') for (const li of n.children) li.classList.remove('checked');
            l.replaceWith(n);
          }
        }
        return;
      }
      const blocks = this.selectedBlocks().filter((b) => b.matches(PARA_SEL));
      if (!blocks.length) {
        // Text directly in a table cell: the cell's content becomes one item.
        const cell = this.blockOf(document.getSelection()?.anchorNode);
        if (!cell?.matches('td, th')) return;
        const list = make();
        const li = document.createElement('li');
        li.append(...cell.childNodes);
        list.append(li);
        cell.append(list);
        return;
      }
      // Neighbouring paragraphs go into one list.
      let list = null;
      for (const b of blocks) {
        if (!list || list.nextElementSibling !== b) {
          list = make();
          b.before(list);
        }
        const li = document.createElement('li');
        if (b.style.textAlign) li.style.textAlign = b.style.textAlign;
        li.append(...b.childNodes);
        list.append(li);
        b.remove();
      }
    }));
  }

  /** Take an item out of its list as a paragraph (splitting the list there). */
  itemToParagraph(li) {
    const list = li.parentElement;
    const after = list.cloneNode(false);
    while (li.nextSibling) after.append(li.nextSibling);
    const p = document.createElement('p');
    if (li.style.textAlign) p.style.textAlign = li.style.textAlign;
    if (li.style.lineHeight) p.style.lineHeight = li.style.lineHeight;
    const nested = [...li.children].filter((c) => c.matches('ul, ol'));
    for (const n of nested) n.remove();
    p.append(...li.childNodes);
    if (!p.childNodes.length) p.append(document.createElement('br'));
    // (Inside another item, the paragraph stays in that item, below its text.)
    list.after(p);
    p.after(...nested, after);
    li.remove();
    this.caretTarget = p;
    if (!after.children.length) after.remove();
    if (!list.children.length) list.remove();
  }

  /** Tab / Shift+Tab in a list: nest under the item above, or move back out. */
  listIndent(dir) {
    this.mutate(() => this.keepSelection(() => {
      for (const li of dir > 0 ? this.selectedItems() : this.selectedItems().reverse()) {
        const list = li.parentElement;
        if (dir > 0) {
          const prev = li.previousElementSibling;
          if (!prev || prev.tagName !== 'LI') continue;
          let sub = [...prev.children].reverse().find((c) => c.matches('ul, ol'));
          if (!sub) {
            sub = document.createElement(list.tagName.toLowerCase());
            if (list.className) sub.className = list.className;
            prev.append(sub);
          }
          sub.append(li);
        } else {
          const parentLi = list.parentElement?.tagName === 'LI' ? list.parentElement : null;
          if (!parentLi) {
            this.itemToParagraph(li);
            continue;
          }
          // Items below move along as this item's own sub-list.
          if (li.nextElementSibling) {
            const rest = list.cloneNode(false);
            while (li.nextSibling) rest.append(li.nextSibling);
            li.append(rest);
          }
          parentLi.after(li);
          if (!list.children.length) list.remove();
        }
      }
    }));
  }

  /** Enter in an empty item leaves the list (or one level of it). */
  enterInList(e) {
    const li = this.blockOf(document.getSelection()?.anchorNode)?.closest('li');
    if (!li || li.textContent.trim() || li.querySelector('img')) return false;
    e.preventDefault();
    this.listIndent(-1);
    return true;
  }

  /** Indent: lists nest, other paragraphs move in by 1.25 cm. */
  indent(dir) {
    const sel = document.getSelection();
    if (this.blockOf(sel?.anchorNode)?.closest('li')) return this.listIndent(dir);
    this.mutate(() => {
      for (const b of this.selectedBlocks()) {
        const now = parseFloat(b.style.marginLeft) || 0;
        const next = Math.max(0, Math.min(10, Math.round(now / 1.25) + dir)) * 1.25;
        b.style.marginLeft = next ? `${next}cm` : '';
        if (!b.getAttribute('style')) b.removeAttribute('style');
      }
    });
  }

  insertHtml(html) {
    this.focus();
    this.checkpoint();
    this.burst = false;
    document.execCommand('insertHTML', false, html);
    this.changed();
  }

  link() {
    this.rememberSelection();
    const sel = document.getSelection();
    const current = this.blockOf(sel?.anchorNode) && sel.anchorNode.parentElement?.closest('a');
    let url = prompt(txt('Link-Adresse (leer lassen, um den Link zu entfernen):'), current?.getAttribute('href') ?? 'https://');
    if (url === null) return;
    url = url.trim();
    this.focus();
    if (!url || url === 'https://') {
      if (current) {
        const range = document.createRange();
        range.selectNodeContents(current);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return this.exec('unlink');
    }
    if (!/^(https?:\/\/|mailto:)/i.test(url)) url = url.includes('@') && !url.includes('/') ? `mailto:${url}` : `https://${url}`;
    if (sel.isCollapsed && !current) {
      const a = document.createElement('a');
      a.href = url;
      a.textContent = url.replace(/^mailto:/, '');
      this.insertHtml(a.outerHTML + '&nbsp;');
    } else this.exec('createLink', url);
  }

  // ---------------------------------------------------------------- pictures

  /** Shrink very large pictures before uploading; GIFs stay as they are (animation). */
  async prepareImage(file) {
    if (file.type === 'image/gif' || !/^image\/(png|jpeg|webp)$/.test(file.type)) return file;
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) return file;
    const scale = Math.min(1, MAX_IMAGE_PX / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1.5e6) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    return new Promise((res) => canvas.toBlob((b) => res(b ?? file), type, 0.88));
  }

  /** Upload pictures and put them where the caret is (or was). */
  async insertImages(files) {
    const images = [...files].filter((f) => f.type.startsWith('image/'));
    if (!images.length) return;
    this.focus();
    for (const file of images) {
      const marker = `up-${Math.random().toString(36).slice(2)}`;
      const preview = URL.createObjectURL(file);
      this.insertHtml(`<img src="${preview}" data-up="${marker}" class="uploading" style="width: 100%">`);
      await this.upload(this.el.querySelector(`img[data-up="${marker}"]`), file);
      URL.revokeObjectURL(preview);
    }
  }

  /** Replace a picture's temporary src (blob: or data:) by its uploaded copy. */
  async upload(img, blob) {
    if (!img) return;
    this.pending++;
    try {
      const prepared = await this.prepareImage(blob);
      const url = await uploadImage(prepared);
      const bmp = await createImageBitmap(prepared).catch(() => null);
      img.src = url;
      img.removeAttribute('data-up');
      img.classList.remove('uploading');
      // Small pictures keep their size; big ones fill the line.
      if (bmp) img.style.width = bmp.width >= this.el.clientWidth * 0.9 ? '100%' : `${Math.round((bmp.width / this.textWidth()) * 100)}%`;
    } catch (err) {
      img.remove();
      alert(txt`Das Bild konnte nicht gespeichert werden: ${err.message}`);
    } finally {
      this.pending--;
      this.changed();
    }
  }

  textWidth() {
    const cs = getComputedStyle(this.el);
    return this.el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  }

  /** Pictures with data: URLs (from pasting or Word files) are uploaded one by one. */
  async uploadDataImages() {
    for (const img of this.el.querySelectorAll('img[src^="data:"]')) {
      const blob = await (await fetch(img.src)).blob();
      await this.upload(img, blob);
    }
  }

  selectedImage = null;
  selectImage(img) {
    this.selectedImage?.classList.remove('sel');
    this.selectedImage = img;
    img?.classList.add('sel');
    this.onImage?.(img);
  }

  imageWidth(pct) {
    const img = this.selectedImage;
    if (!img) return;
    this.mutate(() => (img.style.width = `${pct}%`));
    this.onImage?.(img);
  }

  imageAlign(align) {
    const img = this.selectedImage;
    if (!img) return;
    this.mutate(() => {
      const block = this.blockOf(img);
      if (block) block.style.textAlign = align === 'left' ? '' : align;
    });
    this.onImage?.(img);
  }

  removeImage() {
    const img = this.selectedImage;
    if (!img) return;
    this.selectImage(null);
    this.mutate(() => img.remove());
  }

  // ---------------------------------------------------------------- tables

  insertTable(rows, cols) {
    const row = `<tr>${'<td><br></td>'.repeat(cols)}</tr>`;
    this.insertHtml(`<table><tbody>${row.repeat(rows)}</tbody></table><p><br></p>`);
  }

  currentCell() {
    const sel = document.getSelection();
    const el = sel?.anchorNode?.nodeType === Node.ELEMENT_NODE ? sel.anchorNode : sel?.anchorNode?.parentElement;
    const cell = el?.closest('td, th');
    return cell && this.el.contains(cell) ? cell : null;
  }

  tableOp(op) {
    const cell = this.currentCell();
    if (!cell) return;
    const tr = cell.parentElement;
    const table = cell.closest('table');
    const col = [...tr.children].indexOf(cell);
    const rows = [...table.querySelectorAll('tr')];
    const caretTo = (el) => {
      if (!el) return;
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(true);
      document.getSelection().removeAllRanges();
      document.getSelection().addRange(r);
    };
    this.mutate(() => {
      if (op === 'rowAbove' || op === 'rowBelow') {
        const fresh = document.createElement('tr');
        for (let i = 0; i < tr.children.length; i++) fresh.append(Object.assign(document.createElement('td'), { innerHTML: '<br>' }));
        op === 'rowAbove' ? tr.before(fresh) : tr.after(fresh);
        caretTo(fresh.children[col]);
      } else if (op === 'colLeft' || op === 'colRight') {
        for (const r of rows) {
          const ref = r.children[Math.min(col, r.children.length - 1)];
          const td = document.createElement(ref?.tagName === 'TH' ? 'th' : 'td');
          td.innerHTML = '<br>';
          if (!ref) r.append(td);
          else op === 'colLeft' ? ref.before(td) : ref.after(td);
        }
        caretTo(tr.children[op === 'colLeft' ? col : col + 1]);
      } else if (op === 'delRow') {
        const next = tr.nextElementSibling ?? tr.previousElementSibling;
        tr.remove();
        if (!table.querySelector('tr')) table.remove();
        else caretTo(next?.children[Math.min(col, next.children.length - 1)]);
      } else if (op === 'delCol') {
        for (const r of rows) r.children[col]?.remove();
        for (const r of [...table.querySelectorAll('tr')]) if (!r.children.length) r.remove();
        if (!table.querySelector('td, th')) table.remove();
        else caretTo(tr.children[Math.max(0, col - 1)]);
      } else if (op === 'header') {
        // First row as header row (bold, shaded) or back.
        const first = table.querySelector('tr');
        const toTh = first.children[0]?.tagName !== 'TH';
        for (const c of [...first.children]) {
          const n = document.createElement(toTh ? 'th' : 'td');
          for (const a of c.attributes) n.setAttribute(a.name, a.value);
          n.append(...c.childNodes);
          c.replaceWith(n);
        }
      } else if (op === 'delTable') {
        const after = table.nextElementSibling;
        table.remove();
        caretTo(after);
      }
    });
  }

  /** Tab moves between cells; Tab in the last cell adds a row. */
  tabInTable(back) {
    const cell = this.currentCell();
    if (!cell) return false;
    const cells = [...cell.closest('table').querySelectorAll('td, th')];
    const i = cells.indexOf(cell);
    let target = cells[i + (back ? -1 : 1)];
    if (!target && !back) {
      this.tableOp('rowBelow');
      return true;
    }
    if (!target) return true;
    const r = document.createRange();
    r.selectNodeContents(target);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(r);
    return true;
  }

  // ---------------------------------------------------------------- events

  onKey(e) {
    if (this.keyHook?.(e)) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z') {
      e.preventDefault();
      return e.shiftKey ? this.redo() : this.undo();
    }
    if (mod && k === 'y') {
      e.preventDefault();
      return this.redo();
    }
    if (mod && !e.shiftKey && (k === 'b' || k === 'i' || k === 'u')) {
      e.preventDefault();
      return this.exec({ b: 'bold', i: 'italic', u: 'underline' }[k]);
    }
    if (mod && k === 'k') {
      e.preventDefault();
      return this.link();
    }
    if (e.key === 'Tab' && !mod && !e.altKey) {
      if (this.tabInTable(e.shiftKey)) return e.preventDefault();
      if (this.blockOf(document.getSelection()?.anchorNode)?.closest('li')) {
        e.preventDefault();
        return this.listIndent(e.shiftKey ? -1 : 1);
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !mod && this.enterInList(e)) return;
    if ((e.key === 'Backspace' || e.key === 'Delete') && this.selectedImage) {
      e.preventDefault();
      return this.removeImage();
    }
  }

  onClick(e) {
    if (this.clickHook?.(e)) return;
    const img = e.target.closest?.('img');
    this.selectImage(img && this.el.contains(img) ? img : null);
    // Links can't be followed by clicking while writing: Cmd/Ctrl-click opens them.
    const a = e.target.closest?.('a[href]');
    if (a && (e.metaKey || e.ctrlKey) && /^(https?:|mailto:)/i.test(a.getAttribute('href'))) {
      e.preventDefault();
      window.open(a.href, '_blank', 'noopener');
    }
  }

  async onPaste(e) {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [...dt.files].filter((f) => f.type.startsWith('image/'));
    const html = dt.getData('text/html');
    e.preventDefault();
    if (files.length && !html) return this.insertImages(files);
    if (html) {
      // Comment marks stay with their own text, they aren't copied along.
      const box = document.createElement('div');
      box.innerHTML = sanitize(html, { dataImages: true });
      for (const c of box.querySelectorAll('span.cmt')) c.replaceWith(...c.childNodes);
      if (this.track && this.insertTracked) {
        this.checkpoint();
        this.burst = false;
        this.insertTracked(box.innerText.replace(/\n{2,}/g, '\n'), true);
        return this.changed();
      }
      this.insertHtml(box.innerHTML);
      await this.uploadDataImages();
      return;
    }
    const text = dt.getData('text/plain');
    if (text) this.insertText(text);
  }

  onDrop(e) {
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    const pos = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (pos) {
      const sel = document.getSelection();
      sel.removeAllRanges();
      sel.addRange(pos);
    }
    this.insertImages(files);
  }

  // ---------------------------------------------------------------- state for the toolbar

  state() {
    const sel = document.getSelection();
    const node = sel?.anchorNode;
    if (!node || !this.el.contains(node)) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const cs = getComputedStyle(el);
    const block = el.closest('h1, h2, h3, h4, blockquote, p, li, td, th');
    const q = (c) => {
      try {
        return document.queryCommandState(c);
      } catch {
        return false;
      }
    };
    const family = cs.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '');
    const blockAlign = block ? getComputedStyle(block).textAlign : 'left';
    return {
      block: !block ? 'p'
        : /^(H1|H2|H3|H4|BLOCKQUOTE)$/.test(block.tagName) ? block.tagName.toLowerCase()
        : block.classList.contains('title') ? 'title'
        : block.classList.contains('subtitle') ? 'subtitle'
        : 'p',
      font: FONTS[family] ? family : family === 'Calibri' || family === 'Carlito' ? '' : family,
      size: Math.round(parseFloat(cs.fontSize) * 0.75 * 2) / 2,
      b: q('bold'),
      i: q('italic'),
      u: q('underline'),
      s: q('strikeThrough'),
      ul: !!el.closest('ul') && !el.closest('ul').classList.contains('checklist'),
      ol: !!el.closest('ol'),
      check: !!el.closest('ul.checklist'),
      lineHeight: block?.style.lineHeight || '',
      align: blockAlign === 'start' ? 'left' : blockAlign === 'end' ? 'right' : blockAlign,
      table: !!el.closest('td, th'),
      link: !!el.closest('a'),
    };
  }

  words() {
    const count = (s) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
    // Without the table of contents, footnote numbers and deleted text.
    let n = count(this.el.innerText);
    for (const x of this.el.querySelectorAll('.toc, sup.fn, del.tc')) n -= count(x.innerText);
    return Math.max(0, n);
  }
}
