import { describe, expect, it } from './expect.js';
import { Workbook } from '../../tables/js/engine/workbook.js';
import { readFile } from '../../tables/js/io.js';
import { excelFormula, writeXlsx } from '../../tables/js/xlsx.js';
import { fromData, toData } from '../../tables/js/store.js';
import { seriesFor } from '../../tables/js/features/fill.js';
import { readZip } from '../../tables/js/zip.js';

function sample() {
  const wb = new Workbook(['Liste']);
  const s = wb.sheets[0];
  const put = (r, c, cell) => wb.setCell(0, r, c, cell);
  put(0, 0, { raw: 'Was' });
  put(0, 1, { raw: 'Betrag' });
  put(1, 0, { raw: 'Obst', note: 'vom Markt' });
  put(1, 1, { raw: '12' });
  put(2, 0, { raw: 'Brot' });
  put(2, 1, { raw: '5' });
  put(0, 3, { raw: 'Ein langer Text', style: { wrap: true, va: 'top' } });
  put(4, 0, { raw: '=SORT(UNIQUE(A2:A3))' });
  put(6, 0, { raw: '=XLOOKUP("Brot",A2:A3,B2:B3)' });
  s.merges = [{ r1: 0, c1: 3, r2: 1, c2: 4 }];
  s.freeze = { r: 1, c: 0 };
  s.hiddenRows = new Set([9]);
  s.hiddenCols = new Set([6]);
  s.groups = [{ axis: 'row', start: 10, end: 12, collapsed: false }];
  s.dv = [{ ref: 'A2:A20', list: ['Obst', 'Brot', 'Käse'] }, { ref: 'C2:C20', src: 'Liste!A2:A3' }];
  s.filter = { ref: 'A1:B1', hide: {} };
  s.cf = [
    { ref: 'B2:B20', kind: 'gt', v1: '10', style: { fill: '#ffc7ce', color: '#9c0006' } },
    { ref: 'B2:B20', kind: 'formula', v1: '=$A2="Brot"', style: { b: true } },
    { ref: 'B2:B20', kind: 'scale', colors: ['#f8696b', '#ffeb84', '#63be7b'] },
    { ref: 'A2:A20', kind: 'dup', style: { fill: '#ffeb9c' } },
  ];
  s.charts = [{ id: 1, type: 'col', ref: 'A1:B3', x: 10, y: 10, w: 400, h: 260 }];
  return wb;
}

describe('sheet settings', () => {
  it('survive saving', () => {
    const back = fromData(JSON.parse(JSON.stringify(toData(sample()))));
    const s = back.sheets[0];
    expect(s.merges).toEqual([{ r1: 0, c1: 3, r2: 1, c2: 4 }]);
    expect(s.freeze).toEqual({ r: 1, c: 0 });
    expect([...s.hiddenRows]).toEqual([9]);
    expect(s.dv.length).toBe(2);
    expect(s.cf.length).toBe(4);
    expect(s.charts[0].ref).toBe('A1:B3');
    expect(s.get(1, 0).note).toBe('vom Markt');
  });

  it('follow inserted rows', () => {
    const wb = sample();
    wb.insertOrDelete(0, 'row', 1, 2);
    const s = wb.sheets[0];
    expect(s.merges).toEqual([{ r1: 0, c1: 3, r2: 3, c2: 4 }]);
    expect([...s.hiddenRows]).toEqual([11]);
    expect(s.groups[0]).toMatchObject({ start: 12, end: 14 });
    expect(s.dv[0].ref).toBe('A4:A22');
    expect(s.cf[0].ref).toBe('B4:B22');
    expect(s.filter.ref).toBe('A1:B1');
    expect(s.charts[0].ref).toBe('A1:B5');
    expect(s.freeze).toEqual({ r: 1, c: 0 });
  });
});

describe('xlsx with the new features', () => {
  it('writes newer functions with their prefixes', () => {
    expect(excelFormula('=SORT(UNIQUE(A1:A3))+XLOOKUP("SORT(",B1:B3,C1:C3)')).toBe('_xlfn._xlws.SORT(_xlfn.UNIQUE(A1:A3))+_xlfn.XLOOKUP("SORT(",B1:B3,C1:C3)');
  });

  it('round-trips merges, panes, hidden rows, lists, filters, formats, notes and arrays', async () => {
    const buf = await writeXlsx(sample());
    const files = await readZip(buf);
    const sheetXml = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
    expect(/<f t="array" ref="A5:A6">_xlfn._xlws.SORT/.test(sheetXml)).toBe(true);
    expect(files.has('xl/comments1.xml')).toBe(true);

    const back = await readFile(new File([buf], 'x.xlsx'));
    const s = back.sheets[0];
    expect(s.merges).toEqual([{ r1: 0, c1: 3, r2: 1, c2: 4 }]);
    expect(s.freeze).toEqual({ r: 1, c: 0 });
    expect(s.hiddenRows.has(9)).toBe(true);
    expect(s.hiddenCols.has(6)).toBe(true);
    expect(s.groups).toEqual([{ axis: 'row', start: 10, end: 12, collapsed: false }]);
    expect(s.dv).toEqual([{ ref: 'A2:A20', list: ['Obst', 'Brot', 'Käse'] }, { ref: 'C2:C20', src: 'Liste!A2:A3' }]);
    expect(s.filter).toEqual({ ref: 'A1:B1', hide: {} });
    expect(s.cf.map((r) => r.kind)).toEqual(['gt', 'formula', 'scale', 'dup']);
    expect(s.cf[0]).toEqual({ ref: 'B2:B20', kind: 'gt', v1: '10', style: { fill: '#ffc7ce', color: '#9c0006' } });
    expect(s.cf[1].v1).toBe('=$A2="Brot"');
    expect(s.get(1, 0).note).toBe('vom Markt');
    expect(s.get(0, 3).style).toEqual({ va: 'top', wrap: true });
    // The array formula spills again; its other cells were not kept as values.
    expect(s.get(5, 0)).toBeUndefined();
    expect([back.getValue(0, 4, 0), back.getValue(0, 5, 0)]).toEqual(['Brot', 'Obst']);
    expect(back.getValue(0, 6, 0)).toBe(5);
  });
});

describe('fill series', () => {
  const src = (...vals) => vals.map((v) => ({ cell: { raw: String(v) }, value: v }));
  it('continues numbers, names and numbered text', () => {
    expect(seriesFor(src(1, 3), 3)).toEqual(['5', '7', '9']);
    expect(seriesFor(src(7), 2)).toEqual(['7', '7']);
    expect(seriesFor(src('Mo'), 3)).toEqual(['Di', 'Mi', 'Do']);
    expect(seriesFor(src('Januar', 'März'), 2)).toEqual(['Mai', 'Juli']);
    expect(seriesFor(src('Woche 1'), 2)).toEqual(['Woche 2', 'Woche 3']);
    expect(seriesFor(src('Raum 09'), 1)).toEqual(['Raum 10']);
    expect(seriesFor(src('Hallo', 'Welt'), 2)).toBe(null);
  });
  it('continues dates by days or months', () => {
    const d = (v) => ({ cell: { raw: String(v), fmt: 'dd\\.mm\\.yyyy' }, value: v });
    expect(seriesFor([d(46000)], 2)).toEqual(['46001', '46002']);
    // 31.01.2026 and 28.02.2026 are not the same day: plain day steps
    expect(seriesFor([d(46053), d(46081)], 1)).toEqual(['46109']);
    // 15.01.2026, 15.02.2026 → 15.03.2026
    expect(seriesFor([d(46037), d(46068)], 1)).toEqual(['46096']);
  });
});
