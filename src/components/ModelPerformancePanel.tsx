// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// ModelPerformancePanel — Task 4.9 (Agent Performance Task List)
// Shows live model capability and performance profiles sourced from Rust.
// All inference logic lives in model_profiler.rs — this panel is read-only display.

import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ModelCapProfile } from '../utils/modelProfileCache';
import { COST_COLORS } from '../utils/costColors';
import { KIND_LABEL } from '../utils/modelCapabilities';
import type { ModelKind } from '../utils/modelCapabilities';
import { useTranslation } from '../i18n';
import './ModelPerformancePanel.css';

type SortKey = 'model_id' | 'kind' | 'cost_tier' | 'latency_avg_ms' | 'latency_p95_ms'
  | 'reasoning_quality_score' | 'coding_quality_score' | 'acceptance_rate' | 'sample_count';

function pct(v: number) { return `${(v * 100).toFixed(0)}%`; }
function ms(v: number) { return v > 0 ? `${v.toFixed(0)} ms` : '—'; }
function score(v: number) {
  const color = v >= 0.7 ? '#4ade80' : v >= 0.4 ? '#f59e0b' : '#f87171';
  return <span style={{ color }}>{(v * 100).toFixed(0)}</span>;
}

export default function ModelPerformancePanel() {
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState<ModelCapProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('latency_avg_ms');
  const [sortAsc, setSortAsc] = useState(true);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const ps = await invoke<ModelCapProfile[]>('list_model_cap_profiles');
      setProfiles(ps);
    } catch (e) {
      console.error('list_model_cap_profiles failed', e);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await invoke<number>('refresh_all_model_profiles');
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => { load(); }, [load]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc(a => !a);
    else { setSortKey(key); setSortAsc(true); }
  };

  const visible = profiles
    .filter(p => !filter || p.model_id.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => {
      const av = a[sortKey] as number | string;
      const bv = b[sortKey] as number | string;
      const cmp = typeof av === 'string' ? av.localeCompare(bv as string)
        : (av as number) - (bv as number);
      return sortAsc ? cmp : -cmp;
    });

  function th(label: string, key: SortKey) {
    const active = sortKey === key;
    return (
      <th className={`mpp-th${active ? ' mpp-th--active' : ''}`}
        onClick={() => handleSort(key)}>
        {label}{active ? (sortAsc ? ' ▲' : ' ▼') : ''}
      </th>
    );
  }

  return (
    <div className="mpp-root">
      <div className="mpp-toolbar">
        <input
          className="mpp-search"
          placeholder={t('modperf.filterPlaceholder', 'Filter by model ID…')}
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
        <button className="mpp-btn" onClick={handleRefresh} disabled={refreshing}>
          {refreshing ? t('modperf.refreshing', 'Refreshing…') : t('modperf.refreshBtn', '↻ Refresh from Traces')}
        </button>
        <span className="mpp-count">{visible.length} {visible.length !== 1 ? t('modperf.models', 'models') : t('modperf.model', 'model')}</span>
      </div>

      {loading ? (
        <div className="mpp-empty">{t('modperf.loading', 'Loading profiles…')}</div>
      ) : visible.length === 0 ? (
        <div className="mpp-empty">{t('modperf.empty', 'No profiles yet. Run some sessions to populate performance data.')}</div>
      ) : (
        <div className="mpp-table-wrap">
          <table className="mpp-table">
            <thead>
              <tr>
                {th(t('modperf.colModel', 'Model'), 'model_id')}
                {th(t('modperf.colKind', 'Kind'), 'kind')}
                <th className="mpp-th">{t('modperf.colLocal', 'Local')}</th>
                {th(t('modperf.colCost', 'Cost'), 'cost_tier')}
                {th(t('modperf.colAvgLatency', 'Avg Latency'), 'latency_avg_ms')}
                {th(t('modperf.colP95Latency', 'P95 Latency'), 'latency_p95_ms')}
                {th(t('modperf.colReasoning', 'Reasoning'), 'reasoning_quality_score')}
                {th(t('modperf.colCoding', 'Coding'), 'coding_quality_score')}
                {th(t('modperf.colAcceptance', 'Acceptance'), 'acceptance_rate')}
                {th(t('modperf.colSamples', 'Samples'), 'sample_count')}
              </tr>
            </thead>
            <tbody>
              {visible.map(p => {
                const cc = COST_COLORS[p.cost_tier] ?? COST_COLORS[0];
                return (
                  <tr key={p.model_id} className="mpp-row">
                    <td className="mpp-td mpp-td--name" title={p.model_id}>
                      <span className={`mpp-src-dot mpp-src-${p.is_local ? 'local' : 'cloud'}`} />
                      {p.model_id.length > 28 ? p.model_id.slice(0, 28) + '…' : p.model_id}
                    </td>
                    <td className="mpp-td">
                      <span className={`mpp-kind mpp-kind-${p.kind}`}>
                        {KIND_LABEL[p.kind as ModelKind] ?? p.kind}
                      </span>
                    </td>
                    <td className="mpp-td mpp-td--center">
                      {p.is_local ? <span className="mpp-badge mpp-badge--green">{t('modperf.local', 'Local')}</span>
                        : <span className="mpp-badge mpp-badge--blue">{t('modperf.cloud', 'Cloud')}</span>}
                    </td>
                    <td className="mpp-td mpp-td--center">
                      {p.cost_tier > 0
                        ? <span className="mpp-cost" style={{ background: cc.bg, color: cc.color }}>
                            {'$'.repeat(p.cost_tier)}
                          </span>
                        : <span className="mpp-cost-free">{t('modperf.free', 'Free')}</span>}
                    </td>
                    <td className="mpp-td mpp-td--right">{ms(p.latency_avg_ms)}</td>
                    <td className="mpp-td mpp-td--right">{ms(p.latency_p95_ms)}</td>
                    <td className="mpp-td mpp-td--center">{score(p.reasoning_quality_score)}</td>
                    <td className="mpp-td mpp-td--center">{score(p.coding_quality_score)}</td>
                    <td className="mpp-td mpp-td--center">{pct(p.acceptance_rate)}</td>
                    <td className="mpp-td mpp-td--right mpp-td--dim">{p.sample_count}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
