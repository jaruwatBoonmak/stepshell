const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LOCALES, t, setLanguage, matchLanguage } = require('../src/i18n');
const { WRITERS } = require('../src/main/share');

const src = path.join(__dirname, '../src');
const code = fs.readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js'))
  .map((f) => [f, fs.readFileSync(path.join(src, f), 'utf8')]);
const holes = (text) => [...new Set(text.match(/\{\w+\}/g))].sort();
const base = (key) => key.replace(/_(zero|one|two|few|many|other)$/, '');

test('every language has the same texts with the same values to fill in', () => {
  for (const [language, texts] of Object.entries(LOCALES)) {
    const keys = [...new Set(Object.keys(texts).map(base))].sort();
    assert.deepEqual(keys, Object.keys(LOCALES.th).sort(), language);
    for (const [key, text] of Object.entries(texts)) {
      assert.ok(text.trim(), `${language} ${key} is empty`);
      assert.deepEqual(holes(text), holes(LOCALES.th[base(key)]), `${language} ${key}`);
    }
  }
});

test('code uses only texts that exist, and all of them', () => {
  const used = new Set(['language.name']);
  for (const [file, text] of code) {
    for (const [, key] of text.matchAll(/\bt\('([^']+)'/g)) {
      assert.ok(LOCALES.en[key], `${file}: ${key}`);
      used.add(key);
    }
    assert.ok(!/[\u0e00-\u0e7f]/.test(text), `${file} has Thai text outside the locale files`);
  }
  // Texts picked by a condition: t(a ? 'x' : 'y').
  for (const [, text] of code) for (const [, key] of text.matchAll(/'([a-z]+\.\w+)'/gi)) if (LOCALES.en[key]) used.add(key);
  assert.deepEqual(Object.keys(LOCALES.th).filter((key) => !used.has(key)), []);
});

test('choosing a language and counting', (c) => {
  c.after(() => setLanguage('en'));
  assert.equal(matchLanguage(['th-TH', 'en-US']), 'th');
  assert.equal(matchLanguage(['fr-FR', 'en-GB']), 'en');
  assert.equal(matchLanguage(['fr-FR']), 'en');
  setLanguage('en');
  assert.equal(t('files.items', { count: 1 }), '1 item');
  assert.equal(t('files.items', { count: 2 }), '2 items');
  assert.equal(t('host.deleteText', { name: '{name} $&' }).includes('{name} $&'), true);
  setLanguage('th');
  assert.equal(t('files.items', { count: 1 }), '1 รายการ');
});

test('exported page follows the language and its script is valid', () => {
  for (const [language, word] of [['en', 'Copied'], ['th', 'คัดลอกแล้ว']]) {
    setLanguage(language);
    const html = WRITERS.html({ tasks: [{ name: 'a', description: '', steps: [{ title: '', note: '', command: 'ls' }] }], snippets: [] });
    assert.ok(html.includes(`<html lang="${language}">`) && html.includes(`"${word}"`));
    assert.doesNotThrow(() => new Function(html.match(/<script>([\s\S]*)<\/script>/)[1]));
  }
});
