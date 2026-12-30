import { describe, expect, it } from './expect.js';
import { Workbook } from '../../tables/js/engine/workbook.js';
import { adjustRefs, moveRefs } from '../../tables/js/engine/formula.js';

const own = (s) => s === undefined;

describe('adjustRefs', () => {
  it('shifts refs on insert', () => {
    expect(adjustRefs('=A1+A3+$A$5', own, 'row', 2, 2)).toBe('=A1+A5+$A$7');
    expect(adjustRefs('=SUM(A1:A5)', own, 'row', 2, 1)).toBe('=SUM(A1:A6)'); // grows
    expect(adjustRefs('=SUM(A1:A5)', own, 'row', 5, 1)).toBe('=SUM(A1:A5)'); // after the end
    expect(adjustRefs('=SUM(B:B)+C1', own, 'col', 1, 1)).toBe('=SUM(C:C)+D1');
    expect(adjustRefs('=SUM(B:B)', own, 'row', 0, 3)).toBe('=SUM(B:B)');
    expect(adjustRefs('=Other!A3', own, 'row', 0, 1)).toBe('=Other!A3'); // other sheet untouched
  });

  it('shrinks or invalidates refs on delete', () => {
    expect(adjustRefs('=A2+A5', own, 'row', 1, -1)).toBe('=#REF!+A4');
    expect(adjustRefs('=SUM(A1:A5)', own, 'row', 1, -2)).toBe('=SUM(A1:A3)');
    expect(adjustRefs('=SUM(A2:A3)', own, 'row', 1, -2)).toBe('=SUM(#REF!)');
    expect(adjustRefs('=SUM(A3:A6)', own, 'row', 1, -3)).toBe('=SUM(A2:A3)'); // start deleted
    expect(adjustRefs('=SUM(C1:E1)', own, 'col', 3, -5)).toBe('=SUM(C1:C1)');
  });
});

describe('Workbook.insertOrDelete', () => {
  it('moves cells and updates formulas across sheets', () => {
    const wb = new Workbook(['Data', 'Summary']);
    ['1', '2', '3'].forEach((v, r) => wb.setCell(0, r, 0, { raw: v }));
    wb.setCell(0, 3, 0, { raw: '=SUM(A1:A3)' });
    wb.setCell(1, 0, 0, { raw: '=Data!A4*10' });

    wb.insertOrDelete(0, 'row', 1, 1); // insert one row above row 2
    expect(wb.sheets[0].get(4, 0)?.raw).toBe('=SUM(A1:A4)');
    expect(wb.sheets[1].get(0, 0)?.raw).toBe('=Data!A5*10');
    wb.setCell(0, 1, 0, { raw: '10' });
    expect(wb.getValue(1, 0, 0)).toBe(160);

    const snap = wb.snapshot();
    wb.insertOrDelete(0, 'row', 0, -2); // delete rows 1-2
    expect(wb.sheets[0].get(2, 0)?.raw).toBe('=SUM(A1:A2)');
    expect(wb.getValue(0, 2, 0)).toBe(5);
    expect(wb.getValue(1, 0, 0)).toBe(50);

    wb.restore(snap);
    expect(wb.getValue(1, 0, 0)).toBe(160);
  });

  it('shifts column widths', () => {
    const wb = new Workbook();
    wb.sheets[0].colWidths.set(2, 200);
    wb.insertOrDelete(0, 'col', 0, 1);
    expect(wb.sheets[0].colWidths.get(3)).toBe(200);
    wb.insertOrDelete(0, 'col', 3, -1);
    expect(wb.sheets[0].colWidths.size).toBe(0);
  });
});

describe('moveRefs', () => {
  const colD = { r1: 0, r2: Infinity, c1: 3, c2: 3 }; // whole column D, moved 2 to the right (to F)
  it('moves refs that lie inside the moved block, absolute ones too', () => {
    expect(moveRefs('=SUM(D2:D3)', own, colD, 0, 2)).toBe('=SUM(F2:F3)');
    expect(moveRefs('=$D$1*2', own, colD, 0, 2)).toBe('=$F$1*2');
    expect(moveRefs('=SUM(D:D)', own, colD, 0, 2)).toBe('=SUM(F:F)');
  });
  it('leaves refs outside or only partly inside the block alone', () => {
    expect(moveRefs('=B2+D2', own, colD, 0, 2)).toBe('=B2+F2');
    expect(moveRefs('=SUM(C1:D1)', own, colD, 0, 2)).toBe('=SUM(C1:D1)');
    expect(moveRefs('=Other!D1', own, colD, 0, 2)).toBe('=Other!D1');
    expect(moveRefs('=SUM(A1:A9)', own, { r1: 1, r2: 3, c1: 0, c2: 0 }, 5, 0)).toBe('=SUM(A1:A9)');
    expect(moveRefs('=A2*A3', own, { r1: 1, r2: 3, c1: 0, c2: 0 }, 5, 1)).toBe('=B7*B8');
  });
});

describe('snapshot', () => {
  it('still restores the right sheets after a sheet was inserted before them', () => {
    const wb = new Workbook(['A', 'B']);
    wb.setCell(1, 0, 0, { raw: 'alt' });
    const snap = wb.snapshot();
    wb.setCell(1, 0, 0, { raw: 'neu' });
    wb.sheets.splice(1, 0, new Workbook(['Kopie']).sheets[0]); // a copy of A goes in between
    wb.setCell(1, 0, 0, { raw: 'in der Kopie' });
    wb.restore(snap);
    expect(wb.sheets[2].get(0, 0).raw).toBe('alt');
    expect(wb.sheets[1].get(0, 0).raw).toBe('in der Kopie');
  });
});
