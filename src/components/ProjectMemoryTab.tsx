// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { useProject } from '../lib/projectContext';
import { useTranslation } from '../i18n';

export default function ProjectMemoryTab() {
  const { t } = useTranslation();
  const { activeProjectId, projects } = useProject();
  const currentProject = projects.find(p => p.id === activeProjectId);
  const [content, setContent] = useState('');
  const [saveStatus, setSaveStatus] = useState('');

  useEffect(() => {
    if (!currentProject) return;
    const key = `trier_project_memory_${currentProject.id}`;
    setContent(localStorage.getItem(key) || '');
  }, [currentProject]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    setContent(next);
    if (currentProject) {
      const key = `trier_project_memory_${currentProject.id}`;
      localStorage.setItem(key, next);

      setSaveStatus(t('projmemtab.saving', 'Saving...'));
      setTimeout(() => setSaveStatus(t('projmemtab.saved', 'Saved')), 500);
    }
  };

  if (!currentProject) {
    return (
      <div style={{ padding: 24, textAlign: 'center', opacity: 0.6 }}>
        <p>{t('projmemtab.noProject', 'No active project.')}</p>
        <p>{t('projmemtab.selectProject', 'Please select a project from the header to use Project Memory.')}</p>
      </div>
    );
  }

  return (
    <div style={{ padding: 16, display: 'flex', flexDirection: 'column', height: '100%', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h3 style={{ margin: '0 0 4px 0', fontSize: 16 }}>{t('projmemtab.title', 'Project Memory')}</h3>
          <p style={{ opacity: 0.6, fontSize: 12, margin: 0 }}>
            {t('projmemtab.description', 'Shared scratchpad for')} <strong style={{ color: '#fff' }}>{currentProject.name}</strong>.
            {t('projmemtab.descriptionSuffix', ' The AI reads this automatically across all tabs.')}
          </p>
        </div>
        {saveStatus && (
          <span style={{ fontSize: 11, opacity: 0.5 }}>{saveStatus}</span>
        )}
      </div>
      <textarea
        style={{
          flex: 1, background: 'rgba(0,0,0,0.2)', border: '1px solid #3d4263', borderRadius: 8, padding: 12,
          color: '#fff', fontSize: 14, resize: 'none', outline: 'none', fontFamily: 'monospace'
        }}
        placeholder={t('projmemtab.placeholder', 'Type notes, project goals, API keys, or architectural constraints here...')}
        value={content}
        onChange={handleChange}
      />
    </div>
  );
}
