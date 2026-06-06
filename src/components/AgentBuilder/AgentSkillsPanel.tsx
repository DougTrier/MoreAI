// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// Intentionally retained: Agent Builder components are dormant pending Phase 12 Skill Builder rollout.
import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './AgentSkillsPanel.css';

interface SkillDefinition {
  id: string;
  category: string;
  label: string;
  description: string;
  boundary_type: string;
  icon: string;
}

interface SkillWithPermission {
  skill: SkillDefinition;
  approval_mode: string;
  is_global_default: boolean;
}

type ApprovalMode = 'auto_approve' | 'ask' | 'blocked';

const MODE_LABELS: Record<ApprovalMode, string> = {
  auto_approve: 'Auto',
  ask: 'Ask',
  blocked: 'Blocked',
};

const MODE_COLORS: Record<ApprovalMode, string> = {
  auto_approve: 'asp-mode-auto',
  ask: 'asp-mode-ask',
  blocked: 'asp-mode-blocked',
};

const CATEGORY_LABELS: Record<string, string> = {
  file_system: '📁 File System',
  terminal: '💻 Terminal & Build',
  code_intel: '🧠 Code Intelligence',
  git_local: '🌿 Git (Local)',
  git_remote: '☁️ Git (Remote)',
  github: '🐙 GitHub',
  web: '🌐 Web & HTTP',
  database: '🗃️ Database',
  publishing: '📤 Publishing & Deploy',
  ai: '🤖 AI & Swarm',
};

const BOUNDARY_LABELS: Record<string, string> = {
  internal: 'Internal',
  external: 'External',
  destructive: 'Destructive',
};

interface Props {
  agentId?: string;      // if set, shows per-agent overrides; if empty, shows global defaults
  agentName?: string;
}

export const AgentSkillsPanel: React.FC<Props> = ({ agentId = '', agentName }) => {
  const [skills, setSkills] = useState<SkillWithPermission[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [filterBoundary, setFilterBoundary] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data: SkillWithPermission[] = await invoke('list_skills_with_permissions', {
        agentId,
      });
      setSkills(data);
    } catch (err) {
      console.error('Failed to load skills:', err);
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => { load(); }, [load]);

  const handleModeChange = async (skillId: string, mode: ApprovalMode, boundaryType: string) => {
    setSaving(skillId);
    try {
      if (agentId) {
        if (mode === 'ask' && skills.find(s => s.skill.id === skillId)?.is_global_default) {
          // Removing override falls back to global
          await invoke('remove_agent_skill_override', { agentId, skillId });
        } else {
          await invoke('update_agent_skill_override', { agentId, skillId, approvalMode: mode });
        }
      } else {
        // External/destructive: disallow auto at global level — keep as ask
        const effectiveMode: ApprovalMode =
          (boundaryType === 'external' || boundaryType === 'destructive') && mode === 'auto_approve'
            ? 'ask'
            : mode;
        await invoke('update_skill_default', { skillId, approvalMode: effectiveMode });
      }
      await load();
    } catch (err) {
      console.error('Failed to save permission:', err);
    } finally {
      setSaving(null);
    }
  };

  const handleReset = async () => {
    try {
      await invoke('reset_skill_defaults');
      setShowResetConfirm(false);
      await load();
    } catch (err) {
      console.error('Failed to reset:', err);
    }
  };

  const categories = Array.from(new Set(skills.map(s => s.skill.category)));

  const filtered = skills.filter(s => {
    if (filterCategory !== 'all' && s.skill.category !== filterCategory) return false;
    if (filterBoundary !== 'all' && s.skill.boundary_type !== filterBoundary) return false;
    if (search && !s.skill.label.toLowerCase().includes(search.toLowerCase()) &&
        !s.skill.description.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const grouped = categories
    .filter(cat => filterCategory === 'all' || cat === filterCategory)
    .map(cat => ({
      category: cat,
      skills: filtered.filter(s => s.skill.category === cat),
    }))
    .filter(g => g.skills.length > 0);

  const externalCount = skills.filter(s =>
    s.skill.boundary_type !== 'internal' && s.approval_mode === 'auto_approve'
  ).length;

  return (
    <div className="asp-root">
      <div className="asp-header">
        <div className="asp-header-top">
          <div>
            <h2 className="asp-title">
              {agentId
                ? `Skills — ${agentName || agentId}`
                : 'Global Skill Defaults'}
            </h2>
            <p className="asp-subtitle">
              {agentId
                ? 'Override global defaults for this agent. Empty = inherits global.'
                : 'Default approval mode for every new agent. External skills require mandatory approval.'}
            </p>
          </div>
          {!agentId && (
            <button
              className="asp-reset-btn"
              onClick={() => setShowResetConfirm(true)}
            >
              Reset to Defaults
            </button>
          )}
        </div>

        {externalCount > 0 && !agentId && (
          <div className="asp-warning-banner">
            ⚠️ {externalCount} external/destructive skill{externalCount !== 1 ? 's are' : ' is'} set
            to Auto. This was applied via a per-agent override and cannot be set globally.
          </div>
        )}

        <div className="asp-security-note">
          <span className="asp-security-icon">🔒</span>
          <span>
            <strong>Security boundary enforced in Rust:</strong> any file path outside the project
            working directory is hard-capped to <em>Ask</em> regardless of this setting. Less capable
            models that may hallucinate paths are protected automatically.
          </span>
        </div>

        <div className="asp-filters">
          <input
            className="asp-search"
            placeholder="Search skills…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <select
            className="asp-filter-select"
            value={filterCategory}
            onChange={e => setFilterCategory(e.target.value)}
          >
            <option value="all">All Categories</option>
            {categories.map(cat => (
              <option key={cat} value={cat}>{CATEGORY_LABELS[cat] || cat}</option>
            ))}
          </select>
          <select
            className="asp-filter-select"
            value={filterBoundary}
            onChange={e => setFilterBoundary(e.target.value)}
          >
            <option value="all">All Boundaries</option>
            <option value="internal">Internal Only</option>
            <option value="external">External Only</option>
            <option value="destructive">Destructive Only</option>
          </select>
        </div>
      </div>

      {loading ? (
        <div className="asp-loading">Loading skills…</div>
      ) : (
        <div className="asp-body">
          {grouped.map(group => (
            <div key={group.category} className="asp-group">
              <div className="asp-group-header">
                {CATEGORY_LABELS[group.category] || group.category}
                <span className="asp-group-count">{group.skills.length}</span>
              </div>
              <div className="asp-skill-list">
                {group.skills.map(({ skill, approval_mode, is_global_default }) => {
                  const isExternal = skill.boundary_type === 'external' || skill.boundary_type === 'destructive';
                  const canAuto = !isExternal || !!agentId;

                  return (
                    <div
                      key={skill.id}
                      className={`asp-skill-row ${saving === skill.id ? 'asp-saving' : ''}`}
                    >
                      <div className="asp-skill-icon">{skill.icon}</div>
                      <div className="asp-skill-info">
                        <div className="asp-skill-label">
                          {skill.label}
                          {agentId && !is_global_default && (
                            <span className="asp-override-badge">override</span>
                          )}
                        </div>
                        <div className="asp-skill-desc">{skill.description}</div>
                      </div>
                      <div className="asp-skill-boundary">
                        <span className={`asp-boundary-tag asp-boundary-${skill.boundary_type}`}>
                          {BOUNDARY_LABELS[skill.boundary_type]}
                        </span>
                      </div>
                      <div className="asp-mode-toggle">
                        {(['auto_approve', 'ask', 'blocked'] as ApprovalMode[]).map(mode => {
                          const disabled = mode === 'auto_approve' && !canAuto;
                          return (
                            <button
                              key={mode}
                              className={`asp-mode-btn ${approval_mode === mode ? `active ${MODE_COLORS[mode]}` : ''} ${disabled ? 'asp-mode-disabled' : ''}`}
                              onClick={() => !disabled && handleModeChange(skill.id, mode, skill.boundary_type)}
                              title={disabled ? 'External skills cannot be globally auto-approved' : MODE_LABELS[mode]}
                              disabled={disabled || saving === skill.id}
                            >
                              {MODE_LABELS[mode]}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

          {grouped.length === 0 && (
            <div className="asp-empty">No skills match your filters.</div>
          )}
        </div>
      )}

      {showResetConfirm && (
        <div className="asp-confirm-overlay">
          <div className="asp-confirm-dialog">
            <div className="asp-confirm-title">Reset all skill defaults?</div>
            <div className="asp-confirm-body">
              This restores factory defaults: internal skills → Auto, external/destructive → Ask.
              Per-agent overrides are not affected.
            </div>
            <div className="asp-confirm-actions">
              <button className="asp-btn asp-btn-cancel" onClick={() => setShowResetConfirm(false)}>
                Cancel
              </button>
              <button className="asp-btn asp-btn-reset" onClick={handleReset}>
                Reset
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
