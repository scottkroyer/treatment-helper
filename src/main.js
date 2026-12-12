import './styles.css';
import { t, pick, setLang, getLang, setCountry, detectLang, LANGS } from './i18n/index.js';
import { langList, showLanguages } from './i18n/langnames.js';
import { $, esc, today, addDays, niceDate, telHref, phoneDisplay, safeUrl, isoDate } from './util.js';
import * as db from './store/db.js';
import * as S from './store/state.js';
import { loadCountry, indexBundle, resolveId, resetDataMemory, dropWholeCopy } from './data/load.js';
import { filterPrograms, groupCrisisLines } from './data/filter.js';
import { isMeetingQuery } from './data/search.js';
import { STAGES, ASK, STATUSES, OUTCOMES } from './content/guide.js';
import { plan, summary, stepDone, autoDone, appointmentsFor, nextAppointment, missedAppointments, comingUp, planStages } from './today.js';
import { buildIcs, openIcs, clearIcsCache, dropIcsCache, googleCalendarUrl, isIosOtherBrowser } from './ics.js';
import { makeTools, registerTools } from './agent/tools.js';
import { stepActions, nextToCall, waitNoRule, SERVICE_SETS } from './stepactions.js';
import { SCRIPT_STEPS, scriptParts } from './scripts.js';
import { payOptionsFor, cleanPay, payFilters, takesPay } from './coverage.js';
import { officesFor } from './offices.js';
import { STEP_TOOL, LEAVE_QS, AWAY, AWAY_KEYS, MED_FIELDS, namedMeds, nextIntake, packItems, mapsUrl, setIntakeReminder, syncIntakeReminders } from './ready.js';
import { REPORT, MAX_TEXT, reportPayload, reportProblem, sendReport } from './report.js';
import { exitUrlFor, resolveExitUrl, probeViaWorker, DEFAULT_EXIT_URL, isExitFling } from './exit.js';

// Quick exit goes to the site the person set in Settings (already https or http, decided on save), or the default.
// Read before anything else so nothing can slow it down.
function quickExit() {
  const url = exitUrlFor(app.state.profile, location.origin);
  dropIcsCache();
  try { document.body.innerHTML = ''; document.title = ''; } catch { /* ignore */ }
  location.replace(url);
}

let renderedDay = '';
const VIEWS = ['today', 'find', 'mylist', 'crisis', 'settings', 'privacy', 'about'];
// Old addresses: Steps is now part of Plan (the today view), shown at its steps section.
const ALIASES = Object.assign(Object.create(null), { steps: 'today', papers: 'today' });
const REPO_URL = 'https://github.com/scottkroyer/treatment-helper';
const TOAST_MS = 4000; // long enough to read under stress
const UNDO_MS = 10000;
const PROTO_KEY = 'mn-wtt-v1';

// Used only if the dataset cannot be loaded at all, so the crisis screen is never empty.
const FALLBACK_LINES = [
  { id: 'fb:911', name: { en: '911' }, scope: { level: 'national' }, contacts: [{ kind: 'call', value: '911' }], audience: {}, is24x7: true, status: 'active', priority: 100 },
  { id: 'fb:988', name: { en: '988 Suicide & Crisis Lifeline / Helpline', fr: '988 Ligne d’aide en cas de crise de suicide', es: '988 Línea de Prevención del Suicidio y Crisis', 'zh-Hans': '988 自杀与危机热线' }, scope: { level: 'national' }, contacts: [{ kind: 'call', value: '988' }, { kind: 'text', value: '988' }], audience: {}, is24x7: true, status: 'active', priority: 95 },
];

const app = {
  report: emptyReport(), // About form, memory only
  exitSeq: 0, // bumps on every Leave quickly site change, so a slow check can't overwrite a newer choice
  exitChecking: false,
  state: S.emptyState(),
  reschedule: null, // {id, kind} after "I couldn't make it": shows the reschedule card on My list
  mineFilter: null, // 'wait' | 'intake' after tapping a header count: My list shows only those
  index: indexBundle(null),
  dataCountry: '',
  dataRegions: new Set(), // states or provinces whose programs are loaded (the dataset is fetched by region)
  dataFailed: new Set(), // ones that could not be loaded this time; tried again when the person picks one
  dataStale: false,
  dataError: '',
  dataLoading: false,
  view: 'today',
  q: '',
  limit: 25, // program cards shown before "Show more"; large states have 1,000+ programs
  outcomeOpen: '',
  proposal: null, // {id, kind, due, repeat}
  detailsOpen: '', // the one program on My list whose "Details and notes" is open
  filtersOpen: false, // Find: show the full filters even after a place is picked
  pendingCall: null, // {id, at} after tapping a program's phone number
  pin: null, // program id an assistant asked to show (show_program): first in Find until a filter or search changes
  callAsk: null, // program id: ask "How did the call go?" on Today and My list
  svc: '', // a SERVICE_SETS key a Plan step opened Programs with ('bed', 'cm', 'assess', 'after'); '' = no service filter
  sayOpen: '', // the Plan step whose "What to say" script is open
  sayBig: false, // that script shown in large text
  packClosed: false, // the person closed the packing list that opens by itself on intake day
  toolOpen: '', // the Plan step whose tool (medication list, While I'm away, ride, packing) is open
  storageOK: true,
};

/* ---------- saving ---------- */
let saveTimer = 0;
let persistAsked = false;
function save(quiet = true) {
  if (app.wiping) return; // Erase everything is running: nothing may be written back
  // Any later change ends a pending Undo, so Undo can't roll back something saved after it.
  if (app.undo && !app.restoring) { app.undo = null; $('toast').classList.remove('on'); }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    app.storageOK = await db.set('state', app.state);
    $('warn').hidden = app.storageOK;
    if (!persistAsked && Object.keys(app.state.myPrograms).length && navigator.storage && navigator.storage.persist) {
      persistAsked = true;
      navigator.storage.persist().catch(() => {});
    }
  }, 150);
  renderSum();
  updateBadge();
  if (!quiet) toast(t('common.saved'));
}

function updateBadge() {
  const n = plan(app.state, today()).dueCount;
  try {
    if (n && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {});
    else if (!n && navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch { /* not supported */ }
}

/* ---------- toast with optional undo ---------- */
let toastTimer = 0;
function toast(msg, undo) {
  const el = $('toast');
  el.innerHTML = '<span>' + esc(msg) + '</span>' + (undo ? '<button type="button" data-act="undo">' + esc(t('today.undo')) + '</button>' : '');
  el.classList.add('on');
  app.undo = undo || null;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('on'); app.undo = null; }, undo ? UNDO_MS : TOAST_MS);
}
/** A save the person didn't cause (data loaded, a hint seen): it must not end a pending Undo. */
function saveInBackground() { const r = app.restoring; app.restoring = true; save(); app.restoring = r; }
function snapshot() { const s = JSON.stringify(app.state); return () => { app.state = S.normalize(JSON.parse(s)); app.mineFilter = null; app.restoring = true; save(); app.restoring = false; render(); }; }

/* ---------- data ---------- */
/**
 * The states or provinces whose programs the app needs in country c: the one picked in Find (or asked for
 * by a link), and those of saved programs, so My list and Today show their latest details.
 */
function neededRegions(c) {
  const out = new Set();
  const pr = app.state.profile;
  if (pr.region && pr.region.startsWith(c + '-')) out.add(pr.region);
  if (app.wantRegion && app.wantRegion.startsWith(c + '-')) out.add(app.wantRegion);
  Object.entries(app.state.myPrograms).forEach(([id, mp]) => {
    if (!mp || mp.custom || id.startsWith('custom:')) return;
    const r = mp.snap && mp.snap.region;
    if (r) { if (r.startsWith(c + '-')) out.add(r); return; }
    // No copy saved with it, so its place is unknown. The Minnesota prototype's programs are all in Minnesota;
    // anything else (saved before copies were kept) needs the whole country once, after which it has a copy.
    // A whole-country look that didn't find it (it left the dataset, or is in the other country) is noted on it.
    if (id.startsWith('proto:')) { if (c === 'US') out.add('US-MN'); return; }
    if (!(mp.unfound || []).includes(c)) out.add('*');
  });
  return out;
}
const SCAN_BATCH = 6;
function regionLoaded(code) { return !!(app.index.bundle && app.dataRegions.has(code)); }

/**
 * Load the selected country's crisis lines and regions, and the programs of only the places it needs
 * (see neededRegions). While a load is running, callers wait on that same load.
 */
function ensureData() {
  if (app.wiping) return Promise.resolve();
  const pr0 = app.state.profile;
  if (app.dataLoading) return app.dataPromise;
  const c = app.state.profile.country;
  if (!c) return Promise.resolve();
  let same = app.dataCountry === c && app.index.bundle;
  // Showing older copies (offline before) and the person picked a place: try the network again, once per pick.
  if (same && app.dataStale && app.refreshOnPick) { app.refreshOnPick = false; same = false; }
  const need = neededRegions(c);
  let all = false;
  if (need.has('*')) {
    need.delete('*');
    // Every region of the country, once its list of regions is known (the first load brings it). Once a page,
    // a few regions per load, so a place the person picks meanwhile is in the next small load, not behind them all.
    if (same && !app.dataAllTried) {
      const rest = app.index.bundle.regions.map((r) => r.code).filter((x) => !need.has(x) && !app.dataRegions.has(x) && !app.dataFailed.has(x));
      rest.slice(0, SCAN_BATCH).forEach((x) => need.add(x));
      all = true;
      if (rest.length <= SCAN_BATCH) app.dataAllTried = true;
    }
  }
  const missing = [...need].filter((r) => !(same && (app.dataRegions.has(r) || app.dataFailed.has(r))));
  if (same && !missing.length) return Promise.resolve();
  app.dataLoading = true;
  // Never rejects: an error while applying a load shows the data error, with Try again in Find.
  app.dataPromise = loadData(c, same ? [...app.dataRegions, ...missing] : missing, all).catch((e) => {
    app.dataLoading = false;
    if (pr0 === app.state.profile && !app.index.bundle) app.dataError = String(e && e.message || e) || 'unavailable';
    // Also the places asked for while it ran (they would have loaded next), so none waits on "Loading…" for good.
    const waiting = [...neededRegions(c)].filter((x) => x !== '*' && !app.dataRegions.has(x));
    try { app.dataFailed = new Set([...app.dataFailed, ...missing, ...waiting]); renderDataWarn(); if (app.view === 'find') renderResults(); } catch { /* nothing more to show */ }
  });
  return app.dataPromise;
}

async function loadData(c, regions, all) {
  app.loadingAll = !!all;
  let r;
  // app.loadStep and app.dataPromise settle when this one load has been applied (follow-up loads are not awaited).
  let stepDone;
  app.loadStep = new Promise((res) => { stepDone = res; });
  try { r = await loadCountry(c, fetch, { regions }); }
  catch (e) { r = { bundle: null, stale: true, error: String(e && e.message || e), regions: [], failed: regions }; }
  // Waiters on loadStep run after this function's synchronous part below, so they see the applied result.
  finally { app.dataLoading = false; app.loadingAll = false; stepDone(); }
  if (app.wiping) return; // Erase everything started while this loaded: keep nothing from it
  // The person switched country while this one was loading: drop it and load the current one.
  if (app.state.profile.country !== c) { await ensureData(); return; }
  if (app.dataCountry !== c) app.dataAllTried = false;
  // Nothing came back for a load that only added places: keep what is already shown, and mark those places failed.
  if (!r.bundle && app.dataCountry === c && app.index.bundle) {
    // Also places picked while it ran (a follow-up load would have asked for them), so none waits on "Loading…".
    const waiting = [...neededRegions(c)].filter((x) => x !== '*' && !app.dataRegions.has(x));
    app.dataFailed = new Set([...app.dataFailed, ...regions.filter((x) => !app.dataRegions.has(x)), ...waiting]);
    renderDataWarn();
    if (app.view === 'find') renderResults();
    return;
  }
  const added = app.dataCountry === c && !!app.index.bundle && !!r.bundle; // same country, more places
  app.dataCountry = c;
  app.index = indexBundle(r.bundle);
  // Places that failed before and weren't asked for this time stay failed, so they aren't asked for again and again.
  const before = added ? [...app.dataFailed].filter((x) => !(r.regions || []).includes(x)) : [];
  app.dataRegions = new Set(r.regions || []);
  app.dataFailed = new Set([...(r.failed || []), ...before]);
  app.dataStale = r.stale;
  app.dataError = r.bundle ? '' : r.error || 'unavailable';
  if (app.wantRegion && app.index.regions.has(app.wantRegion)) { app.state.profile.region = app.wantRegion; app.filtersOpen = false; saveInBackground(); }
  app.wantRegion = null;
  // Re-keyed saved programs: a screen showing the old ids must be redrawn, even after a load that only added places.
  const rekeyed = !!r.bundle && S.migrateAliases(app.state, (id) => resolveId(app.index, id));
  if (rekeyed) saveInBackground();
  // Keep each saved program's name, phones and address with the list, so they still show after
  // switching country in Find.
  if (r.bundle && S.refreshSnapshots(app.state, (id) => { const rid = resolveId(app.index, id); return rid ? app.index.byId.get(rid) : null; })) saveInBackground();
  // After a complete, current look through the whole country: note on saved programs it didn't have, so
  // they don't make every later visit download the whole country again.
  if (all && r.bundle && !r.stale && r.bundle.regions.every((x) => app.dataRegions.has(x.code))) {
    let noted = false;
    Object.entries(app.state.myPrograms).forEach(([id, mp]) => {
      if (mp.custom || id.startsWith('custom:') || id.startsWith('proto:') || (mp.snap && mp.snap.region) || resolveId(app.index, id)) return;
      mp.unfound = [...new Set([...(mp.unfound || []), c])]; noted = true;
    });
    if (noted) saveInBackground();
  }
  // The whole-country copy an earlier version of the app kept (17 MB for the US) goes once every place
  // the app needs has its own copy on the device.
  if (r.split && r.saved && !r.stale && !app.dataFailed.size && ![...neededRegions(c)].some((x) => x === '*' || !app.dataRegions.has(x))) dropWholeCopy(c);
  renderDataWarn();
  // Only places were added: redraw just Find's results, so focus stays in the filters. Other screens are
  // not redrawn under the person (a half-typed note, an open panel); they use the new data when next shown.
  if (!added || rekeyed) render();
  else if (app.view === 'find') renderResults();
  // The person picked another place while this load ran: load that one too. Not awaited, so whoever waits
  // on this load (an assistant, the country picker) isn't held up by a follow-up such as a whole-country look.
  // Not after a failed load: that would retry forever. Picking a place or Try again loads again.
  if (r.bundle) ensureData();
}

function renderDataWarn() {
  const w = $('datawarn');
  const b = app.index.bundle;
  if (app.dataError) { w.textContent = t('app.dataError'); w.hidden = false; }
  else if (app.dataStale && b) { w.textContent = t('app.offlineData', { date: niceDate(b.generatedAt, getLang()) }); w.hidden = false; }
  else w.hidden = true;
  $('datainfo').textContent = b ? t('set.dataInfo', { v: b.datasetVersion, date: niceDate(b.generatedAt, getLang()) }) : '';
}

function program(id) {
  const mp = app.state.myPrograms[id];
  if (mp && mp.custom) {
    const c = mp.custom;
    const contacts = [];
    if (c.main) contacts.push({ kind: 'call', value: c.main, role: 'main' });
    if (c.intake && c.intake !== c.main) contacts.push({ kind: 'call', value: c.intake, role: 'intake' });
    return { id, name: c.name, locality: c.locality, contacts, custom: true, status: 'active' };
  }
  const rid = resolveId(app.index, id);
  const p = rid ? app.index.byId.get(rid) : null;
  if (p) return p;
  // Not in the loaded country's data: use the copy saved with the list.
  // When the program's own country is loaded and it isn't there, it has left the dataset.
  if (mp && mp.snap) {
    const gone = !!(!app.dataStale && mp.snap.region && mp.snap.region.slice(0, 2) === app.dataCountry && regionLoaded(mp.snap.region));
    return { id, ...mp.snap, status: gone ? 'inactive' : (mp.snap.status || 'active'), fromSnap: true };
  }
  return null;
}
/** Street address from the dataset, like "1400 East Wasilla Shops Circle, Wasilla, AK 99654", or ''. */
function programAddress(id) {
  const p = id ? program(id) : null;
  if (!p || !p.address) return '';
  const cityLine = [p.locality && !/[,;/]/.test(p.locality) ? p.locality : '', [p.region ? p.region.slice(3) : '', p.postalCode || ''].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [p.address, cityLine].filter(Boolean).join(', ');
}
/**
 * The dataset marks addresses it could not confirm from an official source (addressConfirmed: false).
 * Ticking "Confirm the street address" on the call questions counts as confirming it.
 */
function addressUnconfirmed(id) {
  const p = id ? program(id) : null;
  return !!(p && p.address && p.addressConfirmed === false);
}
function addressNeedsConfirm(id) {
  const mp = id ? app.state.myPrograms[id] : null;
  return addressUnconfirmed(id) && !(mp && mp.questions && mp.questions.address);
}
/** The label is always rendered for an unconfirmed address and hidden once confirmed, so ticking the question needs no re-render. */
function addressFlagHtml(id, onAppt) {
  if (!addressUnconfirmed(id)) return '';
  const p = program(id);
  const note = p.addressNote ? pick(p.addressNote) : '';
  return '<p class="addr-flag" data-addr-for="' + esc(id) + '"' + (addressNeedsConfirm(id) ? '' : ' hidden') + '><span class="flag">' + esc(t('addr.unconfirmed')) + '</span> ' +
    esc(note ? note + ' ' : '') + esc(t(onAppt ? 'addr.confirmBeforeGo' : 'addr.askOnCall')) + '</p>';
}
function programName(id) { const p = program(id); return p ? p.name : t('mine.savedProgram'); }
function regionName(code) { const r = app.index.regions.get(code); return r ? pick(r.name) : code ? code.slice(3) : ''; }

/* ---------- shared bits ---------- */
function contactsHtml(contacts, { compact, pid } = {}) {
  const pidAttr = pid ? ' data-pid="' + esc(pid) + '"' : '';
  if (!contacts || !contacts.length) return '';
  let h = '<div class="phones">';
  contacts.forEach((c) => {
    const label = c.label ? pick(c.label) : c.role ? t('contact.' + c.role) : t('contact.' + c.kind);
    if (c.kind === 'call' || c.kind === 'tty') {
      h += '<a href="tel:' + esc(telHref(c.value)) + '"' + pidAttr + '><small>' + esc(c.kind === 'tty' ? t('contact.tty') : label) + '</small><span>' + esc(phoneDisplay(c.value)) + '</span></a>';
    } else if (c.kind === 'text') {
      const num = telHref(c.value);
      const href = 'sms:' + num + (c.keyword ? '?&body=' + encodeURIComponent(c.keyword) : '');
      const txt = c.keyword ? t('contact.textKeyword', { keyword: c.keyword, number: phoneDisplay(c.value) }) : phoneDisplay(c.value);
      h += '<a href="' + esc(href) + '"><small>' + esc(c.label ? t('contact.text') + ' · ' + pick(c.label) : t('contact.text')) + '</small><span>' + esc(txt) + '</span></a>';
    } else if ((c.kind === 'chat' || c.kind === 'web') && !compact) {
      const u = safeUrl(c.value);
      if (u) h += '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer"><small>' + esc(t('contact.' + c.kind)) + '</small><span>' + esc(new URL(u).hostname.replace(/^www\./, '')) + '</span></a>';
    }
  });
  return h + '</div>';
}

function firstPhone(p) {
  if (!p || !p.contacts) return null;
  return p.contacts.find((c) => c.kind === 'call' && c.role === 'intake') || p.contacts.find((c) => c.kind === 'call');
}

function careTags(p) {
  const c = p.care || {};
  const tags = [];
  if (c.coOccurring === 'yes') tags.push('<span class="tag strong">' + esc(t('care.both')) + '</span>');
  else {
    if (c.substanceUse) tags.push('<span class="tag">' + esc(t('care.sud')) + '</span>');
    if (c.mentalHealth) tags.push('<span class="tag">' + esc(t('care.mh')) + '</span>');
  }
  const a = p.audience || {};
  if (a.gender === 'women_only' || a.gender === 'men_only') tags.push('<span class="tag">' + esc(t('audtag.' + a.gender)) + '</span>');
  if (a.lgbtq === 'specific' || a.lgbtq === 'affirming') tags.push('<span class="tag">' + esc(t('audtag.lgbtq_' + a.lgbtq)) + '</span>');
  if (a.youth === 'youth_only' || a.youth === 'youth_and_adults') tags.push('<span class="tag">' + esc(t('audtag.' + a.youth)) + '</span>');
  if (a.ageMin != null && a.ageMax != null) tags.push('<span class="tag">' + esc(t('audtag.ages', { min: a.ageMin, max: a.ageMax })) + '</span>');
  (p.services || []).slice(0, 4).forEach((s) => tags.push('<span class="tag">' + esc(t('svc.' + s)) + '</span>'));
  const pay = app.state.profile.pay;
  if (takesPay(p, pay)) tags.push('<span class="tag ok">' + esc(t('pay.takes.' + pay)) + '</span>');
  return tags.length ? '<div class="tags">' + tags.join('') + '</div>' : '';
}

function verifyLine(v) {
  if (!v) return '';
  if (v.level === 'unconfirmed') return '<p class="note muted small">' + esc(t('find.unconfirmed')) + '</p>';
  return '<p class="note muted small">' + esc(t('find.verified', { date: niceDate(v.lastVerified, getLang()) })) + '</p>';
}

function statusPill(id) {
  const st = (app.state.myPrograms[id] && app.state.myPrograms[id].status) || 'new';
  const tone = (STATUSES.find((s) => s[0] === st) || ['', ''])[1];
  return '<span class="pill ' + tone + '">' + esc(t('status.' + st)) + '</span>';
}

function radio(name, value, current, label) {
  return '<label><input type="radio" name="' + name + '" value="' + value + '"' + (value === current ? ' checked' : '') + '> ' + esc(label) + '</label>';
}

function taskTitle(tk) {
  const name = tk.myProgramId ? programName(tk.myProgramId) : '';
  if ((tk.kind === 'ride' || tk.kind === 'refill') && !name) return t('task.' + tk.kind + 'Any');
  if (['callback', 'checkin', 'refcheck', 'ride', 'refill'].includes(tk.kind)) return t('task.' + tk.kind, { name });
  if (tk.kind === 'appt') return t('appt.title.' + (tk.apptKind || 'other'), { name });
  return tk.title || name || t('ics.reminder');
}

function timeLabel(hm) {
  if (!hm) return '';
  const [h, m] = hm.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(getLang(), { hour: 'numeric', minute: '2-digit' });
}

function apptDateLabel(due, day) {
  if (due < day) return '<span class="due">' + esc(t('appt.past', { date: niceDate(due, getLang()) })) + '</span>';
  if (due === day) return '<span class="due">' + esc(t('common.today')) + '</span>';
  return '<span>' + esc(new Date(due + 'T12:00').toLocaleDateString(getLang(), { weekday: 'long', month: 'short', day: 'numeric' })) + '</span>';
}

function dueLabel(due, day) {
  if (due < day) return '<span class="due">' + esc(t('today.overdue', { date: niceDate(due, getLang()) })) + '</span>';
  if (due === day) return '<span class="muted">' + esc(t('today.dueToday')) + '</span>';
  return '<span class="muted">' + esc(t('today.due', { date: niceDate(due, getLang()) })) + '</span>';
}

/* ---------- header summary ---------- */
function nextApptSum() {
  const day = today();
  const d = new Date();
  const a = nextAppointment(app.state, day, String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  if (!a) return '';
  const when = (a.due === day ? t('common.today') : niceDate(a.due, getLang())) + (a.time ? ' ' + timeLabel(a.time) : '');
  return '<a class="sum-appt" href="#today">' + esc(t('sum.nextAppt')) + ' <b>' + esc(when) + '</b></a>';
}

let lastDueAnnounced = null;
function setBadge(elId, n, key) {
  const el = $(elId);
  if (!el) return;
  el.hidden = !n;
  const html = n ? n + '<span class="sr"> ' + esc(t(key)) + '</span>' : '';
  if (el.innerHTML !== html) el.innerHTML = html;
}
function renderSum() {
  const s = summary(app.state, today());
  if (lastDueAnnounced !== null && s.due !== lastDueAnnounced) $('sumlive').textContent = s.due + ' ' + t('sum.due');
  lastDueAnnounced = s.due;
  // Counts that open the matching programs on My list; a zero count is not shown.
  const pill = (n, key, filter) => n
    ? '<a class="sum-pill" href="#mylist" data-filter="' + filter + '"><b>' + n + '</b>' + esc(t(key)) + '</a>'
    : '';
  const html = pill(s.waitlisted, 'sum.waitlisted', 'wait') + pill(s.intake, 'sum.intake', 'intake') + nextApptSum();
  // "Due" and "on my list" are red badges on the Today and My list buttons instead of pills.
  setBadge('badge-today', s.due, 'sum.due');
  setBadge('badge-mylist', s.onList, 'sum.onList');
  // Skip identical updates so focus on the "Next appointment" link is not lost.
  if ($('sum').innerHTML !== html) $('sum').innerHTML = html;
}

/* ---------- Today ---------- */
function taskCard(tk, day, primary) {
  const p = tk.myProgramId ? program(tk.myProgramId) : null;
  const ph = firstPhone(p);
  let h = '<article class="card' + (primary ? ' next' : '') + '">';
  if (primary) h += '<h2>' + esc(t('today.next')) + '</h2>';
  h += '<div class="head"><div' + (tk.kind === 'appt' ? ' class="appt"' : '') + '><h3>' + esc(taskTitle(tk)) + '</h3><div class="meta">' + (tk.kind === 'appt' ? apptDateLabel(tk.due, day) : dueLabel(tk.due, day)) +
    (tk.time ? ' · ' + esc(timeLabel(tk.time)) : '') +
    (tk.repeat ? ' · ' + esc(t('mine.repeatWeekly', { n: tk.repeat.everyDays })) : '') + '</div>' +
    (tk.place ? '<div class="meta">' + esc(tk.place) + '</div>' + (tk.myProgramId && tk.place === programAddress(tk.myProgramId) ? addressFlagHtml(tk.myProgramId, true) : '') : '') +
    (tk.note ? '<p class="note">' + esc(tk.note) + '</p>' : '') +
    (tk.kind === 'appt' && tk.apptKind === 'intake' && !tk.done ? papersLine() : '') +
    '</div></div>';
  h += '<div class="row">';
  if (ph) h += '<a class="btn' + (primary ? ' big' : '') + '" href="tel:' + esc(telHref(ph.value)) + '"' + (tk.myProgramId ? ' data-pid="' + esc(tk.myProgramId) + '"' : '') + '>' + esc(t('contact.call')) + ' ' + esc(phoneDisplay(ph.value)) + '</a>';
  if (!(tk.kind === 'appt' && tk.due > day)) h += '<button class="btn ghost" data-act="taskdone" data-id="' + esc(tk.id) + '">' + esc(t(tk.kind === 'appt' ? 'appt.went' : 'today.done')) + '</button>';
  if (tk.due <= day && tk.kind !== 'appt') h += '<button class="btn ghost" data-act="snooze" data-id="' + esc(tk.id) + '">' + esc(t('today.notToday')) + '</button>';
  if (!(tk.kind === 'appt' && tk.due < day)) h += '<button class="btn ghost" data-act="calpick" data-id="' + esc(tk.id) + '" aria-expanded="false">' + esc(t('today.calendar')) + '</button>';
  if (tk.kind === 'appt' && tk.due <= day) h += '<button class="btn ghost" data-act="apptmissed" data-id="' + esc(tk.id) + '">' + esc(t('appt.didntGo')) + '</button>';
  h += '</div></article>';
  return h;
}

/** "Papers for intake: 2 of 6 ready", linking to the paperwork list. */
function papersLine() {
  const ps = app.state.papers || [];
  const ready = ps.filter((p) => p.have === 'yes').length;
  return '<p class="note small papers-line"><a href="#papers">' + esc(t('paper.progress', { n: ready, total: ps.length })) + '</a></p>';
}

/** After a program's number was tapped and the person came back: ask how the call went. */
function callAskHtml() {
  const id = app.callAsk;
  if (!id || !program(id)) return '';
  return '<div class="card callask" id="callask" tabindex="-1"><h2>' + esc(t('call.askTitle', { name: programName(id) })) + '</h2>' +
    '<div class="outcomes">' + Object.keys(OUTCOMES).map((o) => '<button class="btn ghost" data-act="outcome" data-from="ask" data-o="' + o + '" data-id="' + esc(id) + '">' + esc(t('outcome.' + o)) + '</button>').join('') +
    '</div><div class="row"><button class="linkbtn" data-act="callasknot">' + esc(t('call.askNotNow')) + '</button></div></div>';
}

/** The call question sits above every view, so showing it never re-renders (and clears) a form. */
let lastCallAsk = '';
function renderCallAsk() { const host = $('callask-host'); const html = callAskHtml(); if (host && html !== lastCallAsk) { host.innerHTML = html; lastCallAsk = html; } }

function renderToday() {
  const day = today();
  const pl = plan(app.state, day);
  // Folded groups the person opened stay open when the plan re-renders (ticking a step, a toast's Undo).
  const opened = new Set([...document.querySelectorAll('#v-today details[data-grp][open]')].map((d) => d.getAttribute('data-grp')));
  let h = '<h2 class="viewtitle">' + esc(t('nav.today')) + '</h2><div class="plan-grid"><div class="plan-now">';
  const n = pl.next;
  if (!n) h += '<div class="card next"><h2>' + esc(t('today.next')) + '</h2><p class="note">' + esc(t('today.nothing')) + '</p></div>';
  else if (n.type === 'task') h += taskCard(n.task, day, true);
  else if (n.type === 'start') {
    h += '<div class="card next"><h2>' + esc(t('today.next')) + '</h2><p class="note">' + esc(t('today.start')) + '</p><div class="row"><a class="btn big" href="#find">' + esc(t('today.startBtn')) + '</a></div></div>';
  } else if (n.type === 'step') {
    h += '<div class="card next"><h2>' + esc(t('today.next')) + '</h2><div class="meta">' + esc(t('stage.' + n.stage)) + '</div><p class="note">' + esc(t('step.' + n.step)) + '</p><div class="row">' +
      '<button class="btn" data-act="stepdone" data-id="' + n.step + '">' + esc(t('today.done')) + '</button>' +
      stepButtons(n.step, true) + (n.step === 'county' && app.state.profile.region ? '<button class="btn ghost small-btn" data-act="officejump">' + esc(t('office.find.' + (app.state.profile.region.slice(0, 2) === 'CA' ? 'CA' : 'US'))) + '</button>' : '') + (STEP_TOOL[n.step] ? '<button class="btn ghost small-btn" data-act="tooljump" data-id="' + n.step + '">' + esc(t('tool.' + STEP_TOOL[n.step])) + '</button>' : '') + (n.step === 'cover' ? '<button class="btn ghost small-btn" data-act="payjump">' + esc(t('act.cover')) + '</button>' : '') + (SCRIPT_STEPS.includes(n.step) ? '<button class="btn ghost small-btn" data-act="sayjump" data-id="' + n.step + '">' + esc(t('act.say')) + '</button>' : '') + '</div></div>';
  }
  if (pl.also.length) h += '<h3 class="grp">' + esc(t('today.alsoDue')) + '</h3><div class="list">' + pl.also.map((tk) => taskCard(tk, day)).join('') + '</div>';
  const missed = missedAppointments(app.state, day);
  if (missed.length) h += '<h3 class="grp">' + esc(t('appt.missedTitle')) + '</h3><div class="list">' + missed.map((tk) => taskCard(tk, day)).join('') + '</div>';
  // This week: everything due in the next 7 days. Later: appointments further out, folded.
  const coming = comingUp(app.state, day);
  const week = addDays(day, 7);
  const soon = coming.filter((tk) => tk.due <= week), later = coming.filter((tk) => tk.due > week);
  if (soon.length) h += '<h3 class="grp">' + esc(t('plan.week')) + '</h3><div class="list">' + soon.map((tk) => taskCard(tk, day)).join('') + '</div>';
  if (later.length) h += '<details class="later" data-grp="later"' + (opened.has('later') ? ' open' : '') + '><summary>' + esc(t('plan.later')) + ' <span class="muted">(' + later.length + ')</span></summary><div class="list">' + later.map((tk) => taskCard(tk, day)).join('') + '</div></details>';
  const anyOpen = app.state.tasks.some((tk) => !tk.done);
  // Chrome etc. on iPhone can't add to Apple Calendar, so there is no bulk file option there.
  if (anyOpen && !isIosOtherBrowser()) h += '<div class="row"><button class="btn ghost" data-act="icsall">' + esc(t('today.calendarAll')) + '</button></div>';
  // Shown until the person first opens a calendar choice; it is also on the Privacy page.
  if (anyOpen && !app.state.profile.calTipSeen) h += '<p class="note muted small">' + esc(t('today.reminderNote')) + '</p>';
  h += '</div>' + stepsHtml(opened) + '</div>';
  $('v-today').innerHTML = h;
}

/**
 * After ticking or skipping a step: keep focus on it, or, when its stage just folded away (done, or reopened),
 * on the current stage's heading, and say it was saved.
 */
function focusStepAfter(stepId, skipBtn = false) {
  const el = document.querySelector((skipBtn ? '[data-act="stepskip"][data-id="' : '[data-step="') + CSS.escape(stepId) + '"]') ||
    document.querySelector('[data-step="' + CSS.escape(stepId) + '"]');
  if (el && !el.closest('details:not([open])')) { el.focus({ preventScroll: true }); return; }
  focusPlanStage();
}
/** Focus the current stage's heading (scrolled into view) and announce the save; used when a control folded away. */
function focusPlanStage() {
  const h = $('stage-cur-h') || $('plan-steps');
  if (h) { h.focus({ preventScroll: true }); h.scrollIntoView({ block: 'nearest' }); }
  // Clear first, so a screen reader announces the same word again.
  const live = $('sumlive'); live.textContent = '';
  setTimeout(() => { if (!live.textContent) live.textContent = t('common.saved'); }, 50); // don't overwrite a newer announcement
}

/**
 * The buttons that do a step (and its progress line). inCard: the Up next card, where the main button
 * sits beside "I did it" and the line goes under them.
 */
function stepButtons(stepId, inCard = false) {
  const a = stepActions(app.state, stepId, today());
  const btn = (x) => x.href
    ? '<a class="btn' + (x.primary && !inCard ? '' : ' ghost') + ' small-btn" href="' + x.href + '">' + esc(t(x.label)) + '</a>'
    : '<button class="btn' + (x.primary && !inCard ? '' : ' ghost') + ' small-btn" data-act="go" data-go="' + esc(x.go) + '">' + esc(t(x.label)) + '</button>';
  const meta = a.meta ? '<span class="meta">' + esc(t(a.meta.key, a.meta.key === 'prog.nextCheckin' ? { date: niceDate(a.meta.params.date) } : a.meta.params)) + '</span>' : '';
  // On the Up next card a step with no button still gets a way to the full list of steps.
  const none = !a.buttons.length && inCard ? '<a class="btn ghost small-btn" href="#steps">' + esc(t('today.openSteps')) + '</a>' : '';
  return a.buttons.map(btn).join('') + none + meta;
}

/** Carry out a step's button: open the tool it names, already set up. */
function goStep(go) {
  const st = app.state;
  const to = (view, after) => { history.replaceState(null, '', '#' + view); route(); if (after) after(); else landOn(view); };
  if (go === 'region') { app.filtersOpen = true; to('find', () => { landOn('find'); const r = $('region'); if (r) { r.scrollIntoView({ block: 'center' }); r.focus(); try { if (r.showPicker) r.showPicker(); } catch { /* focus is enough */ } } }); return; }
  if (go === 'refill') { remindBeforeIntake('refill'); return; }
  if (go === 'find') { app.svc = ''; to('find'); return; }
  if (go.startsWith('svc:')) { app.svc = go.slice(4); app.limit = 25; to('find', () => { landOn('find'); const h = $('results-h'); if (h) { h.scrollIntoView({ block: 'start' }); h.focus({ preventScroll: true }); } }); return; }
  if (go === 'haveassess') {
    const u = snapshot();
    const pp = st.papers.find((x) => x.id === 'assessment'); if (pp) pp.have = 'yes';
    st.steps.assess = 'done'; save(); render(); focusPlanStage(); toast(t('common.saved'), u); return;
  }
  if (go.startsWith('mine:')) { app.mineFilter = go.slice(5); to('mylist'); return; }
  if (go === 'callnext' || go === 'rules') {
    const id = go === 'callnext' ? nextToCall(st) : waitNoRule(st)[0];
    app.mineFilter = null; app.detailsOpen = go === 'rules' ? id || '' : app.detailsOpen;
    to('mylist', () => {
      const card = id && $('mp-' + cssId(id));
      if (!card) { landOn('mylist'); return; }
      card.scrollIntoView({ block: 'start' });
      const f = go === 'rules' ? card.querySelector('[data-f="checkInRule"]') : card.querySelector('a[href^="tel:"]') || card.querySelector('[data-act="logcall"]');
      (f || card).focus({ preventScroll: true });
    });
  }
}

/** Names of the programs on My list that are still in play, for the referral script. */
function liveProgramNames() {
  return Object.keys(app.state.myPrograms).filter((id) => app.state.myPrograms[id].status !== 'no').map((id) => (program(id) || {}).name).filter(Boolean);
}

/** The "What to say" panel under a step: who is calling, the script, tips, Copy and Show large. */
function sayHtml(s) {
  const who = app.state.profile.sayWho;
  const parts = scriptParts(s, who, s === 'multi' ? liveProgramNames() : []);
  const radio = (w) => '<label><input type="radio" name="saywho-' + s + '" value="' + w + '"' + (who === w ? ' checked' : '') + '> ' + esc(t('say.' + w)) + '</label>';
  let h = '<div class="say' + (app.sayBig ? ' big' : '') + '" id="say-' + s + '">' +
    '<fieldset class="say-who choices"><legend>' + esc(t('say.who')) + '</legend>' + radio('me') + radio('helper') + '</fieldset>' +
    '<p class="muted small">' + esc(t('say.lead')) + '</p>' +
    '<blockquote class="say-text" id="say-text-' + s + '" tabindex="-1">' + esc(t(parts[0].key, parts[0].params)) + '</blockquote>';
  parts.slice(1).forEach((p) => { h += '<p class="small' + (p.cls ? ' ' + p.cls : '') + '">' + esc(t(p.key, p.params)) + '</p>'; });
  return h + '<div class="row"><button class="btn ghost small-btn" data-act="saycopy" data-id="' + s + '">' + esc(t('say.copy')) + '</button>' +
    '<button class="btn ghost small-btn" data-act="saybig" data-id="' + s + '" aria-pressed="' + app.sayBig + '">' + esc(t('say.large')) + '</button></div></div>';
}

/* ---------- Get ready tools (medication list, While I'm away, ride, packing) ---------- */
function intakeToday() { const n = nextIntake(app.state, today()); return !!n && n.due === today(); }

function toolHtml(s, tool) {
  const body = tool === 'medlist' ? medlistHtml() : tool === 'away' ? awayHtml() : tool === 'ride' ? rideHtml() : tool === 'leave' ? leaveHtml() : packHtml();
  return '<div class="say tool" id="tool-' + s + '" tabindex="-1">' + body + '</div>';
}

function medlistHtml() {
  const meds = app.state.meds;
  let h = '<p class="small tip">' + esc(t('med.lead')) + '</p>';
  if (!meds.length) h += '<p class="small">' + esc(t('med.empty')) + '</p>';
  meds.forEach((m, i) => {
    h += '<fieldset class="medrow"><legend>' + esc(t('med.n', { n: i + 1 })) + '</legend><div class="two">' +
      MED_FIELDS.map((f) => '<label class="f">' + esc(t('med.' + f)) + '<input type="text" data-med="' + f + '" data-id="' + esc(m.id) + '" value="' + esc(m[f] || '') + '" maxlength="300" autocomplete="off"></label>').join('') +
      '</div><button class="linkbtn" data-act="medrm" data-id="' + esc(m.id) + '">' + esc(t('med.remove')) + '</button></fieldset>';
  });
  return h + '<div class="row"><button class="btn ghost small-btn" data-act="medadd">' + esc(t('med.add')) + '</button>' +
    (meds.length ? '<button class="btn ghost small-btn" data-act="medprint">' + esc(t('med.print')) + '</button>' : '') + '</div>';
}

function awayProgress() {
  return t('tool.progress', { n: AWAY_KEYS.filter((k) => app.state.ready.away[k]).length, total: AWAY_KEYS.length });
}
function awayHtml() {
  const r = app.state.ready;
  let h = '<p class="small tip">' + esc(t('away.lead')) + '</p><p class="meta" id="away-prog">' + esc(awayProgress()) + '</p>';
  Object.entries(AWAY).forEach(([g, items]) => {
    h += '<fieldset class="awaygrp"><legend>' + esc(t('away.' + g)) + '</legend><ul class="checks">' +
      items.map((i) => '<li><label><input type="checkbox" data-away="' + g + '.' + i + '"' + (r.away[g + '.' + i] ? ' checked' : '') + '><span>' + esc(t('away.' + g + '.' + i)) + '</span></label></li>').join('') + '</ul>' +
      '<label class="f">' + esc(t('away.note')) + '<textarea data-awaynote="' + g + '" rows="2" maxlength="2000" placeholder="' + esc(t('away.notePh')) + '">' + esc(r.awayNotes[g] || '') + '</textarea></label></fieldset>';
  });
  return h;
}

function rideHtml() {
  const day = today();
  const tk = nextIntake(app.state, day);
  if (!tk) return '<p class="small">' + esc(t('ride.noIntake')) + '</p><div class="row"><a class="btn ghost small-btn" href="#mylist">' + esc(t('nav.mylist')) + '</a></div>';
  const name = tk.myProgramId ? programName(tk.myProgramId) : '';
  const place = (tk.place || '').trim() || (tk.myProgramId ? programAddress(tk.myProgramId) : '');
  const apple = isAppleDevice();
  let h = '<p>' + (name ? '<b>' + esc(name) + '</b><br>' : '') + esc(niceDate(tk.due, getLang())) + (tk.time ? ', ' + esc(timeLabel(tk.time)) : '') + '</p>';
  if (place) {
    h += '<p class="small">' + esc(place) + '</p><div class="row"><a class="btn ghost small-btn" href="' + esc(mapsUrl(place, apple)) + '" target="_blank" rel="noopener noreferrer">' + esc(t('ride.maps')) + '</a></div>' +
      '<details class="calmore"><summary>' + esc(t('ride.mapsShort')) + '</summary><p class="hint">' + esc(t(apple ? 'ride.mapsNote.apple' : 'ride.mapsNote.google')) + '</p></details>';
  } else h += '<p class="small">' + esc(t('ride.noAddress')) + '</p>';
  h += '<ul class="checks"><li><label><input type="checkbox" data-ride="asked"' + (app.state.ready.rideAsked ? ' checked' : '') + '><span>' + esc(t('ride.asked')) + '</span></label></li></ul>';
  const set = app.state.tasks.find((x) => x.kind === 'ride' && !x.done && x.intakeId === tk.id);
  h += set ? '<p class="small">' + esc(t('tool.reminded', { date: niceDate(set.due, getLang()) })) + '</p>'
    : '<div class="row"><button class="btn ghost small-btn" data-act="rideremind">' + esc(t('ride.remind')) + '</button></div>';
  return h;
}

function leaveProgress() { return t('tool.progress', { n: LEAVE_QS.filter((q) => app.state.ready.leave[q]).length, total: LEAVE_QS.length }); }
/** Questions to ask before a program ends, each with a place for the answer. */
function leaveHtml() {
  const r = app.state.ready;
  return '<p class="small tip">' + esc(t('leave.lead')) + '</p><p class="meta" id="leave-prog">' + esc(leaveProgress()) + '</p><ul class="checks leaveqs">' +
    LEAVE_QS.map((q) => '<li><label><input type="checkbox" data-leave="' + q + '"' + (r.leave[q] ? ' checked' : '') + '><span>' + esc(t('leave.q.' + q)) + '</span></label>' +
      '<label class="f">' + esc(t('leave.answer')) + '<textarea data-leavenote="' + q + '" rows="2" maxlength="2000" aria-label="' + esc(t('leave.answer') + ': ' + t('leave.q.' + q)) + '">' + esc(r.leaveNotes[q] || '') + '</textarea></label></li>').join('') + '</ul>';
}

function packProgress(rows) { return t('tool.progress', { n: rows.filter((r) => app.state.ready.pack[r.key]).length, total: rows.length }); }
function packHtml() {
  const rows = packItems(app.state);
  return '<p class="small tip">' + esc(t('pack.lead')) + '</p><p class="meta" id="pack-prog">' + esc(packProgress(rows)) + '</p><ul class="checks">' +
    rows.map((r) => '<li><label><input type="checkbox" data-pack="' + esc(r.key) + '"' + (app.state.ready.pack[r.key] ? ' checked' : '') + '><span>' + esc(r.label || t(r.labelKey)) + '</span></label></li>').join('') + '</ul>';
}

/** Print only the medication list: a print-only copy, shown while the print dialog is open. */
function printMeds() {
  let area = $('printarea');
  if (!area) { area = document.createElement('div'); area.id = 'printarea'; document.body.appendChild(area); }
  const meds = namedMeds(app.state);
  area.innerHTML = '<h1>' + esc(t('med.printTitle')) + '</h1><table><thead><tr>' + MED_FIELDS.map((f) => '<th>' + esc(t('med.' + f)) + '</th>').join('') + '</tr></thead><tbody>' +
    meds.map((m) => '<tr>' + MED_FIELDS.map((f) => '<td>' + esc(m[f] || '') + '</td>').join('') + '</tr>').join('') + '</tbody></table><p>' + esc(t('med.printDate', { date: niceDate(today(), getLang()) })) + '</p>';
  document.body.classList.add('printing');
  // afterprint is late or missing in some mobile browsers: also end when print media stops matching.
  const mq = window.matchMedia ? matchMedia('print') : null;
  const onMq = (e) => { if (!e.matches) done(); };
  const done = () => { clearPrint(); window.removeEventListener('afterprint', done); if (mq) mq.removeEventListener('change', onMq); };
  window.addEventListener('afterprint', done);
  if (mq) mq.addEventListener('change', onMq);
  window.print();
}
/** Take the print-only copy of the medication list out of the page. */
function clearPrint() { document.body.classList.remove('printing'); const a = $('printarea'); if (a) a.innerHTML = ''; }

/** Open a step's tool and bring it into view (from the Up next card it may sit in a fold). */
function openTool(s) {
  app.toolOpen = s; render();
  const box = $('tool-' + s);
  if (!box) return;
  const d = box.closest('details'); if (d) d.open = true;
  box.scrollIntoView({ block: 'start' });
  box.focus({ preventScroll: true });
}

/** A reminder before intake (ride: the day before; refill: a week before), as a task with Add to calendar. */
function remindBeforeIntake(kind) {
  const day = today();
  const tk = nextIntake(app.state, day);
  if (!tk) return;
  const u = snapshot();
  const r = setIntakeReminder(app.state, kind, tk, day, () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  save(); render();
  toast(t('tool.reminded', { date: niceDate(r.due, getLang()) }), u);
}

/** Under "Find which local office…": the official lookup page, health authority or intake line for the saved region. */
function officesHtml() {
  const pr = app.state.profile;
  if (!pr.region) return '';
  const cc = pr.region.slice(0, 2);
  const call211 = '<div class="row"><a class="btn ghost small-btn" href="tel:211">' + esc(t('office.call211')) + '</a></div>';
  let h = '<div class="say offices" id="offices" tabindex="-1"><h4 class="stage-h">' + esc(t('office.title.' + (cc === 'CA' ? 'CA' : 'US'))) + '</h4>';
  // Data still loading, from another country, or cached from before offices were added: just point to 211
  // (it answers nearly everywhere in the US and Canada), without saying none is listed.
  const b = app.index.bundle;
  if (!b || app.dataCountry !== cc || !Array.isArray(b.localOffices)) return h + '<p class="small">' + esc(t('office.ask211')) + '</p>' + call211 + '</div>';
  const list = officesFor(b, pr.region);
  if (!list.length) return h + '<p class="small">' + esc(t('office.none', { region: regionName(pr.region) })) + '</p>' + call211 + '</div>';
  list.forEach((o) => {
    const site = safeUrl(o.url);
    h += '<div class="office"><p><b>' + esc(pick(o.name)) + '</b>' + (o.area && !pick(o.name).includes(o.area) ? ' <span class="muted">· ' + esc(o.area) + '</span>' : '') + '</p>' +
      (o.note ? '<p class="small tip">' + esc(pick(o.note)) + '</p>' : '') + '<div class="row">' +
      (o.phone ? '<a class="btn ghost small-btn" href="tel:' + esc(telHref(o.phone)) + '">' + esc(t('office.call', { phone: phoneDisplay(o.phone) })) + '</a>' : '') +
      (site ? '<a class="btn ghost small-btn" href="' + esc(site) + '" target="_blank" rel="noopener noreferrer">' + esc(t('office.open')) + '</a>' : '') + '</div></div>';
  });
  // A record may serve only part of the region (an area): 211 for everyone else.
  return h + '<p class="small">' + esc(t('office.other')) + '</p>' + call211 + '<p class="small tip">' + esc(t('office.foot')) + '</p></div>';
}

/** Answers to "How will you pay?" for the country picked (both countries' until one is). */
function payOptions() { return payOptionsFor(app.state.profile.country); }

/** "How will you pay?" under the coverage step: one tap saves it (and ticks the step). */
function payPicker() {
  const pay = app.state.profile.pay;
  return '<div class="say paybox" id="paybox"><fieldset class="say-who choices"><legend>' + esc(t('pay.title')) + '</legend>' +
    payOptions().map((v) => '<label><input type="radio" name="paystep" value="' + v + '"' + (pay === v ? ' checked' : '') + '> ' + esc(t('pay.' + v)) + '</label>').join('') +
    '</fieldset><p class="small tip">' + esc(t('pay.lead')) + '</p></div>';
}

/** Save the answer. An answer Programs can use turns that filter on (it shows, and can be turned off, in Programs). */
function setPay(v, fromStep) {
  const pr = app.state.profile;
  const u = snapshot();
  pr.pay = v;
  pr.payOnly = fromStep ? payFilters(v) : pr.payOnly && payFilters(v);
  // A step the person had reopened by hand follows the new answer.
  if (app.state.steps.cover === 'open') delete app.state.steps.cover;
  app.limit = 25;
  save();
  return u;
}

/** Open a step's script and bring it into view (from the Up next card, it may sit in a fold). */
function openSay(s) {
  app.sayOpen = s; render();
  const box = $('say-' + s);
  if (!box) return;
  const d = box.closest('details'); if (d) d.open = true;
  box.scrollIntoView({ block: 'start' });
  const q = $('say-text-' + s); if (q) q.focus({ preventScroll: true });
}

async function copySay(s) {
  const q = $('say-text-' + s);
  if (!q) return;
  try { await navigator.clipboard.writeText(q.textContent); toast(t('say.copied')); }
  // No clipboard access: say how to copy by hand. Selecting the text for them would pause swipe to leave.
  catch { toast(t('say.copyFail')); }
}

/** One stage's checklist (and, for "Get ready for intake", the paperwork list). */
function stageChecks(st) {
  let h = '<ul class="checks">';
  st.steps.forEach((s) => {
    const v = app.state.steps[s];
    const checked = stepDone(app.state, s) && v !== 'skipped';
    // "Does not apply" only where it can still matter: open steps, and skipped ones (to undo it).
    const live = !checked && v !== 'skipped';
    const say = live && SCRIPT_STEPS.includes(s);
    // The Before you leave answers matter most after the step is ticked, so that tool stays.
    const tool = (live || s === 'after') && STEP_TOOL[s];
    // On the day of an intake, the packing list is open without a tap.
    const toolShown = tool && (app.toolOpen === s || (s === 'intakeday' && intakeToday() && !app.packClosed));
    const acts = (live ? stepButtons(s) : '') + (tool ? '<button class="linkbtn" data-act="tool" data-id="' + s + '" aria-expanded="' + !!toolShown + '"' + (toolShown ? ' aria-controls="tool-' + s + '"' : '') + '>' + esc(t('tool.' + tool)) + '</button>' : '') + (say ? '<button class="linkbtn" data-act="say" data-id="' + s + '" aria-expanded="' + (app.sayOpen === s) + '"' + (app.sayOpen === s ? ' aria-controls="say-' + s + '"' : '') + '>' + esc(t('act.say')) + '</button>' : '');
    h += '<li class="' + (v === 'skipped' ? 'skipped' : '') + '"><label><input type="checkbox" data-step="' + s + '"' + (checked ? ' checked' : '') + '><span>' + esc(t('step.' + s)) + '</span></label>' +
      (acts ? '<div class="step-act">' + acts + '</div>' : '') + (say && app.sayOpen === s ? sayHtml(s) : '') + (live && s === 'county' ? officesHtml() : '') + (live && s === 'cover' ? payPicker() : '') + (toolShown ? toolHtml(s, tool) : '') +
      (checked ? '' : '<button class="linkbtn" data-act="stepskip" data-id="' + s + '" aria-pressed="' + (v === 'skipped') + '">' + esc(t('steps.skip')) + '</button>') + '</li>';
  });
  return h + '</ul>' + (st.id === 'ready' ? papersHtml() : '');
}

/** The steps half of Plan: a progress bar, the current stage open, the rest folded. */
function stepsHtml(opened) {
  const g = planStages(app.state, STAGES);
  const num = (st) => STAGES.indexOf(st) + 1;
  const fold = (key, summary, body) => '<details class="stage-more" data-grp="' + key + '"' + (opened.has(key) ? ' open' : '') + '><summary>' + summary + '</summary>' + body + '</details>';
  const block = (st, withNum) => '<h4 class="stage-h">' + (withNum ? num(st) + '. ' : '') + esc(t('stage.' + st.id)) + '</h4>' + stageChecks(st);
  let h = '<div class="plan-steps" id="plan-steps" tabindex="-1"><h3 class="grp">' + esc(t('plan.steps')) + '</h3>';
  if (g.current) {
    h += '<div class="stagebar" aria-hidden="true">' + STAGES.map((st) => '<span class="seg' + (st === g.current ? ' cur' : g.done.includes(st) ? ' done' : '') + '"></span>').join('') + '</div>' +
      '<p class="meta">' + esc(t('plan.stageOf', { n: num(g.current), total: STAGES.length })) + '</p>' +
      '<div class="card stage-cur"><h4 class="stage-h" id="stage-cur-h" tabindex="-1">' + num(g.current) + '. ' + esc(t('stage.' + g.current.id)) + '</h4>' + stageChecks(g.current) + '</div>';
  }
  if (g.next) h += fold('next:' + g.next.id, esc(t('plan.comingNext', { stage: num(g.next) + '. ' + t('stage.' + g.next.id) })), stageChecks(g.next));
  if (g.other.length) h += fold('other', esc(t(g.otherEarlier ? 'plan.otherStages' : 'plan.laterStages')), g.other.map((st) => block(st, true)).join(''));
  if (g.done.length) h += fold('done', esc(t('plan.alreadyDone')), g.done.map((st) => block(st, false)).join(''));
  return h + '<p class="note muted small">' + esc(t('steps.lead')) + '</p></div>';
}

/* ---------- Find ---------- */
function renderFind() {
  const pr = app.state.profile;
  // Once a place is picked the filters fold into one line, so the results are on screen.
  // On wide screens the filters sit beside the results, so they stay open.
  const wide = window.matchMedia && window.matchMedia('(min-width: 1024px)').matches;
  const folded = !!(pr.country && pr.region) && !app.filtersOpen && !wide;
  let f = '<div class="card filtercard"><fieldset><legend>' + esc(t('where.title')) + '</legend><div class="choices">' +
    radio('country', 'US', pr.country, t('country.US')) + radio('country', 'CA', pr.country, t('country.CA')) + '</div></fieldset>';
  if (pr.country) {
    const regs = app.index.bundle ? [...app.index.regions.values()] : [];
    regs.sort((a, b) => pick(a.name).localeCompare(pick(b.name), getLang()));
    // Until a state or province is picked, nothing is listed, so the select is highlighted and says so.
    const need = !pr.region;
    f += '<label class="f' + (need ? ' needpick' : '') + '" for="region">' + esc(t('where.region.' + pr.country)) +
      '<select id="region"' + (need ? ' aria-describedby="region-hint"' : '') + '><option value="">' + esc(t('where.choose')) + '</option>' +
      regs.map((r) => '<option value="' + esc(r.code) + '"' + (r.code === pr.region ? ' selected' : '') + '>' + esc(pick(r.name)) + '</option>').join('') + '</select></label>';
    f += '<p class="hint pickhint" id="region-hint"' + (need ? '' : ' hidden') + '>' + esc(t('find.pickRegionHint.' + pr.country)) + '</p>';
  }
  f += '</div>';
  f += '<div class="card filtercard"><fieldset><legend>' + esc(t('need.title')) + '</legend><div class="choices">' +
    ['any', 'both', 'sud', 'mh'].map((v) => radio('need', v, pr.need, t('need.' + v))).join('') + '</div>' +
    '<p class="hint">' + esc(t(pr.need === 'both' ? 'need.bothHint' : 'need.anyHint')) + '</p></fieldset>';
  f += '<fieldset><legend>' + esc(t('aud.title')) + '</legend><div class="choices">' +
    ['any', 'women', 'men', 'lgbtq'].map((v) => radio('audience', v, pr.audience, t('aud.' + v))).join('') +
    '<label><input type="checkbox" id="youth"' + (pr.youth ? ' checked' : '') + '> ' + esc(t('aud.youth')) + '</label></div>' +
    '<p class="hint">' + esc(t('aud.youthHint')) + '</p></fieldset>';
  f += '<fieldset><legend><label for="pay">' + esc(t('pay.title')) + '</label></legend><select id="pay"><option value="">' + esc(t('pay.choose')) + '</option>' +
    payOptions().map((v) => '<option value="' + v + '"' + (pr.pay === v ? ' selected' : '') + '>' + esc(t('pay.' + v)) + '</option>').join('') + '</select>' +
    (payFilters(pr.pay) ? '<div class="choices"><label><input type="checkbox" id="payonly"' + (pr.payOnly ? ' checked' : '') + '> ' + esc(t('pay.only.' + pr.pay)) + '</label></div><p class="hint">' + esc(t('pay.onlyHint')) + '</p>' : '') +
    '</fieldset></div>';
  let h = '<h2 class="viewtitle">' + esc(t('nav.find')) + '</h2><div class="find-grid"><div class="find-side">';
  if (folded) {
    const parts = [regionName(pr.region), t('need.short.' + pr.need), t('aud.' + pr.audience)].concat(pr.youth ? [t('aud.youth')] : []).concat(pr.payOnly && payFilters(pr.pay) ? [t('pay.takes.' + pr.pay)] : []);
    h += '<div class="filters-sum"><span>' + esc(parts.join(' · ')) + '</span><button class="btn ghost small-btn" data-act="filtersopen" aria-expanded="false">' + esc(t('find.change')) + '</button></div>';
  } else {
    h += f;
    if (pr.country && pr.region && !wide) h += '<div class="row"><button class="btn small-btn" data-act="filtersdone">' + esc(t('find.doneFilters')) + '</button></div>';
  }
  h += '<input type="search" id="q" placeholder="' + esc(t('find.search')) + '" aria-label="' + esc(t('find.search')) + '" value="' + esc(app.q) + '" class="findq">';
  h += '</div><div class="find-main"><div id="results"></div>';
  h += moreCard();
  h += '<details class="addown"><summary>' + esc(t('find.customTitle')) + '</summary><div class="card"><p class="note">' + esc(t('find.customHint')) + '</p><div class="two">' +
    ['name', 'city', 'main', 'intake'].map((k) => '<label class="f" for="c-' + k + '">' + esc(t('find.custom' + k[0].toUpperCase() + k.slice(1))) +
      '<input type="' + (k === 'main' || k === 'intake' ? 'tel' : 'text') + '" id="c-' + k + '" autocomplete="off"></label>').join('') +
    '</div><div class="row"><button class="btn" data-act="addcustom">' + esc(t('find.customAdd')) + '</button><span class="muted" id="c-msg" role="status"></span></div></div></details></div></div>';
  placeFooter(true); // take the footer out before the view is replaced
  $('v-find').innerHTML = h;
  renderResults();
  placeFooter();
}

/** Wide screens on Find: the disclaimer footer sits under the filters in the left column. Elsewhere it is at the page bottom. */
const WIDE = '(min-width: 1024px)';
function placeFooter(out = false) {
  const f = document.querySelector('footer'); if (!f) return;
  const wide = window.matchMedia && window.matchMedia(WIDE).matches;
  const side = !out && app.view === 'find' && wide ? document.querySelector('#v-find .find-side') : null;
  if (side) { if (f.parentNode !== side) side.appendChild(f); f.classList.add('in-side'); f.classList.remove('wrap'); return; }
  if (f.parentNode !== document.body) document.body.insertBefore(f, $('toast'));
  f.classList.remove('in-side'); f.classList.add('wrap');
}

/** Run a re-render without losing what is half-typed in the current view's forms. */
function keepTyped(fn) {
  const key = (el) => el.id || ['data-appt', 'data-newtask-title', 'data-newtask-due'].map((a) => el.getAttribute(a) || '').join('|') + '|' + (el.getAttribute('data-id') || el.getAttribute('data-newtask-title') || el.getAttribute('data-newtask-due') || '');
  const sel = '#app input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-f]):not([data-paper]):not([data-med]), #app select[data-appt]';
  const kept = new Map();
  document.querySelectorAll(sel).forEach((el) => kept.set(key(el), el.value));
  // Open sections other than "Details and notes" (which app.detailsOpen restores), keyed by their card and summary text.
  const dkey = (d) => { const c = d.closest('article'); return (c ? c.id : '') + '|' + (d.querySelector('summary') || {}).textContent; };
  const openDetails = [...document.querySelectorAll('#app details[open]:not(.mp-more):not([data-grp])')].map(dkey);
  fn();
  document.querySelectorAll(sel).forEach((el) => { const k = key(el); if (kept.has(k)) el.value = kept.get(k); });
  // Plan's folds (data-grp) are restored by renderToday itself, keyed by stage.
  document.querySelectorAll('#app details:not(.mp-more):not([data-grp])').forEach((d) => { if (openDetails.includes(dkey(d))) d.open = true; });
}

/** Re-render Find without losing what was typed in the "add a program of your own" form. */
function rerenderFind() {
  const keep = ['c-name', 'c-city', 'c-main', 'c-intake'].map((k) => [k, $(k) ? $(k).value : '']);
  const own = document.querySelector('#v-find details.addown');
  const ownOpen = !!(own && own.open);
  renderFind();
  keep.forEach(([k, v]) => { if ($(k)) $(k).value = v; });
  const own2 = document.querySelector('#v-find details.addown');
  if (own2 && (ownOpen || keep.some(([, v]) => v))) own2.open = true;
}

/** Once a state or province is picked, drop the highlight and hint in place (no full re-render). */
function markRegionPick() {
  const r = $('region'); if (!r) return;
  const need = !app.state.profile.region;
  r.closest('label').classList.toggle('needpick', need);
  const hint = $('region-hint');
  if (hint) hint.hidden = !need;
  if (need) r.setAttribute('aria-describedby', 'region-hint'); else r.removeAttribute('aria-describedby');
}

function moreCard() {
  const pr = app.state.profile;
  if (!pr.country) return '';
  let h = '<h2 class="grp">' + esc(t('find.more')) + '</h2><div class="card"><p class="note">' + esc(t('find.locator.' + pr.country)) + '</p>';
  if (pr.country === 'US') h += '<div class="row"><a class="btn ghost" href="https://findtreatment.gov/" target="_blank" rel="noopener noreferrer">FindTreatment.gov</a></div>';
  return h + '</div>';
}

function renderResults() {
  const el = $('results');
  if (!el) return;
  const pr = app.state.profile;
  // AA/NA meetings are not in the dataset: point to the official finders, even before a place is picked.
  const meet = isMeetingQuery(app.q) ? '<div class="card meet-hint"><p>' + esc(t('find.meetings')) + '</p><div class="row">' +
      '<a class="btn ghost" href="https://www.aa.org/find-aa" target="_blank" rel="noopener noreferrer">' + esc(t('find.meetingsAA')) + '</a>' +
      '<a class="btn ghost" href="https://na.org/meetingsearch/" target="_blank" rel="noopener noreferrer">' + esc(t('find.meetingsNA')) + '</a></div></div>' : '';
  if (!pr.country) { el.innerHTML = meet + '<div class="empty">' + esc(t('find.pickCountry')) + '</div>'; return; }
  if (!app.index.bundle) {
    el.innerHTML = meet + '<div class="empty">' + esc(app.dataLoading ? t('app.loading') : t('app.dataError')) +
      (app.dataLoading ? '' : '<div class="row"><button class="btn" data-act="retrydata">' + esc(t('app.retry')) + '</button></div>') + '</div>';
    return;
  }
  // The picked place's programs are fetched when it is picked: say so until they arrive.
  if (pr.region && !regionLoaded(pr.region)) {
    const failed = app.dataFailed.has(pr.region) && !app.dataLoading;
    el.innerHTML = meet + '<div class="empty" role="status">' + esc(failed ? t('app.dataError') : t('app.loading')) +
      (failed ? '<div class="row"><button class="btn" data-act="retrydata">' + esc(t('app.retry')) + '</button></div>' : '') + '</div>';
    return;
  }
  if (!pr.region) {
    el.innerHTML = meet + '<div class="empty">' + esc(t('find.pickRegion.' + pr.country)) +
      '<div class="row"><button class="btn" data-act="pickregion">' + esc(t('find.pickRegionBtn.' + pr.country)) + '</button></div></div>';
    return;
  }
  const services = app.svc && SERVICE_SETS[app.svc];
  let rows = filterPrograms(app.index.bundle.programs, { region: pr.region, need: pr.need, audience: pr.audience, youth: pr.youth, q: app.q, services, pay: pr.payOnly ? pr.pay : '' });
  const count = rows.length;
  // A program an assistant asked to show comes first and says so, even if the filters would hide it.
  const pinned = app.pin && app.index.byId.get(app.pin);
  if (pinned && pinned.region === pr.region) rows = [pinned, ...rows.filter((p) => p !== pinned)];
  let h = '<h2 class="grp" id="results-h" tabindex="-1">' + esc(regionName(pr.region)) + ' <span class="muted small">' + esc(t('find.results', { n: count })) + '</span></h2>';
  h += meet;
  // Opened from a Plan step: say what is narrowed, with a one-tap way back to everything.
  if (services) h += '<div class="filterbar" role="status"><span>' + esc(t('find.svc.' + app.svc)) + '</span><button class="btn ghost small-btn" data-act="svcoff">' + esc(t('find.svcOff')) + '</button></div>';
  if (!rows.length && services) {
    // The step's service filter emptied the list: offer only to drop it, and keep the person's own filters.
    el.innerHTML = h + '<div class="empty">' + esc(t('find.noneSvc', { region: regionName(pr.region) })) + '</div>';
    return;
  }
  if (!rows.length) {
    // Explain why nothing shows. The one-tap fix clears only the kind of help and the search:
    // "who it is for" also picks the crisis lines shown for the person, so it is left to them.
    const any = (youth) => filterPrograms(app.index.bundle.programs, { region: pr.region, need: 'any', audience: 'any', youth, q: '' }).length > 0;
    const inRegion = any(false) || any(true);
    const loose = filterPrograms(app.index.bundle.programs, { region: pr.region, need: 'any', audience: pr.audience, youth: pr.youth, q: '' }).length;
    h += '<div class="empty">';
    if (!inRegion) h += esc(t('find.noneRegion', { region: regionName(pr.region) }));
    else if (loose) h += esc(t('find.noneFiltered', { n: loose, region: regionName(pr.region) })) + '<div class="row"><button class="btn" data-act="clearfilters">' + esc(t('find.clearFilters', { n: loose })) + '</button></div>';
    else h += esc(t(pr.audience === 'any' && !pr.youth ? 'find.noneYouthOnly' : 'find.noneAudience', { region: regionName(pr.region) }));
    el.innerHTML = h + '</div>';
    return;
  }
  h += '<div class="list">';
  rows.slice(0, app.limit).forEach((p) => {
    const on = !!app.state.myPrograms[p.id];
    h += '<article class="card"><div class="head"><div><h3>' + esc(p.name) + '</h3><div class="meta">' + esc(p.locality) + (p.orgName ? ' · ' + esc(p.orgName) : '') + '</div></div>' + (on ? statusPill(p.id) : '') + '</div>';
    h += careTags(p);
    if (p === pinned) h += '<span class="flag pinned">' + esc(t('find.pinned')) + '</span> ';
    if (p.flag) h += '<span class="flag">' + esc(pick(p.flag)) + '</span>';
    if (p.note) h += '<p class="note">' + esc(pick(p.note)) + '</p>';
    h += contactsHtml(p.contacts, { pid: p.id });
    const site = safeUrl(p.website);
    h += '<div class="row">' + (on ? '<a class="btn ghost" href="#mylist">' + esc(t('find.onList')) + '</a>' : '<button class="btn" data-act="add" data-id="' + esc(p.id) + '">' + esc(t('find.add')) + '</button>') +
      (site ? '<a class="btn ghost" href="' + esc(site) + '" target="_blank" rel="noopener noreferrer">' + esc(t('find.website')) + '</a>' : '') + '</div>';
    h += verifyLine(p.verification);
    h += '</article>';
  });
  h += '</div>';
  if (rows.length > app.limit) {
    h += '<div class="row"><button class="btn ghost" data-act="more">' + esc(t('find.showMore', { shown: app.limit, total: rows.length })) + '</button></div>';
  }
  el.innerHTML = h;
}

/* ---------- My list ---------- */
function renderMine() {
  let ids = Object.keys(app.state.myPrograms);
  let h = '<p class="lead">' + esc(t('mine.lead')) + '</p>';
  const filter = app.mineFilter;
  if (filter && ids.length) {
    ids = ids.filter((id) => app.state.myPrograms[id].status === filter);
    h += '<div class="filterbar" role="status"><span>' + esc(t('mine.filtered', { status: t('status.' + filter), n: ids.length })) + '</span>' +
      '<button class="btn ghost small-btn" data-act="minefilteroff">' + esc(t('mine.showAll')) + '</button></div>';
  }
  if (!Object.keys(app.state.myPrograms).length) { $('v-mylist').innerHTML = h + '<div class="empty">' + esc(t('mine.empty')) + ' <a href="#find">' + esc(t('nav.find')) + '</a></div>'; return; }
  const day = today();
  const nextDue = (id) => { const ds = app.state.tasks.filter((tk) => tk.myProgramId === id && !tk.done && !(tk.kind === 'appt' && tk.due < day)).map((tk) => tk.due).sort(); return ds[0] || '9999'; };
  ids.sort((a, b) => (nextDue(a) < nextDue(b) ? -1 : nextDue(a) > nextDue(b) ? 1 : 0));
  h += '<div class="list">';
  ids.forEach((id) => {
    const mp = app.state.myPrograms[id];
    const p = program(id);
    const e = (s) => esc(s || '');
    // Summary first: name, status, phones, appointments, the next step and "I called".
    // Everything else is under "Details and notes", open for one program at a time.
    h += '<article class="card" id="mp-' + esc(cssId(id)) + '"><div class="head"><div><h3>' + esc(p ? p.name : t('mine.savedProgram')) + '</h3><div class="meta">' + esc(p && p.locality || '') +
      (p && p.region ? ' · ' + esc(regionName(p.region)) : '') + '</div></div>' + statusPill(id) + '</div>';
    if (p && p.status && p.status !== 'active') h += '<span class="flag">' + esc(t('find.closed')) + '</span>';
    if (p && p.address) h += '<div class="meta addr">' + esc(programAddress(id)) + '</div>' + addressFlagHtml(id);
    // An unconfirmed address can be confirmed right here, without opening Details.
    if (addressNeedsConfirm(id)) h += '<ul class="checks"><li><label><input type="checkbox" data-ck="address" data-id="' + esc(id) + '"><span>' + esc(t('ask.address')) + '</span></label></li></ul>';
    if (p) h += contactsHtml(p.contacts, { compact: true, pid: id });
    // After "I didn't go": a kind word and an easy way to set a new time
    const resched = app.reschedule && app.reschedule.id === id ? app.reschedule : null;
    if (resched) {
      const ph = firstPhone(p);
      h += '<div class="card appt-card just" id="resched-' + esc(cssId(id)) + '" tabindex="-1"><p class="saved-note"><b>' + esc(t('appt.missedOk')) + '</b> ' + esc(t('appt.missedHelp')) + '</p>' +
        '<div class="row">' + (ph ? '<a class="btn" href="tel:' + esc(telHref(ph.value)) + '" data-pid="' + esc(id) + '">' + esc(t('contact.call')) + ' ' + esc(phoneDisplay(ph.value)) + '</a>' : '') +
        '<button class="btn ghost" data-act="reschednot" data-id="' + esc(id) + '">' + esc(t('appt.notNow')) + '</button></div></div>';
    }
    // Appointments, shown first because they are fixed times the person must not miss
    const appts = appointmentsFor(app.state, id);
    if (appts.length) {
      h += '<h3 class="grp">' + esc(t('appt.section')) + '</h3><div class="list">';
      appts.forEach((tk) => {
        const just = app.justSavedAppt === tk.id;
        h += '<div class="card appt-card' + (just ? ' just' : '') + '" id="appt-' + esc(tk.id) + '"' + (just ? ' tabindex="-1"' : '') + '>' +
          (just ? '<p class="saved-note"><b>' + esc(t('appt.savedTitle')) + '</b> ' + esc(t(tk.due === day ? 'appt.savedWhereToday' : 'appt.savedWhere')) + '</p>' : '') +
          '<b>' + esc(t('appt.kind.' + (tk.apptKind || 'other'))) + '</b><div class="meta">' + apptDateLabel(tk.due, day) + (tk.time ? ' · ' + esc(timeLabel(tk.time)) : '') + '</div>' +
          (tk.place ? '<div class="meta">' + esc(tk.place) + '</div>' + (tk.place === programAddress(id) ? addressFlagHtml(id, true) : '') : '') + (tk.note ? '<p class="note">' + esc(tk.note) + '</p>' : '') +
          (tk.apptKind === 'intake' ? papersLine() : '') +
          '<div class="row">' + (tk.due <= day ? '<button class="btn" data-act="taskdone" data-id="' + esc(tk.id) + '">' + esc(t('appt.went')) + '</button>' : '') +
          (tk.due >= day ? '<button class="btn' + (just ? '' : ' ghost') + '" data-act="calpick" data-id="' + esc(tk.id) + '" aria-expanded="false">' + esc(t('today.calendar')) + '</button>' : '') +
          (just ? '<a class="btn ghost" href="#today">' + esc(t('appt.seeToday')) + '</a>' : '') +
          (tk.due <= day ? '<button class="btn ghost" data-act="apptmissed" data-id="' + esc(tk.id) + '">' + esc(t('appt.didntGo')) + '</button>' : '') +
          (tk.due >= day ? '<button class="linkbtn" data-act="taskdel" data-id="' + esc(tk.id) + '">' + esc(t('common.delete')) + '</button>' : '') + '</div></div>';
      });
      h += '</div>';
    }
    // The next step for this program, with its due date
    const tasks = app.state.tasks.filter((tk) => tk.myProgramId === id && !tk.done && tk.kind !== 'appt').sort((a, b) => (a.due < b.due ? -1 : 1));
    if (tasks.length) {
      const tk = tasks[0];
      h += '<div class="mp-next"><div><b>' + esc(t('mine.nextStep')) + '</b> ' + esc(taskTitle(tk)) + '</div><div class="meta">' + dueLabel(tk.due, day) + '</div></div>';
    }
    // Call logging
    h += '<div class="row"><button class="btn" data-act="logcall" data-id="' + esc(id) + '" aria-expanded="' + (app.outcomeOpen === id) + '">' + esc(t('mine.logCall')) + '</button></div>';
    if (app.outcomeOpen === id) {
      h += '<fieldset class="card"><legend>' + esc(t('mine.whatHappened')) + '</legend><div class="outcomes">' +
        Object.keys(OUTCOMES).map((o) => '<button class="btn ghost" data-act="outcome" data-o="' + o + '" data-id="' + esc(id) + '">' + esc(t('outcome.' + o)) + '</button>').join('') + '</div></fieldset>';
    }
    if (app.proposal && app.proposal.id === id) {
      h += '<div class="card" id="prop-' + esc(cssId(id)) + '"><label class="f" for="pf-date">' + esc(t('mine.followUp')) + '<input type="date" id="pf-date" value="' + esc(app.proposal.due) + '" min="' + day + '"></label>' +
        (app.proposal.repeat ? '<p class="hint">' + esc(t('mine.repeatWeekly', { n: app.proposal.repeat.everyDays })) + '</p>' : '') +
        '<div class="row"><button class="btn" data-act="propok">' + esc(t('mine.followUpAdd')) + '</button><button class="btn ghost" data-act="propskip">' + esc(t('mine.followUpSkip')) + '</button></div></div>';
    }
    // Appointment form: in the summary, because booking intake is the step that matters most
    h += '<details' + (resched || (mp.status === 'intake' && !appts.some((tk) => tk.due >= day)) ? ' open' : '') + '><summary>' + esc(t(resched ? 'appt.newTime' : 'appt.add')) + '</summary><div class="two">' +
      '<label class="f">' + esc(t('appt.kind')) + '<select data-appt="kind" data-id="' + esc(id) + '">' +
      ['intake', 'assessment', 'other'].map((k) => '<option value="' + k + '"' + (resched && resched.kind === k ? ' selected' : '') + '>' + esc(t('appt.kind.' + k)) + '</option>').join('') + '</select></label>' +
      '<label class="f">' + esc(t('appt.date')) + '<input type="date" data-appt="date" data-id="' + esc(id) + '" min="' + day + '"></label>' +
      '<label class="f">' + esc(t('appt.time')) + '<input type="time" data-appt="time" data-id="' + esc(id) + '"></label>' +
      '<label class="f">' + esc(t('appt.place')) + '<input type="text" data-appt="place" data-id="' + esc(id) + '" value="' + esc(programAddress(id)) + '" autocomplete="off"></label></div>' +
      '<label class="f">' + esc(t('appt.note')) + '<input type="text" data-appt="note" data-id="' + esc(id) + '" autocomplete="off" placeholder="' + esc(t('appt.notePh')) + '"></label>' +
      '<div class="row"><button class="btn" data-act="addappt" data-id="' + esc(id) + '">' + esc(t('appt.save')) + '</button><span class="due" data-appt-msg="' + esc(id) + '" role="status"></span></div></details>';
    // Details and notes
    const done = ASK.filter((a) => mp.questions && mp.questions[a]).length;
    const moreOpen = app.detailsOpen === id;
    h += '<details class="mp-more" data-mp="' + esc(id) + '"' + (moreOpen ? ' open' : '') + '><summary>' + esc(t('mine.details')) +
      ' <span class="muted">' + esc(t('mine.answered', { n: done, total: ASK.length })) + '</span></summary>';
    // Next steps
    h += '<h3 class="grp">' + esc(t('mine.tasks')) + '</h3>';
    if (tasks.length) {
      h += '<ul class="tasks">' + tasks.map((tk) => '<li><div>' + esc(taskTitle(tk)) + '<div class="meta">' + dueLabel(tk.due, day) + '</div></div><div class="row">' +
        '<button class="btn ghost" data-act="taskdone" data-id="' + esc(tk.id) + '">' + esc(t('today.done')) + '</button>' +
        '<button class="btn ghost" data-act="calpick" data-id="' + esc(tk.id) + '" aria-expanded="false">' + esc(t('mine.calendarShort')) + '</button>' +
        '<button class="linkbtn" data-act="taskdel" data-id="' + esc(tk.id) + '">' + esc(t('common.delete')) + '</button></div></li>').join('') + '</ul>';
    } else h += '<p class="note muted">' + esc(t('mine.noTasks')) + '</p>';
    h += '<details><summary>' + esc(t('mine.addTask')) + '</summary><div class="two"><label class="f">' + esc(t('mine.taskTitle')) + '<input type="text" data-newtask-title="' + esc(id) + '" autocomplete="off"></label>' +
      '<label class="f">' + esc(t('mine.taskDue')) + '<input type="date" data-newtask-due="' + esc(id) + '" value="' + addDays(day, 1) + '"></label></div>' +
      '<div class="row"><button class="btn ghost" data-act="addtask" data-id="' + esc(id) + '">' + esc(t('mine.addTask')) + '</button></div></details>';
    // Questions
    // An unconfirmed address puts its question first (a stable order, ticked or not).
    // Once the person has said how they will pay, the coverage question comes next, in those words.
    const pay = app.state.profile.pay && app.state.profile.pay !== 'unsure' ? app.state.profile.pay : '';
    let asks = ASK.filter((a) => a !== 'address' && !(pay && a === 'cover'));
    if (pay) asks = ['cover'].concat(asks);
    if (addressUnconfirmed(id)) asks = ['address'].concat(asks);
    h += '<h3 class="grp">' + esc(t('mine.questions')) + '</h3><ul class="checks">' +
      asks.map((a) => '<li><label><input type="checkbox" data-ck="' + a + '" data-id="' + esc(id) + '"' + (mp.questions && mp.questions[a] ? ' checked' : '') + '><span>' + esc(t(a === 'cover' && pay ? 'ask.cover.' + pay : 'ask.' + a)) + '</span></label></li>').join('') + '</ul>';
    // Fields
    h += '<div class="two">';
    h += '<label class="f">' + esc(t('mine.changeStatus')) + '<select data-f="status" data-id="' + esc(id) + '">' +
      STATUSES.map((s) => '<option value="' + s[0] + '"' + (s[0] === (mp.status || 'new') ? ' selected' : '') + '>' + esc(t('status.' + s[0])) + '</option>').join('') + '</select></label>';
    h += '<label class="f">' + esc(t('mine.contact')) + '<input type="text" data-f="contact" data-id="' + esc(id) + '" value="' + e(mp.contact) + '" autocomplete="off"></label>';
    h += '<label class="f">' + esc(t('mine.wait')) + '<input type="text" data-f="quotedWait" data-id="' + esc(id) + '" value="' + e(mp.quotedWait) + '" autocomplete="off"></label>';
    h += '<label class="f">' + esc(t('mine.checkin')) + '<input type="text" data-f="checkInRule" data-id="' + esc(id) + '" value="' + e(mp.checkInRule) + '" placeholder="' + esc(t('mine.checkinPh')) + '" autocomplete="off"></label>';
    h += '</div>';
    h += '<label class="f">' + esc(t('mine.notes')) + '<textarea data-f="notes" data-id="' + esc(id) + '">' + e(mp.notes) + '</textarea></label>';
    // Calls
    const calls = app.state.calls.filter((c) => c.myProgramId === id).sort((a, b) => (a.at < b.at ? 1 : -1));
    h += '<h3 class="grp">' + esc(t('mine.calls')) + ' <span class="muted">(' + calls.length + ')</span></h3>' +
      (calls.length ? '<ul class="tasks">' + calls.map((c) => '<li><span>' + esc(niceDate(c.at, getLang())) + '</span><span>' + esc(c.outcome ? t('outcome.' + c.outcome) : '') + '</span></li>').join('') + '</ul>' : '<p class="note muted">' + esc(t('mine.noCalls')) + '</p>');
    h += '<div class="row"><button class="btn danger" data-act="remove" data-id="' + esc(id) + '">' + esc(t('mine.remove')) + '</button></div></details></article>';
  });
  $('v-mylist').innerHTML = h + '</div>';
  app.justSavedAppt = null; // the confirmation shows once, right after saving
}
function cssId(id) { return id.replace(/[^a-zA-Z0-9_-]/g, '_'); }

/* ---------- Steps ---------- */

function papersHtml() {
  const ps = app.state.papers || [];
  let h = '<div class="card" id="papers" tabindex="-1"><h3>' + esc(t('paper.title')) + '</h3><p class="note muted">' + esc(t('paper.lead')) + '</p><ul class="checks papers">';
  ps.forEach((p) => {
    const label = p.label || t('paper.' + p.id);
    h += '<li><span>' + esc(label) + '</span><select data-paper="have" data-id="' + esc(p.id) + '" aria-label="' + esc(label) + '">' +
      ['no', 'requested', 'yes'].map((v) => '<option value="' + v + '"' + (p.have === v ? ' selected' : '') + '>' + esc(t('paper.have.' + v)) + '</option>').join('') + '</select>' +
      '<input type="text" data-paper="where" data-id="' + esc(p.id) + '" value="' + esc(p.where || '') + '" placeholder="' + esc(t('paper.wherePh')) + '" aria-label="' + esc(t('paper.where')) + ': ' + esc(label) + '" autocomplete="off"></li>';
  });
  h += '</ul><div class="two"><label class="f">' + esc(t('paper.addLabel')) + '<input type="text" id="paper-new" autocomplete="off"></label></div>' +
    '<div class="row"><button class="btn ghost" data-act="addpaper">' + esc(t('paper.add')) + '</button></div></div>';
  return h;
}

/* ---------- Crisis ---------- */
function lineHtml(l) {
  const desc = pick(l.description);
  let hours = l.is24x7 ? t('crisis.allDay') : pick(l.hours);
  if (hours && desc && desc.includes(hours)) hours = '';
  // One block per line, so its buttons sit with its name (the divider comes after the buttons).
  return '<div class="line"><div class="tel"><div><b>' + esc(pick(l.name)) + '</b>' + (desc ? '<div class="meta">' + esc(desc) + '</div>' : '') +
    (hours ? '<div class="meta">' + esc(hours) + '</div>' : '') + langsHtml(l) + '</div></div>' + contactsHtml(l.contacts) + '</div>';
}
/** Languages a line answers in, when it is more than English alone, and whether it has interpreters. */
function langsHtml(l) {
  const parts = [];
  // Languages only some staff speak, or only on request, are listed apart so nobody counts on them.
  const base = (c) => String(c).toLowerCase().split('-')[0];
  const someBase = (l.languagesSometimes || []).map(base);
  const some = (l.languages || []).filter((c) => someBase.includes(base(c)));
  const always = (l.languages || []).filter((c) => !someBase.includes(base(c)));
  if (always.length && showLanguages(l.languages)) parts.push(t('crisis.languages', { list: langList(always, getLang()) }));
  if (some.length) parts.push(t('crisis.languagesSometimes', { list: langList(some, getLang()) }));
  if (l.interpretation) parts.push(t('crisis.interpreters'));
  return parts.map((x) => '<div class="meta">' + esc(x) + '</div>').join('');
}
function renderCrisis() {
  const pr = app.state.profile;
  let h = '<h2 class="viewtitle">' + esc(t('app.crisisButton')) + '</h2><p class="lead">' + esc(t('crisis.lead')) + '</p>';
  // The two numbers that work everywhere in the US and Canada, as big buttons first.
  // Each with a short line on when to use it (wording from SAMHSA's 988 FAQ and 988.ca).
  const quick = (cls, href, label, hint) => '<div class="cq"><a class="btn big' + cls + '" href="' + href + '" aria-describedby="' + hint + '">' + esc(t(label)) + '</a><p class="cq-hint" id="' + hint + '">' + esc(t('crisis.' + hint.replace('h-', 'hint'))) + '</p></div>';
  h += '<div class="crisis-quick">' + quick(' solid-danger', 'tel:911', 'crisis.call911', 'h-911') +
    quick('', 'tel:988', 'crisis.call988', 'h-Call988') + quick(' ghost', 'sms:988', 'crisis.text988', 'h-Text988') + '</div>';
  const lines = app.index.bundle ? app.index.bundle.crisisLines : FALLBACK_LINES;
  const g = groupCrisisLines(lines, pr.region, pr.audience, pr.youth);
  const block = (title, arr) => (arr.length ? '<h2 class="grp">' + esc(title) + '</h2><div class="card">' + arr.map(lineHtml).join('') + '</div>' : '');
  // Local lines first: they are the ones a person can't look up as easily.
  if (pr.region) h += block(t('crisis.local') + ': ' + regionName(pr.region), g.local);
  h += block(t('crisis.forYou'), g.forYou);
  h += block(t('crisis.national'), g.national);
  if (pr.region) {
    const r = app.index.regions.get(pr.region);
    const u = r && safeUrl(r.directoryUrl);
    if (u) h += '<div class="card"><a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(t('crisis.directory')) + '</a></div>';
  } else h += '<p class="note muted">' + esc(t('crisis.pickRegion')) + ' <a href="#find">' + esc(t('nav.find')) + '</a></p>';
  $('v-crisis').innerHTML = h;
}

/* ---------- Settings ---------- */
function renderSettings() {
  const pr = app.state.profile;
  let h = '<h2 class="viewtitle">' + esc(t('nav.settings')) + '</h2><p class="lead">' + esc(t('set.lead')) + ' <a href="#privacy">' + esc(t('set.privacyLink')) + '</a></p>';
  h += exitCard();
  h += '<div class="card"><ul class="checks"><li><label><input type="checkbox" id="discreet"' + (pr.discreet ? ' checked' : '') + '><span>' + esc(t('set.discreet')) + '</span></label></li></ul><p class="hint">' + esc(t('set.discreetHint')) + '</p></div>';
  let proto = null;
  try { proto = localStorage.getItem(PROTO_KEY); } catch { /* ignore */ }
  if (proto) h += '<div class="card"><p class="note">' + esc(t('set.protoFound')) + '</p><div class="row"><button class="btn" data-act="protoimport">' + esc(t('set.protoImport')) + '</button></div></div>';
  h += '<div class="card"><h3>' + esc(t('set.backupTitle')) + '</h3><p class="note">' + esc(t('set.backupLead')) + '</p><div class="row">' +
    '<button class="btn" data-act="backup">' + esc(t('set.backupSave')) + '</button>' +
    '<label class="btn ghost" for="restore">' + esc(t('set.backupLoad')) + '</label><input type="file" id="restore" accept="application/json,.json,.txt" hidden></div>' +
    '<p class="note muted" id="bk-msg" role="status"></p><p class="note muted small">' + esc(t('set.sharedDevice')) + '</p></div>';
  h += '<div class="card"><h3>' + esc(t('set.eraseTitle')) + '</h3><p class="note">' + esc(t('set.eraseLead')) + '</p><div class="row"><button class="btn danger" data-act="wipe" id="wipe">' + esc(t('set.erase')) + '</button></div></div>';
  $('v-settings').innerHTML = h;
}

/* ---------- About ---------- */
// What the app is, the same disclaimer as the page footer, and where to report a problem.
// The report form (when REPORT.enabled) sends only what the person types, the kind, the app version
// and the language to this site's /api/report. Nothing else leaves the device; links leave only when tapped.
function renderAbout() {
  let h = '<h2 class="viewtitle">' + esc(t('about.title')) + '</h2>';
  h += '<div class="card about"><img src="./logo.webp" alt="" width="88" height="88"><div><h3>' + esc(t('app.title')) + '</h3><p class="note">' + esc(t('app.tagline')) + '</p></div></div>';
  h += '<div class="card">' + ['footer.organizer', 'footer.confirm', 'footer.translation'].map((k) => t(k)).filter(Boolean).map((x) => '<p class="note">' + esc(x) + '</p>').join('') + '</div>';
  const gh = '<a class="btn' + (REPORT.enabled ? ' ghost' : '') + '" href="' + REPO_URL + '/issues/new" target="_blank" rel="noopener noreferrer">' + esc(t(REPORT.enabled ? 'about.github' : 'about.report')) + '</a>';
  if (REPORT.enabled) {
    const r = app.report;
    const radio = (k) => '<label><input type="radio" name="rp-kind" value="' + k + '"' + (r.kind === k ? ' checked' : '') + (r.sending ? ' disabled' : '') + '> ' + esc(t('about.kind.' + k)) + '</label>';
    h += '<div class="card report" id="report"><h3>' + esc(t('about.formTitle')) + '</h3>' +
      '<p class="note"><b>' + esc(t('about.notCrisis')) + '</b></p>' +
      '<fieldset class="choices" id="rp-kindset" aria-describedby="rp-msg"' + (r.err === 'kind' ? ' aria-invalid="true"' : '') + '><legend>' + esc(t('about.kind')) + '</legend>' + radio('problem') + radio('suggestion') + '</fieldset>' +
      '<label class="rp-l" for="rp-text">' + esc(t('about.text')) + '</label><p class="hint" id="rp-hint">' + esc(t('about.textHint')) + '</p>' +
      '<textarea id="rp-text" rows="5" maxlength="' + MAX_TEXT + '" aria-describedby="rp-hint rp-what rp-msg"' + (r.sending ? ' readonly' : '') + (['short', 'long', 'links'].includes(r.err) ? ' aria-invalid="true"' : '') + '>' + esc(r.text) + '</textarea>' +
      // Honeypot for form-filling bots: hidden from people and screen readers, skipped by Tab.
      '<div class="hp" aria-hidden="true"><label for="rp-hp">' + esc(t('about.honeypot')) + '</label><input type="text" id="rp-hp" tabindex="-1" autocomplete="off" data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other"></div>' +
      '<div id="rp-what"><p class="note small">' + esc(t('about.sendWhat')) + '</p>' + '<p class="note small"><b>' + esc(t(REPORT.public ? 'about.sendPublic' : 'about.sendPrivate')) + '</b></p>' +
      '<p class="note small muted">' + esc(t('about.noReply')) + '</p></div>' +
      '<div class="row"><button class="btn" data-act="reportsend" aria-disabled="' + r.sending + '">' + esc(t(r.sending ? 'about.sending' : 'about.send')) + '</button></div>' +
      '<p class="note" id="rp-msg" role="status" aria-live="polite">' + reportMsg() + '</p></div>';
    h += '<div class="card"><div class="row first">' + gh + '</div><p class="hint">' + esc(t('about.githubNote')) + '</p>';
  } else {
    h += '<div class="card"><div class="row first">' + gh + '</div><p class="hint">' + esc(t('about.reportNote')) + '</p>';
  }
  h += '<div class="row"><a class="btn ghost" href="' + REPO_URL + '" target="_blank" rel="noopener noreferrer">' + esc(t('about.repo')) + '</a></div></div>';
  $('v-about').innerHTML = h;
}

function emptyReport() { return { kind: '', text: '', err: '', detail: '', done: false, url: '', sending: false }; }

function reportMsg() {
  const r = app.report;
  if (r.sending) return esc(t('about.sending'));
  if (r.done) return esc(t('about.sent')) + (r.url ? ' <a href="' + esc(r.url) + '" target="_blank" rel="noopener noreferrer">' + esc(t('about.sentLink')) + '</a>' : '');
  return r.err ? esc(t('about.err.' + r.err)) + (r.detail ? ' <span class="muted small">(' + esc(r.detail) + ')</span>' : '') : '';
}

// Keeps what the person typed in memory only (never saved), so a re-render or a failed send doesn't lose it.
// Any edit clears the last result, so an old "sent" or error never stands beside a new report.
function readReportForm() {
  const r = app.report, ta = $('rp-text'), k = document.querySelector('input[name="rp-kind"]:checked');
  const text = ta ? ta.value : r.text, kind = k ? k.value : r.kind;
  if (text !== r.text || kind !== r.kind) { r.done = false; r.url = ''; r.err = ''; r.detail = ''; }
  r.text = text; r.kind = kind;
  if (!r.sending) showReportState();
}

// Updates the form in place (no re-render), so focus stays put and the status line is the same live region throughout.
function showReportState() {
  const r = app.report, m = $('rp-msg'), btn = document.querySelector('[data-act="reportsend"]'), ta = $('rp-text'), set = $('rp-kindset');
  if (!m) return;
  const html = reportMsg();
  if (m.innerHTML !== html) m.innerHTML = html;
  if (btn) { btn.setAttribute('aria-disabled', String(r.sending)); btn.textContent = t(r.sending ? 'about.sending' : 'about.send'); }
  const invalid = (el, on) => { if (on) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid'); };
  if (ta) { ta.readOnly = r.sending; invalid(ta, ['short', 'long', 'links'].includes(r.err)); }
  if (set) invalid(set, r.err === 'kind');
  document.querySelectorAll('input[name="rp-kind"]').forEach((x) => { x.disabled = r.sending; });
}

async function submitReport() {
  const r = app.report;
  if (r.sending) return;
  readReportForm();
  const web = $('rp-hp');
  const err = reportProblem(r);
  r.done = false; r.url = ''; r.detail = '';
  if (err) {
    r.err = err; showReportState();
    const f = err === 'kind' ? document.querySelector('input[name="rp-kind"]') : $('rp-text');
    if (f) f.focus();
    return;
  }
  r.err = ''; r.sending = true; showReportState();
  const res = await sendReport(reportPayload({ kind: r.kind, text: r.text, lang: getLang(), website: web ? web.value : '' }));
  r.sending = false;
  if (r !== app.report) return; // erased while sending: the form on screen is a new one
  if (res.ok) {
    r.done = true; r.url = res.url || ''; r.text = ''; r.kind = '';
    const ta = $('rp-text'); if (ta) ta.value = '';
    document.querySelectorAll('input[name="rp-kind"]').forEach((x) => { x.checked = false; });
  } else { r.err = res.code; r.detail = res.detail || ''; }
  showReportState();
  if (!res.ok && app.view === 'about') { const ta = $('rp-text'); if (ta && ['short', 'long', 'links'].includes(res.code)) ta.focus(); }
}

/* ---------- Privacy ---------- */
// Its own page, reached from the padlock link at the top. Settings keeps only the choices.
function renderPrivacy() {
  const site = exitHost(exitUrlFor(app.state.profile, location.origin));
  let h = '<h2 class="viewtitle">' + esc(t('set.privacyTitle')) + '</h2><p class="lead">' + esc(t(!REPORT.enabled ? 'app.privacy' : REPORT.public ? 'app.privacyWithReportPublic' : 'app.privacyWithReport')) + '</p>';
  h += '<div class="card"><ul class="privlist">' +
    ['set.privLocal', 'set.privCopies', 'set.privLeave', 'set.privClear'].concat(REPORT.enabled ? ['set.privHostWithReport', REPORT.public ? 'set.privReportPublic' : 'set.privReport'] : ['set.privHost']).map((k) => '<li>' + esc(t(k)) + '</li>').join('') + '</ul>' +
    '<p class="note muted small">' + esc(t('today.reminderNote')) + '</p></div>';
  h += '<div class="card"><h3>' + esc(t('priv.leaveTitle')) + '</h3><ul class="privlist">' +
    '<li>' + esc(t('priv.leaveIcon', { site })) + '</li>' +
    '<li>' + esc(t('priv.leaveSwipe')) + (app.state.profile.swipeExit ? '' : ' <b>' + esc(t('priv.swipeOff')) + '</b>') + '</li>' +
    '<li>' + esc(t('priv.leaveEsc')) + '</li>' +
    '<li>' + esc(t('set.exitWhat')) + '</li></ul>' +
    '<div class="row"><a class="btn ghost" href="#settings">' + esc(t('priv.toSettings')) + '</a></div></div>';
  $('v-privacy').innerHTML = h;
}

function exitHost(url) { try { const u = new URL(url); return u.host + (u.pathname === '/' ? '' : u.pathname) + u.search; } catch { return url; } }
function exitCard() {
  const pr = app.state.profile;
  const cur = exitUrlFor(pr, location.origin);
  const custom = cur !== DEFAULT_EXIT_URL;
  const busy = !!app.exitChecking;
  return '<div class="card"><h3>' + esc(t('set.exitTitle')) + '</h3>' +
    '<p class="note">' + esc(t('set.exitNow', { site: exitHost(cur) })) + (cur.startsWith('http:') ? ' ' + esc(t('set.exitHttpNote')) : '') + '</p>' +
    '<p class="note">' + esc(t('set.exitWhat')) + '</p>' +
    '<label class="f">' + esc(t('set.exitLabel')) + '<input type="text" id="exit-url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off" placeholder="' + esc(exitHost(DEFAULT_EXIT_URL)) + '" value="' + esc(custom ? (cur.startsWith('http:') ? cur : exitHost(cur)) : '') + '"' + (busy ? ' readonly' : '') + '></label>' +
    '<div class="row"><button class="btn" data-act="exitsave" id="exit-save"' + (busy ? ' disabled' : '') + '>' + esc(t('set.exitSave')) + '</button>' +
    (custom ? '<button class="btn ghost" data-act="exitdefault">' + esc(t('set.exitDefault', { site: exitHost(DEFAULT_EXIT_URL) })) + '</button>' : '') + '</div>' +
    '<p class="note muted" id="exit-msg" role="status" aria-live="polite">' + (busy ? esc(t('set.exitChecking')) : '') + '</p>' +
    '<p class="hint">' + esc(t('set.exitCheckNote')) + '</p>' +
    '<ul class="checks"><li><label><input type="checkbox" id="swipeexit"' + (pr.swipeExit ? ' checked' : '') + '><span>' + esc(t('set.swipe')) + '</span></label></li></ul><p class="hint">' + esc(t('set.swipeHint')) + '</p></div>';
}
async function saveExitSite() {
  const inp = $('exit-url'), btn = $('exit-save'), msg = $('exit-msg');
  if (!inp || !btn || btn.disabled) return;
  const raw = inp.value.trim();
  if (!raw) { cancelExitCheck(); app.state.profile.exitUrl = ''; save(false); renderSettings(); setExitMsg(t('set.exitReset')); return; }
  const seq = ++app.exitSeq;
  app.exitChecking = true; btn.disabled = true; inp.readOnly = true; if (msg) msg.textContent = t('set.exitChecking');
  const r = await resolveExitUrl(raw, (u) => probeViaWorker(u), location.origin);
  // A reset, erase or restore while checking wins: drop this result.
  if (seq !== app.exitSeq) return;
  app.exitChecking = false;
  if (!r) { const b2 = $('exit-save'); if (b2) b2.disabled = false; if ($('exit-url')) $('exit-url').readOnly = false; setExitMsg(t('set.exitBad')); const i2 = $('exit-url'); if (i2) i2.focus(); return; }
  app.state.profile.exitUrl = r.url; save(false);
  renderSettings();
  const text = t(r.result === 'https' ? 'set.exitOkHttps' : r.result === 'http' ? 'set.exitOkHttp' : r.result === 'unreachable' ? 'set.exitUnreachable' : 'set.exitUnchecked', { site: exitHost(r.url) });
  // Left Settings while it checked: still say how it went (a typo warning matters).
  if (app.view === 'settings') setExitMsg(text); else toast(text);
}
/** Any other change to the site (reset, erase, restore) cancels a check still running. */
function cancelExitCheck() { app.exitSeq++; app.exitChecking = false; }
function setExitMsg(text) { const m = $('exit-msg'); if (m) m.textContent = text; }

/* ---------- routing and i18n ---------- */
function applyStatic() {
  document.documentElement.lang = getLang();
  document.title = t('app.title');
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.getAttribute('data-i18n')); });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { const l = t(el.getAttribute('data-i18n-aria')); el.setAttribute('aria-label', l); });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.getAttribute('data-i18n-title')); });
  $('lang').innerHTML = LANGS.map((l) => '<option value="' + l.code + '"' + (l.code === getLang() ? ' selected' : '') + ' lang="' + l.code + '">' + esc(l.label) + '</option>').join('');
  renderDataWarn();
}

function render() {
  renderedDay = today();
  // Ride and refill reminders follow their intake (moved, missed or deleted).
  if (syncIntakeReminders(app.state, renderedDay)) saveInBackground();
  const v = app.view;
  document.body.dataset.view = v;
  VIEWS.forEach((x) => { $('v-' + x).hidden = x !== v; });
  document.querySelectorAll('nav a, #settingsbtn, #aboutbtn, #privline').forEach((a) => { if (a.getAttribute('data-v') === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  ({ today: renderToday, find: rerenderFind, mylist: renderMine, crisis: renderCrisis, settings: renderSettings, privacy: renderPrivacy, about: renderAbout })[v]();
  placeFooter();
  renderSum();
  renderCallAsk();
  // The section bar scrolls sideways on phones: keep the current section in view.
  // Only the bar scrolls (sideways); the page itself never moves.
  const bar = $('nav'), cur = bar && bar.querySelector('a[aria-current="page"]');
  if (bar && !cur) bar.scrollLeft = 0; // Settings, Privacy and About are not section tabs
  if (cur) {
    const pad = 16, left = cur.offsetLeft - bar.offsetLeft, right = left + cur.offsetWidth;
    // The Crisis tab stays pinned at the left edge while the bar scrolls: keep the current tab clear of it.
    const pin = $('crisisbtn'), lpad = pad + (pin && pin !== cur && left > pin.offsetLeft - bar.offsetLeft ? pin.offsetWidth + 6 : 0);
    if (left - lpad < bar.scrollLeft) bar.scrollLeft = Math.max(0, left - lpad);
    else if (right + pad > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right + pad - bar.clientWidth;
  }
}

function route() {
  app.reschedule = null; // the reschedule note is for right after "I couldn't make it"
  const h = location.hash.replace('#', '');
  app.view = VIEWS.includes(h) ? h : ALIASES[h] || 'today';
  render();
}

/** After moving to a screen: start at its top, or at the steps for an old "#steps" link. */
function landOn(h) {
  const target = h === 'steps' ? $('plan-steps') : h === 'papers' ? $('papers') : null;
  if (target) {
    const fold = target.closest('details'); if (fold) fold.open = true; // the paperwork can sit in a folded stage
    target.scrollIntoView({ block: 'start' }); target.focus({ preventScroll: true }); return;
  }
  window.scrollTo(0, 0);
  const m = $('app'); if (m) m.focus({ preventScroll: true });
}

/* ---------- actions ---------- */
function calEvent(tk) {
  const pr = app.state.profile;
  let title;
  if (pr.discreet) {
    const name = tk.myProgramId ? programName(tk.myProgramId) : '';
    const initial = name ? name.trim()[0].toUpperCase() + '.' : '';
    title = (tk.kind === 'other' ? t('ics.reminder') : t('ics.discreet')) + (initial ? ': ' + initial : '');
    if (tk.kind === 'appt') title = t('ics.appt') + title.slice(title.indexOf(':') > -1 ? title.indexOf(':') : title.length);
    return { uid: tk.id, date: tk.due, time: tk.time || '', title, location: '' };
  }
  // Not discreet: the title is just the program name; what it is (intake, call back...) and any note go in the description.
  // The person's own note stays in the on-device file only; the Google link gets just what the entry is.
  const p = tk.myProgramId ? program(tk.myProgramId) : null;
  const details = taskTitle(tk);
  const description = [details, tk.note || ''].filter(Boolean).join('\n');
  return { uid: tk.id, date: tk.due, time: tk.time || '', title: (p && p.name) || details, location: tk.place || '', description, details };
}
function icsFor(tasks) { openIcs(buildIcs(tasks.map(calEvent))); }

/** iPhone, iPad (which reports itself as a Mac) and Mac. Decided on the device; nothing is sent. */
function isAppleDevice() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod|Macintosh|Mac OS X/.test(ua) && !/Android|Windows/.test(ua);
}
/** "Add to calendar" opens a small chooser in place (no re-render, so nothing typed is lost). */
function toggleCalPick(b, id) {
  const host = b.closest('li') || b.closest('article, .card');
  const open = host && host.querySelector('.calpick[data-for="' + CSS.escape(id) + '"]');
  if (open) { open.remove(); b.setAttribute('aria-expanded', 'false'); return; }
  const tk = app.state.tasks.find((x) => x.id === id);
  if (!tk || !host) return;
  const ev = calEvent(tk);
  const box = document.createElement('div');
  box.className = 'calpick';
  box.setAttribute('data-for', id);
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', t('today.calendar'));
  const gLink = '<a class="btn ghost" href="' + esc(googleCalendarUrl(ev)) + '" target="_blank" rel="noopener noreferrer">' + esc(t('cal.google')) + '</a>';
  // One short line at the moment of choosing; the full privacy note is one tap away.
  const gNote = '<details class="calmore"><summary>' + esc(t('cal.googleShort')) + '</summary><p class="hint">' + esc(t(app.state.profile.discreet ? 'cal.googleNote' : 'cal.googleNoteFull')) + '</p></details>';
  if (!app.state.profile.calTipSeen) { app.state.profile.calTipSeen = true; saveInBackground(); }
  // A plain link, so nothing leaves the device until this tap. noopener: the Google tab gets no handle back to this page.
  // Apple Calendar is offered only on Apple devices; elsewhere the same on-device file is a smaller "Other calendar" option.
  box.innerHTML = isIosOtherBrowser()
    // Chrome etc. on iPhone can't add to Apple Calendar: say so plainly instead of a download that goes nowhere.
    ? '<div class="row">' + gLink + '</div><p class="hint"><b>' + esc(t('cal.iosOtherTitle')) + '</b> ' + esc(t('cal.iosOther')) + '</p>' + gNote
    : isAppleDevice()
    ? '<div class="row"><button class="btn ghost" data-act="ics" data-id="' + esc(id) + '">' + esc(t('cal.apple')) + '</button>' + gLink + '</div>' +
      '<p class="hint">' + esc(t('cal.appleNote')) + '</p>' + gNote
    : '<div class="row">' + gLink + '<button class="linkbtn" data-act="ics" data-id="' + esc(id) + '">' + esc(t('cal.other')) + '</button></div>' +
      '<p class="hint">' + esc(t('cal.otherNote')) + '</p>' + gNote;
  const row = b.closest('.row');
  if (b.closest('li')) host.appendChild(box); else row.after(box);
  b.setAttribute('aria-expanded', 'true');
  const first = box.querySelector('button') || box.querySelector('a'); if (first) first.focus();
}

document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-act]');
  if (!b) return;
  const act = b.getAttribute('data-act');
  const id = b.getAttribute('data-id');
  const st = app.state;
  if (act === 'say') { app.sayOpen = app.sayOpen === id ? '' : id; renderToday(); const nb = document.querySelector('[data-act="say"][data-id="' + CSS.escape(id) + '"]'); if (nb) nb.focus(); return; }
  if (act === 'sayjump') { openSay(id); return; }
  if (act === 'tool') {
    const shown = b.getAttribute('aria-expanded') === 'true';
    if (id === 'intakeday') app.packClosed = shown; // closing the intake-day list keeps it closed
    app.toolOpen = shown ? '' : id; keepTyped(renderToday); const nb = document.querySelector('[data-act="tool"][data-id="' + CSS.escape(id) + '"]'); if (nb) nb.focus(); return; }
  if (act === 'tooljump') { openTool(id); return; }
  if (act === 'medadd') {
    const m = { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) };
    MED_FIELDS.forEach((f) => { m[f] = ''; });
    st.meds.push(m); save(); keepTyped(renderToday);
    const f = document.querySelector('[data-med="name"][data-id="' + CSS.escape(m.id) + '"]'); if (f) f.focus();
    return;
  }
  if (act === 'medrm') {
    const u = snapshot(); st.meds = st.meds.filter((m) => m.id !== id); save(); keepTyped(renderToday);
    const add = document.querySelector('[data-act="medadd"]'); if (add) add.focus();
    toast(t('med.removed'), u); return;
  }
  if (act === 'medprint') { if (namedMeds(st).length) printMeds(); else toast(t('med.printEmpty')); return; }
  if (act === 'rideremind') { remindBeforeIntake('ride'); const b2 = document.querySelector('#tool-ride'); if (b2) b2.focus(); return; }
  if (act === 'officejump') {
    const box = $('offices'); if (!box) return;
    const d = box.closest('details'); if (d) d.open = true;
    box.scrollIntoView({ block: 'start' }); box.focus({ preventScroll: true });
    return;
  }
  if (act === 'payjump') {
    const box = $('paybox'); if (!box) return;
    const d = box.closest('details'); if (d) d.open = true;
    box.scrollIntoView({ block: 'start' });
    const r = box.querySelector('input:checked') || box.querySelector('input'); if (r) r.focus({ preventScroll: true });
    return;
  }
  if (act === 'saycopy') { copySay(id); return; }
  if (act === 'saybig') { app.sayBig = !app.sayBig; renderToday(); const nb = document.querySelector('[data-act="saybig"][data-id="' + CSS.escape(id) + '"]'); if (nb) nb.focus(); return; }
  if (act === 'reportsend') { submitReport(); return; }
  if (act === 'undo') { if (app.undo) { const u = app.undo; app.undo = null; u(); $('toast').classList.remove('on'); } return; }
  if (act === 'more') { app.limit += 25; renderResults(); return; }
  if (act === 'exitsave') { saveExitSite(); return; }
  if (act === 'exitdefault') { cancelExitCheck(); st.profile.exitUrl = ''; save(false); renderSettings(); setExitMsg(t('set.exitReset')); return; }
  if (act === 'go') { goStep(b.getAttribute('data-go') || ''); return; }
  if (act === 'retrydata') { app.dataFailed.clear(); ensureData(); renderResults(); return; }
  if (act === 'svcoff') { app.svc = ''; app.limit = 25; renderResults(); const hh = $('results-h'); if (hh) hh.focus({ preventScroll: true }); return; }
  if (act === 'pickregion') {
    const r = $('region'); if (!r) return;
    r.scrollIntoView({ block: 'center' }); r.focus();
    try { if (r.showPicker) r.showPicker(); } catch { /* not allowed here: focus is enough */ }
    return;
  }
  if (act === 'clearfilters') {
    app.state.profile.need = 'any'; app.state.profile.payOnly = false; app.q = ''; app.svc = ''; app.limit = 25;
    save(); rerenderFind(); return;
  }
  if (act === 'filtersopen') { app.filtersOpen = true; rerenderFind(); const r = $('region') || document.querySelector('#v-find input'); if (r) r.focus(); return; }
  if (act === 'filtersdone') { app.filtersOpen = false; rerenderFind(); const hh = $('results-h'); if (hh) hh.focus(); return; }
  if (act === 'callasknot') { app.callAsk = null; renderCallAsk(); return; }
  if (act === 'add') { S.addProgram(st, id, null, program(id)); save(false); renderResults(); }
  else if (act === 'addcustom') {
    const name = $('c-name').value.trim();
    if (!name) { $('c-msg').textContent = t('find.customNeedName'); $('c-name').focus(); return; }
    const cid = 'custom:' + Date.now().toString(36);
    S.addProgram(st, cid, { name, locality: $('c-city').value.trim(), main: $('c-main').value.trim(), intake: $('c-intake').value.trim() });
    ['c-name', 'c-city', 'c-main', 'c-intake'].forEach((x) => { $(x).value = ''; });
    $('c-msg').textContent = t('find.customAdded');
    save();
  } else if (act === 'logcall') { app.outcomeOpen = app.outcomeOpen === id ? '' : id; app.proposal = null; renderMine(); }
  else if (act === 'outcome') {
    if (app.reschedule && app.reschedule.id === id) app.reschedule = null;
    app.mineFilter = null;
    const fromAsk = b.getAttribute('data-from') === 'ask';
    const u = fromAsk ? snapshot() : null;
    // "Not a fit" for a program that isn't on the list: nothing to track.
    if (!st.myPrograms[id] && b.getAttribute('data-o') === 'no') { if (app.callAsk === id) app.callAsk = null; renderCallAsk(); return; }
    // Logging a call to a program from Find puts it on the list.
    if (!st.myPrograms[id]) S.addProgram(st, id, null, program(id));
    const sug = S.logCall(st, id, b.getAttribute('data-o'));
    if (app.outcomeOpen === id) app.outcomeOpen = '';
    if (app.callAsk === id) app.callAsk = null;
    renderCallAsk();
    if (fromAsk) {
      // From the question after a call: keep the person where they were (often Find), add the
      // suggested follow-up, and say so with Undo. The date can be changed on My list.
      if (sug) S.setFollowUp(st, id, sug);
      save();
      if (app.view === 'find') renderResults(); else keepTyped(render);
      toast(sug ? t('call.followAdded', { date: niceDate(sug.due, getLang()) }) : t('common.saved'), u);
      return;
    }
    app.proposal = sug ? { id, ...sug } : null;
    save(false); renderMine();
    const f = $('pf-date'); if (f) f.focus();
  } else if (act === 'propok' && app.proposal) {
    const due = ($('pf-date') && $('pf-date').value) || app.proposal.due;
    S.setFollowUp(st, app.proposal.id, { kind: app.proposal.kind, due, repeat: app.proposal.repeat });
    app.proposal = null; save(false); renderMine();
  } else if (act === 'propskip') { app.proposal = null; renderMine(); }
  else if (act === 'addtask') {
    const ti = document.querySelector('[data-newtask-title="' + CSS.escape(id) + '"]');
    const du = document.querySelector('[data-newtask-due="' + CSS.escape(id) + '"]');
    if (!ti.value.trim()) { ti.focus(); return; }
    S.addTask(st, { kind: 'other', title: ti.value.trim(), myProgramId: id, due: du.value || today() });
    save(false); renderMine();
  } else if (act === 'taskdone') { app.mineFilter = null; const u = snapshot(); S.completeTask(st, id); save(); render(); toast(t('common.saved'), u); }
  else if (act === 'snooze') { const u = snapshot(); S.snoozeTask(st, id); save(); render(); toast(t('today.movedTomorrow'), u); }
  else if (act === 'taskdel') { app.mineFilter = null; const u = snapshot(); S.deleteTask(st, id); save(); render(); toast(t('common.delete'), u); }
  else if (act === 'apptmissed') {
    const tk = st.tasks.find((x) => x.id === id);
    if (!tk || tk.done) return;
    const u = snapshot();
    const mpId = S.missAppointment(st, id);
    save();
    const fromView = app.view;
    const undo = () => {
      app.reschedule = null;
      if (app.view === 'mylist' && fromView !== 'mylist') { history.replaceState(null, '', '#' + fromView); app.view = fromView; }
      u();
    };
    if (mpId && st.myPrograms[mpId]) {
      // Take them to the program, with the new-appointment form open and a call button ready
      app.reschedule = { id: mpId, kind: tk.apptKind || 'other' };
      app.mineFilter = null;
      if (app.view !== 'mylist') { history.replaceState(null, '', '#mylist'); app.view = 'mylist'; }
      render();
      const card = $('resched-' + cssId(mpId));
      if (card) { card.scrollIntoView({ block: 'center' }); card.focus({ preventScroll: true }); }
    } else render();
    toast(t('appt.missedToast'), undo);
  } else if (act === 'reschednot') { app.reschedule = null; renderMine(); }
  else if (act === 'minefilteroff') { app.mineFilter = null; renderMine(); const m = $('app'); if (m) m.focus({ preventScroll: true }); }
  else if (act === 'addappt') {
    const q = (f) => document.querySelector('[data-appt="' + f + '"][data-id="' + CSS.escape(id) + '"]');
    const dateErr = !q('date').value ? 'appt.needDate' : q('date').value < today() ? 'appt.pastDate' : '';
    if (dateErr) {
      const m = document.querySelector('[data-appt-msg="' + CSS.escape(id) + '"]'); if (m) m.textContent = t(dateErr);
      q('date').focus(); return;
    }
    const tk = S.addAppointment(st, { myProgramId: id, apptKind: q('kind').value, due: q('date').value, time: q('time').value, place: q('place').value.trim(), note: q('note').value.trim() });
    app.justSavedAppt = tk.id;
    app.mineFilter = null; // saving can change the status; keep the program in view
    if (app.reschedule && app.reschedule.id === id) app.reschedule = null;
    save(); renderMine();
    const card = $('appt-' + tk.id);
    if (card) { card.scrollIntoView({ block: 'center' }); card.focus({ preventScroll: true }); }
    toast(t('appt.savedTitle'));
  } else if (act === 'addpaper') {
    const el = $('paper-new');
    if (!el.value.trim()) { el.focus(); return; }
    S.addPaper(st, el.value.trim()); save(); renderToday();
    const again = $('paper-new'); if (again) again.focus({ preventScroll: true }); // ready for the next one
  }
  else if (act === 'calpick') toggleCalPick(b, id);
  else if (act === 'ics') { const tk = st.tasks.find((x) => x.id === id); if (tk) icsFor([tk]); }
  else if (act === 'icsall') { icsFor(st.tasks.filter((x) => !x.done && x.due >= today())); }
  else if (act === 'stepdone') { if (app.sayOpen === id) app.sayOpen = ''; if (app.toolOpen === id) app.toolOpen = ''; const u = snapshot(); st.steps[id] = 'done'; save(); render(); toast(t('common.saved'), u); }
  else if (act === 'stepskip') {
    if (app.sayOpen === id) app.sayOpen = '';
    if (app.toolOpen === id) app.toolOpen = '';
    // Un-skipping leaves the step open, even when the app would tick it from the person's data.
    if (st.steps[id] === 'skipped') { if (autoDone(st, id)) st.steps[id] = 'open'; else delete st.steps[id]; }
    else st.steps[id] = 'skipped';
    save(); keepTyped(renderToday); focusStepAfter(id, true);
  }
  else if (act === 'remove') {
    // Removed at once, with a 10-second Undo (it erases the program's notes and calls).
    const restore = snapshot();
    const place = { detailsOpen: app.detailsOpen, callAsk: app.callAsk, reschedule: app.reschedule, proposal: app.proposal, outcomeOpen: app.outcomeOpen };
    const u = () => { Object.assign(app, place); restore(); };
    const name = st.myPrograms[id] ? programName(id) : '';
    S.removeProgram(st, id);
    if (app.reschedule && app.reschedule.id === id) app.reschedule = null;
    if (app.callAsk === id) app.callAsk = null;
    if (app.detailsOpen === id) app.detailsOpen = '';
    if (app.proposal && app.proposal.id === id) app.proposal = null;
    if (app.outcomeOpen === id) app.outcomeOpen = '';
    save(); renderMine(); renderCallAsk();
    toast(t('mine.removed', { name }), u);
  } else if (act === 'protoimport') {
    try {
      const n = S.importPrototype(st, JSON.parse(localStorage.getItem(PROTO_KEY)));
      if (app.index.bundle) S.migrateAliases(st, (x) => resolveId(app.index, x));
      save(); renderSettings(); toast(t('set.protoDone', { n }));
      app.dataAllTried = false; ensureData(); // the imported programs' places, so they resolve to current listings
    } catch { toast(t('set.restoreBad')); }
  } else if (act === 'backup') {
    const blob = new Blob([JSON.stringify({ app: 'treatment-help', ...st }, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'backup-' + isoDate() + '.json'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } else if (act === 'wipe') {
    if (b.getAttribute('data-armed')) {
      cancelExitCheck(); // before any wait, so a check finishing now can't write into the erase
      clearTimeout(saveTimer); // and a save still queued can't write the old data back
      app.wiping = true; // before any wait: no load or save may start or write until the erase is done
      try {
        resetDataMemory(); // so a load still running can't save after the erase; then later loads save again
        try { await db.clearAll(); } catch { /* still finish the erase below */ }
        dropIcsCache();
        try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); } catch { /* ignore */ }
        const lang = st.profile.lang, exitUrl = st.profile.exitUrl, swipeExit = st.profile.swipeExit;
        // Keep the language and the Leave quickly site: erasing data must not change where the safety button goes.
        app.state = S.emptyState(); app.state.profile.lang = lang; app.state.profile.exitUrl = exitUrl; app.state.profile.swipeExit = swipeExit !== false;
      } finally { app.wiping = false; }
      const { lang, exitUrl, swipeExit } = app.state.profile;
      if (lang || exitUrl || swipeExit === false) save(); // keep them after the app is reopened, too
      app.index = indexBundle(null); app.dataCountry = ''; app.dataRegions = new Set(); app.dataFailed = new Set(); app.pin = null; app.svc = ''; app.sayOpen = ''; app.sayBig = false; app.toolOpen = ''; app.packClosed = false; clearPrint(); agentBundles.clear();
      app.undo = null; clearTimeout(toastTimer); $('toast').classList.remove('on'); // Undo must never bring erased data back
      app.report = emptyReport(); // a typed report and the last issue link are not kept either
      app.callAsk = null; app.pendingCall = null; app.detailsOpen = ''; app.filtersOpen = false; app.proposal = null; app.outcomeOpen = '';
      updateBadge(); render(); applyStatic();
      const w = $('wipe'); if (w) w.textContent = t('set.erased');
    } else { b.setAttribute('data-armed', '1'); b.textContent = t('set.eraseConfirm'); }
  }
});

document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.id === 'rp-text' || el.name === 'rp-kind') { readReportForm(); return; }
  if (el.id === 'q') {
    app.q = el.value; app.limit = 25; app.pin = null;
    clearTimeout(app.qTimer); app.qTimer = setTimeout(renderResults, 200);
    return;
  }
  // Medication list, While I'm away notes and Before you leave answers save as typed, so Leave quickly loses nothing.
  if (el.getAttribute && el.getAttribute('data-med')) {
    const m = app.state.meds.find((x) => x.id === el.getAttribute('data-id'));
    if (m) { m[el.getAttribute('data-med')] = el.value.slice(0, 300); save(); }
    return;
  }
  if (el.getAttribute && el.getAttribute('data-leavenote')) { app.state.ready.leaveNotes[el.getAttribute('data-leavenote')] = el.value.slice(0, 2000); save(); return; }
  if (el.getAttribute && el.getAttribute('data-awaynote')) { app.state.ready.awayNotes[el.getAttribute('data-awaynote')] = el.value.slice(0, 2000); save(); return; }
  if (el.getAttribute && el.getAttribute('data-paper') === 'where') {
    const pp = app.state.papers.find((x) => x.id === el.getAttribute('data-id')); if (pp) { pp.where = el.value; save(); }
    return;
  }
  const f = el.getAttribute && el.getAttribute('data-f');
  if (f && el.tagName !== 'SELECT') { app.state.myPrograms[el.getAttribute('data-id')][f] = el.value; save(); }
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  const pr = app.state.profile;
  if (el.id === 'rp-text' || el.name === 'rp-kind') return; // the report form keeps its text in memory (input)
  if (['country', 'need', 'audience'].includes(el.name) || el.id === 'region' || el.id === 'youth' || el.id === 'pay' || el.id === 'payonly' || el.name === 'paystep') app.pin = null; // a filter change ends a program shown by an assistant
  if (el.name === 'country' || el.id === 'region') app.svc = ''; // a Plan step's service filter belongs to the place it was opened for
  if (el.hasAttribute && (el.hasAttribute('data-med') || el.hasAttribute('data-awaynote') || el.hasAttribute('data-leavenote'))) return; // saved as typed (input)
  if (el.hasAttribute && el.hasAttribute('data-away')) {
    const k = el.getAttribute('data-away'); if (el.checked) app.state.ready.away[k] = true; else delete app.state.ready.away[k];
    save(); const pg = $('away-prog'); if (pg) pg.textContent = awayProgress(); return;
  }
  if (el.hasAttribute && el.hasAttribute('data-pack')) {
    const k = el.getAttribute('data-pack'); if (el.checked) app.state.ready.pack[k] = true; else delete app.state.ready.pack[k];
    save(); const pg = $('pack-prog'); if (pg) pg.textContent = packProgress(packItems(app.state)); return;
  }
  if (el.hasAttribute && el.hasAttribute('data-leave')) {
    const k = el.getAttribute('data-leave'); if (el.checked) app.state.ready.leave[k] = true; else delete app.state.ready.leave[k];
    save(); const pg = $('leave-prog'); if (pg) pg.textContent = leaveProgress(); return;
  }
  if (el.hasAttribute && el.hasAttribute('data-ride')) { app.state.ready.rideAsked = el.checked; save(); return; }
  if (el.name === 'paystep') {
    const u = setPay(el.value, true); renderToday();
    // An answer ticks the step and folds the picker away; "Not sure yet" keeps it open.
    const again = document.querySelector('input[name="paystep"][value="' + CSS.escape(el.value) + '"]');
    if (again) again.focus(); else focusPlanStage();
    toast(t('common.saved'), u);
    return;
  }
  if (el.id === 'pay') { setPay(el.value, false); rerenderFind(); const s2 = $('pay'); if (s2) s2.focus(); return; }
  if (el.id === 'payonly') { pr.payOnly = el.checked; app.limit = 25; save(); renderResults(); return; }
  if (el.name && el.name.startsWith('saywho-')) {
    pr.sayWho = el.value === 'helper' ? 'helper' : 'me'; save(); renderToday();
    const r = document.querySelector('input[name="' + CSS.escape(el.name) + '"][value="' + pr.sayWho + '"]'); if (r) r.focus();
    return;
  }
  if (el.id === 'lang') { pr.lang = el.value; setLang(el.value); save(); applyStatic(); render(); return; }
  if (el.name === 'country') {
    pr.country = el.value; pr.region = ''; setCountry(pr.country);
    // A US answer means nothing in Canada (and the other way round).
    pr.pay = cleanPay(pr.pay, pr.country); if (!pr.pay) pr.payOnly = false;
    app.index = indexBundle(null); app.dataCountry = ''; app.dataRegions = new Set(); app.dataFailed = new Set();
    save(); rerenderFind();
    // Once the states or provinces are filled in, move focus to that select, unless the person
    // has moved on to another field while the data loaded.
    let movedOn = false;
    const onFocus = (e) => { if (e.target.name !== 'country') movedOn = true; };
    document.addEventListener('focusin', onFocus);
    try { await ensureData(); } finally { document.removeEventListener('focusin', onFocus); }
    const r = $('region');
    if (r && !movedOn && pr.country === el.value) r.focus({ preventScroll: true });
    return;
  }
  if (el.id === 'region') {
    pr.region = el.value; app.limit = 25; save();
    // Fetch the place's programs: at once for a tap; with arrow keys (a change event on each step), only once
    // the person stops on one, so stepping through the list doesn't download every state passed.
    clearTimeout(app.regionTimer);
    if (pr.region) {
      app.dataFailed.delete(pr.region);
      app.refreshOnPick = true;
      if (app.regionPointer) ensureData();
      else { const picked = pr.region; app.regionTimer = setTimeout(() => { if (app.state.profile.region === picked) ensureData(); }, 600); }
    }
    // On wide screens the filters stay beside the results, and arrow keys keep stepping through the list.
    // With the keyboard, browsers fire change on each arrow key, so only a pointer pick folds; "Show results" folds otherwise.
    const byPointer = app.regionPointer; app.regionPointer = false;
    if (!pr.region || !byPointer || (window.matchMedia && window.matchMedia('(min-width: 1024px)').matches)) {
      if (pr.region) app.filtersOpen = true; // stay open until "Show results", so other filters don't fold away
      markRegionPick(); renderResults();
      if (pr.region && !document.querySelector('[data-act="filtersdone"]') && !(window.matchMedia && window.matchMedia('(min-width: 1024px)').matches)) {
        const r = $('region'); if (r) r.closest('.filtercard').insertAdjacentHTML('afterend', '<div class="row"><button class="btn small-btn" data-act="filtersdone">' + esc(t('find.doneFilters')) + '</button></div>');
      }
      return;
    }
    // Fold the filters and bring the results into view.
    app.filtersOpen = false; rerenderFind();
    // The folded filters, search and first results now fit on the first screen.
    const hh = $('results-h'); if (hh) hh.focus({ preventScroll: true });
    requestAnimationFrame(() => window.scrollTo(0, 0));
    return;
  }
  if (el.name === 'need') { pr.need = el.value; app.limit = 25; save(); rerenderFind(); return; }
  if (el.name === 'audience') { pr.audience = el.value; app.limit = 25; save(); renderResults(); return; }
  if (el.id === 'youth') { pr.youth = el.checked; app.limit = 25; save(); renderResults(); return; }
  if (el.id === 'discreet') { pr.discreet = el.checked; save(false); return; }
  if (el.id === 'swipeexit') { pr.swipeExit = el.checked; save(false); return; }
  if (el.getAttribute('data-appt') === 'date') {
    const m = document.querySelector('[data-appt-msg="' + CSS.escape(el.getAttribute('data-id')) + '"]'); if (m) m.textContent = '';
  }
  if (el.getAttribute('data-paper') === 'have') {
    const pp = app.state.papers.find((x) => x.id === el.getAttribute('data-id')); if (pp) { pp.have = el.value; save(false); }
    // Some steps tick themselves from the paperwork, so the plan and its progress bar update too.
    if (app.view === 'today') {
      const pid = el.getAttribute('data-id');
      keepTyped(renderToday);
      const again = document.querySelector('[data-paper="have"][data-id="' + CSS.escape(pid) + '"]');
      if (again && !again.closest('details:not([open])')) again.focus({ preventScroll: true }); else focusPlanStage();
    }
    return;
  }
  if (el.getAttribute('data-step')) {
    if (app.sayOpen === el.getAttribute('data-step')) app.sayOpen = '';
    if (app.toolOpen === el.getAttribute('data-step')) app.toolOpen = '';
    const s = el.getAttribute('data-step');
    // Unticking a step the app ticked from the person's data keeps it open.
    if (el.checked) app.state.steps[s] = 'done';
    else if (autoDone(app.state, s)) app.state.steps[s] = 'open';
    else delete app.state.steps[s];
    save(); keepTyped(renderToday);
    focusStepAfter(s);
    return;
  }
  const id = el.getAttribute('data-id');
  if (el.getAttribute('data-ck')) {
    const mp = app.state.myPrograms[id]; mp.questions = mp.questions || {};
    const ck = el.getAttribute('data-ck');
    mp.questions[ck] = el.checked; save();
    // The same question can show twice (summary and Details): keep both in step.
    document.querySelectorAll('[data-ck="' + CSS.escape(ck) + '"][data-id="' + CSS.escape(id) + '"]').forEach((x) => { x.checked = el.checked; });
    // Confirming a flagged address hides the "needs confirming" labels in place (no re-render)
    if (ck === 'address') document.querySelectorAll('.addr-flag[data-addr-for="' + CSS.escape(id) + '"]').forEach((f) => { f.hidden = el.checked; });
    return;
  }
  if (el.getAttribute('data-f') === 'status') { S.setStatus(app.state, id, el.value); app.mineFilter = null; if (app.reschedule && app.reschedule.id === id) app.reschedule = null; save(false); renderMine(); return; }
  if (el.id === 'restore' && el.files && el.files[0]) {
    let done = '';
    try {
      const p = JSON.parse(await el.files[0].text());
      if (S.isPrototypeBackup(p)) { const n = S.importPrototype(app.state, p); done = t('set.protoDone', { n }); }
      else if (p && p.v === S.SCHEMA && p.myPrograms) {
        // A backup made before the Leave quickly setting existed keeps the site set on this device.
        const keepExit = app.state.profile.exitUrl;
        cancelExitCheck();
        app.state = S.normalize(p, { restore: true }); done = t('set.restored');
        // Like Erase, a restore never moves the safety button: a backup without its own site keeps this device's.
        if (!app.state.profile.exitUrl) app.state.profile.exitUrl = keepExit;
        app.undo = null; clearTimeout(toastTimer); $('toast').classList.remove('on');
        app.callAsk = null; app.pendingCall = null; app.detailsOpen = ''; app.proposal = null; app.outcomeOpen = ''; app.reschedule = null;
      }
      else throw new Error('bad');
      setLang(app.state.profile.lang || getLang()); setCountry(app.state.profile.country);
      if (app.index.bundle) {
        S.migrateAliases(app.state, (x) => resolveId(app.index, x));
        S.refreshSnapshots(app.state, (x) => { const rid = resolveId(app.index, x); return rid ? app.index.byId.get(rid) : null; });
      }
      app.dataAllTried = false; // restored programs saved without a copy may need a look through the whole country
      save(); applyStatic(); const loading = ensureData(); render();
      const m = $('bk-msg'); if (m) m.textContent = done; // after render, which rebuilt Settings
      // A load for another country redraws Settings: say it again once that is done.
      loading.then(() => { const m2 = $('bk-msg'); if (m2 && !m2.textContent) m2.textContent = done; });
    } catch { const m = $('bk-msg'); if (m) m.textContent = t('set.restoreBad'); }
    el.value = '';
  }
});

// "Details and notes" on My list: one program open at a time, remembered across re-renders.
document.addEventListener('toggle', (ev) => {
  const d = ev.target;
  if (!d.matches || !d.matches('details.mp-more')) return;
  const id = d.getAttribute('data-mp');
  if (d.open) {
    app.detailsOpen = id;
    document.querySelectorAll('details.mp-more[open]').forEach((o) => { if (o !== d) o.open = false; });
  } else if (app.detailsOpen === id) app.detailsOpen = '';
}, true);

// Tapping a saved or listed program's phone number: when the person comes back, ask how it went.
document.addEventListener('click', (ev) => {
  // The Programs tab opens the whole list; a Plan step's service filter ends there.
  if (ev.target.closest && ev.target.closest('nav a[data-v="find"]')) app.svc = '';
  const a = ev.target.closest && ev.target.closest('a[href^="tel:"][data-pid]');
  if (a) {
    const pc = { id: a.getAttribute('data-pid'), at: Date.now(), hid: false };
    app.pendingCall = pc;
    // No call started (desktop, or the call prompt was cancelled): forget the tap.
    setTimeout(() => { if (app.pendingCall === pc && !pc.hid) app.pendingCall = null; }, 15000);
  }
}, true);
// Only a tap that took the person out of the app (to the phone app) counts as a call.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && app.pendingCall) app.pendingCall.hid = true; });
function maybeAskAboutCall() {
  const pc = app.pendingCall;
  if (!pc || !pc.hid) return;
  app.pendingCall = null;
  if (Date.now() - pc.at < 3000 || Date.now() - pc.at > 3 * 3600 * 1000) return; // too quick to be a call, or long ago
  if (!program(pc.id)) return;
  app.callAsk = pc.id;
  renderCallAsk(); // shown above the current view; nothing typed is lost
  const c = $('callask');
  if (c) { window.scrollTo(0, 0); c.focus({ preventScroll: true }); }
}

// Crossing the wide-screen width changes whether Find's filters fold.
if (window.matchMedia) {
  const mq = window.matchMedia(WIDE);
  const onMq = () => { if (app.view === 'find') rerenderFind(); };
  if (mq.addEventListener) mq.addEventListener('change', onMq); else if (mq.addListener) mq.addListener(onMq);
}
// A tap or click on the state/province list (not arrow keys) folds the filters after the pick.
document.addEventListener('pointerdown', (ev) => { if (ev.target && ev.target.id === 'region') app.regionPointer = true; }, true);
document.addEventListener('keydown', (ev) => { if (ev.target && ev.target.id === 'region') app.regionPointer = false; }, true);
document.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229 && ev.target && ev.target.id === 'exit-url') { ev.preventDefault(); saveExitSite(); } });

window.addEventListener('hashchange', () => { app.mineFilter = null; route(); landOn(location.hash.slice(1)); });
// Dates and "next appointment" depend on the clock: refresh when the app comes back to the foreground.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  updateBadge();
  maybeAskAboutCall();
  // Full re-render only on a new day, so half-filled forms survive a quick switch to the calendar.
  if (today() !== renderedDay) { renderedDay = today(); render(); } else renderSum();
});
// Keep "Next appointment" current while the page stays open.
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  if (today() !== renderedDay) render(); else renderSum();
}, 60000);

// In-app links replace the history entry instead of adding one, so after Quick exit
// the Back button does not step back through this app's screens.
document.addEventListener('click', (ev) => {
  if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  const a = ev.target.closest('a[href^="#"]');
  if (!a) return;
  const v = a.getAttribute('href').slice(1);
  // The skip link moves focus to the content without changing the screen.
  if (v === 'app') { ev.preventDefault(); const m = $('app'); if (m) { m.focus(); m.scrollIntoView(); } return; }
  if (!VIEWS.includes(v) && !ALIASES[v]) return;
  ev.preventDefault();
  history.replaceState(null, '', '#' + v);
  app.mineFilter = a.getAttribute('data-filter') || null; // a header count shows only those programs
  if (a.hasAttribute('data-home')) { app.outcomeOpen = ''; app.proposal = null; } // The Today tab also closes any call panel left open on My list
  route(); landOn(v);
}, true);

$('exit').addEventListener('click', quickExit);
// Press Escape twice quickly to leave.
let lastEsc = 0;
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  // An Esc that closes an input method's candidate list (pinyin and others) is not a request to leave.
  if (ev.isComposing || ev.keyCode === 229) { lastEsc = 0; return; }
  const now = Date.now();
  if (now - lastEsc < 800) quickExit();
  lastEsc = now;
});

// Phones and tablets: a fast, long sideways swipe (left or right, starting anywhere) also leaves.
// Not when the swipe starts on something that scrolls sideways or takes typing, when the page is zoomed in,
// or when it selected text. A slow drag never counts (see isExitFling). Can be turned off in Settings.
let swipe = null;
function scrollsSideways(el) {
  // The page itself is wider than the screen (a long word or address): a sideways swipe pans it.
  const root = document.scrollingElement || document.documentElement;
  if (root && root.scrollWidth > window.innerWidth + 1) return true;
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 1) { const ox = getComputedStyle(n).overflowX; if (ox === 'auto' || ox === 'scroll') return true; }
  }
  return false;
}
document.addEventListener('touchstart', (ev) => {
  swipe = null;
  if (!app.state.profile.swipeExit || ev.touches.length !== 1) return;
  const el = ev.target instanceof Element ? ev.target : null;
  if (!el || el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') || scrollsSideways(el)) return;
  if (window.visualViewport && window.visualViewport.scale > 1.05) return;
  const p = ev.touches[0];
  swipe = { x: p.clientX, y: p.clientY, at: ev.timeStamp };
}, { passive: true });
document.addEventListener('touchmove', (ev) => { if (swipe && ev.touches.length !== 1) swipe = null; }, { passive: true });
document.addEventListener('touchcancel', () => { swipe = null; }, { passive: true });
document.addEventListener('touchend', (ev) => {
  const s0 = swipe; swipe = null;
  if (!s0 || ev.touches.length || !ev.changedTouches.length) return;
  const p = ev.changedTouches[0];
  const sel = window.getSelection && window.getSelection();
  if (sel && !sel.isCollapsed && String(sel).trim()) return;
  if (isExitFling({ dx: p.clientX - s0.x, dy: p.clientY - s0.y, ms: ev.timeStamp - s0.at, width: window.innerWidth })) quickExit();
}, { passive: true });

/* ---------- AI assistants in the browser (WebMCP) ---------- */
// Read-only tools over the public directory only; see src/agent/tools.js for the scope rule.
const agentBundles = new Map(); // country or country:region -> {at, promise}
const AGENT_CACHE_MS = 60 * 60 * 1000; // re-check the dataset index after an hour, so a tab left open gets new listings
async function agentBundle(c, region) {
  // The app's own data when it is loaded (or loading). Never starts the app's load: that re-renders the screen.
  const ready = () => app.dataCountry === c && app.index.bundle && (!region || regionLoaded(region));
  if (ready()) return app.index.bundle;
  // Wait for the app's load, unless it is a whole-country look (it can take minutes on a slow phone).
  if (app.dataLoading && !app.loadingAll && app.state.profile.country === c) await app.dataPromise;
  if (ready()) return app.index.bundle;
  const key = region ? c + ':' + region : c;
  const hit = agentBundles.get(key);
  if (hit && Date.now() - hit.at < AGENT_CACHE_MS) return hit.promise;
  // Kept in memory only, nothing saved on the device.
  // Reads the copies already on the device (so it works offline for places seen before), saves nothing.
  const promise = loadCountry(c, fetch, { persist: false, readSaved: true, regions: region ? [region] : [] })
    .then((r) => {
      const b = r.bundle && (!region || r.regions.includes(region)) ? r.bundle : null;
      if (!b || r.stale) agentBundles.delete(key); // an older device copy (offline) is not kept for the hour
      return b;
    }, () => { agentBundles.delete(key); return null; });
  agentBundles.set(key, { at: Date.now(), promise });
  return promise;
}
/**
 * show_program: put the program at the top of Find's results until the person changes a filter or the search.
 * Saves nothing and changes no filter (the region and audience also pick the crisis lines shown).
 */
async function showFromAgent(p) {
  const pr = app.state.profile;
  if (!pr.region) return { error: 'The person has not picked a state or province in the app yet. They can pick ' + p.region + ' in Find themselves.' };
  if (pr.region !== p.region) return { error: 'This program is in ' + p.region + ', but the app is set to ' + pr.region + '. The person can switch the state or province in Find themselves.' };
  // The app's own load of the picked place may still be running: wait for it. Never start one from here,
  // since a load re-renders the screen the person is on.
  // Wait load by load (not for the whole chain, which can include a download of every region).
  for (let i = 0; i < 5 && !regionLoaded(p.region) && app.dataLoading && !app.loadingAll && !app.dataFailed.has(p.region); i++) { try { await app.loadStep; } catch { break; } }
  if (!regionLoaded(p.region) && app.dataFailed.has(p.region)) return { error: 'The app could not load the listings for ' + p.region + ' (the device may be offline). The person can tap Try again in Find.' };
  if (!regionLoaded(p.region) || !app.index.byId.has(p.id)) return { error: 'The app has not loaded this listing yet. Try again in a moment.' };
  app.pin = p.id;
  // Never moves the person off the screen they are on (a crisis screen, a half-filled form).
  $('sumlive').textContent = t('find.pinned') + ': ' + p.name; // screen readers hear it; focus stays where it is
  if (app.view === 'find') {
    const r = $('results'), had = r && r.contains(document.activeElement);
    renderResults();
    if (had && $('results-h')) $('results-h').focus({ preventScroll: true }); // don't drop focus to the page
    return {};
  }
  return { note: 'The person is on another screen. It will be first when they open Find programs.' };
}

/* ---------- start ---------- */
async function start() {
  const saved = await db.get('state');
  if (saved) app.state = S.normalize(saved);
  const pr = app.state.profile;
  // "Open in the app" from a static region page: ?region=US-MN picks that place in Find, as if the person had.
  const want = new URLSearchParams(location.search).get('region');
  // The region is checked against the dataset once it loads (see loadData), so an unknown code changes nothing.
  if (want && /^(US|CA)-[A-Z]{2}$/.test(want)) {
    app.wantRegion = want;
    if (pr.country !== want.slice(0, 2)) { pr.country = want.slice(0, 2); pr.region = ''; pr.pay = cleanPay(pr.pay, pr.country); if (!pr.pay) pr.payOnly = false; save(); }
  }
  if (want != null) history.replaceState(null, '', location.pathname + location.hash);
  setLang(pr.lang || detectLang(navigator.languages || [navigator.language]));
  setCountry(pr.country);
  applyStatic();
  route();
  if (location.hash === '#steps' || location.hash === '#papers') landOn(location.hash.slice(1)); // old Steps bookmarks and the papers link open Plan there
  updateBadge();
  ensureData();
  registerTools(makeTools({ getBundle: agentBundle, lang: getLang, country: () => app.state.profile.country, region: () => app.state.profile.region, fallbackLines: FALLBACK_LINES, showProgram: showFromAgent }));
  clearIcsCache();
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}
start();
