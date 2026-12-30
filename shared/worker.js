/** Registers the service worker (/sw.js), which keeps the suite for offline use. The start page needs no more than this; the apps also wait for it (start.js). */
navigator.serviceWorker?.register(new URL('../sw.js', import.meta.url), { updateViaCache: 'none' }).catch(() => {});
