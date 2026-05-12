// Copyright © 2026 Doug Trier / Trier OS. MIT License.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';

export interface RoleLibraryEntry {
  id: string;
  name: string;
  description: string;
  capability_tags: string; // JSON
  min_context_window: number;
}

export interface RoleManifest {
  id: string;
  session_id: string;
  model_id: string;
  roles: string; // JSON array
  confidence: number;
  locked_at: string;
}

export default function RoleHashPanel() {
  const { t } = useTranslation();
  const [library, setLibrary] = useState<RoleLibraryEntry[]>([]);
  const [manifests, setManifests] = useState<RoleManifest[]>([]);
  const [sessionId, setSessionId] = useState('test-session-123');
  const [modelIdsStr, setModelIdsStr] = useState('model-A, model-B, model-C');

  useEffect(() => {
    loadLibrary();
  }, []);

  const loadLibrary = async () => {
    try {
      const data = await invoke<RoleLibraryEntry[]>('get_role_library');
      setLibrary(data);
    } catch (e) {
      console.error(e);
    }
  };

  const loadManifest = async () => {
    try {
      const data = await invoke<RoleManifest[]>('get_role_manifest', { sessionId });
      setManifests(data);
    } catch (e) {
      console.error(e);
    }
  };

  const runHash = async () => {
    try {
      const models = modelIdsStr.split(',').map(s => s.trim()).filter(s => s);
      const data = await invoke<RoleManifest[]>('run_role_hash', { 
        sessionId, 
        activeModelIds: models 
      });
      setManifests(data);
    } catch (e) {
      alert(`Hash failed: ${e}`);
    }
  };

  return (
    <div style={{ padding: '20px', color: 'var(--color-text-primary)' }}>
      <h2>{t('roleHash.title', 'Dynamic Role Hash Protocol')}</h2>
      
      <div style={{ display: 'flex', gap: '20px', marginBottom: '20px' }}>
        <div style={{ flex: 1, background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px' }}>
          <h3>{t('roleHash.roleLibrary', 'Role Library')}</h3>
          <ul style={{ listStyle: 'none', padding: 0 }}>
            {library.map(role => (
              <li key={role.id} style={{ marginBottom: '10px', padding: '10px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px' }}>
                <strong>{role.name}</strong> - <span style={{ color: 'var(--color-text-secondary)' }}>{role.description}</span>
                <div style={{ marginTop: '5px', fontSize: '0.8rem', color: 'var(--color-text-dim)' }}>
                  {t('roleHash.tags', 'Tags')}: {role.capability_tags} | {t('roleHash.minWindow', 'Min Window')}: {role.min_context_window}
                </div>
              </li>
            ))}
          </ul>
        </div>
        
        <div style={{ flex: 1 }}>
          <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
            <h3>{t('roleHash.hashControls', 'Hash Controls')}</h3>
            <div style={{ marginBottom: '10px' }}>
              <label style={{ display: 'block', marginBottom: '5px' }}>{t('roleHash.sessionId', 'Session ID')}:</label>
              <input value={sessionId} onChange={e => setSessionId(e.target.value)} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)' }} />
            </div>
            <div style={{ marginBottom: '10px' }}>
              <label style={{ display: 'block', marginBottom: '5px' }}>{t('roleHash.activeModels', 'Active Model IDs (comma separated)')}:</label>
              <input value={modelIdsStr} onChange={e => setModelIdsStr(e.target.value)} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)' }} />
            </div>
            <button onClick={runHash} style={{ padding: '8px 16px', background: 'var(--color-accent)', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', marginRight: '10px' }}>
              {t('roleHash.runHash', 'Run Role Hash')}
            </button>
            <button onClick={loadManifest} style={{ padding: '8px 16px', background: 'transparent', color: 'white', border: '1px solid var(--color-border)', borderRadius: '4px', cursor: 'pointer' }}>
              {t('roleHash.loadManifest', 'Load Existing Manifest')}
            </button>
          </div>

          <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px' }}>
            <h3>{t('roleHash.currentManifest', 'Current Manifest')}</h3>
            {manifests.length === 0 ? (
              <p style={{ color: 'var(--color-text-dim)' }}>{t('roleHash.noRoles', 'No roles assigned.')}</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {manifests.map(m => {
                  let rolesAssigned: string[] = [];
                  try { rolesAssigned = JSON.parse(m.roles); } catch (e) {}
                  return (
                    <div key={m.id} style={{ padding: '10px', border: '1px solid var(--color-border)', borderRadius: '4px' }}>
                      <div style={{ fontWeight: 'bold', marginBottom: '5px', display: 'flex', justifyContent: 'space-between' }}>
                        <span>{t('roleHash.model', 'Model')}: {m.model_id}</span>
                        <span style={{ fontSize: '0.8rem', color: m.confidence > 0.9 ? 'lightgreen' : 'orange' }}>{t('roleHash.confidence', 'Confidence')}: {m.confidence.toFixed(2)}</span>
                      </div>
                      <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                        {rolesAssigned.map((r, i) => (
                          <span key={i} style={{ padding: '3px 8px', background: 'var(--color-accent)', borderRadius: '12px', fontSize: '0.8rem' }}>
                            {r}
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

