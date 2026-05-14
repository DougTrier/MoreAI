// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { useTranslation } from '../i18n';

interface SwarmGateConfig {
  project_root:                      string | null;
  active:                            boolean;
  require_compile_check:             boolean;
  patch_only:                        boolean;
  block_migration_edits:             boolean;
  require_human_approval_on_delete:  boolean;
}

export default function SwarmGatePanel() {
  const { t } = useTranslation();
  const [config, setConfig]     = useState<SwarmGateConfig | null>(null);
  const [status, setStatus]     = useState('');
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState('');

  const refresh = async () => {
    try {
      const [cfg, stat] = await Promise.all([
        invoke<SwarmGateConfig>('get_swarm_gate_config'),
        invoke<string>('get_swarm_gate_status'),
      ]);
      setConfig(cfg);
      setStatus(stat);
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => { refresh(); }, []);

  const pickDirectory = async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: t('swarmgate.pickDirTitle', 'Select Swarm Project Directory') });
      if (!selected || typeof selected !== 'string') return;
      setLoading(true);
      setError('');
      const cfg = await invoke<SwarmGateConfig>('set_swarm_project_root', { path: selected });
      setConfig(cfg);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const updateFlag = async (field: keyof SwarmGateConfig, value: boolean) => {
    if (!config) return;
    const next = { ...config, [field]: value };
    try {
      const cfg = await invoke<SwarmGateConfig>('update_swarm_gate_flags', {
        requireCompileCheck:           next.require_compile_check,
        patchOnly:                     next.patch_only,
        blockMigrationEdits:           next.block_migration_edits,
        requireHumanApprovalOnDelete:  next.require_human_approval_on_delete,
      });
      setConfig(cfg);
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  };

  const deactivate = async () => {
    try {
      await invoke('deactivate_swarm_gate');
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  };

  if (!config) return <div className="swarm-gate-panel"><p className="sg-loading">{t('swarmgate.loading', 'Loading gate config…')}</p></div>;

  return (
    <div className="swarm-gate-panel">
      <div className="sg-header">
        <div className="sg-title-row">
          <span className="sg-title">⬡ {t('swarmgate.title', 'Swarm Project Gate')}</span>
          <span className={`sg-badge ${config.active ? 'sg-badge--active' : 'sg-badge--off'}`}>
            {config.active ? t('swarmgate.active', 'ACTIVE') : t('swarmgate.inactive', 'INACTIVE')}
          </span>
        </div>
        <p className="sg-subtitle">
          {t('swarmgate.subtitle', 'Lock agent swarms to a specific project directory. Prevents agents from touching your live production source while they build in a copy.')}
        </p>
      </div>

      {/* Status bar */}
      {config.active && (
        <div className="sg-status-bar">
          <span className="sg-status-icon">🛡</span>
          <span className="sg-status-text">{status}</span>
        </div>
      )}

      {/* Project root picker */}
      <div className="sg-section">
        <label className="sg-label">{t('swarmgate.projectDirLabel', 'Project Directory (copy agents will write to)')}</label>
        <div className="sg-path-row">
          <div className="sg-path-display">
            {config.project_root ?? <span className="sg-path-empty">{t('swarmgate.notSet', 'Not set — agents are unrestricted')}</span>}
          </div>
          <button className="sg-btn sg-btn--pick" onClick={pickDirectory} disabled={loading}>
            {loading ? t('swarmgate.setting', 'Setting…') : t('swarmgate.pickDir', '📁 Pick Directory')}
          </button>
        </div>
      </div>

      {/* Gate flags */}
      <div className="sg-section">
        <label className="sg-label">{t('swarmgate.gateRules', 'Gate Rules')}</label>
        <div className="sg-flags">
          <GateFlag
            label={t('swarmgate.flagCompile', 'Require compile check after every edit')}
            detail={t('swarmgate.flagCompileDetail', 'Runs cargo check + tsc before marking a change complete')}
            checked={config.require_compile_check}
            onChange={v => updateFlag('require_compile_check', v)}
          />
          <GateFlag
            label={t('swarmgate.flagPatchOnly', 'Patch-only mode (no full file rewrites)')}
            detail={t('swarmgate.flagPatchOnlyDetail', 'Agents must produce diffs — not overwrite entire files')}
            checked={config.patch_only}
            onChange={v => updateFlag('patch_only', v)}
          />
          <GateFlag
            label={t('swarmgate.flagBlockMigration', 'Block migration file edits')}
            detail={t('swarmgate.flagBlockMigrationDetail', 'Applied .sql migration files are immutable — agents must create new ones')}
            checked={config.block_migration_edits}
            onChange={v => updateFlag('block_migration_edits', v)}
          />
          <GateFlag
            label={t('swarmgate.flagApproveDelete', 'Require approval on delete')}
            detail={t('swarmgate.flagApproveDeleteDetail', 'File/directory deletion requires human confirmation')}
            checked={config.require_human_approval_on_delete}
            onChange={v => updateFlag('require_human_approval_on_delete', v)}
          />
        </div>
      </div>

      {/* Conflict warning */}
      <div className="sg-conflict-notice">
        <span className="sg-conflict-icon">⚠</span>
        <div>
          <strong>{t('swarmgate.conflictWarningTitle', 'Running two instances?')}</strong> {t('swarmgate.conflictWarningBody', 'If you launch the copy while More AI is already running, change the copy\'s')} <code>tauri.conf.json</code> {t('swarmgate.conflictWarningIdentifier', 'identifier to')} <code>com.trieross.more-ai-swarm</code> — {t('swarmgate.conflictWarningReason', 'otherwise both instances share the same SQLite database and port bindings. See')} <code>SWARM_COPY_SETUP.md</code>.
        </div>
      </div>

      {/* Deactivate */}
      {config.active && (
        <button className="sg-btn sg-btn--deactivate" onClick={deactivate}>
          {t('swarmgate.deactivate', 'Deactivate Gate')}
        </button>
      )}

      {error && <div className="sg-error">{error}</div>}
    </div>
  );
}

function GateFlag({ label, detail, checked, onChange }: {
  label: string; detail: string; checked: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <label className="sg-flag">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <div className="sg-flag-text">
        <span className="sg-flag-label">{label}</span>
        <span className="sg-flag-detail">{detail}</span>
      </div>
    </label>
  );
}
