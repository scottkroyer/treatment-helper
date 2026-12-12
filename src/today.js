// Picks what the Today screen shows. Pure: takes state and a date, returns plain data.
import { STAGES } from './content/guide.js';
import { addDays } from './util.js';

/**
 * Steps the app can tell are done from what the person has already recorded, so Steps and
 * "Do this next" don't ask for something they did. The person can still untick one (saved as 'open').
 */
export function autoDone(state, stepId) {
  const mps = Object.values(state.myPrograms || {});
  const papers = new Map((state.papers || []).map((p) => [p.id, p.have]));
  switch (stepId) {
    case 'region': return !!state.profile.region;
    case 'cover': return !!state.profile.pay && state.profile.pay !== 'unsure';
    case 'pick': return mps.length >= 3;
    // Every saved program has been called (or has moved past "new" another way). One call is not "each program".
    case 'call': {
      const live = mps.filter((m) => m.status !== 'no');
      return live.length > 0 && live.every((m) => m.status !== 'new' || (state.calls || []).some((c) => c.myProgramId === m.programId));
    }
    case 'rules': return mps.some((m) => (m.checkInRule || '').trim()) || (state.tasks || []).some((tk) => tk.kind === 'checkin');
    case 'checkin': return (state.tasks || []).some((tk) => tk.kind === 'checkin' && !tk.done && tk.repeat);
    case 'docs': return ['id', 'coverage', 'meds'].every((k) => papers.get(k) === 'yes');
    case 'meds': return papers.get('prescriptions') === 'yes';
    default: return false;
  }
}

export function stepDone(state, stepId) {
  const v = state.steps[stepId];
  if (v === 'open') return false;
  if (v === 'done' || v === 'skipped') return true;
  return autoDone(state, stepId);
}

/** The stage the person is in, from what they have recorded. */
export function currentStage(state) {
  const mps = Object.values(state.myPrograms || {});
  const st = (s) => mps.some((m) => m.status === s);
  if (st('in')) return 'after';
  const intakeAppt = (state.tasks || []).some((tk) => tk.kind === 'appt' && tk.apptKind === 'intake' && !tk.done);
  if (st('intake') || intakeAppt) return 'ready';
  if (st('wait')) return 'wait';
  if ((state.calls || []).length) return 'call';
  if (mps.length) return 'choose';
  return 'where';
}

/** The first open step, starting at the person's current stage; earlier open steps come after the later ones. */
export function firstOpenStep(state) {
  const from = Math.max(0, STAGES.findIndex((st) => st.id === currentStage(state)));
  const order = STAGES.slice(from).concat(STAGES.slice(0, from));
  for (const st of order) for (const s of st.steps) if (!stepDone(state, s)) return { stage: st.id, step: s };
  return null;
}

export function openTasks(state) {
  return state.tasks.filter((tk) => !tk.done && (!tk.myProgramId || state.myPrograms[tk.myProgramId]));
}

/**
 * Order: overdue tasks, then today's tasks, then the first open step.
 * Returns {next, also, upcoming, dueCount}. next.type is 'task' | 'step' | 'start' | null.
 */
export function plan(state, day) {
  // Same order as apptKey below: timed appointments first, an appointment with no time after them.
  const key = (tk) => tk.due + (tk.kind === 'appt' ? ' 0' + (tk.time || '99:99') : ' 1');
  const open = openTasks(state).slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  // A missed appointment is not something to "do"; it drops out of Today once its day passes.
  const overdue = open.filter((tk) => tk.due < day && tk.kind !== 'appt');
  const dueToday = open.filter((tk) => tk.due === day);
  const week = addDays(day, 7);
  const upcoming = open.filter((tk) => tk.due > day && tk.due <= week);
  const now = overdue.concat(dueToday);
  let next = null;
  if (now.length) next = { type: 'task', task: now[0] };
  else if (!state.profile.region && !Object.keys(state.myPrograms).length) next = { type: 'start' };
  else {
    const s = firstOpenStep(state);
    if (s) next = { type: 'step', ...s };
  }
  return { next, also: now.slice(1), upcoming, dueCount: now.length };
}

export function summary(state, day) {
  const ids = Object.keys(state.myPrograms);
  return {
    onList: ids.length,
    waitlisted: ids.filter((id) => state.myPrograms[id].status === 'wait').length,
    intake: ids.filter((id) => state.myPrograms[id].status === 'intake').length,
    due: plan(state, day).dueCount,
  };
}

// Untimed appointments sort after timed ones on the same day.
const apptKey = (tk) => tk.due + ' ' + (tk.time || '99:99');
const live = (state) => (tk) => tk.kind === 'appt' && !tk.done && (!tk.myProgramId || state.myPrograms[tk.myProgramId]);

/** Open appointments for one saved program, soonest first (past ones included, so they can be marked done). */
export function appointmentsFor(state, myProgramId) {
  return state.tasks.filter((tk) => tk.myProgramId === myProgramId && live(state)(tk)).sort((a, b) => apptKey(a).localeCompare(apptKey(b)) || String(a.id).localeCompare(String(b.id)));
}

/** Appointments after today, soonest first (today's are shown by plan()). */
export function upcomingAppointments(state, day) {
  return state.tasks.filter((tk) => live(state)(tk) && tk.due > day).sort((a, b) => apptKey(a).localeCompare(apptKey(b)) || String(a.id).localeCompare(String(b.id)));
}

/** The next appointment that has not started yet. nowHm is 'HH:MM' local time. */
export function nextAppointment(state, day, nowHm) {
  return state.tasks.filter((tk) => live(state)(tk) && (tk.due > day || (tk.due === day && (!tk.time || tk.time >= nowHm))))
    .sort((a, b) => apptKey(a).localeCompare(apptKey(b)) || String(a.id).localeCompare(String(b.id)))[0] || null;
}

/** Past appointments not yet marked as attended, most recent first. */
export function missedAppointments(state, day) {
  return state.tasks.filter((tk) => live(state)(tk) && tk.due < day).sort((a, b) => apptKey(b).localeCompare(apptKey(a)));
}

/**
 * What is coming up after today, soonest first: every appointment, plus other tasks in the next 7 days.
 */
export function comingUp(state, day) {
  const week = addDays(day, 7);
  const key = (tk) => tk.due + ' ' + (tk.kind === 'appt' ? (tk.time || '99:99') : '99:99z');
  return openTasks(state).filter((tk) => tk.due > day && (tk.kind === 'appt' || tk.due <= week))
    .sort((a, b) => key(a).localeCompare(key(b)) || String(a.id).localeCompare(String(b.id)));
}

/**
 * Plan's steps, grouped. current: the first stage with an open step, starting at the stage the person is in.
 * next: the next open stage after it. other: any other open stages (otherEarlier when one comes before current).
 * done: stages where every step is done or skipped. Stage objects are the ones passed in.
 */
export function planStages(state, stages = STAGES) {
  const isDone = (st) => st.steps.every((s) => stepDone(state, s));
  const done = stages.filter(isDone);
  const open = stages.filter((st) => !isDone(st));
  const from = Math.max(0, stages.findIndex((st) => st.id === currentStage(state)));
  const current = open.find((st) => stages.indexOf(st) >= from) || open[0] || null;
  const ci = current ? stages.indexOf(current) : -1;
  const next = open.find((st) => stages.indexOf(st) > ci) || null;
  const other = open.filter((st) => st !== current && st !== next);
  return { current, next, other, otherEarlier: other.some((st) => stages.indexOf(st) < ci), done };
}
