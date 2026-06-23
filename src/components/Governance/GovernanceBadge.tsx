// Intentionally retained: dormant component pending future phase.
// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * GovernanceBadge.tsx - Universal Trier OS Governance Pack
 * =========================================================
 * Small color-coded shield in the app header indicating trust posture.
 * Click opens Settings > Governance.
 */

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './GovernanceBadge.css';
import { useTranslation } from '../../i18n';

type Posture = 'high' | 'medium' | 'low' | 'unknown';

const PALETTE: Record<Posture, { color: string }> = {
  high:    { color: '#10b981' },
  medium:  { color: '#f59e0b' },
  low:     { color: '#ef4444' },
  unknown: { color: '#9a9aa8' },
};

interface Props { onClick?: () => void; }

export default function GovernanceBadge({ onClick }: Props) {
  const { t } = useTranslation();
  const [posture, setPosture] = useState<Posture>('unknown');

  useEffect(() => {
    invoke<string>('get_trust_posture')
      .then((p) => setPosture((p as Posture) ?? 'unknown'))
      .catch(() => setPosture('unknown'));
  }, []);

  const LABELS: Record<Posture, string> = {
    high:    t('govbadge.label_high', 'Governance: full'),
    medium:  t('govbadge.label_medium', 'Governance: reduced'),
    low:     t('govbadge.label_low', 'Governance: minimal'),
    unknown: t('govbadge.label_unknown', 'Governance: not verified'),
  };

  const p = PALETTE[posture];
  const label = LABELS[posture];

  return (
    <button
      className="gov-badge"
      data-testid={`gov-badge-${posture}`}
      onClick={onClick}
      title={label}
      aria-label={label}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill={p.color} aria-hidden="true">
        <path d="M12 2L4 5v6c0 5.5 3.5 10.5 8 11 4.5-.5 8-5.5 8-11V5l-8-3z" />
      </svg>
    </button>
  );
}
