// Cloudflare Worker: turns the app's "Report a problem or make a suggestion" form into a GitHub issue.
// The person needs no account. The GitHub token lives only here, as a Worker secret.
//
// Privacy: the Worker reads only the JSON fields below. It does not read, log or store the
// visitor's IP address, cookies or headers (apart from Origin, Content-Type and Content-Length
// for the checks), and the issue holds only what the person typed plus the kind, app version
// and language. Spam guard: same-origin check, size limits, a hidden honeypot field, a link cap and one site-wide rate limit (not per IP).
//
// Config (wrangler.toml [vars] and secrets):
//   GITHUB_TOKEN   secret. Fine-grained token: this one repository, Issues read and write, nothing else.
//   REPO           "owner/name" the issues go to.
//   ALLOWED_ORIGIN "https://treatmenthelp.org" (comma-separated for more than one).
//   LABELS         optional, comma-separated labels added to every report, e.g. "from-app".
//   SHOW_LINK      "true" to send back the issue's address (only for a public repository).
//   LIMITER        optional rate limit binding ([[ratelimits]] in wrangler.toml).
//   COUNTS         optional KV namespace for a daily cap on issues (one counter per day, no visitor data).
//   DAILY_MAX      the daily cap when COUNTS is bound (default 50).

import { checkReport, buildIssue, LIMITS } from './lib.js';

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

/** The body as text, or null once it passes max bytes, without reading the rest (no Content-Length on some HTTP/2 requests). */
async function readCapped(request, max) {
  if (!request.body) return '';
  const reader = request.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(n); let o = 0;
  for (const p of parts) { all.set(p, o); o += p.byteLength; }
  return new TextDecoder().decode(all);
}

function list(v) { return String(v || '').split(',').map((s) => s.trim()).filter(Boolean); }

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return json(405, { ok: false, code: 'method' });
    const origins = list(env.ALLOWED_ORIGIN);
    if (!origins.includes(request.headers.get('Origin') || '')) return json(403, { ok: false, code: 'origin' });
    if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) return json(415, { ok: false, code: 'bad' });
    if (!env.GITHUB_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(env.REPO || '')) return json(503, { ok: false, code: 'config' });

    const len = request.headers.get('Content-Length');
    if (len !== null && !(Number(len) <= LIMITS.maxBody)) return json(413, { ok: false, code: 'long' });
    const raw = await readCapped(request, LIMITS.maxBody);
    if (raw === null) return json(413, { ok: false, code: 'long' });
    let body;
    try { body = JSON.parse(raw); } catch { return json(400, { ok: false, code: 'bad' }); }
    const r = checkReport(body);
    // Honeypot filled: pretend it went through, so a bot learns nothing.
    if (!r.ok && r.code === 'spam') return json(200, { ok: true });
    if (!r.ok) return json(400, r);

    // One limit for the whole site, not per person, so no IP address is used.
    if (env.LIMITER) {
      let success = true;
      try { ({ success } = await env.LIMITER.limit({ key: 'all-reports' })); } catch { /* limiter down: let it through */ }
      if (!success) return json(429, { ok: false, code: 'busy' });
    }

    // A daily cap, so a script that gets past the checks above can open at most DAILY_MAX issues a day.
    // KV is eventually consistent, so the cap is approximate. Only a date-keyed count is stored.
    let dayKey = '', used = 0;
    if (env.COUNTS) {
      dayKey = 'day:' + new Date().toISOString().slice(0, 10);
      try { used = Number(await env.COUNTS.get(dayKey)) || 0; } catch { /* KV down: no cap */ }
      const n = env.DAILY_MAX != null && env.DAILY_MAX !== '' ? Number(env.DAILY_MAX) : NaN;
      const max = Number.isFinite(n) ? n : 50; // "0" pauses reports; a typo falls back to 50
      if (!(used < max)) return json(429, { ok: false, code: 'daily' });
    }

    const issue = buildIssue(r.report, list(env.LABELS));
    let gh;
    try {
      gh = await fetch('https://api.github.com/repos/' + env.REPO + '/issues', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + env.GITHUB_TOKEN,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'treatment-help-report-worker',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(issue),
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      // A timeout may still have made the issue: count it, and tell the person not to resend straight away.
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
        if (dayKey) { try { await env.COUNTS.put(dayKey, String(used + 1), { expirationTtl: 172800 }); } catch { /* ignore */ } }
        return json(504, { ok: false, code: 'maybe' });
      }
      return json(502, { ok: false, code: 'upstream' });
    }
    if (!gh.ok) return json(502, { ok: false, code: 'upstream' });
    if (dayKey) { try { await env.COUNTS.put(dayKey, String(used + 1), { expirationTtl: 172800 }); } catch { /* ignore */ } }
    const made = await gh.json().catch(() => ({}));
    return json(200, env.SHOW_LINK === 'true' && typeof made.html_url === 'string' ? { ok: true, url: made.html_url } : { ok: true });
  },
};
