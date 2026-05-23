// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
import React from 'react';
import './RoutingModeSelector.css';
import { useTranslation } from '../i18n';

export type RoutingMode = 'fast' | 'cheapest' | 'best_quality' | 'local_only' | 'balanced' | 'consensus' | 'red_team';

interface RoutingModeSelectorProps {
  value: RoutingMode;
  onChange: (mode: RoutingMode) => void;
  compact?: boolean;
}

const MODES: { id: RoutingMode; icon: string; labelKey: string; labelDefault: string; shortLabel: string; tipKey: string; tipDefault: string }[] = [
  { id: 'fast',        icon: '⚡', labelKey: 'routing.label_fast',        labelDefault: 'Fast',      shortLabel: 'Fast',    tipKey: 'routing.tip_fast',        tipDefault: 'Lowest latency model' },
  { id: 'balanced',    icon: '⚖', labelKey: 'routing.label_balanced',    labelDefault: 'Balance',   shortLabel: 'Bal',     tipKey: 'routing.tip_balanced',    tipDefault: 'Harmonic mean of speed + quality + cost' },
  { id: 'best_quality',icon: '★', labelKey: 'routing.label_best_quality',labelDefault: 'Quality',   shortLabel: 'Best',    tipKey: 'routing.tip_best_quality',tipDefault: 'Highest reasoning quality' },
  { id: 'local_only',  icon: '🖥', labelKey: 'routing.label_local_only',  labelDefault: 'Local',     shortLabel: 'Local',   tipKey: 'routing.tip_local_only',  tipDefault: 'Local models only — zero internet (AI-13)' },
  { id: 'cheapest',    icon: '💰', labelKey: 'routing.label_cheapest',    labelDefault: 'Cheap',     shortLabel: 'Cheap',   tipKey: 'routing.tip_cheapest',    tipDefault: 'Lowest cost model' },
  { id: 'consensus',   icon: '🤝', labelKey: 'routing.label_consensus',   labelDefault: 'Consensus', shortLabel: 'Con',     tipKey: 'routing.tip_consensus',   tipDefault: 'Top 3–5 models agree' },
  { id: 'red_team',    icon: '🔴', labelKey: 'routing.label_red_team',    labelDefault: 'RedTeam',   shortLabel: 'Red',     tipKey: 'routing.tip_red_team',    tipDefault: 'High-variance adversarial models' },
];

export const RoutingModeSelector: React.FC<RoutingModeSelectorProps> = ({
  value,
  onChange,
  compact = false,
}) => {
  const { t } = useTranslation();
  return (
    <div className={`routing-mode-selector ${compact ? 'compact' : ''}`} role="toolbar" aria-label={t('routing.toolbar_label', 'Routing mode')}>
      {MODES.map((m) => (
        <button
          key={m.id}
          className={`routing-btn ${value === m.id ? 'active' : ''}`}
          title={t(m.tipKey, m.tipDefault)}
          onClick={() => onChange(m.id)}
          aria-pressed={value === m.id}
        >
          <span className="routing-icon">{m.icon}</span>
          {compact
            ? <span className="routing-sublabel">{m.shortLabel}</span>
            : <span className="routing-label">{t(m.labelKey, m.labelDefault)}</span>
          }
        </button>
      ))}
    </div>
  );
};

export default RoutingModeSelector;

