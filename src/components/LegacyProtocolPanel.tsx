// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * LegacyProtocolPanel.tsx — Phase 40 Legacy Protocol Bridge
 * ==========================================================
 * Two-tab panel: Protocol Adapter Registry + AI Driver Synthesis.
 *
 * 40A — Adapter Registry: define RS-232/Modbus/OPC-UA/etc. adapter
 *        instances, test TCP reachability, track connection status.
 *
 * 40B — Driver Synthesis: select a Phase 39 HardwareSchema → Ollama
 *        generates a Rust driver template → adversarial LLM reviews
 *        for race conditions + timing violations → human approves →
 *        Phase 37 Audit Chain records the approval.
 *
 * -- TAURI COMMANDS USED --
 *   register_protocol_adapter(...)       → ProtocolAdapter
 *   list_protocol_adapters()             → ProtocolAdapter[]
 *   delete_protocol_adapter(id)          → void
 *   test_protocol_adapter(id)            → AdapterTestResult
 *   synthesize_driver(...)               → GeneratedDriver
 *   review_driver(driver_id, model_id)   → GeneratedDriver
 *   approve_driver(driver_id)            → GeneratedDriver
 *   list_generated_drivers(...)          → GeneratedDriver[]
 *   delete_generated_driver(id)          → void
 *   list_hardware_schemas(limit?)        → HardwareSchema[]
 *   list_models()                        → ModelEntry[]
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import './LegacyProtocolPanel.css';
import { useTranslation } from '../i18n';

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

type ProtocolType = 'rs232' | 'rs485' | 'modbus_rtu' | 'modbus_tcp' | 'profibus' | 'can' | 'opcua' | 'custom';

interface ProtocolAdapter {
  id: string;
  name: string;
  protocol_type: ProtocolType;
  connection_params: Record<string, unknown>;
  schema_id: string | null;
  part_id: string | null;
  description: string | null;
  status: string;
  last_tested: string | null;
  last_test_result: string | null;
  created_at: string;
  updated_at: string;
}

interface ReviewIssue {
  severity: 'critical' | 'high' | 'medium' | 'low';
  description: string;
  location: string;
  fix: string;
}

interface DriverReview {
  verdict: 'PASS' | 'WARNING' | 'FAIL';
  issues: ReviewIssue[];
  timing_violations: string[];
  security_concerns: string[];
  summary: string;
}

interface GeneratedDriver {
  id: string;
  schema_id: string;
  adapter_id: string | null;
  llm_model_used: string;
  driver_code: string;
  adversary_verdict: string | null;
  adversary_report: DriverReview | null;
  adversary_model: string | null;
  human_approved: boolean;
  approved_at: string | null;
  audit_entry_id: string | null;
  status: string;
  created_at: string;
}

interface HardwareSchema {
  id: string;
  document_source: string;
  part_id: string | null;
}

// ─────────────────────────────────────────────
// Connection param templates per protocol
// ─────────────────────────────────────────────

const PARAM_TEMPLATES: Record<ProtocolType, Record<string, unknown>> = {
  rs232:      { port: 'COM1', baud: 9600, data_bits: 8, stop_bits: 1, parity: 'none' },
  rs485:      { port: 'COM1', baud: 9600, data_bits: 8, stop_bits: 1, parity: 'none', slave_id: 1 },
  modbus_rtu: { port: 'COM1', baud: 9600, slave_id: 1, timeout_ms: 1000 },
  modbus_tcp: { host: '192.168.1.100', port: 502, slave_id: 1, timeout_ms: 1000 },
  profibus:   { station_address: 3, adapter: 'USB-PB-ADAPTER' },
  can:        { channel: 'can0', bitrate: 250000 },
  opcua:      { endpoint: 'opc.tcp://192.168.1.100:4840', security: 'none' },
  custom:     { port: 'COM1', baud: 9600, framing: '8N1' },
};

const PROTOCOL_LABELS: Record<ProtocolType, string> = {
  rs232:      'RS-232',
  rs485:      'RS-485',
  modbus_rtu: 'Modbus RTU',
  modbus_tcp: 'Modbus TCP',
  profibus:   'Profibus DP',
  can:        'CAN Bus',
  opcua:      'OPC-UA',
  custom:     'Custom Serial',
};

// ─────────────────────────────────────────────
// Adapters Tab
// ─────────────────────────────────────────────

function AdaptersTab() {
  const { t } = useTranslation();
  const [adapters, setAdapters] = useState<ProtocolAdapter[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [protocol, setProtocol] = useState<ProtocolType>('modbus_tcp');
  const [paramsText, setParamsText] = useState(JSON.stringify(PARAM_TEMPLATES.modbus_tcp, null, 2));
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ id: string; ok: boolean; msg: string } | null>(null);
  const [error, setError] = useState('');

  const selectedAdapter = adapters.find(a => a.id === selectedId) ?? null;

  const load = useCallback(async () => {
    try {
      const list = await invoke<ProtocolAdapter[]>('list_protocol_adapters');
      setAdapters(list);
    } catch {}
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleProtocolChange = (p: ProtocolType) => {
    setProtocol(p);
    setParamsText(JSON.stringify(PARAM_TEMPLATES[p], null, 2));
  };

  const save = async () => {
    setError('');
    let params: unknown;
    try { params = JSON.parse(paramsText); } catch { setError('Invalid JSON in connection params.'); return; }
    setSaving(true);
    try {
      await invoke('register_protocol_adapter', {
        name: name.trim(),
        protocolType: protocol,
        connectionParams: params,
        schemaId: null,
        partId: null,
        description: description.trim() || null,
      });
      setShowForm(false);
      setName(''); setDescription('');
      await load();
    } catch (e: unknown) { setError(String(e)); }
    setSaving(false);
  };

  const test = async (id: string) => {
    setTesting(id);
    setTestResult(null);
    try {
      const res = await invoke<{ success: boolean; message: string }>('test_protocol_adapter', { id });
      setTestResult({ id, ok: res.success, msg: res.message });
      await load();
    } catch (e: unknown) {
      setTestResult({ id, ok: false, msg: String(e) });
    }
    setTesting(null);
  };

  const del = async (id: string) => {
    try {
      await invoke('delete_protocol_adapter', { id });
      if (selectedId === id) setSelectedId(null);
      await load();
    } catch (e: unknown) { setError(String(e)); }
  };

  return (
    <div className="lp-body">
      {/* Sidebar */}
      <div className="lp-sidebar">
        <div className="lp-sidebar-header">
          <span className="lp-sidebar-title">Adapters ({adapters.length})</span>
          <button className="lp-add-btn" onClick={() => setShowForm(v => !v)}>
            {showForm ? '✕' : t('legacy.add', '+ Add')}
          </button>
        </div>
        <div className="lp-list">
          {adapters.length === 0
            ? <div className="lp-list-empty">{t('legacy.no_adapters', 'No adapters yet.')}<br/>{t('legacy.click_add', 'Click + Add to register one.')}</div>
            : adapters.map(a => (
              <button
                key={a.id}
                className={`lp-list-item${selectedId === a.id ? ' lp-list-item--active' : ''}`}
                onClick={() => { setSelectedId(a.id); setTestResult(null); }}
              >
                <div className="lp-list-name">{a.name}</div>
                <div className="lp-list-meta">
                  <span className="lp-list-type">{PROTOCOL_LABELS[a.protocol_type as ProtocolType] ?? a.protocol_type}</span>
                  <span className={`lp-list-status lp-list-status--${a.status}`}>{a.status}</span>
                </div>
              </button>
            ))
          }
        </div>
      </div>

      {/* Content */}
      <div className="lp-content">
        {error && <div className="lp-msg lp-msg--error" style={{ marginBottom: 12 }}>{error}</div>}

        {showForm && (
          <div className="lp-form">
            <div className="lp-form-title">{t('legacy.register_adapter_title', 'Register Protocol Adapter')}</div>
            <div className="lp-form-row">
              <label className="lp-label">{t('legacy.adapter_name_label', 'Adapter Name')}</label>
              <input className="lp-input" value={name} onChange={e => setName(e.target.value)}
                     placeholder={t('legacy.adapter_name_placeholder', 'e.g. Conveyor PLC Modbus')} />
            </div>
            <div className="lp-form-row">
              <label className="lp-label">{t('legacy.protocol_label', 'Protocol')}</label>
              <select className="lp-select" value={protocol}
                      onChange={e => handleProtocolChange(e.target.value as ProtocolType)}>
                {(Object.entries(PROTOCOL_LABELS) as [ProtocolType, string][]).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div className="lp-form-row">
              <label className="lp-label">{t('legacy.conn_params_label', 'Connection Params (JSON)')}</label>
              <textarea className="lp-textarea" rows={5} value={paramsText}
                        onChange={e => setParamsText(e.target.value)} />
            </div>
            <div className="lp-form-row">
              <label className="lp-label">{t('legacy.description_label', 'Description (optional)')}</label>
              <input className="lp-input" value={description}
                     onChange={e => setDescription(e.target.value)}
                     placeholder={t('legacy.description_placeholder', 'e.g. Main conveyor line Siemens S7-300')} />
            </div>
            <div className="lp-form-actions">
              <button className="lp-btn lp-btn--primary" onClick={save}
                      disabled={saving || !name.trim()}>
                {saving ? t('legacy.saving', 'Saving…') : t('legacy.register', 'Register')}
              </button>
              <button className="lp-btn lp-btn--secondary" onClick={() => setShowForm(false)}>{t('legacy.cancel', 'Cancel')}</button>
            </div>
          </div>
        )}

        {selectedAdapter ? (
          <div>
            <div className="lp-detail-header">
              <span className="lp-detail-name">{selectedAdapter.name}</span>
              <span className="lp-protocol-badge">{PROTOCOL_LABELS[selectedAdapter.protocol_type as ProtocolType]}</span>
            </div>

            {selectedAdapter.description && (
              <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 14 }}>
                {selectedAdapter.description}
              </p>
            )}

            <div className="lp-params-box">
              {JSON.stringify(selectedAdapter.connection_params, null, 2)}
            </div>

            {testResult?.id === selectedAdapter.id && (
              <div className={`lp-test-result lp-test-result--${testResult.ok ? 'ok' : 'inf'}`}>
                {testResult.ok ? '✓ ' : 'ℹ '}{testResult.msg}
              </div>
            )}

            {selectedAdapter.last_test_result && testResult?.id !== selectedAdapter.id && (
              <div className="lp-test-result lp-test-result--inf" style={{ fontSize: 11 }}>
                Last test ({selectedAdapter.last_tested?.slice(0, 16).replace('T', ' ')}):
                {' '}{selectedAdapter.last_test_result}
              </div>
            )}

            <div className="lp-form-actions">
              <button className="lp-btn lp-btn--primary"
                      onClick={() => test(selectedAdapter.id)}
                      disabled={testing === selectedAdapter.id}>
                {testing === selectedAdapter.id
                  ? <><span className="lp-spinner" style={{ marginRight: 6 }} />{t('legacy.testing', 'Testing…')}</>
                  : t('legacy.test_connection', '⚡ Test Connection')}
              </button>
              <button className="lp-btn lp-btn--danger"
                      onClick={() => del(selectedAdapter.id)}>
                {t('legacy.delete', 'Delete')}
              </button>
            </div>
          </div>
        ) : !showForm ? (
          <div className="lp-content-empty">
            {t('legacy.select_adapter_prompt', 'Select an adapter to view details, or click + Add to register a new one.')}
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Driver Card
// ─────────────────────────────────────────────

function DriverCard({
  driver,
  models,
  onUpdate,
  onDelete,
}: {
  driver: GeneratedDriver;
  models: ModelRecord[];
  onUpdate: (d: GeneratedDriver) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [reviewModelId, setReviewModelId] = useState(models[0]?.id ?? '');
  const [reviewing, setReviewing] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState('');

  const review = async () => {
    if (!reviewModelId) return;
    setReviewing(true);
    setError('');
    try {
      const updated = await invoke<GeneratedDriver>('review_driver', {
        driverId: driver.id, llmModelId: reviewModelId,
      });
      onUpdate(updated);
    } catch (e: unknown) { setError(String(e)); }
    setReviewing(false);
  };

  const approve = async () => {
    setApproving(true);
    setError('');
    try {
      const updated = await invoke<GeneratedDriver>('approve_driver', { driverId: driver.id });
      onUpdate(updated);
      setConfirmApprove(false);
    } catch (e: unknown) { setError(String(e)); }
    setApproving(false);
  };

  const verdictClass = driver.adversary_verdict ?? 'pending';
  const report = driver.adversary_report;

  return (
    <div className="lp-driver-card">
      <button className="lp-driver-card-header" onClick={() => setOpen(v => !v)}>
        <span className={`lp-status-dot lp-status-dot--${driver.status}`} />
        <span className="lp-driver-title">
          {driver.created_at.slice(0, 16).replace('T', ' ')} — {driver.llm_model_used}
        </span>
        {driver.human_approved && (
          <span style={{ fontSize: 11, color: '#22c55e', marginRight: 4 }}>✓ {t('legacy.approved', 'Approved')}</span>
        )}
        <span className={`lp-verdict-badge lp-verdict-badge--${verdictClass}`}>
          {driver.adversary_verdict ?? 'not reviewed'}
        </span>
      </button>

      {open && (
        <div className="lp-driver-body">
          <div className="lp-code-block">{driver.driver_code}</div>

          {report && (
            <div className="lp-review-section">
              <div className="lp-review-title">{t('legacy.adversarial_review', 'Adversarial Review')} — {driver.adversary_model}</div>
              {report.summary && (
                <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
                  {report.summary}
                </p>
              )}
              {(report.issues ?? []).map((issue, i) => (
                <div key={i} className={`lp-issue lp-issue--${issue.severity}`}>
                  <div className="lp-issue-title">[{issue.severity.toUpperCase()}] {issue.location}</div>
                  <div className="lp-issue-desc">{issue.description}</div>
                  {issue.fix && <div className="lp-issue-fix">Fix: {issue.fix}</div>}
                </div>
              ))}
              {(report.timing_violations ?? []).length > 0 && (
                <div style={{ fontSize: 11, color: '#f59e0b', marginTop: 6 }}>
                  Timing: {report.timing_violations.join(' · ')}
                </div>
              )}
            </div>
          )}

          {error && <div className="lp-msg lp-msg--error">{error}</div>}

          <div className="lp-driver-actions">
            {!driver.adversary_verdict && (
              <>
                <select className="lp-select" style={{ fontSize: 12, padding: '6px 10px' }}
                        value={reviewModelId} onChange={e => setReviewModelId(e.target.value)}>
                  {models.map(m => <option key={m.id} value={m.id}>{m.display_name}</option>)}
                </select>
                <button className="lp-btn lp-btn--secondary" onClick={review} disabled={reviewing}>
                  {reviewing ? <><span className="lp-spinner" /> {t('legacy.reviewing', 'Reviewing…')}</> : t('legacy.run_adversary_review', '🛡 Run Adversary Review')}
                </button>
              </>
            )}
            {driver.adversary_verdict && driver.adversary_verdict !== 'FAIL' && !driver.human_approved && (
              <button className="lp-btn lp-btn--approve" onClick={() => setConfirmApprove(v => !v)}>
                ✓ {t('legacy.approve_driver', 'Approve Driver')}
              </button>
            )}
            {driver.human_approved && driver.audit_entry_id && (
              <span style={{ fontSize: 11, color: '#22c55e' }}>
                Audit: {driver.audit_entry_id.slice(0, 8)}… ({driver.approved_at?.slice(0, 16).replace('T', ' ')})
              </span>
            )}
            <button className="lp-btn lp-btn--danger" style={{ marginLeft: 'auto' }} onClick={onDelete}>
              {t('legacy.delete', 'Delete')}
            </button>
          </div>

          {confirmApprove && (
            <div className="lp-approve-confirm">
              <div className="lp-approve-warning">⚠ {t('legacy.human_approval_gate', 'Human Approval Gate')}</div>
              <div>
                {t('legacy.approve_driver_msg', 'You are marking this driver as approved for deployment. This decision will be recorded in the Phase 37 Cryptographic Audit Chain and cannot be undone. Ensure the adversarial review has been checked and any issues addressed.')}
              </div>
              <div className="lp-approve-btns">
                <button className="lp-btn lp-btn--approve" onClick={approve} disabled={approving}>
                  {approving ? t('legacy.recording', 'Recording…') : t('legacy.confirm_approval', 'Confirm Approval')}
                </button>
                <button className="lp-btn lp-btn--secondary" onClick={() => setConfirmApprove(false)}>
                  {t('legacy.cancel', 'Cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────
// Driver Synthesis Tab
// ─────────────────────────────────────────────

function SynthesisTab() {
  const { t } = useTranslation();
  const [drivers, setDrivers] = useState<GeneratedDriver[]>([]);
  const [schemas, setSchemas] = useState<HardwareSchema[]>([]);
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [selectedSchemaId, setSelectedSchemaId] = useState('');
  const [selectedModelId, setSelectedModelId] = useState('');
  const [synthesizing, setSynthesizing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const list = await invoke<GeneratedDriver[]>('list_generated_drivers', { limit: 50 });
      setDrivers(list);
    } catch {}
  }, []);

  useEffect(() => {
    load();
    invoke<HardwareSchema[]>('list_hardware_schemas', { limit: 50 })
      .then(s => { setSchemas(s); if (s.length > 0) setSelectedSchemaId(s[0].id); })
      .catch(() => {});
    invoke<ModelRecord[]>('list_models')
      .then(all => {
        // Driver synthesis and review invoke real LLM calls. Use the shared
        // chat-purpose selector so stale/offline rows never become defaults.
        const selectable = filterSelectableModels(all, { purpose: 'chat' });
        setModels(selectable);
        if (selectable.length > 0) setSelectedModelId(selectable[0].id);
      }).catch(() => {});
  }, [load]);

  const synthesize = async () => {
    if (!selectedSchemaId) { setError('Select a hardware schema first.'); return; }
    if (!selectedModelId) { setError('Select a model.'); return; }
    setSynthesizing(true);
    setError('');
    try {
      const d = await invoke<GeneratedDriver>('synthesize_driver', {
        schemaId: selectedSchemaId,
        adapterId: null,
        llmModelId: selectedModelId,
      });
      setDrivers(prev => [d, ...prev]);
    } catch (e: unknown) { setError(String(e)); }
    setSynthesizing(false);
  };

  const updateDriver = (updated: GeneratedDriver) => {
    setDrivers(prev => prev.map(d => d.id === updated.id ? updated : d));
  };

  const deleteDriver = async (id: string) => {
    try {
      await invoke('delete_generated_driver', { id });
      setDrivers(prev => prev.filter(d => d.id !== id));
    } catch {}
  };

  return (
    <div className="lp-body" style={{ flexDirection: 'column', overflow: 'auto', padding: '20px 24px' }}>
      {/* Synthesis form */}
      <div className="lp-synth-form">
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-text, #e0e0f0)', marginBottom: 4 }}>
          {t('legacy.synthesise_driver_title', 'Synthesise Driver from Schema')}
        </div>
        <div className="lp-synth-row">
          <div style={{ flex: 1 }}>
            <label className="lp-label" style={{ display: 'block', marginBottom: 4 }}>{t('legacy.hardware_schema_label', 'Hardware Schema (Phase 39)')}</label>
            <select className="lp-select" style={{ width: '100%' }}
                    value={selectedSchemaId} onChange={e => setSelectedSchemaId(e.target.value)}>
              {schemas.length === 0 && <option value="">{t('legacy.no_schemas_yet', 'No schemas extracted yet')}</option>}
              {schemas.map(s => <option key={s.id} value={s.id}>{s.document_source}</option>)}
            </select>
          </div>
          <div style={{ flex: 1 }}>
            <label className="lp-label" style={{ display: 'block', marginBottom: 4 }}>{t('legacy.llm_model_label', 'LLM Model')}</label>
            <select className="lp-select" style={{ width: '100%' }}
                    value={selectedModelId} onChange={e => setSelectedModelId(e.target.value)}>
              {models.length === 0 && <option value="">{t('legacy.no_models_found', 'No models found')}</option>}
              {models.map(m => <option key={m.id} value={m.id}>{m.display_name}</option>)}
            </select>
          </div>
        </div>
        <div>
          <button className="lp-btn lp-btn--primary" onClick={synthesize}
                  disabled={synthesizing || !selectedSchemaId || !selectedModelId}>
            {synthesizing
              ? <><span className="lp-spinner" style={{ marginRight: 6 }} />{t('legacy.synthesising', 'Synthesising…')}</>
              : t('legacy.synthesise_driver_btn', '⚙ Synthesise Driver')}
          </button>
        </div>
        {error && <div className="lp-msg lp-msg--error">{error}</div>}
      </div>

      {/* Info note */}
      <div style={{
        fontSize: 11, color: 'var(--color-text-secondary, #666)', marginBottom: 16,
        padding: '8px 12px', background: 'rgba(255,255,255,0.03)',
        border: '1px solid rgba(255,255,255,0.06)', borderRadius: 7,
      }}>
        {t('legacy.workflow_note', 'Workflow: Synthesise → Run Adversary Review → Human Approval → Audit Chain entry recorded. Drivers with FAIL verdict cannot be approved.')}
      </div>

      {/* Driver list */}
      {drivers.length === 0 ? (
        <div className="lp-content-empty">
          {t('legacy.no_drivers_yet', 'No drivers synthesised yet. Select a schema and click Synthesise Driver.')}
        </div>
      ) : (
        drivers.map(d => (
          <DriverCard
            key={d.id}
            driver={d}
            models={models}
            onUpdate={updateDriver}
            onDelete={() => deleteDriver(d.id)}
          />
        ))
      )}
    </div>
  );
}

// ─────────────────────────────────────────────
// Main Panel
// ─────────────────────────────────────────────

export default function LegacyProtocolPanel() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<'adapters' | 'synthesis'>('adapters');

  return (
    <div className="lp-panel">
      <div className="lp-header">
        <h3 className="lp-title">{t('legacy.title', 'Legacy Protocol Bridge')}</h3>
        <p className="lp-desc">
          {t('legacy.desc', 'Register protocol adapters (RS-232 / Modbus / Profibus / CAN / OPC-UA) and synthesise AI-generated Rust drivers from Phase 39 hardware schemas, with adversarial review and Phase 37 audit chain approval tracking.')}
        </p>
      </div>

      <div className="lp-tabs">
        <button className={`lp-tab${tab === 'adapters' ? ' lp-tab--active' : ''}`}
                onClick={() => setTab('adapters')}>
          {t('legacy.tab_adapters', 'Adapter Registry')}
        </button>
        <button className={`lp-tab${tab === 'synthesis' ? ' lp-tab--active' : ''}`}
                onClick={() => setTab('synthesis')}>
          {t('legacy.tab_synthesis', 'Driver Synthesis')}
        </button>
      </div>

      {tab === 'adapters'  && <AdaptersTab />}
      {tab === 'synthesis' && <SynthesisTab />}
    </div>
  );
}
