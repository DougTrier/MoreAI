// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O6 — Speculative Execution Pipeline Panel
// ==========================================
// Shows hit/miss rates, active speculative pre-computations, configuration,
// and a log of recent executions.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ────────────────────────────────────────────────────────────────────

interface SpeculativeConfig {
  enabled: boolean;
  confidence_threshold: number;
  max_concurrent: number;
  ttl_secs: number;
  allowed_skills: string[];
}

interface SpeculativeExecution {
  id: string;
  trigger_id: string;
  trigger_type: string;
  context_fingerprint: string;
  predicted_action: string;
  skill: string;
  model_id: string;
  confidence: number;
  status: 'running' | 'ready' | 'hit' | 'miss' | 'expired';
  result_text: string | null;
  started_at: string;
  completed_at: string | null;
  hit_at: string | null;
  latency_ms: number | null;
  created_at: string;
}

interface SpeculativeStats {
  total: number;
  running: number;
  ready: number;
  hits: number;
  misses: number;
  expired: number;
  hit_rate_pct: number;
  avg_latency_ms: number | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const DEFAULT_SKILLS = ['code_review', 'analysis', 'documentation', 'summarize', 'explain', 'read_file', 'search'];

function fmtDate(iso: string): string {
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

function shortId(id: string): string {
  return id.slice(0, 8) + '…';
}

function statusBadge(s: string): { label: string; color: string } {
  switch (s) {
    case 'running': return { label: '⚙️ Running',  color: '#60a5fa' };
    case 'ready':   return { label: '✅ Ready',     color: '#4ade80' };
    case 'hit':     return { label: '🎯 Hit',       color: '#34d399' };
    case 'miss':    return { label: '↩️ Miss',      color: '#f87171' };
    case 'expired': return { label: '⏱️ Expired',   color: '#94a3b8' };
    default:        return { label: s,              color: '#64748b' };
  }
}

function confColor(c: number): string {
  if (c >= 0.85) return '#4ade80';
  if (c >= 0.70) return '#fbbf24';
  return '#f87171';
}

// ─── Config Card ──────────────────────────────────────────────────────────────

function ConfigCard({ config, onSave }: { config: SpeculativeConfig; onSave: (c: SpeculativeConfig) => void }) {
  const [local, setLocal]   = useState<SpeculativeConfig>(config);
  const [saving, setSaving] = useState(false);
  const [saved,  setSaved]  = useState(false);
  const [skillInput, setSkillInput] = useState('');

  useEffect(() => { setLocal(config); }, [config]);

  async function handleSave() {
    setSaving(true);
    try {
      await invoke('set_speculative_config', { config: local });
      onSave(local);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  }

  function addSkill() {
    const s = skillInput.trim().toLowerCase();
    if (s && !local.allowed_skills.includes(s)) {
      setLocal(l => ({ ...l, allowed_skills: [...l.allowed_skills, s] }));
    }
    setSkillInput('');
  }

  function removeSkill(skill: string) {
    setLocal(l => ({ ...l, allowed_skills: l.allowed_skills.filter(s => s !== skill) }));
  }

  return (
    <div style={{ background: '#111827', border: '1px solid #1e293b', borderRadius: 10, padding: '16px 20px', marginBottom: 24 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: '#e2e8f0', marginBottom: 16 }}>⚙️ Configuration</div>

      {/* Enable toggle */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, padding: '8px 12px', background: '#0f172a', borderRadius: 8 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 500, color: '#e2e8f0' }}>Speculative Execution</div>
          <div style={{ fontSize: 11, color: '#64748b' }}>Pre-compute likely next actions in the background</div>
        </div>
        <button
          onClick={() => setLocal(l => ({ ...l, enabled: !l.enabled }))}
          style={{ padding: '4px 14px', borderRadius: 20, border: 'none', cursor: 'pointer', fontWeight: 600, fontSize: 12, background: local.enabled ? '#15803d' : '#374151', color: local.enabled ? '#fff' : '#94a3b8' }}
        >
          {local.enabled ? 'ON' : 'OFF'}
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 12, marginBottom: 14 }}>
        {/* Confidence threshold */}
        <div>
          <label style={{ fontSize: 11, color: '#64748b', display: 'block', marginBottom: 4 }}>
            Confidence Threshold: <strong style={{ color: '#e2e8f0' }}>{(local.confidence_threshold * 100).toFixed(0)}%</strong>
          </label>
          <input
            type="range" min={0.5} max={0.99} step={0.01}
            value={local.confidence_threshold}
            onChange={e => setLocal(l => ({ ...l, confidence_threshold: parseFloat(e.target.value) }))}
            style={{ width: '100%', accentColor: '#3b82f6' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#475569' }}>
            <span>50% (aggressive)</span><span>99% (conservative)</span>
          </div>
        </div>

        {/* TTL */}
        <div>
          <label style={{ fontSize: 11, color: '#64748b', display: 'block', marginBottom: 4 }}>
            Result TTL: <strong style={{ color: '#e2e8f0' }}>{local.ttl_secs}s</strong>
          </label>
          <input
            type="range" min={30} max={300} step={10}
            value={local.ttl_secs}
            onChange={e => setLocal(l => ({ ...l, ttl_secs: parseInt(e.target.value) }))}
            style={{ width: '100%', accentColor: '#3b82f6' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#475569' }}>
            <span>30s</span><span>300s</span>
          </div>
        </div>

        {/* Max concurrent */}
        <div>
          <label style={{ fontSize: 11, color: '#64748b', display: 'block', marginBottom: 4 }}>
            Max Concurrent: <strong style={{ color: '#e2e8f0' }}>{local.max_concurrent}</strong>
          </label>
          <input
            type="range" min={1} max={5} step={1}
            value={local.max_concurrent}
            onChange={e => setLocal(l => ({ ...l, max_concurrent: parseInt(e.target.value) }))}
            style={{ width: '100%', accentColor: '#3b82f6' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#475569' }}>
            <span>1</span><span>5</span>
          </div>
        </div>
      </div>

      {/* Allowed skills */}
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11, color: '#64748b', marginBottom: 6 }}>Allowed Skills (Read-only / Internal tier only)</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
          {local.allowed_skills.map(skill => (
            <span key={skill} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, background: '#1e3a5f', color: '#93c5fd', padding: '3px 8px', borderRadius: 12 }}>
              {skill}
              <button onClick={() => removeSkill(skill)} style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', padding: '0 1px', fontSize: 11, lineHeight: 1 }}>✕</button>
            </span>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            value={skillInput}
            onChange={e => setSkillInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addSkill()}
            placeholder="add skill name…"
            style={{ flex: 1, padding: '5px 10px', background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', fontSize: 12 }}
          />
          <button onClick={addSkill} style={{ padding: '5px 12px', background: '#1e293b', border: '1px solid #334155', borderRadius: 6, color: '#94a3b8', cursor: 'pointer', fontSize: 12 }}>+ Add</button>
          <button
            onClick={() => setLocal(l => ({ ...l, allowed_skills: [...DEFAULT_SKILLS] }))}
            style={{ padding: '5px 12px', background: '#1e293b', border: '1px solid #334155', borderRadius: 6, color: '#94a3b8', cursor: 'pointer', fontSize: 12 }}
          >Reset defaults</button>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button
          onClick={handleSave}
          disabled={saving}
          style={{ padding: '7px 20px', background: saved ? '#15803d' : '#1d4ed8', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}
        >
          {saving ? 'Saving…' : saved ? '✓ Saved' : 'Save Config'}
        </button>
      </div>
    </div>
  );
}

// ─── Execution Row ────────────────────────────────────────────────────────────

function ExecutionRow({ exec, onClick }: { exec: SpeculativeExecution; onClick: () => void }) {
  const { label: statusLabel, color: statusColor } = statusBadge(exec.status);
  return (
    <tr
      onClick={onClick}
      style={{ cursor: 'pointer', borderBottom: '1px solid #1e293b' }}
      onMouseEnter={e => (e.currentTarget.style.background = '#1e293b')}
      onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
    >
      <td style={{ padding: '7px 10px', fontSize: 11, color: '#64748b', fontFamily: 'monospace' }}>{shortId(exec.id)}</td>
      <td style={{ padding: '7px 10px', fontSize: 12, color: '#e2e8f0', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{exec.predicted_action}</td>
      <td style={{ padding: '7px 10px', fontSize: 11, color: '#60a5fa' }}>{exec.skill || '—'}</td>
      <td style={{ padding: '7px 10px' }}>
        <span style={{ fontSize: 11, color: confColor(exec.confidence) }}>
          {(exec.confidence * 100).toFixed(0)}%
        </span>
      </td>
      <td style={{ padding: '7px 10px' }}>
        <span style={{ fontSize: 11, color: statusColor, background: `${statusColor}22`, padding: '2px 8px', borderRadius: 10 }}>{statusLabel}</span>
      </td>
      <td style={{ padding: '7px 10px', fontSize: 11, color: '#64748b' }}>
        {exec.latency_ms ? `${exec.latency_ms} ms` : '—'}
      </td>
      <td style={{ padding: '7px 10px', fontSize: 11, color: '#64748b' }}>{fmtDate(exec.created_at)}</td>
    </tr>
  );
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function SpeculativeExecutionPanel() {
  const [stats,     setStats]     = useState<SpeculativeStats | null>(null);
  const [config,    setConfig]    = useState<SpeculativeConfig | null>(null);
  const [execList,  setExecList]  = useState<SpeculativeExecution[]>([]);
  const [selected,  setSelected]  = useState<SpeculativeExecution | null>(null);
  const [loading,   setLoading]   = useState(false);
  const [err,       setErr]       = useState('');

  const loadData = useCallback(async () => {
    setLoading(true); setErr('');
    try {
      const [s, c, execs] = await Promise.all([
        invoke<SpeculativeStats>('get_speculative_stats'),
        invoke<SpeculativeConfig>('get_speculative_config'),
        invoke<SpeculativeExecution[]>('list_speculative_executions', { limit: 60 }),
      ]);
      setStats(s);
      setConfig(c);
      setExecList(execs);
    } catch (e: unknown) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  // Auto-refresh while any execution is running/ready
  const hasActive = execList.some(e => e.status === 'running' || e.status === 'ready');
  useEffect(() => {
    if (!hasActive) return;
    const id = setInterval(loadData, 3000);
    return () => clearInterval(id);
  }, [hasActive, loadData]);

  function StatCard({ label, value, color, sub }: { label: string; value: number | string; color?: string; sub?: string }) {
    return (
      <div style={{ background: '#111827', border: '1px solid #1e293b', borderRadius: 8, padding: '12px 16px', flex: '1 1 120px', minWidth: 0 }}>
        <div style={{ fontSize: 22, fontWeight: 700, color: color ?? '#e2e8f0' }}>{value}</div>
        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{label}</div>
        {sub && <div style={{ fontSize: 10, color: '#475569', marginTop: 1 }}>{sub}</div>}
      </div>
    );
  }

  const activeExecs  = execList.filter(e => e.status === 'running' || e.status === 'ready');

  return (
    <div style={{ padding: '24px 20px', color: '#e2e8f0' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>⚡ Speculative Execution</h2>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
            Pre-computes likely next actions while you review the current result. Instant results when predictions hit.
          </div>
        </div>
        <button
          onClick={loadData}
          disabled={loading}
          style={{ padding: '7px 16px', background: '#1e293b', border: '1px solid #334155', borderRadius: 6, color: '#94a3b8', cursor: 'pointer', fontSize: 13 }}
        >
          {loading ? 'Loading…' : '↺ Refresh'}
        </button>
      </div>

      {err && (
        <div style={{ background: '#1c0a0a', border: '1px solid #7f1d1d', borderRadius: 6, padding: '10px 14px', marginBottom: 16, fontSize: 13, color: '#fca5a5' }}>{err}</div>
      )}

      {/* Stats */}
      {stats && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 24 }}>
          <StatCard label="Total Speculative"  value={stats.total} />
          <StatCard label="Active"             value={stats.running + stats.ready}   color={stats.running + stats.ready > 0 ? '#60a5fa' : undefined} />
          <StatCard label="Hits"               value={stats.hits}                    color="#4ade80" />
          <StatCard label="Misses"             value={stats.misses}                  color="#f87171" />
          <StatCard label="Hit Rate"           value={`${stats.hit_rate_pct.toFixed(1)}%`} color={stats.hit_rate_pct >= 60 ? '#4ade80' : stats.hit_rate_pct >= 35 ? '#fbbf24' : '#94a3b8'} />
          <StatCard label="Avg Latency Saved"  value={stats.avg_latency_ms ? `${stats.avg_latency_ms} ms` : '—'} color="#60a5fa" sub="on hits" />
          <StatCard label="Expired"            value={stats.expired}                 color="#94a3b8" />
        </div>
      )}

      {/* Config */}
      {config && (
        <ConfigCard config={config} onSave={c => setConfig(c)} />
      )}

      {/* Active speculative executions */}
      {activeExecs.length > 0 && (
        <section style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: '#94a3b8', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
            ⚙️ In Flight
            <span style={{ fontSize: 11, background: '#60a5fa33', color: '#60a5fa', borderRadius: 10, padding: '1px 8px' }}>{activeExecs.length}</span>
          </div>
          {activeExecs.map(exec => {
            const { color: statusColor } = statusBadge(exec.status);
            return (
              <div key={exec.id} style={{ display: 'flex', alignItems: 'center', gap: 12, background: '#0f172a', border: `1px solid ${statusColor}44`, borderRadius: 8, padding: '10px 14px', marginBottom: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: '#e2e8f0', fontWeight: 500 }}>{exec.predicted_action}</div>
                  <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                    Skill: {exec.skill} · Model: {exec.model_id || 'resolving…'} · Confidence: <span style={{ color: confColor(exec.confidence) }}>{(exec.confidence * 100).toFixed(0)}%</span>
                  </div>
                </div>
                <span style={{ fontSize: 11, color: statusColor, background: `${statusColor}22`, padding: '3px 10px', borderRadius: 10 }}>
                  {exec.status === 'running' ? '⚙️ Computing…' : '✅ Ready'}
                </span>
              </div>
            );
          })}
        </section>
      )}

      {/* Execution log */}
      <section>
        <div style={{ fontSize: 14, fontWeight: 600, color: '#94a3b8', marginBottom: 10 }}>
          📋 Execution Log
        </div>

        {execList.length === 0 ? (
          <div style={{ background: '#0f172a', border: '1px solid #1e293b', borderRadius: 8, padding: '20px', textAlign: 'center', color: '#64748b', fontSize: 13 }}>
            No speculative executions yet. As you use the app and build up Execution DNA patterns,
            high-confidence predictions will trigger background pre-computation here.
          </div>
        ) : (
          <>
            <div style={{ background: '#0f172a', border: '1px solid #1e293b', borderRadius: 8, overflow: 'hidden' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #1e293b', background: '#111827' }}>
                    {['ID', 'Predicted Action', 'Skill', 'Confidence', 'Status', 'Latency', 'Created'].map(h => (
                      <th key={h} style={{ padding: '7px 10px', textAlign: 'left', fontSize: 11, color: '#64748b', fontWeight: 600 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {execList.map(exec => (
                    <ExecutionRow
                      key={exec.id}
                      exec={exec}
                      onClick={() => setSelected(s => s?.id === exec.id ? null : exec)}
                    />
                  ))}
                </tbody>
              </table>
            </div>

            {/* Detail view for selected row */}
            {selected && (
              <div style={{ marginTop: 16, background: '#0f172a', border: '1px solid #1e293b', borderRadius: 10, padding: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>
                    {selected.predicted_action} — {shortId(selected.id)}
                  </div>
                  <button onClick={() => setSelected(null)} style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', fontSize: 18 }}>✕</button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 8, marginBottom: 14 }}>
                  {[
                    ['Trigger Type',    selected.trigger_type || '—'],
                    ['Skill',           selected.skill || '—'],
                    ['Model',           selected.model_id || '—'],
                    ['Confidence',      `${(selected.confidence * 100).toFixed(1)}%`],
                    ['Latency',         selected.latency_ms ? `${selected.latency_ms} ms` : '—'],
                    ['Started',         fmtDate(selected.started_at)],
                    ['Completed',       selected.completed_at ? fmtDate(selected.completed_at) : '—'],
                    ['Hit at',          selected.hit_at ? fmtDate(selected.hit_at) : '—'],
                  ].map(([k, v]) => (
                    <div key={k} style={{ background: '#111827', borderRadius: 6, padding: '6px 10px' }}>
                      <div style={{ fontSize: 10, color: '#64748b' }}>{k}</div>
                      <div style={{ fontSize: 12, color: '#e2e8f0', marginTop: 1 }}>{v}</div>
                    </div>
                  ))}
                </div>

                {selected.result_text && (
                  <div>
                    <div style={{ fontSize: 11, color: '#64748b', marginBottom: 6 }}>Pre-computed Result</div>
                    <div style={{ background: '#111827', border: '1px solid #1e293b', borderRadius: 8, padding: '12px', fontSize: 12, color: '#cbd5e1', lineHeight: 1.7, whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto', fontFamily: 'monospace' }}>
                      {selected.result_text}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* How it works */}
      <details style={{ marginTop: 32 }}>
        <summary style={{ fontSize: 12, color: '#64748b', cursor: 'pointer', userSelect: 'none' }}>
          ℹ️ How Speculative Execution works
        </summary>
        <div style={{ fontSize: 12, color: '#64748b', marginTop: 12, lineHeight: 1.7, maxWidth: 680 }}>
          <strong style={{ color: '#94a3b8' }}>1. Pattern detection</strong> — Execution DNA (I1) records every action you take and builds a prediction model. After enough history, it identifies actions that reliably follow other actions with high confidence.<br />
          <strong style={{ color: '#94a3b8' }}>2. Background pre-computation</strong> — When a trigger fires with a prediction above your confidence threshold, a background Ollama inference call starts immediately — while you're still reviewing the current result.<br />
          <strong style={{ color: '#94a3b8' }}>3. Instant result on hit</strong> — If you take the predicted action before the result expires, you get the pre-computed answer instantly instead of waiting for inference.<br />
          <strong style={{ color: '#94a3b8' }}>4. Silent discard on miss</strong> — If you take a different action, the pre-computed result is discarded. No side effects, no visible impact.<br />
          <strong style={{ color: '#94a3b8' }}>5. Safety gates</strong> — Only read-only / internal-tier skills are eligible. Destructive skills (shell_exec, file_write, deploy, etc.) are permanently blocked from speculative execution regardless of confidence.
        </div>
      </details>
    </div>
  );
}
