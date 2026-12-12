// The buttons under each step on the Plan, and the short progress line beside them.
// Pure: takes state and a date, returns plain data. main.js renders it and carries out each "go".

import { nextIntake } from './ready.js';

/** Service tags behind the Programs filters that steps open. */
export const SERVICE_SETS = {
  // Few programs tag 'assessment', but outpatient programs often do one at intake; the banner says to call and ask.
  assess: ['assessment', 'outpatient', 'intensive_outpatient'],
  cm: ['case_management', 'peer_support'],
  bed: ['withdrawal_management', 'crisis_residence', 'residential_short', 'mh_residential'],
  // Aftercare: a step down after a program ends.
  after: ['outpatient', 'intensive_outpatient', 'peer_support'],
};

const live = (state) => Object.keys(state.myPrograms || {}).filter((id) => state.myPrograms[id].status !== 'no');
const called = (state, id) => (state.calls || []).some((c) => c.myProgramId === id);

/** The first saved program not called yet (not one marked "no"), or ''. */
export function nextToCall(state) {
  return live(state).find((id) => !called(state, id) && state.myPrograms[id].status === 'new') || '';
}

/** Waitlisted programs with no check-in rule written down. */
export function waitNoRule(state) {
  return live(state).filter((id) => state.myPrograms[id].status === 'wait' && !(state.myPrograms[id].checkInRule || '').trim());
}

/**
 * @returns {{buttons: {go: string, label: string, primary?: boolean, href?: string}[], meta: {key: string, params?: object} | null}}
 * `go` names what main.js does; `href` is a plain in-app link instead. Labels are i18n keys.
 */
export function stepActions(state, stepId, day) {
  const ids = live(state);
  const b = (go, label, primary = false) => ({ go, label, primary });
  switch (stepId) {
    case 'region': return { buttons: [b('region', 'act.pickRegion', true)], meta: null };
    case 'assess': return { buttons: [b('haveassess', 'act.haveAssess', true), b('svc:assess', 'act.needAssess')], meta: null };
    case 'pick': {
      const n = Object.keys(state.myPrograms || {}).length;
      return { buttons: [b('find', 'nav.find', true)], meta: n < 3 ? { key: 'prog.saved', params: { n } } : null };
    }
    case 'cm': return { buttons: [b('svc:cm', 'act.cm', true)], meta: null };
    case 'call': {
      if (!ids.length) return { buttons: [b('find', 'nav.find', true)], meta: null };
      // Same rule as autoDone('call'): called, or moved past "new" another way.
      const done = ids.filter((id) => called(state, id) || state.myPrograms[id].status !== 'new').length;
      return { buttons: nextToCall(state) ? [b('callnext', 'act.callNext', true)] : [], meta: { key: 'prog.called', params: { n: done, total: ids.length } } };
    }
    case 'rules': {
      const missing = waitNoRule(state).length;
      return missing ? { buttons: [b('rules', 'act.rules', true)], meta: { key: 'prog.noRule', params: { n: missing } } } : { buttons: [], meta: null };
    }
    case 'bridge': return { buttons: [b('svc:bed', 'act.bed', true), { href: '#crisis', label: 'act.crisis' }], meta: null };
    case 'checkin': {
      const next = (state.tasks || []).filter((tk) => tk.kind === 'checkin' && !tk.done && (!tk.myProgramId || state.myPrograms[tk.myProgramId])).map((tk) => tk.due).sort()[0];
      const anyWait = ids.some((id) => state.myPrograms[id].status === 'wait');
      return anyWait ? { buttons: [b('mine:wait', 'act.checkins', true)], meta: next ? { key: 'prog.nextCheckin', params: { date: next } } : null } : { buttons: [], meta: null };
    }
    case 'docs': return { buttons: [{ href: '#papers', label: 'act.papers', primary: true }], meta: null };
    // With an intake date, a reminder a week before to check the medication lasts.
    case 'meds': return { buttons: [{ href: '#papers', label: 'act.papers', primary: true }].concat(nextIntake(state, day) ? [b('refill', 'act.refill')] : []), meta: null };
    case 'intakeday': {
      const any = ids.some((id) => state.myPrograms[id].status === 'intake');
      return any ? { buttons: [b('mine:intake', 'act.intake', true)], meta: null } : { buttons: [], meta: null };
    }
    case 'after': return { buttons: [b('svc:after', 'act.after')], meta: null };
    default: return { buttons: [], meta: null };
  }
}
