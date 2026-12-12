// Pure parts of the report Worker, kept out of its main module so they can be tested
// (Workers treat a main module's named exports as entrypoints).

export const KINDS = { problem: 'Problem', suggestion: 'Suggestion' };
export const LIMITS = { minText: 10, maxText: 4000, maxBody: 32768, maxLinks: 3, maxVersion: 40, maxTitle: 200 };
const LANGS = ['en', 'fr', 'es', 'zh-Hans'];

/** Checks the parsed body. Returns { ok: true, report } or { ok: false, code }. Pure, so it can be tested. */
export function checkReport(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'bad' };
  // Honeypot: a field people never see. Anything in it means a bot filled the form.
  if (body.website) return { ok: false, code: 'spam' };
  if (!Object.hasOwn(KINDS, body.kind)) return { ok: false, code: 'bad' };
  if (typeof body.text !== 'string') return { ok: false, code: 'bad' };
  // Drop control characters except tab and newline, and invisible direction and zero-width marks
  // that could make the public issue read differently from what was sent.
  // ZWJ and ZWNJ stay: joined emoji and some scripts (Persian, Hindi) need them. Normalize line endings.
  const text = body.text.replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim();
  if (text.length < LIMITS.minText) return { ok: false, code: 'short' };
  if (text.length > LIMITS.maxText) return { ok: false, code: 'long' };
  // Each address counts once (https://www.x.org is one link). Too many is likely spam, but a person
  // could do it too, so say so rather than drop it quietly.
  if ((text.match(/https?:\/\/(?:www\.)?|(?<![\/\w.])www\./gi) || []).length > LIMITS.maxLinks) return { ok: false, code: 'links' };
  const version = typeof body.version === 'string' && /^[\w.+-]{1,40}$/.test(body.version) ? body.version : 'unknown';
  const lang = LANGS.includes(body.lang) ? body.lang : 'unknown';
  return { ok: true, report: { kind: body.kind, text, version, lang } };
}

/** A fence longer than any run of backticks in the text, so the text can't close it. */
function fence(text) {
  const longest = Math.max(2, ...(text.match(/`+/g) || []).map((r) => r.length));
  return '`'.repeat(longest + 1);
}

/** The issue title and body. The text goes in a code block: no @mentions, links, images or formatting run. */
export function buildIssue(report, labels = []) {
  const first = (report.text.split('\n').find((l) => l.trim()) || '').trim();
  // By visible character, so an emoji (with skin tone, flag or joined) is never cut in half.
  const chars = typeof Intl !== 'undefined' && Intl.Segmenter
    ? Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(first), (x) => x.segment)
    : Array.from(first);
  const short = chars.length > 60 ? chars.slice(0, 60).join('').trimEnd() + '…' : first;
  // Titles are plain text on GitHub, but @names there still notify: break them.
  let title = (KINDS[report.kind] + ' from the app: ' + short).replace(/@/g, '@\u200b');
  // GitHub refuses titles over 256 code units: cap the final title, prefix and @ breaks included.
  if (title.length > LIMITS.maxTitle) title = title.slice(0, LIMITS.maxTitle - 1).replace(/[\ud800-\udbff]$/, '') + '…';
  const f = fence(report.text);
  const body = [
    'Sent from the in-app form. The sender is anonymous and can\'t be replied to.',
    '',
    '| Kind | App version | Language |',
    '|---|---|---|',
    '| ' + KINDS[report.kind] + ' | `' + report.version + '` | `' + report.lang + '` |',
    '',
    f + 'text',
    report.text,
    f,
  ].join('\n');
  return { title, body, labels };
}

