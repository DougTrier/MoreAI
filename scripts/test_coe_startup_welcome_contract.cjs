const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const sourcePath = path.join(libRoot, 'coeStartupWelcomeContract.ts');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const appCss = fs.readFileSync(path.join(root, 'src', 'App.css'), 'utf8');
const talkToSource = fs.readFileSync(path.join(root, 'src', 'components', 'TalkToSelector.tsx'), 'utf8');
const settingsSource = fs.readFileSync(path.join(root, 'src', 'components', 'SettingsWorkspace.tsx'), 'utf8');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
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
    Date: { now: () => 0 },
    Math,
    Set,
    String,
    JSON,
  }, { filename: sourcePath });
  return mod.exports;
}

const {
  COE_ACTIVE_STORAGE_KEY,
  COE_BRAIN_ID_STORAGE_KEY,
  COE_BRAIN_MODE_STORAGE_KEY,
  COE_STARTUP_DISMISSED_SESSION_KEY,
  COE_STARTUP_HARDWARE_SUMMARY_KEY,
  COE_STARTUP_QUIET_MODE_KEY,
  COE_STARTUP_RECEPTION_BRAIN_ID,
  COE_STARTUP_RECEPTION_BRAIN_LABEL,
  COE_STARTUP_RESPONSE_TARGET_MS,
  COE_STARTUP_SEEN_KEY,
  COE_STARTUP_WELCOME_CHOICE_EVENT,
  COE_STARTUP_WELCOME_EVENT,
  buildCoeStartupContextFromStorage,
  buildCoeStartupWelcomeModel,
  canStartupReceptionDeskAnswer,
  choiceToStartupAction,
  readCoeStartupActiveState,
  readCoeStartupBrainId,
  readCoeStartupBrainMode,
  readCoeStartupQuietMode,
  redactStartupWelcomeText,
  requiresStartupSpecialistEscalation,
} = loadContract();

assert.equal(COE_STARTUP_WELCOME_EVENT, 'coe:startup-welcome');
assert.equal(COE_STARTUP_WELCOME_CHOICE_EVENT, 'coe:startup-welcome-choice');
assert.equal(COE_STARTUP_RESPONSE_TARGET_MS, 1000);
assert.equal(COE_STARTUP_RECEPTION_BRAIN_ID, 'bitnet');
assert.equal(COE_STARTUP_RECEPTION_BRAIN_LABEL, 'BitNet Reception Desk');

const fresh = buildCoeStartupWelcomeModel({ phraseSeed: 0 });
assert.equal(fresh.shouldShow, true);
assert.equal(fresh.firstTime, true);
assert.equal(fresh.title, 'Welcome to More AI.');
assert.ok(fresh.speechText.includes("I'm DugBee"));
assert.ok(fresh.speechText.includes("checking this computer's AI setup"));
assert.ok(fresh.speechText.includes('What would you like to do today?'));
assert.equal(JSON.stringify(fresh.choices.map((choice) => choice.id)), JSON.stringify([
  'play_battleship',
  'compare_ai_models',
  'set_up_ai',
  'guided_tour',
  'build_something',
  'just_explore',
]));
assert.equal(JSON.stringify(fresh.receptionBrain), JSON.stringify({
  brainId: 'bitnet',
  label: 'BitNet Reception Desk',
  defaultMode: 'dedicated',
}));
assert.equal(JSON.stringify(fresh.safety), JSON.stringify({
  actsWithoutExplicitIntent: false,
  writesDuringWelcome: false,
  callsProvidersDuringWelcome: false,
  mentionsCredentials: false,
}));

const returning = buildCoeStartupWelcomeModel({
  userName: 'Doug',
  hasSeenWelcome: true,
  activeProjectNames: ['More AI', 'Client Proposal'],
  unfinishedDocumentNames: ['COE spec draft'],
  configuredCapabilities: ['Claude configured and ready', 'Local image generation ready'],
  unconfiguredCapabilities: ['Video generation'],
  recentTaskLabel: 'COE roadmap',
  phraseSeed: 0,
});
assert.equal(returning.shouldShow, true);
assert.equal(returning.firstTime, false);
assert.equal(returning.title, 'Welcome back, Doug.');
assert.equal(returning.choices[0].id, 'continue_last_task');
assert.ok(returning.summary.includes('Active project: More AI'));
assert.ok(returning.summary.includes('Unfinished document or session: COE spec draft'));
assert.ok(returning.summary.includes('Claude configured and ready'));
assert.ok(returning.summary.includes('Video generation not set up yet'));

const quiet = buildCoeStartupWelcomeModel({ quietMode: true, hasSeenWelcome: true });
assert.equal(quiet.shouldShow, false);
assert.equal(quiet.speechText, '');

assert.equal(choiceToStartupAction('guided_tour').action, 'guided_tour');
assert.equal(choiceToStartupAction('play_battleship').action, 'play_battleship');
assert.ok(choiceToStartupAction('play_battleship').notice.includes('Battleship quick play'));
assert.equal(choiceToStartupAction('compare_ai_models').action, 'compare_ai_models');
assert.ok(choiceToStartupAction('compare_ai_models').notice.includes('only the models this computer can realistically use'));
assert.equal(choiceToStartupAction('build_something').action, 'focus_prompt');
assert.equal(choiceToStartupAction('set_up_ai').action, 'guided_onboarding');
assert.equal(choiceToStartupAction('set_up_ai').submitText, 'I want to set up AI providers and models');
assert.equal(choiceToStartupAction('just_explore').action, 'dismiss');
assert.equal(choiceToStartupAction('continue_last_task', returning).commandText, 'Continue COE roadmap');

const store = new Map();
const read = (key) => store.has(key) ? store.get(key) : null;
const write = (key, value) => store.set(key, value);
assert.equal(readCoeStartupActiveState(read, write), true);
assert.equal(store.get(COE_ACTIVE_STORAGE_KEY), 'true');
store.set(COE_ACTIVE_STORAGE_KEY, 'false');
assert.equal(readCoeStartupActiveState(read, write), false);
assert.equal(readCoeStartupBrainMode(read, write), 'dedicated');
assert.equal(store.get(COE_BRAIN_MODE_STORAGE_KEY), 'dedicated');
assert.equal(readCoeStartupBrainId(read, write), 'bitnet');
assert.equal(store.get(COE_BRAIN_ID_STORAGE_KEY), 'bitnet');
store.set(COE_STARTUP_QUIET_MODE_KEY, 'true');
assert.equal(readCoeStartupQuietMode(read), true);

store.set(COE_STARTUP_SEEN_KEY, 'true');
store.set('more_ai_user_name', 'Doug');
store.set('project_active_name', 'More AI');
store.set('doc_creator_recent_document', 'Speech notes');
store.set('bee_talk_to_label', 'Claude');
store.set(COE_STARTUP_HARDWARE_SUMMARY_KEY, 'This computer is set up for lightweight local AI.');
store.set('coe_startup_recent_task', 'Phase 14H');
const context = buildCoeStartupContextFromStorage(read);
assert.equal(context.userName, 'Doug');
assert.ok(context.activeProjectNames.includes('More AI'));
assert.ok(context.unfinishedDocumentNames.includes('Speech notes'));
assert.ok(context.configuredCapabilities.includes('Claude ready'));
assert.equal(context.hardwareSummary, 'This computer is set up for lightweight local AI.');
assert.equal(context.recentTaskLabel, 'Phase 14H');

assert.ok(redactStartupWelcomeText('token=secret123').includes('[REDACTED_SECRET]'));
assert.ok(!redactStartupWelcomeText('sk-proj-abcdefghijklmnopqrstuvwxyz123456').includes('sk-proj-'));
assert.equal(buildCoeStartupWelcomeModel({ phraseSeed: 0, hardwareSummary: 'Local AI is ready.' }).body[1], 'Local AI is ready.');
assert.equal(canStartupReceptionDeskAnswer('Take me to image generation'), true);
assert.equal(canStartupReceptionDeskAnswer('play battle ship'), true);
assert.equal(canStartupReceptionDeskAnswer('compare models'), true);
assert.equal(canStartupReceptionDeskAnswer('what can my computer run'), true);
assert.equal(canStartupReceptionDeskAnswer('What does this button do?'), true);
assert.equal(requiresStartupSpecialistEscalation('Review this code architecture'), true);
assert.equal(requiresStartupSpecialistEscalation('Take me to music'), false);

assert.equal(packageJson.scripts['test:coe-startup'], 'node scripts/test_coe_startup_welcome_contract.cjs');
assert.ok(appSource.includes('data-testid="coe-startup-welcome"'), 'App must render DugBee startup welcome');
assert.ok(appSource.includes('COE_STARTUP_RESPONSE_TARGET_MS'), 'App must schedule startup welcome within the 1s target');
assert.ok(appSource.includes('COE_STARTUP_WELCOME_EVENT'), 'App must emit startup welcome telemetry/event');
assert.ok(appSource.includes('COE_STARTUP_QUIET_MODE_KEY'), 'App must expose one-click quiet startup');
assert.ok(appSource.includes('COE_STARTUP_DISMISSED_SESSION_KEY'), 'App must dismiss the welcome for the renderer session only');
assert.ok(appSource.includes('data-testid="coe-brain-select-inline"'), 'App must expose the dedicated COE Brain selector directly in the command bar');
assert.ok(appSource.includes('COE_BRAIN_CONFIG_EVENT'), 'App must emit a shared COE Brain config event for inline selector changes');
assert.ok(appSource.includes('isDugBeeBuiltInCoeBrain'), 'App must treat DugBee built-in COE skills as ready instead of prewarming');
assert.ok(appCss.includes('.coe-command-bar__mode option'), 'COE permission dropdown options must use readable dark styling');
assert.ok(appCss.includes('color-scheme: dark'), 'COE selects must request dark native option rendering');
assert.ok(talkToSource.includes('readCoeStartupActiveState'), 'TalkToSelector must default COE active through the startup contract');
assert.ok(talkToSource.includes('COE_STARTUP_RECEPTION_BRAIN_ID'), 'TalkToSelector must default dedicated COE brain to BitNet');
assert.ok(talkToSource.includes('COE_BRAIN_CONFIG_EVENT'), 'TalkToSelector must listen for inline COE Brain config changes');
assert.ok(talkToSource.includes('calculateTalkToMenuPosition'), 'TalkToSelector menu must recalculate a viewport-clamped position');
assert.ok(talkToSource.includes('const visualViewport = window.visualViewport'), 'TalkToSelector menu must clamp against the visible viewport');
assert.ok(talkToSource.includes('const left = clampNumber(anchorRect.left'), 'TalkToSelector menu must align from the left edge of the Talk To control');
assert.ok(talkToSource.includes("window.addEventListener('resize'"), 'TalkToSelector menu must track window resize while open');
assert.ok(talkToSource.includes('window.visualViewport?.addEventListener'), 'TalkToSelector menu must track visual viewport movement while open');
assert.ok(talkToSource.includes('width: menuPos.width'), 'TalkToSelector menu must use the calculated width so it cannot grow off screen');
assert.ok(talkToSource.includes('maxHeight: menuPos.maxHeight'), 'TalkToSelector menu must clamp height to stay on screen');
assert.ok(settingsSource.includes('dugbee-startup-settings'), 'Settings must expose DugBee startup behavior');
assert.ok(settingsSource.includes('dugbee-quiet-mode-toggle'), 'Settings must expose quiet startup toggle');
assert.ok(beeStripSource.includes("window.addEventListener('coe:speak-text'"), 'BeeStrip must speak startup welcome text through DugBee TTS');

console.log('COE startup welcome contract OK (DugBee greeting, BitNet reception desk, quiet mode, safety, settings wiring)');
