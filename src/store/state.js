// The person's own tracking data. Shape follows the guide-and-track design (MyProgram, Call, Task, StepState).
// Programs are referenced by dataset id only, so the dataset can be replaced without touching this.
import { uid, today, addDays } from '../util.js';
import { OUTCOMES, STATUSES } from '../content/guide.js';
import { parseExitInput } from '../exit.js';
import { cleanPay, payFilters } from '../coverage.js';
import { emptyReady, cleanReady, cleanMeds } from '../ready.js';

export const SCHEMA = 2;

export function emptyState() {
  return {
    v: SCHEMA,
    // need defaults to 'any': programs that treat both together sort first (Scott, 2026-12-07).
    profile: { country: '', region: '', need: 'any', audience: 'any', youth: false, lang: '', discreet: false, calV: 2, calTipSeen: false, exitUrl: '', swipeExit: true, sayWho: 'me', pay: '', payOnly: false },
    myPrograms: {},
    calls: [],
    tasks: [],
    steps: {},
    papers: defaultPapers(),
    meds: [], // the person's medication list (Plan: gather papers)
    ready: emptyReady(), // While I'm away, packing list and ride ticks
  };
}

// Paperwork intake usually asks for. Ids are stable; labels are in i18n under paper.<id>.
export const PAPER_IDS = ['id', 'coverage', 'meds', 'assessment', 'referral', 'prescriptions'];
export function defaultPapers() { return PAPER_IDS.map((id) => ({ id, have: 'no', where: '' })); }

export function normalize(p, { restore = false } = {}) {
  const s = emptyState();
  if (!p || typeof p !== 'object') return s;
  Object.assign(s.profile, p.profile || {});
  // Calendar titles v2 (Scott, 2026-12-05): entries use the program name by default. Saved data from
  // before had discreet on only because it was the old default, so turn it off once.
  // A restored backup keeps whatever it says.
  if (p.profile && p.profile.calV !== 2) { if (!restore) s.profile.discreet = false; s.profile.calV = 2; }
  // Leave quickly site: only a plain web address is kept (a restored backup could hold anything).
  // Same check as typing it in Settings, so Leave quickly never quietly falls back to the default.
  if (typeof s.profile.exitUrl !== 'string' || (s.profile.exitUrl && !(/^https?:\/\//i.test(s.profile.exitUrl) && parseExitInput(s.profile.exitUrl)))) s.profile.exitUrl = '';
  if (typeof s.profile.swipeExit !== 'boolean') s.profile.swipeExit = true;
  s.profile.pay = cleanPay(s.profile.pay, s.profile.country); // how the person will pay (Plan's coverage step)
  s.profile.payOnly = s.profile.payOnly === true && payFilters(s.profile.pay);
  if (s.profile.sayWho !== 'helper') s.profile.sayWho = 'me'; // who reads the Plan's call scripts
  delete s.profile.introSeen; // the first-run privacy note is gone (the padlock link opens the Privacy page)
  s.myPrograms = p.myPrograms && typeof p.myPrograms === 'object' ? p.myPrograms : {};
  s.calls = Array.isArray(p.calls) ? p.calls : [];
  s.tasks = Array.isArray(p.tasks) ? p.tasks : [];
  s.steps = p.steps && typeof p.steps === 'object' ? p.steps : {};
  s.meds = cleanMeds(p.meds);
  s.ready = cleanReady(p.ready);
  if (Array.isArray(p.papers)) {
    const have = new Map(p.papers.map((x) => [x.id, x]));
    s.papers = defaultPapers().map((d) => ({ ...d, ...(have.get(d.id) || {}) }))
      .concat(p.papers.filter((x) => !PAPER_IDS.includes(x.id)));
  }
  return s;
}

export function isBackup(p) { return p && typeof p === 'object' && (p.v === SCHEMA && p.myPrograms) ; }
export function isPrototypeBackup(p) { return p && typeof p === 'object' && typeof p.picked === 'object' && p.picked !== null; }

const PROTO_ASK = { wait: 'wait', cover: 'cover', paper: 'paper', checkin: 'checkin', tour: 'tour' }; // 'staff' has no match
const VALID_STATUS = new Set(STATUSES.map((s) => s[0]));

/**
 * Merge a backup from the MN prototype (localStorage key mn-wtt-v1) into state.
 * Prototype ids become proto:<id>; the dataset's aliases map them to current ids.
 * Returns the number of programs brought in.
 */
export function importPrototype(state, p) {
  let n = 0;
  const custom = {};
  (Array.isArray(p.custom) ? p.custom : []).forEach((c) => { custom[c.id] = c; });
  Object.keys(p.picked).forEach((pid) => {
    const e = p.picked[pid] || {};
    const c = custom[pid];
    const id = c ? 'custom:' + pid : 'proto:' + pid;
    if (state.myPrograms[id]) return;
    const mp = {
      programId: id,
      status: VALID_STATUS.has(e.status) ? e.status : 'new',
      contact: e.contact || '',
      quotedWait: e.wait || '',
      checkInRule: '',
      notes: e.notes || '',
      questions: {},
      addedAt: today(),
    };
    if (c) mp.custom = { name: c.name || '', locality: c.loc || '', main: c.main || '', intake: c.intake || '' };
    Object.keys(e.checks || {}).forEach((k) => { if (e.checks[k] && PROTO_ASK[k]) mp.questions[PROTO_ASK[k]] = true; });
    state.myPrograms[id] = mp;
    if (e.lastCall) state.calls.push({ id: uid('c'), myProgramId: id, at: e.lastCall, outcome: null });
    if (e.nextDate || e.next) {
      state.tasks.push({ id: uid('t'), kind: e.next ? 'other' : 'callback', title: e.next || '', myProgramId: id, due: e.nextDate || today() });
    }
    n++;
  });
  Object.keys(p.steps || {}).forEach((k) => { if (p.steps[k]) state.steps[k] = 'done'; });
  return n;
}

/** Re-key saved programs whose id is now an alias of a newer dataset id. */
export function migrateAliases(state, resolveId) {
  let changed = false;
  Object.keys(state.myPrograms).forEach((id) => {
    if (id.startsWith('custom:')) return;
    const to = resolveId(id);
    if (to && to !== id && !state.myPrograms[to]) {
      const mp = state.myPrograms[id];
      mp.programId = to;
      state.myPrograms[to] = mp;
      delete state.myPrograms[id];
      state.calls.forEach((c) => { if (c.myProgramId === id) c.myProgramId = to; });
      state.tasks.forEach((tk) => { if (tk.myProgramId === id) tk.myProgramId = to; });
      changed = true;
    }
  });
  return changed;
}

export function addProgram(state, id, custom, program) {
  if (state.myPrograms[id]) return;
  const snap = program ? programSnapshot(program) : null;
  state.myPrograms[id] = { programId: id, status: 'new', contact: '', quotedWait: '', checkInRule: '', notes: '', questions: {}, addedAt: today(), ...(custom ? { custom } : {}), ...(snap ? { snap } : {}) };
}

/**
 * A copy of what the person needs to act on a saved program (name, phones, address), kept with
 * their list on the device. My list and Today fall back to it when the program's country is not
 * the one loaded in Find, or when the program has left the dataset.
 */
export function programSnapshot(p) {
  if (!p || !p.name) return null;
  const snap = { name: p.name, locality: p.locality || '', region: p.region || '' };
  if (p.status && p.status !== 'active') snap.status = p.status;
  if (p.address) {
    snap.address = p.address;
    if (p.postalCode) snap.postalCode = p.postalCode;
    if (p.addressConfirmed === false) { snap.addressConfirmed = false; if (p.addressNote) snap.addressNote = p.addressNote; }
  }
  const contacts = (p.contacts || []).filter((c) => c && (c.kind === 'call' || c.kind === 'text' || c.kind === 'tty') && c.value)
    .map((c) => { const o = { kind: c.kind, value: c.value }; if (c.role) o.role = c.role; if (c.keyword) o.keyword = c.keyword; if (c.label) o.label = c.label; return o; });
  if (contacts.length) snap.contacts = contacts;
  return snap;
}

/** Refresh saved snapshots from loaded program data. Returns true when any changed. */
export function refreshSnapshots(state, lookup) {
  let changed = false;
  Object.keys(state.myPrograms).forEach((id) => {
    const mp = state.myPrograms[id];
    if (mp.custom) return;
    const p = lookup(id);
    if (!p) return;
    const snap = programSnapshot(p);
    if (snap && JSON.stringify(snap) !== JSON.stringify(mp.snap)) { mp.snap = snap; changed = true; }
  });
  return changed;
}

export function removeProgram(state, id) {
  delete state.myPrograms[id];
  state.calls = state.calls.filter((c) => c.myProgramId !== id);
  state.tasks = state.tasks.filter((tk) => tk.myProgramId !== id);
}

/** Record a call outcome. Returns the suggested follow-up {kind, due, repeat} or null. */
export function logCall(state, id, outcome, on = today()) {
  const o = OUTCOMES[outcome];
  if (!o || !state.myPrograms[id]) return null;
  state.calls.push({ id: uid('c'), myProgramId: id, at: on, outcome });
  setStatus(state, id, o.status, { by: 'call', on });
  // A call closes any open call-type tasks for this program.
  state.tasks.forEach((tk) => {
    if (tk.myProgramId === id && !tk.done && (tk.kind === 'callback' || tk.kind === 'refcheck') && tk.due <= on) tk.done = on;
  });
  if (!o.followDays) return null;
  return { kind: o.taskKind, due: addDays(on, o.followDays), repeat: o.repeatDays ? { everyDays: o.repeatDays } : undefined };
}

/**
 * Add a suggested follow-up (call back, referral check, waitlist check-in) for a program, or move
 * the open one of the same kind to the new date, so answering twice never makes two series.
 */
export function setFollowUp(state, myProgramId, { kind, due, repeat }) {
  const open = state.tasks.find((tk) => tk.myProgramId === myProgramId && !tk.done && tk.kind === kind);
  if (open) { open.due = due; if (repeat) open.repeat = repeat; delete open.snoozedFrom; return open; }
  return addTask(state, { kind, myProgramId, due, ...(repeat ? { repeat } : {}) });
}

export function addTask(state, task) {
  const tk = { id: uid('t'), ...task };
  state.tasks.push(tk);
  return tk;
}

/** Mark a task done; a repeating task makes its next occurrence. */
export function completeTask(state, taskId, on = today()) {
  const tk = state.tasks.find((x) => x.id === taskId);
  if (!tk || tk.done) return null;
  tk.done = on;
  if (tk.repeat && tk.repeat.everyDays) {
    const next = { ...tk, id: uid('t'), due: addDays(on, tk.repeat.everyDays) };
    delete next.done;
    state.tasks.push(next);
    return next;
  }
  return null;
}

export function snoozeTask(state, taskId, on = today()) {
  const tk = state.tasks.find((x) => x.id === taskId);
  if (!tk) return;
  if (!tk.snoozedFrom) tk.snoozedFrom = tk.due;
  tk.due = addDays(on, 1);
}

/**
 * Change a program's status. Moving to "Intake scheduled" remembers the status it came from,
 * the day, and whether a booking or the person/a call set it, so a missed or cancelled intake
 * can put it back. Any other move forgets all of that.
 */
export function setStatus(state, id, status, { by = 'hand', on = today() } = {}) {
  const mp = state.myPrograms[id];
  if (!mp) return;
  if (status === 'intake') {
    if (mp.status !== 'intake') { mp.beforeIntake = mp.status || 'new'; mp.intakeSince = on; mp.intakeBy = by; }
    else if (by !== 'booking') mp.intakeBy = by; // a call or the person confirmed it: deleting a booking no longer undoes it
  } else { delete mp.beforeIntake; delete mp.intakeSince; delete mp.intakeBy; }
  mp.status = status;
}

/** Add an appointment (assessment, intake or other). Stored as a task so Today and calendar export treat it the same way. */
export function addAppointment(state, { myProgramId, apptKind = 'intake', due, time = '', place = '', note = '' }, on = today()) {
  const tk = addTask(state, { kind: 'appt', apptKind, myProgramId, due, time, place, note });
  const mp = myProgramId && state.myPrograms[myProgramId];
  if (mp && apptKind === 'intake' && mp.status !== 'in' && mp.status !== 'no') setStatus(state, myProgramId, 'intake', { by: 'booking', on });
  return tk;
}

/**
 * An intake will not happen (missed or deleted): put the program back to the status it had
 * before "Intake scheduled". Leaves the status alone when the earlier status is not known,
 * when any other intake for the program is still open, or when the person went to an intake
 * dated on or after the day the status became "Intake scheduled".
 */
function releaseIntake(state, tk) {
  if (tk.kind !== 'appt' || tk.apptKind !== 'intake') return;
  const mp = tk.myProgramId && state.myPrograms[tk.myProgramId];
  // Never put a program back to Admitted or Not a fit from here; the person chose to move it off those.
  if (!mp || mp.status !== 'intake' || !VALID_STATUS.has(mp.beforeIntake) || ['intake', 'in', 'no'].includes(mp.beforeIntake)) return;
  const since = mp.intakeSince || '';
  if (String(tk.due) < since) return; // an intake from before this "Intake scheduled" began says nothing about it
  const blocks = (x) => x !== tk && x.kind === 'appt' && x.apptKind === 'intake' && x.myProgramId === tk.myProgramId &&
    (!x.done || (!x.missed && String(x.due) >= since)); // went to an intake dated in this episode
  if (state.tasks.some(blocks)) return;
  setStatus(state, tk.myProgramId, mp.beforeIntake);
}

/**
 * The person did not make it to an appointment. Keeps it as history (done + missed) and,
 * for an intake, takes the program off "Intake scheduled" when nothing else is booked.
 * Returns the program id, so the app can offer to reschedule.
 */
export function missAppointment(state, taskId, on = today()) {
  const tk = state.tasks.find((x) => x.id === taskId);
  if (!tk || tk.kind !== 'appt' || tk.done) return null;
  tk.done = on;
  tk.missed = true;
  releaseIntake(state, tk);
  return tk.myProgramId || null;
}

/**
 * Delete a task. Deleting an intake booking undoes "Intake scheduled" only when a booking set
 * that status, not when the person or a call outcome set it.
 */
export function deleteTask(state, taskId) {
  const tk = state.tasks.find((x) => x.id === taskId);
  if (!tk) return;
  state.tasks = state.tasks.filter((x) => x !== tk);
  const mp = tk.myProgramId && state.myPrograms[tk.myProgramId];
  if (!tk.done && mp && mp.intakeBy === 'booking') releaseIntake(state, tk);
}

export function addPaper(state, label) {
  const p = { id: uid('p'), label, have: 'no', where: '' };
  state.papers.push(p);
  return p;
}
