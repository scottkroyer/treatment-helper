import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fold, parseQuery, matchQuery } from '../src/data/search.js';
import { filterPrograms } from '../src/data/filter.js';

const US = JSON.parse(readFileSync(new URL('../public/data/US.json', import.meta.url)));
const CA = JSON.parse(readFileSync(new URL('../public/data/CA.json', import.meta.url)));
const find = (data, region, q) => filterPrograms(data.programs, { region, need: 'any', audience: 'any', youth: false, q });
const P = (o) => ({ name: '', services: [], ...o });

test('fold ignores case, accents and punctuation', () => {
  assert.equal(fold('Centre de réadaptation Wapan'), 'centre de readaptation wapan');
  assert.equal(fold('Lac Écho – (Portage)'), 'lac echo portage');
  assert.equal(fold('戒毒 中心'), '戒毒 中心');
});

test('every word must match, in any order, at word starts', () => {
  const p = P({ name: 'Hope Recovery Center', locality: 'Minneapolis', postalCode: '55401' });
  const m = (q) => matchQuery(p, parseQuery(q));
  assert.equal(m('minneapolis recovery'), 1);
  assert.equal(m('recov'), 2, 'name prefix ranks as a name match');
  assert.equal(m('554'), 1, 'postal code prefix');
  assert.equal(m('covery'), 0, 'not mid-word');
  assert.equal(m('recovery duluth'), 0);
  assert.equal(m(''), 1);
});

test('synonyms in four languages map to services', () => {
  const p = P({ name: 'Valley Counseling', services: ['withdrawal_management', 'buprenorphine'] });
  for (const q of ['detox', 'Désintox', 'desintoxicación', '戒毒', 'deto', 'suboxone', 'MAT']) {
    assert.ok(matchQuery(p, parseQuery(q)) > 0, q);
  }
  assert.equal(matchQuery(p, parseQuery('methadone')), 0);
  assert.equal(matchQuery(p, parseQuery('rehab')), 0);
});

test('Chinese runs split on known synonyms; multi-word synonyms stay together', () => {
  assert.deepEqual(parseQuery('戒毒门诊').map((t) => t.text), ['戒毒', '门诊']);
  assert.deepEqual(parseQuery('Sober Living Duluth').map((t) => t.text), ['sober living', 'duluth']);
  assert.deepEqual(parseQuery('rehab洛杉矶').map((t) => t.text), ['rehab', '洛杉矶']);
});

test('real data: accents, names first, synonyms', () => {
  assert.ok(find(CA, 'CA-QC', 'readaptation wapan').some((p) => p.name === 'Centre de réadaptation Wapan'));
  const roch = find(US, 'US-MN', 'rochester');
  assert.ok(roch.length >= 2);
  const detox = find(US, 'US-MN', 'detox');
  assert.ok(detox.length > 10 && detox.every((p) => p.services.includes('withdrawal_management') || /\bdetox/i.test(p.name + ' ' + p.address)));
  // A program searched by name comes before programs that only match on city or service.
  const named = find(US, 'US-MN', 'hazelden');
  assert.ok(named.length && /hazelden/i.test(named[0].name + named[0].orgName));
});

test('search over the largest region stays fast', () => {
  find(US, 'US-CA', 'x');
  const t0 = performance.now();
  for (const q of ['d', 'de', 'det', 'deto', 'detox', 'detox los', 'detox los angeles']) find(US, 'US-CA', q);
  assert.ok(performance.now() - t0 < 500, 'seven keystrokes under 500 ms');
});

test('AA/NA and meeting words show the meetings hint', async () => {
  const { isMeetingQuery } = await import('../src/data/search.js');
  for (const q of ['AA', 'na meetings', 'Alcooliques Anonymes', 'alcohólicos anónimos', '匿名戒酒会', '12-step']) assert.ok(isMeetingQuery(q), q);
  for (const q of ['', 'detox', 'naltrexone', 'Saanich', 'aaron']) assert.equal(isMeetingQuery(q), false, q);
});
