export const $ = (id) => document.getElementById(id);

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Local date as YYYY-MM-DD. */
export function isoDate(d = new Date()) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
export function today() { return isoDate(); }
export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDate(new Date(y, m - 1, d + n));
}
/** Short localized date, e.g. "Dec 5". */
export function niceDate(iso, lang) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(lang, { month: 'short', day: 'numeric' });
}

/** tel: / sms: href from E.164, a 10-digit NANP number, or a short code like 988. */
export function telHref(value) {
  const v = String(value).trim();
  if (v.startsWith('+')) return '+' + v.slice(1).replace(/\D/g, '');
  const d = v.replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return d;
}
/** Display form: +16512425540 -> 651-242-5540; short codes unchanged. */
export function phoneDisplay(value) {
  const d = String(value).replace(/\D/g, '');
  const n = d.length === 11 && d[0] === '1' ? d.slice(1) : d;
  if (n.length === 10) return n.slice(0, 3) + '-' + n.slice(3, 6) + '-' + n.slice(6);
  if (n.length === 7 && !String(value).startsWith('+')) return n.slice(0, 3) + '-' + n.slice(3); // e.g. BC 310-xxxx
  return String(value);
}

export function uid(prefix = '') {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return prefix + Date.now().toString(36) + a[0].toString(36) + a[1].toString(36).slice(0, 4);
}

/** Only allow http(s) links from the dataset into href attributes. */
export function safeUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch { return ''; }
}
