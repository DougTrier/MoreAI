// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { classifyError } from '../lib/errorClassifier';
import { useTranslation } from '../i18n';
import './FailureStateCard.css';

interface Props {
  modelName: string;
  error: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}

export default function FailureStateCard({ modelName, error, onRetry, onDismiss }: Props) {
  const { t } = useTranslation();
  const c = classifyError(error);
  const icon = c.category === 'loading' ? '...' : c.category === 'cancelled' ? '-' : 'x';

  return (
    <div className={`failure-card failure-card--${c.category}`}>
      <div className="failure-card-header">
        <span className="failure-card-icon">{icon}</span>
        <span className="failure-card-title">{c.label}</span>
        {onDismiss && (
          <button className="failure-card-close" onClick={onDismiss} aria-label={t('failcard.dismissAriaLabel', 'Dismiss')}>✕</button>
        )}
      </div>

      <div className="failure-card-model">{t('failcard.model', 'Model:')} {modelName}</div>
      <div className="failure-card-detail">{c.detail}</div>

      {c.suggestion && (
        <div className="failure-card-suggestion">{c.suggestion}</div>
      )}

      {(c.retryable && onRetry) && (
        <div className="failure-card-actions">
          <button className="failure-btn failure-btn--retry" onClick={onRetry}>
            ↺ {t('failcard.retry', 'Retry')} {modelName}
          </button>
        </div>
      )}
    </div>
  );
}
