// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './ProjectMemoryPanel.css';

export interface Project {
  id: string;
  name: string;
  brand_voice: string | null;
  style_preferences: string | null;
  file_locations_json: string;
  preferred_models_json: string;
  budget_usd: number;
  publishing_channels_json: string;
  client_constraints_json: string;
  reusable_prompts_json: string;
  created_at: string;
  updated_at: string;
}

interface ProjectMemoryPanelProps {
  activeProjectId: string | null;
  onProjectChange: (id: string | null) => void;
}

export default function ProjectMemoryPanel({ activeProjectId, onProjectChange }: ProjectMemoryPanelProps) {
  const { t } = useTranslation();
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState<Partial<Project>>({});

  const loadProjects = async () => {
    try {
      const res = await invoke<Project[]>('list_projects');
      setProjects(res);
      if (activeProjectId) {
        const found = res.find(p => p.id === activeProjectId);
        setActiveProject(found || null);
      }
    } catch (e) {
      console.error("Failed to load projects", e);
    }
  };

  useEffect(() => {
    loadProjects();
  }, [activeProjectId]);

  const handleCreate = async () => {
    const name = prompt("Enter new project name:");
    if (!name) return;

    try {
      const newProj = await invoke<Project>('create_project', {
        input: { name, brand_voice: null, style_preferences: null }
      });
      setProjects([newProj, ...projects]);
      onProjectChange(newProj.id);
    } catch (e) {
      alert(`Error creating project: ${e}`);
    }
  };

  const handleSave = async () => {
    if (!activeProject) return;
    try {
      const updated = { ...activeProject, ...editForm };
      await invoke('update_project', { project: updated });
      setActiveProject(updated);
      setIsEditing(false);
      loadProjects();
    } catch (e) {
      alert(`Error updating project: ${e}`);
    }
  };

  const startEdit = () => {
    if (!activeProject) return;
    setEditForm(activeProject);
    setIsEditing(true);
  };

  return (
    <div className="project-memory-panel">
      <div className="pm-header">
        <h3>{t('memory.title', 'Project Memory')}</h3>
      </div>
      <div className="pm-selector">
        <select 
          value={activeProjectId || ''} 
          onChange={e => onProjectChange(e.target.value || null)}
        >
          <option value="">{t('memory.noActiveProject', '-- No Active Project --')}</option>
          {projects.map(p => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <button className="pm-btn" onClick={handleCreate}>{t('memory.btn.new', 'New')}</button>
      </div>

      {activeProject && (
        <div className="pm-details">
          {isEditing ? (
            <div className="pm-edit-form">
              <label>{t('memory.field.name', 'Name')}</label>
              <input
                type="text"
                value={editForm.name || ''}
                onChange={e => setEditForm({ ...editForm, name: e.target.value })}
              />

              <label>{t('memory.field.brandVoice', 'Brand Voice')}</label>
              <textarea
                rows={3}
                value={editForm.brand_voice || ''}
                onChange={e => setEditForm({ ...editForm, brand_voice: e.target.value })}
                placeholder={t('memory.placeholder.brandVoice', 'e.g., Professional but approachable...')}
              />

              <label>{t('memory.field.stylePreferences', 'Style Preferences')}</label>
              <textarea
                rows={3}
                value={editForm.style_preferences || ''}
                onChange={e => setEditForm({ ...editForm, style_preferences: e.target.value })}
                placeholder={t('memory.placeholder.stylePreferences', 'e.g., Short paragraphs, no emojis...')}
              />

              <div className="pm-actions">
                <button className="pm-btn pm-btn-save" onClick={handleSave}>{t('memory.btn.save', 'Save')}</button>
                <button className="pm-btn" onClick={() => setIsEditing(false)}>{t('memory.btn.cancel', 'Cancel')}</button>
              </div>
            </div>
          ) : (
            <div className="pm-view">
              <div className="pm-field">
                <strong>{t('memory.field.brandVoice', 'Brand Voice')}:</strong>
                <p>{activeProject.brand_voice || <em>{t('memory.notSet', 'Not set')}</em>}</p>
              </div>
              <div className="pm-field">
                <strong>{t('memory.field.stylePreferences', 'Style Preferences')}:</strong>
                <p>{activeProject.style_preferences || <em>{t('memory.notSet', 'Not set')}</em>}</p>
              </div>
              <button className="pm-btn" onClick={startEdit}>{t('memory.btn.editSettings', 'Edit Project Settings')}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

