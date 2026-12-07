import './styles.css';
import { t, pick, setLang, getLang, setCountry, detectLang, LANGS } from './i18n/index.js';
import { $, esc, today, addDays, niceDate, telHref, phoneDisplay, safeUrl, isoDate } from './util.js';
import * as db from './store/db.js';
import * as S from './store/state.js';
import { loadCountry, indexBundle, resolveId } from './data/load.js';
import { filterPrograms, groupCrisisLines } from './data/filter.js';
import { STAGES, ASK, STATUSES, OUTCOMES } from './content/guide.js';
import { plan, summary, stepDone, appointmentsFor, upcomingAppointments, nextAppointment, missedAppointments } from './today.js';
import { buildIcs, openIcs, clearIcsCache, dropIcsCache, googleCalendarUrl, isIosOtherBrowser } from './ics.js';

// Quick exit goes to a neutral, widely used site. [Guess] choice of site; Scott to confirm.
const EXIT_URL = 'https://www.wikipedia.org/';
function quickExit() {
  dropIcsCache();
  try { document.body.innerHTML = ''; document.title = ''; } catch { /* ignore */ }
  location.replace(EXIT_URL);
}

let renderedDay = '';
const VIEWS = ['today', 'find', 'mylist', 'steps', 'crisis', 'settings'];
const PROTO_KEY = 'mn-wtt-v1';

// Used only if the dataset cannot be loaded at all, so the crisis screen is never empty.
const FALLBACK_LINES = [
  { id: 'fb:911', name: { en: '911' }, scope: { level: 'national' }, contacts: [{ kind: 'call', value: '911' }], audience: {}, is24x7: true, status: 'active', priority: 100 },
  { id: 'fb:988', name: { en: '988 Suicide & Crisis Lifeline / Helpline', fr: '988 Ligne d’aide en cas de crise de suicide', es: '988 Línea de Prevención del Suicidio y Crisis', 'zh-Hans': '988 自杀与危机热线' }, scope: { level: 'national' }, contacts: [{ kind: 'call', value: '988' }, { kind: 'text', value: '988' }], audience: {}, is24x7: true, status: 'active', priority: 95 },
];

const app = {
  state: S.emptyState(),
  reschedule: null, // {id, kind} after "I couldn't make it": shows the reschedule card on My list
  mineFilter: null, // 'wait' | 'intake' after tapping a header count: My list shows only those
  index: indexBundle(null),
  dataCountry: '',
  dataStale: false,
  dataError: '',
  dataLoading: false,
  view: 'today',
  q: '',
  limit: 25, // program cards shown before "Show more"; large states have 1,000+ programs
  outcomeOpen: '',
  proposal: null, // {id, kind, due, repeat}
  storageOK: true,
};

/* ---------- saving ---------- */
let saveTimer = 0;
let persistAsked = false;
function save(quiet = true) {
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
  toastTimer = setTimeout(() => { el.classList.remove('on'); app.undo = null; }, undo ? 5000 : 1400);
}
function snapshot() { const s = JSON.stringify(app.state); return () => { app.state = S.normalize(JSON.parse(s)); app.mineFilter = null; save(); render(); }; }

/* ---------- data ---------- */
/** Load the selected country's data. While a load is running, callers wait on that same load. */
function ensureData() {
  if (app.dataLoading) return app.dataPromise;
  const c = app.state.profile.country;
  if (!c || (app.dataCountry === c && app.index.bundle)) return Promise.resolve();
  app.dataLoading = true;
  app.dataPromise = loadData(c);
  return app.dataPromise;
}

async function loadData(c) {
  let r;
  try { r = await loadCountry(c); }
  catch (e) { r = { bundle: null, stale: true, error: String(e && e.message || e) }; }
  finally { app.dataLoading = false; }
  // The person switched country while this one was loading: drop it and load the current one.
  if (app.state.profile.country !== c) { await ensureData(); return; }
  app.dataCountry = c;
  app.index = indexBundle(r.bundle);
  app.dataStale = r.stale;
  app.dataError = r.bundle ? '' : r.error || 'unavailable';
  if (r.bundle && S.migrateAliases(app.state, (id) => resolveId(app.index, id))) save();
  renderDataWarn();
  render();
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
  return rid ? app.index.byId.get(rid) : null;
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
function contactsHtml(contacts, { compact } = {}) {
  if (!contacts || !contacts.length) return '';
  let h = '<div class="phones">';
  contacts.forEach((c) => {
    const label = c.label ? pick(c.label) : c.role ? t('contact.' + c.role) : t('contact.' + c.kind);
    if (c.kind === 'call' || c.kind === 'tty') {
      h += '<a href="tel:' + esc(telHref(c.value)) + '"><small>' + esc(c.kind === 'tty' ? t('contact.tty') : label) + '</small><span>' + esc(phoneDisplay(c.value)) + '</span></a>';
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
  if (tk.kind === 'callback' || tk.kind === 'checkin' || tk.kind === 'refcheck') return t('task.' + tk.kind, { name });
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
  // Counts that open the matching programs on My list; a zero count is plain text.
  const pill = (n, key, filter) => n
    ? '<a class="sum-pill" href="#mylist" data-filter="' + filter + '"><b>' + n + '</b>' + esc(t(key)) + '</a>'
    : '<div><b>0</b>' + esc(t(key)) + '</div>';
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
    (tk.kind === 'appt' && tk.apptKind === 'intake' ? '<p class="note small"><a href="#steps">' + esc(t('appt.bringLink')) + '</a></p>' : '') +
    '</div></div>';
  h += '<div class="row">';
  if (ph) h += '<a class="btn' + (primary ? ' big' : '') + '" href="tel:' + esc(telHref(ph.value)) + '">' + esc(t('contact.call')) + ' ' + esc(phoneDisplay(ph.value)) + '</a>';
  if (!(tk.kind === 'appt' && tk.due > day)) h += '<button class="btn ghost" data-act="taskdone" data-id="' + esc(tk.id) + '">' + esc(t(tk.kind === 'appt' ? 'appt.went' : 'today.done')) + '</button>';
  if (tk.due <= day && tk.kind !== 'appt') h += '<button class="btn ghost" data-act="snooze" data-id="' + esc(tk.id) + '">' + esc(t('today.notToday')) + '</button>';
  if (!(tk.kind === 'appt' && tk.due < day)) h += '<button class="btn ghost" data-act="calpick" data-id="' + esc(tk.id) + '" aria-expanded="false">' + esc(t('today.calendar')) + '</button>';
  if (tk.kind === 'appt' && tk.due <= day) h += '<button class="btn ghost" data-act="apptmissed" data-id="' + esc(tk.id) + '">' + esc(t('appt.didntGo')) + '</button>';
  h += '</div></article>';
  return h;
}

function renderToday() {
  const day = today();
  const pl = plan(app.state, day);
  let h = '';
  const n = pl.next;
  if (!n) h += '<div class="card next"><h2>' + esc(t('today.next')) + '</h2><p class="note">' + esc(t('today.nothing')) + '</p></div>';
  else if (n.type === 'task') h += taskCard(n.task, day, true);
  else if (n.type === 'start') {
    h += '<div class="card next"><h2>' + esc(t('today.next')) + '</h2><p class="note">' + esc(t('today.start')) + '</p><div class="row"><a class="btn big" href="#find">' + esc(t('today.startBtn')) + '</a></div></div>';
  } else if (n.type === 'step') {
    h += '<div class="card next"><h2>' + esc(t('today.next')) + '</h2><div class="meta">' + esc(t('stage.' + n.stage)) + '</div><p class="note">' + esc(t('step.' + n.step)) + '</p><div class="row">' +
      '<button class="btn" data-act="stepdone" data-id="' + n.step + '">' + esc(t('today.done')) + '</button>' +
      '<a class="btn ghost" href="#steps">' + esc(t('today.openSteps')) + '</a></div></div>';
  }
  if (pl.also.length) {
    h += '<h2 class="grp">' + esc(t('today.alsoDue')) + '</h2><div class="list">' + pl.also.map((tk) => taskCard(tk, day)).join('') + '</div>';
  }
  const missed = missedAppointments(app.state, day);
  if (missed.length) {
    h += '<h2 class="grp">' + esc(t('appt.missedTitle')) + '</h2><div class="list">' + missed.map((tk) => taskCard(tk, day)).join('') + '</div>';
  }
  const appts = upcomingAppointments(app.state, day);
  if (appts.length) {
    h += '<h2 class="grp">' + esc(t('appt.upcoming')) + '</h2><div class="list">' + appts.map((tk) => taskCard(tk, day)).join('') + '</div>';
  }
  const later = pl.upcoming.filter((tk) => tk.kind !== 'appt');
  if (later.length) {
    h += '<details><summary>' + esc(t('today.upcoming')) + ' <span class="muted">(' + later.length + ')</span></summary><div class="list">' +
      later.map((tk) => taskCard(tk, day)).join('') + '</div></details>';
  }
  const anyOpen = app.state.tasks.some((tk) => !tk.done);
  // Chrome etc. on iPhone can't add to Apple Calendar, so there is no bulk file option there.
  if (anyOpen && !isIosOtherBrowser()) h += '<div class="row"><button class="btn ghost" data-act="icsall">' + esc(t('today.calendarAll')) + '</button></div>';
  h += '<p class="note muted small">' + esc(t('today.reminderNote')) + '</p>';
  $('v-today').innerHTML = h;
}

/* ---------- Find ---------- */
function renderFind() {
  const pr = app.state.profile;
  let h = '<div class="card filtercard"><fieldset><legend>' + esc(t('where.title')) + '</legend><div class="choices">' +
    radio('country', 'US', pr.country, t('country.US')) + radio('country', 'CA', pr.country, t('country.CA')) + '</div></fieldset>';
  if (pr.country) {
    const regs = app.index.bundle ? [...app.index.regions.values()] : [];
    regs.sort((a, b) => pick(a.name).localeCompare(pick(b.name), getLang()));
    // Until a state or province is picked, nothing is listed, so the select is highlighted and says so.
    const need = !pr.region;
    h += '<label class="f' + (need ? ' needpick' : '') + '" for="region">' + esc(t('where.region.' + pr.country)) +
      '<select id="region"' + (need ? ' aria-describedby="region-hint"' : '') + '><option value="">' + esc(t('where.choose')) + '</option>' +
      regs.map((r) => '<option value="' + esc(r.code) + '"' + (r.code === pr.region ? ' selected' : '') + '>' + esc(pick(r.name)) + '</option>').join('') + '</select></label>';
    h += '<p class="hint pickhint" id="region-hint"' + (need ? '' : ' hidden') + '>' + esc(t('find.pickRegionHint.' + pr.country)) + '</p>';
  }
  h += '</div>';
  h += '<div class="card filtercard"><fieldset><legend>' + esc(t('need.title')) + '</legend><div class="choices">' +
    ['both', 'sud', 'mh', 'any'].map((v) => radio('need', v, pr.need, t('need.' + v))).join('') + '</div>' +
    (pr.need === 'both' ? '<p class="hint">' + esc(t('need.bothHint')) + '</p>' : '') + '</fieldset>';
  h += '<fieldset><legend>' + esc(t('aud.title')) + '</legend><div class="choices">' +
    ['any', 'women', 'men', 'lgbtq'].map((v) => radio('audience', v, pr.audience, t('aud.' + v))).join('') +
    '<label><input type="checkbox" id="youth"' + (pr.youth ? ' checked' : '') + '> ' + esc(t('aud.youth')) + '</label></div>' +
    '<p class="hint">' + esc(t('aud.youthHint')) + '</p></fieldset>';
  h += '<input type="search" id="q" placeholder="' + esc(t('find.search')) + '" aria-label="' + esc(t('find.search')) + '" value="' + esc(app.q) + '"></div>';
  h += '<div id="results"></div>';
  h += moreCard();
  h += '<h2 class="grp">' + esc(t('find.customTitle')) + '</h2><div class="card"><p class="note">' + esc(t('find.customHint')) + '</p><div class="two">' +
    ['name', 'city', 'main', 'intake'].map((k) => '<label class="f" for="c-' + k + '">' + esc(t('find.custom' + k[0].toUpperCase() + k.slice(1))) +
      '<input type="' + (k === 'main' || k === 'intake' ? 'tel' : 'text') + '" id="c-' + k + '" autocomplete="off"></label>').join('') +
    '</div><div class="row"><button class="btn" data-act="addcustom">' + esc(t('find.customAdd')) + '</button><span class="muted" id="c-msg" role="status"></span></div></div>';
  $('v-find').innerHTML = h;
  renderResults();
}

/** Re-render Find without losing what was typed in the "add a program of your own" form. */
function rerenderFind() {
  const keep = ['c-name', 'c-city', 'c-main', 'c-intake'].map((k) => [k, $(k) ? $(k).value : '']);
  renderFind();
  keep.forEach(([k, v]) => { if ($(k)) $(k).value = v; });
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
  if (!pr.country) { el.innerHTML = '<div class="empty">' + esc(t('find.pickCountry')) + '</div>'; return; }
  if (!app.index.bundle) { el.innerHTML = '<div class="empty">' + esc(app.dataLoading ? t('app.loading') : t('app.dataError')) + '</div>'; return; }
  if (!pr.region) {
    el.innerHTML = '<div class="empty">' + esc(t('find.pickRegion.' + pr.country)) +
      '<div class="row"><button class="btn" data-act="pickregion">' + esc(t('find.pickRegionBtn.' + pr.country)) + '</button></div></div>';
    return;
  }
  const rows = filterPrograms(app.index.bundle.programs, { region: pr.region, need: pr.need, audience: pr.audience, youth: pr.youth, q: app.q });
  let h = '<h2 class="grp">' + esc(regionName(pr.region)) + ' <span class="muted small">' + esc(t('find.results', { n: rows.length })) + '</span></h2>';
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
    if (p.flag) h += '<span class="flag">' + esc(pick(p.flag)) + '</span>';
    if (p.note) h += '<p class="note">' + esc(pick(p.note)) + '</p>';
    h += contactsHtml(p.contacts);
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
    h += '<article class="card" id="mp-' + esc(cssId(id)) + '"><div class="head"><div><h3>' + esc(p ? p.name : t('mine.savedProgram')) + '</h3><div class="meta">' + esc(p && p.locality || '') +
      (p && p.region ? ' · ' + esc(regionName(p.region)) : '') + '</div></div>' + statusPill(id) + '</div>';
    if (p && p.status && p.status !== 'active') h += '<span class="flag">' + esc(t('find.closed')) + '</span>';
    if (p && p.address) h += '<div class="meta addr">' + esc(programAddress(id)) + '</div>' + addressFlagHtml(id);
    if (p) h += contactsHtml(p.contacts, { compact: true });
    // After "I didn't go": a kind word and an easy way to set a new time
    const resched = app.reschedule && app.reschedule.id === id ? app.reschedule : null;
    if (resched) {
      const ph = firstPhone(p);
      h += '<div class="card appt-card just" id="resched-' + esc(cssId(id)) + '" tabindex="-1"><p class="saved-note"><b>' + esc(t('appt.missedOk')) + '</b> ' + esc(t('appt.missedHelp')) + '</p>' +
        '<div class="row">' + (ph ? '<a class="btn" href="tel:' + esc(telHref(ph.value)) + '">' + esc(t('contact.call')) + ' ' + esc(phoneDisplay(ph.value)) + '</a>' : '') +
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
          '<div class="row">' + (tk.due <= day ? '<button class="btn" data-act="taskdone" data-id="' + esc(tk.id) + '">' + esc(t('appt.went')) + '</button>' : '') +
          (tk.due >= day ? '<button class="btn' + (just ? '' : ' ghost') + '" data-act="calpick" data-id="' + esc(tk.id) + '" aria-expanded="false">' + esc(t('today.calendar')) + '</button>' : '') +
          (just ? '<a class="btn ghost" href="#today">' + esc(t('appt.seeToday')) + '</a>' : '') +
          (tk.due <= day ? '<button class="btn ghost" data-act="apptmissed" data-id="' + esc(tk.id) + '">' + esc(t('appt.didntGo')) + '</button>' : '') +
          (tk.due >= day ? '<button class="linkbtn" data-act="taskdel" data-id="' + esc(tk.id) + '">' + esc(t('common.delete')) + '</button>' : '') + '</div></div>';
      });
      h += '</div>';
    }
    // Call logging
    h += '<div class="row"><button class="btn" data-act="logcall" data-id="' + esc(id) + '" aria-expanded="' + (app.outcomeOpen === id) + '">' + esc(t('mine.logCall')) + '</button></div>';
    if (app.outcomeOpen === id) {
      h += '<fieldset class="card"><legend>' + esc(t('mine.whatHappened')) + '</legend><div class="outcomes">' +
        Object.keys(OUTCOMES).map((o) => '<button class="btn ghost" data-act="outcome" data-o="' + o + '" data-id="' + esc(id) + '">' + esc(t('outcome.' + o)) + '</button>').join('') + '</div></fieldset>';
    }
    if (app.proposal && app.proposal.id === id) {
      h += '<div class="card"><label class="f" for="pf-date">' + esc(t('mine.followUp')) + '<input type="date" id="pf-date" value="' + esc(app.proposal.due) + '" min="' + day + '"></label>' +
        (app.proposal.repeat ? '<p class="hint">' + esc(t('mine.repeatWeekly', { n: app.proposal.repeat.everyDays })) + '</p>' : '') +
        '<div class="row"><button class="btn" data-act="propok">' + esc(t('mine.followUpAdd')) + '</button><button class="btn ghost" data-act="propskip">' + esc(t('mine.followUpSkip')) + '</button></div></div>';
    }
    // Tasks
    const tasks = app.state.tasks.filter((tk) => tk.myProgramId === id && !tk.done && tk.kind !== 'appt').sort((a, b) => (a.due < b.due ? -1 : 1));
    h += '<h3 class="grp">' + esc(t('mine.tasks')) + '</h3>';
    if (tasks.length) {
      h += '<ul class="tasks">' + tasks.map((tk) => '<li><div>' + esc(taskTitle(tk)) + '<div class="meta">' + dueLabel(tk.due, day) + '</div></div><div class="row">' +
        '<button class="btn ghost" data-act="taskdone" data-id="' + esc(tk.id) + '">' + esc(t('today.done')) + '</button>' +
        '<button class="btn ghost" data-act="calpick" data-id="' + esc(tk.id) + '" aria-expanded="false" aria-label="' + esc(t('today.calendar')) + '">📅</button>' +
        '<button class="linkbtn" data-act="taskdel" data-id="' + esc(tk.id) + '">' + esc(t('common.delete')) + '</button></div></li>').join('') + '</ul>';
    }
    h += '<div class="two"><label class="f">' + esc(t('mine.taskTitle')) + '<input type="text" data-newtask-title="' + esc(id) + '" autocomplete="off"></label>' +
      '<label class="f">' + esc(t('mine.taskDue')) + '<input type="date" data-newtask-due="' + esc(id) + '" value="' + addDays(day, 1) + '"></label></div>' +
      '<div class="row"><button class="btn ghost" data-act="addtask" data-id="' + esc(id) + '">' + esc(t('mine.addTask')) + '</button></div>';
    h += '<details' + (resched || (mp.status === 'intake' && !appts.some((tk) => tk.due >= day)) ? ' open' : '') + '><summary>' + esc(t(resched ? 'appt.newTime' : 'appt.add')) + '</summary><div class="two">' +
      '<label class="f">' + esc(t('appt.kind')) + '<select data-appt="kind" data-id="' + esc(id) + '">' +
      ['intake', 'assessment', 'other'].map((k) => '<option value="' + k + '"' + (resched && resched.kind === k ? ' selected' : '') + '>' + esc(t('appt.kind.' + k)) + '</option>').join('') + '</select></label>' +
      '<label class="f">' + esc(t('appt.date')) + '<input type="date" data-appt="date" data-id="' + esc(id) + '" min="' + day + '"></label>' +
      '<label class="f">' + esc(t('appt.time')) + '<input type="time" data-appt="time" data-id="' + esc(id) + '"></label>' +
      '<label class="f">' + esc(t('appt.place')) + '<input type="text" data-appt="place" data-id="' + esc(id) + '" value="' + esc(programAddress(id)) + '" autocomplete="off"></label></div>' +
      '<label class="f">' + esc(t('appt.note')) + '<input type="text" data-appt="note" data-id="' + esc(id) + '" autocomplete="off" placeholder="' + esc(t('appt.notePh')) + '"></label>' +
      '<div class="row"><button class="btn" data-act="addappt" data-id="' + esc(id) + '">' + esc(t('appt.save')) + '</button><span class="due" data-appt-msg="' + esc(id) + '" role="status"></span></div></details>';
    // Fields
    h += '<div class="two">';
    h += '<label class="f">' + esc(t('mine.status')) + '<select data-f="status" data-id="' + esc(id) + '">' +
      STATUSES.map((s) => '<option value="' + s[0] + '"' + (s[0] === (mp.status || 'new') ? ' selected' : '') + '>' + esc(t('status.' + s[0])) + '</option>').join('') + '</select></label>';
    h += '<label class="f">' + esc(t('mine.contact')) + '<input type="text" data-f="contact" data-id="' + esc(id) + '" value="' + e(mp.contact) + '" autocomplete="off"></label>';
    h += '<label class="f">' + esc(t('mine.wait')) + '<input type="text" data-f="quotedWait" data-id="' + esc(id) + '" value="' + e(mp.quotedWait) + '" autocomplete="off"></label>';
    h += '<label class="f">' + esc(t('mine.checkin')) + '<input type="text" data-f="checkInRule" data-id="' + esc(id) + '" value="' + e(mp.checkInRule) + '" placeholder="' + esc(t('mine.checkinPh')) + '" autocomplete="off"></label>';
    h += '</div>';
    h += '<label class="f">' + esc(t('mine.notes')) + '<textarea data-f="notes" data-id="' + esc(id) + '">' + e(mp.notes) + '</textarea></label>';
    // Questions
    const done = ASK.filter((a) => mp.questions && mp.questions[a]).length;
    // An unconfirmed address puts its question first (a stable order, ticked or not). Older saved programs
    // that answered the first seven questions should not pop open just because "address" was added.
    const core = ASK.filter((a) => a !== 'address');
    const coreDone = core.filter((a) => mp.questions && mp.questions[a]).length;
    const asks = addressUnconfirmed(id) ? ['address'].concat(core) : ASK;
    h += '<details' + ((coreDone > 0 && coreDone < core.length) || addressNeedsConfirm(id) ? ' open' : '') + '><summary>' + esc(t('mine.questions')) + ' <span class="muted">' + esc(t('mine.answered', { n: done, total: ASK.length })) + '</span></summary><ul class="checks">' +
      asks.map((a) => '<li><label><input type="checkbox" data-ck="' + a + '" data-id="' + esc(id) + '"' + (mp.questions && mp.questions[a] ? ' checked' : '') + '><span>' + esc(t('ask.' + a)) + '</span></label></li>').join('') + '</ul></details>';
    // Calls
    const calls = app.state.calls.filter((c) => c.myProgramId === id).sort((a, b) => (a.at < b.at ? 1 : -1));
    h += '<details><summary>' + esc(t('mine.calls')) + ' <span class="muted">(' + calls.length + ')</span></summary>' +
      (calls.length ? '<ul class="tasks">' + calls.map((c) => '<li><span>' + esc(niceDate(c.at, getLang())) + '</span><span>' + esc(c.outcome ? t('outcome.' + c.outcome) : '') + '</span></li>').join('') + '</ul>' : '<p class="note muted">' + esc(t('mine.noCalls')) + '</p>') + '</details>';
    h += '<div class="row"><button class="btn danger" data-act="remove" data-id="' + esc(id) + '">' + esc(t('mine.remove')) + '</button></div></article>';
  });
  $('v-mylist').innerHTML = h + '</div>';
  app.justSavedAppt = null; // the confirmation shows once, right after saving
}
function cssId(id) { return id.replace(/[^a-zA-Z0-9_-]/g, '_'); }

/* ---------- Steps ---------- */
function renderSteps() {
  let h = '<p class="lead">' + esc(t('steps.lead')) + '</p>';
  STAGES.forEach((st, i) => {
    h += '<h2 class="grp">' + (i + 1) + '. ' + esc(t('stage.' + st.id)) + '</h2><div class="card"><ul class="checks">';
    st.steps.forEach((s) => {
      const v = app.state.steps[s];
      const checked = stepDone(app.state, s) && v !== 'skipped';
      h += '<li class="' + (v === 'skipped' ? 'skipped' : '') + '"><label><input type="checkbox" data-step="' + s + '"' + (checked ? ' checked' : '') + '><span>' + esc(t('step.' + s)) + '</span></label>' +
        '<button class="linkbtn" data-act="stepskip" data-id="' + s + '" aria-pressed="' + (v === 'skipped') + '">' + esc(t('steps.skip')) + '</button></li>';
    });
    h += '</ul></div>';
    if (st.id === 'ready') h += papersHtml();
  });
  $('v-steps').innerHTML = h;
}

function papersHtml() {
  const ps = app.state.papers || [];
  let h = '<div class="card" id="papers"><h3>' + esc(t('paper.title')) + '</h3><p class="note muted">' + esc(t('paper.lead')) + '</p><ul class="checks papers">';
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
  return '<div class="tel"><div><b>' + esc(pick(l.name)) + '</b>' + (desc ? '<div class="meta">' + esc(desc) + '</div>' : '') +
    (hours ? '<div class="meta">' + esc(hours) + '</div>' : '') + '</div></div>' + contactsHtml(l.contacts);
}
function renderCrisis() {
  const pr = app.state.profile;
  let h = '<p class="lead">' + esc(t('crisis.lead')) + '</p>';
  const lines = app.index.bundle ? app.index.bundle.crisisLines : FALLBACK_LINES;
  const g = groupCrisisLines(lines, pr.region, pr.audience, pr.youth);
  const block = (title, arr) => (arr.length ? '<h2 class="grp">' + esc(title) + '</h2><div class="card">' + arr.map(lineHtml).join('') + '</div>' : '');
  h += block(t('crisis.national'), g.national);
  h += block(t('crisis.forYou'), g.forYou);
  if (pr.region) {
    h += block(t('crisis.local') + ': ' + regionName(pr.region), g.local);
    const r = app.index.regions.get(pr.region);
    const u = r && safeUrl(r.directoryUrl);
    if (u) h += '<div class="card"><a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(t('crisis.directory')) + '</a></div>';
  } else h += '<p class="note muted">' + esc(t('crisis.pickRegion')) + ' <a href="#find">' + esc(t('nav.find')) + '</a></p>';
  $('v-crisis').innerHTML = h;
}

/* ---------- Settings ---------- */
function renderSettings() {
  const pr = app.state.profile;
  let h = '<p class="lead">' + esc(t('set.lead')) + '</p>';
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

/* ---------- routing and i18n ---------- */
function applyStatic() {
  document.documentElement.lang = getLang();
  document.title = t('app.title');
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.getAttribute('data-i18n')); });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { const l = t(el.getAttribute('data-i18n-aria')); el.setAttribute('aria-label', l); });
  $('lang').innerHTML = LANGS.map((l) => '<option value="' + l.code + '"' + (l.code === getLang() ? ' selected' : '') + ' lang="' + l.code + '">' + esc(l.label) + '</option>').join('');
  renderDataWarn();
}

function render() {
  renderedDay = today();
  const v = app.view;
  document.body.dataset.view = v;
  VIEWS.forEach((x) => { $('v-' + x).hidden = x !== v; });
  document.querySelectorAll('nav a').forEach((a) => { if (a.getAttribute('data-v') === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  ({ today: renderToday, find: rerenderFind, mylist: renderMine, steps: renderSteps, crisis: renderCrisis, settings: renderSettings })[v]();
  renderSum();
  // The section bar scrolls sideways on phones: keep the current section in view.
  // Only the bar scrolls (sideways); the page itself never moves.
  const bar = $('nav'), cur = bar && bar.querySelector('a[aria-current="page"]');
  if (cur) {
    const pad = 16, left = cur.offsetLeft - bar.offsetLeft, right = left + cur.offsetWidth;
    if (left - pad < bar.scrollLeft) bar.scrollLeft = left - pad;
    else if (right + pad > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right + pad - bar.clientWidth;
  }
}

function route() {
  app.reschedule = null; // the reschedule note is for right after "I couldn't make it"
  const h = location.hash.replace('#', '');
  app.view = VIEWS.includes(h) ? h : 'today';
  render();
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
  const gNote = esc(t(app.state.profile.discreet ? 'cal.googleNote' : 'cal.googleNoteFull'));
  // A plain link, so nothing leaves the device until this tap. noopener: the Google tab gets no handle back to this page.
  // Apple Calendar is offered only on Apple devices; elsewhere the same on-device file is a smaller "Other calendar" option.
  box.innerHTML = isIosOtherBrowser()
    // Chrome etc. on iPhone can't add to Apple Calendar: say so plainly instead of a download that goes nowhere.
    ? '<div class="row">' + gLink + '</div><p class="hint"><b>' + esc(t('cal.iosOtherTitle')) + '</b> ' + esc(t('cal.iosOther')) + '</p><p class="hint">' + gNote + '</p>'
    : isAppleDevice()
    ? '<div class="row"><button class="btn ghost" data-act="ics" data-id="' + esc(id) + '">' + esc(t('cal.apple')) + '</button>' + gLink + '</div>' +
      '<p class="hint">' + esc(t('cal.appleNote')) + ' ' + gNote + '</p>'
    : '<div class="row">' + gLink + '<button class="linkbtn" data-act="ics" data-id="' + esc(id) + '">' + esc(t('cal.other')) + '</button></div>' +
      '<p class="hint">' + gNote + ' ' + esc(t('cal.otherNote')) + '</p>';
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
  if (act === 'undo') { if (app.undo) { const u = app.undo; app.undo = null; u(); $('toast').classList.remove('on'); } return; }
  if (act === 'more') { app.limit += 25; renderResults(); return; }
  if (act === 'pickregion') {
    const r = $('region'); if (!r) return;
    r.scrollIntoView({ block: 'center' }); r.focus();
    try { if (r.showPicker) r.showPicker(); } catch { /* not allowed here: focus is enough */ }
    return;
  }
  if (act === 'clearfilters') {
    app.state.profile.need = 'any'; app.q = ''; app.limit = 25;
    save(); rerenderFind(); return;
  }
  if (act === 'add') { S.addProgram(st, id); save(false); renderResults(); }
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
    const sug = S.logCall(st, id, b.getAttribute('data-o'));
    app.outcomeOpen = '';
    app.proposal = sug ? { id, ...sug } : null;
    save(false); renderMine();
    const f = $('pf-date'); if (f) f.focus();
  } else if (act === 'propok' && app.proposal) {
    const due = ($('pf-date') && $('pf-date').value) || app.proposal.due;
    S.addTask(st, { kind: app.proposal.kind, myProgramId: app.proposal.id, due, ...(app.proposal.repeat ? { repeat: app.proposal.repeat } : {}) });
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
    S.addPaper(st, el.value.trim()); save(); renderSteps();
  }
  else if (act === 'calpick') toggleCalPick(b, id);
  else if (act === 'ics') { const tk = st.tasks.find((x) => x.id === id); if (tk) icsFor([tk]); }
  else if (act === 'icsall') { icsFor(st.tasks.filter((x) => !x.done && x.due >= today())); }
  else if (act === 'stepdone') { const u = snapshot(); st.steps[id] = 'done'; save(); render(); toast(t('common.saved'), u); }
  else if (act === 'stepskip') { st.steps[id] = st.steps[id] === 'skipped' ? '' : 'skipped'; if (!st.steps[id]) delete st.steps[id]; save(); renderSteps(); }
  else if (act === 'remove') {
    if (b.getAttribute('data-armed')) { S.removeProgram(st, id); if (app.reschedule && app.reschedule.id === id) app.reschedule = null; save(); renderMine(); }
    else { b.setAttribute('data-armed', '1'); b.textContent = t('mine.removeConfirm'); }
  } else if (act === 'protoimport') {
    try {
      const n = S.importPrototype(st, JSON.parse(localStorage.getItem(PROTO_KEY)));
      if (app.index.bundle) S.migrateAliases(st, (x) => resolveId(app.index, x));
      save(); renderSettings(); toast(t('set.protoDone', { n }));
    } catch { toast(t('set.restoreBad')); }
  } else if (act === 'backup') {
    const blob = new Blob([JSON.stringify({ app: 'treatment-help', ...st }, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'backup-' + isoDate() + '.json'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } else if (act === 'wipe') {
    if (b.getAttribute('data-armed')) {
      await db.clearAll();
      dropIcsCache();
      try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); } catch { /* ignore */ }
      const lang = st.profile.lang;
      app.state = S.emptyState(); app.state.profile.lang = lang;
      app.index = indexBundle(null); app.dataCountry = '';
      updateBadge(); render(); applyStatic();
      const w = $('wipe'); if (w) w.textContent = t('set.erased');
    } else { b.setAttribute('data-armed', '1'); b.textContent = t('set.eraseConfirm'); }
  }
});

document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.id === 'q') {
    app.q = el.value; app.limit = 25;
    clearTimeout(app.qTimer); app.qTimer = setTimeout(renderResults, 200);
    return;
  }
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
  if (el.id === 'lang') { pr.lang = el.value; setLang(el.value); save(); applyStatic(); render(); return; }
  if (el.name === 'country') {
    pr.country = el.value; pr.region = ''; setCountry(pr.country);
    app.index = indexBundle(null); app.dataCountry = '';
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
  if (el.id === 'region') { pr.region = el.value; app.limit = 25; save(); markRegionPick(); renderResults(); return; }
  if (el.name === 'need') { pr.need = el.value; app.limit = 25; save(); rerenderFind(); return; }
  if (el.name === 'audience') { pr.audience = el.value; app.limit = 25; save(); renderResults(); return; }
  if (el.id === 'youth') { pr.youth = el.checked; app.limit = 25; save(); renderResults(); return; }
  if (el.id === 'discreet') { pr.discreet = el.checked; save(false); return; }
  if (el.getAttribute('data-appt') === 'date') {
    const m = document.querySelector('[data-appt-msg="' + CSS.escape(el.getAttribute('data-id')) + '"]'); if (m) m.textContent = '';
  }
  if (el.getAttribute('data-paper') === 'have') {
    const pp = app.state.papers.find((x) => x.id === el.getAttribute('data-id')); if (pp) { pp.have = el.value; save(false); }
    return;
  }
  if (el.getAttribute('data-step')) {
    const s = el.getAttribute('data-step');
    if (el.checked) app.state.steps[s] = 'done'; else delete app.state.steps[s];
    save(); return;
  }
  const id = el.getAttribute('data-id');
  if (el.getAttribute('data-ck')) {
    const mp = app.state.myPrograms[id]; mp.questions = mp.questions || {};
    const ck = el.getAttribute('data-ck');
    mp.questions[ck] = el.checked; save();
    // Confirming a flagged address hides the "needs confirming" labels in place (no re-render)
    if (ck === 'address') document.querySelectorAll('.addr-flag[data-addr-for="' + CSS.escape(id) + '"]').forEach((f) => { f.hidden = el.checked; });
    return;
  }
  if (el.getAttribute('data-f') === 'status') { S.setStatus(app.state, id, el.value); app.mineFilter = null; if (app.reschedule && app.reschedule.id === id) app.reschedule = null; save(false); renderMine(); return; }
  if (el.id === 'restore' && el.files && el.files[0]) {
    const msg = $('bk-msg');
    try {
      const p = JSON.parse(await el.files[0].text());
      if (S.isPrototypeBackup(p)) { const n = S.importPrototype(app.state, p); msg.textContent = t('set.protoDone', { n }); }
      else if (p && p.v === S.SCHEMA && p.myPrograms) { app.state = S.normalize(p, { restore: true }); msg.textContent = t('set.restored'); }
      else throw new Error('bad');
      setLang(app.state.profile.lang || getLang()); setCountry(app.state.profile.country);
      if (app.index.bundle) S.migrateAliases(app.state, (x) => resolveId(app.index, x));
      save(); applyStatic(); ensureData();
    } catch { msg.textContent = t('set.restoreBad'); }
    el.value = '';
  }
});

window.addEventListener('hashchange', () => { app.mineFilter = null; route(); window.scrollTo(0, 0); });
// Dates and "next appointment" depend on the clock: refresh when the app comes back to the foreground.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  updateBadge();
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
  if (!VIEWS.includes(v)) return;
  ev.preventDefault();
  history.replaceState(null, '', '#' + v);
  app.mineFilter = a.getAttribute('data-filter') || null; // a header count shows only those programs
  if (a.hasAttribute('data-home')) { app.outcomeOpen = ''; app.proposal = null; } // Home also closes any call panel left open on My list
  route(); window.scrollTo(0, 0);
  const m = $('app'); if (m) m.focus({ preventScroll: true });
}, true);

$('exit').addEventListener('click', quickExit);
// Press Escape twice quickly to leave.
let lastEsc = 0;
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  const now = Date.now();
  if (now - lastEsc < 800) quickExit();
  lastEsc = now;
});

/* ---------- start ---------- */
async function start() {
  const saved = await db.get('state');
  if (saved) app.state = S.normalize(saved);
  const pr = app.state.profile;
  setLang(pr.lang || detectLang(navigator.languages || [navigator.language]));
  setCountry(pr.country);
  applyStatic();
  route();
  updateBadge();
  ensureData();
  clearIcsCache();
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}
start();
