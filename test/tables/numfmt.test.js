import { describe, expect, it } from './expect.js';
import { formatNumber, isDateFormat } from '../../tables/js/numfmt.js';

describe('number formats', () => {
  it('formats numbers the German way', () => {
    expect(formatNumber('#,##0.00', 1234.5)).toBe('1.234,50');
    expect(formatNumber('0', 2.5)).toBe('3');
    expect(formatNumber('000', 7)).toBe('007');
    expect(formatNumber('#.##', 1.5)).toBe('1,5');
    expect(formatNumber('#,##0,', 1234567)).toBe('1.235');
    expect(formatNumber('0.00E+00', 12345)).toBe('1,23E+04');
    expect(formatNumber('0.00', -3)).toBe('-3,00');
    expect(formatNumber('#,##0', -0.2)).toBe('0');
  });

  it('handles currency, percent and sections', () => {
    expect(formatNumber('"$"#,##0.00', 1234)).toBe('$1.234,00');
    expect(formatNumber('[$€-407] #,##0.00', 3)).toBe('€ 3,00');
    expect(formatNumber('0%', 0.5)).toBe('50%');
    expect(formatNumber('#,##0.00 €;-#,##0.00 €', -1234.5)).toBe('-1.234,50 €');
    expect(formatNumber('#,##0.00;[Red]-#,##0.00', -5)).toBe('-5,00');
    const accounting = '_-* #,##0.00 €_-;-* #,##0.00 €_-;_-* "-"?? €_-;_-@_-';
    expect(formatNumber(accounting, 1234.5)).toBe(' 1.234,50 € ');
    expect(formatNumber(accounting, 0)).toBe(' -   € ');
  });

  it('formats dates and times', () => {
    expect(formatNumber('dd\\.mm\\.yyyy', 46022)).toBe('31.12.2025');
    expect(formatNumber('yyyy-mm-dd', 46022)).toBe('2025-12-31');
    expect(formatNumber('d. mmmm yyyy', 46022)).toBe('31. Dezember 2025');
    expect(formatNumber('dddd', 46022)).toBe('Mittwoch');
    expect(formatNumber('hh:mm', 0.5729166)).toBe('13:45');
    expect(formatNumber('mm:ss', 0.000694444)).toBe('01:00');
    expect(formatNumber('[h]:mm', 1.5)).toBe('36:00');
    expect(formatNumber('h:mm AM/PM', 0.75)).toBe('6:00 PM');
    expect(isDateFormat('dd.mm.yyyy')).toBe(true);
    expect(isDateFormat('#,##0.00 "€"')).toBe(false);
  });

  it('leaves what it cannot show to General', () => {
    expect(formatNumber('General', 5)).toBe(null);
    expect(formatNumber('@', 5)).toBe(null);
    expect(formatNumber('0.0', 1e25)).toBe(null);
  });
});
