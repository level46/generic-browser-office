import { describe, expect, it } from '../tables/expect.js';
import { animSteps, deckFromTemplate, mergeDecks, nextStep, normalizeDeck, shownSlides, DECK_TEMPLATES } from '../../slides/js/deck.js';

const el = (id, x = 0, extra = {}) => ({ id, type: 'text', x, y: 0, w: 10, h: 10, html: `<p>${id}</p>`, ...extra });
const deck = (...slides) => ({ v: 1, ratio: '16:9', theme: 'klar', slides });
const slide = (id, ...els) => ({ id, notes: '', els });
const copy = (v) => JSON.parse(JSON.stringify(v));

describe('live editing: merging', () => {
  it('keeps both people’s changes on different elements', () => {
    const base = deck(slide('s1', el('a'), el('b')));
    const mine = copy(base);
    mine.slides[0].els[0].x = 100;
    const theirs = copy(base);
    theirs.slides[0].els[1].x = 200;
    const m = mergeDecks(base, mine, theirs);
    expect(m.slides[0].els.map((e) => e.x)).toEqual([100, 200]);
  });

  it('keeps slides added on both sides and their deletions', () => {
    const base = deck(slide('s1'), slide('s2'), slide('s3'));
    const mine = copy(base);
    mine.slides.splice(1, 0, slide('mine'));
    const theirs = copy(base);
    theirs.slides.splice(2, 1); // they deleted s3
    theirs.slides.push(slide('theirs'));
    expect(mergeDecks(base, mine, theirs).slides.map((s) => s.id)).toEqual(['s1', 'mine', 's2', 'theirs']);
  });

  it('prefers mine when both changed the same element', () => {
    const base = deck(slide('s1', el('a')));
    const mine = copy(base);
    mine.slides[0].els[0].x = 1;
    const theirs = copy(base);
    theirs.slides[0].els[0].x = 2;
    expect(mergeDecks(base, mine, theirs).slides[0].els[0].x).toBe(1);
  });

  it('takes their theme when I did not change it', () => {
    const base = deck(slide('s1'));
    const theirs = { ...copy(base), theme: 'meer' };
    expect(mergeDecks(base, copy(base), theirs).theme).toBe('meer');
  });
});

describe('animations and hidden slides', () => {
  it('groups elements by click step, in order', () => {
    const s = slide('s', el('a', 0, { anim: { type: 'fade', step: 3 } }), el('b'), el('c', 0, { anim: { type: 'fly', step: 1 } }), el('d', 0, { anim: { type: 'zoom', step: 3 } }));
    expect(animSteps(s)).toEqual([['c'], ['a', 'd']]);
    expect(nextStep(s)).toBe(4);
  });

  it('leaves hidden slides out of the show', () => {
    const d = deck(slide('a'), { ...slide('b'), hidden: true }, slide('c'));
    expect(shownSlides(d).map(([s, i]) => `${s.id}${i}`)).toEqual(['a0', 'c2']);
  });
});

describe('loading stored decks', () => {
  it('keeps tables, charts and media and drops broken parts', () => {
    const d = normalizeDeck({
      slides: [{
        trans: { type: 'push', dur: 99999 }, hidden: true, auto: 3,
        els: [
          { type: 'table', rows: [[{ html: 'a' }, { html: 'b' }], [{ html: 'c' }]], cols: [3, 1] },
          { type: 'chart', chart: { kind: 'pie', labels: ['x', 'y'], series: [{ name: 's', values: [1, 'no'] }] } },
          { type: 'media', media: 'audio', src: 'https://evil.example/x.mp3' },
          { type: 'shape', geom: 'unknown', fill: 'red; x', anim: { type: 'spin', step: 1 } },
        ],
      }],
      master: { footer: 'Familie', num: true, logo: { src: 'javascript:alert(1)' } },
    });
    const [t, c, m, sh] = d.slides[0].els;
    expect(t.rows[1].length).toBe(2);
    expect(t.cols).toEqual([0.75, 0.25]);
    expect(c.chart.series[0].values).toEqual([1, 0]);
    expect(m.src).toBe('');
    expect(sh.geom).toBe('rect');
    expect(sh.fill).toBe(undefined);
    expect(sh.anim).toBe(undefined);
    expect(d.slides[0].trans).toEqual({ type: 'push', dur: 3000 });
    expect(d.slides[0].hidden).toBe(true);
    expect(d.master).toEqual({ footer: 'Familie', num: true });
  });

  it('builds every deck template', () => {
    DECK_TEMPLATES.forEach((_, i) => {
      const d = normalizeDeck(deckFromTemplate(i));
      expect(d.slides.length > 0).toBe(true);
    });
  });
});
