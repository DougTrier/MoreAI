// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';

// ── Types ──────────────────────────────────────────────────────────────────────

interface ReasoningPattern {
  id: string;
  pattern_type: string;
  context: string;
  observation: string;
  recommended_action: string;
  confidence: number;
  observed_count: number;
  last_observed: string;
  source: string;
  applies_to: string[];
  suppressed: boolean;
  created_at: string;
}

// ── Constants ──────────────────────────────────────────────────────────────────

const PATTERN_TYPES = [
  { id: 'resource_conflict',  label: 'Resource Conflict',   color: '#f87171', bg: '#450a0a' },
  { id: 'routing_insight',    label: 'Routing Insight',     color: '#38bdf8', bg: '#0c4a6e' },
  { id: 'workflow_failure',   label: 'Workflow Failure',    color: '#fb923c', bg: '#431407' },
  { id: 'model_performance',  label: 'Model Performance',   color: '#a78bfa', bg: '#2e1065' },
  { id: 'dependency_drift',   label: 'Dependency Drift',    color: '#fbbf24', bg: '#451a03' },
];

function getTypeStyle(t: string) {
  return PATTERN_TYPES.find(p => p.id === t) ?? { label: t, color: '#94a3b8', bg: '#1e293b' };
}

// ── Utility ────────────────────────────────────────────────────────────────────

function ConfidenceBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const color = pct >= 80 ? '#4ade80' : pct >= 50 ? '#fbbf24' : '#f87171';
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <div style={{ flex: 1, height: 5, background: '#1e293b', borderRadius: 3 }}>
        <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: 3, transition: 'width 0.3s' }} />
      </div>
      <span style={{ color, fontSize: 11, minWidth: 30, textAlign: 'right' }}>{pct}%</span>
    </div>
  );
}

function TypeBadge({ type: t }: { type: string }) {
  const s = getTypeStyle(t);
  return (
    <span style={{ background: s.bg, color: s.color, borderRadius: 4, padding: '2px 7px', fontSize: 10, fontWeight: 700, whiteSpace: 'nowrap' }}>
      {s.label}
    </span>
  );
}

function SourceBadge({ source }: { source: string }) {
  const confirmed = source === 'user_confirmed';
  return (
    <span style={{
      background: confirmed ? '#14532d' : '#334155',
      color: confirmed ? '#4ade80' : '#94a3b8',
      borderRadius: 4, padding: '2px 7px', fontSize: 10, fontWeight: 600,
    }}>
      {confirmed ? '✓ confirmed' : '⊙ auto-detected'}
    </span>
  );
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ── PatternCard ────────────────────────────────────────────────────────────────

function PatternCard({
  pattern,
  onConfirm,
  onSuppress,
  onRestore,
  onDelete,
}: {
  pattern: ReasoningPattern;
  onConfirm: () => void;
  onSuppress: () => void;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  return (
    <div style={{
      background: pattern.suppressed ? '#0f172a' : '#1e293b',
      border: `1px solid ${pattern.suppressed ? '#1e293b' : '#334155'}`,
      borderRadius: 8, marginBottom: 8, opacity: pattern.suppressed ? 0.55 : 1,
    }}>
      {/* Summary row */}
      <div
        style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '12px 14px', cursor: 'pointer' }}
        onClick={() => setExpanded(e => !e)}
      >
        <span style={{ color: '#475569', fontSize: 12, marginTop: 1 }}>{expanded ? '▾' : '▸'}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 5 }}>
            <TypeBadge type={pattern.pattern_type} />
            <SourceBadge source={pattern.source} />
            {pattern.suppressed && (
              <span style={{ background: '#1c1917', color: '#6b7280', borderRadius: 4, padding: '2px 7px', fontSize: 10 }}>{t('reasomem.suppressed_badge', 'suppressed')}</span>
            )}
          </div>
          <p style={{ color: '#e2e8f0', fontSize: 13, margin: 0, lineHeight: 1.45 }}>{pattern.observation}</p>
          <p style={{ color: '#64748b', fontSize: 11, margin: '3px 0 0 0' }}>
            {t('reasomem.context_label', 'Context')}: <strong style={{ color: '#94a3b8' }}>{pattern.context}</strong>
            {' · '}{pattern.observed_count}× {t('reasomem.observed', 'observed')} · {t('reasomem.last', 'last')} {fmtDate(pattern.last_observed)}
          </p>
        </div>
        <div style={{ minWidth: 100 }}>
          <ConfidenceBar value={pattern.confidence} />
        </div>
      </div>

      {/* Expanded detail */}
      {expanded && (
        <div style={{ padding: '0 14px 14px 34px', borderTop: '1px solid #1e293b' }}>
          <div style={{ marginTop: 10 }}>
            <span style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('reasomem.recommended_action', 'Recommended Action')}</span>
            <p style={{ color: '#bfdbfe', fontSize: 13, margin: '4px 0 0 0', background: '#0c4a6e22', border: '1px solid #1e3a5f', borderRadius: 5, padding: '7px 10px' }}>
              {pattern.recommended_action}
            </p>
          </div>
          {pattern.applies_to.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <span style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('reasomem.applies_to', 'Applies To')}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                {pattern.applies_to.map(tag => (
                  <span key={tag} style={{ background: '#0f172a', color: '#64748b', border: '1px solid #334155', borderRadius: 4, padding: '1px 7px', fontSize: 10 }}>{tag}</span>
                ))}
              </div>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            {!pattern.suppressed && pattern.source !== 'user_confirmed' && (
              <button onClick={e => { e.stopPropagation(); onConfirm(); }} style={{ background: '#14532d', border: 'none', borderRadius: 6, color: '#4ade80', padding: '5px 12px', cursor: 'pointer', fontSize: 12 }}>
                ✓ {t('reasomem.confirm', 'Confirm')}
              </button>
            )}
            {!pattern.suppressed ? (
              <button onClick={e => { e.stopPropagation(); onSuppress(); }} style={{ background: '#1c1917', border: '1px solid #334155', borderRadius: 6, color: '#9ca3af', padding: '5px 12px', cursor: 'pointer', fontSize: 12 }}>
                {t('reasomem.suppress', 'Suppress')}
              </button>
            ) : (
              <button onClick={e => { e.stopPropagation(); onRestore(); }} style={{ background: '#0c4a6e', border: 'none', borderRadius: 6, color: '#38bdf8', padding: '5px 12px', cursor: 'pointer', fontSize: 12 }}>
                {t('reasomem.restore', 'Restore')}
              </button>
            )}
            <button onClick={e => { e.stopPropagation(); onDelete(); }} style={{ background: '#450a0a', border: 'none', borderRadius: 6, color: '#f87171', padding: '5px 12px', cursor: 'pointer', fontSize: 12 }}>
              {t('reasomem.delete', 'Delete')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── AddPatternForm ─────────────────────────────────────────────────────────────

function AddPatternForm({ onAdded }: { onAdded: () => void }) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    pattern_type: 'routing_insight',
    context: '',
    observation: '',
    recommended_action: '',
    confidence: 0.7,
    applies_to_raw: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSave() {
    if (!form.context.trim() || !form.observation.trim() || !form.recommended_action.trim()) {
      setError(t('reasomem.form_required_error', 'Context, Observation, and Recommended Action are required.'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      const applies_to = form.applies_to_raw.split(',').map(s => s.trim()).filter(Boolean);
      await invoke('record_pattern', {
        patternType: form.pattern_type,
        context: form.context,
        observation: form.observation,
        recommendedAction: form.recommended_action,
        confidence: form.confidence,
        appliesTo: applies_to,
      });
      setForm({ pattern_type: 'routing_insight', context: '', observation: '', recommended_action: '', confidence: 0.7, applies_to_raw: '' });
      onAdded();
    } catch (e) { setError(String(e)); }
    setSaving(false);
  }

  const field = (label: string, key: keyof typeof form, multiline = false) => (
    <div style={{ marginBottom: 12 }}>
      <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: 4 }}>{label}</label>
      {multiline ? (
        <textarea
          style={{ width: '100%', boxSizing: 'border-box', background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '7px 10px', fontSize: 13, resize: 'vertical', minHeight: 64 }}
          value={String(form[key])}
          onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
        />
      ) : (
        <input
          style={{ width: '100%', boxSizing: 'border-box', background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '7px 10px', fontSize: 13 }}
          value={String(form[key])}
          onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
        />
      )}
    </div>
  );

  return (
    <div style={{ maxWidth: 680, paddingBottom: 40 }}>
      <h3 style={{ color: '#e2e8f0', fontSize: 15, margin: '0 0 16px 0' }}>{t('reasomem.record_manually_title', 'Record a Pattern Manually')}</h3>
      <div style={{ marginBottom: 12 }}>
        <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: 4 }}>{t('reasomem.pattern_type_label', 'Pattern Type')}</label>
        <select
          style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: 6, color: '#e2e8f0', padding: '7px 10px', fontSize: 13 }}
          value={form.pattern_type}
          onChange={e => setForm(f => ({ ...f, pattern_type: e.target.value }))}
        >
          {PATTERN_TYPES.map(pt => <option key={pt.id} value={pt.id}>{pt.label}</option>)}
        </select>
      </div>
      {field(t('reasomem.context_field_label', 'Context (pipeline, worker, or feature name)'), 'context')}
      {field(t('reasomem.observation_field_label', 'Observation (what happens)'), 'observation', true)}
      {field(t('reasomem.action_field_label', 'Recommended Action (what to do about it)'), 'recommended_action', true)}
      <div style={{ marginBottom: 12 }}>
        <label style={{ color: '#64748b', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: 4 }}>
          {t('reasomem.confidence_label', 'Confidence')}: {Math.round(form.confidence * 100)}%
        </label>
        <input
          type="range" min={0.1} max={0.99} step={0.01}
          value={form.confidence}
          onChange={e => setForm(f => ({ ...f, confidence: parseFloat(e.target.value) }))}
          style={{ width: '100%' }}
        />
      </div>
      {field(t('reasomem.applies_to_field_label', 'Applies To (comma-separated tags: worker:video, model:claude, etc.)'), 'applies_to_raw')}
      {error && <p style={{ color: '#f87171', fontSize: 12, margin: '8px 0' }}>{error}</p>}
      <button onClick={handleSave} disabled={saving} style={{ background: '#1d4ed8', border: 'none', borderRadius: 7, color: '#fff', padding: '8px 20px', cursor: saving ? 'not-allowed' : 'pointer', fontSize: 13 }}>
        {saving ? t('reasomem.saving', 'Saving…') : t('reasomem.record_pattern_btn', 'Record Pattern')}
      </button>
    </div>
  );
}

// ── Root ───────────────────────────────────────────────────────────────────────

export default function ReasoningMemoryPanel() {
  const { t } = useTranslation();
  type Tab = 'active' | 'suppressed' | 'add';
  const [tab, setTab] = useState<Tab>('active');
  const [patterns, setPatterns] = useState<ReasoningPattern[]>([]);
  const [filterType, setFilterType] = useState<string>('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (includeSuppressed: boolean) => {
    setLoading(true);
    try {
      const rows = await invoke<ReasoningPattern[]>('list_reasoning_patterns', {
        filterType: filterType || null,
        includeSuppressed,
      });
      setPatterns(rows);
    } catch { /* ignore */ }
    setLoading(false);
  }, [filterType]);

  useEffect(() => { load(tab === 'suppressed'); }, [tab, load]);

  async function handleConfirm(id: string) {
    await invoke('confirm_pattern', { patternId: id }).catch(() => {});
    load(tab === 'suppressed');
  }
  async function handleSuppress(id: string) {
    await invoke('suppress_pattern', { patternId: id }).catch(() => {});
    load(tab === 'suppressed');
  }
  async function handleRestore(id: string) {
    await invoke('restore_pattern', { patternId: id }).catch(() => {});
    load(tab === 'suppressed');
  }
  async function handleDelete(id: string) {
    if (!confirm('Delete this pattern permanently?')) return;
    await invoke('delete_pattern', { patternId: id }).catch(() => {});
    load(tab === 'suppressed');
  }

  const tabs: { id: Tab; label: string; sub: string }[] = [
    { id: 'active',     label: t('reasomem.tab_active', 'Active Patterns'),    sub: t('reasomem.tab_active_sub', 'confirmed + auto') },
    { id: 'suppressed', label: t('reasomem.tab_suppressed', 'Suppressed'),      sub: t('reasomem.tab_suppressed_sub', 'hidden from routing') },
    { id: 'add',        label: t('reasomem.tab_add', 'Record Pattern'),         sub: t('reasomem.tab_add_sub', 'manual entry') },
  ];

  const autoCount    = patterns.filter(p => p.source !== 'user_confirmed').length;
  const confirmedCount = patterns.filter(p => p.source === 'user_confirmed').length;

  return (
    <div style={{ color: '#e2e8f0' }}>
      <div style={{ marginBottom: 18 }}>
        <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#f1f5f9' }}>{t('reasomem.title', 'Reasoning Memory')}</h2>
        <p style={{ margin: '4px 0 0 0', color: '#64748b', fontSize: 13 }}>
          {t('reasomem.subtitle', 'System-level operational patterns — how this machine runs best. Confirmed patterns inform routing and pre-execution simulation.')}
        </p>
        {tab === 'active' && patterns.length > 0 && (
          <div style={{ display: 'flex', gap: 16, marginTop: 10 }}>
            <span style={{ color: '#4ade80', fontSize: 12 }}>✓ {confirmedCount} {t('reasomem.confirmed', 'confirmed')}</span>
            <span style={{ color: '#94a3b8', fontSize: 12 }}>⊙ {autoCount} {t('reasomem.auto_detected', 'auto-detected (awaiting confirmation)')}</span>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 2, marginBottom: 16, borderBottom: '1px solid #1e293b', paddingBottom: 0 }}>
        {tabs.map(tabItem => (
          <button key={tabItem.id} onClick={() => setTab(tabItem.id)} style={{
            background: tab === tabItem.id ? '#1e3a5f' : 'transparent',
            border: 'none', borderRadius: '6px 6px 0 0',
            color: tab === tabItem.id ? '#38bdf8' : '#64748b',
            padding: '7px 14px', cursor: 'pointer', fontSize: 13,
          }}>
            {tabItem.label}
            <span style={{ display: 'block', fontSize: 9.5, opacity: 0.7, marginTop: 1 }}>{tabItem.sub}</span>
          </button>
        ))}
      </div>

      {tab === 'add' && <AddPatternForm onAdded={() => { setTab('active'); load(false); }} />}

      {tab !== 'add' && (
        <>
          {/* Filter bar */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
            <button onClick={() => setFilterType('')} style={{ background: filterType === '' ? '#1d4ed8' : '#1e293b', border: 'none', borderRadius: 6, color: filterType === '' ? '#fff' : '#64748b', padding: '4px 12px', cursor: 'pointer', fontSize: 11 }}>{t('reasomem.filter_all', 'All')}</button>
            {PATTERN_TYPES.map(pt => (
              <button key={pt.id} onClick={() => setFilterType(filterType === pt.id ? '' : pt.id)} style={{ background: filterType === pt.id ? pt.bg : '#1e293b', border: `1px solid ${filterType === pt.id ? pt.color : '#334155'}`, borderRadius: 6, color: filterType === pt.id ? pt.color : '#64748b', padding: '4px 12px', cursor: 'pointer', fontSize: 11 }}>
                {pt.label}
              </button>
            ))}
          </div>

          {loading ? (
            <p style={{ color: '#64748b', fontSize: 13 }}>{t('reasomem.loading', 'Loading…')}</p>
          ) : patterns.length === 0 ? (
            <div style={{ color: '#475569', textAlign: 'center', padding: '40px 24px', fontSize: 14 }}>
              {tab === 'suppressed' ? t('reasomem.no_suppressed', 'No suppressed patterns.') : t('reasomem.no_patterns', 'No patterns recorded yet. Run workflows and model tasks — patterns will appear automatically.')}
            </div>
          ) : (
            patterns.map(p => (
              <PatternCard
                key={p.id}
                pattern={p}
                onConfirm={() => handleConfirm(p.id)}
                onSuppress={() => handleSuppress(p.id)}
                onRestore={() => handleRestore(p.id)}
                onDelete={() => handleDelete(p.id)}
              />
            ))
          )}
        </>
      )}
    </div>
  );
}

