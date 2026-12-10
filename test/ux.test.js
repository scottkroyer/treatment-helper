import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/store/state.js';
import { plan, stepDone, currentStage, firstOpenStep, comingUp } from '../src/today.js';

test('new state defaults Find to everything (both-together programs sort first)', () => {
  assert.equal(S.emptyState().profile.need, 'any');
  // Saved choices are kept
  assert.equal(S.normalize({ profile: { need: 'both' } }).profile.need, 'both');
});

test('steps are ticked from recorded progress, and can be reopened', () => {
  const st = S.emptyState();
  st.profile.region = 'US-MN';
  ['a', 'b'].forEach((id) => S.addProgram(st, id));
  assert.equal(stepDone(st, 'pick'), false);
  S.addProgram(st, 'c');
  assert.equal(stepDone(st, 'pick'), true);
  assert.equal(stepDone(st, 'call'), false);
  S.logCall(st, 'a', 'msg', '2026-12-05');
  assert.equal(stepDone(st, 'call'), true);
  st.steps.call = 'open';
  assert.equal(stepDone(st, 'call'), false);
  st.papers.forEach((p) => { if (['id', 'coverage', 'meds'].includes(p.id)) p.have = 'yes'; });
  assert.equal(stepDone(st, 'docs'), true);
});

test('next step follows the stage the person is in', () => {
  const st = S.emptyState();
  st.profile.region = 'US-MN';
  assert.equal(currentStage(st), 'where');
  assert.deepEqual(firstOpenStep(st), { stage: 'where', step: 'county' });
  S.addProgram(st, 'a');
  assert.equal(currentStage(st), 'choose');
  assert.equal(firstOpenStep(st).step, 'pick');
  S.addAppointment(st, { myProgramId: 'a', apptKind: 'intake', due: '2026-12-10' }, '2026-12-07');
  assert.equal(currentStage(st), 'ready');
  assert.deepEqual(firstOpenStep(st), { stage: 'ready', step: 'docs' });
  // Earlier open steps come back once the later ones are done
  ['docs', 'meds', 'life', 'ride', 'intakeday', 'after'].forEach((s) => { st.steps[s] = 'done'; });
  assert.equal(firstOpenStep(st).step, 'county');
  assert.equal(plan(st, '2026-12-07').next.type, 'step');
});

test('coming up lists appointments and the next 7 days, soonest first', () => {
  const st = S.emptyState();
  S.addProgram(st, 'a');
  S.addTask(st, { kind: 'callback', myProgramId: 'a', due: '2026-12-09' });
  S.addTask(st, { kind: 'other', title: 'far', myProgramId: 'a', due: '2026-12-30' });
  S.addAppointment(st, { myProgramId: 'a', apptKind: 'intake', due: '2026-12-20', time: '09:00' });
  S.addAppointment(st, { myProgramId: 'a', apptKind: 'assessment', due: '2026-12-09', time: '08:00' });
  const c = comingUp(st, '2026-12-07');
  assert.deepEqual(c.map((tk) => tk.kind + ':' + tk.due), ['appt:2026-12-09', 'callback:2026-12-09', 'appt:2026-12-20']);
});

test('saved programs keep a copy of name, phones and address', () => {
  const p = { id: 'x', name: 'Place', locality: 'Duluth', region: 'US-MN', address: '1 Main St', postalCode: '55802', addressConfirmed: false,
    contacts: [{ kind: 'call', value: '+12185550100', role: 'intake' }, { kind: 'web', value: 'https://example.org' }], website: 'https://example.org' };
  const st = S.emptyState();
  S.addProgram(st, 'x', null, p);
  assert.deepEqual(st.myPrograms.x.snap, { name: 'Place', locality: 'Duluth', region: 'US-MN', address: '1 Main St', postalCode: '55802', addressConfirmed: false,
    contacts: [{ kind: 'call', value: '+12185550100', role: 'intake' }] });
  // Older saved programs get one when their data is loaded
  S.addProgram(st, 'y');
  assert.equal(S.refreshSnapshots(st, (id) => (id === 'y' ? { ...p, name: 'Other' } : id === 'x' ? p : null)), true);
  assert.equal(st.myPrograms.y.snap.name, 'Other');
  assert.equal(S.refreshSnapshots(st, (id) => (id === 'y' ? { ...p, name: 'Other' } : id === 'x' ? p : null)), false);
});

test('a repeated call answer moves the open follow-up instead of adding another', () => {
  const st = S.emptyState();
  S.addProgram(st, 'a');
  S.setFollowUp(st, 'a', { kind: 'callback', due: '2026-12-09' });
  S.setFollowUp(st, 'a', { kind: 'callback', due: '2026-12-11' });
  S.setFollowUp(st, 'a', { kind: 'checkin', due: '2026-12-14', repeat: { everyDays: 7 } });
  S.setFollowUp(st, 'a', { kind: 'checkin', due: '2026-12-21', repeat: { everyDays: 7 } });
  assert.deepEqual(st.tasks.map((tk) => tk.kind + ':' + tk.due), ['callback:2026-12-11', 'checkin:2026-12-21']);
});

test('first-run privacy note: lead always shows, details behind an accessible More/Less button', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const btn = html.match(/<button[^>]*id="privmore"[^>]*>/)[0];
  assert.match(btn, /aria-expanded="false"/);
  assert.match(btn, /aria-controls="privtext"/);
  assert.match(btn, / hidden/, 'button stays hidden without JS (details show in full)');
  assert.match(html, /id="privtext"/);
  assert.doesNotMatch(html.match(/<span[^>]*id="privtext"[^>]*>/)[0], / hidden/, 'details are not hidden in the markup, so nothing is hidden without JS');
  const { _tables } = await import('../src/i18n/index.js');
  for (const tb of Object.values(_tables)) { for (const k of ['app.more', 'app.less', 'app.privLead', 'app.privMore']) assert.ok(tb[k], k); }
});
