// Leave quickly: where it goes, and checking a site the person picks.
// The stored URL is final (scheme decided when it was saved), so the button never waits or redirects through http.

// Default before the person picks their own. [Recommended to Scott, pending his choice.]
export const DEFAULT_EXIT_URL = 'https://www.google.com/';
const PROBE_MS = 4000;

/**
 * Turn what the person typed into a URL, or null if it can't be one.
 * "cbc.ca" -> https://cbc.ca/ ; keeps a typed http:// or https://, path and query. Other schemes are refused.
 * @returns {{url: string, typedHttp: boolean} | null}
 */
export function parseExitInput(raw, ownOrigin = '') {
  let s = String(raw || '').trim();
  if (!s || /\s/.test(s)) return null;
  const typedHttp = /^http:\/\//i.test(s);
  if (!/^https?:\/\//i.test(s)) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null; // ftp://, file://...
    s = 'https://' + s;
  }
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  // Needs a real host name: a dot, and no leading/trailing dot.
  const host = u.hostname;
  if (!host || !host.includes('.') || host.startsWith('.') || host.endsWith('.')) return null;
  // Leaving to this app would not leave: refuse its own host, whatever the scheme or a leading www.
  if (ownOrigin) {
    let own = '';
    try { own = new URL(ownOrigin).host; } catch { /* ignore */ }
    const bare = (h) => h.replace(/^www\./, '');
    if (own && bare(u.host) === bare(own)) return null;
  }
  u.hash = '';
  return { url: u.href, typedHttp };
}

/** The URL Leave quickly uses now: the saved one if it is still a plain web address, else the default. */
export function exitUrlFor(profile, ownOrigin = '') {
  const v = profile && profile.exitUrl;
  if (typeof v !== 'string' || !v) return DEFAULT_EXIT_URL;
  const p = parseExitInput(v, ownOrigin); // also refuses this app's own site (e.g. from an edited backup)
  return p && /^https?:\/\//i.test(v) ? new URL(v).href : DEFAULT_EXIT_URL;
}

function withScheme(url, scheme) { const u = new URL(url); u.protocol = scheme; return u.href; }

/**
 * Decide https or http for a site the person typed.
 * probe(httpsUrl) resolves 'ok' (an https answer came back), 'fail' (https failed twice), or 'unknown' (could not
 * check: offline, no service worker yet, or no answer in time).
 * A page can't test http from an https site, and a failed https request has many causes (a typo, a site that
 * blocks requests from other sites, a filter), so a failure never quietly switches to http: it keeps what the
 * person typed (https unless they typed http://) and says the site didn't answer.
 * @returns {Promise<{url: string, result: 'https'|'http'|'unreachable'|'unchecked'} | null>}
 */
export async function resolveExitUrl(raw, probe, ownOrigin = '') {
  const p = parseExitInput(raw, ownOrigin);
  if (!p) return null;
  const https = withScheme(p.url, 'https:');
  let r = 'unknown';
  try { r = await probe(https); } catch { r = 'unknown'; }
  if (r === 'ok') return { url: https, result: 'https' };
  if (r === 'fail') return p.typedHttp ? { url: withScheme(p.url, 'http:'), result: 'http' } : { url: https, result: 'unreachable' };
  // Not checked: keep what they typed (https unless they typed http://).
  return { url: p.typedHttp ? withScheme(p.url, 'http:') : https, result: 'unchecked' };
}

/**
 * Ask the service worker to try the https address once. The page's own security policy allows no outside
 * requests, so the check runs in the worker: one GET, no cookies, no referrer, nothing read back.
 */
export function probeViaWorker(httpsUrl, timeoutMs = PROBE_MS) {
  const sw = typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!sw || (typeof navigator.onLine === 'boolean' && !navigator.onLine)) return Promise.resolve('unknown');
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    // Give the worker its own timeout plus a little, in case it never answers (e.g. it was replaced).
    const t = setTimeout(() => { ch.port1.close(); resolve('unknown'); }, timeoutMs + 1500);
    ch.port1.onmessage = (e) => {
      clearTimeout(t); ch.port1.close();
      const r = e.data && e.data.result;
      if (r === 'fail' && typeof navigator.onLine === 'boolean' && !navigator.onLine) return resolve('unknown');
      resolve(r === 'ok' || r === 'fail' ? r : 'unknown');
    };
    try { sw.postMessage({ type: 'exit-probe', url: httpsUrl, timeoutMs }, [ch.port2]); } catch { clearTimeout(t); resolve('unknown'); }
  });
}

/**
 * A swipe that means "leave": fast, long and mostly sideways, in either direction (for left or right hands).
 * Slow drags, short flicks, scrolling (mostly up or down) and diagonal swipes don't count.
 * @param {{dx: number, dy: number, ms: number, width: number}} g  movement in CSS px, time in ms, viewport width
 */
export function isExitFling({ dx, dy, ms, width }) {
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (!(ms > 0) || ms > FLING_MAX_MS) return false;
  const need = Math.min(FLING_MAX_PX, Math.max(FLING_MIN_PX, (width || 0) * FLING_SHARE));
  return ax >= need && ay <= ax * 0.5 && ax / ms >= FLING_SPEED;
}
const FLING_SHARE = 0.4; // of the screen width
const FLING_MIN_PX = 120;
const FLING_MAX_PX = 280; // tablets: no need to cross half a wide screen
const FLING_MAX_MS = 450;
const FLING_SPEED = 0.5; // px per ms
