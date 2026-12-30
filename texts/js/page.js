/**
 * Page format of a text: paper size, orientation and margins (all lengths in cm).
 * Stored with the text as data.page; texts without one use DEFAULT_PAGE (A4 portrait, the
 * margins Texte always had). Used for the sheet on screen, for printing and for Word files.
 */
import { txt } from '../../shared/lang.js';


/** Paper sizes, portrait width × height in cm. */
export const SIZES = {
  A4: { label: 'A4', w: 21, h: 29.7 },
  A5: { label: 'A5', w: 14.8, h: 21 },
  A3: { label: 'A3', w: 29.7, h: 42 },
  Letter: { label: 'US Letter', w: 21.59, h: 27.94 },
  Legal: { label: 'US Legal', w: 21.59, h: 35.56 },
};

/** Margin presets (top, right, bottom, left). */
export const MARGINS = {
  normal: { label: 'Normal', t: 2.5, r: 2.5, b: 2, l: 2.5 },
  narrow: { label: txt('Schmal'), t: 1.27, r: 1.27, b: 1.27, l: 1.27 },
  wide: { label: txt('Breit§page'), t: 2.5, r: 5, b: 2.5, l: 5 },
};

export const DEFAULT_PAGE = Object.freeze({ size: 'A4', orient: 'portrait', margin: Object.freeze({ t: 2.5, r: 2.5, b: 2, l: 2.5 }) });

export const MAX_MARGIN = 10;
/** The text area keeps at least this much room (cm) whatever the margins say. */
const MIN_TEXT = 3;

const num = (v, fallback) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(Math.min(MAX_MARGIN, Math.max(0, n)) * 100) / 100 : fallback;
};

/** A valid page format from whatever is stored (or nothing). */
export function normalizePage(p) {
  const d = DEFAULT_PAGE;
  if (!p || typeof p !== 'object') return { size: d.size, orient: d.orient, margin: { ...d.margin } };
  const size = Object.hasOwn(SIZES, p.size) ? p.size : d.size;
  const orient = p.orient === 'landscape' ? 'landscape' : 'portrait';
  const m = p.margin && typeof p.margin === 'object' ? p.margin : {};
  const page = { size, orient, margin: { t: num(m.t, d.margin.t), r: num(m.r, d.margin.r), b: num(m.b, d.margin.b), l: num(m.l, d.margin.l) } };
  // Margins that leave no room for text shrink evenly.
  const { w, h } = pageSize(page);
  const fit = (a, b, room) => {
    if (a + b <= room - MIN_TEXT) return [a, b];
    const k = (room - MIN_TEXT) / (a + b);
    return [Math.round(a * k * 100) / 100, Math.round(b * k * 100) / 100];
  };
  [page.margin.l, page.margin.r] = fit(page.margin.l, page.margin.r, w);
  [page.margin.t, page.margin.b] = fit(page.margin.t, page.margin.b, h);
  return page;
}

/** Width and height of the sheet in cm, turned for landscape. */
export function pageSize(page) {
  const s = SIZES[page.size] ?? SIZES.A4;
  return page.orient === 'landscape' ? { w: s.h, h: s.w } : { w: s.w, h: s.h };
}

/** Width of the text area in cm. */
export const textWidth = (page) => pageSize(page).w - page.margin.l - page.margin.r;

export const isDefaultPage = (page) => JSON.stringify(normalizePage(page)) === JSON.stringify(DEFAULT_PAGE);

/** Which margin preset these margins are, or null for custom ones. */
export function marginPreset(margin) {
  for (const [k, m] of Object.entries(MARGINS)) if (m.t === margin.t && m.r === margin.r && m.b === margin.b && m.l === margin.l) return k;
  return null;
}

/** "A4 hoch" etc. for the status line. */
export function pageLabel(page) {
  return `${(SIZES[page.size] ?? SIZES.A4).label} ${page.orient === 'landscape' ? txt('quer') : txt('hoch')}`;
}

// ---------------------------------------------------------------- Word (twips: 1/1440 inch)

const TWIPS_PER_CM = 1440 / 2.54;
const twips = (cm) => Math.round(cm * TWIPS_PER_CM);
const cmOf = (tw) => Math.round((Number(tw) / TWIPS_PER_CM) * 100) / 100;

/** <w:sectPr> contents for a page format. */
export function sectPrXml(page) {
  const { w, h } = pageSize(page);
  const m = page.margin;
  return (
    `<w:pgSz w:w="${twips(w)}" w:h="${twips(h)}"${page.orient === 'landscape' ? ' w:orient="landscape"' : ''}/>` +
    `<w:pgMar w:top="${twips(m.t)}" w:right="${twips(m.r)}" w:bottom="${twips(m.b)}" w:left="${twips(m.l)}" w:header="709" w:footer="709" w:gutter="0"/>`
  );
}

/** A page format from a Word section's page size and margins (twips). Unknown sizes become the nearest one. */
export function pageFromWord(pgSz, pgMar) {
  if (!pgSz) return null;
  const a = cmOf(pgSz.w);
  const b = cmOf(pgSz.h);
  if (!(a > 0 && b > 0)) return null;
  const landscape = pgSz.orient === 'landscape' || a > b;
  const [sw, sh] = landscape ? [b, a] : [a, b];
  let size = 'A4';
  let best = Infinity;
  for (const [k, s] of Object.entries(SIZES)) {
    const d = Math.abs(s.w - sw) + Math.abs(s.h - sh);
    if (d < best) [best, size] = [d, k];
  }
  const m = pgMar ?? {};
  return normalizePage({
    size,
    orient: landscape ? 'landscape' : 'portrait',
    margin: { t: m.top != null ? Math.abs(cmOf(m.top)) : undefined, r: m.right != null ? cmOf(m.right) : undefined, b: m.bottom != null ? Math.abs(cmOf(m.bottom)) : undefined, l: m.left != null ? cmOf(m.left) : undefined },
  });
}
