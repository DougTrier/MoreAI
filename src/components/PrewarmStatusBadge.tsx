// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './PrewarmStatusBadge.css';
import { useTranslation } from '../i18n';

interface PrewarmStatus {
  models_prewarmed: string[];
  kb_chunks_prefetched: number;
  workflow_assets_queued: number;
  last_prewarm_at: string | null;
  enabled: boolean;
}

export const PrewarmStatusBadge: React.FC = () => {
  const { t } = useTranslation();
  const [status, setStatus] = useState<PrewarmStatus | null>(null);

  useEffect(() => {
    invoke<PrewarmStatus>('get_prewarming_status').then(setStatus).catch(console.error);
    const interval = setInterval(() => {
      invoke<PrewarmStatus>('get_prewarming_status').then(setStatus).catch(console.error);
    }, 30_000);
    return () => clearInterval(interval);
  }, []);

  if (!status || !status.enabled) return null;

  const hasData =
    status.models_prewarmed.length > 0 ||
    status.kb_chunks_prefetched > 0 ||
    status.workflow_assets_queued > 0;

  if (!hasData) return null;

  return (
    <div className="prewarm-badge" title={`${t('prewarm.prewarmed', 'Prewarmed')}: ${status.models_prewarmed.length} ${t('prewarm.models', 'models')}, ${status.kb_chunks_prefetched} ${t('prewarm.kb_chunks', 'KB chunks')}, ${status.workflow_assets_queued} ${t('prewarm.workflow_assets', 'workflow assets')}`}>
      <span className="prewarm-icon">??</span>
      <span className="prewarm-text">
        {t('prewarm.prewarmed', 'Prewarmed')}: {status.models_prewarmed.length}m · {status.kb_chunks_prefetched}kb · {status.workflow_assets_queued}a
      </span>
    </div>
  );
};

export default PrewarmStatusBadge;
