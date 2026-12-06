import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _tables, t, setLang, setCountry, detectLang } from '../src/i18n/index.js';
import { buildIcs } from '../src/ics.js';

test('every language has every English key', () => {
  const en = Object.keys(_tables.en);
  for (const [lang, tb] of Object.entries(_tables)) {
    const missing = en.filter((k) => !(k in tb));
    assert.deepEqual(missing, [], lang + ' missing keys');
  }
});

test('country overrides and fallbacks', () => {
  setLang('fr'); setCountry('CA');
  assert.match(t('step.cover'), /carte santé/);
  setCountry('US');
  assert.match(t('step.cover'), /Medicaid/);
  setLang('en'); setCountry('');
  assert.equal(t('find.results', { n: 3 }), '3 programs');
  assert.equal(detectLang(['zh-TW']), 'zh-Hans');
  assert.equal(detectLang(['fr-CA', 'en']), 'fr');
  assert.equal(detectLang(['de']), 'en');
});

test('ics has an alarm, escapes text, folds long lines', () => {
  const s = buildIcs([{ uid: 'a1', date: '2026-12-31', title: 'Call back; W., a very long title that will need to be folded because it is long' }], new Date('2026-12-05T12:00:00Z'));
  assert.match(s, /DTSTART;VALUE=DATE:20261231/);
  assert.match(s, /DTEND;VALUE=DATE:20270101/);
  assert.match(s, /BEGIN:VALARM/);
  assert.ok(s.includes('SUMMARY:Call back\\; W.\\, a very'), 'semicolons and commas escaped');
  assert.ok(s.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75));
});

test('Google Calendar link: timed, untimed, late-night and place', async () => {
  const { googleCalendarUrl } = await import('../src/ics.js');
  const u = new URL(googleCalendarUrl({ date: '2026-12-10', time: '15:30', title: 'Appointment: A.' }));
  assert.equal(u.origin + u.pathname, 'https://calendar.google.com/calendar/render');
  assert.equal(u.searchParams.get('action'), 'TEMPLATE');
  assert.equal(u.searchParams.get('text'), 'Appointment: A.');
  assert.equal(u.searchParams.get('dates'), '20261210T153000/20261210T163000');
  assert.equal(u.searchParams.has('location'), false);
  assert.equal(new URL(googleCalendarUrl({ date: '2026-12-31', title: 'x' })).searchParams.get('dates'), '20261231/20270101');
  assert.equal(new URL(googleCalendarUrl({ date: '2026-12-10', time: '23:15', title: 'x' })).searchParams.get('dates'), '20261210T231500/20261211T001500');
  assert.equal(new URL(googleCalendarUrl({ date: '2026-12-10', title: 'x', location: '1 Main St & 2nd' })).searchParams.get('location'), '1 Main St & 2nd');
  assert.equal(new URL(googleCalendarUrl({ date: '2026-12-10', title: 'x', details: 'Intake: X', description: 'Intake: X\nmy private note' })).searchParams.get('details'), 'Intake: X');
});
