// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Phase 41 — Universal Hardware Bridge

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import type { ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import './HardwareBridgePanel.css';
import { useTranslation } from '../i18n';

interface DetectedDevice {
  id: string;
  friendly_name: string;
  vid: string | null;
  pid: string | null;
  class_guid: string;
  class_name: string;
  manufacturer: string;
  driver: string;
  connection: string;
  status: string;
  profile_id: string | null;
  first_seen: string;
  last_seen: string;
}

interface DeviceCapabilityProfile {
  id: string;
  device_id: string;
  friendly_name: string;
  manufacturer: string;
  capabilities: string[];
  prerequisites: string[];
  met_prereqs: boolean[];
  confidence: number;
  source: string;
  created_at: string;
}

interface SynthesizedApp {
  id: string;
  device_id: string;
  template_name: string;
  generated_code: string;
  llm_model_used: string;
  sandbox_verdict: string | null;
  sandbox_report: { violations: string[]; warnings: string[]; allowed_calls: string[] } | null;
  adversary_verdict: string | null;
  human_approved: boolean;
  approved_at: string | null;
  audit_entry_id: string | null;
  status: string;
  created_at: string;
}

interface SynthesisTemplate {
  name: string;
  label: string;
  description: string;
}

type Tab = 'devices' | 'synthesis';

// ── Source badge ──────────────────────────────────────────────────────────────

function SourceBadge({ source }: { source: string }) {
  const { t } = useTranslation();
  const cls = source === 'known_profile' ? 'hb-badge-known'
            : source === 'usb_ids'       ? 'hb-badge-usb'
            : 'hb-badge-class';
  const label = source === 'known_profile' ? t('hwbridge.source_known_profile', 'Known Profile')
              : source === 'usb_ids'       ? t('hwbridge.source_usb_ids', 'USB-IDs')
              : t('hwbridge.source_class_map', 'Class Map');
  return <span className={`hb-badge ${cls}`}>{label}</span>;
}

// ── Confidence bar ────────────────────────────────────────────────────────────

function ConfBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const cls = pct >= 80 ? 'hb-conf-high' : pct >= 50 ? 'hb-conf-mid' : 'hb-conf-low';
  return (
    <div className="hb-conf-bar-wrap">
      <div className={`hb-conf-bar ${cls}`} style={{ width: `${pct}%` }} />
      <span className="hb-conf-label">{pct}%</span>
    </div>
  );
}

// ── Sandbox verdict badge ─────────────────────────────────────────────────────

function VerdictBadge({ verdict }: { verdict: string | null }) {
  if (!verdict) return null;
  const cls = verdict === 'clean'     ? 'hb-verdict-clean'
            : verdict === 'warning'   ? 'hb-verdict-warn'
            : 'hb-verdict-violation';
  return <span className={`hb-verdict ${cls}`}>{verdict.toUpperCase()}</span>;
}

// ── Device card ───────────────────────────────────────────────────────────────

function DeviceCard({
  device,
  selected,
  onClick,
}: {
  device: DetectedDevice;
  selected: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const isLive = device.status === 'connected';
  return (
    <div
      className={`hb-device-card ${selected ? 'hb-device-card-selected' : ''} ${!isLive ? 'hb-device-card-offline' : ''}`}
      onClick={onClick}
    >
      <div className="hb-device-header">
        <span className={`hb-dot ${isLive ? 'hb-dot-live' : 'hb-dot-off'}`} />
        <span className="hb-device-name">{device.friendly_name}</span>
      </div>
      <div className="hb-device-meta">
        {device.vid && <span className="hb-chip">{t('hwbridge.vid_prefix', 'VID')} {device.vid}</span>}
        {device.pid && <span className="hb-chip">{t('hwbridge.pid_prefix', 'PID')} {device.pid}</span>}
        {device.class_name && device.class_name !== 'Unknown' && (
          <span className="hb-chip hb-chip-class">{device.class_name}</span>
        )}
        <span className="hb-chip hb-chip-conn">{device.connection}</span>
      </div>
      {device.manufacturer && (
        <div className="hb-device-mfr">{device.manufacturer}</div>
      )}
    </div>
  );
}

// ── Profile detail ────────────────────────────────────────────────────────────

function ProfileDetail({
  profile,
  device: _device,
  onBuild,
  building,
}: {
  profile: DeviceCapabilityProfile | null;
  device: DetectedDevice;
  onBuild: () => void;
  building: boolean;
}) {
  const { t } = useTranslation();
  if (!profile) {
    return (
      <div className="hb-profile-empty">
        <p>{t('hwbridge.no_capability_profile', 'No capability profile yet.')}</p>
        <button className="hb-btn hb-btn-primary" onClick={onBuild} disabled={building}>
          {building ? t('hwbridge.building', 'Building…') : t('hwbridge.build_profile', 'Build Profile')}
        </button>
      </div>
    );
  }

  return (
    <div className="hb-profile-detail">
      <div className="hb-profile-header">
        <div>
          <div className="hb-profile-title">{t('hwbridge.capability_profile', 'Capability Profile')}</div>
          <SourceBadge source={profile.source} />
        </div>
        <div className="hb-conf-wrap">
          <span className="hb-conf-title">{t('hwbridge.confidence', 'Confidence')}</span>
          <ConfBar value={profile.confidence} />
        </div>
      </div>

      <div className="hb-section-label">{t('hwbridge.capabilities', 'Capabilities')}</div>
      <div className="hb-caps">
        {profile.capabilities.map(c => (
          <span key={c} className="hb-cap-tag">{c.replace(/_/g, ' ')}</span>
        ))}
      </div>

      {profile.prerequisites.length > 0 && (
        <>
          <div className="hb-section-label">{t('hwbridge.prerequisites', 'Prerequisites')}</div>
          {profile.prerequisites.map((p, i) => (
            <div key={i} className={`hb-prereq ${profile.met_prereqs[i] ? 'hb-prereq-met' : 'hb-prereq-unmet'}`}>
              <span className="hb-prereq-icon">{profile.met_prereqs[i] ? '✓' : '!'}</span>
              {p}
              {!profile.met_prereqs[i] && (
                <span className="hb-prereq-note"> — {t('hwbridge.not_detected', 'not detected')}</span>
              )}
            </div>
          ))}
        </>
      )}

      <button className="hb-btn hb-btn-secondary" onClick={onBuild} disabled={building}>
        {building ? t('hwbridge.rebuilding', 'Rebuilding…') : t('hwbridge.rebuild_profile', 'Rebuild Profile')}
      </button>
    </div>
  );
}

// ── App card ──────────────────────────────────────────────────────────────────

function AppCard({
  app,
  onValidate,
  onApprove,
  validating,
  approving,
}: {
  app: SynthesizedApp;
  onValidate: () => void;
  onApprove: () => void;
  validating: boolean;
  approving: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);

  return (
    <div className="hb-app-card">
      <div className="hb-app-header" onClick={() => setExpanded(e => !e)}>
        <div className="hb-app-title-row">
          <span className="hb-app-template">{app.template_name.replace(/_/g, ' ')}</span>
          <span className={`hb-status-chip hb-status-${app.status}`}>{app.status}</span>
          {app.sandbox_verdict && <VerdictBadge verdict={app.sandbox_verdict} />}
          {app.human_approved && <span className="hb-approved-badge">✓ {t('hwbridge.approved', 'Approved')}</span>}
        </div>
        <span className="hb-expand-arrow">{expanded ? '▲' : '▼'}</span>
      </div>

      {expanded && (
        <div className="hb-app-body">
          <div className="hb-code-wrap">
            <pre className="hb-code">{app.generated_code}</pre>
          </div>

          {app.sandbox_report && (
            <div className="hb-sandbox-report">
              <div className="hb-section-label">{t('hwbridge.sandbox_report', 'Sandbox Report')}</div>
              {app.sandbox_report.violations.length > 0 && (
                <div className="hb-sandbox-section hb-sandbox-violations">
                  <strong>{t('hwbridge.violations', 'Violations')}</strong>
                  {app.sandbox_report.violations.map((v, i) => (
                    <div key={i} className="hb-sandbox-item">✗ {v}</div>
                  ))}
                </div>
              )}
              {app.sandbox_report.warnings.length > 0 && (
                <div className="hb-sandbox-section hb-sandbox-warnings">
                  <strong>{t('hwbridge.warnings', 'Warnings')}</strong>
                  {app.sandbox_report.warnings.map((w, i) => (
                    <div key={i} className="hb-sandbox-item">⚠ {w}</div>
                  ))}
                </div>
              )}
              {app.sandbox_report.allowed_calls.length > 0 && (
                <div className="hb-sandbox-section hb-sandbox-allowed">
                  <strong>{t('hwbridge.declared_scope', 'Declared scope')}</strong>
                  {app.sandbox_report.allowed_calls.map((a, i) => (
                    <div key={i} className="hb-sandbox-item">✓ {a}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {app.audit_entry_id && (
            <div className="hb-audit-note">
              {t('hwbridge.audit_entry', 'Audit entry')}: <code>{app.audit_entry_id.slice(0, 8)}…</code>
            </div>
          )}

          <div className="hb-app-actions">
            {!app.sandbox_verdict && (
              <button className="hb-btn hb-btn-primary" onClick={onValidate} disabled={validating}>
                {validating ? t('hwbridge.validating', 'Validating…') : t('hwbridge.run_sandbox', 'Run Sandbox (41D)')}
              </button>
            )}
            {app.sandbox_verdict && !app.human_approved && app.sandbox_verdict !== 'violation' && (
              <>
                {confirmApprove ? (
                  <div className="hb-confirm-panel">
                    <p>{t('hwbridge.approve_confirm_msg', 'Approve this generated code? An audit entry will be created in the Phase 37 chain.')}</p>
                    <div className="hb-confirm-actions">
                      <button className="hb-btn hb-btn-danger" onClick={onApprove} disabled={approving}>
                        {approving ? t('hwbridge.approving', 'Approving…') : t('hwbridge.confirm_approval', 'Confirm Approval')}
                      </button>
                      <button className="hb-btn hb-btn-ghost" onClick={() => setConfirmApprove(false)}>
                        {t('hwbridge.cancel', 'Cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button className="hb-btn hb-btn-primary" onClick={() => setConfirmApprove(true)}>
                    {t('hwbridge.approve_and_audit', 'Approve & Audit')}
                  </button>
                )}
              </>
            )}
            {app.sandbox_verdict === 'violation' && (
              <div className="hb-violation-note">
                {t('hwbridge.code_rejected', 'Code rejected — scope violation detected. Regenerate with a stricter prompt.')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main panel ────────────────────────────────────────────────────────────────

export default function HardwareBridgePanel() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('devices');
  const [devices, setDevices] = useState<DetectedDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<DetectedDevice | null>(null);
  const [profile, setProfile] = useState<DeviceCapabilityProfile | null>(null);
  const [templates, setTemplates] = useState<SynthesisTemplate[]>([]);
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [apps, setApps] = useState<SynthesizedApp[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [buildingProfile, setBuildingProfile] = useState(false);
  const [synthesizing, setSynthesizing] = useState(false);
  const [validatingId, setValidatingId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notification, setNotification] = useState<string | null>(null);

  const notify = (msg: string) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 4000);
  };

  const loadDevices = useCallback(async () => {
    setLoadingDevices(true);
    setError(null);
    try {
      const devs = await invoke<DetectedDevice[]>('list_detected_devices');
      setDevices(devs);
    } catch (e: any) {
      setError(String(e));
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  const enumDevices = async () => {
    setLoadingDevices(true);
    setError(null);
    try {
      const devs = await invoke<DetectedDevice[]>('enumerate_devices');
      setDevices(devs);
      notify(`Found ${devs.length} USB/BT devices`);
    } catch (e: any) {
      setError(String(e));
    } finally {
      setLoadingDevices(false);
    }
  };

  const selectDevice = async (dev: DetectedDevice) => {
    setSelectedDevice(dev);
    setProfile(null);
    setApps([]);
    setSelectedTemplate('');

    try {
      const p = await invoke<DeviceCapabilityProfile | null>('get_device_profile', { deviceId: dev.id });
      setProfile(p);
    } catch {}

    try {
      const tmpls = await invoke<SynthesisTemplate[]>('get_synthesis_templates', {
        className: dev.class_name,
        vid: dev.vid,
      });
      setTemplates(tmpls);
      if (tmpls.length > 0) setSelectedTemplate(tmpls[0].name);
    } catch {}

    try {
      const a = await invoke<SynthesizedApp[]>('list_synthesized_apps', { deviceId: dev.id });
      setApps(a);
    } catch {}
  };

  const buildProfile = async () => {
    if (!selectedDevice) return;
    setBuildingProfile(true);
    setError(null);
    try {
      const p = await invoke<DeviceCapabilityProfile>('build_device_profile', {
        deviceId: selectedDevice.id,
      });
      setProfile(p);
      notify('Capability profile built');
    } catch (e: any) {
      setError(String(e));
    } finally {
      setBuildingProfile(false);
    }
  };

  const synthesize = async () => {
    if (!selectedDevice || !selectedTemplate || !selectedModel) return;
    setSynthesizing(true);
    setError(null);
    try {
      const app = await invoke<SynthesizedApp>('synthesize_device_app', {
        deviceId: selectedDevice.id,
        templateName: selectedTemplate,
        modelId: selectedModel,
      });
      setApps(prev => [app, ...prev]);
      setTab('synthesis');
      notify('App synthesized — run sandbox validation');
    } catch (e: any) {
      setError(String(e));
    } finally {
      setSynthesizing(false);
    }
  };

  const validateApp = async (appId: string) => {
    setValidatingId(appId);
    setError(null);
    try {
      const updated = await invoke<SynthesizedApp>('sandbox_validate_app', { appId });
      setApps(prev => prev.map(a => a.id === appId ? updated : a));
      notify(`Sandbox: ${updated.sandbox_verdict}`);
    } catch (e: any) {
      setError(String(e));
    } finally {
      setValidatingId(null);
    }
  };

  const approveApp = async (appId: string) => {
    setApprovingId(appId);
    setError(null);
    try {
      const updated = await invoke<SynthesizedApp>('approve_synthesized_app', { appId });
      setApps(prev => prev.map(a => a.id === appId ? updated : a));
      notify('App approved — audit entry recorded');
    } catch (e: any) {
      setError(String(e));
    } finally {
      setApprovingId(null);
    }
  };

  const deleteDevice = async (id: string) => {
    try {
      await invoke('delete_detected_device', { id });
      setDevices(prev => prev.filter(d => d.id !== id));
      if (selectedDevice?.id === id) {
        setSelectedDevice(null);
        setProfile(null);
        setApps([]);
      }
    } catch (e: any) {
      setError(String(e));
    }
  };

  // Load runnable chat/text models once for device-app synthesis.
  useEffect(() => {
    invoke<ModelRecord[]>('list_models').then(m => {
      const selectable = filterSelectableModels(m, { purpose: 'chat' });
      setModels(selectable);
      if (selectable.length > 0) setSelectedModel(selectable[0].id);
    }).catch(() => {});
  }, []);

  // Initial device load
  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  // Live event listeners (AI-2 — push, not poll)
  useEffect(() => {
    let unlistenConnected: (() => void) | null = null;
    let unlistenDisconnected: (() => void) | null = null;

    listen<DetectedDevice>('hardware:connected', event => {
      const dev = event.payload;
      setDevices(prev => {
        const exists = prev.find(d => d.id === dev.id);
        if (exists) return prev.map(d => d.id === dev.id ? { ...dev, status: 'connected' } : d);
        return [dev, ...prev];
      });
      notify(`Connected: ${dev.friendly_name}`);
    }).then(u => { unlistenConnected = u; });

    listen<{ device_id: string; timestamp: string }>('hardware:disconnected', event => {
      const { device_id } = event.payload;
      setDevices(prev => prev.map(d => d.id === device_id ? { ...d, status: 'disconnected' } : d));
    }).then(u => { unlistenDisconnected = u; });

    return () => {
      unlistenConnected?.();
      unlistenDisconnected?.();
    };
  }, []);

  const connectedCount = devices.filter(d => d.status === 'connected').length;

  return (
    <div className="hb-root">
      <div className="hb-panel-header">
        <div>
          <h2 className="hb-title">{t('hwbridge.title', 'Universal Hardware Bridge')}</h2>
          <p className="hb-subtitle">{t('hwbridge.subtitle', 'Phase 41 — Live USB/PnP device identification, profiling, and governed app synthesis')}</p>
        </div>
        <div className="hb-header-stats">
          <span className="hb-stat">
            <span className="hb-dot hb-dot-live" /> {connectedCount} {t('hwbridge.connected', 'connected')}
          </span>
          <span className="hb-stat">{devices.length} {t('hwbridge.total', 'total')}</span>
        </div>
      </div>

      {notification && <div className="hb-notification">{notification}</div>}
      {error && <div className="hb-error">{error} <button className="hb-err-close" onClick={() => setError(null)}>✕</button></div>}

      <div className="hb-tabs">
        <button className={`hb-tab ${tab === 'devices' ? 'hb-tab-active' : ''}`} onClick={() => setTab('devices')}>
          {t('hwbridge.tab_devices', 'Devices & Profiles')}
        </button>
        <button className={`hb-tab ${tab === 'synthesis' ? 'hb-tab-active' : ''}`} onClick={() => setTab('synthesis')}>
          {t('hwbridge.tab_synthesis', 'App Synthesis')} {apps.length > 0 && <span className="hb-tab-count">{apps.length}</span>}
        </button>
      </div>

      {tab === 'devices' && (
        <div className="hb-devices-layout">
          {/* Device list */}
          <div className="hb-device-list">
            <div className="hb-list-header">
              <span className="hb-list-title">{t('hwbridge.detected_devices', 'Detected Devices')}</span>
              <div className="hb-list-actions">
                <button className="hb-btn hb-btn-sm hb-btn-primary" onClick={enumDevices} disabled={loadingDevices}>
                  {loadingDevices ? t('hwbridge.scanning', 'Scanning…') : t('hwbridge.scan_now', 'Scan Now')}
                </button>
                <button className="hb-btn hb-btn-sm hb-btn-ghost" onClick={loadDevices} disabled={loadingDevices}>
                  {t('hwbridge.refresh', 'Refresh')}
                </button>
              </div>
            </div>

            {devices.length === 0 && !loadingDevices && (
              <div className="hb-empty">{t('hwbridge.no_devices', 'No devices in database. Click Scan Now to enumerate USB devices.')}</div>
            )}

            {devices.map(dev => (
              <DeviceCard
                key={dev.id}
                device={dev}
                selected={selectedDevice?.id === dev.id}
                onClick={() => selectDevice(dev)}
              />
            ))}
          </div>

          {/* Device detail */}
          <div className="hb-device-detail">
            {!selectedDevice ? (
              <div className="hb-detail-empty">{t('hwbridge.select_device_prompt', 'Select a device to view its capability profile')}</div>
            ) : (
              <>
                <div className="hb-detail-header">
                  <div>
                    <div className="hb-detail-name">{selectedDevice.friendly_name}</div>
                    <div className="hb-detail-sub">
                      {selectedDevice.manufacturer || t('hwbridge.unknown_manufacturer', 'Unknown Manufacturer')} ·{' '}
                      {selectedDevice.class_name} · {selectedDevice.connection}
                    </div>
                  </div>
                  <button
                    className="hb-btn hb-btn-danger hb-btn-sm"
                    onClick={() => deleteDevice(selectedDevice.id)}
                  >
                    {t('hwbridge.remove', 'Remove')}
                  </button>
                </div>

                <div className="hb-detail-ids">
                  {selectedDevice.vid && (
                    <div className="hb-id-row">
                      <span className="hb-id-label">{t('hwbridge.vendor_id', 'Vendor ID')}</span>
                      <code className="hb-id-val">{selectedDevice.vid}</code>
                    </div>
                  )}
                  {selectedDevice.pid && (
                    <div className="hb-id-row">
                      <span className="hb-id-label">{t('hwbridge.product_id', 'Product ID')}</span>
                      <code className="hb-id-val">{selectedDevice.pid}</code>
                    </div>
                  )}
                  <div className="hb-id-row">
                    <span className="hb-id-label">{t('hwbridge.status', 'Status')}</span>
                    <span className={`hb-status-chip hb-status-${selectedDevice.status}`}>
                      {selectedDevice.status}
                    </span>
                  </div>
                </div>

                <ProfileDetail
                  profile={profile}
                  device={selectedDevice}
                  onBuild={buildProfile}
                  building={buildingProfile}
                />

                {profile && templates.length > 0 && (
                  <div className="hb-synth-form">
                    <div className="hb-section-label">{t('hwbridge.synthesize_app', 'Synthesize App (41C)')}</div>
                    <div className="hb-form-row">
                      <select
                        className="hb-select"
                        value={selectedTemplate}
                        onChange={e => setSelectedTemplate(e.target.value)}
                      >
                        {templates.map(tmpl => (
                          <option key={tmpl.name} value={tmpl.name}>{tmpl.label}</option>
                        ))}
                      </select>
                      <select
                        className="hb-select"
                        value={selectedModel}
                        onChange={e => setSelectedModel(e.target.value)}
                      >
                        {models.map(m => (
                          <option key={m.id} value={m.id}>{m.display_name}</option>
                        ))}
                      </select>
                      <button
                        className="hb-btn hb-btn-primary"
                        onClick={synthesize}
                        disabled={synthesizing || !selectedTemplate || !selectedModel}
                      >
                        {synthesizing ? t('hwbridge.generating', 'Generating…') : t('hwbridge.generate_code', 'Generate Code')}
                      </button>
                    </div>
                    {selectedTemplate && (
                      <div className="hb-template-desc">
                        {templates.find(tmpl => tmpl.name === selectedTemplate)?.description}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'synthesis' && (
        <div className="hb-synthesis-tab">
          {!selectedDevice && (
            <div className="hb-empty">{t('hwbridge.select_device_first', 'Select a device on the Devices tab first, then generate code.')}</div>
          )}
          {selectedDevice && apps.length === 0 && (
            <div className="hb-empty">
              {t('hwbridge.no_apps_yet', 'No synthesized apps for')} {selectedDevice.friendly_name} {t('hwbridge.no_apps_yet_suffix', 'yet. Go to the Devices tab and click "Generate Code."')}
            </div>
          )}
          {apps.map(app => (
            <AppCard
              key={app.id}
              app={app}
              onValidate={() => validateApp(app.id)}
              onApprove={() => approveApp(app.id)}
              validating={validatingId === app.id}
              approving={approvingId === app.id}
            />
          ))}
        </div>
      )}
    </div>
  );
}
