// A stored table can only carry what the app itself sets: styles and sizes end up in the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromData, toData } from '../../tables/js/store.js';

const EVIL = '"><img src=x onerror=y>';
test('styles, widths and chart sizes from a prepared table are dropped, real ones stay', () => {
  const wb = fromData({ sheets: [{ name: 'A', cells: [['0,0', { r: 'x', s: { align: EVIL, color: EVIL, b: true } }], ['1,0', { r: 'y', s: { align: 'right', fill: '#ffcc00' } }]],
    widths: [[0, EVIL], [1, 120], [EVIL, 50]], charts: [{ id: 1, ref: 'A1:B2', x: 1, y: 1, w: EVIL, h: 1 }, { id: 2, ref: 'A1:B2', x: 1, y: 1, w: 300, h: 200 }] }] });
  const s = wb.sheets[0];
  assert.deepEqual(s.cells.get('0,0').style, { b: true });
  assert.deepEqual(s.cells.get('1,0').style, { align: 'right', fill: '#ffcc00' });
  assert.deepEqual([...s.colWidths], [[1, 120]]);
  assert.deepEqual(s.charts.map((c) => c.id), [2]);
  assert.doesNotMatch(JSON.stringify(toData(wb)), /onerror/);
});
