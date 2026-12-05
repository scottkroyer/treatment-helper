#!/usr/bin/env node
// SAMHSA FindTreatment.gov importer. Runs only in the scheduled job (CI), never on a device.
//
//   node data/tools/import-samhsa.mjs [US-MN US-WI ...]   (no args = all US regions)
//
// Writes data/src/imports/samhsa/<REGION>.json = { source, programs: [...] } in schema shape.
//
// API facts checked against live responses on 2026-12-05 (FindTreatment Developer Guide v1.12):
// - A whole state is limitType=0 with limitValue = SAMHSA's own state id (table below), not FIPS.
//   sAddr is still required; it only affects distance sorting.
// - Each row has services[] of {f1 label, f2 code, f3 "value; value; ..."}; services can be null.
// - Sex accepted is f2 "SN" ("Female; Male"). Age groups are "AGE" ("Children/Adolescents;
//   Young Adults; Adults; Seniors"). Special groups are "SG". "Adult women" in SG means a women's
//   group is offered, NOT that the facility is women-only.
// - There is no stable facility id (_irow is a result index). The same site appears once per
//   facility type (SA, MH, OTP), so rows are merged on name + street + zip.
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://findtreatment.gov/locator/exportsAsJson/v2';
const PAGE = 2000;
const today = new Date().toISOString().slice(0, 10);
const regions = JSON.parse(readFileSync(join(root, 'src/regions.json'), 'utf8')).US.map(r => r.code);
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : regions;

// SAMHSA state ids (Developer Guide, Table 3). Maryland=18 and Minnesota=38 confirmed live.
const STATE_ID = { ME: 1, MI: 2, MA: 3, MT: 4, NY: 5, NC: 6, OH: 7, PA: 8, RI: 9, TN: 10, TX: 11, NV: 12, NJ: 13, UT: 14,
  WA: 15, WI: 16, MD: 18, AL: 19, AK: 20, AZ: 21, AR: 22, CA: 23, CO: 24, CT: 25, DE: 26, DC: 27, FL: 28, GA: 29, HI: 30,
  ID: 31, IL: 32, IN: 33, IA: 34, KS: 35, KY: 36, LA: 37, MN: 38, MS: 39, MO: 40, NE: 41, NH: 42, NM: 43, ND: 44, OK: 45,
  OR: 46, SC: 47, SD: 48, VT: 49, VA: 50, WV: 51, WY: 52 };

const source = { id: 'samhsa', name: 'SAMHSA FindTreatment.gov', url: 'https://findtreatment.gov', license: 'US public domain (federal government work)', retrievedAt: today };

const vals = (svc, code) => svc.filter(s => s.f2 === code).flatMap(s => String(s.f3 || '').split(';')).map(v => v.trim()).filter(Boolean);
const has = (svc, code, re) => vals(svc, code).some(v => re.test(v));
const hasAny = (svc, re) => svc.some(s => re.test(String(s.f3 || '')));

function mapAudience(svc) {
  const sex = vals(svc, 'SN');
  const f = sex.some(v => /^female$/i.test(v)), m = sex.some(v => /^male$/i.test(v));
  const gender = f && !m ? 'women_only' : m && !f ? 'men_only' : f && m ? 'any' : 'unknown';
  const ages = vals(svc, 'AGE');
  const youth = ages.some(v => /child|adolescent|young adult/i.test(v));
  const adults = ages.some(v => /^adults$|senior/i.test(v));
  const y = youth && !adults ? 'youth_only' : youth ? 'youth_and_adults' : adults ? 'adults_only' : 'unknown';
  const other = [];
  if (has(svc, 'SG', /veteran/i)) other.push('veterans');
  if (has(svc, 'SG', /pregnant|postpartum/i)) other.push('pregnant_parenting');
  if (has(svc, 'SG', /criminal justice/i)) other.push('justice_involved');
  if (has(svc, 'SG', /senior|older adult/i)) other.push('seniors');
  if (hasAny(svc, /hearing.impaired|deaf/i)) other.push('deaf_hoh');
  const lgbtq = has(svc, 'SG', /lgbt|lesbian|transgender/i) ? 'affirming' : 'unknown';
  return { gender, lgbtq, youth: y, ...(other.length ? { other } : {}) };
}
const SERVICE_MAP = [
  [/detox|withdrawal/i, 'withdrawal_management'],
  [/short-term residential/i, 'residential_short'],
  [/long-term residential/i, 'residential_long'],
  [/residential/i, 'residential'],
  [/hospital inpatient/i, 'inpatient_hospital'],
  [/partial hospitalization/i, 'partial_hospitalization'],
  [/intensive outpatient/i, 'intensive_outpatient'],
  [/regular outpatient|^outpatient$/i, 'outpatient'],
  [/telemedicine|telehealth/i, 'telehealth'],
  [/opioid treatment program/i, 'opioid_treatment_program'],
  [/buprenorphine/i, 'buprenorphine'],
  [/naltrexone/i, 'naltrexone'],
  [/case management/i, 'case_management'],
  [/peer support|peer recovery/i, 'peer_support'],
];
const PAY_MAP = [[/medicaid/i, 'medicaid'], [/medicare/i, 'medicare'], [/private health insurance/i, 'private_insurance'],
  [/cash or self-payment/i, 'self_pay'], [/sliding fee/i, 'sliding_scale'], [/no charge|free/i, 'free'],
  [/state-financed/i, 'state_funded'], [/military|tricare/i, 'military'], [/ihs|tribal/i, 'ihs_tribal']];
const LANG = [[/spanish/i, 'es'], [/chinese|mandarin|cantonese/i, 'zh'], [/french/i, 'fr']];
const e164 = n => { const d = String(n || '').replace(/\D/g, ''); return d.length === 10 ? '+1' + d : d.length === 11 && d[0] === '1' ? '+' + d : null; };
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function mapSite(rows, region) {
  const r0 = rows[0];
  const svc = rows.flatMap(r => r.services || []);
  const allVals = svc.flatMap(s => String(s.f3 || '').split(';').map(v => v.trim()));
  const services = [...new Set(SERVICE_MAP.filter(([re]) => allVals.some(v => re.test(v))).map(m => m[1]))];
  if (rows.some(r => (r.typeFacility || r.type_facility) === 'OTP') && !services.includes('opioid_treatment_program')) services.push('opioid_treatment_program');
  const settings = [...new Set(services.flatMap(s => /residential|withdrawal/.test(s) ? ['residential'] : /inpatient|partial/.test(s) ? ['inpatient'] : s === 'telehealth' ? ['telehealth'] : /outpatient|opioid|bupren|naltrex/.test(s) ? ['outpatient'] : []))];
  const types = rows.map(r => r.typeFacility || r.type_facility);
  const sa = types.some(t => t === 'SA' || t === 'OTP') || has(svc, 'TC', /substance use/i);
  const mh = types.includes('MH') || has(svc, 'TC', /mental health/i);
  const co = has(svc, 'SG', /co-occurring/i) || has(svc, 'TC', /co-occurring/i) ? 'yes' : 'unknown';
  const contacts = [];
  for (const r of rows) for (const [field, role] of [['phone', 'main'], ['intake1', 'intake'], ['hotline1', 'hotline']]) {
    const v = e164(r[field]);
    if (v && !contacts.some(c => c.value === v)) contacts.push({ kind: 'call', value: v, role });
  }
  const key = slug(`${r0.name1}-${r0.street1}-${r0.zip}`).slice(0, 90).replace(/-$/, '');
  const langs = vals(svc, 'SL');
  const web = rows.map(r => r.website).find(w => w && /^https?:\/\/[^\s]+\.[a-z]/i.test(w));
  return {
    id: `samhsa:${key}`, name: [r0.name1, r0.name2].filter(Boolean).join(' – '), region,
    locality: r0.city || '', address: [r0.street1, r0.street2].filter(Boolean).join(', '), postalCode: String(r0.zip || ''),
    ...(Number(r0.latitude) && Number(r0.longitude) ? { geo: { lat: +r0.latitude, lng: +r0.longitude } } : {}),
    contacts, care: { substanceUse: sa || co === 'yes', mentalHealth: mh || co === 'yes', coOccurring: co },
    services, settings, audience: mapAudience(svc),
    languages: ['en', ...LANG.filter(([re]) => langs.some(l => re.test(l))).map(m => m[1])],
    payment: [...new Set(PAY_MAP.filter(([re]) => vals(svc, 'PAY').concat(vals(svc, 'PYAS')).some(v => re.test(v))).map(m => m[1]))],
    ...(web ? { website: web.replace(/^http:/i, 'https:') } : {}),
    sourceIds: ['samhsa'], sourceRecordId: key,
    verification: { level: 'imported', lastVerified: today }, status: 'active',
  };
}

async function fetchRegion(region) {
  const st = region.split('-')[1], id = STATE_ID[st];
  if (!id) throw new Error(`no SAMHSA state id for ${region}`);
  const rows = [];
  for (let page = 1; ; page++) {
    const url = `${API}?sAddr=%2239.83,-98.58%22&limitType=0&limitValue=${id}&pageSize=${PAGE}&page=${page}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'treatment-help-dataset-refresh' } });
    const text = await res.text();
    if (!res.ok || !text.startsWith('{')) throw new Error(`${region} page ${page}: HTTP ${res.status} ${text.slice(0, 120)}`);
    const j = JSON.parse(text);
    rows.push(...(j.rows || []));
    if (page >= (j.totalPages || 0)) break;
    await new Promise(r => setTimeout(r, 1000)); // be polite; no documented rate limit
  }
  return rows;
}

mkdirSync(join(root, 'src/imports/samhsa'), { recursive: true });
let total = 0;
const summary = { programs: 0, youth_only: 0, youth_any: 0, women_only: 0, men_only: 0, co_occurring: 0 };
for (const region of wanted) {
  const rows = (await fetchRegion(region)).filter(r => r.state === region.split('-')[1]);
  const sites = new Map();
  for (const r of rows) { const k = slug(`${r.name1}-${r.street1}-${r.zip}`); (sites.get(k) || sites.set(k, []).get(k)).push(r); }
  const programs = [...sites.values()].map(rs => mapSite(rs, region))
    .filter(p => p.contacts.length && (p.care.substanceUse || p.care.mentalHealth));
  const ids = new Set(); const unique = programs.filter(p => !ids.has(p.id) && ids.add(p.id));
  writeFileSync(join(root, `src/imports/samhsa/${region}.json`), JSON.stringify({ source, programs: unique }));
  total += rows.length;
  for (const p of unique) {
    summary.programs++; const a = p.audience;
    if (a.youth === 'youth_only') summary.youth_only++;
    if (a.youth === 'youth_only' || a.youth === 'youth_and_adults') summary.youth_any++;
    if (a.gender === 'women_only') summary.women_only++;
    if (a.gender === 'men_only') summary.men_only++;
    if (p.care.coOccurring === 'yes') summary.co_occurring++;
  }
  console.log(`${region}: ${rows.length} rows -> ${unique.length} programs`);
}
console.log('summary', JSON.stringify(summary));
if (total === 0) { console.error('ERROR: SAMHSA returned 0 rows for every region. The query is wrong or the API changed.'); process.exit(1); }
