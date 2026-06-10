import type { CoeSurfaceAction } from './coeSurfaceContract';

export type CoePlayRole = 'opponent' | 'teammate' | 'coach' | 'narrator' | 'rules_explainer';
export type CoePlayModeState = 'off' | 'on';

export interface CoePlayMatchInput {
  match_id: string;
  game_type: string;
  match_type: string;
  player_a_type: string;
  player_a_name: string;
  player_b_name: string | null;
  outcome: string;
  total_turns: number;
  illegal_moves_a: number;
  state_json: string;
  player_value: number;
  dealer_visible_value: number;
  phase: string;
  legal_actions: string[];
  is_complete: boolean;
  is_session_complete: boolean;
  recent_turns: Array<{
    turn_number: number;
    agent_model: string;
    action: string;
    is_legal: boolean;
    strategy_score: number;
    latency_ms: number;
    played_at: string;
  }>;
  rounds_total: number;
  rounds_played: number;
  agent_role: string | null;
  agent_role_id: string | null;
}

export interface CoePlayGameInfo {
  id: string;
  name: string;
}

export interface CoeGameStateAdapter {
  gameType: string;
  gameLabel: string;
  adapterId: string;
  summary: string;
  publicState: Record<string, unknown>;
  legalActions: string[];
  redactedKeys: string[];
  hiddenInfoPolicy: string;
}

export interface CoePlayTurnState {
  playModeActive: boolean;
  role: CoePlayRole;
  matchActive: boolean;
  matchRunning: boolean;
  turnOwner: 'human' | 'agent' | 'house' | 'unknown';
  turnOwnerLabel: string;
  canSuggest: boolean;
  canMove: boolean;
  reason: string;
}

export interface CoePlayModeSnapshot {
  playMode: CoePlayModeState;
  role: CoePlayRole;
  activeTab: string;
  matchId: string | null;
  matchType: string | null;
  gameType: string | null;
  gameLabel: string | null;
  opponentLabel: string | null;
  phase: string | null;
  outcome: string | null;
  totalTurns: number;
  rounds: string;
  legalActions: string[];
  recentTurns: string[];
  gameState: CoeGameStateAdapter | null;
  turnState: CoePlayTurnState;
  guardrails: string[];
  lastNotice: string | null;
}

export type CoePlayIntentKind =
  | 'ask_play_state'
  | 'start_play_mode'
  | 'stop_play_mode'
  | 'switch_role'
  | 'explain_rules'
  | 'coach_move'
  | 'narrate_turn'
  | 'play_turn';

export interface CoePlayActionPolicy {
  allowed: boolean;
  needsConfirmation: boolean;
  blockedReason: string | null;
  mode: 'ask' | 'guide' | 'play';
}

export const COE_PLAY_ROLES: Array<{ id: CoePlayRole; label: string; description: string }> = [
  { id: 'opponent', label: 'Opponent', description: 'COE plays as the opposing participant only inside the active game turn loop.' },
  { id: 'teammate', label: 'Teammate', description: 'COE helps choose moves but does not act without confirmation.' },
  { id: 'coach', label: 'Coach', description: 'COE explains options, strategy, and likely tradeoffs.' },
  { id: 'narrator', label: 'Narrator', description: 'COE describes the game state and recent turns without moving.' },
  { id: 'rules_explainer', label: 'Rules Explainer', description: 'COE explains legal moves, win conditions, and edge cases.' },
];

export const COE_PLAY_GUARDRAILS = [
  'COE Play mode is separate from productivity Do mode.',
  'COE may only interact with the active game surface and advertised legal game actions.',
  'COE must not spend real money, buy external goods, install files, download executables, or change application/system settings.',
  'COE must not read hidden answers, hidden decks, hidden opponent hands, or private game-engine fields.',
  'COE must not interrupt a human turn, move while a match is running, or move after a match is complete.',
];

export const COE_PLAY_ACTIONS: CoeSurfaceAction[] = [
  {
    id: 'colosseum.ask_play_state',
    label: 'Ask about Play mode',
    description: 'Answer questions using safe Colosseum game state, role, turn, and legal-action context.',
    mode: 'ask',
    safety: 'ask',
    humanAliases: ['what game is open', 'what is happening in this game', 'current play state'],
  },
  {
    id: 'colosseum.start_play_mode',
    label: 'Start Play mode',
    description: 'Turn on COE Play mode for AI Colosseum without applying game moves.',
    mode: 'play',
    safety: 'guide',
    humanAliases: ['play with me', 'turn on play mode', 'coe play'],
  },
  {
    id: 'colosseum.stop_play_mode',
    label: 'Stop Play mode',
    description: 'Turn off COE Play mode and return Colosseum to normal Ask/Guide behavior.',
    mode: 'play',
    safety: 'guide',
    humanAliases: ['stop play mode', 'stop playing', 'coe stop game'],
  },
  {
    id: 'colosseum.switch_role',
    label: 'Switch Play role',
    description: 'Switch COE between opponent, teammate, coach, narrator, or rules explainer.',
    mode: 'play',
    safety: 'guide',
    humanAliases: ['be my coach', 'be narrator', 'be opponent', 'explain rules'],
  },
  {
    id: 'colosseum.explain_rules',
    label: 'Explain game rules',
    description: 'Explain rules and legal moves from the active game adapter without revealing hidden state.',
    mode: 'guide',
    safety: 'guide',
    humanAliases: ['rules', 'how do i play', 'what moves are legal'],
  },
  {
    id: 'colosseum.coach_move',
    label: 'Coach next move',
    description: 'Suggest possible moves and tradeoffs without submitting a move.',
    mode: 'play',
    safety: 'guide',
    humanAliases: ['what should i do', 'coach me', 'suggest a move'],
  },
  {
    id: 'colosseum.narrate_turn',
    label: 'Narrate turn',
    description: 'Narrate recent turns and the current public game state without moving.',
    mode: 'play',
    safety: 'guide',
    humanAliases: ['narrate', 'tell me what happened', 'read the board'],
  },
  {
    id: 'colosseum.play_turn',
    label: 'Play legal turn',
    description: 'Submit a legal game move only in Play mode, on an allowed turn, with user confirmation.',
    mode: 'play',
    safety: 'do_confirm',
    requiresConfirmation: true,
    humanAliases: ['make this move', 'play this move', 'submit move'],
  },
];

const GAME_LABELS: Record<string, string> = {
  blackjack: 'Blackjack',
  wordle: 'Wordle',
  mastermind: 'Mastermind',
  battleship: 'Battleship',
  uno: 'UNO',
  monopoly: 'Monopoly',
  chess: 'Chess',
};

const GAME_ALIASES: Record<string, string[]> = {
  blackjack: ['blackjack', 'cards', 'twenty one', '21'],
  wordle: ['wordle', 'word game', 'five letter'],
  mastermind: ['mastermind', 'code breaker', 'code game'],
  battleship: ['battleship', 'ship game', 'naval'],
  uno: ['uno', 'card game'],
  monopoly: ['monopoly', 'board game', 'property game'],
  chess: ['chess'],
};

const ROLE_ALIASES: Record<CoePlayRole, string[]> = {
  opponent: ['opponent', 'against you', 'play against me', 'versus me', 'vs me'],
  teammate: ['teammate', 'team mate', 'partner', 'play with me', 'help me play'],
  coach: ['coach', 'coach me', 'strategy', 'suggest a move', 'what should i do'],
  narrator: ['narrator', 'narrate', 'commentator', 'tell me what happened'],
  rules_explainer: ['rules', 'explain rules', 'how do i play', 'legal moves'],
};

function clean(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function clip(value: string, max = 1000): string {
  const text = clean(value);
  return text.length > max ? `${text.slice(0, max - 1)}...` : text;
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseState(stateJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(stateJson);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function countArray(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function safeArray(value: unknown, max = 12): unknown[] {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

function safeObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function cardLabel(card: unknown): string {
  const obj = safeObject(card);
  if (obj.hidden === true) return '[hidden-card]';
  const rank = clean(String(obj.rank ?? ''));
  const suit = clean(String(obj.suit ?? ''));
  return rank || suit ? `${rank}${suit ? ` of ${suit}` : ''}` : '[card]';
}

function buildShipSummary(ship: unknown, exposePositions: boolean): Record<string, unknown> {
  const obj = safeObject(ship);
  return {
    name: obj.name ?? 'ship',
    size: obj.size ?? null,
    hits: countArray(obj.hits),
    sunk: Boolean(obj.sunk),
    positions: exposePositions ? safeArray(obj.positions, 8) : '[hidden]',
  };
}

function redactGenericState(state: Record<string, unknown>): Record<string, unknown> {
  const blocked = /target|secret|deck|draw_pile|house_hand|opponent_hand|hidden|password|token|private/i;
  return Object.fromEntries(
    Object.entries(state)
      .filter(([key]) => !blocked.test(key))
      .slice(0, 18)
      .map(([key, value]) => [key, Array.isArray(value) ? value.slice(0, 12) : value]),
  );
}

function gameLabelFor(gameType: string, games: CoePlayGameInfo[] = []): string {
  return games.find((game) => game.id === gameType)?.name ?? GAME_LABELS[gameType] ?? (gameType || 'Unknown game');
}

export function buildCoeGameStateAdapter(
  match: CoePlayMatchInput | null,
  games: CoePlayGameInfo[] = [],
): CoeGameStateAdapter | null {
  if (!match) return null;
  const gameType = clean(match.game_type) || 'unknown';
  const gameLabel = gameLabelFor(gameType, games);
  const state = parseState(match.state_json);
  const legalActions = [...match.legal_actions];
  const base = {
    gameType,
    gameLabel,
    legalActions,
    hiddenInfoPolicy: 'Only public game state is exposed. Hidden answers, decks, opponent hands, and engine-only target lists are redacted.',
  };

  if (gameType === 'blackjack') {
    const playerHand = safeArray(state.player_hand).map(cardLabel);
    const dealerHand = safeArray(state.dealer_hand).map(cardLabel);
    return {
      ...base,
      adapterId: 'play.blackjack.v1',
      summary: `Blackjack ${match.phase}; player value ${match.player_value}; dealer visible value ${match.dealer_visible_value}; legal actions: ${legalActions.join(', ') || 'none'}.`,
      publicState: {
        phase: match.phase,
        outcome: match.outcome,
        playerValue: match.player_value,
        dealerVisibleValue: match.dealer_visible_value,
        playerHand,
        dealerVisibleHand: dealerHand,
        doubledDown: Boolean(state.doubled_down),
        surrendered: Boolean(state.surrendered),
      },
      redactedKeys: ['deck', 'hidden dealer card'],
    };
  }

  if (gameType === 'wordle') {
    return {
      ...base,
      adapterId: 'play.wordle.v1',
      summary: `Wordle attempt ${state.attempts_used ?? match.player_value}/${state.max_attempts ?? match.dealer_visible_value}; legal actions: ${legalActions.join(', ') || 'none'}.`,
      publicState: {
        attemptsUsed: state.attempts_used ?? match.player_value,
        maxAttempts: state.max_attempts ?? match.dealer_visible_value,
        guesses: safeArray(state.guesses),
        eliminated: safeArray(state.eliminated),
        confirmed: safeArray(state.confirmed),
        misplaced: safeArray(state.misplaced),
      },
      redactedKeys: ['target'],
    };
  }

  if (gameType === 'mastermind') {
    return {
      ...base,
      adapterId: 'play.mastermind.v1',
      summary: `Mastermind attempt ${state.attempts_used ?? match.player_value}/${state.max_attempts ?? match.dealer_visible_value}; legal actions: ${legalActions.join(', ') || 'none'}.`,
      publicState: {
        attemptsUsed: state.attempts_used ?? match.player_value,
        maxAttempts: state.max_attempts ?? match.dealer_visible_value,
        guesses: safeArray(state.guesses),
      },
      redactedKeys: ['secret'],
    };
  }

  if (gameType === 'battleship') {
    const playerFleet = safeArray(state.player_fleet).map((ship) => buildShipSummary(ship, true));
    const houseFleet = safeArray(state.house_fleet).map((ship) => buildShipSummary(ship, false));
    return {
      ...base,
      adapterId: 'play.battleship.v1',
      summary: `Battleship turn ${state.turn_number ?? match.total_turns}; ${state.is_player_turn ? 'player turn' : 'house turn'}; legal shots: ${legalActions.length}.`,
      publicState: {
        turnNumber: state.turn_number ?? match.total_turns,
        isPlayerTurn: Boolean(state.is_player_turn),
        playerShots: safeObject(state.player_shots),
        houseShots: safeObject(state.house_shots),
        playerFleet,
        houseFleet,
      },
      redactedKeys: ['house_fleet.positions', 'house_remaining_targets'],
    };
  }

  if (gameType === 'uno') {
    const discard = safeArray(state.discard_pile);
    return {
      ...base,
      adapterId: 'play.uno.v1',
      summary: `UNO turn ${state.turn_number ?? match.total_turns}; current color ${state.current_color ?? 'unknown'}; player hand ${countArray(state.player_hand)} cards; house hand ${countArray(state.house_hand)} cards.`,
      publicState: {
        currentColor: state.current_color ?? null,
        topDiscard: discard[discard.length - 1] ?? null,
        playerHand: safeArray(state.player_hand, 30),
        houseHandCount: countArray(state.house_hand),
        drawPileCount: countArray(state.draw_pile),
        pendingDraws: state.pending_draws ?? 0,
        isPlayerTurn: Boolean(state.is_player_turn),
      },
      redactedKeys: ['draw_pile', 'house_hand'],
    };
  }

  if (gameType === 'monopoly') {
    return {
      ...base,
      adapterId: 'play.monopoly.v1',
      summary: `Monopoly turn ${state.turn_number ?? match.total_turns}; phase ${state.phase ?? match.phase}; current player index ${state.current_player_idx ?? 'unknown'}; legal actions: ${legalActions.join(', ') || 'none'}.`,
      publicState: {
        currentPlayerIdx: state.current_player_idx ?? null,
        players: safeArray(state.players).map((player) => {
          const p = safeObject(player);
          return {
            id: p.id ?? null,
            isCpu: Boolean(p.is_cpu),
            money: p.money ?? null,
            position: p.position ?? null,
            inJail: Boolean(p.in_jail),
            isBankrupt: Boolean(p.is_bankrupt),
            netWorth: p.net_worth ?? null,
          };
        }),
        lastDice: state.last_dice ?? null,
        owned: safeArray(state.owned, 40),
        pendingBuySpace: state.pending_buy_space ?? null,
        recentLog: safeArray(state.log, 6),
      },
      redactedKeys: [],
    };
  }

  if (gameType === 'chess') {
    return {
      ...base,
      adapterId: 'play.chess.v1',
      summary: `Chess move ${state.full ?? Math.ceil((countArray(state.move_history) + 1) / 2)}; ${state.to_move === 0 ? 'white' : 'black'} to move; legal moves: ${legalActions.length}.`,
      publicState: {
        board: safeArray(state.board, 64),
        toMove: state.to_move ?? null,
        castling: safeArray(state.castling, 4),
        enPassant: state.ep ?? null,
        moveHistory: safeArray(state.move_history, 80),
        recentEvents: safeArray(state.event_log, 6),
      },
      redactedKeys: [],
    };
  }

  return {
    ...base,
    adapterId: `play.${gameType}.generic-v1`,
    summary: `${gameLabel} phase ${match.phase}; legal actions: ${legalActions.join(', ') || 'none'}.`,
    publicState: redactGenericState(state),
    redactedKeys: ['target', 'secret', 'deck', 'hidden/private engine fields'],
  };
}

function inferTurnOwner(match: CoePlayMatchInput | null, gameState: CoeGameStateAdapter | null): Pick<CoePlayTurnState, 'turnOwner' | 'turnOwnerLabel'> {
  if (!match || !gameState) return { turnOwner: 'unknown', turnOwnerLabel: 'No active match' };
  const publicState = gameState.publicState;

  if (match.game_type === 'blackjack') {
    if (match.phase === 'player_turn') return { turnOwner: match.player_a_type === 'agent' ? 'agent' : 'human', turnOwnerLabel: match.player_a_name };
    if (match.phase === 'dealer_turn') return { turnOwner: 'house', turnOwnerLabel: match.player_b_name ?? 'Dealer' };
  }
  if (match.game_type === 'wordle' || match.game_type === 'mastermind') {
    return { turnOwner: match.player_a_type === 'agent' ? 'agent' : 'human', turnOwnerLabel: match.player_a_name };
  }
  if (match.game_type === 'battleship' || match.game_type === 'uno') {
    const playerTurn = publicState.isPlayerTurn !== false;
    return playerTurn
      ? { turnOwner: match.player_a_type === 'agent' ? 'agent' : 'human', turnOwnerLabel: match.player_a_name }
      : { turnOwner: 'house', turnOwnerLabel: match.player_b_name ?? 'House' };
  }
  if (match.game_type === 'monopoly') {
    const idx = Number(publicState.currentPlayerIdx ?? 0);
    return idx === 0
      ? { turnOwner: match.player_a_type === 'agent' ? 'agent' : 'human', turnOwnerLabel: match.player_a_name }
      : { turnOwner: match.player_b_name ? 'agent' : 'house', turnOwnerLabel: match.player_b_name ?? 'CPU' };
  }
  if (match.game_type === 'chess') {
    const toMove = Number(publicState.toMove ?? 0);
    if (toMove === 0) return { turnOwner: match.player_a_type === 'agent' ? 'agent' : 'human', turnOwnerLabel: match.player_a_name || 'White' };
    return { turnOwner: match.player_b_name ? 'agent' : 'house', turnOwnerLabel: match.player_b_name ?? 'Black' };
  }
  return { turnOwner: 'unknown', turnOwnerLabel: 'Unknown turn owner' };
}

function buildTurnState(
  match: CoePlayMatchInput | null,
  gameState: CoeGameStateAdapter | null,
  role: CoePlayRole,
  playModeActive: boolean,
  matchRunning: boolean,
): CoePlayTurnState {
  const owner = inferTurnOwner(match, gameState);
  if (!playModeActive) {
    return {
      playModeActive,
      role,
      matchActive: Boolean(match),
      matchRunning,
      ...owner,
      canSuggest: false,
      canMove: false,
      reason: 'Play mode is off.',
    };
  }
  if (!match || !gameState) {
    return {
      playModeActive,
      role,
      matchActive: false,
      matchRunning,
      ...owner,
      canSuggest: false,
      canMove: false,
      reason: 'Start or open a Colosseum match before COE can play.',
    };
  }
  if (match.is_session_complete || match.is_complete || match.outcome !== 'pending') {
    return {
      playModeActive,
      role,
      matchActive: true,
      matchRunning,
      ...owner,
      canSuggest: false,
      canMove: false,
      reason: 'The current game state is complete.',
    };
  }
  if (matchRunning) {
    return {
      playModeActive,
      role,
      matchActive: true,
      matchRunning,
      ...owner,
      canSuggest: false,
      canMove: false,
      reason: 'A match action is already running; COE must wait.',
    };
  }

  const canSuggest = role === 'coach' || role === 'teammate' || role === 'rules_explainer' || role === 'narrator';
  const canMove = (role === 'opponent' || role === 'teammate') && gameState.legalActions.length > 0 && owner.turnOwner !== 'house';
  const reason = canMove
    ? `COE may submit only one advertised legal move for ${owner.turnOwnerLabel} after confirmation.`
    : canSuggest
      ? `${COE_PLAY_ROLES.find((candidate) => candidate.id === role)?.label ?? 'COE'} may advise or narrate but not move.`
      : 'This role cannot move in the current state.';

  return {
    playModeActive,
    role,
    matchActive: true,
    matchRunning,
    ...owner,
    canSuggest,
    canMove,
    reason,
  };
}

export function buildCoePlayModeSnapshot(options: {
  activeTab: string;
  role: CoePlayRole;
  playModeActive: boolean;
  activeMatch: CoePlayMatchInput | null;
  games?: CoePlayGameInfo[];
  matchRunning?: boolean;
  lastNotice?: string | null;
}): CoePlayModeSnapshot {
  const gameState = buildCoeGameStateAdapter(options.activeMatch, options.games ?? []);
  const turnState = buildTurnState(
    options.activeMatch,
    gameState,
    options.role,
    options.playModeActive,
    Boolean(options.matchRunning),
  );
  const recentTurns = (options.activeMatch?.recent_turns ?? [])
    .slice(0, 6)
    .map((turn) => `#${turn.turn_number} ${turn.agent_model}: ${turn.action}${turn.is_legal ? '' : ' (illegal)'}`);

  return {
    playMode: options.playModeActive ? 'on' : 'off',
    role: options.role,
    activeTab: options.activeTab,
    matchId: options.activeMatch?.match_id ?? null,
    matchType: options.activeMatch?.match_type ?? null,
    gameType: options.activeMatch?.game_type ?? null,
    gameLabel: gameState?.gameLabel ?? null,
    opponentLabel: options.activeMatch?.player_b_name ?? null,
    phase: options.activeMatch?.phase ?? null,
    outcome: options.activeMatch?.outcome ?? null,
    totalTurns: options.activeMatch?.total_turns ?? 0,
    rounds: options.activeMatch ? `${options.activeMatch.rounds_played}/${options.activeMatch.rounds_total}` : 'none',
    legalActions: gameState?.legalActions ?? [],
    recentTurns,
    gameState,
    turnState,
    guardrails: COE_PLAY_GUARDRAILS,
    lastNotice: options.lastNotice ?? null,
  };
}

export function buildCoePlayModeSafeSummary(snapshot: CoePlayModeSnapshot): string {
  const role = COE_PLAY_ROLES.find((candidate) => candidate.id === snapshot.role)?.label ?? snapshot.role;
  const game = snapshot.gameLabel ?? 'no active game';
  const stateSummary = snapshot.gameState?.summary ?? 'No structured game state is active.';
  const legal = snapshot.legalActions.length ? snapshot.legalActions.slice(0, 20).join(', ') : 'none';
  const turns = snapshot.recentTurns.length ? snapshot.recentTurns.join('; ') : 'none';
  return [
    `COE Play mode is ${snapshot.playMode}; role is ${role}.`,
    `Active Colosseum tab: ${snapshot.activeTab}; game: ${game}; match: ${snapshot.matchId ?? 'none'}.`,
    `Turn: ${snapshot.turnState.turnOwnerLabel}; ${snapshot.turnState.reason}`,
    `Structured state adapter: ${snapshot.gameState?.adapterId ?? 'none'}. ${stateSummary}`,
    `Legal actions: ${legal}.`,
    `Recent turns: ${turns}.`,
    `Guardrails: ${snapshot.guardrails.join(' ')}`,
    `Notice: ${clip(snapshot.lastNotice ?? 'none', 220)}.`,
  ].join(' ');
}

export function detectCoePlayRole(text: string, fallback: CoePlayRole = 'coach'): CoePlayRole {
  const normalized = normalizeText(text);
  for (const [role, aliases] of Object.entries(ROLE_ALIASES) as Array<[CoePlayRole, string[]]>) {
    if (aliases.some((alias) => normalized.includes(normalizeText(alias)))) return role;
  }
  return fallback;
}

export function detectCoePlayGame(text: string, games: CoePlayGameInfo[] = []): string | null {
  const normalized = normalizeText(text);
  for (const game of games) {
    if (normalized.includes(normalizeText(game.name)) || normalized.includes(normalizeText(game.id))) return game.id;
  }
  for (const [gameId, aliases] of Object.entries(GAME_ALIASES)) {
    if (aliases.some((alias) => normalized.includes(normalizeText(alias)))) return gameId;
  }
  return null;
}

export function classifyCoePlayIntent(text: string): CoePlayIntentKind {
  const normalized = normalizeText(text);
  if (!normalized) return 'ask_play_state';
  if (/\b(stop|turn off|end|leave|quit)\b/.test(normalized) && /\b(play|game|playing)\b/.test(normalized)) return 'stop_play_mode';
  if (/\b(start|turn on|begin|enable|play)\b/.test(normalized) && /\b(play mode|game|with me|against me|chess|wordle|blackjack|uno|monopoly|battleship|mastermind)\b/.test(normalized)) return 'start_play_mode';
  if (/\b(rules?|legal|how do i|how to play|allowed)\b/.test(normalized)) return 'explain_rules';
  if (/\b(opponent|teammate|team mate|coach|narrator|rules explainer|explainer)\b/.test(normalized)) return 'switch_role';
  if (/\b(narrate|what happened|read the board|commentary)\b/.test(normalized)) return 'narrate_turn';
  if (/\b(move|suggest|strategy|what should i do|coach)\b/.test(normalized)) return 'coach_move';
  if (/\b(play|submit|make)\b/.test(normalized) && /\b(move|turn|action)\b/.test(normalized)) return 'play_turn';
  return 'ask_play_state';
}

function hasUnsafeExternalAction(action: string): boolean {
  return /\b(real money|credit card|checkout|subscribe|external purchase|install|download exe|download executable|change settings|system setting|app setting)\b/i.test(action);
}

export function canCoeSubmitPlayAction(snapshot: CoePlayModeSnapshot, action: string, confirmed = false): CoePlayActionPolicy {
  const move = clean(action);
  if (snapshot.playMode !== 'on') {
    return { allowed: false, needsConfirmation: false, blockedReason: 'COE cannot play because Play mode is off.', mode: 'play' };
  }
  if (!snapshot.gameState || !snapshot.matchId) {
    return { allowed: false, needsConfirmation: false, blockedReason: 'COE cannot play because no active match is open.', mode: 'play' };
  }
  if (!snapshot.turnState.canMove) {
    return { allowed: false, needsConfirmation: false, blockedReason: snapshot.turnState.reason, mode: 'play' };
  }
  if (!move) {
    return { allowed: false, needsConfirmation: false, blockedReason: 'COE needs an explicit legal game action before submitting a turn.', mode: 'play' };
  }
  if (!snapshot.legalActions.includes(move)) {
    return { allowed: false, needsConfirmation: false, blockedReason: `Action "${move}" is not in the active game's legal action list.`, mode: 'play' };
  }
  if (hasUnsafeExternalAction(move)) {
    return { allowed: false, needsConfirmation: false, blockedReason: 'COE Play mode blocks real-money, install, download, and settings actions.', mode: 'play' };
  }
  if (!confirmed) {
    return { allowed: false, needsConfirmation: true, blockedReason: 'COE needs confirmation before submitting a game move.', mode: 'play' };
  }
  return { allowed: true, needsConfirmation: false, blockedReason: null, mode: 'play' };
}

export function buildCoePlayPrompt(kind: CoePlayIntentKind, userIntent: string, snapshot: CoePlayModeSnapshot): string {
  const summary = buildCoePlayModeSafeSummary(snapshot);
  if (kind === 'explain_rules') {
    return `${userIntent.trim()}\n\nExplain the rules, win condition, and currently legal actions for ${snapshot.gameLabel ?? 'the active game'}. Use only this public game-state context. Do not reveal or infer hidden answers, decks, opponent hands, or engine-only data.\n\n${summary}`;
  }
  if (kind === 'coach_move') {
    return `${userIntent.trim()}\n\nCoach the user through the next move. Compare the visible legal actions, mention tradeoffs, and recommend one option. Do not submit a move. Do not claim hidden information.\n\n${summary}`;
  }
  if (kind === 'narrate_turn') {
    return `${userIntent.trim()}\n\nNarrate the public game state and recent turns in a concise, friendly way. Do not suggest hidden/private state.\n\n${summary}`;
  }
  if (kind === 'play_turn') {
    return `${userIntent.trim()}\n\nIf the user provided an exact legal action, explain that COE can submit it only after confirmation. Legal actions are: ${snapshot.legalActions.join(', ') || 'none'}. Do not invent a move outside that list.\n\n${summary}`;
  }
  return `${userIntent.trim() || 'Describe the current COE Play mode state.'}\n\n${summary}`;
}
