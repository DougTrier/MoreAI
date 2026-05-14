// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './RiskAssessmentBadge.css';
import { useTranslation } from '../i18n';

interface RiskFactor {
  category: string;
  severity: string;
  description: string;
  mitigation: string | null;
}

interface RiskAssessment {
  id: string;
  overall_risk_score: number;
  risk_level: 'low' | 'medium' | 'high' | 'critical';
  factors: RiskFactor[];
  recommended_action: string;
  estimated_cost_usd: number;
  estimated_duration_secs: number;
  assessed_at: string;
}

interface RiskAssessmentBadgeProps {
  modelIds: string[];
  taskType?: string;
  estimatedSteps?: number;
  onCriticalBlock?: (assessment: RiskAssessment) => void;
}

const RISK_COLORS: Record<string, string> = {
  low: '#6fcf97',
  medium: '#f2994a',
  high: '#eb5757',
  critical: '#ff2d55',
};

const RISK_ICONS: Record<string, string> = {
  low: '🟢',
  medium: '🟡',
  high: '🔴',
  critical: '🚨',
};

export const RiskAssessmentBadge: React.FC<RiskAssessmentBadgeProps> = ({
  modelIds,
  taskType,
  estimatedSteps,
  onCriticalBlock,
}) => {
  const { t } = useTranslation();
  const [assessment, setAssessment] = useState<RiskAssessment | null>(null);
  const [showPanel, setShowPanel] = useState(false);

  const assess = useCallback(() => {
    if (!modelIds.length) return;
    invoke<RiskAssessment>('assess_pre_execution_risk', {
      input: {
        workflow_id: null,
        plan_json: null,
        model_ids: modelIds,
        estimated_steps: estimatedSteps ?? null,
        estimated_tokens: null,
        task_type: taskType ?? null,
      },
    })
      .then((result) => {
        setAssessment(result);
        if (result.risk_level === 'critical') {
          onCriticalBlock?.(result);
          setShowPanel(true);
        }
      })
      .catch(console.error);
  }, [modelIds, taskType, estimatedSteps, onCriticalBlock]);

  useEffect(() => {
    const timer = setTimeout(assess, 600);
    return () => clearTimeout(timer);
  }, [assess]);

  if (!assessment) return null;

  const color = RISK_COLORS[assessment.risk_level] ?? '#888';
  const icon = RISK_ICONS[assessment.risk_level] ?? '⚪';

  return (
    <div className="risk-badge-wrapper">
      <button
        className={`risk-badge risk-${assessment.risk_level}`}
        style={{ borderColor: color, color }}
        onClick={() => setShowPanel(!showPanel)}
        title={`${t('riskbadge.risk_label', 'Risk')}: ${assessment.risk_level} — ${t('riskbadge.click_details', 'click for details')}`}
        aria-label={`${t('riskbadge.pre_exec_risk', 'Pre-execution risk')}: ${assessment.risk_level}`}
      >
        <span>{icon}</span>
        <span className="risk-label">{assessment.risk_level.toUpperCase()}</span>
      </button>

      {showPanel && (
        <div className="risk-panel">
          <div className="risk-panel-header">
            <span>{t('riskbadge.panel_title', 'Pre-Execution Risk Assessment')}</span>
            <button className="risk-panel-close" onClick={() => setShowPanel(false)}>✕</button>
          </div>
          <div className="risk-panel-score">
            <span>{t('riskbadge.score', 'Score')}: {(assessment.overall_risk_score * 100).toFixed(0)}%</span>
            <span>{t('riskbadge.est_cost', 'Est. cost')}: ${assessment.estimated_cost_usd.toFixed(3)}</span>
            <span>{t('riskbadge.est_duration', 'Est. duration')}: {assessment.estimated_duration_secs}s</span>
          </div>
          {assessment.recommended_action && (
            <div className="risk-recommendation">{assessment.recommended_action}</div>
          )}
          {assessment.factors.length > 0 && (
            <div className="risk-issues">
              {assessment.factors.map((f, i) => (
                <div key={i} className={`risk-issue severity-${f.severity}`}>
                  <div className="risk-issue-type">{f.category.replace(/_/g, ' ')}</div>
                  <div className="risk-issue-desc">{f.description}</div>
                  {f.mitigation && (
                    <div className="risk-issue-mitigation">→ {f.mitigation}</div>
                  )}
                </div>
              ))}
            </div>
          )}
          {assessment.risk_level === 'critical' && (
            <div className="risk-critical-warning">
              ⚠ {t('riskbadge.critical_warning', 'This run is predicted to fail or incur significant cost. Review mitigations before proceeding.')}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default RiskAssessmentBadge;

