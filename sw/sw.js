// Service worker: makes the app open offline. Generated into dist/ at build time.
// App files are cache-first (versioned). Dataset files under data/ are not cached here:
// the app keeps the last good, hash-checked bundle in IndexedDB itself.
// It contacts another site only when the person saves a Leave quickly site in Settings: one GET to that
// https address (no cookies, no referrer, nothing read back), to learn whether it answers over https.
// Calendar entries: the page puts a generated .ics into the 'th-cal' cache under cal/<random>.ics and
// opens that URL; this worker answers it from the cache as text/calendar, so iPhone Safari shows its
// "Add to Calendar" sheet instead of a download. The event text never leaves the device.
const VERSION = '__VERSION__';
const CACHE = 'th-app-' + VERSION;
const PRECACHE = __PRECACHE__;
// Must match CAL_CACHE and CAL_TTL in src/ics.js.
const CAL_CACHE = 'th-cal';
const CAL_TTL = 10 * 60 * 1000;
const calHeld = new Map();
// Shown for a region page when offline (region pages are not cached).
const OFFLINE_REGION = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>Offline | Treatment Help</title></head><body><h1>You are offline</h1><p>This page of listings needs a connection. ' +
  'In immediate danger, call <a href="tel:911">911</a>. For a mental health or substance use crisis, call or text <a href="tel:988">988</a> (US and Canada).</p>' +
  '<p><a href="../">Open Treatment Help</a>: it works offline with your saved list and the last listings it loaded.</p></body></html>';
function calResponse(text) {
  // X-TH-Cal lets the page check that this worker has the route before it hands off.
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store', 'X-TH-Cal': '1' } });
}
// Leave quickly and Erase everything: forget any calendar file held in memory.
self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'cal-clear') calHeld.clear();
  if (d.type === 'exit-probe' && e.ports && e.ports[0]) e.waitUntil(exitProbe(d, e.ports[0]));
});
// Leave quickly site check: does this https address answer at all? An opaque (no-cors) answer is enough;
// a refused connection or bad certificate (twice, half a second apart) counts as "fail"; no answer within the
// time limit is "unknown", so a slow network never makes the app store plain http.
async function exitProbe(d, port) {
  let url = null;
  try { url = new URL(d.url); } catch { /* bad */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.origin === self.location.origin) { port.postMessage({ result: 'unknown' }); return; }
  const ms = Math.min(Math.max(Number(d.timeoutMs) || 4000, 1000), 8000);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  const get = () => fetch(url.href, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'follow', signal: ctl.signal });
  let result = 'fail';
  for (let i = 0; i < 2; i++) {
    try { await get(); result = 'ok'; break; } catch { if (ctl.signal.aborted) { result = 'unknown'; break; } }
    if (i === 0) await new Promise((r) => setTimeout(r, 500));
    if (ctl.signal.aborted) { result = 'unknown'; break; }
  }
  clearTimeout(timer);
  port.postMessage({ result });
}
async function pruneCal(c) {
  const cutoff = Date.now() - CAL_TTL;
  for (const k of await c.keys()) {
    const r = await c.match(k);
    if (!r || Number(r.headers.get('X-Created') || 0) < cutoff) await c.delete(k);
  }
  for (const [k, v] of calHeld) if (v.until <= Date.now()) calHeld.delete(k);
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('th-app-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => caches.open(CAL_CACHE).then(pruneCal))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.includes('/data/')) return; // network; app falls back to its own last good copy
  if (/\/cal\/[\w-]+\.ics$/.test(url.pathname)) {
    // Serve a calendar file the page made in the last 10 minutes. Expired files are deleted, never served.
    // Once Safari has opened it (a navigation), the file leaves the cache; a copy is kept in memory for a
    // minute in case Safari asks again while the Add sheet is up.
    e.respondWith(caches.open(CAL_CACHE).then(async (c) => {
      await pruneCal(c);
      const held = calHeld.get(url.pathname);
      if (held && held.until > Date.now()) return calResponse(held.text);
      const r = await c.match(url.pathname);
      if (!r) return new Response('', { status: 404 });
      const text = await r.text();
      if (e.request.mode === 'navigate') {
        await c.delete(url.pathname);
        calHeld.set(url.pathname, { text, until: Date.now() + 60 * 1000 });
        setTimeout(() => calHeld.delete(url.pathname), 60 * 1000);
      }
      return calResponse(text);
    }));
    return;
  }
  // Region pages are not cached (they are large). Offline, say so and point to the app, which is cached:
  // serving the app shell at /regions/ would break its relative paths.
  if (e.request.mode === 'navigate' && url.pathname.startsWith(new URL('regions/', self.registration.scope).pathname)) {
    e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE_REGION, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
    return;
  }
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('./', { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request)));
});
