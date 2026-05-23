// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * DebugContextButton — Attach Debug Context to a prompt
 *
 * Shows a button with a live error/warning badge. When clicked it builds the
 * structured debug context block and calls onAttach(block). The caller appends
 * it to the prompt text however it likes.
 *
 * Never auto-injects — always requires an explicit user click.
 *
 * The popover uses position:absolute (bottom: 100% + 6px, left:0) so it opens
 * upward above the button bar. The parent .chat-prompt-bar has z-index:10 which
 * ensures the popover paints above the .chat-thread area.
 */

import { useState } from 'react';
import { buildDebugContext, getLogSummary, clearLogs } from '../lib/consoleCapture';
import './DebugContextButton.css';
import { useTranslation } from '../i18n';

interface Props {
  onAttach: (contextBlock: string) => void;
  attached?: boolean;
  onDetach?: () => void;
}

export default function DebugContextButton({ onAttach, attached, onDetach }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const summary = getLogSummary();
  const hasErrors = summary.errorCount > 0;
  const hasWarnings = summary.warnCount > 0;

  const handleAttach = () => {
    const block = buildDebugContext();
    onAttach(block);
    setOpen(false);
  };

  if (attached && onDetach) {
    return (
      <div className="dbg-attached" title={t('debugctx.attached_title', 'Debug context is attached to this prompt')}>
        <span className="dbg-attached-label">
          🐛 {t('debugctx.debug_label', 'Debug')}{hasErrors ? ` · ${summary.errorCount}E` : ''}{hasWarnings ? ` · ${summary.warnCount}W` : ''}
        </span>
        <button className="dbg-detach" onClick={onDetach} title={t('debugctx.remove_title', 'Remove debug context')}>✕</button>
      </div>
    );
  }

  return (
    <div className="dbg-wrap">
      <button
        className={`dbg-btn${hasErrors ? ' dbg-btn--has-errors' : hasWarnings ? ' dbg-btn--has-warnings' : ''}`}
        title={t('debugctx.btn_title', 'Attach recent console errors and warnings to your prompt')}
        onClick={() => setOpen(v => !v)}
      >
        🐛
        {hasErrors && <span className="dbg-badge dbg-badge--error">{summary.errorCount}</span>}
        {!hasErrors && hasWarnings && <span className="dbg-badge dbg-badge--warn">{summary.warnCount}</span>}
      </button>

      {open && (
        <>
          {/* Click-away backdrop */}
          <div className="dbg-backdrop" onClick={() => setOpen(false)} />
          <div className="dbg-popover">
            <div className="dbg-popover-title">{t('debugctx.popover_title', 'Debug Context')}</div>
            <div className="dbg-popover-stats">
              <span className={`dbg-stat${hasErrors ? ' dbg-stat--error' : ''}`}>{summary.errorCount} {summary.errorCount !== 1 ? t('debugctx.errors', 'errors') : t('debugctx.error', 'error')}</span>
              <span className={`dbg-stat${hasWarnings ? ' dbg-stat--warn' : ''}`}>{summary.warnCount} {summary.warnCount !== 1 ? t('debugctx.warnings', 'warnings') : t('debugctx.warning', 'warning')}</span>
              <span className="dbg-stat">{summary.logCount} {summary.logCount !== 1 ? t('debugctx.logs', 'logs') : t('debugctx.log', 'log')}</span>
            </div>
            <p className="dbg-popover-desc">
              {t('debugctx.desc', 'Injects recent console output as structured JSON context so the AI can help diagnose issues.')}
            </p>
            <div className="dbg-popover-actions">
              <button className="dbg-action dbg-action--primary" onClick={handleAttach}>
                📋 {t('debugctx.attach', 'Attach to Prompt')}
              </button>
              <button
                className="dbg-action dbg-action--ghost"
                title={t('debugctx.copy_title', 'Copy errors to clipboard — paste into Claude chat')}
                onClick={() => {
                  navigator.clipboard.writeText(buildDebugContext());
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? t('debugctx.copied', '✓ Copied') : t('debugctx.copy', '⎘ Copy')}
              </button>
              <button className="dbg-action dbg-action--ghost" onClick={() => { clearLogs(); setOpen(false); }}>
                {t('debugctx.clear', 'Clear')}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
