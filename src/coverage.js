// "How will you pay?": one answer saved on the device (profile.pay). It ticks the coverage step,
// can narrow Programs to places that take it (US data has payment types; Canada's does not),
// and puts the coverage question first, in its own words, on each call card.

/** Answers offered, by country. 'unsure' never filters and doesn't tick the step. */
export const PAY_OPTIONS = {
  US: ['medicaid', 'medicare', 'private', 'military', 'ihs', 'none', 'unsure'],
  CA: ['card', 'other', 'unsure'],
};

/** Dataset payment types that count as "takes it", for answers that can filter. */
export const PAY_TAGS = {
  medicaid: ['medicaid'],
  medicare: ['medicare'],
  private: ['private_insurance'],
  military: ['military'],
  ihs: ['ihs_tribal'],
  none: ['self_pay', 'sliding_scale', 'state_funded', 'free'],
};

const ALL = new Set([...PAY_OPTIONS.US, ...PAY_OPTIONS.CA]);

/** A saved answer, or '' for anything unknown (a restored backup could hold anything). */
export function cleanPay(v) { return typeof v === 'string' && ALL.has(v) ? v : ''; }

/** True when this answer can narrow Programs. */
export function payFilters(pay) { return !!PAY_TAGS[pay]; }

/**
 * Does a program take this kind of payment? Programs with no payment details are kept
 * (unknown is not "no"); the call question asks anyway.
 */
export function matchPay(p, pay) {
  const tags = PAY_TAGS[pay];
  if (!tags) return true;
  const have = p.payment;
  if (!Array.isArray(have) || !have.length) return true;
  return have.some((x) => tags.includes(x));
}

/** The program lists this payment type (for a "Takes Medicaid" tag; unknown says nothing). */
export function takesPay(p, pay) {
  const tags = PAY_TAGS[pay];
  return !!tags && Array.isArray(p.payment) && p.payment.some((x) => tags.includes(x));
}
