// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './TokenNegotiationModal.css';

interface NegotiationRequest {
  negotiation_id: string;
  session_id: string;
  consumed_tokens: number;
  soft_budget_tokens: number;
  overage_tokens: number;
  estimated_extension_cost_usd: number;
  estimated_extension_time_s: number;
  risk_level: 'low' | 'medium' | 'high';
  message: string;
}

export default function TokenNegotiationModal() {
  const { t } = useTranslation();
  const [request, setRequest] = useState<NegotiationRequest | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const unlisten = listen<NegotiationRequest>('negotiation:budget_request', e => {
      setRequest(e.payload);
    });
    return () => { unlisten.then(f => f()); };
  }, []);

  if (!request) return null;

  const riskColor: Record<string, string> = {
    low: '#4ade80', medium: '#fbbf24', high: '#f87171',
  };

  const approve = async () => {
    setLoading(true);
    try {
      await invoke('approve_budget_extension', {
        negotiationId: request.negotiation_id,
        extensionTokens: null,
      });
    } catch (e) { console.error(e); }
    finally {
      setLoading(false);
      setRequest(null);
    }
  };

  const deny = async () => {
    setLoading(true);
    try {
      await invoke('deny_budget_extension', {
        negotiationId: request.negotiation_id,
        sessionId: request.session_id,
      });
      // Cancel the prompt via existing cancel mechanism
      await invoke('cancel_prompt', { sessionId: request.session_id }).catch(() => {});
    } catch (e) { console.error(e); }
    finally {
      setLoading(false);
      setRequest(null);
    }
  };

  return (
    <div className="tnm-overlay">
      <div className="tnm-modal">
        <div className="tnm-header">
          <span className="tnm-icon">⚖</span>
          <h2 className="tnm-title">{t('tnm.title', 'Token Budget Negotiation')}</h2>
          <span
            className="tnm-risk"
            style={{ background: riskColor[request.risk_level] ?? '#94a3b8' }}
          >
            {request.risk_level.toUpperCase()}
          </span>
        </div>

        <p className="tnm-message">{request.message}</p>

        <div className="tnm-stats">
          <div className="tnm-stat">
            <div className="tnm-stat-val">{request.consumed_tokens.toLocaleString()}</div>
            <div className="tnm-stat-lbl">{t('tnm.consumed', 'Consumed')}</div>
          </div>
          <div className="tnm-stat">
            <div className="tnm-stat-val">{request.soft_budget_tokens.toLocaleString()}</div>
            <div className="tnm-stat-lbl">{t('tnm.budget', 'Soft Budget')}</div>
          </div>
          <div className="tnm-stat">
            <div className="tnm-stat-val">+{request.overage_tokens.toLocaleString()}</div>
            <div className="tnm-stat-lbl">{t('tnm.overage', 'Overage')}</div>
          </div>
        </div>

        <div className="tnm-deal">
          <div className="tnm-deal-row">
            <span>{t('tnm.extCost', 'Extension cost estimate:')}</span>
            <span className="tnm-deal-val">${request.estimated_extension_cost_usd.toFixed(4)}</span>
          </div>
          <div className="tnm-deal-row">
            <span>{t('tnm.extTime', 'Estimated additional time:')}</span>
            <span className="tnm-deal-val">{request.estimated_extension_time_s.toFixed(0)}s</span>
          </div>
        </div>

        <div className="tnm-footer">
          <button className="tnm-btn tnm-btn-deny" onClick={deny} disabled={loading}>
            {t('tnm.deny', '✕ Deny — Roll Back')}
          </button>
          <button className="tnm-btn tnm-btn-approve" onClick={approve} disabled={loading}>
            {loading ? '…' : t('tnm.approve', '✓ Approve & Continue')}
          </button>
        </div>
      </div>
    </div>
  );
}
