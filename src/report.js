// The About page's report form: sends a problem or suggestion to the site's own /api/report
// (a Cloudflare Worker, see worker/), which opens a GitHub issue. No account needed.
// Sent: only the kind, the text the person typed, the app version and the UI language.
// Nothing saved in the app goes with it, and the text is never stored on the device.

export const REPORT = {
  // On since the Worker went live (2026-12-12). false shows only the GitHub link on About.
  enabled: true,
  endpoint: '/api/report', // same origin, so the page's CSP (connect-src 'self') allows it
  public: false, // reports go to a private repository (scottkroyer/treatment-helper-maint); true shows the "public" warning instead
};
export const MIN_TEXT = 10;
export const MAX_TEXT = 4000;

/* global __APP_VERSION__ */
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

/** What goes over the wire. website is the hidden honeypot field (empty unless a bot filled it). */
export function reportPayload({ kind, text, lang, website = '' }) {
  return { kind, text: String(text || '').trim(), version: APP_VERSION, lang, website };
}

/** Local check before sending. Returns '' when fine, else an i18n key suffix. */
export function reportProblem({ kind, text }) {
  if (kind !== 'problem' && kind !== 'suggestion') return 'kind';
  const n = String(text || '').trim().length;
  if (n < MIN_TEXT) return 'short';
  if (n > MAX_TEXT) return 'long';
  return '';
}

/** Sends the report. Resolves to { ok, url? } or { ok: false, code, detail? } ('offline', 'busy', 'short', 'long', 'links', 'maybe', 'fail'). */
// Longer than the Worker's own 10-second limit on GitHub, so a slow GitHub ends in the Worker's answer, not here.
export async function sendReport(payload, fetchFn = fetch, timeoutMs = 25000) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(REPORT.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'omit',
      cache: 'no-store',
      // Not 'no-referrer': that makes the browser send "Origin: null", which the Worker refuses.
      // strict-origin sends only this site's address, never the page or #view.
      referrerPolicy: 'strict-origin',
      signal: ctl ? ctl.signal : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch { /* not JSON, e.g. a 404 page */ }
    if (res.ok && data && data.ok) return { ok: true, url: typeof data.url === 'string' && /^https:\/\/github\.com\//.test(data.url) ? data.url : '' };
    if (res.status === 429) return { ok: false, code: data && data.code === 'daily' ? 'daily' : 'busy' };
    if (data && ['short', 'long', 'links', 'maybe'].includes(data.code)) return { ok: false, code: data.code };
    // A short reason for the person to pass on (e.g. 'upstream', 'config', 'HTTP 404'); never shown as the main message.
    const detail = data && typeof data.code === 'string' && /^[a-z]{2,20}$/.test(data.code) ? data.code : res.ok ? 'badreply' : 'HTTP ' + res.status; // badreply: a 200 that isn't the Worker (e.g. the site's own page)
    return { ok: false, code: 'fail', detail };
  } catch {
    // Offline: it never left. Otherwise (timeout, dropped connection) the Worker may already have made the issue.
    return { ok: false, code: typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'maybe' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
