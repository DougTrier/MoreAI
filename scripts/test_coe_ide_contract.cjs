const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const ideEditorSource = fs.readFileSync(path.join(root, 'src', 'components', 'IdeEditor.tsx'), 'utf8');
const ideWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'IdeWorkspace.tsx'), 'utf8');
const fsCommandSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'fs.rs'), 'utf8');
const tauriLibSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const moduleSources = new Map([
  [path.join(libRoot, 'coeIdeContract.ts'), fs.readFileSync(path.join(libRoot, 'coeIdeContract.ts'), 'utf8')],
]);
const moduleCache = new Map();

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function resolveLocalModule(specifier, fromFile) {
  if (!specifier.startsWith('.')) return null;
  const fromDir = path.dirname(fromFile);
  const candidates = [
    path.resolve(fromDir, specifier),
    path.resolve(fromDir, `${specifier}.ts`),
    path.resolve(fromDir, `${specifier}.tsx`),
  ];
  return candidates.find((candidate) => moduleSources.has(candidate)) ?? null;
}

function loadModule(filePath) {
  if (moduleCache.has(filePath)) return moduleCache.get(filePath).exports;
  const source = moduleSources.get(filePath);
  assert.ok(source, `Missing fixture module source: ${filePath}`);

  const mod = { exports: {} };
  moduleCache.set(filePath, mod);
  const localRequire = (specifier) => {
    const localPath = resolveLocalModule(specifier, filePath);
    return localPath ? loadModule(localPath) : require(specifier);
  };

  vm.runInNewContext(transpile(source), {
    module: mod,
    exports: mod.exports,
    require: localRequire,
    console,
  }, {
    filename: filePath,
  });
  return mod.exports;
}

const {
  COE_IDE_ACTIONS,
  buildCoeIdeAgentPrompt,
  buildCoeIdeSafeSummary,
  classifyCoeIdeRequest,
  coeIdeModeForAction,
  requiresCoeIdeConfirmation,
} = loadModule(path.join(libRoot, 'coeIdeContract.ts'));

const actionIds = JSON.parse(JSON.stringify(COE_IDE_ACTIONS.map((action) => action.id)));
assert.deepEqual(actionIds, [
  'ide.ask_current_file',
  'ide.draft_code_change',
  'ide.propose_patch',
  'ide.run_audit',
  'ide.fix_error',
  'ide.write_files',
  'ide.run_command',
], 'COE IDE action IDs must stay deterministic');

for (const action of COE_IDE_ACTIONS) {
  assert.ok(action.label, `${action.id} needs a human-facing label`);
  assert.ok(action.description, `${action.id} needs a description`);
  assert.ok(action.mode, `${action.id} needs a permission mode`);
  assert.ok(action.safety, `${action.id} needs a safety level`);
}

assert.equal(classifyCoeIdeRequest('COE, audit this project'), 'run_audit');
assert.equal(classifyCoeIdeRequest('fix this error in the current file'), 'fix_error');
assert.equal(classifyCoeIdeRequest('prepare a patch proposal'), 'propose_patch');
assert.equal(classifyCoeIdeRequest('draft a React change'), 'draft_code_change');
assert.equal(classifyCoeIdeRequest('what file am I looking at?'), 'ask_current_file');
assert.equal(coeIdeModeForAction('ask_current_file'), 'ask');
assert.equal(coeIdeModeForAction('run_audit'), 'draft');
assert.equal(requiresCoeIdeConfirmation('run_audit'), true);
assert.equal(requiresCoeIdeConfirmation('draft_code_change'), false);

const snapshot = {
  workspacePath: 'G:/More AI by Trier OS',
  activeFilePath: 'G:/More AI by Trier OS/src/App.tsx',
  activeFileName: 'App.tsx',
  cursorLine: 42,
  cursorCol: 7,
  selectedText: 'const value = broken;',
  diagnostics: [
    { severity: 'error', line: 42, column: 7, message: 'Cannot find name broken', source: 'typescript', code: '2304' },
    { severity: 'warning', line: 44, column: 3, message: 'Unused local', source: 'typescript', code: '6133' },
  ],
  agentRunning: true,
  agentCurrentPhase: 'Reading files',
  agentLastAction: 'Inspecting App.tsx',
  agentTurnCount: 3,
  agentToolCallCount: 9,
  lastAgentSummary: 'Found a likely runtime bug and prepared next steps.',
  lastAuditQuality: 8,
  pendingWriteConfirmation: false,
  pendingCommandApproval: true,
  isDirty: true,
  fileError: null,
};

const summary = buildCoeIdeSafeSummary(snapshot);
assert.ok(summary.includes('Active file: G:/More AI by Trier OS/src/App.tsx'), 'Summary must include active file');
assert.ok(summary.includes('line 42, column 7'), 'Summary must include cursor position');
assert.ok(summary.includes('21 characters selected'), 'Summary must include selection length');
assert.ok(summary.includes('1 errors, 1 warnings'), 'Summary must include Monaco diagnostic counts');
assert.ok(summary.includes('write confirmation not pending; command approval pending'), 'Summary must include approval state');
assert.ok(summary.includes('Last agent summary'), 'Summary must include last agent summary');

const auditPrompt = buildCoeIdeAgentPrompt('run_audit', 'COE, audit this project', snapshot);
assert.ok(auditPrompt.includes('Run this as an IDE audit acceptance flow'), 'Audit flow needs acceptance language');
assert.ok(auditPrompt.includes('Start with a short plan'), 'Audit flow must start with a plan');
assert.ok(auditPrompt.includes('preserve progress'), 'Audit flow must mention progress/resume behavior');
assert.ok(auditPrompt.includes('final audit report'), 'Audit flow must require final report');
assert.ok(auditPrompt.includes('Keep file writes disabled'), 'Audit flow must keep writes off by default');
assert.ok(auditPrompt.includes('Keep shell commands disabled'), 'Audit flow must keep commands off by default');

const fixPrompt = buildCoeIdeAgentPrompt('fix_error', 'fix this error', snapshot);
assert.ok(fixPrompt.includes('Active file: G:/More AI by Trier OS/src/App.tsx'), 'Fix flow needs active file');
assert.ok(fixPrompt.includes('Cannot find name broken'), 'Fix flow needs diagnostics');
assert.ok(fixPrompt.includes('SELECTED TEXT'), 'Fix flow needs selected text');
assert.ok(fixPrompt.includes('do not apply them until the user confirms'), 'Fix flow needs approval guardrail');

const patchPrompt = buildCoeIdeAgentPrompt('propose_patch', 'prepare a patch proposal', snapshot);
assert.ok(patchPrompt.includes('[FILE: relative/path]'), 'Patch proposal must use the IDE file proposal path');
assert.ok(patchPrompt.includes('Do not save files'), 'Patch proposal must forbid direct writes');

const askPrompt = buildCoeIdeAgentPrompt('ask_current_file', 'what am I looking at?', snapshot);
assert.ok(askPrompt.includes('Do not modify files'), 'Ask mode must be no-write');
assert.ok(askPrompt.includes('do not write files, run shell commands'), 'Ask prompt must include guardrails');

assert.ok(ideEditorSource.includes('onSelectionChange'), 'IdeEditor must expose selection capture');
assert.ok(ideEditorSource.includes('onDiagnosticsChange'), 'IdeEditor must expose diagnostics capture');
assert.ok(ideEditorSource.includes('onDidChangeCursorSelection'), 'IdeEditor must listen for selection changes');
assert.ok(ideEditorSource.includes('onDidChangeMarkers'), 'IdeEditor must listen for Monaco marker changes');
assert.ok(ideEditorSource.includes('getModelMarkers'), 'IdeEditor must read Monaco diagnostics');

assert.ok(ideWorkspaceSource.includes('registerCoeSurfaceAdapter'), 'IdeWorkspace must register a COE surface adapter');
assert.ok(ideWorkspaceSource.includes('COE_IDE_ACTIONS'), 'IdeWorkspace must advertise IDE COE actions');
assert.ok(ideWorkspaceSource.includes('buildCoeIdeSafeSummary'), 'IdeWorkspace must feed a safe IDE summary into COE');
assert.ok(ideWorkspaceSource.includes('coe:capability-handoff'), 'IdeWorkspace must accept COE capability handoffs');
assert.ok(ideWorkspaceSource.includes('ide-coe-banner'), 'IdeWorkspace must show a visible COE handoff notice');
assert.ok(ideWorkspaceSource.includes('setAgentAllowWrite(false)'), 'COE IDE handoff must default write mode off');
assert.ok(ideWorkspaceSource.includes('setAgentAllowTerminal(false)'), 'COE IDE handoff must default command mode off');
assert.ok(ideWorkspaceSource.includes("localStorage.setItem('agent_auto_approve_cmds', 'false')"), 'COE IDE handoff must disable command auto-approval');
assert.ok(ideWorkspaceSource.includes("setAgentSubMode(useAgentFlow ? 'agent' : 'chat')"), 'COE IDE handoff must route to chat or agent flow intentionally');
assert.ok(ideWorkspaceSource.includes('read_workspace_image_data_url'), 'IDE image previews must use the workspace-bounded data URL command, not raw Monaco text loading');
assert.ok(ideWorkspaceSource.includes('isMissingImagePreviewCommand'), 'IDE image preview must tolerate stale dev backends that do not know the new command yet');
assert.ok(ideWorkspaceSource.includes('falling back to asset preview until restart'), 'IDE image preview fallback must make stale backend behavior explicit');
assert.ok(ideWorkspaceSource.includes('convertFileSrc(targetPath)'), 'IDE image preview must fall back to asset URLs when the running backend has not been restarted');
assert.ok(ideWorkspaceSource.includes('Restart More AI so the IDE can use the new workspace-bounded image preview command'), 'Broken image fallback must tell the user how to recover');
assert.ok(ideWorkspaceSource.includes('handleConductorFileDelete'), 'Conductor Files must expose a physical delete action');
assert.ok(ideWorkspaceSource.includes('handleConductorFileRemove'), 'Conductor Files must expose a remove-from-injection action');
assert.ok(ideWorkspaceSource.includes('ide-conductor-file-delete-btn'), 'Conductor Files delete action must be visible in the UI');
assert.ok(ideWorkspaceSource.includes('ide-conductor-file-remove-btn'), 'Conductor Files remove action must be visible in the UI');
assert.ok(fsCommandSource.includes('pub async fn read_workspace_image_data_url'), 'Backend must expose workspace-bounded image preview data URLs');
assert.ok(fsCommandSource.includes('pub async fn delete_conductor_file'), 'Backend must expose a constrained Conductor file delete command');
assert.ok(fsCommandSource.includes('MAX_IMAGE_PREVIEW_SIZE'), 'Image preview command must cap preview size');
assert.ok(fsCommandSource.includes('image_mime_for_path'), 'Image preview command must validate image file extensions');
assert.ok(tauriLibSource.includes('commands::fs::read_workspace_image_data_url'), 'Image preview command must be registered with Tauri');
assert.ok(tauriLibSource.includes('commands::fs::delete_conductor_file'), 'Conductor file delete command must be registered with Tauri');
assert.ok(ideWorkspaceSource.includes('zIndex: 2147483647'), 'IDE info/help modal must render above global app overlays');

assert.equal(packageJson.scripts['test:coe-ide'], 'node scripts/test_coe_ide_contract.cjs');

console.log('COE IDE contract OK (Monaco context, no-write drafts, approval-required agent handoff)');
