// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * IdeWorkspace.tsx — IDE Mode Workspace
 * ======================================
 * File explorer, read-only code viewer, and AI prompt for code assistance.
 *
 * -- PROPS --
 *   onNavigateToSettings — callback to switch App to the Settings tab;
 *                          used by "Add model..." in the IDE model bar (10B/10E)
 */

import React, { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { parseQuant, quantClass, isBitNet } from '../utils/quantUtils';
import { listen as tauriListen } from '../lib/tauriEvents';
import { open, save as dialogSave } from '@tauri-apps/plugin-dialog';
import type { ModelRecord } from '../types/models';
import ModelRouteBadge from './ModelRouteBadge';
import { Trash2, X as XIcon } from 'lucide-react';
import {
  compareConductorModels,
  filterSelectableModels,
  getConductorScore,
  getModelRouteInfo,
  hasBenchmarkEvidence,
  isConductorQualified,
} from '../lib/modelUtils';
import { useBrain } from '../lib/brainContext';

const closingAudioContexts = new WeakSet<AudioContext>();
const LOCAL_PREVIEW_BLOCKED_PORTS = new Set([
  '1420',
  '7861',
  '7862',
  '7864',
  '7865',
  '7866',
  '7867',
  '7868',
  '7869',
  '7873',
  '7874',
  '7875',
  '7877',
  '11434',
  '11435',
]);

function closeAudioContextQuietly(ctx: AudioContext | null | undefined): void {
  if (!ctx || ctx.state === 'closed' || closingAudioContexts.has(ctx)) return;
  closingAudioContexts.add(ctx);
  try {
    void ctx.close()
      .catch(() => {})
      .finally(() => closingAudioContexts.delete(ctx));
  } catch {
    closingAudioContexts.delete(ctx);
  }
}
import ErrorBanner, { parseTrierError } from './ErrorBanner';
import ProjectContextPanel from './ProjectContextPanel';
import type { ProjectContextRecord } from './ProjectContextPanel';
import DebugContextButton from './DebugContextButton';
import { buildUIAwarenessBlock } from '../lib/uiMap';
import { registerCoeSurfaceAdapter } from '../lib/coeSurfaceContract';
import type { CoeCapabilityDecisionSummary } from '../lib/coeCapabilityRegistry';
import {
  buildCoeIdeAgentPrompt,
  buildCoeIdeSafeSummary,
  classifyCoeIdeRequest,
  COE_IDE_ACTIONS,
  COE_IDE_VOICE_COMMAND_EVENT,
  type CoeIdeVoiceCommandDetail,
  type CoeIdeActionKind,
  type CoeIdeDiagnostic,
  type CoeIdeSnapshot,
} from '../lib/coeIdeContract';
import { COE_PANIC_STOP_EVENT } from '../lib/coePermissionModeContract';
import {
  COE_AGENT_INTERRUPT_EVENT,
  COE_AGENT_INTERRUPT_CHECKPOINT_EVENT,
  buildAgentInterruptCheckpointMessage,
  buildAgentInterruptCorrectionPrompt,
  isAgentInterruptStopError,
  requestCoeAgentInterrupt,
  shouldInterruptTarget,
  type CoeAgentInterruptCheckpoint,
  type CoeAgentInterruptDetail,
} from '../lib/coeAgentInterruptContract';
import IdeEditor, { detectLanguage } from './IdeEditor';
import IdeModuleLoader, { type LoadedModule, type ModuleRuntimeProps } from './IdeModuleLoader';
import './IdeWorkspace.css';
import IdeOrchestraPanel, { type OrchestraLiveAssignment } from './IdeOrchestraPanel';
import { useTranslation } from '../i18n';
import EasySwarmLocalButton from './EasySwarmLocalButton';
import { findLocalModelConflict, localConflictMessage } from '../lib/localModelConflict';
import FullSwarmButton from './FullSwarmButton';
import { badgePrefix } from '../lib/roleBadges';
import theBeeImg from '../assets/TheBee.png';
import beeSwarmUrl from '../assets/bee_swarm.wav';

type TauriEventPayload<T> = { payload: T };
type ConductorTier = 'budget' | 'balanced' | 'performance';
type ConductorRoute = ReturnType<typeof getModelRouteInfo>['route'];

interface IdeToolModelSuggestion {
  model_id: string | null;
  label: string;
  reason: string;
}

interface IdeModelToolReadiness {
  model_id: string;
  display_name: string;
  model_name: string;
  provider_type: string;
  source_class: string;
  registry_profile_id: string | null;
  mode_label: string;
  ide_tool_mode: string;
  tool_calling_status: string;
  certification_level: string;
  can_start_agent: boolean;
  can_write: boolean;
  warning_required: boolean;
  warning_title: string;
  warning_message: string;
  evidence_label: string;
  evidence_notes: string | null;
  recommended_local_model: IdeToolModelSuggestion | null;
  recommended_online_model: IdeToolModelSuggestion | null;
  fallback_action_label: string;
}

type IdeModelToolRouteKind =
  | 'native_tool_agent'
  | 'printed_tool_fallback'
  | 'guarded_tool_trial'
  | 'chat_coding_only'
  | 'missing_or_blocked'
  | 'checking';

interface IdeModelToolRouteInfo {
  kind: IdeModelToolRouteKind;
  roleLabel: string;
  detail: string;
  canStartAgent: boolean;
  canWrite: boolean;
  priority: number;
}

interface ChatOnlyModelPrompt {
  modelId: string;
  modelName: string;
  reason: 'failure' | 'marked';
  message: string;
}

interface OllamaGenerationProbe {
  ok: boolean;
  message: string;
  response_preview?: string | null;
  latency_ms: number;
}

interface LocalModelProbeState {
  status: 'checking' | 'ready' | 'failed';
  message: string;
  latencyMs?: number;
}

const IDE_CHAT_ONLY_MODEL_STORAGE_KEY = 'ide_chat_only_model_ids';

function readChatOnlyModelIds(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(IDE_CHAT_ONLY_MODEL_STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeChatOnlyModelIds(ids: string[]) {
  localStorage.setItem(IDE_CHAT_ONLY_MODEL_STORAGE_KEY, JSON.stringify(Array.from(new Set(ids))));
}

function rememberChatOnlyModel(modelId: string) {
  writeChatOnlyModelIds([...readChatOnlyModelIds(), modelId]);
}

function forgetChatOnlyModel(modelId: string) {
  writeChatOnlyModelIds(readChatOnlyModelIds().filter(id => id !== modelId));
}

const CONDUCTOR_WORKER_LIMIT = 5;
const CONDUCTOR_MAX_OPENROUTER_WORKERS = 1;
const CONDUCTOR_MIN_WORKERS_BY_TIER: Record<ConductorTier, number> = {
  budget: 2,
  balanced: 3,
  performance: 4,
};
const CONDUCTOR_ROUTE_ORDER: Record<ConductorTier, ConductorRoute[]> = {
  budget: ['local', 'direct', 'openrouter', 'peer'],
  balanced: ['direct', 'local', 'openrouter', 'peer'],
  performance: ['direct', 'openrouter', 'local', 'peer'],
};
const IDE_REFERENCE_TOKENS = ['@file:', '@selection', '@diagnostics', '@git-diff', '@symbol', '@folder'] as const;

function getConductorTargetWorkerCount(tier: ConductorTier, visibleSlots: number): number {
  const desired = CONDUCTOR_MIN_WORKERS_BY_TIER[tier] ?? CONDUCTOR_MIN_WORKERS_BY_TIER.balanced;
  const visibleLimit = Number.isFinite(visibleSlots) && visibleSlots > 0 ? visibleSlots : CONDUCTOR_WORKER_LIMIT;
  return Math.max(1, Math.min(CONDUCTOR_WORKER_LIMIT, visibleLimit, desired));
}

function conductorProviderKey(model: ModelRecord): string {
  const route = getModelRouteInfo(model).route;
  return route === 'openrouter' ? 'openrouter' : `${route}:${model.provider_type ?? 'unknown'}`;
}

function getConductorProviderMix(models: ModelRecord[]) {
  const counts: Record<ConductorRoute, number> = { local: 0, direct: 0, openrouter: 0, peer: 0 };
  models.forEach(model => {
    counts[getModelRouteInfo(model).route] += 1;
  });
  return counts;
}

function formatConductorProviderMix(models: ModelRecord[]): string {
  const counts = getConductorProviderMix(models);
  const parts = [
    `${counts.local} local`,
    `${counts.direct} direct API`,
    `${counts.openrouter} OpenRouter`,
    `${counts.peer} peer`,
  ];
  return `Provider mix: ${parts.join(' / ')}. OpenRouter is capped at ${CONDUCTOR_MAX_OPENROUTER_WORKERS} worker per Conductor run to avoid routed-account rate-limit bursts.`;
}

function getConductorOpenRouterOverloadMessage(models: ModelRecord[]): string | null {
  const counts = getConductorProviderMix(models);
  if (counts.openrouter <= CONDUCTOR_MAX_OPENROUTER_WORKERS) return null;
  return `This Conductor team has ${counts.openrouter} OpenRouter workers. More AI limits Conductor to ${CONDUCTOR_MAX_OPENROUTER_WORKERS} OpenRouter worker per run so OpenRouter does not take the whole burst and rate-limit the session. Use Assign Team or replace extra OpenRouter workers with direct API or local models.`;
}

function createProviderBalancedConductorTeam(
  sortedCandidates: ModelRecord[],
  tier: ConductorTier,
  maxWorkers = CONDUCTOR_WORKER_LIMIT,
): ModelRecord[] {
  const picked: ModelRecord[] = [];
  const usedProviders = new Set<string>();
  const routeCounts = getConductorProviderMix([]);
  const routeOrder = CONDUCTOR_ROUTE_ORDER[tier] ?? CONDUCTOR_ROUTE_ORDER.balanced;

  const canPick = (model: ModelRecord, requireProviderDiversity: boolean) => {
    if (picked.some(p => p.id === model.id)) return false;
    const route = getModelRouteInfo(model).route;
    if (route === 'openrouter' && routeCounts.openrouter >= CONDUCTOR_MAX_OPENROUTER_WORKERS) {
      return false;
    }
    if (requireProviderDiversity && usedProviders.has(conductorProviderKey(model))) {
      return false;
    }
    return true;
  };

  const pick = (model: ModelRecord) => {
    picked.push(model);
    usedProviders.add(conductorProviderKey(model));
    routeCounts[getModelRouteInfo(model).route] += 1;
  };

  for (const route of routeOrder) {
    if (picked.length >= maxWorkers) break;
    const next = sortedCandidates.find(model =>
      getModelRouteInfo(model).route === route && canPick(model, true)
    );
    if (next) pick(next);
  }

  for (const model of sortedCandidates) {
    if (picked.length >= maxWorkers) break;
    if (canPick(model, true)) pick(model);
  }

  for (const model of sortedCandidates) {
    if (picked.length >= maxWorkers) break;
    if (canPick(model, false)) pick(model);
  }

  return picked;
}

function canListenToTauriEvents(): boolean {
  const host = globalThis as typeof globalThis & {
    __TAURI_INTERNALS__?: { transformCallback?: unknown };
  };
  return typeof host.__TAURI_INTERNALS__?.transformCallback === 'function';
}

function listen<T = unknown>(event: string, handler: (event: TauriEventPayload<T>) => void): Promise<() => void> {
  if (!canListenToTauriEvents()) return Promise.resolve(() => {});
  return tauriListen<T>(event, handler as any)
    .then((unlisten) => () => {
      try {
        const result = (unlisten as unknown as () => unknown)();
        const maybePromise = result as { catch?: (onRejected: (error: unknown) => void) => unknown } | undefined;
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch((error) => {
            console.warn(`[IdeWorkspace] listener cleanup failed for ${event}`, error);
          });
        }
      } catch (error) {
        console.warn(`[IdeWorkspace] listener cleanup failed for ${event}`, error);
      }
    })
    .catch((error) => {
      console.warn(`[IdeWorkspace] listener registration failed for ${event}`, error);
      return () => {};
    });
}

type LlamaCppLoadLane = 'gpu' | 'cpu' | 'hybrid' | 'unknown';
type LlamaCppLoadPreference = 'auto' | 'gpu' | 'cpu' | 'hybrid' | 'low_memory';

interface LlamaCppLaunchProfileEvent {
  runtime: string;
  load_preference: string;
  load_lane: LlamaCppLoadLane;
  gpu_requested: boolean;
  offload_layers: number;
  params_b?: number | null;
  model_size_mb: number;
  model_name?: string | null;
  model_stem?: string | null;
  model_path?: string | null;
  gpu_name?: string | null;
  vram_total_mb: number;
  vram_available_mb: number;
  engine_has_gpu_backend: boolean;
  warning?: string | null;
}

interface IdeResourceSnapshot {
  vram_used_mb: number;
  vram_total_mb: number;
  vram_available_mb?: number;
  ram_used_mb: number;
  ram_total_mb: number;
  cpu_pct: number;
  active_agents: number;
  throttle_active: boolean;
  throttle_reason?: string | null;
}

interface IdeContextOverrideDraft {
  max: string;
  safe: string;
  status?: string;
  error?: string;
}

const LLAMA_CPP_LOAD_PREFERENCE_KEY = 'llama_cpp_load_preference';

const LLAMA_CPP_LOAD_PREFERENCE_OPTIONS: Array<{ value: LlamaCppLoadPreference; label: string; title: string }> = [
  { value: 'auto', label: 'Auto', title: 'More AI chooses the safest lane for this model and hardware.' },
  { value: 'gpu', label: 'GPU / VRAM', title: 'Request GPU offload for llama.cpp models.' },
  { value: 'cpu', label: 'CPU / RAM', title: 'Force CPU/RAM mode. Slower, but preserves VRAM for other workloads.' },
  { value: 'hybrid', label: 'Hybrid', title: 'Prefer GPU offload while allowing system RAM fallback.' },
  { value: 'low_memory', label: 'Low memory', title: 'Avoid GPU offload and use the most conservative local lane.' },
];

function normalizeLlamaCppLoadPreference(value?: string | null): LlamaCppLoadPreference {
  switch ((value ?? '').trim().toLowerCase()) {
    case 'gpu':
    case 'vram':
    case 'gpu_vram':
      return 'gpu';
    case 'cpu':
    case 'ram':
    case 'cpu_ram':
      return 'cpu';
    case 'hybrid':
    case 'gpu_ram':
    case 'gpu+ram':
      return 'hybrid';
    case 'low_memory':
    case 'low-memory':
    case 'lowmemory':
      return 'low_memory';
    default:
      return 'auto';
  }
}

function normalizeModelIdentity(value?: string | null): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/\.gguf$/, '')
    .replace(/[^a-z0-9]+/g, '');
}

function basenameWithoutExtension(path?: string | null): string {
  if (!path) return '';
  const normalized = path.replace(/\\/g, '/');
  const file = normalized.split('/').pop() ?? normalized;
  return file.replace(/\.gguf$/i, '');
}

function llamaCppProfileKeys(profile: LlamaCppLaunchProfileEvent): string[] {
  return [
    profile.model_name,
    profile.model_stem,
    basenameWithoutExtension(profile.model_path),
    profile.model_path,
  ]
    .map(normalizeModelIdentity)
    .filter(Boolean);
}

function modelIdentityKeys(model: ModelRecord): string[] {
  return [
    model.model_name,
    model.display_name,
    basenameWithoutExtension(model.model_name),
  ]
    .map(normalizeModelIdentity)
    .filter(Boolean);
}

function llamaCppModelSizeLabel(profile: LlamaCppLaunchProfileEvent): string {
  if (typeof profile.params_b === 'number') return `${profile.params_b.toFixed(1)}B`;
  if (profile.model_size_mb > 0) return `${(profile.model_size_mb / 1024).toFixed(1)} GB`;
  return 'unknown size';
}

function llamaCppLaneLabel(profile: LlamaCppLaunchProfileEvent): string {
  if (profile.load_lane === 'gpu') return 'GPU';
  if (profile.load_lane === 'hybrid') return 'HYBRID';
  if (profile.load_lane === 'cpu') return 'CPU';
  return 'LANE?';
}

function llamaCppLaneTitle(profile: LlamaCppLaunchProfileEvent): string {
  const vram = profile.vram_total_mb > 0
    ? `${(profile.vram_available_mb / 1024).toFixed(1)} / ${(profile.vram_total_mb / 1024).toFixed(1)} GB VRAM available`
    : 'VRAM unknown';
  const gpu = profile.gpu_name ? `GPU: ${profile.gpu_name}` : 'GPU: not detected';
  const offload = profile.offload_layers > 0
    ? `Offload: ${profile.offload_layers} layers requested`
    : 'Offload: none';
  const warning = profile.warning ? `\n${profile.warning}` : '';
  return `Runtime: ${profile.runtime}\nLoad lane: ${llamaCppLaneLabel(profile)} (${profile.load_preference})\nModel size: ${llamaCppModelSizeLabel(profile)}\n${gpu}\n${vram}\n${offload}${warning}`;
}

function formatModelMemoryMb(mb?: number | null): string {
  if (!mb || mb <= 0) return 'unknown';
  const gb = mb / 1024;
  return gb >= 10 ? `${gb.toFixed(0)} GB` : `${gb.toFixed(1)} GB`;
}

function formatResourceRatio(usedMb?: number | null, totalMb?: number | null): string {
  if (!totalMb || totalMb <= 0) return 'unknown';
  const usedLabel = usedMb && usedMb > 0 ? formatModelMemoryMb(usedMb) : '0 MB';
  return `${usedLabel} / ${formatModelMemoryMb(totalMb)}`;
}

function formatResourcePercent(value?: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
  return `${Math.max(0, value).toFixed(0)}%`;
}

function resourcePercent(usedMb?: number | null, totalMb?: number | null): number | null {
  if (!usedMb || !totalMb || totalMb <= 0) return null;
  return Math.max(0, Math.min(100, (usedMb / totalMb) * 100));
}

function formatModelContextTokens(tokens?: number | null): string {
  if (!tokens || tokens <= 0) return 'unknown';
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1)}K tokens` : `${tokens} tokens`;
}

function defaultSafeContextTokens(maxTokens?: number | null): number | null {
  if (!maxTokens || maxTokens <= 0) return null;
  return Math.max(1024, Math.round(maxTokens * 0.85));
}

function buildContextOverrideDraft(model: ModelRecord): IdeContextOverrideDraft {
  const max = model.max_context_tokens ?? null;
  const safe = model.effective_context_tokens ?? defaultSafeContextTokens(max);
  return {
    max: max ? String(max) : '',
    safe: safe ? String(safe) : '',
  };
}

function getModelContextBudgetTokens(model: ModelRecord): number | null {
  const budget = model.effective_context_tokens
    ?? defaultSafeContextTokens(model.max_context_tokens)
    ?? model.max_context_tokens
    ?? null;
  return budget && budget > 0 ? budget : null;
}

function getIdeContextBudgetForModels(models: ModelRecord[]): number | null {
  const budgets = models
    .map(model => getModelContextBudgetTokens(model))
    .filter((budget): budget is number => typeof budget === 'number' && Number.isFinite(budget) && budget > 0);
  return budgets.length > 0 ? Math.min(...budgets) : null;
}

function formatAgentTokensPerSecond(outputTokens: number, elapsedSecs: number): string {
  if (!Number.isFinite(outputTokens) || outputTokens <= 0 || !Number.isFinite(elapsedSecs) || elapsedSecs <= 0) {
    return '0 tok/s';
  }
  const rate = outputTokens / Math.max(1, elapsedSecs);
  if (rate >= 100) return `${rate.toFixed(0)} tok/s`;
  if (rate >= 10) return `${rate.toFixed(1)} tok/s`;
  return `${rate.toFixed(2)} tok/s`;
}

function getAgentContextUsageLevel(usedTokens: number, budgetTokens: number | null): 'ok' | 'warn' | 'danger' | 'unknown' {
  if (!budgetTokens || budgetTokens <= 0) return 'unknown';
  const pct = (Math.max(0, usedTokens) / budgetTokens) * 100;
  if (pct >= 90) return 'danger';
  if (pct >= 70) return 'warn';
  return 'ok';
}

function formatAgentContextUsage(usedTokens: number, budgetTokens: number | null): string {
  const used = Math.max(0, usedTokens);
  if (!budgetTokens || budgetTokens <= 0) {
    return `Context ${used.toLocaleString()} / unknown`;
  }
  const pct = Math.min(999, Math.round((used / budgetTokens) * 100));
  return `Context ${used.toLocaleString()} / ${budgetTokens.toLocaleString()} (${pct}%)`;
}

function formatAgentLatencyMs(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return 'TTFT --';
  if (ms < 1000) return `TTFT ${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  return `TTFT ${seconds < 10 ? seconds.toFixed(1) : seconds.toFixed(0)}s`;
}

function formatAgentProviderContext(tokens: number | null): string {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return 'Provider ctx --';
  return `Provider ctx ${Math.round(tokens).toLocaleString()}`;
}

function estimateParamsBFromModelText(text?: string | null): number | null {
  const match = (text ?? '').replace(/[_-]+/g, ' ').match(/(?:^|\s)(\d+(?:\.\d+)?)\s*b(?:\s|$)/i);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function modelRuntimeLabel(model: ModelRecord): string {
  if (model.provider_type === 'llama_cpp' || isBitNet(model.model_name)) return 'llama.cpp';
  if (model.provider_type === 'ollama') return 'Ollama';
  if (model.provider_type === 'lm_studio') return 'LM Studio';
  if (model.source_class === 'online_api') return 'API';
  if (model.source_class === 'p2p_friend_share') return 'Peer';
  return model.provider_type || model.source_class || 'other';
}

interface ContextFile {
  name: string;
  path: string;
  size: number;
  content?: string;
}

function normalizeContextPath(pathValue: string): string {
  return pathValue.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function contextFileStorageSnapshot(files: ContextFile[]): ContextFile[] {
  return files.map(({ name, path, size }) => ({ name, path, size }));
}

/** A plan / roadmap file the Conductor reads privately — invisible to sub-agents. */
interface ConductorFile {
  name: string;
  path: string;
}

/** Context scope modes for IDE context injection (ROADMAP Phase 2). */
type ContextScope = 'current_file' | 'entire_project' | 'custom' | 'none';

interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number | null;
}

interface TerminalEntry {
  type: 'command' | 'output' | 'error';
  text: string;
  durationMs?: number;
  status?: 'running' | 'ok' | 'error';
}

interface GitChangedFile {
  path: string;
  index_status: string;
  worktree_status: string;
  bucket: 'staged' | 'unstaged' | 'untracked' | 'conflict' | string;
}

interface GitStatusSnapshot {
  is_repo: boolean;
  branch: string;
  uncommitted_changes: boolean;
  dirty_count: number;
  staged_count: number;
  unstaged_count: number;
  untracked_count: number;
  conflict_count: number;
  changed_files: GitChangedFile[];
}

interface GitBranchSummary {
  name: string;
  current: boolean;
}

interface GitInstallStatus {
  installed: boolean;
  executable_path: string | null;
  version: string | null;
  setup_hint: string;
}

interface GitIdentity {
  user_name: string | null;
  user_email: string | null;
}

interface GitRemoteSummary {
  name: string;
  fetch_url: string;
  push_url: string | null;
  host: string | null;
  owner_repo: string | null;
  kind: string;
}

interface GitRemoteStatus {
  remotes: GitRemoteSummary[];
  upstream_branch: string | null;
  ahead: number | null;
  behind: number | null;
  has_remote: boolean;
}

interface GitToolAvailability {
  git_installed: boolean;
  git_path: string | null;
  ssh_installed: boolean;
  gh_installed: boolean;
  credential_helper: string | null;
}

interface GitPushPreflight {
  safe: boolean;
  warnings: string[];
  blocked_paths: string[];
  oversized_paths: string[];
}

interface GitHubTokenStatus {
  configured: boolean;
  key_hint: string | null;
  key_store_available: boolean;
  setup_hint: string;
}

interface GitHubPullRequestResult {
  url: string;
  number: number | null;
  owner_repo: string;
  head_branch: string;
  base_branch: string;
}

interface WorkspaceSearchResult {
  path: string;
  name: string;
  line: number;
  column: number;
  preview: string;
  matchText: string;
  start: number;
}

interface WorkspaceReplacePreview {
  result: WorkspaceSearchResult;
  before: string;
  after: string;
}

interface TerminalSessionMeta {
  id: string;
  name: string;
}

interface IdeTaskRecord {
  id: string;
  title: string;
  status: 'planned' | 'running' | 'blocked' | 'needs_review' | 'done';
  files: string[];
  commands: string[];
  prompt: string;
  createdAt: string;
  updatedAt: string;
}

interface VisualEvidenceItem {
  id: string;
  path: string;
  route: string;
  viewport: string;
  timestamp: string;
  labels: string[];
  note: string;
}

interface VisualUiAuditIssue {
  id: string;
  severity: 'ok' | 'warn' | 'error';
  label: string;
  detail: string;
}

interface ModelCompetencyProfile {
  modelName: string;
  runs: number;
  toolRuns: number;
  editRuns: number;
  stoppedEarly: number;
  errors: number;
  avgToolCalls: number;
  lastSeen: string;
}

interface BoundaryEvaluation {
  is_valid: boolean;
  errors: string[];
  offending_files: string[];
}

export interface ParsedFileWrite {
  path: string;
  content: string;
  applied: boolean;
  inferred?: boolean; // true = path was guessed from language/active file, not explicit [FILE:]
  applyError?: string;
}

export interface IdeMessage {
  id: string;
  role: 'user' | 'assistant';
  modelId?: string;
  modelName?: string;
  content: string;
  streaming: boolean;
  error?: string;
  fileWrites?: ParsedFileWrite[];
}

// ── Agent Loop types ──────────────────────────────────────────────────────────
interface AgentToolCall {
  call_id: string;
  tool_name: string;
  modelId?: string;
  modelName?: string;
  input: string;
  result?: string;
  is_error?: boolean;
  truncated?: boolean;
  expanded: boolean;
}

interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  modelId?: string;
  modelName?: string;
  agentRole?: string;
  toolCalls?: AgentToolCall[];
  fileWrites?: ParsedFileWrite[];
}

type FileWriteSource = 'ide' | 'agent';

interface PendingFileWriteItem extends ParsedFileWrite {
  msgId: string;
  fileIdx: number;
  source: FileWriteSource;
}

type CenterView = 'editor' | 'agent' | 'tools' | 'plugins' | 'source';

interface AgentRunTraceItem {
  id: string;
  sessionId: string;
  kind: 'run_start' | 'tool_call' | 'tool_result' | 'turn_stats' | 'done' | 'error';
  modelName?: string;
  at: string;
  elapsedMs: number;
  label: string;
  detail?: string;
}

interface SessionToolSummary {
  name: string;
  description: string;
  script: string;
  session_id: string;
  source?: string;
  approved_at?: string;
  version?: string;
  author_model?: string;
  permissions?: string[];
  tests?: string[];
  hash?: string;
  changelog?: string;
  trust_label?: string;
  enabled?: boolean;
}

interface WorkspaceHealthItem {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'error';
  detail: string;
}

interface IdeCommandPaletteCommand {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

const IDE_TOOL_INSPECTOR_SESSION = 'IDE_TOOL_INSPECTOR_SESSION';

const GOVERNED_IDE_TOOL_CATALOG = [
  { group: 'Workspace', tools: 'read_file / write_file / list_dir', detail: 'Scoped file read, write, create, and tree inspection.' },
  { group: 'Search', tools: 'grep / search_index / search_concepts', detail: 'Fast code and concept search across the selected workspace.' },
  { group: 'Diagnostics', tools: 'get_diagnostics / find_definition / get_hover', detail: 'Monaco and LSP-backed code intelligence where available.' },
  { group: 'Terminal', tools: 'run_command', detail: 'Governed commands with policy, timeout, cancellation, audit, and approval flow.' },
  { group: 'Browser', tools: 'webview2_navigate / screenshot / extract_text', detail: 'COE-aware browsing and UI verification through the app bridge.' },
  { group: 'Memory', tools: 'agent_note / update_project_memory', detail: 'Durable findings, lessons, and run memory for future project sessions.' },
] as const;

const LOCAL_TOOL_CALL_CONFORMANCE = [
  { label: 'Native tool calling', detail: 'Direct APIs such as DeepSeek and OpenAI can call tools natively.' },
  { label: 'Printed tool recovery', detail: 'Local models without native tool calling are parsed conservatively and limited to core coding tools.' },
  { label: 'Tool-calling uncertain', detail: 'Models such as qwen2.5-coder:14b may need the fallback path instead of native tool calls.' },
] as const;

const IDE_PROJECT_SNIPPETS = [
  {
    id: 'web-app',
    label: 'Web App',
    prompt: 'Build a polished web app. Inspect the project, identify the framework, implement the requested feature, run the narrowest useful validation, and summarize files changed.',
  },
  {
    id: 'tauri-app',
    label: 'Tauri App',
    prompt: 'Work as a Tauri desktop engineer. Keep frontend and Rust command boundaries clear, avoid broad filesystem scope changes, and validate the narrowest affected surface.',
  },
  {
    id: 'game',
    label: 'Game',
    prompt: 'Build a playable game loop with clear controls, scoring, restart behavior, polished visual states, and a quick manual test path. Do not stop at scaffolding.',
  },
  {
    id: 'bugfix',
    label: 'Bug Fix',
    prompt: 'Reproduce the bug from the current project context, find the smallest safe fix, update or add a focused test when practical, and explain the residual risk.',
  },
] as const;

const IDE_AUTOPILOT_TOOLING_GUIDANCE = [
  'call the IDE tools directly',
  'Prefer native tool calls',
  'output exactly one real JSON object for one available file, search, diagnostic, browser, or run action with all required arguments',
  'handoff notes, memory probes, tool-authoring requests',
  'no markdown fence, no examples, no placeholders',
  'scaffolding is not completion',
  'Hello World must be followed by real requested behavior',
  'No project folder is open. Open a folder in the Explorer before running the IDE agent.',
] as const;

/** B5-1: Return the filename component of a path (last segment). */
function basename(p: string): string { return p.split(/[/\\]/).pop() ?? p; }

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function simpleGlobMatch(pathValue: string, globList: string): boolean {
  const normalized = pathValue.replace(/\\/g, '/').toLowerCase();
  const globs = globList
    .split(',')
    .map(item => item.trim().replace(/\\/g, '/').toLowerCase())
    .filter(Boolean);
  if (globs.length === 0) return true;
  return globs.some(glob => {
    if (glob === '*') return true;
    if (glob.startsWith('*.')) return normalized.endsWith(glob.slice(1));
    if (glob.includes('*')) {
      const pattern = new RegExp(`^${glob.split('*').map(escapeRegExp).join('.*')}$`);
      return pattern.test(normalized);
    }
    return normalized.includes(glob);
  });
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '-';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
}

function diffRowsFromUnified(diffText: string): Array<{ left: string; right: string; kind: 'add' | 'del' | 'context' | 'meta' }> {
  const rows: Array<{ left: string; right: string; kind: 'add' | 'del' | 'context' | 'meta' }> = [];
  diffText.split('\n').forEach(line => {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') || line.startsWith('diff ')) {
      rows.push({ left: line, right: line, kind: 'meta' });
    } else if (line.startsWith('+')) {
      rows.push({ left: '', right: line.slice(1), kind: 'add' });
    } else if (line.startsWith('-')) {
      rows.push({ left: line.slice(1), right: '', kind: 'del' });
    } else {
      const text = line.startsWith(' ') ? line.slice(1) : line;
      rows.push({ left: text, right: text, kind: 'context' });
    }
  });
  return rows;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read dropped file.'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function getModelToolCallingWarning(modelName: string): string | null {
  const n = modelName.toLowerCase();
  if (n.includes('qwen2.5-coder') || n.includes('qwen2.5 coder') || n.includes('qwen-2.5-coder')) {
    return 'Tool-calling uncertain: this local model may print tool JSON instead of calling tools natively. DeepSeek/OpenAI-class API models are better for autopilot.';
  }
  return null;
}

function modelHasUncertainIdeToolCalling(modelName: string): boolean {
  return getModelToolCallingWarning(modelName) !== null;
}

function shouldRunOllamaGenerationProbe(model: ModelRecord): boolean {
  return model.provider_type === 'ollama';
}

function localModelInstallProofMessage(model: ModelRecord): string {
  if (model.provider_type === 'llama_cpp' || isBitNet(model.model_name)) {
    return 'Ready for IDE selection (local llama.cpp model record is installed).';
  }
  return 'Ready for IDE selection (local model record is installed).';
}

function ideReadinessCanTrialLocalAgent(readiness: IdeModelToolReadiness | undefined, model: ModelRecord | undefined): boolean {
  const hardBlockStates = new Set(['unsupported', 'not_applicable']);
  const softBlockStates = new Set(['not_installed', 'missing', 'unavailable']);
  const mode = normalizeIdeRouteValue(readiness?.ide_tool_mode);
  const status = normalizeIdeRouteValue(readiness?.tool_calling_status);
  const level = normalizeIdeRouteValue(readiness?.certification_level);
  return Boolean(
    readiness
    && model?.source_class === 'local_llm'
    && mode !== 'chat_only'
    && level !== 'chat_only'
    && !hardBlockStates.has(mode)
    && !hardBlockStates.has(status)
    && !hardBlockStates.has(level)
    && !softBlockStates.has(mode)
    && !softBlockStates.has(status)
    && !softBlockStates.has(level)
  );
}

function ideReadinessCanAttemptAgent(readiness: IdeModelToolReadiness | undefined, model: ModelRecord | undefined): boolean {
  return Boolean(readiness?.can_start_agent || ideReadinessCanTrialLocalAgent(readiness, model));
}

function ideReadinessAllowsWrite(readiness: IdeModelToolReadiness | undefined, model: ModelRecord | undefined): boolean {
  if (!readiness) return true;
  return Boolean(readiness.can_write || ideReadinessCanTrialLocalAgent(readiness, model));
}

function normalizeIdeRouteValue(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, '_');
}

function getIdeModelToolRoute(
  readiness: IdeModelToolReadiness | undefined,
  model: ModelRecord | undefined,
  markedChatOnly = false,
): IdeModelToolRouteInfo {
  if (markedChatOnly) {
    return {
      kind: 'chat_coding_only',
      roleLabel: 'Chat Coding Companion',
      detail: 'remembered as chat-coding only after an Agent Mode failure',
      canStartAgent: false,
      canWrite: false,
      priority: 90,
    };
  }

  if (!readiness) {
    return {
      kind: 'checking',
      roleLabel: 'Checking Tool Route',
      detail: 'tool readiness is still loading',
      canStartAgent: true,
      canWrite: true,
      priority: 60,
    };
  }

  const mode = normalizeIdeRouteValue(readiness.ide_tool_mode);
  const status = normalizeIdeRouteValue(readiness.tool_calling_status);
  const level = normalizeIdeRouteValue(readiness.certification_level);
  const label = normalizeIdeRouteValue(readiness.mode_label);
  const softBlockedStates = new Set(['not_installed', 'missing', 'unavailable']);
  const hardBlockedStates = new Set(['unsupported', 'not_applicable']);
  const canTrial = ideReadinessCanTrialLocalAgent(readiness, model);
  const canStartAgent = Boolean(readiness.can_start_agent || canTrial);
  const canWrite = Boolean(readiness.can_write || canTrial);

  if (
    [mode, status, level].some(v => hardBlockedStates.has(v))
    || (!canTrial && [mode, status, level].some(v => softBlockedStates.has(v)))
  ) {
    return {
      kind: 'missing_or_blocked',
      roleLabel: 'Not Runnable',
      detail: readiness.warning_title || readiness.mode_label || 'this model route is not installed or unavailable',
      canStartAgent: false,
      canWrite: false,
      priority: 100,
    };
  }

  if (mode === 'chat_only' || level === 'chat_only' || (!canStartAgent && !canTrial)) {
    return {
      kind: 'chat_coding_only',
      roleLabel: 'Chat Coding Companion',
      detail: readiness.warning_message || 'can draft code in chat but cannot run IDE tools',
      canStartAgent: false,
      canWrite: false,
      priority: 90,
    };
  }

  const isNative =
    mode.includes('native_tool') ||
    level.includes('certified_native_tool_agent') ||
    level.includes('online_provider_tools') ||
    status.includes('provider_route') ||
    label.includes('native_tool_agent') ||
    label.includes('certified_native_tool_agent');
  if (isNative) {
    return {
      kind: 'native_tool_agent',
      roleLabel: 'Native Tool Agent',
      detail: readiness.evidence_label || readiness.mode_label || 'uses provider/native IDE tool calls',
      canStartAgent,
      canWrite,
      priority: 0,
    };
  }

  const isPrintedFallback =
    mode.includes('printed_tool_fallback') ||
    level.includes('guarded_tool_fallback') ||
    label.includes('guarded_tool_fallback') ||
    label.includes('printed_tool_fallback') ||
    readiness.warning_message.toLowerCase().includes('guarded fallback');
  if (isPrintedFallback) {
    return {
      kind: 'printed_tool_fallback',
      roleLabel: 'Printed Tool Fallback',
      detail: 'uses guarded printed JSON tool fallback when native tool calls are not certified',
      canStartAgent,
      canWrite,
      priority: 10,
    };
  }

  return {
    kind: 'guarded_tool_trial',
    roleLabel: 'Guarded Tool Trial',
    detail: readiness.evidence_label || 'unverified route; More AI will try tools and downgrade only on real failure',
    canStartAgent,
    canWrite,
    priority: 20,
  };
}

function pickPrimaryToolAgentId(
  ids: string[],
  readinessById: Record<string, IdeModelToolReadiness>,
  models: ModelRecord[],
  chatOnlyIds: ReadonlySet<string>,
): string | null {
  return ids
    .map((id, index) => {
      const model = models.find(m => m.id === id);
      const route = getIdeModelToolRoute(readinessById[id], model, chatOnlyIds.has(id));
      return { id, index, route };
    })
    .filter(entry => entry.route.canStartAgent)
    .sort((a, b) => a.route.priority - b.route.priority || a.index - b.index)[0]?.id ?? null;
}

function summarizeAgentToolProgress(messages: AgentMessage[]) {
  const toolCalls = messages.flatMap(msg => msg.toolCalls ?? []);
  const successfulToolCalls = toolCalls.filter(tc => !tc.is_error && tc.result !== undefined);
  const successfulWrites = successfulToolCalls.filter(tc => tc.tool_name === 'write_file');
  return {
    toolCalls: toolCalls.length,
    successfulToolCalls: successfulToolCalls.length,
    successfulWrites: successfulWrites.length,
  };
}

function renderMarkdownPreviewLine(line: string, index: number): React.ReactNode {
  const heading = /^(#{1,4})\s+(.+)$/.exec(line);
  if (heading) {
    const level = heading[1].length;
    const tag = `h${Math.min(level, 4)}` as 'h1' | 'h2' | 'h3' | 'h4';
    return React.createElement(tag, { key: index }, heading[2]);
  }
  if (/^\s*```/.test(line)) {
    return <pre key={index} className="ide-markdown-preview-code">{line}</pre>;
  }
  const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
  if (bullet) {
    return <p key={index} className="ide-markdown-preview-list">- {bullet[1]}</p>;
  }
  const quote = /^\s*>\s?(.+)$/.exec(line);
  if (quote) {
    return <blockquote key={index}>{quote[1]}</blockquote>;
  }
  if (!line.trim()) {
    return <div key={index} className="ide-markdown-preview-spacer" />;
  }
  return <p key={index}>{line}</p>;
}

function formatAgentMessageForCopy(msg: AgentMessage): string {
  const name = msg.role === 'user'
    ? 'You'
    : `${msg.modelName ?? msg.modelId ?? 'Agent'}${msg.agentRole ? ` - ${msg.agentRole}` : ''}`;
  const toolDetails = (msg.toolCalls ?? []).length > 0
    ? `\n\nTool Calls:\n\n${(msg.toolCalls ?? []).map((tc, index) => formatAgentToolCallForCopy(tc, index)).join('\n\n')}`
    : '';
  return `${name}:\n${msg.text || '(no text)'}${toolDetails}`;
}

function formatMaybeJson(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '(empty)';
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return trimmed;
  }
}

function formatAgentToolCallForCopy(tc: AgentToolCall, index: number): string {
  const status = tc.is_error ? 'error' : tc.result ? 'done' : 'running';
  const lines = [
    `### Tool Call ${index + 1}: ${tc.tool_name}`,
    '',
    `- Call ID: ${tc.call_id || 'n/a'}`,
    `- Model: ${tc.modelName ?? tc.modelId ?? 'unknown'}`,
    `- Status: ${status}`,
    `- Truncated: ${tc.truncated ? 'yes' : 'no'}`,
    '',
    'Input:',
    '```json',
    formatMaybeJson(tc.input),
    '```',
  ];

  if (tc.result || tc.is_error) {
    lines.push(
      '',
      tc.is_error ? 'Error / Result:' : 'Result:',
      '```text',
      tc.result || '(no result text)',
      '```',
    );
  }

  return lines.join('\n');
}

function looksLikeNoisyPrintedToolDump(text: string): boolean {
  const printedToolNameCount = (text.match(/"name"\s*:\s*"[^"]+"/g) ?? []).length;
  return printedToolNameCount >= 4;
}

function isExplicitAgentContinuationPrompt(text: string): boolean {
  const n = text.toLowerCase();
  const buildWords = ['make', 'build', 'program', 'develop'];
  return (
    /\bcontinue\b/.test(n) ||
    /\bkeep going\b/.test(n) ||
    /\bfinish\b/.test(n) ||
    /\buntil complete\b/.test(n) ||
    buildWords.some(word => n.includes(word))
  );
}

function shortTraceDetail(detail?: string): string {
  if (!detail) return '';
  return detail.length > 220 ? `${detail.slice(0, 220)}...` : detail;
}

/** B5-1: Convert a tool call into a plain-English description of what's happening now. */
function toolCallToAction(tool: string, inputJson: string): string {
  try {
    const inp = JSON.parse(inputJson);
    switch (tool) {
      case 'read_file':       return `Reading ${basename(inp.path ?? '')}…`;
      case 'write_file':      return `Writing ${basename(inp.path ?? '')}…`;
      case 'outline_file':    return `Outlining ${basename(inp.path ?? '')}…`;
      case 'list_dir':        return `Listing ${inp.path || 'root'}…`;
      case 'grep':            return `Searching "${(inp.pattern ?? '').slice(0, 40)}"…`;
      case 'git_status':      return 'Checking git status…';
      case 'git_diff':        return 'Reading git diff…';
      case 'get_diagnostics': return 'Running diagnostics…';
      case 'run_command':     return `Running: ${(inp.command ?? '').slice(0, 50)}…`;
      case 'agent_note':      return 'Saving note…';
      case 'query_ledger':    return 'Querying event ledger…';
      case 'webview2_navigate': return `Browsing ${(inp.url ?? '').slice(0, 50)}…`;
      case 'search_concepts': return `Concept search: "${(inp.query ?? '').slice(0, 40)}"…`;
      case 'define_session_tool': return `Proposing tool: ${inp.name ?? ''}…`;
      default:                return `${tool}…`;
    }
  } catch { return `${tool}…`; }
}

/** B3-2: Map a tool name to a human-readable phase label for the stats bar. */
function toolNameToPhase(tool: string): string {
  if (['git_status', 'git_diff', 'get_diagnostics', 'query_ledger'].includes(tool)) return '🔍 Orienting';
  if (['outline_file', 'list_dir', 'grep'].includes(tool)) return '🗺 Mapping';
  if (tool === 'read_file') return '📖 Reading';
  if (tool === 'write_file') return '✍ Writing';
  if (tool === 'run_command') return '⚡ Running';
  if (['agent_note', 'post_agent_note', 'message_next_agent'].includes(tool)) return '📝 Noting';
  if (['webview2_navigate', 'webview2_screenshot', 'webview2_extract_text'].includes(tool)) return '🌐 Browsing';
  if (tool === 'search_concepts') return '🔮 Concept';
  if (tool === 'define_session_tool') return '⚡ Extending';
  return '🔧 Working';
}

// ── A2-1: Model capability badge ─────────────────────────────────────────────

interface CapBadge { label: string; cls: string; title: string; }

/**
 * Derive a capability badge from a model name string — no DB required.
 * Priority: Reasoning → Limited → Agent-Ready → Fast → null (unknown).
 */
function modelCapabilityBadge(modelName: string): CapBadge | null {
  const n = modelName.toLowerCase();
  if (modelHasUncertainIdeToolCalling(modelName)) {
    return {
      label: 'Tool-calling uncertain',
      cls: 'cap-badge--tool-uncertain',
      title: getModelToolCallingWarning(modelName) ?? 'This model may need the printed-tool fallback path in IDE Agent mode.',
    };
  }
  // Reasoning: extended-thinking models (check first — o3-mini is fast but still reasoning)
  if (/\bo[13]\b|deepseek-r1|qwq|-thinking/.test(n)) {
    return { label: '🧠 Reasoning', cls: 'cap-badge--reasoning', title: 'Extended reasoning model — excellent for complex analysis' };
  }
  // Limited: very small models unlikely to handle multi-step tool use well
  if (/\b0\.[0-9]b\b|\b1[._]?[05]?b\b|tiny|nano/.test(n)) {
    return { label: '⚠ Limited', cls: 'cap-badge--limited', title: 'Very small model — may struggle with multi-step agent tasks' };
  }
  // Agent-Ready: frontier instruction-following models
  if (n.includes('claude') || n.includes('gpt-4') || n.includes('gemini-1.5') ||
      n.includes('gemini-2') || n.includes('deepseek') || n.includes('mistral-large') ||
      n.includes('command-r-plus') || n.includes('mixtral-8x22') ||
      /llama-3\.[123].*(?:70|405)b/.test(n) ||
      /qwen2\.5.*(?:72|coder)/.test(n)) {
    return { label: '🤖 Agent-Ready', cls: 'cap-badge--agent', title: 'Full instruction-following — recommended for agent mode' };
  }
  // Fast: smaller quantized models adequate for simple queries
  if (n.includes('flash') || n.includes('mini') || n.includes('small') ||
      n.includes('phi-3') || n.includes('phi-4') || n.includes('gemma') ||
      /\b[3-9]b\b/.test(n)) {
    return { label: '⚡ Fast', cls: 'cap-badge--fast', title: 'Fast smaller model — adequate for simple tasks, limited for complex agent work' };
  }
  return null;
}

/** K1-2 / K1-4: Parse <uncertain> tags in agent text and render amber inline callouts.
 *  K1-4: When onInvestigate is supplied, an "Investigate →" button appears on each callout.
 *  Clicking it prefills the prompt with a verification request for that uncertain claim. */
function renderAgentText(text: string, onInvestigate?: (content: string) => void): React.ReactNode {
  const regex = /<uncertain(?:\s+reason=['"]([^'"<>]*?)['"])?>([\s\S]*?)<\/uncertain>/g;
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  let match;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) parts.push(text.slice(lastIdx, match.index));
    const reason = match[1] ?? '';
    const content = match[2] ?? '';
    parts.push(
      <span key={key++} className="agent-uncertain" title={reason ? `Low confidence: ${reason}` : 'Low confidence'}>
        ⚠ <em>{content}</em>
        {onInvestigate && (
          <button
            className="agent-uncertain-investigate"
            title="Pre-fill a follow-up prompt to verify this claim with tools and memory"
            onClick={e => {
              e.stopPropagation();
              onInvestigate(content.trim());
            }}
          >
            Investigate →
          </button>
        )}
      </span>
    );
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < text.length) parts.push(text.slice(lastIdx));
  if (parts.length === 0) return text;
  if (parts.length === 1 && typeof parts[0] === 'string') return parts[0] as string;
  return <>{parts}</>;
}

/** B3-3: Group consecutive tool calls of the same type. Groups of > 3 get a collapsed header. */
type ToolCallItem =
  | { kind: 'single'; tc: AgentToolCall }
  | { kind: 'group'; toolName: string; calls: AgentToolCall[]; groupKey: string };

function groupToolCalls(calls: AgentToolCall[], msgId: string): ToolCallItem[] {
  const result: ToolCallItem[] = [];
  let i = 0;
  while (i < calls.length) {
    const name = calls[i].tool_name;
    let j = i + 1;
    while (j < calls.length && calls[j].tool_name === name) j++;
    const count = j - i;
    if (count > 3) {
      result.push({ kind: 'group', toolName: name, calls: calls.slice(i, j), groupKey: `${msgId}:${name}:${i}` });
    } else {
      for (let k = i; k < j; k++) result.push({ kind: 'single', tc: calls[k] });
    }
    i = j;
  }
  return result;
}

// ── C6-2: Structured audit report parser ─────────────────────────────────────

interface AuditSection {
  emoji: string;
  heading: string;
  findings: string[];
}

/** Detect and parse the structured audit report format (C6-1 system prompt). */
function parseAuditReport(text: string): AuditSection[] | null {
  // Must have at least two of our required section headers
  const hasErrors   = text.includes('## 🔴') || text.includes('## \u{1f534}');
  const hasSections = text.includes('## 🟡') || text.includes('## 🔵')
                   || text.includes('## 💡') || text.includes('## 🔒');
  if (!hasErrors || !hasSections) return null;

  const sections: AuditSection[] = [];
  const parts = text.split(/^## /m);
  for (const part of parts) {
    if (!part.trim()) continue;
    const newlineIdx = part.indexOf('\n');
    const heading    = newlineIdx >= 0 ? part.slice(0, newlineIdx).trim() : part.trim();
    const body       = newlineIdx >= 0 ? part.slice(newlineIdx + 1).trim() : '';

    // Only parse our severity-emoji headings
    const emojiMatch = heading.match(/^(🔴|🟡|🔵|🔒|💡)/u);
    if (!emojiMatch) continue;

    const emoji    = emojiMatch[1];
    const title    = heading.replace(/^(🔴|🟡|🔵|🔒|💡)\s*/u, '').trim();
    const findings = body.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    if (findings.length > 0) {
      sections.push({ emoji, heading: title, findings });
    }
  }
  return sections.length >= 2 ? sections : null;
}

const LANG_EXT_MAP: Record<string, string> = {
  typescript: 'ts', javascript: 'js', tsx: 'tsx', jsx: 'jsx',
  python: 'py', rust: 'rs', go: 'go', java: 'java', kotlin: 'kt',
  cpp: 'cpp', 'c++': 'cpp', c: 'c', csharp: 'cs', 'c#': 'cs',
  css: 'css', scss: 'scss', html: 'html', xml: 'xml',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml',
  sql: 'sql', bash: 'sh', shell: 'sh', sh: 'sh', powershell: 'ps1',
  markdown: 'md', swift: 'swift', ruby: 'rb', php: 'php',
};

function inferPath(lang: string, activeFilePath: string | undefined, blockIdx: number): string {
  const ext = (LANG_EXT_MAP[lang.toLowerCase()] ?? lang.toLowerCase()) || 'txt';
  // If active file's extension matches the language, suggest the active file
  if (activeFilePath) {
    const activeExt = activeFilePath.split('.').pop()?.toLowerCase() ?? '';
    if (activeExt === ext) return activeFilePath;
  }
  return blockIdx === 0 ? `output.${ext}` : `output-${blockIdx + 1}.${ext}`;
}

/**
 * Parse [FILE: path] blocks (tool-calling models) AND standard markdown code
 * blocks (chat-only models that ignore the [FILE:] format instruction).
 * Standard code blocks get inferred=true so the UI shows an editable path field.
 */
function parseFileWrites(text: string, activeFilePath?: string): Omit<ParsedFileWrite, 'applied'>[] {
  const results: Omit<ParsedFileWrite, 'applied'>[] = [];

  // Pass 1: explicit [FILE: path] blocks — tool-calling model output
  const fileTagRe = /\[FILE:\s*([^\]\n]+)\]\s*\n```[^\n]*\n([\s\S]*?)```/g;
  const taggedRanges: Array<[number, number]> = [];
  let m: RegExpExecArray | null;
  while ((m = fileTagRe.exec(text)) !== null) {
    const path = m[1].trim();
    const content = m[2].replace(/\n$/, '');
    if (path) {
      results.push({ path, content });
      taggedRanges.push([m.index, m.index + m[0].length]);
    }
  }

  // Pass 2: standard code blocks — chat-only model output
  // Skip blocks that were already captured above, and skip tiny/empty blocks.
  const codeBlockRe = /```(\w+)?\n([\s\S]*?)```/g;
  let blockIdx = 0;
  while ((m = codeBlockRe.exec(text)) !== null) {
    const blockStart = m.index;
    const blockEnd = blockStart + m[0].length;
    // Skip if inside or immediately after a [FILE:] block (already captured)
    if (taggedRanges.some(([s, e]) => blockStart >= s - 10 && blockEnd <= e + 10)) continue;
    const lang = m[1] ?? '';
    const content = m[2].replace(/\n$/, '').trim();
    // Skip empty blocks, blocks with no real code, and non-code languages
    if (!content || content.split('\n').length < 2) continue;
    if (['text', 'plaintext', 'output', 'console', 'log', 'terminal'].includes(lang.toLowerCase())) continue;
    const path = inferPath(lang, activeFilePath, blockIdx);
    results.push({ path, content, inferred: true });
    blockIdx++;
  }

  return results;
}

function inferRequestedFilePathFromText(text: string): string | null {
  const ext = 'html|htm|css|js|jsx|ts|tsx|json|md|txt|py|rs|go|java|cs|cpp|c|yaml|yml|toml|sql|ps1|sh';
  const patterns = [
    new RegExp(`\\b(?:called|named|save(?:d)? as|write|create|make|build)\\s+["'\`]?([A-Za-z0-9][A-Za-z0-9 _./\\\\-]{0,120}\\.(?:${ext}))["'\`]?`, 'i'),
    new RegExp(`["'\`]([A-Za-z0-9][A-Za-z0-9 _./\\\\-]{0,120}\\.(?:${ext}))["'\`]`, 'i'),
    new RegExp(`\\b([A-Za-z0-9][A-Za-z0-9_.\\\\/-]{0,120}\\.(?:${ext}))\\b`, 'i'),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match?.[1]) continue;
    const candidate = match[1]
      .trim()
      .replace(/^(?:a|an|the)\s+/i, '')
      .replace(/^["'`]+|["'`]+$/g, '')
      .replace(/[.,;:)\]}]+$/g, '')
      .replace(/\\/g, '/');
    if (!candidate || candidate.includes('..') || /^[a-z][a-z0-9+.-]*:/i.test(candidate)) continue;
    return candidate;
  }
  return null;
}

function applyRequestedPathToInferredWrites(
  writes: Omit<ParsedFileWrite, 'applied'>[],
  requestedFilePath: string | null,
): Omit<ParsedFileWrite, 'applied'>[] {
  if (!requestedFilePath) return writes;
  let used = false;
  return writes.map((fw) => {
    if (used) return fw;
    const inferredOutputName = /^output(?:-\d+)?\.[a-z0-9]+$/i.test(fw.path);
    if (!fw.inferred && !inferredOutputName) return fw;
    used = true;
    return { ...fw, path: requestedFilePath, inferred: true };
  });
}

function normalizeWorkspaceRelativeFilePath(filePath: string, workspacePath: string): string {
  const rawPath = filePath.trim().replace(/^["']|["']$/g, '');
  if (!rawPath) throw new Error('File path is empty.');
  if (rawPath.includes('\0')) throw new Error('File path contains an invalid character.');

  const workspace = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
  let normalizedPath = rawPath.replace(/\\/g, '/');
  if (/^file:\/+/i.test(normalizedPath)) {
    normalizedPath = normalizedPath.replace(/^file:\/+/i, '');
    if (/^[a-zA-Z]\//.test(normalizedPath)) {
      normalizedPath = `${normalizedPath[0]}:/${normalizedPath.slice(2)}`;
    }
  }

  const isWindowsAbsolute = /^[a-zA-Z]:\//.test(normalizedPath);
  const isUncPath = normalizedPath.startsWith('//');
  const isUnixAbsolute = normalizedPath.startsWith('/');
  let relativePath = normalizedPath;

  if (isWindowsAbsolute) {
    if (!normalizedPath.toLowerCase().startsWith(`${workspace.toLowerCase()}/`)) {
      throw new Error(`Absolute path is outside the active workspace: ${rawPath}`);
    }
    relativePath = normalizedPath.slice(workspace.length + 1);
  } else if (isUncPath || isUnixAbsolute) {
    throw new Error(`Absolute paths are not allowed for IDE file writes: ${rawPath}`);
  }

  relativePath = relativePath.replace(/^\.\/+/, '').replace(/^\/+/, '');
  const parts = relativePath.split('/').filter(Boolean);
  if (parts.length === 0) throw new Error('File path is empty.');
  if (parts.some(part => part === '..')) {
    throw new Error(`Parent-directory segments are not allowed: ${rawPath}`);
  }
  if (/^[a-zA-Z]:/.test(parts[0])) {
    throw new Error(`Drive-qualified paths must be inside the active workspace: ${rawPath}`);
  }

  return parts.join('/');
}

function stripFileBlocks(text: string): string {
  return text.replace(/\[FILE:\s*[^\]\n]+\]\s*\n```\w*\n[\s\S]*?```\n?/g, '').trim();
}

// ── C6-2: Audit Report Card component ────────────────────────────────────────
function AuditReportCard({ sections, rawText }: { sections: AuditSection[]; rawText: string }) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);

  const sectionColor: Record<string, string> = {
    '🔴': '#f87171', '🟡': '#fbbf24', '🔵': '#60a5fa', '🔒': '#a78bfa', '💡': '#4ade80',
  };

  const copyMarkdown = () => {
    navigator.clipboard.writeText(rawText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="audit-report-card">
      <div className="audit-report-header">
        <span className="audit-report-title">🔍 Audit Report</span>
        <button className="audit-copy-btn" onClick={copyMarkdown} title="Copy full report as Markdown">
          {copied ? '✓ Copied' : '📋 Copy MD'}
        </button>
      </div>
      {sections.map((sec, i) => {
        const isCollapsed = collapsed[sec.heading] ?? false;
        const color = sectionColor[sec.emoji] ?? '#9ca3af';
        return (
          <div key={i} className="audit-section">
            <button
              className="audit-section-header"
              style={{ borderLeftColor: color }}
              onClick={() => setCollapsed(prev => ({ ...prev, [sec.heading]: !isCollapsed }))}
            >
              <span style={{ color }}>{sec.emoji} {sec.heading}</span>
              <span className="audit-section-count" style={{ color }}>{sec.findings.length}</span>
              <span className="audit-section-chevron">{isCollapsed ? '▶' : '▼'}</span>
            </button>
            {!isCollapsed && (
              <div className="audit-section-body">
                {sec.findings.map((finding, j) => {
                  const sevEmoji = finding.startsWith('🔴') ? '🔴'
                    : finding.startsWith('🟡') ? '🟡'
                    : finding.startsWith('🔵') ? '🔵'
                    : null;
                  const sevColor = sevEmoji === '🔴' ? '#f87171'
                    : sevEmoji === '🟡' ? '#fbbf24'
                    : sevEmoji === '🔵' ? '#60a5fa'
                    : 'inherit';
                  return (
                    <div key={j} className="audit-finding" style={{ borderLeftColor: sevColor }}>
                      {finding}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function FileTreeNode({
  entry, workspacePath, depth, activeFilePath, peerPresence, problemCountsByPath, gitBucketsByPath, searchCountsByPath, onFileSelect, onContextMenu, onDropFiles, onDropStateChange
}: {
  entry: FileEntry; workspacePath: string; depth: number;
  activeFilePath: string | null;
  peerPresence: Record<string, { peer_id: string; peer_abbrev: string; color: string }[]>;
  problemCountsByPath?: Record<string, number>;
  gitBucketsByPath?: Record<string, string>;
  searchCountsByPath?: Record<string, number>;
  onFileSelect: (entry: FileEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  onDropFiles?: (files: File[], target: FileEntry) => void;
  onDropStateChange?: (active: boolean) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [children, setChildren] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleClick = async () => {
    if (entry.is_dir) {
      if (!isOpen && children === null) {
        try {
          const res = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: entry.path });
          setChildren(res);
        } catch (e: any) { setError(e.toString()); }
      }
      setIsOpen(!isOpen);
    } else {
      onFileSelect(entry);
    }
  };

  const isSelected = !entry.is_dir && entry.path === activeFilePath;
  const wsNormForBadges = workspacePath.replace(/\\/g, '/');
  const ptNormForBadges = entry.path.replace(/\\/g, '/');
  const relForBadges = ptNormForBadges.toLowerCase().startsWith(wsNormForBadges.toLowerCase() + '/')
    ? ptNormForBadges.slice(wsNormForBadges.length + 1)
    : ptNormForBadges;
  const problemCount = problemCountsByPath?.[relForBadges] ?? problemCountsByPath?.[entry.path] ?? 0;
  const gitBucket = gitBucketsByPath?.[relForBadges] ?? gitBucketsByPath?.[entry.path];
  const searchCount = searchCountsByPath?.[relForBadges] ?? searchCountsByPath?.[entry.path] ?? 0;

  return (
    <div>
      <div
        className={`ide-tree-item ${entry.is_dir ? 'folder' : 'file'} ${isSelected ? 'active' : ''}`}
        style={{ paddingLeft: `${depth * 1 + 0.5}rem` }}
        onClick={handleClick}
        onContextMenu={e => { e.preventDefault(); onContextMenu(e, entry); }}
        onDragEnter={e => {
          if (!onDropFiles) return;
          e.preventDefault();
          e.stopPropagation();
          onDropStateChange?.(true);
        }}
        onDragOver={e => {
          if (!onDropFiles) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={e => {
          if (!onDropFiles) return;
          e.stopPropagation();
          onDropStateChange?.(false);
        }}
        onDrop={e => {
          if (!onDropFiles) return;
          e.preventDefault();
          e.stopPropagation();
          onDropStateChange?.(false);
          const files = Array.from(e.dataTransfer.files ?? []);
          if (files.length > 0) onDropFiles(files, entry);
        }}
        title={error || entry.path}
      >
        {entry.is_dir ? (
          <>
            <span className="ide-tree-arrow">{isOpen ? '▼' : '▶'}</span>
            <span className="ide-file-icon">📁</span>
            <span className="ide-folder-name" style={{ color: error ? 'var(--error-color)' : 'inherit' }}>{entry.name}</span>
          </>
        ) : (
          <>
            <span className="ide-tree-arrow" style={{ visibility: 'hidden' }}>▶</span>
            <span className="ide-file-icon">📄</span>
            <span className="ide-file-name">{entry.name}</span>
            {problemCount > 0 && (
              <span className="ide-tree-badge ide-tree-badge--problem" title={`${problemCount} problem${problemCount === 1 ? '' : 's'}`}>
                {problemCount}
              </span>
            )}
            {searchCount > 0 && (
              <span className="ide-tree-badge ide-tree-badge--search" title={`${searchCount} search match${searchCount === 1 ? '' : 'es'}`}>
                {searchCount}
              </span>
            )}
            {gitBucket && (
              <span className={`ide-tree-badge ide-tree-badge--git ide-tree-badge--${gitBucket}`} title={`Git: ${gitBucket}`}>
                {gitBucket.slice(0, 1).toUpperCase()}
              </span>
            )}
            {(() => {
              const wsNorm = workspacePath.replace(/\\/g, '/');
              const ptNorm = entry.path.replace(/\\/g, '/');
              const rel = ptNorm.toLowerCase().startsWith(wsNorm.toLowerCase() + '/') ? ptNorm.slice(wsNorm.length + 1) : ptNorm;
              return peerPresence[rel]?.map(p => (
                <span key={p.peer_id} style={{ background: p.color, color: '#fff', borderRadius: '50%', width: 14, height: 14, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, marginLeft: 6, fontWeight: 'bold' }} title={`Viewing: ${p.peer_abbrev}`}>
                  {p.peer_abbrev.charAt(0).toUpperCase()}
                </span>
              ));
            })()}
          </>
        )}
      </div>
      {isOpen && children && (
        <div>
          {children.map(child => (
            <FileTreeNode
              key={child.path} entry={child} workspacePath={workspacePath}
              depth={depth + 1} activeFilePath={activeFilePath}
              peerPresence={peerPresence}
              problemCountsByPath={problemCountsByPath}
              gitBucketsByPath={gitBucketsByPath}
              searchCountsByPath={searchCountsByPath}
              onFileSelect={onFileSelect} onContextMenu={onContextMenu}
              onDropFiles={onDropFiles}
              onDropStateChange={onDropStateChange}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface IdeWorkspaceProps {
  onNavigateToSettings?: () => void;
  /** True only when the IDE tab is the visible/active tab in App.tsx. */
  isActiveTab?: boolean;
}

// ── 3-D: API Key Onboarding mini-component ─────────────────────────────────
const API_ONBOARDING_PROVIDERS = [
  { id: 'anthropic',  name: '🤖 Anthropic',  instructions: 'Go to console.anthropic.com → API Keys → Create Key. Paste it below.', link: 'https://console.anthropic.com/settings/keys', models: 'Agent tasks: Claude Sonnet 4. Fast chat: Claude Haiku 4.' },
  { id: 'openai',     name: '🟢 OpenAI',     instructions: 'Go to platform.openai.com → API Keys → Create new key. Paste it below.', link: 'https://platform.openai.com/api-keys', models: 'Agent tasks: GPT-4o. Fast chat: GPT-4o mini.' },
  { id: 'openrouter', name: '🌐 OpenRouter', instructions: 'Go to openrouter.ai → Keys → Create key. Get access to 300+ models.', link: 'https://openrouter.ai/keys', models: 'Agent tasks: Claude Sonnet or GPT-4o via OpenRouter. Great for trying many models.' },
  { id: 'ollama',     name: '🦙 Ollama',     instructions: 'Install Ollama from ollama.ai and pull a model (e.g. "ollama pull llama3.1"). No key needed — local only.', link: 'https://ollama.ai', models: 'Agent tasks: llama3.1:70b or qwen2.5-coder. Fast: any 8B model.' },
] as const;
type OnboardingProvider = typeof API_ONBOARDING_PROVIDERS[number]['id'];

function ApiKeyOnboarding({ onClose, onOpenSettings }: { onClose: () => void; onOpenSettings?: () => void }) {
  const [selectedProvider, setSelectedProvider] = useState<OnboardingProvider>('anthropic');
  const [keyInput, setKeyInput] = useState('');
  const [keyStatus, setKeyStatus] = useState<null | 'testing' | 'ok' | 'err'>(null);
  const [keyError, setKeyError] = useState('');
  const prov = API_ONBOARDING_PROVIDERS.find(p => p.id === selectedProvider)!;

  const saveKey = async () => {
    if (!keyInput.trim()) return;
    setKeyStatus('err');
    setKeyError('Saving API keys via this panel is currently unavailable pending backend integration. Please configure your models in Settings → Model Registry.');
  };

  return (
    <div className="ide-onboarding-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ide-onboarding-dialog" onClick={e => e.stopPropagation()}>
        <div className="ide-onboarding-header">
          <span className="ide-onboarding-title">🔑 Add API Key</span>
          <button className="ide-onboarding-close" type="button" aria-label="Close API key setup" onClick={onClose}>✕</button>
        </div>
        <div className="ide-onboarding-body">
          <div className="ide-onboarding-step-label">Step 1 — Choose provider</div>
          <div className="ide-onboarding-providers">
            {API_ONBOARDING_PROVIDERS.map(p => (
              <button
                key={p.id}
                className={`ide-onboarding-provider-btn${selectedProvider === p.id ? ' ide-onboarding-provider-btn--active' : ''}`}
                onClick={() => { setSelectedProvider(p.id); setKeyStatus(null); setKeyInput(''); }}
              >
                {p.name}
              </button>
            ))}
          </div>
          <div className="ide-onboarding-step-label">Step 2 — Get your key</div>
          <div className="ide-onboarding-instructions">
            {prov.instructions}{' '}
            <a href={prov.link} target="_blank" rel="noreferrer">Open {prov.name.split(' ').slice(1).join(' ')} →</a>
          </div>
          {prov.id !== 'ollama' && (
            <>
              <div className="ide-onboarding-step-label">Step 3 — Paste your key</div>
              <div className="ide-onboarding-input-row">
                <input
                  className="ide-onboarding-key-input"
                  type="password"
                  placeholder="sk-…"
                  value={keyInput}
                  onChange={e => { setKeyInput(e.target.value); setKeyStatus(null); }}
                  onKeyDown={e => { if (e.key === 'Enter') saveKey(); }}
                />
                <button
                  className="ide-onboarding-test-btn"
                  disabled={!keyInput.trim() || keyStatus === 'testing'}
                  onClick={saveKey}
                >
                  {keyStatus === 'testing' ? 'Saving…' : 'Save Key'}
                </button>
              </div>
              {keyStatus === 'ok' && <div className="ide-onboarding-status ide-onboarding-status--ok">✅ Key saved — select a model in the model bar to get started.</div>}
              {keyStatus === 'err' && <div className="ide-onboarding-status ide-onboarding-status--err">❌ {keyError}</div>}
            </>
          )}
          <div className="ide-onboarding-model-hint">
            <strong>Recommended for agent tasks:</strong> {prov.models}
          </div>
        </div>
        <div className="ide-onboarding-nav">
          <button className="ide-onboarding-dismiss-btn" onClick={onClose}>Done</button>
          {onOpenSettings && (
            <button className="ide-onboarding-next-btn" onClick={() => { onClose(); onOpenSettings(); }}>
              Open Full Settings →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── OrchManualModelPicker ────────────────────────────────────────────────────
// Extracted + memoized so typing in the task textarea does NOT re-render the
// model list (which can have 100+ rows). CSS :hover used instead of JS handlers.

const _orchPickerStyle = `
.orch-model-row { padding:7px 10px; cursor:pointer; display:flex; justify-content:space-between; align-items:center; border-left:3px solid transparent; transition:background 0.1s; }
.orch-model-row:hover { background:rgba(255,255,255,0.05); }
.orch-model-row--selected { background:rgba(99,102,241,0.18)!important; border-left-color:#6366f1; }
`;

const OrchManualModelPicker = React.memo(function OrchManualModelPicker({
  localModels, onlineModels, selectedId, onSelect, disabled,
}: {
  localModels: { id: string; display_name: string; model_name: string }[];
  onlineModels: { id: string; display_name: string; model_name: string; cost_tier: string }[];
  selectedId: string;
  onSelect: (id: string) => void;
  disabled: boolean;
}) {
  return (
    <div style={{ marginBottom: 8 }}>
      <style>{_orchPickerStyle}</style>
      <div style={{ border: '1px solid #444', borderRadius: 6, overflow: 'hidden', maxHeight: 220, overflowY: 'auto', background: 'rgba(0,0,0,0.4)' }}>
        {localModels.length > 0 && (
          <>
            <div style={{ padding: '4px 10px', fontSize: 10, fontWeight: 700, color: '#6366f1', background: 'rgba(99,102,241,0.08)', letterSpacing: '0.05em', textTransform: 'uppercase' }}>Local Models</div>
            {localModels.map(m => (
              <div key={m.id} className={`orch-model-row${selectedId === m.id ? ' orch-model-row--selected' : ''}`}
                onClick={() => !disabled && onSelect(m.id)}>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--color-text, #ccc)', fontWeight: selectedId === m.id ? 600 : 400 }}>{m.display_name}</div>
                  <div style={{ fontSize: 10, color: 'var(--color-muted, #666)', marginTop: 1 }}>{m.model_name}</div>
                </div>
                <span style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, background: 'rgba(74,222,128,0.12)', color: '#4ade80', border: '1px solid rgba(74,222,128,0.2)', flexShrink: 0 }}>local</span>
              </div>
            ))}
          </>
        )}
        {onlineModels.length > 0 && (
          <>
            <div style={{ padding: '4px 10px', fontSize: 10, fontWeight: 700, color: '#f59e0b', background: 'rgba(245,158,11,0.08)', letterSpacing: '0.05em', textTransform: 'uppercase' }}>Online API Models</div>
            {onlineModels.map(m => {
              const tc = m.cost_tier === 'premium' ? '#f87171' : m.cost_tier === 'mid' ? '#f59e0b' : '#4ade80';
              const tb = m.cost_tier === 'premium' ? 'rgba(248,113,113,0.12)' : m.cost_tier === 'mid' ? 'rgba(245,158,11,0.12)' : 'rgba(74,222,128,0.12)';
              return (
                <div key={m.id} className={`orch-model-row${selectedId === m.id ? ' orch-model-row--selected' : ''}`}
                  onClick={() => !disabled && onSelect(m.id)}>
                  <div>
                    <div style={{ fontSize: 12, color: 'var(--color-text, #ccc)', fontWeight: selectedId === m.id ? 600 : 400 }}>{m.display_name}</div>
                    <div style={{ fontSize: 10, color: 'var(--color-muted, #666)', marginTop: 1 }}>{m.model_name}</div>
                  </div>
                  <span style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, background: tb, color: tc, border: `1px solid ${tc}33`, flexShrink: 0, textTransform: 'capitalize' }}>{m.cost_tier}</span>
                </div>
              );
            })}
          </>
        )}
        {localModels.length === 0 && onlineModels.length === 0 && (
          <div style={{ padding: 12, fontSize: 12, color: '#666', textAlign: 'center' }}>No models available — add models in the model bar first.</div>
        )}
      </div>
    </div>
  );
});

// ── End OrchManualModelPicker ─────────────────────────────────────────────────

export default function IdeWorkspace({ onNavigateToSettings, isActiveTab = false }: IdeWorkspaceProps) {
  const { t } = useTranslation();
  const { reportTabContext } = useBrain();
  const [workspacePath, setWorkspacePath] = useState<string | null>(() => localStorage.getItem('ide_workspace_path'));
  const [rootEntries, setRootEntries] = useState<FileEntry[]>([]);
  const [p2pConnected, setP2pConnected] = useState(false);
  const [p2pSandboxPath, setP2pSandboxPath] = useState<string | null>(null);
  const [p2pSessionId, setP2pSessionId] = useState<string | null>(null);
  const prevWorkspacePathRef = useRef<string | null>(workspacePath);
  const [peerPresence, setPeerPresence] = useState<Record<string, { peer_id: string; peer_abbrev: string; color: string }[]>>({});
  // Guard: true while we are applying a remote CRDT update so our own onChange doesn't re-broadcast it
  const crdtApplyingRef = useRef(false);
  const workspaceLayoutStorageKey = useMemo(
    () => `ide_layout:${workspacePath || 'no-workspace'}`,
    [workspacePath],
  );
  const [layoutStorageKeyLoaded, setLayoutStorageKeyLoaded] = useState('');

  const [govValid, setGovValid] = useState<boolean | null>(null);

  // ── IDE Model Bar state (persisted across restarts) ──
  const [selectedLocalIdeIds, setSelectedLocalIdeIds] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem('ide_local_model_ids');
      if (stored) return new Set<string>(JSON.parse(stored));
      // Migrate from legacy single-model storage
      const legacy = localStorage.getItem('ide_coding_model_id');
      if (legacy) return new Set<string>([legacy]);
    } catch {}
    return new Set<string>();
  });
  const [selectedIdeOnlineIds, setSelectedIdeOnlineIds] = useState<Set<string>>(() => {
    try { return new Set<string>(JSON.parse(localStorage.getItem('ide_online_model_ids') ?? '[]')); }
    catch { return new Set<string>(); }
  });
  const [llamaCppLaunchProfiles, setLlamaCppLaunchProfiles] = useState<Record<string, LlamaCppLaunchProfileEvent>>({});
  const [llamaCppLoadPreference, setLlamaCppLoadPreference] = useState<LlamaCppLoadPreference>('auto');
  const [ideResourceSnapshot, setIdeResourceSnapshot] = useState<IdeResourceSnapshot | null>(null);
  const [ideResourceSnapshotError, setIdeResourceSnapshotError] = useState<string | null>(null);
  const [ideContextDrafts, setIdeContextDrafts] = useState<Record<string, IdeContextOverrideDraft>>({});
  const [ideContextSavingModelId, setIdeContextSavingModelId] = useState<string | null>(null);
  const [localConflictMsg, setLocalConflictMsg] = useState<string | null>(null);
  const [localModelProbeStatus, setLocalModelProbeStatus] = useState<Record<string, LocalModelProbeState>>({});

  useEffect(() => {
    invoke<string>('get_app_config_value', { key: LLAMA_CPP_LOAD_PREFERENCE_KEY })
      .then(value => setLlamaCppLoadPreference(normalizeLlamaCppLoadPreference(value)))
      .catch(() => setLlamaCppLoadPreference('auto'));
  }, []);

  useEffect(() => {
    const launchProfileP = listen<LlamaCppLaunchProfileEvent>('bitnet:launch_profile', (event) => {
      const profile = event.payload;
      const keys = llamaCppProfileKeys(profile);
      if (keys.length === 0) return;
      setLlamaCppLaunchProfiles(prev => {
        const next = { ...prev };
        for (const key of keys) next[key] = profile;
        return next;
      });
    });
    return () => { launchProfileP.then(fn => fn()); };
  }, []);

  const handleLlamaCppLoadPreferenceChange = (next: LlamaCppLoadPreference) => {
    setLlamaCppLoadPreference(next);
    invoke('set_app_config_value', { key: LLAMA_CPP_LOAD_PREFERENCE_KEY, value: next })
      .catch(error => console.error('Failed to save llama.cpp load preference', error));
  };

  const probeLocalModelForIde = useCallback(async (model: ModelRecord): Promise<boolean> => {
    if (!shouldRunOllamaGenerationProbe(model)) {
      setLocalModelProbeStatus(prev => ({
        ...prev,
        [model.id]: {
          status: 'ready',
          message: localModelInstallProofMessage(model),
        },
      }));
      return true;
    }
    setLocalModelProbeStatus(prev => ({
      ...prev,
      [model.id]: { status: 'checking', message: 'Checking local generation...' },
    }));
    try {
      const result = await invoke<OllamaGenerationProbe>('probe_ollama_model_generation', {
        modelName: model.model_name,
      });
      setLocalModelProbeStatus(prev => ({
        ...prev,
        [model.id]: {
          status: result.ok ? 'ready' : 'failed',
          message: result.ok
            ? `Ready for IDE chat (${result.latency_ms} ms).`
            : result.message,
          latencyMs: result.latency_ms,
        },
      }));
      if (!result.ok) {
        setLocalConflictMsg(`${model.display_name} failed an optional background IDE generation probe. ${result.message} More AI will keep it selected and report a runtime failure only if the actual job cannot use it.`);
      }
      return result.ok;
    } catch (error) {
      const message = String(error);
      setLocalModelProbeStatus(prev => ({
        ...prev,
        [model.id]: { status: 'failed', message },
      }));
      setLocalConflictMsg(`${model.display_name} could not be checked by the optional background IDE generation probe. ${message} More AI will keep it selected and report a runtime failure only if the actual job cannot use it.`);
      return false;
    }
  }, []);

  const toggleLocalIdeModel = async (id: string) => {
    if (!selectedLocalIdeIds.has(id)) {
      const conflict = findLocalModelConflict(id, 'ide');
      if (conflict) { setLocalConflictMsg(localConflictMessage(conflict)); return; }
      const model = modelsRef.current.find(m => m.id === id);
      const existingProbe = localModelProbeStatus[id];
      if (model && existingProbe?.status !== 'ready' && existingProbe?.status !== 'checking') {
        void probeLocalModelForIde(model);
      }
    }
    setSelectedLocalIdeIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // ── Per-model instance counts for online API + local models (feature = 'ide') ──
  const [ideInstanceCounts, setIdeInstanceCounts] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem('ide_instance_counts') ?? '{}'); } catch { return {}; }
  });

  useEffect(() => {
    if (selectedIdeOnlineIds.size === 0) return;
    const ids = [...selectedIdeOnlineIds];
    Promise.all(
      ids.map(id =>
        invoke<number>('get_model_instance_count', { feature: 'ide', modelId: id })
          .then(count => ({ id, count }))
          .catch(() => ({ id, count: 1 }))
      )
    ).then(results => {
      setIdeInstanceCounts(prev => {
        const next = { ...prev };
        results.forEach(({ id, count }) => { next[id] = count; });
        return next;
      });
    });
  }, [selectedIdeOnlineIds]);

  const adjustIdeInstanceCount = async (modelId: string, delta: number) => {
    const current = ideInstanceCounts[modelId] ?? 1;
    const next = Math.max(1, Math.min(8, current + delta));
    if (next === current) return;
    setIdeInstanceCounts(prev => ({ ...prev, [modelId]: next }));
    await invoke('set_model_instance_count', { feature: 'ide', modelId, count: next }).catch(() => {});
  };
  const [selectedIdePeerId, setSelectedIdePeerId] = useState<string | null>(() => localStorage.getItem('ide_peer_model_id'));
  const [ideLocalPopoverOpen, setIdeLocalPopoverOpen] = useState(false);
  const [ideOnlinePopoverOpen, setIdeOnlinePopoverOpen] = useState(false);
  const [ideOpenRouterPopoverOpen, setIdeOpenRouterPopoverOpen] = useState(false);
  const [idePeerPopoverOpen, setIdePeerPopoverOpen] = useState(false);
  const [idePeerPopoverPos, setIdePeerPopoverPos] = useState<{ top: number; left: number } | null>(null);
  type OnlineSortCol = 'name' | 'route' | 'context' | 'cost' | 'latency' | 'instances';
  type OnlineSortDir = 'asc' | 'desc';
  const [onlineSortCol, setOnlineSortCol] = useState<OnlineSortCol>('name');
  const [onlineSortDir, setOnlineSortDir] = useState<OnlineSortDir>('asc');
  const handleOnlineSort = (col: OnlineSortCol) => {
    setOnlineSortDir(prev => (onlineSortCol === col ? (prev === 'asc' ? 'desc' : 'asc') : 'asc'));
    setOnlineSortCol(col);
  };

  const ideModelCostValue = (model: ModelRecord) => (
    model.output_cost_per_mtok ?? model.input_cost_per_mtok ?? null
  );

  const ideModelCostLabel = (model: ModelRecord) => {
    const value = ideModelCostValue(model);
    if (value != null && Number.isFinite(value)) {
      return `$${value >= 10 ? value.toFixed(2) : value.toFixed(3)}`;
    }
    return model.cost_tier && model.cost_tier !== '0' ? model.cost_tier : '?';
  };

  const ideModelCostClass = (model: ModelRecord) => {
    const value = ideModelCostValue(model);
    if (value != null && Number.isFinite(value)) {
      if (value === 0) return 'ide-online-badge--free';
      if (value < 2) return 'ide-online-badge--cheap';
      if (value < 30) return 'ide-online-badge--mid';
      return 'ide-online-badge--premium';
    }
    const tier = ['free', 'cheap', 'mid', 'premium'].includes(model.cost_tier) ? model.cost_tier : '';
    return tier === 'free' ? 'ide-online-badge--free'
      : tier === 'cheap' ? 'ide-online-badge--cheap'
      : tier === 'mid' ? 'ide-online-badge--mid'
      : tier === 'premium' ? 'ide-online-badge--premium'
      : 'ide-online-badge--unknown';
  };

  const ideInstanceSortValue = (model: ModelRecord) => (
    (selectedIdeOnlineIds.has(model.id) ? 100 : 0) + (ideInstanceCounts[model.id] ?? 0)
  );
  const ideBarRef = useRef<HTMLDivElement>(null);
  const [beeSound, setBeeSound] = useState(() => localStorage.getItem('bee_sound_enabled') !== 'false');
  const beeAudioCtx = useRef<AudioContext | null>(null);
  const beeBuffer = useRef<AudioBuffer | null>(null);
  const beeSource = useRef<AudioBufferSourceNode | null>(null);
  const handleBeeEnter = async () => {
    if (!beeSound) return;
    if (!beeAudioCtx.current) beeAudioCtx.current = new AudioContext();
    const ctx = beeAudioCtx.current;
    if (ctx.state === 'suspended') await ctx.resume();
    if (!beeBuffer.current) {
      const resp = await fetch(beeSwarmUrl);
      const ab = await resp.arrayBuffer();
      beeBuffer.current = await ctx.decodeAudioData(ab);
    }
    try { beeSource.current?.stop(0); } catch (_) {}
    const src = ctx.createBufferSource();
    src.buffer = beeBuffer.current;
    src.loop = true;
    src.connect(ctx.destination);
    src.start(0);
    beeSource.current = src;
  };
  const handleBeeLeave = () => {
    try { beeSource.current?.stop(0); } catch (_) {}
    beeSource.current?.disconnect();
    beeSource.current = null;
  };
  const toggleBeeSound = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !beeSound;
    setBeeSound(next);
    localStorage.setItem('bee_sound_enabled', String(next));
    if (!next) handleBeeLeave();
  };
  useEffect(() => {
    return () => {
      try { beeSource.current?.stop(0); } catch (_) {}
      beeSource.current?.disconnect();
      closeAudioContextQuietly(beeAudioCtx.current);
    };
  }, []);
  const ideOnlineBtnRef = useRef<HTMLButtonElement>(null);
  const ideOpenRouterBtnRef = useRef<HTMLButtonElement>(null);
  const idePeerBtnRef = useRef<HTMLButtonElement>(null);
  const ideLocalPanelRef = useRef<HTMLDivElement>(null);
  const ideOnlinePanelRef = useRef<HTMLDivElement>(null);
  const ideOpenRouterPanelRef = useRef<HTMLDivElement>(null);
  const idePeerPanelRef = useRef<HTMLDivElement>(null);

  // ── Named Swarm Presets ──
  interface SwarmPresetSummary { id: string; name: string; member_count: number; created_at: string; updated_at: string; }
  const [savedSwarms, setSavedSwarms] = useState<SwarmPresetSummary[]>([]);
  const [activeSwarmId, setActiveSwarmId] = useState<string | null>(() => localStorage.getItem('ide_active_swarm_id'));
  const [activeSwarmName, setActiveSwarmName] = useState<string | null>(() => localStorage.getItem('ide_active_swarm_name'));
  // Snapshot of model IDs + counts at the time the swarm was loaded/saved — used to detect drift
  const [loadedSwarmSnapshot, setLoadedSwarmSnapshot] = useState<{modelId: string; instanceCount: number}[]>(() => {
    try { return JSON.parse(localStorage.getItem('ide_swarm_snapshot') ?? '[]'); } catch { return []; }
  });
  const [swarmDropdownOpen, setSwarmDropdownOpen] = useState(false);
  const [swarmCreateOpen, setSwarmCreateOpen] = useState(false);
  const [swarmNameInput, setSwarmNameInput] = useState('');
  const [swarmSaveError, setSwarmSaveError] = useState<string | null>(null);
  const [swarmSavePreview, setSwarmSavePreview] = useState<string | null>(null);
  const swarmBtnRef = useRef<HTMLButtonElement>(null);
  const swarmDropdownRef = useRef<HTMLDivElement>(null);

  // Persist active swarm identity across refreshes
  useEffect(() => {
    if (activeSwarmId) localStorage.setItem('ide_active_swarm_id', activeSwarmId);
    else localStorage.removeItem('ide_active_swarm_id');
  }, [activeSwarmId]);
  useEffect(() => {
    if (activeSwarmName) localStorage.setItem('ide_active_swarm_name', activeSwarmName);
    else localStorage.removeItem('ide_active_swarm_name');
  }, [activeSwarmName]);
  useEffect(() => {
    localStorage.setItem('ide_swarm_snapshot', JSON.stringify(loadedSwarmSnapshot));
  }, [loadedSwarmSnapshot]);

  // ── Orchestrator (4-C-2) state ──────────────────────────────────────────────
  interface OrchestratorSubtask { id: string; title: string; description: string; expected_output: string; }
  interface OrchestratorPlan { session_id: string; task: string; model_id: string; subtasks: OrchestratorSubtask[]; synthesis_goal: string; estimated_workers: number; }
  interface OrchestratorWorkerResult { subtask_id: string; subtask_title: string; status: string; output: string; error?: string; }
  interface OrchestratorStatus { session_id: string; phase: string; workers_total: number; workers_done: number; workers_failed: number; plan?: OrchestratorPlan; worker_results: OrchestratorWorkerResult[]; synthesis?: string; error?: string; }
  const [orchOpen, setOrchOpen] = useState(false);
  const [orchTask, setOrchTask] = useState('');
  const [orchTier, setOrchTier] = useState<'budget' | 'balanced' | 'performance' | 'manual'>(
    () => (localStorage.getItem('ide_orch_tier') as 'budget' | 'balanced' | 'performance' | 'manual' | null) ?? 'balanced'
  );
  const [orchManualModelId, setOrchManualModelId] = useState<string>(
    () => localStorage.getItem('ide_orch_manual_model') ?? ''
  );
  const [conductorTier, setConductorTier] = useState<ConductorTier>(() => {
    try { return (localStorage.getItem('ide_conductor_tier') ?? 'balanced') as ConductorTier; } catch { return 'balanced'; }
  });
  const [conductorHardwareNote, setConductorHardwareNote] = useState<string>('');
  const [conductorTaskType, setConductorTaskType] = useState<string>('');
  const [conductorProviderMixNote, setConductorProviderMixNote] = useState<string>('');
  const [orchCapabilityId, setOrchCapabilityId] = useState<string | null>(null);
  const [orchSessionId, setOrchSessionId] = useState<string | null>(null);
  const [orchStatus, setOrchStatus] = useState<OrchestratorStatus | null>(null);
  const [orchBusy, setOrchBusy] = useState(false);
  const [orchResolvedModel, setOrchResolvedModel] = useState<string>('');
  const [orchInfoOpen, setOrchInfoOpen] = useState(false);
  const orchPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Pick best model for the selected tier — local = Cost Effective (free to run);
  // online tiers: free/cheap → budget, mid → balanced, premium → performance.
  // Manual → user-selected model ID.
  const pickOrchModel = (tier: 'budget' | 'balanced' | 'performance' | 'manual'): string | null => {
    if (tier === 'manual') return orchManualModelId || null;
    const COST_RANK: Record<string, number> = { free: 0, cheap: 1, mid: 2, premium: 3 };
    if (tier === 'budget') {
      // Local models are free — prefer them; fall back to free/cheap online
      if (localModels.length > 0) return localModels[0].id;
      const cheap = onlineModels.filter(m => COST_RANK[m.cost_tier] <= 1);
      return cheap[0]?.id ?? onlineModels[0]?.id ?? null;
    }
    if (tier === 'balanced') {
      // Mid-tier online first; local is a fine fallback
      const mid = onlineModels.filter(m => m.cost_tier === 'mid');
      if (mid.length > 0) return mid[0].id;
      if (localModels.length > 0) return localModels[0].id;
      return onlineModels[0]?.id ?? null;
    }
    // performance
    const prem = onlineModels.filter(m => m.cost_tier === 'premium');
    if (prem.length > 0) return prem[0].id;
    const mid = onlineModels.filter(m => m.cost_tier === 'mid');
    if (mid.length > 0) return mid[0].id;
    return onlineModels[0]?.id ?? localModels[0]?.id ?? null;
  };

  // Persist conductor tier
  useEffect(() => { try { localStorage.setItem('ide_conductor_tier', conductorTier); } catch {} }, [conductorTier]);

  /** Auto-assign sub-agent team based on conductor tier.
   *  Returns a provider-balanced worker set (different providers where possible).
   *  The conductor model itself is excluded from the worker pool. */
  const buildConductorTeam = (tier: ConductorTier, maxWorkers = CONDUCTOR_WORKER_LIMIT): string[] => {
    const exclude = new Set([conductorModelId ?? '']);
    const COST_RANK: Record<string, number> = { free: 0, cheap: 1, mid: 2, premium: 3, standard: 2 };

    // Use the same selectability contract as Chat/Swarm. Auto-assign must not
    // pull in offline, deprecated, unavailable, or non-chat models just because
    // they are still marked enabled in the registry.
    const allWorkers = filterSelectableModels(allModels, { purpose: 'chat' })
      .filter(m => !exclude.has(m.id));

    // Sort by tier preference while staying inside the selectable worker pool.
    const sortedByTier = [...allWorkers].sort((a, b) => {
      const ra = COST_RANK[a.cost_tier ?? 'mid'] ?? 2;
      const rb = COST_RANK[b.cost_tier ?? 'mid'] ?? 2;
      if (tier === 'budget')      return ra - rb;  // cheapest first
      if (tier === 'performance') return rb - ra;  // most expensive first
      // balanced: prefer mid, put premium and free further away
      const midDistA = Math.abs(ra - 2);
      const midDistB = Math.abs(rb - 2);
      return midDistA - midDistB;
    });

    // Pick a rate-safe mix: local/direct/API routes first by tier, with only
    // one OpenRouter worker per run so one routed account does not absorb the
    // whole burst and trigger rate limits.
    return createProviderBalancedConductorTeam(sortedByTier, tier, maxWorkers).map(m => m.id);
  };

  const applyConductorTeamModels = (teamModels: ModelRecord[], maxWorkers = CONDUCTOR_WORKER_LIMIT) => {
    const safeTeam = createProviderBalancedConductorTeam(teamModels, conductorTier, maxWorkers);
    const localIds = safeTeam
      .filter(m => getModelRouteInfo(m).route === 'local')
      .map(m => m.id);
    const onlineIds = safeTeam
      .filter(m => ['direct', 'openrouter'].includes(getModelRouteInfo(m).route))
      .map(m => m.id);
    const peerModel = safeTeam.find(m => getModelRouteInfo(m).route === 'peer');

    setSelectedLocalIdeIds(new Set(localIds));
    setSelectedIdeOnlineIds(new Set(onlineIds));
    setSelectedIdePeerId(peerModel?.id ?? null);
    setConductorProviderMixNote(formatConductorProviderMix(safeTeam));
    try {
      localStorage.setItem('ide_local_model_ids', JSON.stringify(localIds));
      localStorage.setItem('ide_online_model_ids', JSON.stringify(onlineIds));
      if (peerModel) localStorage.setItem('ide_peer_model_id', peerModel.id);
      else localStorage.removeItem('ide_peer_model_id');
    } catch {
      // Persistence is best-effort; the in-memory team still runs this turn.
    }
  };

  const recommendConductorTeamModels = async (
    taskHint: string,
    maxWorkers = CONDUCTOR_WORKER_LIMIT,
  ): Promise<ModelRecord[]> => {
    try {
      const rec = await invoke<{ members: {model_id:string;model_name:string;reason:string;source:string;cost_tier:string;task_match:number}[]; hardware_note:string; task_type:string }>(
        'get_conductor_team_recommendation',
        { tier: conductorTier, taskHint, maxWorkers }
      );
      const teamIds = rec.members
        .map(m => m.model_id)
        .filter(id => id !== conductorModelId);
      const teamModels = allModels.filter(m => teamIds.includes(m.id));
      const safeTeam = createProviderBalancedConductorTeam(teamModels, conductorTier, maxWorkers);
      if (safeTeam.length > 0) {
        setConductorHardwareNote(rec.hardware_note);
        setConductorTaskType(rec.task_type);
        return safeTeam;
      }
    } catch {
      // Backend recommendation can be unavailable in dev or during startup.
      // Fall through to the same selectable-model contract used by manual assign.
    }

    const fallbackIds = buildConductorTeam(conductorTier, maxWorkers);
    const fallbackModels = allModels.filter(m => fallbackIds.includes(m.id));
    const safeFallback = createProviderBalancedConductorTeam(fallbackModels, conductorTier, maxWorkers);
    if (safeFallback.length > 0) {
      setConductorHardwareNote('Provider-balanced local/direct/OpenRouter fallback team.');
      setConductorTaskType('');
    }
    return safeFallback;
  };

  const handleOrchDecompose = async () => {
    const task = orchTask.trim();
    if (!task) return;
    const modelId = pickOrchModel(orchTier);
    if (!modelId) { alert('No models available for this tier. Add models in the model bar first.'); return; }
    setOrchResolvedModel(modelId);
    setOrchBusy(true);
    setOrchStatus(null);
    setOrchSessionId(null);
    try {
      // Send opaque capabilityId (preferred) — falls back to workspaceRoot for compatibility.
      const sid = await invoke<string>('orchestrate_task', {
        task,
        modelId,
        capabilityId: orchCapabilityId ?? undefined,
        workspaceRoot: orchCapabilityId ? undefined : (workspacePath ?? undefined),
      });
      setOrchSessionId(sid);
      setOrchBusy(false); // planning is now running in background; polling takes over
    } catch (e) {
      setOrchBusy(false);
      alert(`Orchestrate error: ${e}`);
    }
  };

  const handleOrchApprove = async () => {
    if (!orchSessionId) return;
    setOrchBusy(true);
    try {
      // Phase 9.3: determine if model is a cloud provider and require consent.
      const selectedModel = allModels.find(m => m.id === orchResolvedModel);
      const isCloud = selectedModel?.source_class === 'online_api';
      if (isCloud) {
        const ok = window.confirm(
          `Cloud send consent required: This Orchestrate session will send up to 12K characters of source snippets ` +
          `from your workspace to ${selectedModel?.display_name ?? 'a cloud model'}. ` +
          `Allow?`
        );
        if (!ok) { setOrchBusy(false); return; }
      }

      // Phase 9.5: build worker model IDs — use same model for all workers by default.
      // Future: expose per-subtask model selection in UI.
      const subtaskCount = orchStatus?.plan?.subtasks.length ?? 0;
      const workerModelIds = Array(subtaskCount).fill(orchResolvedModel);

      await invoke('execute_orchestration', {
        sessionId: orchSessionId,
        cloudConsent: isCloud ? true : null,
        workerModelIds: workerModelIds.length > 0 ? workerModelIds : null,
      });
      // Optimistically flip to 'executing' so the progress UI renders immediately.
      setOrchStatus(prev => prev ? {
        ...prev,
        phase: 'executing',
        workers_total: subtaskCount,
        workers_done: 0,
        workers_failed: 0,
      } : prev);
      setOrchBusy(false);
    } catch (e) {
      setOrchBusy(false);
      alert(`Execute error: ${e}`);
    }
  };

  const handleOrchCancel = async () => {
    if (!orchSessionId) return;
    try { await invoke('cancel_orchestration', { sessionId: orchSessionId }); } catch {}
    setOrchSessionId(null);
    setOrchStatus(null);
    setOrchBusy(false);
  };

  const handleOrchReset = () => {
    setOrchSessionId(null);
    setOrchStatus(null);
    setOrchBusy(false);
    setOrchTask('');
    setOrchResolvedModel('');
  };

  const fetchSwarms = useCallback(() => {
    invoke<SwarmPresetSummary[]>('list_swarm_presets').then(setSavedSwarms).catch(console.error);
  }, []);

  useEffect(() => { fetchSwarms(); }, [fetchSwarms]);

  // Refresh swarms when models change (a model may have been deleted from a preset)
  useEffect(() => {
    const unsub = listen('swarms:updated', () => fetchSwarms());
    return () => { unsub.then(f => f()); };
  }, [fetchSwarms]);

  const loadSwarm = async (presetId: string) => {
    try {
      const detail = await invoke<{
        id: string; name: string;
        members: { model_id: string; instance_count: number; missing: boolean }[];
      }>('get_swarm_preset', { id: presetId });

      // Reset current selection then populate from preset
      setSelectedLocalIdeIds(new Set());
      setSelectedIdeOnlineIds(new Set());
      setSelectedIdePeerId(null);
      const newCounts: Record<string, number> = {};

      for (const m of detail.members) {
        if (m.missing) continue;
        const model = allModels.find(mo => mo.id === m.model_id);
        if (!model) continue;
        if (model.source_class === 'local_llm') {
          setSelectedLocalIdeIds(prev => { const n = new Set(prev); n.add(m.model_id); return n; });
        } else {
          setSelectedIdeOnlineIds(prev => { const n = new Set(prev); n.add(m.model_id); return n; });
        }
        newCounts[m.model_id] = m.instance_count;
      }
      setIdeInstanceCounts(prev => ({ ...prev, ...newCounts }));
      setActiveSwarmId(presetId);
      setActiveSwarmName(detail.name);
      setLoadedSwarmSnapshot(detail.members.filter(m => !m.missing).map(m => ({ modelId: m.model_id, instanceCount: m.instance_count })));
      setSwarmDropdownOpen(false);
    } catch (e) { console.error('loadSwarm failed', e); }
  };

  const buildCurrentSwarmMembers = async (): Promise<{
    members: { model_id: string; instance_count: number; sort_order: number }[];
    preview: string;
  }> => {
    const selectedIds = activeIdeModelIds.filter(id => allModels.some(model => model.id === id));
    if (selectedIds.length === 0) {
      throw new Error('Select at least one model before saving a swarm.');
    }

    if (ideMode !== 'manual' || agentSubMode !== 'agent') {
      return {
        members: selectedIds.map((id, i) => ({ model_id: id, instance_count: ideInstanceCounts[id] ?? 1, sort_order: i })),
        preview: `Chat Coding swarm: all ${selectedIds.length} selected model${selectedIds.length === 1 ? '' : 's'} will answer in parallel.`,
      };
    }

    let readinessById: Record<string, IdeModelToolReadiness> = {};
    try {
      const readinessEntries = await Promise.all(selectedIds.map(async id => {
        const readiness = selectedIdeReadiness[id]
          ?? await invoke<IdeModelToolReadiness>('get_ide_model_tool_readiness', { modelId: id });
        return [id, readiness] as const;
      }));
      readinessById = Object.fromEntries(readinessEntries);
      setSelectedIdeReadiness(prev => ({ ...prev, ...readinessById }));
    } catch (e: any) {
      throw new Error(`Could not verify selected model tool readiness before saving this Agent swarm: ${String(e)}`);
    }

    const primaryId = pickPrimaryToolAgentId(selectedIds, readinessById, allModels, chatOnlyModelIdsForRouting);
    if (!primaryId) {
      const reasons = selectedIds.map(id => {
        const model = allModels.find(m => m.id === id);
        const readiness = readinessById[id];
        const label = model?.display_name ?? id;
        const detail = readiness
          ? readiness.mode_label || readiness.warning_title || readiness.certification_level
          : 'readiness unknown';
        return `${label}: ${detail}`;
      }).join('; ');
      throw new Error(`This Agent swarm has no runnable tool agent. Add a verified/local tool agent such as Granite 4.1 8B, or switch to Chat Coding before saving. ${reasons}`);
    }

    const companionIds = selectedIds.filter(id => id !== primaryId);
    const primaryModel = allModels.find(m => m.id === primaryId);
    const primaryRoute = getIdeModelToolRoute(readinessById[primaryId], primaryModel, chatOnlyModelIdsForRouting.has(primaryId));
    const primaryName = primaryModel?.display_name ?? primaryId;
    const companionNames = companionIds.map(id => allModels.find(m => m.id === id)?.display_name ?? id);
    const orderedIds = [primaryId, ...companionIds];
    return {
      members: orderedIds.map((id, i) => ({ model_id: id, instance_count: ideInstanceCounts[id] ?? 1, sort_order: i })),
      preview: companionIds.length > 0
        ? `Agent swarm: ${primaryName} is the primary ${primaryRoute.roleLabel}. ${companionNames.join(', ')} ${companionIds.length === 1 ? 'runs' : 'run'} as Chat Coding companion${companionIds.length === 1 ? '' : 's'}.`
        : `Agent swarm: ${primaryName} is the primary ${primaryRoute.roleLabel}.`,
    };
  };

  const openCreateSwarmDialog = async () => {
    setSwarmSaveError(null);
    setSwarmSavePreview(null);
    setSwarmNameInput('');
    try {
      const { preview } = await buildCurrentSwarmMembers();
      setSwarmSavePreview(preview);
    } catch (e: any) {
      setSwarmSaveError(String(e?.message ?? e));
    }
    setSwarmCreateOpen(true);
  };

  const saveNewSwarm = async () => {
    setSwarmSaveError(null);
    const name = swarmNameInput.trim();
    if (!name) { setSwarmSaveError('Name is required'); return; }
    let members: { model_id: string; instance_count: number; sort_order: number }[] = [];
    try {
      const result = await buildCurrentSwarmMembers();
      members = result.members;
      setSwarmSavePreview(result.preview);
    } catch (e: any) {
      setSwarmSaveError(String(e?.message ?? e));
      return;
    }
    try {
      const saved = await invoke<SwarmPresetSummary>('save_swarm_preset', { name, members });
      setActiveSwarmId(saved.id);
      setActiveSwarmName(saved.name);
      setLoadedSwarmSnapshot(members.map(m => ({ modelId: m.model_id, instanceCount: m.instance_count })));
      setSwarmCreateOpen(false);
      setSwarmNameInput('');
      setSwarmSavePreview(null);
      fetchSwarms();
    } catch (e: any) { setSwarmSaveError(String(e)); }
  };

  const updateCurrentSwarm = async () => {
    if (!activeSwarmId) return;
    let members: { model_id: string; instance_count: number; sort_order: number }[] = [];
    try {
      const result = await buildCurrentSwarmMembers();
      members = result.members;
      setSwarmSavePreview(result.preview);
    } catch (e: any) {
      setAgentRunNotice({ kind: 'error', text: String(e?.message ?? e) });
      return;
    }
    try {
      await invoke('update_swarm_preset', { id: activeSwarmId, members });
      setLoadedSwarmSnapshot(members.map(m => ({ modelId: m.model_id, instanceCount: m.instance_count })));
      fetchSwarms();
    } catch (e) {
      console.error('updateCurrentSwarm failed', e);
      setAgentRunNotice({ kind: 'error', text: `Could not update swarm preset: ${String(e)}` });
    }
  };

  const deleteSwarm = async (presetId: string) => {
    await invoke('delete_swarm_preset', { id: presetId }).catch(console.error);
    if (activeSwarmId === presetId) { setActiveSwarmId(null); setActiveSwarmName(null); setLoadedSwarmSnapshot([]); }
    fetchSwarms();
  };

  // ── Project Context Panel (Phase 27) ──
  const [projectContextPanelOpen, setProjectContextPanelOpen] = useState(false);
  const [activeProjectContext, setActiveProjectContext] = useState<ProjectContextRecord | null>(null);

  // ── Digital Twin (Phase 35) ──
  const [digitalTwinBlock, setDigitalTwinBlock] = useState<string | null>(null);
  useEffect(() => {
    invoke<{ ide_context_block: string } | null>('get_active_digital_twin')
      .then(r => setDigitalTwinBlock(r?.ide_context_block ?? null))
      .catch(() => {});
    // Re-poll every 10s in case user activates/deactivates from Settings
    const id = setInterval(() => {
      invoke<{ ide_context_block: string } | null>('get_active_digital_twin')
        .then(r => setDigitalTwinBlock(r?.ide_context_block ?? null))
        .catch(() => {});
    }, 10000);
    return () => clearInterval(id);
  }, []);

  // ── Debug Context ──
  const [debugContextAttached, setDebugContextAttached] = useState(false);

  // Close popovers on outside click — must also check portal panel refs since portals
  // render in document.body, outside ideBarRef, so clicks inside them look like outside clicks.
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      const inBar          = ideBarRef.current?.contains(target);
      const inLocal        = ideLocalPanelRef.current?.contains(target);
      const inOnline       = ideOnlinePanelRef.current?.contains(target);
      const inOpenRouter   = ideOpenRouterPanelRef.current?.contains(target);
      const inPeer         = idePeerPanelRef.current?.contains(target);
      const inSwarm        = swarmDropdownRef.current?.contains(target);
      if (!inBar && !inLocal && !inOnline && !inOpenRouter && !inPeer && !inSwarm) {
        setIdeLocalPopoverOpen(false);
        setIdeOnlinePopoverOpen(false);
        setIdeOpenRouterPopoverOpen(false);
        setIdePeerPopoverOpen(false);
        setSwarmDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // ── Resizable panel widths + terminal height (persisted) ──
  const [sidebarWidth, setSidebarWidth] = useState(() => Number(localStorage.getItem('ide_sidebar_width')) || 250);
  const [promptWidth, setPromptWidth] = useState(() => Number(localStorage.getItem('ide_prompt_width')) || 350);
  const [terminalHeight, setTerminalHeight] = useState(() => Number(localStorage.getItem('ide_terminal_height')) || 200);
  const [orchestraWidth, setOrchestraWidth] = useState(() => Number(localStorage.getItem('ide_orchestra_width')) || 320);
  const [orchestraSlotCount, setOrchestraSlotCount] = useState(() => Number(localStorage.getItem('ide_orchestra_slot_count')) || 6);
  const [modelBandCollapsed, setModelBandCollapsed] = useState(() => localStorage.getItem('ide_model_band_collapsed') === 'true');
  const [markdownPreviewOpen, setMarkdownPreviewOpen] = useState(() => localStorage.getItem('ide_markdown_preview_open') === 'true');
  const [htmlPreviewOpen, setHtmlPreviewOpen] = useState(() => localStorage.getItem('ide_html_preview_open') === 'true');
  const [localPreviewOpen, setLocalPreviewOpen] = useState(() => localStorage.getItem('ide_local_preview_open') === 'true');
  const [editorPreviewLayout, setEditorPreviewLayout] = useState<'split' | 'full'>(() => (
    localStorage.getItem('ide_editor_preview_layout') === 'split' ? 'split' : 'full'
  ));
  const [localPreviewInput, setLocalPreviewInput] = useState(() => localStorage.getItem('ide_local_preview_url') || 'http://127.0.0.1:5173/');
  const [localPreviewUrl, setLocalPreviewUrl] = useState(() => localStorage.getItem('ide_local_preview_url') || '');
  const [localPreviewError, setLocalPreviewError] = useState<string | null>(null);
  const [minimapEnabled, setMinimapEnabled] = useState(() => localStorage.getItem('ide_minimap_enabled') === 'true');
  const [inlineAutocompleteEnabled, setInlineAutocompleteEnabled] = useState(() => localStorage.getItem('ide_inline_autocomplete_enabled') === 'true');
  const [centerView, setCenterView] = useState<CenterView>(() => {
    const stored = localStorage.getItem('ide_center_view');
    return stored === 'agent' || stored === 'tools' || stored === 'plugins' || stored === 'source' ? stored : 'editor';
  });
  const [toolInspectorOpen, setToolInspectorOpen] = useState(() => localStorage.getItem('ide_tool_inspector_open') !== 'false');
  const [workspaceHealthOpen, setWorkspaceHealthOpen] = useState(() => localStorage.getItem('ide_workspace_health_open') !== 'false');
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [workspaceDropActive, setWorkspaceDropActive] = useState(false);
  const [workspaceDropNotice, setWorkspaceDropNotice] = useState<string | null>(null);
  const [sessionTools, setSessionTools] = useState<SessionToolSummary[]>([]);
  const [sessionToolsLoading, setSessionToolsLoading] = useState(false);
  const [sessionToolStatus, setSessionToolStatus] = useState<string | null>(null);
  const [projectMemoryText, setProjectMemoryText] = useState('');
  const [projectMemoryDraft, setProjectMemoryDraft] = useState('');
  const [projectMemoryEditing, setProjectMemoryEditing] = useState(false);
  const [projectMemoryStatus, setProjectMemoryStatus] = useState<string | null>(null);
  const [gitStatusSnapshot, setGitStatusSnapshot] = useState<GitStatusSnapshot | null>(null);
  const [gitStatusMessage, setGitStatusMessage] = useState<string>('Not checked');
  const [gitInstallStatus, setGitInstallStatus] = useState<GitInstallStatus | null>(null);
  const [gitInstallApprovalOpen, setGitInstallApprovalOpen] = useState(false);
  const [gitInstallRunning, setGitInstallRunning] = useState(false);
  const [gitInstallOutput, setGitInstallOutput] = useState('');
  const [gitIdentity, setGitIdentity] = useState<GitIdentity | null>(null);
  const [gitBranches, setGitBranches] = useState<GitBranchSummary[]>([]);
  const [gitBranchName, setGitBranchName] = useState('');
  const [gitCommitMessage, setGitCommitMessage] = useState('');
  const [gitIdentityName, setGitIdentityName] = useState('MoreAI');
  const [gitIdentityEmail, setGitIdentityEmail] = useState('more-ai-agent@example.local');
  const [gitDiffPath, setGitDiffPath] = useState('');
  const [gitDiffText, setGitDiffText] = useState('');
  const [gitDiffMode, setGitDiffMode] = useState<'inline' | 'side_by_side'>('inline');
  const [gitActionMessage, setGitActionMessage] = useState('');
  const [gitRemoteStatus, setGitRemoteStatus] = useState<GitRemoteStatus | null>(null);
  const [gitToolAvailability, setGitToolAvailability] = useState<GitToolAvailability | null>(null);
  const [gitPushPreflight, setGitPushPreflight] = useState<GitPushPreflight | null>(null);
  const [gitRemoteName, setGitRemoteName] = useState('origin');
  const [gitRemoteUrl, setGitRemoteUrl] = useState('');
  const [gitRemoteActionRunning, setGitRemoteActionRunning] = useState(false);
  const [gitHubTokenStatus, setGitHubTokenStatus] = useState<GitHubTokenStatus | null>(null);
  const [gitHubTokenDraft, setGitHubTokenDraft] = useState('');
  const [gitPrTitle, setGitPrTitle] = useState('');
  const [gitPrBody, setGitPrBody] = useState('');
  const [gitPrDraft, setGitPrDraft] = useState(false);
  const [gitPrActionRunning, setGitPrActionRunning] = useState(false);
  const [workspaceSearchQuery, setWorkspaceSearchQuery] = useState('');
  const [workspaceSearchInclude, setWorkspaceSearchInclude] = useState('');
  const [workspaceSearchExclude, setWorkspaceSearchExclude] = useState('node_modules,.git,target,dist,build');
  const [workspaceSearchCase, setWorkspaceSearchCase] = useState(false);
  const [workspaceSearchWholeWord, setWorkspaceSearchWholeWord] = useState(false);
  const [workspaceSearchRegex, setWorkspaceSearchRegex] = useState(false);
  const [workspaceReplaceText, setWorkspaceReplaceText] = useState('');
  const [workspaceSearchResults, setWorkspaceSearchResults] = useState<WorkspaceSearchResult[]>([]);
  const [workspaceSearchStatus, setWorkspaceSearchStatus] = useState('Not searched');
  const [workspaceReplacePreview, setWorkspaceReplacePreview] = useState<WorkspaceReplacePreview | null>(null);
  const [ideTaskBoard, setIdeTaskBoard] = useState<IdeTaskRecord[]>([]);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    const handleCommandPaletteKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', handleCommandPaletteKey);
    return () => window.removeEventListener('keydown', handleCommandPaletteKey);
  }, [commandPaletteOpen]);
  const [governanceOverrideDraft, setGovernanceOverrideDraft] = useState('');
  const [governanceOverrideStatus, setGovernanceOverrideStatus] = useState('Not saved');
  const [visualEvidenceItems, setVisualEvidenceItems] = useState<VisualEvidenceItem[]>([]);
  const [visualEvidenceStatus, setVisualEvidenceStatus] = useState('No evidence loaded');
  const [visualCompareEvidenceIds, setVisualCompareEvidenceIds] = useState<string[]>([]);
  const [visualUiAuditIssues, setVisualUiAuditIssues] = useState<VisualUiAuditIssue[]>([]);
  const [visualUiAuditStatus, setVisualUiAuditStatus] = useState('Not run');
  const [modelCompetencyProfiles, setModelCompetencyProfiles] = useState<Record<string, ModelCompetencyProfile>>({});
  const [lastAgentSessionId, setLastAgentSessionId] = useState<string>('');
  const [agentRunTrace, setAgentRunTrace] = useState<AgentRunTraceItem[]>([]);
  const agentRunTraceRef = useRef<AgentRunTraceItem[]>([]);
  const [orchestraLiveAssignments, setOrchestraLiveAssignments] = useState<OrchestraLiveAssignment[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('ide_orchestra_live_assignments') ?? '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((entry): entry is OrchestraLiveAssignment =>
          entry &&
          typeof entry.sessionId === 'string' &&
          typeof entry.modelId === 'string' &&
          typeof entry.directive === 'string' &&
          ['running', 'repair', 'done', 'error'].includes(entry.status) &&
          Array.isArray(entry.lines)
        )
        .slice(-32);
    } catch {
      return [];
    }
  });
  const conductorWorkerModelBySessionRef = useRef<Map<string, string>>(new Map());
  /**
   * IDE execution mode.
   * 'conductor' — one model orchestrates a swarm; conductor files are private.
   * 'manual'    — models respond directly, no conductor overhead.
   */
  const [ideMode, setIdeMode] = useState<'conductor' | 'manual'>(
    () => (localStorage.getItem('ide_mode') as 'conductor' | 'manual' | null) ?? 'conductor',
  );

  // ── Agent sub-mode (only when ideMode === 'manual') ──
  const [agentSubMode, setAgentSubMode] = useState<'chat' | 'agent'>(
    () => (localStorage.getItem('ide_agent_submode') as 'chat' | 'agent' | null) ?? 'chat',
  );
  // Coding is the default IDE path. Audit mode is the explicit read-only path.
  const [agentAllowWrite, setAgentAllowWrite] = useState(true);
  const [agentAllowTerminal, setAgentAllowTerminal] = useState(() => localStorage.getItem('agent_allow_terminal') === 'true');
  // 0 = unlimited (Rust clamps to HARD_MAX_TURNS = 5000)
  const [agentMaxToolCalls, setAgentMaxToolCalls] = useState<number>(() => {
    const v = parseInt(localStorage.getItem('agent_max_tool_calls') ?? '500', 10);
    return isNaN(v) ? 500 : v;
  });
  const [agentMessages, setAgentMessages] = useState<AgentMessage[]>(() => {
    try { return JSON.parse(localStorage.getItem('ide_agent_messages') ?? '[]'); } catch { return []; }
  });
  const agentMessagesRef = useRef<AgentMessage[]>(agentMessages);
  const agentToolNamesByCallIdRef = useRef<Map<string, string>>(new Map());
  const agentSuccessfulToolCallCountRef = useRef(0);
  const agentSuccessfulWriteCountRef = useRef(0);
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentRunNotice, setAgentRunNotice] = useState<{ kind: 'done' | 'error'; text: string } | null>(null);
  const [chatOnlyModelPrompt, setChatOnlyModelPrompt] = useState<ChatOnlyModelPrompt | null>(null);
  const [ideToolReadinessWarning, setIdeToolReadinessWarning] = useState<IdeModelToolReadiness | null>(null);
  const [selectedIdeReadiness, setSelectedIdeReadiness] = useState<Record<string, IdeModelToolReadiness>>({});
  const ideToolReadinessOverrideRef = useRef<string | null>(null);
  const [agentInterruptCheckpoint, setAgentInterruptCheckpoint] = useState<CoeAgentInterruptCheckpoint | null>(null);
  const agentInterruptCheckpointRef = useRef<CoeAgentInterruptCheckpoint | null>(agentInterruptCheckpoint);
  const agentCleanupRef    = useRef<(() => void) | null>(null);
  /** Full messages JSON from the last completed/stopped run — used to continue. */
  const agentContinuationRef = useRef<string | null>(null);
  /** Session ID of the currently running loop — needed for mid-run injection. */
  const agentSessionIdRef  = useRef<string>('');
  const agentInterruptPendingRef = useRef(false);
  const agentInterruptedSessionsRef = useRef<Set<string>>(new Set());
  // Per-turn stats & live timer
  const agentLoopStartRef  = useRef<number>(0);   // wall time when loop started
  const agentTurnStartRef  = useRef<number>(0);   // wall time when current turn started
  const [agentElapsedSecs,   setAgentElapsedSecs]   = useState(0);
  const [agentTurnSecs,      setAgentTurnSecs]       = useState(0);
  const [agentTurnCount,     setAgentTurnCount]      = useState(0);
  const [agentTotalIn,       setAgentTotalIn]        = useState(0);
  const [agentTotalOut,      setAgentTotalOut]       = useState(0);
  const [agentLastTtftMs,    setAgentLastTtftMs]     = useState<number | null>(null);
  const [agentLastTurnMs,    setAgentLastTurnMs]     = useState<number | null>(null);
  const [agentProviderContextTokens, setAgentProviderContextTokens] = useState<number | null>(null);
  const [agentToolCallCount, setAgentToolCallCount]  = useState(0);  // live tool call counter
  const agentToolCallCountRef = useRef(agentToolCallCount);
  const [agentNoteCount,     setAgentNoteCount]      = useState(0);  // notes saved via agent_note
  // B1-1: Model pricing lookup — keyed by model_name, values in $ per M tokens
  const [catalogPricing, setCatalogPricing] = useState<Record<string, { in: number; out: number }>>({});
  // Track the model_name used in the current/last run for cost calculation
  const [agentModelName, setAgentModelName] = useState<string>('');

  // ── B2-1: Plan-First mode ────────────────────────────────────────────────────
  const [planFirst, setPlanFirst] = useState<boolean>(() => {
    try { return localStorage.getItem('agent_plan_first') === 'true'; } catch { return false; }
  });
  /** True after a plan-only response completes — shows Proceed / Edit Plan buttons. */
  const [planAwaitingApproval, setPlanAwaitingApproval] = useState(false);
  /** Set before handlePlanProceed's auto-submit to suppress plan_first on the execution run. */
  // FAIL-16: Check sessionStorage at init so skip survives a component remount between plan and execute
  const _skipInit = (() => { try { if (sessionStorage.getItem('ide_skip_plan_once') === '1') { sessionStorage.removeItem('ide_skip_plan_once'); return true; } } catch {} return false; })();
  const skipPlanForNextSend = useRef<boolean>(_skipInit);
  const planFirstWasAutoSet = useRef(false); // FAIL-04: tracks auto-detected vs user-toggled
  /** Set by handlePlanProceed to trigger a send after promptText state update. */
  const autoSubmitAgentRef = useRef(false);

  // ── B3-2: Current agent action phase (derived from last tool name received) ──
  const [agentCurrentPhase, setAgentCurrentPhase] = useState<string>('');
  const agentCurrentPhaseRef = useRef(agentCurrentPhase);

  // ── B5-1: Plain-English description of the current in-progress tool call ─────
  const [agentLastAction, setAgentLastAction] = useState<string>('');
  const agentLastActionRef = useRef(agentLastAction);

  // ── B1-2: Cumulative cost across all runs in this IDE session ────────────────
  const [sessionTotalCost, setSessionTotalCost] = useState(0);

  // ── C3-4: Memory badge counts (lessons / scars / sessions in memory) ─────────
  const [memoryBadge, setMemoryBadge] = useState<{ lessons: number; scars: number; summaries: number } | null>(null);

  // ── C1-1: Workspace index build status ────────────────────────────────────────
  const [indexStatus, setIndexStatus] = useState<{
    running: boolean; done: number; total: number; currentFile: string;
  } | null>(null);

  // ── B3-3: Expanded state for grouped tool-call sections ──────────────────────
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  // ── F3-1: Per-message ratings map { messageId → 1 | -1 } ────────────────────
  const [messageRatings, setMessageRatings] = useState<Record<string, 1 | -1>>({});

  // ── B1-3: Large context confirmation gate ────────────────────────────────────
  const [largeContextPending, setLargeContextPending] = useState<string | null>(null);

  // ── Sprint 8: Collaboration Intelligence ─────────────────────────────────────
  // O1-1/O1-2: Cognitive load estimation signals
  const promptRewriteCountRef = useRef(0);         // times user edits prompt before sending
  const lastPromptChangeRef   = useRef<number>(0);
  const [saturationLevel,     setSaturationLevel] = useState<'normal' | 'elevated' | 'overloaded'>('normal');
  const [contextPrunedCount,  setContextPrunedCount] = useState(0);
  // M1-2 / N1-2: backtrack and divergence banners
  const [backtrackBanner,     setBacktrackBanner]  = useState<string | null>(null);
  const [divergenceBanner,    setDivergenceBanner] = useState<string | null>(null);
  // L1-1: SyncScore from last completed session
  const [lastSyncScore,       setLastSyncScore]    = useState<number | null>(null);

  // ── Sprint 9: Project Intelligence ───────────────────────────────────────────
  // Q1-2 / Q1-3: Domain reliability profiles — keyed by model_name
  interface DomainProfile { domain: string; total_runs: number; success_rate: number; avg_tokens: number; }
  const [domainProfiles, setDomainProfiles] = useState<Record<string, DomainProfile>>({});
  // Q1-1: Dominant programming domain detected from workspace file extensions
  const [workspaceDomain, setWorkspaceDomain] = useState<string>('general');
  // P1-3: Project personality — inferred temperament + signals
  interface ProjectPersonality { temperament: string; confidence: number; signals: { reason: string; weight: number }[]; human_override?: string; }
  const [projectPersonality, setProjectPersonality] = useState<ProjectPersonality | null>(null);

  // ── Sprint 10: Debate Mode (I0/I1) ───────────────────────────────────────────
  type DebatePhase = 'idle' | 'creating' | 'phase2' | 'phase3' | 'review' | 'applying';
  const [debatePhase, setDebatePhase]           = useState<DebatePhase>('idle');
  const [debateWorktreePath, setDebateWorktreePath] = useState<string | null>(null);
  const [debateDiff, setDebateDiff]             = useState<{ diff: string; changed_files: string[]; stat_summary: string } | null>(null);
  const [debateAgentBMsgs, setDebateAgentBMsgs] = useState<AgentMessage[]>([]);
  const [debateAgentAMsgs, setDebateAgentAMsgs] = useState<AgentMessage[]>([]);
  const [debateError, setDebateError]           = useState<string | null>(null);
  const debateSessionBRef = useRef<string>('');
  const debateSessionARef = useRef<string>('');

  // ── Sprint 10: J1 — Session Tool Approval ────────────────────────────────────
  interface ToolApprovalRequest { session_id: string; request_id: string; name: string; description: string; script: string; }
  const [toolApprovalRequest, setToolApprovalRequest] = useState<ToolApprovalRequest | null>(null);

  // ── AI-and-Me Phase 1: SyncScore sparkline + outcome ─────────────────────────
  interface SyncHistoryEntry { date: string; sync_score: number; momentum_score: number; reorientation_count: number; audit_quality: number; task: string; outcome: string; }
  const [syncHistory, setSyncHistory] = useState<SyncHistoryEntry[]>([]);
  const [latestRetrospective, setLatestRetrospective] = useState<{ text: string; file_path: string } | null>(null);
  const [retroRunning, setRetroRunning] = useState(false);
  const [lastAuditQuality, setLastAuditQuality] = useState<number | null>(null);
  const [lastMomentumScore, setLastMomentumScore] = useState<number | null>(null);

  // ── AI-and-Me Phase 2: Write confirmation + intent narration + correction ─────
  interface WriteConfirmRequest { request_id: string; path: string; old_content: string; new_content: string; }
  const [writeConfirmRequest, setWriteConfirmRequest] = useState<WriteConfirmRequest | null>(null);
  interface CmdApprovalRequest { session_id: string; command: string; reason: string; approval_token: string; }
  const [cmdApprovalRequest, setCmdApprovalRequest] = useState<CmdApprovalRequest | null>(null);
  const [autoApproveCommands, setAutoApproveCommands] = useState<boolean>(() => localStorage.getItem('agent_auto_approve_cmds') === 'true');
  const autoApproveCommandsRef = useRef<boolean>(localStorage.getItem('agent_auto_approve_cmds') === 'true');
  const [agentPerFileConfirm, setAgentPerFileConfirm] = useState<boolean>(() => localStorage.getItem('agent_per_file_confirm') === 'true');
  const [lastIntentText, setLastIntentText] = useState<string>(''); // text before most recent tool call
  const lastTextBeforeToolRef = useRef<string>(''); // accumulates text chunks between tool calls
  interface CorrectionTarget { msgId: string; text: string; }
  const [correctionTarget, setCorrectionTarget] = useState<CorrectionTarget | null>(null);
  const [correctionText, setCorrectionText] = useState('');

  // ── AI-and-Me Phase 3: Session history browser ───────────────────────────────
  interface SessionHistoryEntry { session_id: string; date: string; task: string; model: string; turn_count: number; tool_call_count: number; sync_score: number; momentum_score: number; audit_quality: number; outcome: string; files_modified: string[]; key_findings: string[]; workspace_path: string; has_messages: boolean; }
  const [sessionHistoryOpen, setSessionHistoryOpen] = useState(false);
  const [sessionHistory, setSessionHistory] = useState<SessionHistoryEntry[]>([]);
  const [sessionHistoryLoading, setSessionHistoryLoading] = useState(false);
  const [sessionHistorySearch, setSessionHistorySearch] = useState('');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [exportingHtml, setExportingHtml] = useState(false);

  // ── AI-and-Me Phase 3C/D/E: Onboarding ───────────────────────────────────────
  const [firstRunOpen, setFirstRunOpen] = useState<boolean>(() => localStorage.getItem('ide_first_run_complete') !== 'true');
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [tooltipStep, setTooltipStep] = useState<number>(0); // 0=hidden; 1/2/3=steps
  const firstAgentDoneRef = useRef(false);

  // ── Agent focus ──────────────────────────────────────────────────────────────
  type AgentPersona = 'none' | 'auditor';
  const [agentPersona, setAgentPersona] = useState<AgentPersona>('none');

  // ── AI-and-Me Phase 4D: Mouse hover context ──────────────────────────────────
  const [hoverContextEnabled, setHoverContextEnabled] = useState<boolean>(() => localStorage.getItem('hover_context_enabled') === 'true');
  const [hoverContext, setHoverContext] = useState<string>('');
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── H1-1 / H2-1: Notes panel state ──────────────────────────────────────────
  const [notesLessons,     setNotesLessons]     = useState<any[]>([]);
  const [notesWorkingMem,  setNotesWorkingMem]  = useState<any[]>([]);
  const [notesPeerMsgs,    setNotesPeerMsgs]    = useState<any[]>([]);
  const [notesUnread,      setNotesUnread]      = useState(0);
  const [newLessonText,    setNewLessonText]    = useState('');

  // ── C2 / COE toggle — reads from global COE state set by App.tsx header button ──
  const [coeActive, setCoeActive] = useState<boolean>(() => {
    try { return localStorage.getItem('coe_active') === 'true'; } catch { return false; }
  });
  // Sync with global header COE button via storage event
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'coe_active') setCoeActive(e.newValue === 'true');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => { localStorage.setItem('ide_model_band_collapsed', String(modelBandCollapsed)); }, [modelBandCollapsed]);
  useEffect(() => { localStorage.setItem('ide_center_view', centerView); }, [centerView]);
  useEffect(() => { localStorage.setItem('ide_tool_inspector_open', String(toolInspectorOpen)); }, [toolInspectorOpen]);
  useEffect(() => { localStorage.setItem('ide_workspace_health_open', String(workspaceHealthOpen)); }, [workspaceHealthOpen]);
  useEffect(() => { localStorage.removeItem('agent_persona'); }, []);

  const toggleToolCallExpanded = (msgId: string, callId: string) => {
    setAgentMessages(prev => prev.map(m =>
      m.id === msgId
        ? { ...m, toolCalls: (m.toolCalls ?? []).map(tc => tc.call_id === callId ? { ...tc, expanded: !tc.expanded } : tc) }
        : m
    ));
  };

  /** Explicitly chosen Conductor model ID — null until user selects one. */
  const [selectedConductorId, setSelectedConductorId] = useState<string | null>(
    () => localStorage.getItem('ide_conductor_model_id'),
  );
  // Conductor Files — plan / roadmap files visible only to user + Conductor, NOT sent to sub-agents
  const [conductorFiles, setConductorFiles] = useState<ConductorFile[]>(() => {
    try { return JSON.parse(localStorage.getItem('ide_conductor_files') ?? '[]'); } catch { return []; }
  });
  const [conductorFilesHeight, setConductorFilesHeight] = useState(() => Number(localStorage.getItem('ide_conductor_files_height')) || 160);
  const draggingPanel = useRef<'left' | 'right' | 'orchestra' | null>(null);
  const draggingTerminal = useRef(false);
  const draggingConductorFiles = useRef(false);
  const dragStartX = useRef(0);
  const dragStartY = useRef(0);
  const dragStartWidth = useRef(0);
  const dragStartTerminalHeight = useRef(0);
  const dragStartConductorFilesY = useRef(0);
  const dragStartConductorFilesH = useRef(0);

  const handleDividerMouseDown = useCallback((panel: 'left' | 'right' | 'orchestra') => (e: React.MouseEvent) => {
    e.preventDefault();
    draggingPanel.current = panel;
    dragStartX.current = e.clientX;
    dragStartWidth.current = panel === 'left' ? sidebarWidth : panel === 'right' ? promptWidth : orchestraWidth;
  }, [sidebarWidth, promptWidth, orchestraWidth]);

  const handleTerminalHandleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    draggingTerminal.current = true;
    dragStartY.current = e.clientY;
    dragStartTerminalHeight.current = terminalHeight;
  }, [terminalHeight]);

  const handleConductorFilesHandleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    draggingConductorFiles.current = true;
    dragStartConductorFilesY.current = e.clientY;
    dragStartConductorFilesH.current = conductorFilesHeight;
  }, [conductorFilesHeight]);

  useLayoutEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (draggingPanel.current) {
        const delta = e.clientX - dragStartX.current;
        if (draggingPanel.current === 'left') {
          setSidebarWidth(Math.max(140, Math.min(500, dragStartWidth.current + delta)));
        } else if (draggingPanel.current === 'right') {
          setPromptWidth(Math.max(200, Math.min(600, dragStartWidth.current - delta)));
        } else if (draggingPanel.current === 'orchestra') {
          setOrchestraWidth(Math.max(200, Math.min(600, dragStartWidth.current - delta)));
        }
      }
      if (draggingTerminal.current) {
        // dragging up (negative delta) = taller terminal
        const delta = dragStartY.current - e.clientY;
        setTerminalHeight(Math.max(80, Math.min(600, dragStartTerminalHeight.current + delta)));
      }
      if (draggingConductorFiles.current) {
        // dragging down = taller conductor files box
        const delta = e.clientY - dragStartConductorFilesY.current;
        setConductorFilesHeight(Math.max(80, Math.min(500, dragStartConductorFilesH.current + delta)));
      }
    };
    const onMouseUp = () => {
      draggingPanel.current = null;
      draggingTerminal.current = false;
      draggingConductorFiles.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    const onMouseDown = () => {
      if (draggingPanel.current) {
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
      }
      if (draggingTerminal.current) {
        document.body.style.cursor = 'row-resize';
        document.body.style.userSelect = 'none';
      }
      if (draggingConductorFiles.current) {
        document.body.style.cursor = 'row-resize';
        document.body.style.userSelect = 'none';
      }
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, []);

  useEffect(() => {
    invoke<any>('get_governance_state').then(state => setGovValid(state.is_valid)).catch(() => setGovValid(false));
  }, []);
  
  const [activeFile, setActiveFile] = useState<FileEntry | null>(() => {
    try {
      const s = localStorage.getItem('ide_active_file');
      return s ? JSON.parse(s) : null;
    } catch { return null; }
  });
  const [fileContent, setFileContent] = useState<string>('');
  const [liveFileContent, setLiveFileContent] = useState<string>('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [htmlPreviewError, setHtmlPreviewError] = useState<string | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isLoadingFolder, setIsLoadingFolder] = useState(false);

  const IMAGE_EXTENSIONS = new Set(['png','jpg','jpeg','gif','webp','bmp','svg','ico','tiff','tif','avif']);
  const isImageFile = (name: string) => IMAGE_EXTENSIONS.has(name.split('.').pop()?.toLowerCase() ?? '');
  const activeFileRelativePath = useMemo(() => {
    if (!activeFile) return '';
    const workspace = (workspacePath ?? '').replace(/\\/g, '/').replace(/\/$/, '');
    const filePath = activeFile.path.replace(/\\/g, '/');
    return workspace && filePath.toLowerCase().startsWith(workspace.toLowerCase() + '/')
      ? filePath.slice(workspace.length + 1)
      : filePath;
  }, [activeFile?.path, workspacePath]);
  const activeFileBreadcrumbParts = useMemo(
    () => activeFileRelativePath.split(/[\\/]/).filter(Boolean),
    [activeFileRelativePath],
  );
  const activeFileIsMarkdown = Boolean(activeFile && /\.(md|markdown|mdx)$/i.test(activeFile.name));
  const activeFileIsHtml = Boolean(activeFile && /\.(html|htm)$/i.test(activeFile.name));
  const markdownPreviewVisible = activeFileIsMarkdown && markdownPreviewOpen && !localPreviewOpen;
  const htmlPreviewVisible = activeFileIsHtml && htmlPreviewOpen && !localPreviewOpen;
  const editorPreviewPaneOpen = markdownPreviewVisible || htmlPreviewVisible || localPreviewOpen;
  const editorPreviewFull = editorPreviewPaneOpen && editorPreviewLayout === 'full';
  const escapeHtmlAttribute = useCallback((value: string) => value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;'), []);
  const normalizeLocalPreviewUrl = useCallback((rawValue: string) => {
    let candidate = rawValue.trim();
    if (!candidate) throw new Error('Enter a localhost URL or port, such as 5173.');
    if (/^\d{2,5}(\/.*)?$/.test(candidate)) {
      candidate = `http://127.0.0.1:${candidate}`;
    } else if (/^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?(\/.*)?$/i.test(candidate)) {
      candidate = `http://${candidate}`;
    }
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error('Use a valid local URL, such as http://127.0.0.1:5173/.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Local preview only supports http:// or https:// loopback URLs.');
    }
    if (parsed.username || parsed.password) {
      throw new Error('Local preview URLs cannot include usernames or passwords.');
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
    const isLoopbackHost = host === 'localhost'
      || host === '127.0.0.1'
      || host === '::1'
      || host.endsWith('.localhost');
    if (!isLoopbackHost) {
      throw new Error('Local preview only opens localhost, 127.0.0.1, or ::1.');
    }
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    if (LOCAL_PREVIEW_BLOCKED_PORTS.has(port)) {
      throw new Error(`Port ${port} is reserved for More AI or local model sidecars. Use your project dev server port instead.`);
    }
    return parsed.toString();
  }, []);
  const handleApplyLocalPreview = useCallback(() => {
    try {
      const normalizedUrl = normalizeLocalPreviewUrl(localPreviewInput);
      setLocalPreviewInput(normalizedUrl);
      setLocalPreviewUrl(normalizedUrl);
      setLocalPreviewError(null);
      setLocalPreviewOpen(true);
      localStorage.setItem('ide_local_preview_url', normalizedUrl);
    } catch (error) {
      setLocalPreviewError(error instanceof Error ? error.message : String(error));
      setLocalPreviewOpen(true);
    }
  }, [localPreviewInput, normalizeLocalPreviewUrl]);
  const filePathToBaseHref = useCallback((pathValue: string) => {
    const normalized = pathValue.replace(/\\/g, '/');
    const slash = normalized.lastIndexOf('/');
    if (slash < 0) return '';
    const directory = normalized.slice(0, slash + 1).replace(/ /g, '%20');
    if (/^[A-Za-z]:\//.test(directory)) return `file:///${directory}`;
    if (directory.startsWith('/')) return `file://${directory}`;
    return '';
  }, []);
  const htmlPreviewDocument = useMemo(() => {
    const content = liveFileContent;
    if (!activeFileIsHtml || !activeFile) return '';
    const baseHref = filePathToBaseHref(activeFile.path);
    const baseTag = baseHref ? `<base href="${escapeHtmlAttribute(baseHref)}">` : '';
    if (!baseTag) return content;
    if (/<head(\s[^>]*)?>/i.test(content)) {
      return content.replace(/<head(\s[^>]*)?>/i, match => `${match}${baseTag}`);
    }
    if (/<html(\s[^>]*)?>/i.test(content)) {
      return content.replace(/<html(\s[^>]*)?>/i, match => `${match}<head>${baseTag}</head>`);
    }
    return `<!doctype html><html><head>${baseTag}</head><body>${content}</body></html>`;
  }, [activeFile, activeFileIsHtml, escapeHtmlAttribute, filePathToBaseHref, liveFileContent]);
  useEffect(() => {
    if (!activeFileIsHtml && htmlPreviewOpen) setHtmlPreviewOpen(false);
  }, [activeFileIsHtml, htmlPreviewOpen]);
  useEffect(() => {
    localStorage.setItem('ide_local_preview_open', String(localPreviewOpen));
  }, [localPreviewOpen]);
  useEffect(() => {
    localStorage.setItem('ide_editor_preview_layout', editorPreviewLayout);
  }, [editorPreviewLayout]);
  const isMissingImagePreviewCommand = (error: unknown) => {
    const message = String(error).toLowerCase();
    return message.includes('read_workspace_image_data_url')
      && message.includes('command')
      && message.includes('not found');
  };
  const loadWorkspaceImagePreview = useCallback(async (targetPath: string) => {
    if (!workspacePath) throw new Error('Open a workspace folder before previewing image files.');
    try {
      return await invoke<string>('read_workspace_image_data_url', { workspacePath, targetPath });
    } catch (error) {
      if (isMissingImagePreviewCommand(error)) {
        console.warn(
          '[IDE] read_workspace_image_data_url is not registered in this running Tauri backend yet; falling back to asset preview until restart.',
          error,
        );
        return convertFileSrc(targetPath);
      }
      throw error;
    }
  }, [workspacePath]);

  // Reload active file content after refresh — path is restored from localStorage but content is lost
  useEffect(() => {
    if (!activeFile || !workspacePath || fileContent || isLoadingFile) return;
    if (isImageFile(activeFile.name)) {
      let cancelled = false;
      setFileError(null);
      setFileContent('');
      setImagePreviewUrl(null);
      setIsLoadingFile(true);
      loadWorkspaceImagePreview(activeFile.path)
        .then(url => {
          if (cancelled) return;
          setImagePreviewUrl(url);
        })
        .catch(e => {
          if (cancelled) return;
          setFileError(`Could not preview image: ${String(e)}`);
        })
        .finally(() => {
          if (!cancelled) setIsLoadingFile(false);
        });
      return () => { cancelled = true; };
    }
    setIsLoadingFile(true);
    const isConductorFile = conductorFiles.some(f => f.path === activeFile.path);
    const readCmd = isConductorFile
      ? invoke<string>('read_conductor_file', { targetPath: activeFile.path })
      : invoke<string>('read_file_content', { workspacePath, targetPath: activeFile.path });
    readCmd.then(content => {
      setFileContent(content);
      setLiveFileContent(content);
      editedContentRef.current = content;
    }).catch(e => setFileError(String(e)))
    .finally(() => setIsLoadingFile(false));
  }, [workspacePath, activeFile?.path]);

  const handleOpenFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
      });
      
      if (selected && typeof selected === 'string') {
        setWorkspacePath(selected);
        setActiveFile(null);
        setFileContent('');
        setLiveFileContent('');
        setHtmlPreviewError(null);
        setSelectedText('');
        setMonacoDiagnostics([]);
        setIsLoadingFolder(true);
        setP2pSandboxPath(null); // Clear sandbox mode on manual open
        // Phase 9.2: register as the approved Orchestrate workspace and store the opaque capability ID.
        invoke<string>('set_approved_orchestrate_workspace', { workspacePath: selected })
          .then(capId => setOrchCapabilityId(capId))
          .catch(() => {});
        // Load any existing project context for this workspace
        invoke<ProjectContextRecord | null>('get_active_project_context', { projectPath: selected })
          .then(ctx => setActiveProjectContext(ctx))
          .catch(() => {});
        
        try {
          const entries = await invoke<FileEntry[]>('read_dir', {
            workspacePath: selected,
            targetPath: selected
          });
          setRootEntries(entries);
        } catch (dirErr) {
          console.error(dirErr);
          alert("Failed to read directory contents: " + dirErr);
        } finally {
          setIsLoadingFolder(false);
        }
      }
    } catch (e) {
      console.error(e);
      alert("Failed to open folder dialog: " + e);
    }
  };

  const handleFileSelect = async (entry: FileEntry) => {
    if (!workspacePath) return;
    setCenterView('editor');
    setActiveFile(entry);
    setIsLoadingFile(true);
    setFileError(null);
    setHtmlPreviewError(null);
    setFileContent('');
    setLiveFileContent('');
    setImagePreviewUrl(null);
    setIsDirty(false);
    setSelectedText('');
    setMonacoDiagnostics([]);
    editedContentRef.current = '';

    if (isImageFile(entry.name)) {
      try {
        const url = await loadWorkspaceImagePreview(entry.path);
        setImagePreviewUrl(url);
      } catch (e: any) {
        setFileError(`Could not preview image: ${String(e)}`);
      } finally {
        setIsLoadingFile(false);
      }
      return;
    }

    try {
      const content = await invoke<string>('read_file_content', { workspacePath, targetPath: entry.path });
      setFileContent(content);
      setLiveFileContent(content);
      editedContentRef.current = content;
    } catch (e: any) {
      const errStr = e.toString();
      if (errStr.toLowerCase().includes('binary') || errStr.toLowerCase().includes('large') || errStr.toLowerCase().includes('size') || errStr.toLowerCase().includes('encoding')) {
        setImagePreviewUrl(convertFileSrc(entry.path));
        setFileError(null);
      } else {
        setFileError(errStr);
      }
    } finally {
      setIsLoadingFile(false);
    }
  };

  const handleEditorChange = (value: string) => {
    editedContentRef.current = value;
    setLiveFileContent(value);
    setIsDirty(value !== fileContent);
  };

  // Fires for every character-level Monaco change; sends CRDT delta to peer when in sandbox
  const handleEditorChangeRaw = async (changes: import('monaco-editor').editor.IModelContentChange[]) => {
    if (crdtApplyingRef.current) return; // skip: this change came from a remote CRDT update
    const sid = p2pSessionId;
    if (!sid || !p2pSandboxPath || !activeFile) return;
    const filePath = activeFile.path.replace(/\\/g, '/');
    for (const change of changes) {
      try {
        const delta = await invoke<number[][]>('splice_crdt_text', {
          sessionId: sid,
          filePath,
          index: change.rangeOffset,
          deleteCount: change.rangeLength,
          insert: change.text,
        });
        if (delta.length > 0) {
          await invoke('broadcast_crdt_changes', { sessionId: sid, filePath, changes: delta });
        }
      } catch (err) { console.error('CRDT splice error:', err); }
    }
  };

  // Add a file or folder from the host filesystem into the active sandbox
  const handleAddToWorkspace = async () => {
    const sid = p2pSessionId;
    if (!sid) return;
    try {
      const selected = await open({ multiple: false });
      if (!selected || typeof selected !== 'string') return;
      await invoke('add_to_workspace', { sessionId: sid, localPath: selected });
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath: p2pSandboxPath!, targetPath: p2pSandboxPath! });
      setRootEntries(entries);
    } catch (e) { console.error('Add to workspace failed:', e); }
  };

  // Set the local folder that sandbox changes mirror into
  const handleSetSyncTarget = async () => {
    const sid = p2pSessionId;
    if (!sid) return;
    try {
      await invoke('pick_sync_target', { sessionId: sid, copyExisting: false });
    } catch (e) { console.error('Set sync target failed:', e); }
  };

  const writeLocalFileHistorySnapshot = useCallback(async (kind: 'before' | 'after', content: string) => {
    const wp = workspacePathRef.current;
    if (!wp || !activeFile || !activeFileRelativePath) return;
    const safePath = activeFileRelativePath
      .replace(/^[A-Za-z]:/, '')
      .replace(/[\\/]+/g, '__')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .slice(0, 160) || activeFile.name;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const historyPath = `.more_ai/file-history/${safePath}/${stamp}-${kind}.txt`;
    const historyBody = [
      `# ${kind} save snapshot`,
      `file: ${activeFileRelativePath}`,
      `captured: ${new Date().toISOString()}`,
      '',
      content,
    ].join('\n');
    try {
      await invoke('write_file_content', {
        workspacePath: wp,
        relativePath: historyPath,
        content: historyBody,
      });
    } catch (error) {
      console.warn('[IDE] Could not write local file history snapshot:', error);
    }
  }, [activeFile, activeFileRelativePath]);

  const handleSaveFile = async () => {
    if (!workspacePath || !activeFile || !isDirty) return;
    const workspace = workspacePath.replace(/\\/g, '/');
    const filePath = activeFile.path.replace(/\\/g, '/');
    const relativePath = filePath.toLowerCase().startsWith(workspace.toLowerCase() + '/')
      ? filePath.slice(workspace.length + 1)
      : activeFile.path;
    try {
      await writeLocalFileHistorySnapshot('before', fileContent);
      await invoke('write_file_content', { workspacePath, relativePath, content: editedContentRef.current });
      await writeLocalFileHistorySnapshot('after', editedContentRef.current);
      setFileContent(editedContentRef.current);
      setLiveFileContent(editedContentRef.current);
      setIsDirty(false);
    } catch (e) {
      alert('Save failed: ' + e);
    }
  };

  const handleDeleteEntry = async (entry: FileEntry) => {
    if (!workspacePath) return;
    const msg = entry.is_dir
      ? `Delete folder "${entry.name}" and all its contents?`
      : `Delete "${entry.name}"?`;
    if (!window.confirm(msg)) return;
    try {
      await invoke('delete_file', { workspacePath, targetPath: entry.path });
      if (activeFile?.path === entry.path) { setActiveFile(null); setFileContent(''); setLiveFileContent(''); setHtmlPreviewError(null); setIsDirty(false); }
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
    } catch (e) { alert('Delete failed: ' + e); }
    setContextMenu(null);
  };

  const handleRenameConfirm = async () => {
    if (!workspacePath || !renaming || !renaming.value.trim()) return;
    try {
      const newPath = await invoke<string>('rename_file', { workspacePath, fromPath: renaming.entry.path, newName: renaming.value.trim() });
      if (activeFile?.path === renaming.entry.path) {
        setActiveFile({ ...renaming.entry, name: renaming.value.trim(), path: newPath });
      }
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
    } catch (e) { alert('Rename failed: ' + e); }
    setRenaming(null);
    setContextMenu(null);
  };

  const handleCreateFile = async (parentPath: string, name: string) => {
    if (!workspacePath || !name.trim()) return;
    const workspace = workspacePath.replace(/\\/g, '/');
    const parent = parentPath.replace(/\\/g, '/');
    const relative = (parent.toLowerCase().startsWith(workspace.toLowerCase() + '/')
      ? parent.slice(workspace.length + 1) + '/' + name.trim()
      : name.trim());
    try {
      await invoke('write_file_content', { workspacePath, relativePath: relative, content: '' });
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
    } catch (e) { alert('Create failed: ' + e); }
    setNewFileParent(null);
    setNewFileName('');
    setContextMenu(null);
  };

  const [promptText, setPromptText] = useState('');
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);
  const updatePromptText = useCallback((next: string) => {
    setPromptText(next);
    if (next.length > 0 && promptText.length > 0) {
      const now = Date.now();
      if (now - lastPromptChangeRef.current > 2000) {
        promptRewriteCountRef.current += 1;
        if (promptRewriteCountRef.current >= 4) {
          setSaturationLevel('overloaded');
        } else if (promptRewriteCountRef.current >= 2) {
          setSaturationLevel('elevated');
        }
      }
      lastPromptChangeRef.current = now;
    }
  }, [promptText]);
  const [contextFiles, setContextFiles] = useState<ContextFile[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('ide_context_files') ?? '[]') as ContextFile[];
      return Array.isArray(parsed) ? contextFileStorageSnapshot(parsed) : [];
    } catch { return []; }
  });
  const [isSending, setIsSending] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [hardStopBusy, setHardStopBusy] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const noAutoApplySessionIdsRef = useRef<Set<string>>(new Set());
  const [allModels, setAllModels] = useState<ModelRecord[]>([]);
  const modelsRef = useRef<ModelRecord[]>([]);
  const [ideOllamaPullStatus, setIdeOllamaPullStatus] = useState<string | null>(null);
  const [swarmActiveModelIds, setSwarmActiveModelIds] = useState<Set<string>>(new Set());
  const swarmModelIdsRef = useRef<{ local: Set<string>; online: Set<string> }>({ local: new Set(), online: new Set() });
  const [ideMessages, setIdeMessages] = useState<IdeMessage[]>(() => {
    try { return JSON.parse(localStorage.getItem('ide_messages') ?? '[]'); } catch { return []; }
  });
  const activeSessionModelIds = useRef<string[]>([]);
  const ideScrollRef = useRef<HTMLDivElement>(null);
  const [boundaryEval, setBoundaryEval] = useState<BoundaryEvaluation | null>(null);
  const [ideCopied, setIdeCopied] = useState(false);
  const [agentCopied, setAgentCopied] = useState(false);

  // ── Context Scope Controls (Phase 2 — ROADMAP) ──
  const [contextScope, setContextScope] = useState<ContextScope>(
    () => (localStorage.getItem('ide_context_scope') as ContextScope | null) ?? 'custom'
  );
  const [isLoadingProject, setIsLoadingProject] = useState(false);
  const [projectFileCount, setProjectFileCount] = useState(0);
  const [ideSaved, setIdeSaved] = useState(false);
  const [agentSaved, setAgentSaved] = useState(false);
  const [newSessionConfirmArmed, setNewSessionConfirmArmed] = useState(false);

  // Persistent conversation ID — links all turns in swarm_messages DB (survives restarts)
  const [ideConversationId, setIdeConversationId] = useState<string>(() => {
    const stored = localStorage.getItem('ide_conversation_id');
    if (stored) return stored;
    const fresh = crypto.randomUUID();
    localStorage.setItem('ide_conversation_id', fresh);
    return fresh;
  });
  const ideConversationIdRef = useRef(ideConversationId);
  ideConversationIdRef.current = ideConversationId;

  const startNewIdeConversation = () => {
    setNewSessionConfirmArmed(false);
    const fresh = crypto.randomUUID();
    localStorage.setItem('ide_conversation_id', fresh);
    setIdeConversationId(fresh);
    setIdeMessages([]);
    ideHistoryRef.current = [];
    setSessionTotalCost(0);   // B1-2: reset session cost on new conversation
    setMessageRatings({});    // F3-1: clear ratings for new conversation
    setAgentMessages([]);     // clear agent history too
    agentContinuationRef.current = null;
    agentInterruptPendingRef.current = false;
    agentInterruptedSessionsRef.current.clear();
    setAgentInterruptCheckpoint(null);
  };

  useEffect(() => {
    if (!newSessionConfirmArmed) return;
    const timer = window.setTimeout(() => setNewSessionConfirmArmed(false), 5000);
    return () => window.clearTimeout(timer);
  }, [newSessionConfirmArmed]);

  // Conversation history for multi-turn context (kept as fallback for first turn)
  const ideHistoryRef = useRef<{ role: string; content: string }[]>([]);
  // Accumulated response text per model for the current turn (keyed by modelId)
  const ideCurrentResponsesRef = useRef<Map<string, string>>(new Map());

  // Auto-continue state
  const [autoContinue, setAutoContinue] = useState(false);
  const autoContinueRef = useRef(false);
  const toggleAutoContinue = () => {
    const next = !autoContinueRef.current;
    autoContinueRef.current = next;
    setAutoContinue(next);
  };

  // Auto-apply state — when on, every file write is saved to disk immediately without clicking Apply
  const [autoApply, setAutoApply] = useState(() => localStorage.getItem('ide_auto_apply') === '1');
  const autoApplyRef = useRef(localStorage.getItem('ide_auto_apply') === '1');
  const toggleAutoApply = () => {
    const next = !autoApplyRef.current;
    autoApplyRef.current = next;
    setAutoApply(next);
    localStorage.setItem('ide_auto_apply', next ? '1' : '0');
  };

  // Always-fresh workspace path ref for use inside stream effect closures
  const workspacePathRef = useRef<string | null>(null);
  workspacePathRef.current = workspacePath;

  const refreshWorkspaceTree = useCallback(async (reason = 'manual') => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    try {
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath: wp, targetPath: wp });
      setRootEntries(entries);
    } catch (e) {
      console.warn(`[IDE] Workspace tree refresh failed after ${reason}:`, e);
    }
  }, []);

  const workspaceRelativePath = useCallback((targetPath: string): string => {
    const wp = workspacePathRef.current?.replace(/\\/g, '/').replace(/\/$/, '') ?? '';
    const normalized = targetPath.replace(/\\/g, '/');
    if (wp && normalized.toLowerCase().startsWith(wp.toLowerCase() + '/')) {
      return normalized.slice(wp.length + 1);
    }
    return normalized;
  }, []);

  const dropTargetRelativeDir = useCallback((target?: FileEntry | null): string => {
    if (!target) return '';
    const rel = workspaceRelativePath(target.path);
    if (target.is_dir) return rel === workspacePathRef.current ? '' : rel;
    const slash = rel.lastIndexOf('/');
    return slash >= 0 ? rel.slice(0, slash) : '';
  }, [workspaceRelativePath]);

  const importDroppedFiles = useCallback(async (files: File[], target?: FileEntry | null) => {
    const wp = workspacePathRef.current;
    if (!wp || files.length === 0) return;
    const targetRelativeDir = dropTargetRelativeDir(target);
    setWorkspaceDropNotice(`Importing ${files.length} file${files.length === 1 ? '' : 's'}...`);
    let imported = 0;
    let failed = 0;
    for (const file of files) {
      try {
        const sourcePath = (file as File & { path?: string }).path;
        if (sourcePath) {
          await invoke<string>('import_workspace_file_from_path', {
            workspacePath: wp,
            sourcePath,
            targetRelativeDir,
          });
        } else {
          const relativePath = [targetRelativeDir, file.name].filter(Boolean).join('/');
          const dataBase64 = await fileToBase64(file);
          await invoke('import_workspace_file_base64', {
            workspacePath: wp,
            relativePath,
            dataBase64,
          });
        }
        imported += 1;
      } catch (error) {
        failed += 1;
        console.warn('[IDE] dropped file import failed:', error);
      }
    }
    await refreshWorkspaceTree('drag-and-drop import');
    setWorkspaceDropNotice(
      failed > 0
        ? `Imported ${imported}; ${failed} failed.`
        : `Imported ${imported} file${imported === 1 ? '' : 's'}.`
    );
    window.setTimeout(() => setWorkspaceDropNotice(null), 3500);
  }, [dropTargetRelativeDir, refreshWorkspaceTree]);

  const appendAgentRunTrace = useCallback((item: Omit<AgentRunTraceItem, 'id' | 'at'>) => {
    const nextItem: AgentRunTraceItem = {
      ...item,
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
    };
    agentRunTraceRef.current = [...agentRunTraceRef.current, nextItem].slice(-300);
    setAgentRunTrace(agentRunTraceRef.current);
  }, []);

  const persistAgentRunTrace = useCallback(async (sessionId: string) => {
    const wp = workspacePathRef.current;
    if (!wp || !sessionId || agentRunTraceRef.current.length === 0) return;
    try {
      await invoke('write_file_content', {
        workspacePath: wp,
        relativePath: `.more_ai/agent-traces/${sessionId}.json`,
        content: JSON.stringify({
          sessionId,
          savedAt: new Date().toISOString(),
          workspacePath: wp,
          items: agentRunTraceRef.current,
        }, null, 2),
      });
    } catch (error) {
      console.warn('[IDE] failed to persist agent run trace:', error);
    }
  }, []);

  const getToolInspectorSessionId = useCallback(() => {
    return agentSessionIdRef.current || lastAgentSessionId || IDE_TOOL_INSPECTOR_SESSION;
  }, [lastAgentSessionId]);

  const refreshSessionTools = useCallback(async () => {
    const sessionId = getToolInspectorSessionId();
    if (!sessionId) return;
    setSessionToolsLoading(true);
    try {
      const tools = await invoke<SessionToolSummary[]>('list_session_tools', { sessionId });
      setSessionTools(tools);
      setSessionToolStatus(`${tools.length} tool${tools.length === 1 ? '' : 's'} ready`);
    } catch (error) {
      setSessionToolStatus(`Tool inspector unavailable: ${String(error)}`);
    } finally {
      setSessionToolsLoading(false);
    }
  }, [getToolInspectorSessionId]);

  const revokeSessionTool = useCallback(async (name: string) => {
    const sessionId = getToolInspectorSessionId();
    try {
      await invoke('revoke_session_tool', { sessionId, name });
      setSessionToolStatus(`Revoked ${name}`);
      await refreshSessionTools();
    } catch (error) {
      setSessionToolStatus(`Revoke failed: ${String(error)}`);
    }
  }, [getToolInspectorSessionId, refreshSessionTools]);

  const setSessionToolEnabled = useCallback(async (tool: SessionToolSummary, enabled: boolean) => {
    const sessionId = tool.session_id || getToolInspectorSessionId();
    try {
      const tools = await invoke<SessionToolSummary[]>('set_session_tool_enabled', { sessionId, name: tool.name, enabled });
      setSessionTools(tools);
      setSessionToolStatus(`${enabled ? 'Enabled' : 'Disabled'} ${tool.name}`);
    } catch (error) {
      setSessionToolStatus(`${enabled ? 'Enable' : 'Disable'} failed: ${String(error)}`);
    }
  }, [getToolInspectorSessionId]);

  const testSessionTool = useCallback(async (tool: SessionToolSummary) => {
    if (!workspacePathRef.current) return;
    const sessionId = tool.session_id || getToolInspectorSessionId();
    try {
      const result = await invoke<string>('test_session_tool', {
        workspacePath: workspacePathRef.current,
        sessionId,
        name: tool.name,
      });
      setSessionToolStatus(result.split('\n')[0] || `Tested ${tool.name}`);
    } catch (error) {
      setSessionToolStatus(`Test failed: ${String(error)}`);
    }
  }, [getToolInspectorSessionId]);

  const deleteSessionTool = useCallback(async (tool: SessionToolSummary) => {
    if (!workspacePathRef.current) return;
    const sessionId = tool.session_id || getToolInspectorSessionId();
    try {
      const tools = await invoke<SessionToolSummary[]>('delete_workspace_tool', {
        workspacePath: workspacePathRef.current,
        sessionId,
        name: tool.name,
      });
      setSessionTools(tools);
      setSessionToolStatus(`Deleted ${tool.name}`);
      await refreshWorkspaceTree('delete session tool');
    } catch (error) {
      setSessionToolStatus(`Delete failed: ${String(error)}`);
    }
  }, [getToolInspectorSessionId, refreshWorkspaceTree]);

  const rollbackSessionTool = useCallback(async (tool: SessionToolSummary) => {
    if (!workspacePathRef.current) return;
    const sessionId = tool.session_id || getToolInspectorSessionId();
    try {
      const tools = await invoke<SessionToolSummary[]>('rollback_workspace_tool', {
        workspacePath: workspacePathRef.current,
        sessionId,
        name: tool.name,
      });
      setSessionTools(tools);
      setSessionToolStatus(`Rolled back ${tool.name}`);
      await refreshWorkspaceTree('rollback session tool');
    } catch (error) {
      setSessionToolStatus(`Rollback failed: ${String(error)}`);
    }
  }, [getToolInspectorSessionId, refreshWorkspaceTree]);

  const promoteSessionTool = useCallback(async (tool: SessionToolSummary) => {
    if (!workspacePathRef.current) return;
    try {
      const savedPath = await invoke<string>('promote_session_tool', {
        workspacePath: workspacePathRef.current,
        name: tool.name,
        description: tool.description,
        script: tool.script,
      });
      setSessionToolStatus(`Promoted to ${savedPath}`);
      await refreshWorkspaceTree('promote session tool');
    } catch (error) {
      setSessionToolStatus(`Promote failed: ${String(error)}`);
    }
  }, [refreshWorkspaceTree]);

  const importSessionTool = useCallback(async () => {
    if (!workspacePathRef.current) return;
    try {
      const imported = await invoke<SessionToolSummary[]>('import_workspace_tool', {
        workspacePath: workspacePathRef.current,
        sessionId: getToolInspectorSessionId(),
      });
      setSessionTools(imported);
      setSessionToolStatus(`Imported ${imported.length} workspace tool${imported.length === 1 ? '' : 's'}`);
    } catch (error) {
      setSessionToolStatus(`Import failed: ${String(error)}`);
    }
  }, [getToolInspectorSessionId]);

  const exportSessionTool = useCallback(async (tool: SessionToolSummary) => {
    const filePath = await dialogSave({
      title: `Export ${tool.name}`,
      defaultPath: `${tool.name}.tool.json`,
      filters: [{ name: 'More AI Tool', extensions: ['json'] }],
    });
    if (!filePath) return;
    const payload = JSON.stringify({
      name: tool.name,
      description: tool.description,
      script: tool.script,
      source: tool.source || 'session',
      approved_at: tool.approved_at,
      version: tool.version || '0.1.0',
      author_model: tool.author_model || agentModelName || 'unknown',
      permissions: tool.permissions || ['workspace'],
      tests: tool.tests || [],
      hash: tool.hash || '',
      changelog: tool.changelog || 'Exported from More AI IDE.',
      trust_label: tool.trust_label || 'exported unsigned',
      enabled: tool.enabled !== false,
      exported_at: new Date().toISOString(),
      format: 'more-ai.workspace-tool.v1',
    }, null, 2);
    try {
      await invoke('save_text_file', { path: filePath, content: payload });
      setSessionToolStatus(`Exported ${tool.name}`);
    } catch (error) {
      setSessionToolStatus(`Export failed: ${String(error)}`);
    }
  }, []);

  const loadProjectMemory = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp) {
      setProjectMemoryText('');
      setProjectMemoryDraft('');
      setProjectMemoryEditing(false);
      setProjectMemoryStatus(null);
      return;
    }
    const sep = wp.includes('/') && !wp.includes('\\') ? '/' : '\\';
    const memoryPath = `${wp}${sep}.more_ai${sep}project_memory.md`;
    try {
      const content = await invoke<string>('read_file_content', { workspacePath: wp, targetPath: memoryPath });
      setProjectMemoryText(content);
      setProjectMemoryDraft(content);
      const lines = content.split('\n').filter(l => l.trim()).length;
      const kb = (new TextEncoder().encode(content).length / 1024).toFixed(1);
      setProjectMemoryStatus(`${lines} lines · ${kb} KB · workspace scoped`);
    } catch {
      const empty = [
        '# Project Memory',
        '',
        'Current goal:',
        '',
        'Last known working state:',
        '',
        'Important files:',
        '',
        'Commands run:',
        '',
        'Blockers:',
        '',
        'Next suggested step:',
        '',
      ].join('\n');
      setProjectMemoryText(empty);
      setProjectMemoryDraft(empty);
      setProjectMemoryStatus('No project memory yet');
    }
  }, []);

  const saveProjectMemory = useCallback(async (content?: string) => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    const next = content ?? projectMemoryDraft;
    try {
      await invoke('write_file_content', {
        workspacePath: wp,
        relativePath: '.more_ai/project_memory.md',
        content: next,
      });
      setProjectMemoryText(next);
      setProjectMemoryDraft(next);
      setProjectMemoryEditing(false);
      const lines = next.split('\n').filter((l: string) => l.trim()).length;
      const kb = (new TextEncoder().encode(next).length / 1024).toFixed(1);
      setProjectMemoryStatus(`Saved · ${lines} lines · ${kb} KB · workspace scoped`);
      await refreshWorkspaceTree('project memory saved');
    } catch (error) {
      setProjectMemoryStatus(`Save failed: ${String(error)}`);
    }
  }, [projectMemoryDraft, refreshWorkspaceTree]);

  const clearProjectMemory = useCallback(async () => {
    const empty = '# Project Memory\n\nCurrent goal:\n\nLast known working state:\n\nImportant files:\n\nCommands run:\n\nBlockers:\n\nNext suggested step:\n';
    await saveProjectMemory(empty);
    setProjectMemoryStatus('Cleared project memory');
  }, [saveProjectMemory]);

  const archiveProjectMemory = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp || !projectMemoryText.trim()) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try {
      await invoke('write_file_content', {
        workspacePath: wp,
        relativePath: `.more_ai/archive/project_memory-${stamp}.md`,
        content: projectMemoryText,
      });
      setProjectMemoryStatus('Archived project memory');
      await refreshWorkspaceTree('project memory archived');
    } catch (error) {
      setProjectMemoryStatus(`Archive failed: ${String(error)}`);
    }
  }, [projectMemoryText, refreshWorkspaceTree]);

  const refreshGitStatus = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp) {
      setGitStatusSnapshot(null);
      setGitRemoteStatus(null);
      setGitToolAvailability(null);
      setGitPushPreflight(null);
      setGitHubTokenStatus(null);
      setGitStatusMessage('Open a workspace folder');
      return;
    }
    try {
      const install = await invoke<GitInstallStatus>('git_install_status');
      setGitInstallStatus(install);
      if (!install.installed) {
        setGitStatusSnapshot(null);
        setGitBranches([]);
        setGitIdentity(null);
        setGitRemoteStatus(null);
        setGitToolAvailability(null);
        setGitPushPreflight(null);
        setGitHubTokenStatus(null);
        setGitStatusMessage(install.setup_hint);
        return;
      }
      const status = await invoke<GitStatusSnapshot>('get_git_status', { repoPath: wp });
      setGitStatusSnapshot(status);
      setGitStatusMessage(status.is_repo ? 'Git snapshot ready' : 'Not a Git repository');
      if (status.is_repo) {
        invoke<GitIdentity>('git_get_local_identity', { repoPath: wp })
          .then(identity => {
            setGitIdentity(identity);
            setGitIdentityName(identity.user_name || 'MoreAI');
            setGitIdentityEmail(identity.user_email || 'more-ai-agent@example.local');
          })
          .catch(() => setGitIdentity(null));
        invoke<GitBranchSummary[]>('git_list_branches', { repoPath: wp })
          .then(branches => {
            setGitBranches(branches);
            const current = branches.find(branch => branch.current);
            if (current) setGitBranchName(current.name);
          })
          .catch(() => setGitBranches([]));
        invoke<GitRemoteStatus>('git_remote_status', { repoPath: wp })
          .then(remote => {
            setGitRemoteStatus(remote);
            const origin = remote.remotes.find(item => item.name === 'origin') || remote.remotes[0];
            if (origin) {
              setGitRemoteName(origin.name);
              setGitRemoteUrl(origin.push_url || origin.fetch_url);
            } else {
              setGitRemoteName(name => name || 'origin');
              setGitRemoteUrl('');
            }
          })
          .catch(() => setGitRemoteStatus(null));
        invoke<GitToolAvailability>('git_tool_availability', { repoPath: wp })
          .then(setGitToolAvailability)
          .catch(() => setGitToolAvailability(null));
        invoke<GitPushPreflight>('git_push_preflight', { repoPath: wp })
          .then(setGitPushPreflight)
          .catch(() => setGitPushPreflight(null));
        invoke<GitHubTokenStatus>('git_github_token_status')
          .then(setGitHubTokenStatus)
          .catch(() => setGitHubTokenStatus(null));
      } else {
        setGitBranches([]);
        setGitIdentity(null);
        setGitRemoteStatus(null);
        setGitToolAvailability(null);
        setGitPushPreflight(null);
        setGitHubTokenStatus(null);
      }
    } catch (error) {
      setGitStatusSnapshot(null);
      setGitRemoteStatus(null);
      setGitToolAvailability(null);
      setGitPushPreflight(null);
      setGitHubTokenStatus(null);
      setGitStatusMessage(`Git status unavailable: ${String(error)}`);
    }
  }, []);

  const showGitDiff = useCallback(async (file: GitChangedFile) => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    try {
      const staged = file.bucket === 'staged';
      const diff = await invoke<string>('git_file_diff', { repoPath: wp, path: file.path, staged });
      setGitDiffPath(file.path);
      setGitDiffText(diff.trim() || `No ${staged ? 'staged' : 'working tree'} diff for ${file.path}.`);
      setGitActionMessage(`Diff loaded for ${file.path}`);
    } catch (error) {
      setGitActionMessage(`Diff failed: ${String(error)}`);
    }
  }, []);

  const stageGitFile = useCallback(async (file: GitChangedFile) => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    try {
      const msg = await invoke<string>('git_stage_file', { repoPath: wp, path: file.path });
      setGitActionMessage(msg);
      await refreshGitStatus();
    } catch (error) {
      setGitActionMessage(`Stage failed: ${String(error)}`);
    }
  }, [refreshGitStatus]);

  const unstageGitFile = useCallback(async (file: GitChangedFile) => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    try {
      const msg = await invoke<string>('git_unstage_file', { repoPath: wp, path: file.path });
      setGitActionMessage(msg);
      await refreshGitStatus();
    } catch (error) {
      setGitActionMessage(`Unstage failed: ${String(error)}`);
    }
  }, [refreshGitStatus]);

  const discardGitFile = useCallback(async (file: GitChangedFile) => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    const untracked = file.bucket === 'untracked';
    const message = untracked
      ? `Delete untracked file ${file.path}? This cannot be undone.`
      : `Discard working tree changes in ${file.path}? This cannot be undone.`;
    if (!window.confirm(message)) return;
    try {
      const msg = await invoke<string>('git_discard_file', { repoPath: wp, path: file.path, untracked });
      setGitActionMessage(msg);
      await refreshGitStatus();
      await refreshWorkspaceTree('git discard');
    } catch (error) {
      setGitActionMessage(`Discard failed: ${String(error)}`);
    }
  }, [refreshGitStatus, refreshWorkspaceTree]);

  const commitStagedGitFiles = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp || !gitCommitMessage.trim()) return;
    if (!window.confirm('Commit currently staged files?')) return;
    try {
      const hash = await invoke<string>('git_commit_staged', { repoPath: wp, message: gitCommitMessage.trim() });
      setGitActionMessage(`Committed ${hash.slice(0, 12)}`);
      setGitCommitMessage('');
      await refreshGitStatus();
    } catch (error) {
      setGitActionMessage(`Commit failed: ${String(error)}`);
    }
  }, [gitCommitMessage, refreshGitStatus]);

  const switchGitBranch = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp || !gitBranchName.trim()) return;
    if ((gitStatusSnapshot?.dirty_count ?? 0) > 0 && !window.confirm('Switch branch with local changes present?')) return;
    try {
      const msg = await invoke<string>('git_switch_branch', { repoPath: wp, branch: gitBranchName.trim() });
      setGitActionMessage(msg);
      await refreshGitStatus();
      await refreshWorkspaceTree('git branch switch');
    } catch (error) {
      setGitActionMessage(`Switch failed: ${String(error)}`);
    }
  }, [gitBranchName, gitStatusSnapshot?.dirty_count, refreshGitStatus, refreshWorkspaceTree]);

  const createGitBranch = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp || !gitBranchName.trim()) return;
    try {
      const msg = await invoke<string>('git_create_branch', { repoPath: wp, branch: gitBranchName.trim() });
      setGitActionMessage(msg);
      await refreshGitStatus();
      await refreshWorkspaceTree('git branch create');
    } catch (error) {
      setGitActionMessage(`Create branch failed: ${String(error)}`);
    }
  }, [gitBranchName, refreshGitStatus, refreshWorkspaceTree]);

  const initializeGitRepository = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    if (!window.confirm('Initialize a Git repository in this workspace?')) return;
    try {
      const msg = await invoke<string>('git_init_repo', { repoPath: wp });
      setGitActionMessage(msg);
      await refreshGitStatus();
      await refreshWorkspaceTree('git init');
    } catch (error) {
      setGitActionMessage(`Git init failed: ${String(error)}`);
    }
  }, [refreshGitStatus, refreshWorkspaceTree]);

  const saveGitIdentity = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    try {
      const msg = await invoke<string>('git_set_local_identity', {
        repoPath: wp,
        userName: gitIdentityName.trim(),
        userEmail: gitIdentityEmail.trim(),
      });
      setGitActionMessage(msg);
      await refreshGitStatus();
    } catch (error) {
      setGitActionMessage(`Identity save failed: ${String(error)}`);
    }
  }, [gitIdentityEmail, gitIdentityName, refreshGitStatus]);

  const ensureStarterGitignore = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    try {
      const msg = await invoke<string>('git_ensure_starter_gitignore', { repoPath: wp });
      setGitActionMessage(msg);
      await refreshGitStatus();
      await refreshWorkspaceTree('gitignore update');
    } catch (error) {
      setGitActionMessage(`.gitignore update failed: ${String(error)}`);
    }
  }, [refreshGitStatus, refreshWorkspaceTree]);

  const createLocalBackupCommit = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    const message = gitCommitMessage.trim() || 'More AI local backup';
    if (!window.confirm(`Create a local backup commit with message "${message}"?`)) return;
    try {
      const result = await invoke<string>('git_create_local_backup_commit', { repoPath: wp, message });
      const cleanResult = result.trim();
      setGitActionMessage(cleanResult.length === 40 ? `Local backup committed ${cleanResult.slice(0, 12)}` : cleanResult);
      setGitCommitMessage('');
      await refreshGitStatus();
      await refreshWorkspaceTree('local backup commit');
    } catch (error) {
      setGitActionMessage(`Local backup commit failed: ${String(error)}`);
    }
  }, [gitCommitMessage, refreshGitStatus, refreshWorkspaceTree]);

  const saveGitRemote = useCallback(async () => {
    const wp = workspacePathRef.current;
    const remoteName = gitRemoteName.trim() || 'origin';
    const remoteUrl = gitRemoteUrl.trim();
    if (!wp || !remoteUrl) return;
    if (!window.confirm(`Save Git remote "${remoteName}" as ${remoteUrl}?`)) return;
    setGitRemoteActionRunning(true);
    try {
      const msg = await invoke<string>('git_set_remote', {
        repoPath: wp,
        remoteName,
        remoteUrl,
      });
      setGitActionMessage(msg);
      await refreshGitStatus();
    } catch (error) {
      setGitActionMessage(`Remote save failed: ${String(error)}`);
    } finally {
      setGitRemoteActionRunning(false);
    }
  }, [gitRemoteName, gitRemoteUrl, refreshGitStatus]);

  const fetchGitRemote = useCallback(async () => {
    const wp = workspacePathRef.current;
    const remoteName = gitRemoteName.trim() || 'origin';
    if (!wp) return;
    if (!window.confirm(`Fetch updates from ${remoteName}?`)) return;
    setGitRemoteActionRunning(true);
    try {
      const msg = await invoke<string>('git_fetch_remote', { repoPath: wp, remoteName });
      setGitActionMessage(msg);
      await refreshGitStatus();
    } catch (error) {
      setGitActionMessage(`Fetch failed: ${String(error)}`);
    } finally {
      setGitRemoteActionRunning(false);
    }
  }, [gitRemoteName, refreshGitStatus]);

  const pullGitCurrent = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    if (!window.confirm('Pull the current branch with fast-forward only?')) return;
    setGitRemoteActionRunning(true);
    try {
      const msg = await invoke<string>('git_pull_current', { repoPath: wp });
      setGitActionMessage(msg);
      await refreshGitStatus();
      await refreshWorkspaceTree('git pull');
    } catch (error) {
      setGitActionMessage(`Pull failed: ${String(error)}`);
    } finally {
      setGitRemoteActionRunning(false);
    }
  }, [refreshGitStatus, refreshWorkspaceTree]);

  const pushGitCurrent = useCallback(async () => {
    const wp = workspacePathRef.current;
    const remoteName = gitRemoteName.trim() || 'origin';
    if (!wp) return;
    if (gitPushPreflight && !gitPushPreflight.safe) {
      setGitActionMessage('Push blocked by preflight. Review tracked secrets, databases, generated state, or oversized files.');
      return;
    }
    const setUpstream = !gitRemoteStatus?.upstream_branch;
    const prompt = setUpstream
      ? `Push the current branch to ${remoteName} and set it as the upstream?`
      : `Push the current branch to ${remoteName}?`;
    if (!window.confirm(prompt)) return;
    setGitRemoteActionRunning(true);
    try {
      const msg = await invoke<string>('git_push_current', { repoPath: wp, remoteName, setUpstream });
      setGitActionMessage(msg);
      await refreshGitStatus();
    } catch (error) {
      setGitActionMessage(`Push failed: ${String(error)}`);
    } finally {
      setGitRemoteActionRunning(false);
    }
  }, [gitPushPreflight, gitRemoteName, gitRemoteStatus?.upstream_branch, refreshGitStatus]);

  const getGitHubPullRequestUrl = useCallback(() => {
    const remote = gitRemoteStatus?.remotes.find(item => item.name === (gitRemoteName.trim() || 'origin'))
      || gitRemoteStatus?.remotes.find(item => item.kind === 'github' && item.owner_repo)
      || null;
    const ownerRepo = remote?.owner_repo;
    const branch = gitStatusSnapshot?.branch?.trim();
    if (!ownerRepo || !branch) return null;
    const encodedBranch = branch.split('/').map(part => encodeURIComponent(part)).join('/');
    return `https://github.com/${ownerRepo}/compare/${encodedBranch}?expand=1`;
  }, [gitRemoteName, gitRemoteStatus?.remotes, gitStatusSnapshot?.branch]);

  const openGitHubPullRequest = useCallback(async () => {
    const url = getGitHubPullRequestUrl();
    if (!url) {
      setGitActionMessage('Open PR needs a GitHub remote and current branch.');
      return;
    }
    try {
      await invoke('open_external_url', { url });
      setGitActionMessage('Opened GitHub pull request page in the browser.');
    } catch (error) {
      setGitActionMessage(`Open PR failed: ${String(error)}`);
    }
  }, [getGitHubPullRequestUrl]);

  const saveGitHubToken = useCallback(async () => {
    const token = gitHubTokenDraft.trim();
    if (!token) return;
    if (!window.confirm('Save this GitHub token in encrypted keys.db for pull request creation?')) return;
    setGitPrActionRunning(true);
    try {
      const status = await invoke<GitHubTokenStatus>('git_store_github_token', { token });
      setGitHubTokenStatus(status);
      setGitHubTokenDraft('');
      setGitActionMessage(status.key_hint ? `GitHub token saved (${status.key_hint}).` : 'GitHub token saved.');
    } catch (error) {
      setGitActionMessage(`GitHub token save failed: ${String(error)}`);
    } finally {
      setGitPrActionRunning(false);
    }
  }, [gitHubTokenDraft]);

  const clearGitHubToken = useCallback(async () => {
    if (!gitHubTokenStatus?.configured) return;
    if (!window.confirm('Remove the saved GitHub token from keys.db?')) return;
    setGitPrActionRunning(true);
    try {
      const status = await invoke<GitHubTokenStatus>('git_clear_github_token');
      setGitHubTokenStatus(status);
      setGitActionMessage('GitHub token removed from keys.db.');
    } catch (error) {
      setGitActionMessage(`GitHub token clear failed: ${String(error)}`);
    } finally {
      setGitPrActionRunning(false);
    }
  }, [gitHubTokenStatus?.configured]);

  const createGitHubPullRequest = useCallback(async () => {
    const wp = workspacePathRef.current;
    const remoteName = gitRemoteName.trim() || 'origin';
    const title = gitPrTitle.trim()
      || gitCommitMessage.trim()
      || `More AI changes from ${gitStatusSnapshot?.branch || 'workspace'}`;
    if (!wp) return;
    if (!gitHubTokenStatus?.configured) {
      setGitActionMessage('Save a GitHub token first, or use Open PR to finish in the browser.');
      return;
    }
    if (!window.confirm(`Create a GitHub pull request for ${gitStatusSnapshot?.branch || 'current branch'} on ${remoteName}?`)) return;
    setGitPrActionRunning(true);
    try {
      const result = await invoke<GitHubPullRequestResult>('git_create_github_pull_request', {
        repoPath: wp,
        remoteName,
        title,
        body: gitPrBody,
        draft: gitPrDraft,
      });
      setGitActionMessage(`Created PR ${result.number ? `#${result.number}` : ''}: ${result.url}`);
      setGitPrTitle('');
      setGitPrBody('');
      await invoke('open_external_url', { url: result.url }).catch(() => null);
    } catch (error) {
      setGitActionMessage(`Create PR failed: ${String(error)}`);
    } finally {
      setGitPrActionRunning(false);
    }
  }, [
    gitCommitMessage,
    gitHubTokenStatus?.configured,
    gitPrBody,
    gitPrDraft,
    gitPrTitle,
    gitRemoteName,
    gitStatusSnapshot?.branch,
  ]);

  const buildWorkspaceSearchPattern = useCallback(() => {
    const raw = workspaceSearchQuery.trim();
    if (!raw) return null;
    const source = workspaceSearchRegex ? raw : escapeRegExp(raw);
    const wrapped = workspaceSearchWholeWord ? `\\b(?:${source})\\b` : source;
    return new RegExp(wrapped, workspaceSearchCase ? 'g' : 'gi');
  }, [workspaceSearchCase, workspaceSearchQuery, workspaceSearchRegex, workspaceSearchWholeWord]);

  const runWorkspaceSearch = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp || !workspaceSearchQuery.trim()) {
      setWorkspaceSearchStatus('Open a workspace and enter a search term.');
      return;
    }
    let pattern: RegExp;
    try {
      const maybePattern = buildWorkspaceSearchPattern();
      if (!maybePattern) return;
      pattern = maybePattern;
    } catch (error) {
      setWorkspaceSearchStatus(`Invalid search pattern: ${String(error)}`);
      return;
    }
    setWorkspaceSearchStatus('Searching...');
    try {
      const files = await invoke<ContextFile[]>('collect_workspace_context', { workspacePath: wp });
      const results: WorkspaceSearchResult[] = [];
      for (const file of files) {
        const normalizedPath = file.path.replace(/\\/g, '/');
        if (workspaceSearchInclude.trim() && !simpleGlobMatch(normalizedPath, workspaceSearchInclude)) continue;
        if (workspaceSearchExclude.trim() && simpleGlobMatch(normalizedPath, workspaceSearchExclude)) continue;
        const content = file.content ?? '';
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(content)) && results.length < 500) {
          const start = match.index;
          const before = content.slice(0, start);
          const line = before.split(/\r\n|\r|\n/).length;
          const lastBreak = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r'));
          const column = start - lastBreak;
          const lineText = content.split(/\r\n|\r|\n/)[line - 1] ?? '';
          results.push({
            path: file.path,
            name: file.name,
            line,
            column,
            preview: lineText.trim().slice(0, 220),
            matchText: match[0],
            start,
          });
          if (match[0].length === 0) pattern.lastIndex += 1;
        }
      }
      setWorkspaceSearchResults(results);
      setWorkspaceReplacePreview(null);
      setWorkspaceSearchStatus(`${results.length} result${results.length === 1 ? '' : 's'}`);
    } catch (error) {
      setWorkspaceSearchStatus(`Search failed: ${String(error)}`);
    }
  }, [
    buildWorkspaceSearchPattern,
    workspaceSearchExclude,
    workspaceSearchInclude,
    workspaceSearchQuery,
  ]);

  const openWorkspaceSearchResult = useCallback((result: WorkspaceSearchResult) => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    const normalizedPath = result.path.replace(/\\/g, '/');
    const normalizedWorkspace = wp.replace(/\\/g, '/');
    const fullPath = normalizedPath.toLowerCase().startsWith(normalizedWorkspace.toLowerCase())
      ? result.path
      : `${wp}${wp.includes('/') && !wp.includes('\\') ? '/' : '\\'}${result.path}`;
    setActiveFile({ name: basename(result.path), path: fullPath, is_dir: false, size: null });
    setCenterView('editor');
  }, []);

  const relativePathForWorkspaceResult = useCallback((pathValue: string) => {
    const wp = workspacePathRef.current;
    if (!wp) return pathValue;
    const normalizedPath = pathValue.replace(/\\/g, '/');
    const normalizedWorkspace = wp.replace(/\\/g, '/');
    return normalizedPath.toLowerCase().startsWith(normalizedWorkspace.toLowerCase() + '/')
      ? normalizedPath.slice(normalizedWorkspace.length + 1)
      : normalizedPath;
  }, []);

  const previewWorkspaceReplacement = useCallback(async (result: WorkspaceSearchResult) => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    try {
      await invoke<string>('read_file_content', { workspacePath: wp, targetPath: result.path });
      const beforeLine = result.preview;
      const replacementLine = beforeLine.replace(result.matchText, workspaceReplaceText);
      setWorkspaceReplacePreview({
        result,
        before: beforeLine,
        after: replacementLine,
      });
      setWorkspaceSearchStatus(`Previewing replacement in ${relativePathForWorkspaceResult(result.path)}`);
    } catch (error) {
      setWorkspaceSearchStatus(`Preview failed: ${String(error)}`);
    }
  }, [relativePathForWorkspaceResult, workspaceReplaceText]);

  const replaceWorkspaceSearchResult = useCallback(async (result: WorkspaceSearchResult) => {
    const wp = workspacePathRef.current;
    if (!wp) return;
    if (!window.confirm(`Replace one match in ${result.path}?`)) return;
    const relativePath = relativePathForWorkspaceResult(result.path);
    const targetPath = result.path;
    try {
      const content = await invoke<string>('read_file_content', { workspacePath: wp, targetPath });
      const before = content.slice(0, result.start);
      const current = content.slice(result.start, result.start + result.matchText.length);
      const after = content.slice(result.start + result.matchText.length);
      const next = current === result.matchText
        ? `${before}${workspaceReplaceText}${after}`
        : content.replace(result.matchText, workspaceReplaceText);
      await invoke('write_file_content', { workspacePath: wp, relativePath, content: next });
      setWorkspaceSearchStatus(`Replaced one match in ${relativePath}`);
      setWorkspaceReplacePreview(null);
      await refreshWorkspaceTree('workspace replace selected');
      await runWorkspaceSearch();
    } catch (error) {
      setWorkspaceSearchStatus(`Replace failed: ${String(error)}`);
    }
  }, [refreshWorkspaceTree, relativePathForWorkspaceResult, runWorkspaceSearch, workspaceReplaceText]);

  const replaceAllWorkspaceSearchResults = useCallback(async () => {
    const wp = workspacePathRef.current;
    if (!wp || workspaceSearchResults.length === 0) return;
    const pattern = buildWorkspaceSearchPattern();
    if (!pattern) return;
    if (!window.confirm(`Replace ${workspaceSearchResults.length} workspace match(es)?`)) return;
    const uniquePaths = Array.from(new Set(workspaceSearchResults.map(result => result.path)));
    try {
      for (const pathValue of uniquePaths) {
        const content = await invoke<string>('read_file_content', { workspacePath: wp, targetPath: pathValue });
        pattern.lastIndex = 0;
        const next = content.replace(pattern, workspaceReplaceText);
        await invoke('write_file_content', {
          workspacePath: wp,
          relativePath: relativePathForWorkspaceResult(pathValue),
          content: next,
        });
      }
      setWorkspaceSearchStatus(`Replaced matches in ${uniquePaths.length} file${uniquePaths.length === 1 ? '' : 's'}`);
      await refreshWorkspaceTree('workspace replace all');
      await runWorkspaceSearch();
    } catch (error) {
      setWorkspaceSearchStatus(`Replace all failed: ${String(error)}`);
    }
  }, [
    buildWorkspaceSearchPattern,
    refreshWorkspaceTree,
    relativePathForWorkspaceResult,
    runWorkspaceSearch,
    workspaceReplaceText,
    workspaceSearchResults,
  ]);

  const ideTaskBoardStorageKey = useMemo(
    () => `ide_task_board:${workspacePath || 'no-workspace'}`,
    [workspacePath],
  );
  const governanceOverrideStorageKey = useMemo(
    () => `ide_governance_override:${workspacePath || 'no-workspace'}`,
    [workspacePath],
  );
  const visualEvidenceStorageKey = useMemo(
    () => `ide_visual_evidence:${workspacePath || 'no-workspace'}`,
    [workspacePath],
  );
  const modelCompetencyStorageKey = useMemo(
    () => `ide_model_competency:${workspacePath || 'no-workspace'}`,
    [workspacePath],
  );

  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(ideTaskBoardStorageKey) ?? '[]') as IdeTaskRecord[];
      setIdeTaskBoard(Array.isArray(parsed) ? parsed.slice(-80) : []);
    } catch {
      setIdeTaskBoard([]);
    }
  }, [ideTaskBoardStorageKey]);

  useEffect(() => {
    try {
      setGovernanceOverrideDraft(localStorage.getItem(governanceOverrideStorageKey) ?? '');
      setGovernanceOverrideStatus('Loaded workspace override');
    } catch {
      setGovernanceOverrideDraft('');
      setGovernanceOverrideStatus('Override unavailable');
    }
  }, [governanceOverrideStorageKey]);

  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(visualEvidenceStorageKey) ?? '[]') as VisualEvidenceItem[];
      setVisualEvidenceItems(Array.isArray(parsed) ? parsed.slice(-60) : []);
      setVisualCompareEvidenceIds([]);
      setVisualEvidenceStatus('Evidence registry loaded');
    } catch {
      setVisualEvidenceItems([]);
      setVisualCompareEvidenceIds([]);
      setVisualEvidenceStatus('Evidence registry unavailable');
    }
  }, [visualEvidenceStorageKey]);

  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(modelCompetencyStorageKey) ?? '{}') as Record<string, ModelCompetencyProfile>;
      setModelCompetencyProfiles(parsed && typeof parsed === 'object' ? parsed : {});
    } catch {
      setModelCompetencyProfiles({});
    }
  }, [modelCompetencyStorageKey]);

  const saveGovernanceOverride = useCallback(() => {
    try {
      localStorage.setItem(governanceOverrideStorageKey, governanceOverrideDraft);
      setGovernanceOverrideStatus('Saved workspace override');
    } catch (error) {
      setGovernanceOverrideStatus(`Save failed: ${String(error)}`);
    }
  }, [governanceOverrideDraft, governanceOverrideStorageKey]);

  const persistIdeTaskBoard = useCallback((tasks: IdeTaskRecord[]) => {
    setIdeTaskBoard(tasks);
    try {
      localStorage.setItem(ideTaskBoardStorageKey, JSON.stringify(tasks.slice(-80)));
    } catch {
      // Task board persistence is convenience state; never block agent flow.
    }
  }, [ideTaskBoardStorageKey]);

  const persistVisualEvidence = useCallback((items: VisualEvidenceItem[]) => {
    setVisualEvidenceItems(items.slice(-60));
    try {
      localStorage.setItem(visualEvidenceStorageKey, JSON.stringify(items.slice(-60)));
    } catch {
      // Visual evidence registry is a UI helper; never block agent flow.
    }
  }, [visualEvidenceStorageKey]);

  const registerVisualEvidence = useCallback(async () => {
    const activeImage = activeFile && /\.(png|jpe?g|gif|webp)$/i.test(activeFile.name) ? activeFile.path : '';
    let selectedPath = activeImage;
    if (!selectedPath) {
      const picked = await open({
        multiple: false,
        filters: [{ name: 'Screenshots', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      }).catch(() => null);
      selectedPath = Array.isArray(picked) ? String(picked[0] ?? '') : String(picked ?? '');
    }
    if (!selectedPath) return;
    const item: VisualEvidenceItem = {
      id: makeId('evidence'),
      path: selectedPath,
      route: centerView,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      timestamp: new Date().toISOString(),
      labels: [],
      note: activeImage ? 'Registered active image file.' : 'Registered selected screenshot.',
    };
    const next = [...visualEvidenceItems, item].slice(-60);
    persistVisualEvidence(next);
    setVisualEvidenceStatus(`Registered ${basename(selectedPath)}`);
  }, [activeFile, centerView, persistVisualEvidence, visualEvidenceItems]);

  const updateVisualEvidenceLabels = useCallback((id: string, labelsText: string) => {
    const labels = labelsText.split(',').map(label => label.trim()).filter(Boolean).slice(0, 8);
    persistVisualEvidence(visualEvidenceItems.map(item => item.id === id ? { ...item, labels } : item));
  }, [persistVisualEvidence, visualEvidenceItems]);

  const compareLatestVisualEvidence = useCallback(() => {
    const latest = visualEvidenceItems.slice(-2);
    if (latest.length < 2) {
      setVisualEvidenceStatus('Register at least two screenshots to compare.');
      return;
    }
    setVisualCompareEvidenceIds(latest.map(item => item.id));
    setVisualEvidenceStatus(`Comparing ${latest.map(item => basename(item.path)).join(' vs ')}`);
  }, [visualEvidenceItems]);

  const runVisualUiRuleAudit = useCallback(() => {
    const root = document.querySelector('.ide-container') as HTMLElement | null;
    if (!root) {
      setVisualUiAuditIssues([{ id: 'no-root', severity: 'error', label: 'IDE root', detail: 'IDE root element was not mounted.' }]);
      setVisualUiAuditStatus('Failed');
      return;
    }
    const issues: VisualUiAuditIssue[] = [];
    const addIssue = (severity: VisualUiAuditIssue['severity'], label: string, detail: string) => {
      issues.push({ id: `${label}-${issues.length}`, severity, label, detail });
    };
    const elements = Array.from(root.querySelectorAll<HTMLElement>('button, input, textarea, select, [role="button"], .ide-tool-catalog-row, .ide-world-panel'));
    elements.forEach((element, index) => {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const label = element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent?.trim().slice(0, 40) || element.tagName.toLowerCase();
      if ((element.tagName === 'BUTTON' || element.getAttribute('role') === 'button') && (rect.width < 28 || rect.height < 24)) {
        addIssue('warn', 'Tiny tap target', `${label} is ${Math.round(rect.width)}x${Math.round(rect.height)}.`);
      }
      if ((element.scrollWidth - element.clientWidth > 2 || element.scrollHeight - element.clientHeight > 2) && rect.height < 80) {
        addIssue('warn', 'Clipped text', `${label} has scroll overflow in a compact control.`);
      }
      if (rect.right > window.innerWidth + 1 || rect.bottom > window.innerHeight + 1) {
        addIssue('error', 'Viewport overflow', `${label} extends outside the visible viewport.`);
      }
      if (index < 160) {
        for (let otherIndex = index + 1; otherIndex < Math.min(elements.length, index + 18); otherIndex += 1) {
          const other = elements[otherIndex];
          if (!other || element.contains(other) || other.contains(element)) continue;
          const otherRect = other.getBoundingClientRect();
          if (otherRect.width === 0 || otherRect.height === 0) continue;
          const overlapX = Math.max(0, Math.min(rect.right, otherRect.right) - Math.max(rect.left, otherRect.left));
          const overlapY = Math.max(0, Math.min(rect.bottom, otherRect.bottom) - Math.max(rect.top, otherRect.top));
          const overlapArea = overlapX * overlapY;
          const smallerArea = Math.min(rect.width * rect.height, otherRect.width * otherRect.height);
          if (smallerArea > 0 && overlapArea / smallerArea > 0.45) {
            addIssue('warn', 'Possible overlap', `${label} overlaps a nearby ${other.tagName.toLowerCase()} control.`);
            break;
          }
        }
      }
    });
    const finalIssues = issues.slice(0, 40);
    setVisualUiAuditIssues(finalIssues.length > 0
      ? finalIssues
      : [{ id: 'ok', severity: 'ok', label: 'No visible issues', detail: 'No clipped compact controls, tiny tap targets, viewport overflow, or obvious local overlaps were detected.' }]);
    setVisualUiAuditStatus(`${finalIssues.filter(issue => issue.severity !== 'ok').length} issue${finalIssues.filter(issue => issue.severity !== 'ok').length === 1 ? '' : 's'} found`);
  }, []);

  const visualCompareItems = useMemo(
    () => visualCompareEvidenceIds
      .map(id => visualEvidenceItems.find(item => item.id === id))
      .filter((item): item is VisualEvidenceItem => Boolean(item)),
    [visualCompareEvidenceIds, visualEvidenceItems],
  );

  const persistModelCompetencyProfiles = useCallback((profiles: Record<string, ModelCompetencyProfile>) => {
    setModelCompetencyProfiles(profiles);
    try {
      localStorage.setItem(modelCompetencyStorageKey, JSON.stringify(profiles));
    } catch {
      // Competency scores are advisory only.
    }
  }, [modelCompetencyStorageKey]);

  const recordModelCompetency = useCallback((modelName: string, outcome: { toolCalls: number; edits: number; error: boolean; stoppedEarly: boolean }) => {
    if (!modelName) return;
    const previous = modelCompetencyProfiles[modelName] ?? {
      modelName,
      runs: 0,
      toolRuns: 0,
      editRuns: 0,
      stoppedEarly: 0,
      errors: 0,
      avgToolCalls: 0,
      lastSeen: new Date().toISOString(),
    };
    const runs = previous.runs + 1;
    const next: ModelCompetencyProfile = {
      ...previous,
      runs,
      toolRuns: previous.toolRuns + (outcome.toolCalls > 0 ? 1 : 0),
      editRuns: previous.editRuns + (outcome.edits > 0 ? 1 : 0),
      stoppedEarly: previous.stoppedEarly + (outcome.stoppedEarly ? 1 : 0),
      errors: previous.errors + (outcome.error ? 1 : 0),
      avgToolCalls: Math.round(((previous.avgToolCalls * previous.runs) + outcome.toolCalls) / runs),
      lastSeen: new Date().toISOString(),
    };
    persistModelCompetencyProfiles({ ...modelCompetencyProfiles, [modelName]: next });
  }, [modelCompetencyProfiles, persistModelCompetencyProfiles]);

  const updateIdeTaskStatus = useCallback((id: string, status: IdeTaskRecord['status']) => {
    persistIdeTaskBoard(ideTaskBoard.map(task => (
      task.id === id ? { ...task, status, updatedAt: new Date().toISOString() } : task
    )));
  }, [ideTaskBoard, persistIdeTaskBoard]);

  const promoteLatestPromptToTask = useCallback(() => {
    const latestUser = [...agentMessagesRef.current].reverse().find(msg => msg.role === 'user' && msg.text.trim());
    const prompt = (promptText.trim() || latestUser?.text.trim() || '').replace(/^💬\s*/, '');
    if (!prompt) return;
    const now = new Date().toISOString();
    const toolCalls = agentMessagesRef.current.flatMap(msg => msg.toolCalls ?? []);
    const files = Array.from(new Set([
      activeFile?.path,
      ...toolCalls
        .map(tc => {
          try {
            const parsed = JSON.parse(tc.input || '{}');
            return parsed.path || parsed.file || parsed.relativePath || '';
          } catch {
            return '';
          }
        }),
    ].filter(Boolean) as string[])).slice(0, 12);
    const commands = toolCalls
      .filter(tc => tc.tool_name === 'run_command')
      .map(tc => {
        try {
          return JSON.parse(tc.input || '{}').command || tc.input;
        } catch {
          return tc.input;
        }
      })
      .slice(-8);
    const taskStatus: IdeTaskRecord['status'] = agentRunning ? 'running' : 'planned';
    persistIdeTaskBoard([
      {
        id: crypto.randomUUID(),
        title: prompt.slice(0, 90),
        status: taskStatus,
        files,
        commands,
        prompt,
        createdAt: now,
        updatedAt: now,
      },
      ...ideTaskBoard,
    ].slice(0, 80));
  }, [activeFile?.path, agentRunning, ideTaskBoard, persistIdeTaskBoard, promptText]);

  useEffect(() => {
    void loadProjectMemory();
    void refreshGitStatus();
  }, [loadProjectMemory, refreshGitStatus, workspacePath]);

  useEffect(() => {
    const unlistens = [
      listen('p2p:connected', async () => {
        setP2pConnected(true);
        const sid = localStorage.getItem('p2p_session_id');
        if (sid) {
          setP2pSessionId(sid);
          try {
            const sandboxPath = await invoke<string>('create_sandbox', { sessionId: sid });
            prevWorkspacePathRef.current = workspacePathRef.current;
            setWorkspacePath(sandboxPath);
            setP2pSandboxPath(sandboxPath);
            const entries = await invoke<FileEntry[]>('read_dir', { workspacePath: sandboxPath, targetPath: sandboxPath });
            setRootEntries(entries);
          } catch (e) { console.error('Failed to init sandbox', e); }
        }
      }),
      listen('p2p:disconnected', () => {
        setP2pConnected(false);
        setP2pSessionId(null);
        if (p2pSandboxPath && workspacePathRef.current === p2pSandboxPath) {
          setWorkspacePath(prevWorkspacePathRef.current);
          setP2pSandboxPath(null);
        }
      }),
      listen<{ peer_id: string, peer_abbrev: string, color: string, file_path: string, workspace_id: string }>('p2p:cursor_moved', e => {
        if (e.payload.workspace_id === 'ide' && e.payload.file_path) {
          setPeerPresence(prev => {
            const next = { ...prev };
            for (const p of Object.keys(next)) {
              next[p] = next[p].filter(x => x.peer_id !== e.payload.peer_id);
              if (next[p].length === 0) delete next[p];
            }
            if (e.payload.file_path) {
              next[e.payload.file_path] = next[e.payload.file_path] || [];
              next[e.payload.file_path].push({
                peer_id: e.payload.peer_id,
                peer_abbrev: e.payload.peer_abbrev,
                color: e.payload.color,
              });
            }
            return next;
          });
        }
      }),
      // Receive raw CRDT delta from peer → apply via Rust
      listen<string>('p2p:crdt_changes', async (e) => {
        const sid = localStorage.getItem('p2p_session_id');
        if (!sid) return;
        try {
          const payload = JSON.parse(e.payload) as { session_id: string; file_path: string; changes: number[][] };
          if (payload.session_id !== sid) return;
          await invoke('apply_crdt_change', {
            sessionId: payload.session_id,
            filePath: payload.file_path,
            changes: payload.changes,
          });
        } catch (err) { console.error('CRDT apply error:', err); }
      }),
      // Rust resolved text after applying peer changes → push into editor
      listen<{ session_id: string; file_path: string; text: string }>('p2p:crdt_text_updated', (e) => {
        const sid = localStorage.getItem('p2p_session_id');
        if (e.payload.session_id !== sid) return;
        // Only update if this file is currently open
        setActiveFile(prev => {
          if (!prev) return prev;
          const norm = (s: string) => s.replace(/\\/g, '/');
          if (norm(prev.path).endsWith(norm(e.payload.file_path)) || norm(e.payload.file_path).endsWith(norm(prev.path))) {
            crdtApplyingRef.current = true;
            setFileContent(e.payload.text);
            editedContentRef.current = e.payload.text;
            // Clear flag after React re-render cycle
            setTimeout(() => { crdtApplyingRef.current = false; }, 0);
          }
          return prev;
        });
      })
    ];
    return () => { unlistens.forEach(p => p.then(f => f())); };
  }, [p2pSandboxPath]);

  // Broadcast cursor position when active file changes
  useEffect(() => {
    if (p2pConnected && activeFile) {
      const workspace = workspacePathRef.current?.replace(/\\/g, '/') ?? '';
      const filePath = activeFile.path.replace(/\\/g, '/');
      const rel = filePath.toLowerCase().startsWith(workspace.toLowerCase() + '/') ? filePath.slice(workspace.length + 1) : filePath;
      invoke('broadcast_cursor_position', {
        x: 0, y: 0, workspaceId: 'ide', filePath: rel
      }).catch(() => {});
    }
  }, [p2pConnected, activeFile]);

  useEffect(() => {
    const load = () => invoke<ModelRecord[]>('list_models')
      .then(models => {
        const enabled = filterSelectableModels(models);
        modelsRef.current = enabled;
        setAllModels(enabled);
      })
      .catch(console.error);
    load();
    const unlisten = listen('models:updated', load);
    return () => { unlisten.then(f => f()); };
  }, []);

  useEffect(() => {
    const unlistenProgress = listen<{ model: string; status?: string; percent?: number | null; done?: boolean; error?: string | null }>('ollama:pull_progress', ev => {
      const payload = ev.payload;
      if (!payload?.model) return;
      if (payload.error) {
        setIdeOllamaPullStatus(`Pull failed for ${payload.model}: ${payload.error}`);
        return;
      }
      if (payload.done || payload.status === 'success') {
        setIdeOllamaPullStatus(`Installed ${payload.model}. Refreshing local models...`);
        setIdeToolReadinessWarning(null);
        return;
      }
      const pct = typeof payload.percent === 'number' ? ` ${Math.round(payload.percent)}%` : '';
      setIdeOllamaPullStatus(`Pulling ${payload.model}${pct}${payload.status ? ` - ${payload.status}` : ''}`);
    });
    const unlistenError = listen<{ model: string; error: string }>('ollama:pull:error', ev => {
      if (ev.payload?.model) {
        setIdeOllamaPullStatus(`Pull failed for ${ev.payload.model}: ${ev.payload.error}`);
      }
    });
    const unlistenComplete = listen('ollama:pull:queue:complete', () => {
      setIdeOllamaPullStatus(prev => prev?.startsWith('Installed ') ? prev : 'Ollama pull queue complete.');
    });
    return () => {
      unlistenProgress.then(f => f());
      unlistenError.then(f => f());
      unlistenComplete.then(f => f());
    };
  }, []);

  useEffect(() => { modelsRef.current = allModels; }, [allModels]);

  // Pre-warm newly selected local Ollama models so they load while the user types.
  const prevIdeLocalIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const prev = prevIdeLocalIdsRef.current;
    selectedLocalIdeIds.forEach(id => {
      if (prev.has(id)) return;
      const model = allModels.find(m => m.id === id);
      if (!model) return;
      if (shouldRunOllamaGenerationProbe(model)) {
        if (model.model_name) {
          invoke('prewarm_ollama_model', { modelName: model.model_name }).catch(() => {});
        }
      }
    });
    prevIdeLocalIdsRef.current = new Set(selectedLocalIdeIds);
  }, [selectedLocalIdeIds, allModels]);

  // ── Persistence: save model selections to localStorage ──
  useEffect(() => {
    localStorage.setItem('ide_local_model_ids', JSON.stringify([...selectedLocalIdeIds]));
  }, [selectedLocalIdeIds]);

  useEffect(() => {
    localStorage.setItem('ide_online_model_ids', JSON.stringify([...selectedIdeOnlineIds]));
  }, [selectedIdeOnlineIds]);

  useEffect(() => {
    if (selectedIdePeerId) localStorage.setItem('ide_peer_model_id', selectedIdePeerId);
    else localStorage.removeItem('ide_peer_model_id');
  }, [selectedIdePeerId]);

  useEffect(() => {
    if (workspacePath) localStorage.setItem('ide_workspace_path', workspacePath);
    else localStorage.removeItem('ide_workspace_path');
  }, [workspacePath]);

  // ── LSP auto-start: detect language → find binary → start server ───────────
  // Uses auto_start_lsp which returns false silently if no recognised project
  // type or language server binary is not installed — no console errors.
  useEffect(() => {
    if (!workspacePath) {
      invoke('stop_lsp_client', {}).catch(() => {});
      return;
    }
    invoke('auto_start_lsp', { workspaceRoot: workspacePath }).catch(() => {});
    return () => {
      invoke('stop_lsp_client', {}).catch(() => {});
    };
  }, [workspacePath]);

  // ── Orchestrator polling — polls every 1.5 s until terminal phase ──────────
  useEffect(() => {
    if (!orchSessionId) {
      if (orchPollRef.current) clearInterval(orchPollRef.current);
      return;
    }
    const poll = () => {
      invoke<OrchestratorStatus>('get_orchestration_status', { sessionId: orchSessionId })
        .then(status => {
          setOrchStatus(status);
          if (status.phase === 'done' || status.phase === 'cancelled' || status.phase === 'error') {
            if (orchPollRef.current) { clearInterval(orchPollRef.current); orchPollRef.current = null; }
            setOrchBusy(false);
          } else if (status.phase === 'awaiting_approval') {
            setOrchBusy(false); // plan is ready — enable the Approve button
          }
        })
        .catch(() => {});
    };
    poll();
    orchPollRef.current = setInterval(poll, 1500);
    return () => { if (orchPollRef.current) { clearInterval(orchPollRef.current); orchPollRef.current = null; } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orchSessionId]);

  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(workspaceLayoutStorageKey) ?? '{}') as Partial<{
        sidebarWidth: number;
        promptWidth: number;
        terminalHeight: number;
        orchestraWidth: number;
        markdownPreviewOpen: boolean;
        htmlPreviewOpen: boolean;
        localPreviewOpen: boolean;
        editorPreviewLayout: 'split' | 'full';
        minimapEnabled: boolean;
        inlineAutocompleteEnabled: boolean;
      }>;
      setSidebarWidth(Number(parsed.sidebarWidth) || Number(localStorage.getItem('ide_sidebar_width')) || 250);
      setPromptWidth(Number(parsed.promptWidth) || Number(localStorage.getItem('ide_prompt_width')) || 350);
      setTerminalHeight(Number(parsed.terminalHeight) || Number(localStorage.getItem('ide_terminal_height')) || 200);
      setOrchestraWidth(Number(parsed.orchestraWidth) || Number(localStorage.getItem('ide_orchestra_width')) || 320);
      setMarkdownPreviewOpen(Boolean(parsed.markdownPreviewOpen));
      setHtmlPreviewOpen(Boolean(parsed.htmlPreviewOpen));
      setLocalPreviewOpen(Boolean(parsed.localPreviewOpen));
      setEditorPreviewLayout(parsed.editorPreviewLayout === 'split' ? 'split' : 'full');
      setMinimapEnabled(Boolean(parsed.minimapEnabled));
      setInlineAutocompleteEnabled(Boolean(parsed.inlineAutocompleteEnabled));
    } catch {
      setSidebarWidth(Number(localStorage.getItem('ide_sidebar_width')) || 250);
      setPromptWidth(Number(localStorage.getItem('ide_prompt_width')) || 350);
      setTerminalHeight(Number(localStorage.getItem('ide_terminal_height')) || 200);
      setOrchestraWidth(Number(localStorage.getItem('ide_orchestra_width')) || 320);
      setMarkdownPreviewOpen(false);
      setHtmlPreviewOpen(false);
      setLocalPreviewOpen(false);
      setEditorPreviewLayout('full');
      setMinimapEnabled(false);
      setInlineAutocompleteEnabled(false);
    } finally {
      setLayoutStorageKeyLoaded(workspaceLayoutStorageKey);
    }
  }, [workspaceLayoutStorageKey]);

  useEffect(() => {
    if (layoutStorageKeyLoaded !== workspaceLayoutStorageKey) return;
    try {
      localStorage.setItem(workspaceLayoutStorageKey, JSON.stringify({
        sidebarWidth,
        promptWidth,
        terminalHeight,
        orchestraWidth,
        markdownPreviewOpen,
        htmlPreviewOpen,
        localPreviewOpen,
        editorPreviewLayout,
        minimapEnabled,
        inlineAutocompleteEnabled,
      }));
    } catch {}
  }, [
    layoutStorageKeyLoaded,
    editorPreviewLayout,
    htmlPreviewOpen,
    inlineAutocompleteEnabled,
    localPreviewOpen,
    markdownPreviewOpen,
    minimapEnabled,
    orchestraWidth,
    promptWidth,
    sidebarWidth,
    terminalHeight,
    workspaceLayoutStorageKey,
  ]);
  useEffect(() => { localStorage.setItem('ide_orchestra_slot_count', String(orchestraSlotCount)); }, [orchestraSlotCount]);
  useEffect(() => { localStorage.setItem('ide_mode', ideMode); }, [ideMode]);
  useEffect(() => { localStorage.setItem('ide_agent_submode', agentSubMode); }, [agentSubMode]);
  useEffect(() => { try { localStorage.setItem('ide_active_file', activeFile ? JSON.stringify(activeFile) : ''); } catch {} }, [activeFile?.path]);
  useEffect(() => { localStorage.setItem('agent_allow_write', String(agentAllowWrite)); }, [agentAllowWrite]);
  useEffect(() => { localStorage.setItem('agent_allow_terminal', String(agentAllowTerminal)); }, [agentAllowTerminal]);
  useEffect(() => { localStorage.setItem('agent_max_tool_calls', String(agentMaxToolCalls)); }, [agentMaxToolCalls]);
  useEffect(() => {
    if (agentPersona === 'auditor') {
      setAgentAllowWrite(false);
      setAgentPerFileConfirm(true);
      setPlanFirst(true);
    } else {
      setAgentAllowWrite(true);
    }
  }, [agentPersona]);
  useEffect(() => { localStorage.setItem('ide_inline_autocomplete_enabled', String(inlineAutocompleteEnabled)); }, [inlineAutocompleteEnabled]);
  useEffect(() => {
    autoApproveCommandsRef.current = autoApproveCommands;
    try { localStorage.setItem('agent_auto_approve_cmds', String(autoApproveCommands)); } catch {}
  }, [autoApproveCommands]);
  // Persist conversation history and UI state across refreshes
  useEffect(() => {
    agentMessagesRef.current = agentMessages;
    try { localStorage.setItem('ide_agent_messages', JSON.stringify(agentMessages.slice(-100))); } catch {}
  }, [agentMessages]);
  useEffect(() => { agentToolCallCountRef.current = agentToolCallCount; }, [agentToolCallCount]);
  useEffect(() => { agentCurrentPhaseRef.current = agentCurrentPhase; }, [agentCurrentPhase]);
  useEffect(() => { agentLastActionRef.current = agentLastAction; }, [agentLastAction]);
  useEffect(() => { agentInterruptCheckpointRef.current = agentInterruptCheckpoint; }, [agentInterruptCheckpoint]);
  useEffect(() => {
    try {
      localStorage.setItem('ide_orchestra_live_assignments', JSON.stringify(orchestraLiveAssignments.slice(-32)));
    } catch {}
  }, [orchestraLiveAssignments]);
  useEffect(() => { try { localStorage.setItem('ide_messages', JSON.stringify(ideMessages.slice(-100))); } catch {} }, [ideMessages]);
  useEffect(() => { try { localStorage.setItem('ide_context_files', JSON.stringify(contextFileStorageSnapshot(contextFiles))); } catch {} }, [contextFiles]);
  useEffect(() => { localStorage.setItem('ide_context_scope', contextScope); }, [contextScope]);
  useEffect(() => { try { localStorage.setItem('ide_instance_counts', JSON.stringify(ideInstanceCounts)); } catch {} }, [ideInstanceCounts]);
  useEffect(() => { localStorage.setItem('ide_orch_tier', orchTier); }, [orchTier]);
  useEffect(() => { localStorage.setItem('ide_orch_manual_model', orchManualModelId); }, [orchManualModelId]);
  useEffect(() => { localStorage.setItem('agent_plan_first', String(planFirst)); }, [planFirst]);

  // 3-E: Trigger tooltip overlay when user first enters agent mode after first-run completion
  useEffect(() => {
    if (
      agentSubMode === 'agent' &&
      ideMode === 'manual' &&
      localStorage.getItem('ide_first_run_complete') === 'true' &&
      localStorage.getItem('ide_first_agent_complete') !== 'true' &&
      tooltipStep === 0 &&
      !firstRunOpen
    ) {
      setTooltipStep(1);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentSubMode, ideMode, firstRunOpen]);

  // 4-D: Hover context — track 3s+ hover over key UI elements
  useEffect(() => {
    if (!hoverContextEnabled) { setHoverContext(''); return; }
    const onMouseOver = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // Only track within .ide-container
      if (!target.closest('.ide-container')) return;
      // Determine what the user is hovering over
      let ctx = '';
      if (target.closest('.agent-tool-call-body')) {
        const toolName = target.closest('.agent-tool-call')?.querySelector('.agent-tool-call-name')?.textContent;
        if (toolName) ctx = `user is inspecting tool call result: ${toolName}`;
      } else if (target.closest('.ide-message.ai-message')) {
        const para = target.closest('p');
        if (para?.textContent) ctx = `user is reading agent response: "${para.textContent.slice(0, 120)}"`;
      } else if (target.closest('.ide-notes-lesson')) {
        const lesson = target.closest('.ide-notes-lesson')?.querySelector('.ide-notes-lesson-text')?.textContent;
        if (lesson) ctx = `user is viewing lesson: "${lesson.slice(0, 100)}"`;
      }
      if (!ctx) return;
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = setTimeout(() => {
        setHoverContext(ctx);
      }, 3000);
    };
    const onMouseOut = () => {
      if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
    };
    document.addEventListener('mouseover', onMouseOver);
    document.addEventListener('mouseout', onMouseOut);
    return () => {
      document.removeEventListener('mouseover', onMouseOver);
      document.removeEventListener('mouseout', onMouseOut);
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, [hoverContextEnabled]);

  // B2-1: Auto-submit after handlePlanProceed sets promptText (Proceed button)
  useEffect(() => {
    if (autoSubmitAgentRef.current) {
      autoSubmitAgentRef.current = false;
      handleSendAgentLoop();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptText]);
  // Clean up agent event listeners on unmount
  useEffect(() => () => { agentCleanupRef.current?.(); }, []);

  // ── A2-3: Auto-suggest best capable model when entering agent mode with none ──
  useEffect(() => {
    if (agentSubMode !== 'agent') return;
    // Already has a capable model — nothing to do
    // Manual mode is a hard boundary: never add a fallback model the user did not pick.
    if (ideMode === 'manual') return;
    // If the user or a preset already selected anything, keep that lineup unchanged.
    if (activeIdeModelIds.length > 0) return;
    // Find best: claude-sonnet → gpt-4o → any agent-ready online model
    const candidates = onlineModels.filter(m => {
      const b = modelCapabilityBadge(m.model_name);
      return b?.cls === 'cap-badge--agent' || b?.cls === 'cap-badge--reasoning';
    });
    const best = candidates.find(m => /claude.*sonnet|claude-3-5|claude-3-7/.test(m.model_name.toLowerCase()))
      ?? candidates.find(m => /gpt-4o/.test(m.model_name.toLowerCase()))
      ?? candidates[0];
    if (best && !selectedIdeOnlineIds.has(best.id)) {
      setSelectedIdeOnlineIds(prev => { const s = new Set(prev); s.add(best.id); return s; });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentSubMode, ideMode, allModels.length]);
  // B1-1: Load model pricing from api_catalog once on mount
  useEffect(() => {
    invoke<{ model_name: string; input_cost_per_mtok: number | null; output_cost_per_mtok: number | null }[]>('list_api_catalog')
      .then(rows => {
        const map: Record<string, { in: number; out: number }> = {};
        for (const r of rows) {
          if (r.input_cost_per_mtok != null && r.output_cost_per_mtok != null) {
            map[r.model_name] = { in: r.input_cost_per_mtok, out: r.output_cost_per_mtok };
          }
        }
        setCatalogPricing(map);
      })
      .catch(() => {}); // pricing is optional — never block
  }, []);

  // C3-4: Load memory badge counts on mount
  useEffect(() => {
    invoke<{ lessons: number; scars: number; summaries: number }>('get_memory_badge')
      .then(b => setMemoryBadge(b))
      .catch(() => {});
  }, []);

  // C1-1: Auto-index workspace whenever the path changes
  useEffect(() => {
    if (!workspacePath) return;
    let unsubProgress: (() => void) | null = null;

    // Listen for progress before invoking (prevents race)
    listen<{ done: number; total: number; current_file: string }>('workspace:index_progress', ev => {
      const { done, total, current_file } = ev.payload;
      if (total > 0 && done >= total && current_file === '') {
        // Indexing complete — keep "done" state visible briefly then hide
        setIndexStatus({ running: false, done: total, total, currentFile: '' });
        setTimeout(() => setIndexStatus(null), 2000);
      } else if (total > 0) {
        setIndexStatus({ running: true, done, total, currentFile: current_file });
      }
    }).then(unsub => { unsubProgress = unsub; });

    setIndexStatus({ running: true, done: 0, total: 0, currentFile: 'Scanning…' });
    invoke<{ total: number; indexed: number; skipped: number }>('index_workspace', { workspacePath })
      .then(result => {
        // Result arrives after command completes; final progress event already fired
        if (result.indexed === 0 && result.skipped === result.total) {
          // Everything was cached — no changes
          setIndexStatus(null);
        }
      })
      .catch(() => setIndexStatus(null));

    return () => { unsubProgress?.(); };
  }, [workspacePath]);

  // H2-1: Load unread peer-message count on mount (drives the badge on the Notes tab)
  useEffect(() => {
    invoke<any[]>('list_peer_messages')
      .then(msgs => setNotesUnread(msgs.filter((m: any) => !m.dismissed).length))
      .catch(() => {});
  }, []);

  // C2: Persist COE toggle and push ambient context to backend when active
  useEffect(() => {
    try { localStorage.setItem('coe_active', String(coeActive)); } catch {}
  }, [coeActive]);

  useEffect(() => {
    if (!coeActive) return;
    const sid = agentSessionIdRef.current;
    if (!sid) return;
    invoke('update_workspace_context', {
      sessionId: sid,
      activeFile: activeFile?.name ?? null,
      activeLine: null,
      webview2Url: null,
    }).catch(() => {});
  }, [activeFile, coeActive]);
  // Live elapsed timer — ticks every second while agent is running
  useEffect(() => {
    if (!agentRunning) return;
    const interval = setInterval(() => {
      const now = Date.now();
      setAgentElapsedSecs(Math.floor((now - agentLoopStartRef.current) / 1000));
      setAgentTurnSecs(Math.floor((now - agentTurnStartRef.current) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, [agentRunning]);
  useEffect(() => {
    if (selectedConductorId) localStorage.setItem('ide_conductor_model_id', selectedConductorId);
    else localStorage.removeItem('ide_conductor_model_id');
  }, [selectedConductorId]);
  useEffect(() => { localStorage.setItem('ide_conductor_files', JSON.stringify(conductorFiles)); }, [conductorFiles]);
  useEffect(() => { localStorage.setItem('ide_conductor_files_height', String(conductorFilesHeight)); }, [conductorFilesHeight]);

  // ── Persistence: validate stored model IDs once the model list arrives ──
  useEffect(() => {
    if (allModels.length === 0) return;
    const validIds = new Set(allModels.map(m => m.id));
    const validLocal = new Set([...selectedLocalIdeIds].filter(id => validIds.has(id)));
    if (validLocal.size !== selectedLocalIdeIds.size) setSelectedLocalIdeIds(validLocal);
    const validOnline = new Set([...selectedIdeOnlineIds].filter(id => validIds.has(id)));
    if (validOnline.size !== selectedIdeOnlineIds.size) setSelectedIdeOnlineIds(validOnline);
    if (selectedIdePeerId && !validIds.has(selectedIdePeerId)) setSelectedIdePeerId(null);
  }, [allModels]);

  // Keep a ref so the swarm:activated listener (which closes over nothing) can
  // check whether the IDE tab is currently visible without needing a re-subscription.
  const isActiveTabRef = useRef(isActiveTab);
  useEffect(() => { isActiveTabRef.current = isActiveTab; }, [isActiveTab]);

  // ── Easy Swarm activation — resolve Ollama tags → registry IDs, update model bar ──
  // IMPORTANT: only process when IDE tab is the active tab.
  // Chat also fires swarm:activated; without this guard it would pollute the IDE model bar.
  useEffect(() => {
    const resolveOllaGpuLaneCounts = (tags: string[], current: ModelRecord[]) => {
      const counts = new Map<string, number>();
      const byName = new Map<string, ModelRecord>();
      for (const m of current) {
        if (m.source_class === 'local_llm' && !byName.has(m.model_name)) {
          byName.set(m.model_name, m);
        }
      }
      for (const tag of tags) {
        const model = byName.get(tag);
        if (model) counts.set(model.id, (counts.get(model.id) ?? 0) + 1);
      }
      return counts;
    };
    const countModelIdLanes = (ids: string[] = []) => {
      const counts = new Map<string, number>();
      ids.filter(Boolean).forEach(id => counts.set(id, (counts.get(id) ?? 0) + 1));
      return counts;
    };
    const mergeLaneCounts = (target: Map<string, number>, source: Map<string, number>) => {
      source.forEach((count, id) => target.set(id, (target.get(id) ?? 0) + count));
    };
    const pendingGpuTagsRef = { current: [] as string[] };

    const activatedP = listen<{ gpu_lanes: string[]; ram_lanes: string[]; llama_cpp_lane_model_ids?: string[]; api_lane_model_ids: string[] }>('swarm:activated', async (e) => {
      // Only apply swarm to IDE model bar when the IDE tab is currently active.
      // This prevents Chat swarm activations from bleeding into the IDE selection.
      if (!isActiveTabRef.current) return;
      const conf = e.payload;
      try {
        const fresh = await invoke<ModelRecord[]>('list_models');
        const enabled = filterSelectableModels(fresh);
        modelsRef.current = enabled;
        setAllModels(enabled);
      } catch { /* fall back to current list */ }
      const current = modelsRef.current;
      const ollaLaneTags = [...conf.gpu_lanes, ...conf.ram_lanes].filter(Boolean);
      pendingGpuTagsRef.current = ollaLaneTags;
      const localLaneCounts = resolveOllaGpuLaneCounts(ollaLaneTags, current);
      mergeLaneCounts(localLaneCounts, countModelIdLanes(conf.llama_cpp_lane_model_ids ?? []));
      const onlineLaneCounts = countModelIdLanes(conf.api_lane_model_ids ?? []);
      const localIds = new Set<string>(localLaneCounts.keys());
      const onlineIds = new Set<string>(onlineLaneCounts.keys());
      swarmModelIdsRef.current = { local: localIds, online: onlineIds };
      setSwarmActiveModelIds(new Set([...localIds, ...onlineIds]));
      setSelectedLocalIdeIds(prev => new Set([...prev, ...localIds]));
      setSelectedIdeOnlineIds(prev => new Set([...prev, ...onlineIds]));
      setIdeInstanceCounts(prev => {
        const next = { ...prev };
        localLaneCounts.forEach((count, id) => { next[id] = Math.max(1, Math.min(3, count)); });
        onlineLaneCounts.forEach((count, id) => { next[id] = Math.max(1, Math.min(8, count)); });
        return next;
      });
    });

    const downloadsCompleteP = listen('swarm:downloads_complete', async () => {
      if (!isActiveTabRef.current) return;
      if (pendingGpuTagsRef.current.length === 0) return;
      try {
        const fresh = await invoke<ModelRecord[]>('list_models');
        const enabled = filterSelectableModels(fresh);
        modelsRef.current = enabled;
        setAllModels(enabled);
        const newLaneCounts = resolveOllaGpuLaneCounts(pendingGpuTagsRef.current, enabled);
        const newIds = new Set(newLaneCounts.keys());
        if (newIds.size > 0) {
          swarmModelIdsRef.current.local = new Set([...swarmModelIdsRef.current.local, ...newIds]);
          setSwarmActiveModelIds(prev => new Set([...prev, ...newIds]));
          setSelectedLocalIdeIds(prev => new Set([...prev, ...newIds]));
          setIdeInstanceCounts(prev => {
            const next = { ...prev };
            newLaneCounts.forEach((count, id) => { next[id] = Math.max(1, Math.min(3, count)); });
            return next;
          });
        }
      } catch { /* ignore */ }
    });

    const stoppedP = listen('swarm:stopped', () => {
      pendingGpuTagsRef.current = [];
      const { local, online } = swarmModelIdsRef.current;
      setSelectedLocalIdeIds(prev => { const n = new Set(prev); local.forEach(id => n.delete(id)); return n; });
      setSelectedIdeOnlineIds(prev => { const n = new Set(prev); online.forEach(id => n.delete(id)); return n; });
      swarmModelIdsRef.current = { local: new Set(), online: new Set() };
      setSwarmActiveModelIds(new Set());
    });

    // Circuit breaker: remove deprecated/gone model from IDE selection and add replacement.
    const replacedP = listen<{ old_model_id: string; new_model_id: string; new_display_name: string; reason: string }>(
      'swarm:model_replaced',
      (e) => {
        const { old_model_id, new_model_id } = e.payload;
        setSelectedLocalIdeIds(prev => { const n = new Set(prev); n.delete(old_model_id); return n; });
        setSelectedIdeOnlineIds(prev => {
          const n = new Set(prev);
          n.delete(old_model_id);
          if (new_model_id) n.add(new_model_id);
          return n;
        });
        invoke<ModelRecord[]>('list_models').then(models => {
          const enabled = filterSelectableModels(models);
          modelsRef.current = enabled;
          setAllModels(enabled);
        }).catch(() => {});
      }
    );

    return () => {
      activatedP.then(f => f());
      downloadsCompleteP.then(f => f());
      stoppedP.then(f => f());
      replacedP.then(f => f());
    };
  }, []);

  // ── Persistence: auto-restore last workspace folder on mount ──
  useEffect(() => {
    const saved = localStorage.getItem('ide_workspace_path');
    if (!saved) return;
    setIsLoadingFolder(true);
    invoke<FileEntry[]>('read_dir', { workspacePath: saved, targetPath: saved })
      .then(entries => {
        setRootEntries(entries);
        invoke<ProjectContextRecord | null>('get_active_project_context', { projectPath: saved })
          .then(ctx => setActiveProjectContext(ctx))
          .catch(() => {});
      })
      .catch(() => {
        // Folder moved or deleted — silently clear the stored path
        localStorage.removeItem('ide_workspace_path');
        setWorkspacePath(null);
      })
      .finally(() => setIsLoadingFolder(false));
  }, []); // mount-only

  // Derived model groups for the IDE model bar
  const localModels = allModels.filter(m => m.source_class === 'local_llm');
  const onlineModels = allModels.filter(m => m.source_class === 'online_api');
  const COST_ORDER: Record<string, number> = { free: 0, cheap: 1, mid: 2, premium: 3 };
  const compareIdeOnlineModels = (a: ModelRecord, b: ModelRecord) => {
    let cmp = 0;
    if (onlineSortCol === 'name') cmp = a.display_name.localeCompare(b.display_name);
    else if (onlineSortCol === 'route') cmp = getModelRouteInfo(a).label.localeCompare(getModelRouteInfo(b).label);
    else if (onlineSortCol === 'context') cmp = (a.max_context_tokens ?? 0) - (b.max_context_tokens ?? 0);
    else if (onlineSortCol === 'cost') cmp = (ideModelCostValue(a) ?? COST_ORDER[a.cost_tier] ?? 999) - (ideModelCostValue(b) ?? COST_ORDER[b.cost_tier] ?? 999);
    else if (onlineSortCol === 'latency') cmp = (a.last_latency_ms ?? 99999) - (b.last_latency_ms ?? 99999);
    else if (onlineSortCol === 'instances') cmp = ideInstanceSortValue(a) - ideInstanceSortValue(b);
    return onlineSortDir === 'asc' ? cmp : -cmp;
  };
  const sortedOnlineModels = [...onlineModels].sort(compareIdeOnlineModels);
  const openRouterModels = allModels.filter(m => m.provider_type === 'openrouter' || m.endpoint_url?.includes('openrouter.ai'));
  const sortedOpenRouterModels = [...openRouterModels].sort(compareIdeOnlineModels);
  const peerModels = allModels.filter(m => ['bridge', 'p2p_friend_share'].includes(m.source_class));



  // Active model IDs for IDE execution
  const activeIdeModelIds: string[] = (() => {
    const ids: string[] = [];
    ids.push(...selectedLocalIdeIds);
    ids.push(...selectedIdeOnlineIds);
    if (selectedIdePeerId) ids.push(selectedIdePeerId);
    // IDE execution must be explicit. Falling back to every enabled model makes
    // an imported catalog look like selected workers and can burst hundreds of
    // OpenRouter calls into one Conductor run.
    return [...new Set(ids)];
  })();

  // Full model records for selected models (used by pill bar)
  const activeIdeModels = [
    ...allModels.filter(m => selectedLocalIdeIds.has(m.id)),
    ...allModels.filter(m => selectedIdeOnlineIds.has(m.id)),
    ...(selectedIdePeerId ? allModels.filter(m => m.id === selectedIdePeerId) : []),
  ];
  const activeIdeAssistantCount = activeIdeModels.reduce(
    (sum, model) => sum + Math.max(1, ideInstanceCounts[model.id] ?? 1),
    0,
  );
  const agentContextTokensUsed = Math.max(0, agentTotalIn + agentTotalOut);
  const agentContextBudgetTokens = getIdeContextBudgetForModels(activeIdeModels);
  const agentOutputTokenSpeed = formatAgentTokensPerSecond(agentTotalOut, agentElapsedSecs);
  const agentTtftLabel = formatAgentLatencyMs(agentLastTtftMs);
  const agentProviderContextLabel = formatAgentProviderContext(agentProviderContextTokens);
  const agentContextUsageLabel = formatAgentContextUsage(agentContextTokensUsed, agentContextBudgetTokens);
  const agentContextUsageLevel = getAgentContextUsageLevel(agentContextTokensUsed, agentContextBudgetTokens);
  const getLlamaCppLaunchProfile = (model: ModelRecord): LlamaCppLaunchProfileEvent | null => {
    if (model.provider_type !== 'llama_cpp' && !isBitNet(model.model_name)) return null;
    const keys = modelIdentityKeys(model);
    for (const key of keys) {
      const profile = llamaCppLaunchProfiles[key];
      if (profile) return profile;
    }
    return null;
  };

  const refreshIdeModels = async () => {
    const fresh = await invoke<ModelRecord[]>('list_models');
    const enabled = filterSelectableModels(fresh);
    modelsRef.current = enabled;
    setAllModels(enabled);
  };

  const getContextDraftForModel = (model: ModelRecord) => (
    ideContextDrafts[model.id] ?? buildContextOverrideDraft(model)
  );

  const updateContextDraftForModel = (
    model: ModelRecord,
    patch: Partial<IdeContextOverrideDraft>,
  ) => {
    setIdeContextDrafts(prev => ({
      ...prev,
      [model.id]: {
        ...(prev[model.id] ?? buildContextOverrideDraft(model)),
        ...patch,
        status: patch.status,
        error: patch.error,
      },
    }));
  };

  const parseContextOverrideTokens = (value: string, label: string): number => {
    const normalized = value.trim().replace(/,/g, '');
    const parsed = Number.parseInt(normalized, 10);
    if (!normalized || !Number.isFinite(parsed)) {
      throw new Error(`${label} is required.`);
    }
    return parsed;
  };

  const handleSaveModelContextOverride = async (model: ModelRecord) => {
    const draft = getContextDraftForModel(model);
    let maxContextTokens = 0;
    let effectiveContextTokens = 0;
    try {
      maxContextTokens = parseContextOverrideTokens(draft.max, 'Context window');
      effectiveContextTokens = parseContextOverrideTokens(draft.safe, 'Safe budget');
      if (effectiveContextTokens > maxContextTokens) {
        throw new Error('Safe budget cannot be larger than the context window.');
      }
    } catch (error) {
      updateContextDraftForModel(model, { error: String(error instanceof Error ? error.message : error), status: undefined });
      return;
    }

    setIdeContextSavingModelId(model.id);
    updateContextDraftForModel(model, { status: 'Saving context override...', error: undefined });
    try {
      await invoke('set_model_context_override', {
        id: model.id,
        maxContextTokens,
        effectiveContextTokens,
      });
      await refreshIdeModels();
      updateContextDraftForModel(model, {
        max: String(maxContextTokens),
        safe: String(effectiveContextTokens),
        status: 'Saved. Next agent run uses this startup budget.',
        error: undefined,
      });
    } catch (error) {
      updateContextDraftForModel(model, { error: String(error), status: undefined });
    } finally {
      setIdeContextSavingModelId(null);
    }
  };

  const handleResetModelContextOverride = async (model: ModelRecord) => {
    setIdeContextSavingModelId(model.id);
    updateContextDraftForModel(model, { status: 'Clearing context override...', error: undefined });
    try {
      await invoke('set_model_context_override', {
        id: model.id,
        maxContextTokens: null,
        effectiveContextTokens: null,
      });
      await refreshIdeModels();
      setIdeContextDrafts(prev => {
        const next = { ...prev };
        delete next[model.id];
        return next;
      });
    } catch (error) {
      updateContextDraftForModel(model, { error: String(error), status: undefined });
    } finally {
      setIdeContextSavingModelId(null);
    }
  };

  useEffect(() => {
    if (activeIdeModelIds.length === 0) {
      setIdeResourceSnapshot(null);
      setIdeResourceSnapshotError(null);
      return;
    }
    let cancelled = false;
    let timer: number | null = null;
    const refresh = () => {
      invoke<IdeResourceSnapshot>('get_live_resource_snapshot')
        .then(snapshot => {
          if (cancelled) return;
          setIdeResourceSnapshot(snapshot);
          setIdeResourceSnapshotError(null);
        })
        .catch(error => {
          if (cancelled) return;
          setIdeResourceSnapshotError(String(error));
        });
    };
    refresh();
    timer = window.setInterval(refresh, agentRunning ? 2500 : 8000);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [activeIdeModelIds.join(','), agentRunning]);

  useEffect(() => {
    if (activeIdeModelIds.length === 0 || (ideMode === 'manual' && agentSubMode === 'chat')) return;
    let cancelled = false;
    const ids = activeIdeModelIds;
    Promise.all(
      ids.map(id =>
        invoke<IdeModelToolReadiness>('get_ide_model_tool_readiness', { modelId: id })
          .then(readiness => ({ id, readiness }))
          .catch(() => null)
      ),
    ).then(results => {
      if (cancelled) return;
      setSelectedIdeReadiness(prev => {
        const next = { ...prev };
        results.forEach(result => {
          if (result) next[result.id] = result.readiness;
        });
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [activeIdeModelIds.join(','), agentSubMode, ideMode]);

  // ── Orchestra / Conductor split ──
  // conductorModelId is EXPLICITLY chosen by the user via the conductor selector.
  // It must be a valid model (in allModels) to activate conductor mode.
  // In 'manual' mode we force null even if the user had previously selected a conductor.
  const conductorModelId: string | null =
    ideMode === 'conductor' &&
    selectedConductorId &&
    allModels.some(m => m.id === selectedConductorId)
      ? selectedConductorId
      : null;

  // isConductorMode: conductor explicitly chosen (drives right-panel UI)
  // isOrchestra:     conductor chosen AND there are additional models in the bar
  const isConductorMode = conductorModelId !== null;
  const orchestraIds = activeIdeModelIds.filter(id => id !== conductorModelId);
  const isOrchestra = isConductorMode && orchestraIds.length > 0;
  const chatOnlyModelIdsForRouting = new Set(readChatOnlyModelIds());
  const primaryAgentModelId = ideMode === 'manual' && agentSubMode === 'agent'
    ? pickPrimaryToolAgentId(activeIdeModelIds, selectedIdeReadiness, allModels, chatOnlyModelIdsForRouting)
    : null;

  // Expand orchestra model IDs to include per-instance variants
  const orchestraModels = isOrchestra
    ? orchestraIds.flatMap(id => {
        const base = allModels.find(m => m.id === id);
        const count = ideInstanceCounts[id] ?? 1;
        if (count > 1) {
          return Array.from({ length: count }, (_, i) => ({
            id: `${id}:${i + 1}`,
            displayName: `${base?.display_name ?? id} #${i + 1}`,
          }));
        }
        return [{ id, displayName: base?.display_name ?? id }];
      })
    : [];

  // Messages shown in the right Conductor panel: user turns + conductor model only.
  // Sub-agent messages are intentionally hidden from this panel (they go in orchestra).
  const conductorDisplayMessages = isConductorMode && conductorModelId
    ? ideMessages.filter(m =>
        m.role === 'user' ||
        m.modelId === conductorModelId ||
        m.modelId?.startsWith(conductorModelId + ':')
      )
    : ideMessages;

  // ── Conductor File handlers ──
  // Files are opened in Monaco but NOT injected into any sub-agent system prompts —
  // they are for the user + Conductor only, invisible to the orchestra.
  const handleConductorFileAdd = async () => {
    const selected = await open({ multiple: false });
    if (!selected || typeof selected !== 'string') return;
    const name = selected.replace(/\\/g, '/').split('/').pop() ?? selected;
    setConductorFiles(prev => prev.some(f => f.path === selected) ? prev : [...prev, { name, path: selected }]);
  };

  const handleConductorFileOpen = async (file: ConductorFile) => {
    // Conductor files may live outside the workspace — use dedicated command that skips boundary check
    setActiveFile({ name: file.name, path: file.path, is_dir: false, size: null });
    setIsLoadingFile(true);
    setFileError(null);
    setHtmlPreviewError(null);
    setFileContent('');
    setLiveFileContent('');
    setIsDirty(false);
    editedContentRef.current = '';
    try {
      const content = await invoke<string>('read_conductor_file', { targetPath: file.path });
      setFileContent(content);
      setLiveFileContent(content);
      editedContentRef.current = content;
    } catch (e: any) {
      setFileError(String(e));
    } finally {
      setIsLoadingFile(false);
    }
  };

  const clearActiveConductorFile = useCallback((path: string) => {
    if (activeFile?.path !== path) return;
    setActiveFile(null);
    setFileContent('');
    setLiveFileContent('');
    setHtmlPreviewError(null);
    editedContentRef.current = '';
    setIsDirty(false);
    setFileError(null);
  }, [activeFile?.path]);

  const handleConductorFileRemove = useCallback((file: ConductorFile) => {
    setConductorFiles(prev => prev.filter(f => f.path !== file.path));
    clearActiveConductorFile(file.path);
  }, [clearActiveConductorFile]);

  const handleConductorFileDelete = useCallback(async (file: ConductorFile) => {
    const confirmed = window.confirm(
      `${t('idews.conductorFileDeleteConfirm', 'Delete this Conductor file from disk?')}\n\n` +
      `${file.name}\n${file.path}\n\n` +
      t('idews.conductorFileDeleteWarning', 'This removes it from Conductor Files and deletes the saved document. This cannot be undone.'),
    );
    if (!confirmed) return;
    try {
      await invoke('delete_conductor_file', { targetPath: file.path });
      setConductorFiles(prev => prev.filter(f => f.path !== file.path));
      clearActiveConductorFile(file.path);
    } catch (e: any) {
      alert(`${t('idews.conductorFileDeleteFailed', 'Delete failed. Remove it from Conductor Files instead if you only want to stop injecting it.')}\n\n${String(e)}`);
    }
  }, [clearActiveConductorFile, t]);

  // Whether current pills differ from the loaded swarm snapshot
  const swarmModified = activeSwarmId !== null && (() => {
    const current = activeIdeModels.map(m => ({ modelId: m.id, instanceCount: ideInstanceCounts[m.id] ?? 1 }));
    if (current.length !== loadedSwarmSnapshot.length) return true;
    return current.some(c => {
      const snap = loadedSwarmSnapshot.find(s => s.modelId === c.modelId);
      return !snap || snap.instanceCount !== c.instanceCount;
    });
  })();

  // Report state to Central Brain (must be after activeIdeModelIds is declared)
  useEffect(() => {
    const modelNames = allModels.filter(m => activeIdeModelIds.includes(m.id)).map(m => m.display_name).join(', ') || 'none';
    const fileInfo = activeFile ? `File: ${activeFile.name}` : 'No file open';
    const folder = workspacePath ? workspacePath.split(/[\\/]/).pop() : 'No folder';
    reportTabContext('IDE', `${fileInfo}. Folder: ${folder}. Models: ${modelNames}`);
  }, [activeFile?.path, workspacePath, activeIdeModelIds.join(',')]);

  useEffect(() => {
    if (activeIdeModelIds.length === 0) {
      setBoundaryEval(null);
      return;
    }
    invoke<BoundaryEvaluation>('evaluate_boundaries', {
      input: {
        model_ids: activeIdeModelIds,
        context_files: contextFiles.length > 0 ? contextFiles.map(f => ({ name: f.name, path: f.path, size: f.size })) : null
      }
    }).then(setBoundaryEval).catch(console.error);
  }, [activeIdeModelIds.join(','), contextFiles]);

  // Q1-1 / Q1-3: Detect workspace domain and load domain reliability profiles for active models
  useEffect(() => {
    const domain = detectWorkspaceDomainFromEntries(rootEntries);
    setWorkspaceDomain(domain);
    const modelNames = activeIdeModels.map(m => m.model_name).filter(Boolean);
    if (modelNames.length > 0) {
      loadDomainProfiles(domain, modelNames);
    }
  }, [rootEntries, activeIdeModels.map(m => m.id).join(',')]);

  const handleAddContext = () => {
    if (!activeFile || fileError || !fileContent) return;
    const activePathKey = normalizeContextPath(activeFile.path);

    // Prevent duplicates by path, not basename.
    if (!contextFiles.some(f => normalizeContextPath(f.path) === activePathKey)) {
      setContextFiles([...contextFiles, {
        name: activeFile.name,
        path: activeFile.path,
        size: activeFile.size || fileContent.length,
        content: fileContent
      }]);
    }
  };

  const hydrateContextFilesForSend = useCallback(async (files: ContextFile[]): Promise<ContextFile[]> => {
    const wp = workspacePathRef.current;
    if (!wp || files.length === 0) return files;
    return Promise.all(files.map(async file => {
      if (typeof file.content === 'string') return file;
      const content = await invoke<string>('read_file_content', { workspacePath: wp, targetPath: file.path });
      return {
        ...file,
        size: file.size || content.length,
        content,
      };
    }));
  }, []);

  // ── Context Scope Handlers (Phase 2 — ROADMAP) ──

  /** Switch context scope mode. Manages context files accordingly. */
  const handleScopeChange = async (scope: ContextScope) => {
    setContextScope(scope);

    if (scope === 'none') {
      setContextFiles([]);
      setProjectFileCount(0);
      return;
    }

    if (scope === 'current_file') {
      // Auto-inject the currently active file
      if (activeFile && fileContent && !fileError) {
        setContextFiles([{
          name: activeFile.name,
          path: activeFile.path,
          size: activeFile.size || fileContent.length,
          content: fileContent,
        }]);
      } else {
        setContextFiles([]);
      }
      setProjectFileCount(0);
      return;
    }

    if (scope === 'entire_project') {
      if (!workspacePath) {
        setContextFiles([]);
        return;
      }
      setIsLoadingProject(true);
      try {
        const files = await invoke<ContextFile[]>('collect_workspace_context', {
          workspacePath,
        });
        // Strip any conductor files from the project context — they are private to
        // the user + Conductor only and must never appear in sub-agent context.
        const conductorPaths = new Set(
          conductorFiles.map(f => f.path.replace(/\\/g, '/').toLowerCase()),
        );
        const filteredFiles = conductorPaths.size > 0
          ? files.filter(f => !conductorPaths.has(f.path.replace(/\\/g, '/').toLowerCase()))
          : files;
        setContextFiles(filteredFiles);
        setProjectFileCount(filteredFiles.length);
      } catch (err) {
        console.error('Failed to collect project context:', err);
        setContextFiles([]);
      } finally {
        setIsLoadingProject(false);
      }
      return;
    }

    // 'custom' — keep whatever the user has manually added
    setProjectFileCount(0);
  };

  // When active file changes and scope is 'current_file', auto-update context
  useEffect(() => {
    if (contextScope === 'current_file' && activeFile && fileContent && !fileError) {
      setContextFiles([{
        name: activeFile.name,
        path: activeFile.path,
        size: activeFile.size || fileContent.length,
        content: fileContent,
      }]);
    } else if (contextScope === 'current_file') {
      setContextFiles([]);
    }
  }, [contextScope, activeFile?.path, fileContent]);

  // Block "Entire Project" scope when sandbox is active — guest must not read host filesystem
  useEffect(() => {
    if (p2pSandboxPath && contextScope === 'entire_project') {
      handleScopeChange('current_file');
    }
  }, [p2pSandboxPath]);

  const [sendError, setSendError] = useState<string | null>(null);
  const ensureSelectedLocalModelsReady = useCallback(async (): Promise<boolean> => {
    for (const id of selectedLocalIdeIds) {
      const model = allModels.find(m => m.id === id);
      if (!model || model.source_class !== 'local_llm') {
        continue;
      }
      const current = localModelProbeStatus[id];
      if (!shouldRunOllamaGenerationProbe(model)) {
        if (current?.status !== 'ready') {
          void probeLocalModelForIde(model);
        }
        continue;
      }
      if (current?.status === 'failed') {
        const probeMessage = current.message || 'The runtime could not confirm this model.';
        const exactTagMissing = /(?:http\s+404|not\s+found|tag\s+missing|model tag is not installed)/i.test(probeMessage);
        const actionMessage = exactTagMissing
          ? 'More AI will keep it selected for Chat Coding, but Agent Mode needs the exact local tag before it can run.'
          : 'More AI will keep it selected and report a runtime failure only if the actual job cannot use it.';
        setLocalConflictMsg(`${model.display_name} has a failed background readiness probe. ${probeMessage} ${actionMessage}`);
        continue;
      }
      if (current?.status !== 'ready' && current?.status !== 'checking') {
        void probeLocalModelForIde(model);
      }
    }
    return true;
  }, [allModels, localModelProbeStatus, probeLocalModelForIde, selectedLocalIdeIds]);

  // ── Terminal state ──
  const [terminalOpen, setTerminalOpen] = useState(true);
  const [terminalInput, setTerminalInput] = useState('');
  const [terminalHistory, setTerminalHistory] = useState<TerminalEntry[]>([
    { type: 'output', text: 'Terminal ready. Open a folder to set working directory.' }
  ]);
  const [isTerminalRunning, setIsTerminalRunning] = useState(false);
  const [terminalRunningSessionId, setTerminalRunningSessionId] = useState<string | null>(null);
  const [lastTerminalCommands, setLastTerminalCommands] = useState<Record<string, string>>({});
  const [terminalSearch, setTerminalSearch] = useState('');
  const [lastTerminalDurationMs, setLastTerminalDurationMs] = useState<number | null>(null);
  const terminalOutputRef = useRef<HTMLDivElement>(null);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [cmdHistoryIdx, setCmdHistoryIdx] = useState(-1);
  const [terminalSessions, setTerminalSessions] = useState<TerminalSessionMeta[]>([
    { id: 'terminal-1', name: 'Terminal 1' },
  ]);
  const [activeTerminalSessionId, setActiveTerminalSessionId] = useState('terminal-1');

  // ── Terminal tabs: TERMINAL | INBOX | <module ids> ──
  const [terminalTab, setTerminalTab] = useState<string>('terminal');
  const [directiveText, setDirectiveText] = useState('');
  const [directivesSent, setDirectivesSent] = useState(false);
  const terminalSessionsStorageKey = useMemo(
    () => `ide_terminal_sessions:${workspacePath || 'no-workspace'}`,
    [workspacePath],
  );
  const terminalHistoryStorageKey = useMemo(
    () => `ide_terminal_history:${workspacePath || 'no-workspace'}:${activeTerminalSessionId}`,
    [activeTerminalSessionId, workspacePath],
  );
  const makeDefaultTerminalHistory = useCallback((): TerminalEntry[] => ([
    {
      type: 'output',
      text: workspacePath
        ? `Terminal ready. Working directory: ${workspacePath}`
        : 'Terminal ready. Open a folder to set working directory.',
    },
  ]), [workspacePath]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(terminalSessionsStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as TerminalSessionMeta[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          const next = parsed.filter(item => item?.id && item?.name).slice(0, 6);
          if (next.length > 0) {
            setTerminalSessions(next);
            setActiveTerminalSessionId(prev => next.some(item => item.id === prev) ? prev : next[0].id);
            return;
          }
        }
      }
    } catch {
      // Ignore corrupted terminal session metadata.
    }
    setTerminalSessions([{ id: 'terminal-1', name: 'Terminal 1' }]);
    setActiveTerminalSessionId('terminal-1');
  }, [terminalSessionsStorageKey]);
  useEffect(() => {
    try {
      localStorage.setItem(terminalSessionsStorageKey, JSON.stringify(terminalSessions.slice(0, 6)));
    } catch {
      // Terminal session metadata is convenience state.
    }
  }, [terminalSessions, terminalSessionsStorageKey]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(terminalHistoryStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as TerminalEntry[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setTerminalHistory(parsed.slice(-250));
          return;
        }
      }
    } catch {
      // Ignore corrupted local terminal transcript cache and start clean.
    }
    setTerminalHistory(makeDefaultTerminalHistory());
  }, [makeDefaultTerminalHistory, terminalHistoryStorageKey]);
  const persistTerminalEntries = useCallback((entries: TerminalEntry[]) => {
    try {
      localStorage.setItem(terminalHistoryStorageKey, JSON.stringify(entries.slice(-250)));
    } catch {
      // Terminal history is convenience state; never block command flow on storage.
    }
  }, [terminalHistoryStorageKey]);
  const updateTerminalHistory = useCallback((updater: (prev: TerminalEntry[]) => TerminalEntry[]) => {
    setTerminalHistory(prev => {
      const next = updater(prev).slice(-250);
      persistTerminalEntries(next);
      return next;
    });
  }, [persistTerminalEntries]);
  const visibleTerminalHistory = useMemo(() => {
    const query = terminalSearch.trim().toLowerCase();
    if (!query) return terminalHistory;
    return terminalHistory.filter(entry => entry.text.toLowerCase().includes(query));
  }, [terminalHistory, terminalSearch]);
  const terminalCwdLabel = workspacePath || 'No workspace folder';
  const terminalStatusLabel = isTerminalRunning
    ? 'running'
    : lastTerminalDurationMs == null
      ? 'idle'
      : `last ${lastTerminalDurationMs} ms`;

  // ── Right panel tabs: 'ai' | <module ids> ──
  const [rightTab, setRightTab] = useState<string>(
    () => localStorage.getItem('ide_right_tab') ?? 'ai'
  );
  useEffect(() => { localStorage.setItem('ide_right_tab', rightTab); }, [rightTab]);

  // ── File editing (Monaco) ──
  const [isDirty, setIsDirty] = useState(false);
  const [cursorLine, setCursorLine] = useState(1);
  const [cursorCol, setCursorCol] = useState(1);
  const [selectedText, setSelectedText] = useState('');
  const [monacoDiagnostics, setMonacoDiagnostics] = useState<CoeIdeDiagnostic[]>([]);
  const [coeIdeNotice, setCoeIdeNotice] = useState('');
  const editedContentRef = useRef<string>('');
  useEffect(() => {
    if (!isDirty) setLiveFileContent(fileContent);
  }, [fileContent, isDirty]);

  const lastAgentSummary = useMemo(() => {
    const lastAssistant = [...agentMessages].reverse().find((msg) => msg.role === 'assistant' && msg.text.trim());
    return lastAssistant ? lastAssistant.text.trim().slice(0, 1200) : null;
  }, [agentMessages]);

  const coeIdeSnapshot = useMemo<CoeIdeSnapshot>(() => ({
    workspacePath,
    activeFilePath: activeFile?.path ?? null,
    activeFileName: activeFile?.name ?? null,
    cursorLine,
    cursorCol,
    selectedText: selectedText.trim() || null,
    diagnostics: monacoDiagnostics.slice(0, 40),
    agentRunning,
    agentCurrentPhase: agentCurrentPhase || null,
    agentLastAction: agentLastAction || null,
    agentTurnCount,
    agentToolCallCount,
    lastAgentSummary,
    lastAuditQuality,
    pendingWriteConfirmation: Boolean(writeConfirmRequest),
    pendingCommandApproval: Boolean(cmdApprovalRequest),
    isDirty,
    fileError,
  }), [
    workspacePath,
    activeFile?.path,
    activeFile?.name,
    cursorLine,
    cursorCol,
    selectedText,
    monacoDiagnostics,
    agentRunning,
    agentCurrentPhase,
    agentLastAction,
    agentTurnCount,
    agentToolCallCount,
    lastAgentSummary,
    lastAuditQuality,
    writeConfirmRequest,
    cmdApprovalRequest,
    isDirty,
    fileError,
  ]);

  useEffect(() => {
    return registerCoeSurfaceAdapter({
      surfaceId: 'ide',
      actions: COE_IDE_ACTIONS,
      contextProvider: (base) => ({
        ...base,
        surfaceLabel: 'Write Code',
        selectedItem: activeFile
          ? { kind: 'file', label: activeFile.name, path: activeFile.path }
          : null,
        activeFile: activeFile?.path ?? null,
        cursorLine,
        userSelection: selectedText.trim() || null,
        safeSummary: buildCoeIdeSafeSummary(coeIdeSnapshot),
        availableActions: COE_IDE_ACTIONS,
        lastError: fileError,
        metadata: {
          ...base.metadata,
          ide: coeIdeSnapshot,
          diagnosticsCount: monacoDiagnostics.length,
          selectedTextLength: selectedText.trim().length,
        },
      }),
    });
  }, [
    activeFile,
    coeIdeSnapshot,
    cursorLine,
    fileError,
    monacoDiagnostics.length,
    selectedText,
  ]);

  const prepareCoeIdeFlow = useCallback((kind: CoeIdeActionKind, userIntent: string, sourceLabel = 'COE') => {
    const prompt = buildCoeIdeAgentPrompt(kind, userIntent, coeIdeSnapshot);
    const useAgentFlow = kind === 'run_audit' || kind === 'fix_error';

    setRightTab('ai');
    setIdeMode('manual');
    setAgentSubMode(useAgentFlow ? 'agent' : 'chat');
    setAgentAllowWrite(false);
    setAgentAllowTerminal(false);
    setAgentPerFileConfirm(true);
    setAutoApproveCommands(false);
    localStorage.setItem('agent_per_file_confirm', 'true');
    localStorage.setItem('agent_auto_approve_cmds', 'false');
    if (kind === 'run_audit') {
      setAgentPersona('auditor');
      setPlanFirst(true);
    }
    setPromptText(prompt);
    setSendError(null);
    setCoeIdeNotice(
      kind === 'run_audit'
        ? `${sourceLabel} prepared a resumable IDE audit. Review the prompt, then press Run Agent. Write files and Run commands are off until you enable and approve them.`
        : kind === 'fix_error'
          ? `${sourceLabel} prepared an IDE error-fix flow using the current file, cursor, selection, and diagnostics. Review it, then press Run Agent.`
          : `${sourceLabel} prepared a no-write IDE draft. Review it, then press Send; any file blocks stay pending until you apply them.`,
    );
  }, [coeIdeSnapshot]);

  useEffect(() => {
    const handleCoeCapabilityHandoff = (event: Event) => {
      const detail = (event as CustomEvent<CoeCapabilityDecisionSummary>).detail;
      if (!detail || detail.path !== 'delegate' || detail.primarySurfaceId !== 'ide') return;

      let kind = classifyCoeIdeRequest(detail.originalUserIntent);
      if (detail.taskType === 'project_audit') kind = 'run_audit';
      if (detail.taskType === 'code_editing' && kind === 'unknown') {
        kind = coeIdeSnapshot.diagnostics.length > 0 || coeIdeSnapshot.fileError
          ? 'fix_error'
          : 'draft_code_change';
      }
      if (kind === 'unknown') kind = 'ask_current_file';
      prepareCoeIdeFlow(kind, detail.originalUserIntent, detail.capabilityName ?? 'COE');
    };

    window.addEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
    return () => window.removeEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
  }, [coeIdeSnapshot, prepareCoeIdeFlow]);

  // ── IDE Modules ──
  useEffect(() => {
    const handleIdeVoiceCommand = (event: Event) => {
      const detail = (event as CustomEvent<CoeIdeVoiceCommandDetail>).detail;
      if (!detail?.kind) return;
      if (detail.kind === 'explain_function') {
        prepareCoeIdeFlow(
          'ask_current_file',
          `${detail.originalText}\n\nExplain the active function, symbol, selected text, or current file using the IDE context. If a symbol is under the cursor, use it as the primary target.`,
          'DugBee voice',
        );
        return;
      }
      if (detail.kind === 'agent_changes') {
        prepareCoeIdeFlow(
          'ask_current_file',
          `${detail.originalText}\n\nSummarize what the IDE agent changed in the latest run. Use the last agent summary, changed-file evidence, diagnostics, and visible session context. If there is no latest run, say that clearly.`,
          'DugBee voice',
        );
        return;
      }
      if (detail.kind === 'find_usages') {
        prepareCoeIdeFlow(
          'ask_current_file',
          `${detail.originalText}\n\nFind all uses or references of ${detail.symbol ? `"${detail.symbol}"` : 'the active symbol'} inside the open workspace. Use IDE reference/search context and summarize the result by file.`,
          'DugBee voice',
        );
        window.dispatchEvent(new Event('moreai-ide-peek-references'));
        return;
      }
      if (detail.kind === 'run_tests') {
        prepareCoeIdeFlow(
          'run_audit',
          `${detail.originalText}\n\nRun the narrowest appropriate test/check flow for the open workspace. Keep shell commands governed by the IDE approval/autopilot policy and do not run a command until the approval path permits it.`,
          'DugBee voice',
        );
      }
    };
    window.addEventListener(COE_IDE_VOICE_COMMAND_EVENT, handleIdeVoiceCommand);
    return () => window.removeEventListener(COE_IDE_VOICE_COMMAND_EVENT, handleIdeVoiceCommand);
  }, [prepareCoeIdeFlow]);

  const [loadedModules, setLoadedModules] = useState<LoadedModule[]>([]);

  // ── File tree context menu ──
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: FileEntry } | null>(null);
  const [renaming, setRenaming] = useState<{ entry: FileEntry; value: string } | null>(null);
  const [newFileParent, setNewFileParent] = useState<string | null>(null);
  const [newFileName, setNewFileName] = useState('');

  const handleRemoveContext = (pathValue: string) => {
    const removeKey = normalizeContextPath(pathValue);
    setContextFiles(contextFiles.filter(f => normalizeContextPath(f.path) !== removeKey));
  };

  // Auto-scroll IDE conversation to bottom when messages update
  useEffect(() => {
    if (ideScrollRef.current) {
      ideScrollRef.current.scrollTop = ideScrollRef.current.scrollHeight;
    }
  }, [ideMessages]);

  // Listen for stream events and render responses directly in the IDE panel
  useEffect(() => {
    if (!activeSessionId || !isExecuting) return;
    const sid = activeSessionId;
    const modelIds = activeSessionModelIds.current;
    let remaining = modelIds.length;
    if (remaining === 0) { setIsExecuting(false); return; }

    const markDone = (mid: string) => {
      const responseText = ideCurrentResponsesRef.current.get(mid) ?? '';
      // Pass active file so inferred paths default to the open file when language matches
      const activeRelative = activeFile
        ? activeFile.path.replace(/\\/g, '/').replace((workspacePathRef.current ?? '').replace(/\\/g, '/') + '/', '')
        : undefined;
      const parsed = parseFileWrites(responseText, activeRelative);
      const wp = workspacePathRef.current;
      const pendingWrites: ParsedFileWrite[] = parsed.map(fw => {
        if (!wp) return { ...fw, applied: false };
        try {
          return {
            ...fw,
            path: normalizeWorkspaceRelativeFilePath(fw.path, wp),
            applied: false,
            applyError: undefined,
          };
        } catch (e) {
          return {
            ...fw,
            applied: false,
            applyError: e instanceof Error ? e.message : String(e),
          };
        }
      });

      if (pendingWrites.length > 0 && autoApplyRef.current && !noAutoApplySessionIdsRef.current.has(sid) && wp) {
        setIdeMessages(prev => prev.map(m =>
          m.id === `${sid}:${mid}`
            ? { ...m, streaming: false, fileWrites: pendingWrites }
            : m
        ));
        void (async () => {
          const updated = [...pendingWrites];
          let successCount = 0;

          for (let i = 0; i < updated.length; i += 1) {
            const fw = updated[i];
            if (fw.applyError) continue;
            try {
              await invoke('write_file_content', { workspacePath: wp, relativePath: fw.path, content: fw.content });
              updated[i] = { ...fw, applied: true, applyError: undefined };
              successCount += 1;
            } catch (e) {
              const message = e instanceof Error ? e.message : String(e);
              updated[i] = { ...fw, applied: false, applyError: message };
              console.error('Auto-apply failed:', fw.path, e);
            }
          }

          setIdeMessages(prev => prev.map(m =>
            m.id === `${sid}:${mid}` ? { ...m, fileWrites: updated } : m
          ));
          if (successCount > 0) {
            await refreshWorkspaceTree('auto-applied IDE file block');
          }
          const failed = updated.find(fw => fw.applyError && !fw.applied);
          if (failed) {
            setSendError(`Auto Apply could not write ${failed.path}: ${failed.applyError}`);
          }
        })();
      } else {
        setIdeMessages(prev => prev.map(m =>
          m.id === `${sid}:${mid}`
            ? { ...m, streaming: false, ...(pendingWrites.length > 0 ? { fileWrites: pendingWrites } : {}) }
            : m
        ));
      }
      remaining -= 1;
      if (remaining <= 0) {
        // Build combined history entry from all model responses
        const totalModels = modelIds.length;
        if (totalModels === 1) {
          const text = ideCurrentResponsesRef.current.get(modelIds[0])?.trim();
          if (text) ideHistoryRef.current.push({ role: 'assistant', content: text });
        } else {
          const combined = modelIds
            .map(id => {
              const name = allModels.find(m => m.id === id)?.display_name ?? id;
              const text = ideCurrentResponsesRef.current.get(id)?.trim();
              return text ? `[${name}]: ${text}` : null;
            })
            .filter((t): t is string => t !== null)
            .join('\n\n---\n\n');
          if (combined) ideHistoryRef.current.push({ role: 'assistant', content: combined });
        }
        setIsExecuting(false);
        setActiveSessionId(null);
        activeSessionIdRef.current = null;
        noAutoApplySessionIdsRef.current.delete(sid);
        // Auto-continue if toggled on and multi-model
        if (autoContinueRef.current && modelIds.length > 1) {
          setTimeout(() => handleContinueIde(), 800);
        }
      }
    };

    const unlisteners = modelIds.flatMap(mid => [
      listen(`stream:chunk:${sid}:${mid}`, (event: any) => {
        const chunk: string = event.payload?.chunk ?? '';
        ideCurrentResponsesRef.current.set(mid, (ideCurrentResponsesRef.current.get(mid) ?? '') + chunk);
        setIdeMessages(prev => prev.map(m =>
          m.id === `${sid}:${mid}` ? { ...m, content: m.content + chunk } : m
        ));
      }),
      listen(`stream:done:${sid}:${mid}`, () => markDone(mid)),
      listen(`stream:error:${sid}:${mid}`, (event: any) => {
        const err: string = event.payload?.error ?? 'Unknown error';
        setIdeMessages(prev => prev.map(m =>
          m.id === `${sid}:${mid}` ? { ...m, streaming: false, error: err } : m
        ));
        markDone(mid);
      }),
    ]);

    return () => { unlisteners.forEach(p => p.then(f => f())); };
  }, [activeSessionId, isExecuting, refreshWorkspaceTree]);

  // Escape key cancels executing session
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeSessionIdRef.current) handleCancelIde();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const handleCancelIde = async () => {
    autoContinueRef.current = false;
    setAutoContinue(false);
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    try { await invoke('cancel_prompt', { sessionId: sid }); } catch {}
    setIsExecuting(false);
    setActiveSessionId(null);
    activeSessionIdRef.current = null;
    noAutoApplySessionIdsRef.current.delete(sid);
  };

  const handleHardStopAgents = async () => {
    if (hardStopBusy) return;
    setHardStopBusy(true);
    autoContinueRef.current = false;
    setAutoContinue(false);
    agentInterruptPendingRef.current = false;
    const streamingSessionId = activeSessionIdRef.current;
    const agentSessionId = agentSessionIdRef.current;

    setWriteConfirmRequest(null);
    setCmdApprovalRequest(null);
    setToolApprovalRequest(null);
    setAgentRunning(false);
    setAgentLastAction('Hard Stop requested for all active agents.');
    setAgentCurrentPhase('');
    setIsExecuting(false);
    setIsSending(false);
    setActiveSessionId(null);
    activeSessionIdRef.current = null;
    activeSessionModelIds.current = [];
    noAutoApplySessionIdsRef.current.clear();
    setOrchestraLiveAssignments(prev => prev.map(a => ({
      ...a,
      status: a.status === 'done' ? a.status : 'error',
      lines: [...a.lines, 'Hard Stop requested for all agents.'].slice(-18),
      updatedAt: Date.now(),
    })));
    setIdeMessages(prev => prev.map(m =>
      m.streaming ? { ...m, streaming: false, error: 'Hard Stop requested.' } : m
    ));
    setSendError('Hard Stop requested for all active agent sessions...');

    try {
      const cancelledCount = await invoke<number>('kernel_cancel_all_sessions').catch(() => 0);
      await Promise.allSettled([
        streamingSessionId ? invoke('cancel_prompt', { sessionId: streamingSessionId }) : Promise.resolve(),
        streamingSessionId ? invoke('cancel_agent_loop', { sessionId: streamingSessionId }) : Promise.resolve(),
        agentSessionId ? invoke('cancel_agent_loop', { sessionId: agentSessionId }) : Promise.resolve(),
      ]);
      if (writeConfirmRequest) {
        await invoke('respond_to_write_confirm', {
          requestId: writeConfirmRequest.request_id,
          approved: false,
        }).catch(() => {});
      }
      if (cmdApprovalRequest) {
        await invoke('respond_to_cmd_approval', {
          token: cmdApprovalRequest.approval_token,
          approved: false,
        }).catch(() => {});
      }
      if (toolApprovalRequest) {
        await invoke('respond_to_tool_approval', {
          sessionId: toolApprovalRequest.session_id,
          requestId: toolApprovalRequest.request_id,
          approved: false,
        }).catch(() => {});
      }

      setSendError(`Hard Stop sent to ${cancelledCount} active agent session${cancelledCount === 1 ? '' : 's'}.`);
    } catch (e) {
      setSendError(`Hard Stop failed: ${String(e)}`);
    } finally {
      setHardStopBusy(false);
    }
  };

  const hasConductorProjectState =
    Boolean(selectedConductorId) ||
    conductorFiles.length > 0 ||
    selectedLocalIdeIds.size > 0 ||
    selectedIdeOnlineIds.size > 0 ||
    Boolean(selectedIdePeerId) ||
    orchestraLiveAssignments.length > 0 ||
    Boolean(activeSwarmId) ||
    ideMessages.length > 0;

  const hasHardStopTarget =
    agentRunning ||
    isExecuting ||
    isSending ||
    Boolean(activeSessionId) ||
    Boolean(activeSessionIdRef.current) ||
    orchestraLiveAssignments.some(a => a.status === 'running' || a.status === 'repair') ||
    Boolean(writeConfirmRequest) ||
    Boolean(cmdApprovalRequest) ||
    Boolean(toolApprovalRequest);

  useEffect(() => {
    if (!workspacePath || !hasHardStopTarget) return;
    void refreshWorkspaceTree('active agent start');
    const refreshTimer = window.setInterval(() => {
      void refreshWorkspaceTree('active agent polling');
    }, 2500);
    return () => window.clearInterval(refreshTimer);
  }, [workspacePath, hasHardStopTarget, refreshWorkspaceTree]);

  const handleClearConductorProject = async () => {
    if (!hasConductorProjectState) return;

    const ok = window.confirm(
      'Clear the current Conductor project setup?\n\n' +
      'This removes Conductor file injections, selected conductor/worker agents, live assignments, loaded swarm identity, and visible IDE conversation context. It does not delete any files from disk.',
    );
    if (!ok) return;

    if (hasHardStopTarget) {
      await handleHardStopAgents();
    }

    const conductorFilePaths = new Set(
      conductorFiles.map(f => f.path.replace(/\\/g, '/').toLowerCase()),
    );

    setIdeMode('conductor');
    setRightTab('ai');
    setSelectedConductorId(null);
    setConductorFiles([]);
    setConductorHardwareNote('');
    setConductorTaskType('');
    setConductorProviderMixNote('');
    setSelectedLocalIdeIds(new Set());
    setSelectedIdeOnlineIds(new Set());
    setSelectedIdePeerId(null);
    setActiveSwarmId(null);
    setActiveSwarmName(null);
    setLoadedSwarmSnapshot([]);
    setSwarmActiveModelIds(new Set());
    setOrchestraLiveAssignments([]);
    setPromptText('');
    setContextFiles([]);
    setSendError(null);
    setDebugContextAttached(false);
    activeSessionModelIds.current = [];
    ideCurrentResponsesRef.current.clear();
    conductorWorkerModelBySessionRef.current.clear();
    startNewIdeConversation();

    if (activeFile && conductorFilePaths.has(activeFile.path.replace(/\\/g, '/').toLowerCase())) {
      setActiveFile(null);
      setFileContent('');
      setImagePreviewUrl(null);
      setIsDirty(false);
      setSelectedText('');
      setMonacoDiagnostics([]);
    }
  };

  const handleContinueIde = () => handleSendIdePrompt('__CONTINUE__');

  const handleSendPrompt = async () => handleSendIdePrompt(promptText);

  const collectPendingFileWrites = (): PendingFileWriteItem[] => [
    ...ideMessages.flatMap(m =>
      (m.fileWrites ?? []).map((fw, i) => ({ source: 'ide' as const, msgId: m.id, fileIdx: i, ...fw }))
    ),
    ...agentMessages.flatMap(m =>
      (m.fileWrites ?? []).map((fw, i) => ({ source: 'agent' as const, msgId: m.id, fileIdx: i, ...fw }))
    ),
  ];

  const handleApplyFile = async (
    msgId: string,
    fileIdx: number,
    filePath: string,
    content: string,
    source: FileWriteSource = 'ide',
  ) => {
    if (!workspacePath) return;
    const updateFileWrite = (next: Partial<ParsedFileWrite>) => {
      const updateMessage = (m: { id: string; fileWrites?: ParsedFileWrite[] }) => {
        if (m.id !== msgId || !m.fileWrites) return m;
        const updated = [...m.fileWrites];
        updated[fileIdx] = { ...updated[fileIdx], ...next };
        return { ...m, fileWrites: updated };
      };
      if (source === 'agent') {
        setAgentMessages(prev => prev.map(m => updateMessage(m) as AgentMessage));
      } else {
        setIdeMessages(prev => prev.map(m => updateMessage(m) as IdeMessage));
      }
    };
    let relativePath = filePath;
    try {
      relativePath = normalizeWorkspaceRelativeFilePath(filePath, workspacePath);
      await invoke('write_file_content', { workspacePath, relativePath, content });
      updateFileWrite({ path: relativePath, applied: true, applyError: undefined });
      await refreshWorkspaceTree('manual file apply');
      if (activeFile && activeFile.path.replace(/\\/g, '/').endsWith(relativePath.replace(/\\/g, '/'))) {
        handleFileSelect(activeFile);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setSendError(`Failed to write ${relativePath}: ${message}`);
      updateFileWrite({ path: relativePath, applied: false, applyError: message });
    }
  };

  const handleApplyAllPending = async () => {
    const pending = collectPendingFileWrites().filter(fw => !fw.applied);
    for (const fw of pending) {
      await handleApplyFile(fw.msgId, fw.fileIdx, fw.path, fw.content, fw.source);
    }
  };

  const buildWorkspaceSystemPrompt = async (): Promise<string | null> => {
    if (!workspacePath) return null;
    let treeText = '(failed to list)';
    try { treeText = await invoke<string>('list_workspace_tree', { workspacePath }); } catch {}
    // If the open file is a Conductor File, do NOT inject it into the shared system
    // prompt — it must stay private between the user and the Conductor only.
    const openFileIsConductorFile = activeFile
      ? conductorFiles.some(f =>
          f.path.replace(/\\/g, '/') === activeFile.path.replace(/\\/g, '/')
        )
      : false;
    const activeSection = activeFile && fileContent && !openFileIsConductorFile
      ? `\nCURRENTLY OPEN FILE: ${activeFile.path}\n\`\`\`\n${fileContent.slice(0, 10000)}${fileContent.length > 10000 ? '\n… (truncated)' : ''}\n\`\`\`\n`
      : '';
    const recentTerminal = terminalHistory.slice(-8).map(e => e.text).join('\n');
    const terminalSection = recentTerminal.trim()
      ? `\nRECENT TERMINAL OUTPUT:\n${recentTerminal}\n`
      : '';
    let projectContextSection = '';
    if (activeProjectContext) {
      const filesSummary = activeProjectContext.files
        .map(f => `=== ${f.relative_path} ===\n${f.content}`)
        .join('\n\n');
      const header = activeProjectContext.summary
        ? `PROJECT CONTEXT (v${activeProjectContext.version}): ${activeProjectContext.summary}`
        : `PROJECT CONTEXT (v${activeProjectContext.version}):`;
      const fileList = activeProjectContext.files.map(f => f.relative_path).join(', ');
      projectContextSection = `\n\n${header}\nScanned files: ${fileList}\n\n${filesSummary}`;
    }

    // 28B: Live feedback — migration state so AI never proposes a conflicting number
    let migrationSection = '';
    try {
      const ms = await invoke<{ next_prefix: string; latest_name: string; all_files: string[] }>(
        'get_migration_state', { projectPath: workspacePath }
      );
      migrationSection = `\nMIGRATION STATE: latest=${ms.latest_name}, next prefix=${ms.next_prefix}, total=${ms.all_files.length} files\n`;
    } catch { /* migrations dir not present in this project */ }

    // 28B: Live feedback — performance snapshot
    let perfSection = '';
    try {
      const perf = await invoke<{ cpu_percent: number; ram_used_mb: number; ram_total_mb: number }>(
        'get_runtime_metrics'
      );
      perfSection = `\nPERFORMANCE: CPU ${perf.cpu_percent.toFixed(1)}% | RAM ${(perf.ram_used_mb/1024).toFixed(1)}/${(perf.ram_total_mb/1024).toFixed(1)} GB\n`;
    } catch {}

    // 28D: UI awareness
    const uiAwareness = buildUIAwarenessBlock('ide');

    const twinSection = digitalTwinBlock ? `\n\n${digitalTwinBlock}\n` : '';

    return `You are an expert software developer running inside More AI by Trier OS — a local-first AI desktop application. You are in the IDE (Write Code) tab. If asked what application you are in, the answer is "More AI by Trier OS".
Identity boundary: you are the selected coding model or IDE agent running inside More AI, not More AI itself. If asked to introduce yourself, identify as the selected model, provider, or coding role when known. Do not claim "I am More AI."

WORKSPACE: ${workspacePath}
FILE TREE:
${treeText}${activeSection}${terminalSection}${migrationSection}${perfSection}${projectContextSection}${twinSection}${uiAwareness}
---
You have FULL access to create and modify files. To write a file, use this exact format in your response:

[FILE: relative/path/from/workspace/root.ext]
\`\`\`language
complete file content here
\`\`\`

Rules:
- Paths are relative to the workspace root shown above
- Always output COMPLETE file contents — never use "..." or truncate
- You may write multiple files in one response
- The user clicks "Apply File" next to each file to save it to disk
- You CAN see the existing file structure above — use it to understand the project layout`;
  };

  const handleSendIdePrompt = async (overridePrompt: string) => {
    const isContinue = overridePrompt === '__CONTINUE__';
    if (!isContinue && !overridePrompt.trim()) return;

    setIsSending(true);
    setSendError(null);
    try {
      if (activeIdeModelIds.length === 0 && !isConductorMode) {
        setSendError('No AI models selected. Choose a model in the bar above or enable models in the AI tab.');
        setIsSending(false);
        return;
      }
      if (!(await ensureSelectedLocalModelsReady())) {
        setIsSending(false);
        return;
      }

      let runtimeOrchestraIds = orchestraIds;

      // A Conductor should conduct by default. If the user has picked the
      // Conductor and price tier but has not built a full worker team, complete
      // the team here from the hardware-aware recommendation service. The
      // lightning button remains a preview/manual override, not a required step.
      const conductorTargetWorkerCount = getConductorTargetWorkerCount(conductorTier, orchestraSlotCount);
      if (isConductorMode && conductorModelId && runtimeOrchestraIds.length < conductorTargetWorkerCount && !isContinue) {
        const taskHint = `${overridePrompt.trim()} ${conductorFiles.map(f => f.name).join(' ')}`.trim() || 'code audit implementation';
        const currentWorkerModels = runtimeOrchestraIds
          .map(id => allModels.find(m => m.id === id))
          .filter((m): m is ModelRecord => Boolean(m));
        const autoTeamModels = await recommendConductorTeamModels(taskHint, conductorTargetWorkerCount);
        const resolvedConductorTeamModels = createProviderBalancedConductorTeam(
          [...currentWorkerModels, ...autoTeamModels].filter(m => m.id !== conductorModelId),
          conductorTier,
          conductorTargetWorkerCount,
        );
        runtimeOrchestraIds = resolvedConductorTeamModels
          .map(m => m.id)
          .filter(id => id !== conductorModelId);
        if (runtimeOrchestraIds.length > 0) {
          applyConductorTeamModels(resolvedConductorTeamModels, conductorTargetWorkerCount);
        }
      }

      // If auto-assignment cannot find a selectable worker, stop here. Running
      // a Conductor without workers would produce planning-only output instead
      // of a real full-tooling audit/build.
      if (isConductorMode && runtimeOrchestraIds.length === 0 && !isContinue) {
        setSendError(
          'No eligible sub-agents could be assigned for this Conductor run. ' +
          'Add or enable at least one selectable local, direct API, OpenRouter, or peer worker model, then try again. ' +
          'The Conductor will not fabricate an audit from planning documents only.'
        );
        setIsSending(false);
        return;
      }

      if (isConductorMode && runtimeOrchestraIds.length > 0 && !isContinue) {
        const conductorWorkerModels = runtimeOrchestraIds
          .map(id => allModels.find(m => m.id === id))
          .filter((m): m is ModelRecord => Boolean(m));
        const providerMixError = getConductorOpenRouterOverloadMessage(conductorWorkerModels);
        setConductorProviderMixNote(formatConductorProviderMix(conductorWorkerModels));
        if (providerMixError) {
          setSendError(providerMixError);
          setIsSending(false);
          return;
        }
      }

      const [baseExecutionPrompt, workspaceSysPrompt] = await Promise.all([
        Promise.resolve(isContinue
          ? 'Continue your conversation with each other. Build on what was just discussed and keep writing code.'
          : overridePrompt.trim()),
        buildWorkspaceSystemPrompt(),
      ]);
      let executionPrompt = baseExecutionPrompt;

      if (debugContextAttached && !isContinue) {
        const { buildDebugContext } = await import('../lib/consoleCapture');
        executionPrompt = `${executionPrompt}\n\n${buildDebugContext()}`;
        setDebugContextAttached(false);
      }

      // Phase 8: full-tooling Conductor/Orchestra execution path.
      // When a conductor model and workers are both present, delegate to the
      // backend runner so workers use governed IDE tools and audit-out repair.
      if (isConductorMode && conductorModelId && runtimeOrchestraIds.length > 0 && !isContinue) {
        let conductorTask = executionPrompt;
        if (conductorFiles.length > 0) {
          const fileContentParts = await Promise.all(
            conductorFiles.map(async f => {
              try {
                const content = await invoke<string>('read_conductor_file', { targetPath: f.path });
                return `\n---\nCONDUCTOR FILE: ${f.name}\nPath: ${f.path}\n\`\`\`markdown\n${content.slice(0, 10000)}${content.length > 10000 ? '\n... (truncated)' : ''}\n\`\`\``;
              } catch (e: any) {
                return `\n---\nCONDUCTOR FILE: ${f.name}\nCould not read this file: ${String(e)}\nPath: ${f.path}`;
              }
            }),
          );
          conductorTask =
            `${executionPrompt}\n\n` +
            `## Conductor Planning Files\n` +
            `Use these files to create concrete worker directives. Workers can read/write the workspace at ${workspacePath ?? '(workspace not selected)'}, but they do not see these private conductor files unless you put specific instructions in their directives.\n` +
            fileContentParts.join('\n');
        }

        const conductorSessionId = 'conductor_' + crypto.randomUUID();
        const conductorProgressMsgId = `${conductorSessionId}:progress`;
        const conductorProgressLines: string[] = ['Starting Conductor session...'];
        const renderConductorProgress = () =>
          `## Conductor Running\n${conductorProgressLines.slice(-18).map(line => `- ${line}`).join('\n')}`;
        const progressMsg: IdeMessage = {
          id: conductorProgressMsgId,
          role: 'assistant',
          content: renderConductorProgress(),
          modelId: conductorModelId,
          streaming: true,
        };
        const updateConductorProgress = (content: string, streaming = true) => {
          setIdeMessages(prev => prev.map(m =>
            m.id === conductorProgressMsgId ? { ...m, content, streaming } : m
          ));
        };
        const appendConductorProgress = (line: string) => {
          conductorProgressLines.push(line);
          updateConductorProgress(renderConductorProgress(), true);
        };
        const upsertLiveAssignment = (assignment: OrchestraLiveAssignment) => {
          setOrchestraLiveAssignments(prev => {
            const idx = prev.findIndex(a => a.sessionId === assignment.sessionId);
            if (idx === -1) return [...prev, assignment];
            const next = [...prev];
            next[idx] = { ...next[idx], ...assignment, lines: assignment.lines.length ? assignment.lines : next[idx].lines };
            return next;
          });
        };
        const appendLiveAssignmentLine = (sessionId: string, line: string, status?: OrchestraLiveAssignment['status']) => {
          setOrchestraLiveAssignments(prev => prev.map(a =>
            a.sessionId === sessionId
              ? { ...a, status: status ?? a.status, lines: [...a.lines, line].slice(-18), updatedAt: Date.now() }
              : a
          ));
        };
        conductorWorkerModelBySessionRef.current.clear();
        setOrchestraLiveAssignments([]);
        setIdeMessages(prev => [...prev, progressMsg]);
        setIsExecuting(true);
        setActiveSessionId(conductorSessionId);
        activeSessionIdRef.current = conductorSessionId;
        const conductorCleanups = await Promise.all([
          listen<{ session_id: string; worker_session_id: string; model_id: string; directive: string }>('conductor:worker_started', ev => {
            appendConductorProgress(`Worker started: ${ev.payload.model_id} — ${ev.payload.directive.slice(0, 120)}`);
            conductorWorkerModelBySessionRef.current.set(ev.payload.worker_session_id, ev.payload.model_id);
            upsertLiveAssignment({
              sessionId: ev.payload.worker_session_id,
              modelId: ev.payload.model_id,
              directive: ev.payload.directive,
              status: 'running',
              lines: ['Worker started.'],
              updatedAt: Date.now(),
            });
          }),
          listen<{ session_id: string; repair_session_id: string; model_id: string; reason: string; directive: string }>('conductor:repair_started', ev => {
            appendConductorProgress(`Repair started: ${ev.payload.model_id} — ${ev.payload.reason.slice(0, 120)}`);
            conductorWorkerModelBySessionRef.current.set(ev.payload.repair_session_id, ev.payload.model_id);
            upsertLiveAssignment({
              sessionId: ev.payload.repair_session_id,
              modelId: ev.payload.model_id,
              directive: ev.payload.directive,
              status: 'repair',
              lines: [`Repair reason: ${ev.payload.reason}`],
              updatedAt: Date.now(),
            });
          }),
          listen<{ phase: string; accepted: boolean; verdict: string; repair_count: number }>('conductor:audit_completed', ev => {
            appendConductorProgress(`Audit ${ev.payload.phase}: ${ev.payload.accepted ? 'accepted' : 'needs repair'} — ${ev.payload.verdict.slice(0, 140)}`);
          }),
          listen<{ session_id: string; call_id: string; tool_name: string; tool_input_json: string }>('agent:tool_call', ev => {
            if (!ev.payload.session_id.startsWith('conductor:')) return;
            agentToolNamesByCallIdRef.current.set(ev.payload.call_id, ev.payload.tool_name);
            appendConductorProgress(`Tool call: ${ev.payload.tool_name}`);
            appendLiveAssignmentLine(ev.payload.session_id, `Tool: ${ev.payload.tool_name}`);
          }),
          listen<{ session_id: string; call_id: string; result_preview: string; truncated: boolean; is_error: boolean }>('agent:tool_result', ev => {
            if (!ev.payload.session_id.startsWith('conductor:')) return;
            const toolName = agentToolNamesByCallIdRef.current.get(ev.payload.call_id);
            appendConductorProgress(`Tool result: ${ev.payload.is_error ? 'error' : 'ok'} — ${ev.payload.result_preview.slice(0, 120)}`);
            appendLiveAssignmentLine(
              ev.payload.session_id,
              `${ev.payload.is_error ? 'Error' : 'Result'}: ${ev.payload.result_preview.slice(0, 160)}`,
              ev.payload.is_error ? 'error' : undefined,
            );
            if (!ev.payload.is_error && toolName === 'write_file') {
              void refreshWorkspaceTree('conductor write_file');
            }
          }),
          listen<{ session_id: string; subagent_session_id: string; model_id: string; depth: number; max_depth: number; task: string }>('agent:subagent_started', ev => {
            if (!ev.payload.session_id.startsWith('conductor:')) return;
            appendConductorProgress(`Subagent depth ${ev.payload.depth}/${ev.payload.max_depth}: ${ev.payload.model_id} — ${ev.payload.task.slice(0, 120)}`);
            conductorWorkerModelBySessionRef.current.set(ev.payload.subagent_session_id, ev.payload.model_id);
            appendLiveAssignmentLine(ev.payload.session_id, `Subagent ${ev.payload.depth}/${ev.payload.max_depth}: ${ev.payload.task.slice(0, 140)}`);
          }),
          listen<{ session_id: string; subagent_session_id: string; model_id: string; depth: number; status: string; success: boolean }>('agent:subagent_completed', ev => {
            if (!ev.payload.session_id.startsWith('conductor:')) return;
            appendConductorProgress(`Subagent finished: ${ev.payload.model_id} — ${ev.payload.status}`);
            appendLiveAssignmentLine(ev.payload.session_id, `Subagent finished: ${ev.payload.status}`);
          }),
        ]);
        try {
          const result = await invoke<{
            session_id: string; plan: string;
            worker_results: {session_id?: string; model_id: string; model_name: string; directive: string; output: string; status: string; cost_usd: number; tool_calls_made?: number; turns_made?: number; files_modified?: string[]; error?: string | null}[];
            audit_verdict: string; audit_accepted: boolean;
            repair_results: {session_id?: string; model_id: string; model_name: string; directive: string; output: string; status: string; cost_usd: number; tool_calls_made?: number; turns_made?: number; files_modified?: string[]; error?: string | null}[];
            synthesis: string; total_cost_usd: number; status: string;
          }>('execute_conductor_session', {
            conductorModelId,
            workerModelIds: runtimeOrchestraIds,
            task: conductorTask,
            workspacePath: workspacePath ?? undefined,
            allowWrite: agentAllowWrite,
            allowTerminal: agentAllowTerminal,
            autoApproveCommands: autoApproveCommandsRef.current || autoApproveCommands,
            perFileConfirm: agentAllowWrite && agentPerFileConfirm,
            maxToolCalls: Math.min(agentMaxToolCalls, 120),
            maxDepth: 5,
          });
          setOrchestraLiveAssignments(prev => prev.map(a => {
            const finalResult = [...result.worker_results, ...result.repair_results].find(r =>
              r.session_id === a.sessionId || r.model_id === a.modelId
            );
            if (!finalResult) return a;
            const changed = finalResult.files_modified?.length
              ? `Files changed: ${finalResult.files_modified.join(', ')}`
              : 'Files changed: none reported';
            return {
              ...a,
              status: finalResult.status === 'completed' ? 'done' : 'error',
              lines: [...a.lines, `Finished: ${finalResult.status}`, changed].slice(-18),
              updatedAt: Date.now(),
            };
          }));
          // Surface the synthesis as the conductor's response.
          const conductorMsg: IdeMessage = {
            id: conductorProgressMsgId,
            role: 'assistant',
            content: `## Conductor Plan\n\`\`\`json\n${result.plan.slice(0, 500)}\n\`\`\`\n\n## Audit Verdict\n${result.audit_accepted ? 'Accepted' : 'Needs attention'} — ${result.audit_verdict}\n\nRepair pass: ${result.repair_results.length ? `${result.repair_results.length} repair worker(s) ran.` : 'not needed.'}\n\n## Synthesis\n${result.synthesis}\n\n---\n*Session: ${result.session_id} · Cost: $${result.total_cost_usd.toFixed(4)} · Status: ${result.status}*`,
            modelId: conductorModelId,
            streaming: false,
          };
          ideHistoryRef.current = [...ideHistoryRef.current, { role: 'assistant', content: conductorMsg.content }];
          setIdeMessages(prev => prev.map(m =>
            m.id === conductorProgressMsgId ? conductorMsg : m
          ));
          void refreshWorkspaceTree('conductor completed');
        } catch (e) {
          setSendError(`Conductor session failed: ${String(e)}`);
          appendConductorProgress(`Conductor failed: ${String(e).slice(0, 180)}`);
          void refreshWorkspaceTree('conductor failed');
        } finally {
          conductorCleanups.forEach(cleanup => cleanup());
          setIsExecuting(false);
          setIsSending(false);
          setPromptText('');
          setContextFiles([]);
        }
        return;
      }

      const sessionId = 'ide_' + crypto.randomUUID();
      const challenge = await invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
        'issue_antigravity_challenge', { sessionId }
      );
      const complianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
        acknowledged: true,
        nonce: challenge.nonce,
        antigravity_hash: challenge.antigravity_hash,
        session_id: sessionId,
        timestamp: new Date().toISOString(),
      });

      // Snapshot history as fallback (used only if swarm_messages has no rows yet for this conversation)
      const historySnapshot = ideHistoryRef.current.slice(-6);
      ideHistoryRef.current.push({ role: 'user', content: executionPrompt });
      // Reset response accumulators for this turn
      ideCurrentResponsesRef.current = new Map();

      // Limit history depth for local models — prevents context overflow on small quants.
      // 20 turns matches ChatWorkspace's default localContextTurns slider value.
      const hasLocalModel = activeIdeModelIds.some(id => allModels.find(m => m.id === id)?.source_class === 'local_llm');
      const historyDepthOverride = hasLocalModel ? 20 : null;

      // Build model_instances — covers online API models and local models (when count > 1)
      const ideOnlineSelected = [...selectedIdeOnlineIds];
      const allInstanceEntries: { id: string; count: number }[] = [
        ...ideOnlineSelected.map(id => ({ id, count: ideInstanceCounts[id] ?? 1 })),
        ...[...selectedLocalIdeIds].flatMap(id => {
          const count = ideInstanceCounts[id] ?? 1;
          return count > 1 ? [{ id, count }] : [];
        }),
      ];
      const modelInstances = allInstanceEntries.length > 0 ? allInstanceEntries : null;

      // Unified instance count lookup covering all model types
      const allInstanceCountsMap: Record<string, number> = {
        ...ideInstanceCounts,
        ...[...selectedLocalIdeIds].reduce((acc, id) => ({ ...acc, [id]: ideInstanceCounts[id] ?? 1 }), {} as Record<string, number>),
      };

      // Expand active model IDs to include per-instance effective IDs for placeholders
      const expandedIdeModelIds: { effectiveId: string; displayName: string }[] = activeIdeModelIds.flatMap(mid => {
        const count = allInstanceCountsMap[mid] ?? 1;
        const base = allModels.find(m => m.id === mid);
        if (count > 1) {
          return Array.from({ length: count }, (_, i) => ({
            effectiveId: `${mid}:${i + 1}`,
            displayName: `${base?.display_name ?? mid} #${i + 1}`,
          }));
        }
        return [{ effectiveId: mid, displayName: base?.display_name ?? mid }];
      });

      // Capture model IDs for stream subscription before invoke
      activeSessionModelIds.current = expandedIdeModelIds.map(e => e.effectiveId);

      // ── Build per-model system prompts ──────────────────────────────────────
      // Conductor files are injected into the CONDUCTOR's system prompt only.
      // Sub-agents receive the shared workspace system prompt unchanged, so they
      // never see the private plan/roadmap files even when the Conductor reads them.
      let perModelSystemPrompts: Record<string, string> | null = null;
      // FIX: Changed isOrchestra → isConductorMode so files are injected even when
      // the Conductor is used alone (no sub-agents). Previously files were silently
      // ignored whenever the user hadn't added sub-agent models to the bar.
      if (isConductorMode && conductorModelId && conductorFiles.length > 0 && !isContinue) {
        const fileContentParts = await Promise.all(
          conductorFiles.map(async f => {
            try {
              // FIX: Use read_conductor_file which bypasses workspace boundary check.
              // Previously used read_file_content which silently failed for outside-workspace
              // files, causing the conductor to respond from memory instead of the documents.
              const content = await invoke<string>('read_conductor_file', { targetPath: f.path });
              return `\n---\n📋 CONDUCTOR FILE: ${f.name}\n\`\`\`\n${content.slice(0, 8000)}${content.length > 8000 ? '\n… (truncated)' : ''}\n\`\`\``;
            } catch (e: any) {
              // FIX: Surface the error so the user knows a file couldn't be read
              // instead of silently falling through to the conductor's memory.
              return `\n---\n📋 CONDUCTOR FILE: ${f.name}\n⚠ Could not read this file: ${String(e)}\nPath: ${f.path}`;
            }
          })
        );
        const subAgentNames = orchestraIds.map(id => {
          const m = allModels.find(x => x.id === id);
          return m?.display_name ?? id;
        });
        const conductorFileSection =
          '\n\n== YOUR ROLE: CONDUCTOR (ORCHESTRATOR ONLY) ==\n' +
          'You are the CONDUCTOR. Your ONLY job is to plan, delegate, and synthesize.\n' +
          'You CANNOT read files, run commands, or perform analysis yourself.\n' +
          'You do NOT have access to the codebase — only your planning documents below.\n\n' +
          '⚠ CRITICAL RULES — violating these produces fake/hallucinated output:\n' +
          '1. Do NOT write audits, code, or analysis yourself.\n' +
          '2. Do NOT invent statistics, file names, line numbers, or findings.\n' +
          '3. If you cannot delegate (no sub-agents), say so and stop.\n\n' +
          '== YOUR SUB-AGENTS (the workers who CAN read files) ==\n' +
          (subAgentNames.length > 0
            ? subAgentNames.map((n, i) => `  Agent ${i + 1}: ${n}`).join('\n')
            : '  ⚠ NO SUB-AGENTS ASSIGNED — you cannot complete this task. Tell the user to assign a team.') +
          '\n\n== HOW TO CONDUCT ==\n' +
          '⚠ CURRENT LIMITATION: All agents run concurrently on the original user prompt.\n' +
          'Workers do NOT receive your delegation plan as input — they respond independently.\n' +
          'Your role here is to write a coordination plan and then synthesize worker responses.\n\n' +
          'When given a task:\n' +
          '  1. Read your planning documents (below) to understand the goals.\n' +
          '  2. Write your delegation plan: assign subtasks to each named agent.\n' +
          '  3. Synthesize the worker responses into a final answer.\n\n' +
          '== CONDUCTOR PLANNING DOCUMENTS ==\n' +
          'Read these to understand what needs to be done. Do NOT treat them as audit results.\n' +
          fileContentParts.join('');
        perModelSystemPrompts = {
          [conductorModelId]: (workspaceSysPrompt ?? '') + conductorFileSection,
        };
      }

      // Add user message and AI placeholders to IDE conversation
      const userMsg: IdeMessage = {
        id: `${sessionId}:user`,
        role: 'user',
        content: isContinue ? '↩ continuing…' : executionPrompt,
        streaming: false,
      };
      const aiPlaceholders: IdeMessage[] = expandedIdeModelIds.map(({ effectiveId, displayName }) => ({
        id: `${sessionId}:${effectiveId}`,
        role: 'assistant',
        modelId: effectiveId,
        modelName: displayName,
        content: '',
        streaming: true,
      }));
      setIdeMessages(prev => [...prev, userMsg, ...aiPlaceholders]);

      const hydratedContextFiles = contextFiles.length > 0
        ? await hydrateContextFilesForSend(contextFiles)
        : null;

      await invoke('execute_prompt', {
        input: {
          prompt: executionPrompt,
          model_ids: activeIdeModelIds,
          model_instances: modelInstances,
          context_files: hydratedContextFiles,
          images: null,
          session_id: sessionId,
          compliance_block: complianceBlock,
          history: historySnapshot.length > 0 ? historySnapshot : null,
          conversation_id: ideConversationIdRef.current,
          system_prompt_override: workspaceSysPrompt ?? null,
          per_model_system_prompts: perModelSystemPrompts,
          history_depth_override: historyDepthOverride,
        }
      });

      // invoke returns after spawning tasks — execution continues in background
      setActiveSessionId(sessionId);
      activeSessionIdRef.current = sessionId;
      setIsExecuting(true);
      if (!isContinue) { setPromptText(''); setContextFiles([]); }
      setSendError(null);
    } catch (e) {
      ideHistoryRef.current.pop(); // roll back on failure
      console.error(e);
      setSendError(String(e));
    } finally {
      setIsSending(false);
    }
  };
  
  // Auto-scroll terminal to bottom
  useEffect(() => {
    if (terminalOutputRef.current) {
      terminalOutputRef.current.scrollTop = terminalOutputRef.current.scrollHeight;
    }
  }, [terminalHistory]);

  const handleTerminalRun = useCallback(async (commandOverride?: string) => {
    const cmd = (typeof commandOverride === 'string' ? commandOverride : terminalInput).trim();
    if (!cmd || isTerminalRunning) return;
    const wd = workspacePath || '.';
    const runSessionId = activeTerminalSessionId;
    const startedAt = performance.now();
    setTerminalInput('');
    setLastTerminalCommands(prev => ({ ...prev, [runSessionId]: cmd }));
    setCmdHistory(prev => [cmd, ...prev.slice(0, 49)]);
    setCmdHistoryIdx(-1);
    updateTerminalHistory(prev => [...prev, { type: 'command', text: `${wd}> ${cmd}`, status: 'running' }]);
    setIsTerminalRunning(true);
    setTerminalRunningSessionId(runSessionId);
    try {
      const output = await invoke<string>('execute_terminal_command_session', { workingDir: wd, command: cmd, sessionId: runSessionId });
      const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
      setLastTerminalDurationMs(durationMs);
      updateTerminalHistory(prev => [
        ...prev,
        { type: 'output', text: output || '(command completed with no output)', durationMs, status: 'ok' },
      ]);
    } catch (e: any) {
      const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
      setLastTerminalDurationMs(durationMs);
      updateTerminalHistory(prev => [...prev, { type: 'error', text: String(e), durationMs, status: 'error' }]);
    } finally {
      setIsTerminalRunning(false);
      setTerminalRunningSessionId(null);
    }
  }, [activeTerminalSessionId, isTerminalRunning, terminalInput, updateTerminalHistory, workspacePath]);

  const stopTerminalCommand = useCallback(async () => {
    if (!terminalRunningSessionId) return;
    try {
      await invoke('cancel_terminal_command', { sessionId: terminalRunningSessionId });
      updateTerminalHistory(prev => [...prev, { type: 'output', text: `Stop requested for ${terminalRunningSessionId}.`, status: 'running' }]);
    } catch (error) {
      updateTerminalHistory(prev => [...prev, { type: 'error', text: `Stop failed: ${String(error)}`, status: 'error' }]);
    }
  }, [terminalRunningSessionId, updateTerminalHistory]);

  const restartTerminalCommand = useCallback(() => {
    const command = lastTerminalCommands[activeTerminalSessionId];
    if (!command || isTerminalRunning) return;
    void handleTerminalRun(command);
  }, [activeTerminalSessionId, handleTerminalRun, isTerminalRunning, lastTerminalCommands]);

  const handleTerminalKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); handleTerminalRun(); }
    else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = Math.min(cmdHistoryIdx + 1, cmdHistory.length - 1);
      setCmdHistoryIdx(idx);
      if (cmdHistory[idx]) setTerminalInput(cmdHistory[idx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const idx = Math.max(cmdHistoryIdx - 1, -1);
      setCmdHistoryIdx(idx);
      setTerminalInput(idx === -1 ? '' : (cmdHistory[idx] ?? ''));
    }
  };

  const clearTerminalHistory = useCallback(() => {
    const next = makeDefaultTerminalHistory();
    setLastTerminalDurationMs(null);
    setTerminalHistory(next);
    persistTerminalEntries(next);
  }, [makeDefaultTerminalHistory, persistTerminalEntries]);

  const copyTerminalTranscript = useCallback(async () => {
    const text = terminalHistory.map(entry => entry.text).join('\n');
    await navigator.clipboard.writeText(text);
  }, [terminalHistory]);

  const createTerminalSession = useCallback(() => {
    const id = makeId('terminal');
    setTerminalSessions(prev => {
      const nextNumber = prev.length + 1;
      return [...prev, { id, name: `Terminal ${nextNumber}` }].slice(0, 6);
    });
    setActiveTerminalSessionId(id);
    setTerminalTab('terminal');
    setLastTerminalDurationMs(null);
    setTerminalInput('');
  }, []);

  const closeTerminalSession = useCallback((id: string) => {
    if (terminalSessions.length <= 1 || terminalRunningSessionId === id) return;
    setTerminalSessions(prev => {
      const next = prev.filter(session => session.id !== id);
      if (id === activeTerminalSessionId && next.length > 0) {
        setActiveTerminalSessionId(next[0].id);
      }
      return next.length > 0 ? next : prev;
    });
    try {
      localStorage.removeItem(`ide_terminal_history:${workspacePath || 'no-workspace'}:${id}`);
    } catch {
      // Convenience cleanup only.
    }
  }, [activeTerminalSessionId, terminalRunningSessionId, terminalSessions.length, workspacePath]);

  const resolveAgentPromptReferences = useCallback(async (rawPrompt: string): Promise<string> => {
    const wp = workspacePathRef.current;
    if (!wp || !/@(?:file|folder|selection|diagnostics|problems|changed-files|git-diff|symbol)\b/i.test(rawPrompt)) {
      return rawPrompt;
    }
    const cleanRef = (value: string) => value.trim().replace(/^["'`]+|["'`]+$/g, '');
    const blocks: string[] = [];
    const fileRefs = Array.from(rawPrompt.matchAll(/@file(?:\(([^)]+)\)|:([^\s,;]+))/gi))
      .map(match => cleanRef(match[1] || match[2] || ''))
      .filter(Boolean);
    for (const ref of Array.from(new Set(fileRefs)).slice(0, 8)) {
      try {
        const content = await invoke<string>('read_file_content', { workspacePath: wp, targetPath: ref });
        blocks.push(`@file(${ref})\n\`\`\`\n${content.slice(0, 20000)}${content.length > 20000 ? '\n[truncated]' : ''}\n\`\`\``);
      } catch (error) {
        blocks.push(`@file(${ref}) could not be read: ${String(error)}`);
      }
    }
    if (/@folder(?:\(([^)]+)\)|:([^\s,;]+))?/i.test(rawPrompt)) {
      try {
        const tree = await invoke<string>('list_workspace_tree', { workspacePath: wp });
        blocks.push(`@folder tree summary\n\`\`\`\n${tree.slice(0, 20000)}${tree.length > 20000 ? '\n[truncated]' : ''}\n\`\`\``);
      } catch (error) {
        blocks.push(`@folder tree summary could not be read: ${String(error)}`);
      }
    }
    if (/@selection\b/i.test(rawPrompt)) {
      blocks.push(selectedText.trim()
        ? `@selection\n\`\`\`\n${selectedText.trim().slice(0, 12000)}\n\`\`\``
        : '@selection requested but no Monaco selection is active.');
    }
    if (/@(?:diagnostics|problems)\b/i.test(rawPrompt)) {
      const diagnostics = monacoDiagnostics.slice(0, 80).map(diag =>
        `${diag.severity.toUpperCase()} ${activeFile?.name || 'active file'}:${diag.line}:${diag.column} ${diag.source || 'Monaco'} - ${diag.message}`,
      );
      blocks.push(diagnostics.length > 0
        ? `@diagnostics\n${diagnostics.join('\n')}`
        : '@diagnostics requested but the active file has no Monaco diagnostics.');
    }
    if (/@(?:changed-files|git-diff)\b/i.test(rawPrompt)) {
      const changed = gitStatusSnapshot?.changed_files?.slice(0, 120).map(file =>
        `${file.bucket}: ${file.path} (${file.index_status}${file.worktree_status})`,
      ) ?? [];
      blocks.push(changed.length > 0
        ? `@changed-files\n${changed.join('\n')}`
        : '@changed-files requested but no Git changes are currently known. Refresh Git in Tools if this looks stale.');
    }
    if (/@symbol\b/i.test(rawPrompt)) {
      if (activeFile && fileContent) {
        const lines = fileContent.split(/\r?\n/);
        const lineText = lines[Math.max(0, cursorLine - 1)] || '';
        const left = lineText.slice(0, Math.max(0, cursorCol - 1));
        const right = lineText.slice(Math.max(0, cursorCol - 1));
        const leftMatch = left.match(/[A-Za-z_$][\w$]*$/)?.[0] || '';
        const rightMatch = right.match(/^[\w$]+/)?.[0] || '';
        const symbol = `${leftMatch}${rightMatch}` || '(cursor is not on a symbol)';
        const startLine = Math.max(0, cursorLine - 6);
        const excerpt = lines.slice(startLine, cursorLine + 5)
          .map((value, offset) => `${startLine + offset + 1}: ${value}`)
          .join('\n');
        blocks.push(
          `@symbol\nActive file: ${activeFileRelativePath || activeFile.path}\nCursor: ${cursorLine}:${cursorCol}\nSymbol candidate: ${symbol}\nUse find_definition/find_references if LSP data is available.\n\`\`\`\n${excerpt}\n\`\`\``,
        );
      } else {
        blocks.push('@symbol requested but no file is open.');
      }
    }
    if (blocks.length === 0) return rawPrompt;
    return `${rawPrompt}\n\n---\nResolved IDE References\n${blocks.join('\n\n')}`;
  }, [activeFile, activeFileRelativePath, cursorCol, cursorLine, fileContent, gitStatusSnapshot?.changed_files, monacoDiagnostics, selectedText]);

  const handleSendDirective = async () => {
    const text = directiveText.trim();
    if (!text || !workspacePath) return;
    const now = new Date().toISOString().replace('T', ' ').substring(0, 16);
    const line = `[ ] ${now} — ${text}`;
    const sep = workspacePath.includes('/') && !workspacePath.includes('\\') ? '/' : '\\';
    const dirPath = workspacePath + sep + 'DIRECTIVES.md';
    let existing = '';
    try {
      existing = await invoke<string>('read_file_content', { workspacePath, targetPath: dirPath });
    } catch (_e: any) {
      existing = `# Agent Directives\n\nMessages queued while agents are building. Check between each commit and mark \`[x]\` when done.\n`;
    }
    try {
      await invoke('write_file_content', { workspacePath, relativePath: 'DIRECTIVES.md', content: existing.trimEnd() + '\n' + line + '\n' });
    } catch (e) {
      console.error('write_file_content failed:', e);
    }
    setDirectiveText('');
    setDirectivesSent(true);
    setTimeout(() => setDirectivesSent(false), 2500);
    try {
      const entries = await invoke<FileEntry[]>('read_dir', { workspacePath, targetPath: workspacePath });
      setRootEntries(entries);
    } catch {}
  };

  // ── Agent Loop send handler ────────────────────────────────────────────────
  const buildIdeToolReadinessWarningKey = useCallback((readiness: IdeModelToolReadiness) => {
    return `${readiness.model_id}:${agentAllowWrite ? 'write' : 'read'}:${readiness.certification_level}`;
  }, [agentAllowWrite]);

  const handleSendAgentLoop = async (skipLargeContextCheck = false) => {
    if (!promptText.trim()) return;
    if (!workspacePath) { setSendError('Open a workspace folder first.'); return; }
    if (activeIdeModelIds.length === 0) { setSendError('Select at least one model in the model bar.'); return; }
    if (!(await ensureSelectedLocalModelsReady())) return;
    const chatOnlyModelIds = new Set(readChatOnlyModelIds());
    let readinessById: Record<string, IdeModelToolReadiness> = {};
    if (!agentRunning) {
      try {
        const readinessEntries = await Promise.all(activeIdeModelIds.map(async id => {
          const readiness = selectedIdeReadiness[id]
            ?? await invoke<IdeModelToolReadiness>('get_ide_model_tool_readiness', { modelId: id });
          return [id, readiness] as const;
        }));
        readinessById = Object.fromEntries(readinessEntries);
        setSelectedIdeReadiness(prev => ({ ...prev, ...readinessById }));
      } catch (e: any) {
        setSendError(`Could not verify IDE tool readiness for the selected models: ${String(e)}`);
        return;
      }
    }

    const modelId = agentRunning
      ? activeIdeModelIds[0]
      : pickPrimaryToolAgentId(activeIdeModelIds, readinessById, allModels, chatOnlyModelIds);
    if (!modelId) {
      const fallbackId = activeIdeModelIds[0];
      const fallbackModel = allModels.find(m => m.id === fallbackId);
      const fallbackLabel = fallbackModel?.model_name || fallbackModel?.display_name || fallbackId;
      const fallbackReadiness = fallbackId ? readinessById[fallbackId] : null;
      if (fallbackReadiness) {
        setIdeToolReadinessWarning(fallbackReadiness);
      }
      if (fallbackId && chatOnlyModelIds.has(fallbackId)) {
        setChatOnlyModelPrompt({
          modelId: fallbackId,
          modelName: fallbackLabel,
          reason: 'marked',
          message: `${fallbackLabel} is marked as Chat Coding only from a previous failed Agent Mode test.`,
        });
      }
      setAgentRunNotice({
        kind: 'error',
        text: 'No selected model can start Agent Mode. Add a tool-capable model or switch to Chat Coding for this team.',
      });
      setSendError('No selected model can start Agent Mode. Add a tool-capable model or switch to Chat Coding for this team.');
      return;
    }
    const agentCompanionModelIds = agentRunning ? [] : activeIdeModelIds.filter(id => id !== modelId);
    const runModel = allModels.find(m => m.id === modelId);
    const runModelName = allModels.find(m => m.id === modelId)?.model_name ?? '';
    const runModelLabel = runModelName || runModel?.display_name || modelId;
    const primaryReadiness = !agentRunning ? readinessById[modelId] : undefined;
    const primaryRoute = !agentRunning
      ? getIdeModelToolRoute(primaryReadiness, runModel, chatOnlyModelIds.has(modelId))
      : null;
    const primaryReadinessAllowsWrite = ideReadinessAllowsWrite(primaryReadiness, runModel);
    const effectiveAgentAllowWrite = agentRunning || !primaryReadiness
      ? agentAllowWrite
      : agentAllowWrite && primaryReadinessAllowsWrite;
    const primaryWriteDowngraded = !agentRunning && agentAllowWrite && primaryReadiness ? !primaryReadinessAllowsWrite : false;

    // ── B1-3: Large context confirmation (> 50K estimated tokens) ─────────
    if (!skipLargeContextCheck && !agentRunning) {
      const totalChars = agentMessages.reduce((sum, m) => sum + m.text.length + (m.toolCalls ?? []).reduce((s, tc) => s + tc.input.length + (tc.result?.length ?? 0), 0), 0) + promptText.length;
      const estTokens = Math.round(totalChars / 4);
      if (estTokens > 50_000) {
        setLargeContextPending(promptText.trim());
        return;
      }
    }

    const userText = promptText.trim();
    if (!agentRunning) {
      const readiness = primaryReadiness;
      if (!readiness) {
        setSendError('Could not verify IDE tool readiness for the primary tool agent.');
        return;
      }
      const warningKey = buildIdeToolReadinessWarningKey(readiness);
      const mustStopForReadiness = !ideReadinessCanAttemptAgent(readiness, runModel);
      if (mustStopForReadiness && ideToolReadinessOverrideRef.current !== warningKey) {
        ideToolReadinessOverrideRef.current = null;
        setIdeToolReadinessWarning(readiness);
        setSendError(null);
        return;
      }
      ideToolReadinessOverrideRef.current = null;
      setIdeToolReadinessWarning(readiness.warning_required ? readiness : null);
    }
    const interruptCheckpointForRun = agentInterruptCheckpoint?.status === 'checkpointed'
      ? agentInterruptCheckpoint
      : null;
    const executionUserText = interruptCheckpointForRun
      ? buildAgentInterruptCorrectionPrompt(userText, interruptCheckpointForRun)
      : userText;
    const agentExecutionText = await resolveAgentPromptReferences(executionUserText);
    if (interruptCheckpointForRun) {
      setAgentInterruptCheckpoint(null);
      agentInterruptPendingRef.current = false;
    }
    setPromptText('');
    setSendError(null);
    setAgentRunNotice(primaryWriteDowngraded
      ? {
          kind: 'done',
          text: `${runModel?.display_name ?? runModelLabel} can use IDE tools but not file writes in this route, so the primary tool agent will run read-only while companions stay in Chat Coding.`,
        }
      : null);
    setChatOnlyModelPrompt(null);

    const startAgentChatCompanions = async () => {
      if (agentCompanionModelIds.length === 0) return;
      const companionSessionId = 'agent_companion_' + crypto.randomUUID();
      const primaryName = runModel?.display_name ?? runModelLabel;
      const companionModels = agentCompanionModelIds
        .map(id => allModels.find(m => m.id === id))
        .filter((m): m is ModelRecord => Boolean(m));
      const companionNames = companionModels.map(m => m.display_name).join(', ');
      const companionPrompt =
        `You are a Chat Coding companion in More AI IDE Agent Mode.\n` +
        `Primary tool agent: ${primaryName}.\n` +
        `Chat Coding companions: ${companionNames || 'none'}.\n\n` +
        `You cannot call IDE tools or directly edit files in this companion run. ` +
        `Review, draft, point out risks, and write concise Coordination Notes so the user can reconcile your output with the primary tool agent. ` +
        `Do not claim you changed files. Avoid [FILE:] blocks unless the user explicitly asked for a draft file.\n\n` +
        `Task:\n${agentExecutionText}`;
      try {
        const [workspaceSysPrompt, challenge, hydratedContextFiles] = await Promise.all([
          buildWorkspaceSystemPrompt(),
          invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
            'issue_antigravity_challenge', { sessionId: companionSessionId }
          ),
          contextFiles.length > 0 ? hydrateContextFilesForSend(contextFiles) : Promise.resolve(null),
        ]);
        const complianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
          acknowledged: true,
          nonce: challenge.nonce,
          antigravity_hash: challenge.antigravity_hash,
          session_id: companionSessionId,
          timestamp: new Date().toISOString(),
        });
        const companionInstanceEntries = agentCompanionModelIds
          .map(id => ({ id, count: ideInstanceCounts[id] ?? 1 }))
          .filter(entry => entry.count > 1);
        const companionModelInstances = companionInstanceEntries.length > 0 ? companionInstanceEntries : null;
        const companionExpandedModelIds = agentCompanionModelIds.flatMap(mid => {
          const count = ideInstanceCounts[mid] ?? 1;
          const base = allModels.find(m => m.id === mid);
          if (count > 1) {
            return Array.from({ length: count }, (_, i) => ({
              effectiveId: `${mid}:${i + 1}`,
              displayName: `${base?.display_name ?? mid} #${i + 1}`,
            }));
          }
          return [{ effectiveId: mid, displayName: base?.display_name ?? mid }];
        });
        const historySnapshot = ideHistoryRef.current.slice(-6);
        ideHistoryRef.current.push({ role: 'user', content: `Agent Mode companion review:\n${agentExecutionText}` });
        ideCurrentResponsesRef.current = new Map();
        activeSessionModelIds.current = companionExpandedModelIds.map(e => e.effectiveId);
        noAutoApplySessionIdsRef.current.add(companionSessionId);
        setIdeMessages(prev => [
          ...prev,
          {
            id: `${companionSessionId}:user`,
            role: 'user',
            content: `Agent Mode companion review:\n${userText}`,
            streaming: false,
          },
          ...companionExpandedModelIds.map(({ effectiveId, displayName }) => ({
            id: `${companionSessionId}:${effectiveId}`,
            role: 'assistant' as const,
            modelId: effectiveId,
            modelName: displayName,
            content: '',
            streaming: true,
          })),
        ]);
        setActiveSessionId(companionSessionId);
        activeSessionIdRef.current = companionSessionId;
        setIsExecuting(true);
        await invoke('execute_prompt', {
          input: {
            prompt: companionPrompt,
            model_ids: agentCompanionModelIds,
            model_instances: companionModelInstances,
            context_files: hydratedContextFiles,
            images: null,
            session_id: companionSessionId,
            compliance_block: complianceBlock,
            history: historySnapshot.length > 0 ? historySnapshot : null,
            conversation_id: ideConversationIdRef.current,
            system_prompt_override: workspaceSysPrompt ?? null,
            per_model_system_prompts: null,
            history_depth_override: companionModels.some(m => m.source_class === 'local_llm') ? 20 : null,
          }
        });
        setAgentRunNotice({
          kind: 'done',
          text: `${primaryName} is the primary ${primaryRoute?.roleLabel ?? 'Tool Agent'}. ${companionNames} ${agentCompanionModelIds.length === 1 ? 'is' : 'are'} running as Chat Coding companion${agentCompanionModelIds.length === 1 ? '' : 's'}.`,
        });
      } catch (e) {
        noAutoApplySessionIdsRef.current.delete(companionSessionId);
        if (activeSessionIdRef.current === companionSessionId) {
          setIsExecuting(false);
          setActiveSessionId(null);
          activeSessionIdRef.current = null;
          activeSessionModelIds.current = [];
        }
        setIdeMessages(prev => prev.map(m =>
          m.id.startsWith(`${companionSessionId}:`)
            ? { ...m, streaming: false, error: `Companion Chat Coding failed: ${String(e)}` }
            : m
        ));
        setAgentRunNotice({
          kind: 'error',
          text: `Companion Chat Coding failed, but the primary tool agent can still run: ${String(e)}`,
        });
      }
    };

    // B2-2: Auto-detect audit/review prompts → enable Plan First for this send only
    // FAIL-04: Do NOT call setPlanFirst(true) — that persists to localStorage and sticks
    // permanently. Instead, use a local flag so planFirst resets after agent:done.
    const PLAN_KEYWORDS = ['audit', 'review', 'analyze', 'analyse', 'scan', 'inspect', 'assess'];
    const autoAuditDetected = PLAN_KEYWORDS.some(kw => userText.toLowerCase().includes(kw));

    // E2-4: Budget auto-scaling — short questions get a smaller budget so they don't burn 500 calls
    const AUDIT_KW = ['audit', 'review', 'analyze', 'analyse', 'scan', 'inspect', 'assess', 'find bugs', 'find issues'];
    const WRITE_KW = ['write', 'implement', 'create', 'add', 'fix', 'refactor', 'modify', 'update'];
    const isAuditPrompt = AUDIT_KW.some(kw => userText.toLowerCase().includes(kw));
    const isWritePrompt = !isAuditPrompt && WRITE_KW.some(kw => userText.toLowerCase().includes(kw));
    const isShortQuery = userText.length < 80 && !isAuditPrompt && !isWritePrompt;
    const scaledBudget = isShortQuery
      ? Math.min(20, agentMaxToolCalls)
      : isWritePrompt
        ? Math.min(50, agentMaxToolCalls)
        : agentMaxToolCalls;

    // B2-1: Determine if this send is a plan run or execution run
    const shouldPlanFirst = (planFirst || autoAuditDetected) && !skipPlanForNextSend.current;
    if (skipPlanForNextSend.current) skipPlanForNextSend.current = false;
    // FAIL-04: Track if planFirst was triggered by auto-detection so it can be reset after done
    if (autoAuditDetected && !planFirst) planFirstWasAutoSet.current = true;

    // ── Mid-run inject path ───────────────────────────────────────────────
    // If a loop is already running, inject the message instead of starting a new loop.
    if (agentRunning) {
      const sessionId = agentSessionIdRef.current;
      if (!sessionId) return;
      // Show it immediately in the UI
      setAgentMessages(prev => [
        ...prev,
        { id: crypto.randomUUID(), role: 'user' as const, text: `💬 ${userText}`, toolCalls: [] },
      ]);
      try {
        await invoke('inject_agent_message', { sessionId, message: agentExecutionText });
      } catch (e: any) {
        setSendError(String(e));
      }
      return;
    }

    // ── New run (or continuation) path ────────────────────────────────────
    void startAgentChatCompanions();

    const sessionId = 'agent_' + crypto.randomUUID();
    agentSessionIdRef.current = sessionId;
    setLastAgentSessionId(sessionId);
    agentRunTraceRef.current = [];
    setAgentRunTrace([]);

    const now = Date.now();
    agentLoopStartRef.current = now;
    agentTurnStartRef.current = now;
    setAgentElapsedSecs(0);
    setAgentTurnSecs(0);
    setAgentTurnCount(0);
    setAgentTotalIn(0);
    setAgentTotalOut(0);
    setAgentLastTtftMs(null);
    setAgentLastTurnMs(null);
    setAgentProviderContextTokens(null);
    setAgentToolCallCount(0);
    setAgentNoteCount(0);
    setAgentCurrentPhase('');
    setPlanAwaitingApproval(false);
    setAgentRunning(true);
    agentToolNamesByCallIdRef.current.clear();
    agentSuccessfulToolCallCountRef.current = 0;
    agentSuccessfulWriteCountRef.current = 0;

    // Add a visual run-separator if continuing a prior session
    const shouldUseAgentContinuation = agentContinuationRef.current !== null && isExplicitAgentContinuationPrompt(userText);
    const isContinuation = shouldUseAgentContinuation || agentContinuationRef.current !== null;
    appendAgentRunTrace({
      sessionId,
      kind: 'run_start',
      elapsedMs: 0,
      label: shouldUseAgentContinuation ? 'Fresh IDE jobs continuation' : 'Fresh IDE jobs',
      detail: userText,
    });
    const asstMsgId = crypto.randomUUID();
    setAgentMessages(prev => [
      ...prev,
      ...(isContinuation && prev.length > 0
        ? [{ id: crypto.randomUUID(), role: 'user' as const, text: '─── continuing ───', toolCalls: [] }]
        : []),
      { id: crypto.randomUUID(), role: 'user' as const, text: userText, toolCalls: [] },
      {
        id: asstMsgId,
        role: 'assistant' as const,
        text: '',
        modelId,
        modelName: runModel?.display_name ?? runModelName ?? modelId,
        agentRole: agentCompanionModelIds.length > 0
          ? `Primary ${primaryRoute?.roleLabel ?? 'Tool Agent'}`
          : (primaryRoute?.roleLabel ?? 'Tool Agent'),
        toolCalls: [],
      },
    ]);

    // B1-1: Capture model name for cost calculation
    setAgentModelName(runModelName);
    // Parse continuation snapshot if available
    let continuationMessages: any[] | null = null;
    if (agentContinuationRef.current) {
      try { continuationMessages = JSON.parse(agentContinuationRef.current); } catch {}
    }
    // Legacy history fallback (used when no snapshot is available)
    const history = agentMessages.slice(-20).map(m => ({ role: m.role as 'user' | 'assistant', content: m.text }));

    // Clear Sprint 8 banners on each new run
    setBacktrackBanner(null);
    setDivergenceBanner(null);
    setSaturationLevel('normal');
    setContextPrunedCount(0);
    promptRewriteCountRef.current = 0;

    // Subscribe to events BEFORE invoke so no events are missed
    let cleanup: () => void = () => {};
    let assistantTextForRun = '';
    const buildAgentPlainTextFileWrites = (): ParsedFileWrite[] => {
      const assistantText = assistantTextForRun || agentMessagesRef.current.find(m => m.id === asstMsgId)?.text || '';
      if (!assistantText.trim()) return [];
      const activeRelative = activeFile
        ? activeFile.path.replace(/\\/g, '/').replace((workspacePathRef.current ?? '').replace(/\\/g, '/') + '/', '')
        : undefined;
      const requestedPath = inferRequestedFilePathFromText(userText) ?? inferRequestedFilePathFromText(assistantText);
      let parsed = applyRequestedPathToInferredWrites(parseFileWrites(assistantText, activeRelative), requestedPath);
      if (parsed.length === 0 && requestedPath) {
        const bareHtml = assistantText.match(/<!doctype html[\s\S]*?<\/html>/i)
          ?? assistantText.match(/<html[\s\S]*?<\/html>/i);
        if (bareHtml?.[0]) {
          parsed = [{ path: requestedPath, content: bareHtml[0].trim(), inferred: true }];
        }
      }
      const wp = workspacePathRef.current ?? workspacePath;
      return parsed.map(fw => {
        if (!wp) return { ...fw, applied: false };
        try {
          return {
            ...fw,
            path: normalizeWorkspaceRelativeFilePath(fw.path, wp),
            applied: false,
            applyError: undefined,
          };
        } catch (e) {
          return {
            ...fw,
            applied: false,
            applyError: e instanceof Error ? e.message : String(e),
          };
        }
      });
    };
    const [onText, onCall, onResult, onDone, onError, onStats, onSnapshot, onInjected, onBacktrack, onDivergence, onRetro, onWriteConfirm, onThinking, onCmdApproval, onContextPruned] = await Promise.all([
      listen<{ session_id: string; text: string; model_id?: string; model_name?: string }>('agent:text_chunk', ev => {
        if (ev.payload.session_id !== sessionId) return;
        const eventModelName = ev.payload.model_name || runModel?.display_name || runModelName || agentModelName || modelId;
        assistantTextForRun += ev.payload.text;
        // 2-A: Accumulate text for intent narration (last sentence before a tool call)
        lastTextBeforeToolRef.current += ev.payload.text;
        setAgentMessages(prev => prev.map(m =>
          m.id === asstMsgId ? { ...m, modelId: m.modelId || ev.payload.model_id || modelId, modelName: m.modelName || eventModelName, text: m.text + ev.payload.text } : m
        ));
      }),
      listen<{ session_id: string; call_id: string; tool_name: string; tool_input_json: string; model_id?: string; model_name?: string }>('agent:tool_call', ev => {
        if (ev.payload.session_id !== sessionId) return;
        const eventModelName = ev.payload.model_name || runModel?.display_name || runModelName || agentModelName || modelId;
        agentToolNamesByCallIdRef.current.set(ev.payload.call_id, ev.payload.tool_name);
        setAgentToolCallCount(n => n + 1);
        if (ev.payload.tool_name === 'agent_note') setAgentNoteCount(n => n + 1);
        // 2-A: Capture intent — last sentence of text before this tool call
        const accumulated = lastTextBeforeToolRef.current.trim();
        if (accumulated) {
          // Extract the last sentence (up to 200 chars) as the intent
          const sentences = accumulated.split(/(?<=[.!?])\s+/);
          const intent = sentences[sentences.length - 1]?.trim().slice(0, 200) ?? '';
          if (intent) setLastIntentText(intent);
          lastTextBeforeToolRef.current = ''; // reset for next tool
        }
        // B3-2: Update current phase from the latest tool call
        setAgentCurrentPhase(toolNameToPhase(ev.payload.tool_name));
        // B5-1: Update plain-English action description
        setAgentLastAction(toolCallToAction(ev.payload.tool_name, ev.payload.tool_input_json));
        appendAgentRunTrace({
          sessionId,
          kind: 'tool_call',
          modelName: eventModelName,
          elapsedMs: Date.now() - agentLoopStartRef.current,
          label: ev.payload.tool_name,
          detail: ev.payload.tool_input_json,
        });
        setAgentMessages(prev => prev.map(m =>
          m.id === asstMsgId ? {
            ...m,
            modelId: m.modelId || ev.payload.model_id || modelId,
            modelName: m.modelName || eventModelName,
            toolCalls: [...(m.toolCalls ?? []), {
              call_id: ev.payload.call_id,
              tool_name: ev.payload.tool_name,
              modelId: ev.payload.model_id || modelId,
              modelName: eventModelName,
              input: ev.payload.tool_input_json,
              expanded: false,
            }],
          } : m
        ));
      }),
      listen<{ session_id: string; call_id: string; result_preview: string; truncated: boolean; is_error: boolean; model_id?: string; model_name?: string }>('agent:tool_result', ev => {
        if (ev.payload.session_id !== sessionId) return;
        const eventModelName = ev.payload.model_name || runModel?.display_name || runModelName || agentModelName || modelId;
        const toolName = agentToolNamesByCallIdRef.current.get(ev.payload.call_id);
        setAgentMessages(prev => prev.map(m =>
          m.id === asstMsgId ? {
            ...m,
            modelId: m.modelId || ev.payload.model_id || modelId,
            modelName: m.modelName || eventModelName,
            toolCalls: (m.toolCalls ?? []).map(tc =>
              tc.call_id === ev.payload.call_id
                ? { ...tc, modelId: tc.modelId || ev.payload.model_id || modelId, modelName: tc.modelName || eventModelName, result: ev.payload.result_preview, is_error: ev.payload.is_error, truncated: ev.payload.truncated }
                : tc
            ),
          } : m
        ));
        if (!ev.payload.is_error) {
          agentSuccessfulToolCallCountRef.current += 1;
          if (toolName === 'write_file') {
            agentSuccessfulWriteCountRef.current += 1;
          }
        }
        if (!ev.payload.is_error && toolName === 'write_file') {
          void refreshWorkspaceTree('agent write_file');
        }
        appendAgentRunTrace({
          sessionId,
          kind: 'tool_result',
          modelName: eventModelName,
          elapsedMs: Date.now() - agentLoopStartRef.current,
          label: toolName ?? ev.payload.call_id,
          detail: ev.payload.result_preview,
        });
      }),
      listen<{ session_id: string; tool_calls_made: number; turns_made: number; total_input_tokens: number; total_output_tokens: number; model_id?: string; model_name?: string }>('agent:done', ev => {
        if (ev.payload.session_id !== sessionId) return;
        const eventModelName = ev.payload.model_name || runModel?.display_name || runModelName || agentModelName || modelId;
        if (agentInterruptPendingRef.current) {
          markAgentInterruptCheckpoint(sessionId);
          cleanup();
          return;
        }
        setAgentRunning(false);
        setAgentLastAction(''); // B5-1: clear action description on completion
        lastTextBeforeToolRef.current = '';
        setLastIntentText('');
        // FAIL-04: Auto-reset planFirst if it was auto-detected (not user-toggled)
        if (planFirstWasAutoSet.current) { setPlanFirst(false); planFirstWasAutoSet.current = false; }
        // B1-2: Accumulate session cost from this run
        const pricing = catalogPricing[runModelName];
        if (pricing && ev.payload.total_input_tokens > 0) {
          const runCost = (ev.payload.total_input_tokens / 1_000_000) * pricing.in
                        + (ev.payload.total_output_tokens / 1_000_000) * pricing.out;
          setSessionTotalCost(prev => prev + runCost);
        }
        {
          const completedToolCalls = agentMessagesRef.current.flatMap(m => m.toolCalls ?? []);
          const editCount = completedToolCalls.filter(tc => tc.tool_name === 'write_file' && !tc.is_error).length;
          const plainTextFallbackWrites = ev.payload.tool_calls_made === 0 ? buildAgentPlainTextFileWrites() : [];
          const validPlainTextFallbackWrites = plainTextFallbackWrites.filter(fw => !fw.applyError);
          recordModelCompetency(runModelName || agentModelName || modelId, {
            toolCalls: ev.payload.tool_calls_made,
            edits: editCount + validPlainTextFallbackWrites.length,
            error: false,
            stoppedEarly: ev.payload.tool_calls_made === 0 && effectiveAgentAllowWrite && validPlainTextFallbackWrites.length === 0,
          });
          if (plainTextFallbackWrites.length > 0) {
            setAgentMessages(prev => prev.map(m =>
              m.id === asstMsgId ? { ...m, fileWrites: plainTextFallbackWrites } : m
            ));
            const fileText = plainTextFallbackWrites.length === 1 ? '1 file' : `${plainTextFallbackWrites.length} files`;
            if (effectiveAgentAllowWrite && !agentPerFileConfirm && workspacePath) {
              setAgentRunNotice({
                kind: 'done',
                text: `Agent returned ${fileText} as text instead of calling write_file. More AI is saving it now.`,
              });
              void (async () => {
                const updated = [...plainTextFallbackWrites];
                let successCount = 0;
                for (let i = 0; i < updated.length; i += 1) {
                  const fw = updated[i];
                  if (fw.applyError) continue;
                  try {
                    await invoke('write_file_content', { workspacePath, relativePath: fw.path, content: fw.content });
                    updated[i] = { ...fw, applied: true, applyError: undefined };
                    successCount += 1;
                  } catch (e) {
                    const message = e instanceof Error ? e.message : String(e);
                    updated[i] = { ...fw, applied: false, applyError: message };
                  }
                }
                setAgentMessages(prev => prev.map(m =>
                  m.id === asstMsgId ? { ...m, fileWrites: updated } : m
                ));
                if (successCount > 0) {
                  await refreshWorkspaceTree('agent plain-text file fallback');
                }
                const failed = updated.find(fw => fw.applyError && !fw.applied);
                if (failed) {
                  setSendError(`Agent text fallback could not write ${failed.path}: ${failed.applyError}`);
                }
                setAgentRunNotice({
                  kind: successCount > 0 ? 'done' : 'error',
                  text: successCount > 0
                    ? `Agent returned code without tool calls, so More AI saved ${successCount === 1 ? '1 file' : `${successCount} files`} from the response.`
                    : `Agent returned file content without tool calls, but More AI could not save it. Review the queued file below.`,
                });
              })();
            } else {
              setAgentRunNotice({
                kind: 'done',
                text: effectiveAgentAllowWrite
                  ? `Agent returned ${fileText} as text instead of calling write_file. Confirm writes is on, so it is queued for review below.`
                  : `Agent returned ${fileText} as text instead of calling write_file. Write files is off, so it is queued for review below.`,
              });
            }
          } else {
            setAgentRunNotice({ kind: 'done', text: `Agent finished: ${ev.payload.tool_calls_made} tool calls across ${ev.payload.turns_made} turns.` });
          }
          if (shouldPlanFirst && ev.payload.tool_calls_made === 0 && plainTextFallbackWrites.length === 0) {
            setPlanAwaitingApproval(true);
          }
        }
        // B2-1: If this was a plan-first run with no tool calls → show Proceed/Edit buttons
        setSendError(null);
        setChatOnlyModelPrompt(null);
        // 1-B: Refresh sync history after session ends
        if (workspacePath) {
          void refreshWorkspaceTree('agent done');
          invoke<SyncHistoryEntry[]>('get_sync_history', { workspacePath, limit: 10 })
            .then(entries => {
              setSyncHistory(entries);
              if (entries.length > 0) {
                setLastSyncScore(entries[0].sync_score);
                setLastMomentumScore(entries[0].momentum_score);
                if (entries[0].audit_quality > 0) setLastAuditQuality(entries[0].audit_quality);
              }
            }).catch(() => {});
        }
        // 1-E: Auto-run retrospective after a meaningful session (> 3 tool calls)
        if (ev.payload.tool_calls_made > 3 && !retroRunning && workspacePath && modelId) {
          const findings = agentMessages
            .flatMap(m => m.toolCalls ?? [])
            .filter(tc => tc.tool_name === 'agent_note')
            .map(tc => { try { return JSON.parse(tc.input || '{}').note ?? ''; } catch { return ''; } })
            .filter(Boolean);
          setRetroRunning(true);
          invoke<string>('run_session_retrospective', {
            workspacePath,
            sessionId: ev.payload.session_id,
            task: promptText || '(no prompt)',
            toolCount: ev.payload.tool_calls_made,
            turnCount: ev.payload.turns_made,
            keyFindings: findings,
            modelId,
          }).catch(() => setRetroRunning(false));
        }
        // 3-E: Mark first agent run complete (dismiss tooltip overlay)
        if (!firstAgentDoneRef.current) {
          firstAgentDoneRef.current = true;
          setTooltipStep(0);
          localStorage.setItem('ide_first_agent_complete', 'true');
        }
        appendAgentRunTrace({
          sessionId,
          kind: 'done',
          modelName: eventModelName,
          elapsedMs: Date.now() - agentLoopStartRef.current,
          label: `${ev.payload.tool_calls_made} tool calls`,
          detail: `${ev.payload.turns_made} turns, ${ev.payload.total_input_tokens} in, ${ev.payload.total_output_tokens} out`,
        });
        void persistAgentRunTrace(sessionId);
        cleanup();
      }),
      listen<{ session_id: string; message: string; model_id?: string; model_name?: string }>('agent:error', ev => {
        if (ev.payload.session_id !== sessionId) return;
        const eventModelName = ev.payload.model_name || runModel?.display_name || runModelName || agentModelName || modelId;
        if (agentInterruptPendingRef.current || isAgentInterruptStopError(ev.payload.message)) {
          markAgentInterruptCheckpoint(sessionId);
          cleanup();
          return;
        }
        const parsedAgentError = parseTrierError(ev.payload.message);
        const messageProgress = summarizeAgentToolProgress(agentMessagesRef.current);
        const progress = {
          toolCalls: Math.max(messageProgress.toolCalls, agentToolCallCountRef.current),
          successfulToolCalls: Math.max(messageProgress.successfulToolCalls, agentSuccessfulToolCallCountRef.current),
          successfulWrites: Math.max(messageProgress.successfulWrites, agentSuccessfulWriteCountRef.current),
        };
        setAgentRunning(false);
        if (progress.successfulToolCalls > 0) {
          const writeText = progress.successfulWrites === 1
            ? '1 file'
            : `${progress.successfulWrites} files`;
          const toolText = progress.successfulToolCalls === 1
            ? '1 tool call'
            : `${progress.successfulToolCalls} tool calls`;
          setSendError(null);
          setAgentRunNotice({
            kind: 'done',
            text: progress.successfulWrites > 0
              ? `Agent wrote ${writeText}, then hit a recoverable model response issue. The workspace was refreshed. Detail: ${parsedAgentError.message}`
              : `Agent completed ${toolText}, then hit a recoverable model response issue. Detail: ${parsedAgentError.message}`,
          });
          setChatOnlyModelPrompt(null);
        } else {
          setSendError(ev.payload.message);
          setAgentRunNotice({ kind: 'error', text: `Agent failed: ${parsedAgentError.message}` });
          setChatOnlyModelPrompt({
            modelId,
            modelName: runModelName || agentModelName || modelId,
            reason: 'failure',
            message: parsedAgentError.message,
          });
        }
        recordModelCompetency(runModelName || agentModelName || modelId, {
          toolCalls: agentToolCallCountRef.current,
          edits: progress.successfulWrites,
          error: progress.successfulToolCalls === 0,
          stoppedEarly: progress.successfulToolCalls === 0,
        });
        void refreshWorkspaceTree(progress.successfulToolCalls > 0 ? 'agent recoverable error' : 'agent error');
        appendAgentRunTrace({
          sessionId,
          kind: 'error',
          modelName: eventModelName,
          elapsedMs: Date.now() - agentLoopStartRef.current,
          label: 'Agent error',
          detail: ev.payload.message,
        });
        void persistAgentRunTrace(sessionId);
        cleanup();
      }),
      listen<{
        session_id: string;
        turn: number;
        input_tokens: number;
        output_tokens: number;
        duration_ms?: number;
        time_to_first_token_ms?: number | null;
        provider_context_tokens?: number | null;
        total_input: number;
        total_output: number;
      }>('agent:turn_stats', ev => {
        if (ev.payload.session_id !== sessionId) return;
        agentTurnStartRef.current = Date.now();   // reset per-turn timer
        setAgentTurnSecs(0);
        setAgentTurnCount(ev.payload.turn);
        setAgentTotalIn(ev.payload.total_input);
        setAgentTotalOut(ev.payload.total_output);
        const turnDurationMs = typeof ev.payload.duration_ms === 'number' && Number.isFinite(ev.payload.duration_ms)
          ? ev.payload.duration_ms
          : null;
        const ttftMs = typeof ev.payload.time_to_first_token_ms === 'number' && Number.isFinite(ev.payload.time_to_first_token_ms)
          ? ev.payload.time_to_first_token_ms
          : null;
        const providerContextTokens = typeof ev.payload.provider_context_tokens === 'number' && Number.isFinite(ev.payload.provider_context_tokens)
          ? ev.payload.provider_context_tokens
          : null;
        setAgentLastTurnMs(turnDurationMs);
        setAgentLastTtftMs(ttftMs);
        setAgentProviderContextTokens(providerContextTokens);
        appendAgentRunTrace({
          sessionId,
          kind: 'turn_stats',
          elapsedMs: Date.now() - agentLoopStartRef.current,
          label: `Turn ${ev.payload.turn}`,
          detail: `${ev.payload.total_input} in, ${ev.payload.total_output} out, ${formatAgentLatencyMs(ttftMs)}, ${formatAgentProviderContext(providerContextTokens)}`,
        });
      }),
      // Store full message array snapshot so the next run can continue seamlessly
      listen<{ session_id: string; messages_json: string }>('agent:messages_snapshot', ev => {
        if (ev.payload.session_id !== sessionId) return;
        agentContinuationRef.current = ev.payload.messages_json;
      }),
      // Mid-run injected message confirmation (already shown in UI from the inject handler)
      listen<{ session_id: string; message: string }>('agent:injected_message', ev => {
        if (ev.payload.session_id !== sessionId) return;
        // The Rust side confirms the inject was spliced in — nothing extra needed
      }),
      // M1-2: Backtrack event — agent re-read a file more than 3 times
      listen<{ session_id: string; file: string; read_count: number }>('workspace:backtrack', ev => {
        if (ev.payload.session_id !== sessionId) return;
        const fname = ev.payload.file.split(/[/\\]/).pop() ?? ev.payload.file;
        setBacktrackBanner(`🔁 ${ev.payload.read_count}× ${fname}`);
        // Auto-clear after 8 seconds
        setTimeout(() => setBacktrackBanner(null), 8000);
      }),
      // N1-2: Divergence event — agent focus diverged from human's active file
      listen<{ session_id: string; human_file: string; agent_files: string[]; turns: number }>('agent:divergence', ev => {
        if (ev.payload.session_id !== sessionId) return;
        const humanFname = ev.payload.human_file.split(/[/\\]/).pop() ?? ev.payload.human_file;
        setDivergenceBanner(`⚡ Focus drift — you have ${humanFname} open`);
        // Auto-clear after 12 seconds
        setTimeout(() => setDivergenceBanner(null), 12000);
      }),
      // J1: Session tool approval request from the agent
      listen<{ session_id: string; request_id: string; name: string; description: string; script: string }>('agent:tool_approval_request', ev => {
        if (ev.payload.session_id !== sessionId) return;
        setToolApprovalRequest(ev.payload);
      }),
      // 1-E: Retrospective ready — update Notes panel
      listen<{ session_id: string; text: string; file_path: string }>('agent:retrospective_ready', ev => {
        setLatestRetrospective({ text: ev.payload.text, file_path: ev.payload.file_path });
        setRetroRunning(false);
      }),
      // 2-D: Per-file write confirmation request from the agent loop
      listen<{ session_id: string; request_id: string; path: string; old_content: string; new_content: string }>('agent:write_confirm', ev => {
        if (ev.payload.session_id !== sessionId) return;
        if (!agentPerFileConfirm) {
          // Auto-approve if toggle is off (shouldn't happen, but safe guard)
          invoke('respond_to_write_confirm', { sessionId: ev.payload.session_id, requestId: ev.payload.request_id, approved: true }).catch(() => {});
          return;
        }
        setWriteConfirmRequest({
          request_id: ev.payload.request_id,
          path: ev.payload.path,
          old_content: ev.payload.old_content,
          new_content: ev.payload.new_content,
        });
      }),
      // FAIL-01: agent:thinking — heartbeat from get_diagnostics and other slow tools
      listen<{ session_id: string; message: string }>('agent:thinking', ev => {
        if (ev.payload.session_id !== sessionId) return;
        setAgentLastAction(ev.payload.message);
      }),
      // ARCH-001: command approval required — show dialog or auto-approve
      listen<{ session_id: string; command: string; reason: string; approval_token: string }>('agent:cmd_approval_required', ev => {
        if (ev.payload.session_id !== sessionId) return;
        const shouldAutoApprove = autoApproveCommandsRef.current || localStorage.getItem('agent_auto_approve_cmds') === 'true';
        if (shouldAutoApprove) {
          setAgentLastAction('Auto-approved command policy prompt.');
          invoke('respond_to_cmd_approval', { token: ev.payload.approval_token, approved: true }).catch(() => {});
          return;
        }
        setCmdApprovalRequest(ev.payload);
      }),
      listen<{ session_id: string; chars_before: number; chars_after: number; turn: number }>('agent:context_pruned', ev => {
        if (ev.payload.session_id !== sessionId) return;
        setContextPrunedCount(n => n + 1);
        setAgentLastAction(`Rolling context: pruned ~${Math.round((ev.payload.chars_before - ev.payload.chars_after) / 1000)}K chars at turn ${ev.payload.turn} to stay within context budget.`);
      }),
    ]);
    cleanup = () => { onText(); onCall(); onResult(); onDone(); onError(); onStats(); onSnapshot(); onInjected(); onBacktrack(); onDivergence(); onRetro(); onWriteConfirm(); onThinking(); onCmdApproval(); onContextPruned(); };
    agentCleanupRef.current = cleanup;

    try {
      // Push initial workspace context before the loop starts (COE ambient awareness)
      if (coeActive) {
        invoke('update_workspace_context', {
          sessionId,
          activeFile: activeFile?.name ?? null,
          activeLine: null,
          webview2Url: null,
        }).catch(() => {});
      }

      // O1-3: Build user_context_hint from current cognitive load level
      const userContextHint = saturationLevel !== 'normal' ? saturationLevel : null;

      // Build the optional read-only audit prompt when the user explicitly chooses Audit.
      const personaHints: Record<string, string> = {
        auditor: '[MODE: Audit] You are in read-only IDE audit mode. Prioritize security bugs and correctness issues. Call diagnostics and diff tools early. Do not write files. Produce a structured report with Critical, Warnings, and Suggestions sections.',
      };
      const personaPrefix = agentPersona !== 'none' ? (personaHints[agentPersona] ?? null) : null;

      // Q1-4: Evidence-weighted trust injection — build from historical domain profile for the
      // primary model in this session (the model_id resolved above).
      let domainTrustHint: string | null = null;
      {
        const primaryModel = allModels.find(m => m.id === modelId);
        if (primaryModel) {
          const profile = domainProfiles[primaryModel.model_name];
          if (profile && profile.total_runs >= 5) {
            const pct = Math.round(profile.success_rate * 100);
            domainTrustHint =
              `[Trust profile for this session domain (${workspaceDomain}): ` +
              `${pct}% success rate across ${profile.total_runs} sessions — ` +
              `${pct >= 85 ? 'lean on your experience here' : pct >= 65 ? 'proceed carefully in this domain' : 'be especially thorough — past accuracy is lower here'}]`;
          }
        }
      }

      // 4-C-1: Prepend persona instructions to the system prompt when active
      // 4-D: Append hover context when enabled and populated
      let effectiveSystemPrompt: string | null = personaPrefix;
      if (hoverContextEnabled && hoverContext) {
        const hoverNote = `[User hover context: ${hoverContext}]`;
        effectiveSystemPrompt = effectiveSystemPrompt
          ? `${effectiveSystemPrompt}\n\n${hoverNote}`
          : hoverNote;
      }
      if (projectMemoryText.trim()) {
        const memoryNote = `[Project memory loaded for this workspace. Use it to resume safely after reload, but verify before acting.]\n${projectMemoryText.trim().slice(0, 2400)}`;
        effectiveSystemPrompt = effectiveSystemPrompt
          ? `${effectiveSystemPrompt}\n\n${memoryNote}`
          : memoryNote;
      }
      if (agentCompanionModelIds.length > 0) {
        const companionNames = agentCompanionModelIds
          .map(id => allModels.find(m => m.id === id)?.display_name ?? id)
          .join(', ');
        const companionNote =
          `[Team routing: You are the primary IDE tool agent. Chat Coding companion${agentCompanionModelIds.length === 1 ? '' : 's'} (${companionNames}) ` +
          `are reviewing the same task in parallel without tool access. Keep your changes grounded, summarize what you changed, and leave enough detail for the user to reconcile companion notes.]`;
        effectiveSystemPrompt = effectiveSystemPrompt
          ? `${effectiveSystemPrompt}\n\n${companionNote}`
          : companionNote;
      }
      const recentVisualEvidence = visualEvidenceItems.slice(-3);
      if (recentVisualEvidence.length > 0) {
        const evidenceNote = [
          '[Visual evidence available: cite screenshot paths before marking UI work complete.]',
          ...recentVisualEvidence.map(item => {
            const labels = item.labels.length > 0 ? ` labels=${item.labels.join(', ')}` : '';
            return `- ${basename(item.path)} path=${item.path} viewport=${item.viewport} route=${item.route}${labels}`;
          }),
        ].join('\n');
        effectiveSystemPrompt = effectiveSystemPrompt
          ? `${effectiveSystemPrompt}\n\n${evidenceNote}`
          : evidenceNote;
      }

      await invoke('execute_agent_loop', {
        input: {
          workspace_path:        workspacePath,
          prompt:                agentExecutionText,
          model_id:              modelId,
          session_id:            sessionId,
          system_prompt:         effectiveSystemPrompt,
          history:               continuationMessages ? null : history,
          continuation_messages: continuationMessages,
          allow_write:           effectiveAgentAllowWrite,
          allow_terminal:        agentAllowTerminal,
          auto_approve_commands: autoApproveCommandsRef.current || autoApproveCommands,
          max_tool_calls:        scaledBudget,
          coe_active:            coeActive,
          plan_first:            shouldPlanFirst,
          user_context_hint:     userContextHint,
          domain_trust_hint:     domainTrustHint,
          per_file_confirm:      effectiveAgentAllowWrite && agentPerFileConfirm,
        },
      });
    } catch (e: any) {
      if (agentInterruptPendingRef.current || isAgentInterruptStopError(String(e))) {
        markAgentInterruptCheckpoint(sessionId);
        cleanup();
        return;
      }
      setSendError(String(e));
      setAgentRunning(false);
      cleanup();
    }
  };

  /** B2-1: Proceed after a plan-first response — auto-sends the execution prompt. */
  const handlePlanProceed = () => {
    setPlanAwaitingApproval(false);
    skipPlanForNextSend.current = true;
    // FAIL-16: Also persist to sessionStorage so the skip survives a component remount
    try { sessionStorage.setItem('ide_skip_plan_once', '1'); } catch {}
    setPromptText('✅ Proceed. Execute the plan exactly as described.');
    autoSubmitAgentRef.current = true;
  };

  /** B2-1: Edit Plan — dismisses approval bar, lets user modify the plan in the textarea. */
  const handlePlanEdit = () => {
    setPlanAwaitingApproval(false);
    setPromptText('Modify the plan as follows: ');
  };

  /** Send the current plan to Conductor — saves as ORCHESTRATOR_INTAKE.md outside workspace */
  const handleSendPlanToConductor = async () => {
    const planText = [...agentMessages].reverse().find(m => m.role === 'assistant')?.text ?? '';
    if (!planText) return;
    // Store conductor files in %APPDATA%/more-ai-by-trier-os/conductor/ (outside workspace)
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `ORCHESTRATOR_INTAKE_${ts}.md`;
    try {
      // Get app data dir via Tauri path API
      const { appDataDir } = await import('@tauri-apps/api/path');
      const dir = await appDataDir();
      const filePath = `${dir}conductor/${fileName}`.replace(/\\/g, '/');
      const content = `# Orchestrator Intake\n**Created:** ${new Date().toLocaleString()}\n\n---\n\n${planText}`;
      await invoke('write_conductor_file', { targetPath: filePath, content });
      setConductorFiles(prev => prev.some(f => f.path === filePath) ? prev : [...prev, { name: fileName, path: filePath }]);
      setPlanAwaitingApproval(false);
      // Switch to Conductor mode if not already there
      if (ideMode !== 'conductor') setIdeMode('conductor');
    } catch (e: any) {
      alert('Failed to save plan to Conductor: ' + String(e));
    }
  };

  /** Stop the running agent loop — saves a snapshot so the next send continues. */
  const setCurrentAgentInterruptCheckpoint = useCallback((checkpoint: CoeAgentInterruptCheckpoint | null) => {
    agentInterruptCheckpointRef.current = checkpoint;
    setAgentInterruptCheckpoint(checkpoint);
  }, []);

  const buildCurrentAgentInterruptCheckpoint = useCallback((
    sessionId: string,
    detail?: Partial<CoeAgentInterruptDetail>,
    status: CoeAgentInterruptCheckpoint['status'] = 'cancellation_requested',
  ): CoeAgentInterruptCheckpoint => ({
    sessionId,
    target: detail?.target ?? 'ide-agent',
    requestedAt: detail?.requestedAt ?? new Date().toISOString(),
    source: detail?.source ?? 'ide-agent-toolbar',
    reason: detail?.reason ?? 'User requested Stop / Change Direction for the IDE coding agent.',
    status,
    correctionPrompt: detail?.correctionPrompt ?? 'Stopped. What would you like to change?',
    partialMessageCount: agentMessagesRef.current.length,
    partialToolCallCount: agentToolCallCountRef.current,
    currentPhase: detail?.currentPhase ?? agentCurrentPhaseRef.current ?? null,
    lastAction: detail?.lastAction ?? agentLastActionRef.current ?? null,
  }), []);

  const markAgentInterruptCheckpoint = useCallback((sessionId: string) => {
    if (!sessionId) return;
    if (agentInterruptedSessionsRef.current.has(sessionId)) return;
    agentInterruptedSessionsRef.current.add(sessionId);

    const previous = agentInterruptCheckpointRef.current?.sessionId === sessionId
      ? agentInterruptCheckpointRef.current
      : buildCurrentAgentInterruptCheckpoint(sessionId);
    const checkpoint: CoeAgentInterruptCheckpoint = {
      ...previous,
      status: 'checkpointed',
      checkpointedAt: new Date().toISOString(),
      partialMessageCount: Math.max(previous.partialMessageCount, agentMessagesRef.current.length),
      partialToolCallCount: Math.max(previous.partialToolCallCount, agentToolCallCountRef.current),
      currentPhase: previous.currentPhase || agentCurrentPhaseRef.current || null,
      lastAction: previous.lastAction || agentLastActionRef.current || null,
    };

    agentInterruptPendingRef.current = false;
    setAgentRunning(false);
    setAgentLastAction('');
    setAgentCurrentPhase('');
    setSendError(null);
    setCurrentAgentInterruptCheckpoint(checkpoint);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(COE_AGENT_INTERRUPT_CHECKPOINT_EVENT, { detail: checkpoint }));
    }
    setAgentMessages(prev => {
      const messageId = `interrupt-checkpoint-${sessionId}`;
      if (prev.some(msg => msg.id === messageId)) return prev;
      return [
        ...prev,
        {
          id: messageId,
          role: 'assistant' as const,
          text: buildAgentInterruptCheckpointMessage(checkpoint),
          toolCalls: [],
        },
      ];
    });
    setTimeout(() => promptTextareaRef.current?.focus(), 0);
  }, [buildCurrentAgentInterruptCheckpoint, setCurrentAgentInterruptCheckpoint]);

  const handleStopAgent = useCallback(async (
    source = 'ide-agent-toolbar',
    reason = 'User requested Stop / Change Direction for the IDE coding agent.',
  ) => {
    const sessionId = agentSessionIdRef.current;
    if (!sessionId) return;
    if (agentInterruptPendingRef.current) return;

    agentInterruptPendingRef.current = true;
    const detail = requestCoeAgentInterrupt({
      source,
      target: 'ide-agent',
      reason,
      sessionId,
      currentPhase: agentCurrentPhaseRef.current || null,
      lastAction: agentLastActionRef.current || null,
      nextCheckpointOnly: true,
    });
    const checkpoint = buildCurrentAgentInterruptCheckpoint(sessionId, detail, 'cancellation_requested');
    setCurrentAgentInterruptCheckpoint(checkpoint);
    setSendError(null);
    setAgentLastAction('Cancellation requested; stopping at the next safe checkpoint...');
    try {
      await invoke('cancel_agent_loop', { sessionId });
    } catch (_e: any) {
      // Some tool chains can only stop at explicit checkpoints.
      agentInterruptPendingRef.current = false;
      const unsupportedCheckpoint: CoeAgentInterruptCheckpoint = {
        ...checkpoint,
        status: 'unsupported_next_checkpoint',
      };
      setCurrentAgentInterruptCheckpoint(unsupportedCheckpoint);
      setAgentLastAction('This action will stop at the next safe checkpoint.');
    }
  }, [buildCurrentAgentInterruptCheckpoint, setCurrentAgentInterruptCheckpoint]);

  useEffect(() => {
    if (!agentRunning) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const wantsInterrupt = event.key === 'Escape' || (event.ctrlKey && (event.key === '.' || event.code === 'Period'));
      if (!wantsInterrupt) return;
      event.preventDefault();
      void handleStopAgent('ide-agent-shortcut', 'User pressed the IDE agent interrupt shortcut.');
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [agentRunning, handleStopAgent]);

  useEffect(() => {
    if (!agentRunning) return;
    const handleInterruptEvent = (event: Event) => {
      const detail = (event as CustomEvent<CoeAgentInterruptDetail>).detail;
      if (!shouldInterruptTarget(detail, 'ide-agent')) return;
      if (detail?.sessionId === agentSessionIdRef.current && agentInterruptPendingRef.current) return;
      void handleStopAgent(detail?.source ?? 'coe-agent-interrupt', detail?.reason ?? 'COE requested an IDE agent interrupt.');
    };
    const handlePanicStop = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string; reason?: string }>).detail;
      void handleStopAgent(detail?.source ?? 'coe-panic-stop', detail?.reason ?? 'COE panic stop requested.');
    };
    window.addEventListener(COE_AGENT_INTERRUPT_EVENT, handleInterruptEvent);
    window.addEventListener(COE_PANIC_STOP_EVENT, handlePanicStop);
    return () => {
      window.removeEventListener(COE_AGENT_INTERRUPT_EVENT, handleInterruptEvent);
      window.removeEventListener(COE_PANIC_STOP_EVENT, handlePanicStop);
    };
  }, [agentRunning, handleStopAgent]);

  // ── Sprint 10: J1 Session Tool Approval ──────────────────────────────────────
  const approveSessionTool = async (approved: boolean) => {
    if (!toolApprovalRequest) return;
    const { session_id, request_id } = toolApprovalRequest;
    setToolApprovalRequest(null);
    await invoke('respond_to_tool_approval', { sessionId: session_id, requestId: request_id, approved }).catch(console.error);
  };

  // ── Sprint 10: I0/I1 Debate Mode ─────────────────────────────────────────────

  /** I0-1: Start the debate — create sandbox worktree, run Agent B then Agent A. */
  const handleStartDebate = async () => {
    if (!workspacePath || agentMessages.length === 0 || agentRunning) return;
    const agentAText = [...agentMessages].reverse().find(m => m.role === 'assistant')?.text ?? '';
    if (!agentAText) return;

    // Need at least 2 models to debate
    const models = activeIdeModels;
    if (models.length < 2) return;
    const modelA = models[0]; // original model
    const modelB = models[1]; // challenger

    setDebatePhase('creating');
    setDebateError(null);
    setDebateAgentBMsgs([]);
    setDebateAgentAMsgs([]);
    setDebateDiff(null);

    let worktreePath: string;
    try {
      worktreePath = await invoke<string>('create_debate_worktree', { workspacePath });
      setDebateWorktreePath(worktreePath);
    } catch (e: any) {
      setDebateError(String(e));
      setDebatePhase('idle');
      return;
    }

    // Phase 2: Agent B challenges Agent A's findings using the sandbox
    const sessionB = `debate-b-${Date.now()}`;
    debateSessionBRef.current = sessionB;
    setDebatePhase('phase2');

    const challengerPrompt =
      `[DEBATE MODE — You are the CHALLENGER. Agent A has produced the following findings:\n\n` +
      `${agentAText.slice(0, 4000)}\n\n` +
      `Your mission: challenge these findings with evidence from the codebase. ` +
      `Read the actual files. Quote specific lines. Find what was missed or what is wrong. ` +
      `Do NOT simply agree. You must find at least one flaw, gap, or alternative interpretation. ` +
      `Use your tools to verify every claim. Cite file:line for every counter-point.]`;

    const bMsgs: AgentMessage[] = [{ id: 'debate-b-init', role: 'user', text: challengerPrompt, toolCalls: [] }];
    setDebateAgentBMsgs(bMsgs);

    try {
      const [onBText, onBDone, onBError] = await Promise.all([
        listen<{ session_id: string; text: string }>('agent:text_chunk', ev => {
          if (ev.payload.session_id !== sessionB) return;
          setDebateAgentBMsgs(prev => {
            const last = prev[prev.length - 1];
            if (last?.role === 'assistant') {
              return [...prev.slice(0, -1), { ...last, text: last.text + ev.payload.text }];
            }
            return [...prev, { id: `db-${Date.now()}`, role: 'assistant', text: ev.payload.text, toolCalls: [] }];
          });
        }),
        listen<{ session_id: string }>('agent:done', ev => { void ev; }),
        listen<{ session_id: string; message: string }>('agent:error', ev => {
          if (ev.payload.session_id !== sessionB) return;
          setDebateError(`Agent B error: ${ev.payload.message}`);
        }),
      ]);

      await invoke('execute_agent_loop', {
        input: {
          workspace_path: worktreePath,
          prompt: challengerPrompt,
          model_id: modelB.id,
          session_id: sessionB,
          system_prompt: null, history: null, continuation_messages: null,
          allow_write: agentAllowWrite,
          allow_terminal: agentAllowTerminal,
          auto_approve_commands: autoApproveCommandsRef.current || autoApproveCommands,
          max_tool_calls: Math.min(agentMaxToolCalls, 30),
          coe_active: false, plan_first: false,
          user_context_hint: null, domain_trust_hint: null,
        },
      });

      onBText(); onBDone(); onBError();

      // Phase 3: Agent A defends/refines using Agent B's challenge
      const agentBText = debateAgentBMsgs.filter(m => m.role === 'assistant').map(m => m.text).join('\n');
      const sessionA3 = `debate-a3-${Date.now()}`;
      debateSessionARef.current = sessionA3;
      setDebatePhase('phase3');

      const defenderPrompt =
        `[DEBATE MODE — You are the DEFENDER. Agent B has challenged your previous findings:\n\n` +
        `${agentBText.slice(0, 4000)}\n\n` +
        `Respond to each challenge specifically. You may: (1) DEFEND with new evidence — read the file ` +
        `and quote the line; (2) CONCEDE where you were wrong — say so clearly and why; ` +
        `(3) REFINE your position with better precision. You cannot simply restate your original answer. ` +
        `Every claim must be backed by tool evidence.]`;

      setDebateAgentAMsgs([{ id: 'debate-a3-init', role: 'user', text: defenderPrompt, toolCalls: [] }]);

      const [onA3Text, onA3Done, onA3Error] = await Promise.all([
        listen<{ session_id: string; text: string }>('agent:text_chunk', ev => {
          if (ev.payload.session_id !== sessionA3) return;
          setDebateAgentAMsgs(prev => {
            const last = prev[prev.length - 1];
            if (last?.role === 'assistant') {
              return [...prev.slice(0, -1), { ...last, text: last.text + ev.payload.text }];
            }
            return [...prev, { id: `da3-${Date.now()}`, role: 'assistant', text: ev.payload.text, toolCalls: [] }];
          });
        }),
        listen<{ session_id: string }>('agent:done', ev => { void ev; }),
        listen<{ session_id: string; message: string }>('agent:error', ev => {
          if (ev.payload.session_id !== sessionA3) return;
          setDebateError(`Agent A error: ${ev.payload.message}`);
        }),
      ]);

      await invoke('execute_agent_loop', {
        input: {
          workspace_path: worktreePath,
          prompt: defenderPrompt,
          model_id: modelA.id,
          session_id: sessionA3,
          system_prompt: null, history: null, continuation_messages: null,
          allow_write: agentAllowWrite,
          allow_terminal: agentAllowTerminal,
          auto_approve_commands: autoApproveCommandsRef.current || autoApproveCommands,
          max_tool_calls: Math.min(agentMaxToolCalls, 30),
          coe_active: false, plan_first: false,
          user_context_hint: null, domain_trust_hint: null,
        },
      });

      onA3Text(); onA3Done(); onA3Error();

      // Get the diff of any changes agents made in the sandbox
      const diff = await invoke<{ diff: string; changed_files: string[]; stat_summary: string }>(
        'get_debate_diff', { worktreePath, workspacePath }
      );
      setDebateDiff(diff);
      setDebatePhase('review');
    } catch (e: any) {
      setDebateError(String(e));
      setDebatePhase('idle');
      await invoke('cleanup_debate_worktree', { workspacePath, worktreePath }).catch(() => {});
      setDebateWorktreePath(null);
    }
  };

  /** I0-3: Apply one agent's sandbox changes to the real workspace. */
  const applyDebateChanges = async (files: string[]) => {
    if (!debateWorktreePath || !workspacePath || files.length === 0) return;
    setDebatePhase('applying');
    try {
      await invoke('apply_debate_changes', {
        worktreePath: debateWorktreePath,
        workspacePath,
        files,
      });
      await cleanupDebate();
    } catch (e: any) {
      setDebateError(String(e));
      setDebatePhase('review');
    }
  };

  /** I0-4: Discard debate — clean up worktree. */
  const cleanupDebate = async () => {
    if (debateWorktreePath && workspacePath) {
      await invoke('cleanup_debate_worktree', {
        workspacePath,
        worktreePath: debateWorktreePath,
      }).catch(() => {});
    }
    setDebateWorktreePath(null);
    setDebatePhase('idle');
    setDebateDiff(null);
    setDebateAgentBMsgs([]);
    setDebateAgentAMsgs([]);
    setDebateError(null);
  };

  const debateSynthesis = useMemo(() => {
    const defenderText = debateAgentAMsgs
      .filter(m => m.role === 'assistant')
      .map(m => m.text)
      .join('\n');
    const challengerText = debateAgentBMsgs
      .filter(m => m.role === 'assistant')
      .map(m => m.text)
      .join('\n');
    const changedFiles = debateDiff?.changed_files ?? [];
    const pickSentences = (text: string, words: RegExp, fallback: string) => {
      const sentences = text
        .split(/(?<=[.!?])\s+|\n+/)
        .map(line => line.trim().replace(/^[-*]\s+/, ''))
        .filter(Boolean);
      const matches = sentences.filter(line => words.test(line)).slice(0, 3);
      return matches.length > 0 ? matches : [fallback];
    };
    const agreed = [
      changedFiles.length > 0
        ? `Sandbox review touched ${changedFiles.length} file${changedFiles.length === 1 ? '' : 's'}: ${changedFiles.slice(0, 4).join(', ')}${changedFiles.length > 4 ? ', ...' : ''}.`
        : 'No sandbox file edits were produced; review stayed read-only.',
      ...pickSentences(
        defenderText,
        /\b(agree|accepted|verified|fixed|implemented|resolved|safe|passes|pass|working)\b/i,
        'Defender did not state a clear agreement point; inspect the full transcript before applying changes.',
      ).slice(0, 2),
    ];
    const disputed = pickSentences(
      challengerText,
      /\b(risk|bug|missing|wrong|fail|failed|flaw|concern|regression|unsafe|unverified|disagree)\b/i,
      'Challenger did not surface a clear dispute; treat this as low-conflict but still verify changed files.',
    );
    return { agreed, disputed };
  }, [debateAgentAMsgs, debateAgentBMsgs, debateDiff]);

  const handleBootIso = async () => {
    try {
      const selected = await open({ title: 'Select ISO image', filters: [{ name: 'Disk Image', extensions: ['iso', 'img'] }], multiple: false });
      if (!selected || typeof selected !== 'string') return;
      const cmd = `qemu-system-i386 -cdrom "${selected}" -m 256M -nographic -serial stdio`;
      setTerminalInput(cmd);
      setTerminalTab('terminal');
      if (!terminalOpen) setTerminalOpen(true);
    } catch (e) { console.error(e); }
  };

  const toggleIdeOnline = (id: string) => {
    setSelectedIdeOnlineIds(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  };

  const removeIdePill = (id: string) => {
    setSelectedLocalIdeIds(prev => { const next = new Set(prev); next.delete(id); return next; });
    setSelectedIdeOnlineIds(prev => { const next = new Set(prev); next.delete(id); return next; });
    if (selectedIdePeerId === id) setSelectedIdePeerId(null);
  };

  const buildIdeChatMd = (): string => {
    const date = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const lines: string[] = [`# IDE Chat\n\n_Exported: ${date}_\n`];
    for (const msg of ideMessages) {
      const name = msg.role === 'user' ? 'You' : (msg.modelName ?? msg.modelId ?? 'AI');
      lines.push(`\n**${name}:**\n\n${stripFileBlocks(msg.content)}\n\n---`);
    }
    return lines.join('\n');
  };

  const copyIdeChat = async () => {
    const lines: string[] = [];
    for (const msg of ideMessages) {
      const name = msg.role === 'user' ? 'You' : (msg.modelName ?? msg.modelId ?? 'AI');
      lines.push(`${name}:\n${stripFileBlocks(msg.content)}`);
      lines.push('---');
    }
    await navigator.clipboard.writeText(lines.join('\n'));
    setIdeCopied(true);
    setTimeout(() => setIdeCopied(false), 2000);
  };

  const saveIdeChat = async () => {
    const dateStr = new Date().toISOString().substring(0, 10);
    const filePath = await dialogSave({
      title: 'Save IDE Chat',
      defaultPath: `ide-chat-${dateStr}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!filePath) return;
    try {
      await invoke('save_text_file', { path: filePath, content: buildIdeChatMd() });
    } catch (e) {
      console.error('save_text_file failed:', e);
    }
    setIdeSaved(true);
    setTimeout(() => setIdeSaved(false), 2000);
  };

  const buildAgentConversationMd = (): string => {
    const date = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const sessionId = lastAgentSessionId || agentSessionIdRef.current || 'No active run';
    const selectedModels = activeIdeModels
      .map((m) => `${m.display_name} [${m.provider_type || 'unknown'}:${m.model_name || m.id}]`)
      .join(', ');
    const lines: string[] = [
      '# IDE Agent Conversation',
      '',
      `_Exported: ${date}_`,
      workspacePath ? `_Workspace: ${workspacePath}_` : '',
      `_Session: ${sessionId}_`,
      `_Agent model: ${agentModelName || selectedModels || 'not selected'}_`,
      selectedModels ? `_Selected IDE models: ${selectedModels}_` : '',
      '',
    ].filter(Boolean);
    for (const [msgIndex, msg] of agentMessages.entries()) {
      const speaker = msg.role === 'user'
        ? 'You'
        : `${msg.modelName ?? msg.modelId ?? 'Agent'}${msg.agentRole ? ` - ${msg.agentRole}` : ''}`;
      lines.push(`## ${msgIndex + 1}. ${speaker}`);
      lines.push('');
      lines.push(msg.text || '(no text)');
      if ((msg.toolCalls ?? []).length > 0) {
        lines.push('');
        lines.push('### Tool Calls');
        lines.push('');
        for (const [toolIndex, tc] of (msg.toolCalls ?? []).entries()) {
          lines.push(formatAgentToolCallForCopy(tc, toolIndex));
          lines.push('');
        }
      }
      lines.push('');
      lines.push('---');
      lines.push('');
    }
    return lines.join('\n');
  };

  const copyAgentMessage = async (msg: AgentMessage) => {
    await navigator.clipboard.writeText(formatAgentMessageForCopy(msg));
    setAgentCopied(true);
    window.setTimeout(() => setAgentCopied(false), 1800);
  };

  const copyAgentConversation = async () => {
    await navigator.clipboard.writeText(buildAgentConversationMd());
    setAgentCopied(true);
    window.setTimeout(() => setAgentCopied(false), 1800);
  };

  const saveAgentConversation = async () => {
    const dateStr = new Date().toISOString().substring(0, 10);
    const filePath = await dialogSave({
      title: 'Save Agent Conversation',
      defaultPath: `ide-agent-conversation-${dateStr}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!filePath) return;
    try {
      await invoke('save_text_file', { path: filePath, content: buildAgentConversationMd() });
      setAgentSaved(true);
      window.setTimeout(() => setAgentSaved(false), 1800);
    } catch (e) {
      console.error('save_text_file failed:', e);
    }
  };

  const insertPromptReferenceToken = useCallback((token: typeof IDE_REFERENCE_TOKENS[number]) => {
    const resolved = token === '@file:' && activeFileRelativePath
      ? `@file:${activeFileRelativePath}`
      : token;
    setPromptText(prev => {
      const prefix = prev.trim().length > 0 && !/\s$/.test(prev) ? ' ' : '';
      return `${prev}${prefix}${resolved}`;
    });
    setCenterView('agent');
  }, [activeFileRelativePath]);

  // ── Sprint 9: Project Intelligence helpers ───────────────────────────────────

  /** Q1-1: Infer dominant programming domain from root-level workspace file extensions. */
  const detectWorkspaceDomainFromEntries = useCallback((entries: FileEntry[]): string => {
    const extCounts: Record<string, number> = {};
    for (const e of entries) {
      if (e.is_dir) continue;
      const ext = e.name.split('.').pop()?.toLowerCase() ?? '';
      extCounts[ext] = (extCounts[ext] ?? 0) + 1;
    }
    const domainMap: Record<string, string> = {
      rs: 'rust', ts: 'typescript', tsx: 'typescript', js: 'typescript', jsx: 'typescript',
      py: 'python', sql: 'sql', css: 'css', go: 'general', java: 'general',
    };
    let best = 'general';
    let bestCount = 0;
    for (const [ext, count] of Object.entries(extCounts)) {
      if ((domainMap[ext] ?? 'general') !== 'general' && count > bestCount) {
        bestCount = count;
        best = domainMap[ext];
      }
    }
    return best;
  }, []);

  /** Q1-2 / Q1-3: Fetch domain reliability profile for all currently active models. */
  const loadDomainProfiles = useCallback(async (domain: string, modelNames: string[]) => {
    const results: Record<string, DomainProfile> = {};
    await Promise.all(
      modelNames.map(async mn => {
        try {
          const p = await invoke<DomainProfile | null>('get_model_domain_profile', { modelName: mn, domain });
          if (p) results[mn] = p;
        } catch { /* not an error — model may have no runs yet */ }
      })
    );
    setDomainProfiles(prev => ({ ...prev, ...results }));
  }, []);

  /** P1-3: Load project personality from disk. */
  const loadProjectPersonality = useCallback(async () => {
    if (!workspacePath) return;
    try {
      const p = await invoke<ProjectPersonality | null>('get_project_personality', { workspacePath });
      setProjectPersonality(p ?? null);
    } catch { setProjectPersonality(null); }
  }, [workspacePath]);

  /** P1-3: Apply a human override to the project temperament. */
  const applyTemperamentOverride = async (temperament: string) => {
    if (!workspacePath) return;
    try {
      await invoke('set_project_temperament_override', { workspacePath, temperament });
      await loadProjectPersonality();
    } catch (e) { console.error('set_project_temperament_override failed:', e); }
  };

  // ── H1-1 / H2-1: Notes panel helpers ─────────────────────────────────────────
  const loadNotesData = async () => {
    try {
      const [lessons, peers] = await Promise.all([
        invoke<any[]>('list_long_term_lessons'),
        invoke<any[]>('list_peer_messages'),
      ]);
      setNotesLessons(lessons);
      setNotesPeerMsgs(peers);
      setNotesUnread(peers.filter((m: any) => !m.dismissed).length);

      // 1-B: Load sync + momentum history for sparkline
      if (workspacePath) {
        try {
          const history = await invoke<SyncHistoryEntry[]>('get_sync_history', { workspacePath, limit: 10 });
          setSyncHistory(history);
          if (history.length > 0) {
            setLastSyncScore(history[0].sync_score);
            setLastMomentumScore(history[0].momentum_score);
            if (history[0].audit_quality > 0) setLastAuditQuality(history[0].audit_quality);
          }
        } catch {}
        // 1-F: Check pending outcomes (24h+ old sessions with unknown outcome)
        try {
          invoke('check_pending_outcomes', { workspacePath }).catch(() => {});
        } catch {}
        // 1-E: Load latest retrospective
        try {
          const retro = await invoke<{ text: string; file_path: string } | null>('get_latest_retrospective', { workspacePath });
          if (retro) setLatestRetrospective(retro);
        } catch {}
      }

      // P1-3: Load project personality whenever Notes panel opens
      loadProjectPersonality();

      // Working memory: load for the current agent session ID
      const sid = agentSessionIdRef.current;
      if (sid) {
        const wm = await invoke<any[]>('get_working_memory', { sessionId: sid });
        setNotesWorkingMem(wm);
      } else {
        setNotesWorkingMem([]);
      }
    } catch (err) {
      console.error('[Notes] loadNotesData failed:', err);
    }
  };

  const noteTypeEmoji = (type: string): string => {
    const map: Record<string, string> = {
      warning: '⚠',
      lesson: '💡',
      discovery: '🔍',
      reminder: '📌',
      confirmed: '✅',
      note: '📝',
    };
    return map[type] ?? '📝';
  };

  const retireLesson = async (id: string) => {
    try {
      await invoke('retire_long_term_lesson', { lessonId: id });
      loadNotesData();
    } catch (e) { console.error('retire_long_term_lesson failed:', e); }
  };

  const addLesson = async () => {
    if (!newLessonText.trim()) return;
    try {
      await invoke('add_long_term_lesson', { lesson: newLessonText.trim() });
      setNewLessonText('');
      loadNotesData();
    } catch (e) { console.error('add_long_term_lesson failed:', e); }
  };

  const dismissPeer = async (id: string) => {
    try {
      await invoke('dismiss_peer_message', { id });
      loadNotesData();
    } catch (e) { console.error('dismiss_peer_message failed:', e); }
  };

  const markAsScar = async (id: string) => {
    try {
      await invoke('mark_as_scar', { lessonId: id, scarDate: null });
      loadNotesData();
    } catch (e) { console.error('mark_as_scar failed:', e); }
  };

  const unmarkScar = async (id: string) => {
    try {
      await invoke('unmark_scar', { lessonId: id });
      loadNotesData();
    } catch (e) { console.error('unmark_scar failed:', e); }
  };

  const openPhilosophy = async () => {
    const wp = workspacePath || '';
    try {
      // Ensure the template exists, then open the file in Monaco
      await invoke('create_philosophy_template', { workspacePath: wp });
      const sep = wp.includes('/') && !wp.includes('\\') ? '/' : '\\';
      const philPath = `${wp}${sep}.more_ai${sep}philosophy.md`;
      setActiveFile({ name: 'philosophy.md', path: philPath, is_dir: false, size: null });
    } catch (e) { console.error('create_philosophy_template failed:', e); }
  };

  const activeToolCallingWarnings = activeIdeModels
    .map(model => ({ model, warning: getModelToolCallingWarning(model.model_name) }))
    .filter((entry): entry is { model: ModelRecord; warning: string } => Boolean(entry.warning));

  const workspaceHealthItems = useMemo<WorkspaceHealthItem[]>(() => {
    const items: WorkspaceHealthItem[] = [
      {
        id: 'workspace',
        label: 'Workspace',
        status: workspacePath ? 'ok' : 'warn',
        detail: workspacePath ? workspacePath : 'Open a project folder before running an agent.',
      },
      {
        id: 'model',
        label: 'Coding model',
        status: activeIdeModels.length > 0 ? 'ok' : 'warn',
        detail: activeIdeModels.length > 0 ? activeIdeModels.map(m => m.display_name).join(', ') : 'Select at least one model.',
      },
      {
        id: 'tools',
        label: 'Tool calling',
        status: activeToolCallingWarnings.length > 0 ? 'warn' : 'ok',
        detail: activeToolCallingWarnings.length > 0
          ? activeToolCallingWarnings.map(w => w.warning).join(' ')
          : 'Selected models are not flagged as tool-calling uncertain.',
      },
      {
        id: 'write',
        label: 'Writes',
        status: agentAllowWrite ? 'ok' : 'warn',
        detail: agentAllowWrite ? 'Write files is enabled for Agent mode.' : 'Write files is off; coding agents can plan but cannot save changes.',
      },
      {
        id: 'terminal',
        label: 'Commands',
        status: agentAllowTerminal ? 'ok' : 'warn',
        detail: agentAllowTerminal ? 'Run commands is enabled.' : 'Run commands is off; builds/tests will require enabling it.',
      },
      {
        id: 'browser',
        label: 'Browser tools',
        status: 'ok',
        detail: 'Governed WebView/Playwright-style verification tools are exposed through the agent catalog.',
      },
    ];
    return items;
  }, [workspacePath, activeIdeModels, activeToolCallingWarnings, agentAllowWrite, agentAllowTerminal]);

  const gitFilesByBucket = useMemo(() => {
    const groups: Record<string, GitChangedFile[]> = {
      staged: [],
      unstaged: [],
      untracked: [],
      conflict: [],
    };
    (gitStatusSnapshot?.changed_files ?? []).forEach(file => {
      const key = groups[file.bucket] ? file.bucket : 'unstaged';
      groups[key].push(file);
    });
    return groups;
  }, [gitStatusSnapshot]);

  const gitBucketsByPath = useMemo(() => {
    const map: Record<string, string> = {};
    (gitStatusSnapshot?.changed_files ?? []).forEach(file => {
      map[file.path.replace(/\\/g, '/')] = file.bucket;
    });
    return map;
  }, [gitStatusSnapshot]);

  const searchCountsByPath = useMemo(() => {
    const map: Record<string, number> = {};
    workspaceSearchResults.forEach(result => {
      const rel = relativePathForWorkspaceResult(result.path).replace(/\\/g, '/');
      map[rel] = (map[rel] ?? 0) + 1;
    });
    return map;
  }, [relativePathForWorkspaceResult, workspaceSearchResults]);

  const problemCountsByPath = useMemo(() => {
    const map: Record<string, number> = {};
    if (activeFile) {
      const rel = relativePathForWorkspaceResult(activeFile.path).replace(/\\/g, '/');
      map[rel] = monacoDiagnostics.length;
      map[activeFile.path] = monacoDiagnostics.length;
    }
    return map;
  }, [activeFile, monacoDiagnostics.length, relativePathForWorkspaceResult]);

  const terminalDiagnostics = useMemo<CoeIdeDiagnostic[]>(() => {
    const diagnostics: CoeIdeDiagnostic[] = [];
    const pushDiagnostic = (diagnostic: CoeIdeDiagnostic) => {
      if (diagnostics.length < 40) diagnostics.push(diagnostic);
    };
    for (const entry of terminalHistory.slice(-30)) {
      if (entry.type !== 'error' && !/(error|warning|failed|panic|exception|traceback|json|markdownlint)/i.test(entry.text)) {
        continue;
      }
      const lines = entry.text.split(/\r?\n/);
      for (let i = 0; i < lines.length && diagnostics.length < 40; i += 1) {
        const line = lines[i];
        const ts = line.match(/^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+([A-Z]+\d+):\s*(.+)$/i);
        if (ts) {
          pushDiagnostic({
            message: ts[6].trim(),
            severity: ts[4].toLowerCase() === 'warning' ? 'warning' : 'error',
            line: Number(ts[2]) || 1,
            column: Number(ts[3]) || 1,
            source: `terminal: ${ts[1].trim()}`,
            code: ts[5],
          });
          continue;
        }
        const rustLoc = line.match(/^\s*-->\s+(.+?):(\d+):(\d+)/);
        if (rustLoc) {
          const prev = lines.slice(Math.max(0, i - 3), i).reverse().find(value => /(error|warning)(\[|:)/i.test(value));
          const severity = /warning/i.test(prev || '') ? 'warning' : 'error';
          pushDiagnostic({
            message: (prev || line).replace(/^\s*(error|warning)(\[[^\]]+\])?:\s*/i, '').trim() || line.trim(),
            severity,
            line: Number(rustLoc[2]) || 1,
            column: Number(rustLoc[3]) || 1,
            source: `terminal: ${rustLoc[1].trim()}`,
          });
          continue;
        }
        const markdown = line.match(/(.+?):(\d+)(?::(\d+))?\s+(MD\d+)\s+(.+)$/i);
        if (markdown) {
          pushDiagnostic({
            message: markdown[5].trim(),
            severity: 'warning',
            line: Number(markdown[2]) || 1,
            column: Number(markdown[3]) || 1,
            source: `terminal: ${markdown[1].trim()}`,
            code: markdown[4],
          });
          continue;
        }
        const jsonLine = line.match(/(?:json|JSON).*?(?:line\s+(\d+)).*?(?:column|col)\s+(\d+)/);
        if (jsonLine) {
          pushDiagnostic({
            message: line.trim(),
            severity: 'error',
            line: Number(jsonLine[1]) || 1,
            column: Number(jsonLine[2]) || 1,
            source: 'terminal: JSON',
          });
          continue;
        }
        if (entry.type === 'error' && /(error|failed|panic|exception|traceback)/i.test(line)) {
          pushDiagnostic({
            message: line.trim().slice(0, 300),
            severity: /warning/i.test(line) ? 'warning' : 'error',
            line: 1,
            column: 1,
            source: 'terminal',
          });
        }
      }
    }
    return diagnostics;
  }, [terminalHistory]);

  const allIdeDiagnostics = useMemo(
    () => [...monacoDiagnostics, ...terminalDiagnostics].slice(0, 80),
    [monacoDiagnostics, terminalDiagnostics],
  );

  const diagnosticCounts = useMemo(() => {
    return allIdeDiagnostics.reduce((acc, diagnostic) => {
      acc[diagnostic.severity] = (acc[diagnostic.severity] ?? 0) + 1;
      return acc;
    }, { error: 0, warning: 0, info: 0, hint: 0 } as Record<CoeIdeDiagnostic['severity'], number>);
  }, [allIdeDiagnostics]);

  const projectHealthSummary = useMemo(() => {
    const names = new Set(rootEntries.map(entry => entry.name.toLowerCase()));
    const hasPackageJson = names.has('package.json');
    const hasCargo = names.has('cargo.toml');
    const hasPyProject = names.has('pyproject.toml');
    const hasRequirements = names.has('requirements.txt');
    const hasGoMod = names.has('go.mod');
    const packageManager = hasPackageJson
      ? 'Node/npm'
      : hasCargo
        ? 'Rust/Cargo'
        : hasPyProject || hasRequirements
          ? 'Python'
          : hasGoMod
            ? 'Go'
            : 'Unknown';
    const buildCommands = [
      hasPackageJson ? 'npm run build' : '',
      hasCargo ? 'cargo build' : '',
      hasGoMod ? 'go build ./...' : '',
      hasPyProject || hasRequirements ? 'python -m compileall .' : '',
    ].filter(Boolean);
    const testCommands = [
      hasPackageJson ? 'npm test' : '',
      hasCargo ? 'cargo test' : '',
      hasGoMod ? 'go test ./...' : '',
      hasPyProject || hasRequirements ? 'python -m pytest' : '',
    ].filter(Boolean);
    const likelyEntryPoints = rootEntries
      .filter(entry => !entry.is_dir)
      .map(entry => entry.name)
      .filter(name => ['main.rs', 'main.py', 'app.py', 'index.html', 'package.json', 'Cargo.toml'].includes(name));
    return {
      packageManager,
      buildCommands,
      testCommands,
      likelyEntryPoints,
      dependencyFiles: ['package.json', 'Cargo.toml', 'pyproject.toml', 'requirements.txt', 'go.mod']
        .filter(name => names.has(name.toLowerCase())),
    };
  }, [rootEntries]);

  const buildConfidence = useMemo(() => {
    let score = 100;
    const reasons: string[] = [];
    if (!workspacePath) { score -= 30; reasons.push('No workspace open'); }
    if (activeIdeModels.length === 0) { score -= 20; reasons.push('No coding model selected'); }
    if (activeToolCallingWarnings.length > 0) { score -= 12; reasons.push('Selected model may need chat-action fallback'); }
    if (!agentAllowWrite) { score -= 8; reasons.push('Write files is off'); }
    if (!agentAllowTerminal) { score -= 8; reasons.push('Run commands is off'); }
    if (diagnosticCounts.error > 0) { score -= Math.min(30, diagnosticCounts.error * 10); reasons.push(`${diagnosticCounts.error} active error(s)`); }
    if (diagnosticCounts.warning > 0) { score -= Math.min(12, diagnosticCounts.warning * 3); reasons.push(`${diagnosticCounts.warning} active warning(s)`); }
    if ((gitStatusSnapshot?.conflict_count ?? 0) > 0) { score -= 30; reasons.push('Git conflicts detected'); }
    if (projectHealthSummary.buildCommands.length === 0) { score -= 6; reasons.push('No likely build command'); }
    if (projectHealthSummary.testCommands.length === 0) { score -= 6; reasons.push('No likely test command'); }
    return {
      score: Math.max(0, Math.min(100, score)),
      reasons: reasons.length > 0 ? reasons : ['Workspace is ready for the next governed agent run.'],
    };
  }, [
    activeIdeModels.length,
    activeToolCallingWarnings.length,
    agentAllowTerminal,
    agentAllowWrite,
    diagnosticCounts.error,
    diagnosticCounts.warning,
    gitStatusSnapshot?.conflict_count,
    projectHealthSummary.buildCommands.length,
    projectHealthSummary.testCommands.length,
    workspacePath,
  ]);

  const capabilityPlanner = useMemo(() => {
    if (activeIdeModels.length === 0) {
      return 'Select a coding model. Use a tool-capable API model for full autopilot, or local chat-action fallback for small edits.';
    }
    if (activeToolCallingWarnings.length > 0) {
      return 'Use local for small edits and explanations. Use DeepSeek/OpenAI-style native tool calling for multi-file autopilot or command-heavy work.';
    }
    if (activeIdeModels.length >= 3) {
      return 'Swarm is useful for review or divergent designs. Keep one primary tool-capable agent for actual writes.';
    }
    return 'Current selection is suitable for governed tool use. Start cheap for routine work and escalate only if diagnostics or tests stay blocked.';
  }, [activeIdeModels.length, activeToolCallingWarnings.length]);

  const ideTimelineItems = useMemo(() => agentRunTrace.slice(-40).reverse(), [agentRunTrace]);

  const activeFileRunCommand = useMemo(() => {
    if (!activeFile || activeFile.is_dir) return '';
    const name = activeFile.name.toLowerCase();
    const rel = relativePathForWorkspaceResult(activeFile.path).replace(/\\/g, '/');
    if (name.endsWith('.py')) return `python "${rel}"`;
    if (name.endsWith('.js') || name.endsWith('.mjs') || name.endsWith('.cjs')) return `node "${rel}"`;
    if (name.endsWith('.ts') && projectHealthSummary.packageManager === 'Node/npm') return `npx tsx "${rel}"`;
    if (name === 'cargo.toml' || name.endsWith('.rs')) return 'cargo run';
    if (name === 'package.json' || name.endsWith('.html')) return projectHealthSummary.buildCommands[0] || 'npm run dev';
    if (name.endsWith('.go')) return `go run "${rel}"`;
    return '';
  }, [activeFile, projectHealthSummary.buildCommands, projectHealthSummary.packageManager, relativePathForWorkspaceResult]);

  const loadActiveFileRunCommand = useCallback(() => {
    if (!activeFileRunCommand) return;
    setTerminalInput(activeFileRunCommand);
    setTerminalTab('terminal');
    setTerminalOpen(true);
  }, [activeFileRunCommand]);

  const resetIdeLayout = () => {
    setModelBandCollapsed(false);
    setCenterView('editor');
    setToolInspectorOpen(true);
    setWorkspaceHealthOpen(true);
    setMarkdownPreviewOpen(false);
    setHtmlPreviewOpen(false);
    setLocalPreviewOpen(false);
    setLocalPreviewError(null);
    setEditorPreviewLayout('full');
    setMinimapEnabled(false);
    setSidebarWidth(250);
    setPromptWidth(350);
    setOrchestraWidth(420);
    localStorage.removeItem('ide_model_band_collapsed');
    localStorage.removeItem('ide_center_view');
    localStorage.removeItem('ide_tool_inspector_open');
    localStorage.removeItem('ide_workspace_health_open');
    localStorage.removeItem('ide_local_preview_open');
    localStorage.removeItem('ide_editor_preview_layout');
    localStorage.removeItem(workspaceLayoutStorageKey);
    localStorage.removeItem('ide_sidebar_width');
    localStorage.removeItem('ide_prompt_width');
    localStorage.removeItem('ide_orchestra_width');
  };

  const ideCommandPaletteCommands = useMemo<IdeCommandPaletteCommand[]>(() => [
    {
      id: 'toggle-model-band',
      label: modelBandCollapsed ? 'Show model band' : 'Hide model band',
      hint: 'Reclaim vertical space above the editor.',
      run: () => setModelBandCollapsed(v => !v),
    },
    {
      id: 'switch-editor',
      label: 'Switch to Editor',
      hint: 'Show Monaco and the current file.',
      run: () => setCenterView('editor'),
    },
    {
      id: 'switch-agent',
      label: 'Switch to Agent Console',
      hint: 'Show the coding agent conversation in the center.',
      run: () => setCenterView('agent'),
    },
    {
      id: 'switch-tools',
      label: 'Switch to Tools',
      hint: 'Show governed IDE tools and model/tool conformance.',
      run: () => setCenterView('tools'),
    },
    {
      id: 'switch-plugins',
      label: 'Switch to Plugins',
      hint: 'Show workspace tool packages and plugin controls.',
      run: () => setCenterView('plugins'),
    },
    {
      id: 'switch-source-control',
      label: 'Switch to Source Control',
      hint: 'Show Git status, diffs, staging, branch controls, and local commit.',
      run: () => setCenterView('source'),
    },
    {
      id: 'toggle-tool-inspector',
      label: 'Open Tools',
      hint: 'Manage governed IDE tools, workspace health, and model tool readiness.',
      run: () => {
        setToolInspectorOpen(true);
        setCenterView('tools');
      },
    },
    {
      id: 'toggle-health',
      label: workspaceHealthOpen ? 'Hide Workspace Health' : 'Show Workspace Health',
      hint: 'Show IDE dependency and readiness checks.',
      run: () => {
        setWorkspaceHealthOpen(v => !v);
        setCenterView('tools');
      },
    },
    {
      id: 'toggle-markdown-preview',
      label: markdownPreviewOpen ? 'Hide Markdown Preview' : 'Show Markdown Preview',
      hint: 'Open a rendered-safe Markdown preview for the active file.',
      run: () => {
        setLocalPreviewOpen(false);
        setEditorPreviewLayout('full');
        setMarkdownPreviewOpen(v => !v);
        setCenterView('editor');
      },
    },
    {
      id: 'toggle-html-preview',
      label: htmlPreviewOpen ? 'Hide HTML Preview' : 'Show HTML Preview',
      hint: 'Open a sandboxed browser preview for the active HTML file.',
      run: () => {
        setLocalPreviewOpen(false);
        setEditorPreviewLayout('full');
        setHtmlPreviewOpen(v => !v);
        setCenterView('editor');
      },
    },
    {
      id: 'toggle-local-preview',
      label: localPreviewOpen ? 'Hide Local Preview' : 'Show Local Preview',
      hint: 'Open a guarded localhost project preview.',
      run: () => {
        if (localPreviewOpen) setLocalPreviewOpen(false);
        else {
          setEditorPreviewLayout('full');
          handleApplyLocalPreview();
        }
        setCenterView('editor');
      },
    },
    {
      id: 'toggle-minimap',
      label: minimapEnabled ? 'Disable Minimap' : 'Enable Minimap',
      hint: 'Toggle Monaco minimap for dense files.',
      run: () => setMinimapEnabled(v => !v),
    },
    {
      id: 'toggle-inline-autocomplete',
      label: inlineAutocompleteEnabled ? 'Disable Inline Autocomplete' : 'Enable Inline Autocomplete',
      hint: 'Opt-in Monaco ghost text for the active editor.',
      run: () => {
        setInlineAutocompleteEnabled(v => !v);
        setCenterView('editor');
      },
    },
    {
      id: 'reset-layout',
      label: 'Reset IDE Layout',
      hint: 'Restore panel widths and collapsed sections.',
      run: resetIdeLayout,
    },
  ], [handleApplyLocalPreview, htmlPreviewOpen, inlineAutocompleteEnabled, localPreviewOpen, markdownPreviewOpen, minimapEnabled, modelBandCollapsed, toolInspectorOpen, workspaceHealthOpen]);

  useEffect(() => {
    const onPaletteKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        setCommandPaletteOpen(v => !v);
      }
    };
    window.addEventListener('keydown', onPaletteKey);
    return () => window.removeEventListener('keydown', onPaletteKey);
  }, []);

  useEffect(() => {
    if (toolInspectorOpen || centerView === 'tools' || centerView === 'plugins') void refreshSessionTools();
    if (centerView === 'source') void refreshGitStatus();
  }, [centerView, toolInspectorOpen, refreshGitStatus, refreshSessionTools]);

  const agentToolCallTotal = useMemo(
    () => agentMessages.reduce((total, msg) => total + (msg.toolCalls ?? []).length, 0),
    [agentMessages],
  );

  const formatToolInput = (input: string) => {
    try {
      return JSON.stringify(JSON.parse(input), null, 2);
    } catch {
      return input;
    }
  };

  const toolCallLabel = (tc: AgentToolCall) => {
    try {
      const input = JSON.parse(tc.input);
      return input.path || input.command || input.pattern || input.url || tc.tool_name;
    } catch {
      return tc.tool_name;
    }
  };

  const renderAgentToolCall = (msg: AgentMessage, tc: AgentToolCall, key: string, nested = false) => (
    <div key={key} className={`agent-tool-call${nested ? ' agent-tool-call--nested' : ''}`}>
      <button
        className={`agent-tool-call-header${tc.is_error ? ' agent-tool-call-header--error' : ''}`}
        onClick={() => toggleToolCallExpanded(msg.id, tc.call_id)}
      >
        <span className="agent-tool-call-name">{tc.tool_name}</span>
        {tc.modelName && <span className="agent-tool-call-model">{tc.modelName}</span>}
        <span className="agent-tool-call-target">{toolCallLabel(tc)}</span>
        {tc.result !== undefined ? (
          <span className={`agent-tool-call-status${tc.is_error ? ' agent-tool-call-status--error' : ' agent-tool-call-status--ok'}`}>
            {tc.is_error ? 'error' : 'done'}
          </span>
        ) : (
          <span className="agent-tool-call-status agent-tool-call-status--running">running</span>
        )}
        <span className="agent-tool-call-chevron">{tc.expanded ? 'v' : '>'}</span>
      </button>
      {tc.expanded && (
        <div className="agent-tool-call-body">
          <div className="agent-tool-call-input">
            <span className="agent-tool-call-label">Input</span>
            <pre className="agent-tool-call-pre">{formatToolInput(tc.input)}</pre>
          </div>
          {tc.result !== undefined && (
            <div className={`agent-tool-call-result${tc.is_error ? ' agent-tool-call-result--error' : ''}`}>
              <span className="agent-tool-call-label">{tc.is_error ? 'Error' : 'Result'}{tc.truncated ? ' (truncated)' : ''}</span>
              <pre className="agent-tool-call-pre">{tc.result}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );

  const renderAgentToolItem = (msg: AgentMessage, item: ToolCallItem, index: number) => {
    if (item.kind === 'single') {
      return renderAgentToolCall(msg, item.tc, `${msg.id}-${item.tc.call_id}-${index}`);
    }
    const isExpanded = expandedGroups[item.groupKey] ?? false;
    const doneCount = item.calls.filter(call => call.result !== undefined).length;
    const errorCount = item.calls.filter(call => call.is_error).length;
    return (
      <div key={item.groupKey} className="agent-tool-group">
        <button
          className={`agent-tool-group-header${errorCount > 0 ? ' agent-tool-group-header--error' : ''}`}
          onClick={() => setExpandedGroups(prev => ({ ...prev, [item.groupKey]: !isExpanded }))}
        >
          <span className="agent-tool-call-name">{item.toolName}</span>
          <span className="agent-tool-group-count">x {item.calls.length}</span>
          {errorCount > 0 ? (
            <span className="agent-tool-call-status agent-tool-call-status--error">{errorCount} error</span>
          ) : doneCount === item.calls.length ? (
            <span className="agent-tool-call-status agent-tool-call-status--ok">done</span>
          ) : (
            <span className="agent-tool-call-status agent-tool-call-status--running">running</span>
          )}
          <span className="agent-tool-call-chevron">{isExpanded ? 'v' : '>'}</span>
        </button>
        {isExpanded && item.calls.map((tc, callIndex) =>
          renderAgentToolCall(msg, tc, `${item.groupKey}-${tc.call_id}-${callIndex}`, true),
        )}
      </div>
    );
  };

  const canLoadAgentRepairPrompt =
    agentRunNotice?.kind === 'error'
    && (agentMessages.length > 0 || agentToolCallCount > 0 || agentRunTrace.length > 0);

  const loadAgentRepairPrompt = () => {
    const failure = agentRunNotice?.text || sendError || 'Agent run failed.';
    setPromptText(`Repair the last Agent Mode run and continue from the last safe checkpoint.\n\nFailure:\n${failure}\n\nPlease inspect the current workspace state, preserve any completed file writes, and continue with the smallest safe next step.`);
    setCenterView('agent');
    setAgentSubMode('agent');
    setAgentRunNotice({
      kind: 'done',
      text: 'Repair prompt loaded in the Agent Console. Review it, then press Run Agent.',
    });
    setTimeout(() => promptTextareaRef.current?.focus(), 0);
  };

  const renderStartCodingCard = (kind: 'agent' | 'chat') => {
    if (activeIdeModels.length > 0) return null;
    return (
      <div className="ide-start-coding-card" data-testid="ide-start-coding-card">
        <strong>Start Coding</strong>
        <p>Choose a model, then use Chat Coding for draft files or Agent Mode for governed tool work.</p>
        <div className="ide-start-coding-actions">
          <button
            type="button"
            onClick={() => {
              setIdeLocalPopoverOpen(true);
              setIdeOnlinePopoverOpen(false);
              setIdeOpenRouterPopoverOpen(false);
              setIdePeerPopoverOpen(false);
            }}
          >
            Choose Local Model
          </button>
          <button
            type="button"
            onClick={() => {
              setIdeOnlinePopoverOpen(true);
              setIdeLocalPopoverOpen(false);
              setIdeOpenRouterPopoverOpen(false);
              setIdePeerPopoverOpen(false);
            }}
          >
            Choose API Model
          </button>
          <button
            type="button"
            onClick={() => {
              setCenterView('agent');
              setAgentSubMode(kind === 'agent' ? 'chat' : 'agent');
              setTimeout(() => promptTextareaRef.current?.focus(), 0);
            }}
          >
            {kind === 'agent' ? 'Use Chat Coding' : 'Use Agent Mode'}
          </button>
        </div>
      </div>
    );
  };

  const renderAgentConsole = (compact = false) => (
    <section className={`ide-agent-console${compact ? ' ide-agent-console--compact' : ''}`}>
      <div className="ide-agent-console-header">
        <div>
          <h3>{ideMode === 'conductor' ? 'Conductor Console' : 'Agent Console'}</h3>
          <p>{workspacePath || 'Open a workspace folder to run IDE automation.'}</p>
        </div>
        <div className="ide-agent-console-actions">
          <button className="ide-chat-export-btn" onClick={copyAgentConversation} disabled={agentMessages.length === 0}>
            {agentCopied ? 'Copied!' : 'Copy'}
          </button>
          <button className="ide-chat-export-btn ide-chat-export-btn--save" onClick={saveAgentConversation} disabled={agentMessages.length === 0}>
            {agentSaved ? 'Saved!' : 'Save MD'}
          </button>
          <button className={`ide-agent-mode-chip${agentAllowWrite ? ' on' : ''}`}>Write</button>
          <button className={`ide-agent-mode-chip${agentAllowTerminal ? ' on' : ''}`}>Run</button>
          <button className={`ide-agent-mode-chip${autoContinue ? ' on orange' : ''}`}>Autopilot</button>
        </div>
      </div>

      {activeToolCallingWarnings.length > 0 && (
        <div className="ide-tooling-warning">
          <strong>Tool-calling uncertain model requested.</strong>
          {activeToolCallingWarnings.map(({ model, warning }) => (
            <span key={model.id}>{model.display_name}: {warning}</span>
          ))}
          <small>{IDE_AUTOPILOT_TOOLING_GUIDANCE.slice(0, 3).join(' · ')}</small>
        </div>
      )}

      {agentRunNotice && (
        <div className={`ide-agent-run-notice ide-agent-run-notice--${agentRunNotice.kind}`}>
          <div className="ide-agent-run-notice__copy">
            <span>{agentRunNotice.text}</span>
            {chatOnlyModelPrompt && agentRunNotice.kind === 'error' && (
              <small>
                {chatOnlyModelPrompt.reason === 'marked'
                  ? `${chatOnlyModelPrompt.modelName} is currently remembered as Chat Coding only.`
                  : `Did ${chatOnlyModelPrompt.modelName} fail this Agent Mode test? You decide whether to remember it as Chat Coding only.`}
              </small>
            )}
          </div>
          <div className="ide-agent-run-notice__actions">
            {canLoadAgentRepairPrompt && (
              <button
                onClick={loadAgentRepairPrompt}
              >
                Load Repair Prompt
              </button>
            )}
            {chatOnlyModelPrompt && agentRunNotice.kind === 'error' && (
              <>
                <button
                  onClick={() => {
                    rememberChatOnlyModel(chatOnlyModelPrompt.modelId);
                    setAgentSubMode('chat');
                    setChatOnlyModelPrompt(null);
                    setIdeToolReadinessWarning(null);
                    setAgentRunNotice({
                      kind: 'done',
                      text: `${chatOnlyModelPrompt.modelName} will use Chat Coding until you clear that choice.`,
                    });
                  }}
                >
                  Use Chat Coding
                </button>
                <button
                  onClick={() => {
                    forgetChatOnlyModel(chatOnlyModelPrompt.modelId);
                    setChatOnlyModelPrompt(null);
                    setAgentRunNotice({
                      kind: 'done',
                      text: `${chatOnlyModelPrompt.modelName} can keep testing Agent Mode.`,
                    });
                  }}
                >
                  Keep Testing Agent Mode
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {sendError && (
        <div className="ide-agent-run-notice ide-agent-run-notice--error">
          <div className="ide-agent-run-notice__copy">
            <span>{sendError}</span>
          </div>
          <div className="ide-agent-run-notice__actions">
            <button type="button" onClick={() => setSendError(null)}>Dismiss</button>
          </div>
        </div>
      )}

      {activeIdeModels.length === 0 && (
        <div className="ide-start-coding-row">
          {renderStartCodingCard('agent')}
        </div>
      )}

      <div className="ide-agent-split">
        <div className="ide-agent-pane ide-agent-pane--conversation">
          <div className="ide-agent-pane-header">
            <span>Agent Conversation</span>
            <small>{agentMessages.length} messages</small>
          </div>
          <div className="ide-agent-message-list ide-agent-message-list--conversation">
            {agentMessages.length === 0 ? (
              <div className="ide-agent-console-empty">
                Ask the agent to work on this project. Selected project folder stays the tool root.
              </div>
            ) : (
              agentMessages.map(msg => {
                const noisyToolDump = msg.role === 'assistant' && looksLikeNoisyPrintedToolDump(msg.text);
                const speakerLabel = msg.role === 'user'
                  ? 'YOU'
                  : `${msg.modelName ?? msg.modelId ?? 'AGENT'}${msg.agentRole ? ` - ${msg.agentRole}` : ''}`;
                return (
                  <article key={msg.id} className={`ide-agent-console-message ${msg.role}`}>
                    <div className="ide-agent-console-message-head">
                      <span>{speakerLabel}</span>
                      <div className="ide-agent-message-head-actions">
                        {(msg.toolCalls ?? []).length > 0 && <span>{(msg.toolCalls ?? []).length} tool calls below</span>}
                        <button className="ide-agent-message-copy" onClick={() => copyAgentMessage(msg)}>Copy</button>
                      </div>
                    </div>
                    {noisyToolDump && (
                      <div className="ide-tooling-warning ide-tooling-warning--inline">
                        Autopilot detected a noisy local-model tool dump. Use a native tool-calling model such as DeepSeek V4 Flash, or let the guarded fallback retry with core tools only.
                      </div>
                    )}
                    <div className="ide-agent-console-text">{msg.text || (agentRunning && msg.role === 'assistant' ? 'Working...' : '(no text)')}</div>
                    {!agentRunning && msg.fileWrites && msg.fileWrites.length > 0 && (
                      <div className="ide-agent-file-queued">
                        {msg.fileWrites.length} file{msg.fileWrites.length === 1 ? '' : 's'} queued below
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>
        </div>

        <div className="ide-agent-pane ide-agent-pane--tools">
          <div className="ide-agent-pane-header">
            <span>Tool Calls</span>
            <small>{agentToolCallTotal} calls - {lastAgentSessionId || agentSessionIdRef.current || 'No active run'}</small>
          </div>
          <div className="ide-agent-tool-list">
            {agentToolCallTotal === 0 ? (
              ideTimelineItems.length === 0 ? (
                <p className="ide-world-empty">No tool calls yet. Tool details will appear here during agent runs.</p>
              ) : (
                ideTimelineItems.map(item => (
                  <div key={item.id} className="ide-agent-timeline-row">
                    <span>{item.kind}</span>
                    <strong>{item.label}</strong>
                    <small>{item.modelName ? `${item.modelName} - ` : ''}{Math.round(item.elapsedMs / 1000)}s {shortTraceDetail(item.detail)}</small>
                  </div>
                ))
              )
            ) : (
              agentMessages.map(msg => (
                (msg.toolCalls ?? []).length === 0 ? null : (
                  <div key={`tools-${msg.id}`} className="ide-agent-tool-message-group">
                    <div className="ide-agent-tool-message-label">
                      {msg.role === 'user'
                        ? 'User turn'
                        : `${msg.modelName ?? msg.modelId ?? 'Agent'}${msg.agentRole ? ` - ${msg.agentRole}` : ''}`}
                    </div>
                    {groupToolCalls(msg.toolCalls ?? [], msg.id).map((item, index) => renderAgentToolItem(msg, item, index))}
                  </div>
                )
              ))
            )}
          </div>
        </div>
      </div>

      {!compact && (
        <div className="ide-agent-console-input">
          <div className="ide-agent-reference-chips" aria-label="Agent prompt references">
            {IDE_REFERENCE_TOKENS.map(token => (
              <button key={token} type="button" onClick={() => insertPromptReferenceToken(token)}>
                {token}
              </button>
            ))}
          </div>
          <label className="ide-prompt-field">
            <span className="ide-prompt-field__label">{ideMode === 'conductor' ? 'Conductor prompt' : 'Agent Mode prompt'}</span>
            <span className="ide-prompt-field__hint">
              {ideMode === 'conductor'
                ? 'Conductor plans the work, assigns workers, audits results, and coordinates repair passes.'
                : 'Tool agents can read files, run approved commands, write files, and verify work.'}
            </span>
            <textarea
              ref={promptTextareaRef}
              className="ide-prompt-textarea ide-agent-prompt-textarea"
              value={promptText}
              onChange={e => updatePromptText(e.target.value)}
              placeholder={ideMode === 'conductor' ? 'Ask the Conductor to plan, assign, and verify IDE work...' : 'Tell the tool agent what to build, fix, inspect, or verify in this workspace...'}
              aria-label={ideMode === 'conductor' ? 'Conductor prompt for orchestrated IDE work' : 'Agent Mode prompt for workspace tool execution'}
              rows={3}
              onKeyDown={e => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  if (ideMode === 'conductor') {
                    handleSendPrompt();
                  } else {
                    handleSendAgentLoop();
                  }
                }
              }}
            />
          </label>
          <div className="ide-agent-console-run-row">
            <button
              className="ide-btn-hard-stop"
              data-testid="ide-hard-stop-all"
              onClick={handleHardStopAgents}
              disabled={hardStopBusy || !hasHardStopTarget}
              aria-label={hardStopBusy ? 'Stopping all active IDE agents' : 'Hard Stop All active IDE agents'}
              title={hasHardStopTarget ? 'Cancel active agents, Conductor workers, subagents, prompts, and pending approvals' : 'No active IDE agent session to stop'}
            >
              {hardStopBusy ? 'Stopping...' : 'Hard Stop All'}
            </button>
            <button
              className="ide-btn-primary"
              onClick={() => ideMode === 'conductor' ? handleSendPrompt() : handleSendAgentLoop()}
              disabled={!promptText.trim() || !workspacePath}
              aria-label={
                ideMode === 'conductor'
                  ? 'Send Conductor prompt for orchestrated IDE work'
                  : agentRunning
                  ? 'Inject message into running Agent Mode session'
                  : 'Run Agent Mode with workspace tools'
              }
              title={
                !workspacePath
                  ? 'Open a workspace folder before running IDE automation'
                  : !promptText.trim()
                  ? 'Enter a prompt before running'
                  : ideMode === 'conductor'
                  ? 'Run the Conductor with selected workers'
                  : 'Run Agent Mode with workspace tools'
              }
            >
              {ideMode === 'conductor' ? 'Run Conductor' : agentRunning ? 'Inject' : 'Run Agent'}
            </button>
          </div>
        </div>
      )}
    </section>
  );

  const renderPendingFileWrites = () => {
    const pending = collectPendingFileWrites();
    const unapplied = pending.filter(fw => !fw.applied);
    if (pending.length === 0) return null;
    return (
      <div className="ide-pending-writes ide-pending-writes--center">
        <div className="ide-pending-writes-header">
          <span>{t('idews.filesToApply', 'Files to Apply')}</span>
          <div className="ide-pending-writes-header-actions">
            {autoApply && <span className="ide-pending-writes-auto">AUTO</span>}
            {unapplied.length > 1 && !autoApply && (
              <button
                className="ide-btn-apply-all"
                onClick={handleApplyAllPending}
                disabled={!workspacePath}
                aria-label={`Apply all ${unapplied.length} pending file writes`}
                title={workspacePath ? t('idews.applyAllTitle', `Write all ${unapplied.length} pending files to disk at once`) : 'Open a workspace folder before applying files'}
              >
                {t('idews.applyAll', 'Apply All')} ({unapplied.length})
              </button>
            )}
          </div>
        </div>
        <div className="ide-pending-writes-list">
          {pending.map((fw, idx) => (
            <div key={idx} className={`ide-pending-write-row${fw.applied ? ' applied' : ''}${fw.applyError ? ' error' : ''}`}>
              {fw.inferred && !fw.applied ? (
                <input
                  className="ide-pending-write-path-input"
                  defaultValue={fw.path}
                  placeholder="relative/path/to/file.ts"
                  onBlur={e => { fw.path = e.target.value.trim() || fw.path; }}
                  onChange={e => { fw.path = e.target.value; }}
                  title="Edit path before applying - relative to workspace root"
                />
              ) : (
                <span className="ide-pending-write-path" title={fw.path}>
                  {fw.applied ? '✓ ' : ''}{fw.path}
                </span>
              )}
              <button
                className="ide-btn-apply-file"
                onClick={() => handleApplyFile(fw.msgId, fw.fileIdx, fw.path, fw.content, fw.source)}
                disabled={fw.applied || !workspacePath}
                aria-label={fw.applied ? `${fw.path} already applied` : fw.applyError ? `Retry applying ${fw.path}` : `Apply pending file ${fw.path}`}
                title={fw.applied ? 'Already written to disk' : `Write to ${fw.path}`}
              >
                {fw.applied ? t('idews.applied', 'Applied') : fw.applyError ? 'Retry' : fw.inferred ? 'Save' : t('idews.apply', 'Apply')}
              </button>
              {fw.applyError && (
                <span className="ide-pending-write-error" title={fw.applyError}>
                  {fw.applyError}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderChatCodingConsole = () => (
    <section className="ide-agent-console ide-agent-console--chat">
      <div className="ide-agent-console-header">
        <div>
          <h3>Chat Coding Console</h3>
          <p>
            {activeIdeModels.length > 0
              ? activeIdeModels.map(m => m.display_name).join(', ')
              : 'Choose one or more coding models above.'}
          </p>
        </div>
        <div className="ide-agent-console-actions">
          <button className={`ide-agent-mode-chip${autoApply ? ' on' : ''}`} onClick={toggleAutoApply}>
            Auto Apply
          </button>
          <DebugContextButton attached={debugContextAttached} onAttach={() => setDebugContextAttached(true)} onDetach={() => setDebugContextAttached(false)} />
        </div>
      </div>

      {sendError && (
        <div className="ide-agent-run-notice ide-agent-run-notice--error">
          <div className="ide-agent-run-notice__copy">
            <span>{sendError}</span>
          </div>
          <div className="ide-agent-run-notice__actions">
            <button type="button" onClick={() => setSendError(null)}>Dismiss</button>
          </div>
        </div>
      )}

      {activeIdeModels.length === 0 && (
        <div className="ide-start-coding-row">
          {renderStartCodingCard('chat')}
        </div>
      )}

      <div className="ide-agent-split ide-agent-split--chat">
        <div className="ide-agent-pane ide-agent-pane--conversation">
          <div className="ide-agent-pane-header">
            <span>Chat Coding Conversation</span>
            <small>{ideMessages.length} messages</small>
          </div>
          <div className="ide-agent-message-list ide-agent-message-list--conversation">
            {ideMessages.length === 0 ? (
              <div className="ide-agent-console-empty">
                Ask the selected coding model to explain, draft, or create files. File writes appear below before they are applied.
              </div>
            ) : (
              ideMessages.map(msg => (
                <article key={msg.id} className={`ide-agent-console-message ${msg.role === 'user' ? 'user' : 'assistant'}`}>
                  <div className="ide-agent-console-message-head">
                    <span>{msg.role === 'user' ? 'YOU' : (msg.modelName ?? msg.modelId ?? 'AI')}</span>
                    {msg.fileWrites && msg.fileWrites.length > 0 && (
                      <div className="ide-agent-message-head-actions">
                        <span>{msg.fileWrites.length} file{msg.fileWrites.length === 1 ? '' : 's'} queued</span>
                      </div>
                    )}
                  </div>
                  <div className="ide-agent-console-text">
                    {msg.streaming ? msg.content : stripFileBlocks(msg.content)}
                    {msg.streaming && !msg.content && <span className="ide-typing-cursor">▌</span>}
                    {msg.error && <p className="ide-chat-console-error">Error: {msg.error}</p>}
                  </div>
                </article>
              ))
            )}
          </div>
        </div>
      </div>

      {renderPendingFileWrites()}

      <div className="ide-agent-console-input">
        <div className="ide-agent-reference-chips" aria-label="Chat coding prompt references">
          {IDE_REFERENCE_TOKENS.map(token => (
            <button key={token} type="button" onClick={() => insertPromptReferenceToken(token)}>
              {token}
            </button>
          ))}
        </div>
        <label className="ide-prompt-field">
          <span className="ide-prompt-field__label">Chat Coding prompt</span>
          <span className="ide-prompt-field__hint">Chat Coding drafts answers and proposed file changes; apply files when you approve them.</span>
          <textarea
            ref={promptTextareaRef}
            className="ide-prompt-textarea ide-agent-prompt-textarea"
            value={promptText}
            onChange={e => updatePromptText(e.target.value)}
            placeholder="Ask Chat Coding to explain code, draft changes, or propose files for review..."
            aria-label="Chat Coding prompt for draft code assistance"
            rows={3}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                handleSendPrompt();
              }
            }}
          />
        </label>
        <div className="ide-agent-console-run-row">
          <button
            className="ide-btn-hard-stop"
            data-testid="ide-hard-stop-all"
            onClick={handleHardStopAgents}
            disabled={hardStopBusy || !hasHardStopTarget}
            aria-label={hardStopBusy ? 'Stopping all active IDE agents' : 'Hard Stop All active IDE agents'}
            title={hasHardStopTarget ? 'Cancel active agents, Conductor workers, subagents, prompts, and pending approvals' : 'No active IDE agent session to stop'}
          >
            {hardStopBusy ? 'Stopping...' : 'Hard Stop All'}
          </button>
          <div className="ide-chat-console-actions">
            {ideMessages.length > 0 && activeIdeModelIds.length >= 2 && !isExecuting && (
              <button className="ide-btn-continue" onClick={handleContinueIde}>
                Continue
              </button>
            )}
            {isExecuting ? (
              <button className="ide-btn-cancel" onClick={handleCancelIde}>Stop</button>
            ) : (
              <button
                className="ide-btn-primary"
                onClick={handleSendPrompt}
                disabled={isSending || !promptText.trim() || (boundaryEval?.is_valid === false)}
                aria-label="Send Chat Coding prompt for draft code assistance"
                title={isSending ? 'Chat Coding is sending now' : !promptText.trim() ? 'Enter a Chat Coding prompt before sending' : boundaryEval?.is_valid === false ? 'Prompt is blocked by workspace policy' : 'Send to selected Chat Coding models'}
              >
                {isSending ? 'Sending...' : 'Send'}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );

  const renderToolsPage = (view: 'tools' | 'source' = 'tools') => (
    <section className={`ide-tools-page${view === 'source' ? ' ide-tools-page--source-only' : ''}`}>
      <div className="ide-tools-page-header">
        <div>
          <h3>{view === 'source' ? 'Source Control' : 'Tools'}</h3>
          <p>
            {workspacePath
              ? (view === 'source' ? 'Review changes, stage files, inspect diffs, manage branches, and commit locally.' : workspacePath)
              : (view === 'source' ? 'Open a workspace folder to use source control.' : 'Open a workspace folder to manage IDE tools.')}
          </p>
        </div>
        <div className="ide-agent-console-actions">
          {view === 'source' ? (
            <button className="ide-chat-export-btn" onClick={refreshGitStatus} disabled={!workspacePath}>
              Refresh Git
            </button>
          ) : (
            <>
              <button className="ide-chat-export-btn" onClick={refreshSessionTools} disabled={sessionToolsLoading}>
                {sessionToolsLoading ? 'Refreshing...' : 'Refresh'}
              </button>
              <button className="ide-chat-export-btn" onClick={importSessionTool} disabled={!workspacePath}>
                Import
              </button>
            </>
          )}
        </div>
      </div>

      <div className="ide-tooling-summary-row">
        {activeIdeModels.length === 0 ? (
          <div className="ide-tooling-summary-card muted">No coding model selected</div>
        ) : (
          activeIdeModels.map(model => {
            const route = getIdeModelToolRoute(
              selectedIdeReadiness[model.id],
              model,
              chatOnlyModelIdsForRouting.has(model.id),
            );
            const warning = route.kind !== 'native_tool_agent';
            return (
              <div key={model.id} className={`ide-tooling-summary-card${warning ? ' warn' : ' ok'} ide-tooling-summary-card--${route.kind}`}>
                <strong>{model.display_name}</strong>
                <span>{route.roleLabel}</span>
                <small>{route.detail}</small>
              </div>
            );
          })
        )}
      </div>

      <div className="ide-world-panel-stack ide-world-panel-stack--center">
        <section className="ide-world-panel">
          <div className="ide-world-panel-header">
            <span>Agent Tools</span>
            <small>{sessionToolStatus ?? `${sessionTools.length} ready`}</small>
          </div>
          {sessionTools.length === 0 ? (
            <p className="ide-world-empty">No approved workspace/session tools yet.</p>
          ) : (
            <div className="ide-governed-tool-grid">
              {sessionTools.map(tool => (
                <div key={`${tool.session_id}:${tool.name}`} className="ide-tool-catalog-row">
                  <div>
                    <strong>{tool.name}</strong>
                    <span>{tool.description || 'Session-authored tool'}</span>
                    <small>{tool.trust_label || tool.source || 'session'} - v{tool.version || '0.1.0'} - {tool.hash ? `hash ${tool.hash.slice(0, 12)}` : 'hash pending'}</small>
                    <small>permissions: {(tool.permissions ?? ['workspace']).join(', ')} - tests: {(tool.tests ?? []).length}</small>
                  </div>
                  <div className="ide-tool-row-actions">
                    <button onClick={() => testSessionTool(tool)} disabled={!workspacePath}>Test</button>
                    <button onClick={() => setSessionToolEnabled(tool, !tool.enabled)}>
                      {tool.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button onClick={() => promoteSessionTool(tool)}>Promote</button>
                    <button onClick={() => promoteSessionTool(tool)} title="Write the current manifest back to the workspace package.">Update</button>
                    <button onClick={() => rollbackSessionTool(tool)} disabled={!workspacePath} title="Restore the latest workspace tool snapshot.">Rollback</button>
                    <button onClick={() => exportSessionTool(tool)}>Export</button>
                    <button onClick={() => revokeSessionTool(tool.name)}>Revoke</button>
                    <button onClick={() => deleteSessionTool(tool)} className="danger" disabled={!workspacePath}>Delete</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="ide-world-panel ide-project-memory-panel">
          <div className="ide-world-panel-header">
            <span>Project Memory</span>
            <small>{projectMemoryStatus ?? 'workspace scoped'}</small>
          </div>
          {projectMemoryEditing ? (
            <textarea
              className="ide-project-memory-editor"
              value={projectMemoryDraft}
              onChange={e => setProjectMemoryDraft(e.target.value)}
              spellCheck={false}
            />
          ) : (
            <pre className="ide-project-memory-preview">
              {projectMemoryText.trim() || 'No project memory yet.'}
            </pre>
          )}
          <div className="ide-world-panel-actions ide-project-memory-actions">
            <button onClick={loadProjectMemory} disabled={!workspacePath}>Reload</button>
            <button onClick={() => setProjectMemoryEditing(v => !v)} disabled={!workspacePath}>
              {projectMemoryEditing ? 'Preview' : 'Edit'}
            </button>
            <button onClick={() => saveProjectMemory()} disabled={!workspacePath || !projectMemoryEditing}>Save</button>
            <button onClick={archiveProjectMemory} disabled={!workspacePath || !projectMemoryText.trim()}>Archive</button>
            <button onClick={clearProjectMemory} disabled={!workspacePath}>Clear</button>
          </div>
        </section>

        <section className="ide-world-panel ide-git-panel">
          <div className="ide-world-panel-header">
            <span>Git</span>
            <small>{gitActionMessage || gitStatusMessage}</small>
          </div>
          <div className={`ide-git-setup-card${gitInstallStatus?.installed ? ' ide-git-setup-card--ready' : ' ide-git-setup-card--missing'}`}>
            <div>
              <strong>{gitInstallStatus?.installed ? 'Git ready' : 'Git setup'}</strong>
              <p>{gitInstallStatus?.setup_hint || 'Click Refresh Git to check local Git availability.'}</p>
              {gitInstallStatus?.installed && (
                <small>{gitInstallStatus.version || 'Git version unavailable'}{gitInstallStatus.executable_path ? ` - ${gitInstallStatus.executable_path}` : ''}</small>
              )}
            </div>
            <div className="ide-git-setup-actions">
              <button onClick={refreshGitStatus} disabled={!workspacePath}>Refresh Git</button>
              {!gitInstallStatus?.installed && (
                <button onClick={() => { setGitInstallOutput(''); setGitInstallApprovalOpen(true); }}>
                  Install Git…
                </button>
              )}
            </div>
          </div>
          <div className="ide-git-summary">
            <span>Branch <strong>{gitStatusSnapshot?.branch || '-'}</strong></span>
            <span>Dirty <strong>{gitStatusSnapshot?.dirty_count ?? 0}</strong></span>
            <span>Staged <strong>{gitStatusSnapshot?.staged_count ?? 0}</strong></span>
            <span>Unstaged <strong>{gitStatusSnapshot?.unstaged_count ?? 0}</strong></span>
            <span>Untracked <strong>{gitStatusSnapshot?.untracked_count ?? 0}</strong></span>
            <span>Conflicts <strong>{gitStatusSnapshot?.conflict_count ?? 0}</strong></span>
          </div>
          <div className="ide-git-controls ide-git-setup-controls">
            <button onClick={initializeGitRepository} disabled={!workspacePath || !gitInstallStatus?.installed || !!gitStatusSnapshot?.is_repo}>
              Initialize Repo
            </button>
            <button onClick={ensureStarterGitignore} disabled={!workspacePath}>
              Add Starter .gitignore
            </button>
            <button onClick={createLocalBackupCommit} disabled={!workspacePath || !gitInstallStatus?.installed}>
              Local Backup Commit
            </button>
          </div>
          <div className="ide-git-controls ide-git-identity-controls">
            <input
              value={gitIdentityName}
              onChange={e => setGitIdentityName(e.target.value)}
              placeholder="Git user.name"
              aria-label="Git user name"
              disabled={!gitStatusSnapshot?.is_repo}
            />
            <input
              value={gitIdentityEmail}
              onChange={e => setGitIdentityEmail(e.target.value)}
              placeholder="Git user.email"
              aria-label="Git user email"
              disabled={!gitStatusSnapshot?.is_repo}
            />
            <button onClick={saveGitIdentity} disabled={!gitStatusSnapshot?.is_repo || !gitIdentityName.trim() || !gitIdentityEmail.trim()}>
              Save Identity
            </button>
            <small>{gitIdentity?.user_name || gitIdentity?.user_email ? 'Local repo identity loaded' : 'Local commits use this repo identity'}</small>
          </div>
          <div className="ide-git-controls">
            <button onClick={refreshGitStatus} disabled={!workspacePath}>Refresh</button>
            <input
              value={gitCommitMessage}
              onChange={e => setGitCommitMessage(e.target.value)}
              placeholder="Commit message for staged files"
            />
            <button onClick={commitStagedGitFiles} disabled={!workspacePath || !gitStatusSnapshot?.is_repo || !gitCommitMessage.trim() || (gitStatusSnapshot?.staged_count ?? 0) === 0}>
              Commit Staged
            </button>
          </div>
          <div className="ide-git-controls">
            <select value={gitBranchName} onChange={e => setGitBranchName(e.target.value)} disabled={!gitStatusSnapshot?.is_repo || gitBranches.length === 0}>
              {gitBranches.length === 0 ? (
                <option value="">No branches loaded</option>
              ) : gitBranches.map(branch => (
                <option key={branch.name} value={branch.name}>{branch.current ? '* ' : ''}{branch.name}</option>
              ))}
            </select>
            <input
              value={gitBranchName}
              onChange={e => setGitBranchName(e.target.value)}
              placeholder="Branch name"
            />
            <button onClick={switchGitBranch} disabled={!workspacePath || !gitBranchName.trim()}>Switch</button>
            <button onClick={createGitBranch} disabled={!workspacePath || !gitBranchName.trim()}>Create</button>
          </div>
          {gitStatusSnapshot?.is_repo && (
            <div className="ide-git-remote-card">
              <div className="ide-git-remote-header">
                <div>
                  <strong>Remote / GitHub</strong>
                  <small>
                    {gitRemoteStatus?.has_remote
                      ? `${gitRemoteStatus.remotes.length} remote${gitRemoteStatus.remotes.length === 1 ? '' : 's'} configured`
                      : 'No remote configured'}
                    {gitRemoteStatus?.upstream_branch ? ` - upstream ${gitRemoteStatus.upstream_branch}` : ''}
                  </small>
                </div>
                <span className={gitPushPreflight?.safe ? 'ide-git-preflight-ok' : 'ide-git-preflight-warn'}>
                  {gitPushPreflight?.safe ? 'Push preflight clean' : 'Push preflight needs review'}
                </span>
              </div>

              <div className="ide-git-remote-tools">
                <span>Git {gitToolAvailability?.git_installed ? 'ready' : 'missing'}</span>
                <span>SSH {gitToolAvailability?.ssh_installed ? 'ready' : 'missing'}</span>
                <span>GitHub CLI {gitToolAvailability?.gh_installed ? 'ready' : 'missing'}</span>
                <span>Credentials {gitToolAvailability?.credential_helper || 'not detected'}</span>
              </div>

              {(gitRemoteStatus?.remotes.length ?? 0) > 0 && (
                <div className="ide-git-remote-list">
                  {gitRemoteStatus?.remotes.map(remote => (
                    <button
                      key={`${remote.name}:${remote.fetch_url}`}
                      type="button"
                      onClick={() => {
                        setGitRemoteName(remote.name);
                        setGitRemoteUrl(remote.push_url || remote.fetch_url);
                      }}
                    >
                      <strong>{remote.name}</strong>
                      <span>{remote.owner_repo || remote.host || remote.kind}</span>
                      <small>{remote.push_url || remote.fetch_url}</small>
                    </button>
                  ))}
                </div>
              )}

              <div className="ide-git-controls ide-git-remote-controls">
                <input
                  value={gitRemoteName}
                  onChange={e => setGitRemoteName(e.target.value)}
                  placeholder="origin"
                  aria-label="Git remote name"
                  disabled={gitRemoteActionRunning}
                />
                <input
                  value={gitRemoteUrl}
                  onChange={e => setGitRemoteUrl(e.target.value)}
                  placeholder="https://github.com/owner/repo.git"
                  aria-label="Git remote URL"
                  disabled={gitRemoteActionRunning}
                />
                <button onClick={saveGitRemote} disabled={!gitRemoteUrl.trim() || gitRemoteActionRunning}>Save Remote</button>
              </div>

              <div className="ide-git-controls ide-git-remote-action-row">
                <button onClick={fetchGitRemote} disabled={!gitRemoteStatus?.has_remote || gitRemoteActionRunning}>Fetch</button>
                <button onClick={pullGitCurrent} disabled={!gitRemoteStatus?.upstream_branch || gitRemoteActionRunning || (gitStatusSnapshot?.dirty_count ?? 0) > 0}>Pull FF</button>
                <button onClick={pushGitCurrent} disabled={!gitRemoteStatus?.has_remote || gitRemoteActionRunning || gitPushPreflight?.safe === false}>Push</button>
                <button onClick={openGitHubPullRequest} disabled={!getGitHubPullRequestUrl() || gitRemoteActionRunning}>Open PR</button>
                <span>
                  Ahead <strong>{gitRemoteStatus?.ahead ?? '-'}</strong> / Behind <strong>{gitRemoteStatus?.behind ?? '-'}</strong>
                </span>
              </div>

              <div className="ide-github-pr-card">
                <div className="ide-github-pr-header">
                  <strong>GitHub PR</strong>
                  <span>{gitHubTokenStatus?.configured ? `Token saved ${gitHubTokenStatus.key_hint || ''}` : 'Token optional'}</span>
                </div>
                <small>
                  {gitHubTokenStatus?.setup_hint || 'Save a token only if you want More AI to create pull requests directly.'}
                </small>
                <div className="ide-git-controls ide-github-token-row">
                  <input
                    type="password"
                    value={gitHubTokenDraft}
                    onChange={e => setGitHubTokenDraft(e.target.value)}
                    placeholder="GitHub token (optional)"
                    aria-label="GitHub token for pull request creation"
                    disabled={gitPrActionRunning || gitHubTokenStatus?.key_store_available === false}
                  />
                  <button
                    onClick={saveGitHubToken}
                    disabled={!gitHubTokenDraft.trim() || gitPrActionRunning || gitHubTokenStatus?.key_store_available === false}
                  >
                    Save Token
                  </button>
                  <button
                    onClick={clearGitHubToken}
                    disabled={!gitHubTokenStatus?.configured || gitPrActionRunning}
                  >
                    Clear Token
                  </button>
                </div>
                <div className="ide-git-controls ide-github-pr-row">
                  <input
                    value={gitPrTitle}
                    onChange={e => setGitPrTitle(e.target.value)}
                    placeholder={`PR title for ${gitStatusSnapshot?.branch || 'current branch'}`}
                    aria-label="GitHub pull request title"
                    disabled={gitPrActionRunning}
                  />
                  <label className="ide-github-draft-toggle">
                    <input
                      type="checkbox"
                      checked={gitPrDraft}
                      onChange={e => setGitPrDraft(e.target.checked)}
                      disabled={gitPrActionRunning}
                    />
                    Draft
                  </label>
                  <button
                    onClick={createGitHubPullRequest}
                    disabled={!gitHubTokenStatus?.configured || gitPrActionRunning || !gitRemoteStatus?.has_remote}
                  >
                    Create PR
                  </button>
                </div>
                <textarea
                  className="ide-github-pr-body"
                  value={gitPrBody}
                  onChange={e => setGitPrBody(e.target.value)}
                  placeholder="Optional PR description"
                  aria-label="GitHub pull request description"
                  disabled={gitPrActionRunning}
                />
              </div>

              {gitPushPreflight && !gitPushPreflight.safe && (
                <div className="ide-git-preflight-panel">
                  <strong>Push blocked until these tracked files are removed or ignored</strong>
                  {gitPushPreflight.warnings.map(warning => <p key={warning}>{warning}</p>)}
                  {[...gitPushPreflight.blocked_paths, ...gitPushPreflight.oversized_paths].slice(0, 12).map(path => (
                    <code key={path}>{path}</code>
                  ))}
                </div>
              )}
            </div>
          )}
          {!gitStatusSnapshot?.is_repo ? (
            <p className="ide-world-empty">This workspace is not a Git repository.</p>
          ) : gitStatusSnapshot.dirty_count === 0 ? (
            <p className="ide-world-empty">Working tree is clean.</p>
          ) : (
            <div className="ide-git-file-groups">
              {(['conflict', 'staged', 'unstaged', 'untracked'] as const).map(bucket => (
                gitFilesByBucket[bucket].length === 0 ? null : (
                  <div key={bucket} className={`ide-git-file-group ide-git-file-group--${bucket}`}>
                    <strong>{bucket}</strong>
                    {gitFilesByBucket[bucket].slice(0, 12).map(file => (
                      <div
                        key={`${bucket}:${file.path}:${file.index_status}:${file.worktree_status}`}
                        className="ide-git-file-row"
                      >
                        <button
                          className="ide-git-file-main"
                          onClick={() => {
                            const sep = workspacePath?.includes('/') && !workspacePath.includes('\\') ? '/' : '\\';
                            if (workspacePath && sep) {
                              const fullPath = `${workspacePath}${sep}${file.path.replace(/\//g, sep)}`;
                              setActiveFile({ name: basename(file.path), path: fullPath, is_dir: false, size: null });
                              setCenterView('editor');
                            }
                          }}
                        >
                          <span>{file.path}</span>
                          <small>{file.index_status}{file.worktree_status}</small>
                        </button>
                        <div className="ide-git-file-actions">
                          <button onClick={() => showGitDiff(file)}>Diff</button>
                          {file.bucket !== 'staged' && <button onClick={() => stageGitFile(file)}>Stage</button>}
                          {file.bucket === 'staged' && <button onClick={() => unstageGitFile(file)}>Unstage</button>}
                          <button onClick={() => discardGitFile(file)} className="danger">Discard</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ))}
            </div>
          )}
          {gitDiffText && (
            <div className="ide-git-diff-panel">
              <div className="ide-git-diff-header">
                <strong>{gitDiffPath}</strong>
                <div>
                  <button className={gitDiffMode === 'inline' ? 'active' : ''} onClick={() => setGitDiffMode('inline')}>Inline</button>
                  <button className={gitDiffMode === 'side_by_side' ? 'active' : ''} onClick={() => setGitDiffMode('side_by_side')}>Side by Side</button>
                  <button onClick={() => { setGitDiffText(''); setGitDiffPath(''); }}>Close</button>
                </div>
              </div>
              {gitDiffMode === 'inline' ? (
                <pre className="ide-git-diff-inline">{gitDiffText}</pre>
              ) : (
                <div className="ide-git-diff-side">
                  {diffRowsFromUnified(gitDiffText).slice(0, 240).map((row, index) => (
                    <div key={`${row.kind}:${index}`} className={`ide-git-diff-side-row ide-git-diff-side-row--${row.kind}`}>
                      <pre>{row.left}</pre>
                      <pre>{row.right}</pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="ide-world-panel ide-search-panel">
          <div className="ide-world-panel-header">
            <span>Search / Replace</span>
            <small>{workspaceSearchStatus}</small>
          </div>
          <div className="ide-search-controls">
            <input
              value={workspaceSearchQuery}
              onChange={e => setWorkspaceSearchQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void runWorkspaceSearch(); }}
              placeholder="Find in workspace"
            />
            <input
              value={workspaceReplaceText}
              onChange={e => setWorkspaceReplaceText(e.target.value)}
              placeholder="Replace with"
            />
            <input
              value={workspaceSearchInclude}
              onChange={e => setWorkspaceSearchInclude(e.target.value)}
              placeholder="include: *.ts,src/*"
            />
            <input
              value={workspaceSearchExclude}
              onChange={e => setWorkspaceSearchExclude(e.target.value)}
              placeholder="exclude: node_modules,.git"
            />
          </div>
          <div className="ide-search-toggles">
            <label><input type="checkbox" checked={workspaceSearchCase} onChange={e => setWorkspaceSearchCase(e.target.checked)} /> Case</label>
            <label><input type="checkbox" checked={workspaceSearchWholeWord} onChange={e => setWorkspaceSearchWholeWord(e.target.checked)} /> Word</label>
            <label><input type="checkbox" checked={workspaceSearchRegex} onChange={e => setWorkspaceSearchRegex(e.target.checked)} /> Regex</label>
            <button onClick={runWorkspaceSearch} disabled={!workspacePath || !workspaceSearchQuery.trim()}>Search</button>
            <button onClick={replaceAllWorkspaceSearchResults} disabled={!workspacePath || workspaceSearchResults.length === 0}>Replace All</button>
          </div>
          {workspaceSearchResults.length === 0 ? (
            <p className="ide-world-empty">No search results.</p>
          ) : (
            <div className="ide-search-results">
              {workspaceSearchResults.slice(0, 80).map((result, index) => (
                <div key={`${result.path}:${result.start}:${index}`} className="ide-search-result-row">
                  <button onClick={() => openWorkspaceSearchResult(result)}>
                    <strong>{result.name}</strong>
                    <span>{relativePathForWorkspaceResult(result.path)}:{result.line}:{result.column}</span>
                    <small>{result.preview}</small>
                  </button>
                  <button onClick={() => previewWorkspaceReplacement(result)} disabled={!workspacePath}>
                    Preview
                  </button>
                </div>
              ))}
            </div>
          )}
          {workspaceReplacePreview && (
            <div className="ide-replace-preview">
              <div className="ide-world-panel-header">
                <span>Replace Preview</span>
                <small>{relativePathForWorkspaceResult(workspaceReplacePreview.result.path)}:{workspaceReplacePreview.result.line}</small>
              </div>
              <pre className="before">{workspaceReplacePreview.before}</pre>
              <pre className="after">{workspaceReplacePreview.after}</pre>
              <div className="ide-world-panel-actions">
                <button onClick={() => replaceWorkspaceSearchResult(workspaceReplacePreview.result)}>Apply Replacement</button>
                <button onClick={() => setWorkspaceReplacePreview(null)}>Cancel</button>
              </div>
            </div>
          )}
        </section>

        <section className="ide-world-panel ide-task-board-panel">
          <div className="ide-world-panel-header">
            <span>Task Board</span>
            <small>{ideTaskBoard.length} durable task{ideTaskBoard.length === 1 ? '' : 's'}</small>
          </div>
          <div className="ide-world-panel-actions ide-project-memory-actions">
            <button onClick={promoteLatestPromptToTask} disabled={!workspacePath}>Promote Latest Prompt</button>
          </div>
          {ideTaskBoard.length === 0 ? (
            <p className="ide-world-empty">No durable IDE tasks yet.</p>
          ) : (
            <div className="ide-task-board-list">
              {ideTaskBoard.slice(0, 20).map(task => (
                <div key={task.id} className={`ide-task-card ide-task-card--${task.status}`}>
                  <div className="ide-task-card-header">
                    <strong>{task.title}</strong>
                    <select value={task.status} onChange={e => updateIdeTaskStatus(task.id, e.target.value as IdeTaskRecord['status'])}>
                      <option value="planned">planned</option>
                      <option value="running">running</option>
                      <option value="blocked">blocked</option>
                      <option value="needs_review">needs review</option>
                      <option value="done">done</option>
                    </select>
                  </div>
                  <small>Updated {task.updatedAt.slice(0, 19).replace('T', ' ')}</small>
                  {task.files.length > 0 && <span>Files: {task.files.slice(0, 4).map(basename).join(', ')}</span>}
                  {task.commands.length > 0 && <span>Commands: {task.commands.slice(0, 2).join(' | ')}</span>}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="ide-world-panel ide-flight-recorder-panel">
          <div className="ide-world-panel-header">
            <span>Flight Recorder</span>
            <small>{lastAgentSessionId ? `.more_ai/agent-traces/${lastAgentSessionId}.json` : 'session scoped'}</small>
          </div>
          {ideTimelineItems.length === 0 ? (
            <p className="ide-world-empty">Run an agent to record tool calls, phases, timing, and failure context.</p>
          ) : (
            <div className="ide-flight-recorder-list">
              {ideTimelineItems.slice(0, 12).map(item => (
                <div key={`flight-${item.id}`} className="ide-agent-timeline-row">
                  <span>{item.kind}</span>
                  <strong>{item.label}</strong>
                  <small>{item.modelName ? `${item.modelName} - ` : ''}{Math.round(item.elapsedMs / 1000)}s {shortTraceDetail(item.detail)}</small>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="ide-world-panel ide-visual-evidence-panel">
          <div className="ide-world-panel-header">
            <span>Visual Evidence</span>
            <small>{visualEvidenceStatus}</small>
          </div>
          <div className="ide-world-panel-actions">
            <button onClick={registerVisualEvidence} disabled={!workspacePath}>Register Screenshot</button>
            <button
              onClick={() => {
                const latest = visualEvidenceItems[visualEvidenceItems.length - 1];
                if (latest) setActiveFile({ name: basename(latest.path), path: latest.path, is_dir: false, size: null });
              }}
              disabled={visualEvidenceItems.length === 0}
            >
              Open Latest
            </button>
            <button onClick={compareLatestVisualEvidence} disabled={visualEvidenceItems.length < 2}>
              Compare Last Two
            </button>
          </div>
          {visualCompareItems.length === 2 && (
            <div className="ide-visual-compare">
              {visualCompareItems.map((item, index) => (
                <figure key={`compare-${item.id}`}>
                  <img src={convertFileSrc(item.path)} alt={basename(item.path)} />
                  <figcaption>{index === 0 ? 'Before' : 'After'} - {basename(item.path)}</figcaption>
                </figure>
              ))}
            </div>
          )}
          {visualEvidenceItems.length === 0 ? (
            <p className="ide-world-empty">No screenshots registered yet. UI agents can cite these before marking visual work complete.</p>
          ) : (
            <div className="ide-visual-evidence-grid">
              {visualEvidenceItems.slice(-4).reverse().map(item => (
                <div key={item.id} className="ide-visual-evidence-card">
                  <img src={convertFileSrc(item.path)} alt={basename(item.path)} />
                  <strong>{basename(item.path)}</strong>
                  <small>{item.viewport} - {item.timestamp.slice(0, 19).replace('T', ' ')}</small>
                  <input
                    value={item.labels.join(', ')}
                    onChange={e => updateVisualEvidenceLabels(item.id, e.target.value)}
                    placeholder="blank screen, overflow, overlap..."
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="ide-world-panel ide-visual-rule-auditor-panel">
          <div className="ide-world-panel-header">
            <span>Visual UI Rule Auditor</span>
            <small>{visualUiAuditStatus}</small>
          </div>
          <div className="ide-world-panel-actions">
            <button onClick={runVisualUiRuleAudit}>Run UI Scan</button>
          </div>
          <div className="ide-conformance-matrix">
            {visualUiAuditIssues.length === 0 ? (
              <div><strong>Ready</strong><span>Run a scan to check clipping, overlap, viewport overflow, and tap-target size.</span></div>
            ) : visualUiAuditIssues.map(issue => (
              <div key={issue.id} className={`ide-visual-audit-issue ide-visual-audit-issue--${issue.severity}`}>
                <strong>{issue.label}</strong>
                <span>{issue.detail}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="ide-world-panel ide-governance-panel">
          <div className="ide-world-panel-header">
            <span>Governance</span>
            <small>{governanceOverrideStatus}</small>
          </div>
          <div className="ide-rule-chip-row">
            <span>Network: governed</span>
            <span>Destructive actions: confirm</span>
            <span>Workspace boundary: recursive inside root</span>
            <span>Local models: compact hints</span>
          </div>
          <div className="ide-governance-sop">
            <strong>IDE SOP</strong>
            <p>Inspect the open project root, use file tools for discovery, make real edits, run the narrowest useful check, record blockers and next steps.</p>
          </div>
          <textarea
            className="ide-governance-override"
            value={governanceOverrideDraft}
            onChange={e => setGovernanceOverrideDraft(e.target.value)}
            placeholder="Workspace-only governance override or project convention..."
          />
          <div className="ide-world-panel-actions ide-project-memory-actions">
            <button onClick={saveGovernanceOverride} disabled={!workspacePath}>Save Override</button>
            <button onClick={() => { setGovernanceOverrideDraft(''); setGovernanceOverrideStatus('Cleared draft'); }} disabled={!workspacePath}>Clear Draft</button>
          </div>
        </section>

        <section className="ide-world-panel ide-snippets-panel">
          <div className="ide-world-panel-header">
            <span>Snippets</span>
            <small>{IDE_PROJECT_SNIPPETS.length} project starters</small>
          </div>
          <div className="ide-snippet-grid">
            {IDE_PROJECT_SNIPPETS.map(snippet => (
              <div key={snippet.id} className="ide-snippet-card">
                <strong>{snippet.label}</strong>
                <p>{snippet.prompt}</p>
                <div className="ide-world-panel-actions">
                  <button
                    onClick={() => {
                      setPromptText(prev => prev.trim() ? `${prev.trim()}\n\n${snippet.prompt}` : snippet.prompt);
                      setCenterView('agent');
                    }}
                    disabled={!workspacePath}
                  >
                    Use
                  </button>
                  <button onClick={() => navigator.clipboard.writeText(snippet.prompt).catch(() => {})}>
                    Copy
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="ide-world-panel">
          <div className="ide-world-panel-header">
            <span>Governed Catalog</span>
            <small>{GOVERNED_IDE_TOOL_CATALOG.length} groups</small>
          </div>
          <div className="ide-governed-tool-grid">
            {GOVERNED_IDE_TOOL_CATALOG.map(row => (
              <div key={row.group} className="ide-tool-catalog-row">
                <div>
                  <strong>{row.group}</strong>
                  <span>{row.tools}</span>
                  <small>{row.detail}</small>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="ide-world-panel">
          <div className="ide-world-panel-header">
            <span>Workspace Health</span>
            <small>{workspaceHealthItems.filter(item => item.status === 'ok').length}/{workspaceHealthItems.length} OK</small>
          </div>
          <div className="ide-health-grid">
            {workspaceHealthItems.map(item => (
              <div key={item.id} className={`ide-health-item ide-health-item--${item.status}`}>
                <strong>{item.label}</strong>
                <span>{item.detail}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="ide-world-panel ide-project-health-panel">
          <div className="ide-world-panel-header">
            <span>Project Health</span>
            <small>{projectHealthSummary.packageManager}</small>
          </div>
          <div className="ide-project-health-grid">
            <div>
              <strong>Dependencies</strong>
              <span>{projectHealthSummary.dependencyFiles.join(', ') || 'No root dependency file detected'}</span>
            </div>
            <div>
              <strong>Build</strong>
              <span>{projectHealthSummary.buildCommands.join(' | ') || 'No likely build command detected'}</span>
            </div>
            <div>
              <strong>Test</strong>
              <span>{projectHealthSummary.testCommands.join(' | ') || 'No likely test command detected'}</span>
            </div>
            <div>
              <strong>Entry Points</strong>
              <span>{projectHealthSummary.likelyEntryPoints.join(', ') || 'No common entry point at root'}</span>
            </div>
          </div>
        </section>

        <section className="ide-world-panel ide-problems-panel">
          <div className="ide-world-panel-header">
            <span>Problems</span>
            <small>
              {diagnosticCounts.error} errors - {diagnosticCounts.warning} warnings
            </small>
          </div>
          <div className="ide-problems-summary">
            <span className="ide-problem-count ide-problem-count--error">{diagnosticCounts.error} errors</span>
            <span className="ide-problem-count ide-problem-count--warning">{diagnosticCounts.warning} warnings</span>
            <span className="ide-problem-count">{diagnosticCounts.info + diagnosticCounts.hint} info</span>
          </div>
          {allIdeDiagnostics.length === 0 ? (
            <p className="ide-world-empty">No Monaco or terminal diagnostics for the active file/session.</p>
          ) : (
            <div className="ide-problems-list">
              {allIdeDiagnostics.slice(0, 40).map((diagnostic, index) => (
                <button
                  key={`${diagnostic.severity}:${diagnostic.line}:${diagnostic.column}:${index}`}
                  className={`ide-problem-row ide-problem-row--${diagnostic.severity}`}
                  onClick={() => setCenterView('editor')}
                  title="Open active file in the editor"
                >
                  <strong>{diagnostic.severity}</strong>
                  <span>{activeFile?.name || 'Active file'}:{diagnostic.line}:{diagnostic.column}</span>
                  <small>{diagnostic.source || 'Monaco'}{diagnostic.code ? ` ${diagnostic.code}` : ''}</small>
                  <p>{diagnostic.message}</p>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="ide-world-panel">
          <div className="ide-world-panel-header">
            <span>Tool Conformance</span>
            <small>{activeToolCallingWarnings.length > 0 ? 'Fallback active' : 'Native path ready'}</small>
          </div>
          <div className="ide-conformance-matrix">
            {LOCAL_TOOL_CALL_CONFORMANCE.map(item => (
              <div key={item.label}>
                <strong>{item.label}</strong>
                <span>{item.detail}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="ide-world-panel ide-confidence-panel">
          <div className="ide-world-panel-header">
            <span>Build Confidence</span>
            <small>{buildConfidence.score}/100</small>
          </div>
          <div className="ide-confidence-meter" aria-label={`Build confidence ${buildConfidence.score} out of 100`}>
            <span style={{ width: `${buildConfidence.score}%` }} />
          </div>
          <ul className="ide-confidence-reasons">
            {buildConfidence.reasons.slice(0, 5).map(reason => <li key={reason}>{reason}</li>)}
          </ul>
        </section>

        <section className="ide-world-panel ide-capability-planner-panel">
          <div className="ide-world-panel-header">
            <span>Cost / Capability Planner</span>
            <small>cheap first</small>
          </div>
          <p>{capabilityPlanner}</p>
        </section>

        <section className="ide-world-panel ide-model-competency-panel">
          <div className="ide-world-panel-header">
            <span>Agent Competency Profiles</span>
            <small>{Object.keys(modelCompetencyProfiles).length} tracked</small>
          </div>
          {Object.keys(modelCompetencyProfiles).length === 0 ? (
            <p className="ide-world-empty">Run the agent a few times to build real model outcome history.</p>
          ) : (
            <div className="ide-model-competency-list">
              {Object.values(modelCompetencyProfiles)
                .sort((a, b) => b.runs - a.runs)
                .slice(0, 8)
                .map(profile => {
                  const toolRate = profile.runs > 0 ? Math.round((profile.toolRuns / profile.runs) * 100) : 0;
                  const editRate = profile.runs > 0 ? Math.round((profile.editRuns / profile.runs) * 100) : 0;
                  const stallRate = profile.runs > 0 ? Math.round((profile.stoppedEarly / profile.runs) * 100) : 0;
                  return (
                    <div key={profile.modelName} className="ide-model-competency-row">
                      <strong>{profile.modelName}</strong>
                      <span>{profile.runs} runs - {toolRate}% tool - {editRate}% edit - {stallRate}% stalled</span>
                      <small>avg {profile.avgToolCalls} tool calls - errors {profile.errors} - last {profile.lastSeen.slice(0, 10)}</small>
                    </div>
                  );
                })}
            </div>
          )}
        </section>

        <section className="ide-world-panel ide-codebase-memory-panel">
          <div className="ide-world-panel-header">
            <span>Ask the Codebase Memory Graph</span>
            <small>{ideTaskBoard.length} tasks - {projectHealthSummary.dependencyFiles.length} roots</small>
          </div>
          <div className="ide-codebase-memory-grid">
            <div><strong>Modules</strong><span>{projectHealthSummary.likelyEntryPoints.join(', ') || 'Open files to build a module map.'}</span></div>
            <div><strong>Decisions</strong><span>{projectMemoryText.includes('Important files:') ? 'Captured in project memory.' : 'No durable decision notes yet.'}</span></div>
            <div><strong>Failure Points</strong><span>{Object.values(modelCompetencyProfiles).some(p => p.stoppedEarly > 0) ? 'Model stalls detected in competency profiles.' : 'No recurring IDE failures recorded yet.'}</span></div>
            <div><strong>Next Work</strong><span>{ideTaskBoard.find(task => task.status !== 'done')?.title || 'Promote a prompt into the task board.'}</span></div>
          </div>
        </section>

        <section className="ide-world-panel ide-approval-simulator-panel">
          <div className="ide-world-panel-header">
            <span>Human Approval Simulator</span>
            <small>before asking Doug</small>
          </div>
          <p>
            {agentAllowWrite && agentAllowTerminal
              ? 'Agent has write and command permissions for the open workspace. It should continue unless a boundary, destructive action, or missing external credential blocks it.'
              : `Exact missing approval: ${!agentAllowWrite ? 'enable Write files' : ''}${!agentAllowWrite && !agentAllowTerminal ? ' and ' : ''}${!agentAllowTerminal ? 'enable Run commands' : ''}.`}
          </p>
        </section>
      </div>
    </section>
  );

  const renderPluginsPage = () => (
    <section className="ide-tools-page ide-plugins-page">
      <div className="ide-tools-page-header">
        <div>
          <h3>Plugins</h3>
          <p>{workspacePath ? '.more_ai/tools/*.tool.json' : 'Open a workspace folder to manage plugin packages.'}</p>
        </div>
        <div className="ide-agent-console-actions">
          <button className="ide-chat-export-btn" onClick={importSessionTool} disabled={!workspacePath}>
            Import Workspace
          </button>
          <button className="ide-chat-export-btn" onClick={() => setCommandPaletteOpen(true)}>
            Command Palette
          </button>
        </div>
      </div>

      <div className="ide-plugin-grid">
        <section className="ide-world-panel">
          <div className="ide-world-panel-header">
            <span>Workspace Packages</span>
            <small>{sessionTools.length}</small>
          </div>
          {sessionTools.length === 0 ? (
            <p className="ide-world-empty">No workspace tool packages loaded.</p>
          ) : (
            <div className="ide-governed-tool-grid">
              {sessionTools.map(tool => (
                <div key={`plugin-${tool.session_id}:${tool.name}`} className="ide-tool-catalog-row">
                  <div>
                    <strong>{tool.name}</strong>
                    <span>{tool.description || 'Workspace tool package'}</span>
                    <small>{tool.trust_label || tool.source || 'session'} - v{tool.version || '0.1.0'} - {tool.hash ? `hash ${tool.hash.slice(0, 12)}` : 'hash pending'}</small>
                    <small>permissions: {(tool.permissions ?? ['workspace']).join(', ')} - changelog: {tool.changelog || 'none'}</small>
                  </div>
                  <div className="ide-tool-row-actions">
                    <button onClick={() => testSessionTool(tool)} disabled={!workspacePath}>Test</button>
                    <button onClick={() => setSessionToolEnabled(tool, !tool.enabled)}>
                      {tool.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button onClick={() => promoteSessionTool(tool)}>Promote</button>
                    <button onClick={() => promoteSessionTool(tool)} title="Write the current manifest back to the workspace package.">Update</button>
                    <button onClick={() => rollbackSessionTool(tool)} disabled={!workspacePath} title="Restore the latest workspace tool snapshot.">Rollback</button>
                    <button onClick={() => exportSessionTool(tool)}>Export</button>
                    <button onClick={() => revokeSessionTool(tool.name)}>Revoke</button>
                    <button onClick={() => deleteSessionTool(tool)} className="danger" disabled={!workspacePath}>Delete</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="ide-world-panel">
          <div className="ide-world-panel-header">
            <span>Trust</span>
            <small>Local first</small>
          </div>
          <div className="ide-conformance-matrix">
            <div><strong>Local</strong><span>Saved under the open workspace.</span></div>
            <div><strong>Imported</strong><span>Loaded into the current session for review.</span></div>
            <div><strong>Revoked</strong><span>Removed from active session tools.</span></div>
            <div><strong>Promoted</strong><span>Persisted as a workspace package.</span></div>
          </div>
        </section>
      </div>
    </section>
  );

  return (
    <div className="ide-container" data-testid="ide-workspace">
      {govValid === false && (
        <div className="ide-gov-banner">
          ⚠️ {t('idews.govInvalid', 'Governance invalid — execution blocked')}
        </div>
      )}

      {localConflictMsg && (
        <div className="local-conflict-banner" role="alert">
          <span>{localConflictMsg}</span>
          <button className="local-conflict-dismiss" onClick={() => setLocalConflictMsg(null)} aria-label="Dismiss">✕</button>
        </div>
      )}

      {/* ── IDE Model Bar ── */}
      <div className={`ide-model-band-shell${modelBandCollapsed ? ' ide-model-band-shell--collapsed' : ''}`}>
        <div className="ide-model-band-header">
          <button
            className="ide-model-band-toggle"
            onClick={() => setModelBandCollapsed(v => !v)}
            title={modelBandCollapsed ? 'Show LLM model selector' : 'Hide LLM model selector'}
          >
            {modelBandCollapsed ? '>' : 'v'}
          </button>
          <span className="ide-model-band-title">LLM Coding Model</span>
          <span className="ide-model-band-summary">
            {activeIdeModels.length > 0
              ? `${activeIdeModels.length} selected${activeIdeAssistantCount !== activeIdeModels.length ? ` / ${activeIdeAssistantCount} assistants` : ''}: ${activeIdeModels.map(m => m.display_name).join(', ')}`
              : 'No coding model selected'}
          </span>
          <button className="ide-model-band-command-btn" onClick={() => setCommandPaletteOpen(true)} title="Command palette (Ctrl+Shift+P)">
            Ctrl+Shift+P
          </button>
        </div>
        {!modelBandCollapsed && (
          <>
      <div className="ide-model-bar" ref={ideBarRef}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginRight: '12px' }}
          onMouseEnter={handleBeeEnter} onMouseLeave={handleBeeLeave} onClick={handleBeeLeave}>
          <EasySwarmLocalButton workspaceContext="ide" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flexShrink: 0, alignItems: 'center' }}>
            <img src={theBeeImg} alt="" style={{ width: 33, height: 33, objectFit: 'contain', pointerEvents: 'none' }} />
            <img src={theBeeImg} alt="" style={{ width: 33, height: 33, objectFit: 'contain', pointerEvents: 'none', transform: 'scaleX(-1)' }} />
            <button
              title={beeSound ? t('chat.beeSoundOff', 'Mute swarm sound') : t('chat.beeSoundOn', 'Unmute swarm sound')}
              onClick={toggleBeeSound}
              style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, padding: 0, lineHeight: 1, opacity: beeSound ? 0.55 : 0.35, pointerEvents: 'all', userSelect: 'none' }}
            >
              {beeSound ? '🔊' : '🔇'}
            </button>
          </div>
          <FullSwarmButton workspaceContext="ide" />
        </div>
        <span className="ide-model-bar-label" title={t('idews.selectLlmTitle', 'Select the primary local LLM used for code generation and file writes')}>{t('idews.llmCodingModel', 'LLM Coding Model')}</span>

        {/* Local model button — Chat-style popover */}
        <div className="ide-model-bar-popover-wrap">
          <button
            className={`ide-model-bar-btn${selectedLocalIdeIds.size > 0 ? ' active' : ''}`}
            title={t('idews.llmSelectTitle', 'Select local LLMs for code generation')}
            onClick={() => { setIdeLocalPopoverOpen(v => !v); setIdeOnlinePopoverOpen(false); setIdePeerPopoverOpen(false); }}
          >
            {selectedLocalIdeIds.size === 0
              ? t('idews.local', 'Local')
              : selectedLocalIdeIds.size === 1
                ? (() => { const m = localModels.find(x => x.id === [...selectedLocalIdeIds][0]); const quant = m ? parseQuant(m.model_name) : null; return m ? `${m.display_name}${quant ? ` · ${quant.label}` : ''}` : t('idews.local', 'Local'); })()
                : `${t('idews.local', 'Local')} (${selectedLocalIdeIds.size})`}
          </button>
          {ideLocalPopoverOpen && createPortal(
            <>
              <div style={{ position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0,0,0,0.75)' }} onClick={() => setIdeLocalPopoverOpen(false)} />
              <div ref={ideLocalPanelRef} className="ide-model-bar-popover ide-model-bar-popover--fixed ide-model-bar-popover--online" style={{ background: '#000' }} onMouseDown={e => e.stopPropagation()}>
                <div className="ide-online-popover-header">
                  <span className="ide-model-bar-popover-title" style={{ border: 'none', margin: 0, padding: 0 }}>{t('idews.localModels', 'Local Models')}</span>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <button className="ide-model-bar-popover-link" onClick={() => { onNavigateToSettings?.(); setIdeLocalPopoverOpen(false); }}>{t('idews.settings', 'Add / Settings')}</button>
                    <button className="model-select-panel-close" type="button" aria-label="Close local model picker" onClick={() => setIdeLocalPopoverOpen(false)}>✕</button>
                  </div>
                </div>
                {localModels.length === 0 ? (
                  <div className="ide-model-bar-popover-empty">{t('idews.noLocalModels', 'No local models — install Ollama first')}</div>
                ) : (
                  <div className="ide-online-table-wrap">
                    <table className="ide-online-table">
                      <colgroup><col style={{ width: '60%' }} /><col style={{ width: '25%' }} /><col style={{ width: '15%' }} /></colgroup>
                      <thead>
                        <tr>
                          <th className="ide-online-th">{t('chat.colModel', 'Model')}</th>
                          <th className="ide-online-th">Route</th>
                          <th className="ide-online-th ide-online-th--c">{t('chat.colActive', 'Active')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {localModels.map(m => {
                          const active = selectedLocalIdeIds.has(m.id);
                          const probe = localModelProbeStatus[m.id];
                          const quant = parseQuant(m.model_name);
                          const capBadge = modelCapabilityBadge(m.model_name);
                          return (
                            <tr
                              key={m.id}
                              className={`ide-online-row${active ? ' ide-online-row--active' : ''}${probe?.status === 'failed' ? ' ide-online-row--warn' : ''}`}
                              onClick={() => toggleLocalIdeModel(m.id)}
                            >
                              <td className="ide-online-td">
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                  <span className="chat-online-model-name">{m.display_name}</span>
                                  {capBadge && (
                                    <span className={`ide-cap-badge ${capBadge.cls}`} title={capBadge.title}>{capBadge.label}</span>
                                  )}
                                  {swarmActiveModelIds.has(m.id) && (
                                    <span className="ms-quant-badge" style={{ background: 'var(--color-accent, #f59e0b)', color: '#000' }} title="Added by Easy Swarm">⚡ Swarm</span>
                                  )}
                                  {(m.provider_type === 'llama_cpp' || isBitNet(m.model_name)) && (
                                    <span className="ms-quant-badge ms-quant-bitnet">{t('quant.bitnet.label', 'llama.cpp')}</span>
                                  )}
                                  {quant && (
                                    <span className={`ms-quant-badge ms-quant-${quantClass(quant)}`}>{quant.label}</span>
                                  )}
                                </div>
                                <span className="chat-online-model-id">{m.model_name}</span>
                                {probe && (
                                  <span className={`ide-local-probe ide-local-probe--${probe.status}`}>
                                    {probe.status === 'checking'
                                      ? 'Checking generation readiness...'
                                      : probe.message}
                                  </span>
                                )}
                                {/* Q1-3: Domain reliability sub-line */}
                                {(() => {
                                  const p = domainProfiles[m.model_name];
                                  if (!p || p.total_runs < 5) return null;
                                  const pct = Math.round(p.success_rate * 100);
                                  return (
                                    <span className="ide-domain-reliability" title={`Based on ${p.total_runs} sessions in this workspace domain`}>
                                      {pct}% on {p.domain} ({p.total_runs} sessions)
                                    </span>
                                  );
                                })()}
                              </td>
                              <td className="ide-online-td">
                                <ModelRouteBadge model={m} />
                              </td>
                              <td className="ide-online-td ide-online-td--c">
                                <span className={`chat-online-toggle${active ? ' chat-online-toggle--on' : ''}`}>
                                  {active ? t('chat.toggleOn', 'On') : t('chat.toggleOff', 'Off')}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="ide-model-bar-popover-footer" style={{ fontSize: 11, color: 'var(--color-text-muted)', padding: '6px 12px' }}>
                  {selectedLocalIdeIds.size > 0 ? `${selectedLocalIdeIds.size} local model${selectedLocalIdeIds.size !== 1 ? 's' : ''} active` : 'No local models selected'}
                </div>
              </div>
            </>,
            document.body
          )}
        </div>

        {/* Online API popover */}
        <div className="ide-model-bar-popover-wrap">
          <button
            ref={ideOnlineBtnRef}
            className={`ide-model-bar-btn${selectedIdeOnlineIds.size > 0 ? ' active' : ''}`}
            title={t('idews.onlineApiTitle', 'Select cloud API models (Anthropic, OpenAI, DeepSeek, etc.) to run alongside the local coding model')}
            onClick={() => {
              setIdeOnlinePopoverOpen(v => !v);
              setIdePeerPopoverOpen(false);
            }}
          >
            {t('idews.onlineApi', 'Online API')}{selectedIdeOnlineIds.size > 0 && <span className="ide-model-bar-count">{selectedIdeOnlineIds.size}</span>}
          </button>
          {ideOnlinePopoverOpen && createPortal(
            <>
              <div
                style={{ position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0,0,0,0.75)' }}
                onClick={() => setIdeOnlinePopoverOpen(false)}
              />
            <div
              ref={ideOnlinePanelRef}
              className="ide-model-bar-popover ide-model-bar-popover--fixed ide-model-bar-popover--online"
              style={{ background: '#000', backgroundColor: '#000' }}
              onMouseDown={e => e.stopPropagation()}
            >
              <div className="ide-online-popover-header">
                <span className="ide-model-bar-popover-title" style={{ border: 'none', margin: 0, padding: 0 }}>{t('idews.onlineApiModels', 'Online API Models')}</span>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button className="ide-model-bar-popover-link" onClick={() => { onNavigateToSettings?.(); setIdeOnlinePopoverOpen(false); }}>{t('idews.settings', 'Add / Settings')}</button>
                  <button className="model-select-panel-close" type="button" aria-label="Close online API model picker" onClick={() => setIdeOnlinePopoverOpen(false)}>✕</button>
                </div>
              </div>
              {onlineModels.length === 0 ? (
                <div className="ide-model-bar-popover-empty">
                  {t('idews.noApiModels', 'No API models.')}{' '}
                </div>
              ) : (
                <div className="ide-online-table-wrap">
                  <table className="ide-online-table">
                    <colgroup>
                      <col /><col /><col /><col /><col /><col />
                    </colgroup>
                    <thead>
                      <tr>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'name' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('name')}>
                          Model {onlineSortCol === 'name' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'route' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('route')}>
                          Route {onlineSortCol === 'route' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'context' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('context')}>
                          Context {onlineSortCol === 'context' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'cost' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('cost')}>
                          Output $/M {onlineSortCol === 'cost' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'latency' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('latency')}>
                          Latency {onlineSortCol === 'latency' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                        <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'instances' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('instances')}>
                          Inst {onlineSortCol === 'instances' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedOnlineModels.map(m => {
                        const sel = selectedIdeOnlineIds.has(m.id);
                        const ctxK = m.max_context_tokens ? (m.max_context_tokens >= 1000 ? `${Math.round(m.max_context_tokens / 1000)}K` : `${m.max_context_tokens}`) : '—';
                        const costClass = ideModelCostClass(m);
                        const costLabel = ideModelCostLabel(m);
                        const latencyLabel = m.last_latency_ms != null ? `${m.last_latency_ms}ms` : '—';
                        const capBadge = modelCapabilityBadge(m.model_name);
                        return (
                          <tr key={m.id} className={`ide-online-row${sel ? ' ide-online-row--sel' : ''}`} onClick={() => toggleIdeOnline(m.id)}>
                            <td className="ide-online-td ide-online-td--name">
                              <div className="ide-online-td--name-inner">
                                <input type="checkbox" checked={sel} onChange={() => toggleIdeOnline(m.id)} onClick={e => e.stopPropagation()} />
                                <div>
                                  <div className="ide-online-model-name" style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                    {m.display_name}
                                    {capBadge && (
                                      <span className={`ide-cap-badge ${capBadge.cls}`} title={capBadge.title}>{capBadge.label}</span>
                                    )}
                                  </div>
                                  <div className="ide-online-model-id">{m.model_name}</div>
                                  {/* Q1-3: Domain reliability sub-line */}
                                  {(() => {
                                    const p = domainProfiles[m.model_name];
                                    if (!p || p.total_runs < 5) return null;
                                    const pct = Math.round(p.success_rate * 100);
                                    return (
                                      <span className="ide-domain-reliability" title={`Based on ${p.total_runs} sessions in this workspace domain`}>
                                        {pct}% on {p.domain} ({p.total_runs} sessions)
                                      </span>
                                    );
                                  })()}
                                </div>
                              </div>
                            </td>
                            <td className="ide-online-td"><ModelRouteBadge model={m} /></td>
                            <td className="ide-online-td ide-online-td--num">{ctxK}</td>
                            <td className="ide-online-td">
                              <span className={`ide-online-badge ${costClass}`}>{costLabel}</span>
                            </td>
                            <td className="ide-online-td ide-online-td--num">{latencyLabel}</td>
                            <td className="ide-online-td ide-online-td--inst" onClick={e => e.stopPropagation()}>
                              {sel && (
                                <span className="model-pill-instances">
                                  <button className="model-pill-inst-btn" onClick={e => { e.stopPropagation(); adjustIdeInstanceCount(m.id, -1); }} disabled={(ideInstanceCounts[m.id] ?? 1) <= 1}>▼</button>
                                  <span className="model-pill-inst-count">{ideInstanceCounts[m.id] ?? 1}</span>
                                  <button className="model-pill-inst-btn" onClick={e => { e.stopPropagation(); adjustIdeInstanceCount(m.id, 1); }} disabled={(ideInstanceCounts[m.id] ?? 1) >= 8}>▲</button>
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            </>
          , document.body)}
        </div>

        {/* OpenRouter popover */}
        <div className="ide-model-bar-popover-wrap">
          <button
            ref={ideOpenRouterBtnRef}
            className={`ide-model-bar-btn${[...selectedIdeOnlineIds].some(id => openRouterModels.find(m => m.id === id)) ? ' active' : ''}`}
            title="Select OpenRouter models — access 200+ models through a single API key"
            onClick={() => { setIdeOpenRouterPopoverOpen(v => !v); setIdeOnlinePopoverOpen(false); setIdePeerPopoverOpen(false); setIdeLocalPopoverOpen(false); }}
          >
            OpenRouter{(() => { const n = [...selectedIdeOnlineIds].filter(id => openRouterModels.find(m => m.id === id)).length; return n > 0 ? <span className="ide-model-bar-count">{n}</span> : null; })()}
          </button>
          {ideOpenRouterPopoverOpen && createPortal(
            <>
              <div style={{ position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0,0,0,0.75)' }} onClick={() => setIdeOpenRouterPopoverOpen(false)} />
              <div ref={ideOpenRouterPanelRef} className="ide-model-bar-popover ide-model-bar-popover--fixed ide-model-bar-popover--online" style={{ background: '#000' }} onMouseDown={e => e.stopPropagation()}>
                <div className="ide-online-popover-header">
                  <span className="ide-model-bar-popover-title" style={{ border: 'none', margin: 0, padding: 0 }}>OpenRouter Models</span>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <button className="ide-model-bar-popover-link" onClick={() => { onNavigateToSettings?.(); setIdeOpenRouterPopoverOpen(false); }}>Add / Settings</button>
                    <button className="model-select-panel-close" type="button" aria-label="Close OpenRouter model picker" onClick={() => setIdeOpenRouterPopoverOpen(false)}>✕</button>
                  </div>
                </div>
                {openRouterModels.length === 0 ? (
                  <div className="ide-model-bar-popover-empty">No OpenRouter models — add an OpenRouter API key in Settings to access 200+ models.</div>
                ) : (
                  <div className="ide-online-table-wrap">
                    <table className="ide-online-table">
                      <colgroup><col /><col /><col /><col /><col /><col /></colgroup>
                      <thead>
                        <tr>
                          <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'name' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('name')}>
                            Model {onlineSortCol === 'name' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </th>
                          <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'route' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('route')}>
                            Route {onlineSortCol === 'route' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </th>
                          <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'context' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('context')}>
                            Context {onlineSortCol === 'context' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </th>
                          <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'cost' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('cost')}>
                            Output $/M {onlineSortCol === 'cost' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </th>
                          <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'latency' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('latency')}>
                            Latency {onlineSortCol === 'latency' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </th>
                          <th className={`ide-online-th ide-online-th--sortable${onlineSortCol === 'instances' ? ' ide-online-th--sorted' : ''}`} onClick={() => handleOnlineSort('instances')}>
                            Inst {onlineSortCol === 'instances' ? (onlineSortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {sortedOpenRouterModels.map(m => {
                          const sel = selectedIdeOnlineIds.has(m.id);
                          const ctxK = m.max_context_tokens ? (m.max_context_tokens >= 1000 ? `${Math.round(m.max_context_tokens / 1000)}K` : `${m.max_context_tokens}`) : '—';
                          const costClass = ideModelCostClass(m);
                          const costLabel = ideModelCostLabel(m);
                          const latencyLabel = m.last_latency_ms != null ? `${m.last_latency_ms}ms` : '—';
                          return (
                            <tr key={m.id} className={`ide-online-row${sel ? ' ide-online-row--sel' : ''}`} onClick={() => toggleIdeOnline(m.id)}>
                              <td className="ide-online-td ide-online-td--name">
                                <div className="ide-online-td--name-inner">
                                  <input type="checkbox" checked={sel} onChange={() => toggleIdeOnline(m.id)} onClick={e => e.stopPropagation()} />
                                  <div>
                                    <div className="ide-online-model-name">{m.display_name}</div>
                                    <div className="ide-online-model-id">{m.model_name}</div>
                                  </div>
                                </div>
                              </td>
                              <td className="ide-online-td"><ModelRouteBadge model={m} /></td>
                              <td className="ide-online-td ide-online-td--num">{ctxK}</td>
                              <td className="ide-online-td"><span className={`ide-online-badge ${costClass}`}>{costLabel}</span></td>
                              <td className="ide-online-td ide-online-td--num">{latencyLabel}</td>
                              <td className="ide-online-td ide-online-td--inst" onClick={e => e.stopPropagation()}>
                                {sel && (
                                  <span className="model-pill-instances">
                                    <button className="model-pill-inst-btn" onClick={e => { e.stopPropagation(); adjustIdeInstanceCount(m.id, -1); }} disabled={(ideInstanceCounts[m.id] ?? 1) <= 1}>▼</button>
                                    <span className="model-pill-inst-count">{ideInstanceCounts[m.id] ?? 1}</span>
                                    <button className="model-pill-inst-btn" onClick={e => { e.stopPropagation(); adjustIdeInstanceCount(m.id, 1); }} disabled={(ideInstanceCounts[m.id] ?? 1) >= 8}>▲</button>
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>,
            document.body
          )}
        </div>

        {/* Peer API popover (only if peers exist) */}
        {(peerModels.length > 0 || true) && (
          <div className="ide-model-bar-popover-wrap">
            <button
              ref={idePeerBtnRef}
              className={`ide-model-bar-btn${selectedIdePeerId ? ' active' : ''}`}
              title={t('idews.peerApiTitle', 'Select a peer/bridge model — another More AI instance shared via invite code')}
              onClick={() => {
                const rect = idePeerBtnRef.current?.getBoundingClientRect();
                if (rect) setIdePeerPopoverPos({ top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - 200 - 8)) });
                setIdePeerPopoverOpen(v => !v);
                setIdeOnlinePopoverOpen(false);
                setIdeOpenRouterPopoverOpen(false);
              }}
            >
              {t('idews.peerApi', 'Peer API')}{selectedIdePeerId && <span className="ide-model-bar-count">1</span>}
            </button>
            {idePeerPopoverOpen && (
              <div
                ref={idePeerPanelRef}
                className="ide-model-bar-popover ide-model-bar-popover--fixed"
                style={idePeerPopoverPos ? { top: idePeerPopoverPos.top, left: idePeerPopoverPos.left } : undefined}
                onMouseDown={e => e.stopPropagation()}
              >
                <div className="ide-model-bar-popover-title">{t('idews.peerBridge', 'Peer / Bridge')}</div>
                {peerModels.length === 0 ? (
                  <div className="ide-model-bar-popover-empty">{t('idews.noPeerModels', 'No peer models configured.')}</div>
                ) : (
                  <ul className="ide-model-bar-popover-list">
                    {peerModels.map(m => (
                      <li key={m.id}>
                        <label className="ide-model-bar-popover-item">
                          <input
                            type="radio"
                            name="ide-peer-model"
                            checked={selectedIdePeerId === m.id}
                            onChange={() => { setSelectedIdePeerId(m.id); setIdePeerPopoverOpen(false); }}
                          />
                          <span>{m.display_name}</span>
                          <ModelRouteBadge model={m} />
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {/* Project Context button */}
        <button
          className={`ide-model-bar-btn${activeProjectContext ? ' active' : ''}`}
          title={t('idews.contextBtnTitle', 'Scan and inject project context (README, ROADMAP, config files) into every IDE prompt')}
          onClick={() => setProjectContextPanelOpen(true)}
        >
          🧠{activeProjectContext ? ` v${activeProjectContext.version}` : ' Context'}
        </button>

        {/* Swarms button */}
        <div style={{ position: 'relative' }}>
          <button
            ref={swarmBtnRef}
            className={`ide-model-bar-btn${activeSwarmId ? ' active' : ''}`}
            title="Load a saved swarm preset"
            onClick={() => { setSwarmDropdownOpen(v => !v); }}
          >
            ⚡ Swarms{savedSwarms.length > 0 && <span className="ide-model-bar-count">{savedSwarms.length}</span>}
          </button>
          {swarmDropdownOpen && (
            <div
              ref={swarmDropdownRef}
              style={{
                position: 'absolute', top: '100%', right: 0, marginTop: 4, zIndex: 9999,
                background: 'var(--color-bg-surface)', border: '1px solid var(--color-border-active)',
                borderRadius: 8, minWidth: 240, boxShadow: '0 8px 32px rgba(0,0,0,0.5)', overflow: 'hidden'
              }}
            >
              {savedSwarms.length === 0 ? (
                <div style={{ padding: '12px 14px', fontSize: 12, color: 'var(--color-text-secondary)' }}>
                  No saved swarms yet.<br />Select models and click <strong>+ Create Swarm</strong>.
                </div>
              ) : (
                savedSwarms.map(s => (
                  <div key={s.id} style={{ display: 'flex', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid rgba(255,255,255,0.04)', gap: 8 }}
                    onMouseEnter={e => (e.currentTarget.style.background = 'rgba(91,110,245,0.08)')}
                    onMouseLeave={e => (e.currentTarget.style.background = '')}
                  >
                    <button
                      style={{ flex: 1, textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', color: activeSwarmId === s.id ? 'var(--color-accent)' : 'var(--color-text-primary)', fontSize: 13, fontWeight: activeSwarmId === s.id ? 700 : 400 }}
                      onClick={() => loadSwarm(s.id)}
                    >
                      {activeSwarmId === s.id ? '✓ ' : ''}{s.name}
                      <span style={{ fontSize: 11, color: 'var(--color-text-dim)', marginLeft: 6 }}>{s.member_count} model{s.member_count !== 1 ? 's' : ''}</span>
                    </button>
                    <button
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-error)', fontSize: 13, padding: '0 4px', opacity: 0.6 }}
                      title="Delete this swarm preset"
                      onClick={e => { e.stopPropagation(); deleteSwarm(s.id); }}
                    >×</button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

      </div>

      {/* ── Active model pill bar ── */}
      {activeIdeModels.length > 0 && (
        <div className="model-active-pills" style={{ padding: '6px 14px', background: 'rgba(14,16,24,0.6)', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          {activeIdeModels.map(m => {
            const isLocal = m.source_class?.startsWith('local_') || false;
            const srcKey = isLocal ? 'local' : m.source_class === 'online_api' ? 'api' : 'peer';
            const llamaCppProfile = getLlamaCppLaunchProfile(m);
            return (
              <span key={m.id} className={`model-pill model-pill--${srcKey}`}>
                <ModelRouteBadge model={m} />
                {m.display_name}
                {llamaCppProfile && (
                  <span
                    className={`model-pill-load model-pill-load--${llamaCppProfile.load_lane}`}
                    title={llamaCppLaneTitle(llamaCppProfile)}
                  >
                    {llamaCppLaneLabel(llamaCppProfile)}
                  </span>
                )}
                {srcKey !== 'peer' && (
                  <span className="model-pill-instances" title="Parallel instances — run this model N times per prompt">
                    <button className="model-pill-inst-btn" onClick={e => { e.stopPropagation(); adjustIdeInstanceCount(m.id, -1); }} disabled={isExecuting || (ideInstanceCounts[m.id] ?? 1) <= 1}>▼</button>
                    <span className="model-pill-inst-count">{ideInstanceCounts[m.id] ?? 1}</span>
                    <button className="model-pill-inst-btn" onClick={e => { e.stopPropagation(); adjustIdeInstanceCount(m.id, 1); }} disabled={isExecuting || (ideInstanceCounts[m.id] ?? 1) >= (isLocal ? 3 : 8)}>▲</button>
                  </span>
                )}
                <button className="model-pill-remove" onClick={() => removeIdePill(m.id)} title="Remove" disabled={isExecuting}>×</button>
              </span>
            );
          })}
          {activeIdeModels.some(m => m.provider_type === 'llama_cpp' || isBitNet(m.model_name)) && (
            <label className="model-pill-load-pref" title="Controls how More AI asks llama.cpp models to load on the next start or model switch.">
              <span>Load</span>
              <select
                value={llamaCppLoadPreference}
                onChange={e => handleLlamaCppLoadPreferenceChange(e.target.value as LlamaCppLoadPreference)}
                disabled={isExecuting}
              >
                {LLAMA_CPP_LOAD_PREFERENCE_OPTIONS.map(option => (
                  <option key={option.value} value={option.value} title={option.title}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {activeIdeModels.length >= 2 && (
            <span style={{ fontSize: 11, color: 'var(--color-text-dim)', alignSelf: 'center', marginLeft: 4 }}>⚡ Parallel</span>
          )}
          {/* Swarm active badge */}
          {activeSwarmName && !swarmModified && (
            <span style={{ fontSize: 11, color: 'var(--color-success)', alignSelf: 'center', marginLeft: 6, fontWeight: 600 }}>
              ⚡ {activeSwarmName}
            </span>
          )}
          {/* Update swarm button — shown when loaded swarm has drifted from current pills */}
          {activeSwarmId && swarmModified && (
            <button
              className="ide-model-bar-btn"
              style={{ marginLeft: 8, fontSize: 11, padding: '2px 8px', background: 'rgba(251,191,36,0.15)', borderColor: 'rgba(251,191,36,0.4)', color: '#fbbf24' }}
              title="Save current model lineup back to this swarm"
              onClick={updateCurrentSwarm}
              disabled={isExecuting}
            >
              Update "{activeSwarmName}"
            </button>
          )}
          {/* Create swarm button — shown when pills populated and no swarm loaded */}
          {!activeSwarmId && activeIdeModels.length > 0 && (
            <button
              className="ide-model-bar-btn"
              style={{ marginLeft: 8, fontSize: 11, padding: '2px 8px', background: 'rgba(91,110,245,0.15)', borderColor: 'rgba(91,110,245,0.4)', color: 'var(--color-accent)' }}
              title="Save this model lineup as a named swarm preset"
              onClick={openCreateSwarmDialog}
              disabled={isExecuting}
            >
              + Create Swarm
            </button>
          )}
        </div>
      )}

          </>
        )}
      </div>

      {/* ── Create Swarm dialog ── */}
      {swarmCreateOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.7)' }}
          onClick={e => { if (e.target === e.currentTarget) setSwarmCreateOpen(false); }}>
          <div style={{ background: 'var(--color-bg-surface)', border: '1px solid var(--color-border-active)', borderRadius: 10, padding: 24, width: 360, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--color-text-primary)' }}>Save Swarm Preset</div>
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
              {activeIdeModels.length} model{activeIdeModels.length !== 1 ? 's' : ''} will be saved: {activeIdeModels.map(m => m.display_name).join(', ')}
            </div>
            {swarmSavePreview && (
              <div style={{ fontSize: 12, color: 'var(--color-success)', lineHeight: 1.45, border: '1px solid rgba(34,197,94,0.35)', background: 'rgba(34,197,94,0.08)', borderRadius: 6, padding: '8px 10px' }}>
                {swarmSavePreview}
              </div>
            )}
            <input
              autoFocus
              type="text"
              placeholder="Swarm name…"
              value={swarmNameInput}
              onChange={e => setSwarmNameInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') saveNewSwarm(); if (e.key === 'Escape') setSwarmCreateOpen(false); }}
              style={{ background: 'var(--color-bg-input)', border: '1px solid var(--color-border)', borderRadius: 6, padding: '8px 10px', color: 'var(--color-text-primary)', fontSize: 13, outline: 'none' }}
            />
            {swarmSaveError && <div style={{ color: 'var(--color-error)', fontSize: 12 }}>{swarmSaveError}</div>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="ide-btn-secondary" onClick={() => setSwarmCreateOpen(false)}>Cancel</button>
              <button className="ide-btn-primary" onClick={saveNewSwarm} disabled={!swarmNameInput.trim()}>Save Swarm</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Main IDE Content (sidebar + editor + prompt) ── */}
      <div className="ide-main-content">
      {/* 📁 Far-Left File Explorer 📁 */}
      <aside className="ide-sidebar" style={{ width: sidebarWidth, minWidth: sidebarWidth, maxWidth: sidebarWidth }}>
        <div className="ide-sidebar-header" style={{ justifyContent: 'space-between' }}>
          <span className="ide-sidebar-title">
            {t('idews.explorer', 'EXPLORER')}
            {p2pSandboxPath && workspacePath === p2pSandboxPath && (
              <span className="ms-quant-badge ms-quant-bitnet" style={{ marginLeft: 8 }} title="Viewing sandbox — guest cannot access files outside this folder">Sandbox</span>
            )}
          </span>
          <div style={{ display: 'flex', gap: '4px' }}>
            {p2pSandboxPath && workspacePath === p2pSandboxPath && (
              <>
                <button
                  className="ide-btn-secondary"
                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
                  title="Copy a local file or folder into the shared sandbox"
                  onClick={handleAddToWorkspace}
                >+ Add</button>
                <button
                  className="ide-btn-secondary"
                  style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
                  title="Set local folder to sync sandbox changes into"
                  onClick={handleSetSyncTarget}
                >Sync To…</button>
              </>
            )}
            {workspacePath && !p2pSandboxPath && (
              <button
                className="ide-btn-secondary"
                style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
                title={t('idews.newFileTitle', 'New file at workspace root')}
                aria-label={t('idews.newFileAria', 'Create a new file at the workspace root')}
                onClick={() => { setNewFileParent(workspacePath); setNewFileName(''); }}
              >{t('idews.newFile', '+ File')}</button>
            )}
            {!p2pSandboxPath && (
            <button
              className="ide-btn-secondary"
              style={{ padding: '0.2rem 0.5rem', fontSize: '0.7rem' }}
              onClick={handleOpenFolder}
              title={t('idews.openFolderTitle', 'Open a local folder as your workspace')}
              aria-label={t('idews.openFolderAria', 'Open a local folder as the IDE workspace')}
            >
              {t('idews.openFolder', 'Open Folder')}
            </button>
            )}
          </div>
        </div>

        {/* C1-1: Workspace index progress bar */}
        {indexStatus && (
          <div className="ide-index-progress">
            <div className="ide-index-progress-bar">
              <div
                className="ide-index-progress-fill"
                style={{ width: indexStatus.total > 0 ? `${Math.round((indexStatus.done / indexStatus.total) * 100)}%` : '30%' }}
              />
            </div>
            <span className="ide-index-progress-label">
              {indexStatus.running
                ? indexStatus.total > 0
                  ? `🗂 Indexing ${indexStatus.done}/${indexStatus.total} — ${indexStatus.currentFile || '…'}`
                  : '🗂 Scanning workspace…'
                : `✓ Index built (${indexStatus.total} files)`}
            </span>
          </div>
        )}

        <div
          className={`ide-sidebar-content${workspaceDropActive ? ' ide-sidebar-content--drop' : ''}`}
          onDragEnter={e => {
            if (!workspacePath) return;
            e.preventDefault();
            setWorkspaceDropActive(true);
          }}
          onDragOver={e => {
            if (!workspacePath) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDragLeave={e => {
            if (e.currentTarget === e.target) setWorkspaceDropActive(false);
          }}
          onDrop={e => {
            if (!workspacePath) return;
            e.preventDefault();
            setWorkspaceDropActive(false);
            const files = Array.from(e.dataTransfer.files ?? []);
            void importDroppedFiles(files, null);
          }}
        >
          {workspaceDropActive && <div className="ide-drop-overlay">Drop files to import into this workspace</div>}
          {workspaceDropNotice && <div className="ide-drop-notice">{workspaceDropNotice}</div>}
          {!workspacePath ? (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              <div style={{ fontSize: '2.5rem', marginBottom: '1rem', opacity: 0.4 }}>📂</div>
              <p style={{ marginBottom: '1rem' }}>{t('idews.noFolderOpened', 'No folder opened.')}</p>
              <button
                className="ide-btn-secondary"
                onClick={handleOpenFolder}
                title={t('idews.openFolderTitle', 'Open a local folder as your workspace')}
                aria-label={t('idews.openFolderAria', 'Open a local folder as the IDE workspace')}
              >
                {t('idews.openFolder', 'Open Folder')}
              </button>
            </div>
          ) : isLoadingFolder ? (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              <div className="indicator-pulse" style={{ fontSize: '1.5rem', opacity: 0.5, margin: '0 auto 1rem' }} />
              <p>{t('idews.loadingWorkspace', 'Loading workspace...')}</p>
            </div>
          ) : rootEntries.length === 0 ? (
            <div style={{ padding: '2rem 1rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              <div style={{ fontSize: '2.5rem', marginBottom: '1rem', opacity: 0.4 }}>📭</div>
              <p>{t('idews.folderEmpty', 'Folder is empty.')}</p>
            </div>
          ) : (
            <div className="ide-tree">
              {rootEntries.map(entry => (
                <FileTreeNode
                  key={entry.path}
                  entry={entry}
                  workspacePath={workspacePath}
                  depth={0}
                  activeFilePath={activeFile?.path || null}
                  peerPresence={peerPresence}
                  problemCountsByPath={problemCountsByPath}
                  gitBucketsByPath={gitBucketsByPath}
                  searchCountsByPath={searchCountsByPath}
                  onFileSelect={handleFileSelect}
                  onContextMenu={(e, ent) => setContextMenu({ x: e.clientX, y: e.clientY, entry: ent })}
                  onDropFiles={importDroppedFiles}
                  onDropStateChange={setWorkspaceDropActive}
                />
              ))}
            </div>
          )}
        </div>

        {/* ── Terminal Panel ── */}
        <div
          className={`ide-terminal-section${terminalOpen ? ' open' : ''}`}
          style={terminalOpen ? { height: terminalHeight } : undefined}
        >
          {terminalOpen && (
            <div
              className="ide-terminal-resize-handle"
              onMouseDown={handleTerminalHandleMouseDown}
              title={t('idews.dragResizeTerminal', 'Drag to resize terminal')}
            />
          )}
          <div className="ide-terminal-header">
            <div className="ide-terminal-info-strip">
              <span className="ide-terminal-cwd" title={terminalCwdLabel}>{terminalCwdLabel}</span>
              <span className={`ide-terminal-status ide-terminal-status--${isTerminalRunning ? 'running' : 'idle'}`}>
                {terminalStatusLabel}
              </span>
              {terminalTab === 'terminal' && (
                <>
                  <input
                    className="ide-terminal-search"
                    value={terminalSearch}
                    onChange={e => setTerminalSearch(e.target.value)}
                    placeholder="search"
                    title="Filter terminal transcript"
                  />
                  <button
                    className="ide-terminal-mini-btn"
                    onClick={copyTerminalTranscript}
                    disabled={terminalHistory.length === 0}
                    title="Copy terminal transcript"
                  >Copy</button>
                  <button
                    className="ide-terminal-mini-btn"
                    onClick={clearTerminalHistory}
                    disabled={isTerminalRunning}
                    title="Clear terminal transcript"
                  >Clear</button>
                  <button
                    className="ide-terminal-mini-btn danger"
                    onClick={stopTerminalCommand}
                    disabled={terminalRunningSessionId !== activeTerminalSessionId}
                    title="Stop the command running in this terminal session"
                  >Stop</button>
                  <button
                    className="ide-terminal-mini-btn"
                    onClick={restartTerminalCommand}
                    disabled={isTerminalRunning || !lastTerminalCommands[activeTerminalSessionId]}
                    title="Restart the last command from this terminal session"
                  >Restart</button>
                </>
              )}
            </div>
            <div className="ide-terminal-tabs">
              <button
                className={`ide-terminal-tab${terminalTab === 'terminal' ? ' active' : ''}`}
                onClick={() => { setTerminalTab('terminal'); if (!terminalOpen) setTerminalOpen(true); }}
              >⬛ {t('idews.terminal', 'TERMINAL')}</button>
              {terminalTab === 'terminal' && terminalSessions.map(session => (
                <button
                  key={session.id}
                  className={`ide-terminal-tab ide-terminal-tab--session${activeTerminalSessionId === session.id ? ' active' : ''}`}
                  onClick={() => setActiveTerminalSessionId(session.id)}
                  title={session.name}
                >
                  {session.name}
                  {terminalSessions.length > 1 && (
                    <span
                      className="ide-terminal-tab-close"
                      onClick={e => {
                        e.stopPropagation();
                        closeTerminalSession(session.id);
                      }}
                    >
                      x
                    </span>
                  )}
                </button>
              ))}
              {terminalTab === 'terminal' && (
                <button
                  className="ide-terminal-tab ide-terminal-tab--new"
                  onClick={createTerminalSession}
                  disabled={terminalSessions.length >= 6}
                  title="New terminal session"
                >
                  +
                </button>
              )}
              <button
                className={`ide-terminal-tab${terminalTab === 'inbox' ? ' active' : ''}`}
                onClick={() => { setTerminalTab('inbox'); if (!terminalOpen) setTerminalOpen(true); }}
                title={t('idews.inboxTitle', 'Send a directive to agents without stopping them')}
              >📬 {t('idews.inbox', 'INBOX')}</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              {terminalTab === 'terminal' && (
                <button
                  className="ide-terminal-boot-btn"
                  onClick={handleBootIso}
                  disabled={isTerminalRunning}
                  title={t('idews.bootIsoTitle', 'Select an ISO and load the QEMU boot command (requires QEMU installed)')}
                >⚡ {t('idews.bootIso', 'Boot ISO')}</button>
              )}
              <span className="ide-terminal-toggle" style={{ cursor: 'pointer', padding: '0 4px' }} onClick={() => setTerminalOpen(v => !v)}>
                {terminalOpen ? '▼' : '▲'}
              </span>
            </div>
          </div>
          {terminalOpen && terminalTab === 'terminal' && (
            <>
              <div className="ide-terminal-log" ref={terminalOutputRef}>
                {visibleTerminalHistory.map((entry, i) => (
                  <div key={i} className={`ide-terminal-line ide-terminal-${entry.type}`}>
                    {entry.text}
                    {entry.durationMs != null && (
                      <span className={`ide-terminal-line-meta ide-terminal-line-meta--${entry.status || 'ok'}`}>
                        {entry.status || 'ok'} - {formatDuration(entry.durationMs)}
                      </span>
                    )}
                  </div>
                ))}
                {isTerminalRunning && (
                  <div className="ide-terminal-line ide-terminal-output">{t('idews.terminalRunning', 'running…')}</div>
                )}
              </div>
              <div className="ide-terminal-input-row">
                <span className="ide-terminal-prompt">›</span>
                <input
                  className="ide-terminal-input"
                  type="text"
                  value={terminalInput}
                  onChange={e => setTerminalInput(e.target.value)}
                  onKeyDown={handleTerminalKeyDown}
                  placeholder={workspacePath ? t('idews.enterCommand', 'enter command…') : t('idews.openFolderFirst', 'open a folder first')}
                  disabled={isTerminalRunning}
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                />
                <button
                  className="ide-terminal-run-btn"
                  onClick={() => handleTerminalRun()}
                  disabled={isTerminalRunning || !terminalInput.trim()}
                  title={t('idews.runEnter', 'Run (Enter)')}
                >
                  ▶
                </button>
              </div>
            </>
          )}
          {terminalOpen && terminalTab === 'inbox' && (
            <div className="ide-inbox">
              <p className="ide-inbox-hint">
                {t('idews.inboxHint', 'Agents read')} <code>DIRECTIVES.md</code> {t('idews.inboxHint2', 'between commits. Send a message without stopping them.')}
              </p>
              <textarea
                className="ide-inbox-textarea"
                placeholder="e.g. When STP-004 is done, immediately start STP-023 (timer→preemption wiring)"
                value={directiveText}
                onChange={e => setDirectiveText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); handleSendDirective(); } }}
                disabled={!workspacePath}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <button
                  className="ide-inbox-send-btn"
                  onClick={handleSendDirective}
                  disabled={!directiveText.trim() || !workspacePath}
                  title={t('idews.sendDirectiveTitle', 'Append to DIRECTIVES.md (Ctrl+Enter)')}
                >
                  {directivesSent ? t('idews.sent', '✓ Sent!') : `📬 ${t('idews.send', 'Send')}`}
                </button>
                {!workspacePath && (
                  <span style={{ fontSize: '10px', color: 'var(--color-text-dim)' }}>{t('idews.openFolderFirst', 'open a folder first')}</span>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>

      <div
        className="ide-resize-divider"
        onMouseDown={handleDividerMouseDown('left')}
        title={t('idews.dragToResize', 'Drag to resize')}
      />

      {/* ── Center Editor / Agent Area ── */}
      <main className={`ide-editor ide-center-view--${centerView}`}>
        <div className="ide-center-view-header">
          <div className="ide-center-view-tabs">
            <button className={`ide-center-view-tab${centerView === 'editor' ? ' active' : ''}`} onClick={() => setCenterView('editor')}>
              Editor
            </button>
            <button className={`ide-center-view-tab${centerView === 'agent' ? ' active' : ''}`} onClick={() => setCenterView('agent')}>
              Agent
            </button>
            <button className={`ide-center-view-tab${centerView === 'tools' ? ' active' : ''}`} onClick={() => setCenterView('tools')}>
              Tools
            </button>
            <button className={`ide-center-view-tab${centerView === 'plugins' ? ' active' : ''}`} onClick={() => setCenterView('plugins')}>
              Plugins
            </button>
            <button className={`ide-center-view-tab${centerView === 'source' ? ' active' : ''}`} onClick={() => setCenterView('source')}>
              Source
            </button>
          </div>
          <div className="ide-center-view-meta">
            {centerView === 'editor'
              ? (activeFile ? activeFile.name : 'No file active')
              : centerView === 'agent'
                ? (workspacePath || 'No workspace open')
                : centerView === 'tools'
                  ? `${sessionTools.length} session/workspace tool${sessionTools.length === 1 ? '' : 's'}`
                  : centerView === 'source'
                    ? (gitActionMessage || gitStatusMessage || 'Git status')
                    : '.more_ai/tools'}
          </div>
        </div>
        {centerView === 'agent' ? (ideMode === 'manual' && agentSubMode === 'chat' ? renderChatCodingConsole() : renderAgentConsole()) : centerView === 'tools' ? renderToolsPage() : centerView === 'source' ? renderToolsPage('source') : centerView === 'plugins' ? renderPluginsPage() : activeFile ? (
          <>
            <div className="ide-editor-tabs">
              <div className="ide-editor-tab active">
                <span className="ide-file-icon">📄</span>
                {isDirty && <span className="ide-tab-dirty" title={t('idews.unsavedChanges', 'Unsaved changes')}>●</span>}
                {activeFile.name}
                <button className="ide-tab-close" type="button" aria-label={t('idews.closeFile', 'Close File')} onClick={(e) => { e.stopPropagation(); setActiveFile(null); setFileContent(''); setLiveFileContent(''); setHtmlPreviewError(null); setImagePreviewUrl(null); setIsDirty(false); setSelectedText(''); setMonacoDiagnostics([]); }} title={t('idews.closeFile', 'Close File')}>✕</button>
              </div>
              <div className="ide-editor-breadcrumbs" title={activeFileRelativePath || activeFile.path}>
                {activeFileBreadcrumbParts.length > 0
                  ? activeFileBreadcrumbParts.map((part, index) => (
                    <React.Fragment key={`${part}:${index}`}>
                      {index > 0 && <span className="ide-editor-breadcrumb-sep">/</span>}
                      <span>{part}</span>
                    </React.Fragment>
                  ))
                  : <span>{activeFile.name}</span>}
              </div>
              <button
                className="ide-editor-mini-toggle"
                onClick={() => window.dispatchEvent(new Event('moreai-ide-open-find'))}
                title="Find in current file"
              >
                Find
              </button>
              <button
                className="ide-editor-mini-toggle"
                onClick={() => window.dispatchEvent(new Event('moreai-ide-open-replace'))}
                title="Replace in current file"
              >
                Replace
              </button>
              <button
                className="ide-editor-mini-toggle"
                onClick={() => window.dispatchEvent(new Event('moreai-ide-peek-definition'))}
                title="Peek definition for the active symbol"
              >
                Def
              </button>
              <button
                className="ide-editor-mini-toggle"
                onClick={() => window.dispatchEvent(new Event('moreai-ide-peek-references'))}
                title="Find references for the active symbol"
              >
                Refs
              </button>
              <button
                className="ide-editor-mini-toggle"
                onClick={() => window.dispatchEvent(new Event('moreai-ide-quick-fix'))}
                title="Show Monaco quick fixes"
              >
                Fix
              </button>
              <button
                className={`ide-editor-mini-toggle${minimapEnabled ? ' active' : ''}`}
                onClick={() => setMinimapEnabled(v => !v)}
                title="Toggle Monaco minimap"
              >
                Minimap
              </button>
              <button
                className={`ide-editor-mini-toggle${inlineAutocompleteEnabled ? ' active' : ''}`}
                onClick={() => setInlineAutocompleteEnabled(v => !v)}
                title="Toggle opt-in Monaco inline autocomplete ghost text"
              >
                Inline
              </button>
              {activeFileIsMarkdown && (
                <button
                  className={`ide-editor-mini-toggle${markdownPreviewOpen ? ' active' : ''}`}
                  onClick={() => {
                    setLocalPreviewOpen(false);
                    setMarkdownPreviewOpen(open => {
                      const next = !open;
                      if (next) setEditorPreviewLayout('full');
                      return next;
                    });
                  }}
                  title="Toggle Markdown preview"
                >
                  Preview
                </button>
              )}
              {activeFileIsHtml && (
                <button
                  className={`ide-editor-mini-toggle${htmlPreviewOpen ? ' active' : ''}`}
                  onClick={() => {
                    setLocalPreviewOpen(false);
                    setHtmlPreviewOpen(open => {
                      const next = !open;
                      if (next) setEditorPreviewLayout('full');
                      return next;
                    });
                  }}
                  title="Toggle sandboxed HTML preview"
                >
                  Preview
                </button>
              )}
              <button
                className={`ide-editor-mini-toggle${localPreviewOpen ? ' active' : ''}`}
                onClick={() => {
                  if (localPreviewOpen) setLocalPreviewOpen(false);
                  else {
                    setEditorPreviewLayout('full');
                    handleApplyLocalPreview();
                  }
                }}
                title="Open a guarded localhost project preview"
              >
                Local Preview
              </button>
              {editorPreviewPaneOpen && (
                <button
                  className="ide-editor-mini-toggle"
                  onClick={() => setEditorPreviewLayout(layout => layout === 'full' ? 'split' : 'full')}
                  title={editorPreviewLayout === 'full' ? 'Show editor and preview side by side' : 'Use the full center panel for preview'}
                >
                  {editorPreviewLayout === 'full' ? 'Split' : 'Full'}
                </button>
              )}
              {activeFileRunCommand && (
                <button
                  className="ide-editor-mini-toggle"
                  onClick={loadActiveFileRunCommand}
                  title={`Load terminal command: ${activeFileRunCommand}`}
                >
                  Run File
                </button>
              )}
              {isDirty && (
                <button className="ide-save-btn" onClick={handleSaveFile} title={t('idews.saveFileTitle', 'Save file (Ctrl+S)')}>
                  💾 {t('idews.save', 'Save')}
                </button>
              )}
            </div>

            {coeIdeNotice && (
              <div className="ide-coe-banner" data-testid="ide-coe-banner">
                <span className="ide-coe-banner-label">COE</span>
                <span>{coeIdeNotice}</span>
                <button className="ide-coe-banner-close" type="button" aria-label="Dismiss COE IDE notice" onClick={() => setCoeIdeNotice('')} title="Dismiss COE IDE notice">×</button>
              </div>
            )}

            <div className="ide-editor-content">
              {isLoadingFile ? (
                <div style={{ padding: '2rem', color: 'var(--text-muted)' }}>{t('idews.loading', 'Loading...')}</div>
              ) : imagePreviewUrl ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', padding: '2rem', gap: '1rem', backgroundColor: 'var(--bg-surface)' }}>
                  {isImageFile(activeFile.name) ? (
                    <img
                      src={imagePreviewUrl}
                      alt={activeFile.name}
                      onError={() => {
                        setImagePreviewUrl(null);
                        setFileError(
                          'Could not render image preview. Restart More AI so the IDE can use the new workspace-bounded image preview command.',
                        );
                      }}
                      style={{ maxWidth: '100%', maxHeight: 'calc(100% - 3rem)', objectFit: 'contain', borderRadius: 'var(--radius-md)', boxShadow: '0 4px 24px rgba(0,0,0,0.4)' }}
                    />
                  ) : (
                    <iframe
                      src={imagePreviewUrl}
                      title={activeFile.name}
                      style={{ width: '100%', height: 'calc(100% - 3rem)', border: 'none', backgroundColor: '#fff', borderRadius: 'var(--radius-md)' }}
                    />
                  )}
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', opacity: 0.6 }}>{activeFile.path}</span>
                </div>
              ) : fileError ? (
                <div style={{ padding: '2rem', color: 'var(--error-color)' }}>
                  <h4>{t('idews.failedToLoadFile', 'Failed to load file')}</h4>
                  <p>{fileError}</p>
                </div>
              ) : (
                <div className={`ide-editor-split${editorPreviewPaneOpen ? ' ide-editor-split--preview' : ''}${editorPreviewFull ? ' ide-editor-split--preview-full' : ''}`}>
                  <div className="ide-editor-monaco-pane">
                    <IdeEditor
                      filename={activeFile.name}
                      value={fileContent}
                      minimapEnabled={minimapEnabled}
                      inlineCompletionsEnabled={inlineAutocompleteEnabled}
                      inlineCompletionContextLabel={activeIdeModels[0]?.display_name || 'selected IDE model'}
                      onChange={handleEditorChange}
                      onChangeRaw={p2pConnected && p2pSandboxPath ? handleEditorChangeRaw : undefined}
                      onSave={handleSaveFile}
                      onCursorChange={(l, c) => { setCursorLine(l); setCursorCol(c); }}
                      onSelectionChange={setSelectedText}
                      onDiagnosticsChange={setMonacoDiagnostics}
                    />
                  </div>
                  {markdownPreviewVisible && (
                    <aside className="ide-markdown-preview" aria-label="Markdown preview">
                      <div className="ide-markdown-preview-title">Preview</div>
                      <div className="ide-markdown-preview-body">
                        {fileContent.split('\n').map(renderMarkdownPreviewLine)}
                      </div>
                    </aside>
                  )}
                  {htmlPreviewVisible && (
                    <aside className="ide-html-preview" aria-label="HTML preview">
                      <div className="ide-html-preview-title">
                        <span>HTML Preview</span>
                        <span className="ide-html-preview-path">{activeFileRelativePath || activeFile.name}</span>
                      </div>
                      {htmlPreviewError ? (
                        <div className="ide-html-preview-empty ide-html-preview-error">
                          <strong>Preview failed</strong>
                          <span>{htmlPreviewError}</span>
                          <span>Check the file for broken HTML or scripts, then save and preview again.</span>
                        </div>
                      ) : htmlPreviewDocument.trim() ? (
                        <iframe
                          className="ide-html-preview-frame"
                          title={`HTML preview: ${activeFile.name}`}
                          sandbox="allow-forms allow-modals allow-pointer-lock allow-popups allow-scripts"
                          srcDoc={htmlPreviewDocument}
                          onLoad={() => setHtmlPreviewError(null)}
                          onError={() => setHtmlPreviewError('The embedded browser could not render this HTML document.')}
                        />
                      ) : (
                        <div className="ide-html-preview-empty">
                          <strong>No HTML to preview yet</strong>
                          <span>Ask the agent to write this file, paste HTML into the editor, or open a generated `.html` file.</span>
                        </div>
                      )}
                    </aside>
                  )}
                  {localPreviewOpen && (
                    <aside className="ide-local-preview" aria-label="Local project preview">
                      <div className="ide-local-preview-title">
                        <span>Local Preview</span>
                        <span className="ide-local-preview-path">{localPreviewUrl || 'localhost only'}</span>
                      </div>
                      <div className="ide-local-preview-controls">
                        <input
                          className="ide-local-preview-input"
                          value={localPreviewInput}
                          onChange={(event) => setLocalPreviewInput(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              handleApplyLocalPreview();
                            }
                          }}
                          placeholder="http://127.0.0.1:5173/"
                        />
                        <button className="ide-editor-mini-toggle" onClick={handleApplyLocalPreview}>
                          Open
                        </button>
                      </div>
                      {localPreviewError ? (
                        <div className="ide-local-preview-empty ide-local-preview-error">
                          <strong>Local preview blocked</strong>
                          <span>{localPreviewError}</span>
                          <span>Start your project dev server and use a localhost URL or port.</span>
                        </div>
                      ) : localPreviewUrl ? (
                        <iframe
                          className="ide-local-preview-frame"
                          title={`Local preview: ${localPreviewUrl}`}
                          sandbox="allow-forms allow-modals allow-pointer-lock allow-popups allow-scripts allow-same-origin"
                          src={localPreviewUrl}
                        />
                      ) : (
                        <div className="ide-local-preview-empty">
                          <strong>No local server selected</strong>
                          <span>Enter a localhost dev server URL or a port like 5173.</span>
                        </div>
                      )}
                    </aside>
                  )}
                </div>
              )}
            </div>

            {/* ── Status Bar ── */}
            <div className="ide-status-bar">
              <span className="ide-status-item">{imagePreviewUrl ? 'Image' : detectLanguage(activeFile.name)}</span>
              <span className="ide-status-sep">|</span>
              <span className="ide-status-item">Ln {cursorLine}, Col {cursorCol}</span>
              {selectedText.trim() && <><span className="ide-status-sep">|</span><span className="ide-status-item">{selectedText.trim().length} selected</span></>}
              {monacoDiagnostics.length > 0 && (
                <>
                  <span className="ide-status-sep">|</span>
                  <span className="ide-status-item ide-status-diagnostics">
                    {monacoDiagnostics.filter((diag) => diag.severity === 'error').length} err / {monacoDiagnostics.filter((diag) => diag.severity === 'warning').length} warn
                  </span>
                </>
              )}
              {isDirty && <><span className="ide-status-sep">|</span><span className="ide-status-item ide-status-dirty">● {t('idews.unsaved', 'Unsaved')}</span></>}
              <span style={{ marginLeft: 'auto' }} />
              <span className="ide-status-item" style={{ opacity: 0.5 }}>UTF-8</span>
            </div>
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-muted)', backgroundColor: 'var(--bg-surface)' }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: '3.5rem', marginBottom: '1rem', opacity: 0.15 }}>⚡</div>
              <h3 style={{ margin: '0 0 0.5rem 0', fontWeight: 500, color: 'var(--text-color)' }}>{t('idews.noFileActive', 'No File Active')}</h3>
              <p style={{ margin: 0, opacity: 0.8 }}>{t('idews.selectFileHint', 'Select a file from the explorer, or right-click to create one.')}</p>
              <p style={{ fontSize: '0.75rem', opacity: 0.5, marginTop: '1rem' }}>{t('idews.editHint', 'Edit directly or ask AI to write code — Ctrl+S to save.')}</p>
            </div>
          </div>
        )}
      </main>

      {/* ── Agent Orchestra Panel (swarm mode only) ── */}
      {isOrchestra && (
        <>
          <div
            className="ide-resize-divider"
            onMouseDown={handleDividerMouseDown('orchestra')}
            title="Drag to resize Orchestra panel"
          />
          <IdeOrchestraPanel
            models={orchestraModels}
            ideMessages={ideMessages}
            liveAssignments={orchestraLiveAssignments}
            width={orchestraWidth}
            slotCount={orchestraSlotCount}
            onSlotCountChange={setOrchestraSlotCount}
          />
        </>
      )}

      <div
        className="ide-resize-divider"
        onMouseDown={handleDividerMouseDown('right')}
        title={t('idews.dragToResize', 'Drag to resize')}
      />

      {/* ── Right Prompt Panel ── */}
      <aside className="ide-prompt-panel" style={{ width: promptWidth, minWidth: promptWidth, maxWidth: promptWidth }}>

        {/* ── IDE Mode toggle — Conductor | Orchestrate | Manual | ℹ️ ── */}
        <div className="ide-mode-toggle">
          <button
            className={`ide-mode-btn${ideMode === 'conductor' ? ' ide-mode-btn--active' : ''}`}
            onClick={() => {
              setIdeMode('conductor');
              setCenterView('agent');
            }}
            title="Conductor mode — one model reads your plan files and orchestrates the swarm"
          >
            🎼 Conductor
          </button>
          <button
            className={`ide-mode-btn${orchOpen ? ' ide-mode-btn--active' : ''}`}
            onClick={() => { setOrchOpen(v => !v); }}
            title="Orchestrate — type any task, LLM decomposes it into parallel workers with plan approval"
          >
            🔀 Orchestrate
          </button>
          <button
            className={`ide-mode-btn${ideMode === 'manual' ? ' ide-mode-btn--active' : ''}`}
            onClick={() => setIdeMode('manual')}
            title="Manual mode — pick models directly, they all respond"
          >
            🤖 Manual
          </button>
          <button
            className={`ide-mode-btn${debatePhase !== 'idle' ? ' ide-mode-btn--active' : ''}`}
            onClick={handleStartDebate}
            disabled={!workspacePath || activeIdeModels.length < 2 || agentMessages.length === 0 || agentRunning || debatePhase !== 'idle'}
            title="Debate Review - run a sandboxed challenger/defender pass on the latest agent answer"
          >
            Debate
          </button>
          <button
            title="How do Conductor, Orchestrate, and Manual differ?"
            onClick={() => setOrchInfoOpen(true)}
            className="ide-mode-btn"
            style={{ padding: '4px 8px', opacity: 0.75 }}
          >
            ℹ️
          </button>
        </div>

        {/* ── Conductor selector — only in Conductor mode ── */}
        {/*
          Qualified models: Colosseum conductor badge, backend can_orchestrate,
          benchmark evidence, or known conductor-grade family with enough context.
        */}
        {ideMode === 'conductor' && (() => {
          const conductorQualified = filterSelectableModels(allModels, { purpose: 'chat' })
            .filter(isConductorQualified)
            .sort(compareConductorModels);
          const apiConductors   = conductorQualified.filter(m => m.source_class !== 'local_llm');
          const localConductors = conductorQualified.filter(m => m.source_class === 'local_llm');

          const getCostBadge = (m: ModelRecord): string => {
            const tier = m.cost_tier;
            const cost = m.input_cost_per_mtok;
            if (tier === 'premium' || (cost != null && cost >= 10))              return '★';
            if (tier === 'mid'     || (cost != null && cost >= 1 && cost < 10))  return '⚖';
            if (tier === 'free' || tier === 'cheap' || (cost != null && cost < 1)) return '💰';
            return '';
          };
          const ctxLabel = (m: ModelRecord): string => {
            const ctx = m.max_context_tokens;
            if (!ctx) return '';
            return ctx >= 1_000_000
              ? ` [${(ctx / 1_000_000).toFixed(1)}M]`
              : ` [${Math.round(ctx / 1_000)}K]`;
          };
          const optionLabel = (m: ModelRecord): string => {
            const roleBadges = m.role_badges ?? [];
            const certified = roleBadges.includes('conductor');
            const benchmarked = hasBenchmarkEvidence(m);
            const prefix = certified ? '[C]' : benchmarked ? '[B]' : '[S]';
            const rolePfx = badgePrefix(roleBadges.filter(r => r !== 'conductor'));
            const costBadge = getCostBadge(m);
            const score = getConductorScore(m);
            const scoreLabel = score > 0 ? ` score ${Math.round(score)}` : '';
            return `${prefix}${rolePfx}${costBadge ? ' ' + costBadge : ''} ${m.display_name}${ctxLabel(m)}${scoreLabel}`;
          };
          return (
            <div className="ide-conductor-selector">
              <span className="ide-conductor-selector-label">🎼 Conductor</span>
              <select
                className="ide-conductor-selector-select"
                value={conductorModelId ?? ''}
                onChange={e => setSelectedConductorId(e.target.value || null)}
                title="Conductor models require a Colosseum badge, backend can_orchestrate flag, benchmark evidence, or a known conductor-grade family with enough context."
              >
                <option value="">— Select a Conductor —</option>
                {apiConductors.length > 0 && (
                  <optgroup label={`── API Models (${apiConductors.length}) ──`}>
                    {apiConductors.map(m => (
                      <option key={m.id} value={m.id}>{optionLabel(m)}</option>
                    ))}
                  </optgroup>
                )}
                {localConductors.length > 0 && (
                  <optgroup label={`── Local (${localConductors.length}) ──`}>
                    {localConductors.map(m => (
                      <option key={m.id} value={m.id}>{optionLabel(m)}</option>
                    ))}
                  </optgroup>
                )}
              </select>
              {conductorModelId && (
                <button
                  className="ide-conductor-selector-clear"
                  onClick={() => setSelectedConductorId(null)}
                  title="Clear conductor selection"
                >✕</button>
              )}
              {hasConductorProjectState && (
                <button
                  data-testid="ide-conductor-clear-project"
                  onClick={handleClearConductorProject}
                  title="Clear Conductor setup, injected files, selected agents, live assignments, and visible conversation. Disk files are not deleted."
                  style={{
                    fontSize: 10,
                    padding: '3px 10px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    background: 'rgba(248,113,113,0.12)',
                    color: '#fca5a5',
                    border: '1px solid rgba(248,113,113,0.45)',
                    marginLeft: 2,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                  }}
                >Clear Project</button>
              )}
            </div>
          );
        })()}

        {/* ── Conductor Team Tier selector (outside IIFE, rendered independently) ── */}
        {isConductorMode && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap', padding: '0 4px' }}>
            <span style={{ fontSize: 11, color: 'var(--color-text-secondary)', flexShrink: 0 }}>Team:</span>
            {([
              { value: 'budget',      label: '💰 Cost Effective' },
              { value: 'balanced',    label: '⚖ Balanced' },
              { value: 'performance', label: '🚀 Top End' },
            ] as const).map(opt => (
              <button
                key={opt.value}
                onClick={() => setConductorTier(opt.value)}
                style={{
                  fontSize: 10, padding: '3px 8px', borderRadius: 4, cursor: 'pointer',
                  background: conductorTier === opt.value ? 'var(--color-accent)' : 'var(--color-bg-elevated)',
                  color: conductorTier === opt.value ? '#fff' : 'var(--color-text-secondary)',
                  border: conductorTier === opt.value ? '1px solid var(--color-accent)' : '1px solid var(--color-border)',
                  fontWeight: conductorTier === opt.value ? 700 : 400,
                }}
              >{opt.label}</button>
            ))}
            <button
              onClick={async () => {
                const taskHint = conductorFiles.map(f => f.name).join(' ') || 'code audit analysis';
                const conductorTargetWorkerCount = getConductorTargetWorkerCount(conductorTier, orchestraSlotCount);
                const teamModels = await recommendConductorTeamModels(taskHint, conductorTargetWorkerCount);
                if (teamModels.length === 0) {
                  alert('No eligible worker models found. Add or enable local, direct API, OpenRouter, or peer worker models first.');
                  return;
                }
                applyConductorTeamModels(teamModels, conductorTargetWorkerCount);
                console.info('[Conductor] Team assigned:', teamModels.map(m => m.display_name).join(', '));
              }}
              title="Auto-select sub-agent workers based on the chosen tier"
              style={{
                fontSize: 10, padding: '3px 10px', borderRadius: 4, cursor: 'pointer',
                background: 'var(--color-accent)', color: '#fff',
                border: '1px solid var(--color-accent)', marginLeft: 4, fontWeight: 600,
              }}
            >⚡ Assign Team</button>
          </div>
        )}

        {/* ── Manual mode: show active models list when no models are selected ── */}
        {ideMode === 'manual' && activeIdeModelIds.length === 0 && (
          <div className="ide-manual-hint">
            <span className="ide-manual-hint-icon">🤖</span>
            <span>Add models in the model bar above — all selected models will respond directly to your prompts.</span>
          </div>
        )}

        {/* ── Agent / Conductor tool permissions ── */}
        {(ideMode === 'manual' || ideMode === 'conductor') && (
          <div className="ide-agent-submode-bar">
            {ideMode === 'manual' && (
              <div className="ide-mode-toggle" style={{ marginBottom: 0 }}>
                <button
                  className={`ide-mode-btn${agentSubMode === 'chat' ? ' ide-mode-btn--active' : ''}`}
                  onClick={() => {
                    setAgentSubMode('chat');
                    setCenterView('agent');
                    setTimeout(() => promptTextareaRef.current?.focus(), 0);
                  }}
                  title="Chat — all models respond in parallel"
                >💬 Chat</button>
                <button
                  className={`ide-mode-btn${agentSubMode === 'agent' ? ' ide-mode-btn--active' : ''}`}
                  onClick={() => {
                    setAgentSubMode('agent');
                    setCenterView('agent');
                    setTimeout(() => promptTextareaRef.current?.focus(), 0);
                  }}
                  title="Agent — model uses tools to read/write files and search code"
                >🔧 Agent</button>
              </div>
            )}
            {(ideMode === 'conductor' || agentSubMode === 'agent') && (
              <div className={`ide-agent-perms${agentAllowWrite ? ' ide-agent-perms--write-on' : ''}`}>
                {/* C2: COE is now the global header button — no toggle here */}
                {/* B2-1: Plan First toggle */}
                <button
                  className={`ide-plan-first-toggle${planFirst ? ' ide-plan-first-toggle--active' : ''}`}
                  onClick={() => setPlanFirst(v => !v)}
                  aria-label={planFirst ? 'Disable Plan First before Agent Mode execution' : 'Enable Plan First before Agent Mode execution'}
                  aria-pressed={planFirst}
                  title={planFirst
                    ? 'Plan First ON — agent will write a full plan before executing any tools. Click to disable.'
                    : 'Enable Plan First — agent shows its approach for approval before using any tools.'}
                >
                  {planFirst ? '🗺 Plan' : '○ Plan'}
                </button>
                {agentAllowWrite && (
                  <span className="ide-agent-write-warning" title="The agent can modify files in your workspace">
                    ⚠ WRITE MODE
                  </span>
                )}
                <label className="ide-agent-perm-label" title="Allow the agent to write and create files in the workspace">
                  <input type="checkbox" checked={agentAllowWrite} onChange={e => setAgentAllowWrite(e.target.checked)} />
                  <span>Write files</span>
                </label>
                <label className="ide-agent-perm-label" title="Allow the agent to run terminal commands">
                  <input type="checkbox" checked={agentAllowTerminal} onChange={e => setAgentAllowTerminal(e.target.checked)} />
                  <span>Run commands</span>
                </label>
                <label className="ide-agent-perm-label" title="Maximum number of tool calls per run (0 = unlimited, capped at 5000)">
                  <span>Budget:</span>
                  <select
                    className="ide-agent-budget-select"
                    value={agentMaxToolCalls}
                    onChange={e => setAgentMaxToolCalls(Number(e.target.value))}
                  >
                    <option value={50}>50</option>
                    <option value={200}>200</option>
                    <option value={500}>500</option>
                    <option value={1000}>1 000</option>
                    <option value={2000}>2 000</option>
                    <option value={0}>Unlimited</option>
                  </select>
                </label>
                {/* Audit is the only special focus; normal IDE Agent mode is code-first. */}
                <div className={`ide-persona-selector${agentPersona !== 'none' ? ' ide-persona-selector--active' : ''}`}>
                  <span className="ide-persona-label">Mode</span>
                  <select
                    className="ide-persona-select"
                    value={agentPersona}
                    onChange={e => {
                      const v = e.target.value as AgentPersona;
                      setAgentPersona(v);
                    }}
                    title="Agent mode. None is normal coding; Audit is read-only review."
                  >
                    <option value="none">— none —</option>
                    <option value="auditor">Audit (read-only)</option>
                  </select>
                </div>
                {/* 2-D: Per-file write confirm toggle (only visible when write mode is on) */}
                {agentAllowWrite && (
                  <label className="ide-agent-perm-label" title="Confirm each file write before applying — see a diff and approve or skip">
                    <input
                      type="checkbox"
                      checked={agentPerFileConfirm}
                      onChange={e => {
                        setAgentPerFileConfirm(e.target.checked);
                        localStorage.setItem('agent_per_file_confirm', String(e.target.checked));
                      }}
                    />
                    <span>Confirm writes</span>
                  </label>
                )}
                {/* ARCH-001: Auto-approve terminal commands toggle */}
                <label className="ide-agent-perm-label" title="Automatically approve all agent run_command requests without prompting">
                  <input
                    type="checkbox"
                    checked={autoApproveCommands}
                    onChange={e => {
                      const next = e.target.checked;
                      autoApproveCommandsRef.current = next;
                      setAutoApproveCommands(next);
                      localStorage.setItem('agent_auto_approve_cmds', String(next));
                    }}
                  />
                  <span>Auto-approve cmds</span>
                </label>
                {/* 4-D: Hover context toggle */}
                <button
                  className={`ide-hover-context-toggle${hoverContextEnabled ? ' ide-hover-context-toggle--on' : ''}`}
                  onClick={() => {
                    const next = !hoverContextEnabled;
                    setHoverContextEnabled(next);
                    localStorage.setItem('hover_context_enabled', String(next));
                    if (!next) setHoverContext('');
                  }}
                  title={hoverContextEnabled ? 'Hover context ON — More AI tracks where you look in the UI (opt-in, privacy-safe). Click to disable.' : 'Enable hover context — agent will know what you are looking at in the UI when sending a message.'}
                >
                  <span className={`ide-hover-context-dot${hoverContextEnabled ? ' ide-hover-context-dot--on' : ''}`} />
                  👁 Hover {hoverContextEnabled ? 'ON' : 'OFF'}
                </button>
                {agentMessages.length > 0 && (
                  <button
                    className="ide-agent-clear-btn"
                    onClick={() => { setAgentMessages([]); agentContinuationRef.current = null; }}
                    title="Clear agent conversation and reset continuation context"
                  >Clear</button>
                )}
                {/* C3-4: Memory badge — shows lessons / scars / session summaries loaded */}
                {memoryBadge && (memoryBadge.lessons > 0 || memoryBadge.summaries > 0) && (
                  <span
                    className="ide-agent-memory-badge"
                    title={`Agent memory: ${memoryBadge.lessons} lessons (${memoryBadge.scars} ⚡ scars) · ${memoryBadge.summaries} session summaries loaded`}
                  >
                    🧠 {memoryBadge.lessons}
                    {memoryBadge.scars > 0 && <span className="ide-agent-memory-badge-scars"> · {memoryBadge.scars} ⚡</span>}
                    {memoryBadge.summaries > 0 && <span className="ide-agent-memory-badge-sessions"> · {memoryBadge.summaries}📋</span>}
                  </span>
                )}
              </div>
            )}
            {ideMode === 'manual' && activeIdeModels.length > 0 && (
              <div className="ide-routing-note" data-testid="ide-routing-note">
                {agentSubMode === 'chat'
                  ? activeIdeModels.length > 1
                    ? `Chat Coding will send this prompt to all ${activeIdeModels.length} selected models in parallel: ${activeIdeModels.map(m => m.display_name).join(', ')}.`
                    : `Chat Coding will use ${activeIdeModels[0]?.display_name ?? 'the selected model'}.`
                  : activeIdeModels.length > 1
                    ? primaryAgentModelId
                      ? (() => {
                          const primary = allModels.find(m => m.id === primaryAgentModelId);
                          const route = getIdeModelToolRoute(
                            primaryAgentModelId ? selectedIdeReadiness[primaryAgentModelId] : undefined,
                            primary,
                            primaryAgentModelId ? chatOnlyModelIdsForRouting.has(primaryAgentModelId) : false,
                          );
                          return `Agent Mode uses one primary ${route.roleLabel}: ${primary?.display_name ?? 'the selected tool-capable model'}. Other selected models run as Chat Coding companions. Use Conductor to run a coordinated multi-tool-agent swarm.`;
                        })()
                      : 'Agent Mode needs one runnable tool agent. The selected models can stay as Chat Coding companions, but they cannot start an Agent swarm by themselves.'
                    : (() => {
                        const onlyModel = activeIdeModels[0];
                        const readiness = onlyModel ? selectedIdeReadiness[onlyModel.id] : undefined;
                        const route = getIdeModelToolRoute(
                          readiness,
                          onlyModel,
                          onlyModel ? chatOnlyModelIdsForRouting.has(onlyModel.id) : false,
                        );
                        return route.canStartAgent
                          ? `Agent Mode will use ${onlyModel?.display_name ?? 'the selected model'} as the primary ${route.roleLabel}.`
                          : `${onlyModel?.display_name ?? 'The selected model'} cannot start Agent Mode in this route. Use Chat Coding or choose a verified tool agent.`;
                      })()}
                {agentSubMode === 'agent' && activeIdeModels.length > 1 && (
                  <div className="ide-routing-note__roles">
                    {activeIdeModels.map(model => {
                      const readiness = selectedIdeReadiness[model.id];
                      const isPrimary = model.id === primaryAgentModelId;
                      const isMarkedChatOnly = chatOnlyModelIdsForRouting.has(model.id);
                      const route = getIdeModelToolRoute(readiness, model, isMarkedChatOnly);
                      const role = isPrimary ? `Primary ${route.roleLabel}` : 'Chat Coding Companion';
                      const detail = isPrimary
                        ? agentAllowWrite && !route.canWrite
                          ? `${route.detail} - read-only tools`
                          : route.detail
                        : route.kind === 'chat_coding_only'
                          ? route.detail
                          : `companion only; available route is ${route.roleLabel}`;
                      return (
                        <span
                          key={model.id}
                          className={`ide-routing-role-chip${isPrimary ? ' ide-routing-role-chip--tool' : ' ide-routing-role-chip--chat'} ide-routing-role-chip--${route.kind}`}
                          title={`${model.display_name}: ${detail}`}
                        >
                          {model.display_name}: {role}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {activeIdeModels.length > 0 && (
              <div className="ide-resource-summary" data-testid="ide-resource-summary">
                <div className="ide-resource-summary__header">
                  <span>Model Resources</span>
                  <small>Live lane evidence appears after a local model starts</small>
                </div>
                {(() => {
                  const snap = ideResourceSnapshot;
                  if (!snap) {
                    return (
                      <div className="ide-resource-system ide-resource-system--unknown" data-testid="ide-resource-live-snapshot">
                        <span>System load</span>
                        <strong>{ideResourceSnapshotError ? 'unavailable' : 'sampling...'}</strong>
                        {ideResourceSnapshotError && <small>{ideResourceSnapshotError}</small>}
                      </div>
                    );
                  }
                  const ramPct = resourcePercent(snap.ram_used_mb, snap.ram_total_mb);
                  const vramPct = resourcePercent(snap.vram_used_mb, snap.vram_total_mb);
                  const pressureHigh = snap.cpu_pct >= 85 || (ramPct ?? 0) >= 85 || (vramPct ?? 0) >= 90;
                  return (
                    <div
                      className={`ide-resource-system${pressureHigh ? ' ide-resource-system--warn' : ''}`}
                      data-testid="ide-resource-live-snapshot"
                    >
                      <div className="ide-resource-system__title">
                        <span>Live System Load</span>
                        <strong>{pressureHigh ? 'High pressure' : 'OK'}</strong>
                      </div>
                      <div className="ide-resource-card__grid">
                        <span>CPU</span>
                        <strong>{formatResourcePercent(snap.cpu_pct)}</strong>
                        <span>RAM</span>
                        <strong>{formatResourceRatio(snap.ram_used_mb, snap.ram_total_mb)}{ramPct !== null ? ` (${formatResourcePercent(ramPct)})` : ''}</strong>
                        <span>VRAM</span>
                        <strong>{formatResourceRatio(snap.vram_used_mb, snap.vram_total_mb)}{vramPct !== null ? ` (${formatResourcePercent(vramPct)})` : ''}</strong>
                        <span>Agents</span>
                        <strong>{snap.active_agents}</strong>
                      </div>
                      {pressureHigh && (
                        <small className="ide-resource-card__warning">
                          Warning: CPU, RAM, or VRAM is under heavy load. Stop or reduce local workers if the IDE feels slow.
                        </small>
                      )}
                      {snap.throttle_reason && <small>{snap.throttle_reason}</small>}
                    </div>
                  );
                })()}
                {activeIdeModels.map(model => {
                  const profile = getLlamaCppLaunchProfile(model);
                  const isLlamaCppRuntime = model.provider_type === 'llama_cpp' || isBitNet(model.model_name);
                  const estimatedParamsB = profile?.params_b
                    ?? estimateParamsBFromModelText(model.model_name)
                    ?? estimateParamsBFromModelText(model.display_name);
                  const loadedOn = profile
                    ? llamaCppLaneLabel(profile)
                    : isLlamaCppRuntime
                      ? 'Unknown until loaded'
                      : model.source_class === 'online_api'
                        ? 'Provider-managed'
                        : 'Runtime-managed';
                  const laneClass = profile?.load_lane ?? (isLlamaCppRuntime ? 'unknown' : 'provider');
                  const contextBudget = formatModelContextTokens(model.effective_context_tokens ?? model.max_context_tokens);
                  const configuredContext = model.max_context_tokens && model.effective_context_tokens && model.max_context_tokens !== model.effective_context_tokens
                    ? `Configured ${formatModelContextTokens(model.max_context_tokens)}`
                    : null;
                  const speedLine = model.last_latency_ms
                    ? `TTFR: ${(model.last_latency_ms / 1000).toFixed(1)}s`
                    : 'Speed: not measured';
                  const vramLine = profile && profile.vram_total_mb > 0
                    ? `VRAM: ${formatModelMemoryMb(profile.vram_available_mb)} / ${formatModelMemoryMb(profile.vram_total_mb)}`
                    : isLlamaCppRuntime
                      ? 'VRAM: unknown until loaded'
                      : 'VRAM: provider-managed';
                  const offloadLine = profile
                    ? profile.offload_layers > 0
                      ? `Offload: ${profile.offload_layers} layers`
                      : 'Offload: none'
                    : isLlamaCppRuntime
                      ? 'Offload: pending model start'
                      : 'Offload: provider-managed';
                  const cpuOnlyLarge = profile?.load_lane === 'cpu' && (estimatedParamsB ?? 0) > 8;
                  const contextDraft = getContextDraftForModel(model);
                  const contextSaving = ideContextSavingModelId === model.id;
                  return (
                    <div
                      key={model.id}
                      className={`ide-resource-card ide-resource-card--${laneClass}${cpuOnlyLarge ? ' ide-resource-card--warn' : ''}`}
                    >
                      <div className="ide-resource-card__title">
                        <span>{model.display_name}</span>
                        <strong>{loadedOn}</strong>
                      </div>
                      <div className="ide-resource-card__grid">
                        <span>Runtime</span>
                        <strong>{modelRuntimeLabel(model)}</strong>
                        <span>Loaded on</span>
                        <strong>{loadedOn}</strong>
                        <span>Context</span>
                        <strong>{contextBudget}</strong>
                        <span>Speed</span>
                        <strong>{speedLine}</strong>
                        <span>Memory</span>
                        <strong>{vramLine}</strong>
                        <span>Load</span>
                        <strong>{isLlamaCppRuntime ? normalizeLlamaCppLoadPreference(profile?.load_preference ?? llamaCppLoadPreference) : 'automatic'}</strong>
                      </div>
                      {configuredContext && <small>{configuredContext}; safe budget {contextBudget}.</small>}
                      {isLlamaCppRuntime && <small>{offloadLine}</small>}
                      <div className="ide-context-override" data-testid="ide-context-override">
                        <div className="ide-context-override__header">
                          <span>IDE context override</span>
                          <small>Agent startup packet uses this on the next run.</small>
                        </div>
                        <div className="ide-context-override__inputs">
                          <label>
                            <span>Window</span>
                            <input
                              type="number"
                              min={1024}
                              step={1024}
                              value={contextDraft.max}
                              placeholder="8192"
                              disabled={agentRunning || contextSaving}
                              onFocus={() => updateContextDraftForModel(model, {})}
                              onChange={event => updateContextDraftForModel(model, { max: event.target.value })}
                            />
                          </label>
                          <label>
                            <span>Safe</span>
                            <input
                              type="number"
                              min={1024}
                              step={1024}
                              value={contextDraft.safe}
                              placeholder="6963"
                              disabled={agentRunning || contextSaving}
                              onFocus={() => updateContextDraftForModel(model, {})}
                              onChange={event => updateContextDraftForModel(model, { safe: event.target.value })}
                            />
                          </label>
                        </div>
                        <div className="ide-context-override__actions">
                          <button
                            type="button"
                            className="ide-mini-btn"
                            disabled={agentRunning || contextSaving || !contextDraft.max.trim() || !contextDraft.safe.trim()}
                            onClick={() => handleSaveModelContextOverride(model)}
                          >
                            {contextSaving ? 'Saving...' : 'Save'}
                          </button>
                          <button
                            type="button"
                            className="ide-mini-btn ide-mini-btn--muted"
                            disabled={agentRunning || contextSaving}
                            onClick={() => handleResetModelContextOverride(model)}
                          >
                            Reset
                          </button>
                        </div>
                        {contextDraft.status && <small className="ide-context-override__status">{contextDraft.status}</small>}
                        {contextDraft.error && <small className="ide-context-override__error">{contextDraft.error}</small>}
                      </div>
                      {cpuOnlyLarge && (
                        <small className="ide-resource-card__warning">
                          Warning: this is a &gt;8B model running CPU-only. GPU / VRAM or Hybrid mode is recommended.
                        </small>
                      )}
                      {profile?.warning && <small className="ide-resource-card__warning">{profile.warning}</small>}
                    </div>
                  );
                })}
              </div>
            )}
            {ideMode === 'conductor' && isConductorMode && (
              <div className="ide-routing-note" data-testid="ide-routing-note">
                {orchestraIds.length > 0
                  ? `Conductor will coordinate ${orchestraIds.length} selected worker${orchestraIds.length === 1 ? '' : 's'} for tool-capable swarm coding: ${orchestraIds.map(id => allModels.find(m => m.id === id)?.display_name ?? id).join(', ')}.`
                  : 'Conductor needs at least one selected worker model for mixed local/API tool swarm coding.'}
              </div>
            )}
          </div>
        )}

        {/* ── Agent live stats bar ── */}
        {ideMode === 'manual' && agentSubMode === 'agent' && ideToolReadinessWarning && (() => {
          const warningModel = allModels.find(m => m.id === ideToolReadinessWarning.model_id);
          const canAttemptWarningModel = ideReadinessCanAttemptAgent(ideToolReadinessWarning, warningModel);
          const warningAllowsWrite = ideReadinessAllowsWrite(ideToolReadinessWarning, warningModel);
          return (
            <div
              className={`ide-tool-readiness-banner${canAttemptWarningModel ? ' ide-tool-readiness-banner--advisory' : ''}`}
              data-testid="ide-agent-tool-readiness-warning"
            >
              <div className="ide-tool-readiness-banner__body">
                <div className="ide-tool-readiness-banner__title">
                  {ideToolReadinessWarning.warning_title}
                  <span>{ideToolReadinessWarning.mode_label}</span>
                </div>
                <p>
                  {canAttemptWarningModel
                    ? 'More AI will try this selected local model. If the runtime fails, the real failure will appear in the Agent Console.'
                    : ideToolReadinessWarning.warning_message}
                </p>
                {ideOllamaPullStatus && (
                  <p className="ide-tool-readiness-banner__evidence">{ideOllamaPullStatus}</p>
                )}
                <details className="ide-tool-readiness-banner__details">
                  <summary>Details</summary>
                  <p>{ideToolReadinessWarning.warning_message}</p>
                  <p>
                    {ideToolReadinessWarning.evidence_label}
                    {ideToolReadinessWarning.evidence_notes ? ` ${ideToolReadinessWarning.evidence_notes}` : ''}
                  </p>
                </details>
              </div>
              <div className="ide-tool-readiness-banner__actions">
                {!canAttemptWarningModel && (
                  <button
                    type="button"
                    onClick={() => {
                      setAgentSubMode('chat');
                      setIdeToolReadinessWarning(null);
                      promptTextareaRef.current?.focus();
                    }}
                  >
                    {ideToolReadinessWarning.fallback_action_label || 'Switch to Chat Coding'}
                  </button>
                )}
                {agentAllowWrite && !warningAllowsWrite && (
                  <button type="button" onClick={() => setAgentAllowWrite(false)}>
                    Turn Off Write Files
                  </button>
                )}
                {ideToolReadinessWarning.certification_level === 'not_installed'
                  && ideToolReadinessWarning.provider_type === 'ollama'
                  && ideToolReadinessWarning.model_name && (
                  <button
                    type="button"
                    className="ide-tool-readiness-banner__continue"
                    onClick={() => {
                      setIdeOllamaPullStatus(`Starting Ollama pull for ${ideToolReadinessWarning.model_name}...`);
                      invoke('pull_ollama_model_queue', { models: [ideToolReadinessWarning.model_name] })
                        .catch(error => {
                          setIdeOllamaPullStatus(`Pull failed for ${ideToolReadinessWarning.model_name}: ${String(error)}`);
                        });
                    }}
                  >
                    Pull Tag
                  </button>
                )}
                <button type="button" onClick={() => setIdeToolReadinessWarning(null)}>
                  Dismiss
                </button>
              </div>
            </div>
          );
        })()}

        {ideMode === 'manual' && agentSubMode === 'agent' && (agentRunning || agentTurnCount > 0) && (
          <div className="ide-agent-stats-bar">
            {agentRunning ? (
              <>
                <span className="ide-agent-stats-dot" />
                {/* B3-2: Current phase pill */}
                {agentCurrentPhase && (
                  <>
                    <span className="ide-agent-phase-pill">{agentCurrentPhase}</span>
                    <span className="ide-agent-stats-sep">·</span>
                  </>
                )}
                <span className="ide-agent-stats-item" title="Total elapsed time">
                  ⏱ {agentElapsedSecs < 60
                    ? `${agentElapsedSecs}s`
                    : `${Math.floor(agentElapsedSecs / 60)}m ${agentElapsedSecs % 60}s`}
                </span>
                <span className="ide-agent-stats-sep">·</span>
                {/* B5-1: Plain-English current action */}
                {agentLastAction && (
                  <>
                    <span className="ide-agent-last-action" title="Current agent action">{agentLastAction}</span>
                    <span className="ide-agent-stats-sep">·</span>
                  </>
                )}
                <span
                  className="ide-agent-stats-item"
                  title="Time waiting for current model response"
                  style={agentTurnSecs > 90 ? { color: '#f59e0b', fontWeight: 600 } : undefined}
                >
                  Turn {agentTurnCount + 1} — {agentTurnSecs}s
                  {agentTurnSecs > 90 && ' ⚠ slow'}
                </span>
                {/* B5-2: Stop & Save shortcut when current turn is stalled > 90s */}
                {agentTurnSecs > 90 && (
                  <>
                    <span className="ide-agent-stats-sep">·</span>
                    <button
                      className="ide-agent-stop-save-btn"
                      onClick={() => handleStopAgent()}
                      title="Turn is taking over 90 seconds — stop now and save context"
                    >
                      💾 Stop & Save
                    </button>
                  </>
                )}
                <span className="ide-agent-stats-sep">·</span>
                <span className="ide-agent-stats-item" title={`Tool calls made (budget: ${agentMaxToolCalls})`}
                  style={agentToolCallCount >= agentMaxToolCalls * 0.8 ? { color: '#f59e0b' } : undefined}>
                  🔧 {agentToolCallCount}/{agentMaxToolCalls}
                </span>
                {agentNoteCount > 0 && (
                  <>
                    <span className="ide-agent-stats-sep">·</span>
                    <span className="ide-agent-stats-item" title="Notes saved via agent_note — survive context pruning" style={{ color: '#4ade80' }}>
                      📝 {agentNoteCount}
                    </span>
                  </>
                )}
                <span className="ide-agent-stats-sep">·</span>
                <span className="ide-agent-stats-item" title="Tokens sent to model (cumulative)">
                  ↑ {agentTotalIn.toLocaleString()}
                </span>
                <span className="ide-agent-stats-item ide-agent-stats-out" title="Tokens received from model (cumulative)">
                  ↓ {agentTotalOut.toLocaleString()}
                </span>
                <span className="ide-agent-stats-item ide-agent-stats-speed" title="Output token speed for this run">
                  {agentOutputTokenSpeed}
                </span>
                <span
                  className="ide-agent-stats-item ide-agent-stats-ttft"
                  title={agentLastTurnMs != null
                    ? `True time to first model output for the last completed turn. Last turn duration: ${Math.round(agentLastTurnMs)}ms.`
                    : 'True time to first model output for the last completed turn.'}
                >
                  {agentTtftLabel}
                </span>
                <span
                  className="ide-agent-stats-item ide-agent-stats-provider-context"
                  title="Provider-reported active prompt/context tokens for the last completed model turn when the runtime exposes usage."
                >
                  {agentProviderContextLabel}
                </span>
                <span
                  className={`ide-agent-stats-item ide-agent-stats-context ide-agent-stats-context--${agentContextUsageLevel}`}
                  title="Rolling context budget consumption uses observed input/output tokens against the smallest selected model safe budget."
                >
                  {agentContextUsageLabel}
                </span>
                {contextPrunedCount > 0 && (
                  <>
                    <span className="ide-agent-stats-sep">Â·</span>
                    <span
                      className="ide-agent-stats-item ide-agent-stats-context--warn"
                      title={`Rolling context pruned ${contextPrunedCount} time${contextPrunedCount === 1 ? '' : 's'} this run to stay within context budget`}
                    >
                      âœ‚ {contextPrunedCount}
                    </span>
                  </>
                )}
                {(() => {
                  const pricing = catalogPricing[agentModelName];
                  if (!pricing) return null;
                  const cost = (agentTotalIn / 1_000_000) * pricing.in + (agentTotalOut / 1_000_000) * pricing.out;
                  if (cost < 0.001) return null;
                  return (
                    <>
                      <span className="ide-agent-stats-sep">·</span>
                      <span className="ide-agent-stats-item ide-agent-stats-cost" title="Estimated cost for this run">
                        ~${cost.toFixed(cost < 0.10 ? 3 : 2)}
                      </span>
                    </>
                  );
                })()}
                <span className="ide-agent-stats-sep">·</span>
                <button
                  className="ide-agent-stop-btn"
                  data-testid="ide-agent-interrupt"
                  onClick={() => handleStopAgent()}
                  title="Stop / Change Direction - saves context so you can correct the next step"
                >
                  Stop / Change Direction
                </button>
              </>
            ) : (
              <>
                <span className="ide-agent-stats-item ide-agent-stats-done" title="Run complete">✓ Done</span>
                <span className="ide-agent-stats-sep">·</span>
                <span className="ide-agent-stats-item" title="Total elapsed time">
                  ⏱ {agentElapsedSecs < 60
                    ? `${agentElapsedSecs}s`
                    : `${Math.floor(agentElapsedSecs / 60)}m ${agentElapsedSecs % 60}s`}
                </span>
                <span className="ide-agent-stats-sep">·</span>
                <span className="ide-agent-stats-item">{agentTurnCount} turns</span>
                <span className="ide-agent-stats-sep">·</span>
                <span className="ide-agent-stats-item" title="Tool calls made">🔧 {agentToolCallCount}</span>
                {agentNoteCount > 0 && (
                  <>
                    <span className="ide-agent-stats-sep">·</span>
                    <span className="ide-agent-stats-item" style={{ color: '#4ade80' }} title="Notes saved">📝 {agentNoteCount}</span>
                  </>
                )}
                {contextPrunedCount > 0 && (
                  <>
                    <span className="ide-agent-stats-sep">·</span>
                    <span className="ide-agent-stats-item" style={{ color: '#f59e0b' }} title={`Rolling context pruned ${contextPrunedCount} time${contextPrunedCount === 1 ? '' : 's'} this run to stay within context budget`}>✂ {contextPrunedCount}</span>
                  </>
                )}
                <span className="ide-agent-stats-sep">·</span>
                <span className="ide-agent-stats-item" title="Total tokens in">↑ {agentTotalIn.toLocaleString()}</span>
                <span className="ide-agent-stats-item ide-agent-stats-out" title="Total tokens out">↓ {agentTotalOut.toLocaleString()}</span>
                <span className="ide-agent-stats-item ide-agent-stats-speed" title="Output token speed for this run">{agentOutputTokenSpeed}</span>
                <span
                  className="ide-agent-stats-item ide-agent-stats-ttft"
                  title={agentLastTurnMs != null
                    ? `True time to first model output for the last completed turn. Last turn duration: ${Math.round(agentLastTurnMs)}ms.`
                    : 'True time to first model output for the last completed turn.'}
                >
                  {agentTtftLabel}
                </span>
                <span
                  className="ide-agent-stats-item ide-agent-stats-provider-context"
                  title="Provider-reported active prompt/context tokens for the last completed model turn when the runtime exposes usage."
                >
                  {agentProviderContextLabel}
                </span>
                <span
                  className={`ide-agent-stats-item ide-agent-stats-context ide-agent-stats-context--${agentContextUsageLevel}`}
                  title="Rolling context budget consumption uses observed input/output tokens against the smallest selected model safe budget."
                >
                  {agentContextUsageLabel}
                </span>
                {(() => {
                  const pricing = catalogPricing[agentModelName];
                  if (!pricing) return null;
                  const cost = (agentTotalIn / 1_000_000) * pricing.in + (agentTotalOut / 1_000_000) * pricing.out;
                  if (cost < 0.001) return null;
                  return (
                    <>
                      <span className="ide-agent-stats-sep">·</span>
                      <span className="ide-agent-stats-item ide-agent-stats-cost" title="Total cost for this run">
                        ${cost.toFixed(cost < 0.10 ? 3 : 2)}
                      </span>
                    </>
                  );
                })()}
                {/* B1-2: Session total cost — accumulates across all runs */}
                {sessionTotalCost >= 0.001 && (
                  <>
                    <span className="ide-agent-stats-sep">·</span>
                    <span
                      className="ide-agent-stats-item ide-agent-session-cost"
                      title={`Session total: $${sessionTotalCost.toFixed(4)} — accumulated across all runs in this conversation`}
                    >
                      Session: ${sessionTotalCost.toFixed(sessionTotalCost < 0.10 ? 3 : 2)}
                    </span>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {/* 2-A: Intent narration — last sentence the agent wrote before its most recent tool call */}
        {agentRunning && lastIntentText && ideMode === 'manual' && agentSubMode === 'agent' && (
          <div className="ide-intent-narration" title="What the agent said it was about to do">
            💭 {lastIntentText}
          </div>
        )}

        {/* Sprint 8: M1-2 Backtrack banner — file re-read >3× */}
        {agentInterruptCheckpoint && ideMode === 'manual' && agentSubMode === 'agent' && (
          <div
            className={`ide-agent-interrupt-banner ide-agent-interrupt-banner--${agentInterruptCheckpoint.status}`}
            data-testid="ide-agent-interrupt-banner"
          >
            <strong>
              {agentInterruptCheckpoint.status === 'cancellation_requested'
                ? 'Stop requested.'
                : 'Stopped. What would you like to change?'}
            </strong>
            <span>{buildAgentInterruptCheckpointMessage(agentInterruptCheckpoint)}</span>
            <button
              type="button"
              onClick={() => promptTextareaRef.current?.focus()}
              disabled={agentInterruptCheckpoint.status === 'cancellation_requested'}
            >
              Type correction
            </button>
          </div>
        )}

        {backtrackBanner && ideMode === 'manual' && agentSubMode === 'agent' && (
          <div className="ide-collab-banner ide-collab-banner--backtrack" title="Agent re-read this file many times — possible looping">
            {backtrackBanner}
            <button className="ide-collab-banner-close" type="button" aria-label="Dismiss repeated-read warning" onClick={() => setBacktrackBanner(null)}>✕</button>
          </div>
        )}

        {/* Sprint 8: N1-2 Divergence banner — agent focus differs from human's active file */}
        {divergenceBanner && ideMode === 'manual' && agentSubMode === 'agent' && (
          <div className="ide-collab-banner ide-collab-banner--divergence" title="Agent is working in a different area than you're focused on">
            {divergenceBanner}
            <button className="ide-collab-banner-close" type="button" aria-label="Dismiss focus-divergence warning" onClick={() => setDivergenceBanner(null)}>✕</button>
          </div>
        )}

        {/* B1-3: Large-context confirmation dialog */}
        {largeContextPending !== null && (
          <div className="ide-large-ctx-overlay">
            <div className="ide-large-ctx-dialog">
              <div className="ide-large-ctx-icon">⚠</div>
              <div className="ide-large-ctx-title">Large context — this run may be slow and expensive</div>
              <div className="ide-large-ctx-body">
                Your conversation history is over 50,000 estimated tokens.
                Starting a new conversation will be faster and cheaper.
              </div>
              <div className="ide-large-ctx-actions">
                <button className="ide-large-ctx-btn ide-large-ctx-btn--proceed"
                  onClick={() => {
                    const text = largeContextPending;
                    setLargeContextPending(null);
                    setPromptText(text);
                    setTimeout(() => handleSendAgentLoop(true), 0);
                  }}>
                  Send anyway
                </button>
                <button className="ide-large-ctx-btn ide-large-ctx-btn--new"
                  onClick={() => {
                    const text = largeContextPending;
                    setLargeContextPending(null);
                    startNewIdeConversation();
                    setPromptText(text);
                  }}>
                  Start fresh conversation
                </button>
                <button className="ide-large-ctx-btn ide-large-ctx-btn--cancel"
                  onClick={() => { setLargeContextPending(null); setPromptText(largeContextPending ?? ''); }}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {/* J1: Session tool approval dialog */}
        {toolApprovalRequest && (
          <div className="ide-tool-approval">
            <div className="ide-tool-approval-header">
              <span className="ide-tool-approval-icon">⚡</span>
              <span className="ide-tool-approval-title">Agent wants to define a session tool</span>
            </div>
            <div className="ide-tool-approval-body">
              <div className="ide-tool-approval-field">
                <span className="ide-tool-approval-label">Name:</span>
                <code className="ide-tool-approval-value">{toolApprovalRequest.name}</code>
              </div>
              <div className="ide-tool-approval-field">
                <span className="ide-tool-approval-label">Purpose:</span>
                <span className="ide-tool-approval-value">{toolApprovalRequest.description}</span>
              </div>
              <div className="ide-tool-approval-field">
                <span className="ide-tool-approval-label">Script:</span>
                <code className="ide-tool-approval-script">{toolApprovalRequest.script}</code>
              </div>
              <div className="ide-tool-approval-note">
                This tool will only be active for this session. No permanent changes to the codebase.
              </div>
            </div>
            <div className="ide-tool-approval-actions">
              <button className="ide-tool-approval-allow" onClick={() => approveSessionTool(true)}>
                ✅ Allow for this session
              </button>
              <button className="ide-tool-approval-deny" onClick={() => approveSessionTool(false)}>
                ✕ Deny
              </button>
            </div>
          </div>
        )}

        {/* I0-2: Debate sandbox status banner */}
        {debatePhase !== 'idle' && debatePhase !== 'review' && (
          <div className="ide-debate-banner">
            <span className="ide-debate-banner-icon">🏖</span>
            <span className="ide-debate-banner-text">
              {debatePhase === 'creating' && 'Creating isolated debate sandbox…'}
              {debatePhase === 'phase2' && `🤖 Agent B (${activeIdeModels[1]?.display_name ?? 'Challenger'}) is reading the codebase to find flaws in Agent A's findings…`}
              {debatePhase === 'phase3' && `🤖 Agent A (${activeIdeModels[0]?.display_name ?? 'Defender'}) is defending or revising its position…`}
              {debatePhase === 'applying' && 'Applying changes to your workspace…'}
            </span>
            <span className="ide-debate-banner-safe">Sandboxed — your workspace is untouched</span>
          </div>
        )}

        {/* I0-3: Debate review panel */}
        {debatePhase === 'review' && (
          <div className="ide-debate-review">
            <div className="ide-debate-review-header">
              <span className="ide-debate-review-title">⚖ Debate Complete</span>
              {debateDiff && debateDiff.stat_summary && (
                <span className="ide-debate-review-stat">{debateDiff.stat_summary}</span>
              )}
              <button className="ide-debate-dismiss" onClick={cleanupDebate} title="Discard debate — apply nothing">
                ✕ Discard
              </button>
            </div>

            {/* Side-by-side: Agent A position vs Agent B challenge */}
            <div className="ide-debate-columns">
              <div className="ide-debate-col ide-debate-col--a">
                <div className="ide-debate-col-header">
                  🛡 {activeIdeModels[0]?.display_name ?? 'Agent A'} (Defender)
                </div>
                <div className="ide-debate-col-body">
                  {debateAgentAMsgs.filter(m => m.role === 'assistant').map((m, i) => (
                    <p key={i} style={{ whiteSpace: 'pre-wrap', fontSize: '0.8rem', margin: 0 }}>
                      {renderAgentText(m.text)}
                    </p>
                  ))}
                  {debateAgentAMsgs.filter(m => m.role === 'assistant').length === 0 && (
                    <div className="ide-debate-col-empty">No response from Agent A</div>
                  )}
                </div>
              </div>
              <div className="ide-debate-col ide-debate-col--b">
                <div className="ide-debate-col-header">
                  ⚔ {activeIdeModels[1]?.display_name ?? 'Agent B'} (Challenger)
                </div>
                <div className="ide-debate-col-body">
                  {debateAgentBMsgs.filter(m => m.role === 'assistant').map((m, i) => (
                    <p key={i} style={{ whiteSpace: 'pre-wrap', fontSize: '0.8rem', margin: 0 }}>
                      {renderAgentText(m.text)}
                    </p>
                  ))}
                  {debateAgentBMsgs.filter(m => m.role === 'assistant').length === 0 && (
                    <div className="ide-debate-col-empty">No response from Agent B</div>
                  )}
                </div>
              </div>
            </div>

            <div className="ide-debate-synthesis">
              <div>
                <strong>Agreed Changes</strong>
                <ul>
                  {debateSynthesis.agreed.map((item, index) => (
                    <li key={`agree-${index}`}>{item}</li>
                  ))}
                </ul>
              </div>
              <div>
                <strong>Disputed Risks</strong>
                <ul>
                  {debateSynthesis.disputed.map((item, index) => (
                    <li key={`dispute-${index}`}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>

            {/* File change decisions */}
            {debateDiff && debateDiff.changed_files.length > 0 && (
              <div className="ide-debate-changes">
                <div className="ide-debate-changes-header">
                  📁 Changes made in the sandbox ({debateDiff.changed_files.length} file{debateDiff.changed_files.length !== 1 ? 's' : ''}):
                </div>
                <div className="ide-debate-file-list">
                  {debateDiff.changed_files.map(f => (
                    <span key={f} className="ide-debate-file-chip">{f}</span>
                  ))}
                </div>
                <div className="ide-debate-actions">
                  <button
                    className="ide-debate-apply"
                    onClick={() => applyDebateChanges(debateDiff.changed_files)}
                    title="Copy all changed files from the sandbox to your real workspace"
                  >
                    ✅ Apply all changes
                  </button>
                  <button className="ide-debate-discard" onClick={cleanupDebate}>
                    ✕ Discard all changes
                  </button>
                </div>
              </div>
            )}
            {debateDiff && debateDiff.changed_files.length === 0 && (
              <div className="ide-debate-no-changes">
                No files were modified in the sandbox — both agents only read the codebase.
              </div>
            )}
            {debateError && (
              <div className="ide-debate-error">⚠ {debateError}</div>
            )}
          </div>
        )}

        {/* B2-1: Plan approval bar — shown after a plan-only response completes */}
        {planAwaitingApproval && !agentRunning && (
          <div className="ide-plan-approval-bar">
            <span className="ide-plan-approval-label">🗺 Plan ready — approve to execute:</span>
            <button className="ide-plan-proceed-btn" onClick={handlePlanProceed}>
              ✅ Proceed
            </button>
            <button className="ide-plan-edit-btn" onClick={handlePlanEdit}>
              ✏ Edit Plan
            </button>
            <button
              className="ide-plan-conductor-btn"
              onClick={handleSendPlanToConductor}
              title="Save this plan as a Conductor intake file so the Conductor can distribute tasks to sub-agents"
              style={{ background: 'var(--color-accent)', color: '#fff', border: 'none', borderRadius: 6, padding: '4px 10px', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 600 }}
            >
              🎼 → Conductor
            </button>
            <button className="ide-plan-dismiss-btn" onClick={() => setPlanAwaitingApproval(false)}>
              ✕
            </button>
          </div>
        )}

        {/* Right panel tab bar */}
        <div className="ide-prompt-header">
          <div className="ide-terminal-tabs">
            <button
              className={`ide-terminal-tab${rightTab === 'ai' ? ' active' : ''}`}
              onClick={() => setRightTab('ai')}
            >{isConductorMode ? '🎼 CONDUCTOR' : '🤖 AI'}</button>
            <button
              className={`ide-terminal-tab${rightTab === 'notes' ? ' active' : ''}`}
              onClick={() => { setRightTab('notes'); loadNotesData(); }}
            >
              📝 NOTES
              {notesUnread > 0 && (
                <span className="ide-notes-unread-badge">{notesUnread}</span>
              )}
            </button>
            {isConductorMode && (
              <button
                className={`ide-terminal-tab${rightTab === 'monitor' ? ' active' : ''}`}
                onClick={() => setRightTab('monitor')}
              >
                📡 MONITOR
                {isExecuting && <span style={{ marginLeft: 4, color: '#4ade80', animation: 'pulse 1s infinite' }}>●</span>}
              </button>
            )}
            {loadedModules.filter(m => m.metadata.panel === 'right_tab').map(m => (
              <button
                key={m.metadata.id}
                className={`ide-terminal-tab${rightTab === m.metadata.id ? ' active' : ''}`}
                onClick={() => setRightTab(m.metadata.id)}
              >{m.metadata.icon} {m.metadata.title}</button>
            ))}
          </div>
          {rightTab === 'ai' && conductorDisplayMessages.length > 0 && (
            <div className="ide-chat-export-btns">
              <button className="ide-chat-export-btn" onClick={copyIdeChat} title={t('idews.copyConversationTitle', 'Copy conversation to clipboard')}>
                {ideCopied ? t('idews.copied', 'Copied!') : t('idews.copy', 'Copy')}
              </button>
              <button className="ide-chat-export-btn ide-chat-export-btn--save" onClick={saveIdeChat} title={t('idews.saveConversationTitle', 'Save conversation as Markdown')}>
                {ideSaved ? t('idews.savedMd', 'Saved!') : t('idews.saveMd', 'Save MD')}
              </button>
              <button
                className="ide-chat-export-btn"
                onClick={() => {
                  if (newSessionConfirmArmed) startNewIdeConversation();
                  else setNewSessionConfirmArmed(true);
                }}
                title={newSessionConfirmArmed
                  ? 'Click again to archive the visible session and start fresh.'
                  : 'New Session - clears the visible conversation and starts a fresh context window. Previous turns are saved in the DB.'}
                style={{ borderColor: 'rgba(248,113,113,0.35)', color: '#f87171' }}
              >
                {newSessionConfirmArmed ? 'Confirm New' : '+ New'}
              </button>
            </div>
          )}
        </div>

        {/* Right-tab modules */}
        {rightTab !== 'ai' && rightTab !== 'notes' && (() => {
          const mod = loadedModules.find(m => m.metadata.id === rightTab);
          if (!mod) return null;
          const runtimeProps: ModuleRuntimeProps = {
            workspacePath,
            activeFile,
            fileContent: editedContentRef.current || fileContent,
            terminalRun: (cmd: string) => {
              setTerminalInput(cmd);
              setTerminalTab('terminal');
              if (!terminalOpen) setTerminalOpen(true);
            },
          };
          return <div className="ide-module-panel"><mod.Component {...runtimeProps} /></div>;
        })()}

        {/* H1-1 / H2-1: Notes panel */}
        {rightTab === 'notes' && (
          <div className="ide-notes-panel">

            {/* ── 1-B / L1-1: SyncScore + Momentum + Sparkline ── */}
            {(lastSyncScore !== null || syncHistory.length > 0) && (
              <div className="ide-notes-sync-score" title="Collaboration quality from the last completed session (0–100).">
                <div className="ide-notes-sync-row">
                  <span className="ide-notes-sync-label">Sync</span>
                  <span className="ide-notes-sync-value" style={{ color: (lastSyncScore ?? 0) >= 80 ? '#4ade80' : (lastSyncScore ?? 0) >= 50 ? '#fbbf24' : '#f87171' }}>
                    {lastSyncScore ?? '–'}
                  </span>
                  {lastMomentumScore !== null && (
                    <>
                      <span className="ide-notes-sync-label" style={{ marginLeft: 10 }}>Momentum</span>
                      <span className="ide-notes-sync-value" style={{ color: lastMomentumScore >= 70 ? '#4ade80' : lastMomentumScore >= 40 ? '#fbbf24' : '#f87171' }}>
                        {lastMomentumScore}
                      </span>
                    </>
                  )}
                  {lastAuditQuality !== null && lastAuditQuality > 0 && (
                    <>
                      <span className="ide-notes-sync-label" style={{ marginLeft: 10 }}>Audit</span>
                      <span className="ide-notes-sync-value" style={{ color: lastAuditQuality >= 7 ? '#4ade80' : lastAuditQuality >= 4 ? '#fbbf24' : '#f87171' }}>
                        {lastAuditQuality}/10
                      </span>
                    </>
                  )}
                </div>
                {/* 1-B: Sparkline — last 10 sync scores */}
                {syncHistory.length > 1 && (() => {
                  const scores = [...syncHistory].reverse(); // oldest first
                  return (
                    <div className="ide-notes-sparkline" title="Sync score trend — last 10 sessions (oldest → newest)">
                      {scores.map((s, i) => {
                        const h = Math.max(4, Math.round((s.sync_score / 100) * 32));
                        const color = s.sync_score >= 80 ? '#4ade80' : s.sync_score >= 50 ? '#fbbf24' : '#f87171';
                        const outcomeIcon = s.outcome === 'confirmed' ? '✅' : s.outcome === 'regressed' ? '⚠' : s.outcome === 'followed_up' ? '🔄' : '';
                        return (
                          <div key={i} className="ide-sparkline-col" title={`${s.date}: Sync ${s.sync_score} — ${s.task.slice(0, 60)}${outcomeIcon ? ' ' + outcomeIcon : ''}`}>
                            <div className="ide-sparkline-bar" style={{ height: h, background: color }} />
                            {outcomeIcon && <span className="ide-sparkline-outcome">{outcomeIcon}</span>}
                          </div>
                        );
                      })}
                      <span className="ide-notes-sync-hint" style={{ fontSize: 10, marginLeft: 4 }}>
                        {scores.length} sessions
                      </span>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* ── P1-3: Project Personality — inferred temperament ── */}
            {(() => {
              const TEMPERAMENTS = ['experimental', 'conservative', 'safety-critical', 'velocity-focused', 'audit-heavy', 'exploratory'];
              const TEMPERAMENT_EMOJI: Record<string, string> = {
                experimental: '🧪', conservative: '🛡', 'safety-critical': '🔒',
                'velocity-focused': '⚡', 'audit-heavy': '🔍', exploratory: '🌎',
              };
              return (
                <div className="ide-notes-personality">
                  <div className="ide-notes-section-hdr" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    🧠 Project Temperament
                    {projectPersonality?.human_override && (
                      <span className="ide-personality-override-badge" title="This temperament was set by you (active for 30 days)">Manual override</span>
                    )}
                  </div>
                  {projectPersonality ? (
                    <>
                      <div className="ide-personality-row">
                        <span className="ide-personality-emoji">
                          {TEMPERAMENT_EMOJI[projectPersonality.temperament] ?? '🧠'}
                        </span>
                        <span className="ide-personality-name">{projectPersonality.temperament}</span>
                        <span className="ide-personality-conf" title="Statistical confidence from session history">
                          {Math.round((projectPersonality.confidence ?? 0) * 100)}%
                        </span>
                      </div>
                      {projectPersonality.signals && projectPersonality.signals.length > 0 && (
                        <div className="ide-personality-signals">
                          {projectPersonality.signals.slice(0, 3).map((s, i) => (
                            <span key={i} className="ide-personality-signal">{s.reason}</span>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="ide-notes-empty">
                      Temperament is inferred automatically after 5+ sessions. Run the agent a few times to build up history.
                    </div>
                  )}
                  {/* Override dropdown */}
                  <div className="ide-personality-override">
                    <span className="ide-personality-override-label">Override:</span>
                    <select
                      className="ide-personality-override-select"
                      value={projectPersonality?.human_override ?? ''}
                      onChange={e => {
                        const v = e.target.value;
                        if (v) applyTemperamentOverride(v);
                      }}
                    >
                      <option value="">— auto-detect —</option>
                      {TEMPERAMENTS.map(t => (
                        <option key={t} value={t}>
                          {TEMPERAMENT_EMOJI[t]} {t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })()}

            {/* ── Peer messages (highest priority — actionable) ── */}
            {notesPeerMsgs.filter(m => !m.dismissed).length > 0 && (
              <div className="ide-notes-section">
                <div className="ide-notes-section-hdr">✉ From Previous Agent Session</div>
                {notesPeerMsgs.filter(m => !m.dismissed).map((pm: any) => (
                  <div key={pm.id} className="ide-notes-peer-msg">
                    <div className="ide-notes-peer-msg-text">{pm.content}</div>
                    <div className="ide-notes-peer-msg-meta">
                      <span>{pm.created_at?.split('T')[0]}</span>
                      <button className="ide-notes-dismiss-btn" onClick={() => dismissPeer(pm.id)}>
                        ✓ Dismiss
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* ── Session working notes ── */}
            {notesWorkingMem.length > 0 && (
              <div className="ide-notes-section">
                <div className="ide-notes-section-hdr">📝 Session Notes ({notesWorkingMem.length})</div>
                {notesWorkingMem.map((n: any) => (
                  <div key={n.id} className={`ide-notes-item ide-notes-type-${n.note_type ?? 'note'}`}>
                    <span className="ide-notes-type-tag">{noteTypeEmoji(n.note_type ?? 'note')}</span>
                    <span className="ide-notes-item-text">{n.note}</span>
                  </div>
                ))}
              </div>
            )}
            {notesWorkingMem.length === 0 && agentSessionIdRef.current && (
              <div className="ide-notes-section">
                <div className="ide-notes-section-hdr">📝 Session Notes</div>
                <div className="ide-notes-empty">No notes yet this session. The agent posts notes with the <code>agent_note</code> tool.</div>
              </div>
            )}

            {/* ── Design Philosophy ── */}
            <div className="ide-notes-section">
              <div className="ide-notes-section-hdr" style={{ display: 'flex', alignItems: 'center' }}>
                📜 Design Philosophy
                <button
                  className="ide-notes-philosophy-btn"
                  onClick={openPhilosophy}
                  title="Open or create .more_ai/philosophy.md — governing values injected at every agent session"
                >
                  Edit
                </button>
              </div>
              <div className="ide-notes-philosophy-hint">
                Governing values in <code>.more_ai/philosophy.md</code> are injected at every agent session when COE is active.
              </div>
            </div>

            {/* ── Long-term lessons (scars first) ── */}
            <div className="ide-notes-section">
              <div className="ide-notes-section-hdr">🧠 Long-Term Lessons</div>

              {/* Operational Scars — permanent, never decay, shown first */}
              {notesLessons.filter((l: any) => l.is_scar).map((l: any) => (
                <div key={l.id} className="ide-notes-scar">
                  <div className="ide-notes-scar-badge">⚠️ Operational Scar</div>
                  <div className="ide-notes-scar-text">{l.lesson}</div>
                  <div className="ide-notes-scar-meta">
                    {l.scar_date && (
                      <span className="ide-notes-scar-date" title="Date of incident">📅 {l.scar_date}</span>
                    )}
                    <span title="Confidence locked at 100% — scars never decay">🔒 Permanent</span>
                    <button
                      className="ide-notes-unscar-btn"
                      onClick={() => unmarkScar(l.id)}
                      title="Remove scar designation — reverts to a regular lesson"
                    >
                      Unmark
                    </button>
                  </div>
                </div>
              ))}

              {/* Regular lessons */}
              {notesLessons.filter((l: any) => !l.is_scar).length === 0 && notesLessons.filter((l: any) => l.is_scar).length === 0 && (
                <div className="ide-notes-empty">
                  No lessons yet. They're auto-created when the same finding appears in 3+ sessions, or you can add one manually below.
                </div>
              )}
              {notesLessons.filter((l: any) => !l.is_scar).map((l: any) => (
                <div key={l.id} className="ide-notes-lesson">
                  <div className="ide-notes-lesson-text">{l.lesson}</div>
                  <div className="ide-notes-lesson-meta">
                    <span
                      className="ide-notes-confidence"
                      style={{ '--conf': l.confidence_score } as React.CSSProperties}
                      title={`Confirmed ${l.times_confirmed}×${l.times_contradicted > 0 ? ` · Contradicted ${l.times_contradicted}×` : ''}`}
                    >
                      {Math.round((l.confidence_score ?? 0.7) * 100)}%
                    </span>
                    <span className="ide-notes-confirms" title="Times confirmed">✓{l.times_confirmed}</span>
                    {(l.times_contradicted ?? 0) > 0 && (
                      <span className="ide-notes-contradicted" title="Times contradicted">✗{l.times_contradicted}</span>
                    )}
                    <button
                      className="ide-notes-scar-btn"
                      onClick={() => markAsScar(l.id)}
                      title="Elevate to Operational Scar — constitutional constraint that can never repeat"
                    >
                      ⚠️ Scar
                    </button>
                    <button
                      className="ide-notes-retire-btn"
                      onClick={() => retireLesson(l.id)}
                      title="Retire this lesson (mark inactive)"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              ))}

              {/* Manual lesson entry */}
              <div className="ide-notes-add-lesson">
                <input
                  className="ide-notes-add-input"
                  placeholder="Add a permanent lesson manually…"
                  value={newLessonText}
                  onChange={e => setNewLessonText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && newLessonText.trim()) addLesson(); }}
                />
                <button
                  className="ide-notes-add-btn"
                  onClick={addLesson}
                  disabled={!newLessonText.trim()}
                >
                  Add
                </button>
              </div>
            </div>

            {/* ── Dismissed peer messages (collapsed) ── */}
            {notesPeerMsgs.filter(m => m.dismissed).length > 0 && (
              <div className="ide-notes-section ide-notes-section--faded">
                <div className="ide-notes-section-hdr">✓ Dismissed Messages ({notesPeerMsgs.filter(m => m.dismissed).length})</div>
                {notesPeerMsgs.filter(m => m.dismissed).map((pm: any) => (
                  <div key={pm.id} className="ide-notes-peer-msg ide-notes-peer-msg--dismissed">
                    <div className="ide-notes-peer-msg-text">{pm.content}</div>
                    <div className="ide-notes-peer-msg-meta">
                      <span>{pm.created_at?.split('T')[0]}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* ── 1-E: Latest Agent Retrospective ── */}
            {(latestRetrospective || retroRunning) && (
              <div className="ide-notes-section">
                <div className="ide-notes-section-hdr" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>🪞 Latest Retrospective</span>
                  {latestRetrospective && (
                    <button className="ide-notes-philosophy-btn" style={{ fontSize: 11 }}
                      onClick={() => invoke('reveal_in_explorer', { path: latestRetrospective.file_path }).catch(() => alert(`reveal_in_explorer is not currently implemented in the backend. Unable to reveal: ${latestRetrospective.file_path}`))}>
                      Open file
                    </button>
                  )}
                </div>
                {retroRunning && <div className="ide-notes-empty" style={{ fontStyle: 'italic' }}>🔄 Running retrospective…</div>}
                {!retroRunning && latestRetrospective && (
                  <div className="ide-retro-text">
                    {latestRetrospective.text.split('\n').slice(0, 10).join('\n')}
                    {latestRetrospective.text.split('\n').length > 10 && (
                      <span className="ide-retro-more"> …{latestRetrospective.text.split('\n').length - 10} more lines</span>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ── 3-A: Session History button ── */}
            <div className="ide-notes-section">
              <button
                className="ide-notes-history-btn"
                onClick={async () => {
                  setSessionHistoryOpen(o => !o);
                  if (!sessionHistoryOpen) {
                    setSessionHistoryLoading(true);
                    try {
                      const hist = await invoke<SessionHistoryEntry[]>('get_session_history', {
                        workspacePath: workspacePath ?? '',
                        search: sessionHistorySearch || null,
                        limit: 20,
                        offset: 0,
                      });
                      setSessionHistory(hist);
                    } catch {}
                    setSessionHistoryLoading(false);
                  }
                }}
              >
                📋 Session History {sessionHistoryOpen ? '▲' : '▼'}
              </button>
              {sessionHistoryOpen && (
                <div className="ide-session-history">
                  <input
                    className="ide-session-history-search"
                    placeholder="Search sessions…"
                    value={sessionHistorySearch}
                    onChange={e => setSessionHistorySearch(e.target.value)}
                    onKeyDown={async e => {
                      if (e.key === 'Enter') {
                        setSessionHistoryLoading(true);
                        const hist = await invoke<SessionHistoryEntry[]>('get_session_history', {
                          workspacePath: workspacePath ?? '',
                          search: sessionHistorySearch || null,
                          limit: 20, offset: 0,
                        }).catch(() => []);
                        setSessionHistory(hist);
                        setSessionHistoryLoading(false);
                      }
                    }}
                  />
                  {sessionHistoryLoading && <div className="ide-notes-empty">Loading…</div>}
                  {!sessionHistoryLoading && sessionHistory.length === 0 && (
                    <div className="ide-notes-empty">No sessions recorded yet.</div>
                  )}
                  {sessionHistory.map(s => {
                    const outcomeColor = s.outcome === 'confirmed' ? '#4ade80' : s.outcome === 'regressed' ? '#f87171' : s.outcome === 'followed_up' ? '#60a5fa' : '#6b7280';
                    const outcomeIcon  = s.outcome === 'confirmed' ? '✅' : s.outcome === 'regressed' ? '⚠' : s.outcome === 'followed_up' ? '🔄' : '❓';
                    return (
                      <div key={s.session_id} className="ide-session-history-row" onClick={() => setExpandedHistoryId(expandedHistoryId === s.session_id ? null : s.session_id)}>
                        <div className="ide-session-history-header">
                          <span className="ide-session-history-date">{s.date}</span>
                          <span className="ide-session-history-task">{s.task.replace(/^\[Stopped\]\s*/, '').slice(0, 60)}</span>
                          <span className="ide-session-history-outcome" style={{ color: outcomeColor }} title={s.outcome}>{outcomeIcon}</span>
                          <span className="ide-session-history-scores">
                            Sync {s.sync_score} · {s.turn_count}t · {s.tool_call_count} calls
                          </span>
                        </div>
                        {expandedHistoryId === s.session_id && (
                          <div className="ide-session-history-detail">
                            <div><strong>Model:</strong> {s.model}</div>
                            {s.key_findings.length > 0 && (
                              <div><strong>Notes:</strong>
                                <ul>{s.key_findings.slice(0, 5).map((f, i) => <li key={i}>{f.slice(0, 100)}</li>)}</ul>
                              </div>
                            )}
                            {/* 3-B: Export HTML button */}
                            <button
                              className="ide-session-export-btn"
                              disabled={exportingHtml}
                              onClick={async e => {
                                e.stopPropagation();
                                setExportingHtml(true);
                                try {
                                  const html = await invoke<string>('export_session_html', { sessionId: s.session_id });
                                  const blob = new Blob([html], { type: 'text/html' });
                                  const url  = URL.createObjectURL(blob);
                                  const a    = document.createElement('a');
                                  a.href = url;
                                  a.download = `more-ai-session-${s.date}.html`;
                                  a.click();
                                  URL.revokeObjectURL(url);
                                } catch (err) { alert('Export failed: ' + err); }
                                setExportingHtml(false);
                              }}
                            >
                              {exportingHtml ? 'Exporting…' : '⬇ Export HTML'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── Conductor Monitor ── */}
        {rightTab === 'monitor' && isConductorMode && (
          <div style={{ flex: 1, overflowY: 'auto', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-primary)' }}>
                📡 Conductor Monitor
              </span>
              <span style={{ fontSize: 10, color: isExecuting ? '#4ade80' : 'var(--color-text-dim)', fontWeight: isExecuting ? 700 : 400 }}>
                {isExecuting ? '● LIVE' : '○ Idle'}
              </span>
            </div>

            {/* Session info */}
            <div style={{ background: 'var(--color-bg-elevated)', borderRadius: 6, padding: '8px 10px', fontSize: 11 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ color: 'var(--color-text-secondary)' }}>Session</span>
                <span style={{ color: 'var(--color-text-primary)', fontFamily: 'monospace', fontSize: 10 }}>
                  {activeSessionId ? activeSessionId.slice(0, 12) + '…' : '—'}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <span style={{ color: 'var(--color-text-secondary)' }}>Tier</span>
                <span style={{ color: 'var(--color-accent)' }}>
                  {conductorTier === 'budget' ? '💰 Cost Effective' : conductorTier === 'balanced' ? '⚖ Balanced' : '🚀 Top End'}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--color-text-secondary)' }}>Conductor files</span>
                <span style={{ color: conductorFiles.length > 0 ? '#4ade80' : 'var(--color-text-dim)' }}>
                  {conductorFiles.length > 0 ? `✓ ${conductorFiles.length} loaded` : 'None'}
                </span>
              </div>
              {conductorTaskType && (
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                  <span style={{ color: 'var(--color-text-secondary)' }}>Detected task</span>
                  <span style={{ color: 'var(--color-accent)' }}>{conductorTaskType}</span>
                </div>
              )}
              {conductorHardwareNote && (
                <div style={{ marginTop: 6, fontSize: 10, color: 'var(--color-text-secondary)', borderTop: '1px solid var(--color-border)', paddingTop: 4 }}>
                  💻 {conductorHardwareNote}
                </div>
              )}
              {conductorProviderMixNote && (
                <div style={{ marginTop: 6, fontSize: 10, color: '#facc15', borderTop: conductorHardwareNote ? '0' : '1px solid var(--color-border)', paddingTop: conductorHardwareNote ? 0 : 4 }}>
                  Mix: {conductorProviderMixNote}
                </div>
              )}
            </div>

            {/* Conductor model */}
            {conductorModelId && (() => {
              const cm = allModels.find(m => m.id === conductorModelId);
              const cmMsg = ideMessages.find(m => m.modelId === conductorModelId || m.modelId?.startsWith(conductorModelId + ':'));
              const charCount = cmMsg?.content?.length ?? 0;
              return (
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-text-secondary)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    🎼 Conductor
                  </div>
                  <div style={{ background: 'var(--color-bg-elevated)', borderRadius: 6, padding: '8px 10px', border: '1px solid var(--color-accent)', fontSize: 11 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                      <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>{cm?.display_name ?? conductorModelId}</span>
                      <span style={{
                        fontSize: 10, padding: '1px 6px', borderRadius: 10,
                        background: cmMsg?.streaming ? '#4ade8033' : cmMsg?.error ? '#f8717133' : cmMsg ? '#4ade8022' : '#ffffff11',
                        color: cmMsg?.streaming ? '#4ade80' : cmMsg?.error ? '#f87171' : cmMsg ? '#86efac' : 'var(--color-text-dim)',
                      }}>
                        {cmMsg?.streaming ? 'Thinking…' : cmMsg?.error ? 'Error' : cmMsg ? 'Done' : 'Waiting'}
                      </span>
                    </div>
                    {charCount > 0 && (
                      <div style={{ color: 'var(--color-text-secondary)', fontSize: 10 }}>
                        {charCount.toLocaleString()} chars · {Math.round(charCount / 4).toLocaleString()} ~tokens
                      </div>
                    )}
                    {cmMsg?.error && (
                      <div style={{ color: '#f87171', fontSize: 10, marginTop: 4, wordBreak: 'break-word' }}>{cmMsg.error}</div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Sub-agents / orchestra */}
            {isOrchestra && (
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-text-secondary)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  🤖 Sub-Agents ({orchestraIds.length})
                </div>
                {orchestraIds.map(mid => {
                  const m = allModels.find(x => x.id === mid);
                  const msgs = ideMessages.filter(x => x.modelId === mid || x.modelId?.startsWith(mid + ':'));
                  const latest = msgs[msgs.length - 1];
                  const charCount = msgs.reduce((s, x) => s + (x.content?.length ?? 0), 0);
                  const allDone = msgs.length > 0 && msgs.every(x => !x.streaming);
                  const anyError = msgs.some(x => !!x.error);
                  const streaming = msgs.some(x => x.streaming);
                  return (
                    <div key={mid} style={{ background: 'var(--color-bg-elevated)', borderRadius: 6, padding: '8px 10px', marginBottom: 6, fontSize: 11 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                        <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>{m?.display_name ?? mid}</span>
                        <span style={{
                          fontSize: 10, padding: '1px 6px', borderRadius: 10,
                          background: streaming ? '#4ade8033' : anyError ? '#f8717133' : allDone ? '#4ade8022' : '#ffffff11',
                          color: streaming ? '#4ade80' : anyError ? '#f87171' : allDone ? '#86efac' : 'var(--color-text-dim)',
                        }}>
                          {streaming ? 'Working…' : anyError ? 'Error' : allDone ? `Done (${msgs.length} msg${msgs.length !== 1 ? 's' : ''})` : 'Waiting'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 12, color: 'var(--color-text-secondary)', fontSize: 10 }}>
                        <span>{m?.cost_tier ?? '?'} tier</span>
                        {charCount > 0 && <span>{charCount.toLocaleString()} chars</span>}
                        {m?.provider_type && <span>{m.provider_type}</span>}
                      </div>
                      {latest?.error && (
                        <div style={{ color: '#f87171', fontSize: 10, marginTop: 4, wordBreak: 'break-word' }}>{latest.error}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {!isOrchestra && (
              <div style={{ background: 'var(--color-bg-elevated)', borderRadius: 6, padding: '10px', fontSize: 11, color: 'var(--color-text-secondary)', textAlign: 'center' }}>
                No sub-agents assigned.<br/>
                Use <strong>⚡ Assign Team</strong> to add workers, or add models to the model bar.
              </div>
            )}

            {/* Conductor file status */}
            {conductorFiles.length > 0 && (
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-text-secondary)', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  📋 Loaded Documents
                </div>
                {conductorFiles.map(f => (
                  <div key={f.path} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 0', fontSize: 11, borderBottom: '1px solid var(--color-border)' }}>
                    <span style={{ color: '#4ade80', fontSize: 10 }}>✓</span>
                    <span style={{ color: 'var(--color-text-primary)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                    <span style={{ color: 'var(--color-text-dim)', fontSize: 10, flexShrink: 0 }}>injected</span>
                  </div>
                ))}
              </div>
            )}

            {/* Total output summary */}
            {ideMessages.filter(m => m.role === 'assistant').length > 0 && (
              <div style={{ background: 'var(--color-bg-elevated)', borderRadius: 6, padding: '8px 10px', fontSize: 11 }}>
                <div style={{ fontWeight: 700, color: 'var(--color-text-secondary)', marginBottom: 6, fontSize: 10, textTransform: 'uppercase' }}>📊 Session Totals</div>
                {(() => {
                  const assistantMsgs = ideMessages.filter(m => m.role === 'assistant');
                  const totalChars = assistantMsgs.reduce((s, m) => s + (m.content?.length ?? 0), 0);
                  const doneCount = assistantMsgs.filter(m => !m.streaming && !m.error).length;
                  const errorCount = assistantMsgs.filter(m => !!m.error).length;
                  const streamingCount = assistantMsgs.filter(m => m.streaming).length;
                  return (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                      <span style={{ color: 'var(--color-text-secondary)' }}>Agents assigned</span>
                      <span style={{ color: 'var(--color-text-primary)', textAlign: 'right' }}>{orchestraIds.length + (conductorModelId ? 1 : 0)}</span>
                      <span style={{ color: 'var(--color-text-secondary)' }}>Responses</span>
                      <span style={{ color: '#4ade80', textAlign: 'right' }}>{doneCount} done</span>
                      {streamingCount > 0 && <>
                        <span style={{ color: 'var(--color-text-secondary)' }}>Active</span>
                        <span style={{ color: '#4ade80', textAlign: 'right' }}>● {streamingCount}</span>
                      </>}
                      {errorCount > 0 && <>
                        <span style={{ color: 'var(--color-text-secondary)' }}>Errors</span>
                        <span style={{ color: '#f87171', textAlign: 'right' }}>{errorCount}</span>
                      </>}
                      <span style={{ color: 'var(--color-text-secondary)' }}>Total output</span>
                      <span style={{ color: 'var(--color-text-primary)', textAlign: 'right' }}>{totalChars.toLocaleString()} chars</span>
                      <span style={{ color: 'var(--color-text-secondary)' }}>~Tokens</span>
                      <span style={{ color: 'var(--color-text-primary)', textAlign: 'right' }}>{Math.round(totalChars / 4).toLocaleString()}</span>
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        )}

        {/* ── Conductor Files (swarm / orchestra mode only) ──
             Box sits above the chat history; drag the handle below it to resize.
             Files live outside the workspace dir so sub-agents never see them
             in the file tree or Monaco context injection — only the Conductor
             gets private file content via per_model_system_prompts. */}
        {rightTab === 'ai' && ideMode === 'conductor' && isConductorMode && (
          <>
            <div
              className="ide-conductor-files-box"
              style={{ height: conductorFilesHeight }}
            >
              <div className="ide-conductor-files-hdr">
                <span className="ide-conductor-files-title">
                  📋 Conductor Files
                  {conductorFiles.length > 0 && (
                    <span style={{ fontSize: '0.7rem', color: 'var(--color-success)', marginLeft: 6, fontWeight: 400 }}>
                      ✓ {conductorFiles.length} injected into every message
                    </span>
                  )}
                </span>
                <button
                  className="ide-conductor-files-add-btn"
                  onClick={handleConductorFileAdd}
                  title="Add a plan or roadmap file — visible to you and the Conductor only"
                >
                  + Add
                </button>
              </div>
              {conductorFiles.length === 0 ? (
                <div className="ide-conductor-files-empty">
                  Add plan &amp; roadmap files — only you and the Conductor can read these.
                </div>
              ) : (
                <div className="ide-conductor-files-list">
                  {conductorFiles.map(f => (
                    <div key={f.path} className="ide-conductor-file-row">
                      <button
                        className="ide-conductor-file-name-btn"
                        onClick={() => handleConductorFileOpen(f)}
                        title={f.path}
                      >
                        📄 {f.name}
                      </button>
                      <button
                        className="ide-conductor-file-remove-btn"
                        onClick={() => handleConductorFileRemove(f)}
                        title={t('idews.conductorFileRemoveTitle', 'Remove from Conductor Files')}
                        aria-label={`${t('idews.conductorFileRemoveTitle', 'Remove from Conductor Files')}: ${f.name}`}
                      >
                        <XIcon size={13} aria-hidden="true" />
                        <span>{t('idews.conductorFileRemove', 'Remove')}</span>
                      </button>
                      <button
                        className="ide-conductor-file-delete-btn"
                        onClick={() => void handleConductorFileDelete(f)}
                        title={t('idews.conductorFileDeleteTitle', 'Delete saved Conductor file from disk')}
                        aria-label={`${t('idews.conductorFileDeleteTitle', 'Delete saved Conductor file from disk')}: ${f.name}`}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        <span>{t('idews.conductorFileDelete', 'Delete')}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div
              className="ide-conductor-files-resize-handle"
              onMouseDown={handleConductorFilesHandleMouseDown}
              title="Drag to resize Conductor Files"
            />
          </>
        )}

        {/* AI assistant / Conductor panel */}
        {rightTab === 'ai' && <div className="ide-prompt-history" ref={ideScrollRef}>

          {/* ── Agent mode history ── */}
          {ideMode === 'manual' && agentSubMode === 'chat' && centerView === 'agent' ? (
            <div className="ide-agent-empty-state ide-agent-empty-state--compact">
              <div className="ide-agent-empty-header">
                <span className="ide-agent-empty-icon">AI</span>
                <span className="ide-agent-empty-title">Chat Coding Console is open in the center panel.</span>
              </div>
              <p className="ide-agent-empty-subtitle">
                Use this rail for model selection, context scope, pending files, and workspace health.
              </p>
            </div>
          ) : ideMode === 'manual' && agentSubMode === 'agent' && centerView === 'agent' ? (
            <div className="ide-agent-empty-state ide-agent-empty-state--compact">
              <div className="ide-agent-empty-header">
                <span className="ide-agent-empty-icon">A</span>
                <span className="ide-agent-empty-title">Agent Console is open in the center panel.</span>
              </div>
              <p className="ide-agent-empty-subtitle">
                Use this rail for permissions, context, tool inspector, and workspace health.
              </p>
            </div>
          ) : ideMode === 'manual' && agentSubMode === 'agent' ? (
            agentMessages.length === 0 ? (
              <div className="ide-agent-empty-state">
                <div className="ide-agent-empty-header">
                  <span className="ide-agent-empty-icon">🔧</span>
                  <span className="ide-agent-empty-title">Agent Mode</span>
                </div>
                {/* A1-3: Clear workspace requirement message */}
                {!workspacePath ? (
                  <div className="ide-agent-needs-workspace">
                    <p className="ide-agent-needs-workspace-title">📁 A workspace folder is required</p>
                    <p className="ide-agent-needs-workspace-body">
                      The agent needs access to your project files to read, search, and modify code.
                      Open a workspace folder to get started:
                    </p>
                    <ol className="ide-agent-needs-workspace-steps">
                      <li>Click the <strong>📁 Open Workspace</strong> button in the file explorer (left panel)</li>
                      <li>Select your project root folder</li>
                      <li>Come back here and type your first task</li>
                    </ol>
                  </div>
                ) : (
                  <>
                    <p className="ide-agent-empty-subtitle">
                      The agent reads your codebase, calls tools autonomously, and shows every step.
                    </p>
                    <div className="ide-agent-mode-guidance" data-testid="ide-agent-model-mode-guidance">
                      Coding skill is not the same as reliable tool calling. Chat Coding models can explain and draft code; tool-capable agent models can read, edit, search, and run checks inside the IDE. More AI warns before a selected model starts Agent Mode without exact-route tool certification.
                    </div>
                    {/* A2-2: Capability warning for active model */}
                    {(() => {
                      const firstActive = [...localModels, ...onlineModels].find(m => activeIdeModelIds.includes(m.id));
                      if (!firstActive) return null;
                      const badge = modelCapabilityBadge(firstActive.model_name);
                      if (!badge || badge.cls !== 'cap-badge--limited') return null;
                      return (
                        <div className="ide-agent-cap-warning">
                          ⚠ <strong>{firstActive.display_name}</strong> is a very small model and may struggle with multi-step agent tasks.
                          Consider switching to <strong>Claude Sonnet</strong> or <strong>GPT-4o</strong> for reliable results.
                        </div>
                      );
                    })()}
                    <div className="ide-agent-empty-examples">
                      <p className="ide-agent-empty-examples-label">Try asking:</p>
                      {[
                        { icon: '🔍', text: 'Audit this codebase for bugs and security issues' },
                        { icon: '📋', text: 'Review the recent git changes and summarize what changed' },
                        { icon: '🚨', text: 'Find all TypeScript type errors and explain how to fix them' },
                        { icon: '🏗', text: 'Explain the architecture of this project' },
                        { icon: '🧹', text: 'Find dead code, unused imports, and cleanup opportunities' },
                        { icon: '📖', text: 'What does the agent_tools.rs file do and how does it work?' },
                      ].map(({ icon, text }) => (
                        <button
                          key={text}
                          className="ide-agent-example-btn"
                          onClick={() => { setPromptText(text); }}
                          title="Click to use this prompt"
                        >
                          <span>{icon}</span>
                          <span>{text}</span>
                        </button>
                      ))}
                    </div>
                    <p className="ide-agent-empty-tip">
                      💡 Use a verified tool model for best agent results. Write files is on for coding by default; choose Audit for read-only review.
                    </p>
                  </>
                )}
              </div>
            ) : (
              agentMessages.map(msg => (
                <div key={msg.id} className={`ide-message ${msg.role === 'user' ? 'user-message' : 'ai-message'}`}>
                  {msg.role === 'user' ? (
                    <div className="ai-model-badge ide-user-badge">YOU</div>
                  ) : (
                    <div className="ai-model-badge">
                      {msg.modelName ?? msg.modelId ?? allModels.find(m => m.id === activeIdeModelIds[0])?.display_name ?? 'Agent'}
                      {msg.agentRole ? ` - ${msg.agentRole}` : ''}
                    </div>
                  )}
                  {msg.text && (() => {
                    // C6-2: If message is an audit report, render as structured report card
                    const auditSections = msg.role === 'assistant' && !agentRunning
                      ? parseAuditReport(msg.text)
                      : null;
                    if (auditSections) {
                      return <AuditReportCard sections={auditSections} rawText={msg.text} />;
                    }
                    return (
                      <p style={{ margin: '0.5rem 0 0 0', whiteSpace: 'pre-wrap', fontSize: '0.85rem' }}>
                        {/* K1-2 / K1-4: Parse <uncertain> tags into amber callouts with Investigate → */}
                        {renderAgentText(msg.text, (content) => {
                          setPromptText(
                            `Your previous response flagged low confidence on: "${content}". ` +
                            `Let's verify it now. Use your tools and memory to find the definitive answer.`
                          );
                        })}
                        {agentRunning && msg.role === 'assistant' && msg.text === '' && msg.toolCalls?.length === 0 && (
                          <span className="ide-typing-cursor">▌</span>
                        )}
                      </p>
                    );
                  })()}
                  {/* B3-3: Tool calls — grouped when > 3 consecutive same-type calls */}
                  {groupToolCalls(msg.toolCalls ?? [], msg.id).map((item, tcIdx) => {
                    if (item.kind === 'single') {
                      const tc = item.tc;
                      return (
                        <div key={msg.id + '-' + tc.call_id + '-' + tcIdx} className="agent-tool-call">
                          <button
                            className={`agent-tool-call-header${tc.is_error ? ' agent-tool-call-header--error' : ''}`}
                            onClick={() => toggleToolCallExpanded(msg.id, tc.call_id)}
                          >
                            <span className="agent-tool-call-icon">
                              {tc.tool_name === 'read_file'         ? '📄' :
                               tc.tool_name === 'write_file'        ? '✏️' :
                               tc.tool_name === 'list_dir'          ? '📁' :
                               tc.tool_name === 'grep'              ? '🔍' :
                               tc.tool_name === 'run_command'       ? '⚡' :
                               tc.tool_name === 'search_concepts'   ? '🔮' :
                               tc.tool_name === 'define_session_tool' ? '⚡' : '🔧'}
                            </span>
                            <span className="agent-tool-call-name">{tc.tool_name}</span>
                            {/* J1: ⚡ Session tool badge */}
                            {tc.tool_name !== 'define_session_tool' &&
                              tc.tool_name !== 'read_file' && tc.tool_name !== 'write_file' &&
                              tc.tool_name !== 'list_dir' && tc.tool_name !== 'grep' &&
                              tc.tool_name !== 'run_command' && tc.tool_name !== 'search_concepts' &&
                              tc.tool_name !== 'outline_file' && tc.tool_name !== 'git_status' &&
                              tc.tool_name !== 'git_diff' && tc.tool_name !== 'get_diagnostics' &&
                              tc.tool_name !== 'agent_note' && tc.tool_name !== 'post_agent_note' &&
                              tc.tool_name !== 'message_next_agent' && tc.tool_name !== 'search_index' &&
                              tc.tool_name !== 'query_ledger' && tc.tool_name !== 'webview2_navigate' &&
                              tc.tool_name !== 'webview2_screenshot' && tc.tool_name !== 'webview2_extract_text' &&
                              tc.tool_name !== 'update_project_memory' && (
                              <span className="ide-session-tool-badge" title="Session tool — defined by the agent for this session">⚡ session</span>
                            )}
                            {tc.result !== undefined ? (
                              <span className={`agent-tool-call-status${tc.is_error ? ' agent-tool-call-status--error' : ' agent-tool-call-status--ok'}`}>
                                {tc.is_error ? '✗' : '✓'}
                              </span>
                            ) : (
                              <span className="agent-tool-call-status agent-tool-call-status--running">…</span>
                            )}
                            <span className="agent-tool-call-chevron">{tc.expanded ? '▼' : '▶'}</span>
                          </button>
                          {tc.expanded && (
                            <div className="agent-tool-call-body">
                              <div className="agent-tool-call-input">
                                <span className="agent-tool-call-label">Input</span>
                                <pre className="agent-tool-call-pre">{
                                  (() => { try { return JSON.stringify(JSON.parse(tc.input), null, 2); } catch { return tc.input; } })()
                                }</pre>
                              </div>
                              {tc.result !== undefined && (
                                <div className={`agent-tool-call-result${tc.is_error ? ' agent-tool-call-result--error' : ''}`}>
                                  <span className="agent-tool-call-label">{tc.is_error ? 'Error' : 'Result'}{tc.truncated ? ' (truncated)' : ''}</span>
                                  <pre className="agent-tool-call-pre">{tc.result}</pre>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    }
                    // Grouped calls
                    const { toolName, calls: grpCalls, groupKey } = item;
                    const isExpanded = expandedGroups[groupKey] ?? false;
                    const doneCount = grpCalls.filter(c => c.result !== undefined).length;
                    const errCount  = grpCalls.filter(c => c.is_error).length;
                    const icon = toolName === 'read_file' ? '📄' : toolName === 'write_file' ? '✏️' :
                                 toolName === 'grep' ? '🔍' : toolName === 'list_dir' ? '📁' : '🔧';
                    return (
                      <div key={groupKey} className="agent-tool-group">
                        <button
                          className={`agent-tool-group-header${errCount > 0 ? ' agent-tool-group-header--error' : ''}`}
                          onClick={() => setExpandedGroups(prev => ({ ...prev, [groupKey]: !isExpanded }))}
                        >
                          <span className="agent-tool-call-icon">{icon}</span>
                          <span className="agent-tool-call-name">{toolName}</span>
                          <span className="agent-tool-group-count">× {grpCalls.length}</span>
                          {errCount > 0 && <span className="agent-tool-call-status agent-tool-call-status--error">{errCount} err</span>}
                          {errCount === 0 && doneCount === grpCalls.length && <span className="agent-tool-call-status agent-tool-call-status--ok">✓ all</span>}
                          {doneCount < grpCalls.length && <span className="agent-tool-call-status agent-tool-call-status--running">…</span>}
                          <span className="agent-tool-call-chevron">{isExpanded ? '▼' : '▶'}</span>
                        </button>
                        {isExpanded && grpCalls.map((tc, gIdx) => (
                          <div key={msg.id + '-' + tc.call_id + '-' + gIdx} className="agent-tool-call agent-tool-call--nested">
                            <button
                              className={`agent-tool-call-header${tc.is_error ? ' agent-tool-call-header--error' : ''}`}
                              onClick={() => toggleToolCallExpanded(msg.id, tc.call_id)}
                            >
                              <span className="agent-tool-call-name" style={{ paddingLeft: '1rem' }}>
                                {(() => { try { const p = JSON.parse(tc.input); return p.path || p.pattern || tc.tool_name; } catch { return tc.tool_name; } })()}
                              </span>
                              {tc.result !== undefined ? (
                                <span className={`agent-tool-call-status${tc.is_error ? ' agent-tool-call-status--error' : ' agent-tool-call-status--ok'}`}>
                                  {tc.is_error ? '✗' : '✓'}
                                </span>
                              ) : <span className="agent-tool-call-status agent-tool-call-status--running">…</span>}
                              <span className="agent-tool-call-chevron">{tc.expanded ? '▼' : '▶'}</span>
                            </button>
                            {tc.expanded && (
                              <div className="agent-tool-call-body">
                                <div className="agent-tool-call-input">
                                  <span className="agent-tool-call-label">Input</span>
                                  <pre className="agent-tool-call-pre">{(() => { try { return JSON.stringify(JSON.parse(tc.input), null, 2); } catch { return tc.input; } })()}</pre>
                                </div>
                                {tc.result !== undefined && (
                                  <div className={`agent-tool-call-result${tc.is_error ? ' agent-tool-call-result--error' : ''}`}>
                                    <span className="agent-tool-call-label">{tc.is_error ? 'Error' : 'Result'}{tc.truncated ? ' (truncated)' : ''}</span>
                                    <pre className="agent-tool-call-pre">{tc.result}</pre>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                  {/* Running indicator — when last assistant message has no text yet */}
                  {agentRunning && msg.role === 'assistant' && !msg.text && (msg.toolCalls ?? []).length === 0 && (
                    <span className="ide-typing-cursor" style={{ marginTop: '0.5rem', display: 'inline-block' }}>▌</span>
                  )}
                  {/* F3-1: Thumbs rating + 2-C: Correct This — for completed assistant messages */}
                  {msg.role === 'assistant' && !agentRunning && msg.text.length > 0 && (
                    <>
                      <div className="ide-msg-rating">
                        <button
                          className={`ide-msg-rating-btn${messageRatings[msg.id] === 1 ? ' ide-msg-rating-btn--active' : ''}`}
                          title="This response was helpful"
                          onClick={() => {
                            setMessageRatings(prev => ({ ...prev, [msg.id]: 1 }));
                            invoke('rate_agent_response', {
                              sessionId: agentSessionIdRef.current,
                              messageId: msg.id,
                              modelName: agentModelName,
                              rating: 1,
                              workspacePath: workspacePath ?? null,
                            }).catch(() => {});
                          }}
                        >👍</button>
                        <button
                          className={`ide-msg-rating-btn${messageRatings[msg.id] === -1 ? ' ide-msg-rating-btn--active ide-msg-rating-btn--down' : ''}`}
                          title="This response was not helpful"
                          onClick={() => {
                            setMessageRatings(prev => ({ ...prev, [msg.id]: -1 }));
                            invoke('rate_agent_response', {
                              sessionId: agentSessionIdRef.current,
                              messageId: msg.id,
                              modelName: agentModelName,
                              rating: -1,
                              workspacePath: workspacePath ?? null,
                            }).catch(() => {});
                          }}
                        >👎</button>
                        {messageRatings[msg.id] === 1 && <span className="ide-msg-rating-thanks">Thanks for the feedback!</span>}
                        {messageRatings[msg.id] === -1 && <span className="ide-msg-rating-thanks">Got it — noted.</span>}
                        {/* 2-C: Correct this — user selects text then submits a correction */}
                        <button
                          className="ide-correction-highlight-btn"
                          title="Correct something in this response — select text and type your correction"
                          onClick={() => {
                            const selection = window.getSelection()?.toString().trim() ?? '';
                            setCorrectionTarget({ msgId: msg.id, text: selection || msg.text.slice(0, 120) });
                            setCorrectionText('');
                          }}
                        >
                          ✏ Correct this
                        </button>
                      </div>
                      {/* 2-C: Inline correction box for this message */}
                      {correctionTarget?.msgId === msg.id && (
                        <div className="ide-correction-box">
                          <div className="ide-correction-selected">
                            Selected: "{correctionTarget.text.slice(0, 200)}{correctionTarget.text.length > 200 ? '…' : ''}"
                          </div>
                          <textarea
                            className="ide-correction-input"
                            placeholder="Describe the correct information (e.g. 'The actual issue is in the Tauri command registration, not the tool handler')…"
                            value={correctionText}
                            onChange={e => setCorrectionText(e.target.value)}
                            autoFocus
                          />
                          <div className="ide-correction-actions">
                            <button
                              className="ide-correction-send-btn"
                              disabled={!correctionText.trim()}
                              onClick={() => {
                                const correction = correctionText.trim();
                                const highlighted = correctionTarget.text.slice(0, 200);
                                const structured = `Your previous finding "${highlighted}" needs correction. ${correction}. Please revise your analysis with this in mind and verify with your tools.`;
                                setPromptText(structured);
                                setCorrectionTarget(null);
                                setCorrectionText('');
                              }}
                            >
                              ↩ Send correction
                            </button>
                            <button
                              className="ide-correction-cancel-btn"
                              onClick={() => { setCorrectionTarget(null); setCorrectionText(''); }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))
            )
          ) : (

          /* ── Chat / Conductor history ── */
          conductorDisplayMessages.length === 0 ? (
            <>
              <div className="ide-message ai-message">
                <div className="ai-model-badge">SYSTEM</div>
                {ideMode === 'manual' ? (
                  <>
                    <p>🤖 <strong>Manual mode</strong> — your prompts go directly to every model in the bar.</p>
                    <ul>
                      <li>Add models using the local / online dropdowns in the model bar.</li>
                      <li>All selected models respond in parallel in this panel.</li>
                      <li>Switch to <strong>Conductor</strong> mode when you need a swarm with a dedicated orchestrator.</li>
                    </ul>
                  </>
                ) : isConductorMode ? (
                  <>
                    <p>🎼 <strong>{allModels.find(m => m.id === conductorModelId)?.display_name ?? 'Conductor'}</strong> is ready. Send a prompt to start.</p>
                    <ul>
                      {isOrchestra && <li>Orchestra models work in the center panel — slots fill as they respond.</li>}
                      <li>Add plan / roadmap files via the Conductor Files box — they stay private to you and the Conductor.</li>
                      <li>Save Conductor Files <em>outside</em> your project folder to keep them hidden from sub-agents.</li>
                    </ul>
                  </>
                ) : (
                  <>
                    <p>Select a Conductor using the dropdown above to begin orchestra mode.</p>
                    <ul>
                      <li>Choose a capable model (API models recommended).</li>
                      <li>Add orchestra models in the model bar — they fill slots in the center panel.</li>
                    </ul>
                  </>
                )}
              </div>
              <div className="ide-message ai-message" style={{ marginTop: '0.5rem', borderLeft: '3px solid var(--accent-color)' }}>
                <div className="ai-model-badge" style={{ backgroundColor: 'rgba(var(--accent-color-rgb), 0.2)', color: 'var(--accent-color)' }}>🛡️ GOVERNANCE</div>
                <p style={{ margin: '0.5rem 0 0 0', fontSize: '0.85rem' }}>{t('idews.governanceActive', 'Governance injection is active and enforced on all workspace requests.')}</p>
              </div>
            </>
          ) : (
            conductorDisplayMessages.map(msg => (
              <div key={msg.id} className={`ide-message ${msg.role === 'user' ? 'user-message' : 'ai-message'}`}>
                {msg.role === 'user' ? (
                  <div className="ai-model-badge ide-user-badge">YOU</div>
                ) : (
                  <div className="ai-model-badge">{msg.modelName ?? msg.modelId ?? 'AI'}</div>
                )}
                <p style={{ margin: '0.5rem 0 0 0', whiteSpace: 'pre-wrap', fontSize: '0.85rem' }}>
                  {msg.streaming ? msg.content : stripFileBlocks(msg.content)}
                  {msg.streaming && !msg.content && <span className="ide-typing-cursor">▌</span>}
                </p>
                {msg.error && (
                  <p style={{ margin: '0.25rem 0 0 0', color: 'var(--error-color)', fontSize: '0.8rem' }}>Error: {msg.error}</p>
                )}
                {!msg.streaming && msg.fileWrites && msg.fileWrites.length > 0 && (
                  <div style={{ marginTop: '0.4rem', fontSize: '0.72rem', color: '#6b7280' }}>
                    📝 {msg.fileWrites.length} file{msg.fileWrites.length > 1 ? 's' : ''} queued below ↓
                  </div>
                )}
              </div>
            ))
          )
          )} {/* end agent/chat branch */}
        </div>} {/* end ide-prompt-history / rightTab=ai */}

        {rightTab === 'ai' && centerView === 'editor' && String(ideMode) !== 'manual' && <div className="ide-prompt-input-area ide-prompt-input-area--rail-handoff" style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>

          {/* ── Context Scope Controls (Phase 2 — ROADMAP) ── */}
          <div className="ide-context-scope-bar">
            <span className="ide-context-scope-label">{t('idews.context', 'Context:')}</span>
            <button
              className={`ide-scope-btn${contextScope === 'current_file' ? ' active' : ''}`}
              onClick={() => handleScopeChange('current_file')}
              title={t('idews.currentFileTitle', 'Automatically include the currently open file as context')}
            >
              📄 {t('idews.currentFile', 'Current File')}
            </button>
            <button
              className={`ide-scope-btn${contextScope === 'entire_project' ? ' active' : ''}`}
              onClick={() => handleScopeChange('entire_project')}
              disabled={!workspacePath || isLoadingProject || !!p2pSandboxPath}
              title={p2pSandboxPath ? t('idews.sandboxScopeBlocked', 'Entire-project context is blocked while in sandbox — guests may only see sandbox files') : workspacePath ? t('idews.entireProjectTitle', 'Include all source files in the workspace as context') : t('idews.openFolderFirst', 'open a folder first')}
            >
              {isLoadingProject ? '⏳' : '📁'} {t('idews.entireProject', 'Entire Project')}{projectFileCount > 0 ? ` (${projectFileCount})` : ''}
            </button>
            <button
              className={`ide-scope-btn${contextScope === 'custom' ? ' active' : ''}`}
              onClick={() => handleScopeChange('custom')}
              title={t('idews.customTitle', 'Manually add specific files to context using the Add Context button')}
            >
              🎯 {t('idews.custom', 'Custom')}
            </button>
            <button
              className={`ide-scope-btn${contextScope === 'none' ? ' active' : ''}`}
              onClick={() => handleScopeChange('none')}
              title={t('idews.noneTitle', 'Send prompt with no file context attached')}
            >
              ∅ {t('idews.none', 'None')}
            </button>
          </div>

          {/* Context Pills Area */}
          {contextFiles.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
              {contextScope === 'entire_project' && contextFiles.length > 10 ? (
                <div data-testid="context-pill" className="ide-context-summary-pill">
                  📁 {contextFiles.length} files · {Math.round(contextFiles.reduce((a, f) => a + f.size, 0) / 1024)} KB total
                </div>
              ) : (
                contextFiles.map(cf => {
                  const isOffending = boundaryEval?.offending_files?.includes(cf.name);
                  return (
                    <div key={cf.path} data-testid="context-pill" style={{ display: 'flex', alignItems: 'center', backgroundColor: isOffending ? 'rgba(var(--error-color-rgb), 0.2)' : 'rgba(var(--accent-color-rgb), 0.2)', border: isOffending ? '1px solid var(--error-color)' : '1px solid var(--accent-color)', borderRadius: '4px', padding: '0.2rem 0.5rem', fontSize: '0.75rem', color: isOffending ? 'var(--error-color)' : 'var(--text-color)' }}>
                      <span>{isOffending ? '⛔ ' : ''}[File: {cf.name} ({Math.round(cf.size / 1024)} KB)]</span>
                      {contextScope === 'custom' && (
                        <button 
                          onClick={() => handleRemoveContext(cf.path)}
                          style={{ background: 'transparent', border: 'none', color: isOffending ? 'var(--error-color)' : 'var(--text-color)', marginLeft: '0.5rem', cursor: 'pointer', padding: 0 }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  );
                })
              )}
              
              {(() => {
                const totalTokens = Math.round(contextFiles.reduce((acc, f) => acc + f.size, 0) / 4);
                const activeModelObjs = allModels.filter(m => activeIdeModelIds.includes(m.id));
                const hasCloud = activeModelObjs.some(m => m.source_class !== 'local_llm' && m.source_class !== 'local_api');
                return (
                  <div style={{ fontSize: '0.7rem', marginTop: '0.2rem', width: '100%' }}>
                    <span style={{ color: 'var(--text-muted)' }}>Est. ~{totalTokens.toLocaleString()} tokens context. </span>
                    {hasCloud ? (
                      <span style={{ color: 'var(--error-color)' }}>⚠️ {t('idews.cloudWarning', 'Warning: File contents will be sent to external cloud APIs.')}</span>
                    ) : (
                      <span style={{ color: 'var(--success-color)' }}>🔒 {t('idews.localSafe', 'Safe: Only local models selected.')}</span>
                    )}
                  </div>
                );
              })()}
            </div>
          )}

          <div className="ide-center-prompt-handoff" data-testid="ide-center-prompt-handoff" role="note" aria-label="IDE prompt location">
            <strong>Prompt in center</strong>
            <p>
              Use the center Agent tab to prompt Chat Coding or Agent Mode. This rail is for selections, context scope,
              pending files, and workspace health.
            </p>
            <div className="ide-center-prompt-handoff__actions">
              <button
                type="button"
                className="ide-btn-secondary"
                onClick={() => {
                  setIdeMode('manual');
                  setAgentSubMode('chat');
                  setCenterView('agent');
                  setTimeout(() => promptTextareaRef.current?.focus(), 0);
                }}
              >
                Open Chat Coding
              </button>
              <button
                type="button"
                className="ide-btn-primary"
                onClick={() => {
                  setIdeMode('manual');
                  setAgentSubMode('agent');
                  setCenterView('agent');
                  setTimeout(() => promptTextareaRef.current?.focus(), 0);
                }}
              >
                Open Agent Console
              </button>
            </div>
          </div>

          <textarea
            ref={promptTextareaRef}
            className="ide-prompt-textarea"
            placeholder={
              ideMode === 'manual' && agentSubMode === 'agent' && agentInterruptCheckpoint?.status === 'checkpointed'
                ? 'Stopped. What would you like to change?'
                : ideMode === 'manual' && agentSubMode === 'agent' && agentRunning
                ? '💬 Type to inject a message into the running agent...'
                : ideMode === 'conductor'
                ? 'Ask the Conductor to plan, assign, and verify IDE work...'
                : t('idews.askAboutCode', 'Ask about the code...')
            }
            aria-label={
              ideMode === 'conductor'
                ? 'Conductor prompt for orchestrated IDE work'
                : ideMode === 'manual' && agentSubMode === 'agent'
                ? 'Agent Mode prompt for workspace tool execution'
                : 'Chat Coding prompt for draft code assistance'
            }
            rows={4}
            value={promptText}
            onChange={(e) => {
              setPromptText(e.target.value);
              // O1-1: Cognitive load tracking — count prompt rewrites (edits after first char)
              if (e.target.value.length > 0 && promptText.length > 0) {
                const now = Date.now();
                if (now - lastPromptChangeRef.current > 2000) {
                  // More than 2 seconds since last change — counts as a new rewrite cycle
                  promptRewriteCountRef.current += 1;
                  // O1-2: Update saturation level based on rewrite density
                  if (promptRewriteCountRef.current >= 4) {
                    setSaturationLevel('overloaded');
                  } else if (promptRewriteCountRef.current >= 2) {
                    setSaturationLevel('elevated');
                  }
                }
                lastPromptChangeRef.current = now;
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                if (ideMode === 'manual' && agentSubMode === 'agent') {
                  handleSendAgentLoop();
                } else {
                  handleSendPrompt();
                }
              }
            }}
            style={{ marginBottom: 0 }}
          />

          {boundaryEval && !boundaryEval.is_valid && (
            <div style={{ color: 'var(--error-color)', fontSize: '0.8rem', padding: '0.5rem', backgroundColor: 'rgba(var(--error-color-rgb), 0.1)', borderRadius: '4px', border: '1px solid var(--error-color)' }}>
              <strong>⛔ {t('idews.blockedByPolicy', 'Blocked by Policy')}</strong>
              <ul style={{ margin: '0.2rem 0 0 1rem', padding: 0 }}>
                {boundaryEval.errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {sendError && (
            <div style={{ marginTop: '0.5rem' }}>
              <ErrorBanner error={parseTrierError(sendError)} onDismiss={() => setSendError(null)} />
            </div>
          )}

          {/* ── Pending File Writes ── */}
            {(() => {
              const pending = collectPendingFileWrites();
            const unapplied = pending.filter(fw => !fw.applied);
            if (pending.length === 0) return null;
            return (
              <div className="ide-pending-writes">
                <div className="ide-pending-writes-header">
                  <span>📝 {t('idews.filesToApply', 'Files to Apply')}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    {autoApply && <span style={{ fontSize: '0.68rem', color: '#6ee7b7', fontWeight: 700 }}>AUTO ✓</span>}
                    {unapplied.length > 1 && !autoApply && (
                      <button
                        className="ide-btn-apply-all"
                        onClick={handleApplyAllPending}
                        disabled={!workspacePath}
                        aria-label={`Apply all ${unapplied.length} pending file writes`}
                        title={workspacePath ? t('idews.applyAllTitle', `Write all ${unapplied.length} pending files to disk at once`) : 'Open a workspace folder before applying files'}
                      >
                        {t('idews.applyAll', 'Apply All')} ({unapplied.length})
                      </button>
                    )}
                  </div>
                </div>
                <div className="ide-pending-writes-list">
                  {pending.map((fw, idx) => (
                    <div key={idx} className={`ide-pending-write-row${fw.applied ? ' applied' : ''}${fw.applyError ? ' error' : ''}`}>
                      {fw.inferred && !fw.applied ? (
                        // Inferred path from chat-only model — show editable input
                        <input
                          className="ide-pending-write-path-input"
                          defaultValue={fw.path}
                          placeholder="relative/path/to/file.ts"
                          onBlur={e => { fw.path = e.target.value.trim() || fw.path; }}
                          onChange={e => { fw.path = e.target.value; }}
                          title="Edit path before applying — relative to workspace root"
                          style={{ flex: 1, fontSize: '0.75rem', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)', border: '1px dashed var(--color-accent)', borderRadius: 3, padding: '1px 4px' }}
                        />
                      ) : (
                        <span className="ide-pending-write-path" title={fw.path}>
                          {fw.applied ? '✓ ' : ''}{fw.path}
                        </span>
                      )}
                        <button
                          className="ide-btn-apply-file"
                        onClick={() => handleApplyFile(fw.msgId, fw.fileIdx, fw.path, fw.content, fw.source)}
                        disabled={fw.applied || !workspacePath}
                        aria-label={fw.applied ? `${fw.path} already applied` : fw.applyError ? `Retry applying ${fw.path}` : `Apply pending file ${fw.path}`}
                        title={fw.applied ? 'Already written to disk' : `Write to ${fw.path}`}
                      >
                        {fw.applied ? t('idews.applied', 'Applied') : fw.applyError ? 'Retry' : fw.inferred ? '💾 Save' : t('idews.apply', 'Apply')}
                      </button>
                      {fw.applyError && (
                        <span className="ide-pending-write-error" title={fw.applyError}>
                          {fw.applyError}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          <div className="ide-prompt-actions" style={{ marginTop: '0.5rem' }}>
            <button
              className="ide-btn-hard-stop"
              data-testid="ide-hard-stop-all"
              onClick={handleHardStopAgents}
              disabled={hardStopBusy || !hasHardStopTarget}
              title="Hard Stop All - cancels active agents, Conductor workers, subagents, prompts, and pending approvals"
              aria-label={hardStopBusy ? 'Stopping all active IDE agents' : 'Hard Stop All active IDE agents'}
            >
              {hardStopBusy ? 'Stopping...' : 'Hard Stop All'}
            </button>
            {/* Agent mode send / stop */}
            {ideMode === 'manual' && agentSubMode === 'agent' ? (
              agentRunning ? (
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    className="ide-btn-send"
                    onClick={() => handleSendAgentLoop()}
                    disabled={!promptText.trim()}
                    style={{ opacity: !promptText.trim() ? 0.5 : 1, background: 'rgba(167,139,250,0.15)', borderColor: 'rgba(167,139,250,0.5)', color: 'rgb(167,139,250)' }}
                    aria-label="Inject message into the running Agent Mode session"
                    title="Inject this message into the running agent loop (takes effect on next turn)"
                  >
                    💬 Inject
                  </button>
                  <button className="ide-btn-cancel" onClick={() => handleStopAgent()} title="Stop / Change Direction - saves context so you can correct the next step">
                    Stop / Change Direction
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button
                    className="ide-btn-primary"
                    onClick={() => handleSendAgentLoop()}
                    disabled={!promptText.trim() || !workspacePath}
                    style={{ opacity: (!promptText.trim() || !workspacePath) ? 0.5 : 1 }}
                    aria-label="Run Agent Mode with workspace tools"
                    title="Send to agent (uses tools to read/write files and search code)"
                  >
                    🔧 Run Agent
                  </button>
                  {/* I1-1: Debate This button — appears after a completed agent run with 2+ models */}
                  {agentMessages.some(m => m.role === 'assistant' && m.text.length > 0) &&
                    activeIdeModels.length >= 2 &&
                    debatePhase === 'idle' && (
                    <button
                      className="ide-btn-debate"
                      onClick={handleStartDebate}
                      title={`Challenge Agent A's findings with ${activeIdeModels[1]?.display_name ?? 'Agent B'} — runs in a safe sandbox`}
                    >
                      ⚖ Debate This
                    </button>
                  )}
                </div>
              )
            ) : (
              <>
                {contextScope === 'custom' && (
                  <button
                    className="ide-btn-secondary"
                    onClick={handleAddContext}
                    disabled={!activeFile || !!fileError || !fileContent}
                    style={{ opacity: (!activeFile || !!fileError || !fileContent) ? 0.5 : 1 }}
                    aria-label="Add current file to the Chat Coding context"
                    title={t('idews.addFileTitle', "Add the currently open file to the AI's context window so it can read and modify it")}
                  >
                    {t('idews.addFile', '+ Add File')}
                  </button>
                )}
                <button className={`ide-btn-auto${autoApply ? ' ide-btn-auto--on' : ''}`} onClick={toggleAutoApply} title={autoApply ? t('idews.autoApplyOnTitle', 'Auto Apply ON — files are saved automatically') : t('idews.autoApplyTitle', 'Auto Apply: save files to disk automatically without clicking Apply')}>
                  <span className={`ide-auto-dot${autoApply ? ' ide-auto-dot--on' : ''}`} />
                  {autoApply ? `💾 ${t('idews.autoApplyOn', 'Auto Apply ON')}` : `💾 ${t('idews.autoApply', 'Auto Apply')}`}
                </button>
                {isExecuting ? (
                  <button className="ide-btn-cancel" onClick={handleCancelIde} title={t('idews.stopTitle', 'Stop generation (Esc)')}>■ {t('idews.stop', 'Stop')}</button>
                ) : (
                  <>
                    {ideMessages.length > 0 && activeIdeModelIds.length >= 2 && (
                      <>
                        <button className="ide-btn-continue" onClick={handleContinueIde} title={t('idews.continueTitle', 'Have the models continue building together')}>{t('idews.continue', 'Continue →')}</button>
                        <button className={`ide-btn-auto${autoContinue ? ' ide-btn-auto--on' : ''}`} onClick={toggleAutoContinue} title={autoContinue ? t('idews.autoContinueOn', 'Auto-continue ON — click to stop') : t('idews.autoContinueOff', 'Auto: keep building automatically')}>
                          <span className={`ide-auto-dot${autoContinue ? ' ide-auto-dot--on' : ''}`} />
                          {t('idews.auto', 'Auto')} {autoContinue ? t('idews.on', 'ON') : t('idews.off', 'OFF')}
                        </button>
                      </>
                    )}
                    <DebugContextButton attached={debugContextAttached} onAttach={() => setDebugContextAttached(true)} onDetach={() => setDebugContextAttached(false)} />
                    <button
                      className="ide-btn-primary"
                      onClick={handleSendPrompt}
                      disabled={isSending || !promptText.trim() || (boundaryEval?.is_valid === false)}
                      style={{ opacity: (isSending || !promptText.trim() || boundaryEval?.is_valid === false) ? 0.5 : 1 }}
                      aria-label={ideMode === 'conductor' ? 'Send Conductor prompt for orchestrated IDE work' : 'Send Chat Coding prompt for draft code assistance'}
                      title={ideMode === 'conductor' ? 'Send this task to the Conductor team' : t('idews.sendPromptTitle', 'Send your prompt to the selected AI models (Enter)')}
                    >
                      {isSending ? t('idews.sending', 'Sending...') : t('idews.sendBtn', 'Send')}
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>} {/* end ide-prompt-input-area / rightTab=ai */}
      </aside>
      </div> {/* end ide-main-content */}

      {commandPaletteOpen && (
        <div className="ide-command-palette-overlay" onMouseDown={() => setCommandPaletteOpen(false)}>
          <div className="ide-command-palette" onMouseDown={e => e.stopPropagation()}>
            <div className="ide-command-palette-header">
              <strong>IDE Command Palette</strong>
              <button onClick={() => setCommandPaletteOpen(false)} aria-label="Close command palette">x</button>
            </div>
            {ideCommandPaletteCommands.map(command => (
              <button
                key={command.id}
                className="ide-command-palette-row"
                onClick={() => {
                  command.run();
                  setCommandPaletteOpen(false);
                }}
              >
                <span>{command.label}</span>
                <small>{command.hint}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── File Tree Context Menu ── */}
      {contextMenu && (
        <div
          className="ide-context-menu"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onMouseLeave={() => setContextMenu(null)}
        >
          {/* Copy path options — always available */}
          <button className="ide-context-menu-item" onClick={() => {
            navigator.clipboard.writeText(contextMenu.entry.path).catch(() => {});
            setContextMenu(null);
          }}>
            📋 Copy Full Path
          </button>
          <button className="ide-context-menu-item" onClick={() => {
            const ws = (workspacePath ?? '').replace(/\\/g, '/');
            const full = contextMenu.entry.path.replace(/\\/g, '/');
            const rel = full.toLowerCase().startsWith(ws.toLowerCase() + '/') ? full.slice(ws.length + 1) : full;
            navigator.clipboard.writeText(rel).catch(() => {});
            setContextMenu(null);
          }}>
            📋 Copy Relative Path
          </button>
          <div className="ide-context-menu-sep" />
          {contextMenu.entry.is_dir && (
            <button className="ide-context-menu-item" onClick={() => { setNewFileParent(contextMenu.entry.path); setNewFileName(''); setContextMenu(null); }}>
              📄 {t('idews.newFileHere', 'New File Here')}
            </button>
          )}
          <button className="ide-context-menu-item" onClick={() => { setRenaming({ entry: contextMenu.entry, value: contextMenu.entry.name }); setContextMenu(null); }}>
            ✏️ {t('idews.rename', 'Rename')}
          </button>
          <button className="ide-context-menu-item ide-context-menu-item--danger" onClick={() => handleDeleteEntry(contextMenu.entry)}>
            🗑️ {t('idews.delete', 'Delete')}
          </button>
        </div>
      )}

      {/* ── New File Input Overlay ── */}
      {newFileParent !== null && (
        <div className="ide-overlay" onClick={() => setNewFileParent(null)}>
          <div className="ide-overlay-dialog" onClick={e => e.stopPropagation()}>
            <div className="ide-overlay-title">New file in {newFileParent.split(/[\\/]/).pop()}/</div>
            <input
              className="ide-overlay-input"
              autoFocus
              placeholder={t('idews.filenamePlaceholder', 'filename.ext')}
              value={newFileName}
              onChange={e => setNewFileName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleCreateFile(newFileParent, newFileName);
                if (e.key === 'Escape') setNewFileParent(null);
              }}
            />
            <div className="ide-overlay-actions">
              <button className="ide-btn-primary" onClick={() => handleCreateFile(newFileParent, newFileName)} disabled={!newFileName.trim()}>{t('idews.create', 'Create')}</button>
              <button className="ide-btn-secondary" onClick={() => setNewFileParent(null)}>{t('idews.cancel', 'Cancel')}</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Rename Input Overlay ── */}
      {renaming && (
        <div className="ide-overlay" onClick={() => setRenaming(null)}>
          <div className="ide-overlay-dialog" onClick={e => e.stopPropagation()}>
            <div className="ide-overlay-title">Rename "{renaming.entry.name}"</div>
            <input
              className="ide-overlay-input"
              autoFocus
              value={renaming.value}
              onChange={e => setRenaming({ ...renaming, value: e.target.value })}
              onKeyDown={e => {
                if (e.key === 'Enter') handleRenameConfirm();
                if (e.key === 'Escape') setRenaming(null);
              }}
            />
            <div className="ide-overlay-actions">
              <button className="ide-btn-primary" onClick={handleRenameConfirm} disabled={!renaming.value.trim()}>{t('idews.rename', 'Rename')}</button>
              <button className="ide-btn-secondary" onClick={() => setRenaming(null)}>{t('idews.cancel', 'Cancel')}</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Module Loader (reads registry, loads modules, runs silently) ── */}
      <IdeModuleLoader workspacePath={workspacePath} onModulesChange={setLoadedModules} />

      <ProjectContextPanel
        isOpen={projectContextPanelOpen}
        onClose={() => setProjectContextPanelOpen(false)}
        workspacePath={workspacePath}
        onContextChanged={ctx => setActiveProjectContext(ctx)}
      />

      {/* ── 2-D: Per-file write confirmation dialog ── */}
      {writeConfirmRequest && createPortal(
        <div data-testid="ide-write-confirm-overlay" className="ide-write-confirm-overlay" onClick={e => { if (e.target === e.currentTarget) { invoke('respond_to_write_confirm', { sessionId: agentSessionIdRef.current, requestId: writeConfirmRequest.request_id, approved: false }).catch(() => {}); setWriteConfirmRequest(null); } }}>
          <div data-testid="ide-write-confirm-dialog" className="ide-write-confirm-dialog" onClick={e => e.stopPropagation()}>
            <div className="ide-write-confirm-header">
              <span className="ide-write-confirm-title">✏️ Write Confirmation</span>
              <span className="ide-write-confirm-path" title={writeConfirmRequest.path}>{writeConfirmRequest.path}</span>
            </div>
            <div className="ide-write-confirm-diff">
              {(() => {
                const oldLines = writeConfirmRequest.old_content.split('\n');
                const newLines = writeConfirmRequest.new_content.split('\n');
                // Simple line-by-line diff: show deleted (old-only) and added (new-only)
                const maxLen = Math.max(oldLines.length, newLines.length);
                const elements: React.ReactNode[] = [];
                for (let i = 0; i < maxLen; i++) {
                  const o = oldLines[i];
                  const n = newLines[i];
                  if (o === n) {
                    elements.push(<span key={`ctx-${i}`} className="ide-diff-line-ctx">{o ?? ''}</span>);
                  } else {
                    if (o !== undefined) elements.push(<span key={`del-${i}`} className="ide-diff-line-del">- {o}</span>);
                    if (n !== undefined) elements.push(<span key={`add-${i}`} className="ide-diff-line-add">+ {n}</span>);
                  }
                }
                return elements;
              })()}
            </div>
            <div className="ide-write-confirm-actions">
              <button
                className="ide-write-confirm-apply-btn"
                onClick={() => {
                  invoke('respond_to_write_confirm', { sessionId: agentSessionIdRef.current, requestId: writeConfirmRequest.request_id, approved: true }).catch(() => {});
                  setWriteConfirmRequest(null);
                }}
              >
                ✅ Apply this change
              </button>
              <button
                className="ide-write-confirm-skip-btn"
                onClick={() => {
                  invoke('respond_to_write_confirm', { sessionId: agentSessionIdRef.current, requestId: writeConfirmRequest.request_id, approved: false }).catch(() => {});
                  setWriteConfirmRequest(null);
                }}
              >
                ❌ Skip this file
              </button>
              <button
                className="ide-write-confirm-apply-all-btn"
                title="Apply all remaining writes in this session without further confirmation"
                onClick={() => {
                  invoke('respond_to_write_confirm', { sessionId: agentSessionIdRef.current, requestId: writeConfirmRequest.request_id, approved: true }).catch(() => {});
                  setWriteConfirmRequest(null);
                  setAgentPerFileConfirm(false);
                  localStorage.setItem('agent_per_file_confirm', 'false');
                }}
              >
                ✅ Apply All Remaining
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── ARCH-001: Command approval dialog ── */}
      {gitInstallApprovalOpen && createPortal(
        <div className="ide-write-confirm-overlay" onClick={e => { if (e.target === e.currentTarget && !gitInstallRunning) setGitInstallApprovalOpen(false); }}>
          <div className="ide-write-confirm-dialog" onClick={e => e.stopPropagation()}>
            <div className="ide-write-confirm-header">
              <span className="ide-write-confirm-title">⚡ Install Git for Windows?</span>
              <span className="ide-write-confirm-path">Source control requires Git. This will run winget to install Git for Windows.</span>
            </div>
            <div className="ide-write-confirm-diff" style={{ fontFamily: 'monospace', fontSize: 13, padding: '10px 14px', background: '#1a1a2e', borderRadius: 6, margin: '8px 0', wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>
              {'winget install --id Git.Git -e --source winget'}
            </div>
            {gitInstallOutput && (
              <div style={{ fontFamily: 'monospace', fontSize: 12, padding: '8px 14px', background: '#0d1117', borderRadius: 6, margin: '4px 0', maxHeight: 140, overflowY: 'auto', whiteSpace: 'pre-wrap', color: '#8b949e' }}>
                {gitInstallOutput}
              </div>
            )}
            <div className="ide-write-confirm-actions">
              {!gitInstallRunning && !gitInstallOutput && (
                <button
                  className="ide-write-confirm-apply-btn"
                  onClick={async () => {
                    setGitInstallRunning(true);
                    setGitInstallOutput('Installing Git for Windows…');
                    try {
                      const out = await invoke<string>('execute_terminal_command_session', {
                        workingDir: workspacePath || '',
                        command: 'winget install --id Git.Git -e --source winget',
                        sessionId: 'git_install_' + crypto.randomUUID(),
                      });
                      setGitInstallOutput(out || 'Git installation completed.');
                    } catch (e: any) {
                      setGitInstallOutput('Error: ' + String(e));
                    } finally {
                      setGitInstallRunning(false);
                      await refreshGitStatus().catch(() => {});
                    }
                  }}
                >
                  ✅ Allow & Install
                </button>
              )}
              {gitInstallRunning && (
                <span style={{ color: '#8b949e', fontSize: 13 }}>Installing…</span>
              )}
              {!gitInstallRunning && (
                <button
                  className="ide-write-confirm-skip-btn"
                  onClick={() => setGitInstallApprovalOpen(false)}
                >
                  {gitInstallOutput ? 'Close' : '❌ Cancel'}
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {cmdApprovalRequest && createPortal(
        <div data-testid="ide-command-approval-overlay" className="ide-write-confirm-overlay" onClick={e => { if (e.target === e.currentTarget) { invoke('respond_to_cmd_approval', { token: cmdApprovalRequest.approval_token, approved: false }).catch(() => {}); setCmdApprovalRequest(null); } }}>
          <div data-testid="ide-command-approval-dialog" className="ide-write-confirm-dialog" onClick={e => e.stopPropagation()}>
            <div className="ide-write-confirm-header">
              <span className="ide-write-confirm-title">⚡ Run Command?</span>
              <span className="ide-write-confirm-path" title={cmdApprovalRequest.reason}>{cmdApprovalRequest.reason}</span>
            </div>
            <div className="ide-write-confirm-diff" style={{ fontFamily: 'monospace', fontSize: 13, padding: '10px 14px', background: '#1a1a2e', borderRadius: 6, margin: '8px 0', wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>
              {cmdApprovalRequest.command}
            </div>
            <div className="ide-write-confirm-actions">
              <button
                className="ide-write-confirm-apply-btn"
                onClick={() => {
                  invoke('respond_to_cmd_approval', { token: cmdApprovalRequest.approval_token, approved: true }).catch(() => {});
                  setCmdApprovalRequest(null);
                }}
              >
                ✅ Allow
              </button>
              <button
                className="ide-write-confirm-skip-btn"
                onClick={() => {
                  invoke('respond_to_cmd_approval', { token: cmdApprovalRequest.approval_token, approved: false }).catch(() => {});
                  setCmdApprovalRequest(null);
                }}
              >
                ❌ Deny
              </button>
              <button
                className="ide-write-confirm-apply-all-btn"
                title="Auto-approve all commands for the rest of this session"
                onClick={() => {
                  invoke('respond_to_cmd_approval', { token: cmdApprovalRequest.approval_token, approved: true }).catch(() => {});
                  setCmdApprovalRequest(null);
                  autoApproveCommandsRef.current = true;
                  setAutoApproveCommands(true);
                  localStorage.setItem('agent_auto_approve_cmds', 'true');
                }}
              >
                ✅ Auto-Approve All
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── 3-C: First-run welcome screen ── */}
      {firstRunOpen && createPortal(
        <div className="ide-first-run-overlay">
          <div className="ide-first-run-dialog">
            <div className="ide-first-run-icon">🔧</div>
            <div className="ide-first-run-title">Welcome to More AI</div>
            <div className="ide-first-run-subtitle">
              Your AI coding environment — agents that actually understand your codebase, remember lessons across sessions, and never waste tool calls orienting themselves.
            </div>
            <div className="ide-first-run-points">
              <div className="ide-first-run-point">
                <span className="ide-first-run-point-icon">🔑</span>
                <span>Add an API key (Anthropic, OpenAI, or OpenRouter) to get started. Free Ollama models work too.</span>
              </div>
              <div className="ide-first-run-point">
                <span className="ide-first-run-point-icon">📁</span>
                <span>Open a workspace folder — the agent will read, search, and (optionally) modify your code.</span>
              </div>
              <div className="ide-first-run-point">
                <span className="ide-first-run-point-icon">🧠</span>
                <span>The agent remembers what it learned across sessions — it gets smarter about your project over time.</span>
              </div>
            </div>
            <button
              className="ide-first-run-cta"
              onClick={() => {
                localStorage.setItem('ide_first_run_complete', 'true');
                setFirstRunOpen(false);
                setOnboardingOpen(true);
              }}
            >
              Get Started → Add API Key
            </button>
            <button
              className="ide-first-run-skip"
              onClick={() => {
                localStorage.setItem('ide_first_run_complete', 'true');
                setFirstRunOpen(false);
              }}
            >
              Skip — I'll set up later
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* ── 3-D: API Key Onboarding Panel ── */}
      {onboardingOpen && !firstRunOpen && createPortal(
        <ApiKeyOnboarding
          onClose={() => setOnboardingOpen(false)}
          onOpenSettings={onNavigateToSettings}
        />,
        document.body
      )}

      {/* ── 3-E: First-agent tooltip overlay (shown after first run completes tooltip step > 0) ── */}
      {tooltipStep > 0 && !agentRunning && createPortal(
        <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 8700 }}>
          {/* Step 1: point to model picker */}
          {tooltipStep === 1 && (
            <div className="ide-tooltip-bubble" style={{ top: 72, right: 380, pointerEvents: 'all' }}>
              <strong>Pick a model</strong> — for agents, Claude Sonnet or GPT-4o work best.
              <div className="ide-tooltip-dots">
                {[1,2,3].map(i => <span key={i} className={`ide-tooltip-dot${i === tooltipStep ? ' ide-tooltip-dot--active' : ''}`} />)}
              </div>
              <button className="ide-tooltip-skip" style={{ pointerEvents: 'all' }} onClick={() => { setTooltipStep(0); localStorage.setItem('ide_first_agent_complete', 'true'); }}>Skip tour</button>
              <button style={{ pointerEvents: 'all', marginTop: 6, fontSize: '0.72rem', background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: 4, color: '#fff', padding: '2px 10px', cursor: 'pointer' }} onClick={() => setTooltipStep(2)}>Next →</button>
            </div>
          )}
          {/* Step 2: point to prompt box */}
          {tooltipStep === 2 && (
            <div className="ide-tooltip-bubble" style={{ bottom: 180, right: 40, pointerEvents: 'all' }}>
              <strong>Type what you want</strong> — "audit this code for bugs", "explain agent_tools.rs", etc.
              <div className="ide-tooltip-dots">
                {[1,2,3].map(i => <span key={i} className={`ide-tooltip-dot${i === tooltipStep ? ' ide-tooltip-dot--active' : ''}`} />)}
              </div>
              <button className="ide-tooltip-skip" style={{ pointerEvents: 'all' }} onClick={() => { setTooltipStep(0); localStorage.setItem('ide_first_agent_complete', 'true'); }}>Skip tour</button>
              <button style={{ pointerEvents: 'all', marginTop: 6, fontSize: '0.72rem', background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: 4, color: '#fff', padding: '2px 10px', cursor: 'pointer' }} onClick={() => setTooltipStep(3)}>Next →</button>
            </div>
          )}
          {/* Step 3: point to Run Agent button */}
          {tooltipStep === 3 && (
            <div className="ide-tooltip-bubble" style={{ bottom: 120, right: 40, pointerEvents: 'all' }}>
              <strong>Click 🔧 Run Agent</strong> — it will read your code and reply with findings.
              <div className="ide-tooltip-dots">
                {[1,2,3].map(i => <span key={i} className={`ide-tooltip-dot${i === tooltipStep ? ' ide-tooltip-dot--active' : ''}`} />)}
              </div>
              <button className="ide-tooltip-skip" style={{ pointerEvents: 'all' }} onClick={() => { setTooltipStep(0); localStorage.setItem('ide_first_agent_complete', 'true'); }}>Done</button>
            </div>
          )}
        </div>,
        document.body
      )}

      {/* ── Orchestrate info modal ────────────────────────────────────────────── */}
      {orchInfoOpen && createPortal(
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 2147483647, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setOrchInfoOpen(false)}
        >
          <div
            style={{
              background: 'var(--color-bg, #0d0d0d)', border: '1px solid var(--color-border, #333)',
              borderRadius: 12, padding: 28, width: 'min(560px, 95vw)', maxHeight: '90vh', overflowY: 'auto',
              fontFamily: 'inherit',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
              <span style={{ fontSize: 18, fontWeight: 700, flex: 1 }}>🧠 Conductor · Orchestrate · Manual</span>
              <button type="button" aria-label="Close orchestration help" onClick={() => setOrchInfoOpen(false)} style={{ background: 'none', border: 'none', color: '#888', fontSize: 18, cursor: 'pointer' }}>✕</button>
            </div>

            {/* Chat Plan → Conductor */}
            <div style={{ background: 'rgba(96,165,250,0.07)', border: '1px solid rgba(96,165,250,0.2)', borderRadius: 8, padding: '14px 16px', marginBottom: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#60a5fa', marginBottom: 6 }}>
                💬 Chat Plan → 🎼 Conductor <span style={{ fontWeight: 400, fontSize: 11, color: '#888' }}>— for large, multi-session projects</span>
              </div>
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.8, color: 'var(--color-text, #ccc)' }}>
                <li>Have a <strong>conversation in Chat</strong> about your project goals</li>
                <li>Click <strong>📋 Plan</strong> — AI generates a Roadmap, then a Task List, then a Handoff Pack</li>
                <li>Review and lock each stage — you approve before anything moves forward</li>
                <li>Send the Handoff to the <strong>Conductor in IDE</strong> as a private file</li>
                <li>The Conductor reads the full plan and assigns work to sub-agents in the Orchestra panel</li>
                <li>Sub-agents use IDE tools (read/write files, run diagnostics) and <strong>audit their way out</strong></li>
              </ol>
              <div style={{ fontSize: 11, color: '#888', marginTop: 8 }}>
                Best for: multi-day sprints, large codebases, work that needs human approval at every stage.
              </div>
            </div>

            {/* Orchestrate */}
            <div style={{ background: 'rgba(245,158,11,0.07)', border: '1px solid rgba(245,158,11,0.2)', borderRadius: 8, padding: '14px 16px', marginBottom: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-accent, #f59e0b)', marginBottom: 6 }}>
                🔀 Orchestrate <span style={{ fontWeight: 400, fontSize: 11, color: '#888' }}>— for instant one-shot tasks</span>
              </div>
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.8, color: 'var(--color-text, #ccc)' }}>
                <li>Type <strong>one sentence</strong> describing what you want done</li>
                <li>Pick a <strong>budget tier</strong> — system auto-selects the best model</li>
                <li>LLM <strong>automatically decomposes</strong> your task into 2–5 focused subtasks</li>
                <li>Review the plan — approve or cancel before anything runs</li>
                <li>All workers run <strong>in parallel simultaneously</strong></li>
                <li>Results are <strong>synthesized</strong> into one combined output</li>
              </ol>
              <div style={{ fontSize: 11, color: '#888', marginTop: 8 }}>
                Best for: quick research tasks, one-shot audits, generating multiple perspectives at once.
              </div>
            </div>

            {/* Manual */}
            <div style={{ background: 'rgba(74,222,128,0.07)', border: '1px solid rgba(74,222,128,0.2)', borderRadius: 8, padding: '14px 16px', marginBottom: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#4ade80', marginBottom: 6 }}>
                🤖 Manual <span style={{ fontWeight: 400, fontSize: 11, color: '#888' }}>— for direct multi-model conversation</span>
              </div>
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.8, color: 'var(--color-text, #ccc)' }}>
                <li>Pick one or more models in the model bar</li>
                <li>Type a prompt — <strong>all selected models respond in parallel</strong></li>
                <li>Switch to <strong>Agent</strong> sub-mode to give the model IDE tools (read/write files, run diagnostics)</li>
                <li>No coordinator — you are the conductor</li>
              </ol>
              <div style={{ fontSize: 11, color: '#888', marginTop: 8 }}>
                Best for: quick questions, comparing model responses, direct agent tool use without a swarm.
              </div>
            </div>

            {/* Key difference table */}
            <div style={{ fontSize: 11, color: '#888', marginBottom: 4, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Quick comparison</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', padding: '4px 8px', color: '#888', fontWeight: 600, borderBottom: '1px solid #333' }}> </th>
                  <th style={{ textAlign: 'left', padding: '4px 8px', color: '#60a5fa', fontWeight: 600, borderBottom: '1px solid #333' }}>🎼 Conductor</th>
                  <th style={{ textAlign: 'left', padding: '4px 8px', color: 'var(--color-accent, #f59e0b)', fontWeight: 600, borderBottom: '1px solid #333' }}>🔀 Orchestrate</th>
                  <th style={{ textAlign: 'left', padding: '4px 8px', color: '#4ade80', fontWeight: 600, borderBottom: '1px solid #333' }}>🤖 Manual</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['Setup',    'Chat Plan → handoff file',       'One sentence',          'Pick models + type'],
                  ['Agents',   'Conductor leads sub-agents',     'LLM auto-decomposes',   'You control'],
                  ['Execution','Sequential, human-gated',        'Parallel, one approval','Direct'],
                  ['Scope',    'Full project sprint',            'Single task',           'Conversation / file'],
                  ['Use when', 'Multi-day feature build',        'Quick parallel research','Direct coding help'],
                ].map(([label, a, b, c]) => (
                  <tr key={label} style={{ borderBottom: '1px solid #1a1a1a' }}>
                    <td style={{ padding: '5px 8px', color: '#888', fontWeight: 600 }}>{label}</td>
                    <td style={{ padding: '5px 8px', color: 'var(--color-text, #ccc)' }}>{a}</td>
                    <td style={{ padding: '5px 8px', color: 'var(--color-text, #ccc)' }}>{b}</td>
                    <td style={{ padding: '5px 8px', color: 'var(--color-text, #ccc)' }}>{c}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div style={{ marginTop: 20, textAlign: 'center' }}>
              <button
                onClick={() => setOrchInfoOpen(false)}
                style={{
                  padding: '8px 24px', borderRadius: 6, fontSize: 13, fontWeight: 600,
                  background: 'var(--color-accent, #f59e0b)', color: '#000', border: 'none', cursor: 'pointer',
                }}
              >Got it</button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ── 4-C-2 Orchestrate Panel ─────────────────────────────────────────── */}
      {orchOpen && createPortal(
        <>
          {/* backdrop */}
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,0.55)' }}
            onClick={() => setOrchOpen(false)}
          />
          {/* panel */}
          <div style={{
            position: 'fixed', top: 0, right: 0, bottom: 0, zIndex: 10001,
            width: 'min(480px, 95vw)',
            background: 'var(--color-bg, #0d0d0d)',
            borderLeft: '1px solid var(--color-border, #222)',
            display: 'flex', flexDirection: 'column',
            fontFamily: 'inherit',
          }}>
            {/* header */}
            <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--color-border, #222)', gap: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 700, flex: 1 }}>🔀 Orchestrate Task</span>
              <button
                onClick={() => setOrchOpen(false)}
                style={{ background: 'none', border: 'none', color: 'var(--color-text, #ccc)', fontSize: 18, cursor: 'pointer', lineHeight: 1 }}
              >✕</button>
            </div>

            {/* body */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px' }}>

              {/* What Orchestrate does */}
              <div style={{
                background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.25)',
                borderRadius: 8, padding: '10px 12px', marginBottom: 14, fontSize: 11,
                color: 'var(--color-muted, #aaa)', lineHeight: 1.6,
              }}>
                <div style={{ fontWeight: 700, color: '#a5b4fc', marginBottom: 4 }}>🔍 What Orchestrate does</div>
                <div>A <strong style={{ color: 'var(--color-text, #ccc)' }}>read-only analysis pipeline</strong> — not a coding tool.</div>
                <div style={{ marginTop: 4 }}>
                  1. <strong style={{ color: 'var(--color-text, #ccc)' }}>Decomposes</strong> your task into 2–8 parallel subtasks.<br/>
                  2. <strong style={{ color: 'var(--color-text, #ccc)' }}>Workers</strong> analyze your actual source files simultaneously.<br/>
                  3. <strong style={{ color: 'var(--color-text, #ccc)' }}>Synthesizes</strong> findings into one unified report you can save.
                </div>
                <div style={{ marginTop: 6, padding: '4px 8px', background: 'rgba(248,113,113,0.08)', borderRadius: 4, color: '#fca5a5', fontSize: 10 }}>
                  ⚠ Workers report findings — they do not write or modify code.
                  Use the IDE Agent (Write Code tab) for actual coding tasks.
                </div>
              </div>

              {/* task input */}
              {(!orchStatus || orchStatus.phase === 'error') && (
                <>
                  <label style={{ fontSize: 12, color: 'var(--color-muted, #888)', display: 'block', marginBottom: 4 }}>
                    Describe the task for the AI workers
                  </label>
                  <textarea
                    value={orchTask}
                    onChange={e => setOrchTask(e.target.value)}
                    rows={5}
                    disabled={orchBusy}
                    placeholder="e.g. Audit agent_tools.rs for security issues, then write a fixes summary"
                    style={{
                      width: '100%', resize: 'vertical', background: 'rgba(255,255,255,0.05)',
                      border: '1px solid var(--color-border, #333)', borderRadius: 6,
                      color: 'var(--color-text, #ccc)', padding: '8px 10px', fontSize: 13,
                      boxSizing: 'border-box', marginBottom: 10,
                    }}
                  />
                  {/* budget tier selector — mirrors Full Swarm picker */}
                  <label style={{ fontSize: 12, color: 'var(--color-muted, #888)', display: 'block', marginBottom: 6 }}>
                    Budget tier
                  </label>
                  <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                    {([
                      { value: 'budget'      as const, label: '💰 Cost Effective', title: 'Free and cheap-tier models — lowest cost per token' },
                      { value: 'balanced'    as const, label: '⚖️ Middle Ground',   title: 'Balanced mix of quality and cost' },
                      { value: 'performance' as const, label: '🚀 Top End',          title: 'Premium models — best quality, higher cost' },
                      { value: 'manual'      as const, label: '🎛️ Manual',           title: 'Choose any model yourself' },
                    ]).map(opt => (
                      <button
                        key={opt.value}
                        title={opt.title}
                        disabled={orchBusy}
                        onClick={() => setOrchTier(opt.value)}
                        style={{
                          flex: 1, minWidth: 70, padding: '6px 4px', fontSize: 11, fontWeight: orchTier === opt.value ? 700 : 400,
                          borderRadius: 6, cursor: orchBusy ? 'not-allowed' : 'pointer',
                          border: orchTier === opt.value ? '2px solid var(--color-accent, #f59e0b)' : '1px solid #444',
                          background: orchTier === opt.value ? 'rgba(245,158,11,0.12)' : 'rgba(255,255,255,0.04)',
                          color: orchTier === opt.value ? 'var(--color-accent, #f59e0b)' : 'var(--color-text, #ccc)',
                          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {/* Manual tier — custom dark model picker.
                      Uses CSS class hover (no JS handlers) to avoid re-renders on every keystroke. */}
                  {orchTier === 'manual' && (
                    <OrchManualModelPicker
                      localModels={localModels}
                      onlineModels={onlineModels}
                      selectedId={orchManualModelId}
                      onSelect={setOrchManualModelId}
                      disabled={orchBusy}
                    />
                  )}

                  {/* show which model will be resolved */}
                  {(() => {
                    const m = pickOrchModel(orchTier);
                    const rec = m ? [...localModels, ...onlineModels].find(x => x.id === m) : null;
                    return rec ? (
                      <div style={{ fontSize: 11, color: 'var(--color-muted, #888)', marginBottom: 14 }}>
                        Will use: <strong style={{ color: 'var(--color-text, #ccc)' }}>{rec.display_name}</strong>
                        {rec.source_class === 'local_llm' ? ' (local)' : ` · ${rec.cost_tier}`}
                      </div>
                    ) : orchTier === 'manual' && !orchManualModelId ? (
                      <div style={{ fontSize: 11, color: '#f59e0b', marginBottom: 14 }}>
                        Select a model above to continue.
                      </div>
                    ) : (
                      <div style={{ fontSize: 11, color: '#f87171', marginBottom: 14 }}>
                        No models for this tier — add models in the model bar first.
                      </div>
                    );
                  })()}
                  <button
                    onClick={handleOrchDecompose}
                    disabled={orchBusy || !orchTask.trim()}
                    style={{
                      width: '100%', padding: '9px 0', fontSize: 14, fontWeight: 600, borderRadius: 6,
                      background: orchBusy || !orchTask.trim() ? '#333' : 'var(--color-accent, #f59e0b)',
                      color: orchBusy || !orchTask.trim() ? '#666' : '#000',
                      border: 'none', cursor: orchBusy || !orchTask.trim() ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {orchBusy ? '⏳ Decomposing…' : '⚡ Decompose Task'}
                  </button>
                  {orchStatus?.error && (
                    <div style={{ marginTop: 10, color: '#f87171', fontSize: 12, background: 'rgba(248,113,113,0.08)', padding: '6px 10px', borderRadius: 4 }}>
                      ❌ {orchStatus.error}
                    </div>
                  )}
                </>
              )}

              {/* planning spinner */}
              {orchStatus?.phase === 'planning' && (
                <div style={{ textAlign: 'center', padding: '30px 0', color: 'var(--color-muted, #888)' }}>
                  <div style={{ fontSize: 28, marginBottom: 8 }}>⚙️</div>
                  <div style={{ fontSize: 13 }}>Decomposing task into parallel subtasks…</div>
                </div>
              )}

              {/* plan approval */}
              {orchStatus?.phase === 'awaiting_approval' && orchStatus.plan && (
                <>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>📋 Proposed Plan — {orchStatus.plan.subtasks.length} parallel workers</div>
                  {orchResolvedModel && (() => {
                    const rec = [...localModels, ...onlineModels].find(x => x.id === orchResolvedModel);
                    return rec ? (
                      <div style={{ fontSize: 11, color: 'var(--color-muted, #888)', marginBottom: 6 }}>
                        Model: <strong style={{ color: 'var(--color-text, #ccc)' }}>{rec.display_name}</strong>
                        {' · '}{orchTier === 'budget' ? '💰 Cost Effective' : orchTier === 'performance' ? '🚀 Top End' : '⚖️ Middle Ground'}
                      </div>
                    ) : null;
                  })()}
                  <div style={{ fontSize: 11, color: 'var(--color-muted, #888)', marginBottom: 10 }}>
                    Synthesis goal: <em>{orchStatus.plan.synthesis_goal}</em>
                  </div>
                  {orchStatus.plan.subtasks.map((st, i) => (
                    <div key={st.id} style={{
                      background: 'rgba(255,255,255,0.04)', border: '1px solid var(--color-border, #333)',
                      borderRadius: 6, padding: '10px 12px', marginBottom: 8,
                    }}>
                      <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 3 }}>Worker {i + 1} — {st.title}</div>
                      <div style={{ fontSize: 11, color: 'var(--color-muted, #999)', marginBottom: 4 }}>{st.description}</div>
                      <div style={{ fontSize: 11, color: '#60a5fa' }}>Expected: {st.expected_output}</div>
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                    <button
                      onClick={handleOrchApprove}
                      disabled={orchBusy}
                      style={{
                        flex: 1, padding: '8px 0', fontWeight: 600, borderRadius: 6, fontSize: 13,
                        background: 'var(--color-accent, #f59e0b)', color: '#000', border: 'none', cursor: 'pointer',
                      }}
                    >✅ Approve & Execute</button>
                    <button
                      onClick={handleOrchCancel}
                      style={{
                        flex: 1, padding: '8px 0', borderRadius: 6, fontSize: 13,
                        background: 'rgba(255,255,255,0.08)', color: 'var(--color-text, #ccc)', border: '1px solid #444', cursor: 'pointer',
                      }}
                    >❌ Cancel</button>
                  </div>
                </>
              )}

              {/* execution progress */}
              {(orchStatus?.phase === 'executing' || orchStatus?.phase === 'synthesizing') && (
                <>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>
                    {orchStatus.phase === 'synthesizing' ? '🔗 Synthesizing results…' : '⚡ Workers running in parallel…'}
                  </div>
                  <div style={{ marginBottom: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--color-muted, #888)', marginBottom: 4 }}>
                      <span>{orchStatus.workers_done} / {orchStatus.workers_total} done</span>
                      {orchStatus.workers_failed > 0 && <span style={{ color: '#f87171' }}>{orchStatus.workers_failed} failed</span>}
                    </div>
                    <div style={{ height: 6, background: '#222', borderRadius: 3, overflow: 'hidden' }}>
                      <div style={{
                        height: '100%',
                        width: `${orchStatus.workers_total > 0 ? Math.round((orchStatus.workers_done / orchStatus.workers_total) * 100) : 0}%`,
                        background: 'var(--color-accent, #f59e0b)', borderRadius: 3, transition: 'width 0.4s',
                      }} />
                    </div>
                  </div>
                  {orchStatus.worker_results.map(wr => (
                    <div key={wr.subtask_id} style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      padding: '6px 10px', borderRadius: 4, marginBottom: 4,
                      background: wr.status === 'done' ? 'rgba(74,222,128,0.07)' : wr.status === 'failed' ? 'rgba(248,113,113,0.07)' : 'rgba(255,255,255,0.03)',
                      border: `1px solid ${wr.status === 'done' ? '#1a4a2a' : wr.status === 'failed' ? '#4a1a1a' : '#222'}`,
                    }}>
                      <span style={{ fontSize: 14, flexShrink: 0 }}>
                        {wr.status === 'done' ? '✅' : wr.status === 'failed' ? '❌' : wr.status === 'running' ? '⚙️' : '⏳'}
                      </span>
                      <span style={{ fontSize: 12, flex: 1 }}>{wr.subtask_title}</span>
                    </div>
                  ))}
                </>
              )}

              {/* done — synthesis */}
              {orchStatus?.phase === 'done' && (
                <>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, color: '#4ade80' }}>✅ Orchestration Complete</div>

                  {/* Synthesis — selectable text */}
                  {orchStatus.synthesis && (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-muted, #888)' }}>📋 Synthesis</span>
                        <button
                          onClick={() => navigator.clipboard.writeText(orchStatus.synthesis ?? '')}
                          style={{ fontSize: 10, padding: '2px 8px', borderRadius: 4, background: 'rgba(255,255,255,0.08)', color: 'var(--color-muted, #888)', border: '1px solid #333', cursor: 'pointer' }}
                        >Copy</button>
                      </div>
                      <div style={{
                        background: 'rgba(255,255,255,0.04)', border: '1px solid #2a3a2a',
                        borderRadius: 6, padding: '12px 14px', fontSize: 12, lineHeight: 1.6,
                        color: 'var(--color-text, #ccc)', whiteSpace: 'pre-wrap', marginBottom: 10,
                        maxHeight: '40vh', overflowY: 'auto',
                        userSelect: 'text', WebkitUserSelect: 'text',
                      }}>
                        {orchStatus.synthesis}
                      </div>
                    </>
                  )}

                  {/* Per-worker results — selectable text + per-worker copy/save */}
                  <div style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-muted, #888)', marginBottom: 6 }}>
                      👷 Worker Outputs ({orchStatus.worker_results.length})
                    </div>
                    {orchStatus.worker_results.map(wr => {
                      const content = wr.error ? wr.error : wr.output;
                      return (
                        <details key={wr.subtask_id} style={{ marginBottom: 8, border: '1px solid #2a2a2a', borderRadius: 6 }}>
                          <summary style={{
                            fontSize: 12, color: 'var(--color-text, #ccc)', cursor: 'pointer',
                            padding: '8px 10px', display: 'flex', alignItems: 'center', gap: 6,
                            background: 'rgba(255,255,255,0.03)', borderRadius: '6px 6px 0 0',
                          }}>
                            <span style={{ flexShrink: 0 }}>{wr.status === 'done' ? '✅' : '❌'}</span>
                            <span style={{ flex: 1, fontWeight: 500 }}>{wr.subtask_title}</span>
                            <span
                              onClick={(e) => { e.preventDefault(); navigator.clipboard.writeText(content); }}
                              style={{ fontSize: 10, padding: '2px 6px', borderRadius: 3, background: 'rgba(255,255,255,0.08)', color: '#888', border: '1px solid #333', cursor: 'pointer', flexShrink: 0 }}
                            >Copy</span>
                            <span
                              onClick={async (e) => {
                                e.preventDefault();
                                try {
                                  const { save } = await import('@tauri-apps/plugin-dialog');
                                  const path = await save({
                                    defaultPath: `${wr.subtask_title.replace(/[^a-z0-9]/gi, '_')}.md`,
                                    filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }],
                                  });
                                  if (path) { const { writeTextFile } = await import('@tauri-apps/plugin-fs'); await writeTextFile(path, content); }
                                } catch {}
                              }}
                              style={{ fontSize: 10, padding: '2px 6px', borderRadius: 3, background: 'rgba(74,222,128,0.1)', color: '#4ade80', border: '1px solid #1a4a2a', cursor: 'pointer', flexShrink: 0 }}
                            >Save</span>
                          </summary>
                          <div style={{
                            fontSize: 11, padding: '10px 12px', color: 'var(--color-text, #ccc)',
                            whiteSpace: 'pre-wrap', maxHeight: '30vh', overflowY: 'auto',
                            userSelect: 'text', WebkitUserSelect: 'text',
                          }}>
                            {content || '(no output)'}
                          </div>
                        </details>
                      );
                    })}
                  </div>

                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <button
                      onClick={async () => {
                        if (!orchStatus) return;
                        // Build a complete report: synthesis + all worker outputs
                        const workerSections = orchStatus.worker_results.map(wr =>
                          `## Worker: ${wr.subtask_title}\n**Status:** ${wr.status}\n\n${wr.error ? wr.error : wr.output}`
                        ).join('\n\n---\n\n');
                        const fullReport = [
                          orchStatus.synthesis ? `## Synthesis\n\n${orchStatus.synthesis}` : '',
                          workerSections ? `## Worker Outputs\n\n${workerSections}` : '',
                        ].filter(Boolean).join('\n\n---\n\n');
                        try {
                          const { save } = await import('@tauri-apps/plugin-dialog');
                          const path = await save({
                            defaultPath: workspacePath ? `${workspacePath}/Swarm Report.md` : 'Swarm Report.md',
                            filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }],
                          });
                          if (path) { const { writeTextFile } = await import('@tauri-apps/plugin-fs'); await writeTextFile(path, fullReport); }
                        } catch (e) { alert(`Save failed: ${e}`); }
                      }}
                      style={{
                        flex: 1, padding: '8px 0', borderRadius: 6, fontSize: 13, fontWeight: 600,
                        background: 'rgba(74,222,128,0.12)', color: '#4ade80', border: '1px solid #1a4a2a', cursor: 'pointer',
                      }}
                    >💾 Save Full Report (Synthesis + All Workers)</button>
                    <button
                      onClick={handleOrchReset}
                      style={{
                        flex: 1, padding: '8px 0', borderRadius: 6, fontSize: 13, fontWeight: 600,
                        background: 'rgba(255,255,255,0.08)', color: 'var(--color-text, #ccc)', border: '1px solid #444', cursor: 'pointer',
                      }}
                    >🔄 New Orchestration</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </>,
        document.body
      )}
    </div>
  );
}
