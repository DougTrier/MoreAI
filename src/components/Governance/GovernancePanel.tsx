// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * GovernancePanel.tsx - Universal Trier OS Governance Pack
 * =========================================================
 * Shows trust posture + each pack file's verification state. Lets user
 * opt out (with reason) or restore. Audit timeline at the bottom.
 */

import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './GovernancePanel.css';
import { useTranslation } from '../../i18n';

interface FileStatus {
  file_name: string;
  status: 'verified' | 'modified' | 'missing' | 'opted_out' | 'unknown';
  user_opted_out: boolean;
  expected_hash: string;
  actual_hash: string | null;
  last_checked_at: string;
}

interface GovernanceStatus {
  pack_version: string;
  trust_posture: string;
  files: FileStatus[];
  last_checked_at: string;
}

interface AuditEntry {
  id: string;
  file_name: string;
  event_kind: string;
  old_status: string | null;
  new_status: string;
  actor: string;
  occurred_at: string;
  detail: string | null;
}

const STATUS_BADGE_COLORS: Record<FileStatus['status'], { icon: string; color: string }> = {
  verified:  { icon: '✔', color: '#10b981' },
  modified:  { icon: '⚠', color: '#ef4444' },
  missing:   { icon: '?', color: '#ef4444' },
  opted_out: { icon: '−', color: '#9a9aa8' },
  unknown:   { icon: '?', color: '#9a9aa8' },
};

const POSTURE_COLORS: Record<string, { color: string }> = {
  high:    { color: '#10b981' },
  medium:  { color: '#f59e0b' },
  low:     { color: '#ef4444' },
  unknown: { color: '#9a9aa8' },
};

export default function GovernancePanel() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<GovernanceStatus | null>(null);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [governanceFolderPath, setGovernanceFolderPath] = useState<string>('');

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const s = await invoke<GovernanceStatus>('verify_governance');
      setStatus(s);
      const a = await invoke<AuditEntry[]>('get_governance_audit', { limit: 25 });
      setAudit(a);
    } catch (e) {
      console.error('[GovernancePanel]', e);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    invoke<string>('get_governance_folder_path')
      .then(setGovernanceFolderPath)
      .catch(() => {});
  }, []);

  const handleOptOut = async (fileName: string) => {
    const reason = window.prompt(
      `${t('govpanel.optout_confirm', 'Confirm opt-out for')} ${fileName}.\n\n` +
      t('govpanel.optout_instruction', 'Type the file name exactly to confirm. Doing so degrades your trust posture and the change is logged.')
    );
    if (reason !== fileName) {
      if (reason !== null) alert(t('govpanel.optout_mismatch', 'File name did not match — opt-out cancelled.'));
      return;
    }
    const why = window.prompt(t('govpanel.optout_reason', 'Why are you opting out? (logged to audit)')) ?? '';
    setBusy(true);
    try {
      await invoke('opt_out_governance_file', { fileName, reason: why });
      await refresh();
    } finally { setBusy(false); }
  };

  const handleRestore = async (fileName: string) => {
    setBusy(true);
    try {
      await invoke('restore_governance_file', { fileName });
      await refresh();
    } finally { setBusy(false); }
  };

  const handleRestoreToDefault = async () => {
    const confirmed = window.confirm(
      t('govpanel.restore_default_confirm',
        'This will delete all files in your governance folder and restore the defaults that shipped with the application. Any custom changes will be lost. Continue?')
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      await invoke('restore_governance_to_default');
      await refresh();
    } catch (e) {
      console.error('[GovernancePanel] restore_governance_to_default', e);
    } finally { setBusy(false); }
  };

  const STATUS_LABELS: Record<FileStatus['status'], string> = {
    verified:  t('govpanel.status_verified', 'Verified'),
    modified:  t('govpanel.status_modified', 'Modified — hash mismatch'),
    missing:   t('govpanel.status_missing', 'Missing'),
    opted_out: t('govpanel.status_opted_out', 'Opted out'),
    unknown:   t('govpanel.status_unknown', 'Unknown'),
  };

  const POSTURE_LABELS: Record<string, string> = {
    high:    t('govpanel.posture_high', 'Full governance — all pack files verified'),
    medium:  t('govpanel.posture_medium', 'Reduced — some files modified or opted out'),
    low:     t('govpanel.posture_low', 'Minimal — multiple files missing or modified'),
    unknown: t('govpanel.posture_unknown', 'Not yet verified'),
  };

  if (!status) {
    return <div className="gov-panel"><div className="gov-panel__empty">{t('govpanel.loading', 'Loading governance state…')}</div></div>;
  }

  const postureColor = (POSTURE_COLORS[status.trust_posture] ?? POSTURE_COLORS.unknown).color;
  const postureLabel = POSTURE_LABELS[status.trust_posture] ?? POSTURE_LABELS.unknown;

  return (
    <div className="gov-panel" data-testid="gov-panel">
      <div className="gov-panel__header">
        <div>
          <h3 className="gov-panel__title">{t('govpanel.title', 'Governance Pack')}</h3>
          <p className="gov-panel__subtitle">
            {t('govpanel.pack_version', 'Pack version')} <code>{status.pack_version}</code> · {t('govpanel.last_checked', 'last checked')} {new Date(status.last_checked_at).toLocaleString()}
          </p>
        </div>
        <button onClick={refresh} disabled={busy} data-testid="gov-verify">
          {busy ? t('govpanel.verifying', 'Verifying…') : t('govpanel.re_verify', 'Re-verify')}
        </button>
      </div>

      <div className="gov-panel__posture" style={{ borderColor: postureColor }}>
        <span className="gov-panel__posture-dot" style={{ background: postureColor }} />
        <span><strong>{t('govpanel.trust_posture', 'Trust posture')}: {status.trust_posture}</strong></span>
        <span className="gov-panel__posture-label">— {postureLabel}</span>
      </div>

      <div className="gov-panel__governance-file-card">
        <div className="gov-panel__governance-file-info">
          <span className="gov-panel__governance-file-label">
            {t('govpanel.governance_file_label', 'Active governance file')}
          </span>
          <code className="gov-panel__governance-file-path">
            {governanceFolderPath
              ? `${governanceFolderPath}${governanceFolderPath.includes('/') ? '/' : '\\'}MoreAI Governance.md`
              : 'Loading…'}
          </code>
          <p className="gov-panel__governance-file-desc">
            {t('govpanel.governance_file_desc',
              'This canonical pack file is hash-verified at startup. Custom execution rules belong in the governance subfolder; restoring defaults returns this pack to full trust.'
            )}
          </p>
        </div>
        <div className="gov-panel__governance-file-actions">
          <button
            className="gov-panel__governance-file-open"
            onClick={() => invoke('open_governance_folder').catch(e => console.error(e))}
            title={t('govpanel.open_folder_title', 'Open governance folder in file explorer')}
          >
            {t('govpanel.open_folder', 'Open Governance Folder')}
          </button>
          <button
            className="gov-panel__governance-file-restore"
            onClick={handleRestoreToDefault}
            disabled={busy}
            title={t('govpanel.restore_default_title', 'Remove all files in your governance folder and restore the application defaults')}
          >
            {t('govpanel.restore_default', 'Restore Default Governance')}
          </button>
        </div>
      </div>

      <div className="gov-panel__files">
        {status.files.map((f) => {
          const badgeColor = STATUS_BADGE_COLORS[f.status];
          const badgeLabel = STATUS_LABELS[f.status];
          return (
            <div key={f.file_name} className="gov-file" data-testid={`gov-file-${f.file_name}`}>
              <div className="gov-file__head">
                <span className="gov-file__icon" style={{ color: badgeColor.color }} title={badgeLabel}>{badgeColor.icon}</span>
                <span className="gov-file__name">{f.file_name}</span>
                <span className="gov-file__status" style={{ color: badgeColor.color }}>{badgeLabel}</span>
              </div>
              <div className="gov-file__actions">
                {f.user_opted_out ? (
                  <button onClick={() => handleRestore(f.file_name)} disabled={busy}>
                    {t('govpanel.restore', 'Restore')}
                  </button>
                ) : (
                  <button onClick={() => handleOptOut(f.file_name)} disabled={busy} className="gov-file__opt-out">
                    {t('govpanel.opt_out', 'Opt out')}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <details className="gov-panel__audit" data-testid="gov-audit">
        <summary>{t('govpanel.audit_timeline', 'Audit timeline')} ({audit.length} {t('govpanel.most_recent', 'most recent')})</summary>
        <ul>
          {audit.map((a) => (
            <li key={a.id}>
              <code>{new Date(a.occurred_at).toLocaleString()}</code>
              {' · '}
              <strong>{a.file_name}</strong>
              {' · '}
              {a.event_kind}
              {' · '}
              <em>{a.actor}</em>
              {a.detail && <span> — {a.detail}</span>}
            </li>
          ))}
          {audit.length === 0 && <li>{t('govpanel.no_events', 'No events yet.')}</li>}
        </ul>
      </details>
    </div>
  );
}
