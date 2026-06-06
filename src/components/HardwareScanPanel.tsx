// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * HardwareScanPanel.tsx — Phase 5A: Hardware Capability Scanner
 * ==============================================================
 * Shows GPU, VRAM, RAM, CPU, and disk free space, then maps that
 * hardware to a Recommended Stack — which local models fit, which
 * need a bridge or cloud. One scan call, all info in one view.
 *
 * -- TAURI COMMANDS USED --
 *   get_recommended_stack   — full scan + recommendations
 *   check_launch_requirements — pre-launch VRAM check (used by other tabs)
 */

import React, { useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './HardwareScanPanel.css';
import { useTranslation } from '../i18n';

// --- Types -------------------------------------------------------------------

interface GpuInfo {
  name: string;
  vram_mb: number;
  is_dedicated: boolean;
  source: string;
}

interface HardwareScan {
  cpu_cores: number;
  cpu_name: string;
  ram_total_mb: number;
  ram_available_mb: number;
  gpus: GpuInfo[];
  best_vram_mb: number;
  disk_cache_free_gb: number;
  capability_tier: string;
  scanned_at: string;
}

interface ModelRecommendation {
  task: string;
  model_name: string;
  fits_locally: boolean;
  vram_needed_gb: number;
  note: string;
}

interface RecommendedStack {
  scan: HardwareScan;
  recommendations: ModelRecommendation[];
}

// --- Helpers -----------------------------------------------------------------

function mb2gb(mb: number): string {
  if (mb === 0) return '—';
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb} MB`;
}

function tierLabel(tier: string): string {
  return { lite: 'Lite', standard: 'Standard', performance: 'Performance', pro: 'Pro' }[tier] ?? tier;
}

function tierClass(tier: string): string {
  return { lite: 'hs-tier--lite', standard: 'hs-tier--standard', performance: 'hs-tier--perf', pro: 'hs-tier--pro' }[tier] ?? '';
}

// --- Component ---------------------------------------------------------------

const HardwareScanPanel: React.FC = () => {
  const { t } = useTranslation();
  const [stack,    setStack]    = useState<RecommendedStack | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error,    setError]    = useState<string | null>(null);

  const runScan = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      const result = await invoke<RecommendedStack>('get_recommended_stack');
      setStack(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  }, []);

  const scan = stack?.scan;

  return (
    <div className="hs-panel">

      {/* -- Header ----------------------------------------------------------- */}
      <div className="hs-header">
        <div className="hs-header__text">
          <h2>{t('hwscan.title', 'Hardware Scanner')}</h2>
          <p>{t('hwscan.subtitle', 'Find out what your machine can run locally — no guessing.')}</p>
        </div>
        <button
          className="hs-scan-btn"
          onClick={runScan}
          disabled={scanning}
        >
          {scanning ? t('hwscan.scanning', 'Scanning…') : scan ? t('hwscan.scan_again', '? Scan Again') : t('hwscan.scan_hardware', 'Scan Hardware')}
        </button>
      </div>

      {error && (
        <div className="hs-error">? {error}</div>
      )}

      {!stack && !scanning && !error && (
        <div className="hs-empty">
          <div className="hs-empty__icon">?</div>
          <p>{t('hwscan.empty_prompt', 'Run a scan to see what your hardware can support.')}</p>
        </div>
      )}

      {scanning && (
        <div className="hs-scanning">
          <span className="hs-spinner" />
          {t('hwscan.detecting', 'Detecting hardware…')}
        </div>
      )}

      {scan && (
        <>
          {/* -- Hardware summary ------------------------------------------- */}
          <div className="hs-summary">
            <div className={`hs-tier-badge ${tierClass(scan.capability_tier)}`}>
              {tierLabel(scan.capability_tier)} Tier
            </div>
            <div className="hs-spec-grid">
              <div className="hs-spec">
                <span className="hs-spec__label">{t('hwscan.gpu', 'GPU')}</span>
                <span className="hs-spec__value">
                  {scan.gpus.length > 0 ? scan.gpus[0].name : t('hwscan.no_gpu', 'No dedicated GPU detected')}
                </span>
              </div>
              <div className="hs-spec">
                <span className="hs-spec__label">{t('hwscan.vram', 'VRAM')}</span>
                <span className="hs-spec__value hs-spec__value--highlight">
                  {mb2gb(scan.best_vram_mb)}
                </span>
              </div>
              <div className="hs-spec">
                <span className="hs-spec__label">{t('hwscan.ram', 'RAM')}</span>
                <span className="hs-spec__value">
                  {mb2gb(scan.ram_total_mb)} {t('hwscan.total', 'total')} · {mb2gb(scan.ram_available_mb)} {t('hwscan.free', 'free')}
                </span>
              </div>
              <div className="hs-spec">
                <span className="hs-spec__label">{t('hwscan.cpu', 'CPU')}</span>
                <span className="hs-spec__value">
                  {scan.cpu_name}{scan.cpu_cores > 0 ? ` · ${scan.cpu_cores} threads` : ''}
                </span>
              </div>
              <div className="hs-spec">
                <span className="hs-spec__label">{t('hwscan.disk_free', 'Disk free')}</span>
                <span className="hs-spec__value">{scan.disk_cache_free_gb} GB</span>
              </div>
            </div>
          </div>

          {/* -- Recommended stack ------------------------------------------ */}
          <div className="hs-stack-section">
            <div className="hs-stack-header">
              <h3>{t('hwscan.recommended_stack', 'Recommended Local Stack')}</h3>
              <span className="hs-stack-sub">{t('hwscan.based_on_vram', 'Based on your')} {mb2gb(scan.best_vram_mb)} {t('hwscan.vram', 'VRAM')}</span>
            </div>
            <div className="hs-stack-table">
              <div className="hs-stack-row hs-stack-row--head">
                <span>{t('hwscan.task', 'Task')}</span>
                <span>{t('hwscan.model', 'Model')}</span>
                <span>{t('hwscan.vram_needed', 'VRAM needed')}</span>
                <span>{t('hwscan.status', 'Status')}</span>
              </div>
              {stack.recommendations.map(rec => (
                <div
                  key={rec.task}
                  className={`hs-stack-row${rec.fits_locally ? ' hs-stack-row--fits' : ' hs-stack-row--bridge'}`}
                >
                  <span className="hs-stack-task">{rec.task}</span>
                  <span className="hs-stack-model">{rec.model_name}</span>
                  <span className="hs-stack-vram">{rec.vram_needed_gb} GB</span>
                  <span className={`hs-stack-status ${rec.fits_locally ? 'hs-status--fits' : 'hs-status--bridge'}`}>
                    {rec.fits_locally ? `? ${t('hwscan.fits', 'Fits')}` : `? ${rec.note}`}
                  </span>
                </div>
              ))}
            </div>
            <p className="hs-stack-note">
              {t('hwscan.bridge_note', 'Models marked ? can run on a Bridge Node or cloud API — add them in the AI tab.')}
            </p>
          </div>

          <div className="hs-footer">
            {t('hwscan.scanned_at', 'Scanned')} {new Date(scan.scanned_at).toLocaleString()}
          </div>
        </>
      )}
    </div>
  );
};

export default HardwareScanPanel;
