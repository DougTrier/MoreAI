// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import ContextBusViewer from './ContextBusViewer';
import './ExecutionTracesPanel.css';

interface ExecutionTrace {
  id: string;
  session_id: string;
  model_id: string;
  task_type: string;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  cache_hit: boolean;
  confidence_score: number | null;
  retries: number;
  output_accepted: boolean;
  error_message: string | null;
  created_at: string;
  context_tokens_saved: number | null;
}

interface PipelineTrace {
  id: string;
  pipeline_id: string;
  run_id: string;
  step_index: number;
  tool: string;
  model_id: string | null;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  status: string;
  created_at: string;
}

interface SwarmTrace {
  id: string;
  swarm_id: string;
  branch_id: string;
  model_id: string;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  confidence_score: number | null;
  branch_convergence: boolean;
  status: string;
  created_at: string;
}

interface AgentTrace {
  id: string;
  agent_id: string;
  session_id: string;
  action_type: string;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  tool_calls_json: string;
  output_quality_score: number | null;
  created_at: string;
}

export default function ExecutionTracesPanel() {
  const { t: tr } = useTranslation();
  const [activeTab, setActiveTab] = useState<'model'|'pipeline'|'swarm'|'agent'|'bus'>('model');
  const [execTraces, setExecTraces] = useState<ExecutionTrace[]>([]);
  const [pipelineTraces, setPipelineTraces] = useState<PipelineTrace[]>([]);
  const [swarmTraces, setSwarmTraces] = useState<SwarmTrace[]>([]);
  const [agentTraces, setAgentTraces] = useState<AgentTrace[]>([]);

  useEffect(() => {
    loadData(activeTab);
  }, [activeTab]);

  const loadData = async (tab: string) => {
    try {
      if (tab === 'model') {
        const d = await invoke<ExecutionTrace[]>('get_execution_traces', { filtersJson: '{}', limit: 100 });
        setExecTraces(d);
      } else if (tab === 'pipeline') {
        const d = await invoke<PipelineTrace[]>('get_pipeline_traces', { pipelineId: '', limit: 100 });
        setPipelineTraces(d);
      } else if (tab === 'swarm') {
        const d = await invoke<SwarmTrace[]>('get_swarm_traces', { swarmId: '' });
        setSwarmTraces(d);
      } else if (tab === 'agent') {
        const d = await invoke<AgentTrace[]>('get_agent_traces', { agentId: '', limit: 100 });
        setAgentTraces(d);
        // Load exec traces as well to compute violation rate
        const e = await invoke<ExecutionTrace[]>('get_execution_traces', { filtersJson: '{}', limit: 1000 });
        setExecTraces(e);
      }
    } catch (e) {
      console.error('Failed to load traces:', e);
    }
  };

  const handleReplay = async (id: string) => {
    try {
      await invoke('replay_execution', { traceId: id });
      alert('Execution replay queued successfully!');
      loadData('model');
    } catch (e) {
      alert(`Replay failed: ${e}`);
    }
  };

  return (
    <div className="execution-traces-panel">
      <div className="etp-header">
        <h2>{tr('traces.title', 'Execution Traces (Run Intel)')}</h2>
        <div className="etp-tabs">
          <button className={activeTab === 'model' ? 'active' : ''} onClick={() => setActiveTab('model')}>{tr('traces.tab.model', 'Model Traces')}</button>
          <button className={activeTab === 'pipeline' ? 'active' : ''} onClick={() => setActiveTab('pipeline')}>{tr('traces.tab.pipeline', 'Pipeline Traces')}</button>
          <button className={activeTab === 'swarm' ? 'active' : ''} onClick={() => setActiveTab('swarm')}>{tr('traces.tab.swarm', 'Swarm Traces')}</button>
          <button className={activeTab === 'agent' ? 'active' : ''} onClick={() => setActiveTab('agent')}>{tr('traces.tab.agent', 'Agent Traces')}</button>
          <button className={activeTab === 'bus' ? 'active' : ''} onClick={() => setActiveTab('bus')}>{tr('traces.tab.bus', 'Context Bus')}</button>
        </div>
      </div>

      <div className="etp-content">
        {activeTab === 'model' && (
          <table className="etp-table">
            <thead>
              <tr>
                <th>{tr('traces.col.time', 'Time')}</th>
                <th>{tr('traces.col.model', 'Model')}</th>
                <th>{tr('traces.col.taskType', 'Task Type')}</th>
                <th>{tr('traces.col.latency', 'Latency (ms)')}</th>
                <th>{tr('traces.col.tokensInOut', 'Tokens In/Out')}</th>
                <th>{tr('traces.col.contextSaved', 'Context Saved')}</th>
                <th>{tr('traces.col.confidence', 'Confidence')}</th>
                <th>{tr('traces.col.cache', 'Cache')}</th>
                <th>{tr('traces.col.status', 'Status')}</th>
                <th>{tr('traces.col.actions', 'Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {execTraces.map(t => (
                <tr key={t.id}>
                  <td>{new Date(t.created_at).toLocaleTimeString()}</td>
                  <td>{t.model_id}</td>
                  <td>{t.task_type}</td>
                  <td>{t.latency_ms}ms</td>
                  <td>{t.tokens_in} / {t.tokens_out}</td>
                  <td className="status-ok">{t.context_tokens_saved ? `-${t.context_tokens_saved}` : '-'}</td>
                  <td>{t.confidence_score !== null ? t.confidence_score.toFixed(2) : '-'}</td>
                  <td>{t.cache_hit ? tr('traces.cache.hit', 'HIT') : tr('traces.cache.miss', 'MISS')}</td>
                  <td className={t.output_accepted ? 'status-ok' : 'status-warn'}>{t.output_accepted ? tr('traces.status.accepted', 'Accepted') : tr('traces.status.discarded', 'Discarded')}</td>
                  <td>
                    <button className="etp-btn" onClick={() => handleReplay(t.id)}>{tr('traces.action.replay', 'Replay')}</button>
                  </td>
                </tr>
              ))}
              {execTraces.length === 0 && <tr><td colSpan={10} className="etp-empty">{tr('traces.empty.model', 'No execution traces found.')}</td></tr>}
            </tbody>
          </table>
        )}

        {activeTab === 'pipeline' && (
          <table className="etp-table">
            <thead>
              <tr>
                <th>{tr('traces.col.time', 'Time')}</th>
                <th>{tr('traces.col.pipeline', 'Pipeline')}</th>
                <th>{tr('traces.col.step', 'Step')}</th>
                <th>{tr('traces.col.tool', 'Tool')}</th>
                <th>{tr('traces.col.model', 'Model')}</th>
                <th>{tr('traces.col.latency', 'Latency (ms)')}</th>
                <th>{tr('traces.col.status', 'Status')}</th>
              </tr>
            </thead>
            <tbody>
              {pipelineTraces.map(t => (
                <tr key={t.id}>
                  <td>{new Date(t.created_at).toLocaleTimeString()}</td>
                  <td>{t.pipeline_id}</td>
                  <td>{t.step_index}</td>
                  <td>{t.tool}</td>
                  <td>{t.model_id || '-'}</td>
                  <td>{t.latency_ms}ms</td>
                  <td className={t.status === 'success' ? 'status-ok' : 'status-err'}>{t.status}</td>
                </tr>
              ))}
              {pipelineTraces.length === 0 && <tr><td colSpan={7} className="etp-empty">{tr('traces.empty.pipeline', 'No pipeline traces found.')}</td></tr>}
            </tbody>
          </table>
        )}

        {activeTab === 'swarm' && (
          <table className="etp-table">
            <thead>
              <tr>
                <th>{tr('traces.col.time', 'Time')}</th>
                <th>{tr('traces.col.swarm', 'Swarm')}</th>
                <th>{tr('traces.col.branch', 'Branch')}</th>
                <th>{tr('traces.col.model', 'Model')}</th>
                <th>{tr('traces.col.latency', 'Latency (ms)')}</th>
                <th>{tr('traces.col.tokens', 'Tokens')}</th>
                <th>{tr('traces.col.confidence', 'Confidence')}</th>
                <th>{tr('traces.col.status', 'Status')}</th>
              </tr>
            </thead>
            <tbody>
              {swarmTraces.map(t => (
                <tr key={t.id}>
                  <td>{new Date(t.created_at).toLocaleTimeString()}</td>
                  <td>{t.swarm_id}</td>
                  <td>{t.branch_id}</td>
                  <td>{t.model_id}</td>
                  <td>{t.latency_ms}ms</td>
                  <td>{t.tokens_in} / {t.tokens_out}</td>
                  <td>{t.confidence_score !== null ? t.confidence_score.toFixed(2) : '-'}</td>
                  <td className={t.branch_convergence ? 'status-ok' : 'status-warn'}>{t.branch_convergence ? tr('traces.status.converged', 'Converged') : t.status}</td>
                </tr>
              ))}
              {swarmTraces.length === 0 && <tr><td colSpan={8} className="etp-empty">{tr('traces.empty.swarm', 'No swarm traces found.')}</td></tr>}
            </tbody>
          </table>
        )}

        {activeTab === 'agent' && (
          <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
            <div style={{ display: 'flex', gap: '20px', padding: '12px 16px', background: 'rgba(0,0,0,0.2)', borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}>
              <span>{tr('traces.agent.totalActions', 'Total Agent Actions:')} <strong>{agentTraces.length}</strong></span>
              <span style={{ color: 'var(--color-error)' }}>
                {tr('traces.agent.contractViolations', 'Contract Violations:')} <strong>{execTraces.filter(t => t.task_type === 'ContractViolation').length}</strong>
              </span>
              <span style={{ color: 'var(--color-warning)' }}>
                {tr('traces.agent.violationRate', 'Violation Rate:')} <strong>
                  {agentTraces.length > 0 
                    ? (execTraces.filter(t => t.task_type === 'ContractViolation').length / agentTraces.length * 100).toFixed(1)
                    : 0}%
                </strong>
              </span>
            </div>
            <div style={{ flex: 1, overflowY: 'auto' }}>
              <table className="etp-table">
            <thead>
              <tr>
                <th>{tr('traces.col.time', 'Time')}</th>
                <th>{tr('traces.col.agent', 'Agent')}</th>
                <th>{tr('traces.col.action', 'Action')}</th>
                <th>{tr('traces.col.latency', 'Latency (ms)')}</th>
                <th>{tr('traces.col.tokens', 'Tokens')}</th>
                <th>{tr('traces.col.quality', 'Quality')}</th>
              </tr>
            </thead>
            <tbody>
              {agentTraces.map(t => (
                <tr key={t.id}>
                  <td>{new Date(t.created_at).toLocaleTimeString()}</td>
                  <td>{t.agent_id}</td>
                  <td>{t.action_type}</td>
                  <td>{t.latency_ms}ms</td>
                  <td>{t.tokens_in} / {t.tokens_out}</td>
                  <td>{t.output_quality_score !== null ? t.output_quality_score.toFixed(2) : '-'}</td>
                </tr>
              ))}
              {agentTraces.length === 0 && <tr><td colSpan={6} className="etp-empty">{tr('traces.empty.agent', 'No agent traces found.')}</td></tr>}
            </tbody>
          </table>
            </div>
          </div>
        )}

        {activeTab === 'bus' && (
          <div style={{ height: '100%', overflow: 'hidden' }}>
            <ContextBusViewer />
          </div>
        )}
      </div>
    </div>
  );
}
