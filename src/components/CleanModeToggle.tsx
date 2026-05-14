// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './CleanModeToggle.css';
import { useTranslation } from '../i18n';

interface CleanModeConfig {
  enabled: boolean;
  context_pruning_enabled: boolean;
  intent_routing_enabled: boolean;
  structured_output_enforced: boolean;
  cache_reads_enabled: boolean;
  cache_writes_enabled: boolean;
  max_context_tokens_override: number | null;
}

interface CleanModeToggleProps {
  onConfigChange?: (config: CleanModeConfig) => void;
}

export const CleanModeToggle: React.FC<CleanModeToggleProps> = ({ onConfigChange }) => {
  const { t } = useTranslation();
  const [config, setConfig] = useState<CleanModeConfig | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    invoke<CleanModeConfig>('get_clean_mode_config').then(setConfig).catch(console.error);
  }, []);

  const toggle = async () => {
    if (!config) return;
    const next = !config.enabled;
    const updated = await invoke<CleanModeConfig>('set_clean_mode', {
      enabled: next,
      configJson: null,
    }).catch(console.error);
    if (updated) {
      setConfig(updated);
      onConfigChange?.(updated);
    }
  };

  if (!config) return null;

  return (
    <div className={`clean-mode-toggle ${config.enabled ? 'active' : ''}`}>
      <button
        className="clean-mode-btn"
        onClick={toggle}
        title={config.enabled ? t('cleanmode.on_title', 'Clean Mode ON — click to disable') : t('cleanmode.off_title', 'Enable Clean Mode (context pruning + smart routing + cache)')}
        aria-pressed={config.enabled}
      >
        <span className="clean-icon">✦</span>
        <span className="clean-label">{t('cleanmode.label', 'Clean')}</span>
      </button>
      {config.enabled && (
        <button
          className="clean-detail-btn"
          onClick={() => setShowDetails(!showDetails)}
          title={t('cleanmode.settings_title', 'Clean Mode settings')}
        >
          ▾
        </button>
      )}
      {showDetails && config.enabled && (
        <div className="clean-detail-popup">
          <div className="clean-detail-header">{t('cleanmode.active_header', 'Clean Mode Active')}</div>
          <div className="clean-detail-row">
            <span className={config.context_pruning_enabled ? 'on' : 'off'}>
              {config.context_pruning_enabled ? '✔' : '✗'} {t('cleanmode.context_pruning', 'Context pruning')}
            </span>
          </div>
          <div className="clean-detail-row">
            <span className={config.intent_routing_enabled ? 'on' : 'off'}>
              {config.intent_routing_enabled ? '✔' : '✗'} {t('cleanmode.intent_routing', 'Intent routing')}
            </span>
          </div>
          <div className="clean-detail-row">
            <span className={config.cache_reads_enabled ? 'on' : 'off'}>
              {config.cache_reads_enabled ? '✔' : '✗'} {t('cleanmode.cache_reads', 'Cache reads')}
            </span>
          </div>
          <div className="clean-detail-row">
            <span className={config.structured_output_enforced ? 'on' : 'off'}>
              {config.structured_output_enforced ? '✔' : '✗'} {t('cleanmode.structured_output', 'Structured output')}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

export default CleanModeToggle;

