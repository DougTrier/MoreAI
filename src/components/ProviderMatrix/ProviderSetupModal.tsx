// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ProviderSetupModal.tsx — Setup wizard for hosted providers.
 * ============================================================
 * Driven by WizardConfig from get_setup_wizard(provider). Walks the
 * user through account creation ? license acceptance ? token paste
 * ? verification. Modeled on AboutModal.tsx patterns.
 */

import { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import './ProviderSetupModal.css';
import { useTranslation } from '../../i18n';

interface WizardStep {
  kind: 'external_link' | 'accept_license' | 'paste_token' | 'verify' | 'done';
  title?: string;
  url?: string;
  note?: string;
  field_label?: string;
  field_placeholder?: string;
  model_id?: string;
  deep?: boolean;
}

interface WizardConfig {
  id: string;
  display_name: string;
  homepage: string;
  pricing_page: string;
  pricing_verified_at: string;
  free_tier: string;
  quality_strengths: string;
  setup_steps: WizardStep[];
}

interface VerificationReport {
  provider: string;
  key_valid: boolean;
  models_total: number;
  models_verified: number;
  models_denied: number;
  models_tier_required: number;
  models_deprecated: number;
  models_errored: number;
  error_message: string | null;
}

interface Props {
  provider: string;
  onClose: () => void;
  onComplete: () => void;
}

export default function ProviderSetupModal({ provider, onClose, onComplete }: Props) {
  const { t } = useTranslation();
  const [config, setConfig] = useState<WizardConfig | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [tokenValue, setTokenValue] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [report, setReport] = useState<VerificationReport | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    invoke<WizardConfig>('get_setup_wizard', { provider })
      .then(setConfig)
      .catch((e) => setErrMsg(String(e)));
  }, [provider]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handlePasteToken = useCallback(async (modelId: string) => {
    if (!tokenValue.trim()) { setErrMsg(t('provsetup.paste_key_first', 'Paste a key first.')); return; }
    setSavingToken(true);
    setErrMsg(null);
    try {
      await invoke('save_direct_provider_key', { providerType: modelId, key: tokenValue.trim() });
      setStepIdx(stepIdx + 1);
    } catch (e) {
      setErrMsg(`${t('provsetup.failed_store_key', 'Failed to store key')}: ${e}`);
    } finally {
      setSavingToken(false);
    }
  }, [tokenValue, stepIdx]);

  const handleVerify = useCallback(async (deep: boolean) => {
    setVerifying(true);
    setErrMsg(null);
    try {
      const r = await invoke<VerificationReport>('verify_provider_key', {
        provider,
        apiKey: tokenValue.trim() || '',
        deep,
      });
      setReport(r);
      if (r.key_valid) {
        setStepIdx(stepIdx + 1);
      } else {
        setErrMsg(r.error_message ?? t('provsetup.key_not_verified', 'Key did not verify.'));
      }
    } catch (e) {
      setErrMsg(`${t('provsetup.verification_failed', 'Verification failed')}: ${e}`);
    } finally {
      setVerifying(false);
    }
  }, [provider, tokenValue, stepIdx]);

  if (errMsg && !config) {
    return (
      <div className="psm-backdrop" onClick={onClose}>
        <div className="psm-modal" onClick={(e) => e.stopPropagation()}>
          <button className="psm-close" onClick={onClose} aria-label={t('provsetup.close', 'Close')}>?</button>
          <h2>{t('provsetup.setup_unavailable', 'Setup unavailable')}</h2>
          <p className="psm-error">{errMsg}</p>
        </div>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="psm-backdrop">
        <div className="psm-modal psm-modal-loading">{t('provsetup.loading', 'Loading setup wizard…')}</div>
      </div>
    );
  }

  const step = config.setup_steps[stepIdx];

  return (
    <div className="psm-backdrop" onClick={onClose} data-testid="provider-setup-modal">
      <div className="psm-modal" onClick={(e) => e.stopPropagation()}>
        <button className="psm-close" onClick={onClose} aria-label={t('provsetup.close', 'Close')}>?</button>

        <div className="psm-header">
          <h2 className="psm-title">{t('provsetup.set_up', 'Set up')} {config.display_name}</h2>
          <p className="psm-subtitle">{config.quality_strengths}</p>
          <div className="psm-meta">
            <span className="psm-meta-item">{t('provsetup.free_tier', 'Free tier')}: <strong>{config.free_tier}</strong></span>
            <button className="psm-link" onClick={() => openUrl(config.pricing_page)}>
              {t('provsetup.view_pricing', 'View pricing ?')}
            </button>
            <span className="psm-meta-item psm-pricing-date">
              {t('provsetup.pricing_verified', 'Pricing verified')} {config.pricing_verified_at}
            </span>
          </div>
        </div>

        <div className="psm-progress">
          {config.setup_steps.map((_, i) => (
            <div
              key={i}
              className={`psm-progress-dot ${i < stepIdx ? 'done' : i === stepIdx ? 'current' : ''}`}
            />
          ))}
        </div>

        <div className="psm-step-body">
          <h3 className="psm-step-title">
            {t('provsetup.step', 'Step')} {stepIdx + 1}: {step.title ?? step.kind}
          </h3>
          {step.note && <p className="psm-note">{step.note}</p>}

          {step.kind === 'external_link' && (
            <div className="psm-step-actions">
              <button
                className="psm-btn psm-btn-primary"
                onClick={() => { if (step.url) openUrl(step.url); }}
              >
                {t('provsetup.open_in_browser', 'Open in browser')}
              </button>
              <button className="psm-btn" onClick={() => setStepIdx(stepIdx + 1)} data-testid="psm-advance">
                {t('provsetup.done_this', "I've done this ?")}
              </button>
            </div>
          )}

          {step.kind === 'paste_token' && (
            <div className="psm-step-form">
              <label className="psm-label">{step.field_label ?? t('provsetup.api_key', 'API Key')}</label>
              <input
                type="password"
                className="psm-input"
                placeholder={step.field_placeholder ?? ''}
                value={tokenValue}
                onChange={(e) => setTokenValue(e.target.value)}
                disabled={savingToken}
                data-testid="psm-token-input"
              />
              <div className="psm-step-actions">
                <button
                  className="psm-btn psm-btn-primary"
                  onClick={() => handlePasteToken(step.model_id ?? `${config.id}_global`)}
                  disabled={savingToken || !tokenValue.trim()}
                  data-testid="psm-save-key"
                >
                  {savingToken ? t('provsetup.saving', 'Saving…') : t('provsetup.save_key', 'Save Key')}
                </button>
              </div>
            </div>
          )}

          {step.kind === 'verify' && (
            <div className="psm-step-actions">
              <button
                className="psm-btn psm-btn-primary"
                onClick={() => handleVerify(step.deep ?? false)}
                disabled={verifying}
                data-testid="psm-verify"
              >
                {verifying ? t('provsetup.scanning', 'Scanning…') : (step.deep ? t('provsetup.run_deep_scan', 'Run deep scan') : t('provsetup.verify', 'Verify'))}
              </button>
              {report && (
                <div className="psm-report">
                  <div>{t('provsetup.total_models', 'Total models')}: <strong>{report.models_total}</strong></div>
                  <div className="psm-h-ok">? {t('provsetup.verified', 'Verified')}: {report.models_verified}</div>
                  {report.models_tier_required > 0 && (
                    <div className="psm-h-warn">?? {t('provsetup.tier_required', 'Tier required')}: {report.models_tier_required}</div>
                  )}
                  {report.models_denied > 0 && (
                    <div className="psm-h-bad">?? {t('provsetup.access_denied', 'Access denied')}: {report.models_denied}</div>
                  )}
                  {report.models_deprecated > 0 && (
                    <div className="psm-h-bad">?? {t('provsetup.deprecated', 'Deprecated')}: {report.models_deprecated}</div>
                  )}
                  {report.models_errored > 0 && (
                    <div className="psm-h-bad">? {t('provsetup.errored', 'Errored')}: {report.models_errored}</div>
                  )}
                </div>
              )}
            </div>
          )}

          {step.kind === 'done' && (
            <div className="psm-step-actions">
              <p className="psm-success">? {config.display_name} {t('provsetup.now_configured', 'is now configured. Models will appear in the matrix.')}</p>
              <button className="psm-btn psm-btn-primary" onClick={onComplete} data-testid="psm-done">
                {t('provsetup.done', 'Done')}
              </button>
            </div>
          )}

          {errMsg && <div className="psm-error">{errMsg}</div>}
        </div>

        <div className="psm-footer">
          {stepIdx > 0 && step.kind !== 'done' && (
            <button className="psm-btn" onClick={() => setStepIdx(stepIdx - 1)}>
              {t('provsetup.back', '? Back')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

