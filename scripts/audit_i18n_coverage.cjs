#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const I18N_DIR = path.join(ROOT, 'src', 'i18n');
const LANGS = ['ar', 'de', 'es', 'fr', 'hi', 'ja', 'ko', 'pt', 'tr', 'zh'];
const STRICT = process.argv.includes('--strict');

const allowedIdenticalValues = new Set([
  'More AI', 'Trier OS', 'DugBee', 'COE', 'AI', 'API', 'MCP', 'IDE', 'UI', 'UX',
  'OpenAI', 'OpenRouter', 'Ollama', 'Google', 'Gemini', 'DeepSeek', 'GitHub',
  'HTTP', 'HTTPS', 'JSON', 'CSV', 'PDF', 'PNG', 'OK', 'N/A',
]);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isAllowedIdentical(value) {
  const text = String(value).trim();
  if (!text) return true;
  if (allowedIdenticalValues.has(text)) return true;
  if (/^[\d\s.,:%$()[\]{}#+=/_\\-]+$/.test(text)) return true;
  if (/^[A-Z0-9_.:/\\-]+$/.test(text) && text.length <= 32) return true;
  return false;
}

const en = readJson(path.join(I18N_DIR, 'en.json'));
const enKeys = Object.keys(en);
let structuralFailures = 0;

console.log(`Source: en.json (${enKeys.length} keys)`);
console.log('');

for (const lang of LANGS) {
  const file = path.join(I18N_DIR, `${lang}.json`);
  const dict = readJson(file);
  const keys = Object.keys(dict);
  const missing = enKeys.filter(key => !(key in dict));
  const extra = keys.filter(key => !(key in en));
  const identical = enKeys.filter(key => (
    typeof dict[key] === 'string' &&
    dict[key] === en[key] &&
    !isAllowedIdentical(dict[key])
  ));

  if (missing.length || extra.length) structuralFailures += 1;

  console.log(`${lang}.json`);
  console.log(`  keys: ${keys.length}`);
  console.log(`  missing: ${missing.length}${missing.length ? ` (${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ', ...' : ''})` : ''}`);
  console.log(`  extra: ${extra.length}${extra.length ? ` (${extra.slice(0, 20).join(', ')}${extra.length > 20 ? ', ...' : ''})` : ''}`);
  console.log(`  same as English, review needed: ${identical.length}${identical.length ? ` (${identical.slice(0, 20).join(', ')}${identical.length > 20 ? ', ...' : ''})` : ''}`);
  console.log('');
}

if (STRICT && structuralFailures > 0) {
  console.error(`i18n structural audit failed for ${structuralFailures} locale file(s).`);
  process.exit(1);
}

console.log('i18n coverage audit complete.');
