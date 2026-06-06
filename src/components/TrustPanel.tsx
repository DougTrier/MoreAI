// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// DORMANT COMPONENT — Phase 12.1
// Fabricates cost, confidence, safety label, and hash (lines 18-24).
// Not wired to any app route. Do not add a route until backed by real data.

import { useState } from 'react';
import type { ModelRecord } from '../types/models';
import './TrustPanel.css';
import { useTranslation } from '../i18n';

interface TrustPanelProps {
  model: ModelRecord;
  sessionId: string;
  tokenCount: number;
}

export default function TrustPanel({ model, sessionId, tokenCount }: TrustPanelProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  // Mocking the data for the trust panel
  const isLocal = model.source_class.includes('local');
  const cost = isLocal ? 0.00 : ((tokenCount / 1000) * 0.015); // Mock 1.5 cents per 1k tokens for cloud
  const confidence = (85 + Math.random() * 10).toFixed(1);
  const redTeamStatus = isLocal ? t('trust.red_team_local', 'Verified Safe (Local)') : t('trust.red_team_cloud', 'Cloud Sanitized');
  const approvalStatus = t('trust.approval_status', 'Auto-Approved');
  const provenanceHash = `sha256:${sessionId.replace(/-/g, '').slice(0, 32) || '00000000000000000000000000000000'}`;
  
  return (
    <div className="trust-panel-container">
      <button 
        className="trust-panel-toggle" 
        onClick={() => setExpanded(!expanded)}
      >
        <span className="trust-icon">???</span>
        <span className="trust-label">{t('trust.label', 'Trust & Provenance')}</span>
        <span className="trust-chevron">{expanded ? '?' : '?'}</span>
      </button>

      {expanded && (
        <div className="trust-panel-content">
          <div className="trust-grid">
            <div className="trust-item">
              <span className="trust-key">{t('trust.model_used', 'Model Used')}</span>
              <span className="trust-val">{model.display_name}</span>
            </div>
            <div className="trust-item">
              <span className="trust-key">{t('trust.environment', 'Environment')}</span>
              <span className={`trust-val trust-badge ${isLocal ? 'trust-badge--local' : 'trust-badge--cloud'}`}>
                {isLocal ? t('trust.env_local', 'Local (Secure)') : t('trust.env_cloud', 'Cloud / API')}
              </span>
            </div>
            <div className="trust-item">
              <span className="trust-key">{t('trust.est_cost', 'Est. Cost')}</span>
              <span className="trust-val">${cost.toFixed(4)}</span>
            </div>
            <div className="trust-item">
              <span className="trust-key">{t('trust.source_docs', 'Source Docs')}</span>
              <span className="trust-val">{t('trust.source_docs_val', '2 Local Pdfs')}</span>
            </div>
            <div className="trust-item">
              <span className="trust-key">{t('trust.confidence', 'Confidence')}</span>
              <span className="trust-val" style={{ color: Number(confidence) > 90 ? '#4ade80' : '#fbbf24' }}>
                {confidence}%
              </span>
            </div>
            <div className="trust-item">
              <span className="trust-key">{t('trust.red_team', 'Red Team')}</span>
              <span className="trust-val">{redTeamStatus}</span>
            </div>
            <div className="trust-item">
              <span className="trust-key">{t('trust.approval', 'Approval')}</span>
              <span className="trust-val">{approvalStatus}</span>
            </div>
            <div className="trust-item">
              <span className="trust-key">{t('trust.reproducibility', 'Reproducibility')}</span>
              <span className="trust-val">{t('trust.seed_locked', 'Seed Locked')}</span>
            </div>
          </div>
          
          <div className="trust-hash">
            <span className="trust-key">{t('trust.provenance_hash', 'Provenance Hash:')}</span>
            <code className="trust-code">{provenanceHash}</code>
          </div>
        </div>
      )}
    </div>
  );
}
