#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const fixture = path.join(root, 'scripts', 'test_db_upgrade_profile.py');

const candidates = [
  process.env.MORE_AI_TEST_PYTHON,
  path.join(root, '.build-cache', 'python_embed', 'python.exe'),
  path.join(root, '.build-cache', 'python_music_embed', 'python.exe'),
  'python3',
  'python',
  'py',
].filter(Boolean);

const tried = [];

for (const candidate of candidates) {
  const isPathCandidate = /[\\/]/.test(candidate);
  if (isPathCandidate && !fs.existsSync(candidate)) {
    tried.push(`${candidate} (missing)`);
    continue;
  }

  const args = candidate === 'py' ? ['-3', fixture] : [fixture];
  const result = spawnSync(candidate, args, {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });

  if (result.error) {
    tried.push(`${candidate} (${result.error.code || result.error.message})`);
    continue;
  }

  process.exit(result.status ?? 1);
}

console.error('No usable Python runtime found for scripts/test_db_upgrade_profile.py.');
console.error('Set MORE_AI_TEST_PYTHON to python.exe, or run scripts/build-release.ps1 once to create .build-cache/python_embed/python.exe.');
console.error(`Tried: ${tried.join(', ')}`);
process.exit(1);
