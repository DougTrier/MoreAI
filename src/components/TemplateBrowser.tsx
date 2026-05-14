// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { save, open } from '@tauri-apps/plugin-dialog';
import { useTranslation } from '../i18n';
import './TemplateBrowser.css';

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string | null;
  schema_version: string;
  tags_json: string;
  steps_json: string;
  created_at: string;
}

interface Props {
  onApplyTemplate: (stepsJson: string) => void;
}

export default function TemplateBrowser({ onApplyTemplate }: Props) {
  const { t } = useTranslation();
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [loading, setLoading] = useState(false);

  const loadTemplates = async () => {
    try {
      const res = await invoke<WorkflowTemplate[]>('list_templates');
      setTemplates(res);
    } catch (e) {
      console.error("Failed to load templates:", e);
    }
  };

  useEffect(() => {
    loadTemplates();
  }, []);

  const handleExport = async (tmplItem: WorkflowTemplate) => {
    try {
      const savePath = await save({
        filters: [{ name: 'More AI Template', extensions: ['moai'] }],
        defaultPath: `${tmplItem.name.replace(/\s+/g, '_').toLowerCase()}.moai`
      });
      if (savePath) {
        await invoke('export_template_to_file', { id: tmplItem.id, outputPath: savePath });
        alert(`Template exported successfully to:\n${savePath}`);
      }
    } catch (e) {
      alert(`Export failed: ${e}`);
    }
  };

  const handleImport = async () => {
    try {
      const openPath = await open({
        filters: [{ name: 'More AI Template', extensions: ['moai'] }]
      });
      if (openPath && typeof openPath === 'string') {
        setLoading(true);
        await invoke('import_template_from_file', { path: openPath });
        await loadTemplates();
        alert('Template imported successfully!');
      }
    } catch (e) {
      alert(`Import failed: ${e}`);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm(t('tmpl.deleteConfirm', 'Are you sure you want to delete this template?'))) return;
    try {
      await invoke('delete_template', { id });
      await loadTemplates();
    } catch (e) {
      alert(`Delete failed: ${e}`);
    }
  };

  return (
    <div className="template-browser">
      <div className="tb-header">
        <h3>{t('tmpl.title', 'Saved Templates')}</h3>
        <button className="btn-import" onClick={handleImport} disabled={loading}>
          {loading ? t('tmpl.importing', 'Importing...') : t('tmpl.importBtn', 'Import .moai')}
        </button>
      </div>
      <div className="tb-grid">
        {templates.map(tmplItem => {
          let tags: string[] = [];
          try { tags = JSON.parse(tmplItem.tags_json); } catch {}

          return (
            <div key={tmplItem.id} className="tb-card">
              <div className="tb-card-header">
                <h4>{tmplItem.name}</h4>
                <span className="tb-version">v{tmplItem.schema_version}</span>
              </div>
              {tmplItem.description && <p className="tb-desc">{tmplItem.description}</p>}
              {tags.length > 0 && (
                <div className="tb-tags">
                  {tags.map((tag, i) => <span key={i} className="tb-tag">{tag}</span>)}
                </div>
              )}
              <div className="tb-actions">
                <button className="btn-apply" onClick={() => onApplyTemplate(tmplItem.steps_json)}>{t('tmpl.useTemplate', 'Use Template')}</button>
                <button className="btn-export" onClick={() => handleExport(tmplItem)} title={t('tmpl.exportTitle', 'Export to .moai file')}>{t('tmpl.export', 'Export')}</button>
                <button className="btn-delete" onClick={() => handleDelete(tmplItem.id)} title={t('tmpl.deleteTitle', 'Delete Template')}>×</button>
              </div>
            </div>
          );
        })}
        {templates.length === 0 && (
          <div className="tb-empty">
            {t('tmpl.empty', 'No templates saved yet. Create a workflow and click "Save as Template".')}
          </div>
        )}
      </div>
    </div>
  );
}
