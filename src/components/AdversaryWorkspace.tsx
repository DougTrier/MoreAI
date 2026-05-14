// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './AdversaryWorkspace.css';
import { useTranslation } from '../i18n';

// ── Types ──────────────────────────────────────────────────────────────────────

interface Finding {
  category: string;
  severity: 'error' | 'warning' | 'info';
  rule_id: string;
  message: string;
  evidence: string;
  line_hint?: number;
}

interface SecurityReport {
  content_hash: string;
  content_type: string;
  verdict: 'pass' | 'hold' | 'reject';
  blocking_count: number;
  warning_count: number;
  deterministic_findings: Finding[];
  llm_findings?: Finding[];
  timestamp: string;
}

interface ReportRow {
  id: string;
  session_id: string | null;
  content_type: string;
  verdict: string;
  blocking_count: number;
  warning_count: number;
  created_at: string;
}

const VERDICT_COLORS = { pass: '#22c55e', hold: '#f59e0b', reject: '#ef4444' };
const VERDICT_LABELS = { pass: 'PASS', hold: 'HOLD — Review Required', reject: 'REJECT — Critical Finding' };
const CATEGORY_LABELS: Record<string, string> = {
  injection: 'Prompt Injection', cve_class: 'CVE Class', policy: 'Policy',
  dependency: 'Dependency Risk', logic_drift: 'Logic Drift', credential_exposure: 'Credential Exposure',
};
const SEVERITY_COLORS = { error: '#ef4444', warning: '#f59e0b', info: '#6366f1' };
const CONTENT_TYPES = ['code', 'plan', 'query', 'config', 'text'];

// ── Sub-components ─────────────────────────────────────────────────────────────

function VerdictBadge({ verdict }: { verdict: string }) {
  const color = VERDICT_COLORS[verdict as keyof typeof VERDICT_COLORS] ?? '#6b7280';
  return (
    <div className="adv-verdict-badge" style={{ borderColor: color, color }}>
      <span className="adv-verdict-dot" style={{ background: color }} />
      {VERDICT_LABELS[verdict as keyof typeof VERDICT_LABELS] ?? verdict.toUpperCase()}
    </div>
  );
}

function FindingCard({ f }: { f: Finding }) {
  const color = SEVERITY_COLORS[f.severity as keyof typeof SEVERITY_COLORS] ?? '#888';
  return (
    <div className={`adv-finding adv-finding-${f.severity}`}>
      <div className="adv-finding-header">
        <span className="adv-finding-rule" style={{ color }}>{f.rule_id}</span>
        <span className="adv-finding-cat">{CATEGORY_LABELS[f.category] ?? f.category}</span>
        {f.line_hint && <span className="adv-finding-line">line {f.line_hint}</span>}
      </div>
      <div className="adv-finding-msg">{f.message}</div>
      {f.evidence && <div className="adv-finding-evidence">{f.evidence}</div>}
    </div>
  );
}

function ReportSummary({ report }: { report: SecurityReport }) {
  const { t } = useTranslation();
  const all = [...report.deterministic_findings, ...(report.llm_findings ?? [])];
  const byCategory: Record<string, Finding[]> = {};
  all.forEach(f => {
    (byCategory[f.category] = byCategory[f.category] ?? []).push(f);
  });

  return (
    <div className="adv-report">
      <div className="adv-report-top">
        <VerdictBadge verdict={report.verdict} />
        <div className="adv-report-stats">
          <span className="adv-stat adv-stat-error">{report.blocking_count} {t('adv.blocking', 'blocking')}</span>
          <span className="adv-stat adv-stat-warning">{report.warning_count} {t('adv.warnings', 'warnings')}</span>
          <span className="adv-stat">{all.filter(f => f.severity === 'info').length} {t('adv.info', 'info')}</span>
        </div>
        <div className="adv-report-meta">
          <span>{report.content_type}</span>
          <span>{report.content_hash.slice(0, 12)}…</span>
          <span>{new Date(report.timestamp).toLocaleTimeString()}</span>
        </div>
      </div>

      {all.length === 0 ? (
        <div className="adv-no-findings">{t('adv.noIssues', 'No issues detected by the deterministic layer.')}</div>
      ) : (
        <div className="adv-findings-list">
          {Object.entries(byCategory).map(([cat, findings]) => (
            <div key={cat} className="adv-findings-group">
              <div className="adv-findings-group-title">
                {CATEGORY_LABELS[cat] ?? cat}
                <span className="adv-findings-count">{findings.length}</span>
              </div>
              {findings.map((f, i) => <FindingCard key={i} f={f} />)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────────

export default function AdversaryWorkspace() {
  const { t } = useTranslation();
  const [content, setContent]   = useState('');
  const [contentType, setContentType] = useState('code');
  const [report, setReport]     = useState<SecurityReport | null>(null);
  const [history, setHistory]   = useState<ReportRow[]>([]);
  const [tab, setTab]           = useState<'scan' | 'history'>('scan');
  const [scanning, setScanning] = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const [saved, setSaved]       = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const rows = await invoke<ReportRow[]>('list_security_reports', { limit: 30 });
      setHistory(rows);
    } catch {}
  }, []);

  const runScan = async () => {
    if (!content.trim()) { setError('Paste content to scan.'); return; }
    setScanning(true); setError(null); setReport(null); setSaved(false);
    try {
      const r = await invoke<SecurityReport>('run_adversary_check', {
        content,
        contentType,
      });
      setReport(r);
    } catch (e: any) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  };

  const saveReport = async () => {
    if (!report) return;
    try {
      await invoke('save_security_report', { sessionId: null, report });
      setSaved(true);
      await loadHistory();
      setTimeout(() => setSaved(false), 2500);
    } catch (e: any) {
      setError(String(e));
    }
  };

  const viewHistoryReport = async (id: string) => {
    try {
      const r = await invoke<SecurityReport>('get_security_report', { reportId: id });
      setReport(r); setTab('scan');
    } catch {}
  };

  const handleTabChange = (t: 'scan' | 'history') => {
    setTab(t);
    if (t === 'history') loadHistory();
  };

  return (
    <div className="adv-workspace">
      <div className="adv-header">
        <div>
          <h2>{t('adv.title', 'Adversarial Security Swarm')}</h2>
          <p className="adv-subtitle">
            {t('adv.subtitle', 'Deterministic red-team layer — detects prompt injection, CVE class patterns, credential exposure, and dependency risk before any output is executed. Zero LLM calls.')}
          </p>
        </div>
      </div>

      <div className="adv-tabs">
        {(['scan', 'history'] as const).map(tabId => (
          <button key={tabId} className={`adv-tab ${tab === tabId ? 'active' : ''}`}
            onClick={() => handleTabChange(tabId)}>
            {tabId === 'scan' ? t('adv.tabScan', 'Scan') : t('adv.tabHistory', 'Report History')}
          </button>
        ))}
      </div>

      {tab === 'scan' && (
        <div className="adv-scan-panel">
          <div className="adv-input-bar">
            <div className="adv-type-selector">
              {CONTENT_TYPES.map(ct => (
                <button key={ct}
                  className={`adv-type-btn ${contentType === ct ? 'active' : ''}`}
                  onClick={() => setContentType(ct)}>
                  {ct}
                </button>
              ))}
            </div>
            <button className="adv-scan-btn" onClick={runScan} disabled={scanning || !content.trim()}>
              {scanning ? t('adv.scanning', 'Scanning…') : t('adv.runCheck', 'Run Adversary Check')}
            </button>
          </div>

          <textarea
            className="adv-input"
            value={content}
            onChange={e => setContent(e.target.value)}
            placeholder={`${t('adv.pastePrefix', 'Paste')} ${contentType} ${t('adv.pasteSuffix', 'output here for adversary analysis…')}`}
            spellCheck={false}
          />

          {error && <div className="adv-error">{error}</div>}

          {report && (
            <div className="adv-result">
              <ReportSummary report={report} />
              {!saved && (
                <button className="adv-save-btn" onClick={saveReport}>
                  {t('adv.saveToAuditLog', 'Save to Audit Log')}
                </button>
              )}
              {saved && <span className="adv-saved">{t('adv.saved', 'Saved ✓')}</span>}
            </div>
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="adv-history-panel">
          {history.length === 0 ? (
            <p className="adv-empty">{t('adv.noReports', 'No security reports saved yet.')}</p>
          ) : (
            <div className="adv-history-table">
              <div className="adv-history-header">
                <span>{t('adv.colTime', 'Time')}</span>
                <span>{t('adv.colType', 'Type')}</span>
                <span>{t('adv.colVerdict', 'Verdict')}</span>
                <span>{t('adv.colBlocking', 'Blocking')}</span>
                <span>{t('adv.colWarnings', 'Warnings')}</span>
              </div>
              {history.map(r => (
                <div key={r.id} className="adv-history-row" onClick={() => viewHistoryReport(r.id)}>
                  <span>{new Date(r.created_at).toLocaleString()}</span>
                  <span>{r.content_type}</span>
                  <span style={{ color: VERDICT_COLORS[r.verdict as keyof typeof VERDICT_COLORS] ?? '#888', fontWeight: 600 }}>
                    {r.verdict}
                  </span>
                  <span className={r.blocking_count > 0 ? 'adv-nonzero' : ''}>{r.blocking_count}</span>
                  <span className={r.warning_count > 0 ? 'adv-warn-nonzero' : ''}>{r.warning_count}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

