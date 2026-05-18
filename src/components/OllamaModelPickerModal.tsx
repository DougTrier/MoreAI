// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './OllamaModelPickerModal.css';
import { OLLAMA_BASE_URL } from '../lib/constants';
import { useTranslation } from '../i18n';
import { parseQuant, quantClass, isBitNet } from '../utils/quantUtils';

interface OllamaLocalModel {
  name: string;
  size_bytes: number;
  modified_at: string;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onModelAdded: () => void;
}

export default function OllamaModelPickerModal({ isOpen, onClose, onModelAdded }: Props) {
  const { t } = useTranslation();
  const [installedModels, setInstalledModels] = useState<OllamaLocalModel[]>([]);
  // name → registry id (so we can delete by id)
  const [registeredMap, setRegisteredMap] = useState<Map<string, string>>(new Map());
  const [adding,   setAdding]   = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [ollamaOnline, setOllamaOnline] = useState<boolean | null>(null);
  const [justAdded,   setJustAdded]   = useState<Set<string>>(new Set());
  const [justRemoved, setJustRemoved] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!isOpen) return;
    setJustAdded(new Set());
    setJustRemoved(new Set());

    invoke<boolean>('check_ollama_status').then(ok => setOllamaOnline(ok)).catch(() => setOllamaOnline(false));

    Promise.all([
      invoke<OllamaLocalModel[]>('list_local_ollama_models').catch(() => [] as OllamaLocalModel[]),
      invoke<any[]>('list_models').catch(() => [] as any[]),
    ]).then(([installed, registered]) => {
      setInstalledModels(installed);
      const map = new Map<string, string>();
      for (const m of registered) {
        if (m.endpoint_url === OLLAMA_BASE_URL) map.set(m.model_name, m.id);
      }
      setRegisteredMap(map);
    });
  }, [isOpen]);

  const handleAdd = async (m: OllamaLocalModel) => {
    setAdding(m.name);
    try {
      const record = await invoke<any>('create_model', {
        input: {
          display_name: m.name,
          provider_type: 'ollama',
          endpoint_url: OLLAMA_BASE_URL,
          source_class: 'local_llm',
          api_key: null,
          model_name: m.name,
          enabled: true,
          supports_streaming: true,
          cert_fingerprint: null,
          cost_tier: 'free',
          shareable: false,
        },
      });
      setRegisteredMap(prev => new Map([...prev, [m.name, record.id]]));
      setJustAdded(prev => new Set([...prev, m.name]));
      onModelAdded();
    } catch (e) {
      alert(`Failed to add ${m.name}: ${String(e)}`);
    } finally {
      setAdding(null);
    }
  };

  const handleRemove = async (modelName: string) => {
    const registryId = registeredMap.get(modelName);
    if (!registryId) return;
    setRemoving(modelName);
    try {
      await invoke('delete_model', { id: registryId });
      setRegisteredMap(prev => { const next = new Map(prev); next.delete(modelName); return next; });
      setJustRemoved(prev => new Set([...prev, modelName]));
      onModelAdded(); // triggers parent model list refresh
    } catch (e) {
      alert(`Failed to remove ${modelName}: ${String(e)}`);
    } finally {
      setRemoving(null);
    }
  };

  if (!isOpen) return null;

  const fmtSize = (b: number) => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(0)} MB`;

  return (
    <div className="omp-overlay" onClick={onClose}>
      <div className="omp-dialog" onClick={e => e.stopPropagation()}>
        <div className="omp-header">
          <div>
            <div className="omp-title">{t('ollamapick.title', 'Add a Local Model')}</div>
            <div className="omp-subtitle">{t('ollamapick.subtitle', 'Select any Ollama model installed on this machine to use in Chat and IDE.')}</div>
          </div>
          <button className="omp-close" onClick={onClose}>✕</button>
        </div>

        <div className="omp-body">
          {ollamaOnline === false ? (
            <div className="omp-offline">
              {t('ollamapick.ollama_offline', 'Ollama is not running. Start Ollama and try again.')}
            </div>
          ) : installedModels.length === 0 ? (
            <div className="omp-offline">
              {ollamaOnline === null ? t('ollamapick.checking', 'Checking Ollama…') : t('ollamapick.no_models', 'No models installed in Ollama yet. Go to Settings → Models to download some.')}
            </div>
          ) : (
            <div className="omp-list">
              {installedModels.map(m => {
                const [family, tag] = m.name.includes(':') ? m.name.split(':') : [m.name, 'latest'];
                const quant = parseQuant(m.name);
                const isRegistered = registeredMap.has(m.name);
                const wasJustAdded   = justAdded.has(m.name);
                const wasJustRemoved = justRemoved.has(m.name);
                const isAdding   = adding   === m.name;
                const isRemoving = removing === m.name;
                const quantTitleKey = quant ? `quant.${quant.label.toLowerCase()}.title` : 'quant.default.title';
                const quantTitleFallback = quant ? `${quant.bits}-bit` : 'Default quantization';
                return (
                  <div key={m.name} className={`omp-row${isRegistered ? ' registered' : ''}`}>
                    <div className="omp-row-info">
                      <span className="omp-row-family">{family}</span>
                      <span className="omp-row-tag">{tag}</span>
                      {isBitNet(m.name) && (
                        <span
                          className="omp-quant-badge omp-quant-bitnet"
                          title={t('quant.bitnet.title', '1-bit model — runs entirely on CPU/RAM. No GPU required.')}
                        >
                          BitNet
                        </span>
                      )}
                      {quant && (
                        <span
                          className={`omp-quant-badge omp-quant-${quantClass(quant)}`}
                          title={t(quantTitleKey, quantTitleFallback)}
                        >
                          {quant.label}
                        </span>
                      )}
                      <span className="omp-row-size">{fmtSize(m.size_bytes)}</span>
                    </div>
                    {isRegistered ? (
                      <div className="omp-row-actions">
                        <span className="omp-row-added">
                          {wasJustAdded ? t('ollamapick.just_added', '✓ Added!') : t('ollamapick.in_more_ai', '✓ In More AI')}
                        </span>
                        <button
                          className="omp-remove-btn"
                          disabled={isRemoving}
                          onClick={() => handleRemove(m.name)}
                          title={t('ollamapick.remove_title', 'Remove from Model Registry — removes it from all dropdowns')}
                        >
                          {isRemoving ? t('ollamapick.removing', 'Removing…') : t('ollamapick.remove', '− Remove')}
                        </button>
                      </div>
                    ) : wasJustRemoved ? (
                      <span className="omp-row-removed">{t('ollamapick.removed', 'Removed')}</span>
                    ) : (
                      <button
                        className="omp-add-btn"
                        disabled={isAdding}
                        onClick={() => handleAdd(m)}
                      >
                        {isAdding ? t('ollamapick.adding', 'Adding…') : t('ollamapick.add', '+ Add')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="omp-footer">
          <span className="omp-footer-note">
            {t('ollamapick.footer_note', "Don't see a model? Go to")} <strong>{t('ollamapick.settings_models', 'Settings → Models')}</strong> {t('ollamapick.footer_note2', 'to download more from Ollama.')}
          </span>
          <button className="omp-close-btn" onClick={onClose}>{t('ollamapick.done', 'Done')}</button>
        </div>
      </div>
    </div>
  );
}

