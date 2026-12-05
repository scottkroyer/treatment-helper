#!/usr/bin/env node
// SKETCH, NOT YET RUN. findtreatment.gov was unreachable from the sandbox this was written in,
// so the service-code mapping below comes from the FindTreatment Developer Guide sample
// and still needs checking against a real response plus the published service-code list.
//
//   node tools/import-samhsa.mjs US-MN [US-WI ...]   (no args = all US regions)
//
// Writes src/imports/samhsa/<REGION>.json = { source, programs: [...] } in schema shape.
// Runs only in the scheduled job (CI), never on a person's device.
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://findtreatment.gov/locator/exportsAsJson/v2';
const PAGE = 2000; // guide says max pageSize 2000
const today = new Date().toISOString().slice(0, 10);
const regions = JSON.parse(readFileSync(join(root, 'src/regions.json'), 'utf8')).US.map(r => r.code);
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : regions;

const source = { id: 'samhsa', name: 'SAMHSA FindTreatment.gov', url: 'https://findtreatment.gov', license: 'US public domain (federal government work)', retrievedAt: today };

// Values are the f3 strings within each f2 group. TODO(verify): exact strings and codes.
const has = (svc, code, re) => svc.some(s => s.f2 === code && re.test(s.f3 || ''));
function mapAudience(svc) {
  const sg = c => has(svc, 'SG', c);
  // TODO(verify): SAMHSA has a separate "gender accepted" group in the NSUMHSS data.
  // "Adult women" under SG means a women's program/group is offered, NOT that the
  // facility is women-only. Only call it women_only if men are not accepted.
  const acceptsFemale = has(svc, 'GND', /female/i), acceptsMale = has(svc, 'GND', /\bmale/i);
  const gender = acceptsFemale && !acceptsMale ? 'women_only' : acceptsMale && !acceptsFemale ? 'men_only'
    : acceptsFemale && acceptsMale ? 'any' : 'unknown';
  const ages = svc.filter(s => s.f2 === 'AGE').map(s => s.f3 || '').join(' ');
  const youthAccepted = /adolescent|child|young adult/i.test(ages), adultsAccepted = /\badults\b|seniors/i.test(ages);
  const youth = youthAccepted && !adultsAccepted ? 'youth_only' : youthAccepted ? 'youth_and_adults' : adultsAccepted ? 'adults_only' : 'unknown';
  const other = [];
  if (sg(/veteran/i)) other.push('veterans');
  if (sg(/pregnant|postpartum/i)) other.push('pregnant_parenting');
  if (sg(/criminal justice/i)) other.push('justice_involved');
  if (sg(/seniors|older adults/i)) other.push('seniors');
  if (has(svc, 'SL', /hearing/i)) other.push('deaf_hoh');
  return { gender, lgbtq: sg(/lgbt/i) ? 'affirming' : 'unknown', youth, ...(other.length ? { other } : {}) };
}
const SERVICE_MAP = [ // [f2, regex on f3, our code]  TODO(verify)
  ['TC', /detox|withdrawal/i, 'withdrawal_management'],
  ['SET', /residential.*short/i, 'residential_short'],
  ['SET', /residential.*long/i, 'residential_long'],
  ['SET', /hospital inpatient/i, 'inpatient_hospital'],
  ['SET', /partial hospitalization/i, 'partial_hospitalization'],
  ['SET', /intensive outpatient/i, 'intensive_outpatient'],
  ['SET', /^outpatient|regular outpatient/i, 'outpatient'],
  ['SET', /telemedicine|telehealth/i, 'telehealth'],
  ['TC', /opioid treatment program/i, 'opioid_treatment_program'],
  ['TC', /buprenorphine/i, 'buprenorphine'],
  ['TC', /naltrexone/i, 'naltrexone'],
];
const PAY_MAP = [[/medicaid/i, 'medicaid'], [/medicare/i, 'medicare'], [/private health insurance/i, 'private_insurance'],
  [/cash or self-payment/i, 'self_pay'], [/sliding fee/i, 'sliding_scale'], [/no charge|free/i, 'free'],
  [/state-financed/i, 'state_funded'], [/military|tricare/i, 'military'], [/ihs|tribal/i, 'ihs_tribal']];
const e164 = n => { const d = String(n || '').replace(/\D/g, ''); return d.length === 10 ? '+1' + d : d.length === 11 && d[0] === '1' ? '+' + d : null; };
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function mapRow(row, region) {
  const svc = row.services || [];
  const services = [...new Set(SERVICE_MAP.filter(([c, re]) => has(svc, c, re)).map(m => m[2]))];
  const settings = [...new Set(services.map(s => /residential/.test(s) ? 'residential' : /inpatient|partial/.test(s) ? 'inpatient' : s === 'telehealth' ? 'telehealth' : 'outpatient'))];
  const sa = row.type_facility === 'SA' || has(svc, 'TC', /substance use/i);
  const mh = row.type_facility === 'MH' || has(svc, 'TC', /mental health/i);
  const co = has(svc, 'SG', /co-occurring/i) ? 'yes' : 'unknown';
  const contacts = [];
  for (const [field, role] of [['phone', 'main'], ['intake1', 'intake'], ['hotline1', 'hotline']]) {
    const v = e164(row[field]);
    if (v && !contacts.some(c => c.value === v)) contacts.push({ kind: 'call', value: v, role });
  }
  // TODO(verify): _irow is a result index, not a stable facility id. Need a stable key.
  // Fallback below hashes name + street + zip, which breaks if the address changes;
  // build.mjs tombstones + overlay links cover that, but a real SAMHSA id is far better.
  const key = row.frid || row.id || slug(`${row.name1}-${row.street1}-${row.zip}`).slice(0, 80);
  const langs = svc.filter(s => s.f2 === 'SL').map(s => s.f3 || '');
  return {
    id: `samhsa:${slug(String(key))}`, name: [row.name1, row.name2].filter(Boolean).join(' – '), region,
    locality: row.city || '', address: [row.street1, row.street2].filter(Boolean).join(', '), postalCode: row.zip,
    ...(row.latitude && row.longitude ? { geo: { lat: +row.latitude, lng: +row.longitude } } : {}),
    contacts, care: { substanceUse: sa, mentalHealth: mh || co === 'yes', coOccurring: co },
    services, settings, audience: mapAudience(svc),
    languages: ['en', ...(langs.some(l => /spanish/i.test(l)) ? ['es'] : []), ...(langs.some(l => /chinese|mandarin/i.test(l)) ? ['zh'] : []), ...(langs.some(l => /french/i.test(l)) ? ['fr'] : [])],
    payment: [...new Set(PAY_MAP.filter(([re]) => has(svc, 'PAY', re)).map(m => m[1]))],
    ...(row.website && /^https?:\/\//.test(row.website) ? { website: row.website.replace(/^http:/, 'https:') } : {}),
    sourceIds: ['samhsa'], sourceRecordId: String(key),
    verification: { level: 'imported', lastVerified: today }, status: 'active',
  };
}

async function fetchRegion(region) {
  const st = region.split('-')[1];
  const rows = [];
  for (let page = 1; ; page++) {
    // TODO(verify): limitType/limitValue for "whole state". Guide shows limitType 0 = state.
    const url = `${API}?sType=both&limitType=0&limitValue=${st}&pageSize=${PAGE}&page=${page}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'treatment-help-dataset-refresh' } });
    if (!res.ok) throw new Error(`${region} page ${page}: HTTP ${res.status}`);
    const j = await res.json();
    rows.push(...j.rows);
    if (page >= j.totalPages) break;
    await new Promise(r => setTimeout(r, 1000)); // be polite; no documented rate limit
  }
  return rows;
}

mkdirSync(join(root, 'src/imports/samhsa'), { recursive: true });
for (const region of wanted) {
  const rows = await fetchRegion(region);
  const programs = rows.filter(r => r.state === region.split('-')[1]).map(r => mapRow(r, region))
    .filter(p => p.contacts.length && (p.care.substanceUse || p.care.mentalHealth));
  writeFileSync(join(root, `src/imports/samhsa/${region}.json`), JSON.stringify({ source, programs }));
  console.log(`${region}: ${rows.length} rows -> ${programs.length} programs`);
}
