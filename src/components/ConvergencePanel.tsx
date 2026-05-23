// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I11 — Convergence Verification Layer Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface ConvergenceCheck {
  id: string;
  trace_id: string;
  task_intent: string;
  agent_count: number;
  agreement_score: number;    // 0–100
  verdict: string;            // converged|partial|diverged|pending
  divergence_points: string;  // JSON array
  verifier_verdict: string | null;
  user_action: string | null; // accepted|overridden|dismissed
  checked_at: string;
}

interface ConvergenceSummary {
  total_checks: number;
  converged_count: number;
  partial_count: number;
  diverged_count: number;
  avg_agreement_score: number;
  verifier_invocations: number;
}

const VERDICT_COLORS: Record<string, string> = {
  converged: '#4ade80',
  partial: '#fbbf24',
  diverged: '#f87171',
  pending: '#94a3b8',
};

export default function ConvergencePanel() {
  const [summary, setSummary] = useState<ConvergenceSummary | null>(null);
  const [checks, setChecks] = useState<ConvergenceCheck[]>([]);
  const [selected, setSelected] = useState<ConvergenceCheck | null>(null);
  const [verdictFilter, setVerdictFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => { load(); }, []);

  async function load() {
    setLoading(true);
    try {
      const s = await invoke<ConvergenceSummary>('get_convergence_summary');
      setSummary(s);
      const c = await invoke<ConvergenceCheck[]>('list_convergence_checks', {
        limit: 30,
        verdictFilter: verdictFilter || null,
      });
      setChecks(c);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  async function setUserAction(id: string, action: string) {
    try {
      await invoke('update_convergence_user_action', { checkId: id, userAction: action });
      await load();
      setSelected(null);
    } catch (e) { setErr(String(e)); }
  }

  function fmtDate(s: string) { try { return new Date(s).toLocaleString(); } catch { return s; } }
  function parseDivergence(json: string): string[] {
    try { return JSON.parse(json); } catch { return []; }
  }

  const filtered = verdictFilter ? checks.filter(c => c.verdict === verdictFilter) : checks;

  return (
    <div>
      <div className="exec-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>🔬 Convergence Verification Layer</h3>
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={load} disabled={loading}>
            {loading ? '…' : '↺ Refresh'}
          </button>
        </div>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 14 }}>
          Checks structural agreement across multi-agent outputs before committing to schema, auth, or API changes.
          Agreement ≥ 85 → proceed. 60–84 → confirm. &lt;60 → verifier swarm.
        </p>

        {summary ? (
          <div className="sim-grid">
            <div className="sim-card"><div className="sim-card__label">Total Checks</div><div className="sim-card__value">{summary.total_checks}</div></div>
            <div className="sim-card"><div className="sim-card__label">Converged</div><div className="sim-card__value" style={{ color: '#4ade80' }}>{summary.converged_count}</div></div>
            <div className="sim-card"><div className="sim-card__label">Partial</div><div className="sim-card__value" style={{ color: '#fbbf24' }}>{summary.partial_count}</div></div>
            <div className="sim-card"><div className="sim-card__label">Diverged</div><div className="sim-card__value" style={{ color: '#f87171' }}>{summary.diverged_count}</div></div>
            <div className="sim-card"><div className="sim-card__label">Avg Agreement</div><div className="sim-card__value">{summary.avg_agreement_score?.toFixed(0) ?? '—'}</div></div>
            <div className="sim-card"><div className="sim-card__label">Verifier Runs</div><div className="sim-card__value">{summary.verifier_invocations}</div></div>
          </div>
        ) : (
          <p style={{ color: '#94a3b8', fontSize: '0.8rem' }}>
            No convergence checks yet. Checks run automatically on multi-agent swarms touching auth, migrations, or API surfaces.
          </p>
        )}
      </div>

      {err && <p style={{ color: '#f87171', fontSize: '0.8rem', padding: '0 4px' }}>{err}</p>}

      {checks.length > 0 && (
        <div className="exec-panel">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>Recent Checks</h3>
            <select
              className="exec-input"
              style={{ maxWidth: 150 }}
              value={verdictFilter}
              onChange={e => { setVerdictFilter(e.target.value); }}
            >
              <option value="">All verdicts</option>
              <option value="converged">Converged</option>
              <option value="partial">Partial</option>
              <option value="diverged">Diverged</option>
            </select>
          </div>
          <table className="exec-table">
            <thead>
              <tr>
                <th>Task</th><th>Agents</th><th>Score</th><th>Verdict</th><th>User Action</th><th>Checked</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(c => (
                <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => setSelected(selected?.id === c.id ? null : c)}>
                  <td style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: '0.78rem' }}>
                    {c.task_intent}
                  </td>
                  <td>{c.agent_count}</td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div style={{ height: 4, width: 50, background: '#1e293b', borderRadius: 2, overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${c.agreement_score}%`, background: VERDICT_COLORS[c.verdict] }} />
                      </div>
                      <span style={{ fontSize: '0.72rem', color: VERDICT_COLORS[c.verdict] }}>{c.agreement_score.toFixed(0)}</span>
                    </div>
                  </td>
                  <td><span style={{ color: VERDICT_COLORS[c.verdict], fontSize: '0.78rem' }}>{c.verdict}</span></td>
                  <td style={{ fontSize: '0.72rem', color: '#64748b' }}>{c.user_action ?? '—'}</td>
                  <td style={{ fontSize: '0.7rem', color: '#475569' }}>{fmtDate(c.checked_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <div className="exec-panel" style={{ borderColor: VERDICT_COLORS[selected.verdict] }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <h3 style={{ margin: 0, color: VERDICT_COLORS[selected.verdict] }}>
              {selected.verdict.toUpperCase()} — {selected.agreement_score.toFixed(0)}/100
            </h3>
            <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setSelected(null)}>×</button>
          </div>
          <p style={{ fontSize: '0.8rem', marginBottom: 8 }}><strong>Task:</strong> {selected.task_intent}</p>
          <p style={{ fontSize: '0.78rem', color: '#64748b', marginBottom: 8 }}>
            {selected.agent_count} agent(s) · Trace: {selected.trace_id.slice(0, 16)}… · {fmtDate(selected.checked_at)}
          </p>

          {parseDivergence(selected.divergence_points).length > 0 && (
            <>
              <p style={{ fontSize: '0.78rem', fontWeight: 600, color: '#fbbf24', marginBottom: 4 }}>⚠ Divergence Points</p>
              <ul style={{ fontSize: '0.78rem', paddingLeft: 18, color: '#94a3b8', marginBottom: 10 }}>
                {parseDivergence(selected.divergence_points).map((d, i) => <li key={i}>{d}</li>)}
              </ul>
            </>
          )}

          {selected.verifier_verdict && (
            <div style={{ padding: '8px 12px', background: '#1e293b', borderRadius: 6, marginBottom: 10 }}>
              <p style={{ fontSize: '0.72rem', color: '#64748b', marginBottom: 4 }}>Verifier Verdict</p>
              <p style={{ fontSize: '0.78rem' }}>{selected.verifier_verdict}</p>
            </div>
          )}

          {!selected.user_action && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setUserAction(selected.id, 'accepted')}>
                Accept Recommendation
              </button>
              <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setUserAction(selected.id, 'overridden')}>
                Override
              </button>
              <button className="exec-btn exec-btn--outline exec-btn--sm" style={{ color: '#64748b' }} onClick={() => setUserAction(selected.id, 'dismissed')}>
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
