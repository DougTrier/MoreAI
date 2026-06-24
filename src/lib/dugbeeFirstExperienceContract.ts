export const DUGBEE_BATTLESHIP_QUICKPLAY_EVENT = 'dugbee:battleship-quickplay';
export const DUGBEE_BATTLESHIP_QUICKPLAY_SESSION_KEY = 'dugbee_battleship_quickplay_pending';
export const DUGBEE_MODEL_COMPARISON_EVENT = 'dugbee:model-comparison';
export const DUGBEE_MODEL_COMPARISON_SESSION_KEY = 'dugbee_model_comparison_pending';
export const DUGBEE_MODEL_COMPARISON_NOTICE_KEY = 'dugbee_model_comparison_notice';
export const DUGBEE_MODEL_COMPARISON_PROMPT_KEY = 'dugbee_model_comparison_prompt';
export const DUGBEE_BATTLESHIP_COMMENTARY_STORAGE_KEY = 'dugbee_battleship_commentary_level';

export type DugBeeCapabilityTier = 0 | 1 | 2 | 3 | 4;
export type DugBeeFirstExperienceIntent =
  | 'play_battleship'
  | 'compare_ai_models'
  | 'hardware_capability'
  | 'none';
export type DugBeeBattleshipCommentaryLevel = 'quiet' | 'minimal' | 'normal' | 'talkative';
export type DugBeeBattleshipCommentaryEvent =
  | 'game_start'
  | 'player_hit'
  | 'player_miss'
  | 'computer_hit'
  | 'computer_miss'
  | 'ship_sunk'
  | 'close_game'
  | 'player_win'
  | 'computer_win'
  | 'replay_prompt';

export interface DugBeeBattleshipPublicShip {
  name: string;
  size?: number | null;
  hits?: string[];
  sunk?: boolean;
}

export interface DugBeeBattleshipPublicState {
  phase?: string | null;
  outcome?: string | null;
  turn_number?: number | null;
  is_player_turn?: boolean | null;
  player_fleet?: DugBeeBattleshipPublicShip[];
  house_fleet?: DugBeeBattleshipPublicShip[];
  player_shots?: Record<string, string>;
  house_shots?: Record<string, string>;
}

export interface DugBeeHardwareProfile {
  ram_total_mb?: number | null;
  cpu_cores?: number | null;
  disk_free_gb?: number | null;
  has_gpu?: boolean | null;
  gpu_name?: string | null;
  vram_total_mb?: number | null;
  vram_available_mb?: number | null;
  hardware_note?: string | null;
}

export interface DugBeeModelSummaryRecord {
  id: string;
  display_name: string;
  provider_type?: string | null;
  source_class?: string | null;
  enabled?: boolean | null;
  selection_status?: string | null;
  health_status?: string | null;
  availability_status?: string | null;
  api_key_ref?: string | null;
  key_hint?: string | null;
  input_cost_per_mtok?: number | null;
  output_cost_per_mtok?: number | null;
  cost_tier?: string | null;
}

export interface DugBeeModelComparisonPlan {
  mode: 'setup_needed' | 'single' | 'dual' | 'triple';
  responseCount: number;
  selectedModelIds: string[];
  selectedLocalModelIds: string[];
  selectedOnlineModelIds: string[];
  onlineModelCount: number;
  localModelCount: number;
  requiresOnlineApproval: boolean;
  summary: string;
  prompt: string;
}

export interface DugBeeCapabilitySummary {
  tier: DugBeeCapabilityTier;
  summary: string;
  details: string[];
  localUsableModelCount: number;
  onlineUsableModelCount: number;
  canAiCaptainMode: boolean;
  comparison: DugBeeModelComparisonPlan;
}

export function normalizeDugBeeFirstExperienceText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s']/g, ' ')
    .replace(/\bbattle\s+ship\b/g, 'battleship')
    .replace(/\bai's\b/g, 'ais')
    .replace(/\ba\s+i\b/g, 'ai')
    .replace(/\bmodels?\s+compare\b/g, 'compare models')
    .replace(/\bcomputer\s+good\s+enough\b/g, 'computer capable')
    .replace(/\bhardware\s+good\s+for\b/g, 'hardware capability')
    .replace(/\bthree\s+ais\b/g, 'compare models')
    .replace(/\b3\s+ais\b/g, 'compare models')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveDugBeeFirstExperienceIntent(text: string): DugBeeFirstExperienceIntent {
  const clean = normalizeDugBeeFirstExperienceText(text);
  if (!clean) return 'none';

  if (/\b(?:battleship|play a game|start a game|quick game|game with the computer)\b/.test(clean)) {
    return 'play_battleship';
  }
  if (/\b(?:compare models|compare ai|different ai|different ais|model comparison|show me how .*ai.*answer|side by side)\b/.test(clean)) {
    return 'compare_ai_models';
  }
  if (/\b(?:what can my computer run|what can this computer run|hardware capability|computer capable|computer can do|good enough|ai setup|hardware good)\b/.test(clean)) {
    return 'hardware_capability';
  }
  return 'none';
}

function cleanStatus(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase();
}

export function isDugBeeUsableModel(model: DugBeeModelSummaryRecord): boolean {
  if (model.enabled === false) return false;
  const availability = cleanStatus(model.availability_status);
  if (availability === 'deprecated' || availability === 'unavailable') return false;
  const selection = cleanStatus(model.selection_status || 'selectable');
  if (selection === 'hidden' || selection === 'blocked' || selection === 'reserved' || selection === 'temporarily_unavailable') {
    return false;
  }
  const health = cleanStatus(model.health_status);
  if (/\b(?:offline|missing|auth|credential|unauthori[sz]ed|invalid key|no key)\b/.test(health)) return false;
  return true;
}

export function isDugBeeLocalModel(model: DugBeeModelSummaryRecord): boolean {
  const source = cleanStatus(model.source_class);
  const provider = cleanStatus(model.provider_type);
  return source.startsWith('local_')
    || source === 'local_api'
    || provider === 'ollama'
    || provider === 'llama_cpp'
    || provider === 'bitnet';
}

export function isDugBeeOnlineModel(model: DugBeeModelSummaryRecord): boolean {
  const source = cleanStatus(model.source_class);
  return source === 'online_api' || source === 'headless_agent';
}

export function isDugBeeConfiguredOnlineModel(model: DugBeeModelSummaryRecord): boolean {
  if (!isDugBeeOnlineModel(model) || !isDugBeeUsableModel(model)) return false;
  return Boolean(model.api_key_ref || model.key_hint || cleanStatus(model.cost_tier) === 'free');
}

function compareModelsByPracticality(a: DugBeeModelSummaryRecord, b: DugBeeModelSummaryRecord): number {
  const aLocal = isDugBeeLocalModel(a) ? 0 : 1;
  const bLocal = isDugBeeLocalModel(b) ? 0 : 1;
  const aCost = Number.isFinite(a.input_cost_per_mtok ?? Number.NaN) ? Number(a.input_cost_per_mtok) : 999;
  const bCost = Number.isFinite(b.input_cost_per_mtok ?? Number.NaN) ? Number(b.input_cost_per_mtok) : 999;
  return aLocal - bLocal
    || aCost - bCost
    || a.display_name.localeCompare(b.display_name, undefined, { numeric: true, sensitivity: 'base' });
}

export function buildDugBeeModelComparisonPlan(
  models: DugBeeModelSummaryRecord[] = [],
  options: { allowOnlinePreselect?: boolean; maxResponses?: number } = {},
): DugBeeModelComparisonPlan {
  const maxResponses = Math.max(1, Math.min(3, options.maxResponses ?? 3));
  const usable = models.filter(isDugBeeUsableModel).sort(compareModelsByPracticality);
  const local = usable.filter(isDugBeeLocalModel);
  const online = usable.filter(isDugBeeConfiguredOnlineModel);
  const selected: DugBeeModelSummaryRecord[] = [];

  selected.push(...local.slice(0, maxResponses));
  if (options.allowOnlinePreselect && selected.length < maxResponses) {
    selected.push(...online.filter(model => !selected.some(entry => entry.id === model.id)).slice(0, maxResponses - selected.length));
  }

  const responseCount = selected.length;
  const mode: DugBeeModelComparisonPlan['mode'] =
    responseCount >= 3 ? 'triple'
      : responseCount === 2 ? 'dual'
        : responseCount === 1 ? 'single'
          : 'setup_needed';
  const selectedLocalModelIds = selected.filter(isDugBeeLocalModel).map(model => model.id);
  const selectedOnlineModelIds = selected.filter(isDugBeeOnlineModel).map(model => model.id);
  const requiresOnlineApproval = selectedOnlineModelIds.length > 0;
  const hasUnselectedOnlineOptions = online.some(model => !selected.some(entry => entry.id === model.id));
  const summary =
    mode === 'setup_needed'
      ? online.length > 0
        ? 'I see configured online/API model routes, but I did not preselect them. Choose an online model in Chat and press Send only when you want that provider call.'
        : 'I do not see a usable chat model yet. Open Settings > Local LLM or configure an API provider before comparing answers.'
      : mode === 'single'
        ? `I can show one answer from ${selected[0]?.display_name ?? 'the available model'}. Add another local model, or explicitly choose an online provider, for a true comparison.`
        : mode === 'dual'
          ? `I can compare two model answers on this computer. ${hasUnselectedOnlineOptions ? 'More online models are available only if you choose to use them.' : 'Three-way comparison needs one more usable model.'}`
          : `I can compare up to three model answers. ${requiresOnlineApproval ? 'Online/API routes stay visible before you send so you can decide whether to use them.' : 'This stays on the currently usable local model path.'}`;
  const prompt =
    mode === 'setup_needed'
      ? 'Explain what model setup this computer needs before it can compare AI answers.'
      : 'Answer this same question with the selected models, then briefly explain why the answers differ: ';

  return {
    mode,
    responseCount,
    selectedModelIds: selected.map(model => model.id),
    selectedLocalModelIds,
    selectedOnlineModelIds,
    onlineModelCount: online.length,
    localModelCount: local.length,
    requiresOnlineApproval,
    summary,
    prompt,
  };
}

function modelCountFromInput(input: {
  localModelCount?: number | null;
  models?: DugBeeModelSummaryRecord[];
}): { local: number; online: number } {
  const localFromModels = (input.models ?? []).filter(model => isDugBeeUsableModel(model) && isDugBeeLocalModel(model)).length;
  const onlineFromModels = (input.models ?? []).filter(isDugBeeConfiguredOnlineModel).length;
  return {
    local: Math.max(input.localModelCount ?? 0, localFromModels),
    online: onlineFromModels,
  };
}

export function buildDugBeeCapabilitySummary(input: {
  hardware?: DugBeeHardwareProfile | null;
  localModelCount?: number | null;
  models?: DugBeeModelSummaryRecord[];
}): DugBeeCapabilitySummary {
  const hardware = input.hardware ?? {};
  const { local, online } = modelCountFromInput(input);
  const vramMb = Math.max(hardware.vram_available_mb ?? 0, hardware.vram_total_mb ?? 0);
  const hasStrongGpu = Boolean(hardware.has_gpu && vramMb >= 8192);
  const hasSmallGpu = Boolean(hardware.has_gpu && vramMb >= 4096);
  const comparison = buildDugBeeModelComparisonPlan(input.models ?? [], { allowOnlinePreselect: false });
  const hardwareNote = String(hardware.hardware_note ?? '').trim();
  const details = [
    hardwareNote,
    local > 0 ? `${local} usable local chat model${local === 1 ? '' : 's'} detected.` : 'No usable local chat model detected yet.',
    online > 0 ? `${online} configured online/API model route${online === 1 ? '' : 's'} available after user action.` : 'No configured online/API route is counted for automatic comparison.',
  ].filter(Boolean);

  if (online > 0) {
    const summary = local > 0
      ? 'This computer has a local AI path plus optional online/API routes. I can compare only the usable models you choose, and online or paid routes wait for an explicit send action.'
      : 'This computer is mainly set up for online/API AI right now. I can guide you locally, but model answers need a configured provider or a local Starter Pack setup.';
    return {
      tier: 4,
      summary,
      details,
      localUsableModelCount: local,
      onlineUsableModelCount: online,
      canAiCaptainMode: hasStrongGpu || online > 0,
      comparison,
    };
  }

  if (local <= 0) {
    return {
      tier: 0,
      summary: 'I do not see a usable local chat model yet. I can still guide you through the app, and Settings has the Starter Pack path before local AI work begins.',
      details,
      localUsableModelCount: local,
      onlineUsableModelCount: online,
      canAiCaptainMode: false,
      comparison,
    };
  }

  if (hasStrongGpu) {
    return {
      tier: 3,
      summary: 'This computer has a GPU-ready local AI path. Local model play and richer DugBee commentary should be realistic with the installed models.',
      details,
      localUsableModelCount: local,
      onlineUsableModelCount: online,
      canAiCaptainMode: local >= 1,
      comparison,
    };
  }

  if (hasSmallGpu || local >= 2) {
    return {
      tier: 2,
      summary: 'This computer has a small local AI path available. One or two local answers should be realistic; richer comparisons depend on installed models and memory.',
      details,
      localUsableModelCount: local,
      onlineUsableModelCount: online,
      canAiCaptainMode: false,
      comparison,
    };
  }

  return {
    tier: 1,
    summary: 'This computer is set up for lightweight local AI. Simple local chat and DugBee guidance should be realistic; bigger multi-model comparisons may need another local model or an online provider.',
    details,
    localUsableModelCount: local,
    onlineUsableModelCount: online,
    canAiCaptainMode: false,
    comparison,
  };
}

const COMMENTARY_LINES: Record<DugBeeBattleshipCommentaryEvent, string[]> = {
  game_start: [
    'I will be the computer voice for this game. The shots are instant; I will just call the action.',
    'Battleship quick play is ready. No model delay, just the board and a little radio chatter.',
  ],
  player_hit: [
    'Clean hit.',
    'That one connected.',
    'Good shot. Something under that square is not happy.',
  ],
  player_miss: [
    'Miss. The ocean keeps that secret.',
    'Splash. Nothing there.',
    'Good grid discipline, but that one missed.',
  ],
  computer_hit: [
    'Computer fires back and hits.',
    'That return shot landed.',
    'Computer hit. Stay sharp.',
  ],
  computer_miss: [
    'Computer fires back. Splash. You are safe for now.',
    'Computer missed.',
    'Return shot missed. Your fleet gets a breath.',
  ],
  ship_sunk: [
    'Ship sunk.',
    'That ship is out of the fight.',
  ],
  close_game: [
    'This is getting tight.',
    'Small margins now.',
  ],
  player_win: [
    'You win. Clean finish.',
    'Fleet secured. Nice work.',
  ],
  computer_win: [
    'Computer wins this one. Rematch is right there.',
    'Computer takes it. Good time for a revenge round.',
  ],
  replay_prompt: [
    'Want another round?',
    'Run it back?',
  ],
};

export function shouldDugBeeCommentateBattleship(
  level: DugBeeBattleshipCommentaryLevel,
  event: DugBeeBattleshipCommentaryEvent,
  eventCount = 0,
): boolean {
  if (level === 'quiet') return false;
  if (level === 'talkative') return true;
  if (level === 'minimal') {
    return event === 'game_start'
      || event === 'ship_sunk'
      || event === 'player_win'
      || event === 'computer_win'
      || event === 'replay_prompt';
  }
  if (event === 'player_hit' || event === 'player_miss' || event === 'computer_hit' || event === 'computer_miss') {
    return eventCount % 2 === 0;
  }
  return true;
}

export function selectDugBeeBattleshipCommentary(
  event: DugBeeBattleshipCommentaryEvent,
  options: {
    level?: DugBeeBattleshipCommentaryLevel;
    quiet?: boolean;
    eventCount?: number;
    seed?: number;
  } = {},
): string | null {
  const level = options.quiet ? 'quiet' : (options.level ?? 'normal');
  if (!shouldDugBeeCommentateBattleship(level, event, options.eventCount ?? 0)) return null;
  const lines = COMMENTARY_LINES[event] ?? [];
  if (!lines.length) return null;
  const index = Math.abs(options.seed ?? options.eventCount ?? 0) % lines.length;
  return lines[index];
}

function parseBattleshipPublicState(raw: string | DugBeeBattleshipPublicState | null | undefined): DugBeeBattleshipPublicState | null {
  if (!raw) return null;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw) as DugBeeBattleshipPublicState;
  } catch {
    return null;
  }
}

function countShots(shots: Record<string, string> | undefined, result?: string): number {
  const values = Object.values(shots ?? {});
  return result ? values.filter(value => value === result).length : values.length;
}

function adjacentCoords(coord: string): string[] {
  const match = coord.match(/^([A-J])([1-9]|10)$/i);
  if (!match) return [];
  const col = match[1].toUpperCase().charCodeAt(0) - 'A'.charCodeAt(0);
  const row = Number(match[2]) - 1;
  const candidates = [
    [col + 1, row],
    [col - 1, row],
    [col, row + 1],
    [col, row - 1],
  ];
  return candidates
    .filter(([c, r]) => c >= 0 && c < 10 && r >= 0 && r < 10)
    .map(([c, r]) => `${String.fromCharCode('A'.charCodeAt(0) + c)}${r + 1}`);
}

function suggestPublicBattleshipShot(playerShots: Record<string, string> | undefined): string {
  const shots = playerShots ?? {};
  const hitFollowUp = Object.entries(shots)
    .filter(([, result]) => result === 'hit')
    .flatMap(([coord]) => adjacentCoords(coord))
    .find(coord => shots[coord] === undefined);
  if (hitFollowUp) {
    return `You have a public hit on the enemy grid. Try an adjacent untried square such as ${hitFollowUp}; that uses only what the board already shows.`;
  }

  const firstOpen = ['B2', 'E5', 'H8', 'C7', 'G3', 'A1', 'J10'].find(coord => shots[coord] === undefined) ?? 'any untried square';
  return `No exposed ship line is visible yet. Pick an untried square like ${firstOpen}, then chase adjacent squares after a hit.`;
}

export function buildDugBeeBattleshipPublicAnswer(
  rawState: string | DugBeeBattleshipPublicState | null | undefined,
  question = 'what happened',
): string {
  const state = parseBattleshipPublicState(rawState);
  if (!state) {
    return 'I can explain the board once the public Battleship state is available.';
  }

  const cleanQuestion = normalizeDugBeeFirstExperienceText(question);
  const playerShots = state.player_shots ?? {};
  const houseShots = state.house_shots ?? {};
  const playerShotCount = countShots(playerShots);
  const playerHits = countShots(playerShots, 'hit');
  const computerShotCount = countShots(houseShots);
  const computerHits = countShots(houseShots, 'hit');
  const enemyFleet = state.house_fleet ?? [];
  const playerFleet = state.player_fleet ?? [];
  const enemySunk = enemyFleet.filter(ship => ship.sunk).length;
  const playerSunk = playerFleet.filter(ship => ship.sunk).length;
  const outcome = String(state.outcome ?? 'pending');

  if (/\b(?:how do i play|rules|what does hit mean|what is hit|explain)\b/.test(cleanQuestion)) {
    return 'Battleship is simple: pick a square on the enemy grid, fire, then use hits to search nearby squares. A hit means part of a ship is there; a miss means that square is clear.';
  }

  if (/\b(?:what should i do|suggest|next move|strategy|where should i shoot)\b/.test(cleanQuestion)) {
    return suggestPublicBattleshipShot(playerShots);
  }

  if (outcome === 'player_win') {
    return `You won. Your public shot record shows ${playerHits} hits from ${playerShotCount} shots, and all ${enemyFleet.length || enemySunk} enemy ships are sunk.`;
  }
  if (outcome === 'house_win') {
    return `The computer won this one. It landed ${computerHits} hits from ${computerShotCount} shots and sank your fleet.`;
  }

  return `Here is the public board state: you have fired ${playerShotCount} shot${playerShotCount === 1 ? '' : 's'} with ${playerHits} hit${playerHits === 1 ? '' : 's'}, and you have sunk ${enemySunk} of ${enemyFleet.length || '?'} enemy ships. The computer has fired ${computerShotCount} shot${computerShotCount === 1 ? '' : 's'} with ${computerHits} hit${computerHits === 1 ? '' : 's'}, and ${playerSunk} of your ships are sunk. I am not using or revealing hidden enemy ship locations.`;
}
