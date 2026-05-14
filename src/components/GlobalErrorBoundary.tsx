// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { Component, ErrorInfo } from 'react';
import './GlobalErrorBoundary.css';
import { useTranslation } from '../i18n';

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

interface ErrorUIProps {
  error: Error | null;
  errorInfo: ErrorInfo | null;
  onExport: () => void;
  onRestart: () => void;
}

function ErrorUI({ error, errorInfo, onExport, onRestart }: ErrorUIProps) {
  const { t } = useTranslation();
  return (
    <div className="error-boundary-overlay">
      <div className="error-boundary-modal">
        <h2>{t('errbnd.title', 'Trier OS Critical UI Fault')}</h2>
        <p>{t('errbnd.subtitle', 'The application encountered an unexpected error and could not continue rendering.')}</p>
        <div className="error-details">
          <strong>{error?.toString()}</strong>
          <pre>{errorInfo?.componentStack}</pre>
        </div>
        <div className="error-actions">
          <button className="eb-btn eb-btn-export" onClick={onExport}>
            {t('errbnd.export', 'Export Diagnostics')}
          </button>
          <button className="eb-btn eb-btn-restart" onClick={onRestart}>
            {t('errbnd.restart', 'Restart UI')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default class GlobalErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    this.setState({ errorInfo });
    console.error("Uncaught error:", error, errorInfo);
  }

  handleExport = () => {
    const diag = {
      timestamp: new Date().toISOString(),
      error: this.state.error?.message,
      stack: this.state.error?.stack,
      componentStack: this.state.errorInfo?.componentStack,
      userAgent: navigator.userAgent
    };
    const blob = new Blob([JSON.stringify(diag, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trier_os_crash_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  handleRestart = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <ErrorUI
          error={this.state.error}
          errorInfo={this.state.errorInfo}
          onExport={this.handleExport}
          onRestart={this.handleRestart}
        />
      );
    }

    return this.props.children;
  }
}

