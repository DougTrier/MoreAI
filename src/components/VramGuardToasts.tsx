// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './VramGuardToasts.css';

interface PressurePayload {
  free_mb: number;
  action: string;
}

interface RecoveredPayload {
  free_mb: number;
}

export default function VramGuardToasts() {
  const { t } = useTranslation();
  const [pressureOpen, setPressureOpen] = useState(false);
  const [recoveredOpen, setRecoveredOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let pressureTimeout: ReturnType<typeof setTimeout>;
    let restoreTimeout: ReturnType<typeof setTimeout>;

    const unlisteners: (() => void)[] = [];

    listen<PressurePayload>('vram_guard:pressure', () => {
      setRecoveredOpen(false);
      setPressureOpen(true);
      clearTimeout(pressureTimeout);
      pressureTimeout = setTimeout(() => {
        setPressureOpen(false);
      }, 8000);
    }).then(u => unlisteners.push(u));

    listen<RecoveredPayload>('vram_guard:recovered', () => {
      setPressureOpen(false);
      setRecoveredOpen(true);
    }).then(u => unlisteners.push(u));

    listen('swarm:restore_lane', () => {
      setRestoring(true);
      clearTimeout(restoreTimeout);
      restoreTimeout = setTimeout(() => {
        setRestoring(false);
        setRecoveredOpen(false);
      }, 3000);
    }).then(u => unlisteners.push(u));

    return () => {
      unlisteners.forEach(un => un());
      clearTimeout(pressureTimeout);
      clearTimeout(restoreTimeout);
    };
  }, []);

  const handleRestore = async () => {
    setRecoveredOpen(false);
    try {
      await invoke('restore_vram_lane');
    } catch (e) {
      console.error('Failed to restore VRAM lane', e);
    }
  };

  if (!pressureOpen && !recoveredOpen) return null;

  return (
    <div className="vram-guard-toasts">
      {pressureOpen && (
        <div className="vram-toast vram-toast--pressure">
          <span className="vram-toast-icon">⚠️</span>
          <span className="vram-toast-text">{t('vramguard.pressure')}</span>
        </div>
      )}
      {recoveredOpen && (
        <div className="vram-toast vram-toast--recovered">
          <span className="vram-toast-icon">✅</span>
          <span className="vram-toast-text">
            {restoring ? t('vramguard.restoring', 'Restoring GPU lane…') : t('vramguard.recovered')}
          </span>
          {!restoring && (
            <button className="vram-toast-btn" onClick={handleRestore}>
              {t('vramguard.restore')}
            </button>
          )}
          <button className="vram-toast-close" onClick={() => setRecoveredOpen(false)}>×</button>
        </div>
      )}
    </div>
  );
}
