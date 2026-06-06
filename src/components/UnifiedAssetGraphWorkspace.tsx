// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useBrain } from '../lib/brainContext';
import { useProject } from '../lib/projectContext';
import { useTranslation } from '../i18n';
import './UnifiedAssetGraph.css';

interface EntityRecord {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  entity_type: string;
  created_at: string;
}

interface LinkedAsset {
  id: string;
  asset_type: string;
  name: string;
  created_at: string;
}

export default function UnifiedAssetGraphWorkspace() {
  const { t } = useTranslation();
  const { reportTabContext } = useBrain();
  const { activeProjectId } = useProject();
  const [entities, setEntities] = useState<EntityRecord[]>([]);
  const [selectedEntity, setSelectedEntity] = useState<EntityRecord | null>(null);
  const [assets, setAssets] = useState<LinkedAsset[]>([]);

  const [newEntityName, setNewEntityName] = useState('');
  const [newEntityType, setNewEntityType] = useState('character');

  useEffect(() => {
    reportTabContext('asset-graph', 'Unified Asset Graph workspace. Manages cross-domain AI assets bound to single Entities (e.g., character mesh + voice profile).');
  }, [reportTabContext]);

  const loadEntities = useCallback(async () => {
    try {
      const res = await invoke<EntityRecord[]>('list_entities', { projectId: activeProjectId });
      setEntities(res);

      // If the currently selected entity is no longer in this project, clear it
      if (selectedEntity && !res.some(e => e.id === selectedEntity.id)) {
        setSelectedEntity(null);
      } else if (res.length > 0 && !selectedEntity) {
        setSelectedEntity(res[0]);
      }
    } catch (e) {
      console.error(e);
    }
  }, [activeProjectId, selectedEntity]);

  useEffect(() => {
    loadEntities();
  }, [loadEntities]);

  useEffect(() => {
    if (selectedEntity) {
      invoke<LinkedAsset[]>('get_entity_assets', { entityId: selectedEntity.id })
        .then(setAssets)
        .catch(console.error);
    }
  }, [selectedEntity]);

  const handleCreateEntity = async () => {
    if (!newEntityName.trim()) return;
    try {
      const e = await invoke<EntityRecord>('create_entity', {
        name: newEntityName,
        description: null,
        entityType: newEntityType,
        projectId: activeProjectId,
      });
      setNewEntityName('');
      await loadEntities();
      setSelectedEntity(e);
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="uag-workspace">
      <div className="uag-header">
        <h2>{t('assetgraph.title', 'Unified Asset Graph')}</h2>
        <p>{t('assetgraph.subtitle', 'A single Entity tracks all associated AI assets (Voice, Mesh, Code) across studios.')}</p>
      </div>

      <div className="uag-layout">
        <div className="uag-sidebar">
          <h3>{t('assetgraph.entities', 'Entities')}</h3>
          <div className="uag-create-box">
            <input
              value={newEntityName}
              onChange={e => setNewEntityName(e.target.value)}
              placeholder={t('assetgraph.newEntityPlaceholder', 'New Entity Name...')}
              className="uag-input"
            />
            <select
              value={newEntityType}
              onChange={e => setNewEntityType(e.target.value)}
              className="uag-input"
            >
              <option value="character">{t('assetgraph.typeCharacter', 'Character')}</option>
              <option value="prop">{t('assetgraph.typeProp', 'Prop')}</option>
              <option value="environment">{t('assetgraph.typeEnvironment', 'Environment')}</option>
            </select>
            <button onClick={handleCreateEntity} className="uag-btn">{t('assetgraph.create', 'Create')}</button>
          </div>

          <div className="uag-list">
            {entities.map(e => (
              <div
                key={e.id}
                className={`uag-list-item ${selectedEntity?.id === e.id ? 'active' : ''}`}
                onClick={() => setSelectedEntity(e)}
              >
                <div className="uag-item-name">{e.name}</div>
                <div className="uag-item-meta">{e.entity_type}</div>
              </div>
            ))}
            {entities.length === 0 && <p className="uag-empty">{t('assetgraph.noEntities', 'No entities found in project.')}</p>}
          </div>
        </div>

        <div className="uag-main">
          {selectedEntity ? (
            <div className="uag-entity-view">
              <h3>{selectedEntity.name}</h3>
              <div className="uag-badge">{selectedEntity.entity_type}</div>
              <p className="uag-meta-text">ID: {selectedEntity.id}</p>

              <div className="uag-assets-grid">
                <h4>{t('assetgraph.associatedAssets', 'Associated Assets')}</h4>
                {assets.length === 0 ? (
                  <p className="uag-empty">{t('assetgraph.noAssets', 'No assets linked to this entity yet.')}</p>
                ) : (
                  <div className="uag-cards">
                    {assets.map(a => (
                      <div key={a.id} className="uag-card">
                        <div className="uag-card-type">{a.asset_type}</div>
                        <div className="uag-card-name">{a.name}</div>
                        <div className="uag-card-date">{new Date(a.created_at).toLocaleString()}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="uag-empty-state">{t('assetgraph.selectOrCreate', 'Select or create an entity.')}</div>
          )}
        </div>
      </div>
    </div>
  );
}
