/**
 * OpenRaster (.ora): the open layered picture format that GIMP, Krita and MyPaint read and write.
 * A ZIP with `mimetype`, `stack.xml` (the layers, top first), one PNG per layer, a flattened
 * `mergedimage.png` and a `Thumbnails/thumbnail.png`.
 */
import { txt } from '../../shared/lang.js';
import { readZip, writeZip } from '../../tables/js/zip.js';
import { parseStack, stackXml } from './stack.js';
export { parseStack, stackXml };

const blobBytes = async (canvas) => new Uint8Array(await (await new Promise((r) => canvas.toBlob(r, 'image/png'))).arrayBuffer());

/** Write a painting as .ora bytes. flat: the composite canvas; thumb: a small canvas. */
export async function writeOra(p, flat, thumb) {
  // The spec wants `mimetype` first and uncompressed, so tools can recognise the file.
  const layers = [];
  const pngs = [];
  for (const [i, l] of p.layers.entries()) {
    const file = `data/layer${i}.png`;
    pngs.push([file, await blobBytes(l.canvas), { store: true }]);
    layers.push({ ...l, file });
  }
  return writeZip([
    ['mimetype', 'image/openraster', { store: true }],
    ['stack.xml', stackXml(p.w, p.h, layers)],
    ...pngs,
    ['mergedimage.png', await blobBytes(flat), { store: true }],
    ['Thumbnails/thumbnail.png', await blobBytes(thumb), { store: true }],
  ]);
}

/** Read .ora bytes into { w, h, layers: [{ name, opacity, visible, blend, locked, bitmap, x, y }] }. */
export async function readOra(buffer) {
  const files = await readZip(buffer);
  const stack = files.get('stack.xml');
  if (!stack) throw new Error(txt('Keine gültige OpenRaster-Datei (stack.xml fehlt)'));
  const { w, h, layers } = parseStack(new TextDecoder().decode(stack));
  const out = [];
  for (const l of layers) {
    const bytes = files.get(l.file);
    if (!bytes) continue;
    out.push({ ...l, bitmap: await createImageBitmap(new Blob([bytes], { type: 'image/png' })) });
  }
  if (!out.length) throw new Error(txt('Die OpenRaster-Datei enthält keine Ebenen'));
  return { w, h, layers: out };
}
