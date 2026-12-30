import { describe, expect, it } from './expect.js';
import { Workbook, Sheet } from '../../tables/js/engine/workbook.js';
import { readFile, formatValue, toCsv } from '../../tables/js/io.js';
import { writeXlsx, fromExcelStyle } from '../../tables/js/xlsx.js';

describe('xlsx round trip', () => {
  it('keeps values, formulas, formats and sheets', async () => {
    const wb = new Workbook(['Data', 'Other Sheet']);
    wb.setCell(0, 0, 0, { raw: '2' });
    wb.setCell(0, 1, 0, { raw: '3.5', fmt: '0.00' });
    wb.setCell(0, 2, 0, { raw: '=SUM(A1:A2)' });
    wb.setCell(0, 0, 1, { raw: "'007" });
    wb.setCell(1, 0, 0, { raw: '=Data!A3*2' });
    wb.sheets[0].colWidths.set(0, 150);

    wb.setCell(0, 3, 0, { raw: 'Titel', style: { b: true, i: true, u: true, color: '#c00000', fill: '#fff2cc', align: 'center', border: { b: '#000000', t: '#0070c0' } } });
    wb.setCell(0, 4, 0, { raw: '', style: { fill: '#ddebf7' } }); // formatting only
    wb.setCell(0, 5, 0, { raw: '1', xs: { font: { name: 'Arial', size: 14 } }, style: { b: true } });

    const buf = await writeXlsx(wb);
    const back = await readFile(new File([buf], 'x.xlsx'));

    expect(back.sheets.map((s) => s.name)).toEqual(['Data', 'Other Sheet']);
    expect(back.sheets[0].get(2, 0)?.raw).toBe('=SUM(A1:A2)');
    expect(back.getValue(0, 2, 0)).toBe(5.5);
    expect(back.getValue(1, 0, 0)).toBe(11);
    expect(back.getValue(0, 0, 1)).toBe('007');
    expect(back.sheets[0].get(1, 0)?.fmt).toBe('0.00');
    expect(Math.abs((back.sheets[0].colWidths.get(0) ?? 0) - 150)).toBeLessThan(8);
    expect(back.sheets[0].get(3, 0)?.style).toEqual({ b: true, i: true, u: true, color: '#c00000', fill: '#fff2cc', align: 'center', border: { t: '#0070c0', b: '#000000' } });
    expect(back.sheets[0].get(4, 0)?.style).toEqual({ fill: '#ddebf7' });
    // Font name and size from an older import now become regular style.
    expect(back.sheets[0].get(5, 0)?.style).toEqual({ b: true, font: 'Arial', sz: 14 });
  });

  it('keeps font name and size', async () => {
    const wb = new Workbook(['A']);
    wb.setCell(0, 0, 0, { raw: 'Groß', style: { font: 'Georgia', sz: 18 } });
    wb.setCell(0, 1, 0, { raw: 'Klein', style: { sz: 9 } });
    wb.setCell(0, 2, 0, { raw: 'Nur Schrift', style: { font: 'Courier New', b: true } });
    const back = await readFile(new File([await writeXlsx(wb)], 'x.xlsx'));
    expect(back.sheets[0].get(0, 0)?.style).toEqual({ font: 'Georgia', sz: 18 });
    expect(back.sheets[0].get(1, 0)?.style).toEqual({ sz: 9 });
    expect(back.sheets[0].get(2, 0)?.style).toEqual({ b: true, font: 'Courier New' });
  });

  it("leaves Excel's default font out of the style", () => {
    expect(fromExcelStyle({ font: { name: 'Calibri', size: 11, scheme: 'minor' } }).style).toBeUndefined();
    expect(fromExcelStyle({ font: { name: 'Calibri', size: 14, scheme: 'minor', bold: true } }).style).toEqual({ b: true, sz: 14 });
  });

  it('formats numbers', () => {
    expect(formatValue(1234.5, '#,##0.00')).toBe('1.234,50');
    expect(formatValue(1234.5, '#,##0.00 "€"')).toBe('1.234,50 €');
    expect(formatValue(0.125, '0.0%')).toBe('12,5%');
    expect(formatValue(46022, 'dd.mm.yyyy')).toBe('31.12.2025');
    expect(formatValue(0.1 + 0.2)).toBe('0,3');
    expect(formatValue(true)).toBe('WAHR');
  });

  it('reads and writes German CSV', async () => {
    const csv = 'Artikel;Preis;Menge\r\nÄpfel;1,20;3\r\n"Birnen; groß";1.234,5;2\r\n';
    const wb = await readFile(new File([csv], 'Einkauf.csv'));
    expect(wb.sheets[0].name).toBe('Einkauf');
    expect(wb.getValue(0, 1, 1)).toBe(1.2);
    expect(wb.getValue(0, 2, 0)).toBe('Birnen; groß');
    expect(wb.getValue(0, 2, 1)).toBe(1234.5);
    expect(toCsv(wb, 0).split('\r\n')[2]).toBe('"Birnen; groß";1234,5;2');
  });

  it('converts theme colors and treats automatic text color as none', () => {
    expect(fromExcelStyle({ font: { color: { theme: 1 } } }).style).toBeUndefined();
    expect(fromExcelStyle({ fill: { type: 'pattern', pattern: 'solid', fgColor: { theme: 4 } } }).style).toEqual({ fill: '#4472c4' });
    const tinted = fromExcelStyle({ fill: { type: 'pattern', pattern: 'solid', fgColor: { theme: 4, tint: 0.8 }  } }).style?.fill;
    expect(tinted).toBe('#dae3f3'); // Excel's "Blue, Accent 1, Lighter 80%"
  });
});
