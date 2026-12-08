// Service worker: offline cache + receives PDFs from the Android Share menu.
// The text reader (vendor/tesseract, ~11 MB) is not precached: it is saved the first
// time it is used (network first, cached below), then works offline.
const VERSION = 'v18';
const APP_CACHE = 'quicksign-app-' + VERSION;
const SHARE_CACHE = 'quicksign-shared';
const SHELL = [
  './', './index.html', './app.js', './tools.js', './drive.js', './style.css', './manifest.json',
  './vendor/pdf.min.js', './vendor/pdf.worker.min.js', './vendor/pdf-lib.min.js',
  './vendor/qpdf/qpdf.js', './vendor/qpdf/qpdf.wasm',
  './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith('quicksign-app-') && k !== APP_CACHE) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // A PDF shared from another app arrives here as a POST.
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      let scan = false;
      try {
        const form = await e.request.formData();
        // The app's scanner shares its PDF with the text "quicksign-scan" (ScanActivity).
        scan = form.get('text') === 'quicksign-scan';
        const file = form.get('file');
        if (file) {
          const cache = await caches.open(SHARE_CACHE);
          await cache.put(new URL('shared.pdf', self.registration.scope).href, new Response(file, {
            headers: {
              'content-type': 'application/pdf',
              'x-file-name': encodeURIComponent(file.name || 'document.pdf')
            }
          }));
        }
      } catch (err) { /* fall through to app */ }
      return Response.redirect(new URL(scan ? './?shared=1&scanned=share' : './?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }

  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Network first so updates show up; cache when offline.
  e.respondWith((async () => {
    try {
      const res = await fetch(e.request);
      if (res.ok) {
        const c = await caches.open(APP_CACHE);
        c.put(e.request, res.clone());
      }
      return res;
    } catch (err) {
      const hit = await caches.match(e.request, { ignoreSearch: true });
      return hit || caches.match('./index.html');
    }
  })());
});
