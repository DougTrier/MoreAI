// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';
import './OptimizerProposalPanel.css';

interface OptimizationProposal {
  id: string;
  proposal_type: string;
  title: string;
  description: string;
  current_value: string;
  proposed_value: string;
  expected_improvement: string;
  confidence: number;
  status: string;
  created_at: string;
}

export const OptimizerProposalPanel: React.FC = () => {
  const { t } = useTranslation();
  const [proposals, setProposals] = useState<OptimizationProposal[]>([]);
  const [loading, setLoading] = useState(false);

  const loadProposals = () => {
    invoke<OptimizationProposal[]>('get_optimization_proposals')
      .then((all) => setProposals(all.filter((p) => p.status === 'pending')))
      .catch(console.error);
  };

  useEffect(() => {
    loadProposals();
    const unlisten = listen('optimizer:proposal_ready', loadProposals);
    return () => { unlisten.then((fn) => fn()); };
  }, []);

  const accept = async (id: string) => {
    setLoading(true);
    await invoke('accept_optimization_proposal', { proposalId: id }).catch(console.error);
    setLoading(false);
    loadProposals();
  };

  const decline = async (id: string) => {
    setLoading(true);
    await invoke('decline_optimization_proposal', { proposalId: id }).catch(console.error);
    setLoading(false);
    loadProposals();
  };

  if (proposals.length === 0) return null;

  return (
    <div className="optimizer-panel">
      <div className="optimizer-header">
        <span className="optimizer-icon">🧠</span>
        <span>{t('optprop.title', 'Optimization Proposals')}</span>
        <span className="optimizer-count">{proposals.length}</span>
      </div>
      <div className="optimizer-list">
        {proposals.map((p) => (
          <div key={p.id} className="proposal-card">
            <div className="proposal-param">{p.title}</div>
            <div className="proposal-type">{p.proposal_type.replace(/_/g, ' ')}</div>
            <div className="proposal-change">
              <span className="proposal-from">{p.current_value}</span>
              <span className="proposal-arrow">→</span>
              <span className="proposal-to">{p.proposed_value}</span>
            </div>
            <div className="proposal-improvement">{p.expected_improvement}</div>
            <div className="proposal-evidence">{p.description}</div>
            <div className="proposal-confidence">{t('optprop.confidence', 'Confidence:')} {(p.confidence * 100).toFixed(0)}%</div>
            <div className="proposal-actions">
              <button className="proposal-apply" onClick={() => accept(p.id)} disabled={loading}>
                {t('optprop.apply', 'Apply')}
              </button>
              <button className="proposal-decline" onClick={() => decline(p.id)} disabled={loading}>
                {t('optprop.decline', 'Decline')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default OptimizerProposalPanel;
