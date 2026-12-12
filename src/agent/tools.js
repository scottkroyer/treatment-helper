// WebMCP tools: let an AI assistant in the person's browser search the public directory.
// https://webmachinelearning.github.io/webmcp/ (document.modelContext, Chrome origin trial as of Dec 2026)
//
// Scope rule: these tools only read the public dataset (programs, crisis lines, regions).
// Nothing the person saved on this device (My list, calls, appointments, papers, notes, settings)
// is ever read or changed by a tool. Outputs are records copied from the dataset, never generated text.
// No DOM here except through the callbacks passed in, so the tools are unit-tested in node.

import { filterPrograms, groupCrisisLines } from '../data/filter.js';
import { fold } from '../data/search.js';

export const MAX_LIMIT = 20;
const NEEDS = ['any', 'both', 'sud', 'mh'];
const AUDIENCES = ['any', 'women', 'men', 'lgbtq'];
const COUNTRIES = ['US', 'CA'];
const LANGS = ['en', 'fr', 'es', 'zh-Hans'];

const err = (error) => ({ error });
const str = (v) => (typeof v === 'string' ? v : '');
/** Localized dataset text ({en, fr, ...} or a string) in the asked language, falling back to English. */
const loc = (o, lang) => (o == null ? undefined : typeof o === 'string' ? o : o[lang] || (lang === 'zh-Hans' && o['zh-Hant']) || o.en || undefined);
const drop = (o) => { Object.keys(o).forEach((k) => (o[k] === undefined || o[k] === '' || (Array.isArray(o[k]) && !o[k].length)) && delete o[k]); return o; };

function sourcesOf(bundle, ids) {
  const all = bundle.sources || [];
  return (ids || []).map((id) => all.find((s) => s.id === id)).filter(Boolean).map((s) => drop({ name: s.name, url: s.url }));
}

/** Every contact as listed, including a text line's keyword (e.g. HOME or HOLA to 741741). */
function contactOut(c, lang) {
  return drop({ kind: c.kind, value: c.value, keyword: c.keyword, role: c.role, label: loc(c.label, lang) });
}

function programOut(p, bundle, lang) {
  return drop({
    id: p.id,
    name: p.name,
    organization: p.orgName,
    region: p.region,
    city: p.locality,
    address: p.address,
    postalCode: p.postalCode,
    addressConfirmed: p.addressConfirmed === false ? false : undefined,
    addressNote: loc(p.addressNote, lang),
    contacts: (p.contacts || []).map((c) => contactOut(c, lang)),
    website: p.website,
    care: p.care,
    services: p.services,
    settings: p.settings,
    audience: p.audience,
    languages: p.languages,
    payment: p.payment,
    note: loc(p.note, lang),
    flag: loc(p.flag, lang),
    verification: p.verification,
    sources: sourcesOf(bundle, p.sourceIds),
  });
}

function lineOut(l, bundle, lang) {
  return drop({
    id: l.id,
    name: loc(l.name, lang),
    description: loc(l.description, lang),
    contacts: (l.contacts || []).map((c) => contactOut(c, lang)),
    hours: loc(l.hours, lang),
    open24x7: l.is24x7 === true ? true : undefined,
    languages: l.languages,
    interpretation: l.interpretation === true ? true : undefined,
    topics: l.topics,
    audience: l.audience,
    verification: l.verification,
    sourceUrl: l.sourceUrl,
    sources: sourcesOf(bundle, l.sourceIds),
  });
}

/** The app's own country first, so a lookup there never loads the other country's data. */
function order(first) { return COUNTRIES.includes(first) ? [first, ...COUNTRIES.filter((x) => x !== first)] : COUNTRIES; }

/**
 * Resolve a region given as a code ("US-MN") or a name in any app language ("Minnesota", "Québec").
 * Returns {country, code, bundle} or {error, loadFailed?}.
 */
async function resolveRegion(input, getBundle, first) {
  const raw = str(input).trim();
  if (!raw) return err('region is required: a code such as "US-MN" or "CA-ON", or a state or province name. Call list_regions for the codes.');
  const m = /^(US|CA)-[A-Z]{2}$/i.exec(raw);
  const want = fold(raw);
  let failed = false;
  for (const c of m ? [m[1].toUpperCase()] : order(first)) {
    const b = await getBundle(c);
    if (!b) { failed = true; continue; }
    const r = b.regions.find((x) => x.code.toUpperCase() === raw.toUpperCase() || Object.values(x.name || {}).some((n) => fold(n) === want));
    if (r) return { country: c, code: r.code, bundle: b };
  }
  if (failed) return { error: 'The directory could not be loaded (the device may be offline). Try again later.', loadFailed: true };
  return err('Unknown region "' + raw + '". Call list_regions for the codes.');
}

function langOf(v, fallback) { return LANGS.includes(v) ? v : LANGS.includes(fallback) ? fallback : 'en'; }

/**
 * Build the tool definitions.
 * ctx.getBundle(country, region?) -> Promise<bundle|null>  (public dataset only). Without a region the bundle may
 *   hold no programs (the app fetches programs by state or province); with one, it holds that region's programs,
 *   or is null when they could not be loaded.
 * ctx.region() -> the state or province picked in the app, if any (show_program needs it: without it, nothing is picked)
 * ctx.lang() -> current UI language
 * ctx.country() -> country the app has loaded, if any (optional)
 * ctx.fallbackLines -> crisis lines built into the app (911, 988), for when the dataset can't load
 * ctx.showProgram(program, country) -> {} or {error}  (shows it at the top of Find; optional)
 */
export function makeTools(ctx) {
  const lang = (input) => langOf(input && input.language, ctx.lang && ctx.lang());
  const first = () => ctx.country && ctx.country();
  const tools = [
    {
      name: 'list_regions',
      title: 'List states and provinces',
      description: 'Lists the US states and territories and Canadian provinces and territories this directory covers, with the region codes the other tools take.',
      inputSchema: {
        type: 'object',
        properties: {
          country: { type: 'string', enum: COUNTRIES, description: 'Limit to one country. Leave out for both.' },
          language: { type: 'string', enum: LANGS, description: 'Language for region names. Defaults to the app language.' },
        },
      },
      annotations: { readOnlyHint: true },
      async execute(input = {}) {
        if (input.country != null && !COUNTRIES.includes(input.country)) return err('country must be "US" or "CA".');
        const lg = lang(input);
        const out = [];
        for (const c of input.country ? [input.country] : order(first())) {
          const b = await ctx.getBundle(c);
          if (!b) return err('The ' + c + ' directory could not be loaded. Try again later.');
          b.regions.forEach((r) => out.push({ code: r.code, name: loc(r.name, lg), country: c }));
        }
        return { regions: out };
      },
    },
    {
      name: 'find_programs',
      title: 'Find treatment programs',
      description: 'Searches the directory of substance use and mental health treatment programs in one US state or Canadian province. ' +
        'Programs that treat both together (co-occurring) are listed first. Returns contact details and services exactly as listed in the dataset, ' +
        'with when and how each record was verified. Listings can be out of date: tell the person to call to confirm. ' +
        'This is a directory, not medical advice or a referral. For a crisis, use get_crisis_lines.',
      inputSchema: {
        type: 'object',
        properties: {
          region: { type: 'string', description: 'Region code such as "US-MN" or "CA-ON" (see list_regions), or a state or province name.' },
          need: { type: 'string', enum: NEEDS, default: 'any', description: 'both = substance use and mental health together; sud = substance use; mh = mental health; any = everything.' },
          audience: { type: 'string', enum: AUDIENCES, default: 'any', description: 'Only programs for women only, men only, or LGBTQ people (specific or affirming). any = no restriction.' },
          youth: { type: 'boolean', default: false, description: 'true = only programs that serve youth. false = hides youth-only programs. Combines with audience.' },
          query: { type: 'string', maxLength: 200, description: 'Optional words to match: program or organization name, city, county, address, postal code, or a service such as detox, residential, outpatient, buprenorphine.' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: 10, description: 'Most programs to return.' },
          language: { type: 'string', enum: LANGS, description: 'Language for notes. Defaults to the app language.' },
        },
        required: ['region'],
      },
      annotations: { readOnlyHint: true },
      async execute(input = {}) {
        const need = input.need == null ? 'any' : input.need;
        const audience = input.audience == null ? 'any' : input.audience;
        if (!NEEDS.includes(need)) return err('need must be one of ' + NEEDS.join(', ') + '.');
        if (!AUDIENCES.includes(audience)) return err('audience must be one of ' + AUDIENCES.join(', ') + '.');
        if (input.youth != null && typeof input.youth !== 'boolean') return err('youth must be true or false.');
        if (input.query != null && typeof input.query !== 'string') return err('query must be text.');
        const limit = input.limit == null ? 10 : Number(input.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return err('limit must be a whole number from 1 to ' + MAX_LIMIT + '.');
        const r = await resolveRegion(input.region, ctx.getBundle, first());
        if (r.error) return err(r.error);
        // The region's programs are a separate download.
        const b = await ctx.getBundle(r.country, r.code);
        if (!b) return err('The directory could not be loaded (the device may be offline). Try again later.');
        r.bundle = b;
        const q = str(input.query).slice(0, 200);
        const rows = filterPrograms(r.bundle.programs, { region: r.code, need, audience, youth: !!input.youth, q });
        const lg = lang(input);
        return {
          region: r.code,
          total: rows.length,
          programs: rows.slice(0, limit).map((p) => programOut(p, r.bundle, lg)),
          datasetVersion: r.bundle.datasetVersion,
        };
      },
    },
    {
      name: 'get_crisis_lines',
      title: 'Get crisis lines',
      description: 'Returns crisis and support lines for a US state or Canadian province: national lines, lines for the chosen audience, and local lines. ' +
        'Give numbers exactly as returned, never from memory. If someone is in immediate danger, tell them to call 911 first. ' +
        'In the US and Canada, 988 is the suicide and crisis line (call or text).',
      inputSchema: {
        type: 'object',
        properties: {
          region: { type: 'string', description: 'Region code such as "US-MN" or "CA-ON", or a state or province name.' },
          audience: { type: 'string', enum: AUDIENCES, default: 'any', description: 'Put lines built for this group under forYou.' },
          youth: { type: 'boolean', default: false, description: 'Put youth lines under forYou.' },
          language: { type: 'string', enum: LANGS, description: 'Language for names and hours. Defaults to the app language.' },
        },
        required: ['region'],
      },
      annotations: { readOnlyHint: true },
      async execute(input = {}) {
        const audience = input.audience == null ? 'any' : input.audience;
        let r;
        if (!AUDIENCES.includes(audience)) r = err('audience must be one of ' + AUDIENCES.join(', ') + '.');
        else if (input.youth != null && typeof input.youth !== 'boolean') r = err('youth must be true or false.');
        else r = await resolveRegion(input.region, ctx.getBundle, first());
        if (r.error) {
          // Never leave the assistant with no number: on any error, the lines built into the app (911, 988), as the Crisis screen does.
          return { error: r.error, emergency: '911', national: (ctx.fallbackLines || []).map((l) => lineOut(l, { sources: [] }, lang(input))) };
        }
        const g = groupCrisisLines(r.bundle.crisisLines, r.code, audience, !!input.youth);
        const lg = lang(input);
        const out = (arr) => arr.map((l) => lineOut(l, r.bundle, lg));
        return { region: r.code, emergency: '911', local: out(g.local), forYou: out(g.forYou), national: out(g.national), datasetVersion: r.bundle.datasetVersion };
      },
    },
  ];
  if (ctx.showProgram) {
    tools.push({
      name: 'show_program',
      title: 'Show a program in the app',
      description: 'Shows one program from find_programs at the top of the Find screen, so the person can read it, call, or add it to their own list themselves. ' +
        'Works only for a program in the state or province the person picked in the app. Does not switch screens: if the person is elsewhere, it is first when they open Find. ' +
        'Changes nothing they have saved, including their filters.',
      inputSchema: {
        type: 'object',
        properties: { programId: { type: 'string', maxLength: 300, description: 'The id from find_programs.' } },
        required: ['programId'],
      },
      async execute(input = {}) {
        const id = str(input.programId);
        if (!id) return err('programId is required. Use an id from find_programs.');
        // Only the app's own country: the program must be in the person's picked region anyway.
        const c = first();
        if (!COUNTRIES.includes(c)) return err('The person has not picked a country and region in the app yet.');
        // Only the picked region's programs are looked in, so say which one when the id isn't there.
        const region = ctx.region ? ctx.region() : '';
        if (!region) return err('The person has not picked a state or province in the app yet. They can pick one in Find themselves.');
        const b = await ctx.getBundle(c, region || undefined);
        if (!b) return err('The directory could not be loaded (the device may be offline). Try again later.');
        const p = b.programs.find((x) => x.id === id || (x.aliases || []).includes(id));
        if (!p || p.status !== 'active') {
          return err(region ? 'No program with id "' + id + '" in ' + region + ', the state or province picked in the app. Use an id from find_programs for ' + region + '; for another place, the person can switch the state or province in Find themselves.'
            : 'No program with id "' + id + '" in the app\'s current country. Use an id from find_programs.');
        }
        const r = (await ctx.showProgram(p, c)) || {};
        return r.error ? err(r.error) : drop({ shown: p.id, name: p.name, note: r.note });
      },
    });
  }
  return tools;
}

/**
 * Register the tools with the browser if it supports WebMCP. Returns an AbortController
 * whose abort() removes them all (the spec has no unregisterTool), or null when unsupported.
 */
export function registerTools(tools, doc = globalThis.document, nav = globalThis.navigator) {
  // document.modelContext per the current draft; navigator.modelContext is the older, deprecated place (Chrome < 150).
  const mc = (doc && doc.modelContext) || (nav && nav.modelContext) || null;
  if (!mc || typeof mc.registerTool !== 'function') return null;
  const ac = new AbortController();
  tools.forEach((tool) => {
    try {
      const p = mc.registerTool(tool, { signal: ac.signal });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* an older or different build of the API: leave the app as it is */ }
  });
  return ac;
}
