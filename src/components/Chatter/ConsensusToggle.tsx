// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './ConsensusToggle.css';
import { useTranslation } from '../../i18n';

export interface UserModelProfile {
  id: string;
  name: string;
  description: string | null;
  models_json: string;
}

export interface ConsensusOptions {
  verifiedOnly: boolean;
  conservativeMode: boolean;
}

export interface ConsensusToggleProps {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  selectedProfileId: string | null;
  onProfileSelect: (profileId: string | null) => void;
  options: ConsensusOptions;
  onOptionsChange: (options: ConsensusOptions) => void;
}

export function ConsensusToggle({
  enabled,
  onToggle,
  selectedProfileId,
  onProfileSelect,
  options,
  onOptionsChange
}: ConsensusToggleProps) {
  const { t } = useTranslation();
  const [showOptions, setShowOptions] = useState(false);
  const [profiles, setProfiles] = useState<UserModelProfile[]>([]);

  useEffect(() => {
    invoke('list_model_profiles').then((res) => {
      const p = res as UserModelProfile[];
      setProfiles(p);
      if (p.length > 0 && !selectedProfileId) {
        onProfileSelect(p[0].id);
      }
    }).catch(console.error);
  }, []);

  const selectedProfile = profiles.find(p => p.id === selectedProfileId);

  return (
    <div className="consensus-toggle-container">
      {showOptions && enabled && (
        <div className="consensus-profile-selector">
          <div className="consensus-selector-title">{t('contog.select_profile', 'Select Model Profile (Arbiter: Llama-3.1-8B)')}</div>
          {profiles.map(p => (
            <button 
              key={p.id}
              className={`consensus-profile-option ${selectedProfileId === p.id ? 'selected' : ''}`}
              onClick={() => { onProfileSelect(p.id); setShowOptions(false); }}
              title={p.description || ''}
            >
              {p.name} <br/>
              <span className="consensus-models-hint">
                 {JSON.parse(p.models_json).join(' · ')}
              </span>
            </button>
          ))}
          <div className="consensus-options-panel">
            <label className="consensus-option-checkbox">
              <input 
                type="checkbox" 
                checked={options.verifiedOnly} 
                onChange={e => onOptionsChange({...options, verifiedOnly: e.target.checked})} 
              />
              {t('contog.verified_only', 'Verified-Only')} <span className="consensus-option-hint">({t('contog.verified_only_hint', 'Drops 3rd party API models')})</span>
            </label>
            <label className="consensus-option-checkbox">
              <input 
                type="checkbox" 
                checked={options.conservativeMode} 
                onChange={e => onOptionsChange({...options, conservativeMode: e.target.checked})} 
              />
              {t('contog.conservative_mode', 'Conservative Mode')} <span className="consensus-option-hint">({t('contog.conservative_mode_hint', 'Stricter sufficient score cutoff')})</span>
            </label>
          </div>
        </div>
      )}
      
      <button 
        className={`consensus-toggle-btn ${enabled ? 'active' : ''}`}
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
          className="consensus-toggle-icon" 
          viewBox="0 0 24 24" 
          fill="none" 
          stroke="currentColor" 
          strokeWidth="2" 
          strokeLinecap="round" 
          strokeLinejoin="round"
        >
          <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
          <polyline points="3.29 7 12 12 20.71 7" />
          <line x1="12" y1="22" x2="12" y2="12" />
        </svg>
        {enabled ? `${t('contog.synthesize', 'Synthesize')}: ${selectedProfile?.name || t('contog.default', 'Default')}` : `+ ${t('contog.consensus', 'Consensus')}`}
        {enabled && (
            <span className="consensus-dismiss-hint" onClick={(e) => { e.stopPropagation(); onToggle(false); setShowOptions(false); }}>
                (×)
            </span>
        )}
      </button>
    </div>
  );
}
