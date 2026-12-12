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
  assert.equal(stepDone(st, 'call'), false, 'one call is not each program');
  S.logCall(st, 'b', 'msg', '2026-12-05'); S.logCall(st, 'c', 'msg', '2026-12-05');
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

test('privacy: padlock link opens its own page; no first-run box', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<a href="#privacy" class="privlink" id="privline" data-v="privacy">/);
  assert.match(html, /<section id="v-privacy" hidden>/);
  assert.doesNotMatch(html, /id="intro"|data-act="introok"/);
  assert.match(html.match(/<button[^>]*id="exit"[^>]*>/)[0], /aria-label="Leave quickly"/, 'exit icon has a name');
  assert.match(html, /<a href="#about" class="home-btn about-btn" id="aboutbtn" data-v="about"[^>]*aria-label="About"/, 'info icon opens About');
  assert.ok(html.indexOf('id="aboutbtn"') < html.indexOf('id="settingsbtn"'), 'info icon is left of the gear');
  assert.doesNotMatch(html, /id="home"/, 'Home icon removed');
  assert.match(html, /<section id="v-about" hidden>/);
  const { _tables } = await import('../src/i18n/index.js');
  for (const tb of Object.values(_tables)) { for (const k of ['app.private', 'priv.leaveTitle', 'priv.leaveSwipe', 'set.swipe', 'about.title', 'about.report', 'about.reportNote', 'about.repo']) assert.ok(tb[k], k); }
});

test('swipe to leave: only a fast, long, mostly sideways swipe, either direction', async () => {
  const { isExitFling } = await import('../src/exit.js');
  const w = 390; // phone: needs 156px
  assert.ok(isExitFling({ dx: 200, dy: 20, ms: 200, width: w }), 'right');
  assert.ok(isExitFling({ dx: -200, dy: -30, ms: 200, width: w }), 'left');
  assert.ok(!isExitFling({ dx: 120, dy: 0, ms: 100, width: w }), 'too short');
  assert.ok(!isExitFling({ dx: 250, dy: 0, ms: 700, width: w }), 'slow drag');
  assert.ok(!isExitFling({ dx: 200, dy: 150, ms: 200, width: w }), 'diagonal');
  assert.ok(!isExitFling({ dx: 10, dy: 400, ms: 200, width: w }), 'vertical scroll');
  assert.ok(!isExitFling({ dx: 250, dy: 0, ms: 0, width: w }), 'no time');
  assert.ok(isExitFling({ dx: 290, dy: 0, ms: 300, width: 1024 }), 'tablet: capped at 280px');
});

test('old saved profiles get the swipe on and lose the first-run flag', async () => {
  const st = S.normalize({ profile: { introSeen: true, calV: 2 } });
  assert.equal(st.profile.swipeExit, true);
  assert.equal('introSeen' in st.profile, false);
  assert.equal(S.normalize({ profile: { swipeExit: false, calV: 2 } }).profile.swipeExit, false);
});

test('plan: current stage, coming next, other and already-done groups', async () => {
  const { planStages } = await import('../src/today.js');
  const { STAGES } = await import('../src/content/guide.js');
  const st = S.emptyState();
  let g = planStages(st, STAGES);
  assert.equal(g.current.id, 'where');
  assert.equal(g.next.id, 'assess');
  assert.equal(g.done.length, 0);
  assert.equal(g.otherEarlier, false);
  // Everything in the first two stages done: they move to Already done, Choose programs is current.
  for (const s of ['region', 'county', 'cover', 'assess', 'multi']) st.steps[s] = 'done';
  g = planStages(st, STAGES);
  assert.deepEqual(g.done.map((x) => x.id), ['where', 'assess']);
  assert.equal(g.current.id, 'choose');
  // A waitlisted program puts the person at "While you wait"; open earlier stages count as other, earlier ones.
  S.addProgram(st, 'a'); st.myPrograms.a.status = 'wait';
  g = planStages(st, STAGES);
  assert.equal(g.current.id, 'wait');
  assert.equal(g.next.id, 'ready');
  assert.ok(g.otherEarlier);
  assert.ok(g.other.some((x) => x.id === 'choose'));
  // All done: nothing current.
  STAGES.forEach((x) => x.steps.forEach((s) => { st.steps[s] = 'done'; }));
  g = planStages(st, STAGES);
  assert.equal(g.current, null);
  assert.equal(g.done.length, STAGES.length);
});

test('step actions: buttons and progress for steps that have a tool', async () => {
  const { stepActions, nextToCall, waitNoRule } = await import('../src/stepactions.js');
  const { filterPrograms } = await import('../src/data/filter.js');
  const st = S.emptyState();
  assert.equal(stepActions(st, 'region', '2026-12-12').buttons[0].go, 'region');
  assert.deepEqual(stepActions(st, 'pick', '2026-12-12').meta, { key: 'prog.saved', params: { n: 0 } });
  assert.equal(stepActions(st, 'call', '2026-12-12').buttons[0].go, 'find', 'nothing saved yet: find programs first');
  S.addProgram(st, 'a'); S.addProgram(st, 'b'); S.addProgram(st, 'c');
  assert.equal(stepActions(st, 'pick', '2026-12-12').meta, null, 'three saved: no count');
  assert.equal(nextToCall(st), 'a');
  st.calls.push({ id: 'c1', myProgramId: 'a', at: '2026-12-10', outcome: 'wait' }); st.myPrograms.a.status = 'wait';
  assert.equal(nextToCall(st), 'b');
  assert.deepEqual(stepActions(st, 'call', '2026-12-12').meta.params, { n: 1, total: 3 });
  st.myPrograms.b.status = 'intake'; // moved on by hand, no call logged: counts, as in autoDone('call')
  assert.deepEqual(stepActions(st, 'call', '2026-12-12').meta.params, { n: 2, total: 3 });
  assert.equal(nextToCall(st), 'c');
  st.myPrograms.b.status = 'new';
  assert.deepEqual(waitNoRule(st), ['a']);
  st.myPrograms.a.checkInRule = 'Call every Monday';
  assert.deepEqual(stepActions(st, 'rules', '2026-12-12').buttons, [], 'rule written: nothing left to do');
  assert.equal(stepActions(st, 'checkin', '2026-12-12').buttons[0].go, 'mine:wait');
  assert.deepEqual(stepActions(st, 'life', '2026-12-12').buttons, [], 'no tool yet');
  // The service filter a step opens keeps programs that list any of the services.
  const ps = [{ id: 'x', status: 'active', name: 'X', services: ['withdrawal_management'] }, { id: 'y', status: 'active', name: 'Y', services: ['outpatient'] }];
  assert.deepEqual(filterPrograms(ps, { services: ['withdrawal_management', 'crisis_residence'] }).map((p) => p.id), ['x']);
  assert.equal(filterPrograms(ps, {}).length, 2);
});

test('what to say: scripts for me or a helper, with program names on the referral script', async () => {
  const { scriptParts, SCRIPT_STEPS } = await import('../src/scripts.js');
  const langs = ['en', 'fr', 'es', 'zh-Hans'];
  const tables = await Promise.all(langs.map(async (l) => { const m = await import('../src/i18n/' + l + '.js'); return m.default || Object.values(m)[0]; }));
  for (const s of SCRIPT_STEPS) for (const who of ['me', 'helper']) for (const names of [[], ['A', 'B']]) {
    const parts = scriptParts(s, who, names);
    assert.ok(parts.length >= 2, s + ' has a script and a tip');
    for (const p of parts) tables.forEach((tb, i) => assert.ok(tb[p.key], langs[i] + ' is missing ' + p.key));
    assert.equal(parts.some((p) => p.key === 'say.helperNote'), who === 'helper', 'the permission note is for helpers only');
  }
  assert.deepEqual(scriptParts('multi', 'me', ['Alpha', 'Beta'])[0], { key: 'say.multi.me', params: { programs: 'Alpha, Beta' } });
  assert.equal(scriptParts('multi', 'helper', [])[0].key, 'say.multi.helper.none');
  assert.equal(scriptParts('cm', 'someone')[0].key, 'say.cm.me', 'an unknown caller falls back to me');
  assert.deepEqual(scriptParts('call', 'me'), []);
  assert.equal(S.normalize({ profile: { sayWho: 'x' } }).profile.sayWho, 'me');
  assert.equal(S.normalize({ profile: { sayWho: 'helper' } }).profile.sayWho, 'helper');
});

test('coverage: one answer ticks the step, narrows Programs and keeps programs with no payment details', async () => {
  const { matchPay, takesPay, cleanPay, payFilters, PAY_OPTIONS, PAY_TAGS } = await import('../src/coverage.js');
  const { filterPrograms } = await import('../src/data/filter.js');
  const st = S.emptyState();
  assert.equal(stepDone(st, 'cover'), false);
  st.profile.pay = 'unsure';
  assert.equal(stepDone(st, 'cover'), false, 'not sure yet is not done');
  st.profile.pay = 'medicaid';
  assert.equal(stepDone(st, 'cover'), true);
  const mk = (id, payment) => ({ id, name: id, status: 'active', region: 'US-MN', payment });
  const progs = [mk('a', ['medicaid']), mk('b', ['private_insurance']), mk('c', undefined), mk('d', ['sliding_scale'])];
  const ids = (pay) => filterPrograms(progs, { region: 'US-MN', need: 'any', audience: 'any', pay }).map((p) => p.id).sort();
  assert.deepEqual(ids('medicaid'), ['a', 'c']);
  assert.deepEqual(ids('none'), ['c', 'd']);
  assert.equal(matchPay(mk('e', ['self_pay']), 'none'), false, 'self-pay is not low cost');
  assert.deepEqual(ids(''), ['a', 'b', 'c', 'd']);
  assert.equal(matchPay(progs[1], 'unsure'), true);
  assert.equal(takesPay(progs[2], 'medicaid'), false, 'unknown says nothing');
  assert.equal(cleanPay('bogus'), '');
  assert.equal(cleanPay('medicaid', 'CA'), '', 'a US answer does not carry into Canada');
  assert.equal(cleanPay('card', ''), 'card', 'before a country, both lists');
  assert.equal(payFilters('card'), false, 'Canada has no payment data to filter on');
  assert.equal(S.normalize({ profile: { country: 'CA', pay: 'card', payOnly: true } }).profile.payOnly, false);
  assert.equal(S.normalize({ profile: { country: 'US', pay: 'medicare', payOnly: true } }).profile.payOnly, true);
  assert.equal(S.normalize({ profile: { country: 'CA', pay: 'medicare' } }).profile.pay, '');
  const langs = ['en', 'fr', 'es', 'zh-Hans'];
  const tables = await Promise.all(langs.map(async (l) => { const m = await import('../src/i18n/' + l + '.js'); return m.default || Object.values(m)[0]; }));
  const keys = [...PAY_OPTIONS.US, ...PAY_OPTIONS.CA].flatMap((v) => ['pay.' + v].concat(v === 'unsure' ? [] : ['ask.cover.' + v]))
    .concat(Object.keys(PAY_TAGS).flatMap((v) => ['pay.only.' + v, 'pay.takes.' + v]));
  for (const k of keys) tables.forEach((tb, i) => assert.ok(tb[k], langs[i] + ' is missing ' + k));
});

test('get ready tools: packing list, reminders before intake, maps links and clean saved data', async () => {
  const R = await import('../src/ready.js');
  const { stepActions } = await import('../src/stepactions.js');
  const st = S.emptyState();
  assert.deepEqual(st.meds, []);
  assert.deepEqual(R.packItems(st).map((r) => r.key), ['meds', ...R.PACK_FIXED]);
  st.papers.find((p) => p.id === 'id').have = 'yes';
  st.papers.find((p) => p.id === 'prescriptions').have = 'yes';
  st.meds.push({ id: 'm1', name: 'Sertraline', dose: '50 mg', prescriber: '', pharmacy: '' });
  assert.deepEqual(R.packItems(st).map((r) => r.key).slice(0, 3), ['paper:id', 'meds', 'medlist'], 'prescriptions fold into "your medications"');
  assert.equal(R.nextIntake(st, '2026-12-12'), null);
  assert.equal(stepActions(st, 'meds', '2026-12-12').buttons.length, 1, 'no intake date: no refill reminder');
  S.addProgram(st, 'a');
  S.addAppointment(st, { myProgramId: 'a', due: '2026-12-15' });
  assert.equal(R.nextIntake(st, '2026-12-12').due, '2026-12-15');
  assert.equal(stepActions(st, 'meds', '2026-12-12').buttons[1].go, 'refill');
  assert.equal(R.reminderDue('2026-12-15', 7, '2026-12-12'), '2026-12-12', 'never before today');
  assert.equal(R.reminderDue('2026-12-15', 1, '2026-12-12'), '2026-12-14');
  assert.equal(R.mapsUrl('1 Main St, Duluth, MN', true), 'https://maps.apple.com/?daddr=1%20Main%20St%2C%20Duluth%2C%20MN');
  assert.ok(R.mapsUrl('x', false).startsWith('https://www.google.com/maps/dir/?api=1&destination='));
  assert.equal(R.mapsUrl('  ', true), '');
  const intake = R.nextIntake(st, '2026-12-12');
  let n2 = 0; const mkId = () => 'r' + (++n2);
  const ride = R.setIntakeReminder(st, 'ride', intake, '2026-12-12', mkId);
  assert.equal(ride.due, '2026-12-14');
  assert.equal(R.setIntakeReminder(st, 'ride', intake, '2026-12-12', mkId), ride, 'one reminder per intake');
  intake.due = '2026-12-20';
  assert.equal(R.syncIntakeReminders(st, '2026-12-12'), true);
  assert.equal(ride.due, '2026-12-19', 'moves with a rescheduled intake');
  assert.equal(R.syncIntakeReminders(st, '2026-12-12'), false);
  S.deleteTask(st, intake.id);
  R.syncIntakeReminders(st, '2026-12-12');
  assert.ok(!st.tasks.some((x) => x.kind === 'ride'), 'gone with a deleted intake');
  st.papers.find((p) => p.id === 'meds').have = 'yes';
  assert.ok(!R.packItems(st).some((r) => r.key === 'paper:meds'), 'the medication list is not listed twice');
  const n = S.normalize({ meds: [{ id: 'm', name: 5, dose: 'x' }, 'junk'], ready: { away: { 'kids.care': true, 'bogus.x': true }, awayNotes: { pets: 'Sam' }, rideAsked: 'yes' } });
  assert.deepEqual(n.meds, [{ id: 'm', name: '', dose: 'x', prescriber: '', pharmacy: '' }]);
  assert.deepEqual(n.ready.away, { 'kids.care': true });
  assert.equal(n.ready.awayNotes.pets, 'Sam');
  assert.equal(n.ready.rideAsked, false);
  const n3 = S.normalize({ ready: { leave: { followup: true, nope: true }, leaveNotes: { meds: 'Dr. Lee', x: 'y' } } });
  assert.deepEqual(n3.ready.leave, { followup: true });
  assert.deepEqual(n3.ready.leaveNotes, { meds: 'Dr. Lee' });
  assert.equal(stepActions(st, 'after', '2026-12-12').buttons[0].go, 'svc:after');
  const langs = ['en', 'fr', 'es', 'zh-Hans'];
  const tables = await Promise.all(langs.map(async (l) => { const m = await import('../src/i18n/' + l + '.js'); return m.default || Object.values(m)[0]; }));
  const keys = Object.values(R.STEP_TOOL).map((x) => 'tool.' + x)
    .concat(Object.entries(R.AWAY).flatMap(([g, items]) => ['away.' + g, ...items.map((i) => 'away.' + g + '.' + i)]))
    .concat(R.PACK_FIXED.map((k) => 'pack.' + k), R.MED_FIELDS.map((f) => 'med.' + f), ['task.ride', 'task.refill', 'act.refill', 'ride.mapsNote.apple', 'ride.mapsNote.google', 'act.after', 'find.svc.after', 'leave.lead', 'leave.answer', ...R.LEAVE_QS.map((q) => 'leave.q.' + q)]);
  for (const k of keys) tables.forEach((tb, i) => assert.ok(tb[k], langs[i] + ' is missing ' + k));
});

test('local offices: by region, https only, and nothing when the data has none', async () => {
  const { officesFor } = await import('../src/offices.js');
  const b = { localOffices: [
    { id: 'a', region: 'CA-BC', area: 'Fraser Health', url: 'https://x.example/a', name: { en: 'A' } },
    { id: 'b', region: 'CA-BC', url: 'http://x.example/b', name: { en: 'B' } },
    { id: 'c', region: 'CA-ON', url: 'https://x.example/c', name: { en: 'C' } },
  ] };
  assert.deepEqual(officesFor(b, 'CA-BC').map((o) => o.id), ['a']);
  assert.deepEqual(officesFor({}, 'CA-BC'), []);
  assert.deepEqual(officesFor(null, 'CA-BC'), []);
  assert.deepEqual(officesFor(b, ''), []);
  const langs = ['en', 'fr', 'es', 'zh-Hans'];
  const tables = await Promise.all(langs.map(async (l) => { const m = await import('../src/i18n/' + l + '.js'); return m.default || Object.values(m)[0]; }));
  for (const k of ['office.title.US', 'office.title.CA', 'office.find.US', 'office.find.CA', 'office.none', 'office.ask211', 'office.other', 'office.call211', 'office.call', 'office.open', 'office.foot']) tables.forEach((tb, i) => assert.ok(tb[k], langs[i] + ' is missing ' + k));
});
