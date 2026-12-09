// Text search for Find. Pure functions, no DOM, no dependencies.
//
// A query is split into words. Every word must match the program, in any order. A word matches when
//   - some word in the program's name, organization, city, county, address or postal code starts with it
//     (case and accents ignored, so "ecole" finds "École"), or
//   - it is a known synonym (in any of the four app languages) for a service the program lists,
//     so "detox", "désintox" and "戒毒" find programs with withdrawal management.
// Chinese has no spaces, so a run of Chinese characters is split on known synonyms and the rest
// is matched as a plain substring.

/** Synonyms, folded (lowercase, no accents). Each maps to the service tags it stands for. */
export const SYNONYMS = buildSynonyms({
  withdrawal_management: [
    'detox', 'detoxification', 'withdrawal',
    'desintox', 'desintoxication', 'sevrage',
    'desintoxicacion', 'abstinencia',
    '戒毒', '脱毒', '戒断',
  ],
  'residential residential_short residential_long mh_residential': [
    'rehab', 'residential',
    'residentiel', 'hebergement', 'interne',
    'residencial', 'internamiento', 'rehabilitacion',
    '住院', '康复',
  ],
  'residential residential_short residential_long mh_residential inpatient_hospital': ['inpatient', 'hospitalisation', 'hospitalizacion'],
  inpatient_hospital: ['hospital', 'hopital', '医院'],
  buprenorphine: ['suboxone', 'subutex', 'sublocade', 'buprenorphine', 'buprenorfina', '丁丙诺啡'],
  opioid_treatment_program: ['methadone', 'metadona', '美沙酮'],
  'buprenorphine naltrexone opioid_treatment_program': ['mat', 'moud', 'tao'],
  naltrexone: ['vivitrol', 'naltrexone', 'naltrexona', '纳曲酮'],
  'outpatient intensive_outpatient outpatient_with_lodging': ['outpatient', 'externe', 'ambulatoire', 'ambulatorio', 'ambulatoria', '门诊'],
  intensive_outpatient: ['iop', 'intensive', 'intensive outpatient', 'intensif', 'intensivo'],
  partial_hospitalization: ['php', 'day program', 'day treatment', 'hopital de jour', 'hospital de dia', '日间'],
  peer_support: ['peer', 'pair aidant', 'pairs aidants', 'pares', '同伴'],
  sober_housing: ['sober living', 'sober house', 'recovery house', 'recovery residence'],
  telehealth: ['telehealth', 'telemedicine', 'virtual', 'online', 'telesante', 'telesalud', 'telemedicina', '远程', '视频'],
});

function buildSynonyms(groups) {
  const m = new Map();
  for (const [tags, words] of Object.entries(groups)) {
    for (const w of words) {
      const k = fold(w);
      m.set(k, [...new Set([...(m.get(k) || []), ...tags.split(' ')])]);
    }
  }
  return m;
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_RUN = /([\u3400-\u9fff\uf900-\ufaff]+)/gu;
const LONGEST_PHRASE = 3;

const STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'and', 'in', 'for', 'near', 'me', 'my', 'center', 'centre', 'centers', 'centres', 'program', 'programs', 'treatment',
  'de', 'du', 'des', 'la', 'le', 'les', 'pour', 'pres', 'programme', 'programmes', 'traitement',
  'el', 'los', 'las', 'para', 'cerca', 'en', 'centro', 'centros', 'programa', 'programas', 'tratamiento',
  '中心', '机构', '服务', '附近', '我', '治疗', '项目',
]);

/** Lowercase, strip accents, turn punctuation into spaces. Keeps letters, digits and Chinese. */
export function fold(s) {
  return String(s || '')
    .replace(/['\u2019]/g, '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Split a Chinese run into known synonyms (longest first) and leftover pieces. */
function splitCjk(run) {
  const out = [];
  let rest = '';
  for (let i = 0; i < run.length;) {
    let hit = '';
    for (let n = Math.min(4, run.length - i); n >= 2; n--) {
      if (SYNONYMS.has(run.slice(i, i + n))) { hit = run.slice(i, i + n); break; }
    }
    if (hit) { if (rest) out.push(rest), (rest = ''); out.push(hit); i += hit.length; } else rest += run[i++];
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Parse a query into terms: [{ text, tags }]. `tags` is the service tags a synonym stands for (or null).
 * Multi-word synonyms ("sober living", "hopital de jour") are kept together.
 */
export function parseQuery(q) {
  const words = fold(q).replace(CJK_RUN, ' $1 ').split(' ').filter(Boolean)
    .flatMap((w) => (CJK.test(w) ? splitCjk(w) : [w]));
  const terms = [];
  for (let i = 0; i < words.length;) {
    let n = Math.min(LONGEST_PHRASE, words.length - i);
    // The last words may be a multi-word synonym still being typed ("sober liv").
    const isPhrase = (n) => { const ph = words.slice(i, i + n).join(' '); return SYNONYMS.has(ph) || (i + n === words.length && !!synonymTags(ph)); };
    for (; n > 1 && !isPhrase(n); n--);
    const text = words.slice(i, i + n).join(' ');
    const tags = synonymTags(text);
    // Filler words ("near me", "centre", "de") and Chinese leftovers (program text is mostly English)
    // never rule a program out; they only count toward a name match when they are in the name.
    terms.push({ text, tags, soft: !tags && (STOPWORDS.has(text) || CJK.test(text)) });
    i += n;
  }
  return terms;
}

// While someone is still typing, "deto" should already find detox: a word of 4+ letters that starts
// a synonym (and covers most of it) counts as that synonym. Chinese synonyms must match whole.
function synonymTags(text) {
  if (SYNONYMS.has(text)) return SYNONYMS.get(text);
  if (text.length < 4 || CJK.test(text)) return null;
  const tags = new Set();
  // Only when most of the synonym is typed, so "hopi" (a place) does not become "hopital".
  for (const [k, v] of SYNONYMS) if (k.startsWith(text) && text.length >= k.length * 0.6) v.forEach((t) => tags.add(t));
  return tags.size ? [...tags] : null;
}

// Folded text is cached per record: folding 19k records on every keystroke would be wasteful.
const cache = new WeakMap();
function indexed(p) {
  let c = cache.get(p);
  if (!c) {
    const name = ' ' + fold([p.name, p.orgName].join(' ')) + ' ';
    const rest = ' ' + fold([p.locality, p.county, p.address, p.postalCode].join(' ')) + ' ';
    c = { name, all: name + rest + fold(String(p.postalCode || '').replace(/\s/g, '')) + ' ', services: new Set(p.services || []) };
    cache.set(p, c);
  }
  return c;
}

// Word-start match. Chinese text has no word breaks, so it matches anywhere.
function hasText(hay, text) {
  return CJK.test(text) ? hay.includes(text) : hay.includes(' ' + text);
}

/**
 * Match one program. Returns 0 for no match, 1 for a match, 2 when every word is found in the
 * name or organization itself (so a search for a program by name puts it first).
 */
export function matchQuery(p, terms) {
  if (!terms.length) return 1;
  const c = indexed(p);
  let inName = true;
  for (const t of terms) {
    const text = hasText(c.all, t.text);
    if (!text && !(t.tags && t.tags.some((g) => c.services.has(g)))) {
      if (t.soft) { inName = false; continue; }
      return 0;
    }
    if (!hasText(c.name, t.text)) inName = false;
  }
  return inName ? 2 : 1;
}

// Words that mean mutual-help meetings (AA, NA). Meetings are not in the dataset, so Find shows a hint
// that points to the official meeting finders instead of guessing at programs.
const MEETING_WORDS = [
  'aa', 'na', 'alcoholics anonymous', 'narcotics anonymous', '12 step', 'twelve step', 'meeting', 'meetings',
  'alcooliques anonymes', 'narcotiques anonymes', 'reunion', 'reunions', 'groupe d entraide',
  'alcoholicos anonimos', 'narcoticos anonimos', 'reuniones', '12 pasos', 'doce pasos',
  'a a', 'n a', // "A.A.", "N.A."
  '匿名戒酒会', '匿名戒毒会', '嗜酒者互诫协会', '戒酒会', '互助会', '十二步', '聚会',
].map(fold);

/** True when the query asks for AA/NA-style meetings. */
export function isMeetingQuery(q) {
  const f = ' ' + fold(q).replace(CJK_RUN, ' $1 ') + ' ';
  return MEETING_WORDS.some((w) => (CJK.test(w) ? f.includes(w) : f.includes(' ' + w + ' ')));
}
