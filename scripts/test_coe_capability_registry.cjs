const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const chatWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'ChatWorkspace.tsx'), 'utf8');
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

const {
  COE_CAPABILITY_HANDOFF_STATUSES,
  CoeCapabilityRegistry,
  DEFAULT_COE_CAPABILITIES,
  buildCoeCapabilityPromptBlock,
  buildCoeCapabilityVisibleStatus,
  planCoeCapabilityDelegation,
  summarizeCoeDelegationDecision,
} = loadModule(path.join(libRoot, 'coeCapabilityRegistry.ts'));

assert.deepEqual([...COE_CAPABILITY_HANDOFF_STATUSES], [
  'progress',
  'completed',
  'failed',
  'partial',
  'needs_user_decision',
], 'COE handoff statuses must remain deterministic');

const requiredTasks = [
  'image_generation',
  'video_generation',
  'document_creation',
  'transcription',
  'code_editing',
  'project_audit',
  'web_browsing',
  'music_creation',
  'voice_work',
  'os_action',
];

for (const taskType of requiredTasks) {
  assert.ok(
    DEFAULT_COE_CAPABILITIES.some((capability) => capability.taskTypes.includes(taskType)),
    `Missing built-in COE capability task type: ${taskType}`,
  );
}

for (const capability of DEFAULT_COE_CAPABILITIES) {
  assert.ok(capability.id, 'Capability must have an id');
  assert.ok(capability.name, `${capability.id} must have a human-facing name`);
  assert.ok(capability.description, `${capability.id} must describe what it does`);
  assert.ok(Array.isArray(capability.aliases) && capability.aliases.length >= 3, `${capability.id} needs aliases`);
  assert.ok(Array.isArray(capability.taskTypes) && capability.taskTypes.length >= 1, `${capability.id} needs task types`);
  assert.ok(Array.isArray(capability.requiredInputs) && capability.requiredInputs.length >= 1, `${capability.id} needs required inputs`);
  assert.ok(Array.isArray(capability.outputTypes) && capability.outputTypes.length >= 1, `${capability.id} needs output types`);
  assert.ok(capability.permissionLevel, `${capability.id} needs a permission level`);
  assert.ok(capability.availability, `${capability.id} needs an availability state`);
  assert.ok(capability.safeFailureMessage, `${capability.id} needs a safe failure message`);
}

const imageDecision = planCoeCapabilityDelegation('Please generate an image of a cozy workshop', {
  surfaceId: 'chat',
  activeTab: 'chat',
  selectedBrainId: 'openai_api',
  selectedBrainLabel: 'OpenAI - GPT',
  selectedBrainMode: 'inherit',
  permissionMode: 'draft',
  now: '2026-06-06T00:00:00.000Z',
});
assert.equal(imageDecision.path, 'delegate');
assert.equal(imageDecision.taskType, 'image_generation');
assert.equal(imageDecision.capability.name, 'Picture Editor / Image Studio');
assert.equal(imageDecision.context.originalUserIntent, 'Please generate an image of a cozy workshop');
assert.equal(imageDecision.context.activeSurfaceContext.surfaceId, 'chat');
assert.equal(imageDecision.context.selectedBrain.label, 'OpenAI - GPT');
assert.equal(imageDecision.context.permissionMode, 'draft');
assert.equal(imageDecision.confirmationRequired, true);
assert.equal(imageDecision.confirmationSatisfied, false);
assert.equal(imageDecision.handoff.status, 'needs_user_decision');

const imageSummary = summarizeCoeDelegationDecision(imageDecision);
assert.equal(imageSummary.path, 'delegate');
assert.equal(imageSummary.primarySurfaceId, 'piceditor');
assert.ok(imageSummary.visibleStatus.includes('COE handed this to Picture Editor / Image Studio'));
assert.ok(imageSummary.visibleStatus.includes('pending-confirmation'));
assert.equal(buildCoeCapabilityVisibleStatus(imageSummary), imageSummary.visibleStatus);

const videoSummary = summarizeCoeDelegationDecision(planCoeCapabilityDelegation('Make a video clip from this idea', {
  surfaceId: 'chat',
  selectedBrainLabel: 'current Talk To model',
  permissionMode: 'draft',
}));
assert.equal(videoSummary.path, 'delegate');
assert.equal(videoSummary.taskType, 'video_generation');
assert.equal(videoSummary.primarySurfaceId, 'editor');
assert.ok(videoSummary.capabilityName.includes('Video Editor'));
assert.ok(!videoSummary.safeUserMessage.toLowerCase().includes('cannot'));

const directSummary = summarizeCoeDelegationDecision(planCoeCapabilityDelegation('What am I looking at on this screen?', {
  surfaceId: 'chat',
  permissionMode: 'ask',
}));
assert.equal(directSummary.path, 'answer_directly');
assert.equal(directSummary.taskType, null);

const osSummary = summarizeCoeDelegationDecision(planCoeCapabilityDelegation('Open Photoshop on my computer', {
  surfaceId: 'chat',
  permissionMode: 'do',
}));
assert.equal(osSummary.path, 'explain_unavailable');
assert.equal(osSummary.taskType, 'os_action');
assert.ok(osSummary.safeUserMessage.includes('governed OS action bridge'));
assert.ok(!osSummary.visibleStatus.includes('COE handed this to'), 'Unavailable capability must not fake a handoff');

const fallbackRegistry = new CoeCapabilityRegistry([
  {
    id: 'video.primary-offline',
    name: 'Offline Video Engine',
    description: 'Preferred video engine that is currently unavailable.',
    aliases: ['offline video', 'video engine', 'render engine'],
    taskTypes: ['video_generation'],
    requiredInputs: [{ name: 'prompt', label: 'Prompt', required: true, description: 'Video prompt.' }],
    outputTypes: ['video'],
    permissionLevel: 'draft',
    availability: 'unavailable',
    safeFailureMessage: 'Offline Video Engine is not installed.',
    requiresConfirmation: true,
    confirmationReasons: ['Creates video files'],
    primarySurfaceId: 'editor',
    surfaces: ['editor'],
    priority: 100,
  },
  {
    id: 'video.backup',
    name: 'Backup Video Planner',
    description: 'Backup video planning capability.',
    aliases: ['backup video', 'video planner', 'clip planner'],
    taskTypes: ['video_generation'],
    requiredInputs: [{ name: 'prompt', label: 'Prompt', required: true, description: 'Video prompt.' }],
    outputTypes: ['storyboard'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Backup planner could not prepare a video plan.',
    requiresConfirmation: true,
    confirmationReasons: ['Creates project output'],
    primarySurfaceId: 'editor',
    surfaces: ['editor'],
    priority: 10,
  },
]);
const fallbackDecision = fallbackRegistry.planDelegation('generate video of the app opening', {
  surfaceId: 'chat',
  permissionMode: 'draft',
});
assert.equal(fallbackDecision.path, 'delegate');
assert.equal(fallbackDecision.capability.name, 'Backup Video Planner');
assert.equal(fallbackDecision.unavailableCapabilities[0].name, 'Offline Video Engine');
assert.equal(fallbackDecision.alternatives.length, 1);

const unavailableOnlyRegistry = new CoeCapabilityRegistry([
  {
    id: 'image.offline',
    name: 'Offline Image Engine',
    description: 'Unavailable image engine.',
    aliases: ['offline image', 'image engine', 'draw image'],
    taskTypes: ['image_generation'],
    requiredInputs: [{ name: 'prompt', label: 'Prompt', required: true, description: 'Image prompt.' }],
    outputTypes: ['image'],
    permissionLevel: 'draft',
    availability: 'not_configured',
    safeFailureMessage: 'Offline Image Engine has not been configured.',
    requiresConfirmation: true,
    confirmationReasons: ['Creates image files'],
    primarySurfaceId: 'piceditor',
    surfaces: ['piceditor'],
    priority: 50,
  },
]);
const unavailableOnly = unavailableOnlyRegistry.planDelegation('draw an image of a dashboard', { surfaceId: 'chat' });
assert.equal(unavailableOnly.path, 'explain_unavailable');
assert.ok(unavailableOnly.safeUserMessage.includes('not_configured'));
assert.equal(unavailableOnly.handoff, null);

const promptBlock = buildCoeCapabilityPromptBlock(imageSummary);
assert.ok(promptBlock.includes('COE CAPABILITY ROUTING'));
assert.ok(promptBlock.includes('Do not claim files, images, videos'));
assert.ok(promptBlock.includes('Original user intent: Please generate an image of a cozy workshop'));

assert.ok(appSource.includes('planCoeCapabilityDelegation'), 'App command bar must plan COE capability delegation');
assert.ok(appSource.includes('buildCoeCapabilityVisibleStatus'), 'App command bar must show visible capability status');
assert.ok(appSource.includes('capabilityDecision,'), 'App must pass capability decision through coe:submit-text');
assert.ok(beeStripSource.includes('coe:capability-handoff'), 'BeeStrip must emit visible capability handoff events');
assert.ok(beeStripSource.includes('coe_capability_broker'), 'BeeStrip must log capability broker handoffs');
assert.ok(chatWorkspaceSource.includes('buildCoeCapabilityPromptBlock'), 'ChatWorkspace must inject capability routing into prompts');

console.log('COE capability registry OK (routing, fallback, safe unavailable, visible handoff)');
