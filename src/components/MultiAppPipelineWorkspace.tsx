// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import TemplateBrowser from './TemplateBrowser';
import { useTranslation } from '../i18n';

// ── Types ──────────────────────────────────────────────────────────────────────

type StepType = 'internal' | 'external';

interface PipelineStep {
  id: string;
  label: string;
  step_type: StepType;
  worker?: string;
  app_id?: string;
  action: string;
  params: Record<string, unknown>;
  depends_on: string[];
}

interface PipelineSummary {
  id: string;
  name: string;
  description?: string;
  step_count: number;
  run_count: number;
  status: string;
  updated_at: string;
}

interface PipelineDefinition {
  id: string;
  name: string;
  description?: string;
  steps: PipelineStep[];
  status: string;
  created_at: string;
  updated_at: string;
}

interface PreflightStep {
  step_id: string;
  label: string;
  step_type: string;
  worker_or_app: string;
  action: string;
  depends_on: string[];
  est_seconds: number;
  blocked: boolean;
  block_reason?: string;
}

interface PreflightPlan {
  run_id: string;
  pipeline_name: string;
  steps: PreflightStep[];
  est_seconds: number;
  all_local: boolean;
  has_external_apps: boolean;
  governance_ok: boolean;
  blocked_reasons: string[];
}

interface PipelineRunSummary {
  id: string;
  definition_id: string;
  status: string;
  step_count: number;
  completed_steps: number;
  error?: string;
  started_at?: string;
  completed_at?: string;
  created_at: string;
}

interface ExternalApp {
  id: string;
  display_name: string;
}

// ── Constants ──────────────────────────────────────────────────────────────────

const INTERNAL_WORKERS = [
  { id: 'video',     label: 'Video Worker' },
  { id: 'music',     label: 'Music Worker' },
  { id: 'voice',     label: 'Voice Worker' },
  { id: 'tts',       label: 'TTS Worker' },
  { id: 'image',     label: 'Image Worker' },
  { id: 'knowledge', label: 'Knowledge Worker' },
];

// ── Utility ────────────────────────────────────────────────────────────────────

function statusBadge(status: string) {
  const map: Record<string, { bg: string; color: string }> = {
    draft:     { bg: '#334155', color: '#94a3b8' },
    active:    { bg: '#14532d', color: '#4ade80' },
    archived:  { bg: '#1e1b4b', color: '#818cf8' },
    pending:   { bg: '#1c1917', color: '#fb923c' },
    approved:  { bg: '#0c4a6e', color: '#38bdf8' },
    running:   { bg: '#0c4a6e', color: '#7dd3fc' },
    success:   { bg: '#14532d', color: '#4ade80' },
    failed:    { bg: '#450a0a', color: '#f87171' },
    cancelled: { bg: '#1c1917', color: '#9ca3af' },
  };
  const s = map[status] ?? { bg: '#334155', color: '#e2e8f0' };
  return (
    <span style={{
      background: s.bg, color: s.color,
      borderRadius: 4, padding: '2px 7px', fontSize: 11, fontWeight: 600,
    }}>{status}</span>
  );
}

function fmtDate(iso?: string) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function fmtSecs(s: number) {
  if (s < 60) return `~${s}s`;
  return `~${Math.round(s / 60)}m`;
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function StepEditor({
  step,
  externalApps,
  onChange,
  onDelete,
  allSteps,
}: {
  step: PipelineStep;
  externalApps: ExternalApp[];
  onChange: (s: PipelineStep) => void;
  onDelete: () => void;
  allSteps: PipelineStep[];
}) {
  const { t } = useTranslation();
  const dependencyOptions = allSteps.filter(s => s.id !== step.id);

  return (
    <div style={{
      background: '#1e293b', border: '1px solid #334155', borderRadius: 8,
      padding: '14px 16px', marginBottom: 10,
    }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <span style={{ color: '#64748b', fontSize: 13, minWidth: 20 }}>⬡</span>
        <input
          style={{ flex: 1, background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '5px 10px', fontSize: 13 }}
          placeholder={t('mapipe.stepLabel', 'Step label…')}
          value={step.label}
          onChange={e => onChange({ ...step, label: e.target.value })}
        />
        <select
          style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '5px 8px', fontSize: 12 }}
          value={step.step_type}
          onChange={e => onChange({ ...step, step_type: e.target.value as StepType, worker: undefined, app_id: undefined, action: '' })}
        >
          <option value="internal">{t('mapipe.internal', 'Internal')}</option>
          <option value="external">{t('mapipe.externalApp', 'External App')}</option>
        </select>
        <button
          onClick={onDelete}
          style={{ background: '#450a0a', border: 'none', borderRadius: 5, color: '#f87171', padding: '4px 8px', cursor: 'pointer', fontSize: 12 }}
        >✕</button>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {step.step_type === 'internal' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 160 }}>
            <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('mapipe.worker', 'Worker')}</label>
            <select
              style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '5px 8px', fontSize: 12 }}
              value={step.worker ?? ''}
              onChange={e => onChange({ ...step, worker: e.target.value })}
            >
              <option value="">{t('mapipe.pickWorker', '— pick worker —')}</option>
              {INTERNAL_WORKERS.map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 160 }}>
            <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('mapipe.externalAppLabel', 'External App')}</label>
            <select
              style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '5px 8px', fontSize: 12 }}
              value={step.app_id ?? ''}
              onChange={e => onChange({ ...step, app_id: e.target.value })}
            >
              <option value="">{t('mapipe.pickApp', '— pick app —')}</option>
              {externalApps.map(a => <option key={a.id} value={a.id}>{a.display_name}</option>)}
            </select>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 160 }}>
          <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('mapipe.actionCapability', 'Action / Capability')}</label>
          <input
            style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '5px 10px', fontSize: 12 }}
            placeholder={t('mapipe.actionPlaceholder', 'action_name')}
            value={step.action}
            onChange={e => onChange({ ...step, action: e.target.value })}
          />
        </div>

        {dependencyOptions.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 160 }}>
            <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('mapipe.dependsOn', 'Depends on')}</label>
            <select
              multiple
              style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '4px 8px', fontSize: 12, height: 64 }}
              value={step.depends_on}
              onChange={e => {
                const vals = Array.from(e.target.selectedOptions).map(o => o.value);
                onChange({ ...step, depends_on: vals });
              }}
            >
              {dependencyOptions.map(s => <option key={s.id} value={s.id}>{s.label || s.id}</option>)}
            </select>
          </div>
        )}
      </div>

      <div style={{ marginTop: 8 }}>
        <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('mapipe.paramsJson', 'Params (JSON)')}</label>
        <textarea
          style={{
            display: 'block', width: '100%', boxSizing: 'border-box',
            background: '#0f172a', border: '1px solid #334155', borderRadius: 6,
            color: '#e2e8f0', padding: '6px 10px', fontSize: 12, fontFamily: 'monospace',
            marginTop: 4, resize: 'vertical', minHeight: 48,
          }}
          value={JSON.stringify(step.params, null, 2)}
          onChange={e => {
            try { onChange({ ...step, params: JSON.parse(e.target.value) }); } catch { /* keep last valid */ }
          }}
        />
      </div>
    </div>
  );
}

// ── PreflightModal ─────────────────────────────────────────────────────────────

function PreflightModal({ plan, onApprove, onCancel }: {
  plan: PreflightPlan;
  onApprove: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 1000,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <div style={{
        background: '#0f172a', border: '1px solid #334155', borderRadius: 12,
        padding: 28, maxWidth: 620, width: '90%', maxHeight: '80vh', overflowY: 'auto',
      }}>
        <h2 style={{ color: '#e2e8f0', margin: '0 0 4px 0', fontSize: 18 }}>{t('mapipe.preflightPlan', 'Pre-flight Plan')}</h2>
        <p style={{ color: '#64748b', fontSize: 13, margin: '0 0 18px 0' }}>
          {plan.pipeline_name} — {plan.steps.length} step{plan.steps.length !== 1 ? 's' : ''} — {fmtSecs(plan.est_seconds)}
          {plan.has_external_apps && <span style={{ color: '#fb923c', marginLeft: 8 }}>⚠ {t('mapipe.externalApps', 'external apps')}</span>}
        </p>

        {plan.blocked_reasons.length > 0 && (
          <div style={{ background: '#450a0a', border: '1px solid #f87171', borderRadius: 6, padding: '10px 14px', marginBottom: 14 }}>
            <strong style={{ color: '#f87171', fontSize: 12 }}>{t('mapipe.governanceBlocked', 'GOVERNANCE BLOCKED')}</strong>
            {plan.blocked_reasons.map((r, i) => (
              <p key={i} style={{ color: '#fca5a5', fontSize: 12, margin: '4px 0 0 0' }}>• {r}</p>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 20 }}>
          {plan.steps.map((s, i) => (
            <div key={s.step_id} style={{
              background: s.blocked ? '#450a0a22' : '#1e293b',
              border: `1px solid ${s.blocked ? '#f87171' : '#334155'}`,
              borderRadius: 6, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 10,
            }}>
              <span style={{ color: '#64748b', fontSize: 11, minWidth: 18 }}>{i + 1}.</span>
              <span style={{ flex: 1 }}>
                <strong style={{ color: s.blocked ? '#f87171' : '#e2e8f0', fontSize: 13 }}>{s.label}</strong>
                <span style={{ color: '#64748b', fontSize: 11, marginLeft: 8 }}>{s.worker_or_app} · {s.action}</span>
                {s.block_reason && <p style={{ color: '#fca5a5', fontSize: 11, margin: '2px 0 0 0' }}>{s.block_reason}</p>}
              </span>
              <span style={{ color: '#475569', fontSize: 11 }}>{fmtSecs(s.est_seconds)}</span>
              {statusBadge(s.blocked ? 'failed' : 'pending')}
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button onClick={onCancel} style={{
            background: '#1e293b', border: '1px solid #334155', borderRadius: 7,
            color: '#94a3b8', padding: '8px 18px', cursor: 'pointer', fontSize: 13,
          }}>{t('mapipe.cancel', 'Cancel')}</button>
          <button
            onClick={onApprove}
            disabled={!plan.governance_ok}
            style={{
              background: plan.governance_ok ? '#1d4ed8' : '#1e293b',
              border: 'none', borderRadius: 7, color: plan.governance_ok ? '#fff' : '#64748b',
              padding: '8px 18px', cursor: plan.governance_ok ? 'pointer' : 'not-allowed', fontSize: 13,
            }}
          >
            {plan.governance_ok ? t('mapipe.approveAndRun', 'Approve & Run') : t('mapipe.blockedFixIssues', 'Blocked — Fix Issues')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── PipelinesTab ───────────────────────────────────────────────────────────────

function PipelinesTab({ onEdit }: { onEdit: (id: string) => void }) {
  const { t } = useTranslation();
  const [pipelines, setPipelines] = useState<PipelineSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [preflight, setPreflight] = useState<PreflightPlan | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await invoke<PipelineSummary[]>('list_pipeline_definitions');
      setPipelines(rows);
    } catch { /* ignore */ }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleDelete(id: string) {
    if (!confirm('Delete this pipeline?')) return;
    await invoke('delete_pipeline_definition', { pipelineId: id }).catch(() => {});
    load();
  }

  async function handlePreflight(id: string) {
    setSelectedId(id);
    try {
      const plan = await invoke<PreflightPlan>('preflight_pipeline', { pipelineId: id, inputAssets: {} });
      setPreflight(plan);
    } catch (e) {
      alert(String(e));
    }
  }

  async function handleApprove() {
    if (!preflight) return;
    await invoke('approve_pipeline_run', { runId: preflight.run_id }).catch(() => {});
    setPreflight(null);
    setSelectedId(null);
    load();
  }

  async function handleCancelPreflight() {
    if (!preflight) return;
    await invoke('cancel_pipeline_run', { runId: preflight.run_id }).catch(() => {});
    setPreflight(null);
    setSelectedId(null);
  }

  if (loading) return <p style={{ color: '#64748b', padding: 24 }}>{t('mapipe.loading', 'Loading…')}</p>;

  return (
    <>
      {preflight && (
        <PreflightModal plan={preflight} onApprove={handleApprove} onCancel={handleCancelPreflight} />
      )}
      <div style={{ padding: '0 0 16px 0' }}>
        {pipelines.length === 0 ? (
          <div style={{ color: '#475569', padding: '40px 24px', textAlign: 'center', fontSize: 14 }}>
            {t('mapipe.noPipelines', 'No pipelines yet. Use the Builder tab to create one.')}
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid #1e293b' }}>
                {[t('mapipe.colPipeline','Pipeline'), t('mapipe.colSteps','Steps'), t('mapipe.colRuns','Runs'), t('mapipe.colStatus','Status'), t('mapipe.colUpdated','Updated'), t('mapipe.colActions','Actions')].map(h => (
                  <th key={h} style={{ color: '#64748b', fontWeight: 600, padding: '8px 12px', textAlign: 'left', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pipelines.map(p => (
                <tr key={p.id} style={{ borderBottom: '1px solid #1e293b' }}>
                  <td style={{ padding: '10px 12px' }}>
                    <div style={{ color: '#e2e8f0', fontWeight: 500 }}>{p.name}</div>
                    {p.description && <div style={{ color: '#64748b', fontSize: 11, marginTop: 2 }}>{p.description}</div>}
                  </td>
                  <td style={{ padding: '10px 12px', color: '#94a3b8' }}>{p.step_count}</td>
                  <td style={{ padding: '10px 12px', color: '#94a3b8' }}>{p.run_count}</td>
                  <td style={{ padding: '10px 12px' }}>{statusBadge(p.status)}</td>
                  <td style={{ padding: '10px 12px', color: '#64748b', fontSize: 11 }}>{fmtDate(p.updated_at)}</td>
                  <td style={{ padding: '10px 12px' }}>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button onClick={() => onEdit(p.id)} style={{ background: '#1e3a5f', border: 'none', borderRadius: 5, color: '#38bdf8', padding: '4px 10px', cursor: 'pointer', fontSize: 11 }}>{t('mapipe.edit', 'Edit')}</button>
                      <button onClick={() => handlePreflight(p.id)} disabled={!!selectedId} style={{ background: '#14532d', border: 'none', borderRadius: 5, color: '#4ade80', padding: '4px 10px', cursor: 'pointer', fontSize: 11 }}>▶ {t('mapipe.run', 'Run')}</button>
                      <button onClick={() => handleDelete(p.id)} style={{ background: '#450a0a', border: 'none', borderRadius: 5, color: '#f87171', padding: '4px 10px', cursor: 'pointer', fontSize: 11 }}>{t('mapipe.delete', 'Delete')}</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

// ── BuilderTab ─────────────────────────────────────────────────────────────────

function BuilderTab({ editId, onSaved }: { editId: string | null; onSaved: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [steps, setSteps] = useState<PipelineStep[]>([]);
  const [externalApps, setExternalApps] = useState<ExternalApp[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    invoke<{ id: string; display_name: string }[]>('list_external_apps')
      .then(rows => setExternalApps(rows.map(r => ({ id: r.id, display_name: r.display_name }))))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!editId) { 
      const importJson = localStorage.getItem('moai_template_import');
      if (importJson) {
        try {
          const parsed = JSON.parse(importJson);
          setSteps(parsed);
          localStorage.removeItem('moai_template_import');
        } catch {
          setSteps([]);
        }
      } else {
        setName(''); setDescription(''); setSteps([]); 
      }
      return; 
    }
    invoke<PipelineDefinition>('get_pipeline_definition', { pipelineId: editId })
      .then(def => { setName(def.name); setDescription(def.description ?? ''); setSteps(def.steps); })
      .catch(() => {});
  }, [editId]);

  function addStep() {
    const id = `step_${Date.now()}`;
    setSteps(prev => [...prev, { id, label: '', step_type: 'internal', worker: '', action: '', params: {}, depends_on: [] }]);
  }

  function updateStep(idx: number, s: PipelineStep) {
    setSteps(prev => prev.map((x, i) => i === idx ? s : x));
  }

  function deleteStep(idx: number) {
    const removed = steps[idx].id;
    setSteps(prev => prev.filter((_, i) => i !== idx).map(s => ({
      ...s, depends_on: s.depends_on.filter(d => d !== removed),
    })));
  }

  async function handleSave() {
    if (!name.trim()) { setError(t('mapipe.nameRequired', 'Name is required.')); return; }
    setSaving(true);
    setError('');
    try {
      if (editId) {
        await invoke('update_pipeline_definition', { pipelineId: editId, name, description: description || null, steps });
      } else {
        await invoke('create_pipeline_definition', { name, description: description || null, steps });
      }
      setName(''); setDescription(''); setSteps([]);
      onSaved();
    } catch (e) {
      setError(String(e));
    }
    setSaving(false);
  }

  async function handleSaveAsTemplate() {
    if (!name.trim()) { setError(t('mapipe.nameRequiredTemplate', 'Name is required to save as template.')); return; }
    try {
      await invoke('save_pipeline_as_template', {
        name: name,
        description: description || null,
        tags: ['snapshot'],
        stepsJson: JSON.stringify(steps)
      });
      alert('Pipeline saved as template successfully!');
    } catch (e) {
      alert(`Failed to save template: ${e}`);
    }
  }

  return (
    <div style={{ maxWidth: 780, margin: '0 auto', paddingBottom: 40 }}>
      <h3 style={{ color: '#e2e8f0', fontSize: 16, margin: '0 0 16px 0' }}>
        {editId ? t('mapipe.editPipeline', 'Edit Pipeline') : t('mapipe.newPipeline', 'New Pipeline')}
      </h3>

      <div style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
        <div style={{ flex: 2 }}>
          <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: 4 }}>{t('mapipe.pipelineName', 'Pipeline Name')}</label>
          <input
            style={{ width: '100%', boxSizing: 'border-box', background: '#1e293b', border: '1px solid #334155', borderRadius: 7, color: '#e2e8f0', padding: '8px 12px', fontSize: 13 }}
            placeholder={t('mapipe.pipelineNamePlaceholder', 'My Video Pipeline…')}
            value={name}
            onChange={e => setName(e.target.value)}
          />
        </div>
        <div style={{ flex: 3 }}>
          <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: 4 }}>{t('mapipe.descriptionOptional', 'Description (optional)')}</label>
          <input
            style={{ width: '100%', boxSizing: 'border-box', background: '#1e293b', border: '1px solid #334155', borderRadius: 7, color: '#e2e8f0', padding: '8px 12px', fontSize: 13 }}
            placeholder={t('mapipe.descriptionPlaceholder', 'What does this pipeline do?')}
            value={description}
            onChange={e => setDescription(e.target.value)}
          />
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ color: '#64748b', fontSize: 12 }}>{t('mapipe.steps', 'Steps')} ({steps.length})</span>
        <button onClick={addStep} style={{ background: '#1d4ed8', border: 'none', borderRadius: 6, color: '#fff', padding: '6px 14px', cursor: 'pointer', fontSize: 12 }}>{t('mapipe.addStep', '+ Add Step')}</button>
      </div>

      {steps.length === 0 ? (
        <div style={{ border: '1px dashed #334155', borderRadius: 8, padding: '24px', textAlign: 'center', color: '#475569', fontSize: 13 }}>
          {t('mapipe.noSteps', 'No steps yet — click Add Step to build your pipeline')}
        </div>
      ) : (
        steps.map((step, idx) => (
          <StepEditor
            key={step.id}
            step={step}
            externalApps={externalApps}
            onChange={s => updateStep(idx, s)}
            onDelete={() => deleteStep(idx)}
            allSteps={steps}
          />
        ))
      )}

      {error && <p style={{ color: '#f87171', fontSize: 12, margin: '10px 0' }}>{error}</p>}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
        <button onClick={onSaved} style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: 7, color: '#94a3b8', padding: '8px 18px', cursor: 'pointer', fontSize: 13 }}>
          {t('mapipe.cancel', 'Cancel')}
        </button>
        <button onClick={handleSave} disabled={saving} style={{ background: '#1d4ed8', border: 'none', borderRadius: 7, color: '#fff', padding: '8px 18px', cursor: saving ? 'not-allowed' : 'pointer', fontSize: 13 }}>
          {saving ? t('mapipe.saving', 'Saving…') : editId ? t('mapipe.updatePipeline', 'Update Pipeline') : t('mapipe.createPipeline', 'Create Pipeline')}
        </button>
        <button onClick={handleSaveAsTemplate} disabled={saving || steps.length === 0} style={{ background: '#047857', border: 'none', borderRadius: 7, color: '#fff', padding: '8px 18px', cursor: (saving || steps.length === 0) ? 'not-allowed' : 'pointer', fontSize: 13 }}>
          {t('mapipe.saveAsTemplate', 'Save as Template')}
        </button>
      </div>
    </div>
  );
}

// ── RunHistoryTab ──────────────────────────────────────────────────────────────

function RunHistoryTab() {
  const { t } = useTranslation();
  const [runs, setRuns] = useState<PipelineRunSummary[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    invoke<PipelineRunSummary[]>('list_all_pipeline_runs', { limit: 100 })
      .then(setRuns).catch(() => {}).finally(() => setLoading(false));
  }, []);

  if (loading) return <p style={{ color: '#64748b', padding: 24 }}>{t('mapipe.loading', 'Loading…')}</p>;

  return (
    <div>
      {runs.length === 0 ? (
        <div style={{ color: '#475569', padding: '40px 24px', textAlign: 'center', fontSize: 14 }}>
          {t('mapipe.noRuns', 'No runs yet. Run a pipeline to see history here.')}
        </div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #1e293b' }}>
              {[t('mapipe.colRunId','Run ID'), t('mapipe.colPipeline','Pipeline'), t('mapipe.colStatus','Status'), t('mapipe.colSteps','Steps'), t('mapipe.colStarted','Started'), t('mapipe.colCompleted','Completed'), t('mapipe.colError','Error')].map(h => (
                <th key={h} style={{ color: '#64748b', fontWeight: 600, padding: '8px 12px', textAlign: 'left', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {runs.map(r => (
              <tr key={r.id} style={{ borderBottom: '1px solid #1e293b' }}>
                <td style={{ padding: '10px 12px', color: '#64748b', fontSize: 11, fontFamily: 'monospace' }}>{r.id.slice(0, 8)}…</td>
                <td style={{ padding: '10px 12px', color: '#94a3b8', fontSize: 11, fontFamily: 'monospace' }}>{r.definition_id.slice(0, 8)}…</td>
                <td style={{ padding: '10px 12px' }}>{statusBadge(r.status)}</td>
                <td style={{ padding: '10px 12px', color: '#94a3b8' }}>
                  {r.completed_steps}/{r.step_count}
                </td>
                <td style={{ padding: '10px 12px', color: '#64748b', fontSize: 11 }}>{fmtDate(r.started_at)}</td>
                <td style={{ padding: '10px 12px', color: '#64748b', fontSize: 11 }}>{fmtDate(r.completed_at)}</td>
                <td style={{ padding: '10px 12px', color: '#f87171', fontSize: 11 }}>{r.error ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── Root ───────────────────────────────────────────────────────────────────────

export default function MultiAppPipelineWorkspace() {
  const { t } = useTranslation();
  type Tab = 'pipelines' | 'builder' | 'history' | 'templates';
  const [activeTab, setActiveTab] = useState<Tab>('pipelines');
  const [editId, setEditId] = useState<string | null>(null);

  function openEditor(id: string) {
    setEditId(id);
    setActiveTab('builder');
  }

  function handleSaved() {
    setEditId(null);
    setActiveTab('pipelines');
  }

  const tabs: { id: Tab; label: string; sub: string }[] = [
    { id: 'pipelines', label: t('mapipe.tabPipelines', 'Pipelines'),    sub: t('mapipe.tabPipelinesSub', 'All definitions') },
    { id: 'builder',   label: t('mapipe.tabBuilder', 'Builder'),         sub: t('mapipe.tabBuilderSub', 'Create / Edit') },
    { id: 'history',   label: t('mapipe.tabHistory', 'Run History'),     sub: t('mapipe.tabHistorySub', 'All runs') },
    { id: 'templates', label: t('mapipe.tabTemplates', 'Templates'),     sub: t('mapipe.tabTemplatesSub', '.moai library') },
  ];

  function handleApplyTemplate(stepsJson: string) {
    try {
      JSON.parse(stepsJson); // Validate JSON format
      // We would pass this to the builder tab
      setEditId(null);
      setActiveTab('builder');
      // Hacky way to pass it to builder since we don't have a prop for pre-filling steps
      // In a real app we'd lift state up or use a context, but we can just use localStorage temporarily
      localStorage.setItem('moai_template_import', stepsJson);
    } catch (e) {
      alert(`Invalid steps: ${e}`);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: '#0a0f1a', color: '#e2e8f0' }}>
      {/* Header */}
      <div style={{ padding: '18px 24px 0', borderBottom: '1px solid #1e293b', flexShrink: 0 }}>
        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#f1f5f9' }}>
          {t('mapipe.title', 'Multi-App Pipeline Engine')}
        </h1>
        <p style={{ margin: '4px 0 14px', color: '#64748b', fontSize: 13 }}>
          {t('mapipe.subtitle', 'Chain internal workers and external apps into governed, SHA-256-hashed workflows')}
        </p>
        <div style={{ display: 'flex', gap: 2 }}>
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => { if (tab.id !== 'builder') setEditId(null); setActiveTab(tab.id); }}
              style={{
                background: activeTab === tab.id ? '#1e3a5f' : 'transparent',
                border: 'none', borderRadius: '6px 6px 0 0',
                color: activeTab === tab.id ? '#38bdf8' : '#64748b',
                padding: '7px 16px', cursor: 'pointer', fontSize: 13,
              }}
            >
              {tab.label}
              <span style={{ display: 'block', fontSize: 9.5, opacity: 0.7, marginTop: 1 }}>{tab.sub}</span>
            </button>
          ))}
          {activeTab === 'pipelines' && (
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignSelf: 'center', marginBottom: 8 }}>
              <button
                onClick={() => { setEditId(null); setActiveTab('builder'); }}
                style={{ background: '#1d4ed8', border: 'none', borderRadius: 7, color: '#fff', padding: '6px 16px', cursor: 'pointer', fontSize: 12 }}
              >
                {t('mapipe.newPipelineBtn', '+ New Pipeline')}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px' }}>
        {activeTab === 'pipelines' && <PipelinesTab onEdit={openEditor} />}
        {activeTab === 'builder'   && <BuilderTab editId={editId} onSaved={handleSaved} />}
        {activeTab === 'history'   && <RunHistoryTab />}
        {activeTab === 'templates' && <TemplateBrowser onApplyTemplate={handleApplyTemplate} />}
      </div>
    </div>
  );
}

