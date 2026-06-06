// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

// Intentionally retained: Agent Builder components are dormant pending Phase 12 Skill Builder rollout.
import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../../i18n';
import { Trash2, RefreshCw } from 'lucide-react';
import './SkillCompiler.css'; // Reuse styles

interface SkillCompilationStatus {
  id: string;
  status: string;
  samples_generated: number;
  samples_kept: number;
  eval_score: number | null;
}

export const SkillLibrary: React.FC = () => {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillCompilationStatus[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchSkills = async () => {
    try {
      const res: SkillCompilationStatus[] = await invoke('list_skill_compilations');
      setSkills(res);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSkills();
    const interval = setInterval(fetchSkills, 5000);
    return () => clearInterval(interval);
  }, []);

  const handleDelete = async (id: string) => {
    if (!confirm(t('agent_builder.confirm_delete') || "Delete this skill compilation?")) return;
    try {
      await invoke('delete_skill_compilation', { compilationId: id });
      fetchSkills();
    } catch (err) {
      alert("Failed to delete: " + err);
    }
  };

  if (loading) return <div className="skill-compiler">Loading...</div>;

  return (
    <div className="skill-compiler">
      <div className="sc-panel">
        <div className="sc-header">{t('agent_builder.skill_library') || 'Skill Library'}</div>
        
        {skills.length === 0 ? (
          <p className="sc-empty-hint">
            {t('agent_builder.no_skills') || 'No skill compilations found.'}
          </p>
        ) : (
          <div className="sc-library-list">
            {skills.map(skill => (
              <div key={skill.id} className="sc-progress-panel sc-progress-panel--no-top-margin">
                <div className="sc-progress-header">
                  <div className="sc-progress-title">ID: {skill.id.substring(0, 8)}...</div>
                  <div className="sc-progress-status">{skill.status.replace('_', ' ')}</div>
                </div>

                <div className="sc-progress-details">
                  <div>
                    Generated / Kept:
                    <strong>{skill.samples_generated} / {skill.samples_kept}</strong>
                  </div>
                  <div>
                    Eval Score:
                    <strong>{skill.eval_score !== null ? skill.eval_score.toFixed(2) : '--'}</strong>
                  </div>
                </div>

                <div className="sc-actions sc-actions--library-actions">
                  <button
                    className="sc-btn sc-btn-danger sc-btn--sm"
                    onClick={() => handleDelete(skill.id)}
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                  <button
                    className="sc-btn sc-btn-secondary sc-btn--sm"
                    onClick={() => alert("Recompile feature coming soon.")}
                  >
                    <RefreshCw size={14} /> Recompile
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

