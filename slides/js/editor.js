/**
 * The slide editor: one slide on a stage, where elements are selected (one or several),
 * moved, resized, rotated, grouped and their text edited (also table cells); the slide list
 * beside it; speaker notes below; its own undo history; and autosave with conflict handling
 * like Tabellen and Texte. Features beyond that live in features/*.js and are mixed in by main.js.
 */
import { txt, LANG } from '../../shared/lang.js';
import { H, LAYOUTS, THEMES, clone, isLine, newSlide, normalizeDeck, uid, widthOf, PX_PT } from './deck.js';
import { clean, deckTheme, renderElement, renderSlide, scaledSlide, textStyle } from './render.js';
import { sanitize } from '../../texts/js/sanitize.js';
import { getPresentation, uploadImage } from './store.js';
import { author } from '../../shared/author.js';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const SNAP = 10; // slide units
const MAX_IMAGE_PX = 2400;

export class DeckEditor {
  docId = null;
  version = 0;
  name = '';
  deck = null;
  base = null; // the deck as last loaded or saved (for merging others' changes)
  current = 0;
  selected = null; // the primary selected element id
  multi = new Set(); // further selected ids (Shift-click, frame, groups)
  editing = null; // element id whose text is being edited
  editingCell = null; // { r, c } while a table cell is edited
  dirty = false;
  saving = null; // the running save (see shared/autosave.js)
  pending = 0;
  saveTimer = 0;
  undoStack = [];
  redoStack = [];
  clip = null;
  scale = 1;
  me = author();
  onSaved = () => {};
  onState = () => {};

  constructor({ stage, thumbs, notes }) {
    this.stage = stage;
    this.thumbs = thumbs;
    this.notes = notes;
    this.host = document.createElement('div');
    this.host.className = 'stage-slide';
    stage.append(this.host);
    new ResizeObserver(() => this.layout()).observe(stage);

    stage.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    stage.addEventListener('dblclick', (e) => this.onDblClick(e));
    stage.addEventListener('keydown', (e) => this.onKey(e));
    stage.addEventListener('paste', (e) => this.onPaste(e));
    stage.addEventListener('copy', (e) => this.onCopy(e, false));
    stage.addEventListener('cut', (e) => this.onCopy(e, true));
    stage.addEventListener('dragover', (e) => e.preventDefault());
    stage.addEventListener('drop', (e) => this.onDrop(e));
    notes.addEventListener('focus', () => this.checkpoint());
    notes.addEventListener('input', () => {
      this.slide.notes = notes.value.slice(0, 20000);
      this.changed(false);
    });
    thumbs.addEventListener('click', (e) => {
      const t = e.target.closest('[data-index]');
      if (t) this.go(Number(t.dataset.index));
    });
    thumbs.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (e.altKey) this.moveSlide(e.key === 'ArrowDown' ? 1 : -1);
        else this.go(this.current + (e.key === 'ArrowDown' ? 1 : -1), true);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        this.deleteSlide();
      }
    });
    this.bindThumbDrag();
  }

  get W() {
    return widthOf(this.deck);
  }
  get slide() {
    return this.deck.slides[this.current];
  }
  get theme() {
    return deckTheme(this.deck);
  }
  el(id = this.selected) {
    return this.slide?.els.find((e) => e.id === id) ?? null;
  }
  /** All selected elements, in drawing order. */
  selection() {
    const ids = new Set([this.selected, ...this.multi].filter(Boolean));
    return this.slide?.els.filter((e) => ids.has(e.id)) ?? [];
  }

  // ---------------------------------------------------------------- loading and saving

  open(doc, keepPlace = false) {
    this.docId = doc.id;
    this.version = doc.version;
    this.name = doc.name;
    this.deck = normalizeDeck(doc.data);
    this.base = clone(this.deck);
    this.dirty = false;
    clearTimeout(this.saveTimer);
    if (!keepPlace) {
      this.current = 0;
      this.undoStack = [];
      this.redoStack = [];
    }
    this.current = Math.min(this.current, this.deck.slides.length - 1);
    this.selected = keepPlace && this.el() ? this.selected : null;
    this.multi = new Set([...this.multi].filter((id) => keepPlace && this.el(id)));
    this.editing = null;
    this.editingCell = null;
    this.renderAll();
    this.onSaved('');
    this.onOpen?.();
  }

  data() {
    this.commitText();
    return this.deck;
  }

  /** dirty, save soon; full: redraw the thumbnails too */
  changed(full = true) {
    this.dirty = true;
    this.saveSoon(1200);
    if (full) this.renderThumb(this.current);
    this.onChange?.();
  }

  // Saving itself (flush, leave): shared/autosave.js. Conflicts are merged: features/sync.js.
  docName() { return this.name; }
  docData() { return clone(this.data()); }
  stored(data) { this.base = data; }
  showDoc(doc, keepPlace) { this.open(doc, keepPlace); }
  saveStatus(text, error) { this.onSaved(text, error); }

  async refresh() {
    if (this.docId === null || this.saving || this.pending || this.editing || this.dragging) return;
    try {
      const doc = await getPresentation(this.docId);
      if (doc.id !== this.docId || doc.version <= this.version || this.saving || this.pending || this.editing || this.dragging) return;
      if (!this.dirty) this.open(doc, true);
      else await this.mergeRemote(doc);
    } catch { /* offline */ }
  }

  // ---------------------------------------------------------------- undo

  checkpoint() {
    this.commitText(false);
    const state = JSON.stringify({ deck: this.deck, current: this.current });
    if (this.undoStack[this.undoStack.length - 1] === state) return;
    this.undoStack.push(state);
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
  }

  restore(state) {
    const { deck, current } = JSON.parse(state);
    this.deck = deck;
    this.current = Math.min(current, deck.slides.length - 1);
    this.editing = null;
    this.editingCell = null;
    if (!this.el()) this.selected = null;
    this.multi = new Set([...this.multi].filter((id) => this.el(id)));
    this.renderAll();
    this.changed(false);
  }

  undo() {
    this.commitText();
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(JSON.stringify({ deck: this.deck, current: this.current }));
    this.restore(prev);
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify({ deck: this.deck, current: this.current }));
    this.restore(next);
  }

  /** A change of the current slide as one undo step. */
  mutate(fn, { thumbs = true } = {}) {
    this.checkpoint();
    fn();
    this.renderStage();
    if (thumbs) this.renderThumb(this.current);
    this.changed(false);
    this.onState();
  }

  /** A change of the whole deck (all slides) as one undo step. */
  mutateDeck(fn) {
    this.checkpoint();
    fn();
    this.renderAll();
    this.changed(false);
  }

  // ---------------------------------------------------------------- drawing

  renderAll() {
    this.renderThumbs();
    this.renderStage();
    this.notes.value = this.slide.notes ?? '';
    this.onState();
    this.onRenderAll?.();
  }

  layout() {
    if (!this.deck) return;
    const pad = 24;
    const r = this.stage.getBoundingClientRect();
    this.scale = Math.max(0.05, Math.min((r.width - pad * 2) / this.W, (r.height - pad * 2) / H));
    this.host.style.width = `${this.W * this.scale}px`;
    this.host.style.height = `${H * this.scale}px`;
    const slide = this.host.firstChild;
    if (slide) slide.style.transform = `scale(${this.scale})`;
    this.drawSelection();
  }

  renderStage() {
    if (!this.deck) return;
    const editingHtml = this.editing ? this.editingNode()?.innerHTML : null;
    const slide = renderSlide(this.deck, this.slide);
    slide.classList.add('editable');
    this.host.replaceChildren(slide);
    this.overlay = document.createElement('div');
    this.overlay.className = 'overlay';
    slide.append(this.overlay);
    this.layout();
    if (this.editing) {
      const node = this.editingNode();
      if (node && editingHtml !== null) {
        node.innerHTML = editingHtml;
        this.startEditing(this.editing, null, true, this.editingCell);
      } else {
        this.editing = null;
        this.editingCell = null;
      }
    }
  }

  renderThumbs() {
    const items = this.deck.slides.map((s, i) => this.thumb(s, i));
    this.thumbs.replaceChildren(...items);
    this.thumbs.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }

  thumb(s, i) {
    const item = document.createElement('div');
    item.className = `thumb${i === this.current ? ' on' : ''}${s.hidden ? ' hidden-slide' : ''}`;
    item.dataset.index = i;
    item.draggable = true;
    item.tabIndex = i === this.current ? 0 : -1;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(i === this.current));
    item.setAttribute('aria-label', txt`Folie ${i + 1}${s.hidden ? txt(' (ausgeblendet)') : ''}`);
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = i + 1;
    item.append(num, scaledSlide(this.deck, s, 152));
    const marks = document.createElement('span');
    marks.className = 'thumb-marks';
    if (s.trans) marks.append(Object.assign(document.createElement('span'), { className: 'mk mk-trans', title: txt('Übergang') }));
    if (s.els.some((e) => e.anim)) marks.append(Object.assign(document.createElement('span'), { className: 'mk mk-anim', title: txt('Animationen') }));
    const open = (s.comments ?? []).filter((c) => !c.done).length;
    if (open) marks.append(Object.assign(document.createElement('span'), { className: 'mk mk-cmt', title: txt`${open} Kommentar${open > 1 ? 'e' : ''}`, textContent: String(open) }));
    if (s.notes?.trim()) marks.append(Object.assign(document.createElement('span'), { className: 'has-notes', title: txt('Hat Notizen') }));
    if (marks.childNodes.length) item.append(marks);
    return item;
  }

  renderThumb(i) {
    const old = this.thumbs.children[i];
    if (!old) return this.renderThumbs();
    old.replaceWith(this.thumb(this.deck.slides[i], i));
  }

  editingNode() {
    if (!this.editing) return null;
    const base = `.el[data-id="${this.editing}"]`;
    if (this.editingCell) return this.host.querySelector(`${base} [data-r="${this.editingCell.r}"][data-c="${this.editingCell.c}"] .inner`);
    return this.host.querySelector(`${base} .inner`);
  }

  /** Selection boxes and handles, drawn in slide units over the slide. */
  drawSelection() {
    if (!this.overlay) return;
    this.overlay.replaceChildren();
    for (const node of this.host.querySelectorAll('.el.sel')) node.classList.remove('sel');
    const k = 1 / this.scale;
    if (this.showAnimBadges) {
      for (const e of this.slide.els) {
        if (!e.anim) continue;
        const b = document.createElement('div');
        b.className = 'anim-badge';
        b.textContent = e.anim.step;
        b.style.cssText = `left:${e.x}px;top:${e.y}px;--k:${k}`;
        this.overlay.append(b);
      }
    }
    const sel = this.selection();
    if (!sel.length) return;
    for (const e of sel) this.host.querySelector(`.el[data-id="${e.id}"]`)?.classList.add('sel');
    if (sel.length > 1) {
      // Several: a thin box around each and a dashed one around all; they move together.
      for (const e of sel) {
        const b = document.createElement('div');
        b.className = 'selbox multi';
        b.style.cssText = `left:${e.x}px;top:${e.y}px;width:${e.w}px;height:${e.h}px;--k:${k};${e.rot ? `transform:rotate(${e.rot}deg);` : ''}`;
        this.overlay.append(b);
      }
      const bb = bounds(sel);
      const all = document.createElement('div');
      all.className = 'selbox group';
      all.style.cssText = `left:${bb.x}px;top:${bb.y}px;width:${bb.w}px;height:${bb.h}px;--k:${k}`;
      this.overlay.append(all);
      return;
    }
    const el = sel[0];
    const box = document.createElement('div');
    box.className = `selbox${this.editing ? ' editing' : ''}`;
    box.style.cssText = `left:${el.x}px;top:${el.y}px;width:${el.w}px;height:${el.h}px;--k:${k};${el.rot ? `transform:rotate(${el.rot}deg);` : ''}`;
    if (!this.editing) {
      const line = isLine(el);
      for (const h of line ? ['nw', 'se'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        const d = document.createElement('div');
        d.className = `handle h-${h}`;
        d.dataset.handle = h;
        if (line) {
          // A line's ends are its box's corners, swapped when it is flipped.
          const fx = el.flipH ? (h === 'nw' ? 1 : 0) : h === 'nw' ? 0 : 1;
          const fy = el.flipV ? (h === 'nw' ? 1 : 0) : h === 'nw' ? 0 : 1;
          d.style.left = `${fx * 100}%`;
          d.style.top = `${fy * 100}%`;
          d.classList.add('h-end');
        }
        box.append(d);
      }
      if (!line) {
        const r = document.createElement('div');
        r.className = 'handle h-rot';
        r.dataset.handle = 'rot';
        r.title = txt('Drehen');
        box.append(r);
      }
    }
    this.overlay.append(box);
  }

  // ---------------------------------------------------------------- slides

  go(i, focusThumbs = false) {
    this.commitText();
    if (i < 0 || i >= this.deck.slides.length || i === this.current) return;
    this.current = i;
    this.selected = null;
    this.multi.clear();
    this.renderThumbs();
    this.renderStage();
    this.notes.value = this.slide.notes ?? '';
    if (focusThumbs) this.thumbs.querySelector('.on')?.focus();
    this.onState();
    this.onSlide?.();
  }

  addSlide(layout) {
    this.checkpoint();
    const s = newSlide(this.deck, layout);
    this.deck.slides.splice(this.current + 1, 0, s);
    this.current++;
    this.selected = null;
    this.multi.clear();
    this.renderAll();
    this.changed(false);
  }

  duplicateSlide() {
    this.checkpoint();
    const s = clone(this.slide);
    s.id = uid();
    delete s.comments;
    const groups = new Map();
    for (const e of s.els) {
      e.id = uid();
      if (e.group) e.group = groups.get(e.group) ?? groups.set(e.group, uid()).get(e.group);
    }
    this.deck.slides.splice(this.current + 1, 0, s);
    this.current++;
    this.renderAll();
    this.changed(false);
  }

  deleteSlide() {
    if (this.deck.slides.length < 2) return;
    this.checkpoint();
    this.deck.slides.splice(this.current, 1);
    this.current = Math.min(this.current, this.deck.slides.length - 1);
    this.selected = null;
    this.multi.clear();
    this.renderAll();
    this.changed(false);
  }

  /** Hide the slide in the show (it stays in the deck) – or show it again. */
  toggleHidden() {
    this.mutate(() => {
      if (this.slide.hidden) delete this.slide.hidden;
      else this.slide.hidden = true;
    });
  }

  moveSlide(dir, to = null) {
    const from = this.current;
    const target = to ?? from + dir;
    if (target < 0 || target >= this.deck.slides.length || target === from) return;
    this.checkpoint();
    const [s] = this.deck.slides.splice(from, 1);
    this.deck.slides.splice(target, 0, s);
    this.current = target;
    this.renderThumbs();
    this.thumbs.querySelector('.on')?.focus();
    this.changed(false);
    this.onState();
  }

  bindThumbDrag() {
    let from = null;
    this.thumbs.addEventListener('dragstart', (e) => {
      const t = e.target.closest('[data-index]');
      if (!t) return;
      from = Number(t.dataset.index);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/x-slide', String(from));
    });
    this.thumbs.addEventListener('dragover', (e) => {
      if (from === null) return;
      e.preventDefault();
      for (const t of this.thumbs.children) t.classList.remove('drop-before', 'drop-after');
      const t = e.target.closest('[data-index]');
      if (!t) return;
      const r = t.getBoundingClientRect();
      t.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    });
    this.thumbs.addEventListener('drop', (e) => {
      if (from === null) return;
      e.preventDefault();
      e.stopPropagation();
      const t = e.target.closest('[data-index]');
      let to = t ? Number(t.dataset.index) : this.deck.slides.length - 1;
      if (t) {
        const r = t.getBoundingClientRect();
        if (e.clientY >= r.top + r.height / 2) to++;
        if (to > from) to--;
      }
      this.current = from;
      this.moveSlide(0, Math.max(0, Math.min(to, this.deck.slides.length - 1)));
      from = null;
    });
    this.thumbs.addEventListener('dragend', () => {
      from = null;
      for (const t of this.thumbs.children) t.classList.remove('drop-before', 'drop-after');
    });
  }

  setTheme(name) {
    if (!THEMES[name]) return;
    this.mutateDeck(() => (this.deck.theme = name));
  }

  setRatio(ratio) {
    if (ratio === this.deck.ratio) return;
    this.checkpoint();
    const f = (ratio === '4:3' ? 1200 : 1600) / this.W;
    for (const s of this.deck.slides) for (const e of s.els) {
      e.x = Math.round(e.x * f);
      e.w = Math.round(e.w * f);
    }
    this.deck.ratio = ratio;
    this.renderAll();
    this.changed(false);
  }

  setBackground(color) {
    this.mutate(() => (this.slide.bg = color ?? undefined));
  }

  // ---------------------------------------------------------------- elements

  /** Select one element (and the rest of its group). add: Shift – add to or take out of the selection. */
  select(id, add = false) {
    if (this.editing && this.editing !== id) this.commitText();
    if (add && id) {
      const members = this.groupOf(id);
      const ids = new Set([this.selected, ...this.multi].filter(Boolean));
      const has = ids.has(id);
      for (const m of members) has ? ids.delete(m) : ids.add(m);
      const list = [...ids];
      this.selected = has ? list[0] ?? null : id;
      this.multi = new Set(list.filter((x) => x !== this.selected));
    } else {
      this.selected = id;
      this.multi = new Set(id ? this.groupOf(id).filter((x) => x !== id) : []);
    }
    this.drawSelection();
    this.onState();
    if (!this.editing) this.stage.focus({ preventScroll: true });
  }

  /** The ids of an element's group (or just its own). */
  groupOf(id) {
    const el = this.el(id);
    if (!el?.group) return [id];
    return this.slide.els.filter((e) => e.group === el.group).map((e) => e.id);
  }

  add(el, edit = false) {
    this.mutate(() => {
      this.slide.els.push(el);
      this.selected = el.id;
      this.multi.clear();
    });
    this.drawSelection();
    if (edit) this.startEditing(el.id, null);
  }

  addText() {
    const W = this.W;
    const el = { id: uid(), type: 'text', role: 'body', x: Math.round(W / 2 - 400), y: 380, w: 800, h: 140, html: '<p><br></p>' };
    this.add(el, true);
  }

  addShape(geom) {
    const W = this.W;
    const line = geom === 'line' || geom === 'arrow';
    const square = ['ellipse', 'star5', 'heart', 'plus', 'check', 'hexagon', 'pentagon', 'diamond'].includes(geom);
    const el = line
      ? { id: uid(), type: 'shape', geom, x: Math.round(W / 2 - 250), y: 450, w: 500, h: 0, stroke: 'accent', strokeW: 6 }
      : { id: uid(), type: 'shape', geom, x: Math.round(W / 2 - 200), y: 300, w: square ? 320 : 400, h: square ? 320 : 260, fill: 'accent', stroke: 'none', html: '', color: '#ffffff', align: 'center' };
    this.add(el);
  }

  async addImages(files) {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const bmp = await createImageBitmap(file).catch(() => null);
      if (!bmp) continue;
      // Fit into 70 % of the slide, centred.
      const W = this.W;
      const k = Math.min(1, (W * 0.7) / bmp.width, (H * 0.7) / bmp.height);
      const w = Math.round(bmp.width * k);
      const h = Math.round(bmp.height * k);
      const preview = URL.createObjectURL(file);
      const el = { id: uid(), type: 'image', x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w, h, src: preview };
      this.add(el);
      this.pending++;
      try {
        el.src = await uploadImage(await prepareImage(file, bmp));
      } catch (err) {
        this.slide.els = this.slide.els.filter((e) => e !== el);
        alert(txt`Das Bild konnte nicht gespeichert werden: ${err.message}`);
      } finally {
        this.pending--;
        URL.revokeObjectURL(preview);
        this.renderStage();
        this.renderThumb(this.current);
        this.changed(false);
      }
    }
  }

  /** Change the selected element (one undo step). With several selected: all of them. */
  update(props) {
    const sel = this.selection();
    if (!sel.length) return;
    this.mutate(() => {
      for (const el of sel) {
        Object.assign(el, props);
        for (const [k, v] of Object.entries(props)) if (v === undefined) delete el[k];
      }
    });
    this.drawSelection();
  }

  removeSelected() {
    const sel = new Set(this.selection());
    if (!sel.size) return;
    this.editing = null;
    this.editingCell = null;
    this.mutate(() => {
      this.slide.els = this.slide.els.filter((e) => !sel.has(e));
      this.selected = null;
      this.multi.clear();
    });
  }

  duplicateSelected() {
    const sel = this.selection();
    if (!sel.length) return;
    const groups = new Map();
    const copies = sel.map((el) => {
      const c = { ...clone(el), id: uid(), x: el.x + 30, y: el.y + 30 };
      if (c.group) c.group = groups.get(c.group) ?? groups.set(c.group, uid()).get(c.group);
      delete c.anim;
      return c;
    });
    this.mutate(() => {
      this.slide.els.push(...copies);
      this.selected = copies[0].id;
      this.multi = new Set(copies.slice(1).map((c) => c.id));
    });
    this.drawSelection();
  }

  arrange(dir) {
    const sel = this.selection();
    if (!sel.length) return;
    this.mutate(() => {
      let els = this.slide.els;
      if (dir === 'front') els = [...els.filter((e) => !sel.includes(e)), ...sel];
      else if (dir === 'back') els = [...sel, ...els.filter((e) => !sel.includes(e))];
      else {
        for (const el of dir === 'forward' ? [...sel].reverse() : sel) {
          const i = els.indexOf(el);
          els.splice(i, 1);
          els.splice(dir === 'forward' ? Math.min(els.length, i + 1) : Math.max(0, i - 1), 0, el);
        }
      }
      this.slide.els = els;
    });
    this.drawSelection();
  }

  /** Centre the selected elements on the slide (together, as one block). */
  centre(axis) {
    const sel = this.selection();
    if (!sel.length) return;
    const bb = bounds(sel);
    const d = axis === 'x' ? Math.round((this.W - bb.w) / 2 - bb.x) : Math.round((H - bb.h) / 2 - bb.y);
    this.mutate(() => {
      for (const el of sel) el[axis] += d;
    });
    this.drawSelection();
  }

  // ---------------------------------------------------------------- text

  hasText(el) {
    return el && (el.type === 'text' || el.type === 'table' || (el.type === 'shape' && !isLine(el)));
  }

  startEditing(id, point, keep = false, cell = null) {
    const el = this.el(id);
    if (!this.hasText(el)) return;
    if (el.type === 'table' && !cell) {
      // The cell under the click, or the first one.
      const td = point && document.elementFromPoint(point.x, point.y)?.closest('td, th');
      cell = td && this.host.contains(td) ? { r: Number(td.dataset.r), c: Number(td.dataset.c) } : { r: 0, c: 0 };
    }
    if (!keep) this.checkpoint();
    this.editing = id;
    this.editingCell = el.type === 'table' ? cell : null;
    this.selected = id;
    this.multi.clear();
    const node = this.editingNode();
    if (!node) return;
    node.contentEditable = 'true';
    node.spellcheck = true;
    node.lang = LANG;
    if (!keep && !node.textContent.trim() && !node.querySelector('br')) node.innerHTML = el.type === 'table' ? '<br>' : '<p><br></p>';
    node.focus({ preventScroll: true });
    node.oninput = () => {
      this.writeEditing(node.innerHTML);
      this.changed(false);
    };
    node.onkeydown = (e) => this.onTextKey(e, node);
    node.onpaste = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const html = e.clipboardData.getData('text/html');
      const text = e.clipboardData.getData('text/plain');
      if (html) document.execCommand('insertHTML', false, sanitize(html).replace(/<img[^>]*>/g, ''));
      else document.execCommand('insertText', false, text);
    };
    if (!keep) {
      const sel = document.getSelection();
      const r = point && document.caretRangeFromPoint?.(point.x, point.y);
      if (r && node.contains(r.startContainer)) {
        sel.removeAllRanges();
        sel.addRange(r);
      } else {
        const all = document.createRange();
        all.selectNodeContents(node);
        if (!point) all.collapse(false);
        sel.removeAllRanges();
        sel.addRange(all);
      }
    }
    this.drawSelection();
    this.onState();
  }

  /** The text being edited goes into the element (or its table cell). */
  writeEditing(html) {
    const el = this.el(this.editing);
    if (!el) return;
    if (this.editingCell) {
      const cell = el.rows?.[this.editingCell.r]?.[this.editingCell.c];
      if (cell) cell.html = html;
    } else el.html = html;
  }

  /** Finish editing text: keep the cleaned HTML. */
  commitText(redraw = true) {
    if (!this.editing) return;
    const node = this.editingNode();
    const el = this.el(this.editing);
    if (node && el) {
      this.writeEditing(clean(node.innerHTML));
      node.contentEditable = 'false';
    }
    this.editing = null;
    this.editingCell = null;
    if (redraw) {
      this.renderStage();
      this.renderThumb(this.current);
      this.onState();
    }
  }

  onTextKey(e, node) {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (e.key === 'Escape') {
      // Leave the text but keep the box selected, like Keynote.
      e.preventDefault();
      e.stopPropagation();
      this.commitText();
      this.drawSelection();
      this.stage.focus({ preventScroll: true });
      return;
    }
    if (mod && ['b', 'i', 'u'].includes(e.key.toLowerCase()) && !e.shiftKey) {
      e.preventDefault();
      this.textCommand({ b: 'bold', i: 'italic', u: 'underline' }[e.key.toLowerCase()]);
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      if (this.editingCell) this.tabCell?.(e.shiftKey ? -1 : 1);
      else this.listIndent(node, e.shiftKey ? -1 : 1);
    }
    e.stopPropagation();
  }

  /**
   * Character formatting: while editing on the selected text, otherwise on all of the
   * element's text (for tables: every cell).
   */
  textCommand(cmd, value = null) {
    const el = this.el();
    if (!this.hasText(el)) return;
    const wasEditing = this.editing === el.id;
    const cells = el.type === 'table' && !wasEditing ? el.rows.flatMap((row, r) => row.map((_, c) => ({ r, c }))) : [this.editingCell];
    if (!wasEditing) this.checkpoint();
    for (const cell of cells) {
      if (!wasEditing) this.startEditing(el.id, null, true, cell);
      const node = this.editingNode();
      if (!node) continue;
      if (!wasEditing) {
        const all = document.createRange();
        all.selectNodeContents(node);
        document.getSelection().removeAllRanges();
        document.getSelection().addRange(all);
      }
      document.execCommand('styleWithCSS', false, true);
      document.execCommand(cmd, false, value);
      this.writeEditing(node.innerHTML);
      if (!wasEditing) this.commitText(false);
    }
    this.changed(false);
    if (!wasEditing) {
      this.renderStage();
      this.renderThumb(this.current);
      this.drawSelection();
    }
    this.onState();
  }

  /** Bullets on or off for the whole element (lists are per text box, like most slides). */
  toggleList(tag) {
    const el = this.el();
    if (!this.hasText(el) || el.type === 'table') return;
    this.commitText();
    const box = document.createElement('div');
    box.innerHTML = clean(el.html || '');
    const list = box.querySelector('ul, ol');
    if (list && list.tagName.toLowerCase() === tag) {
      // Off: every item becomes a paragraph.
      for (const l of [...box.querySelectorAll('ul, ol')]) {
        const ps = [...l.querySelectorAll('li')].map((li) => {
          const p = document.createElement('p');
          for (const c of [...li.childNodes]) if (!/^(UL|OL)$/.test(c.nodeName)) p.append(c);
          return p;
        });
        l.replaceWith(...ps);
      }
    } else if (list) {
      for (const l of [...box.querySelectorAll('ul, ol')]) {
        const n = document.createElement(tag);
        n.append(...l.childNodes);
        l.replaceWith(n);
      }
    } else {
      const n = document.createElement(tag);
      const blocks = [...box.children].filter((c) => /^(P|H1|H2|H3|BLOCKQUOTE)$/.test(c.tagName));
      for (const b of blocks) {
        const li = document.createElement('li');
        li.append(...b.childNodes);
        n.append(li);
        b.remove();
      }
      if (!n.children.length) n.append(Object.assign(document.createElement('li'), { innerHTML: box.innerHTML || '<br>' }));
      box.replaceChildren(n);
    }
    this.update({ html: box.innerHTML });
  }

  /** Tab in a list item while editing: one level deeper (or back). */
  listIndent(node, dir) {
    const sel = document.getSelection();
    const li = (sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement)?.closest('li');
    if (!li || !node.contains(li)) return;
    const pos = [sel.anchorNode, sel.anchorOffset];
    const list = li.parentElement;
    if (dir > 0) {
      const prev = li.previousElementSibling;
      if (!prev) return;
      let sub = [...prev.children].find((c) => /^(UL|OL)$/.test(c.tagName));
      if (!sub) {
        sub = document.createElement(list.tagName.toLowerCase());
        prev.append(sub);
      }
      sub.append(li);
    } else {
      const parentLi = list.parentElement?.closest('li');
      if (!parentLi || !node.contains(parentLi)) return;
      parentLi.after(li);
      if (!list.children.length) list.remove();
    }
    try {
      sel.setBaseAndExtent(pos[0], pos[1], pos[0], pos[1]);
    } catch {}
    this.writeEditing(node.innerHTML);
    this.changed(false);
  }

  // ---------------------------------------------------------------- pointer: select, move, resize, rotate

  toSlide(e) {
    const r = this.host.getBoundingClientRect();
    return { x: (e.clientX - r.left) / this.scale, y: (e.clientY - r.top) / this.scale };
  }

  onDblClick(e) {
    const node = e.target.closest('.el');
    if (!node) return;
    const el = this.el(node.dataset.id);
    if (el?.type === 'chart') return this.editChart?.();
    if (el?.type === 'image' && e.altKey) return this.openPictureDialog?.();
    if (this.editing === node.dataset.id && el?.type !== 'table') return;
    if (this.hasText(el)) {
      if (this.editing) this.commitText();
      this.startEditing(el.id, { x: e.clientX, y: e.clientY });
    }
  }

  onPointerDown(e) {
    if (e.button !== 0) return;
    const handle = e.target.closest('.handle');
    const node = e.target.closest('.el');
    if (this.editing && node?.dataset.id === this.editing) {
      // Inside the text being edited – but another table cell starts editing that one.
      const td = e.target.closest('td, th');
      if (this.editingCell && td && (Number(td.dataset.r) !== this.editingCell.r || Number(td.dataset.c) !== this.editingCell.c)) {
        const id = this.editing;
        this.commitText();
        this.startEditing(id, { x: e.clientX, y: e.clientY });
        e.preventDefault();
      }
      return;
    }
    if (handle) {
      e.preventDefault();
      return this.dragHandle(e, handle.dataset.handle);
    }
    if (!node || !this.el(node.dataset.id)) {
      this.commitText();
      if (!e.shiftKey) this.select(null);
      return this.dragFrame?.(e);
    }
    e.preventDefault();
    const id = node.dataset.id;
    const ids = new Set([this.selected, ...this.multi]);
    const already = ids.has(id);
    if (this.editing) this.commitText();
    if (e.shiftKey) return this.select(id, true);
    if (!already) this.select(id);
    this.dragMove(e, already && this.selection().length === 1);
  }

  /** Snap a box to the slide's centre and edges and to other elements; draws guides. */
  snap(box, x, y, skip) {
    const W = this.W;
    const xs = [0, W / 2, W];
    const ys = [0, H / 2, H];
    for (const o of this.slide.els) {
      if (skip.has(o)) continue;
      xs.push(o.x, o.x + o.w / 2, o.x + o.w);
      ys.push(o.y, o.y + o.h / 2, o.y + o.h);
    }
    const guides = [];
    const best = (pos, size, lines) => {
      let out = pos;
      let found = null;
      let dist = SNAP;
      for (const edge of [0, size / 2, size]) for (const l of lines) {
        const d = Math.abs(pos + edge - l);
        if (d < dist) {
          dist = d;
          out = l - edge;
          found = l;
        }
      }
      return [out, found];
    };
    const [sx, gx] = best(x, box.w, xs);
    const [sy, gy] = best(y, box.h, ys);
    if (gx !== null) guides.push(['v', gx]);
    if (gy !== null) guides.push(['h', gy]);
    this.drawGuides(guides);
    return [Math.round(sx), Math.round(sy)];
  }

  drawGuides(guides) {
    for (const g of this.overlay.querySelectorAll('.guide')) g.remove();
    for (const [dir, at] of guides) {
      const g = document.createElement('div');
      g.className = `guide guide-${dir}`;
      g.style.setProperty('--k', 1 / this.scale);
      if (dir === 'v') g.style.left = `${at}px`;
      else g.style.top = `${at}px`;
      this.overlay.append(g);
    }
  }

  /** Drag the selection (one element or several together). */
  dragMove(e, wasSelected) {
    const sel = this.selection();
    if (!sel.length) return;
    const start = this.toSlide(e);
    const bb = bounds(sel);
    const orig = sel.map((el) => ({ el, x: el.x, y: el.y, node: this.host.querySelector(`.el[data-id="${el.id}"]`) }));
    const skip = new Set(sel);
    let moved = false;
    const move = (ev) => {
      const p = this.toSlide(ev);
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      if (!moved && Math.hypot(dx, dy) * this.scale < 3) return;
      if (!moved) {
        this.checkpoint();
        moved = true;
        this.dragging = true;
      }
      let x = bb.x + dx;
      let y = bb.y + dy;
      if (!ev.altKey) [x, y] = this.snap(bb, x, y, skip);
      const ox = Math.round(x - bb.x);
      const oy = Math.round(y - bb.y);
      for (const o of orig) {
        o.el.x = o.x + ox;
        o.el.y = o.y + oy;
        if (o.node) {
          o.node.style.left = `${o.el.x}px`;
          o.node.style.top = `${o.el.y}px`;
        }
      }
      this.drawSelectionKeepGuides();
    };
    const up = (ev) => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      this.dragging = false;
      this.drawGuides([]);
      if (moved) {
        this.renderThumb(this.current);
        this.changed(false);
      } else if (wasSelected && this.hasText(sel[0]) && sel[0].type !== 'table') {
        // A second click on a selected text box starts writing, like in Keynote.
        this.startEditing(sel[0].id, { x: ev.clientX, y: ev.clientY });
      }
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  }

  drawSelectionKeepGuides() {
    const guides = [...this.overlay.querySelectorAll('.guide')];
    this.drawSelection();
    this.overlay.append(...guides);
  }

  dragHandle(e, handle) {
    const el = this.el();
    if (!el) return;
    this.checkpoint();
    this.dragging = true;
    const start = this.toSlide(e);
    const o = { ...el };
    let nodeRef = this.host.querySelector(`.el[data-id="${el.id}"]`);
    const line = isLine(el);
    const keepAspect = (ev) => (el.type === 'image' || el.type === 'media') !== ev.shiftKey;
    const move = (ev) => {
      const p = this.toSlide(ev);
      if (handle === 'rot') {
        const cx = o.x + o.w / 2;
        const cy = o.y + o.h / 2;
        let a = (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 90;
        a = ((a % 360) + 360) % 360;
        if (ev.shiftKey) a = Math.round(a / 15) * 15;
        else for (const s of [0, 90, 180, 270, 360]) if (Math.abs(a - s) < 4) a = s % 360;
        el.rot = Math.round(a) % 360 || undefined;
        if (!el.rot) delete el.rot;
      } else if (line) {
        // Move one end; the other stays put.
        const ends = [
          [o.flipH ? o.x + o.w : o.x, o.flipV ? o.y + o.h : o.y],
          [o.flipH ? o.x : o.x + o.w, o.flipV ? o.y : o.y + o.h],
        ];
        const moving = handle === 'nw' ? 0 : 1;
        let [mx, my] = [p.x, p.y];
        const [fx, fy] = ends[1 - moving];
        if (ev.shiftKey) {
          // Horizontal, vertical or 45°.
          const ang = Math.round(Math.atan2(my - fy, mx - fx) / (Math.PI / 4)) * (Math.PI / 4);
          const len = Math.hypot(mx - fx, my - fy);
          mx = fx + Math.cos(ang) * len;
          my = fy + Math.sin(ang) * len;
        }
        const [ax, ay] = moving === 0 ? [mx, my] : [fx, fy];
        const [bx, by] = moving === 0 ? [fx, fy] : [mx, my];
        el.x = Math.round(Math.min(ax, bx));
        el.y = Math.round(Math.min(ay, by));
        el.w = Math.round(Math.abs(bx - ax));
        el.h = Math.round(Math.abs(by - ay));
        if (ax > bx) el.flipH = true;
        else delete el.flipH;
        if (ay > by) el.flipV = true;
        else delete el.flipV;
      } else {
        let { x, y, w, h } = o;
        const dx = p.x - start.x;
        const dy = p.y - start.y;
        if (handle.includes('e')) w = o.w + dx;
        if (handle.includes('s')) h = o.h + dy;
        if (handle.includes('w')) {
          w = o.w - dx;
          x = o.x + dx;
        }
        if (handle.includes('n')) {
          h = o.h - dy;
          y = o.y + dy;
        }
        if (keepAspect(ev) && handle.length === 2 && o.w && o.h) {
          const ratio = o.w / o.h;
          if (w / h > ratio) w = h * ratio;
          else h = w / ratio;
          if (handle.includes('w')) x = o.x + o.w - w;
          if (handle.includes('n')) y = o.y + o.h - h;
        }
        const min = 20;
        if (w < min) {
          if (handle.includes('w')) x -= min - w;
          w = min;
        }
        if (h < min && !(el.type === 'text')) {
          if (handle.includes('n')) y -= min - h;
          h = min;
        }
        Object.assign(el, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(Math.max(h, 10)) });
      }
      const fresh = renderElement(el, this.theme);
      fresh.classList.add('sel');
      nodeRef.replaceWith(fresh);
      nodeRef = fresh;
      this.drawSelection();
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      this.dragging = false;
      this.renderStage();
      this.renderThumb(this.current);
      this.changed(false);
      this.onState();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  }

  // ---------------------------------------------------------------- keyboard and clipboard

  onKey(e) {
    if (this.editing) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const k = e.key;
    if (mod && k.toLowerCase() === 'z') {
      e.preventDefault();
      return e.shiftKey ? this.redo() : this.undo();
    }
    if (mod && k.toLowerCase() === 'y') {
      e.preventDefault();
      return this.redo();
    }
    if (mod && k.toLowerCase() === 'a') {
      e.preventDefault();
      this.selected = this.slide.els[0]?.id ?? null;
      this.multi = new Set(this.slide.els.slice(1).map((x) => x.id));
      this.drawSelection();
      return this.onState();
    }
    if (mod && k.toLowerCase() === 'g') {
      e.preventDefault();
      return e.shiftKey ? this.ungroup?.() : this.group?.();
    }
    const sel = this.selection();
    const el = sel.length === 1 ? sel[0] : null;
    if (mod && k.toLowerCase() === 'd' && sel.length) {
      e.preventDefault();
      return this.duplicateSelected();
    }
    if ((k === 'Delete' || k === 'Backspace') && sel.length) {
      e.preventDefault();
      return this.removeSelected();
    }
    if (k === 'Escape') return this.select(null);
    if (k === 'Enter' && this.hasText(el)) {
      e.preventDefault();
      return this.startEditing(el.id, null);
    }
    if (k.startsWith('Arrow') && sel.length) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[k];
      this.mutate(() => {
        for (const x of sel) {
          x.x += d[0];
          x.y += d[1];
        }
      });
      this.drawSelection();
      return;
    }
    if (!sel.length && (k === 'PageDown' || k === 'ArrowDown' || k === 'PageUp' || k === 'ArrowUp')) {
      e.preventDefault();
      this.go(this.current + (k === 'PageDown' || k === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (k === 'Tab' && this.slide.els.length) {
      // Tab walks through the elements.
      e.preventDefault();
      const els = this.slide.els;
      const i = els.indexOf(el ?? sel[0]);
      this.select(els[(i + (e.shiftKey ? -1 : 1) + els.length + (i < 0 && e.shiftKey ? 1 : 0)) % els.length].id);
    }
  }

  onCopy(e, cut) {
    if (this.editing) return;
    const sel = this.selection();
    if (!sel.length) return;
    e.preventDefault();
    const text = sel.map((el) => (el.html ? new DOMParser().parseFromString(clean(el.html), 'text/html').body.innerText : '')).filter(Boolean).join('\n');
    this.clip = { els: clone(sel), text: text || `[${sel.map((x) => x.type).join(', ')}]` };
    e.clipboardData.setData('text/plain', this.clip.text);
    if (cut) this.removeSelected();
  }

  onPaste(e) {
    if (this.editing) return;
    const dt = e.clipboardData;
    const files = [...dt.files].filter((f) => f.type.startsWith('image/'));
    const text = dt.getData('text/plain');
    e.preventDefault();
    if (files.length) return this.addImages(files);
    if (this.clip && text === this.clip.text) {
      const groups = new Map();
      const copies = this.clip.els.map((x) => {
        const c = { ...clone(x), id: uid() };
        if (c.group) c.group = groups.get(c.group) ?? groups.set(c.group, uid()).get(c.group);
        return c;
      });
      if (copies.some((c) => this.slide.els.some((o) => o.x === c.x && o.y === c.y))) for (const c of copies) {
        c.x += 30;
        c.y += 30;
      }
      this.clip.els = clone(copies);
      this.mutate(() => {
        this.slide.els.push(...copies);
        this.selected = copies[0].id;
        this.multi = new Set(copies.slice(1).map((c) => c.id));
      });
      return this.drawSelection();
    }
    if (text.trim()) {
      const html = text.trim().split(/\n{2,}|\n/).map((l) => `<p>${l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])}</p>`).join('');
      this.add({ id: uid(), type: 'text', role: 'body', x: Math.round(this.W / 2 - 500), y: 300, w: 1000, h: 300, html });
    }
  }

  onDrop(e) {
    const all = [...(e.dataTransfer?.files ?? [])];
    const files = all.filter((f) => f.type.startsWith('image/'));
    const media = all.filter((f) => /^(video|audio)\//.test(f.type));
    if (!files.length && !media.length) return;
    e.preventDefault();
    e.stopPropagation();
    // Onto a picture or a picture placeholder: into that box.
    const target = this.el(e.target.closest?.('.el')?.dataset.id);
    if (files.length === 1 && target && (target.type === 'image' || this.isPicturePlaceholder?.(target))) return this.placeImageInto(files[0], target);
    if (files.length) this.addImages(files);
    if (media.length) this.addMedia?.(media);
  }

  // ---------------------------------------------------------------- state for the toolbar

  state() {
    const sel = this.selection();
    const el = sel.length === 1 ? sel[0] : null;
    const theme = this.theme;
    const out = { el, sel, multi: sel.length > 1, editing: !!this.editing, slides: this.deck?.slides.length ?? 0, current: this.current, slide: this.slide };
    if (el && this.hasText(el)) {
      const st = textStyle(el, theme);
      out.text = { font: el.font ?? '', size: Math.round((el.type === 'table' ? el.size ?? 30 : st.size) * PX_PT), align: st.align, valign: st.valign };
      const q = (c) => {
        try {
          return document.queryCommandState(c);
        } catch {
          return false;
        }
      };
      if (this.editing) Object.assign(out.text, { b: q('bold'), i: q('italic'), u: q('underline') });
      const html = el.html || '';
      out.text.ul = /<ul/i.test(html);
      out.text.ol = /<ol/i.test(html);
    }
    return out;
  }
}

/** The box around several elements. */
export function bounds(els) {
  const x = Math.min(...els.map((e) => e.x));
  const y = Math.min(...els.map((e) => e.y));
  return { x, y, w: Math.max(...els.map((e) => e.x + e.w)) - x, h: Math.max(...els.map((e) => e.y + e.h)) - y };
}

/** Shrink very large pictures before uploading; GIFs stay as they are. */
export async function prepareImage(file, bmp) {
  if (file.type === 'image/gif' || !/^image\/(png|jpeg|webp)$/.test(file.type)) return file;
  const scale = Math.min(1, MAX_IMAGE_PX / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.size < 2e6) return file;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return new Promise((res) => canvas.toBlob((b) => res(b ?? file), type, 0.88));
}

export { LAYOUTS, THEMES };
