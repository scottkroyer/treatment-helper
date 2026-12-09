// Names of the languages a crisis line serves, in each UI language.
// The dataset can tag any BCP 47 code. Codes in NAMES get hand-checked names; Indigenous
// languages also show their own name (endonym), so a speaker recognizes it whatever the UI
// language. Any other code falls back to the browser's Intl.DisplayNames, then the code itself.

const NAMES = {
  en: { en: 'English', fr: 'anglais', es: 'inglés', 'zh-Hans': '英语' },
  fr: { en: 'French', fr: 'français', es: 'francés', 'zh-Hans': '法语' },
  es: { en: 'Spanish', fr: 'espagnol', es: 'español', 'zh-Hans': '西班牙语' },
  zh: { en: 'Chinese', fr: 'chinois', es: 'chino', 'zh-Hans': '中文' },
  cr: { en: 'Cree', fr: 'cri', es: 'cree', 'zh-Hans': '克里语' },
  oj: { en: 'Ojibwe', fr: 'ojibwé', es: 'ojibwe', 'zh-Hans': '奥吉布瓦语' },
  iu: { en: 'Inuktitut', fr: 'inuktitut', es: 'inuktitut', 'zh-Hans': '因纽特语' },
};
// Own-name, shown beside the UI-language name. Only where one form is standard:
// Cree has several dialect spellings, so it gets none.
const ENDONYM = { iu: 'ᐃᓄᒃᑎᑐᑦ', oj: 'Anishinaabemowin' };

function displayName(code, ui) {
  const base = String(code).toLowerCase().split('-')[0];
  const row = NAMES[base];
  if (row) return row[ui] || row.en;
  try {
    const n = new Intl.DisplayNames([ui, 'en'], { type: 'language', fallback: 'none' }).of(code);
    if (n) return n;
  } catch { /* old browser or bad code */ }
  return String(code);
}

/** One language's name in the UI language, with its own name in brackets where it has one. */
export function langName(code, ui) {
  const name = displayName(code, ui);
  // A script subtag (e.g. iu-Latn) means a different writing system: skip the endonym.
  const sub = String(code).split('-');
  const own = sub.some((x, i) => i > 0 && x.length === 4) ? null : ENDONYM[sub[0].toLowerCase()];
  if (!own || own === name) return name;
  return ui === 'zh-Hans' ? name + '（' + own + '）' : name + ' (' + own + ')';
}

/** A list of language codes as one phrase, e.g. "English, French and Inuktitut (ᐃᓄᒃᑎᑐᑦ)". */
export function langList(codes, ui) {
  const names = [...new Set((codes || []).map((c) => langName(c, ui)))];
  try {
    return new Intl.ListFormat(ui, { style: 'long', type: 'conjunction' }).format(names);
  } catch {
    return names.join(ui === 'zh-Hans' ? '、' : ', ');
  }
}

/** True when the app has its own checked name for this code (not a browser fallback). */
export function hasHandName(code) { return String(code).toLowerCase().split('-')[0] in NAMES; }

/** Worth showing only when a line serves something besides English alone. */
export function showLanguages(codes) {
  return Array.isArray(codes) && codes.some((c) => String(c).toLowerCase().split('-')[0] !== 'en');
}
