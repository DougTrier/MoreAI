// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// DORMANT COMPONENT — AUD-HIGH-015 / Phase 12.1
// Not wired to any app route. Backing commands return simulated data.
// Do not add an app route until real memory commands are implemented.

import { useState, useEffect } from 'react';
import { useTranslation } from '../i18n';
import { useProject } from '../lib/projectContext';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer } from 'recharts';
import './MemoryDashboardWorkspace.css';

interface MemoryEntry {
  id: string;
  layer: string;
  key: string;
  value: string;
  confidence: number;
  locked: boolean;
  provenance: string;
  last_reinforced: string;
  created_at: string;
  governance_tier?: string;
  annotation?: string;
  status?: 'ACTIVE' | 'PENDING' | 'REJECTED' | 'ARCHIVED';
  explanation?: string;
}

interface LearningReport {
  events_processed: number;
  candidates_extracted: number;
  governance_blocked: number;
  awaiting_review: number;
  timestamp: string;
}

interface ConfidenceHistory {
  date: string;
  confidence: number;
  event: 'creation' | 'reinforcement' | 'decay' | 'conflict_resolved';
}

interface ProvenanceStep {
  date: string;
  action: string;
  source: string;
}

interface ConflictWarning {
  id: string;
  entryAKey: string;
  entryBKey: string;
  description: string;
  detected_at: string;
}

interface PollutionAlert {
  id: string;
  key: string;
  failure_rate: number;
  total_uses: number;
  flagged_at: string;
}

interface GovernanceLock {
  id: string;
  key: string;
  tier: string;
  blocked_attempts: number;
  last_blocked: string;
}

type DashboardTab = 'active' | 'pending' | 'conflicts' | 'locks';

export default function MemoryDashboardWorkspace() {
  const { t } = useTranslation();
  const { activeProjectId } = useProject();
  
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  
  // Action States
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState<string>('');
  const [annotatingId, setAnnotatingId] = useState<string | null>(null);
  const [annotateValue, setAnnotateValue] = useState<string>('');

  // Pipeline & DB States
  const [dbSize, setDbSize] = useState<number>(0);
  const [learningReport, setLearningReport] = useState<LearningReport | null>(null);
  const [runningPipeline, setRunningPipeline] = useState(false);

  // Tabs & Modal
  const [activeTab, setActiveTab] = useState<DashboardTab>('active');
  const [selectedEntry, setSelectedEntry] = useState<MemoryEntry | null>(null);
  const [historyData, setHistoryData] = useState<ConfidenceHistory[]>([]);
  const [provenanceData, setProvenanceData] = useState<ProvenanceStep[]>([]);
  
  // Conflict, Lock & Pollution Data
  const [conflicts, setConflicts] = useState<ConflictWarning[]>([]);
  const [locks, setLocks] = useState<GovernanceLock[]>([]);
  const [pollutionAlerts, setPollutionAlerts] = useState<PollutionAlert[]>([]);

  // Filters
  const [layerFilter, setLayerFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  
  // Lazy Loading / Virtual Scroll
  const [visibleCount, setVisibleCount] = useState(50);
  
  useEffect(() => {
    fetchMemory();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  const fetchMemory = async () => {
    setLoading(true);
    try {
      // In a real implementation, this would call a Tauri command that returns
      // all non-archived memory entries across layers.
      // For now, we simulate fetching data.
      const mockData: MemoryEntry[] = [
        {
          id: '1',
          layer: 'workflow',
          key: 'preferred_model',
          value: 'Claude 3.5 Sonnet',
          confidence: 0.85,
          locked: false,
          provenance: 'Chat',
          last_reinforced: new Date().toISOString(),
          created_at: new Date(Date.now() - 86400000 * 5).toISOString(),
        },
        {
          id: '2',
          layer: 'governance',
          key: 'code_style',
          value: 'Strict TypeScript, no any',
          confidence: 0.99,
          locked: true,
          provenance: 'Settings',
          last_reinforced: new Date().toISOString(),
          created_at: new Date(Date.now() - 86400000 * 10).toISOString(),
          governance_tier: 'Hard Constraint',
        },
        {
          id: '3',
          layer: 'code_brain',
          key: 'react_component_structure',
          value: 'export default function X() { ... }',
          confidence: 0.72,
          locked: false,
          provenance: 'IDE',
          last_reinforced: new Date(Date.now() - 86400000 * 2).toISOString(),
          created_at: new Date(Date.now() - 86400000 * 20).toISOString(),
        }
      ];
      setEntries(mockData);

      setConflicts([
        {
          id: 'c1',
          entryAKey: 'preferred_model',
          entryBKey: 'fallback_model',
          description: 'Preferred model conflicts with team-enforced model policy.',
          detected_at: new Date().toISOString()
        }
      ]);

      setLocks([
        {
          id: 'l1',
          key: 'code_style',
          tier: 'Hard Constraint',
          blocked_attempts: 14,
          last_blocked: new Date().toISOString()
        }
      ]);

      setPollutionAlerts([
        {
          id: '1',
          key: 'preferred_model',
          failure_rate: 0.35,
          total_uses: 40,
          flagged_at: new Date().toISOString()
        }
      ]);
      
      // Mock PENDING entries for the review queue
      setEntries(prev => [
        ...prev,
        {
          id: 'p1',
          layer: 'workflow',
          key: 'detected_PreferenceRule',
          value: 'User prefers dark mode UI for React components',
          confidence: 0.30,
          locked: false,
          provenance: 'PatternExtractor',
          last_reinforced: new Date().toISOString(),
          created_at: new Date().toISOString(),
          status: 'PENDING',
          explanation: 'Pattern extracted via PreferenceRule because 8 events occurred within 3600 seconds.'
        }
      ]);

      // Mock DB Size
      setDbSize(450 * 1024 * 1024); // 450MB
    } catch (err) {
      console.error('Failed to fetch memory:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchDetails = async (entry: MemoryEntry) => {
    setSelectedEntry(entry);
    // Mock history
    const baseDate = Date.now() - 86400000 * 30;
    setHistoryData([
      { date: new Date(baseDate).toLocaleDateString(), confidence: 30, event: 'creation' },
      { date: new Date(baseDate + 86400000 * 5).toLocaleDateString(), confidence: 50, event: 'reinforcement' },
      { date: new Date(baseDate + 86400000 * 15).toLocaleDateString(), confidence: 40, event: 'decay' },
      { date: new Date(baseDate + 86400000 * 20).toLocaleDateString(), confidence: 85, event: 'reinforcement' },
    ]);
    
    // Mock provenance
    setProvenanceData([
      { date: new Date(baseDate).toLocaleString(), action: 'Pattern extracted from user chat behavior', source: 'ChatWorkspace' },
      { date: new Date(baseDate + 86400000 * 5).toLocaleString(), action: 'Reinforced: User accepted similar suggestion', source: 'IDEWorkspace' },
      { date: new Date(baseDate + 86400000 * 20).toLocaleString(), action: 'Reinforced: User manually locked entry', source: 'MemoryDashboard' }
    ]);
  };

  const handleToggleLock = async (id: string, currentlyLocked: boolean) => {
    try {
      // await invoke('toggle_memory_lock', { id, locked: !currentlyLocked });
      setEntries(prev => prev.map(e => e.id === id ? { ...e, locked: !currentlyLocked } : e));
    } catch (err) {
      console.error('Failed to toggle lock:', err);
    }
  };

  const handleEditSave = (id: string) => {
    setEntries(prev => prev.map(e => e.id === id ? { ...e, value: editValue } : e));
    setEditingId(null);
  };

  const handleDelete = (id: string) => {
    const reason = prompt(t('omaif.action.deletePrompt', 'Reason for archiving (this will not hard-delete):'));
    if (reason !== null) {
      setEntries(prev => prev.filter(e => e.id !== id));
    }
  };

  const handleExport = (entry: MemoryEntry) => {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(entry, null, 2));
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", dataStr);
    downloadAnchorNode.setAttribute("download", `memory_${entry.key}.json`);
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
  };

  const handleRollback = (_id: string) => {
    if (confirm(t('omaif.action.rollbackConfirm', 'Are you sure you want to rollback to the previous state?'))) {
      // Stub for rollback logic
      alert('Rolled back to previous state from audit log.');
    }
  };

  const handleAnnotateSave = (id: string) => {
    setEntries(prev => prev.map(e => e.id === id ? { ...e, annotation: annotateValue } : e));
    setAnnotatingId(null);
  };

  const handleRunPipeline = async () => {
    setRunningPipeline(true);
    try {
      // const report = await invoke<LearningReport>('run_learning_pipeline');
      const mockReport: LearningReport = {
        events_processed: 142,
        candidates_extracted: 3,
        governance_blocked: 1,
        awaiting_review: 2,
        timestamp: Date.now().toString()
      };
      setLearningReport(mockReport);
      
      // Add a mock pending entry to simulate new pipeline results
      setEntries(prev => [
        {
          id: `p_${Date.now()}`,
          layer: 'workflow',
          key: 'detected_CorrectionRule',
          value: 'User avoids generic error messages',
          confidence: 0.30,
          locked: false,
          provenance: 'PatternExtractor',
          last_reinforced: new Date().toISOString(),
          created_at: new Date().toISOString(),
          status: 'PENDING',
          explanation: 'Pattern extracted via CorrectionRule because 3 edits occurred rapidly.'
        },
        ...prev
      ]);
      
      // Switch to pending tab
      setActiveTab('pending');
    } catch (e) {
      console.error(e);
    } finally {
      setRunningPipeline(false);
    }
  };

  const handleAcknowledgePending = async (id: string) => {
    try {
      // await invoke('acknowledge_pending_memory', { id });
      
      // Mock Minimum Signal Threshold enforcement (since we aren't calling the actual rust backend right now)
      entries.find(e => e.id === id);
      const rc = 0; // Mock reinforcement count
      if (rc < 5) {
        alert(t('memory.minSignalThreshold', 'Minimum Signal Threshold not met. This pattern has {{rc}}/5 confirming events required for activation.').replace('{{rc}}', String(rc)));
        return;
      }
      
      setEntries(prev => prev.map(e => e.id === id ? { ...e, status: 'ACTIVE' } : e));
    } catch (err) {
      alert(String(err));
    }
  };

  const handleRejectPending = async (id: string) => {
    // await invoke('reject_pending_memory', { id });
    setEntries(prev => prev.map(e => e.id === id ? { ...e, status: 'REJECTED' } : e));
  };

  const filteredEntries = entries.filter(e => {
    if (activeTab === 'active' && e.status === 'PENDING') return false;
    if (activeTab === 'pending' && e.status !== 'PENDING') return false;
    
    if (layerFilter !== 'all' && e.layer !== layerFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return e.key.toLowerCase().includes(q) || e.value.toLowerCase().includes(q);
    }
    return true;
  });

  const displayedEntries = filteredEntries.slice(0, visibleCount);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const bottom = e.currentTarget.scrollHeight - e.currentTarget.scrollTop <= e.currentTarget.clientHeight + 100;
    if (bottom && visibleCount < filteredEntries.length) {
      setVisibleCount(prev => prev + 50);
    }
  };

  return (
    <div className="memory-workspace" onScroll={handleScroll}>
      <div className="memory-header">
        <h1>{t('memory.dashboard.title', 'Operational Memory')}</h1>
        <p>{t('memory.dashboard.subtitle', 'Inspect and manage everything More AI has learned about your workflow.')}</p>
        
        <div className="memory-dashboard-tabs">
          <button 
            className={`memory-tab-btn ${activeTab === 'active' ? 'active' : ''}`}
            onClick={() => setActiveTab('active')}
          >
            {t('memory.activeMemory', 'Active Memory')}
          </button>
          <button 
            className={`memory-tab-btn ${activeTab === 'pending' ? 'active' : ''}`}
            onClick={() => setActiveTab('pending')}
          >
            {t('omaif.pipeline.awaitingReview', 'Awaiting your review')} 
            {entries.filter(e => e.status === 'PENDING').length > 0 && 
              <span className="memory-badge-count memory-badge-count--accent">{entries.filter(e => e.status === 'PENDING').length}</span>
            }
          </button>
          <button 
            className={`memory-tab-btn ${activeTab === 'conflicts' ? 'active' : ''}`}
            onClick={() => setActiveTab('conflicts')}
          >
            {t('memory.conflicts', 'Conflicts')} {conflicts.length > 0 && <span className="memory-badge-count">{conflicts.length}</span>}
          </button>
          <button 
            className={`memory-tab-btn ${activeTab === 'locks' ? 'active' : ''}`}
            onClick={() => setActiveTab('locks')}
          >
            {t('memory.governanceLocks', 'Governance Locks')} {locks.length > 0 && <span className="memory-badge-count">{locks.length}</span>}
          </button>
        </div>
      </div>
      
      {/* Risk 5: DB Size Management Alert */}
      {dbSize > 500 * 1024 * 1024 && (
        <div className="memory-db-alert">
          <span>?? {t('omaif.risk.dbSizeLimit', 'Operational Memory DB exceeds 500MB. Consider archiving old memory.')}</span>
          <button className="btn-secondary btn-sm">{t('omaif.action.exportPrune', 'Export and prune')}</button>
        </div>
      )}
      
      {activeTab === 'active' && (
        <>
          {pollutionAlerts.length > 0 && (
            <div className="memory-pollution-alerts">
              <h4>
                <span>??</span> {t('omaif.risk.pollutionTitle', 'Pollution Sweep: Patterns with high failure rate')}
              </h4>
              <p>
                {t('memory.pollutionDesc', 'These active patterns have failed or been overridden in over 30% of their recent applications.')}
              </p>
              <div className="memory-pollution-list">
                {pollutionAlerts.map(alert => (
                  <div key={alert.id} className="memory-pollution-item">
                    <div className="memory-pollution-info">
                      <strong>{alert.key}</strong>
                      <span className="memory-pollution-failure">{t('memory.failureRate', 'Failure rate:')} {Math.round(alert.failure_rate * 100)}% ({alert.total_uses} {t('memory.uses', 'uses')})</span>
                    </div>
                    <div className="memory-pollution-actions">
                      <button className="btn-secondary btn-sm" onClick={() => setPollutionAlerts(prev => prev.filter(a => a.id !== alert.id))}>{t('memory.keepActive', 'Keep Active')}</button>
                      <button className="btn-secondary btn-sm" onClick={() => setPollutionAlerts(prev => prev.filter(a => a.id !== alert.id))}>{t('memory.archive', 'Archive')}</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="memory-toolbar">
        <div className="memory-filter">
          <label>{t('common.filter', 'Filter')}:</label>
          <select value={layerFilter} onChange={e => setLayerFilter(e.target.value)}>
            <option value="all">{t('common.all', 'All Layers')}</option>
            <option value="workflow">{t('omaif.layer.workflow', 'Personal Workflow')}</option>
            <option value="project">{t('omaif.layer.project', 'Project Memory')}</option>
            <option value="governance">{t('omaif.layer.governance', 'Governance')}</option>
            <option value="code_brain">{t('omaif.layer.codeBrain', 'Code Brain')}</option>
          </select>
        </div>
        
        <div className="memory-search">
          <input 
            type="text" 
            placeholder={t('common.search', 'Search memory...')}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
        </div>
      </div>
      
      <div className="memory-body">
        {loading ? (
          <div className="memory-no-data">{t('common.loading', 'Loading...')}</div>
        ) : filteredEntries.length === 0 ? (
          <div className="memory-no-data">{t('common.noResults', 'No memory entries found.')}</div>
        ) : (
          <div className="memory-grid">
            {displayedEntries.map(entry => (
              <div key={entry.id} className="memory-card">
                <div className="memory-card-header">
                  <div className="memory-card-title">{entry.key}</div>
                  <div className="memory-layer-badge">{entry.layer.replace('_', ' ')}</div>
                </div>
                
                <div className="memory-card-body">
                  {editingId === entry.id ? (
                    <div className="memory-edit-container">
                      <textarea 
                        value={editValue} 
                        onChange={e => setEditValue(e.target.value)}
                        className="memory-edit-textarea"
                      />
                      <div className="memory-edit-actions">
                        <button className="btn-primary btn-sm" onClick={() => handleEditSave(entry.id)}>{t('common.save', 'Save')}</button>
                        <button className="btn-secondary btn-sm" onClick={() => setEditingId(null)}>{t('common.cancel', 'Cancel')}</button>
                      </div>
                    </div>
                  ) : (
                    entry.value
                  )}
                  {annotatingId === entry.id ? (
                    <div className="memory-annotate-container">
                      <input 
                        type="text"
                        value={annotateValue} 
                        onChange={e => setAnnotateValue(e.target.value)}
                        className="memory-annotate-input"
                        placeholder={t('omaif.action.annotatePlaceholder', 'Why does this memory exist?')}
                        autoFocus
                      />
                      <div className="memory-edit-actions">
                        <button className="btn-primary btn-sm" onClick={() => handleAnnotateSave(entry.id)}>{t('common.save', 'Save')}</button>
                        <button className="btn-secondary btn-sm" onClick={() => setAnnotatingId(null)}>{t('common.cancel', 'Cancel')}</button>
                      </div>
                    </div>
                  ) : entry.annotation && editingId !== entry.id ? (
                    <div className="memory-annotation">
                      <strong>{t('common.note', 'Note')}:</strong> {entry.annotation}
                    </div>
                  ) : null}
                </div>
                
                <div className="memory-card-footer">
                  <div className="memory-confidence" title={`Confidence: ${Math.round(entry.confidence * 100)}%`}>
                    <div className="memory-confidence-bar">
                      <div 
                        className="memory-confidence-fill" 
                        style={{ width: `${Math.round(entry.confidence * 100)}%` }} 
                      />
                    </div>
                    {Math.round(entry.confidence * 100)}%
                  </div>
                  
                  <div className="memory-actions">
                    <button 
                      className="memory-btn"
                      onClick={() => handleToggleLock(entry.id, entry.locked)}
                      title={entry.locked ? t('omaif.action.unlock', 'Unlock Memory Entry') : t('omaif.action.lock', 'Lock Memory Entry')}
                    >
                      {entry.locked ? '??' : '??'}
                    </button>
                    <button className="memory-btn" title={t('common.edit', 'Edit')} onClick={() => { setEditingId(entry.id); setEditValue(entry.value); }}>??</button>
                    <button className="memory-btn" title={t('memory.annotate', 'Annotate')} onClick={() => { setAnnotatingId(entry.id); setAnnotateValue(entry.annotation || ''); }}>??</button>
                    <button className="memory-btn" title={t('memory.exportJson', 'Export JSON')} onClick={() => handleExport(entry)}>??</button>
                    <button className="memory-btn" title={t('memory.rollback', 'Rollback')} onClick={() => handleRollback(entry.id)}>?</button>
                    <button className="memory-btn" title={t('memory.deleteArchive', 'Delete / Archive')} onClick={() => handleDelete(entry.id)}>???</button>
                    <button
                      className="memory-btn"
                      title={t('memory.viewDetails', 'View Details, Graph & Provenance')}
                      onClick={() => fetchDetails(entry)}
                    >
                      ??
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      </>
      )}

      {activeTab === 'pending' && (
        <div className="memory-body">
          <div className="memory-pipeline-header">
            <div>
              <h3>{t('omaif.pipeline.title', 'Continuous Learning Pipeline')}</h3>
              <p>
                {t('memory.pipelineDesc', 'Patterns automatically extracted from your workflow events. They remain inactive until you acknowledge them.')}
              </p>
            </div>
            <button 
              className="btn-primary" 
              onClick={handleRunPipeline}
              disabled={runningPipeline}
            >
              {runningPipeline ? t('memory.pipelineRunning', 'Running Pipeline...') : t('omaif.pipeline.runNow', 'Run learning pipeline now')}
            </button>
          </div>

          {learningReport && (
            <div className="memory-pipeline-report">
              <h4>{t('omaif.pipeline.reportTitle', 'Last Pipeline Run Report')}</h4>
              <ul>
                <li>{learningReport.events_processed} {t('memory.eventsProcessed', 'events processed')}</li>
                <li>{learningReport.candidates_extracted} {t('memory.candidatesExtracted', 'candidates extracted')}</li>
                <li>{learningReport.governance_blocked} {t('memory.governanceBlocked', 'blocked by governance')}</li>
                <li>{learningReport.awaiting_review} {t('memory.awaitingReview', 'new patterns awaiting review')}</li>
              </ul>
            </div>
          )}

          {filteredEntries.length === 0 ? (
            <div className="memory-no-data">{t('memory.noPending', 'No pending patterns awaiting your review.')}</div>
          ) : (
            <div className="memory-grid">
              {displayedEntries.map(entry => (
                <div key={entry.id} className="memory-card memory-card--pending">
                  <div className="memory-card-header">
                    <div className="memory-card-title">{entry.key}</div>
                    <div className="memory-layer-badge memory-layer-badge--pending">{t('memory.pending', 'PENDING')}</div>
                  </div>

                  <div className="memory-card-body">
                    {entry.value}
                    {entry.explanation && (
                      <div className="memory-annotation memory-annotation--pending">
                        <strong>{t('memory.whyExtracted', 'Why this was extracted')}:</strong> {entry.explanation}
                      </div>
                    )}
                  </div>
                  
                  <div className="memory-card-footer">
                    <div className="memory-confidence" title={`${t('memory.bootstrapConfidence', 'Bootstrap Confidence')}: ${Math.round(entry.confidence * 100)}%`}>
                      <div className="memory-confidence-bar">
                        <div 
                          className="memory-confidence-fill" 
                          style={{ width: `${Math.round(entry.confidence * 100)}%` }}
                        />
                      </div>
                      {Math.round(entry.confidence * 100)}% ({t('memory.bootstrap', 'Bootstrap')})
                    </div>
                    
                    <div className="memory-actions">
                      <button className="btn-primary btn-sm" onClick={() => handleAcknowledgePending(entry.id)}>{t('memory.acknowledge', 'Acknowledge')}</button>
                      <button className="btn-secondary btn-sm" onClick={() => handleRejectPending(entry.id)}>{t('memory.reject', 'Reject')}</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'conflicts' && (
        <div className="memory-body">
          {conflicts.length === 0 ? (
            <div className="memory-no-data">{t('memory.noConflicts', 'No active conflicts detected.')}</div>
          ) : (
            <div className="memory-list">
              {conflicts.map(c => (
                <div key={c.id} className="memory-list-item memory-conflict-item">
                  <div className="memory-conflict-header">
                    <span className="memory-conflict-icon">??</span>
                    <strong>{t('memory.conflictWarning', 'Conflict Warning')}</strong>
                  </div>
                  <p>{c.description}</p>
                  <div className="memory-conflict-keys">
                    <code>{c.entryAKey}</code> vs <code>{c.entryBKey}</code>
                  </div>
                  <div className="memory-conflict-actions">
                    <button className="btn-primary memory-conflict-btn-gap">{t('memory.keepA', 'Keep A')}</button>
                    <button className="btn-primary memory-conflict-btn-gap">{t('memory.keepB', 'Keep B')}</button>
                    <button className="btn-secondary">{t('memory.archiveBoth', 'Archive Both')}</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === 'locks' && (
        <div className="memory-body">
          {locks.length === 0 ? (
            <div className="memory-no-data">{t('memory.noLocks', 'No active governance locks.')}</div>
          ) : (
            <div className="memory-list">
              {locks.map(l => (
                <div key={l.id} className="memory-list-item">
                  <div className="memory-lock-row">
                    <div>
                      <strong>{l.key}</strong>
                      <span className="memory-layer-badge memory-layer-badge--offset">{l.tier}</span>
                    </div>
                    <div className="memory-lock-blocked">
                      {t('memory.blockedAttempts', 'Blocked Agent Attempts')}: {l.blocked_attempts}
                    </div>
                  </div>
                  <div className="memory-lock-meta">
                    {t('memory.lastBlocked', 'Last blocked')}: {new Date(l.last_blocked).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Details Modal (Graph & Provenance) */}
      {selectedEntry && (
        <div className="memory-modal-overlay" onClick={() => setSelectedEntry(null)}>
          <div className="memory-modal" onClick={e => e.stopPropagation()}>
            <div className="memory-modal-header">
              <h2>{t('memory.modalTitle', 'Memory Details')}: <code>{selectedEntry.key}</code></h2>
              <button className="memory-btn" onClick={() => setSelectedEntry(null)} aria-label="Close">?</button>
            </div>
            
            <div className="memory-modal-body">
              <div className="memory-section">
                <h3>{t('memory.confidenceGraph', 'Confidence Graph')}</h3>
                <div className="memory-chart-container">
                  <ResponsiveContainer width="100%" height={200}>
                    <LineChart data={historyData} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" />
                      <XAxis dataKey="date" stroke="var(--text-secondary)" fontSize={12} />
                      <YAxis stroke="var(--text-secondary)" fontSize={12} domain={[0, 100]} />
                      <RechartsTooltip 
                        contentStyle={{ backgroundColor: 'var(--bg-secondary)', border: '1px solid var(--border-color)', borderRadius: '4px' }} 
                        itemStyle={{ color: 'var(--accent-color)' }}
                      />
                      <Line type="monotone" dataKey="confidence" stroke="var(--accent-color)" strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="memory-section">
                <h3>{t('memory.provenanceChain', 'Provenance Chain')}</h3>
                <div className="memory-provenance-timeline">
                  {provenanceData.map((step, idx) => (
                    <div key={idx} className="memory-provenance-step">
                      <div className="memory-provenance-dot" />
                      <div className="memory-provenance-content">
                        <div className="memory-provenance-date">{step.date}</div>
                        <div className="memory-provenance-action">{step.action}</div>
                        <div className="memory-provenance-source">{t('memory.source', 'Source')}: {step.source}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

