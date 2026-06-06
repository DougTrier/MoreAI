// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './WorkflowInbox.css';
import { useTranslation } from '../i18n';

interface SessionPattern {
  id: string;
  sequence_hash: string;
  step_count: number;
  occurrence_count: number;
  last_seen_at: string;
  suggested_pipeline_json: string;
}

export default function WorkflowInbox() {
  const { t } = useTranslation();
  const [patterns, setPatterns] = useState<SessionPattern[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);

  const fetchPatterns = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await invoke<SessionPattern[]>('get_pattern_suggestions');
      setPatterns(res);
    } catch (e) {
      setError(`Failed to load suggestions: ${e}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPatterns();
  }, []);

  const handleDismiss = async (id: string) => {
    setActionInProgress(id);
    try {
      await invoke('dismiss_pattern', { id });
      setPatterns(prev => prev.filter(p => p.id !== id));
    } catch (e) {
      setError(`Failed to dismiss: ${e}`);
    } finally {
      setActionInProgress(null);
    }
  };

  const handleTurnIntoPipeline = async (id: string) => {
    setActionInProgress(id);
    try {
      await invoke('turn_pattern_into_pipeline', { id });
      setPatterns(prev => prev.filter(p => p.id !== id));
      alert('Successfully created pipeline!');
    } catch (e) {
      setError(`Failed to create pipeline: ${e}`);
    } finally {
      setActionInProgress(null);
    }
  };

  return (
    <div className="workflow-inbox">
      <div className="inbox-header">
        <h3>{t('wfinbox.title', 'Pattern Suggestions Inbox')}</h3>
        <p>{t('wfinbox.subtitle', 'I noticed you perform these sequences often. Turn them into reusable pipelines?')}</p>
        <button className="btn-refresh" onClick={fetchPatterns} disabled={loading}>
          {loading ? t('wfinbox.scanning', 'Scanning...') : t('wfinbox.scan_now', 'Scan Now')}
        </button>
      </div>

      {error && <div className="inbox-error">{error}</div>}

      <div className="inbox-list">
        {patterns.length === 0 && !loading && (
          <div className="inbox-empty">{t('wfinbox.empty', 'No recurring patterns detected yet. Keep working!')}</div>
        )}

        {patterns.map(p => {
          let steps = [];
          try {
            steps = JSON.parse(p.suggested_pipeline_json);
          } catch (_e) {
            steps = [{ content: 'Invalid JSON pipeline data' }];
          }

          return (
            <div key={p.id} className="inbox-item">
              <div className="inbox-item-meta">
                <span className="badge-count">{p.occurrence_count}x</span>
                <span>{t('wfinbox.repeated_sequence', 'Repeated')} {p.step_count}{t('wfinbox.step_sequence_suffix', '-step sequence')}</span>
                <span className="meta-time">{t('wfinbox.last_seen', 'Last seen:')} {new Date(p.last_seen_at).toLocaleTimeString()}</span>
              </div>
              <div className="inbox-item-preview">
                {steps.map((s: any, idx: number) => (
                  <div key={idx} className="preview-step">
                    <span className="step-num">{idx + 1}</span>
                    <span className="step-content">{s.content?.substring(0, 50)}...</span>
                  </div>
                ))}
              </div>
              <div className="inbox-item-actions">
                <button
                  className="btn-turn-pipeline"
                  onClick={() => handleTurnIntoPipeline(p.id)}
                  disabled={actionInProgress === p.id}
                >
                  {t('wfinbox.turn_into_pipeline', 'Turn into Pipeline')}
                </button>
                <button
                  className="btn-dismiss"
                  onClick={() => handleDismiss(p.id)}
                  disabled={actionInProgress === p.id}
                >
                  {t('wfinbox.dismiss', 'Dismiss')}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
