// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '../lib/tauriEvents';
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
  const restoreInFlightRef = useRef(false);
  const restoreTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleRestoreNoticeClose = useCallback(() => {
    if (restoreTimeoutRef.current) clearTimeout(restoreTimeoutRef.current);
    restoreTimeoutRef.current = setTimeout(() => {
      setRestoring(false);
      setRecoveredOpen(false);
      restoreInFlightRef.current = false;
    }, 3000);
  }, []);

  const triggerRestore = useCallback(async () => {
    if (restoreInFlightRef.current) return;
    restoreInFlightRef.current = true;
    setPressureOpen(false);
    setRecoveredOpen(true);
    setRestoring(true);
    try {
      await invoke('restore_vram_lane');
    } catch (e) {
      console.error('Failed to restore VRAM lane', e);
      restoreInFlightRef.current = false;
    } finally {
      scheduleRestoreNoticeClose();
    }
  }, [scheduleRestoreNoticeClose]);

  useEffect(() => {
    let pressureTimeout: ReturnType<typeof setTimeout>;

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
      void triggerRestore();
    }).then(u => unlisteners.push(u));

    listen('swarm:restore_lane', () => {
      setRestoring(true);
      setRecoveredOpen(true);
      scheduleRestoreNoticeClose();
    }).then(u => unlisteners.push(u));

    return () => {
      unlisteners.forEach(un => un());
      clearTimeout(pressureTimeout);
      if (restoreTimeoutRef.current) clearTimeout(restoreTimeoutRef.current);
    };
  }, [scheduleRestoreNoticeClose, triggerRestore]);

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
          <button className="vram-toast-close" onClick={() => setRecoveredOpen(false)}>×</button>
        </div>
      )}
    </div>
  );
}
