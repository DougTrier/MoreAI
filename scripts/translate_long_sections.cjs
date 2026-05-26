#!/usr/bin/env node
// translate_long_sections.cjs — translates sections that exceed google-translate-api-x limit
// by splitting at HTML tag boundaries, translating chunks, then reassembling.
// Run: node scripts/translate_long_sections.cjs

const fs = require('fs');
const path = require('path');
const translate = require('google-translate-api-x');

const LANGS = ['ar','de','es','fr','hi','ja','ko','pt','tr','zh'];
const langMap = {
  zh: 'zh-CN', es: 'es', fr: 'fr', ar: 'ar', hi: 'hi',
  ja: 'ja', de: 'de', pt: 'pt', tr: 'tr', ko: 'ko',
};
const LONG_KEYS = ['welcome', 'execution-intel'];
const I18N_DIR = path.join(__dirname, '..', 'src', 'i18n');
const EN_FILE = path.join(I18N_DIR, 'manual_body_en.json');
const en = JSON.parse(fs.readFileSync(EN_FILE, 'utf8'));

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

/** Split HTML into chunks ≤ maxLen at safe boundaries (closing tags). */
function chunkHtml(html, maxLen = 4000) {
  const chunks = [];
  let remaining = html;
  while (remaining.length > maxLen) {
    // Find the last closing tag within maxLen
    const slice = remaining.slice(0, maxLen);
    let cut = -1;
    for (const tag of ['</li>', '</p>', '</ol>', '</ul>', '</h3>', '</div>']) {
      const idx = slice.lastIndexOf(tag);
      if (idx !== -1 && idx + tag.length > cut) {
        cut = idx + tag.length;
      }
    }
    if (cut <= 0) {
      // No tag boundary found — cut at a space
      cut = slice.lastIndexOf(' ');
      if (cut <= 0) cut = maxLen;
    }
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut);
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

async function translateChunk(html, targetCode, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const result = await translate(html, { to: targetCode, rejectOnPartialFail: false });
      if (result && result.text) return result.text;
      await delay(2000);
    } catch (e) {
      console.warn(`  chunk error (attempt ${i+1}): ${e.message}`);
      await delay(3000);
    }
  }
  console.warn(`  WARNING: chunk failed all retries, using English fallback`);
  return html;
}

async function translateLongSection(html, targetCode) {
  const chunks = chunkHtml(html, 4000);
  console.log(`  splitting into ${chunks.length} chunks (total ${html.length} chars)`);
  const translated = [];
  for (let i = 0; i < chunks.length; i++) {
    process.stdout.write(`  chunk ${i+1}/${chunks.length}... `);
    const t = await translateChunk(chunks[i], targetCode);
    translated.push(t);
    console.log('OK');
    if (i < chunks.length - 1) await delay(800);
  }
  return translated.join('');
}

async function main() {
  for (const lang of LANGS) {
    const code = langMap[lang];
    const outFile = path.join(I18N_DIR, `manual_body_${lang}.json`);
    const data = JSON.parse(fs.readFileSync(outFile, 'utf8'));

    for (const key of LONG_KEYS) {
      const enHtml = en[key];
      if (!enHtml) continue;

      // Check if current value is English (not translated)
      const current = data[key] || '';
      if (current === enHtml) {
        console.log(`[${lang}] ${key}: needs translation`);
        data[key] = await translateLongSection(enHtml, code);
        await delay(1000);
      } else if (!current) {
        console.log(`[${lang}] ${key}: missing — translating`);
        data[key] = await translateLongSection(enHtml, code);
        await delay(1000);
      } else {
        console.log(`[${lang}] ${key}: already translated (${current.length} chars) — skipping`);
      }
    }

    fs.writeFileSync(outFile, JSON.stringify(data, null, 2), 'utf8');
    console.log(`[${lang}] saved (${Object.keys(data).length} chapters)\n`);
    await delay(1500);
  }
  console.log('Done.');
}

main().catch(e => { console.error(e); process.exit(1); });
