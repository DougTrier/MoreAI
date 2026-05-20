// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * SwarmTemplateSelector.tsx — Swarm Template Gallery
 * ====================================================
 * Renders the horizontal scrolling list of built-in swarm templates.
 * Provides Launch (auto-start) and Customize (pre-fill) actions.
 */

import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './SwarmTemplateSelector.css';

export interface SwarmTemplate {
  id: string;
  name: string;
  description: string;
  lanes_json: string;
  created_at: string;
}

interface SwarmTemplateSelectorProps {
  onLaunchTemplate: (template: SwarmTemplate) => void;
  onCustomizeTemplate: (template: SwarmTemplate) => void;
  forceCollapse?: boolean;
}

export const SwarmTemplateSelector: React.FC<SwarmTemplateSelectorProps> = ({
  onLaunchTemplate,
  onCustomizeTemplate,
  forceCollapse = false,
}) => {
  const { t } = useTranslation();
  const [templates, setTemplates] = useState<SwarmTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [userCollapsed, setUserCollapsed] = useState(false);

  // Auto-collapse when forceCollapse is true, but allow user to toggle if not forced
  const isCollapsed = forceCollapse || userCollapsed;

  useEffect(() => {
    loadTemplates();
  }, []);

  const loadTemplates = async () => {
    try {
      const res = await invoke<SwarmTemplate[]>('get_swarm_templates');
      setTemplates(res);
    } catch (e) {
      console.error('Failed to load swarm templates:', e);
    } finally {
      setLoading(false);
    }
  };

  const parseLanesCount = (json: string): number => {
    try {
      const parsed = JSON.parse(json);
      return Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      return 0;
    }
  };

  if (isCollapsed) {
    return (
      <div className="template-selector-collapsed" onClick={() => !forceCollapse && setUserCollapsed(false)}>
        <div className="template-collapsed-label">
          <span className="template-collapsed-icon">❖</span>
          <span>{t('swarm.templates.title', 'Swarm Templates')}</span>
        </div>
        {!forceCollapse && (
          <div className="template-collapsed-hint">
            {t('swarm.templates.expand', 'Expand')}
          </div>
        )}
      </div>
    );
  }

  if (loading) {
    return <div className="template-selector-loading">Loading templates...</div>;
  }

  return (
    <div className="template-selector-container">
      <div className="template-selector-header">
        <h2 className="template-selector-title">
          <span className="template-icon">❖</span>
          {t('swarm.templates.title', 'Swarm Templates')}
        </h2>
        <button className="template-collapse-btn" onClick={() => setUserCollapsed(true)}>
          {t('swarm.templates.collapse', 'Collapse')}
        </button>
      </div>
      
      <div className="template-cards-scrollable">
        {templates.map(template => {
          const lanesCount = parseLanesCount(template.lanes_json);
          return (
            <div key={template.id} className="template-card">
              <div className="template-card-header">
                <h3 className="template-card-name">{template.name}</h3>
                <span className="template-card-badge">
                  {t('swarm.templates.lanes', `${lanesCount} lanes`).replace('{{count}}', String(lanesCount))}
                </span>
              </div>
              
              <div className="template-card-body">
                <p className="template-card-desc">{template.description}</p>
              </div>
              
              <div className="template-card-actions">
                <button 
                  className="template-btn-secondary"
                  onClick={() => onCustomizeTemplate(template)}
                >
                  {t('swarm.templates.customize', 'Customize')}
                </button>
                <button 
                  className="template-btn-primary"
                  onClick={() => onLaunchTemplate(template)}
                >
                  {t('swarm.templates.launch', 'Launch')}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
