#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STRICT = process.argv.includes('--strict');
const I18N_DIR = path.join(ROOT, 'src', 'i18n');
const MANUAL_FILE = path.join(ROOT, 'src', 'components', 'ManualWorkspace.tsx');
const UI_MAP_FILE = path.join(ROOT, 'src', 'lib', 'uiMap.ts');
const MANUAL_LANG_FILES = [
  'manual_body_en.json',
  'manual_body_ar.json',
  'manual_body_de.json',
  'manual_body_es.json',
  'manual_body_fr.json',
  'manual_body_hi.json',
  'manual_body_ja.json',
  'manual_body_ko.json',
  'manual_body_pt.json',
  'manual_body_tr.json',
  'manual_body_zh.json',
];

const SURFACE_ALIASES = {
  execution: ['execution-intel'],
  emailrep: ['email-rep'],
  docextractor: ['doc-extractor'],
  folderwatchers: ['folder-watchers'],
  apps: ['external-apps'],
  agent: ['unified-agent', 'agent-loop'],
  adversary: ['red-team-swarm', 'adv-swarm'],
  briefing: ['morning-briefing'],
};

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function norm(id) {
  return id.replace(/[-_.]/g, '').toLowerCase();
}

const manualSource = fs.readFileSync(MANUAL_FILE, 'utf8');
const chapterIds = [...manualSource.matchAll(/\{\s*id:\s*'([^']+)'/g)].map(match => match[1]);
const chapterSet = new Set(chapterIds);
const chapterNormSet = new Set(chapterIds.map(norm));

const uiSource = fs.readFileSync(UI_MAP_FILE, 'utf8');
const surfaceIds = [...uiSource.matchAll(/^\s*([a-zA-Z0-9_]+): \{/gm)].map(match => match[1]);

const manualEn = readJson(path.join(I18N_DIR, 'manual_body_en.json'));
const enKeys = Object.keys(manualEn);
let failures = 0;
const stalePatterns = [
  /Phase\s+\d/i,
  /\bv1\./i,
  /fully translated/i,
  /7 classic games/i,
  /Claude Opus/i,
  /Gemini 2\.0/i,
  /GPT-4o/i,
  /Simon Says/i,
  /\bJenny\b/i,
  /47 Markdown/i,
  /2026-01-01/,
];

console.log(`Manual chapters visible in ManualWorkspace.tsx: ${chapterIds.length}`);
console.log(`English manual body keys: ${enKeys.length}`);
console.log('');

for (const fileName of MANUAL_LANG_FILES) {
  const file = path.join(I18N_DIR, fileName);
  const body = readJson(file);
  const keys = Object.keys(body);
  const missing = enKeys.filter(key => !(key in body));
  const extra = keys.filter(key => !(key in manualEn));
  const sameAsEnglish = fileName === 'manual_body_en.json'
    ? []
    : enKeys.filter(key => body[key] === manualEn[key]);
  const englishHeaders = fileName === 'manual_body_en.json'
    ? []
    : enKeys.filter(key => /Current build reality|How to use it|What to verify|Privacy and recovery|Working scenario/.test(String(body[key] ?? '')));
  if (missing.length || extra.length) failures += 1;
  if (sameAsEnglish.length || englishHeaders.length) failures += 1;
  console.log(`${fileName}: keys=${keys.length} missing=${missing.length}${missing.length ? ` (${missing.join(', ')})` : ''} extra=${extra.length}${extra.length ? ` (${extra.join(', ')})` : ''} sameAsEnglish=${sameAsEnglish.length}${sameAsEnglish.length ? ` (${sameAsEnglish.slice(0, 10).join(', ')}${sameAsEnglish.length > 10 ? ', ...' : ''})` : ''} englishHeaders=${englishHeaders.length}${englishHeaders.length ? ` (${englishHeaders.slice(0, 10).join(', ')}${englishHeaders.length > 10 ? ', ...' : ''})` : ''}`);
}

console.log('');

const visibleWithoutBody = chapterIds.filter(id => !(id in manualEn));
if (visibleWithoutBody.length) failures += 1;
console.log(`Visible chapters without English body: ${visibleWithoutBody.length}${visibleWithoutBody.length ? ` (${visibleWithoutBody.join(', ')})` : ''}`);

const bodyNotVisible = enKeys.filter(id => !chapterSet.has(id));
if (bodyNotVisible.length) failures += 1;
console.log(`English body entries not visible as chapters: ${bodyNotVisible.length}${bodyNotVisible.length ? ` (${bodyNotVisible.slice(0, 30).join(', ')}${bodyNotVisible.length > 30 ? ', ...' : ''})` : ''}`);

const staleManualEntries = enKeys.filter(key => stalePatterns.some(pattern => pattern.test(String(manualEn[key] ?? ''))));
if (staleManualEntries.length) failures += 1;
console.log(`English manual entries with stale-pattern hits: ${staleManualEntries.length}${staleManualEntries.length ? ` (${staleManualEntries.join(', ')})` : ''}`);

const uncoveredSurfaces = surfaceIds.filter(surface => {
  if (chapterNormSet.has(norm(surface))) return false;
  const aliases = SURFACE_ALIASES[surface] ?? [];
  return !aliases.some(alias => chapterNormSet.has(norm(alias)));
});
if (uncoveredSurfaces.length) failures += 1;
console.log(`UI surfaces without visible manual coverage: ${uncoveredSurfaces.length}${uncoveredSurfaces.length ? ` (${uncoveredSurfaces.join(', ')})` : ''}`);

if (STRICT && failures > 0) {
  console.error(`Manual coverage audit failed with ${failures} issue group(s).`);
  process.exit(1);
}

console.log('Manual coverage audit complete.');
