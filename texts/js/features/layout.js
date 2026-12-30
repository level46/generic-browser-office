/**
 * How the text is laid out on screen: the page view (pages with gaps, where they break, as when
 * printing), header and footer on every page, zoom, the table of contents, the outline beside
 * the text, the list of footnotes, and the text's own paragraph styles as CSS.
 *
 * Page breaks are worked out by paginate() (model.js) and applied as extra space above the
 * paragraph that starts a page – on screen as margins, when printing as forced page breaks – so
 * the printout breaks where the screen shows it.
 */
import { txh, LOCALE } from '../../../shared/lang.js';
import { hfPrintCss, hfText, paginate, styleOf, STYLE_DEFAULTS } from '../model.js';
import { pageSize } from '../page.js';
import { FONTS } from '../../../tables/js/fonts.js';
import { DEFAULT_FONT_STACK } from '../editor.js';

const $ = (id) => document.getElementById(id);
const PX_PER_CM = 96 / 2.54;
const GAP = 22; // px between pages on screen
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fontStack = (name) => (name ? (FONTS[name] ?? `"${name}", ${DEFAULT_FONT_STACK}`) : DEFAULT_FONT_STACK);
const today = () => new Date().toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Elements a page can start with: top-level blocks, and the items of top-level lists. */
function unitsOf(paper) {
  const out = [];
  let forced = false;
  let i = 0;
  for (const c of paper.children) {
    i++;
    if (c.matches('ul, ol')) {
      let j = 0;
      for (const li of c.children) {
        j++;
        if (li.tagName !== 'LI') continue;
        out.push({ el: li, sel: `#paper > :nth-child(${i}) > :nth-child(${j})`, forced });
        forced = false;
      }
      continue;
    }
    out.push({ el: c, sel: `#paper > :nth-child(${i})`, forced, keep: c.matches('h1, h2, h3, h4, p.title, p.subtitle') });
    forced = c.matches('hr.pagebreak');
  }
  return out;
}

export const layout = {
  pageView: true,
  zoom: 1,
  pageOfEl: new Map(),
  pageCount: 1,

  /** Lay out again soon (or in the next frame). Typing doesn't wait for it. */
  scheduleLayout(soon = false) {
    clearTimeout(this.layoutTimer);
    if (soon) {
      cancelAnimationFrame(this.layoutFrame);
      this.layoutFrame = requestAnimationFrame(() => this.layout());
    } else this.layoutTimer = setTimeout(() => this.layout(), 160);
  },

  layout() {
    if (this.docId === null || !this.el.isConnected || !this.el.offsetParent) return;
    this.numberFootnotes();
    this.renderToc();
    this.paginateNow();
    if (this.renderToc()) this.paginateNow(); // page numbers in the contents changed
    this.renderPageLayer();
    this.renderFootnotes();
    this.renderOutline();
    this.renderSide?.();
    this.applyZoom();
  },

  /** Page view is used unless the screen is too narrow for a whole page. */
  usesPages() {
    return this.pageView && innerWidth >= 700;
  },

  geometry() {
    const { w, h } = pageSize(this.page);
    const m = this.page.margin;
    return { W: w * PX_PER_CM, H: h * PX_PER_CM, T: m.t * PX_PER_CM, B: m.b * PX_PER_CM, L: m.l * PX_PER_CM, R: m.r * PX_PER_CM, G: GAP };
  },

  paginateNow() {
    const css = this.pgCss ??= Object.assign(document.createElement('style'), { id: 'pg-css' });
    if (!css.isConnected) document.head.append(css);
    css.textContent = '';
    const g = this.geometry();
    document.body.classList.toggle('pageview', this.usesPages());
    this.pageOfEl = new Map();
    if (!this.usesPages()) {
      this.el.style.minHeight = '';
      this.pageCount = Math.max(1, Math.ceil((this.el.offsetHeight - g.T - g.B) / (g.H - g.T - g.B)));
      this.cuts = [];
      return;
    }
    this.el.style.minHeight = `${g.H}px`;
    const units = unitsOf(this.el);
    const measured = units.map((u) => ({ ...u, top: u.el.offsetTop, bottom: u.el.offsetTop + u.el.offsetHeight }));
    const r = paginate(measured, g);
    let screen = '';
    let print = '';
    for (const [i, p] of r.push) {
      screen += `${units[i].sel} { margin-top: ${p.margin.toFixed(1)}px !important; }\n`;
      if (p.newPage) print += `${units[i].sel} { break-before: page; margin-top: 0 !important; }\n`;
    }
    css.textContent = screen + (print ? `@media print { ${print} }` : '');
    units.forEach((u, i) => this.pageOfEl.set(u.el, r.pageOf[i]));
    this.pageCount = r.pages;
    this.unitTops = units.map((u, i) => [r.tops[i], r.tops[i] + (measured[i].bottom - measured[i].top)]);
    this.cuts = r.cuts;
    this.el.style.minHeight = `${r.pages * (g.H + g.G) - g.G}px`;
  },

  /** The page an element is on (1-based), or null without page view. */
  pageNumberOf(el) {
    if (!this.usesPages()) return null;
    for (let n = el; n && n !== this.el; n = n.parentElement) {
      const p = this.pageOfEl.get(n);
      if (p !== undefined) return p + 1;
    }
    return null;
  },

  /** The sheets of paper behind the text (page view), header and footer on every page. */
  renderPageLayer() {
    const layer = $('pagelayer');
    if (!layer) return;
    const g = this.geometry();
    const paged = this.usesPages();
    const pages = paged ? this.pageCount : 1;
    const parts = [];
    if (paged) for (let p = 0; p < pages; p++) parts.push(`<div class="pg" style="top:${p * (g.H + g.G)}px;height:${g.H}px"></div>`);
    const hf = this.hf;
    if (hf) {
      const info = { pages, date: today(), title: this.name };
      const sheetH = paged ? g.H : this.el.offsetHeight;
      for (let p = 0; p < pages; p++) {
        if (hf.skipFirst && p === 0) continue;
        const top = p * (g.H + g.G);
        const box = (s, align, y, cls) =>
          s.trim() ? `<div class="hf ${cls}" style="top:${y}px;left:${g.L}px;right:${g.R}px;text-align:${align}">${esc(hfText(s, { ...info, page: p + 1 }))}</div>` : '';
        parts.push(box(hf.head, hf.headAlign, top + g.T / 2, 'head'));
        parts.push(box(hf.foot, hf.footAlign, top + sheetH - g.B / 2, 'foot'));
      }
    }
    const html = parts.join('');
    if (layer.innerHTML !== html) layer.innerHTML = html;
  },

  /** Is (clientX, clientY) in a page's top or bottom margin? (Double-click there edits header and footer.) */
  inHfZone(clientY) {
    const g = this.geometry();
    const z = this.currentZoom();
    const y = (clientY - this.el.getBoundingClientRect().top) / z;
    const paged = this.usesPages();
    const H = paged ? g.H : this.el.offsetHeight;
    const off = paged ? y % (g.H + g.G) : y;
    return off >= 0 && (off < g.T || (off > H - g.B && off <= H));
  },

  /** Zoom (and "page width"): the sheet is scaled, its box keeps the scaled size for scrolling. */
  setZoom(z) {
    this.zoom = z;
    this.applyZoom();
    this.onZoom?.();
  },

  fitWidth() {
    const sheet = $('sheet');
    const room = $('scroller').clientWidth - 32;
    return Math.max(0.5, Math.min(3, Math.floor((room / sheet.offsetWidth) * 100) / 100));
  },

  applyZoom() {
    const sheet = $('sheet');
    const box = $('zoombox');
    if (!sheet || !box) return;
    const z = this.zoom === 'fit' ? this.fitWidth() : this.zoom;
    if (z === 1) {
      sheet.style.transform = '';
      box.style.width = box.style.height = '';
      return;
    }
    sheet.style.transform = `scale(${z})`;
    box.style.width = `${sheet.offsetWidth * z}px`;
    box.style.height = `${sheet.offsetHeight * z}px`;
  },

  currentZoom() {
    return this.zoom === 'fit' ? this.fitWidth() : this.zoom;
  },

  // ---------------------------------------------------------------- table of contents

  headings(levels = 'h1, h2, h3') {
    return [...this.el.querySelectorAll(levels)].filter((h) => !h.closest('.toc') && h.textContent.trim());
  },

  /** Fill every table of contents from the headings; true if anything changed. */
  renderToc() {
    const tocs = this.el.querySelectorAll('.toc');
    if (!tocs.length) return false;
    const hs = this.headings();
    const html =
      txh('<p class="toc-h">Inhalt</p>') +
      (hs.length
        ? hs.map((h, i) => {
          const n = this.pageNumberOf(h);
          return `<p class="toc-e l${h.tagName[1]}" data-i="${i}"><span class="toc-x">${esc(h.textContent.trim())}</span><span class="toc-p">${n ?? ''}</span></p>`;
        }).join('')
        : txh('<p class="toc-none">Das Inhaltsverzeichnis füllt sich mit den Überschriften 1 bis 3.</p>'));
    let changed = false;
    for (const t of tocs) {
      if (t.innerHTML !== html) {
        t.innerHTML = html;
        changed = true;
      }
      t.setAttribute('contenteditable', 'false');
    }
    return changed;
  },

  /** Put a table of contents where the caret is (at the start of the text if it isn't anywhere). */
  insertToc() {
    this.mutate(() => {
      const sel = document.getSelection();
      let block = this.blockOf(sel?.anchorNode);
      while (block && block.parentElement !== this.el && block.parentElement) block = block.parentElement;
      const toc = document.createElement('div');
      toc.className = 'toc';
      toc.setAttribute('contenteditable', 'false');
      // At the start of a paragraph it goes before it, otherwise after it.
      let atStart = false;
      if (block && sel.rangeCount) {
        const r = document.createRange();
        r.setStart(block, 0);
        r.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
        atStart = !r.toString().trim();
      }
      if (!block || block.parentElement !== this.el) this.el.prepend(toc);
      else if (atStart || (!block.textContent.trim() && !block.querySelector('img'))) block.before(toc);
      else block.after(toc);
      if (!toc.nextElementSibling) toc.after(Object.assign(document.createElement('p'), { innerHTML: '<br>' }));
      this.renderToc();
    });
  },

  scrollToEl(el, caret = true) {
    const scroller = $('scroller');
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 40;
    scroller.scrollTo({ top, behavior: 'smooth' });
    if (caret && this.el.contains(el) && el.isContentEditable) {
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(true);
      this.el.focus({ preventScroll: true });
      document.getSelection().removeAllRanges();
      document.getSelection().addRange(r);
    }
  },

  tocClick(e) {
    const entry = e.target.closest?.('.toc-e');
    if (!entry || !this.el.contains(entry)) return false;
    const h = this.headings()[Number(entry.dataset.i)];
    if (h) this.scrollToEl(h);
    return true;
  },

  // ---------------------------------------------------------------- outline

  renderOutline() {
    const box = $('outline-list');
    if (!box || $('outline').hidden) return;
    const hs = this.headings('p.title, h1, h2, h3, h4');
    const html = hs.length
      ? hs.map((h, i) => `<button type="button" class="ol-e ${h.tagName === 'P' ? 'l0' : `l${h.tagName[1]}`}" data-i="${i}">${esc(h.textContent.trim().slice(0, 120))}</button>`).join('')
      : txh('<p class="ol-none">Überschriften erscheinen hier. Klick darauf springt hin.</p>');
    if (box.innerHTML !== html) box.innerHTML = html;
    this.markOutline();
  },

  /** Highlight the heading of the part that is on screen. */
  markOutline() {
    const box = $('outline-list');
    if (!box || $('outline').hidden) return;
    const hs = this.headings('p.title, h1, h2, h3, h4');
    const top = $('scroller').getBoundingClientRect().top + 60;
    let cur = -1;
    hs.forEach((h, i) => {
      if (h.getBoundingClientRect().top <= top) cur = i;
    });
    for (const b of box.children) b.classList?.toggle('on', Number(b.dataset.i) === Math.max(cur, 0) && hs.length > 0);
  },

  outlineClick(i) {
    const h = this.headings('p.title, h1, h2, h3, h4')[i];
    if (h) this.scrollToEl(h);
  },

  // ---------------------------------------------------------------- footnotes

  numberFootnotes() {
    let n = 0;
    for (const f of this.el.querySelectorAll('sup.fn')) {
      const t = String(++n);
      if (f.textContent !== t) f.textContent = t;
      if (f.getAttribute('contenteditable') !== 'false') f.setAttribute('contenteditable', 'false');
    }
  },

  renderFootnotes() {
    const box = $('fnotes');
    if (!box) return;
    const notes = [...this.el.querySelectorAll('sup.fn')];
    box.hidden = !notes.length;
    const html = notes.length
      ? txh`<p class="fn-h">Fußnoten</p><ol>${notes.map((f, i) => `<li data-i="${i}">${esc(f.dataset.note || '…')}</li>`).join('')}</ol>`
      : '';
    if (box.innerHTML !== html) box.innerHTML = html;
    if (notes.length) {
      const g = this.geometry();
      box.style.padding = `0 ${g.R}px 0 ${g.L}px`;
    }
  },

  // ---------------------------------------------------------------- styles and printing

  /** The text's own paragraph styles (Format → Formatvorlagen) as CSS. */
  applyStyles() {
    let css = '';
    for (const key of Object.keys(STYLE_DEFAULTS)) {
      const own = this.styles?.[key];
      if (!own) continue;
      const s = styleOf(this.styles, key);
      const sel = key === 'p' ? '#paper' : key === 'title' || key === 'subtitle' ? `#paper p.${key}` : `#paper ${key}`;
      const rules = [];
      if (own.font) rules.push(`font-family: ${fontStack(s.font)}`);
      if (own.pt) rules.push(`font-size: ${s.pt}pt`);
      if (own.color) rules.push(`color: ${s.color}`);
      if (own.b !== undefined) rules.push(`font-weight: ${s.b ? 700 : 400}`);
      if (own.i !== undefined) rules.push(`font-style: ${s.i ? 'italic' : 'normal'}`);
      css += `${sel} { ${rules.join('; ')} }\n`;
    }
    let el = $('doc-style-css');
    if (!el) {
      el = Object.assign(document.createElement('style'), { id: 'doc-style-css' });
      document.head.append(el);
    }
    el.textContent = css;
    this.scheduleLayout(true);
  },

  /** Header and footer in the printout's page margins (added to the @page rules by applyPage). */
  printCss() {
    return hfPrintCss(this.hf, { date: today(), title: this.name ?? '', font: fontStack(this.styles?.p?.font) });
  },

  setHf(hf) {
    this.hf = hf;
    this.applyPage();
    this.changed();
  },

  setStyles(styles) {
    this.styles = styles;
    this.applyStyles();
    this.changed();
  },
};
