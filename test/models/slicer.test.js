import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slice, place, sliceMesh, layerTops, KINDS } from '../../models/js/slicer/core.js';
import { DEFAULTS, sliceOptions } from '../../models/js/slicer/profile.js';
import Module from '../../models/vendor/manifold.js';

// A closed box with outward-facing triangles.
const box = (sx, sy, sz, ox = 0, oy = 0, oz = 0) => {
  const pos = [];
  for (const z of [0, sz]) for (const y of [0, sy]) for (const x of [0, sx]) pos.push(x + ox, y + oy, z + oz);
  return { pos, tri: [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5] };
};
const opts = (over = {}) => sliceOptions({ ...structuredClone(DEFAULTS), ...over });
const count = (r, kind) => r.preview.reduce((n, l) => n + l.kinds.filter((k) => k === KINDS.indexOf(kind)).length, 0);

test('layer heights: first layer, then even steps to the top', () => {
  assert.deepEqual(layerTops(1, 0.2, 0.2), [0.2, 0.4, 0.6, 0.8, 1]);
  assert.equal(layerTops(10, 0.2, 0.2).length, 50);
  assert.equal(layerTops(10, 0.28, 0.2).at(-1) >= 9.86, true);
});

test('a box is cut into one square per layer, centred on the bed', () => {
  const p = place([box(20, 10, 5)], { flat: false, bed: [100, 100] });
  assert.deepEqual(p.size, [20, 10, 5]);
  const [outline] = sliceMesh(p.pos, p.tri, [2.5]);
  assert.equal(outline.length, 1);
  const xs = outline[0].map((q) => q.X / 1000), ys = outline[0].map((q) => q.Y / 1000);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [40, 60, 45, 55]);
});

test('lying flat puts the biggest face that can stand on the bed down', () => {
  // A tall thin plate (2 × 40 × 30) ends up lying on its 40 × 30 side.
  const p = place([box(2, 40, 30)], { flat: true });
  const s = p.size.map((v) => Math.round(v * 1000) / 1000);
  assert.equal(s[2], 2);
  assert.deepEqual(s.slice(0, 2).sort((a, b) => a - b), [30, 40]);
});

test('G-code: heats, levels, prints every layer and ends', () => {
  const r = slice([box(20, 20, 4)], opts());
  const g = r.gcode;
  assert.match(g, /^;FLAVOR:Marlin/);
  assert.match(g, /M109 S205/);
  assert.match(g, /G29/);
  assert.equal((g.match(/^;LAYER:\d+$/gm) || []).length, 20);
  assert.match(g, /M104 S0/);
  assert.ok(count(r, 'outer') > 0 && count(r, 'inner') > 0 && count(r, 'skin') > 0 && count(r, 'infill') > 0 && count(r, 'skirt') > 0);
  assert.equal(count(r, 'support'), 0);
  // Extrusion only ever goes forward, apart from retractions.
  assert.ok(r.stats.filament > 100 && r.stats.grams > 0.3 && r.stats.time > 60);
  // Nothing outside the bed.
  for (const m of g.matchAll(/ X([\d.-]+) Y([\d.-]+)/g)) assert.ok(+m[1] >= 0 && +m[1] <= 100 && +m[2] >= 0 && +m[2] <= 100, m[0]);
});

test('supports go under an overhang, and only from the bed when asked', () => {
  // A table: a 50 × 50 top on a 30 × 30 block.
  const table = [box(30, 30, 10), box(50, 50, 2, -10, -10, 10)];
  const none = slice(table, opts({ flat: false }));
  assert.equal(count(none, 'support'), 0);
  const sup = slice(table, opts({ flat: false, support: 'everywhere' }));
  assert.ok(count(sup, 'support') > 0);
  // No support in the top plate's layers.
  const plate = sup.preview.filter((l) => l.z > 10.1);
  assert.equal(plate.reduce((n, l) => n + l.kinds.filter((k) => k === 4).length, 0), 0);
  // A shelf over a lower step: "from the bed" skips what would stand on the part.
  const step = [box(40, 20, 4), box(20, 20, 14, 0, 0, 4), box(40, 20, 2, 0, 0, 18)];
  const every = slice(step, opts({ flat: false, support: 'everywhere' }));
  const bed = slice(step, opts({ flat: false, support: 'bed' }));
  assert.ok(count(every, 'support') > 0);
  assert.ok(count(bed, 'support') < count(every, 'support'));
});

test('too big for the Cadet: a clear message', () => {
  assert.throws(() => slice([box(150, 20, 10)], opts()), /passen 98 × 98 × 105 mm/);
  assert.doesNotThrow(() => slice([box(150, 20, 10)], opts({ scale: 50 })));
});

test('a sphere gets supports under its underside, joined into one area', async () => {
  const wasm = await Module();
  wasm.setup();
  const m = wasm.Manifold.sphere(10, 64).getMesh();
  const pos = Array.from(m.vertProperties).filter((_, i) => i % m.numProp < 3);
  const r = slice([{ pos, tri: Array.from(m.triVerts) }], opts({ support: 'everywhere' }));
  const per = r.preview.map((l) => l.kinds.filter((k) => k === 4).length);
  assert.ok(per.slice(0, 5).every((n) => n > 0), per.slice(0, 12).join(','));
  assert.ok(per.slice(20).every((n) => n === 0));
  assert.ok(/^[\x09\x0a\x20-\x7e]*$/.test(r.gcode), 'G-code is plain ASCII');
});

test('a raft goes under the part, and the part is lifted above it with a gap', () => {
  const plain = slice([box(20, 20, 4)], opts());
  const r = slice([box(20, 20, 4)], opts({ adhesion: 'raft' }));
  assert.equal(r.stats.layers, plain.stats.layers + 4);
  const zs = [...r.gcode.matchAll(/^G0 F\d+ Z([\d.]+)$/gm)].map((m) => +m[1]);
  assert.deepEqual(zs.slice(0, 5), [0.3, 0.55, 0.75, 0.95, 1.4]);
  // The raft is wider than the part (3 mm all round) and stays on the bed.
  const base = r.preview[0];
  const xs = [...base.segs].filter((_, i) => i % 2 === 0);
  assert.ok(Math.min(...xs) < 38 && Math.max(...xs) > 62);
  assert.ok(base.kinds.every((k) => k === KINDS.indexOf('skirt')));
  // The fan waits for the part's second layer.
  const fanAt = r.gcode.indexOf('M106'), partLayer1 = r.gcode.indexOf(';LAYER:5\n');
  assert.ok(fanAt > partLayer1 && partLayer1 > 0);
  assert.ok(r.stats.filament > plain.stats.filament);
  // Too tall with the raft, though it would fit without.
  assert.throws(() => slice([box(20, 20, 104.5)], opts({ adhesion: 'raft', flat: false })), /mit Raft/);
  slice([box(20, 20, 104.5)], opts({ flat: false }));
});
