// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O1 — Intent Decomposer + Parallel Router Panel
// ================================================
// Shows the decomposition catalog and lets users preview how any prompt will
// be split into parallel sub-tasks, each routed to the historically best model
// for that specific skill dimension.

import React, { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ────────────────────────────────────────────────────────────────────

interface SubtaskDef {
  id:              string;
  label:           string;
  prompt_template: string;
  preferred_skill: string;
  max_tokens:      number;
}

interface CatalogEntry {
  id:                 string;
  intent_type:        string;
  label:              string;
  description:        string;
  subtasks:           SubtaskDef[];
  merger_type:        string;
  fallback_type:      string;
  min_context_tokens: number;
  enabled:            boolean;
  created_at:         string;
  updated_at:         string;
}

interface SubtaskAssignment {
  subtask_id:       string;
  subtask_label:    string;
  prompt:           string;
  preferred_skill:  string;
  assigned_model:   string | null;
  model_acceptance: number | null;
  model_run_count:  number | null;
  routing_reason:   string;
  max_tokens:       number;
}

interface DecompositionResult {
  run_id:          string;
  intent_type:     string;
  assignments:     SubtaskAssignment[];
  merger_type:     string;
  original_tokens: number;
  subtask_count:   number;
}

interface DecompositionStats {
  total_runs:     number;
  unique_intents: number;
  avg_subtasks:   number;
  top_intent:     string | null;
  model_diversity: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function mergerBadge(t: string): string {
  switch (t) {
    case 'structured-synthesis': return '📋 Structured';
    case 'sequential':           return '🔗 Sequential';
    case 'consensus':            return '🤝 Consensus';
    default:                     return t;
  }
}

function mergerColor(t: string): string {
  switch (t) {
    case 'structured-synthesis': return '#6366f1';
    case 'sequential':           return '#f59e0b';
    case 'consensus':            return '#22c55e';
    default:                     return '#64748b';
  }
}

function skillColor(skill: string): string {
  if (skill.includes('review')) return '#8b5cf6';
  if (skill.includes('code') || skill.includes('generat')) return '#3b82f6';
  if (skill.includes('analy')) return '#f59e0b';
  return '#64748b';
}

function acceptancePct(v: number | null): string {
  return v != null ? `${(v * 100).toFixed(0)}%` : '—';
}

// ─── Stat Card ────────────────────────────────────────────────────────────────

function StatCard({ label, value, color = '#e2e8f0' }: { label: string; value: string; color?: string }) {
  return (
    <div style={{ background: '#1e293b', borderRadius: 8, padding: '10px 14px', border: '1px solid #334155' }}>
      <div style={{ fontSize: 11, color: '#64748b', marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color }}>{value}</div>
    </div>
  );
}

// ─── Subtask Assignment Card ──────────────────────────────────────────────────

function AssignmentCard({ a, index }: { a: SubtaskAssignment; index: number }) {
  const [showPrompt, setShowPrompt] = useState(false);

  return (
    <div style={{
      background: '#0f172a', borderRadius: 6,
      border: '1px solid #1e293b', padding: '10px 12px',
    }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 6 }}>
        <span style={{
          background: '#1e293b', borderRadius: 4,
          padding: '1px 7px', fontSize: 10, color: '#94a3b8',
          fontFamily: 'monospace', flexShrink: 0,
        }}>
          #{index + 1}
        </span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', marginBottom: 2 }}>
            {a.subtask_label}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span style={{
              background: skillColor(a.preferred_skill) + '20',
              border: `1px solid ${skillColor(a.preferred_skill)}40`,
              borderRadius: 3, padding: '1px 6px', fontSize: 10,
              color: skillColor(a.preferred_skill),
            }}>
              {a.preferred_skill}
            </span>
            <span style={{
              background: '#1e293b', borderRadius: 3,
              padding: '1px 6px', fontSize: 10, color: '#64748b',
            }}>
              max {a.max_tokens.toLocaleString()} tok
            </span>
          </div>
        </div>

        {/* Model assignment */}
        <div style={{ flexShrink: 0, textAlign: 'right' }}>
          {a.assigned_model ? (
            <>
              <div style={{ fontSize: 11, fontWeight: 600, color: '#93c5fd', marginBottom: 1 }}>
                {a.assigned_model.length > 30
                  ? a.assigned_model.slice(0, 28) + '…'
                  : a.assigned_model}
              </div>
              <div style={{ fontSize: 10, color: '#64748b' }}>
                {acceptancePct(a.model_acceptance)}
                {a.model_run_count != null ? ` · ${a.model_run_count} runs` : ''}
              </div>
            </>
          ) : (
            <div style={{ fontSize: 11, color: '#475569' }}>No model data yet</div>
          )}
        </div>
      </div>

      {/* Routing reason */}
      <div style={{ fontSize: 10, color: '#475569', marginBottom: 6 }}>
        📍 {a.routing_reason}
      </div>

      {/* Prompt preview toggle */}
      <button
        onClick={() => setShowPrompt(s => !s)}
        style={{
          background: 'transparent', color: '#475569',
          border: '1px solid #1e293b', borderRadius: 4,
          padding: '2px 8px', fontSize: 10, cursor: 'pointer',
        }}
      >
        {showPrompt ? '▲ Hide prompt' : '▼ Show prompt'}
      </button>

      {showPrompt && (
        <pre style={{
          marginTop: 6, padding: '8px 10px',
          background: '#0a0f1a', border: '1px solid #1e293b',
          borderRadius: 4, fontSize: 10, color: '#86efac',
          whiteSpace: 'pre-wrap', fontFamily: 'monospace',
          maxHeight: 200, overflowY: 'auto',
        }}>
          {a.prompt}
        </pre>
      )}
    </div>
  );
}

// ─── Catalog Entry Card ───────────────────────────────────────────────────────

interface CatalogCardProps {
  entry:      CatalogEntry;
  onRefresh:  () => void;
}

function CatalogCard({ entry, onRefresh }: CatalogCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [editing,  setEditing]  = useState<number | null>(null);
  const [editSub,  setEditSub]  = useState<SubtaskDef | null>(null);
  const [busy,     setBusy]     = useState(false);
  const [error,    setError]    = useState<string | null>(null);

  const mc = mergerColor(entry.merger_type);

  async function toggle() {
    setBusy(true);
    try {
      await invoke('upsert_decomposition_entry', {
        entry: { ...entry, enabled: !entry.enabled },
      });
      onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveSubtask(idx: number) {
    if (!editSub) return;
    setBusy(true);
    try {
      const newSubs = entry.subtasks.map((s, i) => i === idx ? editSub : s);
      await invoke('upsert_decomposition_entry', {
        entry: { ...entry, subtasks: newSubs },
      });
      setEditing(null);
      setEditSub(null);
      onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{
      background: '#1e293b', borderRadius: 8,
      border: `1px solid ${entry.enabled ? '#334155' : '#1e293b'}`,
      padding: '12px 14px',
      opacity: entry.enabled ? 1 : 0.65,
    }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 6 }}>
        <div style={{ flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: '#e2e8f0' }}>
              {entry.label}
            </span>
            <span style={{
              background: mc + '20', border: `1px solid ${mc}40`,
              borderRadius: 3, padding: '1px 6px', fontSize: 10, color: mc,
            }}>
              {mergerBadge(entry.merger_type)}
            </span>
            <span style={{
              background: entry.enabled ? '#052e16' : '#1c1917',
              border: `1px solid ${entry.enabled ? '#16a34a40' : '#44403c40'}`,
              borderRadius: 3, padding: '1px 6px', fontSize: 10,
              color: entry.enabled ? '#86efac' : '#94a3b8',
            }}>
              {entry.enabled ? '● Active' : '○ Off'}
            </span>
          </div>
          <div style={{ fontSize: 11, color: '#64748b' }}>
            {entry.description}
          </div>
          <div style={{ fontSize: 10, color: '#475569', marginTop: 3 }}>
            {entry.subtasks.length} subtask{entry.subtasks.length !== 1 ? 's' : ''} ·{' '}
            min {entry.min_context_tokens} tokens to decompose ·{' '}
            fallback: {entry.fallback_type}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button
            onClick={toggle}
            disabled={busy}
            style={{
              background: entry.enabled ? '#1c1917' : '#052e16',
              color: entry.enabled ? '#94a3b8' : '#86efac',
              border: `1px solid ${entry.enabled ? '#44403c40' : '#16a34a40'}`,
              borderRadius: 5, padding: '3px 9px', fontSize: 11, cursor: 'pointer',
            }}
          >
            {entry.enabled ? '⏸ Disable' : '▶ Enable'}
          </button>
          <button
            onClick={() => setExpanded(e => !e)}
            style={{
              background: '#334155', color: '#e2e8f0',
              border: '1px solid #475569', borderRadius: 5,
              padding: '3px 9px', fontSize: 11, cursor: 'pointer',
            }}
          >
            {expanded ? '▲ Collapse' : '▼ Subtasks'}
          </button>
        </div>
      </div>

      {error && (
        <div style={{
          background: '#450a0a', borderRadius: 6, padding: '5px 10px',
          marginBottom: 8, fontSize: 11, color: '#fca5a5',
        }}>
          ❌ {error}
        </div>
      )}

      {/* Subtask list */}
      {expanded && (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {entry.subtasks.map((sub, idx) => (
            <div key={sub.id} style={{
              background: '#0f172a', borderRadius: 6,
              border: '1px solid #1e293b', padding: '8px 10px',
            }}>
              {editing === idx && editSub ? (
                <div>
                  <div style={{ marginBottom: 6, display: 'flex', gap: 6 }}>
                    <input
                      value={editSub.label}
                      onChange={e => setEditSub({ ...editSub, label: e.target.value })}
                      placeholder="Label"
                      style={inputStyle}
                    />
                    <input
                      value={editSub.preferred_skill}
                      onChange={e => setEditSub({ ...editSub, preferred_skill: e.target.value })}
                      placeholder="Skill"
                      style={{ ...inputStyle, width: 130 }}
                    />
                    <input
                      type="number"
                      value={editSub.max_tokens}
                      onChange={e => setEditSub({ ...editSub, max_tokens: Number(e.target.value) })}
                      placeholder="Max tokens"
                      style={{ ...inputStyle, width: 100 }}
                    />
                  </div>
                  <textarea
                    value={editSub.prompt_template}
                    onChange={e => setEditSub({ ...editSub, prompt_template: e.target.value })}
                    rows={6}
                    style={{
                      width: '100%', background: '#1e293b', color: '#e2e8f0',
                      border: '1px solid #475569', borderRadius: 4,
                      padding: '6px 8px', fontSize: 11, fontFamily: 'monospace',
                      boxSizing: 'border-box', resize: 'vertical',
                    }}
                  />
                  <div style={{ marginTop: 6, display: 'flex', gap: 6 }}>
                    <button onClick={() => saveSubtask(idx)} style={btnStyle('#052e16', '#86efac')}>Save</button>
                    <button onClick={() => { setEditing(null); setEditSub(null); }} style={btnStyle('#1e293b', '#94a3b8')}>Cancel</button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#e2e8f0' }}>{sub.label}</span>
                      <span style={{
                        background: skillColor(sub.preferred_skill) + '20',
                        borderRadius: 3, padding: '1px 5px', fontSize: 10,
                        color: skillColor(sub.preferred_skill),
                      }}>
                        {sub.preferred_skill}
                      </span>
                      <span style={{ fontSize: 10, color: '#475569' }}>max {sub.max_tokens.toLocaleString()} tok</span>
                    </div>
                    <div style={{
                      fontSize: 10, color: '#64748b', fontFamily: 'monospace',
                      whiteSpace: 'pre-wrap', maxHeight: 60, overflow: 'hidden',
                    }}>
                      {sub.prompt_template.slice(0, 180)}{sub.prompt_template.length > 180 ? '…' : ''}
                    </div>
                  </div>
                  <button
                    onClick={() => { setEditing(idx); setEditSub({ ...sub }); }}
                    style={{
                      background: 'transparent', color: '#475569',
                      border: '1px solid #1e293b', borderRadius: 4,
                      padding: '2px 7px', fontSize: 10, cursor: 'pointer', flexShrink: 0,
                    }}
                  >
                    ✏️
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  flex: 1, background: '#1e293b', color: '#e2e8f0',
  border: '1px solid #475569', borderRadius: 4,
  padding: '4px 7px', fontSize: 12,
};

function btnStyle(bg: string, color: string): React.CSSProperties {
  return {
    background: bg, color, border: `1px solid ${color}40`,
    borderRadius: 4, padding: '4px 10px', fontSize: 11, cursor: 'pointer',
  };
}

// ─── Decompose Playground ─────────────────────────────────────────────────────

function DecomposePLayground({ catalog }: { catalog: CatalogEntry[] }) {
  const [intentType, setIntentType] = useState('');
  const [prompt,     setPrompt]     = useState('');
  const [result,     setResult]     = useState<DecompositionResult | null>(null);
  const [running,    setRunning]    = useState(false);
  const [error,      setError]      = useState<string | null>(null);

  const enabled = catalog.filter(c => c.enabled);

  useEffect(() => {
    if (enabled.length > 0 && !intentType) {
      setIntentType(enabled[0].intent_type);
    }
  }, [enabled, intentType]);

  async function run() {
    if (!intentType || !prompt.trim()) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const r = await invoke<DecompositionResult>('decompose_intent', {
        intentType,
        userPrompt: prompt.trim(),
        sessionId:  null,
      });
      setResult(r);
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div style={{
      background: '#0f172a', border: '1px solid #1e293b',
      borderRadius: 8, padding: '14px', marginBottom: 16,
    }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: '#e2e8f0', marginBottom: 10 }}>
        🔬 Decomposition Playground
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
        <select
          value={intentType}
          onChange={e => setIntentType(e.target.value)}
          style={{
            background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155',
            borderRadius: 5, padding: '5px 8px', fontSize: 12, minWidth: 160,
          }}
        >
          {enabled.map(c => (
            <option key={c.intent_type} value={c.intent_type}>{c.label}</option>
          ))}
        </select>
        <button
          onClick={run}
          disabled={running || !prompt.trim() || !intentType}
          style={{
            background: running || !prompt.trim() ? '#1e293b' : '#6366f1',
            color: running || !prompt.trim() ? '#64748b' : '#fff',
            border: 'none', borderRadius: 6,
            padding: '5px 14px', fontSize: 12, cursor: running ? 'not-allowed' : 'pointer',
            fontWeight: 600,
          }}
        >
          {running ? '⏳ Decomposing…' : '⚡ Decompose'}
        </button>
      </div>

      <textarea
        value={prompt}
        onChange={e => setPrompt(e.target.value)}
        placeholder="Paste your prompt here to see how it will be split into parallel sub-tasks and which model will handle each…"
        rows={4}
        style={{
          width: '100%', background: '#1e293b', color: '#e2e8f0',
          border: '1px solid #334155', borderRadius: 6,
          padding: '8px 10px', fontSize: 12, fontFamily: 'inherit',
          boxSizing: 'border-box', resize: 'vertical',
        }}
      />

      {error && (
        <div style={{
          background: '#450a0a', borderRadius: 6, padding: '6px 10px',
          marginTop: 8, fontSize: 11, color: '#fca5a5',
        }}>
          ❌ {error}
        </div>
      )}

      {result && (
        <div style={{ marginTop: 12 }}>
          <div style={{
            display: 'flex', gap: 12, fontSize: 11, color: '#86efac',
            marginBottom: 10, flexWrap: 'wrap',
          }}>
            <span>✅ {result.subtask_count} sub-tasks</span>
            <span>📄 ~{result.original_tokens} tokens original</span>
            <span style={{ color: mergerColor(result.merger_type) }}>
              {mergerBadge(result.merger_type)} merger
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {result.assignments.map((a, i) => (
              <AssignmentCard key={a.subtask_id} a={a} index={i} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function IntentDecomposerPanel() {
  const [catalog,  setCatalog]  = useState<CatalogEntry[]>([]);
  const [stats,    setStats]    = useState<DecompositionStats | null>(null);
  const [loading,  setLoading]  = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error,    setError]    = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [c, s] = await Promise.all([
        invoke<CatalogEntry[]>('get_decomposition_catalog'),
        invoke<DecompositionStats>('get_decomposition_stats', { days: 30 }),
      ]);
      setCatalog(c);
      setStats(s);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function resetCatalog() {
    if (!window.confirm('Reset the decomposition catalog to built-in defaults? All user edits will be lost.')) return;
    setResetting(true);
    try {
      await invoke('reset_decomposition_catalog');
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setResetting(false);
    }
  }

  const activeCount = catalog.filter(c => c.enabled).length;
  const totalSubs   = catalog.reduce((s, c) => s + c.subtasks.length, 0);

  return (
    <div style={{ padding: '16px', color: '#e2e8f0', fontFamily: 'inherit' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>⚡ Intent Decomposer + Parallel Router</h3>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
            Complex requests split into optimal parallel sub-tasks — each routed to the best model for that dimension
          </p>
        </div>
        <button
          onClick={resetCatalog}
          disabled={resetting}
          style={{
            background: 'transparent', color: '#ef4444',
            border: '1px solid #ef444440', borderRadius: 5,
            padding: '5px 12px', fontSize: 11, cursor: 'pointer',
          }}
        >
          {resetting ? '⏳ Resetting…' : '↺ Reset Catalog'}
        </button>
      </div>

      {error && (
        <div style={{
          background: '#450a0a', border: '1px solid #991b1b',
          borderRadius: 8, padding: '8px 12px', marginBottom: 14,
          fontSize: 12, color: '#fca5a5',
        }}>
          ❌ {error}
        </div>
      )}

      {/* Stats */}
      {stats && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 16 }}>
          <StatCard label="Intent Types"    value={String(catalog.length)} />
          <StatCard label="Active"          value={String(activeCount)}  color="#22c55e" />
          <StatCard label="Total Subtasks"  value={String(totalSubs)}    color="#6366f1" />
          <StatCard label="Runs (30d)"      value={String(stats.total_runs)} color="#93c5fd" />
          <StatCard label="Avg Subtasks"    value={stats.avg_subtasks > 0 ? stats.avg_subtasks.toFixed(1) : '—'} />
          <StatCard
            label="Top Intent"
            value={stats.top_intent
              ? catalog.find(c => c.intent_type === stats.top_intent)?.label ?? stats.top_intent
              : '—'}
            color="#fbbf24"
          />
        </div>
      )}

      {/* Playground */}
      {catalog.filter(c => c.enabled).length > 0 && (
        <DecomposePLayground catalog={catalog} />
      )}

      {/* Catalog */}
      {loading ? (
        <div style={{ textAlign: 'center', color: '#64748b', fontSize: 13, padding: 24 }}>
          ⏳ Loading catalog…
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {catalog.map(entry => (
            <CatalogCard key={entry.id} entry={entry} onRefresh={load} />
          ))}
        </div>
      )}

      {/* How it works */}
      <div style={{
        marginTop: 20, padding: '10px 14px',
        background: '#0f172a', borderRadius: 8, border: '1px solid #1e293b',
        fontSize: 11, color: '#64748b', lineHeight: 1.8,
      }}>
        <strong style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>How decomposition works</strong>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <span><span style={{ color: '#6366f1' }}>1. Catalog lookup</span> — intent type matched to a decomposition template</span>
          <span><span style={{ color: '#6366f1' }}>2. Sub-task prompts</span> — each subtask gets its own focused prompt (non-overlapping)</span>
          <span><span style={{ color: '#6366f1' }}>3. Model routing</span> — each subtask assigned to best historical model for that skill</span>
          <span><span style={{ color: '#6366f1' }}>4. Parallel execution</span> — all subtasks run simultaneously via the swarm engine</span>
          <span><span style={{ color: '#6366f1' }}>5. Merger</span> — structured synthesis, sequential chain, or consensus</span>
        </div>
        <div style={{ marginTop: 4 }}>
          Model routing uses real acceptance rates from your execution history (min 3 runs per model/skill).
          No model data yet? The best overall model is used as fallback.
        </div>
      </div>
    </div>
  );
}
