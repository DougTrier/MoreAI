// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useTranslation } from '../i18n';
import './GuidedModeBar.css';

interface Props {
  step: 1 | 2 | 3;
  onExit: () => void;
}

const STEPS = [
  { n: 1, label: 'Describe your goal' },
  { n: 2, label: 'Review the response' },
  { n: 3, label: 'Running…' },
];

export default function GuidedModeBar({ step, onExit }: Props) {
  const { t } = useTranslation();
  return (
    <div className="guided-bar">
      <div className="guided-bar-steps">
        {STEPS.map(s => (
          <div
            key={s.n}
            className={`guided-step ${step === s.n ? 'guided-step--active' : step > s.n ? 'guided-step--done' : ''}`}
          >
            <span className="guided-step-num">
              {step > s.n ? '✓' : s.n}
            </span>
            <span className="guided-step-label">{s.label}</span>
            {s.n < STEPS.length && <span className="guided-step-sep">›</span>}
          </div>
        ))}
      </div>
      <button className="guided-bar-exit" onClick={onExit} title={t('guided.exit', 'Exit Guided Mode')}>
        {t('guided.exit', 'Exit Guided Mode')}
      </button>
    </div>
  );
}

