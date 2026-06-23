const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const moduleSources = new Map([
  [path.join(libRoot, 'uiMap.ts'), fs.readFileSync(path.join(libRoot, 'uiMap.ts'), 'utf8')],
  [path.join(libRoot, 'coePermissionModeContract.ts'), fs.readFileSync(path.join(libRoot, 'coePermissionModeContract.ts'), 'utf8')],
  [path.join(libRoot, 'coeSurfaceContract.ts'), fs.readFileSync(path.join(libRoot, 'coeSurfaceContract.ts'), 'utf8')],
  [path.join(libRoot, 'coeCapabilityRegistry.ts'), fs.readFileSync(path.join(libRoot, 'coeCapabilityRegistry.ts'), 'utf8')],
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
  const permissions = loadModule(path.join(libRoot, 'coePermissionModeContract.ts'));
  const surfaceContract = loadModule(path.join(libRoot, 'coeSurfaceContract.ts'));
  const capabilityRegistry = loadModule(path.join(libRoot, 'coeCapabilityRegistry.ts'));

  const {
    COE_PERMISSION_AUDIT_EVENT,
    COE_PANIC_STOP_EVENT,
    COE_PERMISSION_MODE_SEMANTICS,
    buildCoeActionConfirmationPrompt,
    clearCoePermissionAuditEntries,
    getCoePermissionAuditEntries,
    getCoeSurfacePermissionCap,
    modeAllowsCoeAction,
    requestCoePanicStop,
    resolveCoePermissionPolicy,
  } = permissions;

  assert.deepEqual(Object.keys(COE_PERMISSION_MODE_SEMANTICS), ['ask', 'guide', 'draft', 'do', 'play']);
  assert.equal(modeAllowsCoeAction('ask', 'ask'), true, 'Ask mode can answer');
  assert.equal(modeAllowsCoeAction('ask', 'guide'), false, 'Ask mode cannot guide/highlight');
  assert.equal(modeAllowsCoeAction('guide', 'draft'), false, 'Guide mode cannot draft');
  assert.equal(modeAllowsCoeAction('draft', 'do'), false, 'Draft mode cannot apply');
  assert.equal(modeAllowsCoeAction('do', 'do'), true, 'Do mode can apply after confirmation');
  assert.equal(modeAllowsCoeAction('do', 'play'), false, 'Do mode does not grant game-control permissions');
  assert.equal(modeAllowsCoeAction('play', 'play'), true, 'Play mode can interact with games');
  assert.equal(modeAllowsCoeAction('play', 'do'), false, 'Play mode cannot perform OS/app Do actions');

  const draftAction = {
    id: 'music.draft_lyrics',
    label: 'Draft lyrics',
    mode: 'draft',
    safety: 'draft',
  };
  const doAction = {
    id: 'ide.write_file',
    label: 'Write file',
    mode: 'do',
    safety: 'do_confirm',
    requiresConfirmation: true,
    requiredPermissions: ['file_write'],
  };
  const playAction = {
    id: 'colosseum.submit_move',
    label: 'Submit move',
    mode: 'play',
    safety: 'guide',
  };
  const registeredSurface = { surfaceId: 'ide', surfaceLabel: 'IDE', isRegistered: true, metadata: {} };

  assert.equal(resolveCoePermissionPolicy(registeredSurface, draftAction, { mode: 'ask' }).status, 'blocked');
  assert.equal(resolveCoePermissionPolicy(registeredSurface, draftAction, { mode: 'draft' }).status, 'allowed');
  assert.equal(resolveCoePermissionPolicy(registeredSurface, doAction, { mode: 'draft', confirmed: true }).status, 'blocked');
  assert.equal(resolveCoePermissionPolicy(registeredSurface, doAction, { mode: 'do' }).status, 'needs_approval');
  assert.equal(resolveCoePermissionPolicy(registeredSurface, doAction, { mode: 'do', confirmed: true }).status, 'allowed');
  assert.equal(resolveCoePermissionPolicy({ surfaceId: 'colosseum', surfaceLabel: 'AI Colosseum', isRegistered: true, metadata: {} }, playAction, { mode: 'play' }).status, 'allowed');
  assert.equal(resolveCoePermissionPolicy(registeredSurface, playAction, { mode: 'do', confirmed: true }).status, 'blocked');

  const webNoApproval = {
    surfaceId: 'webview',
    surfaceLabel: 'AI WebView',
    isRegistered: true,
    metadata: { webView: { inspectPermission: 'not_requested', actionPermission: 'not_requested' } },
  };
  const webInspectApproved = {
    ...webNoApproval,
    metadata: { webView: { inspectPermission: 'approved', actionPermission: 'not_requested' } },
  };
  const webActionApproved = {
    ...webNoApproval,
    metadata: { webView: { inspectPermission: 'approved', actionPermission: 'approved' } },
  };
  assert.equal(getCoeSurfacePermissionCap(webNoApproval).capMode, 'guide', 'WebView starts capped at Ask/Guide');
  assert.equal(getCoeSurfacePermissionCap(webInspectApproved).capMode, 'draft', 'WebView cap lifts to Draft after inspect approval');
  assert.equal(getCoeSurfacePermissionCap(webActionApproved).capMode, 'do', 'WebView cap lifts to Do after action approval');
  assert.equal(resolveCoePermissionPolicy(webNoApproval, doAction, { mode: 'do', confirmed: true }).status, 'blocked');
  assert.equal(resolveCoePermissionPolicy(webActionApproved, doAction, { mode: 'do' }).status, 'needs_approval');

  clearCoePermissionAuditEntries();
  const unregister = surfaceContract.registerCoeSurfaceAdapter({
    surfaceId: 'apps',
    actions: [doAction],
    actionHandlers: {
      'ide.write_file': (request, context) => ({
        status: 'success',
        actionId: request.actionId,
        surfaceId: context.surfaceId,
        message: 'Write applied.',
      }),
    },
  });

  const needsApproval = await surfaceContract.requestCoeSurfaceAction('apps', {
    actionId: 'ide.write_file',
    mode: 'do',
    intent: 'write a file',
  });
  assert.equal(needsApproval.status, 'needs_approval');
  assert.equal(needsApproval.auditEntry.status, 'needs_approval');

  const approved = await surfaceContract.requestCoeSurfaceAction('apps', {
    actionId: 'ide.write_file',
    mode: 'do',
    intent: 'write a file',
    confirmed: true,
  });
  assert.equal(approved.status, 'success');
  assert.equal(approved.auditEntry.status, 'success');
  assert.equal(getCoePermissionAuditEntries().length, 2, 'Do-mode requests need per-action audit entries');
  unregister();

  const blockedImage = capabilityRegistry.summarizeCoeDelegationDecision(capabilityRegistry.planCoeCapabilityDelegation('generate an image of the dashboard', {
    surfaceId: 'chat',
    permissionMode: 'ask',
  }));
  assert.equal(blockedImage.permissionBlocked, true);
  assert.equal(blockedImage.path, 'answer_directly');
  assert.ok(blockedImage.visibleStatus.includes('Ask mode'), 'Blocked handoff should explain selected mode');

  const confirmedImage = capabilityRegistry.summarizeCoeDelegationDecision(capabilityRegistry.planCoeCapabilityDelegation('generate an image of the dashboard', {
    surfaceId: 'chat',
    permissionMode: 'draft',
    confirmed: true,
  }));
  assert.equal(confirmedImage.path, 'delegate');
  assert.equal(confirmedImage.confirmationSatisfied, true);

  const prompt = buildCoeActionConfirmationPrompt({
    actionLabel: 'Picture Editor / Image Studio',
    actionCategory: 'generation_start',
    reasons: ['Creates or edits image files', 'May spend credits or local compute'],
    intent: 'generate an image of the dashboard',
  });
  assert.ok(prompt.includes('Confirm COE action'));
  assert.ok(prompt.includes('Creates or edits image files'));
  assert.equal(COE_PERMISSION_AUDIT_EVENT, 'coe:permission-audit');
  assert.equal(COE_PANIC_STOP_EVENT, 'coe:panic-stop');
  assert.equal(requestCoePanicStop('test', 'stop test').source, 'test');

  assert.ok(appSource.includes('data-testid="coe-mode-selector"'), 'Command bar must surface current permission mode');
  assert.ok(appSource.includes('aria-label="COE permission mode"'), 'Permission mode selector must stay accessible');
  assert.ok(appSource.includes('data-testid="coe-panic-stop"'), 'Command bar must expose a panic/stop button');
  assert.ok(appSource.includes('window.confirm(buildCoeActionConfirmationPrompt'), 'Command bar must prompt before risky handoffs');
  assert.ok(appSource.includes('COE_PERMISSION_AUDIT_EVENT'), 'App must listen for permission audit entries');
  assert.ok(appSource.includes('requestCoePanicStop'), 'App must dispatch the COE panic/stop event');

  console.log('COE permission modes OK (mode semantics, WebView caps, Do audit, confirmation prompt, panic stop)');
})();
