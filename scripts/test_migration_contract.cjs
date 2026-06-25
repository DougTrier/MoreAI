#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const migrationsDir = path.join(root, 'src-tauri', 'migrations');
const migrationFiles = fs.readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();
assert.ok(migrationFiles.length > 0, 'migration directory must contain SQL migration files');

const versions = new Map();
for (const name of migrationFiles) {
  assert.match(name, /^\d{4}_[a-z0-9_]+\.sql$/i, `migration file has invalid name: ${name}`);
  const version = Number(name.slice(0, 4));
  assert.ok(Number.isInteger(version), `migration version must be numeric: ${name}`);
  assert.ok(!versions.has(version), `duplicate migration version ${String(version).padStart(4, '0')}: ${versions.get(version)} and ${name}`);
  versions.set(version, name);
}

assert.ok(versions.has(309), 'migration 0309 must remain present for applied-profile compatibility');
assert.ok(versions.has(310), 'migration 0310 must contain follow-up repairs instead of editing 0309');
assert.ok(versions.has(311), 'migration 0311 must repair model_selection_view_v2 instead of editing 0310');
assert.match(read('src-tauri', 'migrations', versions.get(309)), /conductor_events/i, '0309 must remain the conductor_events expansion migration');
assert.match(read('src-tauri', 'migrations', versions.get(310)), /audit|repair|task_assigned|task_failed/i, '0310 must carry the post-0309 conductor event repair');
assert.match(read('src-tauri', 'migrations', versions.get(311)), /model_selection_view_v2[\s\S]*probe_runs[\s\S]*ROW_NUMBER/i, '0311 must rebuild model_selection_view_v2 using probe_runs.offering_id');

const dbRs = read('src-tauri', 'src', 'db.rs');
assert.match(dbRs, /explain_migration_error/, 'startup must wrap migration failures with an actionable explanation');
assert.match(dbRs, /previously applied[\s\S]*modified|checksum/, 'migration error explanation must call out immutable applied migrations');
assert.match(dbRs, /Applied migrations are immutable release artifacts/, 'migration error explanation must instruct developers not to edit shipped migrations');

const migrationCheck = read('src-tauri', 'src', 'db', 'migration_check.rs');
assert.match(migrationCheck, /Duplicate migration version/, 'migration check must block duplicate migration versions');
assert.doesNotMatch(migrationCheck, /gap detected|window\[1\]\s*!=\s*window\[0\]\s*\+\s*1/, 'migration check must not reject documented historical gaps');

const gapsDoc = read('src-tauri', 'migrations', 'MIGRATION_GAPS.md');
assert.match(gapsDoc, /Do not backfill the gaps/i, 'migration gaps documentation must remain explicit');
assert.match(gapsDoc, /SQLx tracks applied migrations by version/i, 'migration gaps documentation must explain why gaps are safe');

const packageJson = JSON.parse(read('package.json'));
assert.equal(packageJson.scripts['test:migrations'], 'node scripts/test_migration_contract.cjs', 'package.json must expose the migration contract test');
assert.equal(packageJson.scripts['test:db-upgrade-profile'], 'node scripts/run_db_upgrade_profile.cjs', 'package.json must expose the DB upgrade-profile fixture through the PATH-independent launcher');
assert.ok(fs.existsSync(path.join(root, 'scripts', 'run_db_upgrade_profile.cjs')), 'DB upgrade-profile launcher script must exist');
assert.ok(fs.existsSync(path.join(root, 'scripts', 'test_db_upgrade_profile.py')), 'DB upgrade-profile fixture script must exist');

console.log(`PASS: migration contract covers ${migrationFiles.length} migrations, duplicate-version blocking, documented gap tolerance, and applied-migration checksum guidance.`);
