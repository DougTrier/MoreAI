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
import type { ModelRecord, ProviderType } from '../types/models';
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

type SortCol = 'name' | 'context' | 'cost' | 'latency' | 'active';
type SortDir = 'asc' | 'desc';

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
  const [sortCol, setSortCol] = useState<SortCol>('name');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  useEffect(() => {
    invoke<ModelRecord[]>('list_models')
      .then(all => setModels(all.filter(m => m.source_class === 'online_api')))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  const handleSort = (col: SortCol) => {
    if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortCol(col); setSortDir('asc'); }
  };

  const sorted = [...models].sort((a, b) => {
    let cmp = 0;
    if      (sortCol === 'name')    cmp = a.display_name.localeCompare(b.display_name);
    else if (sortCol === 'context') cmp = (a.max_context_tokens ?? 0) - (b.max_context_tokens ?? 0);
    else if (sortCol === 'cost')    cmp = (a.input_cost_per_mtok ?? 99) - (b.input_cost_per_mtok ?? 99);
    else if (sortCol === 'latency') cmp = (a.last_latency_ms ?? 99999) - (b.last_latency_ms ?? 99999);
    else if (sortCol === 'active')  cmp = (selectedIds.has(b.id) ? 1 : 0) - (selectedIds.has(a.id) ? 1 : 0);
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const activeCount = models.filter(m => selectedIds.has(m.id)).length;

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
              onClick={() => onSelectAll(models.map(m => m.id))}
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
        {loading ? (
          <div className="ttse-loading">Loading models…</div>
        ) : models.length === 0 ? (
          <div className="ttse-loading">No API models found. Add a model in Platform → Agents LLM/API.</div>
        ) : (
          <div className="ttse-table-wrap">
            <table className="ttse-table">
              <thead>
                <tr>
                  <th className="ttse-th ttse-th--sort" onClick={() => handleSort('name')}>
                    MODEL {sortCol === 'name' ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}
                  </th>
                  <th className="ttse-th ttse-th--r ttse-th--sort" onClick={() => handleSort('context')}>
                    CONTEXT {sortCol === 'context' ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}
                  </th>
                  <th className="ttse-th ttse-th--c ttse-th--sort" onClick={() => handleSort('cost')}>
                    COST /1M TOK {sortCol === 'cost' ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}
                  </th>
                  <th className="ttse-th ttse-th--r ttse-th--sort" onClick={() => handleSort('latency')}>
                    LATENCY {sortCol === 'latency' ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}
                  </th>
                  <th className="ttse-th ttse-th--c ttse-th--sort" onClick={() => handleSort('active')}>
                    ACTIVE {sortCol === 'active' ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sorted.map(m => {
                  const isOn   = selectedIds.has(m.id);
                  const ctx    = m.max_context_tokens;
                  const ctxLbl = ctx == null ? '—' : ctx >= 1_000_000 ? `${(ctx / 1_000_000).toFixed(0)}M` : ctx >= 1000 ? `${Math.round(ctx / 1000)}K` : String(ctx);
                  const cost   = m.input_cost_per_mtok;
                  const costLbl = cost == null ? (m.cost_tier || '—') : `$${cost.toFixed(2)}`;
                  const costCls = m.cost_tier === 'free' ? 'ttse-cost--free' : m.cost_tier === 'cheap' ? 'ttse-cost--cheap' : m.cost_tier === 'mid' ? 'ttse-cost--mid' : m.cost_tier === 'premium' ? 'ttse-cost--premium' : '';
                  const latLbl = m.last_latency_ms == null ? '—' : `${m.last_latency_ms}ms`;

                  return (
                    <tr
                      key={m.id}
                      className={`ttse-row${isOn ? ' ttse-row--on' : ''}`}
                      onClick={() => onToggle(m.id)}
                    >
                      <td className="ttse-td">
                        <div className="ttse-model-cell">
                          <span className="ttse-model-icon">{providerIcon(m.provider_type)}</span>
                          <div>
                            <div className="ttse-model-name">{m.display_name}</div>
                            <div className="ttse-model-id">{m.model_name}</div>
                          </div>
                        </div>
                      </td>
                      <td className="ttse-td ttse-td--r">{ctxLbl}</td>
                      <td className="ttse-td ttse-td--c">
                        <span className={`ttse-cost ${costCls}`}>{costLbl}</span>
                      </td>
                      <td className="ttse-td ttse-td--r">{latLbl}</td>
                      <td className="ttse-td ttse-td--c">
                        <span className={`ttse-toggle${isOn ? ' ttse-toggle--on' : ''}`}>
                          {isOn ? 'On' : 'Off'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
