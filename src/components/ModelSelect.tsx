// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Shared model-selection dropdown with capability badges.
// Replaces raw <select> elements across the app wherever a model is chosen.

import { useState, useRef, useEffect, useMemo } from 'react';
import type { ModelRecord } from '../types/models';
import { KIND_LABEL, isChatCapable } from '../utils/modelCapabilities';
import type { ModelKind } from '../utils/modelCapabilities';
import { type ModelCapProfile, refreshProfileCache, getCachedProfile } from '../utils/modelProfileCache';
import { COST_COLORS } from '../utils/costColors';
import { useTranslation } from '../i18n';
import { parseQuant, quantClass } from '../utils/quantUtils';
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
  models:       ModelRecord[];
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

export default function ModelSelect({
  models, value, onChange, placeholder = '— select model —',
  allowNone = false, noneLabel = '— default —',
  filterKinds, className = '', disabled = false,
}: ModelSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen]     = useState(false);
  const [search, setSearch] = useState('');
  const [pill, setPill]     = useState(0); // index into FILTER_PILLS
  const ref = useRef<HTMLDivElement>(null);

  // Warm the Rust profile cache whenever the model list changes.
  // Profiles are read synchronously from the cache during render via resolveCapFor/resolveCostFor.
  useEffect(() => {
    if (models.length > 0) refreshProfileCache();
  }, [models.length]);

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
    let list = models;
    if (filterKinds && filterKinds.length > 0) {
      list = list.filter(m => filterKinds.includes(resolveCapFor(m).kind));
    }
    if (pill > 0) list = list.filter(FILTER_TESTS[pill]);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(m => m.display_name.toLowerCase().includes(q) || m.model_name.toLowerCase().includes(q));
    }
    return list;
  }, [models, filterKinds, pill, search]);

  const selected = models.find(m => m.id === value) ?? null;
  const selCap   = selected ? resolveCapFor(selected) : null;

  const pick = (id: string) => { onChange(id); setOpen(false); setSearch(''); };

  return (
    <div ref={ref} className={`msel-root${open ? ' ms-open' : ''}${disabled ? ' msel-disabled' : ''} ${className}`}>
      {/* Trigger */}
      <button
        type="button"
        className="ms-trigger"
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
              return (
                <div key={m.id}
                  className={`ms-option${sel ? ' ms-selected' : ''}`}
                  onClick={() => pick(m.id)}>
                  <div className="ms-opt-row">
                    <span className={`ms-src-dot ms-src-${cap.isLocal ? 'local' : 'cloud'}`}
                      title={cap.isLocal ? t('modelsel.localLlm', 'Local LLM') : t('modelsel.cloudApi', 'Cloud API')} />
                    <span className="ms-opt-name">{m.display_name}</span>
                    <span className="ms-opt-badges">
                      <span className={`ms-kind-badge ms-kind-${cap.kind}`}>
                        {KIND_LABEL[cap.kind]}
                      </span>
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
                    </span>
                  </div>
                  <div className="ms-opt-sub">
                    {m.model_name} · {cap.isLocal ? t('modelsel.localLlm', 'Local LLM') : t('modelsel.cloudApi', 'Cloud API')}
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
