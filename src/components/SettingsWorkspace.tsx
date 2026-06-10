// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback, useRef, type CSSProperties } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import SocialPanel from './SocialPanel';
import ReasoningMemoryPanel from './ReasoningMemoryPanel';
import SimulationPreferencesPanel from './SimulationPreferencesPanel';
import DigitalTwinPanel from './DigitalTwinPanel';
import { NegotiationPreferencesPanel } from './NegotiationPanel';
import AuditChainPanel from './AuditChainPanel';
import HardwareVisionPanel from './HardwareVisionPanel';
import SchemaExtractorPanel from './SchemaExtractorPanel';
import LegacyProtocolPanel from './LegacyProtocolPanel';
import HardwareBridgePanel from './HardwareBridgePanel';
import FirmwareRevivalPanel from './FirmwareRevivalPanel';
import { useTranslation } from '../i18n';
import SwarmGatePanel from './SwarmGatePanel';
import GovernancePack from './Governance/GovernancePanel';
import ModelHealthPanel from './ModelHealthPanel';
import './SettingsWorkspace.css';
import { OLLAMA_BASE_URL } from '../lib/constants';
import BitNetModelBrowser from './BitNetModelBrowser';
import ValueLedgerWorkspace from './ValueLedgerWorkspace';
import { P2PSettingsPanel } from './P2PSettingsPanel';
import {
  COE_LOCATION_CONTEXT_EVENT,
  normalizeLocationProfile,
  type SavedLocationProfile,
} from '../lib/coeLocationContext';
import {
  COE_ACTIVE_STORAGE_KEY,
  COE_STARTUP_QUIET_MODE_KEY,
} from '../lib/coeStartupWelcomeContract';

// ── Types ────────────────────────────────────────────────────────────────────


interface PullProgress {
  model: string;
  status: string;
  total: number | null;
  completed: number | null;
  percent: number | null;
  done: boolean;
  error: string | null;
}

interface HfProgress {
  model_id: string;
  filename: string;
  file_index: number;
  file_count: number;
  bytes_downloaded: number;
  total_bytes: number;
  percent: number;
  done: boolean;
  error: string | null;
}

// ── Dynamic model catalogue (DB-backed) ──────────────────────────────────────

interface CatalogueModel {
  id: string;
  category: string;
  label: string;
  description: string;
  size_label: string;
  source: 'ollama' | 'huggingface';
  hf_repo: string | null;
  ollama_name: string | null;
  downloads: number;
  last_refreshed: string | null;
  pinned: number;
  runtime_target: string;
  capability_tags: string[];
  input_modalities: string[];
  output_modalities: string[];
  download_size_bytes: number | null;
  installed_size_bytes: number | null;
  minimum_ram_mb: number | null;
  recommended_ram_mb: number | null;
  minimum_vram_mb: number | null;
  recommended_vram_mb: number | null;
  minimum_disk_gb: number | null;
  requires_gpu: boolean;
  cpu_supported: boolean;
  best_for: string[];
  quality_tier: string;
  source_url: string | null;
  license_notes: string | null;
  last_verified_at: string | null;
  deprecation_status: string;
  recommended_replacement: string | null;
  refresh_source_url: string | null;
  manifest_source: string;
}

const CATEGORY_ORDER = [
  'Chat Models',
  'Image Generation',
  'Document Creation',
  'Code Creation',
  'Video Generation',
  'Music Generation',
];

const CATEGORY_ICONS: Record<string, string> = {
  'Chat Models':       '💬',
  'Image Generation':  '🎨',
  'Document Creation': '📄',
  'Code Creation':     '💻',
  'Video Generation':  '🎬',
  'Music Generation':  '🎵',
};

const CATEGORY_NOTES: Record<string, string> = {
  'Image Generation': 'Requires ComfyUI or Automatic1111 with an OpenAI-compatible API — point Settings → Local Server at your backend.',
  'Video Generation': 'Requires ComfyUI with video nodes — point Settings → Local Server at your backend.',
  'Music Generation': 'Requires AudioCraft or a compatible audio backend — point Settings → Local Server at your backend.',
};

// ── Governance panel ──────────────────────────────────────────────────────────


// ── Model downloader panel ────────────────────────────────────────────────────

interface CategoryState {
  selectedModel: string;
  progress: PullProgress | null;
  hfProgress: HfProgress | null;
  isPulling: boolean;
  error: string | null;
  hfRegistered: boolean | null;  // null = not attempted, true = success, false = failed
}

interface StarterRecommendation {
  runtime: string;
  model_name: string;
  label: string;
  source: string;
  size_label: string;
  reason: string;
  installed: boolean;
  runnable_now: boolean;
}

interface LocalRuntimeInventory {
  huggingface_cache_model_count: number;
  more_ai_hf_model_count: number;
  more_ai_managed_model_count: number;
  comfyui_checkpoint_count: number;
  lm_studio_folder_model_count: number;
  lm_studio_live_server_count: number;
  lm_studio_live_model_count: number;
  discovered_image_asset_count: number;
  scanned_paths: string[];
}

interface FirstRunBootstrapStatus {
  completed: boolean;
  starter_required: boolean;
  notice: string;
  inventory: LocalRuntimeInventory;
  actions: string[];
  warnings: string[];
  starter_pack: {
    required: boolean;
    message: string;
    ollama: StarterRecommendation;
    llama_cpp: StarterRecommendation;
    next_action: string;
  };
}

interface ModelHardwareFitResult {
  fit: 'good' | 'acceptable' | 'risky' | 'unsupported' | string;
  reason: string;
  recommendation: string;
  hardware_note: string;
  can_continue: boolean;
  prefer_hosted_api: boolean;
  required_ram_mb: number;
  required_vram_mb: number;
  required_disk_gb: number;
}

interface OfflineExportItem {
  id: string;
  label: string;
  kind: string;
  version?: string | null;
  source_path?: string | null;
  dest_path?: string | null;
  license?: string | null;
  size_bytes: number;
  included: boolean;
  reason?: string | null;
}

interface OfflineExportModelItem {
  id: string;
  display_name: string;
  provider: string;
  runtime: string;
  source: string;
  model_name: string;
  source_path?: string | null;
  dest_path?: string | null;
  capabilities: string[];
  input_modalities: string[];
  output_modalities: string[];
  size_bytes: number;
  license?: string | null;
  included: boolean;
  reason?: string | null;
}

interface OfflineExportPlan {
  output_dir: string;
  manifest_path: string;
  estimated_size_bytes: number;
  runtimes: OfflineExportItem[];
  models: OfflineExportModelItem[];
  dependencies: OfflineExportItem[];
  warnings: string[];
}

interface OfflineExportResult {
  output_dir: string;
  manifest_path: string;
  total_size_bytes: number;
  copied_files: number;
}

interface RuntimeDependencyStatus {
  id: string;
  label: string;
  kind: string;
  category: string;
  status: 'ready' | 'running' | 'missing' | 'warning' | string;
  installed: boolean;
  bundled: boolean;
  managed: boolean;
  running: boolean;
  detected_path?: string | null;
  installer_path?: string | null;
  port?: number | null;
  setup_action?: string | null;
  repair_action?: string | null;
  required_for: string[];
  details: string;
  missing_user_message: string;
  license_notes?: string | null;
}

interface RuntimeDependencyReport {
  generated_at: string;
  manifest_version: string;
  manifest_last_updated: string;
  manifest_source: string;
  summary: string;
  installed_count: number;
  missing_count: number;
  warning_count: number;
  dependencies: RuntimeDependencyStatus[];
}

const formatOfflineBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
};

const runtimeStatusStyle = (status?: string): CSSProperties => {
  const normalized = (status ?? '').toLowerCase();
  if (normalized === 'running') return { color: 'var(--color-success)', borderColor: 'rgba(52,211,153,0.35)', background: 'rgba(52,211,153,0.10)' };
  if (normalized === 'ready') return { color: 'var(--color-accent)', borderColor: 'rgba(124,92,255,0.35)', background: 'rgba(124,92,255,0.12)' };
  if (normalized === 'warning') return { color: 'var(--color-warning)', borderColor: 'rgba(251,191,36,0.35)', background: 'rgba(251,191,36,0.10)' };
  return { color: 'var(--color-error)', borderColor: 'rgba(248,113,113,0.35)', background: 'rgba(248,113,113,0.10)' };
};

const starterTrackStyle: CSSProperties = {
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  padding: 12,
  background: 'rgba(255,255,255,0.03)',
};

const CATEGORY_SOURCE_CLASS: Record<string, string> = {
  'Chat Models': 'local_llm',
  'Document Creation': 'local_llm',
  'Code Creation': 'local_llm',
  'Image Generation': 'local_image',
  'Video Generation': 'local_video',
  'Music Generation': 'local_audio',
};

const CATEGORY_CAPABILITY: Record<string, string> = {
  'Chat Models': 'chat',
  'Document Creation': 'document_creation',
  'Code Creation': 'code',
  'Image Generation': 'image_generation',
  'Video Generation': 'video_generation',
  'Music Generation': 'music_generation',
};

const catalogueFitKey = (category: string, entry: CatalogueModel) =>
  `${category}:${entry.id}:${entry.minimum_ram_mb ?? 0}:${entry.minimum_vram_mb ?? 0}:${entry.minimum_disk_gb ?? 0}`;

const fitChipStyle = (fit?: string): CSSProperties => {
  const normalized = (fit ?? '').toLowerCase();
  if (normalized === 'good') return { background: 'rgba(52,211,153,0.10)', color: 'var(--color-success)' };
  if (normalized === 'acceptable') return { background: 'rgba(124,92,255,0.13)', color: 'var(--color-accent)' };
  if (normalized === 'risky') return { background: 'rgba(251,191,36,0.12)', color: 'var(--color-warning)' };
  if (normalized === 'unsupported') return { background: 'rgba(248,113,113,0.13)', color: 'var(--color-error)' };
  return { background: 'rgba(255,255,255,0.06)', color: 'var(--color-text-secondary)' };
};

function ModelDownloaderPanel({ onNavigate, gpuVram = [] }: { onNavigate?: (tab: string) => void; gpuVram?: { name: string; dedicated_mb: number; source: string }[] }) {
  const { t } = useTranslation();
  // catalogue is loaded from DB — keyed by category name
  const [catalogue, setCatalogue] = useState<Record<string, CatalogueModel[]>>({});
  const [catalogueLoading, setCatalogueLoading] = useState(true);
  const [refreshingCat, setRefreshingCat] = useState<string | null>(null);
  const [refreshResult, setRefreshResult] = useState<Record<string, string>>({});

  const categories = CATEGORY_ORDER.filter(c => catalogue[c]?.length > 0);

  const loadCatalogue = useCallback(async () => {
    setCatalogueLoading(true);
    try {
      const all = await invoke<CatalogueModel[]>('list_catalogue_models');
      const grouped: Record<string, CatalogueModel[]> = {};
      for (const m of all) {
        if (!grouped[m.category]) grouped[m.category] = [];
        grouped[m.category].push(m);
      }
      setCatalogue(grouped);
      // Initialise per-category state for any new categories
      setStates(prev => {
        const next = { ...prev };
        for (const [cat, models] of Object.entries(grouped)) {
          if (!next[cat]) {
            next[cat] = { selectedModel: models[0].id, progress: null, hfProgress: null, isPulling: false, error: null, hfRegistered: null };
          }
        }
        return next;
      });
    } finally {
      setCatalogueLoading(false);
    }
  }, []);

  const handleRefreshCatalogue = useCallback(async (cat: string) => {
    setRefreshingCat(cat);
    setRefreshResult(prev => ({ ...prev, [cat]: '' }));
    try {
      await invoke('refresh_curated_model_manifest').catch(() => null);
      const added = await invoke<number>('refresh_catalogue_category', { category: cat });
      setRefreshResult(prev => ({
        ...prev,
        [cat]: added > 0 ? `✓ ${added} new model${added !== 1 ? 's' : ''} added` : '✓ List is up to date',
      }));
      await loadCatalogue();
    } catch (e) {
      setRefreshResult(prev => ({ ...prev, [cat]: `Error: ${String(e)}` }));
    } finally {
      setRefreshingCat(null);
    }
  }, [loadCatalogue]);

  const [ollamaStatus, setOllamaStatus] = useState<'checking' | 'running' | 'installed_not_running' | 'not_installed'>('checking');
  const [installedModels, setInstalledModels] = useState<OllamaLocalModel[]>([]);
  // Local names of models managed by the llama.cpp engine (downloaded via BitNet browser).
  // These must be excluded from the Ollama section — they're in the BitNet section above.
  const [llamaCppNames, setLlamaCppNames] = useState<Set<string>>(new Set());
  const [states, setStates] = useState<Record<string, CategoryState>>({});
  const [hardwareFitByKey, setHardwareFitByKey] = useState<Record<string, ModelHardwareFitResult>>({});
  const hardwareFitPending = useRef<Set<string>>(new Set());
  const [ollamaInstalling, setOllamaInstalling] = useState(false);
  const [ollamaInstallStage, setOllamaInstallStage] = useState('');
  const [ollamaInstallPct, setOllamaInstallPct] = useState(0);
  const [bootstrapStatus, setBootstrapStatus] = useState<FirstRunBootstrapStatus | null>(null);
  const [starterPackBusy, setStarterPackBusy] = useState(false);
  const [starterPackStatus, setStarterPackStatus] = useState('');
  const [starterPackSkipped, setStarterPackSkipped] = useState(false);
  const [starterPackCancelRequested, setStarterPackCancelRequested] = useState(false);
  const starterPackCancelRequestedRef = useRef(false);
  const [offlineExportPlan, setOfflineExportPlan] = useState<OfflineExportPlan | null>(null);
  const [offlineExportResult, setOfflineExportResult] = useState<OfflineExportResult | null>(null);
  const [offlineExportStatus, setOfflineExportStatus] = useState('');
  const [offlineExportBusy, setOfflineExportBusy] = useState(false);
  const [runtimeDependencyReport, setRuntimeDependencyReport] = useState<RuntimeDependencyReport | null>(null);
  const [runtimeDependencyStatus, setRuntimeDependencyStatus] = useState('');
  const [runtimeDependencyBusy, setRuntimeDependencyBusy] = useState(false);
  const [runtimeDependencyActionBusy, setRuntimeDependencyActionBusy] = useState<string | null>(null);

  // Maps modelId → category that initiated the pull, so duplicate model IDs across
  // categories always update the correct card (not just the first match).
  const activePullCategory = useRef<Record<string, string>>({});

  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'done'>('idle');
  const [syncResult, setSyncResult] = useState<string>('');
  const [registeredModelNames, setRegisteredModelNames] = useState<Set<string>>(new Set());
  const [addingModel, setAddingModel] = useState<string | null>(null);

  // Discover models state
  const [ollamaSearch, setOllamaSearch] = useState('');
  const [ollamaSearchResults, setOllamaSearchResults] = useState<CatalogueModel[]>([]);
  const [ollamaSearchLoading, setOllamaSearchLoading] = useState(false);
  const [ollamaSearchError, setOllamaSearchError] = useState<string | null>(null);
  const [manualPullName, setManualPullName] = useState('');
  const [manualPullActive, setManualPullActive] = useState(false);
  const [manualPullProgress, setManualPullProgress] = useState<PullProgress | null>(null);
  const [manualPullError, setManualPullError] = useState<string | null>(null);
  const manualPullRef = useRef<string>('');

  // Download path state
  const [modelsPath, setModelsPath] = useState<string>('');
  const [pendingPath, setPendingPath] = useState<string>('');
  const [pathStatus, setPathStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [pathError, setPathError] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    const selectedEntries = CATEGORY_ORDER
      .map(category => {
        const selectedId = states[category]?.selectedModel;
        const entry = (catalogue[category] ?? []).find(m => m.id === selectedId);
        return entry ? { category, entry, key: catalogueFitKey(category, entry) } : null;
      })
      .filter(Boolean) as Array<{ category: string; entry: CatalogueModel; key: string }>;

    for (const { category, entry, key } of selectedEntries) {
      if (hardwareFitByKey[key] || hardwareFitPending.current.has(key)) continue;
      hardwareFitPending.current.add(key);
      invoke<ModelHardwareFitResult>('score_model_hardware_fit', {
        request: {
          model_name: entry.ollama_name ?? entry.id,
          provider_type: entry.source === 'ollama' ? 'ollama' : 'local_diffusion',
          source_class: CATEGORY_SOURCE_CLASS[category] ?? 'local_llm',
          capability: CATEGORY_CAPABILITY[category] ?? 'chat',
          required_ram_mb: entry.minimum_ram_mb,
          required_vram_mb: entry.minimum_vram_mb,
          required_disk_gb: entry.minimum_disk_gb,
        },
      })
        .then(fit => {
          if (cancelled) return;
          setHardwareFitByKey(prev => ({ ...prev, [key]: fit }));
        })
        .catch(() => {
          // Hardware fit is helpful guidance, not a blocker for rendering the catalogue.
        })
        .finally(() => {
          hardwareFitPending.current.delete(key);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [catalogue, states, hardwareFitByKey]);

  const refreshRegistered = useCallback(async () => {
    const existing = await invoke<any[]>('list_models').catch(() => []);
    setRegisteredModelNames(new Set(
      existing
        .filter(m => m.endpoint_url === OLLAMA_BASE_URL)
        .map(m => m.model_name)
    ));
  }, []);

  const refreshInstalled = useCallback(async () => {
    const models = await invoke<OllamaLocalModel[]>('list_local_ollama_models').catch(() => []);
    setInstalledModels(models);
    await refreshRegistered();
  }, [refreshRegistered]);

  const refreshBootstrapStatus = useCallback(async () => {
    const status = await invoke<FirstRunBootstrapStatus>('run_first_run_ai_bootstrap').catch(() => null);
    if (status) setBootstrapStatus(status);
  }, []);

  const loadRuntimeDependencyStatus = useCallback(async () => {
    setRuntimeDependencyBusy(true);
    setRuntimeDependencyStatus('Checking runtime and dependency status...');
    try {
      const report = await invoke<RuntimeDependencyReport>('list_runtime_dependency_status');
      setRuntimeDependencyReport(report);
      setRuntimeDependencyStatus(report.summary);
    } catch (e) {
      setRuntimeDependencyStatus(`Runtime dependency check failed: ${String(e)}`);
    } finally {
      setRuntimeDependencyBusy(false);
    }
  }, []);

  const runtimeSetupCommand = useCallback((dep: RuntimeDependencyStatus) => {
    switch (dep.id) {
      case 'ollama_runtime':
        return dep.installed ? 'launch_ollama' : 'download_and_install_ollama';
      case 'llama_cpp_bitnet_runtime':
        return 'ensure_bitnet_engine';
      case 'embedded_python':
      case 'python_wheels':
        return 'start_image_server';
      case 'dugbee_voice_assets':
        return 'start_bee_tts_server';
      case 'comfyui_image_runner':
        return dep.installed ? 'start_image_server' : 'install_image_generation_runtime';
      default:
        return null;
    }
  }, []);

  const handleRuntimeDependencyAction = useCallback(async (dep: RuntimeDependencyStatus) => {
    const command = runtimeSetupCommand(dep);
    if (!command) return;
    setRuntimeDependencyActionBusy(dep.id);
    setRuntimeDependencyStatus(`Working on ${dep.label}...`);
    try {
      await invoke(command);
      await loadRuntimeDependencyStatus();
    } catch (e) {
      setRuntimeDependencyStatus(`${dep.label} setup needs attention: ${String(e)}`);
    } finally {
      setRuntimeDependencyActionBusy(null);
    }
  }, [loadRuntimeDependencyStatus, runtimeSetupCommand]);

  const handleStarterPackDownload = useCallback(async () => {
    if (!bootstrapStatus?.starter_pack) return;
    starterPackCancelRequestedRef.current = false;
    setStarterPackCancelRequested(false);
    setStarterPackBusy(true);
    setStarterPackSkipped(false);
    setStarterPackStatus('Preparing Starter Pack...');
    try {
      setStarterPackStatus('Checking DugBee voice assets...');
      void invoke('start_bee_tts_server')
        .then(() => loadRuntimeDependencyStatus())
        .catch(() => loadRuntimeDependencyStatus());

      let status = await invoke<string>('check_ollama_status').catch(() => 'not_installed');
      if (status === 'not_installed') {
        setStarterPackStatus('Installing Ollama runtime...');
        setOllamaInstalling(true);
        await invoke('download_and_install_ollama');
        status = await invoke<string>('check_ollama_status').catch(() => 'installed_not_running');
      }
      if (status === 'installed_not_running') {
        setStarterPackStatus('Starting Ollama...');
        await invoke('launch_ollama');
        await new Promise(resolve => setTimeout(resolve, 3000));
      }

      const ollamaModel = bootstrapStatus.starter_pack.ollama.model_name;
      if (!bootstrapStatus.starter_pack.ollama.installed && ollamaModel) {
        setStarterPackStatus(`Downloading ${bootstrapStatus.starter_pack.ollama.label}...`);
        activePullCategory.current[ollamaModel] = 'Chat Models';
        await invoke('pull_ollama_model', { modelName: ollamaModel });
        if (starterPackCancelRequestedRef.current) {
          throw new Error('Starter Pack setup canceled by user.');
        }
        await invoke('create_model', {
          input: {
            display_name: bootstrapStatus.starter_pack.ollama.label,
            provider_type: 'ollama',
            endpoint_url: OLLAMA_BASE_URL,
            source_class: 'local_llm',
            api_key: null,
            model_name: ollamaModel,
            enabled: true,
            supports_streaming: true,
            cert_fingerprint: null,
            cost_tier: 'free',
            shareable: false,
            max_context_tokens: null,
          },
        }).catch(() => {});
      }

      const llamaCpp = bootstrapStatus.starter_pack.llama_cpp;
      if (starterPackCancelRequestedRef.current) {
        throw new Error('Starter Pack setup canceled by user.');
      }
      if (!llamaCpp.installed && llamaCpp.source) {
        setStarterPackStatus(`Downloading ${llamaCpp.label}...`);
        await invoke('ensure_bitnet_engine').catch(() => {});
        await invoke('download_bitnet_gguf', {
          hfRepo: llamaCpp.source,
          localName: llamaCpp.model_name,
        });
      }

      setStarterPackStatus('Starter Pack installed. Refreshing local model list...');
      await refreshInstalled();
      await refreshBootstrapStatus();
      await invoke('dugbee_discover_brains').catch(() => {});
      await loadRuntimeDependencyStatus();
      setStarterPackStatus('Starter Pack ready.');
    } catch (e) {
      const message = String(e);
      setStarterPackStatus(message.toLowerCase().includes('canceled')
        ? 'Starter Pack setup canceled. You can resume later from this panel. You will need a local model or API key later for the best experience.'
        : `Starter Pack setup needs attention: ${message}`
      );
    } finally {
      setOllamaInstalling(false);
      setStarterPackBusy(false);
    }
  }, [bootstrapStatus, loadRuntimeDependencyStatus, refreshBootstrapStatus, refreshInstalled]);

  const handleCancelStarterPackDownload = useCallback(async () => {
    if (!bootstrapStatus?.starter_pack) return;
    starterPackCancelRequestedRef.current = true;
    setStarterPackCancelRequested(true);
    setStarterPackStatus('Canceling Starter Pack setup. You can resume later, but More AI still needs a local model or API key for the best experience.');
    await Promise.allSettled([
      bootstrapStatus.starter_pack.ollama.model_name
        ? invoke('cancel_ollama_pull', { modelName: bootstrapStatus.starter_pack.ollama.model_name })
        : Promise.resolve(),
      bootstrapStatus.starter_pack.llama_cpp.model_name
        ? invoke('cancel_bitnet_gguf_download', { localName: bootstrapStatus.starter_pack.llama_cpp.model_name })
        : Promise.resolve(),
    ]);
  }, [bootstrapStatus]);

  const handleAddSingle = useCallback(async (m: OllamaLocalModel) => {
    setAddingModel(m.name);
    try {
      await invoke('create_model', {
        input: {
          display_name: m.name,
          provider_type: 'ollama',
          endpoint_url: OLLAMA_BASE_URL,
          source_class: 'local_llm',
          api_key: null,
          model_name: m.name,
          enabled: true,
          supports_streaming: true,
          cert_fingerprint: null,
          cost_tier: 'free',
          shareable: false,
        },
      });
      setRegisteredModelNames(prev => new Set([...prev, m.name]));
    } catch (e) {
      alert(`Failed to add ${m.name}: ${String(e)}`);
    } finally {
      setAddingModel(null);
    }
  }, []);

  const handleSyncAll = useCallback(async () => {
    setSyncStatus('syncing');
    setSyncResult('');
    try {
      const [ollamaModels, existingModels] = await Promise.all([
        invoke<OllamaLocalModel[]>('list_local_ollama_models'),
        invoke<any[]>('list_models'),
      ]);

      const registeredKeys = new Set(
        existingModels.map(m => `${m.model_name}|${m.endpoint_url}`)
      );

      let added = 0;
      let skipped = 0;
      for (const m of ollamaModels) {
        if (/bitnet|trilm/i.test(m.name) || llamaCppNames.has(m.name.split(':')[0])) { skipped++; continue; }
        const key = `${m.name}|${OLLAMA_BASE_URL}`;
        if (registeredKeys.has(key)) { skipped++; continue; }
        const displayName = m.name;
        try {
          await invoke('create_model', {
            input: {
              display_name: displayName,
              provider_type: 'ollama',
              endpoint_url: OLLAMA_BASE_URL,
              source_class: 'local_llm',
              api_key: null,
              model_name: m.name,
              enabled: true,
              supports_streaming: true,
              cert_fingerprint: null,
              cost_tier: 'free',
              shareable: false,
            },
          });
          added++;
        } catch (e) {
          console.warn(`Failed to register ${m.name}:`, e);
        }
      }
      setSyncResult(added > 0
        ? `✓ Added ${added} model${added !== 1 ? 's' : ''} to Chat & IDE${skipped > 0 ? ` (${skipped} already registered)` : ''}`
        : `All ${skipped} model${skipped !== 1 ? 's' : ''} already in More AI`
      );
      await refreshRegistered();
    } catch (e) {
      setSyncResult(`Error: ${String(e)}`);
    } finally {
      setSyncStatus('done');
    }
  }, [refreshRegistered]);

  const handleOllamaSearch = useCallback(async (q: string) => {
    if (!q.trim()) return;
    setOllamaSearchLoading(true);
    setOllamaSearchError(null);
    try {
      const results = await invoke<CatalogueModel[]>('search_ollama_library', { query: q.trim() });
      setOllamaSearchResults(results);
    } catch (e) {
      setOllamaSearchError(String(e));
      setOllamaSearchResults([]);
    } finally {
      setOllamaSearchLoading(false);
    }
  }, []);

  const handleManualPullByName = useCallback(async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed || manualPullActive) return;
    manualPullRef.current = trimmed;
    setManualPullActive(true);
    setManualPullProgress(null);
    setManualPullError(null);
    try {
      await invoke('pull_ollama_model', { modelName: trimmed });
      setManualPullActive(false);
      manualPullRef.current = '';
      try {
        const existing = await invoke<any[]>('list_models');
        if (!existing.some((m: any) => m.model_name === trimmed && m.endpoint_url === OLLAMA_BASE_URL)) {
          await invoke('create_model', {
            input: {
              display_name: trimmed,
              provider_type: 'ollama',
              endpoint_url: OLLAMA_BASE_URL,
              source_class: 'local_llm',
              api_key: null,
              model_name: trimmed,
              enabled: true,
              supports_streaming: true,
              cert_fingerprint: null,
              cost_tier: 'free',
              shareable: false,
            },
          });
        }
      } catch { /* non-fatal — model still downloaded */ }
      refreshInstalled();
    } catch (e) {
      setManualPullError(String(e));
      setManualPullActive(false);
      manualPullRef.current = '';
    }
  }, [manualPullActive, refreshInstalled]);

  useEffect(() => {
    loadCatalogue();
    refreshBootstrapStatus();
    loadRuntimeDependencyStatus();
    invoke<string>('check_ollama_status')
      .then(s => {
        const status = s as 'running' | 'installed_not_running' | 'not_installed';
        setOllamaStatus(status);
        if (status === 'running') refreshInstalled();
      })
      .catch(() => setOllamaStatus('not_installed'));
    refreshRegistered();
    invoke<string>('get_ollama_models_path')
      .then(p => { setModelsPath(p); setPendingPath(p); })
      .catch(() => {});
    // Build exclusion list: all models stored in ~/.more_ai/models/bitnet/
    invoke<{ local_name: string }[]>('scan_local_bitnet_models')
      .then(models => setLlamaCppNames(new Set(models.map(m => m.local_name))))
      .catch(() => {});

    // Listen for in-app Ollama install progress
    const unlistenInstall = listen<{ stage: string; pct: number }>('ollama:install_progress', e => {
      setOllamaInstallStage(e.payload.stage);
      setOllamaInstallPct(e.payload.pct);
      if (e.payload.pct >= 100) {
        setOllamaInstalling(false);
        invoke<string>('check_ollama_status')
          .then(s => setOllamaStatus(s as 'running' | 'installed_not_running' | 'not_installed'))
          .catch(() => {});
      }
    });
    return () => { unlistenInstall.then(f => f()); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleApplyPath = async () => {
    setPathStatus('saving');
    setPathError('');
    try {
      await invoke('set_ollama_models_path', { path: pendingPath.trim() });
      setModelsPath(pendingPath.trim());
      setPathStatus('saved');
    } catch (e) {
      setPathError(String(e));
      setPathStatus('error');
    }
  };

  const handleResetPath = async () => {
    setPendingPath('');
    setPathStatus('saving');
    setPathError('');
    try {
      await invoke('set_ollama_models_path', { path: '' });
      const defaultPath = await invoke<string>('get_ollama_models_path');
      setModelsPath(defaultPath);
      setPendingPath(defaultPath);
      setPathStatus('saved');
    } catch (e) {
      setPathError(String(e));
      setPathStatus('error');
    }
  };

  const handleEstimateOfflineExport = useCallback(async () => {
    setOfflineExportBusy(true);
    setOfflineExportStatus('Estimating offline export...');
    setOfflineExportResult(null);
    try {
      const plan = await invoke<OfflineExportPlan>('estimate_offline_export', {
        request: {
          include_all_local_models: true,
          include_core_dependencies: true,
          include_hf_assets: true,
          copy_payloads: false,
        },
      });
      setOfflineExportPlan(plan);
      setOfflineExportStatus(`Estimated export size: ${formatOfflineBytes(plan.estimated_size_bytes)}`);
    } catch (e) {
      setOfflineExportStatus(`Offline export estimate failed: ${String(e)}`);
    } finally {
      setOfflineExportBusy(false);
    }
  }, []);

  const handleCreateOfflineExport = useCallback(async () => {
    setOfflineExportBusy(true);
    setOfflineExportStatus('Creating offline export. Large model files may take a while...');
    setOfflineExportResult(null);
    try {
      const result = await invoke<OfflineExportResult>('export_offline_installer', {
        request: {
          include_all_local_models: true,
          include_core_dependencies: true,
          include_hf_assets: true,
          copy_payloads: true,
        },
      });
      setOfflineExportResult(result);
      setOfflineExportStatus(`Offline export created: ${formatOfflineBytes(result.total_size_bytes)} copied across ${result.copied_files} file(s).`);
    } catch (e) {
      setOfflineExportStatus(`Offline export failed: ${String(e)}`);
    } finally {
      setOfflineExportBusy(false);
    }
  }, []);

  useEffect(() => {
    const unlisten = listen<PullProgress>('ollama:pull_progress', event => {
      const p = event.payload;
      // Route to the discover section if this is an active manual pull
      if (manualPullRef.current && p.model === manualPullRef.current) {
        setManualPullProgress(p);
        if (p.done || p.error) {
          setManualPullActive(false);
          manualPullRef.current = '';
        }
        return;
      }
      setStates(prev => {
        const cat = activePullCategory.current[p.model]
          ?? Object.keys(catalogue).find(c => catalogue[c].some(m => m.id === p.model));
        if (!cat) return prev;
        if (p.done || p.error) delete activePullCategory.current[p.model];
        return {
          ...prev,
          [cat]: { ...prev[cat], progress: p, isPulling: !p.done && !p.error, error: p.error ?? null },
        };
      });
    });
    return () => { unlisten.then(fn => fn()); };
  }, [catalogue]);

  useEffect(() => {
    const unlisten = listen<HfProgress>('hf:download_progress', event => {
      const p = event.payload;
      setStates(prev => {
        const cat = Object.keys(catalogue).find(c => catalogue[c].some(m => m.id === p.model_id));
        if (!cat) return prev;
        return {
          ...prev,
          [cat]: { ...prev[cat], hfProgress: p, isPulling: !p.done && !p.error, error: p.error ?? null },
        };
      });
    });
    return () => { unlisten.then(fn => fn()); };
  }, [catalogue]);

  const registerHfModel = async (category: string) => {
    const models = catalogue[category] ?? [];
    const modelId = states[category]?.selectedModel;
    const entry = models.find(m => m.id === modelId);
    if (!entry) return;
    const sourceClass =
      category === 'Image Generation' ? 'local_image' :
      category === 'Video Generation' ? 'local_video' :
      category === 'Music Generation' ? 'local_audio' : null;
    if (!sourceClass) return;
    try {
      const existing = await invoke<any[]>('list_models');
      if (!existing.some((m: any) => m.model_name === modelId)) {
        await invoke('create_model', {
          input: {
            display_name: entry.label,
            provider_type: 'local_diffusion',
            endpoint_url: 'http://localhost',
            source_class: sourceClass,
            api_key: null,
            model_name: modelId,
            enabled: true,
            supports_streaming: false,
            cert_fingerprint: null,
            cost_tier: 'free',
            shareable: false,
          },
        });
      }
      setStates(prev => ({ ...prev, [category]: { ...prev[category], hfRegistered: true } }));
    } catch (e) {
      setStates(prev => ({
        ...prev,
        [category]: { ...prev[category], error: `Registry error: ${String(e)}` },
      }));
    }
  };

  const confirmHardwareFit = async (category: string, entry: CatalogueModel): Promise<boolean> => {
    try {
      const fit = await invoke<ModelHardwareFitResult>('score_model_hardware_fit', {
        request: {
          model_name: entry.ollama_name ?? entry.id,
          provider_type: entry.source === 'ollama' ? 'ollama' : 'local_diffusion',
          source_class: CATEGORY_SOURCE_CLASS[category] ?? 'local_llm',
          capability: CATEGORY_CAPABILITY[category] ?? 'chat',
          required_ram_mb: entry.minimum_ram_mb,
          required_vram_mb: entry.minimum_vram_mb,
          required_disk_gb: entry.minimum_disk_gb,
        },
      });
      if (fit.fit !== 'risky' && fit.fit !== 'unsupported') return true;

      const required = [
        fit.required_ram_mb > 0 ? `${Math.ceil(fit.required_ram_mb / 1024)} GB RAM` : null,
        fit.required_vram_mb > 0 ? `${Math.ceil(fit.required_vram_mb / 1024)} GB VRAM` : null,
        fit.required_disk_gb > 0 ? `${fit.required_disk_gb} GB disk` : null,
      ].filter(Boolean).join(', ');

      return window.confirm(
        `Hardware Fit Warning\n\n${entry.label} is rated ${fit.fit.toUpperCase()} for this computer.\n\nDetected: ${fit.hardware_note}\nEstimated need: ${required || 'unknown'}\n\n${fit.reason}\n\n${fit.recommendation}\n\nDownload anyway?`,
      );
    } catch {
      return true;
    }
  };

  const handleDownload = async (category: string) => {
    const models = catalogue[category] ?? [];
    const modelId = states[category]?.selectedModel;
    const entry = models.find(m => m.id === modelId);
    if (!entry) return;
    if (!(await confirmHardwareFit(category, entry))) return;

    // VRAM check for music models — warn before a multi-GB download that won't run
    if (category === 'Music Generation' && modelId && gpuVram.length > 0) {
      const bestGpu = [...gpuVram].sort((a, b) => b.dedicated_mb - a.dedicated_mb)[0];
      const userVramMb = bestGpu?.dedicated_mb ?? 0;
      const requiredMb = MUSIC_VRAM_MB[modelId] ?? 0;
      if (requiredMb > 0 && userVramMb > 0 && requiredMb > userVramMb) {
        const requiredGb = Math.round(requiredMb / 1024);
        const userGb = (userVramMb / 1024).toFixed(1);
        const proceed = window.confirm(
          `⚠ VRAM Warning\n\n${entry.label} requires ~${requiredGb} GB VRAM but your GPU (${bestGpu.name}) only has ~${userGb} GB.\n\nGeneration will likely fail with an out-of-memory error.\n\nDownload anyway?`
        );
        if (!proceed) return;
      }
    }

    if (entry.source === 'huggingface') {
      if (!entry.hf_repo) return;
      setStates(prev => ({
        ...prev,
        [category]: { ...prev[category], isPulling: true, hfProgress: null, error: null },
      }));
      try {
        await invoke('download_hf_model', { repoId: entry.hf_repo, modelId });
        // Register the model in the AI registry so it appears in the Chat dropdowns
        const sourceClass =
          category === 'Image Generation' ? 'local_image' :
          category === 'Video Generation' ? 'local_video' :
          category === 'Music Generation' ? 'local_audio' : null;
        if (sourceClass) {
          let registered = false;
          try {
            const existing = await invoke<any[]>('list_models');
            if (!existing.some((m: any) => m.model_name === modelId)) {
              await invoke('create_model', {
                input: {
                  display_name: entry.label,
                  provider_type: 'local_diffusion',
                  endpoint_url: 'http://localhost',
                  source_class: sourceClass,
                  api_key: null,
                  model_name: modelId,
                  enabled: true,
                  supports_streaming: false,
                  cert_fingerprint: null,
                  cost_tier: 'free',
                  shareable: false,
                },
              });
            }
            registered = true;
          } catch (regErr) {
            console.warn('HF model auto-register failed:', regErr);
          }
          setStates(prev => ({
            ...prev,
            [category]: { ...prev[category], hfRegistered: registered },
          }));
        }
      } catch (e: unknown) {
        setStates(prev => ({
          ...prev,
          [category]: { ...prev[category], isPulling: false, error: String(e) },
        }));
      }
      return;
    }

    // Ollama pull
    const ollamaName = entry.ollama_name ?? modelId;
    activePullCategory.current[ollamaName] = category;
    setStates(prev => ({
      ...prev,
      [category]: { ...prev[category], isPulling: true, progress: null, error: null },
    }));

    try {
      await invoke('pull_ollama_model', { modelName: ollamaName });
      refreshInstalled();
      try {
        const existing = await invoke<any[]>('list_models');
        const alreadyRegistered = existing.some(
          m => m.model_name === ollamaName && m.endpoint_url === OLLAMA_BASE_URL
        );
        if (!alreadyRegistered) {
          await invoke('create_model', {
            input: {
              display_name: entry.label,
              provider_type: 'ollama',
              endpoint_url: OLLAMA_BASE_URL,
              source_class: 'local_llm',
              api_key: null,
              model_name: ollamaName,
              enabled: true,
              supports_streaming: true,
              cert_fingerprint: null,
              cost_tier: 'free',
              shareable: false,
            },
          });
        }
      } catch (regErr) {
        console.warn('Auto-register failed:', regErr);
      }
    } catch (e: unknown) {
      delete activePullCategory.current[ollamaName];
      setStates(prev => ({
        ...prev,
        [category]: { ...prev[category], isPulling: false, error: String(e) },
      }));
    }
  };

  // BitNet/TriLM models live in the llama-server engine (port 11435), not in Ollama.
  // They may appear in `list_local_ollama_models` if the user previously ran
  // `ollama create bitnet-…`. Filter them out of the Ollama UI section so they
  // don't show up twice (BitNetModelBrowser above already lists them).
  const BITNET_PATTERN = /bitnet|trilm/i;
  // A model belongs to the llama.cpp section if its name matches the BitNet pattern
  // OR if it lives in ~/.more_ai/models/bitnet/ (tracked in llamaCppNames).
  const isLlamaCpp = (name: string) =>
    BITNET_PATTERN.test(name) || llamaCppNames.has(name.split(':')[0]);
  const ollamaOnlyModels = installedModels.filter(m => !isLlamaCpp(m.name));
  const bitnetInOllama   = installedModels.filter(m =>  isLlamaCpp(m.name));
  const dugbeeVoiceDependency = runtimeDependencyReport?.dependencies.find(d => d.id === 'dugbee_voice_assets');
  const starterPackNeedsRetry = /needs attention|canceled/i.test(starterPackStatus);

  return (
    <>
      <div className="settings-header">
        <h2>{t('settings.downloadModels', 'Download Models')}</h2>
        <p className="settings-description">
          {t('settings.downloadModelsDesc', 'Pull curated local models directly into your environment — no terminal required. Downloaded models are automatically registered and appear in Chat and IDE dropdowns.')}
        </p>
      </div>

      {/* ── Get models 3 ways ── */}
      {bootstrapStatus?.starter_required && !starterPackSkipped && (
        <div
          className="gov-card"
          data-testid="starter-pack-card"
          style={{ maxWidth: 680, marginBottom: 20, borderColor: 'rgba(34, 197, 94, 0.35)' }}
        >
          <div className="gov-card-header" style={{ background: 'rgba(34, 197, 94, 0.08)' }}>
            <h3 style={{ color: 'var(--color-success, #22c55e)' }}>Starter Pack Setup</h3>
          </div>
          <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.6, margin: 0 }}>
              {bootstrapStatus.notice || bootstrapStatus.starter_pack.message}
            </p>
            <div style={{ fontSize: 12, color: 'var(--color-text-dim)', lineHeight: 1.5 }}>
              Scan found {bootstrapStatus.inventory.huggingface_cache_model_count} Hugging Face cache model(s),
              {' '}{bootstrapStatus.inventory.more_ai_hf_model_count} More AI HF model folder(s),
              {' '}{bootstrapStatus.inventory.more_ai_managed_model_count} managed local model file(s),
              {' '}{bootstrapStatus.inventory.comfyui_checkpoint_count} ComfyUI checkpoint(s), and
              {' '}{bootstrapStatus.inventory.lm_studio_folder_model_count} LM Studio folder model(s).
              Live LM Studio: {bootstrapStatus.inventory.lm_studio_live_server_count} server(s),
              {' '}{bootstrapStatus.inventory.lm_studio_live_model_count} runnable model(s).
            </div>
            {bootstrapStatus.warnings[0] && (
              <div style={{ fontSize: 12, color: 'var(--color-warning)', lineHeight: 1.5 }}>
                {bootstrapStatus.warnings[0]}
              </div>
            )}
            <div data-testid="starter-pack-tracks" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 12 }}>
              <div style={starterTrackStyle}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', marginBottom: 6 }}>
                  <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase', letterSpacing: 0.4 }}>
                    Voice assets
                  </div>
                  <span
                    data-testid="starter-pack-voice-status"
                    style={{
                      ...runtimeStatusStyle(dugbeeVoiceDependency?.status ?? 'warning'),
                      border: '1px solid',
                      borderRadius: 999,
                      padding: '2px 7px',
                      fontSize: 10,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                    }}
                  >
                    {dugbeeVoiceDependency?.status ?? 'checking'}
                  </span>
                </div>
                <div style={{ fontSize: 13, color: 'var(--color-text-primary)', fontWeight: 700 }}>
                  DugBee polished voice
                </div>
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.45, marginTop: 8 }}>
                  Voice setup is independent from chat model downloads. More AI warms it separately so DugBee can speak with the polished voice.
                </div>
              </div>
              <div style={starterTrackStyle}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 6 }}>
                  Local AI models
                </div>
                <div style={{ fontSize: 13, color: 'var(--color-text-primary)', fontWeight: 700 }}>
                  Ollama plus CPU fallback
                </div>
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.45, marginTop: 8 }}>
                  More AI registers these into Chat, DugBee, IDE, and compatible selectors after download, then refreshes the model inventory.
                </div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 12 }}>
              <div style={starterTrackStyle}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 6 }}>
                  Ollama starter
                </div>
                <div style={{ fontSize: 13, color: 'var(--color-text-primary)', fontWeight: 700 }}>
                  {bootstrapStatus.starter_pack.ollama.label}
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 2 }}>
                  {bootstrapStatus.starter_pack.ollama.size_label} {bootstrapStatus.starter_pack.ollama.installed ? '- already installed' : ''}
                </div>
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.45, marginTop: 8 }}>
                  {bootstrapStatus.starter_pack.ollama.reason}
                </div>
              </div>
              <div style={starterTrackStyle}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 6 }}>
                  CPU fallback
                </div>
                <div style={{ fontSize: 13, color: 'var(--color-text-primary)', fontWeight: 700 }}>
                  {bootstrapStatus.starter_pack.llama_cpp.label}
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 2 }}>
                  {bootstrapStatus.starter_pack.llama_cpp.size_label} {bootstrapStatus.starter_pack.llama_cpp.installed ? '- already installed' : ''}
                </div>
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.45, marginTop: 8 }}>
                  {bootstrapStatus.starter_pack.llama_cpp.reason}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                className="btn-download"
                onClick={handleStarterPackDownload}
                disabled={starterPackBusy}
                style={{ padding: '9px 18px', fontSize: 13 }}
              >
                {starterPackBusy ? 'Setting Up...' : 'Download Starter Pack'}
              </button>
              {starterPackBusy && (
                <button
                  className="btn-secondary"
                  onClick={handleCancelStarterPackDownload}
                  disabled={starterPackCancelRequested}
                  style={{ padding: '8px 14px', fontSize: 12 }}
                >
                  {starterPackCancelRequested ? 'Canceling...' : 'Cancel Setup'}
                </button>
              )}
              {dugbeeVoiceDependency && (
                <button
                  className="btn-secondary"
                  data-testid="starter-pack-voice-repair"
                  onClick={() => handleRuntimeDependencyAction(dugbeeVoiceDependency)}
                  disabled={starterPackBusy || !!runtimeDependencyActionBusy}
                  style={{ padding: '8px 14px', fontSize: 12 }}
                >
                  Repair Voice
                </button>
              )}
              {starterPackNeedsRetry && (
                <button
                  className="btn-secondary"
                  data-testid="starter-pack-retry"
                  onClick={handleStarterPackDownload}
                  disabled={starterPackBusy}
                  style={{ padding: '8px 14px', fontSize: 12 }}
                >
                  Retry Starter Pack
                </button>
              )}
              <button
                className="btn-secondary"
                onClick={refreshBootstrapStatus}
                disabled={starterPackBusy}
                style={{ padding: '8px 14px', fontSize: 12 }}
              >
                Refresh Scan
              </button>
              <button
                className="btn-secondary"
                onClick={() => {
                  setStarterPackSkipped(true);
                  setStarterPackStatus('Starter Pack skipped. You will need a local model or API key later for the best experience.');
                }}
                disabled={starterPackBusy}
                style={{ padding: '8px 14px', fontSize: 12 }}
              >
                Skip For Now
              </button>
            </div>
            <div style={{ fontSize: 12, color: starterPackStatus.includes('needs attention') ? 'var(--color-danger)' : 'var(--color-text-secondary)' }}>
              {starterPackStatus || bootstrapStatus.starter_pack.next_action}
            </div>
          </div>
        </div>
      )}

      {starterPackSkipped && starterPackStatus && (
        <div className="ollama-status-note" data-testid="starter-pack-skipped-note" style={{ marginBottom: 16, maxWidth: 680 }}>
          {starterPackStatus}
        </div>
      )}

      <div className="gov-card" style={{ maxWidth: 680, marginBottom: 20 }}>
        <div className="gov-card-header">
          <h3>{t('settings.getModels3Ways', 'Get Models — 3 Ways')}</h3>
        </div>
        <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Option 1: Local Ollama (this page) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ fontSize: 20 }}>🖥</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: 2 }}>
                {t('settings.localModels', 'Local Models')} <span style={{ fontSize: 11, color: 'var(--color-accent)', fontWeight: 400, marginLeft: 6 }}>← {t('settings.youAreHere', 'You are here')}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                One-click download of curated open-source models (Llama, Mistral, Phi, Gemma, Qwen, and more). Runs 100% on your machine. No API key, no internet after download, no cost per token.
              </div>
            </div>
          </div>
          {/* Option 2: Model Registry */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ fontSize: 20 }}>🔗</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: 2 }}>
                {t('settings.aiModelRegistry', 'AI Model Registry')}
                <span style={{ fontSize: 11, color: 'var(--color-text-dim)', fontWeight: 400, marginLeft: 6 }}>— {t('settings.manuallyAddProvider', 'manually add any provider')}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                Connect to cloud APIs (OpenAI, Anthropic, Gemini, DeepSeek, Groq), your own local server, or an existing Ollama instance. Paste an API key and connect.
              </div>
            </div>
            {onNavigate && (
              <button
                className="btn-secondary"
                style={{ whiteSpace: 'nowrap', padding: '7px 14px', fontSize: 12 }}
                onClick={() => onNavigate('ai')}
              >
                {t('settings.openRegistry', 'Open Registry →')}
              </button>
            )}
          </div>
          {/* Option 3: OpenRouter */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ fontSize: 20 }}>🌐</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: 2 }}>
                {t('settings.openRouterCatalog', 'OpenRouter Catalog')}
                <span style={{ fontSize: 11, color: 'var(--color-text-dim)', fontWeight: 400, marginLeft: 6 }}>— {t('settings.openRouterDesc', '370+ cloud models, one key')}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                One OpenRouter API key gives you access to every major model — Claude, GPT-4o, Gemini, Llama, Mistral, and hundreds more. Pay-per-token, no subscriptions. Browse and add from the catalog.
              </div>
            </div>
            {onNavigate && (
              <button
                className="btn-secondary"
                style={{ whiteSpace: 'nowrap', padding: '7px 14px', fontSize: 12 }}
                onClick={() => onNavigate('openrouter')}
              >
                {t('settings.openCatalog', 'Open Catalog →')}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="gov-card" data-testid="offline-export-card" style={{ maxWidth: 680, marginBottom: 20, borderColor: 'rgba(124, 92, 255, 0.35)' }}>
        <div className="gov-card-header" style={{ background: 'rgba(124, 92, 255, 0.08)' }}>
          <h3>{t('settings.offlineExportTitle', 'Offline Installer Export')}</h3>
        </div>
        <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.55, margin: 0 }}>
            {t('settings.offlineExportDesc', 'Create a large offline export payload with selected local runtimes, model weights, migrations, voice assets, media tools, and an offline_manifest.json. The regular installer stays small; this export is for machines that need to run without internet.')}
          </p>

          {offlineExportPlan && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 8 }}>
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase' }}>Size</div>
                <div style={{ fontSize: 14, color: 'var(--color-text-primary)', fontWeight: 700 }}>{formatOfflineBytes(offlineExportPlan.estimated_size_bytes)}</div>
              </div>
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase' }}>Models</div>
                <div style={{ fontSize: 14, color: 'var(--color-text-primary)', fontWeight: 700 }}>{offlineExportPlan.models.filter(m => m.included).length}</div>
              </div>
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase' }}>Runtimes</div>
                <div style={{ fontSize: 14, color: 'var(--color-text-primary)', fontWeight: 700 }}>{offlineExportPlan.runtimes.filter(r => r.included).length}</div>
              </div>
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase' }}>Dependencies</div>
                <div style={{ fontSize: 14, color: 'var(--color-text-primary)', fontWeight: 700 }}>{offlineExportPlan.dependencies.filter(d => d.included).length}</div>
              </div>
            </div>
          )}

          {offlineExportPlan?.warnings?.[0] && (
            <div style={{ fontSize: 12, color: 'var(--color-warning)', lineHeight: 1.5 }}>
              {offlineExportPlan.warnings[0]}
            </div>
          )}

          {offlineExportResult && (
            <div style={{ fontSize: 12, color: 'var(--color-success)', lineHeight: 1.5, wordBreak: 'break-word' }}>
              Manifest: <span style={{ fontFamily: 'var(--font-mono)' }}>{offlineExportResult.manifest_path}</span>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              className="btn-secondary"
              data-testid="offline-export-estimate"
              onClick={handleEstimateOfflineExport}
              disabled={offlineExportBusy}
              style={{ padding: '8px 14px', fontSize: 12 }}
            >
              Estimate Export
            </button>
            <button
              className="btn-download"
              data-testid="offline-export-create"
              onClick={handleCreateOfflineExport}
              disabled={offlineExportBusy}
              style={{ padding: '8px 16px', fontSize: 12 }}
            >
              {offlineExportBusy ? 'Working...' : 'Create Offline Export'}
            </button>
          </div>

          {offlineExportStatus && (
            <div style={{ fontSize: 12, color: offlineExportStatus.toLowerCase().includes('failed') ? 'var(--color-danger)' : 'var(--color-text-secondary)', lineHeight: 1.5 }}>
              {offlineExportStatus}
            </div>
          )}
        </div>
      </div>

      <div className="gov-card" data-testid="runtime-dependency-contract-card" style={{ maxWidth: 760, marginBottom: 20, borderColor: 'rgba(14, 165, 233, 0.35)' }}>
        <div className="gov-card-header" style={{ background: 'rgba(14, 165, 233, 0.08)', gap: 12 }}>
          <div>
            <h3>{t('settings.runtimeDependencyTitle', 'Runtime & Dependency Contract')}</h3>
            <div style={{ marginTop: 4, fontSize: 11, color: 'var(--color-text-dim)' }}>
              {runtimeDependencyReport
                ? `Manifest ${runtimeDependencyReport.manifest_version} - ${runtimeDependencyReport.manifest_last_updated}`
                : 'Checks bundled and managed runtimes'}
            </div>
          </div>
          <button
            className="btn-secondary"
            data-testid="runtime-dependency-refresh"
            onClick={loadRuntimeDependencyStatus}
            disabled={runtimeDependencyBusy}
            style={{ padding: '7px 12px', fontSize: 12 }}
          >
            {runtimeDependencyBusy ? 'Checking...' : 'Refresh Status'}
          </button>
        </div>
        <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.55, margin: 0 }}>
            More AI checks the pieces needed for local AI, image generation, voice, media, browser bridge, and GPU guidance. Missing items show the exact setup action when More AI can repair them directly.
          </p>

          {runtimeDependencyReport && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase' }}>Ready</div>
                <div data-testid="runtime-dependency-ready-count" style={{ fontSize: 14, color: 'var(--color-success)', fontWeight: 700 }}>{runtimeDependencyReport.installed_count}</div>
              </div>
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase' }}>Missing</div>
                <div data-testid="runtime-dependency-missing-count" style={{ fontSize: 14, color: 'var(--color-error)', fontWeight: 700 }}>{runtimeDependencyReport.missing_count}</div>
              </div>
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, background: 'rgba(255,255,255,0.03)' }}>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', textTransform: 'uppercase' }}>Attention</div>
                <div data-testid="runtime-dependency-warning-count" style={{ fontSize: 14, color: 'var(--color-warning)', fontWeight: 700 }}>{runtimeDependencyReport.warning_count}</div>
              </div>
            </div>
          )}

          <div data-testid="runtime-dependency-list" style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflowY: 'auto' }}>
            {(runtimeDependencyReport?.dependencies ?? []).map(dep => {
              const setupCommand = runtimeSetupCommand(dep);
              const busy = runtimeDependencyActionBusy === dep.id;
              return (
                <div
                  key={dep.id}
                  data-testid="runtime-dependency-row"
                  style={{
                    border: '1px solid var(--color-border)',
                    borderRadius: 8,
                    padding: 10,
                    background: 'rgba(0,0,0,0.18)',
                    display: 'grid',
                    gridTemplateColumns: 'minmax(180px, 1fr) auto',
                    gap: 10,
                    alignItems: 'start',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 }}>
                      <strong style={{ color: 'var(--color-text-primary)', fontSize: 13 }}>{dep.label}</strong>
                      <span
                        data-testid="runtime-dependency-status"
                        style={{
                          ...runtimeStatusStyle(dep.status),
                          border: '1px solid',
                          borderRadius: 999,
                          padding: '2px 7px',
                          fontSize: 10,
                          textTransform: 'uppercase',
                          fontWeight: 700,
                        }}
                      >
                        {dep.status}
                      </span>
                      <span style={{ fontSize: 10, color: 'var(--color-text-dim)', textTransform: 'uppercase' }}>{(dep.kind ?? 'runtime').replace(/_/g, ' ')}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>{dep.details}</div>
                    {(dep.detected_path || dep.installer_path || dep.port) && (
                      <div style={{ marginTop: 5, fontSize: 11, color: 'var(--color-text-dim)', fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
                        {dep.detected_path && <span>Path: {dep.detected_path}</span>}
                        {dep.installer_path && <span>{dep.detected_path ? ' | ' : ''}Installer: {dep.installer_path}</span>}
                        {dep.port && <span>{dep.detected_path || dep.installer_path ? ' | ' : ''}Port: {dep.port}</span>}
                      </div>
                    )}
                  </div>
                  {setupCommand && (
                    <button
                      className="btn-secondary"
                      data-testid="runtime-dependency-action"
                      onClick={() => handleRuntimeDependencyAction(dep)}
                      disabled={!!runtimeDependencyActionBusy}
                      style={{ padding: '7px 10px', fontSize: 11, whiteSpace: 'nowrap' }}
                    >
                      {busy ? 'Working...' : dep.installed ? 'Repair' : 'Set Up'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {runtimeDependencyStatus && (
            <div style={{ fontSize: 12, color: runtimeDependencyStatus.toLowerCase().includes('failed') ? 'var(--color-danger)' : 'var(--color-text-secondary)', lineHeight: 1.5 }}>
              {runtimeDependencyStatus}
            </div>
          )}
        </div>
      </div>

      <div className="ollama-status-note" style={{ marginBottom: ollamaStatus !== 'running' && ollamaStatus !== 'checking' ? 8 : 16, maxWidth: 680 }}>
        <span className={`ollama-status-dot ${ollamaStatus === 'running' ? 'online' : 'offline'}`} />
        {ollamaStatus === 'checking'
          ? t('settings.ollamaChecking', 'Checking Ollama connection…')
          : ollamaStatus === 'running'
            ? t('settings.ollamaRunning', 'Ollama is running — ready to download models.')
            : ollamaStatus === 'installed_not_running'
              ? t('settings.ollamaInstalledNotRunning', 'Ollama is installed but not running.')
              : t('settings.ollamaNotDetected', 'Ollama is not installed.')
        }
      </div>

      {/* ── Ollama installed but not running ── */}
      {ollamaStatus === 'installed_not_running' && (
        <div className="gov-card" style={{ maxWidth: 680, marginBottom: 20, borderColor: 'rgba(240,160,60,0.3)' }}>
          <div className="gov-card-header" style={{ background: 'rgba(240,160,60,0.08)' }}>
            <h3 style={{ color: 'var(--color-warning)' }}>⚠ {t('settings.ollamaInstalledNotRunningTitle', 'Ollama Not Running')}</h3>
          </div>
          <div style={{ padding: '16px 20px' }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.6, marginBottom: 16 }}>
              {t('settings.ollamaInstalledNotRunningDesc', 'Ollama is installed on this machine but the service is not currently running. Click Launch to start it — no reinstall needed.')}
            </p>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                className="btn-download"
                style={{ padding: '9px 20px', fontSize: 13, background: 'var(--color-accent)', color: '#fff', border: 'none' }}
                onClick={async () => {
                  try {
                    await invoke('launch_ollama');
                    setTimeout(() => {
                      invoke<string>('check_ollama_status')
                        .then(s => setOllamaStatus(s as 'running' | 'installed_not_running' | 'not_installed'))
                        .catch(() => {});
                    }, 2500);
                  } catch { /* launch returned an error — Re-check will surface it */ }
                }}
              >
                ▶ {t('settings.launchOllama', 'Launch Ollama')}
              </button>
              <button
                className="btn-secondary"
                style={{ padding: '9px 18px', fontSize: 13 }}
                onClick={() => invoke<string>('check_ollama_status')
                  .then(s => setOllamaStatus(s as 'running' | 'installed_not_running' | 'not_installed'))
                  .catch(() => setOllamaStatus('not_installed'))}
              >
                ↺ {t('settings.reCheck', 'Re-check')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Ollama not installed: in-app silent install card ── */}
      {ollamaStatus === 'not_installed' && (
        <div className="gov-card" style={{ maxWidth: 680, marginBottom: 20, borderColor: 'rgba(240,160,60,0.3)' }}>
          <div className="gov-card-header" style={{ background: 'rgba(240,160,60,0.08)' }}>
            <h3 style={{ color: 'var(--color-warning)' }}>⚠ {t('settings.ollamaNotDetectedTitle', 'Ollama Not Installed')}</h3>
          </div>
          <div style={{ padding: '16px 20px' }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.6, marginBottom: 16 }}>
              {t('settings.ollamaNotInstalledDesc', 'Ollama is the local AI runtime that runs models on your machine — free, private, and fully offline after first download. Click Install Ollama and it will install automatically inside the app. No browser, no terminal.')}
            </p>
            {ollamaInstalling ? (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 6 }}>{ollamaInstallStage}</div>
                <div style={{ background: 'var(--color-bg-input)', borderRadius: 4, height: 6, overflow: 'hidden' }}>
                  <div style={{ background: 'var(--color-accent)', height: '100%', width: `${ollamaInstallPct}%`, transition: 'width 0.3s ease' }} />
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 4 }}>{ollamaInstallPct}%</div>
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                className="btn-download"
                style={{ padding: '9px 20px', fontSize: 13, background: 'var(--color-accent)', color: '#fff', border: 'none', opacity: ollamaInstalling ? 0.6 : 1 }}
                disabled={ollamaInstalling}
                onClick={async () => {
                  setOllamaInstalling(true);
                  setOllamaInstallStage('Starting download…');
                  setOllamaInstallPct(0);
                  try {
                    await invoke('download_and_install_ollama');
                  } catch (e) {
                    setOllamaInstalling(false);
                    setOllamaInstallStage(`Error: ${String(e)}`);
                  }
                }}
              >
                {ollamaInstalling ? t('settings.installing', 'Installing…') : t('settings.installOllama', '⬇ Install Ollama')}
              </button>
              <button
                className="btn-secondary"
                style={{ padding: '9px 18px', fontSize: 13 }}
                onClick={() => invoke<string>('check_ollama_status')
                  .then(s => setOllamaStatus(s as 'running' | 'installed_not_running' | 'not_installed'))
                  .catch(() => setOllamaStatus('not_installed'))}
              >
                ↺ {t('settings.reCheck', 'Re-check')}
              </button>
            </div>
            <p style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 12, lineHeight: 1.5 }}>
              {t('settings.ollamaAfterInstallNote', 'After installing, Ollama runs as a background service on port 11434. No terminal needed. Click "Re-check" once it\'s running.')}
            </p>
          </div>
        </div>
      )}

      {/* ── Download Location ── */}
      <div className="gov-card" style={{ maxWidth: 680, marginBottom: 20 }}>
        <div className="gov-card-header">
          <h3>{t('settings.downloadLocation', 'Download Location')}</h3>
        </div>
        <div style={{ padding: '16px 20px' }}>
          <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 12, lineHeight: 1.5 }}>
            Ollama stores all downloaded models in this folder. Change it to save models on a different
            drive or path. <strong style={{ color: 'var(--color-warning)' }}>Restart Ollama</strong> after
            changing for the new location to take effect.
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="text"
              value={pendingPath}
              onChange={e => { setPendingPath(e.target.value); setPathStatus('idle'); }}
              placeholder={modelsPath || 'Loading…'}
              style={{
                flex: 1, background: 'rgba(0,0,0,0.3)', border: '1px solid var(--glass-border)',
                borderRadius: 6, padding: '7px 12px', fontSize: 13, color: 'var(--color-text-primary)',
                fontFamily: 'var(--font-mono)', outline: 'none', minWidth: 0,
              }}
            />
            <button
              className="btn-download"
              style={{ padding: '7px 18px', fontSize: 13, flexShrink: 0 }}
              disabled={pathStatus === 'saving' || pendingPath === modelsPath}
              onClick={handleApplyPath}
            >
              {pathStatus === 'saving' ? t('common.saving', 'Saving…') : t('common.apply', 'Apply')}
            </button>
            <button
              className="ide-btn-secondary"
              style={{ padding: '7px 14px', fontSize: 13, flexShrink: 0 }}
              disabled={pathStatus === 'saving'}
              onClick={handleResetPath}
              title={t('settings.resetToDefault', 'Reset to default (~/.ollama/models)')}
            >
              {t('common.reset', 'Reset')}
            </button>
          </div>

          {modelsPath && (
            <div style={{ marginTop: 10, fontSize: 12, color: 'var(--color-text-dim)' }}>
              {t('settings.currentLocation', 'Current location')}: <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--color-text-secondary)' }}>{modelsPath}</span>
              <button
                onClick={() => invoke('open_ollama_models_folder').catch(() => {})}
                style={{ marginLeft: 10, background: 'none', border: 'none', color: 'var(--color-accent)', fontSize: 11, cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
              >
                {t('settings.openInExplorer', 'Open in Explorer')}
              </button>
            </div>
          )}

          {pathStatus === 'saved' && (
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--color-success)' }}>
              {t('settings.pathSaved', '✓ Path saved — restart Ollama to apply')}
            </div>
          )}
          {pathStatus === 'error' && (
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--color-error)' }}>
              ✗ {pathError}
            </div>
          )}
        </div>
      </div>

      <div style={{ marginBottom: 20, maxWidth: 680 }}>
        <BitNetModelBrowser />
      </div>

      {/* ── Installed Models ── */}
      <div className="gov-card" style={{ maxWidth: 680, marginBottom: 24 }}>
        <div className="gov-card-header">
          <h3>
            {t('settings.ollamaModelsOnMachine', 'Ollama Models on This Machine')}
            {ollamaOnlyModels.length > 0 && (
              <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--color-text-dim)', marginLeft: 8 }}>
                {ollamaOnlyModels.length} installed
              </span>
            )}
          </h3>
          <button className="ide-btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={refreshInstalled}>
            {t('common.refresh', 'Refresh')}
          </button>
        </div>

        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--glass-border)', background: 'rgba(var(--color-accent-rgb),0.04)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: 4 }}>
                {t('settings.addAllModels', 'Add all installed models to Chat & IDE')}
              </div>
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                Scans your Ollama library and registers every model so it appears in the selection dropdowns.
              </div>
            </div>
            <button
              className="btn-download"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              disabled={syncStatus === 'syncing' || ollamaOnlyModels.length === 0}
              onClick={handleSyncAll}
            >
              {syncStatus === 'syncing' ? t('settings.syncing', 'Syncing…') : t('settings.syncAll', '⟳ Sync All')}
            </button>
          </div>
          {syncResult && (
            <div style={{
              marginTop: 10, fontSize: 12, padding: '6px 12px', borderRadius: 6,
              background: syncResult.startsWith('Error') ? 'rgba(248,113,113,0.1)' : 'rgba(52,211,153,0.1)',
              border: `1px solid ${syncResult.startsWith('Error') ? 'rgba(248,113,113,0.3)' : 'rgba(52,211,153,0.3)'}`,
              color: syncResult.startsWith('Error') ? 'var(--color-error)' : 'var(--color-success)',
            }}>
              {syncResult}
            </div>
          )}
        </div>

        <div style={{ padding: '14px 20px' }}>
          {ollamaOnlyModels.length === 0 ? (
            bitnetInOllama.length > 0 ? (
              <div style={{ padding: '10px 14px', background: 'rgba(99,102,241,0.07)', border: '1px solid rgba(99,102,241,0.2)', borderRadius: 8, fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                <strong style={{ color: '#818cf8' }}>⚡ {bitnetInOllama.length} BitNet model{bitnetInOllama.length !== 1 ? 's' : ''} detected in Ollama</strong>
                <br />
                {bitnetInOllama.map(m => m.name.split(':')[0]).join(', ')} — these run on the llama.cpp engine and are managed by the <strong style={{ color: 'var(--color-text-primary)' }}>BitNet Models</strong> section above. They will not appear here.
              </div>
            ) : (
              <p style={{ color: 'var(--color-text-dim)', fontSize: 13, fontStyle: 'italic', margin: 0 }}>
                {ollamaStatus === 'running' ? t('settings.noModelsInstalled', 'No models installed yet. Download one below.') : t('settings.startOllamaToSee', 'Start Ollama to see installed models.')}
              </p>
            )
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {ollamaOnlyModels.map(m => {
                const sizeGb = (m.size_bytes / 1e9).toFixed(1);
                const [family, tag] = m.name.includes(':') ? m.name.split(':') : [m.name, 'latest'];
                const isRegistered = registeredModelNames.has(m.name);
                const isAdding = addingModel === m.name;
                return (
                  <div key={m.name} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 14px', background: 'rgba(0,0,0,0.2)', borderRadius: 8, border: `1px solid ${isRegistered ? 'rgba(52,211,153,0.25)' : 'var(--glass-border)'}` }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--color-success)', boxShadow: '0 0 5px var(--color-success)', flexShrink: 0 }} />
                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)' }}>{family}</span>
                      <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 4, background: 'rgba(var(--color-accent-rgb),0.12)', border: '1px solid rgba(var(--color-accent-rgb),0.3)', color: 'var(--color-accent)', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>{tag}</span>
                      <span style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>{sizeGb} GB</span>
                    </div>
                    {isRegistered ? (
                      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-success)', flexShrink: 0, whiteSpace: 'nowrap' }}>
                        ✓ {t('settings.inMoreAi', 'In More AI')}
                      </span>
                    ) : (
                      <button
                        className="btn-download"
                        style={{ padding: '5px 14px', fontSize: 12, flexShrink: 0 }}
                        disabled={isAdding}
                        onClick={() => handleAddSingle(m)}
                      >
                        {isAdding ? t('settings.adding', 'Adding…') : t('settings.addToMoreAi', '+ Add to More AI')}
                      </button>
                    )}
                  </div>
                );
              })}
              {bitnetInOllama.length > 0 && (
                <div style={{ marginTop: 4, padding: '8px 12px', background: 'rgba(99,102,241,0.06)', border: '1px solid rgba(99,102,241,0.18)', borderRadius: 7, fontSize: 11, color: 'var(--color-text-dim)' }}>
                  ⚡ {bitnetInOllama.map(m => m.name.split(':')[0]).join(', ')} — BitNet model{bitnetInOllama.length !== 1 ? 's' : ''} managed by the BitNet engine above.
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {catalogueLoading ? (
        <div style={{ color: 'var(--color-text-secondary)', fontSize: 13, padding: '20px 0' }}>{t('settings.loadingCatalogue', 'Loading catalogue…')}</div>
      ) : (
        <div className="model-downloader">
          {categories.map(cat => {
            const models = catalogue[cat] ?? [];
            const st = states[cat] ?? { selectedModel: models[0]?.id ?? '', progress: null, hfProgress: null, isPulling: false, error: null, hfRegistered: null };
            const entry = models.find(m => m.id === st.selectedModel);
            const p = st.progress;
            const isHF = entry?.source === 'huggingface';
            const isRefreshing = refreshingCat === cat;
            const catRefreshResult = refreshResult[cat];
            const lastRefreshed = models.find(m => m.last_refreshed)?.last_refreshed;
            const hardwareFit = entry ? hardwareFitByKey[catalogueFitKey(cat, entry)] : undefined;

            return (
              <div key={cat} className="model-category-card">
                <div className="model-category-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="model-category-icon">{CATEGORY_ICONS[cat] ?? '🤖'}</span>
                    <span className="model-category-title">{cat}</span>
                    <span style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>{models.length} models</span>
                  </div>
                  <button
                    className="ide-btn-secondary"
                    style={{ fontSize: 11, padding: '3px 10px' }}
                    disabled={isRefreshing || st.isPulling}
                    onClick={() => handleRefreshCatalogue(cat)}
                    title={lastRefreshed ? `Last refreshed: ${new Date(lastRefreshed).toLocaleString()}` : 'Refresh from source'}
                  >
                    {isRefreshing ? t('settings.refreshing', '↻ Refreshing…') : t('settings.refreshList', '↻ Refresh List')}
                  </button>
                </div>

                <div className="model-category-body">
                  {catRefreshResult && (
                    <div style={{
                      marginBottom: 10, fontSize: 12, padding: '5px 10px', borderRadius: 5,
                      background: catRefreshResult.startsWith('Error') ? 'rgba(248,113,113,0.1)' : 'rgba(52,211,153,0.1)',
                      color: catRefreshResult.startsWith('Error') ? 'var(--color-error)' : 'var(--color-success)',
                    }}>
                      {catRefreshResult}
                    </div>
                  )}

                  <div className="model-select-row">
                    <select
                      className="model-select"
                      value={st.selectedModel}
                      disabled={st.isPulling}
                      onChange={e =>
                        setStates(prev => ({
                          ...prev,
                          [cat]: { ...prev[cat], selectedModel: e.target.value, progress: null, hfProgress: null, error: null },
                        }))
                      }
                    >
                      {models.map(m => (
                        <option key={m.id} value={m.id}>
                          {m.label}{m.size_label ? ` — ${m.size_label}` : ''}{m.pinned === 0 ? ' ✦' : ''}
                        </option>
                      ))}
                    </select>

                    <button
                      className="btn-download"
                      disabled={st.isPulling || (!isHF && ollamaStatus !== 'running')}
                      onClick={() => handleDownload(cat)}
                    >
                      {st.isPulling ? (isHF ? t('settings.downloading', 'Downloading…') : t('settings.pulling', 'Pulling…')) : t('settings.download', '↓ Download')}
                    </button>
                  </div>

                  {entry?.description && (
                    <div className="model-description">{entry.description}</div>
                  )}

                  {entry && (
                    <div
                      data-testid="catalogue-model-metadata"
                      style={{
                        marginTop: 8,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7,
                        fontSize: 11,
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(var(--color-accent-rgb),0.12)', color: 'var(--color-accent)' }}>
                          Runtime: {(entry.runtime_target ?? 'local runtime').replace(/_/g, ' ')}
                        </span>
                        <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(255,255,255,0.06)', color: 'var(--color-text-secondary)' }}>
                          Tier: {entry.quality_tier || 'balanced'}
                        </span>
                        <span
                          data-testid="catalogue-hardware-fit"
                          title={hardwareFit ? `${hardwareFit.reason} ${hardwareFit.recommendation}` : 'Checking this computer against the model requirements'}
                          style={{ padding: '2px 7px', borderRadius: 5, ...fitChipStyle(hardwareFit?.fit) }}
                        >
                          Fit: {hardwareFit?.fit ?? 'checking'}
                        </span>
                        {((entry.input_modalities ?? []).length > 0 || (entry.output_modalities ?? []).length > 0) && (
                          <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(255,255,255,0.06)' }}>
                            {((entry.input_modalities ?? [])[0] || 'text')} to {((entry.output_modalities ?? [])[0] || 'text')}
                          </span>
                        )}
                        {entry.download_size_bytes != null && entry.download_size_bytes > 0 && (
                          <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(255,255,255,0.06)' }}>
                            Download: {formatOfflineBytes(entry.download_size_bytes)}
                          </span>
                        )}
                        {entry.installed_size_bytes != null && entry.installed_size_bytes > 0 && (
                          <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(255,255,255,0.06)' }}>
                            Installed: {formatOfflineBytes(entry.installed_size_bytes)}
                          </span>
                        )}
                        {entry.recommended_ram_mb != null && entry.recommended_ram_mb > 0 && (
                          <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(255,255,255,0.06)' }}>
                            RAM: {(entry.recommended_ram_mb / 1024).toFixed(0)} GB recommended
                          </span>
                        )}
                        {entry.recommended_vram_mb != null && entry.recommended_vram_mb > 0 ? (
                          <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(255,255,255,0.06)' }}>
                            VRAM: {(entry.recommended_vram_mb / 1024).toFixed(0)} GB recommended
                          </span>
                        ) : entry.cpu_supported ? (
                          <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(52,211,153,0.10)', color: 'var(--color-success)' }}>
                            CPU supported
                          </span>
                        ) : null}
                        {entry.minimum_disk_gb != null && entry.minimum_disk_gb > 0 && (
                          <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(255,255,255,0.06)' }}>
                            Disk: {entry.minimum_disk_gb} GB+
                          </span>
                        )}
                      </div>

                      {((entry.best_for ?? []).length > 0 || (entry.capability_tags ?? []).length > 0) && (
                        <div>
                          Best for: {[...(entry.best_for ?? []), ...(entry.capability_tags ?? []).slice(0, 3)]
                            .filter(Boolean)
                            .slice(0, 6)
                            .join(', ')}
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                        {entry.source_url && (
                          <a
                            href={entry.source_url}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: 'var(--color-accent)', textDecoration: 'underline' }}
                          >
                            Source
                          </a>
                        )}
                        {entry.license_notes && <span>{entry.license_notes}</span>}
                        {entry.last_verified_at && (
                          <span style={{ color: 'var(--color-text-dim)' }}>
                            Verified {new Date(entry.last_verified_at).toLocaleDateString()}
                          </span>
                        )}
                      </div>

                      {(entry.deprecation_status ?? 'current') !== 'current' && (
                        <div style={{ color: 'var(--color-warning)' }}>
                          Status: {entry.deprecation_status ?? 'current'}
                          {entry.recommended_replacement ? ` - use ${entry.recommended_replacement} instead.` : ''}
                        </div>
                      )}
                    </div>
                  )}

                  {CATEGORY_NOTES[cat] && (
                    <div className="model-category-note">{t(`settings.catNote.${cat.replace(/ /g, '_')}`, CATEGORY_NOTES[cat])}</div>
                  )}

                  {st.isPulling && p && !isHF && (
                    <div>
                      <div className="pull-progress-bar-track">
                        <div className="pull-progress-bar-fill" style={{ width: `${p.percent ?? 0}%` }} />
                      </div>
                      <div className="pull-progress-status">
                        <span>{p.status}</span>
                        {p.percent != null && <span className="pull-progress-pct">{p.percent.toFixed(1)}%</span>}
                      </div>
                      {modelsPath && (
                        <div style={{ marginTop: 4, fontSize: 11, color: 'var(--color-text-dim)', fontFamily: 'var(--font-mono)', wordBreak: 'break-all' }}>
                          → {modelsPath}
                        </div>
                      )}
                    </div>
                  )}

                  {st.isPulling && st.hfProgress && isHF && (
                    <div>
                      <div className="pull-progress-bar-track">
                        <div className="pull-progress-bar-fill" style={{ width: `${st.hfProgress.percent}%` }} />
                      </div>
                      <div className="pull-progress-status">
                        <span>
                          {st.hfProgress.filename
                            ? `${st.hfProgress.filename} (${st.hfProgress.file_index}/${st.hfProgress.file_count})`
                            : `File ${st.hfProgress.file_index} of ${st.hfProgress.file_count}`}
                        </span>
                        <span className="pull-progress-pct">{st.hfProgress.percent.toFixed(1)}%</span>
                      </div>
                      {st.hfProgress.total_bytes > 0 && (
                        <div style={{ marginTop: 4, fontSize: 11, color: 'var(--color-text-dim)' }}>
                          {(st.hfProgress.bytes_downloaded / 1_073_741_824).toFixed(2)} GB
                          {' / '}
                          {(st.hfProgress.total_bytes / 1_073_741_824).toFixed(2)} GB
                        </div>
                      )}
                    </div>
                  )}

                  {p?.done && !st.isPulling && !isHF && (
                    <div className="pull-done-badge">✓ {t('settings.downloadedAddedToChat', 'Downloaded & added to Chat / IDE')}</div>
                  )}
                  {st.hfProgress?.done && !st.isPulling && isHF && (
                    <div>
                      {st.hfRegistered === true ? (
                        <div className="pull-done-badge">✓ {t('settings.downloadedAddedChat', 'Downloaded & added to Chat')}</div>
                      ) : st.hfRegistered === false ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                          <div className="pull-done-badge" style={{ background: 'rgba(251,191,36,0.1)', borderColor: 'rgba(251,191,36,0.4)', color: '#fbbf24' }}>
                            ✓ {t('settings.downloadedNotRegistered', 'Downloaded — not yet in AI registry')}
                          </div>
                          <button
                            className="btn-download"
                            style={{ fontSize: 11, padding: '4px 12px' }}
                            onClick={() => registerHfModel(cat)}
                          >
                            + {t('settings.addToChat', 'Add to Chat')}
                          </button>
                        </div>
                      ) : (
                        <div className="pull-done-badge">✓ {t('settings.downloadedToCache', 'Downloaded to local model cache')}</div>
                      )}
                    </div>
                  )}
                  {st.error && (
                    <div className="pull-error-badge" data-testid="catalogue-download-repair">
                      <div>{st.error}</div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                        <button
                          className="btn-secondary"
                          style={{ fontSize: 11, padding: '4px 10px' }}
                          disabled={st.isPulling}
                          onClick={() => handleDownload(cat)}
                        >
                          Retry Download
                        </button>
                        <button
                          className="btn-secondary"
                          style={{ fontSize: 11, padding: '4px 10px' }}
                          disabled={isRefreshing || st.isPulling}
                          onClick={() => handleRefreshCatalogue(cat)}
                        >
                          Repair List
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Discover More Ollama Models ── */}
      <div className="gov-card" style={{ maxWidth: 680, marginTop: 24 }}>
        <div className="gov-card-header">
          <h3>{t('settings.discoverTitle', '🔍 Discover More Ollama Models')}</h3>
        </div>
        <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>

          {/* Search the Ollama library */}
          <div>
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
              {t('settings.discoverSearchLabel', 'Search the full Ollama library — results exclude cloud-hosted models:')}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                value={ollamaSearch}
                onChange={e => setOllamaSearch(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleOllamaSearch(ollamaSearch); }}
                placeholder={t('settings.discoverSearchPlaceholder', 'Search models (e.g. llama, mistral, phi, gemma…)')}
                style={{ flex: 1, background: 'rgba(0,0,0,0.3)', border: '1px solid var(--glass-border)', borderRadius: 6, padding: '7px 12px', fontSize: 13, color: 'var(--color-text-primary)', outline: 'none', minWidth: 0 }}
              />
              <button
                className="btn-download"
                style={{ padding: '7px 18px', fontSize: 13, flexShrink: 0 }}
                disabled={ollamaSearchLoading || !ollamaSearch.trim()}
                onClick={() => handleOllamaSearch(ollamaSearch)}
              >
                {ollamaSearchLoading ? t('settings.searching', 'Searching…') : t('settings.search', 'Search')}
              </button>
            </div>
            {ollamaSearchError && (
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--color-error)' }}>✗ {ollamaSearchError}</div>
            )}
            {ollamaSearchResults.length > 0 && (
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 360, overflowY: 'auto' }}>
                {ollamaSearchResults.map(m => (
                  <div key={m.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 14px', background: 'rgba(0,0,0,0.2)', borderRadius: 8, border: '1px solid var(--glass-border)' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                        {m.label}
                        {m.size_label && <span style={{ fontSize: 11, color: 'var(--color-text-dim)', fontWeight: 400, marginLeft: 6 }}>— {m.size_label}</span>}
                      </div>
                      {m.description && (
                        <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.description}</div>
                      )}
                    </div>
                    <button
                      className="btn-download"
                      style={{ padding: '5px 14px', fontSize: 12, flexShrink: 0, marginLeft: 10 }}
                      disabled={manualPullActive || ollamaStatus !== 'running'}
                      onClick={() => m.ollama_name && handleManualPullByName(m.ollama_name)}
                    >
                      {t('settings.pull', '↓ Pull')}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Manual pull by name */}
          <div style={{ borderTop: '1px solid var(--glass-border)', paddingTop: 16 }}>
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
              {t('settings.discoverPullLabel', 'Pull any model by exact name — e.g.')}{' '}
              <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11, background: 'rgba(255,255,255,0.06)', padding: '1px 5px', borderRadius: 3 }}>deepseek-r1:7b</code>,{' '}
              <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11, background: 'rgba(255,255,255,0.06)', padding: '1px 5px', borderRadius: 3 }}>phi4-mini</code>,{' '}
              <code style={{ fontFamily: 'var(--font-mono)', fontSize: 11, background: 'rgba(255,255,255,0.06)', padding: '1px 5px', borderRadius: 3 }}>llama3.3:70b</code>:
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                value={manualPullName}
                onChange={e => { setManualPullName(e.target.value); setManualPullError(null); }}
                onKeyDown={e => { if (e.key === 'Enter') handleManualPullByName(manualPullName); }}
                placeholder={t('settings.discoverPullPlaceholder', 'model:tag')}
                style={{ flex: 1, background: 'rgba(0,0,0,0.3)', border: '1px solid var(--glass-border)', borderRadius: 6, padding: '7px 12px', fontSize: 13, color: 'var(--color-text-primary)', fontFamily: 'var(--font-mono)', outline: 'none', minWidth: 0 }}
              />
              <button
                className="btn-download"
                style={{ padding: '7px 18px', fontSize: 13, flexShrink: 0 }}
                disabled={manualPullActive || !manualPullName.trim() || ollamaStatus !== 'running'}
                onClick={() => handleManualPullByName(manualPullName)}
              >
                {manualPullActive ? t('settings.pulling', 'Pulling…') : t('settings.pull', '↓ Pull')}
              </button>
            </div>
            {manualPullError && (
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--color-error)' }}>✗ {manualPullError}</div>
            )}
            {manualPullActive && manualPullProgress && (
              <div style={{ marginTop: 10 }}>
                <div className="pull-progress-bar-track">
                  <div className="pull-progress-bar-fill" style={{ width: `${manualPullProgress.percent ?? 0}%` }} />
                </div>
                <div className="pull-progress-status">
                  <span>{manualPullProgress.status}</span>
                  {manualPullProgress.percent != null && <span className="pull-progress-pct">{manualPullProgress.percent.toFixed(1)}%</span>}
                </div>
              </div>
            )}
            {!manualPullActive && manualPullProgress?.done && (
              <div className="pull-done-badge">✓ {t('settings.downloadedAddedToChat', 'Downloaded & added to Chat / IDE')}</div>
            )}
            {ollamaStatus !== 'running' && (
              <div style={{ marginTop: 8, fontSize: 11, color: 'var(--color-text-dim)' }}>
                {t('settings.discoverOllamaRequired', 'Ollama must be running to pull models.')}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

// ── GPU Preference Panel ──────────────────────────────────────────────────────

interface GpuAdapter { name: string; vram_mb: number; is_dedicated: boolean; }
interface OllamaLocalModel { name: string; size_bytes: number; modified_at: string; }
interface OllamaRunningModel { name: string; size_bytes: number; size_vram: number; vram_fraction: number; }
type GpuApplyStatus = 'idle' | 'applying' | 'success' | 'error';

function GpuPanel() {
  const { t } = useTranslation();
  const [adapters, setAdapters]         = useState<GpuAdapter[]>([]);
  const [preference, setPreference]     = useState<number>(0);
  const [pending, setPending]           = useState<number>(0);
  const [status, setStatus]             = useState<GpuApplyStatus>('idle');
  const [errorMsg, setErrorMsg]         = useState<string>('');
  const [loading, setLoading]           = useState(true);
  const [runningModels, setRunningModels] = useState<OllamaRunningModel[]>([]);
  
  const [localLimit, setLocalLimit] = useState<number>(1);
  const [cloudLimit, setCloudLimit] = useState<number>(4);

  const refreshOllamaPs = useCallback(async () => {
    const ps = await invoke<OllamaRunningModel[]>('get_ollama_ps').catch(() => []);
    setRunningModels(ps);
  }, []);

  useEffect(() => {
    Promise.all([
      invoke<GpuAdapter[]>('list_gpu_adapters').catch(() => [] as GpuAdapter[]),
      invoke<number>('get_gpu_preference').catch(() => 0),
    ]).then(([gpus, pref]) => {
      setAdapters(gpus);
      setPreference(pref);
      setPending(pref);
    }).finally(() => setLoading(false));
    refreshOllamaPs();
    
    invoke<{ local: number, cloud: number }>('get_concurrency_limits').then(l => {
      setLocalLimit(l.local);
      setCloudLimit(l.cloud);
    }).catch(console.error);
  }, []);

  const handleApply = async () => {
    setStatus('applying');
    setErrorMsg('');
    try {
      await invoke('set_gpu_preference', { preference: pending });
      setPreference(pending);
      setStatus('success');
    } catch (e) {
      setErrorMsg(String(e));
      setStatus('error');
    }
  };

  const prefLabel = (n: number) =>
    n === 0 ? 'System Default' : n === 1 ? 'Power Saving (Integrated)' : 'High Performance (Dedicated)';

  const fmtBytes = (b: number) => b >= 1e9 ? `${(b/1e9).toFixed(1)} GB` : `${(b/1e6).toFixed(0)} MB`;

  return (
    <>
      <div className="settings-header">
        <h2>{t('settings.nav.performance', 'Performance')}</h2>
        <p className="settings-description">
          The <strong>UI Renderer preference</strong> tells Windows which GPU to use for the More AI interface (WebView2).
          It does <em>not</em> control Ollama — Ollama manages its own GPU assignment independently.
          If a model runs slow, it usually means it doesn't fit in VRAM and is offloading layers to system RAM.
          See the <strong>Ollama GPU Status</strong> card below to diagnose this.
        </p>
      </div>

      {/* ── Ollama GPU Status ── */}
      <div className="gov-card" style={{ maxWidth: 680, marginBottom: 20 }}>
        <div className="gov-card-header">
          <h3>{t('settings.ollamaGpuStatus', 'Ollama GPU Status')}</h3>
          <button
            className="btn-secondary"
            onClick={refreshOllamaPs}
            style={{ fontSize: 12, padding: '4px 10px' }}
          >
            {t('common.refresh', 'Refresh')}
          </button>
        </div>
        <div className="gov-details">
          {runningModels.length === 0 ? (
            <p style={{ color: 'var(--color-text-dim)', fontSize: 13, fontStyle: 'italic' }}>
              {t('settings.noModelsLoaded', 'No models currently loaded — send a prompt to load a model, then refresh.')}
            </p>
          ) : (
            runningModels.map(m => {
              const pct = Math.round(m.vram_fraction * 100);
              const fullyLoaded = pct >= 99;
              const partiallyLoaded = pct > 0 && pct < 99;
              const cpuOnly = pct === 0;
              return (
                <div key={m.name} style={{ marginBottom: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                      {m.name}
                    </span>
                    <span style={{
                      fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 4,
                      background: fullyLoaded  ? 'rgba(52,211,153,0.12)'
                                : partiallyLoaded ? 'rgba(251,191,36,0.12)'
                                : 'rgba(248,113,113,0.12)',
                      border: `1px solid ${fullyLoaded ? 'rgba(52,211,153,0.35)' : partiallyLoaded ? 'rgba(251,191,36,0.35)' : 'rgba(248,113,113,0.35)'}`,
                      color: fullyLoaded ? 'var(--color-success)' : partiallyLoaded ? 'var(--color-warning)' : 'var(--color-error)',
                    }}>
                      {fullyLoaded ? `100% ${t('settings.gpu', 'GPU')}` : cpuOnly ? t('settings.cpuOnly', 'CPU only') : `${pct}% ${t('settings.gpu', 'GPU')}`}
                    </span>
                  </div>
                  {/* VRAM bar */}
                  <div style={{ height: 8, background: 'rgba(255,255,255,0.06)', borderRadius: 4, overflow: 'hidden', marginBottom: 5 }}>
                    <div style={{
                      height: '100%', borderRadius: 4,
                      width: `${pct}%`,
                      background: fullyLoaded  ? 'linear-gradient(90deg, var(--color-success), #34d399)'
                                : partiallyLoaded ? 'linear-gradient(90deg, var(--color-warning), #fbbf24)'
                                : 'var(--color-error)',
                      transition: 'width 0.4s ease',
                    }} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--color-text-dim)' }}>
                    <span>{t('settings.vram', 'VRAM')}: {fmtBytes(m.size_vram)}</span>
                    <span>{t('common.total', 'Total')}: {fmtBytes(m.size_bytes)}</span>
                  </div>
                  {partiallyLoaded && (
                    <div className="gov-warning-box" style={{ marginTop: 8, fontSize: 12 }}>
                      <strong>Slow inference:</strong> {fmtBytes(m.size_bytes - m.size_vram)} is running on system RAM.
                      The model is too large for your GPU's VRAM. Use a smaller model (e.g. 8B instead of 70B)
                      for faster responses.
                    </div>
                  )}
                  {cpuOnly && (
                    <div className="gov-error-box" style={{ marginTop: 8, fontSize: 12 }}>
                      <strong>CPU-only mode:</strong> Ollama could not find a compatible GPU (no CUDA/ROCm).
                      Install the correct GPU drivers for hardware acceleration.
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="gov-card" style={{ maxWidth: 680 }}>
        <div className="gov-card-header">
          <h3>{t('settings.uiRendererGpu', 'UI Renderer GPU Preference')}</h3>
        </div>
        <div className="gov-details">
          {loading ? (
            <p style={{ color: 'var(--color-text-dim)', fontSize: 13 }}>{t('settings.detectingGpus', 'Detecting GPUs…')}</p>
          ) : (
            <>
              {/* Detected adapters */}
              {adapters.length > 0 && (
                <div style={{ marginBottom: 8 }}>
                  <div className="gov-label" style={{ marginBottom: 8 }}>{t('settings.detectedGpus', 'Detected GPUs')}</div>
                  {adapters.map(g => (
                    <div key={g.name} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                      <span style={{
                        fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 4,
                        background: g.is_dedicated ? 'rgba(99,102,241,0.15)' : 'rgba(139,144,168,0.12)',
                        border: `1px solid ${g.is_dedicated ? 'rgba(99,102,241,0.4)' : 'var(--color-border)'}`,
                        color: g.is_dedicated ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                        flexShrink: 0,
                      }}>
                        {g.is_dedicated ? t('settings.dedicated', 'DEDICATED') : t('settings.integrated', 'INTEGRATED')}
                      </span>
                      <span style={{ fontSize: 13, color: 'var(--color-text-primary)' }}>{g.name}</span>
                      {g.vram_mb > 0 && (
                        <span style={{ fontSize: 11, color: 'var(--color-text-dim)', marginLeft: 'auto' }}>
                          {g.vram_mb >= 1024 ? `${(g.vram_mb / 1024).toFixed(1)} GB` : `${g.vram_mb} MB`} VRAM
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Preference selector */}
              <div className="gov-row" style={{ marginTop: 12 }}>
                <span className="gov-label">{t('settings.preference', 'Preference')}</span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {[0, 1, 2].map(val => (
                    <label key={val} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                      <input
                        type="radio"
                        name="gpu-pref"
                        value={val}
                        checked={pending === val}
                        onChange={() => { setPending(val); setStatus('idle'); }}
                        style={{ accentColor: 'var(--color-accent)', width: 15, height: 15 }}
                      />
                      <span style={{ fontSize: 13, color: 'var(--color-text-primary)' }}>
                        {prefLabel(val)}
                        {val === 0 && <span style={{ color: 'var(--color-text-dim)', fontSize: 11, marginLeft: 6 }}>— let Windows decide</span>}
                        {val === 2 && <span style={{ color: 'var(--color-text-dim)', fontSize: 11, marginLeft: 6 }}>— recommended for best performance</span>}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Apply row */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 20 }}>
                <button
                  className="btn-primary"
                  onClick={handleApply}
                  disabled={status === 'applying' || pending === preference}
                  style={{ padding: '8px 24px', fontSize: 13 }}
                >
                  {status === 'applying' ? t('settings.applying', 'Applying…') : t('common.apply', 'Apply')}
                </button>

                {status === 'success' && (
                  <div className="gpu-status-badge gpu-status-ok">
                    <span>✓</span> {t('settings.savedRestartMoreAi', 'Saved — restart More AI to activate')}
                  </div>
                )}
                {status === 'error' && (
                  <div className="gpu-status-badge gpu-status-err">
                    <span>✗</span> {errorMsg || 'Failed to write preference'}
                  </div>
                )}
                {pending === preference && status === 'idle' && preference > 0 && (
                  <span style={{ fontSize: 12, color: 'var(--color-text-dim)' }}>
                    {t('settings.currentlySetTo', 'Currently set to')}: <strong style={{ color: 'var(--color-accent)' }}>{prefLabel(preference)}</strong>
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      
      {/* ── Concurrency Scheduler (Phase 6D) ── */}
      <div className="gov-card" style={{ maxWidth: 680, marginTop: 20 }}>
        <div className="gov-card-header">
          <h3>Model Concurrency Scheduler (Phase 6D)</h3>
        </div>
        <div className="gov-details">
          <p style={{ fontSize: 13, color: 'var(--color-text-dim)', margin: '0 0 16px 0' }}>
            Control how many models can run simultaneously. 
            Local models consume VRAM, so keep the limit low (1-2) unless you have multiple GPUs.
            Cloud models have no VRAM cost, but high limits may trigger API rate limits.
          </p>
          
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                Local Model Concurrency Limit
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input 
                  type="range" 
                  min="1" max="4" step="1" 
                  value={localLimit}
                  onChange={e => {
                    const val = parseInt(e.target.value, 10);
                    setLocalLimit(val);
                    invoke('set_concurrency_limits', { local: val, cloud: cloudLimit }).catch(console.error);
                  }}
                />
                <span style={{ fontSize: 13, fontWeight: 600, width: 24, textAlign: 'right' }}>{localLimit}</span>
              </div>
            </div>
            
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)' }}>
                Cloud Model Concurrency Limit
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input 
                  type="range" 
                  min="1" max="10" step="1" 
                  value={cloudLimit}
                  onChange={e => {
                    const val = parseInt(e.target.value, 10);
                    setCloudLimit(val);
                    invoke('set_concurrency_limits', { local: localLimit, cloud: val }).catch(console.error);
                  }}
                />
                <span style={{ fontSize: 13, fontWeight: 600, width: 24, textAlign: 'right' }}>{cloudLimit}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* ── Agent Performance Settings (Task 6.7) ── */}
      <div className="gov-card" style={{ maxWidth: 680, marginTop: 20 }}>
        <div className="gov-card-header">
          <h3>Agent Performance</h3>
        </div>
        <div className="gov-details">
          <ExecSummaryToggle />
        </div>
      </div>

    </>
  );
}

// ── Exec Summary Toggle ───────────────────────────────────────────────────────
function ExecSummaryToggle() {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    invoke<string>('get_app_config_value', { key: 'show_execution_summary' })
      .then(val => setEnabled(val !== 'false'))
      .catch(() => setEnabled(true));
  }, []);

  const toggle = async () => {
    const next = !enabled;
    setEnabled(next);
    await invoke('set_app_config_value', { key: 'show_execution_summary', value: next ? 'true' : 'false' }).catch(console.error);
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0' }}>
      <div>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text-primary)' }}>
          {t('settings.showExecSummary', 'Show Execution Summary after runs')}
        </div>
        <div style={{ fontSize: 12, color: 'var(--color-text-dim)', marginTop: 2 }}>
          Displays a collapsible panel with timing, tokens, routing, and bottleneck info after each session.
        </div>
      </div>
      <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', gap: 6 }}>
        <input
          type="checkbox"
          checked={enabled ?? true}
          onChange={toggle}
          style={{ width: 16, height: 16, accentColor: 'var(--color-accent)' }}
        />
        <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
          {enabled ?? true ? t('common.on', 'On') : t('common.off', 'Off')}
        </span>
      </label>
    </div>
  );
}

// ── Services Panel ───────────────────────────────────────────────────────────

interface PortStatus {
  port: number;
  label: string;
  desc: string;
  in_use: boolean;
  pid: number | null;
}

interface ServiceInfo {
  id: string;
  name: string;
  port: number;
  status: string;
  vram_gb: number;
  required_vram_gb: number;
}

interface Job {
  id: string;
  service_id: string;
  priority: string;
  status: string;
  created_at: number;
}

// Services with a restart command — kill clears the port, then the command brings it back up.
const RESTARTABLE_PORTS: Record<number, { cmd: string; label: string }> = {
  11434: { cmd: 'start_ollama_server', label: 'Restart Ollama' },
  7870:  { cmd: 'start_browser_server', label: 'Restart Browser Agent' },
};

function ServicesPanel() {
  const { t } = useTranslation();
  const [ports, setPorts] = useState<PortStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);
  const [killError, setKillError] = useState<Record<number, string>>({});
  const [killSuccess, setKillSuccess] = useState<Record<number, boolean>>({});
  const [restarting, setRestarting] = useState<Record<number, boolean>>({});
  const [restartSuccess, setRestartSuccess] = useState<Record<number, boolean>>({});
  const [restartError, setRestartError] = useState<Record<number, string>>({});
  const [hfToken, setHfToken] = useState('');
  const [hfHint, setHfHint] = useState('');
  const [hfSaving, setHfSaving] = useState(false);
  const [hfSaved, setHfSaved] = useState(false);
  const [registry, setRegistry] = useState<ServiceInfo[]>([]);
  const [vramBudget, setVramBudget] = useState<number>(12);
  const [jobQueue, setJobQueue] = useState<Job[]>([]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await invoke<PortStatus[]>('check_all_ports');
      setPorts(result);
      
      const reg = await invoke<ServiceInfo[]>('get_service_registry');
      setRegistry(reg);
      
      const b = await invoke<number>('get_vram_budget');
      setVramBudget(b);
      
      const q = await invoke<Job[]>('get_job_queue');
      setJobQueue(q);
      
      setKillSuccess({});
      setKillError({});
    } catch (e) {
      console.error('check_all_ports or registry failed:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    invoke<string>('get_hf_token_hint').then(setHfHint).catch(() => {});
  }, []);

  // Re-check port statuses whenever the startup cleanup or any kill completes.
  // Without this, stale PIDs from the previous session stay visible even after
  // the 800ms startup cleanup has already killed them.
  useEffect(() => {
    const unl = listen<{ msg: string }>('services:log', () => {
      setTimeout(refresh, 300);
    });
    return () => { unl.then(f => f()); };
  }, [refresh]);

  // Kill the process on a port. Tries session-owned kill first; if the process
  // was started by a prior session (stale/zombie), automatically falls through
  // to force_kill_managed_port which works on any known More AI port.
  const killWithFallback = async (port: number): Promise<void> => {
    try {
      await invoke('kill_port', { port });
    } catch (e) {
      const msg = String(e);
      if (msg.includes('not started by this More AI session')) {
        // Stale process from a prior session — force-kill it
        await invoke('force_kill_managed_port', { port });
      } else {
        throw e;
      }
    }
  };

  const handleKill = async (port: number) => {
    setBusy(port);
    setKillError(prev => ({ ...prev, [port]: '' }));
    try {
      await killWithFallback(port);
      setKillSuccess(prev => ({ ...prev, [port]: true }));
      setTimeout(refresh, 800);
    } catch (e) {
      setKillError(prev => ({ ...prev, [port]: String(e) }));
    } finally {
      setBusy(null);
    }
  };

  const handleKillAndRestart = async (port: number) => {
    const svc = RESTARTABLE_PORTS[port];
    if (!svc) return;
    setBusy(port);
    setKillError(prev => ({ ...prev, [port]: '' }));
    setRestartError(prev => ({ ...prev, [port]: '' }));
    try {
      await killWithFallback(port);
      setRestarting(prev => ({ ...prev, [port]: true }));
      // Brief pause so the OS releases the port before we re-bind it
      await new Promise(r => setTimeout(r, 1200));
      await invoke(svc.cmd);
      setRestartSuccess(prev => ({ ...prev, [port]: true }));
      setRestarting(prev => ({ ...prev, [port]: false }));
      setTimeout(refresh, 1000);
    } catch (e) {
      setRestarting(prev => ({ ...prev, [port]: false }));
      setRestartError(prev => ({ ...prev, [port]: String(e) }));
    } finally {
      setBusy(null);
    }
  };

  const autoRestartNote: Record<number, string> = {
    1420: 'Port cleared. Close and relaunch the app to start fresh.',
    7861: 'Will auto-restart next time you create a song in the Music tab.',
    7870: 'Browser Agent (Playwright). Kill stops it; Restart brings it back up immediately.',
  };

  const handleSaveHfToken = async () => {
    if (!hfToken.trim()) return;
    setHfSaving(true);
    setHfSaved(false);
    try {
      await invoke('store_hf_token', { token: hfToken.trim() });
      const hint = await invoke<string>('get_hf_token_hint').catch(() => '');
      setHfHint(hint);
      setHfToken('');
      setHfSaved(true);
      setTimeout(() => setHfSaved(false), 3000);
    } catch (e) {
      console.error('store_hf_token failed:', e);
    } finally {
      setHfSaving(false);
    }
  };

  const handleClearHfToken = async () => {
    try {
      await invoke('clear_hf_token');
    } catch (e) {
      console.error('clear_hf_token failed:', e);
    }
    setHfHint('');
    setHfToken('');
  };

  return (
    <div style={{ maxWidth: 660, padding: '28px 32px' }}>

      {/* HuggingFace token */}
      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 10, padding: '18px 22px', marginBottom: 28 }}>
        <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text-primary)', margin: '0 0 4px' }}>
          {t('settings.hfToken', 'HuggingFace Access Token')}
        </h3>
        <p style={{ fontSize: 12, color: 'var(--color-text-dim)', margin: '0 0 12px' }}>
          Required for gated models (FLUX.1-dev, SD 3.5 Medium, etc.). Create a token at huggingface.co → Settings → Access Tokens.
        </p>
        {hfHint && (
          <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', margin: '0 0 10px' }}>
            {t('settings.savedToken', 'Saved token')}: <code style={{ background: 'var(--color-bg)', padding: '1px 5px', borderRadius: 4 }}>{hfHint}</code>
          </p>
        )}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            type="password"
            value={hfToken}
            onChange={e => setHfToken(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleSaveHfToken()}
            placeholder="hf_…"
            style={{ flex: 1, background: 'var(--color-input-bg)', border: '1px solid var(--color-border)', borderRadius: 6, padding: '6px 10px', color: 'var(--color-text-primary)', fontSize: 13 }}
          />
          <button
            className="ide-btn-primary"
            onClick={handleSaveHfToken}
            disabled={hfSaving || !hfToken.trim()}
            style={{ fontSize: 12, padding: '6px 14px', whiteSpace: 'nowrap' }}
          >
            {hfSaving ? t('common.saving', 'Saving…') : t('settings.saveToken', 'Save Token')}
          </button>
          {hfHint && (
            <button
              className="ide-btn-secondary"
              onClick={handleClearHfToken}
              style={{ fontSize: 12, padding: '6px 14px' }}
            >
              {t('common.clear', 'Clear')}
            </button>
          )}
        </div>
        {hfSaved && (
          <p style={{ fontSize: 12, color: 'var(--color-success)', margin: '8px 0 0' }}>{t('settings.tokenSaved', '✓ Token saved securely.')}</p>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--color-text-primary)', margin: 0 }}>
            VRAM Budget Manager (Phase 6B)
          </h2>
          <p style={{ fontSize: 13, color: 'var(--color-text-dim)', marginTop: 4 }}>
            Control maximum compute allocation across parallel service backends.
          </p>
        </div>
        <button className="ide-btn-secondary" onClick={refresh} disabled={loading} style={{ fontSize: 12, padding: '5px 14px' }}>
          {loading ? 'Checking…' : '↺ Refresh'}
        </button>
      </div>

      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 10, padding: '18px 22px', marginBottom: 28 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text-primary)', margin: 0 }}>
            {t('settings.globalVramBudget', 'Global VRAM Budget')}: {vramBudget} GB
          </h3>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
             <input 
               type="range" 
               min="4" 
               max="24" 
               step="0.5" 
               value={vramBudget}
               onChange={e => {
                 const v = Number(e.target.value);
                 setVramBudget(v);
                 invoke('set_vram_budget', { gb: v }).catch(console.error);
               }}
             />
             <span style={{ fontSize: 13, fontWeight: 600, width: 40, textAlign: 'right' }}>{vramBudget}G</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {registry.map(s => {
            const isActive = s.status === 'running' || s.status === 'zombie';
            const usagePercent = isActive ? (s.vram_gb / vramBudget) * 100 : 0;
            return (
              <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 13 }}>
                <div style={{ width: 140, fontWeight: isActive ? 600 : 400, color: isActive ? 'var(--color-text-primary)' : 'var(--color-text-dim)' }}>
                  {s.name}
                </div>
                <div style={{ width: 50, color: 'var(--color-text-dim)', textAlign: 'right' }}>
                  {isActive ? s.vram_gb.toFixed(1) + ' GB' : '--'}
                </div>
                <div style={{ flex: 1, height: 8, background: 'var(--color-bg)', borderRadius: 4, overflow: 'hidden' }}>
                  {isActive && (
                    <div style={{ width: `${Math.min(100, usagePercent)}%`, height: '100%', background: s.status === 'zombie' ? 'var(--color-error)' : 'var(--accent-color)' }} />
                  )}
                </div>
                <div style={{ width: 60, fontSize: 11, textAlign: 'right', color: s.status === 'running' ? 'var(--color-success)' : s.status === 'zombie' ? 'var(--color-error)' : 'var(--color-text-dim)' }}>
                  {s.status.toUpperCase()}
                </div>
              </div>
            );
          })}

          <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: 12, fontSize: 13, fontWeight: 600 }}>
             <div style={{ width: 140, color: 'var(--color-text-primary)' }}>{t('settings.available', 'Available')}</div>
             <div style={{ width: 50, color: 'var(--color-success)', textAlign: 'right' }}>
                {Math.max(0, vramBudget - registry.reduce((a, b) => a + b.vram_gb, 0)).toFixed(1)} GB
             </div>
             <div style={{ flex: 1, height: 8, background: 'var(--color-bg)', borderRadius: 4, overflow: 'hidden' }}>
                <div style={{ width: `${Math.min(100, (Math.max(0, vramBudget - registry.reduce((a, b) => a + b.vram_gb, 0)) / vramBudget) * 100)}%`, height: '100%', background: 'var(--color-success)' }} />
             </div>
             <div style={{ width: 60 }} />
          </div>
        </div>
      </div>
      
      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 10, padding: '18px 22px', marginBottom: 28 }}>
        <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-text-primary)', margin: '0 0 16px' }}>
          Job Queue (Phase 6C)
        </h3>
        
        {jobQueue.length === 0 ? (
          <p style={{ fontSize: 13, color: 'var(--color-text-dim)', margin: 0 }}>{t('settings.noJobsWaiting', 'No jobs waiting.')}</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {jobQueue.map(job => (
              <div key={job.id} style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 13, padding: '8px 12px', background: 'var(--color-bg)', borderRadius: 6 }}>
                <div style={{ fontWeight: 600, width: 120 }}>{job.service_id}</div>
                <div style={{ flex: 1, color: 'var(--color-text-secondary)' }}>{t('settings.priority', 'Priority')}: {job.priority}</div>
                <div style={{ width: 80, color: 'var(--color-text-dim)', textAlign: 'right' }}>{job.status}</div>
                <button 
                  className="ide-btn-secondary" 
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={async () => {
                    try {
                      await invoke('cancel_job', { jobId: job.id });
                    } catch (e) {
                      console.error('cancel_job failed:', e);
                    }
                    refresh();
                  }}
                >
                  {t('common.cancel', 'Cancel')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--color-text-primary)', margin: 0 }}>
            {t('settings.portHealth', 'Port Health (Fallback)')}
          </h2>
        </div>
      </div>

      {loading && ports.length === 0 ? (
        <p style={{ color: 'var(--color-text-dim)', fontSize: 13 }}>{t('settings.scanningPorts', 'Scanning ports…')}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {ports.map(p => {
            const canRestart = !!RESTARTABLE_PORTS[p.port];
            const isBusy = busy === p.port;
            const isRestarting = restarting[p.port];
            return (
              <div key={p.port} className={`svc-card ${p.in_use ? 'svc-card--active' : 'svc-card--clear'}`}>
                <div className="svc-card-left">
                  <span className={`svc-dot ${p.in_use ? 'svc-dot--on' : 'svc-dot--off'}`} />
                  <div>
                    <div className="svc-label">{p.label}</div>
                    <div className="svc-meta">
                      Port {p.port}
                      {p.pid != null && <span className="svc-pid"> · PID {p.pid}</span>}
                      {!p.in_use && <span style={{ color: 'var(--color-success)' }}> · {t('settings.portClear', 'Clear')}</span>}
                    </div>
                    <div className="svc-desc">{p.desc}</div>
                    {killSuccess[p.port] && !restartSuccess[p.port] && !isRestarting && autoRestartNote[p.port] && (
                      <div className="svc-hint svc-hint--ok">
                        ✓ Process killed. {autoRestartNote[p.port]}
                      </div>
                    )}
                    {isRestarting && (
                      <div className="svc-hint" style={{ color: 'var(--color-text-dim)' }}>
                        {t('settings.restarting', 'Restarting…')}
                      </div>
                    )}
                    {restartSuccess[p.port] && (
                      <div className="svc-hint svc-hint--ok">
                        {t('settings.restartedSuccessfully', '✓ Restarted successfully.')}
                      </div>
                    )}
                    {killError[p.port] && (
                      <div className="svc-hint svc-hint--err">{killError[p.port]}</div>
                    )}
                    {restartError[p.port] && (
                      <div className="svc-hint svc-hint--err">Killed but restart failed: {restartError[p.port]}</div>
                    )}
                  </div>
                </div>
                {p.in_use && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                    {canRestart ? (
                      <>
                        <button
                          className="svc-kill-btn svc-kill-btn--restart"
                          onClick={() => handleKillAndRestart(p.port)}
                          disabled={isBusy}
                          title={`Kill zombie and restart ${p.label}`}
                        >
                          {isBusy ? t('settings.working', 'Working…') : t('settings.killAndRestart', '↺ Kill & Restart')}
                        </button>
                        <button
                          className="svc-kill-btn"
                          onClick={() => handleKill(p.port)}
                          disabled={isBusy}
                          title={`Kill process on port ${p.port} only`}
                        >
                          {isBusy ? '…' : t('settings.killOnly', '✕ Kill Only')}
                        </button>
                      </>
                    ) : (
                      <button
                        className="svc-kill-btn"
                        onClick={() => handleKill(p.port)}
                        disabled={isBusy}
                        title={`Kill process on port ${p.port} (PID ${p.pid})`}
                      >
                        {isBusy ? t('settings.killing', 'Stopping…') : t('settings.killProcess', '⏹ Stop')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

    </div>
  );
}

// ── Terminal Panel ────────────────────────────────────────────────────────────

function TerminalPanel() {
  const { t } = useTranslation();
  const [logs, setLogs] = useState<string[]>([
    '[More AI] Ollama Server Terminal',
    '[More AI] Use the "Start Local Server" button in the header to start Ollama.',
    '[More AI] All server output will appear here.',
  ]);
  const [ollamaRunning, setOllamaRunning] = useState(false);
  const [toggling, setToggling] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    invoke<boolean>('check_ollama_status').then(setOllamaRunning).catch(() => {});

    const unlLog = listen<{ line: string }>('ollama:log', e => {
      setLogs(prev => [...prev.slice(-499), e.payload.line]);
    });
    const unlStatus = listen<{ running: boolean }>('ollama:status', e => {
      setOllamaRunning(e.payload.running);
      setToggling(false);
    });
    return () => {
      unlLog.then(f => f());
      unlStatus.then(f => f());
    };
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const handleToggle = async () => {
    setToggling(true);
    try {
      if (ollamaRunning) {
        await invoke('stop_ollama_server');
      } else {
        await invoke('start_ollama_server');
      }
    } catch (e) {
      setLogs(prev => [...prev, `[Error] ${String(e)}`]);
      setToggling(false);
    }
  };

  return (
    <div className="terminal-root">
      <div className="terminal-header-bar">
        <div className="terminal-title-group">
          <span className={`terminal-status-dot ${ollamaRunning ? 'terminal-dot--on' : 'terminal-dot--off'}`} />
          <span className="terminal-title">{t('settings.terminal.ollamaServer', 'Ollama Server')}</span>
          <span className="terminal-status-label">
            {ollamaRunning ? t('settings.terminal.running', 'Running') : t('settings.terminal.stopped', 'Stopped')}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className={`terminal-toggle-btn ${ollamaRunning ? 'terminal-toggle-btn--stop' : 'terminal-toggle-btn--start'}`}
            onClick={handleToggle}
            disabled={toggling}
            title={ollamaRunning ? t('settings.terminal.stopTitle', 'Stop Ollama Server') : t('settings.terminal.startTitle', 'Start Ollama Server')}
          >
            {toggling ? '…' : ollamaRunning ? t('settings.terminal.stopServer', '⏹ Stop Server') : t('settings.terminal.startServer', '▶ Start Server')}
          </button>
          <button
            className="terminal-clear-btn"
            onClick={() => setLogs([])}
            title={t('settings.terminal.clearTitle', 'Clear terminal output')}
          >
            {t('common.clear', 'Clear')}
          </button>
        </div>
      </div>

      <div className="terminal-output">
        {logs.map((line, i) => (
          <div
            key={i}
            className={`terminal-line ${
              line.startsWith('[Error]') ? 'terminal-line--error' :
              line.startsWith('[More AI]') ? 'terminal-line--system' : ''
            }`}
          >
            {line}
          </div>
        ))}
        <div ref={endRef} />
      </div>
    </div>
  );
}

// ── Autonomy Panel (Phase 20 / 20B) ──────────────────────────────────────────

interface ExecProfile {
  id: string; name: string; profile_type: string;
  timeout_secs: number; applies_to: string; active: boolean;
}
interface SharingPolicy {
  allow_local_llm: boolean; allow_paid_api: boolean;
  allow_cloud_relay: boolean; eu_ai_act_mode: boolean; updated_at: string;
}
interface UserRow {
  id: string; username: string; role: string;
  display_name: string | null; created_at: string;
}

const PROFILE_LABELS: Record<string, string> = {
  full_auto:   'Full Auto',
  supervised:  'Supervised',
  manual_gate: 'Manual Gate',
  time_boxed:  'Time-Boxed',
};
const PROFILE_DESCS: Record<string, string> = {
  full_auto:   'All steps run without approval. Escalates only on unrecoverable errors.',
  supervised:  'Low-risk steps run automatically. High-risk steps require approval.',
  manual_gate: 'Every step requires explicit user approval before proceeding.',
  time_boxed:  'Autonomous within a time window. Fail-safes to denied on timeout.',
};
const SCOPE_LABELS: Record<string, string> = {
  all: 'All Tasks', skill: 'Skill Runs', workflow: 'Workflow Runs', hardware: 'Hardware Ops',
};
const ROLE_LABELS: Record<string, string> = {
  admin: 'Admin', builder: 'Builder', operator: 'Operator', auditor: 'Auditor',
};
const ROLE_DESCS: Record<string, string> = {
  admin:    'Full access — build, run, audit, configure',
  builder:  'Can build and run skills/workflows; cannot change governance policies',
  operator: 'Can run pre-approved systems only; cannot build',
  auditor:  'Read-only access to run history and audit logs; cannot run anything',
};

function AutonomyPanel() {
  const { t } = useTranslation();
  const [profiles, setProfiles]   = useState<ExecProfile[]>([]);
  const [policy, setPolicy]       = useState<SharingPolicy | null>(null);
  const [users, setUsers]         = useState<UserRow[]>([]);
  const [saving, setSaving]       = useState<string | null>(null);
  const [report, setReport]       = useState<string | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  // Add user form
  const [addUsername, setAddUsername]   = useState('');
  const [addRole, setAddRole]           = useState('builder');
  const [addDisplay, setAddDisplay]     = useState('');
  const [addError, setAddError]         = useState<string | null>(null);
  const [addSaving, setAddSaving]       = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, pol, u] = await Promise.all([
        invoke<ExecProfile[]>('list_execution_profiles'),
        invoke<SharingPolicy>('get_sharing_policy'),
        invoke<UserRow[]>('list_users'),
      ]);
      setProfiles(p);
      setPolicy(pol);
      setUsers(u);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  const scopes = Array.from(new Set(profiles.map(p => p.applies_to)));
  const profileTypes = ['full_auto', 'supervised', 'manual_gate', 'time_boxed'];

  const activeFor = (scope: string) =>
    profiles.find(p => p.active && p.applies_to === scope)?.profile_type ?? 'supervised';

  const setProfile = async (scope: string, type: string) => {
    const key = `${scope}:${type}`;
    setSaving(key);
    try {
      await invoke('set_active_profile', { appliesTo: scope, profileType: type });
      setProfiles(prev => prev.map(p =>
        p.applies_to === scope ? { ...p, active: p.profile_type === type } : p
      ));
    } finally { setSaving(null); }
  };

  const savePolicyToggle = async (field: keyof SharingPolicy, val: boolean) => {
    if (!policy) return;
    const next = { ...policy, [field]: val };
    setPolicy(next);
    try {
      await invoke('update_sharing_policy', {
        allowLocalLlm:   next.allow_local_llm,
        allowPaidApi:    next.allow_paid_api,
        allowCloudRelay: next.allow_cloud_relay,
        euAiActMode:     next.eu_ai_act_mode,
      });
    } catch { setPolicy(policy); }
  };

  const handleAddUser = async () => {
    if (!addUsername.trim()) { setAddError(t('settings.autonomy.usernameRequired', 'Username required')); return; }
    setAddError(null);
    setAddSaving(true);
    try {
      const u = await invoke<UserRow>('add_user', {
        username: addUsername.trim(),
        role: addRole,
        displayName: addDisplay.trim() || null,
      });
      setUsers(prev => [...prev, u]);
      setAddUsername(''); setAddDisplay('');
    } catch (e) { setAddError(String(e)); }
    finally { setAddSaving(false); }
  };

  const handleRoleChange = async (id: string, role: string) => {
    try {
      await invoke('update_user_role', { id, role });
      setUsers(prev => prev.map(u => u.id === id ? { ...u, role } : u));
    } catch { /* ignore */ }
  };

  const handleRemoveUser = async (id: string) => {
    try {
      await invoke('remove_user', { id });
      setUsers(prev => prev.filter(u => u.id !== id));
    } catch (e) { alert(String(e)); }
  };

  const handleReport = async () => {
    setReportLoading(true);
    try {
      const r = await invoke<{ markdown: string }>('generate_compliance_report');
      setReport(r.markdown);
    } finally { setReportLoading(false); }
  };

  return (
    <div className="gov-panel" style={{ gap: 28 }}>

      {/* ── Execution Profiles ── */}
      <section>
        <h3 className="gov-section-title">{t('settings.autonomy.execProfilesTitle', 'Execution Profiles (Phase 20B)')}</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 16 }}>
          {t('settings.autonomy.execProfilesDesc', 'Controls how autonomously the AI acts during task execution. Profiles are enforced in the Rust command layer — no UI action can bypass them.')}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {scopes.map(scope => (
            <div key={scope}>
              <div style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-text-secondary)', marginBottom: 8 }}>
                {t(`settings.scopeLabel.${scope}`, SCOPE_LABELS[scope] ?? scope)}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                {profileTypes.map(type => {
                  const isActive = activeFor(scope) === type;
                  const key = `${scope}:${type}`;
                  return (
                    <button
                      key={type}
                      onClick={() => setProfile(scope, type)}
                      disabled={saving === key}
                      style={{
                        padding: '10px 8px',
                        borderRadius: 6,
                        border: `1px solid ${isActive ? '#8b5cf6' : 'var(--color-border)'}`,
                        background: isActive ? 'rgba(139,92,246,0.12)' : 'var(--color-bg-secondary)',
                        color: isActive ? '#a78bfa' : 'var(--color-text-secondary)',
                        cursor: 'pointer',
                        textAlign: 'left',
                        transition: 'all 0.15s',
                      }}
                    >
                      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                        {saving === key ? '…' : (isActive ? '● ' : '')}{t(`settings.profileLabel.${type}`, PROFILE_LABELS[type])}
                      </div>
                      <div style={{ fontSize: 11, lineHeight: 1.4 }}>{t(`settings.profileDesc.${type}`, PROFILE_DESCS[type])}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="gov-separator" />

      {/* ── Sharing Policy ── */}
      {policy && (
        <section>
          <h3 className="gov-section-title">{t('settings.autonomy.sharingPolicyTitle', 'P2P Sharing Policy')}</h3>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 16 }}>
            {t('settings.autonomy.sharingPolicyDesc', 'Controls which model types can be shared via the Bridge Agent. Paid API models are blocked by default to prevent unexpected costs.')}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {[
              { key: 'allow_local_llm'   as const, label: 'Allow sharing of local LLM models (Ollama, LM Studio)',   safe: true },
              { key: 'allow_paid_api'    as const, label: 'Allow sharing of paid API models (OpenAI, Anthropic…)',    safe: false },
              { key: 'allow_cloud_relay' as const, label: 'Allow routing through cloud relay nodes',                  safe: false },
              { key: 'eu_ai_act_mode'    as const, label: 'EU AI Act compliance mode (Art. 13/14 — forces Supervised+ on high-risk tasks)', safe: true },
            ].map(({ key, label, safe }) => (
              <label key={key} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={policy[key] as boolean}
                  onChange={e => savePolicyToggle(key, e.target.checked)}
                  style={{ marginTop: 2, accentColor: safe ? '#22c55e' : '#f59e0b' }}
                />
                <span style={{ color: 'var(--color-text-primary)' }}>{t(`settings.policy.${key}`, label)}</span>
              </label>
            ))}
          </div>
        </section>
      )}

      <div className="gov-separator" />

      {/* ── RBAC Users ── */}
      <section>
        <h3 className="gov-section-title">{t('settings.autonomy.userRolesTitle', 'User Roles (RBAC-Lite)')}</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 16 }}>
          {t('settings.autonomy.userRolesDesc', 'Role enforcement lives in the Rust command layer. Default install is single-user Admin. Add users before enabling multi-user or enterprise features.')}
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
          {users.map(u => (
            <div key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', background: 'var(--color-bg-secondary)', borderRadius: 6, border: '1px solid var(--color-border)' }}>
              <div style={{ flex: 1 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{u.display_name ?? u.username}</span>
                <span style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginLeft: 8 }}>@{u.username}</span>
              </div>
              <select
                value={u.role}
                onChange={e => handleRoleChange(u.id, e.target.value)}
                disabled={u.id === '00000000-0000-0000-0000-000000000001'}
                style={{ fontSize: 12, background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)', borderRadius: 4, padding: '3px 6px', color: 'var(--color-text-primary)' }}
              >
                {Object.entries(ROLE_LABELS).map(([val, lbl]) => (
                  <option key={val} value={val}>{t(`settings.roleLabel.${val}`, lbl)} — {t(`settings.roleDesc.${val}`, ROLE_DESCS[val])}</option>
                ))}
              </select>
              {u.id !== '00000000-0000-0000-0000-000000000001' && (
                <button
                  onClick={() => handleRemoveUser(u.id)}
                  style={{ fontSize: 11, padding: '3px 8px', borderRadius: 4, border: '1px solid rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.1)', color: '#ef4444', cursor: 'pointer' }}
                >
                  {t('common.remove', 'Remove')}
                </button>
              )}
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <input
            value={addUsername}
            onChange={e => setAddUsername(e.target.value)}
            placeholder={t('settings.autonomy.usernamePlaceholder', 'username')}
            style={{ fontSize: 12, padding: '6px 8px', borderRadius: 4, border: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)', color: 'var(--color-text-primary)', width: 130 }}
          />
          <input
            value={addDisplay}
            onChange={e => setAddDisplay(e.target.value)}
            placeholder={t('settings.autonomy.displayNamePlaceholder', 'Display name (optional)')}
            style={{ fontSize: 12, padding: '6px 8px', borderRadius: 4, border: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)', color: 'var(--color-text-primary)', width: 160 }}
          />
          <select
            value={addRole}
            onChange={e => setAddRole(e.target.value)}
            style={{ fontSize: 12, padding: '6px 8px', borderRadius: 4, border: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)', color: 'var(--color-text-primary)' }}
          >
            {Object.entries(ROLE_LABELS).map(([val, lbl]) => <option key={val} value={val}>{t(`settings.roleLabel.${val}`, lbl)}</option>)}
          </select>
          <button
            onClick={handleAddUser}
            disabled={addSaving}
            style={{ fontSize: 12, padding: '6px 12px', borderRadius: 4, border: '1px solid #8b5cf6', background: '#8b5cf6', color: '#fff', cursor: 'pointer' }}
          >
            {addSaving ? t('settings.autonomy.adding', 'Adding…') : t('settings.autonomy.addUser', 'Add User')}
          </button>
        </div>
        {addError && <div style={{ fontSize: 12, color: '#ef4444', marginTop: 6 }}>{addError}</div>}
      </section>

      <div className="gov-separator" />

      {/* ── Compliance Report ── */}
      <section>
        <h3 className="gov-section-title">{t('settings.autonomy.complianceReportTitle', 'EU AI Act Compliance Report')}</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 12 }}>
          {t('settings.autonomy.complianceReportDesc', 'Generates a Markdown compliance summary — active profiles, user roles, sharing policy, and governance invariants. Suitable for regulatory review (Art. 12/13/14/17).')}
        </p>
        <button
          onClick={handleReport}
          disabled={reportLoading}
          style={{ fontSize: 13, padding: '7px 16px', borderRadius: 6, border: '1px solid #8b5cf6', background: 'rgba(139,92,246,0.12)', color: '#a78bfa', cursor: 'pointer', marginBottom: 12 }}
        >
          {reportLoading ? t('settings.autonomy.generating', 'Generating…') : t('settings.autonomy.generateReport', 'Generate Compliance Report')}
        </button>
        {report && (
          <pre style={{ fontSize: 11, background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', borderRadius: 6, padding: '12px 14px', whiteSpace: 'pre-wrap', maxHeight: 400, overflowY: 'auto', color: 'var(--color-text-secondary)', fontFamily: 'monospace' }}>
            {report}
          </pre>
        )}
      </section>
    </div>
  );
}

// ── Learning Pathway panel (22C) ─────────────────────────────────────────────

interface UserProgression {
  level: number;
  chat_done: boolean; multimodel_done: boolean; ide_done: boolean;
  skill_done: boolean; system_done: boolean; growth_done: boolean; feedback_done: boolean;
  next_step_title: string; next_step_desc: string; next_step_tab: string;
}

const LEVEL_NAMES = ['Not started', 'Chat', 'Multi-model', 'IDE', 'Skill Builder', 'Pipelines', 'Growth Engine', 'Feedback Loop'];
const MILESTONES: Array<{ key: keyof UserProgression; label: string; desc: string }> = [
  { key: 'chat_done',       label: 'Level 1 — Chat',           desc: 'Sent your first prompt' },
  { key: 'multimodel_done', label: 'Level 2 — Multi-model',    desc: 'Used two or more models' },
  { key: 'ide_done',        label: 'Level 3 — IDE',            desc: 'Opened a project in Write Code' },
  { key: 'skill_done',      label: 'Level 4 — Skill Builder',  desc: 'Built and ran a Skill' },
  { key: 'system_done',     label: 'Level 5 — Pipelines',      desc: 'Ran a workflow pipeline' },
  { key: 'growth_done',     label: 'Level 6 — Growth Engine',  desc: 'Exported a distribution package' },
  { key: 'feedback_done',   label: 'Level 7 — Feedback Loop',  desc: '50+ successful completions' },
];

function LearningPathwayPanel({ onNavigate }: { onNavigate?: (tab: string) => void }) {
  const { t } = useTranslation();
  const [prog, setProg]       = useState<UserProgression | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try { setProg(await invoke<UserProgression>('get_user_progression')); }
    catch {} finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (loading) return <div style={{ color: 'var(--color-text-secondary)', fontSize: 13 }}>{t('common.loading', 'Loading…')}</div>;
  if (!prog) return null;

  const pct = Math.round((prog.level / 7) * 100);

  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>{t('settings.progress.title', 'My Progress')}</h2>
      <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 20 }}>
        {t('settings.progress.subtitle', 'Your capability stack on More AI. Each level unlocks the next layer of the platform.')}
      </p>

      {/* Level gauge */}
      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 10, padding: '20px 24px', marginBottom: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 }}>
          <span style={{ fontSize: 22, fontWeight: 700 }}>{t('settings.progress.level', 'Level')} {prog.level}</span>
          <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{t(`settings.levelName.${prog.level}`, LEVEL_NAMES[prog.level])}</span>
        </div>
        <div style={{ height: 8, background: 'rgba(255,255,255,0.08)', borderRadius: 4, overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${pct}%`, background: 'linear-gradient(90deg, #6366f1, #8b5cf6)', borderRadius: 4, transition: 'width 0.6s ease' }} />
        </div>
        <div style={{ marginTop: 16, background: 'rgba(99,102,241,0.12)', border: '1px solid rgba(99,102,241,0.3)', borderRadius: 8, padding: '12px 16px' }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{prog.next_step_title}</div>
          <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 10 }}>{prog.next_step_desc}</div>
          {onNavigate && prog.level < 7 && (
            <button className="ide-btn-primary" style={{ fontSize: 12, padding: '5px 14px' }}
              onClick={() => onNavigate(prog.next_step_tab)}>
              {t('settings.progress.goThere', 'Go there →')}
            </button>
          )}
        </div>
      </div>

      {/* Milestones */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {MILESTONES.map(m => {
          const done = prog[m.key] as boolean;
          return (
            <div key={m.key} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '10px 16px',
              background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 8,
              opacity: done ? 1 : 0.55 }}>
              <div style={{ width: 22, height: 22, borderRadius: '50%', flexShrink: 0,
                background: done ? '#22c55e' : 'rgba(255,255,255,0.1)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13 }}>
                {done ? '✓' : ''}
              </div>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{t(`settings.milestone.${m.key}.label`, m.label)}</div>
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>{t(`settings.milestone.${m.key}.desc`, m.desc)}</div>
              </div>
            </div>
          );
        })}
      </div>

      <button className="ide-btn-secondary" style={{ marginTop: 20, fontSize: 12, padding: '5px 14px' }} onClick={load}>
        {t('common.refresh', 'Refresh')}
      </button>
    </div>
  );
}

// ── Agent Tokens panel ────────────────────────────────────────────────────────

interface AgentTokenRow {
  id: string; label: string; hint: string; scopes: string;
  created_at: string; last_used: string | null;
}
interface GeneratedToken { meta: AgentTokenRow; token: string; }

function AgentTokensPanel() {
  const { t } = useTranslation();
  const [tokens, setTokens]         = useState<AgentTokenRow[]>([]);
  const [newLabel, setNewLabel]     = useState('');
  const [newScopes, setNewScopes]   = useState('read');
  const [creating, setCreating]     = useState(false);
  const [createErr, setCreateErr]   = useState<string | null>(null);
  const [revealed, setRevealed]     = useState<string | null>(null); // full token shown once
  const [revoking, setRevoking]     = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setTokens(await invoke<AgentTokenRow[]>('list_agent_tokens')); } catch {}
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleCreate = async () => {
    if (!newLabel.trim()) { setCreateErr(t('settings.tokens.labelRequired', 'Label is required')); return; }
    setCreating(true); setCreateErr(null);
    try {
      const res = await invoke<GeneratedToken>('generate_agent_token', {
        label: newLabel.trim(), scopes: newScopes.trim() || 'read'
      });
      setRevealed(res.token);
      setNewLabel(''); setNewScopes('read');
      await load();
    } catch (e: any) { setCreateErr(e?.toString() ?? 'Failed'); }
    finally { setCreating(false); }
  };

  const handleRevoke = async (id: string) => {
    setRevoking(id);
    try { await invoke('revoke_agent_token', { id }); await load(); }
    catch {}
    finally { setRevoking(null); }
  };

  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>{t('settings.tokens.title', 'Agent API Tokens')}</h2>
      <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 20 }}>
        {t('settings.tokens.desc', 'Issue tokens for Claude Code, Cursor, or any external script that calls More AI headlessly.')}<br />
        {t('settings.tokens.passAs', 'Pass as')} <code style={{ fontSize: 12 }}>Authorization: Bearer &lt;token&gt;</code> {t('settings.tokens.toBridgeAgent', 'to the Bridge Agent.')}{' '}
        {t('settings.tokens.shownOnce', 'Tokens are shown only once at creation.')}
      </p>

      {/* Revealed token (one-time display) */}
      {revealed && (
        <div style={{ background: '#0f2d1a', border: '1px solid #22c55e', borderRadius: 8, padding: '12px 16px', marginBottom: 20 }}>
          <div style={{ fontSize: 12, color: '#86efac', marginBottom: 6 }}>{t('settings.tokens.copyNow', "New token — copy now, it won't be shown again")}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <code style={{ fontSize: 13, wordBreak: 'break-all', flex: 1, color: '#4ade80' }}>{revealed}</code>
            <button className="btn-secondary" onClick={() => { navigator.clipboard.writeText(revealed); }}>{t('common.copy', 'Copy')}</button>
            <button className="btn-secondary" onClick={() => setRevealed(null)}>{t('common.dismiss', 'Dismiss')}</button>
          </div>
        </div>
      )}

      {/* Create form */}
      <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 8, padding: '16px', marginBottom: 24 }}>
        <h3 style={{ marginBottom: 12, fontSize: 14 }}>{t('settings.tokens.generateNew', 'Generate New Token')}</h3>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 200px' }}>
            <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'block', marginBottom: 4 }}>{t('settings.tokens.label', 'Label')}</label>
            <input className="settings-input" value={newLabel} onChange={e => setNewLabel(e.target.value)}
              placeholder="e.g. claude-code-local" style={{ width: '100%' }} />
          </div>
          <div style={{ flex: '0 1 180px' }}>
            <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'block', marginBottom: 4 }}>{t('settings.tokens.scopes', 'Scopes')}</label>
            <select className="settings-select" value={newScopes} onChange={e => setNewScopes(e.target.value)} style={{ width: '100%' }}>
              <option value="read">read</option>
              <option value="read,write">read, write</option>
              <option value="read,write,admin">read, write, admin</option>
            </select>
          </div>
          <button className="btn-primary" disabled={creating} onClick={handleCreate}>
            {creating ? t('settings.tokens.generating', 'Generating…') : t('settings.tokens.generate', 'Generate Token')}
          </button>
        </div>
        {createErr && <p style={{ color: '#f87171', fontSize: 12, marginTop: 8 }}>{createErr}</p>}
      </div>

      {/* Token list */}
      {tokens.length === 0 ? (
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 13 }}>{t('settings.tokens.noTokens', 'No tokens yet. Generate one above.')}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {tokens.map(tok => (
            <div key={tok.id} style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 8, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 16 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{tok.label}</div>
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 2 }}>
                  <code>{tok.hint}</code> · {t('settings.tokens.scopesColon', 'scopes:')} <span style={{ color: '#a5b4fc' }}>{tok.scopes}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 2 }}>
                  {t('settings.tokens.created', 'Created')} {new Date(tok.created_at).toLocaleString()}
                  {tok.last_used && ` · ${t('settings.tokens.lastUsed', 'Last used')} ${new Date(tok.last_used).toLocaleString()}`}
                </div>
              </div>
              <button
                className="btn-danger-sm"
                disabled={revoking === tok.id}
                onClick={() => handleRevoke(tok.id)}
              >
                {revoking === tok.id ? t('settings.tokens.revoking', 'Revoking…') : t('settings.tokens.revoke', 'Revoke')}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Root component ────────────────────────────────────────────────────────────

type Section = 'governance' | 'models' | 'diagnostics' | 'performance' | 'terminal' | 'services' | 'integrations' | 'autonomy' | 'tokens' | 'progress' | 'intelligence' | 'execution' | 'digitaltwin' | 'negotiation' | 'auditchain' | 'hardwarevision' | 'schemaextractor' | 'legacyprotocol' | 'hardwarebridge' | 'firmwarerevival' | 'language' | 'swarmgate' | 'myprofile' | 'dugbee' | 'database' | 'valueledger' | 'p2p';

function DatabasePanel() {
  const { t: _t } = useTranslation();
  const [stats, setStats] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [cleaning, setCleaning] = useState(false);
  const [cleanResult, setCleanResult] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    try {
      const st = await invoke('get_db_maintenance_stats');
      setStats(st);
    } catch (e) {
      console.error('Failed to load db stats', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const handleCleanup = async () => {
    setCleaning(true);
    setCleanResult(null);
    try {
      const res = await invoke<string>('run_db_maintenance_now');
      setCleanResult(res);
      await loadStats();
    } catch (e) {
      setCleanResult(`Error: ${String(e)}`);
    } finally {
      setCleaning(false);
    }
  };

  const getBarWidth = (mb: number, max: number) => {
    const minW = 2;
    const w = Math.max(minW, Math.min(100, (mb / max) * 100));
    return `${w}%`;
  };

  const totalMb = stats ? (stats.more_ai_db_mb + stats.score_db_mb + stats.keys_db_mb + stats.provenance_db_mb + (stats.memory_db_mb ?? 0)) : 0;
  const maxMb = Math.max(10, totalMb);

  return (
    <div className="settings-header">
      <h2>Database Storage</h2>
      <p className="settings-description">
        Manage your local ledger and state.
      </p>

      {loading && !stats ? (
        <div style={{ marginTop: 20 }}>Loading...</div>
      ) : stats ? (
        <div className="gov-card" style={{ maxWidth: 680, marginTop: 20 }}>
          <div className="gov-card-header">
            <h3>Database Files</h3>
          </div>
          <div style={{ padding: '16px 20px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 24 }}>
              {[
                { name: 'more_ai.db', mb: stats.more_ai_db_mb, desc: 'sessions, models, chats' },
                { name: 'model_scores.db', mb: stats.score_db_mb, desc: 'telemetry, calibration, summaries' },
                { name: 'keys.db', mb: stats.keys_db_mb, desc: 'API keys (encrypted)' },
                { name: 'provenance.db', mb: stats.provenance_db_mb, desc: 'code provenance' },
                { name: 'memory.db', mb: stats.memory_db_mb ?? 0, desc: 'project memory' },
              ].map(db => (
                <div key={db.name} style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                  <div style={{ width: 140, fontSize: 13, fontWeight: 500 }}>{db.name}</div>
                  <div style={{ width: 60, fontSize: 13, textAlign: 'right', color: 'var(--color-text-secondary)' }}>
                    {db.mb.toFixed(1)} MB
                  </div>
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center' }}>
                    <div style={{ width: '100%', height: 12, background: 'var(--color-bg-input)', borderRadius: 2, overflow: 'hidden' }}>
                      <div style={{ width: getBarWidth(db.mb, maxMb), height: '100%', background: 'var(--color-accent)' }} />
                    </div>
                  </div>
                  <div style={{ width: 180, fontSize: 12, color: 'var(--color-text-dim)' }}>{db.desc}</div>
                </div>
              ))}
            </div>

            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 16 }}>
              Total: {totalMb.toFixed(1)} MB
            </div>

            <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5, marginBottom: 8 }}>
              Raw session data older than 90 days is rolled up into monthly summaries before deletion. Historical evidence is never lost.
            </p>
            <p style={{ fontSize: 13, color: 'var(--color-text-dim)', marginBottom: 20 }}>
              Last cleanup: {stats.last_maintenance_at}
            </p>

            <button
              className="btn-secondary"
              onClick={handleCleanup}
              disabled={cleaning}
              style={{ fontSize: 13, padding: '8px 16px' }}
            >
              {cleaning ? 'Cleaning...' : 'Run Cleanup Now'}
            </button>
            {cleanResult && (
              <div style={{ marginTop: 12, fontSize: 13, color: cleanResult.startsWith('Error') ? 'var(--color-danger)' : 'var(--color-accent)' }}>
                {cleanResult}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function LanguagePanel() {
  const { lang, setLang, t, LANGUAGES } = useTranslation();
  return (
    <div style={{ padding: '32px 40px', maxWidth: 600 }}>
      <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 6 }}>{t('settings.language.title', 'Language')}</h2>
      <p style={{ fontSize: 13, color: 'var(--color-text-dim)', marginBottom: 28 }}>
        {t('settings.language.subtitle', 'Choose the language for the More AI interface.')}
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        {LANGUAGES.map(l => (
          <button
            key={l.code}
            onClick={() => setLang(l.code)}
            style={{
              display: 'flex', alignItems: 'center', gap: 8,
              padding: '10px 18px', borderRadius: 8, cursor: 'pointer',
              border: lang === l.code ? '2px solid var(--color-accent, #6366f1)' : '1px solid var(--color-border, #2a2a2e)',
              background: lang === l.code ? 'var(--color-accent-dim, rgba(99,102,241,0.15))' : 'var(--color-surface, #18181b)',
              color: lang === l.code ? 'var(--color-accent, #6366f1)' : 'var(--color-text-secondary, #aaa)',
              fontWeight: lang === l.code ? 700 : 400, fontSize: 14,
              transition: 'all 0.12s',
            }}
          >
            <span style={{ fontSize: 20 }}>{l.flag}</span>
            {l.label}
          </button>
        ))}
      </div>
      <p style={{ marginTop: 24, fontSize: 12, color: 'var(--color-text-dim, #666)' }}>
        {t('settings.language.note', 'Translations are machine-generated. Technical terms (AI, API, etc.) remain in English.')}
      </p>
    </div>
  );
}

// Task 20.7 — My Profile (Behavioral User Profiles)
function LocationProfilePanel() {
  const defaultTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const [profile, setProfile] = useState<SavedLocationProfile>(() => normalizeLocationProfile({
    homeZip: '',
    city: '',
    state: '',
    country: 'US',
    timezone: defaultTimezone,
    latitude: null,
    longitude: null,
    allowPreciseStorage: false,
    savedAt: '',
  }));
  const [storagePath, setStoragePath] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);

  const loadLocationProfile = useCallback(async () => {
    try {
      const [stored, path] = await Promise.all([
        invoke<SavedLocationProfile | null>('get_location_profile'),
        invoke<string>('get_location_profile_storage_path'),
      ]);
      setStoragePath(path);
      if (stored) setProfile(normalizeLocationProfile(stored));
    } catch (e) {
      setStatus(`Location profile unavailable: ${String(e)}`);
    }
  }, []);

  useEffect(() => {
    loadLocationProfile();
  }, [loadLocationProfile]);

  const updateField = <K extends keyof SavedLocationProfile,>(key: K, value: SavedLocationProfile[K]) => {
    setProfile(prev => {
      const next = { ...prev, [key]: value };
      if (['homeZip', 'city', 'state', 'country'].includes(String(key))) {
        next.latitude = null;
        next.longitude = null;
      }
      return next;
    });
    setStatus('');
  };

  const saveProfile = async () => {
    setSaving(true);
    setStatus('');
    try {
      const normalized = normalizeLocationProfile(profile);
      const saved = await invoke<SavedLocationProfile>('save_location_profile', {
        profile: {
          homeZip: normalized.homeZip,
          city: normalized.city,
          state: normalized.state,
          country: normalized.country,
          timezone: normalized.timezone || defaultTimezone,
          latitude: normalized.latitude,
          longitude: normalized.longitude,
          allowPreciseStorage: normalized.allowPreciseStorage,
        },
      });
      const savedProfile = normalizeLocationProfile(saved);
      setProfile(savedProfile);
      const hasCoordinates = typeof savedProfile.latitude === 'number' && typeof savedProfile.longitude === 'number';
      setStatus(hasCoordinates
        ? `Saved to your user AppData profile with validated coordinates ${savedProfile.latitude?.toFixed(4)}, ${savedProfile.longitude?.toFixed(4)}.`
        : 'Saved to your user AppData profile. This is not stored in the project repo.'
      );
      window.dispatchEvent(new CustomEvent(COE_LOCATION_CONTEXT_EVENT, { detail: saved }));
    } catch (e) {
      setStatus(`Save failed: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const clearProfile = async () => {
    setSaving(true);
    setStatus('');
    try {
      await invoke('clear_location_profile');
      setProfile(normalizeLocationProfile({
        homeZip: '',
        city: '',
        state: '',
        country: 'US',
        timezone: defaultTimezone,
        latitude: null,
        longitude: null,
        allowPreciseStorage: false,
        savedAt: '',
      }));
      setStatus('Location profile cleared from user AppData.');
      window.dispatchEvent(new CustomEvent(COE_LOCATION_CONTEXT_EVENT, { detail: null }));
    } catch (e) {
      setStatus(`Clear failed: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="gov-card"
      data-testid="location-profile-panel"
      style={{ marginBottom: 18 }}
    >
      <div className="gov-card-header">
        <h3>Location And Live Context</h3>
      </div>
      <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
          Save only the location context you want DugBee and COE to use. More AI validates coordinates once for reliable weather, then stores the profile in your Windows user AppData folder, not in the project directory.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            Home ZIP
            <input
              data-testid="location-profile-home-zip"
              value={profile.homeZip}
              onChange={(e) => updateField('homeZip', e.target.value)}
              placeholder="14454"
              style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            City
            <input
              value={profile.city}
              onChange={(e) => updateField('city', e.target.value)}
              placeholder="Geneseo"
              style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            State
            <input
              value={profile.state}
              onChange={(e) => updateField('state', e.target.value)}
              placeholder="NY"
              style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            Country
            <input
              value={profile.country}
              onChange={(e) => updateField('country', e.target.value)}
              placeholder="US"
              style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
            Timezone
            <input
              value={profile.timezone}
              onChange={(e) => updateField('timezone', e.target.value)}
              placeholder={defaultTimezone}
              style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)' }}
            />
          </label>
        </div>
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12, color: 'var(--color-text-secondary)' }}>
          <input
            type="checkbox"
            checked={profile.allowPreciseStorage}
            onChange={(e) => updateField('allowPreciseStorage', e.target.checked)}
            style={{ marginTop: 2 }}
          />
          Allow this saved profile to be used as high-trust location context. Session-only geolocation is still not saved unless you explicitly save it here.
        </label>
        {typeof profile.latitude === 'number' && typeof profile.longitude === 'number' && (
          <div
            data-testid="location-profile-coordinates"
            style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}
          >
            Validated coordinates: {profile.latitude.toFixed(4)}, {profile.longitude.toFixed(4)}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            className="btn-secondary"
            data-testid="location-profile-save"
            onClick={saveProfile}
            disabled={saving}
            style={{ fontSize: 13, padding: '8px 16px' }}
          >
            {saving ? 'Saving...' : 'Validate & Save Location'}
          </button>
          <button
            className="btn-secondary"
            data-testid="location-profile-clear"
            onClick={clearProfile}
            disabled={saving}
            style={{ fontSize: 13, padding: '8px 16px' }}
          >
            Clear
          </button>
          {profile.savedAt && (
            <span style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>
              Last saved: {profile.savedAt}
            </span>
          )}
        </div>
        {storagePath && (
          <div
            data-testid="location-profile-storage-path"
            style={{ fontSize: 11, color: 'var(--color-text-dim)', wordBreak: 'break-all' }}
          >
            Storage: {storagePath}
          </div>
        )}
        {status && (
          <div style={{ fontSize: 12, color: status.includes('failed') || status.includes('unavailable') ? 'var(--color-danger)' : 'var(--color-accent)' }}>
            {status}
          </div>
        )}
      </div>
    </div>
  );
}

function DugBeeStartupPanel() {
  const [quietMode, setQuietMode] = useState<boolean>(() => {
    try { return localStorage.getItem(COE_STARTUP_QUIET_MODE_KEY) === 'true'; } catch { return false; }
  });
  const [coeActive, setCoeActive] = useState<boolean>(() => {
    try { return localStorage.getItem(COE_ACTIVE_STORAGE_KEY) !== 'false'; } catch { return true; }
  });

  const updateQuietMode = (enabled: boolean) => {
    setQuietMode(enabled);
    try { localStorage.setItem(COE_STARTUP_QUIET_MODE_KEY, String(enabled)); } catch {}
  };

  const updateCoeActive = (enabled: boolean) => {
    setCoeActive(enabled);
    try { localStorage.setItem(COE_ACTIVE_STORAGE_KEY, String(enabled)); } catch {}
    window.dispatchEvent(new StorageEvent('storage', { key: COE_ACTIVE_STORAGE_KEY, newValue: String(enabled) }));
  };

  return (
    <div data-testid="dugbee-startup-settings">
      <div className="settings-header">
        <h2>DugBee</h2>
        <p>
          Control how DugBee and COE behave when More AI opens. Quiet startup hides the welcome,
          but COE can still stay active in the command bar for screen-aware help.
        </p>
      </div>

      <div className="gov-card" style={{ marginBottom: 18 }}>
        <div className="gov-card-header">
          <h3>Startup Behavior</h3>
        </div>
        <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <input
              type="checkbox"
              checked={quietMode}
              onChange={event => updateQuietMode(event.target.checked)}
              data-testid="dugbee-quiet-mode-toggle"
              style={{ marginTop: 3 }}
            />
            <span>
              Quiet startup: do not show or speak the DugBee welcome when the app opens.
              COE remains available unless you turn it off below.
            </span>
          </label>

          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            <input
              type="checkbox"
              checked={coeActive}
              onChange={event => updateCoeActive(event.target.checked)}
              data-testid="dugbee-coe-active-toggle"
              style={{ marginTop: 3 }}
            />
            <span>
              Keep COE active at startup for context, routing, and screen-aware guidance.
              This does not let COE write files, call providers, or run actions without a clear request.
            </span>
          </label>

          <div style={{ fontSize: 12, color: 'var(--color-text-dim)' }}>
            Startup welcomes never include API keys or provider credentials. Provider keys still belong only in the approved Settings fields.
          </div>
        </div>
      </div>
    </div>
  );
}

function MyProfilePanel() {
  const { t } = useTranslation();
  const [profile, setProfile] = useState<Record<string, any> | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);

  useEffect(() => {
    invoke('get_user_behavior_profile').then((p: any) => setProfile(p)).catch(() => {});
  }, []);

  const resetDimension = async (dimension: string) => {
    setResetting(dimension);
    try {
      await invoke('set_behavior_preference', { key: dimension, value_json: 'null' });
      const updated: any = await invoke('get_user_behavior_profile');
      setProfile(updated);
    } catch {}
    setResetting(null);
  };

  const DIMS = [
    { key: 'preferred_models',   label: 'Preferred Models',      desc: 'Models used most frequently across sessions' },
    { key: 'editing_behavior',   label: 'Editing Behavior',      desc: 'How often you revise AI outputs' },
    { key: 'approval_tendencies',label: 'Approval Tendencies',   desc: 'Which model types you accept most' },
    { key: 'workflow_habits',    label: 'Workflow Habits',        desc: 'Most-used pipelines and session frequency' },
    { key: 'coding_style',       label: 'Coding Style',          desc: 'Language preferences and formatting patterns' },
    { key: 'session_timing',     label: 'Session Timing',        desc: 'Active hours and average session length' },
  ];

  return (
    <div style={{ padding: '32px 40px', maxWidth: 640 }}>
      <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 6 }}>{t('settings.myProfile.title', 'My Profile')}</h2>
      <p style={{ fontSize: 13, color: 'var(--color-text-dim)', marginBottom: 28 }}>
        {t('settings.myProfile.desc', 'More AI learns your preferences automatically. These are used to weight model routing, prewarming, and suggestions. Reset any dimension to clear its learned data.')}
      </p>
      <LocationProfilePanel />
      {!profile ? (
        <p style={{ color: 'var(--color-text-secondary)', fontSize: 13 }}>{t('settings.myProfile.loading', 'Loading profile…')}</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {DIMS.map(d => {
            const val = profile[d.key];
            const hasData = val && val !== 'null' && val !== '{}' && val !== '[]';
            return (
              <div key={d.key} style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '12px 16px', borderRadius: 8, background: 'var(--color-surface-2, #1e293b)',
                border: '1px solid var(--color-border, #334155)',
              }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{t(`settings.myProfile.dim.${d.key}.label`, d.label)}</div>
                  <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 2 }}>{t(`settings.myProfile.dim.${d.key}.desc`, d.desc)}</div>
                  <div style={{ fontSize: 11, marginTop: 4, color: hasData ? '#4ade80' : '#64748b' }}>
                    {hasData ? t('settings.myProfile.dataCollected', '✓ Data collected') : t('settings.myProfile.noData', '— No data yet')}
                  </div>
                </div>
                {hasData && (
                  <button
                    onClick={() => resetDimension(d.key)}
                    disabled={resetting === d.key}
                    style={{
                      padding: '5px 12px', fontSize: 11, borderRadius: 5, cursor: 'pointer',
                      background: 'rgba(239,68,68,0.1)', color: '#f87171',
                      border: '1px solid rgba(239,68,68,0.3)', marginLeft: 12,
                    }}
                  >
                    {resetting === d.key ? t('settings.myProfile.resetting', 'Resetting…') : t('settings.myProfile.reset', 'Reset')}
                  </button>
                )}
              </div>
            );
          })}
          <p style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 8 }}>
            {t('settings.myProfile.autoUpdate', 'Profile updates automatically after each session.')} {t('settings.myProfile.lastUpdated', 'Last updated:')} {profile.last_updated_at ?? t('settings.myProfile.never', 'never')}
          </p>
        </div>
      )}
    </div>
  );
}

const MUSIC_VRAM_MB: Record<string, number> = {
  'ACE-Step/ACE-Step-v1-3.5B':     8192,
  'ACE-Step/acestep-v15-turbo':     3072,
  'ACE-Step/acestep-v15-base':      4096,
  'ACE-Step/acestep-v15-sft':       4096,
  'ACE-Step/acestep-v15-xl-base':  16384,
  'ACE-Step/acestep-v15-xl-sft':   16384,
  'ACE-Step/acestep-v15-xl-turbo': 20480,
};

export default function SettingsWorkspace({ initialSection, onNavigate, gpuVram = [] }: { initialSection?: Section | string; onNavigate?: (tab: string) => void; gpuVram?: { name: string; dedicated_mb: number; source: string }[] }) {
  const { t } = useTranslation();
  const [activeSection, setActiveSection] = useState<Section>((initialSection as Section) ?? 'governance');
  const [servicesBadge, setServicesBadge] = useState(false);

  // Show badge on nav item when zombie ports detected at startup
  useEffect(() => {
    const unl = listen<{ ports: number[] }>('services:zombie_alert', e => {
      if (e.payload.ports.length > 0) setServicesBadge(true);
    });
    return () => { unl.then(f => f()); };
  }, []);

  return (
    <div className="settings-container" data-testid="settings-workspace">
      <div className="settings-sidebar">
        <ul className="settings-nav">
          <li
            className={`settings-nav-item ${activeSection === 'governance' ? 'active' : ''}`}
            onClick={() => setActiveSection('governance')}
          >
            {t('settings.nav.governance', 'Governance')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'models' ? 'active' : ''}`}
            onClick={() => setActiveSection('models')}
          >
            {t('settings.nav.localLlm', 'Local LLM')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'diagnostics' ? 'active' : ''}`}
            onClick={() => setActiveSection('diagnostics')}
          >
            {t('settings.nav.modelDiagnostics', 'Model Diagnostics')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'performance' ? 'active' : ''}`}
            onClick={() => setActiveSection('performance')}
          >
            {t('settings.nav.performance', 'Performance')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'database' ? 'active' : ''}`}
            onClick={() => setActiveSection('database')}
          >
            {t('settings.nav.database', 'Database')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'valueledger' ? 'active' : ''}`}
            onClick={() => setActiveSection('valueledger')}
          >
            {t('settings.nav.valueledger', 'Value Ledger')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'services' ? 'active' : ''}`}
            onClick={() => { setActiveSection('services'); setServicesBadge(false); }}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
          >
            <span>{t('settings.nav.services', 'Services')}</span>
            {servicesBadge && <span className="settings-nav-badge">!</span>}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'terminal' ? 'active' : ''}`}
            onClick={() => setActiveSection('terminal')}
          >
            {t('settings.nav.terminal', 'Terminal')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'integrations' ? 'active' : ''}`}
            onClick={() => setActiveSection('integrations')}
          >
            {t('settings.nav.integrations', 'Integrations')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'autonomy' ? 'active' : ''}`}
            onClick={() => setActiveSection('autonomy')}
          >
            {t('settings.nav.autonomy', 'Autonomy')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'tokens' ? 'active' : ''}`}
            onClick={() => setActiveSection('tokens')}
          >
            {t('settings.nav.agentTokens', 'Agent Tokens')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'progress' ? 'active' : ''}`}
            onClick={() => setActiveSection('progress')}
          >
            {t('settings.nav.myProgress', 'My Progress')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'intelligence' ? 'active' : ''}`}
            onClick={() => setActiveSection('intelligence')}
          >
            {t('settings.nav.intelligence', 'Intelligence')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'execution' ? 'active' : ''}`}
            onClick={() => setActiveSection('execution')}
          >
            {t('settings.nav.execution', 'Execution')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'digitaltwin' ? 'active' : ''}`}
            onClick={() => setActiveSection('digitaltwin')}
          >
            {t('settings.nav.digitalTwin', 'Digital Twin')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'negotiation' ? 'active' : ''}`}
            onClick={() => setActiveSection('negotiation')}
          >
            {t('settings.nav.negotiation', 'Negotiation')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'auditchain' ? 'active' : ''}`}
            onClick={() => setActiveSection('auditchain')}
          >
            {t('settings.nav.auditChain', 'Audit Chain')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'hardwarevision' ? 'active' : ''}`}
            onClick={() => setActiveSection('hardwarevision')}
          >
            {t('settings.nav.hardwareVision', 'Hardware Vision')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'schemaextractor' ? 'active' : ''}`}
            onClick={() => setActiveSection('schemaextractor')}
          >
            {t('settings.nav.schemaExtractor', 'Schema Extractor')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'legacyprotocol' ? 'active' : ''}`}
            onClick={() => setActiveSection('legacyprotocol')}
          >
            {t('settings.nav.protocolBridge', 'Protocol Bridge')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'hardwarebridge' ? 'active' : ''}`}
            onClick={() => setActiveSection('hardwarebridge')}
          >
            {t('settings.nav.hardwareBridge', 'Hardware Bridge')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'firmwarerevival' ? 'active' : ''}`}
            onClick={() => setActiveSection('firmwarerevival')}
          >
            {t('settings.nav.firmwareRevival', 'Firmware Revival')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'language' ? 'active' : ''}`}
            onClick={() => setActiveSection('language')}
          >
            {t('settings.nav.language', 'Language')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'swarmgate' ? 'active' : ''}`}
            onClick={() => setActiveSection('swarmgate')}
          >
            {t('settings.nav.swarmGate', 'Swarm Gate')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'myprofile' ? 'active' : ''}`}
            onClick={() => setActiveSection('myprofile')}
          >
            {t('settings.nav.myProfile', 'My Profile')}
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'dugbee' ? 'active' : ''}`}
            onClick={() => setActiveSection('dugbee')}
          >
            DugBee
          </li>
          <li
            className={`settings-nav-item ${activeSection === 'p2p' ? 'active' : ''}`}
            onClick={() => setActiveSection('p2p')}
          >
            P2P Streaming
          </li>
          <li className="settings-nav-item disabled" title={t('common.comingSoon', 'Coming soon')}>{t('settings.nav.dataBoundaries', 'Data Boundaries (Coming Soon)')}</li>
          <li className="settings-nav-item disabled" title={t('common.comingSoon', 'Coming soon')}>{t('settings.nav.appearance', 'Appearance (Coming Soon)')}</li>
        </ul>
      </div>

      <div className="settings-content">
        {activeSection === 'governance'   && <GovernancePack />}
        {activeSection === 'models'       && <ModelDownloaderPanel onNavigate={onNavigate} gpuVram={gpuVram} />}
        {activeSection === 'diagnostics'  && <ModelHealthPanel />}
        {activeSection === 'performance'  && <GpuPanel />}
        {activeSection === 'services'     && <ServicesPanel />}
        {activeSection === 'terminal'     && <TerminalPanel />}
        {activeSection === 'integrations' && <SocialPanel />}
        {activeSection === 'autonomy'     && <AutonomyPanel />}
        {activeSection === 'tokens'       && <AgentTokensPanel />}
        {activeSection === 'progress'     && <LearningPathwayPanel onNavigate={onNavigate} />}
        {activeSection === 'intelligence' && <ReasoningMemoryPanel />}
        {activeSection === 'execution'    && <SimulationPreferencesPanel />}
        {activeSection === 'digitaltwin'  && <DigitalTwinPanel />}
        {activeSection === 'negotiation'  && <NegotiationPreferencesPanel />}
        {activeSection === 'auditchain'      && <AuditChainPanel />}
        {activeSection === 'hardwarevision'   && <HardwareVisionPanel />}
        {activeSection === 'schemaextractor'  && <SchemaExtractorPanel />}
        {activeSection === 'legacyprotocol'   && <LegacyProtocolPanel />}
        {activeSection === 'hardwarebridge'   && <HardwareBridgePanel />}
        {activeSection === 'firmwarerevival'  && <FirmwareRevivalPanel />}
        {activeSection === 'language'         && <LanguagePanel />}
        {activeSection === 'swarmgate'        && <SwarmGatePanel />}
        {activeSection === 'myprofile'        && <MyProfilePanel />}
        {activeSection === 'dugbee'           && <DugBeeStartupPanel />}
        {activeSection === 'database'         && <DatabasePanel />}
        {activeSection === 'valueledger'      && <ValueLedgerWorkspace />}
        {activeSection === 'p2p'              && <P2PSettingsPanel />}
      </div>
    </div>
  );
}
