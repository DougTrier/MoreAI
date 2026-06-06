const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const editor = fs.readFileSync(path.join(root, 'src/components/IdeEditor.tsx'), 'utf8');
const tauriConfig = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));

const requiredWorkers = [
  'monaco-editor/esm/vs/editor/editor.worker?worker',
  'monaco-editor/esm/vs/language/css/css.worker?worker',
  'monaco-editor/esm/vs/language/html/html.worker?worker',
  'monaco-editor/esm/vs/language/json/json.worker?worker',
  'monaco-editor/esm/vs/language/typescript/ts.worker?worker',
];

for (const workerPath of requiredWorkers) {
  assert.ok(editor.includes(workerPath), `IdeEditor must import ${workerPath}`);
}

assert.ok(!editor.includes('data:application/javascript'), 'Monaco must not use the old data: no-op worker');
assert.ok(!editor.includes('self.onmessage=function(){}'), 'Monaco must not use the old no-op worker body');

for (const label of ['json', 'css', 'scss', 'less', 'html', 'typescript', 'javascript']) {
  assert.ok(editor.includes(`label === '${label}'`), `MonacoEnvironment must route ${label} to a real worker`);
}

const requiredFeatureMarkers = [
  'setDiagnosticsOptions',
  'noSemanticValidation: false',
  'noSyntaxValidation: false',
  'setEagerModelSync?.(true)',
  'jsonDefaults.setDiagnosticsOptions',
  'cssDefaults.setOptions?.({ validate: true })',
  'scssDefaults.setOptions?.({ validate: true })',
  'lessDefaults.setOptions?.({ validate: true })',
  'htmlDefaults.setOptions',
  'formatOnPaste: true',
  'formatOnType: true',
  'quickSuggestions:',
  'parameterHints: { enabled: true',
  'inlayHints: { enabled:',
  'renderValidationDecorations: \'on\'',
  'suggestOnTriggerCharacters: true',
];

for (const marker of requiredFeatureMarkers) {
  assert.ok(editor.includes(marker), `IdeEditor must retain Monaco feature marker: ${marker}`);
}

const csp = tauriConfig.app?.security?.csp ?? '';
const workerSrc = csp
  .split(';')
  .map((part) => part.trim())
  .find((part) => part.startsWith('worker-src ')) ?? '';

assert.ok(workerSrc.includes("'self'"), 'CSP worker-src must allow bundled worker assets');
assert.ok(workerSrc.includes('blob:'), 'CSP worker-src must allow worker-capable bundled libraries');
assert.ok(!workerSrc.includes('data:'), 'CSP worker-src must not allow old data no-op workers');

console.log('Monaco editor contract OK');
