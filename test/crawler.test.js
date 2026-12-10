import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crawlerFiles, SITE_URL } from '../vite.config.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('crawler files use the one site address', () => {
  const f = crawlerFiles('https://example.org/app/', '2026-12-10');
  assert.match(f['robots.txt'], /^User-agent: \*\nAllow: \/$/m);
  assert.match(f['robots.txt'], /Sitemap: https:\/\/example\.org\/app\/sitemap\.xml/);
  assert.match(f['sitemap.xml'], /<loc>https:\/\/example\.org\/app\/<\/loc><lastmod>2026-12-10<\/lastmod>/);
  assert.match(f['llms.txt'], /^# Treatment Help\n/);
  assert.match(f['llms.txt'], /call or text 988/);
  assert.ok(f['llms.txt'].includes('https://example.org/app/data/manifest.json'));
});

test('JSON-LD parses and matches og:url and SITE_URL', () => {
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(ld['@type'], 'WebApplication');
  assert.equal(ld.url, SITE_URL);
  assert.ok(html.includes('<meta property="og:url" content="' + SITE_URL + '">'));
  assert.ok(html.includes('<meta property="og:image" content="' + SITE_URL + 'og-image.png">'));
});

test('origin-trial meta tags: one per token, only base64 characters kept', async () => {
  const { originTrialMeta } = await import('../vite.config.js');
  assert.equal(originTrialMeta([]), '');
  assert.equal(originTrialMeta([{ origin: 'https://a.example', token: 'AbC+/9=="><script>' }]), '<meta http-equiv="origin-trial" content="AbC+/9==script">');
  assert.equal(originTrialMeta([{ token: 'A' }, { token: 'B' }]).split('\n').length, 2);
});
