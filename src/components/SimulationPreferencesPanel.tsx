// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './SimulationPreferencesPanel.css';
import { useTranslation } from '../i18n';

interface SimPref {
  trigger_level: string;
  min_cost_threshold_usd: number;
  updated_at: string;
}

interface SimReportRow {
  id: string;
  run_id: string | null;
  plan_hash: string;
  risk_level: string;
  can_proceed: boolean;
  simulated_at: string;
}

const TRIGGER_LABELS_KEYS: Record<string, string> = {
  always:      'simpref.trigger_always',
  medium_risk: 'simpref.trigger_medium_risk',
  high_cost:   'simpref.trigger_high_cost',
  never:       'simpref.trigger_never',
};

const TRIGGER_LABELS_DEFAULTS: Record<string, string> = {
  always:      'Always — run before every multi-step execution',
  medium_risk: 'Medium+ risk — skip low-risk plans',
  high_cost:   'High cost only — skip unless cost exceeds threshold',
  never:       'Never — disable simulation entirely',
};

const RISK_COLORS: Record<string, string> = {
  low: '#22c55e', medium: '#f59e0b', high: '#ef4444',
};

export default function SimulationPreferencesPanel() {
  const { t } = useTranslation();
  const [pref, setPref]     = useState<SimPref | null>(null);
  const [reports, setReports] = useState<SimReportRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved]   = useState(false);
  const [error, setError]   = useState<string | null>(null);
  const [draftLevel, setDraftLevel]         = useState('always');
  const [draftThreshold, setDraftThreshold] = useState(0.10);

  useEffect(() => { load(); }, []);

  const load = async () => {
    try {
      const [p, r] = await Promise.all([
        invoke<SimPref>('get_simulation_preference'),
        invoke<SimReportRow[]>('list_simulation_reports', { limit: 20 }),
      ]);
      setPref(p);
      setReports(r);
      setDraftLevel(p.trigger_level);
      setDraftThreshold(p.min_cost_threshold_usd);
    } catch (e: any) {
      setError(String(e));
    }
  };

  const save = async () => {
    setSaving(true); setError(null);
    try {
      await invoke('set_simulation_preference', {
        triggerLevel: draftLevel,
        minCostThresholdUsd: draftThreshold,
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      await load();
    } catch (e: any) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const dirty = pref && (draftLevel !== pref.trigger_level || draftThreshold !== pref.min_cost_threshold_usd);

  return (
    <div className="sim-pref-panel">
      <div className="sim-pref-header">
        <h3 className="sim-pref-title">{t('simpref.title', 'Pre-Execution Simulation')}</h3>
        <p className="sim-pref-desc">
          {t('simpref.desc', 'Before multi-step workflows and skill runs execute, the simulation engine performs a dry-run check — detecting cycles, resource pressure, policy violations, and cost estimates — without making any real API calls or file writes. You control when the approval gate activates.')}
        </p>
      </div>

      {error && <div className="sim-pref-error">{error}</div>}

      <div className="sim-pref-section">
        <div className="sim-pref-section-title">{t('simpref.trigger_level', 'Trigger Level')}</div>
        <div className="sim-trigger-options">
          {Object.entries(TRIGGER_LABELS_KEYS).map(([level, key]) => (
            <label key={level} className={`sim-trigger-option ${draftLevel === level ? 'selected' : ''}`}>
              <input type="radio" name="trigger_level" value={level}
                checked={draftLevel === level}
                onChange={() => setDraftLevel(level)} />
              <div className="sim-trigger-label">{t(key, TRIGGER_LABELS_DEFAULTS[level])}</div>
            </label>
          ))}
        </div>
      </div>

      <div className="sim-pref-section">
        <div className="sim-pref-section-title">{t('simpref.cost_threshold', 'Cost Threshold (USD)')}</div>
        <p className="sim-pref-hint">
          {t('simpref.cost_threshold_hint', 'Used for the "High cost only" trigger level. The simulation gate also adds a warning in the report when estimated cost exceeds this value.')}
        </p>
        <div className="sim-threshold-row">
          <span className="sim-threshold-prefix">$</span>
          <input
            type="number"
            className="sim-threshold-input"
            min={0}
            step={0.01}
            value={draftThreshold}
            onChange={e => setDraftThreshold(parseFloat(e.target.value) || 0)}
          />
        </div>
      </div>

      <div className="sim-pref-footer">
        {pref?.updated_at && (
          <span className="sim-pref-updated">
            {t('simpref.last_saved', 'Last saved:')} {new Date(pref.updated_at).toLocaleString()}
          </span>
        )}
        <button
          className="sim-pref-save-btn"
          onClick={save}
          disabled={saving || !dirty}
        >
          {saving ? t('simpref.saving', 'Saving…') : saved ? t('simpref.saved', 'Saved ✓') : t('simpref.save', 'Save Preferences')}
        </button>
      </div>

      {reports.length > 0 && (
        <div className="sim-pref-section sim-reports-section">
          <div className="sim-pref-section-title">{t('simpref.recent_reports', 'Recent Simulation Reports')}</div>
          <div className="sim-reports-table">
            <div className="sim-reports-header">
              <span>{t('simpref.col_simulated', 'Simulated')}</span>
              <span>{t('simpref.col_risk', 'Risk')}</span>
              <span>{t('simpref.col_proceed', 'Proceed')}</span>
              <span>{t('simpref.col_plan_hash', 'Plan Hash')}</span>
            </div>
            {reports.map(r => (
              <div key={r.id} className="sim-report-row">
                <span className="sim-report-time">{new Date(r.simulated_at).toLocaleString()}</span>
                <span className="sim-report-risk"
                  style={{ color: RISK_COLORS[r.risk_level] ?? '#888' }}>
                  {r.risk_level}
                </span>
                <span className={`sim-report-proceed ${r.can_proceed ? 'yes' : 'no'}`}>
                  {r.can_proceed ? t('simpref.proceed_yes', 'yes') : t('simpref.proceed_blocked', 'blocked')}
                </span>
                <span className="sim-report-hash">{r.plan_hash.slice(0, 12)}…</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

