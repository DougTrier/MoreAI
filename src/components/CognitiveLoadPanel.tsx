// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I9 — Cognitive Load Balancing Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface LoadScore {
  load_score: number;       // 0–100
  level: string;            // normal|moderate|high|critical
  pending_approvals: number;
  interrupted_tasks: number;
  active_swarm_runs: number;
  unread_cli_events: number;
  computed_at: string;
}

interface LoadDirective {
  should_queue_new_runs: boolean;
  should_batch_approvals: boolean;
  should_pause_non_critical: boolean;
  estimated_clear_minutes: number;
  message: string;
}

interface LoadThresholds {
  moderate_threshold: number;
  high_threshold: number;
  critical_threshold: number;
}

const LEVEL_COLORS: Record<string, string> = {
  normal: '#4ade80',
  moderate: '#fbbf24',
  high: '#f97316',
  critical: '#f87171',
};

export default function CognitiveLoadPanel() {
  const [score, setScore] = useState<LoadScore | null>(null);
  const [directive, setDirective] = useState<LoadDirective | null>(null);
  const [thresholds, setThresholds] = useState<LoadThresholds | null>(null);
  const [editThresholds, setEditThresholds] = useState(false);
  const [draft, setDraft] = useState<LoadThresholds>({ moderate_threshold: 31, high_threshold: 56, critical_threshold: 76 });
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const s = await invoke<LoadScore>('compute_cognitive_load');
      setScore(s);
      const d = await invoke<LoadDirective>('get_load_directive');
      setDirective(d);
    } catch (_) {}
    try {
      const t = await invoke<LoadThresholds>('get_load_thresholds');
      setThresholds(t);
      setDraft(t);
    } catch (_) {}
  }

  async function saveThresholds() {
    setLoading(true); setErr('');
    try {
      await invoke('set_load_thresholds', {
        moderateThreshold: draft.moderate_threshold,
        highThreshold: draft.high_threshold,
        criticalThreshold: draft.critical_threshold,
      });
      setMsg('Thresholds saved.');
      setEditThresholds(false);
      await load();
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  const level = score?.level ?? 'normal';
  const color = LEVEL_COLORS[level] ?? '#4ade80';
  const pct = score?.load_score ?? 0;

  return (
    <div>
      <div className="exec-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>🧠 Cognitive Load Balancing</h3>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={load}>↺ Refresh</button>
        </div>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 14 }}>
          Monitors your decision bandwidth and throttles new agent launches when you are overloaded.
          Never blocks execution — always provides an override.
        </p>

        {score ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 16 }}>
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>Load Score</span>
                  <span style={{ fontWeight: 700, color, fontSize: '1.1rem' }}>{pct} / 100</span>
                </div>
                <div style={{ height: 8, background: '#1e293b', borderRadius: 4, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${pct}%`, background: color, transition: 'width 0.3s' }} />
                </div>
                <div style={{ marginTop: 4, textAlign: 'right' }}>
                  <span style={{ fontSize: '0.75rem', color, textTransform: 'uppercase', fontWeight: 600 }}>{level}</span>
                </div>
              </div>
            </div>

            <div className="sim-grid">
              <div className="sim-card"><div className="sim-card__label">Pending Approvals</div><div className="sim-card__value">{score.pending_approvals}</div></div>
              <div className="sim-card"><div className="sim-card__label">Interrupted Tasks</div><div className="sim-card__value">{score.interrupted_tasks}</div></div>
              <div className="sim-card"><div className="sim-card__label">Active Swarms</div><div className="sim-card__value">{score.active_swarm_runs}</div></div>
              <div className="sim-card"><div className="sim-card__label">Unread Events</div><div className="sim-card__value">{score.unread_cli_events}</div></div>
            </div>
          </>
        ) : (
          <p style={{ color: '#94a3b8', fontSize: '0.8rem' }}>Loading load score…</p>
        )}
      </div>

      {directive && (
        <div className="exec-panel" style={{ borderColor: color }}>
          <h3 style={{ color }}>System Directive</h3>
          <p style={{ fontSize: '0.8rem', marginBottom: 10 }}>{directive.message}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {directive.should_queue_new_runs && <span className="badge badge--yellow">Queuing new runs</span>}
            {directive.should_batch_approvals && <span className="badge badge--yellow">Batching approvals</span>}
            {directive.should_pause_non_critical && <span className="badge badge--red">Non-critical paused</span>}
            {!directive.should_queue_new_runs && !directive.should_batch_approvals && !directive.should_pause_non_critical && (
              <span className="badge badge--green">Normal — no restrictions</span>
            )}
          </div>
          {directive.estimated_clear_minutes > 0 && (
            <p style={{ fontSize: '0.72rem', color: '#64748b', marginTop: 8 }}>
              Est. clear time: ~{directive.estimated_clear_minutes} min
            </p>
          )}
        </div>
      )}

      <div className="exec-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>⚙ Thresholds</h3>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setEditThresholds(!editThresholds)}>
            {editThresholds ? 'Cancel' : 'Edit'}
          </button>
        </div>
        {thresholds && !editThresholds && (
          <table className="exec-table">
            <thead><tr><th>Level</th><th>Score ≥</th></tr></thead>
            <tbody>
              <tr><td style={{ color: '#fbbf24' }}>Moderate</td><td>{thresholds.moderate_threshold}</td></tr>
              <tr><td style={{ color: '#f97316' }}>High</td><td>{thresholds.high_threshold}</td></tr>
              <tr><td style={{ color: '#f87171' }}>Critical</td><td>{thresholds.critical_threshold}</td></tr>
            </tbody>
          </table>
        )}
        {editThresholds && (
          <div>
            {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginBottom: 8 }}>{err}</p>}
            {[
              ['Moderate threshold', 'moderate_threshold'],
              ['High threshold', 'high_threshold'],
              ['Critical threshold', 'critical_threshold'],
            ].map(([label, key]) => (
              <div key={key} className="exec-form-row" style={{ marginBottom: 8 }}>
                <label style={{ fontSize: '0.78rem', color: '#94a3b8', minWidth: 160 }}>{label}</label>
                <input
                  className="exec-input"
                  type="number" min="1" max="99"
                  value={(draft as unknown as Record<string, number>)[key]}
                  onChange={e => setDraft(d => ({ ...d, [key]: parseInt(e.target.value) || 0 }))}
                  style={{ maxWidth: 80 }}
                />
              </div>
            ))}
            {msg && <p style={{ color: '#4ade80', fontSize: '0.8rem', marginBottom: 8 }}>{msg}</p>}
            <button className="exec-btn" onClick={saveThresholds} disabled={loading}>
              {loading ? 'Saving…' : 'Save Thresholds'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
