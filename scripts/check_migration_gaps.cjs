#!/usr/bin/env node
// check_migration_gaps.cjs — CI gate: every gap in the migration sequence must
// be registered in MIGRATION_GAPS.md (as an individual entry or as a range),
// otherwise the build fails.

const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'src-tauri', 'migrations');
const GAPS_DOC = path.join(MIGRATIONS_DIR, 'MIGRATION_GAPS.md');

const files = fs.readdirSync(MIGRATIONS_DIR)
  .filter(f => /^\d{4}_.*\.sql$/.test(f))
  .map(f => parseInt(f.slice(0, 4), 10))
  .sort((a, b) => a - b);

if (files.length === 0) {
  console.log('No migration files found.');
  process.exit(0);
}

const gapsDoc = fs.existsSync(GAPS_DOC) ? fs.readFileSync(GAPS_DOC, 'utf8') : '';

// Build set of documented gaps: handles ranges like 0131-0135 or 0131–0135
const documented = new Set();
const rangeRe = /\b(\d{4})[–—-](\d{4})\b/g;
let m;
while ((m = rangeRe.exec(gapsDoc)) !== null) {
  const lo = parseInt(m[1], 10);
  const hi = parseInt(m[2], 10);
  for (let i = lo; i <= hi; i++) documented.add(i);
}
// Also match individual 4-digit numbers
const singleRe = /\b(\d{4})\b/g;
while ((m = singleRe.exec(gapsDoc)) !== null) {
  documented.add(parseInt(m[1], 10));
}

const min = files[0];
const max = files[files.length - 1];
const present = new Set(files);

let failures = 0;
for (let i = min; i <= max; i++) {
  if (!present.has(i) && !documented.has(i)) {
    const num = String(i).padStart(4, '0');
    console.error(`ERROR: Migration gap ${num} is not registered in MIGRATION_GAPS.md`);
    failures++;
  }
}

const gapCount = max - min + 1 - files.length;
if (failures === 0) {
  console.log(`OK: ${files.length} migration files, ${gapCount} documented gaps — all accounted for`);
  process.exit(0);
} else {
  console.error(`FAIL: ${failures} undocumented migration gap(s) — add them to MIGRATION_GAPS.md`);
  process.exit(1);
}
