// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ProjectContextPanel.tsx — Phase 27: Developer Context Profile
 * ==============================================================
 * Slide-in panel attached to the IDE. Lets the user:
 *   1. Scan local project files (V1: README, ROADMAP, configs, governance docs)
 *   2. Review the found files (approval diff) before injecting
 *   3. Approve → saves versioned context record, activates IDE injection
 *   4. Re-scan to create a new version; rollback to older versions
 *   5. Deactivate to stop injection without deleting history
 *
 * The IDE reads the active context via get_active_project_context and
 * appends it to the system prompt before every send.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './ProjectContextPanel.css';
import { useTranslation } from '../i18n';

interface ScannedFile {
  relative_path: string;
  content: string;
  size_bytes: number;
  truncated: boolean;
}

export interface ProjectContextRecord {
  id: string;
  project_path: string;
  version: number;
  scan_hash: string;
  files: ScannedFile[];
  summary: string | null;
  is_active: boolean;
  approved_at: string | null;
  created_at: string;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  workspacePath: string | null;
  onContextChanged: (ctx: ProjectContextRecord | null) => void;
}

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtDate(iso: string) {
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

export default function ProjectContextPanel({ isOpen, onClose, workspacePath, onContextChanged }: Props) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [phase, setPhase] = useState<'idle' | 'scanning' | 'review' | 'saving' | 'active'>('idle');
  const [scannedFiles, setScannedFiles] = useState<ScannedFile[]>([]);
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(new Set());
  const [activeContext, setActiveContext] = useState<ProjectContextRecord | null>(null);
  const [versions, setVersions] = useState<ProjectContextRecord[]>([]);
  const [showVersions, setShowVersions] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState('');
  const titleId = 'project-context-panel-title';

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const loadActiveContext = useCallback(async () => {
    if (!workspacePath) return;
    try {
      const ctx = await invoke<ProjectContextRecord | null>('get_active_project_context', { projectPath: workspacePath });
      setActiveContext(ctx);
      onContextChanged(ctx);
      setPhase(ctx ? 'active' : 'idle');
    } catch (e) {
      setError(String(e));
    }
  }, [workspacePath, onContextChanged]);

  useEffect(() => {
    if (isOpen && workspacePath) {
      loadActiveContext();
    }
  }, [isOpen, workspacePath, loadActiveContext]);

  useEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => panelRef.current?.focus(), 0);
    const focusableSelector = [
      'button:not([disabled])',
      'a[href]',
      'input:not([disabled])',
      'textarea:not([disabled])',
      'select:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(focusableSelector))
        .filter(el => !el.hasAttribute('disabled') && el.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown, true);
      previousFocus?.focus();
    };
  }, [isOpen]);

  const handleScan = async () => {
    if (!workspacePath) return;
    setPhase('scanning');
    setError(null);
    setScannedFiles([]);
    setExpandedFiles(new Set());
    try {
      const files = await invoke<ScannedFile[]>('scan_project_files', { projectPath: workspacePath });
      setScannedFiles(files);
      setPhase(files.length > 0 ? 'review' : 'idle');
      if (files.length === 0) setError(t('projctx.err_no_files', 'No project context files found in this folder.'));
    } catch (e) {
      setError(String(e));
      setPhase('idle');
    }
  };

  const handleApprove = async () => {
    if (!workspacePath || scannedFiles.length === 0) return;
    setPhase('saving');
    setError(null);
    try {
      const ctx = await invoke<ProjectContextRecord>('save_project_context', {
        projectPath: workspacePath,
        files: scannedFiles,
        summary: summary.trim() || null,
      });
      setActiveContext(ctx);
      onContextChanged(ctx);
      setPhase('active');
      setScannedFiles([]);
    } catch (e) {
      setError(String(e));
      setPhase('review');
    }
  };

  const handleDeactivate = async () => {
    if (!workspacePath) return;
    try {
      await invoke('deactivate_project_context', { projectPath: workspacePath });
      setActiveContext(null);
      onContextChanged(null);
      setPhase('idle');
    } catch (e) {
      setError(String(e));
    }
  };

  const handleLoadVersions = async () => {
    if (!workspacePath) return;
    try {
      const v = await invoke<ProjectContextRecord[]>('list_project_context_versions', { projectPath: workspacePath });
      setVersions(v);
      setShowVersions(true);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleActivateVersion = async (id: string) => {
    if (!workspacePath) return;
    try {
      await invoke('activate_project_context_version', { id, projectPath: workspacePath });
      await loadActiveContext();
      setShowVersions(false);
    } catch (e) {
      setError(String(e));
    }
  };

  const toggleFile = (path: string) => {
    setExpandedFiles(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  if (!isOpen) return null;

  const totalBytes = scannedFiles.reduce((a, f) => a + f.size_bytes, 0);

  return (
    <div className="pctx-overlay" onClick={onClose}>
      <div
        ref={panelRef}
        className="pctx-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={e => e.stopPropagation()}
      >

        {/* Header */}
        <div className="pctx-header">
          <span id={titleId} className="pctx-title">{t('projctx.title', '🧠 Project Context')}</span>
          <button className="pctx-close" type="button" aria-label="Close project context panel" onClick={onClose}>✕</button>
        </div>

        <div className="pctx-body">
          {!workspacePath ? (
            <div className="pctx-empty">{t('projctx.open_folder_first', 'Open a folder in the IDE first.')}</div>
          ) : (
            <>
              <div className="pctx-path">{workspacePath}</div>

              {error && (
                <div className="pctx-error">{error}</div>
              )}

              {/* ── IDLE: no context saved ── */}
              {phase === 'idle' && (
                <div className="pctx-section">
                  <p className="pctx-desc">
                    {t('projctx.idle_desc', "Scan this project's README, ROADMAP, config files, and governance docs. After you approve, the extracted context will be injected into every IDE prompt.")}
                  </p>
                  <button className="pctx-btn pctx-btn--primary" onClick={handleScan}>
                    {t('projctx.scan_btn', '🔍 Scan Project Files')}
                  </button>
                </div>
              )}

              {/* ── SCANNING ── */}
              {phase === 'scanning' && (
                <div className="pctx-section pctx-scanning">
                  <div className="pctx-spinner" />
                  {t('projctx.scanning', 'Scanning project files…')}
                </div>
              )}

              {/* ── REVIEW: approval diff ── */}
              {phase === 'review' && scannedFiles.length > 0 && (
                <div className="pctx-section">
                  <div className="pctx-review-header">
                    <span className="pctx-review-count">
                      {scannedFiles.length} file{scannedFiles.length !== 1 ? 's' : ''} found · {fmtBytes(totalBytes)} total
                    </span>
                    <span className="pctx-review-note">{t('projctx.review_note', 'Review before injecting ↓')}</span>
                  </div>

                  <div className="pctx-file-list">
                    {scannedFiles.map(f => (
                      <div key={f.relative_path} className="pctx-file">
                        <div
                          className="pctx-file-header"
                          onClick={() => toggleFile(f.relative_path)}
                        >
                          <span className="pctx-file-chevron">
                            {expandedFiles.has(f.relative_path) ? '▼' : '▶'}
                          </span>
                          <span className="pctx-file-name">{f.relative_path}</span>
                          <span className="pctx-file-size">{fmtBytes(f.size_bytes)}</span>
                          {f.truncated && <span className="pctx-file-trunc">truncated</span>}
                        </div>
                        {expandedFiles.has(f.relative_path) && (
                          <pre className="pctx-file-preview">{f.content}</pre>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="pctx-summary-wrap">
                    <label className="pctx-summary-label">
                      {t('projctx.summary_label', 'Optional note (injected as context header):')}
                    </label>
                    <textarea
                      className="pctx-summary-input"
                      value={summary}
                      onChange={e => setSummary(e.target.value)}
                      placeholder={t('projctx.summary_placeholder', 'e.g. Tauri + Rust + React desktop app, Windows-first, SQLite for persistence')}
                      rows={2}
                    />
                  </div>

                  <div className="pctx-approve-row">
                    <button className="pctx-btn pctx-btn--primary" onClick={handleApprove}>
                      {t('projctx.approve_inject', '✓ Approve & Inject')}
                    </button>
                    <button className="pctx-btn pctx-btn--ghost" onClick={() => setPhase('idle')}>
                      {t('projctx.cancel', 'Cancel')}
                    </button>
                  </div>
                </div>
              )}

              {/* ── SAVING ── */}
              {phase === 'saving' && (
                <div className="pctx-section pctx-scanning">
                  <div className="pctx-spinner" />
                  {t('projctx.saving', 'Saving context…')}
                </div>
              )}

              {/* ── ACTIVE ── */}
              {phase === 'active' && activeContext && (
                <div className="pctx-section">
                  <div className="pctx-active-badge">
                    <span className="pctx-active-dot" />
                    <span>{t('projctx.active_v', 'Active — v')}{activeContext.version}</span>
                    <span className="pctx-active-files">
                      {activeContext.files.length} file{activeContext.files.length !== 1 ? 's' : ''} ·{' '}
                      {fmtBytes(activeContext.files.reduce((a, f) => a + f.size_bytes, 0))}
                    </span>
                  </div>

                  {activeContext.summary && (
                    <div className="pctx-active-summary">{activeContext.summary}</div>
                  )}

                  {activeContext.approved_at && (
                    <div className="pctx-active-date">{t('projctx.approved', 'Approved')} {fmtDate(activeContext.approved_at)}</div>
                  )}

                  <div className="pctx-file-list">
                    {activeContext.files.map(f => (
                      <div key={f.relative_path} className="pctx-file">
                        <div
                          className="pctx-file-header"
                          onClick={() => toggleFile(f.relative_path)}
                        >
                          <span className="pctx-file-chevron">
                            {expandedFiles.has(f.relative_path) ? '▼' : '▶'}
                          </span>
                          <span className="pctx-file-name">{f.relative_path}</span>
                          <span className="pctx-file-size">{fmtBytes(f.size_bytes)}</span>
                          {f.truncated && <span className="pctx-file-trunc">truncated</span>}
                        </div>
                        {expandedFiles.has(f.relative_path) && (
                          <pre className="pctx-file-preview">{f.content}</pre>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="pctx-action-row">
                    <button className="pctx-btn pctx-btn--primary" onClick={handleScan}>
                      {t('projctx.rescan', '↺ Re-scan')}
                    </button>
                    <button className="pctx-btn pctx-btn--ghost" onClick={handleLoadVersions}>
                      {t('projctx.history', 'History')}
                    </button>
                    <button className="pctx-btn pctx-btn--danger" onClick={handleDeactivate}>
                      {t('projctx.deactivate', 'Deactivate')}
                    </button>
                  </div>

                  {showVersions && versions.length > 0 && (
                    <div className="pctx-versions">
                      <div className="pctx-versions-title">{t('projctx.version_history', 'Version History')}</div>
                      {versions.map(v => (
                        <div key={v.id} className={`pctx-version-row${v.is_active ? ' pctx-version-row--active' : ''}`}>
                          <span className="pctx-version-num">v{v.version}</span>
                          <span className="pctx-version-files">{v.files.length} files</span>
                          <span className="pctx-version-date">
                            {v.approved_at ? fmtDate(v.approved_at) : '—'}
                          </span>
                          {!v.is_active && (
                            <button
                              className="pctx-btn pctx-btn--xs"
                              onClick={() => handleActivateVersion(v.id)}
                            >
                              {t('projctx.restore', 'Restore')}
                            </button>
                          )}
                          {v.is_active && <span className="pctx-version-active-tag">{t('projctx.version_active_tag', 'active')}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
