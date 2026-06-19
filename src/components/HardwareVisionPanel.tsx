// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * HardwareVisionPanel.tsx — Phase 38 Multimodal Hardware Vision
 * ==============================================================
 * Drop a photo → local Ollama VLM (LLaVA / Qwen-VL / moondream) identifies
 * the hardware and returns a structured HardwarePart with confidence scores.
 *
 * Entry point for the Legacy Hardware Recovery pipeline (Ph 38→39→40→41→42).
 * All inference is local-only — no internet required (AI-13).
 *
 * -- TAURI COMMANDS USED --
 *   analyze_hardware_photo(image_path, vlm_model_id) → HardwarePart
 *   list_hardware_parts(status_filter, limit)         → HardwarePart[]
 *   confirm_hardware_part(id, status)                 → HardwarePart
 *   delete_hardware_part(id)                          → void
 *   inject_part_into_ide_context(part_id)             → context_id
 *   list_models()                                     → ModelEntry[]
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import type { ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import './HardwareVisionPanel.css';
import { useTranslation } from '../i18n';

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

interface HardwarePart {
  id: string;
  vlm_model_used: string;
  image_filename: string;
  manufacturer: string | null;
  model_number: string | null;
  part_number: string | null;
  serial_number: string | null;
  revision: string | null;
  description: string | null;
  form_factor: string | null;
  connector_types: string[];
  protocol_clues: string[];
  electrical_ratings: {
    voltage?: string | null;
    current?: string | null;
    power?: string | null;
    frequency?: string | null;
  };
  confidence_overall: number;
  confidence_fields: Record<string, number>;
  raw_vlm_response: string | null;
  injected_to_ide: boolean;
  status: string;
  created_at: string;
  updated_at: string;
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

const VISION_PATTERNS = ['llava', 'moondream', 'qwen-vl', 'qwen2-vl', 'bakllava',
                          'minicpm-v', 'minicpm_v', 'internvl', 'intern-vl', 'vision', '-vl'];

function isVisionModel(m: ModelRecord): boolean {
  const n = m.model_name.toLowerCase();
  const localVlmProvider = m.provider_type === 'ollama' || m.provider_type === 'lm_studio' || m.source_class === 'local_llm';
  const taggedForVision = m.supports_vision || (m.use_case_tags ?? []).some(tag => tag.toLowerCase() === 'vision');
  return localVlmProvider && (taggedForVision || VISION_PATTERNS.some(p => n.includes(p)));
}

function confClass(c: number): 'high' | 'mid' | 'low' {
  return c >= 0.8 ? 'high' : c >= 0.5 ? 'mid' : 'low';
}

function confPct(c: number): string {
  return `${Math.round(c * 100)}%`;
}

function partLabel(p: HardwarePart): string {
  return [p.manufacturer, p.model_number, p.part_number]
    .filter(Boolean).join(' / ') || p.image_filename || 'Unknown Part';
}

// ─────────────────────────────────────────────
// Sub-components
// ─────────────────────────────────────────────

function ConfBar({ value }: { value: number }) {
  const cls = confClass(value);
  return (
    <div className="hw-conf-wrap">
      <div className="hw-conf-bar-bg">
        <div
          className={`hw-conf-bar-fill hw-conf-bar-fill--${cls}`}
          style={{ width: confPct(value) }}
        />
      </div>
      <span className={`hw-conf-val hw-conf-val--${cls}`}>{confPct(value)}</span>
    </div>
  );
}

function FieldRow({
  label,
  value,
  conf,
}: {
  label: string;
  value: React.ReactNode;
  conf?: number;
}) {
  const { t } = useTranslation();
  return (
    <div className="hw-field">
      <span className="hw-field-key">{label}</span>
      <span className={`hw-field-val${value == null ? ' hw-field-val--null' : ''}`}>
        {value ?? t('hwvision.not_identified', 'not identified')}
      </span>
      {conf !== undefined && <ConfBar value={conf} />}
    </div>
  );
}

function PartDetail({
  part,
  onConfirm,
  onDelete,
  onInject,
}: {
  part: HardwarePart;
  onConfirm: (status: string) => void;
  onDelete: () => void;
  onInject: () => void;
}) {
  const { t } = useTranslation();
  const cf = part.confidence_fields;
  const ratings = part.electrical_ratings ?? {};

  const hasRatings = Object.values(ratings).some(v => v != null && v !== '');
  const hasConnectors = part.connector_types.length > 0;
  const hasProtocols = part.protocol_clues.length > 0;

  return (
    <div>
      <div className="hw-result-header">
        <span className="hw-result-title">{partLabel(part)}</span>
        <span className={`hw-status-badge hw-status-badge--${part.status}`}>
          {part.status}
        </span>
      </div>

      <div className="hw-fields">
        <FieldRow label={t('hwvision.manufacturer', 'Manufacturer')} value={part.manufacturer} conf={cf.manufacturer} />
        <FieldRow label={t('hwvision.model', 'Model')} value={part.model_number} conf={cf.model_number} />
        <FieldRow label={t('hwvision.part_no', 'Part No.')} value={part.part_number} conf={cf.part_number} />
        <FieldRow label={t('hwvision.serial', 'Serial')} value={part.serial_number} conf={cf.serial_number} />
        <FieldRow label={t('hwvision.revision', 'Revision')} value={part.revision} />
        <FieldRow label={t('hwvision.form_factor', 'Form Factor')} value={part.form_factor} />
        <FieldRow label={t('hwvision.description', 'Description')} value={part.description} />

        {hasConnectors && (
          <div className="hw-field">
            <span className="hw-field-key">{t('hwvision.connectors', 'Connectors')}</span>
            <div className="hw-tag-list">
              {part.connector_types.map(c => (
                <span key={c} className="hw-tag">{c}</span>
              ))}
            </div>
          </div>
        )}

        {hasProtocols && (
          <div className="hw-field">
            <span className="hw-field-key">{t('hwvision.protocols', 'Protocols')}</span>
            <div className="hw-tag-list">
              {part.protocol_clues.map(p => (
                <span key={p} className="hw-tag hw-tag--protocol">{p}</span>
              ))}
            </div>
          </div>
        )}

        {hasRatings && (
          <div className="hw-field">
            <span className="hw-field-key">{t('hwvision.ratings', 'Ratings')}</span>
            <div className="hw-ratings-grid">
              {(['voltage', 'current', 'power', 'frequency'] as const).map(k => (
                ratings[k] ? (
                  <div key={k} className="hw-rating-card">
                    <div className="hw-rating-label">{k}</div>
                    <div className="hw-rating-val">{ratings[k]}</div>
                  </div>
                ) : null
              ))}
            </div>
          </div>
        )}

        <div className="hw-field">
          <span className="hw-field-key">{t('hwvision.confidence', 'Confidence')}</span>
          <ConfBar value={part.confidence_overall} />
        </div>

        <div className="hw-field">
          <span className="hw-field-key">{t('hwvision.vlm_used', 'VLM Used')}</span>
          <span className="hw-field-val">{part.vlm_model_used}</span>
        </div>

        <div className="hw-field">
          <span className="hw-field-key">{t('hwvision.image', 'Image')}</span>
          <span className="hw-field-val">{part.image_filename}</span>
        </div>
      </div>

      <div className="hw-result-actions">
        {part.status !== 'confirmed' && (
          <button className="hw-action-btn hw-action-btn--confirm" onClick={() => onConfirm('confirmed')}>
            {t('hwvision.confirm', '✓ Confirm')}
          </button>
        )}
        {part.status === 'confirmed' && (
          <button className="hw-action-btn hw-action-btn--confirm" onClick={() => onConfirm('identified')}>
            {t('hwvision.unconfirm', 'Unconfirm')}
          </button>
        )}
        <button
          className="hw-action-btn hw-action-btn--inject"
          onClick={onInject}
          disabled={part.injected_to_ide}
          title={part.injected_to_ide ? t('hwvision.already_injected', 'Already injected into IDE context') : t('hwvision.inject_title', 'Inject into IDE system prompt context')}
        >
          {part.injected_to_ide ? t('hwvision.injected', '✓ Injected') : t('hwvision.inject_to_ide', '⚙ Inject to IDE')}
        </button>
        <button className="hw-action-btn hw-action-btn--delete" onClick={onDelete}>
          {t('hwvision.delete', 'Delete')}
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Main Panel
// ─────────────────────────────────────────────

export default function HardwareVisionPanel() {
  const { t } = useTranslation();
  const [parts, setParts] = useState<HardwarePart[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [visionModels, setVisionModels] = useState<ModelRecord[]>([]);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [imagePath, setImagePath] = useState('');
  const [imageFilename, setImageFilename] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState('');
  const [injectMsg, setInjectMsg] = useState('');
  const [dropActive, setDropActive] = useState(false);

  const selectedPart = parts.find(p => p.id === selectedId) ?? null;

  const loadParts = useCallback(async () => {
    try {
      const list = await invoke<HardwarePart[]>('list_hardware_parts', { limit: 100 });
      setParts(list);
    } catch {}
  }, []);

  const loadModels = useCallback(async () => {
    try {
      const all = await invoke<ModelRecord[]>('list_models');
      // Hardware photo analysis stays local-only, but starts from the shared
      // vision selector so disabled/offline/deprecated rows cannot be picked.
      const vision = filterSelectableModels(all, { purpose: 'vision' }).filter(isVisionModel);
      setVisionModels(vision);
      if (vision.length > 0 && !selectedModelId) {
        setSelectedModelId(vision[0].id);
      }
    } catch {}
  }, [selectedModelId]);

  useEffect(() => {
    loadParts();
    loadModels();
  }, []);

  const pickFile = async () => {
    const path = await dialogOpen({
      title: 'Select Hardware Photo',
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'bmp', 'webp', 'tiff'] }],
      multiple: false,
    });
    if (path && typeof path === 'string') {
      setImagePath(path);
      setImageFilename(path.split(/[\\/]/).pop() ?? path);
      setError('');
    }
  };

  const analyze = async () => {
    if (!imagePath) { setError(t('hwvision.err_no_image', 'Select an image first.')); return; }
    if (!selectedModelId) { setError(t('hwvision.err_no_model', 'Select a vision model first.')); return; }
    setAnalyzing(true);
    setError('');
    setInjectMsg('');
    try {
      const part = await invoke<HardwarePart>('analyze_hardware_photo', {
        imagePath,
        vlmModelId: selectedModelId,
      });
      await loadParts();
      setSelectedId(part.id);
    } catch (e: unknown) {
      setError(String(e));
    }
    setAnalyzing(false);
  };

  const handleConfirm = async (status: string) => {
    if (!selectedId) return;
    try {
      const updated = await invoke<HardwarePart>('confirm_hardware_part', { id: selectedId, status });
      setParts(prev => prev.map(p => p.id === updated.id ? updated : p));
    } catch (e: unknown) {
      setError(String(e));
    }
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    try {
      await invoke('delete_hardware_part', { id: selectedId });
      setSelectedId(null);
      await loadParts();
    } catch (e: unknown) {
      setError(String(e));
    }
  };

  const handleInject = async () => {
    if (!selectedId) return;
    setInjectMsg('');
    try {
      const ctxId = await invoke<string>('inject_part_into_ide_context', { partId: selectedId });
      setInjectMsg(`Injected — context ID: ${ctxId.slice(0, 8)}…`);
      await loadParts();
    } catch (e: unknown) {
      setError(String(e));
    }
  };

  return (
    <div className="hw-panel">
      {/* Header */}
      <div className="hw-header">
        <div>
          <h3 className="hw-title">{t('hwvision.title', 'Hardware Vision')}</h3>
          <p className="hw-desc">
            {t('hwvision.desc', 'Drop a hardware photo — local VLM extracts manufacturer, model, part number, connector types, and protocol clues. Entry point for the Legacy Recovery pipeline.')}
          </p>
        </div>
      </div>

      {/* Upload row */}
      <div className="hw-upload-row">
        <div
          className={`hw-dropzone${dropActive ? ' hw-dropzone--active' : ''}`}
          onClick={pickFile}
          onDragOver={e => { e.preventDefault(); setDropActive(true); }}
          onDragLeave={() => setDropActive(false)}
          onDrop={e => {
            e.preventDefault();
            setDropActive(false);
            const file = e.dataTransfer.files[0];
            if (file) {
              // Tauri exposes a .path() on DragEvent files in webview
              const anyFile = file as unknown as { path?: string };
              if (anyFile.path) {
                setImagePath(anyFile.path);
                setImageFilename(file.name);
                setError('');
              }
            }
          }}
        >
          <span className="hw-dropzone-icon">📷</span>
          {imageFilename
            ? <span className="hw-dropzone-name">{imageFilename}</span>
            : t('hwvision.dropzone_hint', 'Click to select photo, or drag & drop')}
        </div>

        <select
          className="hw-model-select"
          value={selectedModelId}
          onChange={e => setSelectedModelId(e.target.value)}
        >
          {visionModels.length === 0 && (
            <option value="">{t('hwvision.no_vision_models', 'No vision models found')}</option>
          )}
          {visionModels.map(m => (
            <option key={m.id} value={m.id}>{m.display_name}</option>
          ))}
        </select>

        {analyzing ? (
          <div className="hw-analyzing-indicator">
            <span className="hw-spinner" />
            {t('hwvision.analyzing', 'Analyzing…')}
          </div>
        ) : (
          <button
            className="hw-analyze-btn"
            onClick={analyze}
            disabled={!imagePath || !selectedModelId}
          >
            {t('hwvision.analyze_btn', '🔍 Analyze')}
          </button>
        )}
      </div>

      {/* Error / inject message */}
      {error && (
        <div style={{ padding: '8px 24px', fontSize: 12, color: '#ef4444', flexShrink: 0 }}>
          {error}
        </div>
      )}
      {injectMsg && (
        <div style={{ padding: '8px 24px', fontSize: 12, color: '#818cf8', flexShrink: 0 }}>
          ✓ {injectMsg}
        </div>
      )}

      {/* Body */}
      <div className="hw-body">
        {/* Result detail */}
        <div className="hw-result">
          {selectedPart ? (
            <PartDetail
              part={selectedPart}
              onConfirm={handleConfirm}
              onDelete={handleDelete}
              onInject={handleInject}
            />
          ) : (
            <div className="hw-result-empty">
              {parts.length === 0
                ? t('hwvision.empty_no_parts', 'No hardware identified yet. Select a photo and click Analyze.')
                : t('hwvision.empty_select_part', 'Select a part from the history to view details.')}
            </div>
          )}
        </div>

        {/* History sidebar */}
        <div className="hw-history">
          <div className="hw-history-header">{t('hwvision.history', 'History')} ({parts.length})</div>
          {parts.length === 0 ? (
            <div className="hw-history-empty">{t('hwvision.no_parts_yet', 'No parts yet')}</div>
          ) : (
            parts.map(p => {
              const cls = confClass(p.confidence_overall);
              return (
                <button
                  key={p.id}
                  className={`hw-history-item${selectedId === p.id ? ' hw-history-item--active' : ''}`}
                  onClick={() => setSelectedId(p.id)}
                >
                  <div className="hw-history-name">{partLabel(p)}</div>
                  <div className="hw-history-meta">
                    <span className="hw-history-time">
                      {p.created_at.slice(0, 16).replace('T', ' ')}
                    </span>
                    <span className={`hw-history-conf hw-history-conf--${cls}`}>
                      {confPct(p.confidence_overall)}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
