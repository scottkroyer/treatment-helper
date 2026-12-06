import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../src/store/state.js';
import { indexBundle, resolveId, checkBundle } from '../src/data/load.js';
import { plan } from '../src/today.js';

const US = JSON.parse(readFileSync(new URL('../public/data/US.json', import.meta.url)));

test('prototype backup imports and migrates through aliases', () => {
  const proto = {
    v: 1,
    picked: {
      wayside: { status: 'wait', contact: 'Jo', wait: '3 weeks', nextDate: '2026-12-10', next: 'call Tuesday', lastCall: '2026-12-01', checks: { wait: true, staff: true }, notes: 'n' },
      c123: { status: 'new' },
    },
    steps: { county: true, ride: false },
    custom: [{ id: 'c123', name: 'My place', loc: 'Duluth', main: '218-555-0100' }],
  };
  const st = S.emptyState();
  assert.equal(S.importPrototype(st, proto), 2);
  const idx = indexBundle(US);
  S.migrateAliases(st, (id) => resolveId(idx, id));
  // The curated record may have been merged into its SAMHSA match; its old id is then an alias.
  const W = US.programs.find((p) => p.id === 'cur:mn-wayside' || (p.aliases || []).includes('cur:mn-wayside')).id;
  assert.ok(st.myPrograms[W], 'proto:wayside resolved to the Wayside record');
  assert.equal(st.myPrograms[W].quotedWait, '3 weeks');
  assert.deepEqual(st.myPrograms[W].questions, { wait: true });
  assert.equal(st.calls[0].myProgramId, W);
  assert.equal(st.tasks[0].myProgramId, W);
  assert.equal(st.tasks[0].due, '2026-12-10');
  assert.ok(st.myPrograms['custom:c123'].custom.name === 'My place');
  assert.equal(st.steps.county, 'done');
  assert.equal(st.steps.ride, undefined);
});

test('call outcomes suggest follow-ups; waitlist repeats', () => {
  const st = S.emptyState();
  S.addProgram(st, 'cur:mn-wayside');
  assert.deepEqual(S.logCall(st, 'cur:mn-wayside', 'msg', '2026-12-05'), { kind: 'callback', due: '2026-12-07', repeat: undefined });
  const sug = S.logCall(st, 'cur:mn-wayside', 'wait', '2026-12-07');
  assert.equal(st.myPrograms['cur:mn-wayside'].status, 'wait');
  const tk = S.addTask(st, { kind: sug.kind, myProgramId: 'cur:mn-wayside', due: sug.due, repeat: sug.repeat });
  const next = S.completeTask(st, tk.id, '2026-12-14');
  assert.equal(next.due, '2026-12-21');
  assert.equal(S.logCall(st, 'cur:mn-wayside', 'intake'), null);
});

test('Today picks overdue, then today, then first open step', () => {
  const st = S.emptyState();
  assert.equal(plan(st, '2026-12-05').next.type, 'start');
  st.profile.region = 'US-MN';
  let p = plan(st, '2026-12-05');
  assert.deepEqual([p.next.type, p.next.step], ['step', 'county']);
  S.addProgram(st, 'x');
  S.addTask(st, { kind: 'other', title: 'later', myProgramId: 'x', due: '2026-12-08' });
  S.addTask(st, { kind: 'other', title: 'today', myProgramId: 'x', due: '2026-12-05' });
  S.addTask(st, { kind: 'other', title: 'late', myProgramId: 'x', due: '2026-12-01' });
  p = plan(st, '2026-12-05');
  assert.equal(p.next.task.title, 'late');
  assert.equal(p.also[0].title, 'today');
  assert.equal(p.upcoming[0].title, 'later');
  assert.equal(p.dueCount, 2);
  S.snoozeTask(st, p.next.task.id, '2026-12-05');
  assert.equal(plan(st, '2026-12-05').next.task.title, 'today');
});

test('bundle checks', () => {
  assert.equal(checkBundle(US, 'US', { datasetVersion: US.datasetVersion }), '');
  assert.match(checkBundle(US, 'CA'), /country/);
  assert.match(checkBundle({ ...US, schemaVersion: '2.0.0' }, 'US'), /schema/);
});

test('calendar titles v2: old saved data turns discreet off once; a later choice sticks', async () => {
  const S = await import('../src/store/state.js');
  assert.equal(S.emptyState().profile.discreet, false);
  const old = S.normalize({ profile: { discreet: true }, myPrograms: {} });
  assert.equal(old.profile.discreet, false);
  assert.equal(old.profile.calV, 2);
  const chosen = S.normalize({ profile: { discreet: true, calV: 2 }, myPrograms: {} });
  assert.equal(chosen.profile.discreet, true);
  assert.equal(S.normalize({ profile: { discreet: true }, myPrograms: {} }, { restore: true }).profile.discreet, true);
});
