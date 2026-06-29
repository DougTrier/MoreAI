// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * WorkLedgerPanel.tsx — I5 AI Work Ledger
 * =========================================
 * Layout (top row):
 *   [Run Stats]   |   [Total Savings (More Savings)]   |   [Donate]
 *
 * Below top row: scrollable comparison ledger
 *   Date | Model | Tokens In | Tokens Out | More AI Cost | Platform Equiv | Savings
 *
 * Proof modal: opens from "How we calculated this →" button.
 *   Shows per-vector breakdown with bar chart proportions.
 *
 * -- TAURI COMMANDS CONSUMED --
 *   get_work_ledger_summary(period)     → WorkLedgerSummary
 *   get_savings_vector_breakdown()      → SavingsVectorBreakdown
 *   get_ledger_run_history(limit, offset, period) → LedgerRunRow[]
 */

import { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './WorkLedgerPanel.css';

// ─── Types ────────────────────────────────────────────────────────────────────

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
  /** Distinct completed sessions in the selected period (not individual model responses) */
  success_sessions: number;
  model_breakdown: ModelLedgerRow[];
}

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

interface SavingsVector {
  id: string;
  label: string;
  description: string;
  saved_usd: number;
  detail: string;
}

interface SavingsVectorBreakdown {
  vectors: SavingsVector[];
  total_saved_usd: number;
  baseline_label: string;
  total_api_spent_usd: number;
  roi_ratio: number;
  /** Hours of work routed through the app — informational, NOT counted in savings. */
  productivity_hours: number;
  /** Dollar equivalent at $150/hr — shown as "if billing" estimate only. */
  productivity_usd_if_billing: number;
}

interface LedgerRunRow {
  run_id: string;
  date: string;
  model_name: string;
  provider_type: string;
  is_local: boolean;
  tokens_in: number;
  tokens_out: number;
  more_ai_cost: number;
  platform_equiv_cost: number;
  savings: number;
  status: string;
  latency_ms: number;
}

type Period = '7d' | '30d' | 'all';

// ─── Formatters ───────────────────────────────────────────────────────────────

const fmtUsd = (n: number, decimals = 2) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;

const fmtK = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M`
  : n >= 1_000   ? `${(n / 1_000).toFixed(1)}K`
  : String(n);

const fmtPct = (n: number) => `${n.toFixed(0)}%`;

const fmtHours = (h: number) =>
  h >= 100 ? `${h.toFixed(0)} hrs`
  : h >= 1  ? `${h.toFixed(1)} hrs`
  : `${(h * 60).toFixed(0)} min`;

// ─── Proof Modal ──────────────────────────────────────────────────────────────

function ProofModal({
  onClose,
  breakdown,
}: { onClose: () => void; breakdown: SavingsVectorBreakdown }) {
  const maxSaved = Math.max(...breakdown.vectors.map(v => v.saved_usd), 1);

  const VECTOR_ICONS: Record<string, string> = {
    cache:           '⚡',
    local:           '🖥',
    model_selection: '🎯',
  };

  const modal = (
    <div className="wl-modal-overlay" data-testid="work-ledger-proof-modal" onClick={onClose}>
      <div
        className="wl-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Savings proof breakdown"
        onClick={e => e.stopPropagation()}
      >
        <div className="wl-modal__header">
          <h3 className="wl-modal__title">Savings Proof — How More AI saves you money</h3>
          <button className="wl-modal__close" onClick={onClose}>✕</button>
        </div>

        <p className="wl-modal__baseline">
          Comparison baseline: <strong>{breakdown.baseline_label}</strong>
          <br />
          All calculations use your actual run history — no estimates, no benchmarks.
        </p>

        {/* Vector bars */}
        <div className="wl-modal__vectors">
          {breakdown.vectors.map(v => (
            <div key={v.id} className="wl-modal__vector">
              <div className="wl-modal__vector-header">
                <span className="wl-modal__vector-icon">{VECTOR_ICONS[v.id] ?? '💡'}</span>
                <span className="wl-modal__vector-label">{v.label}</span>
                <span className="wl-modal__vector-amount">{fmtUsd(v.saved_usd)}</span>
                <span className="wl-modal__vector-pct">
                  {breakdown.total_saved_usd > 0
                    ? fmtPct(v.saved_usd / breakdown.total_saved_usd * 100)
                    : '0%'}
                </span>
              </div>
              <div className="wl-modal__bar-track">
                <div
                  className="wl-modal__bar-fill"
                  style={{ width: `${(v.saved_usd / maxSaved) * 100}%` }}
                />
              </div>
              <div className="wl-modal__vector-desc">{v.description}</div>
              <div className="wl-modal__vector-detail">{v.detail}</div>
            </div>
          ))}
        </div>

        {/* Summary row */}
        <div className="wl-modal__summary-row">
          <div className="wl-modal__summary-item">
            <div className="wl-modal__summary-label">Total saved</div>
            <div className="wl-modal__summary-value wl-modal__summary-value--green">
              {fmtUsd(breakdown.total_saved_usd)}
            </div>
          </div>
          <div className="wl-modal__summary-divider" />
          <div className="wl-modal__summary-item">
            <div className="wl-modal__summary-label">Total API spent</div>
            <div className="wl-modal__summary-value">
              {fmtUsd(breakdown.total_api_spent_usd)}
            </div>
          </div>
          <div className="wl-modal__summary-divider" />
          <div className="wl-modal__summary-item">
            <div className="wl-modal__summary-label">Return on spend</div>
            <div className="wl-modal__summary-value wl-modal__summary-value--cyan">
              {breakdown.total_api_spent_usd > 0
                ? `${breakdown.roi_ratio.toFixed(0)}×`
                : '∞'}
            </div>
          </div>
        </div>

        {/* Productivity estimate — informational only, not counted in savings */}
        {breakdown.productivity_hours > 0 && (
          <div className="wl-modal__productivity">
            <span className="wl-modal__productivity-icon">⏱</span>
            <span className="wl-modal__productivity-text">
              <strong>{fmtHours(breakdown.productivity_hours)}</strong> of work routed through More AI
              {breakdown.productivity_usd_if_billing > 0 && (
                <span className="wl-modal__productivity-billing">
                  {' '}— worth <strong>{fmtUsd(breakdown.productivity_usd_if_billing, 0)}</strong> if billing at $150/hr
                </span>
              )}
            </span>
            <span className="wl-modal__productivity-badge">not counted in savings</span>
          </div>
        )}

        <div className="wl-modal__footnote">
          Savings are real infrastructure dollars: routing cheaper models, running locally, and cache hits — all vs the Claude Sonnet API baseline.
          Time is shown separately as productivity info — it's only money if you're billing a client.
          All source data is in your local more_ai.db — never sent anywhere.
        </div>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? modal : createPortal(modal, document.body);
}

// ─── Run Ledger Table ─────────────────────────────────────────────────────────

function RunLedger({ period }: { period: Period }) {
  const { t } = useTranslation();
  const [rows, setRows]       = useState<LedgerRunRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [offset, setOffset]   = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const PAGE = 50;

  const load = useCallback(async (off: number, reset: boolean) => {
    setLoading(true);
    try {
      const data = await invoke<LedgerRunRow[]>('get_ledger_run_history', {
        limit: PAGE,
        offset: off,
        period,
      });
      setRows(prev => reset ? data : [...prev, ...data]);
      setHasMore(data.length === PAGE);
    } catch (_) {
      /* silently skip if table empty */
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    setOffset(0);
    setHasMore(true);
    load(0, true);
  }, [period, load]);

  const loadMore = () => {
    const next = offset + PAGE;
    setOffset(next);
    load(next, false);
  };

  const totalSavings = rows.reduce((s, r) => s + r.savings, 0);

  return (
    <div className="wl-ledger">
      <div className="wl-ledger__header">
        <span className="wl-ledger__title">{t('workledger.runLedger', 'Run Ledger')}</span>
        {rows.length > 0 && (
          <span className="wl-ledger__total-savings">
            Showing {rows.length} runs · Total savings: {fmtUsd(totalSavings)}
          </span>
        )}
      </div>

      <div className="wl-ledger__table-wrap">
        <table className="wl-ledger__table">
          <thead>
            <tr>
              <th>{t('workledger.col.date',    'Date')}</th>
              <th>{t('workledger.col.model',   'Model')}</th>
              <th>{t('workledger.col.tokIn',   'Tok In')}</th>
              <th>{t('workledger.col.tokOut',  'Tok Out')}</th>
              <th>{t('workledger.col.cost',    'More AI Cost')}</th>
              <th>{t('workledger.col.equiv',   'Platform Equiv')}</th>
              <th>{t('workledger.col.savings', 'Savings')}</th>
              <th>{t('workledger.col.status',  'Status')}</th>
              <th>{t('workledger.col.ms',      'ms')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && !loading && (
              <tr>
                <td colSpan={9} className="wl-ledger__empty">
                  {t('workledger.empty', 'No runs recorded yet. Runs appear here after you use More AI.')}
                </td>
              </tr>
            )}
            {rows.map(r => (
              <tr key={r.run_id} className={r.status === 'error' || r.status === 'failed' ? 'wl-ledger__row--error' : ''}>
                <td className="wl-ledger__date">{r.date}</td>
                <td className="wl-ledger__model">
                  {r.is_local && <span className="wl-badge wl-badge--local">L</span>}
                  {r.model_name}
                </td>
                <td>{fmtK(r.tokens_in)}</td>
                <td>{fmtK(r.tokens_out)}</td>
                <td className="wl-ledger__cost">
                  {r.is_local ? <span className="wl-ledger__free">FREE</span> : fmtUsd(r.more_ai_cost, 4)}
                </td>
                <td className="wl-ledger__equiv">{fmtUsd(r.platform_equiv_cost, 4)}</td>
                <td className="wl-ledger__savings">
                  {r.savings > 0 && <span className="wl-ledger__savings-val">+{fmtUsd(r.savings, 4)}</span>}
                </td>
                <td>
                  <span className={`wl-status wl-status--${r.status}`}>{r.status}</span>
                </td>
                <td className="wl-ledger__ms">{r.latency_ms.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {loading && <div className="wl-ledger__loading">{t('workledger.loading', 'Loading…')}</div>}
      {!loading && hasMore && rows.length > 0 && (
        <button className="wl-ledger__load-more" onClick={loadMore}>
          {t('workledger.loadMore', 'Load more runs')}
        </button>
      )}

      <div className="wl-ledger__footnote">
        Platform equivalent = same tokens × Claude Sonnet API rate ($3/$15 per 1M).
        Runs on local Ollama models always show $0 More AI cost.
      </div>
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function WorkLedgerPanel({ showDonate = true }: { showDonate?: boolean }) {
  const { t } = useTranslation();
  const [period, setPeriod]         = useState<Period>('all');
  const [summary, setSummary]       = useState<WorkLedgerSummary | null>(null);
  const [breakdown, setBreakdown]   = useState<SavingsVectorBreakdown | null>(null);
  const [proofOpen, setProofOpen]   = useState(false);
  const [loading, setLoading]       = useState(false);
  const [error, setError]           = useState<string | null>(null);

  const loadSummary = useCallback(async (p: Period) => {
    setLoading(true);
    setError(null);
    try {
      const [sum, bdwn] = await Promise.all([
        invoke<WorkLedgerSummary>('get_work_ledger_summary', { period: p }),
        invoke<SavingsVectorBreakdown>('get_savings_vector_breakdown'),
      ]);
      setSummary(sum);
      setBreakdown(bdwn);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadSummary(period); }, [period, loadSummary]);

  const PERIODS: { id: Period; label: string }[] = [
    { id: '7d',  label: t('workledger.period.7days',   '7 days') },
    { id: '30d', label: t('workledger.period.30days',  '30 days') },
    { id: 'all', label: t('workledger.period.allTime', 'All time') },
  ];

  const totalSaved    = breakdown?.total_saved_usd ?? summary?.roi_estimate_usd ?? 0;
  const totalSpent    = breakdown?.total_api_spent_usd ?? summary?.total_cost_usd_all_time ?? 0;
  const roiRatio      = breakdown?.roi_ratio ?? (totalSpent > 0 ? totalSaved / totalSpent : 0);

  return (
    <div className="wl">

      {/* ── Period selector ── */}
      <div className="wl__controls">
        <span className="wl__controls-label">{t('workledger.period.label', 'Period:')}</span>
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

      {loading && <div className="wl__loading">{t('workledger.loading', 'Loading…')}</div>}
      {error   && <div className="wl__error">⚠ {error}</div>}

      {summary && !loading && (
        <>
          {/* ── THREE-COLUMN HEADER (two-column when showDonate=false) ──── */}
          <div className={`wl__three-col${!showDonate ? ' wl__three-col--no-donate' : ''}`}>

            {/* ── LEFT: Run stats ── */}
            <div className="wl__col wl__col--runs">
              <div className="wl__col-title">{t('workledger.runStats', 'Run Stats')} — {summary.period_label}</div>
              <div className="wl__run-grid">
                <RunStat label={t('wl.stat.totalRuns',  'Total Runs')}  value={fmtK(summary.total_runs)} />
                <RunStat label={t('wl.stat.success',    'Success')}     value={fmtPct(summary.success_rate)} color="green" />
                <RunStat label={t('wl.stat.errors',     'Errors')}      value={String(summary.error_count)} color={summary.error_count > 0 ? 'red' : undefined} />
                <RunStat label={t('wl.stat.reworks',    'Reworks')}     value={String(summary.rework_count)} />
                <RunStat label={t('wl.stat.tokens',     'Tokens')}      value={fmtK(summary.total_tokens)} />
                <RunStat label={t('wl.stat.cacheHits',  'Cache Hits')}  value={fmtPct(summary.cache_hit_rate)} color="green" />
                <RunStat label={t('wl.stat.apiSpent',   'API Spent')}   value={fmtUsd(summary.api_cost_usd)} />
                <RunStat label={t('wl.stat.avgLatency', 'Avg Latency')} value={`${(summary.avg_latency_ms / 1000).toFixed(1)}s`} />
              </div>
            </div>

            {/* ── CENTER: Total Savings box ── */}
            <div className="wl__col wl__col--savings">
              <div className="wl__savings-box">
                <div className="wl__savings-box__eyebrow">{t('workledger.totalSavings', 'Total Savings')}</div>
                <div className="wl__savings-box__label">{t('savings.label', 'Total Savings')}</div>
                <div className="wl__savings-box__amount">{fmtUsd(totalSaved, 0)}</div>
                <div className="wl__savings-box__roi">
                  {totalSpent > 0
                    ? <>You spent {fmtUsd(totalSpent)} · <strong>{roiRatio.toFixed(0)}× return</strong></>
                    : t('wl.allTimeSavings', 'All-time savings estimate')}
                </div>
                <div className="wl__savings-box__basis">
                  {summary.roi_basis}
                </div>
                <button
                  className="wl__proof-btn"
                  onClick={() => setProofOpen(true)}
                >
                  {t('workledger.howCalc', 'How we calculated this →')}
                </button>
              </div>
            </div>

            {/* ── RIGHT: Donate (hidden when showDonate=false) ── */}
            {showDonate && <div className="wl__col wl__col--donate">
              <div className="wl__donate-box">
                <div className="wl__donate-box__headline">
                  More AI is free.<br />Savings are real.
                </div>
                <a
                  href="https://ko-fi.com/dougtrier"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wl__donate-btn"
                >
                  ☕ Support More AI
                </a>
                <div className="wl__donate-box__note">
                  No subscription. No markup. No telemetry.
                  Your data stays on your machine.
                </div>
                {summary.best_model_name && (
                  <div className="wl__donate-box__best">
                    <span className="wl__donate-box__best-label">Best model this period</span>
                    <span className="wl__donate-box__best-name">{summary.best_model_name}</span>
                    <span className="wl__donate-box__best-rate">{fmtPct(summary.best_model_acceptance_rate)} acceptance</span>
                  </div>
                )}
              </div>
            </div>}

          </div>{/* end three-col */}

          {/* ── Hours saved callout ── */}
          <div className="wl__hours-bar">
            <span className="wl__hours-bar__icon">⏱</span>
            <span className="wl__hours-bar__text">
              Estimated time saved this period:&nbsp;
              <strong>{fmtHours(summary.estimated_hours_saved)}</strong>
              &nbsp;({summary.success_sessions} conversations × 15 min avg)
            </span>
            {summary.cache_hits > 0 && (
              <span className="wl__hours-bar__cache">
                · Cache saved {fmtK(summary.cache_saved_tokens)} tokens
                ({fmtUsd(summary.cache_saved_usd)} equiv.)
              </span>
            )}
          </div>

          {/* ── Scrollable run ledger ── */}
          <RunLedger period={period} />

        </>
      )}

      {/* ── Proof modal ── */}
      {proofOpen && breakdown && (
        <ProofModal breakdown={breakdown} onClose={() => setProofOpen(false)} />
      )}
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function RunStat({ label, value, color }: { label: string; value: string; color?: 'green' | 'red' }) {
  return (
    <div className="wl__run-stat">
      <div className={`wl__run-stat__val${color ? ` wl__run-stat__val--${color}` : ''}`}>{value}</div>
      <div className="wl__run-stat__lbl">{label}</div>
    </div>
  );
}
