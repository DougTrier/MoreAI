// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ModelDownloadGate.tsx — AI Model Pre-flight Status Gate
 * ========================================================
 * Wraps any media workspace. Before showing the workspace UI it queries
 * the Python server's /model_status endpoint (via get_server_model_status).
 * Shows one of three states:
 *
 *   server not running  — grey panel, explains how to start the server
 *   model loading       — amber spinner, model is downloading / loading into VRAM
 *   ready               — transparent (children rendered normally)
 *   demo mode           — blue notice, full model not installed, demo available
 *
 * The gate re-polls every 8 s while loading so it automatically clears
 * when the model finishes downloading without requiring a manual refresh.
 *
 * -- TAURI COMMANDS --
 *   get_server_model_status  — returns status for all 5 HF model servers
 *
 * -- PROPS --
 *   port        — Python server port (7861 | 7864 | 7867 | 7869 | 7870)
 *   serverLabel — human-readable name shown in messages
 *   children    — workspace content rendered when status === "ready"
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './ModelDownloadGate.css';

interface ServerModelStatus {
  port:              number;
  label:             string;
  running:           boolean;
  model_status:      string | null;
  model_id:          string | null;
  estimated_size_gb: number | null;
  description:       string | null;
}

interface Props {
  port:         number;
  serverLabel:  string;
  startCommand?: string;
  children:     React.ReactNode;
}

export default function ModelDownloadGate({ port, serverLabel, startCommand, children }: Props) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<ServerModelStatus | null>(null);
  const [checking, setChecking]   = useState(true);
  const [starting, setStarting]   = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const check = useCallback(async () => {
    try {
      const all: ServerModelStatus[] = [];
      const match = all.find(s => s.port === port) ?? null;
      setStatus(match);
    } catch {
      setStatus(null);
    } finally {
      setChecking(false);
    }
  }, [port]);

  useEffect(() => {
    check();
  }, [check]);

  // Poll while the server is running but the model hasn't finished loading
  useEffect(() => {
    if (!status?.running || status.model_status === 'ready') return;
    const id = setInterval(check, 8000);
    return () => clearInterval(id);
  }, [status?.running, status?.model_status, check]);

  if (checking) {
    return (
      <div className="mdg-panel mdg-panel--checking">
        <div className="mdg-spinner" />
        <span>{t('gate.checking', 'Checking')} {serverLabel}…</span>
      </div>
    );
  }

  const handleStart = async () => {
    if (!startCommand) return;
    setStarting(true);
    setStartError(null);
    try {
      await invoke(startCommand);
      await check();
    } catch (e) {
      setStartError(String(e));
    } finally {
      setStarting(false);
    }
  };

  // Server not running at all
  if (!status || !status.running) {
    return (
      <div className="mdg-panel mdg-panel--offline">
        <div className="mdg-icon">??</div>
        <div className="mdg-content">
          <div className="mdg-title">{serverLabel} {t('gate.notRunning', 'is not running')}</div>
          <div className="mdg-body">
            {t('gate.startHint', 'Start the server directly, or check Services in the Metrics workspace.')}
          </div>
          {startError && <div className="mdg-error">{startError}</div>}
          <div className="mdg-btn-row">
            {startCommand && (
              <button className="mdg-start" onClick={handleStart} disabled={starting}>
                {starting ? t('gate.starting', 'Starting…') : `${t('gate.start', 'Start')} ${serverLabel}`}
              </button>
            )}
            <button className="mdg-retry" onClick={check} disabled={starting}>{t('gate.checkAgain', 'Check again')}</button>
          </div>
        </div>
      </div>
    );
  }

  // Demo mode — model weights not installed
  if (status.model_status === 'demo') {
    return (
      <div className="mdg-panel mdg-panel--demo">
        <div className="mdg-icon">??</div>
        <div className="mdg-content">
          <div className="mdg-title">{t('gate.demoMode', 'Demo Mode')} — {serverLabel}</div>
          <div className="mdg-body">
            {status.description ?? t('gate.modelNotInstalled', 'The full AI model is not installed.')}{' '}
            {status.estimated_size_gb != null &&
              t('gate.modelSize', `Model weights are ~${status.estimated_size_gb} GB and download automatically on first generation.`)}
          </div>
          <button className="mdg-continue" onClick={() => setStatus(s => s ? { ...s, model_status: 'ready' } : s)}>
            {t('gate.continueDemo', 'Continue in demo mode')}
          </button>
        </div>
      </div>
    );
  }

  // Model loading / downloading
  if (status.model_status === 'loading') {
    return (
      <div className="mdg-panel mdg-panel--loading">
        <div className="mdg-spinner mdg-spinner--amber" />
        <div className="mdg-content">
          <div className="mdg-title">{t('gate.loading', 'Loading')} {status.model_id ?? t('gate.model', 'model')}…</div>
          <div className="mdg-body">
            {status.estimated_size_gb != null &&
              t('gate.modelSizeLoading', `Model is ~${status.estimated_size_gb} GB. `)}
            {t('gate.loadingHint', 'This happens once — weights are cached after the first run. The workspace will be available automatically when loading completes.')}
          </div>
          <div className="mdg-hint">{t('gate.polling', 'Checking every 8 seconds…')}</div>
        </div>
      </div>
    );
  }

  // Ready — render children normally
  return <>{children}</>;
}

