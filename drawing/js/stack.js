/**
 * The layer list of an OpenRaster file (stack.xml), written and read without the DOM so the tests
 * run in Node. See ora.js for the whole file.
 */
import { txt } from '../../shared/lang.js';
import { fromOraOp, toOraOp } from './pixels.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s) => String(s).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** layers: bottom first, like the app keeps them: [{ name, file, opacity, visible, blend, locked, x, y }]. */
export function stackXml(w, h, layers) {
  const rows = [...layers].reverse().map((l) =>
    `  <layer name="${esc(l.name)}" src="${esc(l.file)}" x="${l.x || 0}" y="${l.y || 0}" opacity="${(+l.opacity).toFixed(3)}"` +
    ` visibility="${l.visible ? 'visible' : 'hidden'}" composite-op="${toOraOp(l.blend)}"${l.locked ? ' edit-locked="true"' : ''}/>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.3" w="${w}" h="${h}">\n <stack>\n${rows.join('\n')}\n </stack>\n</image>\n`;
}

const attrs = (tag) => {
  const out = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = unesc(m[2]);
  return out;
};

/** Parse stack.xml into { w, h, layers (bottom first) }. Nested stacks are flattened into one list. */
export function parseStack(xml) {
  const image = /<image\b[^>]*>/.exec(xml);
  if (!image) throw new Error(txt('Keine gültige OpenRaster-Datei (stack.xml fehlt)'));
  const ia = attrs(image[0]);
  const w = parseInt(ia.w, 10), h = parseInt(ia.h, 10);
  if (!(w > 0 && h > 0)) throw new Error(txt('Keine gültige OpenRaster-Datei (Größe fehlt)'));
  const layers = [...xml.matchAll(/<layer\b[^>]*\/?>/g)].map((m) => {
    const a = attrs(m[0]);
    return {
      name: a.name || txt('Ebene'),
      file: a.src,
      x: parseInt(a.x || '0', 10) || 0,
      y: parseInt(a.y || '0', 10) || 0,
      opacity: a.opacity !== undefined ? Math.min(1, Math.max(0, parseFloat(a.opacity))) : 1,
      visible: a.visibility !== 'hidden',
      blend: fromOraOp(a['composite-op']),
      locked: a['edit-locked'] === 'true',
    };
  }).filter((l) => l.file).reverse();
  return { w, h, layers };
}
