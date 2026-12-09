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

test('real data: synonyms find programs by service', () => {
  const detox = find(US, 'US-MN', 'detox');
  assert.ok(detox.length > 10 && detox.every((p) => p.services.includes('withdrawal_management') || /\bdetox/i.test(p.name + ' ' + p.address)));
  const inpatient = find(US, 'US-MN', 'inpatient');
  const hosp = US.programs.filter((p) => p.region === 'US-MN' && p.status === 'active' && p.services.includes('inpatient_hospital'));
  assert.ok(hosp.every((p) => inpatient.includes(p) || p.audience.youth === 'youth_only'), 'hospital inpatient programs are found');
});

test('accents and apostrophes fold; name matches sort first', () => {
  const a = P({ id: 'a', name: 'Centre de réadaptation Wapan', region: 'X', status: 'active', care: {}, audience: {} });
  const b = P({ id: 'b', name: 'Lakeside Counseling', locality: 'Wapan Lake', region: 'X', status: 'active', care: { coOccurring: 'yes' }, audience: {} });
  const c = P({ id: 'c', name: 'River’s Shore', region: 'X', status: 'active', care: {}, audience: {} });
  const f = (q) => filterPrograms([a, b, c], { region: 'X', need: 'any', audience: 'any', youth: false, q }).map((p) => p.id);
  assert.deepEqual(f('readaptation'), ['a']);
  assert.deepEqual(f('wapan'), ['a', 'b'], 'name match beats co-occurring');
  assert.deepEqual(f('rivers shore'), ['c']);
});

test('filler words and Chinese leftovers never empty the list', () => {
  const p = P({ name: 'Valley Counseling', locality: 'Duluth', services: ['withdrawal_management'], postalCode: 'T2S 0L6' });
  for (const q of ['detox near me', '戒毒中心', 'centre de désintox', 'detox duluth', 'T2S0L6', 't2s 0l6']) assert.ok(matchQuery(p, parseQuery(q)) > 0, q);
  assert.equal(matchQuery(p, parseQuery('detox fargo')), 0, 'real words still must match');
  assert.equal(matchQuery(P({ name: 'Hope Clinic', services: ['inpatient_hospital'] }), parseQuery('hopi')), 0, 'short prefix of a long synonym stays literal');
  assert.ok(matchQuery(P({ name: 'X', services: ['sober_housing'] }), parseQuery('sober liv')) > 0, 'multi-word synonym while typing');
});

test('search over the largest region stays fast', () => {
  find(US, 'US-CA', 'x');
  const t0 = performance.now();
  for (const q of ['d', 'de', 'det', 'deto', 'detox', 'detox los', 'detox los angeles']) find(US, 'US-CA', q);
  assert.ok(performance.now() - t0 < 2000, 'seven keystrokes well under 2 s, even on a slow runner');
});

test('AA/NA and meeting words show the meetings hint', async () => {
  const { isMeetingQuery } = await import('../src/data/search.js');
  for (const q of ['AA', 'na meetings', 'Alcooliques Anonymes', 'alcohólicos anónimos', '匿名戒酒会', '12-step', 'A.A.', 'N.A. meetings', 'AA聚会', '聚会']) assert.ok(isMeetingQuery(q), q);
  for (const q of ['', 'detox', 'naltrexone', 'Saanich', 'aaron', '戒酒中心']) assert.equal(isMeetingQuery(q), false, q);
});
