// Two tasks. 1: it answers ./files/<kind>/<id>, the pictures, videos and meshes inside documents, from the database of the page (shared/db.js).
// 2: it keeps the files of the suite, so it works offline. Online everything comes fresh from the network. Other apps may live on the same address, so this only touches its own caches (gbof-*).
// Raise the version with every change to the files. test/files.test.mjs checks that the list is complete.
const CACHE = 'gbof-v6';
const PAGES = ['./office.html', './texts/', './tables/', './slides/', './drawing/', './models/', './films/'];
const ASSETS = [
  './drawing/icon.svg',
  './drawing/js/editor.js',
  './drawing/js/filters.js',
  './drawing/js/main.js',
  './drawing/js/ora.js',
  './drawing/js/painting.js',
  './drawing/js/pixels.js',
  './drawing/js/stack.js',
  './drawing/js/store.js',
  './drawing/js/tools.js',
  './drawing/js/transform.js',
  './drawing/js/view.js',
  './drawing/style.css',
  './films/icon.svg',
  './films/js/bytes.js',
  './films/js/compose.js',
  './films/js/decode.js',
  './films/js/editor.js',
  './films/js/export-dialog.js',
  './films/js/export.js',
  './films/js/gif.js',
  './films/js/main.js',
  './films/js/media.js',
  './films/js/morph.js',
  './films/js/mp4.js',
  './films/js/pcm.js',
  './films/js/player.js',
  './films/js/store.js',
  './films/js/timeline-view.js',
  './films/js/timeline.js',
  './films/js/webm.js',
  './films/style.css',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/icon.svg',
  './icons/tab.svg',
  './manifest.webmanifest',
  './models/icon.svg',
  './models/js/arch.js',
  './models/js/drawing.js',
  './models/js/faces.js',
  './models/js/geom.js',
  './models/js/io.js',
  './models/js/main.js',
  './models/js/model.js',
  './models/js/panels.js',
  './models/js/slicer/core.js',
  './models/js/slicer/dialog.js',
  './models/js/slicer/profile.js',
  './models/js/slicer/worker.js',
  './models/js/snap.js',
  './models/js/store.js',
  './models/js/tools.js',
  './models/js/units.js',
  './models/js/view.js',
  './models/js/walk.js',
  './models/style.css',
  './models/vendor/GLTFExporter.js',
  './models/vendor/clipper.js',
  './models/vendor/manifold.js',
  './models/vendor/manifold.wasm',
  './models/vendor/three.core.js',
  './models/vendor/three.module.js',
  './shared/author.js',
  './shared/autosave.js',
  './shared/backup.js',
  './shared/checks.js',
  './shared/db.js',
  './shared/dialog-focus.js',
  './shared/english.js',
  './shared/fit-title.js',
  './shared/folders.js',
  './shared/install.js',
  './shared/lang.js',
  './shared/markdown.js',
  './shared/office.js',
  './shared/start.js',
  './shared/worker.js',
  './shared/theme.js',
  './shared/toolbar-row.js',
  './shared/tooltip.js',
  './slides/icon.svg',
  './slides/js/deck.js',
  './slides/js/editor.js',
  './slides/js/features/master.js',
  './slides/js/features/motion.js',
  './slides/js/features/objects.js',
  './slides/js/features/review.js',
  './slides/js/features/select.js',
  './slides/js/features/sync.js',
  './slides/js/features/versions.js',
  './slides/js/features/views.js',
  './slides/js/main.js',
  './slides/js/pptx.js',
  './slides/js/present.js',
  './slides/js/render.js',
  './slides/js/store.js',
  './slides/style.css',
  './slotboard.ttf',
  './tables/icon.svg',
  './tables/js/app.js',
  './tables/js/delimited.js',
  './tables/js/engine/dates.js',
  './tables/js/engine/formula.js',
  './tables/js/engine/functions.js',
  './tables/js/engine/refs.js',
  './tables/js/engine/workbook.js',
  './tables/js/features/cf.js',
  './tables/js/features/charts.js',
  './tables/js/features/fill.js',
  './tables/js/features/pivot.js',
  './tables/js/features/sheetops.js',
  './tables/js/features/sortfilter.js',
  './tables/js/features/versions.js',
  './tables/js/fonts.js',
  './tables/js/io.js',
  './tables/js/locale.js',
  './tables/js/main.js',
  './tables/js/numfmt.js',
  './tables/js/store.js',
  './tables/js/templates.js',
  './tables/js/ui.js',
  './tables/js/xlsx.js',
  './tables/js/zip.js',
  './tables/style.css',
  './texts/icon.svg',
  './texts/js/docx.js',
  './texts/js/editor.js',
  './texts/js/features/find.js',
  './texts/js/features/format.js',
  './texts/js/features/insert.js',
  './texts/js/features/layout.js',
  './texts/js/features/review.js',
  './texts/js/features/versions.js',
  './texts/js/main.js',
  './texts/js/model.js',
  './texts/js/page.js',
  './texts/js/sanitize.js',
  './texts/js/store.js',
  './texts/js/templates.js',
  './texts/style.css',
];
const DB = 'gbof';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([...PAGES, ...ASSETS])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('gbof-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// A page loaded past the worker (reload with Shift) asks for it, or its pictures would be missing.
self.addEventListener('message', (e) => { if (e.data === 'claim') e.waitUntil(self.clients.claim()); });

// ---- the files in documents

const readFile = (key) => new Promise((resolve, reject) => {
  const r = indexedDB.open(DB);
  r.onupgradeneeded = () => r.transaction.abort(); // no database yet: the page makes it, not this
  r.onerror = () => resolve(null);
  r.onsuccess = () => {
    const d = r.result;
    d.onversionchange = () => d.close();
    try {
      const q = d.transaction('files').objectStore('files').get(key);
      q.onsuccess = () => { d.close(); resolve(q.result?.blob || null); };
      q.onerror = () => { d.close(); reject(q.error); };
    } catch { d.close(); resolve(null); }
  };
});

async function answerFile(req, key) {
  const blob = await readFile(key);
  if (!blob) return new Response('', { status: 404 });
  // Only what a page may show as a picture or play; anything else stays plain data.
  const type = /^(image\/(png|jpeg|gif|webp)|(video|audio)\/[\w.+-]+)$/.test(blob.type) ? blob.type : 'application/octet-stream';
  const headers = { 'content-type': type, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", 'cache-control': 'no-store', 'accept-ranges': 'bytes' };
  const size = blob.size;
  // Videos ask for pieces, so that they can jump.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
    return new Response(blob.slice(start, end + 1, type), { status: 206, headers: { ...headers, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}` } });
  }
  return new Response(req.method === 'HEAD' ? null : blob, { headers: { ...headers, 'content-length': String(size) } });
}

// ---- the files of the suite

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url), base = new URL('./', self.location);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  const path = url.pathname.slice(base.pathname.length);
  const file = /^files\/((?:img|media|mesh)\/[0-9a-f-]{36})$/.exec(path);
  if (file) { e.respondWith(answerFile(req, file[1])); return; }
  if (req.method !== 'GET') return;
  const page = req.mode === 'navigate' && PAGES.find((p) => p === `./${path.replace(/index\.html$/, '')}`);
  if (req.mode === 'navigate' && !page) return; // the page about the suite is not kept
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req, req.mode === 'navigate' ? undefined : { cache: 'no-cache' });
      if (res.ok && !res.redirected && res.type === 'basic') cache.put(page || req, res.clone());
      return res;
    } catch (err) {
      const kept = await cache.match(page || req, { ignoreSearch: true });
      if (kept) return kept;
      throw err;
    }
  })());
});
