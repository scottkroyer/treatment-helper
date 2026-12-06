import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/store/state.js';
import { plan, upcomingAppointments, appointmentsFor, nextAppointment, missedAppointments } from '../src/today.js';
import { buildIcs } from '../src/ics.js';

test('appointments: today\'s appointment comes before today\'s tasks, after overdue; missed ones drop out', () => {
  const st = S.emptyState();
  st.profile.region = 'US-MN';
  S.addProgram(st, 'x');
  S.addTask(st, { kind: 'other', title: 'today task', myProgramId: 'x', due: '2026-12-10' });
  S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-10', time: '14:00', place: '1 Main St' }, '2026-11-01');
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

test('appointment lists: upcoming, per program (incl. missed), and next one by time', () => {
  const st = S.emptyState();
  S.addProgram(st, 'x'); S.addProgram(st, 'y');
  const past = S.addAppointment(st, { myProgramId: 'x', due: '2026-12-08', time: '10:00' }, '2026-11-01');
  const early = S.addAppointment(st, { myProgramId: 'x', due: '2026-12-10', time: '08:00' }, '2026-11-01');
  const later = S.addAppointment(st, { myProgramId: 'y', due: '2026-12-20', time: '09:00' }, '2026-11-01');
  const far = S.addAppointment(st, { myProgramId: 'x', due: '2027-01-15' }, '2026-11-01');
  assert.deepEqual(upcomingAppointments(st, '2026-12-10').map((t) => t.id), [later.id, far.id], 'after today, any distance out');
  assert.deepEqual(appointmentsFor(st, 'x').map((t) => t.id), [past.id, early.id, far.id], 'missed ones stay so they can be marked done');
  assert.equal(nextAppointment(st, '2026-12-10', '07:00').id, early.id);
  assert.equal(nextAppointment(st, '2026-12-10', '09:00').id, later.id, 'today\'s 8:00 has passed');
  S.completeTask(st, early.id, '2026-12-10');
  assert.ok(!appointmentsFor(st, 'x').some((t) => t.id === early.id));
  S.removeProgram(st, 'y');
  assert.ok(!upcomingAppointments(st, '2026-12-10').some((t) => t.id === later.id), 'removed program drops its appointments');
});

test('untimed appointment does not hide a timed one on the same day', () => {
  const st = S.emptyState();
  S.addProgram(st, 'x');
  const untimed = S.addAppointment(st, { myProgramId: 'x', due: '2026-12-10' }, '2026-11-01');
  const timed = S.addAppointment(st, { myProgramId: 'x', due: '2026-12-10', time: '15:00' }, '2026-11-01');
  assert.equal(nextAppointment(st, '2026-12-10', '09:00').id, timed.id);
  assert.equal(nextAppointment(st, '2026-12-10', '16:00').id, untimed.id);
});

test('missed appointments are listed for "Did you go?" until marked', () => {
  const st = S.emptyState();
  S.addProgram(st, 'x');
  const a = S.addAppointment(st, { myProgramId: 'x', due: '2026-12-08' }, '2026-11-01');
  S.addAppointment(st, { myProgramId: 'x', due: '2026-12-12' }, '2026-11-01');
  assert.deepEqual(missedAppointments(st, '2026-12-10').map((t) => t.id), [a.id]);
  S.completeTask(st, a.id, '2026-12-10');
  assert.equal(missedAppointments(st, '2026-12-10').length, 0);
});

test('plan and the header agree: a timed appointment comes before an untimed one on the same day', () => {
  const st = S.emptyState();
  st.profile.region = 'US-MN';
  S.addProgram(st, 'x');
  const untimed = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-10' }, '2026-11-01');
  const timed = S.addAppointment(st, { myProgramId: 'x', apptKind: 'assessment', due: '2026-12-10', time: '15:00' }, '2026-11-01');
  const p = plan(st, '2026-12-10');
  assert.equal(p.next.task.id, timed.id);
  assert.equal(p.also[0].id, untimed.id);
  assert.equal(nextAppointment(st, '2026-12-10', '09:00').id, timed.id);
});

test('missing an intake keeps it as history and puts the program back where it was', () => {
  const st = S.emptyState();
  S.addProgram(st, 'x');
  st.myPrograms.x.status = 'wait';
  const a = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-01' }, '2026-11-01');
  assert.equal(st.myPrograms.x.status, 'intake');
  assert.equal(S.missAppointment(st, a.id, '2026-12-02'), 'x');
  assert.equal(st.myPrograms.x.status, 'wait');
  assert.equal(a.missed, true);
  assert.equal(missedAppointments(st, '2026-12-05').length, 0);
  // A second booked intake keeps the status
  S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-03' }, '2026-11-01');
  const c = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-09' }, '2026-11-01');
  S.missAppointment(st, st.tasks.find((t) => t.due === '2026-12-03').id, '2026-12-04');
  assert.equal(st.myPrograms.x.status, 'intake');
  S.missAppointment(st, c.id, '2026-12-10');
  assert.equal(st.myPrograms.x.status, 'wait');
  // A missed assessment never changes the status, even while an intake status stands
  S.addProgram(st, 'y');
  st.myPrograms.y.status = 'intake';
  const d = S.addAppointment(st, { myProgramId: 'y', apptKind: 'assessment', due: '2026-12-01' }, '2026-11-01');
  S.missAppointment(st, d.id);
  assert.equal(st.myPrograms.y.status, 'intake');
  // Admitted stays admitted
  st.myPrograms.y.status = 'in';
  const e = S.addAppointment(st, { myProgramId: 'y', apptKind: 'intake', due: '2026-12-01' }, '2026-11-01');
  S.missAppointment(st, e.id);
  assert.equal(st.myPrograms.y.status, 'in');
});

test('intake status bookkeeping: hand changes, deletes, attended and open intakes, unknown history', () => {
  const st = S.emptyState();
  S.addProgram(st, 'x');
  S.setStatus(st, 'x', 'talk');
  S.setStatus(st, 'x', 'intake', { on: '2026-11-01' }); // set by hand (or by a call outcome): remembers "talk"
  const b = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-10' }, '2026-11-01');
  S.deleteTask(st, b.id); // deleting a booking when the person set the status leaves it
  assert.equal(st.myPrograms.x.status, 'intake');
  const b2 = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-10' }, '2026-11-01');
  S.missAppointment(st, b2.id, '2026-12-11'); // a miss puts it back
  assert.equal(st.myPrograms.x.status, 'talk');
  // Two bookings: deleting both undoes "Intake scheduled", in either order
  const c1 = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-20' }, '2026-11-01');
  const c2 = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-22' }, '2026-11-01');
  S.deleteTask(st, c1.id);
  assert.equal(st.myPrograms.x.status, 'intake');
  S.deleteTask(st, c2.id);
  assert.equal(st.myPrograms.x.status, 'talk');
  // An older intake still waiting for "Did you go?" keeps the status
  const d1 = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-13' }, '2026-11-01');
  const d2 = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-15' }, '2026-11-01');
  S.missAppointment(st, d2.id, '2026-12-16');
  assert.equal(st.myPrograms.x.status, 'intake');
  S.missAppointment(st, d1.id, '2026-12-16');
  assert.equal(st.myPrograms.x.status, 'talk');
  // Hand change away from intake forgets the booking origin
  const e = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-30' }, '2026-11-01');
  S.setStatus(st, 'x', 'wait');
  S.setStatus(st, 'x', 'intake', { on: '2026-11-01' });
  S.deleteTask(st, e.id);
  assert.equal(st.myPrograms.x.status, 'intake');
  // After an attended intake, missing another one keeps the status
  S.addProgram(st, 'y');
  S.setStatus(st, 'y', 'wait');
  S.setStatus(st, 'y', 'intake', { by: 'booking', on: '2026-11-30' });
  const f = S.addAppointment(st, { myProgramId: 'y', apptKind: 'intake', due: '2026-12-01' }, '2026-11-01');
  S.completeTask(st, f.id, '2026-12-20'); // marked late; what counts is the appointment's date
  const g = S.addAppointment(st, { myProgramId: 'y', apptKind: 'intake', due: '2026-12-08' }, '2026-11-01');
  S.missAppointment(st, g.id, '2026-12-09');
  assert.equal(st.myPrograms.y.status, 'intake');
  // ...but an intake attended in an earlier episode does not
  S.setStatus(st, 'y', 'wait');
  S.setStatus(st, 'y', 'intake', { by: 'booking', on: '2027-03-01' });
  const g2 = S.addAppointment(st, { myProgramId: 'y', apptKind: 'intake', due: '2027-03-05' }, '2026-11-01');
  S.missAppointment(st, g2.id, '2027-03-06');
  assert.equal(st.myPrograms.y.status, 'wait');
  // Saved data from before this change (no remembered status) is left alone
  S.addProgram(st, 'z');
  st.myPrograms.z.status = 'intake';
  const h = S.addAppointment(st, { myProgramId: 'z', apptKind: 'intake', due: '2026-12-01' }, '2026-11-01');
  S.missAppointment(st, h.id, '2026-12-02');
  assert.equal(st.myPrograms.z.status, 'intake');
});

test('a missed intake never puts a program back to Admitted or Not a fit', () => {
  const st = S.emptyState();
  S.addProgram(st, 'x');
  S.setStatus(st, 'x', 'in');
  S.setStatus(st, 'x', 'intake', { on: '2026-11-01' });
  const a = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-01' }, '2026-11-01');
  S.missAppointment(st, a.id, '2026-12-02');
  assert.equal(st.myPrograms.x.status, 'intake');
});

test('a call that confirms a booked intake keeps it when the booking is deleted', () => {
  const st = S.emptyState();
  S.addProgram(st, 'x');
  S.setStatus(st, 'x', 'talk');
  const a = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-10' }, '2026-11-01');
  S.logCall(st, 'x', 'intake');
  S.deleteTask(st, a.id);
  assert.equal(st.myPrograms.x.status, 'intake');
});

test('missing an old intake from an earlier episode does not undo a newer intake status', () => {
  const st = S.emptyState();
  S.addProgram(st, 'x');
  const old = S.addAppointment(st, { myProgramId: 'x', apptKind: 'intake', due: '2026-12-03' }, '2026-11-01');
  S.setStatus(st, 'x', 'wait');
  S.setStatus(st, 'x', 'intake', { by: 'call', on: '2026-12-10' });
  S.missAppointment(st, old.id, '2026-12-11');
  assert.equal(st.myPrograms.x.status, 'intake');
});
