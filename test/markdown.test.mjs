// Markdown read from a file: nothing in it may end up inside a tag (shared/markdown.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../shared/markdown.js';

/** The attributes a browser would see on the tags of `html`. */
function attributes(html) {
  const names = new Set();
  for (const [, , rest] of html.matchAll(/<([a-z0-9]+)((?:\s+[^\s=>"]+(?:="[^"]*")?|[^>"]|"[^"]*")*)>/g)) for (const [, n] of rest.replace(/"[^"]*"/g, "").matchAll(/([^\s=]+)/g)) names.add(n);
  return names;
}
const ALLOWED = new Set(['href', 'target', 'rel', 'src', 'alt', 'data-note', 'data-img', 'data-alt', 'type', 'class']);
for (const evil of [
  '[[![a](onclick=x//)]]', '[[a|![b](onclick=x//)]]', '[[a[b|c]] ](onclick=x)', '![[[a]]](onclick=x)', '[t]([[onclick=x]])', '[t](![a](onclick=x))',
  '![![a](onclick=x)](b)', '[[`" onclick=x`]]', '![a](`"onclick=x`)', '\u00010\u0001[[a]]', '[[\u00010\u0001]]', '**[[a**|b]]** onclick=x', '[![a](onclick=x)](b)', '[[a_b_|c]]_ onclick=x_', '![a [t](https://x/q) b](https://y/onclick=x//)',
]) {
  test(`a note cannot put anything into a tag: ${JSON.stringify(evil)}`, () => {
    const html = renderMarkdown(evil);
    for (const n of attributes(html)) assert.ok(ALLOWED.has(n), `${n} in ${html}`);
    for (const [, v] of html.matchAll(/="([^"]*)"/g)) assert.doesNotMatch(v, /[<>\u0000\u0001]/, html);
  });
}
test('pictures: from here at once, from another site only after a tap', () => {
  assert.equal(renderMarkdown('[![b](/x.png)](/y)'), '<p><a href="/y" target="_blank" rel="noopener noreferrer"><img src="/x.png" alt="b"></a></p>');
  for (const u of ['https://a.de/x.png', '//a.de/x.png', '/\\a.de/x.png', 'https:///a.de/x.png', 'HTTPS:\\\\a.de/x.png']) {
    assert.match(renderMarkdown(`![b](${u})`), /^<p><button type="button" class="ext-img" data-img="[^"]+" data-alt="b">Load picture from a\.de<\/button><\/p>$/, u);
  }
  assert.match(renderMarkdown('![b](https://a.de/x.png)', { loadLabel: (s) => `Bild von ${s} laden` }), />Bild von a\.de laden</);
  assert.equal(renderMarkdown('> ![b](https://a.de/x.png)', { externalImages: true }), '<blockquote><p><img src="https://a.de/x.png" alt="b"></p></blockquote>');
});
