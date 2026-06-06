// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// Intentionally retained: Agent Builder components are dormant pending Phase 12 Skill Builder rollout.
import React from 'react';
import './SkillApprovalDialog.css';

export interface SkillApprovalRequest {
  agentId: string;
  agentName?: string;
  skillId: string;
  skillLabel: string;
  skillIcon: string;
  boundaryType: string;   // "internal" | "external" | "destructive"
  reason: string;
  contextSummary: string; // e.g. "path: src/main.rs" or "url: api.github.com"
  boundaryEnforced: boolean;
}

interface Props {
  request: SkillApprovalRequest | null;
  onDecision: (decision: 'approved' | 'denied', saveAsAuto: boolean) => void;
}

export const SkillApprovalDialog: React.FC<Props> = ({ request, onDecision }) => {
  if (!request) return null;

  const isExternal = request.boundaryType === 'external' || request.boundaryEnforced;
  const isDestructive = request.boundaryType === 'destructive';

  const borderClass = isExternal ? 'sad-external'
    : isDestructive ? 'sad-destructive'
    : 'sad-internal';

  const canAutoApprove = !isExternal && !request.boundaryEnforced;

  return (
    <div className="sad-overlay">
      <div className={`sad-dialog ${borderClass}`}>
        <div className="sad-header">
          <span className="sad-icon">{request.skillIcon}</span>
          <div className="sad-title-block">
            <div className="sad-title">Agent Action Request</div>
            <div className="sad-agent-name">{request.agentName || request.agentId}</div>
          </div>
          {isExternal && (
            <span className="sad-badge sad-badge-external">External</span>
          )}
          {isDestructive && !isExternal && (
            <span className="sad-badge sad-badge-destructive">Destructive</span>
          )}
        </div>

        <div className="sad-body">
          <div className="sad-skill-label">{request.skillLabel}</div>

          {request.contextSummary && (
            <div className="sad-context">
              <span className="sad-context-label">Target:</span>
              <code className="sad-context-value">{request.contextSummary}</code>
            </div>
          )}

          {request.boundaryEnforced && (
            <div className="sad-warning">
              <span className="sad-warning-icon">⚠️</span>
              This action targets a location <strong>outside the project directory</strong>. Approval is mandatory and cannot be saved as automatic.
            </div>
          )}

          {isExternal && !request.boundaryEnforced && (
            <div className="sad-warning">
              <span className="sad-warning-icon">🌐</span>
              This action reaches an external system. It cannot be set to auto-approve globally — only manually per-agent.
            </div>
          )}

          <div className="sad-reason">{request.reason}</div>
        </div>

        <div className="sad-actions">
          <button
            className="sad-btn sad-btn-deny"
            onClick={() => onDecision('denied', false)}
          >
            Deny
          </button>

          <button
            className="sad-btn sad-btn-approve"
            onClick={() => onDecision('approved', false)}
          >
            Approve Once
          </button>

          {canAutoApprove && (
            <button
              className="sad-btn sad-btn-auto"
              onClick={() => onDecision('approved', true)}
              title="Approve now and set to auto-approve for future actions"
            >
              Always Allow
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
