// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../i18n';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import globalSwarmImg from '../assets/GlobalSwarm.png';
import './FullSwarmButton.css';

interface FullSwarmButtonProps {
  workspaceContext: 'chat' | 'ide' | 'swarm' | 'orchestra' | 'p2p';
  onActivated?: (config: ActiveConfig) => void;
}

interface ActiveConfig {
  gpu_lanes: string[];
  ram_lanes: string[];
  llama_cpp_lane_model_ids: string[];
  api_lane_model_ids: string[];
  pending_downloads: string[];
  mode: string;
  intent: string;
}

interface ModelHealthResult {
  model_id: string;
  healthy: boolean;
  error?: string;
}

interface HardwareProfile {
  id: number | null;
  vram_total_mb: number;
  vram_available_mb: number;
  ram_total_mb: number;
  cpu_cores: number;
  disk_free_gb: number;
  has_gpu: boolean;
  gpu_name: string | null;
  scanned_at: string;
}

type TauriEventPayload<T> = { payload: T };

const SWARM_HARDWARE_TIMEOUT_MS = 8_000;
const SWARM_BUILD_TIMEOUT_MS = 20_000;
const SWARM_HEALTH_TIMEOUT_MS = 30_000;
const SWARM_ACTIVATE_TIMEOUT_MS = 35_000;
const MAX_HEALTH_BATCH_SIZE = 8;
const API_FIRST_FALLBACK_STATUS = 'Local hardware/runtime inventory is still starting; launching an API-first swarm with conservative local defaults.';

function withTimeout<T>(operation: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    operation.then(
      value => {
        window.clearTimeout(timer);
        resolve(value);
      },
      error => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function conservativeHardwareProfile(): HardwareProfile {
  return {
    id: null,
    vram_total_mb: 0,
    vram_available_mb: 0,
    ram_total_mb: 8192,
    cpu_cores: Math.max(2, navigator.hardwareConcurrency || 4),
    disk_free_gb: 64,
    has_gpu: false,
    gpu_name: null,
    scanned_at: new Date().toISOString(),
  };
}

function canListenToTauriEvents(): boolean {
  const host = globalThis as typeof globalThis & {
    __TAURI_INTERNALS__?: { transformCallback?: unknown };
  };
  return typeof host.__TAURI_INTERNALS__?.transformCallback === 'function';
}

export default function FullSwarmButton({ workspaceContext, onActivated }: FullSwarmButtonProps) {
  const { t } = useTranslation();
  const [isActive, setIsActive] = useState(false);
  const [isActivating, setIsActivating] = useState(false);
  const [showPopover, setShowPopover] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState('');
  const [activeConfig, setActiveConfig] = useState<ActiveConfig | null>(null);
  const [pendingBetterModels, setPendingBetterModels] = useState<string[]>([]);
  const [hasPriorConfig, setHasPriorConfig] = useState(false);
  const [resumeConfig, setResumeConfig] = useState<any>(null);
  const [costPreference, setCostPreference] = useState<'budget' | 'balanced' | 'performance'>('balanced');
  const [activeTier, setActiveTier] = useState<'budget' | 'balanced' | 'performance' | null>(null);
  const [apiAgentCount, setApiAgentCount] = useState<number>(2);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const isMyActivation = useRef(false);
  // Ref keeps the listener closure in sync with the latest costPreference value
  const costPreferenceRef = useRef(costPreference);
  useEffect(() => { costPreferenceRef.current = costPreference; }, [costPreference]);


  useEffect(() => {
    const unlisteners: (() => void)[] = [];
    const addListener = <T,>(eventName: string, handler: (event: TauriEventPayload<T>) => void) => {
      if (!canListenToTauriEvents()) return;
      listen<T>(eventName, handler)
        .then((unlisten: any) => unlisteners.push(unlisten))
        .catch((err) => console.warn(`[FullSwarm] Failed to listen for ${eventName}`, err));
    };

    addListener<ActiveConfig>('swarm:activated', (e) => {
      if (!isMyActivation.current) return;
      const conf = e.payload;
      setActiveConfig(conf);
      setIsActive(true);
      setIsActivating(false);
      const pending = conf.pending_downloads ?? [];
      const pendingSet = new Set(pending);
      const readyGpu = conf.gpu_lanes.filter(t => !pendingSet.has(t)).length;
      const total = readyGpu + conf.ram_lanes.length
        + (conf.llama_cpp_lane_model_ids?.length ?? 0) + conf.api_lane_model_ids.length;
      setDownloadStatus(
        total > 0
          ? t('easyswarm.activated.summary', '{{count}} assistants active').replace('{{count}}', String(total))
          : t('easyswarm.activated.ready', 'Swarm ready')
      );
      setActiveTier(costPreferenceRef.current);
      if (pending.length > 0) {
        setPendingBetterModels(pending);
      }
      onActivated?.(conf);
    });

    addListener('swarm:downloads_complete', () => {
      if (!isMyActivation.current) return;
      setIsActivating(false);
    });

    addListener('swarm:stopped', () => {
      isMyActivation.current = false;
      setIsActive(false);
      setIsActivating(false);
      setActiveConfig(null);
      setDownloadStatus('');
      setActiveTier(null);
      setPendingBetterModels([]);
    });

    addListener<any>('ollama:pull:queue:progress', (e) => {
      if (!isMyActivation.current) return;
      const p = e.payload;
      setDownloadStatus(t('download.queue.progress', 'Downloading {{current}} of {{total}} models')
        .replace('{{current}}', String(p.current))
        .replace('{{total}}', String(p.total)));
    });

    addListener<any>('ollama:pull:error', (e) => {
      if (!isMyActivation.current) return;
      alert(t('download.queue.failed', 'Download failed for {{model}}. Continuing with available models.').replace('{{model}}', e.payload.model) + '\n' + e.payload.error);
    });

    addListener('ollama:pull:disk_insufficient', () => {
      if (!isMyActivation.current) return;
      setIsActivating(false);
      setIsActive(false);
      setActiveConfig(null);
      setDownloadStatus(t('easyswarm.disklow', 'Insufficient disk space for required models.'));
    });

    addListener<any>('ollama:pull_progress', (e) => {
      if (!isMyActivation.current) return;
      const p = e.payload;
      const text = t('easyswarm.download.progress', 'Downloading {{model}}... {{percent}}%')
        .replace('{{model}}', p.model.split(':')[0])
        .replace('{{percent}}', String(Math.round(p.percent || 0)));
      setDownloadStatus(text);
    });

    addListener<any>('swarm:lane:error', (e) => {
      alert(t('easyswarm.lane.error', 'One assistant encountered an issue. The rest continue.') + '\n' + e.payload);
    });

    return () => { unlisteners.forEach(un => un()); };
  }, [t]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const inPopover = popoverRef.current?.contains(e.target as Node);
      const inContainer = containerRef.current?.contains(e.target as Node);
      if (!inPopover && !inContainer) setShowPopover(false);
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowPopover(false);
    };
    const handleResize = () => {
      if (containerRef.current) {
        const r = containerRef.current.getBoundingClientRect();
        const POPOVER_WIDTH = 260;
        const left = Math.max(8, Math.min(r.left, window.innerWidth - POPOVER_WIDTH - 8));
        setPopoverPos({ top: r.bottom + 8, left });
      }
    };
    if (showPopover) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleEscape);
      window.addEventListener('resize', handleResize);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
      window.removeEventListener('resize', handleResize);
    };
  }, [showPopover]);

  const capturePos = () => {
    if (containerRef.current) {
      const r = containerRef.current.getBoundingClientRect();
      const POPOVER_WIDTH = 260;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - POPOVER_WIDTH - 8));
      setPopoverPos({ top: r.bottom + 8, left });
    }
  };

  const handleButtonClick = async () => {
    if (isActivating) return;

    if (isActive) {
      capturePos();
      setShowPopover(prev => !prev);
      return;
    }

    if (showPopover) {
      setShowPopover(false);
      return;
    }

    // Show popover immediately — no blocking calls before this line
    capturePos();
    setHasPriorConfig(false);
    setShowPopover(true);

    // Resolve prior-config in the background (fast DB call only, no Ollama HTTP)
    try {
      const lastConfig: any = await invoke('get_last_swarm_config');
      if (lastConfig && lastConfig.mode === 'full') {
        setHasPriorConfig(true);
        setResumeConfig(lastConfig);
      }
    } catch (e) {
      console.error('Failed to get last config', e);
    }
  };

  // Health-check a batch of candidates and backfill from the pool if too many fail.
  // Up to 3 rounds total. Each round fetches fresh candidates that weren't tried yet.
  // Returns up to targetCount healthy model IDs. Never shows a "removed from swarm"
  // message unless all available candidates are exhausted.
  const fillApiLanes = async (
    profile: any,
    intent: string,
    targetCount: number,
    firstBatch: string[],
    apiOnlyFallback: boolean
  ): Promise<string[]> => {
    const triedIds = new Set<string>();
    const healthyIds: string[] = [];

    const checkBatch = async (batch: string[]) => {
      const fresh = batch.filter(id => !triedIds.has(id)).slice(0, MAX_HEALTH_BATCH_SIZE);
      if (fresh.length === 0) return;
      fresh.forEach(id => triedIds.add(id));
      setDownloadStatus(
        t('easyswarm.healthcheck', 'Verifying {{count}} API model(s)...')
          .replace('{{count}}', String(fresh.length))
      );
      const results: ModelHealthResult[] = await withTimeout(
        invoke<ModelHealthResult[]>('health_check_models', { modelIds: fresh }),
        SWARM_HEALTH_TIMEOUT_MS,
        'API model preflight timed out. Some provider routes may be blocked, slow, or waiting on security software.'
      );
      console.log('[FullSwarm] health_check results:', results.map(r => `${r.model_id.slice(0,8)}… healthy=${r.healthy} err=${r.error ?? '—'}`));
      for (const r of results) {
        if (r.healthy && healthyIds.length < targetCount) healthyIds.push(r.model_id);
      }
    };

    await checkBatch(firstBatch);

    // Backfill rounds: re-query backend excluding already-tried IDs, up to 2 more rounds.
    for (let round = 0; round < 2 && healthyIds.length < targetCount; round++) {
      const extra: any = await withTimeout(invoke<any>('build_swarm_config', {
        profile,
        intent,
        mode: 'full',
        costPreference,
        apiAgentCount: Math.min((targetCount - healthyIds.length) * 2, MAX_HEALTH_BATCH_SIZE),
        excludeModelIds: [...triedIds],
        apiOnlyFallback,
      }), SWARM_BUILD_TIMEOUT_MS, 'Full Swarm backfill selection timed out. Retry after provider sync finishes.');
      const newCandidates: string[] = (extra.api_lane_model_ids ?? []).filter(
        (id: string) => !triedIds.has(id)
      );
      if (newCandidates.length === 0) break;
      await checkBatch(newCandidates);
    }

    if (healthyIds.length < targetCount) {
      const shortfall = targetCount - healthyIds.length;
      setDownloadStatus(
        t('easyswarm.healthfailed', '{{count}} model(s) offline — removed from swarm')
          .replace('{{count}}', String(shortfall))
      );
      await new Promise(res => setTimeout(res, 1500));
    }

    return healthyIds.slice(0, targetCount);
  };

  const tierLabel = (tier: 'budget' | 'balanced' | 'performance') => {
    if (tier === 'budget') return t('easyswarm.budget.budget', 'Cost Effective');
    if (tier === 'performance') return t('easyswarm.budget.performance', 'Top End');
    return t('easyswarm.budget.balanced', 'Middle Ground');
  };

  const stopActivationWithMessage = (message: string) => {
    isMyActivation.current = false;
    setIsActivating(false);
    setIsActive(false);
    setActiveConfig(null);
    setActiveTier(null);
    setPendingBetterModels([]);
    setDownloadStatus(message);
    capturePos();
    setShowPopover(true);
    alert(message);
  };

  const stopActivationWithError = (message: string) => {
    isMyActivation.current = false;
    setIsActivating(false);
    setIsActive(false);
    setActiveConfig(null);
    setActiveTier(null);
    setPendingBetterModels([]);
    setDownloadStatus(message);
    capturePos();
    setShowPopover(true);
    alert(message);
  };

  const reportActivationDelay = (message: string) => {
    setIsActivating(false);
    setDownloadStatus(message);
    capturePos();
    setShowPopover(true);
  };

  const noApiCandidatesMessage = () =>
    t(
      'easyswarm.api.noCandidatesForTier',
      'No {{tier}} API models are configured. Connect or sync online providers, or choose another budget tier.'
    ).replace('{{tier}}', tierLabel(costPreference));

  const noHealthyApiMessage = () =>
    t(
      'easyswarm.api.noneHealthy',
      'No API models passed preflight. Check provider keys/credits/health, then try Full Swarm again.'
    );

  const scanHardwareForSwarm = async (): Promise<{ profile: HardwareProfile; apiOnlyFallback: boolean }> => {
    try {
      const profile = await withTimeout(
        invoke<HardwareProfile>('scan_hardware'),
        SWARM_HARDWARE_TIMEOUT_MS,
        'Full Swarm hardware scan timed out.'
      );
      return { profile, apiOnlyFallback: false };
    } catch (e) {
      console.warn('[FullSwarm] Hardware scan unavailable; using API-first fallback:', e);
      setDownloadStatus(API_FIRST_FALLBACK_STATUS);
      return { profile: conservativeHardwareProfile(), apiOnlyFallback: true };
    }
  };

  const buildFullSwarmConfig = async (
    profile: HardwareProfile,
    intent: string,
    apiOnlyFallback: boolean
  ): Promise<{ config: any; profile: HardwareProfile; apiOnlyFallback: boolean }> => {
    const build = (nextProfile: HardwareProfile, nextApiOnlyFallback: boolean) => withTimeout(
      invoke<any>('build_swarm_config', {
        profile: nextProfile,
        intent,
        mode: 'full',
        costPreference,
        apiAgentCount: Math.min(apiAgentCount * 3, 15),
        excludeModelIds: [],
        apiOnlyFallback: nextApiOnlyFallback,
      }),
      SWARM_BUILD_TIMEOUT_MS,
      'Full Swarm candidate selection timed out.'
    );

    try {
      const config = await build(profile, apiOnlyFallback);
      return { config, profile, apiOnlyFallback };
    } catch (e) {
      if (apiOnlyFallback) throw e;
      console.warn('[FullSwarm] Local swarm selection unavailable; retrying API-first fallback:', e);
      setDownloadStatus(API_FIRST_FALLBACK_STATUS);
      const fallbackProfile = conservativeHardwareProfile();
      const config = await build(fallbackProfile, true);
      return { config, profile: fallbackProfile, apiOnlyFallback: true };
    }
  };

  const handleResume = async () => {
    setShowPopover(false);
    setIsActivating(true);
    setDownloadStatus('');
    isMyActivation.current = true;
    try {
      const intent = resumeConfig?.intent ?? 'general';
      setDownloadStatus(t('easyswarm.full.inspecting', 'Inspecting hardware...'));
      const scanned = await scanHardwareForSwarm();
      setDownloadStatus(t('easyswarm.full.selecting', 'Selecting swarm candidates...'));
      const { config, profile, apiOnlyFallback } = await buildFullSwarmConfig(
        scanned.profile,
        intent,
        scanned.apiOnlyFallback
      );

      const initialApiCandidates = config.api_lane_model_ids ?? [];
      if (apiAgentCount > 0 && initialApiCandidates.length === 0) {
        stopActivationWithMessage(noApiCandidatesMessage());
        return;
      }

      const healthyApiIds = await fillApiLanes(
        profile, intent, apiAgentCount,
        initialApiCandidates, apiOnlyFallback
      );
      if (apiAgentCount > 0 && healthyApiIds.length === 0) {
        stopActivationWithMessage(noHealthyApiMessage());
        return;
      }

      config.api_lane_model_ids = healthyApiIds;

      try {
        await withTimeout(
        invoke('activate_easy_swarm', { config, workspace: workspaceContext }),
          SWARM_ACTIVATE_TIMEOUT_MS,
          'Full Swarm is still waiting for local runtimes to start. The start request may still finish; if models do not appear, retry.'
        );
      } catch (e) {
        const message = errorText(e);
        if (message.includes('still waiting for local runtimes')) {
          reportActivationDelay(message);
          return;
        }
        throw e;
      }
    } catch (e) {
      console.error('Failed to resume swarm:', e);
      stopActivationWithError(`Failed to resume full swarm: ${errorText(e)}`);
    }
  };

  const handleConfigureNew = () => {
    setHasPriorConfig(false);
  };

  const handleStop = () => {
    isMyActivation.current = false;
    setIsActive(false);
    setActiveConfig(null);
    setActiveTier(null);
    setShowPopover(false);
    setPendingBetterModels([]);
    invoke('stop_easy_swarm').catch(console.error);
  };

  const handleDownloadBetter = () => {
    const toDownload = [...pendingBetterModels];
    setPendingBetterModels([]);
    invoke('pull_ollama_model_queue', { models: toDownload }).catch(console.error);
  };

  const handleActivate = async () => {
    setShowPopover(false);
    setIsActivating(true);
    setDownloadStatus('');
    isMyActivation.current = true;
    try {
      setDownloadStatus(t('easyswarm.full.inspecting', 'Inspecting hardware...'));
      const scanned = await scanHardwareForSwarm();
      setDownloadStatus(t('easyswarm.full.selecting', 'Selecting swarm candidates...'));
      const { config, profile, apiOnlyFallback } = await buildFullSwarmConfig(
        scanned.profile,
        'general',
        scanned.apiOnlyFallback
      );

      console.log('[FullSwarm] build_swarm_config returned api_lane_model_ids:', config.api_lane_model_ids?.length ?? 0, config.api_lane_model_ids);
      const initialApiCandidates = config.api_lane_model_ids ?? [];
      if (apiAgentCount > 0 && initialApiCandidates.length === 0) {
        stopActivationWithMessage(noApiCandidatesMessage());
        return;
      }

      const healthyApiIds = await fillApiLanes(
        profile, 'general', apiAgentCount,
        initialApiCandidates, apiOnlyFallback
      );
      if (apiAgentCount > 0 && healthyApiIds.length === 0) {
        stopActivationWithMessage(noHealthyApiMessage());
        return;
      }

      config.api_lane_model_ids = healthyApiIds;
      console.log('[FullSwarm] After health check, activating with api_lane_model_ids:', config.api_lane_model_ids);

      try {
        await withTimeout(
        invoke('activate_easy_swarm', { config, workspace: workspaceContext }),
          SWARM_ACTIVATE_TIMEOUT_MS,
          'Full Swarm is still waiting for local runtimes to start. The start request may still finish; if models do not appear, retry.'
        );
      } catch (e) {
        const message = errorText(e);
        if (message.includes('still waiting for local runtimes')) {
          reportActivationDelay(message);
          return;
        }
        throw e;
      }
    } catch (e) {
      console.error('Failed to start full swarm:', e);
      stopActivationWithError(`Failed to start full swarm: ${errorText(e)}`);
    }
  };

  const getTooltip = () => {
    if (isActivating) return downloadStatus || t('easyswarm.full.activating', 'Starting full swarm...');
    if (isActive) return t('easyswarm.full.active', 'Full swarm active — click to view models');
    return t('easyswarm.full.tooltip', 'Full Swarm — combines local GPU, CPU, and your API providers into one coordinated team');
  };

  const shortTag = (tag: string) => {
    const [family, rest] = tag.split(':');
    if (!rest) return family;
    const parts = rest.split('-');
    return `${family} · ${parts[0].toUpperCase()}`;
  };

  return (
    <div className="esb-popover-container" ref={containerRef}>
      <button
        className={`esb-full ${isActive ? 'active' : ''} ${isActivating ? 'scanning' : ''}`}
        onClick={handleButtonClick}
        title={getTooltip()}
      >
        {isActivating ? (
          <div className="esb-full-spinner" />
        ) : (
          <img src={globalSwarmImg} className="esb-swarm-img" alt="" />
        )}
      </button>

      {pendingBetterModels.length > 0 && isActive && (
        <div className="esb-better-models-banner">
          <span>⬇ Better model available — download in background?</span>
          <button className="esb-better-dl-btn" onClick={handleDownloadBetter}>Download</button>
          <button className="esb-better-skip-btn" onClick={() => setPendingBetterModels([])}>Skip</button>
        </div>
      )}

      {(isActive || downloadStatus) && !isActivating && (
        <div className="esb-status-bar">
          <span className={isActive ? 'esb-status-active' : ''}>{downloadStatus}</span>
          {isActive && activeTier && (
            <span className={`esb-tier-badge esb-tier-badge--${activeTier}`}>
              {activeTier === 'budget' ? '💚 Cheap' : activeTier === 'performance' ? '🔥 High' : '💙 Mid'}
            </span>
          )}
          {isActive && (
            <button className="esb-stop-btn" onClick={handleStop} title={t('easyswarm.status.stop', 'Stop swarm')}>
              × {t('easyswarm.status.stop', 'Stop')}
            </button>
          )}
        </div>
      )}

      {showPopover && !isActivating && popoverPos && createPortal(
        <div
          ref={popoverRef}
          className="esb-checklist"
          style={{ position: 'fixed', top: popoverPos.top, left: popoverPos.left, bottom: 'auto', right: 'auto' }}
        >
          {/* Active state: show model list */}
          {isActive && activeConfig ? (
            <>
              <div className="esb-popover-title" style={{ color: 'var(--color-success, #34d399)' }}>
                ● {t('easyswarm.active.title', 'Swarm Active')}
              </div>
              {activeConfig.gpu_lanes.length > 0 && (
                <div className="esb-model-group">
                  <div className="esb-model-group-label">⚡ GPU</div>
                  {activeConfig.gpu_lanes.map(tag => (
                    <div key={tag} className="esb-model-item">{shortTag(tag)}</div>
                  ))}
                </div>
              )}
              {activeConfig.ram_lanes.length > 0 && (
                <div className="esb-model-group">
                  <div className="esb-model-group-label">🧠 CPU / RAM</div>
                  {activeConfig.ram_lanes.map(tag => (
                    <div key={tag} className="esb-model-item">{shortTag(tag)}</div>
                  ))}
                </div>
              )}
              {(activeConfig.llama_cpp_lane_model_ids?.length ?? 0) > 0 && (
                <div className="esb-model-group">
                  <div className="esb-model-group-label">🧠 CPU / llama.cpp</div>
                  {activeConfig.llama_cpp_lane_model_ids.map(id => (
                    <div key={id} className="esb-model-item" style={{ fontSize: 11 }}>{id.split('/').pop()}</div>
                  ))}
                </div>
              )}
              {activeConfig.api_lane_model_ids.length > 0 && (
                <div className="esb-model-group">
                  <div className="esb-model-group-label">🌐 API</div>
                  {activeConfig.api_lane_model_ids.map(id => (
                    <div key={id} className="esb-model-item">{id}</div>
                  ))}
                </div>
              )}
              {activeConfig.gpu_lanes.length === 0 && activeConfig.ram_lanes.length === 0
                && (activeConfig.llama_cpp_lane_model_ids?.length ?? 0) === 0
                && activeConfig.api_lane_model_ids.length === 0 && (
                <div style={{ fontSize: 12, color: 'var(--text-muted, #666)', padding: '4px 0' }}>
                  {t('easyswarm.active.noModels', 'No models configured for your hardware.')}
                </div>
              )}
              <button className="esb-stop-full-btn" onClick={handleStop}>
                ■ {t('easyswarm.status.stopSwarm', 'Stop Swarm')}
              </button>
            </>
          ) : hasPriorConfig ? (
            <>
              <div className="esb-popover-title">{t('easyswarm.resume.title', 'Resume last swarm?')}</div>
              <div className="esb-resume-actions">
                <button className="esb-resume-btn primary" onClick={handleResume}>
                  {t('easyswarm.resume.yes', 'Resume')}
                </button>
                <button className="esb-resume-btn secondary" onClick={handleConfigureNew}>
                  {t('easyswarm.resume.new', 'Configure new')}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="esb-popover-title">{t('easyswarm.api.title', 'Build your team')}</div>

              <div className="esb-checklist-section">{t('easyswarm.api.local', 'Local (always included)')}</div>

              <label className="esb-checklist-item disabled-checkbox">
                <input type="checkbox" checked readOnly />
                {t('easyswarm.api.gpu', '⚡ Best GPU model for your hardware')}
              </label>
              <label className="esb-checklist-item disabled-checkbox">
                <input type="checkbox" checked readOnly />
                {t('easyswarm.api.cpu', '🧠 CPU background model')}
              </label>

              <div className="esb-checklist-section">{t('easyswarm.api.budget', 'Budget')}</div>
              <div className="esb-budget-group">
                {([
                  { value: 'budget',      label: '💰 ' + t('easyswarm.budget.budget', 'Cost Effective'),  title: 'Free and cheap-tier models — lowest cost per token' },
                  { value: 'balanced',    label: '⚖️ ' + t('easyswarm.budget.balanced', 'Middle Ground'),  title: 'Balanced mix of quality and cost' },
                  { value: 'performance', label: '🚀 ' + t('easyswarm.budget.performance', 'Top End'),     title: 'Premium models — best quality, higher cost' },
                ] as const).map(opt => (
                  <label
                    key={opt.value}
                    className={`esb-budget-option${costPreference === opt.value ? ' selected' : ''}`}
                    title={opt.title}
                  >
                    <input
                      type="radio"
                      name="cost-pref"
                      value={opt.value}
                      checked={costPreference === opt.value}
                      onChange={() => setCostPreference(opt.value)}
                    />
                    {opt.label}
                  </label>
                ))}
              </div>

              <div className="esb-checklist-section">{t('easyswarm.api.agentCount', 'API Agents')}</div>
              <div className="esb-agent-count-row">
                <button className="esb-count-btn" onClick={() => setApiAgentCount(c => Math.max(1, c - 1))}>−</button>
                <span className="esb-count-value">{apiAgentCount}</span>
                <button className="esb-count-btn" onClick={() => setApiAgentCount(c => Math.min(10, c + 1))}>+</button>
              </div>

              <button className="esb-checklist-activate" onClick={handleActivate}>
                {t('easyswarm.api.activate', '🚀 Launch Full Swarm')}
              </button>
            </>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}
