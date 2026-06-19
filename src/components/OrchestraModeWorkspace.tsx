// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { buildAgentSpatialContext } from '../lib/uiMap';
import { filterSelectableModels } from '../lib/modelUtils';
import { type ModelRecord } from '../types/models';
import ModelSelect from './ModelSelect';
import './OrchestraModeWorkspace.css';
import { useTranslation } from '../i18n';
import EasySwarmLocalButton from './EasySwarmLocalButton';
import FullSwarmButton from './FullSwarmButton';

interface OrchestraRole { role: string; model_id: string | null; model_name: string | null; }
interface OrchestraRun  { id: string; goal: string; status: string; step_count: number; created_at: string; }
interface OrchestraStep { id: string; run_id: string; role: string; step_index: number; output_summary: string; created_at: string; }

const ROLE_LABELS: Record<string, string> = {
  researcher: 'Researcher', writer: 'Writer',
  critic: 'Critic', publisher: 'Publisher',
};
const ROLE_PROMPTS_BASE: Record<string, string> = {
  researcher: 'Research the topic deeply and produce a structured brief with key facts, context, and angles. Output only the brief.',
  writer:     'Using the research brief provided, write a complete first draft. Be thorough and well-structured.',
  critic:     'Review the draft critically. Identify weaknesses, inaccuracies, and missing content. Provide a scored evaluation and an improved version.',
  publisher:  'Given the research, draft, and critique, produce the final polished output. Ensure quality, coherence, and completeness.',
};

// Spatial context appended at call-time (not module init) to avoid Vite HMR dynamic-import race
function getRolePrompt(role: string): string {
  const base = ROLE_PROMPTS_BASE[role] ?? '';
  return base + buildAgentSpatialContext(
    role.charAt(0).toUpperCase() + role.slice(1),
    `running the ${role} stage of an Orchestra Mode sequential multi-agent pipeline inside More AI by Trier OS`
  );
}
const ROLE_COLORS: Record<string, string> = {
  researcher: '#06b6d4', writer: '#8b5cf6', critic: '#f59e0b', publisher: '#22c55e',
};

// ── Streaming helper ──────────────────────────────────────────────────────────

async function runModelStreaming(
  sessionId: string,
  modelId: string,
  prompt: string,
  systemPrompt: string,
): Promise<string> {
  const challenge = await invoke<{ nonce: string; antigravity_hash: string }>(
    'issue_antigravity_challenge', { sessionId }
  );
  const complianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
    acknowledged: true,
    nonce: challenge.nonce,
    antigravity_hash: challenge.antigravity_hash,
    session_id: sessionId,
    timestamp: new Date().toISOString(),
  });

  return new Promise((resolve, reject) => {
    let output = '';
    const pChunk = listen<{ chunk: string }>(`stream:chunk:${sessionId}:${modelId}`, e => {
      output += e.payload.chunk;
    });
    const pDone = listen(`stream:done:${sessionId}:${modelId}`, () => {
      Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
      resolve(output);
    });
    const pErr = listen(`stream:error:${sessionId}:${modelId}`, () => {
      Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
      reject(new Error(`Model error on ${modelId}`));
    });
    invoke('execute_prompt', {
      input: {
        prompt,
        model_ids: [modelId],
        session_id: sessionId,
        compliance_block: complianceBlock,
        system_prompt_override: systemPrompt,
        context_files: null, images: null,
        history: null, conversation_id: null,
      }
    }).catch(e => { Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f())); reject(e); });
  });
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function OrchestraModeWorkspace() {
  const { t } = useTranslation();
  const [roles, setRoles]     = useState<OrchestraRole[]>([]);
  const [models, setModels]   = useState<ModelRecord[]>([]);
  const [runs, setRuns]       = useState<OrchestraRun[]>([]);
  const [steps, setSteps]     = useState<OrchestraStep[]>([]);
  const [activeRun, setActiveRun] = useState<string | null>(null);
  const [goal, setGoal]       = useState('');
  const [running, setRunning] = useState(false);
  const [runPhase, setRunPhase] = useState<string | null>(null);
  const [error, setError]     = useState<string | null>(null);
  const [tab, setTab]         = useState<'config' | 'run' | 'history'>('run');

  const load = useCallback(async () => {
    try {
      const [r, m, r2] = await Promise.all([
        invoke<OrchestraRole[]>('get_orchestra_roles'),
        invoke<ModelRecord[]>('list_models'),
        invoke<OrchestraRun[]>('list_orchestra_runs'),
      ]);
      // Orchestra defaults are executable model choices, not registry rows. Feed
      // them through the shared chat-purpose selector so hidden/offline/reserved
      // models cannot become the implicit fallback for a role.
      setRoles(r); setModels(filterSelectableModels(m, { purpose: 'chat' })); setRuns(r2);
    } catch {}
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleSetRole = async (role: string, modelId: string) => {
    const mid = modelId || null;
    await invoke('set_orchestra_role', { role, modelId: mid });
    setRoles(prev => prev.map(r => r.role === role
      ? { ...r, model_id: mid, model_name: models.find(m => m.id === mid)?.display_name ?? null }
      : r));
  };

  const getModelForRole = (r: OrchestraRole): ModelRecord | undefined =>
    r.model_id ? models.find(m => m.id === r.model_id) : models[0];

  const runOrchestration = async () => {
    if (!goal.trim()) { setError('Enter a goal first.'); return; }
    setRunning(true); setError(null);

    let runId: string;
    try { runId = await invoke<string>('create_orchestra_run', { goal: goal.trim() }); }
    catch (e: any) { setError(String(e)); setRunning(false); return; }

    const orderedRoles = ['researcher', 'writer', 'critic', 'publisher'];
    let context = `## Goal\n${goal.trim()}\n`;

    let runFailed = false;
    for (let i = 0; i < orderedRoles.length; i++) {
      const roleName = orderedRoles[i];
      const roleRow  = roles.find(r => r.role === roleName);
      const model    = roleRow ? getModelForRole(roleRow) : undefined;
      if (!model) continue;

      setRunPhase(ROLE_LABELS[roleName]);
      const sessionId = `${runId}-${roleName}`;
      let output = '';
      try {
        output = await runModelStreaming(sessionId, model.id, context, getRolePrompt(roleName));
      } catch (e: any) {
        // AUD-HIGH-003: stage error must stop the pipeline and mark the run failed.
        // Do NOT feed error text into the next role or mark the run complete.
        runFailed = true;
        setError(`Orchestra run failed at ${ROLE_LABELS[roleName]}: ${String(e)}`);
        await invoke('complete_orchestra_run', { runId, status: 'failed' });
        break;
      }

      const summary = output.slice(0, 500) + (output.length > 500 ? '…' : '');
      await invoke('add_orchestra_step', { runId, role: roleName, stepIndex: i, outputSummary: summary });
      context += `\n## ${ROLE_LABELS[roleName]} Output\n${output}\n`;
    }

    if (!runFailed) {
      await invoke('complete_orchestra_run', { runId, status: 'complete' });
    }
    const s = await invoke<OrchestraStep[]>('get_orchestra_steps', { runId });
    setSteps(s); setActiveRun(runId);
    await load();
    setRunning(false); setRunPhase(null); setTab('history');
  };

  const viewRun = async (id: string) => {
    const s = await invoke<OrchestraStep[]>('get_orchestra_steps', { runId: id });
    setSteps(s); setActiveRun(id); setTab('history');
  };

  return (
    <div className="orchestra-workspace">
      <div className="orchestra-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h2>{t('orchestra.title', 'Orchestra Mode')}</h2>
          <p className="orchestra-subtitle">
            {t('orchestra.subtitle', 'Four specialised agents — Researcher → Writer → Critic → Publisher — run sequentially, each building on the previous output.')}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <EasySwarmLocalButton workspaceContext="orchestra" />
          <FullSwarmButton workspaceContext="orchestra" />
        </div>
      </div>

      <div className="orchestra-tabs">
        {(['run', 'config', 'history'] as const).map(tabId => (
          <button key={tabId} className={`orchestra-tab ${tab === tabId ? 'active' : ''}`} onClick={() => setTab(tabId)}>
            {tabId === 'run' ? t('orchestra.tabRun', 'Run') : tabId === 'config' ? t('orchestra.tabConfig', 'Configure Roles') : t('orchestra.tabHistory', 'Run History')}
          </button>
        ))}
      </div>

      {tab === 'run' && (
        <div className="orchestra-run-panel">
          <div className="orchestra-role-pipeline">
            {roles.map(r => (
              <div key={r.role} className={`orchestra-pipeline-step ${running && runPhase === ROLE_LABELS[r.role] ? 'active' : ''}`}>
                <div className="pipeline-dot" style={{ background: ROLE_COLORS[r.role] }} />
                <div className="pipeline-info">
                  <div className="pipeline-role">{ROLE_LABELS[r.role]}</div>
                  <div className="pipeline-model">{r.model_name ?? t('orchestra.modelDefault', 'default')}</div>
                </div>
              </div>
            ))}
          </div>
          <textarea className="orchestra-goal-input" value={goal} onChange={e => setGoal(e.target.value)}
            placeholder={t('orchestra.goalPlaceholder', 'Describe your goal…')} rows={4} disabled={running} />
          {error && <p className="orchestra-error">{error}</p>}
          {running ? (
            <div className="orchestra-running">
              <div className="orchestra-spinner" />
              <span>{runPhase} {t('orchestra.running', 'is working…')}</span>
            </div>
          ) : (
            <button className="orchestra-run-btn" onClick={runOrchestration} disabled={!goal.trim()}>
              {t('orchestra.runBtn', 'Run Orchestration')}
            </button>
          )}
        </div>
      )}

      {tab === 'config' && (
        <div className="orchestra-config-panel">
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 20 }}>
            {t('orchestra.configHint', 'Assign a model to each role. Leave unset to use the first available model.')}
          </p>
          {roles.map(r => (
            <div key={r.role} className="orchestra-role-row">
              <div className="role-label-col">
                <div className="role-dot" style={{ background: ROLE_COLORS[r.role] }} />
                <div>
                  <div className="role-name">{ROLE_LABELS[r.role]}</div>
                  <div className="role-prompt-preview">{ROLE_PROMPTS_BASE[r.role]?.slice(0, 80)}…</div>
                </div>
              </div>
              <ModelSelect
                className="orchestra-model-select"
                models={models}
                value={r.model_id ?? ''}
                onChange={(id) => handleSetRole(r.role, id)}
                allowNone
                noneLabel={t('orchestra.defaultModel', '— default —')}
                filterKinds={['chat', 'reasoning']}
              />
            </div>
          ))}
        </div>
      )}

      {tab === 'history' && (
        <div className="orchestra-history-panel">
          <div className="orchestra-history-list">
            <h3 style={{ fontSize: 14, marginBottom: 12 }}>{t('orchestra.historyTitle', 'Run History')}</h3>
            {runs.length === 0 && <p style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{t('orchestra.noRuns', 'No runs yet.')}</p>}
            {runs.map(r => (
              <div key={r.id} className={`orchestra-run-card ${activeRun === r.id ? 'active' : ''}`}
                onClick={() => viewRun(r.id)}>
                <div className="run-goal" title={r.goal}>{r.goal.slice(0, 60)}{r.goal.length > 60 ? '…' : ''}</div>
                <div className="run-meta">
                  <span className={`run-status run-status-${r.status}`}>{r.status}</span>
                  <span>{r.step_count} {t('orchestra.steps', 'steps')}</span>
                  <span>{new Date(r.created_at).toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>
          {activeRun && steps.length > 0 && (
            <div className="orchestra-steps-panel">
              <h3 style={{ fontSize: 14, marginBottom: 16 }}>
                {runs.find(r => r.id === activeRun)?.goal.slice(0, 60)}
              </h3>
              {steps.map(s => (
                <div key={s.id} className="orchestra-step-card">
                  <div className="step-header">
                    <div className="step-role-dot" style={{ background: ROLE_COLORS[s.role] }} />
                    <span className="step-role">{ROLE_LABELS[s.role] ?? s.role}</span>
                    <span className="step-time">{new Date(s.created_at).toLocaleString()}</span>
                  </div>
                  <p className="step-output">{s.output_summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
