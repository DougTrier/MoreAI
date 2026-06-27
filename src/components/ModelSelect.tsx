// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Shared model-selection dropdown with capability badges.
// Replaces raw <select> elements across the app wherever a model is chosen.

import { useState, useRef, useEffect, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ModelRecord } from '../types/models';
import { KIND_LABEL, isChatCapable } from '../utils/modelCapabilities';
import type { ModelKind } from '../utils/modelCapabilities';
import { type ModelCapProfile, refreshProfileCache, getCachedProfile } from '../utils/modelProfileCache';
import { COST_COLORS } from '../utils/costColors';
import { useTranslation } from '../i18n';
import { parseQuant, quantClass, isBitNet } from '../utils/quantUtils';
import {
  MODEL_USE_CASE_OPTIONS,
  compareDirectRoutePreference,
  dedupeModelsByIdentity,
  getModelRouteInfo,
  getRecommendedSortValue,
  isModelSelectable,
  modelMatchesUseCase,
  type ModelUseCase,
} from '../lib/modelUtils';
import './ModelSelect.css';

// Thin adaptor: converts a Rust-side ModelCapProfile into the ModelCap shape
// that the render code already uses, so call-sites need no changes.
function profileToCap(p: ModelCapProfile) {
  return {
    kind: p.kind as ModelKind,
    vision:    p.supports_vision,
    tools:     p.supports_tools,
    streaming: p.supports_streaming,
    contextK:  p.context_k,
    isLocal:   p.is_local,
  };
}

// Resolve capability from the Rust profile cache, falling back to a safe default
function resolveCapFor(m: ModelRecord) {
  const cached = getCachedProfile(m.id);
  if (cached) return profileToCap(cached);

  return {
    kind: 'chat' as ModelKind,
    vision: false,
    tools: false,
    streaming: true,
    contextK: null,
    isLocal: false,
  };
}

function resolveCostFor(m: ModelRecord): number {
  const cached = getCachedProfile(m.id);
  return cached ? cached.cost_tier : 0;
}

export interface ModelSelectProps {
  models?:      ModelRecord[] | null;
  value:        string;              // selected model id, or '' for none
  onChange:     (id: string) => void;
  placeholder?: string;             // shown when value === ''
  allowNone?:   boolean;            // show "— default —" option
  noneLabel?:   string;
  /** If set, only models of these kinds are shown. Defaults to all. */
  filterKinds?: ModelKind[];
  className?:   string;
  disabled?:    boolean;
}

const FILTER_TESTS: Array<(m: ModelRecord) => boolean> = [
  () => true,
  m => { const c = resolveCapFor(m); return c.kind === 'chat'; },
  m => resolveCapFor(m).kind === 'reasoning',
  m => resolveCapFor(m).isLocal,
  m => !resolveCapFor(m).isLocal,
];

let globalTrustLabels: Record<string, string> = {};
let hasFetchedTrustLabels = false;

export default function ModelSelect({
  models: providedModels, value, onChange, placeholder = '— select model —',
  allowNone = false, noneLabel = '— default —',
  filterKinds, className = '', disabled = false,
}: ModelSelectProps) {
  const models = Array.isArray(providedModels) ? providedModels : [];
  const { t } = useTranslation();
  const [open, setOpen]     = useState(false);
  const [search, setSearch] = useState('');
  const [pill, setPill]     = useState(0); // index into FILTER_PILLS
  const [purpose, setPurpose] = useState<ModelUseCase>('all');
  const [showDeprecated, setShowDeprecated] = useState(false);
  const [peerModels, setPeerModels] = useState<ModelRecord[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  // Warm the Rust profile cache whenever the model list changes.
  // Profiles are read synchronously from the cache during render via resolveCapFor/resolveCostFor.
  useEffect(() => {
    if (models.length > 0) refreshProfileCache();
    
    if (!hasFetchedTrustLabels) {
      import('@tauri-apps/api/core').then(({ invoke }) => {
        invoke<Record<string, string>>('get_all_trust_labels').then(labels => {
          globalTrustLabels = labels;
          hasFetchedTrustLabels = true;
        }).catch(() => {});
      });
    }

  }, [models.length]);

  // Subscribe once on mount to peer model advertisements from the P2P network.
  // This must be a separate useEffect so the listener isn't torn down and
  // re-created every time the models list changes length.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    import('../lib/tauriEvents').then(({ listen }) => {
      listen<any[]>('p2p:peer_models_updated', event => {
        const pms: ModelRecord[] = event.payload.map(pm => ({
          id: `peer-${pm.model_id}`,
          display_name: `[Peer] ${pm.display_name}`,
          provider_type: 'bridge',
          source_class: 'p2p_friend_share',
          endpoint_url: '',
          api_key_ref: '',
          key_hint: '',
          model_name: pm.model_name,
          enabled: true,
          supports_streaming: true,
          cert_fingerprint: null,
          health_status: 'ok',
          last_seen_at: new Date().toISOString(),
          last_latency_ms: null,
          cost_tier: '0',
          shareable: false,
          max_context_tokens: null,
          supports_vision: false,
          pricing_url: null,
          input_cost_per_mtok: null,
          output_cost_per_mtok: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          selection_status: 'selectable',
          last_verified_at: new Date().toISOString(),
          effective_context_tokens: null,
          context_safety_margin_pct: null,
          role_badges: [],
        }));
        setPeerModels(pms);
      }).then(fn => { unlisten = fn; });
    }).catch(() => {});
    // Cleanup: React calls this before unmount — unlisten cancels the Tauri subscription.
    return () => { unlisten?.(); };
  }, []);

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onMouse = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onMouse);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onMouse); };
  }, [open]);

  const visible = useMemo(() => {
    let list = dedupeModelsByIdentity([...models, ...peerModels], true);
    if (filterKinds && filterKinds.length > 0) {
      list = list.filter(m => filterKinds.includes(resolveCapFor(m).kind));
    }
    if (pill > 0) list = list.filter(FILTER_TESTS[pill]);
    if (purpose !== 'all') list = list.filter(m => modelMatchesUseCase(m, purpose));
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(m => m.display_name.toLowerCase().includes(q) || m.model_name.toLowerCase().includes(q));
    }
    if (!showDeprecated) list = list.filter(m => isModelSelectable(m, { purpose }));
    return list.sort((a, b) => (
      getRecommendedSortValue(a) - getRecommendedSortValue(b)
      || compareDirectRoutePreference(a, b)
      || a.display_name.localeCompare(b.display_name, undefined, { numeric: true, sensitivity: 'base' })
    ));
  }, [models, peerModels, filterKinds, pill, purpose, search, showDeprecated]);

  const allAvailableModels = dedupeModelsByIdentity([...models, ...peerModels], true);
  const selected = allAvailableModels.find(m => m.id === value) ?? null;
  const selCap   = selected ? resolveCapFor(selected) : null;

  const LOCAL_PROVIDERS = new Set(['ollama', 'llama_cpp', 'lm_studio', 'vllm']);
  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
    setSearch('');
    // Fire-and-forget: boot the local server so the model is ready immediately.
    const m = allAvailableModels.find(r => r.id === id);
    if (m && LOCAL_PROVIDERS.has(m.provider_type)) {
      invoke('prepare_model_server', { modelId: id }).catch(() => {});
    }
  };

  return (
    <div
      ref={ref}
      className={`msel-root${open ? ' ms-open' : ''}${disabled ? ' msel-disabled' : ''} ${className}`}
      data-testid="model-select"
      data-selected-model-id={value || ''}
    >
      {/* Trigger */}
      <button
        type="button"
        className="ms-trigger"
        data-testid="model-select-trigger"
        onClick={() => !disabled && setOpen(o => !o)}
        disabled={disabled}
      >
        <span className="ms-trigger-content">
          {selCap && (
            <span className={`ms-src-dot ms-src-${selCap.isLocal ? 'local' : 'cloud'}`}
              title={selCap.isLocal ? t('modelsel.localModel', 'Local model') : t('modelsel.cloudApi', 'Cloud API')} />
          )}
          <span className="ms-trigger-name">
            {selected ? selected.display_name : placeholder}
            {selected && (
              <span style={{ marginLeft: 6, color: '#94a3b8', fontSize: '12px' }} title={
                globalTrustLabels[selected.id] === 'measured' ? 'Measured ●' : (globalTrustLabels[selected.id] === 'smoke' ? 'Smoke calibrated ◑' : 'Catalog priors only ○')
              }>
                {globalTrustLabels[selected.id] === 'measured' ? '●' : (globalTrustLabels[selected.id] === 'smoke' ? '◑' : '○')}
              </span>
            )}
          </span>
          {selCap && (() => {
            const cost = selected ? resolveCostFor(selected) : 0;
            const cc   = COST_COLORS[cost];
            const selQuant = selected ? parseQuant(selected.model_name) : null;
            return (
              <span className="ms-trigger-badges">
                <span className={`ms-kind-badge ms-kind-${selCap.kind}`}>
                  {KIND_LABEL[selCap.kind]}
                </span>
                {selected && isBitNet(selected.model_name) && (
                  <span className="ms-quant-badge ms-quant-bitnet" title={t('quant.bitnet.title', '1-bit model — runs entirely on CPU/RAM. No GPU required.')}>
                    BitNet
                  </span>
                )}
                {selQuant && (
                  <span className={`ms-quant-badge ms-quant-${quantClass(selQuant)}`}
                    title={t(`quant.${selQuant.label.toLowerCase()}.title`, `${selQuant.bits}-bit`)}>
                    {selQuant.label}
                  </span>
                )}
                {selCap.vision    && <span className="ms-cap" title={t('modelsel.vision', 'Vision')}>👁</span>}
                {selCap.tools     && <span className="ms-cap" title={t('modelsel.tools', 'Tools')}>🔧</span>}
                {selCap.streaming && <span className="ms-cap" title={t('modelsel.streaming', 'Streaming')}>⚡</span>}
                {cost > 0 && (
                  <span className="ms-cost" style={{ background: cc.bg, color: cc.color }}
                    title={`${t('modelsel.costTier', 'Cost tier')} ${cost}/5`}>
                    {'$'.repeat(cost)}
                  </span>
                )}
              </span>
            );
          })()}
        </span>
        <span className="ms-arrow">{open ? '▲' : '▼'}</span>
      </button>

      {/* Dropdown panel */}
      {open && (
        <div className="ms-panel">
          {/* Search */}
          <div className="ms-search-row">
            <input
              className="ms-search"
              placeholder={t('modelsel.searchPlaceholder', 'Search models…')}
              value={search}
              onChange={e => setSearch(e.target.value)}
              autoFocus
            />
          </div>

          <div className="ms-purpose-row">
            <select
              className="ms-purpose-select"
              value={purpose}
              onChange={e => setPurpose(e.target.value as ModelUseCase)}
              title="Filter models by what you want to do"
            >
              {MODEL_USE_CASE_OPTIONS.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>

          {/* Filter pills */}
          <div className="ms-pills">
            {[
              t('modelsel.filterAll', 'All'),
              t('modelsel.filterChat', 'Chat'),
              t('modelsel.filterReasoning', 'Reasoning'),
              t('modelsel.filterLocal', 'Local'),
              t('modelsel.filterCloud', 'Cloud'),
            ].map((label, i) => (
              <button key={i} type="button"
                className={`ms-pill${pill === i ? ' ms-pill-active' : ''}`}
                onClick={() => setPill(i)}>
                {label}
              </button>
            ))}
            <label className="ms-deprecated-toggle" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', cursor: 'pointer', color: 'var(--text-muted)' }}>
              <input type="checkbox" checked={showDeprecated} onChange={e => setShowDeprecated(e.target.checked)} />
              Show deprecated
            </label>
          </div>

          {/* Options list */}
          <div className="ms-list">
            {allowNone && (
              <div className={`ms-option ms-option-none${value === '' ? ' ms-selected' : ''}`}
                onClick={() => pick('')}>
                {noneLabel}
              </div>
            )}
            {visible.length === 0 && (
              <div className="ms-empty">{t('modelsel.noModels', 'No models match')}</div>
            )}
            {visible.map(m => {
              const cap   = resolveCapFor(m);
              const cost  = resolveCostFor(m);
              const cc    = COST_COLORS[cost];
              const sel   = m.id === value;
              const quant = parseQuant(m.model_name);
              const isDisabled = !isModelSelectable(m);
              const routeInfo = getModelRouteInfo(m);
              return (
                <div key={m.id}
                  className={`ms-option${sel ? ' ms-selected' : ''}${isDisabled ? ' ms-disabled' : ''}`}
                  data-testid="model-select-option"
                  data-model-id={m.id}
                  data-model-name={m.display_name}
                  onClick={() => { if (!isDisabled) pick(m.id); }}>
                  <div className="ms-opt-row">
                    <span className={`ms-src-dot ms-src-${m.source_class === 'p2p_friend_share' ? 'peer' : (cap.isLocal ? 'local' : 'cloud')}`}
                      title={m.source_class === 'p2p_friend_share' ? 'Peer Model' : (cap.isLocal ? t('modelsel.localLlm', 'Local LLM') : t('modelsel.cloudApi', 'Cloud API'))} />
                    <span className="ms-opt-name" style={m.source_class === 'p2p_friend_share' ? { color: '#4ade80' } : {}}>
                      {m.display_name}
                      <span style={{ marginLeft: 6, color: '#94a3b8', fontSize: '11px' }} title={
                        globalTrustLabels[m.id] === 'measured' ? 'Measured ●' : (globalTrustLabels[m.id] === 'smoke' ? 'Smoke calibrated ◑' : 'Catalog priors only ○')
                      }>
                        {globalTrustLabels[m.id] === 'measured' ? '●' : (globalTrustLabels[m.id] === 'smoke' ? '◑' : '○')}
                      </span>
                    </span>
                    <span className="ms-opt-badges">
                      <span className={`ms-kind-badge ms-kind-${cap.kind}`}>
                        {KIND_LABEL[cap.kind]}
                      </span>
                      {isBitNet(m.model_name) && (
                        <span className="ms-quant-badge ms-quant-bitnet" title={t('quant.bitnet.title', '1-bit model — runs entirely on CPU/RAM. No GPU required.')}>
                          BitNet
                        </span>
                      )}
                      {quant && (
                        <span className={`ms-quant-badge ms-quant-${quantClass(quant)}`}
                          title={t(`quant.${quant.label.toLowerCase()}.title`, `${quant.bits}-bit`)}>
                          {quant.label}
                        </span>
                      )}
                      {cap.vision    && <span className="ms-cap" title={t('modelsel.vision', 'Vision')}>👁</span>}
                      {cap.tools     && <span className="ms-cap" title={t('modelsel.tools', 'Tools')}>🔧</span>}
                      {cap.streaming && <span className="ms-cap" title={t('modelsel.streaming', 'Streaming')}>⚡</span>}
                      {cap.contextK != null && (
                        <span className="ms-ctx">{cap.contextK}k</span>
                      )}
                      {cost > 0 && (
                        <span className="ms-cost" style={{ background: cc.bg, color: cc.color }}
                          title={`${t('modelsel.costTier', 'Cost tier')} ${cost}/5`}>
                          {'$'.repeat(cost)}
                        </span>
                      )}
                      {m.selection_status === 'blocked' && (
                        <span className="ms-status-badge error" title="Model blocked">Blocked</span>
                      )}
                      {m.selection_status === 'temporarily_unavailable' && (
                        <span className="ms-status-badge warn" title="Rate limited">Rate Limited</span>
                      )}
                      {m.selection_status === 'hidden' && (
                        <span className="ms-status-badge warn" title="Deprecated">Deprecated</span>
                      )}
                      {(!m.last_verified_at || Date.now() - new Date(m.last_verified_at).getTime() > 60 * 60 * 1000) && m.health_status === 'unknown' && m.selection_status !== 'hidden' && (
                        <span className="ms-status-badge warn" title="Status unknown or stale">⚠ Stale</span>
                      )}
                    </span>
                  </div>
                  <div className="ms-opt-sub">
                    {m.model_name} · {routeInfo.label} route · {m.source_class === 'p2p_friend_share' ? 'P2P Friend Share' : (cap.isLocal ? t('modelsel.localLlm', 'Local LLM') : t('modelsel.cloudApi', 'Cloud API'))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// Re-export for convenience
export { isChatCapable, KIND_LABEL };
export type { ModelCapProfile };
