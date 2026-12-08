// Service worker: offline cache + receives PDFs from the Android Share menu.
// The text reader (vendor/tesseract, ~11 MB) is not precached: it is saved the first
// time it is used (network first, cached below), then works offline.
const VERSION = 'v24';
const APP_CACHE = 'quicksign-app-' + VERSION;
const SHARE_CACHE = 'quicksign-shared';
const SHELL = [
  './', './index.html', './app.js', './tools.js', './drive.js', './style.css', './manifest.json',
  './vendor/pdf.min.js', './vendor/pdf.worker.min.js', './vendor/pdf-lib.min.js',
  './vendor/qpdf/qpdf.js', './vendor/qpdf/qpdf.wasm',
  './icons/icon-192.png', './icons/icon-512.png'
];

// What a share brought (2026-12-08, temporary, like QS.report in app.js): one row to the
// BlueKeys error log. The form's field names, the file's type and size, never its name or
// contents. Only from the live site. Remove once scans work.
const REPORT_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxtZXZ1ZXhxdmJram1wdHBiemJtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjExNjA2MDgsImV4cCI6MjA3NjczNjYwOH0.x8OkTCqcjCCo_K-Gy2eWWmbUI_A0GB4ATSYdHoCWWmU';
function report(step, detail) {
  if (self.location.hostname !== 'michaelhomere-spec.github.io') return Promise.resolve();
  return fetch('https://lmevuexqvbkjmptpbzbm.supabase.co/rest/v1/error_logs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: REPORT_KEY, Authorization: 'Bearer ' + REPORT_KEY, Prefer: 'return=minimal' },
    body: JSON.stringify({
      error_message: 'quicksign ' + step, error_source: 'quicksign', component_name: step,
      category: 'quicksign-scan', severity: 'info', route: 'sw ' + VERSION,
      browser_info: JSON.stringify({ ua: self.navigator.userAgent }), error_stack: JSON.stringify(detail || {})
    })
  }).catch(() => {});
}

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
      e.waitUntil(report(scan ? 'sw-scan-post' : 'sw-share-post', Object.assign(seen, { got: got || 'stored' })));
      const to = new URL('./', self.registration.scope);
      to.searchParams.set('shared', '1');
      if (scan) to.searchParams.set('scanned', 'share');
      if (got) to.searchParams.set('got', got);
      if (got && dl) to.searchParams.set('dl', '1');
      return Response.redirect(to.href, 303);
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
