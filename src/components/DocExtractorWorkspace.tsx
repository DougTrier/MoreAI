// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * DocExtractorWorkspace.tsx — Document-to-Excel extraction pipeline
 * ===================================================================
 * 6-step wizard: folder selection → Excel template → field mapping
 * → extraction run → review grid → export.
 */

import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import './DocExtractorWorkspace.css';
import { useTranslation } from '../i18n';

// ── Types ──────────────────────────────────────────────────────────────────

interface SchemaField {
  name: string;
  type: string;
  required: boolean;
  extraction_hint: string;
  col_index: number;
  sample_values: string[];
}

interface FileManifestEntry {
  file_path: string;
  file_name: string;
  extension: string;
  size_bytes: number;
  sha256: string;
}

interface ExtractionResult {
  id: string;
  file_id: string;
  file_name: string;
  field_name: string;
  extracted_value: string | null;
  confidence: number;
  evidence_text: string | null;
  evidence_page: number | null;
  extraction_tier: string;
  review_status: string;
  user_value: string | null;
}

interface ExtractionJob {
  id: string;
  folder_path: string;
  excel_path: string;
  status: string;
  file_count: number;
  done_count: number;
  error_count: number;
  created_at: string;
}

type Step = 'folder' | 'template' | 'mapping' | 'run' | 'review' | 'export';

const STEPS: { id: Step; label: string }[] = [
  { id: 'folder',   label: 'Folder' },
  { id: 'template', label: 'Template' },
  { id: 'mapping',  label: 'Field Map' },
  { id: 'run',      label: 'Extract' },
  { id: 'review',   label: 'Review' },
  { id: 'export',   label: 'Export' },
];

// ── Helpers ────────────────────────────────────────────────────────────────

function confClass(conf: number): string {
  if (conf >= 0.95) return 'de-cell--green';
  if (conf >= 0.80) return 'de-cell--yellow';
  return 'de-cell--red';
}

function confBadgeClass(conf: number): string {
  if (conf >= 0.95) return 'de-conf--green';
  if (conf >= 0.80) return 'de-conf--yellow';
  return 'de-conf--red';
}

function formatPercent(n: number) { return `${Math.round(n * 100)}%`; }

function extCounts(files: FileManifestEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of files) {
    const ext = f.extension || 'other';
    counts[ext] = (counts[ext] ?? 0) + 1;
  }
  return counts;
}

// ── Component ──────────────────────────────────────────────────────────────

export default function DocExtractorWorkspace() {
  const { t } = useTranslation();
  const [step, setStep]           = useState<Step>('folder');
  const [folderPath, setFolderPath]   = useState('');
  const [includeSubfolders, setIncludeSubfolders] = useState(true);
  const [files, setFiles]         = useState<FileManifestEntry[]>([]);
  const [scanning, setScanning]   = useState(false);

  const [excelPath, setExcelPath] = useState('');
  const [mode, setMode]           = useState<'table' | 'form'>('table');
  const [schema, setSchema]       = useState<SchemaField[]>([]);
  const [loadingSchema, setLoadingSchema] = useState(false);

  const [confThreshold, setConfThreshold] = useState(0.85);
  const [modelApiKey, setModelApiKey]     = useState('');
  const [modelId, setModelId]             = useState('claude-opus-4-7');

  const [jobId, setJobId]         = useState<string | null>(null);
  const [running, setRunning]     = useState(false);
  const [progress, setProgress]   = useState<{ current: number; total: number; file: string }>({ current: 0, total: 0, file: '' });
  const [progressMsg, setProgressMsg] = useState('');

  const [results, setResults]     = useState<ExtractionResult[]>([]);
  const [selectedCell, setSelectedCell] = useState<ExtractionResult | null>(null);
  const [editValue, setEditValue] = useState('');
  const [filter, setFilter]       = useState<'all' | 'flagged' | 'missing'>('all');

  const [exporting, setExporting]   = useState(false);
  const [exportPath, setExportPath] = useState('');
  const [includeAudit, setIncludeAudit] = useState(true);

  const [history, setHistory]     = useState<ExtractionJob[]>([]);
  const [, setHistoryLoading] = useState(false);

  const unlistenRef = useRef<UnlistenFn[]>([]);

  // Load history on mount
  useEffect(() => {
    loadHistory();
    return () => { unlistenRef.current.forEach(f => f()); };
  }, []);

  async function loadHistory() {
    setHistoryLoading(true);
    try {
      const jobs = await invoke<ExtractionJob[]>('list_extraction_jobs');
      setHistory(jobs);
    } catch { /* ignore */ } finally {
      setHistoryLoading(false);
    }
  }

  // ── Step 1: Folder ────────────────────────────────────────────────────────

  async function chooseFolder() {
    const result = await open({ directory: true, multiple: false });
    if (!result) return;
    const path = typeof result === 'string' ? result : result[0];
    if (!path) return;
    setFolderPath(path);
    setFiles([]);
  }

  async function scanFolder() {
    if (!folderPath) return;
    setScanning(true);
    try {
      const manifest = await invoke<FileManifestEntry[]>('scan_doc_folder', {
        folderPath, includeSubfolders,
      });
      setFiles(manifest);
    } catch (e) {
      alert(`Scan failed: ${e}`);
    } finally {
      setScanning(false);
    }
  }

  // ── Step 2: Template ──────────────────────────────────────────────────────

  async function chooseExcel() {
    const result = await open({
      multiple: false,
      filters: [{ name: 'Excel', extensions: ['xlsx', 'xls'] }],
    });
    if (!result) return;
    const path = typeof result === 'string' ? result : result[0];
    if (!path) return;
    setExcelPath(path);
    setSchema([]);
    readSchema(path);
  }

  async function readSchema(path: string) {
    setLoadingSchema(true);
    try {
      const resp = await invoke<{ fields: SchemaField[] }>('read_excel_schema', { excelPath: path });
      setSchema(resp.fields ?? []);
    } catch (e) {
      alert(`Schema read failed: ${e}`);
    } finally {
      setLoadingSchema(false);
    }
  }

  // ── Step 3/4: Run ─────────────────────────────────────────────────────────

  async function startExtraction() {
    if (!folderPath || !excelPath || schema.length === 0) return;
    setRunning(true);
    setProgress({ current: 0, total: files.length, file: '' });
    setProgressMsg('');
    setResults([]);

    const schemaJson = JSON.stringify(schema);
    const fieldInstructions = JSON.stringify({});

    try {
      const jid = await invoke<string>('create_extraction_job', {
        folderPath, excelPath, schemaJson, fieldInstructions,
      });
      setJobId(jid);

      // Subscribe to progress events
      const unProg = await listen<{ job_id: string; current?: number; total?: number; file?: string; msg?: string; status?: string }>(
        'doc-extract-progress',
        (e) => {
          const p = e.payload;
          if (p.msg) setProgressMsg(p.msg);
          if (p.current !== undefined && p.total !== undefined) {
            setProgress({ current: p.current, total: p.total, file: p.file ?? '' });
          }
          if (p.status === 'done' || p.status === 'error') {
            setRunning(false);
            loadResults(jid);
            loadHistory();
          }
        }
      );

      const unDone = await listen<{ job_id: string }>('doc-extract-file-done', () => {
        // results stream in; full load on completion
      });

      unlistenRef.current.push(unProg, unDone);

      await invoke('run_extraction_job', {
        jobId: jid,
        modelApiKey,
        modelId,
      });

    } catch (e) {
      setRunning(false);
      alert(`Extraction failed: ${e}`);
    }
  }

  async function loadResults(jid: string) {
    try {
      const res = await invoke<ExtractionResult[]>('get_extraction_results', { jobId: jid });
      setResults(res);
      setStep('review');
    } catch { /* ignore */ }
  }

  // ── Step 5: Review ────────────────────────────────────────────────────────

  function selectCell(r: ExtractionResult) {
    setSelectedCell(r);
    setEditValue(r.user_value ?? r.extracted_value ?? '');
  }

  async function saveEdit() {
    if (!selectedCell) return;
    const newVal = editValue;
    const status = 'edited';
    try {
      await invoke('update_extraction_result', {
        resultId: selectedCell.id,
        userValue: newVal,
        reviewStatus: status,
      });
      // Save correction feedback
      await invoke('save_correction_feedback', {
        fieldName:      selectedCell.field_name,
        documentType:   'unknown',
        originalValue:  selectedCell.extracted_value ?? '',
        correctedValue: newVal,
      });
      setResults(prev => prev.map(r =>
        r.id === selectedCell.id ? { ...r, user_value: newVal, review_status: status } : r
      ));
      setSelectedCell(prev => prev ? { ...prev, user_value: newVal, review_status: status } : null);
    } catch (e) {
      alert(`Save failed: ${e}`);
    }
  }

  async function approveAll() {
    const greens = results.filter(r => r.confidence >= 0.95 && r.review_status === 'auto');
    for (const r of greens) {
      try {
        await invoke('update_extraction_result', {
          resultId: r.id, userValue: r.extracted_value ?? '', reviewStatus: 'approved',
        });
      } catch (e) {
        console.error('update_extraction_result failed:', e);
      }
    }
    setResults(prev => prev.map(r =>
      r.confidence >= 0.95 && r.review_status === 'auto'
        ? { ...r, review_status: 'approved' }
        : r
    ));
  }

  // ── Step 6: Export ────────────────────────────────────────────────────────

  async function exportExcel() {
    if (!jobId) return;
    const defaultName = `extraction_${new Date().toISOString().slice(0, 10)}.xlsx`;
    const outPath = await save({
      defaultPath: defaultName,
      filters: [{ name: 'Excel', extensions: ['xlsx'] }],
    });
    if (!outPath) return;
    setExporting(true);
    try {
      const result = await invoke<string>('export_doc_excel', {
        jobId,
        outputPath: outPath,
        mode,
        includeAuditSheet: includeAudit,
      });
      setExportPath(result);
    } catch (e) {
      alert(`Export failed: ${e}`);
    } finally {
      setExporting(false);
    }
  }

  // ── Grid data ─────────────────────────────────────────────────────────────

  const uniqueFiles   = [...new Set(results.map(r => r.file_name))];
  const uniqueFields  = schema.length > 0
    ? schema.map(f => f.name)
    : [...new Set(results.map(r => r.field_name))];

  const resultMap: Record<string, Record<string, ExtractionResult>> = {};
  for (const r of results) {
    if (!resultMap[r.file_name]) resultMap[r.file_name] = {};
    resultMap[r.file_name][r.field_name] = r;
  }

  const filteredFiles = uniqueFiles.filter(fname => {
    if (filter === 'all') return true;
    const fileResults = Object.values(resultMap[fname] ?? {});
    if (filter === 'flagged') return fileResults.some(r => r.confidence < 0.95);
    if (filter === 'missing') return fileResults.some(r => !r.extracted_value && !r.user_value);
    return true;
  });

  const greenCount  = results.filter(r => r.confidence >= 0.95).length;
  const yellowCount = results.filter(r => r.confidence >= 0.80 && r.confidence < 0.95).length;
  const redCount    = results.filter(r => r.confidence < 0.80).length;
  const missingCount = results.filter(r => !r.extracted_value && !r.user_value).length;

  // ── Render ────────────────────────────────────────────────────────────────

  const stepsDone: Partial<Record<Step, boolean>> = {
    folder:   !!folderPath && files.length > 0,
    template: !!excelPath && schema.length > 0,
    mapping:  !!excelPath && schema.length > 0,
    run:      !!jobId,
    review:   results.length > 0,
  };

  return (
    <div className="doc-extractor">
      {/* Header */}
      <div className="doc-extractor__header">
        <span className="doc-extractor__title">{t('docex.title', 'Doc Extractor')}</span>
        <span className="doc-extractor__subtitle">{t('docex.subtitle', 'Document Folder → Structured Excel')}</span>
      </div>

      {/* Step tabs */}
      <div className="de-steps">
        {STEPS.map(s => (
          <div
            key={s.id}
            className={`de-step ${step === s.id ? 'de-step--active' : ''} ${stepsDone[s.id] ? 'de-step--done' : ''}`}
            onClick={() => setStep(s.id)}
          >
            <span className="de-step__num">{STEPS.indexOf(s) + 1}</span>
            {t(`docex.step.${s.id}`, s.label)}
          </div>
        ))}
      </div>

      {/* Body */}
      <div className="doc-extractor__body">

        {/* ── Step 1: Folder ── */}
        {step === 'folder' && (
          <div className="doc-extractor__sidebar" style={{ width: '100%', maxWidth: '100%' }}>
            <div className="de-section">
              <div className="de-section__label">{t('docex.documentFolder', 'Document Folder')}</div>
              {folderPath
                ? <div className="de-section__value">{folderPath}</div>
                : <div className="de-section__empty">{t('docex.noFolderSelected', 'No folder selected')}</div>
              }
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="de-btn" onClick={chooseFolder}>{t('docex.chooseFolder', 'Choose Folder…')}</button>
                {folderPath && (
                  <button className="de-btn de-btn--primary" onClick={scanFolder} disabled={scanning}>
                    {scanning ? t('docex.scanning', 'Scanning…') : t('docex.scanFiles', 'Scan Files')}
                  </button>
                )}
              </div>
              <label className="de-toggle-row">
                <input type="checkbox" checked={includeSubfolders}
                  onChange={e => setIncludeSubfolders(e.target.checked)} />
                {t('docex.includeSubfolders', 'Include subfolders')}
              </label>
            </div>

            {files.length > 0 && (
              <div className="de-section">
                <div className="de-section__label">{t('docex.foundFiles', `Found ${files.length} files`)}</div>
                <div className="de-manifest">
                  {Object.entries(extCounts(files)).map(([ext, n]) => (
                    <span key={ext} className="de-manifest__badge">{n} {ext}</span>
                  ))}
                </div>
                <button className="de-btn de-btn--primary" onClick={() => setStep('template')}>
                  {t('docex.nextTemplate', 'Next: Excel Template →')}
                </button>
              </div>
            )}

            {/* History */}
            {history.length > 0 && (
              <div className="de-section">
                <div className="de-section__label">{t('docex.recentJobs', 'Recent Jobs')}</div>
                <div className="de-history">
                  {history.slice(0, 6).map(job => (
                    <div key={job.id} className="de-history__item"
                      onClick={async () => { setJobId(job.id); await loadResults(job.id); setStep('review'); }}>
                      <div className={`de-status-dot de-status-dot--${job.status}`} />
                      <div className="de-history__info">
                        <div className="de-history__path">{job.folder_path.split(/[\\/]/).pop()}</div>
                        <div className="de-history__meta">
                          {job.done_count}/{job.file_count} files · {job.status} · {job.created_at.slice(0, 10)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Step 2: Template ── */}
        {step === 'template' && (
          <div className="doc-extractor__sidebar" style={{ width: '100%', maxWidth: '100%' }}>
            <div className="de-section">
              <div className="de-section__label">{t('docex.excelTemplate', 'Excel Template')}</div>
              {excelPath
                ? <div className="de-section__value">{excelPath}</div>
                : <div className="de-section__empty">{t('docex.noTemplateSelected', 'No template selected')}</div>
              }
              <button className="de-btn" onClick={chooseExcel}>
                {loadingSchema ? t('docex.readingSchema', 'Reading schema…') : t('docex.uploadTemplate', 'Upload Excel Template…')}
              </button>
            </div>

            <div className="de-section">
              <div className="de-section__label">{t('docex.outputMode', 'Output Mode')}</div>
              <select className="de-select" value={mode} onChange={e => setMode(e.target.value as 'table' | 'form')}>
                <option value="table">{t('docex.modeTable', 'Fill empty rows (one row per document)')}</option>
                <option value="form">{t('docex.modeForm', 'Fill specific cells (form mode)')}</option>
              </select>
            </div>

            {schema.length > 0 && (
              <div className="de-section">
                <div className="de-section__label">{t('docex.detectedColumns', `Detected Columns (${schema.length})`)}</div>
                <div style={{ overflowX: 'auto' }}>
                  <table className="de-schema-table">
                    <thead>
                      <tr>
                        <th>{t('docex.colColumn', 'Column')}</th>
                        <th>{t('docex.colType', 'Type')}</th>
                        <th>{t('docex.colSample', 'Sample')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schema.map(f => (
                        <tr key={f.name}>
                          <td>{f.name}</td>
                          <td>{f.type}</td>
                          <td>{f.sample_values.slice(0, 2).join(', ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <button className="de-btn de-btn--primary" onClick={() => setStep('mapping')}>
                  {t('docex.nextMapping', 'Next: Field Mapping →')}
                </button>
              </div>
            )}
          </div>
        )}

        {/* ── Step 3: Mapping ── */}
        {step === 'mapping' && (
          <div className="doc-extractor__sidebar" style={{ width: '100%', maxWidth: '100%' }}>
            <div className="de-section">
              <div className="de-section__label">{t('docex.fieldHints', 'Field Extraction Hints')}</div>
              <div className="de-section__empty" style={{ fontStyle: 'normal', marginBottom: 4 }}>
                {t('docex.fieldHintsDesc', 'Edit hints to improve accuracy. Example: "Vendor name from bill header"')}
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="de-schema-table">
                  <thead>
                    <tr><th>{t('docex.colColumn', 'Column')}</th><th>{t('docex.colType', 'Type')}</th><th>{t('docex.colHint', 'Extraction Hint')}</th></tr>
                  </thead>
                  <tbody>
                    {schema.map((f, i) => (
                      <tr key={f.name}>
                        <td>{f.name}</td>
                        <td>
                          <select className="de-select" style={{ padding: '2px 4px', fontSize: 11 }}
                            value={f.type}
                            onChange={e => {
                              const updated = [...schema];
                              updated[i] = { ...f, type: e.target.value };
                              setSchema(updated);
                            }}>
                            <option value="text">text</option>
                            <option value="date">date</option>
                            <option value="currency">currency</option>
                            <option value="number">number</option>
                            <option value="integer">integer</option>
                            <option value="email">email</option>
                            <option value="phone">phone</option>
                            <option value="id">id</option>
                          </select>
                        </td>
                        <td>
                          <input
                            type="text"
                            placeholder={t('docex.hintPlaceholder', 'Describe what to extract…')}
                            value={f.extraction_hint}
                            onChange={e => {
                              const updated = [...schema];
                              updated[i] = { ...f, extraction_hint: e.target.value };
                              setSchema(updated);
                            }}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="de-section">
              <div className="de-section__label">{t('docex.confidenceThreshold', 'Confidence Threshold')}</div>
              <div className="de-slider-row">
                <input type="range" min={0.5} max={1.0} step={0.01} value={confThreshold}
                  onChange={e => setConfThreshold(parseFloat(e.target.value))} />
                <span>{formatPercent(confThreshold)}</span>
              </div>
              <div className="de-section__empty">{t('docex.autoApproveHint', 'Auto-approve cells at or above this confidence')}</div>
            </div>

            <div className="de-section">
              <div className="de-section__label">{t('docex.aiModel', 'AI Model (optional)')}</div>
              <input
                type="password"
                placeholder={t('docex.apiKeyPlaceholder', 'API key (leave blank to use regex only)')}
                value={modelApiKey}
                onChange={e => setModelApiKey(e.target.value)}
                style={{
                  background: 'var(--bg-input, var(--bg-tertiary))',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                  padding: '6px 10px',
                  borderRadius: 5,
                  fontSize: 12,
                  width: '100%',
                  boxSizing: 'border-box',
                }}
              />
              <select className="de-select" value={modelId} onChange={e => setModelId(e.target.value)}>
                <option value="claude-opus-4-7">Claude Opus 4.7</option>
                <option value="claude-sonnet-4-6">Claude Sonnet 4.6</option>
                <option value="claude-haiku-4-5-20251001">Claude Haiku 4.5</option>
                <option value="gpt-4o">GPT-4o</option>
                <option value="gpt-4o-mini">GPT-4o Mini</option>
              </select>
            </div>

            <button className="de-btn de-btn--primary de-btn--full"
              onClick={() => setStep('run')}>
              {t('docex.nextExtract', 'Next: Extract →')}
            </button>
          </div>
        )}

        {/* ── Step 4: Run ── */}
        {step === 'run' && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
            <div className="de-section" style={{ margin: 16 }}>
              <div className="de-section__label">{t('docex.readyToExtract', 'Ready to Extract')}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span>{t('docex.labelFolder', 'Folder:')} {folderPath}</span>
                <span>{t('docex.labelFiles', 'Files:')} {files.length}</span>
                <span>{t('docex.labelTemplate', 'Template:')} {excelPath.split(/[\\/]/).pop()}</span>
                <span>{t('docex.labelFields', 'Fields:')} {schema.length}</span>
                <span>{t('docex.aiModelLabel', 'AI model')}: {modelApiKey ? modelId : t('docex.regexOnly', 'Regex only (no API key)')}</span>
              </div>
              {!running ? (
                <button className="de-btn de-btn--primary" onClick={startExtraction}
                  disabled={!folderPath || !excelPath || schema.length === 0}>
                  {t('docex.startExtraction', 'Start Extraction')}
                </button>
              ) : (
                <button className="de-btn de-btn--danger"
                  onClick={() => { setRunning(false); }}>
                  {t('docex.cancel', 'Cancel')}
                </button>
              )}
            </div>

            {(running || progressMsg) && (
              <div className="de-progress">
                <div className="de-progress__label">
                  {progress.total > 0
                    ? `${t('docex.processing', 'Processing')} ${progress.current} / ${progress.total}: ${progress.file}`
                    : progressMsg}
                </div>
                {progress.total > 0 && (
                  <div className="de-progress__bar-track">
                    <div className="de-progress__bar-fill"
                      style={{ width: `${Math.round((progress.current / progress.total) * 100)}%` }} />
                  </div>
                )}
                {progressMsg && <div className="de-progress__label" style={{ color: 'var(--text-muted)', fontSize: 11 }}>{progressMsg}</div>}
              </div>
            )}
          </div>
        )}

        {/* ── Step 5: Review ── */}
        {step === 'review' && (
          <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
            <div className="de-review" style={{ flex: 1 }}>
              {/* Toolbar */}
              <div className="de-review__toolbar">
                <button className="de-btn" onClick={approveAll}>{t('docex.approveAllGreen', 'Approve All Green')}</button>
                <select className="de-select" value={filter}
                  onChange={e => setFilter(e.target.value as typeof filter)}>
                  <option value="all">{t('docex.filterAll', 'All Documents')}</option>
                  <option value="flagged">{t('docex.filterFlagged', 'Flagged (yellow/red)')}</option>
                  <option value="missing">{t('docex.filterMissing', 'Missing Values')}</option>
                </select>
                <div className="de-review__summary">
                  <span className="de-conf de-conf--green">{greenCount} auto</span>
                  {' '}
                  <span className="de-conf de-conf--yellow">{yellowCount} review</span>
                  {' '}
                  <span className="de-conf de-conf--red">{redCount} flagged</span>
                  {missingCount > 0 && <> <span className="de-conf de-conf--red">{missingCount} missing</span></>}
                </div>
              </div>

              {filteredFiles.length === 0
                ? (
                  <div className="de-empty">
                    <div className="de-empty__icon">📄</div>
                    <div className="de-empty__text">{t('docex.noResults', 'No results yet')}</div>
                    <div className="de-empty__sub">{t('docex.noResultsSub', 'Run an extraction job first.')}</div>
                  </div>
                )
                : (
                  <div style={{ overflowX: 'auto' }}>
                    <table className="de-grid">
                      <thead>
                        <tr>
                          <th>{t('docex.colFile', 'File')}</th>
                          {uniqueFields.map(f => <th key={f}>{f}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredFiles.map(fname => (
                          <tr key={fname}>
                            <td style={{ fontWeight: 600, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                              title={fname}>{fname}</td>
                            {uniqueFields.map(field => {
                              const r = resultMap[fname]?.[field];
                              if (!r) return <td key={field} className="de-cell--empty">—</td>;
                              const displayVal = r.user_value ?? r.extracted_value ?? '';
                              const cls = displayVal
                                ? confClass(r.confidence)
                                : 'de-cell--empty';
                              const isSelected = selectedCell?.id === r.id;
                              return (
                                <td key={field}
                                  className={`${cls} ${isSelected ? 'de-cell--selected' : ''}`}
                                  onClick={() => selectCell(r)}
                                  title={`${formatPercent(r.confidence)} confidence`}
                                >
                                  {displayVal || <em style={{ opacity: 0.5 }}>{t('docex.missing', 'Missing')}</em>}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              }
            </div>

            {/* Detail panel */}
            {selectedCell && (
              <div className="de-detail">
                <div className="de-detail__title">{selectedCell.field_name}</div>
                <div className="de-detail__row">
                  <div className="de-detail__key">{t('docex.colFile', 'File')}</div>
                  <div className="de-detail__val">{selectedCell.file_name}</div>
                </div>
                <div className="de-detail__row">
                  <div className="de-detail__key">{t('docex.confidence', 'Confidence')}</div>
                  <div>
                    <span className={`de-conf ${confBadgeClass(selectedCell.confidence)}`}>
                      {formatPercent(selectedCell.confidence)}
                    </span>
                    {' '}
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {t('docex.via', 'via')} {selectedCell.extraction_tier}
                    </span>
                  </div>
                </div>
                {selectedCell.evidence_text && (
                  <div className="de-detail__row">
                    <div className="de-detail__key">
                      {t('docex.evidence', 'Evidence')}{selectedCell.evidence_page != null ? ` (${t('docex.page', 'page')} ${selectedCell.evidence_page})` : ''}
                    </div>
                    <div className="de-detail__evidence">{selectedCell.evidence_text}</div>
                  </div>
                )}
                <div className="de-detail__row">
                  <div className="de-detail__key">{t('docex.extractedValue', 'Extracted Value')}</div>
                  <div className="de-detail__val">{selectedCell.extracted_value ?? <em>{t('docex.notFound', 'not found')}</em>}</div>
                </div>
                <div className="de-detail__row">
                  <div className="de-detail__key">{t('docex.overrideValue', 'Override Value')}</div>
                  <div className="de-detail__edit">
                    <input
                      type="text"
                      value={editValue}
                      onChange={e => setEditValue(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') saveEdit(); }}
                      placeholder={t('docex.typeOverride', 'Type override…')}
                    />
                  </div>
                </div>
                <div className="de-detail__actions">
                  <button className="de-btn de-btn--primary" style={{ flex: 1 }} onClick={saveEdit}>
                    {t('docex.saveOverride', 'Save Override')}
                  </button>
                  <button className="de-btn" onClick={async () => {
                    try {
                      await invoke('update_extraction_result', {
                        resultId: selectedCell.id,
                        userValue: selectedCell.extracted_value ?? '',
                        reviewStatus: 'approved',
                      });
                    } catch (e) {
                      console.error('update_extraction_result failed:', e);
                    }
                    setResults(prev => prev.map(r =>
                      r.id === selectedCell.id ? { ...r, review_status: 'approved' } : r
                    ));
                    setSelectedCell(prev => prev ? { ...prev, review_status: 'approved' } : null);
                  }}>
                    {t('docex.approve', 'Approve')}
                  </button>
                </div>
                <div className="de-detail__row">
                  <div className="de-detail__key">{t('docex.reviewStatus', 'Review Status')}</div>
                  <div className="de-detail__val">{selectedCell.review_status}</div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Step 6: Export ── */}
        {step === 'export' && (
          <div className="doc-extractor__sidebar" style={{ width: '100%', maxWidth: '100%' }}>
            <div className="de-section">
              <div className="de-section__label">{t('docex.exportSettings', 'Export Settings')}</div>
              <label className="de-toggle-row">
                <input type="checkbox" checked={includeAudit}
                  onChange={e => setIncludeAudit(e.target.checked)} />
                {t('docex.includeAudit', 'Include hidden audit sheet (full extraction log)')}
              </label>
            </div>

            <div className="de-section">
              <div className="de-section__label">{t('docex.summary', 'Summary')}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span>{t('docex.totalResults', 'Total results')}: {results.length}</span>
                <span style={{ color: '#48bb78' }}>{t('docex.autoApproved', 'Auto-approved (green)')}: {greenCount}</span>
                <span style={{ color: '#ed8936' }}>{t('docex.reviewRecommended', 'Review recommended')}: {yellowCount}</span>
                <span style={{ color: '#f56565' }}>{t('docex.flagged', 'Flagged')}: {redCount}</span>
                <span style={{ color: '#f56565' }}>{t('docex.missing', 'Missing')}: {missingCount}</span>
              </div>
            </div>

            <button className="de-btn de-btn--primary de-btn--full"
              onClick={exportExcel}
              disabled={exporting || !jobId}>
              {exporting ? t('docex.exporting', 'Exporting…') : t('docex.exportToExcel', 'Export to Excel…')}
            </button>

            {exportPath && (
              <div className="de-section">
                <div className="de-section__label">{t('docex.exported', 'Exported')}</div>
                <div className="de-section__value">{exportPath}</div>
              </div>
            )}

            <button className="de-btn de-btn--full" onClick={() => setStep('review')}>
              {t('docex.backToReview', '← Back to Review')}
            </button>
          </div>
        )}

        {/* Default empty state for unvisited steps */}
        {step !== 'folder' && step !== 'template' && step !== 'mapping' &&
         step !== 'run' && step !== 'review' && step !== 'export' && (
          <div className="de-empty">
            <div className="de-empty__icon">📊</div>
            <div className="de-empty__text">{t('docex.title', 'Doc Extractor')}</div>
            <div className="de-empty__sub">{t('docex.selectStep', 'Select a step above to get started.')}</div>
          </div>
        )}
      </div>
    </div>
  );
}

