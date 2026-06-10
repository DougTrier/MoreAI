const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const sourcePath = path.join(libRoot, 'coeSpeechPolicy.ts');
const source = fs.readFileSync(sourcePath, 'utf8');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const chatWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'ChatWorkspace.tsx'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function transpile(sourceText) {
  return ts.transpileModule(sourceText, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

const mod = { exports: {} };
vm.runInNewContext(transpile(source), {
  module: mod,
  exports: mod.exports,
  require,
  console,
}, { filename: sourcePath });

const {
  COE_DUAL_CHANNEL_OUTPUT_GUIDANCE,
  applyCoeSpeechPolicy,
  buildCoeDualChannelPromptBlock,
  classifyCoeSpeechContent,
  prepareCoeSpeechEventText,
} = mod.exports;

function assertSpeechSafe(label, speechText) {
  assert.ok(!/```/.test(speechText), `${label}: speech must not contain code fences`);
  assert.ok(!/"debug_context"|"recent_errors"|"tool_call"|"arguments"/i.test(speechText), `${label}: speech must not contain raw tool payload keys`);
  assert.ok(!/^diff --git\b|^@@\s|^\+\+\+\s|^---\s/m.test(speechText), `${label}: speech must not contain diff markers`);
  assert.ok(!/Traceback \(most recent call last\)|^\s*at\s+\S+/m.test(speechText), `${label}: speech must not contain stack traces`);
  assert.ok(!/^PS\s+[A-Z]:\\.*>|^\$\s+\S+/m.test(speechText), `${label}: speech must not contain shell prompts`);
}

const codeBlock = applyCoeSpeechPolicy('Here is the patch:\n```ts\nconst answer = 42;\nexport function run() { return answer; }\n```');
assert.ok(codeBlock.blocked, 'Code blocks must be blocked from speech');
assert.ok(codeBlock.blockedReasons.includes('code_block'), 'Code block reason must be reported');
assertSpeechSafe('code block', codeBlock.speechText);

const rawJson = applyCoeSpeechPolicy(JSON.stringify({
  debug_context: {
    recent_errors: ['Failed to get audio devices'],
    recent_logs: ['[Chat] execute_prompt model_ids'],
  },
  output_text: 'raw payload',
}, null, 2));
assert.ok(rawJson.blockedReasons.includes('raw_json'), 'Raw JSON must be classified');
assert.ok(rawJson.blockedReasons.includes('raw_tool_payload'), 'Tool payload JSON must be classified');
assertSpeechSafe('raw json', rawJson.speechText);

const diff = applyCoeSpeechPolicy(`diff --git a/src/App.tsx b/src/App.tsx
@@ -1,3 +1,4 @@
-const oldValue = true;
+const newValue = true;`);
assert.ok(diff.blockedReasons.includes('file_diff'), 'File diffs must be classified');
assertSpeechSafe('diff', diff.speechText);

const stack = applyCoeSpeechPolicy(`TypeError: Cannot read properties of undefined
    at renderApp (G:\\More AI by Trier OS\\src\\App.tsx:42:13)
    at HTMLButtonElement.onclick (http://localhost:1420/src/App.tsx:55:9)`);
assert.ok(stack.blockedReasons.includes('stack_trace'), 'Stack traces must be classified');
assertSpeechSafe('stack trace', stack.speechText);

const shell = applyCoeSpeechPolicy(`PS G:\\More AI by Trier OS> npm run build
Exit code: 1
Output:
error TS2322: Type mismatch`);
assert.ok(shell.blockedReasons.includes('shell_output'), 'Shell output must be classified');
assertSpeechSafe('shell output', shell.speechText);

const table = applyCoeSpeechPolicy(`| Layer | Status |
| --- | --- |
| Voice | Failing |
| Chat | Passing |`);
assert.ok(table.blockedReasons.includes('raw_table'), 'Raw markdown tables must be classified');
assertSpeechSafe('table', table.speechText);

const mixed = applyCoeSpeechPolicy('I found the issue. ```tsx\nreturn <Broken />;\n``` The fix belongs in the work panel.', { maxWords: 40 });
assert.ok(mixed.workChannelRequired, 'Mixed output must require the work channel');
assert.ok(mixed.speechText.includes('I found the issue'), 'Mixed output should preserve natural explanation');
assertSpeechSafe('mixed output', mixed.speechText);

const streamingBlocked = prepareCoeSpeechEventText('```ts\nconst noisy = true;\n```', { streaming: true });
assert.equal(streamingBlocked, '', 'Streaming TTS should drop fully blocked work chunks');

assert.deepEqual(JSON.parse(JSON.stringify(classifyCoeSpeechContent('Plain natural answer.'))), [], 'Plain speech must stay unblocked');
assert.ok(COE_DUAL_CHANNEL_OUTPUT_GUIDANCE.includes('Work channel'), 'Guidance must define work channel');
assert.ok(COE_DUAL_CHANNEL_OUTPUT_GUIDANCE.includes('Speech channel'), 'Guidance must define speech channel');
assert.ok(buildCoeDualChannelPromptBlock().includes('Do not read code blocks'), 'Prompt block must include speech guard');

assert.ok(beeStripSource.includes("import { applyCoeSpeechPolicy } from '../lib/coeSpeechPolicy'"), 'BeeStrip must import speech policy');
assert.ok(beeStripSource.includes('applyCoeSpeechPolicy(rawText'), 'BeeStrip TTS gateway must apply policy to raw text');
assert.ok(beeStripSource.includes('detail.speechText ?? text'), 'BeeStrip must prefer filtered speechText on full responses');
assert.ok(beeStripSource.includes('speechText ?? text'), 'BeeStrip must guard sentence and chat response events');

assert.ok(chatWorkspaceSource.includes('buildCoeDualChannelPromptBlock'), 'ChatWorkspace system prompt must include dual-channel guidance');
assert.ok(chatWorkspaceSource.includes('prepareCoeSpeechEventText'), 'ChatWorkspace streaming events must prepare speech text');
assert.ok(chatWorkspaceSource.includes('speechText: speechPolicy.speechText'), 'ChatWorkspace full response events must carry speechText');
assert.ok(chatWorkspaceSource.includes('dispatchBeeChatSentence'), 'ChatWorkspace must centralize streaming speech dispatch');

assert.equal(packageJson.scripts['test:coe-speech'], 'node scripts/test_coe_speech_policy_contract.cjs');

console.log('COE speech policy contract OK (dual-channel output, TTS guard, work-channel preservation)');
