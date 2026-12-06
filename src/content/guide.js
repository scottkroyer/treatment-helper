// Guide content: stages, steps, call questions, statuses and call outcomes.
// Text lives in the i18n files under step.*, stage.*, ask.*, status.*, outcome.*.
// Ids are stable: saved checkmarks key on them. Step ids that match the prototype
// (county, cover, assess, multi, cm, pick, call, rules, bridge, ride, docs, after) import directly.

export const STAGES = [
  { id: 'where', steps: ['region', 'county', 'cover'] },
  { id: 'assess', steps: ['assess', 'multi'] },
  { id: 'choose', steps: ['pick', 'cm'] },
  { id: 'call', steps: ['call', 'rules'] },
  { id: 'wait', steps: ['bridge', 'checkin'] },
  { id: 'ready', steps: ['docs', 'meds', 'life', 'ride'] },
  { id: 'intake', steps: ['intakeday'] },
  { id: 'after', steps: ['after'] },
];

export const ASK = ['wait', 'cover', 'paper', 'both', 'meds', 'checkin', 'tour', 'address'];

// [id, pill tone]
export const STATUSES = [
  ['new', ''], ['msg', 'warn'], ['talk', ''], ['ref', ''], ['wait', 'warn'], ['intake', 'ok'], ['in', 'ok'], ['no', 'bad'],
];

// Call outcomes -> new status and a suggested follow-up.
// [Guess] intervals from the guide-and-track design, pending review by someone who works intake.
export const OUTCOMES = {
  msg: { status: 'msg', followDays: 2, taskKind: 'callback' },
  talk: { status: 'talk', followDays: null },
  ref: { status: 'ref', followDays: 3, taskKind: 'refcheck' },
  wait: { status: 'wait', followDays: 7, taskKind: 'checkin', repeatDays: 7 },
  intake: { status: 'intake', followDays: null },
  no: { status: 'no', followDays: null },
};
