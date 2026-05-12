// Copyright © 2026 Doug Trier / Trier OS. MIT License.

/**
 * CodeSprintWorkspace.tsx — Task 7 Code Sprint Button + Proof Report
 * ==================================================================
 * Ties together Tasks 1–6:
 *  - Reserves files (Task 5)
 *  - Validates patch diff (Task 2)
 *  - Runs compile/test loop (Task 3)
 *  - Runs invariant scanner (Task 4)
 *  - Uses repo index context (Task 1)
 *  - Detects loops (Task 6)
 * Shows active file reservations, invariant scan results, proof report.
 */

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';

// ── Types ──────────────────────────────────────────────────────────────────

interface FileReservation {
  id: number;
  session_id: string;
  file_path: string;
  reservation_type: string;
  claimed_at: string;
}

interface InvariantSummary {
  file_path: string;
  error_count: number;
  warning_count: number;
  passed: boolean;
}

interface ProofReport {
  session_id: string;
  goal: string;
  files_changed: string[];
  compile_passed: boolean;
  compile_errors: string[];
  invariant_passed: boolean;
  invariant_summaries: InvariantSummary[];
  risk_level: string;
  rollback_instructions: string;
  overall_passed: boolean;
}

interface LoopStatus {
  session_id: string;
  loop_detected: boolean;
  repeated_hash: string | null;
  repeat_count: number;
  tool_name: string | null;
  message: string;
}

interface InvariantViolation {
  rule_id: string;
  severity: string;
  line_number: number | null;
  message: string;
  matched_text: string | null;
}

interface InvariantReport {
  file_path: string;
  violations: InvariantViolation[];
  passed: boolean;
  error_count: number;
  warning_count: number;
}

// ── Default sprint request ─────────────────────────────────────────────────

const DEFAULT_DIFF = `--- a/src/components/Example.tsx
+++ b/src/components/Example.tsx
@@ -1,3 +1,3 @@
 import { useState } from 'react';
-const VERSION = '1.0';
+const VERSION = '1.1';
 export default function Example() { return <div>{VERSION}</div>; }`;

// ── Component ──────────────────────────────────────────────────────────────

export default function CodeSprintWorkspace() {
  const { t } = useTranslation();
  const [sessionId, setSessionId] = useState(() => `sprint-${Date.now()}`);
  const [goal, setGoal] = useState('');
  const [filesToChange, setFilesToChange] = useState('');
  const [filesToRead, setFilesToRead] = useState('');
  const [patchDiff, setPatchDiff] = useState(DEFAULT_DIFF);
  const [riskLevel, setRiskLevel] = useState<'low' | 'medium' | 'high' | 'critical'>('low');
  const [rollbackInstructions, setRollbackInstructions] = useState('git revert HEAD');
  const [invariantsAffected, setInvariantsAffected] = useState('');

  const [isRunning, setIsRunning] = useState(false);
  const [proofReport, setProofReport] = useState<ProofReport | null>(null);
  const [activeReservations, setActiveReservations] = useState<FileReservation[]>([]);
  const [loopWarning, setLoopWarning] = useState<LoopStatus | null>(null);

  // Scan-only state (Task 4.4 — invariant scanner button)
  const [scanFilesStr, setScanFilesStr] = useState('');
  const [scanReports, setScanReports] = useState<InvariantReport[]>([]);
  const [isScanning, setIsScanning] = useState(false);

  // Poll active reservations
  useEffect(() => {
    const refresh = async () => {
      try {
        const reservations = await invoke<FileReservation[]>('list_active_reservations');
        setActiveReservations(reservations);
      } catch (_) {}
    };
    refresh();
    const interval = setInterval(refresh, 5000);
    return () => clearInterval(interval);
  }, []);

  // Listen for loop detector events (Task 6.5)
  useEffect(() => {
    const unlisten = listen<LoopStatus>('loop_detector:loop_detected', (event) => {
      setLoopWarning(event.payload);
    });
    return () => { unlisten.then(fn => fn()); };
  }, []);

  // Listen for code sprint completion
  useEffect(() => {
    const unlisten = listen<ProofReport>('code_sprint:complete', (event) => {
      setProofReport(event.payload);
      setIsRunning(false);
      // Refresh reservations after sprint
      invoke<FileReservation[]>('list_active_reservations').then(setActiveReservations).catch(() => {});
    });
    return () => { unlisten.then(fn => fn()); };
  }, []);

  const runSprint = async () => {
    if (!goal.trim()) { alert('Goal is required.'); return; }
    const files = filesToChange.split(',').map(f => f.trim()).filter(Boolean);
    if (files.length === 0) { alert('At least one file to change is required.'); return; }

    setIsRunning(true);
    setProofReport(null);
    try {
      const result = await invoke<ProofReport>('run_code_sprint', {
        request: {
          goal,
          files_to_read: filesToRead.split(',').map(f => f.trim()).filter(Boolean),
          files_to_change: files,
          patch_diff: patchDiff,
          invariants_affected: invariantsAffected.split(',').map(s => s.trim()).filter(Boolean),
          risk_level: riskLevel,
          rollback_instructions: rollbackInstructions,
          session_id: sessionId,
        }
      });
      setProofReport(result);
    } catch (e) {
      alert(`Sprint failed: ${e}`);
    } finally {
      setIsRunning(false);
      invoke<FileReservation[]>('list_active_reservations').then(setActiveReservations).catch(() => {});
    }
  };

  const runInvariantScan = async () => {
    const paths = scanFilesStr.split(',').map(f => f.trim()).filter(Boolean);
    if (paths.length === 0) { alert('Enter at least one file path.'); return; }
    setIsScanning(true);
    setScanReports([]);
    try {
      // Read each file content and pass to scanner
      const fileEntries: { path: string; content: string }[] = [];
      for (const p of paths) {
        try {
          const content = await invoke<string>('read_file_content', { path: p });
          fileEntries.push({ path: p, content });
        } catch (_) {
          fileEntries.push({ path: p, content: '' });
        }
      }
      const reports = await invoke<InvariantReport[]>('scan_multiple_files', { files: fileEntries });
      setScanReports(reports);
    } catch (e) {
      alert(`Scan error: ${e}`);
    } finally {
      setIsScanning(false);
    }
  };

  const releaseAllReservations = async () => {
    try {
      await invoke('release_all_reservations', { sessionId });
      const reservations = await invoke<FileReservation[]>('list_active_reservations');
      setActiveReservations(reservations);
    } catch (e) {
      alert(`Release error: ${e}`);
    }
  };

  const statusBadge = (ok: boolean, label?: string) => (
    <span style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: '4px',
      background: ok ? '#166534' : '#7f1d1d', color: 'white',
      fontSize: '0.8rem', fontWeight: 'bold',
    }}>
      {label ?? (ok ? 'PASS' : 'FAIL')}
    </span>
  );

  return (
    <div style={{ padding: '20px', color: 'var(--color-text-primary)', maxWidth: '1200px', margin: '0 auto' }}>
      <h2>{t('sprint.title', 'Code Sprint')}</h2>
      <p style={{ color: 'var(--color-text-secondary)', marginBottom: '20px' }}>
        {t('sprint.subtitle', 'One-click orchestration: reserve files → validate patch → compile → invariant scan → proof report.')}
      </p>

      {/* Loop Detector Warning Banner (Task 6.5) */}
      {loopWarning && (
        <div style={{ background: '#7f1d1d', border: '1px solid #ef4444', borderRadius: '8px', padding: '12px 16px', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <strong>{t('sprint.loopDetected', 'Loop Detected:')} </strong> {loopWarning.message}
          </div>
          <button onClick={() => setLoopWarning(null)} style={{ background: 'none', border: '1px solid white', color: 'white', padding: '4px 10px', borderRadius: '4px', cursor: 'pointer' }}>
            {t('sprint.dismiss', 'Dismiss')}
          </button>
        </div>
      )}

      {/* Sprint Form */}
      <div style={{ background: 'var(--color-bg-elevated)', padding: '20px', borderRadius: '8px', marginBottom: '20px' }}>
        <h3 style={{ marginTop: 0 }}>{t('sprint.sprintRequest', 'Sprint Request')}</h3>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '0.85rem' }}>{t('sprint.sessionId', 'Session ID')}</label>
            <input value={sessionId} onChange={e => setSessionId(e.target.value)} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', boxSizing: 'border-box' }} />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '0.85rem' }}>{t('sprint.riskLevel', 'Risk Level')}</label>
            <select value={riskLevel} onChange={e => setRiskLevel(e.target.value as typeof riskLevel)} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
              <option value="low">{t('sprint.riskLow', 'Low')}</option>
              <option value="medium">{t('sprint.riskMedium', 'Medium')}</option>
              <option value="high">{t('sprint.riskHigh', 'High')}</option>
              <option value="critical">{t('sprint.riskCritical', 'Critical')}</option>
            </select>
          </div>
        </div>

        <div style={{ marginBottom: '12px' }}>
          <label style={{ display: 'block', marginBottom: '4px', fontSize: '0.85rem' }}>{t('sprint.goal', 'Goal')} *</label>
          <input value={goal} onChange={e => setGoal(e.target.value)} placeholder={t('sprint.goalPlaceholder', 'Describe what this sprint achieves...')} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', boxSizing: 'border-box' }} />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '12px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '0.85rem' }}>{t('sprint.filesToChange', 'Files to Change')} * ({t('sprint.commaSeparated', 'comma-separated')})</label>
            <input value={filesToChange} onChange={e => setFilesToChange(e.target.value)} placeholder={t('sprint.filesToChangePlaceholder', 'src/App.tsx, src-tauri/src/lib.rs')} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', boxSizing: 'border-box' }} />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '0.85rem' }}>{t('sprint.filesToRead', 'Files to Read')} ({t('sprint.commaSeparated', 'comma-separated')})</label>
            <input value={filesToRead} onChange={e => setFilesToRead(e.target.value)} placeholder={t('sprint.filesToReadPlaceholder', 'src/types/models.ts')} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', boxSizing: 'border-box' }} />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '12px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '0.85rem' }}>{t('sprint.invariantsAffected', 'Invariants Affected')} ({t('sprint.commaSeparated', 'comma-separated')})</label>
            <input value={invariantsAffected} onChange={e => setInvariantsAffected(e.target.value)} placeholder={t('sprint.invariantsPlaceholder', 'INV-001, INV-006')} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', boxSizing: 'border-box' }} />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '0.85rem' }}>{t('sprint.rollbackInstructions', 'Rollback Instructions')}</label>
            <input value={rollbackInstructions} onChange={e => setRollbackInstructions(e.target.value)} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', boxSizing: 'border-box' }} />
          </div>
        </div>

        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'block', marginBottom: '4px', fontSize: '0.85rem' }}>{t('sprint.unifiedDiff', 'Unified Diff (patch)')}</label>
          <textarea
            value={patchDiff}
            onChange={e => setPatchDiff(e.target.value)}
            rows={8}
            style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', fontFamily: 'monospace', fontSize: '0.85rem', resize: 'vertical', boxSizing: 'border-box' }}
          />
        </div>

        <button
          onClick={runSprint}
          disabled={isRunning}
          style={{ padding: '10px 28px', background: isRunning ? '#374151' : 'var(--color-accent)', color: 'white', border: 'none', borderRadius: '6px', cursor: isRunning ? 'wait' : 'pointer', fontSize: '1rem', fontWeight: 'bold' }}
        >
          {isRunning ? t('sprint.running', 'Running Sprint...') : t('sprint.runSprint', 'Run Code Sprint')}
        </button>
      </div>

      {/* Active File Reservations (Task 5.6) */}
      <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
          <h3 style={{ margin: 0 }}>{t('sprint.activeReservations', 'Active File Reservations')}</h3>
          {activeReservations.length > 0 && (
            <button onClick={releaseAllReservations} style={{ padding: '4px 12px', background: '#7f1d1d', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '0.85rem' }}>
              {t('sprint.releaseAll', 'Release All (session)')}
            </button>
          )}
        </div>
        {activeReservations.length === 0 ? (
          <p style={{ color: 'var(--color-text-dim)', fontStyle: 'italic', margin: 0 }}>{t('sprint.noReservations', 'No active reservations.')}</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
                <th style={{ padding: '6px 8px', textAlign: 'left', fontSize: '0.85rem' }}>{t('sprint.colFile', 'File')}</th>
                <th style={{ padding: '6px 8px', textAlign: 'left', fontSize: '0.85rem' }}>{t('sprint.colType', 'Type')}</th>
                <th style={{ padding: '6px 8px', textAlign: 'left', fontSize: '0.85rem' }}>{t('sprint.colSession', 'Session')}</th>
                <th style={{ padding: '6px 8px', textAlign: 'left', fontSize: '0.85rem' }}>{t('sprint.colClaimed', 'Claimed')}</th>
              </tr>
            </thead>
            <tbody>
              {activeReservations.map(r => (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                  <td style={{ padding: '6px 8px', fontSize: '0.85rem', wordBreak: 'break-all' }}>{r.file_path}</td>
                  <td style={{ padding: '6px 8px' }}>
                    <span style={{ padding: '2px 6px', borderRadius: '4px', fontSize: '0.75rem', background: r.reservation_type === 'exclusive_write' ? '#7c2d12' : '#1e3a5f', color: 'white' }}>
                      {r.reservation_type}
                    </span>
                  </td>
                  <td style={{ padding: '6px 8px', fontSize: '0.8rem', color: 'var(--color-text-dim)' }}>{r.session_id}</td>
                  <td style={{ padding: '6px 8px', fontSize: '0.8rem', color: 'var(--color-text-dim)' }}>{r.claimed_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Invariant Scanner (Task 4.4) */}
      <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
        <h3 style={{ marginTop: 0 }}>{t('sprint.invariantScanner', 'Invariant Scanner')}</h3>
        <div style={{ display: 'flex', gap: '10px', marginBottom: '10px' }}>
          <input
            value={scanFilesStr}
            onChange={e => setScanFilesStr(e.target.value)}
            placeholder={t('sprint.scanFilesPlaceholder', 'File paths to scan (comma-separated)...')}
            style={{ flex: 1, padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px' }}
          />
          <button
            onClick={runInvariantScan}
            disabled={isScanning}
            style={{ padding: '8px 16px', background: 'var(--color-accent)', color: 'white', border: 'none', borderRadius: '4px', cursor: isScanning ? 'wait' : 'pointer' }}
          >
            {isScanning ? t('sprint.scanning', 'Scanning...') : t('sprint.scanFiles', 'Scan Files')}
          </button>
        </div>
        {scanReports.length > 0 && (
          <div>
            {scanReports.map(report => (
              <div key={report.file_path} style={{ marginBottom: '10px', padding: '10px', background: 'var(--color-bg-input)', borderRadius: '6px', border: `1px solid ${report.passed ? '#166534' : '#7f1d1d'}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <span style={{ fontWeight: 'bold', fontSize: '0.9rem' }}>{report.file_path}</span>
                  {statusBadge(report.passed)}
                </div>
                {report.violations.map((v, i) => (
                  <div key={i} style={{ fontSize: '0.82rem', color: v.severity === 'error' ? '#f87171' : '#fbbf24', padding: '2px 0' }}>
                    [{v.rule_id}] Line {v.line_number ?? '?'}: {v.message}
                    {v.matched_text && <span style={{ color: 'var(--color-text-dim)', marginLeft: '8px' }}>({v.matched_text})</span>}
                  </div>
                ))}
                {report.violations.length === 0 && (
                  <div style={{ fontSize: '0.82rem', color: '#4ade80' }}>{t('sprint.noViolations', 'No violations found.')}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Proof Report (Task 7.4) */}
      {proofReport && (
        <div style={{ background: 'var(--color-bg-elevated)', padding: '20px', borderRadius: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
            <h3 style={{ margin: 0 }}>{t('sprint.proofReport', 'Proof Report')}</h3>
            {statusBadge(proofReport.overall_passed, proofReport.overall_passed ? t('sprint.sprintPassed', 'SPRINT PASSED') : t('sprint.sprintFailed', 'SPRINT FAILED'))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
            <div>
              <div style={{ marginBottom: '8px' }}><strong>{t('sprint.goalLabel', 'Goal:')} </strong> {proofReport.goal}</div>
              <div style={{ marginBottom: '8px' }}><strong>{t('sprint.riskLevelLabel', 'Risk Level:')} </strong> {proofReport.risk_level}</div>
              <div style={{ marginBottom: '8px' }}><strong>{t('sprint.filesChanged', 'Files Changed:')} </strong></div>
              <ul style={{ margin: 0, paddingLeft: '20px' }}>
                {proofReport.files_changed.map(f => <li key={f} style={{ fontSize: '0.85rem' }}>{f}</li>)}
              </ul>
            </div>
            <div>
              <div style={{ marginBottom: '8px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                <strong>{t('sprint.compile', 'Compile:')} </strong> {statusBadge(proofReport.compile_passed)}
              </div>
              <div style={{ marginBottom: '8px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                <strong>{t('sprint.invariants', 'Invariants:')} </strong> {statusBadge(proofReport.invariant_passed)}
              </div>
              <div style={{ marginBottom: '8px' }}>
                <strong>{t('sprint.rollback', 'Rollback:')} </strong>
                <code style={{ display: 'block', background: 'var(--color-bg-input)', padding: '6px', borderRadius: '4px', marginTop: '4px', fontSize: '0.85rem' }}>
                  {proofReport.rollback_instructions}
                </code>
              </div>
            </div>
          </div>

          {proofReport.compile_errors.length > 0 && (
            <div style={{ marginBottom: '12px' }}>
              <strong>{t('sprint.compileErrors', 'Compile Errors:')}</strong>
              {proofReport.compile_errors.map((err, i) => (
                <pre key={i} style={{ background: 'rgba(255,0,0,0.1)', padding: '8px', borderRadius: '4px', fontSize: '0.82rem', overflowX: 'auto', whiteSpace: 'pre-wrap', border: '1px solid rgba(255,0,0,0.3)' }}>{err}</pre>
              ))}
            </div>
          )}

          {proofReport.invariant_summaries.length > 0 && (
            <div>
              <strong>{t('sprint.invariantScanResults', 'Invariant Scan Results:')}</strong>
              <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '8px' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
                    <th style={{ padding: '6px 8px', textAlign: 'left', fontSize: '0.85rem' }}>{t('sprint.colFile', 'File')}</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left', fontSize: '0.85rem' }}>{t('sprint.colErrors', 'Errors')}</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left', fontSize: '0.85rem' }}>{t('sprint.colWarnings', 'Warnings')}</th>
                    <th style={{ padding: '6px 8px', textAlign: 'left', fontSize: '0.85rem' }}>{t('sprint.colStatus', 'Status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {proofReport.invariant_summaries.map(s => (
                    <tr key={s.file_path} style={{ borderBottom: '1px solid var(--color-border)' }}>
                      <td style={{ padding: '6px 8px', fontSize: '0.82rem', wordBreak: 'break-all' }}>{s.file_path}</td>
                      <td style={{ padding: '6px 8px', color: s.error_count > 0 ? '#f87171' : 'inherit' }}>{s.error_count}</td>
                      <td style={{ padding: '6px 8px', color: s.warning_count > 0 ? '#fbbf24' : 'inherit' }}>{s.warning_count}</td>
                      <td style={{ padding: '6px 8px' }}>{statusBadge(s.passed)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

