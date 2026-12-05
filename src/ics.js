// Builds .ics calendar files on the device. Nothing is sent anywhere: the file is handed
// to the phone's own calendar app. Never use web calendar links, which put event text in a URL.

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

export function downloadIcs(text, filename = 'reminder.ics') {
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
