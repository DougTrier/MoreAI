// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * AgentContractsPanel.tsx — Structured Agent Contract Manager
 * ============================================================
 * Lists all agent contracts with their I/O schema, allowed tools,
 * and failure behavior. Allows toggling enabled state.
 * Contract validation results surface here when tools call
 * validate_agent_tool_use.
 *
 * -- TAURI COMMANDS CONSUMED --
 *   list_agent_contracts       — load all contracts
 *   upsert_agent_contract      — create / update a contract
 *   validate_agent_tool_use    — check tool against contract
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './AgentContractsPanel.css';
import { useTranslation } from '../i18n';

interface AgentContract {
  id: string;
  agent_id: string;
  role_description: string;
  input_schema: unknown;
  output_schema: unknown;
  allowed_tools: string[];
  validation_rules: string[];
  failure_behavior: string;
  fallback_agent_id?: string;
  max_retries: number;
  enabled: boolean;
  created_at: string;
}

const BEHAVIOR_COLORS: Record<string, string> = {
  Retry: 'var(--color-warning)',
  Escalate: 'var(--color-streaming)',
  Abort: 'var(--color-error)',
  Fallback: 'var(--color-success)',
};

export default function AgentContractsPanel() {
  const { t } = useTranslation();
  const [contracts, setContracts] = useState<AgentContract[]>([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<AgentContract[]>('list_agent_contracts');
      setContracts(result);
    } catch (e: any) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const toggleEnabled = useCallback(async (contract: AgentContract) => {
    try {
      await invoke('upsert_agent_contract', {
        agentId: contract.agent_id,
        roleDescription: contract.role_description,
        inputSchema: contract.input_schema,
        outputSchema: contract.output_schema,
        allowedTools: contract.allowed_tools,
        validationRules: contract.validation_rules,
        failureBehavior: contract.failure_behavior,
        fallbackAgentId: contract.fallback_agent_id,
        maxRetries: contract.max_retries,
        enabled: !contract.enabled,
      });
      setContracts(prev => prev.map(c =>
        c.agent_id === contract.agent_id ? { ...c, enabled: !c.enabled } : c
      ));
    } catch (e: any) {
      setError(String(e));
    }
  }, []);

  return (
    <div className="acp-root">
      <div className="acp-header">
        <span className="acp-title">{t('contracts.title', 'Agent Contracts')}</span>
        <button className="acp-btn" onClick={load} disabled={loading}>
          {loading ? t('contracts.loading', 'Loading…') : t('contracts.refresh', 'Refresh')}
        </button>
      </div>

      {error && <div className="acp-error">{error}</div>}

      <div className="acp-list">
        {contracts.length === 0 && !loading && (
          <div className="acp-empty">{t('contracts.no_contracts', 'No agent contracts found.')}</div>
        )}
        {contracts.map(c => (
          <div key={c.id} className={`acp-card ${!c.enabled ? 'acp-disabled' : ''}`}>
            <div className="acp-card-header" onClick={() => setExpanded(expanded === c.id ? null : c.id)}>
              <div className="acp-card-left">
                <span className={`acp-status-dot ${c.enabled ? 'acp-dot-on' : 'acp-dot-off'}`} />
                <span className="acp-agent-id">{c.agent_id}</span>
                <span className="acp-behavior" style={{ color: BEHAVIOR_COLORS[c.failure_behavior] ?? 'var(--color-text-secondary)' }}>
                  {c.failure_behavior}
                </span>
              </div>
              <div className="acp-card-right">
                <span className="acp-tools-count">{c.allowed_tools.length} {t('contracts.tools', 'tools')}</span>
                <span className="acp-retries">×{c.max_retries} {t('contracts.retries', 'retries')}</span>
                <button
                  className={`acp-toggle ${c.enabled ? 'acp-toggle-on' : 'acp-toggle-off'}`}
                  onClick={e => { e.stopPropagation(); toggleEnabled(c); }}
                >
                  {c.enabled ? t('contracts.enabled', 'Enabled') : t('contracts.disabled', 'Disabled')}
                </button>
                <span className="acp-chevron">{expanded === c.id ? '▲' : '▼'}</span>
              </div>
            </div>

            {expanded === c.id && (
              <div className="acp-card-body">
                <div className="acp-field">
                  <span className="acp-label">{t('contracts.role', 'Role')}</span>
                  <span className="acp-value">{c.role_description}</span>
                </div>
                <div className="acp-field">
                  <span className="acp-label">{t('contracts.allowed_tools', 'Allowed Tools')}</span>
                  <div className="acp-tools">
                    {c.allowed_tools.map(tool => <span key={tool} className="acp-tool-badge">{tool}</span>)}
                  </div>
                </div>
                {c.validation_rules.length > 0 && (
                  <div className="acp-field">
                    <span className="acp-label">{t('contracts.validation_rules', 'Validation Rules')}</span>
                    <ul className="acp-rules">
                      {c.validation_rules.map((r, i) => <li key={i}>{r}</li>)}
                    </ul>
                  </div>
                )}
                {c.fallback_agent_id && (
                  <div className="acp-field">
                    <span className="acp-label">{t('contracts.fallback', 'Fallback')}</span>
                    <span className="acp-value">{c.fallback_agent_id}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

