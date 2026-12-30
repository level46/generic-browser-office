/** Helpers for converting between A1-style addresses and zero-based row/column indexes. */

export function colToName(col) {
  let s = '';
  let n = col + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function nameToCol(name) {
  let c = 0;
  for (const ch of name.toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  return c - 1;
}

export function addr(r, c) {
  return colToName(c) + (r + 1);
}

export function cellKey(r, c) {
  return r + ',' + c;
}

export function parseKey(key) {
  const i = key.indexOf(',');
  return [Number(key.slice(0, i)), Number(key.slice(i + 1))];
}

export function parseAddr(a) {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(a.trim());
  if (!m) return null;
  const r = Number(m[2]) - 1;
  if (r < 0) return null;
  return { r, c: nameToCol(m[1]) };
}

/** Quote a sheet name for use in a formula if needed. */
export function sheetPrefix(name) {
  return /^[A-Za-z_][\w.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) ? name + '!' : "'" + name.replace(/'/g, "''") + "'!";
}
