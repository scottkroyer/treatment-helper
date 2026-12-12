import { parseQuery, matchQuery } from './search.js';
import { matchPay } from '../coverage.js';

// Pure filtering and sorting for programs and crisis lines. No DOM, so it is unit-tested.

export function matchNeed(p, need) {
  const c = p.care || {};
  if (need === 'sud') return !!c.substanceUse;
  if (need === 'mh') return !!c.mentalHealth;
  if (need === 'both') return c.coOccurring === 'yes' || (!!c.substanceUse && !!c.mentalHealth);
  return true;
}

/** Audience radio (any | women | men | lgbtq) plus the youth checkbox. 'unknown' never matches a restriction. */
export function matchAudience(a, audience, youth) {
  a = a || {};
  if (audience === 'women' && a.gender !== 'women_only') return false;
  if (audience === 'men' && a.gender !== 'men_only') return false;
  if (audience === 'lgbtq' && a.lgbtq !== 'specific' && a.lgbtq !== 'affirming') return false;
  if (youth) return a.youth === 'youth_only' || a.youth === 'youth_and_adults';
  return a.youth !== 'youth_only';
}

export function filterPrograms(programs, f) {
  const terms = parseQuery(f.q || '');
  const hit = new Map();
  return programs
    .filter((p) => p.status === 'active')
    .filter((p) => !f.region || p.region === f.region)
    .filter((p) => matchNeed(p, f.need))
    .filter((p) => matchAudience(p.audience, f.audience, f.youth))
    // A step on the Plan can narrow to a set of services (any of them).
    .filter((p) => !f.services || !f.services.length || (p.services || []).some((x) => f.services.includes(x)))
    // "Only programs that take how I pay" (programs with no payment details stay).
    .filter((p) => !f.pay || matchPay(p, f.pay))
    .filter((p) => { const m = matchQuery(p, terms); hit.set(p, m); return m > 0; })
    // A search for a program by name puts that program first; after that, the usual order.
    .sort((x, y) => hit.get(y) - hit.get(x) || score(y, f) - score(x, f) || x.name.localeCompare(y.name));
}

function score(p, f) {
  let s = 0;
  if (p.care && p.care.coOccurring === 'yes') s += 4;
  if (f.audience === 'lgbtq' && p.audience && p.audience.lgbtq === 'specific') s += 2;
  if (p.verification && (p.verification.level === 'phone_confirmed' || p.verification.level === 'official_source')) s += 1;
  return s;
}

/** True when a line is built for the audience the person picked (used to put it under "For you"). */
export function lineIsForYou(line, audience, youth) {
  const a = line.audience || {};
  if (youth && a.youth === 'youth_only') return true;
  if (audience === 'lgbtq' && a.lgbtq === 'specific') return true;
  if (audience === 'women' && a.gender === 'women_only') return true;
  if (audience === 'men' && a.gender === 'men_only') return true;
  return false;
}

/** Crisis lines for a region, split into {forYou, national, local}, each sorted by priority. */
export function groupCrisisLines(lines, region, audience, youth) {
  const out = { forYou: [], national: [], local: [] };
  const byPri = (x, y) => (y.priority || 0) - (x.priority || 0);
  lines.filter((l) => l.status === 'active').forEach((l) => {
    const sc = l.scope || {};
    const national = sc.level === 'national';
    const inRegion = !national && region && (sc.regions || []).includes(region);
    if (!national && !inRegion) return;
    if (lineIsForYou(l, audience, youth)) out.forYou.push(l);
    else if (national) out.national.push(l);
    else out.local.push(l);
  });
  out.forYou.sort(byPri); out.national.sort(byPri); out.local.sort(byPri);
  return out;
}
