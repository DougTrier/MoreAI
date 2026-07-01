// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * VideoQualityPanel.tsx — Model-Aware Video Quality Popover
 * =========================================================
 * Opens from the video model pill. Translates simple controls
 * (Mode, Length, Prompt Strength, Seed, Pro Mode) into the exact
 * backend parameters each model needs.
 */

import { useState, useRef, useEffect } from 'react';
import {
  getProfile,
  resolveSettings,
  VIDEO_LENGTHS,
  VIDEO_MODES,
} from '../lib/videoPresets';
import type { VideoMode, VideoLength, VideoSettings } from '../lib/videoPresets';
import type { ModelRecord } from '../types/models';
import { useTranslation } from '../i18n';
import './VideoQualityPanel.css';

export interface VideoDisplayState {
  mode: VideoMode;
  lengthSec: VideoLength;
  guidanceIdx: number;   // 1 (Loose) – 5 (Accurate)
  seedLocked: boolean;
  seedValue: number;
  proExpanded: boolean;
  proSteps: number | null;
  proFps: number | null;
}

export function defaultDisplayState(): VideoDisplayState {
  return {
    mode: 'balanced',
    lengthSec: 5,
    guidanceIdx: 3,
    seedLocked: false,
    seedValue: Math.floor(Math.random() * 1_000_000),
    proExpanded: false,
    proSteps: null,
    proFps: null,
  };
}

interface Props {
  model: ModelRecord;
  displayState: VideoDisplayState;
  onChange: (next: VideoDisplayState, resolved: VideoSettings) => void;
  onClose: () => void;
  anchorRect: DOMRect;
}

const MODE_LABELS: Record<VideoMode, string> = {
  preview:   '⚡ Fast',
  balanced:  '⚖ Balanced',
  quality:   '✦ Quality',
  cinematic: '🎬 Cinematic',
};

export default function VideoQualityPanel({ model, displayState, onChange, onClose, anchorRect }: Props) {
  const { t } = useTranslation();
  const profile  = getProfile(model.model_name);
  const panelRef = useRef<HTMLDivElement>(null);
  const [tooltip, setTooltip] = useState<string | null>(null);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const keyHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    setTimeout(() => document.addEventListener('mousedown', handler), 0);
    document.addEventListener('keydown', keyHandler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', keyHandler);
    };
  }, [onClose]);

  // Position below the anchor pill, clamped to viewport
  const panelWidth = 320;
  const left = Math.min(anchorRect.left, window.innerWidth - panelWidth - 12);
  const top  = anchorRect.bottom + 6;

  function emit(partial: Partial<VideoDisplayState>) {
    const next = { ...displayState, ...partial };
    const resolved = resolveSettings(
      profile,
      next.mode,
      next.lengthSec,
      next.guidanceIdx,
      next.seedLocked ? next.seedValue : -1,
      next.proExpanded && (next.proSteps !== null || next.proFps !== null)
        ? { numSteps: next.proSteps ?? undefined, fps: next.proFps ?? undefined }
        : undefined,
    );
    onChange(next, resolved);
  }

  const modePreset = profile.modes[displayState.mode];
  const hasGuidance = profile.guidanceRange !== null;
  const guidanceValue = hasGuidance && profile.guidanceRange
    ? (profile.guidanceRange[0] + ((displayState.guidanceIdx - 1) / 4) * (profile.guidanceRange[1] - profile.guidanceRange[0])).toFixed(1)
    : null;

  const clampedSec = Math.min(displayState.lengthSec, profile.maxLengthSec);

  return (
    <div
      ref={panelRef}
      className="vqp-panel"
      style={{ top, left, width: panelWidth }}
      role="dialog"
      aria-label={`${profile.displayName} video quality settings`}
    >
      {/* Header */}
      <div className="vqp-header">
        <span className="vqp-title">🎬 {profile.displayName} — {t('vidqual.videoSettings', 'Video Settings')}</span>
        <button className="vqp-close" type="button" onClick={onClose} title={t('vidqual.close', 'Close')} aria-label={t('vidqual.close', 'Close')}>×</button>
      </div>

      {/* Mode */}
      <div
        className="vqp-section"
        onMouseEnter={() => setTooltip(profile.tooltips.mode)}
        onMouseLeave={() => setTooltip(null)}
      >
        <div className="vqp-label">
          {t('vidqual.mode', 'Mode')}
          <span className="vqp-info">ℹ</span>
        </div>
        <div className="vqp-mode-buttons">
          {VIDEO_MODES.map(m => (
            <button
              key={m}
              type="button"
              className={`vqp-mode-btn${displayState.mode === m ? ' vqp-mode-btn--active' : ''}`}
              onClick={() => emit({ mode: m })}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>
        <div className="vqp-mode-desc">
          {modePreset.description}
          {' '}
          <span className="vqp-estimate">{modePreset.estimatedTime} · {modePreset.estimatedVram} VRAM</span>
        </div>
      </div>

      {/* Length */}
      <div
        className="vqp-section"
        onMouseEnter={() => setTooltip(profile.tooltips.length)}
        onMouseLeave={() => setTooltip(null)}
      >
        <div className="vqp-label">
          {t('vidqual.length', 'Length')}
          <span className="vqp-info">ℹ</span>
          {clampedSec < displayState.lengthSec && (
            <span className="vqp-clamp-warn"> ({t('vidqual.cappedAt', 'capped at')} {profile.maxLengthSec}s {t('vidqual.forThisModel', 'for this model')})</span>
          )}
        </div>
        <div className="vqp-length-buttons">
          {VIDEO_LENGTHS.map(s => {
            const tooLong = s > profile.maxLengthSec;
            return (
              <button
                key={s}
                type="button"
                className={`vqp-length-btn${displayState.lengthSec === s ? ' vqp-length-btn--active' : ''}${tooLong ? ' vqp-length-btn--disabled' : ''}`}
                disabled={tooLong}
                onClick={() => !tooLong && emit({ lengthSec: s })}
                title={tooLong ? `${profile.displayName} ${t('vidqual.supportsUpTo', 'supports up to')} ${profile.maxLengthSec}s` : undefined}
              >
                {s}s
              </button>
            );
          })}
        </div>
      </div>

      {/* Prompt Strength (hidden for HunyuanVideo) */}
      {hasGuidance ? (
        <div
          className="vqp-section"
          onMouseEnter={() => setTooltip(profile.tooltips.promptStrength)}
          onMouseLeave={() => setTooltip(null)}
        >
          <div className="vqp-label">
            {t('vidqual.promptStrength', 'Prompt Strength')}
            <span className="vqp-info">ℹ</span>
            <span className="vqp-guidance-val">{guidanceValue}</span>
          </div>
          <div className="vqp-slider-row">
            <span className="vqp-slider-cap">{t('vidqual.loose', 'Loose')}</span>
            <input
              type="range"
              min={1}
              max={5}
              step={1}
              value={displayState.guidanceIdx}
              onChange={e => emit({ guidanceIdx: Number(e.target.value) })}
              className="vqp-slider"
            />
            <span className="vqp-slider-cap">{t('vidqual.accurate', 'Accurate')}</span>
          </div>
        </div>
      ) : (
        <div className="vqp-section vqp-section--muted"
          onMouseEnter={() => setTooltip(profile.tooltips.promptStrength)}
          onMouseLeave={() => setTooltip(null)}>
          <div className="vqp-label">
            {t('vidqual.promptStrength', 'Prompt Strength')}
            <span className="vqp-info">ℹ</span>
          </div>
          <div className="vqp-muted-note">
            {t('vidqual.noGuidance', "This model doesn't use a guidance scale — write a detailed prompt for best results.")}
          </div>
        </div>
      )}

      {/* Seed */}
      <div
        className="vqp-section"
        onMouseEnter={() => setTooltip(profile.tooltips.seed)}
        onMouseLeave={() => setTooltip(null)}
      >
        <div className="vqp-label">
          {t('vidqual.seed', 'Seed')}
          <span className="vqp-info">ℹ</span>
        </div>
        <div className="vqp-seed-row">
          <button
            type="button"
            className={`vqp-seed-btn${!displayState.seedLocked ? ' vqp-seed-btn--active' : ''}`}
            onClick={() => emit({ seedLocked: false })}
          >
            {t('vidqual.random', '🎲 Random')}
          </button>
          <button
            type="button"
            className={`vqp-seed-btn${displayState.seedLocked ? ' vqp-seed-btn--active' : ''}`}
            onClick={() => emit({ seedLocked: true })}
          >
            {t('vidqual.lock', '🔒 Lock')}
          </button>
          {displayState.seedLocked && (
            <input
              type="number"
              className="vqp-seed-input"
              value={displayState.seedValue}
              min={0}
              max={2147483647}
              onChange={e => emit({ seedValue: Math.max(0, Math.min(2147483647, Number(e.target.value))) })}
            />
          )}
        </div>
      </div>

      {/* Pro Mode toggle */}
      <button type="button" className="vqp-pro-toggle" onClick={() => emit({ proExpanded: !displayState.proExpanded })} aria-expanded={displayState.proExpanded}>
        <span>{displayState.proExpanded ? '▾' : '▸'} {t('vidqual.proSettings', 'Pro Settings')}</span>
      </button>

      {displayState.proExpanded && (
        <div className="vqp-pro-section">
          <div className="vqp-pro-row">
            <label
              className="vqp-pro-label"
              onMouseEnter={() => setTooltip(profile.tooltips.steps)}
              onMouseLeave={() => setTooltip(null)}
            >
              {t('vidqual.steps', 'Steps')} ℹ
            </label>
            <input
              type="number"
              className="vqp-pro-input"
              min={10}
              max={200}
              value={displayState.proSteps ?? modePreset.steps}
              onChange={e => emit({ proSteps: Number(e.target.value) })}
            />
            <button className="vqp-pro-reset" type="button" onClick={() => emit({ proSteps: null })} title={t('vidqual.resetModeDefault', 'Reset to mode default')} aria-label={t('vidqual.resetModeDefault', 'Reset to mode default')}>↺</button>
          </div>
          <div className="vqp-pro-row">
            <label
              className="vqp-pro-label"
              onMouseEnter={() => setTooltip(profile.tooltips.fps)}
              onMouseLeave={() => setTooltip(null)}
            >
              {t('vidqual.fps', 'FPS')} ℹ
            </label>
            <div className="vqp-fps-buttons">
              {[8, 16, 24].map(f => (
                <button
                  key={f}
                  type="button"
                  className={`vqp-fps-btn${(displayState.proFps ?? profile.defaultFps) === f ? ' vqp-fps-btn--active' : ''}`}
                  onClick={() => emit({ proFps: f })}
                >
                  {f}
                </button>
              ))}
            </div>
            <button className="vqp-pro-reset" type="button" onClick={() => emit({ proFps: null })} title={t('vidqual.resetModelDefault', 'Reset to model default')} aria-label={t('vidqual.resetModelDefault', 'Reset to model default')}>↺</button>
          </div>
        </div>
      )}

      {/* Tooltip bubble */}
      {tooltip && (
        <div className="vqp-tooltip">{tooltip}</div>
      )}
    </div>
  );
}
