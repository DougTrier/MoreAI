// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// DORMANT COMPONENT — Phase 12.1
// Uses default mock peer and calls fake P2P knowledge backend.
// Backend commands remain registered but return unavailable (Phase 1.11).
// Do not add an app route until real P2P transport is implemented.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './ProfileBrowser.css';

export interface OptimizationProfile {
  id: string;
  workflow_type_tag: string;
  best_model_selections_json: string;
  parameter_curves_json: string;
  pipeline_shape_json: string;
  contributor_count: number;
  quality_score_avg: number;
  created_at: string;
}

export default function ProfileBrowser() {
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState<OptimizationProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [peerUrl, setPeerUrl] = useState('lan://192.168.1.100:1337'); // Default mock peer

  const fetchProfiles = async () => {
    setLoading(true);
    try {
      const data = await invoke<OptimizationProfile[]>('fetch_profiles_from_peer', { peerUrl });
      setProfiles(data);
    } catch (e) {
      alert(`Failed to fetch profiles: ${e}`);
    } finally {
      setLoading(false);
    }
  };

  const importProfile = async (profile: OptimizationProfile) => {
    try {
      await invoke('import_optimization_profile', { profile });
      alert(`Successfully imported preset for workflow: ${profile.workflow_type_tag}\n\nThis will appear as a "Suggested Preset" in your Workflow IDE. Your local config was not overwritten.`);
    } catch (e) {
      alert(`Failed to import profile: ${e}`);
    }
  };

  useEffect(() => {
    fetchProfiles();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="profile-browser-workspace">
      <div className="profile-browser-header">
        <div>
          <h2>{t('profbrow.title', 'P2P Knowledge Discovery')}</h2>
          <p>
            {t('profbrow.description', 'Learn from peers on your LAN.')} <strong>{t('profbrow.noPrivateData', 'Zero private data')}</strong> {t('profbrow.descriptionSuffix', 'is transmitted—only model selections, temperature curves, and pipeline structures.')}
          </p>
        </div>
        <div className="peer-connection">
          <input
            type="text"
            value={peerUrl}
            onChange={(e) => setPeerUrl(e.target.value)}
            placeholder={t('profbrow.peerUrlPlaceholder', 'Peer URL (e.g. lan://...)')}
          />
          <button className="btn-fetch" onClick={fetchProfiles} disabled={loading}>
            {loading ? t('profbrow.scanning', 'Scanning...') : t('profbrow.scanPeer', 'Scan Peer')}
          </button>
        </div>
      </div>

      <div className="profile-grid">
        {loading && <div className="profile-msg">{t('profbrow.connecting', 'Connecting to peer network...')}</div>}
        {!loading && profiles.length === 0 && <div className="profile-msg">{t('profbrow.noProfiles', 'No profiles found on this peer.')}</div>}

        {!loading && profiles.map(profile => {
          let models = {};
          let params = {};
          let shape = {};
          try { models = JSON.parse(profile.best_model_selections_json); } catch {}
          try { params = JSON.parse(profile.parameter_curves_json); } catch {}
          try { shape = JSON.parse(profile.pipeline_shape_json); } catch {}

          return (
            <div key={profile.id} className="profile-card">
              <div className="profile-card-header">
                <h3>{profile.workflow_type_tag}</h3>
                <span className="quality-badge">{(profile.quality_score_avg * 100).toFixed(0)}% {t('profbrow.score', 'Score')}</span>
              </div>

              <div className="profile-details">
                <div className="detail-section">
                  <strong>{t('profbrow.recommendedModels', 'Recommended Models:')}</strong>
                  <ul>
                    {Object.entries(models).map(([k, v]) => <li key={k}>{k}: <span>{v as string}</span></li>)}
                  </ul>
                </div>

                <div className="detail-section">
                  <strong>{t('profbrow.optimizedParams', 'Optimized Params:')}</strong>
                  <ul>
                    {Object.entries(params).map(([k, v]) => <li key={k}>{k}: <span>{v as string}</span></li>)}
                  </ul>
                </div>

                <div className="detail-section">
                  <strong>{t('profbrow.structure', 'Structure:')}</strong>
                  <pre>{JSON.stringify(shape, null, 2)}</pre>
                </div>
              </div>

              <div className="profile-card-footer">
                <span className="contributors">?? {profile.contributor_count} {t('profbrow.contributors', 'Contributors')}</span>
                <button className="btn-import" onClick={() => importProfile(profile)}>{t('profbrow.importPreset', 'Import Preset')}</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
