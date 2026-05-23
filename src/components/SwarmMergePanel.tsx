// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O8 — Streaming Merge Pipeline Panel
// ======================================
// Shows the swarm synthesis building in real time as each model completes.
// Listens to stream:done events for the selected session and refreshes the
// merge view after each model finishes. Confidence indicators show how many
// models agree on each section.

import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';

interface MergeSection {
  text: string;
  agreement_count: number;
  total_models: number;
  confidence: number;
}

interface PartialMerge {
  session_id: string;
  completed_models: number;
  streaming_models: number;
  total_models: number;
  is_final: boolean;
  sections: MergeSection[];
}

interface MergeSessionSummary {
  session_id: string;
  prompt_preview: string;
  model_count: number;
  completed_count: number;
  status: string;
  created_at: string;
}

function confidenceLabel(c: number): string {
  if (c >= 0.9)  return 'All models agree';
  if (c >= 0.6)  return 'Most models agree';
  if (c >= 0.35) return 'Some models agree';
  return 'One model only';
}

function confidenceColor(c: number): string {
  if (c >= 0.9)  return '#4ade80';
  if (c >= 0.6)  return '#86efac';
  if (c >= 0.35) return '#fbbf24';
  return '#94a3b8';
}

function confidenceBg(c: number): string {
  if (c >= 0.9)  return 'rgba(74,222,128,0.08)';
  if (c >= 0.6)  return 'rgba(134,239,172,0.06)';
  if (c >= 0.35) return 'rgba(251,191,36,0.06)';
  return 'rgba(148,163,184,0.04)';
}

function ConfidencePill({ count, total }: { count: number; total: number }) {
  const c = total > 0 ? count / total : 0;
  return (
    <span style={{
      fontSize: 11, borderRadius: 20,
      padding: '2px 8px',
      background: `${confidenceColor(c)}22`,
      color: confidenceColor(c),
      border: `1px solid ${confidenceColor(c)}44`,
      whiteSpace: 'nowrap',
    }}>
      {count}/{total} {confidenceLabel(c)}
    </span>
  );
}

function ProgressBar({ completed, streaming, total }: {
  completed: number; streaming: number; total: number;
}) {
  if (total === 0) return null;
  const pctDone = (completed / total) * 100;
  const pctStream = (streaming / total) * 100;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
      <div style={{ flex: 1, height: 6, background: 'rgba(255,255,255,0.06)', borderRadius: 3, overflow: 'hidden', position: 'relative' }}>
        {/* streaming (animated) */}
        <div style={{
          position: 'absolute', left: `${pctDone}%`, width: `${pctStream}%`,
          height: '100%', background: 'rgba(251,191,36,0.5)',
          animation: 'pulse 1.5s ease-in-out infinite',
        }} />
        {/* completed */}
        <div style={{
          position: 'absolute', left: 0, width: `${pctDone}%`,
          height: '100%', background: '#4ade80', borderRadius: 3,
        }} />
      </div>
      <span style={{ fontSize: 11, color: 'var(--color-text-secondary)', whiteSpace: 'nowrap' }}>
        {completed}/{total} done{streaming > 0 ? `, ${streaming} streaming` : ''}
      </span>
    </div>
  );
}

export default function SwarmMergePanel() {
  const [sessions, setSessions]     = useState<MergeSessionSummary[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [merge, setMerge]           = useState<PartialMerge | null>(null);
  const [loading, setLoading]       = useState(false);
  const [err, setErr]               = useState('');
  const unlistenRefs                = useRef<UnlistenFn[]>([]);
  const pollRef                     = useRef<ReturnType<typeof setInterval> | null>(null);

  // Load recent sessions on mount
  useEffect(() => {
    invoke<MergeSessionSummary[]>('list_merge_sessions', { limit: 25 })
      .then(s => {
        setSessions(s);
        // Auto-select the most recent active session
        const active = s.find(x => x.status === 'running' || x.status === 'partial');
        if (active) setSelectedId(active.session_id);
        else if (s.length > 0) setSelectedId(s[0].session_id);
      })
      .catch(() => {});
  }, []);

  const refreshMerge = useCallback(async (sid: string) => {
    if (!sid) return;
    try {
      const m = await invoke<PartialMerge>('get_partial_merge', { sessionId: sid });
      setMerge(m);
    } catch (e) {
      setErr(String(e));
    }
  }, []);

  // When selected session changes: set up event listeners + initial load
  useEffect(() => {
    // Tear down previous listeners
    unlistenRefs.current.forEach(fn => fn());
    unlistenRefs.current = [];
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    setMerge(null);
    setErr('');

    if (!selectedId) return;

    setLoading(true);
    refreshMerge(selectedId).finally(() => setLoading(false));

    // Listen for each model's done/error event for this session
    // We set up broad session:updated listener as a fallback
    const setupListeners = async () => {
      const u1 = await listen('session:updated', () => {
        refreshMerge(selectedId);
        // Refresh session list to pick up new entries
        invoke<MergeSessionSummary[]>('list_merge_sessions', { limit: 25 })
          .then(setSessions)
          .catch(() => {});
      });
      unlistenRefs.current.push(u1);

      // Also poll at 2s while session is active (stream:done events are model-specific)
      pollRef.current = setInterval(async () => {
        const m = await invoke<PartialMerge>('get_partial_merge', { sessionId: selectedId })
          .catch(() => null);
        if (m) {
          setMerge(m);
          if (m.is_final && pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
        }
      }, 2000);
    };

    setupListeners();

    return () => {
      unlistenRefs.current.forEach(fn => fn());
      unlistenRefs.current = [];
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    };
  }, [selectedId, refreshMerge]);

  function fmtDate(iso: string): string {
    try { return new Date(iso).toLocaleString(); } catch { return iso; }
  }

  return (
    <div style={{ padding: '16px', color: 'var(--color-text-primary)', fontSize: 13 }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>⚡ Streaming Merge</h3>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            value={selectedId}
            onChange={e => setSelectedId(e.target.value)}
            style={{
              background: 'var(--color-bg-input)', border: '1px solid var(--color-border)',
              borderRadius: 5, padding: '4px 8px', color: 'var(--color-text-primary)',
              fontSize: 12, maxWidth: 280,
            }}
          >
            <option value="">— Select session —</option>
            {sessions.map(s => (
              <option key={s.session_id} value={s.session_id}>
                {s.prompt_preview} ({s.model_count} models, {s.status})
              </option>
            ))}
          </select>
          <button
            onClick={() => refreshMerge(selectedId)}
            disabled={loading || !selectedId}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 5, padding: '4px 10px', color: 'var(--color-text-secondary)', cursor: 'pointer', fontSize: 12 }}
          >
            {loading ? 'Loading…' : '↺'}
          </button>
        </div>
      </div>

      {err && (
        <div style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid #ef4444', borderRadius: 6, padding: '8px 12px', marginBottom: 12, color: '#ef4444', fontSize: 12 }}>
          {err}
        </div>
      )}

      {/* How it works */}
      <div style={{ background: 'rgba(91,110,245,0.05)', border: '1px solid rgba(91,110,245,0.2)', borderRadius: 8, padding: '12px 14px', marginBottom: 16, fontSize: 12 }}>
        <strong style={{ display: 'block', marginBottom: 4 }}>How it works</strong>
        <div style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
          After each swarm model finishes, the merge rebuilds using Jaccard word-overlap to find
          sections where multiple models agree. <span style={{ color: '#4ade80' }}>Green</span> = strong agreement,{' '}
          <span style={{ color: '#fbbf24' }}>yellow</span> = partial agreement,{' '}
          <span style={{ color: '#94a3b8' }}>grey</span> = one model only.
          The panel auto-refreshes every 2 seconds while models are still streaming.
        </div>
      </div>

      {!selectedId && (
        <div style={{ textAlign: 'center', padding: '24px 16px', color: 'var(--color-text-secondary)', fontSize: 13 }}>
          <div style={{ fontSize: 24, marginBottom: 8 }}>⚡</div>
          Select a swarm session above to see the incremental merge.
          <br />
          <span style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
            Sessions with 2+ models appear in the dropdown. Run a swarm prompt first.
          </span>
        </div>
      )}

      {merge && (
        <>
          {/* Progress bar */}
          <ProgressBar
            completed={merge.completed_models}
            streaming={merge.streaming_models}
            total={merge.total_models}
          />

          {/* Status badge */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
            {merge.is_final ? (
              <span style={{ fontSize: 12, color: '#4ade80', fontWeight: 600 }}>
                ✓ Synthesis complete — {merge.completed_models} model{merge.completed_models !== 1 ? 's' : ''}
              </span>
            ) : merge.completed_models === 0 ? (
              <span style={{ fontSize: 12, color: '#fbbf24' }}>
                Waiting for first model to finish…
              </span>
            ) : (
              <span style={{ fontSize: 12, color: '#fbbf24' }}>
                {merge.completed_models} of {merge.total_models} models done — synthesis updating…
              </span>
            )}
            <span style={{ fontSize: 11, color: 'var(--color-text-dim)', marginLeft: 'auto' }}>
              {fmtDate(sessions.find(s => s.session_id === selectedId)?.created_at ?? '')}
            </span>
          </div>

          {/* Merge sections */}
          {merge.sections.length === 0 && merge.completed_models === 0 && (
            <div style={{ textAlign: 'center', padding: '20px', color: 'var(--color-text-secondary)', fontSize: 12 }}>
              Waiting for first model output…
            </div>
          )}

          {merge.sections.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {merge.sections.map((section, i) => (
                <div
                  key={i}
                  style={{
                    background: confidenceBg(section.confidence),
                    border: `1px solid ${confidenceColor(section.confidence)}33`,
                    borderLeft: `3px solid ${confidenceColor(section.confidence)}`,
                    borderRadius: 8, padding: '10px 14px',
                  }}
                >
                  {/* Section header */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                    <ConfidencePill count={section.agreement_count} total={section.total_models} />
                    {!merge.is_final && (
                      <span style={{ fontSize: 11, color: 'var(--color-text-dim)', fontStyle: 'italic' }}>
                        provisional
                      </span>
                    )}
                  </div>
                  {/* Section text */}
                  <div style={{
                    fontSize: 13, lineHeight: 1.65,
                    color: section.confidence >= 0.35
                      ? 'var(--color-text-primary)'
                      : 'var(--color-text-secondary)',
                    whiteSpace: 'pre-wrap',
                  }}>
                    {section.text}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Footer note when not final */}
          {!merge.is_final && merge.sections.length > 0 && (
            <div style={{ marginTop: 12, fontSize: 11, color: 'var(--color-text-dim)', textAlign: 'center' }}>
              Sections marked "provisional" will update as remaining {merge.streaming_models} model{merge.streaming_models !== 1 ? 's' : ''} complete.
            </div>
          )}
        </>
      )}
    </div>
  );
}
