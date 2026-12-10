import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildRegionPages } from '../scripts/region-pages.mjs';

const US = JSON.parse(readFileSync(new URL('../public/data/US.json', import.meta.url)));
const CA = JSON.parse(readFileSync(new URL('../public/data/CA.json', import.meta.url)));
const CSP = "default-src 'self'; script-src 'self'";
const pages = buildRegionPages({ US, CA }, { site: 'https://example.org/app/', csp: CSP });

test('one page per region plus an index', () => {
  assert.equal(Object.keys(pages).length, US.regions.length + CA.regions.length + 1);
  assert.ok(pages['regions/us-mn.html'] && pages['regions/ca-qc.html'] && pages['regions/index.html']);
  for (const r of [...US.regions, ...CA.regions]) assert.ok(pages['regions/index.html'].includes('href="' + r.code.toLowerCase() + '.html"'), r.code);
});

test('pages have no script, the app CSP, a canonical URL and the safety links', () => {
  for (const [f, h] of Object.entries(pages)) {
    assert.doesNotMatch(h, /<script/i, f);
    assert.ok(h.includes('content="' + CSP.replace(/'/g, '&#39;') + '"'), f);
    assert.ok(h.includes('<link rel="canonical" href="https://example.org/app/' + f.replace('index.html', '') + '">'), f);
    assert.ok(h.includes('href="https://www.google.com/"'), 'Leave quickly on ' + f);
  }
});

test('every listed program and crisis line is from the dataset, with crisis help first', () => {
  const h = pages['regions/us-mn.html'];
  const mn = US.programs.filter((p) => p.region === 'US-MN' && p.status === 'active');
  const shown = (h.match(/<article>/g) || []).length;
  assert.equal(shown, mn.length, 'every active MN program, youth-only included');
  assert.ok(h.indexOf('Crisis help') < h.indexOf('<article>'));
  assert.ok(h.includes('href="tel:911"') && h.includes('href="tel:988"'));
  assert.ok(h.includes('../?region=US-MN#find'));
  const ctl = US.crisisLines.find((l) => (l.contacts || []).some((c) => c.keyword));
  const kw = ctl.contacts.find((c) => c.keyword).keyword;
  assert.ok(h.includes('Text ' + kw + ' to'), 'text keywords kept');
  assert.ok(!/undefined|\[object Object\]|NaN/.test(Object.values(pages).join('')), 'no missing fields printed');
});
