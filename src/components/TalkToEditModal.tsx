// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// TalkToEditModal.tsx — Full API catalog picker for Talk TO: list
// ================================================================
// Mirrors the "Add API Models to Chat" popover pattern.
// Fetches list_models, filters to online_api, shows sortable table.
// ACTIVE toggle adds/removes the model from the Talk TO: list.
// Saves to localStorage bee_talk_to_api_model_ids on every toggle.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ModelRecord, ProviderType } from '../types/models';
import {
  MODEL_USE_CASE_OPTIONS,
  compareDirectRoutePreference,
  filterSelectableModels,
  getModelBestForSortValue,
  getModelRouteInfo,
  modelMatchesUseCase,
  type ModelUseCase,
} from '../lib/modelUtils';
import ModelListTable, { type ModelListBadge, type ModelListColumnKey } from './ModelListTable';
import './TalkToEditModal.css';

const PROVIDER_ICONS: Partial<Record<ProviderType, string>> = {
  anthropic:      '🎭',
  openai:         '🤖',
  google:         '🔮',
  deepseek:       '🌊',
  groq:           '⚡',
  mistral:        '🌬️',
  xai:            '✦',
  perplexity:     '🔍',
  together:       '🤝',
  openrouter:     '🔀',
  azure_openai:   '☁️',
};
const providerIcon = (pt: ProviderType) => PROVIDER_ICONS[pt] ?? '🤖';

type SortCol = 'model' | 'route' | 'context' | 'cost' | 'latency' | 'bestFor' | 'test' | 'active';
type SortDir = 'asc' | 'desc';
type TestStatus = 'testing' | 'ok' | 'fail';

interface Props {
  selectedIds: Set<string>;
  onToggle: (id: string) => void;
  onSelectAll: (ids: string[]) => void;
  onClearAll: () => void;
  onClose: () => void;
}

export default function TalkToEditModal({ selectedIds, onToggle, onSelectAll, onClearAll, onClose }: Props) {
  const [models, setModels]   = useState<ModelRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [sortCol, setSortCol] = useState<SortCol>('model');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [testStatus, setTestStatus] = useState<Record<string, TestStatus>>({});
  const [purposeFilter, setPurposeFilter] = useState<ModelUseCase>('all');

  useEffect(() => {
    const load = () => invoke<ModelRecord[]>('list_models')
      .then(all => setModels(filterSelectableModels(all).filter(m => m.source_class === 'online_api')))
      .catch(console.error)
      .finally(() => setLoading(false));
    load();
    const unlistenModels = listen('models:updated', load);
    return () => {
      unlistenModels.then(fn => fn());
    };
  }, []);

  const handleSort = (col: SortCol) => {
    if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortCol(col); setSortDir('asc'); }
  };

  const visibleModels = purposeFilter === 'all'
    ? models
    : models.filter(model => modelMatchesUseCase(model, purposeFilter));

  const sorted = [...visibleModels].sort((a, b) => {
    let cmp = 0;
    if      (sortCol === 'model')   cmp = a.display_name.localeCompare(b.display_name);
    else if (sortCol === 'route')   cmp = getModelRouteInfo(a).label.localeCompare(getModelRouteInfo(b).label);
    else if (sortCol === 'context') cmp = (a.max_context_tokens ?? 0) - (b.max_context_tokens ?? 0);
    else if (sortCol === 'cost')    cmp = (a.input_cost_per_mtok ?? 99) - (b.input_cost_per_mtok ?? 99);
    else if (sortCol === 'latency') cmp = (a.last_latency_ms ?? 99999) - (b.last_latency_ms ?? 99999);
    else if (sortCol === 'bestFor') cmp = getModelBestForSortValue(a).localeCompare(getModelBestForSortValue(b));
    else if (sortCol === 'test')    cmp = ((testStatus[a.id] ?? '')).localeCompare(testStatus[b.id] ?? '');
    else if (sortCol === 'active')  cmp = (selectedIds.has(b.id) ? 1 : 0) - (selectedIds.has(a.id) ? 1 : 0);
    cmp ||= compareDirectRoutePreference(a, b);
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const activeCount = models.filter(m => selectedIds.has(m.id)).length;

  const tableSortColumn: ModelListColumnKey = sortCol;
  const handleTableSort = (column: ModelListColumnKey) => {
    if (!['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'test', 'active'].includes(column)) return;
    handleSort(column as SortCol);
  };

  const getBestForBadges = (model: ModelRecord): ModelListBadge[] => {
    const badges: ModelListBadge[] = [];
    const cost = model.input_cost_per_mtok;
    const tier = model.cost_tier;
    const latency = model.last_latency_ms;
    if (latency != null && latency < 900) {
      badges.push({ key: 'fast', label: 'Fast', title: `${latency}ms measured latency` });
    }
    if (tier === 'free' || tier === 'cheap' || (cost != null && cost < 1)) {
      badges.push({ key: 'cheap', label: 'Cheap', title: cost != null ? `$${cost}/1M tok` : tier });
    }
    if (tier === 'mid' || (cost != null && cost >= 1 && cost < 10 && tier !== 'free' && tier !== 'cheap')) {
      badges.push({ key: 'balanced', label: 'Balanced', title: cost != null ? `$${cost}/1M tok` : 'Mid-range cost' });
    }
    if (tier === 'premium' || (cost != null && cost >= 10)) {
      badges.push({ key: 'quality', label: 'Quality', title: cost != null ? `$${cost}/1M tok` : 'Premium model' });
    }
    return badges;
  };

  const handleTestModel = async (model: ModelRecord) => {
    setTestStatus(prev => ({ ...prev, [model.id]: 'testing' }));
    try {
      await invoke('test_model_key', { modelId: model.id });
      setTestStatus(prev => ({ ...prev, [model.id]: 'ok' }));
    } catch {
      setTestStatus(prev => ({ ...prev, [model.id]: 'fail' }));
    }
    window.setTimeout(() => {
      setTestStatus(prev => {
        const next = { ...prev };
        delete next[model.id];
        return next;
      });
    }, 4000);
  };

  return (
    <div
      className="ttse-overlay"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ttse-modal">

        {/* ── Head ── */}
        <div className="ttse-head">
          <span className="ttse-title">Add API Models to Talk To</span>
          <button className="ttse-close" onClick={onClose} title="Close">✕</button>
        </div>

        {/* ── Tabs / summary + bulk actions ── */}
        <div className="ttse-tabs">
          <span className="ttse-tab ttse-tab--active">
            APIs <span className="ttse-badge">{models.length}</span>
          </span>
          {activeCount > 0 && (
            <span className="ttse-active-count">✓ {activeCount} added</span>
          )}
          <div className="ttse-bulk-btns">
            <button
              className="ttse-bulk-btn ttse-bulk-btn--all"
              onClick={() => onSelectAll(visibleModels.map(m => m.id))}
              title="Add all API models to Talk To"
            >
              ＋ Select All
            </button>
            <button
              className="ttse-bulk-btn ttse-bulk-btn--clear"
              onClick={onClearAll}
              title="Remove all API models from Talk To"
            >
              ✕ Clear All
            </button>
          </div>
        </div>

        {/* ── Table ── */}
        {models.length > 0 && (
          <div className="ttse-filter-row">
            <select
              className="ttse-filter-select"
              value={purposeFilter}
              onChange={event => setPurposeFilter(event.target.value as ModelUseCase)}
              title="Filter models by what you want to do"
            >
              {MODEL_USE_CASE_OPTIONS.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>
        )}

        {loading ? (
          <div className="ttse-loading">Loading models…</div>
        ) : models.length === 0 ? (
          <div className="ttse-loading">No API models found. Add a model in Platform → Agents LLM/API.</div>
        ) : (
          <ModelListTable
            models={sorted}
            columns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'test', 'active']}
            columnWidths={['26%', '9%', '9%', '11%', '9%', '12%', '12%', '8%']}
            labels={{
              model: 'Model',
              route: 'Route',
              context: 'Context',
              cost: 'Cost /1M tok',
              latency: 'Latency',
              bestFor: 'Best For',
              test: 'Test',
              active: 'Active',
            }}
            sortColumn={tableSortColumn}
            sortDirection={sortDir}
            sortableColumns={['model', 'route', 'context', 'cost', 'latency', 'bestFor', 'test', 'active']}
            onSort={handleTableSort}
            activeIds={selectedIds}
            onRowClick={(model) => onToggle(model.id)}
            renderModelBadges={(model) => (
              <span className="ttse-model-icon" title={model.provider_type}>
                {providerIcon(model.provider_type)}
              </span>
            )}
            getBestForBadges={getBestForBadges}
            getTestStatus={(model) => testStatus[model.id]}
            onTestModel={handleTestModel}
          />
        )}
      </div>
    </div>
  );
}
