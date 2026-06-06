// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState } from 'react';
import './CriticToggle.css';
import { useTranslation } from '../../i18n';

export type CriticMode = 'adversarial' | 'constructive' | 'balanced';

export interface CriticToggleProps {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  mode: CriticMode;
  onModeChange: (mode: CriticMode) => void;
}

/**
 * CriticToggle.tsx — Agent Chatter Protocol
 * =========================================
 * Floating action toggle to wrap an outgoing prompt with a critic role pass.
 */
export function CriticToggle({
  enabled,
  onToggle,
  mode,
  onModeChange
}: CriticToggleProps) {
  const { t } = useTranslation();
  const [showOptions, setShowOptions] = useState(false);

  return (
    <div className="critic-toggle-container">
      {showOptions && enabled && (
        <div className="critic-mode-selector">
          <button
            className={`critic-mode-option ${mode === 'constructive' ? 'selected' : ''}`}
            onClick={() => { onModeChange('constructive'); setShowOptions(false); }}
          >
            {t('critog.constructive', 'Constructive Critic')}
          </button>
          <button
            className={`critic-mode-option ${mode === 'balanced' ? 'selected' : ''}`}
            onClick={() => { onModeChange('balanced'); setShowOptions(false); }}
          >
            {t('critog.balanced', 'Balanced Review')}
          </button>
          <button
            className={`critic-mode-option ${mode === 'adversarial' ? 'selected' : ''}`}
            onClick={() => { onModeChange('adversarial'); setShowOptions(false); }}
          >
            {t('critog.adversarial', 'Adversarial Challenge')}
          </button>
        </div>
      )}
      
      <button 
        className={`critic-toggle-btn ${enabled ? 'active' : ''}`}
        onClick={() => {
          if (enabled) {
            setShowOptions(!showOptions);
          } else {
            onToggle(true);
            setShowOptions(true);
          }
        }}
        onDoubleClick={() => {
            onToggle(false);
            setShowOptions(false);
        }}
      >
        <svg 
          className="critic-toggle-icon" 
          viewBox="0 0 24 24" 
          fill="none" 
          stroke="currentColor" 
          strokeWidth="2" 
          strokeLinecap="round" 
          strokeLinejoin="round"
        >
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
        {enabled ? `${t('critog.critic_label', 'Critic')}: ${mode}` : `+ ${t('critog.add_critic', 'Add Critic')}`}
        {enabled && (
            <span className="critic-dismiss-hint" onClick={(e) => { e.stopPropagation(); onToggle(false); setShowOptions(false); }}>
                (×)
            </span>
        )}
      </button>
    </div>
  );
}
