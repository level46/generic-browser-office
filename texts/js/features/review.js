/**
 * Überprüfen: comments on marked text and tracked changes, and the side panel listing both.
 *
 * Comments: the marked text is wrapped in <span class="cmt" data-cid>; the comments themselves
 * (author, time, text, replies, done) are kept in editor.comments and saved with the text.
 *
 * Tracked changes: while editor.track is on, typing goes into <ins class="tc"> and deleting
 * wraps the text in <del class="tc"> instead of removing it (your own insertions are simply
 * removed again). Each change can be accepted or rejected, or all at once.
 */
import { txt, LOCALE } from '../../../shared/lang.js';
import { newCommentId } from '../model.js';
import { el } from '../../../tables/js/ui.js';

const $ = (id) => document.getElementById(id);
const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(LOCALE, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};
const short = (s, n = 60) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const TEXT_INPUTS = new Set(['insertText', 'insertReplacementText']);
const DELETES = {
  deleteContentBackward: ['backward', 'character'],
  deleteContentForward: ['forward', 'character'],
  deleteWordBackward: ['backward', 'word'],
  deleteWordForward: ['forward', 'word'],
  deleteSoftLineBackward: ['backward', 'lineboundary'],
  deleteHardLineBackward: ['backward', 'lineboundary'],
  deleteSoftLineForward: ['forward', 'lineboundary'],
  deleteHardLineForward: ['forward', 'lineboundary'],
};

/** Split the text nodes at the range's ends; returns the text nodes inside it, in order. */
function textNodesIn(range) {
  let { startContainer: sc, startOffset: so, endContainer: ec, endOffset: eo } = range;
  if (sc.nodeType === Node.TEXT_NODE && so > 0 && so < sc.length) {
    const rest = sc.splitText(so);
    if (ec === sc) {
      ec = rest;
      eo -= so;
    }
    sc = rest;
    so = 0;
    range.setStart(sc, 0);
    range.setEnd(ec, eo);
  }
  if (ec.nodeType === Node.TEXT_NODE && eo > 0 && eo < ec.length) {
    ec.splitText(eo);
    range.setEnd(ec, eo);
  }
  const root = range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer.parentNode : range.commonAncestorContainer;
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.currentNode.nodeType === Node.TEXT_NODE ? walker.currentNode : walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.length) continue;
    if (range.comparePoint(n, 0) >= 0 && range.comparePoint(n, n.length) <= 0) out.push(n);
  }
  return out;
}

export const review = {
  sideTab: 'comments',
  activeComment: null,

  // ---------------------------------------------------------------- comments

  /** Comment on the selection (or the word at the caret). */
  addComment() {
    this.focus();
    const sel = document.getSelection();
    if (!sel?.rangeCount || !this.el.contains(sel.anchorNode)) return;
    if (sel.isCollapsed) {
      sel.modify('move', 'backward', 'word');
      sel.modify('extend', 'forward', 'word');
    }
    const range = sel.getRangeAt(0);
    if (!range.toString().trim()) return alert(txt('Markiere zuerst den Text, zu dem du etwas anmerken möchtest.'));
    const id = newCommentId();
    this.mutate(() => {
      for (const t of textNodesIn(range)) {
        if (t.parentElement.closest('.toc, sup.fn')) continue;
        const span = document.createElement('span');
        span.className = 'cmt';
        span.dataset.cid = id;
        t.replaceWith(span);
        span.append(t);
      }
    });
    if (!this.el.querySelector(`span.cmt[data-cid="${id}"]`)) return;
    this.comments.push({ id, by: this.me, at: new Date().toISOString(), text: '', replies: [] });
    this.editing = id;
    this.showSide('comments');
    this.activateComment(id);
  },

  commentById(id) {
    return this.comments.find((c) => c.id === id);
  },

  /** Comments whose marked text is in the text, in its order. */
  visibleComments() {
    const order = [];
    for (const s of this.el.querySelectorAll('span.cmt[data-cid]')) if (!order.includes(s.dataset.cid)) order.push(s.dataset.cid);
    return order.map((id) => this.commentById(id)).filter(Boolean);
  },

  updateComment(id, fn) {
    const c = this.commentById(id);
    if (!c) return;
    fn(c);
    this.changed();
    this.renderSide(true);
  },

  /** Remove a comment and its mark (one undo step for the mark). */
  deleteComment(id) {
    this.mutate(() => {
      for (const s of this.el.querySelectorAll(`span.cmt[data-cid="${id}"]`)) s.replaceWith(...s.childNodes);
      this.el.normalize();
    });
    this.comments = this.comments.filter((c) => c.id !== id);
    this.renderSide(true);
  },

  activateComment(id, scroll = true) {
    this.activeComment = id;
    for (const s of this.el.querySelectorAll('span.cmt.on')) s.classList.remove('on');
    const spans = id ? this.el.querySelectorAll(`span.cmt[data-cid="${id}"]`) : [];
    for (const s of spans) s.classList.add('on');
    this.renderSide(true);
    if (scroll && spans[0]) {
      const r = spans[0].getBoundingClientRect();
      const sc = $('scroller').getBoundingClientRect();
      if (r.top < sc.top || r.bottom > sc.bottom) this.scrollToEl(spans[0], false);
      $('side').querySelector(`.cmt-card[data-cid="${id}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  },

  // ---------------------------------------------------------------- tracked changes

  setTrack(on) {
    this.track = on;
    this.changed();
    this.onTrack?.(on);
    if (on) this.showSide('changes');
  },

  stamp(node) {
    node.className = 'tc';
    node.dataset.by = this.me;
    node.dataset.at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    return node;
  },

  mine: (node, me) => node?.dataset?.by === me,

  /** beforeinput while tracking: typing and deleting are recorded. Returns true if handled. */
  trackInput(e) {
    const sel = document.getSelection();
    if (!sel?.rangeCount) return false;
    if (TEXT_INPUTS.has(e.inputType)) {
      let text = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      if (!text) return false;
      e.preventDefault();
      if (e.inputType === 'insertReplacementText' && e.getTargetRanges?.()[0]) {
        const r = e.getTargetRanges()[0];
        const range = document.createRange();
        range.setStart(r.startContainer, r.startOffset);
        range.setEnd(r.endContainer, r.endOffset);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      text = this.smartTyped?.(text) ?? text;
      this.insertTracked(text, true);
      this.changed();
      return true;
    }
    if (e.inputType === 'deleteByCut') {
      if (sel.isCollapsed) return false;
      e.preventDefault();
      this.markDeleted(sel.getRangeAt(0), 'forward');
      this.changed();
      return true;
    }
    const how = DELETES[e.inputType];
    if (!how) return false;
    if (sel.isCollapsed) sel.modify('extend', how[0], how[1]);
    const range = sel.getRangeAt(0);
    // Joining two paragraphs isn't tracked: there's no text to mark.
    if (!range.toString()) return false;
    e.preventDefault();
    this.markDeleted(range, how[0]);
    this.changed();
    return true;
  },

  /** Type `text` at the caret as an insertion (after marking a selection as deleted). */
  insertTracked(text, replaceSelection) {
    const sel = document.getSelection();
    if (!sel?.rangeCount) return;
    if (replaceSelection && !sel.isCollapsed) this.markDeleted(sel.getRangeAt(0), 'forward');
    let range = sel.getRangeAt(0);
    let node = range.startContainer;
    let off = range.startOffset;
    // Never inside deleted text.
    const del = (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).closest?.('del.tc');
    if (del && this.el.contains(del)) {
      range = document.createRange();
      range.setStartAfter(del);
      node = range.startContainer;
      off = range.startOffset;
    }
    // A space at the end of a line would vanish: a no-break space until something follows.
    const prevChar = node.nodeType === Node.TEXT_NODE ? node.data[off - 1] : '';
    if (text === ' ' && (node.nodeType !== Node.TEXT_NODE || off === node.length || prevChar === ' ')) text = ' ';
    const caret = (n, o) => {
      const r = document.createRange();
      r.setStart(n, o);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    };
    const own = (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).closest?.('ins.tc');
    if (own && this.el.contains(own) && this.mine(own, this.me) && node.nodeType === Node.TEXT_NODE) {
      if (off > 0 && node.data[off - 1] === ' ' && text !== ' ' && node.data[off - 2] !== ' ') node.replaceData(off - 1, 1, ' ');
      node.insertData(off, text);
      return caret(node, off + text.length);
    }
    // Right after our own insertion: add to it.
    const before = node.nodeType === Node.TEXT_NODE ? (off === 0 ? node.previousSibling : null) : node.childNodes[off - 1];
    if (before?.matches?.('ins.tc') && this.mine(before, this.me)) {
      let last = before.lastChild;
      if (last?.nodeType !== Node.TEXT_NODE) last = before.appendChild(document.createTextNode(''));
      if (last.data.endsWith(' ') && text !== ' ') last.replaceData(last.length - 1, 1, ' ');
      last.appendData(text);
      return caret(last, last.length);
    }
    const ins = this.stamp(document.createElement('ins'));
    ins.textContent = text;
    if (node.nodeType === Node.TEXT_NODE) {
      const after = node.splitText(off);
      after.before(ins);
    } else {
      range.insertNode(ins);
    }
    caret(ins.firstChild, text.length);
  },

  /** Mark the range as deleted (your own insertions in it are simply removed). */
  markDeleted(range, dir) {
    const nodes = textNodesIn(range).filter((t) => this.el.contains(t) && !t.parentElement.closest('.toc'));
    let first = null;
    let last = null;
    for (const t of nodes) {
      const ins = t.parentElement.closest('ins.tc');
      if (ins && this.mine(ins, this.me)) {
        const anchor = document.createTextNode('');
        t.replaceWith(anchor);
        if (!ins.textContent) {
          ins.replaceWith(anchor);
        }
        first ??= anchor;
        last = anchor;
        continue;
      }
      if (t.parentElement.closest('del.tc')) {
        first ??= t;
        last = t;
        continue;
      }
      const prev = t.previousSibling;
      let del;
      if (prev?.matches?.('del.tc') && this.mine(prev, this.me)) {
        del = prev;
        del.append(t);
      } else {
        del = this.stamp(document.createElement('del'));
        t.replaceWith(del);
        del.append(t);
      }
      first ??= del;
      last = del;
    }
    // Pictures in the range are marked too.
    for (const img of this.el.querySelectorAll('img')) {
      if (!range.intersectsNode(img) || img.closest('del.tc')) continue;
      const del = this.stamp(document.createElement('del'));
      img.replaceWith(del);
      del.append(img);
      first ??= del;
      last = del;
    }
    const sel = document.getSelection();
    const r = document.createRange();
    const target = dir === 'backward' ? first : last;
    if (target) {
      if (dir === 'backward') r.setStartBefore(target);
      else r.setStartAfter(target);
    } else r.setStart(range.startContainer, range.startOffset);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  },

  /** Tracked changes, neighbouring pieces of one change together. */
  changes() {
    const out = [];
    for (const n of this.el.querySelectorAll('ins.tc, del.tc')) {
      if (n.parentElement.closest('ins.tc, del.tc')) continue;
      const last = out[out.length - 1];
      const prev = n.previousSibling;
      if (last && prev === last.nodes[last.nodes.length - 1] && last.tag === n.tagName && last.by === n.dataset.by) last.nodes.push(n);
      else out.push({ tag: n.tagName, by: n.dataset.by ?? '', at: n.dataset.at ?? '', nodes: [n] });
    }
    return out;
  },

  /** Accept (true) or reject a change: its nodes become plain text or go away. */
  settle(nodes, accept) {
    for (const n of nodes) {
      if (!n.isConnected) continue;
      const keep = (n.tagName === 'INS') === accept;
      if (keep) n.replaceWith(...n.childNodes);
      else n.remove();
    }
  },

  settleChange(i, accept) {
    const c = this.changes()[i];
    if (!c) return;
    this.mutate(() => {
      this.settle(c.nodes, accept);
      this.el.normalize();
    });
  },

  settleAll(accept) {
    const nodes = [...this.el.querySelectorAll('ins.tc, del.tc')];
    if (!nodes.length) return;
    this.mutate(() => {
      // Innermost first, so nested changes are handled on their own.
      for (const n of nodes.reverse()) this.settle([n], accept);
      this.el.normalize();
    });
  },

  // ---------------------------------------------------------------- side panel

  showSide(tab) {
    if (tab) this.sideTab = tab;
    $('side').hidden = false;
    document.body.classList.add('side-open');
    this.renderSide(true);
    this.scheduleLayout(true);
  },

  hideSide() {
    $('side').hidden = true;
    document.body.classList.remove('side-open');
    this.activateComment(null, false);
    this.scheduleLayout(true);
  },

  /** Redraw the panel (skipped while you type in it, unless forced). */
  renderSide(force = false) {
    const side = $('side');
    if (!side) return;
    const comments = this.visibleComments();
    const changes = this.changes();
    $('n-comments').textContent = comments.filter((c) => !c.done).length || '';
    $('n-changes').textContent = changes.length || '';
    if (side.hidden) return;
    if (!force && side.contains(document.activeElement) && document.activeElement.matches('textarea')) return;
    for (const b of side.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === this.sideTab));
    $('side-comments').hidden = this.sideTab !== 'comments';
    $('side-changes').hidden = this.sideTab !== 'changes';
    const key = JSON.stringify([this.sideTab, this.activeComment, this.editing, this.replying, comments, changes.map((c) => [c.tag, c.by, c.nodes.map((n) => n.textContent)])]);
    if (!force && key === this.sideKey) return;
    this.sideKey = key;
    if (this.sideTab === 'comments') this.renderComments(comments);
    else this.renderChanges(changes);
  },

  renderComments(comments) {
    const box = $('side-comments');
    const quote = (id) => short([...this.el.querySelectorAll(`span.cmt[data-cid="${id}"]`)].map((s) => s.textContent).join(''), 80);
    const person = (email, at) =>
      el('div', { class: 'cmt-meta' },
        el('span', { class: 'avatar', 'aria-hidden': 'true' }, (email || '?').charAt(0)),
        el('b', {}, email || txt('Jemand')),
        el('time', {}, when(at)));
    const editor = (value, label, onSave, onCancel) => {
      const ta = el('textarea', { class: 'cmt-input', rows: '3', placeholder: txt('Kommentar …'), 'aria-label': label });
      ta.value = value;
      const save = () => onSave(ta.value.trim());
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          save();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      });
      queueMicrotask(() => ta.focus());
      return el('div', { class: 'cmt-edit' }, ta,
        el('div', { class: 'cmt-actions' },
          el('button', { type: 'button', class: 'pill', onclick: onCancel }, txt('Abbrechen')),
          el('button', { type: 'button', class: 'pill primary', onclick: save }, label)));
    };
    if (!comments.length) {
      box.replaceChildren(el('p', { class: 'side-empty' }, txt('Noch keine Kommentare. Markiere Text und wähle „Kommentar“ ('), el('kbd', {}, navigator.platform.includes('Mac') ? '⌘⌥M' : txt('Strg+Alt+M')), ').'));
      return;
    }
    box.replaceChildren(...comments.map((c) => {
      const isEditing = this.editing === c.id;
      const card = el('div', { class: `cmt-card${c.done ? ' done' : ''}${this.activeComment === c.id ? ' on' : ''}`, 'data-cid': c.id });
      card.addEventListener('click', (e) => {
        if (!e.target.closest('button, textarea') && this.activeComment !== c.id) this.activateComment(c.id);
      });
      card.append(person(c.by, c.at), el('p', { class: 'cmt-quote' }, txt`„${quote(c.id)}“`));
      if (isEditing) {
        card.append(editor(c.text, txt('Speichern'), (text) => {
          this.editing = null;
          if (!text && !c.text && !c.replies.length) return this.deleteComment(c.id);
          if (text) this.updateComment(c.id, (x) => (x.text = text));
          else this.renderSide(true);
        }, () => {
          this.editing = null;
          if (!c.text && !c.replies.length) this.deleteComment(c.id);
          else this.renderSide(true);
        }));
      } else card.append(el('p', { class: 'cmt-text' }, c.text));
      for (const r of c.replies) card.append(el('div', { class: 'cmt-reply' }, person(r.by, r.at), el('p', { class: 'cmt-text' }, r.text)));
      if (this.replying === c.id) {
        card.append(editor('', txt('Antworten'), (text) => {
          this.replying = null;
          if (text) this.updateComment(c.id, (x) => x.replies.push({ by: this.me, at: new Date().toISOString(), text }));
          else this.renderSide(true);
        }, () => {
          this.replying = null;
          this.renderSide(true);
        }));
      } else if (!isEditing) {
        const act = (label, fn, cls = '') => el('button', { type: 'button', class: `link-btn ${cls}`, onclick: fn }, label);
        card.append(el('div', { class: 'cmt-actions' },
          c.done ? null : act(txt('Antworten'), () => {
            this.replying = c.id;
            this.activateComment(c.id, false);
          }),
          !c.done ? act(txt('Bearbeiten'), () => {
            this.editing = c.id;
            this.renderSide(true);
          }) : null,
          act(c.done ? txt('Wieder öffnen') : txt('Erledigt'), () => this.updateComment(c.id, (x) => (c.done ? delete x.done : (x.done = true)))),
          act(txt('Löschen'), () => this.deleteComment(c.id), 'danger')));
      }
      return card;
    }));
    // Done comments don't highlight their text.
    for (const s of this.el.querySelectorAll('span.cmt[data-cid]')) s.classList.toggle('done', !!this.commentById(s.dataset.cid)?.done);
  },

  renderChanges(changes) {
    const box = $('ch-list');
    $('ch-accept-all').disabled = $('ch-reject-all').disabled = !changes.length;
    $('ch-track').checked = this.track;
    if (!changes.length) {
      box.replaceChildren(el('li', { class: 'side-empty' }, this.track ? txt('Noch keine Änderungen. Was du jetzt schreibst oder löschst, wird markiert.') : txt('Keine Änderungen. Schalte „Änderungen nachverfolgen“ ein, damit andere sehen, was du geändert hast.')));
      return;
    }
    box.replaceChildren(...changes.map((c, i) => {
      const text = short(c.nodes.map((n) => n.textContent).join(''), 70) || (c.nodes.some((n) => n.querySelector('img')) ? txt('Bild') : '…');
      return el('li', { class: `ch-item ${c.tag === 'INS' ? 'ins' : 'del'}` },
        el('button', { type: 'button', class: 'ch-text', onclick: () => this.scrollToEl(c.nodes[0], false) },
          el('span', { class: 'ch-kind' }, c.tag === 'INS' ? txt('Eingefügt') : txt('Gelöscht')),
          el('span', { class: 'ch-what' }, text),
          el('span', { class: 'ch-who' }, [c.by, when(c.at)].filter(Boolean).join(' · '))),
        el('button', { type: 'button', class: 'ch-btn ok', title: txt('Annehmen'), 'aria-label': txt('Annehmen'), onclick: () => this.settleChange(i, true) }, '✓'),
        el('button', { type: 'button', class: 'ch-btn no', title: txt('Ablehnen'), 'aria-label': txt('Ablehnen'), onclick: () => this.settleChange(i, false) }, '✕'));
    }));
  },

  /** Clicks on marked text: show its comment. Hovering shows who changed what. */
  reviewClick(e) {
    const span = e.target.closest?.('span.cmt[data-cid]');
    if (span && this.el.contains(span) && this.commentById(span.dataset.cid)) {
      if ($('side').hidden) this.showSide('comments');
      else this.sideTab = 'comments';
      this.activateComment(span.dataset.cid, false);
      $('side').querySelector(`.cmt-card[data-cid="${span.dataset.cid}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (this.activeComment) this.activateComment(null, false);
    return false;
  },

  reviewHover(e) {
    const n = e.target.closest?.('.tc, span.cmt');
    if (!n || !this.el.contains(n) || n.title) return;
    if (n.matches('.tc')) n.title = txt`${n.tagName === 'INS' ? txt('Eingefügt') : txt('Gelöscht')} von ${n.dataset.by || 'jemandem'}${n.dataset.at ? `, ${when(n.dataset.at)}` : ''}`;
    else {
      const c = this.commentById(n.dataset.cid);
      if (c) n.title = `${c.by}: ${short(c.text, 120)}`;
    }
  },
};
