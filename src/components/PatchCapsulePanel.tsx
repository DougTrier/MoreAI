// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I10 — Patch Capsule Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface PatchCapsule {
  id: string;
  capsule_path: string;
  error_signature: string;
  error_text: string;
  root_cause: string;
  risk_level: string;
  files_affected: string;
  status: string;    // pending|applied|verified|rolled_back|dismissed
  outcome: string | null;
  model_id: string | null;
  debt_item_id: string | null;
  created_at: string;
  applied_at: string | null;
  verified_at: string | null;
}

interface RepairMemory {
  error_signature: string;
  success_count: number;
  failure_count: number;
  best_model_id: string | null;
  avg_latency_ms: number | null;
}

const STATUS_COLORS: Record<string, string> = {
  pending: '#fbbf24',
  applied: '#60a5fa',
  verified: '#4ade80',
  rolled_back: '#f97316',
  dismissed: '#475569',
};

export default function PatchCapsulePanel() {
  const [capsules, setCapsules] = useState<PatchCapsule[]>([]);
  const [memory, setMemory] = useState<RepairMemory[]>([]);
  const [selected, setSelected] = useState<PatchCapsule | null>(null);
  const [showMemory, setShowMemory] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [logContext, setLogContext] = useState('');
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const c = await invoke<PatchCapsule[]>('list_patch_capsules', { limit: 20, statusFilter: null });
      setCapsules(c);
    } catch (_) {}
  }

  async function loadMemory() {
    try {
      const m = await invoke<RepairMemory[]>('get_repair_memory', { limit: 20 });
      setMemory(m);
      setShowMemory(true);
    } catch (e) { setErr(String(e)); }
  }

  async function createCapsule() {
    if (!errorText) { setErr('Paste an error or log line to diagnose.'); return; }
    setCreating(true); setErr(''); setMsg('');
    try {
      const c = await invoke<PatchCapsule>('create_patch_capsule', {
        errorText,
        logContext: logContext || null,
        debtItemId: null,
      });
      setMsg(`Capsule created at ${c.capsule_path} — open the folder to review diagnosis.md and patch.diff.`);
      setErrorText('');
      setLogContext('');
      await load();
    } catch (e) { setErr(String(e)); }
    finally { setCreating(false); }
  }

  async function updateStatus(id: string, status: string) {
    try {
      await invoke('update_capsule_status', { capsuleId: id, status });
      await load();
      if (selected?.id === id) setSelected(s => s ? { ...s, status } : null);
    } catch (e) { setErr(String(e)); }
  }

  function parseFiles(json: string): string[] {
    try { return JSON.parse(json); } catch { return []; }
  }

  function fmtDate(s: string | null) {
    if (!s) return '—';
    try { return new Date(s).toLocaleString(); } catch { return s; }
  }

  return (
    <div>
      <div className="exec-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>🩹 Patch Capsule</h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={loadMemory}>Repair Memory</button>
            <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={load}>↺</button>
          </div>
        </div>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 12 }}>
          Console-aware repair agent. Paste an error → get a sealed repair folder with diagnosis, diff, apply script, and rollback.
          You run the scripts manually. The agent proposes; you decide.
        </p>

        {capsules.length === 0 ? (
          <p style={{ color: '#94a3b8', fontSize: '0.8rem' }}>No capsules yet. Create one below by pasting a build or runtime error.</p>
        ) : (
          <table className="exec-table">
            <thead><tr><th>Error</th><th>Risk</th><th>Status</th><th>Files</th><th>Created</th><th /></tr></thead>
            <tbody>
              {capsules.map(c => (
                <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => setSelected(selected?.id === c.id ? null : c)}>
                  <td style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: '0.78rem' }}>
                    {c.error_text.slice(0, 60)}{c.error_text.length > 60 ? '…' : ''}
                  </td>
                  <td>
                    <span className={`badge badge--${c.risk_level === 'low' ? 'green' : c.risk_level === 'medium' ? 'yellow' : 'red'}`}>
                      {c.risk_level}
                    </span>
                  </td>
                  <td><span style={{ color: STATUS_COLORS[c.status] ?? '#94a3b8', fontSize: '0.78rem' }}>{c.status}</span></td>
                  <td>{parseFiles(c.files_affected).length}</td>
                  <td style={{ fontSize: '0.7rem', color: '#64748b' }}>{fmtDate(c.created_at)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {c.status === 'applied' && (
                      <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={e => { e.stopPropagation(); updateStatus(c.id, 'verified'); }}>Mark Verified</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selected && (
        <div className="exec-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>Capsule Detail</h3>
            <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setSelected(null)}>×</button>
          </div>
          <p style={{ fontSize: '0.78rem', color: '#fbbf24', marginBottom: 6 }}>📁 {selected.capsule_path}</p>
          <p style={{ fontSize: '0.8rem', marginBottom: 6 }}><strong>Error:</strong> {selected.error_text}</p>
          {selected.root_cause && (
            <p style={{ fontSize: '0.8rem', color: '#94a3b8', marginBottom: 6 }}><strong>Root Cause:</strong> {selected.root_cause}</p>
          )}
          <p style={{ fontSize: '0.78rem', color: '#64748b' }}>
            Files: {parseFiles(selected.files_affected).join(', ') || '—'}
          </p>
          <p style={{ fontSize: '0.72rem', color: '#475569', marginTop: 6 }}>
            Applied: {fmtDate(selected.applied_at)} · Verified: {fmtDate(selected.verified_at)}
          </p>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            {selected.status === 'pending' && (
              <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => updateStatus(selected.id, 'applied')}>
                Mark Applied
              </button>
            )}
            {selected.status === 'applied' && (
              <>
                <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => updateStatus(selected.id, 'verified')}>Mark Verified</button>
                <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => updateStatus(selected.id, 'rolled_back')}>Mark Rolled Back</button>
              </>
            )}
            <button className="exec-btn exec-btn--outline exec-btn--sm" style={{ color: '#64748b' }} onClick={() => updateStatus(selected.id, 'dismissed')}>Dismiss</button>
          </div>
        </div>
      )}

      {showMemory && (
        <div className="exec-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>🧠 Repair Memory</h3>
            <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setShowMemory(false)}>×</button>
          </div>
          <table className="exec-table">
            <thead><tr><th>Error Signature</th><th>Successes</th><th>Failures</th><th>Best Model</th></tr></thead>
            <tbody>
              {memory.map(m => (
                <tr key={m.error_signature}>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.68rem' }}>{m.error_signature.slice(0, 16)}…</td>
                  <td style={{ color: '#4ade80' }}>{m.success_count}</td>
                  <td style={{ color: '#f87171' }}>{m.failure_count}</td>
                  <td style={{ fontSize: '0.72rem' }}>{m.best_model_id ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="exec-panel">
        <h3>➕ Create Patch Capsule</h3>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginBottom: 8 }}>{err}</p>}
        {msg && <p style={{ color: '#4ade80', fontSize: '0.8rem', marginBottom: 8 }}>{msg}</p>}
        <textarea
          className="exec-input"
          style={{ width: '100%', minHeight: 80, fontFamily: 'monospace', fontSize: '0.72rem', resize: 'vertical', marginBottom: 8 }}
          placeholder="Paste error / compile output / panic message…"
          value={errorText}
          onChange={e => setErrorText(e.target.value)}
        />
        <textarea
          className="exec-input"
          style={{ width: '100%', minHeight: 60, fontFamily: 'monospace', fontSize: '0.72rem', resize: 'vertical', marginBottom: 8 }}
          placeholder="Additional context (optional — paste surrounding log lines)"
          value={logContext}
          onChange={e => setLogContext(e.target.value)}
        />
        <button className="exec-btn" onClick={createCapsule} disabled={creating}>
          {creating ? 'Generating Capsule…' : 'Generate Patch Capsule →'}
        </button>
      </div>
    </div>
  );
}
