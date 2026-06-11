const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const contractPath = path.join(libRoot, 'coePlayModeContract.ts');
const source = fs.readFileSync(contractPath, 'utf8');
const colosseumSource = fs.readFileSync(path.join(root, 'src', 'components', 'ColosseumWorkspace.tsx'), 'utf8');
const colosseumCssSource = fs.readFileSync(path.join(root, 'src', 'components', 'ColosseumWorkspace.css'), 'utf8');
const uiMapSource = fs.readFileSync(path.join(root, 'src', 'lib', 'uiMap.ts'), 'utf8');
const capabilitySource = fs.readFileSync(path.join(root, 'src', 'lib', 'coeCapabilityRegistry.ts'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function transpile(tsSource) {
  return ts.transpileModule(tsSource, {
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
}, { filename: contractPath });

const {
  COE_PLAY_ACTIONS,
  COE_PLAY_GUARDRAILS,
  COE_PLAY_ROLES,
  buildCoeGameStateAdapter,
  buildCoePlayModeSafeSummary,
  buildCoePlayModeSnapshot,
  buildCoePlayPrompt,
  canCoeSubmitPlayAction,
  classifyCoePlayIntent,
  detectCoePlayGame,
  detectCoePlayRole,
} = mod.exports;

for (const role of ['opponent', 'teammate', 'coach', 'narrator', 'rules_explainer']) {
  assert.ok(COE_PLAY_ROLES.some((entry) => entry.id === role), `Missing COE Play role ${role}`);
}

for (const actionId of [
  'colosseum.ask_play_state',
  'colosseum.start_play_mode',
  'colosseum.stop_play_mode',
  'colosseum.switch_role',
  'colosseum.explain_rules',
  'colosseum.coach_move',
  'colosseum.narrate_turn',
  'colosseum.play_turn',
]) {
  assert.ok(COE_PLAY_ACTIONS.some((action) => action.id === actionId), `Missing Play action ${actionId}`);
}

assert.ok(COE_PLAY_GUARDRAILS.join(' ').includes('real money'), 'Play guardrails must block real-money actions');
assert.ok(COE_PLAY_GUARDRAILS.join(' ').includes('install files'), 'Play guardrails must block installs');
assert.ok(COE_PLAY_GUARDRAILS.join(' ').includes('settings'), 'Play guardrails must block settings changes');

const wordleMatch = {
  match_id: 'm-wordle',
  game_type: 'wordle',
  match_type: 'human_agent',
  player_a_type: 'human',
  player_a_name: 'You',
  player_b_name: 'House',
  outcome: 'pending',
  total_turns: 2,
  illegal_moves_a: 0,
  state_json: JSON.stringify({
    target: 'CRANE',
    guesses: [{ word: 'SLATE', feedback: [{ letter: 'S', result: 'gray' }] }],
    attempts_used: 1,
    max_attempts: 6,
    phase: 'playing',
    outcome: 'pending',
    turn_number: 2,
    eliminated: ['S'],
    confirmed: [null, null, 'A', null, null],
    misplaced: ['T'],
  }),
  player_value: 1,
  dealer_visible_value: 6,
  phase: 'playing',
  legal_actions: ['type_word'],
  is_complete: false,
  is_session_complete: false,
  recent_turns: [{ turn_number: 1, agent_model: 'human', action: 'SLATE', is_legal: true, strategy_score: 0.4, latency_ms: 12, played_at: 'now' }],
  rounds_total: 1,
  rounds_played: 0,
  agent_role: null,
  agent_role_id: null,
};

const wordleAdapter = buildCoeGameStateAdapter(wordleMatch, [{ id: 'wordle', name: 'Wordle' }]);
assert.equal(wordleAdapter.adapterId, 'play.wordle.v1');
assert.ok(wordleAdapter.redactedKeys.includes('target'));
assert.ok(!JSON.stringify(wordleAdapter.publicState).includes('CRANE'), 'Wordle target must not be exposed');

const wordleSnapshot = buildCoePlayModeSnapshot({
  activeTab: 'games',
  role: 'coach',
  playModeActive: true,
  activeMatch: wordleMatch,
  games: [{ id: 'wordle', name: 'Wordle' }],
  matchRunning: false,
});
assert.equal(wordleSnapshot.playMode, 'on');
assert.equal(wordleSnapshot.turnState.canSuggest, true);
assert.equal(wordleSnapshot.turnState.canMove, false, 'Coach role must not submit moves');
assert.ok(!buildCoePlayModeSafeSummary(wordleSnapshot).includes('CRANE'), 'Safe summary must not leak hidden target');
assert.match(buildCoePlayPrompt('coach_move', 'what should I do?', wordleSnapshot), /Do not submit a move/);

const teammateSnapshot = buildCoePlayModeSnapshot({
  activeTab: 'games',
  role: 'teammate',
  playModeActive: true,
  activeMatch: wordleMatch,
  games: [{ id: 'wordle', name: 'Wordle' }],
  matchRunning: false,
});
assert.equal(canCoeSubmitPlayAction(teammateSnapshot, 'type_word', false).needsConfirmation, true);
assert.equal(canCoeSubmitPlayAction(teammateSnapshot, 'type_word', true).allowed, true);
assert.equal(canCoeSubmitPlayAction({ ...teammateSnapshot, playMode: 'off' }, 'type_word', true).allowed, false);
assert.equal(canCoeSubmitPlayAction(teammateSnapshot, 'not_legal', true).allowed, false);

const unsafeSnapshot = {
  ...teammateSnapshot,
  legalActions: ['install executable'],
  gameState: { ...teammateSnapshot.gameState, legalActions: ['install executable'] },
};
assert.equal(canCoeSubmitPlayAction(unsafeSnapshot, 'install executable', true).allowed, false);
assert.match(canCoeSubmitPlayAction(unsafeSnapshot, 'install executable', true).blockedReason, /real-money|install|download|settings/i);

const mastermindAdapter = buildCoeGameStateAdapter({
  ...wordleMatch,
  match_id: 'm-mastermind',
  game_type: 'mastermind',
  state_json: JSON.stringify({ secret: ['red', 'blue', 'green', 'yellow'], guesses: [], attempts_used: 0, max_attempts: 10 }),
  legal_actions: ['guess_code'],
}, [{ id: 'mastermind', name: 'Mastermind' }]);
assert.equal(mastermindAdapter.adapterId, 'play.mastermind.v1');
assert.ok(mastermindAdapter.redactedKeys.includes('secret'));
assert.ok(!JSON.stringify(mastermindAdapter.publicState).includes('red'), 'Mastermind secret must not be exposed');

const unoAdapter = buildCoeGameStateAdapter({
  ...wordleMatch,
  match_id: 'm-uno',
  game_type: 'uno',
  state_json: JSON.stringify({
    draw_pile: [{ color: 'red', value: '9' }],
    discard_pile: [{ color: 'blue', value: '5' }],
    current_color: 'blue',
    player_hand: [{ color: 'blue', value: '7' }],
    house_hand: [{ color: 'wild', value: 'wild_draw_four' }],
    is_player_turn: true,
  }),
  legal_actions: ['blue 7', 'draw'],
}, [{ id: 'uno', name: 'UNO' }]);
assert.equal(unoAdapter.publicState.houseHandCount, 1);
assert.ok(!JSON.stringify(unoAdapter.publicState).includes('wild_draw_four'), 'UNO house hand cards must not be exposed');

assert.equal(detectCoePlayRole('be my narrator while I play chess'), 'narrator');
assert.equal(detectCoePlayRole('play against me'), 'opponent');
assert.equal(detectCoePlayGame('take me to chess', [{ id: 'chess', name: 'Chess' }]), 'chess');
assert.equal(classifyCoePlayIntent('stop playing now'), 'stop_play_mode');
assert.equal(classifyCoePlayIntent('explain the rules'), 'explain_rules');

assert.ok(colosseumSource.includes('registerCoeSurfaceAdapter'), 'Colosseum must register a COE surface adapter');
assert.ok(colosseumSource.includes('COE_PLAY_ACTIONS'), 'Colosseum must expose COE Play actions');
assert.ok(colosseumSource.includes('data-testid="colosseum-coe-play-dock"'), 'Colosseum must render the Play mode dock');
assert.ok(colosseumSource.includes("import { createPortal } from 'react-dom'"), 'Colosseum modals must portal to document.body above app chrome');
assert.ok(colosseumSource.includes('document.body'), 'Colosseum modal portals must mount at the document body');
assert.ok(colosseumSource.includes('coe:play_context'), 'Colosseum must emit safe Play context when COE is active');
assert.ok(colosseumSource.includes('colosseum.play_turn'), 'Colosseum must define the play-turn action handler');
assert.ok(colosseumSource.includes('canCoeSubmitPlayAction'), 'Colosseum must enforce Play turn policy before submitting moves');
assert.ok(colosseumSource.includes('BJ_DEALER_CARD_MIN_YF = 0.17'), 'Blackjack dealer cards must default below the top table edge');
assert.ok(colosseumSource.includes('getBlackjackCardScale'), 'Blackjack cards must scale from the measured table image');
assert.ok(colosseumSource.includes('clampBlackjackCardPosition'), 'Blackjack cards must be clamped inside the visible table image');
assert.ok(colosseumSource.includes('--bj-card-scale'), 'Blackjack felt must pass a responsive card scale into CSS');
assert.ok(colosseumCssSource.includes('background-position: center top'), 'Blackjack table image must align to the visible top edge');
assert.ok(colosseumCssSource.includes('transform: scale(var(--bj-card-scale'), 'Blackjack card wrappers must use responsive transform scaling');
assert.ok(!colosseumCssSource.includes('zoom: 1.5'), 'Blackjack cards must not use fixed CSS zoom');
assert.ok(colosseumCssSource.includes('max-height: min(78dvh'), 'Blackjack felt must fit within the app viewport');
assert.ok(colosseumCssSource.includes('max-height: min(10dvh, 112px)'), 'Blackjack turn log must not force the table offscreen');
assert.ok(colosseumCssSource.includes('.bj2-outcome--session_complete'), 'Blackjack must style the session-complete outcome distinctly');
assert.ok(colosseumCssSource.includes('z-index: 46'), 'Blackjack session outcome overlay must render above table cards and scores');
assert.ok(colosseumCssSource.includes('backdrop-filter: blur(8px)'), 'Blackjack outcome overlay must keep text readable over table art');
assert.ok(colosseumCssSource.includes('z-index: 2147483700'), 'Colosseum modal overlays must render above app header and right rail');
assert.ok(colosseumCssSource.includes('align-items: flex-start'), 'Colosseum modal overlays must pin from the visible top edge in small windows');
assert.ok(colosseumCssSource.includes('max-height: calc(100dvh'), 'Colosseum modals must fit within the dynamic viewport height');
assert.ok(colosseumCssSource.includes('grid-template-columns: repeat(auto-fit'), 'Colosseum setup choices must reflow in smaller windows');

assert.ok(uiMapSource.includes('COE Play mode dock'), 'UI map must include the COE Play dock');
assert.ok(uiMapSource.includes('COE Play role selector'), 'UI map must include the Play role selector');
assert.ok(capabilitySource.includes("'game_play'"), 'Capability registry must include game_play task type');
assert.ok(capabilitySource.includes('colosseum.game-play'), 'Capability registry must include Colosseum game-play capability');
assert.equal(packageJson.scripts['test:coe-play'], 'node scripts/test_coe_play_mode_contract.cjs');

console.log('COE Play mode contract OK (roles, state adapters, guardrails, turn policy, Colosseum wiring)');
