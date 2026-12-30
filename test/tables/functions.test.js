import { describe, expect, it } from './expect.js';
import { Workbook } from '../../tables/js/engine/workbook.js';
import { FError } from '../../tables/js/engine/formula.js';
import { dateSerial, parseDateInput } from '../../tables/js/engine/dates.js';

function wb(cells) {
  const w = new Workbook(['Sheet1']);
  for (const [a, raw] of Object.entries(cells)) {
    const m = /^([A-Z]+)(\d+)$/.exec(a);
    const c = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    w.setCell(0, Number(m[2]) - 1, c, { raw });
  }
  return w;
}
const at = (w, a) => {
  const m = /^([A-Z]+)(\d+)$/.exec(a);
  const c = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const v = w.getValue(0, Number(m[2]) - 1, c);
  return v instanceof FError ? v.code : v;
};
const one = (formula, cells = {}) => at(wb({ ...cells, Z1: formula }), 'Z1');

const list = { A1: 'Obst', A2: 'Gemüse', A3: 'Obst', A4: 'Brot', B1: '3', B2: '5', B3: '2', B4: '4', C1: 'Mo', C2: 'Di', C3: 'Di', C4: 'Mo' };

describe('several conditions', () => {
  it('sums, counts and averages', () => {
    expect(one('=SUMIFS(B1:B4,A1:A4,"Obst",C1:C4,"Di")', list)).toBe(2);
    expect(one('=COUNTIFS(A1:A4,"Obst")', list)).toBe(2);
    expect(one('=AVERAGEIFS(B1:B4,C1:C4,"Mo")', list)).toBe(3.5);
    expect(one('=MAXIFS(B1:B4,C1:C4,"Mo")', list)).toBe(4);
    expect(one('=MINIFS(B1:B4,A1:A4,"<>Obst")', list)).toBe(4);
  });
});

describe('dates', () => {
  const d = dateSerial(2026, 12, 31);
  it('reads typed German dates and times', () => {
    expect(parseDateInput('31.12.2026')).toEqual({ serial: d, fmt: 'dd\\.mm\\.yyyy' });
    expect(parseDateInput('31.12.26').serial).toBe(d);
    expect(parseDateInput('2026-12-31').serial).toBe(d);
    expect(parseDateInput('31.12.', new Date(2026, 0, 1)).serial).toBe(d);
    expect(parseDateInput('13:30')).toEqual({ serial: 13.5 / 24, fmt: 'hh:mm' });
    expect(parseDateInput('31.02.2026')).toBe(null);
    expect(parseDateInput('1.5')).toBe(null);
  });
  it('takes dates apart and builds them', () => {
    expect(one('=DATE(2026,12,31)')).toBe(d);
    expect(one('=DATE(2026,13,1)')).toBe(dateSerial(2027, 1, 1));
    expect(one(`=YEAR(${d})&"-"&MONTH(${d})&"-"&DAY(${d})`)).toBe('2026-12-31');
    expect(one('=YEAR("31.12.2026")')).toBe(2026);
    expect(one(`=WEEKDAY(${d})`)).toBe(5); // a Thursday
    expect(one(`=WEEKDAY(${d},2)`)).toBe(4);
    expect(one(`=ISOWEEKNUM(${d})`)).toBe(53);
    expect(one(`=WEEKNUM(${dateSerial(2026, 1, 4)})`)).toBe(2);
    expect(one(`=EDATE(${dateSerial(2026, 1, 31)},1)`)).toBe(dateSerial(2026, 2, 28));
    expect(one(`=EOMONTH(${dateSerial(2026, 1, 15)},1)`)).toBe(dateSerial(2026, 2, 28));
    expect(one(`=DATEDIF(${dateSerial(1990, 6, 15)},${dateSerial(2026, 6, 14)},"Y")`)).toBe(35);
    expect(one(`=DATEDIF(${dateSerial(2026, 1, 31)},${dateSerial(2026, 3, 1)},"M")`)).toBe(1);
    expect(one(`=DAYS(${dateSerial(2026, 3, 1)},${dateSerial(2026, 2, 1)})`)).toBe(28);
    expect(one(`=NETWORKDAYS(${dateSerial(2026, 12, 14)},${dateSerial(2026, 12, 20)})`)).toBe(5);
    expect(one('=HOUR(0.75)&":"&MINUTE(0.7604166667)')).toBe('18:15');
  });
  it('formats with German TEXT codes', () => {
    expect(one(`=TEXT(${d},"TT.MM.JJJJ")`)).toBe('31.12.2026');
    expect(one(`=TEXT(${d},"TTTT")`)).toBe('Donnerstag');
    expect(one('=TEXT(1234.5,"#.##0,00")')).toBe('1.234,50');
  });
});

describe('text and maths', () => {
  it('works with text', () => {
    expect(one('=TEXTJOIN(", ",TRUE,A1:A4)', list)).toBe('Obst, Gemüse, Obst, Brot');
    expect(one('=PROPER("anna-lena müller")')).toBe('Anna-Lena Müller');
    expect(one('=FIND("b","abcb",3)')).toBe(4);
    expect(one('=SEARCH("B*","aXbc")')).toBe(3);
    expect(one('=REPLACE("Hallo",1,1,"B")')).toBe('Ballo');
    expect(one('=REPT("ab",3)')).toBe('ababab');
    expect(one('=EXACT("a","A")')).toBe(false);
  });
  it('ranks and rounds', () => {
    expect(one('=LARGE(B1:B4,2)', list)).toBe(4);
    expect(one('=SMALL(B1:B4,1)', list)).toBe(2);
    expect(one('=RANK(4,B1:B4)', list)).toBe(2);
    expect(one('=CEILING(4.2,0.5)')).toBe(4.5);
    expect(one('=FLOOR(4.7,1)')).toBe(4);
    expect(one('=ROUND(STDEV(2,4,4,4,5,5,7,9),4)')).toBe(2.1381);
  });
  it('chooses', () => {
    expect(one('=IFS(B1>4,"groß",B1>2,"mittel",TRUE,"klein")', list)).toBe('mittel');
    expect(one('=SWITCH(C2,"Mo","Montag","Di","Dienstag","?")', list)).toBe('Dienstag');
    expect(one('=CHOOSE(2,"a","b","c")')).toBe('b');
    expect(one('=ROW(A5)+COLUMN(C1)')).toBe(8);
    expect(one('=ROW()')).toBe(1);
  });
});

describe('lookups and arrays', () => {
  it('finds with XLOOKUP', () => {
    expect(one('=XLOOKUP("Brot",A1:A4,B1:B4)', list)).toBe(4);
    expect(one('=XLOOKUP("Käse",A1:A4,B1:B4,"keins")', list)).toBe('keins');
    expect(one('=XLOOKUP("Obst",A1:A4,B1:B4,,0,-1)', list)).toBe(2);
    expect(one('=XLOOKUP("G*",A1:A4,B1:B4,,2)', list)).toBe(5);
    expect(one('=XLOOKUP(4.5,B1:B4,A1:A4,,-1)', list)).toBe('Brot');
  });
  it('spills arrays into the cells below and to the right', () => {
    const w = wb({ ...list, E1: '=SORT(UNIQUE(A1:A4))', F1: '=SEQUENCE(2,3,10,10)' });
    expect([at(w, 'E1'), at(w, 'E2'), at(w, 'E3'), at(w, 'E4')]).toEqual(['Brot', 'Gemüse', 'Obst', null]);
    expect([at(w, 'F1'), at(w, 'H1'), at(w, 'F2'), at(w, 'H2')]).toEqual([10, 30, 40, 60]);
    expect(w.spillArea(0, 0, 4)).toEqual({ r1: 0, c1: 4, r2: 2, c2: 4 });
    expect(w.isSpilled(0, 1, 4)).toBe(true);
  });
  it('filters with conditions on whole columns', () => {
    const w = wb({ ...list, E1: '=FILTER(A1:B4,B1:B4>=4)', G1: '=SUM(E1:F2)', H1: '=SUMPRODUCT((A1:A4="Obst")*B1:B4)' });
    expect([at(w, 'E1'), at(w, 'F1'), at(w, 'E2'), at(w, 'F2')]).toEqual(['Gemüse', 5, 'Brot', 4]);
    expect(at(w, 'G1')).toBe(9);
    expect(at(w, 'H1')).toBe(5);
    expect(one('=FILTER(A1:A4,B1:B4>9,"nichts")', list)).toBe('nichts');
  });
  it('reports a blocked spill', () => {
    const w = wb({ ...list, E1: '=SORTBY(A1:A4,B1:B4,-1)', E3: 'im Weg' });
    expect(at(w, 'E1')).toBe('#SPILL!');
    expect(at(w, 'E2')).toBe(null);
  });
  it('sorts by several columns, transposes', () => {
    const w = wb({ ...list, E1: '=SORTBY(A1:A4,C1:C4,1,B1:B4,-1)', G1: '=TRANSPOSE(B1:B4)' });
    expect([at(w, 'E1'), at(w, 'E2'), at(w, 'E3'), at(w, 'E4')]).toEqual(['Gemüse', 'Obst', 'Brot', 'Obst']);
    expect([at(w, 'G1'), at(w, 'J1')]).toEqual([3, 4]);
  });
});
