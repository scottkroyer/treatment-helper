// "Get ready for intake" tools on the Plan: medication list, While I'm away checklist, ride planner
// and intake-day packing list. Pure: state in, plain data out; main.js renders. Everything stays on
// the device. The one way out is the Directions link, which the person taps (with a warning).

import { addDays } from './util.js';

/** Which tool opens under which step. */
export const STEP_TOOL = { docs: 'medlist', life: 'away', ride: 'ride', intakeday: 'pack', after: 'leave' };

/**
 * "Before you leave" questions for the end of a program (i18n leave.q.<id>). Drawn from NAMI's
 * discharge guidance (follow-up within about a week, medications, crisis plan, housing, community
 * supports) and Partnership to End Addiction's discharge plan (relapse plan, safe living, ongoing support).
 */
export const LEAVE_QS = ['followup', 'meds', 'both', 'crisis', 'home', 'support', 'copy'];

/** While I'm away: groups and their items (i18n away.<group> and away.<group>.<item>). */
export const AWAY = {
  kids: ['care', 'school', 'info'],
  pets: ['care', 'info'],
  work: ['leave', 'tell'],
  bills: ['rent', 'phone', 'auto', 'mail'],
};
export const AWAY_KEYS = Object.entries(AWAY).flatMap(([g, items]) => items.map((i) => g + '.' + i));

/** Fixed packing items, after the paperwork marked "I have it" and the medications. */
export const PACK_FIXED = ['charger', 'clothes', 'numbers', 'toiletries'];

export const MED_FIELDS = ['name', 'dose', 'prescriber', 'pharmacy'];

/** Empty tool state; normalize() fills a saved one from this. */
export function emptyReady() { return { away: {}, awayNotes: {}, pack: {}, rideAsked: false, leave: {}, leaveNotes: {} }; }

/** Keep only well-formed tool data (a restored backup could hold anything). */
export function cleanReady(r) {
  const out = emptyReady();
  if (!r || typeof r !== 'object') return out;
  for (const k of AWAY_KEYS) if (r.away && r.away[k] === true) out.away[k] = true;
  for (const g of Object.keys(AWAY)) if (r.awayNotes && typeof r.awayNotes[g] === 'string') out.awayNotes[g] = r.awayNotes[g].slice(0, 2000);
  if (r.pack && typeof r.pack === 'object') for (const [k, v] of Object.entries(r.pack)) if (v === true && typeof k === 'string' && k.length < 80) out.pack[k] = true;
  out.rideAsked = r.rideAsked === true;
  for (const q of LEAVE_QS) {
    if (r.leave && r.leave[q] === true) out.leave[q] = true;
    if (r.leaveNotes && typeof r.leaveNotes[q] === 'string') out.leaveNotes[q] = r.leaveNotes[q].slice(0, 2000);
  }
  return out;
}

export function cleanMeds(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((m) => m && typeof m === 'object' && typeof m.id === 'string').map((m) => {
    const o = { id: m.id };
    for (const f of MED_FIELDS) o[f] = typeof m[f] === 'string' ? m[f].slice(0, 300) : '';
    return o;
  });
}

/** Medications with at least a name, in order. */
export function namedMeds(state) { return (state.meds || []).filter((m) => (m.name || '').trim()); }

/** The next open intake appointment on or after day (soonest first; untimed after timed), or null. */
export function nextIntake(state, day) {
  const key = (tk) => tk.due + ' ' + (tk.time || '99:99');
  return (state.tasks || []).filter((tk) => tk.kind === 'appt' && tk.apptKind === 'intake' && !tk.done && tk.due >= day &&
    (!tk.myProgramId || (state.myPrograms || {})[tk.myProgramId]))
    .sort((a, b) => key(a).localeCompare(key(b)))[0] || null;
}

/**
 * When a reminder before intake falls: daysBefore the intake, but never before today.
 * Ride: the day before. Refill: a week before (regular refills can often be filled about a week early;
 * some medications only a few days early, which the pharmacy script says).
 */
export function reminderDue(intakeDue, daysBefore, day) {
  const d = addDays(intakeDue, -daysBefore);
  return d < day ? day : d;
}

const REMIND_DAYS = { ride: 1, refill: 7 };

/**
 * Make (or move) a reminder before an intake. Tied to that intake (intakeId), so it follows it.
 * Returns the task.
 */
export function setIntakeReminder(state, kind, intake, day, makeId) {
  const due = reminderDue(intake.due, REMIND_DAYS[kind], day);
  const open = (state.tasks || []).find((x) => x.kind === kind && !x.done && x.intakeId === intake.id);
  if (open) { open.due = due; return open; }
  const tk = { id: makeId(), kind, myProgramId: intake.myProgramId, intakeId: intake.id, due };
  state.tasks.push(tk);
  return tk;
}

/**
 * Keep ride and refill reminders with their intake: moved with it when it is rescheduled, and
 * removed when it is missed, done or deleted. Returns true when anything changed.
 */
export function syncIntakeReminders(state, day) {
  let changed = false;
  const tasks = state.tasks || [];
  for (let i = tasks.length - 1; i >= 0; i--) {
    const r = tasks[i];
    if (!REMIND_DAYS[r.kind] || r.done || !r.intakeId) continue;
    const it = tasks.find((x) => x.id === r.intakeId);
    if (!it || it.done || it.kind !== 'appt') { tasks.splice(i, 1); changed = true; continue; }
    const want = reminderDue(it.due, REMIND_DAYS[r.kind], day);
    // Only move it when the intake moved (a reminder already due today stays due).
    if (r.due !== want && !(r.due <= day && want <= day)) { r.due = want; changed = true; }
  }
  return changed;
}

/** Packing list rows: {key, label?, labelKey?}. Paperwork marked "I have it" first, then medications, then fixed items. */
export function packItems(state) {
  const rows = [];
  for (const p of state.papers || []) {
    if (p.have !== 'yes' || p.id === 'prescriptions') continue; // prescriptions are covered by "your medications"
    if (p.id === 'meds' && namedMeds(state).length) continue; // the printed list below is the same thing
    rows.push(p.label ? { key: 'paper:' + p.id, label: p.label } : { key: 'paper:' + p.id, labelKey: 'paper.' + p.id });
  }
  rows.push({ key: 'meds', labelKey: 'pack.meds' });
  if (namedMeds(state).length) rows.push({ key: 'medlist', labelKey: 'pack.medlist' });
  for (const k of PACK_FIXED) rows.push({ key: k, labelKey: 'pack.' + k });
  return rows;
}

/** Directions in the phone's maps app. Apple devices get Apple Maps; everyone else Google Maps. */
export function mapsUrl(address, apple) {
  const a = encodeURIComponent(String(address || '').trim());
  if (!a) return '';
  return apple ? 'https://maps.apple.com/?daddr=' + a : 'https://www.google.com/maps/dir/?api=1&destination=' + a;
}
