// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Activity } from 'lucide-react';
import { OptimizerProposalPanel } from './OptimizerProposalPanel';
import KnowledgeGraphExplorer from './KnowledgeGraphExplorer';
import WorkflowLessonsViewer from './WorkflowLessonsViewer';
import ContextBusViewer from './ContextBusViewer';
import AgentContractsPanel from './AgentContractsPanel';
import WorkLedgerPanel from './WorkLedgerPanel';
import ExecutionDebtPanel from './ExecutionDebtPanel';
import IntentClarityPanel from './IntentClarityPanel';
import ExecutionDNAPanel from './ExecutionDNAPanel';
import ShadowSwarmPanel from './ShadowSwarmPanel';
import TopologyMapPanel from './TopologyMapPanel';
import AlignmentMirrorPanel from './AlignmentMirrorPanel';
import TemporalContextPanel from './TemporalContextPanel';
import SignedContractsPanel from './SignedContractsPanel';
import CognitiveLoadPanel from './CognitiveLoadPanel';
import PatchCapsulePanel from './PatchCapsulePanel';
import ConvergencePanel from './ConvergencePanel';
import PromptCachePanel from './PromptCachePanel';
import SubQueryCachePanel from './SubQueryCachePanel';
import MicroCachePanel from './MicroCachePanel';
import TokenEfficiencyPanel from './TokenEfficiencyPanel';
import FailurePatternPanel from './FailurePatternPanel';
import PromptTemplateLearningPanel from './PromptTemplateLearningPanel';
import SwarmMergePanel from './SwarmMergePanel';
import ContextBudgetPanel from './ContextBudgetPanel';
import ContextDistillationPanel from './ContextDistillationPanel';
import LocalModelHotCachePanel from './LocalModelHotCachePanel';
import QuantAdvisorPanel from './QuantAdvisorPanel';
import SkillSpecializationPanel from './SkillSpecializationPanel';
import IntentDecomposerPanel from './IntentDecomposerPanel';
import AdaptiveReplannerPanel from './AdaptiveReplannerPanel';
import SpeculativeExecutionPanel from './SpeculativeExecutionPanel';
import './ExecutionIntelligenceWorkspace.css';
import { useTranslation } from '../i18n';

// ─── Types ────────────────────────────────────────────────────────────────────

interface RunSummary {
  run_id: string;
  skill_id: string;
  status: string;
  execution_profile: string;
  created_at: string;
  updated_at: string | null;
  cost_cents_actual: number | null;
}

interface FieldDiff {
  field: string;
  value_a: string | null;
  value_b: string | null;
  changed: boolean;
}

interface StepDiff {
  step_id: string;
  only_in: string;
  status_a: string | null;
  status_b: string | null;
  status_changed: boolean;
}

interface RunDiff {
  run_id_a: string;
  run_id_b: string;
  header_diffs: FieldDiff[];
  step_diffs: StepDiff[];
  identical: boolean;
}

interface SimulationResult {
  simulation_id: string;
  est_cost_cents: number;
  est_vram_mb: number;
  est_duration_secs: number;
  policy_violations: string[];
  approved: boolean;
  notes: string;
}

interface ProvenanceNode {
  id: string;
  run_id: string;
  parent_id: string | null;
  node_type: string;
  label: string;
  model_id: string | null;
  model_name: string | null;
  input_hash: string | null;
  output_hash: string | null;
  created_at: string;
}

interface ConfidenceScore {
  id: string;
  run_id: string;
  validation_pass_rate: number;
  quality_gate_score: number;
  model_agreement: number;
  retry_penalty: number;
  policy_violations: number;
  final_score: number;
  computation_hash: string;
  created_at: string;
}

type Tab = 'diff' | 'simulate' | 'provenance' | 'confidence' | 'optimizer' | 'prewarm' | 'graph' | 'lessons' | 'contextbus' | 'contracts' | 'ledger' | 'debt' | 'clarity' | 'dna' | 'shadow' | 'topology' | 'mirror' | 'temporal' | 'signed' | 'cogload' | 'capsule' | 'convergence' | 'promptcache' | 'subquerycache' | 'microcache' | 'tokenefficiency' | 'failurepatterns' | 'prompttemplates' | 'swarmmerge' | 'contextbudget' | 'distillation' | 'quantadvisor' | 'skillspec' | 'decomposer' | 'replanner' | 'speculative';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function scoreColor(score: number): string {
  if (score >= 80) return '#4ade80';
  if (score >= 55) return '#fbbf24';
  return '#f87171';
}

function fmtDate(iso: string): string {
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

function shortId(id: string): string {
  return id.slice(0, 8) + '…';
}

// ─── Sub-panel: Diff ──────────────────────────────────────────────────────────

function DiffPanel() {
  const { t } = useTranslation();
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runA, setRunA] = useState('');
  const [runB, setRunB] = useState('');
  const [diff, setDiff] = useState<RunDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    invoke<RunSummary[]>('list_workflow_runs', { limit: 50 })
      .then(setRuns)
      .catch(() => {});
  }, []);

  async function handleDiff() {
    if (!runA || !runB) { setErr('Select two runs.'); return; }
    if (runA === runB) { setErr('Select two different runs.'); return; }
    setLoading(true); setErr('');
    try {
      const d = await invoke<RunDiff>('diff_workflow_runs', { runIdA: runA, runIdB: runB });
      setDiff(d);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  return (
    <div>
      <div className="exec-panel">
        <h3>{t('exint.compare_runs', 'Compare Runs')}</h3>
        <div className="exec-form-row">
          <select className="exec-input" value={runA} onChange={e => setRunA(e.target.value)}>
            <option value="">{t('exint.run_a_placeholder', 'Run A…')}</option>
            {runs.map(r => (
              <option key={r.run_id} value={r.run_id}>
                {shortId(r.run_id)} — {r.skill_id} ({r.status})
              </option>
            ))}
          </select>
          <select className="exec-input" value={runB} onChange={e => setRunB(e.target.value)}>
            <option value="">{t('exint.run_b_placeholder', 'Run B…')}</option>
            {runs.map(r => (
              <option key={r.run_id} value={r.run_id}>
                {shortId(r.run_id)} — {r.skill_id} ({r.status})
              </option>
            ))}
          </select>
          <button className="exec-btn" onClick={handleDiff} disabled={loading}>
            {loading ? t('exint.diffing', 'Diffing…') : t('exint.diff_btn', 'Diff →')}
          </button>
        </div>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', margin: '6px 0 0' }}>{err}</p>}
      </div>

      {diff && (
        <div className="exec-panel">
          <h3>
            {t('exint.result', 'Result')}&nbsp;
            {diff.identical
              ? <span className="badge badge--green">{t('exint.identical', 'Identical')}</span>
              : <span className="badge badge--yellow">{t('exint.differences_found', 'Differences found')}</span>}
          </h3>

          <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 10 }}>
            {shortId(diff.run_id_a)} vs {shortId(diff.run_id_b)}
          </p>

          <h3 style={{ fontSize: '0.78rem' }}>{t('exint.header', 'Header')}</h3>
          <table className="exec-table" style={{ marginBottom: 16 }}>
            <thead><tr><th>{t('exint.field', 'Field')}</th><th>{t('exint.run_a', 'Run A')}</th><th>{t('exint.run_b', 'Run B')}</th></tr></thead>
            <tbody>
              {diff.header_diffs.map(d => (
                <tr key={d.field} className={d.changed ? 'diff-changed' : 'diff-same'}>
                  <td>{d.field}</td>
                  <td className="diff-val">{d.value_a ?? '—'}</td>
                  <td className="diff-val">{d.value_b ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {diff.step_diffs.length > 0 && (
            <>
              <h3 style={{ fontSize: '0.78rem' }}>{t('exint.steps', 'Steps')}</h3>
              <table className="exec-table">
                <thead><tr><th>{t('exint.step', 'Step')}</th><th>{t('exint.present_in', 'Present in')}</th><th>{t('exint.status_a', 'Status A')}</th><th>{t('exint.status_b', 'Status B')}</th></tr></thead>
                <tbody>
                  {diff.step_diffs.map(s => (
                    <tr key={s.step_id}>
                      <td style={{ fontFamily: 'monospace', fontSize: '0.72rem' }}>{s.step_id}</td>
                      <td>
                        {s.only_in === 'both'
                          ? <span className="diff-both">{t('exint.both', 'Both')}</span>
                          : s.only_in === 'a'
                            ? <span className="diff-only-a">{t('exint.a_only', 'A only')}</span>
                            : <span className="diff-only-b">{t('exint.b_only', 'B only')}</span>}
                      </td>
                      <td>{s.status_a ?? '—'}</td>
                      <td>{s.status_b ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Sub-panel: Simulate ──────────────────────────────────────────────────────

function SimulatePanel() {
  const { t } = useTranslation();
  const [goal, setGoal] = useState('');
  const [modelIds, setModelIds] = useState('');
  const [branchCount, setBranchCount] = useState('1');
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  async function handleSimulate() {
    const ids = modelIds.split(',').map(s => s.trim()).filter(Boolean);
    if (!goal) { setErr('Goal is required.'); return; }
    setLoading(true); setErr('');
    try {
      const r = await invoke<SimulationResult>('simulate_execution', {
        workflowId: 'manual',
        goal,
        modelIds: ids,
        branchCount: parseInt(branchCount, 10) || 1,
      });
      setResult(r);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  return (
    <div>
      <div className="exec-panel">
        <h3>{t('exint.dry_run_simulation', 'Dry-Run Simulation')} <span style={{ fontSize: 11, fontWeight: 400, color: '#f59e0b' }}>— heuristic estimates, not measured values</span></h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 12 }}>
          {t('exint.simulate_desc', 'Estimates cost, VRAM, and policy before dispatching — no model calls are made. All values are heuristic projections, not measured results.')}
        </p>
        <div className="exec-form-row">
          <input
            className="exec-input"
            placeholder={t('exint.goal_placeholder', 'Goal description')}
            value={goal}
            onChange={e => setGoal(e.target.value)}
          />
        </div>
        <div className="exec-form-row">
          <input
            className="exec-input"
            placeholder={t('exint.model_ids_placeholder', 'Model IDs (comma-separated, e.g. anthropic/claude-opus-4)')}
            value={modelIds}
            onChange={e => setModelIds(e.target.value)}
          />
          <input
            className="exec-input"
            style={{ maxWidth: 100 }}
            type="number"
            min={1}
            max={20}
            placeholder={t('exint.branches_placeholder', 'Branches')}
            value={branchCount}
            onChange={e => setBranchCount(e.target.value)}
          />
          <button className="exec-btn" onClick={handleSimulate} disabled={loading}>
            {loading ? t('exint.simulating', 'Simulating…') : t('exint.simulate_btn', 'Simulate →')}
          </button>
        </div>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', margin: '6px 0 0' }}>{err}</p>}
      </div>

      {result && (
        <div className="exec-panel">
          <h3>
            {t('exint.simulation_result', 'Simulation Result')} <span style={{ fontSize: 11, fontWeight: 400, color: '#94a3b8' }}>heuristic estimate</span>&nbsp;
            {result.approved
              ? <span className="badge badge--green">{t('exint.approved', 'Approved')}</span>
              : <span className="badge badge--red">{t('exint.blocked', 'Blocked')}</span>}
          </h3>
          <div className="sim-grid">
            <div className="sim-card">
              <div className="sim-card__label">{t('exint.est_cost', 'Est. Cost')}</div>
              <div className="sim-card__value">{result.est_cost_cents.toFixed(3)}¢</div>
            </div>
            <div className="sim-card">
              <div className="sim-card__label">{t('exint.vram_local', 'VRAM (local)')}</div>
              <div className="sim-card__value">{result.est_vram_mb > 0 ? `${(result.est_vram_mb / 1024).toFixed(1)} GB` : '—'}</div>
            </div>
            <div className="sim-card">
              <div className="sim-card__label">{t('exint.est_duration', 'Est. Duration')}</div>
              <div className="sim-card__value">{result.est_duration_secs}s</div>
            </div>
          </div>

          {result.policy_violations.length > 0 && (
            <>
              <h3 style={{ fontSize: '0.78rem' }}>{t('exint.policy_violations', 'Policy Violations')}</h3>
              <ul className="sim-violations">
                {result.policy_violations.map((v, i) => <li key={i}>{v}</li>)}
              </ul>
            </>
          )}

          <p style={{ fontSize: '0.8rem', color: '#94a3b8', marginTop: 8 }}>{result.notes}</p>
          <p style={{ fontSize: '0.7rem', color: '#f59e0b', marginTop: 4 }}>
            ⚠ These are heuristic projections based on model catalog data and hardware profiles, not measured execution results.
          </p>
          <p style={{ fontSize: '0.7rem', color: '#475569', marginTop: 2 }}>
            Simulation ID: <code style={{ fontFamily: 'monospace' }}>{result.simulation_id}</code>
          </p>
        </div>
      )}
    </div>
  );
}

// ─── Sub-panel: Provenance ────────────────────────────────────────────────────

function ProvenancePanel() {
  const { t } = useTranslation();
  const [runId, setRunId] = useState('');
  const [nodes, setNodes] = useState<ProvenanceNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  // Manual record form
  const [recLabel, setRecLabel] = useState('');
  const [recType, setRecType] = useState('step');
  const [recModel, setRecModel] = useState('');
  const [recRun, setRecRun] = useState('');

  async function handleFetch() {
    if (!runId) { setErr('Enter a run ID.'); return; }
    setLoading(true); setErr('');
    try {
      const n = await invoke<ProvenanceNode[]>('get_provenance_tree', { runId });
      setNodes(n);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  async function handleRecord() {
    if (!recLabel || !recRun) { setErr('Run ID and label are required.'); return; }
    setLoading(true); setErr('');
    try {
      await invoke<string>('record_provenance_node', {
        runId: recRun,
        parentId: null,
        nodeType: recType,
        label: recLabel,
        modelId: recModel || null,
        modelName: recModel || null,
        inputHash: null,
        outputHash: null,
      });
      if (runId === recRun) await handleFetch();
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  const rootNodes = nodes.filter(n => !n.parent_id);
  const childMap: Record<string, ProvenanceNode[]> = {};
  nodes.forEach(n => {
    if (n.parent_id) {
      childMap[n.parent_id] = [...(childMap[n.parent_id] || []), n];
    }
  });

  function renderNode(n: ProvenanceNode, depth = 0): React.ReactNode {
    return (
      <div key={n.id}>
        <div className="prov-node" style={{ marginLeft: depth * 20 }}>
          {depth > 0 && <div className="prov-node__indent" />}
          <span className="prov-node__type">{n.node_type}</span>
          <span className="prov-node__label">{n.label}</span>
          {n.model_name && <span className="prov-node__model">[{n.model_name}]</span>}
          {n.output_hash && (
            <span className="prov-node__hash" title="output hash">
              #{n.output_hash.slice(0, 12)}
            </span>
          )}
        </div>
        {(childMap[n.id] || []).map(c => renderNode(c, depth + 1))}
      </div>
    );
  }

  return (
    <div>
      <div className="exec-panel">
        <h3>{t('exint.query_provenance', 'Query Provenance Tree')}</h3>
        <div className="exec-form-row">
          <input
            className="exec-input"
            placeholder={t('exint.run_id_placeholder', 'Run ID')}
            value={runId}
            onChange={e => setRunId(e.target.value)}
          />
          <button className="exec-btn" onClick={handleFetch} disabled={loading}>
            {loading ? t('exint.loading', 'Loading…') : t('exint.fetch_tree_btn', 'Fetch Tree →')}
          </button>
        </div>

        <h3 style={{ marginTop: 16 }}>{t('exint.record_node', 'Add Manual Annotation')} <span style={{ fontSize: 11, fontWeight: 400, color: '#f59e0b' }}>— manual annotation, not automatic execution evidence</span></h3>
        <div className="exec-form-row">
          <input className="exec-input" placeholder={t('exint.run_id_placeholder', 'Run ID')} value={recRun} onChange={e => setRecRun(e.target.value)} />
          <select className="exec-input" style={{ maxWidth: 120 }} value={recType} onChange={e => setRecType(e.target.value)}>
            <option value="input">input</option>
            <option value="step">step</option>
            <option value="branch">branch</option>
            <option value="merge">merge</option>
            <option value="output">output</option>
          </select>
          <input className="exec-input" placeholder={t('exint.label_placeholder', 'Label')} value={recLabel} onChange={e => setRecLabel(e.target.value)} />
          <input className="exec-input" placeholder={t('exint.model_id_optional_placeholder', 'Model ID (optional)')} value={recModel} onChange={e => setRecModel(e.target.value)} />
          <button className="exec-btn exec-btn--outline exec-btn--sm" onClick={handleRecord} disabled={loading}>
            {t('exint.record_btn', '+ Record')}
          </button>
        </div>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', margin: '6px 0 0' }}>{err}</p>}
      </div>

      {nodes.length > 0 && (
        <div className="exec-panel">
          <h3>{t('exint.tree_nodes', 'Tree')} ({nodes.length} {t('exint.nodes', 'nodes')})</h3>
          <div className="prov-tree">
            {rootNodes.map(n => renderNode(n))}
            {/* orphaned nodes (parent not in same run) */}
            {nodes
              .filter(n => n.parent_id && !nodes.find(p => p.id === n.parent_id))
              .map(n => renderNode(n))}
          </div>
        </div>
      )}

      {nodes.length === 0 && runId && !loading && (
        <div className="exec-empty">{t('exint.no_provenance_nodes', 'No provenance nodes found for this run.')}</div>
      )}
    </div>
  );
}

// ─── Sub-panel: Confidence ────────────────────────────────────────────────────

function ConfidencePanel() {
  const { t } = useTranslation();
  const [runId, setRunId] = useState('');
  const [vpr, setVpr] = useState('1.0');
  const [qgs, setQgs] = useState('1.0');
  const [ma, setMa] = useState('1.0');
  const [retries, setRetries] = useState('0');
  const [pv, setPv] = useState('0');
  const [score, setScore] = useState<ConfidenceScore | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  async function handleCompute() {
    if (!runId) { setErr('Run ID is required.'); return; }
    setLoading(true); setErr('');
    try {
      const s = await invoke<ConfidenceScore>('compute_confidence_score', {
        runId,
        validationPassRate: parseFloat(vpr) || 0,
        qualityGateScore: parseFloat(qgs) || 0,
        modelAgreement: parseFloat(ma) || 0,
        retryCount: parseInt(retries, 10) || 0,
        policyViolations: parseInt(pv, 10) || 0,
      });
      setScore(s);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  async function handleFetch() {
    if (!runId) { setErr('Run ID is required.'); return; }
    setLoading(true); setErr('');
    try {
      const s = await invoke<ConfidenceScore | null>('get_confidence_score', { runId });
      if (s) setScore(s);
      else setErr('No confidence score found for this run.');
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }

  const pct = score ? Math.min(100, Math.max(0, score.final_score)) : 0;
  const col = scoreColor(pct);

  return (
    <div>
      <div className="exec-panel">
        <h3>{t('exint.compute_confidence', 'Compute Confidence Score')}</h3>
        <p style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: 12 }}>
          {t('exint.confidence_desc', 'Deterministic — derived from execution evidence only, never model-generated. SHA-256 computation hash makes the result reproducible and auditable.')}
        </p>

        <div className="exec-form-row">
          <input className="exec-input" placeholder={t('exint.run_id_placeholder', 'Run ID')} value={runId} onChange={e => setRunId(e.target.value)} />
        </div>
        <div className="exec-form-row" style={{ flexWrap: 'wrap' }}>
          {[
            ['Validation Pass Rate (0–1)', vpr, setVpr],
            ['Quality Gate Score (0–1)', qgs, setQgs],
            ['Model Agreement (0–1)', ma, setMa],
            ['Retry Count', retries, setRetries],
            ['Policy Violations', pv, setPv],
          ].map(([label, val, setter]) => (
            <div key={label as string} style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 160 }}>
              <label style={{ fontSize: '0.72rem', color: '#64748b' }}>{label as string}</label>
              <input
                className="exec-input"
                type="number"
                step="0.01"
                min="0"
                max="1"
                value={val as string}
                onChange={e => (setter as (v: string) => void)(e.target.value)}
              />
            </div>
          ))}
        </div>
        <div className="exec-form-row" style={{ marginTop: 10 }}>
          <button className="exec-btn" onClick={handleCompute} disabled={loading}>
            {loading ? t('exint.computing', 'Computing…') : t('exint.compute_btn', 'Compute →')}
          </button>
          <button className="exec-btn exec-btn--outline" onClick={handleFetch} disabled={loading}>
            {t('exint.fetch_existing', 'Fetch Existing')}
          </button>
        </div>
        {err && <p style={{ color: '#f87171', fontSize: '0.8rem', margin: '6px 0 0' }}>{err}</p>}
      </div>

      {score && (
        <div className="exec-panel">
          <h3>{t('exint.confidence_score', 'Confidence Score')}</h3>
          <div className="conf-gauge-wrap">
            <div className="conf-gauge">
              <div className="conf-gauge__fill" style={{ width: `${pct}%`, background: col }} />
            </div>
            <span className="conf-score-num" style={{ color: col }}>{pct.toFixed(1)}</span>
          </div>

          <table className="exec-table" style={{ marginBottom: 10 }}>
            <thead>
              <tr><th>Factor</th><th>Value</th><th>Weight</th></tr>
            </thead>
            <tbody>
              <tr><td>{t('exint.validation_pass_rate', 'Validation Pass Rate')}</td><td>{(score.validation_pass_rate * 100).toFixed(1)}%</td><td>35%</td></tr>
              <tr><td>{t('exint.quality_gate_score', 'Quality Gate Score')}</td><td>{(score.quality_gate_score * 100).toFixed(1)}%</td><td>30%</td></tr>
              <tr><td>{t('exint.model_agreement', 'Model Agreement')}</td><td>{(score.model_agreement * 100).toFixed(1)}%</td><td>20%</td></tr>
              <tr><td>{t('exint.retry_health', 'Retry Health')}</td><td>{((1 - score.retry_penalty) * 100).toFixed(1)}%</td><td>10%</td></tr>
              <tr><td>{t('exint.policy_health', 'Policy Health')}</td><td>{score.policy_violations === 0 ? '100%' : `${(100 - score.policy_violations * 33).toFixed(0)}%`}</td><td>5%</td></tr>
            </tbody>
          </table>

          <div className="conf-hash">
            SHA-256: {score.computation_hash}
          </div>
          <p style={{ fontSize: '0.7rem', color: '#475569', marginTop: 6 }}>
            Recorded: {fmtDate(score.created_at)}
          </p>
        </div>
      )}
    </div>
  );
}

// ─── Root ─────────────────────────────────────────────────────────────────────

export default function ExecutionIntelligenceWorkspace() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('diff');

  const TABS: { id: Tab; label: string }[] = [
    { id: 'diff',       label: t('exint.tab_diff', '24A — Diff') },
    { id: 'simulate',   label: t('exint.tab_simulate', '24B — Simulate') },
    { id: 'provenance', label: t('exint.tab_provenance', '24C — Provenance') },
    { id: 'confidence', label: t('exint.tab_confidence', '24D — Confidence') },
    { id: 'optimizer',  label: t('exint.tab_optimizer', 'Optimizer') },
    { id: 'prewarm',    label: t('exint.tab_prewarm', 'Prewarming') },
    { id: 'graph',      label: t('exint.tab_graph', 'Knowledge Graph') },
    { id: 'lessons',    label: t('exint.tab_lessons', 'Workflow Lessons') },
    { id: 'contextbus', label: t('exint.tab_contextbus', 'Context Bus') },
    { id: 'contracts',  label: t('exint.tab_contracts', 'Agent Contracts') },
    { id: 'ledger',     label: t('exint.tab_ledger', '💰 Work Ledger') },
    { id: 'debt',       label: t('exint.tab_debt', '⚠ Exec Debt') },
    { id: 'clarity',     label: t('exint.tab_clarity', '🔍 Clarity') },
    { id: 'dna',         label: '🧬 Exec DNA' },
    { id: 'shadow',      label: '👁 Shadow Swarm' },
    { id: 'topology',    label: '🗺 Topology' },
    { id: 'mirror',      label: '🪞 Align Mirror' },
    { id: 'temporal',    label: '⏱ Temporal' },
    { id: 'signed',      label: '📜 Contracts' },
    { id: 'cogload',     label: '🧠 Cog Load' },
    { id: 'capsule',     label: '🩹 Patch Capsule' },
    { id: 'convergence', label: '🔬 Convergence' },
    { id: 'promptcache', label: '⚡ Cache' },
    { id: 'subquerycache', label: '🔁 Dedup' },
    { id: 'microcache', label: '💾 Micro-Cache' },
    { id: 'tokenefficiency', label: '📊 Efficiency' },
    { id: 'failurepatterns', label: '🧠 Failure Memory' },
    { id: 'prompttemplates', label: '📝 Prompt Templates' },
    { id: 'swarmmerge',     label: '⚡ Swarm Merge' },
    { id: 'contextbudget',  label: '📐 Context Budget' },
    { id: 'distillation',   label: '🗜️ Distillation' },
    { id: 'quantadvisor',   label: '⚖️ Quant Advisor' },
    { id: 'skillspec',      label: '🎯 Skill Spec' },
    { id: 'decomposer',     label: '⚡ Decomposer' },
    { id: 'replanner',      label: '🔄 Replanner' },
    { id: 'speculative',    label: '⚡ Speculative' },
  ];

  return (
    <div className="exec-intel">
      <div className="exec-intel__header">
        <Activity className="exec-intel__icon" />
        <h2>{t('exint.title', 'Execution Intelligence')}</h2>
        <span style={{ fontSize: '0.75rem', color: '#475569', marginLeft: 'auto' }}>{t('exint.phase', 'Phase 24')}</span>
      </div>

      <div className="exec-intel__tabs">
        {TABS.map(item => (
          <button
            key={item.id}
            className={`exec-intel__tab${tab === item.id ? ' exec-intel__tab--active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="exec-intel__body">
        {tab === 'diff'       && <DiffPanel />}
        {tab === 'simulate'   && <SimulatePanel />}
        {tab === 'provenance' && <ProvenancePanel />}
        {tab === 'confidence' && <ConfidencePanel />}
        {tab === 'optimizer'  && <OptimizerProposalPanel />}
        {tab === 'prewarm'    && <LocalModelHotCachePanel />}
        {tab === 'graph'      && <KnowledgeGraphExplorer />}
        {tab === 'lessons'    && <WorkflowLessonsViewer />}
        {tab === 'contextbus' && <ContextBusViewer />}
        {tab === 'contracts'  && <AgentContractsPanel />}
        {tab === 'ledger'     && <WorkLedgerPanel />}
        {tab === 'debt'       && <ExecutionDebtPanel />}
        {tab === 'clarity'     && <IntentClarityPanel />}
        {tab === 'dna'         && <ExecutionDNAPanel />}
        {tab === 'shadow'      && <ShadowSwarmPanel />}
        {tab === 'topology'    && <TopologyMapPanel />}
        {tab === 'mirror'      && <AlignmentMirrorPanel />}
        {tab === 'temporal'    && <TemporalContextPanel />}
        {tab === 'signed'      && <SignedContractsPanel />}
        {tab === 'cogload'     && <CognitiveLoadPanel />}
        {tab === 'capsule'     && <PatchCapsulePanel />}
        {tab === 'convergence' && <ConvergencePanel />}
        {tab === 'promptcache' && <PromptCachePanel />}
        {tab === 'subquerycache' && <SubQueryCachePanel />}
        {tab === 'microcache' && <MicroCachePanel />}
        {tab === 'tokenefficiency' && <TokenEfficiencyPanel />}
        {tab === 'failurepatterns' && <FailurePatternPanel />}
        {tab === 'prompttemplates' && <PromptTemplateLearningPanel />}
        {tab === 'swarmmerge'     && <SwarmMergePanel />}
        {tab === 'contextbudget'  && <ContextBudgetPanel />}
        {tab === 'distillation'   && <ContextDistillationPanel />}
        {tab === 'quantadvisor'   && <QuantAdvisorPanel />}
        {tab === 'skillspec'      && <SkillSpecializationPanel />}
        {tab === 'decomposer'     && <IntentDecomposerPanel />}
        {tab === 'replanner'      && <AdaptiveReplannerPanel />}
        {tab === 'speculative'    && <SpeculativeExecutionPanel />}
      </div>
    </div>
  );
}

