import { describe, expect, it } from '../tables/expect.js';
import {
  blockShortcut, findAll, hfPrintCss, hfText, hfTokens, inlineShortcut, normalizeComments, normalizeHf,
  normalizeStyles, paginate, smartQuote, cssLineHeight, lineMultiple,
} from '../../texts/js/model.js';

// A page of 1000 px with 100 px margins: 800 px for text, 20 px between pages on screen.
const g = { H: 1000, T: 100, B: 100, G: 20 };
const stack = (...heights) => {
  let y = g.T;
  return heights.map((h) => {
    const u = { top: y, bottom: y + h };
    y += h + 10;
    return u;
  });
};

describe('page breaks', () => {
  it('keeps everything on one page while it fits', () => {
    const r = paginate(stack(100, 200, 300), g);
    expect(r.pages).toBe(1);
    expect(r.push.size).toBe(0);
  });

  it('moves a paragraph that does not fit to the next page', () => {
    // 100+10+300+10+300 = 720 -> the next 200 would end at 100+930 > 900
    const r = paginate(stack(100, 300, 300, 200), g);
    expect(r.pages).toBe(2);
    expect(r.pageOf).toEqual([0, 0, 0, 1]);
    const p = r.push.get(3);
    expect(p.newPage).toBe(true);
    // The unit before ends at 100 + 100+10+300+10+300 = 820; the next page's text starts at 1020 + 100.
    expect(p.margin).toBe(1120 - 820);
  });

  it('starts a new page after a manual page break', () => {
    const u = stack(100, 100);
    u[1].forced = true;
    const r = paginate(u, g);
    expect(r.pageOf).toEqual([0, 1]);
    expect(r.push.get(1).newPage).toBe(true);
  });

  it('lets a unit taller than a page run over and continues below it', () => {
    const r = paginate(stack(100, 1500, 50), g);
    expect(r.cuts.length).toBe(2); // the tall unit crosses two page bottoms
    expect(r.pageOf).toEqual([0, 0, 2]);
    // The unit after it starts where the tall one ends when printed, not right below it on screen.
    expect(r.push.get(2).newPage).toBe(false);
  });

  it('takes a heading along to the next page', () => {
    const u = stack(300, 300, 40, 300);
    u[2].keep = true;
    const r = paginate(u, g);
    expect(r.pageOf).toEqual([0, 0, 1, 1]);
    expect(r.push.has(2)).toBe(true);
    expect(r.push.has(3)).toBe(false);
  });
});

describe('header and footer', () => {
  it('fills in placeholders', () => {
    expect(hfTokens('Seite {Seite} von {Seiten}')).toEqual([{ text: 'Seite ' }, { field: 'page' }, { text: ' von ' }, { field: 'pages' }]);
    expect(hfText('{Titel} – {Seite}/{Seiten}', { page: 2, pages: 5, title: 'Brief' })).toBe('Brief – 2/5');
  });

  it('prints in the page margins', () => {
    const css = hfPrintCss(normalizeHf({ head: 'Fam. "Müller"', foot: 'Seite {Seite}', footAlign: 'right', skipFirst: true }));
    expect(css.includes('@top-center { content: "Fam. \\"Müller\\""')).toBe(true);
    expect(css.includes('@bottom-right { content: "Seite " counter(page)')).toBe(true);
    expect(css.includes('@page :first { @top-center { content: none; }')).toBe(true);
  });

  it('keeps only valid settings', () => {
    expect(normalizeHf({ head: '  ', foot: '' })).toBe(null);
    expect(normalizeHf({ head: 'x', headAlign: 'middle' }).headAlign).toBe('center');
  });
});

describe('styles and comments', () => {
  it('stores only what differs from the defaults', () => {
    expect(normalizeStyles({ p: { pt: 11, font: 'Georgia' }, h1: { color: '#000000', b: true }, nope: { pt: 3 } })).toEqual({ p: { font: 'Georgia' } });
    expect(normalizeStyles({ h2: { pt: 200 } })).toEqual({ h2: { pt: 96 } });
    expect(normalizeStyles({ p: { font: 'x;}body{' } })).toBe(null);
  });

  it('drops broken comments', () => {
    const list = normalizeComments([{ id: 'c1', by: 'a', at: 't', text: 'Hallo', replies: [{ text: ' ' }, { by: 'b', text: 'Ja' }] }, { id: 'bad' }, { id: 'c1' }]);
    expect(list.length).toBe(1);
    expect(list[0].replies).toEqual([{ by: 'b', at: '', text: 'Ja' }]);
  });
});

describe('typing shortcuts', () => {
  it('turns markers into lists and headings', () => {
    expect(blockShortcut('- ')).toEqual({ list: 'ul' });
    expect(blockShortcut('3. ')).toEqual({ list: 'ol', start: 3 });
    expect(blockShortcut('[x] ')).toEqual({ list: 'check', checked: true });
    expect(blockShortcut('## ')).toEqual({ block: 'h2' });
    expect(blockShortcut('Hallo - ')).toBe(null);
  });

  it('replaces dashes, arrows and dots', () => {
    expect(inlineShortcut('Montag - ')).toEqual({ remove: 3, insert: ' – ' });
    expect(inlineShortcut('a -- ')).toEqual({ remove: 4, insert: ' – ' });
    expect(inlineShortcut('- ')).toBe(null);
    expect(inlineShortcut('Und dann...')).toEqual({ remove: 3, insert: '…' });
    expect(inlineShortcut('a->')).toEqual({ remove: 2, insert: '→' });
  });

  it('uses German quotation marks', () => {
    expect(smartQuote('"', ' ')).toBe('„');
    expect(smartQuote('"', 'o')).toBe('“');
    expect(smartQuote("'", 't')).toBe('’');
    expect(smartQuote("'", '')).toBe('‚');
  });
});

describe('find', () => {
  it('finds case-insensitively, whole words if asked', () => {
    expect(findAll('Obst und obstsalat', 'obst')).toEqual([[0, 4], [9, 13]]);
    expect(findAll('Obst und obstsalat', 'obst', { whole: true })).toEqual([[0, 4]]);
    expect(findAll('Obst', 'obst', { matchCase: true })).toEqual([]);
  });
});

describe('line spacing', () => {
  it('maps Word multiples to CSS and back', () => {
    expect(cssLineHeight(1.5)).toBe(1.8);
    expect(lineMultiple('1.38')).toBe(1.15);
  });
});
