// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useRef, useEffect } from 'react';
import { useProject } from '../lib/projectContext';
import { useTranslation } from '../i18n';
import './ProjectPicker.css';

export default function ProjectPicker() {
  const { t } = useTranslation();
  const { activeProjectId, setActiveProjectId, projects, createProject } = useProject();
  const [isOpen, setIsOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const activeProject = projects.find(p => p.id === activeProjectId);

  const handleCreate = async () => {
    if (!newProjectName.trim()) return;
    setIsCreating(true);
    try {
      await createProject(newProjectName.trim());
      setNewProjectName('');
      setIsOpen(false);
    } catch (e) {
      console.error(e);
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="project-picker-container" ref={containerRef}>
      <button className="project-picker-btn" onClick={() => setIsOpen(!isOpen)}>
        <span className="project-picker-btn-icon">??</span>
        <span className="project-picker-btn-label">
          {activeProject ? activeProject.name : t('project.select', 'Select Project')}
        </span>
        <span className="project-picker-btn-chevron">?</span>
      </button>

      {isOpen && (
        <div className="project-picker-dropdown">
          {projects.map(p => (
            <button
              key={p.id}
              className={`project-picker-item ${p.id === activeProjectId ? 'project-picker-item--active' : ''}`}
              onClick={() => {
                setActiveProjectId(p.id);
                setIsOpen(false);
              }}
            >
              <div className="project-picker-item-name">{p.name}</div>
              {p.description && <div className="project-picker-item-desc">{p.description}</div>}
            </button>
          ))}
          
          <div className="project-picker-new">
            <input
              type="text"
              placeholder={t('project.newName', 'New Project Name...')}
              value={newProjectName}
              onChange={e => setNewProjectName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleCreate()}
            />
            <button disabled={!newProjectName.trim() || isCreating} onClick={handleCreate}>
              {isCreating ? t('project.creating', 'Creating...') : t('project.create', 'Create Project')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
