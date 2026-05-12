// Copyright © 2026 Doug Trier / Trier OS. MIT License.

/**
 * CodeBrainTab.tsx — Trade-off matrix and code autocomplete UI
 * =============================================================
 * Surfaces Code Brain solutions using the translation hook for 
 * Arabic, Chinese, German, etc.
 */

import { useState } from 'react';

// Stub translation hook
function useTranslation() {
  return {
    t: (key: string) => {
      const keys: Record<string, string> = {
        'code_brain.search_placeholder': 'Search solutions...',
        'code_brain.tier_label': 'Tier',
        'code_brain.lifecycle_badge': 'Status',
        'code_brain.matrix_simplicity': 'Simplicity',
        'code_brain.matrix_robustness': 'Robustness',
        'code_brain.matrix_bundle_size': 'Bundle Size',
        'code_brain.matrix_dx': 'DX',
        'code_brain.matrix_type_safety': 'Type Safety',
        'code_brain.matrix_testability': 'Testability',
        'code_brain.slider_custom_weights': 'Based on your weights',
      };
      return keys[key] || key;
    }
  };
}

export function CodeBrainTab() {
  const { t } = useTranslation();
  const [useCustomWeights, _setUseCustomWeights] = useState(false);

  return (
    <div className="code-brain-tab">
      <input type="text" placeholder={t('code_brain.search_placeholder')} />
      
      <div className="matrix-headers">
        <span>{t('code_brain.matrix_simplicity')}</span>
        <span>{t('code_brain.matrix_robustness')}</span>
        <span>{t('code_brain.matrix_bundle_size')}</span>
        <span>{t('code_brain.matrix_dx')}</span>
        <span>{t('code_brain.matrix_type_safety')}</span>
        <span>{t('code_brain.matrix_testability')}</span>
      </div>

      {useCustomWeights && (
        <div className="custom-weights-banner">
          {t('code_brain.slider_custom_weights')}
        </div>
      )}

      {/* Other UI elements... */}
    </div>
  );
}

interface AutocompletePattern { id: string; fingerprint: string; hit_count: number; }

export function CodeBrainAutocompleteOverlay({ patterns }: { patterns: AutocompletePattern[] }) {
  if (!patterns || patterns.length === 0) return null;

  return (
    <div className="code-brain-autocomplete-overlay">
      <h3>Suggested Patterns</h3>
      {patterns.slice(0, 3).map(p => (
        <div key={p.id} className="pattern-suggestion">
          <span>{p.fingerprint}</span>
          <span>Success: {p.hit_count} hits</span>
          <button>Copy skeleton</button>
        </div>
      ))}
    </div>
  );
}

