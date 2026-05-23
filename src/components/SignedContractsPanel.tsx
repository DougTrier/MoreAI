// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// I8 — Signed Execution Contracts Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface SignedContract {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  scope: string[];
  allowed_skills: string[];
  forbidden_skills: string[];
  permission_ceiling: string;
  max_duration_s: number;
  issued_at: string;
  signature: string;
  public_key: string;
  revoked: boolean;
}

interface VerifyResult {
  valid: boolean;
  contract_id: string;
  reason: string;
}

export default function SignedContractsPanel() {
  const [contracts, setContracts] = useState<SignedContract[]>([]);
  const [selected, setSelected] = useState<SignedContract | null>(null);
  const [importJson, setImportJson] = useState('');
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const c = await invoke<SignedContract[]>('list_signed_contracts');
      setContracts(c);
    } catch (_) {}
  }

  async function handleExport(id: string) {
    setErr(''); setMsg('');
    try {
      const json = await invoke<string>('export_signed_contract', { contractId: id });
      // Copy to clipboard
      await navigator.clipboard.writeText(json);
      setMsg('Contract JSON copied to clipboard. Share via P2P DataChannel, file, or email.');
    } catch (e) { setErr(String(e)); }
  }

  async function handleImport() {
    if (!importJson.trim()) { setErr('Paste a contract JSON to import.'); return; }
    setLoading(true); setErr(''); setMsg('');
    try {
      const c = await invoke<SignedContract>('import_signed_contract', { contractJson: importJson });
      setMsg(`Contract "${c.name}" imported and verified successfully.`);
      setImportJson('');
      await load();
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  async function handleVerify(id: string) {
    try {
      const r = await invoke<VerifyResult>('verify_contract_signature', { contractId: id });
      setVerifyResult(r);
    } catch (e) { setErr(String(e)); }
  }

  async function handleRevoke(id: string) {
    if (!confirm('Revoke this contract? It will no longer be usable.')) return;
    try {
      await invoke('revoke_contract', { contractId: id });
      setMsg('Contract revoked.');
      setSelected(null);
      await load();
    } catch (e) { setErr(String(e)); }
  }

  function fmtDate(s: string) { try { return new Date(s).toLocaleString(); } catch { return s; } }

  return (
    <div>
      <div className="exec-panel">
        <h3>📜 Signed Execution Contracts (I8)</h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 12 }}>
          Cryptographically signed contracts that declare exactly what an agent will do and what it won't.
          Share as <code>.more-ai-contract</code> files without any server. Verification is always local.
        </p>
        {contracts.length === 0 ? (
          <p style={{ color: '#94a3b8', fontSize: '0.8rem' }}>No signed contracts yet. Import one below.</p>
        ) : (
          <table className="exec-table">
            <thead><tr><th>Name</th><th>Author</th><th>Version</th><th>Ceiling</th><th>Issued</th><th>Status</th><th /></tr></thead>
            <tbody>
              {contracts.map(c => (
                <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => setSelected(selected?.id === c.id ? null : c)}>
                  <td style={{ fontWeight: 600 }}>{c.name}</td>
                  <td style={{ fontSize: '0.72rem', color: '#94a3b8' }}>{c.author}</td>
                  <td>{c.version}</td>
                  <td>{c.permission_ceiling}</td>
                  <td style={{ fontSize: '0.7rem', color: '#64748b' }}>{fmtDate(c.issued_at)}</td>
                  <td>
                    <span className={`badge badge--${c.revoked ? 'red' : 'green'}`}>
                      {c.revoked ? 'revoked' : 'active'}
                    </span>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={e => { e.stopPropagation(); handleVerify(c.id); }}>Verify</button>
                    {' '}
                    <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={e => { e.stopPropagation(); handleExport(c.id); }}>Export</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selected && (
        <div className="exec-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>{selected.name}</h3>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => handleRevoke(selected.id)}>Revoke</button>
              <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={() => setSelected(null)}>×</button>
            </div>
          </div>
          <p style={{ fontSize: '0.8rem', color: '#94a3b8' }}>{selected.description}</p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 10 }}>
            <div>
              <p style={{ fontSize: '0.72rem', color: '#64748b', marginBottom: 4 }}>✅ Allowed Skills</p>
              <ul style={{ fontSize: '0.72rem', paddingLeft: 16, color: '#4ade80' }}>
                {selected.allowed_skills.map(s => <li key={s}>{s}</li>)}
              </ul>
            </div>
            <div>
              <p style={{ fontSize: '0.72rem', color: '#64748b', marginBottom: 4 }}>🚫 Forbidden Skills</p>
              <ul style={{ fontSize: '0.72rem', paddingLeft: 16, color: '#f87171' }}>
                {selected.forbidden_skills.map(s => <li key={s}>{s}</li>)}
              </ul>
            </div>
          </div>
          <p style={{ fontSize: '0.68rem', color: '#475569', marginTop: 10, fontFamily: 'monospace' }}>
            sig: {selected.signature.slice(0, 40)}…
          </p>
        </div>
      )}

      {verifyResult && (
        <div className="exec-panel" style={{ borderColor: verifyResult.valid ? '#4ade80' : '#f87171' }}>
          <h3 style={{ color: verifyResult.valid ? '#4ade80' : '#f87171' }}>
            {verifyResult.valid ? '✅ Signature Valid' : '❌ Signature Invalid'}
          </h3>
          <p style={{ fontSize: '0.8rem', color: '#94a3b8' }}>{verifyResult.reason}</p>
          <button className="exec-btn exec-btn--outline exec-btn--sm" style={{ marginTop: 8 }} onClick={() => setVerifyResult(null)}>Dismiss</button>
        </div>
      )}

      <div className="exec-panel">
        <h3>📥 Import Contract</h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 10 }}>
          Paste a signed contract JSON received from another More AI instance (via P2P, file, or any other method).
          Governance check runs locally — imports cannot exceed your local permission limits.
        </p>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginBottom: 8 }}>{err}</p>}
        {msg && <p style={{ color: '#4ade80', fontSize: '0.8rem', marginBottom: 8 }}>{msg}</p>}
        <textarea
          className="exec-input"
          style={{ width: '100%', minHeight: 100, fontFamily: 'monospace', fontSize: '0.72rem', resize: 'vertical' }}
          placeholder='Paste .more-ai-contract JSON here…'
          value={importJson}
          onChange={e => setImportJson(e.target.value)}
        />
        <div style={{ marginTop: 8 }}>
          <button className="exec-btn" onClick={handleImport} disabled={loading}>
            {loading ? 'Importing…' : 'Import & Verify →'}
          </button>
        </div>
      </div>
    </div>
  );
}
