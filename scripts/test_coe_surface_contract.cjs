const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const moduleSources = new Map([
  [path.join(libRoot, 'uiMap.ts'), fs.readFileSync(path.join(libRoot, 'uiMap.ts'), 'utf8')],
  [path.join(libRoot, 'coePermissionModeContract.ts'), fs.readFileSync(path.join(libRoot, 'coePermissionModeContract.ts'), 'utf8')],
  [path.join(libRoot, 'coeSurfaceContract.ts'), fs.readFileSync(path.join(libRoot, 'coeSurfaceContract.ts'), 'utf8')],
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

(async () => {
  const {
    COE_SURFACE_ACTION_STATUSES,
    buildCoeSurfaceContextBlock,
    buildFallbackSurfaceContext,
    getCoeSurfaceContextSync,
    registerCoeSurfaceAdapter,
    requestCoeSurfaceAction,
  } = loadModule(path.join(libRoot, 'coeSurfaceContract.ts'));

  assert.deepEqual([...COE_SURFACE_ACTION_STATUSES], [
    'success',
    'needs_approval',
    'blocked',
    'unavailable',
    'failed',
  ], 'COE surface action statuses must remain deterministic');

  const chatContext = getCoeSurfaceContextSync('chat');
  assert.equal(chatContext.activeTab, 'chat');
  assert.equal(chatContext.surfaceId, 'chat');
  assert.equal(chatContext.registrationState, 'fallback');
  assert.equal(chatContext.isRegistered, false);
  assert.ok(chatContext.safeSummary.includes('Chat'), 'Fallback chat context should use UI map summary');
  assert.ok(chatContext.availableActions.length >= 2, 'Fallback context needs Ask/Guide actions');
  assert.ok(
    chatContext.availableActions.every((action) => ['ask', 'guide'].includes(action.mode)),
    'Unregistered surfaces must expose Ask/Guide actions only',
  );
  for (const field of ['ask', 'guide', 'draft', 'do', 'play']) {
    assert.ok(chatContext.permissionRequirements[field], `Missing permission requirement: ${field}`);
  }

  const unknownContext = buildFallbackSurfaceContext('does-not-exist');
  assert.equal(unknownContext.surfaceId, 'does-not-exist');
  assert.equal(unknownContext.registrationState, 'fallback');
  assert.equal(unknownContext.lastError, null);
  assert.ok(
    unknownContext.safeSummary.includes('Unknown surface'),
    'Unknown surfaces need a safe summary instead of throwing',
  );

  const blockedResult = await requestCoeSurfaceAction('does-not-exist', {
    actionId: 'coe.write_file',
    mode: 'do',
    intent: 'write a file from an unknown surface',
  });
  assert.equal(blockedResult.status, 'blocked');
  assert.ok(blockedResult.message.includes('Only Ask and Guide'), 'Unknown write actions must be blocked clearly');

  const guideResult = await requestCoeSurfaceAction('does-not-exist', {
    actionId: 'coe.ask_surface',
    mode: 'ask',
    intent: 'what can I do here',
  });
  assert.equal(guideResult.status, 'success');
  assert.ok(guideResult.output.safeSummary.includes('Unknown surface'));

  const unregisterMusic = registerCoeSurfaceAdapter({
    surfaceId: 'music',
    actions: [
      {
        id: 'music.draft_lyrics',
        label: 'Draft lyrics',
        description: 'Draft lyrics into the music workspace.',
        mode: 'draft',
        safety: 'draft',
        requiresConfirmation: true,
        humanAliases: ['write lyrics', 'help with a song'],
      },
    ],
    actionHandlers: {
      'music.draft_lyrics': (request, context) => ({
        status: 'success',
        actionId: request.actionId,
        surfaceId: context.surfaceId,
        message: 'Lyrics draft created.',
        output: { title: 'Draft', lines: ['Verse one'] },
      }),
    },
  });

  const musicContext = getCoeSurfaceContextSync('music');
  assert.equal(musicContext.isRegistered, true);
  assert.equal(musicContext.registrationState, 'registered');
  assert.ok(
    musicContext.availableActions.some((action) => action.id === 'music.draft_lyrics'),
    'Registered surfaces must advertise adapter actions',
  );

  const needsApproval = await requestCoeSurfaceAction('music', {
    actionId: 'music.draft_lyrics',
    mode: 'draft',
    intent: 'write lyrics',
  });
  assert.equal(needsApproval.status, 'needs_approval');
  assert.ok(needsApproval.needsApprovalReason, 'Approval result should explain the permission requirement');

  const approved = await requestCoeSurfaceAction('music', {
    actionId: 'music.draft_lyrics',
    mode: 'draft',
    intent: 'write lyrics',
    confirmed: true,
  });
  assert.equal(approved.status, 'success');
  assert.equal(approved.output.lines[0], 'Verse one');

  unregisterMusic();
  assert.equal(getCoeSurfaceContextSync('music').registrationState, 'fallback');

  const contextBlock = buildCoeSurfaceContextBlock('unknown-surface');
  assert.ok(contextBlock.includes('COE SURFACE CONTEXT'));
  assert.ok(contextBlock.includes('Ask/Guide only'), 'Prompt context must state unknown-surface guardrails');
  assert.ok(contextBlock.includes('Draft, Do, and Play actions are blocked'));

  console.log('COE surface contract OK (fallback guardrails, adapter registry, action statuses)');
})();
