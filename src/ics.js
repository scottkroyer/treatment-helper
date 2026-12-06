// Builds .ics calendar files on the device. Nothing is sent anywhere: the file is handed
// to the phone's own calendar app (Apple Calendar on iPhone, or any other calendar app).
// googleCalendarUrl is the one exception: it builds a link that sends the event's text to Google,
// so the app only offers it behind an explicit tap, with a note saying so.

function escText(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// RFC 5545: lines longer than 75 octets are folded with CRLF + space.
function fold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = [];
  let cur = '';
  let curLen = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (curLen + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; curLen = 0; }
    cur += ch; curLen += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function ymd(iso) { return iso.slice(0, 10).replace(/-/g, ''); }
function nextDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + 1));
  return x.toISOString().slice(0, 10).replace(/-/g, '');
}
function stamp(now) { return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }

/**
 * events: [{uid, date: 'YYYY-MM-DD', title, description?}]
 * Date-only events get an alarm at 9 a.m. on the day ([Guess] default from the design doc).
 */
export function buildIcs(events, now = new Date()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Treatment Help//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  events.forEach((e) => {
    lines.push('BEGIN:VEVENT', 'UID:' + e.uid + '@treatment-help.invalid', 'DTSTAMP:' + stamp(now));
    if (e.time) {
      // Floating local time (no time zone): the phone's calendar reads it as local wall-clock time.
      const hm = e.time.replace(':', '').padEnd(4, '0').slice(0, 4);
      const [h, m] = [Number(hm.slice(0, 2)), Number(hm.slice(2))];
      const end = new Date(Date.UTC(2000, 0, 1, h + 1, m));
      const endHm = String(end.getUTCHours()).padStart(2, '0') + String(end.getUTCMinutes()).padStart(2, '0');
      const endDate = h === 23 ? nextDay(e.date) : ymd(e.date);
      lines.push('DTSTART:' + ymd(e.date) + 'T' + hm + '00', 'DTEND:' + endDate + 'T' + endHm + '00', 'SUMMARY:' + escText(e.title));
    } else {
      lines.push('DTSTART;VALUE=DATE:' + ymd(e.date), 'DTEND;VALUE=DATE:' + nextDay(e.date), 'SUMMARY:' + escText(e.title), 'TRANSP:TRANSPARENT');
    }
    if (e.location) lines.push('LOCATION:' + escText(e.location));
    if (e.description) lines.push('DESCRIPTION:' + escText(e.description));
    // [Guess] defaults from the design doc: 1 hour before a timed appointment, 9 a.m. on the day otherwise.
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + escText(e.title), 'TRIGGER;RELATED=START:' + (e.time ? '-PT1H' : 'PT9H'), 'END:VALARM', 'END:VEVENT');
  });
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/**
 * iPhone/iPad Safari (iPadOS reports itself as a Mac with touch). Other iOS browsers (Chrome, Firefox,
 * Edge) and desktop/Android browsers get a plain download instead.
 */
export function isIosSafari() {
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  // Not the installed Home Screen app: it has no Back button if Safari showed the file as a page.
  const standalone = navigator.standalone === true || (self.matchMedia && matchMedia('(display-mode: standalone)').matches);
  return ios && !standalone && /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|Ddg\//.test(ua);
}

/**
 * Chrome, Firefox, Edge, the Google app and other in-app browsers on iPhone/iPad. They can't hand a
 * calendar file to Apple Calendar at all (the file only lands in Files, which can't import it).
 */
export function isIosOtherBrowser() {
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  // The installed Home Screen app has no "Safari/" token but is Safari; it gets the file download.
  const standalone = navigator.standalone === true || (self.matchMedia && matchMedia('(display-mode: standalone)').matches);
  return ios && !standalone && (/CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|Ddg\//.test(ua) || !/Safari\//.test(ua));
}

/**
 * Hand a calendar file to the phone's calendar. On iPhone/iPad Safari with this app's service worker
 * running, the file is served from a same-origin URL as text/calendar, which Safari opens as an
 * "Add to Calendar" sheet in one tap. The URL holds only a random id; the event text stays in this
 * browser's cache, is never served after 10 minutes, and is removed the next time the app opens. Everywhere else (and if the worker can't serve it) it is a
 * plain download, started right away within the tap.
 */
export async function openIcs(text) {
  const sheet = isIosSafari() && navigator.serviceWorker && navigator.serviceWorker.controller && self.caches && crypto.randomUUID;
  if (!sheet) { downloadIcs(text); return 'download'; }
  const url = new URL('cal/' + crypto.randomUUID() + '.ics', location.href);
  try {
    const c = await caches.open(CAL_CACHE);
    await pruneIcs(c);
    await c.put(url.pathname, new Response(text, { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'X-Created': String(Date.now()) } }));
    // Only hand off if the running worker has the cal/ route (it marks its answer). An older worker
    // would send the navigation to the server, which has no such file.
    const probe = await fetch(url.href, { cache: 'no-store' });
    if (probe.ok && probe.headers.get('X-TH-Cal') === '1') {
      // assign, not replace: if Safari shows the file as a page, Back still returns to the app.
      location.assign(url.href);
      // The worker deletes the file once Safari opens it; this is a backup if the page stays.
      setTimeout(() => { c.delete(url.pathname).catch(() => {}); }, 60 * 1000);
      return 'sheet';
    }
  } catch { /* fall back to a download */ }
  // Not handed off: don't leave the file in the cache.
  try { await (await caches.open(CAL_CACHE)).delete(url.pathname); } catch { /* ignore */ }
  downloadIcs(text);
  return 'download';
}

/** Drop calendar files older than 10 minutes (never the one another tab or tap just made). */
async function pruneIcs(c) {
  const cutoff = Date.now() - CAL_TTL;
  for (const k of await c.keys()) {
    const r = await c.match(k);
    if (!r || Number(r.headers.get('X-Created') || 0) < cutoff) await c.delete(k);
  }
}
/** Remove old calendar files left from earlier visits. */
export function clearIcsCache() {
  try { if (self.caches) caches.open(CAL_CACHE).then(pruneIcs).catch(() => {}); } catch { /* ignore */ }
}
/** Leave quickly: drop every calendar file now, without waiting. */
export function dropIcsCache() {
  try { if (self.caches) caches.delete(CAL_CACHE); } catch { /* ignore */ }
  // The worker also holds the last opened file in memory for a minute; tell it to forget it.
  try { const w = navigator.serviceWorker && navigator.serviceWorker.controller; if (w) w.postMessage({ type: 'cal-clear' }); } catch { /* ignore */ }
}
// Must match CAL_CACHE and CAL_TTL in sw/sw.js.
const CAL_TTL = 10 * 60 * 1000;
const CAL_CACHE = 'th-cal';

export function downloadIcs(text, filename = 'reminder.ics') {
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * A Google Calendar "add event" link for one event ({date, time?, title, location?, details?}).
 * Times are left without a time zone, so Google reads them in the person's own calendar time zone.
 */
export function googleCalendarUrl(e) {
  let dates;
  if (e.time) {
    const hm = e.time.replace(':', '').padEnd(4, '0').slice(0, 4);
    const [h, m] = [Number(hm.slice(0, 2)), Number(hm.slice(2))];
    const end = new Date(Date.UTC(2000, 0, 1, h + 1, m));
    const endHm = String(end.getUTCHours()).padStart(2, '0') + String(end.getUTCMinutes()).padStart(2, '0');
    dates = ymd(e.date) + 'T' + hm + '00/' + (h === 23 ? nextDay(e.date) : ymd(e.date)) + 'T' + endHm + '00';
  } else dates = ymd(e.date) + '/' + nextDay(e.date);
  const q = new URLSearchParams({ action: 'TEMPLATE', text: e.title, dates });
  if (e.details) q.set('details', e.details); // never the person's own note: that stays in the .ics file
  if (e.location) q.set('location', e.location);
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}
