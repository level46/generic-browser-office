// Slices in the background so the page stays responsive (see core.js).
import { slice } from './core.js';

self.onmessage = (e) => {
  const { id, parts, options } = e.data;
  let last = 0;
  const progress = (p) => {
    const now = Date.now();
    if (now - last > 120) { last = now; self.postMessage({ id, progress: p }); }
  };
  try {
    const r = slice(parts, options, progress);
    const transfer = r.preview.flatMap((l) => [l.segs.buffer, l.kinds.buffer]);
    self.postMessage({ id, result: r }, transfer);
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
