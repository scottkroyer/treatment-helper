// Service worker: makes the app open offline. Generated into dist/ at build time.
// App files are cache-first (versioned). Dataset files under data/ are not cached here:
// the app keeps the last good, hash-checked bundle in IndexedDB itself.
// This worker never contacts any other site.
// Calendar entries: the page puts a generated .ics into the 'th-cal' cache under cal/<random>.ics and
// opens that URL; this worker answers it from the cache as text/calendar, so iPhone Safari shows its
// "Add to Calendar" sheet instead of a download. The event text never leaves the device.
const VERSION = '__VERSION__';
const CACHE = 'th-app-' + VERSION;
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('th-app-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.includes('/data/')) return; // network; app falls back to its own last good copy
  if (/\/cal\/[\w-]+\.ics$/.test(url.pathname)) {
    e.respondWith(caches.open('th-cal').then((c) => c.match(url.pathname)).then((r) => r || new Response('', { status: 404 })));
    return;
  }
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('./', { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request)));
});
