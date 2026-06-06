// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useTranslation } from '../i18n';
import './ProgressiveToggle.css';

export type Mode = 'sketch' | 'studio';

interface Props {
  mode: Mode;
  onChange: (mode: Mode) => void;
  label?: string;
}

export default function ProgressiveToggle({ mode, onChange, label }: Props) {
  const { t } = useTranslation();
  const resolvedLabel = label ?? t('toggle.mode', 'Mode');
  return (
    <div className="pt-wrapper">
      {resolvedLabel && <span className="pt-label">{resolvedLabel}:</span>}
      <div className="pt-pill">
        <button
          style={{
            background: mode === 'sketch' ? 'var(--color-accent)' : 'transparent',
            color: mode === 'sketch' ? '#fff' : 'rgba(255,255,255,0.6)',
            border: 'none', padding: '4px 12px', borderRadius: 14, fontSize: 11, fontWeight: 'bold', cursor: 'pointer', transition: 'all 0.2s'
          }}
          onClick={() => onChange('sketch')}
        >
          {t('toggle.sketch', 'Sketch')}
        </button>
        <button
          style={{
            background: mode === 'studio' ? 'var(--color-accent)' : 'transparent',
            color: mode === 'studio' ? '#fff' : 'rgba(255,255,255,0.6)',
            border: 'none', padding: '4px 12px', borderRadius: 14, fontSize: 11, fontWeight: 'bold', cursor: 'pointer', transition: 'all 0.2s'
          }}
          onClick={() => onChange('studio')}
        >
          {t('toggle.studio', 'Studio')}
        </button>
      </div>
    </div>
  );
}
