// "What to say" call scripts for Plan steps that mean calling someone.
// Pure: returns i18n keys and values; main.js renders them. Wording is drafted from
// SAMHSA's "How to set up an appointment" (have ready: name, phone, coverage, times,
// transport; a loved one can help call) and pharmacy refill guidance (ask the pharmacy;
// the prescriber may need to approve; some medicines can only be refilled a few days early).

/** Steps that have a script. */
export const SCRIPT_STEPS = ['assess', 'multi', 'cm', 'meds'];

/** 'me' = the person calls for themselves; 'helper' = someone calls with or for them. */
export const SCRIPT_WHO = ['me', 'helper'];

/**
 * The paragraphs of a script, in order.
 * @param {string} stepId one of SCRIPT_STEPS
 * @param {'me'|'helper'} who
 * @param {string[]} names program names to fill in (the multi step uses them)
 * @returns {{key: string, params?: object, cls?: string}[]} the first entry is the script itself
 */
export function scriptParts(stepId, who, names = []) {
  if (!SCRIPT_STEPS.includes(stepId)) return [];
  const w = SCRIPT_WHO.includes(who) ? who : 'me';
  const parts = [];
  if (stepId === 'multi') {
    const list = names.filter(Boolean);
    parts.push(list.length ? { key: 'say.multi.' + w, params: { programs: list.join(', ') } } : { key: 'say.multi.' + w + '.none' });
  } else parts.push({ key: 'say.' + stepId + '.' + w });
  if (stepId === 'assess') parts.push({ key: 'say.assess.had.' + w, cls: 'tip' });
  if (stepId === 'meds') parts.push({ key: 'say.meds.note', cls: 'tip' });
  else parts.push({ key: 'say.ready.' + w, cls: 'tip' });
  if (w === 'helper') parts.push({ key: 'say.helperNote', cls: 'tip' });
  return parts;
}
