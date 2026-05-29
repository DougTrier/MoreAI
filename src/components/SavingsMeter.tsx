// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * SavingsMeter.tsx — Total Savings card in the app header
 * =========================================================
 * Green card sitting left of the donation buttons.
 * Shows "Total Savings" + all-time ROI estimate.
 * "Proof" button opens the full Work Ledger popup.
 */

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './SavingsMeter.css';

interface WorkLedgerSummary {
  roi_estimate_usd: number;
  total_cost_usd_all_time: number;
  success_count: number;
  estimated_hours_saved: number;
}

interface Props {
  onDetails: () => void;
}

export default function SavingsMeter({ onDetails }: Props) {
  const { t } = useTranslation();
  const [data, setData] = useState<WorkLedgerSummary | null>(null);

  useEffect(() => {
    invoke<WorkLedgerSummary>('get_work_ledger_summary', { period: 'all' })
      .then(setData)
      .catch(() => { /* silently skip — no runs yet */ });
  }, []);

  const saved = data?.roi_estimate_usd ?? 0;

  const fmtUsd = (n: number) =>
    n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M`
    : n >= 1_000   ? `$${(n / 1_000).toFixed(1)}K`
    : `$${n.toFixed(0)}`;

  return (
    <div className="savings-meter">
      <div className="savings-meter__label">{t('savings.label', 'Total Savings')}</div>
      <div className="savings-meter__amount">{fmtUsd(saved)}</div>
      <button
        className="savings-meter__proof-btn"
        onClick={onDetails}
        title="PROOF — see the run-by-run ledger of every AI task, token count, and estimated cost saved vs. commercial alternatives"
      >
        {t('savings.proof', 'Proof')}
      </button>
    </div>
  );
}
