// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState } from 'react';
import './ConsensusPanel.css';
import { useTranslation } from '../i18n';

export interface ModelAttribution {
  model_id: string;
  contribution_summary: string;
}

export interface ConsensusResult {
  agreed_points: string[];
  disagreements: string[];
  practical_answer: string;
  creative_answer: string;
  safe_answer: string;
  confidence_score: number;
  attributions: ModelAttribution[];
}

interface ConsensusPanelProps {
  result: ConsensusResult;
  onClose?: () => void;
}

export function ConsensusPanel({ result, onClose }: ConsensusPanelProps) {
  const { t } = useTranslation();
  const [expandedSection, setExpandedSection] = useState<'practical' | 'creative' | 'safe'>('practical');

  return (
    <div className="consensus-panel">
      <div className="consensus-panel-header">
        <div className="consensus-panel-title">
          <h3>{t('conspanel.title', 'Judge Synthesis')}</h3>
          <div className="consensus-score-bar">
            <div className="consensus-score-fill" style={{ width: `${result.confidence_score * 100}%` }} />
            <span className="consensus-score-text">{(result.confidence_score * 100).toFixed(0)}% {t('conspanel.confidence', 'Confidence')}</span>
          </div>
        </div>
        {onClose && <button className="consensus-close-btn" onClick={onClose}>✕</button>}
      </div>

      <div className="consensus-panel-body">
        <div className="consensus-section">
          <h4>{t('conspanel.agreements', 'Agreements')}</h4>
          <ul>
            {result.agreed_points.map((pt, i) => <li key={i}>{pt}</li>)}
          </ul>
        </div>

        {result.disagreements.length > 0 && (
          <div className="consensus-section divergences">
            <h4>{t('conspanel.divergences', 'Divergences')}</h4>
            <ul>
              {result.disagreements.map((pt, i) => <li key={i}>{pt}</li>)}
            </ul>
          </div>
        )}

        <div className="consensus-tabs">
          <button className={expandedSection === 'practical' ? 'active' : ''} onClick={() => setExpandedSection('practical')}>{t('conspanel.practical', 'Practical')}</button>
          <button className={expandedSection === 'creative' ? 'active' : ''} onClick={() => setExpandedSection('creative')}>{t('conspanel.creative', 'Creative')}</button>
          <button className={expandedSection === 'safe' ? 'active' : ''} onClick={() => setExpandedSection('safe')}>{t('conspanel.safest', 'Safest')}</button>
        </div>

        <div className="consensus-tab-content">
          {expandedSection === 'practical' && <p>{result.practical_answer}</p>}
          {expandedSection === 'creative' && <p>{result.creative_answer}</p>}
          {expandedSection === 'safe' && <p>{result.safe_answer}</p>}
        </div>

        <div className="consensus-section attributions">
          <h4>{t('conspanel.model_attributions', 'Model Attributions')}</h4>
          <div className="consensus-chips">
            {result.attributions.map((attr, i) => (
              <div key={i} className="consensus-chip" title={attr.contribution_summary}>
                <span className="consensus-chip-id">{attr.model_id}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

