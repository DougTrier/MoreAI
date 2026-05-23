// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I1 — Execution DNA Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface DNASummary {
  total_sequences: number;
  unique_triggers: number;
  top_trigger_type: string;
  avg_confidence: number;
  total_model_outcomes: number;
}

interface DNAPrediction {
  predicted_actions: string[];
  confidence: number;
  basis: string;
}

interface ModelRecommendation {
  model_id: string;
  acceptance_rate: number;
  run_count: number;
  avg_latency_ms: number;
}

export default function ExecutionDNAPanel() {
  const [summary, setSummary] = useState<DNASummary | null>(null);
  const [prediction, setPrediction] = useState<DNAPrediction | null>(null);
  const [recommendations, setRecommendations] = useState<ModelRecommendation[]>([]);
  const [intent, setIntent] = useState('');
  const [loading, setLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const s = await invoke<DNASummary>('get_dna_summary');
      setSummary(s);
    } catch (_) {}
    try {
      const r = await invoke<ModelRecommendation[]>('get_dna_model_recommendation', { intentHash: '' });
      setRecommendations(r);
    } catch (_) {}
  }

  async function handlePredict() {
    if (!intent) { setErr('Enter an intent to predict.'); return; }
    setLoading(true); setErr('');
    try {
      const p = await invoke<DNAPrediction>('predict_next_action', { currentIntent: intent, contextHash: '' });
      setPrediction(p);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  async function handleReset() {
    if (!confirm('Reset all Execution DNA data? This cannot be undone.')) return;
    setResetLoading(true);
    try {
      await invoke('reset_execution_dna');
      setMsg('DNA reset. Accumulation starts fresh.');
      setSummary(null);
      setRecommendations([]);
    } catch (e) { setErr(String(e)); }
    finally { setResetLoading(false); }
  }

  return (
    <div>
      {/* Summary */}
      <div className="exec-panel">
        <h3>🧬 Execution DNA — Summary</h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 12 }}>
          Behavioral fingerprint built from every CLI command, agent run, and swarm execution.
          Pre-stages context and model selection based on your workflow patterns.
        </p>
        {summary ? (
          <div className="sim-grid">
            <div className="sim-card"><div className="sim-card__label">Sequences</div><div className="sim-card__value">{summary.total_sequences}</div></div>
            <div className="sim-card"><div className="sim-card__label">Unique Triggers</div><div className="sim-card__value">{summary.unique_triggers}</div></div>
            <div className="sim-card"><div className="sim-card__label">Avg Confidence</div><div className="sim-card__value">{(summary.avg_confidence * 100).toFixed(0)}%</div></div>
            <div className="sim-card"><div className="sim-card__label">Model Outcomes</div><div className="sim-card__value">{summary.total_model_outcomes}</div></div>
          </div>
        ) : (
          <p style={{ color: '#94a3b8', fontSize: '0.8rem' }}>
            No DNA accumulated yet. DNA builds as you run agents, CLI commands, and swarms.
          </p>
        )}
      </div>

      {/* Model Recommendations */}
      {recommendations.length > 0 && (
        <div className="exec-panel">
          <h3>🏆 Model Recommendations by Intent</h3>
          <table className="exec-table">
            <thead><tr><th>Model</th><th>Acceptance</th><th>Runs</th><th>Avg Latency</th></tr></thead>
            <tbody>
              {recommendations.slice(0, 10).map(r => (
                <tr key={r.model_id}>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.72rem' }}>{r.model_id}</td>
                  <td>{(r.acceptance_rate * 100).toFixed(0)}%</td>
                  <td>{r.run_count}</td>
                  <td>{r.avg_latency_ms}ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Predict Next Action */}
      <div className="exec-panel">
        <h3>🔮 Predict Next Action</h3>
        <div className="exec-form-row">
          <input
            className="exec-input"
            placeholder="Describe current intent (e.g. 'code review', 'translation')"
            value={intent}
            onChange={e => setIntent(e.target.value)}
          />
          <button className="exec-btn" onClick={handlePredict} disabled={loading}>
            {loading ? 'Predicting…' : 'Predict →'}
          </button>
        </div>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginTop: 6 }}>{err}</p>}
        {prediction && (
          <div style={{ marginTop: 12 }}>
            <p style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
              Confidence: {(prediction.confidence * 100).toFixed(0)}% — {prediction.basis}
            </p>
            {prediction.predicted_actions.length > 0 ? (
              <ul style={{ fontSize: '0.8rem', paddingLeft: 16, marginTop: 6 }}>
                {prediction.predicted_actions.map((a, i) => <li key={i}>{a}</li>)}
              </ul>
            ) : (
              <p style={{ color: '#64748b', fontSize: '0.8rem' }}>No predictions yet — more runs needed.</p>
            )}
          </div>
        )}
      </div>

      {/* Reset */}
      <div className="exec-panel" style={{ borderColor: '#7f1d1d' }}>
        <h3 style={{ color: '#f87171' }}>⚠ Reset Execution DNA</h3>
        <p style={{ fontSize: '0.8rem', color: '#94a3b8', marginBottom: 10 }}>
          Clears all accumulated sequence patterns and model outcomes. DNA starts rebuilding immediately.
        </p>
        {msg && <p style={{ color: '#4ade80', fontSize: '0.8rem', marginBottom: 8 }}>{msg}</p>}
        <button className="exec-btn" style={{ background: '#7f1d1d' }} onClick={handleReset} disabled={resetLoading}>
          {resetLoading ? 'Resetting…' : 'Reset DNA'}
        </button>
      </div>
    </div>
  );
}
