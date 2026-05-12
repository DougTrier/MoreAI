// Copyright Â© 2026 Doug Trier / Trier OS. MIT License.
// Translates manual body HTML content for all languages.
// Usage: node src/i18n/auto_translate_manual.cjs zh es fr de pt ja ko ar hi tr

const fs = require('fs');
const path = require('path');
const translate = require('google-translate-api-x');

const langsToProcess = process.argv.slice(2);
if (langsToProcess.length === 0) {
  console.log('Provide language codes, e.g.: node auto_translate_manual.cjs zh es fr');
  process.exit(1);
}

const langMap = {
  zh: 'zh-CN', es: 'es', fr: 'fr', ar: 'ar', hi: 'hi',
  ja: 'ja', de: 'de', pt: 'pt', tr: 'tr', ko: 'ko',
};

const enFile = path.join(__dirname, 'manual_body_en.json');
const enContent = JSON.parse(fs.readFileSync(enFile, 'utf8'));
const chapterIds = Object.keys(enContent);

async function delay(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function translateChapter(html, targetCode) {
  // google-translate-api-x with format:'html' preserves HTML tags
  const result = await translate(html, { to: targetCode, rejectOnPartialFail: false });
  return result.text || html;
}

async function processLang(lang) {
  const code = langMap[lang];
  if (!code) { console.warn(`[${lang}] Unknown code â€” skipping`); return; }

  const outFile = path.join(__dirname, `manual_body_${lang}.json`);

  // Load existing file if present (to resume interrupted runs)
  let out = {};
  if (fs.existsSync(outFile)) {
    try { out = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch {}
  }

  const utf8NoBom = Buffer.from('');
  const ids = chapterIds.filter(id => !out[id]);
  console.log(`[${lang}] ${ids.length} chapters to translate â†’ ${code}`);

  for (const id of ids) {
    const html = enContent[id];
    if (!html) { out[id] = ''; continue; }
    try {
      const translated = await translateChapter(html, code);
      out[id] = translated;
      process.stdout.write('.');
    } catch (e) {
      console.error(`\n[${lang}] Error on chapter '${id}':`, e.message);
      out[id] = html; // fallback to English on error
      await delay(3000);
    }
    // Save progress after each chapter so interrupted runs can resume
    fs.writeFileSync(outFile, JSON.stringify(out, null, 2), { encoding: 'utf8' });
    await delay(800);
  }

  console.log(`\n[${lang}] Done â€” ${Object.keys(out).length} chapters saved to manual_body_${lang}.json`);
}

async function main() {
  for (const lang of langsToProcess) {
    await processLang(lang);
  }
}

main().catch(e => { console.error(e); process.exit(1); });

