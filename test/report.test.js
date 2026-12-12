import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/report.js';
import { checkReport, buildIssue, LIMITS } from '../worker/lib.js';
import { REPORT, reportPayload, reportProblem, sendReport } from '../src/report.js';

const good = { kind: 'problem', text: 'The Find page shows nothing for Yukon.', version: '0.1.0+abc1234', lang: 'en', website: '' };

test('checkReport accepts a normal report and keeps only the known fields', () => {
  const r = checkReport({ ...good, extra: 'x', ip: '1.2.3.4' });
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(r.report).sort(), ['kind', 'lang', 'text', 'version']);
  assert.equal(checkReport({ ...good, kind: 'suggestion' }).ok, true);
});

test('checkReport rejects bots, bad kinds and bad lengths', () => {
  assert.equal(checkReport({ ...good, website: 'http://spam' }).code, 'spam');
  assert.equal(checkReport({ ...good, text: 'see http://a http://b http://c www.d.com' }).code, 'links');
  assert.equal(checkReport({ ...good, text: 'two https://www.a.org and https://www.b.org links' }).ok, true, 'each address counts once');
  assert.equal(checkReport({ ...good, kind: 'enhancement' }).code, 'bad');
  assert.equal(checkReport({ ...good, kind: '__proto__' }).code, 'bad');
  assert.equal(checkReport({ ...good, text: '   short  ' }).code, 'short');
  assert.equal(checkReport({ ...good, text: 'x'.repeat(LIMITS.maxText + 1) }).code, 'long');
  assert.equal(checkReport(null).code, 'bad');
  assert.equal(checkReport([]).code, 'bad');
});

test('checkReport replaces odd version and language values', () => {
  const r = checkReport({ ...good, version: '<script>', lang: 'de' }).report;
  assert.equal(r.version, 'unknown');
  assert.equal(r.lang, 'unknown');
});

test('buildIssue fences the text so it cannot break out, ping people or run markdown', () => {
  const text = 'Hi @scottkroyer\n```\n# heading\n![img](http://x/y.png)\n````';
  const { title, body } = buildIssue({ kind: 'suggestion', text, version: '1', lang: 'fr' });
  assert.match(title, /^Suggestion from the app: /);
  assert.ok(!/@scottkroyer/.test(title), 'mention in title is broken');
  const fence = body.match(/^(`{5,})text$/m);
  assert.ok(fence, 'fence longer than any backtick run in the text');
  assert.ok(body.trimEnd().endsWith('\n' + fence[1]));
  assert.ok(body.includes(text));
});

test('checkReport strips invisible direction and zero-width marks, but keeps emoji joins', () => {
  assert.equal(checkReport({ ...good, text: 'abc\u202Eevil\u200Bdef text' }).report.text, 'abcevildef text');
  const fam = '👨‍👩‍👧 family emoji stays whole';
  assert.equal(checkReport({ ...good, text: fam }).report.text, fam);
});

test('buildIssue cuts a joined emoji whole, too', () => {
  const fam = '👨‍👩‍👧';
  const { title } = buildIssue({ kind: 'problem', text: 'a'.repeat(59) + fam + fam, version: '1', lang: 'en' });
  assert.ok(title.endsWith('a' + fam + '…'));
});

test('buildIssue never cuts an emoji in half', () => {
  const { title } = buildIssue({ kind: 'problem', text: 'a'.repeat(59) + '😀😀 more', version: '1', lang: 'en' });
  assert.ok(title.endsWith('a😀…'));
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(title), 'no lone surrogate');
});

test('buildIssue title is the first line, cut at 60 characters', () => {
  const { title } = buildIssue({ kind: 'problem', text: '\n' + 'a'.repeat(80) + '\nmore', version: '1', lang: 'en' });
  assert.equal(title, 'Problem from the app: ' + 'a'.repeat(60) + '…');
});

const ENV = { GITHUB_TOKEN: 'tok', REPO: 'o/r', ALLOWED_ORIGIN: 'https://treatmenthelp.org', LABELS: 'from-app', SHOW_LINK: 'true' };
function req(body, headers = {}) {
  return new Request('https://treatmenthelp.org/api/report', {
    method: 'POST',
    headers: { Origin: 'https://treatmenthelp.org', 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(typeof body === 'string' ? body : JSON.stringify(body))), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
test('worker accepts a report sent without Content-Length', async () => {
  await withFetch(async () => {
    const h = new Headers({ Origin: 'https://treatmenthelp.org', 'Content-Type': 'application/json' });
    const res = await worker.fetch(new Request('https://treatmenthelp.org/api/report', { method: 'POST', headers: h, body: JSON.stringify(good) }), ENV);
    assert.equal(res.status, 200);
  }, async () => new Response('{}', { status: 201 }));
});

async function withFetch(fn, impl) {
  const orig = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return impl(url, init); };
  try { return await fn(calls); } finally { globalThis.fetch = orig; }
}

test('worker opens a GitHub issue with only the report, and returns its link when allowed', async () => {
  await withFetch(async (calls) => {
    const res = await worker.fetch(req(good, { 'CF-Connecting-IP': '9.9.9.9' }), ENV);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, url: 'https://github.com/o/r/issues/7' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.github.com/repos/o/r/issues');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok');
    const sent = JSON.parse(calls[0].init.body);
    assert.deepEqual(Object.keys(sent).sort(), ['body', 'labels', 'title']);
    assert.deepEqual(sent.labels, ['from-app']);
    assert.ok(!calls[0].init.body.includes('9.9.9.9'), 'no IP address in the issue');
  }, async () => new Response(JSON.stringify({ html_url: 'https://github.com/o/r/issues/7' }), { status: 201 }));
});

test('worker hides the link unless SHOW_LINK is true', async () => {
  await withFetch(async () => {
    const res = await worker.fetch(req(good), { ...ENV, SHOW_LINK: '' });
    assert.deepEqual(await res.json(), { ok: true });
  }, async () => new Response(JSON.stringify({ html_url: 'https://github.com/o/r/issues/7' }), { status: 201 }));
});

test('worker refuses other sites, other methods, non-JSON, missing config and big bodies', async () => {
  await withFetch(async (calls) => {
    assert.equal((await worker.fetch(req(good, { Origin: 'https://evil.example' }), ENV)).status, 403);
    assert.equal((await worker.fetch(new Request('https://treatmenthelp.org/api/report'), ENV)).status, 405);
    assert.equal((await worker.fetch(req(good, { 'Content-Type': 'text/plain' }), ENV)).status, 415);
    assert.equal((await worker.fetch(req(good), { ...ENV, GITHUB_TOKEN: '' })).status, 503);
    assert.equal((await worker.fetch(req(good), { ...ENV, REPO: 'o/r/../x' })).status, 503);
    assert.equal((await worker.fetch(req('x'.repeat(LIMITS.maxBody + 1)), ENV)).status, 413);
    assert.equal((await worker.fetch(req(JSON.stringify({ ...good, text: '中'.repeat(12000) })), ENV)).status, 413, 'limit is in bytes');
    assert.equal((await worker.fetch(req('{not json'), ENV)).status, 400);
    const noLen = req(good); const h = new Headers(noLen.headers); h.delete('Content-Length');
    assert.equal((await worker.fetch(new Request(noLen.url, { method: 'POST', headers: h, body: JSON.stringify({ ...good, text: '中'.repeat(12000) }) }), ENV)).status, 413, 'no Content-Length: stops reading at the cap');
    assert.equal((await worker.fetch(req({ ...good, text: 'hi' }), ENV)).status, 400);
    assert.equal(calls.length, 0);
  }, async () => { throw new Error('should not call GitHub'); });
});

test('worker answers spam with a quiet success and never calls GitHub', async () => {
  await withFetch(async (calls) => {
    const res = await worker.fetch(req({ ...good, website: 'x' }), ENV);
    assert.equal(res.status, 200);
    assert.equal(calls.length, 0);
  }, async () => { throw new Error('should not call GitHub'); });
});

test('worker rate limit uses one site-wide key, not an IP address', async () => {
  const keys = [];
  const LIMITER = { limit: async ({ key }) => { keys.push(key); return { success: false }; } };
  await withFetch(async (calls) => {
    const res = await worker.fetch(req(good, { 'CF-Connecting-IP': '9.9.9.9' }), { ...ENV, LIMITER });
    assert.equal(res.status, 429);
    assert.deepEqual(keys, ['all-reports']);
    assert.equal(calls.length, 0);
  }, async () => { throw new Error('should not call GitHub'); });
});

test('worker reports a GitHub failure without details', async () => {
  await withFetch(async () => {
    const res = await worker.fetch(req(good), ENV);
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { ok: false, code: 'upstream' });
  }, async () => new Response('{"message":"Bad credentials"}', { status: 401 }));
});

test('client: local checks and payload', () => {
  assert.equal(reportProblem({ kind: '', text: 'long enough text' }), 'kind');
  assert.equal(reportProblem({ kind: 'problem', text: ' tiny ' }), 'short');
  assert.equal(reportProblem({ kind: 'suggestion', text: 'long enough text' }), '');
  const p = reportPayload({ kind: 'problem', text: '  hello there  ', lang: 'es' });
  assert.deepEqual(Object.keys(p).sort(), ['kind', 'lang', 'text', 'version', 'website']);
  assert.equal(p.text, 'hello there');
  assert.equal(REPORT.endpoint.startsWith('/'), true, 'same origin, so the CSP allows it');
});

test('client: sendReport maps answers to messages and only trusts github.com links', async () => {
  const answer = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  assert.deepEqual(await sendReport({}, answer(200, { ok: true, url: 'https://github.com/o/r/issues/1' })), { ok: true, url: 'https://github.com/o/r/issues/1' });
  assert.deepEqual(await sendReport({}, answer(200, { ok: true, url: 'javascript:alert(1)' })), { ok: true, url: '' });
  assert.equal((await sendReport({}, answer(429, { ok: false, code: 'busy' }))).code, 'busy');
  assert.equal((await sendReport({}, answer(429, { ok: false, code: 'daily' }))).code, 'daily');
  assert.equal((await sendReport({}, answer(400, { ok: false, code: 'short' }))).code, 'short');
  assert.equal((await sendReport({}, answer(400, { ok: false, code: 'links' }))).code, 'links');
  assert.equal((await sendReport({}, answer(404, '<html>Not found</html>'))).code, 'fail');
  assert.equal((await sendReport({}, answer(404, '<html>Not found</html>'))).detail, 'HTTP 404');
  assert.equal((await sendReport({}, answer(502, { ok: false, code: 'upstream' }))).detail, 'upstream');
  assert.equal((await sendReport({}, async () => { throw new TypeError('network'); })).code, 'maybe', 'may have reached the Worker');
  let init;
  await sendReport({ a: 1 }, async (u, i) => { init = i; return new Response('{"ok":true}'); });
  assert.equal(init.method, 'POST');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.referrerPolicy, 'strict-origin', 'no-referrer would make the browser send Origin: null');
});

test('report form text exists in all four languages', async () => {
  const { _tables } = await import('../src/i18n/index.js');
  const en = Object.keys(_tables.en).filter((k) => k.startsWith('about.') || k === 'set.privReport');
  assert.ok(en.includes('about.kind.suggestion'));
  for (const [lang, tb] of Object.entries(_tables)) for (const k of en) assert.ok(tb[k], lang + ' ' + k);
  assert.equal(_tables.en['about.kind.suggestion'], 'A suggestion', 'Scott: enhancement requests are called suggestions');
});

test('worker answers a network failure to GitHub or the limiter with JSON, not a crash', async () => {
  await withFetch(async () => {
    const res = await worker.fetch(req(good), ENV);
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { ok: false, code: 'upstream' });
  }, async () => { throw new TypeError('network'); });
  await withFetch(async () => {
    const LIMITER = { limit: async () => { throw new Error('down'); } };
    assert.equal((await worker.fetch(req(good), { ...ENV, LIMITER })).status, 200);
  }, async () => new Response('{}', { status: 201 }));
});

test('worker daily cap counts per date only and stops at DAILY_MAX', async () => {
  const store = new Map();
  const COUNTS = { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } };
  await withFetch(async (calls) => {
    for (let i = 0; i < 3; i++) assert.equal((await worker.fetch(req(good), { ...ENV, COUNTS, DAILY_MAX: '2' })).status, i < 2 ? 200 : 429);
    assert.equal((await (await worker.fetch(req(good), { ...ENV, COUNTS, DAILY_MAX: '2' })).json()).code, 'daily');
    assert.equal(calls.length, 2);
    const keys = [...store.keys()];
    assert.ok(keys.every((k) => /^(day:\d{4}-\d\d-\d\d|min:\d{4}-\d\d-\d\dT\d\d:\d\d)$/.test(k)), keys.join());
    assert.equal(store.get('day:' + new Date().toISOString().slice(0, 10)), '2');
  }, async () => new Response('{}', { status: 201 }));
});

test('buildIssue keeps titles under GitHub\'s limit even with many combining marks', () => {
  const { title } = buildIssue({ kind: 'problem', text: ('a' + '\u0301'.repeat(10)).repeat(60), version: '1', lang: 'en' });
  assert.ok(title.length < 256, String(title.length));
});

test('worker main module exports only the handler (Workers treat named exports as entrypoints)', async () => {
  assert.deepEqual(Object.keys(await import('../worker/report.js')), ['default']);
});

test('buildIssue title stays under 256 even when full of @ and combining marks', () => {
  const { title } = buildIssue({ kind: 'suggestion', text: ('@' + '\u0301\u0301').repeat(80), version: '1', lang: 'en' });
  assert.ok(title.length <= 200, String(title.length));
});

test('worker: DAILY_MAX "0" pauses reports; a GitHub timeout says it may have been sent and counts', async () => {
  const store = new Map();
  const COUNTS = { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } };
  await withFetch(async (calls) => {
    assert.equal((await (await worker.fetch(req(good), { ...ENV, COUNTS, DAILY_MAX: '0' })).json()).code, 'daily');
    assert.equal(calls.length, 0);
  }, async () => new Response('{}', { status: 201 }));
  await withFetch(async () => {
    const res = await worker.fetch(req(good), { ...ENV, COUNTS });
    assert.equal(res.status, 504);
    assert.equal((await res.json()).code, 'maybe');
    assert.equal(store.get('day:' + new Date().toISOString().slice(0, 10)), '1');
  }, async () => { throw new DOMException('timed out', 'TimeoutError'); });
  assert.equal((await sendReport({}, async () => new Response('{"ok":false,"code":"maybe"}', { status: 504 }))).code, 'maybe');
});

test('link cap counts comma-joined links; DAILY_MAX typo falls back to 50', async () => {
  assert.equal(checkReport({ ...good, text: 'http://a.x,http://b.x,http://c.x,http://d.x' }).code, 'links');
  const store = new Map();
  const COUNTS = { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } };
  await withFetch(async () => {
    assert.equal((await worker.fetch(req(good), { ...ENV, COUNTS, DAILY_MAX: 'fifty' })).status, 200);
  }, async () => new Response('{}', { status: 201 }));
});

test('worker minute cap (KV) answers busy', async () => {
  const store = new Map();
  const COUNTS = { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } };
  await withFetch(async (calls) => {
    const env = { ...ENV, COUNTS, MINUTE_MAX: '1' };
    assert.equal((await worker.fetch(req(good), env)).status, 200);
    const res = await worker.fetch(req(good), env);
    // Two calls can straddle a minute boundary; then both pass.
    if (res.status !== 200) { assert.equal(res.status, 429); assert.equal((await res.json()).code, 'busy'); assert.equal(calls.length, 1); }
  }, async () => new Response('{}', { status: 201 }));
});

test('worker refuses (unavailable) when KV can\'t be read, instead of dropping the caps', async () => {
  const COUNTS = { get: async () => { throw new Error('quota'); }, put: async () => {} };
  await withFetch(async (calls) => {
    const res = await worker.fetch(req(good), { ...ENV, COUNTS });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'unavailable');
    assert.equal(calls.length, 0);
    assert.equal((await sendReport({}, async () => new Response('{"ok":false,"code":"unavailable"}', { status: 503 }))).code, 'fail', 'app shows "use GitHub below"');
  }, async () => new Response('{}', { status: 201 }));
});

test('worker accepts the www origin when ALLOWED_ORIGIN lists both', async () => {
  await withFetch(async () => {
    const env = { ...ENV, ALLOWED_ORIGIN: 'https://treatmenthelp.org, https://www.treatmenthelp.org' };
    assert.equal((await worker.fetch(req(good, { Origin: 'https://www.treatmenthelp.org' }), env)).status, 200);
    assert.equal((await worker.fetch(req(good, { Origin: 'https://evil.treatmenthelp.org' }), env)).status, 403);
  }, async () => new Response('{}', { status: 201 }));
});
