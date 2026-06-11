// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { canUseTauriInvoke, listen } from '../lib/tauriEvents';
import { useTranslation } from '../i18n';
import './OptimizationNotificationPanel.css';

export interface OptimizationProposal {
  id: string;
  pipeline_id: string;
  type: string;
  description: string;
  estimated_improvement_pct: number;
  new_pipeline_config_json: string;
  old_pipeline_config_json: string;
  status: string;
  created_at: string;
}

interface Props {
  onBadgeCountChange: (count: number) => void;
}

export default function OptimizationNotificationPanel({ onBadgeCountChange }: Props) {
  const { t } = useTranslation();
  const [proposals, setProposals] = useState<OptimizationProposal[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [dropdownPos, setDropdownPos] = useState({ top: 0, right: 0 });
  const btnRef = useRef<HTMLButtonElement>(null);

  const loadProposals = async () => {
    if (!canUseTauriInvoke()) {
      setProposals([]);
      onBadgeCountChange(0);
      return;
    }
    try {
      const res = await invoke<OptimizationProposal[]>('get_pending_proposals');
      setProposals(res);
      onBadgeCountChange(res.length);
    } catch (e) {
      console.error("Failed to load proposals:", e);
    }
  };

  useEffect(() => {
    loadProposals();
    const unl = listen<OptimizationProposal>('pipeline:optimization_available', (e) => {
      setProposals(prev => [e.payload, ...prev]);
      onBadgeCountChange(proposals.length + 1);
    });

    return () => {
      unl.then(f => f());
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAction = async (id: string, action: 'accept' | 'decline' | 'try_once') => {
    if (!canUseTauriInvoke()) return;
    try {
      await invoke('respond_to_proposal', { proposalId: id, action });
      setProposals(prev => prev.filter(p => p.id !== id));
      onBadgeCountChange(proposals.length - 1);
    } catch (e) {
      alert(`Error responding to proposal: ${e}`);
    }
  };

  const handleToggle = () => {
    if (!isOpen && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      setDropdownPos({ top: rect.bottom + 8, right: window.innerWidth - rect.right });
    }
    setIsOpen(v => !v);
  };

  const dropdown = isOpen ? createPortal(
    <div className="optimization-dropdown" style={{ position: 'fixed', top: dropdownPos.top, right: dropdownPos.right, zIndex: 99999 }}>
      <div className="dropdown-header">
        <h3>{t('optnot.panelTitle', 'Living Pipeline Insights')}</h3>
        <button className="btn-close" onClick={() => setIsOpen(false)}>×</button>
      </div>
      <div className="dropdown-body">
        {proposals.length === 0 ? (
          <p className="empty-msg">{t('optnot.empty', 'Pipelines are running optimally. No suggestions right now.')}</p>
        ) : (
          proposals.map(p => (
            <div key={p.id} className="proposal-card">
              <div className="proposal-header">
                <span className="type-badge">{p.type.replace('_', ' ')}</span>
                <span className="pct-badge">+{p.estimated_improvement_pct}%</span>
              </div>
              <p className="proposal-desc">{p.description}</p>
              <div className="proposal-actions">
                <button className="btn-accept" onClick={() => handleAction(p.id, 'accept')}>{t('optnot.accept', 'Accept')}</button>
                <button className="btn-try" onClick={() => handleAction(p.id, 'try_once')}>{t('optnot.tryOnce', 'Try Once')}</button>
                <button className="btn-decline" onClick={() => handleAction(p.id, 'decline')}>{t('optnot.decline', 'Decline')}</button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>,
    document.body
  ) : null;

  return (
    <div className="optimization-panel-container">
      <button
        ref={btnRef}
        className={`notification-toggle ${proposals.length > 0 ? 'has-notifications' : ''}`}
        onClick={handleToggle}
        title={t('optnot.toggleTitle', 'Living Pipelines Optimizations')}
      >
        <span className="icon">⚡</span>
        {proposals.length > 0 && <span className="badge">{proposals.length}</span>}
      </button>
      {dropdown}
    </div>
  );
}
