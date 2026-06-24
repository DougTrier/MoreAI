const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'src', 'lib', 'dugbeeFirstExperienceContract.ts');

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
    Math,
    String,
    JSON,
  }, { filename: sourcePath });
  return mod.exports;
}

const contract = loadContract();
const {
  DUGBEE_BATTLESHIP_QUICKPLAY_EVENT,
  DUGBEE_BATTLESHIP_QUICKPLAY_SESSION_KEY,
  DUGBEE_MODEL_COMPARISON_EVENT,
  DUGBEE_MODEL_COMPARISON_SESSION_KEY,
  buildDugBeeBattleshipPublicAnswer,
  buildDugBeeCapabilitySummary,
  buildDugBeeModelComparisonPlan,
  normalizeDugBeeFirstExperienceText,
  resolveDugBeeFirstExperienceIntent,
  selectDugBeeBattleshipCommentary,
  shouldDugBeeCommentateBattleship,
} = contract;

assert.equal(DUGBEE_BATTLESHIP_QUICKPLAY_EVENT, 'dugbee:battleship-quickplay');
assert.equal(DUGBEE_BATTLESHIP_QUICKPLAY_SESSION_KEY, 'dugbee_battleship_quickplay_pending');
assert.equal(DUGBEE_MODEL_COMPARISON_EVENT, 'dugbee:model-comparison');
assert.equal(DUGBEE_MODEL_COMPARISON_SESSION_KEY, 'dugbee_model_comparison_pending');

assert.equal(normalizeDugBeeFirstExperienceText('play battle ship'), 'play battleship');
assert.equal(resolveDugBeeFirstExperienceIntent('DugBee, play battle ship'), 'play_battleship');
assert.equal(resolveDugBeeFirstExperienceIntent('show me how different AIs answer'), 'compare_ai_models');
assert.equal(resolveDugBeeFirstExperienceIntent('what can my computer run'), 'hardware_capability');
assert.equal(resolveDugBeeFirstExperienceIntent('open settings'), 'none');

const localModel = {
  id: 'local-a',
  display_name: 'Local A',
  provider_type: 'ollama',
  source_class: 'local_llm',
  enabled: true,
  selection_status: 'selectable',
  health_status: 'online',
};
const localModelB = { ...localModel, id: 'local-b', display_name: 'Local B' };
const onlineModel = {
  id: 'online-a',
  display_name: 'Online A',
  provider_type: 'openrouter',
  source_class: 'online_api',
  enabled: true,
  selection_status: 'selectable',
  health_status: 'online',
  api_key_ref: 'direct_key_openrouter',
  input_cost_per_mtok: 0.15,
};
const blockedOnline = {
  ...onlineModel,
  id: 'online-blocked',
  display_name: 'Online Blocked',
  selection_status: 'blocked',
};

assert.equal(buildDugBeeCapabilitySummary({ hardware: { has_gpu: false }, models: [] }).tier, 0);
assert.equal(buildDugBeeCapabilitySummary({ hardware: { has_gpu: false }, models: [localModel] }).tier, 1);
assert.equal(buildDugBeeCapabilitySummary({
  hardware: { has_gpu: true, vram_total_mb: 6144 },
  models: [localModel],
}).tier, 2);
assert.equal(buildDugBeeCapabilitySummary({
  hardware: { has_gpu: true, vram_total_mb: 12288 },
  models: [localModel],
}).tier, 3);
assert.equal(buildDugBeeCapabilitySummary({
  hardware: { has_gpu: false },
  models: [onlineModel],
}).tier, 4);
assert.equal(buildDugBeeCapabilitySummary({
  hardware: { has_gpu: true, vram_total_mb: 12288 },
  models: [localModel, onlineModel],
}).canAiCaptainMode, true);

assert.equal(JSON.stringify(buildDugBeeModelComparisonPlan([], {}).selectedModelIds), '[]');
assert.equal(buildDugBeeModelComparisonPlan([localModel], {}).mode, 'single');
assert.equal(buildDugBeeModelComparisonPlan([localModel, localModelB], {}).mode, 'dual');
assert.equal(buildDugBeeModelComparisonPlan([localModel, localModelB, onlineModel], {}).mode, 'dual');
const onlineAllowed = buildDugBeeModelComparisonPlan([localModel, localModelB, onlineModel], { allowOnlinePreselect: true });
assert.equal(onlineAllowed.mode, 'triple');
assert.equal(onlineAllowed.requiresOnlineApproval, true);
assert.ok(!buildDugBeeModelComparisonPlan([blockedOnline], {}).selectedModelIds.includes('online-blocked'));

assert.equal(shouldDugBeeCommentateBattleship('quiet', 'game_start'), false);
assert.equal(shouldDugBeeCommentateBattleship('minimal', 'player_hit'), false);
assert.equal(shouldDugBeeCommentateBattleship('minimal', 'player_win'), true);
assert.equal(selectDugBeeBattleshipCommentary('game_start', { quiet: true }), null);
assert.ok(selectDugBeeBattleshipCommentary('player_hit', { level: 'talkative' })?.length > 0);
const publicBattleshipState = {
  outcome: 'pending',
  turn_number: 4,
  is_player_turn: true,
  player_shots: { B2: 'hit', B3: 'miss' },
  house_shots: { A1: 'miss', C4: 'hit' },
  house_fleet: [{ name: 'Hidden Carrier', size: 5, positions: ['J10'], hits: ['B2'], sunk: false }],
  player_fleet: [{ name: 'Destroyer', size: 2, positions: ['A1', 'A2'], hits: ['C4'], sunk: false }],
};
const publicAnswer = buildDugBeeBattleshipPublicAnswer(JSON.stringify(publicBattleshipState), 'What should I do?');
assert.ok(/public|untried|adjacent/i.test(publicAnswer), 'Battleship answer should use public board state');
assert.ok(!publicAnswer.includes('J10'), 'Battleship answer must not reveal hidden enemy positions');

const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const chatSource = fs.readFileSync(path.join(root, 'src', 'components', 'ChatWorkspace.tsx'), 'utf8');
const colosseumSource = fs.readFileSync(path.join(root, 'src', 'components', 'ColosseumWorkspace.tsx'), 'utf8');
const startupSource = fs.readFileSync(path.join(root, 'src', 'lib', 'coeStartupWelcomeContract.ts'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

assert.ok(appSource.includes('buildDugBeeCapabilitySummaryFromBootstrap'), 'App must summarize first-run hardware/model capability');
assert.ok(appSource.includes('openDugBeeBattleshipQuickPlay'), 'App must route welcome/intent to Battleship quick play');
assert.ok(appSource.includes('openDugBeeModelComparison'), 'App must route model comparison through the comparison plan');
assert.ok(appSource.includes('resolveDugBeeFirstExperienceIntent'), 'App must resolve first-experience intent before model/delegation routing');
assert.ok(chatSource.includes('DUGBEE_MODEL_COMPARISON_EVENT'), 'Chat must listen for DugBee model comparison events');
assert.ok(chatSource.includes('dugbee-model-comparison-notice'), 'Chat must show DugBee comparison capability notice');
assert.ok(colosseumSource.includes("['monopoly', 'chess', 'battleship']"), 'Battleship must be a first-class CPU/computer game');
assert.ok(colosseumSource.includes("matchType: 'human_cpu'"), 'Battleship quick play must start as human_cpu');
assert.ok(colosseumSource.includes("playerBId: 'cpu'"), 'Battleship quick play must use the built-in computer opponent');
assert.ok(colosseumSource.includes('submit_human_move'), 'Battleship quick play must use human move submission, not model run_next_turn');
assert.ok(colosseumSource.includes('readDugBeeQuietState'), 'Battleship commentary must respect global quiet mode');
assert.ok(colosseumSource.includes('COLOSSEUM_MODEL_TURN_TIMEOUT_MS'), 'Model-driven Colosseum turns must have a timeout');
assert.ok(colosseumSource.includes('buildDugBeeBattleshipPublicAnswer'), 'Battleship questions must answer from public state');
assert.ok(colosseumSource.includes('Play Again'), 'Battleship outcome must offer Play Again');
assert.ok(colosseumSource.includes('Ask DugBee what happened'), 'Battleship outcome must offer a DugBee public-state explanation');
assert.ok(colosseumSource.includes('Try AI Captain Mode'), 'Battleship outcome must offer optional AI Captain Mode');
assert.ok(colosseumSource.includes('initialMatchType'), 'AI Captain Mode must open the modal in the model-driven match type');
assert.ok(colosseumSource.includes('model turns can be slower'), 'AI Captain Mode must warn that model turns can be slower');
assert.ok(startupSource.includes('play_battleship'), 'Startup choices must include Battleship');
assert.ok(startupSource.includes('compare_ai_models'), 'Startup choices must include model comparison');
assert.equal(packageJson.scripts['test:dugbee-first-experience'], 'node scripts/test_dugbee_first_experience_contract.cjs');

console.log('DugBee first experience contract OK (hardware honesty, Battleship quick play, comparison, intent, commentary)');
