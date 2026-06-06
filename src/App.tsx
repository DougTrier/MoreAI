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

import { Suspense, lazy, useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';
import logo from './assets/logo.png';
import AboutModal from './components/AboutModal';
import UnifiedAgentBar from './components/UnifiedAgentBar';
import OptimizationNotificationPanel from './components/OptimizationNotificationPanel';
import { getRoleById, type RoleId } from './lib/roles';
import { BrainProvider, useBrainAction } from './lib/brainContext';
import { UIContextProvider, useUIContext, SHOW_WORKFLOW_PREFS, type UIContextId } from './lib/uiContext';
import NegotiationOverlay from './components/NegotiationPanel';
import TokenNegotiationModal from './components/TokenNegotiationModal';
import { useGuidedMode } from './lib/guidedMode';
import GoalEntryScreen from './components/GoalEntryScreen';
import WorkflowPrefsPanel from './components/WorkflowPrefsPanel';
import LiveTokenMeters from './components/LiveTokenMeters';
import TalkToSelector from './components/TalkToSelector';
import type { RoutingMode, TaskIntent, TaskPriority } from './types/workflow';
import { useTranslation } from './i18n';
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
type SettingsSection = 'governance' | 'models' | 'performance' | 'services' | 'terminal' | 'autonomy';
type CategoryId = 'create' | 'build' | 'grow' | 'platform';

interface NavTab { id: TabId; label: string; sub: string; title: string; }
interface NavCategory { id: CategoryId; label: string; tabs: NavTab[]; }

// Tabs where Brain, instance count, and Local Server are contextually relevant.
// On all other tabs these controls are hidden to reduce toolbar noise.
const MODEL_AWARE_TABS = new Set<TabId>([
  'chat', 'ide', 'orchestra', 'swarm', 'music', 'voice', 'growth', 'multiapp', 'skills', 'doccreator', 'piceditor',
]);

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
        { id: 'music',        label: t('app.tab.music', 'Music'),              sub: t('app.tab.musicSub', 'Music Studio'),            title: 'Generate AI music and audio using local or cloud models'                  },
        { id: 'voice',        label: t('app.tab.voice', 'Voice'),              sub: t('app.tab.voiceSub', 'Voice Studio'),            title: 'Clone voices, generate speech, and manage voice profiles'                  },
        { id: 'editor',       label: 'Video Editor',                           sub: 'Session Polish',                                 title: 'AI-assisted video editor for polishing and publishing recorded sessions' },
        { id: 'piceditor',    label: 'Picture Editor',                         sub: 'Image Studio',                                   title: 'Simple image editor: crop, text, adjustments, resize, 50+ platform presets' },
        { id: 'growth',       label: t('app.tab.growth', 'Grow Content'),      sub: t('app.tab.growthSub', 'Growth Engine'),          title: 'SEO pipelines, content repurposing, quality scoring, distribution packages' },
        { id: 'doccreator',   label: 'Doc Creator',                            sub: 'Documents & Diagrams',                           title: 'AI-driven document and schematic creator with multi-profile PIN protection' },
        { id: 'docextractor', label: t('app.tab.docextractor', 'Doc Extractor'), sub: t('app.tab.docextractorSub', 'Folder → Excel'), title: 'Extract structured data from documents into Excel spreadsheets'            },
      ],
    },
    {
      id: 'build', label: t('app.cat.build', 'Build'),
      tabs: [
{ id: 'ide',        label: t('app.tab.ide', 'Write Code'),       sub: t('app.tab.ideSub', 'AI IDE'),                    title: 'AI-assisted code editor with file explorer, terminal, and multi-model coding assistant' },
        { id: 'skills',     label: t('app.tab.skills', 'Build a Skill'), sub: t('app.tab.skillsSub', 'Skill Builder'),          title: 'Build, validate, compile, and run reusable AI Skill programs'             },
{ id: 'orchestra',  label: t('app.tab.orchestra', 'Orchestra'),  sub: t('app.tab.orchestraSub', 'Sequential Roles'),   title: 'Four specialised agents — Researcher, Writer, Critic, Publisher — run sequentially, each building on the last' },
        { id: 'swarm',      label: t('app.tab.swarm', 'Swarm Mode'),     sub: t('app.tab.swarmSub', '20+ Parallel'),           title: 'Decompose a goal into 2–20+ parallel agent branches; Conductor merges; Verifier scores' },
        { id: 'scheduler',  label: t('app.tab.scheduler', 'Scheduler'),  sub: t('app.tab.schedulerSub', 'Calendar & Cron'),   title: 'Schedule workflows on a recurring cron expression; model-update policy, approval gates, circuit breaker' },
        { id: 'multiapp',   label: t('app.tab.multiapp', 'Multi-App'),   sub: t('app.tab.multiappSub', 'Pipeline Engine'),    title: 'Chain internal workers and external apps into governed, SHA-256-hashed workflows (Phase 31)' },
        { id: 'folderwatchers', label: 'Folder Watchers', sub: 'Automated Drops', title: 'Automated pipelines from local file system drops' },
        { id: 'playbooks',     label: t('app.tab.playbooks', 'Playbooks'),       sub: t('app.tab.playbooksSub', 'YAML Smart Contracts'), title: 'Self-optimizing YAML playbooks — compile, analyze, and auto-parallelize execution plans (Phase 6)' },
      ],
    },
    // GROW category hidden — see _archive/Hidden Future Workspaces.md to restore
    {
      id: 'platform', label: t('app.cat.platform', 'Platform'),
      tabs: [
        { id: 'agents',   label: t('app.tab.agents', 'Agents LLM/API'), sub: t('app.tab.agentsSub', 'Connections'),  title: 'Configure AI model connections, MCP tools, bridge nodes, and external apps' },
        { id: 'catalog',  label: t('app.tab.catalog', 'Catalog'),       sub: t('app.tab.catalogSub', 'Model Index'), title: 'Unified curated catalog of all supported API models with pricing and capabilities' },
        { id: 'settings', label: t('app.tab.settings', 'Settings'),     sub: '',                                     title: 'Manage API keys, local models, services, and application preferences'    },
        { id: 'emailrep', label: t('app.tab.emailrep', 'Email Reputation'), sub: t('app.tab.emailrepSub', 'DMARC Monitor'), title: 'Local-first DMARC monitoring, domain reputation scoring, and email authentication analysis. Free and built in.' },
        { id: 'manual',   label: t('app.tab.manual', 'Manual'),         sub: '',                                     title: 'User manual and documentation'                                           },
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
  // ── Global COE (Cognitive Operating Environment) toggle ──
  // Stored in localStorage so IdeWorkspace + any future consumer can read it.
  // A storage event broadcasts the change to all components on change.
  const [coeActive, setCoeActiveRaw] = useState<boolean>(() => {
    try { return localStorage.getItem('coe_active') === 'true'; } catch { return false; }
  });
  const [coeInfoOpen, setCoeInfoOpen] = useState(false);

  // Persist navigation state so the app survives a refresh
  useEffect(() => { try { localStorage.setItem('app_active_tab', activeTab); } catch {} }, [activeTab]);
  useEffect(() => { try { localStorage.removeItem('app_mounted_tabs'); } catch {} }, []);
  useEffect(() => { try { localStorage.setItem('app_ai_sub_tab', aiSubTab); } catch {} }, [aiSubTab]);
  useEffect(() => { try { localStorage.setItem('app_expanded_cat', expandedCat ?? ''); } catch {} }, [expandedCat]);
  useEffect(() => { try { localStorage.setItem('app_settings_section', settingsSection); } catch {} }, [settingsSection]);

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
    setCoeActiveRaw(v => {
      const next = !v;
      try { localStorage.setItem('coe_active', String(next)); } catch {}
      // Notify IdeWorkspace + any listener without prop drilling
      window.dispatchEvent(new StorageEvent('storage', { key: 'coe_active', newValue: String(next) }));
      return next;
    });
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

  // First-run detection — navigate to Settings → Local LLM on first launch.
  // GPU detection runs in parallel so VRAM data is ready before the user opens any tab.
  useEffect(() => {
    invoke<{ name: string; dedicated_mb: number; source: string }[]>('get_vram_detail')
      .then(setGpuVram)
      .catch(() => {});

    invoke<boolean>('is_onboarding_completed').then(done => {
      if (!done) {
        setSettingsSection('models');
        setActiveTab('settings');
        invoke('set_onboarding_completed').catch(() => {});
      }
    }).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [ollamaRestarting, setOllamaRestarting] = useState(false);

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
              title="Chat — send prompts to one or more AI models simultaneously"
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
                  title="Build — AI IDE, Skill Builder, Swarm, Scheduler, and automation workspaces"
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
              title="AI Colosseum — calibrate AI agents through competitive games and cognitive pressure testing"
            >
              {t('app.tab.colosseum', 'AI Colosseum')}
            </button>
            {/* AI Web */}
            <button
              className={`app-cat-pill${activeTab === 'webview' ? ' app-cat-pill--active' : ''}`}
              onClick={() => { setActiveTab('webview'); setExpandedCat(null); }}
              title="AI WebView — shared browser where you and the AI co-navigate the web together"
            >
              {t('app.tab.webview', 'AI WebView')}
            </button>
            {/* Collaborate */}
            <button
              className={`app-cat-pill${activeTab === 'p2p' ? ' app-cat-pill--active' : ''}`}
              onClick={() => { setActiveTab('p2p'); setExpandedCat(null); }}
              title="Collaborate — real-time encrypted P2P session with human chat and shared agent chat"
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
                  title="Create — Music Studio, Voice Studio, Video Editor, Doc Extractor, and Growth Engine"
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
                  title="Platform — AI connections, model catalog, settings, and infrastructure"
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
                ? [{ id: 'colosseum', label: '🏛️ AI Colosseum', sub: 'Cognitive Arena', title: 'AI Colosseum — calibrate AI agents through competitive games and cognitive pressure testing' }] as NavTab[]
                : activeTab === 'p2p'
                ? [{ id: 'p2p', label: t('app.tab.p2p', 'Collaborate'), sub: 'P2P Session', title: 'Collaborate — real-time encrypted P2P session with human chat and shared agent chat' }] as NavTab[]
                : activeTab === 'webview'
                ? [{ id: 'webview', label: t('app.tab.webview', 'AI WebView'), sub: 'Shared Browser', title: 'AI WebView — shared browser where you and the AI co-navigate the web together' }] as NavTab[]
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
            title="Today's Brief — AI-generated summary of your app activity, pending runs, and daily context"
          >
            ☀ Today's Brief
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
              title="Workflow Preferences — configure routing mode, intent, priority, and modules"
            >
              {t('app.workflowPrefs', '⚙️ Workflow Prefs')}
            </button>
          )}
          <StreamingToolbar />
          {/* IMG-2-5: Global camera icon — between Record and Tell it what you want */}
          <button
            onClick={async () => {
              try {
                const { invoke } = await import('@tauri-apps/api/core');
                const path = await invoke<string>('capture_app_window');
                const { save } = await import('@tauri-apps/plugin-dialog');
                const savePath = await save({ title:'Save Screenshot', defaultPath:'screenshot.png', filters:[{name:'PNG',extensions:['png']}] }) as string|null;
                if (savePath) {
                  const { copyFile } = await import('@tauri-apps/plugin-fs');
                  await copyFile(path, savePath);
                }
              } catch (e) { console.error('Capture failed:', e); }
            }}
            title="Camera — capture the More AI window and save as PNG"
            style={{ fontSize:'28px', background:'transparent', border:'1px solid var(--border-subtle)', color:'var(--text-primary)', padding:'2px 6px', borderRadius:6, cursor:'pointer', lineHeight:1, display:'inline-flex', alignItems:'center', justifyContent:'center', position:'relative', top:'-5px' }}
          >
            📷
          </button>
          <UnifiedAgentBar onNavigate={tab => setActiveTab(tab as TabId)} />
          <button
            className="btn-about"
            onClick={() => setGoalScreenOpen(true)}
            title="Home Screen — return to the launch screen to switch your workspace role and filter visible features"
            style={{ fontSize: '0.78rem' }}
          >
            🏠 Home Screen
          </button>
          {MODEL_AWARE_TABS.has(activeTab) && (
            <button
              className={`btn-brain${brainOpen ? ' btn-brain--active' : ''}`}
              onClick={() => { setBrainOpen(v => !v); setWorkflowPrefsOpen(false); }}
              title="Brain — open the Central Brain panel to orchestrate actions across all tabs and configure DugBee's active intelligence"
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
              <div className="ollama-parallel-stepper" title="Concurrent model slots — number of Ollama requests that can run in parallel (OLLAMA_NUM_PARALLEL)">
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
                title="Kill and restart Ollama (clears stale state)"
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
              title="Buy Me a Coffee — support Doug Trier's continued development of More AI by Trier OS"
            >
              ☕ Buy Me a Coffee
            </button>
            <button
              className="btn-support btn-support--github"
              onClick={() => openUrl("https://github.com/sponsors/DougTrier")}
              title="GitHub Sponsors — sponsor More AI by Trier OS on GitHub to support development"
            >
              <svg viewBox="0 0 24 24" fill="currentColor" width="14" height="14" aria-hidden="true" style={{flexShrink:0}}><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>
              GitHub Sponsors
            </button>
          </div>
          {/* Bottom: token meters spanning full width */}
          <LiveTokenMeters />
          {/* Talk TO: brain selector — directly below token meters */}
          <TalkToSelector />
          {/* About + COE toggle — same row */}
          <div className="app-header-support__links" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              id="btn-about"
              className="btn-about"
              onClick={() => setAboutOpen(true)}
              aria-label="About More AI by Trier OS"
              title="About More AI by Trier OS — version info and credits"
            >
              {t('app.about', 'About')}
            </button>
            {/* ── Global COE toggle — right of About ── */}
            <button
              id="btn-coe"
              className={`btn-about${coeActive ? ' ide-coe-toggle--active' : ''}`}
              onClick={toggleCoe}
              title={coeActive
                ? 'COE ON — AI companion traverses the full app with you. Click to disable.'
                : 'COE — Cognitive Operating Environment. Turn on to have your AI spokesperson accompany you across every tab.'}
            >
              {coeActive ? '⚡ COE' : '○ COE'}
            </button>
            <button
              title="COE info — learn what the Cognitive Operating Environment does and how to use it"
              onClick={() => setCoeInfoOpen(true)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#888', fontSize: 13, padding: '2px 3px', lineHeight: 1, opacity: 0.7 }}
            >ℹ️</button>
          </div>
          {/* COE info modal — rendered via portal so it always sits above all panels */}
          {/* Language + Manual — moved from toolbar */}
          <div className="app-header-support__links">
            <button
              className="btn-about btn-lang-picker"
              onClick={cycleLang}
              title={`${t('common.language', 'Language')}: ${LANGUAGES.find(l => l.code === lang)?.label ?? lang} — click to cycle`}
              aria-label="Cycle language"
            >
              {LANGUAGES.find(l => l.code === lang)?.flag ?? '🌐'}{' '}
              <span style={{ fontSize: '0.75rem', opacity: 0.8 }}>{lang.toUpperCase()}</span>
            </button>
            <button
              id="btn-manual"
              className="btn-about"
              onClick={() => setActiveTab('manual')}
              aria-label="Manual"
              title="Manual — open the full in-app documentation covering every feature"
            >
              {t('app.manual', 'Manual')}
            </button>
            <OptimizationNotificationPanel onBadgeCountChange={setOptimizationBadgeCount} />
          </div>
        </div>
        </div>{/* end app-header-right */}
      </header>

      {/* ── Body ── */}
      <div className="app-body">
        <Suspense fallback={<div className="workspace-loading">Loading workspace...</div>}>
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

      {/* ── Goal Entry Screen (UX-8) ── */}
      {goalScreenOpen && (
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
        />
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
              <span style={{ fontSize: 17, fontWeight: 700, color: '#f87171' }}>COE — Cognitive Operating Environment</span>
            </div>

            <p style={{ fontSize: 13, lineHeight: 1.75, color: '#ccc', marginBottom: 16 }}>
              COE turns your selected AI spokesperson into a <strong style={{ color: '#fff' }}>persistent companion</strong> that travels with you across every part of the application. It sees what you see, knows which tab you're in, and can guide, assist, or collaborate in real time.
            </p>

            <div style={{ fontSize: 11, fontWeight: 700, color: '#666', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>What COE does</div>
            <ul style={{ margin: '0 0 16px', paddingLeft: 18, fontSize: 12.5, lineHeight: 2.1, color: '#ccc' }}>
              <li>Follows you across <strong>every tab</strong> — Chat, IDE, Music, Web, Collaborate</li>
              <li>Speaks when you switch tabs: <em>"What would you like to do here?"</em> — once, not repeatedly</li>
              <li>In the IDE: knows your active file, cursor line, running agent, and last agent message</li>
              <li>Feeds live context into every AI turn so the agent always knows where you are</li>
              <li>Voice-connected — your spokesperson communicates through DugBee's voice channel</li>
              <li>Can guide you visually — AI cursor points to relevant UI elements when helping</li>
            </ul>

            <div style={{ background: 'rgba(220,38,38,0.07)', border: '1px solid rgba(239,68,68,0.22)', borderRadius: 8, padding: '10px 14px', fontSize: 12.5, color: '#ccc', lineHeight: 1.65, marginBottom: 20 }}>
              <strong style={{ color: '#f87171' }}>⚡ When COE is ON:</strong> your spokesperson is always present. You code together, browse together, make music together — the AI is a genuine collaborator, not a tool you pick up and put down.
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
