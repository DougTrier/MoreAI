// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Phase 42 — AI Firmware & Hardware Revival Engine

import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './FirmwareRevivalPanel.css';
import { useTranslation } from '../i18n';

// ── Types ─────────────────────────────────────────────────────────────────────

interface FirmwareRevivalSession {
  id: string;
  device_id: string | null;
  part_id: string | null;
  schema_id: string | null;
  adapter_id: string | null;
  session_name: string;
  chipset: string;
  architecture: string;
  flash_size_mb: number | null;
  ram_size_mb: number | null;
  bootloader_type: string;
  interface_type: string;
  connection_string: string;
  flash_dump_path: string | null;
  firmware_fingerprint: Record<string, unknown> | null;
  cal_data_notes: string;
  analysis_report: AnalysisReport | null;
  firmware_plan: FirmwarePlan | null;
  build_script: string | null;
  adversary_verdict: string | null;
  adversary_report: { verdict: string; issues: string[]; recommendations: string[] } | null;
  simulation_verdict: string | null;
  human_approved: boolean;
  approved_at: string | null;
  audit_entry_id: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

interface AnalysisReport {
  architecture_analysis?: { cpu_core?: string; endianness?: string; expected_kernel_range?: string; toolchain?: string };
  bootloader_profile?: { type?: string; recovery_method?: string; flash_layout_hint?: string };
  radio_calibration?: { partition_name?: string; offset_hint?: string; format?: string; preservation_strategy?: string; critical_data?: string[] };
  capabilities?: { wireless_bands?: string[]; switch_ports?: number; usb_ports?: number; gpio_count?: number };
  openwrt_assessment?: { target?: string; closest_device?: string; estimated_effort?: string; missing_bsp_components?: string[] };
  risks?: string[];
}

interface PartitionEntry { name: string; offset: string; size: string; type: string }

interface FirmwarePlan {
  kernel_config?: Record<string, string>;
  device_tree_notes?: string;
  partition_map?: PartitionEntry[];
  bsp_patches?: string[];
  cal_data_preservation?: string[];
  build_commands?: string[];
  flash_procedure?: Record<string, string[]>;
  verification_tests?: string[];
  security_notes?: string;
}

interface Model { id: string; display_name: string; endpoint_url: string }

interface DetectedDevice { id: string; friendly_name: string; vid: string | null; pid: string | null }
interface HardwarePart   { id: string; manufacturer: string; model_number: string }
interface HardwareSchema { id: string; document_source: string }

const ARCHITECTURES = ['mips', 'arm', 'arm64', 'x86', 'powerpc', 'riscv', 'other'];
const BOOTLOADERS   = ['uboot', 'redboot', 'cfe', 'adam2', 'proprietary', 'unknown'];
const INTERFACES    = ['usb_serial', 'jtag', 'uart', 'ethernet', 'unknown'];

// ── Step status indicator ─────────────────────────────────────────────────────

function StepStatus({ done, active }: { done: boolean; active: boolean }) {
  if (done)   return <span className="fr-step-icon fr-step-done">✓</span>;
  if (active) return <span className="fr-step-icon fr-step-active">●</span>;
  return       <span className="fr-step-icon fr-step-pending">○</span>;
}

// ── Verdict badge ─────────────────────────────────────────────────────────────

function VerdictBadge({ verdict }: { verdict: string | null }) {
  if (!verdict) return null;
  const cls = verdict === 'PASS' || verdict === 'clean' ? 'fr-verdict-pass'
            : verdict === 'WARN'                        ? 'fr-verdict-warn'
            : 'fr-verdict-fail';
  return <span className={`fr-verdict ${cls}`}>{verdict}</span>;
}

// ── Status chip ───────────────────────────────────────────────────────────────

function StatusChip({ status }: { status: string }) {
  const cls = status === 'verified' ? 'fr-status-verified'
            : status === 'approved' ? 'fr-status-approved'
            : status === 'failed'   ? 'fr-status-failed'
            : status === 'planned'  ? 'fr-status-planned'
            : status === 'reviewed' ? 'fr-status-reviewed'
            : 'fr-status-default';
  return <span className={`fr-status ${cls}`}>{status}</span>;
}

// ── Collapsible section ───────────────────────────────────────────────────────

function Section({ title, children, defaultOpen = false }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="fr-section">
      <button className="fr-section-hdr" onClick={() => setOpen(o => !o)}>
        <span>{title}</span><span className="fr-arrow">{open ? '▲' : '▼'}</span>
      </button>
      {open && <div className="fr-section-body">{children}</div>}
    </div>
  );
}

// ── New session form ──────────────────────────────────────────────────────────

function NewSessionForm({
  devices, parts, schemas,
  onCreated,
}: {
  devices: DetectedDevice[];
  parts: HardwarePart[];
  schemas: HardwareSchema[];
  onCreated: (s: FirmwareRevivalSession) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [chipset, setChipset] = useState('');
  const [arch, setArch] = useState('mips');
  const [flash, setFlash] = useState('');
  const [ram, setRam] = useState('');
  const [boot, setBoot] = useState('uboot');
  const [iface, setIface] = useState('usb_serial');
  const [conn, setConn] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [partId, setPartId] = useState('');
  const [schemaId, setSchemaId] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!name || !chipset) { setErr('Session name and chipset are required'); return; }
    setSaving(true); setErr(null);
    try {
      const s = await invoke<FirmwareRevivalSession>('register_revival_session', {
        sessionName: name, chipset, architecture: arch,
        flashSizeMb: flash ? parseFloat(flash) : null,
        ramSizeMb: ram ? parseFloat(ram) : null,
        bootloaderType: boot, interfaceType: iface, connectionString: conn,
        deviceId: deviceId || null, partId: partId || null,
        schemaId: schemaId || null, adapterId: null,
      });
      onCreated(s);
    } catch (e: any) { setErr(String(e)); }
    finally { setSaving(false); }
  };

  return (
    <div className="fr-new-form">
      <div className="fr-form-title">{t('firm.registerLegacyDevice', 'Register Legacy Device for Revival')}</div>
      {err && <div className="fr-err-inline">{err}</div>}

      <div className="fr-field-row">
        <label className="fr-label">{t('firm.sessionName', 'Session Name')} *</label>
        <input className="fr-input" placeholder={t('firm.sessionNamePlaceholder', 'e.g. Linksys WRT54G Revival')}
          value={name} onChange={e => setName(e.target.value)} />
      </div>

      <div className="fr-field-grid">
        <div>
          <label className="fr-label">{t('firm.chipset', 'Chipset')} *</label>
          <input className="fr-input" placeholder="e.g. AR2317, BCM4704, MT7621"
            value={chipset} onChange={e => setChipset(e.target.value)} />
        </div>
        <div>
          <label className="fr-label">{t('firm.architecture', 'Architecture')}</label>
          <select className="fr-select" value={arch} onChange={e => setArch(e.target.value)}>
            {ARCHITECTURES.map(a => <option key={a} value={a}>{a}</option>)}
          </select>
        </div>
        <div>
          <label className="fr-label">{t('firm.flashMb', 'Flash (MB)')}</label>
          <input className="fr-input" type="number" placeholder="4" value={flash}
            onChange={e => setFlash(e.target.value)} />
        </div>
        <div>
          <label className="fr-label">{t('firm.ramMb', 'RAM (MB)')}</label>
          <input className="fr-input" type="number" placeholder="16" value={ram}
            onChange={e => setRam(e.target.value)} />
        </div>
        <div>
          <label className="fr-label">{t('firm.bootloader', 'Bootloader')}</label>
          <select className="fr-select" value={boot} onChange={e => setBoot(e.target.value)}>
            {BOOTLOADERS.map(b => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <div>
          <label className="fr-label">{t('firm.interface', 'Interface')}</label>
          <select className="fr-select" value={iface} onChange={e => setIface(e.target.value)}>
            {INTERFACES.map(i => <option key={i} value={i}>{i}</option>)}
          </select>
        </div>
      </div>

      <div className="fr-field-row">
        <label className="fr-label">{t('firm.connectionString', 'Connection String')}</label>
        <input className="fr-input" placeholder={t('firm.connectionStringPlaceholder', 'e.g. COM3, /dev/ttyUSB0, 192.168.1.1')}
          value={conn} onChange={e => setConn(e.target.value)} />
      </div>

      <div className="fr-form-title fr-form-title-sub">{t('firm.linkPhasesOptional', 'Link to Pipeline Phases (optional)')}</div>
      <div className="fr-field-grid">
        <div>
          <label className="fr-label">{t('firm.phase41Device', 'Phase 41 Device')}</label>
          <select className="fr-select" value={deviceId} onChange={e => setDeviceId(e.target.value)}>
            <option value="">{t('firm.none', '— None —')}</option>
            {devices.map(d => <option key={d.id} value={d.id}>{d.friendly_name}</option>)}
          </select>
        </div>
        <div>
          <label className="fr-label">{t('firm.phase38Part', 'Phase 38 Part')}</label>
          <select className="fr-select" value={partId} onChange={e => setPartId(e.target.value)}>
            <option value="">{t('firm.none', '— None —')}</option>
            {parts.map(p => <option key={p.id} value={p.id}>{p.manufacturer} {p.model_number}</option>)}
          </select>
        </div>
        <div>
          <label className="fr-label">{t('firm.phase39Schema', 'Phase 39 Schema')}</label>
          <select className="fr-select" value={schemaId} onChange={e => setSchemaId(e.target.value)}>
            <option value="">{t('firm.none', '— None —')}</option>
            {schemas.map(s => <option key={s.id} value={s.id}>{s.document_source}</option>)}
          </select>
        </div>
      </div>

      <div className="fr-form-actions">
        <button className="fr-btn fr-btn-primary" onClick={submit} disabled={saving}>
          {saving ? t('firm.registering', 'Registering…') : t('firm.registerDevice', 'Register Device')}
        </button>
      </div>
    </div>
  );
}

// ── Session pipeline view ─────────────────────────────────────────────────────

function SessionPipeline({
  session,
  models,
  onUpdated,
}: {
  session: FirmwareRevivalSession;
  models: Model[];
  onUpdated: (s: FirmwareRevivalSession) => void;
}) {
  const { t } = useTranslation();
  const [modelId, setModelId] = useState(models[0]?.id ?? '');
  const [analyzing, setAnalyzing] = useState(false);
  const [synthesizing, setSynthesizing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [genScript, setGenScript] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [script, setScript] = useState<string | null>(session.build_script ?? null);
  const [err, setErr] = useState<string | null>(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);

  const run = async <T,>(fn: () => Promise<T>, setLoading: (b: boolean) => void): Promise<T | null> => {
    setLoading(true); setErr(null);
    try { const r = await fn(); return r; }
    catch (e: any) { setErr(String(e)); return null; }
    finally { setLoading(false); }
  };

  const analyze = () => run(
    () => invoke<FirmwareRevivalSession>('analyze_firmware', { sessionId: session.id, modelId }),
    setAnalyzing
  ).then(s => s && onUpdated(s));

  const synthesize = () => run(
    () => invoke<FirmwareRevivalSession>('synthesize_firmware_plan', { sessionId: session.id, modelId }),
    setSynthesizing
  ).then(s => s && onUpdated(s));

  const review = () => run(
    () => invoke<FirmwareRevivalSession>('run_firmware_adversary_review', { sessionId: session.id, modelId }),
    setReviewing
  ).then(s => s && onUpdated(s));

  const approve = () => run(
    () => invoke<FirmwareRevivalSession>('approve_firmware_plan', { sessionId: session.id }),
    setApproving
  ).then(s => { if (s) { onUpdated(s); setConfirmApprove(false); } });

  const getScript = async () => {
    setGenScript(true); setErr(null);
    try {
      const s = await invoke<string>('generate_flash_script', { sessionId: session.id });
      setScript(s);
    } catch (e: any) { setErr(String(e)); }
    finally { setGenScript(false); }
  };

  const updateStatus = async (status: string) => {
    setUpdatingStatus(true);
    try {
      const s = await invoke<FirmwareRevivalSession>('update_revival_status', { sessionId: session.id, status });
      onUpdated(s);
    } catch (e: any) { setErr(String(e)); }
    finally { setUpdatingStatus(false); }
  };

  const a = session.analysis_report;
  const p = session.firmware_plan;
  const adv = session.adversary_report;

  const hasAnalysis = !!a;
  const hasPlan     = !!p;
  const hasReview   = !!adv;
  const hasApproval = session.human_approved;
  const canApprove  = hasReview && session.adversary_verdict !== 'FAIL';

  return (
    <div className="fr-pipeline">
      <div className="fr-pipeline-header">
        <div>
          <div className="fr-pipeline-name">{session.session_name}</div>
          <div className="fr-pipeline-sub">
            {session.chipset} · {session.architecture} ·{' '}
            {session.flash_size_mb ? `${session.flash_size_mb}MB flash` : 'flash?'} ·{' '}
            {session.interface_type} ({session.connection_string || '—'})
          </div>
        </div>
        <div className="fr-pipeline-right">
          <StatusChip status={session.status} />
          <select className="fr-select fr-select-sm" value={modelId} onChange={e => setModelId(e.target.value)}>
            {models.map(m => <option key={m.id} value={m.id}>{m.display_name}</option>)}
          </select>
        </div>
      </div>

      {err && <div className="fr-err-inline">{err} <button className="fr-err-x" onClick={() => setErr(null)}>✕</button></div>}

      {/* Links */}
      {(session.device_id || session.part_id || session.schema_id) && (
        <div className="fr-links">
          {session.device_id && <span className="fr-link-chip">{t('firm.ph41Linked', 'Ph41 Device linked')}</span>}
          {session.part_id   && <span className="fr-link-chip">{t('firm.ph38Linked', 'Ph38 Part linked')}</span>}
          {session.schema_id && <span className="fr-link-chip">{t('firm.ph39Linked', 'Ph39 Schema linked')}</span>}
        </div>
      )}

      {/* ── Step 1: Device Info ──────────────────────────────────────── */}
      <div className="fr-step">
        <div className="fr-step-hdr">
          <StepStatus done={true} active={false} />
          <span className="fr-step-label">{t('firm.step1Label', 'Step 1 — Device Fingerprint (42A)')}</span>
        </div>
        <div className="fr-step-body">
          <div className="fr-kv-grid">
            <span className="fr-kv-key">{t('firm.chipset', 'Chipset')}</span><span className="fr-kv-val">{session.chipset || '—'}</span>
            <span className="fr-kv-key">{t('firm.architecture', 'Architecture')}</span><span className="fr-kv-val">{session.architecture || '—'}</span>
            <span className="fr-kv-key">{t('firm.flash', 'Flash')}</span><span className="fr-kv-val">{session.flash_size_mb ? `${session.flash_size_mb} MB` : '—'}</span>
            <span className="fr-kv-key">{t('firm.ram', 'RAM')}</span><span className="fr-kv-val">{session.ram_size_mb ? `${session.ram_size_mb} MB` : '—'}</span>
            <span className="fr-kv-key">{t('firm.bootloader', 'Bootloader')}</span><span className="fr-kv-val">{session.bootloader_type || '—'}</span>
            <span className="fr-kv-key">{t('firm.interface', 'Interface')}</span><span className="fr-kv-val">{session.interface_type} {session.connection_string ? `(${session.connection_string})` : ''}</span>
          </div>
        </div>
      </div>

      {/* ── Step 2: Firmware Analysis ────────────────────────────────── */}
      <div className="fr-step">
        <div className="fr-step-hdr">
          <StepStatus done={hasAnalysis} active={!hasAnalysis} />
          <span className="fr-step-label">{t('firm.step2Label', 'Step 2 — Firmware Analysis (42B)')}</span>
          {!hasAnalysis && (
            <button className="fr-btn fr-btn-primary fr-btn-sm" onClick={analyze} disabled={analyzing}>
              {analyzing ? t('firm.analyzing', 'Analyzing…') : t('firm.runAnalysis', 'Run Analysis')}
            </button>
          )}
          {hasAnalysis && (
            <button className="fr-btn fr-btn-ghost fr-btn-sm" onClick={analyze} disabled={analyzing}>
              {analyzing ? t('firm.reAnalyzing', 'Re-analyzing…') : t('firm.reAnalyze', 'Re-analyze')}
            </button>
          )}
        </div>
        {hasAnalysis && a && (
          <div className="fr-step-body">
            {a.architecture_analysis && (
              <div className="fr-kv-grid">
                <span className="fr-kv-key">{t('firm.cpuCore', 'CPU Core')}</span><span className="fr-kv-val">{a.architecture_analysis.cpu_core || '—'}</span>
                <span className="fr-kv-key">{t('firm.endianness', 'Endianness')}</span><span className="fr-kv-val">{a.architecture_analysis.endianness || '—'}</span>
                <span className="fr-kv-key">{t('firm.kernelRange', 'Kernel Range')}</span><span className="fr-kv-val">{a.architecture_analysis.expected_kernel_range || '—'}</span>
                <span className="fr-kv-key">{t('firm.toolchain', 'Toolchain')}</span><span className="fr-kv-val">{a.architecture_analysis.toolchain || '—'}</span>
              </div>
            )}
            {a.radio_calibration && (
              <Section title={`${t('firm.radioCalibration', 'Radio Calibration')} — ${a.radio_calibration.partition_name || t('firm.unknownPartition', 'unknown partition')}`}>
                <div className="fr-kv-grid">
                  <span className="fr-kv-key">{t('firm.partition', 'Partition')}</span><span className="fr-kv-val">{a.radio_calibration.partition_name}</span>
                  <span className="fr-kv-key">{t('firm.offsetHint', 'Offset hint')}</span><span className="fr-kv-val"><code>{a.radio_calibration.offset_hint}</code></span>
                  <span className="fr-kv-key">{t('firm.format', 'Format')}</span><span className="fr-kv-val">{a.radio_calibration.format}</span>
                </div>
                {a.radio_calibration.critical_data && (
                  <div className="fr-tags">{a.radio_calibration.critical_data.map((d,i) => (
                    <span key={i} className="fr-tag fr-tag-cal">{d}</span>
                  ))}</div>
                )}
                {a.radio_calibration.preservation_strategy && (
                  <p className="fr-text-sm">{a.radio_calibration.preservation_strategy}</p>
                )}
              </Section>
            )}
            {a.openwrt_assessment && (
              <div className="fr-kv-grid">
                <span className="fr-kv-key">{t('firm.target', 'Target')}</span><span className="fr-kv-val">{a.openwrt_assessment.target || '—'}</span>
                <span className="fr-kv-key">{t('firm.effort', 'Effort')}</span>
                <span className={`fr-kv-val fr-effort-${a.openwrt_assessment.estimated_effort}`}>
                  {a.openwrt_assessment.estimated_effort || '—'}
                </span>
              </div>
            )}
            {a.risks && a.risks.length > 0 && (
              <div className="fr-risks">
                <div className="fr-risks-label">{t('firm.risks', 'Risks')}</div>
                {a.risks.map((r, i) => <div key={i} className="fr-risk-item">⚠ {r}</div>)}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Step 3: Firmware Plan ────────────────────────────────────── */}
      <div className={`fr-step ${!hasAnalysis ? 'fr-step-locked' : ''}`}>
        <div className="fr-step-hdr">
          <StepStatus done={hasPlan} active={hasAnalysis && !hasPlan} />
          <span className="fr-step-label">{t('firm.step3Label', 'Step 3 — Firmware Synthesis (42C)')}</span>
          {hasAnalysis && !hasPlan && (
            <button className="fr-btn fr-btn-primary fr-btn-sm" onClick={synthesize} disabled={synthesizing}>
              {synthesizing ? t('firm.synthesizing', 'Synthesizing…') : t('firm.synthesizePlan', 'Synthesize Plan')}
            </button>
          )}
          {hasPlan && (
            <button className="fr-btn fr-btn-ghost fr-btn-sm" onClick={synthesize} disabled={synthesizing}>
              {synthesizing ? t('firm.reSynthesizing', 'Re-synthesizing…') : t('firm.reSynthesize', 'Re-synthesize')}
            </button>
          )}
        </div>
        {hasPlan && p && (
          <div className="fr-step-body">
            {p.partition_map && p.partition_map.length > 0 && (
              <Section title={t('firm.partitionMap', 'Partition Map')}>
                <table className="fr-table">
                  <thead><tr><th>{t('firm.colName', 'Name')}</th><th>{t('firm.colOffset', 'Offset')}</th><th>{t('firm.colSize', 'Size')}</th><th>{t('firm.colType', 'Type')}</th></tr></thead>
                  <tbody>
                    {p.partition_map.map((part, i) => (
                      <tr key={i} className={part.type === 'calibration' ? 'fr-row-cal' : ''}>
                        <td><code>{part.name}</code></td>
                        <td><code>{part.offset}</code></td>
                        <td><code>{part.size}</code></td>
                        <td>{part.type}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Section>
            )}
            {p.cal_data_preservation && p.cal_data_preservation.length > 0 && (
              <Section title={t('firm.calDataPreservation', 'Cal Data Preservation Steps')}>
                <ol className="fr-ol">
                  {p.cal_data_preservation.map((s, i) => <li key={i}>{s}</li>)}
                </ol>
              </Section>
            )}
            {p.kernel_config && Object.keys(p.kernel_config).length > 0 && (
              <Section title={t('firm.kernelConfig', `Kernel Config (${Object.keys(p.kernel_config).length} options)`)}>
                <pre className="fr-code">{Object.entries(p.kernel_config).map(([k,v]) => `${k}=${v}`).join('\n')}</pre>
              </Section>
            )}
            {p.build_commands && p.build_commands.length > 0 && (
              <Section title={t('firm.buildCommands', 'Build Commands')}>
                <pre className="fr-code">{p.build_commands.join('\n')}</pre>
              </Section>
            )}
            {p.security_notes && (
              <Section title={t('firm.securityNotes', 'Security Notes')}>
                <p className="fr-text-sm">{p.security_notes}</p>
              </Section>
            )}
          </div>
        )}
      </div>

      {/* ── Step 4: Adversary Review ─────────────────────────────────── */}
      <div className={`fr-step ${!hasPlan ? 'fr-step-locked' : ''}`}>
        <div className="fr-step-hdr">
          <StepStatus done={hasReview} active={hasPlan && !hasReview} />
          <span className="fr-step-label">{t('firm.step4Label', 'Step 4 — Adversary Review (Phase 34)')}</span>
          {adv && <VerdictBadge verdict={session.adversary_verdict} />}
          {hasPlan && !hasReview && (
            <button className="fr-btn fr-btn-primary fr-btn-sm" onClick={review} disabled={reviewing}>
              {reviewing ? t('firm.reviewing', 'Reviewing…') : t('firm.runReview', 'Run Review')}
            </button>
          )}
          {hasReview && (
            <button className="fr-btn fr-btn-ghost fr-btn-sm" onClick={review} disabled={reviewing}>
              {reviewing ? t('firm.reReviewing', 'Re-reviewing…') : t('firm.reReview', 'Re-review')}
            </button>
          )}
        </div>
        {hasReview && adv && (
          <div className="fr-step-body">
            {adv.issues && adv.issues.length > 0 && (
              <div className="fr-review-section fr-review-issues">
                <strong>{t('firm.issues', 'Issues')} ({adv.issues.length})</strong>
                {adv.issues.map((iss, i) => <div key={i} className="fr-review-item">✗ {iss}</div>)}
              </div>
            )}
            {adv.recommendations && adv.recommendations.length > 0 && (
              <div className="fr-review-section fr-review-rec">
                <strong>{t('firm.recommendations', 'Recommendations')}</strong>
                {adv.recommendations.map((r, i) => <div key={i} className="fr-review-item">→ {r}</div>)}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Step 5: Human Approval (Phase 20B) ──────────────────────── */}
      <div className={`fr-step ${!canApprove ? 'fr-step-locked' : ''}`}>
        <div className="fr-step-hdr">
          <StepStatus done={hasApproval} active={canApprove && !hasApproval} />
          <span className="fr-step-label">{t('firm.step5Label', 'Step 5 — Human Approval (Phase 20B)')}</span>
          {hasApproval && <span className="fr-approved-badge">✓ {t('firm.approved', 'Approved')}</span>}
        </div>
        {canApprove && !hasApproval && (
          <div className="fr-step-body">
            {session.adversary_verdict === 'WARN' && (
              <div className="fr-warn-box">{t('firm.adversaryWarn', 'Adversary review returned WARN — review issues above before approving.')}</div>
            )}
            {!confirmApprove ? (
              <button className="fr-btn fr-btn-primary" onClick={() => setConfirmApprove(true)}>
                {t('firm.approvePlan', 'Approve Firmware Plan')}
              </button>
            ) : (
              <div className="fr-confirm-panel">
                <p>
                  {t('firm.approvingFor', 'You are approving this firmware plan for')} <strong>{session.session_name}</strong>.
                  {t('firm.approveWarning', 'A Phase 37 cryptographic audit entry will be created. This action is logged and irreversible.')}
                </p>
                <div className="fr-confirm-actions">
                  <button className="fr-btn fr-btn-danger" onClick={approve} disabled={approving}>
                    {approving ? t('firm.approving', 'Approving…') : t('firm.confirmApproval', 'Confirm Approval')}
                  </button>
                  <button className="fr-btn fr-btn-ghost" onClick={() => setConfirmApprove(false)}>{t('firm.cancel', 'Cancel')}</button>
                </div>
              </div>
            )}
          </div>
        )}
        {hasApproval && session.audit_entry_id && (
          <div className="fr-step-body">
            <div className="fr-audit-note">
              Audit entry: <code>{session.audit_entry_id.slice(0, 8)}…</code>
              {session.approved_at && ` · ${new Date(session.approved_at).toLocaleDateString()}`}
            </div>
          </div>
        )}
      </div>

      {/* ── Step 6: Flash Commands (42D) ──────────────────────────────── */}
      <div className={`fr-step ${!hasApproval ? 'fr-step-locked' : ''}`}>
        <div className="fr-step-hdr">
          <StepStatus done={!!script} active={hasApproval && !script} />
          <span className="fr-step-label">{t('firm.step6Label', 'Step 6 — Flash Script (42D)')}</span>
          {hasApproval && (
            <button className="fr-btn fr-btn-primary fr-btn-sm" onClick={getScript} disabled={genScript}>
              {genScript ? t('firm.generating', 'Generating…') : script ? t('firm.regenerate', 'Regenerate') : t('firm.generateFlashScript', 'Generate Flash Script')}
            </button>
          )}
        </div>
        {script && (
          <div className="fr-step-body">
            <pre className="fr-code fr-code-script">{script}</pre>
            <div className="fr-flash-actions">
              <div className="fr-flash-status-label">{t('firm.markFlashResult', 'Mark flash result:')}</div>
              <button className="fr-btn fr-btn-primary fr-btn-sm" onClick={() => updateStatus('flashed')} disabled={updatingStatus}>{t('firm.flashed', 'Flashed')}</button>
              <button className="fr-btn fr-btn-success fr-btn-sm" onClick={() => updateStatus('verified')} disabled={updatingStatus}>{t('firm.verified', 'Verified ✓')}</button>
              <button className="fr-btn fr-btn-danger fr-btn-sm" onClick={() => updateStatus('failed')} disabled={updatingStatus}>{t('firm.failed', 'Failed ✗')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main panel ────────────────────────────────────────────────────────────────

export default function FirmwareRevivalPanel() {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<FirmwareRevivalSession[]>([]);
  const [selected, setSelected] = useState<FirmwareRevivalSession | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [models, setModels] = useState<Model[]>([]);
  const [devices, setDevices] = useState<DetectedDevice[]>([]);
  const [parts, setParts] = useState<HardwarePart[]>([]);
  const [schemas, setSchemas] = useState<HardwareSchema[]>([]);
  const [_loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const s = await invoke<FirmwareRevivalSession[]>('list_revival_sessions');
      setSessions(s);
      if (selected) {
        const updated = s.find(x => x.id === selected.id);
        if (updated) setSelected(updated);
      }
    } catch (e: any) { setError(String(e)); }
    finally { setLoading(false); }
  }, [selected]);

  useEffect(() => { load(); }, []);

  useEffect(() => {
    invoke<Model[]>('list_models').then(setModels).catch(() => {});
    invoke<DetectedDevice[]>('list_detected_devices').then(setDevices).catch(() => {});
    invoke<HardwarePart[]>('list_hardware_parts').then(setParts).catch(() => {});
    invoke<HardwareSchema[]>('list_hardware_schemas').then(setSchemas).catch(() => {});
  }, []);

  const handleCreated = (s: FirmwareRevivalSession) => {
    setSessions(prev => [s, ...prev]);
    setSelected(s);
    setShowNew(false);
  };

  const handleUpdated = (s: FirmwareRevivalSession) => {
    setSessions(prev => prev.map(x => x.id === s.id ? s : x));
    setSelected(s);
  };

  const deleteSession = async (id: string) => {
    try {
      await invoke('delete_revival_session', { id });
      setSessions(prev => prev.filter(s => s.id !== id));
      if (selected?.id === id) setSelected(null);
    } catch (e: any) { setError(String(e)); }
  };

  const pipelineCount = sessions.filter(s => !['registered', 'failed'].includes(s.status)).length;

  return (
    <div className="fr-root">
      <div className="fr-panel-header">
        <div>
          <h2 className="fr-title">{t('firm.title', 'AI Firmware & Hardware Revival Engine')}</h2>
          <p className="fr-subtitle">{t('firm.subtitle', 'Phase 42 — Legacy device analysis → firmware synthesis → governed flash pipeline')}</p>
        </div>
        <div className="fr-header-stats">
          <span className="fr-stat">{sessions.length} {t('firm.sessions', 'sessions')}</span>
          <span className="fr-stat fr-stat-active">{pipelineCount} {t('firm.active', 'active')}</span>
        </div>
      </div>

      {error && (
        <div className="fr-error">{error}
          <button className="fr-err-x" onClick={() => setError(null)}>✕</button>
        </div>
      )}

      <div className="fr-layout">
        {/* Sidebar */}
        <div className="fr-sidebar">
          <div className="fr-sidebar-hdr">
            <span className="fr-sidebar-title">{t('firm.sessions', 'Sessions')}</span>
            <button className="fr-btn fr-btn-primary fr-btn-sm" onClick={() => setShowNew(s => !s)}>
              {showNew ? t('firm.cancel', 'Cancel') : t('firm.newSession', '+ New')}
            </button>
          </div>

          {showNew && (
            <div className="fr-new-session-wrap">
              <NewSessionForm
                devices={devices} parts={parts} schemas={schemas}
                onCreated={handleCreated}
              />
            </div>
          )}

          {sessions.length === 0 && !showNew && (
            <div className="fr-empty">{t('firm.noSessions', 'No revival sessions yet. Click + New to register a legacy device.')}</div>
          )}

          {sessions.map(s => (
            <div
              key={s.id}
              className={`fr-session-card ${selected?.id === s.id ? 'fr-session-selected' : ''}`}
              onClick={() => setSelected(s)}
            >
              <div className="fr-session-name">{s.session_name}</div>
              <div className="fr-session-meta">{s.chipset} · {s.architecture}</div>
              <div className="fr-session-footer">
                <StatusChip status={s.status} />
                <button
                  className="fr-del-btn"
                  onClick={e => { e.stopPropagation(); deleteSession(s.id); }}
                >✕</button>
              </div>
            </div>
          ))}
        </div>

        {/* Main content */}
        <div className="fr-content">
          {!selected ? (
            <div className="fr-empty fr-empty-center">
              {t('firm.selectSession', 'Select a session to view the revival pipeline, or create a new one.')}
            </div>
          ) : (
            <SessionPipeline
              session={selected}
              models={models}
              onUpdated={handleUpdated}
            />
          )}
        </div>
      </div>
    </div>
  );
}

