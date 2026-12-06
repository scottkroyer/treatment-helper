// Picks what the Today screen shows. Pure: takes state and a date, returns plain data.
import { STAGES } from './content/guide.js';
import { addDays } from './util.js';

export function stepDone(state, stepId) {
  if (stepId === 'region') return !!state.profile.region || state.steps.region === 'done';
  return state.steps[stepId] === 'done' || state.steps[stepId] === 'skipped';
}

export function firstOpenStep(state) {
  for (const st of STAGES) for (const s of st.steps) if (!stepDone(state, s)) return { stage: st.id, step: s };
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
