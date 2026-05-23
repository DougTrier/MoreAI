// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I2 — Shadow Swarm Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface ShadowSummary {
  total_shadow_runs: number;
  accepted_count: number;
  not_shown_count: number;
  avg_cost_usd: number;
  total_cost_usd: number;
}

interface ShadowRun {
  id: string;
  primary_run_id: string;
  trace_id: string;
  config_json: string;
  result: string | null;
  acceptance: string;
  latency_ms: number | null;
  cost_usd: number;
  run_at: string;
}

interface CounterfactualReport {
  session_label: string;
  primary_acceptance_rate: number;
  shadow_acceptance_rate: number;
  cost_delta_usd: number;
  recommendation: string;
  run_count: number;
}

export default function ShadowSwarmPanel() {
  const [summary, setSummary] = useState<ShadowSummary | null>(null);
  const [runs, setRuns] = useState<ShadowRun[]>([]);
  const [report, setReport] = useState<CounterfactualReport | null>(null);
  const [primaryId, setPrimaryId] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => { loadSummary(); }, []);

  async function loadSummary() {
    try {
      const s = await invoke<ShadowSummary>('get_shadow_summary');
      setSummary(s);
    } catch (_) {}
  }

  async function loadRunsForPrimary() {
    if (!primaryId) { setErr('Enter a primary run ID.'); return; }
    setLoading(true); setErr('');
    try {
      const r = await invoke<ShadowRun[]>('get_shadow_runs_for_primary', { primaryRunId: primaryId });
      setRuns(r);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  async function loadCounterfactual() {
    setLoading(true); setErr('');
    try {
      const r = await invoke<CounterfactualReport>('get_counterfactual_report', { sessionLabel: 'last-week', intentFilter: '' });
      setReport(r);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  function fmtDate(s: string) { try { return new Date(s).toLocaleString(); } catch { return s; } }

  const accepted = summary ? ((summary.accepted_count / Math.max(summary.total_shadow_runs, 1)) * 100).toFixed(0) : '0';

  return (
    <div>
      <div className="exec-panel">
        <h3>👥 Shadow Swarm — Overview</h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 12 }}>
          Silent parallel executions that run alongside primary tasks. When primary fails or scores low,
          the shadow result is already ready. Builds counterfactual evidence for model selection decisions.
        </p>
        {summary ? (
          <div className="sim-grid">
            <div className="sim-card"><div className="sim-card__label">Total Shadows</div><div className="sim-card__value">{summary.total_shadow_runs}</div></div>
            <div className="sim-card"><div className="sim-card__label">Accepted</div><div className="sim-card__value">{accepted}%</div></div>
            <div className="sim-card"><div className="sim-card__label">Total Cost</div><div className="sim-card__value">${summary.total_cost_usd.toFixed(4)}</div></div>
            <div className="sim-card"><div className="sim-card__label">Avg Cost</div><div className="sim-card__value">${summary.avg_cost_usd.toFixed(4)}</div></div>
          </div>
        ) : (
          <p style={{ color: '#94a3b8', fontSize: '0.8rem' }}>
            No shadow runs yet. Shadow executions are triggered automatically on high-risk or significant tasks.
          </p>
        )}
      </div>

      <div className="exec-panel">
        <h3>🔍 Lookup Shadow Runs for Primary</h3>
        <div className="exec-form-row">
          <input
            className="exec-input"
            placeholder="Primary run ID"
            value={primaryId}
            onChange={e => setPrimaryId(e.target.value)}
          />
          <button className="exec-btn" onClick={loadRunsForPrimary} disabled={loading}>
            {loading ? 'Loading…' : 'Fetch Shadows →'}
          </button>
        </div>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginTop: 6 }}>{err}</p>}
        {runs.length > 0 && (
          <table className="exec-table" style={{ marginTop: 12 }}>
            <thead><tr><th>Shadow ID</th><th>Config</th><th>Acceptance</th><th>Cost</th><th>Latency</th><th>Run At</th></tr></thead>
            <tbody>
              {runs.map(r => (
                <tr key={r.id}>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.68rem' }}>{r.id.slice(0, 8)}…</td>
                  <td style={{ fontSize: '0.72rem', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.config_json}</td>
                  <td>
                    <span className={`badge badge--${r.acceptance === 'accepted' ? 'green' : r.acceptance === 'rejected' ? 'red' : 'yellow'}`}>
                      {r.acceptance}
                    </span>
                  </td>
                  <td>${r.cost_usd.toFixed(4)}</td>
                  <td>{r.latency_ms ? `${r.latency_ms}ms` : '—'}</td>
                  <td style={{ fontSize: '0.7rem' }}>{fmtDate(r.run_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {runs.length === 0 && primaryId && !loading && (
          <p style={{ color: '#64748b', fontSize: '0.8rem', marginTop: 8 }}>No shadow runs found for this primary.</p>
        )}
      </div>

      <div className="exec-panel">
        <h3>📊 Counterfactual Report</h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 10 }}>
          Compare primary vs shadow acceptance rates to see if different configurations would have performed better.
        </p>
        <button className="exec-btn exec-btn--outline" onClick={loadCounterfactual} disabled={loading}>
          {loading ? 'Analyzing…' : 'Generate Counterfactual Report →'}
        </button>
        {report && (
          <div style={{ marginTop: 12 }}>
            <div className="sim-grid">
              <div className="sim-card"><div className="sim-card__label">Primary Accept</div><div className="sim-card__value">{(report.primary_acceptance_rate * 100).toFixed(0)}%</div></div>
              <div className="sim-card"><div className="sim-card__label">Shadow Accept</div><div className="sim-card__value">{(report.shadow_acceptance_rate * 100).toFixed(0)}%</div></div>
              <div className="sim-card"><div className="sim-card__label">Cost Delta</div><div className="sim-card__value">${report.cost_delta_usd.toFixed(4)}</div></div>
              <div className="sim-card"><div className="sim-card__label">Runs Analyzed</div><div className="sim-card__value">{report.run_count}</div></div>
            </div>
            {report.recommendation && (
              <div style={{ marginTop: 10, padding: '8px 12px', background: '#1e293b', borderRadius: 6, fontSize: '0.8rem', color: '#94a3b8' }}>
                💡 {report.recommendation}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
