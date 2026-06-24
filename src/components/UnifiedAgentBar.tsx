// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * UnifiedAgentBar.tsx — Phase 29A: Global Intent Resolver
 * ========================================================
 * Floating overlay accessible from any tab via Ctrl+Shift+G.
 * Maps a plain-language goal to a set of internal workers using
 * deterministic keyword lookup — no LLM inference.
 *
 * Flow: user types goal → resolve_intent (Rust) → worker plan displayed
 * → user reviews → "Run This Plan" stores it in State Store → navigates
 * to the first worker's tab.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './UnifiedAgentBar.css';

interface WorkerSuggestion {
  worker: string;
  tab_id: string;
  icon: string;
  task: string;
  relevance: number;
  local_only: boolean;
}

interface Props {
  onNavigate: (tab: string) => void;
}

export default function UnifiedAgentBar({ onNavigate }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState('');
  const [workers, setWorkers] = useState<WorkerSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  // Keyboard shortcut: Ctrl+Shift+G
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key === 'G') {
        e.preventDefault();
        setOpen(v => !v);
      }
      if (e.key === 'Escape' && open) setOpen(false);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open]);

  const handleResolve = useCallback(async () => {
    if (!goal.trim()) return;
    setLoading(true); setErr('');
    try {
      const w = await invoke<WorkerSuggestion[]>('resolve_intent', { goal });
      setWorkers(w);
    } catch (e) { setErr(String(e)); }
    finally { setLoading(false); }
  }, [goal]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleResolve();
  };

  const handleApprove = async () => {
    if (workers.length === 0) return;
    setSaving(true);
    try {
      await invoke<string>('store_intent_plan', {
        goal,
        workers,
        estCostCents: 0,
        estSecs: workers.length * 60,
        notes: null,
      });
      // Navigate to first worker's tab
      if (workers[0]?.tab_id) onNavigate(workers[0].tab_id);
      setOpen(false);
      setGoal('');
      setWorkers([]);
    } catch (e) { setErr(String(e)); }
    finally { setSaving(false); }
  };

  const allLocal = workers.every(w => w.local_only);
  const estSecs = workers.length * 60;

  return (
    <>
      {/* Persistent trigger button - rendered in App header */}
      <button className="intent-trigger" onClick={() => setOpen(true)} title="Tell it what you want - describe any task in plain English and the app routes it to the right workspace automatically (Ctrl+Shift+G)">
        <span className="intent-trigger__icon" aria-hidden="true">Ask</span>
        <span className="intent-trigger__label">{t('agent.triggerBtn', 'Tell it what you want')}</span>
        <span className="intent-trigger__kbd">Ctrl+Shift+G</span>
      </button>

      {open && createPortal(
        <div className="intent-overlay" onClick={e => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="intent-panel">
            <div className="intent-panel__header">
              <span style={{ fontSize: '1rem' }}>✦</span>
              <span className="intent-panel__title">{t('agent.panelTitle', 'Unified Agent - Tell it what you want')}</span>
              <button className="intent-panel__close" onClick={() => setOpen(false)}>✕</button>
            </div>

            <div className="intent-input-wrap">
              <input
                ref={inputRef}
                className="intent-input"
                placeholder={t('agent.inputPlaceholder', 'e.g. "Build a marketing campaign for our new product launch"')}
                value={goal}
                onChange={e => { setGoal(e.target.value); setWorkers([]); setErr(''); }}
                onKeyDown={handleKeyDown}
              />
              <button className="intent-resolve-btn" onClick={handleResolve} disabled={loading || !goal.trim()}>
                {loading ? t('agent.resolving', 'Resolving…') : t('agent.resolve', 'Resolve →')}
              </button>
            </div>

            <div className="intent-plan">
              {err && <p style={{ color: '#f87171', fontSize: '0.8rem', marginBottom: 10 }}>{err}</p>}

              {workers.length > 0 && (
                <>
                  <p className="intent-plan__summary">
                    {workers.length} {t('agent.workersIdentified', 'workers identified')}
                    &nbsp;·&nbsp;
                    {allLocal ? t('agent.allLocal', '100% local — no internet required') : t('agent.cloudIncluded', 'some cloud workers included')}
                  </p>
                  <div className="intent-workers">
                    {workers.map((w, i) => (
                      <div key={i} className="intent-worker">
                        <span className="intent-worker__icon">{w.icon}</span>
                        <div className="intent-worker__body">
                          <div className="intent-worker__name">{w.worker}</div>
                          <div className="intent-worker__task">{w.task}</div>
                        </div>
                        {w.local_only && <span className="intent-worker__local">{t('agent.local', 'local')}</span>}
                      </div>
                    ))}
                  </div>
                </>
              )}

              {workers.length === 0 && !loading && goal && (
                <div className="intent-empty">
                  {t('agent.pressResolve', 'Press Resolve to map your goal to workers.')}
                </div>
              )}

              {workers.length === 0 && !goal && (
                <div className="intent-empty">
                  {t('agent.describeGoal', 'Describe what you want to accomplish. The system will identify which workers to activate — no manual tab-switching required.')}
                </div>
              )}
            </div>

            <div className="intent-footer">
              <span className="intent-footer__info">
                {workers.length > 0
                  ? `${t('agent.estCost', 'Est. cost:')} ${allLocal ? '$0.00 (all local)' : t('agent.varies', 'varies')} · ${t('agent.estTime', 'Est. time:')} ~${Math.ceil(estSecs / 60)} min`
                  : t('agent.reviewPlan', 'Review the plan before running.')}
              </span>
              <button className="intent-btn" onClick={() => { setWorkers([]); setGoal(''); }}>
                {t('agent.clear', 'Clear')}
              </button>
              <button
                className="intent-btn intent-btn--primary"
                onClick={handleApprove}
                disabled={workers.length === 0 || saving}
              >
                {saving ? t('agent.saving', 'Saving…') : t('agent.runPlan', 'Run This Plan →')}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
