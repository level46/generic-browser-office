import { describe, expect, it } from './expect.js';
import { Workbook } from '../../tables/js/engine/workbook.js';
import { shiftFormula, FError } from '../../tables/js/engine/formula.js';

function wb(cells, extra) {
  const names = ['Sheet1', ...Object.keys(extra ?? {})];
  const w = new Workbook(names);
  const put = (si, data) => {
    for (const [a, raw] of Object.entries(data)) {
      const m = /^([A-Z]+)(\d+)$/.exec(a);
      const c = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      w.setCell(si, Number(m[2]) - 1, c, { raw });
    }
  };
  put(0, cells);
  Object.values(extra ?? {}).forEach((d, i) => put(i + 1, d));
  return w;
}

const val = (w, r, c) => {
  const v = w.getValue(0, r, c);
  return v instanceof FError ? v.code : v;
};

describe('formulas', () => {
  it('does arithmetic with precedence', () => {
    const w = wb({ A1: '=1+2*3', B1: '=(1+2)*3', C1: '=-2^2', D1: '=2^3^2', E1: '=50%*10', F1: '=10/4' });
    expect([0, 1, 2, 3, 4, 5].map((c) => val(w, 0, c))).toEqual([7, 9, 4, 64, 5, 2.5]);
  });

  it('references cells, ranges, and other sheets', () => {
    const w = wb(
      { A1: '1', A2: '2', A3: '3', B1: '=SUM(A1:A3)', B2: '=AVERAGE(A:A)', B3: "=Data!A1*2", B4: "='My Data'!B2" },
      { Data: { A1: '21' }, 'My Data': { B2: 'hi' } },
    );
    expect(val(w, 0, 1)).toBe(6);
    expect(val(w, 1, 1)).toBe(2);
    expect(val(w, 2, 1)).toBe(42);
    expect(val(w, 3, 1)).toBe('hi');
  });

  it('recalculates after edits', () => {
    const w = wb({ A1: '5', B1: '=A1*2' });
    expect(val(w, 0, 1)).toBe(10);
    w.setCell(0, 0, 0, { raw: '7' });
    expect(val(w, 0, 1)).toBe(14);
  });

  it('reports errors', () => {
    const w = wb({ A1: '=1/0', B1: '=A1+1', C1: '=FOO(1)', D1: '=C1', E1: '=E1+1', F1: '=1+', G1: '="a"+1', H1: '=NoSheet!A1' });
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((c) => val(w, 0, c))).toEqual([
      '#DIV/0!', '#DIV/0!', '#NAME?', '#NAME?', '#CIRC!', '#ERROR!', '#VALUE!', '#REF!',
    ]);
  });

  it('supports logic and text functions', () => {
    const w = wb({
      A1: '10',
      B1: '=IF(A1>5,"big","small")',
      C1: '=IFERROR(1/0,"oops")',
      D1: '="Total: "&A1',
      E1: '=CONCATENATE(UPPER("ab"),LEFT("xyz",2),LEN("hello"))',
      F1: '=AND(A1>1,OR(FALSE,TRUE))',
      G1: '=ROUND(2.345,2)',
      H1: '=0.1+0.2=0.3',
    });
    expect(val(w, 0, 1)).toBe('big');
    expect(val(w, 0, 2)).toBe('oops');
    expect(val(w, 0, 3)).toBe('Total: 10');
    expect(val(w, 0, 4)).toBe('ABxy5');
    expect(val(w, 0, 5)).toBe(true);
    expect(val(w, 0, 6)).toBe(2.35);
  });

  it('supports conditional aggregates and lookups', () => {
    const w = wb({
      A1: 'apple', B1: '3',
      A2: 'pear', B2: '5',
      A3: 'apple', B3: '4',
      C1: '=SUMIF(A1:A3,"apple",B1:B3)',
      C2: '=COUNTIF(B1:B3,">3")',
      C3: '=VLOOKUP("pear",A1:B3,2,FALSE)',
      C4: '=INDEX(B1:B3,MATCH("pear",A1:A3,0))',
      C5: '=COUNTIF(A1:A3,"ap*")',
      C6: '=SUMPRODUCT(B1:B3,B1:B3)',
    });
    expect([0, 1, 2, 3, 4, 5].map((r) => val(w, r, 2))).toEqual([7, 2, 5, 5, 2, 50]);
  });

  it('shifts relative references', () => {
    expect(shiftFormula('=A1+$B$2+C$3+$D4', 2, 1)).toBe('=B3+$B$2+D$3+$D6');
    expect(shiftFormula('=SUM(A1:B2)*Sheet2!C3', 1, 0)).toBe('=SUM(A2:B3)*Sheet2!C4');
    expect(shiftFormula('=A1', -1, 0)).toBe('=#REF!');
    expect(shiftFormula('=SUM(A:A)', 5, 1)).toBe('=SUM(B:B)');
    expect(shiftFormula('="A1"&A1', 1, 0)).toBe('="A1"&A2');
  });

  it('parses literals', () => {
    const w = wb({ A1: '12%', A2: "'123", A3: 'TRUE', A4: '1e3', A5: '=A2+1' });
    expect([0, 1, 2, 3].map((r) => val(w, r, 0))).toEqual([0.12, '123', true, 1000]);
    expect(val(w, 4, 0)).toBe(124);
  });
});
