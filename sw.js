// Service worker: offline cache + receives PDFs from the Android Share menu.
// The text reader (vendor/tesseract, ~11 MB) is not precached: it is saved the first
// time it is used (network first, cached below), then works offline.
const VERSION = 'v46';
const APP_CACHE = 'quicksign-app-' + VERSION;
const SHARE_CACHE = 'quicksign-shared';
const SITE_PATH = new URL('./site/', self.location.href).pathname;
const SHELL = [
  './', './index.html', './app.js', './signrules.js', './tools.js', './gmail.js', './drive.js', './style.css', './manifest.json',
  './vendor/pdf.min.js', './vendor/pdf.worker.min.js', './vendor/pdf-lib.min.js',
  './vendor/qpdf/qpdf.js', './vendor/qpdf/qpdf.wasm',
  './icons/icon-192.png', './icons/icon-512.png',
  './fonts/DancingScript.woff2', './fonts/GreatVibes.woff2', './fonts/HomemadeApple.woff2', './fonts/Caveat.woff2', './fonts/Sacramento.woff2'
];

// The share reports to the BlueKeys error log (2026-12-08) were turned off 2026-12-26:
// Quick Sign is shared with other people now. A failed share passes a short code to the
// page instead (code=...), which shows it on screen.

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
      let scan = false, got = '', seen = {}, dl = false;
      try {
        const form = await e.request.formData();
        // The app's scanner shares with the text "quicksign-scan" (ScanActivity), then what it
        // knows: "dl=1" when a copy was saved to Downloads, "t=1,1" which files the app trusted.
        const text = String(form.get('text') || '');
        scan = text.startsWith('quicksign-scan');
        dl = scan && /\bdl=1\b/.test(text);
        // A scan may come as two files (the app's own and the Downloads copy): the first that
        // has bytes is the one opened.
        const files = form.getAll('file').filter((f) => f && typeof f !== 'string');
        const file = files.find((f) => f.size > 0) || files[0];
        seen = {
          fields: Array.from(form.keys()),
          text: scan ? text.slice(0, 80) : (text ? 'other' : 'none'),
          files: files.map((f) => ({ type: f.type, size: f.size })),
          contentType: (e.request.headers.get('content-type') || '').split(';')[0]
        };
        // What came is said on the page when no PDF can be opened (2026-12-08): his scans
        // kept reading "did not come through" and nothing said which step lost the file.
        if (!file) got = 'nofile';
        else if (!file.size) got = 'empty';
        else {
          const cache = await caches.open(SHARE_CACHE);
          await cache.put(new URL('shared.pdf', self.registration.scope).href, new Response(file, {
            headers: {
              'content-type': 'application/pdf',
              'x-file-name': encodeURIComponent(file.name || 'document.pdf')
            }
          }));
        }
      } catch (err) { got = 'unreadable'; seen.error = String(err && err.message || err).slice(0, 200); }

      const to = new URL('./', self.registration.scope);
      to.searchParams.set('shared', '1');
      if (scan) to.searchParams.set('scanned', 'share');
      if (got) to.searchParams.set('got', got);
      if (got && dl) to.searchParams.set('dl', '1');
      // What the app said it sent (t=1,1 dl=1 ...) and how many files came, shown on a failure.
      if (got) to.searchParams.set('code', ((scan ? (seen.text || '').replace(/^quicksign-scan\s*/, '') : '') + ' n=' + ((seen.files || []).length)).trim());
      return Response.redirect(to.href, 303);
    })());
    return;
  }

  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // The product website (site/, 2026-12-28) is a plain page of its own: never cached here and
  // never answered with the app's screen when offline.
  if (url.pathname.startsWith(SITE_PATH)) return;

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
