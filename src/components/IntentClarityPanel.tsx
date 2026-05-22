// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * IntentClarityPanel.tsx — I12: Intent Clarity Engine
 * ======================================================
 * Displays two intelligence feeds that operate without any model call:
 *
 *   1. Session Fatigue Detector  — analyses clarity log patterns for the
 *      current session and surfaces risk signals (high bypass rate, rapid
 *      resubmit, declining clarity trend).
 *
 *   2. Architectural Integrity Linter — scans flight_events for agents that
 *      are dispatched but rarely or never complete.  These are candidate dead
 *      abstractions that may indicate wiring regressions.
 *
 * -- TAURI COMMANDS CONSUMED --
 *   get_session_fatigue(session_id)  → FatigueReport
 *   get_arch_lint_report()           → ArchLintReport
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './IntentClarityPanel.css';

// ─── Types ────────────────────────────────────────────────────────────────────

interface FatigueSignal {
  name:        string;
  description: string;
  severity:    'low' | 'medium' | 'high';
}

interface FatigueReport {
  session_id:     string;
  fatigue_score:  number;
  fatigue_level:  'none' | 'mild' | 'moderate' | 'high';
  signals:        FatigueSignal[];
  prompt_count:   number;
  gate_bypasses:  number;
  avg_confidence: number;
  generated_at:   string;
}

interface DeadAbstraction {
  agent:              string;
  dispatch_count:     number;
  completion_count:   number;
  last_dispatched_at: string;
  risk:               'low' | 'medium' | 'high';
}

interface ArchLintReport {
  dead_abstractions: DeadAbstraction[];
  total_agents_seen: number;
  scanned_at:        string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch { return iso; }
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function IntentClarityPanel() {
  const [fatigue, setFatigue]       = useState<FatigueReport | null>(null);
  const [lintReport, setLintReport] = useState<ArchLintReport | null>(null);
  const [loading, setLoading]       = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // Session fatigue uses the current page session (no formal ID tracked here —
      // we pass an empty string; the backend returns aggregate data when session_id='').
      const [fat, lint] = await Promise.allSettled([
        invoke<FatigueReport>('get_session_fatigue', { sessionId: '' }),
        invoke<ArchLintReport>('get_arch_lint_report'),
      ]);
      if (fat.status === 'fulfilled')  setFatigue(fat.value);
      if (lint.status === 'fulfilled') setLintReport(lint.value);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // ── Fatigue level colour ──────────────────────────────────────────────────

  const fatigueLevelClass = (level: string) => `ic__fatigue-level ic__fatigue-level--${level}`;

  // ── Confidence bar colour ─────────────────────────────────────────────────

  const confColor = (avg: number) => {
    if (avg >= 0.70) return '#4ade80';
    if (avg >= 0.50) return '#fbbf24';
    return '#f87171';
  };

  return (
    <div className="ic">

      {/* ── Header ── */}
      <div className="ic__header">
        <div>
          <div className="ic__title">🔍 Intent Clarity Engine</div>
          <div className="ic__subtitle">Local ambiguity scoring — no model call required</div>
        </div>
        <button
          className="ic__refresh-btn"
          onClick={load}
          disabled={loading}
        >
          {loading ? '⟳ Loading…' : '⟳ Refresh'}
        </button>
      </div>

      {/* ── Session Fatigue ── */}
      <div className="ic__section-head">Session Fatigue Detector</div>

      {fatigue && (
        <div className="ic__fatigue-card">
          <div className="ic__fatigue-row">
            <span className="ic__fatigue-label">Fatigue level</span>
            <span className={fatigueLevelClass(fatigue.fatigue_level)}>
              {fatigue.fatigue_level.toUpperCase()}
            </span>
            <span className="ic__fatigue-stats">
              {fatigue.prompt_count} prompts · {fatigue.gate_bypasses} bypasses ·&nbsp;
              avg confidence {Math.round(fatigue.avg_confidence * 100)}%
            </span>
          </div>

          {/* Confidence bar */}
          <div className="ic__fatigue-row" style={{ marginTop: '0.5rem', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.62rem', color: '#475569', width: 80 }}>
              Avg clarity
            </span>
            <div className="clarity-gate__score-bar" style={{ flex: 1 }}>
              <div
                className="clarity-gate__score-fill"
                style={{
                  width: `${Math.round(fatigue.avg_confidence * 100)}%`,
                  background: confColor(fatigue.avg_confidence),
                }}
              />
            </div>
            <span style={{ fontSize: '0.7rem', fontWeight: 700, color: confColor(fatigue.avg_confidence), minWidth: 34 }}>
              {Math.round(fatigue.avg_confidence * 100)}%
            </span>
          </div>

          {fatigue.signals.length > 0 && (
            <div className="ic__fatigue-signals">
              {fatigue.signals.map(sig => (
                <div key={sig.name} className="ic__fatigue-signal">
                  <span className={`ic__fatigue-signal-dot ic__fatigue-signal-dot--${sig.severity}`} />
                  <span>{sig.description}</span>
                </div>
              ))}
            </div>
          )}

          {fatigue.signals.length === 0 && (
            <div style={{ fontSize: '0.7rem', color: '#4ade80', marginTop: '0.4rem' }}>
              ✓ No fatigue signals detected in this session
            </div>
          )}
        </div>
      )}

      {!fatigue && !loading && (
        <div className="ic__lint-empty">
          No session data yet — submit some prompts to start clarity tracking.
        </div>
      )}

      {/* ── Architectural Integrity Linter ── */}
      <div className="ic__section-head">
        Architectural Integrity Linter
        {lintReport && (
          <span style={{ fontWeight: 400, marginLeft: '0.5rem', textTransform: 'none', color: '#475569' }}>
            — {lintReport.total_agents_seen} agents seen · scanned {fmtDate(lintReport.scanned_at)}
          </span>
        )}
      </div>

      {lintReport && lintReport.dead_abstractions.length === 0 && (
        <div className="ic__lint-empty">
          ✓ No dead abstractions detected in flight_events
        </div>
      )}

      {lintReport && lintReport.dead_abstractions.length > 0 && (
        <div className="ic__lint-list">
          {lintReport.dead_abstractions.map(item => (
            <div key={item.agent} className={`ic__lint-item ic__lint-item--${item.risk}`}>
              <div className="ic__lint-top">
                <span className="ic__lint-agent">{item.agent}</span>
                <span className={`ic__lint-risk ic__lint-risk--${item.risk}`}>
                  {item.risk.toUpperCase()}
                </span>
                <span className="ic__lint-counts">
                  {item.dispatch_count} dispatched · {item.completion_count} completed
                </span>
              </div>
              <div className="ic__lint-last">
                Last dispatched {fmtDate(item.last_dispatched_at)}
              </div>
            </div>
          ))}
        </div>
      )}

      {!lintReport && !loading && (
        <div className="ic__lint-empty">Click Refresh to scan flight_events.</div>
      )}

      {/* ── Footer ── */}
      <div className="ic__footer">
        Clarity gate is advisory — it never blocks submission.
        Gate outcomes feed the adaptive threshold over time.
        Arch lint uses flight_events dispatch/completion ratios only.
      </div>
    </div>
  );
}
