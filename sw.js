/* XRPMan Terminal — minimal service worker.
 * Satisfies PWA installability (a fetch handler is required for the in-app
 * "Install App" button on Android) without ever serving stale app code:
 *   - Navigations  → network only. No stored index fallback: a cached shell
 *     is how installed users get stranded on an old build.
 *   - Everything else → straight to the network (no handler needed).
 *   - The app index is NEVER precached — it is a large single file, and
 *     caching it on every install stalled the worker takeover so long that
 *     it landed on top of the user's unlock (the first-open restart,
 *     diagnosed 2026-12-29). Freshness is the page's version gate's job;
 *     it settles before the lock screen, never after it.
 *   - A new worker WAITS for the next launch instead of taking over
 *     mid-session (no skipWaiting). On activation it purges old caches
 *     and claims clients, so the fresh worker is in place from the first
 *     navigation of the next open.
 * Bump CACHE only when this file's own logic or cache list changes —
 * never for an app-only release.
 */
const CACHE = 'xrpman-shell-v10';
const SHELL = ['/manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => {})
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
    event.respondWith(fetch(req));
  }
});
