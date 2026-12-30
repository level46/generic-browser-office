/** Templates for new tables: a few household lists, ready to fill in. */
import { txt, LOCALE } from '../../shared/lang.js';
import { Workbook } from './engine/workbook.js';
import { parseAddr } from './engine/refs.js';
import { fromInput, inputFormat } from './locale.js';

const EUR = txt('#,##0.00 "€"');
const DATE = txt('dd\\.mm\\.yyyy');
const HEAD = { b: true, fill: '#dae3f3', border: { b: '#000000' } };

/** Fill a sheet from { A1: 'text' | ['text', { style, fmt }] } written the German way (=SUMME(…;…), 1,5). */
function put(wb, si, cells) {
  for (const [a, v] of Object.entries(cells)) {
    const { r, c } = parseAddr(a);
    const [text, extra = {}] = Array.isArray(v) ? v : [v];
    const cell = { raw: fromInput(text), ...extra };
    const fmt = inputFormat(text);
    if (fmt && !cell.fmt) cell.fmt = fmt;
    wb.setCell(si, r, c, cell);
  }
}
const heads = (row, names) => Object.fromEntries(names.map((n, i) => [String.fromCharCode(65 + i) + row, [n, { style: HEAD }]]));
const widths = (sheet, list) => list.forEach((w, i) => sheet.colWidths.set(i, w));
const isoToday = () => new Date().toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' });

function budget() {
  const wb = new Workbook([txt('Ausgaben'), txt('Übersicht'), txt('Kategorien')]);
  const cats = [txt('Lebensmittel'), txt('Wohnen§cost'), txt('Mobilität'), txt('Kinder'), txt('Freizeit'), txt('Gesundheit'), txt('Sonstiges')];
  const [ex, ov, ca] = wb.sheets;
  put(wb, 0, heads(1, [txt('Datum'), txt('Kategorie'), txt('Beschreibung'), txt('Betrag'), txt('Wer')]));
  put(wb, 0, {
    A2: [isoToday()], B2: txt('Lebensmittel'), C2: txt('Wocheneinkauf'), D2: [txt('86,40'), { fmt: EUR }], E2: '',
    A3: [isoToday()], B3: txt('Mobilität'), C3: txt('Tanken'), D3: [txt('62,10'), { fmt: EUR }],
  });
  for (let r = 3; r < 200; r++) {
    put(wb, 0, { ['D' + (r + 1)]: ['', { fmt: EUR }] });
  }
  ex.freeze = { r: 1, c: 0 };
  ex.filter = { ref: 'A1:E1', hide: {} };
  ex.dv = [{ ref: 'B2:B500', src: txt('Kategorien!A2:A30') }];
  widths(ex, [100, 130, 220, 100, 90]);

  put(wb, 2, { A1: [txt('Kategorie'), { style: HEAD }] });
  cats.forEach((c, i) => put(wb, 2, { ['A' + (i + 2)]: c }));
  widths(ca, [160]);

  put(wb, 1, heads(1, [txt('Kategorie'), txt('Dieser Monat'), txt('Gesamt')]));
  cats.forEach((c, i) => {
    const r = i + 2;
    put(wb, 1, {
      ['A' + r]: txt`=Kategorien!A${r}`,
      ['B' + r]: [txt`=SUMMEWENNS(Ausgaben!D:D;Ausgaben!B:B;A${r};Ausgaben!A:A;">="&MONATSENDE(HEUTE();-1)+1;Ausgaben!A:A;"<="&MONATSENDE(HEUTE();0))`, { fmt: EUR }],
      ['C' + r]: [txt`=SUMMEWENN(Ausgaben!B:B;A${r};Ausgaben!D:D)`, { fmt: EUR }],
    });
  });
  const tr = cats.length + 2;
  put(wb, 1, {
    ['A' + tr]: [txt('Summe'), { style: { b: true, border: { t: '#000000' } } }],
    ['B' + tr]: [txt`=SUMME(B2:B${tr - 1})`, { fmt: EUR, style: { b: true, border: { t: '#000000' } } }],
    ['C' + tr]: [txt`=SUMME(C2:C${tr - 1})`, { fmt: EUR, style: { b: true, border: { t: '#000000' } } }],
  });
  ov.cf = [{ ref: `B2:B${tr - 1}`, kind: 'bar', color: '#638ec6' }];
  ov.charts = [{ id: 1, type: 'bar', ref: `A1:B${tr - 1}`, title: txt('Ausgaben diesen Monat'), x: 400, y: 4, w: 440, h: 280 }];
  widths(ov, [150, 120, 120]);
  return wb;
}

function checklist(title, cols, rows) {
  const wb = new Workbook([title]);
  const s = wb.sheets[0];
  put(wb, 0, heads(1, ['✓', ...cols]));
  rows.forEach((items, i) => {
    const r = i + 2;
    put(wb, 0, { ['A' + r]: [txt('FALSCH'), { style: { cb: true } }] });
    items.forEach((v, j) => put(wb, 0, { [String.fromCharCode(66 + j) + r]: v }));
  });
  for (let r = rows.length + 2; r <= 60; r++) put(wb, 0, { ['A' + r]: [txt('FALSCH'), { style: { cb: true } }] });
  // Ticked rows turn grey and crossed out.
  s.cf = [{ ref: `B2:${String.fromCharCode(65 + cols.length)}60`, kind: 'formula', v1: '=$A2=TRUE', style: { color: '#808080', s: true } }];
  s.freeze = { r: 1, c: 0 };
  return wb;
}

function packing() {
  const wb = checklist(txt('Packliste'), [txt('Was'), txt('Anzahl'), txt('Wer'), txt('Tasche')], [
    [txt('Zahnbürsten'), '4', txt('Alle'), txt('Kulturbeutel')],
    [txt('Ladekabel'), '3', txt('Alle'), 'Rucksack'],
    [txt('Sonnencreme'), '1', txt('Alle'), txt('Koffer')],
    [txt('Kuscheltier'), '1', txt('Kinder'), 'Rucksack'],
    [txt('Reisepässe'), '4', txt('Alle'), 'Rucksack'],
  ]);
  const s = wb.sheets[0];
  s.dv = [{ ref: 'D2:D60', list: [txt('Alle'), txt('Eltern'), txt('Kinder')] }, { ref: 'E2:E60', list: [txt('Koffer'), 'Rucksack', txt('Kulturbeutel'), txt('Handgepäck')] }];
  put(wb, 0, { G1: [txt('Gepackt'), { style: { b: true } }], G2: [txt('=ZÄHLENWENN(A2:A60;WAHR)&" von "&ANZAHL2(B2:B60)')] });
  widths(s, [36, 200, 70, 90, 120, 24, 110]);
  return wb;
}

function shopping() {
  const wb = checklist(txt('Einkauf'), [txt('Was'), txt('Menge'), txt('Laden')], [
    [txt('Milch'), '2 l', txt('Supermarkt')],
    [txt('Brot'), '1', txt('Bäcker')],
    [txt('Äpfel'), '1 kg', txt('Markt')],
  ]);
  const s = wb.sheets[0];
  s.dv = [{ ref: 'D2:D60', list: [txt('Supermarkt'), txt('Bäcker'), txt('Markt'), txt('Drogerie'), txt('Apotheke')] }];
  widths(s, [36, 200, 80, 120]);
  return wb;
}

function chores() {
  const wb = new Workbook([txt('Putzplan')]);
  const s = wb.sheets[0];
  put(wb, 0, heads(1, [txt('Aufgabe'), txt('Wer'), txt('Alle … Tage'), txt('Zuletzt erledigt'), txt('Nächstes Mal'), txt('Fällig')]));
  const tasks = [[txt('Bad putzen'), 7], [txt('Staubsaugen'), 7], [txt('Fenster putzen'), 60], [txt('Bettwäsche wechseln'), 14], [txt('Kühlschrank auswischen'), 30], [txt('Müll rausbringen'), 3]];
  tasks.forEach(([t, d], i) => {
    const r = i + 2;
    put(wb, 0, {
      ['A' + r]: t,
      ['C' + r]: String(d),
      ['D' + r]: [isoToday()],
      ['E' + r]: [txt`=WENN(D${r}="";"";D${r}+C${r})`, { fmt: DATE }],
      ['F' + r]: [txt`=WENN(E${r}="";"";WENN(E${r}<=HEUTE();"jetzt";"in "&(E${r}-HEUTE())&" Tagen"))`],
    });
  });
  s.dv = [{ ref: 'B2:B40', list: [txt('Mama'), txt('Papa'), txt('Kind 1'), txt('Kind 2'), txt('Alle')] }];
  s.cf = [{ ref: 'A2:F40', kind: 'formula', v1: '=AND($E2<>"",$E2<=TODAY())', style: { fill: '#ffc7ce', color: '#9c0006' } }];
  s.freeze = { r: 1, c: 0 };
  widths(s, [190, 90, 90, 120, 110, 110]);
  return wb;
}

function birthdays() {
  const wb = new Workbook([txt('Geburtstage')]);
  const s = wb.sheets[0];
  put(wb, 0, heads(1, ['Name', txt('Geburtstag'), txt('Alter'), txt('Nächster Geburtstag'), txt('In Tagen')]));
  const people = [[txt('Oma'), '01.01.1950'], [txt('Opa'), '01.07.1950'], [txt('Kind 1'), '01.10.2015']];
  for (let i = 0; i < 40; i++) {
    const r = i + 2;
    const [n, d] = people[i] ?? ['', ''];
    put(wb, 0, {
      ['A' + r]: n,
      ['B' + r]: [d, { fmt: DATE }],
      ['C' + r]: [txt`=WENN(B${r}="";"";DATEDIF(B${r};HEUTE();"Y"))`],
      ['D' + r]: [txt`=WENN(B${r}="";"";DATUM(JAHR(HEUTE())+(DATUM(JAHR(HEUTE());MONAT(B${r});TAG(B${r}))<HEUTE());MONAT(B${r});TAG(B${r})))`, { fmt: txt('dddd, dd\\.mm\\.') }],
      ['E' + r]: [txt`=WENN(B${r}="";"";D${r}-HEUTE())`],
    });
  }
  s.cf = [{ ref: 'A2:E41', kind: 'formula', v1: '=AND($E2<>"",$E2<=14)', style: { fill: '#ffeb9c', color: '#9c5700' } }];
  s.freeze = { r: 1, c: 0 };
  s.filter = { ref: 'A1:E1', hide: {} };
  widths(s, [160, 110, 60, 170, 80]);
  return wb;
}

export const TEMPLATES = [
  { id: 'empty', name: txt('Leere Tabelle'), hint: txt('Ein leeres Blatt'), make: () => new Workbook([txt('Tabelle1')]) },
  { id: 'budget', name: txt('Haushaltsbuch'), hint: txt('Ausgaben mit Kategorien, Monatsübersicht und Diagramm'), make: budget },
  { id: 'shopping', name: txt('Einkaufsliste'), hint: txt('Zum Abhaken, mit Läden'), make: shopping },
  { id: 'packing', name: txt('Packliste'), hint: txt('Für den Urlaub, mit Personen und Taschen'), make: packing },
  { id: 'chores', name: txt('Putzplan'), hint: txt('Wer macht was, und was ist fällig'), make: chores },
  { id: 'birthdays', name: txt('Geburtstage'), hint: txt('Alter und nächste Geburtstage'), make: birthdays },
];
