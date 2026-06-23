const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const wake = read('src', 'lib', 'dugbeeWake.ts');
const beeStrip = read('src', 'components', 'BeeStrip.tsx');
const app = read('src', 'App.tsx');
const ide = read('src', 'components', 'IdeWorkspace.tsx');
const ideEditor = read('src', 'components', 'IdeEditor.tsx');
const voiceBargeIn = read('src', 'lib', 'coeVoiceBargeInContract.ts');
const beeCss = read('src', 'components', 'BeeStrip.css');
const ideCss = read('src', 'components', 'IdeWorkspace.css');
const manualBody = read('src', 'i18n', 'manual_body_en.json');
const fsCommands = read('src-tauri', 'src', 'commands', 'fs.rs');
const keyStore = read('src-tauri', 'src', 'key_store.rs');
const tauriLib = read('src-tauri', 'src', 'lib.rs');
const dugBeeBrain = read('src-tauri', 'src', 'commands', 'dugbee_brain.rs');

function keyStoreIncludesSeparateKeysDb() {
  return keyStore.includes('keys.db') &&
    keyStore.includes('API keys are stored in a SEPARATE `keys.db`') &&
    keyStore.includes('CREATE TABLE api_keys');
}

for (const alias of [
  'dugbee',
  'dug bee',
  'dougbee',
  'doug bee',
  'duffbee',
  'duff bee',
  'duffy bee',
  'dugg bee',
  'dug be',
  'dugby',
]) {
  assert.ok(wake.includes(`'${alias}'`), `missing DugBee wake alias: ${alias}`);
}

for (const required of [
  'matchDugBeeAddressPrefix',
  'isDugBeeContinuationReply',
  'DUGBEE_WAKE_NEGATIVE_EXAMPLES',
  'busy bee open the notes',
  'honey bee search the web',
  'queen bee tell me a joke',
  'ok open chat',
  'okay use deepseek',
  'WAKE_COMMAND_RE.test(rest)',
  "word === 'bug'",
]) {
  assert.ok(wake.includes(required), `wake helper missing contract snippet: ${required}`);
}
assert.ok(
  wake.includes("const LEADING_WAKE_FILLERS = new Set(['hey', 'hi', 'hello', 'please'])"),
  'ok/okay must not be idle wake fillers; they are continuation-only',
);
assert.ok(
  !wake.includes('if (start > 0 && WAKE_COMMAND_RE.test(candidate))'),
  'leading filler plus command must not wake DugBee from idle',
);

assert.ok(
  beeStrip.includes("from '../lib/dugbeeWake'"),
  'BeeStrip must use the shared DugBee wake helper',
);
assert.ok(
  app.includes("from './lib/dugbeeWake'"),
  'App navigation parsing must use the shared DugBee wake helper',
);

for (const required of [
  'pendingDugBeeReplyUntilRef',
  'pendingDugBeeActionRef',
  'buildDugBeePendingVoiceAction',
  'Waiting for provider choice',
  'isPotentialHandoffReply',
  'pendingHandoff && !isPotentialHandoffReply',
  "await invoke('dugbee_brain_decline_handoff').catch(() => null);",
  "if (answer.intent.topic === 'weather') clearPendingDugBeeReply();",
  'isDugBeeContinuationReply(text)',
  'isLikelyHandoffProviderReply(cleanedTrimmed)',
  'syncPendingDugBeeReplyFromResponse(answer.response)',
  "kind: 'pending'",
  "kind: 'reply'",
  "'waiting_for_answer'",
  "'execution_started'",
  'bee-pending-reply',
]) {
  assert.ok(beeStrip.includes(required), `BeeStrip pending-answer contract missing: ${required}`);
}

assert.ok(
  dugBeeBrain.includes('let _ = dugbee_brain_decline_handoff();\n    None') &&
    dugBeeBrain.includes('proposal.expires_in_secs'),
  'Rust handoff replies must expire and let fresh local requests continue',
);

for (const required of [
  'DUGBEE_VOICE_STATES',
  "'wake-detected'",
  "'waiting-for-answer'",
  "'executing'",
  "'completed'",
  "'blocked'",
  'DugBeePendingVoiceAction',
  'expectedAnswerType',
  'buildDugBeePendingVoiceAction',
  "'waiting_for_answer'",
  "'execution_started'",
  "'completed'",
  "'blocked'",
  'buildVoiceBargeInCorrectionPrompt',
]) {
  assert.ok(voiceBargeIn.includes(required), `DugBee voice state contract missing: ${required}`);
}
for (const required of [
  'bargeInAwaitingCorrectionRef',
  'window.speechSynthesis?.cancel()',
  'buildVoiceBargeInCorrectionPrompt(cleanedTrimmed, pendingBargeIn.interruptedText)',
]) {
  assert.ok(beeStrip.includes(required), `BeeStrip barge-in contract missing: ${required}`);
}

assert.ok(
  beeStrip.includes('speakReplies: false'),
  'Chat/swarm bridge must keep DugBee speech opt-in for model responses',
);
assert.ok(
  beeStrip.includes("bee:read-chat-response"),
  'Explicit chat response readback bridge must stay intact',
);
assert.ok(beeCss.includes('.bee-pending-reply'), 'pending reply chip CSS missing');

for (const required of [
  'agentAutopilotEnabled',
  'enableAgentAutopilot',
  'setAgentAllowWrite(true)',
  'setAgentAllowTerminal(true)',
  'setAgentPerFileConfirm(false)',
  'setAutoApproveCommands(true)',
  'setAutoApply(true)',
  "workspaceStorageKey(workspacePath, 'agent_autopilot')",
  'AUTOPILOT_PHASES',
  'AUTOPILOT_HARD_STOP_RULES',
  'AUTOPILOT_PLAYWRIGHT_EVIDENCE',
  'appendAgentRunTrace',
  'persistAutopilotRunTrace',
  '.more-ai/agent-traces',
  'redactIdeTraceText',
  '[AUTOPILOT]',
  'Playwright/browser verification',
  'Avoid paid/external web actions unless explicitly approved',
  'ensureIdeLocalModelsReady',
  'ideLocalWarmupReadyRef',
  'ideLocalWarmupStatus',
  'prewarm_ollama_model',
  'dugbee_start_local_brain',
  'centerView',
  'ide-center-view-tabs',
  'ide-agent-canvas',
  'handleWorkspaceDrop',
  'importDroppedFilePaths',
  'import_workspace_file_base64',
  'import_workspace_file_from_path',
  'ideModelBandCollapsed',
  'ide_model_band_collapsed',
  'toggleIdeModelBandCollapsed',
  'ide-model-band-toggle',
  'uniqueDroppedFileName',
  'data-ide-drop-dir',
  "import('@tauri-apps/api/webview')",
  'ide-workspace-drop-hint',
  'isCenterAgentConsoleOpen',
  "rightTab === 'ai' && !isCenterAgentConsoleOpen",
  'ide-agent-canvas-hard-stop',
  'data-testid=\"ide-hard-stop-all\"',
  'copyAgentMessage',
  'copyAgentConversation',
  'saveAgentConversation',
  'buildAgentConversationMd',
  'ide-agent-canvas-copy-message',
  'ide-agent-canvas-icon-btn',
  'Save IDE Agent Conversation',
  'call the IDE tools directly',
  'Do not print JSON tool requests, shell commands, or instructions for the user to run',
]) {
  assert.ok(ide.includes(required), `IDE Autopilot contract missing: ${required}`);
}

assert.ok(
  ideEditor.includes('contextmenu: false') &&
    ideEditor.includes('pasteClipboardIntoEditor') &&
    ideEditor.includes('navigator.clipboard.readText()') &&
    ideEditor.includes("document.execCommand('paste')") &&
    ideEditor.includes('ide-editor-context-menu'),
  'Monaco must expose an explicit right-click Paste command',
);
assert.ok(
    fsCommands.includes('pub async fn import_workspace_file_base64') &&
    fsCommands.includes('MAX_WORKSPACE_IMPORT_SIZE') &&
    fsCommands.includes('unique_import_destination') &&
    fsCommands.includes('check_save_denylist(&destination)?'),
  'workspace drop import command must be bounded, non-overwriting, and denylist-aware',
);
assert.ok(
  fsCommands.includes('pub async fn import_workspace_file_from_path') &&
    fsCommands.includes('source_meta.is_file()') &&
    fsCommands.includes('fs::copy(&source, &normalized_destination)'),
  'native path drop import command must copy only bounded individual files',
);
assert.ok(
  fsCommands.includes('pub async fn write_file_content') &&
    fsCommands.includes('Security violation: path is outside the active workspace.') &&
    fsCommands.includes('check_save_denylist(&path)?'),
  'workspace file writes must be boundary-checked and denylist-aware',
);
assert.ok(
  fsCommands.includes('"keys.db"') &&
    keyStoreIncludesSeparateKeysDb(),
  'API key storage must stay isolated in keys.db and protected from workspace writes',
);
assert.ok(
  tauriLib.includes('commands::fs::import_workspace_file_base64') &&
    tauriLib.includes('commands::fs::import_workspace_file_from_path'),
  'workspace drop import commands must be registered in Tauri invoke handlers',
);

for (const required of [
  '.ide-center-view-tabs',
  '.ide-empty-editor',
  '.ide-agent-canvas',
  '.ide-agent-canvas-composer',
  '.ide-editor-context-menu',
  '.ide-workspace-drop-hint',
  '.ide-main-content--drop-active',
  '.ide-model-band',
  '.ide-model-band-summary-row',
  '.ide-model-band-toggle',
  '.ide-autopilot-toggle',
  '.ide-agent-playwright-badge',
]) {
  assert.ok(ideCss.includes(required), `IDE Autopilot CSS missing: ${required}`);
}

for (const required of [
  'DugBee, Dug Bee, DougBee, Doug Bee',
  'ok, okay, yes, yeah, do it, go ahead, continue, use that',
  'idle, wake-detected, listening, thinking, speaking, waiting-for-answer, executing, completed, or blocked',
  '<strong>Guided</strong> asks before writes',
  '<strong>Autopilot</strong> means one goal should be enough',
  'Use bundled or workspace Playwright/browser verification',
  'Destructive deletes or unclear destructive commands',
  'Writing outside the selected workspace',
  'Paid external services or external web actions',
  'Lazy-start selected local IDE models',
  'understand goal, inspect workspace, make plan, edit, run verification, inspect failures, fix, repeat, and final summary',
  'screenshots, console errors, page errors, failed network requests, DOM state, visible text',
  'Each Autopilot session records a redacted machine-readable trace',
]) {
  assert.ok(manualBody.includes(required), `Manual missing DugBee/IDE final-push guidance: ${required}`);
}

console.log('OK: DugBee wake + IDE Autopilot contract is wired');
