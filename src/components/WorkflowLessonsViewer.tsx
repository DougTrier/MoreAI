// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * WorkflowLessonsViewer.tsx — Workflow Reflection Lessons Panel
 * ==============================================================
 * Displays structured lessons extracted from completed workflow sessions:
 * what worked, what failed, bottlenecks, underperforming models, and
 * user-facing quality scores. Enables users to annotate lessons for
 * future routing improvements.
 *
 * -- TAURI COMMANDS CONSUMED --
 *   get_workflow_lessons       — load lesson records
 *   reflect_on_session         — trigger reflection for a session
 *   annotate_workflow_lesson   — add user annotation to a lesson
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './WorkflowLessonsViewer.css';
import { useTranslation } from '../i18n';

interface WorkflowLesson {
  id: string;
  session_id?: string;
  pipeline_id?: string;
  what_worked: string[];
  what_failed: string[];
  bottlenecks: string[];
  underperforming_models: string[];
  unnecessary_context: string[];
  overall_quality_score: number;
  user_annotation?: string;
  created_at: string;
}

function QualityBar({ score }: { score: number }) {
  const pct = Math.round(score * 100);
  const color = score >= 0.75 ? 'var(--color-success)' : score >= 0.5 ? 'var(--color-warning)' : 'var(--color-error)';
  return (
    <div className="wlv-quality-bar-wrap">
      <div className="wlv-quality-bar" style={{ width: `${pct}%`, background: color }} />
      <span className="wlv-quality-label" style={{ color }}>{pct}%</span>
    </div>
  );
}

function TagList({ items, color }: { items: string[], color: string }) {
  if (items.length === 0) return <span className="wlv-none">—</span>;
  return (
    <div className="wlv-tag-list">
      {items.map((item, i) => (
        <span key={i} className="wlv-tag" style={{ borderColor: color, color }}>{item}</span>
      ))}
    </div>
  );
}

export default function WorkflowLessonsViewer() {
  const { t } = useTranslation();
  const [lessons, setLessons] = useState<WorkflowLesson[]>([]);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [annotation, setAnnotation] = useState('');
  const [annotating, setAnnotating] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await invoke<WorkflowLesson[]>('get_workflow_lessons', { limit: 50 });
      setLessons(result);
    } catch {}
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const saveAnnotation = useCallback(async (lessonId: string) => {
    if (!annotation.trim()) return;
    try {
      await invoke('annotate_workflow_lesson', { lessonId, annotation });
      setLessons(prev => prev.map(l => l.id === lessonId ? { ...l, user_annotation: annotation } : l));
      setAnnotating(null);
      setAnnotation('');
    } catch {}
  }, [annotation]);

  return (
    <div className="wlv-root">
      <div className="wlv-header">
        <span className="wlv-title">{t('wflessons.title', 'Workflow Lessons')}</span>
        <button className="wlv-btn" onClick={load} disabled={loading}>
          {loading ? t('wflessons.loading', 'Loading…') : t('wflessons.refresh', 'Refresh')}
        </button>
      </div>

      <div className="wlv-list">
        {lessons.length === 0 && !loading && (
          <div className="wlv-empty">{t('wflessons.empty', 'No lessons yet. Complete a workflow session to generate reflections.')}</div>
        )}
        {lessons.map(lesson => (
          <div key={lesson.id} className="wlv-card">
            <div className="wlv-card-header" onClick={() => setExpanded(expanded === lesson.id ? null : lesson.id)}>
              <div className="wlv-card-meta">
                <span className="wlv-date">{lesson.created_at.slice(0, 10)}</span>
                {lesson.session_id && <span className="wlv-session">{t('wflessons.session', 'Session')}: {lesson.session_id.slice(0, 8)}…</span>}
                {lesson.pipeline_id && <span className="wlv-session">{t('wflessons.pipeline', 'Pipeline')}: {lesson.pipeline_id.slice(0, 8)}…</span>}
              </div>
              <div className="wlv-card-right">
                <QualityBar score={lesson.overall_quality_score} />
                <span className="wlv-chevron">{expanded === lesson.id ? '▲' : '▼'}</span>
              </div>
            </div>

            {expanded === lesson.id && (
              <div className="wlv-card-body">
                <div className="wlv-section">
                  <span className="wlv-section-label wlv-success">{t('wflessons.what_worked', 'What worked')}</span>
                  <TagList items={lesson.what_worked} color="var(--color-success)" />
                </div>
                <div className="wlv-section">
                  <span className="wlv-section-label wlv-error">{t('wflessons.what_failed', 'What failed')}</span>
                  <TagList items={lesson.what_failed} color="var(--color-error)" />
                </div>
                {lesson.bottlenecks.length > 0 && (
                  <div className="wlv-section">
                    <span className="wlv-section-label wlv-warning">{t('wflessons.bottlenecks', 'Bottlenecks')}</span>
                    <TagList items={lesson.bottlenecks} color="var(--color-warning)" />
                  </div>
                )}
                {lesson.underperforming_models.length > 0 && (
                  <div className="wlv-section">
                    <span className="wlv-section-label wlv-dim">{t('wflessons.underperforming', 'Underperforming models')}</span>
                    <TagList items={lesson.underperforming_models} color="var(--color-text-dim)" />
                  </div>
                )}

                <div className="wlv-annotation-area">
                  {lesson.user_annotation && annotating !== lesson.id && (
                    <div className="wlv-existing-note">
                      <span className="wlv-note-label">{t('wflessons.note', 'Note')}:</span> {lesson.user_annotation}
                      <button className="wlv-edit-btn" onClick={() => { setAnnotating(lesson.id); setAnnotation(lesson.user_annotation ?? ''); }}>{t('wflessons.edit', 'Edit')}</button>
                    </div>
                  )}
                  {annotating === lesson.id ? (
                    <div className="wlv-annotate-form">
                      <textarea
                        className="wlv-textarea"
                        value={annotation}
                        onChange={e => setAnnotation(e.target.value)}
                        placeholder={t('wflessons.note_placeholder', 'Add a note about this lesson…')}
                        rows={3}
                      />
                      <div className="wlv-annotate-btns">
                        <button className="wlv-btn" onClick={() => saveAnnotation(lesson.id)}>{t('wflessons.save', 'Save')}</button>
                        <button className="wlv-btn-ghost" onClick={() => { setAnnotating(null); setAnnotation(''); }}>{t('wflessons.cancel', 'Cancel')}</button>
                      </div>
                    </div>
                  ) : !lesson.user_annotation && (
                    <button className="wlv-btn-ghost wlv-add-note" onClick={() => setAnnotating(lesson.id)}>{t('wflessons.add_note', '+ Add note')}</button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

