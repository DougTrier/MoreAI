// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { useTranslation } from '../i18n';
import './BitNetModelBrowser.css';

const openUrl = (url: string) => invoke('open_external_url', { url }).catch(console.error);

const BITNET_ENGINE_DOWNLOAD_CONFIRM =
  'More AI will download a BitNet/llama.cpp engine archive from the latest GitHub release before installing it. Continue?';

function confirmBitNetEngineDownload(): boolean {
  return typeof window !== 'undefined' && window.confirm(BITNET_ENGINE_DOWNLOAD_CONFIRM);
}

interface BitNetBrowserModel {
  id: string;
  tag: string;
  label: string;
  description: string;
  size_label: string;
  ram_mb: number;
  source: string;
  local_name?: string;
  category?: string; // "chat" | "code" | "research"
}

interface LocalScanModel {
  id: string;
  tag: string;
  label: string;
  description: string;
  size_label: string;
  ram_mb: number;
  source: 'local' | 'lmstudio' | 'huggingface_cache' | 'more_ai' | 'manual';
  local_name: string;
  source_label?: string;
  path?: string;
  runnable?: boolean;
  installed?: boolean;
}

interface PullProgress {
  model: string;
  percent?: number;
  status: string;
  done: boolean;
  error?: string;
}

interface EngineStatus {
  installed:  boolean;
  running:    boolean;
  model_path: string | null;
  port:       number;
  version:    string | null;
  has_backup: boolean;
}

interface InstallProgress {
  stage: string;
  pct:   number;
}

const REALM_HOST_PATTERN = /realm host/i;
const REALM_HOST_HELP =
  'Ollama blocked the HuggingFace authentication redirect. ' +
  'Update Ollama to the latest version at ollama.com, then retry. ' +
  'Alternatively, run the download from a terminal where you are logged into HuggingFace ' +
  '(huggingface-cli login).';

const CUSTOM_STORAGE_KEY = 'custom_bitnet_models';

function fmtRam(mb: number): string {
  if (mb <= 0) return '—';
  if (mb >= 1000) return `${(mb / 1000).toFixed(1)} GB`;
  return `${mb} MB`;
}

function isLocalScanModel(model: BitNetBrowserModel | LocalScanModel | null): model is LocalScanModel {
  return !!model && ['local', 'lmstudio', 'huggingface_cache', 'more_ai', 'manual'].includes(model.source);
}

function isRunnableLocalModel(model: BitNetBrowserModel | LocalScanModel | null): boolean {
  return isLocalScanModel(model) && model.runnable !== false;
}

function sourceLabel(source: LocalScanModel['source'], fallback?: string): string {
  if (fallback) return fallback;
  switch (source) {
    case 'local': return 'BitNet folder';
    case 'lmstudio': return 'LM Studio';
    case 'huggingface_cache': return 'HuggingFace cache';
    case 'more_ai': return 'More AI GGUF';
    default: return 'Local disk';
  }
}

const GATED_PATTERN = /gated model|Settings.*Services|huggingface token/i;

export default function BitNetModelBrowser() {
  const { t } = useTranslation();

  // Model browser state
  const [registryModels, setRegistryModels] = useState<BitNetBrowserModel[]>([]);
  const [localModels, setLocalModels]       = useState<LocalScanModel[]>([]);
  const [customModels, setCustomModels]     = useState<BitNetBrowserModel[]>([]);
  const [selectedId, setSelectedId]         = useState<string>('');
  const [installedTags, setInstalledTags]   = useState<Set<string>>(new Set());
  const [progress, setProgress]             = useState<{ percent: number; status: string } | null>(null);
  const [dlError, setDlError]               = useState<string | null>(null);
  const [isRealmHostError, setIsRealmHostError] = useState(false);
  const [isGatedError, setIsGatedError]     = useState(false);
  const [customTag, setCustomTag]           = useState('');
  const [importPath, setImportPath]         = useState('');
  const [importName, setImportName]         = useState('');
  const [importing, setImporting]           = useState(false);
  const [scanImporting, setScanImporting]   = useState<Record<string, boolean>>({});
  const [importError, setImportError]       = useState<string | null>(null);

  // Engine state
  const [engine, setEngine]                 = useState<EngineStatus>({ installed: false, running: false, model_path: null, port: 11435, version: null, has_backup: false });
  const [engineInstalling, setEngineInstalling] = useState(false);
  const [installProgress, setInstallProgress]   = useState<InstallProgress | null>(null);
  const [engineStarting, setEngineStarting]     = useState(false);
  const [engineError, setEngineError]           = useState<string | null>(null);
  const [enginePreparing, setEnginePreparing]   = useState(false);
  const [updateAvailable, setUpdateAvailable]   = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate]     = useState(false);
  const [_updateInProgress, setUpdateInProgress] = useState(false);
  const [showInfo, setShowInfo]                 = useState(false);
  const [ctxSize, setCtxSize]                   = useState<number>(() => {
    const stored = localStorage.getItem('bitnet_ctx_size');
    const v = stored ? parseInt(stored, 10) : 8192;
    // Sync to DB on first load so swarm builder always has the current value
    invoke('set_app_config_value', { key: 'bitnet_ctx_size', value: String(v) }).catch(() => {});
    return v;
  });
  const detailRef = React.useRef<HTMLDivElement>(null);

  const allModels = [...registryModels, ...localModels, ...customModels];
  const selected  = allModels.find(m => m.id === selectedId) ?? null;

  // ── Boot ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    invoke<BitNetBrowserModel[]>('list_bitnet_browser_models')
      .then(res => {
        setRegistryModels(res);
        if (res.length > 0 && !selectedId) setSelectedId(res[0].id);
      })
      .catch(console.error);

    // Scan local models directory — surfaces GGUFs downloaded outside the app
    invoke<LocalScanModel[]>('scan_local_bitnet_models')
      .then(local => setLocalModels(local))
      .catch(console.error);

    refreshInstalled();

    try {
      const stored = localStorage.getItem(CUSTOM_STORAGE_KEY);
      if (stored) {
        const tags: string[] = JSON.parse(stored);
        setCustomModels(tags.map(tag => customModelFromTag(tag)));
      }
    } catch { /* ignore */ }

    // Engine status — fetch immediately, then auto-extract bundle (production only)
    invoke<EngineStatus>('get_bitnet_engine_status').then(setEngine).catch(console.error);
    setEnginePreparing(true);
    invoke('ensure_bitnet_engine')
      .then(() => invoke<EngineStatus>('get_bitnet_engine_status').then(setEngine).catch(console.error))
      .catch(console.debug)
      .finally(() => setEnginePreparing(false));
  }, []);

  // ── Event listeners ───────────────────────────────────────────────────────

  // Model download progress
  useEffect(() => {
    const unlisten = listen<PullProgress>('ollama:pull_progress', (e) => {
      const p = e.payload;
      if (!selected || p.model !== selected.tag) return;

      if (p.error) {
        const isRealm = REALM_HOST_PATTERN.test(p.error);
        const isGated = GATED_PATTERN.test(p.error);
        setIsRealmHostError(isRealm);
        setIsGatedError(isGated);
        setDlError(isRealm ? REALM_HOST_HELP : p.error);
        setProgress(null);
      } else if (p.done) {
        setProgress(null);
        clearErrorState();
        setInstalledTags(prev => new Set([...prev, selected.tag, selected.local_name ?? '']));
        refreshInstalled();
        // Refresh local scan so the newly downloaded GGUF appears in "Installed on this Machine"
        invoke<LocalScanModel[]>('scan_local_bitnet_models')
          .then(local => setLocalModels(local))
          .catch(console.error);
      } else {
        setProgress({ percent: p.percent ?? 0, status: p.status });
        setDlError(null);
        setIsRealmHostError(false);
        setIsGatedError(false);
      }
    });
    return () => { unlisten.then(un => un()); };
  }, [selected]);

  // Engine status events
  useEffect(() => {
    const unlisten = listen<{ running: boolean; model: string | null }>('bitnet:status', (e) => {
      setEngine(prev => ({ ...prev, running: e.payload.running, model_path: e.payload.model }));
      setEngineStarting(false);
    });
    return () => { unlisten.then(un => un()); };
  }, []);

  // Auto-detected context size — swarm builder computes optimal ctx from hardware RAM
  // and emits this event so the UI reflects what the server was actually started with.
  useEffect(() => {
    const unlisten = listen<number>('bitnet:ctx_size_updated', (e) => {
      const v = e.payload;
      setCtxSize(v);
      localStorage.setItem('bitnet_ctx_size', String(v));
    });
    return () => { unlisten.then(un => un()); };
  }, []);

  // Engine install progress
  useEffect(() => {
    const unlisten = listen<InstallProgress>('bitnet:install_progress', (e) => {
      setInstallProgress(e.payload);
      if (e.payload.pct >= 100) {
        setEngineInstalling(false);
        setInstallProgress(null);
        invoke<EngineStatus>('get_bitnet_engine_status').then(setEngine).catch(console.error);
      }
    });
    return () => { unlisten.then(un => un()); };
  }, []);

  // ── Model download ────────────────────────────────────────────────────────

  const refreshInstalled = () => {
    invoke<{ name: string }[]>('list_local_ollama_models')
      .then(installed => {
        const names = installed.flatMap(i => [i.name, i.name.split(':')[0]]);
        setInstalledTags(new Set(names));
      })
      .catch(console.error);
  };

  const clearErrorState = () => {
    setDlError(null);
    setIsRealmHostError(false);
    setIsGatedError(false);
  };

  const handleDownload = () => {
    if (!selected || progress) return;
    clearErrorState();
    setProgress({ percent: 0, status: t('bitnetBrowser.starting', 'Starting download…') });

    if (selected.tag.startsWith('hf.co/')) {
      const hfRepo = selected.tag.replace('hf.co/', '');
      invoke('download_bitnet_gguf', { hfRepo, localName: selected.local_name ?? selected.id }).catch(e => {
        const msg = String(e);
        const isGated = GATED_PATTERN.test(msg);
        const isRealm = REALM_HOST_PATTERN.test(msg);
        setIsGatedError(isGated);
        setIsRealmHostError(isRealm && !isGated);
        setDlError(isRealm && !isGated ? REALM_HOST_HELP : msg);
        setProgress(null);
      });
    } else {
      invoke('pull_ollama_model', { modelName: selected.tag }).catch(e => {
        const msg = String(e);
        const isRealm = REALM_HOST_PATTERN.test(msg);
        setIsRealmHostError(isRealm);
        setDlError(isRealm ? REALM_HOST_HELP : msg);
        setProgress(null);
      });
    }
  };

  const handleAddCustomTag = () => {
    const tag = customTag.trim();
    if (!tag) return;
    if (allModels.some(m => m.tag === tag)) { setCustomTag(''); return; }
    const model = customModelFromTag(tag);
    setCustomModels(prev => {
      const next = [...prev, model];
      try { localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(next.map(m => m.tag))); } catch { /* ignore */ }
      return next;
    });
    setSelectedId(model.id);
    setCustomTag('');
    setProgress(null);
    clearErrorState();
  };

  // ── Engine actions ────────────────────────────────────────────────────────

  const handleInstallEngine = () => {
    if (!confirmBitNetEngineDownload()) {
      setEngineError('BitNet engine install canceled before external download.');
      return;
    }
    setEngineInstalling(true);
    setEngineError(null);
    setInstallProgress({ stage: 'Starting…', pct: 0 });
    invoke('download_bitnet_engine', { confirmedExternalDownload: true })
      .catch(e => {
        setEngineError(String(e));
        setEngineInstalling(false);
        setInstallProgress(null);
      });
  };

  const handleStartEngine = () => {
    setEngineStarting(true);
    setEngineError(null);
    invoke('start_bitnet_server', { localName: selected?.local_name ?? null, ctxSize })
      .catch(e => {
        setEngineError(String(e));
        setEngineStarting(false);
      });
  };

  const handleStopEngine = () => {
    invoke('stop_bitnet_server').catch(e => setEngineError(String(e)));
  };

  const handleCheckUpdate = () => {
    setCheckingUpdate(true);
    setEngineError(null);
    invoke<string | null>('check_bitnet_engine_update')
      .then(latest => setUpdateAvailable(latest))
      .catch(e => setEngineError(String(e)))
      .finally(() => setCheckingUpdate(false));
  };

  const handleUpdate = () => {
    if (!confirmBitNetEngineDownload()) {
      setEngineError('BitNet engine update canceled before external download.');
      return;
    }
    setUpdateInProgress(true);
    setEngineInstalling(true);
    setEngineError(null);
    setInstallProgress({ stage: 'Starting update…', pct: 0 });
    invoke('update_bitnet_engine', { confirmedExternalDownload: true })
      .then(() => {
        setUpdateAvailable(null);
        return invoke<EngineStatus>('get_bitnet_engine_status').then(setEngine);
      })
      .catch(e => setEngineError(String(e)))
      .finally(() => {
        setUpdateInProgress(false);
        setEngineInstalling(false);
        setInstallProgress(null);
      });
  };

  const handleRollback = () => {
    setEngineError(null);
    invoke('rollback_bitnet_engine')
      .then(() => invoke<EngineStatus>('get_bitnet_engine_status').then(setEngine).catch(console.error))
      .catch(e => setEngineError(String(e)));
  };

  const handleImport = () => {
    const path = importPath.trim();
    if (!path) return;
    setImporting(true);
    setImportError(null);
    const name = importName.trim() || undefined;
    invoke<string>('import_gguf_file', { filePath: path, localName: name })
      .then(localName => {
        setImportPath('');
        setImportName('');
        // Refresh the local scan so the new model appears in the list
        invoke<LocalScanModel[]>('scan_local_bitnet_models')
          .then(local => {
            setLocalModels(local);
            const found = local.find(m => m.local_name === localName);
            if (found) setSelectedId(found.id);
          })
          .catch(console.error);
        refreshInstalled();
      })
      .catch(e => setImportError(String(e)))
      .finally(() => setImporting(false));
  };

  const handleImportScannedModel = (model: LocalScanModel) => {
    if (!model.path || scanImporting[model.id]) return;
    setScanImporting(prev => ({ ...prev, [model.id]: true }));
    setImportError(null);
    invoke<string>('import_gguf_file', { filePath: model.path, localName: model.local_name })
      .then(localName => {
        return invoke<LocalScanModel[]>('scan_local_bitnet_models')
          .then(local => {
            setLocalModels(local);
            const found = local.find(m => m.local_name === localName && isRunnableLocalModel(m));
            if (found) setSelectedId(found.id);
          });
      })
      .then(() => refreshInstalled())
      .catch(e => setImportError(String(e)))
      .finally(() => setScanImporting(prev => {
        const next = { ...prev };
        delete next[model.id];
        return next;
      }));
  };

  const refreshLocalScan = () => {
    invoke<LocalScanModel[]>('scan_local_bitnet_models')
      .then(local => setLocalModels(local))
      .catch(console.error);
  };

  // Scroll detail panel into view when the user picks a model from the dropdown
  useEffect(() => {
    if (selectedId && detailRef.current) {
      detailRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedId]);

  // ── Derived state ─────────────────────────────────────────────────────────

  const selectedLocal = isLocalScanModel(selected) ? selected : null;
  const isInstalled = selected
    ? isRunnableLocalModel(selected)
      || installedTags.has(selected.tag)
      || (!!selected.local_name && installedTags.has(selected.local_name))
      // Also check: runnable local GGUF file exists on disk (catches models downloaded in a prior session)
      || (!!selected.local_name && localModels.some(m => m.local_name === selected.local_name && isRunnableLocalModel(m)))
    : false;

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="bnb-container">

      {/* Header */}
      <div className="bnb-header">
        <h3 className="bnb-title">{t('bitnetBrowser.title', 'BitNet Models')}</h3>
        <div className="bnb-links">
          <button
            className="bnb-link-btn"
            onClick={() => setShowInfo(v => !v)}
            title="How to get started"
            style={{ fontWeight: showInfo ? 700 : undefined }}
          >ⓘ How to use</button>
          <button
            className="bnb-link-btn"
            onClick={() => openUrl('https://ollama.com/search?q=bitnet')}
            title="Search Ollama library for BitNet models"
          >BitNet on Ollama</button>
          <button
            className="bnb-link-btn"
            onClick={() => openUrl('https://huggingface.co/models?search=bitnet_b1_58&library=gguf&sort=downloads')}
            title="Browse BitNet GGUF models on HuggingFace"
          >BitNet on HuggingFace</button>
        </div>
      </div>

      <p className="bnb-desc">
        {t('bitnetBrowser.desc', 'Small instruction-tuned models that run locally on CPU via llama.cpp · No GPU required · Pick Chat or Code models to get started.')}
      </p>

      {/* Quick-start guide */}
      {showInfo && (
        <div className="bnb-info-panel">
          <div className="bnb-info-title">Getting Started</div>
          <ol className="bnb-info-steps">
            <li><strong>Install Engine</strong> — click <em>Install Engine</em> in the status panel below to download the llama-server binary (~30 MB, one-time).</li>
            <li><strong>Pick a model</strong> — for chat, choose <em>Llama 3.2 3B Instruct</em> or <em>Phi-3.5 Mini Instruct</em> (~2 GB). For coding in the IDE, choose <em>Qwen 2.5 Coder 7B</em> or the BitNet ternary <em>Qwen 2.5 Coder 14B</em>.</li>
            <li><strong>Download</strong> — click <em>Download</em>. The model file lands in <code>~/.more_ai/models/bitnet/</code> and is registered automatically.</li>
            <li><strong>Start the engine</strong> — click <em>Start Engine</em>. llama-server starts on port 11435 serving an OpenAI-compatible API.</li>
            <li><strong>Chat or code</strong> — open the Chat or IDE panel, select the downloaded model, and go. All inference runs 100% locally.</li>
          </ol>
          <div className="bnb-info-note">
            <strong>Research models</strong> (TriLM, Llama 3 1.58-bit) are base models — they do text completion, not conversation. Use the Chat or Code models above for actual assistant use.
          </div>
          <div className="bnb-info-note" style={{ marginTop: 6 }}>
            <strong>Already have a GGUF?</strong> Use <em>Import GGUF from disk</em> at the bottom to add it without re-downloading.
          </div>
        </div>
      )}

      {/* Engine Status Panel */}
      <div className={`bnb-engine-notice ${engine.running ? 'bnb-engine-notice--running' : engine.installed ? 'bnb-engine-notice--ready' : ''}`}>
        <span className={`bnb-engine-dot ${engine.running ? 'bnb-engine-dot--ready' : 'bnb-engine-dot--pending'}`} />
        <div style={{ flex: 1, minWidth: 0 }}>
          {engine.running ? (
            <>
              <strong className="bnb-engine-label--ready">BitNet Engine: Running</strong>
              <div className="bnb-engine-sub">
                Serving on port {engine.port} · OpenAI-compatible API
                {engine.model_path && <span> · {engine.model_path.split(/[\\/]/).pop()}</span>}
              </div>
            </>
          ) : engineInstalling ? (
            <>
              <strong>BitNet Engine: Installing…</strong>
              {installProgress && (
                <div className="bnb-engine-sub">{installProgress.stage}</div>
              )}
              {installProgress && installProgress.pct > 0 && installProgress.pct < 100 && (
                <div className="bnb-progress" style={{ marginTop: 6 }}>
                  <div className="bnb-progress-bar">
                    <div className="bnb-progress-fill" style={{ width: `${installProgress.pct}%` }} />
                  </div>
                </div>
              )}
            </>
          ) : engineStarting ? (
            <>
              <strong>BitNet Engine: Starting…</strong>
              <div className="bnb-engine-sub">Launching llama-server on port {engine.port}…</div>
            </>
          ) : enginePreparing ? (
            <>
              <strong>BitNet Engine: Preparing…</strong>
              <div className="bnb-engine-sub">Extracting engine on first launch…</div>
            </>
          ) : engine.installed ? (
            <>
              <strong>BitNet Engine: Ready</strong>
              {engine.version && (
                <span className="bnb-version-badge">{engine.version}</span>
              )}
              <div className="bnb-engine-sub">
                Installed — select a downloaded model above and click Start Engine.
              </div>
              {updateAvailable && (
                <div className="bnb-update-notice">
                  Update available: <strong>{updateAvailable}</strong>
                </div>
              )}
            </>
          ) : (
            <>
              <strong>BitNet Engine: Not installed</strong>
              <div className="bnb-engine-sub">
                Download the <strong>llama-server</strong> inference engine below — runs
                Q4_K_M instruction models and TQ1_0/TQ2_0 ternary models. No GPU required.
              </div>
            </>
          )}

          {/* Engine error */}
          {engineError && (
            <div className="bnb-engine-error">{engineError}</div>
          )}
        </div>

        {/* Engine action buttons */}
        <div className="bnb-engine-actions">
          {engine.running ? (
            <button className="bnb-engine-btn bnb-engine-btn--stop" onClick={handleStopEngine}>
              Stop
            </button>
          ) : engineStarting || engineInstalling || enginePreparing ? null : engine.installed ? (
            <>
              <button
                className="bnb-engine-btn bnb-engine-btn--start"
                onClick={handleStartEngine}
                disabled={!isInstalled}
                title={!isInstalled ? 'Download a BitNet model first' : 'Start the BitNet inference engine'}
              >
                Start Engine
              </button>
              {updateAvailable ? (
                <button className="bnb-engine-btn bnb-engine-btn--update" onClick={handleUpdate}>
                  Update to {updateAvailable}
                </button>
              ) : (
                <button
                  className="bnb-engine-btn bnb-engine-btn--check"
                  onClick={handleCheckUpdate}
                  disabled={checkingUpdate}
                  title="Check GitHub for a newer BitNet engine release"
                >
                  {checkingUpdate ? 'Checking…' : 'Check Updates'}
                </button>
              )}
              {engine.has_backup && (
                <button
                  className="bnb-engine-btn bnb-engine-btn--rollback"
                  onClick={handleRollback}
                  title="Restore the previous engine version from backup"
                >
                  Rollback
                </button>
              )}
            </>
          ) : (
            <button className="bnb-engine-btn bnb-engine-btn--install" onClick={handleInstallEngine}>
              Install Engine
            </button>
          )}
          <button
            className="bnb-link-btn"
            style={{ flexShrink: 0, fontSize: 12 }}
            onClick={() => openUrl('https://github.com/microsoft/BitNet')}
          >
            bitnet.cpp ↗
          </button>
        </div>
      </div>

      {/* Context size selector — sets --ctx-size on next engine start */}
      <div className="bnb-ctx-row">
        <label className="bnb-ctx-label" htmlFor="bnb-ctx-select">
          Context Window
          <span className="bnb-ctx-hint"> (auto-set from RAM when swarm activates)</span>
        </label>
        <select
          id="bnb-ctx-select"
          className="bnb-ctx-select"
          value={ctxSize}
          onChange={e => {
            const v = parseInt(e.target.value, 10);
            setCtxSize(v);
            localStorage.setItem('bitnet_ctx_size', String(v));
            // Persist to DB so Rust (swarm builder, server auto-start) can read it
            invoke('set_app_config_value', { key: 'bitnet_ctx_size', value: String(v) }).catch(() => {});
          }}
        >
          <option value={2048}>2K tokens — minimum RAM</option>
          <option value={4096}>4K tokens — basic chat</option>
          <option value={8192}>8K tokens — default</option>
          <option value={16384}>16K tokens — long conversations (8 GB+ RAM)</option>
          <option value={32768}>32K tokens — IDE / Swarm (16 GB+ RAM)</option>
          <option value={65536}>64K tokens — maximum (32 GB+ RAM)</option>
        </select>
      </div>

      {/* Installed Models panel — always visible, shows what is on disk + status */}
      <div className="bnb-installed-section">
        <div className="bnb-installed-header">
          <span className="bnb-installed-title">Local GGUF Models</span>
          <button className="bnb-link-btn" onClick={refreshLocalScan} title="Scan More AI, LM Studio, and HuggingFace cache for GGUF files">
            ↻ Scan
          </button>
        </div>

        {localModels.length === 0 ? (
          <div className="bnb-installed-empty">
            No GGUF models found yet. Download with More AI or LM Studio, then click Scan.
          </div>
        ) : (
          <div className="bnb-installed-list">
            {localModels.map(m => {
              const runnable = isRunnableLocalModel(m);
              const importingThis = !!scanImporting[m.id];
              const label = sourceLabel(m.source, m.source_label);
              const modelFilename = m.path ?? `${m.local_name}.gguf`;
              const isActive = runnable && !!engine.model_path &&
                engine.model_path.toLowerCase().includes(m.local_name.toLowerCase());
              return (
                <div key={m.id} className={`bnb-installed-row ${isActive ? 'bnb-installed-row--active' : ''}`}>
                  <div className="bnb-installed-info">
                    {isActive && engine.running && (
                      <span className="bnb-installed-dot" title="Currently serving" />
                    )}
                    <span className={`bnb-source-badge bnb-source-badge--${m.source}`}>{label}</span>
                    <span className="bnb-installed-name" title={modelFilename}>{m.local_name}</span>
                    <span className="bnb-installed-size">{m.size_label}</span>
                  </div>
                  <div className="bnb-installed-actions">
                    {!runnable ? (
                      <>
                        <span className="bnb-installed-status-label">Found</span>
                        <button
                          className="bnb-installed-load-btn"
                          onClick={() => handleImportScannedModel(m)}
                          disabled={importingThis}
                          title={`Import ${m.local_name} into More AI BitNet models`}
                        >{importingThis ? 'Importing...' : 'Import'}</button>
                      </>
                    ) : isActive && engine.running ? (
                      <span className="bnb-badge-active">● Active</span>
                    ) : engine.running ? (
                      <>
                        <span className="bnb-installed-status-label">Ready</span>
                        <button
                          className="bnb-installed-load-btn"
                          onClick={async () => {
                            setSelectedId(m.id);
                            setEngineStarting(true);
                            setEngineError(null);
                            try {
                              await invoke('stop_bitnet_server');
                              await new Promise(r => setTimeout(r, 1500));
                              await invoke('start_bitnet_server', { localName: m.local_name, ctxSize });
                            } catch(e) {
                              setEngineError(String(e));
                              setEngineStarting(false);
                            }
                          }}
                          disabled={engineStarting}
                          title={`Switch engine to ${m.local_name}`}
                        >Load</button>
                      </>
                    ) : (
                      <>
                        <span className="bnb-installed-status-label">Installed</span>
                        {engine.installed && (
                          <button
                            className="bnb-installed-load-btn"
                            onClick={async () => {
                              setSelectedId(m.id);
                              setEngineStarting(true);
                              setEngineError(null);
                              try {
                                await invoke('start_bitnet_server', { localName: m.local_name, ctxSize });
                              } catch(e) {
                                setEngineError(String(e));
                                setEngineStarting(false);
                              }
                            }}
                            disabled={engineStarting}
                            title={`Start engine with ${m.local_name}`}
                          >Start</button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Dropdown selector */}
      <select
        className="bnb-select"
        value={selectedId}
        onChange={e => {
          setSelectedId(e.target.value);
          setProgress(null);
          clearErrorState();
        }}
      >
        {allModels.length === 0 && (
          <option value="" disabled>{t('bitnetBrowser.loading', 'Loading…')}</option>
        )}
        {registryModels.filter(m => m.category === 'chat').length > 0 && (
          <optgroup label="Chat Models (Instruction-Tuned)">
            {registryModels.filter(m => m.category === 'chat').map(m => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </optgroup>
        )}
        {registryModels.filter(m => m.category === 'code').length > 0 && (
          <optgroup label="Code / IDE Models (Instruction-Tuned)">
            {registryModels.filter(m => m.category === 'code').map(m => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </optgroup>
        )}
        {registryModels.filter(m => m.category === 'research' || !m.category).length > 0 && (
          <optgroup label="Research / Base Models">
            {registryModels.filter(m => m.category === 'research' || !m.category).map(m => (
              <option key={m.id} value={m.id}>{m.label}</option>
            ))}
          </optgroup>
        )}
        {localModels.length > 0 && (
          <optgroup label="Local GGUFs on this Machine">
            {localModels.map(m => (
              <option key={m.id} value={m.id}>
                {isRunnableLocalModel(m) ? 'On disk' : 'Found'} - {m.label} ({sourceLabel(m.source, m.source_label)} - {m.size_label})
              </option>
            ))}
          </optgroup>
        )}
        {customModels.length > 0 && (
          <optgroup label="Custom / HuggingFace">
            {customModels.map(m => (
              <option key={m.id} value={m.id}>{m.tag}</option>
            ))}
          </optgroup>
        )}
      </select>

      {/* Detail panel */}
      {selected && (
        <div className="bnb-detail" ref={detailRef}>
          <div className="bnb-detail-meta">
            <span className="bnb-size-badge">{selected.size_label}</span>
            <span className="bnb-ram-label">
              {t('bitnetBrowser.requiresRam', 'Requires')} {fmtRam(selected.ram_mb)} {t('bitnetBrowser.ram', 'RAM')}
            </span>
          </div>
          <p className="bnb-detail-desc">{selected.description}</p>

          {/* Download progress */}
          {progress && (
            <div className="bnb-progress">
              <div className="bnb-progress-bar">
                <div className="bnb-progress-fill" style={{ width: `${progress.percent}%` }} />
              </div>
              <div className="bnb-progress-text">
                <span className="bnb-status">{progress.status}</span>
                <span className="bnb-pct">{Math.round(progress.percent)}%</span>
              </div>
            </div>
          )}

          {/* Download error */}
          {dlError && (
            <div className="bnb-error">
              {isGatedError ? (
                <>
                  <strong>HuggingFace authentication required.</strong>
                  <div style={{ marginTop: 6 }}>This model is gated — Microsoft requires you to accept its license before downloading.</div>
                  <div className="bnb-error-actions">
                    <button
                      className="bnb-terminal-btn"
                      onClick={() => openUrl(`https://huggingface.co/${selected.tag.replace('hf.co/', '')}`)}
                    >Accept License on HuggingFace ↗</button>
                    <button
                      className="bnb-terminal-btn"
                      onClick={() => openUrl('https://huggingface.co/settings/tokens')}
                    >Get HF Token ↗</button>
                  </div>
                  <div className="bnb-terminal-hint">
                    After accepting the license: paste your token in <strong style={{ color: '#fca5a5' }}>Settings → Services → HuggingFace Token</strong>, then click Download.
                  </div>
                </>
              ) : (
                <>
                  <strong>Download failed:</strong> {dlError}
                  {isRealmHostError && (
                    <div style={{ marginTop: 8, color: '#fca5a5' }}>
                      Update Ollama to the latest version at ollama.com, then retry.
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Action buttons */}
          {!progress && (
            selectedLocal && !isRunnableLocalModel(selectedLocal) ? (
              <div className="bnb-action-row">
                <span className="bnb-badge-ready">Found in {sourceLabel(selectedLocal.source, selectedLocal.source_label)}</span>
                <button
                  className="bnb-dl-btn"
                  onClick={() => handleImportScannedModel(selectedLocal)}
                  disabled={!!scanImporting[selectedLocal.id]}
                >
                  {scanImporting[selectedLocal.id] ? 'Importing...' : 'Import into BitNet'}
                </button>
              </div>
            ) : selectedLocal ? (
              <div className="bnb-action-row">
                <span className="bnb-badge-installed">✓ On Disk</span>
                {engine.running && (
                  <span className="bnb-badge-ready">Engine Ready · Port {engine.port}</span>
                )}
              </div>
            ) : isInstalled ? (
              <div className="bnb-action-row">
                <span className="bnb-badge-installed">✓ {t('bitnetBrowser.downloaded', 'Downloaded')}</span>
                {engine.running && (
                  <span className="bnb-badge-ready">Engine Ready · Port {engine.port}</span>
                )}
              </div>
            ) : (
              <div className="bnb-action-row">
                <button className="bnb-dl-btn" onClick={handleDownload}>
                  {t('bitnetBrowser.downloadBtn', 'Download')}
                </button>
              </div>
            )
          )}
        </div>
      )}

      {/* Custom HuggingFace tag input */}
      <div className="bnb-custom-row">
        <input
          type="text"
          className="bnb-input"
          placeholder={t('bitnetBrowser.customPlaceholder', 'Add BitNet tag (e.g. hf.co/microsoft/bitnet_b1_58-2B_2T-GGUF)')}
          value={customTag}
          onChange={e => setCustomTag(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleAddCustomTag()}
        />
        <button
          className="bnb-add-btn"
          onClick={handleAddCustomTag}
          disabled={!customTag.trim()}
        >+ Add</button>
      </div>

      {/* Import external GGUF */}
      <div className="bnb-import-section">
        <div className="bnb-import-header">
          <span className="bnb-import-title">Import GGUF from disk</span>
          <button className="bnb-link-btn" onClick={refreshLocalScan} title="Scan More AI, LM Studio, and HuggingFace cache for GGUF files">
            ↻ Scan
          </button>
        </div>
        <div className="bnb-import-hint">
          Paste the full path to any .gguf file. It will be copied to the BitNet models folder.
        </div>
        <div className="bnb-custom-row" style={{ marginTop: 6 }}>
          <input
            type="text"
            className="bnb-input"
            placeholder="C:\path\to\model.gguf"
            value={importPath}
            onChange={e => setImportPath(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleImport()}
          />
        </div>
        <div className="bnb-custom-row" style={{ marginTop: 4 }}>
          <input
            type="text"
            className="bnb-input"
            placeholder="Local name (optional, e.g. my-bitnet-7b)"
            value={importName}
            onChange={e => setImportName(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleImport()}
            style={{ flex: 1 }}
          />
          <button
            className="bnb-add-btn"
            onClick={handleImport}
            disabled={!importPath.trim() || importing}
          >{importing ? 'Importing…' : 'Import'}</button>
        </div>
        {importError && (
          <div className="bnb-engine-error" style={{ marginTop: 4 }}>{importError}</div>
        )}
      </div>
    </div>
  );
}

function customModelFromTag(tag: string): BitNetBrowserModel {
  const id   = `custom_${tag}`;
  const name = tag.split('/').pop()?.split(':')?.[0] ?? tag;
  return { id, tag, label: name, description: tag, size_label: '?', ram_mb: 0, source: 'custom' };
}
