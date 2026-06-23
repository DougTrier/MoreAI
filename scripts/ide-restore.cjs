'use strict';
/**
 * ide-restore.cjs — Switch IDE agent files to a specific commit snapshot.
 * Usage:  node scripts/ide-restore.cjs <point>
 *
 * Points:
 *   jun19   — 1971b94  June 19  "Checkpoint release remediation" (recommended first try)
 *   may30a  — 3ae4559  May 30   "Fix 17 IDE agent failure modes"
 *   may30b  — 0517efc  May 30   "IDE agent stuck root causes fixed"
 *   may24   — ef51a90  May 24   "Original agent loop — first ever version"
 *   current — 7f3a05e  Jun 20   Current HEAD / backup state
 *
 * The script only touches the IDE-specific files. Everything else stays unchanged.
 * Run the app normally after switching: npm run tauri -- dev
 */

const { execSync } = require('child_process');
const path = require('path');

const POINTS = {
  jun19:   { hash: '1971b94', label: 'June 19 — Checkpoint release remediation (best first try)' },
  may30a:  { hash: '3ae4559', label: 'May 30a — Fix 17 IDE agent failure modes' },
  may30b:  { hash: '0517efc', label: 'May 30b — IDE agent stuck root causes fixed' },
  may24:   { hash: 'ef51a90', label: 'May 24 — Original agent loop (first version)' },
  current: { hash: '7f3a05e', label: 'Current HEAD — snapshot before DugBee pass' },
};

// Files that travel together as the "IDE agent bundle"
const IDE_FILES = [
  'src-tauri/src/commands/agent_tools.rs',
  'src/components/IdeWorkspace.tsx',
  'src/components/IdeWorkspace.css',
];

const point = (process.argv[2] || '').toLowerCase().trim();

if (!point || point === 'list' || point === '--list') {
  console.log('\nAvailable IDE restore points:\n');
  for (const [key, val] of Object.entries(POINTS)) {
    console.log(`  ${key.padEnd(10)} ${val.hash}  ${val.label}`);
  }
  console.log('\nUsage: node scripts/ide-restore.cjs <point>');
  console.log('Example: node scripts/ide-restore.cjs jun19\n');
  process.exit(0);
}

const target = POINTS[point];
if (!target) {
  console.error(`\nUnknown restore point: "${point}"`);
  console.error('Run with no arguments to see the list.\n');
  process.exit(1);
}

console.log(`\nRestoring IDE files to: ${target.hash} — ${target.label}\n`);

const root = path.resolve(__dirname, '..');
process.chdir(root);

// Restore each file from the target commit
for (const file of IDE_FILES) {
  try {
    execSync(`git show ${target.hash}:${file} > "${file}"`, {
      shell: true,
      stdio: 'inherit',
    });
    console.log(`  ✓  ${file}`);
  } catch (e) {
    // File may not exist at that commit — skip gracefully
    console.log(`  –  ${file} (not present at ${target.hash}, skipped)`);
  }
}

// Also restore lib.rs command registrations if going back far enough
// (older commits may not have the session-tool commands that break the build)
const needsLibClean = ['may24', 'may30a', 'may30b'].includes(point);
if (needsLibClean) {
  console.log('\n  ℹ  Checking lib.rs for stale command registrations...');
  try {
    const libContent = require('fs').readFileSync('src-tauri/src/lib.rs', 'utf8');
    const stale = [
      'commands::agent_tools::list_session_tools',
      'commands::agent_tools::revoke_session_tool',
      'commands::agent_tools::promote_session_tool',
      'commands::agent_tools::import_workspace_tool',
    ];
    let changed = false;
    let cleaned = libContent;
    for (const line of stale) {
      const re = new RegExp(`[ \\t]*${line.replace(/:/g, '::').replace(/:/g, ':')}[^,\\n]*,?\\n`, 'g');
      const next = cleaned.replace(new RegExp(`[ \\t]*${line},[\\r\\n]`, 'g'), '');
      if (next !== cleaned) { cleaned = next; changed = true; }
    }
    if (changed) {
      require('fs').writeFileSync('src-tauri/src/lib.rs', cleaned);
      console.log('  ✓  Removed stale session-tool registrations from lib.rs');
    } else {
      console.log('  ✓  lib.rs is already clean');
    }
  } catch (e) {
    console.log('  ℹ  Could not auto-clean lib.rs — check manually if cargo check fails');
  }
}

console.log(`\nDone. IDE restored to "${point}" (${target.hash}).\n`);
console.log('Next steps:');
console.log('  1. Run: cargo check --manifest-path src-tauri/Cargo.toml');
console.log('  2. If clean: npm run tauri -- dev\n');
