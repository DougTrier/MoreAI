// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * App.tsx — More AI by Trier OS — Root Application Component
 * ===========================================================
 * Renders the top-level app shell: header with logo, About button,
 * and Top-Level Tabs (Chat | IDE | AI | Settings).
 *
 * -- COMPONENTS --
 *   ChatWorkspace — streaming prompt execution
 *   ModelRegistry — centralized model administration (AI tab)
 *   AboutModal    — creator info and donation links
 */

import { Suspense, lazy, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from './lib/tauriEvents';
import { openUrl } from '@tauri-apps/plugin-opener';
import logo from './assets/logo.png';
import AboutModal from './components/AboutModal';
import UnifiedAgentBar from './components/UnifiedAgentBar';
import OptimizationNotificationPanel from './components/OptimizationNotificationPanel';
import { getRoleById, type RoleId } from './lib/roles';
import { BrainProvider, useBrainAction } from './lib/brainContext';
import { UIContextProvider, useUIContext, SHOW_WORKFLOW_PREFS, type UIContextId } from './lib/uiContext';
import { UI_MAP } from './lib/uiMap';
import {
  buildCoeCapabilityVisibleStatus,
  planCoeCapabilityDelegation,
  summarizeCoeDelegationDecision,
} from './lib/coeCapabilityRegistry';
import {
  getCoeSurfaceContextSync,
  type CoeSurfaceAction,
  type CoeSurfaceContext,
} from './lib/coeSurfaceContract';
import { normalizeDugBeeText, stripDugBeeAddressFromText } from './lib/dugbeeWake';
import { resolveDugBeeModelIntentRequirements, type DugBeeModelIntentRequirements } from './lib/dugbeeModelIntentResolver';
import {
  buildCoeActionConfirmationPrompt,
  COE_PERMISSION_AUDIT_EVENT,
  COE_PERMISSION_MODE_SEMANTICS,
  requestCoePanicStop,
  type CoePermissionAuditEntry,
  type CoePermissionMode,
} from './lib/coePermissionModeContract';
import {
  buildCoeSessionContinuitySummary,
  COE_PROJECT_MEMORY_APPROVAL_KEY,
  sanitizeCoeSessionTurns,
  type CoeSessionTurn,
} from './lib/coeSessionMemoryContract';
import {
  COE_LATENCY_METRIC_EVENT,
  COE_LOCAL_MODEL_STARTING_EVENT,
  COE_PREWARM_EVENT,
  classifyCoeFastPath,
  isLocalCoeBrain,
  makeCoeLatencyTurnId,
  performanceNow,
  recordCoeLatencyMetric,
  type CoeFastPathDecision,
  type CoeLatencyMetric,
  type CoeLocalModelStartingDetail,
} from './lib/coeLatencyContract';
import {
  buildCoeStartupContextFromStorage,
  buildCoeStartupWelcomeModel,
  choiceToStartupAction,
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
  readCoeStartupActiveState,
  readCoeStartupBrainId,
  readCoeStartupBrainMode,
  type CoeStartupWelcomeChoiceId,
  type CoeStartupWelcomeModel,
} from './lib/coeStartupWelcomeContract';
import { shouldSuppressDugBeeProactiveOutput } from './lib/dugbeeQuietContract';
import {
  buildDugBeeCapabilitySummary,
  buildDugBeeModelComparisonPlan,
  DUGBEE_BATTLESHIP_QUICKPLAY_EVENT,
  DUGBEE_BATTLESHIP_QUICKPLAY_SESSION_KEY,
  DUGBEE_MODEL_COMPARISON_EVENT,
  DUGBEE_MODEL_COMPARISON_NOTICE_KEY,
  DUGBEE_MODEL_COMPARISON_PROMPT_KEY,
  DUGBEE_MODEL_COMPARISON_SESSION_KEY,
  resolveDugBeeFirstExperienceIntent,
  type DugBeeFirstExperienceIntent,
} from './lib/dugbeeFirstExperienceContract';
import NegotiationOverlay from './components/NegotiationPanel';
import TokenNegotiationModal from './components/TokenNegotiationModal';
import { useGuidedMode } from './lib/guidedMode';
import GoalEntryScreen from './components/GoalEntryScreen';
import WorkflowPrefsPanel from './components/WorkflowPrefsPanel';
import LiveTokenMeters from './components/LiveTokenMeters';
import TalkToSelector from './components/TalkToSelector';
import type { RoutingMode, TaskIntent, TaskPriority } from './types/workflow';
import { useTranslation } from './i18n';
import type { ModelRecord } from './types/models';
// WorkflowCoachPanel import preserved — hidden pending future implementation (see workflow_coach.rs)
// import WorkflowCoachPanel from './components/WorkflowCoachPanel';
import VramGuardToasts from './components/VramGuardToasts';
import PortHealthToast from './components/PortHealthToast';
import ResizeSizeIndicator from './components/ResizeSizeIndicator';
import { StreamingToolbar } from './components/StreamingToolbar';
import SavingsMeter from './components/SavingsMeter';
import BeeStrip from './components/BeeStrip';
import AiCursor from './components/AiCursor';
import './App.css';

const DUGBEE_TTS_STARTUP_GRACE_MS = 8000;

const ModelRegistry = lazy(() => import('./components/ModelRegistry'));
const ModelPerformancePanel = lazy(() => import('./components/ModelPerformancePanel'));
const ChatWorkspace = lazy(() => import('./components/ChatWorkspace'));
const IdeWorkspace = lazy(() => import('./components/IdeWorkspace'));
const SettingsWorkspace = lazy(() => import('./components/SettingsWorkspace'));
const MetricsWorkspace = lazy(() => import('./components/MetricsWorkspace'));
const MusicWorkspace = lazy(() => import('./components/MusicWorkspace'));
const VoiceWorkspace = lazy(() => import('./components/VoiceWorkspace'));
const ManualWorkspace = lazy(() => import('./components/ManualWorkspace'));
const BrainPanel = lazy(() => import('./components/BrainPanel'));
const OpenRouterWorkspace = lazy(() => import('./components/OpenRouterWorkspace'));
const SkillBuilderWorkspace = lazy(() => import('./components/SkillBuilderWorkspace'));
const GrowthWorkspace = lazy(() => import('./components/GrowthWorkspace'));
const KnowledgeWorkspace = lazy(() => import('./components/KnowledgeWorkspace'));
const TranslationWorkspace = lazy(() => import('./components/TranslationWorkspace'));
const BridgeWorkspace = lazy(() => import('./components/BridgeWorkspace'));
const McpWorkspace = lazy(() => import('./components/McpWorkspace'));
const OrchestraModeWorkspace = lazy(() => import('./components/OrchestraModeWorkspace'));
const SwarmModeWorkspace = lazy(() => import('./components/SwarmModeWorkspace'));
const ExecutionIntelligenceWorkspace = lazy(() => import('./components/ExecutionIntelligenceWorkspace'));
const SchedulerWorkspace = lazy(() => import('./components/SchedulerWorkspace'));
const UnifiedAgentWorkspace = lazy(() => import('./components/UnifiedAgentWorkspace'));
const ExternalAppsWorkspace = lazy(() => import('./components/ExternalAppsWorkspace'));
const MultiAppPipelineWorkspace = lazy(() => import('./components/MultiAppPipelineWorkspace'));
const FolderWatcherWorkspace = lazy(() =>
  import('./components/FolderWatcherWorkspace').then(module => ({ default: module.FolderWatcherWorkspace }))
);
const AdversaryWorkspace = lazy(() => import('./components/AdversaryWorkspace'));
const PlaybooksWorkspace = lazy(() => import('./components/PlaybooksWorkspace'));
const AgentsHubWorkspace = lazy(() => import('./components/AgentsHubWorkspace'));
const CatalogWorkspace = lazy(() => import('./components/CatalogWorkspace'));
const DocExtractorWorkspace = lazy(() => import('./components/DocExtractorWorkspace'));
const DocCreatorWorkspace = lazy(() => import('./components/DocCreatorWorkspace'));
const PictureEditorWorkspace = lazy(() => import('./components/PictureEditorWorkspace'));
const EmailReputationWorkspace = lazy(() => import('./components/EmailReputationWorkspace'));
const DailyBriefingWorkspace = lazy(() => import('./components/DailyBriefingWorkspace'));
const ThinkingTimeline = lazy(() => import('./components/ThinkingTimeline'));
const P2PCollaborateWorkspace = lazy(() => import('./components/P2PCollaborateWorkspace'));
const BrowserWorkspace = lazy(() => import('./components/BrowserWorkspace'));
const AIWebViewWorkspace = lazy(() => import('./components/AIWebViewWorkspace'));
const VideoEditorWorkspace = lazy(() =>
  import('./components/VideoEditorWorkspace').then(module => ({ default: module.VideoEditorWorkspace }))
);
const WorkLedgerPanel = lazy(() => import('./components/WorkLedgerPanel'));
const ColosseumWorkspace = lazy(() => import('./components/ColosseumWorkspace'));

type TabId = 'p2p' | 'webview' | 'colosseum' | 'journal' | 'briefing' | 'chat' | 'ide' | 'ai' | 'music' | 'voice' | 'skills' | 'growth' | 'knowledge' | 'translation' | 'bridge' | 'mcp' | 'metrics' | 'settings' | 'manual' | 'openrouter' | 'orchestra' | 'swarm' | 'execution' | 'scheduler' | 'agent' | 'apps' | 'multiapp' | 'adversary' | 'webagent' | 'docextractor' | 'doccreator' | 'piceditor' | 'emailrep' | 'folderwatchers' | 'playbooks' | 'agents' | 'catalog' | 'editor';
type SettingsSection = 'governance' | 'models' | 'performance' | 'services' | 'terminal' | 'autonomy' | 'myprofile' | 'dugbee' | 'database';
type CategoryId = 'create' | 'build' | 'grow' | 'platform';
type CoeMode = CoePermissionMode;
type CoeBrainMode = 'inherit' | 'dedicated';

interface CoeBrainStateDetail {
  active: boolean;
  mode: CoeBrainMode;
  brainId: string;
  brainLabel: string;
  voiceLabel: string;
  unavailable: boolean;
  notice: string;
}

interface CoeTalkToListEntry {
  id: string;
  label: string;
  group: string;
  available: boolean;
  offline: boolean;
  cost_class: string;
}

interface CoeBrainConfigChangeDetail {
  mode?: CoeBrainMode;
  brainId?: string;
}

interface BeeResponse {
  response: string;
  source: string;
  intent?: string | null;
  confidence: number;
  template_id?: string | null;
  emoji?: string | null;
  navigate_to?: string | null;
}

interface DugBeeModelRecommendationCard {
  id: string;
  option_kind: 'local' | 'online' | string;
  category: string;
  title: string;
  model_id?: string | null;
  model_label: string;
  badge: string;
  fit: string;
  tool_status: string;
  rationale: string;
  primary_action: string;
  details: string[];
}

interface DugBeeModelRecommendationResponse {
  summary: string;
  hardware_summary: string;
  local_option?: DugBeeModelRecommendationCard | null;
  online_option?: DugBeeModelRecommendationCard | null;
  category_winners: DugBeeModelRecommendationCard[];
  guidance: string[];
}

interface FirstRunBootstrapStatus {
  completed: boolean;
  starter_required: boolean;
  notice: string;
  local_model_count?: number;
  hardware?: {
    ram_total_mb: number;
    cpu_cores: number;
    disk_free_gb: number;
    has_gpu: boolean;
    gpu_name?: string | null;
    vram_total_mb: number;
    vram_available_mb: number;
    hardware_note: string;
  };
  inventory?: {
    huggingface_cache_model_count: number;
    more_ai_hf_model_count: number;
    more_ai_managed_model_count: number;
    comfyui_checkpoint_count: number;
    lm_studio_folder_model_count: number;
    lm_studio_live_server_count: number;
    lm_studio_live_model_count: number;
    discovered_image_asset_count: number;
    scanned_paths: string[];
  };
  actions?: string[];
  warnings?: string[];
  starter_pack?: {
    next_action?: string;
  };
}

function buildDugBeeCapabilitySummaryFromBootstrap(
  status: FirstRunBootstrapStatus,
  models: ModelRecord[] = [],
): string {
  return buildDugBeeCapabilitySummary({
    hardware: status.hardware,
    localModelCount: status.local_model_count,
    models,
  }).summary;
}

function updateStartupWelcomeHardwareLine(
  model: CoeStartupWelcomeModel | null,
  hardwareSummary: string,
): CoeStartupWelcomeModel | null {
  if (!model?.firstTime || !hardwareSummary.trim()) return model;
  let replaced = false;
  const body = model.body.map((line) => {
    const lower = line.toLowerCase();
    if (
      lower.includes('checking this computer')
      || lower.includes('usable local chat model')
      || lower.includes('lightweight local ai')
      || lower.includes('gpu-ready local ai')
      || lower.includes('online/api ai')
      || lower.includes('small local ai path')
    ) {
      replaced = true;
      return hardwareSummary;
    }
    return line;
  });
  if (!replaced) {
    body.splice(Math.min(1, body.length), 0, hardwareSummary);
  }
  return {
    ...model,
    body,
    speechText: `${model.title} ${body.join(' ')}`,
  };
}

interface KeyStoreHealthStatus {
  available: boolean;
  status: string;
  degradedReason?: string | null;
}

type StartupPhaseId =
  | 'native_bridge'
  | 'webview_ready'
  | 'react_first_paint'
  | 'db_ready'
  | 'runtime_inventory'
  | 'first_run_bootstrap'
  | 'first_interactive';

type StartupPhaseStatus = 'pending' | 'running' | 'done' | 'error';

interface StartupPhase {
  id: StartupPhaseId;
  label: string;
  status: StartupPhaseStatus;
  detail: string;
  valueMs: number | null;
}

interface FrontendStartupReadyReport {
  appShellMounted: boolean;
  dugbeeMounted: boolean;
  talkToMounted: boolean;
  ttsStatus: string;
  ttsEngineLabel: string;
  activeTab: string;
  locationHref: string;
  locationOrigin: string;
  isDevUrl: boolean;
  reason: string;
  phaseSnapshot: StartupPhase[];
}

const STARTUP_PHASE_LABELS: Record<StartupPhaseId, string> = {
  native_bridge: 'Native command bridge',
  webview_ready: 'WebView ready',
  react_first_paint: 'First visible UI',
  db_ready: 'Database ready',
  runtime_inventory: 'Runtime inventory',
  first_run_bootstrap: 'First-run AI check',
  first_interactive: 'Interactive shell',
};

const createInitialStartupPhases = (): StartupPhase[] => (Object.entries(STARTUP_PHASE_LABELS) as Array<[StartupPhaseId, string]>)
  .map(([id, label]) => ({
    id,
    label,
    status: id === 'native_bridge' ? 'running' : 'pending',
    detail: id === 'native_bridge' ? 'Waiting for the first native command response.' : 'Queued',
    valueMs: null,
  }));

interface NavTab { id: TabId; label: string; sub: string; title: string; }
interface NavCategory { id: CategoryId; label: string; tabs: NavTab[]; }

const COE_MODE_LABELS: Record<CoeMode, string> = {
  ask: 'Ask',
  guide: 'Guide',
  draft: 'Draft',
  do: 'Do',
  play: 'Play',
};
const COE_OFF_COMMAND_NOTICE = 'COE is off. Turn COE On to use the screen-aware command bar.';
const COE_BRAIN_CONFIG_EVENT = 'coe:brain-config-changed';
const COE_TALK_TO_LIST_EVENT = 'coe:talk-to-list-changed';
const COE_TALK_TO_LIST_STORAGE_KEY = 'coe_talk_to_entries';
const COE_INHERIT_OPTION_VALUE = '__coe_inherit__';
const DUGBEE_BUILT_IN_COE_BRAIN_ID = 'dugbee_local';
const MORE_AI_SAFE_MODE_STORAGE_KEY = 'more_ai_safe_mode_enabled';

const COE_BRAIN_GROUP_LABELS: Record<string, string> = {
  dugbee: 'Built-in',
  local: 'Local',
  cli: 'Bridge',
  api: 'API',
  catalog: 'Catalog',
};

// Tabs where Brain, instance count, and Local Server are contextually relevant.
// On all other tabs these controls are hidden to reduce toolbar noise.
const MODEL_AWARE_TABS = new Set<TabId>([
  'chat', 'ide', 'orchestra', 'swarm', 'music', 'voice', 'growth', 'multiapp', 'skills', 'doccreator', 'piceditor',
]);

interface DugBeeNavigationTarget {
  tab: TabId;
  label: string;
  aliases: string[];
  settingsSection?: SettingsSection;
}

interface DugBeeLaunchTarget {
  label: string;
  aliases: string[];
  riskCategory: DugBeeLaunchRiskCategory;
  riskNote?: string;
  blockedReason?: string;
  allowBare?: boolean;
}

type DugBeeLaunchRiskCategory =
  | 'normal_app'
  | 'settings_page'
  | 'admin_tool'
  | 'shell'
  | 'remote_access_tool'
  | 'url'
  | 'unknown_executable';

type DugBeeDirectAction =
  | { kind: 'surface_answer'; message: string }
  | { kind: 'model_status'; message: string }
  | { kind: 'model_recommendation'; requirements: DugBeeModelIntentRequirements }
  | { kind: 'navigate'; tab: TabId; label: string; message: string; settingsSection?: SettingsSection }
  | { kind: 'launch_app'; label: string; targetText: string; riskCategory: DugBeeLaunchRiskCategory; riskNote?: string };

const DUGBEE_NAVIGATION_TARGETS: DugBeeNavigationTarget[] = [
  { tab: 'chat', label: 'Chat', aliases: ['chat', 'multi model chat', 'multi model ai', 'ask models'] },
  { tab: 'ide', label: 'Write Code', aliases: ['build', 'write code', 'ai ide', 'ide', 'code editor', 'developer workspace'] },
  { tab: 'skills', label: 'Build a Skill', aliases: ['build a skill', 'skill builder', 'build skill'] },
  { tab: 'orchestra', label: 'Orchestra', aliases: ['orchestra', 'orchestrate', 'sequential roles', 'sequential agents'] },
  { tab: 'swarm', label: 'Swarm Mode', aliases: ['swarm', 'swarm mode', 'parallel agents', 'create swarm'] },
  { tab: 'scheduler', label: 'Scheduler', aliases: ['scheduler', 'calendar', 'cron', 'scheduled workflows'] },
  { tab: 'multiapp', label: 'Multi-App', aliases: ['multi app', 'multi-app', 'pipeline engine', 'external app pipeline'] },
  { tab: 'folderwatchers', label: 'Folder Watchers', aliases: ['folder watchers', 'folder watcher', 'automated drops', 'watch folder'] },
  { tab: 'playbooks', label: 'Playbooks', aliases: ['playbooks', 'playbook', 'yaml smart contracts'] },
  { tab: 'music', label: 'Music Studio', aliases: ['music', 'music studio', 'generate music', 'song maker', 'make music'] },
  { tab: 'voice', label: 'Voice Studio', aliases: ['voice', 'voice studio', 'tts', 'clone voice', 'text to speech'] },
  { tab: 'editor', label: 'Video Editor', aliases: ['video editor', 'video', 'session polish'] },
  { tab: 'piceditor', label: 'Picture Editor', aliases: ['picture editor', 'image editor', 'photo editor', 'picture', 'images'] },
  { tab: 'doccreator', label: 'Doc Creator', aliases: ['doc creator', 'document creator', 'documents and diagrams', 'make a document'] },
  { tab: 'docextractor', label: 'Doc Extractor', aliases: ['doc extractor', 'document extractor', 'folder to excel', 'pdf to excel'] },
  { tab: 'colosseum', label: 'AI Colosseum', aliases: ['ai colosseum', 'colosseum', 'arena', 'games', 'calibration games'] },
  { tab: 'webview', label: 'AI WebView', aliases: ['ai webview', 'webview', 'browser', 'ai browser', 'web page'] },
  { tab: 'p2p', label: 'Collaborate', aliases: ['collaborate', 'p2p', 'peer to peer', 'shared session'] },
  { tab: 'agents', label: 'Agents LLM/API', aliases: ['agents llm api', 'connect ai', 'api keys', 'model connections', 'providers'] },
  { tab: 'catalog', label: 'Catalog', aliases: ['catalog', 'model catalog', 'model index', 'browse models', 'route catalog'] },
  { tab: 'openrouter', label: 'OpenRouter Catalog', aliases: ['openrouter', 'open router', 'openrouter catalog', 'browse openrouter'] },
  { tab: 'settings', label: 'Local LLM Settings', aliases: ['local llm settings', 'local model settings', 'models settings', 'model settings'], settingsSection: 'models' },
  { tab: 'settings', label: 'Services Settings', aliases: ['services settings', 'service settings', 'local services'], settingsSection: 'services' },
  { tab: 'settings', label: 'DugBee Settings', aliases: ['dugbee settings', 'assistant settings', 'voice assistant settings'], settingsSection: 'dugbee' },
  { tab: 'settings', label: 'Terminal Settings', aliases: ['terminal settings', 'shell settings'], settingsSection: 'terminal' },
  { tab: 'settings', label: 'Governance Settings', aliases: ['governance settings', 'policy settings', 'guardrails'], settingsSection: 'governance' },
  { tab: 'settings', label: 'Settings', aliases: ['settings', 'configuration', 'preferences'] },
  { tab: 'manual', label: 'Manual', aliases: ['manual', 'help', 'user guide', 'docs', 'documentation'] },
  { tab: 'emailrep', label: 'Email Reputation', aliases: ['email reputation', 'dmarc', 'spf', 'dkim'] },
  { tab: 'apps', label: 'External Apps', aliases: ['external apps', 'app registry', 'desktop apps'] },
  { tab: 'mcp', label: 'MCP Servers', aliases: ['mcp', 'mcp servers', 'model context protocol', 'tool servers'] },
  { tab: 'bridge', label: 'Bridge Agent', aliases: ['bridge agent', 'distributed compute', 'peer compute'] },
  { tab: 'metrics', label: 'Usage and Cost', aliases: ['usage and cost', 'metrics', 'usage', 'cost'] },
];

const DUGBEE_LAUNCH_TARGETS: DugBeeLaunchTarget[] = [
  { label: 'Task Manager', aliases: ['task manager', 'windows task manager', 'taskmgr', 'process manager'], riskCategory: 'admin_tool', riskNote: 'Task Manager can inspect and end processes after it opens.', allowBare: true },
  { label: 'Task Scheduler', aliases: ['task scheduler', 'windows task scheduler', 'task schedular', 'windows task schedular', 'scheduled tasks'], riskCategory: 'admin_tool', blockedReason: 'Opening Windows management consoles through DugBee is disabled for antivirus and enterprise EDR safety.', allowBare: true },
  { label: 'Event Viewer', aliases: ['event viewer', 'windows event viewer'], riskCategory: 'admin_tool', blockedReason: 'Opening Windows management consoles through DugBee is disabled for antivirus and enterprise EDR safety.', allowBare: true },
  { label: 'Services', aliases: ['services', 'windows services'], riskCategory: 'admin_tool', blockedReason: 'Opening Windows management consoles through DugBee is disabled for antivirus and enterprise EDR safety.', allowBare: true },
  { label: 'Device Manager', aliases: ['device manager'], riskCategory: 'admin_tool', blockedReason: 'Opening Windows management consoles through DugBee is disabled for antivirus and enterprise EDR safety.', allowBare: true },
  { label: 'Disk Management', aliases: ['disk management'], riskCategory: 'admin_tool', blockedReason: 'Opening Windows management consoles through DugBee is disabled for antivirus and enterprise EDR safety.', riskNote: 'Disk Management can change drives and partitions after it opens.', allowBare: true },
  { label: 'Registry Editor', aliases: ['registry editor', 'regedit', 'registry'], riskCategory: 'admin_tool', blockedReason: 'Opening Registry Editor through DugBee is disabled for antivirus and enterprise EDR safety.', riskNote: 'Registry Editor is a high-risk Windows management tool.', allowBare: true },
  { label: 'Computer Management', aliases: ['computer management'], riskCategory: 'admin_tool', blockedReason: 'Opening Windows management consoles through DugBee is disabled for antivirus and enterprise EDR safety.', allowBare: true },
  { label: 'Control Panel', aliases: ['control panel'], riskCategory: 'settings_page', allowBare: true },
  { label: 'Windows Settings', aliases: ['windows settings', 'system settings', 'settings app', 'settings'], riskCategory: 'settings_page' },
  { label: 'Network Connections', aliases: ['network connections', 'adapter settings', 'network adapters'], riskCategory: 'settings_page' },
  { label: 'Printers', aliases: ['printers', 'printers and scanners'], riskCategory: 'settings_page' },
  { label: 'PowerShell', aliases: ['powershell', 'windows powershell'], riskCategory: 'shell', blockedReason: 'Opening command shells through DugBee is disabled for antivirus and enterprise EDR safety.' },
  { label: 'Command Prompt', aliases: ['command prompt', 'cmd'], riskCategory: 'shell', blockedReason: 'Opening command shells through DugBee is disabled for antivirus and enterprise EDR safety.' },
  { label: 'Remote Desktop', aliases: ['remote desktop', 'rdp', 'mstsc'], riskCategory: 'remote_access_tool', blockedReason: 'Opening Remote Desktop through DugBee is disabled for antivirus and enterprise EDR safety.' },
  { label: 'Resource Monitor', aliases: ['resource monitor', 'resmon'], riskCategory: 'admin_tool', riskNote: 'Resource Monitor exposes process and network diagnostics.', allowBare: true },
  { label: 'Performance Monitor', aliases: ['performance monitor', 'perfmon'], riskCategory: 'admin_tool', riskNote: 'Performance Monitor opens Windows diagnostics.', allowBare: true },
  { label: 'Windows Security', aliases: ['windows security', 'defender', 'microsoft defender'], riskCategory: 'settings_page' },
  { label: 'Windows Calendar', aliases: ['calendar', 'windows calendar', 'microsoft calendar'], riskCategory: 'normal_app' },
  { label: 'Photos', aliases: ['photos', 'microsoft photos', 'windows photos', 'photo viewer'], riskCategory: 'normal_app' },
  { label: 'Pictures Folder', aliases: ['pictures', 'my pictures', 'picture folder', 'pictures folder', 'windows pictures', 'gallery', 'windows gallery', 'photo gallery', 'photos gallery', 'gallery folder'], riskCategory: 'normal_app' },
  { label: 'Microsoft Store', aliases: ['store', 'microsoft store'], riskCategory: 'normal_app' },
  { label: 'File Explorer', aliases: ['file explorer', 'explorer', 'windows explorer', 'files'], riskCategory: 'normal_app' },
  { label: 'Clock', aliases: ['clock', 'alarms', 'alarm'], riskCategory: 'normal_app' },
  { label: 'Movies & TV', aliases: ['movies and tv', 'movies & tv', 'movies tv'], riskCategory: 'normal_app' },
  { label: 'Chrome', aliases: ['chrome', 'google chrome'], riskCategory: 'normal_app' },
  { label: 'Edge', aliases: ['edge', 'microsoft edge'], riskCategory: 'normal_app' },
  { label: 'Outlook', aliases: ['outlook', 'microsoft outlook'], riskCategory: 'normal_app' },
  { label: 'Word', aliases: ['word', 'microsoft word'], riskCategory: 'normal_app' },
  { label: 'Excel', aliases: ['excel', 'microsoft excel'], riskCategory: 'normal_app' },
  { label: 'PowerPoint', aliases: ['powerpoint', 'microsoft powerpoint', 'power point'], riskCategory: 'normal_app' },
  { label: 'Clipchamp', aliases: ['clipchamp', 'microsoft clipchamp', 'clickchamp', 'microsoft clickchamp'], riskCategory: 'normal_app' },
  { label: 'Microsoft Copilot', aliases: ['copilot', 'microsoft copilot'], riskCategory: 'url' },
  { label: 'VS Code', aliases: ['vs code', 'visual studio code', 'vscode'], riskCategory: 'normal_app' },
  { label: 'Notepad', aliases: ['notepad'], riskCategory: 'normal_app' },
  { label: 'Calculator', aliases: ['calculator', 'calc'], riskCategory: 'normal_app' },
  { label: 'Paint', aliases: ['paint', 'microsoft paint', 'ms paint'], riskCategory: 'normal_app' },
];

function parseDugBeeActionTarget(text: string): { target: string; hasActionPrefix: boolean } {
  const normalized = normalizeDugBeeText(stripDugBeeAddressFromText(text));
  const withoutPrefix = normalized.replace(
    /^(?:please\s+)?(?:(?:take|bring|send)\s+me\s+to|go\s+to|open|launch|start|run|switch\s+to|navigate\s+to|show\s+me|show|pull\s+up|jump\s+to)\s+/,
    '',
  ).trim();
  return {
    target: withoutPrefix.replace(/^the\s+/, '').trim(),
    hasActionPrefix: withoutPrefix !== normalized,
  };
}

function targetMatchesAlias(target: string, aliases: string[]): boolean {
  return aliases.some((alias) => {
    const normalizedAlias = normalizeDugBeeText(alias);
    return target === normalizedAlias || target.includes(normalizedAlias);
  });
}

function hasDugBeeLaunchVerb(text: string): boolean {
  let normalized = normalizeDugBeeText(stripDugBeeAddressFromText(text));
  normalized = normalized.replace(/^(?:hey|ok|okay)\s+/, '').trim();
  normalized = normalized.replace(/^please\s+/, '').trim();
  return /^(?:open|launch|start|run|pull up)\b/.test(normalized);
}

function resolveDugBeeNavigationCommand(text: string): DugBeeDirectAction | null {
  const parsed = parseDugBeeActionTarget(text);
  if (!parsed.hasActionPrefix || !parsed.target) return null;
  const target = DUGBEE_NAVIGATION_TARGETS.find(candidate => targetMatchesAlias(parsed.target, candidate.aliases));
  if (!target) return null;
  return {
    kind: 'navigate',
    tab: target.tab,
    label: target.label,
    settingsSection: target.settingsSection,
    message: target.settingsSection
      ? `Opening Settings to ${target.label}.`
      : `Opening ${target.label}.`,
  };
}

function resolveDugBeeLaunchCommand(text: string): DugBeeDirectAction | null {
  const parsed = parseDugBeeActionTarget(text);
  if (!parsed.target) return null;
  const target = DUGBEE_LAUNCH_TARGETS.find(candidate => targetMatchesAlias(parsed.target, candidate.aliases));
  if (!target) return null;
  const exactAlias = target.aliases.some(alias => parsed.target === normalizeDugBeeText(alias));
  if (!hasDugBeeLaunchVerb(text) && !(target.allowBare && exactAlias)) return null;
  if (target.blockedReason) {
    return {
      kind: 'surface_answer',
      message: `${target.blockedReason} Open ${target.label} yourself from Windows if you really need it.`,
    };
  }
  return {
    kind: 'launch_app',
    label: target.label,
    targetText: target.label,
    riskCategory: target.riskCategory,
    riskNote: target.riskNote,
  };
}

function formatDugBeeLaunchLabel(target: string): string {
  return target
    .split(' ')
    .filter(Boolean)
    .map(word => word.length <= 3 ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

function resolveDugBeeInstalledAppLaunchCommand(text: string): DugBeeDirectAction | null {
  if (!hasDugBeeLaunchVerb(text)) return null;
  const parsed = parseDugBeeActionTarget(text);
  const target = parsed.target;
  if (!target || target.length < 2) return null;
  if (/^(?:on|this|that|current)\b/.test(target)) return null;
  if (/\b(?:can|should|would|could|best|model|system)\b/.test(target)) return null;
  if (DUGBEE_NAVIGATION_TARGETS.some(candidate => targetMatchesAlias(target, candidate.aliases))) return null;

  return {
    kind: 'launch_app',
    label: formatDugBeeLaunchLabel(target),
    targetText: target,
    riskCategory: 'unknown_executable',
  };
}

function formatDugBeeLaunchRiskCategory(category: DugBeeLaunchRiskCategory): string {
  switch (category) {
    case 'normal_app': return 'normal app';
    case 'settings_page': return 'settings page';
    case 'admin_tool': return 'admin tool';
    case 'shell': return 'shell';
    case 'remote_access_tool': return 'remote-access tool';
    case 'url': return 'URL';
    case 'unknown_executable': return 'unknown executable';
    default: return 'external app';
  }
}

function requiresDugBeeLaunchConfirmation(category: DugBeeLaunchRiskCategory): boolean {
  return category === 'admin_tool'
    || category === 'shell'
    || category === 'remote_access_tool'
    || category === 'unknown_executable';
}

function isMoreAiSafeModeEnabled(): boolean {
  try {
    return localStorage.getItem(MORE_AI_SAFE_MODE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function formatDugBeeActions(context: CoeSurfaceContext, limit = 5): string {
  const actions = context.availableActions.slice(0, limit);
  if (actions.length === 0) return 'No screen-specific actions are registered for this surface yet.';
  return actions.map(action => `${action.label}: ${action.description}`).join(' ');
}

function findMentionedSurfaceAction(context: CoeSurfaceContext, text: string): CoeSurfaceAction | null {
  const normalized = normalizeDugBeeText(text);
  return context.availableActions.find((action) => {
    const phrases = [action.label, ...(action.humanAliases ?? [])];
    return phrases.some((phrase) => {
      const alias = normalizeDugBeeText(phrase);
      return alias && (normalized.includes(alias) || alias.split(' ').every(part => normalized.includes(part)));
    });
  }) ?? null;
}

function resolveDugBeeSurfaceQuestion(text: string, activeTab: TabId): DugBeeDirectAction | null {
  const normalized = normalizeDugBeeText(text);
  const asksSurfaceQuestion =
    /\b(?:what page|which page|where am i|what am i looking at|what are we looking at|what can i do here|explain this|explain the screen|show me this screen|show me this page|current screen|current page|next step|what should i do next|why is|disabled|greyed out|grayed out|what does|button)\b/.test(normalized);
  if (!asksSurfaceQuestion) return null;

  const context = getCoeSurfaceContextSync(activeTab, activeTab);
  const action = findMentionedSurfaceAction(context, text);
  if (action) {
    return {
      kind: 'surface_answer',
      message: `${action.label}: ${action.description}. Safety mode: ${action.safety}; COE mode: ${action.mode}.`,
    };
  }

  if (/\b(?:disabled|greyed out|grayed out|cant click|cannot click|why is)\b/.test(normalized)) {
    return {
      kind: 'surface_answer',
      message: `You are on ${context.surfaceLabel}. I can see the registered controls, but this screen context does not expose live disabled-state reasons yet. Usually a disabled control needs a selected model, project, file, input, service, or confirmation first. Tell me the button label and I can narrow it down from the registered actions.`,
    };
  }

  if (/\b(?:next step|what should i do next|what can i do here)\b/.test(normalized)) {
    return {
      kind: 'surface_answer',
      message: `You are on ${context.surfaceLabel}. Useful actions here: ${formatDugBeeActions(context, 6)}`,
    };
  }

  return {
    kind: 'surface_answer',
    message: `You are on ${context.surfaceLabel}. ${context.surfaceDescription} ${formatDugBeeActions(context, 5)}`,
  };
}

function normalizeDugBeeModelIntentText(text: string): string {
  let normalized = normalizeDugBeeText(stripDugBeeAddressFromText(text));
  const replacements: Array<[RegExp, string]> = [
    [/\b(?:queen|quinn|q win|queue win|cue win|queue in|cue in|kwen)\b/g, 'qwen'],
    [/\b(?:oh llama|o llama|oh lama|o lama|olama|ollama)\b/g, 'ollama'],
    [/\b(?:cloud|clawed|claud|clod)\b/g, 'claude'],
    [/\b(?:deep seek|deep seat|deep sick|deep six)\b/g, 'deepseek'],
    [/\b(?:hugging face|huggin face|hug and face)\b/g, 'huggingface'],
    [/\b(?:l m studio|lmstudio|elm studio)\b/g, 'lm studio'],
    [/\b(?:open router|open route|openrouter)\b/g, 'openrouter'],
    [/\b(?:chat gpt|chat gp t|g p t)\b/g, 'gpt'],
  ];
  for (const [pattern, replacement] of replacements) {
    normalized = normalized.replace(pattern, replacement);
  }
  return normalized.replace(/\s+/g, ' ').trim();
}

function resolveDugBeeModelRecommendationQuestion(text: string): DugBeeDirectAction | null {
  const requirements = resolveDugBeeModelIntentRequirements(text);
  const normalized = normalizeDugBeeModelIntentText(text);
  const legacyOutcome = /\b(?:best agent for my computer|best ai for my computer|best local llm|best llm for my system)\b/.test(normalized);
  if (!requirements.isModelSelectionRequest && !legacyOutcome) return null;
  return { kind: 'model_recommendation', requirements };
}

function resolveDugBeeModelQuestion(
  text: string,
  coeBrainState: CoeBrainStateDetail,
  coeTalkToEntries: CoeTalkToListEntry[],
): DugBeeDirectAction | null {
  const normalized = normalizeDugBeeText(text);
  if (!/\b(?:what model|which model|current model|what brain|which brain|current brain|who am i talking to|what voice|which voice|current voice|current speaker)\b/.test(normalized)) {
    return null;
  }
  const availableCount = coeTalkToEntries.filter(entry => entry.available).length;
  const modeText = coeBrainState.mode === 'inherit'
    ? 'COE is following the current Talk To model'
    : 'COE is using a dedicated brain';
  const availabilityText = coeBrainState.unavailable ? ' It is currently marked unavailable.' : '';
  const catalogText = availableCount > 0 ? ` I can see ${availableCount} available Talk To entries cached for the selector.` : '';
  return {
    kind: 'model_status',
    message: `${modeText}: ${coeBrainState.brainLabel}. DugBee voice target: ${coeBrainState.voiceLabel}.${availabilityText}${catalogText} For cheapest, best coding, or capability sorting, open Catalog.`,
  };
}

// NAV_CATS is built inside AppInner so it reacts to language changes via t()

function getCatForTab(tab: TabId, navCats: NavCategory[]): CategoryId | null {
  for (const cat of navCats) {
    if (cat.tabs.some(tc => tc.id === tab)) return cat.id;
  }
  return null;
}

const PORT_LABELS: Record<number, string> = {
  7861:  'Music Engine',
  11434: 'Ollama AI',
};
const portLabel = (port: number) => PORT_LABELS[port] ?? `Port ${port}`;

function readInitialActiveTab(): TabId {
  try {
    return (localStorage.getItem('app_active_tab') as TabId | null) ?? 'chat';
  } catch {
    return 'chat';
  }
}

function readAppStorage(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeAppStorage(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

function readCoeTalkToEntries(): CoeTalkToListEntry[] {
  const raw = readAppStorage(COE_TALK_TO_LIST_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is Partial<CoeTalkToListEntry> & { id: string; label: string } =>
        typeof entry?.id === 'string' && typeof entry?.label === 'string',
      )
      .map(entry => ({
        id: entry.id,
        label: entry.label,
        group: typeof entry.group === 'string' ? entry.group : 'api',
        available: entry.available !== false,
        offline: entry.offline === true,
        cost_class: typeof entry.cost_class === 'string' ? entry.cost_class : 'metered',
      }));
  } catch {
    return [];
  }
}

function isDugBeeBuiltInCoeBrain(brainId: string | null | undefined): boolean {
  return (brainId ?? '').toLowerCase() === DUGBEE_BUILT_IN_COE_BRAIN_ID;
}

function formatCoeBrainOptionLabel(entry: CoeTalkToListEntry): string {
  const group = COE_BRAIN_GROUP_LABELS[entry.group] ?? entry.group;
  const suffix = entry.available ? '' : ' (unavailable)';
  return `${group}: ${entry.label}${suffix}`;
}

function buildCoeReadyNotice(coeBrainState: CoeBrainStateDetail): string {
  const prefix = coeBrainState.mode === 'inherit' ? 'COE follows Talk To' : 'Dedicated COE Brain ready';
  return `${prefix}: ${coeBrainState.brainLabel}.`;
}

function AppInner() {
  const { uiContext, setUIContext } = useUIContext();
  const { t, lang, setLang, LANGUAGES } = useTranslation();
  const cycleLang = () => {
    const idx = LANGUAGES.findIndex(l => l.code === lang);
    const next = LANGUAGES[(idx + 1) % LANGUAGES.length];
    setLang(next.code);
  };

  const NAV_CATS: NavCategory[] = useMemo(() => [
    {
      id: 'create', label: t('app.cat.create', 'Create'),
      tabs: [
        { id: 'music',        label: t('app.tab.music', 'Music'),              sub: t('app.tab.musicSub', 'Music Studio'),            title: t('app.tab.musicTitle', 'Generate AI music and audio using local or cloud models') },
        { id: 'voice',        label: t('app.tab.voice', 'Voice'),              sub: t('app.tab.voiceSub', 'Voice Studio'),            title: t('app.tab.voiceTitle', 'Clone voices, generate speech, and manage voice profiles') },
        { id: 'editor',       label: t('app.tab.editor', 'Video Editor'),      sub: t('app.tab.editorSub', 'Session Polish'),         title: t('app.tab.editorTitle', 'AI-assisted video editor for polishing and publishing recorded sessions') },
        { id: 'piceditor',    label: t('app.tab.piceditor', 'Picture Editor'), sub: t('app.tab.piceditorSub', 'Image Studio'),        title: t('app.tab.piceditorTitle', 'Simple image editor: crop, text, adjustments, resize, and platform presets') },
        { id: 'growth',       label: t('app.tab.growth', 'Grow Content'),      sub: t('app.tab.growthSub', 'Growth Engine'),          title: t('app.tab.growthTitle', 'SEO pipelines, content repurposing, quality scoring, distribution packages') },
        { id: 'doccreator',   label: t('app.tab.doccreator', 'Doc Creator'),   sub: t('app.tab.doccreatorSub', 'Documents & Diagrams'), title: t('app.tab.doccreatorTitle', 'AI-driven document and schematic creator with multi-profile PIN protection') },
        { id: 'docextractor', label: t('app.tab.docextractor', 'Doc Extractor'), sub: t('app.tab.docextractorSub', 'Folder → Excel'), title: t('app.tab.docextractorTitle', 'Extract structured data from documents into Excel spreadsheets') },
      ],
    },
    {
      id: 'build', label: t('app.cat.build', 'Build'),
      tabs: [
{ id: 'ide',        label: t('app.tab.ide', 'Write Code'),       sub: t('app.tab.ideSub', 'AI IDE'),                    title: t('app.tab.ideTitle', 'AI-assisted code editor with file explorer, terminal, and multi-model coding assistant') },
        { id: 'skills',     label: t('app.tab.skills', 'Build a Skill'), sub: t('app.tab.skillsSub', 'Skill Builder'),          title: t('app.tab.skillsTitle', 'Build, validate, compile, and run reusable AI Skill programs') },
{ id: 'orchestra',  label: t('app.tab.orchestra', 'Orchestra'),  sub: t('app.tab.orchestraSub', 'Sequential Roles'),   title: t('app.tab.orchestraTitle', 'Four specialised agents - Researcher, Writer, Critic, Publisher - run sequentially, each building on the last') },
        { id: 'swarm',      label: t('app.tab.swarm', 'Swarm Mode'),     sub: t('app.tab.swarmSub', '20+ Parallel'),           title: t('app.tab.swarmTitle', 'Decompose a goal into parallel agent branches; Conductor merges; Verifier scores') },
        { id: 'scheduler',  label: t('app.tab.scheduler', 'Scheduler'),  sub: t('app.tab.schedulerSub', 'Calendar & Cron'),   title: t('app.tab.schedulerTitle', 'Schedule workflows on a recurring cron expression with approval gates and circuit breakers') },
        { id: 'multiapp',   label: t('app.tab.multiapp', 'Multi-App'),   sub: t('app.tab.multiappSub', 'Pipeline Engine'),    title: t('app.tab.multiappTitle', 'Chain internal workers and external apps into governed, hashed workflows') },
        { id: 'folderwatchers', label: t('app.tab.folderwatchers', 'Folder Watchers'), sub: t('app.tab.folderwatchersSub', 'Automated Drops'), title: t('app.tab.folderwatchersTitle', 'Automated pipelines from local file system drops') },
        { id: 'playbooks',     label: t('app.tab.playbooks', 'Playbooks'),       sub: t('app.tab.playbooksSub', 'YAML Smart Contracts'), title: t('app.tab.playbooksTitle', 'Self-optimizing YAML playbooks - compile, analyze, and auto-parallelize execution plans') },
      ],
    },
    // GROW category hidden — see _archive/Hidden Future Workspaces.md to restore
    {
      id: 'platform', label: t('app.cat.platform', 'Platform'),
      tabs: [
        { id: 'agents',   label: t('app.tab.agents', 'Agents LLM/API'), sub: t('app.tab.agentsSub', 'Connections'),  title: t('app.tab.agentsTitle', 'Configure AI model connections, MCP tools, bridge nodes, and external apps') },
        { id: 'catalog',  label: t('app.tab.catalog', 'Catalog'),       sub: t('app.tab.catalogSub', 'Model Index'), title: t('app.tab.catalogTitle', 'Unified curated catalog of all supported API models with pricing and capabilities') },
        { id: 'settings', label: t('app.tab.settings', 'Settings'),     sub: '',                                     title: t('app.tab.settingsTitle', 'Manage API keys, local models, services, and application preferences') },
        { id: 'emailrep', label: t('app.tab.emailrep', 'Email Reputation'), sub: t('app.tab.emailrepSub', 'DMARC Monitor'), title: t('app.tab.emailrepTitle', 'Local-first DMARC monitoring, domain reputation scoring, and email authentication analysis') },
        { id: 'manual',   label: t('app.tab.manual', 'Manual'),         sub: '',                                     title: t('app.tab.manualTitle', 'User manual and documentation') },
      ],
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t]);
  const { guidedMode, setGuidedMode } = useGuidedMode();
  const [activeRole, setActiveRole] = useState<RoleId>(() => {
    try { return (localStorage.getItem('more_ai_role') as RoleId) ?? 'everything'; } catch { return 'everything'; }
  });

  const [gpuVram, setGpuVram] = useState<{ name: string; dedicated_mb: number; source: string }[] | null>(null);

  // Optimization badge count: setter is passed to OptimizationNotificationPanel so
  // the panel can signal pending optimizations. The value itself is not yet rendered
  // in this component (reserved for a future badge indicator in the nav).
  const [, setOptimizationBadgeCount] = useState(0);
  const [goalScreenOpen, setGoalScreenOpen] = useState<boolean>(() => {
    try {
      const hasRole = localStorage.getItem('more_ai_role') !== null;
      const dismissed = localStorage.getItem('more_ai_goal_screen_dismissed') === 'true';
      return !hasRole && !dismissed;
    } catch { return true; }
  });
  const [activeTab, setActiveTab] = useState<TabId>(readInitialActiveTab);
  // Tracks tabs visited during this renderer session so heavy workspaces stay
  // mounted after first use without forcing every old tab to load on restart.
  const [mountedTabs, setMountedTabs] = useState<Set<TabId>>(() => new Set([readInitialActiveTab()]));
  const [aiSubTab, setAiSubTab] = useState<'registry' | 'performance'>(
    () => (localStorage.getItem('app_ai_sub_tab') as 'registry' | 'performance' | null) ?? 'registry'
  );
  const [expandedCat, setExpandedCat] = useState<CategoryId | null>(
    () => localStorage.getItem('app_expanded_cat') as CategoryId | null
  );
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    () => (localStorage.getItem('app_settings_section') as SettingsSection | null) ?? 'governance'
  );
  const [aboutOpen, setAboutOpen] = useState(false);
  const [brainOpen, setBrainOpen] = useState(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [cameraStatus, setCameraStatus] = useState('');
  // ── Global COE (Cognitive Operating Environment) toggle ──
  // Stored in localStorage so IdeWorkspace + any future consumer can read it.
  // A storage event broadcasts the change to all components on change.
  const [coeActive, setCoeActiveRaw] = useState<boolean>(() => {
    try { return readCoeStartupActiveState(readAppStorage, writeAppStorage); } catch { return true; }
  });
  const [coeInfoOpen, setCoeInfoOpen] = useState(false);
  const [coeMode, setCoeMode] = useState<CoeMode>(() => {
    try {
      const saved = localStorage.getItem('coe_permission_mode') as CoeMode | null;
      return saved && saved in COE_MODE_LABELS ? saved : 'ask';
    } catch { return 'ask'; }
  });
  const [coeCommandText, setCoeCommandText] = useState('');
  const [coeCommandNotice, setCoeCommandNotice] = useState('');
  const [dugBeeModelRecommendation, setDugBeeModelRecommendation] =
    useState<DugBeeModelRecommendationResponse | null>(null);
  const [firstRunBootstrapNotice, setFirstRunBootstrapNotice] = useState('');
  const [firstRunBootstrapStatus, setFirstRunBootstrapStatus] = useState<FirstRunBootstrapStatus | null>(null);
  const [keyStoreHealth, setKeyStoreHealth] = useState<KeyStoreHealthStatus | null>(null);
  const [keyStoreHealthDismissed, setKeyStoreHealthDismissed] = useState(false);
  const startupStartedAtRef = useRef(performanceNow());
  const startupPhaseStartedAtRef = useRef<Partial<Record<StartupPhaseId, number>>>({
    native_bridge: startupStartedAtRef.current,
  });
  const frontendReadyReportedRef = useRef(false);
  const coeActivationEffectSeenRef = useRef(false);
  const [startupPhases, setStartupPhases] = useState<StartupPhase[]>(createInitialStartupPhases);
  const [startupShellDismissed, setStartupShellDismissed] = useState(false);
  const [coeLatencyMetrics, setCoeLatencyMetrics] = useState<CoeLatencyMetric[]>([]);
  const [coeFastPathNotice, setCoeFastPathNotice] = useState<CoeFastPathDecision | null>(null);
  const [coeLocalModelStarting, setCoeLocalModelStarting] = useState<CoeLocalModelStartingDetail | null>(null);
  const [lastCoeAuditEntry, setLastCoeAuditEntry] = useState<CoePermissionAuditEntry | null>(null);
  const [coeHistoryOpen, setCoeHistoryOpen] = useState(false);
  const [coeHistoryLoading, setCoeHistoryLoading] = useState(false);
  const [coeHistoryError, setCoeHistoryError] = useState('');
  const [coeSessionTurns, setCoeSessionTurns] = useState<CoeSessionTurn[]>([]);
  const [coeProjectMemoryApproved, setCoeProjectMemoryApproved] = useState<boolean>(() => {
    try { return localStorage.getItem(COE_PROJECT_MEMORY_APPROVAL_KEY) === 'true'; } catch { return false; }
  });
  const [coeSpeakReplies, setCoeSpeakReplies] = useState<boolean>(() => {
    try { return localStorage.getItem('coe_speak_replies') !== 'false'; } catch { return true; }
  });
  const [coeTalkToEntries, setCoeTalkToEntries] = useState<CoeTalkToListEntry[]>(readCoeTalkToEntries);
  const [coeBrainState, setCoeBrainState] = useState<CoeBrainStateDetail>(() => {
    let brainLabel = COE_STARTUP_RECEPTION_BRAIN_LABEL;
    let notice = '';
    let brainId = COE_STARTUP_RECEPTION_BRAIN_ID;
    let mode: CoeBrainMode = 'dedicated';
    try {
      mode = readCoeStartupBrainMode(readAppStorage, writeAppStorage);
      brainId = readCoeStartupBrainId(readAppStorage, writeAppStorage);
      brainLabel = localStorage.getItem('coe_brain_effective_label') || (brainId === COE_STARTUP_RECEPTION_BRAIN_ID ? COE_STARTUP_RECEPTION_BRAIN_LABEL : brainLabel);
      notice = localStorage.getItem('coe_brain_notice') || '';
    } catch {}
    return {
      active: true,
      mode,
      brainId,
      brainLabel,
      voiceLabel: 'DugBee Voice: active',
      unavailable: false,
      notice,
    };
  });
  const [coeStartupWelcome, setCoeStartupWelcome] = useState<CoeStartupWelcomeModel | null>(null);
  const coeCommandInputRef = useRef<HTMLTextAreaElement>(null);

  const coeSurface = UI_MAP[activeTab] ?? UI_MAP.chat;
  const coeContextLabel = `${coeSurface.label}${coeSurface.subtitle ? ` / ${coeSurface.subtitle}` : ''}`;
  const coeVoiceLabel = coeBrainState.voiceLabel || 'DugBee Voice: active';
  const coeModeDescription = COE_PERMISSION_MODE_SEMANTICS[coeMode].shortDescription;
  const coeContinuitySummary = useMemo(
    () => buildCoeSessionContinuitySummary(coeSessionTurns),
    [coeSessionTurns],
  );
  const coeLatencySummary = useMemo(() => {
    const latestByName = new Map<CoeLatencyMetric['name'], CoeLatencyMetric>();
    for (const metric of coeLatencyMetrics) {
      if (!latestByName.has(metric.name)) latestByName.set(metric.name, metric);
    }
    const parts = [
      latestByName.has('time_to_first_text') ? `Text ${latestByName.get('time_to_first_text')!.valueMs}ms` : null,
      latestByName.has('time_to_first_audio') ? `Audio ${latestByName.get('time_to_first_audio')!.valueMs}ms` : null,
      latestByName.has('total_latency') ? `Total ${latestByName.get('total_latency')!.valueMs}ms` : null,
      latestByName.has('model_startup') ? `Start ${latestByName.get('model_startup')!.valueMs}ms` : null,
    ].filter((part): part is string => Boolean(part));
    return parts.join(' | ');
  }, [coeLatencyMetrics]);
  const coeNoticeRowActive = Boolean(
    coeCommandNotice ||
    (!coeCommandNotice && coeFastPathNotice) ||
    coeLocalModelStarting ||
    coeLatencySummary ||
    (!coeCommandNotice && lastCoeAuditEntry),
  );
  const coeBrainOptions = useMemo(() => {
    const byId = new Map<string, CoeTalkToListEntry>();
    for (const entry of coeTalkToEntries) byId.set(entry.id, entry);
    if (coeBrainState.brainId && coeBrainState.brainLabel && !byId.has(coeBrainState.brainId)) {
      byId.set(coeBrainState.brainId, {
        id: coeBrainState.brainId,
        label: coeBrainState.brainLabel,
        group: isDugBeeBuiltInCoeBrain(coeBrainState.brainId) ? 'dugbee' : coeBrainState.brainId === COE_STARTUP_RECEPTION_BRAIN_ID ? 'local' : 'api',
        available: !coeBrainState.unavailable,
        offline: false,
        cost_class: isDugBeeBuiltInCoeBrain(coeBrainState.brainId) ? 'free' : 'metered',
      });
    }
    if (!byId.has(COE_STARTUP_RECEPTION_BRAIN_ID)) {
      byId.set(COE_STARTUP_RECEPTION_BRAIN_ID, {
        id: COE_STARTUP_RECEPTION_BRAIN_ID,
        label: COE_STARTUP_RECEPTION_BRAIN_LABEL,
        group: 'local',
        available: true,
        offline: false,
        cost_class: 'free',
      });
    }
    return [...byId.values()];
  }, [coeBrainState.brainId, coeBrainState.brainLabel, coeBrainState.unavailable, coeTalkToEntries]);
  const markStartupPhase = useCallback((id: StartupPhaseId, status: StartupPhaseStatus, detail: string, valueMs?: number | null) => {
    const now = performanceNow();
    if (status === 'running') {
      startupPhaseStartedAtRef.current[id] = now;
    }
    const startedAt = startupPhaseStartedAtRef.current[id] ?? startupStartedAtRef.current;
    const duration = valueMs ?? (status === 'done' || status === 'error' ? Math.max(0, Math.round(now - startedAt)) : null);
    setStartupPhases(prev => prev.map(phase => (
      phase.id === id
        ? { ...phase, status, detail, valueMs: duration }
        : phase
    )));
  }, []);
  const reportFrontendStartupReady = useCallback((reason: string): boolean => {
    if (frontendReadyReportedRef.current) return true;
    const ttsStatus = (window as Window & {
      __moreAiDugBeeTtsStatus?: { status?: string; engineLabel?: string; updatedAt?: number };
    }).__moreAiDugBeeTtsStatus;
    const report: FrontendStartupReadyReport = {
      appShellMounted: Boolean(document.querySelector('.app-shell') && document.querySelector('.app-header') && document.querySelector('#btn-manual')),
      dugbeeMounted: Boolean(document.querySelector('[data-testid="dugbee-strip"]')),
      talkToMounted: Boolean(document.querySelector('[data-testid="talk-to-selector"]')),
      ttsStatus: ttsStatus?.status ?? 'unknown',
      ttsEngineLabel: ttsStatus?.engineLabel ?? 'unknown',
      activeTab,
      locationHref: window.location.href,
      locationOrigin: window.location.origin,
      isDevUrl: /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):1420$/i.test(window.location.origin),
      reason,
      phaseSnapshot: startupPhases,
    };
    if (!report.appShellMounted || !report.dugbeeMounted || !report.talkToMounted || report.ttsStatus !== 'ready') {
      return false;
    }
    frontendReadyReportedRef.current = true;
    window.dispatchEvent(new CustomEvent('more-ai:frontend-startup-ready', { detail: report }));
    invoke('mark_frontend_startup_ready', { report }).catch(error => {
      console.warn('[MoreAI] Could not write frontend startup ready marker:', error);
    });
    return true;
  }, [activeTab, startupPhases]);
  const startupShellVisible = !startupShellDismissed
    && !startupPhases.some(phase => phase.id === 'first_interactive' && phase.status === 'done');
  const keyStoreHealthVisible = !!keyStoreHealth
    && keyStoreHealth.status !== 'ok'
    && !keyStoreHealthDismissed;

  useEffect(() => {
    let cancelled = false;
    invoke<KeyStoreHealthStatus>('get_key_store_health')
      .then(health => {
        if (!cancelled) setKeyStoreHealth(health);
      })
      .catch(error => {
        console.warn('[MoreAI] Could not read key-store health:', error);
      });

    const unlisten = listen<KeyStoreHealthStatus>('more-ai:key-store-health', event => {
      setKeyStoreHealth(event.payload);
      setKeyStoreHealthDismissed(false);
    });

    return () => {
      cancelled = true;
      unlisten.then(dispose => dispose());
    };
  }, []);

  useEffect(() => {
    if (frontendReadyReportedRef.current) return;

    const tryReport = () => {
      reportFrontendStartupReady('shell_tts_ready');
    };
    tryReport();
    const interval = window.setInterval(tryReport, 500);
    window.addEventListener('dugbee:tts-ready', tryReport);
    window.addEventListener('dugbee:tts-fallback', tryReport);
    window.addEventListener('dugbee:tts-warming', tryReport);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('dugbee:tts-ready', tryReport);
      window.removeEventListener('dugbee:tts-fallback', tryReport);
      window.removeEventListener('dugbee:tts-warming', tryReport);
    };
  }, [reportFrontendStartupReady, startupPhases]);

  useEffect(() => {
    markStartupPhase('webview_ready', 'done', `Document state: ${document.readyState}`, Math.round(performanceNow() - startupStartedAtRef.current));
    markStartupPhase('react_first_paint', 'running', 'Rendering the first visible app shell.');
    const raf = window.requestAnimationFrame(() => {
      markStartupPhase('react_first_paint', 'done', 'First visible app shell painted.');
    });

    markStartupPhase('db_ready', 'running', 'Checking More AI app databases.');
    invoke<boolean>('is_onboarding_completed')
      .then(() => {
        markStartupPhase('native_bridge', 'done', 'Native command bridge answered.');
        markStartupPhase('db_ready', 'done', 'Database command returned successfully.');
      })
      .catch(e => {
        markStartupPhase('native_bridge', 'error', `Native command bridge check failed: ${String(e)}`);
        markStartupPhase('db_ready', 'error', `Database readiness check failed: ${String(e)}`);
      });

    return () => window.cancelAnimationFrame(raf);
  }, [markStartupPhase]);

  // Persist navigation state so the app survives a refresh
  useEffect(() => { try { localStorage.setItem('app_active_tab', activeTab); } catch {} }, [activeTab]);
  useEffect(() => { try { localStorage.removeItem('app_mounted_tabs'); } catch {} }, []);
  useEffect(() => { try { localStorage.setItem('app_ai_sub_tab', aiSubTab); } catch {} }, [aiSubTab]);
  useEffect(() => { try { localStorage.setItem('app_expanded_cat', expandedCat ?? ''); } catch {} }, [expandedCat]);
  useEffect(() => { try { localStorage.setItem('app_settings_section', settingsSection); } catch {} }, [settingsSection]);
  useEffect(() => { try { localStorage.setItem('coe_permission_mode', coeMode); } catch {} }, [coeMode]);
  useEffect(() => { try { localStorage.setItem('coe_speak_replies', String(coeSpeakReplies)); } catch {} }, [coeSpeakReplies]);
  useEffect(() => {
    try { localStorage.setItem(COE_PROJECT_MEMORY_APPROVAL_KEY, String(coeProjectMemoryApproved)); } catch {}
  }, [coeProjectMemoryApproved]);

  useEffect(() => {
    const onPermissionAudit = (event: Event) => {
      const detail = (event as CustomEvent<CoePermissionAuditEntry>).detail;
      if (!detail?.actionId) return;
      setLastCoeAuditEntry(detail);
    };
    window.addEventListener(COE_PERMISSION_AUDIT_EVENT, onPermissionAudit);
    return () => window.removeEventListener(COE_PERMISSION_AUDIT_EVENT, onPermissionAudit);
  }, []);

  useEffect(() => {
    const onBrainStateChanged = (event: Event) => {
      const detail = (event as CustomEvent<CoeBrainStateDetail>).detail;
      if (detail?.brainLabel) setCoeBrainState(detail);
    };
    window.addEventListener('coe:brain-state-changed', onBrainStateChanged);
    return () => window.removeEventListener('coe:brain-state-changed', onBrainStateChanged);
  }, []);

  useEffect(() => {
    const refreshEntries = (entries?: CoeTalkToListEntry[]) => {
      if (Array.isArray(entries)) {
        setCoeTalkToEntries(entries.filter(entry => entry?.id && entry?.label));
        return;
      }
      setCoeTalkToEntries(readCoeTalkToEntries());
    };
    const onTalkToListChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ entries?: CoeTalkToListEntry[] }>).detail;
      refreshEntries(detail?.entries);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === COE_TALK_TO_LIST_STORAGE_KEY) refreshEntries();
    };
    window.addEventListener(COE_TALK_TO_LIST_EVENT, onTalkToListChanged);
    window.addEventListener('storage', onStorage);
    refreshEntries();
    return () => {
      window.removeEventListener(COE_TALK_TO_LIST_EVENT, onTalkToListChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    const onLatencyMetric = (event: Event) => {
      const detail = (event as CustomEvent<CoeLatencyMetric>).detail;
      if (!detail?.turnId || !detail.name) return;
      setCoeLatencyMetrics(prev => [detail, ...prev].slice(0, 8));
      if (detail.name === 'model_startup') {
        setCoeLocalModelStarting(null);
        if (coeActive && detail.brainId === coeBrainState.brainId) {
          const metricBrainState = {
            ...coeBrainState,
            brainLabel: detail.brainLabel || coeBrainState.brainLabel,
          };
          if (detail.status === 'ok') {
            setCoeCommandNotice(buildCoeReadyNotice(metricBrainState));
          } else if (detail.status === 'failed') {
            setCoeCommandNotice(`COE Brain startup failed: ${metricBrainState.brainLabel}. Check the local runtime or choose another brain.`);
          }
        }
      }
    };
    const onLocalModelStarting = (event: Event) => {
      const detail = (event as CustomEvent<CoeLocalModelStartingDetail>).detail;
      if (detail?.brainId) setCoeLocalModelStarting(detail);
    };
    window.addEventListener(COE_LATENCY_METRIC_EVENT, onLatencyMetric);
    window.addEventListener(COE_LOCAL_MODEL_STARTING_EVENT, onLocalModelStarting);
    return () => {
      window.removeEventListener(COE_LATENCY_METRIC_EVENT, onLatencyMetric);
      window.removeEventListener(COE_LOCAL_MODEL_STARTING_EVENT, onLocalModelStarting);
    };
  }, [coeActive, coeBrainState]);

  useEffect(() => {
    const isInitialActivationPass = !coeActivationEffectSeenRef.current;
    coeActivationEffectSeenRef.current = true;

    if (!coeActive) {
      setCoeFastPathNotice(null);
      setCoeLocalModelStarting(null);
      setCoeCommandNotice(COE_OFF_COMMAND_NOTICE);
      return;
    }

    if (coeBrainState.unavailable) {
      setCoeLocalModelStarting(null);
      setCoeCommandNotice(coeBrainState.notice || `Selected COE Brain is unavailable: ${coeBrainState.brainLabel}. Choose another brain.`);
      return;
    }

    if (isDugBeeBuiltInCoeBrain(coeBrainState.brainId)) {
      setCoeLocalModelStarting(null);
      recordCoeLatencyMetric({
        turnId: `coe-builtin-${Date.now()}`,
        name: 'model_startup',
        valueMs: 0,
        at: Date.now(),
        brainId: coeBrainState.brainId,
        brainLabel: coeBrainState.brainLabel,
        source: 'coe-built-in',
        status: 'ok',
      });
      setCoeCommandNotice(`COE Brain ready: ${coeBrainState.brainLabel}. Built-in DugBee skills are active; choose a model brain for deeper reasoning.`);
      return;
    }

    const prewarmDetail = {
      brainId: coeBrainState.brainId,
      brainLabel: coeBrainState.brainLabel,
      requestedAt: Date.now(),
      source: 'coe-toggle',
    };

    if (isLocalCoeBrain(coeBrainState.brainId)) {
      if (isInitialActivationPass) {
        setCoeLocalModelStarting(null);
        setCoeCommandNotice(`COE Brain selected: ${coeBrainState.brainLabel}. It will start on first use.`);
        return;
      }
      setCoeLocalModelStarting({
        brainId: coeBrainState.brainId,
        brainLabel: coeBrainState.brainLabel,
        startedAtMs: performanceNow(),
      });
      setCoeCommandNotice(`Starting local COE Brain: ${coeBrainState.brainLabel}.`);
      window.dispatchEvent(new CustomEvent(COE_PREWARM_EVENT, { detail: prewarmDetail }));
      return;
    } else {
      window.dispatchEvent(new CustomEvent(COE_PREWARM_EVENT, { detail: prewarmDetail }));
      setCoeLocalModelStarting(null);
      setCoeCommandNotice(buildCoeReadyNotice(coeBrainState));
    }
  }, [coeActive, coeBrainState.brainId, coeBrainState.brainLabel, coeBrainState.mode, coeBrainState.notice, coeBrainState.unavailable]);

  useEffect(() => {
    let cancelled = false;
    let cleanupVoiceWait: (() => void) | null = null;
    try {
      if (sessionStorage.getItem(COE_STARTUP_DISMISSED_SESSION_KEY)) return;
    } catch {}

    const model = buildCoeStartupWelcomeModel(buildCoeStartupContextFromStorage(readAppStorage));
    if (!model.shouldShow) return;

    setCoeStartupWelcome(model);
    writeAppStorage(COE_STARTUP_SEEN_KEY, 'true');
    window.dispatchEvent(new CustomEvent(COE_STARTUP_WELCOME_EVENT, {
      detail: {
        firstTime: model.firstTime,
        responseTargetMs: model.responseTargetMs,
        brainId: model.receptionBrain.brainId,
        safety: model.safety,
        at: Date.now(),
      },
    }));

    const waitForDugBeeTtsReady = () => new Promise<void>((resolve) => {
      const currentTtsStatus = (window as Window & {
        __moreAiDugBeeTtsStatus?: { status?: string; engineLabel?: string; updatedAt?: number };
      }).__moreAiDugBeeTtsStatus?.status;
      if (currentTtsStatus === 'ready' || currentTtsStatus === 'fallback') {
        resolve();
        return;
      }

      let done = false;
      const waitTimerRef: { current?: number } = {};
      const finish = () => {
        if (done) return;
        done = true;
        if (waitTimerRef.current !== undefined) {
          window.clearTimeout(waitTimerRef.current);
        }
        window.removeEventListener('dugbee:tts-ready', finish);
        window.removeEventListener('dugbee:tts-fallback', finish);
        cleanupVoiceWait = null;
        resolve();
      };
      waitTimerRef.current = window.setTimeout(finish, DUGBEE_TTS_STARTUP_GRACE_MS);
      window.addEventListener('dugbee:tts-ready', finish, { once: true });
      window.addEventListener('dugbee:tts-fallback', finish, { once: true });
      cleanupVoiceWait = finish;
    });

    const delay = Math.max(0, Math.min(COE_STARTUP_RESPONSE_TARGET_MS - 250, 650));
    const timer = window.setTimeout(() => {
      void waitForDugBeeTtsReady().then(() => {
        if (cancelled || !coeSpeakReplies) return;
        if (shouldSuppressDugBeeProactiveOutput(readAppStorage)) return;
        window.dispatchEvent(new CustomEvent('coe:speak-text', {
          detail: { text: model.speechText, mode: 'normal', source: 'coe-startup-welcome', requestId: `startup-${Date.now().toString(36)}` },
        }));
      });
    }, delay);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      cleanupVoiceWait?.();
    };
  // Startup welcome should fire once per renderer launch, not on every state change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey && event.altKey && event.key.toLowerCase() === 'c')) return;
      event.preventDefault();
      if (!coeActive) {
        setCoeCommandNotice(COE_OFF_COMMAND_NOTICE);
        return;
      }
      coeCommandInputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [coeActive]);

  // COE-3-2: AI Cursor state — position and label exposed via window.setCoeAiCursor
  const [aiCursorPos,    setAiCursorPos]    = useState<{ x: number; y: number } | null>(null);
  const [aiCursorTarget, setAiCursorTarget] = useState<string | null>(null);

  useEffect(() => {
    (window as Window & { setCoeAiCursor?: (pos: { x: number; y: number } | null, target?: string) => void })
      .setCoeAiCursor = (pos, target) => {
        setAiCursorPos(pos);
        setAiCursorTarget(target ?? null);
      };
    return () => {
      delete (window as Window & { setCoeAiCursor?: unknown }).setCoeAiCursor;
    };
  }, []);

  const toggleCoe = () => {
    const next = !coeActive;
    try { localStorage.setItem(COE_ACTIVE_STORAGE_KEY, String(next)); } catch {}
    if (!next) {
      setCoeFastPathNotice(null);
      setCoeLocalModelStarting(null);
      setCoeCommandNotice(COE_OFF_COMMAND_NOTICE);
    }
    // Notify IdeWorkspace + any listener without prop drilling
    window.dispatchEvent(new StorageEvent('storage', { key: COE_ACTIVE_STORAGE_KEY, newValue: String(next) }));
    setCoeActiveRaw(next);
  };
  const updateCoeBrainMode = (mode: CoeBrainMode) => {
    const nextBrainId = coeBrainState.brainId || COE_STARTUP_RECEPTION_BRAIN_ID;
    writeAppStorage(COE_BRAIN_MODE_STORAGE_KEY, mode);
    if (mode === 'dedicated') writeAppStorage(COE_BRAIN_ID_STORAGE_KEY, nextBrainId);
    setCoeBrainState(prev => ({ ...prev, mode, brainId: mode === 'dedicated' ? nextBrainId : prev.brainId }));
    window.dispatchEvent(new CustomEvent<CoeBrainConfigChangeDetail>(COE_BRAIN_CONFIG_EVENT, {
      detail: { mode, brainId: mode === 'dedicated' ? nextBrainId : undefined },
    }));
  };
  const updateCoeBrainId = (brainId: string) => {
    const selected = coeBrainOptions.find(entry => entry.id === brainId);
    writeAppStorage(COE_BRAIN_MODE_STORAGE_KEY, 'dedicated');
    writeAppStorage(COE_BRAIN_ID_STORAGE_KEY, brainId);
    setCoeBrainState(prev => ({
      ...prev,
      mode: 'dedicated',
      brainId,
      brainLabel: selected?.label ?? brainId,
      unavailable: selected ? selected.available === false : prev.unavailable,
      notice: '',
    }));
    window.dispatchEvent(new CustomEvent<CoeBrainConfigChangeDetail>(COE_BRAIN_CONFIG_EVENT, {
      detail: { mode: 'dedicated', brainId },
    }));
  };
  const updateCoeBrainSelection = (value: string) => {
    if (value === COE_INHERIT_OPTION_VALUE) {
      updateCoeBrainMode('inherit');
      return;
    }
    updateCoeBrainId(value);
  };

  const speakDugBeeDirectMessage = (message: string, requestId?: string) => {
    if (!coeSpeakReplies || !message.trim()) return;
    window.dispatchEvent(new CustomEvent('coe:speak-text', {
      detail: { text: message, mode: 'normal', source: 'dugbee-direct-skill', requestId },
    }));
  };

  const openDugBeeBattleshipQuickPlay = (source = 'dugbee') => {
    try {
      sessionStorage.setItem(DUGBEE_BATTLESHIP_QUICKPLAY_SESSION_KEY, 'true');
    } catch {}
    setDugBeeModelRecommendation(null);
    setCoeCommandText('');
    setActiveTab('colosseum');
    setCoeCommandNotice('Opening Battleship quick play. This is you versus the built-in computer, so normal turns do not wait on a model.');
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(DUGBEE_BATTLESHIP_QUICKPLAY_EVENT, {
        detail: { source },
      }));
    }, 160);
  };

  const openDugBeeModelComparison = async (source = 'dugbee') => {
    setDugBeeModelRecommendation(null);
    let models: ModelRecord[] = [];
    try {
      models = await invoke<ModelRecord[]>('list_models');
    } catch {}
    const plan = buildDugBeeModelComparisonPlan(models, { allowOnlinePreselect: false });
    try {
      sessionStorage.setItem(DUGBEE_MODEL_COMPARISON_SESSION_KEY, JSON.stringify(plan));
      sessionStorage.setItem(DUGBEE_MODEL_COMPARISON_PROMPT_KEY, plan.prompt);
      sessionStorage.setItem(DUGBEE_MODEL_COMPARISON_NOTICE_KEY, plan.summary);
      localStorage.setItem('chat_local_model_ids', JSON.stringify(plan.selectedLocalModelIds));
      localStorage.setItem('chat_online_model_ids', JSON.stringify(plan.selectedOnlineModelIds));
    } catch {}
    setCoeCommandText('');
    setActiveTab('chat');
    setCoeCommandNotice(plan.summary);
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(DUGBEE_MODEL_COMPARISON_EVENT, {
        detail: { source, plan },
      }));
    }, 160);
  };

  const runDugBeeFirstExperienceIntent = async (
    intent: DugBeeFirstExperienceIntent,
    latencyTurnId: string,
  ): Promise<boolean> => {
    if (intent === 'play_battleship') {
      openDugBeeBattleshipQuickPlay('coe-command');
      speakDugBeeDirectMessage('Opening fast Battleship. The computer plays instantly; I only narrate if speech is on.', latencyTurnId);
      return true;
    }

    if (intent === 'compare_ai_models') {
      await openDugBeeModelComparison('coe-command');
      speakDugBeeDirectMessage('Opening model comparison. I will only use the models this computer can realistically run or the provider routes you explicitly choose.', latencyTurnId);
      return true;
    }

    if (intent === 'hardware_capability') {
      const storedSummary = readAppStorage(COE_STARTUP_HARDWARE_SUMMARY_KEY);
      const message = storedSummary || 'I am still checking this computer. Open Settings > Local LLM to see the full hardware and model setup scan.';
      setDugBeeModelRecommendation(null);
      setCoeCommandText('');
      setCoeCommandNotice(message);
      speakDugBeeDirectMessage(message, latencyTurnId);
      return true;
    }

    return false;
  };

  const finishDugBeeDirectAction = (
    action: DugBeeDirectAction,
    message: string,
    latencyTurnId: string,
  ) => {
    const fastPathNotice: CoeFastPathDecision | null = action.kind === 'navigate'
      ? { route: 'navigation', reason: 'DugBee handled this More AI navigation command directly.' }
      : action.kind === 'surface_answer' || action.kind === 'model_status' || action.kind === 'model_recommendation'
        ? { route: 'surface_awareness', reason: 'DugBee answered from the current app context without a model turn.' }
        : null;
    setCoeFastPathNotice(fastPathNotice);
    recordCoeLatencyMetric({
      turnId: latencyTurnId,
      name: 'time_to_first_text',
      valueMs: 0,
      at: Date.now(),
      brainId: coeBrainState.brainId,
      brainLabel: coeBrainState.brainLabel,
      source: `dugbee-direct:${action.kind}`,
      status: 'ok',
    });
    setCoeCommandNotice(message);
    speakDugBeeDirectMessage(message, latencyTurnId);
  };

  const runDugBeeDirectAction = async (
    action: DugBeeDirectAction,
    latencyTurnId: string,
  ): Promise<boolean> => {
    if (action.kind === 'navigate') {
      setDugBeeModelRecommendation(null);
      setActiveTab(action.tab);
      if (action.settingsSection) setSettingsSection(action.settingsSection);
      setCoeCommandText('');
      finishDugBeeDirectAction(action, action.message, latencyTurnId);
      return true;
    }

    if (action.kind === 'surface_answer' || action.kind === 'model_status') {
      setDugBeeModelRecommendation(null);
      setCoeCommandText('');
      finishDugBeeDirectAction(action, action.message, latencyTurnId);
      return true;
    }

    if (action.kind === 'model_recommendation') {
      try {
        const recommendation = await invoke<DugBeeModelRecommendationResponse>('dugbee_recommend_model_cards_for_system', {
          request: action.requirements,
        });
        const message = recommendation.summary;
        setDugBeeModelRecommendation(recommendation);
        setCoeCommandText('');
        finishDugBeeDirectAction(action, message, latencyTurnId);
      } catch (error) {
        setDugBeeModelRecommendation(null);
        const message = error instanceof Error ? error.message : String(error);
        finishDugBeeDirectAction(
          action,
          `I could not read the Local Model Registry just now: ${message}. Open Platform > Settings > Local LLM, run Refresh Setup Scan, then ask me again.`,
          latencyTurnId,
        );
      }
      return true;
    }

    if (action.kind === 'launch_app') {
      setDugBeeModelRecommendation(null);
      if (isMoreAiSafeModeEnabled()) {
        setCoeCommandText('');
        finishDugBeeDirectAction(
          action,
          'Safe Mode is on. DugBee OS launching is disabled, but local chat, local diagnostics, and local-only skills remain available.',
          latencyTurnId,
        );
        return true;
      }
      const warning = action.riskNote ? ` ${action.riskNote}` : '';
      const riskLabel = formatDugBeeLaunchRiskCategory(action.riskCategory);
      if (requiresDugBeeLaunchConfirmation(action.riskCategory)) {
        const confirmed = window.confirm(
          `DugBee can open ${action.label}.${warning} Risk category: ${riskLabel}. This launches outside More AI and may be visible to endpoint security software. Continue?`,
        );
        if (!confirmed) {
          setCoeCommandNotice(`Cancelled opening ${action.label}.`);
          return true;
        }
      }
      try {
        const response = await invoke<BeeResponse>('bee_get_response', {
          userText: `open ${action.targetText}`,
          requestId: latencyTurnId,
        });
        const message = response.response || `Opening ${action.label}.`;
        setCoeCommandText('');
        finishDugBeeDirectAction(action, message, latencyTurnId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        finishDugBeeDirectAction(
          action,
          `DugBee could not open ${action.label}: ${message}. Local chat, local diagnostics, and in-app navigation still work. Check whether Windows, antivirus, or EDR blocked the launch, or open the app manually.`,
          latencyTurnId,
        );
      }
      return true;
    }

    return false;
  };

  const submitCoeCommand = async () => {
    const text = coeCommandText.trim();
    if (!coeActive) {
      setCoeCommandNotice(COE_OFF_COMMAND_NOTICE);
      return;
    }
    if (!text) return;
    setDugBeeModelRecommendation(null);
    const latencyTurnId = makeCoeLatencyTurnId();
    const startedAtMs = performanceNow();
    const firstExperienceIntent = resolveDugBeeFirstExperienceIntent(text);
    if (firstExperienceIntent !== 'none' && await runDugBeeFirstExperienceIntent(firstExperienceIntent, latencyTurnId)) {
      recordCoeLatencyMetric({
        turnId: latencyTurnId,
        name: 'time_to_first_text',
        valueMs: Math.max(0, performanceNow() - startedAtMs),
        at: Date.now(),
        brainId: coeBrainState.brainId,
        brainLabel: coeBrainState.brainLabel,
        source: `dugbee-first-experience:${firstExperienceIntent}`,
        status: 'ok',
      });
      return;
    }
    const directAction =
      resolveDugBeeSurfaceQuestion(text, activeTab) ||
      resolveDugBeeModelRecommendationQuestion(text) ||
      resolveDugBeeModelQuestion(text, coeBrainState, coeTalkToEntries) ||
      resolveDugBeeLaunchCommand(text) ||
      resolveDugBeeInstalledAppLaunchCommand(text) ||
      resolveDugBeeNavigationCommand(text);
    if (directAction && await runDugBeeDirectAction(directAction, latencyTurnId)) {
      return;
    }
    const fastPath = classifyCoeFastPath(text);
    setCoeFastPathNotice(fastPath);
    if (fastPath) {
      recordCoeLatencyMetric({
        turnId: latencyTurnId,
        name: 'time_to_first_text',
        valueMs: 0,
        at: Date.now(),
        brainId: coeBrainState.brainId,
        brainLabel: coeBrainState.brainLabel,
        source: `deterministic:${fastPath.route}`,
        status: 'ok',
      });
    }
    let delegationDecision = planCoeCapabilityDelegation(text, {
      surfaceId: activeTab,
      activeTab,
      selectedBrainId: coeBrainState.brainId,
      selectedBrainLabel: coeBrainState.brainLabel,
      selectedBrainMode: coeBrainState.mode,
      permissionMode: coeMode,
    });
    let capabilityDecision = summarizeCoeDelegationDecision(delegationDecision);

    if (capabilityDecision.path === 'delegate' && capabilityDecision.confirmationRequired && !capabilityDecision.confirmationSatisfied) {
      const confirmed = window.confirm(buildCoeActionConfirmationPrompt({
        actionLabel: capabilityDecision.capabilityName ?? 'COE delegated action',
        reasons: delegationDecision.capability?.confirmationReasons,
        intent: text,
      }));
      if (!confirmed) {
        setCoeCommandNotice(`COE did not hand this off. Confirmation was cancelled for ${capabilityDecision.capabilityName ?? 'the requested action'}.`);
        return;
      }
      delegationDecision = planCoeCapabilityDelegation(text, {
        surfaceId: activeTab,
        activeTab,
        selectedBrainId: coeBrainState.brainId,
        selectedBrainLabel: coeBrainState.brainLabel,
        selectedBrainMode: coeBrainState.mode,
        permissionMode: coeMode,
        confirmed: true,
      });
      capabilityDecision = summarizeCoeDelegationDecision(delegationDecision);
    }

    window.dispatchEvent(new CustomEvent('coe:submit-text', {
      detail: {
        text,
        mode: coeMode,
        tab: activeTab,
        source: 'coe-command-bar',
        brainId: coeBrainState.brainId,
        brainLabel: coeBrainState.brainLabel,
        brainMode: coeBrainState.mode,
        contextLabel: coeContextLabel,
        speakReplies: coeSpeakReplies,
        capabilityDecision,
        latencyTurnId,
        startedAtMs,
        fastPath,
      },
    }));
    setCoeCommandText('');
    const routingNotice = buildCoeCapabilityVisibleStatus(capabilityDecision);
    setCoeCommandNotice(capabilityDecision.path === 'answer_directly' && !capabilityDecision.permissionBlocked
      ? `${fastPath ? `Fast-path ${fastPath.route}; ` : ''}Sent to COE in ${COE_MODE_LABELS[coeMode]} mode through ${coeBrainState.brainLabel}${coeSpeakReplies ? '.' : ' silently.'}`
      : routingNotice);
  };
  const stopCoeAction = () => {
    const detail = requestCoePanicStop('coe-command-bar', 'User pressed Stop COE Action in the command bar.');
    setCoeCommandNotice(`Stop signal sent to COE at ${new Date(detail.requestedAt).toLocaleTimeString()}. Current COE action should cancel or stop at its next safe checkpoint.`);
  };
  const dismissCoeStartupWelcome = (reason = 'dismiss') => {
    if (!coeStartupWelcome) return;
    setCoeStartupWelcome(null);
    writeAppStorage(COE_STARTUP_SEEN_KEY, 'true');
    try { sessionStorage.setItem(COE_STARTUP_DISMISSED_SESSION_KEY, reason); } catch {}
  };
  const speakStartupText = (text: string) => {
    if (!text.trim() || !coeSpeakReplies) return;
    if (shouldSuppressDugBeeProactiveOutput(readAppStorage)) return;
    window.dispatchEvent(new CustomEvent('coe:speak-text', {
      detail: { text, mode: 'normal', source: 'coe-startup-welcome', requestId: `startup-${Date.now().toString(36)}` },
    }));
  };
  const submitStartupText = (text: string) => {
    const latencyTurnId = makeCoeLatencyTurnId();
    const startedAtMs = performanceNow();
    window.dispatchEvent(new CustomEvent('coe:submit-text', {
      detail: {
        text,
        mode: coeMode,
        tab: activeTab,
        source: 'coe-startup-welcome',
        brainId: coeBrainState.brainId,
        brainLabel: coeBrainState.brainLabel,
        brainMode: coeBrainState.mode,
        contextLabel: coeContextLabel,
        speakReplies: coeSpeakReplies,
        latencyTurnId,
        startedAtMs,
      },
    }));
  };
  const handleCoeStartupChoice = (choiceId: CoeStartupWelcomeChoiceId) => {
    const model = coeStartupWelcome;
    const action = choiceToStartupAction(choiceId, model);
    window.dispatchEvent(new CustomEvent(COE_STARTUP_WELCOME_CHOICE_EVENT, {
      detail: {
        choiceId,
        action: action.action,
        brainId: model?.receptionBrain.brainId ?? COE_STARTUP_RECEPTION_BRAIN_ID,
        at: Date.now(),
      },
    }));
    dismissCoeStartupWelcome(`choice:${choiceId}`);
    setCoeCommandNotice(action.notice);
    speakStartupText(action.speechText);

    if (action.action === 'play_battleship') {
      openDugBeeBattleshipQuickPlay('startup-welcome');
      return;
    }

    if (action.action === 'compare_ai_models') {
      void openDugBeeModelComparison('startup-welcome');
      return;
    }

    if (choiceId === 'set_up_ai') {
      setSettingsSection('models');
      setActiveTab('settings');
      return;
    }

    if (action.action === 'guided_onboarding' && action.submitText) {
      submitStartupText(action.submitText);
      return;
    }

    if (action.action === 'guided_tour') {
      setCoeCommandText('Give me a quick tour of More AI');
      setTimeout(() => coeCommandInputRef.current?.focus(), 50);
      return;
    }

    if ((action.action === 'focus_prompt' || action.action === 'continue_last_task') && action.commandText) {
      setCoeCommandText(action.commandText);
      setTimeout(() => coeCommandInputRef.current?.focus(), 50);
    }
  };
  const currentCoeSessionId = () => {
    try { return localStorage.getItem('coe_session_id'); } catch { return null; }
  };
  const loadCoeSessionHistory = async () => {
    const sessionId = currentCoeSessionId();
    if (!sessionId) {
      setCoeSessionTurns([]);
      setCoeHistoryError(coeActive ? 'COE is starting a session. Try Refresh in a moment.' : 'COE is off. Turn COE on to start a session.');
      return;
    }
    setCoeHistoryLoading(true);
    setCoeHistoryError('');
    try {
      const rows = await invoke<CoeSessionTurn[]>('coe_get_session_history', { sessionId, limit: 50 });
      setCoeSessionTurns(sanitizeCoeSessionTurns(rows));
    } catch (error) {
      setCoeHistoryError(error instanceof Error ? error.message : String(error));
    } finally {
      setCoeHistoryLoading(false);
    }
  };
  const openCoeHistory = () => {
    window.dispatchEvent(new CustomEvent('coe:open-history'));
    setCoeHistoryOpen(value => {
      const next = !value;
      if (next) void loadCoeSessionHistory();
      return next;
    });
  };
  const forgetCoeSession = async () => {
    const sessionId = currentCoeSessionId();
    if (!sessionId) {
      setCoeSessionTurns([]);
      setCoeCommandNotice('There is no active COE session to forget.');
      return;
    }
    const confirmed = window.confirm('Forget this COE session? This clears the current typed and voice COE memory used for cross-tab continuity.');
    if (!confirmed) return;
    try {
      await invoke('coe_clear_session', { sessionId });
      if (coeActive) {
        const nextSessionId = crypto.randomUUID();
        try { localStorage.setItem('coe_session_id', nextSessionId); } catch {}
        await invoke('coe_start_session', { sessionId: nextSessionId });
      } else {
        try { localStorage.removeItem('coe_session_id'); } catch {}
      }
      setCoeSessionTurns([]);
      setCoeHistoryError('');
      setCoeCommandNotice('COE forgot this session. A fresh session is ready.');
      window.dispatchEvent(new CustomEvent('coe:session-forgotten'));
    } catch (error) {
      setCoeHistoryError(error instanceof Error ? error.message : String(error));
    }
  };
  const toggleProjectMemory = () => {
    if (coeProjectMemoryApproved) {
      setCoeProjectMemoryApproved(false);
      setCoeCommandNotice('COE project-scoped memory is off. Session memory remains temporary.');
      return;
    }
    const confirmed = window.confirm('Allow COE to use project-scoped memory? This is optional and should only be enabled when you want safe, redacted continuity beyond the current session.');
    if (!confirmed) return;
    setCoeProjectMemoryApproved(true);
    setCoeCommandNotice('COE project-scoped memory is approved. Only redacted, safe continuity should be persisted.');
  };
  const [workflowPrefsOpen, setWorkflowPrefsOpen] = useState(false);
  const [savingsModalOpen, setSavingsModalOpen] = useState(false);

  // ── Global Workflow Preferences (lifted from ChatWorkspace) ──
  const [routingMode,   setRoutingMode]   = useState<RoutingMode>('auto');
  const [taskIntent,    setTaskIntent]    = useState<TaskIntent>(null);
  const [taskPriority,  setTaskPriority]  = useState<TaskPriority>('balanced');
  const [activeModules, setActiveModules] = useState<Set<string>>(new Set());

  const handleModuleToggle = (id: string) => {
    setActiveModules(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Role-based tab filtering
  const roleObj = getRoleById(activeRole);
  const allowedTabSet = roleObj.tabs.length > 0 ? new Set(roleObj.tabs) : null;
  const filteredNAV_CATS = NAV_CATS.map(cat => ({
    ...cat,
    tabs: allowedTabSet ? cat.tabs.filter(t => allowedTabSet.has(t.id)) : cat.tabs,
  })).filter(cat => cat.tabs.length > 0);

  useEffect(() => {
    if (!allowedTabSet) return;
    if (!allowedTabSet.has(activeTab)) setActiveTab(roleObj.defaultTab as TabId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRole]);

  // Brain navigation actions
  useBrainAction(action => {
    if (action.type === 'navigate') setActiveTab(action.tab as TabId);
  });

  // Global navigate:tab event (used by TurnIntoSkillButton and ExecutionSummaryPanel)
  useEffect(() => {
    const handler = (e: Event) => {
      const tab = (e as CustomEvent<string>).detail as TabId;
      if (tab) setActiveTab(tab);
    };
    window.addEventListener('navigate:tab', handler);
    return () => window.removeEventListener('navigate:tab', handler);
  }, []);
  const [ollamaRunning, setOllamaRunning] = useState<boolean>(false);
  const [ollamaToggling, setOllamaToggling] = useState(false);
  const [ollamaAutoStarting, setOllamaAutoStarting] = useState(false);
  const [zombieAlert, setZombieAlert] = useState<number[]>([]);

  const previousTabRef = useRef<TabId>(activeTab);

  useEffect(() => {
    if (activeTab !== 'manual') {
      previousTabRef.current = activeTab;
    }
    setUIContext(activeTab as UIContextId);
    setMountedTabs(prev => prev.has(activeTab) ? prev : new Set([...prev, activeTab]));
    if (coeActive) {
      window.dispatchEvent(new CustomEvent('coe:tab_changed', {
        detail: { tab: activeTab, timestamp: Date.now() }
      }));
      // COE-2-4: keep Rust-side context current on every tab switch
      invoke('coe_set_active_tab', { tab: activeTab }).catch(() => {});
    }
  }, [activeTab, coeActive, setUIContext]);

  // COE-2-4 + COE-4-2: sync enabled state to Rust; manage session ID lifecycle
  useEffect(() => {
    invoke('coe_set_enabled', { enabled: coeActive }).catch(() => {});
    if (coeActive) {
      // Start a new session if we don't already have one
      const existing = localStorage.getItem('coe_session_id');
      const sessionId = existing ?? crypto.randomUUID();
      if (!existing) {
        try { localStorage.setItem('coe_session_id', sessionId); } catch {}
      }
      invoke('coe_start_session', { sessionId }).catch(() => {});
    } else {
      // End the session — clear stored turns and session ID
      const sessionId = localStorage.getItem('coe_session_id');
      if (sessionId) {
        invoke('coe_clear_session', { sessionId }).catch(() => {});
        try { localStorage.removeItem('coe_session_id'); } catch {}
      }
    }
  }, [coeActive]);

  // NOTE: The AI WebView browser window is a proper detached pop-out window.
  // It is NOT tab-synchronized — no hide/show on tab switch.
  // The browser window opens beside the main app window when the user first
  // navigates (webview_navigate shows it). After that, the user manages it
  // like any OS window — they can run it alongside Colosseum, IDE, etc.

  const goToSettings = (section: SettingsSection = 'governance') => {
    setSettingsSection(section);
    setActiveTab('settings');
  };

  const openLocalModelSetupFromDugBee = () => {
    setDugBeeModelRecommendation(null);
    goToSettings('models');
  };

  const openOnlineModelSetupFromDugBee = () => {
    setDugBeeModelRecommendation(null);
    setActiveTab('openrouter');
  };

  const compareModelOptionsFromDugBee = () => {
    void openDugBeeModelComparison('recommendation-card');
  };

  const showWorkflowPrefs = SHOW_WORKFLOW_PREFS.includes(uiContext);
  const isTabMounted = (tab: TabId) => activeTab === tab || mountedTabs.has(tab);

  // ── Microphone permission — request once at startup ──────────────────────────
  // WebView2 has no address bar to show permission prompts. Calling getUserMedia
  // on startup triggers the WebView2 system dialog so the user can Allow once.
  // After that it persists. The stream is stopped immediately — this is only a
  // permission grant, not actual recording.
  useEffect(() => {
    navigator.mediaDevices?.getUserMedia({ audio: true })
      .then(stream => { stream.getTracks().forEach(t => t.stop()); })
      .catch(() => { /* permission denied or not available — BeeStrip will handle gracefully */ });
  }, []);

  // Poll Ollama status and listen for status change events
  useEffect(() => {
    const poll = () =>
      invoke<string>('check_ollama_status').then(s => setOllamaRunning(s === 'running')).catch(() => setOllamaRunning(false));

    poll();
    const interval = setInterval(poll, 6000);

    const unl = listen<{ running: boolean }>('ollama:status', e => {
      setOllamaRunning(e.payload.running);
      setOllamaToggling(false);
      setOllamaAutoStarting(false); // auto-start complete
    });

    const unlAutoStart = listen('ollama:auto_starting', () => {
      setOllamaAutoStarting(true);
    });

    const unlZombie = listen<{ ports: number[] }>('services:zombie_alert', e => {
      setZombieAlert(e.payload.ports);
    });

    return () => {
      clearInterval(interval);
      unl.then(f => f());
      unlZombie.then(f => f());
      unlAutoStart.then(f => f());
    };
  }, []);

  const [ollamaNumParallel, setOllamaNumParallel] = useState(1);

  // First-run readiness check: scan/import local AI first, then surface a
  // Starter Pack notice only when no usable local model is available.
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    const raf = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        if (cancelled) return;
        markStartupPhase('runtime_inventory', 'running', 'Scanning hardware, runtimes, and local model folders.');
        markStartupPhase('first_run_bootstrap', 'running', 'Checking whether More AI already has a usable local AI path.');

        invoke<{ name: string; dedicated_mb: number; source: string }[]>('get_vram_detail')
          .then(details => {
            if (!cancelled) setGpuVram(details);
          })
          .catch(() => {});

        invoke<FirstRunBootstrapStatus>('run_first_run_ai_bootstrap')
          .then(status => {
            if (cancelled) return;
            setFirstRunBootstrapStatus(status);
            const firstPassHardwareSummary = buildDugBeeCapabilitySummaryFromBootstrap(status);
            writeAppStorage(COE_STARTUP_HARDWARE_SUMMARY_KEY, firstPassHardwareSummary);
            setCoeStartupWelcome(prev => updateStartupWelcomeHardwareLine(prev, firstPassHardwareSummary));
            invoke<ModelRecord[]>('list_models')
              .then(models => {
                if (cancelled) return;
                const modelAwareSummary = buildDugBeeCapabilitySummaryFromBootstrap(status, models);
                writeAppStorage(COE_STARTUP_HARDWARE_SUMMARY_KEY, modelAwareSummary);
                setCoeStartupWelcome(prev => updateStartupWelcomeHardwareLine(prev, modelAwareSummary));
              })
              .catch(() => {});
            const scanned = status.inventory?.scanned_paths?.length ?? 0;
            markStartupPhase('runtime_inventory', 'done', `Scanned ${scanned} local/runtime path(s).`);
            markStartupPhase('first_run_bootstrap', 'done', status.starter_required
              ? 'No usable local model was found; setup choices are ready.'
              : 'Usable local AI path found or imported.');
            if (status.notice) {
              const visibleNotice = status.starter_required
                ? `${status.notice} ${status.starter_pack?.next_action ?? 'Open Settings > Local LLM to continue.'}`
                : status.notice;
              setFirstRunBootstrapNotice(visibleNotice);
              setCoeCommandNotice(status.starter_required
                ? t('app.firstRunNoLocalModel', 'No usable local AI model was found. Settings > Local LLM has the Starter Pack setup.')
                : status.notice);
            }
            markStartupPhase('first_interactive', 'done', 'Main shell is interactive; setup work is visible if more action is needed.');
            if (status.starter_required) {
              setSettingsSection('models');
              setActiveTab('settings');
              return;
            }
            invoke<boolean>('is_onboarding_completed').then(done => {
              if (!cancelled && !done) {
                // A usable local AI path should land on DugBee's first experience,
                // not force the user into legacy setup after they click a welcome action.
                invoke('set_onboarding_completed').catch(() => {});
              }
            }).catch(() => {});
          })
          .catch(e => {
            if (cancelled) return;
            markStartupPhase('runtime_inventory', 'error', `Runtime inventory check failed: ${String(e)}`);
            markStartupPhase('first_run_bootstrap', 'error', `First-run AI check failed: ${String(e)}`);
            markStartupPhase('first_interactive', 'done', 'Main shell is interactive; open Settings > Local LLM to repair setup.');
            invoke<boolean>('is_onboarding_completed').then(done => {
              if (!cancelled && !done) {
                setSettingsSection('models');
                setActiveTab('settings');
                invoke('set_onboarding_completed').catch(() => {});
              }
            }).catch(() => {});
          });
      }, 0);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      if (timer != null) window.clearTimeout(timer);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markStartupPhase]);

  const [ollamaRestarting, setOllamaRestarting] = useState(false);

  const firstRunNoticeText = useMemo(() => {
    if (!firstRunBootstrapStatus) return firstRunBootstrapNotice;
    if (firstRunBootstrapStatus.starter_required) {
      const nextAction = firstRunBootstrapStatus.starter_pack?.next_action
        ? t('app.firstRunLocalNextAction', 'Open Settings > Local LLM to continue.')
        : '';
      return `${t('app.firstRunNoLocalModel', 'No usable local AI model was found. Settings > Local LLM has the Starter Pack setup.')}${nextAction ? ` ${nextAction}` : ''}`;
    }
    const count = firstRunBootstrapStatus.notice.match(/found\s+(\d+)\s+usable local AI model/i)?.[1] ?? '';
    if (count) {
      return t('app.firstRunLocalReady', 'More AI found {{count}} usable local AI model(s) and imported anything new. You are ready to use local AI.')
        .replace('{{count}}', count);
    }
    return firstRunBootstrapStatus.notice || firstRunBootstrapNotice;
  }, [firstRunBootstrapNotice, firstRunBootstrapStatus, t]);

  const handleToggleOllama = async () => {
    setOllamaToggling(true);
    try {
      if (ollamaRunning) {
        await invoke('stop_ollama_server');
      } else {
        await invoke('start_ollama_server', { numParallel: ollamaNumParallel });
      }
    } catch {
      setOllamaToggling(false);
    }
  };

  const handleRestartOllama = async () => {
    setOllamaRestarting(true);
    try {
      await invoke('restart_ollama_service');
    } catch {
      // status event from backend will clear the flag
    } finally {
      setOllamaRestarting(false);
    }
  };

  const renderDugBeeRecommendationCard = (card: DugBeeModelRecommendationCard, featured = false) => {
    const openPrimary = card.option_kind === 'online'
      ? openOnlineModelSetupFromDugBee
      : openLocalModelSetupFromDugBee;
    return (
      <article
        key={card.id}
        className={`dugbee-model-card${featured ? ' dugbee-model-card--featured' : ''}`}
        data-testid="dugbee-model-recommendation-card"
      >
        <div className="dugbee-model-card__topline">
          <span>{card.category}</span>
          <strong>{card.badge}</strong>
        </div>
        <h3>{card.title}</h3>
        <p className="dugbee-model-card__model">{card.model_label}</p>
        <p>{card.rationale}</p>
        <div className="dugbee-model-card__facts">
          <span>{card.fit}</span>
          <span>{card.tool_status}</span>
        </div>
        {featured && (
          <button type="button" onClick={openPrimary}>
            {card.primary_action}
          </button>
        )}
      </article>
    );
  };

  return (
    <div className="app-shell">

      {/* Phase 36 — Negotiated Autonomy overlay (polls for pending proposals) */}
      <NegotiationOverlay />
      {/* Phase 6 Task 3 — Token Budget Negotiation modal */}
      <TokenNegotiationModal />

      {/* ── Header ── */}
      <header className="app-header">
        {/* ── Brand column (left) ── */}
        <div className="app-header-brand" data-tauri-drag-region>
          <img src={logo} alt="More AI by Trier OS" className="app-header-logo" />
          <span className="app-header-wordmark">More AI</span>
          <span className="app-header-tagline">
            By Trier OS <span className="app-header-copyright">©</span><span className="app-header-trademark">™</span>
          </span>
        </div>

        {/* ── Right column: nav-row + toolbar ── */}
        <div className="app-header-right">
          <div className="app-header-nav-row" data-tauri-drag-region>

        <nav className="app-nav">
          {/* ── Row 1: Chat | Build | AI Colosseum | AI Web | Collaborate | Create | Platform ── */}
          <div className="app-nav-cats">
            {/* Chat */}
            <button
              className={`app-cat-pill${activeTab === 'chat' ? ' app-cat-pill--active' : ''}`}
              onClick={() => { setActiveTab('chat'); setExpandedCat(null); }}
              title={t('app.chatTitle', 'Send prompts to one or more AI models simultaneously')}
            >
              {t('app.chat', 'Chat')}
            </button>
            {/* Build category */}
            {(() => {
              const cat = filteredNAV_CATS.find(c => c.id === 'build');
              if (!cat) return null;
              const isActive = getCatForTab(activeTab, NAV_CATS) === cat.id;
              const isOpen   = expandedCat === cat.id || (expandedCat === null && isActive);
              return (
                <button
                  className={`app-cat-pill${isActive ? ' app-cat-pill--active' : ''}${isOpen && !isActive ? ' app-cat-pill--open' : ''}`}
                  onClick={() => setExpandedCat(prev => prev === cat.id && !isActive ? null : cat.id)}
                  title={t('app.cat.buildTitle', 'Build - AI IDE, Skill Builder, Swarm, Scheduler, and automation workspaces')}
                >
                  {cat.label}
                  <span className="app-cat-chevron">{isOpen ? '▴' : '▾'}</span>
                </button>
              );
            })()}
            {/* AI Colosseum */}
            <button
              className={`app-cat-pill${activeTab === 'colosseum' ? ' app-cat-pill--active' : ''}`}
              onClick={() => { setActiveTab('colosseum'); setExpandedCat(null); }}
              title={t('app.tab.colosseumTitle', 'AI Colosseum - calibrate AI agents through competitive games and cognitive pressure testing')}
            >
              {t('app.tab.colosseum', 'AI Colosseum')}
            </button>
            {/* AI Web */}
            <button
              className={`app-cat-pill${activeTab === 'webview' ? ' app-cat-pill--active' : ''}`}
              onClick={() => { setActiveTab('webview'); setExpandedCat(null); }}
              title={t('app.tab.webviewTitle', 'AI WebView - shared browser where you and the AI co-navigate the web together')}
            >
              {t('app.tab.webview', 'AI WebView')}
            </button>
            {/* Collaborate */}
            <button
              className={`app-cat-pill${activeTab === 'p2p' ? ' app-cat-pill--active' : ''}`}
              onClick={() => { setActiveTab('p2p'); setExpandedCat(null); }}
              title={t('app.tab.p2pTitle', 'Collaborate - real-time encrypted P2P session with human chat and shared agent chat')}
            >
              {t('app.tab.p2p', 'Collaborate')}
            </button>
            <div className="app-nav-cats-divider" />
            {/* Create category */}
            {(() => {
              const cat = filteredNAV_CATS.find(c => c.id === 'create');
              if (!cat) return null;
              const isActive = getCatForTab(activeTab, NAV_CATS) === cat.id;
              const isOpen   = expandedCat === cat.id || (expandedCat === null && isActive);
              return (
                <button
                  className={`app-cat-pill${isActive ? ' app-cat-pill--active' : ''}${isOpen && !isActive ? ' app-cat-pill--open' : ''}`}
                  onClick={() => setExpandedCat(prev => prev === cat.id && !isActive ? null : cat.id)}
                  title={t('app.cat.createTitle', 'Create - Music Studio, Voice Studio, Video Editor, Doc Extractor, and Growth Engine')}
                >
                  {cat.label}
                  <span className="app-cat-chevron">{isOpen ? '▴' : '▾'}</span>
                </button>
              );
            })()}
            {/* Platform category */}
            {(() => {
              const cat = filteredNAV_CATS.find(c => c.id === 'platform');
              if (!cat) return null;
              const isActive = getCatForTab(activeTab, NAV_CATS) === cat.id;
              const isOpen   = expandedCat === cat.id || (expandedCat === null && isActive);
              return (
                <button
                  className={`app-cat-pill${isActive ? ' app-cat-pill--active' : ''}${isOpen && !isActive ? ' app-cat-pill--open' : ''}`}
                  onClick={() => setExpandedCat(prev => prev === cat.id && !isActive ? null : cat.id)}
                  title={t('app.cat.platformTitle', 'Platform - AI connections, model catalog, settings, and infrastructure')}
                >
                  {cat.label}
                  <span className="app-cat-chevron">{isOpen ? '▴' : '▾'}</span>
                </button>
              );
            })()}
          </div>

          {/* ── Row 2: Sub-tabs for expanded / active category (always rendered for stable height) ── */}
          {(() => {
            const shownCatId = expandedCat ?? getCatForTab(activeTab, NAV_CATS);
            const shownCat   = shownCatId ? filteredNAV_CATS.find(c => c.id === shownCatId) : null;
            const subTabs: NavTab[] = shownCat?.tabs ?? (
              activeTab === 'colosseum'
                ? [{ id: 'colosseum', label: `🏛️ ${t('app.tab.colosseum', 'AI Colosseum')}`, sub: t('app.tab.colosseumSub', 'Cognitive Arena'), title: t('app.tab.colosseumTitle', 'AI Colosseum - calibrate AI agents through competitive games and cognitive pressure testing') }] as NavTab[]
                : activeTab === 'p2p'
                ? [{ id: 'p2p', label: t('app.tab.p2p', 'Collaborate'), sub: t('app.tab.p2pSub', 'P2P Session'), title: t('app.tab.p2pTitle', 'Collaborate - real-time encrypted P2P session with human chat and shared agent chat') }] as NavTab[]
                : activeTab === 'webview'
                ? [{ id: 'webview', label: t('app.tab.webview', 'AI WebView'), sub: t('app.tab.webviewSub', 'Shared Browser'), title: t('app.tab.webviewTitle', 'AI WebView - shared browser where you and the AI co-navigate the web together') }] as NavTab[]
                : [{ id: 'chat', label: t('app.chat', 'Chat'), sub: t('app.chatSub', 'Multi-Model AI'), title: t('app.chatTitle', 'Send prompts to one or more AI models simultaneously') }] as NavTab[]
            );
            return (
              <div className="app-nav-tabs">
                {subTabs.map(t => (
                  <button
                    key={t.id}
                    className={`app-nav-tab${activeTab === t.id ? ' app-nav-tab--active' : ''}`}
                    onClick={() => { setActiveTab(t.id); setExpandedCat(null); }}
                    title={t.title}
                  >
                    <span className="app-nav-tab-label">{t.label}</span>
                    {t.sub && <span className="app-nav-tab-sub">{t.sub}</span>}
                  </button>
                ))}
              </div>
            );
          })()}
        </nav>
        <section
          className={`coe-command-bar${coeActive ? ' coe-command-bar--active' : ' coe-command-bar--inactive'}`}
          aria-label="COE command bar"
          data-testid="coe-command-bar"
          onPointerDownCapture={event => {
            const target = event.target as HTMLElement | null;
            if (!coeActive) {
              if (target?.closest('[data-testid="coe-toggle"], [data-testid="coe-info-button"], .coe-command-bar__history')) return;
              setCoeCommandNotice(COE_OFF_COMMAND_NOTICE);
              return;
            }
            if (target?.closest('button, textarea, select, input')) return;
          }}
        >
          <div className="coe-command-bar__input-row">
            <span
              className="coe-command-bar__context"
              data-testid="coe-context-chip"
              title={`Context: ${coeContextLabel}`}
            >
              Context: <span className="coe-command-bar__context-value">{coeContextLabel}</span>
            </span>
            <div
              className={`coe-command-bar__brain${coeBrainState.unavailable ? ' coe-command-bar__brain--warn' : ''}`}
              data-testid="coe-brain-chip"
              title={`${coeBrainState.mode === 'dedicated' ? 'Dedicated COE Brain' : 'COE follows the current Talk To model'}: ${coeBrainState.brainLabel}`}
            >
              <span className="coe-command-bar__brain-label">COE Brain</span>
              <select
                className="coe-command-bar__brain-select"
                value={coeBrainState.mode === 'inherit' ? COE_INHERIT_OPTION_VALUE : (coeBrainState.brainId || COE_STARTUP_RECEPTION_BRAIN_ID)}
                onChange={event => updateCoeBrainSelection(event.target.value)}
                disabled={!coeActive}
                aria-label="COE Brain selector"
                data-testid="coe-brain-select-inline"
                title={`Current COE Brain: ${coeBrainState.brainLabel}`}
              >
                <option value={COE_INHERIT_OPTION_VALUE}>Current Talk To: {coeBrainState.brainLabel}</option>
                {coeBrainOptions.map(entry => (
                  <option key={entry.id} value={entry.id} disabled={!entry.available}>
                    {formatCoeBrainOptionLabel(entry)}
                  </option>
                ))}
              </select>
            </div>
            <span className="coe-command-bar__voice" data-testid="coe-voice-chip" title={coeVoiceLabel}>
              Voice: active
            </span>
            <select
              className="coe-command-bar__mode"
              value={coeMode}
              onChange={event => setCoeMode(event.target.value as CoeMode)}
              disabled={!coeActive}
              aria-label="COE permission mode"
              data-testid="coe-mode-selector"
              title={`COE permission mode: ${COE_MODE_LABELS[coeMode]} - ${coeModeDescription}`}
            >
              {Object.entries(COE_MODE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
            <label
              className="coe-command-bar__speak"
              title="Speak typed COE replies through DugBee TTS. Turn off for silent typed mode."
            >
              <input
                type="checkbox"
                checked={coeSpeakReplies}
                onChange={event => setCoeSpeakReplies(event.target.checked)}
                disabled={!coeActive}
                data-testid="coe-speak-replies-toggle"
              />
              <span className="coe-command-bar__speak-label">Speak</span>
            </label>
            <textarea
              ref={coeCommandInputRef}
              className="coe-command-bar__input"
              value={coeCommandText}
              onChange={event => setCoeCommandText(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  submitCoeCommand();
                }
              }}
              disabled={!coeActive}
              rows={1}
              maxLength={800}
              placeholder={coeActive ? 'Ask COE about this screen...' : 'Turn COE On to ask about this screen...'}
              aria-label="Ask COE about this screen"
              data-testid="coe-command-input"
            />
            {coeActive ? (
              <>
                <button
                  type="button"
                  className="coe-command-bar__send"
                  onClick={submitCoeCommand}
                  disabled={!coeCommandText.trim()}
                  aria-label="Send COE command"
                  data-testid="coe-command-send"
                >
                  Send
                </button>
                <button
                  type="button"
                  className="coe-command-bar__stop"
                  onClick={stopCoeAction}
                  aria-label="Stop current COE action"
                  data-testid="coe-panic-stop"
                  title="Send a panic/stop signal to cancel the current COE action"
                >
                  Stop
                </button>
                <button
                  type="button"
                  className="coe-command-bar__toggle coe-command-bar__toggle--on"
                  onClick={toggleCoe}
                  aria-label="Turn COE off"
                  data-testid="coe-toggle"
                  title={`COE ON - COE Brain: ${coeBrainState.brainLabel}. DugBee Voice is active. Click to turn COE off.`}
                >
                  Turn COE Off
                </button>
              </>
            ) : (
              <button
                type="button"
                className="coe-command-bar__enable coe-command-bar__toggle"
                onClick={event => { event.stopPropagation(); toggleCoe(); setCoeCommandNotice('COE is on. Type a screen-aware request.'); }}
                aria-label="Turn COE on from command bar"
                data-testid="coe-toggle"
                title={`COE OFF - turn on to use DugBee voice or typing with screen-aware COE context. COE Brain is set to ${coeBrainState.brainLabel}.`}
              >
                Turn COE On
              </button>
            )}
            <button
              type="button"
              className="coe-command-bar__info"
              title="COE info - learn what the Cognitive Operating Environment does and how to use it"
              aria-label="Open COE info"
              data-testid="coe-info-button"
              onClick={() => setCoeInfoOpen(true)}
            >
              i
            </button>
            <button
              type="button"
              className="coe-command-bar__history"
              onClick={openCoeHistory}
              title="Open full COE / DugBee conversation history"
              aria-label="Open COE conversation history"
            >
              History
            </button>
          </div>
          {coeNoticeRowActive && (
            <div className="coe-command-bar__notice-row">
              {coeCommandNotice && (
                <div className="coe-command-bar__notice" role="status" data-testid="coe-command-notice">
                  {coeCommandNotice}
                </div>
              )}
              {!coeCommandNotice && coeFastPathNotice && (
                <div className="coe-command-bar__notice" role="status" data-testid="coe-fast-path-notice">
                  Fast-path router: {coeFastPathNotice.route} - {coeFastPathNotice.reason}
                </div>
              )}
              {coeLocalModelStarting && (
                <div className="coe-command-bar__notice coe-command-bar__notice--warn" role="status" data-testid="coe-local-model-starting">
                  Starting local model: {coeLocalModelStarting.brainLabel}
                </div>
              )}
              {coeLatencySummary && (
                <div className="coe-command-bar__metrics" data-testid="coe-latency-metrics" title="COE latency metrics">
                  {coeLatencySummary}
                </div>
              )}
              {!coeCommandNotice && lastCoeAuditEntry && (
                <div className="coe-command-bar__notice" role="status" data-testid="coe-audit-notice">
                  Last Do audit: {lastCoeAuditEntry.actionLabel} - {lastCoeAuditEntry.status}
                </div>
              )}
            </div>
          )}
          {dugBeeModelRecommendation && (
            <div
              className="dugbee-model-recommendations"
              data-testid="dugbee-model-recommendation-cards"
              role="region"
              aria-label="DugBee model recommendations"
            >
              <div className="dugbee-model-recommendations__header">
                <div>
                  <strong>Best AI For This Computer</strong>
                  <span>{dugBeeModelRecommendation.hardware_summary}</span>
                </div>
                <button type="button" onClick={() => setDugBeeModelRecommendation(null)} aria-label="Dismiss DugBee model recommendations">
                  No
                </button>
              </div>
              <div className="dugbee-model-recommendations__primary">
                {dugBeeModelRecommendation.local_option &&
                  renderDugBeeRecommendationCard(dugBeeModelRecommendation.local_option, true)}
                {dugBeeModelRecommendation.online_option &&
                  renderDugBeeRecommendationCard(dugBeeModelRecommendation.online_option, true)}
              </div>
              <div className="dugbee-model-recommendations__actions" aria-label="DugBee recommendation actions">
                <button type="button" onClick={openLocalModelSetupFromDugBee}>Yes / Install</button>
                <button type="button" onClick={() => setDugBeeModelRecommendation(null)}>No</button>
                <button type="button" onClick={openLocalModelSetupFromDugBee}>Show Details</button>
                <button type="button" onClick={compareModelOptionsFromDugBee}>Compare Options</button>
                <button type="button" onClick={openOnlineModelSetupFromDugBee}>Use Online Instead</button>
                <button type="button" onClick={openLocalModelSetupFromDugBee}>Use Local Instead</button>
              </div>
              {dugBeeModelRecommendation.category_winners.length > 0 && (
                <div className="dugbee-model-recommendations__winners" data-testid="dugbee-model-category-winners">
                  {dugBeeModelRecommendation.category_winners.slice(0, 6).map(card =>
                    renderDugBeeRecommendationCard(card)
                  )}
                </div>
              )}
              <div className="dugbee-model-recommendations__guidance">
                {dugBeeModelRecommendation.guidance.map(item => (
                  <span key={item}>{item}</span>
                ))}
              </div>
            </div>
          )}
          {coeHistoryOpen && (
            <div
              className="coe-session-panel"
              data-testid="coe-session-history-panel"
              role="region"
              aria-label="COE session history and continuity"
            >
              <div className="coe-session-panel__header">
                <div>
                  <strong>COE Session Memory</strong>
                  <span>{coeContinuitySummary.turnCount} safe turns across {coeContinuitySummary.surfaces.length || 1} surface{coeContinuitySummary.surfaces.length === 1 ? '' : 's'}</span>
                </div>
                <div className="coe-session-panel__actions">
                  <button type="button" onClick={() => void loadCoeSessionHistory()} disabled={coeHistoryLoading}>
                    {coeHistoryLoading ? 'Refreshing...' : 'Refresh'}
                  </button>
                  <button type="button" onClick={() => void forgetCoeSession()} className="coe-session-panel__danger">
                    Forget Session
                  </button>
                  <button type="button" onClick={() => setCoeHistoryOpen(false)} aria-label="Close COE session history">
                    Close
                  </button>
                </div>
              </div>
              <div className="coe-session-panel__summary">
                <span>Project memory: {coeProjectMemoryApproved ? 'approved' : 'session-only'}</span>
                <button
                  type="button"
                  onClick={toggleProjectMemory}
                  data-testid="coe-project-memory-toggle"
                >
                  {coeProjectMemoryApproved ? 'Turn Project Memory Off' : 'Approve Project Memory'}
                </button>
              </div>
              <div className="coe-session-panel__continuity" data-testid="coe-continuity-summary">
                {coeContinuitySummary.lastUserRequest
                  ? `Last request: ${coeContinuitySummary.lastUserRequest}`
                  : 'No safe prior COE request is available yet.'}
              </div>
              {coeHistoryError && (
                <div className="coe-session-panel__error" role="alert">
                  {coeHistoryError}
                </div>
              )}
              <div className="coe-session-panel__list">
                {coeSessionTurns.length === 0 && !coeHistoryError ? (
                  <div className="coe-session-panel__empty">No COE session turns yet. Ask COE something, then refresh this panel.</div>
                ) : coeSessionTurns.slice(-12).reverse().map((turn) => (
                  <div key={turn.id} className="coe-session-panel__turn">
                    <div className="coe-session-panel__turn-meta">
                      <span>{turn.role === 'user' ? 'You' : 'COE'}</span>
                      <span>{turn.tab_context || 'unknown surface'}</span>
                      <span>{new Date(turn.timestamp).toLocaleTimeString()}</span>
                    </div>
                    <div className="coe-session-panel__turn-text">{turn.content}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
          </div>{/* end nav-row */}

        {/* ── Bee Bot strip — grid col 1 only, never reaches the support panel ── */}
        <BeeStrip />

        {/* COE-3-1: AI Cursor overlay — only when COE is active */}
        {coeActive && <AiCursor pos={aiCursorPos} target={aiCursorTarget} />}

        {/* ── Toolbar row ── */}
        <div className="app-header-toolbar">
          <button
            className="btn-todays-brief"
            onClick={() => setActiveTab('briefing')}
            title={t('app.todaysBriefTitle', "Today's Brief - AI-generated summary of your app activity, pending runs, and daily context")}
          >
            {t('app.todaysBrief', "☀ Today's Brief")}
          </button>
          {uiContext === 'chat' && (
            <button
              className={`btn-guided-mode${guidedMode ? ' btn-guided-mode--active' : ''}`}
              onClick={() => setGuidedMode(v => !v)}
              title={guidedMode ? 'Exit Guided Mode — return to full interface' : '⚡ Guided Mode — simplified step-by-step experience for quick-start tasks'}
            >
              {guidedMode ? t('app.guidedModeActive', '⚡ Guided') : t('app.guidedMode', '⚡ Guided Mode')}
            </button>
          )}
          {showWorkflowPrefs && (
            <button
              className={`btn-workflow-prefs${workflowPrefsOpen ? ' btn-workflow-prefs--active' : ''}`}
              onClick={() => { setWorkflowPrefsOpen(v => !v); setBrainOpen(false); }}
              title={t('app.workflowPrefsTitle', 'Workflow Preferences - configure routing mode, intent, priority, and modules')}
            >
              {t('app.workflowPrefs', '⚙️ Workflow Prefs')}
            </button>
          )}
          <StreamingToolbar />
          {/* IMG-2-5: Global camera icon — between Record and Tell it what you want */}
          <button
            onClick={async () => {
              if (cameraBusy) return;
              setCameraBusy(true);
              setCameraStatus(t('app.cameraBusy', 'Capturing...'));
              try {
                const { save } = await import('@tauri-apps/plugin-dialog');
                const savePath = await save({
                  title: t('app.cameraSaveTitle', 'Save Screenshot'),
                  defaultPath: 'screenshot.png',
                  filters: [{ name: 'PNG', extensions: ['png'] }],
                }) as string | null;
                if (!savePath) {
                  setCameraStatus('');
                  return;
                }
                const { invoke } = await import('@tauri-apps/api/core');
                const path = await invoke<string>('capture_app_window');
                if (savePath) {
                  const { copyFile } = await import('@tauri-apps/plugin-fs');
                  await copyFile(path, savePath);
                }
                setCameraStatus(t('app.cameraSaved', 'Screenshot saved.'));
                window.setTimeout(() => setCameraStatus(''), 2500);
              } catch (e) {
                console.error('Capture failed:', e);
                setCameraStatus(t('app.cameraFailed', 'Camera capture failed. Try again after the window finishes loading.'));
              } finally {
                setCameraBusy(false);
              }
            }}
            disabled={cameraBusy}
            aria-label={t('app.cameraTitle', 'Camera - capture the More AI window and save as PNG')}
            title={t('app.cameraTitle', 'Camera - capture the More AI window and save as PNG')}
            style={{ fontSize:'28px', background:'transparent', border:'1px solid var(--border-subtle)', color:'var(--text-primary)', padding:'2px 6px', borderRadius:6, cursor: cameraBusy ? 'wait' : 'pointer', opacity: cameraBusy ? 0.72 : 1, lineHeight:1, display:'inline-flex', alignItems:'center', justifyContent:'center', position:'relative', top:'-5px' }}
          >
            {cameraBusy ? '...' : '📷'}
          </button>
          {cameraStatus && <span className="camera-status" role="status">{cameraStatus}</span>}
          <UnifiedAgentBar onNavigate={tab => setActiveTab(tab as TabId)} />
          <button
            className="btn-about"
            onClick={() => setGoalScreenOpen(true)}
            title={t('app.homeScreenTitle', 'Home Screen - return to the launch screen to switch your workspace role and filter visible features')}
            style={{ fontSize: '0.78rem' }}
          >
            🏠 {t('app.homeScreen', 'Home Screen')}
          </button>
          {MODEL_AWARE_TABS.has(activeTab) && (
            <button
              className={`btn-brain${brainOpen ? ' btn-brain--active' : ''}`}
              onClick={() => { setBrainOpen(v => !v); setWorkflowPrefsOpen(false); }}
              title={t('app.brainTitle', 'Brain - open the Central Brain panel to orchestrate actions across all tabs and configure DugBee active intelligence')}
            >
              {t('app.brain', '🧠 Brain')}
            </button>
          )}
          {zombieAlert.length > 0 && (
            <button
              className="btn-zombie-alert"
              onClick={() => { goToSettings('services'); setZombieAlert([]); }}
              title={`A previous session left ${zombieAlert.length > 1 ? 'services' : 'a service'} running. Click to review and restart in one click.`}
            >
              ⚠ {zombieAlert.length > 1 ? `${zombieAlert.length} services` : portLabel(zombieAlert[0])} still running — click to fix
            </button>
          )}
          {/* Ollama status — only on tabs where local models are actually used */}
          {MODEL_AWARE_TABS.has(activeTab) && <div className="ollama-start-group">
            {!ollamaRunning && (
              <div className="ollama-parallel-stepper" title={t('app.ollamaParallelTitle', 'Concurrent model slots - number of Ollama requests that can run in parallel (OLLAMA_NUM_PARALLEL)')}>
                <button
                  className="ollama-step-btn"
                  onClick={() => setOllamaNumParallel(n => Math.max(1, n - 1))}
                  disabled={ollamaNumParallel <= 1}
                >−</button>
                <span className="ollama-step-val">{ollamaNumParallel}</span>
                <button
                  className="ollama-step-btn"
                  onClick={() => setOllamaNumParallel(n => Math.min(8, n + 1))}
                  disabled={ollamaNumParallel >= 8}
                >+</button>
              </div>
            )}
            <button
              className={`btn-ollama-toggle ${ollamaRunning ? 'btn-ollama--running' : ollamaAutoStarting ? 'btn-ollama--starting' : 'btn-ollama--stopped'}`}
              onClick={handleToggleOllama}
              disabled={ollamaToggling || ollamaAutoStarting || ollamaRestarting}
              title={ollamaRunning
                ? 'Stop Ollama Server'
                : ollamaAutoStarting
                  ? 'Ollama is starting automatically for this swarm…'
                  : `Start Ollama with ${ollamaNumParallel} concurrent slot${ollamaNumParallel !== 1 ? 's' : ''}`}
            >
              <span className="ollama-dot" />
              {ollamaAutoStarting
                ? 'Starting Ollama…'
                : ollamaToggling
                  ? '…'
                  : ollamaRunning
                    ? t('app.stopLocalServer', 'Stop Local Server')
                    : t('app.startLocalServer', 'Start Local Server')}
            </button>
            {/* Restart — only meaningful when Ollama is running or stale */}
            {(ollamaRunning || ollamaRestarting) && (
              <button
                className="btn-ollama-restart"
                onClick={handleRestartOllama}
                disabled={ollamaRestarting || ollamaToggling}
                title={t('app.ollamaRestartTitle', 'Restart the More AI-owned Ollama server')}
              >
                {ollamaRestarting ? '↺…' : '↺'}
              </button>
            )}
          </div>}
          {/* Coach 💡 button hidden — redundant with ⚡ Living Pipeline Insights (pipeline_optimization_proposals).
              WorkflowCoachPanel and workflow_coach.rs preserved for potential future implementation. */}

        </div>{/* end toolbar */}

        {/* ── Support panel — grid col 2, spans all rows ──
            Moved here (direct child of app-header-right) so that BeeStrip and
            toolbar only span grid col 1 (the nav-tab column width). Previously
            this was inside app-header-nav-row which caused the bee strip to be
            as wide as nav + support combined, pushing controls into the token
            counter area. ── */}
        <div className="app-header-support">
          {/* Left: savings meter — spans full height */}
          <SavingsMeter onDetails={() => setSavingsModalOpen(true)} />
          {/* Right: donation buttons stacked */}
          <div className="app-header-support__btns">
            <button
              className="btn-support btn-support--coffee"
              onClick={() => openUrl("https://buymeacoffee.com/dougtrier")}
              title={t('app.supportCoffeeTitle', 'Buy Me a Coffee - support Doug Trier continued development of More AI by Trier OS')}
            >
              ☕ {t('app.supportCoffee', 'Buy Me a Coffee')}
            </button>
            <button
              className="btn-support btn-support--github"
              onClick={() => openUrl("https://github.com/sponsors/DougTrier")}
              title={t('app.supportGithubTitle', 'GitHub Sponsors - sponsor More AI by Trier OS on GitHub to support development')}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14" aria-hidden="true" style={{flexShrink:0}}><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>
              {t('app.supportGithub', 'GitHub Sponsors')}
            </button>
          </div>
          {/* Bottom: token meters spanning full width */}
          <LiveTokenMeters />
          {/* Talk TO: brain selector — directly below token meters */}
          <TalkToSelector />
          {/* App utilities. COE activation lives only in the global command bar. */}
          <div className="app-header-support__links app-header-support__links--utilities">
            <button
              id="btn-about"
              className="btn-about"
              onClick={() => setAboutOpen(true)}
              aria-label={t('app.aboutAria', 'About More AI by Trier OS')}
              title={t('app.aboutTitle', 'About More AI by Trier OS - version info and credits')}
            >
              {t('app.about', 'About')}
            </button>
            <button
              className="btn-about btn-lang-picker"
              onClick={cycleLang}
              title={t('app.languageCycleTitle', 'Language: {{language}} - click to cycle').replace('{{language}}', LANGUAGES.find(l => l.code === lang)?.label ?? lang)}
              aria-label={t('app.languageCycleAria', 'Cycle language')}
            >
              {LANGUAGES.find(l => l.code === lang)?.flag ?? '🌐'}{' '}
              <span style={{ fontSize: '0.75rem', opacity: 0.8 }}>{lang.toUpperCase()}</span>
            </button>
            <button
              id="btn-manual"
              className="btn-about"
              onClick={() => setActiveTab('manual')}
              aria-label={t('app.manual', 'Manual')}
              title={t('app.manualTitleLong', 'Manual - open the full in-app documentation covering every feature')}
            >
              {t('app.manual', 'Manual')}
            </button>
            <OptimizationNotificationPanel onBadgeCountChange={setOptimizationBadgeCount} />
          </div>
        </div>
        </div>{/* end app-header-right */}
      </header>

      {/* ── Body ── */}
      {startupShellVisible && (
        <div className="first-run-progress-shell" role="status" data-testid="first-run-progress-shell">
          <div className="first-run-progress-shell__copy">
            <strong>Starting More AI</strong>
            <span>Loading the app shell first, then checking local models and setup readiness.</span>
          </div>
          <div className="first-run-progress-shell__steps" data-testid="startup-timing-phases">
            {startupPhases.map(phase => (
              <div
                key={phase.id}
                className={`first-run-progress-shell__step first-run-progress-shell__step--${phase.status}`}
                data-testid="startup-timing-phase"
                data-phase-id={phase.id}
              >
                <span>{phase.label}</span>
                <small>{phase.status === 'done' && phase.valueMs != null ? `${phase.valueMs}ms` : phase.status}</small>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="first-run-progress-shell__hide"
            onClick={() => setStartupShellDismissed(true)}
          >
            Hide
          </button>
        </div>
      )}

      {firstRunBootstrapNotice && (
        <div className="first-run-bootstrap-banner" role="status" data-testid="first-run-bootstrap-banner">
          <span>{firstRunNoticeText}</span>
          <button
            type="button"
            onClick={() => {
              setSettingsSection('models');
              setActiveTab('settings');
            }}
          >
            {t('app.localLlm', 'Local LLM')}
          </button>
          <button
            type="button"
            className="first-run-bootstrap-banner__dismiss"
            aria-label={t('app.dismissFirstRunAria', 'Dismiss first-run AI setup notice')}
            onClick={() => {
              setFirstRunBootstrapNotice('');
              setFirstRunBootstrapStatus(null);
            }}
          >
            x
          </button>
        </div>
      )}

      {keyStoreHealthVisible && keyStoreHealth && (
        <div className="key-store-health-banner" role="status" data-testid="key-store-health-banner">
          <span>
            API key storage is {keyStoreHealth.status}. {keyStoreHealth.degradedReason || 'Open Database Health for details before saving or using API provider keys.'}
          </span>
          <button
            type="button"
            onClick={() => {
              setSettingsSection('models');
              setActiveTab('settings');
            }}
          >
            Database Health
          </button>
          <button
            type="button"
            className="key-store-health-banner__dismiss"
            aria-label="Dismiss API key storage warning"
            onClick={() => setKeyStoreHealthDismissed(true)}
          >
            x
          </button>
        </div>
      )}

      <div className="app-body">
        <Suspense fallback={<div className="workspace-loading">{t('app.loadingWorkspace', 'Loading workspace...')}</div>}>
        <div style={{ display: activeTab === 'journal' ? 'block' : 'none', width: '100%', height: '100%' }}>
          {isTabMounted('journal') && <ThinkingTimeline />}
        </div>

        <div style={{ display: activeTab === 'p2p' ? 'block' : 'none', width: '100%', height: '100%' }}>
          {isTabMounted('p2p') && <P2PCollaborateWorkspace />}
        </div>

        <div style={{ display: activeTab === 'webview' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('webview') && <AIWebViewWorkspace />}
        </div>

        <div style={{ display: activeTab === 'colosseum' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('colosseum') && <ColosseumWorkspace />}
        </div>

        <div style={{ display: activeTab === 'briefing' ? 'block' : 'none', width: '100%', height: '100%' }}>
          {isTabMounted('briefing') && <DailyBriefingWorkspace />}
        </div>

        <div style={{ display: activeTab === 'editor' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('editor') && <VideoEditorWorkspace />}
        </div>

        <div style={{ display: activeTab === 'chat' ? 'block' : 'none', width: '100%', height: '100%' }}>
          {isTabMounted('chat') && (
            <ChatWorkspace
              onNavigateToSettings={() => goToSettings('models')}
              routingMode={routingMode}
              taskIntent={taskIntent}
              taskPriority={taskPriority}
              activeModules={activeModules}
              guidedMode={guidedMode}
              onExitGuidedMode={() => setGuidedMode(false)}
            />
          )}
        </div>

        <div style={{ display: activeTab === 'ide' ? 'block' : 'none', width: '100%', height: '100%' }}>
          {isTabMounted('ide') && <IdeWorkspace onNavigateToSettings={() => goToSettings('models')} isActiveTab={activeTab === 'ide'} />}
        </div>

        <div style={{ display: activeTab === 'ai' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }} className="app-ai-tab-container">
          {isTabMounted('ai') && (
            <>
              <div style={{ display: 'flex', gap: 2, padding: '8px 16px 0', borderBottom: '1px solid var(--color-border, #334155)', flexShrink: 0 }}>
                {(['registry', 'performance'] as const).map(sub => (
                  <button key={sub}
                    onClick={() => setAiSubTab(sub)}
                    style={{
                      padding: '6px 16px', fontSize: 13, fontWeight: 500, cursor: 'pointer',
                      background: aiSubTab === sub ? 'rgba(99,102,241,0.15)' : 'transparent',
                      color: aiSubTab === sub ? '#a5b4fc' : 'var(--color-text-secondary, #94a3b8)',
                      border: 'none', borderBottom: aiSubTab === sub ? '2px solid #6366f1' : '2px solid transparent',
                      borderRadius: '4px 4px 0 0', transition: 'all 0.15s',
                    }}>
                    {sub === 'registry' ? 'Model Registry' : 'Model Performance'}
                  </button>
                ))}
              </div>
              <div style={{ flex: 1, overflow: 'hidden' }}>
                {aiSubTab === 'registry' ? <ModelRegistry /> : <ModelPerformancePanel />}
              </div>
            </>
          )}
        </div>

        <div style={{ display: activeTab === 'music' ? 'block' : 'none', width: '100%', height: '100%' }}>
          {isTabMounted('music') && <MusicWorkspace isActive={activeTab === 'music'} initialGpus={gpuVram ?? undefined} />}
        </div>

        <div style={{ display: activeTab === 'voice' ? 'block' : 'none', width: '100%', height: '100%' }}>
          {isTabMounted('voice') && <VoiceWorkspace />}
        </div>

        <div style={{ display: activeTab === 'skills' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('skills') && <SkillBuilderWorkspace />}
        </div>

        <div style={{ display: activeTab === 'growth' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('growth') && <GrowthWorkspace />}
        </div>

        {isTabMounted('emailrep') && (
          <div style={{ display: activeTab === 'emailrep' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
            <EmailReputationWorkspace />
          </div>
        )}


        <div style={{ display: activeTab === 'knowledge' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('knowledge') && <KnowledgeWorkspace />}
        </div>

        <div style={{ display: activeTab === 'translation' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('translation') && <TranslationWorkspace />}
        </div>

        <div style={{ display: activeTab === 'bridge' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('bridge') && <BridgeWorkspace />}
        </div>

        <div style={{ display: activeTab === 'mcp' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('mcp') && <McpWorkspace />}
        </div>

        {activeTab === 'metrics' && (
          <div style={{ width: '100%', height: '100%' }}>
            <MetricsWorkspace />
          </div>
        )}

        {activeTab === 'openrouter' && (
          <div style={{ width: '100%', height: '100%' }}>
            <OpenRouterWorkspace />
          </div>
        )}

        {activeTab === 'settings' && (
          <div style={{ width: '100%', height: '100%' }}>
            <SettingsWorkspace
              initialSection={settingsSection}
              onNavigate={(tab) => setActiveTab(tab as TabId)}
              gpuVram={gpuVram ?? []}
            />
          </div>
        )}

        <div style={{ display: activeTab === 'orchestra' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('orchestra') && <OrchestraModeWorkspace />}
        </div>

        <div style={{ display: activeTab === 'swarm' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('swarm') && <SwarmModeWorkspace />}
        </div>

        <div style={{ display: activeTab === 'execution' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('execution') && <ExecutionIntelligenceWorkspace />}
        </div>

        <div style={{ display: activeTab === 'scheduler' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('scheduler') && <SchedulerWorkspace />}
        </div>

        <div style={{ display: activeTab === 'agent' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('agent') && <UnifiedAgentWorkspace onNavigate={tab => setActiveTab(tab as TabId)} />}
        </div>

        <div style={{ display: activeTab === 'agents' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('agents') && <AgentsHubWorkspace onNavigate={tab => setActiveTab(tab as TabId)} />}
        </div>

        {activeTab === 'catalog' && (
          <div style={{ width: '100%', height: '100%' }}>
            <CatalogWorkspace />
          </div>
        )}

        <div style={{ display: activeTab === 'apps' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('apps') && <ExternalAppsWorkspace />}
        </div>

        <div style={{ display: activeTab === 'multiapp' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('multiapp') && <MultiAppPipelineWorkspace />}
        </div>

        <div style={{ display: activeTab === 'adversary' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('adversary') && <AdversaryWorkspace />}
        </div>

        {isTabMounted('webagent') && (
          <div style={{ display: activeTab === 'webagent' ? 'flex' : 'none', flex: 1, overflow: 'hidden' }}>
            <BrowserWorkspace />
          </div>
        )}

        <div style={{ display: activeTab === 'folderwatchers' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('folderwatchers') && <FolderWatcherWorkspace />}
        </div>

        <div style={{ display: activeTab === 'playbooks' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('playbooks') && <PlaybooksWorkspace />}
        </div>

        <div style={{ display: activeTab === 'docextractor' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('docextractor') && <DocExtractorWorkspace />}
        </div>

        <div style={{ display: activeTab === 'piceditor' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('piceditor') && <PictureEditorWorkspace />}
        </div>

        <div style={{ display: activeTab === 'doccreator' ? 'flex' : 'none', flexDirection: 'column', width: '100%', height: '100%' }}>
          {isTabMounted('doccreator') && <DocCreatorWorkspace />}
        </div>

        <div data-manual-tab style={{ display: activeTab === 'manual' ? 'flex' : 'none', width: '100%', height: '100%' }}>
          {isTabMounted('manual') && (
            <ManualWorkspace
              activeTabContext={previousTabRef.current}
              isActive={activeTab === 'manual'}
              onNavigate={(tab, section) => {
                if (section) { goToSettings(section as SettingsSection); }
                else { setActiveTab(tab as TabId); }
              }}
            />
          )}
        </div>
        </Suspense>
        
        {/* WorkflowCoachPanel hidden — see Coach button comment above */}
      </div>

      {/* ── About modal ── */}
      <AboutModal isOpen={aboutOpen} onClose={() => setAboutOpen(false)} />

      {coeStartupWelcome?.shouldShow && createPortal(
        <div
          className="coe-startup-welcome"
          data-testid="coe-startup-welcome"
          onClick={() => dismissCoeStartupWelcome('outside-click')}
        >
          <section
            className="coe-startup-welcome__panel"
            role="dialog"
            aria-modal="true"
            aria-label="DugBee startup welcome"
            onClick={event => event.stopPropagation()}
          >
            <div className="coe-startup-welcome__header">
              <div>
                <span className="coe-startup-welcome__eyebrow">DugBee Welcome</span>
                <h2>{coeStartupWelcome.title}</h2>
              </div>
              <button
                type="button"
                className="coe-startup-welcome__close"
                onClick={() => dismissCoeStartupWelcome('close-button')}
                aria-label="Dismiss DugBee welcome"
              >
                x
              </button>
            </div>
            <div className="coe-startup-welcome__body">
              {coeStartupWelcome.body.map((line, index) => (
                <p key={`${line}-${index}`}>{line}</p>
              ))}
              {coeStartupWelcome.summary.length > 0 && (
                <ul className="coe-startup-welcome__summary" data-testid="coe-startup-returning-context">
                  {coeStartupWelcome.summary.map((line, index) => (
                    <li key={`${line}-${index}`}>{line}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="coe-startup-welcome__choices">
              {coeStartupWelcome.choices.map(choice => (
                <button
                  key={choice.id}
                  type="button"
                  className="coe-startup-welcome__choice"
                  onClick={() => handleCoeStartupChoice(choice.id)}
                  title={choice.description}
                  data-testid={`coe-startup-choice-${choice.id}`}
                >
                  {choice.label}
                </button>
              ))}
            </div>
            <div className="coe-startup-welcome__footer">
              <span>COE is active for context and guidance. It will not act until you ask.</span>
              <button
                type="button"
                className="coe-startup-welcome__quiet"
                onClick={() => {
                  writeAppStorage(COE_STARTUP_QUIET_MODE_KEY, 'true');
                  dismissCoeStartupWelcome('quiet-mode');
                  setCoeCommandNotice('Startup quiet mode is on. COE stays active in the command bar.');
                }}
                data-testid="coe-startup-quiet-mode"
              >
                Quiet startup
              </button>
            </div>
          </section>
        </div>,
        document.body
      )}

      {/* ── Goal Entry Screen (UX-8) ── */}
      {goalScreenOpen && createPortal(
        <GoalEntryScreen
          onSelect={(tab, roleId) => {
            setActiveRole(roleId);
            try { localStorage.setItem('more_ai_role', roleId); } catch {}
            setGoalScreenOpen(false);
            setActiveTab(tab as TabId);
          }}
          onDismiss={(permanent) => {
            setGoalScreenOpen(false);
            if (permanent) {
              try {
                localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
                if (!localStorage.getItem('more_ai_role')) {
                  setActiveRole('everything');
                  localStorage.setItem('more_ai_role', 'everything');
                }
              } catch {}
            }
          }}
        />,
        document.body
      )}

      {/* ── Workflow Preferences — portalled to body to escape app-shell stacking context ── */}
      {createPortal(
        <WorkflowPrefsPanel
          isOpen={workflowPrefsOpen}
          onClose={() => setWorkflowPrefsOpen(false)}
          routingMode={routingMode}
          onRoutingModeChange={setRoutingMode}
          taskIntent={taskIntent}
          onTaskIntentChange={setTaskIntent}
          taskPriority={taskPriority}
          onTaskPriorityChange={setTaskPriority}
          activeModules={activeModules}
          onModuleToggle={handleModuleToggle}
        />,
        document.body
      )}

      {/* ── Central Brain — portalled to body to escape app-shell stacking context ── */}
      {brainOpen && createPortal(
        <Suspense fallback={null}>
          <BrainPanel
            isOpen={brainOpen}
            onClose={() => setBrainOpen(false)}
            onNavigate={tab => { setActiveTab(tab as TabId); setBrainOpen(false); }}
          />
        </Suspense>,
        document.body
      )}

      <VramGuardToasts />
      <PortHealthToast />
      <ResizeSizeIndicator />

      {/* ── Savings proof popup (opens from SavingsMeter badge click) ── */}
      {savingsModalOpen && (
        <div
          className="savings-modal-overlay"
          onClick={() => setSavingsModalOpen(false)}
        >
          <div
            className="savings-modal-panel"
            onClick={e => e.stopPropagation()}
          >
            <div className="savings-modal-head">
              <span className="savings-modal-title">💰 AI Work Ledger — Savings Proof</span>
              <button
                className="savings-modal-close"
                onClick={() => setSavingsModalOpen(false)}
                title="Close"
              >
                ✕
              </button>
            </div>
            <div className="savings-modal-body">
              <Suspense fallback={<div className="workspace-loading">Loading savings proof...</div>}>
                <WorkLedgerPanel showDonate={false} />
              </Suspense>
            </div>
          </div>
        </div>
      )}

      {/* ── COE info modal — portalled to body so it clears all panel stacking contexts ── */}
      {coeInfoOpen && createPortal(
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 2147483647,
            background: 'rgba(0,0,0,0.72)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontFamily: 'inherit',
          }}
          onClick={() => setCoeInfoOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="COE information"
            data-testid="coe-info-modal"
            style={{
              position: 'relative',
              background: '#0d0d0d',
              border: '1px solid rgba(239,68,68,0.30)',
              borderRadius: 14,
              padding: '28px 30px 24px',
              width: 'min(540px, 92vw)',
              maxHeight: '85vh',
              overflowY: 'auto',
              boxShadow: '0 0 40px 8px rgba(220,38,38,0.14), 0 8px 40px rgba(0,0,0,0.65)',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Close button — top-right corner */}
            <button
              onClick={() => setCoeInfoOpen(false)}
              style={{
                position: 'absolute', top: 14, right: 14,
                background: 'rgba(255,255,255,0.07)', border: '1px solid #444',
                borderRadius: 6, color: '#aaa', fontSize: 16,
                width: 30, height: 30, cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                lineHeight: 1,
              }}
              title="Close"
            >✕</button>

            {/* Title row */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18, paddingRight: 36 }}>
              <span style={{ fontSize: 22 }}>⚡</span>
              <span style={{ fontSize: 17, fontWeight: 700, color: '#f87171' }}>COE - Cognitive Operating Environment</span>
            </div>

            <p style={{ fontSize: 13, lineHeight: 1.75, color: '#ccc', marginBottom: 16 }}>
              COE is the app-wide companion layer for More AI. When COE is on, it follows the surface you are using and adds screen-aware context to DugBee, so you can use COE by <strong style={{ color: '#fff' }}>voice or typing</strong>.
            </p>

            <div style={{ fontSize: 11, fontWeight: 700, color: '#666', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>What COE does</div>
            <ul style={{ margin: '0 0 16px', paddingLeft: 18, fontSize: 12.5, lineHeight: 2.1, color: '#ccc' }}>
              <li>Works by <strong>voice or typing</strong>: speak to DugBee, or type in the DugBee Ask box.</li>
              <li>Powered by <strong>DugBee's voice channel</strong>: DugBee is the voice and typing doorway; COE adds app-wide awareness.</li>
              <li>Follows your current surface across Chat, IDE, Music, Web, Collaborate, Create, and Platform.</li>
              <li>Can answer "what am I looking at," "what can I do here," and "where is this button?" using human-facing names.</li>
              <li>Can guide you visually when COE is on by pointing the AI cursor at relevant UI elements.</li>
            </ul>

            <div style={{ fontSize: 11, fontWeight: 700, color: '#666', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>Choose who COE is</div>
            <p style={{ fontSize: 12.5, lineHeight: 1.75, color: '#ccc', margin: '0 0 16px' }}>
              COE can inherit the current <strong style={{ color: '#fff' }}>Talk To</strong> model or use a dedicated <strong style={{ color: '#fff' }}>COE Brain</strong>. The COE Brain controls live directly under Talk To and use the same local, API, catalog, and bridge model list.
            </p>

            <div style={{ fontSize: 11, fontWeight: 700, color: '#666', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>Permission modes</div>
            <ul style={{ margin: '0 0 16px', paddingLeft: 18, fontSize: 12.5, lineHeight: 2.0, color: '#ccc' }}>
              <li><strong style={{ color: '#fff' }}>Ask:</strong> answer questions and explain the current screen.</li>
              <li><strong style={{ color: '#fff' }}>Guide:</strong> point to controls and walk you through steps.</li>
              <li><strong style={{ color: '#fff' }}>Draft:</strong> prepare text, code, lyrics, or document content without applying it.</li>
              <li><strong style={{ color: '#fff' }}>Do:</strong> perform a governed action only after confirmation.</li>
              <li><strong style={{ color: '#fff' }}>Play:</strong> act as an opponent, teammate, coach, narrator, or rules explainer without changing app settings.</li>
            </ul>

            <div style={{ background: 'rgba(220,38,38,0.07)', border: '1px solid rgba(239,68,68,0.22)', borderRadius: 8, padding: '10px 14px', fontSize: 12.5, color: '#ccc', lineHeight: 1.65, marginBottom: 20 }}>
              <strong style={{ color: '#f87171' }}>⚡ When COE is ON:</strong> DugBee stays your communication channel, while COE keeps the active screen, visible controls, and permission mode in context.
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button
                onClick={() => { toggleCoe(); setCoeInfoOpen(false); }}
                style={{
                  flex: 1, padding: '9px 0', borderRadius: 7, fontSize: 13, fontWeight: 700,
                  background: coeActive ? 'rgba(255,255,255,0.08)' : '#dc2626',
                  color: coeActive ? '#ccc' : '#fff',
                  border: coeActive ? '1px solid #555' : 'none',
                  cursor: 'pointer',
                }}
              >
                {coeActive ? '○ Turn COE Off' : '⚡ Turn COE On'}
              </button>
              <button
                onClick={() => setCoeInfoOpen(false)}
                style={{
                  padding: '9px 20px', borderRadius: 7, fontSize: 13,
                  background: 'rgba(255,255,255,0.07)', color: '#bbb',
                  border: '1px solid #444', cursor: 'pointer',
                }}
              >Close</button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

export default function App() {
  return (
    <UIContextProvider>
      <BrainProvider>
        <AppInner />
      </BrainProvider>
    </UIContextProvider>
  );
}
