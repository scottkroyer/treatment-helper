import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/store/state.js';
import { plan } from '../src/today.js';
import { buildIcs } from '../src/ics.js';

test('appointments: today\'s appointment comes before today\'s tasks, after overdue; missed ones drop out', () => {
  const st = S.emptyState();
  st.profile.region = 'US-MN';
  S.addProgram(st, 'x');
  S.addTask(st, { kind: 'other', title: 'today task', myProgramId: 'x', due: '2026-12-10' });
  S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-10', time: '14:00', place: '1 Main St' });
  S.addTask(st, { kind: 'other', title: 'late', myProgramId: 'x', due: '2026-12-08' });
  let p = plan(st, '2026-12-10');
  assert.equal(p.next.task.title, 'late');
  assert.equal(p.also[0].kind, 'appt');
  assert.equal(p.also[1].title, 'today task');
  p = plan(st, '2026-12-11');
  assert.ok(!p.also.concat(p.next.type === 'task' ? [p.next.task] : []).some((tk) => tk.kind === 'appt'), 'missed appointment is not "overdue"');
});

test('paperwork defaults survive normalize and keep custom items', () => {
  const st = S.emptyState();
  assert.equal(st.papers.length, S.PAPER_IDS.length);
  st.papers[0].have = 'yes';
  S.addPaper(st, 'Birth certificate');
  const back = S.normalize(JSON.parse(JSON.stringify(st)));
  assert.equal(back.papers[0].have, 'yes');
  assert.ok(back.papers.some((p) => p.label === 'Birth certificate'));
  const old = S.normalize({ v: 2, myPrograms: {} });
  assert.equal(old.papers.length, S.PAPER_IDS.length, 'older backups get the default list');
});

test('ics: timed appointment uses local time and a 1-hour alarm', () => {
  const s = buildIcs([{ uid: 'a', date: '2026-12-10', time: '14:30', title: 'Appointment: W.', location: '' }], new Date('2026-12-05T00:00:00Z'));
  assert.match(s, /DTSTART:20261210T143000\r\n/);
  assert.match(s, /DTEND:20261210T153000\r\n/);
  assert.match(s, /TRIGGER;RELATED=START:-PT1H/);
  assert.ok(!/LOCATION/.test(s));
  const late = buildIcs([{ uid: 'b', date: '2026-12-31', time: '23:30', title: 'x' }]);
  assert.match(late, /DTEND:20270101T003000/);
});

test('a future appointment is not hidden: plan() keeps it out of "due", app lists it separately', () => {
  const st = S.emptyState();
  st.profile.region = 'US-MN';
  S.addProgram(st, 'x');
  const a = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-20', time: '09:00' });
  const p = plan(st, '2026-12-10');
  assert.equal(p.dueCount, 0);
  assert.ok(!p.upcoming.some((tk) => tk.id === a.id), 'more than 7 days out: not in the 7-day list');
  assert.ok(st.tasks.some((tk) => tk.id === a.id && tk.kind === 'appt'), 'stored as an appointment for the Appointments sections');
});
