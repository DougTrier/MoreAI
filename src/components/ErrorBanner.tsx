// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState } from 'react';
import { useTranslation } from '../i18n';

export type ErrorSeverity = 'Critical' | 'High' | 'Medium' | 'Low';

export interface TrierError {
  code: string;
  severity: ErrorSeverity;
  title: string;
  message: string;
  affected_resource?: string;
  recommended_fix?: string;
  retryable: boolean;
}

export function parseTrierError(errString: string): TrierError {
  try {
    return JSON.parse(errString);
  } catch {
    return {
      code: "UNKNOWN_ERROR",
      severity: "High",
      title: "Execution Error",
      message: errString,
      retryable: false
    };
  }
}

interface ErrorBannerProps {
  error: TrierError;
  onRetry?: () => void;
  onDismiss?: () => void;
}

export default function ErrorBanner({ error, onRetry, onDismiss }: ErrorBannerProps) {
  const { t } = useTranslation();
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(error, null, 2));
      setCopyFeedback(t('response.copied', 'Copied!'));
      setTimeout(() => setCopyFeedback(null), 2000);
    } catch {
      setCopyFeedback(t('error.generic', 'Failed'));
    }
  };

  const getColors = () => {
    switch (error.severity) {
      case 'Critical': return { bg: 'rgba(var(--error-color-rgb), 0.15)', border: 'var(--error-color)', text: 'var(--error-color)' };
      case 'High': return { bg: 'rgba(var(--error-color-rgb), 0.1)', border: 'var(--error-color)', text: 'var(--error-color)' };
      case 'Medium': return { bg: 'rgba(var(--warning-color-rgb), 0.1)', border: 'var(--warning-color)', text: 'var(--warning-color)' };
      case 'Low': return { bg: 'rgba(var(--accent-color-rgb), 0.1)', border: 'var(--accent-color)', text: 'var(--accent-color)' };
      default: return { bg: 'rgba(var(--error-color-rgb), 0.1)', border: 'var(--error-color)', text: 'var(--error-color)' };
    }
  };

  const colors = getColors();

  return (
    <div style={{
      backgroundColor: colors.bg,
      border: `1px solid ${colors.border}`,
      borderRadius: '8px',
      padding: '1rem',
      marginBottom: '1rem',
      display: 'flex',
      flexDirection: 'column',
      gap: '0.5rem',
      fontFamily: 'var(--font-sans)',
      boxShadow: '0 4px 12px rgba(0,0,0,0.1)'
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <h3 style={{ margin: 0, fontSize: '1rem', color: colors.text, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ fontSize: '1.2rem' }}>
            {error.severity === 'Critical' || error.severity === 'High' ? '🚨' : '⚠️'}
          </span>
          [{error.code}] {error.title}
        </h3>
        {onDismiss && (
          <button onClick={onDismiss} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '1.2rem', lineHeight: 1 }}>
            ×
          </button>
        )}
      </div>

      <div style={{ color: 'var(--text-primary)', fontSize: '0.9rem', lineHeight: 1.5 }}>
        {error.message}
      </div>

      {(error.affected_resource || error.recommended_fix) && (
        <div style={{ marginTop: '0.5rem', padding: '0.75rem', backgroundColor: 'var(--bg-elevated)', borderRadius: '4px', fontSize: '0.85rem' }}>
          {error.affected_resource && (
            <div style={{ marginBottom: error.recommended_fix ? '0.5rem' : 0 }}>
              <span style={{ color: 'var(--text-muted)' }}>Resource:</span> <code style={{ color: 'var(--accent-color)' }}>{error.affected_resource}</code>
            </div>
          )}
          {error.recommended_fix && (
            <div>
              <span style={{ color: 'var(--text-muted)' }}>Fix:</span> <span style={{ color: 'var(--success-color)' }}>{error.recommended_fix}</span>
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
        <button 
          onClick={handleCopy}
          style={{ padding: '4px 8px', fontSize: '0.8rem', background: 'transparent', border: `1px solid ${colors.border}`, borderRadius: '4px', color: colors.text, cursor: 'pointer' }}
        >
          {copyFeedback || t('error.dismiss', 'Copy Details')}
        </button>
        {error.retryable && onRetry && (
          <button 
            onClick={onRetry}
            style={{ padding: '4px 8px', fontSize: '0.8rem', background: colors.border, border: 'none', borderRadius: '4px', color: 'var(--bg-primary)', cursor: 'pointer', fontWeight: 600 }}
          >
            {t('error.retry', 'Retry Request')}
          </button>
        )}
      </div>
    </div>
  );
}

