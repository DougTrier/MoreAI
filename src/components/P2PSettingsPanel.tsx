// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';

export const P2PSettingsPanel: React.FC = () => {
  const { t: _t } = useTranslation();
  
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [newPlatform, setNewPlatform] = useState('');
  const [newKey, setNewKey] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadPlatforms();
  }, []);

  const loadPlatforms = async () => {
    try {
      const res = await invoke<string[]>('get_configured_platforms');
      setPlatforms(res);
    } catch (e: any) {
      setError(String(e));
    }
  };

  const handleSave = async () => {
    if (!newPlatform.trim() || !newKey.trim()) return;
    try {
      await invoke('save_stream_key', {
        platform: newPlatform.trim(),
        key: newKey.trim(),
      });
      setNewPlatform('');
      setNewKey('');
      await loadPlatforms();
    } catch (e: any) {
      setError(String(e));
    }
  };

  const handleDelete = async (platform: string) => {
    try {
      await invoke('delete_stream_key', { platform });
      await loadPlatforms();
    } catch (e: any) {
      setError(String(e));
    }
  };

  return (
    <div className="gov-panel" style={{ gap: 28 }}>
      <section>
        <h3 className="gov-section-title">P2P Streaming UI</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 16 }}>
          Stream the More AI app window + audio to any configured platform with one button. Works solo or in P2P session. Stream keys are stored securely in the local vault and never exposed to the UI.
        </p>

        {error && <div className="error" style={{ color: 'red', marginBottom: '1rem' }}>{error}</div>}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: '2rem' }}>
          {platforms.map(p => (
            <div key={p} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.75rem', background: 'var(--color-bg-elevated)', borderRadius: 4 }}>
              <span style={{ fontWeight: 'bold' }}>{p}</span>
              <span style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>Key Configured</span>
              <button 
                onClick={() => handleDelete(p)}
                style={{ padding: '0.3rem 0.6rem', border: '1px solid red', color: 'red', background: 'transparent', borderRadius: 4, cursor: 'pointer' }}
              >
                Delete Key
              </button>
            </div>
          ))}
          
          {platforms.length === 0 && (
            <div style={{ padding: '1rem', background: 'var(--color-bg-elevated)', borderRadius: 4, textAlign: 'center', color: 'var(--color-text-secondary)' }}>
              No streaming platforms configured.
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '1rem', alignItems: 'flex-start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', flex: 1 }}>
            <label style={{ fontSize: 13, fontWeight: 'bold' }}>Platform Name (e.g. Twitch, YouTube)</label>
            <input 
              value={newPlatform} 
              onChange={e => setNewPlatform(e.target.value)} 
              placeholder="Twitch"
              style={{ padding: '0.5rem', borderRadius: 4, border: '1px solid var(--color-border)', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)' }}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', flex: 2 }}>
            <label style={{ fontSize: 13, fontWeight: 'bold' }}>Stream Key</label>
            <input 
              value={newKey} 
              onChange={e => setNewKey(e.target.value)} 
              type="password"
              placeholder="live_xxxxxxxxx"
              style={{ padding: '0.5rem', borderRadius: 4, border: '1px solid var(--color-border)', background: 'var(--color-bg-input)', color: 'var(--color-text-primary)' }}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', justifyContent: 'flex-end', height: '100%' }}>
            <div style={{ height: '22px' }}></div>
            <button 
              onClick={handleSave}
              disabled={!newPlatform.trim() || !newKey.trim()}
              style={{ padding: '0.5rem 1rem', borderRadius: 4, background: 'var(--color-accent)', color: '#fff', border: 'none', cursor: 'pointer', height: '35px' }}
            >
              Save Key
            </button>
          </div>
        </div>
      </section>

      <div className="gov-separator" />

      <section>
        <h3 className="gov-section-title">Recording Settings</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 16 }}>
          Change the directory where More AI saves video session recordings.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <input 
              readOnly
              value="~/Videos/More AI Sessions"
              style={{ flex: 1, padding: '0.5rem', borderRadius: 4, border: '1px solid var(--color-border)', background: 'var(--color-bg-input)', color: 'var(--color-text-dim)' }}
            />
            <button 
              className="btn-secondary"
              style={{ padding: '0.5rem 1rem', height: '35px' }}
            >
              Browse...
            </button>
          </div>
          <p style={{ fontSize: 11, color: 'var(--color-text-dim)' }}>
            Recordings are saved as H.264 MP4 files. The exact path is managed natively by the app.
          </p>
        </div>
      </section>
    </div>
  );
};
