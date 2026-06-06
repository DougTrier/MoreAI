// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './DigitalTwinPanel.css';
import { useTranslation } from '../i18n';

// ── Types ──────────────────────────────────────────────────────────────────────

interface HardwareConstraints {
  cpu_arch?: string;
  ram_kb?: number;
  flash_kb?: number;
  cycle_time_ms?: number;
  safety_category?: string;
  communication_protocols: string[];
  capability_set: string[];
}

interface AasAsset {
  id: string;
  connection_id?: string;
  aas_id: string;
  asset_id: string;
  asset_type: string;
  display_name: string;
  constraints: HardwareConstraints;
  active: boolean;
  last_synced?: string;
  created_at: string;
}

interface AasConnection {
  id: string;
  name: string;
  url: string;
  auth_type: string;
  enabled: boolean;
  created_at: string;
}

const ASSET_TYPE_COLORS: Record<string, string> = {
  PLC: '#06b6d4', Robot: '#8b5cf6', Sensor: '#22c55e', Conveyor: '#f59e0b',
  HMI: '#6366f1', Drive: '#ec4899', Controller: '#14b8a6', Unknown: '#6b7280',
};

// ── Sub-components ─────────────────────────────────────────────────────────────

function ConstraintTag({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`dt-constraint-tag ${highlight ? 'dt-constraint-highlight' : ''}`}>
      <span className="dt-constraint-label">{label}</span>
      <span className="dt-constraint-value">{value}</span>
    </div>
  );
}

function AssetCard({
  asset, onActivate, onDeactivate, onDelete,
}: {
  asset: AasAsset;
  onActivate: (id: string) => void;
  onDeactivate: () => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation();
  const typeColor = ASSET_TYPE_COLORS[asset.asset_type] ?? ASSET_TYPE_COLORS.Unknown;
  const c = asset.constraints;

  return (
    <div className={`dt-asset-card ${asset.active ? 'dt-asset-active' : ''}`}>
      <div className="dt-asset-header">
        <div className="dt-asset-type-dot" style={{ background: typeColor }} />
        <div className="dt-asset-names">
          <div className="dt-asset-name">{asset.display_name}</div>
          <div className="dt-asset-type">{asset.asset_type}</div>
        </div>
        {asset.active && <span className="dt-active-badge">{t('twin.active', 'ACTIVE')}</span>}
        <div className="dt-asset-actions">
          {asset.active ? (
            <button className="dt-btn dt-btn-deactivate" onClick={onDeactivate}>{t('twin.deactivate', 'Deactivate')}</button>
          ) : (
            <button className="dt-btn dt-btn-activate" onClick={() => onActivate(asset.id)}>
              {t('twin.activate', 'Activate')}
            </button>
          )}
          <button className="dt-btn dt-btn-delete" onClick={() => onDelete(asset.id)}>✕</button>
        </div>
      </div>

      <div className="dt-constraint-grid">
        {c.cpu_arch && <ConstraintTag label="CPU" value={c.cpu_arch} />}
        {c.ram_kb != null && <ConstraintTag label="RAM" value={`${c.ram_kb} KB`} />}
        {c.flash_kb != null && <ConstraintTag label="Flash" value={`${c.flash_kb} KB`} />}
        {c.cycle_time_ms != null && <ConstraintTag label="Cycle" value={`${c.cycle_time_ms}ms`} highlight />}
        {c.safety_category && <ConstraintTag label="Safety" value={c.safety_category} highlight />}
        {c.communication_protocols.map(p => <ConstraintTag key={p} label="Protocol" value={p} />)}
      </div>

      {c.capability_set.length > 0 && (
        <div className="dt-capabilities">
          {c.capability_set.map(cap => <span key={cap} className="dt-cap-chip">{cap}</span>)}
        </div>
      )}

      <div className="dt-asset-footer">
        <span className="dt-asset-id">AAS: {asset.aas_id.slice(0, 32)}{asset.aas_id.length > 32 ? '…' : ''}</span>
        {asset.last_synced && (
          <span className="dt-asset-synced">{t('twin.synced', 'Synced')} {new Date(asset.last_synced).toLocaleString()}</span>
        )}
      </div>
    </div>
  );
}

// ── Add Asset Form ─────────────────────────────────────────────────────────────

function AddAssetForm({ onAdded }: { onAdded: () => void }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    display_name: '', asset_type: 'PLC', aas_id: '', asset_id: '',
    cpu_arch: '', ram_kb: '', flash_kb: '', cycle_time_ms: '', safety_category: '',
    protocols: '', capability_set: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!form.display_name.trim()) { setError('Display name required.'); return; }
    setSaving(true); setError(null);
    try {
      await invoke('create_manual_asset', {
        input: {
          connection_id: null,
          aas_id: form.aas_id.trim() || `manual:${Date.now()}`,
          asset_id: form.asset_id.trim() || `asset:${Date.now()}`,
          display_name: form.display_name.trim(),
          asset_type: form.asset_type,
          cpu_arch: form.cpu_arch.trim() || null,
          ram_kb: form.ram_kb ? parseInt(form.ram_kb, 10) : null,
          flash_kb: form.flash_kb ? parseInt(form.flash_kb, 10) : null,
          cycle_time_ms: form.cycle_time_ms ? parseInt(form.cycle_time_ms, 10) : null,
          safety_category: form.safety_category.trim() || null,
          protocols: form.protocols.split(',').map(s => s.trim()).filter(Boolean),
          capability_set: form.capability_set.split(',').map(s => s.trim()).filter(Boolean),
        },
      });
      onAdded();
    } catch (e: any) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const f = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm(prev => ({ ...prev, [k]: e.target.value }));

  return (
    <div className="dt-add-form">
      <div className="dt-form-title">{t('twin.addAssetManually', 'Add Asset Manually')}</div>
      {error && <div className="dt-form-error">{error}</div>}
      <div className="dt-form-grid">
        <label>{t('twin.nameLabel', 'Name')} *<input name="display_name" value={form.display_name} onChange={f('display_name')} placeholder={t('twin.namePlaceholder', 'Siemens S7-1200 Line 3')} /></label>
        <label>{t('twin.assetType', 'Asset Type')}<select name="asset_type" value={form.asset_type} onChange={f('asset_type')}>
          {['PLC', 'Robot', 'Sensor', 'Conveyor', 'HMI', 'Drive', 'Controller', 'Unknown'].map(assetType =>
            <option key={assetType} value={assetType}>{assetType}</option>)}
        </select></label>
        <label>{t('twin.aasId', 'AAS ID')}<input name="aas_id" value={form.aas_id} onChange={f('aas_id')} placeholder={t('twin.aasIdPlaceholder', 'auto-generated if blank')} /></label>
        <label>{t('twin.assetId', 'Asset ID')}<input name="asset_id" value={form.asset_id} onChange={f('asset_id')} placeholder={t('twin.assetIdPlaceholder', 'physical asset identifier')} /></label>
        <label>{t('twin.cpuArch', 'CPU Architecture')}<input name="cpu_arch" value={form.cpu_arch} onChange={f('cpu_arch')} placeholder={t('twin.cpuArchPlaceholder', 'ARM Cortex-M4')} /></label>
        <label>{t('twin.ramKb', 'RAM (KB)')}<input name="ram_kb" type="number" value={form.ram_kb} onChange={f('ram_kb')} placeholder="150" /></label>
        <label>{t('twin.flashKb', 'Flash (KB)')}<input name="flash_kb" type="number" value={form.flash_kb} onChange={f('flash_kb')} placeholder="1024" /></label>
        <label>{t('twin.cycleTimeMs', 'Cycle Time (ms)')}<input name="cycle_time_ms" type="number" value={form.cycle_time_ms} onChange={f('cycle_time_ms')} placeholder="10" /></label>
        <label>{t('twin.safetyCategory', 'Safety Category')}<input name="safety_category" value={form.safety_category} onChange={f('safety_category')} placeholder={t('twin.safetyCategoryPlaceholder', 'SIL 2 / PLd / Cat 3')} /></label>
        <label>{t('twin.protocols', 'Protocols (comma-sep)')}<input name="protocols" value={form.protocols} onChange={f('protocols')} placeholder={t('twin.protocolsPlaceholder', 'PROFINET, OPC-UA, MQTT')} /></label>
        <label className="dt-form-full">{t('twin.capabilities', 'Capabilities (comma-sep)')}<input name="capability_set" value={form.capability_set} onChange={f('capability_set')} placeholder={t('twin.capabilitiesPlaceholder', 'analog input, digital output, motion control')} /></label>
      </div>
      <button className="dt-btn-save" onClick={save} disabled={saving}>
        {saving ? t('twin.adding', 'Adding…') : t('twin.addAsset', 'Add Asset')}
      </button>
    </div>
  );
}

// ── AAS Server Form ────────────────────────────────────────────────────────────

function AddServerForm({ onAdded }: { onAdded: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('http://localhost:4001/api/v3');
  const [authType, setAuthType] = useState('none');
  const [authValue, setAuthValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const test = async () => {
    if (!url.trim()) return;
    setTesting(true); setTestResult(null);
    try {
      // Save temp, test, delete — or just test inline
      const id = await invoke<string>('add_aas_connection', { name: name || 'test', url, authType, authValue });
      const r = await invoke<{ ok: boolean; message: string }>('test_aas_connection', { connectionId: id });
      if (!r.ok) {
        await invoke('remove_aas_connection', { connectionId: id });
      }
      setTestResult(r);
      if (r.ok) { onAdded(); }
    } catch (e: any) {
      setError(String(e));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (!name.trim() || !url.trim()) { setError('Name and URL required.'); return; }
    setSaving(true); setError(null);
    try {
      await invoke('add_aas_connection', { name, url, authType, authValue });
      onAdded();
    } catch (e: any) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="dt-add-form">
      <div className="dt-form-title">{t('twin.connectAasServer', 'Connect AAS Server')}</div>
      <p className="dt-form-hint">
        {t('twin.aasServerHint', 'Basyx, Eclipse AAS4J, or any IDTA-compliant REST server. Uses the standard /shells endpoint.')}
      </p>
      {error && <div className="dt-form-error">{error}</div>}
      {testResult && (
        <div className={`dt-test-result ${testResult.ok ? 'ok' : 'fail'}`}>{testResult.message}</div>
      )}
      <div className="dt-form-grid">
        <label>{t('twin.connectionName', 'Connection Name')} *<input name="connection_name" value={name} onChange={e => setName(e.target.value)} placeholder={t('twin.connectionNamePlaceholder', 'Plant Floor AAS Server')} /></label>
        <label>{t('twin.serverUrl', 'Server URL')} *<input name="server_url" value={url} onChange={e => setUrl(e.target.value)} placeholder="http://localhost:4001/api/v3" /></label>
        <label>{t('twin.authType', 'Auth Type')}<select value={authType} onChange={e => setAuthType(e.target.value)}>
          <option value="none">{t('twin.authNone', 'None')}</option>
          <option value="basic">{t('twin.authBasic', 'Basic (base64 user:pass)')}</option>
          <option value="bearer">{t('twin.authBearer', 'Bearer token')}</option>
        </select></label>
        {authType !== 'none' && (
          <label>{t('twin.authValue', 'Auth Value')}<input name="auth_value" value={authValue} onChange={e => setAuthValue(e.target.value)}
            placeholder={authType === 'basic' ? t('twin.base64Credentials', 'base64 credentials') : t('twin.bearerToken', 'Bearer token')} /></label>
        )}
      </div>
      <div className="dt-form-actions">
        <button className="dt-btn-test" onClick={test} disabled={testing || saving}>
          {testing ? t('twin.testing', 'Testing…') : t('twin.testAndConnect', 'Test & Connect')}
        </button>
        <button className="dt-btn-save" onClick={save} disabled={saving || testing}>
          {saving ? t('twin.saving', 'Saving…') : t('twin.saveConnection', 'Save Connection')}
        </button>
      </div>
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────────

export default function DigitalTwinPanel() {
  const { t } = useTranslation();
  const [assets, setAssets]       = useState<AasAsset[]>([]);
  const [connections, setConnections] = useState<AasConnection[]>([]);
  const [tab, setTab]             = useState<'assets' | 'add_manual' | 'add_server'>('assets');
  const [syncing, setSyncing]     = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [a, c] = await Promise.all([
      invoke<AasAsset[]>('list_aas_assets').catch(() => []),
      invoke<AasConnection[]>('list_aas_connections').catch(() => []),
    ]);
    setAssets(a);
    setConnections(c);
  }, []);

  useEffect(() => { load(); }, [load]);

  const activate = async (id: string) => {
    await invoke('activate_digital_twin', { assetId: id }).catch(() => {});
    await load();
  };

  const deactivate = async () => {
    await invoke('deactivate_digital_twin').catch(() => {});
    await load();
  };

  const deleteAsset = async (id: string) => {
    await invoke('delete_aas_asset', { assetId: id }).catch(() => {});
    await load();
  };

  const syncConnection = async (connId: string) => {
    setSyncing(connId); setSyncError(null);
    try {
      await invoke('sync_aas_assets', { connectionId: connId });
      await load();
    } catch (e: any) {
      setSyncError(String(e));
    } finally {
      setSyncing(null);
    }
  };

  const activeAsset = assets.find(a => a.active);

  return (
    <div className="dt-panel">
      <div className="dt-header">
        <h3 className="dt-title">{t('twin.title', 'Industrial Digital Twin Mirror')}</h3>
        <p className="dt-desc">
          {t('twin.desc', 'Connect an AAS (Asset Administration Shell / IEC 63278) server or manually configure hardware constraints. Activate an asset to inject its constraints into the IDE system prompt.')}
        </p>
      </div>

      {activeAsset && (
        <div className="dt-active-banner">
          <div className="dt-active-banner-dot" />
          <span>{t('twin.activeTwin', 'Active twin:')} <strong>{activeAsset.display_name}</strong></span>
          {activeAsset.constraints.cycle_time_ms != null && (
            <span className="dt-active-cycle">{activeAsset.constraints.cycle_time_ms}ms cycle</span>
          )}
          {activeAsset.constraints.safety_category && (
            <span className="dt-active-safety">{activeAsset.constraints.safety_category}</span>
          )}
          <button className="dt-deactivate-link" onClick={deactivate}>{t('twin.deactivate', 'Deactivate')}</button>
        </div>
      )}

      <div className="dt-tabs">
        <button className={`dt-tab ${tab === 'assets' ? 'active' : ''}`} onClick={() => setTab('assets')}>
          {t('twin.tabAssets', 'Assets')} {assets.length > 0 && <span className="dt-count">{assets.length}</span>}
        </button>
        <button className={`dt-tab ${tab === 'add_manual' ? 'active' : ''}`} onClick={() => setTab('add_manual')}>
          {t('twin.tabAddManual', 'Add Manual')}
        </button>
        <button className={`dt-tab ${tab === 'add_server' ? 'active' : ''}`} onClick={() => setTab('add_server')}>
          {t('twin.tabAasServer', 'AAS Server')}
        </button>
      </div>

      <div className="dt-body">
        {tab === 'assets' && (
          <div className="dt-assets-panel">
            {connections.length > 0 && (
              <div className="dt-connections-bar">
                {connections.map(conn => (
                  <div key={conn.id} className="dt-connection-chip">
                    <span className="dt-connection-name">{conn.name}</span>
                    <button className="dt-sync-btn"
                      onClick={() => syncConnection(conn.id)}
                      disabled={syncing === conn.id}>
                      {syncing === conn.id ? t('twin.syncing', 'Syncing…') : `↻ ${t('twin.sync', 'Sync')}`}
                    </button>
                  </div>
                ))}
                {syncError && <span className="dt-sync-error">{syncError}</span>}
              </div>
            )}
            {assets.length === 0 ? (
              <div className="dt-empty">
                <p>{t('twin.noAssetsYet', 'No assets configured yet.')}</p>
                <p>{t('twin.noAssetsHint', 'Add an asset manually or connect an AAS server.')}</p>
              </div>
            ) : (
              <div className="dt-assets-list">
                {assets.map(a => (
                  <AssetCard key={a.id} asset={a}
                    onActivate={activate} onDeactivate={deactivate} onDelete={deleteAsset} />
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'add_manual' && (
          <AddAssetForm onAdded={() => { load(); setTab('assets'); }} />
        )}

        {tab === 'add_server' && (
          <AddServerForm onAdded={() => { load(); setTab('assets'); }} />
        )}
      </div>
    </div>
  );
}

