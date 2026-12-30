/** Reading and writing spreadsheet files: .xlsx (with styles, see xlsx.js) and CSV. */
import { txt, DEC, EN } from '../../shared/lang.js';
import { FError } from './engine/formula.js';
import { Workbook } from './engine/workbook.js';
import { errorName, yesNo, fromInput } from './locale.js';
import { parseDelimited } from './delimited.js';
import { readXlsx, writeXlsx } from './xlsx.js';
import { formatNumber } from './numfmt.js';

export const DEFAULT_COL_WIDTH = 96;

export async function readFile(file) {
  const data = await file.arrayBuffer();
  if (/\.(csv|txt|tsv)$/i.test(file.name)) return readCsv(data, file.name);
  if (/\.(xls|xlsb|ods)$/i.test(file.name)) {
    throw new Error(txt('Dieses Format wird nicht unterstützt. Bitte die Datei in Excel, Numbers oder LibreOffice als .xlsx oder .csv speichern.'));
  }
  return readXlsx(data);
}

/** Read a CSV the way German Excel writes it: ";" (or "," / tab) separated, "1.234,56" numbers. */
function readCsv(data, filename) {
  let text = new TextDecoder('utf-8').decode(data);
  if (text.includes('\uFFFD')) text = new TextDecoder('windows-1252').decode(data); // older Excel exports
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.slice(0, text.indexOf('\n') >>> 0);
  const count = (ch) => firstLine.split(ch).length;
  const delim = [';', '\t', ','].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ';');
  const wb = new Workbook([filename.replace(/\.[^.]+$/, '').slice(0, 31) || txt('Tabelle1')]);
  parseDelimited(text, delim).forEach((row, r) =>
    row.forEach((field, c) => {
      if (field === '') return;
      // A field starting with "=" in a CSV is data, not a formula.
      const raw = field.startsWith('=') ? "'" + field : fromInput(field);
      wb.setCell(0, r, c, { raw });
    }),
  );
  return wb;
}

/** Download the workbook as .xlsx, with cell styles. */
export async function saveFile(wb, filename) {
  download(new Blob([await writeXlsx(wb)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
}

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** CSV for Excel: ";" separated ("," in English), displayed values (1.234,56), UTF-8 with BOM. */
export function toCsv(wb, si) {
  const sheet = wb.sheets[si];
  const lines = [];
  for (let r = 0; r <= sheet.maxRow; r++) {
    const fields = [];
    for (let c = 0; c <= sheet.maxCol; c++) {
      const cell = sheet.get(r, c);
      const t = cell ? formatValue(wb.getValue(si, r, c), cell.fmt) : '';
      fields.push((EN ? /[,"\n\r]/ : /[;"\n\r]/).test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
    }
    lines.push(fields.join(EN ? ',' : ';'));
  }
  return lines.join('\r\n');
}

export function saveCsv(wb, si, filename) {
  download(new Blob(['\uFEFF' + toCsv(wb, si)], { type: 'text/csv;charset=utf-8' }), filename);
}

/** Format a value for display in a cell. */
export function formatValue(v, fmt) {
  if (v === null) return '';
  if (v instanceof FError) return errorName(v.code);
  if (typeof v === 'boolean') return yesNo(v);
  if (typeof v === 'number') {
    if (fmt) {
      const s = formatNumber(fmt, v);
      if (s !== null) return s;
    }
    if (v === 0) return '0';
    const abs = Math.abs(v);
    if (abs >= 1e11 || abs < 1e-9) return v.toExponential(4).replace(/\.?0+e/, 'E').replace('.', DEC);
    return String(Number(v.toPrecision(11))).replace('.', DEC);
  }
  return v;
}
