// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O5 — Adaptive Replanning Panel
// ================================
// Shows pending replans awaiting user approval, a plan diff viewer,
// and a history of past replan sessions.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ────────────────────────────────────────────────────────────────────

interface PlanStep {
  id: string;
  label: string;
  action: string;
  purpose: string;
  skill: string | null;
  step_type: 'original' | 'new' | 'replanned' | 'kept';
  status: 'pending' | 'running' | 'completed' | 'failed';
  sort_order: number;
}

interface ReplanSession {
  id: string;
  trace_session_id: string;
  original_steps: PlanStep[];
  completed_step_count: number;
  failed_step_id: string;
  failed_step_label: string;
  failure_reason: string;
  replanned_steps: PlanStep[] | null;
  replan_model: string | null;
  status: 'pending' | 'generating' | 'approved' | 'rejected';
  governance_check: 'pass' | 'blocked' | 'expanded_scope';
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ReplanStats {
  total_sessions: number;
  pending_approval: number;
  approved: number;
  rejected: number;
  llm_generated: number;
  rule_based: number;
  expanded_scope: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtDate(iso: string): string {
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

function shortId(id: string): string {
  return id.slice(0, 8) + '…';
}



function stepTypeLabel(t: string): string {
  switch (t) {
    case 'new':       return '🆕 New';
    case 'replanned': return '↩️ Replanned';
    case 'kept':      return '📌 Kept';
    default:          return '';
  }
}

function govBadge(gov: string): { label: string; color: string } {
  switch (gov) {
    case 'pass':           return { label: '✅ Pass', color: '#4ade80' };
    case 'expanded_scope': return { label: '⚠️ Expanded Scope', color: '#fbbf24' };
    case 'blocked':        return { label: '🚫 Blocked', color: '#f87171' };
    default:               return { label: gov, color: '#94a3b8' };
  }
}

function statusBadge(s: string): { label: string; color: string } {
  switch (s) {
    case 'pending':    return { label: '⏳ Awaiting Approval', color: '#fbbf24' };
    case 'generating': return { label: '⚙️ Generating…',      color: '#60a5fa' };
    case 'approved':   return { label: '✅ Approved',          color: '#4ade80' };
    case 'rejected':   return { label: '❌ Rejected',          color: '#f87171' };
    default:           return { label: s,                      color: '#94a3b8' };
  }
}

// ─── Plan Diff Viewer ─────────────────────────────────────────────────────────

function PlanDiffViewer({ session }: { session: ReplanSession }) {
  const completedIds = new Set(
    session.original_steps
      .slice(0, session.completed_step_count)
      .map(s => s.id)
  );

  return (
    <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
      {/* Original plan */}
      <div style={{ flex: '1 1 280px', minWidth: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: '#94a3b8', marginBottom: 8, textTransform: 'uppercase', letterSpacing: 1 }}>
          Original Plan
        </div>
        {session.original_steps.map(step => {
          const isCompleted = completedIds.has(step.id);
          const isFailed    = step.id === session.failed_step_id;
          const icon        = isFailed ? '✗' : isCompleted ? '✓' : '?';
          const iconColor   = isFailed ? '#f87171' : isCompleted ? '#4ade80' : '#94a3b8';
          const textColor   = isFailed ? '#f87171' : isCompleted ? '#4ade80' : '#e2e8f0';
          return (
            <div key={step.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 8, padding: '6px 10px', background: '#0f172a', borderRadius: 6, border: `1px solid ${isFailed ? '#7f1d1d' : '#1e293b'}` }}>
              <span style={{ fontFamily: 'monospace', color: iconColor, fontWeight: 700, minWidth: 16 }}>{icon}</span>
              <div>
                <div style={{ fontSize: 13, color: textColor, fontWeight: 500 }}>{step.label}</div>
                {step.purpose && <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{step.purpose}</div>}
                {isFailed && <div style={{ fontSize: 11, color: '#f87171', marginTop: 4 }}>Failure: {session.failure_reason}</div>}
              </div>
            </div>
          );
        })}
      </div>

      {/* Arrow */}
      <div style={{ display: 'flex', alignItems: 'center', fontSize: 24, color: '#60a5fa', padding: '0 4px' }}>→</div>

      {/* Replanned steps */}
      <div style={{ flex: '1 1 280px', minWidth: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: '#94a3b8', marginBottom: 8, textTransform: 'uppercase', letterSpacing: 1 }}>
          Adaptive Replan
        </div>
        {session.replanned_steps === null ? (
          <div style={{ color: '#64748b', fontSize: 13 }}>No replan generated yet.</div>
        ) : (
          session.replanned_steps.map(step => {
            const isKept = step.step_type === 'kept';
            const borderColor = isKept ? '#1e3a5f' : '#1e3a1f';
            const iconColor = isKept ? '#60a5fa' : '#4ade80';
            const icon = isKept ? '📌' : '→';
            return (
              <div key={step.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 8, padding: '6px 10px', background: '#0f172a', borderRadius: 6, border: `1px solid ${borderColor}` }}>
                <span style={{ fontFamily: 'monospace', color: iconColor, fontWeight: 700, minWidth: 16 }}>{icon}</span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13, color: '#e2e8f0', fontWeight: 500 }}>{step.label}</span>
                    {step.step_type !== 'original' && (
                      <span style={{ fontSize: 10, color: '#94a3b8', background: '#1e293b', padding: '1px 5px', borderRadius: 4 }}>
                        {stepTypeLabel(step.step_type)}
                      </span>
                    )}
                  </div>
                  {step.purpose && <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{step.purpose}</div>}
                  {step.skill && <div style={{ fontSize: 10, color: '#60a5fa', marginTop: 3 }}>Skill: {step.skill}</div>}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// ─── Pending Replan Card ──────────────────────────────────────────────────────

function PendingCard({
  session,
  onApprove,
  onReject,
  onGenerate,
}: {
  session: ReplanSession;
  onApprove: (id: string) => void;
  onReject:  (id: string) => void;
  onGenerate:(id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { label: statusLabel, color: statusColor } = statusBadge(session.status);
  const { label: govLabel,    color: govColor }    = govBadge(session.governance_check);
  const modelLabel = session.replan_model
    ? (session.replan_model === 'rule-based' ? '📐 Rule-based' : `🤖 ${session.replan_model}`)
    : null;

  return (
    <div style={{ background: '#0f172a', border: '1px solid #1e293b', borderRadius: 10, overflow: 'hidden', marginBottom: 16 }}>
      {/* Header */}
      <div style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', cursor: 'pointer', background: '#111827' }} onClick={() => setExpanded(e => !e)}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0', marginBottom: 2 }}>
            Failed: <span style={{ color: '#f87171' }}>{session.failed_step_label}</span>
          </div>
          <div style={{ fontSize: 11, color: '#64748b' }}>
            Session {shortId(session.id)} · {fmtDate(session.created_at)}
            {session.trace_session_id ? ` · Trace ${shortId(session.trace_session_id)}` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, color: statusColor, background: `${statusColor}22`, padding: '2px 8px', borderRadius: 12 }}>{statusLabel}</span>
          <span style={{ fontSize: 11, color: govColor, background: `${govColor}22`, padding: '2px 8px', borderRadius: 12 }}>{govLabel}</span>
          {modelLabel && <span style={{ fontSize: 11, color: '#94a3b8' }}>{modelLabel}</span>}
        </div>
        <span style={{ color: '#64748b', fontSize: 14 }}>{expanded ? '▲' : '▼'}</span>
      </div>

      {expanded && (
        <div style={{ padding: '16px' }}>
          {/* Failure reason */}
          <div style={{ background: '#1c1917', border: '1px solid #7f1d1d', borderRadius: 6, padding: '8px 12px', marginBottom: 16 }}>
            <div style={{ fontSize: 11, color: '#f87171', fontWeight: 600, marginBottom: 4 }}>⚠️ Failure Reason</div>
            <div style={{ fontSize: 12, color: '#fca5a5', fontFamily: 'monospace' }}>{session.failure_reason}</div>
          </div>

          {/* Plan diff */}
          <PlanDiffViewer session={session} />

          {/* Governance warning */}
          {session.governance_check === 'expanded_scope' && (
            <div style={{ background: '#1c1410', border: '1px solid #92400e', borderRadius: 6, padding: '10px 14px', marginTop: 12 }}>
              <div style={{ fontSize: 12, color: '#fbbf24', fontWeight: 600 }}>⚠️ Expanded Scope</div>
              <div style={{ fontSize: 12, color: '#d97706', marginTop: 4 }}>
                The replan introduces steps that use skills not present in your original Execution Contract. Review carefully before approving.
              </div>
            </div>
          )}
          {session.governance_check === 'blocked' && (
            <div style={{ background: '#1c0a0a', border: '1px solid #7f1d1d', borderRadius: 6, padding: '10px 14px', marginTop: 12 }}>
              <div style={{ fontSize: 12, color: '#f87171', fontWeight: 600 }}>🚫 Blocked</div>
              <div style={{ fontSize: 12, color: '#fca5a5', marginTop: 4 }}>
                The replan requests destructive or elevated permissions. This session cannot be approved as generated.
                Reject it or create a manual replan without the blocked steps.
              </div>
            </div>
          )}

          {/* Action buttons */}
          {(session.status === 'pending' || session.status === 'generating') && (
            <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
              {session.replanned_steps === null ? (
                <button
                  onClick={() => onGenerate(session.id)}
                  disabled={session.status === 'generating'}
                  style={{ padding: '8px 20px', background: '#1d4ed8', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}
                >
                  {session.status === 'generating' ? '⚙️ Generating…' : '⚡ Generate Replan'}
                </button>
              ) : (
                <>
                  <button
                    onClick={() => onApprove(session.id)}
                    disabled={session.governance_check === 'blocked'}
                    style={{ padding: '8px 20px', background: session.governance_check === 'blocked' ? '#374151' : '#15803d', color: '#fff', border: 'none', borderRadius: 6, cursor: session.governance_check === 'blocked' ? 'not-allowed' : 'pointer', fontSize: 13 }}
                  >
                    ✅ Approve Replan
                  </button>
                  <button
                    onClick={() => onGenerate(session.id)}
                    style={{ padding: '8px 20px', background: '#1e293b', color: '#94a3b8', border: '1px solid #334155', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}
                  >
                    🔄 Regenerate
                  </button>
                  <button
                    onClick={() => onReject(session.id)}
                    style={{ padding: '8px 20px', background: '#7f1d1d', color: '#fca5a5', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 13 }}
                  >
                    ❌ Reject & Abort
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── History Row ──────────────────────────────────────────────────────────────

function HistoryRow({ session, onClick }: { session: ReplanSession; onClick: () => void }) {
  const { label: statusLabel, color: statusColor } = statusBadge(session.status);
  return (
    <tr
      onClick={onClick}
      style={{ cursor: 'pointer', borderBottom: '1px solid #1e293b' }}
      onMouseEnter={e => (e.currentTarget.style.background = '#1e293b')}
      onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
    >
      <td style={{ padding: '8px 10px', fontSize: 11, color: '#64748b', fontFamily: 'monospace' }}>{shortId(session.id)}</td>
      <td style={{ padding: '8px 10px', fontSize: 12, color: '#f87171' }}>{session.failed_step_label || '—'}</td>
      <td style={{ padding: '8px 10px', fontSize: 12, color: '#94a3b8' }}>
        {session.replan_model === 'rule-based' ? '📐 Rule' : session.replan_model ? `🤖 ${session.replan_model}` : '—'}
      </td>
      <td style={{ padding: '8px 10px' }}>
        <span style={{ fontSize: 11, color: statusColor, background: `${statusColor}22`, padding: '2px 8px', borderRadius: 10 }}>{statusLabel}</span>
      </td>
      <td style={{ padding: '8px 10px', fontSize: 11, color: '#64748b' }}>{fmtDate(session.created_at)}</td>
    </tr>
  );
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function AdaptiveReplannerPanel() {
  const [stats,    setStats]    = useState<ReplanStats | null>(null);
  const [pending,  setPending]  = useState<ReplanSession[]>([]);
  const [history,  setHistory]  = useState<ReplanSession[]>([]);
  const [selected, setSelected] = useState<ReplanSession | null>(null);
  const [loading,  setLoading]  = useState(false);
  const [err,      setErr]      = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const [s, all] = await Promise.all([
        invoke<ReplanStats>('get_replan_stats'),
        invoke<ReplanSession[]>('list_replan_sessions', { limit: 100 }),
      ]);
      setStats(s);
      setPending(all.filter(r => r.status === 'pending' || r.status === 'generating'));
      setHistory(all.filter(r => r.status === 'approved' || r.status === 'rejected'));
    } catch (e: unknown) {
      setErr(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  async function handleGenerate(sessionId: string) {
    try {
      await invoke('generate_replan', { sessionId });
      await loadData();
    } catch (e: unknown) {
      setErr(String(e));
    }
  }

  async function handleApprove(sessionId: string) {
    try {
      await invoke('approve_replan', { sessionId });
      await loadData();
    } catch (e: unknown) {
      setErr(String(e));
    }
  }

  async function handleReject(sessionId: string) {
    try {
      await invoke('reject_replan', { sessionId });
      await loadData();
    } catch (e: unknown) {
      setErr(String(e));
    }
  }

  // ── Stat card helper ────────────────────────────────────────────────────────
  function StatCard({ label, value, color }: { label: string; value: number | string; color?: string }) {
    return (
      <div style={{ background: '#111827', border: '1px solid #1e293b', borderRadius: 8, padding: '12px 16px', flex: '1 1 120px', minWidth: 0 }}>
        <div style={{ fontSize: 22, fontWeight: 700, color: color ?? '#e2e8f0' }}>{value}</div>
        <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{label}</div>
      </div>
    );
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div style={{ padding: '24px 20px', color: '#e2e8f0' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>🔄 Adaptive Replanning</h2>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
            When a step fails, the system replans remaining steps and asks for your approval.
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
        <div style={{ background: '#1c0a0a', border: '1px solid #7f1d1d', borderRadius: 6, padding: '10px 14px', marginBottom: 16, fontSize: 13, color: '#fca5a5' }}>
          {err}
        </div>
      )}

      {/* Stats grid */}
      {stats && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 24 }}>
          <StatCard label="Total Sessions"    value={stats.total_sessions} />
          <StatCard label="Pending Approval"  value={stats.pending_approval}  color={stats.pending_approval > 0 ? '#fbbf24' : undefined} />
          <StatCard label="Approved"          value={stats.approved}          color="#4ade80" />
          <StatCard label="Rejected"          value={stats.rejected}          color="#f87171" />
          <StatCard label="LLM Generated"     value={stats.llm_generated}     color="#60a5fa" />
          <StatCard label="Rule-based"        value={stats.rule_based}        color="#94a3b8" />
          <StatCard label="Expanded Scope"    value={stats.expanded_scope}    color={stats.expanded_scope > 0 ? '#fbbf24' : undefined} />
        </div>
      )}

      {/* Pending replans */}
      <section style={{ marginBottom: 32 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: '#94a3b8', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
          ⏳ Pending Approval
          {pending.length > 0 && (
            <span style={{ fontSize: 11, background: '#fbbf2433', color: '#fbbf24', borderRadius: 10, padding: '1px 8px' }}>
              {pending.length}
            </span>
          )}
        </div>

        {pending.length === 0 ? (
          <div style={{ background: '#0f172a', border: '1px solid #1e293b', borderRadius: 8, padding: '20px', textAlign: 'center', color: '#64748b', fontSize: 13 }}>
            No replans awaiting approval. When a multi-step task step fails, a replan session will appear here.
          </div>
        ) : (
          pending.map(session => (
            <PendingCard
              key={session.id}
              session={session}
              onApprove={handleApprove}
              onReject={handleReject}
              onGenerate={handleGenerate}
            />
          ))
        )}
      </section>

      {/* History */}
      <section>
        <div style={{ fontSize: 14, fontWeight: 600, color: '#94a3b8', marginBottom: 12 }}>
          📋 Replan History
        </div>

        {history.length === 0 ? (
          <div style={{ background: '#0f172a', border: '1px solid #1e293b', borderRadius: 8, padding: '16px', textAlign: 'center', color: '#64748b', fontSize: 13 }}>
            No completed replan sessions yet.
          </div>
        ) : (
          <>
            <div style={{ background: '#0f172a', border: '1px solid #1e293b', borderRadius: 8, overflow: 'hidden' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #1e293b', background: '#111827' }}>
                    <th style={{ padding: '8px 10px', textAlign: 'left', fontSize: 11, color: '#64748b', fontWeight: 600 }}>ID</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', fontSize: 11, color: '#64748b', fontWeight: 600 }}>Failed Step</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', fontSize: 11, color: '#64748b', fontWeight: 600 }}>Model</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', fontSize: 11, color: '#64748b', fontWeight: 600 }}>Status</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', fontSize: 11, color: '#64748b', fontWeight: 600 }}>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map(session => (
                    <HistoryRow
                      key={session.id}
                      session={session}
                      onClick={() => setSelected(s => s?.id === session.id ? null : session)}
                    />
                  ))}
                </tbody>
              </table>
            </div>

            {/* Expanded detail for selected history row */}
            {selected && history.find(r => r.id === selected.id) && (
              <div style={{ marginTop: 16, background: '#0f172a', border: '1px solid #1e293b', borderRadius: 10, padding: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#e2e8f0' }}>
                    Plan Diff — {shortId(selected.id)}
                  </div>
                  <button
                    onClick={() => setSelected(null)}
                    style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', fontSize: 18 }}
                  >✕</button>
                </div>
                <PlanDiffViewer session={selected} />
                {selected.approved_at && (
                  <div style={{ marginTop: 12, fontSize: 11, color: '#64748b' }}>
                    Approved: {fmtDate(selected.approved_at)}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* How it works footer */}
      <details style={{ marginTop: 32 }}>
        <summary style={{ fontSize: 12, color: '#64748b', cursor: 'pointer', userSelect: 'none' }}>
          ℹ️ How Adaptive Replanning works
        </summary>
        <div style={{ fontSize: 12, color: '#64748b', marginTop: 12, lineHeight: 1.7, maxWidth: 680 }}>
          <strong style={{ color: '#94a3b8' }}>1. Failure detected</strong> — When a step in a multi-step task fails,
          the executor creates a replan session with the original plan, how many steps completed, which step
          failed, and why.<br />
          <strong style={{ color: '#94a3b8' }}>2. Replan generated</strong> — The system tries a fast local model
          (gemma3:1b, qwen2.5, etc.) to generate revised steps. If no model is available, a rule-based fallback
          inserts Diagnose → Retry steps before the remaining original steps.<br />
          <strong style={{ color: '#94a3b8' }}>3. Governance check</strong> — Each replanned step is checked
          against the original Execution Contract. Steps using skills not in the original plan trigger
          an Expanded Scope warning. Destructive skills are blocked entirely.<br />
          <strong style={{ color: '#94a3b8' }}>4. User decides</strong> — You see the original plan vs. the
          revised plan side by side. Approve to continue with the new path, or Reject to abort the task.<br />
          <strong style={{ color: '#94a3b8' }}>5. Audit trail</strong> — Every replan session is stored with
          the original steps, failure reason, replanned steps, model used, and your decision.
        </div>
      </details>
    </div>
  );
}
