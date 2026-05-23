// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I6 — Temporal Context Windows Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface WorkingThread {
  id: string;
  thread_key: string;
  label: string;
  status: string;   // open|stalled|closed
  entities_json: string;
  open_problems: string;
  closed_problems: string;
  last_activity: string;
  started_at: string;
}

interface TemporalContextPacket {
  thread_id: string;
  thread_label: string;
  open_problems: string[];
  closed_problems: string[];
  entities: string[];
  status: string;
  active_since: string;
  packet_text: string;
}

export default function TemporalContextPanel() {
  const [threads, setThreads] = useState<WorkingThread[]>([]);
  const [activeThread, setActiveThread] = useState<WorkingThread | null>(null);
  const [packet, setPacket] = useState<TemporalContextPacket | null>(null);
  const [showPacket, setShowPacket] = useState(false);
  const [threadLabel, setThreadLabel] = useState('');
  const [newProblem, setNewProblem] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const t = await invoke<WorkingThread[]>('list_working_threads');
      setThreads(t);
    } catch (_) {}
    try {
      const a = await invoke<WorkingThread | null>('get_active_thread');
      setActiveThread(a);
    } catch (_) {}
  }

  async function loadPacket() {
    if (!activeThread) { setErr('No active thread.'); return; }
    try {
      const p = await invoke<TemporalContextPacket>('get_temporal_context_packet', { threadId: activeThread.id });
      setPacket(p);
      setShowPacket(true);
    } catch (e) { setErr(String(e)); }
  }

  async function createThread() {
    if (!threadLabel) { setErr('Enter a thread label.'); return; }
    setLoading(true); setErr('');
    try {
      const key = threadLabel.toLowerCase().replace(/\s+/g, '_');
      await invoke('upsert_working_thread', {
        threadKey: key,
        label: threadLabel,
        status: 'open',
        entitiesJson: '[]',
      });
      setMsg(`Thread "${threadLabel}" created.`);
      setThreadLabel('');
      await load();
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  async function addProblem() {
    if (!activeThread || !newProblem) { setErr('Select an active thread and enter a problem.'); return; }
    try {
      await invoke('add_thread_problem', { threadId: activeThread.id, problem: newProblem, open: true });
      setNewProblem('');
      await load();
    } catch (e) { setErr(String(e)); }
  }

  async function closeThread(id: string) {
    try {
      await invoke('update_thread_status', { threadId: id, status: 'closed' });
      await load();
    } catch (e) { setErr(String(e)); }
  }

  function fmtDate(s: string) { try { return new Date(s).toLocaleString(); } catch { return s; } }
  function parseProblems(json: string): string[] {
    try { return JSON.parse(json); } catch { return []; }
  }

  return (
    <div>
      <div className="exec-panel">
        <h3>⏱ Temporal Context Windows</h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 12 }}>
          Working threads track what you are actively building across sessions.
          Every agent launched receives the active thread as context — no re-explaining needed.
        </p>

        {activeThread ? (
          <div style={{ padding: '10px 14px', background: '#0f2e1a', border: '1px solid #4ade80', borderRadius: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#4ade80' }}>🟢 Active: {activeThread.label}</span>
              <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={loadPacket}>View Packet</button>
            </div>
            <p style={{ fontSize: '0.72rem', color: '#64748b', margin: '4px 0 0' }}>
              Started {fmtDate(activeThread.started_at)} · Last activity {fmtDate(activeThread.last_activity)}
            </p>
            {parseProblems(activeThread.open_problems).length > 0 && (
              <ul style={{ fontSize: '0.78rem', marginTop: 8, paddingLeft: 18, color: '#fbbf24' }}>
                {parseProblems(activeThread.open_problems).map((p, i) => <li key={i}>{p}</li>)}
              </ul>
            )}
          </div>
        ) : (
          <p style={{ color: '#64748b', fontSize: '0.8rem' }}>No active thread. Create one below to start tracking your working context.</p>
        )}
      </div>

      <div className="exec-panel">
        <h3>➕ Create Thread / Add Problem</h3>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginBottom: 8 }}>{err}</p>}
        {msg && <p style={{ color: '#4ade80', fontSize: '0.8rem', marginBottom: 8 }}>{msg}</p>}
        <div className="exec-form-row">
          <input className="exec-input" placeholder="Thread label (e.g. auth refactor)" value={threadLabel} onChange={e => setThreadLabel(e.target.value)} />
          <button className="exec-btn" onClick={createThread} disabled={loading}>Create Thread</button>
        </div>
        {activeThread && (
          <div className="exec-form-row" style={{ marginTop: 8 }}>
            <input className="exec-input" placeholder="Open problem to track" value={newProblem} onChange={e => setNewProblem(e.target.value)} />
            <button className="exec-btn exec-btn--outline" onClick={addProblem}>Add Problem</button>
          </div>
        )}
      </div>

      {threads.length > 0 && (
        <div className="exec-panel">
          <h3>📋 All Working Threads</h3>
          <table className="exec-table">
            <thead><tr><th>Thread</th><th>Status</th><th>Open</th><th>Closed</th><th>Last Activity</th><th /></tr></thead>
            <tbody>
              {threads.map(t => (
                <tr key={t.id}>
                  <td style={{ fontWeight: 600 }}>{t.label}</td>
                  <td>
                    <span className={`badge badge--${t.status === 'open' ? 'green' : t.status === 'stalled' ? 'yellow' : 'gray'}`}>
                      {t.status}
                    </span>
                  </td>
                  <td>{parseProblems(t.open_problems).length}</td>
                  <td>{parseProblems(t.closed_problems).length}</td>
                  <td style={{ fontSize: '0.7rem', color: '#64748b' }}>{fmtDate(t.last_activity)}</td>
                  <td>
                    {t.status === 'open' && (
                      <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => closeThread(t.id)}>Close</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showPacket && packet && (
        <div className="exec-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>📦 Temporal Context Packet</h3>
            <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setShowPacket(false)}>Close</button>
          </div>
          <pre style={{ fontSize: '0.72rem', color: '#94a3b8', background: '#0f172a', padding: 12, borderRadius: 6, overflowX: 'auto', whiteSpace: 'pre-wrap' }}>
            {packet.packet_text || '(Thread has no accumulated context yet)'}
          </pre>
        </div>
      )}
    </div>
  );
}
