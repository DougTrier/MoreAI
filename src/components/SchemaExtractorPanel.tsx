// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * SchemaExtractorPanel.tsx — Phase 39 Technical Schema Extractor
 * ==============================================================
 * Converts PDF datasheets, scanned manuals, and plain-text specs into
 * machine-readable HardwareSchema records via an Ollama LLM.
 *
 * Phase 38 identifies WHAT the part is; Phase 39 tells you HOW to talk to it.
 * Schemas feed Phase 40 (protocol adapter synthesis) and Phase 34 (adversarial
 * driver verification against extracted timing constraints).
 *
 * -- TAURI COMMANDS USED --
 *   extract_hardware_schema(doc_path, llm_model_id, part_id?) → HardwareSchema
 *   list_hardware_schemas(part_id_filter?, limit?)             → HardwareSchema[]
 *   confirm_hardware_schema(id, status)                        → HardwareSchema
 *   delete_hardware_schema(id)                                 → void
 *   link_schema_to_part(schema_id, part_id)                    → void
 *   list_models()                                              → ModelEntry[]
 *   list_hardware_parts(limit?)                                → HardwarePart[]
 */

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import type { ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import './SchemaExtractorPanel.css';
import { useTranslation } from '../i18n';

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

interface RegisterEntry {
  address: string;
  name: string;
  width: number;
  access: string;
  reset_value: string;
  description: string;
}

interface PinEntry {
  number: string;
  name: string;
  direction: string;
  description: string;
}

interface ProtocolEntry {
  type: string;
  baud_rate: string | null;
  framing: string | null;
  timing_ns: string | null;
  notes: string;
}

interface TimingEntry {
  name: string;
  setup_ns: number | null;
  hold_ns: number | null;
  propagation_ns: number | null;
  notes: string;
}

interface ErrataEntry {
  title: string;
  description: string;
  workaround: string | null;
}

interface ElectricalSpec {
  vcc_min_v?: number | null;
  vcc_max_v?: number | null;
  vcc_typ_v?: number | null;
  icc_ma?: number | null;
  logic_high_v?: number | null;
  logic_low_v?: number | null;
  max_current_ma?: number | null;
}

interface HardwareSchema {
  id: string;
  part_id: string | null;
  document_source: string;
  document_hash: string;
  document_type: string;
  register_map: RegisterEntry[];
  pinout: PinEntry[];
  protocols: ProtocolEntry[];
  electrical_spec: ElectricalSpec;
  timing_constraints: TimingEntry[];
  known_erratas: ErrataEntry[];
  confidence_score: number;
  llm_model_used: string;
  extraction_notes: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

interface HardwarePart {
  id: string;
  manufacturer: string | null;
  model_number: string | null;
  part_number: string | null;
  image_filename: string;
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

function confClass(c: number) { return c >= 0.7 ? 'high' : c >= 0.4 ? 'mid' : 'low'; }
function confPct(c: number)   { return `${Math.round(c * 100)}%`; }

function partLabel(p: HardwarePart): string {
  return [p.manufacturer, p.model_number, p.part_number].filter(Boolean).join(' / ')
    || p.image_filename || p.id.slice(0, 8);
}

function safeArr<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  return [];
}

// ─────────────────────────────────────────────
// Section Component
// ─────────────────────────────────────────────

function Section({
  title,
  count,
  defaultOpen = false,
  children,
}: {
  title: string;
  count: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (count === 0) return null;
  return (
    <div className="schema-section">
      <button className="schema-section-header" onClick={() => setOpen(o => !o)}>
        <span className="schema-section-title">{title}</span>
        <span className="schema-section-count">{count} item{count !== 1 ? 's' : ''}</span>
        <span className={`schema-section-chevron${open ? ' schema-section-chevron--open' : ''}`}>▶</span>
      </button>
      {open && <div className="schema-section-body">{children}</div>}
    </div>
  );
}

// ─────────────────────────────────────────────
// Schema Detail
// ─────────────────────────────────────────────

function SchemaDetail({
  schema,
  onConfirm,
  onDelete,
}: {
  schema: HardwareSchema;
  onConfirm: (status: string) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const registers = safeArr<RegisterEntry>(schema.register_map);
  const pins = safeArr<PinEntry>(schema.pinout);
  const protocols = safeArr<ProtocolEntry>(schema.protocols);
  const timing = safeArr<TimingEntry>(schema.timing_constraints);
  const erratas = safeArr<ErrataEntry>(schema.known_erratas);
  const elec = (schema.electrical_spec ?? {}) as ElectricalSpec;

  const elecEntries = Object.entries(elec).filter(([, v]) => v != null);
  const cc = confClass(schema.confidence_score);

  return (
    <div>
      <div className="schema-detail-header">
        <span className="schema-detail-title">{schema.document_source}</span>
        <span className={`schema-badge schema-badge--${schema.status}`}>{schema.status}</span>
      </div>

      <div className="schema-conf-row">
        <span className="schema-conf-label">{t('schemaex.confidence', 'Confidence')}</span>
        <div className="schema-conf-bg">
          <div className={`schema-conf-fill schema-conf-fill--${cc}`}
               style={{ width: confPct(schema.confidence_score) }} />
        </div>
        <span className={`schema-conf-pct schema-conf-pct--${cc}`}>{confPct(schema.confidence_score)}</span>
      </div>

      {schema.extraction_notes && (
        <div className="schema-notes">{schema.extraction_notes}</div>
      )}

      <div className="schema-sections">
        {/* Register Map */}
        <Section title={t('schemaex.register_map', 'Register Map')} count={registers.length} defaultOpen={registers.length > 0}>
          <table className="schema-table">
            <thead>
              <tr>
                <th>{t('schemaex.col_address', 'Address')}</th>
                <th>{t('schemaex.col_name', 'Name')}</th>
                <th>{t('schemaex.col_width', 'Width')}</th>
                <th>{t('schemaex.col_access', 'Access')}</th>
                <th>{t('schemaex.col_reset', 'Reset')}</th>
                <th>{t('schemaex.col_description', 'Description')}</th>
              </tr>
            </thead>
            <tbody>
              {registers.map((r, i) => (
                <tr key={i}>
                  <td>{r.address}</td>
                  <td>{r.name}</td>
                  <td>{r.width}</td>
                  <td>{r.access}</td>
                  <td>{r.reset_value}</td>
                  <td>{r.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        {/* Pinout */}
        <Section title={t('schemaex.pinout', 'Pinout')} count={pins.length}>
          <table className="schema-table">
            <thead>
              <tr><th>#</th><th>{t('schemaex.col_signal', 'Signal')}</th><th>{t('schemaex.col_direction', 'Direction')}</th><th>{t('schemaex.col_description', 'Description')}</th></tr>
            </thead>
            <tbody>
              {pins.map((p, i) => (
                <tr key={i}>
                  <td>{p.number}</td>
                  <td>{p.name}</td>
                  <td>{p.direction}</td>
                  <td>{p.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        {/* Communication Protocols */}
        <Section title={t('schemaex.comm_protocols', 'Communication Protocols')} count={protocols.length} defaultOpen={protocols.length > 0}>
          <table className="schema-table">
            <thead>
              <tr><th>{t('schemaex.col_type', 'Type')}</th><th>{t('schemaex.col_baud_rate', 'Baud Rate')}</th><th>{t('schemaex.col_framing', 'Framing')}</th><th>{t('schemaex.col_timing', 'Timing')}</th><th>{t('schemaex.col_notes', 'Notes')}</th></tr>
            </thead>
            <tbody>
              {protocols.map((p, i) => (
                <tr key={i}>
                  <td>{p.type}</td>
                  <td>{p.baud_rate ?? '—'}</td>
                  <td>{p.framing ?? '—'}</td>
                  <td>{p.timing_ns ?? '—'}</td>
                  <td>{p.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        {/* Electrical Spec */}
        {elecEntries.length > 0 && (
          <div className="schema-section">
            <div style={{ padding: '9px 14px', background: 'rgba(255,255,255,0.03)',
                          fontSize: 12, fontWeight: 700, color: 'var(--color-text, #e0e0f0)' }}>
              {t('schemaex.electrical_specs', 'Electrical Specifications')}
            </div>
            <div className="schema-section-body">
              <div className="schema-elec-grid">
                {elecEntries.map(([k, v]) => (
                  <div key={k} className="schema-elec-card">
                    <div className="schema-elec-label">{k.replace(/_/g, ' ')}</div>
                    <div className="schema-elec-val">{String(v)}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Timing Constraints */}
        <Section title={t('schemaex.timing_constraints', 'Timing Constraints')} count={timing.length}>
          <table className="schema-table">
            <thead>
              <tr><th>{t('schemaex.col_name', 'Name')}</th><th>{t('schemaex.col_setup_ns', 'Setup (ns)')}</th><th>{t('schemaex.col_hold_ns', 'Hold (ns)')}</th><th>{t('schemaex.col_prop_ns', 'Propagation (ns)')}</th><th>{t('schemaex.col_notes', 'Notes')}</th></tr>
            </thead>
            <tbody>
              {timing.map((t, i) => (
                <tr key={i}>
                  <td>{t.name}</td>
                  <td>{t.setup_ns ?? '—'}</td>
                  <td>{t.hold_ns ?? '—'}</td>
                  <td>{t.propagation_ns ?? '—'}</td>
                  <td>{t.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        {/* Known Erratas */}
        <Section title={t('schemaex.known_erratas', 'Known Erratas')} count={erratas.length}>
          {erratas.map((e, i) => (
            <div key={i} className="schema-errata-item">
              <div className="schema-errata-title">{e.title}</div>
              <div className="schema-errata-desc">{e.description}</div>
              {e.workaround && (
                <div className="schema-errata-fix">{t('schemaex.fix_prefix', 'Fix')}: {e.workaround}</div>
              )}
            </div>
          ))}
        </Section>
      </div>

      <div style={{ fontSize: 11, color: 'var(--color-text-secondary, #666)', marginBottom: 12 }}>
        <span>{t('schemaex.extracted_by', 'Extracted by')} {schema.llm_model_used}</span>
        <span style={{ marginLeft: 12, fontFamily: 'monospace' }}>
          {schema.document_hash.slice(0, 10)}…
        </span>
      </div>

      <div className="schema-actions">
        {schema.status !== 'confirmed' ? (
          <button className="schema-action-btn schema-action-btn--confirm"
                  onClick={() => onConfirm('confirmed')}>
            ✓ {t('schemaex.confirm_schema', 'Confirm Schema')}
          </button>
        ) : (
          <button className="schema-action-btn schema-action-btn--confirm"
                  onClick={() => onConfirm('extracted')}>
            {t('schemaex.unconfirm', 'Unconfirm')}
          </button>
        )}
        <button className="schema-action-btn schema-action-btn--delete" onClick={onDelete}>
          {t('schemaex.delete', 'Delete')}
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Main Panel
// ─────────────────────────────────────────────

export default function SchemaExtractorPanel() {
  const { t } = useTranslation();
  const [schemas, setSchemas] = useState<HardwareSchema[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [models, setModels] = useState<ModelRecord[]>([]);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [parts, setParts] = useState<HardwarePart[]>([]);
  const [linkedPartId, setLinkedPartId] = useState('');
  const [docPath, setDocPath] = useState('');
  const [docFilename, setDocFilename] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState('');
  const [dropActive, setDropActive] = useState(false);

  const selectedSchema = schemas.find(s => s.id === selectedId) ?? null;

  const loadAll = useCallback(async () => {
    try {
      const list = await invoke<HardwareSchema[]>('list_hardware_schemas', { limit: 100 });
      setSchemas(list);
    } catch {}
  }, []);

  useEffect(() => {
    loadAll();

    invoke<ModelRecord[]>('list_models').then(all => {
      // Schema extraction is a text LLM job. The shared selector excludes
      // disabled/offline/wrong-purpose rows before this picker chooses a default.
      const selectable = filterSelectableModels(all, { purpose: 'chat' });
      setModels(selectable);
      if (selectable.length > 0) setSelectedModelId(selectable[0].id);
    }).catch(() => {});

    invoke<HardwarePart[]>('list_hardware_parts', { limit: 50 }).then(ps => {
      setParts(ps);
    }).catch(() => {});
  }, [loadAll]);

  const pickFile = async () => {
    const path = await dialogOpen({
      title: 'Select Technical Document',
      filters: [
        { name: 'Documents', extensions: ['pdf', 'txt', 'md', 'rst', 'html', 'htm'] },
      ],
      multiple: false,
    });
    if (path && typeof path === 'string') {
      setDocPath(path);
      setDocFilename(path.split(/[\\/]/).pop() ?? path);
      setError('');
    }
  };

  const extract = async () => {
    if (!docPath) { setError('Select a document first.'); return; }
    if (!selectedModelId) { setError('Select a model first.'); return; }
    setExtracting(true);
    setError('');
    try {
      const schema = await invoke<HardwareSchema>('extract_hardware_schema', {
        docPath,
        llmModelId: selectedModelId,
        partId: linkedPartId || null,
      });
      await loadAll();
      setSelectedId(schema.id);
    } catch (e: unknown) {
      setError(String(e));
    }
    setExtracting(false);
  };

  const handleConfirm = async (status: string) => {
    if (!selectedId) return;
    try {
      const updated = await invoke<HardwareSchema>('confirm_hardware_schema', {
        id: selectedId, status,
      });
      setSchemas(prev => prev.map(s => s.id === updated.id ? updated : s));
    } catch (e: unknown) {
      setError(String(e));
    }
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    try {
      await invoke('delete_hardware_schema', { id: selectedId });
      setSelectedId(null);
      await loadAll();
    } catch (e: unknown) {
      setError(String(e));
    }
  };

  return (
    <div className="schema-panel">
      {/* Header */}
      <div className="schema-header">
        <div>
          <h3 className="schema-title">{t('schemaex.title', 'Technical Schema Extractor')}</h3>
          <p className="schema-desc">
            {t('schemaex.desc', 'Drop a PDF datasheet or manual — LLM extracts register maps, pinouts, protocol specs, timing constraints, and erratas into a machine-readable schema.')}
          </p>
        </div>
      </div>

      {/* Upload row */}
      <div className="schema-upload-row">
        <div
          className={`schema-dropzone${dropActive ? ' schema-dropzone--active' : ''}`}
          onClick={pickFile}
          onDragOver={e => { e.preventDefault(); setDropActive(true); }}
          onDragLeave={() => setDropActive(false)}
          onDrop={e => {
            e.preventDefault();
            setDropActive(false);
            const file = e.dataTransfer.files[0];
            if (file) {
              const anyFile = file as unknown as { path?: string };
              if (anyFile.path) {
                setDocPath(anyFile.path);
                setDocFilename(file.name);
                setError('');
              }
            }
          }}
        >
          <span className="schema-dropzone-icon">📄</span>
          {docFilename
            ? <span className="schema-dropzone-name">{docFilename}</span>
            : t('schemaex.dropzone_prompt', 'Click to select PDF/TXT/HTML, or drag & drop')}
        </div>

        <div className="schema-controls">
          <select
            className="schema-model-select"
            value={selectedModelId}
            onChange={e => setSelectedModelId(e.target.value)}
          >
            {models.length === 0 && <option value="">{t('schemaex.no_models', 'No models found')}</option>}
            {models.map(m => <option key={m.id} value={m.id}>{m.display_name}</option>)}
          </select>

          <select
            className="schema-part-select"
            value={linkedPartId}
            onChange={e => setLinkedPartId(e.target.value)}
          >
            <option value="">{t('schemaex.link_part_placeholder', 'Link to hardware part (optional)')}</option>
            {parts.map(p => (
              <option key={p.id} value={p.id}>{partLabel(p)}</option>
            ))}
          </select>
        </div>

        {extracting ? (
          <div className="schema-status-line schema-status-line--info">
            <span className="schema-spinner" /> {t('schemaex.extracting', 'Extracting schema…')}
          </div>
        ) : (
          <button
            className="schema-extract-btn"
            onClick={extract}
            disabled={!docPath || !selectedModelId}
          >
            ⚡ {t('schemaex.extract_btn', 'Extract')}
          </button>
        )}
      </div>

      {/* Error line */}
      {error && (
        <div className="schema-status-line schema-status-line--error" style={{ whiteSpace: 'pre-wrap' }}>
          {error}
        </div>
      )}

      {/* Body */}
      <div className="schema-body">
        {/* Detail pane */}
        <div className="schema-detail">
          {selectedSchema ? (
            <SchemaDetail
              schema={selectedSchema}
              onConfirm={handleConfirm}
              onDelete={handleDelete}
            />
          ) : (
            <div className="schema-detail-empty">
              {schemas.length === 0
                ? t('schemaex.no_schemas_prompt', 'No schemas extracted yet. Select a PDF datasheet and click Extract.')
                : t('schemaex.select_schema_prompt', 'Select a schema from the history panel to view details.')}
            </div>
          )}
        </div>

        {/* History sidebar */}
        <div className="schema-history">
          <div className="schema-history-header">{t('schemaex.schemas_header', 'Schemas')} ({schemas.length})</div>
          {schemas.length === 0 ? (
            <div className="schema-history-empty">{t('schemaex.no_schemas_yet', 'No schemas yet')}</div>
          ) : (
            schemas.map(s => {
              const cc = confClass(s.confidence_score);
              return (
                <button
                  key={s.id}
                  className={`schema-history-item${selectedId === s.id ? ' schema-history-item--active' : ''}`}
                  onClick={() => setSelectedId(s.id)}
                >
                  <div className="schema-history-name">{s.document_source}</div>
                  <div className="schema-history-meta">
                    <span className="schema-history-time">
                      {s.created_at.slice(0, 16).replace('T', ' ')}
                    </span>
                    <span className={`schema-history-conf schema-history-conf--${cc}`}>
                      {confPct(s.confidence_score)}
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
