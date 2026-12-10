// Build-time static pages: one per US state (and DC) and Canadian province or territory, plus an index.
// Plain HTML with no script, so search engines, AI search crawlers, screen readers and slow phones can read
// the directory. Every listing is copied from the dataset as it is; nothing is generated or summarized.
// English only for now (the app itself has four languages). Strings come from src/i18n/en.js where they exist.
import EN from '../src/i18n/en.js';
import { esc, telHref, phoneDisplay, safeUrl } from '../src/util.js';
import { filterPrograms, groupCrisisLines } from '../src/data/filter.js';

export const DIR = 'regions/';

function t(key, vars = {}) {
  const s = EN[key] != null ? EN[key] : key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
}
const en = (o) => (o == null ? '' : typeof o === 'string' ? o : o.en || '');
export const pageName = (code) => code.toLowerCase() + '.html';

function niceDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function contacts(list) {
  const out = (list || []).map((c) => {
    const label = c.label ? en(c.label) : c.role ? t('contact.' + c.role) : t('contact.' + c.kind);
    if (c.kind === 'call' || c.kind === 'tty') return '<li>' + esc(c.kind === 'tty' ? t('contact.tty') : label) + ': <a href="tel:' + esc(telHref(c.value)) + '">' + esc(phoneDisplay(c.value)) + '</a></li>';
    if (c.kind === 'text') {
      const href = 'sms:' + telHref(c.value) + (c.keyword ? '?&body=' + encodeURIComponent(c.keyword) : '');
      const txt = c.keyword ? t('contact.textKeyword', { keyword: c.keyword, number: phoneDisplay(c.value) }) : t('contact.text') + ' ' + phoneDisplay(c.value);
      return '<li><a href="' + esc(href) + '">' + esc(txt) + '</a>' + (c.label ? ' (' + esc(en(c.label)) + ')' : '') + '</li>';
    }
    const u = (c.kind === 'chat' || c.kind === 'web') && safeUrl(c.value);
    return u ? '<li><a href="' + esc(u) + '" rel="noopener noreferrer">' + esc(t('contact.' + c.kind)) + '</a></li>' : '';
  }).filter(Boolean);
  return out.length ? '<ul class="contacts">' + out.join('') + '</ul>' : '';
}

function lineHtml(l) {
  const desc = en(l.description);
  let hours = l.is24x7 ? t('crisis.allDay') : en(l.hours);
  // Don't say the hours twice ("Adults, 24/7" then "24 hours, every day").
  if (hours && (desc.includes(hours) || (l.is24x7 && /24\s*\/\s*7|24 hours/i.test(desc)))) hours = '';
  return '<li><b>' + esc(en(l.name)) + '</b>' + (desc ? '<br>' + esc(desc) : '') + (hours ? '<br>' + esc(hours) : '') + contacts(l.contacts) + '</li>';
}

function tags(p) {
  const c = p.care || {}, a = p.audience || {}, out = [];
  if (c.coOccurring === 'yes') out.push(t('care.both'));
  else { if (c.substanceUse) out.push(t('care.sud')); if (c.mentalHealth) out.push(t('care.mh')); }
  if (a.gender === 'women_only' || a.gender === 'men_only') out.push(t('audtag.' + a.gender));
  if (a.lgbtq === 'specific' || a.lgbtq === 'affirming') out.push(t('audtag.lgbtq_' + a.lgbtq));
  if (a.youth === 'youth_only' || a.youth === 'youth_and_adults') out.push(t('audtag.' + a.youth));
  if (a.ageMin != null && a.ageMax != null) out.push(t('audtag.ages', { min: a.ageMin, max: a.ageMax }));
  (p.services || []).forEach((s) => EN['svc.' + s] && out.push(t('svc.' + s)));
  return out;
}

function programHtml(p, sources) {
  const addr = [p.address, p.locality, p.postalCode].filter(Boolean).join(', ');
  const v = p.verification || {};
  const src = (p.sourceIds || []).map((id) => sources.get(id)).filter(Boolean).map((s) => s.name).join('; ');
  const site = safeUrl(p.website);
  return '<article><h3>' + esc(p.name) + '</h3>' +
    (p.orgName ? '<p class="meta">' + esc(p.orgName) + '</p>' : '') +
    (addr ? '<p>' + esc(addr) + (p.addressConfirmed === false ? ' <i>(address needs confirming' + (en(p.addressNote) ? ': ' + esc(en(p.addressNote)) : '') + ')</i>' : '') + '</p>' : '') +
    contacts(p.contacts) +
    (site ? '<p><a href="' + esc(site) + '" rel="noopener noreferrer">' + esc(t('find.website')) + '</a></p>' : '') +
    (tags(p).length ? '<p class="tags">' + tags(p).map(esc).join(' · ') + '</p>' : '') +
    (en(p.note) ? '<p>' + esc(en(p.note)) + '</p>' : '') +
    '<p class="meta">' + esc(v.level === 'unconfirmed' ? t('find.unconfirmed') : 'Checked ' + niceDate(v.lastVerified)) + (src ? ' · Source: ' + esc(src) : '') + '</p></article>';
}

const CSS_LINK = '<link rel="stylesheet" href="regions.css">';
function page({ title, description, canonical, body, csp }) {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta name="referrer" content="no-referrer">\n<meta http-equiv="Content-Security-Policy" content="' + esc(csp) + '">\n' +
    '<title>' + esc(title) + '</title>\n<meta name="description" content="' + esc(description) + '">\n<link rel="canonical" href="' + esc(canonical) + '">\n' +
    '<link rel="icon" href="../favicon.png" type="image/png">\n' + CSS_LINK + '\n</head>\n<body>\n' +
    '<header><a class="exit" href="https://www.google.com/" rel="noreferrer">' + esc(t('exit.button')) + '</a>' +
    '<p class="brand"><a href="../">' + esc(t('app.title')) + '</a></p></header>\n<main>\n' + body +
    '\n</main>\n<footer><p>' + esc(t('footer.organizer')) + '</p><p>' + esc(t('footer.confirm')) + '</p>' +
    '<p>Everything you save in the app stays on your device. There are no accounts and no tracking.</p></footer>\n</body>\n</html>\n';
}

function crisisBlock(bundle, code) {
  const g = groupCrisisLines(bundle.crisisLines, code, 'any', false);
  // With no audience picked, groupCrisisLines puts lines for one group (youth, LGBTQ...) under national; forYou is empty.
  const local = g.local, national = g.national;
  let h = '<section class="crisis"><h2>Crisis help</h2><p>' + esc(t('crisis.lead')) + '</p>';
  if (local.length) h += '<h3>' + esc(t('crisis.local')) + '</h3><ul>' + local.map(lineHtml).join('') + '</ul>';
  h += '<h3>' + esc(t('crisis.national')) + '</h3><ul>' + national.map(lineHtml).join('') + '</ul></section>';
  return h;
}

/**
 * bundles: {US, CA} datasets. Returns {[path]: html}. site = absolute app URL ending in '/'.
 * csp = the app's Content-Security-Policy string (the pages use the same one).
 */
export function buildRegionPages(bundles, { site, csp }) {
  const files = {};
  const index = [];
  for (const country of ['US', 'CA']) {
    const b = bundles[country];
    if (!b) continue;
    const sources = new Map((b.sources || []).map((s) => [s.id, s]));
    const regions = [...b.regions].sort((x, y) => en(x.name).localeCompare(en(y.name)));
    const links = [];
    for (const r of regions) {
      const name = en(r.name);
      const rows = filterPrograms(b.programs, { region: r.code, need: 'any', audience: 'any', youth: false, q: '' })
        .concat(filterPrograms(b.programs, { region: r.code, need: 'any', audience: 'any', youth: true, q: '' }).filter((p) => (p.audience || {}).youth === 'youth_only'));
      const both = rows.filter((p) => (p.care || {}).coOccurring === 'yes').length;
      // Group by city ignoring case, accents and punctuation ("PHOENIX" = "Phoenix", "St. Paul" = "St Paul").
      const cityKey = (c) => (c || 'Other').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const groups = new Map(); // key -> {names: Map(name -> count), list}
      rows.forEach((p) => {
        const k = cityKey(p.locality);
        if (!groups.has(k)) groups.set(k, { names: new Map(), list: [] });
        const g = groups.get(k), n = p.locality || 'Other';
        g.names.set(n, (g.names.get(n) || 0) + 1); g.list.push(p);
      });
      // Show the most common spelling, preferring one that isn't all capitals.
      const label = (g) => [...g.names].sort((a, b) => (a[0] === a[0].toUpperCase()) - (b[0] === b[0].toUpperCase()) || b[1] - a[1])[0][0];
      const cities = [...groups.keys()].map((k) => ({ k, name: label(groups.get(k)), list: groups.get(k).list })).sort((x, y) => x.name.localeCompare(y.name));
      let body = '<h1>Substance use and mental health treatment in ' + esc(name) + '</h1>' +
        '<p>' + rows.length + ' programs listed' + (both ? ', ' + both + ' of them treating substance use and mental health together' : '') + '. ' +
        'Programs that treat both are marked “' + esc(t('care.both')) + '”. ' + esc(t('footer.confirm')) + '</p>' +
        '<p class="cta"><a href="../?region=' + esc(r.code) + '#find">Open ' + esc(name) + ' in the app</a> to filter by need, women only, men only, LGBTQ or youth, and keep track of calls and next steps. In English, French, Spanish or Chinese.</p>';
      body += crisisBlock(b, r.code);
      const reg = r.directoryUrl && safeUrl(r.directoryUrl);
      if (reg) body += '<p><a href="' + esc(reg) + '" rel="noopener noreferrer">' + esc(t('crisis.directory')) + '</a></p>';
      if (rows.length) {
        body += '<section><h2>Programs by city</h2>' + (cities.length > 8 ? '<nav class="cities"><p>' + cities.map((c) => '<a href="#c-' + c.k + '">' + esc(c.name) + '</a>').join(' · ') + '</p></nav>' : '');
        cities.forEach((c) => { body += '<h2 id="c-' + c.k + '" class="city">' + esc(c.name) + '</h2>' + c.list.map((p) => programHtml(p, sources)).join(''); });
        body += '</section>';
      } else body += '<p>No programs in ' + esc(name) + ' are in this directory yet. The crisis lines above and the official directory can help.</p>';
      body += '<p class="meta">Dataset version ' + esc(b.datasetVersion) + '. <a href="./">All states and provinces</a></p>';
      const file = DIR + pageName(r.code);
      files[file] = page({
        title: 'Treatment programs in ' + name + ' | ' + t('app.title'),
        description: rows.length + ' substance use and mental health treatment programs in ' + name + ', with phone numbers, services and crisis lines. Free, private, no sign-up.',
        canonical: site + file, body, csp,
      });
      links.push('<li><a href="' + pageName(r.code) + '">' + esc(name) + '</a> <span class="meta">(' + rows.length + ')</span></li>');
    }
    index.push('<h2>' + esc(t('country.' + country)) + '</h2><ul class="regions">' + links.join('') + '</ul>');
  }
  files[DIR + 'index.html'] = page({
    title: 'Treatment programs by state and province | ' + t('app.title'),
    description: 'Substance use and mental health treatment programs and crisis lines for every US state and DC, and every Canadian province and territory.',
    canonical: site + DIR,
    body: '<h1>Treatment programs by state and province</h1><p>Pick a place to see its programs and crisis lines. If you are in immediate danger, call <a href="tel:911">911</a>. For a mental health or substance use crisis, call or text <a href="tel:988">988</a>.</p>' + index.join(''),
    csp,
  });
  return files;
}
