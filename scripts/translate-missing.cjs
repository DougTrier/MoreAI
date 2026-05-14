/**
 * Fills in missing translation keys for all non-English locale files.
 * Source of truth: src/i18n/en.json
 * Translates only keys absent from each target file — existing values are untouched.
 * Uses google-translate-api-x (already in devDependencies).
 */
'use strict';

const fs   = require('fs');
const path = require('path');

// google-translate-api-x may be ESM-only in recent versions; handle both
let translate;
async function loadTranslate() {
  try {
    translate = require('google-translate-api-x');
    if (typeof translate !== 'function') translate = translate.translate || translate.default;
  } catch {
    const mod = await import('google-translate-api-x');
    translate = mod.default || mod.translate;
  }
}

const I18N_DIR = path.join(__dirname, '..', 'src', 'i18n');
const EN_FILE  = path.join(I18N_DIR, 'en.json');

// Mapping: filename stem → google-translate language code
const LANGS = {
  es: 'es',
  fr: 'fr',
  de: 'de',
  zh: 'zh-CN',
  pt: 'pt',
  ja: 'ja',
  ko: 'ko',
  ar: 'ar',
  hi: 'hi',
  tr: 'tr',
};

// Delay between individual translate() calls (ms) — avoids rate-limit 429s
const DELAY_MS = 120;

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function translateOne(text, toLang) {
  try {
    const res = await translate(text, { from: 'en', to: toLang });
    return Array.isArray(res) ? res[0].text : res.text;
  } catch (err) {
    console.warn(`  ⚠ translate failed (${toLang}): ${String(err).slice(0,80)}`);
    return text; // fall back to English
  }
}

async function processLang(stem, gtCode, enDict) {
  const filePath = path.join(I18N_DIR, `${stem}.json`);
  let existing = {};
  if (fs.existsSync(filePath)) {
    existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }

  const missingKeys = Object.keys(enDict).filter(k => !(k in existing));
  if (missingKeys.length === 0) {
    console.log(`[${stem}] ✓ up to date — no missing keys`);
    return;
  }

  console.log(`[${stem}] ${missingKeys.length} missing keys → translating to ${gtCode}…`);

  const updates = {};
  for (let i = 0; i < missingKeys.length; i++) {
    const key = missingKeys[i];
    const src = enDict[key];
    // Skip strings that are purely symbols / numbers / code — translate only prose
    if (!src || /^[^a-zA-Z]*$/.test(src)) {
      updates[key] = src;
      continue;
    }
    // Preserve {{placeholder}} tokens during translation by using a sentinel
    const tokenised = src.replace(/\{\{([^}]+)\}\}/g, (_, name) => `__${name}__`);
    const translated = await translateOne(tokenised, gtCode);
    // Restore placeholder tokens
    const restored = translated.replace(/__([a-zA-Z0-9_]+)__/g, '{{$1}}');
    updates[key] = restored;
    if (i > 0 && i % 20 === 0) console.log(`  … ${i}/${missingKeys.length}`);
    await sleep(DELAY_MS);
  }

  // Merge: keep existing order, append new keys at the end
  const merged = { ...existing, ...updates };
  fs.writeFileSync(filePath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  console.log(`[${stem}] ✓ written ${missingKeys.length} new translations`);
}

async function main() {
  await loadTranslate();
  const enDict = JSON.parse(fs.readFileSync(EN_FILE, 'utf8'));
  console.log(`Source: ${Object.keys(enDict).length} keys in en.json\n`);

  for (const [stem, gtCode] of Object.entries(LANGS)) {
    await processLang(stem, gtCode, enDict);
  }

  console.log('\nDone.');
}

main().catch(err => { console.error(err); process.exit(1); });
