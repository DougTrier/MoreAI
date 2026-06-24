#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const ide = read('src/components/IdeWorkspace.tsx');
const chat = read('src/components/ChatWorkspace.tsx');
const traversal = read('e2e/full-ui-traversal.spec.ts');
const pkg = JSON.parse(read('package.json'));

for (const required of [
  'function fileToBase64(file: File)',
  'Failed to read dropped file.',
  'const importDroppedFiles',
  "invoke('write_file_content'",
  "refreshWorkspaceTree('drag-and-drop import')",
  'Drop files to import into this workspace',
  'onDropFiles={importDroppedFiles}',
  'onDragOver={e =>',
  'e.dataTransfer.dropEffect = \'copy\'',
]) {
  assert.ok(ide.includes(required), `IDE drag/drop import path missing ${required}`);
}

for (const required of [
  'const copyIdeChat',
  'const copyAgentMessage',
  'const copyAgentConversation',
  'navigator.clipboard.writeText(buildAgentConversationMd())',
  'navigator.clipboard.writeText(formatAgentMessageForCopy(msg))',
  'Copy conversation to clipboard',
]) {
  assert.ok(ide.includes(required), `IDE copy/export path missing ${required}`);
}

for (const required of [
  'navigator.clipboard.writeText(lines.join',
  'Copy entire conversation to clipboard',
  'Copy question to clipboard',
  'export markdown',
]) {
  assert.ok(chat.includes(required), `Chat copy/export path missing ${required}`);
}

for (const required of [
  'await writeTextFile(path, content)',
  'await writeTextFile(path, fullReport)',
  "invoke('save_text_file', { path: filePath, content: buildAgentConversationMd() })",
  'Markdown preview',
]) {
  assert.ok(ide.includes(required), `IDE Markdown/save path missing ${required}`);
}

assert.ok(
  !ide.includes('onContextMenu={e => e.preventDefault()}') && !chat.includes('onContextMenu={e => e.preventDefault()}'),
  'IDE/Chat must not globally suppress native right-click context menus',
);

for (const tab of ['Editor', 'Agent', 'Tools', 'Plugins']) {
  assert.ok(traversal.includes(`'${tab}'`), `Full traversal must keep checking IDE ${tab} tab`);
}

assert.equal(
  pkg.scripts['test:release-ui-interactions'],
  'node scripts/test_release_gate_ui_interactions_contract.cjs',
  'package.json must expose test:release-ui-interactions',
);

console.log('Release UI interaction contract OK (IDE drag/drop, copy/export/save affordances, Tools/Plugins traversal)');
