// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';

interface TokenStats {
  tokens_in:     number;
  tokens_out:    number;
  cost_usd:      number;
  session_count: number;
}

function fmt(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(1) + 'K';
  return String(n);
}

export default function LiveTokenMeters() {
  const { t } = useTranslation();
  const [stats, setStats] = useState<TokenStats>({ tokens_in: 0, tokens_out: 0, cost_usd: 0, session_count: 0 });
  const [flash, setFlash] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const s = await invoke<TokenStats>('get_live_token_stats');
      setStats(s);
      setFlash(true);
      setTimeout(() => setFlash(false), 600);
    } catch {
      // silently ignore — meters just stay at last value
    }
  }, []);

  useEffect(() => {
    refresh();
    const unsub1 = listen('metrics:end',      () => refresh());
    const unsub2 = listen('session:updated',  () => refresh());
    return () => { unsub1.then(u => u()); unsub2.then(u => u()); };
  }, [refresh]);

  return (
    <div className={`live-token-meters${flash ? ' live-token-meters--flash' : ''}`} title={t('tokens.title', "Today's token usage and estimated cost")}>
      <div className="ltm-item ltm-in" title={t('tokens.titleIn', 'Tokens sent (input)')}>
        <span className="ltm-icon">↑</span>
        <span className="ltm-value">{fmt(stats.tokens_in)}</span>
        <span className="ltm-label">{t('tokens.labelIn', 'in')}</span>
      </div>
      <div className="ltm-divider" />
      <div className="ltm-item ltm-out" title={t('tokens.titleOut', 'Tokens received (output)')}>
        <span className="ltm-icon">↓</span>
        <span className="ltm-value">{fmt(stats.tokens_out)}</span>
        <span className="ltm-label">{t('tokens.labelOut', 'out')}</span>
      </div>
      <div className="ltm-divider" />
      <div className="ltm-item ltm-cost" title={t('tokens.titleCost', 'Estimated cost (online models only)')}>
        <span className="ltm-icon">$</span>
        <span className="ltm-value">{stats.cost_usd < 0.01 ? stats.cost_usd.toFixed(4) : stats.cost_usd.toFixed(2)}</span>
      </div>
      <div className="ltm-divider" />
      <div className="ltm-item ltm-sessions" title={t('tokens.titleSessions', 'Sessions today')}>
        <span className="ltm-icon">◈</span>
        <span className="ltm-value">{stats.session_count}</span>
        <span className="ltm-label">{t('tokens.labelRuns', 'runs')}</span>
      </div>
    </div>
  );
}

