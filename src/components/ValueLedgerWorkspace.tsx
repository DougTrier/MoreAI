// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
/**
 * ValueLedgerWorkspace.tsx — Value Ledger
 * ========================================
 * Displays session value metrics: spend, task completion rates, gate pass rates,
 * and compression savings. Reads from model_scores.db via Rust commands.
 * All data fetched via invoke — no direct DB access in React (AI-1).
 */

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';
import './ValueLedgerWorkspace.css';

interface LedgerSummary {
  total_spend_usd: number;
  tasks_completed: number;
  tasks_abandoned: number;
  first_pass_rate: number;
  corrections: number;
  gate_passes: number;
  gate_failures: number;
  models: {
    model_id: string;
    tasks: number;
    tasks_abandoned: number;
    cost_usd: number;
    first_pass_rate: number;
    corrections: number;
  }[];
}

export default function ValueLedgerWorkspace() {
  const { t } = useTranslation();
  const [timeFilter, setTimeFilter] = useState<'7d' | '30d' | '90d' | 'all'>('all');
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [compressionStats, setCompressionStats] = useState<any>(null);

  useEffect(() => {
    let days: number | null = null;
    if (timeFilter === '7d') days = 7;
    if (timeFilter === '30d') days = 30;
    if (timeFilter === '90d') days = 90;

    invoke<LedgerSummary>('get_value_ledger_summary', { days })
      .then(setSummary)
      .catch(e => console.error('Failed to load ledger summary', e));
  }, [timeFilter]);

  useEffect(() => {
    const fetchCompression = () => {
      invoke('get_compression_summary')
        .then(setCompressionStats)
        .catch(e => console.error('Failed to load compression stats', e));
    };
    fetchCompression();
    const unlisten = listen('compression:updated', fetchCompression);
    return () => { unlisten.then(fn => fn()); };
  }, []);

  const totalGates = summary ? summary.gate_passes + summary.gate_failures : 0;
  const gatePassRate = totalGates > 0 ? (summary!.gate_passes / totalGates) * 100 : 0;

  return (
    <div className="ledger-workspace">
      <div className="ledger-header">
        <h1>{t('ledger.title', 'Value Ledger')}</h1>
        <div className="ledger-filter">
          <select value={timeFilter} onChange={e => setTimeFilter(e.target.value as any)}>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="90d">Last 90 days</option>
            <option value="all">All time</option>
          </select>
        </div>
      </div>

      {!summary ? (
        <div style={{ marginTop: 20 }}>Loading ledger data...</div>
      ) : (
        <>
          <div className="ledger-metrics">
            <div className="ledger-metric-card">
              <div className="ledger-metric-title">Total API Spend</div>
              <div className="ledger-metric-value">${summary.total_spend_usd.toFixed(3)}</div>
              <div className="ledger-metric-sub">[{timeFilter === 'all' ? 'All time' : `Last ${timeFilter}`}]</div>
            </div>
            <div className="ledger-metric-card">
              <div className="ledger-metric-title">Tasks Completed</div>
              <div className="ledger-metric-value">{summary.tasks_completed.toLocaleString()} <span style={{ fontSize: 14, color: '#fbbf24', fontWeight: 'normal' }}>({summary.tasks_abandoned.toLocaleString()} abandoned)</span></div>
              <div className="ledger-metric-sub">[{timeFilter === 'all' ? 'All time' : `Last ${timeFilter}`}]</div>
            </div>
            <div className="ledger-metric-card">
              <div className="ledger-metric-title">First-Pass Rate</div>
              <div className="ledger-metric-value">{summary.first_pass_rate.toFixed(1)}%</div>
              <div className="ledger-metric-sub">[{timeFilter === 'all' ? 'All time' : `Last ${timeFilter}`}]</div>
            </div>
            <div className="ledger-metric-card">
              <div className="ledger-metric-title">Corrections</div>
              <div className="ledger-metric-value">{summary.corrections.toLocaleString()}</div>
              <div className="ledger-metric-sub">[{timeFilter === 'all' ? 'All time' : `Last ${timeFilter}`}]</div>
            </div>
            <div className="ledger-metric-card">
              <div className="ledger-metric-title">Code Gate Passes</div>
              <div className="ledger-metric-value">{summary.gate_passes} / {totalGates} ({gatePassRate.toFixed(1)}%)</div>
              <div className="ledger-metric-sub">[{timeFilter === 'all' ? 'All time' : `Last ${timeFilter}`}]</div>
            </div>
            {compressionStats && (
              <div className="ledger-metric-card compression-savings-card">
                <div className="ledger-metric-title">{t('ledger.compression_savings', 'Compression Savings')}</div>
                <div className="ledger-metric-value">
                  {compressionStats.alltime_tokens_saved.toLocaleString()} <span style={{ fontSize: 14, color: '#10b981', fontWeight: 'normal' }}>{t('ledger.tokens', 'Tokens')}</span>
                </div>
                <div className="ledger-metric-sub">
                  {t('ledger.avg_ratio', 'Avg Ratio')}: {(compressionStats.avg_ratio * 100).toFixed(1)}% | {t('ledger.cost_saved', 'Cost Saved')}: ${compressionStats.alltime_cost_saved.toFixed(3)}
                </div>
              </div>
            )}
          </div>

          <div className="ledger-table-container">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Tasks</th>
                  <th>Cost</th>
                  <th>First-Pass</th>
                  <th>Corrections</th>
                </tr>
              </thead>
              <tbody>
                {summary.models.length === 0 ? (
                  <tr><td colSpan={5}>No models found in ledger</td></tr>
                ) : (
                  summary.models.map(m => (
                    <tr key={m.model_id}>
                      <td>{m.model_id}</td>
                      <td>{m.tasks.toLocaleString()} <span style={{ fontSize: 11, color: '#fbbf24' }}>({m.tasks_abandoned} abandoned)</span></td>
                      <td>{m.cost_usd > 0 ? `$${m.cost_usd.toFixed(3)}` : '—'}</td>
                      <td>{m.first_pass_rate.toFixed(1)}%</td>
                      <td>{m.corrections.toLocaleString()}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
