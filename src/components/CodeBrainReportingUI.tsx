// Copyright © 2026 Doug Trier / Trier OS. MIT License.

/**
 * CodeBrainReportingUI.tsx — Frictionless reporting and error interception
 * =======================================================================
 * Includes passive error capture and the 30-second post-implementation modal.
 */

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

// Stub translation hook
function useTranslation() {
  return {
    t: (key: string) => {
      const keys: Record<string, string> = {
        'code_brain.report.title': 'Did this pattern work?',
        'code_brain.report.yes': 'Yes',
        'code_brain.report.partially': 'Partially',
        'code_brain.report.no': 'No',
        'code_brain.report.cause_dropdown': 'Select Cause',
        'code_brain.report.cause_timing': 'Timing issue',
        'code_brain.report.cause_memory': 'Memory leak',
        'code_brain.report.cause_edge_case': 'Edge case',
        'code_brain.report.cause_performance': 'Performance',
        'code_brain.report.cause_other': 'Other',
        'code_brain.report.submit': 'Submit',
        'code_brain.passive.log_opt_out': 'Log for pattern analysis',
        'code_brain.badge.verified_flaw': 'VERIFIED_PATTERN_FLAW',
        'code_brain.confidence.low': 'Low',
        'code_brain.confidence.medium': 'Medium',
        'code_brain.confidence.high': 'High',
      };
      return keys[key] || key;
    }
  };
}

export function FrictionlessReportingModal({ patternId, onClose }: { patternId: string, onClose: () => void }) {
  const { t } = useTranslation();
  const [outcome, setOutcome] = useState<'SUCCESS' | 'PARTIAL' | 'FAILURE' | null>(null);
  const [cause, setCause] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [telemetryOptIn, setTelemetryOptIn] = useState(true);

  const handleSubmit = async () => {
    if (!outcome) return;
    try {
      await invoke('code_brain_record_usage', {
        patternFingerprint: patternId,
        outcome,
        failureCause: cause || null,
        resolutionText: notes || null,
        telemetryOptIn
      });
      onClose();
    } catch (e) {
      console.error("Failed to report", e);
    }
  };

  return (
    <div className="frictionless-reporting-modal">
      <h3>{t('code_brain.report.title')}</h3>
      
      {!outcome ? (
        <div className="outcome-buttons">
          <button onClick={() => setOutcome('SUCCESS')}>{t('code_brain.report.yes')}</button>
          <button onClick={() => setOutcome('PARTIAL')}>{t('code_brain.report.partially')}</button>
          <button onClick={() => setOutcome('FAILURE')}>{t('code_brain.report.no')}</button>
        </div>
      ) : (
        <div className="reporting-form">
          {outcome === 'FAILURE' && (
            <select value={cause} onChange={e => setCause(e.target.value)}>
              <option value="">{t('code_brain.report.cause_dropdown')}</option>
              <option value="timing">{t('code_brain.report.cause_timing')}</option>
              <option value="memory leak">{t('code_brain.report.cause_memory')}</option>
              <option value="edge case">{t('code_brain.report.cause_edge_case')}</option>
              <option value="performance">{t('code_brain.report.cause_performance')}</option>
              <option value="other">{t('code_brain.report.cause_other')}</option>
            </select>
          )}
          
          <textarea 
            placeholder="Optional context/edge cases" 
            value={notes} 
            onChange={e => setNotes(e.target.value)}
          />

          <label>
            <input 
              type="checkbox" 
              checked={telemetryOptIn} 
              onChange={e => setTelemetryOptIn(e.target.checked)} 
            />
            {t('code_brain.passive.log_opt_out')}
          </label>

          <button onClick={handleSubmit}>{t('code_brain.report.submit')}</button>
        </div>
      )}
    </div>
  );
}

export function ErrorInterceptor({ error }: { error: { message: string } }) {
  const { t } = useTranslation();
  const [logOptIn, setLogOptIn] = useState(true);

  return (
    <div className="error-interceptor">
      <div className="error-text">{error.message}</div>
      <label>
        <input 
          type="checkbox" 
          checked={logOptIn} 
          onChange={e => setLogOptIn(e.target.checked)} 
        />
        {t('code_brain.passive.log_opt_out')}
      </label>
    </div>
  );
}

