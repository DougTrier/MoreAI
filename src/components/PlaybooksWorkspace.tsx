// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './PlaybooksWorkspace.css';

interface PlaybookRecord {
  id: string;
  name: string;
  version: string;
  description: string | null;
  yaml_content: string;
  checksum: string;
  is_optimized: boolean;
  original_id: string | null;
  created_at: string;
  updated_at: string;
}

interface CompiledStep {
  step_id: string;
  tool: string;
  model_id: string | null;
  execution_wave: number;
  can_run_parallel: boolean;
  fused_with: string | null;
  depends_on: string[];
}

interface CompiledPlan {
  plan_id: string;
  steps: CompiledStep[];
  execution_waves: string[][];
  parallelism_degree: number;
  estimated_critical_path_steps: number;
  fused_step_count: number;
}

interface CompileResult {
  manifest: { name: string; version: string | null; description: string | null; steps: unknown[] };
  plan: CompiledPlan;
  checksum: string;
  warnings: string[];
}

interface OptResult {
  playbook_id: string;
  parallelizable_pairs: [string, string][];
  proposal_id: string | null;
  optimized_yaml: string | null;
  run_count: number;
  message: string;
}

const STARTER_YAML = `name: "My Workflow"
version: "1.0"
description: "A sample playbook"
steps:
  - id: "step_a"
    tool: "execute_terminal_command"
    params:
      command: "cargo check"
    depends_on: []
    outputs: ["lint_ok"]
    checkpoint: true

  - id: "step_b"
    tool: "execute_terminal_command"
    params:
      command: "cargo test"
    depends_on: ["step_a"]
    outputs: ["test_ok"]
`;

export default function PlaybooksWorkspace() {
  const { t } = useTranslation();
  const [playbooks, setPlaybooks]     = useState<PlaybookRecord[]>([]);
  const [selected, setSelected]       = useState<PlaybookRecord | null>(null);
  const [yaml, setYaml]               = useState(STARTER_YAML);
  const [name, setName]               = useState('');
  const [compileResult, setCompile]   = useState<CompileResult | null>(null);
  const [optResult, setOpt]           = useState<OptResult | null>(null);
  const [error, setError]             = useState('');
  const [loading, setLoading]         = useState(false);
  const [tab, setTab]                 = useState<'editor' | 'plan' | 'history'>('editor');

  const load = async () => {
    try {
      const list = await invoke<PlaybookRecord[]>('list_playbooks');
      setPlaybooks(list);
    } catch (e) { setError(String(e)); }
  };

  useEffect(() => { load(); }, []);

  const selectPlaybook = (pb: PlaybookRecord) => {
    setSelected(pb);
    setYaml(pb.yaml_content);
    setName(pb.name);
    setCompile(null);
    setOpt(null);
    setError('');
    setTab('editor');
  };

  const newPlaybook = () => {
    setSelected(null);
    setYaml(STARTER_YAML);
    setName('');
    setCompile(null);
    setOpt(null);
    setError('');
    setTab('editor');
  };

  const compile = async () => {
    setError('');
    setCompile(null);
    setLoading(true);
    try {
      const res = await invoke<CompileResult>('compile_playbook_yaml', { yamlContent: yaml });
      setCompile(res);
      setTab('plan');
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  };

  const save = async () => {
    if (!name.trim()) { setError(t('pb.nameRequired', 'Playbook name is required')); return; }
    setLoading(true);
    setError('');
    try {
      const saved = await invoke<PlaybookRecord>('save_playbook', {
        name: name.trim(), yamlContent: yaml, description: null,
      });
      await load();
      setSelected(saved);
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  };

  const analyze = async () => {
    if (!selected) return;
    setLoading(true);
    setError('');
    setOpt(null);
    try {
      const res = await invoke<OptResult>('analyze_playbook_for_optimization', { playbookId: selected.id });
      setOpt(res);
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  };

  const applyOptimized = () => {
    if (optResult?.optimized_yaml) {
      setYaml(optResult.optimized_yaml);
      setTab('editor');
    }
  };

  const deletePlaybook = async (pb: PlaybookRecord) => {
    if (!confirm(t('pb.confirmDelete', 'Delete this playbook?'))) return;
    try {
      await invoke('delete_playbook', { playbookId: pb.id });
      if (selected?.id === pb.id) newPlaybook();
      await load();
    } catch (e) { setError(String(e)); }
  };

  return (
    <div className="pb-workspace">
      {/* Sidebar */}
      <div className="pb-sidebar">
        <div className="pb-sidebar-header">
          <span className="pb-sidebar-title">{t('pb.title', 'Playbooks')}</span>
          <button className="pb-btn pb-btn-sm" onClick={newPlaybook}>
            {t('pb.new', '+ New')}
          </button>
        </div>
        <div className="pb-list">
          {playbooks.length === 0 && (
            <div className="pb-empty">{t('pb.noPlaybooks', 'No playbooks yet')}</div>
          )}
          {playbooks.map(pb => (
            <div
              key={pb.id}
              className={`pb-list-item ${selected?.id === pb.id ? 'pb-list-item--active' : ''}`}
              onClick={() => selectPlaybook(pb)}
            >
              <div className="pb-item-name">
                {pb.is_optimized && <span className="pb-badge-opt">⚡</span>}
                {pb.name}
              </div>
              <div className="pb-item-meta">v{pb.version}</div>
              <button
                className="pb-item-delete"
                onClick={e => { e.stopPropagation(); deletePlaybook(pb); }}
                title={t('pb.delete', 'Delete')}
              >×</button>
            </div>
          ))}
        </div>
      </div>

      {/* Main area */}
      <div className="pb-main">
        <div className="pb-name-row">
          <input
            className="pb-name-input"
            placeholder={t('pb.namePlaceholder', 'Playbook name…')}
            value={name}
            onChange={e => setName(e.target.value)}
          />
          <button className="pb-btn" onClick={compile} disabled={loading}>
            {loading ? t('pb.checking', '…') : t('pb.compile', '▶ Compile')}
          </button>
          <button className="pb-btn pb-btn-save" onClick={save} disabled={loading || !name.trim()}>
            {t('pb.save', 'Save')}
          </button>
          {selected && (
            <button className="pb-btn pb-btn-opt" onClick={analyze} disabled={loading}>
              {t('pb.optimize', '⚡ Optimize')}
            </button>
          )}
        </div>

        {/* Tabs */}
        <div className="pb-tabs">
          {(['editor', 'plan', 'history'] as const).map(tb => (
            <button
              key={tb}
              className={`pb-tab ${tab === tb ? 'pb-tab--active' : ''}`}
              onClick={() => setTab(tb)}
            >
              {tb === 'editor'  ? t('pb.tabEditor',  'YAML Editor') :
               tb === 'plan'    ? t('pb.tabPlan',    'Execution Plan') :
                                  t('pb.tabHistory', 'Run History')}
            </button>
          ))}
        </div>

        {tab === 'editor' && (
          <div className="pb-editor-area">
            <textarea
              className="pb-yaml-editor"
              value={yaml}
              onChange={e => setYaml(e.target.value)}
              spellCheck={false}
            />
            {compileResult?.warnings && compileResult.warnings.length > 0 && (
              <div className="pb-warnings">
                {compileResult.warnings.map((w, i) => (
                  <div key={i} className="pb-warning">⚠ {w}</div>
                ))}
              </div>
            )}
            {optResult && (
              <div className="pb-opt-result">
                <div className="pb-opt-msg">{optResult.message}</div>
                {optResult.parallelizable_pairs.length > 0 && (
                  <>
                    <div className="pb-opt-pairs">
                      {t('pb.parallelPairs', 'Parallelizable pairs:')}
                      {optResult.parallelizable_pairs.map(([a, b], i) => (
                        <span key={i} className="pb-pair-badge">
                          {a} ∥ {b}
                        </span>
                      ))}
                    </div>
                    <button className="pb-btn pb-btn-apply" onClick={applyOptimized}>
                      {t('pb.applyOptimized', 'Apply Optimized YAML')}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'plan' && compileResult && (
          <PlanView plan={compileResult.plan} />
        )}
        {tab === 'plan' && !compileResult && (
          <div className="pb-empty-plan">
            {t('pb.compilFirst', 'Compile the playbook to see the execution plan')}
          </div>
        )}

        {tab === 'history' && selected && (
          <RunHistoryView playbookId={selected.id} />
        )}
        {tab === 'history' && !selected && (
          <div className="pb-empty-plan">{t('pb.selectForHistory', 'Select a saved playbook to view run history')}</div>
        )}

        {error && <div className="pb-error">{error}</div>}
      </div>
    </div>
  );
}

function PlanView({ plan }: { plan: CompiledPlan }) {
  const { t } = useTranslation();
  const waveColors = ['#6366f1', '#22c55e', '#f59e0b', '#ec4899', '#06b6d4', '#a78bfa'];

  return (
    <div className="pb-plan">
      <div className="pb-plan-summary">
        <div className="pb-stat">
          <span className="pb-stat-val">{plan.execution_waves.length}</span>
          <span className="pb-stat-lbl">{t('pb.waves', 'Waves')}</span>
        </div>
        <div className="pb-stat">
          <span className="pb-stat-val">{plan.parallelism_degree}</span>
          <span className="pb-stat-lbl">{t('pb.maxParallel', 'Max Parallel')}</span>
        </div>
        <div className="pb-stat">
          <span className="pb-stat-val">{plan.fused_step_count}</span>
          <span className="pb-stat-lbl">{t('pb.fused', 'Fused')}</span>
        </div>
        <div className="pb-stat">
          <span className="pb-stat-val">{plan.steps.length}</span>
          <span className="pb-stat-lbl">{t('pb.totalSteps', 'Steps')}</span>
        </div>
      </div>
      <div className="pb-waves">
        {plan.execution_waves.map((wave, wi) => (
          <div key={wi} className="pb-wave">
            <div className="pb-wave-label" style={{ color: waveColors[wi % waveColors.length] }}>
              {t('pb.wave', 'Wave')} {wi + 1}
              {wave.length > 1 && <span className="pb-parallel-badge">{t('pb.parallel', 'parallel')}</span>}
            </div>
            <div className="pb-wave-steps">
              {wave.map(sid => {
                const step = plan.steps.find(s => s.step_id === sid);
                if (!step) return null;
                return (
                  <div key={sid} className="pb-step-card">
                    <div className="pb-step-id">{sid}</div>
                    <div className="pb-step-tool">{step.tool}</div>
                    {step.model_id && <div className="pb-step-model">{step.model_id}</div>}
                    {step.fused_with && (
                      <div className="pb-step-fused">
                        {t('pb.fusedWith', 'fused →')} {step.fused_with}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function RunHistoryView({ playbookId }: { playbookId: string }) {
  const { t } = useTranslation();
  const [runs, setRuns] = useState<Record<string, unknown>[]>([]);

  useEffect(() => {
    invoke<Record<string, unknown>[]>('get_playbook_runs', { playbookId, limit: 20 })
      .then(setRuns)
      .catch(console.error);
  }, [playbookId]);

  if (runs.length === 0) {
    return <div className="pb-empty-plan">{t('pb.noRuns', 'No runs recorded yet')}</div>;
  }

  return (
    <div className="pb-run-history">
      {runs.map(run => (
        <div key={String(run.id)} className={`pb-run-row pb-run-${String(run.status)}`}>
          <span className="pb-run-status">{String(run.status).toUpperCase()}</span>
          <span className="pb-run-id">{String(run.id).slice(0, 8)}</span>
          <span className="pb-run-ts">{String(run.created_at)}</span>
          {run.error != null && <span className="pb-run-error">{String(run.error)}</span>}
        </div>
      ))}
    </div>
  );
}
