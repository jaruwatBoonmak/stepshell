/**
 * Text for both the main process and the window.
 * To add a language: copy locales/en.json, translate it, and list it here.
 */
const LOCALES = {
  en: require('./locales/en.json'),
  th: require('./locales/th.json'),
};
const FALLBACK = 'en';
let active = FALLBACK;

/** The first supported language in a list such as ['th-TH', 'en-US']. */
function matchLanguage(wanted) {
  for (const tag of wanted) {
    const base = tag.toLowerCase().split('-')[0];
    if (Object.hasOwn(LOCALES, base)) return base;
  }
  return FALLBACK;
}

function setLanguage(language) {
  active = Object.hasOwn(LOCALES, language) ? language : FALLBACK;
}

const getLanguage = () => active;
const languages = () => Object.entries(LOCALES).map(([code, texts]) => ({ code, name: texts['language.name'] }));

/** {name} is filled from values. With a count, `key_one` and the like are used where the language has them. */
function t(key, values = {}) {
  const texts = LOCALES[active];
  const plural = values.count === undefined ? undefined : texts[`${key}_${new Intl.PluralRules(active).select(values.count)}`];
  const text = plural ?? texts[key] ?? LOCALES[FALLBACK][key] ?? key;
  return text.replace(/\{(\w+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole));
}

module.exports = { LOCALES, t, setLanguage, getLanguage, matchLanguage, languages };
