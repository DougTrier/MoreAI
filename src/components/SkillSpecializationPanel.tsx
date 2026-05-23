// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// O4 — Dynamic Skill Specialization Panel
// ==========================================
// Shows per–task-type specialization profiles accumulated from accepted
// outputs, alignment signals, and failure corrections. Lets users view, edit,
// enable/disable, and reset each profile. Building a profile runs the
// analysis pipeline against the last 90 days of accepted runs.

import React, { useEffect, useState, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ────────────────────────────────────────────────────────────────────

interface SpecializationRule {
  source:     string;   // accepted_pattern | alignment_signal | failure_correction | manual
  text:       string;
  weight:     number;
  created_at: string;
}

interface SpecializationProfile {
  id:           string;
  profile_type: string;
  project_id:   string | null;
  rules:        SpecializationRule[];
  run_count:    number;
  last_updated: string;
  enabled:      boolean;
  created_at:   string;
}

interface SpecializationReport {
  profiles_built:   number;
  profiles_updated: number;
  rules_added:      number;
  task_types_found: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sourceBadge(source: string): { label: string; color: string; bg: string } {
  switch (source) {
    case 'accepted_pattern':   return { label: '✅ Accepted',   color: '#86efac', bg: '#052e16' };
    case 'alignment_signal':   return { label: '🪞 Alignment',  color: '#93c5fd', bg: '#0c1a2e' };
    case 'failure_correction': return { label: '⚠️ Correction', color: '#fbbf24', bg: '#1c1003' };
    case 'manual':             return { label: '✏️ Manual',     color: '#c4b5fd', bg: '#1e1035' };
    default:                   return { label: source,           color: '#94a3b8', bg: '#1e293b' };
  }
}

function weightBar(weight: number): React.ReactNode {
  const pct = Math.round(weight * 100);
  const color = weight >= 0.7 ? '#22c55e' : weight >= 0.4 ? '#fbbf24' : '#94a3b8';
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
      <div style={{
        width: 60, height: 4, background: '#0f172a', borderRadius: 2, overflow: 'hidden',
      }}>
        <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: 2 }} />
      </div>
      <span style={{ fontSize: 10, color: '#64748b' }}>{pct}%</span>
    </div>
  );
}

function taskTypeLabel(type: string): string {
  return type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// ─── Profile Card ─────────────────────────────────────────────────────────────

interface ProfileCardProps {
  profile:    SpecializationProfile;
  onRefresh:  () => void;
}

function ProfileCard({ profile, onRefresh }: ProfileCardProps) {
  const [expanded,    setExpanded]    = useState(false);
  const [editIndex,   setEditIndex]   = useState<number | null>(null);
  const [editText,    setEditText]    = useState('');
  const [busy,        setBusy]        = useState(false);
  const [error,       setError]       = useState<string | null>(null);
  const [promptText,  setPromptText]  = useState<string | null>(null);
  const [showPrompt,  setShowPrompt]  = useState(false);

  async function toggle() {
    setBusy(true);
    try {
      await invoke('toggle_specialization_profile', {
        profileId: profile.id,
        enabled:   !profile.enabled,
      });
      onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    if (!window.confirm(`Reset "${taskTypeLabel(profile.profile_type)}" profile? This deletes all ${profile.rules.length} learned rules.`)) return;
    setBusy(true);
    try {
      await invoke('reset_specialization_profile', { profileId: profile.id });
      onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(index: number) {
    if (!editText.trim()) return;
    setBusy(true);
    try {
      await invoke('update_specialization_rule', {
        profileId:  profile.id,
        ruleIndex:  index,
        newText:    editText.trim(),
      });
      setEditIndex(null);
      onRefresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function viewPrompt() {
    try {
      const p = await invoke<string | null>('get_specialization_prompt', {
        profileType: profile.profile_type,
        projectId:   profile.project_id ?? null,
      });
      setPromptText(p ?? '(No prompt — profile is empty or disabled)');
      setShowPrompt(true);
    } catch (e) {
      setError(String(e));
    }
  }

  const borderColor = profile.enabled ? '#334155' : '#1e293b';

  return (
    <div style={{
      background: '#1e293b', borderRadius: 8,
      border: `1px solid ${borderColor}`,
      padding: '12px 14px',
      opacity: profile.enabled ? 1 : 0.6,
    }}>
      {/* Header row */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 6 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: '#e2e8f0' }}>
              {taskTypeLabel(profile.profile_type)}
            </span>
            {profile.project_id && (
              <span style={{
                background: '#1e3a5f', border: '1px solid #1e4080',
                borderRadius: 3, padding: '1px 6px', fontSize: 10, color: '#93c5fd',
              }}>
                project-scoped
              </span>
            )}
            <span style={{
              background: profile.enabled ? '#052e16' : '#1c1917',
              border: `1px solid ${profile.enabled ? '#16a34a40' : '#44403c40'}`,
              borderRadius: 3, padding: '1px 6px', fontSize: 10,
              color: profile.enabled ? '#86efac' : '#94a3b8',
            }}>
              {profile.enabled ? '● Active' : '○ Disabled'}
            </span>
          </div>
          <div style={{ fontSize: 11, color: '#64748b' }}>
            {profile.rules.length} rule{profile.rules.length !== 1 ? 's' : ''} ·{' '}
            {profile.run_count.toLocaleString()} accepted runs ·{' '}
            updated {profile.last_updated.slice(0, 10)}
          </div>
        </div>

        {/* Action buttons */}
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button
            onClick={viewPrompt}
            title="Preview the prompt prefix this profile generates"
            style={{
              background: '#0f172a', color: '#94a3b8',
              border: '1px solid #334155', borderRadius: 5,
              padding: '3px 9px', fontSize: 11, cursor: 'pointer',
            }}
          >
            👁 Preview
          </button>
          <button
            onClick={toggle}
            disabled={busy}
            style={{
              background: profile.enabled ? '#1c1917' : '#052e16',
              color: profile.enabled ? '#94a3b8' : '#86efac',
              border: `1px solid ${profile.enabled ? '#44403c40' : '#16a34a40'}`,
              borderRadius: 5, padding: '3px 9px', fontSize: 11, cursor: 'pointer',
            }}
          >
            {profile.enabled ? '⏸ Disable' : '▶ Enable'}
          </button>
          <button
            onClick={() => setExpanded(e => !e)}
            style={{
              background: '#334155', color: '#e2e8f0',
              border: '1px solid #475569', borderRadius: 5,
              padding: '3px 9px', fontSize: 11, cursor: 'pointer',
            }}
          >
            {expanded ? '▲ Collapse' : '▼ Rules'}
          </button>
        </div>
      </div>

      {error && (
        <div style={{
          background: '#450a0a', border: '1px solid #991b1b',
          borderRadius: 6, padding: '5px 10px', marginBottom: 8,
          fontSize: 11, color: '#fca5a5',
        }}>
          ❌ {error}
        </div>
      )}

      {/* Prompt preview modal */}
      {showPrompt && promptText && (
        <div style={{
          background: '#0f172a', border: '1px solid #334155',
          borderRadius: 6, padding: 10, marginBottom: 10,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: '#94a3b8' }}>
              Prompt prefix injected into system prompt:
            </span>
            <button
              onClick={() => setShowPrompt(false)}
              style={{
                background: 'transparent', color: '#64748b',
                border: 'none', cursor: 'pointer', fontSize: 12,
              }}
            >✕</button>
          </div>
          <pre style={{
            margin: 0, fontSize: 10, color: '#86efac',
            whiteSpace: 'pre-wrap', fontFamily: 'monospace',
            maxHeight: 200, overflowY: 'auto',
          }}>
            {promptText}
          </pre>
        </div>
      )}

      {/* Rules list */}
      {expanded && (
        <div style={{ marginTop: 8 }}>
          {profile.rules.length === 0 ? (
            <div style={{ fontSize: 11, color: '#64748b', padding: '8px 0' }}>
              No rules yet — click "Build Profiles" to populate this profile from your history.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {profile.rules.map((rule, idx) => {
                const badge = sourceBadge(rule.source);
                const isEditing = editIndex === idx;
                return (
                  <div key={idx} style={{
                    background: '#0f172a', borderRadius: 6,
                    border: '1px solid #1e293b', padding: '8px 10px',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                      <span style={{
                        background: badge.bg, border: `1px solid ${badge.color}40`,
                        borderRadius: 3, padding: '1px 6px', fontSize: 10,
                        color: badge.color, flexShrink: 0, marginTop: 1,
                      }}>
                        {badge.label}
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {isEditing ? (
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input
                              value={editText}
                              onChange={e => setEditText(e.target.value)}
                              style={{
                                flex: 1, background: '#1e293b', color: '#e2e8f0',
                                border: '1px solid #475569', borderRadius: 4,
                                padding: '3px 7px', fontSize: 12, fontFamily: 'inherit',
                              }}
                              autoFocus
                              onKeyDown={e => {
                                if (e.key === 'Enter') saveEdit(idx);
                                if (e.key === 'Escape') setEditIndex(null);
                              }}
                            />
                            <button onClick={() => saveEdit(idx)} style={smallBtn('#052e16', '#86efac')}>
                              Save
                            </button>
                            <button onClick={() => setEditIndex(null)} style={smallBtn('#1e293b', '#94a3b8')}>
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.4 }}>
                            {rule.text}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flexShrink: 0, alignItems: 'flex-end' }}>
                        {weightBar(rule.weight)}
                        {!isEditing && (
                          <button
                            onClick={() => { setEditIndex(idx); setEditText(rule.text); }}
                            style={{
                              background: 'transparent', color: '#475569',
                              border: '1px solid #1e293b', borderRadius: 4,
                              padding: '1px 6px', fontSize: 10, cursor: 'pointer',
                            }}
                          >
                            ✏️
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Reset button */}
          <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
            <button
              onClick={reset}
              disabled={busy}
              style={{
                background: 'transparent', color: '#ef4444',
                border: '1px solid #ef444440', borderRadius: 5,
                padding: '4px 10px', fontSize: 11, cursor: 'pointer',
              }}
            >
              🗑 Reset Profile
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function smallBtn(bg: string, color: string): React.CSSProperties {
  return {
    background: bg, color, border: `1px solid ${color}40`,
    borderRadius: 4, padding: '3px 8px', fontSize: 11, cursor: 'pointer',
  };
}

// ─── Stat Card ────────────────────────────────────────────────────────────────

interface StatCardProps { label: string; value: string; color?: string; }
function StatCard({ label, value, color = '#e2e8f0' }: StatCardProps) {
  return (
    <div style={{ background: '#1e293b', borderRadius: 8, padding: '10px 14px', border: '1px solid #334155' }}>
      <div style={{ fontSize: 11, color: '#64748b', marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color }}>{value}</div>
    </div>
  );
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function SkillSpecializationPanel() {
  const [profiles,  setProfiles]  = useState<SpecializationProfile[]>([]);
  const [report,    setReport]    = useState<SpecializationReport | null>(null);
  const [loading,   setLoading]   = useState(false);
  const [building,  setBuilding]  = useState(false);
  const [error,     setError]     = useState<string | null>(null);
  const [dayWindow, setDayWindow] = useState(90);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const p = await invoke<SpecializationProfile[]>('list_specialization_profiles');
      setProfiles(p);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function buildProfiles() {
    setBuilding(true);
    setError(null);
    try {
      const r = await invoke<SpecializationReport>('build_specialization_profiles', {
        projectId: null,
        days:      dayWindow,
      });
      setReport(r);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBuilding(false);
    }
  }

  const totalRules   = profiles.reduce((s, p) => s + p.rules.length, 0);
  const activeCount  = profiles.filter(p => p.enabled).length;
  const totalRuns    = profiles.reduce((s, p) => s + p.run_count, 0);

  return (
    <div style={{ padding: '16px', color: '#e2e8f0', fontFamily: 'inherit' }}>

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>🎯 Dynamic Skill Specialization</h3>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
            Agents learn your codebase patterns from accepted outputs — injected into every future run
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            value={dayWindow}
            onChange={e => setDayWindow(Number(e.target.value))}
            style={{
              background: '#1e293b', color: '#94a3b8', border: '1px solid #334155',
              borderRadius: 5, padding: '5px 8px', fontSize: 12,
            }}
          >
            <option value={30}>Last 30 days</option>
            <option value={60}>Last 60 days</option>
            <option value={90}>Last 90 days</option>
            <option value={180}>Last 180 days</option>
          </select>
          <button
            onClick={buildProfiles}
            disabled={building}
            style={{
              background: building ? '#1e293b' : '#6366f1',
              color: '#fff', border: 'none', borderRadius: 6,
              padding: '6px 14px', fontSize: 12, cursor: building ? 'not-allowed' : 'pointer',
              fontWeight: 600,
            }}
          >
            {building ? '⏳ Building…' : '🔨 Build Profiles'}
          </button>
        </div>
      </div>

      {error && (
        <div style={{
          background: '#450a0a', border: '1px solid #991b1b',
          borderRadius: 8, padding: '8px 12px', marginBottom: 14,
          fontSize: 12, color: '#fca5a5',
        }}>
          ❌ {error}
        </div>
      )}

      {/* Build report */}
      {report && (
        <div style={{
          background: '#0f2027', border: '1px solid #22c55e40',
          borderRadius: 8, padding: '8px 12px', marginBottom: 14,
          fontSize: 12, color: '#86efac', display: 'flex', gap: 16, flexWrap: 'wrap',
        }}>
          <span>🔍 {report.task_types_found} task type{report.task_types_found !== 1 ? 's' : ''} found</span>
          <span>🆕 {report.profiles_built} built</span>
          <span>🔄 {report.profiles_updated} updated</span>
          <span>📌 {report.rules_added} rules added</span>
        </div>
      )}

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 16 }}>
        <StatCard label="Profiles"        value={String(profiles.length)} />
        <StatCard label="Active"          value={String(activeCount)}  color="#22c55e" />
        <StatCard label="Total Rules"     value={String(totalRules)}   color="#6366f1" />
        <StatCard label="Accepted Runs"   value={totalRuns.toLocaleString()} color="#93c5fd" />
        <StatCard
          label="Avg Rules / Profile"
          value={profiles.length > 0 ? (totalRules / profiles.length).toFixed(1) : '—'}
          color="#e2e8f0"
        />
        <StatCard
          label="Coverage"
          value={profiles.length > 0
            ? `${profiles.filter(p => p.rules.length >= 3).length}/${profiles.length} deep`
            : '—'}
          color="#fbbf24"
        />
      </div>

      {/* Profile list */}
      {loading ? (
        <div style={{ textAlign: 'center', color: '#64748b', fontSize: 13, padding: 24 }}>
          ⏳ Loading profiles…
        </div>
      ) : profiles.length === 0 ? (
        <div style={{
          background: '#1e293b', borderRadius: 8, padding: '28px 16px',
          textAlign: 'center', color: '#64748b', fontSize: 13, border: '1px solid #334155',
        }}>
          <div style={{ fontSize: 28, marginBottom: 8 }}>🎯</div>
          <div style={{ fontWeight: 600, color: '#94a3b8', marginBottom: 4 }}>No specialization profiles yet</div>
          <div style={{ fontSize: 12 }}>
            Click "Build Profiles" to analyse your accepted outputs and generate agent specialization rules.
          </div>
          <div style={{ fontSize: 11, marginTop: 8, color: '#475569' }}>
            Requires ≥ 5 accepted runs per task type in the selected time window.
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {profiles.map(profile => (
            <ProfileCard key={profile.id} profile={profile} onRefresh={load} />
          ))}
        </div>
      )}

      {/* How it works */}
      <div style={{
        marginTop: 20, padding: '10px 14px',
        background: '#0f172a', borderRadius: 8, border: '1px solid #1e293b',
        fontSize: 11, color: '#64748b', lineHeight: 1.8,
      }}>
        <strong style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>How specialization works</strong>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <span>
            <span style={{ color: '#86efac' }}>✅ Accepted patterns</span> — instruction phrases
            from session prompts that recur ≥ 3× in accepted runs
          </span>
          <span>
            <span style={{ color: '#93c5fd' }}>🪞 Alignment signals</span> — preference key/value
            pairs from accepted + edited outputs that repeat ≥ 2×
          </span>
          <span>
            <span style={{ color: '#fbbf24' }}>⚠️ Corrections</span> — failure pattern fixes
            with confidence ≥ 50%, pre-applied before dispatch
          </span>
          <span>
            <span style={{ color: '#c4b5fd' }}>✏️ Manual</span> — rules you edit directly;
            always weighted highest
          </span>
        </div>
        <div style={{ marginTop: 6 }}>
          Profile is injected as a system-prompt prefix whenever an agent runs that task type.
          Requires ≥ 5 accepted runs per task type to build a profile.
        </div>
      </div>
    </div>
  );
}
