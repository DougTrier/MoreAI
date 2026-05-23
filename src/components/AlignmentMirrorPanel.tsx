// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I4 — Alignment Mirror Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface PreferenceEntry {
  preference_key: string;
  winning_value: string;
  confidence_pct: number;
  signal_count: number;
  last_observed: string;
}

interface AlignmentPacket {
  packet_text: string;
  entry_count: number;
  generated_at: string;
}

interface AlignmentSummary {
  total_signals: number;
  accepted_count: number;
  rejected_count: number;
  edited_count: number;
  dismissed_count: number;
  unique_preference_keys: number;
}

export default function AlignmentMirrorPanel() {
  const [summary, setSummary] = useState<AlignmentSummary | null>(null);
  const [preferences, setPreferences] = useState<PreferenceEntry[]>([]);
  const [packet, setPacket] = useState<AlignmentPacket | null>(null);
  const [showPacket, setShowPacket] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const s = await invoke<AlignmentSummary>('get_alignment_summary');
      setSummary(s);
    } catch (_) {}
    try {
      const p = await invoke<PreferenceEntry[]>('list_alignment_preferences');
      setPreferences(p);
    } catch (_) {}
  }

  async function loadPacket() {
    try {
      const pk = await invoke<AlignmentPacket>('get_alignment_packet');
      setPacket(pk);
      setShowPacket(true);
    } catch (e) { setErr(String(e)); }
  }

  async function handleReset() {
    if (!confirm('Reset all alignment signals? Your observed preferences will be cleared.')) return;
    setResetLoading(true);
    try {
      await invoke('reset_alignment_mirror');
      setMsg('Alignment Mirror reset. Preferences will rebuild from your next interactions.');
      setSummary(null);
      setPreferences([]);
      setPacket(null);
    } catch (e) { setErr(String(e)); }
    finally { setResetLoading(false); }
  }

  function fmtDate(s: string) { try { return new Date(s).toLocaleString(); } catch { return s; } }

  return (
    <div>
      <div className="exec-panel">
        <h3>🪞 Alignment Mirror</h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 12 }}>
          The system observes every accept, reject, and edit you make and builds a local preference profile.
          Agents receive this profile as a packet in their system prompt — making fewer style and tone mistakes over time.
          Your preferences are never sent to model providers.
        </p>
        {summary ? (
          <div className="sim-grid">
            <div className="sim-card"><div className="sim-card__label">Total Signals</div><div className="sim-card__value">{summary.total_signals}</div></div>
            <div className="sim-card"><div className="sim-card__label">Accepted</div><div className="sim-card__value">{summary.accepted_count}</div></div>
            <div className="sim-card"><div className="sim-card__label">Rejected</div><div className="sim-card__value">{summary.rejected_count}</div></div>
            <div className="sim-card"><div className="sim-card__label">Preference Keys</div><div className="sim-card__value">{summary.unique_preference_keys}</div></div>
          </div>
        ) : (
          <p style={{ color: '#94a3b8', fontSize: '0.8rem' }}>
            No signals yet. Approve, reject, and edit agent outputs to build your preference profile.
          </p>
        )}
      </div>

      {preferences.length > 0 && (
        <div className="exec-panel">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>📋 Observed Preferences</h3>
            <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={loadPacket}>
              View Agent Packet
            </button>
          </div>
          <table className="exec-table">
            <thead><tr><th>Preference</th><th>Winning Value</th><th>Confidence</th><th>Signals</th><th>Last Seen</th></tr></thead>
            <tbody>
              {preferences.map(p => (
                <tr key={p.preference_key}>
                  <td style={{ fontFamily: 'monospace', fontSize: '0.72rem' }}>{p.preference_key}</td>
                  <td style={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: '0.8rem' }}>{p.winning_value}</td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div style={{ height: 4, width: 60, background: '#1e293b', borderRadius: 2, overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${p.confidence_pct}%`, background: p.confidence_pct > 75 ? '#4ade80' : '#fbbf24' }} />
                      </div>
                      <span style={{ fontSize: '0.72rem' }}>{p.confidence_pct.toFixed(0)}%</span>
                    </div>
                  </td>
                  <td>{p.signal_count}</td>
                  <td style={{ fontSize: '0.7rem', color: '#64748b' }}>{fmtDate(p.last_observed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showPacket && packet && (
        <div className="exec-panel">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>📦 Agent Preference Packet</h3>
            <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setShowPacket(false)}>Close</button>
          </div>
          <p style={{ fontSize: '0.72rem', color: '#64748b', marginBottom: 8 }}>
            {packet.entry_count} preference(s) · Generated {fmtDate(packet.generated_at)}
          </p>
          <pre style={{ fontSize: '0.72rem', color: '#94a3b8', background: '#0f172a', padding: 12, borderRadius: 6, overflowX: 'auto', whiteSpace: 'pre-wrap' }}>
            {packet.packet_text || '(No confirmed preferences yet — more observations needed)'}
          </pre>
        </div>
      )}

      {err && <p style={{ color: '#f87171', fontSize: '0.8rem', padding: '0 4px' }}>{err}</p>}

      <div className="exec-panel" style={{ borderColor: '#7f1d1d' }}>
        <h3 style={{ color: '#f87171' }}>⚠ Reset Alignment Mirror</h3>
        {msg && <p style={{ color: '#4ade80', fontSize: '0.8rem', marginBottom: 8 }}>{msg}</p>}
        <button className="exec-btn" style={{ background: '#7f1d1d' }} onClick={handleReset} disabled={resetLoading}>
          {resetLoading ? 'Resetting…' : 'Reset Mirror'}
        </button>
      </div>
    </div>
  );
}
