import { describe, expect, it } from '../tables/expect.js';
import { DEFAULT_PAGE, isDefaultPage, normalizePage, pageFromWord, pageSize, sectPrXml, textWidth } from '../../texts/js/page.js';

describe('page format', () => {
  it('falls back to A4 portrait with the usual margins', () => {
    expect(normalizePage(undefined)).toEqual({ ...DEFAULT_PAGE, margin: { ...DEFAULT_PAGE.margin } });
    expect(normalizePage({ size: 'B7', orient: 'sideways', margin: { t: 'x' } }).size).toBe('A4');
    expect(isDefaultPage(null)).toBe(true);
    expect(textWidth(normalizePage())).toBe(16);
  });

  it('turns the sheet for landscape and keeps room for text', () => {
    const p = normalizePage({ size: 'A5', orient: 'landscape', margin: { t: 1, r: 9.5, b: 1, l: 9.5 } });
    expect(pageSize(p)).toEqual({ w: 21, h: 14.8 });
    expect(textWidth(p)).toBe(3); // margins shrank so 3 cm of text width remain
  });

  it('round-trips through Word', () => {
    const p = normalizePage({ size: 'Letter', orient: 'landscape', margin: { t: 1.27, r: 1.27, b: 1.27, l: 1.27 } });
    const x = sectPrXml(p);
    const attrs = (tag) => Object.fromEntries([...x.match(new RegExp(`<w:${tag} ([^>]*)/>`))[1].matchAll(/w:(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    expect(pageFromWord(attrs('pgSz'), attrs('pgMar'))).toEqual(p);
    // Word's own A4 defaults (2,5 / 2,5 / 2 cm) come back as the default format.
    expect(isDefaultPage(pageFromWord({ w: '11906', h: '16838' }, { top: '1418', right: '1418', bottom: '1134', left: '1418' }))).toBe(true);
  });
});
