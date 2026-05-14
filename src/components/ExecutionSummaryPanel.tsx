// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ExecutionSummaryPanel.tsx — Session Execution Summary View (Task 6)
 * ====================================================================
 * Collapsible footer panel shown after stream:done events.
 * Sections: Timing | Tokens | Routing | Cache | Bottlenecks
 * "View Full Trace" link navigates to Run Intel → Execution Traces tab.
 *
 * -- TAURI COMMANDS CONSUMED --
 *   get_session_execution_summary  — load aggregated session metrics
 */

import { useState, useCallback, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './ExecutionSummaryPanel.css';
import { useTranslation } from '../i18n';

interface ModelUsageSummary {
  model_id: string;
  display_name: string;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  status: string;
  cache_hit: boolean;
}

export interface ExecutionSummary {
  session_id: string;
  total_latency_ms: number;
  tokens_in_total: number;
  tokens_out_total: number;
  tokens_saved_compression: number;
  models_used: ModelUsageSummary[];
  routing_mode: string;
  routing_reasoning: string | null;
  cache_hits: number;
  bottleneck_model_id: string | null;
  confidence_avg: number;
  swarm_branch_count: number;
  pipeline_step_count: number;
}

interface ExecutionSummaryPanelProps {
  sessionId?: string;
  /** Auto-load when sessionId changes (set true after stream:done) */
  autoLoad?: boolean;
  /** Called when "View Full Trace" is clicked */
  onViewTrace?: (sessionId: string) => void;
  /** Show per-session Clean Mode delta if clean mode is active */
  cleanModeActive?: boolean;
}

export default function ExecutionSummaryPanel({
  sessionId,
  autoLoad = false,
  onViewTrace,
  cleanModeActive = false,
}: ExecutionSummaryPanelProps) {
  const { t } = useTranslation();
  const [summary, setSummary] = useState<ExecutionSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  const load = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<ExecutionSummary>('get_session_execution_summary', { sessionId });
      setSummary(result);
      setCollapsed(false);
    } catch (e: any) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  // Auto-load when autoLoad flag is set and sessionId changes
  useEffect(() => {
    if (autoLoad && sessionId) {
      load();
    }
  }, [autoLoad, sessionId, load]);

  if (!sessionId) return null;

  const totalTokens = summary ? summary.tokens_in_total + summary.tokens_out_total : 0;
  const cacheHitRate = summary && summary.models_used.length > 0
    ? Math.round((summary.cache_hits / summary.models_used.length) * 100)
    : 0;

  return (
    <div className={`esp-root ${collapsed ? 'esp-collapsed' : ''}`}>
      {/* Header */}
      <div className="esp-header">
        <button
          className="esp-collapse-btn"
          onClick={() => setCollapsed(v => !v)}
          title={collapsed ? t('exsum.expand_summary', 'Expand summary') : t('exsum.collapse_summary', 'Collapse summary')}
        >
          {collapsed ? '▶' : '▼'}
        </button>
        <span className="esp-title">{t('exsum.title', 'Execution Summary')}</span>
        {cleanModeActive && <span className="esp-clean-badge">✦ {t('exsum.clean_mode', 'Clean Mode')}</span>}
        {!loading && !summary && (
          <button className="esp-btn" onClick={load} disabled={loading}>
            {t('exsum.load', 'Load')}
          </button>
        )}
        {loading && <span className="esp-loading">{t('exsum.loading', 'Loading…')}</span>}
      </div>

      {error && <div className="esp-error">{error}</div>}

      {!collapsed && summary && (
        <div className="esp-body">

          {/* ── Timing ── */}
          <div className="esp-section">
            <div className="esp-section-title">{t('exsum.timing', 'Timing')}</div>
            <div className="esp-row">
              <span className="esp-label">{t('exsum.total_latency', 'Total latency')}</span>
              <span className="esp-value">{(summary.total_latency_ms / 1000).toFixed(2)}s</span>
            </div>
            {summary.pipeline_step_count > 0 && (
              <div className="esp-row">
                <span className="esp-label">{t('exsum.pipeline_steps', 'Pipeline steps')}</span>
                <span className="esp-value">{summary.pipeline_step_count}</span>
              </div>
            )}
            {summary.swarm_branch_count > 0 && (
              <div className="esp-row">
                <span className="esp-label">{t('exsum.swarm_branches', 'Swarm branches')}</span>
                <span className="esp-value">{summary.swarm_branch_count}</span>
              </div>
            )}
          </div>

          {/* ── Tokens ── */}
          <div className="esp-section">
            <div className="esp-section-title">{t('exsum.tokens', 'Tokens')}</div>
            <div className="esp-row">
              <span className="esp-label">{t('exsum.total', 'Total')}</span>
              <span className="esp-value">{totalTokens.toLocaleString()}</span>
            </div>
            <div className="esp-row">
              <span className="esp-label">{t('exsum.in_out', 'In / Out')}</span>
              <span className="esp-value">
                {summary.tokens_in_total.toLocaleString()} / {summary.tokens_out_total.toLocaleString()}
              </span>
            </div>
            {summary.tokens_saved_compression > 0 && (
              <div className="esp-row esp-row--positive">
                <span className="esp-label">{t('exsum.saved_compression', 'Saved (compression)')}</span>
                <span className="esp-value">-{summary.tokens_saved_compression.toLocaleString()}</span>
              </div>
            )}
          </div>

          {/* ── Routing ── */}
          <div className="esp-section">
            <div className="esp-section-title">{t('exsum.routing', 'Routing')}</div>
            <div className="esp-row">
              <span className="esp-label">{t('exsum.mode', 'Mode')}</span>
              <span className="esp-value esp-mode-badge">{summary.routing_mode}</span>
            </div>
            {summary.routing_mode === 'learned' && summary.routing_reasoning && (
              <div className="esp-row esp-row--positive">
                <span className="esp-label">{t('exsum.learned_settings', 'Learned Settings')}</span>
                <span className="esp-value" style={{ fontSize: '0.75rem', textAlign: 'right' }}>
                  {summary.routing_reasoning}
                </span>
              </div>
            )}
            <div className="esp-row">
              <span className="esp-label">{t('exsum.models_used', 'Models used')}</span>
              <span className="esp-value">{summary.models_used.length}</span>
            </div>
            <div className="esp-row">
              <span className="esp-label">{t('exsum.avg_confidence', 'Avg confidence')}</span>
              <span
                className="esp-value"
                style={{ color: summary.confidence_avg >= 0.7 ? 'var(--color-success)' : 'var(--color-warning)' }}
              >
                {(summary.confidence_avg * 100).toFixed(0)}%
              </span>
            </div>
          </div>

          {/* ── Cache ── */}
          <div className="esp-section">
            <div className="esp-section-title">{t('exsum.cache', 'Cache')}</div>
            <div className="esp-row">
              <span className="esp-label">{t('exsum.cache_hits', 'Cache hits')}</span>
              <span className="esp-value">{summary.cache_hits}</span>
            </div>
            <div className="esp-row">
              <span className="esp-label">{t('exsum.hit_rate', 'Hit rate')}</span>
              <span className="esp-value">{cacheHitRate}%</span>
            </div>
          </div>

          {/* ── Bottlenecks ── */}
          <div className="esp-section">
            <div className="esp-section-title">{t('exsum.bottlenecks', 'Bottlenecks')}</div>
            {summary.bottleneck_model_id ? (
              <div className="esp-row esp-row--warn">
                <span className="esp-label">{t('exsum.slowest_model', 'Slowest model')}</span>
                <span className="esp-value">{summary.bottleneck_model_id}</span>
              </div>
            ) : (
              <div className="esp-row">
                <span className="esp-label">{t('exsum.no_bottlenecks', 'No bottlenecks detected')}</span>
              </div>
            )}
            {summary.models_used.filter(m => m.status === 'error').length > 0 && (
              <div className="esp-row esp-row--warn">
                <span className="esp-label">{t('exsum.failed_models', 'Failed models')}</span>
                <span className="esp-value">
                  {summary.models_used.filter(m => m.status === 'error').map(m => m.model_id).join(', ')}
                </span>
              </div>
            )}
          </div>

          {/* ── Per-Model ── */}
          {summary.models_used.length > 0 && (
            <div className="esp-section esp-section--models">
              <div className="esp-section-title">{t('exsum.per_model', 'Per Model')}</div>
              {summary.models_used.map(m => (
                <div key={m.model_id} className="esp-model-row">
                  <span className="esp-model-name">{m.display_name || m.model_id}</span>
                  <span className="esp-stat">{m.latency_ms}ms</span>
                  <span className="esp-stat">{(m.tokens_in + m.tokens_out).toLocaleString()} tok</span>
                  <span className={`esp-status esp-status--${m.status}`}>{m.status}</span>
                  {m.cache_hit && <span className="esp-cache-hit" title={t('exsum.cache_hit_title', 'Cache hit')}>⚡ {t('exsum.cached', 'cached')}</span>}
                </div>
              ))}
            </div>
          )}

          {/* ── Footer ── */}
          <div className="esp-footer">
            {onViewTrace && (
              <button
                className="esp-trace-link"
                onClick={() => onViewTrace(summary.session_id)}
                title={t('exsum.view_trace_title', 'Open Run Intel → Execution Traces for this session')}
              >
                {t('exsum.view_full_trace', 'View Full Trace →')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

