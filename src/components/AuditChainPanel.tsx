// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Phase 37 — Cryptographic Audit Chain Panel

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { save as dialogSave } from '@tauri-apps/plugin-dialog';
import './AuditChainPanel.css';
import { useTranslation } from '../i18n';

interface AuditEntry {
  id: string;
  chain_position: number;
  previous_hash: string;
  entry_hash: string;
  session_id: string;
  entry_type: string;
  payload_hash: string;
  payload_ref: string;
  payload_preview: string | null;
  actor: string;
  governance_hash: string;
  timestamp: string;
}

interface ChainVerificationResult {
  total_entries: number;
  chain_valid: boolean;
  first_broken_link: number | null;
  tamper_evidence: string[];
}

interface AuditStats {
  total_entries: number;
  chain_head_position: number;
  chain_head_hash: string;
  last_updated: string;
  by_type: Record<string, number>;
}

const ENTRY_TYPE_COLORS: Record<string, string> = {
  SessionStart:          '#6366f1',
  SessionComplete:       '#6366f1',
  GovernanceSnapshot:    '#f59e0b',
  SimulationRun:         '#06b6d4',
  AdversaryReport:       '#ef4444',
  ExecutionProfileSet:   '#f59e0b',
  NegotiationProposal:   '#f59e0b',
  NegotiationResponse:   '#22c55e',
  SkillCompiled:         '#818cf8',
  WorkflowStepComplete:  '#22c55e',
  WorkflowStepFailed:    '#ef4444',
  AASContextLoaded:      '#06b6d4',
  SelfEvolutionApplied:  '#ec4899',
};

const ACTOR_ICON: Record<string, string> = {
  agent:  '🤖',
  human:  '👤',
  system: '⚙️',
};

export default function AuditChainPanel() {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [stats, setStats] = useState<AuditStats | null>(null);
  const [verification, setVerification] = useState<ChainVerificationResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState('');
  const [exporting, setExporting] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState<AuditEntry | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [e, s] = await Promise.all([
        invoke<AuditEntry[]>('list_audit_entries', {
          sessionId: null,
          entryType: typeFilter || null,
          limit: 200,
        }),
        invoke<AuditStats>('get_audit_stats'),
      ]);
      setEntries(e);
      setStats(s);
    } catch {}
    setLoading(false);
  };

  const verify = async () => {
    setVerifying(true);
    try {
      const result = await invoke<ChainVerificationResult>('verify_audit_chain');
      setVerification(result);
    } catch {}
    setVerifying(false);
  };

  useEffect(() => { load(); }, [typeFilter]);

  const exportChain = async (format: 'markdown' | 'json') => {
    setExporting(true);
    try {
      const content = await invoke<string>('export_audit_chain', {
        sessionId: null,
        format,
      });
      const ext = format === 'json' ? 'json' : 'md';
      const date = new Date().toISOString().substring(0, 10);
      const path = await dialogSave({
        title: 'Export Audit Chain',
        defaultPath: `audit-chain-${date}.${ext}`,
        filters: [{ name: format === 'json' ? 'JSON' : 'Markdown', extensions: [ext] }],
      });
      if (path) {
        await invoke('save_text_file', { path, content });
      }
    } catch {}
    setExporting(false);
  };

  const allTypes = [...new Set(entries.map(e => e.entry_type))].sort();

  return (
    <div className="audit-panel">
      <div className="audit-header">
        <div>
          <h3 className="audit-title">{t('auditchain.title', 'Cryptographic Audit Chain')}</h3>
          <p className="audit-desc">
            {t('auditchain.desc', 'Tamper-evident SHA-256 hash chain of every agentic decision. EU AI Act Art. 12/13/14/17 compliance record.')}
          </p>
        </div>
        <div className="audit-header-actions">
          <button className="audit-verify-btn" onClick={verify} disabled={verifying}>
            {verifying ? t('auditchain.verifying', 'Verifying…') : t('auditchain.verify_btn', '🔐 Verify Chain')}
          </button>
          <button className="audit-export-btn" onClick={() => exportChain('markdown')} disabled={exporting}>
            {t('auditchain.export_md', 'Export MD')}
          </button>
          <button className="audit-export-btn" onClick={() => exportChain('json')} disabled={exporting}>
            {t('auditchain.export_json', 'Export JSON')}
          </button>
        </div>
      </div>

      {/* Stats cards */}
      {stats && (
        <div className="audit-stats-row">
          <div className="audit-stat">
            <div className="audit-stat-val">{stats.total_entries}</div>
            <div className="audit-stat-label">{t('auditchain.total_entries', 'Total Entries')}</div>
          </div>
          <div className="audit-stat">
            <div className="audit-stat-val">#{stats.chain_head_position}</div>
            <div className="audit-stat-label">{t('auditchain.chain_head', 'Chain Head')}</div>
          </div>
          <div className="audit-stat">
            <div className="audit-stat-val audit-stat-val--mono">{stats.chain_head_hash}…</div>
            <div className="audit-stat-label">{t('auditchain.head_hash', 'Head Hash')}</div>
          </div>
          <div className="audit-stat">
            <div className="audit-stat-val">{Object.keys(stats.by_type).length}</div>
            <div className="audit-stat-label">{t('auditchain.event_types', 'Event Types')}</div>
          </div>
        </div>
      )}

      {/* Verification result */}
      {verification && (
        <div className={`audit-verify-result ${verification.chain_valid ? 'audit-verify-result--valid' : 'audit-verify-result--invalid'}`}>
          <span className="audit-verify-icon">{verification.chain_valid ? '✅' : '❌'}</span>
          <div>
            <div className="audit-verify-status">
              {verification.chain_valid
                ? t('auditchain.chain_valid', `Chain VALID — ${verification.total_entries} entries verified`)
                : t('auditchain.tamper_detected', `TAMPER DETECTED — first broken link at position ${verification.first_broken_link}`)}
            </div>
            {!verification.chain_valid && (
              <ul className="audit-tamper-list">
                {verification.tamper_evidence.map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Type filter */}
      <div className="audit-filter-bar">
        <span className="audit-filter-label">{t('auditchain.filter_label', 'Filter by type:')}</span>
        <button
          className={`audit-type-btn${!typeFilter ? ' active' : ''}`}
          onClick={() => setTypeFilter('')}
        >{t('auditchain.filter_all', 'All')}</button>
        {allTypes.map(item => (
          <button
            key={item}
            className={`audit-type-btn${typeFilter === item ? ' active' : ''}`}
            style={{ '--type-color': ENTRY_TYPE_COLORS[item] ?? '#888' } as React.CSSProperties}
            onClick={() => setTypeFilter(item === typeFilter ? '' : item)}
          >{item}</button>
        ))}
      </div>

      {/* Entry list */}
      <div className="audit-entries">
        {loading ? (
          <div className="audit-empty">{t('auditchain.loading', 'Loading entries…')}</div>
        ) : entries.length === 0 ? (
          <div className="audit-empty">
            {t('auditchain.empty', 'No audit entries yet. Entries are recorded automatically as the system takes agentic actions.')}
          </div>
        ) : (
          entries.map(entry => (
            <button
              key={entry.id}
              className={`audit-entry${selectedEntry?.id === entry.id ? ' audit-entry--selected' : ''}`}
              onClick={() => setSelectedEntry(selectedEntry?.id === entry.id ? null : entry)}
            >
              <span className="audit-entry-pos">#{entry.chain_position}</span>
              <span
                className="audit-entry-type"
                style={{ color: ENTRY_TYPE_COLORS[entry.entry_type] ?? '#888' }}
              >{entry.entry_type}</span>
              <span className="audit-entry-actor">{ACTOR_ICON[entry.actor] ?? '?'}</span>
              <span className="audit-entry-preview">{entry.payload_preview ?? '—'}</span>
              <span className="audit-entry-time">{entry.timestamp.slice(0, 19).replace('T', ' ')}</span>
              <span className="audit-entry-hash">{entry.entry_hash.slice(0, 10)}…</span>

              {selectedEntry?.id === entry.id && (
                <div className="audit-entry-detail" onClick={e => e.stopPropagation()}>
                  <div className="audit-detail-row">
                    <span className="audit-detail-key">{t('auditchain.detail_session', 'Session')}</span>
                    <span className="audit-detail-val audit-detail-val--mono">{entry.session_id}</span>
                  </div>
                  <div className="audit-detail-row">
                    <span className="audit-detail-key">{t('auditchain.detail_payload_ref', 'Payload ref')}</span>
                    <span className="audit-detail-val audit-detail-val--mono">{entry.payload_ref}</span>
                  </div>
                  <div className="audit-detail-row">
                    <span className="audit-detail-key">{t('auditchain.detail_payload_hash', 'Payload hash')}</span>
                    <span className="audit-detail-val audit-detail-val--mono">{entry.payload_hash}</span>
                  </div>
                  <div className="audit-detail-row">
                    <span className="audit-detail-key">{t('auditchain.detail_prev_hash', 'Previous hash')}</span>
                    <span className="audit-detail-val audit-detail-val--mono">{entry.previous_hash}</span>
                  </div>
                  <div className="audit-detail-row">
                    <span className="audit-detail-key">{t('auditchain.detail_entry_hash', 'Entry hash')}</span>
                    <span className="audit-detail-val audit-detail-val--mono">{entry.entry_hash}</span>
                  </div>
                  {entry.governance_hash && (
                    <div className="audit-detail-row">
                      <span className="audit-detail-key">{t('auditchain.detail_gov_hash', 'Gov hash')}</span>
                      <span className="audit-detail-val audit-detail-val--mono">{entry.governance_hash}</span>
                    </div>
                  )}
                </div>
              )}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

