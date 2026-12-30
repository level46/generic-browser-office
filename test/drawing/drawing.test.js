import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as px from '../../drawing/js/pixels.js';
import { parseStack, stackXml } from '../../drawing/js/stack.js';
import { checkPainting } from '../../shared/checks.js';

const img = (w, h, rgba) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i += 4) d.set(rgba, i);
  return d;
};

test('colour adjustments', () => {
  assert.deepEqual([...px.invert(img(1, 1, [10, 20, 30, 255]))], [245, 235, 225, 255]);
  const g = px.grayscale(img(1, 1, [255, 0, 0, 255]));
  assert.equal(g[0], g[1]);
  assert.equal(g[1], g[2]);
  assert.deepEqual([...px.brightnessContrast(img(1, 1, [100, 100, 100, 255]), 20, 0)].slice(0, 3), [151, 151, 151]);
  assert.deepEqual([...px.levels(img(1, 1, [128, 0, 255, 255]), 0, 128, 1)].slice(0, 3), [255, 0, 255]);
  assert.deepEqual([...px.threshold(img(1, 1, [200, 200, 200, 255]), 128)].slice(0, 3), [255, 255, 255]);
  // Fully transparent pixels stay untouched.
  assert.deepEqual([...px.invert(img(1, 1, [10, 20, 30, 0]))], [10, 20, 30, 0]);
});

test('hue/saturation keeps grey grey and rotates hues', () => {
  assert.deepEqual([...px.hueSaturation(img(1, 1, [128, 128, 128, 255]), 90, 0, 0)].slice(0, 3), [128, 128, 128]);
  const [r, g, b] = px.hueSaturation(img(1, 1, [255, 0, 0, 255]), 120, 0, 0);
  assert.ok(g > 250 && r < 5 && b < 5, `red + 120° is green, got ${[r, g, b]}`);
  assert.deepEqual(px.hexToRgb('#d71921'), [215, 25, 33]);
  assert.equal(px.rgbToHex(215, 25, 33), '#d71921');
});

test('blur spreads a dot and keeps its total', () => {
  const w = 21, h = 21;
  const d = img(w, h, [0, 0, 0, 0]);
  d.set([255, 0, 0, 255], (10 * w + 10) * 4);
  px.blur(d, w, h, 4);
  const at = (x, y) => d[(y * w + x) * 4 + 3];
  assert.ok(at(10, 10) < 255 && at(10, 10) > 0);
  assert.ok(at(13, 10) > 0, 'neighbours get some');
  assert.equal(d[(10 * w + 10) * 4], 255, 'colour is not darkened by the transparent surroundings');
});

test('flood fill: contiguous and global, with tolerance', () => {
  const w = 5, h = 1;
  const d = new Uint8ClampedArray([
    0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 10, 10, 10, 255,
  ]);
  assert.deepEqual([...px.floodMask(d, w, h, 0, 0, 0, true)], [255, 255, 0, 0, 0]);
  assert.deepEqual([...px.floodMask(d, w, h, 0, 0, 0, false)], [255, 255, 0, 255, 0]);
  assert.deepEqual([...px.floodMask(d, w, h, 0, 0, 16, false)], [255, 255, 0, 255, 255]);
  assert.deepEqual(px.maskBounds(px.floodMask(d, w, h, 4, 0, 0, true), w, h), { x: 4, y: 0, w: 1, h: 1 });
  assert.equal(px.maskBounds(new Uint8Array(4), 2, 2), null);
});

test('applyMask keeps pixels outside the selection', () => {
  const orig = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]);
  const out = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
  px.applyMask(orig, out, new Uint8Array([255, 0]));
  assert.deepEqual([...out], [255, 255, 255, 255, 0, 0, 0, 255]);
});

test('pixelate averages blocks', () => {
  const w = 2, h = 2;
  const d = new Uint8ClampedArray([0, 0, 0, 255, 200, 200, 200, 255, 0, 0, 0, 255, 200, 200, 200, 255]);
  px.pixelate(d, w, h, 2);
  assert.deepEqual([...d.slice(0, 4)], [100, 100, 100, 255]);
});

test('OpenRaster stack.xml round trip (layers bottom first, blend modes, hidden, names)', () => {
  const layers = [
    { name: 'Hintergrund', file: 'data/0.png', opacity: 1, visible: true, blend: 'source-over' },
    { name: 'Licht & "Schatten"', file: 'data/1.png', opacity: 0.25, visible: false, blend: 'multiply', locked: true },
  ];
  const xml = stackXml(640, 480, layers);
  assert.ok(xml.indexOf('data/1.png') < xml.indexOf('data/0.png'), 'top layer first in the file');
  const back = parseStack(xml);
  assert.equal(back.w, 640);
  assert.equal(back.h, 480);
  assert.deepEqual(back.layers.map((l) => [l.name, l.file, l.opacity, l.visible, l.blend, l.locked]), [
    ['Hintergrund', 'data/0.png', 1, true, 'source-over', false],
    ['Licht & "Schatten"', 'data/1.png', 0.25, false, 'multiply', true],
  ]);
  assert.equal(px.fromOraOp('svg:unknown'), 'source-over');
  assert.throws(() => parseStack('<nothing/>'));
});

test('the check of painting data', () => {
  const ok = { v: 1, w: 100, h: 50, layers: [{ id: 'a', name: 'Ebene', src: '../files/img/0123abcd-0000-4000-8000-000000000000', opacity: 1, blend: 'source-over', visible: true, locked: false }], thumb: null };
  assert.doesNotThrow(() => checkPainting(ok));
  const bad = (patch) => assert.throws(() => checkPainting({ ...ok, ...patch }));
  bad({ v: 2 });
  bad({ w: 0 });
  bad({ h: 9000 });
  bad({ layers: [] });
  bad({ layers: [{ ...ok.layers[0], src: 'https://example.com/x.png' }] });
  bad({ layers: [{ ...ok.layers[0], blend: 'plus' }] });
  bad({ layers: [{ ...ok.layers[0], opacity: 2 }] });
  bad({ thumb: 'javascript:alert(1)' });
});
