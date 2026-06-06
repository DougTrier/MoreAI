const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const agentTools = fs.readFileSync(path.join(root, 'src-tauri/src/commands/agent_tools.rs'), 'utf8');

assert.ok(
  agentTools.includes('const CHECKPOINT_EVERY_TURNS: u32 = 5;'),
  'agent loop must checkpoint often enough for long-running audits to resume',
);
assert.ok(
  agentTools.includes('const AUDIT_FILE_READ_CHECKPOINT: usize = 20;'),
  'audit sessions must retain explicit file-read checkpoint cadence',
);
assert.ok(
  agentTools.includes('turns_made % CHECKPOINT_EVERY_TURNS == 0'),
  'agent loop must use the checkpoint cadence constant',
);

const forbiddenStopMarkers = [
  'STOP after 20 file reads',
  '20 distinct files read. Produce your final report now. Do not read more files.',
  'Stop reading files immediately.',
  'Do not call read_file or outline_file again.',
];

for (const marker of forbiddenStopMarkers) {
  assert.ok(!agentTools.includes(marker), `audit agent must not retain hard-stop marker: ${marker}`);
}

const checkpointOccurrences = (agentTools.match(/\[AUDIT CHECKPOINT\]/g) ?? []).length;
assert.ok(
  checkpointOccurrences >= 2,
  'both sequential and parallel tool paths must emit audit checkpoint reminders',
);
assert.ok(
  agentTools.includes('continue in focused batches until the requested audit scope is covered'),
  'audit system prompt must tell agents to continue full-scope audits in batches',
);
assert.ok(
  agentTools.includes('n % AUDIT_FILE_READ_CHECKPOINT == 0'),
  'audit checkpoint reminders must recur instead of firing once',
);

console.log('IDE agent audit contract OK');
