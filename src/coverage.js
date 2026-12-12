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
  // Not self_pay: "cash or self-payment" usually means full price.
  none: ['sliding_scale', 'state_funded', 'free'],
};

const ALL = new Set([...PAY_OPTIONS.US, ...PAY_OPTIONS.CA]);

/** Answers for a country; before one is picked, both countries' answers. */
export function payOptionsFor(country) {
  return PAY_OPTIONS[country] || [...PAY_OPTIONS.US.filter((v) => v !== 'unsure'), ...PAY_OPTIONS.CA];
}

/** A saved answer that fits the country, or '' (a restored backup or a country switch could leave anything). */
export function cleanPay(v, country) { return typeof v === 'string' && ALL.has(v) && payOptionsFor(country).includes(v) ? v : ''; }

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
