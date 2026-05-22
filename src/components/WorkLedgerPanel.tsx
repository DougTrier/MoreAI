// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * WorkLedgerPanel.tsx — I5 AI Work Ledger
 * =========================================
 * Economic summary of all AI activity: tokens, cost, cache savings, ROI,
 * and a donation CTA backed by real provable numbers.
 *
 * -- TAURI COMMANDS CONSUMED --
 *   get_work_ledger_summary(period)         → WorkLedgerSummary
 *   get_work_ledger_model_breakdown(period) → ModelLedgerRow[]
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './WorkLedgerPanel.css';

// ─── Types ────────────────────────────────────────────────────────────────────

interface ModelLedgerRow {
  model_id: string;
  display_name: string;
  is_local: boolean;
  provider_type: string;
  run_count: number;
  success_count: number;
  success_rate: number;
  acceptance_rate: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  avg_latency_ms: number;
}

interface WorkLedgerSummary {
  period: string;
  period_label: string;
  total_runs: number;
  success_count: number;
  error_count: number;
  rework_count: number;
  success_rate: number;
  rework_rate: number;
  total_tokens_in: number;
  total_tokens_out: number;
  total_tokens: number;
  total_cost_usd: number;
  api_cost_usd: number;
  cache_hits: number;
  cache_total: number;
  cache_hit_rate: number;
  cache_saved_tokens: number;
  cache_saved_usd: number;
  avg_latency_ms: number;
  best_model_id: string;
  best_model_name: string;
  best_model_acceptance_rate: number;
  least_efficient_model_id: string;
  least_efficient_model_name: string;
  least_efficient_acceptance_rate: number;
  estimated_hours_saved: number;
  roi_estimate_usd: number;
  roi_basis: string;
  total_cost_usd_all_time: number;
  model_breakdown: ModelLedgerRow[];
}

type Period = '7d' | '30d' | 'all';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number, decimals = 2): string {
  return n.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtK(n: number): string {
  if (n >= 1_000_000) return `${fmt(n / 1_000_000, 1)}M`;
  if (n >= 1_000)     return `${fmt(n / 1_000, 1)}K`;
  return String(n);
}

function fmtUsd(n: number): string {
  return `$${fmt(n, 2)}`;
}

function fmtHours(h: number): string {
  if (h >= 100) return `${fmt(h, 0)} hrs`;
  if (h >= 1)   return `${fmt(h, 1)} hrs`;
  return `${fmt(h * 60, 0)} min`;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function WorkLedgerPanel() {
  const [period, setPeriod]     = useState<Period>('7d');
  const [summary, setSummary]   = useState<WorkLedgerSummary | null>(null);
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState<string | null>(null);

  const load = useCallback(async (p: Period) => {
    setLoading(true);
    setError(null);
    try {
      const data = await invoke<WorkLedgerSummary>('get_work_ledger_summary', { period: p });
      setSummary(data);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(period); }, [period, load]);

  const PERIODS: { id: Period; label: string }[] = [
    { id: '7d',  label: 'Last 7 days' },
    { id: '30d', label: 'Last 30 days' },
    { id: 'all', label: 'All time' },
  ];

  return (
    <div className="wl">
      {/* ── Header ── */}
      <div className="wl__header">
        <div>
          <h3 className="wl__title">📊 AI Work Ledger</h3>
          <p className="wl__subtitle">Real numbers. Every run. No estimates hidden.</p>
        </div>
        <div className="wl__period-tabs">
          {PERIODS.map(({ id, label }) => (
            <button
              key={id}
              className={`wl__period-btn${period === id ? ' wl__period-btn--active' : ''}`}
              onClick={() => setPeriod(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading && <div className="wl__loading">Loading ledger…</div>}
      {error   && <div className="wl__error">⚠ {error}</div>}

      {summary && !loading && (
        <>
          {/* ── Savings Proof — donation CTA anchor ── */}
          <div className="wl__savings-proof">
            <div className="wl__savings-proof__left">
              <div className="wl__savings-proof__headline">
                More AI has saved you an estimated
              </div>
              <div className="wl__savings-proof__roi">
                {fmtUsd(summary.roi_estimate_usd)}
              </div>
              <div className="wl__savings-proof__basis">
                {summary.roi_basis}
              </div>
              <div className="wl__savings-proof__spent">
                Total API spend (all time): {fmtUsd(summary.total_cost_usd_all_time)} &nbsp;·&nbsp;
                ROI ratio: {summary.total_cost_usd_all_time > 0
                  ? `${fmt(summary.roi_estimate_usd / summary.total_cost_usd_all_time, 0)}×`
                  : '∞'}
              </div>
            </div>
            <div className="wl__savings-proof__right">
              <a
                href="https://ko-fi.com/dougtrier"
                target="_blank"
                rel="noopener noreferrer"
                className="wl__donate-btn"
              >
                ☕ Support More AI
              </a>
              <div className="wl__donate-note">
                The savings above are real, derived from your actual run history.
                More AI costs nothing and sends nothing anywhere.
              </div>
            </div>
          </div>

          {/* ── Summary grid ── */}
          <div className="wl__grid">
            <StatCard label="Runs" value={fmtK(summary.total_runs)} sub={`${fmt(summary.success_rate, 0)}% success`} />
            <StatCard label="Errors" value={String(summary.error_count)} sub={`${fmt(100 - summary.success_rate, 0)}% error rate`} color={summary.error_count > 0 ? 'red' : undefined} />
            <StatCard label="Reworks" value={String(summary.rework_count)} sub={`${fmt(summary.rework_rate, 0)}% rework rate`} />
            <StatCard label="Tokens" value={fmtK(summary.total_tokens)} sub={`${fmtK(summary.total_tokens_in)} in / ${fmtK(summary.total_tokens_out)} out`} />
            <StatCard label="API Cost" value={fmtUsd(summary.api_cost_usd)} sub="period" />
            <StatCard label="Cache Hits" value={String(summary.cache_hits)} sub={`${fmt(summary.cache_hit_rate, 0)}% of traces`} color="green" />
            <StatCard label="Cache Savings" value={fmtUsd(summary.cache_saved_usd)} sub={`${fmtK(summary.cache_saved_tokens)} tokens saved`} color="green" />
            <StatCard label="Avg Latency" value={`${fmt(summary.avg_latency_ms / 1000, 1)}s`} sub="per run" />
            <StatCard label="Hrs Saved (period)" value={fmtHours(summary.estimated_hours_saved)} sub="@ 15 min/task est." color="green" />
          </div>

          {/* ── Model efficiency callouts ── */}
          {summary.best_model_name && (
            <div className="wl__model-callouts">
              <div className="wl__callout wl__callout--best">
                <span className="wl__callout__label">Best model this period</span>
                <span className="wl__callout__name">{summary.best_model_name}</span>
                <span className="wl__callout__rate">{fmt(summary.best_model_acceptance_rate, 0)}% acceptance</span>
              </div>
              {summary.least_efficient_model_name && summary.least_efficient_model_id !== summary.best_model_id && (
                <div className="wl__callout wl__callout--worst">
                  <span className="wl__callout__label">Consider switching</span>
                  <span className="wl__callout__name">{summary.least_efficient_model_name}</span>
                  <span className="wl__callout__rate">{fmt(summary.least_efficient_acceptance_rate, 0)}% acceptance</span>
                </div>
              )}
            </div>
          )}

          {/* ── Per-model breakdown table ── */}
          {summary.model_breakdown.length > 0 && (
            <div className="wl__table-section">
              <h4 className="wl__table-title">Model breakdown — {summary.period_label}</h4>
              <div className="wl__table-wrap">
                <table className="wl__table">
                  <thead>
                    <tr>
                      <th>Model</th>
                      <th>Type</th>
                      <th>Runs</th>
                      <th>Success%</th>
                      <th>Accept%</th>
                      <th>Tokens out</th>
                      <th>Cost</th>
                      <th>Avg ms</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.model_breakdown.map(m => (
                      <tr key={m.model_id}>
                        <td className="wl__table__name">{m.display_name}</td>
                        <td>
                          <span className={`wl__badge wl__badge--${m.is_local ? 'local' : 'api'}`}>
                            {m.is_local ? 'Local' : m.provider_type}
                          </span>
                        </td>
                        <td>{m.run_count}</td>
                        <td className={m.success_rate >= 90 ? 'wl__cell--good' : m.success_rate < 70 ? 'wl__cell--warn' : ''}>
                          {fmt(m.success_rate, 0)}%
                        </td>
                        <td className={m.acceptance_rate >= 80 ? 'wl__cell--good' : m.acceptance_rate < 60 ? 'wl__cell--warn' : ''}>
                          {fmt(m.acceptance_rate, 0)}%
                        </td>
                        <td>{fmtK(m.tokens_out)}</td>
                        <td>{m.is_local ? '—' : fmtUsd(m.cost_usd)}</td>
                        <td>{fmt(m.avg_latency_ms, 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── Basis note ── */}
          <div className="wl__basis-note">
            ROI figures are local estimates derived from your run history. They are never transmitted anywhere.
            Contractor rate baseline: $150/hr. Task baseline: 15 min. Adjust in Settings → Intelligence → Ledger Baselines (coming in I5 settings pass).
          </div>
        </>
      )}
    </div>
  );
}

// ─── Sub-component ────────────────────────────────────────────────────────────

function StatCard({
  label, value, sub, color,
}: { label: string; value: string; sub?: string; color?: 'green' | 'red' }) {
  return (
    <div className={`wl__stat${color ? ` wl__stat--${color}` : ''}`}>
      <div className="wl__stat__value">{value}</div>
      <div className="wl__stat__label">{label}</div>
      {sub && <div className="wl__stat__sub">{sub}</div>}
    </div>
  );
}
