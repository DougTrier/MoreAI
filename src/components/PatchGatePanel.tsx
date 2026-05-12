// Copyright © 2026 Doug Trier / Trier OS. MIT License.

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';

interface PlanValidation {
  valid: boolean;
  missing_fields: string[];
  warnings: string[];
}

interface DiffValidation {
  valid: boolean;
  is_unified_diff: boolean;
  hunks_found: number;
  full_file_rewrite_detected: boolean;
  rejection_reason: string | null;
}

interface PatchAttemptRecord {
  id: number;
  session_id: string;
  plan_valid: boolean;
  diff_valid: boolean;
  rejection_reason: string | null;
  attempted_at: string;
}

const DEFAULT_PLAN = JSON.stringify({
  goal: "Describe what you are trying to achieve",
  files_to_read: ["src/components/Example.tsx"],
  files_to_change: ["src/components/Example.tsx"],
  invariants_affected: ["INV-001"],
  risk_level: "low",
  rollback_instructions: "git revert HEAD"
}, null, 2);

const DEFAULT_DIFF = `--- a/src/components/Example.tsx
+++ b/src/components/Example.tsx
@@ -1,5 +1,5 @@
 import { useState } from 'react';
-const TITLE = 'Old Title';
+const TITLE = 'New Title';
 export default function Example() {
   return <div>{TITLE}</div>;
 }`;

export default function PatchGatePanel() {
  const { t } = useTranslation();
  const [sessionId, setSessionId] = useState('sprint-session-001');
  const [planJson, setPlanJson] = useState(DEFAULT_PLAN);
  const [diffText, setDiffText] = useState(DEFAULT_DIFF);
  const [planResult, setPlanResult] = useState<PlanValidation | null>(null);
  const [diffResult, setDiffResult] = useState<DiffValidation | null>(null);
  const [history, setHistory] = useState<PatchAttemptRecord[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const validatePlan = async () => {
    try {
      const result = await invoke<PlanValidation>('validate_sprint_plan', { planJson });
      setPlanResult(result);
    } catch (e) {
      alert(`Plan validation error: ${e}`);
    }
  };

  const validateDiff = async () => {
    try {
      const result = await invoke<DiffValidation>('validate_patch_diff', { diffText });
      setDiffResult(result);
    } catch (e) {
      alert(`Diff validation error: ${e}`);
    }
  };

  const submitAttempt = async () => {
    setIsSubmitting(true);
    try {
      await invoke('record_patch_attempt', { sessionId, planJson, diffText });
      loadHistory();
    } catch (e) {
      alert(`Submit error: ${e}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const loadHistory = async () => {
    try {
      const rows = await invoke<PatchAttemptRecord[]>('get_patch_history', { sessionId, limit: 10 });
      setHistory(rows);
    } catch (e) {
      console.error('get_patch_history error:', e);
    }
  };

  const statusBadge = (ok: boolean) => (
    <span style={{
      display: 'inline-block',
      padding: '2px 8px',
      borderRadius: '4px',
      background: ok ? '#166534' : '#7f1d1d',
      color: 'white',
      fontSize: '0.8rem',
      fontWeight: 'bold',
    }}>
      {ok ? 'PASS' : 'FAIL'}
    </span>
  );

  return (
    <div style={{ padding: '20px', color: 'var(--color-text-primary)' }}>
      <h2>{t('patch.title', 'Patch-Only Execution Gate')}</h2>
      <p style={{ color: 'var(--color-text-secondary)', marginBottom: '20px' }}>
        {t('patch.subtitle', 'Agents must submit a structured plan + unified diff before any file change is allowed.')}
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px', marginBottom: '20px' }}>
        {/* Sprint Plan */}
        <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <h3 style={{ margin: 0 }}>{t('patch.sprint_plan_title', 'Sprint Plan (JSON)')}</h3>
            {planResult && statusBadge(planResult.valid)}
          </div>
          <textarea
            value={planJson}
            onChange={e => setPlanJson(e.target.value)}
            rows={12}
            style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', fontFamily: 'monospace', fontSize: '0.85rem', resize: 'vertical', boxSizing: 'border-box' }}
          />
          <button onClick={validatePlan} style={{ marginTop: '8px', padding: '6px 14px', background: 'var(--color-accent)', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
            {t('patch.validate_plan', 'Validate Plan')}
          </button>
          {planResult && (
            <div style={{ marginTop: '8px' }}>
              {planResult.missing_fields.length > 0 && (
                <div style={{ color: '#f87171', fontSize: '0.85rem' }}>
                  Missing: {planResult.missing_fields.join(', ')}
                </div>
              )}
              {planResult.warnings.map((w, i) => (
                <div key={i} style={{ color: '#fbbf24', fontSize: '0.85rem' }}>{w}</div>
              ))}
              {planResult.valid && planResult.missing_fields.length === 0 && (
                <div style={{ color: '#4ade80', fontSize: '0.85rem' }}>{t('patch.plan_valid', 'Plan is valid.')}</div>
              )}
            </div>
          )}
        </div>

        {/* Patch Diff */}
        <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <h3 style={{ margin: 0 }}>{t('patch.unified_diff_title', 'Unified Diff')}</h3>
            {diffResult && statusBadge(diffResult.valid)}
          </div>
          <textarea
            value={diffText}
            onChange={e => setDiffText(e.target.value)}
            rows={12}
            style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', fontFamily: 'monospace', fontSize: '0.85rem', resize: 'vertical', boxSizing: 'border-box' }}
          />
          <button onClick={validateDiff} style={{ marginTop: '8px', padding: '6px 14px', background: 'var(--color-accent)', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
            {t('patch.validate_diff', 'Validate Diff')}
          </button>
          {diffResult && (
            <div style={{ marginTop: '8px', fontSize: '0.85rem' }}>
              <div>{t('patch.unified_label', 'Unified')}: {diffResult.is_unified_diff ? t('patch.yes', 'yes') : t('patch.no', 'no')} | {t('patch.hunks_label', 'Hunks')}: {diffResult.hunks_found}</div>
              {diffResult.rejection_reason && <div style={{ color: '#f87171' }}>{diffResult.rejection_reason}</div>}
              {diffResult.valid && <div style={{ color: '#4ade80' }}>{t('patch.diff_valid', 'Diff is valid.')}</div>}
            </div>
          )}
        </div>
      </div>

      {/* Submit */}
      <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          <label>{t('patch.session_id_label', 'Session ID:')}</label>
          <input
            value={sessionId}
            onChange={e => setSessionId(e.target.value)}
            style={{ flex: 1, padding: '6px 10px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px' }}
          />
          <button
            onClick={submitAttempt}
            disabled={isSubmitting}
            style={{ padding: '6px 16px', background: '#7c3aed', color: 'white', border: 'none', borderRadius: '4px', cursor: isSubmitting ? 'wait' : 'pointer' }}
          >
            {isSubmitting ? t('patch.submitting', 'Submitting...') : t('patch.submit_attempt', 'Submit Patch Attempt')}
          </button>
          <button
            onClick={loadHistory}
            style={{ padding: '6px 16px', background: 'var(--color-bg-elevated)', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', cursor: 'pointer' }}
          >
            {t('patch.load_history', 'Load History')}
          </button>
        </div>
      </div>

      {/* History */}
      {history.length > 0 && (
        <div>
          <h3>{t('patch.history_title', 'Patch History')}</h3>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--color-bg-elevated)', borderBottom: '1px solid var(--color-border)' }}>
                <th style={{ padding: '8px', textAlign: 'left' }}>{t('patch.col_id', 'ID')}</th>
                <th style={{ padding: '8px', textAlign: 'left' }}>{t('patch.col_plan', 'Plan')}</th>
                <th style={{ padding: '8px', textAlign: 'left' }}>{t('patch.col_diff', 'Diff')}</th>
                <th style={{ padding: '8px', textAlign: 'left' }}>{t('patch.col_rejection', 'Rejection')}</th>
                <th style={{ padding: '8px', textAlign: 'left' }}>{t('patch.col_time', 'Time')}</th>
              </tr>
            </thead>
            <tbody>
              {history.map(h => (
                <tr key={h.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                  <td style={{ padding: '8px' }}>{h.id}</td>
                  <td style={{ padding: '8px' }}>{statusBadge(h.plan_valid)}</td>
                  <td style={{ padding: '8px' }}>{statusBadge(h.diff_valid)}</td>
                  <td style={{ padding: '8px', color: '#f87171', fontSize: '0.85rem' }}>{h.rejection_reason ?? '—'}</td>
                  <td style={{ padding: '8px', color: 'var(--color-text-dim)', fontSize: '0.8rem' }}>{h.attempted_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

