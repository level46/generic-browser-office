import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from '../../models/vendor/manifold.js';
import { parseLength, parseLengths, formatLength, formatArea, parseAngle } from '../../models/js/units.js';
import { quat, mat4, applyMat4, invertMat4, mulMat4, newModel, makeObject, cloneObjects, worldMatrix, polyArea } from '../../models/js/model.js';
import { wallOutline, placeOpening, roofShape, projectOnPath } from '../../models/js/arch.js';
import { setManifold, evaluate, planAt, exportParts, objectStats } from '../../models/js/geom.js';
import { faceRegion, featureEdges } from '../../models/js/faces.js';
import { checkModel } from '../../shared/checks.js';

const wasm = await Module();
wasm.setup();
setManifold(wasm);
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('lengths as people type them', () => {
  assert.equal(parseLength('240', 'mm'), 240);
  assert.equal(parseLength('2,4', 'm'), 2400);
  assert.equal(parseLength('30cm', 'mm'), 300);
  assert.equal(parseLength('1,5 m', 'mm'), 1500);
  assert.equal(parseLength('240+12', 'mm'), 252);
  assert.equal(parseLength('3*600', 'mm'), 1800);
  assert.equal(parseLength('2m-10cm', 'mm'), 1900);
  assert.equal(parseLength('-5', 'cm'), -50);
  assert.ok(Number.isNaN(parseLength('abc', 'mm')));
  assert.deepEqual(parseLengths('120;80', 'mm'), [120, 80]);
  assert.deepEqual(parseLengths('4 x 3', 'm'), [4000, 3000]);
  assert.equal(parseAngle('22,5°'), 22.5);
  assert.equal(formatLength(2400, 'm'), '2,4 m');
  assert.equal(formatLength(12.5, 'mm'), '12,5 mm');
  assert.equal(formatLength(-0.01, 'mm'), '0 mm');
  assert.equal(formatArea(12.345e6, 'm'), '12,35 m²');
});

test('rotations and matrices', () => {
  const q = quat.fromEuler([30, -20, 75]);
  const e = quat.toEuler(q);
  [30, -20, 75].forEach((v, i) => near(e[i], v, 1e-3));
  const p = quat.rotate(quat.axisAngle([0, 0, 1], 90), [1, 0, 0]);
  near(p[0], 0); near(p[1], 1);
  const m = mat4([10, 20, 30], quat.axisAngle([0, 0, 1], 90), [2, 2, 2]);
  const r = applyMat4(m, [1, 0, 0]);
  near(r[0], 10); near(r[1], 22); near(r[2], 30);
  const back = applyMat4(invertMat4(m), r);
  near(back[0], 1); near(back[1], 0); near(back[2], 0);
  // A basis made from a face keeps right-handedness.
  const fb = quat.fromBasis([0, 1, 0], [0, 0, 1], [1, 0, 0]);
  const z = quat.rotate(fb, [0, 0, 1]);
  near(z[0], 1); near(z[1], 0); near(z[2], 0);
});

test('walls, openings and roofs', () => {
  // A closed 4 m × 3 m wall loop, 24 cm thick: the ring around the centre line.
  const out = wallOutline([[0, 0], [4000, 0], [4000, 3000], [0, 3000]], 240, true);
  assert.equal(out.length, 2);
  near(polyArea(out[0]), 4240 * 3240);
  near(polyArea(out[1]), -3760 * 2760);
  const open = wallOutline([[0, 0], [1000, 0]], 200, false);
  near(polyArea(open[0]), 1000 * 200);
  const p = placeOpening([[0, 0], [4000, 0], [4000, 3000]], false, { at: 1000, w: 1000 });
  assert.deepEqual(p.center, [1500, 0]);
  const corner = placeOpening([[0, 0], [4000, 0], [4000, 3000]], false, { at: 3800, w: 1000 });
  // Its middle lies past the corner: it moves onto the second wall, clear of the corner.
  assert.equal(corner.seg, 1);
  assert.deepEqual(corner.center, [4000, 500]);
  near(projectOnPath([[0, 0], [4000, 0], [4000, 3000]], false, [4100, 1000]).at, 5000);
  assert.ok(roofShape({ w: 8000, d: 6000, style: 'gable', pitch: 45 }).prism);
  assert.equal(roofShape({ w: 6000, d: 6000, style: 'hip', pitch: 45 }).hull.length, 6);
});

test('solids: cuts reach their own group, every triangle knows its object', () => {
  const model = newModel('mech');
  const box = makeObject('box', { size: [40, 30, 20] });
  const hole = makeObject('cyl', { r: 5, h: 30, pos: [20, 15, -5], op: 'cut' });
  model.objects.push(box, hole);
  const r = evaluate(model);
  near(r.volume, 40 * 30 * 20 - Math.PI * 25 * 20, 40);
  assert.deepEqual(new Set(r.ids), new Set([box.id, hole.id]));
  const holeTris = [...r.solid.owner].filter((k) => r.ids[k] === hole.id).length;
  assert.ok(holeTris > 10, 'the hole’s inside belongs to the hole');
  assert.equal(r.ghosts.length, 1);

  // In a group, the cut no longer reaches the box outside it.
  const g = makeObject('group');
  hole.parent = g.id;
  const plug = makeObject('box', { size: [1, 1, 1], pos: [100, 0, 0], parent: g.id });
  model.objects.push(g, plug);
  near(evaluate(model).volume, 40 * 30 * 20 + 1, 1e-3);

  // A group moves what is inside it.
  g.pos = [0, 0, 50];
  const wm = worldMatrix(model, plug.id);
  assert.deepEqual(applyMat4(wm, [0, 0, 0]), [100, 0, 50]);
});

test('rounded and hollow boxes for cases', () => {
  const model = newModel('mech');
  const caseBox = makeObject('box', { size: [60, 40, 20], corner: 4, shell: { t: 2, open: 'top' } });
  model.objects.push(caseBox);
  const r = evaluate(model);
  const outer = 60 * 40 * 20 - (4 - Math.PI) * 16 * 20;
  const inner = 56 * 36 * 18 - (4 - Math.PI) * 4 * 18;
  near(r.volume, outer - inner, 60);
  const stats = objectStats(model, caseBox.id);
  near(stats.volume, r.volume, 1);
});

test('faces: the top of a box is one rectangle', () => {
  const model = newModel('mech');
  model.objects.push(makeObject('box', { size: [40, 30, 20] }));
  const r = evaluate(model);
  const { pos, tri } = r.solid;
  // Find a triangle facing up.
  let top = -1;
  for (let t = 0; t < tri.length / 3; t++) {
    const zs = [0, 1, 2].map((k) => pos[tri[t * 3 + k] * 3 + 2]);
    if (zs.every((z) => Math.abs(z - 20) < 1e-6)) { top = t; break; }
  }
  const f = faceRegion(r.solid, top);
  assert.deepEqual(f.normal.map((x) => Math.round(x)), [0, 0, 1]);
  assert.equal(f.loops.length, 1);
  assert.equal(f.loops[0].length, 4);
  near(f.area, 1200, 1e-6);
  assert.equal(featureEdges(r.solid).length / 6, 12);
});

test('floor plan slices and printable parts', () => {
  const model = newModel('arch');
  model.objects.push(makeObject('wall', { path: [[0, 0], [4000, 0], [4000, 3000], [0, 3000]], closed: true, t: 240, h: 2500, openings: [{ id: 'd1', at: 1000, w: 900, h: 2100, sill: 0, kind: 'door' }] }));
  const plan = planAt(model, 1000, 0);
  const area = plan.cut.reduce((s, p) => s + polyArea(p), 0);
  near(area, 4240 * 3240 - 3760 * 2760 - 900 * 240, 5);
  const m2 = newModel('mech');
  const a = makeObject('box', { size: [10, 10, 10] }), b = makeObject('box', { size: [10, 10, 10], pos: [30, 0, 0] });
  m2.objects.push(a, b, makeObject('cyl', { r: 2, h: 20, pos: [5, 5, -5], op: 'cut' }));
  const parts = exportParts(m2);
  assert.equal(parts.length, 2);
});

test('copies get new ids, also inside groups', () => {
  const model = newModel('mech');
  const g = makeObject('group');
  const k = makeObject('box', { parent: g.id });
  model.objects.push(g, k);
  const copies = cloneObjects(model, [g.id]);
  assert.equal(copies.length, 2);
  assert.notEqual(copies[0].id, g.id);
  assert.equal(copies[1].parent, copies[0].id);
});

test('the check accepts what the app writes and refuses nonsense', () => {
  const model = newModel('arch');
  model.objects.push(makeObject('wall', { openings: [{ id: 'w1', at: 0, w: 1000, h: 1200, sill: 900, kind: 'window' }] }), makeObject('roof'), makeObject('room'));
  checkModel(model);
  assert.throws(() => checkModel({ ...model, unit: 'ft' }));
  assert.throws(() => checkModel({ ...model, objects: [{ ...model.objects[0], pos: [0, 0] }] }));
  assert.throws(() => checkModel({ ...model, objects: [{ ...model.objects[0], parent: 'nope' }] }));
  assert.throws(() => checkModel({ ...model, objects: [makeObject('mesh', { src: 'https://evil.example/x' })] }));
});
