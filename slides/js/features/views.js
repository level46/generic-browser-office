/**
 * Other ways to see the deck: the outline (every slide's title and bullet points as text, edited
 * like a document) and the slide sorter (all slides as a grid to drag into order).
 */
import { txt } from '../../../shared/lang.js';
import { LAYOUTS, newSlide, text } from '../deck.js';
import { clean, scaledSlide } from '../render.js';
import { el } from '../../../tables/js/ui.js';

const $ = (id) => document.getElementById(id);
const escHtml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/** Bullet HTML -> lines, two spaces per level. */
export function htmlToLines(html) {
  const box = document.createElement('div');
  box.innerHTML = clean(html || '');
  const lines = [];
  const walk = (node, level) => {
    for (const c of node.children) {
      if (c.matches('ul, ol')) walk(c, level);
      else if (c.tagName === 'LI') {
        const own = [...c.childNodes].filter((n) => !(n.nodeType === 1 && n.matches('ul, ol'))).map((n) => n.textContent).join('').trim();
        lines.push('  '.repeat(level) + own);
        for (const sub of c.querySelectorAll(':scope > ul, :scope > ol')) walk(sub, level + 1);
      } else lines.push(c.textContent.trim());
    }
  };
  walk(box, 0);
  return lines.join('\n');
}

/** Lines -> a bullet list (two spaces or a tab per level deeper). */
export function linesToHtml(textValue) {
  const lines = textValue.split('\n').filter((l) => l.trim());
  if (!lines.length) return '<p><br></p>';
  let html = '';
  let depth = -1;
  for (const l of lines) {
    const level = Math.min(4, Math.floor(l.replace(/\t/g, '  ').match(/^ */)[0].length / 2));
    if (depth < 0) {
      html += '<ul>';
      depth = 0;
    }
    while (depth < level) {
      html = html.replace(/<\/li>$/, '');
      html += '<ul>';
      depth++;
    }
    while (depth > level) {
      html += '</ul></li>';
      depth--;
    }
    html += `<li>${escHtml(l.trim())}</li>`;
  }
  while (depth > 0) {
    html += '</ul></li>';
    depth--;
  }
  return html + '</ul>';
}

export const views = {
  view: 'normal',

  setView(name) {
    this.commitText();
    this.view = name;
    document.body.dataset.deckview = name;
    if (name === 'outline') this.renderOutline();
    else if (name === 'sorter') this.renderSorter();
    else {
      this.renderAll();
      this.layout();
    }
    this.onView?.(name);
  },

  // ---------------------------------------------------------------- outline

  renderOutline() {
    const box = $('outline-view');
    const W = this.W;
    const slides = this.deck.slides.map((s, i) => {
      const title = s.els.find((e) => e.role === 'title');
      // The body text: the first text box, on a title slide its subtitle.
      const bodyOf = () => s.els.find((e) => e.role === 'body') ?? s.els.find((e) => e.role === 'subtitle');
      const body = bodyOf();
      const t = el('input', { class: 'ol-title', value: title ? (document.createRange().createContextualFragment(clean(title.html)).textContent ?? '').trim() : '', placeholder: txt('Titel'), 'aria-label': txt`Titel von Folie ${i + 1}` });
      const b = el('textarea', { class: 'ol-body', rows: '2', placeholder: txt('Punkte – eine Zeile je Punkt, mit Leerzeichen eingerückt'), 'aria-label': txt`Inhalt von Folie ${i + 1}` });
      b.value = body ? htmlToLines(body.html) : '';
      const grow = () => {
        b.style.height = 'auto';
        b.style.height = `${b.scrollHeight}px`;
      };
      t.onfocus = b.onfocus = () => this.checkpoint();
      t.oninput = () => {
        let e = s.els.find((x) => x.role === 'title');
        if (!e) s.els.unshift((e = text('title', 100, 60, W - 200, 140, '', { valign: 'bottom' })));
        e.html = `<p>${escHtml(t.value) || '<br>'}</p>`;
        this.changed(false);
      };
      b.oninput = () => {
        grow();
        let e = bodyOf();
        if (!e) s.els.push((e = text('body', 100, 230, W - 200, 600, '')));
        // A subtitle stays plain lines; a body becomes bullet points.
        e.html = e.role === 'subtitle' ? b.value.split('\n').map((l) => `<p>${escHtml(l.trim()) || '<br>'}</p>`).join('') : linesToHtml(b.value);
        this.changed(false);
      };
      b.onkeydown = (ev) => {
        if (ev.key === 'Tab') {
          // Tab and Shift+Tab move the line in and out, like in a document.
          ev.preventDefault();
          const start = b.value.lastIndexOf('\n', b.selectionStart - 1) + 1;
          const line = b.value.slice(start);
          if (ev.shiftKey) {
            if (line.startsWith('  ')) b.setRangeText('', start, start + 2, 'preserve');
          } else b.setRangeText('  ', start, start, 'preserve');
          b.oninput();
        }
      };
      queueMicrotask(grow);
      return el('div', { class: `ol-slide${s.hidden ? ' hidden-slide' : ''}` },
        el('button', { type: 'button', class: 'ol-num', title: txt('Diese Folie bearbeiten'), onclick: () => {
          this.current = i;
          this.setView('normal');
        } }, String(i + 1)),
        el('div', { class: 'ol-fields' }, t, b));
    });
    box.replaceChildren(
      ...slides,
      el('button', { type: 'button', class: 'pill', onclick: () => {
        this.checkpoint();
        this.deck.slides.push(newSlide(this.deck, 1));
        const s = this.deck.slides[this.deck.slides.length - 1];
        s.els.find((x) => x.role === 'body').html = '<p><br></p>';
        s.els.find((x) => x.role === 'title').html = '<p><br></p>';
        this.changed(false);
        this.renderOutline();
        box.querySelectorAll('.ol-title')[this.deck.slides.length - 1]?.focus();
      } }, txt('＋ Folie')),
    );
  },

  // ---------------------------------------------------------------- slide sorter

  renderSorter() {
    const box = $('sorter-view');
    const size = Math.max(160, Math.min(300, Math.floor((box.clientWidth - 40) / 4) - 16));
    let from = null;
    const tiles = this.deck.slides.map((s, i) => {
      const t = el('div', { class: `sort-tile${i === this.current ? ' on' : ''}${s.hidden ? ' hidden-slide' : ''}`, draggable: 'true', tabindex: '0', 'data-index': String(i), 'aria-label': txt`Folie ${i + 1}` },
        scaledSlide(this.deck, s, size),
        el('span', { class: 'sort-num' }, String(i + 1)),
        el('button', { type: 'button', class: 'sort-hide', title: s.hidden ? txt('Wieder einblenden') : txt('Beim Vorführen ausblenden'), onclick: (e) => {
          e.stopPropagation();
          this.current = i;
          this.checkpoint();
          if (s.hidden) delete s.hidden;
          else s.hidden = true;
          this.changed(false);
          this.renderSorter();
        } }, s.hidden ? '◌' : '◉'));
      t.onclick = () => {
        this.current = i;
        for (const x of box.children) x.classList?.toggle('on', x === t);
      };
      t.ondblclick = () => {
        this.current = i;
        this.setView('normal');
      };
      t.onkeydown = (e) => {
        if (e.key === 'Enter') t.ondblclick();
        if (e.key === 'Delete' || e.key === 'Backspace') {
          this.current = i;
          this.deleteSlide();
          this.renderSorter();
        }
      };
      t.ondragstart = (e) => {
        from = i;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/x-slide', String(i));
      };
      t.ondragover = (e) => {
        if (from === null) return;
        e.preventDefault();
        for (const x of box.children) x.classList?.remove('drop-before', 'drop-after');
        const r = t.getBoundingClientRect();
        t.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
      };
      t.ondrop = (e) => {
        if (from === null) return;
        e.preventDefault();
        const r = t.getBoundingClientRect();
        let to = i + (e.clientX >= r.left + r.width / 2 ? 1 : 0);
        if (to > from) to--;
        this.current = from;
        this.moveSlide(0, to);
        from = null;
        this.renderSorter();
      };
      t.ondragend = () => {
        from = null;
        for (const x of box.children) x.classList?.remove('drop-before', 'drop-after');
      };
      return t;
    });
    box.replaceChildren(...tiles);
    box.style.setProperty('--tile', `${size}px`);
  },
};

export { LAYOUTS };
