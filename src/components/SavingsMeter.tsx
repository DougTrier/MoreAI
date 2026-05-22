// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * SavingsMeter.tsx — Compact header savings widget
 * ==================================================
 * Shows the all-time savings estimate in the app header,
 * physically next to the donation buttons so users see the
 * value proof before they see the ask.
 *
 * Loads once on mount via get_work_ledger_summary({ period: "all" }).
 * Clicking "Details →" navigates to the Work Ledger tab.
 */

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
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
  const [data, setData]       = useState<WorkLedgerSummary | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    invoke<WorkLedgerSummary>('get_work_ledger_summary', { period: 'all' })
      .then(setData)
      .catch(() => { /* silently skip — no runs yet */ });
  }, []);

  const saved  = data?.roi_estimate_usd ?? 0;
  const spent  = data?.total_cost_usd_all_time ?? 0;
  const ratio  = spent > 0 ? Math.round(saved / spent) : 0;
  const hours  = data?.estimated_hours_saved ?? 0;

  const fmtUsd = (n: number) =>
    n >= 1000
      ? `$${(n / 1000).toFixed(1)}K`
      : `$${n.toFixed(0)}`;

  return (
    <div
      className={`savings-meter${expanded ? ' savings-meter--expanded' : ''}`}
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
    >
      {/* ── Collapsed: one-line badge ── */}
      <div className="savings-meter__badge">
        <span className="savings-meter__icon">💰</span>
        <span className="savings-meter__amount">
          Saved&nbsp;<strong>{saved > 0 ? fmtUsd(saved) : '$0'}</strong>
        </span>
        {ratio > 0 && (
          <span className="savings-meter__ratio">{ratio}×</span>
        )}
      </div>

      {/* ── Expanded: tooltip with breakdown + CTA ── */}
      {expanded && (
        <div className="savings-meter__tooltip">
          <div className="savings-meter__tooltip-row">
            <span className="savings-meter__tooltip-label">Estimated savings</span>
            <span className="savings-meter__tooltip-val savings-meter__tooltip-val--green">
              {fmtUsd(saved)}
            </span>
          </div>
          <div className="savings-meter__tooltip-row">
            <span className="savings-meter__tooltip-label">API spent</span>
            <span className="savings-meter__tooltip-val">${spent.toFixed(2)}</span>
          </div>
          {ratio > 0 && (
            <div className="savings-meter__tooltip-row">
              <span className="savings-meter__tooltip-label">Return on spend</span>
              <span className="savings-meter__tooltip-val savings-meter__tooltip-val--cyan">
                {ratio}×
              </span>
            </div>
          )}
          <div className="savings-meter__tooltip-row">
            <span className="savings-meter__tooltip-label">Time saved</span>
            <span className="savings-meter__tooltip-val">
              {hours >= 1 ? `${hours.toFixed(1)} hrs` : `${Math.round(hours * 60)} min`}
            </span>
          </div>
          <div className="savings-meter__tooltip-basis">
            {data?.success_count ?? 0} accepted runs · $150/hr · 15 min/task est.
          </div>
          <button className="savings-meter__details-btn" onClick={onDetails}>
            Full breakdown →
          </button>
        </div>
      )}
    </div>
  );
}
