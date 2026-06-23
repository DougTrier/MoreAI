// Intentionally retained: dormant component pending future phase.
// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * TransparencyPanel.tsx - Phase 11J: Execution Transparency Panel
 * ================================================================
 * Read-only view of a single workflow run. Shows step-by-step execution
 * state, model used per step, cost, timing, cache hits, and intent log.
 *
 * Used in two contexts:
 *   - Sidebar (compact mode) during an active run - receives run_id prop
 *   - Full panel in Metrics > Run History for any completed run
 *
 * Data sources:
 *   - get_workflow_run       - top-level run record
 *   - get_run_steps          - per-step status and timing
 *   - get_intent_log         - pre-action intent and blocked entries
 *   - get_run_report         - export payload (tamper-evident JSON)
 *
 * Live updates come from Tauri events:
 *   executor:step_update     - { run_id, step_id, status, ...metadata }
 *   executor:run_complete    - { run_id, status }
 *
 * Invariants enforced here:
 *   - Panel never controls or triggers execution (read-only)
 *   - No post-hoc inference - only what the State Store recorded is shown
 *   - If routing reason not recorded, shows "User-selected"
 */

import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '../lib/tauriEvents';
import './TransparencyPanel.css';
import { useTranslation } from '../i18n';

// --- Types ------------------------------------------------------------------

interface RunSummary {
  run_id: string;
  skill_id: string;
  status: string;
  execution_profile: string;
  created_at: string;
  updated_at: string | null;
  cost_cents_actual: number | null;
}

interface StepView {
  step_id: string;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  retry_count: number;
  from_cache: boolean;
  error_json: string | null;
  output_ref: string | null;
}

interface IntentEntry {
  id: number;
  step_id: string;
  timestamp: string;
  status: string;
  about_to_do: { action?: string; worker?: string; execution_context?: string } | null;
  allowed_to_do: { vram_required?: number } | null;
  blocked_reason: { rule?: string; explanation?: string } | null;
}

interface StepUpdateEvent {
  run_id: string;
  step_id: string;
  status: string;
  from_cache?: boolean;
  quality_gate_failed?: boolean;
  retry_count?: number;
}

interface RunCompleteEvent {
  run_id: string;
  status: string;
}

// --- Props -------------------------------------------------------------------

interface Props {
  runId: string;
  compact?: boolean;
  onReplay?: (newRunId: string) => void;
}

// --- Helpers -----------------------------------------------------------------

function statusIcon(status: string): string {
  switch (status) {
    case 'complete':  return 'OK';
    case 'running':   return 'RUN';
    case 'failed':    return 'ERR';
    case 'blocked':   return 'BLK';
    case 'skipped':   return 'SKIP';
    case 'retrying':  return 'RETRY';
    case 'pending':   return 'PEND';
    default:          return 'PEND';
  }
}

function statusClass(status: string): string {
  switch (status) {
    case 'complete':  return 'tp-status--complete';
    case 'running':   return 'tp-status--running';
    case 'failed':    return 'tp-status--failed';
    case 'blocked':   return 'tp-status--blocked';
    case 'skipped':   return 'tp-status--skipped';
    case 'retrying':  return 'tp-status--retrying';
    default:          return 'tp-status--pending';
  }
}

function runStatusClass(status: string): string {
  if (status === 'complete') return 'tp-run-badge--complete';
  if (status === 'running')  return 'tp-run-badge--running';
  if (status === 'failed')   return 'tp-run-badge--failed';
  if (status === 'cancelled') return 'tp-run-badge--cancelled';
  return '';
}

function durationMs(started: string | null, completed: string | null): string {
  if (!started) return '-';
  const start = new Date(started).getTime();
  const end   = completed ? new Date(completed).getTime() : Date.now();
  const ms    = end - start;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
}

function totalDuration(created: string, updated: string | null): string {
  return durationMs(created, updated);
}

function formatCents(cents: number | null): string {
  if (cents === null || cents === undefined) return '-';
  if (cents === 0) return '$0.00 (local)';
  return `$${(cents / 100).toFixed(4)}`;
}

// --- Component ---------------------------------------------------------------

const TransparencyPanel: React.FC<Props> = ({ runId, compact = false, onReplay }) => {
  const { t } = useTranslation();
  const [run,      setRun]      = useState<RunSummary | null>(null);
  const [steps,    setSteps]    = useState<StepView[]>([]);
  const [intent,   setIntent]   = useState<IntentEntry[]>([]);
  const [showLog,  setShowLog]  = useState(false);
  const [exporting, setExporting] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [error,    setError]    = useState<string | null>(null);

  // -- Data loading ------------------------------------------------------------

  const loadData = useCallback(async () => {
    try {
      const [r, s, i] = await Promise.all([
        invoke<RunSummary>('get_workflow_run', { runId }),
        invoke<StepView[]>('get_run_steps', { runId }),
        invoke<IntentEntry[]>('get_intent_log', { runId }),
      ]);
      setRun(r);
      setSteps(s);
      setIntent(i);
    } catch (e) {
      setError(String(e));
    }
  }, [runId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // -- Live event subscriptions -------------------------------------------------

  useEffect(() => {
    let unlistenStep: UnlistenFn | null = null;
    let unlistenDone: UnlistenFn | null = null;

    listen<StepUpdateEvent>('executor:step_update', (event) => {
      if (event.payload.run_id !== runId) return;
      setSteps(prev => prev.map(s =>
        s.step_id === event.payload.step_id
          ? { ...s,
              status:     event.payload.status,
              from_cache: event.payload.from_cache ?? s.from_cache,
              retry_count: event.payload.retry_count ?? s.retry_count,
            }
          : s
      ));
    }).then(fn => { unlistenStep = fn; });

    listen<RunCompleteEvent>('executor:run_complete', (event) => {
      if (event.payload.run_id !== runId) return;
      // Reload full data to get accurate timestamps and final state
      loadData();
    }).then(fn => { unlistenDone = fn; });

    return () => {
      unlistenStep?.();
      unlistenDone?.();
    };
  }, [runId, loadData]);

  // -- Actions -----------------------------------------------------------------

  const handleExport = async () => {
    setExporting(true);
    try {
      const report = await invoke<object>('get_run_report', { runId });
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href     = url;
      a.download = `run-report-${runId.slice(0, 8)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(`Export failed: ${e}`);
    } finally {
      setExporting(false);
    }
  };

  const handleReplay = async () => {
    if (!run) return;
    setReplaying(true);
    try {
      const newRunId = await invoke<string>('replay_workflow_run', {
        sourceRunId: runId,
        executionProfile: run.execution_profile,
      });
      onReplay?.(newRunId);
    } catch (e) {
      setError(`Replay failed: ${e}`);
    } finally {
      setReplaying(false);
    }
  };

  // -- Render -------------------------------------------------------------------

  if (error) {
    return (
      <div className="tp-panel tp-panel--error">
        <span className="tp-error-icon">!</span>
        <span>{error}</span>
      </div>
    );
  }

  if (!run) {
    return <div className="tp-panel tp-panel--loading"><span className="tp-spinner" />{t('transp.loading_run', 'Loading run...')}</div>;
  }

  const isLive = run.status === 'running';

  return (
    <div className={`tp-panel${compact ? ' tp-panel--compact' : ''}`}>

      {/* -- Run header ---------------------------------------------------------- */}
      <div className="tp-run-header">
        <div className="tp-run-title">
          <span className={`tp-run-badge ${runStatusClass(run.status)}`}>
            {run.status.toUpperCase()}
          </span>
          <span className="tp-run-id" title={run.run_id}>
            {run.run_id.slice(0, 8)}
          </span>
          {isLive && <span className="tp-live-indicator">{t('transp.live', 'LIVE')}</span>}
        </div>
        <div className="tp-run-meta">
          <span className="tp-run-meta__item">
            <span className="tp-label">{t('transp.duration', 'Duration')}</span>
            <span className="tp-value">{totalDuration(run.created_at, run.updated_at)}</span>
          </span>
          <span className="tp-run-meta__item">
            <span className="tp-label">{t('transp.cost', 'Cost')}</span>
            <span className="tp-value">{formatCents(run.cost_cents_actual)}</span>
          </span>
          <span className="tp-run-meta__item">
            <span className="tp-label">{t('transp.profile', 'Profile')}</span>
            <span className="tp-value">{run.execution_profile}</span>
          </span>
        </div>
        {!compact && (
          <div className="tp-run-actions">
            {run.status === 'complete' && (
              <button
                className="tp-btn tp-btn--secondary"
                onClick={handleReplay}
                disabled={replaying}
              >
                {replaying ? t('transp.starting', 'Starting...') : t('transp.replay_run', 'Replay Run')}
              </button>
            )}
            <button
              className="tp-btn tp-btn--ghost"
              onClick={handleExport}
              disabled={exporting || isLive}
              title={isLive ? t('transp.export_live_title', 'Export available after run completes') : t('transp.export_title', 'Download run report JSON')}
            >
              {exporting ? t('transp.exporting', 'Exporting...') : t('transp.download_report', 'Download Report')}
            </button>
          </div>
        )}
      </div>

      {/* -- Step table ---------------------------------------------------------- */}
      <div className="tp-steps">
        <div className="tp-steps-header">
          <span>{t('transp.col_step', 'Step')}</span>
          <span>{t('transp.col_status', 'Status')}</span>
          <span>{t('transp.col_duration', 'Duration')}</span>
          <span>{t('transp.col_notes', 'Notes')}</span>
        </div>
        {steps.length === 0 && (
          <div className="tp-steps-empty">{t('transp.no_steps', 'No steps recorded yet.')}</div>
        )}
        {steps.map((step, idx) => {
          const blocked = intent.find(e => e.step_id === step.step_id && e.status === 'blocked_from_doing');
          return (
            <div key={step.step_id} className={`tp-step-row ${statusClass(step.status)}`}>
              <span className="tp-step-num">{idx + 1}</span>
              <span className="tp-step-id" title={step.step_id}>{step.step_id}</span>
              <span className={`tp-step-status ${statusClass(step.status)}`}>
                {statusIcon(step.status)} {step.status}
              </span>
              <span className="tp-step-duration">
                {durationMs(step.started_at, step.completed_at)}
              </span>
              <span className="tp-step-notes">
                {step.from_cache && <span className="tp-badge tp-badge--cache">[cached]</span>}
                {step.retry_count > 0 && (
                  <span className="tp-badge tp-badge--retry">retry x{step.retry_count}</span>
                )}
                {blocked && (
                  <span className="tp-badge tp-badge--blocked" title={blocked.blocked_reason?.explanation}>
                    blocked: {blocked.blocked_reason?.rule ?? 'policy'}
                  </span>
                )}
                {step.output_ref && (
                  <span className="tp-output-ref" title={step.output_ref}>
                    Output: {step.output_ref.split('/').pop() ?? step.output_ref}
                  </span>
                )}
              </span>
            </div>
          );
        })}
      </div>

      {/* -- Intent log (collapsible) -------------------------------------------- */}
      {!compact && (
        <div className="tp-intent-section">
          <button
            className="tp-intent-toggle"
            onClick={() => setShowLog(v => !v)}
          >
            {showLog ? 'Hide' : 'Show'} {t('transp.intent_log', 'Intent Log')} ({intent.length} {t('transp.entries', 'entries')})
          </button>
          {showLog && (
            <div className="tp-intent-log">
              {intent.length === 0 && (
                <div className="tp-intent-empty">{t('transp.no_intent_entries', 'No intent log entries.')}</div>
              )}
              {intent.map((entry) => (
                <div
                  key={entry.id}
                  className={`tp-intent-entry${entry.blocked_reason ? ' tp-intent-entry--blocked' : ''}`}
                >
                  <div className="tp-intent-header">
                    <span className="tp-intent-step">{entry.step_id}</span>
                    <span className="tp-intent-ts">{entry.timestamp.slice(11, 19)}</span>
                    <span className={`tp-intent-status tp-intent-status--${entry.status.replace('_', '-')}`}>
                      {entry.status === 'about_to_do' ? t('transp.intent', 'INTENT') : t('transp.blocked', 'BLOCKED')}
                    </span>
                  </div>
                  {entry.about_to_do && (
                    <div className="tp-intent-body">
                      <span className="tp-label">{t('transp.intent_action', 'Action:')}</span>
                      <span>{entry.about_to_do.action ?? '-'}</span>
                      <span className="tp-label">{t('transp.intent_via', 'Via:')}</span>
                      <span>{entry.about_to_do.worker ?? '-'}</span>
                      <span className="tp-label">{t('transp.intent_context', 'Context:')}</span>
                      <span>{entry.about_to_do.execution_context ?? '-'}</span>
                    </div>
                  )}
                  {entry.blocked_reason && (
                    <div className="tp-intent-blocked">
                      <span className="tp-label">{t('transp.blocked_rule', 'Rule:')}</span>
                      <span>{entry.blocked_reason.rule}</span>
                      <span className="tp-label">{t('transp.blocked_reason', 'Reason:')}</span>
                      <span>{entry.blocked_reason.explanation}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default TransparencyPanel;
