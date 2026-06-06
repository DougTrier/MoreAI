#!/usr/bin/env node
// Fails if offline-first runtime sidecar paths regain network dependency installers.

const fs = require('node:fs');
const path = require('node:path');

const root = process.cwd();

const files = [
  'src-tauri/src/commands/browser.rs',
  'src-tauri/src/commands/music.rs',
  'src-tauri/src/commands/sfx.rs',
  'src-tauri/src/commands/translation.rs',
  'src-tauri/src/commands/video.rs',
  'src-tauri/src/commands/voice.rs',
  'src-tauri/src/commands/voice_changer.rs',
  'src-tauri/src/commands/voice_extractor.rs',
  'src-tauri/src/commands/style_trainer.rs',
  'scripts/extract_vocals.py',
  'scripts/train_sound_style.py',
];

const banned = [
  { name: 'Rust pip helper', pattern: /\b(?:auto_)?pip_install\b/ },
  { name: 'Rust pip module invocation', pattern: /["']-m["']\s*,\s*["']pip["']/ },
  { name: 'Python subprocess invocation', pattern: /\bsubprocess\.(?:run|Popen|call|check_call|check_output)\b/ },
  { name: 'Playwright runtime browser download', pattern: /["']playwright["']\s*,\s*["']install["']/ },
  { name: 'Playwright runtime browser download text', pattern: /\bplaywright\s+install\b/i },
  { name: 'Git package install source', pattern: /git\+https:\/\//i },
  { name: 'Package index override', pattern: /--index-url\b/i },
  { name: 'uv pip installer', pattern: /\buv\s+pip\b/i },
  { name: 'ensurepip bootstrap', pattern: /\bensurepip\b/i },
];

const failures = [];

for (const file of files) {
  const fullPath = path.join(root, file);
  if (!fs.existsSync(fullPath)) {
    failures.push(`${file}: missing file included in runtime install scan`);
    continue;
  }

  const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const rule of banned) {
      if (rule.pattern.test(line)) {
        failures.push(`${file}:${index + 1}: ${rule.name}: ${line.trim()}`);
      }
    }
  });
}

if (failures.length > 0) {
  console.error('Unexpected runtime dependency installer patterns found:');
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log(`PASS: no runtime dependency installer patterns found in ${files.length} files.`);
