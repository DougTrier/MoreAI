// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../i18n';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import type { ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import localSwarmImg from '../assets/LocalSwarm.png';
import './EasySwarmLocalButton.css';

interface EasySwarmLocalButtonProps {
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

type TauriEventPayload<T> = { payload: T };

const LOCAL_SWARM_BUILD_TIMEOUT_MS = 20_000;
const LOCAL_SWARM_ACTIVATE_TIMEOUT_MS = 45_000;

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

function canListenToTauriEvents(): boolean {
  const host = globalThis as typeof globalThis & {
    __TAURI_INTERNALS__?: { transformCallback?: unknown };
  };
  return typeof host.__TAURI_INTERNALS__?.transformCallback === 'function';
}

export default function EasySwarmLocalButton({ workspaceContext, onActivated }: EasySwarmLocalButtonProps) {
  const { t } = useTranslation();
  const [isActive, setIsActive] = useState(false);
  const [isActivating, setIsActivating] = useState(false);
  const [showPopover, setShowPopover] = useState(false);
  const [hasPriorConfig, setHasPriorConfig] = useState(false);
  const [resumeConfig, setResumeConfig] = useState<any>(null);
  const [selectedIntent, setSelectedIntent] = useState('general');
  const [downloadStatus, setDownloadStatus] = useState('');
  const [activeConfig, setActiveConfig] = useState<ActiveConfig | null>(null);
  const [pendingBetterModels, setPendingBetterModels] = useState<string[]>([]);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);
  // null = not yet checked, true = has models, false = no models found
  const [hasLocalModels, setHasLocalModels] = useState<boolean | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  // Only react to swarm events that THIS component triggered
  const isMyActivation = useRef(false);

  const navigateTo = (tab: string) => {
    setShowPopover(false);
    window.dispatchEvent(new CustomEvent('navigate:tab', { detail: tab }));
  };

  useEffect(() => {
    invoke('check_local_swarm_config', { context: workspaceContext })
      .then((res: any) => {
        setHasPriorConfig(!!res);
      })
      .catch((err) => {
        console.warn('check_local_swarm_config failed or missing', err);
      });
  }, [workspaceContext]);

  // Check whether any local models are installed whenever the configure-new popover opens.
  useEffect(() => {
    if (!showPopover || hasPriorConfig || isActive) return;
    const check = async () => {
      try {
        const [ollamaModels, allModels] = await Promise.all([
          invoke<any[]>('list_local_ollama_models'),
          invoke<ModelRecord[]>('list_models'),
        ]);
        const hasOllama = ollamaModels.length > 0;
        // This shortcut advertises runnable local swarm capacity. Apply the
        // shared chat selector before checking llama.cpp/BitNet rows.
        const hasLlamaCpp = filterSelectableModels(allModels, { purpose: 'chat' })
          .some((m) => m.provider_type === 'llama_cpp');
        setHasLocalModels(hasOllama || hasLlamaCpp);
      } catch {
        setHasLocalModels(null); // unknown — show retry state rather than false-positive active
      }
    };
    check();
  }, [showPopover, hasPriorConfig, isActive]);

  useEffect(() => {
    const unlisteners: (() => void)[] = [];
    const addListener = <T,>(eventName: string, handler: (event: TauriEventPayload<T>) => void) => {
      if (!canListenToTauriEvents()) return;
      listen<T>(eventName, handler)
        .then((unlisten: any) => unlisteners.push(unlisten))
        .catch((err) => console.warn(`[EasySwarm] Failed to listen for ${eventName}`, err));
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
          ? t('easyswarm.activated.summary', '{{count}} models active').replace('{{count}}', String(total))
          : t('easyswarm.activated.ready', 'Swarm ready')
      );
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

    return () => {
      unlisteners.forEach(un => un());
    };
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

    capturePos();

    try {
      const lastConfig: any = await invoke('get_last_swarm_config');
      if (lastConfig && lastConfig.mode === 'local') {
        const localModels: any[] = await invoke('list_local_ollama_models');
        const localTags = new Set(localModels.map(m => m.name));
        const allGpuLocal = lastConfig.gpu_lanes.every((tag: string) => localTags.has(tag));
        const allRamLocal = lastConfig.ram_lanes.every((tag: string) => localTags.has(tag));
        if (allGpuLocal && allRamLocal) {
          setHasPriorConfig(true);
          setResumeConfig(lastConfig);
          setShowPopover(true);
          return;
        }
      }
    } catch (e) {
      console.error('Failed to get last config', e);
    }

    setHasPriorConfig(false);
    setShowPopover(true);
  };

  const handleStop = () => {
    isMyActivation.current = false;
    setIsActive(false);
    setActiveConfig(null);
    setShowPopover(false);
    setPendingBetterModels([]);
    invoke('stop_easy_swarm').catch(console.error);
  };

  const handleDownloadBetter = () => {
    const toDownload = [...pendingBetterModels];
    setPendingBetterModels([]);
    invoke('pull_ollama_model_queue', { models: toDownload }).catch(console.error);
  };

  const handleIntentGo = async () => {
    setShowPopover(false);
    setIsActivating(true);
    setDownloadStatus('');
    isMyActivation.current = true;
    try {
      setDownloadStatus(t('easyswarm.local.inspecting', 'Inspecting local hardware...'));
      const profile = await withTimeout(
        invoke('scan_hardware'),
        LOCAL_SWARM_BUILD_TIMEOUT_MS,
        'Local Swarm hardware scan timed out. Try again after Windows finishes hardware inventory.'
      );
      setDownloadStatus(t('easyswarm.local.selecting', 'Selecting local swarm candidates...'));
      const config = await withTimeout(invoke('build_swarm_config', {
        profile,
        intent: selectedIntent,
        mode: 'local',
        apiOnlyFallback: false,
      }), LOCAL_SWARM_BUILD_TIMEOUT_MS, 'Local Swarm candidate selection timed out.');
      setDownloadStatus(t('easyswarm.local.startingRuntimes', 'Starting local runtime(s)...'));
      await withTimeout(
        invoke('activate_easy_swarm', { config, workspace: workspaceContext }),
        LOCAL_SWARM_ACTIVATE_TIMEOUT_MS,
        'Local Swarm is still starting Ollama or llama.cpp. It may still finish; if models do not appear, retry.'
      );
    } catch (e) {
      console.error('Failed to start swarm:', e);
      const message = `Failed to start local swarm: ${errorText(e)}`;
      setDownloadStatus(message);
      alert(message);
      setIsActivating(false);
      capturePos();
      setShowPopover(true);
    }
  };

  const handleResume = async () => {
    setShowPopover(false);
    setIsActivating(true);
    isMyActivation.current = true;
    try {
      await invoke('activate_easy_swarm', { config: resumeConfig, workspace: workspaceContext });
    } catch (e) {
      console.error('Failed to resume swarm:', e);
      setIsActivating(false);
    }
  };

  const handleConfigureNew = () => {
    setHasPriorConfig(false);
    setSelectedIntent('general');
  };

  const getTooltip = () => {
    if (isActivating) return downloadStatus || t('easyswarm.local.activating', 'Starting local swarm...');
    if (isActive) return t('easyswarm.local.active', 'Local swarm active — click to view models');
    return t('easyswarm.local.tooltip', 'Local Easy Swarm — auto-fill your GPU and RAM with the best local AI models for your task');
  };

  const shortTag = (tag: string) => {
    // Show "llama3.1 · 8B Q4" style display
    const [family, rest] = tag.split(':');
    if (!rest) return family;
    const parts = rest.split('-');
    return `${family} · ${parts[0].toUpperCase()}${parts.length > 1 ? ' ' + parts.slice(1).join(' ').toUpperCase() : ''}`;
  };

  return (
    <div className="esb-popover-container" ref={containerRef}>
      <button
        className={`esb-local ${isActive ? 'active' : ''} ${isActivating ? 'scanning' : ''}`}
        onClick={handleButtonClick}
        title={getTooltip()}
      >
        {isActivating ? (
          <div className="esb-local-spinner" />
        ) : (
          <img src={localSwarmImg} className="esb-swarm-img" alt="" />
        )}
      </button>

      {pendingBetterModels.length > 0 && isActive && (
        <div className="esb-better-models-banner">
          <span>⬇ Better model available — download in background?</span>
          <button className="esb-better-dl-btn" onClick={handleDownloadBetter}>Download</button>
          <button className="esb-better-skip-btn" onClick={() => setPendingBetterModels([])}>Skip</button>
        </div>
      )}

      {downloadStatus && !isActivating && (
        <div className="esb-status-bar">
          <span>{downloadStatus}</span>
        </div>
      )}

      {showPopover && !isActivating && popoverPos && createPortal(
        <div
          ref={popoverRef}
          className="esb-intent-popover"
          style={{ position: 'fixed', top: popoverPos.top, left: popoverPos.left, bottom: 'auto', right: 'auto' }}
        >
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
              {activeConfig.gpu_lanes.length === 0 && activeConfig.ram_lanes.length === 0
                && (activeConfig.llama_cpp_lane_model_ids?.length ?? 0) === 0 && (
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
          ) : hasLocalModels === false ? (
            <div className="esb-empty-state">
              <div className="esb-empty-icon">💻</div>
              <div className="esb-empty-title">{t('easyswarm.noLocal.title', 'No local models found')}</div>
              <div className="esb-empty-body">
                {t('easyswarm.noLocal.body', 'Download a local model to use the Local Swarm. No internet required after download.')}
              </div>
              <div className="esb-empty-actions">
                <button className="esb-empty-nav-btn" onClick={() => navigateTo('settings')}>
                  {t('easyswarm.noLocal.download', 'Download Local Models')}
                </button>
                <button className="esb-empty-nav-btn secondary" onClick={() => navigateTo('openrouter')}>
                  {t('easyswarm.noLocal.useOnline', 'Use Online Models Instead')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="esb-popover-title">{t('easyswarm.intent.title', 'What are you working on?')}</div>

              <label className="esb-intent-option">
                <input type="radio" name="esbIntent" value="code"
                  checked={selectedIntent === 'code'} onChange={e => setSelectedIntent(e.target.value)} />
                {t('easyswarm.intent.code', '💻 Code')}
              </label>

              <label className="esb-intent-option">
                <input type="radio" name="esbIntent" value="writing"
                  checked={selectedIntent === 'writing'} onChange={e => setSelectedIntent(e.target.value)} />
                {t('easyswarm.intent.writing', '✍️ Writing')}
              </label>

              <label className="esb-intent-option">
                <input type="radio" name="esbIntent" value="general"
                  checked={selectedIntent === 'general'} onChange={e => setSelectedIntent(e.target.value)} />
                {t('easyswarm.intent.general', '🧠 General')}
              </label>

              <button className="esb-intent-go" onClick={handleIntentGo}>
                {t('easyswarm.intent.go', 'Launch Swarm →')}
              </button>
            </>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}
