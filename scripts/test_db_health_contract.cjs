#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const dbRs = read('src-tauri', 'src', 'db.rs');
const dbHealthRs = read('src-tauri', 'src', 'commands', 'db_health.rs');
const commandsMod = read('src-tauri', 'src', 'commands', 'mod.rs');
const libRs = read('src-tauri', 'src', 'lib.rs');
const scoreStore = read('src-tauri', 'src', 'score_store.rs');
const provenanceStore = read('src-tauri', 'src', 'provenance_store.rs');
const agentMemory = read('src-tauri', 'src', 'agent_memory.rs');
const maintenance = read('src-tauri', 'src', 'maintenance.rs');
const keyStore = read('src-tauri', 'src', 'key_store.rs');
const startup = read('src-tauri', 'src', 'startup.rs');
const modelHealth = read('src-tauri', 'src', 'model_health.rs');
const apiCatalog = read('src-tauri', 'src', 'api_catalog.rs');
const runMigrations = read('src-tauri', 'src', 'bin', 'run_migrations.rs');
const settingsWorkspace = read('src', 'components', 'SettingsWorkspace.tsx');
const beeStrip = read('src', 'components', 'BeeStrip.tsx');
const agentTools = read('src-tauri', 'src', 'commands', 'agent_tools.rs');
const compressionCommands = read('src-tauri', 'src', 'commands', 'compression.rs');
const engineCommands = read('src-tauri', 'src', 'commands', 'engine.rs');
const calibration = read('src-tauri', 'src', 'calibration.rs');
const packageJson = JSON.parse(read('package.json'));

assert.match(dbRs, /pub\(crate\) fn sqlite_connect_options/, 'DB open options must be centralized in db.rs');
assert.match(dbRs, /pub\(crate\) async fn open_recoverable_sqlite_pool/, 'Recoverable SQLite opener must be shared');
assert.match(dbRs, /pub\(crate\) async fn assert_write_transaction/, 'Shared write probe must be exported for diagnostics');
assert.match(dbRs, /let mut conn = pool\s*\.\s*acquire\(\)/s, 'Write probe must acquire one connection');
assert.match(dbRs, /BEGIN IMMEDIATE[\s\S]*execute\(&mut \*conn\)[\s\S]*ROLLBACK[\s\S]*execute\(&mut \*conn\)/, 'BEGIN and ROLLBACK must run on the same connection');
assert.match(dbRs, /open_existing_sqlite_pool_for_diagnostics/, 'Diagnostics must open existing DBs without creating new files');

for (const [label, source, recovery] of [
  ['score store', scoreStore, 'model_scores.live-recovery.db'],
  ['provenance store', provenanceStore, 'provenance.live-recovery.db'],
  ['agent memory', agentMemory, 'agent_memory.live-recovery.db'],
]) {
  assert.match(source, /open_recoverable_sqlite_pool/, `${label} must use shared recoverable opener`);
  assert.match(source, new RegExp(recovery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${label} must use stable live-recovery file`);
}

assert.doesNotMatch(scoreStore, /live-recovery-\{\}/, 'Score DB must not create timestamped live recovery names');
assert.doesNotMatch(scoreStore, /startup-recovery-\{\}/, 'Score DB must not rotate timestamped startup recovery files in normal startup');

assert.match(dbHealthRs, /pub async fn get_database_health_report/, 'DB health Tauri command missing');
assert.match(dbHealthRs, /pub async fn get_database_recovery_cleanup_plan/, 'DB recovery cleanup dry-run command missing');
assert.match(dbHealthRs, /key_store_process_state/, 'DB health report must expose key-store process health');
assert.match(dbHealthRs, /recommended_action/, 'Recovery cleanup dry run must explain each proposed action');
assert.doesNotMatch(dbHealthRs, /recommended_action:\s*"delete"/, 'Recovery cleanup dry run must not delete files automatically');
assert.match(dbHealthRs, /more_ai\.db/, 'DB health inventory must include main DB');
assert.match(dbHealthRs, /keys\.db/, 'DB health inventory must include key DB');
assert.match(dbHealthRs, /model_scores\.db/, 'DB health inventory must include score DB');
assert.match(dbHealthRs, /operational_memory\.db/, 'DB health inventory must include operational memory DB');
assert.match(dbHealthRs, /provenance\.db/, 'DB health inventory must include provenance DB');
assert.match(dbHealthRs, /agent_memory\.db/, 'DB health inventory must include agent memory DB');
assert.match(dbHealthRs, /PRAGMA quick_check/, 'DB health must run quick_check');
assert.match(dbHealthRs, /assert_write_transaction/, 'DB health must run the shared reversible write probe');
assert.match(dbHealthRs, /3338/, 'DB health must detect SQLite disk I/O code 3338 symptoms');
assert.match(dbHealthRs, /Controlled Folder Access/, 'DB health must recommend Windows controlled-folder/security checks for denied writes');
assert.match(dbHealthRs, /allowlist MoreAI\.exe/, 'DB health must recommend allowlisting the branded executable when security software blocks DB writes');
assert.match(dbHealthRs, /locked or busy/, 'DB health must distinguish active locks from security-filter failures');
assert.match(dbHealthRs, /likely_cause_detects_security_denied_disk_io/, 'DB health tests must cover SQLite 3338/access-denied symptoms');
assert.match(dbHealthRs, /likely_cause_detects_active_locks/, 'DB health tests must cover locked/busy symptoms');
assert.match(dbHealthRs, /likely_cause_detects_sidecar_or_readonly_blocks/, 'DB health tests must cover WAL/SHM readonly sidecar symptoms');
assert.doesNotMatch(dbHealthRs, /SELECT .*api_keys/i, 'DB health must not query API key rows');
assert.doesNotMatch(dbHealthRs, /encrypted_key/i, 'DB health must not touch encrypted key material');

assert.match(commandsMod, /pub mod db_health;/, 'db_health module must be exported');
assert.match(libRs, /commands::db_health::get_database_health_report/, 'DB health command must be registered in invoke_handler');
assert.match(libRs, /commands::db_health::get_database_recovery_cleanup_plan/, 'DB recovery cleanup dry-run command must be registered in invoke_handler');
assert.match(libRs, /record_init_error/, 'Startup must record keys.db init failure for degraded diagnostics');
assert.match(libRs, /pub fn fail\(&self, reason: String\)/, 'PoolSlot must record unrecoverable DB startup failure');
assert.match(libRs, /more-ai:startup-db-failed/, 'Startup DB failure must emit a frontend-visible recovery event');
assert.doesNotMatch(libRs, /std::process::exit\(1\)/, 'Startup DB failure must not close the whole app after the recovery dialog');
assert.match(libRs, /startup_started\.elapsed\(\)\.as_millis\(\)/, 'Startup log must include elapsed DB milestone timing');
assert.match(libRs, /memory_db_ready/, 'Startup log must include operational memory DB state');
assert.match(libRs, /score_db_ready/, 'Startup log must include score DB state');
assert.match(libRs, /provenance_db_ready/, 'Startup log must include provenance DB state');
assert.match(libRs, /agent_memory_db_ready/, 'Startup log must include agent memory DB state');

assert.match(scoreStore, /try_get_score_pool/, 'Score store must expose a fallible pool getter');
assert.match(provenanceStore, /try_get_provenance_pool/, 'Provenance store must expose a fallible pool getter');
assert.match(agentMemory, /try_get_memory_pool/, 'Agent memory store must expose a fallible pool getter');
assert.doesNotMatch(scoreStore, /let\s+(?:score_)?pool\s*=\s*get_score_pool\(\);/, 'Score store feature paths must use fallible score pool access');
assert.doesNotMatch(provenanceStore, /let\s+pool\s*=\s*get_provenance_pool\(\);/, 'Provenance store feature paths must use fallible provenance pool access');
assert.doesNotMatch(agentMemory, /let\s+pool\s*=\s*get_memory_pool\(\);/, 'Agent memory feature paths must use fallible memory pool access');
for (const [label, source] of [
  ['agent tools', agentTools],
  ['compression commands', compressionCommands],
  ['engine commands', engineCommands],
  ['calibration', calibration],
]) {
  assert.doesNotMatch(source, /\b(?:score_store::)?get_score_pool\(\)/, `${label} must not call the panic-only score pool getter`);
  assert.doesNotMatch(source, /\b(?:agent_memory::)?get_memory_pool\(\)/, `${label} must not call the panic-only memory pool getter`);
  assert.doesNotMatch(source, /\b(?:provenance_store::)?get_provenance_pool\(\)/, `${label} must not call the panic-only provenance pool getter`);
}
assert.match(maintenance, /try_get_score_pool/, 'Maintenance stats must not panic if score DB failed startup');
assert.match(maintenance, /try_get_provenance_pool/, 'Maintenance stats must not panic if provenance DB failed startup');
assert.match(maintenance, /operational_memory\.db/, 'Maintenance stats must report the actual operational memory DB file');
assert.match(maintenance, /maintenance skipped/, 'Maintenance runs must return actionable errors when side DBs are unavailable');

assert.match(keyStore, /KeyStoreHealthStatus/, 'Key store must expose redacted health status');
assert.match(keyStore, /record_init_error/, 'Key store must retain startup init failure reason');
assert.match(keyStore, /key_store_available/, 'Key store must expose an availability check');
assert.match(startup, /key_store_available/, 'Startup provider reconciliation must know when keys.db is degraded');
assert.match(startup, /auth_status = 'missing'/, 'Startup must mark API model auth missing when keys are unavailable');
assert.match(modelHealth, /key_store_degraded/, 'Model health must distinguish keys.db failure from a simple missing key');
assert.match(modelHealth, /auth_status: "missing"/, 'Model health must mark missing/degraded API keys as missing auth');
assert.match(apiCatalog, /key_store_available/, 'API catalog must not produce API candidates when keys.db is unavailable');
assert.doesNotMatch(runMigrations, /C:\/Users\/Doug\/AppData\/Roaming\/com\.trieross\.more-ai\/more_ai\.db/, 'Migration helper must not hardcode a developer profile DB path');

assert.match(settingsWorkspace, /get_database_health_report/, 'Settings must surface database health diagnostics');
assert.match(settingsWorkspace, /get_database_recovery_cleanup_plan/, 'Settings must expose the recovery cleanup dry-run plan');
assert.match(settingsWorkspace, /data-testid="database-health-card"/, 'Settings DB health card must be test-addressable');
assert.match(settingsWorkspace, /data-testid="database-health-copy"/, 'Settings DB health must expose a copy-diagnostics action');
assert.match(settingsWorkspace, /data-testid="database-cleanup-preview"/, 'Settings DB health must expose a cleanup preview action');
assert.match(settingsWorkspace, /data-testid="database-cleanup-plan"/, 'Settings DB health must render the cleanup dry-run plan');
assert.match(settingsWorkspace, /data-testid="database-cleanup-item"/, 'Settings DB health must list recovery cleanup items');
assert.match(settingsWorkspace, /data-testid="database-cleanup-status"/, 'Settings DB health must report cleanup preview status');
assert.match(settingsWorkspace, /does not read API keys|redacted/i, 'Settings DB health text must tell users diagnostics are redacted');
assert.match(settingsWorkspace, /does not delete or move files/i, 'Settings cleanup preview must be visibly non-destructive');
assert.match(settingsWorkspace, /write_probe/, 'Settings DB health must show write-probe status');

assert.match(beeStrip, /isDugBeeDatabaseHealthQuestion/, 'DugBee must detect database/startup health questions locally');
assert.match(beeStrip, /get_database_health_report/, 'DugBee DB health answers must use the real DB health report');
assert.match(beeStrip, /summarizeDugBeeDatabaseHealth/, 'DugBee must summarize DB health instead of inventing status');
assert.match(beeStrip, /dugbee_database_health/, 'DugBee DB health answers must be logged with a distinct source');
assert.match(beeStrip, /system:database-health/, 'DugBee DB health answers must use a distinct intent');

assert.equal(
  packageJson.scripts['test:db-health'],
  'node scripts/test_db_health_contract.cjs',
  'package.json must expose the DB health contract test'
);

const pressureFixture = path.join(root, 'scripts', 'test_db_filesystem_pressure.py');
assert.ok(fs.existsSync(pressureFixture), 'DB health must include a live SQLite filesystem-pressure fixture');

const pythonCandidates = [];
for (const envName of ['MOREAI_TEST_PYTHON', 'PYTHON']) {
  if (process.env[envName]) {
    pythonCandidates.push([process.env[envName], [pressureFixture], envName]);
  }
}
if (process.platform === 'win32' && process.env.USERPROFILE) {
  pythonCandidates.push([
    path.join(process.env.USERPROFILE, '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'python', 'python.exe'),
    [pressureFixture],
    'bundled Codex Python',
  ]);
}
pythonCandidates.push(
  ...(process.platform === 'win32'
    ? [
        ['py', ['-3', pressureFixture], 'py launcher'],
        ['python', [pressureFixture], 'python'],
      ]
    : [
        ['python3', [pressureFixture], 'python3'],
        ['python', [pressureFixture], 'python'],
      ])
);

let pressureResult = null;
let pressureCommand = null;
const pressureFailures = [];
for (const [command, args, label] of pythonCandidates) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error && result.error.code === 'ENOENT') {
    pressureFailures.push(`${label}: not found`);
    continue;
  }
  if (result.status !== 0) {
    pressureFailures.push(
      `${label}: exited ${result.status ?? 'without status'}\n${result.stdout || ''}${result.stderr || ''}`.trim()
    );
    continue;
  }
  pressureResult = result;
  pressureCommand = [command, ...args].join(' ');
  break;
}

if (!pressureResult) {
  throw new Error(
    'Python with sqlite3 is required for the live DB filesystem-pressure fixture.\n' +
      pressureFailures.join('\n\n')
  );
}
if (pressureResult.stdout.trim()) {
  console.log(pressureResult.stdout.trim());
}

console.log('PASS: DB health contract covers shared SQLite opening, reversible write probes, stable recovery names, redacted diagnostics, non-panicking maintenance stats, key-store degraded state, and recovery cleanup dry runs.');
