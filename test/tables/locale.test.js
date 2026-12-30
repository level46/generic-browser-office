import { afterAll, beforeAll, describe, expect, it } from './expect.js';
import { delocalizeFormula, fromInput, localizeFormula, toEditText } from '../../tables/js/locale.js';
import { Workbook } from '../../tables/js/engine/workbook.js';
import { locale } from '../../tables/js/engine/formula.js';

describe('German formulas', () => {
  it('translates to German for display', () => {
    expect(localizeFormula('=SUM(A1:A3,2.5)')).toBe('=SUMME(A1:A3;2,5)');
    expect(localizeFormula('=IF(A1>1,TRUE,"a,b")')).toBe('=WENN(A1>1;WAHR;"a,b")');
    expect(localizeFormula("='Mein Blatt'!A1*1.5")).toBe("='Mein Blatt'!A1*1,5");
    expect(localizeFormula('=XIRR(A1:A3,B1:B3)')).toBe('=XIRR(A1:A3;B1:B3)');
  });

  it('translates German input back to canonical', () => {
    expect(delocalizeFormula('=summe(a1:a3;2,5)')).toBe('=SUM(a1:a3,2.5)');
    expect(delocalizeFormula('=ZÄHLENWENN(A1:A9;">2,5")')).toBe('=COUNTIF(A1:A9,">2,5")');
    expect(delocalizeFormula('=WENN(A1;WAHR;FALSCH)')).toBe('=IF(A1,TRUE,FALSE)');
    expect(delocalizeFormula('=SUM(A1,5)')).toBe('=SUM(A1,5)'); // English style still works
    expect(delocalizeFormula("='Ä;b'!A1+Übersicht!B2")).toBe("='Ä;b'!A1+Übersicht!B2");
  });

  it('converts plain input', () => {
    expect(fromInput('1,5')).toBe('1.5');
    expect(fromInput('1.234,56')).toBe('1234.56');
    expect(fromInput('12,5%')).toBe('12.5%');
    expect(fromInput('1.5')).toBe("'1.5"); // not a German number: kept as text
    expect(fromInput('wahr')).toBe('TRUE');
    expect(fromInput('Hallo, Welt')).toBe('Hallo, Welt');
    expect(toEditText('1234.56')).toBe('1234,56');
    expect(toEditText('TRUE')).toBe('WAHR');
  });
});

describe('engine with comma decimals', () => {
  beforeAll(() => void (locale.decimal = ','));
  afterAll(() => void (locale.decimal = '.'));

  it('uses commas when numbers become text and back', () => {
    const wb = new Workbook();
    wb.setCell(0, 0, 0, { raw: '="Preis: "&1.5' });
    wb.setCell(0, 1, 0, { raw: '="1,5"*2' });
    wb.setCell(0, 2, 0, { raw: '3.5' });
    wb.setCell(0, 3, 0, { raw: '=COUNTIF(A3,">2,5")' });
    expect(wb.getValue(0, 0, 0)).toBe('Preis: 1,5');
    expect(wb.getValue(0, 1, 0)).toBe(3);
    expect(wb.getValue(0, 3, 0)).toBe(1);
  });
});
