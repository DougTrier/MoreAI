// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import './FolderWatcherWorkspace.css';
import { useTranslation } from '../i18n';

interface FolderWatcher {
  id: string;
  name: string;
  inbox_path: string;
  output_path: string;
  pipeline_id: string | null;
  enabled: boolean;
  created_at: string;
}

interface PipelineSummary {
  id: string;
  name: string;
}

interface FileDroppedPayload {
  watcher_id: string;
  file_path: string;
}

interface LogEntry {
  id: string;
  time: string;
  watcher_id: string;
  message: string;
  created_at?: string;
}

export function FolderWatcherWorkspace() {
  const { t } = useTranslation();
  const [watchers, setWatchers] = useState<FolderWatcher[]>([]);
  const [pipelines, setPipelines] = useState<PipelineSummary[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newInbox, setNewInbox] = useState('');
  const [newOutput, setNewOutput] = useState('');
  const [newPipeline, setNewPipeline] = useState('');

  useEffect(() => {
    loadWatchers();
    loadPipelines();
    loadLogs();

    let unlisten: UnlistenFn | null = null;
    listen<FileDroppedPayload>('folder:file_dropped', async (event) => {
      const { watcher_id, file_path } = event.payload;
      addLog(watcher_id, `File dropped: ${file_path}`);
      
      const res = await invoke<FolderWatcher[]>('list_folder_watchers');
      const watcher = res.find(w => w.id === watcher_id);
      
      if (watcher && watcher.pipeline_id) {
        addLog(watcher_id, `Triggering pipeline ${watcher.pipeline_id}...`);
        try {
          const preflight: any = await invoke('preflight_pipeline', {
            pipelineId: watcher.pipeline_id,
            inputAssets: { file: file_path, output_dir: watcher.output_path }
          });
          await invoke('approve_pipeline_run', { runId: preflight.run_id });
          addLog(watcher_id, `Pipeline run ${preflight.run_id} started.`);
        } catch (e: any) {
          addLog(watcher_id, `Pipeline failed to start: ${e}`);
        }
      } else {
        addLog(watcher_id, `No pipeline configured for this watcher.`);
      }
    }).then(fn => { unlisten = fn; });

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const addLog = (watcher_id: string, message: string) => {
    const id = crypto.randomUUID();
    const created_at = new Date().toISOString();
    const newLog: LogEntry = {
      id,
      time: new Date().toLocaleTimeString(),
      watcher_id,
      message,
      created_at,
    };
    setLogs(prev => [newLog, ...prev].slice(0, 100));
    invoke('log_watcher_event', { id, watcherId: watcher_id, message }).catch(() => {});
  };

  const loadLogs = async () => {
    try {
      const rows = await invoke<{ id: string; watcher_id: string; message: string; created_at: string }[]>('list_watcher_logs');
      setLogs(rows.map(r => ({
        id: r.id,
        time: new Date(r.created_at).toLocaleTimeString(),
        watcher_id: r.watcher_id,
        message: r.message,
        created_at: r.created_at,
      })));
    } catch (e) {
      console.error(e);
    }
  };

  const loadWatchers = async () => {
    try {
      const res = await invoke<FolderWatcher[]>('list_folder_watchers');
      setWatchers(res);
    } catch (e) {
      console.error(e);
    }
  };

  const loadPipelines = async () => {
    try {
      const res = await invoke<PipelineSummary[]>('list_pipeline_definitions');
      setPipelines(res);
    } catch (e) {
      console.error(e);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await invoke('add_folder_watcher', {
        name: newName,
        inboxPath: newInbox,
        outputPath: newOutput,
        pipelineId: newPipeline || null
      });
      setIsModalOpen(false);
      setNewName('');
      setNewInbox('');
      setNewOutput('');
      setNewPipeline('');
      loadWatchers();
    } catch (e) {
      console.error(e);
      alert(`Error: ${e}`);
    }
  };

  const handleToggle = async (id: string, currentEnabled: boolean) => {
    try {
      await invoke('toggle_folder_watcher', { id, enabled: !currentEnabled });
      loadWatchers();
    } catch (e) {
      console.error(e);
    }
  };

  const handleRemove = async (id: string) => {
    if (!confirm(t('fw.confirmRemove', 'Remove this folder watcher?'))) return;
    try {
      await invoke('remove_folder_watcher', { id });
      loadWatchers();
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="folder-watcher-workspace">
      <div className="folder-watcher-header">
        <h2>{t('fw.title', 'Smart Folder Watchers')}</h2>
        <button onClick={() => setIsModalOpen(true)}>{t('fw.addWatcher', 'Add Watcher')}</button>
      </div>

      <div className="folder-watcher-list">
        {watchers.map(w => (
          <div key={w.id} className={`folder-watcher-card ${!w.enabled ? 'disabled' : ''}`}>
            <div className="folder-watcher-card-header">
              <h3>{w.name}</h3>
              <button 
                className={`folder-watcher-toggle ${w.enabled ? 'on' : ''}`}
                onClick={() => handleToggle(w.id, w.enabled)}
                title={w.enabled ? t('fw.disable', 'Disable') : t('fw.enable', 'Enable')}
              >
                {w.enabled ? t('fw.active', '● Active') : t('fw.paused', '○ Paused')}
              </button>
            </div>
            
            <div className="folder-watcher-paths">
              <div className="folder-watcher-path-item">
                <span className="folder-watcher-path-label">{t('fw.inboxPath', 'Inbox Path')}</span>
                <span className="folder-watcher-path-value">{w.inbox_path}</span>
              </div>
              <div className="folder-watcher-path-item">
                <span className="folder-watcher-path-label">{t('fw.outputPath', 'Output Path')}</span>
                <span className="folder-watcher-path-value">{w.output_path}</span>
              </div>
              <div className="folder-watcher-path-item">
                <span className="folder-watcher-path-label">{t('fw.pipelineId', 'Pipeline ID')}</span>
                <span className="folder-watcher-path-value">{w.pipeline_id || t('fw.none', 'None')}</span>
              </div>
            </div>

            <div className="folder-watcher-actions">
              <button onClick={() => handleRemove(w.id)}>{t('fw.remove', 'Remove')}</button>
            </div>
          </div>
        ))}
        {watchers.length === 0 && (
          <div style={{ color: 'var(--color-text-dim)', fontStyle: 'italic' }}>
            {t('fw.noWatchers', 'No folder watchers configured yet.')}
          </div>
        )}
      </div>

      <div className="folder-watcher-logs">
        <h3>{t('fw.activityLog', 'Activity Log')}</h3>
        <div className="folder-watcher-logs-content">
          {logs.map(log => {
            const wName = watchers.find(w => w.id === log.watcher_id)?.name || 'Unknown';
            return (
              <div key={log.id} className="folder-watcher-log-item">
                <span className="time">[{log.time}]</span>
                <strong>{wName}:</strong> {log.message}
              </div>
            );
          })}
          {logs.length === 0 && (
            <div style={{ color: 'var(--color-text-dim)' }}>{t('fw.waitingForFiles', 'Waiting for files...')}</div>
          )}
        </div>
      </div>

      {isModalOpen && (
        <div className="folder-watcher-modal">
          <div className="folder-watcher-modal-content">
            <h3>{t('fw.addWatcherTitle', 'Add Folder Watcher')}</h3>
            <form onSubmit={handleAdd}>
              <div className="folder-watcher-input-group">
                <label>{t('fw.watcherName', 'Watcher Name')}</label>
                <input
                  type="text"
                  value={newName}
                  onChange={e => setNewName(e.target.value)}
                  placeholder={t('fw.watcherNamePlaceholder', 'e.g. Image Upscaler Inbox')}
                  required
                />
              </div>
              <div className="folder-watcher-input-group">
                <label>{t('fw.inboxPathAbsolute', 'Inbox Path (Absolute)')}</label>
                <input
                  type="text"
                  value={newInbox}
                  onChange={e => setNewInbox(e.target.value)}
                  placeholder={t('fw.inboxPathPlaceholder', 'e.g. C:\\Users\\Doug\\Desktop\\Upscale Drop')}
                  required
                />
              </div>
              <div className="folder-watcher-input-group">
                <label>{t('fw.outputPathAbsolute', 'Output Path (Absolute)')}</label>
                <input
                  type="text"
                  value={newOutput}
                  onChange={e => setNewOutput(e.target.value)}
                  placeholder={t('fw.outputPathPlaceholder', 'e.g. C:\\Users\\Doug\\Desktop\\Upscaled')}
                  required
                />
              </div>
              <div className="folder-watcher-input-group">
                <label>{t('fw.triggerPipeline', 'Trigger Pipeline')}</label>
                <select
                  value={newPipeline}
                  onChange={e => setNewPipeline(e.target.value)}
                >
                  <option value="">{t('fw.noPipeline', '-- No Pipeline (Log Only) --')}</option>
                  {pipelines.map(p => (
                     <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div className="folder-watcher-modal-actions">
                <button type="button" className="cancel" onClick={() => setIsModalOpen(false)}>{t('fw.cancel', 'Cancel')}</button>
                <button type="submit" className="submit">{t('fw.saveWatcher', 'Save Watcher')}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

