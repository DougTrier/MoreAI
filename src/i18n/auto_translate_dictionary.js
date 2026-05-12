// Copyright Â© 2026 Doug Trier / Trier OS. MIT License.
// Usage: node src/i18n/auto_translate_dictionary.js es fr de zh pt ja ko ar hi tr

const fs = require('fs');
const path = require('path');
const translate = require('google-translate-api-x');

const langsToProcess = process.argv.slice(2);
if (langsToProcess.length === 0) {
  console.log('Provide language codes to process, e.g.:  node auto_translate_dictionary.js es fr de');
  process.exit(1);
}

const enFile = path.join(__dirname, 'en.json');
const enDict = JSON.parse(fs.readFileSync(enFile, 'utf8'));

const langMap = {
  zh: 'zh-CN', es: 'es', fr: 'fr', ar: 'ar', hi: 'hi',
  ja: 'ja', de: 'de', pt: 'pt', tr: 'tr', ko: 'ko',
};

// Tech terms that are acceptable identical to English in any translation
const allowedEnglish = [
  'More AI', 'AI', 'API', 'ID', 'OS', 'URL', 'HTTP', 'REST', 'JSON', 'SQL',
  'SHA', 'MCP', 'RAG', 'IDE', 'UI', 'UX', 'RSS', 'CSV', 'PDF', 'QR', 'OCR',
  'USB', 'UART', 'JTAG', 'PLC', 'SCADA', 'OPC-UA', 'Modbus', 'Profibus', 'RS-232',
  'OpenAI', 'Anthropic', 'Google', 'OpenRouter', 'Ollama', 'HuggingFace', 'GitHub',
  'Slack', 'Discord', 'Teams', 'Trier', 'Doug',
  'GPT', 'Claude', 'Gemini', 'Llama', 'Mistral', 'DeepSeek', 'Qwen',
  'A', 'B', 'C', 'N/A', 'OK', 'Beta', 'TTS', 'STT', 'VRAM', 'GPU', 'CPU',
  'Ctrl', 'Alt', 'Enter', 'Esc', 'Tab',
];

async function processLang(lang) {
  const code = langMap[lang];
  if (!code) { console.warn(`[${lang}] Unknown language code â€” skipping`); return; }

  const filePath = path.join(__dirname, `${lang}.json`);
  if (!fs.existsSync(filePath)) {
    console.warn(`[${lang}] File not found: ${filePath} â€” skipping`);
    return;
  }

  const dict = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  // Inject any missing keys from en.json (structural parity)
  for (const key of Object.keys(enDict)) {
    if (dict[key] === undefined) dict[key] = enDict[key];
  }

  // Find entries that are identical to English and not in the allowlist
  const keysToFix = [];
  for (const [key, value] of Object.entries(dict)) {
    if (dict[key] === enDict[key]) {
      const safe = allowedEnglish.some(w => w.toLowerCase() === String(value).trim().toLowerCase());
      if (!safe) keysToFix.push(key);
    }
  }

  console.log(`[${lang}] ${keysToFix.length} entries need translation â†’ ${code}`);

  const batchSize = 100;
  for (let i = 0; i < keysToFix.length; i += batchSize) {
    const batch = keysToFix.slice(i, i + batchSize);
    const values = batch.map(k => enDict[k]);
    try {
      const res = await translate(values, { to: code, rejectOnPartialFail: false });
      const arr = Array.isArray(res) ? res : [res];
      for (let j = 0; j < batch.length; j++) {
        if (arr[j]?.text) dict[batch[j]] = arr[j].text;
      }
      process.stdout.write('.');
    } catch (e) {
      console.error(`\n[${lang}] Batch ${i} failed:`, e.message);
      await new Promise(r => setTimeout(r, 2000));
    }
    await new Promise(r => setTimeout(r, 1000));
  }

  fs.writeFileSync(filePath, JSON.stringify(dict, null, 2), 'utf8');
  console.log(`\n[${lang}] Done â†’ ${lang}.json`);
}

async function main() {
  for (const lang of langsToProcess) {
    await processLang(lang);
  }
}

main().catch(e => { console.error(e); process.exit(1); });

