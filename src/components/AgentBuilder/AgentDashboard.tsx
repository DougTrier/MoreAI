// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// Intentionally retained: Agent Builder components are dormant pending Phase 12 Skill Builder rollout.
import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from '../../i18n';
import { AgentRuntime } from './AgentRuntime';
import { SkillCompiler } from './SkillCompiler';
import { SkillLibrary } from './SkillLibrary';
import { AgentSkillsPanel } from './AgentSkillsPanel';
import { invoke } from '@tauri-apps/api/core';
import './AgentDashboard.css';

interface SavedAgent {
  id: string;
  name: string;
  description: string;
  config_json: string;
  created_at: string;
  updated_at: string;
}

interface RouterMatrixCell {
  capability: string;
  complexity: number;
  provider: string;
  model: string;
  sample_count: number;
  avg_user_rating: number | null;
  avg_latency_ms: number | null;
  avg_cost_usd: number | null;
  success_rate: number | null;
}

export const AgentDashboard: React.FC = () => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<'runtime' | 'compiler' | 'library' | 'matrix' | 'saved' | 'skills'>('runtime');
  const [matrixData, setMatrixData] = useState<RouterMatrixCell[]>([]);
  const [savedAgents, setSavedAgents] = useState<SavedAgent[]>([]);
  const [savedAgentsLoading, setSavedAgentsLoading] = useState(false);

  const fetchMatrix = async () => {
    try {
      const data: RouterMatrixCell[] = await invoke('get_router_quality_matrix');
      setMatrixData(data);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchSavedAgents = useCallback(async () => {
    setSavedAgentsLoading(true);
    try {
      const agents: SavedAgent[] = await invoke('list_saved_agents');
      setSavedAgents(agents);
    } catch (err) {
      console.error(err);
    } finally {
      setSavedAgentsLoading(false);
    }
  }, []);

  const handleDeleteAgent = async (id: string) => {
    if (!window.confirm('Delete this saved agent?')) return;
    try {
      await invoke('delete_saved_agent', { id });
      setSavedAgents(prev => prev.filter(a => a.id !== id));
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    if (activeTab === 'matrix') fetchMatrix();
    if (activeTab === 'saved') fetchSavedAgents();
  }, [activeTab, fetchSavedAgents]);

  return (
    <div className="agent-dashboard">
      <div className="ad-tabs">
        <button 
          className={`ad-tab ${activeTab === 'runtime' ? 'active' : ''}`}
          onClick={() => setActiveTab('runtime')}
        >
          {t('agent_builder.tab_runtime') || 'Test Runtime'}
        </button>
        <button 
          className={`ad-tab ${activeTab === 'compiler' ? 'active' : ''}`}
          onClick={() => setActiveTab('compiler')}
        >
          {t('agent_builder.tab_compiler') || 'Skill Compiler'}
        </button>
        <button 
          className={`ad-tab ${activeTab === 'library' ? 'active' : ''}`}
          onClick={() => setActiveTab('library')}
        >
          {t('agent_builder.tab_library') || 'Skill Library'}
        </button>
        <button 
          className={`ad-tab ${activeTab === 'matrix' ? 'active' : ''}`}
          onClick={() => setActiveTab('matrix')}
        >
          {t('agent_builder.tab_matrix') || 'Quality Matrix'}
        </button>
        <button
          className={`ad-tab ${activeTab === 'saved' ? 'active' : ''}`}
          onClick={() => setActiveTab('saved')}
        >
          {t('agent_builder.tab_saved') || 'Saved Agents'}
        </button>
        <button
          className={`ad-tab ${activeTab === 'skills' ? 'active' : ''}`}
          onClick={() => setActiveTab('skills')}
        >
          {t('agent_builder.tab_skills') || 'Skills & Permissions'}
        </button>
      </div>

      <div className="ad-content">
        {activeTab === 'runtime' && <AgentRuntime />}

        {activeTab === 'compiler' && <SkillCompiler />}

        {activeTab === 'library' && <SkillLibrary />}

        {activeTab === 'skills' && <AgentSkillsPanel />}

        {activeTab === 'matrix' && (
          <div className="ad-panel-container">
            <h2 className="ad-panel-heading">Router Quality Matrix</h2>
            <div className="ad-heatmap">
              {matrixData.map((cell, i) => {
                const score = (
                  ((cell.avg_user_rating || 3.0) / 5.0) * 0.4 +
                  (cell.success_rate || 1.0) * 0.3 +
                  (1.0 / Math.max(cell.avg_latency_ms || 100, 10)) * 0.1 +
                  (1.0 / Math.max(cell.avg_cost_usd || 0.001, 0.0001)) * 0.2
                );

                return (
                  <div key={i} className="ad-heatmap-cell">
                    <div className="ad-cell-header">{cell.capability} (Level {cell.complexity})</div>
                    <div><strong>{cell.provider}</strong> / {cell.model}</div>
                    <div className="ad-cell-score" style={{ color: score > 0.6 ? 'var(--color-success, #34d399)' : 'inherit' }}>
                      {score.toFixed(2)}
                    </div>
                    <div className="ad-cell-details">
                      Samples: {cell.sample_count}<br/>
                      Avg Rating: {cell.avg_user_rating ? cell.avg_user_rating.toFixed(1) : '--'}
                    </div>
                  </div>
                );
              })}
            </div>
            {matrixData.length === 0 && (
              <p className="ad-empty-hint">No matrix data yet. Run some queries and aggregate!</p>
            )}
            <button
              className="sc-btn sc-btn-primary ad-aggregate-btn"
              onClick={async () => {
                await invoke('aggregate_router_quality');
                fetchMatrix();
              }}
            >
              Run Nightly Aggregation Now
            </button>
          </div>
        )}

        {activeTab === 'saved' && (
          <div className="ad-panel-container">
            <h2 className="ad-panel-heading">{t('agent_builder.tab_saved') || 'Saved Agents'}</h2>
            {savedAgentsLoading && <p className="ad-empty-hint">Loading…</p>}
            {!savedAgentsLoading && savedAgents.length === 0 && (
              <p className="ad-empty-hint">No saved agents yet. Build and save an agent from the Test Runtime tab.</p>
            )}
            {!savedAgentsLoading && savedAgents.length > 0 && (
              <div className="ad-saved-list">
                {savedAgents.map(agent => (
                  <div key={agent.id} className="ad-saved-card">
                    <div className="ad-saved-info">
                      <div className="ad-saved-name">{agent.name}</div>
                      {agent.description && <div className="ad-saved-desc">{agent.description}</div>}
                      <div className="ad-saved-date">{new Date(agent.updated_at).toLocaleDateString()}</div>
                    </div>
                    <button
                      className="ad-saved-delete"
                      onClick={() => handleDeleteAgent(agent.id)}
                      title="Delete agent"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

