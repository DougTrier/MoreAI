/**
 * BrowserApprovalModal.tsx — Browser Agent High-Risk Action Approval Gate
 * ========================================================================
 * Renders when a browser agent attempts a HIGH-risk action (form submit,
 * purchase, delete, upload, etc.). Shows current screenshot, action details,
 * risk reason, and Approve / Deny buttons. Decision is emitted via Tauri event.
 * The agent execution is blocked in Rust until this decision resolves.
 * Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
 */
import { useEffect, useState } from 'react';
import { listen, emit } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';
import './BrowserApprovalModal.css';

interface BrowserApprovalEventPayload {
  action_type: string;
  action_params: Record<string, any>;
  risk_tier: string;
  risk_reason: string;
  approval_id: string;
}

interface BrowserApprovalModalProps {
  browserSessionId: string;
  latestScreenshotB64?: string;
}

export default function BrowserApprovalModal({ browserSessionId, latestScreenshotB64 }: BrowserApprovalModalProps) {
  const { t } = useTranslation();
  const [pendingApproval, setPendingApproval] = useState<BrowserApprovalEventPayload | null>(null);
  const [countdown, setCountdown] = useState(30);

  useEffect(() => {
    const unlisten = listen<BrowserApprovalEventPayload>(
      `browser:approval_required:${browserSessionId}`,
      (event) => {
        setPendingApproval(event.payload);
        setCountdown(30);
      }
    );
    return () => {
      unlisten.then((f) => f());
    };
  }, [browserSessionId]);

  // AUDIT-LOW-002: Use setTimeout (one-shot) instead of setInterval so each countdown
  // tick creates exactly one timer that fires exactly once, then the next render
  // creates the next one. Using setInterval caused create-then-immediately-clear
  // churn on every countdown decrement (one new interval created and cleared per
  // second instead of one per second firing and expiring naturally).
  useEffect(() => {
    if (!pendingApproval) return;

    if (countdown <= 0) {
      handleDecision(false);
      return;
    }

    const timer = setTimeout(() => {
      setCountdown((prev) => prev - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [pendingApproval, countdown]);

  const handleDecision = async (approved: boolean) => {
    if (!pendingApproval) return;
    try {
      await emit(`browser:approval_decision:${pendingApproval.approval_id}`, { approved });
    } catch (e) {
      console.error('Failed to emit approval decision', e);
    }
    setPendingApproval(null);
  };

  if (!pendingApproval) return null;

  return (
    <div className="browser-approval-overlay">
      <div className="browser-approval-modal">
        <div className="browser-approval-header">
          <h2>{t('browser.approval.title', 'Agent Requesting High-Risk Action')}</h2>
          <span className="browser-approval-risk-badge">
            {t('browser.risk.high', 'HIGH')}
          </span>
        </div>
        
        <div className="browser-approval-content">
          {latestScreenshotB64 && (
            <div className="browser-approval-screenshot-container">
              <img 
                className="browser-approval-screenshot" 
                src={`data:image/png;base64,${latestScreenshotB64}`} 
                alt="Current page" 
              />
            </div>
          )}
          
          <div className="browser-approval-details">
            <div className="browser-approval-detail-row">
              <span className="browser-approval-detail-label">Action Type</span>
              <span className="browser-approval-detail-value">{pendingApproval.action_type}</span>
            </div>
            <div className="browser-approval-detail-row">
              <span className="browser-approval-detail-label">{t('browser.approval.riskReason', 'Reason')}</span>
              <span className="browser-approval-detail-value">{pendingApproval.risk_reason}</span>
            </div>
            <div className="browser-approval-detail-row">
              <span className="browser-approval-detail-label">Params</span>
              <span className="browser-approval-detail-value" style={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap', fontSize: '0.85rem' }}>
                {JSON.stringify(pendingApproval.action_params, null, 2)}
              </span>
            </div>
          </div>
        </div>
        
        <div className="browser-approval-footer">
          <div className="browser-approval-countdown">
            {t('browser.approval.countdown', 'Auto-denying in {{seconds}}s').replace('{{seconds}}', String(countdown))}
          </div>
          <button 
            className="browser-approval-btn browser-approval-btn-deny"
            onClick={() => handleDecision(false)}
          >
            {t('browser.approval.deny', 'Deny Action')}
          </button>
          <button 
            className="browser-approval-btn browser-approval-btn-approve"
            onClick={() => handleDecision(true)}
          >
            {t('browser.approval.approve', 'Approve Action')}
          </button>
        </div>
      </div>
    </div>
  );
}
