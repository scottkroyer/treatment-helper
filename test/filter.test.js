import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filterPrograms, matchAudience, groupCrisisLines } from '../src/data/filter.js';

const US = JSON.parse(readFileSync(new URL('../public/data/US.json', import.meta.url)));
const CA = JSON.parse(readFileSync(new URL('../public/data/CA.json', import.meta.url)));

test('audience radio + youth checkbox', () => {
  const a = (gender, lgbtq, youth) => ({ gender, lgbtq, youth });
  assert.equal(matchAudience(a('women_only', 'none', 'adults_only'), 'women', false), true);
  assert.equal(matchAudience(a('any', 'none', 'adults_only'), 'women', false), false);
  assert.equal(matchAudience(a('unknown', 'unknown', 'unknown'), 'men', false), false, 'unknown never matches a restriction');
  assert.equal(matchAudience(a('unknown', 'unknown', 'unknown'), 'any', false), true, 'unknown shows under Any');
  assert.equal(matchAudience(a('any', 'affirming', 'adults_only'), 'lgbtq', false), true);
  assert.equal(matchAudience(a('women_only', 'none', 'youth_only'), 'women', true), true, 'youth combines with gender');
  assert.equal(matchAudience(a('women_only', 'none', 'adults_only'), 'women', true), false);
  assert.equal(matchAudience(a('any', 'none', 'youth_only'), 'any', false), false, 'youth-only programs hidden from adults');
  assert.equal(matchAudience(a('any', 'none', 'unknown'), 'any', true), false, 'unknown youth does not match youth filter');
});

test('Minnesota women-only programs from the dataset', () => {
  const all = filterPrograms(US.programs, { region: 'US-MN', need: 'any', audience: 'any', youth: false });
  assert.equal(all.length, 20);
  const women = filterPrograms(US.programs, { region: 'US-MN', need: 'any', audience: 'women', youth: false });
  assert.equal(women.length, 19, 'RADIAS audience is unknown in the dataset, so it is not shown as women-only');
  assert.equal(filterPrograms(US.programs, { region: 'US-MN', need: 'any', audience: 'men', youth: false }).length, 0);
  assert.equal(filterPrograms(US.programs, { region: 'US-WI', need: 'any', audience: 'any', youth: false }).length, 0);
  const both = filterPrograms(US.programs, { region: 'US-MN', need: 'both', audience: 'any', youth: false });
  assert.ok(both.length > 0 && both.length <= 20);
  assert.ok(both.every((p) => p.care.coOccurring === 'yes' || (p.care.substanceUse && p.care.mentalHealth)));
  const q = filterPrograms(US.programs, { region: 'US-MN', need: 'any', audience: 'any', youth: false, q: 'rochester' });
  assert.ok(q.length >= 2 && q.every((p) => /rochester/i.test(p.locality + p.name)));
});

test('crisis lines: national always, local only for the region', () => {
  const g = groupCrisisLines(US.crisisLines, 'US-MN', 'any', false);
  assert.ok(g.national.some((l) => l.id === 'cl:us-988'));
  assert.equal(g.national[0].priority >= g.national[g.national.length - 1].priority, true);
  const tx = groupCrisisLines(US.crisisLines, 'US-TX', 'any', false);
  assert.equal(tx.local.filter((l) => (l.scope.regions || []).includes('US-MN')).length, 0);
  const youth = groupCrisisLines(CA.crisisLines, 'CA-ON', 'any', true);
  const all = [...youth.forYou, ...youth.national, ...youth.local].map((l) => l.id);
  assert.equal(new Set(all).size, all.length, 'no line listed twice');
});

test('Canada: youth filter combines with gender and finds youth-only programs', () => {
  const ab = filterPrograms(CA.programs, { region: 'CA-AB', need: 'any', audience: 'any', youth: true });
  assert.ok(ab.length > 0);
  assert.ok(ab.every((p) => p.audience.youth === 'youth_only' || p.audience.youth === 'youth_and_adults'));
  const adults = filterPrograms(CA.programs, { region: 'CA-AB', need: 'any', audience: 'any', youth: false });
  assert.ok(adults.every((p) => p.audience.youth !== 'youth_only'), 'youth-only hidden without the checkbox');
  for (const aud of ['women', 'men', 'lgbtq']) {
    const r = filterPrograms(CA.programs, { region: 'CA-AB', need: 'any', audience: aud, youth: true });
    assert.ok(r.every((p) => p.audience.youth !== 'adults_only'));
  }
});
