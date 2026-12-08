import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseExitInput, exitUrlFor, resolveExitUrl, DEFAULT_EXIT_URL } from '../src/exit.js';
import * as S from '../src/store/state.js';

test('typed site becomes a URL; odd input is refused', () => {
  assert.deepEqual(parseExitInput('  cbc.ca '), { url: 'https://cbc.ca/', typedHttp: false });
  assert.deepEqual(parseExitInput('http://Example.com/news?x=1#top'), { url: 'http://example.com/news?x=1', typedHttp: true });
  assert.equal(parseExitInput('HTTPS://weather.gc.ca').url, 'https://weather.gc.ca/');
  for (const bad of ['', 'not a site', 'localhost', 'javascript:alert(1)', 'ftp://x.com', 'file:///etc', 'https://u:p@x.com', '.com', 'data:text/html,x', 'mailto:a@b.com']) {
    assert.equal(parseExitInput(bad), null, bad);
  }
  assert.equal(parseExitInput('https://app.example.org/x', 'https://app.example.org'), null, 'own site is refused');
});

test('https is used when it answers, http when it does not, typed choice when it cannot be checked', async () => {
  const seen = [];
  const probe = (r) => async (u) => { seen.push(u); return r; };
  assert.deepEqual(await resolveExitUrl('http://x.com/a', probe('ok')), { url: 'https://x.com/a', result: 'https' });
  assert.equal(seen[0], 'https://x.com/a', 'only the https address is probed');
  assert.deepEqual(await resolveExitUrl('x.com', probe('fail')), { url: 'https://x.com/', result: 'unreachable' }, 'a failure never quietly switches to http');
  assert.deepEqual(await resolveExitUrl('http://x.com', probe('fail')), { url: 'http://x.com/', result: 'http' }, 'typed http is kept');
  assert.deepEqual(await resolveExitUrl('x.com', probe('unknown')), { url: 'https://x.com/', result: 'unchecked' });
  assert.deepEqual(await resolveExitUrl('http://x.com', probe('unknown')), { url: 'http://x.com/', result: 'unchecked' });
  assert.deepEqual(await resolveExitUrl('x.com', async () => { throw new Error('x'); }), { url: 'https://x.com/', result: 'unchecked' });
  assert.equal(await resolveExitUrl('nope', probe('ok')), null);
});

test('Leave quickly falls back to the default for anything but a plain web address', () => {
  assert.equal(exitUrlFor({}), DEFAULT_EXIT_URL);
  assert.equal(exitUrlFor({ exitUrl: 'http://x.com/' }), 'http://x.com/');
  assert.equal(exitUrlFor({ exitUrl: 'javascript:alert(1)' }), DEFAULT_EXIT_URL);
  assert.equal(exitUrlFor({ exitUrl: 'https://a:b@x.com/' }), DEFAULT_EXIT_URL);
  assert.equal(exitUrlFor({ exitUrl: 42 }), DEFAULT_EXIT_URL);
  assert.equal(exitUrlFor({ exitUrl: 'https://me.github.io/app/' }, 'https://me.github.io'), DEFAULT_EXIT_URL, 'never the app itself');
});

test('saved and restored state keeps only a web address for the exit site', () => {
  assert.equal(S.emptyState().profile.exitUrl, '');
  assert.equal(S.normalize({ profile: { exitUrl: 'https://cbc.ca/' } }).profile.exitUrl, 'https://cbc.ca/');
  assert.equal(S.normalize({ profile: { exitUrl: 'javascript:alert(1)' } }, { restore: true }).profile.exitUrl, '');
  assert.equal(S.normalize({ profile: { exitUrl: { x: 1 } } }).profile.exitUrl, '');
});

test("the app's own host is refused whatever the scheme or www", () => {
  assert.equal(parseExitInput('http://me.github.io/app', 'https://me.github.io'), null);
  assert.equal(parseExitInput('www.me.github.io', 'https://me.github.io'), null);
  assert.ok(parseExitInput('other.github.io', 'https://me.github.io'));
});

test('a restored site that Leave quickly could not use is dropped, so the device keeps its own', () => {
  for (const bad of ['https://', 'https://localhost/', 'https://intranet/']) assert.equal(S.normalize({ profile: { exitUrl: bad } }).profile.exitUrl, '', bad);
});
