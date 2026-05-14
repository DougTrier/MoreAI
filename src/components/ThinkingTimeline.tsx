// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './ThinkingTimeline.css';

export interface OutcomeMetrics {
  latency_ms: number;
  cost_cents: number;
  quality_score: number | null;
}

export interface JournalEntry {
  id: string;
  session_id: string;
  intent_summary: string;
  pipeline_id: string | null;
  models_used_json: string;
  outcome_metrics_json: string;
  user_annotation: string | null;
  output_sample_refs_json: string | null;
  created_at: string;
}

export interface JournalFilter {
  start_date: string | null;
  end_date: string | null;
  model_id: string | null;
  pipeline_id: string | null;
  min_quality_score: number | null;
}

export default function ThinkingTimeline() {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<JournalFilter>({
    start_date: null,
    end_date: null,
    model_id: null,
    pipeline_id: null,
    min_quality_score: null
  });

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [annotationText, setAnnotationText] = useState('');

  const loadEntries = async () => {
    setLoading(true);
    try {
      const data = await invoke<JournalEntry[]>('get_journal_entries', { filter });
      setEntries(data);
    } catch (e) {
      console.error('Failed to load journal entries:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadEntries();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  const handleAnnotate = async (id: string) => {
    try {
      await invoke('annotate_journal_entry', { id, annotation: annotationText });
      setEntries(prev => prev.map(e => e.id === id ? { ...e, user_annotation: annotationText } : e));
      alert('Annotation saved.');
    } catch (e) {
      alert(`Failed to save annotation: ${e}`);
    }
  };

  const handleExport = async () => {
    try {
      const path = await invoke<string>('export_journal');
      alert(`Journal exported successfully to:\n${path}`);
    } catch (e) {
      if (e !== 'Export cancelled') {
        alert(`Failed to export journal: ${e}`);
      }
    }
  };

  const handleExportTrainingData = async () => {
    try {
      const path = await invoke<string>('export_journal_as_intent_training_data');
      alert(`Training data exported successfully to:\n${path}`);
    } catch (e) {
      if (e !== 'Export cancelled') {
        alert(`Failed to export training data: ${e}`);
      }
    }
  };

  const getNodeColorClass = (outcomeJson: string) => {
    try {
      const outcome = JSON.parse(outcomeJson) as OutcomeMetrics;
      if (outcome.quality_score !== null && outcome.quality_score < 0.7) return 'node-red';
      if (outcome.latency_ms < 2000) return 'node-green';
      if (outcome.latency_ms >= 2000 && outcome.latency_ms <= 10000) return 'node-yellow';
      return 'node-red'; // > 10s is a bottleneck/error
    } catch {
      return 'node-red'; // Parsing error defaults to red
    }
  };

  return (
    <div className="timeline-workspace">
      <div className="timeline-header">
        <div>
          <h2>{t('thinking.title', 'Decision Journal')}</h2>
          <p>{t('thinking.subtitle', 'Workflow Archaeology: See how your pipelines evolved over time.')}</p>
        </div>
        <div className="timeline-header-actions">
          <button className="btn-export" onClick={handleExport}>{t('thinking.exportMarkdown', 'Export Markdown')}</button>
          <button className="btn-export-train" onClick={handleExportTrainingData}>{t('thinking.exportJsonl', 'Export JSONL for Training')}</button>
        </div>
      </div>

      <div className="timeline-filters">
        <input
          type="number"
          placeholder={t('thinking.filterQuality', 'Min Quality (e.g. 0.8)')}
          step="0.1"
          max="1"
          min="0"
          onChange={e => setFilter(f => ({ ...f, min_quality_score: e.target.value ? parseFloat(e.target.value) : null }))}
        />
        <input
          type="text"
          placeholder={t('thinking.filterModel', 'Filter by Model ID')}
          onChange={e => setFilter(f => ({ ...f, model_id: e.target.value || null }))}
        />
        <input
          type="text"
          placeholder={t('thinking.filterPipeline', 'Filter by Pipeline ID')}
          onChange={e => setFilter(f => ({ ...f, pipeline_id: e.target.value || null }))}
        />
      </div>

      <div className="timeline-container">
        {loading ? (
          <div className="timeline-loading">{t('thinking.loading', 'Loading archaeology data...')}</div>
        ) : entries.length === 0 ? (
          <div className="timeline-empty">{t('thinking.empty', 'No journal entries found matching these criteria.')}</div>
        ) : (
          <div className="timeline-track">
            {entries.map(entry => {
              const outcome = JSON.parse(entry.outcome_metrics_json) as OutcomeMetrics;
              const models = JSON.parse(entry.models_used_json) as string[];
              const isExpanded = expandedId === entry.id;

              return (
                <div key={entry.id} className="timeline-item">
                  <div className={`timeline-node ${getNodeColorClass(entry.outcome_metrics_json)}`}></div>
                  <div className="timeline-content" onClick={() => {
                    setExpandedId(isExpanded ? null : entry.id);
                    if (!isExpanded) setAnnotationText(entry.user_annotation || '');
                  }}>
                    <div className="timeline-content-header">
                      <span className="timeline-date">{new Date(entry.created_at).toLocaleString()}</span>
                      <span className="timeline-intent">{entry.intent_summary}</span>
                    </div>

                    <div className="timeline-metrics">
                      <span>⚡ {outcome.latency_ms}ms</span>
                      <span>💰 {(outcome.cost_cents).toFixed(2)}¢</span>
                      {outcome.quality_score !== null && <span>⭐ {(outcome.quality_score * 100).toFixed(0)}%</span>}
                    </div>

                    {isExpanded && (
                      <div className="timeline-expanded" onClick={e => e.stopPropagation()}>
                        <div className="timeline-detail-row">
                          <strong>{t('thinking.pipeline', 'Pipeline:')}</strong> {entry.pipeline_id || t('thinking.adHoc', 'Ad-hoc Agent')}
                        </div>
                        <div className="timeline-detail-row">
                          <strong>{t('thinking.models', 'Models:')}</strong> {models.join(', ')}
                        </div>

                        <div className="timeline-annotation-box">
                          <label>{t('thinking.annotationLabel', 'Decision Annotation / Notes:')}</label>
                          <textarea
                            value={annotationText}
                            onChange={e => setAnnotationText(e.target.value)}
                            placeholder={t('thinking.annotationPlaceholder', 'Why did you choose this pipeline over the other one? Did the model perform well?')}
                          />
                          <button onClick={() => handleAnnotate(entry.id)}>{t('thinking.saveNote', 'Save Note')}</button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
