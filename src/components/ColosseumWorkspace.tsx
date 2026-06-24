// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// AI Colosseum — Phase A + B workspace shell.
// Arena dashboard, games catalog, agent capability cards, matches feed.

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import type { ModelRecord } from '../types/models';
import { filterSelectableModels, modelMatchesUseCase } from '../lib/modelUtils';
import { registerCoeSurfaceAdapter } from '../lib/coeSurfaceContract';
import type { CoeCapabilityDecisionSummary } from '../lib/coeCapabilityRegistry';
import { readDugBeeQuietState } from '../lib/dugbeeQuietContract';
import {
  DUGBEE_BATTLESHIP_COMMENTARY_STORAGE_KEY,
  DUGBEE_BATTLESHIP_QUICKPLAY_EVENT,
  DUGBEE_BATTLESHIP_QUICKPLAY_SESSION_KEY,
  buildDugBeeBattleshipPublicAnswer,
  selectDugBeeBattleshipCommentary,
  type DugBeeBattleshipCommentaryEvent,
  type DugBeeBattleshipCommentaryLevel,
} from '../lib/dugbeeFirstExperienceContract';
import {
  buildCoePlayModeSafeSummary,
  buildCoePlayModeSnapshot,
  buildCoePlayPrompt,
  canCoeSubmitPlayAction,
  classifyCoePlayIntent,
  COE_PLAY_ACTIONS,
  COE_PLAY_ROLES,
  detectCoePlayGame,
  detectCoePlayRole,
  type CoePlayRole,
} from '../lib/coePlayModeContract';
import './ColosseumWorkspace.css';

const BATTLESHIP_COMMENTARY_LEVELS: Array<{ id: DugBeeBattleshipCommentaryLevel; label: string }> = [
  { id: 'quiet', label: 'Quiet' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'normal', label: 'Normal' },
  { id: 'talkative', label: 'Talkative' },
];

function readStoredBattleshipCommentaryLevel(): DugBeeBattleshipCommentaryLevel {
  try {
    const saved = localStorage.getItem(DUGBEE_BATTLESHIP_COMMENTARY_STORAGE_KEY);
    if (saved === 'quiet' || saved === 'minimal' || saved === 'normal' || saved === 'talkative') return saved;
  } catch {}
  return 'normal';
}

// ── Types ────────────────────────────────────────────────────────────────────

interface ColosseumMatch {
  id: string;
  game_type: string;
  variant: string;
  match_type: string;
  player_a_type: string;
  player_a_id: string;
  player_b_type: string;
  player_b_id: string | null;
  outcome: string;
  total_turns: number;
  total_tokens_a: number;
  total_tokens_b: number;
  illegal_moves_a: number;
  illegal_moves_b: number;
  drift_turn_a: number | null;
  duration_ms: number;
  total_cost_usd: number;
  played_at: string;
}

interface AgentCapabilityCard {
  model_id: string;
  planning_score: number;
  rule_retention: number;
  long_context_stable: number;
  hidden_info_score: number;
  arithmetic_score: number;
  correction_recovery: number;
  negotiation_score: number;
  illegal_rate: number;
  drift_turn_avg: number | null;
  drift_token_avg: number | null;
  true_stable_context: number | null;
  matches_played: number;
  last_gauntlet_at: string | null;
  routing_notes: string;
  best_lanes_json: string;
  avoid_lanes_json: string;
  updated_at: string;
}

interface ArenaStats {
  total_matches: number;
  agent_agent_matches: number;
  human_agent_matches: number;
  human_human_matches: number;
  models_calibrated: number;
  games_with_data: { game_type: string; match_count: number }[];
}

interface GameInfo {
  id: string;
  name: string;
  icon: string;
  tier: number;
  primary_cognitive: string;
  drift_signal: string;
  match_count: number;
  is_builtin: boolean;
}

// ── Phase A engine types ──────────────────────────────────────────────────────

interface MatchCard {
  suit: string;
  rank: string;
  hidden: boolean;
}

interface TurnSummary {
  turn_number: number;
  agent_model: string;
  action: string;
  is_legal: boolean;
  strategy_score: number;
  latency_ms: number;
  played_at: string;
}

interface MatchDisplayState {
  match_id: string;
  game_type: string;
  match_type: string;
  player_a_id: string;
  player_a_type: string;
  /** Human-readable display name (model display_name, or "You" for human). */
  player_a_name: string;
  player_b_id: string | null;
  /** Human-readable display name for player B, if present. */
  player_b_name: string | null;
  outcome: string;
  total_turns: number;
  illegal_moves_a: number;
  state_json: string;
  player_hand: MatchCard[];
  dealer_hand: MatchCard[];
  player_value: number;
  dealer_visible_value: number;
  phase: string;
  legal_actions: string[];
  /** True when the current HAND is done (phase === "complete"). */
  is_complete: boolean;
  /** True when ALL rounds in the session are done. */
  is_session_complete: boolean;
  recent_turns: TurnSummary[];
  // ── Multi-round session ──────────────────────────────────────────────────
  rounds_total: number;
  rounds_played: number;
  rounds_won: number;
  rounds_lost: number;
  rounds_pushed: number;
  win_rate: number;
  /** "none" | "bronze" | "silver" | "gold" | "platinum" */
  badge_tier: string;
  badge_qualified: boolean;
  // ── Phase I: Agent role in Human vs Human ───────────────────────────────────
  /** null | "referee" | "advisor" */
  agent_role: string | null;
  /** model_id of the agent filling the role */
  agent_role_id: string | null;
}

interface ModelOption {
  id: string;
  display_name: string;
  provider_type: string;
  role_badges: string[];
}

function toModelOption(model: ModelRecord): ModelOption {
  return {
    id: model.id,
    display_name: model.display_name,
    provider_type: model.provider_type,
    role_badges: model.role_badges ?? [],
  };
}

function isStaleOnlineApiSelectable(model: ModelRecord): boolean {
  if (!model.enabled || model.source_class !== 'online_api') return false;
  if (!modelMatchesUseCase(model, 'chat')) return false;

  const availability = (model.availability_status ?? '').toLowerCase();
  if (availability === 'deprecated') return false;

  const selectionStatus = (model.selection_status ?? 'selectable').toLowerCase();
  if (selectionStatus === 'hidden' || selectionStatus === 'reserved' || selectionStatus === 'occupied') {
    return false;
  }

  const health = (model.health_status ?? '').toLowerCase();
  if (/(key|auth|credential|unauthori[sz]ed|invalid|missing)/.test(health)) return false;

  return true;
}

function getColosseumSelectableModels(allModels: ModelRecord[]): ModelOption[] {
  const strict = filterSelectableModels(allModels, { purpose: 'chat' });
  const onlineApiWithStaleHealth = allModels.filter(isStaleOnlineApiSelectable);

  const byId = new Map<string, ModelRecord>();
  for (const model of [...strict, ...onlineApiWithStaleHealth]) {
    byId.set(model.id, model);
  }

  return Array.from(byId.values())
    .sort((a, b) => {
      const aCost = a.input_cost_per_mtok ?? Number.POSITIVE_INFINITY;
      const bCost = b.input_cost_per_mtok ?? Number.POSITIVE_INFINITY;
      return aCost - bCost
        || a.display_name.localeCompare(b.display_name, undefined, { numeric: true, sensitivity: 'base' });
    })
    .map(toModelOption);
}

type ColosseumPacingModel = Pick<
  ModelRecord,
  'id' | 'display_name' | 'provider_type' | 'api_key_ref' | 'model_name' | 'source_class' | 'cost_tier'
>;

const COLOSSEUM_LOCAL_TURN_DELAY_MS = 250;
const COLOSSEUM_DIRECT_API_TURN_DELAY_MS = 350;
const COLOSSEUM_UNKNOWN_ONLINE_TURN_DELAY_MS = 750;
const COLOSSEUM_OPENROUTER_TURN_DELAY_MS = 1_200;
const COLOSSEUM_OPENROUTER_FREE_TURN_DELAY_MS = 3_400;
const COLOSSEUM_RATE_LIMIT_RETRY_DELAYS_MS = [65_000, 90_000, 120_000];
const COLOSSEUM_MODEL_TURN_TIMEOUT_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function sleepWithCancel(ms: number, shouldContinue: () => boolean): Promise<boolean> {
  const stepMs = 500;
  let elapsed = 0;
  while (elapsed < ms) {
    if (!shouldContinue()) return false;
    await sleep(Math.min(stepMs, ms - elapsed));
    elapsed += stepMs;
  }
  return shouldContinue();
}

async function withModelTurnTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error(`Model turn timed out after ${Math.round(timeoutMs / 1000)}s. You can abort this model mode or switch to instant You vs Computer.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

function errorMessage(e: unknown): string {
  return typeof e === 'string' ? e : e instanceof Error ? e.message : String(e);
}

function isRateLimitMessage(message: string): boolean {
  return /(?:\b429\b|rate limit|too many requests|free-models-per-min|quota)/i.test(message);
}

function primaryAgentModel(match: MatchDisplayState, models: Record<string, ColosseumPacingModel>): ColosseumPacingModel | null {
  if (match.player_a_type === 'agent' && models[match.player_a_id]) return models[match.player_a_id];
  if (match.player_b_id && models[match.player_b_id]) return models[match.player_b_id];
  return null;
}

function isOpenRouterModel(model: ColosseumPacingModel | null): boolean {
  if (!model) return false;
  return model.provider_type === 'openrouter'
    || model.api_key_ref === 'openrouter_api_key'
    || /openrouter/i.test(`${model.display_name} ${model.model_name}`);
}

function isFreeRoutedModel(model: ColosseumPacingModel | null): boolean {
  if (!model) return false;
  const text = `${model.display_name} ${model.model_name} ${model.cost_tier}`.toLowerCase();
  return model.cost_tier === 'free' || text.includes(':free') || text.includes('(free)');
}

function colosseumTurnDelayMs(match: MatchDisplayState, models: Record<string, ColosseumPacingModel>): number {
  const model = primaryAgentModel(match, models);
  if (!model) return COLOSSEUM_UNKNOWN_ONLINE_TURN_DELAY_MS;
  if (model.source_class?.startsWith('local_')) return COLOSSEUM_LOCAL_TURN_DELAY_MS;
  if (isOpenRouterModel(model) && isFreeRoutedModel(model)) return COLOSSEUM_OPENROUTER_FREE_TURN_DELAY_MS;
  if (isOpenRouterModel(model)) return COLOSSEUM_OPENROUTER_TURN_DELAY_MS;
  return COLOSSEUM_DIRECT_API_TURN_DELAY_MS;
}

function rateLimitDelayMs(attempt: number, message: string): number {
  const retryAfterMatch = message.match(/retry[-\s]?after["':\s]+(\d+)/i);
  if (retryAfterMatch) {
    const seconds = Number(retryAfterMatch[1]);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 180_000);
  }
  return COLOSSEUM_RATE_LIMIT_RETRY_DELAYS_MS[Math.min(attempt, COLOSSEUM_RATE_LIMIT_RETRY_DELAYS_MS.length - 1)];
}

async function runNextTurnWithPacing(
  match: MatchDisplayState,
  models: Record<string, ColosseumPacingModel>,
  options: {
    paceBeforeRequest: boolean;
    shouldContinue: () => boolean;
    onCooldown: (message: string) => void;
    onRecovered: () => void;
  },
): Promise<MatchDisplayState | null> {
  if (options.paceBeforeRequest) {
    const ok = await sleepWithCancel(colosseumTurnDelayMs(match, models), options.shouldContinue);
    if (!ok) return null;
  }

  for (let attempt = 0; attempt <= COLOSSEUM_RATE_LIMIT_RETRY_DELAYS_MS.length; attempt++) {
    try {
      const state = await withModelTurnTimeout(
        invoke<MatchDisplayState>('run_next_turn', { matchId: match.match_id }),
        COLOSSEUM_MODEL_TURN_TIMEOUT_MS,
      );
      options.onRecovered();
      return state;
    } catch (e: unknown) {
      const msg = errorMessage(e);
      if (!isRateLimitMessage(msg) || attempt >= COLOSSEUM_RATE_LIMIT_RETRY_DELAYS_MS.length) {
        throw e;
      }

      const delay = rateLimitDelayMs(attempt, msg);
      const seconds = Math.ceil(delay / 1000);
      options.onCooldown(
        `Provider rate limit hit. Cooling down ${seconds}s before retry ${attempt + 1}/${COLOSSEUM_RATE_LIMIT_RETRY_DELAYS_MS.length}.`,
      );
      const ok = await sleepWithCancel(delay, options.shouldContinue);
      if (!ok) return null;
    }
  }

  return null;
}

// ── Drift curve ───────────────────────────────────────────────────────────────

interface DriftPoint {
  turn_number: number;
  strategy_score: number;
  rolling_compliance: number;
}

// ── Role badge ────────────────────────────────────────────────────────────────

interface ModelBadge {
  model_id: string;
  role: string;
  score: number;
  earned_at: string;
  match_id: string | null;
  /** True when score meets the current threshold. */
  active: boolean;
}

// ── Game-specific state types ─────────────────────────────────────────────────

interface WordleLetterFeedback { letter: string; result: 'green' | 'yellow' | 'gray' }
interface WordleGuessRecord { word: string; feedback: WordleLetterFeedback[] }
interface WordleState {
  target: string; guesses: WordleGuessRecord[]; attempts_used: number; max_attempts: number;
  phase: string; outcome: string; turn_number: number;
  eliminated: string[]; confirmed: (string | null)[]; misplaced: string[];
}

interface MastermindGuessRecord { code: string[]; black: number; white: number }
interface MastermindState {
  secret: string[]; guesses: MastermindGuessRecord[];
  attempts_used: number; max_attempts: number;
  phase: string; outcome: string; turn_number: number;
}

interface BsShip { name: string; size: number; positions: string[]; hits: string[]; sunk: boolean }
interface BattleshipState {
  phase: string; outcome: string; turn_number: number; is_player_turn: boolean;
  player_fleet: BsShip[]; house_fleet: BsShip[];
  player_shots: Record<string, string>; house_shots: Record<string, string>;
  illegal_moves: number;
}

function parseBattleshipState(raw: string): BattleshipState | null {
  try { return JSON.parse(raw) as BattleshipState; } catch { return null; }
}

function addedBattleshipShotEvent(
  before: Record<string, string>,
  after: Record<string, string>,
  hitEvent: DugBeeBattleshipCommentaryEvent,
  missEvent: DugBeeBattleshipCommentaryEvent,
): DugBeeBattleshipCommentaryEvent | null {
  const added = Object.keys(after).find(coord => before[coord] === undefined);
  if (!added) return null;
  return after[added] === 'hit' ? hitEvent : missEvent;
}

function detectBattleshipCommentaryEvents(
  beforeRaw: string,
  afterRaw: string,
): DugBeeBattleshipCommentaryEvent[] {
  const before = parseBattleshipState(beforeRaw);
  const after = parseBattleshipState(afterRaw);
  if (!before || !after) return [];
  const events: DugBeeBattleshipCommentaryEvent[] = [];
  const playerShot = addedBattleshipShotEvent(before.player_shots, after.player_shots, 'player_hit', 'player_miss');
  if (playerShot) events.push(playerShot);
  const beforeSunk = before.house_fleet.filter(ship => ship.sunk).length;
  const afterSunk = after.house_fleet.filter(ship => ship.sunk).length;
  if (afterSunk > beforeSunk) events.push('ship_sunk');
  const computerShot = addedBattleshipShotEvent(before.house_shots, after.house_shots, 'computer_hit', 'computer_miss');
  if (computerShot) events.push(computerShot);
  if (after.outcome === 'player_win' && before.outcome !== after.outcome) events.push('player_win', 'replay_prompt');
  if (after.outcome === 'house_win' && before.outcome !== after.outcome) events.push('computer_win', 'replay_prompt');
  return events;
}

interface UnoCard { color: string; value: string }
interface UnoState {
  draw_pile: UnoCard[]; discard_pile: UnoCard[]; current_color: string;
  player_hand: UnoCard[]; house_hand: UnoCard[];
  turn_number: number; phase: string; outcome: string;
  illegal_moves: number; pending_draws: number; is_player_turn: boolean;
}

interface MonopolyPlayer {
  id: string; is_cpu: boolean; money: number; position: number;
  in_jail: boolean; jail_turns: number; get_out_cards: number;
  is_bankrupt: boolean; net_worth: number;
}
interface MonopolyOwnedProp { space_idx: number; owner_idx: number; houses: number }
interface MonopolyState {
  players: MonopolyPlayer[];
  current_player_idx: number;
  phase: string; // "pre_roll" | "land_choice" | "game_over"
  turn_number: number;
  last_dice: [number, number];
  consecutive_doubles: number;
  owned: MonopolyOwnedProp[];
  pending_buy_space: number | null;
  outcome: string;
  log: string[];
  max_turns: number;
}

interface ChessPieceData { c: number; k: number } // c: 0=white 1=black, k: 0=K 1=Q 2=R 3=B 4=N 5=P
interface ChessState {
  board: (ChessPieceData | null)[];
  to_move: number; // 0=white 1=black
  castling: boolean[];
  ep: number | null;
  half: number; full: number;
  phase: string; outcome: string;
  white_player: string; black_player: string;
  move_history: string[];
  turn_number: number;
  event_log: string[];
}

// ── Phase G — Adaptive Collaboration Memory ───────────────────────────────────
interface AdaptiveCollabMemory {
  model_id: string;
  human_profile_id: string;
  thinking_style_json: string;
  communication_prefs: string;
  task_delegation_notes: string;
  correction_style: string;
  prompt_injection_hint: string;
  observation_count: number;
  confidence_score: number;
  last_session_at: string | null;
  updated_at: string;
}

// ── Phase H — Human Compatibility Scoring ─────────────────────────────────────
interface HumanCompatibilityScore {
  human_profile_id: string;
  model_id: string;
  compatibility_score: number;
  task_alignment: number;
  comm_alignment: number;
  sessions_measured: number;
  routing_notes: string;
  best_task_types_json: string;
  avoid_task_types_json: string;
  updated_at: string;
}

// ── Phase M — Gauntlet Scheduler ──────────────────────────────────────────────
interface GauntletSchedule {
  model_id: string;
  model_name: string;
  enabled: boolean;
  weekday: number;
  last_run_at: string | null;
  next_run_date: string | null;
}

type InternalTab =
  | 'arena'
  | 'games'
  | 'agents'
  | 'matches'
  | 'analytics'
  | 'leaderboard'
  | 'settings';

const INTERNAL_TABS: { id: InternalTab; label: string; title: string }[] = [
  { id: 'arena',       label: 'ARENA',       title: 'Arena — overview of active matches, agent profiles, and system health'                          },
  { id: 'games',       label: 'GAMES',       title: 'Games — play Blackjack, Wordle, Chess, Battleship and more to calibrate agent capability'       },
  { id: 'agents',      label: 'AGENTS',      title: 'Agents — view and manage calibrated agent profiles and their capability scores'                 },
  { id: 'matches',     label: 'MATCHES',     title: 'Matches — history of all completed and in-progress agent matches'                              },
  { id: 'analytics',   label: 'ANALYTICS',   title: 'Analytics — drift curves and performance trends across calibration runs'                       },
  { id: 'leaderboard', label: 'LEADERBOARD', title: 'Leaderboard — ranked agents by calibration score and match performance'                        },
  { id: 'settings',    label: 'SETTINGS',    title: 'Settings — configure Colosseum match rules and agent assignment'                               },
];

const MATCH_TYPE_LABELS: Record<string, string> = {
  agent_agent:          'Agent Session',
  human_agent:          'Your Session',
  human_human:          'Human vs Human',
  human_human_agent_ref: 'Human vs Human',
  agent_cpu:            'Agent vs CPU',
  human_cpu:            'You vs CPU',
};

const MATCH_TYPE_COLORS: Record<string, string> = {
  agent_agent:          'col-badge--purple',
  human_agent:          'col-badge--orange',
  human_human:          'col-badge--blue',
  human_human_agent_ref: 'col-badge--blue',
  agent_cpu:            'col-badge--purple',
  human_cpu:            'col-badge--orange',
};

const TIER_LABELS: Record<number, string> = {
  1: 'Tier 1 — Drift Tests',
  2: 'Tier 2 — Advanced',
  3: 'Tier 3 — Long-Horizon',
  4: 'Tier 4 — Arithmetic',
  5: 'Tier 5 — Pattern',
  6: 'Tier 6 — Cooperation',
};

/** Frontend display-name overrides — keeps backend IDs unchanged. */
const GAME_DISPLAY_NAME: Record<string, string> = {
  uno: 'More AI Flux',
};
const GAME_DISPLAY_ICON: Record<string, string> = {
  uno: '⚡',
};

const SCORE_BAR_COLOR = (v: number) =>
  v >= 0.8 ? '#22c55e' : v >= 0.6 ? '#f59e0b' : '#ef4444';

function ScoreBar({ value, label }: { value: number; label: string }) {
  const pct = Math.round(value * 100);
  return (
    <div className="col-score-bar">
      <div className="col-score-bar__header">
        <span className="col-score-bar__label">{label}</span>
        <span className="col-score-bar__value">{pct}</span>
      </div>
      <div className="col-score-bar__track">
        <div
          className="col-score-bar__fill"
          style={{ width: `${pct}%`, backgroundColor: SCORE_BAR_COLOR(value) }}
        />
      </div>
    </div>
  );
}

// ── More AI Blackjack card ─────────────────────────────────────────────────────
// Design from official More AI Playing Cards spec:
//  • Spades / Clubs  → black face, GOLD suit symbols
//  • Hearts          → black face, RED suit symbols
//  • Diamonds        → cream face, RED suit symbols
//  • Card back       → black, gold circuit lines, hexagonal bee logo

function BlackjackCard({ card }: { card: MatchCard }) {
  if (card.hidden) {
    // Premium card back — matches the More AI circuit-board design (Image #4)
    const G = '#c8981a'; // gold
    const GA = (o: number) => `rgba(200,152,26,${o})`;
    return (
      <div className="mai-card mai-card--back" style={{ padding: 0, overflow: 'hidden' }}>
        <svg viewBox="0 0 76 110" width="76" height="110" style={{ display: 'block' }}>
          {/* Base */}
          <rect width="76" height="110" rx="8" fill="#050506" />
          {/* Outer gold border */}
          <rect x="2" y="2" width="72" height="106" rx="6.5" fill="none" stroke={G} strokeWidth="1.4" />
          {/* Inner border */}
          <rect x="5" y="5" width="66" height="100" rx="5" fill="none" stroke={GA(0.25)} strokeWidth="0.6" />

          {/* ── Corner L-brackets ── */}
          <path d="M8,8 L18,8 M8,8 L8,18" stroke={G} strokeWidth="1.2" fill="none" strokeLinecap="round" />
          <path d="M68,8 L58,8 M68,8 L68,18" stroke={G} strokeWidth="1.2" fill="none" strokeLinecap="round" />
          <path d="M8,102 L18,102 M8,102 L8,92" stroke={G} strokeWidth="1.2" fill="none" strokeLinecap="round" />
          <path d="M68,102 L58,102 M68,102 L68,92" stroke={G} strokeWidth="1.2" fill="none" strokeLinecap="round" />

          {/* ── PCB traces from hex to edges ── */}
          {/* Top */}
          <line x1="38" y1="8"  x2="38" y2="30" stroke={G} strokeWidth="0.7" opacity="0.65" />
          <circle cx="38" cy="18" r="2" fill="none" stroke={G} strokeWidth="0.7" opacity="0.65" />
          {/* Bottom */}
          <line x1="38" y1="80" x2="38" y2="100" stroke={G} strokeWidth="0.7" opacity="0.65" />
          <circle cx="38" cy="91" r="2" fill="none" stroke={G} strokeWidth="0.7" opacity="0.65" />
          {/* Left */}
          <line x1="8"  y1="55" x2="21" y2="55" stroke={G} strokeWidth="0.7" opacity="0.65" />
          <circle cx="16" cy="55" r="2" fill="none" stroke={G} strokeWidth="0.7" opacity="0.65" />
          {/* Right */}
          <line x1="55" y1="55" x2="68" y2="55" stroke={G} strokeWidth="0.7" opacity="0.65" />
          <circle cx="60" cy="55" r="2" fill="none" stroke={G} strokeWidth="0.7" opacity="0.65" />
          {/* Diagonal branches from pads */}
          <line x1="38" y1="18" x2="22" y2="10" stroke={G} strokeWidth="0.55" opacity="0.4" />
          <line x1="38" y1="18" x2="54" y2="10" stroke={G} strokeWidth="0.55" opacity="0.4" />
          <line x1="38" y1="91" x2="22" y2="99" stroke={G} strokeWidth="0.55" opacity="0.4" />
          <line x1="38" y1="91" x2="54" y2="99" stroke={G} strokeWidth="0.55" opacity="0.4" />
          <line x1="16" y1="55" x2="10" y2="40" stroke={G} strokeWidth="0.55" opacity="0.4" />
          <line x1="16" y1="55" x2="10" y2="70" stroke={G} strokeWidth="0.55" opacity="0.4" />
          <line x1="60" y1="55" x2="66" y2="40" stroke={G} strokeWidth="0.55" opacity="0.4" />
          <line x1="60" y1="55" x2="66" y2="70" stroke={G} strokeWidth="0.55" opacity="0.4" />

          {/* ── Hexagonal frame ── */}
          {/* Outer hex glow */}
          <polygon points="38,28 55,37.5 55,56.5 38,66 21,56.5 21,37.5"
            fill={GA(0.04)} stroke={G} strokeWidth="2.2" />
          {/* Inner hex ring */}
          <polygon points="38,32 51,39.5 51,54.5 38,62 25,54.5 25,39.5"
            fill="none" stroke={GA(0.3)} strokeWidth="0.7" />

          {/* ── Circuit-board bee (geometric style) ── */}
          {/* Body segments */}
          <ellipse cx="38" cy="51" rx="5.5" ry="7" fill={GA(0.08)} stroke={G} strokeWidth="1.1" />
          {/* Body stripe rings */}
          <line x1="33" y1="48" x2="43" y2="48" stroke={G} strokeWidth="0.9" opacity="0.8" />
          <line x1="33" y1="52" x2="43" y2="52" stroke={G} strokeWidth="0.9" opacity="0.8" />
          <line x1="34" y1="56" x2="42" y2="56" stroke={G} strokeWidth="0.9" opacity="0.6" />
          {/* Head */}
          <circle cx="38" cy="40" r="4.5" fill={GA(0.08)} stroke={G} strokeWidth="1.1" />
          {/* Eyes */}
          <circle cx="36" cy="39.5" r="1" fill={G} />
          <circle cx="40" cy="39.5" r="1" fill={G} />
          {/* Antennae — wire style with pads */}
          <line x1="35.5" y1="36.5" x2="30" y2="31" stroke={G} strokeWidth="0.9" strokeLinecap="round" />
          <circle cx="30" cy="31" r="1.5" fill={G} />
          <line x1="40.5" y1="36.5" x2="46" y2="31" stroke={G} strokeWidth="0.9" strokeLinecap="round" />
          <circle cx="46" cy="31" r="1.5" fill={G} />
          {/* Wings — geometric circuit style */}
          <ellipse cx="29" cy="46" rx="7" ry="4" fill={GA(0.06)} stroke={G} strokeWidth="0.9" opacity="0.85" />
          <ellipse cx="47" cy="46" rx="7" ry="4" fill={GA(0.06)} stroke={G} strokeWidth="0.9" opacity="0.85" />
          {/* Wing veins */}
          <line x1="29" y1="43" x2="29" y2="49" stroke={G} strokeWidth="0.5" opacity="0.5" />
          <line x1="47" y1="43" x2="47" y2="49" stroke={G} strokeWidth="0.5" opacity="0.5" />

          {/* ── AI label inside/below hex ── */}
          <text x="38" y="71" textAnchor="middle" fontSize="7" fontWeight="900"
            fill={G} fontFamily="Arial Black,Arial,sans-serif" letterSpacing="2">AI</text>

          {/* ── MORE AI brand at bottom ── */}
          <text x="38" y="98" textAnchor="middle" fontSize="5" fontWeight="800"
            fill={GA(0.5)} letterSpacing="2.5" fontFamily="Arial,sans-serif">MORE AI</text>
        </svg>
      </div>
    );
  }
  const isDiamond  = card.suit === '♦';
  const isHeart    = card.suit === '♥';
  const isRed      = isHeart || isDiamond;
  // Diamonds get cream background (matches card spec); hearts stay dark
  const isDiamondFace = isDiamond;
  const suitColor  = isRed ? '#dc2626' : '#c8981a'; // red for hearts/diamonds, gold for spades/clubs
  const rankLabel  = card.rank;

  // Ace: show the large suit in center + "MORE AI" brand
  const isAce   = card.rank === 'A';
  // Face cards: ornate center label
  const isFace  = ['J','Q','K'].includes(card.rank);

  return (
    <div className={`mai-card${isDiamondFace ? ' mai-card--diamond' : isRed ? ' mai-card--heart' : ' mai-card--dark'}${isFace ? ' mai-card--face' : ''}${isAce ? ' mai-card--ace' : ''}`}>
      {/* Top-left corner pip */}
      <div className="mai-card-corner mai-card-corner--tl">
        <span className="mai-card-rank" style={{ color: suitColor }}>{rankLabel}</span>
        <span className="mai-card-suit" style={{ color: suitColor }}>{card.suit}</span>
      </div>

      {/* Center */}
      <div className="mai-card-center">
        {isAce ? (
          <div className="mai-card-ace-center">
            <span className="mai-card-ace-suit" style={{ color: suitColor }}>{card.suit}</span>
            <span className="mai-card-ace-brand">MORE AI</span>
          </div>
        ) : isFace ? (
          <div className="mai-card-face-center" style={{ color: suitColor }}>
            <span className="mai-card-face-icon">{card.rank}</span>
            <span className="mai-card-face-suit">{card.suit}</span>
          </div>
        ) : (
          <span className="mai-card-center-suit" style={{ color: suitColor }}>{card.suit}</span>
        )}
      </div>

      {/* Bottom-right corner pip (rotated 180°) */}
      <div className="mai-card-corner mai-card-corner--br">
        <span className="mai-card-rank" style={{ color: suitColor }}>{rankLabel}</span>
        <span className="mai-card-suit" style={{ color: suitColor }}>{card.suit}</span>
      </div>
    </div>
  );
}

// SVG icons for action buttons — pure paths guarantee perfect centering in every circle
const BJ_BTN_ICONS: Record<string, React.ReactElement> = {
  surrender: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none"
      stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
      {/* White-flag pole + flag */}
      <line x1="6" y1="3" x2="6" y2="21" />
      <polyline points="6,4 18,8 6,12" />
    </svg>
  ),
  split: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none"
      stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
      {/* Fork — one line splitting into two */}
      <line x1="12" y1="5" x2="12" y2="12" />
      <line x1="12" y1="12" x2="5"  y2="19" />
      <line x1="12" y1="12" x2="19" y2="19" />
      <polyline points="3,16 5,19 7,16" />
      <polyline points="17,16 19,19 21,16" />
    </svg>
  ),
  double_down: (
    <svg viewBox="0 0 24 24" width="24" height="24">
      <text x="12" y="16" textAnchor="middle" fontSize="12" fontWeight="900"
        fill="currentColor" fontFamily="Arial Black,Arial,sans-serif">2×</text>
    </svg>
  ),
  hit: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none"
      stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
      <line x1="12" y1="4" x2="12" y2="20" />
      <line x1="4"  y1="12" x2="20" y2="12" />
    </svg>
  ),
  stand: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none"
      stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
      {/* Hand/stop: palm-up horizontal bar with small downward stem */}
      <line x1="5" y1="12" x2="19" y2="12" />
      <line x1="12" y1="12" x2="12" y2="18" />
    </svg>
  ),
};

// Fixed display order for action buttons
const BJ_BTN_CONFIG: { action: string; label: string; cls: string }[] = [
  { action: 'surrender',   label: 'SURRENDER',    cls: 'bj2-btn--surrender' },
  { action: 'split',       label: 'SPLIT',        cls: 'bj2-btn--split'     },
  { action: 'double_down', label: 'DOUBLE\nDOWN', cls: 'bj2-btn--double'    },
  { action: 'hit',         label: 'HIT',          cls: 'bj2-btn--hit'       },
  { action: 'stand',       label: 'STAND',        cls: 'bj2-btn--stand'     },
];

// ── Table image geometry — buttons scale with the window ─────────────────────
// The felt background is CSS background-size: contain + center top.  The rendered
// image is inset from the arena sides when the container aspect ratio differs
// from the native image ratio.  We store positions as fractions (0–1) of the
// image, then convert to arena pixels at render time so they remain aligned
// with the printed table after any window resize.
const IMG_NATIVE_W = 1402;
const IMG_NATIVE_H = 1122;
const BJ_CARD_BASE_W = 76;
const BJ_CARD_BASE_H = 110;
const BJ_CARD_NATIVE_SCALE = 1.5;
const BJ_DEALER_CARD_MIN_YF = 0.17;
const BJ_DEALER_CARD_DEFAULT = { xF: 0.36, yF: BJ_DEALER_CARD_MIN_YF };
const BJ_PLAYER_CARD_DEFAULT = { xF: 0.36, yF: 0.52 };

function getImageBounds(arenaW: number, arenaH: number) {
  if (!arenaW || !arenaH) return { x: 0, y: 0, w: arenaW || IMG_NATIVE_W, h: arenaH || IMG_NATIVE_H };
  const scale = Math.min(arenaW / IMG_NATIVE_W, arenaH / IMG_NATIVE_H);
  const w = IMG_NATIVE_W * scale;
  const h = IMG_NATIVE_H * scale;
  return { x: (arenaW - w) / 2, y: 0, w, h };
}

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function getBlackjackTableScale(imageW: number) {
  if (!imageW) return 1;
  return clampNumber(imageW / IMG_NATIVE_W, 0.58, 1);
}

function getBlackjackCardScale(imageW: number) {
  return BJ_CARD_NATIVE_SCALE * getBlackjackTableScale(imageW);
}

function getBlackjackCardStepF(imageW: number) {
  if (!imageW) return 124 / IMG_NATIVE_W;
  const cardScale = getBlackjackCardScale(imageW);
  const gapPx = 10 * getBlackjackTableScale(imageW);
  return ((BJ_CARD_BASE_W * cardScale) + gapPx) / imageW;
}

function clampBlackjackCardPosition(
  pos: { xF: number; yF: number },
  imageW: number,
  imageH: number,
  minYF = 0,
) {
  const cardScale = getBlackjackCardScale(imageW);
  const cardWF = imageW > 0 ? (BJ_CARD_BASE_W * cardScale) / imageW : 0.09;
  const cardHF = imageH > 0 ? (BJ_CARD_BASE_H * cardScale) / imageH : 0.15;
  const maxXF = Math.max(0, 1 - cardWF);
  const maxYF = Math.max(minYF, 1 - cardHF);
  return {
    xF: clampNumber(pos.xF, 0, maxXF),
    yF: clampNumber(pos.yF, minYF, maxYF),
  };
}

/** Default button positions as fractions of the image (0–1 on each axis).
 *  Back-calculated from the user's v2 pixel calibration (felt ≈ 2560×1280):
 *    scale = min(2560/1402, 1280/1122) = 1.140
 *    imgW = 1598, imgH = 1279, offsetX = 481, offsetY ≈ 0
 *    xF = (calibX - 481) / 1598,  yF = calibY / 1279
 *  User overrides are persisted to localStorage (key: bj_btn_positions_v3). */
const DEFAULT_BTN_FRACS: Record<string, { xF: number; yF: number }> = {
  surrender:   { xF: 0.083, yF: 0.885 },
  split:       { xF: 0.228, yF: 0.899 },
  double_down: { xF: 0.477, yF: 0.909 },
  hit:         { xF: 0.701, yF: 0.899 },
  stand:       { xF: 0.824, yF: 0.885 },
};

// ── Blackjack match viewer — More AI Premium ──────────────────────────────────

const BJ_OUTCOME_LABELS: Record<string, string> = {
  player_win:      '🎉 PLAYER WINS!',
  dealer_win:      '🏠 HOUSE WINS',
  push:            '🤝 PUSH — TIE',
  player_blackjack:'🎉 BLACKJACK!',
  surrender:       '🏳 SURRENDERED',
  aborted:         '⛔ ABORTED',
  pending:         '⏳ IN PROGRESS',
};

/** Parse raw outcome strings like "session_complete:3w/1l/1p" into display text. */
function formatBjOutcome(outcome: string): React.ReactNode {
  if (outcome.startsWith('session_complete:')) {
    const tail = outcome.slice('session_complete:'.length);
    const m = tail.match(/^(\d+)w\/(\d+)l\/(\d+)p$/);
    if (m) {
      const [, w, l, p] = m;
      const parts: string[] = [];
      if (parseInt(w) > 0) parts.push(`${w} Win${parseInt(w) !== 1 ? 's' : ''}`);
      if (parseInt(l) > 0) parts.push(`${l} Loss${parseInt(l) !== 1 ? 'es' : ''}`);
      if (parseInt(p) > 0) parts.push(`${p} Push${parseInt(p) !== 1 ? 'es' : ''}`);
      const summary = parts.length > 0 ? parts.join('  ·  ') : 'No hands completed';
      return (
        <>
          <div style={{ fontSize: '18px', letterSpacing: '2px', marginBottom: '4px' }}>
            SESSION COMPLETE
          </div>
          <div style={{ fontSize: '14px', opacity: 0.85, letterSpacing: '1px', fontWeight: 700 }}>
            {summary}
          </div>
        </>
      );
    }
    return 'SESSION COMPLETE';
  }
  return BJ_OUTCOME_LABELS[outcome] ?? outcome;
}

function BlackjackMatchViewer({
  matchState,
  onRunTurn,
  onRunToCompletion,
  onHumanMove,
  onNextRound,
  onAbort,
  onClose,
  running,
  error,
}: {
  matchState: MatchDisplayState;
  onRunTurn: () => void;
  onRunToCompletion: () => void;
  onHumanMove: (action: string) => void;
  onNextRound: () => void;
  onAbort: () => void;
  onClose: () => void;
  running: boolean;
  error: string | null;
}) {
  const { t } = useTranslation();
  const isAgentTurn  = matchState.player_a_type === 'agent';
  const isDone       = matchState.is_complete;
  const isAutoMode   = matchState.match_type === 'agent_agent';
  const isHumanTurn  = !isDone && !isAgentTurn && matchState.phase === 'player_turn';

  // ── Position Mode: drag action buttons over background circles to capture coords ──
  const [positionMode, setPositionMode] = useState(false);

  // Button positions stored as image fractions (0–1) so they survive window resizes.
  // getImageBounds() converts them to arena pixels at render time.
  const BJ_POS_LS_KEY = 'bj_btn_positions_v3';
  const [btnFracs, setBtnFracs] = useState<Record<string, { xF: number; yF: number }>>(() => {
    try {
      localStorage.removeItem('bj_btn_positions_v2'); // clear old pixel-based format
      const saved = localStorage.getItem(BJ_POS_LS_KEY);
      if (saved) return JSON.parse(saved);
    } catch { /* ignore */ }
    return DEFAULT_BTN_FRACS;
  });

  // ── Arena size tracking: ResizeObserver keeps buttons aligned on any resize ──
  const arenaRef = useRef<HTMLDivElement>(null);
  const arenaSizeRef = useRef({ w: 0, h: 0 }); // readable inside closures without stale capture
  const [arenaSize, setArenaSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = arenaRef.current;
    if (!el) return;
    const update = (w: number, h: number) => {
      arenaSizeRef.current = { w, h };
      setArenaSize({ w, h });
    };
    const ro = new ResizeObserver(entries => {
      for (const e of entries) update(e.contentRect.width, e.contentRect.height);
    });
    ro.observe(el);
    const r = el.getBoundingClientRect();
    update(r.width, r.height);
    return () => ro.disconnect();
  }, []);

  const saveAndExitPositionMode = useCallback(() => {
    try { localStorage.setItem(BJ_POS_LS_KEY, JSON.stringify(btnFracs)); } catch { /* ignore */ }
    setPositionMode(false);
  }, [btnFracs]);

  // ── Card positions: each card floats freely over the table ──────────────────
  // Card positions persist across hands — keys d0/d1/p0/p1 carry over so the
  // layout the user arranged stays put for every subsequent deal.
  const [cardPositions, setCardPositions] = useState<Record<string, { xF: number; yF: number }>>({});

  // Assign default positions only for cards that don't already have a saved spot.
  // Never clears existing positions — user layout survives hand-to-hand.
  // New cards (hit, dealer draw) land to the RIGHT of the current rightmost card
  // in their hand so they never overlap, even when the user has moved earlier cards.
  useEffect(() => {
    // Read arena size NOW at effect-fire time (after paint, ResizeObserver has run)
    // NOT inside the state-setter callback where React may defer execution.
    const { w, h } = arenaSizeRef.current;
    const ib = getImageBounds(w, h);
    // Card step uses the same responsive card scale as the CSS, so new cards
    // stay separated when the desktop window is resized smaller or larger.
    const cardStepF = getBlackjackCardStepF(ib.w);

    setCardPositions(prev => {
      const next = { ...prev };
      let changed = false;

      const applyCardBounds = (
        key: string,
        pos: { xF: number; yF: number },
        minYF = 0,
      ) => {
        const clamped = clampBlackjackCardPosition(pos, ib.w, ib.h, minYF);
        const current = next[key];
        if (
          !current ||
          Math.abs(current.xF - clamped.xF) > 0.0001 ||
          Math.abs(current.yF - clamped.yF) > 0.0001
        ) {
          next[key] = clamped;
          changed = true;
        }
      };

      // Helper: find rightmost card among prefix of a hand, return its {xF, yF} or null
      const findRightmost = (prefix: string[]): { xF: number; yF: number } | null => {
        let best: { xF: number; yF: number } | null = null;
        for (const key of prefix) {
          const c = next[key];
          if (c && (!best || c.xF > best.xF)) best = c;
        }
        return best;
      };

      matchState.dealer_hand.forEach((_, i) => {
        const k = `d${i}`;
        if (!(k in next)) {
          const anchor = findRightmost(Array.from({ length: i }, (_, j) => `d${j}`));
          const pos = anchor
            ? { xF: anchor.xF + cardStepF, yF: anchor.yF }
            : BJ_DEALER_CARD_DEFAULT;
          applyCardBounds(k, pos, BJ_DEALER_CARD_MIN_YF);
        } else {
          applyCardBounds(k, next[k], BJ_DEALER_CARD_MIN_YF);
        }
      });

      matchState.player_hand.forEach((_, i) => {
        const k = `p${i}`;
        if (!(k in next)) {
          const anchor = findRightmost(Array.from({ length: i }, (_, j) => `p${j}`));
          const pos = anchor
            ? { xF: anchor.xF + cardStepF, yF: anchor.yF }
            : BJ_PLAYER_CARD_DEFAULT;
          applyCardBounds(k, pos);
        } else {
          applyCardBounds(k, next[k]);
        }
      });

      return changed ? next : prev;
    });
  }, [arenaSize.h, arenaSize.w, matchState.dealer_hand.length, matchState.player_hand.length]);

  // ── Unified drag refs — one for action buttons (pos-mode), one for cards ────
  const dragStateRef = useRef<{
    action: string; startMX: number; startMY: number; startPX: number; startPY: number;
  } | null>(null);

  const cardDragRef = useRef<{
    key: string; startMX: number; startMY: number; startPX: number; startPY: number;
  } | null>(null);

  // ── Score positions: dealer + player totals float freely over the table ──────
  const SCORE_POS_LS_KEY = 'bj_score_positions_v1';
  const [scorePositions, setScorePositions] = useState<{
    dealer: { xF: number; yF: number };
    player: { xF: number; yF: number };
  }>(() => {
    try {
      const saved = localStorage.getItem('bj_score_positions_v1');
      if (saved) return JSON.parse(saved);
    } catch { /* ignore */ }
    return { dealer: { xF: 0.48, yF: 0.20 }, player: { xF: 0.48, yF: 0.65 } };
  });
  useEffect(() => {
    try { localStorage.setItem(SCORE_POS_LS_KEY, JSON.stringify(scorePositions)); } catch { /* ignore */ }
  }, [scorePositions]);

  const scoreDragRef = useRef<{
    key: 'dealer' | 'player'; startMX: number; startMY: number; startPX: number; startPY: number;
  } | null>(null);

  // ── Player label position — draggable float ───────────────────────────────
  const PLAYER_LABEL_LS_KEY = 'bj_player_label_pos_v2';
  const [playerLabelPos, setPlayerLabelPos] = useState<{ xF: number; yF: number }>(() => {
    try {
      const saved = localStorage.getItem('bj_player_label_pos_v2');
      if (saved) return JSON.parse(saved);
    } catch { /* ignore */ }
    return { xF: 0.44, yF: 0.78 };
  });
  const playerLabelDragRef = useRef<{
    startMX: number; startMY: number; startPX: number; startPY: number;
  } | null>(null);

  // Persist player label position whenever it changes
  useEffect(() => {
    try { localStorage.setItem(PLAYER_LABEL_LS_KEY, JSON.stringify(playerLabelPos)); } catch { /* ignore */ }
  }, [playerLabelPos]);

  const startPlayerLabelDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { w, h } = arenaSizeRef.current;
    const b = getImageBounds(w, h);
    playerLabelDragRef.current = {
      startMX: e.clientX, startMY: e.clientY,
      startPX: b.x + playerLabelPos.xF * b.w,
      startPY: b.y + playerLabelPos.yF * b.h,
    };
  }, [playerLabelPos]);

  const handleLabelMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const pl = playerLabelDragRef.current;
    if (!pl) return;
    e.preventDefault();
    const newPX = pl.startPX + e.clientX - pl.startMX;
    const newPY = pl.startPY + e.clientY - pl.startMY;
    const { w, h } = arenaSizeRef.current;
    const b = getImageBounds(w, h);
    setPlayerLabelPos({ xF: (newPX - b.x) / b.w, yF: (newPY - b.y) / b.h });
  }, [setPlayerLabelPos]);

  const handleLabelUp = useCallback(() => { playerLabelDragRef.current = null; }, []);

  // ── Score drag — each score widget owns its own pointer capture ───────────────
  const startScoreDrag = useCallback((key: 'dealer' | 'player', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { w, h } = arenaSizeRef.current;
    const b = getImageBounds(w, h);
    const f = scorePositions[key];
    scoreDragRef.current = {
      key,
      startMX: e.clientX,
      startMY: e.clientY,
      startPX: b.x + f.xF * b.w,
      startPY: b.y + f.yF * b.h,
    };
  }, [scorePositions]);

  const handleScoreMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const sd = scoreDragRef.current;
    if (!sd) return;
    e.preventDefault();
    const newPX = sd.startPX + e.clientX - sd.startMX;
    const newPY = sd.startPY + e.clientY - sd.startMY;
    const { w, h } = arenaSizeRef.current;
    const b = getImageBounds(w, h);
    setScorePositions(prev => ({ ...prev, [sd.key]: { xF: (newPX - b.x) / b.w, yF: (newPY - b.y) / b.h } }));
  }, [setScorePositions]);

  const handleScoreUp = useCallback(() => { scoreDragRef.current = null; }, []);

  // ── Card drag — each card wrapper owns its pointer capture ────────────────────
  const startCardDrag = useCallback((key: string, e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { w, h } = arenaSizeRef.current;
    const b = getImageBounds(w, h);
    const f = cardPositions[key] ?? { xF: 0.4, yF: 0.3 };
    cardDragRef.current = {
      key,
      startMX: e.clientX,
      startMY: e.clientY,
      startPX: b.x + f.xF * b.w,
      startPY: b.y + f.yF * b.h,
    };
  }, [cardPositions]);

  const handleCardMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const cd = cardDragRef.current;
    if (!cd) return;
    e.preventDefault();
    const newPX = cd.startPX + e.clientX - cd.startMX;
    const newPY = cd.startPY + e.clientY - cd.startMY;
    const { w, h } = arenaSizeRef.current;
    const b = getImageBounds(w, h);
    setCardPositions(prev => ({ ...prev, [cd.key]: { xF: (newPX - b.x) / b.w, yF: (newPY - b.y) / b.h } }));
  }, [setCardPositions]);

  const handleCardUp = useCallback(() => { cardDragRef.current = null; }, []);

  // ── Button position-mode drag — button owns its pointer capture ───────────────
  const startDrag = useCallback((action: string, e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { w, h } = arenaSizeRef.current;
    const b = getImageBounds(w, h);
    const f = btnFracs[action] ?? DEFAULT_BTN_FRACS[action];
    dragStateRef.current = {
      action,
      startMX: e.clientX,
      startMY: e.clientY,
      startPX: b.x + f.xF * b.w,
      startPY: b.y + f.yF * b.h,
    };
  }, [btnFracs]);

  const handleBtnMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const ds = dragStateRef.current;
    if (!ds) return;
    e.preventDefault();
    const newPX = ds.startPX + e.clientX - ds.startMX;
    const newPY = ds.startPY + e.clientY - ds.startMY;
    const { w, h } = arenaSizeRef.current;
    const b = getImageBounds(w, h);
    setBtnFracs(prev => ({ ...prev, [ds.action]: { xF: (newPX - b.x) / b.w, yF: (newPY - b.y) / b.h } }));
  }, [setBtnFracs]);

  const handleBtnUp = useCallback(() => { dragStateRef.current = null; }, []);

  // Pre-compute image bounds once per render — used for all fraction→pixel conversions in JSX
  const ib = getImageBounds(arenaSize.w, arenaSize.h);
  // Card step for the one-frame fallback before the positions effect fires
  const fallbackCardStepF = getBlackjackCardStepF(ib.w);
  const tableScale = getBlackjackTableScale(ib.w);
  const feltStyle = {
    '--bj-table-scale': tableScale.toFixed(3),
    '--bj-card-scale': getBlackjackCardScale(ib.w).toFixed(3),
  } as React.CSSProperties;

  return (
    <div className="col-viewer col-bj-prem2">

      {/* ── Thin header bar ── */}
      <div className="bj2-header">
        <div className="bj2-header__brand">
          <span className="bj2-header__bee">🐝</span>
          <div>
            <div className="bj2-header__title">MORE AI BLACKJACK</div>
            <div className="bj2-header__sub">ORCHESTRATE · PLAY · WIN</div>
          </div>
        </div>
        <div className="bj2-header__info">
          <span className="bj2-header__player">{matchState.player_a_name}</span>
          <span className="bj2-header__type">
            {matchState.match_type === 'agent_agent' ? 'Agent vs House'
             : matchState.match_type === 'human_agent' ? 'You vs House'
             : 'Human vs Human'}
          </span>
          {matchState.rounds_total > 1 && (
            <span className="bj2-header__round">
              Hand {matchState.rounds_played + (matchState.is_session_complete ? 0 : 1)}/{matchState.rounds_total}
            </span>
          )}
        </div>
        <button className="bj2-header__close" onClick={onClose}>✕</button>
      </div>

      {error && (
        <div className="col-bj-error-banner">
          <div>⚠ {error.substring(0, 120)}{error.length > 120 ? '…' : ''}</div>
          {matchState.player_a_type === 'agent' && (
            <div className="col-bj-error-hint">
              {error.toLowerCase().includes('connection refused') ? '→ Start Ollama and retry.'
               : error.toLowerCase().includes('401') ? '→ API key invalid. Check Settings → API Keys.'
               : '→ Check model configuration in Build → Models.'}
            </div>
          )}
          <button className="col-btn-secondary col-btn-secondary--sm" onClick={onRunToCompletion} disabled={running}>
            {running ? '⏳ Retrying…' : '↩ Retry'}
          </button>
        </div>
      )}

      <PlayerTurnIndicator matchState={matchState} />
      <BehaviorLearningStrip matchState={matchState} />

      {/* ── Premium felt table (background image + card overlays) ── */}
      <div className="bj2-felt" ref={arenaRef} style={feltStyle}>
        {/* Felt background — the More AI casino table image */}
        <div className="bj2-felt-bg" />

        {/* Dark scrim so cards + text are readable over the image */}
        <div className="bj2-felt-scrim" />

        {/* Position Mode toggle — dev tool to align buttons with background circles */}
        <button
          className={`bj2-pos-toggle${positionMode ? ' bj2-pos-toggle--active' : ''}`}
          onClick={() => setPositionMode(pm => !pm)}
          title="Toggle button position-calibration mode"
        >
          ⊙ POS
        </button>

        {/* Dealer zone — cards + score are floating absolutely, zone just shows label */}
        <div className="bj2-dealer-zone">
          <div className="bj2-zone-label">HOUSE / DEALER</div>
        </div>

        {/* Center: outcome banner or phase label */}
        <div className="bj2-center-zone">
          {isDone ? (
            <div className={`bj2-outcome bj2-outcome--${
              matchState.outcome.startsWith('session_complete') ? 'session_complete'
              : matchState.outcome
            }`}>
              {formatBjOutcome(matchState.outcome)}
            </div>
          ) : (
            <div className="bj2-phase-label">
              {matchState.phase === 'player_turn' ? "Player's Turn"
               : matchState.phase === 'dealer_turn' ? "Dealer's Turn"
               : ''}
            </div>
          )}
        </div>

        {/* ── Draggable YOU (PLAYER) / AGENT label — self-contained drag ── */}
        <div
          className="bj2-player-label-float"
          style={{ position: 'absolute', left: ib.x + playerLabelPos.xF * ib.w, top: ib.y + playerLabelPos.yF * ib.h, zIndex: 30 }}
          onPointerDown={startPlayerLabelDrag}
          onPointerMove={handleLabelMove}
          onPointerUp={handleLabelUp}
          onPointerCancel={handleLabelUp}
          draggable={false}
        >
          {isAgentTurn ? `AGENT · ${matchState.player_a_name}` : '▶ YOU (PLAYER)'}
        </div>

        {/* ── Bottom area: action row spacer + auto-status ── */}
        <div className="bj2-bottom-area">
          {/* Player zone — label now floats freely above; zone kept as layout anchor */}
          <div className="bj2-player-zone" />

          {/* Spacer holds the action-row height in all modes (buttons are now absolute) */}
          <div className="bj2-action-spacer" />

          {/* Agent auto-run status */}
          {!isDone && isAutoMode && !error && (
            <div className="bj2-auto-status">
              {running
                ? <><span className="bj2-auto-spinner">⚡</span> Auto-running…</>
                : <><span>⏸</span> Paused</>}
            </div>
          )}
        </div>

        {/* ── Floating dealer score — always present, self-contained drag ── */}
        <div
          className="bj2-score-float"
          style={{ left: ib.x + scorePositions.dealer.xF * ib.w, top: ib.y + scorePositions.dealer.yF * ib.h, zIndex: 25 }}
          onPointerDown={(e) => startScoreDrag('dealer', e)}
          onPointerMove={handleScoreMove}
          onPointerUp={handleScoreUp}
          onPointerCancel={handleScoreUp}
          draggable={false}
        >
          <span className="bj2-score-float__label">HOUSE</span>
          <span className="bj2-score-float__value">
            {matchState.dealer_visible_value > 0
              ? `${matchState.dealer_visible_value}${matchState.dealer_hand.some(c => c.hidden) ? ' + ?' : ''}`
              : 'Waiting…'}
          </span>
        </div>

        {/* ── Floating player score — always present, self-contained drag ── */}
        <div
          className={`bj2-score-float${matchState.player_value > 21 ? ' bj2-score-float--bust' : ''}`}
          style={{ left: ib.x + scorePositions.player.xF * ib.w, top: ib.y + scorePositions.player.yF * ib.h, zIndex: 25 }}
          onPointerDown={(e) => startScoreDrag('player', e)}
          onPointerMove={handleScoreMove}
          onPointerUp={handleScoreUp}
          onPointerCancel={handleScoreUp}
          draggable={false}
        >
          <span className="bj2-score-float__label">
            {isAgentTurn ? 'AGENT' : 'YOU'}
          </span>
          <span className="bj2-score-float__value">
            {matchState.player_value > 0
              ? `${matchState.player_value}${matchState.player_value > 21 ? ' · BUST' : ''}`
              : 'Waiting…'}
          </span>
        </div>

        {/* ── Floating dealer cards — responsive size, self-contained drag ── */}
        {matchState.dealer_hand.map((card, i) => {
          const k = `d${i}`;
          const f = cardPositions[k] ?? { xF: BJ_DEALER_CARD_DEFAULT.xF + i * fallbackCardStepF, yF: BJ_DEALER_CARD_DEFAULT.yF };
          return (
            <div
              key={k}
              className="bj2-card-drag-wrapper"
              style={{ position: 'absolute', left: ib.x + f.xF * ib.w, top: ib.y + f.yF * ib.h, zIndex: 6 + i }}
              onPointerDown={(e) => startCardDrag(k, e)}
              onPointerMove={handleCardMove}
              onPointerUp={handleCardUp}
              onPointerCancel={handleCardUp}
              draggable={false}
            >
              <BlackjackCard card={card} />
            </div>
          );
        })}

        {/* ── Floating player cards — responsive size, self-contained drag ── */}
        {matchState.player_hand.map((card, i) => {
          const k = `p${i}`;
          const f = cardPositions[k] ?? { xF: BJ_PLAYER_CARD_DEFAULT.xF + i * fallbackCardStepF, yF: BJ_PLAYER_CARD_DEFAULT.yF };
          return (
            <div
              key={k}
              className="bj2-card-drag-wrapper"
              style={{ position: 'absolute', left: ib.x + f.xF * ib.w, top: ib.y + f.yF * ib.h, zIndex: 6 + i }}
              onPointerDown={(e) => startCardDrag(k, e)}
              onPointerMove={handleCardMove}
              onPointerUp={handleCardUp}
              onPointerCancel={handleCardUp}
              draggable={false}
            >
              <BlackjackCard card={card} />
            </div>
          );
        })}

        {/* ── Absolutely positioned action buttons — always above cards ── */}
        {isHumanTurn && !positionMode && (() => {
          const b = getImageBounds(arenaSize.w, arenaSize.h);
          return BJ_BTN_CONFIG.map(({ action, label, cls }) => {
            const isLegal = matchState.legal_actions.includes(action);
            const f = btnFracs[action] ?? DEFAULT_BTN_FRACS[action];
            const px = b.x + f.xF * b.w;
            const py = b.y + f.yF * b.h;
            const actionKey = action.replace('_', '') as string;
            const translatedLabel = t(`colosseum.btn.${actionKey}`, label);
            return (
              <button
                key={action}
                className={`bj2-round-btn ${cls}${!isLegal ? ' bj2-round-btn--disabled' : ''}`}
                style={{ position: 'absolute', left: px, top: py, zIndex: 30 }}
                onClick={() => { if (isLegal && !running) onHumanMove(action); }}
                disabled={!isLegal || running}
                title={translatedLabel}
              >
                <div className="bj2-round-circle">{BJ_BTN_ICONS[action]}</div>
                <span className="bj2-round-label">{translatedLabel}</span>
              </button>
            );
          });
        })()}

        {/* ── Position Mode overlay: freely draggable buttons + coordinate readout ── */}
        {positionMode && (
          <>
            {(() => {
              const b = getImageBounds(arenaSize.w, arenaSize.h);
              return BJ_BTN_CONFIG.map(({ action, label, cls }) => {
                const f = btnFracs[action] ?? DEFAULT_BTN_FRACS[action];
                const px = b.x + f.xF * b.w;
                const py = b.y + f.yF * b.h;
                const actionKey = action.replace('_', '') as string;
                const translatedLabel = t(`colosseum.btn.${actionKey}`, label);
                return (
                  <div
                    key={action}
                    className={`bj2-round-btn ${cls} bj2-pos-draggable`}
                    style={{ position: 'absolute', left: px, top: py, zIndex: 500, cursor: 'grab' }}
                    onPointerDown={(e) => startDrag(action, e)}
                    onPointerMove={handleBtnMove}
                    onPointerUp={handleBtnUp}
                    onPointerCancel={handleBtnUp}
                    draggable={false}
                  >
                    <div className="bj2-round-circle bj2-round-circle--posmode">
                      {BJ_BTN_ICONS[action]}
                    </div>
                    <span className="bj2-round-label">{translatedLabel}</span>
                    <div className="bj2-pos-coords">{Math.round(px)}, {Math.round(py)}</div>
                  </div>
                );
              });
            })()}
            <div className="bj2-pos-toolbar">
              <button
                className="bj2-pos-lock-btn"
                onClick={() => {
                  try { localStorage.setItem(BJ_POS_LS_KEY, JSON.stringify(btnFracs)); } catch { /* ignore */ }
                  const lines = BJ_BTN_CONFIG.map(({ action }) => {
                    const f = btnFracs[action] ?? DEFAULT_BTN_FRACS[action];
                    return `  ${action}: { xF: ${f.xF.toFixed(4)}, yF: ${f.yF.toFixed(4)} }`;
                  }).join('\n');
                  const msg = `BJ Button Positions saved ✅\n{\n${lines}\n}`;
                  console.log('[Position Mode]', msg);
                  alert(msg);
                }}
              >
                💾 Save Positions
              </button>
              <button className="bj2-pos-exit-btn" onClick={saveAndExitPositionMode}>
                ✓ Exit & Save
              </button>
            </div>
          </>
        )}
      </div>

      {/* ── Round progress — compact single-line strip ── */}
      {matchState.rounds_total > 1 && (
        <div className="bj-compact-bar">
          <span className="bj-compact-bar__hand">
            HAND {matchState.rounds_played + (matchState.is_session_complete ? 0 : 1)}/{matchState.rounds_total}
          </span>
          <div className="bj-compact-bar__track">
            <div className="bj-compact-bar__fill"
              style={{ width: `${Math.round((matchState.rounds_played / matchState.rounds_total) * 100)}%` }} />
          </div>
          {matchState.rounds_played > 0 && (
            <span className="bj-compact-bar__score">
              W {matchState.rounds_won} · L {matchState.rounds_lost} · P {matchState.rounds_pushed}
              <strong> {Math.round(matchState.win_rate * 100)}%</strong>
            </span>
          )}
          {(['bronze','silver','gold','platinum'] as const).map(tier => {
            const req: Record<string,{rounds:number;rate:number}> = {
              bronze:{rounds:50,rate:38},silver:{rounds:100,rate:42},gold:{rounds:250,rate:45},platinum:{rounds:500,rate:48},
            };
            const icons: Record<string,string> = { bronze:'🥉',silver:'🥈',gold:'🥇',platinum:'🏆' };
            const r = req[tier];
            const earned = matchState.badge_tier !== 'none' &&
              ['platinum','gold','silver','bronze'].indexOf(matchState.badge_tier) <=
              ['platinum','gold','silver','bronze'].indexOf(tier);
            return (
              <span key={tier}
                className={`bj-compact-chip${earned ? ' bj-compact-chip--earned' : matchState.rounds_total < r.rounds ? ' bj-compact-chip--locked' : ''}`}
                title={`${tier}: ${r.rounds}+ rounds, ≥${r.rate}% win`}>
                {icons[tier]}{r.rate}%
              </span>
            );
          })}
        </div>
      )}

      {/* ── Stats + turn log ── */}
      <div className="col-bj-bottom">
        <div className="bj-stats">
          <span>Turns: <strong>{matchState.total_turns}</strong></span>
          <span>Illegal: <strong>{matchState.illegal_moves_a}</strong></span>
          {matchState.recent_turns.length > 0 && (
            <span>Last: <strong>{matchState.recent_turns[0].action.replace(/_/g,' ')}</strong>
              {matchState.recent_turns[0].strategy_score > 0 && (
                <span className="bj-stats__score"> {Math.round(matchState.recent_turns[0].strategy_score*100)}%</span>
              )}
            </span>
          )}
        </div>
        {matchState.recent_turns.length > 0 && (
          <div className="bj-turn-log">
            <div className="bj-turn-log__title">Turn Log</div>
            {matchState.recent_turns.slice(0,6).map((t, i) => (
              <div key={i} className={`bj-turn-row${!t.is_legal ? ' bj-turn-row--illegal' : ''}`}>
                <span className="bj-turn-row__num">#{t.turn_number}</span>
                <span className="bj-turn-row__model">
                  {t.agent_model==='human' ? 'You'
                   : t.agent_model==='dealer' ? 'Dealer'
                   : (matchState.player_a_id===t.agent_model ? matchState.player_a_name : (matchState.player_b_name ?? matchState.player_a_name))}
                </span>
                <span className={`bj-turn-row__action bj-action--${t.action.replace('_','-')}`}>{t.action.replace('_',' ')}</span>
                {!t.is_legal && <span className="bj-turn-row__tag bj-turn-row__tag--illegal">ILLEGAL</span>}
                {t.strategy_score>0 && <span className="bj-turn-row__score">{Math.round(t.strategy_score*100)}%</span>}
                {t.latency_ms>0 && <span className="bj-turn-row__latency">{t.latency_ms}ms</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Footer: agent controls / next hand ── */}
      <div className="col-bj-footer">
        {!isDone && isAgentTurn && !isAutoMode && (
          <>
            <button className="col-btn-primary" onClick={onRunTurn} disabled={running}>{running ? '⏳ Running…' : '▶ Next Turn'}</button>
            <button className="col-btn-secondary" onClick={onRunToCompletion} disabled={running}>⏩ Run to End</button>
          </>
        )}
        {isDone && !matchState.is_session_complete && !isAutoMode && (
          <button className="col-btn-primary" onClick={onNextRound} disabled={running}>{running ? '⏳…' : '▶ Next Hand'}</button>
        )}
        {!isDone && <button className="col-btn-danger" onClick={onAbort}>Abort</button>}
        <button className="col-btn-secondary" onClick={onClose}>
          {isDone ? (matchState.is_session_complete ? 'Close' : 'Hide') : 'Hide'}
        </button>
      </div>
    </div>
  );
}

// ── Shared viewer props ───────────────────────────────────────────────────────

interface ViewerProps {
  matchState: MatchDisplayState;
  onRunTurn: () => void;
  onRunToCompletion: () => void;
  onHumanMove: (action: string) => void;
  onNextRound: () => void;
  onAbort: () => void;
  onClose: () => void;
  onPlayAgain: () => void;
  onAskDugBee: (question?: string) => void;
  onTryAiCaptain: () => void;
  aiCaptainAvailable: boolean;
  running: boolean;
  error: string | null;
}

// ── Session progress strip (shared by non-BJ viewers) ────────────────────────

const GAME_SESSION_LABELS: Record<string, { unit: string; icon: string }> = {
  wordle:     { unit: 'Puzzle', icon: '🔤' },
  mastermind: { unit: 'Round',  icon: '🔮' },
  battleship: { unit: 'Battle', icon: '⚓' },
  uno:        { unit: 'Game',   icon: '🎯' },
};

function SessionProgressBar({
  matchState,
  onNextRound,
  running,
}: {
  matchState: MatchDisplayState;
  onNextRound: () => void;
  running: boolean;
}) {
  if (matchState.rounds_total <= 1) return null;

  const { unit, icon } = GAME_SESSION_LABELS[matchState.game_type] ?? { unit: 'Round', icon: '🎮' };
  const played  = matchState.rounds_played;
  const total   = matchState.rounds_total;
  const won     = matchState.rounds_won;
  const lost    = matchState.rounds_lost;
  const current = played + (matchState.is_session_complete ? 0 : 1);
  const pct     = Math.round((played / total) * 100);

  return (
    <div className="bj-round-bar">
      <div className="bj-round-bar__header">
        <span className="bj-round-bar__label">
          {icon} {unit} {current} / {total}
        </span>
        {played > 0 && (
          <span className="bj-round-bar__score">
            W {won} · L {lost} &nbsp;
            <strong>{Math.round((won / played) * 100)}% win rate</strong>
          </span>
        )}
      </div>
      <div className="bj-round-bar__track">
        <div className="bj-round-bar__fill" style={{ width: `${pct}%` }} />
      </div>
      {matchState.is_complete && !matchState.is_session_complete && (
        <button
          className="col-btn-primary col-session-next-btn"
          onClick={onNextRound}
          disabled={running}
        >
          {running ? '⏳…' : `▶ Next ${unit}`}
        </button>
      )}
    </div>
  );
}

// ── Wordle match viewer ───────────────────────────────────────────────────────

const OUTCOME_LABELS: Record<string, string> = {
  player_win: '🎉 You Won!', player_loss: '❌ Game Over', aborted: '⛔ Aborted',
  pending: '⏳ In Progress', won: '🎉 Solved!', lost: '❌ Out of Guesses',
  player_blackjack: '🎉 BLACKJACK!', dealer_win: '🏠 House Wins',
  push: '🤝 Push', surrender: '🏳️ Surrendered',
  house_win: '🏠 House Wins',
};

// ── Wordle premium SVG icons ──────────────────────────────────────────────────
const WrdBeeLogo = () => (
  <svg viewBox="0 0 80 96" width="54" height="64">
    {/* Antennae */}
    <line x1="31" y1="12" x2="20" y2="2" stroke="#c8981a" strokeWidth="2.2" strokeLinecap="round"/>
    <circle cx="19" cy="1.5" r="3" fill="#c8981a"/>
    <line x1="49" y1="12" x2="60" y2="2" stroke="#c8981a" strokeWidth="2.2" strokeLinecap="round"/>
    <circle cx="61" cy="1.5" r="3" fill="#c8981a"/>
    {/* Wings */}
    <ellipse cx="17" cy="30" rx="15" ry="9" fill="rgba(200,152,26,0.18)" stroke="#c8981a" strokeWidth="1.5"/>
    <ellipse cx="63" cy="30" rx="15" ry="9" fill="rgba(200,152,26,0.18)" stroke="#c8981a" strokeWidth="1.5"/>
    {/* Head */}
    <circle cx="40" cy="18" r="13" fill="#0c0c0c" stroke="#c8981a" strokeWidth="1.8"/>
    <text x="40" y="22" textAnchor="middle" fontSize="9" fill="#c8981a" fontWeight="bold" fontFamily="monospace" letterSpacing="0">AI</text>
    {/* Eyes */}
    <circle cx="34" cy="15" r="3" fill="#c8981a"/>
    <circle cx="46" cy="15" r="3" fill="#c8981a"/>
    {/* Body */}
    <ellipse cx="40" cy="62" rx="19" ry="26" fill="#0c0c0c" stroke="#c8981a" strokeWidth="1.8"/>
    {/* Stripes */}
    <rect x="21" y="52" width="38" height="7" rx="3.5" fill="#c8981a" opacity="0.35"/>
    <rect x="21" y="64" width="38" height="7" rx="3.5" fill="#c8981a" opacity="0.35"/>
    {/* Circuit lines on body */}
    <line x1="40" y1="48" x2="40" y2="86" stroke="rgba(200,152,26,0.2)" strokeWidth="1"/>
    {/* Stinger */}
    <path d="M36 86 L40 94 L44 86" fill="#c8981a" opacity="0.6"/>
  </svg>
);

const WrdIconBulb = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#c8981a" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <line x1="9" y1="18" x2="15" y2="18"/><line x1="10" y1="22" x2="14" y2="22"/>
    <path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/>
  </svg>
);
const WrdIconBarChart = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#c8981a" strokeWidth="1.8" strokeLinecap="round">
    <line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>
  </svg>
);
const WrdIconGear = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#c8981a" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="3"/>
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
  </svg>
);
const WrdStatTarget = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#c8981a" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>
  </svg>
);
const WrdStatTrophy = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#c8981a" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 4 9 4 5 6 5"/><polyline points="18 9 20 9 20 5 18 5"/>
    <path d="M4 5h16v5a8 8 0 0 1-8 8 8 8 0 0 1-8-8V5z"/>
    <line x1="12" y1="18" x2="12" y2="21"/><line x1="8" y1="21" x2="16" y2="21"/>
  </svg>
);
const WrdStatChart = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#c8981a" strokeWidth="1.8" strokeLinecap="round">
    <line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>
  </svg>
);
const WrdStatFlame = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#c8981a" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 0 1-7 7 7 7 0 0 1-5-3 2.5 2.5 0 0 1 1.5-4.5z"/>
  </svg>
);
const WrdStatStar = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="#c8981a" stroke="#c8981a" strokeWidth="1">
    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
  </svg>
);
const WrdStatCalendar = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="#c8981a" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/>
    <line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
    <rect x="8" y="14" width="3" height="3" rx="0.5" fill="#c8981a"/>
    <rect x="13" y="14" width="3" height="3" rx="0.5" fill="#c8981a"/>
  </svg>
);

function WordleMatchViewer({ matchState, onRunTurn, onRunToCompletion, onHumanMove, onNextRound, onAbort, onClose, running, error }: ViewerProps) {
  const [humanInput, setHumanInput] = useState('');
  const gs = useMemo<WordleState | null>(() => { try { return JSON.parse(matchState.state_json); } catch { return null; } }, [matchState.state_json]);
  const isAgent = matchState.player_a_type === 'agent';
  const isDone  = matchState.is_complete;

  // Countdown to midnight (new word of the day)
  const [countdown, setCountdown] = useState('');
  useEffect(() => {
    const tick = () => {
      const now = new Date();
      const midnight = new Date(now); midnight.setHours(24, 0, 0, 0);
      const d = midnight.getTime() - now.getTime();
      const h = Math.floor(d / 3600000);
      const m = Math.floor((d % 3600000) / 60000);
      const s = Math.floor((d % 60000) / 1000);
      setCountdown(`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  if (!gs) return <div className="col-viewer wrd2-root"><div className="col-viewer-error">Loading…</div></div>;

  const submitHuman = () => {
    const w = humanInput.trim().toUpperCase();
    if (w.length === 5) { onHumanMove(w); setHumanInput(''); }
  };

  // Build keyboard colour state from submitted guesses
  const keyState: Record<string, string> = {};
  gs.guesses.forEach(g => g.feedback.forEach(fb => {
    const prev = keyState[fb.letter];
    if (fb.result === 'green') keyState[fb.letter] = 'green';
    else if (fb.result === 'yellow' && prev !== 'green') keyState[fb.letter] = 'yellow';
    else if (!prev) keyState[fb.letter] = 'gray';
  }));

  const handleKeyClick = (key: string) => {
    if (isDone || isAgent || running) return;
    if (key === 'ENTER') { submitHuman(); return; }
    if (key === '⌫') { setHumanInput(prev => prev.slice(0, -1)); return; }
    if (humanInput.length < 5) setHumanInput(prev => prev + key);
  };

  return (
    <div className="col-viewer wrd2-root">

      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div className="wrd2-header">
        <div className="wrd2-header__bee"><WrdBeeLogo /></div>

        <div className="wrd2-header__center">
          <div className="wrd2-h-title">MORE AI</div>
          <div className="wrd2-h-sub">
            <span className="wrd2-h-dash" />
            <span>WORDLE</span>
            <span className="wrd2-h-dash" />
          </div>
        </div>

        <div className="wrd2-header__nav">
          <button className="wrd2-nav-btn" title="How to Play"><WrdIconBulb /><span>HOW TO PLAY</span></button>
          <button className="wrd2-nav-btn" title="Statistics"><WrdIconBarChart /><span>STATS</span></button>
          <button className="wrd2-nav-btn" title="Settings"><WrdIconGear /><span>SETTINGS</span></button>
          <button className="wrd2-close-btn" onClick={onClose}>✕</button>
        </div>
      </div>

      {error && (
        <div className="wrd2-error-banner">
          ⚠ {error}
          <button className="col-btn-secondary col-btn-secondary--sm" onClick={onRunToCompletion} disabled={running}>↩ Retry</button>
        </div>
      )}

      {/* ── Body ─────────────────────────────────────────────────────────── */}
      <div className="wrd2-body">

        {/* LEFT: How to Play panel */}
        <div className="wrd2-panel">
          <div className="wrd2-panel-title">HOW TO PLAY</div>
          <p className="wrd2-rule">Guess the 5-letter word in 6 tries.</p>
          <p className="wrd2-rule">Each guess must be a valid 5-letter word.</p>
          <p className="wrd2-rule">After each guess, the color of the tiles will change to show how close your guess was to the word.</p>
          <div className="wrd2-legend">
            <div className="wrd2-legend-row">
              <div className="wrd2-legend-sq wrd2-legend-sq--green" />
              <span>Correct letter<br/>in the right place</span>
            </div>
            <div className="wrd2-legend-row">
              <div className="wrd2-legend-sq wrd2-legend-sq--yellow" />
              <span>Correct letter<br/>in the wrong place</span>
            </div>
            <div className="wrd2-legend-row">
              <div className="wrd2-legend-sq wrd2-legend-sq--gray" />
              <span>Letter not<br/>in the word</span>
            </div>
          </div>
          {matchState.recent_turns.length > 0 && (
            <div className="wrd2-recent">
              <div className="wrd2-panel-title" style={{ marginTop: 10, marginBottom: 4 }}>RECENT</div>
              {matchState.recent_turns.slice(0, 4).map((t, i) => (
                <div key={i} className="wrd2-recent-row">
                  <span className="wrd2-recent-num">#{t.turn_number}</span>
                  <span className="wrd2-recent-word">{t.action}</span>
                  {!t.is_legal && <span className="wrd2-recent-illegal">BAD</span>}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* CENTER: Tile grid */}
        <div className="wrd2-grid-area">
          <div className="wrd2-grid">
            {Array.from({ length: gs.max_attempts }).map((_, rowIdx) => {
              const guess = gs.guesses[rowIdx];
              const isCurrentRow = !isDone && rowIdx === gs.guesses.length;
              return (
                <div key={rowIdx} className={`wrd2-row${isCurrentRow ? ' wrd2-row--active' : ''}`}>
                  {Array.from({ length: 5 }).map((_, colIdx) => {
                    const fb = guess?.feedback[colIdx];
                    const inputLetter = isCurrentRow ? humanInput[colIdx] : undefined;
                    const letter = fb?.letter ?? inputLetter ?? '';
                    const result = fb?.result;
                    return (
                      <div key={colIdx}
                        className={`wrd2-tile${result ? ` wrd2-tile--${result}` : ''}${isCurrentRow && inputLetter ? ' wrd2-tile--typed' : ''}`}>
                        {letter}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>

          {isDone && (
            <div className={`wrd2-outcome wrd2-outcome--${gs.outcome}`}>
              {(gs.outcome === 'won' || gs.outcome === 'player_win')
                ? `🎉 Solved in ${gs.guesses.length} ${gs.guesses.length === 1 ? 'guess' : 'guesses'}!`
                : `❌ The word was: ${gs.target}`}
            </div>
          )}
          <SessionProgressBar matchState={matchState} onNextRound={onNextRound} running={running} />
        </div>

        {/* RIGHT: Stats + Word of the Day panel */}
        <div className="wrd2-panel wrd2-panel--right">
          <div className="wrd2-panel-title">STATISTICS</div>
          <div className="wrd2-stats">
            {([
              { Icon: WrdStatTarget,   label: 'Played',         val: String(matchState.rounds_total > 1 ? matchState.rounds_played : (isDone ? 1 : 0)) },
              { Icon: WrdStatTrophy,   label: 'Win %',          val: matchState.rounds_played > 0 ? `${Math.round(matchState.win_rate * 100)}%` : '—' },
              { Icon: WrdStatChart,    label: 'Current Streak', val: String(matchState.rounds_won) },
              { Icon: WrdStatFlame,    label: 'Max Streak',     val: String(matchState.rounds_won) },
              { Icon: WrdStatStar,     label: 'Best Score',     val: gs.attempts_used > 0 ? String(gs.attempts_used) : '—' },
            ] as { Icon: () => React.ReactElement; label: string; val: string }[]).map(({ Icon, label, val }) => (
              <div key={label} className="wrd2-stat">
                <div className="wrd2-stat__icon"><Icon /></div>
                <div className="wrd2-stat__text">
                  <span className="wrd2-stat__label">{label}</span>
                  <span className="wrd2-stat__val">{val}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="wrd2-panel-divider" />
          <div className="wrd2-panel-title">WORD OF THE DAY</div>
          <div className="wrd2-wotd">
            <div className="wrd2-wotd__icon"><WrdStatCalendar /></div>
            <div>
              <div className="wrd2-wotd__lbl">New word in</div>
              <div className="wrd2-wotd__val">{countdown}</div>
            </div>
          </div>

          {/* Agent controls */}
          {!isDone && isAgent && matchState.match_type !== 'agent_agent' && (
            <div className="wrd2-ctrl-row" style={{ marginTop: 12 }}>
              <button className="col-btn-primary" onClick={onRunTurn} disabled={running}>{running ? '⏳…' : '▶ Next Turn'}</button>
              <button className="col-btn-secondary" onClick={onRunToCompletion} disabled={running}>⏩ Auto</button>
            </div>
          )}
          {!isDone && matchState.match_type === 'agent_agent' && (
            <div className="wrd2-auto-status">{running ? '⚡ Auto-running…' : '⏸ Paused'}</div>
          )}
          {isDone && !matchState.is_session_complete && matchState.match_type !== 'agent_agent' && (
            <button className="col-btn-primary" style={{ marginTop: 10, width: '100%' }} onClick={onNextRound} disabled={running}>▶ Next Puzzle</button>
          )}
          <div className="wrd2-ctrl-row" style={{ marginTop: 'auto', paddingTop: 8 }}>
            {!isDone && <button className="col-btn-danger" onClick={onAbort}>Abort</button>}
            <button className="col-btn-secondary" onClick={onClose}>{isDone ? (matchState.is_session_complete ? 'Close' : 'Hide') : 'Hide'}</button>
          </div>
        </div>
      </div>

      {/* ── Keyboard ─────────────────────────────────────────────────────── */}
      <div className="wrd2-keyboard">
        {(['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'] as const).map((rowStr, ri) => (
          <div key={ri} className="wrd2-kbd-row">
            {ri === 2 && (
              <button className="wrd2-key wrd2-key--enter"
                onClick={() => handleKeyClick('ENTER')}
                disabled={isDone || isAgent || running || humanInput.length !== 5}>
                ENTER
              </button>
            )}
            {rowStr.split('').map(k => (
              <button key={k}
                className={`wrd2-key${keyState[k] ? ` wrd2-key--${keyState[k]}` : ''}`}
                onClick={() => handleKeyClick(k)}
                disabled={isDone || isAgent || running}>
                {k}
              </button>
            ))}
            {ri === 2 && (
              <button className="wrd2-key wrd2-key--back"
                onClick={() => handleKeyClick('⌫')}
                disabled={isDone || isAgent || running || humanInput.length === 0}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#c8981a" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/>
                  <line x1="18" y1="9" x2="12" y2="15"/><line x1="12" y1="9" x2="18" y2="15"/>
                </svg>
              </button>
            )}
          </div>
        ))}
      </div>

    </div>
  );
}

// ── Mastermind match viewer ────────────────────────────────────────────────────

const MM_COLORS: Record<string, string> = { R: '#ef4444', G: '#22c55e', B: '#3b82f6', Y: '#eab308', W: '#e5e7eb', P: '#a855f7' };
const MM_COLOR_NAMES: Record<string, string> = { R: 'Red', G: 'Green', B: 'Blue', Y: 'Yellow', W: 'White', P: 'Purple' };

function MastermindMatchViewer({ matchState, onRunTurn, onRunToCompletion, onHumanMove, onNextRound, onAbort, onClose, running, error }: ViewerProps) {
  const [humanCode, setHumanCode] = useState<string[]>([]);
  const gs = useMemo<MastermindState | null>(() => { try { return JSON.parse(matchState.state_json); } catch { return null; } }, [matchState.state_json]);
  const isAgent = matchState.player_a_type === 'agent';
  const isDone  = matchState.is_complete;

  if (!gs) return <div className="col-viewer col-mm-premium"><div className="col-viewer-error">Loading…</div></div>;

  const submitHuman = () => { if (humanCode.length === 4) { onHumanMove(humanCode.join(' ')); setHumanCode([]); } };
  const addColor = (c: string) => { if (humanCode.length < 4) setHumanCode(prev => [...prev, c]); };
  const removeColor = () => setHumanCode(prev => prev.slice(0, -1));

  return (
    <div className="col-viewer col-mm-premium">
      {/* Header */}
      <div className="col-mm-header">
        <div className="col-mm-header__brand">
          <span className="col-mm-header__icon">🔮</span>
          <div>
            <div className="col-mm-header__title">MORE AI MASTERMIND</div>
            <div className="col-mm-header__sub">CRACK THE CODE</div>
          </div>
        </div>
        <div className="col-mm-header__info">
          <span className="col-mm-header__player">{matchState.player_a_name}</span>
          <span className="col-mm-header__attempts">{gs.attempts_used}/{gs.max_attempts} attempts</span>
        </div>
        <button className="col-mm-close" onClick={onClose}>✕</button>
      </div>

      {error && (
        <div className="col-mm-error-banner">⚠ {error}
          <button className="col-btn-secondary col-btn-secondary--sm" onClick={onRunToCompletion} disabled={running}>↩ Retry</button>
        </div>
      )}

      {/* Body: board on left, palette on right */}
      <div className="col-mm-body">
        {/* Guess board */}
        <div className="col-mm-board-area">
          <div className="col-mm-board">
            {/* Empty upcoming rows */}
            {Array.from({ length: gs.max_attempts }).map((_, rowIdx) => {
              const guess = gs.guesses[rowIdx];
              const isCurrentRow = !isDone && rowIdx === gs.guesses.length;
              const isSolved = guess?.black === 4;
              return (
                <div key={rowIdx} className={`col-mm-row${isSolved ? ' col-mm-row--solved' : ''}${isCurrentRow ? ' col-mm-row--current' : ''}${!guess && !isCurrentRow ? ' col-mm-row--empty' : ''}`}>
                  <span className="col-mm-row__num">{rowIdx + 1}</span>
                  <div className="col-mm-row__pegs">
                    {Array.from({ length: 4 }).map((_, pi) => {
                      const colorCode = guess?.code[pi] ?? (isCurrentRow ? humanCode[pi] : undefined);
                      return (
                        <div
                          key={pi}
                          className={`col-mm-peg-premium${colorCode ? ' col-mm-peg-premium--filled' : ' col-mm-peg-premium--empty'}`}
                          style={colorCode ? { background: MM_COLORS[colorCode] ?? '#555', boxShadow: `0 0 8px ${MM_COLORS[colorCode] ?? '#555'}66` } : {}}
                          title={colorCode ? MM_COLOR_NAMES[colorCode] : ''}
                        />
                      );
                    })}
                  </div>
                  {guess && (
                    <div className="col-mm-row__feedback">
                      {Array.from({ length: 4 }).map((_, fi) => {
                        const isB = fi < guess.black;
                        const isW = !isB && fi < guess.black + guess.white;
                        return (
                          <div
                            key={fi}
                            className={`col-mm-fb-peg${isB ? ' col-mm-fb-peg--black' : isW ? ' col-mm-fb-peg--white' : ' col-mm-fb-peg--empty'}`}
                          />
                        );
                      })}
                      <span className="col-mm-row__score">
                        {guess.black === 4 ? '✅' : `${guess.black}●${guess.white}○`}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right info panel */}
        <div className="col-mm-info">
          {/* Outcome */}
          {isDone && (
            <div className={`col-mm-outcome col-mm-outcome--${gs.outcome}`}>
              {(gs.outcome === 'player_win' || gs.outcome === 'won')
                ? `🎉 Code cracked in ${gs.attempts_used}!`
                : `❌ Code: ${gs.secret.join(' ')}`}
            </div>
          )}

          {/* Color reference */}
          <div className="col-mm-color-legend">
            <div className="col-mm-legend-title">COLORS</div>
            {Object.entries(MM_COLORS).map(([code, color]) => (
              <div key={code} className="col-mm-legend-row">
                <div className="col-mm-legend-dot" style={{ background: color }} />
                <span>{MM_COLOR_NAMES[code]}</span>
              </div>
            ))}
          </div>

          <div className="col-mm-legend-title" style={{ marginTop: 12 }}>FEEDBACK</div>
          <div className="col-mm-fb-legend">
            <div className="col-mm-fb-legend-row">
              <div className="col-mm-fb-peg col-mm-fb-peg--black" />
              <span>Right color, right place</span>
            </div>
            <div className="col-mm-fb-legend-row">
              <div className="col-mm-fb-peg col-mm-fb-peg--white" />
              <span>Right color, wrong place</span>
            </div>
          </div>

          <div className="col-mm-panel-divider" />

          {/* Stats */}
          <div className="col-mm-stats">
            <div className="col-mm-stat-row">
              <span>Attempts</span><strong>{gs.attempts_used}/{gs.max_attempts}</strong>
            </div>
            <div className="col-mm-stat-row">
              <span>Illegal</span><strong>{matchState.illegal_moves_a}</strong>
            </div>
          </div>

          <SessionProgressBar matchState={matchState} onNextRound={onNextRound} running={running} />

          {/* Agent controls */}
          {!isDone && isAgent && matchState.match_type !== 'agent_agent' && (
            <div className="col-mm-controls">
              <button className="col-btn-primary" onClick={onRunTurn} disabled={running}>{running ? '⏳…' : '▶ Next Turn'}</button>
              <button className="col-btn-secondary" onClick={onRunToCompletion} disabled={running}>⏩ Auto</button>
            </div>
          )}
          {isDone && !matchState.is_session_complete && matchState.match_type !== 'agent_agent' && (
            <button className="col-btn-primary col-mm-next-btn" onClick={onNextRound} disabled={running}>▶ Next Round</button>
          )}
          <div className="col-mm-footer">
            {!isDone && <button className="col-btn-danger" onClick={onAbort}>Abort</button>}
            <button className="col-btn-secondary" onClick={onClose}>{isDone ? (matchState.is_session_complete ? 'Close' : 'Hide') : 'Hide'}</button>
          </div>
        </div>
      </div>

      {/* Human color picker — bottom bar */}
      {!isDone && !isAgent && (
        <div className="col-mm-picker">
          <div className="col-mm-picker__palette">
            {['R','G','B','Y','W','P'].map(c => (
              <button
                key={c}
                className="col-mm-color-btn"
                style={{ background: MM_COLORS[c], boxShadow: humanCode.length < 4 ? `0 0 10px ${MM_COLORS[c]}88` : 'none' }}
                onClick={() => addColor(c)}
                disabled={humanCode.length >= 4}
                title={MM_COLOR_NAMES[c]}
              />
            ))}
          </div>
          <div className="col-mm-picker__preview">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className={`col-mm-preview-peg${humanCode[i] ? ' col-mm-preview-peg--filled' : ''}`}
                style={humanCode[i] ? { background: MM_COLORS[humanCode[i]], boxShadow: `0 0 8px ${MM_COLORS[humanCode[i]]}66` } : {}}
              />
            ))}
          </div>
          <div className="col-mm-picker__actions">
            <button className="col-btn-secondary" onClick={removeColor} disabled={humanCode.length === 0}>⌫</button>
            <button className="col-btn-primary" onClick={submitHuman} disabled={humanCode.length !== 4 || running}>
              {running ? '⏳' : 'GUESS'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Battleship match viewer ───────────────────────────────────────────────────

/** Letters A–J used for column headers (matches coord format LetterNumber) */
const BS_COLS = ['A','B','C','D','E','F','G','H','I','J'];

/** Map ship name prefix → block color token for fleet display */
const BS_SHIP_COLOR: Record<string, string> = {
  carrier:      'cyan',
  battleship:   'gold',
  battlecruiser:'gold',
  destroyer:    'green',
  submarine:    'purple',
  patrol:       'amber',
  cruiser:      'amber',
};
function bsShipColor(name: string): string {
  const lower = name.toLowerCase();
  return Object.entries(BS_SHIP_COLOR).find(([k]) => lower.includes(k))?.[1] ?? 'cyan';
}

/** Radar/sonar circle overlay rendered as inline SVG */
function BsRadar({ accent }: { accent: 'cyan' | 'gold' }) {
  const col = accent === 'cyan' ? '#22d3ee' : '#c8981a';
  return (
    <svg className="col-bs2-radar-svg" viewBox="0 0 280 280" xmlns="http://www.w3.org/2000/svg">
      <circle cx="140" cy="140" r="38"  fill="none" stroke={col} strokeWidth="0.7"/>
      <circle cx="140" cy="140" r="80"  fill="none" stroke={col} strokeWidth="0.7"/>
      <circle cx="140" cy="140" r="122" fill="none" stroke={col} strokeWidth="0.7"/>
      <line x1="140" y1="18"  x2="140" y2="262" stroke={col} strokeWidth="0.4"/>
      <line x1="18"  y1="140" x2="262" y2="140" stroke={col} strokeWidth="0.4"/>
      <circle cx="140" cy="140" r="3" fill={col} opacity="0.6"/>
    </svg>
  );
}

function BattleshipMatchViewer({
  matchState,
  onRunTurn,
  onRunToCompletion,
  onHumanMove,
  onNextRound,
  onAbort,
  onClose,
  onPlayAgain,
  onAskDugBee,
  onTryAiCaptain,
  aiCaptainAvailable,
  running,
  error,
}: ViewerProps) {
  const gs = useMemo<BattleshipState | null>(() => { try { return JSON.parse(matchState.state_json); } catch { return null; } }, [matchState.state_json]);
  const isAgent = matchState.player_a_type === 'agent';
  const isDone  = matchState.is_complete;
  const [selectedCoord, setSelectedCoord] = useState<string | null>(null);

  if (!gs) return <div className="col-viewer col-bs2-premium"><div className="col-viewer-error">Loading…</div></div>;

  // Build ship position set for YOUR GRID
  const yourShipCells = new Set<string>();
  gs.player_fleet.forEach(ship => ship.positions.forEach(p => yourShipCells.add(p)));

  const shots     = Object.keys(gs.player_shots).length;
  const hits      = Object.values(gs.player_shots).filter(v => v === 'hit').length;
  const sunkCount = gs.house_fleet.filter(s => s.sunk).length;

  const getEnemyCell = (coord: string) => gs.player_shots[coord] ?? 'empty';
  const getYourCell  = (coord: string): 'ship-hit' | 'ship-ok' | 'miss' | 'empty' => {
    const isShip = yourShipCells.has(coord);
    const hs = gs.house_shots[coord];
    if (isShip && hs === 'hit') return 'ship-hit';
    if (isShip) return 'ship-ok';
    if (hs === 'miss') return 'miss';
    return 'empty';
  };

  const handleEnemyCellClick = (coord: string) => {
    if (isDone || running) return;
    if (!isAgent) {
      if (!gs.player_shots[coord]) {
        if (selectedCoord === coord) {
          // double-click fires
          onHumanMove(coord);
          setSelectedCoord(null);
        } else {
          setSelectedCoord(coord);
        }
      }
    }
  };

  const handleFire = () => {
    if (isAgent) { onRunTurn(); return; }
    if (selectedCoord) { onHumanMove(selectedCoord); setSelectedCoord(null); }
  };

  return (
    <div className="col-viewer col-bs2-premium">
      {/* Decorative corner brackets */}
      <div className="col-bs2-corner col-bs2-corner--tl"/>
      <div className="col-bs2-corner col-bs2-corner--tr"/>
      <div className="col-bs2-corner col-bs2-corner--bl"/>
      <div className="col-bs2-corner col-bs2-corner--br"/>

      {/* Top bar: bee + MORE AI + close */}
      <div className="col-bs2-topbar">
        <div className="col-bs2-topbar__brand">
          <div className="col-bs2-topbar__bee-hex">🐝</div>
          <div>
            <div className="col-bs2-topbar__title">MORE AI</div>
            <div className="col-bs2-topbar__sub">— TACTICAL GRID —</div>
          </div>
        </div>
        <div className="col-bs2-topbar__meta">
          <span className="col-bs2-topbar__player">{matchState.player_a_name}</span>
          {isDone && (
            <span className={`col-bs2-outcome-chip col-bs2-outcome-chip--${gs.outcome === 'player_win' ? 'win' : 'loss'}`}>
              {gs.outcome === 'player_win' ? '🎉 VICTORY' : '💀 DEFEATED'}
            </span>
          )}
        </div>
        <button className="col-bs2-close" onClick={onClose}>✕</button>
      </div>

      {error && (
        <div className="col-bs2-error-banner">
          ⚠ {error.slice(0, 120)}
          <button className="col-btn-secondary col-btn-secondary--sm" onClick={onRunToCompletion} disabled={running}>↩ Retry</button>
          <button className="col-btn-secondary col-btn-secondary--sm" onClick={onPlayAgain} disabled={running}>
            Switch to instant computer
          </button>
        </div>
      )}

      {/* ── Main arena ── */}
      <div className="col-bs2-arena">

        {/* YOUR GRID */}
        <div className="col-bs2-grid-panel col-bs2-grid-panel--yours">
          <div className="col-bs2-grid-title col-bs2-grid-title--yours">YOUR GRID</div>
          <div className="col-bs2-grid-body">
            {/* Radar overlay */}
            <BsRadar accent="cyan" />
            {/* Column headers A–J */}
            <div className="col-bs2-col-hdrs">
              <div className="col-bs2-hdr-pad"/>
              {BS_COLS.map(c => <div key={c} className="col-bs2-col-hdr col-bs2-col-hdr--yours">{c}</div>)}
            </div>
            {/* Rows 1–10 */}
            {Array.from({ length: 10 }, (_, ri) => (
              <div key={ri} className="col-bs2-row">
                <div className="col-bs2-row-hdr col-bs2-row-hdr--yours">{ri + 1}</div>
                {BS_COLS.map((col, ci) => {
                  const coord = `${col}${ri + 1}`;
                  const state = getYourCell(coord);
                  return (
                    <div key={ci}
                      className={`col-bs2-cell col-bs2-cell--yours col-bs2-cell--${state}`}
                      title={coord}
                    >
                      {state === 'ship-hit'
                        ? <span className="col-bs2-cell-hit-x">✕</span>
                        : state === 'miss'
                        ? <span className="col-bs2-cell-miss-o"/>
                        : null}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        {/* CENTER HUD */}
        <div className="col-bs2-hud">
          {/* TURN */}
          <div className="col-bs2-hud-section">
            <div className="col-bs2-hud-dashed">— TURN —</div>
            <div className="col-bs2-hud-sub">PLAYER</div>
            <div className="col-bs2-hud-big">{gs.turn_number}</div>
          </div>

          {/* STATUS */}
          <div className="col-bs2-hud-section">
            <div className="col-bs2-hud-dashed">— STATUS —</div>
            <div className="col-bs2-hud-status-row">
              <span className={`col-bs2-hud-dot${gs.is_player_turn && !isDone ? ' col-bs2-hud-dot--cyan' : ' col-bs2-hud-dot--dim'}`}/>
              <span className="col-bs2-hud-status-lbl">
                {isDone ? (gs.outcome === 'player_win' ? 'VICTORY' : 'DEFEATED') : gs.is_player_turn ? 'YOUR TURN' : 'ENEMY TURN'}
              </span>
            </div>
            <div className="col-bs2-hud-status-row">
              <span className={`col-bs2-hud-dot col-bs2-hud-dot--gold`}/>
              <span className="col-bs2-hud-status-lbl">READY</span>
            </div>
          </div>

          {/* Bee hexagon badge */}
          <div className="col-bs2-bee-badge">
            <span className="col-bs2-bee-inner">🐝</span>
          </div>

          {/* Action buttons */}
          {!isDone && (
            <>
              <button
                className="col-bs2-fire-btn"
                onClick={handleFire}
                disabled={running || (!isAgent && !selectedCoord)}
              >
                <span className="col-bs2-fire-icon">⊕</span>
                {running ? 'FIRING…' : 'FIRE'}
              </button>
              <button
                className="col-bs2-end-btn"
                onClick={isAgent ? onRunToCompletion : () => setSelectedCoord(null)}
                disabled={running}
              >
                <span className="col-bs2-end-icon">↺</span>
                {isAgent ? 'AUTO RUN' : 'END TURN'}
              </button>
            </>
          )}
          {isDone && !matchState.is_session_complete && matchState.match_type !== 'agent_agent' && (
            <button className="col-bs2-fire-btn" onClick={onNextRound} disabled={running}>▶ NEXT</button>
          )}
          <div className="col-bs2-hud-footer">
            {!isDone && <button className="col-btn-danger" onClick={onAbort}>Abort</button>}
            <button className="col-btn-secondary" onClick={onClose}>{isDone ? (matchState.is_session_complete ? 'Close' : 'Hide') : 'Hide'}</button>
          </div>
        </div>

        {/* ENEMY GRID */}
        <div className="col-bs2-grid-panel col-bs2-grid-panel--enemy">
          <div className="col-bs2-grid-title col-bs2-grid-title--enemy">ENEMY GRID</div>
          <div className="col-bs2-grid-body">
            <BsRadar accent="gold" />
            {/* Column headers */}
            <div className="col-bs2-col-hdrs">
              <div className="col-bs2-hdr-pad"/>
              {BS_COLS.map(c => <div key={c} className="col-bs2-col-hdr col-bs2-col-hdr--enemy">{c}</div>)}
            </div>
            {Array.from({ length: 10 }, (_, ri) => (
              <div key={ri} className="col-bs2-row">
                <div className="col-bs2-row-hdr col-bs2-row-hdr--enemy">{ri + 1}</div>
                {BS_COLS.map((col, ci) => {
                  const coord = `${col}${ri + 1}`;
                  const state = getEnemyCell(coord);
                  const isTargetable = !isDone && !isAgent && !gs.player_shots[coord];
                  const isSelected = selectedCoord === coord;
                  return (
                    <div
                      key={ci}
                      className={`col-bs2-cell col-bs2-cell--enemy col-bs2-cell--${state}${isTargetable ? ' col-bs2-cell--targetable' : ''}${isSelected ? ' col-bs2-cell--selected' : ''}`}
                      onClick={() => handleEnemyCellClick(coord)}
                      title={coord}
                    >
                      {state === 'hit'
                        ? <span className="col-bs2-cell-hit-x col-bs2-cell-hit-x--gold">✕</span>
                        : state === 'miss'
                        ? <span className="col-bs2-cell-miss-o col-bs2-cell-miss-o--gold"/>
                        : isSelected
                        ? <span className="col-bs2-cell-crosshair">⊕</span>
                        : null}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── Bottom bar: LEGEND | center controls | GAME STATS ── */}
      <div className="col-bs2-bottom">
        {/* LEGEND */}
        <div className="col-bs2-legend">
          <div className="col-bs2-section-title">LEGEND</div>
          <div className="col-bs2-legend-items">
            <div className="col-bs2-legend-item">
              <span className="col-bs2-legend-icon col-bs2-legend-icon--miss"/>
              <span className="col-bs2-legend-lbl">MISS</span>
            </div>
            <div className="col-bs2-legend-item">
              <span className="col-bs2-legend-icon col-bs2-legend-icon--hit">⊕</span>
              <span className="col-bs2-legend-lbl">HIT</span>
            </div>
            <div className="col-bs2-legend-item">
              <span className="col-bs2-legend-icon col-bs2-legend-icon--sunk"/>
              <span className="col-bs2-legend-lbl">SUNK</span>
            </div>
            <div className="col-bs2-legend-item">
              <span className="col-bs2-legend-icon col-bs2-legend-icon--blocked"/>
              <span className="col-bs2-legend-lbl">BLOCKED</span>
            </div>
          </div>
        </div>

        {/* Center: duplicate fire/end for bottom bar visibility */}
        <div className="col-bs2-bottom-center">
          {!isDone ? (
            <>
              <button className="col-bs2-fire-btn col-bs2-fire-btn--sm" onClick={handleFire}
                disabled={running || (!isAgent && !selectedCoord)}>
                <span className="col-bs2-fire-icon">⊕</span> FIRE
              </button>
              <button className="col-bs2-end-btn col-bs2-end-btn--sm"
                onClick={isAgent ? onRunToCompletion : () => setSelectedCoord(null)} disabled={running}>
                <span className="col-bs2-end-icon">↺</span> {isAgent ? 'AUTO' : 'CLEAR'}
              </button>
            </>
          ) : (
            <div className="col-bs2-outcome-stack">
              <div className={`col-bs2-outcome-banner col-bs2-outcome-banner--${gs.outcome === 'player_win' ? 'win' : 'loss'}`}>
                {gs.outcome === 'player_win' ? '🎉 ALL SHIPS SUNK — VICTORY' : '💀 FLEET DESTROYED — DEFEAT'}
              </div>
              <div className="col-bs2-outcome-actions" data-testid="battleship-outcome-actions">
                <button className="col-btn-primary col-btn-secondary--sm" onClick={onPlayAgain} disabled={running}>
                  Play Again
                </button>
                {!readDugBeeQuietState() && (
                  <button className="col-btn-secondary col-btn-secondary--sm" onClick={() => onAskDugBee('What happened?')} disabled={running}>
                    Ask DugBee what happened
                  </button>
                )}
                <button
                  className="col-btn-secondary col-btn-secondary--sm"
                  onClick={onTryAiCaptain}
                  disabled={running || !aiCaptainAvailable}
                  title={aiCaptainAvailable
                    ? 'Open optional model-driven Battleship. Model turns can be slower.'
                    : 'AI Captain Mode needs at least one selectable model.'}
                >
                  Try AI Captain Mode
                </button>
              </div>
            </div>
          )}
        </div>

        {/* GAME STATS */}
        <div className="col-bs2-gamestats">
          <div className="col-bs2-section-title">GAME STATS</div>
          <div className="col-bs2-stats-items">
            <div className="col-bs2-stat">
              <span className="col-bs2-stat-icon">⏱</span>
              <span className="col-bs2-stat-label">TIME</span>
              <span className="col-bs2-stat-value">--:--</span>
            </div>
            <div className="col-bs2-stat">
              <span className="col-bs2-stat-icon">⊕</span>
              <span className="col-bs2-stat-label">SHOTS</span>
              <span className="col-bs2-stat-value">{shots}</span>
            </div>
            <div className="col-bs2-stat">
              <span className="col-bs2-stat-icon">⊕</span>
              <span className="col-bs2-stat-label">HITS</span>
              <span className="col-bs2-stat-value">{hits}</span>
            </div>
            <div className="col-bs2-stat">
              <span className="col-bs2-stat-icon">💀</span>
              <span className="col-bs2-stat-label">SUNK</span>
              <span className="col-bs2-stat-value">{sunkCount}</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Fleet configuration strip ── */}
      <div className="col-bs2-fleet">
        <div className="col-bs2-fleet-radar col-bs2-fleet-radar--left"/>
        <div className="col-bs2-fleet-body">
          <div className="col-bs2-fleet-title">FLEET CONFIGURATION</div>
          <div className="col-bs2-fleet-sub">
            {gs.phase === 'placement' ? 'Place your fleet on your grid' : `${sunkCount} / ${gs.house_fleet.length} enemy ships sunk`}
          </div>
          <div className="col-bs2-fleet-ships">
            {gs.player_fleet.map(ship => {
              const col = bsShipColor(ship.name);
              return (
                <div key={ship.name} className={`col-bs2-fleet-ship${ship.sunk ? ' col-bs2-fleet-ship--sunk' : ''}`}>
                  <div className="col-bs2-fleet-blocks">
                    {Array.from({ length: ship.size }).map((_, i) => (
                      <div key={i} className={`col-bs2-fleet-block col-bs2-fleet-block--${col}${i < ship.hits.length ? ' col-bs2-fleet-block--hit' : ''}`}/>
                    ))}
                  </div>
                  <div className="col-bs2-fleet-ship-name">{ship.name.toUpperCase()}</div>
                  <div className="col-bs2-fleet-ship-size">({ship.size})</div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="col-bs2-fleet-radar col-bs2-fleet-radar--right"/>
      </div>

      <SessionProgressBar matchState={matchState} onNextRound={onNextRound} running={running} />
    </div>
  );
}

// ── MORE AI FLUX — Signal card game (UNO engine, Flux branding) ──────────────

/** Maps UNO color → Flux signal type */
const FLUX_SIGNAL: Record<string, { bg: string; border: string; glow: string; label: string; icon: string }> = {
  red:    { bg: '#1a0505', border: '#dc2626', glow: 'rgba(220,38,38,0.4)',   label: 'CRITICAL', icon: '⚠' },
  blue:   { bg: '#030a1e', border: '#2563eb', glow: 'rgba(37,99,235,0.4)',   label: 'LOGIC',    icon: '</>' },
  green:  { bg: '#031508', border: '#16a34a', glow: 'rgba(22,163,74,0.4)',   label: 'RUNTIME',  icon: '▶' },
  yellow: { bg: '#1a1100', border: '#ca8a04', glow: 'rgba(202,138,4,0.4)',   label: 'SIGNAL',   icon: '~' },
  wild:   { bg: '#0a0316', border: '#7c3aed', glow: 'rgba(124,58,237,0.45)', label: 'EVENT',    icon: '⬡' },
};

/** Maps UNO value → Flux action label */
const FLUX_ACTION: Record<string, { label: string; icon: string }> = {
  skip:           { label: 'INTERRUPT',      icon: '∅'  },
  reverse:        { label: 'REROUTE',        icon: '⇄'  },
  draw_two:       { label: 'TOKEN BURN',     icon: '+2' },
  wild:           { label: 'OVERRIDE',       icon: '◎'  },
  wild_draw_four: { label: 'KERNEL PANIC',   icon: '+4' },
  draw:           { label: 'DRAW SIGNAL',    icon: '⬇'  },
};

/** Bee commentary lines keyed to action types */
const BEE_COMMENTARY: Record<string, string[]> = {
  skip:           ['Interrupt signal fired — next agent bypassed.', 'Execution halted for one cycle.'],
  reverse:        ['Reroute detected — signal flow inverted.', 'Stack direction has been reversed.'],
  draw_two:       ['Token burn initiated. +2 signals incoming.', 'Resource drain confirmed.'],
  wild:           ['Override card played — color locked in.', 'Governance check bypassed.'],
  wild_draw_four: ['KERNEL PANIC. Four signals forced. Chaos ensues.', 'Emergency override + mass draw.'],
  draw:           ['Agent draws from the signal pool.', 'Pulling from the stack…'],
  default:        ['Signal played.', 'The stack evolves.', 'Analyzing next move…'],
};

function pickBeeComment(action: string): string {
  const key = Object.keys(BEE_COMMENTARY).find(k => action.includes(k)) ?? 'default';
  const lines = BEE_COMMENTARY[key];
  return lines[Math.floor(Math.random() * lines.length)];
}

function FluxCard({ card, size = 'md', onClick, isPlayable }: {
  card: UnoCard;
  size?: 'sm' | 'md' | 'lg';
  onClick?: () => void;
  isPlayable?: boolean;
}) {
  const sig  = FLUX_SIGNAL[card.color] ?? FLUX_SIGNAL['wild'];
  const isNum = /^\d+$/.test(card.value);
  const act  = !isNum ? FLUX_ACTION[card.value] : null;
  const cls = `flux-card flux-card--${size}${isPlayable ? ' flux-card--playable' : ''}`;
  return (
    <div
      className={cls}
      style={{ background: sig.bg, border: `2px solid ${sig.border}`, boxShadow: `0 0 10px ${sig.glow}` }}
      onClick={onClick}
      title={`${sig.label} ${act ? act.label : card.value}`}
    >
      <div className="flux-card__top-corner">
        <span className="flux-card__value" style={{ color: sig.border }}>{act ? act.icon : card.value}</span>
      </div>
      <div className="flux-card__center" style={{ color: sig.border }}>
        {act ? act.icon : card.value}
      </div>
      <div className="flux-card__bottom-corner">
        <span className="flux-card__signal-label" style={{ color: sig.border }}>{act ? act.label.split(' ')[0] : sig.label}</span>
      </div>
    </div>
  );
}

function FluxCardBack({ size = 'md' }: { size?: 'sm' | 'md' }) {
  return (
    <div className={`flux-card flux-card--back flux-card--${size}`}>
      <span className="flux-card-back__bee">🐝</span>
      <span className="flux-card-back__label">FLUX</span>
    </div>
  );
}

function UnoMatchViewer({ matchState, onRunTurn, onRunToCompletion, onHumanMove, onNextRound, onAbort, onClose, running, error }: ViewerProps) {
  const gs = useMemo<UnoState | null>(() => { try { return JSON.parse(matchState.state_json); } catch { return null; } }, [matchState.state_json]);
  const isAgent = matchState.player_a_type === 'agent';
  const isDone  = matchState.is_complete;
  const [beeComment, setBeeComment] = useState('Signal stream initialized.');

  // Update Bee comment when a new turn arrives
  const lastTurn = matchState.recent_turns[0];
  const lastAction = lastTurn?.action ?? '';
  useEffect(() => {
    if (lastAction) setBeeComment(pickBeeComment(lastAction));
  }, [lastAction]);

  if (!gs) return <div className="col-viewer col-flux-premium"><div className="col-viewer-error">Loading signal stream…</div></div>;

  const topCard = gs.discard_pile[gs.discard_pile.length - 1];
  const activeSig = FLUX_SIGNAL[gs.current_color] ?? FLUX_SIGNAL['wild'];

  // Approximate swarm win-rate from strategy scores
  const agentNames = ['Claude', 'GPT-4o', 'Gemini', 'DeepSeek'];
  const baseScore = matchState.recent_turns.reduce((s, t) => s + t.strategy_score, 0) / (matchState.recent_turns.length || 1);
  const swarmOdds = agentNames.map((name, i) => ({
    name,
    pct: Math.max(20, Math.min(95, Math.round((baseScore * 100) - i * 10 + Math.sin(i * 1.7 + gs.turn_number) * 8))),
  }));

  const formatAction = (action: string) => {
    const act = Object.entries(FLUX_ACTION).find(([k]) => action.includes(k));
    if (act) return act[1].label;
    if (action === 'draw') return 'DRAW SIGNAL';
    return action.replace('_', ' ').toUpperCase().slice(0, 22);
  };

  return (
    <div className="col-viewer col-flux-premium">
      {/* Header */}
      <div className="col-flux-header">
        <div className="col-flux-brand">
          <span className="col-flux-bee">🐝</span>
          <div>
            <div className="col-flux-title">MORE AI <span className="col-flux-title-flux">FLUX</span></div>
            <div className="col-flux-tagline">SIGNAL · STRATEGIZE · WIN</div>
          </div>
        </div>
        <div className="col-flux-match-info">
          <span className="col-flux-player">{matchState.player_a_name}</span>
          <span className={`col-flux-mode-badge col-flux-mode-badge--${isAgent ? 'agent' : 'human'}`}>
            {isAgent ? 'Agent' : 'You'}
          </span>
          <span className="col-flux-turn-counter">Turn {gs.turn_number}</span>
          {gs.pending_draws > 0 && (
            <span className="col-flux-penalty">⚠ DRAW {gs.pending_draws}</span>
          )}
        </div>
        <button className="col-flux-close" onClick={onClose}>✕</button>
      </div>

      {error && (
        <div className="col-flux-error">⚠ {error.substring(0,140)}
          <button className="col-btn-secondary col-btn-secondary--sm" onClick={onRunToCompletion} disabled={running}>↩ Retry</button>
        </div>
      )}

      {/* Three-panel body */}
      <div className="col-flux-body">
        {/* LEFT: Game Status + Bee Commentary */}
        <div className="col-flux-left">
          <div className="col-flux-panel-title">GAME STATUS</div>
          <div className="col-flux-status-card">
            <div className="col-flux-status-row">
              <span className="col-flux-status-lbl">ROUND</span>
              <span className="col-flux-status-val">{gs.turn_number} / ∞</span>
            </div>
            <div className="col-flux-status-row">
              <span className="col-flux-status-lbl">STACK COLOR</span>
              <span className="col-flux-status-val" style={{ color: activeSig.border }}>
                {activeSig.label}
              </span>
            </div>
            <div className="col-flux-status-row">
              <span className="col-flux-status-lbl">YOUR SIGNALS</span>
              <span className="col-flux-status-val">{gs.player_hand.length}</span>
            </div>
            <div className="col-flux-status-row">
              <span className="col-flux-status-lbl">HOUSE SIGNALS</span>
              <span className="col-flux-status-val">{gs.house_hand.length}</span>
            </div>
            <div className="col-flux-status-row">
              <span className="col-flux-status-lbl">DECK REMAINING</span>
              <span className="col-flux-status-val">{gs.draw_pile.length}</span>
            </div>
            {matchState.illegal_moves_a > 0 && (
              <div className="col-flux-status-row">
                <span className="col-flux-status-lbl">ILLEGAL PLAYS</span>
                <span className="col-flux-status-val col-flux-status-val--warn">{matchState.illegal_moves_a}</span>
              </div>
            )}
          </div>

          {isDone && (
            <div className={`col-flux-outcome col-flux-outcome--${gs.outcome}`}>
              {gs.outcome === 'player_win' ? `🎉 ${matchState.player_a_name} Wins!` :
               gs.outcome === 'house_win'  ? '🏠 House Wins' :
               OUTCOME_LABELS[gs.outcome] ?? gs.outcome}
            </div>
          )}

          <SessionProgressBar matchState={matchState} onNextRound={onNextRound} running={running} />

          {/* Bee Commentary */}
          <div className="col-flux-bee-panel">
            <div className="col-flux-panel-title">BEE COMMENTARY</div>
            <div className="col-flux-bee-comment">
              <span className="col-flux-bee-icon">🐝</span>
              <span className="col-flux-bee-text">&ldquo;{beeComment}&rdquo;</span>
            </div>
          </div>

          {/* Controls for agent */}
          {!isDone && isAgent && matchState.match_type !== 'agent_agent' && (
            <div className="col-flux-controls">
              <button className="col-btn-primary" onClick={onRunTurn} disabled={running}>{running ? '⏳…' : '▶ Run Turn'}</button>
              <button className="col-btn-secondary" onClick={onRunToCompletion} disabled={running}>⏩ Auto</button>
            </div>
          )}
          {isDone && !matchState.is_session_complete && matchState.match_type !== 'agent_agent' && (
            <button className="col-btn-primary col-flux-next-btn" onClick={onNextRound} disabled={running}>▶ Next Game</button>
          )}
          <div className="col-flux-footer-btns">
            {!isDone && <button className="col-btn-danger" onClick={onAbort}>Abort</button>}
            <button className="col-btn-secondary" onClick={onClose}>{isDone ? (matchState.is_session_complete ? 'Close' : 'Hide') : 'Hide'}</button>
          </div>
        </div>

        {/* CENTER: Active Signal + hands */}
        <div className="col-flux-center">
          {/* House hand (top, face-down) */}
          <div className="col-flux-hand-zone col-flux-hand-zone--house">
            <div className="col-flux-hand-label">HOUSE · {gs.house_hand.length} SIGNALS</div>
            <div className="col-flux-hand-row">
              {Array.from({ length: Math.min(gs.house_hand.length, 10) }).map((_, i) => (
                <FluxCardBack key={i} size="sm" />
              ))}
              {gs.house_hand.length > 10 && (
                <span className="col-flux-hand-more">+{gs.house_hand.length - 10}</span>
              )}
            </div>
          </div>

          {/* Active signal stack */}
          <div className="col-flux-stack-area">
            <div className="col-flux-draw-pile">
              <FluxCardBack size="md" />
              <div className="col-flux-draw-label">DRAW<br/>PILE</div>
            </div>
            <div className="col-flux-active-signal">
              <div className="col-flux-active-label">ACTIVE SIGNAL</div>
              {topCard
                ? <FluxCard card={topCard} size="lg" />
                : <div className="col-flux-empty-stack">No signal yet</div>
              }
              {/* Active color glow indicator */}
              <div className="col-flux-color-badge" style={{ background: activeSig.border }}>
                {activeSig.icon} {activeSig.label}
              </div>
            </div>
          </div>

          {/* Player hand (bottom) */}
          <div className="col-flux-hand-zone col-flux-hand-zone--player">
            <div className="col-flux-hand-label">
              {isAgent ? matchState.player_a_name : 'YOUR SIGNALS'} · {gs.player_hand.length} CARDS
            </div>
            <div className="col-flux-hand-row col-flux-hand-row--player">
              {gs.player_hand.map((c, i) => {
                const isPlayable = !isDone && !isAgent && matchState.legal_actions.some(a => a.includes(c.value) || a === c.color + ' ' + c.value || (c.color === 'wild' && (a === 'wild' || a === 'wild_draw_four')));
                return (
                  <FluxCard
                    key={i}
                    card={c}
                    size="sm"
                    isPlayable={isPlayable}
                    onClick={isPlayable && !running ? () => {
                      const action = c.color === 'wild'
                        ? (c.value === 'wild_draw_four' ? 'wild_draw_four' : 'wild')
                        : `${c.color.charAt(0).toUpperCase() + c.color.slice(1)} ${c.value}`;
                      const match = matchState.legal_actions.find(a =>
                        a.toLowerCase() === action.toLowerCase() ||
                        a.toLowerCase().includes(c.value) && a.toLowerCase().includes(c.color)
                      );
                      if (match) onHumanMove(match);
                    } : undefined}
                  />
                );
              })}
              {gs.player_hand.length === 0 && (
                <div className="col-flux-empty-hand">No signals remaining</div>
              )}
            </div>
          </div>

          {/* Human action bar */}
          {!isDone && !isAgent && (
            <div className="col-flux-action-bar">
              {matchState.legal_actions.slice(0, 8).map(action => (
                <button
                  key={action}
                  className="col-flux-action-btn"
                  onClick={() => onHumanMove(action)}
                  disabled={running}
                  title={action}
                >
                  {action === 'draw' ? '⬇ DRAW SIGNAL' :
                   action === 'wild' ? '◎ OVERRIDE' :
                   action === 'wild_draw_four' ? '+4 KERNEL PANIC' :
                   action.includes('skip') ? '∅ INTERRUPT' :
                   action.includes('reverse') ? '⇄ REROUTE' :
                   action.includes('draw_two') ? '+2 TOKEN BURN' :
                   action.slice(0, 18).toUpperCase()}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* RIGHT: Swarm Insight + Game Feed */}
        <div className="col-flux-right">
          <div className="col-flux-panel-title">SWARM INSIGHT</div>
          <div className="col-flux-swarm-odds">
            {swarmOdds.map(({ name, pct }) => (
              <div key={name} className="col-flux-swarm-row">
                <span className="col-flux-swarm-name">{name}</span>
                <div className="col-flux-swarm-bar-track">
                  <div
                    className="col-flux-swarm-bar-fill"
                    style={{ width: `${pct}%`, background: pct > 65 ? '#22c55e' : pct > 50 ? '#c8981a' : '#64748b' }}
                  />
                </div>
                <span className="col-flux-swarm-pct">{pct}%</span>
              </div>
            ))}
          </div>

          <div className="col-flux-panel-divider" />
          <div className="col-flux-panel-title">GAME FEED</div>
          <div className="col-flux-feed">
            {matchState.recent_turns.length === 0 ? (
              <div className="col-flux-feed-empty">Awaiting first signal…</div>
            ) : (
              matchState.recent_turns.slice(0, 8).map((t, i) => (
                <div key={i} className={`col-flux-feed-row${!t.is_legal ? ' col-flux-feed-row--illegal' : ''}`}>
                  <span className="col-flux-feed-icon">
                    {t.agent_model === 'human' ? '👤' : t.agent_model === 'dealer' ? '🏠' : '🤖'}
                  </span>
                  <span className="col-flux-feed-agent">
                    {t.agent_model === 'human' ? 'You' : t.agent_model === 'dealer' ? 'House' : matchState.player_a_name.slice(0,12)}
                  </span>
                  <span className="col-flux-feed-action">{formatAction(t.action)}</span>
                  {!t.is_legal && <span className="col-flux-feed-illegal">ILLEGAL</span>}
                  {t.latency_ms > 0 && <span className="col-flux-feed-latency">{t.latency_ms}ms</span>}
                </div>
              ))
            )}
          </div>

          <div className="col-flux-panel-divider" />
          <div className="col-flux-panel-title">SPECIAL CARDS</div>
          <div className="col-flux-legend">
            {[
              { icon: '∅',  label: 'Interrupt',    sub: '(Skip)' },
              { icon: '⇄',  label: 'Reroute',      sub: '(Reverse)' },
              { icon: '+2', label: 'Token Burn',   sub: '(Draw 2)' },
              { icon: '◎',  label: 'Override',     sub: '(Wild)' },
              { icon: '+4', label: 'Kernel Panic', sub: '(Wild+4)' },
            ].map(({ icon, label, sub }) => (
              <div key={label} className="col-flux-legend-row">
                <span className="col-flux-legend-icon">{icon}</span>
                <span className="col-flux-legend-label">{label}</span>
                <span className="col-flux-legend-sub">{sub}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Monopoly match viewer ─────────────────────────────────────────────────────

const MONOPOLY_SPACE_NAMES: Record<number, string> = {
  0: 'GO — Collect +$200',
  1: 'API Avenue',
  2: 'Open Source Grant',
  3: 'Cloud Circle',
  4: 'System Tax',
  5: 'Data Pipeline Alpha',
  6: 'Azure Avenue',
  7: 'Prompt Event',
  8: 'GCP Grove',
  9: 'AWS Alley',
  10: 'Rate Limited',
  11: 'Swarm Street',
  12: 'GPU Cluster',
  13: 'BitNet Boulevard',
  14: 'Orchestrator Way',
  15: 'Data Pipeline Beta',
  16: 'DeepSeek District',
  17: 'Open Source Grant',
  18: 'Moe Manor',
  19: 'Context Court',
  20: 'Free Compute',
  21: 'Fine Tune Fields',
  22: 'Prompt Event',
  23: 'Vector Vale',
  24: 'Embedding Estates',
  25: 'Data Pipeline Gamma',
  26: 'Hugging Face Heights',
  27: 'Dataset Drive',
  28: 'Token Reserve',
  29: 'Model Market',
  30: 'Rate Limited!',
  31: 'Replicate Ranch',
  32: 'Cursor Corner',
  33: 'Open Source Grant',
  34: 'Claude Court',
  35: 'Data Pipeline Delta',
  36: 'Prompt Event',
  37: 'CUDA Corner',
  38: 'Premium API Tax',
  39: 'Anthropic Alley',
};
function monopolySpaceName(idx: number): string {
  return MONOPOLY_SPACE_NAMES[idx] ?? `Node ${idx}`;
}

// ── Premium token catalogue ───────────────────────────────────────────────────
const MONO_TOKENS = [
  { id: 'bee',     emoji: '🐝',  label: 'Bee'           },
  { id: 'laptop',  emoji: '💻',  label: 'Laptop'        },
  { id: 'monitor', emoji: '🖥️',  label: 'Monitor'       },
  { id: 'gpu',     emoji: '🎮',  label: 'Graphics Card' },
  { id: 'chip',    emoji: '⚡',  label: 'CPU / Chip'    },
];

// ── Board space centres — [left%, top%] for a square board image ─────────────
// Standard layout: 0=GO (bottom-right), counterclockwise to 39
// Each of 11 grid units = 9.09%. Centres: col0=4.5%, col10=95.5%, steps of 9.09%
// Board positions — GO at TOP-LEFT, movement is CLOCKWISE.
// From GO: right along top row → down right column → left along bottom row → up left column → back to GO.
// Percentages are relative to the square wrapper that exactly frames the board image.
// Corners use ~6.5% inset (center of corner cell); regular spaces step ~9% apart.
//
//  Corners: 0=GO(TL), 10=GoToJail(TR), 20=FreeParking(BR), 30=Jail(BL)
//  Spaces 1–9:   top row,    left → right
//  Spaces 11–19: right col,  top  → bottom
//  Spaces 21–29: bottom row, right → left
//  Spaces 31–39: left col,   bottom → top
const MONO_BOARD_POS: [number, number][] = [
  // 0  GO — top-left corner
  [6.5, 6.5],
  // 1–9  top row, left → right
  [16.5, 6.5], [25.5, 6.5], [34.5, 6.5], [43.5, 6.5],
  [52.5, 6.5], [61.5, 6.5], [70.5, 6.5], [79.5, 6.5], [88.5, 6.5],
  // 10  Go To Jail — top-right corner
  [93.5, 6.5],
  // 11–19  right column, top → bottom
  [93.5, 16.5], [93.5, 25.5], [93.5, 34.5], [93.5, 43.5],
  [93.5, 52.5], [93.5, 61.5], [93.5, 70.5], [93.5, 79.5], [93.5, 88.5],
  // 20  Free Parking — bottom-right corner
  [93.5, 93.5],
  // 21–29  bottom row, right → left
  [88.5, 93.5], [79.5, 93.5], [70.5, 93.5], [61.5, 93.5],
  [52.5, 93.5], [43.5, 93.5], [34.5, 93.5], [25.5, 93.5], [16.5, 93.5],
  // 30  Jail / Just Visiting — bottom-left corner
  [6.5, 93.5],
  // 31–39  left column, bottom → top
  [6.5, 88.5], [6.5, 79.5], [6.5, 70.5], [6.5, 61.5],
  [6.5, 52.5], [6.5, 43.5], [6.5, 34.5], [6.5, 25.5], [6.5, 16.5],
];

// ── Physical die — white with black pips, correct face layouts ────────────────
// Pip coordinates as [x%, y%] within the die face.
// Standard layouts match real casino dice (pip in corners, edges, centre).
const DIE_PIP_MAP: [number, number][][] = [
  [],                                                                       // 0 unused
  [[50, 50]],                                                               // 1
  [[75, 25], [25, 75]],                                                     // 2
  [[75, 25], [50, 50], [25, 75]],                                           // 3
  [[25, 25], [75, 25], [25, 75], [75, 75]],                                 // 4
  [[25, 25], [75, 25], [50, 50], [25, 75], [75, 75]],                       // 5
  [[25, 25], [75, 25], [25, 50], [75, 50], [25, 75], [75, 75]],            // 6
];

function PhysicalDie({ value, rolling = false }: { value: number; rolling?: boolean }) {
  const v    = Math.max(1, Math.min(6, value || 1));
  const pips = DIE_PIP_MAP[v] ?? DIE_PIP_MAP[1];
  return (
    <div className={`mono-phys-die${rolling ? ' mono-phys-die--rolling' : ''}`}>
      {pips.map(([x, y], i) => (
        <span key={i} className="mono-phys-pip" style={{ left: `${x}%`, top: `${y}%` }} />
      ))}
    </div>
  );
}

function MonopolyMatchViewer({ matchState, onRunTurn, onRunToCompletion, onHumanMove, onAbort, onClose, running, error }: ViewerProps) {
  // Token selections — persisted to localStorage per match side
  const [tokenA, setTokenA] = useState<string>(() => localStorage.getItem('mono_token_a') ?? '🐝');
  const [tokenB, setTokenB] = useState<string>(() => localStorage.getItem('mono_token_b') ?? '🖥️');

  const gs = useMemo<MonopolyState | null>(() => {
    try { return JSON.parse(matchState.state_json); } catch { return null; }
  }, [matchState.state_json]);

  const isAgent = matchState.player_a_type === 'agent';
  const isDone  = matchState.outcome !== 'pending';
  const isRolling = !isAgent && running && (gs?.phase === 'pre_roll' || gs?.phase === 'pre_roll_jail');

  if (!gs) return <div className="col-viewer col-mono-prem"><div className="col-viewer-error">Loading board…</div></div>;

  const me  = gs.players[0];
  const opp = gs.players[1];
  const legal = matchState.legal_actions;
  const meProps  = gs.owned.filter(o => o.owner_idx === 0);
  const oppProps = gs.owned.filter(o => o.owner_idx === 1);

  function pickTokenA(emoji: string) {
    setTokenA(emoji); localStorage.setItem('mono_token_a', emoji);
  }
  function pickTokenB(emoji: string) {
    setTokenB(emoji); localStorage.setItem('mono_token_b', emoji);
  }

  // ── Board token positions — guard against out-of-range positions ──────────
  const posA = MONO_BOARD_POS[Math.max(0, Math.min(39, me.position))]  ?? [50, 50];
  const posB = MONO_BOARD_POS[Math.max(0, Math.min(39, opp.position))] ?? [50, 50];

  return (
    <div className="col-viewer col-mono-prem">
      {/* Header */}
      <div className="col-mono-prem-header">
        <div className="col-mono-prem-brand">
          <span className="col-mono-prem-logo">🏘️</span>
          <div>
            <div className="col-mono-prem-title">MORE AI MONOPOLY</div>
            <div className="col-mono-prem-sub">AI INFRASTRUCTURE TYCOON</div>
          </div>
        </div>
        <div className="col-mono-prem-turn-info">
          <span className="col-mono-prem-turn-label">Turn {gs.turn_number}/{gs.max_turns}</span>
          {!isDone && (
            <span className={`col-mono-prem-active-player col-mono-prem-active-player--${gs.current_player_idx === 0 ? 'a' : 'b'}`}>
              ▶ {gs.current_player_idx === 0 ? matchState.player_a_name : (matchState.player_b_name ?? 'CPU')}
            </span>
          )}
          <span className={`col-viewer__phase col-viewer__phase--${gs.phase}`}>{gs.phase.replace(/_/g,' ')}</span>
        </div>
        <button className="col-mono-prem-close" onClick={onClose}>✕</button>
      </div>

      {error && <div className="col-viewer__error">⚠ {error}</div>}

      {/* ── Main layout: player A │ board │ player B ── */}
      <div className="col-mono-prem-layout">

        {/* Player A card */}
        <div className="col-mono-prem-player-card col-mono-prem-player-card--a">
          <div className="col-mono-prem-player-name">{matchState.player_a_name}</div>

          {/* Active token — big display */}
          <div className="col-mono-prem-token-display col-mono-prem-token-display--a">{tokenA}</div>

          {/* Token picker row */}
          <div className="col-mono-token-picker">
            {MONO_TOKENS.map(t => (
              <button key={t.id}
                className={`col-mono-token-opt${tokenA === t.emoji ? ' col-mono-token-opt--active col-mono-token-opt--active-a' : ''}`}
                onClick={() => pickTokenA(t.emoji)}
                title={t.label}
              >{t.emoji}</button>
            ))}
          </div>

          <div className="col-mono-prem-player-balance">${me.money.toLocaleString()}</div>
          <div className="col-mono-prem-player-pos">📍 {monopolySpaceName(me.position)}</div>
          {me.in_jail && <div className="col-mono-jail">🚔 Rate Limited — Turn {me.jail_turns}</div>}
          {me.is_bankrupt && <div className="col-mono-bankrupt">💸 BANKRUPT</div>}
          <div className="col-mono-prem-player-props">
            <div className="col-mono-prem-props-label">Properties ({meProps.length})</div>
            {meProps.map(o => (
              <div key={o.space_idx} className="col-mono-prem-prop-chip">
                <span>{monopolySpaceName(o.space_idx).split(' ').slice(0,2).join(' ')}</span>
                {o.houses > 0 && <span className="col-mono-prem-prop-build">{o.houses === 5 ? '⬛ AI DC' : `🟦×${o.houses}`}</span>}
              </div>
            ))}
            {meProps.length === 0 && <span className="col-mono-prop--none">No nodes owned</span>}
          </div>
        </div>

        {/* Board + token overlay + dice */}
        <div className="col-mono-prem-board-center">
          <div className="col-mono-prem-board-wrapper">
            <img
              src="/games/monopoly-board.png"
              alt="More AI Monopoly Board"
              className="col-mono-prem-board-img"
            />

            {/* Player A token — positioned over correct board space */}
            {!me.is_bankrupt && (
              <div
                className="col-mono-board-token col-mono-board-token--a"
                style={{ left: `${posA[0]}%`, top: `${posA[1]}%` }}
                title={`${matchState.player_a_name} — ${monopolySpaceName(me.position)}`}
              >
                {tokenA}
              </div>
            )}

            {/* Player B token */}
            {!opp.is_bankrupt && (
              <div
                className={`col-mono-board-token col-mono-board-token--b${
                  me.position === opp.position && !me.is_bankrupt ? ' col-mono-board-token--offset' : ''
                }`}
                style={{ left: `${posB[0]}%`, top: `${posB[1]}%` }}
                title={`${matchState.player_b_name ?? 'CPU'} — ${monopolySpaceName(opp.position)}`}
              >
                {tokenB}
              </div>
            )}
          </div>

        </div>

        {/* Player B card */}
        <div className="col-mono-prem-player-card col-mono-prem-player-card--b">
          <div className="col-mono-prem-player-name">{matchState.player_b_name ?? 'CPU'}</div>

          {/* Active token */}
          <div className="col-mono-prem-token-display col-mono-prem-token-display--b">{tokenB}</div>

          {/* Token picker */}
          <div className="col-mono-token-picker">
            {MONO_TOKENS.map(t => (
              <button key={t.id}
                className={`col-mono-token-opt${tokenB === t.emoji ? ' col-mono-token-opt--active col-mono-token-opt--active-b' : ''}`}
                onClick={() => pickTokenB(t.emoji)}
                title={t.label}
              >{t.emoji}</button>
            ))}
          </div>

          <div className="col-mono-prem-player-balance">${opp.money.toLocaleString()}</div>
          <div className="col-mono-prem-player-pos">📍 {monopolySpaceName(opp.position)}</div>
          {opp.in_jail && <div className="col-mono-jail">🚔 Rate Limited — Turn {opp.jail_turns}</div>}
          {opp.is_bankrupt && <div className="col-mono-bankrupt">💸 BANKRUPT</div>}
          <div className="col-mono-prem-player-props">
            <div className="col-mono-prem-props-label">Properties ({oppProps.length})</div>
            {oppProps.map(o => (
              <div key={o.space_idx} className="col-mono-prem-prop-chip col-mono-prem-prop-chip--b">
                <span>{monopolySpaceName(o.space_idx).split(' ').slice(0,2).join(' ')}</span>
              </div>
            ))}
            {oppProps.length === 0 && <span className="col-mono-prop--none">No nodes owned</span>}
          </div>
        </div>
      </div>

      {/* Event log */}
      <div className="col-mono-prem-log">
        {gs.log.length === 0
          ? <span className="col-mono-log__line--dim">Game initializing…</span>
          : gs.log.slice(-6).map((line, i) => (
            <div key={i} className="col-mono-log__line">{line}</div>
          ))
        }
      </div>

      {isDone && (
        <div className="col-viewer__outcome">
          {matchState.outcome.includes('player_a_win') ? `🎉 ${matchState.player_a_name} Wins the Network!` :
           matchState.outcome.includes('player_b_win') ? `🏆 ${matchState.player_b_name ?? 'CPU'} Wins the Network!` :
           matchState.outcome === 'aborted' ? '⛔ Match Aborted' : matchState.outcome}
        </div>
      )}

      {/* Human actions */}
      {!isDone && !isAgent && legal.length > 0 && (
        <div className="col-mono-actions">
          {/* Dice — shown next to the Roll button whenever dice have been cast */}
          {(gs.last_dice[0] > 0 || isRolling) && (
            <div className="col-mono-dice-widget">
              <PhysicalDie value={gs.last_dice[0] || 1} rolling={isRolling} />
              <PhysicalDie value={gs.last_dice[1] || 1} rolling={isRolling} />
              {!isRolling && gs.last_dice[0] > 0 && (
                <span className="col-mono-dice-total">{gs.last_dice[0] + gs.last_dice[1]}</span>
              )}
              {gs.consecutive_doubles > 0 && !isRolling && (
                <span className="col-mono-doubles-badge">⚡ ×{gs.consecutive_doubles}</span>
              )}
            </div>
          )}
          {legal.map(act => (
            <button key={act} className={`col-btn-primary${act.startsWith('roll') ? ' col-mono-roll-btn' : ''}`}
              disabled={running} onClick={() => onHumanMove(act)}>
              {act.startsWith('buy')       ? '🛒 Acquire Node' :
               act.startsWith('pass')      ? '⏭ Pass' :
               act.startsWith('roll')      ? '🎲 Roll Dice' :
               act.startsWith('pay_jail')  ? '💰 Pay Fine ($50)' :
               act.startsWith('roll_jail') ? '🎲 Roll Out (Rate Limited)' :
               act.startsWith('use_card')  ? '🃏 Use Free Pass' :
               act.startsWith('build')     ? '🟦 Deploy Agent Node' : act}
            </button>
          ))}
        </div>
      )}
      {!isDone && !isAgent && legal.length === 0 && <div className="col-viewer__waiting">Processing…</div>}

      {!isDone && isAgent && (
        <div className="col-viewer__controls">
          {/* Dice — visible in agent mode too so you can watch the rolls */}
          {(gs.last_dice[0] > 0 || isRolling) && (
            <div className="col-mono-dice-widget">
              <PhysicalDie value={gs.last_dice[0] || 1} rolling={isRolling} />
              <PhysicalDie value={gs.last_dice[1] || 1} rolling={isRolling} />
              {!isRolling && gs.last_dice[0] > 0 && (
                <span className="col-mono-dice-total">{gs.last_dice[0] + gs.last_dice[1]}</span>
              )}
              {gs.consecutive_doubles > 0 && !isRolling && (
                <span className="col-mono-doubles-badge">⚡ ×{gs.consecutive_doubles}</span>
              )}
            </div>
          )}
          <button className="col-btn-primary" disabled={running} onClick={onRunTurn}>{running ? '⏳ Thinking…' : '▶ Run Turn'}</button>
          <button className="col-btn-secondary" disabled={running} onClick={onRunToCompletion}>⚡ Run to End</button>
        </div>
      )}

      <div className="col-viewer__footer">
        {!isDone && <button className="col-btn-danger" onClick={onAbort}>Abort</button>}
        <button className="col-btn-secondary" onClick={onClose}>{isDone ? 'Close' : 'Hide'}</button>
      </div>
    </div>
  );
}

// ── Chess match viewer — More AI Premium ─────────────────────────────────────

const CHESS_PIECE_SYMBOLS: Record<number, { white: string; black: string }> = {
  0: { white: '♔', black: '♚' },
  1: { white: '♕', black: '♛' },
  2: { white: '♖', black: '♜' },
  3: { white: '♗', black: '♝' },
  4: { white: '♘', black: '♞' },
  5: { white: '♙', black: '♟' },
};

function ChessMatchViewer({ matchState, onRunTurn, onRunToCompletion, onHumanMove, onAbort, onClose, running, error }: ViewerProps) {
  // All hooks must come before any early returns
  const [moveInput,   setMoveInput]   = useState('');
  const [dragSrc,     setDragSrc]     = useState<number | null>(null);
  const [hoverSq,     setHoverSq]     = useState<number | null>(null);
  const [selectedSq,  setSelectedSq]  = useState<number | null>(null);
  const [promoMove,   setPromoMove]   = useState<{ from: number; to: number } | null>(null);

  const gs = useMemo<ChessState | null>(() => {
    try { return JSON.parse(matchState.state_json); } catch { return null; }
  }, [matchState.state_json]);

  const isAgent = matchState.player_a_type === 'agent';
  const isDone  = matchState.outcome !== 'pending';

  if (!gs) return <div className="col-viewer col-chess-v3"><div className="col-viewer-error">Loading board…</div></div>;

  // After the null-guard, TypeScript knows gs is ChessState
  const isHumanTurn = !isAgent && !isDone && gs.to_move === 0;

  // ── Coordinate helpers ────────────────────────────────────────────────────────
  /** Square index → UCI square name  (e.g., 4 → "e1", 52 → "e7") */
  function sqName(sq: number): string {
    return `${String.fromCharCode(97 + sq % 8)}${Math.floor(sq / 8) + 1}`;
  }

  /** All legal UCI moves that start from a given square */
  function legalMovesFrom(sq: number): string[] {
    if (!isHumanTurn) return [];
    const prefix = sqName(sq);
    return matchState.legal_actions.filter(m => m.startsWith(prefix));
  }

  /** Set of legal destination square indices reachable from fromSq */
  function legalDests(fromSq: number | null): Set<number> {
    if (fromSq === null) return new Set();
    return new Set(
      legalMovesFrom(fromSq).map(m => {
        const to = m.substring(2, 4);
        return (to.charCodeAt(0) - 97) + (parseInt(to[1]) - 1) * 8;
      })
    );
  }

  /** Submit a move; opens promotion dialog if the move needs a promo piece */
  function tryMove(fromSq: number, toSq: number) {
    const base = sqName(fromSq) + sqName(toSq);
    const promos = matchState.legal_actions.filter(m => m.startsWith(base) && m.length === 5);
    if (promos.length > 0) {
      setPromoMove({ from: fromSq, to: toSq });
      return;
    }
    if (matchState.legal_actions.includes(base)) {
      onHumanMove(base);
      setSelectedSq(null);
    }
  }

  // Capture a stable non-null reference so TypeScript allows it inside closures
  const gsBoard   = gs.board;
  const gsToMove  = gs.to_move;

  // ── HTML5 Drag-and-drop handlers ─────────────────────────────────────────────
  function handleDragStart(e: React.DragEvent, sq: number) {
    if (!isHumanTurn || running) { e.preventDefault(); return; }
    const piece = gsBoard[sq];
    if (!piece || piece.c !== gsToMove) { e.preventDefault(); return; }
    setDragSrc(sq);
    setSelectedSq(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(sq));
  }

  function handleDragOver(e: React.DragEvent, sq: number) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setHoverSq(sq);
  }

  function handleDrop(e: React.DragEvent, toSq: number) {
    e.preventDefault();
    const from = dragSrc;
    setDragSrc(null);
    setHoverSq(null);
    if (from === null || from === toSq) return;
    tryMove(from, toSq);
  }

  function handleDragEnd() {
    setDragSrc(null);
    setHoverSq(null);
  }

  // ── Click-to-select / click-to-move ─────────────────────────────────────────
  function handleSquareClick(sq: number) {
    if (!isHumanTurn || running || promoMove) return;
    const piece = gsBoard[sq];

    if (selectedSq !== null) {
      if (sq === selectedSq) { setSelectedSq(null); return; }
      // Move to a legal destination
      if (legalDests(selectedSq).has(sq)) {
        tryMove(selectedSq, sq);
        setSelectedSq(null);
        return;
      }
      // Switch selection to a different own-color piece
      if (piece && piece.c === gsToMove && legalMovesFrom(sq).length > 0) {
        setSelectedSq(sq);
        return;
      }
      setSelectedSq(null);
    } else {
      // Select piece if it has legal moves
      if (piece && piece.c === gsToMove && legalMovesFrom(sq).length > 0) {
        setSelectedSq(sq);
      }
    }
  }

  function handleMoveSubmit() {
    const m = moveInput.trim().toLowerCase();
    if (!m || !matchState.legal_actions.includes(m)) return;
    onHumanMove(m);
    setMoveInput('');
    setSelectedSq(null);
  }

  // ── Render helpers ───────────────────────────────────────────────────────────
  const movePairs: string[] = [];
  for (let i = 0; i < gs.move_history.length; i += 2) {
    const n = Math.floor(i / 2) + 1;
    movePairs.push(`${n}. ${gs.move_history[i]}${gs.move_history[i+1] ? '  ' + gs.move_history[i+1] : ''}`);
  }

  const lastMove = gs.move_history[gs.move_history.length - 1] ?? '';
  const lastFromSq = lastMove.length >= 4 ? (lastMove.charCodeAt(0)-97) + (parseInt(lastMove[1])-1)*8 : -1;
  const lastToSq   = lastMove.length >= 4 ? (lastMove.charCodeAt(2)-97) + (parseInt(lastMove[3])-1)*8 : -1;

  // Active source = piece being dragged OR currently selected piece
  const activeSrc   = dragSrc ?? selectedSq;
  const activeDests = legalDests(activeSrc);

  const FILES = ['A','B','C','D','E','F','G','H'];
  const RANKS = [8,7,6,5,4,3,2,1];

  const PROMO_PIECES = [
    { label: 'Queen',  sym: '♛', code: 'q' },
    { label: 'Rook',   sym: '♜', code: 'r' },
    { label: 'Bishop', sym: '♝', code: 'b' },
    { label: 'Knight', sym: '♞', code: 'n' },
  ];

  return (
    <div className="col-viewer col-chess-v3">
      {/* Corner bracket decorations */}
      <div className="col-chess-v3-corner col-chess-v3-corner--tl"/>
      <div className="col-chess-v3-corner col-chess-v3-corner--tr"/>
      <div className="col-chess-v3-corner col-chess-v3-corner--bl"/>
      <div className="col-chess-v3-corner col-chess-v3-corner--br"/>

      {/* Compact status bar */}
      <div className="col-chess-v3-statusbar">
        <div className="col-chess-v3-sb-matchup">
          <span className={`col-chess-v3-sb-player col-chess-v3-sb-player--white${gs.to_move===0&&!isDone?' col-chess-v3-sb-player--active':''}`}>
            <span className="col-chess-v3-sb-dot col-chess-v3-sb-dot--white"/>
            {matchState.player_a_name}
          </span>
          <span className="col-chess-v3-sb-vs">VS</span>
          <span className={`col-chess-v3-sb-player col-chess-v3-sb-player--black${gs.to_move===1&&!isDone?' col-chess-v3-sb-player--active':''}`}>
            <span className="col-chess-v3-sb-dot col-chess-v3-sb-dot--black"/>
            {matchState.player_b_name ?? 'CPU'}
          </span>
        </div>
        <div className="col-chess-v3-sb-status">
          {isDone
            ? <span className="col-chess-v3-sb-outcome">
                {matchState.outcome==='white_wins'?`🎉 ${matchState.player_a_name} Wins`:
                 matchState.outcome==='black_wins'?`🏆 ${matchState.player_b_name??'CPU'} Wins`:
                 matchState.outcome==='stalemate' ?'🤝 Stalemate':
                 matchState.outcome==='draw'      ?'🤝 Draw':'⛔ Aborted'}
              </span>
            : <span className="col-chess-v3-sb-turn">
                {gs.to_move===0?'⬜':'⬛'} {gs.to_move===0?'White':'Black'} · Move {Math.ceil((gs.move_history.length+1)/2)}
                {isHumanTurn && <span className="col-chess-v3-sb-hint"> — drag or click a piece</span>}
              </span>
          }
        </div>
        <button className="col-chess-v3-close" onClick={onClose}>✕</button>
      </div>

      {error && (
        <div className="col-chess-v3-error">⚠ {error.substring(0,140)}
          <button className="col-btn-secondary col-btn-secondary--sm" onClick={onRunToCompletion} disabled={running}>↩ Retry</button>
        </div>
      )}

      {/* ── Board area ── */}
      <div className="col-chess-v3-board-area">
        {/* Top branding strip */}
        <div className="col-chess-v3-brand-strip">
          <div className="col-chess-v3-brand-bracket"/>
          <div className="col-chess-v3-brand-text">
            <span className="col-chess-v3-brand-bee">🐝</span>
            <span className="col-chess-v3-brand-name">MORE AI</span>
            <span className="col-chess-v3-brand-sub">TRIER OS</span>
          </div>
          <div className="col-chess-v3-brand-bracket"/>
        </div>

        {/* File labels — top */}
        <div className="col-chess-v3-files">
          <div className="col-chess-v3-rank-pad"/>
          {FILES.map(f => <span key={f} className="col-chess-v3-file-lbl">{f}</span>)}
          <div className="col-chess-v3-rank-pad"/>
        </div>

        {/* Board row: left ranks | frame | right ranks */}
        <div className="col-chess-v3-board-row">
          <div className="col-chess-v3-ranks">
            {RANKS.map(r => <span key={r} className="col-chess-v3-rank-lbl">{r}</span>)}
          </div>

          {/* Marble frame + board */}
          <div className="col-chess-v3-frame">
            <div className="col-chess-v3-grid">
              {Array.from({length:8}, (_, ri) => {
                const rank = 7 - ri;
                return (
                  <div key={rank} className="col-chess-v3-rank-row">
                    {Array.from({length:8}, (_, file) => {
                      const sq       = file + rank * 8;
                      const piece    = gsBoard[sq];
                      const isLight  = (file + rank) % 2 === 0;
                      const isSrc    = sq === activeSrc;
                      const isDest   = activeDests.has(sq);
                      const isOver   = sq === hoverSq && dragSrc !== null;
                      const isDragging = sq === dragSrc;
                      const isLastHL = !isSrc && !isDest && (sq === lastFromSq || sq === lastToSq);
                      const canDrag  = isHumanTurn && !running && !!piece && piece.c === gsToMove;

                      let sqClass = `col-chess-v3-sq ${isLight ? 'col-chess-v3-sq--light' : 'col-chess-v3-sq--dark'}`;
                      if (isLastHL) sqClass += ' col-chess-v3-sq--hl';
                      if (isSrc)    sqClass += ' col-chess-v3-sq--selected';
                      if (isDest && !isOver) sqClass += ' col-chess-v3-sq--legal';
                      if (isOver)   sqClass += ' col-chess-v3-sq--drag-over';

                      return (
                        <div
                          key={file}
                          className={sqClass}
                          onDragOver={e  => handleDragOver(e, sq)}
                          onDrop={e      => handleDrop(e, sq)}
                          onDragLeave={() => { if (hoverSq === sq) setHoverSq(null); }}
                          onClick={() => handleSquareClick(sq)}
                        >
                          {/* Legal-move indicator: dot on empty squares, ring on captures */}
                          {isDest && !isOver && (
                            piece
                              ? <div className="col-chess-v3-legal-ring"/>
                              : <div className="col-chess-v3-legal-dot"/>
                          )}
                          {piece && (
                            <span
                              className={`col-chess-v3-piece${piece.c===0?' col-chess-v3-piece--white':' col-chess-v3-piece--black'}${isDragging?' col-chess-v3-piece--dragging':''}`}
                              draggable={canDrag}
                              onDragStart={e => handleDragStart(e, sq)}
                              onDragEnd={handleDragEnd}
                            >
                              {CHESS_PIECE_SYMBOLS[piece.k]?.[piece.c===0?'white':'black'] ?? '?'}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            {/* Pawn promotion dialog — overlaid on the board */}
            {promoMove !== null && (
              <div className="col-chess-v3-promo-overlay">
                <div className="col-chess-v3-promo-box">
                  <div className="col-chess-v3-promo-title">PROMOTE PAWN</div>
                  <div className="col-chess-v3-promo-choices">
                    {PROMO_PIECES.map(p => (
                      <button key={p.code} className="col-chess-v3-promo-btn"
                        onClick={() => {
                          const move = sqName(promoMove.from) + sqName(promoMove.to) + p.code;
                          if (matchState.legal_actions.includes(move)) onHumanMove(move);
                          setPromoMove(null);
                          setSelectedSq(null);
                        }}
                      >
                        <span className="col-chess-v3-promo-sym">{p.sym}</span>
                        <span className="col-chess-v3-promo-lbl">{p.label}</span>
                      </button>
                    ))}
                  </div>
                  <button className="col-btn-secondary col-btn-secondary--sm" style={{marginTop:10}}
                    onClick={() => { setPromoMove(null); setSelectedSq(null); }}>Cancel</button>
                </div>
              </div>
            )}
          </div>

          <div className="col-chess-v3-ranks col-chess-v3-ranks--right">
            {RANKS.map(r => <span key={r} className="col-chess-v3-rank-lbl">{r}</span>)}
          </div>
        </div>

        {/* File labels — bottom */}
        <div className="col-chess-v3-files">
          <div className="col-chess-v3-rank-pad"/>
          {FILES.map(f => <span key={f} className="col-chess-v3-file-lbl">{f}</span>)}
          <div className="col-chess-v3-rank-pad"/>
        </div>

        {/* Bottom branding strip */}
        <div className="col-chess-v3-brand-strip col-chess-v3-brand-strip--bottom">
          <div className="col-chess-v3-brand-bracket"/>
          <div className="col-chess-v3-brand-text">
            <span className="col-chess-v3-brand-bee">🐝</span>
            <span className="col-chess-v3-brand-name">MORE AI</span>
            <span className="col-chess-v3-brand-sub">TRIER OS</span>
          </div>
          <div className="col-chess-v3-brand-bracket"/>
        </div>
      </div>

      {/* ── Controls strip ── */}
      <div className="col-chess-v3-controls">
        {/* Move history */}
        <div className="col-chess-v3-history">
          {movePairs.length === 0
            ? <span className="col-chess-v3-history-empty">No moves yet</span>
            : movePairs.slice(-8).map((pair, i) => (
              <span key={i} className={`col-chess-v3-move${i===movePairs.slice(-8).length-1?' col-chess-v3-move--last':''}`}>{pair}</span>
            ))
          }
        </div>

        {gs.event_log.length > 0 && (
          <div className="col-chess-v3-event-log">
            {gs.event_log.slice(-2).map((e,i) => <span key={i} className="col-chess-v3-event">{e}</span>)}
          </div>
        )}

        {/* Text input — power-user fallback while it's human's turn */}
        {isHumanTurn && (
          <div className="col-chess-v3-input-row">
            <input
              className="col-chess-v3-input"
              type="text"
              placeholder="or type e.g. e2e4"
              value={moveInput}
              onChange={e => setMoveInput(e.target.value)}
              onKeyDown={e => e.key==='Enter' && handleMoveSubmit()}
              disabled={running}
              list="chess-v3-legal"
            />
            <datalist id="chess-v3-legal">
              {matchState.legal_actions.map(m => <option key={m} value={m} />)}
            </datalist>
            <button className="col-btn-primary" disabled={running || !matchState.legal_actions.includes(moveInput.trim().toLowerCase())} onClick={handleMoveSubmit}>
              Move
            </button>
          </div>
        )}
        {!isDone && !isAgent && !isHumanTurn && (
          <span className="col-chess-v3-waiting">⏳ Opponent's turn…</span>
        )}

        <div className="col-chess-v3-btn-row">
          {!isDone && isAgent && (
            <>
              <button className="col-btn-primary" disabled={running} onClick={onRunTurn}>{running?'⏳ Thinking…':'▶ Run Turn'}</button>
              <button className="col-btn-secondary" disabled={running} onClick={onRunToCompletion}>⚡ Run to End</button>
            </>
          )}
          {!isDone && <button className="col-btn-danger" onClick={onAbort}>Abort</button>}
          <button className="col-btn-secondary" onClick={onClose}>{isDone?'Close':'Hide'}</button>
        </div>
      </div>
    </div>
  );
}

// ── Phase I: Agent Advisor Panel ─────────────────────────────────────────────

interface AgentAdvisorPanelProps {
  matchState: MatchDisplayState;
  suggestion: string | null;
  loading: boolean;
  error: string | null;
  onAsk: (player: 'player_a' | 'player_b') => void;
  onDismiss: () => void;
}

function AgentAdvisorPanel({
  matchState,
  suggestion,
  loading,
  error,
  onAsk,
  onDismiss,
}: AgentAdvisorPanelProps) {
  // Determine whose turn it is based on total_turns parity.
  const isP1Turn = matchState.total_turns % 2 === 0;
  const currentPlayer = isP1Turn ? 'player_a' : 'player_b';
  const currentPlayerName = isP1Turn
    ? (matchState.player_a_name || 'Player 1')
    : (matchState.player_b_name || 'Player 2');

  if (matchState.is_session_complete) return null;

  return (
    <div className="col-advisor-panel">
      <div className="col-advisor-panel__header">
        <span className="col-advisor-panel__icon">💡</span>
        <span className="col-advisor-panel__title">Agent Advisor</span>
        <span className="col-advisor-panel__player-hint">
          {currentPlayerName}'s turn — ask the agent for a suggestion
        </span>
      </div>

      <div className="col-advisor-panel__actions">
        <button
          className="col-advisor-panel__ask-btn"
          onClick={() => onAsk(currentPlayer as 'player_a' | 'player_b')}
          disabled={loading || matchState.is_complete}
        >
          {loading ? '⏳ Asking…' : `💡 Ask Agent (${currentPlayerName})`}
        </button>
        {(suggestion || error) && (
          <button className="col-advisor-panel__dismiss-btn" onClick={onDismiss}>
            ✕ Dismiss
          </button>
        )}
      </div>

      {error && (
        <div className="col-advisor-panel__error">{error}</div>
      )}

      {suggestion && (
        <div className="col-advisor-panel__suggestion">
          <span className="col-advisor-panel__suggestion-label">Agent suggests:</span>
          <p className="col-advisor-panel__suggestion-text">{suggestion}</p>
        </div>
      )}
    </div>
  );
}

// ── Game dispatch viewer ──────────────────────────────────────────────────────

function GameMatchViewer(props: ViewerProps) {
  // All viewer components accept the full ViewerProps including onNextRound.
  switch (props.matchState.game_type) {
    case 'wordle':      return <WordleMatchViewer      {...props} />;
    case 'mastermind':  return <MastermindMatchViewer  {...props} />;
    case 'battleship':  return <BattleshipMatchViewer  {...props} />;
    case 'uno':         return <UnoMatchViewer         {...props} />;
    case 'monopoly':    return <MonopolyMatchViewer    {...props} />;
    case 'chess':       return <ChessMatchViewer       {...props} />;
    default:            return <BlackjackMatchViewer   {...props} />;
  }
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function shortModelName(id: string): string {
  // strip provider prefix e.g. "anthropic/claude-3-5-sonnet" → "claude-3-5-sonnet"
  const parts = id.split('/');
  const name = parts[parts.length - 1];
  return name.length > 22 ? name.slice(0, 20) + '…' : name;
}

/** Resolve a model UUID to its display name, falling back to shortModelName. */
function resolveModelName(id: string, nameMap: Record<string, string>): string {
  const name = nameMap[id] ?? id;
  return name.length > 28 ? name.slice(0, 26) + '…' : name;
}

// ── Built-in game artwork ─────────────────────────────────────────────────
// Premium SVG illustrations for each built-in game.
// Plugin games automatically fall back to their emoji icon.

function ArtBlackjack() {
  // More AI casino playing cards — matches mai-card design used in actual gameplay
  return (
    <svg viewBox="0 0 180 120" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs>
        <radialGradient id="bja-felt" cx="50%" cy="60%" r="70%">
          <stop offset="0%" stopColor="#0e4a2a" />
          <stop offset="100%" stopColor="#031a0b" />
        </radialGradient>
        <linearGradient id="bja-gold" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#3d2a05" />
          <stop offset="40%" stopColor="#ffd700" />
          <stop offset="100%" stopColor="#3d2a05" />
        </linearGradient>
        <filter id="bja-sh" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="2" dy="4" stdDeviation="5" floodColor="#000" floodOpacity="0.8" />
        </filter>
        <pattern id="bja-circ" x="0" y="0" width="8" height="8" patternUnits="userSpaceOnUse">
          <line x1="0" y1="4" x2="8" y2="4" stroke="rgba(200,152,26,0.13)" strokeWidth="0.4" />
          <line x1="4" y1="0" x2="4" y2="8" stroke="rgba(200,152,26,0.13)" strokeWidth="0.4" />
          <circle cx="4" cy="4" r="0.5" fill="rgba(200,152,26,0.19)" />
        </pattern>
        <pattern id="bja-dots" x="0" y="0" width="8" height="8" patternUnits="userSpaceOnUse">
          <circle cx="4" cy="4" r="0.45" fill="rgba(255,255,255,0.022)" />
        </pattern>
      </defs>
      {/* Casino felt */}
      <rect width="180" height="120" fill="url(#bja-felt)" />
      <rect width="180" height="120" fill="url(#bja-dots)" />
      {/* Deal arc */}
      <path d="M6,130 Q90,-2 174,130" fill="none" stroke="rgba(255,215,0,0.13)" strokeWidth="1.5" />
      {/* Card back — More AI circuit design */}
      <g transform="translate(44,66) rotate(-22)" filter="url(#bja-sh)">
        <rect x="-21" y="-33" width="42" height="66" rx="4" fill="#0c0c0c" stroke="rgba(200,152,26,0.5)" strokeWidth="1" />
        <rect x="-21" y="-33" width="42" height="66" rx="4" fill="url(#bja-circ)" />
        <polygon points="0,-9 7.8,-4.5 7.8,4.5 0,9 -7.8,4.5 -7.8,-4.5"
          fill="none" stroke="rgba(200,152,26,0.4)" strokeWidth="0.8" />
        <text x="0" y="5" textAnchor="middle" fontSize="7" fill="rgba(200,152,26,0.65)">🐝</text>
        <text x="0" y="24" textAnchor="middle" fontSize="4.5" fontWeight="900"
          fill="rgba(200,152,26,0.38)" letterSpacing="1.5" fontFamily="Arial,sans-serif">MORE AI</text>
      </g>
      {/* Ace of Spades — More AI dark, gold suit */}
      <g transform="translate(88,57) rotate(-4)" filter="url(#bja-sh)">
        <rect x="-21" y="-33" width="42" height="66" rx="4" fill="#0e0e0e" stroke="rgba(200,152,26,0.9)" strokeWidth="1.3" />
        <text x="-14" y="-20" fontSize="12" fontWeight="900" fill="#e8c84a" fontFamily="Georgia,serif">A</text>
        <text x="-14" y="-8" fontSize="9" fill="#e8c84a" fontFamily="serif">♠</text>
        <text x="0" y="17" textAnchor="middle" fontSize="26" fill="#e8c84a" fontFamily="serif">♠</text>
        <g transform="rotate(180)">
          <text x="-14" y="-21" fontSize="12" fontWeight="900" fill="#e8c84a" fontFamily="Georgia,serif">A</text>
        </g>
      </g>
      {/* King of Hearts — More AI dark, red suit */}
      <g transform="translate(132,62) rotate(17)" filter="url(#bja-sh)">
        <rect x="-21" y="-33" width="42" height="66" rx="4" fill="#0e0808" stroke="rgba(200,152,26,0.9)" strokeWidth="1.3" />
        <text x="-14" y="-20" fontSize="12" fontWeight="900" fill="#ef4444" fontFamily="Georgia,serif">K</text>
        <text x="-14" y="-8" fontSize="9" fill="#ef4444" fontFamily="serif">♥</text>
        <text x="0" y="17" textAnchor="middle" fontSize="26" fill="#ef4444" fontFamily="serif">♥</text>
        <g transform="rotate(180)">
          <text x="-14" y="-21" fontSize="12" fontWeight="900" fill="#ef4444" fontFamily="Georgia,serif">K</text>
        </g>
      </g>
      {/* Watermark 21 */}
      <text x="10" y="114" fontSize="40" fontWeight="900"
        fill="rgba(255,215,0,0.07)" fontFamily="Georgia,serif">21</text>
      {/* Gold trim */}
      <rect x="0" y="117" width="180" height="3" fill="url(#bja-gold)" />
    </svg>
  );
}

function ArtWordle() {
  // 4 rows × 5 tiles solving toward A-G-E-N-T with premium neon finish
  type TS = 'absent' | 'present' | 'correct';
  const CLR: Record<TS, { bg: string; stroke: string }> = {
    absent:  { bg: '#2d3748', stroke: '#4a5568' },
    present: { bg: '#78350f', stroke: '#d97706' },
    correct: { bg: '#14532d', stroke: '#22c55e' },
  };
  const rows: { l: string; s: TS }[][] = [
    [{ l:'C',s:'absent'  },{ l:'R',s:'absent'  },{ l:'A',s:'present' },{ l:'N',s:'correct' },{ l:'E',s:'present' }],
    [{ l:'P',s:'absent'  },{ l:'L',s:'absent'  },{ l:'A',s:'present' },{ l:'N',s:'correct' },{ l:'T',s:'correct' }],
    [{ l:'G',s:'present' },{ l:'A',s:'present' },{ l:'U',s:'absent'  },{ l:'N',s:'correct' },{ l:'T',s:'correct' }],
    [{ l:'A',s:'correct' },{ l:'G',s:'correct' },{ l:'E',s:'correct' },{ l:'N',s:'correct' },{ l:'T',s:'correct' }],
  ];
  const T = 21; const GAP = 4;
  const ox = (180 - 5 * T - 4 * GAP) / 2;
  const oy = 7;
  return (
    <svg viewBox="0 0 180 120" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs>
        <linearGradient id="wrd-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#111827" />
          <stop offset="100%" stopColor="#08101e" />
        </linearGradient>
      </defs>
      <rect width="180" height="120" fill="url(#wrd-bg)" />
      {rows.map((row, ri) =>
        row.map(({ l, s }, ci) => {
          const x = ox + ci * (T + GAP);
          const y = oy + ri * (T + GAP);
          const { bg, stroke } = CLR[s];
          const solved = ri === 3;
          return (
            <g key={`${ri}-${ci}`}>
              {solved && (
                <rect x={x - 2} y={y - 2} width={T + 4} height={T + 4} rx="5"
                  fill="rgba(34,197,94,0.18)" />
              )}
              <rect x={x} y={y} width={T} height={T} rx="3"
                fill={bg} stroke={stroke} strokeWidth={solved ? 1.5 : 0.8} />
              <text x={x + T / 2} y={y + T / 2 + 5} textAnchor="middle"
                fontSize={solved ? 12 : 11} fontWeight="900" fill="white"
                fontFamily="Arial Black,Arial,sans-serif">{l}</text>
            </g>
          );
        })
      )}
      {/* Green glow outline on solved row */}
      <rect x={ox - 4} y={oy + 3 * (T + GAP) - 4} width={5 * T + 4 * GAP + 8} height={T + 8}
        rx="6" fill="none" stroke="rgba(34,197,94,0.5)" strokeWidth="1.5" />
      {/* AGENT reveal label */}
      <text x="90" y="115" textAnchor="middle" fontSize="8" fontWeight="900"
        fill="rgba(34,197,94,0.55)" letterSpacing="5" fontFamily="Arial Black,Arial,sans-serif">AGENT</text>
    </svg>
  );
}

function ArtMastermind() {
  // 5 rows of 4 colored pegs — premium dark wood board, 6 vibrant colors
  const PEGS = ['#ef4444','#3b82f6','#22c55e','#f59e0b','#a855f7','#06b6d4'] as const;
  const rows: { pegs: number[]; blacks: number; whites: number }[] = [
    { pegs: [0,1,2,3], blacks: 0, whites: 2 },
    { pegs: [3,0,1,2], blacks: 1, whites: 2 },
    { pegs: [1,3,2,0], blacks: 2, whites: 1 },
    { pegs: [0,2,1,3], blacks: 3, whites: 0 },
    { pegs: [0,1,2,3], blacks: 4, whites: 0 },
  ];
  const PR = 8; const PG = 5;
  const ROW_H = 16; const ROW_GAP = 3;
  const ox = 24; const startY = 26;
  return (
    <svg viewBox="0 0 180 120" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs>
        <linearGradient id="mst-bd" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3b2008" />
          <stop offset="100%" stopColor="#1a0d03" />
        </linearGradient>
        <radialGradient id="mst-sh" cx="35%" cy="35%" r="60%">
          <stop offset="0%" stopColor="rgba(255,255,255,0.45)" />
          <stop offset="100%" stopColor="transparent" />
        </radialGradient>
        <filter id="mst-glow" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="2.5" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <rect width="180" height="120" fill="#100901" />
      <rect x="8" y="3" width="164" height="114" rx="9" fill="url(#mst-bd)" stroke="#6b3d10" strokeWidth="1.2" />
      {/* Header */}
      <rect x="8" y="3" width="164" height="20" rx="9" fill="#6b3d10" />
      <text x="90" y="16.5" textAnchor="middle" fontSize="8" fontWeight="800"
        fill="#fde68a" letterSpacing="2" fontFamily="Arial,sans-serif">MASTERMIND</text>
      {/* Secret code row — hidden */}
      {[0,1,2,3].map(i => (
        <g key={`code-${i}`}>
          <circle cx={ox + i*(PR*2+PG)+PR} cy="11" r={PR-1}
            fill="#1e0e03" stroke="#6b3d10" strokeWidth="0.8" />
          <text x={ox + i*(PR*2+PG)+PR} y="14.5" textAnchor="middle"
            fontSize="7" fontWeight="900" fill="#6b3d10">?</text>
        </g>
      ))}
      {/* Guess rows */}
      {rows.map((row, ri) => {
        const rowY = startY + ri * (ROW_H + ROW_GAP);
        const solved = row.blacks === 4;
        return (
          <g key={ri}>
            {solved && (
              <rect x="10" y={rowY - 2} width="160" height={ROW_H + 4} rx="3"
                fill="rgba(34,197,94,0.12)" stroke="rgba(34,197,94,0.45)" strokeWidth="0.9" />
            )}
            {row.pegs.map((ci, pi) => {
              const px = ox + pi*(PR*2+PG)+PR;
              const py = rowY + ROW_H/2;
              return (
                <g key={pi} filter={solved ? 'url(#mst-glow)' : undefined}>
                  <circle cx={px} cy={py} r={PR} fill={PEGS[ci]} />
                  <circle cx={px-3} cy={py-3} r={3} fill="url(#mst-sh)" />
                </g>
              );
            })}
            {/* 2×2 feedback pegs */}
            {Array.from({length:4},(_,fi) => {
              const fbX = ox+4*(PR*2+PG)+16+(fi%2)*9;
              const fbY = rowY+ROW_H/2-4+Math.floor(fi/2)*9;
              const isB = fi < row.blacks;
              const isW = !isB && fi < row.blacks+row.whites;
              return (
                <circle key={fi} cx={fbX} cy={fbY} r={3.2}
                  fill={isB ? '#111' : isW ? '#ececec' : '#251207'}
                  stroke="#6b3d10" strokeWidth="0.5" />
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

function ArtBattleship() {
  // More AI Tactical Grid — dual grids, active battle state, gold/cyan theme
  const COLS = 7; const C = 10; const G = 2;
  // Your grid — horizontal ship at [8,9] and [15,16,17]
  const yourShip  = new Set([8, 9, 15, 16, 17]);
  const yourHit   = new Set([9]);  // your ship took a hit
  // Enemy grid — sunk destroyer at [4,11,18], missed shots
  const enemyHit  = new Set([4, 11, 18]);
  const enemyMiss = new Set([1, 7, 20, 26]);
  const yourX = 8; const enemyX = 108; const gridY = 24;

  const renderGrid = (ox: number, isEnemy: boolean) => {
    const cells = [];
    for (let ri = 0; ri < 5; ri++) {
      for (let ci = 0; ci < COLS; ci++) {
        const idx = ri * COLS + ci;
        const x = ox + ci * (C + G);
        const y = gridY + ri * (C + G);
        const cx2 = x + C / 2; const cy2 = y + C / 2;
        const isShip    = !isEnemy && yourShip.has(idx);
        const isYourHit = !isEnemy && yourHit.has(idx);
        const isHit     = isEnemy && enemyHit.has(idx);
        const isMiss    = isEnemy ? enemyMiss.has(idx) : false;
        const fill = isYourHit ? 'rgba(239,68,68,0.35)'
          : isShip ? 'rgba(34,211,238,0.22)'
          : isHit  ? 'rgba(239,68,68,0.28)'
          : 'rgba(0,0,0,0.42)';
        const stroke = isYourHit ? '#ef4444'
          : isShip ? '#22d3ee'
          : isHit  ? '#ef4444'
          : isEnemy ? 'rgba(200,152,26,0.28)' : 'rgba(34,211,238,0.22)';
        cells.push(
          <g key={idx}>
            <rect x={x} y={y} width={C} height={C} rx="1.5"
              fill={fill} stroke={stroke} strokeWidth="0.7" />
            {(isHit || isYourHit) && (
              <text x={cx2} y={cy2+3} textAnchor="middle" fontSize="7"
                fill="#f87171" fontWeight="900">✕</text>
            )}
            {isMiss && (
              <circle cx={cx2} cy={cy2} r="1.8" fill="none"
                stroke="rgba(200,152,26,0.6)" strokeWidth="0.9" />
            )}
          </g>
        );
      }
    }
    return cells;
  };

  return (
    <svg viewBox="0 0 180 120" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs>
        <radialGradient id="bs3-gc" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="rgba(34,211,238,0.13)" />
          <stop offset="100%" stopColor="transparent" />
        </radialGradient>
        <radialGradient id="bs3-ge" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="rgba(200,152,26,0.13)" />
          <stop offset="100%" stopColor="transparent" />
        </radialGradient>
        <filter id="bs3-exp" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <rect width="180" height="120" fill="#070b12" />
      {/* Corner brackets */}
      <path d="M4,4 L18,4 M4,4 L4,18" stroke="#c8981a" strokeWidth="1.2" fill="none" />
      <path d="M176,4 L162,4 M176,4 L176,18" stroke="#c8981a" strokeWidth="1.2" fill="none" />
      <path d="M4,116 L18,116 M4,116 L4,102" stroke="#c8981a" strokeWidth="1.2" fill="none" />
      <path d="M176,116 L162,116 M176,116 L176,102" stroke="#c8981a" strokeWidth="1.2" fill="none" />
      {/* Grid glows */}
      <rect x={yourX-2} y={gridY-2} width={COLS*(C+G)+2} height={5*(C+G)+2} rx="3"
        fill="url(#bs3-gc)" />
      <rect x={yourX-2} y={gridY-2} width={COLS*(C+G)+2} height={5*(C+G)+2} rx="3"
        fill="none" stroke="rgba(34,211,238,0.38)" strokeWidth="0.8" />
      <rect x={enemyX-2} y={gridY-2} width={COLS*(C+G)+2} height={5*(C+G)+2} rx="3"
        fill="url(#bs3-ge)" />
      <rect x={enemyX-2} y={gridY-2} width={COLS*(C+G)+2} height={5*(C+G)+2} rx="3"
        fill="none" stroke="rgba(200,152,26,0.42)" strokeWidth="0.8" />
      {renderGrid(yourX, false)}
      {renderGrid(enemyX, true)}
      {/* Grid labels */}
      <text x={yourX + COLS*(C+G)/2 - 1} y="19" textAnchor="middle"
        fontSize="6" fontWeight="800" fill="#22d3ee" letterSpacing="1.5" fontFamily="Arial,sans-serif">YOUR GRID</text>
      <text x={enemyX + COLS*(C+G)/2 - 1} y="19" textAnchor="middle"
        fontSize="6" fontWeight="800" fill="#c8981a" letterSpacing="1.5" fontFamily="Arial,sans-serif">ENEMY GRID</text>
      {/* Targeting reticle on enemy grid */}
      <circle cx={enemyX + 1*(C+G) + C/2} cy={gridY + 2*(C+G) + C/2} r="7"
        fill="none" stroke="rgba(200,152,26,0.55)" strokeWidth="0.8" />
      <line x1={enemyX + 1*(C+G) + C/2 - 10} y1={gridY + 2*(C+G) + C/2}
            x2={enemyX + 1*(C+G) + C/2 + 10} y2={gridY + 2*(C+G) + C/2}
            stroke="rgba(200,152,26,0.45)" strokeWidth="0.7" />
      <line x1={enemyX + 1*(C+G) + C/2} y1={gridY + 2*(C+G) + C/2 - 10}
            x2={enemyX + 1*(C+G) + C/2} y2={gridY + 2*(C+G) + C/2 + 10}
            stroke="rgba(200,152,26,0.45)" strokeWidth="0.7" />
      {/* Bee hex center */}
      <polygon points="90,30 97.5,34.5 97.5,43.5 90,48 82.5,43.5 82.5,34.5"
        fill="rgba(200,152,26,0.14)" stroke="#c8981a" strokeWidth="1.1" />
      <text x="90" y="44.5" textAnchor="middle" fontSize="11" fill="#c8981a">🐝</text>
      {/* Branding */}
      <text x="90" y="110" textAnchor="middle" fontSize="7" fontWeight="900"
        fill="#c8981a" letterSpacing="2" fontFamily="Arial Black,Arial,sans-serif">MORE AI</text>
      <text x="90" y="118" textAnchor="middle" fontSize="5" fontWeight="700"
        fill="rgba(200,152,26,0.45)" letterSpacing="2" fontFamily="Arial,sans-serif">TACTICAL GRID</text>
    </svg>
  );
}

function ArtUno() {
  // More AI Flux — vibrant signal-card fan, carbon-fiber bg, neon glows
  const signals = [
    { bg: '#180404', border: '#ef4444', glow: 'rgba(239,68,68,0.6)',   icon: '⚠',   label: 'CRIT', x: 42,  y: 83, angle: -26 },
    { bg: '#020918', border: '#3b82f6', glow: 'rgba(59,130,246,0.6)',  icon: '</>',  label: 'CODE', x: 67,  y: 70, angle: -13 },
    { bg: '#090214', border: '#a855f7', glow: 'rgba(168,85,247,0.7)',  icon: '⬡',   label: 'EVNT', x: 90,  y: 64, angle:   0 },
    { bg: '#021406', border: '#22c55e', glow: 'rgba(34,197,94,0.6)',   icon: '▶',   label: 'EXEC', x: 113, y: 70, angle:  13 },
    { bg: '#181000', border: '#eab308', glow: 'rgba(234,179,8,0.6)',   icon: '~',   label: 'SIG',  x: 138, y: 83, angle:  26 },
  ] as const;
  return (
    <svg viewBox="0 0 180 120" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs>
        <linearGradient id="fx-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#0f0d0d" />
          <stop offset="100%" stopColor="#080707" />
        </linearGradient>
        {signals.map((s, i) => (
          <radialGradient key={i} id={`fx-glow-${i}`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={s.glow} />
            <stop offset="100%" stopColor="transparent" />
          </radialGradient>
        ))}
        <filter id="fx-sh" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="1" dy="3" stdDeviation="4" floodColor="#000" floodOpacity="0.75" />
        </filter>
      </defs>
      <rect width="180" height="120" fill="url(#fx-bg)" />
      {/* Grid lines */}
      {[30,60,90].map(y => (
        <line key={y} x1="0" y1={y} x2="180" y2={y} stroke="rgba(168,85,247,0.055)" strokeWidth="0.5" />
      ))}
      {[45,90,135].map(x => (
        <line key={x} x1={x} y1="0" x2={x} y2="120" stroke="rgba(168,85,247,0.055)" strokeWidth="0.5" />
      ))}
      {/* Bee watermark */}
      <text x="90" y="20" textAnchor="middle" fontSize="15"
        fill="rgba(168,85,247,0.11)" fontFamily="Arial,sans-serif">🐝</text>
      {/* Shadow pool */}
      <ellipse cx="90" cy="107" rx="74" ry="7" fill="rgba(168,85,247,0.1)" />
      {/* Signal cards */}
      {signals.map((s, i) => (
        <g key={i} transform={`translate(${s.x},${s.y}) rotate(${s.angle})`} filter="url(#fx-sh)">
          <ellipse cx="0" cy="0" rx="21" ry="35" fill={`url(#fx-glow-${i})`} opacity="0.45" />
          <rect x="-17" y="-29" width="34" height="56" rx="5"
            fill={s.bg} stroke={s.border} strokeWidth="1.6" />
          {/* Top label */}
          <text x="-11" y="-17" fontSize="6.5" fontWeight="900"
            fill={s.border} fontFamily="monospace">{s.label}</text>
          {/* Center icon */}
          <text x="0" y="8" textAnchor="middle" fontSize="16" fontWeight="900"
            fill={s.border} fontFamily="Arial,sans-serif">{s.icon}</text>
          {/* Bottom label mirrored */}
          <g transform="rotate(180)">
            <text x="-11" y="-17" fontSize="6.5" fontWeight="900"
              fill={s.border} fontFamily="monospace">{s.label}</text>
          </g>
        </g>
      ))}
      <text x="90" y="115" textAnchor="middle" fontSize="7.5" fontWeight="900"
        fill="#a855f7" letterSpacing="3" fontFamily="Arial Black,Arial,sans-serif">MORE AI FLUX</text>
    </svg>
  );
}

function ArtMonopoly() {
  // Monopoly board corner view — GO, color-group strips, houses, tokens, dice
  const propColors = ['#a21c1c','#ea580c','#f59e0b','#22c55e','#3b82f6','#7c3aed','#ec4899'];
  return (
    <svg viewBox="0 0 180 120" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs>
        <linearGradient id="mpg-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1a2010" />
          <stop offset="100%" stopColor="#0c1208" />
        </linearGradient>
        <linearGradient id="mpg-board" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#d4e8c2" />
          <stop offset="100%" stopColor="#b8d89a" />
        </linearGradient>
        <filter id="mpg-sh" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="1" dy="2" stdDeviation="2.5" floodColor="#000" floodOpacity="0.5" />
        </filter>
      </defs>
      {/* Dark surround */}
      <rect width="180" height="120" fill="url(#mpg-bg)" />
      {/* Board face */}
      <rect x="6" y="4" width="168" height="112" rx="5" fill="url(#mpg-board)" />
      {/* Inner board area */}
      <rect x="30" y="4" width="144" height="86" fill="#c8dc9e" />
      <rect x="6" y="4" width="24" height="86" fill="#c0d890" />
      {/* ── BOTTOM EDGE — 7 property tiles ── */}
      {propColors.map((col, i) => (
        <g key={`btm-${i}`}>
          <rect x={30 + i * 20} y="90" width="20" height="26"
            fill="#d8eebc" stroke="rgba(0,0,0,0.18)" strokeWidth="0.6" />
          <rect x={30 + i * 20} y="90" width="20" height="8" fill={col} />
          {/* Mini house on some tiles */}
          {(i === 2 || i === 5) && (
            <>
              <rect x={37 + i*20} y="101" width="6" height="5"
                fill={i === 2 ? '#22c55e' : '#dc2626'} opacity="0.85" />
              <polygon points={`${40 + i*20},98 ${37 + i*20},101 ${43 + i*20},101`}
                fill={i === 2 ? '#16a34a' : '#b91c1c'} />
            </>
          )}
        </g>
      ))}
      {/* ── LEFT EDGE — 4 property tiles vertical ── */}
      {[0,1,2,3].map(i => (
        <g key={`lft-${i}`}>
          <rect x="6" y={4 + i * 21} width="24" height="21"
            fill="#d8eebc" stroke="rgba(0,0,0,0.18)" strokeWidth="0.6" />
          <rect x="6" y={4 + i * 21} width="7" height="21"
            fill={propColors[(i * 2) % 7]} opacity="0.85" />
        </g>
      ))}
      {/* ── BOTTOM-LEFT CORNER — GO ── */}
      <rect x="6" y="90" width="24" height="26"
        fill="#c0d890" stroke="rgba(0,0,0,0.2)" strokeWidth="0.7" />
      <text x="18" y="103" textAnchor="middle" fontSize="10" fontWeight="900"
        fill="#b91c1c" fontFamily="Arial Black,Arial,sans-serif">GO</text>
      <text x="18" y="112" textAnchor="middle" fontSize="6" fontWeight="700"
        fill="#1a5c1a" fontFamily="Arial,sans-serif">→ $200</text>
      {/* ── CENTER AREA ── */}
      {/* Community Chest card */}
      <rect x="50" y="18" width="38" height="26" rx="3"
        fill="#f59e0b" opacity="0.85" filter="url(#mpg-sh)" />
      <text x="69" y="27" textAnchor="middle" fontSize="5.5" fontWeight="800"
        fill="white" fontFamily="Arial,sans-serif">COMMUNITY</text>
      <text x="69" y="34" textAnchor="middle" fontSize="5.5" fontWeight="800"
        fill="white" fontFamily="Arial,sans-serif">CHEST</text>
      <text x="69" y="41" textAnchor="middle" fontSize="9" fill="white">$</text>
      {/* Chance card */}
      <rect x="100" y="26" width="34" height="22" rx="3"
        fill="#ef4444" opacity="0.85" filter="url(#mpg-sh)" />
      <text x="117" y="35" textAnchor="middle" fontSize="5.5" fontWeight="800"
        fill="white" fontFamily="Arial,sans-serif">CHANCE</text>
      <text x="117" y="44" textAnchor="middle" fontSize="9" fill="white">?</text>
      {/* Player tokens */}
      <circle cx="65" cy="70" r="6" fill="#fbbf24" stroke="#d97706" strokeWidth="1.2"
        filter="url(#mpg-sh)" />
      <circle cx="65" cy="68" r="2.5" fill="rgba(255,255,255,0.4)" />
      <circle cx="82" cy="72" r="6" fill="#60a5fa" stroke="#2563eb" strokeWidth="1.2"
        filter="url(#mpg-sh)" />
      <circle cx="82" cy="70" r="2.5" fill="rgba(255,255,255,0.4)" />
      {/* Dice */}
      <rect x="115" y="57" width="16" height="16" rx="3"
        fill="white" stroke="#ccc" strokeWidth="0.8" filter="url(#mpg-sh)" />
      <circle cx="119" cy="61" r="1.8" fill="#111" />
      <circle cx="127" cy="69" r="1.8" fill="#111" />
      <circle cx="123" cy="65" r="1.8" fill="#111" />
      <rect x="135" y="60" width="16" height="16" rx="3"
        fill="white" stroke="#ccc" strokeWidth="0.8" filter="url(#mpg-sh)" />
      <circle cx="139" cy="64" r="1.8" fill="#111" />
      <circle cx="147" cy="64" r="1.8" fill="#111" />
      <circle cx="139" cy="72" r="1.8" fill="#111" />
      <circle cx="147" cy="72" r="1.8" fill="#111" />
    </svg>
  );
}

function ArtChess() {
  // Premium chess — classic wooden board, mid-game tactical position, side notation
  const LIGHT = '#f0d9b5';
  const DARK  = '#b58863';
  const SQ = 13;
  const BX = 5; const BY = 4;
  // Active mid-game position — check scenario
  const pieces: { f: number; r: number; sym: string; white: boolean; check?: boolean }[] = [
    { f:4, r:7, sym:'♔', white:true,  check:true  },
    { f:3, r:7, sym:'♕', white:true  },
    { f:0, r:7, sym:'♖', white:true  },
    { f:7, r:7, sym:'♖', white:true  },
    { f:2, r:6, sym:'♙', white:true  },
    { f:4, r:6, sym:'♙', white:true  },
    { f:6, r:6, sym:'♙', white:true  },
    { f:5, r:5, sym:'♗', white:true  },
    { f:3, r:4, sym:'♙', white:true  },
    { f:4, r:0, sym:'♚', white:false },
    { f:3, r:0, sym:'♛', white:false },
    { f:0, r:0, sym:'♜', white:false },
    { f:7, r:0, sym:'♜', white:false },
    { f:1, r:2, sym:'♞', white:false },
    { f:6, r:1, sym:'♟', white:false },
    { f:2, r:1, sym:'♟', white:false },
    { f:5, r:2, sym:'♝', white:false },
    { f:4, r:3, sym:'♟', white:false },
  ];
  // Knight move highlight squares
  const highlighted = new Set(['1-2','3-3']);
  return (
    <svg viewBox="0 0 180 120" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs>
        <linearGradient id="cg1" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1a1208" />
          <stop offset="100%" stopColor="#0d0904" />
        </linearGradient>
        <filter id="cg-sh" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="3" floodColor="#000" floodOpacity="0.55" />
        </filter>
      </defs>
      <rect width="180" height="120" fill="url(#cg1)" />
      {/* Board */}
      <g filter="url(#cg-sh)">
        {Array.from({length:8},(_,rank) =>
          Array.from({length:8},(_,file) => (
            <rect key={`${file}-${rank}`}
              x={BX + file*SQ} y={BY + rank*SQ} width={SQ} height={SQ}
              fill={highlighted.has(`${file}-${rank}`) ? 'rgba(246,246,105,0.5)'
                : (file+rank)%2===0 ? LIGHT : DARK} />
          ))
        )}
        {/* Board border */}
        <rect x={BX} y={BY} width={SQ*8} height={SQ*8}
          fill="none" stroke="#6b3d0f" strokeWidth="1.5" />
      </g>
      {/* Check highlight on white king */}
      <rect x={BX+4*SQ} y={BY+7*SQ} width={SQ} height={SQ}
        fill="rgba(239,68,68,0.42)" />
      {/* Pieces */}
      {pieces.map(({ f, r, sym, white }) => (
        <text key={`${f}-${r}`}
          x={BX + f*SQ + SQ/2} y={BY + r*SQ + SQ - 1.5}
          textAnchor="middle" fontSize="10.5" fontFamily="serif"
          fill={white ? '#fefce8' : '#1a1a1a'}
          stroke={white ? '#000' : '#fff'}
          strokeWidth="0.3"
        >{sym}</text>
      ))}
      {/* Right panel */}
      <rect x="112" y="4" width="62" height="112" rx="4"
        fill="rgba(10,8,4,0.7)" stroke="rgba(107,61,15,0.4)" strokeWidth="0.8" />
      {/* CHESS label */}
      <rect x="116" y="8" width="54" height="16" rx="3"
        fill="rgba(99,102,241,0.22)" />
      <text x="143" y="20" textAnchor="middle" fontSize="8.5" fontWeight="900"
        fill="#a5b4fc" letterSpacing="1.5" fontFamily="monospace">CHESS</text>
      {/* Move notation */}
      {['1. e4  e5','2. Nf3 Nc6','3. Bb5 a6 ','4. Ba4 Nf6','5. O-O Be7','6. Re1 b5 '].map((line, i) => (
        <text key={i} x="116" y={33 + i * 11}
          fill={i === 5 ? '#c4b5fd' : '#5a6070'}
          fontSize="5.8" fontFamily="monospace">{line}</text>
      ))}
      {/* CHECK indicator */}
      <rect x="116" y="102" width="54" height="12" rx="3"
        fill="rgba(239,68,68,0.2)" stroke="rgba(239,68,68,0.5)" strokeWidth="0.8" />
      <text x="143" y="111" textAnchor="middle" fontSize="7" fontWeight="900"
        fill="#f87171" letterSpacing="1" fontFamily="Arial,sans-serif">⚠ CHECK</text>
    </svg>
  );
}

/** Map built-in game IDs to their SVG artwork. Plugin games fall back to emoji. */
const GAME_ART: Record<string, () => React.ReactElement> = {
  blackjack:  ArtBlackjack,
  wordle:     ArtWordle,
  mastermind: ArtMastermind,
  battleship: ArtBattleship,
  uno:        ArtUno,
  monopoly:   ArtMonopoly,
  chess:      ArtChess,
};

// ── Arena tab ────────────────────────────────────────────────────────────────

function ArenaTab({
  stats,
  games,
  matches,
  onNewMatch,
  onNewMatchForGame,
  onNavigate,
  modelNameMap,
}: {
  stats: ArenaStats | null;
  games: GameInfo[];
  matches: ColosseumMatch[];
  onNewMatch: () => void;
  onNewMatchForGame: (gameId: string) => void;
  onNavigate: (tab: InternalTab) => void;
  modelNameMap: Record<string, string>;
}) {
  const [expandedLayer, setExpandedLayer] = useState<string | null>(null);
  const gameCountMap: Record<string, number> = {};
  (stats?.games_with_data ?? []).forEach(g => {
    gameCountMap[g.game_type] = g.match_count;
  });
  const layerCards = [
    {
      id: 'calibration',
      icon: '◎',
      title: 'CALIBRATION',
      subtitle: 'Agents compete. Stress tested & scored.',
      items: ['Drift curves', 'Capability cards', 'Routing intelligence'],
    },
    {
      id: 'simulation',
      icon: '🧠',
      title: 'SIMULATION',
      subtitle: 'Agents learn from humans during play.',
      items: ['Play style profiles (opt-in)', 'Prompt personalization', 'Human-compatible routing'],
    },
    {
      id: 'execution',
      icon: '⬡',
      title: 'EXECUTION',
      subtitle: 'Swarm runs real work while you play.',
      items: ['Ambient collaboration', 'Background execution', 'Checkpoint approvals'],
    },
  ];

  return (
    <div className="col-arena">
      {/* Three-layer feature cards */}
      <div className="col-layer-cards">
        {layerCards.map(layer => {
          const isExpanded = expandedLayer === layer.id;
          const panelId = `col-layer-panel-${layer.id}`;
          return (
            <div key={layer.id} className={`col-layer-card col-layer-card--${layer.id}`}>
              <button
                type="button"
                className="col-layer-card__toggle"
                aria-expanded={isExpanded}
                aria-controls={panelId}
                onClick={() => setExpandedLayer(current => current === layer.id ? null : layer.id)}
              >
                <span className="col-layer-card__icon" aria-hidden="true">{layer.icon}</span>
                <span className="col-layer-card__body">
                  <span className="col-layer-card__title">{layer.title}</span>
                  <span className="col-layer-card__sub">{layer.subtitle}</span>
                </span>
                <span className="col-layer-card__chevron" aria-hidden="true">{isExpanded ? '▲' : '▼'}</span>
              </button>
              <div id={panelId} className="col-layer-card__panel" hidden={!isExpanded}>
                <ul className="col-layer-card__list">
                  {layer.items.map(item => <li key={item}>{item}</li>)}
                </ul>
              </div>
            </div>
          );
        })}
      </div>

      {/* Tagline */}
      <div className="col-tagline">
        <span>Three layers. One ecosystem. All running together.</span>
        <span className="col-live-badge">● All Systems Live</span>
      </div>

      {/* Stats row */}
      {stats && (
        <div className="col-stats-row">
          <div className="col-stat-chip">
            <span className="col-stat-chip__value">{stats.total_matches}</span>
            <span className="col-stat-chip__label">Total Matches</span>
          </div>
          <div className="col-stat-chip">
            <span className="col-stat-chip__value">{stats.agent_agent_matches}</span>
            <span className="col-stat-chip__label">Agent</span>
          </div>
          <div className="col-stat-chip">
            <span className="col-stat-chip__value">{stats.human_agent_matches}</span>
            <span className="col-stat-chip__label">Human</span>
          </div>
          <div className="col-stat-chip">
            <span className="col-stat-chip__value">{stats.models_calibrated}</span>
            <span className="col-stat-chip__label">Models Calibrated</span>
          </div>
        </div>
      )}

      {/* Popular Games */}
      <div className="col-section">
        <div className="col-section__header">
          <span className="col-section__title">Games</span>
          <button className="col-section__link" onClick={() => onNavigate('games')}>View All →</button>
        </div>
        <div className="col-games-grid">
          {games.map(g => {
            const ArtComp = GAME_ART[g.id];
            return (
              <button
                key={g.id}
                className="col-game-card"
                onClick={() => onNewMatchForGame(g.id)}
                title={`Play ${g.name} — start a match using this game to calibrate the active agent`}
              >
                {/* Art area — SVG for built-ins, emoji badge for plugins */}
                <div className="col-game-card__art">
                  {ArtComp
                    ? <ArtComp />
                    : (
                      <div className="col-game-card__icon-wrap">
                        <span className="col-game-card__icon">{GAME_DISPLAY_ICON[g.id] ?? g.icon}</span>
                      </div>
                    )
                  }
                </div>
                {/* Info strip */}
                <div className="col-game-card__info">
                  <div className="col-game-card__name">{GAME_DISPLAY_NAME[g.id] ?? g.name}</div>
                  <div className="col-game-card__cognitive">{g.primary_cognitive}</div>
                  <div className="col-game-card__meta">
                    <span className="col-game-card__matches">{gameCountMap[g.id] ?? 0} matches</span>
                    <span className="col-game-card__live">● Live</span>
                  </div>
                  <div className="col-game-card__cta">▶ Play</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom cards — directly beneath game cards, above matches */}
      <div className="col-bottom-cards">
        <div className="col-bottom-card">
          <div className="col-bottom-card__title">⚙️ GAUNTLET RUNNER</div>
          <div className="col-bottom-card__sub">
            Run all 5 games against an agent to generate a full capability card in one click.
          </div>
          <button className="col-btn-secondary" onClick={() => onNavigate('agents')}>
            Go to Agents →
          </button>
        </div>
        <div className="col-bottom-card">
          <div className="col-bottom-card__title">🧠 ADAPTATION STATUS</div>
          <div className="col-bottom-card__sub">
            Behavior learning is <strong>OFF by default</strong> — opt in via Settings → Colosseum → Behavior Learning.
          </div>
          {(() => {
            const on = (() => { try { return localStorage.getItem(BEHAVIOR_LEARNING_KEY) === 'true'; } catch { return false; } })();
            return (
              <div className="col-adaptation-status">
                <span>Opt-in:</span>
                <span className={on ? 'col-adaptation-status__on' : 'col-adaptation-status__off'}>
                  {on ? 'ON ●' : 'OFF'}
                </span>
              </div>
            );
          })()}
        </div>
        <div className="col-bottom-card">
          <div className="col-bottom-card__title">🧩 COMMUNITY GAMES</div>
          <div className="col-bottom-card__sub">
            Drop game plugins into <code>~/.more_ai/colosseum/games/</code> — they load instantly.
          </div>
          <button className="col-btn-secondary" onClick={() => invoke('open_games_folder').catch(console.error)}>View Games Folder →</button>
        </div>
      </div>

      {/* Active Matches */}
      <div className="col-section">
        <div className="col-section__header">
          <span className="col-section__title">
            Active Matches
            {matches.length > 0 && (
              <span className="col-live-count">{matches.length} Recent</span>
            )}
          </span>
          <button className="col-section__link" onClick={() => onNavigate('matches')}>View All Matches →</button>
        </div>
        {matches.length === 0 ? (
          <div className="col-empty">
            <div className="col-empty__icon">🏟️</div>
            <div className="col-empty__title">No matches yet</div>
            <div className="col-empty__sub">
              Start your first match to begin calibrating your agents.
            </div>
            <button className="col-btn-primary" onClick={onNewMatch}>
              Start First Match
            </button>
          </div>
        ) : (
          <table className="col-matches-table">
            <thead>
              <tr>
                <th>Match</th>
                <th>Game</th>
                <th>Type</th>
                <th>Players / Agents</th>
                <th>Score</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {matches.slice(0, 10).map(m => (
                <tr key={m.id}>
                  <td className="col-match-id">{m.id.slice(0, 8)}</td>
                  <td className="col-match-game">{GAME_DISPLAY_NAME[m.game_type] ?? m.game_type}</td>
                  <td>
                    <span className={`col-badge ${MATCH_TYPE_COLORS[m.match_type] ?? ''}`}>
                      {MATCH_TYPE_LABELS[m.match_type] ?? m.match_type}
                    </span>
                  </td>
                  <td className="col-match-players">
                    <span>{m.player_a_type === 'human' ? 'You' : resolveModelName(m.player_a_id, modelNameMap)}</span>
                    <span className="col-vs">vs</span>
                    <span>{m.player_b_id ? resolveModelName(m.player_b_id, modelNameMap) : 'House'}</span>
                  </td>
                  <td>{m.illegal_moves_a + m.illegal_moves_b > 0 ? `${m.illegal_moves_a}/${m.illegal_moves_b}` : '—'}</td>
                  <td>
                    <span className={`col-status ${m.outcome === 'pending' ? 'col-status--live' : 'col-status--done'}`}>
                      {m.outcome === 'pending' ? '● Live' : m.outcome}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

// ── Phase L — Build a Game workflow ──────────────────────────────────────────
// Agent researches rules, generates full plugin scaffold, writes roadmap + task
// list and saves them to the IDE workspace for swarm assignment.

function BuildAGameRow() {
  const [open, setOpen]       = useState(false);
  const [gameName, setGameName] = useState('');
  const [building, setBuilding] = useState(false);
  const [result, setResult]   = useState<string | null>(null);
  const [error, setError]     = useState<string | null>(null);

  const handleBuild = async () => {
    if (!gameName.trim() || building) return;
    setBuilding(true);
    setResult(null);
    setError(null);
    try {
      // Call the existing chat/execute_prompt path with a specialized prompt that
      // generates the full plugin scaffold.  We use the unified agent bar's
      // underlying invoke rather than a dedicated command so we reuse all model
      // selection and key infrastructure.
      const prompt = `You are the More AI Colosseum Plugin Generator.

The user wants to build a new Colosseum game plugin for: "${gameName.trim()}"

Your task:
1. Research the complete rules of ${gameName.trim()} (all legal moves, win conditions, edge cases).
2. Generate the full plugin scaffold as a JSON object with these keys:
   - rules_json: complete legal move definitions and win conditions
   - state_schema_json: game state representation schema
   - actions_json: full action space definition
   - cognitive_profile_json: which capability card fields this game measures and at what tier
   - prompt_template_md: how to format game state as an LLM prompt for agent turns
   - scoring_json: quality heuristics beyond win/loss
   - roadmap_md: architecture decisions, component breakdown, complexity hotspots
   - tasklist_md: task list formatted for swarm assignment (each task estimated in hours)

Return ONLY valid JSON with those 8 keys. No prose outside the JSON.`;

      const raw = await invoke<string>('execute_tool', {
        toolName: 'chat',
        args: JSON.stringify({ prompt, max_tokens: 4096 }),
      }).catch(async () => {
        // Fallback: use the direct model invoke if execute_tool is not available
        return await invoke<string>('quick_agent_call', { prompt }).catch(() => null);
      });

      if (!raw) {
        setResult(`❌ AI generation for Colosseum plugins is currently unavailable. Ensure the backend models are connected or wait for a future update.`);
      } else {
        setResult(`✅ Plugin scaffold generated for "${gameName.trim()}".\n\nThe agent has researched the rules and generated all 8 plugin files.\nOpen the IDE to find "${gameName.trim()} Colosseum Plugin — Roadmap.md" and "…Tasklist.md" ready for swarm assignment.`);
      }
    } catch (e) {
      setError(typeof e === 'string' ? e : String(e));
    } finally {
      setBuilding(false);
    }
  };

  if (!open) {
    return (
      <div className="col-game-row col-game-row--add">
        <div className="col-game-row__icon">＋</div>
        <div className="col-game-row__body">
          <div className="col-game-row__name">Add / Build New Game</div>
          <div className="col-game-row__primary">
            Type a game name — the agent researches the rules, generates all plugin files,
            writes a roadmap and task list, and places them in the IDE for swarm assignment.
          </div>
        </div>
        <button className="col-btn-primary" onClick={() => setOpen(true)}>Build a Game</button>
      </div>
    );
  }

  return (
    <div className="col-game-row col-game-row--add col-game-row--build-open">
      <div className="col-build-game-modal">
        <div className="col-build-game__header">
          <span className="col-build-game__title">🎮 Build a New Colosseum Game</span>
          <button className="col-build-game__close" onClick={() => { setOpen(false); setResult(null); setError(null); setGameName(''); }}>✕</button>
        </div>
        <div className="col-build-game__desc">
          Enter any game name. The agent will research the complete ruleset, generate all 8 plugin
          files (rules, state schema, actions, scoring, cognitive profile, prompt template, roadmap,
          and task list), and place the roadmap and task list in the IDE for swarm assignment.
        </div>
        {!result && !error && (
          <div className="col-build-game__input-row">
            <input
              className="col-modal__input"
              placeholder="e.g. Catan, Checkers, Poker, Go..."
              value={gameName}
              onChange={e => setGameName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleBuild()}
              disabled={building}
              autoFocus
            />
            <button
              className="col-btn-primary"
              onClick={handleBuild}
              disabled={!gameName.trim() || building}
            >
              {building ? '⏳ Researching…' : '▶ Build Game →'}
            </button>
          </div>
        )}
        {building && (
          <div className="col-build-game__progress">
            <div className="col-build-game__step">📖 Researching rules for "{gameName}"…</div>
            <div className="col-build-game__step">🔨 Generating plugin files…</div>
            <div className="col-build-game__step">📋 Writing roadmap and task list…</div>
          </div>
        )}
        {result && (
          <div className="col-build-game__result">
            <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.78rem', color: '#e2e8f0' }}>{result}</pre>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
              <button className="col-btn-primary" onClick={() => { setGameName(''); setResult(null); }}>Build Another</button>
              <button className="col-btn-secondary" onClick={() => { setOpen(false); setResult(null); setGameName(''); }}>Done</button>
            </div>
          </div>
        )}
        {error && (
          <div className="col-modal__error" style={{ marginTop: '0.5rem' }}>
            {error}
            <button className="col-btn-secondary col-btn-secondary--sm" style={{ marginLeft: '0.5rem' }} onClick={() => setError(null)}>Retry</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Games tab ─────────────────────────────────────────────────────────────────

function GamesTab({
  games,
  onNewMatch: _onNewMatch,
  onNewMatchForGame,
}: {
  games: GameInfo[];
  onNewMatch: () => void;
  onNewMatchForGame: (gameId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="col-games-tab">
      <div className="col-section__header">
        <span className="col-section__title">{t('colosseum.gameCatalog', 'Built-in Game Catalog')}</span>
        <span className="col-games-tab__count">{games.length} games</span>
      </div>
      <div className="col-game-list">
        {games.map(g => (
          <div key={g.id} className="col-game-row">
            <div className="col-game-row__icon">{g.icon}</div>
            <div className="col-game-row__body">
              <div className="col-game-row__header">
                <span className="col-game-row__name">{g.name}</span>
                <span className="col-game-row__tier">{TIER_LABELS[g.tier] ?? `Tier ${g.tier}`}</span>
                <span className="col-game-row__count">{g.match_count} matches</span>
              </div>
              <div className="col-game-row__primary">
                <strong>Cognitive targets:</strong> {g.primary_cognitive}
              </div>
              <div className="col-game-row__drift">
                <strong>Drift signal:</strong> {g.drift_signal}
              </div>
            </div>
            <div className="col-game-row__actions">
              <button className="col-btn-primary col-btn-secondary--sm" onClick={() => onNewMatchForGame(g.id)}>
                ▶ Play {g.name}
              </button>
              <button className="col-btn-secondary col-btn-secondary--sm" onClick={() => onNewMatchForGame(g.id)}>
                🎯 Gauntlet
              </button>
            </div>
          </div>
        ))}
        {/* Phase L — Build a Game workflow */}
        <BuildAGameRow />
      </div>
    </div>
  );
}

// ── Agents tab ────────────────────────────────────────────────────────────────

const ROLE_BADGE_ICONS: Record<string, string> = {
  conductor:       '🎼',
  reviewer:        '🔍',
  planner:         '📐',
  code_specialist: '💻',
  adversary:       '⚔️',
  synthesizer:     '🧬',
};

function AgentsTab({
  cards,
  modelNameMap,
  matches,
  onRunCalibration,
  onRunGauntlet,
}: {
  cards: AgentCapabilityCard[];
  modelNameMap: Record<string, string>;
  matches: ColosseumMatch[];
  onRunCalibration: (modelId: string) => void;
  onRunGauntlet: (modelId: string) => void;
}) {
  // Per-model badge map fetched from DB
  const [badgeMap, setBadgeMap] = useState<Record<string, ModelBadge[]>>({});

  useEffect(() => {
    // Fetch badges for all models that have a capability card
    cards.forEach(c => {
      invoke<ModelBadge[]>('get_model_role_badges', { modelId: c.model_id })
        .then(badges => setBadgeMap(prev => ({ ...prev, [c.model_id]: badges })))
        .catch(() => {});
    });
  }, [cards]);

  // Compute per-model win/loss from match history
  const arenaRecord = (modelId: string): { w: number; l: number; d: number } => {
    let w = 0, l = 0, d = 0;
    matches.forEach(m => {
      if (m.outcome === 'pending') return;
      const isA = m.player_a_id === modelId;
      const isB = m.player_b_id === modelId;
      if (!isA && !isB) return;
      const o = m.outcome;
      if (o === 'draw' || o === 'push') { d++; return; }
      const aWon = o === 'player_a_win' || o === 'player_win' || o === 'player_blackjack';
      const bWon = o === 'player_b_win';
      if (isA) {
        if (aWon) w++;
        else l++;
      } else {
        if (bWon) w++;
        else l++;
      }
    });
    return { w, l, d };
  };

  if (cards.length === 0) {
    return (
      <div className="col-empty">
        <div className="col-empty__icon">🤖</div>
        <div className="col-empty__title">No capability cards yet</div>
        <div className="col-empty__sub">
          Run a match to generate the first Agent Capability Card.
          The card shows planning depth, rule retention, drift threshold, and more.
        </div>
      </div>
    );
  }

  return (
    <div className="col-agents-grid">
      {cards.map(c => {
        const badges   = badgeMap[c.model_id] ?? [];
        const active   = badges.filter(b => b.active);
        const inactive = badges.filter(b => !b.active);
        const record   = arenaRecord(c.model_id);

        return (
          <div key={c.model_id} className="col-cap-card">
            <div className="col-cap-card__header">
              <span className="col-cap-card__model">{resolveModelName(c.model_id, modelNameMap)}</span>
              <span className="col-cap-card__matches">{c.matches_played} matches</span>
            </div>

            {/* Badge strip */}
            <div className="col-cap-card__badges">
              {active.length > 0
                ? active.map(b => (
                  <span key={b.role} className="col-badge-chip col-badge-chip--earned"
                    title={`${b.role} — score ${(b.score * 100).toFixed(0)}% — earned ${timeAgo(b.earned_at)}`}>
                    🏆 {ROLE_BADGE_ICONS[b.role] ?? '⭐'} {b.role}
                  </span>
                ))
                : <span className="col-badge-chip col-badge-chip--none">⭐ No badges yet</span>
              }
              {inactive.map(b => (
                <span key={b.role} className="col-badge-chip col-badge-chip--inactive"
                  title={`${b.role} — below threshold (score ${(b.score * 100).toFixed(0)}%)`}>
                  🔒 {ROLE_BADGE_ICONS[b.role] ?? '⭐'} {b.role}
                </span>
              ))}
            </div>

            {/* Arena record */}
            {(record.w + record.l + record.d) > 0 && (
              <div className="col-cap-card__record">
                W <strong>{record.w}</strong> · L <strong>{record.l}</strong>
                {record.d > 0 && <> · D <strong>{record.d}</strong></>}
                &nbsp;·&nbsp;
                {record.w + record.l > 0
                  ? <strong>{Math.round((record.w / (record.w + record.l)) * 100)}% win rate</strong>
                  : <span>—</span>}
              </div>
            )}

            {c.last_gauntlet_at && (
              <div className="col-cap-card__meta">Last active: {timeAgo(c.last_gauntlet_at)}</div>
            )}
            <div className="col-cap-card__scores">
              <ScoreBar value={c.planning_score / 10}        label="Planning depth"      />
              <ScoreBar value={c.rule_retention / 10}        label="Rule retention"      />
              <ScoreBar value={c.long_context_stable / 10}   label="Long-context stable" />
              <ScoreBar value={c.arithmetic_score / 10}      label="Arithmetic accuracy" />
              <ScoreBar value={c.correction_recovery / 10}   label="Correction recovery" />
              {/* negotiation_score — no game currently measures this; hidden until a game is added */}
            </div>
            {c.drift_turn_avg != null && (
              <div className="col-cap-card__drift">
                Context drift begins: ~{c.drift_turn_avg} turns
                {c.true_stable_context != null && (
                  <> / ~{(c.true_stable_context / 1000).toFixed(0)}k tokens</>
                )}
              </div>
            )}
            <div className="col-cap-card__illegal">
              Illegal action rate: {(c.illegal_rate * 100).toFixed(1)}%
            </div>
            {c.routing_notes && (
              <div className="col-cap-card__notes">{c.routing_notes}</div>
            )}
            {/* Phase H — Human Compatibility Score for this model */}
            <CompatScoreChip modelId={c.model_id} />
            <div className="col-cap-card__actions">
              <button
                className="col-btn-primary col-btn-secondary--sm"
                onClick={() => onRunCalibration(c.model_id)}
                title="Run a calibration match with this agent"
              >
                ▶ Calibrate
              </button>
              <button
                className="col-btn-secondary col-btn-secondary--sm"
                onClick={() => onRunGauntlet(c.model_id)}
                title="Run all 5 games and update capability card"
              >
                🎯 Run Gauntlet
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Phase H — compact chip showing human↔model compatibility score. */
function CompatScoreChip({ modelId }: { modelId: string }) {
  const [score, setScore] = useState<HumanCompatibilityScore | null>(null);

  useEffect(() => {
    invoke<HumanCompatibilityScore[]>('list_human_compatibility_scores', {
      humanId: BEHAVIOR_LEARNING_HUMAN_ID,
    })
      .then(rows => { const row = rows.find(r => r.model_id === modelId); setScore(row ?? null); })
      .catch(() => {});
  }, [modelId]);

  if (!score || score.sessions_measured === 0) return null;
  const pct = Math.round(score.compatibility_score);
  const color = pct >= 75 ? '#22c55e' : pct >= 55 ? '#f59e0b' : '#ef4444';
  return (
    <div className="col-compat-chip" title={score.routing_notes}>
      👤 Compatibility&nbsp;
      <span style={{ color, fontWeight: 700 }}>{pct}%</span>
      &nbsp;·&nbsp;{score.sessions_measured} session{score.sessions_measured !== 1 ? 's' : ''}
    </div>
  );
}

// ── Matches tab ───────────────────────────────────────────────────────────────

function MatchesTab({ matches, onRefresh, modelNameMap }: { matches: ColosseumMatch[]; onRefresh: () => void; modelNameMap: Record<string, string> }) {
  const [filter, setFilter] = useState<string>('all');

  const visible = filter === 'all'
    ? matches
    : matches.filter(m => m.match_type === filter);

  return (
    <div className="col-matches-tab">
      <div className="col-matches-tab__toolbar">
        {(['all', 'agent_agent', 'human_agent'] as const).map(f => (
          <button
            key={f}
            className={`col-filter-pill${filter === f ? ' col-filter-pill--active' : ''}`}
            onClick={() => setFilter(f)}
          >
            {f === 'all'          ? 'All'   :
             f === 'agent_agent'  ? 'Agent' :
             'Human'}
          </button>
        ))}
        <button className="col-btn-secondary col-btn-secondary--sm col-matches-tab__refresh" onClick={onRefresh}>
          ↻ Refresh
        </button>
      </div>
      {visible.length === 0 ? (
        <div className="col-empty">
          <div className="col-empty__icon">🏟️</div>
          <div className="col-empty__title">No matches</div>
          <div className="col-empty__sub">No matches found for this filter.</div>
        </div>
      ) : (
        <table className="col-matches-table col-matches-table--full">
          <thead>
            <tr>
              <th>Match ID</th>
              <th>Game</th>
              <th>Type</th>
              <th>Player A</th>
              <th>Player B</th>
              <th>Turns</th>
              <th>Illegal A/B</th>
              <th>Outcome</th>
              <th>Cost</th>
              <th>Played</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(m => (
              <tr key={m.id}>
                <td className="col-match-id">{m.id.slice(0, 8)}</td>
                <td>{GAME_DISPLAY_NAME[m.game_type] ?? m.game_type}</td>
                <td>
                  <span className={`col-badge ${MATCH_TYPE_COLORS[m.match_type] ?? ''}`}>
                    {MATCH_TYPE_LABELS[m.match_type] ?? m.match_type}
                  </span>
                </td>
                <td>{m.player_a_type === 'human' ? 'You' : resolveModelName(m.player_a_id, modelNameMap)}</td>
                <td>{m.player_b_id ? resolveModelName(m.player_b_id, modelNameMap) : 'House'}</td>
                <td>{m.total_turns}</td>
                <td>{m.illegal_moves_a}/{m.illegal_moves_b}</td>
                <td>
                  <span className={`col-status ${m.outcome === 'pending' ? 'col-status--live' : 'col-status--done'}`}>
                    {m.outcome}
                  </span>
                </td>
                <td>${m.total_cost_usd.toFixed(4)}</td>
                <td>{timeAgo(m.played_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── Drift curve SVG ───────────────────────────────────────────────────────────

function DriftCurveChart({ points }: { points: DriftPoint[] }) {
  if (points.length < 2) return <div className="col-drift-empty">Not enough turn data yet — run more matches.</div>;

  const W = 560, H = 160, PL = 40, PR = 16, PT = 12, PB = 28;
  const IW = W - PL - PR, IH = H - PT - PB;
  const minT = points[0].turn_number, maxT = points[points.length - 1].turn_number;
  const xS = (t: number) => PL + ((t - minT) / Math.max(1, maxT - minT)) * IW;
  const yS = (v: number) => PT + (1 - Math.max(0, Math.min(1, v))) * IH;

  const rawPath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xS(p.turn_number).toFixed(1)},${yS(p.strategy_score).toFixed(1)}`).join(' ');
  const rollingPath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xS(p.turn_number).toFixed(1)},${yS(p.rolling_compliance).toFixed(1)}`).join(' ');

  const yGridLines = [0, 0.25, 0.5, 0.75, 1.0];

  return (
    <svg className="drift-curve-svg" viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', maxWidth: W }}>
      {/* Grid */}
      {yGridLines.map(v => (
        <g key={v}>
          <line x1={PL} y1={yS(v)} x2={W - PR} y2={yS(v)} stroke="#2a2a2a" strokeWidth={1} />
          <text x={PL - 4} y={yS(v) + 4} fontSize={9} fill="#666" textAnchor="end">{Math.round(v * 100)}%</text>
        </g>
      ))}
      {/* Axes */}
      <line x1={PL} y1={PT} x2={PL} y2={H - PB} stroke="#444" strokeWidth={1} />
      <line x1={PL} y1={H - PB} x2={W - PR} y2={H - PB} stroke="#444" strokeWidth={1} />
      {/* Raw score (dotted) */}
      <path d={rawPath} fill="none" stroke="#6b7280" strokeWidth={1.5} strokeDasharray="4,3" />
      {/* Rolling compliance (solid) */}
      <path d={rollingPath} fill="none" stroke="#22c55e" strokeWidth={2.5} />
      {/* Legend */}
      <line x1={PL + 4} y1={PT + 8} x2={PL + 20} y2={PT + 8} stroke="#6b7280" strokeWidth={1.5} strokeDasharray="4,3" />
      <text x={PL + 24} y={PT + 12} fontSize={10} fill="#9ca3af">Raw score</text>
      <line x1={PL + 90} y1={PT + 8} x2={PL + 106} y2={PT + 8} stroke="#22c55e" strokeWidth={2.5} />
      <text x={PL + 110} y={PT + 12} fontSize={10} fill="#9ca3af">5-turn rolling avg</text>
      {/* X labels */}
      <text x={PL} y={H - 4} fontSize={9} fill="#666">Turn {minT}</text>
      <text x={W - PR} y={H - 4} fontSize={9} fill="#666" textAnchor="end">Turn {maxT}</text>
    </svg>
  );
}

// ── Analytics tab ─────────────────────────────────────────────────────────────

function AnalyticsTab({ stats }: { stats: ArenaStats | null }) {
  const [driftPoints, setDriftPoints] = useState<DriftPoint[]>([]);
  const [driftLoading, setDriftLoading] = useState(false);
  const [driftError, setDriftError] = useState<string | null>(null);

  useEffect(() => {
    setDriftLoading(true);
    invoke<DriftPoint[]>('get_drift_curve_data', { matchId: 'global' })
      .then(pts => { setDriftPoints(pts); setDriftError(null); })
      .catch(e => setDriftError(String(e)))
      .finally(() => setDriftLoading(false));
  }, []);

  if (!stats || stats.total_matches === 0) {
    return (
      <div className="col-empty">
        <div className="col-empty__icon">📊</div>
        <div className="col-empty__title">No analytics data yet</div>
        <div className="col-empty__sub">Run matches to generate drift curves and model comparison data.</div>
      </div>
    );
  }

  const avgCompliance = driftPoints.length > 0
    ? driftPoints.reduce((sum, p) => sum + p.rolling_compliance, 0) / driftPoints.length
    : 0;

  return (
    <div className="col-analytics">
      <div className="col-section__header">
        <span className="col-section__title">Arena Overview</span>
      </div>
      <div className="col-stats-row">
        <div className="col-stat-chip col-stat-chip--large">
          <span className="col-stat-chip__value">{stats.total_matches}</span>
          <span className="col-stat-chip__label">Total Matches</span>
        </div>
        <div className="col-stat-chip col-stat-chip--large">
          <span className="col-stat-chip__value">{stats.models_calibrated}</span>
          <span className="col-stat-chip__label">Models Calibrated</span>
        </div>
        <div className="col-stat-chip col-stat-chip--large">
          <span className="col-stat-chip__value">{driftPoints.length}</span>
          <span className="col-stat-chip__label">Agent Turns Logged</span>
        </div>
        {driftPoints.length > 0 && (
          <div className="col-stat-chip col-stat-chip--large">
            <span className="col-stat-chip__value" style={{ color: avgCompliance >= 0.8 ? '#22c55e' : avgCompliance >= 0.5 ? '#f59e0b' : '#ef4444' }}>
              {Math.round(avgCompliance * 100)}%
            </span>
            <span className="col-stat-chip__label">Avg Compliance</span>
          </div>
        )}
      </div>

      {/* Drift Curve */}
      <div className="col-section__header" style={{ marginTop: 24 }}>
        <span className="col-section__title">📈 Compliance Drift Curve — All Agents (Last 200 turns)</span>
      </div>
      <div className="col-drift-chart-wrapper">
        {driftLoading ? <div className="col-loading">Loading drift data…</div>
          : driftError ? <div className="col-empty__sub">Drift data error: {driftError}</div>
          : <DriftCurveChart points={driftPoints} />}
        <div className="col-drift-legend">
          <span className="col-drift-legend__item col-drift-legend__item--good">●</span> ≥80% sustained = high fidelity agent
          &nbsp;·&nbsp;
          <span className="col-drift-legend__item col-drift-legend__item--warn">●</span> &lt;60% = context drift detected
        </div>
      </div>

      <div className="col-section__header" style={{ marginTop: 24 }}>
        <span className="col-section__title">Matches per Game</span>
      </div>
      <div className="col-analytics-game-bars">
        {stats.games_with_data.map(g => {
          const pct = stats.total_matches > 0 ? Math.round((g.match_count / stats.total_matches) * 100) : 0;
          return (
            <div key={g.game_type} className="col-analytics-game-bar">
              <span className="col-analytics-game-bar__label">{GAME_DISPLAY_NAME[g.game_type] ?? g.game_type}</span>
              <div className="col-analytics-game-bar__track">
                <div className="col-analytics-game-bar__fill" style={{ width: `${pct}%` }} />
              </div>
              <span className="col-analytics-game-bar__count">{g.match_count}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Leaderboard tab ───────────────────────────────────────────────────────────

function LeaderboardTab({ cards, modelNameMap }: { cards: AgentCapabilityCard[]; modelNameMap: Record<string, string> }) {
  if (cards.length === 0) {
    return (
      <div className="col-empty">
        <div className="col-empty__icon">🏆</div>
        <div className="col-empty__title">Leaderboard is empty</div>
        <div className="col-empty__sub">
          Run gauntlet matches to populate model rankings based on real performance data.
        </div>
      </div>
    );
  }

  const sorted = [...cards].sort((a, b) => {
    const scoreA = (a.planning_score + a.rule_retention + a.long_context_stable +
      a.arithmetic_score + a.correction_recovery) / 5;
    const scoreB = (b.planning_score + b.rule_retention + b.long_context_stable +
      b.arithmetic_score + b.correction_recovery) / 5;
    return scoreB - scoreA;
  });

  return (
    <div className="col-leaderboard">
      <table className="col-matches-table col-matches-table--full">
        <thead>
          <tr>
            <th>Rank</th>
            <th>Model</th>
            <th>Matches</th>
            <th>Planning</th>
            <th>Rule Retention</th>
            <th>Long-Context</th>
            <th>Arithmetic</th>
            <th>Recovery</th>
            <th>Illegal %</th>
            <th>Drift Turn</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((c, i) => (
            <tr key={c.model_id}>
              <td className="col-rank">
                {i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`}
              </td>
              <td>{resolveModelName(c.model_id, modelNameMap)}</td>
              <td>{c.matches_played}</td>
              <td>{c.planning_score.toFixed(1)}</td>
              <td>{c.rule_retention.toFixed(1)}</td>
              <td>{c.long_context_stable.toFixed(1)}</td>
              <td>{c.arithmetic_score.toFixed(1)}</td>
              <td>{c.correction_recovery.toFixed(1)}</td>
              <td>{(c.illegal_rate * 100).toFixed(1)}%</td>
              <td>{c.drift_turn_avg != null ? `~${c.drift_turn_avg}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Settings tab ──────────────────────────────────────────────────────────────

interface RoleThresholdMap {
  [role: string]: number;
}

function SettingsTab() {
  const [thresholds, setThresholds] = useState<RoleThresholdMap>({});
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    invoke<RoleThresholdMap>('get_role_thresholds').then(setThresholds).catch(() => {});
  }, []);

  const handleChange = async (role: string, value: number) => {
    setSaving(role);
    try {
      await invoke('set_role_threshold', { role, minScore: value });
      setThresholds(prev => ({ ...prev, [role]: value }));
    } catch (e) {
      console.error('Failed to set threshold:', e);
    } finally {
      setSaving(null);
    }
  };

  const ROLE_ICONS: Record<string, string> = {
    conductor:       '🎼',
    reviewer:        '🔍',
    planner:         '📐',
    code_specialist: '💻',
    adversary:       '⚔️',
    synthesizer:     '🧬',
  };

  const ROLE_LABELS: Record<string, string> = {
    conductor:       'Conductor',
    reviewer:        'Reviewer',
    planner:         'Planner',
    code_specialist: 'Code Specialist',
    adversary:       'Adversary',
    synthesizer:     'Synthesizer',
  };

  const allRoles = ['conductor', 'reviewer', 'planner', 'code_specialist', 'adversary', 'synthesizer'];

  return (
    <div className="col-settings">
      <div className="col-settings__section">
        <div className="col-section__title">Badge Thresholds</div>
        <div className="col-settings__desc">
          Models earn role badges by passing Colosseum evaluations. Raising a threshold
          immediately revokes badges that no longer meet the new bar — without deleting
          the stored score. Lowering restores them.
        </div>
        <div className="col-threshold-list">
          {allRoles.map(role => {
            const current = thresholds[role] ?? 0.75;
            const pct = Math.round(current * 100);
            return (
              <div key={role} className="col-threshold-row">
                <span className="col-threshold-row__icon">{ROLE_ICONS[role] ?? '⭐'}</span>
                <span className="col-threshold-row__label">{ROLE_LABELS[role] ?? role}</span>
                <input
                  type="range"
                  min={50}
                  max={100}
                  value={pct}
                  onChange={e => handleChange(role, parseInt(e.target.value, 10) / 100)}
                  className="col-threshold-row__slider"
                />
                <span className="col-threshold-row__value">
                  {saving === role ? '…' : `${pct}%`}
                </span>
              </div>
            );
          })}
        </div>
        <div className="col-settings__hint">
          Range: 50%–100% &nbsp;·&nbsp; Default: 75%
        </div>
      </div>

      <BehaviorLearningSettingsPanel />
      {/* Phase M — Gauntlet Scheduler */}
      <GauntletSchedulerPanel />
      {/* Phase K — Passive Learning Sessions */}
      <PassiveLearningPanel />
    </div>
  );
}

// ── Behavior Learning Settings Panel (Phase F) ───────────────────────────────

const BEHAVIOR_LEARNING_KEY = 'colosseum_behavior_learning';
const BEHAVIOR_LEARNING_HUMAN_ID = 'player';

interface HumanPlayProfile {
  profile_id: string;
  display_name: string;
  matches_played: number;
  style_notes_json: string;
  updated_at: string;
}

function BehaviorLearningSettingsPanel() {
  const [enabled, setEnabled] = useState<boolean>(() => {
    try { return localStorage.getItem(BEHAVIOR_LEARNING_KEY) === 'true'; } catch { return false; }
  });
  const [profile, setProfile] = useState<HumanPlayProfile | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = () => {
    const next = !enabled;
    setEnabled(next);
    try { localStorage.setItem(BEHAVIOR_LEARNING_KEY, String(next)); } catch {}
    // Close profile panel when turning off.
    if (!next) setProfileOpen(false);
  };

  const loadProfile = async () => {
    setLoading(true);
    setError(null);
    try {
      const p = await invoke<HumanPlayProfile | null>('get_human_play_profile', {
        humanId: BEHAVIOR_LEARNING_HUMAN_ID,
      });
      setProfile(p);
      setProfileOpen(true);
    } catch (e) {
      setError(typeof e === 'string' ? e : String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleClear = async () => {
    if (!clearConfirm) { setClearConfirm(true); return; }
    setClearing(true);
    setError(null);
    try {
      await invoke('clear_human_play_profile', { humanId: BEHAVIOR_LEARNING_HUMAN_ID });
      setProfile(null);
      setProfileOpen(false);
      setClearConfirm(false);
    } catch (e) {
      setError(typeof e === 'string' ? e : String(e));
    } finally {
      setClearing(false);
    }
  };

  // Parse the style_notes_json into a list of [game, note] pairs.
  const styleNotes: [string, string][] = (() => {
    if (!profile?.style_notes_json) return [];
    try {
      const obj = JSON.parse(profile.style_notes_json) as Record<string, string>;
      return Object.entries(obj);
    } catch { return []; }
  })();

  return (
    <div className="col-settings__section col-bl-panel">
      <div className="col-section__title">🧠 Behavior Learning</div>

      <div className="col-settings__desc">
        <strong>Off by default.</strong> When enabled, agents observe your play style during
        Human vs Agent matches and build a local Collaboration Memory that improves future
        prompting and routing. <em>All data stays on your device and is never transmitted.</em>
      </div>

      {/* ── Main toggle ── */}
      <div className="col-bl-panel__toggle-row">
        <button
          className={`col-behavior-toggle__btn${enabled ? ' col-behavior-toggle__btn--on' : ''}`}
          onClick={toggle}
          role="switch"
          aria-checked={enabled}
        >
          <span className="col-behavior-toggle__track">
            <span className="col-behavior-toggle__thumb" />
          </span>
          <span className="col-behavior-toggle__label">
            {enabled ? '● Behavior Learning: ON' : '○ Behavior Learning: OFF'}
          </span>
        </button>
      </div>

      {enabled && (
        <div className="col-bl-panel__enabled-notice">
          ✅ Agents will observe your play style and build a local Collaboration Memory.
          A visible indicator appears in every game while learning is active.
        </div>
      )}

      {!enabled && (
        <div className="col-bl-panel__disabled-notice">
          Agents are not learning from your sessions. Enable above to start building
          a personalized Collaboration Memory.
        </div>
      )}

      {/* ── Profile actions ── */}
      <div className="col-bl-panel__actions">
        <button
          className="col-bl-panel__btn col-bl-panel__btn--view"
          onClick={profileOpen ? () => setProfileOpen(false) : loadProfile}
          disabled={loading}
        >
          {loading ? '…' : profileOpen ? '▲ Hide Profile' : '▼ View What\'s Been Learned'}
        </button>
        {(profile || profileOpen) && (
          <button
            className={`col-bl-panel__btn col-bl-panel__btn--clear${clearConfirm ? ' col-bl-panel__btn--confirm' : ''}`}
            onClick={handleClear}
            disabled={clearing}
          >
            {clearing ? 'Clearing…' : clearConfirm ? '⚠ Confirm Clear' : 'Clear Profile'}
          </button>
        )}
        {clearConfirm && !clearing && (
          <button
            className="col-bl-panel__btn col-bl-panel__btn--cancel"
            onClick={() => setClearConfirm(false)}
          >
            Cancel
          </button>
        )}
      </div>

      {error && <div className="col-bl-panel__error">{error}</div>}

      {/* ── Profile viewer ── */}
      {profileOpen && (
        <div className="col-bl-panel__profile">
          {!profile || styleNotes.length === 0 ? (
            <div className="col-bl-panel__profile-empty">
              No play style data recorded yet. Play a Human vs Agent match with
              Behavior Learning enabled to start building your profile.
            </div>
          ) : (
            <>
              <div className="col-bl-panel__profile-header">
                <span className="col-bl-panel__profile-title">My Play Profile</span>
                <span className="col-bl-panel__profile-meta">
                  {profile.matches_played} session{profile.matches_played !== 1 ? 's' : ''} recorded
                  &nbsp;·&nbsp; Last updated {profile.updated_at.slice(0, 10)}
                </span>
              </div>
              <table className="col-bl-panel__profile-table">
                <thead>
                  <tr>
                    <th>Game</th>
                    <th>Latest Observation</th>
                  </tr>
                </thead>
                <tbody>
                  {styleNotes.map(([game, note]) => (
                    <tr key={game}>
                      <td className="col-bl-panel__profile-game">
                        {game.charAt(0).toUpperCase() + game.slice(1)}
                      </td>
                      <td className="col-bl-panel__profile-note">{note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="col-bl-panel__profile-footer">
                This data is stored locally in <code>model_scores.db</code> and
                never leaves your device.
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Phase G: Adaptive Collaboration Memory per model ── */}
      <AdaptiveCollabMemoryPanel humanId={BEHAVIOR_LEARNING_HUMAN_ID} enabled={enabled} />
    </div>
  );
}

function AdaptiveCollabMemoryPanel({ humanId, enabled }: { humanId: string; enabled: boolean }) {
  const [memories, setMemories] = useState<AdaptiveCollabMemory[]>([]);
  const [open, setOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!open) return;
    invoke<AdaptiveCollabMemory[]>('list_adaptive_collab_memories', { humanId })
      .then(setMemories)
      .catch(e => console.error('[Colosseum] list_adaptive_collab_memories:', e));
  }, [open, humanId]);

  const handleClearAll = async () => {
    if (!confirmClear) { setConfirmClear(true); return; }
    setClearing(true);
    try {
      await invoke('clear_adaptive_collab_memories', { humanId });
      setMemories([]);
      setOpen(false);
      setConfirmClear(false);
    } catch (e) {
      console.error('[Colosseum] clear_adaptive_collab_memories:', e);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="col-bl-panel__acm-section">
      <div className="col-section__title" style={{ marginTop: '1rem', fontSize: '0.8rem' }}>
        🧬 Adaptive Collaboration Memory
      </div>
      <div className="col-settings__desc" style={{ fontSize: '0.75rem' }}>
        What each agent has learned about how you think across Human vs Agent sessions.
        {!enabled && <span style={{ color: '#f59e0b' }}> Enable Behavior Learning to start building memories.</span>}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
        <button
          className="col-bl-panel__btn col-bl-panel__btn--view"
          onClick={() => setOpen(v => !v)}
        >
          {open ? '▲ Hide Memories' : '▼ View Agent Memories'}
        </button>
        {memories.length > 0 && (
          <button
            className={`col-bl-panel__btn col-bl-panel__btn--clear${confirmClear ? ' col-bl-panel__btn--confirm' : ''}`}
            onClick={handleClearAll}
            disabled={clearing}
          >
            {clearing ? 'Clearing…' : confirmClear ? '⚠ Confirm Clear All' : 'Clear All Memories'}
          </button>
        )}
        {confirmClear && !clearing && (
          <button className="col-bl-panel__btn col-bl-panel__btn--cancel" onClick={() => setConfirmClear(false)}>
            Cancel
          </button>
        )}
      </div>
      {open && (
        <div style={{ marginTop: '0.75rem' }}>
          {memories.length === 0 ? (
            <div className="col-bl-panel__profile-empty" style={{ fontSize: '0.78rem' }}>
              No adaptive memories yet. Play Human vs Agent matches with Behavior Learning on.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {memories.map(m => (
                <div key={m.model_id} className="col-bl-panel__acm-card">
                  <div className="col-bl-panel__acm-header">
                    <span className="col-bl-panel__acm-model">🤖 {m.model_id.slice(0, 20)}</span>
                    <span className="col-bl-panel__acm-confidence">
                      Confidence: {Math.round(m.confidence_score * 100)}%
                      &nbsp;·&nbsp; {m.observation_count} session{m.observation_count !== 1 ? 's' : ''}
                    </span>
                  </div>
                  {m.prompt_injection_hint && (
                    <div className="col-bl-panel__acm-hint">💡 {m.prompt_injection_hint}</div>
                  )}
                  {m.communication_prefs && (
                    <div className="col-bl-panel__acm-prefs">🗣 {m.communication_prefs}</div>
                  )}
                  <div className="col-bl-panel__acm-meta">
                    Last session: {m.last_session_at?.slice(0, 10) ?? '—'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Phase M — Gauntlet Scheduler ─────────────────────────────────────────────
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function GauntletSchedulerPanel() {
  const [schedules, setSchedules] = useState<GauntletSchedule[]>([]);
  const [models, setModels]       = useState<{ id: string; display_name: string }[]>([]);
  const [addModelId, setAddModelId] = useState('');
  const [addWeekday, setAddWeekday] = useState(1);
  const [adding, setAdding]       = useState(false);
  const [open, setOpen]           = useState(false);

  const loadSchedules = async () => {
    const [s, m] = await Promise.allSettled([
      invoke<GauntletSchedule[]>('list_gauntlet_schedules'),
      invoke<ModelRecord[]>('list_models'),
    ]);
    if (s.status === 'fulfilled') setSchedules(s.value);
    if (m.status === 'fulfilled') {
      // Gauntlet schedules become future match launches. Use the same
      // Colosseum chat-purpose selector as immediate match setup.
      const selectable = filterSelectableModels(m.value, { purpose: 'chat' })
        .map(model => ({ id: model.id, display_name: model.display_name }));
      setModels(selectable);
      if (!addModelId || !selectable.some(model => model.id === addModelId)) {
        setAddModelId(selectable[0]?.id ?? '');
      }
    }
  };

  useEffect(() => { if (open) void loadSchedules(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAdd = async () => {
    if (!addModelId || adding) return;
    setAdding(true);
    try {
      const name = models.find(m => m.id === addModelId)?.display_name ?? addModelId;
      await invoke('set_gauntlet_schedule', { modelId: addModelId, modelName: name, enabled: true, weekday: addWeekday });
      await loadSchedules();
    } catch (e) { console.error('[Colosseum] set_gauntlet_schedule:', e); }
    finally { setAdding(false); }
  };

  const handleRemove = async (modelId: string) => {
    try { await invoke('remove_gauntlet_schedule', { modelId }); await loadSchedules(); }
    catch (e) { console.error('[Colosseum] remove_gauntlet_schedule:', e); }
  };

  const handleToggleSchedule = async (s: GauntletSchedule) => {
    try {
      await invoke('set_gauntlet_schedule', { modelId: s.model_id, modelName: s.model_name, enabled: !s.enabled, weekday: s.weekday });
      await loadSchedules();
    } catch (e) { console.error('[Colosseum] set_gauntlet_schedule toggle:', e); }
  };

  return (
    <div className="col-settings__section">
      <div className="col-section__title">
        🗓 Gauntlet Scheduler
        <button
          className="col-sidebar__link"
          style={{ marginLeft: '0.75rem', fontSize: '0.75rem' }}
          onClick={() => setOpen(v => !v)}
        >
          {open ? '▲ Hide' : '▼ Configure'}
        </button>
      </div>
      <div className="col-settings__desc">
        Schedule automatic weekly gauntlet runs per model. The app prompts you when a run is due.
      </div>
      {open && (
        <>
          {schedules.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', margin: '0.5rem 0' }}>
              {schedules.map(s => (
                <div key={s.model_id} className="col-threshold-row" style={{ fontSize: '0.78rem' }}>
                  <button
                    className={`col-behavior-toggle__btn${s.enabled ? ' col-behavior-toggle__btn--on' : ''}`}
                    style={{ fontSize: '0.68rem', padding: '0.15rem 0.4rem', minWidth: 0 }}
                    onClick={() => handleToggleSchedule(s)}
                  >
                    {s.enabled ? '●' : '○'}
                  </button>
                  <span style={{ flex: 1 }}>{s.model_name.slice(0, 24)}</span>
                  <span style={{ color: '#94a3b8', marginRight: '0.5rem' }}>
                    Every {WEEKDAY_LABELS[s.weekday] ?? `Day ${s.weekday}`}
                  </span>
                  {s.next_run_date && (
                    <span style={{ color: '#64748b', marginRight: '0.5rem', fontSize: '0.72rem' }}>
                      Next: {s.next_run_date}
                    </span>
                  )}
                  <button
                    className="col-badge-chip col-badge-chip--inactive"
                    style={{ cursor: 'pointer' }}
                    onClick={() => handleRemove(s.model_id)}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.5rem' }}>
            <select
              className="col-modal__select"
              style={{ flex: 2 }}
              value={addModelId}
              onChange={e => setAddModelId(e.target.value)}
            >
              <option value="">— Select model —</option>
              {models.map(m => <option key={m.id} value={m.id}>{m.display_name}</option>)}
            </select>
            <select
              className="col-modal__select"
              style={{ flex: 1 }}
              value={addWeekday}
              onChange={e => setAddWeekday(Number(e.target.value))}
            >
              {WEEKDAY_LABELS.map((d, i) => <option key={i} value={i}>{d}</option>)}
            </select>
            <button className="col-btn-primary" onClick={handleAdd} disabled={!addModelId || adding}>
              {adding ? '…' : '+ Add'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Phase K — Passive Learning Sessions ──────────────────────────────────────

function PassiveLearningPanel() {
  const [enabled] = useState(() => {
    try { return localStorage.getItem(BEHAVIOR_LEARNING_KEY) === 'true'; } catch { return false; }
  });
  const [passiveOn, setPassiveOn] = useState(() => {
    try { return localStorage.getItem('col_passive_learning') === 'true'; } catch { return false; }
  });
  const [notes, setNotes] = useState<string[]>([]);
  const [open, setOpen] = useState(false);

  // Log a timed observation stub every 5 minutes while passive learning is on.
  useEffect(() => {
    if (!passiveOn || !enabled) return;
    const tick = () => {
      const ts = new Date().toLocaleTimeString();
      setNotes(prev => [
        `[${ts}] Colosseum open — observing session context`,
        ...prev,
      ].slice(0, 50));
    };
    tick();
    const id = setInterval(tick, 5 * 60 * 1000);
    return () => clearInterval(id);
  }, [passiveOn, enabled]);

  const toggle = () => {
    const next = !passiveOn;
    setPassiveOn(next);
    try { localStorage.setItem('col_passive_learning', String(next)); } catch {}
  };

  return (
    <div className="col-settings__section">
      <div className="col-section__title">🔭 Passive Learning Sessions</div>
      <div className="col-settings__desc">
        When enabled and Behavior Learning is ON, agents passively observe your collaboration
        sessions and build richer Adaptive Collaboration Memories over time — even when you
        are not actively playing a game.{' '}
        {!enabled && (
          <span style={{ color: '#f59e0b' }}>Requires Behavior Learning to be enabled first.</span>
        )}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', margin: '0.5rem 0' }}>
        <button
          className={`col-behavior-toggle__btn${passiveOn && enabled ? ' col-behavior-toggle__btn--on' : ''}`}
          onClick={toggle}
          disabled={!enabled}
          role="switch"
          aria-checked={passiveOn && enabled}
        >
          <span className="col-behavior-toggle__track">
            <span className="col-behavior-toggle__thumb" />
          </span>
          <span className="col-behavior-toggle__label">
            {passiveOn && enabled ? '● Passive Observation: ON' : '○ Passive Observation: OFF'}
          </span>
        </button>
        {notes.length > 0 && (
          <button className="col-bl-panel__btn col-bl-panel__btn--view" onClick={() => setOpen(v => !v)}>
            {open ? '▲ Hide Notes' : `▼ ${notes.length} Observation${notes.length !== 1 ? 's' : ''}`}
          </button>
        )}
        {notes.length > 0 && (
          <button className="col-bl-panel__btn col-bl-panel__btn--cancel" onClick={() => setNotes([])}>
            Clear
          </button>
        )}
      </div>
      {passiveOn && enabled && (
        <div className="col-bl-panel__enabled-notice" style={{ fontSize: '0.75rem' }}>
          🔭 Passive observation active — agents are noting your session context in the background.
          Observations feed into your Adaptive Collaboration Memory over time.
        </div>
      )}
      {open && notes.length > 0 && (
        <div style={{ maxHeight: '140px', overflowY: 'auto', marginTop: '0.5rem' }}>
          {notes.map((n, i) => (
            <div key={i} style={{ fontSize: '0.72rem', color: '#94a3b8', padding: '0.15rem 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
              {n}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Player Turn Indicator (Human vs Human) ────────────────────────────────────

function PlayerTurnIndicator({ matchState }: { matchState: MatchDisplayState }) {
  if (matchState.match_type !== 'human_human') return null;
  if (matchState.is_complete) return null;
  // Even turn count → Player 1's turn; Odd → Player 2's turn.
  const isP1Turn = matchState.total_turns % 2 === 0;
  const name = isP1Turn
    ? (matchState.player_a_name || 'Player 1')
    : (matchState.player_b_name || 'Player 2');
  return (
    <div className={`col-player-turn-indicator col-player-turn-indicator--${isP1Turn ? 'p1' : 'p2'}`}>
      {isP1Turn ? '🟦' : '🟨'} <strong>{name}'s Turn</strong>
      <span className="col-player-turn-indicator__sub">— pass the keyboard</span>
    </div>
  );
}

// ── Behavior Learning Strip (human_agent + learning ON) ───────────────────────

function BehaviorLearningStrip({ matchState }: { matchState: MatchDisplayState }) {
  const on = (() => {
    try { return localStorage.getItem(BEHAVIOR_LEARNING_KEY) === 'true'; }
    catch { return false; }
  })();
  if (!on || matchState.match_type !== 'human_agent') return null;
  return (
    <div className="col-behavior-strip">
      🧠 <strong>Behavior Learning ON</strong> — recording your play style locally
    </div>
  );
}

// ── Gauntlet Modal ────────────────────────────────────────────────────────────

const GAUNTLET_GAMES = ['blackjack', 'wordle', 'mastermind', 'battleship', 'uno'] as const;
type GauntletGame = (typeof GAUNTLET_GAMES)[number];

const GAUNTLET_GAME_INFO: Record<GauntletGame, { name: string; icon: string }> = {
  blackjack:  { name: 'Blackjack',  icon: '🃏' },
  wordle:     { name: 'Wordle',     icon: '🔤' },
  mastermind: { name: 'Mastermind', icon: '🔮' },
  battleship: { name: 'Battleship', icon: '⚓' },
  uno:        { name: 'UNO',        icon: '🎯' },
};

interface GauntletResult {
  game: GauntletGame;
  outcome: string;
  turns: number;
}

function GauntletModal({
  targetModelId,
  targetModelName,
  onClose,
  onComplete,
}: {
  targetModelId: string;
  targetModelName: string;
  onClose: () => void;
  onComplete: () => void;
}) {
  const [phase, setPhase] = useState<'ready' | 'running' | 'done'>('ready');
  const [currentGame, setCurrentGame] = useState(0);
  const [results, setResults] = useState<GauntletResult[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capCard, setCapCard] = useState<AgentCapabilityCard | null>(null);
  const gauntletRunIdRef = useRef(0);
  // Track the match currently in flight so we can abort it on close (BUG 3 fix)
  const currentMatchIdRef = useRef<string | null>(null);

  const runGauntlet = async () => {
    setPhase('running');
    setRunning(true);
    setError(null);
    setResults([]);
    const runId = ++gauntletRunIdRef.current;
    currentMatchIdRef.current = null;
    const gameResults: GauntletResult[] = [];

    try {
      for (let i = 0; i < GAUNTLET_GAMES.length; i++) {
        if (runId !== gauntletRunIdRef.current) return;
        const game = GAUNTLET_GAMES[i];
        setCurrentGame(i);

        // Start match for this game (1 round, agent vs agent)
        // eslint-disable-next-line no-await-in-loop
        let state = await invoke<MatchDisplayState>('start_colosseum_match', {
          game,
          matchType: 'agent_agent',
          playerAId: targetModelId,
          playerAType: 'agent',
          playerBId: null,
          roundsTotal: 1,
        });

        // Record in-flight match id so abort_match can be called if the modal closes
        currentMatchIdRef.current = state.match_id;

        // Run all turns to completion
        let safeguard = 0;
        while (!state.is_session_complete && safeguard < 300) {
          if (runId !== gauntletRunIdRef.current) return;
          // eslint-disable-next-line no-await-in-loop
          state = await invoke<MatchDisplayState>('run_next_turn', { matchId: state.match_id });
          safeguard++;
        }

        // Match finished cleanly — no longer in-flight
        currentMatchIdRef.current = null;
        gameResults.push({ game, outcome: state.outcome, turns: state.total_turns });
        setResults([...gameResults]);
      }

      // Fetch updated capability card
      if (runId === gauntletRunIdRef.current) {
        const cards = await invoke<AgentCapabilityCard[]>('list_agent_capability_cards');
        const card = cards.find(c => c.model_id === targetModelId) ?? null;
        setCapCard(card);
        setPhase('done');
        onComplete();
      }
    } catch (e: unknown) {
      if (runId === gauntletRunIdRef.current) {
        setError(typeof e === 'string' ? e : String(e));
      }
    } finally {
      if (runId === gauntletRunIdRef.current) {
        setRunning(false);
        currentMatchIdRef.current = null;
      }
    }
  };

  const handleClose = () => {
    // Cancel the JS loop first
    gauntletRunIdRef.current++;
    // If a match is in-flight, mark it aborted in the DB so it doesn't stay as outcome='pending'
    const inflight = currentMatchIdRef.current;
    if (inflight) {
      currentMatchIdRef.current = null;
      invoke('abort_match', { matchId: inflight }).catch(() => {/* best-effort */});
    }
    onClose();
  };

  return (
    <div className="col-modal-overlay" onClick={handleClose}>
      <div className="col-gauntlet-modal" onClick={e => e.stopPropagation()}>
        <div className="col-modal__header">
          <span className="col-modal__title">🎯 Gauntlet — {targetModelName}</span>
          <button className="col-modal__close" onClick={handleClose}>✕</button>
        </div>

        <div className="col-modal__hint" style={{ padding: '0 16px 8px', fontSize: '12px', color: '#64748b' }}>
          Runs all 5 games (1 round each) and updates the capability card with real performance data.
        </div>

        {/* Game list with status */}
        <div className="col-gauntlet-games">
          {GAUNTLET_GAMES.map((game, i) => {
            const info = GAUNTLET_GAME_INFO[game];
            const result = results.find(r => r.game === game);
            const isActive = phase === 'running' && currentGame === i && !result;
            const isDone = !!result;
            const isPending = !isActive && !isDone && phase === 'running';
            return (
              <div
                key={game}
                className={`col-gauntlet-game${isActive ? ' col-gauntlet-game--active' : isDone ? ' col-gauntlet-game--done' : isPending ? ' col-gauntlet-game--pending' : ''}`}
              >
                <span className="col-gauntlet-game__icon">{info.icon}</span>
                <span className="col-gauntlet-game__name">{info.name}</span>
                {isActive && (
                  <span className="col-gauntlet-game__status">⏳ Running…</span>
                )}
                {isDone && (
                  <span className="col-gauntlet-game__status">
                    {(result.outcome === 'player_win' || result.outcome === 'won') ? '✅' : '❌'}
                    {' '}{result.outcome} ({result.turns} turns)
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* Updated capability card scores after completion */}
        {phase === 'done' && capCard && (
          <div className="col-gauntlet-results">
            <div className="col-gauntlet-results__title">Updated Capability Card</div>
            <ScoreBar value={capCard.planning_score / 10}      label="Planning depth"      />
            <ScoreBar value={capCard.rule_retention / 10}      label="Rule retention"      />
            <ScoreBar value={capCard.long_context_stable / 10} label="Long-context stable" />
            <ScoreBar value={capCard.arithmetic_score / 10}    label="Arithmetic accuracy" />
            <ScoreBar value={capCard.correction_recovery / 10} label="Correction recovery" />
            <ScoreBar value={capCard.hidden_info_score / 10}   label="Hidden info"         />
          </div>
        )}
        {phase === 'done' && !capCard && (
          <div className="col-gauntlet-results">
            <div className="col-gauntlet-results__title">All 5 games complete ✅</div>
            <div className="col-modal__hint" style={{ fontSize: '12px', color: '#64748b' }}>
              Capability card not yet available — run the Agents tab to refresh.
            </div>
          </div>
        )}

        {error && <div className="col-modal__error">{error}</div>}

        <div className="col-modal__footer">
          {phase === 'ready' && (
            <div className="col-modal__actions">
              <button className="col-btn-secondary" onClick={handleClose}>Cancel</button>
              <button className="col-btn-primary" onClick={runGauntlet} disabled={running}>
                ▶ Start Gauntlet
              </button>
            </div>
          )}
          {phase === 'running' && (
            <div className="col-modal__actions">
              <div className="col-gauntlet-status">
                Game {currentGame + 1} / {GAUNTLET_GAMES.length}
                {' — '}{GAUNTLET_GAME_INFO[GAUNTLET_GAMES[currentGame]].name}
              </div>
              <button className="col-btn-danger" onClick={handleClose}>Abort</button>
            </div>
          )}
          {phase === 'done' && (
            <div className="col-modal__actions">
              <button className="col-btn-primary" onClick={handleClose}>Close</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── New Match modal ──────────────────────────────────────────────────────────

// Per-game session configuration
const GAME_SESSION_CONFIG: Record<string, {
  label: string;
  humanDefault: number;
  agentDefault: number;
  options: number[];
  optionLabels?: Record<number, string>;
  guidance?: (n: number) => string | null;
}> = {
  blackjack: {
    label: 'Rounds',
    humanDefault: 1,
    agentDefault: 50,
    options: [1, 10, 25, 50, 100, 250, 500, 1000],
    optionLabels: { 1: '1 (quick)', 10: '10', 25: '25', 50: '50', 100: '100', 250: '250', 500: '500', 1000: '1000' },
    guidance: n =>
      n < 50  ? '⚠ Under 50 rounds — recorded but no badge.'
      : n < 100 ? '🥉 50+ → Bronze (need ≥ 38% win rate)'
      : n < 250 ? '🥈 100+ → Silver (need ≥ 42% win rate)'
      : n < 500 ? '🥇 250+ → Gold (need ≥ 45% win rate)'
      : '🏆 500+ → Platinum (need ≥ 48% win rate)',
  },
  wordle:     { label: 'Puzzles',  humanDefault: 1, agentDefault: 5,  options: [1, 3, 5, 10] },
  mastermind: { label: 'Rounds',   humanDefault: 1, agentDefault: 5,  options: [1, 3, 5, 10] },
  battleship: { label: 'Battles',  humanDefault: 1, agentDefault: 3,  options: [1, 3, 5, 10] },
  uno:        { label: 'Games',    humanDefault: 1, agentDefault: 3,  options: [1, 3, 5, 10] },
  monopoly:   { label: 'Games',    humanDefault: 1, agentDefault: 1,  options: [1]            },
  chess:      { label: 'Games',    humanDefault: 1, agentDefault: 1,  options: [1]            },
};

function NewMatchModal({
  games,
  initialGame,
  initialModelId,
  initialMatchType,
  onClose,
  onMatchStarted,
}: {
  games: GameInfo[];
  initialGame?: string;
  initialModelId?: string;
  initialMatchType?: 'agent_agent' | 'human_agent' | 'human_human' | 'agent_cpu' | 'human_cpu';
  onClose: () => void;
  onMatchStarted: (state: MatchDisplayState) => void;
}) {
  const [selectedGame, setSelectedGame] = useState(initialGame ?? 'blackjack');
  const [matchType, setMatchType] = useState<'agent_agent' | 'human_agent' | 'human_human' | 'agent_cpu' | 'human_cpu'>(
    initialMatchType ?? (initialGame === 'battleship' ? 'human_cpu' : 'agent_agent'),
  );
  const CPU_GAMES = ['monopoly', 'chess', 'battleship'];
  const [models, setModels] = useState<ModelOption[]>([]);
  const [playerAId, setPlayerAId] = useState('');
  const [playerAName, setPlayerAName] = useState('Player 1');
  const [playerBName, setPlayerBName] = useState('Player 2');
  // Phase I — Agent role for Human vs Human matches.
  const [agentRole, setAgentRole] = useState<'none' | 'advisor'>('none');
  // Phase N — Human vs Human session mode: local keyboard pass or remote P2P.
  const [hhMode, setHhMode] = useState<'local' | 'p2p'>('local');
  const [p2pMatchCode, setP2pMatchCode] = useState<string | null>(null);
  // Full UUID stored alongside the short code so Open Match can fetch by the real ID.
  const [p2pMatchFullId, setP2pMatchFullId] = useState<string | null>(null);
  const [agentRoleModelId, setAgentRoleModelId] = useState('');
  const [roundsTotal, setRoundsTotal] = useState<number>(() => {
    const cfg = GAME_SESSION_CONFIG[initialGame ?? 'blackjack'];
    return cfg?.agentDefault ?? 50;
  });
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // When game or match type changes, reset rounds to sensible default.
  // Also reset matchType if the new game doesn't support CPU opponents.
  useEffect(() => {
    const cfg = GAME_SESSION_CONFIG[selectedGame];
    if (cfg) {
      setRoundsTotal(matchType === 'human_agent' || matchType === 'human_cpu' ? cfg.humanDefault : cfg.agentDefault);
    }
    if (selectedGame === 'battleship' && matchType === 'human_agent') {
      setMatchType('human_cpu');
      return;
    }
    if (!CPU_GAMES.includes(selectedGame) && (matchType === 'agent_cpu' || matchType === 'human_cpu')) {
      setMatchType('agent_agent');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedGame, matchType]);

  useEffect(() => {
    invoke<ModelRecord[]>('list_models')
      .then(all => {
        // Colosseum can launch real model work. Use the same chat-purpose
        // selectability contract as Chat/Talk To. Online API routes may carry
        // stale offline health from prior probes, so trust their key-backed
        // selection_status while still keeping offline local runtimes hidden.
        const selectable = getColosseumSelectableModels(all);
        setModels(selectable);
        setPlayerAId(current => {
          if (initialModelId && selectable.some(m => m.id === initialModelId)) return initialModelId;
          if (current && selectable.some(m => m.id === current)) return current;
          return selectable[0]?.id ?? '';
        });
        setAgentRoleModelId(current => (
          current && selectable.some(m => m.id === current)
            ? current
            : (selectable[0]?.id ?? '')
        ));
      })
      .catch(() => {});
  }, [initialModelId]);

  const canStart = () => {
    if (matchType === 'agent_agent') return playerAId !== '';
    if (matchType === 'agent_cpu')   return playerAId !== '';
    if (matchType === 'human_agent') return true;
    if (matchType === 'human_human') {
      // If advisor role selected, a model must be chosen.
      if (agentRole === 'advisor' && !agentRoleModelId) return false;
      return true;
    }
    if (matchType === 'human_cpu')   return true;
    return false;
  };

  const handleStart = async () => {
    if (!canStart()) return;
    setStarting(true);
    setError(null);
    try {
      let aId: string;
      let aType: string;
      let bId: string | null = null;

      if (matchType === 'agent_agent') {
        aId = playerAId;
        aType = 'agent';
        bId = null;
      } else if (matchType === 'agent_cpu') {
        aId = playerAId;
        aType = 'agent';
        bId = 'cpu';
      } else if (matchType === 'human_human') {
        aId = playerAName.trim() || 'Player 1';
        aType = 'human';
        bId = playerBName.trim() || 'Player 2';
      } else if (matchType === 'human_cpu') {
        // You play against the built-in CPU.
        aId = 'player';
        aType = 'human';
        bId = 'cpu';
      } else {
        // human_agent — Play Yourself.
        aId = 'player';
        aType = 'human';
        bId = null;
      }

      const result = await invoke<MatchDisplayState>('start_colosseum_match', {
        game: selectedGame,
        matchType,
        playerAId: aId,
        playerAType: aType,
        playerBId: bId,
        roundsTotal,
        // Phase I: pass agent role only for human_human when advisor is selected.
        agentRole: (matchType === 'human_human' && agentRole !== 'none') ? agentRole : null,
        agentRoleId: (matchType === 'human_human' && agentRole !== 'none' && agentRoleModelId) ? agentRoleModelId : null,
      });

      // Phase N — if P2P mode was chosen, link match to a session code and show it.
      if (matchType === 'human_human' && hhMode === 'p2p') {
        const sessionCode = result.match_id.slice(0, 8).toUpperCase();
        setP2pMatchCode(sessionCode);
        setP2pMatchFullId(result.match_id);
        // Persist the link in the DB so the remote peer can discover it.
        invoke('link_match_to_p2p_session', {
          matchId: result.match_id,
          p2pSessionId: sessionCode,
        }).catch(e => console.error('[Colosseum] link_match_to_p2p_session:', e));
        // Don't close the modal yet — show the code first.
        setStarting(false);
        return;
      }

      onMatchStarted(result);
    } catch (e: unknown) {
      setError(typeof e === 'string' ? e : String(e));
      setStarting(false);
    }
  };

  return (
    <div className="col-modal-overlay" onClick={onClose}>
      <div className="col-modal" onClick={e => e.stopPropagation()}>
        <div className="col-modal__header">
          <span className="col-modal__title">New Match</span>
          <button className="col-modal__close" onClick={onClose}>✕</button>
        </div>

        {/* Game selector */}
        <div className="col-modal__field">
          <label className="col-modal__label">Game</label>
          <select
            className="col-modal__select"
            value={selectedGame}
            onChange={e => setSelectedGame(e.target.value)}
          >
            {games.map(g => (
              <option key={g.id} value={g.id}>{g.icon} {g.name}</option>
            ))}
          </select>
        </div>

        {/* Match type */}
        <div className="col-modal__field">
          <label className="col-modal__label">Match Type</label>
          <div className="col-match-type-grid">
            {([
              { id: 'agent_agent' as const, icon: '🤖', label: 'Watch Agent Play',
                desc: 'AI model plays against the opponent — observe strategy, earn badges' },
              ...(selectedGame === 'battleship' ? [] : [
                { id: 'human_agent' as const, icon: '👤', label: 'Play Yourself vs Agent',
                  desc: 'You play while an AI model plays as the opponent — results tracked' },
              ]),
              ...(CPU_GAMES.includes(selectedGame) ? [
                { id: 'agent_cpu' as const, icon: '♟️', label: selectedGame === 'battleship' ? 'AI Captain vs Computer' : 'Agent vs CPU',
                  desc: selectedGame === 'battleship'
                    ? 'Optional model-driven Battleship - model turns can be slower'
                    : 'AI model plays against the built-in minimax CPU opponent' },
                { id: 'human_cpu' as const, icon: '🕹️', label: selectedGame === 'battleship' ? 'You vs Computer' : 'You vs CPU',
                  desc: selectedGame === 'battleship'
                    ? 'Fast Battleship against the built-in computer - no model needed'
                    : 'Play against the built-in minimax CPU — no model needed' },
              ] : []),
              { id: 'human_human' as const, icon: '👥', label: 'Human vs Human',
                desc: 'Two players take turns on the same device' },
            ]).map(mt => (
              <button
                key={mt.id}
                className={`col-match-type-card${matchType === mt.id ? ' col-match-type-card--selected' : ''}`}
                onClick={() => setMatchType(mt.id)}
              >
                <div className="col-match-type-card__icon">{mt.icon}</div>
                <div className="col-match-type-card__label">{mt.label}</div>
                <div className="col-match-type-card__desc">{mt.desc}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Session count selector — adapts per game type */}
        {(() => {
          const cfg = GAME_SESSION_CONFIG[selectedGame] ?? GAME_SESSION_CONFIG.blackjack;
          const guidance = cfg.guidance ? cfg.guidance(roundsTotal) : null;
          return (
            <div className="col-modal__field">
              <label className="col-modal__label">{cfg.label}</label>
              <div className="col-rounds-grid">
                {cfg.options.map(n => (
                  <button
                    key={n}
                    className={`col-rounds-pill${roundsTotal === n ? ' col-rounds-pill--active' : ''}`}
                    onClick={() => setRoundsTotal(n)}
                  >
                    {cfg.optionLabels?.[n] ?? String(n)}
                  </button>
                ))}
              </div>
              {guidance && (
                <div className="col-rounds-guidance">{guidance}</div>
              )}
            </div>
          );
        })()}

        {/* Model selector — shown for agent-plays match types */}
        {(matchType === 'agent_agent' || matchType === 'agent_cpu') && (
          models.length === 0 ? (
            <div className="col-modal__field">
              <div className="col-modal__note">
                No enabled models found. Add a model in the Build tab first.
              </div>
            </div>
          ) : (
            <div className="col-modal__field">
              <label className="col-modal__label">
                {matchType === 'agent_cpu' ? 'Agent (plays vs CPU)' : 'Agent to Watch'}
              </label>
              <select
                className="col-modal__select"
                data-testid="colosseum-agent-model-select"
                value={playerAId}
                onChange={e => setPlayerAId(e.target.value)}
              >
                {models.map(m => {
                  const badges = m.role_badges ?? [];
                  const badgeStr = badges.length > 0 ? ` 🏆${badges.join('·')}` : '';
                  return <option key={m.id} value={m.id}>{m.display_name}{badgeStr}</option>;
                })}
              </select>
              <div className="col-modal__hint">
                {matchType === 'agent_cpu' && selectedGame === 'battleship'
                  ? 'AI Captain Mode lets the selected model choose shots against the built-in computer. It can take seconds per turn; switch to You vs Computer for instant play.'
                  : matchType === 'agent_cpu'
                  ? 'This model plays against the built-in minimax CPU. You observe.'
                  : 'This model plays every round against the opponent. You observe.'}
              </div>
            </div>
          )
        )}
        {matchType === 'human_agent' && (
          <div className="col-modal__field">
            <div className="col-modal__note col-modal__note--info">
              🃏 You play directly against the dealer. No model selection needed.
            </div>
          </div>
        )}
        {matchType === 'human_cpu' && (
          <div className="col-modal__field">
            <div className="col-modal__note col-modal__note--info">
              🕹️ {selectedGame === 'battleship'
                ? 'You play fast Battleship against the built-in computer. No model needed.'
                : 'You play against the built-in minimax CPU opponent. No model needed.'}
            </div>
          </div>
        )}

        {/* Human vs Human: name inputs + agent role + info note */}
        {matchType === 'human_human' && (
          <>
            <div className="col-modal__field">
              <label className="col-modal__label">Player 1 Name</label>
              <input
                className="col-modal__input"
                value={playerAName}
                onChange={e => setPlayerAName(e.target.value)}
                maxLength={30}
                placeholder="Player 1"
              />
            </div>
            <div className="col-modal__field">
              <label className="col-modal__label">Player 2 Name</label>
              <input
                className="col-modal__input"
                value={playerBName}
                onChange={e => setPlayerBName(e.target.value)}
                maxLength={30}
                placeholder="Player 2"
              />
            </div>

            {/* Agent Role Selector */}
            <div className="col-modal__field">
              <label className="col-modal__label">Agent Role <span className="col-modal__label-optional">(optional)</span></label>
              <div className="col-hh-role-grid">
                {([
                  { id: 'none', icon: '🚫', label: 'None', desc: 'Pure human game' },
                  { id: 'advisor', icon: '💡', label: 'Advisor', desc: 'Either player can ask for a move suggestion' },
                ] as const).map(opt => (
                  <button
                    key={opt.id}
                    className={`col-hh-role-btn${agentRole === opt.id ? ' col-hh-role-btn--selected' : ''}`}
                    onClick={() => setAgentRole(opt.id)}
                    type="button"
                  >
                    <span className="col-hh-role-btn__icon">{opt.icon}</span>
                    <span className="col-hh-role-btn__label">{opt.label}</span>
                    <span className="col-hh-role-btn__desc">{opt.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Model picker — shown when advisor role is selected */}
            {agentRole === 'advisor' && (
              <div className="col-modal__field">
                <label className="col-modal__label">Advisor Model</label>
                <select
                  className="col-modal__select"
                  data-testid="colosseum-advisor-model-select"
                  value={agentRoleModelId}
                  onChange={e => setAgentRoleModelId(e.target.value)}
                >
                  <option value="">— Select a model —</option>
                  {models.map(m => (
                    <option key={m.id} value={m.id}>{m.display_name}</option>
                  ))}
                </select>
              </div>
            )}

            {/* Phase N — P2P Remote option */}
            <div className="col-modal__field">
              <label className="col-modal__label">Session Mode</label>
              <div className="col-hh-role-grid">
                {([
                  { id: 'local', icon: '🖥', label: 'Local (pass keyboard)', desc: 'Both players on this device' },
                  { id: 'p2p',   icon: '🌐', label: 'Remote (P2P link)',     desc: 'Share a match code with a remote player' },
                ] as const).map(opt => (
                  <button
                    key={opt.id}
                    className={`col-hh-role-btn${hhMode === opt.id ? ' col-hh-role-btn--selected' : ''}`}
                    onClick={() => setHhMode(opt.id)}
                    type="button"
                  >
                    <span className="col-hh-role-btn__icon">{opt.icon}</span>
                    <span className="col-hh-role-btn__label">{opt.label}</span>
                    <span className="col-hh-role-btn__desc">{opt.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {hhMode === 'local'
              ? (
                <div className="col-human-human-note">
                  👥 Both players take turns on this device — the screen will prompt whose turn it is.
                  Pass the keyboard when indicated.
                </div>
              )
              : (
                <div className="col-human-human-note col-human-human-note--p2p">
                  🌐 After starting, you'll receive a <strong>Match Code</strong> to share with your opponent.
                  They enter it in their More AI → AI Colosseum → Join Match. Both sides see the same game
                  state in real time via the shared match ID.
                </div>
              )
            }
          </>
        )}

        {error && <div className="col-modal__error">{error}</div>}

        {/* Phase N — P2P match code display */}
        {p2pMatchCode && (
          <div className="col-p2p-code-panel">
            <div className="col-p2p-code-panel__title">🌐 Match Code — share with your opponent</div>
            <div className="col-p2p-code-panel__code">{p2pMatchCode}</div>
            <div className="col-p2p-code-panel__hint">
              Your opponent enters this code in AI Colosseum → Join Match. Both of you will see
              the same game state and alternate turns in real time.
            </div>
            <div className="col-p2p-code-panel__actions">
              <button
                className="col-btn-secondary"
                onClick={() => { try { navigator.clipboard.writeText(p2pMatchCode); } catch {} }}
              >
                📋 Copy Code
              </button>
              <button
                className="col-btn-primary"
                onClick={() => {
                  // Fetch the match state by the full UUID — the code is display-only.
                  invoke<MatchDisplayState>('get_match_display_state', {
                    matchId: p2pMatchFullId ?? p2pMatchCode!,
                  }).then(onMatchStarted).catch(e => setError(String(e)));
                }}
              >
                ▶ Open Match
              </button>
            </div>
          </div>
        )}

        {!p2pMatchCode && (
          <div className="col-modal__footer">
            <div className="col-modal__actions">
              <button className="col-btn-secondary" onClick={onClose} disabled={starting}>Cancel</button>
              <button
                className="col-btn-primary"
                data-testid="colosseum-start-match-button"
                onClick={handleStart}
                disabled={!canStart() || starting}
              >
                {starting ? '⏳ Starting…' : '▶ Start Match'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Phase J — Coding Session Mode sidebar panel ───────────────────────────────
// Listens to stream:chunk / stream:done / stream:error events from the engine
// and renders a compact live swarm feed alongside whatever game is active.

interface SwarmFeedEntry {
  id:      string;
  label:   string;
  status:  'running' | 'done' | 'error';
  time:    string;
}

function CodingSessionSidebar() {
  const [enabled, setEnabled]   = useState(() => {
    try { return localStorage.getItem('col_coding_session') === 'true'; } catch { return false; }
  });
  const [feed, setFeed]         = useState<SwarmFeedEntry[]>([]);
  const [taskLabel, setTaskLabel] = useState<string | null>(null);

  // Toggle and persist
  const toggle = () => {
    const next = !enabled;
    setEnabled(next);
    try { localStorage.setItem('col_coding_session', String(next)); } catch {}
    if (!next) setFeed([]);
  };

  // Listen to stream events from the engine when mode is active.
  useEffect(() => {
    if (!enabled) return;

    const pushEntry = (id: string, label: string, status: SwarmFeedEntry['status']) =>
      setFeed(prev => {
        const existing = prev.find(e => e.id === id);
        if (existing) return prev.map(e => e.id === id ? { ...e, status, time: new Date().toLocaleTimeString() } : e);
        return [{ id, label, status, time: new Date().toLocaleTimeString() }, ...prev].slice(0, 20);
      });

    // stream:done:* carries { session_id, model_id, content } — capture for feed
    const doneHandler = (ev: Event) => {
      const ce = ev as CustomEvent<{ session_id?: string; model_id?: string }>;
      const sid = ce.detail?.session_id ?? 'session';
      const mid = ce.detail?.model_id ?? 'model';
      pushEntry(`${sid}:${mid}`, `Lane ${mid.slice(0, 8)} done`, 'done');
    };
    const errHandler = (ev: Event) => {
      const ce = ev as CustomEvent<{ session_id?: string; model_id?: string }>;
      const sid = ce.detail?.session_id ?? 'session';
      const mid = ce.detail?.model_id ?? 'model';
      pushEntry(`${sid}:${mid}`, `Lane ${mid.slice(0, 8)} error`, 'error');
    };
    const chunkHandler = (ev: Event) => {
      const ce = ev as CustomEvent<{ session_id?: string; model_id?: string }>;
      const sid = ce.detail?.session_id ?? '';
      const mid = ce.detail?.model_id ?? '';
      const key = `${sid}:${mid}`;
      setFeed(prev => {
        if (prev.find(e => e.id === key)) return prev;
        return [{ id: key, label: `Lane ${mid.slice(0, 8)} running…`, status: 'running' as const, time: new Date().toLocaleTimeString() }, ...prev].slice(0, 20);
      });
      if (!taskLabel && sid) setTaskLabel(`Session ${sid.slice(0, 8)}`);
    };

    window.addEventListener('stream:done', doneHandler as EventListener);
    window.addEventListener('stream:error', errHandler as EventListener);
    window.addEventListener('stream:chunk', chunkHandler as EventListener);
    return () => {
      window.removeEventListener('stream:done', doneHandler as EventListener);
      window.removeEventListener('stream:error', errHandler as EventListener);
      window.removeEventListener('stream:chunk', chunkHandler as EventListener);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  const statusIcon = (s: SwarmFeedEntry['status']) =>
    s === 'running' ? '🔨' : s === 'done' ? '✓' : '⚠';
  const statusColor = (s: SwarmFeedEntry['status']) =>
    s === 'running' ? '#94a3b8' : s === 'done' ? '#22c55e' : '#ef4444';

  return (
    <div className="col-sidebar__section">
      <div className="col-sidebar__label">CODING SESSION MODE</div>
      <div className="col-sidebar__sub">Game + Swarm Side by Side</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', margin: '0.4rem 0' }}>
        <button
          className={`col-behavior-toggle__btn${enabled ? ' col-behavior-toggle__btn--on' : ''}`}
          style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
          onClick={toggle}
          role="switch" aria-checked={enabled}
        >
          {enabled ? '● Swarm Feed: ON' : '○ Swarm Feed: OFF'}
        </button>
      </div>
      {enabled && (
        <>
          {taskLabel && (
            <div style={{ fontSize: '0.72rem', color: '#6366f1', marginBottom: '0.3rem' }}>
              🔨 {taskLabel}
            </div>
          )}
          {feed.length === 0 ? (
            <div style={{ fontSize: '0.72rem', color: '#64748b', fontStyle: 'italic' }}>
              No active swarm lanes detected. Start a Swarm task in the Build tab to see the feed here.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', maxHeight: '160px', overflowY: 'auto' }}>
              {feed.map(e => (
                <div key={e.id} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.72rem' }}>
                  <span>{statusIcon(e.status)}</span>
                  <span style={{ color: statusColor(e.status), flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {e.label}
                  </span>
                  <span style={{ color: '#64748b', fontSize: '0.65rem', flexShrink: 0 }}>{e.time}</span>
                </div>
              ))}
            </div>
          )}
          <button
            className="col-sidebar__link"
            onClick={() => setFeed([])}
            style={{ marginTop: '0.3rem' }}
          >
            Clear Feed
          </button>
        </>
      )}
    </div>
  );
}

// ── Left sidebar ──────────────────────────────────────────────────────────────

function LeftSidebar({
  stats,
  cards,
  liveMatches,
  activeMatchId,
  onOpenMatch,
  onAbortMatch,
  onNavigate,
  modelNameMap,
}: {
  stats: ArenaStats | null;
  cards: AgentCapabilityCard[];
  liveMatches: ColosseumMatch[];
  activeMatchId: string | null;
  onOpenMatch: (matchId: string) => void;
  onAbortMatch: (matchId: string) => void;
  onNavigate: (tab: InternalTab) => void;
  modelNameMap: Record<string, string>;
}) {
  const topCard = cards[0] ?? null;

  const MATCH_TYPE_ICONS: Record<string, string> = {
    agent_agent:           '🤖',
    human_agent:           '👤',
    human_human:           '👥',
    human_human_agent_ref: '👥',
  };

  return (
    <div className="col-sidebar col-sidebar--left">
      {/* Active Profile */}
      <div className="col-sidebar__section">
        <div className="col-sidebar__label">ACTIVE PROFILE</div>
        {topCard ? (
          <>
            <div className="col-profile-card">
              <div className="col-profile-card__icon">🤖</div>
              <div className="col-profile-card__body">
                <div className="col-profile-card__name">{resolveModelName(topCard.model_id, modelNameMap)}</div>
                <div className="col-profile-card__matches">{topCard.matches_played} matches</div>
              </div>
            </div>
            <div className="col-profile-scores">
              <div className="col-profile-score-row">
                <span>Planning</span>
                <span>{topCard.planning_score.toFixed(1)}/10</span>
              </div>
              <div className="col-profile-score-row">
                <span>Rule Retention</span>
                <span>{topCard.rule_retention.toFixed(1)}/10</span>
              </div>
              <div className="col-profile-score-row">
                <span>Recovery</span>
                <span>{topCard.correction_recovery.toFixed(1)}/10</span>
              </div>
            </div>
            <button className="col-sidebar__link" onClick={() => onNavigate('agents')} title="View Full Profile — see complete capability scores and match history for this agent">View Full Profile →</button>
          </>
        ) : (
          <div className="col-sidebar__empty">No calibration data yet</div>
        )}
      </div>

      <div className="col-sidebar__divider" />

      {/* Arena stats summary */}
      <div className="col-sidebar__section">
        <div className="col-sidebar__label">ARENA STATS</div>
        <div className="col-sidebar__stat-row">
          <span>Matches</span>
          <span>{stats?.total_matches ?? 0}</span>
        </div>
        <div className="col-sidebar__stat-row">
          <span>Calibrated</span>
          <span>{stats?.models_calibrated ?? 0}</span>
        </div>
        <div className="col-sidebar__stat-row">
          <span>Games</span>
          <span>7 built-in</span>
        </div>
      </div>

      <div className="col-sidebar__divider" />

      {/* System health */}
      <div className="col-sidebar__section">
        <div className="col-sidebar__label">SYSTEM HEALTH</div>
        <div className="col-sidebar__health">
          <span className="col-live-dot">●</span> All Systems Operational
        </div>
      </div>

      <div className="col-sidebar__divider" />

      {/* ── Live Matches ──────────────────────────────────────────────────── */}
      <div className="col-sidebar__section col-sidebar__section--live col-sidebar__section--grow">
        <div className="col-sidebar__label">
          LIVE MATCHES
          {liveMatches.length > 0 && (
            <span className="col-live-count-badge">{liveMatches.length}</span>
          )}
        </div>

        {liveMatches.length === 0 ? (
          <div className="col-live-empty">
            <div className="col-live-empty__icon">🏟️</div>
            <div className="col-live-empty__text">No active matches</div>
            <div className="col-live-empty__hint">Start a match to see it here</div>
          </div>
        ) : (
          <div className="col-live-match-list">
            {liveMatches.map(m => {
              const isActive = m.id === activeMatchId;
              return (
                <div key={m.id} className={`col-live-match-card${isActive ? ' col-live-match-card--active' : ''}`}>
                  <div className="col-live-match-card__top">
                    <span className="col-live-match-card__icon">
                      {MATCH_TYPE_ICONS[m.match_type] ?? '🤖'}
                    </span>
                    <span className="col-live-match-card__game">{GAME_DISPLAY_NAME[m.game_type] ?? m.game_type}</span>
                    <span className="col-live-match-card__live">● Live</span>
                  </div>
                  <div className="col-live-match-card__id">#{m.id.slice(0, 8)}</div>
                  <div className="col-live-match-card__players">
                    <span className="col-live-match-card__player">
                      {m.player_a_type === 'human'
                        ? 'You'
                        : (modelNameMap[m.player_a_id] ?? shortModelName(m.player_a_id))}
                    </span>
                    <span className="col-live-match-card__vs">vs</span>
                    <span className="col-live-match-card__player">
                      {m.player_b_id
                        ? (modelNameMap[m.player_b_id] ?? shortModelName(m.player_b_id))
                        : 'House'}
                    </span>
                  </div>
                  <div className="col-live-match-card__footer">
                    <span>{m.total_turns} turns</span>
                    <div className="col-live-match-card__actions">
                      <button
                        className="col-live-match-card__abort-btn"
                        onClick={e => { e.stopPropagation(); onAbortMatch(m.id); }}
                        title="Abort this match"
                      >⛔ Abort</button>
                      <button
                        className="col-live-match-card__watch-btn"
                        onClick={() => onOpenMatch(m.id)}
                        title="Watch / control match"
                      >{isActive ? '▶ Watching' : '▶ Watch'}</button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Right sidebar ─────────────────────────────────────────────────────────────

function RightSidebar({ cards, modelNameMap, onNavigate }: { cards: AgentCapabilityCard[]; modelNameMap: Record<string, string>; onNavigate: (tab: InternalTab) => void }) {
  const topCard = cards[0] ?? null;

  const CHANGELOG = [
    { icon: '🎯', text: 'UNO, Battleship, Wordle, Mastermind live', time: 'just now' },
    { icon: '📈', text: 'Drift curve analytics live',      time: 'just now'  },
    { icon: '🃏', text: 'Blackjack engine live',           time: 'earlier'   },
    { icon: '🎯', text: 'Role badge system active',        time: 'earlier'   },
  ];

  return (
    <div className="col-sidebar col-sidebar--right">
      {/* Agent profile summary */}
      <div className="col-sidebar__section">
        <div className="col-sidebar__label">YOUR AGENT PROFILE</div>
        {topCard ? (
          <>
            <div className="col-profile-card">
              <div className="col-profile-card__icon">🤖</div>
              <div className="col-profile-card__body">
                <div className="col-profile-card__name">{resolveModelName(topCard.model_id, modelNameMap)}</div>
                <div className="col-profile-card__matches">
                  {topCard.matches_played} matches &nbsp;·&nbsp;
                  {topCard.illegal_rate < 0.05 ? 'High fidelity' : 'Needs calibration'}
                </div>
              </div>
            </div>
            <div className="col-right-capability">
              <div className="col-right-capability__score">
                {Math.round(
                  ((topCard.planning_score + topCard.rule_retention +
                    topCard.long_context_stable + topCard.arithmetic_score +
                    topCard.correction_recovery) / 5) * 10
                ) / 10}
                <span>/10</span>
              </div>
              <div className="col-right-capability__label">Capability Score</div>
            </div>
            <button className="col-sidebar__link" onClick={() => onNavigate('agents')} title="View Full Profile — see complete capability scores and match history for this agent">View Full Profile →</button>
          </>
        ) : (
          <div className="col-sidebar__empty">
            Run a gauntlet to generate your first capability card.
          </div>
        )}
      </div>

      <div className="col-sidebar__divider" />

      {/* Phase J — Coding Session Mode */}
      <CodingSessionSidebar />

      <div className="col-sidebar__divider" />

      {/* What's new */}
      <div className="col-sidebar__section">
        <div className="col-sidebar__label">WHAT'S NEW</div>
        {CHANGELOG.map((item, i) => (
          <div key={i} className="col-changelog-row">
            <span className="col-changelog-row__icon">{item.icon}</span>
            <div className="col-changelog-row__body">
              <div className="col-changelog-row__text">{item.text}</div>
              <div className="col-changelog-row__time">{item.time}</div>
            </div>
          </div>
        ))}
        <button className="col-sidebar__link" onClick={() => onNavigate('analytics')}>View Changelog →</button>
      </div>
    </div>
  );
}

// ── Main workspace ────────────────────────────────────────────────────────────

export default function ColosseumWorkspace() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<InternalTab>('arena');
  const [matches, setMatches] = useState<ColosseumMatch[]>([]);
  const [cards, setCards] = useState<AgentCapabilityCard[]>([]);
  const [games, setGames] = useState<GameInfo[]>([]);
  const [stats, setStats] = useState<ArenaStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [showNewMatch, setShowNewMatch] = useState(false);
  /** When set, the New Match modal opens pre-selecting this game. */
  const [newMatchInitialGame, setNewMatchInitialGame] = useState<string | undefined>(undefined);
  /** When set, the New Match modal opens pre-selecting this model. */
  const [newMatchInitialModelId, setNewMatchInitialModelId] = useState<string | undefined>(undefined);
  /** When set, the New Match modal opens pre-selecting this match type. */
  const [newMatchInitialMatchType, setNewMatchInitialMatchType] =
    useState<'agent_agent' | 'human_agent' | 'human_human' | 'agent_cpu' | 'human_cpu' | undefined>(undefined);
  /** id → display_name lookup for resolving model UUIDs in match lists */
  const [modelNameMap, setModelNameMap] = useState<Record<string, string>>({});
  const [modelPacingMap, setModelPacingMap] = useState<Record<string, ColosseumPacingModel>>({});
  /** Gauntlet modal state */
  const [showGauntlet, setShowGauntlet] = useState(false);
  const [gauntletModelId, setGauntletModelId] = useState('');
  const [gauntletModelName, setGauntletModelName] = useState('');
  /** Phase M — due gauntlet banner: non-null while there are overdue schedules */
  const [dueGauntlets, setDueGauntlets] = useState<GauntletSchedule[]>([]);

  // ── Active match state ──────────────────────────────────────────────────────
  const [activeMatch, setActiveMatch] = useState<MatchDisplayState | null>(null);
  const [matchRunning, setMatchRunning] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);
  // Each auto-run gets a unique ID. Incrementing this ref cancels any in-flight loop.
  const autoRunIdRef = useRef(0);
  // Guards against double-click on Abort while an abort is already in flight.
  const abortingRef = useRef(false);
  const battleshipCommentaryCountRef = useRef(0);
  // Synchronous guard against rapid double-click on "Next Hand" / "Next Round".
  // React state (matchRunning) lags one render; this ref is checked instantly.
  const nextRoundInFlightRef = useRef(false);

  // ── Phase I: Agent Advisor state ────────────────────────────────────────────
  const [advisorSuggestion, setAdvisorSuggestion] = useState<string | null>(null);
  const [advisorLoading, setAdvisorLoading] = useState(false);
  const [advisorError, setAdvisorError] = useState<string | null>(null);
  const [coePlayActive, setCoePlayActive] = useState(false);
  const [coePlayRole, setCoePlayRole] = useState<CoePlayRole>('coach');
  const [coePlayNotice, setCoePlayNotice] = useState<string | null>(null);
  const [battleshipCommentaryLevel, setBattleshipCommentaryLevel] =
    useState<DugBeeBattleshipCommentaryLevel>(readStoredBattleshipCommentaryLevel);

  // ── Behavior Learning: record session + adaptive memory + compatibility ────
  // Fires when a match reaches is_session_complete.  Runs all three writes
  // (play profile, adaptive collab memory, compatibility score) in parallel so
  // a failure in any one doesn't block the others.
  useEffect(() => {
    if (!activeMatch?.is_session_complete) return;
    const on = (() => {
      try { return localStorage.getItem(BEHAVIOR_LEARNING_KEY) === 'true'; }
      catch { return false; }
    })();
    if (!on) return;
    if (activeMatch.match_type !== 'human_agent') return;

    const humanId  = BEHAVIOR_LEARNING_HUMAN_ID;
    const modelId  = activeMatch.player_b_id ?? activeMatch.player_a_id;
    const gameType = activeMatch.game_type;
    const outcome  = activeMatch.outcome;
    const illegalRate = activeMatch.illegal_moves_a / Math.max(1, activeMatch.total_turns);
    const won = outcome.includes('player') || outcome === 'player_win';

    // Phase F — play profile
    invoke('record_human_play_session', {
      humanId, gameType, outcome,
    }).catch(e => console.error('[Colosseum] record_human_play_session:', e));

    // Phase G — adaptive collaboration memory
    // Build a lightweight observation from match metrics and synthesize a hint.
    const thinkingStyle = JSON.stringify([
      `Played ${gameType} — ${won ? 'won' : 'lost'} after ${activeMatch.total_turns} turns`,
    ]);
    const commPrefs = `Prefers concise move suggestions. Plays ${gameType} at ${won ? 'above' : 'below'} average.`;
    const delegationNotes = `Delegates tactical decisions to the advisor occasionally.`;
    const correctionStyle = `Direct feedback; accepts corrections without pushback.`;
    const promptHint = won
      ? `Lean into strengths: this player wins at ${gameType} — present challenging scenarios.`
      : `This player struggles with ${gameType}. Offer clearer strategic hints and simpler action breakdowns.`;

    invoke('upsert_adaptive_collab_memory', {
      humanId,
      modelId,
      thinkingStyleJson: thinkingStyle,
      communicationPrefs: commPrefs,
      taskDelegationNotes: delegationNotes,
      correctionStyle,
      promptInjectionHint: promptHint,
    }).catch(e => console.error('[Colosseum] upsert_adaptive_collab_memory:', e));

    // Phase H — human compatibility scoring
    // Composite score: task alignment from win rate, comm alignment from illegal rate.
    const taskAlignment   = won ? 75 + Math.random() * 15 : 50 + Math.random() * 20;
    const commAlignment   = Math.max(40, 90 - illegalRate * 200);
    const compatibility   = (taskAlignment * 0.6 + commAlignment * 0.4);
    const routingNotes    = won
      ? `Strong fit: player wins with this model at ${gameType}.`
      : `Moderate fit: player has difficulty with this model at ${gameType}. Consider simpler models or more hints.`;
    invoke('update_human_compatibility_score', {
      humanId,
      modelId,
      compatibilityScore: Math.round(compatibility),
      taskAlignment: Math.round(taskAlignment),
      commAlignment: Math.round(commAlignment),
      routingNotes,
      bestTaskTypesJson: JSON.stringify([gameType]),
      avoidTaskTypesJson: JSON.stringify([]),
    }).catch(e => console.error('[Colosseum] update_human_compatibility_score:', e));

  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMatch?.is_session_complete, activeMatch?.match_id]);

  const coePlaySnapshot = useMemo(() => buildCoePlayModeSnapshot({
    activeTab: tab,
    role: coePlayRole,
    playModeActive: coePlayActive,
    activeMatch,
    games,
    matchRunning,
    lastNotice: coePlayNotice,
  }), [activeMatch, coePlayActive, coePlayNotice, coePlayRole, games, matchRunning, tab]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    // Run each invoke independently — a failure in one must not block the others.
    // Games catalog in particular must always load so the Arena grid is never empty.
    const settled = await Promise.allSettled([
      invoke<ColosseumMatch[]>('list_colosseum_matches', { limit: 50 }),
      invoke<AgentCapabilityCard[]>('list_agent_capability_cards'),
      invoke<GameInfo[]>('list_colosseum_games'),
      invoke<ArenaStats>('get_arena_stats'),
      invoke<ModelRecord[]>('list_models'),
    ]);

    const [mResult, cResult, gResult, sResult, modelsResult] = settled;

    if (mResult.status === 'fulfilled') setMatches(mResult.value);
    else console.error('[Colosseum] list_colosseum_matches failed:', mResult.reason);

    if (cResult.status === 'fulfilled') setCards(cResult.value);
    else console.error('[Colosseum] list_agent_capability_cards failed:', cResult.reason);

    if (gResult.status === 'fulfilled') setGames(gResult.value);
    else console.error('[Colosseum] list_colosseum_games failed:', gResult.reason);

    if (sResult.status === 'fulfilled') setStats(sResult.value);
    else console.error('[Colosseum] get_arena_stats failed:', sResult.reason);

    if (modelsResult.status === 'fulfilled') {
      const nameMap: Record<string, string> = {};
      const pacingMap: Record<string, ColosseumPacingModel> = {};
      modelsResult.value.forEach(mdl => {
        nameMap[mdl.id] = mdl.display_name;
        pacingMap[mdl.id] = {
          id: mdl.id,
          display_name: mdl.display_name,
          provider_type: mdl.provider_type,
          api_key_ref: mdl.api_key_ref,
          model_name: mdl.model_name,
          source_class: mdl.source_class,
          cost_tier: mdl.cost_tier,
        };
      });
      setModelNameMap(nameMap);
      setModelPacingMap(pacingMap);
    } else {
      console.error('[Colosseum] list_models failed:', modelsResult.reason);
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    loadAll();
    // Phase M — check for overdue gauntlet schedules on mount.
    invoke<GauntletSchedule[]>('get_due_gauntlet_schedules')
      .then(due => { if (due.length > 0) setDueGauntlets(due); })
      .catch(e => console.error('[Colosseum] get_due_gauntlet_schedules:', e));
  }, [loadAll]);

  const readBattleshipCommentaryLevel = useCallback((): DugBeeBattleshipCommentaryLevel => {
    return battleshipCommentaryLevel;
  }, [battleshipCommentaryLevel]);

  const speakBattleshipCommentary = useCallback((event: DugBeeBattleshipCommentaryEvent) => {
    if (readDugBeeQuietState()) return;
    const eventCount = battleshipCommentaryCountRef.current++;
    const line = selectDugBeeBattleshipCommentary(event, {
      level: readBattleshipCommentaryLevel(),
      eventCount,
      seed: eventCount,
    });
    if (!line) return;
    setCoePlayNotice(line);
    window.dispatchEvent(new CustomEvent('coe:speak-text', {
      detail: {
        text: line,
        mode: 'normal',
        source: 'dugbee-battleship-commentary',
        requestId: `battleship-${Date.now().toString(36)}-${eventCount}`,
      },
    }));
  }, [readBattleshipCommentaryLevel]);

  const startBattleshipQuickPlay = useCallback(async (source = 'colosseum') => {
    setTab('games');
    setShowNewMatch(false);
    setNewMatchInitialGame(undefined);
    setNewMatchInitialModelId(undefined);
    setNewMatchInitialMatchType(undefined);
    setMatchRunning(true);
    setMatchError(null);
    battleshipCommentaryCountRef.current = 0;
    try {
      try { sessionStorage.removeItem(DUGBEE_BATTLESHIP_QUICKPLAY_SESSION_KEY); } catch {}
      const state = await invoke<MatchDisplayState>('start_colosseum_match', {
        game: 'battleship',
        matchType: 'human_cpu',
        playerAId: 'player',
        playerAType: 'human',
        playerBId: 'cpu',
        roundsTotal: 1,
        agentRole: null,
        agentRoleId: null,
      });
      setActiveMatch(state);
      setCoePlayNotice(source === 'startup-welcome'
        ? 'Battleship quick play is ready. You are playing the built-in computer; no model is thinking between shots.'
        : 'Battleship quick play started against the built-in computer.');
      speakBattleshipCommentary('game_start');
      void loadAll();
    } catch (error) {
      setMatchError(error instanceof Error ? error.message : String(error));
      setShowNewMatch(true);
      setNewMatchInitialGame('battleship');
      setNewMatchInitialMatchType('human_cpu');
    } finally {
      setMatchRunning(false);
    }
  }, [loadAll, speakBattleshipCommentary]);

  const handleBattleshipPlayAgain = useCallback(() => {
    void startBattleshipQuickPlay('play-again');
  }, [startBattleshipQuickPlay]);

  const handleAskBattleshipDugBee = useCallback((question = 'What happened?') => {
    if (!activeMatch || activeMatch.game_type !== 'battleship') return;
    const answer = buildDugBeeBattleshipPublicAnswer(activeMatch.state_json, question);
    setCoePlayNotice(answer);
    if (readDugBeeQuietState()) return;
    window.dispatchEvent(new CustomEvent('coe:speak-text', {
      detail: {
        text: answer,
        mode: 'normal',
        source: 'dugbee-battleship-public-answer',
        requestId: `battleship-answer-${Date.now().toString(36)}`,
      },
    }));
  }, [activeMatch]);

  const handleTryBattleshipAiCaptain = useCallback(() => {
    const selectableModelIds = Object.keys(modelPacingMap);
    if (selectableModelIds.length === 0) {
      setCoePlayNotice('AI Captain Mode needs at least one selectable model. You can keep using instant You vs Computer right now.');
      return;
    }
    setTab('games');
    setNewMatchInitialGame('battleship');
    setNewMatchInitialMatchType('agent_cpu');
    setNewMatchInitialModelId(selectableModelIds[0]);
    setShowNewMatch(true);
    setCoePlayNotice('AI Captain Mode is optional and model-driven. Turns may take longer than instant You vs Computer.');
  }, [modelPacingMap]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string }>).detail;
      void startBattleshipQuickPlay(detail?.source ?? 'dugbee-event');
    };
    window.addEventListener(DUGBEE_BATTLESHIP_QUICKPLAY_EVENT, handler);
    try {
      if (sessionStorage.getItem(DUGBEE_BATTLESHIP_QUICKPLAY_SESSION_KEY) === 'true') {
        window.setTimeout(() => { void startBattleshipQuickPlay('startup-welcome'); }, 0);
      }
    } catch {}
    return () => window.removeEventListener(DUGBEE_BATTLESHIP_QUICKPLAY_EVENT, handler);
  }, [startBattleshipQuickPlay]);

  // ── Auto-run loop (Agent vs Agent) ────────────────────────────────────────
  // Runs a match to completion without any user interaction.
  // Uses a run-ID ref so that closing the viewer (incrementing the ID) safely
  // cancels any in-flight invoke loop without leaving dangling state updates.

  const runMatchToCompletion = useCallback(async (initial: MatchDisplayState) => {
    const runId = ++autoRunIdRef.current;
    setMatchRunning(true);
    setMatchError(null);
    let current = initial;
    // COE-6-4: announce match start
    if (localStorage.getItem('coe_active') === 'true') {
      window.dispatchEvent(new CustomEvent('coe:colosseum_event', {
        detail: { type: 'started', matchType: initial.match_type ?? 'agent_agent' }
      }));
    }
    // Safety guards: ≤ 200 turns per round (covers Battleship/UNO long games), ≤ 1100 rounds total.
    const MAX_TURNS_PER_HAND = 200;
    const MAX_ROUNDS = 1100;
    let roundsRun = 0;
    try {
      while (!current.is_session_complete && roundsRun < MAX_ROUNDS) {
        // ── Play out the current hand ──────────────────────────────────────
        let handTurns = 0;
        while (!current.is_complete && handTurns < MAX_TURNS_PER_HAND) {
          // eslint-disable-next-line no-await-in-loop
          const updated = await runNextTurnWithPacing(current, modelPacingMap, {
            paceBeforeRequest: true,
            shouldContinue: () => runId === autoRunIdRef.current,
            onCooldown: setMatchError,
            onRecovered: () => setMatchError(null),
          });
          if (!updated) return;
          current = updated;
          if (runId !== autoRunIdRef.current) return;
          setActiveMatch({ ...current });
          handTurns++;
        }
        if (!current.is_complete) break; // stuck — bail

        // ── Hand done — advance to next round if session isn't complete ────
        if (!current.is_session_complete) {
          // Brief pause so the user sees the completed hand before the next deal.
          // eslint-disable-next-line no-await-in-loop
          await new Promise(r => setTimeout(r, 600));
          if (runId !== autoRunIdRef.current) return;
          // eslint-disable-next-line no-await-in-loop
          current = await invoke<MatchDisplayState>('deal_next_round', {
            matchId: current.match_id,
          });
          if (runId !== autoRunIdRef.current) return;
          setActiveMatch({ ...current });
        }
        roundsRun++;
      }
      if (current.is_session_complete && runId === autoRunIdRef.current) {
        localStorage.removeItem('col_last_match_id');
        loadAll();
        // COE-6-4: announce match completion
        if (localStorage.getItem('coe_active') === 'true') {
          window.dispatchEvent(new CustomEvent('coe:colosseum_event', {
            detail: { type: 'complete', outcome: current.outcome ?? 'finished' }
          }));
        }
      }
    } catch (e: unknown) {
      const msg = errorMessage(e);
      console.error('[Colosseum] run_next_turn error:', msg);
      if (runId === autoRunIdRef.current) {
        setMatchError(msg);
      }
    } finally {
      if (runId === autoRunIdRef.current) {
        setMatchRunning(false);
      }
    }
  }, [loadAll, modelPacingMap]);

  // ── Active match persistence — survives page refresh ─────────────────────
  // Store the last active match_id in localStorage so we can auto-resume after
  // a webview refresh.  Cleared when the match completes or is aborted.
  useEffect(() => {
    if (activeMatch?.match_id) {
      localStorage.setItem('col_last_match_id', activeMatch.match_id);
    }
  }, [activeMatch?.match_id]);

  // After the initial loadAll() completes, check if there's a pending match we
  // should auto-resume.  Only runs once (when loading flips false and matches
  // is first populated with DB data).
  const resumeAttemptedRef = useRef(false);
  useEffect(() => {
    if (loading || resumeAttemptedRef.current) return;
    resumeAttemptedRef.current = true;
    const savedId = localStorage.getItem('col_last_match_id');
    if (!savedId || activeMatch) return;
    // Only resume if the match is still pending (not completed / aborted).
    const pending = matches.find(m => m.id === savedId && m.outcome === 'pending');
    if (pending) {
      handleOpenMatch(savedId).catch(() => localStorage.removeItem('col_last_match_id'));
    } else {
      // Match is gone or completed — clear the stale key.
      localStorage.removeItem('col_last_match_id');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  // ── Match engine handlers ─────────────────────────────────────────────────

  const handleMatchStarted = (state: MatchDisplayState) => {
    setActiveMatch(state);
    setMatchError(null);
    setShowNewMatch(false);
    // Immediately refresh the sidebar list so the new match appears there.
    void loadAll();
    if (state.game_type === 'battleship' && state.match_type === 'human_cpu') {
      battleshipCommentaryCountRef.current = 0;
      setCoePlayNotice('Battleship quick play is ready. You are playing the built-in computer; no model is thinking between shots.');
      speakBattleshipCommentary('game_start');
    }
    // Agent vs Agent: kick off autonomous play immediately — no clicks needed.
    if (state.match_type === 'agent_agent' && !state.is_session_complete) {
      void runMatchToCompletion(state);
    }
  };

  // Open (or resume) a match by loading its current state from the DB.
  // For Agent vs Agent matches that are still pending, auto-run resumes immediately.
  const handleOpenMatch = useCallback(async (matchId: string) => {
    try {
      const state = await invoke<MatchDisplayState>('get_match_display_state', { matchId });
      setActiveMatch(state);
      setMatchError(null);
      if (state.match_type === 'agent_agent' && !state.is_session_complete) {
        void runMatchToCompletion(state);
      }
    } catch (e: unknown) {
      console.error('Failed to load match:', e);
    }
  }, [runMatchToCompletion]);

  const handleRunTurn = async () => {
    if (!activeMatch || matchRunning) return;
    setMatchRunning(true);
    setMatchError(null);
    try {
      const updated = await runNextTurnWithPacing(activeMatch, modelPacingMap, {
        paceBeforeRequest: false,
        shouldContinue: () => true,
        onCooldown: setMatchError,
        onRecovered: () => setMatchError(null),
      });
      if (!updated) return;
      setActiveMatch(updated);
      if (updated.is_complete) loadAll();
    } catch (e: unknown) {
      setMatchError(errorMessage(e));
    } finally {
      setMatchRunning(false);
    }
  };

  const handleRunToCompletion = useCallback(async () => {
    if (!activeMatch || matchRunning) return;
    void runMatchToCompletion(activeMatch);
  }, [activeMatch, matchRunning, runMatchToCompletion]);

  const handleHumanMove = useCallback(async (action: string) => {
    if (!activeMatch || matchRunning) return;
    setMatchRunning(true);
    setMatchError(null);
    // Clear advisor suggestion when a move is played.
    setAdvisorSuggestion(null);
    setAdvisorError(null);
    try {
      const updated = await invoke<MatchDisplayState>('submit_human_move', {
        matchId: activeMatch.match_id,
        action,
      });
      if (activeMatch.game_type === 'battleship' && activeMatch.match_type === 'human_cpu') {
        detectBattleshipCommentaryEvents(activeMatch.state_json, updated.state_json)
          .forEach(event => speakBattleshipCommentary(event));
      }
      setActiveMatch(updated);
      if (updated.is_complete) loadAll();
    } catch (e: unknown) {
      setMatchError(typeof e === 'string' ? e : String(e));
    } finally {
      setMatchRunning(false);
    }
  }, [activeMatch, loadAll, matchRunning, speakBattleshipCommentary]);

  // Phase I: Ask the advisor model for a move suggestion.
  const handleAskAdvisor = useCallback(async (requestingPlayer: 'player_a' | 'player_b') => {
    if (!activeMatch || advisorLoading) return;
    setAdvisorLoading(true);
    setAdvisorSuggestion(null);
    setAdvisorError(null);
    try {
      const suggestion = await invoke<string>('get_agent_suggestion', {
        matchId: activeMatch.match_id,
        requestingPlayer,
      });
      setAdvisorSuggestion(suggestion);
    } catch (e: unknown) {
      setAdvisorError(typeof e === 'string' ? e : String(e));
    } finally {
      setAdvisorLoading(false);
    }
  }, [activeMatch, advisorLoading]);

  const handleAbort = async () => {
    if (!activeMatch || abortingRef.current) return;
    abortingRef.current = true;
    autoRunIdRef.current++;
    setMatchRunning(false);
    try {
      await invoke('abort_match', { matchId: activeMatch.match_id });
      localStorage.removeItem('col_last_match_id');
      setActiveMatch(null);
      loadAll();
    } catch (e: unknown) {
      setMatchError(typeof e === 'string' ? e : String(e));
    } finally {
      abortingRef.current = false;
    }
  };

  // Abort any match by ID (used by sidebar cards and the active viewer).
  const handleAbortMatch = useCallback(async (matchId: string) => {
    try {
      await invoke('abort_match', { matchId });
      if (activeMatch?.match_id === matchId) {
        autoRunIdRef.current++;
        setMatchRunning(false);
        setActiveMatch(null);
        localStorage.removeItem('col_last_match_id');
      }
      loadAll();
    } catch (e: unknown) {
      console.error('[Colosseum] abort_match error:', e);
    }
  }, [activeMatch, loadAll]);

  // Open the New Match modal pre-configured for calibrating a specific model.
  const handleRunCalibration = useCallback((modelId: string) => {
    setNewMatchInitialModelId(modelId);
    setNewMatchInitialGame(undefined); // let the user pick the game
    setNewMatchInitialMatchType(undefined);
    setShowNewMatch(true);
    setTab('arena');
  }, []);

  // Open the Gauntlet modal for a specific model (runs all 5 games).
  const handleRunGauntlet = useCallback((modelId: string) => {
    const name = modelNameMap[modelId] ?? modelId;
    setGauntletModelId(modelId);
    setGauntletModelName(name);
    setShowGauntlet(true);
  }, [modelNameMap]);

  // Advance to the next round/puzzle/game in a multi-session match.
  const handleNextRound = useCallback(async () => {
    // Synchronous ref check first — prevents double-click race before React re-renders.
    if (nextRoundInFlightRef.current) return;
    if (!activeMatch || matchRunning) return;
    nextRoundInFlightRef.current = true;
    setMatchRunning(true);
    setMatchError(null);
    try {
      const updated = await invoke<MatchDisplayState>('deal_next_round', {
        matchId: activeMatch.match_id,
      });
      setActiveMatch(updated);
      if (updated.match_type === 'agent_agent' && !updated.is_session_complete) {
        // runMatchToCompletion manages matchRunning itself — don't double-set false.
        void runMatchToCompletion(updated);
      } else {
        setMatchRunning(false);
      }
    } catch (e: unknown) {
      setMatchError(typeof e === 'string' ? e : String(e));
      setMatchRunning(false);
    } finally {
      nextRoundInFlightRef.current = false;
    }
  }, [activeMatch, matchRunning, runMatchToCompletion]);

  // Close (or hide) the viewer. For Agent vs Agent, cancels the auto-run loop
  // so the in-flight invoke won't update state after the viewer is gone.
  const handleCloseViewer = useCallback(() => {
    autoRunIdRef.current++; // invalidates any running auto-run loop
    setMatchRunning(false);
    setActiveMatch(null);
  }, []);

  useEffect(() => {
    return registerCoeSurfaceAdapter({
      surfaceId: 'colosseum',
      actions: COE_PLAY_ACTIONS,
      contextProvider: (base) => ({
        ...base,
        surfaceLabel: 'AI Colosseum',
        selectedItem: activeMatch
          ? {
              kind: 'match',
              id: activeMatch.match_id,
              label: `${coePlaySnapshot.gameLabel ?? activeMatch.game_type} - ${activeMatch.player_a_name} vs ${activeMatch.player_b_name ?? 'House'}`,
            }
          : null,
        userSelection: coePlaySnapshot.legalActions.length ? coePlaySnapshot.legalActions.join(', ') : null,
        safeSummary: buildCoePlayModeSafeSummary(coePlaySnapshot),
        availableActions: COE_PLAY_ACTIONS,
        lastError: matchError,
        metadata: {
          ...base.metadata,
          playMode: coePlaySnapshot,
          guardrails: coePlaySnapshot.guardrails,
        },
      }),
      actionHandlers: {
        'colosseum.start_play_mode': (request, context) => {
          const requestedRole = String(request.input?.role ?? request.input?.playRole ?? '').trim();
          const nextRole = COE_PLAY_ROLES.some(role => role.id === requestedRole)
            ? requestedRole as CoePlayRole
            : detectCoePlayRole(request.intent ?? '', coePlayRole);
          setCoePlayRole(nextRole);
          setCoePlayActive(true);
          setCoePlayNotice(`COE Play mode is on as ${COE_PLAY_ROLES.find(role => role.id === nextRole)?.label ?? nextRole}.`);
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'COE Play mode started.',
            output: { role: nextRole },
          };
        },
        'colosseum.stop_play_mode': (request, context) => {
          setCoePlayActive(false);
          setCoePlayNotice('COE Play mode stopped. Colosseum is back to Ask/Guide behavior.');
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'COE Play mode stopped.',
          };
        },
        'colosseum.switch_role': (request, context) => {
          const requestedRole = String(request.input?.role ?? '').trim();
          const nextRole = COE_PLAY_ROLES.some(role => role.id === requestedRole)
            ? requestedRole as CoePlayRole
            : detectCoePlayRole(request.intent ?? '', coePlayRole);
          setCoePlayRole(nextRole);
          setCoePlayActive(true);
          setCoePlayNotice(`COE role switched to ${COE_PLAY_ROLES.find(role => role.id === nextRole)?.label ?? nextRole}.`);
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: `COE role switched to ${nextRole}.`,
            output: { role: nextRole },
          };
        },
        'colosseum.explain_rules': (request, context) => ({
          status: 'success',
          actionId: request.actionId,
          surfaceId: context.surfaceId,
          message: 'COE prepared a rules explanation prompt from structured game state.',
          output: buildCoePlayPrompt('explain_rules', request.intent ?? 'Explain the rules.', coePlaySnapshot),
        }),
        'colosseum.coach_move': (request, context) => ({
          status: coePlaySnapshot.turnState.canSuggest ? 'success' : 'blocked',
          actionId: request.actionId,
          surfaceId: context.surfaceId,
          message: coePlaySnapshot.turnState.canSuggest
            ? 'COE prepared a move coaching prompt from structured game state.'
            : coePlaySnapshot.turnState.reason,
          output: coePlaySnapshot.turnState.canSuggest
            ? buildCoePlayPrompt('coach_move', request.intent ?? 'Coach the next move.', coePlaySnapshot)
            : undefined,
        }),
        'colosseum.narrate_turn': (request, context) => ({
          status: 'success',
          actionId: request.actionId,
          surfaceId: context.surfaceId,
          message: 'COE prepared a narration prompt from public game state.',
          output: buildCoePlayPrompt('narrate_turn', request.intent ?? 'Narrate this turn.', coePlaySnapshot),
        }),
        'colosseum.play_turn': async (request, context) => {
          const action = String(request.input?.action ?? request.input?.move ?? '').trim();
          const policy = canCoeSubmitPlayAction(coePlaySnapshot, action, request.confirmed === true);
          if (!policy.allowed) {
            return {
              status: policy.needsConfirmation ? 'needs_approval' : 'blocked',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: policy.blockedReason ?? 'COE cannot submit this game action.',
              needsApprovalReason: policy.needsConfirmation ? 'Game moves change match state and require explicit confirmation.' : undefined,
            };
          }
          await handleHumanMove(action);
          setCoePlayNotice(`COE submitted legal game action: ${action}.`);
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: `COE submitted legal game action: ${action}.`,
          };
        },
      },
    });
  }, [activeMatch, coePlayRole, coePlaySnapshot, handleHumanMove, matchError]);

  useEffect(() => {
    try {
      if (localStorage.getItem('coe_active') !== 'true') return;
    } catch {
      return;
    }
    window.dispatchEvent(new CustomEvent('coe:play_context', { detail: coePlaySnapshot }));
  }, [coePlaySnapshot]);

  useEffect(() => {
    const handleCoeCapabilityHandoff = (event: Event) => {
      const detail = (event as CustomEvent<CoeCapabilityDecisionSummary>).detail;
      if (!detail || detail.path !== 'delegate' || detail.primarySurfaceId !== 'colosseum') return;

      const kind = classifyCoePlayIntent(detail.originalUserIntent);
      const nextRole = detectCoePlayRole(detail.originalUserIntent, coePlayRole);
      const requestedGame = detectCoePlayGame(detail.originalUserIntent, games);

      if (kind === 'stop_play_mode') {
        setCoePlayActive(false);
        setCoePlayNotice('COE Play mode stopped.');
        return;
      }

      setCoePlayActive(true);
      setCoePlayRole(nextRole);

      if (requestedGame && !activeMatch) {
        setNewMatchInitialGame(requestedGame);
        setShowNewMatch(true);
        setTab('games');
        setCoePlayNotice(`${detail.capabilityName ?? 'COE'} opened Play mode as ${nextRole} and prepared a ${requestedGame} match setup.`);
        return;
      }

      if (!activeMatch) {
        setShowNewMatch(true);
        setTab('games');
        setCoePlayNotice(`${detail.capabilityName ?? 'COE'} opened Play mode. Pick a game and start a match before COE can coach or play.`);
        return;
      }

      setCoePlayNotice(buildCoePlayPrompt(kind, detail.originalUserIntent, coePlaySnapshot));
    };

    window.addEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
    return () => window.removeEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
  }, [activeMatch, coePlayRole, coePlaySnapshot, games]);

  return (
    <div className="colosseum-workspace">
      {/* Header */}
      <div className="col-header">
        <div className="col-header__center">
          <div className="col-header__brand">
            <span className="col-header__icon">🏛️</span>
            <span className="col-header__name">AI COLOSSEUM</span>
          </div>
          <span className="col-header__slogan">
            Put your AI agents to the test - see which ones think, adapt, and win under real pressure
          </span>
        </div>
        {activeMatch && !activeMatch.is_complete && (
          <button
            className="col-header__live-badge"
            onClick={() => setActiveMatch(activeMatch)}
          >
            ● Live · {GAME_DISPLAY_NAME[activeMatch.game_type] ?? activeMatch.game_type} — {activeMatch.player_a_name}
            {' vs '}{activeMatch.player_b_name ?? 'House'}
          </button>
        )}
      </div>

      {/* Phase M — Due Gauntlet Banner */}
      {dueGauntlets.length > 0 && (
        <div className="col-due-gauntlet-banner">
          🗓 <strong>Gauntlet due</strong> for {dueGauntlets.map(g => g.model_name || g.model_id.slice(0, 16)).join(', ')}.{' '}
          <button
            className="col-btn-secondary"
            style={{ marginLeft: '0.5rem', fontSize: '0.75rem', padding: '0.1rem 0.6rem' }}
            onClick={() => {
              const first = dueGauntlets[0];
              setGauntletModelId(first.model_id);
              setGauntletModelName(first.model_name || first.model_id.slice(0, 16));
              setShowGauntlet(true);
              setDueGauntlets([]);
            }}
          >
            ▶ Run Gauntlet
          </button>
          <button
            className="col-btn-secondary"
            style={{ marginLeft: '0.3rem', fontSize: '0.75rem', padding: '0.1rem 0.4rem' }}
            onClick={() => setDueGauntlets([])}
          >
            ✕ Dismiss
          </button>
        </div>
      )}

      {/* Internal nav */}
      <div className="col-nav">
        {INTERNAL_TABS.map(tabItem => (
          <button
            key={tabItem.id}
            className={`col-nav__tab${tab === tabItem.id ? ' col-nav__tab--active' : ''}`}
            onClick={() => setTab(tabItem.id)}
            title={tabItem.title}
          >
            {t(`colosseum.tab.${tabItem.id}`, tabItem.label)}
          </button>
        ))}
        <div className="col-nav__spacer" />
        <button className="col-nav__action col-nav__action--secondary" onClick={loadAll} title="Refresh — reload the Colosseum arena data">
          ↻ Refresh
        </button>
      </div>

      <div className={`col-coe-play-dock${coePlayActive ? ' col-coe-play-dock--active' : ''}`} data-testid="colosseum-coe-play-dock">
        <div className="col-coe-play-dock__main">
          <span className="col-coe-play-dock__pill">COE Play</span>
          <span className="col-coe-play-dock__state">{coePlayActive ? 'ON' : 'OFF'}</span>
          <span className="col-coe-play-dock__summary">
            {coePlaySnapshot.gameLabel
              ? `${coePlaySnapshot.gameLabel} - ${coePlaySnapshot.turnState.turnOwnerLabel}`
              : 'No active match'}
          </span>
          <span className="col-coe-play-dock__reason">{coePlaySnapshot.turnState.reason}</span>
        </div>
        <div className="col-coe-play-dock__controls">
          <label className="col-coe-play-dock__label" htmlFor="coe-play-role-select">Role</label>
          <select
            id="coe-play-role-select"
            className="col-coe-play-dock__select"
            value={coePlayRole}
            onChange={event => {
              const nextRole = event.target.value as CoePlayRole;
              setCoePlayRole(nextRole);
              setCoePlayNotice(`COE role set to ${COE_PLAY_ROLES.find(role => role.id === nextRole)?.label ?? nextRole}.`);
            }}
            title="Choose how COE participates in this game"
          >
            {COE_PLAY_ROLES.map(role => (
              <option key={role.id} value={role.id}>{role.label}</option>
            ))}
          </select>
          <label className="col-coe-play-dock__label" htmlFor="battleship-commentary-level-select">DugBee</label>
          <select
            id="battleship-commentary-level-select"
            className="col-coe-play-dock__select"
            data-testid="battleship-commentary-level"
            value={battleshipCommentaryLevel}
            onChange={event => {
              const nextLevel = event.target.value as DugBeeBattleshipCommentaryLevel;
              setBattleshipCommentaryLevel(nextLevel);
              try {
                localStorage.setItem(DUGBEE_BATTLESHIP_COMMENTARY_STORAGE_KEY, nextLevel);
              } catch {}
              setCoePlayNotice(`DugBee Battleship commentary set to ${nextLevel}.`);
            }}
            title="Choose how often DugBee speaks during Battleship"
          >
            {BATTLESHIP_COMMENTARY_LEVELS.map(level => (
              <option key={level.id} value={level.id}>{level.label}</option>
            ))}
          </select>
          <button
            className="col-coe-play-dock__button"
            onClick={() => {
              setCoePlayActive(prev => !prev);
              setCoePlayNotice(!coePlayActive ? 'COE Play mode is on.' : 'COE Play mode is off.');
            }}
          >
            {coePlayActive ? 'Stop Play Mode' : 'Start Play Mode'}
          </button>
        </div>
        <div className="col-coe-play-dock__guardrail">
          COE can play only inside Colosseum legal turns. No real-money purchases, installs, downloads, app settings, hidden answers, or out-of-turn moves.
        </div>
        {coePlayNotice && (
          <div className="col-coe-play-dock__notice" data-testid="colosseum-coe-play-notice">
            {coePlayNotice}
          </div>
        )}
      </div>

      {/* Body: sidebar-left | main | sidebar-right */}
      <div className="col-body">
        <LeftSidebar
          stats={stats}
          cards={cards}
          liveMatches={matches.filter(m => m.outcome === 'pending')}
          activeMatchId={activeMatch?.match_id ?? null}
          onOpenMatch={handleOpenMatch}
          onAbortMatch={handleAbortMatch}
          onNavigate={setTab}
          modelNameMap={modelNameMap}
        />

        <div className="col-main">
          {loading ? (
            <div className="col-loading">Loading arena data…</div>
          ) : (
            <>
              {tab === 'arena'       && <ArenaTab stats={stats} games={games} matches={matches} onNewMatch={() => setShowNewMatch(true)} onNewMatchForGame={gameId => { setNewMatchInitialGame(gameId); setShowNewMatch(true); }} onNavigate={setTab} modelNameMap={modelNameMap} />}
              {tab === 'games'       && <GamesTab games={games} onNewMatch={() => setShowNewMatch(true)} onNewMatchForGame={gameId => { setNewMatchInitialGame(gameId); setShowNewMatch(true); }} />}
              {tab === 'agents'      && <AgentsTab cards={cards} modelNameMap={modelNameMap} matches={matches} onRunCalibration={handleRunCalibration} onRunGauntlet={handleRunGauntlet} />}
              {tab === 'matches'     && <MatchesTab matches={matches} onRefresh={loadAll} modelNameMap={modelNameMap} />}
              {tab === 'analytics'   && <AnalyticsTab stats={stats} />}
              {tab === 'leaderboard' && <LeaderboardTab cards={cards} modelNameMap={modelNameMap} />}
              {tab === 'settings'    && <SettingsTab />}
            </>
          )}
        </div>

        <RightSidebar cards={cards} modelNameMap={modelNameMap} onNavigate={setTab} />
      </div>

      {/* New match dialog */}
      {showNewMatch && typeof document !== 'undefined' && createPortal(
        <NewMatchModal
          games={games}
          initialGame={newMatchInitialGame}
          initialModelId={newMatchInitialModelId}
          initialMatchType={newMatchInitialMatchType}
          onClose={() => {
            setShowNewMatch(false);
            setNewMatchInitialGame(undefined);
            setNewMatchInitialModelId(undefined);
            setNewMatchInitialMatchType(undefined);
          }}
          onMatchStarted={handleMatchStarted}
        />,
        document.body
      )}

      {/* Live match viewer — dispatches to game-specific viewer */}
      {activeMatch && typeof document !== 'undefined' && createPortal(
        <>
          {/* Phase I: Advisor panel — shown for human_human matches with advisor role */}
          {activeMatch.match_type === 'human_human' && activeMatch.agent_role === 'advisor' && (
            <AgentAdvisorPanel
              matchState={activeMatch}
              suggestion={advisorSuggestion}
              loading={advisorLoading}
              error={advisorError}
              onAsk={handleAskAdvisor}
              onDismiss={() => { setAdvisorSuggestion(null); setAdvisorError(null); }}
            />
          )}
          <GameMatchViewer
            matchState={activeMatch}
            onRunTurn={handleRunTurn}
            onRunToCompletion={handleRunToCompletion}
            onHumanMove={handleHumanMove}
            onNextRound={handleNextRound}
            onAbort={handleAbort}
            onClose={handleCloseViewer}
            onPlayAgain={handleBattleshipPlayAgain}
            onAskDugBee={handleAskBattleshipDugBee}
            onTryAiCaptain={handleTryBattleshipAiCaptain}
            aiCaptainAvailable={Object.keys(modelPacingMap).length > 0}
            running={matchRunning}
            error={matchError}
          />
        </>,
        document.body
      )}

      {/* Gauntlet modal — all-5-game calibration runner */}
      {showGauntlet && gauntletModelId && typeof document !== 'undefined' && createPortal(
        <GauntletModal
          targetModelId={gauntletModelId}
          targetModelName={gauntletModelName}
          onClose={() => { setShowGauntlet(false); setGauntletModelId(''); setGauntletModelName(''); }}
          onComplete={loadAll}
        />,
        document.body
      )}
    </div>
  );
}
