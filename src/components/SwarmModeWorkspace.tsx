// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { buildAgentSpatialContext } from '../lib/uiMap';
import { type ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import ModelSelect from './ModelSelect';
import './SwarmModeWorkspace.css';
import { useTranslation } from '../i18n';
import EasySwarmLocalButton from './EasySwarmLocalButton';
import FullSwarmButton from './FullSwarmButton';
import { SwarmTemplateSelector, type SwarmTemplate } from './SwarmTemplateSelector';

interface PeerModelAdvertisement {
  model_id: string;
  display_name: string;
  model_name: string;
  provider_type: string;
  vram_required_mb: number;
  vram_available_mb: number;
  vram_estimate_basis: string;
  vram_available_basis: string;
  compatibility_status: string;
}

interface SwarmBranch {
  id: string; role: string; task: string;
  model_id?: string; model_name?: string;
}

interface SwarmPlan { goal: string; branches: SwarmBranch[]; }

interface BranchState {
  id: string; role: string; task: string;
  model_id: string; model_name: string;
  status: 'pending' | 'running' | 'complete' | 'failed';
  output: string; latency_ms: number | null;
}

interface SwarmRunSummary {
  id: string; goal: string; status: string;
  branch_count: number; conductor_model_id: string | null;
  quality_score: number | null; created_at: string;
}

interface SwarmRunDetail {
  id: string; goal: string; status: string;
  merged_output: string | null; quality_score: number | null;
  created_at: string;
  branches: Array<{
    id: string; role: string; task: string;
    model_id: string | null; model_name: string | null;
    assignment_mode: string; status: string;
    output: string | null; latency_ms: number | null;
  }>;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const ROLE_COLORS: Record<string, string> = {
  researcher: '#06b6d4', architect: '#3b82f6', generator: '#8b5cf6',
  analyst: '#f59e0b', polisher: '#22c55e', conductor: '#ec4899',
  verifier: '#f87171', custom: '#94a3b8',
};

const SWARM_IDENTITY_BOUNDARY = `
Identity boundary: you are a model participant or role running inside More AI by Trier OS, not More AI itself. If asked to introduce yourself, identify as your assigned model, provider, branch, or swarm role. It is correct to say you run inside More AI; do not claim "I am More AI."`;

const PLANNER_SYSTEM_PROMPT_BASE = `You are a Swarm Execution Planner for More AI by Trier OS.${SWARM_IDENTITY_BOUNDARY}

Decompose the user's goal into parallel subtasks for specialized AI agents. Each agent works INDEPENDENTLY on its branch — branches do not depend on each other during execution. A Conductor agent merges all outputs afterward.

Available roles: researcher, architect, generator, analyst, polisher, custom

Rules:
- 2 to 20 branches (scale to the complexity of the goal)
- Each branch task must be self-contained and independently executable
- Assign each branch a concise, specific task description
- For large goals, use more branches with narrower scope per branch

IMPORTANT: Respond with ONLY a valid JSON object, no explanation or markdown:
{
  "goal": "concise restatement of the goal",
  "branches": [
    {"id": "b1", "role": "researcher", "task": "specific task description"},
    {"id": "b2", "role": "generator",  "task": "specific task description"}
  ]
}`;

const CONDUCTOR_SYSTEM_PROMPT_BASE = `You are the Conductor agent inside More AI by Trier OS Swarm Mode.${SWARM_IDENTITY_BOUNDARY}

You have received the outputs of multiple parallel AI agents that each worked on a different aspect of the same goal.

Your job:
1. Read all branch outputs carefully
2. Synthesize them into a single coherent, complete result
3. Resolve any contradictions between branches (note your choice)
4. Preserve attribution by referencing which branch contributed which part when relevant
5. Produce a polished, comprehensive final output

Context Trust Rules:
- If a branch operated in UTILITY mode, treat its output as highly scoped and do not trust it for broad historical context.
- Prioritize claims from FULL mode branches when synthesizing facts.

Output ONLY the merged result — no preamble, no meta-commentary about what you're doing.`;

const VERIFIER_SYSTEM_PROMPT_BASE = `You are the Verifier agent inside More AI by Trier OS Swarm Mode.${SWARM_IDENTITY_BOUNDARY}

Review the merged output against the original goal.

Score the output from 0–100 based on:
- Completeness: does it fully address the goal?
- Accuracy: is the content correct and consistent?
- Quality: is it well-structured and polished?

Output a JSON object:
{"score": <0-100>, "passed": <true/false>, "notes": "brief assessment"}`;

// Spatial context appended at call-time (not module init) to avoid Vite HMR dynamic-import race
function swarmSpatial(role: string) {
  return buildAgentSpatialContext(role, `running ${role} stage inside Swarm Mode of More AI by Trier OS`);
}

// ── Streaming helper ──────────────────────────────────────────────────────────

async function runModelStreaming(
  sessionId: string,
  modelId: string,
  prompt: string,
  systemPrompt: string,
  onChunk?: (chunk: string) => void,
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
      onChunk?.(e.payload.chunk);
    });
    const pDone = listen(`stream:done:${sessionId}:${modelId}`, () => {
      Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
      resolve(output);
    });
    const pErr = listen(`stream:error:${sessionId}:${modelId}`, () => {
      Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
      reject(new Error(`Model error: ${modelId}`));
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
    }).catch(e => {
      Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
      reject(e);
    });
  });
}

// ── Peer model streaming (P2P inference routed over DataChannel) ──────────────

async function runPeerModelStreaming(
  sessionId: string,
  modelId: string,
  prompt: string,
  onChunk?: (chunk: string) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    const pChunk = listen<string>('p2p:peer_inference_chunk', e => {
      try {
        const msg = JSON.parse(e.payload);
        if (msg.session_id !== sessionId) return;
        const tok = msg.chunk ?? '';
        output += tok;
        onChunk?.(tok);
      } catch {}
    });
    const pDone = listen<string>('p2p:peer_inference_done', e => {
      try {
        const msg = JSON.parse(e.payload);
        if (msg.session_id !== sessionId) return;
      } catch { return; }
      Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
      resolve(output);
    });
    const pErr = listen<string>('p2p:peer_inference_error', e => {
      try {
        const msg = JSON.parse(e.payload);
        if (msg.session_id !== sessionId) return;
        Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
        reject(new Error(msg.error ?? 'Peer inference error'));
      } catch {}
    });
    invoke('invoke_peer_inference', { sessionId, modelId, prompt }).catch(err => {
      Promise.all([pChunk, pDone, pErr]).then(fns => fns.forEach(f => f()));
      reject(err);
    });
  });
}

// ── Main Component ────────────────────────────────────────────────────────────

type SwarmTab = 'plan' | 'execute' | 'result' | 'history';

export default function SwarmModeWorkspace() {
  const { t } = useTranslation();
  const [models, setModels]   = useState<ModelRecord[]>([]);
  const [runs, setRuns]       = useState<SwarmRunSummary[]>([]);
  const [activeTab, setActiveTab] = useState<SwarmTab>('plan');
  const [trustLabels, setTrustLabels] = useState<Record<string, string>>({});

  // Planning phase
  const [goal, setGoal]         = useState('');
  const [plannerModelId, setPlannerModelId] = useState('');
  const [plan, setPlan]         = useState<SwarmPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  // Branch model overrides (branchId → modelId)
  const [branchModels, setBranchModels] = useState<Record<string, string>>({});
  const [conductorModelId, setConductorModelId] = useState('');
  const [verifierModelId, setVerifierModelId]   = useState('');

  // Execution phase
  const [runId, setRunId]       = useState<string | null>(null);
  const [branches, setBranches] = useState<BranchState[]>([]);
  const [phase, setPhase]       = useState<'idle' | 'dispatching' | 'conducting' | 'verifying' | 'done'>('idle');
  const [conductorOutput, setConductorOutput] = useState('');
  const [verifierOutput, setVerifierOutput]   = useState('');
  const [qualityScore, setQualityScore]       = useState<number | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const abortRef = useRef(false);

  // History
  const [selectedRun, setSelectedRun] = useState<SwarmRunDetail | null>(null);

  // Adaptive Swarm Optimization config (Task 17)
  const [convergenceThreshold, setConvergenceThreshold] = useState(0.85);
  const [confidenceRerouteThreshold, setConfidenceRerouteThreshold] = useState(0.5);
  const [maxBranches, setMaxBranches] = useState(10);
  const [autoOptimize, setAutoOptimize] = useState(true);

  const [peerModels, setPeerModels] = useState<PeerModelAdvertisement[]>([]);

  // Merge peer model advertisements into the model list as synthetic selectable entries
  const allModels: ModelRecord[] = [
    ...models,
    ...peerModels.map(pm => ({
      id: `p2p::${pm.model_id}`,
      display_name: `[Peer] ${pm.display_name}`,
      model_name: pm.model_name,
      provider_type: pm.provider_type as ModelRecord['provider_type'],
      source_class: 'p2p_friend_share' as ModelRecord['source_class'],
      selection_status: 'selectable',
      endpoint_url: '',
      api_key_ref: '',
      key_hint: '',
      enabled: true,
      supports_streaming: true,
      cert_fingerprint: null,
      health_status: null,
      last_seen_at: null,
      last_latency_ms: null,
      cost_tier: 'free',
      shareable: false,
      max_context_tokens: null,
      supports_vision: false,
      pricing_url: null,
      input_cost_per_mtok: null,
      output_cost_per_mtok: null,
      created_at: '',
      updated_at: '',
      last_verified_at: null,
      effective_context_tokens: null,
      context_safety_margin_pct: null,
      role_badges: [],
    } satisfies ModelRecord)),
  ];

  const loadModels = useCallback(async () => {
    try {
      setModels(filterSelectableModels(await invoke<ModelRecord[]>('list_models')));
      setTrustLabels(await invoke<Record<string, string>>('get_all_trust_labels').catch(() => ({})));
    } catch {}
  }, []);

  const loadRuns = useCallback(async () => {
    try { setRuns(await invoke<SwarmRunSummary[]>('list_swarm_runs')); } catch {}
  }, []);

  useEffect(() => { loadModels(); loadRuns(); }, [loadModels, loadRuns]);

  // Pre-warm Ollama models assigned to branches so they load during the planning
  // window rather than when the user clicks Run.
  const prevBranchModelsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    const prev = prevBranchModelsRef.current;
    Object.values(branchModels).forEach(modelId => {
      if (Object.values(prev).includes(modelId)) return;
      const model = models.find(m => m.id === modelId);
      if (!model) return;
      if (model.provider_type === 'ollama' || model.source_class === 'local_llm') {
        if (model.model_name) {
          invoke('prewarm_ollama_model', { modelName: model.model_name }).catch(() => {});
        }
      }
    });
    prevBranchModelsRef.current = branchModels;
  }, [branchModels, models]);

  useEffect(() => {
    const unlistenModels = listen('models:updated', loadModels);
    return () => {
      unlistenModels.then(fn => fn());
    };
  }, [loadModels]);

  // Listen for peer model advertisements and resource consent decisions
  useEffect(() => {
    const unlisteners = [
      listen<string>('p2p:peer_models_updated', e => {
        try { setPeerModels(JSON.parse(e.payload) as PeerModelAdvertisement[]); } catch {}
      }),
      listen<string>('p2p:resource_granted', e => {
        try {
          const msg = JSON.parse(e.payload) as { session_id: string };
          console.info('[P2P] Resource access granted for session', msg.session_id);
        } catch {}
      }),
      listen<string>('p2p:resource_denied', e => {
        try {
          const msg = JSON.parse(e.payload) as { session_id: string };
          console.warn('[P2P] Resource access denied for session', msg.session_id);
        } catch {}
      }),
    ];
    return () => { unlisteners.forEach(p => p.then(f => f())); };
  }, []);

  // Auto-pick first model as defaults
  useEffect(() => {
    if (models.length > 0) {
      if (!plannerModelId) setPlannerModelId(models[0].id);
      if (!conductorModelId) setConductorModelId(models[0].id);
      if (!verifierModelId) setVerifierModelId(models[0].id);
    }
  }, [models]);

  // ── Planning ────────────────────────────────────────────────────────────────

  const generatePlan = async () => {
    if (!goal.trim() || !plannerModelId) return;
    setPlanLoading(true); setPlanError(null); setPlan(null);
    const sessionId = `swarm-plan-${Date.now()}`;
    try {
      let targetBranchCount = maxBranches;
      if (autoOptimize) {
        try {
          const learned: any = await invoke('get_learned_params', { taskType: 'swarm_plan' });
          if (learned && learned.optimal_branch_count) {
            targetBranchCount = learned.optimal_branch_count;
          }
        } catch (e) { console.warn('Failed to fetch learned params', e); }
      }

      const promptOverride = PLANNER_SYSTEM_PROMPT_BASE.replace('2 to 20 branches', `exactly ${targetBranchCount} branches`) + swarmSpatial('Planner');
      const raw = await runModelStreaming(sessionId, plannerModelId, goal.trim(), promptOverride);
      // Extract JSON — model may wrap in backticks
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error('Planner did not return valid JSON');
      const parsed: SwarmPlan = JSON.parse(jsonMatch[0]);
      if (!parsed.branches || parsed.branches.length < 2) throw new Error('Plan must have at least 2 branches');
      setPlan(parsed);
    } catch (e: any) {
      setPlanError(String(e));
    } finally {
      setPlanLoading(false);
    }
  };

  const resolveModelForBranch = (branch: SwarmBranch): ModelRecord => {
    const override = branchModels[branch.id];
    if (override) return allModels.find(m => m.id === override) ?? allModels[0];
    return allModels[0];
  };

  // ── Execution ───────────────────────────────────────────────────────────────

  const startSwarm = async () => {
    if (!plan || models.length === 0) return;
    abortRef.current = false;
    setRunError(null); setConductorOutput(''); setVerifierOutput('');
    setQualityScore(null); setPhase('dispatching');

    const initialBranches: BranchState[] = plan.branches.map(b => {
      const m = resolveModelForBranch(b);
      return { id: b.id, role: b.role, task: b.task, model_id: m?.id ?? '', model_name: m?.display_name ?? '', status: 'pending', output: '', latency_ms: null };
    });
    setBranches(initialBranches);

    // Register run in DB
    const branchSpecs = initialBranches.map(b => ({
      id: b.id, role: b.role, task: b.task, model_id: b.model_id, model_name: b.model_name,
    }));
    let rid: string;
    try {
      rid = await invoke<string>('start_swarm_run', {
        goal: plan.goal, planJson: JSON.stringify(plan), branches: branchSpecs,
        conductorModelId: conductorModelId || null,
        verifierModelId: verifierModelId || null,
      });
    } catch (e: any) { setRunError(String(e)); setPhase('idle'); return; }
    setRunId(rid);
    setActiveTab('execute');

    // Dispatch all branches in parallel
    const branchPromises = initialBranches.map(async (branch) => {
      if (abortRef.current) return;
      setBranches(prev => prev.map(b => b.id === branch.id ? { ...b, status: 'running' } : b));
      const start = Date.now();
      const sessionId = `${rid}-${branch.id}`;
      try {
        const branchPrompt = `## Goal\n${plan.goal}\n\n## Your Task\n${branch.task}`;
        const branchSystem = `You are a ${branch.role} agent. Complete your assigned task. Output only your work product.`;
        const onChunk = (chunk: string) => {
          setBranches(prev => prev.map(b => b.id === branch.id ? { ...b, output: b.output + chunk } : b));
        };
        const output = branch.model_id.startsWith('p2p::')
          ? await runPeerModelStreaming(sessionId, branch.model_id.slice('p2p::'.length), branchPrompt + '\n\n' + branchSystem, onChunk)
          : await runModelStreaming(sessionId, branch.model_id, branchPrompt, branchSystem, onChunk);
        const lat = Date.now() - start;
        setBranches(prev => prev.map(b => b.id === branch.id ? { ...b, status: 'complete', output, latency_ms: lat } : b));
        await invoke('record_branch_output', { runId: rid, branchRole: branch.role, output, latencyMs: lat });
      } catch (e: any) {
        setBranches(prev => prev.map(b => b.id === branch.id ? { ...b, status: 'failed', output: String(e) } : b));
        await invoke('mark_branch_failed', { runId: rid, branchRole: branch.role, error: String(e) }).catch(() => {});
      }
    });

    await Promise.allSettled(branchPromises);
    if (abortRef.current) {
      try {
        await invoke('abort_swarm_run', { runId: rid });
      } catch (e) {
        console.error('abort_swarm_run failed:', e);
      }
      setPhase('idle'); return;
    }

    // Conductor step
    setPhase('conducting');
    const runDetail = await invoke<SwarmRunDetail>('get_swarm_run', { runId: rid }).catch(() => null);
    const currentBranches = runDetail?.branches ?? [];
    const conductorPrompt = plan.goal + '\n\n' +
      currentBranches.filter(b => b.status === 'complete' && b.output).map(b =>
        `## ${b.role.toUpperCase()} (${b.task})\n${b.output}`
      ).join('\n\n---\n\n');

    const conductorSessId = `${rid}-conductor`;
    let mergedOutput = '';
    try {
      mergedOutput = await runModelStreaming(conductorSessId, conductorModelId || models[0].id, conductorPrompt, CONDUCTOR_SYSTEM_PROMPT_BASE + swarmSpatial('Conductor'),
        chunk => setConductorOutput(prev => prev + chunk));
    } catch (e: any) {
      mergedOutput = `[Conductor error: ${e}]`;
      setConductorOutput(mergedOutput);
    }

    // Verifier step
    setPhase('verifying');
    const verifierPrompt = `## Original Goal\n${plan.goal}\n\n## Merged Output\n${mergedOutput}`;
    const verifierSessId = `${rid}-verifier`;
    let score: number | null = null;
    try {
      const verRaw = await runModelStreaming(verifierSessId, verifierModelId || models[0].id, verifierPrompt, VERIFIER_SYSTEM_PROMPT_BASE + swarmSpatial('Verifier'),
        chunk => setVerifierOutput(prev => prev + chunk));
      const verJson = verRaw.match(/\{[\s\S]*\}/)?.[0];
      if (verJson) { const v = JSON.parse(verJson); score = v.score ?? null; }
    } catch {}
    setQualityScore(score);

    try {
      await invoke('complete_swarm_run', { runId: rid, mergedOutput, qualityScore: score, status: 'complete' });
    } catch (e) {
      console.error('complete_swarm_run failed:', e);
    }
    await loadRuns();
    setPhase('done');
    setActiveTab('result');
  };

  const handleAbort = async () => {
    abortRef.current = true;
    if (runId) {
      try {
        await invoke('abort_swarm_run', { runId });
      } catch (e) {
        console.error('abort_swarm_run failed:', e);
      }
    }
    setPhase('idle');
  };

  const viewRun = async (id: string) => {
    try { setSelectedRun(await invoke<SwarmRunDetail>('get_swarm_run', { runId: id })); setActiveTab('history'); }
    catch {}
  };

  const completedCount   = branches.filter(b => b.status === 'complete').length;
  const failedCount      = branches.filter(b => b.status === 'failed').length;
  const totalBranchCount = branches.length;

  const handleCustomizeTemplate = (template: SwarmTemplate) => {
    let roles: { role: string }[] = [];
    try { roles = JSON.parse(template.lanes_json); } catch(_e){}

    const newBranches: SwarmBranch[] = roles.map((r, i) => ({
      id: `t_${i}`,
      role: r.role,
      task: r.role,
    }));

    setPlan({ goal: '', branches: newBranches });
    setGoal('');
    setBranchModels({});
    setActiveTab('plan');
  };

  const isSwarmActive = phase !== 'idle' && phase !== 'done';

  return (
    <div className="swarm-workspace">
      <SwarmTemplateSelector
        onLaunchTemplate={handleCustomizeTemplate}
        onCustomizeTemplate={handleCustomizeTemplate}
        forceCollapse={isSwarmActive}
      />
      
      <div className="swarm-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h2>{t('swarm.title', 'Swarm Mode')}</h2>
          <p className="swarm-subtitle">
            {t('swarm.subtitle', 'Divide a goal into parallel branches — 2 to 20+ agents running simultaneously. Each works an independent subtask. A Conductor merges the outputs. A Verifier scores the result.')}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <EasySwarmLocalButton workspaceContext="swarm" />
          <FullSwarmButton workspaceContext="swarm" />
        </div>
      </div>

      <div className="swarm-tabs">
        {(['plan', 'execute', 'result', 'history'] as SwarmTab[]).map(tabId => (
          <button key={tabId} className={`swarm-tab ${activeTab === tabId ? 'active' : ''}`} onClick={() => setActiveTab(tabId)}>
            {tabId === 'plan' ? t('swarm.tabPlan', 'Plan') : tabId === 'execute' ? `${t('swarm.tabExecute', 'Execute')}${totalBranchCount > 0 ? ` (${completedCount}/${totalBranchCount})` : ''}` : tabId === 'result' ? t('swarm.tabResult', 'Result') : t('swarm.tabHistory', 'History')}
          </button>
        ))}
      </div>

      {/* ── PLAN TAB ── */}
      {activeTab === 'plan' && (
        <div className="swarm-plan-panel">
          <div className="swarm-form-row">
            <div style={{ flex: 1 }}>
              <label className="swarm-label">{t('swarm.goalLabel', 'Goal')}</label>
              <textarea className="swarm-goal-input" value={goal} onChange={e => setGoal(e.target.value)}
                placeholder={t('swarm.goalPlaceholder', 'What do you want the swarm to accomplish? Be specific — the planner will decompose it into parallel branches.')}
                rows={3} disabled={planLoading} />
            </div>
          </div>

          <div className="swarm-form-row" style={{ alignItems: 'flex-end', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <label className="swarm-label">{t('swarm.plannerModel', 'Planner Model')}</label>
              <ModelSelect
                models={models}
                value={plannerModelId}
                onChange={setPlannerModelId}
                filterKinds={['chat', 'reasoning']}
              />
            </div>
            <button className="swarm-btn-primary" onClick={generatePlan} disabled={planLoading || !goal.trim() || !plannerModelId}>
              {planLoading ? <><span className="swarm-spinner" /> {t('swarm.generatingPlan', 'Generating Plan…')}</> : t('swarm.generatePlan', 'Generate Swarm Plan')}
            </button>
          </div>

          {planError && <p className="swarm-error">{planError}</p>}

          {plan && (
            <div className="swarm-plan-review">
              <div className="swarm-plan-header">
                <h3>{t('swarm.swarmPlan', 'Swarm Plan')} — {plan.branches.length} {t('swarm.branches', 'branches')}</h3>
                <p className="swarm-plan-goal">{plan.goal}</p>
              </div>

              <div className="swarm-branches-grid">
                {plan.branches.map(b => (
                  <div key={b.id} className="swarm-branch-card">
                    <div className="swarm-branch-header">
                      <div className="swarm-role-dot" style={{ background: ROLE_COLORS[b.role] ?? ROLE_COLORS.custom }} />
                      <span className="swarm-role-label">{b.role}</span>
                    </div>
                    <p className="swarm-branch-task">{b.task}</p>
                    <ModelSelect
                      models={allModels}
                      value={branchModels[b.id] ?? ''}
                      onChange={(id) => setBranchModels(prev => ({ ...prev, [b.id]: id }))}
                      allowNone
                      noneLabel={`— smart assign (${allModels[0]?.display_name ?? 'default'}) —`}
                      filterKinds={['chat', 'reasoning']}
                    />
                    {(() => {
                      const m = allModels.find(x => x.id === (branchModels[b.id] || allModels[0]?.id));
                      if (!m) return null;
                      const eff = m.effective_context_tokens ?? ((m.max_context_tokens ?? 4096) * 0.85);
                      const mode = eff > 8000 ? 'FULL' : eff > 4000 ? 'COMPRESSED' : 'UTILITY';
                      const color = mode === 'FULL' ? '#22c55e' : mode === 'COMPRESSED' ? '#eab308' : '#64748b';
                      return (
                        <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: '10px', fontWeight: 600, padding: '2px 6px', borderRadius: '4px', background: `${color}20`, color, border: `1px solid ${color}40` }}>
                            {mode} CONTEXT
                          </span>
                        </div>
                      );
                    })()}
                    {branchModels[b.id] && !branchModels[b.id].startsWith('p2p::') && trustLabels[branchModels[b.id]] === 'smoke' === false && trustLabels[branchModels[b.id]] === 'measured' === false && (
                      <div className="swarm-uncalibrated-warning" style={{ fontSize: '11px', color: '#fb923c', marginTop: '6px', lineHeight: '1.4' }}>
                        This model has no deterministic calibration data. Role suitability is based purely on catalog priors. <a href="#settings/calibration" style={{ color: '#3b82f6', textDecoration: 'underline' }}>Run a 12-second Smoke Calibration</a> to verify capability.
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Conductor + Verifier */}
              <div className="swarm-conductor-row">
                <div>
                  <label className="swarm-label">{t('swarm.conductorModel', 'Conductor Model')}</label>
                  <ModelSelect
                    models={models}
                    value={conductorModelId}
                    onChange={setConductorModelId}
                    filterKinds={['chat', 'reasoning']}
                  />
                </div>
                <div>
                  <label className="swarm-label">{t('swarm.verifierModel', 'Verifier Model')}</label>
                  <ModelSelect
                    models={models}
                    value={verifierModelId}
                    onChange={setVerifierModelId}
                    filterKinds={['chat', 'reasoning']}
                  />
                </div>
              </div>
              
              {(() => {
                const conductorModel = models.find(m => m.id === conductorModelId);
                const cEff = conductorModel?.effective_context_tokens ?? ((conductorModel?.max_context_tokens ?? 4096) * 0.85);
                if (cEff <= 4000) {
                  return (
                    <div className="swarm-uncalibrated-warning" style={{ marginTop: 12, borderLeft: '4px solid #ef4444' }}>
                      <strong>Pre-flight Composition Warning:</strong> The Conductor model is in UTILITY mode. It may fail to synthesize outputs from a large swarm due to lack of context. Consider choosing a model with a larger effective context window for the Conductor role.
                    </div>
                  );
                }
                return null;
              })()}

              <div className="swarm-execute-actions">
                <button className="swarm-btn-approve" onClick={startSwarm}>
                  {t('swarm.approveDispatch', 'Approve & Dispatch Swarm →')}
                </button>
              </div>

              {/* Adaptive Swarm Optimization Config — Task 17.6 */}
              <details className="swarm-optim-config" style={{ marginTop: 16 }}>
                <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--color-text-secondary, #94a3b8)', userSelect: 'none' }}>
                  {t('swarm.optimSettings', '⚙ Swarm Optimization Settings')}
                </summary>
                <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 24px', padding: '12px 0' }}>
                  <label style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span>{t('swarm.convergenceThreshold', 'Convergence Threshold')}</span>
                      <span style={{ color: 'var(--color-text)' }}>{convergenceThreshold.toFixed(2)}</span>
                    </div>
                    <input type="range" min={0.5} max={1.0} step={0.05}
                      value={convergenceThreshold}
                      onChange={e => setConvergenceThreshold(parseFloat(e.target.value))}
                      disabled={autoOptimize}
                      style={{ width: '100%' }} />
                    <div style={{ fontSize: 10, marginTop: 2 }}>{t('swarm.convergenceHint', 'When this fraction of branches agree, cancel remaining branches')}</div>
                  </label>
                  <label style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span>{t('swarm.confidenceReroute', 'Confidence Reroute Threshold')}</span>
                      <span style={{ color: 'var(--color-text)' }}>{confidenceRerouteThreshold.toFixed(2)}</span>
                    </div>
                    <input type="range" min={0.2} max={0.8} step={0.05}
                      value={confidenceRerouteThreshold}
                      onChange={e => setConfidenceRerouteThreshold(parseFloat(e.target.value))}
                      disabled={autoOptimize}
                      style={{ width: '100%' }} />
                    <div style={{ fontSize: 10, marginTop: 2 }}>{t('swarm.confidenceHint', 'Branches below this confidence score are escalated to a better model')}</div>
                  </label>
                  <label style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span>{t('swarm.maxBranches', 'Max Branches')}</span>
                      <span style={{ color: 'var(--color-text)' }}>{maxBranches}</span>
                    </div>
                    <input type="range" min={2} max={20} step={1}
                      value={maxBranches}
                      onChange={e => setMaxBranches(parseInt(e.target.value))}
                      disabled={autoOptimize}
                      style={{ width: '100%' }} />
                  </label>
                  <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input type="checkbox" checked={autoOptimize} onChange={e => setAutoOptimize(e.target.checked)} />
                    <span><strong>{t('swarm.autoLabel', 'Auto')}</strong> — {t('swarm.autoOptimize', 'use learned params from prior swarm history')}</span>
                  </label>
                </div>
              </details>
            </div>
          )}
        </div>
      )}

      {/* ── EXECUTE TAB ── */}
      {activeTab === 'execute' && (
        <div className="swarm-execute-panel">
          <div className="swarm-execute-header">
            <div className="swarm-phase-badge" data-phase={phase}>
              {phase === 'dispatching' ? `${t('swarm.phaseBranches', 'Branches running')} — ${completedCount + failedCount}/${totalBranchCount} ${t('swarm.phaseDone', 'done')}` :
               phase === 'conducting' ? t('swarm.phaseConducting', 'Conductor merging outputs…') :
               phase === 'verifying'  ? t('swarm.phaseVerifying', 'Verifier scoring result…') :
               phase === 'done'       ? t('swarm.phaseComplete', 'Complete') : ''}
            </div>
            {(phase === 'dispatching' || phase === 'conducting' || phase === 'verifying') && (
              <button className="swarm-btn-abort" onClick={handleAbort}>{t('swarm.abort', 'Abort')}</button>
            )}
          </div>

          {totalBranchCount > 0 && (
            <div className="swarm-progress-bar-wrap">
              <div className="swarm-progress-bar"
                style={{ width: `${totalBranchCount > 0 ? (completedCount / totalBranchCount) * 100 : 0}%` }} />
            </div>
          )}

          <div className="swarm-live-branches">
            {branches.map(b => (
              <div key={b.id} className={`swarm-live-branch branch-${b.status}`}>
                <div className="slb-header">
                  <div className="slb-dot" style={{ background: ROLE_COLORS[b.role] ?? ROLE_COLORS.custom }} />
                  <span className="slb-role">{b.role}</span>
                  <span className="slb-model">{b.model_name}</span>
                  <span className={`slb-status slb-status-${b.status}`}>{b.status}</span>
                  {b.latency_ms && <span className="slb-lat">{(b.latency_ms / 1000).toFixed(1)}s</span>}
                </div>
                <div className="slb-task">{b.task}</div>
                {b.output && (
                  <div className="slb-output">{b.output.slice(0, 300)}{b.output.length > 300 ? '…' : ''}</div>
                )}
              </div>
            ))}
          </div>

          {phase === 'conducting' && conductorOutput && (
            <div className="swarm-conductor-output">
              <div className="swarm-section-title">{t('swarm.conductorStreaming', 'Conductor Output (streaming…)')}</div>
              <pre className="swarm-output-pre">{conductorOutput.slice(-1000)}</pre>
            </div>
          )}
        </div>
      )}

      {/* ── RESULT TAB ── */}
      {activeTab === 'result' && (
        <div className="swarm-result-panel">
          {phase !== 'done' && !conductorOutput ? (
            <p style={{ color: 'var(--color-text-secondary)', fontSize: 13 }}>{t('swarm.runFirst', 'Run a swarm first.')}</p>
          ) : (
            <>
              {qualityScore !== null && (
                <div className={`swarm-quality-badge ${qualityScore >= 70 ? 'pass' : 'fail'}`}>
                  {t('swarm.qualityScore', 'Quality Score')}: {qualityScore}/100 — {qualityScore >= 70 ? t('swarm.qualityPassed', 'PASSED') : t('swarm.qualityReview', 'REVIEW NEEDED')}
                </div>
              )}
              <div className="swarm-result-section">
                <h3>{t('swarm.mergedOutput', 'Merged Output')}</h3>
                <pre className="swarm-output-pre">{conductorOutput}</pre>
              </div>
              {verifierOutput && (
                <div className="swarm-result-section">
                  <h3>{t('swarm.verifierNotes', 'Verifier Notes')}</h3>
                  <pre className="swarm-output-pre">{verifierOutput}</pre>
                </div>
              )}
              <div className="swarm-result-section">
                <h3>{t('swarm.branchAttribution', 'Branch Attribution')}</h3>
                <div className="swarm-attribution-table">
                  {branches.map(b => (
                    <div key={b.id} className="sat-row">
                      <div className="sat-role" style={{ borderLeftColor: ROLE_COLORS[b.role] }}>{b.role}</div>
                      <div className="sat-model">{b.model_name}</div>
                      <div className={`sat-status sat-status-${b.status}`}>{b.status}</div>
                      <div className="sat-lat">{b.latency_ms ? `${(b.latency_ms / 1000).toFixed(1)}s` : '—'}</div>
                      <div className="sat-task">{b.task}</div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
          {runError && <p className="swarm-error">{runError}</p>}
        </div>
      )}

      {/* ── HISTORY TAB ── */}
      {activeTab === 'history' && (
        <div className="swarm-history-panel">
          <div className="swarm-history-list">
            <h3 style={{ fontSize: 14, marginBottom: 12 }}>{t('swarm.runHistory', 'Run History')}</h3>
            {runs.length === 0 && <p style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{t('swarm.noRuns', 'No swarm runs yet.')}</p>}
            {runs.map(r => (
              <div key={r.id} className={`swarm-run-card ${selectedRun?.id === r.id ? 'active' : ''}`}
                onClick={() => viewRun(r.id)}>
                <div className="src-goal">{r.goal.slice(0, 70)}{r.goal.length > 70 ? '…' : ''}</div>
                <div className="src-meta">
                  <span className={`src-status src-status-${r.status}`}>{r.status}</span>
                  <span>{r.branch_count} {t('swarm.branches', 'branches')}</span>
                  {r.quality_score !== null && <span>Score: {r.quality_score}/100</span>}
                  <span>{new Date(r.created_at).toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>

          {selectedRun && (
            <div className="swarm-history-detail">
              <h3 style={{ fontSize: 14, marginBottom: 12 }}>{selectedRun.goal.slice(0, 80)}</h3>
              {selectedRun.quality_score !== null && (
                <div className={`swarm-quality-badge ${selectedRun.quality_score >= 70 ? 'pass' : 'fail'}`} style={{ marginBottom: 16 }}>
                  Quality: {selectedRun.quality_score}/100
                </div>
              )}
              <div className="swarm-attribution-table" style={{ marginBottom: 16 }}>
                {selectedRun.branches.map(b => (
                  <div key={b.id} className="sat-row">
                    <div className="sat-role" style={{ borderLeftColor: ROLE_COLORS[b.role] }}>{b.role}</div>
                    <div className="sat-model">{b.model_name ?? '—'}</div>
                    <div className={`sat-status sat-status-${b.status}`}>{b.status}</div>
                    <div className="sat-lat">{b.latency_ms ? `${(b.latency_ms / 1000).toFixed(1)}s` : '—'}</div>
                    <div className="sat-task">{b.task}</div>
                  </div>
                ))}
              </div>
              {selectedRun.merged_output && (
                <div className="swarm-result-section">
                  <h4 style={{ fontSize: 13, marginBottom: 8 }}>{t('swarm.mergedOutput', 'Merged Output')}</h4>
                  <pre className="swarm-output-pre">{selectedRun.merged_output}</pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
