// Copyright © 2026 Doug Trier / Trier OS. MIT License.

/**
 * CodeBrainExplorationUI.tsx — Bandit Exploration and Variant DAG
 * ===============================================================
 * UI components for toggling explore mode, experimental tracking, and forks.
 */

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

// Stub translation hook
function useTranslation() {
  return {
    t: (key: string) => {
      const keys: Record<string, string> = {
        'code_brain.explore.mode_toggle': 'Explore / Proven Mode',
        'code_brain.explore.experimental_badge': 'EXPERIMENTAL — limited data, high potential',
        'code_brain.explore.unrecognized_prompt': 'Unrecognized pattern detected',
        'code_brain.explore.track_dialog': 'Track this pattern?',
        'code_brain.explore.author_form_title': 'Pattern Author Naming',
        'code_brain.variant.dag_label': 'Variant Chain',
        'code_brain.variant.fork_justification': 'Fork constraint justification...',
        'code_brain.variant.create_fork': 'Create Fork',
      };
      return keys[key] || key;
    }
  };
}

export function CodeBrainExplorationHeader() {
  const { t } = useTranslation();
  const [isExploreMode, setIsExploreMode] = useState(false);

  return (
    <div className="exploration-header">
      <label className="toggle-switch">
        <input 
          type="checkbox" 
          checked={isExploreMode} 
          onChange={e => setIsExploreMode(e.target.checked)} 
        />
        <span>{t('code_brain.explore.mode_toggle')}</span>
      </label>
      
      {isExploreMode && <span className="badge-explore">UCB Scoring Active</span>}
    </div>
  );
}

export function ExperimentalTrackingPrompt({ onTrack }: { onTrack: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="experimental-tracking">
      <p>{t('code_brain.explore.unrecognized_prompt')}</p>
      <button onClick={onTrack}>{t('code_brain.explore.track_dialog')}</button>
    </div>
  );
}

export function VariantChainTree({ parentId }: { parentId: string }) {
  const { t } = useTranslation();
  const [justification, setJustification] = useState('');

  const handleFork = async () => {
    try {
      await invoke('create_justified_fork', {
        parentFingerprint: parentId,
        childFingerprint: `variant-${Date.now()}`,
        constraintJustification: justification,
        authorId: null
      });
      setJustification('');
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="variant-chain-dag">
      <h3>{t('code_brain.variant.dag_label')}</h3>
      {/* Visual DAG placeholder */}
      <div className="tree-visualizer">[ {parentId} ] --&gt; ... </div>
      
      <div className="fork-controls">
        <input 
          type="text" 
          placeholder={t('code_brain.variant.fork_justification')} 
          value={justification}
          onChange={e => setJustification(e.target.value)}
        />
        <button onClick={handleFork}>{t('code_brain.variant.create_fork')}</button>
      </div>
    </div>
  );
}

