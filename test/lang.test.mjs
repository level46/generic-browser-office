// Both languages: every text has its English, nothing is translated twice, and Tables calculates the British way
import { test } from 'node:test'; import assert from 'node:assert/strict'; import { execFileSync } from 'node:child_process'; import { readFileSync, readdirSync } from 'node:fs'; import { join } from 'node:path';
import { WORDS, pickLang, txt, txh } from '../shared/lang.js';
const root = new URL('../', import.meta.url).pathname, read = (f) => readFileSync(join(root, f), 'utf8');
const walk = (d) => readdirSync(join(root, d), { withFileTypes: true }).flatMap((e) => (e.name === 'vendor' ? [] : e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const APPS = ['texts', 'tables', 'slides', 'drawing', 'models', 'films'], code = [...APPS, 'shared'].flatMap(walk).filter((f) => f.endsWith('.js') && !/shared\/(lang|english)\.js/.test(f));

test('language: the choice counts, then the browser', () => {
  assert.equal(pickLang('en', 'de-DE'), 'en'); assert.equal(pickLang(null, 'de-AT'), 'de'); assert.equal(pickLang(null, 'fr'), 'en');
  assert.equal(txt('Speichert …'), 'Speichert …'); assert.equal(txt('Teile§drawing'), 'Teile'); assert.equal(txt`Folie ${1} von ${2}`, 'Folie 1 von 2'); assert.equal(txh`<b title="x">${'a'}</b>`, '<b title="x">a</b>');
});
test('every line has the same placeholders on both sides, and no text stands twice', () => {
  const marks = (s) => (s.match(/\{\d\}/g) || []).sort().join();
  for (const [de, en] of WORDS) assert.equal(marks(en), marks(de), de);
  const keys = read('shared/english.js').split('\n').filter((l) => l.includes(' = ')).map((l) => l.slice(0, l.indexOf(' = '))); assert.equal(new Set(keys).size, keys.length, keys.filter((k, i) => keys.indexOf(k) !== i).join(' | '));
});
test('every text in the code has its English', () => {
  let n = 0;
  for (const f of code) for (const m of read(f).matchAll(/\btxt\('((?:[^'\\]|\\.)*)'\)/g)) { n++; const k = m[1].replace(/\\n/g, '\n').replace(/\\(.)/g, '$1'); assert.ok(WORDS.has(k), `${f}: ${k}`); }
  assert.ok(n > 1500);
});
/** The text of a tagged template from position i on, with {0}, {1} … for what is put in; nested templates are found by themselves. */
function template(src, i) {
  let out = '', n = 0;
  for (; src[i] !== '`'; i++) {
    if (src[i] === '\\') { i++; out += src[i] === 'n' ? '\n' : src[i]; } else if (src.startsWith('${', i)) { i = skip(src, i + 2); out += `{${n++}}`; } else out += src[i];
  }
  return out;
}
/** The position of the } that ends an insertion. */
function skip(src, i) {
  for (let depth = 0; ; i++) {
    const c = src[i];
    if (c === "'" || c === '"') { for (i++; src[i] !== c; i++) if (src[i] === '\\') i++; } else if (c === '`') { for (i++; src[i] !== '`'; i++) { if (src[i] === '\\') i++; else if (src.startsWith('${', i)) i = skip(src, i + 2); } } else if (c === '{') depth++; else if (c === '}' && !depth--) return i;
  }
}
test('texts with insertions and texts in HTML have their English', () => {
  const words = (t) => t.toLowerCase().match(/\p{L}{3,}/gu) || [], english = new Set([...WORDS.values()].flatMap(words)), missing = []; let n = 0;
  for (const f of code) {
    const src = read(f);
    for (const m of src.matchAll(/\b(txt|txh)`/g)) {
      const t = template(src, m.index + 4);
      if (m[1] === 'txt') { n++; if (!WORDS.has(t)) missing.push(`${f}: ${t}`); continue; }
      const parts = t.split(/(<[^>]*>)/).flatMap((x) => (x.startsWith('<') ? [...x.matchAll(/(?:title|aria-label|placeholder|label|alt)="([^"]*)"/g)].map((a) => a[1]) : [x]));
      for (const x of parts) { let k = 0; const key = x.trim().replace(/\s+/g, ' ').replace(/\{\d+\}/g, () => `{${k++}}`); n++; if (!WORDS.has(key) && !/^(Min|Max):$/.test(key) && words(key).some((w) => !english.has(w))) missing.push(`${f}: ${key}`); }
    }
  }
  assert.deepEqual(missing, []); assert.ok(n > 300);
});
test('the texts in the pages have their English', () => {
  for (const f of ['office.html', ...APPS.map((a) => `${a}/index.html`)]) {
    const s = read(f).replace(/<!--[\s\S]*?-->|<(script|style|svg)[\s\S]*?<\/\1>/g, '<i>'), body = s.slice(s.indexOf('<body'));
    for (const m of body.matchAll(/(?:title|aria-label|placeholder|label)="([^"]+)"|>([^<]+)</g)) { const t = (m[1] ?? m[2]).replace(/\s+/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim(); if (/[äöüß„]|\b(und|der|die|das|nicht|ein|mit|auf|zum|als)\b/i.test(t)) assert.ok(WORDS.has(t) || WORDS.has(`${t}§html`), `${f}: ${t}`); }
  }
});
test('Tables in English: formulas, numbers, dates', () => {
  const src = `globalThis.GBOF_LANG = 'en'; const L = await import('${root}tables/js/locale.js'), { formatNumber } = await import('${root}tables/js/numfmt.js'), { txt } = await import('${root}shared/lang.js'), { TEMPLATES } = await import('${root}tables/js/templates.js'), { formatValue, toCsv } = await import('${root}tables/js/io.js');
    const bad = []; for (const t of TEMPLATES) { const wb = t.make(); wb.sheets.forEach((s, i) => { for (let r = 0; r <= s.maxRow; r++) for (let c = 0; c <= s.maxCol; c++) { const v = formatValue(wb.getValue(i, r, c), s.get(r, c)?.fmt); if (/^#|\\d,\\d\\d$/.test(v)) bad.push(t.id + ' ' + r + ',' + c + ' ' + v + ' ' + s.get(r, c)?.raw); } }); }
    const { smartQuote } = await import('${root}texts/js/model.js'); console.log(JSON.stringify([smartQuote('"', '') + smartQuote('"', 'a') + smartQuote("'", 'n'), L.fromInput('1,234.56'), L.fromInput('12.5%'), L.fromInput('1.5'), L.fromInput('=sum(A1:A3,2.5)'), L.toEditText('=IF(A1>1.5,TRUE,"a,b")'), L.fromInput('31/12/2026'), L.toEditText('46387', 'dd/mm/yyyy'), formatNumber('#,##0.00', 1234.5), formatNumber('dddd d mmmm', 46387), txt('Speichert …'), txt\`Folie \${1} von \${2}\`, L.toEditText('TRUE'), bad]));`;
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', src], { encoding: 'utf8' }));
  assert.deepEqual(out, ['“”’', '1234.56', '12.5%', '1.5', '=SUM(A1:A3,2.5)', '=IF(A1>1.5,TRUE,"a,b")', '46387', '31/12/2026', '1,234.50', 'Thursday 31 December', 'Saving…', 'Slide 1 of 2', 'TRUE', []]);
});
