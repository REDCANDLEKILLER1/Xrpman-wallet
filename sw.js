/* XRPMan Terminal — minimal service worker.
 * Satisfies PWA installability (a fetch handler is required for the in-app
 * "Install App" button on Android) and provides a graceful offline shell,
 * without ever serving stale market data or blocking app updates.
 *   - Navigations  → network-first, offline-fallback to cached shell.
 *   - Everything else → straight to the network.
 * Bump CACHE to invalidate the old shell on the next visit.
 */
const CACHE = 'xrpman-shell-v5';
const SHELL = ['/', '/index.html', '/manifest.json'];

// Let the page tell a waiting worker to take over immediately (force-update path).
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/index.html', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('/index.html').then((r) => r || caches.match('/')))
    );
  }
});
