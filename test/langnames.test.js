import { test } from 'node:test';
import assert from 'node:assert/strict';
import { langName, langList, showLanguages, hasHandName } from '../src/i18n/langnames.js';
import { readFileSync } from 'node:fs';

test('Inuktitut shows its own name beside the UI-language name in all 4 UI languages', () => {
  assert.equal(langName('iu', 'en'), 'Inuktitut (ᐃᓄᒃᑎᑐᑦ)');
  assert.equal(langName('iu', 'fr'), 'inuktitut (ᐃᓄᒃᑎᑐᑦ)');
  assert.equal(langName('iu', 'es'), 'inuktitut (ᐃᓄᒃᑎᑐᑦ)');
  assert.equal(langName('iu', 'zh-Hans'), '因纽特语（ᐃᓄᒃᑎᑐᑦ）');
  assert.equal(langName('iu-Latn', 'en'), 'Inuktitut');
});

test('lists join in the UI language and drop repeats', () => {
  assert.equal(langList(['en', 'iu', 'fr'], 'en'), 'English, Inuktitut (ᐃᓄᒃᑎᑐᑦ), and French');
  assert.equal(langList(['en', 'fr', 'en'], 'fr'), 'anglais et français');
  assert.equal(langList(['en', 'es'], 'zh-Hans'), '英语和西班牙语');
  assert.equal(langList(['en', 'fr', 'fr-CA'], 'en'), 'English and French');
});

test('a code the app has no name for still reads sensibly', () => {
  const n = langName('de', 'en');
  assert.ok(n === 'German' || n === 'de');
  assert.equal(langName('qqq-zz-bad!', 'en'), 'qqq-zz-bad!');
});

test('only lines with more than English show a languages row', () => {
  assert.equal(showLanguages(['en']), false);
  assert.equal(showLanguages([]), false);
  assert.equal(showLanguages(undefined), false);
  assert.equal(showLanguages(['en', 'iu']), true);
});

test('every language code in the crisis data has a hand-checked name', () => {
  for (const c of ['US', 'CA']) {
    const b = JSON.parse(readFileSync(new URL('../public/data/' + c + '.json', import.meta.url)));
    for (const l of b.crisisLines) for (const code of l.languages) {
      assert.ok(hasHandName(code), l.id + ' ' + code);
    }
    for (const l of b.crisisLines) for (const code of l.languagesSometimes || []) assert.ok(l.languages.includes(code), l.id + ' ' + code);
  }
  const nu = JSON.parse(readFileSync(new URL('../public/data/CA.json', import.meta.url))).crisisLines.find((l) => l.id === 'cl:nu-kamatsiaqtut');
  assert.ok(nu.languages.includes('iu'));
  assert.deepEqual(nu.languagesSometimes, ['iu', 'fr']);
});
