const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const sourcePath = path.join(libRoot, 'coeGuidedOnboardingContract.ts');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const capabilityRegistrySource = fs.readFileSync(path.join(libRoot, 'coeCapabilityRegistry.ts'), 'utf8');
const providerSetupSource = fs.readFileSync(path.join(root, 'src', 'components', 'ProviderMatrix', 'ProviderSetupModal.tsx'), 'utf8');
const settingsSource = fs.readFileSync(path.join(root, 'src', 'components', 'SettingsWorkspace.tsx'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadContract() {
  const mod = { exports: {} };
  vm.runInNewContext(transpile(fs.readFileSync(sourcePath, 'utf8')), {
    module: mod,
    exports: mod.exports,
    require,
    console,
    Date,
  }, { filename: sourcePath });
  return mod.exports;
}

const {
  COE_GUIDED_ONBOARDING_EVENT,
  COE_ONBOARDING_CONFIRMATION_GATES,
  COE_ONBOARDING_CREDENTIAL_POLICY,
  COE_ONBOARDING_MANUAL_OVERRIDE_POLICY,
  COE_ONBOARDING_PROVIDER_DEFINITIONS,
  COE_ONBOARDING_READINESS_LABELS,
  COE_ONBOARDING_READINESS_STATUSES,
  COE_ONBOARDING_SETUP_TIERS,
  COE_PENDING_ONBOARDING_SESSION_KEY,
  buildDefaultReadiness,
  buildGuidedOnboardingPlan,
  classifyGuidedOnboardingRequest,
  completePendingOnboardingIntent,
  containsPotentialProviderCredential,
  getReadinessForRequest,
  recommendLocalModelChoices,
  redactOnboardingSecrets,
} = loadContract();

assert.equal(COE_GUIDED_ONBOARDING_EVENT, 'coe:guided-onboarding-plan');
assert.equal(COE_PENDING_ONBOARDING_SESSION_KEY, 'coe_pending_onboarding_intent');
assert.deepEqual([...COE_ONBOARDING_READINESS_STATUSES], [
  'not_configured',
  'needs_key',
  'key_saved_not_validated',
  'ready',
  'local_runtime_missing',
  'model_download_required',
  'provider_unavailable',
]);
assert.equal(COE_ONBOARDING_READINESS_LABELS.needs_key, 'Needs key');
assert.deepEqual([...COE_ONBOARDING_SETUP_TIERS], ['recommended', 'fast_lightweight', 'highest_quality_supported']);

const requiredProviders = [
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'openrouter',
  'ollama',
  'llama_cpp_bitnet',
  'local_image',
  'openai_images',
  'stability',
  'comfyui',
  'local_video',
  'online_video',
  'local_music',
  'online_music',
  'dugbee_tts',
  'asr_transcription',
  'voice_model',
];

for (const providerId of requiredProviders) {
  const definition = COE_ONBOARDING_PROVIDER_DEFINITIONS.find((item) => item.providerId === providerId);
  assert.ok(definition, `Missing onboarding provider definition: ${providerId}`);
  assert.ok(definition.label, `${providerId} needs a human label`);
  assert.ok(definition.aliases.length >= 2, `${providerId} needs conversational aliases`);
  assert.ok(definition.settingsTarget.surfaceLabel, `${providerId} needs an authoritative setup target`);
}

const chatGptRequest = classifyGuidedOnboardingRequest('I want ChatGPT');
assert.equal(chatGptRequest.kind, 'provider_setup');
assert.equal(chatGptRequest.providerId, 'openai');
assert.equal(chatGptRequest.capability, 'chat');

assert.equal(classifyGuidedOnboardingRequest('I want Claude').providerId, 'anthropic');
assert.equal(classifyGuidedOnboardingRequest('I want Gemini').providerId, 'google');
assert.equal(classifyGuidedOnboardingRequest('I want image generation').capability, 'image');
assert.equal(classifyGuidedOnboardingRequest('I want local image generation').providerId, 'local_image');
assert.equal(classifyGuidedOnboardingRequest('Take me to image editor'), null, 'Navigation-only phrases must stay with DugBee navigation');

const localRec = classifyGuidedOnboardingRequest('What is the best local model I can run on my system?');
assert.equal(localRec.kind, 'local_model_recommendation');
assert.equal(localRec.needsHardwareInspection, true);

const keyLike = 'my api key is sk-proj-abc1234567890abcdefghijklmnopqrstuvwxyz';
assert.equal(containsPotentialProviderCredential(keyLike), true);
const credentialRequest = classifyGuidedOnboardingRequest(keyLike);
assert.equal(credentialRequest.kind, 'credential_guard');
assert.ok(!credentialRequest.query.includes('sk-proj-abc1234567890abcdefghijklmnopqrstuvwxyz'));
assert.ok(redactOnboardingSecrets(`token=${keyLike}`).includes('[REDACTED_API_KEY]'));
assert.ok(!redactOnboardingSecrets(`token=${keyLike}`).includes('sk-proj-abc1234567890abcdefghijklmnopqrstuvwxyz'));

const openAiReadiness = buildDefaultReadiness('openai');
assert.equal(openAiReadiness.status, 'needs_key');
assert.ok(openAiReadiness.settingsTarget.surfaceLabel.includes('Settings'));
assert.equal(openAiReadiness.validation.supported, true);

const readyOpenAi = getReadinessForRequest(chatGptRequest, [{ providerId: 'openai', status: 'ready', reason: 'Validated in Settings.' }]);
assert.equal(readyOpenAi[0].status, 'ready');
assert.equal(readyOpenAi[0].label, 'Ready');

const openAiPlan = buildGuidedOnboardingPlan(chatGptRequest, { now: '2026-06-07T12:00:00.000Z' });
assert.equal(openAiPlan.intentLabel, 'coe:onboarding');
assert.equal(openAiPlan.settingsIsCanonical, true);
assert.ok(openAiPlan.manualOverridePolicy.includes('Settings is the canonical manual configuration surface'));
assert.ok(openAiPlan.response.includes('Current status: Needs key'));
assert.ok(openAiPlan.response.includes('Settings is the canonical manual configuration surface'));
assert.ok(openAiPlan.externalHandoffs.length >= 1);
assert.ok(openAiPlan.externalHandoffs.every((handoff) => handoff.requiresConfirmation === true && handoff.confirmed === false));
assert.ok(openAiPlan.confirmationGates.some((gate) => gate.includes('Open external signup/API-key pages only after user confirmation')));
assert.ok(openAiPlan.confirmationGates.some((gate) => gate.includes('Save API keys only after user confirmation')));
assert.ok(openAiPlan.confirmationGates.some((gate) => gate.includes('Download large local models only after')));
assert.ok(openAiPlan.confirmationGates.some((gate) => gate.includes('Start paid online generation only after')));
assert.ok(openAiPlan.credentialPolicy.includes('redacted from logs'));
assert.ok(openAiPlan.pendingIntent);
assert.equal(openAiPlan.pendingIntent.originalUserGoal, 'I want ChatGPT');
assert.equal(openAiPlan.pendingIntent.setupStep, 'paste_key');

const continuation = completePendingOnboardingIntent(openAiPlan.pendingIntent, true, undefined, '2026-06-07T12:05:00.000Z');
assert.equal(continuation.shouldResume, true);
assert.ok(continuation.response.includes('continue the original task'));
assert.ok(continuation.response.includes('I want ChatGPT'));

const failedContinuation = completePendingOnboardingIntent(openAiPlan.pendingIntent, false, 'The key did not validate.');
assert.equal(failedContinuation.shouldResume, false);
assert.ok(failedContinuation.response.includes('The key did not validate.'));
assert.ok(failedContinuation.response.includes('manual Settings'));

const imageHardware = {
  gpuVendor: 'NVIDIA',
  gpuName: 'RTX test card',
  vramMb: 8192,
  ramMb: 32768,
  diskFreeGb: 100,
  os: 'Windows',
};
const imageChoices = recommendLocalModelChoices('image', imageHardware);
assert.ok(imageChoices.length >= 2, '8 GB image hardware should have safe local choices');
assert.ok(imageChoices.every((choice) => choice.minVramMb <= imageHardware.vramMb), 'Recommendations must respect VRAM limits');
assert.ok(imageChoices.every((choice) => choice.minRamMb <= imageHardware.ramMb), 'Recommendations must respect RAM limits');
assert.ok(!imageChoices.some((choice) => choice.id === 'flux-schnell-q4-local'), 'Do not suggest 12 GB image models on 8 GB hardware');

const highHardwareChoices = recommendLocalModelChoices('image', {
  gpuVendor: 'NVIDIA',
  vramMb: 24576,
  ramMb: 65536,
  diskFreeGb: 200,
});
assert.equal(highHardwareChoices.length, 3, 'Show three setup choices when hardware supports them');
assert.ok(highHardwareChoices.some((choice) => choice.tier === 'recommended'));
assert.ok(highHardwareChoices.some((choice) => choice.tier === 'fast_lightweight'));
assert.ok(highHardwareChoices.some((choice) => choice.tier === 'highest_quality_supported'));

const localImagePlan = buildGuidedOnboardingPlan(classifyGuidedOnboardingRequest('I want local image generation'), {
  hardware: imageHardware,
  now: '2026-06-07T12:10:00.000Z',
});
assert.ok(localImagePlan.response.includes('Hardware considered'));
assert.ok(localImagePlan.choices.every((choice) => !choice.localModel || choice.localModel.minVramMb <= 8192));

const credentialPlan = buildGuidedOnboardingPlan(credentialRequest);
assert.ok(credentialPlan.response.includes('I should not take API keys in chat'));
assert.equal(credentialPlan.pendingIntent, null);
assert.ok(!credentialPlan.response.includes('sk-proj-'));

assert.ok(COE_ONBOARDING_MANUAL_OVERRIDE_POLICY.includes('manual settings always override'));
assert.ok(COE_ONBOARDING_CREDENTIAL_POLICY.includes('approved Settings/onboarding fields'));

assert.equal(packageJson.scripts['test:coe-onboarding'], 'node scripts/test_coe_guided_onboarding_contract.cjs');
assert.ok(beeStripSource.includes('COE_GUIDED_ONBOARDING_EVENT'), 'BeeStrip must dispatch guided onboarding plans');
assert.ok(beeStripSource.includes('COE_PENDING_ONBOARDING_SESSION_KEY'), 'BeeStrip must store pending onboarding intent in session memory');
assert.ok(beeStripSource.includes('redactOnboardingSecrets'), 'BeeStrip must redact key-like text before guided onboarding logs');
assert.ok(capabilityRegistrySource.includes('provider_model_onboarding'), 'COE capability registry must expose provider/model onboarding');
assert.ok(providerSetupSource.includes('save_direct_provider_key'), 'Provider setup modal must write through secure provider key storage');
assert.ok(providerSetupSource.includes('verify_provider_key'), 'Provider setup modal must validate provider keys where available');
assert.ok(settingsSource.includes('AI Model Registry'), 'Manual Settings path must keep AI Registry as the advanced provider surface');

console.log('COE guided onboarding contract OK (provider setup, readiness labels, redaction, pending intent, hardware-safe recommendations)');
