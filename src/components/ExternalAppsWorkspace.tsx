// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AppWindow } from 'lucide-react';
import { useTranslation } from '../i18n';

// ── Types ────────────────────────────────────────────────────────────────────

interface CapabilityDef { capability_id: string; description: string; }

interface KnownAppTemplate {
  id: string;
  display_name: string;
  execution_mode: string;
  script_api: string | null;
  capabilities: CapabilityDef[];
  allowed_actions: string[];
  blocked_actions: string[];
}

interface ExternalAppSummary {
  id: string;
  display_name: string;
  execution_mode: string;
  authorized: boolean;
  capability_count: number;
  execution_count: number;
}

interface AppExecution {
  id: string;
  app_id: string;
  capability_ids: string[];
  script_text: string | null;
  output_path: string | null;
  status: string;
  error: string | null;
  executed_at: string | null;
  created_at: string;
}

type Tab = 'registry' | 'add' | 'scan' | 'executions';

interface ScannedApp {
  name: string;
  version: string | null;
  publisher: string | null;
  install_location: string | null;
  exe_path: string | null;
}

// ── Styles ───────────────────────────────────────────────────────────────────

const ws: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', height: '100%',
  background: '#0f1117', color: '#e2e8f0', fontFamily: 'Inter, sans-serif', overflow: 'hidden',
};
const header: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12,
  padding: '16px 20px 12px', borderBottom: '1px solid #1e293b', flexShrink: 0,
};
const tabBar: React.CSSProperties = {
  display: 'flex', gap: 4, padding: '10px 20px 0',
  borderBottom: '1px solid #1e293b', flexShrink: 0,
};
const body: React.CSSProperties = { flex: 1, overflowY: 'auto', padding: 20 };
const panel: React.CSSProperties = {
  background: '#161b27', border: '1px solid #1e293b', borderRadius: 8, padding: 16, marginBottom: 16,
};
const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' };
const th: React.CSSProperties = {
  textAlign: 'left', color: '#64748b', fontWeight: 500,
  padding: '6px 8px', borderBottom: '1px solid #1e293b',
};
const td: React.CSSProperties = {
  padding: '8px', borderBottom: '1px solid #1a2133', color: '#cbd5e1', verticalAlign: 'middle',
};
const input: React.CSSProperties = {
  background: '#0f1117', border: '1px solid #334155', borderRadius: 6,
  color: '#e2e8f0', padding: '7px 10px', fontSize: '0.83rem', width: '100%', boxSizing: 'border-box',
};
const btnPrimary: React.CSSProperties = {
  padding: '8px 18px', background: '#7c3aed', border: 'none', borderRadius: 6,
  color: '#fff', fontWeight: 600, fontSize: '0.83rem', cursor: 'pointer',
};
const btnSecondary: React.CSSProperties = {
  padding: '6px 14px', background: 'transparent', border: '1px solid #334155',
  borderRadius: 6, color: '#94a3b8', fontSize: '0.78rem', cursor: 'pointer',
};
const btnDanger: React.CSSProperties = {
  padding: '4px 10px', background: 'transparent', border: '1px solid #7f1d1d',
  borderRadius: 4, color: '#f87171', fontSize: '0.72rem', cursor: 'pointer',
};

function modeBadge(mode: string) {
  const map: Record<string, [string, string]> = {
    cli:           ['#0ea5e9', 'CLI'],
    scripted:      ['#a78bfa', 'Scripted'],
    ui_automation: ['#f59e0b', 'UI Auto'],
  };
  const [color, label] = map[mode] ?? ['#64748b', mode];
  return (
    <span style={{
      display: 'inline-block', padding: '2px 7px', borderRadius: 4, fontSize: '0.68rem',
      fontWeight: 600, background: color + '22', color, border: `1px solid ${color}44`,
    }}>
      {label}
    </span>
  );
}

function statusBadge(status: string) {
  const map: Record<string, string> = {
    success: '#34d399', failed: '#f87171', running: '#60a5fa',
    pending: '#94a3b8', blocked: '#ef4444', approved: '#4ade80',
  };
  const color = map[status] ?? '#64748b';
  return (
    <span style={{
      display: 'inline-block', padding: '2px 7px', borderRadius: 4, fontSize: '0.68rem',
      fontWeight: 600, background: color + '22', color, border: `1px solid ${color}44`,
    }}>
      {status}
    </span>
  );
}

function fmtDate(iso: string | null) {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

// ── Registry Panel ──────────────────────────────────────────────────────────

function RegistryPanel({ onEdit, onAdd }: { onEdit: (id: string) => void; onAdd: () => void }) {
  const { t } = useTranslation();
  const [apps, setApps] = useState<ExternalAppSummary[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [executions, setExecutions] = useState<AppExecution[]>([]);

  const load = useCallback(async () => {
    try { setApps(await invoke<ExternalAppSummary[]>('list_external_apps')); } catch {}
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleExpand = async (id: string) => {
    if (expanded === id) { setExpanded(null); return; }
    setExpanded(id);
    try {
      setExecutions(await invoke<AppExecution[]>('list_app_executions', { appId: id, limit: 5 }));
    } catch {}
  };

  const handleRevoke = async (id: string, authorized: boolean) => {
    await invoke(authorized ? 'revoke_external_app' : 'restore_external_app', { appId: id });
    setApps(a => a.map(x => x.id === id ? { ...x, authorized: !authorized } : x));
  };

  const handleDelete = async (id: string) => {
    await invoke('delete_external_app', { appId: id });
    setApps(a => a.filter(x => x.id !== id));
    if (expanded === id) setExpanded(null);
  };

  if (apps.length === 0) {
    return (
      <div style={panel}>
        <p style={{ color: '#475569', fontSize: '0.85rem', textAlign: 'center', padding: '30px 0' }}>
          {t('extapp.noApps', 'No apps registered yet. Click')}{' '}
          <button
            onClick={onAdd}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: '#c4b5fd', fontWeight: 700, fontSize: 'inherit', textDecoration: 'underline' }}
          >{t('extapp.addApp', '+ Add App')}</button>{' '}
          {t('extapp.noAppsTrail', 'to authorize an external application as a worker.')}
        </p>
      </div>
    );
  }

  return (
    <div style={panel}>
      <h3 style={{ fontSize: '0.85rem', fontWeight: 600, color: '#c4b5fd', margin: '0 0 12px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {t('extapp.authorizedApps', 'Authorized Applications')}
      </h3>
      <table style={table}>
        <thead>
          <tr>
            {[t('extapp.thApp', 'Application'), t('extapp.thMode', 'Mode'), t('extapp.thCapabilities', 'Capabilities'), t('extapp.thExecutions', 'Executions'), t('extapp.thStatus', 'Status'), t('extapp.thActions', 'Actions')].map(h => (
              <th key={h} style={th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {apps.map(a => (
            <>
              <tr
                key={a.id}
                style={{ cursor: 'pointer' }}
                onClick={() => handleExpand(a.id)}
              >
                <td style={{ ...td, fontWeight: 600, color: '#f1f5f9' }}>{a.display_name}</td>
                <td style={td}>{modeBadge(a.execution_mode)}</td>
                <td style={{ ...td, color: '#94a3b8' }}>{a.capability_count}</td>
                <td style={{ ...td, color: '#94a3b8' }}>{a.execution_count}</td>
                <td style={td}>
                  {a.authorized
                    ? <span style={{ color: '#34d399', fontSize: '0.75rem' }}>✅ {t('extapp.authorized', 'Authorized')}</span>
                    : <span style={{ color: '#f87171', fontSize: '0.75rem' }}>🚫 {t('extapp.revoked', 'Revoked')}</span>
                  }
                </td>
                <td style={{ ...td, display: 'flex', gap: 6 }}>
                  <button style={btnSecondary} onClick={e => { e.stopPropagation(); onEdit(a.id); }}>{t('extapp.edit', 'Edit')}</button>
                  <button style={btnDanger} onClick={e => { e.stopPropagation(); handleRevoke(a.id, a.authorized); }}>
                    {a.authorized ? t('extapp.revoke', 'Revoke') : t('extapp.restore', 'Restore')}
                  </button>
                  <button style={{ ...btnDanger, borderColor: '#450a0a' }} onClick={e => { e.stopPropagation(); handleDelete(a.id); }}>✕</button>
                </td>
              </tr>
              {expanded === a.id && (
                <tr key={a.id + '_exp'}>
                  <td colSpan={6} style={{ ...td, background: '#0f1117', padding: '12px 16px' }}>
                    <div style={{ fontSize: '0.75rem', color: '#64748b', marginBottom: 8 }}>{t('extapp.recentExecutions', 'Recent executions')}</div>
                    {executions.length === 0
                      ? <span style={{ color: '#475569', fontSize: '0.78rem' }}>{t('extapp.noExecutions', 'No executions yet.')}</span>
                      : (
                        <table style={{ ...table, fontSize: '0.73rem' }}>
                          <thead><tr>
                            {[t('extapp.thCapabilities', 'Capabilities'), t('extapp.thStatus', 'Status'), t('extapp.thOutput', 'Output'), t('extapp.thTime', 'Time')].map(h => <th key={h} style={th}>{h}</th>)}
                          </tr></thead>
                          <tbody>
                            {executions.map(e => (
                              <tr key={e.id}>
                                <td style={td}>{e.capability_ids.join(', ') || '—'}</td>
                                <td style={td}>{statusBadge(e.status)}</td>
                                <td style={{ ...td, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.output_path ?? '—'}</td>
                                <td style={{ ...td, color: '#475569' }}>{fmtDate(e.executed_at ?? e.created_at)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )
                    }
                  </td>
                </tr>
              )}
            </>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Add / Edit App Panel ────────────────────────────────────────────────────

function AddAppPanel({ editId, prefill, onDone }: { editId: string | null; prefill?: ScannedApp | null; onDone: () => void }) {
  const { t } = useTranslation();
  const [templates, setTemplates] = useState<KnownAppTemplate[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<KnownAppTemplate | null>(null);
  const [step, setStep] = useState<'pick' | 'form'>(editId || prefill ? 'form' : 'pick');

  // Form fields
  const [appId,         setAppId]         = useState('');
  const [displayName,   setDisplayName]   = useState('');
  const [exePath,       setExePath]       = useState('');
  const [execMode,      setExecMode]      = useState('cli');
  const [scriptApi,     setScriptApi]     = useState('');
  const [notes,         setNotes]         = useState('');
  const [capabilities,  setCapabilities]  = useState<CapabilityDef[]>([]);
  const [allowedActions, setAllowed]      = useState<string[]>([]);
  const [blockedActions, setBlocked]      = useState<string[]>([]);
  const [newCapId,      setNewCapId]      = useState('');
  const [newCapDesc,    setNewCapDesc]    = useState('');
  const [saving,        setSaving]        = useState(false);
  const [err,           setErr]           = useState('');

  useEffect(() => {
    invoke<KnownAppTemplate[]>('get_known_app_templates').then(setTemplates).catch(() => {});
    if (editId) {
      invoke<{ id: string; display_name: string; exe_path: string | null; execution_mode: string;
               script_api: string | null; notes: string | null; capabilities: Array<{ capability_id: string; description: string }>;
               allowed_actions: string[]; blocked_actions: string[] }>(
        'get_external_app', { appId: editId }
      ).then(app => {
        setAppId(app.id);
        setDisplayName(app.display_name);
        setExePath(app.exe_path ?? '');
        setExecMode(app.execution_mode);
        setScriptApi(app.script_api ?? '');
        setNotes(app.notes ?? '');
        setCapabilities(app.capabilities.map(c => ({ capability_id: c.capability_id, description: c.description })));
        setAllowed(app.allowed_actions);
        setBlocked(app.blocked_actions);
      }).catch(() => {});
    } else if (prefill) {
      setDisplayName(prefill.name);
      setExePath(prefill.exe_path ?? prefill.install_location ?? '');
      setAppId(prefill.name.toLowerCase().replace(/[^a-z0-9]/g, '_'));
      setNotes(prefill.publisher ? `Publisher: ${prefill.publisher}${prefill.version ? ` v${prefill.version}` : ''}` : '');
    }
  }, [editId, prefill]);

  const pickTemplate = (t: KnownAppTemplate) => {
    setSelectedTemplate(t);
    setAppId(t.id);
    setDisplayName(t.display_name);
    setExecMode(t.execution_mode);
    setScriptApi(t.script_api ?? '');
    setCapabilities(t.capabilities);
    setAllowed(t.allowed_actions);
    setBlocked(t.blocked_actions);
    setStep('form');
  };

  const pickCustom = () => {
    setSelectedTemplate(null);
    setAppId(''); setDisplayName(''); setExecMode('cli');
    setScriptApi(''); setCapabilities([]); setAllowed([]); setBlocked([]);
    setStep('form');
  };

  const toggleAllowed = (id: string) => {
    setAllowed(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
    setBlocked(prev => prev.filter(x => x !== id));
  };

  const toggleBlocked = (id: string) => {
    setBlocked(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
    setAllowed(prev => prev.filter(x => x !== id));
  };

  const addCapability = () => {
    if (!newCapId.trim()) return;
    setCapabilities(c => [...c, { capability_id: newCapId.trim(), description: newCapDesc.trim() }]);
    setAllowed(a => [...a, newCapId.trim()]);
    setNewCapId(''); setNewCapDesc('');
  };

  const removeCapability = (id: string) => {
    setCapabilities(c => c.filter(x => x.capability_id !== id));
    setAllowed(a => a.filter(x => x !== id));
    setBlocked(b => b.filter(x => x !== id));
  };

  const handleSave = async () => {
    if (!appId.trim() || !displayName.trim()) { setErr('App ID and Name are required.'); return; }
    setSaving(true); setErr('');
    try {
      await invoke('register_external_app', {
        appId: appId.trim(),
        displayName: displayName.trim(),
        exePath: exePath.trim() || null,
        executionMode: execMode,
        versionPattern: null,
        scriptApi: scriptApi.trim() || null,
        allowedActions: allowedActions,
        blockedActions: blockedActions,
        capabilities,
        notes: notes.trim() || null,
      });
      onDone();
    } catch (e) { setErr(String(e)); }
    finally { setSaving(false); }
  };

  const TEMPLATE_ICONS: Record<string, string> = {
    ffmpeg: '🎬', imagemagick: '🖼️', blender: '🧊', inkscape: '✏️',
    davinci_resolve: '🎞️', vs_code: '💻', gimp: '🎨',
  };

  if (step === 'pick') {
    return (
      <div style={panel}>
        <h3 style={{ fontSize: '0.85rem', fontWeight: 600, color: '#c4b5fd', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
          {t('extapp.selectApplication', 'Select Application')}
        </h3>
        <p style={{ fontSize: '0.78rem', color: '#64748b', marginBottom: 16 }}>
          {t('extapp.selectAppDesc', 'Choose a known app to use its pre-built capability contract, or add a custom app.')}
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 10 }}>
          {templates.map(tmpl => (
            <button
              key={tmpl.id}
              onClick={() => pickTemplate(tmpl)}
              style={{
                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                padding: '14px 10px', background: '#0f1117', border: '1px solid #1e293b',
                borderRadius: 8, cursor: 'pointer', transition: 'border-color 0.12s',
              }}
              onMouseEnter={e => (e.currentTarget.style.borderColor = '#7c3aed')}
              onMouseLeave={e => (e.currentTarget.style.borderColor = '#1e293b')}
            >
              <span style={{ fontSize: '1.6rem' }}>{TEMPLATE_ICONS[tmpl.id] ?? '🖥️'}</span>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#c4b5fd' }}>{tmpl.display_name}</span>
              <span style={{ fontSize: '0.68rem', color: '#64748b' }}>{tmpl.capabilities.length} {t('extapp.capabilities', 'capabilities')}</span>
              {modeBadge(tmpl.execution_mode)}
            </button>
          ))}
          <button
            onClick={pickCustom}
            style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
              padding: '14px 10px', background: '#0f1117', border: '1px dashed #334155',
              borderRadius: 8, cursor: 'pointer',
            }}
          >
            <span style={{ fontSize: '1.6rem' }}>⚙️</span>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#94a3b8' }}>{t('extapp.customApp', 'Custom App')}</span>
            <span style={{ fontSize: '0.68rem', color: '#475569' }}>{t('extapp.customAppDesc', 'Define your own contract')}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={panel}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
        {!editId && (
          <button style={btnSecondary} onClick={() => setStep('pick')}>← Back</button>
        )}
        <h3 style={{ fontSize: '0.85rem', fontWeight: 600, color: '#c4b5fd', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
          {editId ? t('extapp.editApplication', 'Edit Application') : selectedTemplate ? `${t('extapp.configure', 'Configure')} ${selectedTemplate.display_name}` : t('extapp.customApplication', 'Custom Application')}
        </h3>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{t('extapp.appId', 'App ID')}</span>
          <input style={input} value={appId} onChange={e => setAppId(e.target.value)} placeholder="ffmpeg" disabled={!!selectedTemplate || !!editId} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{t('extapp.displayName', 'Display Name')}</span>
          <input style={input} value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder="FFmpeg" />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{t('extapp.executablePath', 'Executable Path (optional)')}</span>
          <input style={input} value={exePath} onChange={e => setExePath(e.target.value)} placeholder="C:\Program Files\ffmpeg\bin\ffmpeg.exe" />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{t('extapp.executionMode', 'Execution Mode')}</span>
          <select
            style={{ ...input, appearance: 'none' }}
            value={execMode}
            onChange={e => setExecMode(e.target.value)}
          >
            <option value="cli">{t('extapp.modeCli', 'CLI — command-line / headless')}</option>
            <option value="scripted">{t('extapp.modeScripted', 'Scripted — native API (Python, UXP, etc.)')}</option>
            <option value="ui_automation">{t('extapp.modeUiAuto', 'UI Automation — last resort only')}</option>
          </select>
        </label>
        {execMode !== 'cli' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{t('extapp.scriptApi', 'Script API')}</span>
            <input style={input} value={scriptApi} onChange={e => setScriptApi(e.target.value)} placeholder="Python bpy API" />
          </label>
        )}
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, gridColumn: '1 / -1' }}>
          <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>{t('extapp.notes', 'Notes (optional)')}</span>
          <input style={input} value={notes} onChange={e => setNotes(e.target.value)} placeholder={t('extapp.notesPlaceholder', 'Version notes, setup requirements...')} />
        </label>
      </div>

      {/* Capability contract */}
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: '0.78rem', color: '#94a3b8', fontWeight: 600, marginBottom: 8 }}>
          {t('extapp.capabilityContract', 'Capability Contract')}
        </div>
        {capabilities.length === 0 && (
          <p style={{ color: '#475569', fontSize: '0.75rem', marginBottom: 8 }}>{t('extapp.noCapabilities', 'No capabilities defined yet.')}</p>
        )}
        <table style={{ ...table, marginBottom: 10 }}>
          <thead>
            <tr>
              <th style={th}>{t('extapp.capId', 'Capability ID')}</th>
              <th style={th}>{t('extapp.capDesc', 'Description')}</th>
              <th style={{ ...th, width: 120 }}>{t('extapp.capAllowed', 'Allowed')}</th>
              <th style={{ ...th, width: 80 }}>{t('extapp.capBlocked', 'Blocked')}</th>
              <th style={{ ...th, width: 40 }}></th>
            </tr>
          </thead>
          <tbody>
            {capabilities.map(c => (
              <tr key={c.capability_id}>
                <td style={{ ...td, fontFamily: 'monospace', fontSize: '0.75rem', color: '#a78bfa' }}>{c.capability_id}</td>
                <td style={{ ...td, color: '#94a3b8', fontSize: '0.75rem' }}>{c.description}</td>
                <td style={td}>
                  <input type="checkbox" checked={allowedActions.includes(c.capability_id)}
                    onChange={() => toggleAllowed(c.capability_id)} />
                </td>
                <td style={td}>
                  <input type="checkbox" checked={blockedActions.includes(c.capability_id)}
                    onChange={() => toggleBlocked(c.capability_id)} />
                </td>
                <td style={td}>
                  <button style={{ ...btnDanger, padding: '2px 6px' }} onClick={() => removeCapability(c.capability_id)}>✕</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input style={{ ...input, width: 140 }} value={newCapId} onChange={e => setNewCapId(e.target.value)}
            placeholder="capability_id" onKeyDown={e => e.key === 'Enter' && addCapability()} />
          <input style={{ ...input, flex: 1 }} value={newCapDesc} onChange={e => setNewCapDesc(e.target.value)}
            placeholder={t('extapp.capDescPlaceholder', 'Description…')} onKeyDown={e => e.key === 'Enter' && addCapability()} />
          <button style={{ ...btnSecondary, whiteSpace: 'nowrap' }} onClick={addCapability}>{t('extapp.addCap', '+ Add')}</button>
        </div>
      </div>

      {execMode === 'ui_automation' && (
        <div style={{ background: '#451a0322', border: '1px solid #b45309', borderRadius: 6, padding: '10px 14px', marginBottom: 14, fontSize: '0.78rem', color: '#fbbf24' }}>
          ⚠ UI Automation mode is less reliable. Scripts are logged in full but cannot guarantee deterministic execution. Use CLI or Scripted mode whenever possible.
        </div>
      )}

      {err && <p style={{ color: '#f87171', fontSize: '0.78rem', marginBottom: 10 }}>{err}</p>}

      <div style={{ display: 'flex', gap: 10 }}>
        <button style={btnPrimary} onClick={handleSave} disabled={saving}>
          {saving ? t('extapp.saving', 'Saving…') : editId ? t('extapp.updateApp', 'Update App') : t('extapp.registerApp', 'Register App')}
        </button>
        <button style={btnSecondary} onClick={onDone}>{t('extapp.cancel', 'Cancel')}</button>
      </div>
    </div>
  );
}

// ── Execution Log Panel ─────────────────────────────────────────────────────

function ExecutionLogPanel() {
  const { t } = useTranslation();
  const [executions, setExecutions] = useState<AppExecution[]>([]);
  const [apps,       setApps]       = useState<ExternalAppSummary[]>([]);
  const [filterApp,  setFilterApp]  = useState('');

  useEffect(() => {
    invoke<AppExecution[]>('list_all_app_executions', { limit: 100 }).then(setExecutions).catch(() => {});
    invoke<ExternalAppSummary[]>('list_external_apps').then(setApps).catch(() => {});
  }, []);

  const displayed = filterApp ? executions.filter(e => e.app_id === filterApp) : executions;
  const appName = (id: string) => apps.find(a => a.id === id)?.display_name ?? id;

  if (displayed.length === 0) {
    return (
      <div style={panel}>
        <p style={{ color: '#475569', fontSize: '0.85rem', textAlign: 'center', padding: '30px 0' }}>
          {t('extapp.noExecHistory', 'No execution history yet. Executions appear here after authorized app actions are run.')}
        </p>
      </div>
    );
  }

  return (
    <div style={panel}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <h3 style={{ fontSize: '0.85rem', fontWeight: 600, color: '#c4b5fd', margin: 0, textTransform: 'uppercase', letterSpacing: '0.06em', flex: 1 }}>
          {t('extapp.executionLog', 'Execution Log')}
        </h3>
        <select
          style={{ ...input, width: 180 }}
          value={filterApp}
          onChange={e => setFilterApp(e.target.value)}
        >
          <option value="">{t('extapp.allApplications', 'All applications')}</option>
          {apps.map(a => <option key={a.id} value={a.id}>{a.display_name}</option>)}
        </select>
      </div>
      <table style={table}>
        <thead>
          <tr>{[t('extapp.thApp', 'Application'), t('extapp.thCapabilities', 'Capabilities'), t('extapp.thStatus', 'Status'), t('extapp.thOutput', 'Output'), t('extapp.thTime', 'Time')].map(h => <th key={h} style={th}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {displayed.map(e => (
            <tr key={e.id}>
              <td style={{ ...td, fontWeight: 600, color: '#f1f5f9' }}>{appName(e.app_id)}</td>
              <td style={{ ...td, fontFamily: 'monospace', fontSize: '0.73rem', color: '#a78bfa' }}>
                {e.capability_ids.join(', ') || '—'}
              </td>
              <td style={td}>{statusBadge(e.status)}</td>
              <td style={{ ...td, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.73rem', color: '#64748b' }}>
                {e.output_path ?? (e.error ? <span style={{ color: '#f87171' }}>{e.error}</span> : '—')}
              </td>
              <td style={{ ...td, fontSize: '0.72rem', color: '#475569' }}>
                {fmtDate(e.executed_at ?? e.created_at)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Scan Panel (Phase 30B) ──────────────────────────────────────────────────

function ScanPanel({ onImport }: { onImport: (app: ScannedApp) => void }) {
  const { t } = useTranslation();
  const [scanning, setScanning]   = useState(false);
  const [results,  setResults]    = useState<ScannedApp[]>([]);
  const [filter,   setFilter]     = useState('');
  const [scanned,  setScanned]    = useState(false);
  const [err,      setErr]        = useState('');

  const handleScan = async () => {
    setScanning(true); setErr(''); setResults([]);
    try {
      const apps = await invoke<ScannedApp[]>('scan_installed_apps');
      setResults(apps);
      setScanned(true);
    } catch (e) { setErr(String(e)); }
    finally { setScanning(false); }
  };

  const visible = filter.trim()
    ? results.filter(a => a.name.toLowerCase().includes(filter.toLowerCase())
        || (a.publisher ?? '').toLowerCase().includes(filter.toLowerCase()))
    : results;

  return (
    <div style={panel}>
      <h3 style={{ fontSize: '0.85rem', fontWeight: 600, color: '#c4b5fd', margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {t('extapp.scanTitle', 'Scan Installed Applications')}
      </h3>
      <p style={{ fontSize: '0.78rem', color: '#64748b', marginBottom: 14 }}>
        {t('extapp.scanDesc', 'Reads the Windows registry to find all installed apps. Click Import on any app to bring it into the registry and define its capability contract.')}
      </p>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14 }}>
        <button style={btnPrimary} onClick={handleScan} disabled={scanning}>
          {scanning ? t('extapp.scanning', 'Scanning…') : t('extapp.scanNow', '🔍 Scan Installed Apps')}
        </button>
        {scanned && (
          <input
            style={{ ...input, width: 220, flex: 'none' }}
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder={t('extapp.filterApps', 'Filter apps…')}
          />
        )}
        {scanned && (
          <span style={{ fontSize: '0.78rem', color: '#64748b' }}>
            {visible.length} {t('extapp.appsFound', 'apps')}
          </span>
        )}
      </div>

      {err && <p style={{ color: '#f87171', fontSize: '0.78rem', marginBottom: 10 }}>{err}</p>}

      {!scanned && !scanning && (
        <p style={{ color: '#475569', fontSize: '0.82rem', textAlign: 'center', padding: '28px 0' }}>
          {t('extapp.scanHint', 'Click "Scan Installed Apps" to discover applications on this machine.')}
        </p>
      )}

      {scanned && visible.length === 0 && (
        <p style={{ color: '#475569', fontSize: '0.82rem', textAlign: 'center', padding: '20px 0' }}>
          {t('extapp.noScanResults', 'No applications found matching your filter.')}
        </p>
      )}

      {visible.length > 0 && (
        <div style={{ overflowY: 'auto', maxHeight: 480 }}>
          <table style={table}>
            <thead>
              <tr>
                {[t('extapp.thApp', 'Application'), t('extapp.thVersion', 'Version'), t('extapp.thPublisher', 'Publisher'), t('extapp.thExePath', 'Exe Path'), ''].map((h, i) => (
                  <th key={i} style={th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((app, i) => (
                <tr key={i}>
                  <td style={{ ...td, fontWeight: 600, color: '#f1f5f9' }}>{app.name}</td>
                  <td style={{ ...td, color: '#94a3b8', fontSize: '0.75rem' }}>{app.version ?? '—'}</td>
                  <td style={{ ...td, color: '#64748b', fontSize: '0.75rem' }}>{app.publisher ?? '—'}</td>
                  <td style={{ ...td, color: '#475569', fontSize: '0.72rem', fontFamily: 'monospace', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {app.exe_path ?? (app.install_location ?? '—')}
                  </td>
                  <td style={td}>
                    <button style={btnSecondary} onClick={() => onImport(app)}>
                      {t('extapp.importApp', '+ Import')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Root ─────────────────────────────────────────────────────────────────────

export default function ExternalAppsWorkspace() {
  const { t } = useTranslation();
  const [tab,          setTab]         = useState<Tab>('registry');
  const [editId,       setEditId]      = useState<string | null>(null);
  const [importedApp,  setImportedApp] = useState<ScannedApp | null>(null);

  const TABS: { id: Tab; label: string }[] = [
    { id: 'registry',   label: t('extapp.tabRegistry', 'Registry') },
    { id: 'add',        label: editId ? t('extapp.tabEditApp', 'Edit App') : t('extapp.addApp', '+ Add App') },
    { id: 'scan',       label: t('extapp.tabScan', '🔍 Scan') },
    { id: 'executions', label: t('extapp.executionLog', 'Execution Log') },
  ];

  const handleEdit = (id: string) => {
    setEditId(id);
    setTab('add');
  };

  const handleAdd = () => {
    setEditId(null);
    setImportedApp(null);
    setTab('add');
  };

  const handleImportFromScan = (app: ScannedApp) => {
    setImportedApp(app);
    setEditId(null);
    setTab('add');
  };

  const handleDone = () => {
    setEditId(null);
    setImportedApp(null);
    setTab('registry');
  };

  return (
    <div style={ws}>
      <div style={header}>
        <AppWindow style={{ width: 28, height: 28, color: '#c4b5fd' }} />
        <h2 style={{ fontSize: '1.1rem', fontWeight: 600, color: '#f1f5f9', margin: 0 }}>{t('extapp.headerTitle', 'External Applications')}</h2>
        <span style={{ fontSize: '0.75rem', color: '#475569', marginLeft: 'auto' }}>Phase 30 / 30B</span>
      </div>
      <div style={tabBar}>
        {TABS.map(tabItem => (
          <button
            key={tabItem.id}
            onClick={() => { setTab(tabItem.id); if (tabItem.id !== 'add') { setEditId(null); setImportedApp(null); } }}
            style={{
              padding: '6px 16px', border: 'none', background: 'transparent',
              color: tab === tabItem.id ? '#c4b5fd' : '#94a3b8',
              fontSize: '0.82rem', fontWeight: 500, cursor: 'pointer',
              borderBottom: tab === tabItem.id ? '2px solid #c4b5fd' : '2px solid transparent',
              transition: 'color 0.15s, border-color 0.15s',
            }}
          >
            {tabItem.label}
          </button>
        ))}
      </div>
      <div style={body}>
        {tab === 'registry'   && <RegistryPanel onEdit={handleEdit} onAdd={handleAdd} />}
        {tab === 'add'        && <AddAppPanel editId={editId} prefill={importedApp} onDone={handleDone} />}
        {tab === 'scan'       && <ScanPanel onImport={handleImportFromScan} />}
        {tab === 'executions' && <ExecutionLogPanel />}
      </div>
    </div>
  );
}

