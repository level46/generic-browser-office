/**
 * First import of every app (the start page takes worker.js, it opens no documents): the service worker must be in charge before a document opens, because
 * it hands out the pictures and videos inside documents (/sw.js). Without service workers (some
 * private windows) the apps still start, but pictures in documents stay empty.
 */
import './worker.js';

const sw = navigator.serviceWorker;
if (sw && !sw.controller) {
  const taken = new Promise((resolve) => sw.addEventListener('controllerchange', resolve, { once: true }));
  sw.ready.then((r) => r.active?.postMessage('claim'));
  await Promise.race([taken, new Promise((resolve) => setTimeout(resolve, 8000))]);
}
