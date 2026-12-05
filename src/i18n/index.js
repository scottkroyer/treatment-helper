import en from './en.js';
import fr from './fr.js';
import es from './es.js';
import zhHans from './zh-Hans.js';

export const LANGS = [
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' },
  { code: 'es', label: 'Español' },
  { code: 'zh-Hans', label: '中文（简体）' },
];
const TABLES = { en, fr, es, 'zh-Hans': zhHans };

let current = 'en';
let country = '';

/** Pick a supported language from a list of BCP 47 tags (e.g. navigator.languages). */
export function detectLang(prefs = []) {
  for (const p of prefs) {
    const tag = String(p).toLowerCase();
    if (tag.startsWith('zh')) return 'zh-Hans';
    const base = tag.split('-')[0];
    if (TABLES[base]) return base;
  }
  return 'en';
}

export function setLang(code) { current = TABLES[code] ? code : 'en'; }
export function getLang() { return current; }
export function setCountry(c) { country = c || ''; }

/**
 * Translate a key. Lookup order: key.COUNTRY in current language, key in current language,
 * then the same two in English. Missing keys return the key itself so gaps are visible.
 */
export function t(key, vars) {
  const tables = [TABLES[current], en];
  let s;
  for (const tb of tables) {
    if (country && tb[key + '.' + country] != null) { s = tb[key + '.' + country]; break; }
    if (tb[key] != null) { s = tb[key]; break; }
  }
  if (s == null) s = key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
  return s;
}

/** Pick text from a dataset i18nText object ({en, fr, es, zh-Hans, zh-Hant}), falling back to en. */
export function pick(obj) {
  if (obj == null) return '';
  if (typeof obj === 'string') return obj;
  return obj[current] || (current === 'zh-Hans' && obj['zh-Hant']) || obj.en || '';
}

export function hasKey(lang, key) { return TABLES[lang] && TABLES[lang][key] != null; }
export const _tables = TABLES;
