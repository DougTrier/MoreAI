// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import './SimulationReportModal.css';
import { useTranslation } from '../i18n';

// -- Types ----------------------------------------------------------------------

export interface SimIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  step_id?: string;
}

export interface StepSimResult {
  step_id: string;
  status: 'ok' | 'warning' | 'blocked';
  issues: SimIssue[];
  estimated_cost_usd: number;
  estimated_time_s: number;
}

export interface PatternMatch {
  pattern_id: string;
  pattern_type: string;
  observation: string;
  recommended_action: string;
  confidence: number;
  source: string;
}

export interface SimulationReport {
  plan_hash: string;
  risk_level: 'low' | 'medium' | 'high';
  can_proceed: boolean;
  blocking_issues: SimIssue[];
  warnings: SimIssue[];
  step_results: StepSimResult[];
  cost_estimate_usd: number;
  time_estimate_s: number;
  pattern_matches: PatternMatch[];
}

interface Props {
  report: SimulationReport;
  onProceed: () => void;
  onCancel: () => void;
  planName?: string;
}

// -- Sub-components -------------------------------------------------------------

function RiskBadge({ level }: { level: string }) {
  const { t } = useTranslation();
  const colors: Record<string, string> = {
    low: '#22c55e', medium: '#f59e0b', high: '#ef4444',
  };
  const labels: Record<string, string> = {
    low: t('simrep.risk_low', 'Low Risk'),
    medium: t('simrep.risk_medium', 'Medium Risk'),
    high: t('simrep.risk_high', 'High Risk'),
  };
  return (
    <span className="sim-risk-badge" style={{ background: colors[level] ?? '#6b7280' }}>
      {labels[level] ?? level}
    </span>
  );
}

function SeverityIcon({ severity }: { severity: string }) {
  if (severity === 'error') return <span className="sim-sev-icon error">?</span>;
  if (severity === 'warning') return <span className="sim-sev-icon warning">?</span>;
  return <span className="sim-sev-icon info">?</span>;
}

function IssueList({ issues, title }: { issues: SimIssue[]; title: string }) {
  if (issues.length === 0) return null;
  return (
    <div className="sim-issue-list">
      <div className="sim-issue-list-title">{title}</div>
      {issues.map((issue, i) => (
        <div key={i} className={`sim-issue-row sim-issue-${issue.severity}`}>
          <SeverityIcon severity={issue.severity} />
          <div className="sim-issue-body">
            <span className="sim-issue-code">{issue.code}</span>
            {issue.step_id && <span className="sim-issue-step">[{issue.step_id}]</span>}
            <span className="sim-issue-msg">{issue.message}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function StepRow({ step }: { step: StepSimResult }) {
  const statusColors = { ok: '#22c55e', warning: '#f59e0b', blocked: '#ef4444' };
  return (
    <div className={`sim-step-row sim-step-${step.status}`}>
      <div className="sim-step-header">
        <span className="sim-step-dot" style={{ background: statusColors[step.status] ?? '#6b7280' }} />
        <span className="sim-step-id">{step.step_id}</span>
        <span className="sim-step-cost">${step.estimated_cost_usd.toFixed(4)}</span>
        <span className="sim-step-time">{step.estimated_time_s.toFixed(1)}s</span>
      </div>
      {step.issues.length > 0 && (
        <div className="sim-step-issues">
          {step.issues.map((issue, i) => (
            <div key={i} className={`sim-step-issue sim-issue-${issue.severity}`}>
              <SeverityIcon severity={issue.severity} />
              <span>{issue.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ConfidenceBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const color = pct >= 80 ? '#22c55e' : pct >= 50 ? '#f59e0b' : '#ef4444';
  return (
    <div className="sim-conf-bar-wrap">
      <div className="sim-conf-bar" style={{ width: `${pct}%`, background: color }} />
      <span className="sim-conf-label">{pct}%</span>
    </div>
  );
}

function PatternList({ patterns }: { patterns: PatternMatch[] }) {
  const { t } = useTranslation();
  if (patterns.length === 0) return null;
  return (
    <div className="sim-pattern-list">
      <div className="sim-section-title">{t('simrep.pattern_advisories', 'Pattern Advisories')}</div>
      {patterns.map(p => (
        <div key={p.pattern_id} className="sim-pattern-row">
          <div className="sim-pattern-header">
            <span className="sim-pattern-type">{p.pattern_type}</span>
            {p.source === 'user_confirmed' && <span className="sim-pattern-confirmed">{t('simrep.confirmed', 'confirmed')}</span>}
            <ConfidenceBar value={p.confidence} />
          </div>
          <div className="sim-pattern-obs">{p.observation}</div>
          <div className="sim-pattern-action">? {p.recommended_action}</div>
        </div>
      ))}
    </div>
  );
}

// -- Main Modal -----------------------------------------------------------------

export default function SimulationReportModal({ report, onProceed, onCancel, planName }: Props) {
  const { t } = useTranslation();
  const formatTime = (s: number) => {
    if (s < 60) return `${s.toFixed(0)}s`;
    return `${(s / 60).toFixed(1)}m`;
  };

  return (
    <div className="sim-overlay" onClick={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="sim-modal">
        <div className="sim-modal-header">
          <div className="sim-modal-title-row">
            <h2 className="sim-modal-title">{t('simrep.title', 'Pre-Execution Simulation')}</h2>
            <RiskBadge level={report.risk_level} />
          </div>
          {planName && <div className="sim-plan-name">{planName}</div>}
          <div className="sim-hash">{t('simrep.plan_hash', 'Plan hash:')} {report.plan_hash.slice(0, 16)}…</div>
        </div>

        <div className="sim-summary-row">
          <div className="sim-summary-card">
            <div className="sim-summary-value">${report.cost_estimate_usd.toFixed(4)}</div>
            <div className="sim-summary-label">{t('simrep.est_cost', 'Est. Cost')}</div>
          </div>
          <div className="sim-summary-card">
            <div className="sim-summary-value">{formatTime(report.time_estimate_s)}</div>
            <div className="sim-summary-label">{t('simrep.est_time', 'Est. Time')}</div>
          </div>
          <div className="sim-summary-card">
            <div className="sim-summary-value">{report.step_results.length}</div>
            <div className="sim-summary-label">{t('simrep.steps', 'Steps')}</div>
          </div>
          <div className="sim-summary-card">
            <div className="sim-summary-value">{report.blocking_issues.length}</div>
            <div className="sim-summary-label">{t('simrep.blockers', 'Blockers')}</div>
          </div>
        </div>

        <div className="sim-body">
          <IssueList issues={report.blocking_issues} title={t('simrep.blocking_issues', 'Blocking Issues')} />
          <IssueList issues={report.warnings} title={t('simrep.warnings', 'Warnings')} />
          <PatternList patterns={report.pattern_matches} />

          {report.step_results.length > 0 && (
            <div className="sim-steps-section">
              <div className="sim-section-title">{t('simrep.step_analysis', 'Step Analysis')}</div>
              {report.step_results.map(s => <StepRow key={s.step_id} step={s} />)}
            </div>
          )}
        </div>

        <div className="sim-footer">
          <button className="sim-btn-cancel" onClick={onCancel}>
            {t('simrep.cancel', 'Cancel')}
          </button>
          <button
            className="sim-btn-proceed"
            onClick={onProceed}
            disabled={!report.can_proceed}
            title={!report.can_proceed ? t('simrep.blocked_title', 'Blocking issues must be resolved before proceeding.') : ''}
          >
            {report.can_proceed ? t('simrep.approve_run', 'Approve & Run') : t('simrep.blocked', 'Blocked — Cannot Proceed')}
          </button>
        </div>
      </div>
    </div>
  );
}
