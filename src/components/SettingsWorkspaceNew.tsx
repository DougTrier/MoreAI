// Copyright © 2026 Doug Trier / Trier OS. MIT License.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './SettingsWorkspace.css';
import { useTranslation } from '../i18n';

interface GovernanceFile {
  name: string;
  path: string;
  size: number;
  content: string | null;
  is_valid: boolean;
  error_message: string | null;
  modified_at: string | null;
}

interface GovernanceState {
  path: string;
  exists: boolean;
  is_valid: boolean;
  files: GovernanceFile[];
  total_size: number;
  hash: string | null;
  error_message: string | null;
  total_scanned: number;
  valid_count: number;
  invalid_count: number;
  last_success_timestamp: string | null;
  last_failure_timestamp: string | null;
}

export default function SettingsWorkspace() {
  const { t } = useTranslation();
  const [govState, setGovState] = useState<GovernanceState | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [activeFile, setActiveFile] = useState<GovernanceFile | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  const fetchState = async () => {
    setIsLoading(true);
    try {
      const state = await invoke<GovernanceState>('get_governance_state');
      setGovState(state);
      setActiveFile(null);
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchState();
  }, []);

  const handleCreateFolder = async () => {
    try {
      await invoke('create_default_governance_folder');
      await fetchState();
    } catch (e) {
      alert("Failed to create folder: " + String(e));
    }
  };

  const handleOpenFolder = async () => {
    try {
      await invoke('open_governance_folder_in_os');
    } catch (e) {
      alert("Failed to open folder: " + String(e));
    }
  };

  const handleCopyFix = async (msg: string) => {
    try {
      await navigator.clipboard.writeText(msg);
      setCopyFeedback("Copied!");
      setTimeout(() => setCopyFeedback(null), 2000);
    } catch (e) {
      console.error("Failed to copy", e);
    }
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "N/A";
    try {
      return new Date(dateStr).toLocaleString();
    } catch {
      return dateStr;
    }
  };

  return (
    <div className="settings-container" data-testid="settings-workspace">
      <div className="settings-sidebar">
        <ul className="settings-nav">
          <li className="settings-nav-item active">{t('setnew.governance', 'Governance')}</li>
          <li className="settings-nav-item disabled" title={t('setnew.comingSoon', 'Coming soon')}>{t('setnew.dataBoundaries', 'Data Boundaries')}</li>
          <li className="settings-nav-item disabled" title={t('setnew.comingSoon', 'Coming soon')}>{t('setnew.appearance', 'Appearance')}</li>
        </ul>
      </div>

      <div className="settings-content">
        <div className="settings-header">
          <h2>{t('setnew.governanceManagement', 'Governance Management')}</h2>
          <p className="settings-description">
            {t('setnew.governanceDescription', 'The Governance Folder enforces deterministic project rules, security boundaries, and architectural standards as unskippable laws for every model task.')}
          </p>
        </div>

        {!govState ? (
          <div>{t('setnew.loadingState', 'Loading governance state...')}</div>
        ) : (
          <div className="gov-card">
            <div className="gov-card-header">
              <h3>{t('setnew.healthPanel', 'Governance Health Panel')}</h3>
              <div className="gov-actions">
                <button className="ide-btn-secondary" onClick={fetchState} disabled={isLoading}>
                  {isLoading ? t('setnew.refreshing', 'Refreshing...') : t('setnew.rescan', 'Re-scan Governance')}
                </button>
                {govState.exists && (
                  <button className="ide-btn-secondary" onClick={handleOpenFolder}>
                    {t('setnew.openFolder', 'Open Folder')}
                  </button>
                )}
              </div>
            </div>

            <div className="gov-details">
              <div className="gov-row">
                <span className="gov-label">{t('setnew.path', 'Path:')}</span>
                <span className="gov-value code">{govState.path}</span>
              </div>
              <div className="gov-row">
                <span className="gov-label">{t('setnew.status', 'Status:')}</span>
                {govState.exists ? (
                  govState.is_valid ? (
                    <span className="gov-value success">{t('setnew.statusValid', 'Active & Valid')}</span>
                  ) : (
                    <span className="gov-value error">{t('setnew.statusInvalid', 'Invalid — Execution Blocked')}</span>
                  )
                ) : (
                  <span className="gov-value error">{t('setnew.statusMissing', 'Missing Directory')}</span>
                )}
              </div>

              {govState.exists && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginTop: '1rem', padding: '1rem', backgroundColor: 'var(--bg-secondary)', borderRadius: '4px' }}>
                  <div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{t('setnew.totalScanned', 'Total Files Scanned')}</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 600 }}>{govState.total_scanned}</div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{t('setnew.fileHealth', 'File Health')}</div>
                    <div style={{ display: 'flex', gap: '1rem', fontSize: '0.9rem' }}>
                      <span style={{ color: 'var(--success-color)' }}>{govState.valid_count} {t('setnew.valid', 'Valid')}</span>
                      <span style={{ color: 'var(--error-color)' }}>{govState.invalid_count} {t('setnew.invalid', 'Invalid')}</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{t('setnew.lastSuccess', 'Last Successful Validation')}</div>
                    <div style={{ fontSize: '0.9rem', color: govState.last_success_timestamp ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                      {formatDate(govState.last_success_timestamp)}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>{t('setnew.lastFailure', 'Last Failure Timestamp')}</div>
                    <div style={{ fontSize: '0.9rem', color: govState.last_failure_timestamp ? 'var(--error-color)' : 'var(--text-muted)' }}>
                      {formatDate(govState.last_failure_timestamp)}
                    </div>
                  </div>
                </div>
              )}

              {govState.error_message && govState.invalid_count === 0 && !govState.exists && (
                <div className="gov-error-box" style={{ marginTop: '1rem' }}>
                  {govState.error_message}
                </div>
              )}

              {!govState.exists && (
                <div className="gov-create-box">
                  <p>{t('setnew.noGovDir', 'The required governance directory does not exist. AI task execution will be blocked until it is created.')}</p>
                  <button className="ide-btn-primary" onClick={handleCreateFolder}>
                    {t('setnew.createDefaultFolder', 'Create Default Folder')}
                  </button>
                </div>
              )}

              {govState.exists && (
                <>
                  {govState.is_valid && (
                    <div className="gov-row" style={{ marginTop: '1rem' }}>
                      <span className="gov-label">{t('setnew.activeHash', 'Active Hash:')}</span>
                      <span className="gov-value code accent">{govState.hash}</span>
                    </div>
                  )}
                  
                  <div className="gov-files-section" style={{ marginTop: '1.5rem' }}>
                    <h4>{t('setnew.fileDetails', 'File Details')}</h4>
                    <div className="gov-files-grid">
                      <div className="gov-files-list">
                        {govState.files.length === 0 ? (
                          <div className="gov-empty">{t('setnew.noMdFiles', 'No .md files found in governance folder.')}</div>
                        ) : (
                          govState.files.map(f => (
                            <div 
                              key={f.name} 
                              className={`gov-file-item ${activeFile?.name === f.name ? 'active' : ''}`}
                              onClick={() => setActiveFile(f)}
                              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <span style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: f.is_valid ? 'var(--success-color)' : 'var(--error-color)' }}></span>
                                <span className="gov-file-name" style={{ color: f.is_valid ? 'inherit' : 'var(--error-color)' }}>{f.name}</span>
                              </div>
                              <span className="gov-file-size">{(f.size / 1024).toFixed(1)} KB</span>
                            </div>
                          ))
                        )}
                      </div>
                      <div className="gov-file-preview">
                        {activeFile ? (
                          <>
                            <div className="gov-preview-header" style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem', marginBottom: '0.5rem' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                <strong>{activeFile.name}</strong>
                                <span className="gov-preview-readonly" style={{ color: activeFile.is_valid ? 'var(--success-color)' : 'var(--error-color)' }}>
                                  {activeFile.is_valid ? t('setnew.validLabel', 'VALID') : t('setnew.invalidLabel', 'INVALID')}
                                </span>
                              </div>
                              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                                {t('setnew.modified', 'Modified:')} {formatDate(activeFile.modified_at)}
                              </div>
                            </div>

                            {!activeFile.is_valid ? (
                              <div style={{ padding: '1rem', backgroundColor: 'rgba(var(--error-color-rgb), 0.1)', border: '1px solid var(--error-color)', borderRadius: '4px' }}>
                                <strong style={{ color: 'var(--error-color)', display: 'block', marginBottom: '0.5rem' }}>{t('setnew.detectedIssue', 'Detected Issue')}</strong>
                                <div style={{ fontSize: '0.9rem', marginBottom: '1rem' }}>{activeFile.error_message}</div>
                                
                                <button 
                                  className="ide-btn-secondary" 
                                  onClick={() => handleCopyFix(activeFile.error_message || '')}
                                >
                                  {copyFeedback || t('setnew.copyFixInstructions', 'Copy Fix Instructions')}
                                </button>
                              </div>
                            ) : (
                              <pre className="gov-preview-content" style={{ marginTop: '0' }}>{activeFile.content}</pre>
                            )}
                          </>
                        ) : (
                          <div className="gov-preview-empty">{t('setnew.selectFile', 'Select a file to view details')}</div>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

