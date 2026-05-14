// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * SoundStyleWizard.tsx — "Create Your Own Sound" 7-step wizard
 * =============================================================
 * Guides non-technical users through training a personal Sound Style (LoRA)
 * using ACE-Step 1.5. No ML jargon — it's all about "your sound".
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { convertFileSrc } from '@tauri-apps/api/core';
import './SoundStyleWizard.css';
import { MUSIC_SERVER_URL } from '../lib/constants';
import { useTranslation } from '../i18n';

// ── Types ─────────────────────────────────────────────────────────────────────

interface FileInfo {
  path: string;
  name: string;
  duration_s: number;
  bpm: number;
  energy: number;
}

interface TrainingProgress {
  phase: string;
  percent: number;
  message: string;
  step?: number;
  loss?: number;
  error?: string;
  ts?: number;
}

interface SoundStyleInfo {
  id: string;
  style_dir: string;
  name: string;
  lora_dir: string;
  status: string;
}

interface PythonOption {
  path: string;
  label: string;
  py_version: string;
  transformers_ok: boolean;
  transformers_version: string;
  has_torch: boolean;
  has_peft: boolean;
  compatible: boolean;
  issue: string;
}

const CATEGORIES = [
  'Hip-Hop', 'Pop', 'Rock', 'Electronic', 'R&B', 'Country',
  'Jazz', 'Cinematic', 'Ambient', 'Folk', 'Latin', 'Other',
];

const GENRE_OPTIONS = [
  'trap', 'lo-fi', 'boom bap', 'drill', 'afrobeat',
  'indie pop', 'synth pop', 'dream pop', 'folk pop',
  'hard rock', 'alternative', 'punk', 'metal',
  'house', 'techno', 'drum & bass', 'ambient electronic',
  'soul', 'neo-soul', 'funk', 'blues',
  'country pop', 'bluegrass', 'singer-songwriter',
  'jazz fusion', 'smooth jazz', 'bossa nova',
  'orchestral', 'cinematic', 'epic',
];

const MOOD_OPTIONS = [
  'energetic', 'chill', 'dark', 'uplifting', 'melancholic',
  'aggressive', 'peaceful', 'romantic', 'nostalgic', 'mysterious',
  'triumphant', 'playful', 'emotional', 'intense', 'groovy',
];

const QUALITY_OPTIONS = [
  {
    id: 'fast',
    label: 'Quick Test',
    time: '~5 min',
    desc: 'Fast preview — good enough to hear if your style is working.',
    detail: 'Best for: checking if your reference audio sounds right.',
  },
  {
    id: 'balanced',
    label: 'Standard',
    time: '~15 min',
    desc: 'Good quality for most uses. Recommended starting point.',
    detail: 'Best for: everyday use and sharing.',
  },
  {
    id: 'high',
    label: 'High Quality',
    time: '~45 min',
    desc: 'Noticeably better detail and style accuracy.',
    detail: 'Best for: production-ready styles.',
  },
  {
    id: 'studio',
    label: 'Studio',
    time: '2+ hrs',
    desc: 'Maximum quality — extracts every nuance from your audio.',
    detail: 'Best for: professional releases and unique styles.',
  },
];

const DEFAULT_ACESTEP_DIR = 'F:\\ACE-Step-1.5-0.1.7';
const SETTINGS_KEY = 'more_ai_acestep_dir';
const PYTHON_KEY   = 'more_ai_training_python';

function loadAceStepDir(): string {
  try { return localStorage.getItem(SETTINGS_KEY) ?? DEFAULT_ACESTEP_DIR; }
  catch { return DEFAULT_ACESTEP_DIR; }
}
function loadPythonExe(): string {
  try { return localStorage.getItem(PYTHON_KEY) ?? ''; }
  catch { return ''; }
}

function fmtDur(s: number) {
  if (!s) return '—';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

// ── Step indicator ────────────────────────────────────────────────────────────

function StepBar({ current }: { current: number }) {
  const { t } = useTranslation();
  const stepLabels = [
    t('sound.stepName', 'Name'),
    t('sound.stepAudio', 'Audio'),
    t('sound.stepDetails', 'Details'),
    t('sound.stepQuality', 'Quality'),
    t('sound.stepTrain', 'Train'),
    t('sound.stepTest', 'Test'),
    t('sound.stepDone', 'Done'),
  ];
  return (
    <div className="ssw-steps">
      {stepLabels.map((label, i) => {
        const n = i + 1;
        const done = n < current;
        const active = n === current;
        return (
          <div key={n} className={`ssw-step ${active ? 'ssw-step--active' : ''} ${done ? 'ssw-step--done' : ''}`}>
            <div className="ssw-step-circle">{done ? '✓' : n}</div>
            <div className="ssw-step-label">{label}</div>
            {i < stepLabels.length - 1 && <div className="ssw-step-line" />}
          </div>
        );
      })}
    </div>
  );
}

// ── Phase messages ────────────────────────────────────────────────────────────

const PHASE_LABELS: Record<string, string> = {
  loading:       'Loading AI model…',
  scanning:      'Scanning your audio…',
  preprocessing: 'Preparing audio data…',
  training:      'Training…',
  done:          'Ready!',
  failed:        'Failed',
  cancelled:     'Cancelled',
};

// ── Main component ────────────────────────────────────────────────────────────

interface Props {
  onClose: (newStyle?: SoundStyleInfo) => void;
}

export default function SoundStyleWizard({ onClose }: Props) {
  const { t } = useTranslation();
  const [step, setStep] = useState(1);

  // Step 1
  const [name, setName]           = useState('');
  const [category, setCategory]   = useState('Other');
  const [description, setDescription] = useState('');

  // Step 2
  const [files, setFiles]         = useState<FileInfo[]>([]);
  const [analyzing, setAnalyzing] = useState(false);

  // Step 3
  const [bpm, setBpm]                   = useState(0);
  const [genres, setGenres]             = useState<string[]>([]);
  const [moods, setMoods]               = useState<string[]>([]);
  const [vocalType, setVocalType]       = useState<'vocals' | 'instrumental' | 'both'>('both');

  // Step 4
  const [quality, setQuality] = useState('balanced');

  // Step 5
  const [styleId, setStyleId]       = useState<string | null>(null);
  const [progress, setProgress]     = useState<TrainingProgress | null>(null);
  const [trainError, setTrainError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Step 6
  const [previewPath, setPreviewPath]   = useState<string | null>(null);
  const [previewSrc, setPreviewSrc]     = useState<string | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [loraStrength, setLoraStrength]     = useState(0.8);
  const audioRef = useRef<HTMLAudioElement>(null);

  // Settings
  const [aceStepDir, setAceStepDir]   = useState(loadAceStepDir);
  const [pythonExe, setPythonExe]     = useState(loadPythonExe);
  const [showSettings, setShowSettings] = useState(false);

  // Python environment detection
  const [pyOptions, setPyOptions]     = useState<PythonOption[]>([]);
  const [pyDetecting, setPyDetecting] = useState(false);
  const [pyFixing, setPyFixing]       = useState(false);
  const [pyFixMsg, setPyFixMsg]       = useState('');
  const [pyTested, setPyTested]       = useState<PythonOption | null>(null);

  const totalDuration = files.reduce((s, f) => s + f.duration_s, 0);
  const canAdvanceStep2 = files.length >= 2 && totalDuration >= 120;

  // ── Python detection ─────────────────────────────────────────────────────

  const detectPythons = useCallback(async () => {
    setPyDetecting(true);
    setPyFixMsg('');
    try {
      const opts = await invoke<PythonOption[]>('detect_training_pythons', { aceStepDir: aceStepDir || DEFAULT_ACESTEP_DIR });
      setPyOptions(opts);
      // Auto-select the first compatible option if none chosen
      if (!pythonExe && opts.length > 0) {
        const best = opts.find(o => o.compatible) ?? opts[0];
        setPythonExe(best.path);
        localStorage.setItem(PYTHON_KEY, best.path);
      }
    } catch (e) {
      console.error('detect pythons:', e);
    } finally {
      setPyDetecting(false);
    }
  }, [aceStepDir, pythonExe]);

  const testCurrentPython = useCallback(async () => {
    if (!pythonExe) return;
    setPyDetecting(true);
    try {
      const result = await invoke<PythonOption>('test_training_python', { pythonExe });
      setPyTested(result);
    } catch { /* ignore */ }
    finally { setPyDetecting(false); }
  }, [pythonExe]);

  const fixEnvironment = useCallback(async () => {
    if (!pythonExe) return;
    setPyFixing(true);
    setPyFixMsg('Installing compatible packages (this may take a few minutes)…');
    try {
      const msg = await invoke<string>('install_training_deps', { pythonExe });
      setPyFixMsg(msg);
      // Re-test after install
      const result = await invoke<PythonOption>('test_training_python', { pythonExe });
      setPyTested(result);
    } catch (e) {
      setPyFixMsg(`Failed: ${String(e)}`);
    } finally {
      setPyFixing(false);
    }
  }, [pythonExe]);

  // ── File picker ──────────────────────────────────────────────────────────

  const handlePickFiles = async () => {
    setAnalyzing(true);
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        multiple: true,
        filters: [{ name: 'Audio Files', extensions: ['mp3', 'wav', 'flac', 'm4a', 'ogg'] }],
      });
      const paths: string[] = selected
        ? Array.isArray(selected) ? selected : [selected]
        : [];
      if (!paths.length) return;

      // Analyze
      try {
        await invoke('ensure_musicgen_server', { modelId: null });
        const analysis = await invoke<{ files: FileInfo[]; avg_bpm: number }>('analyze_audio_files', {
          filePaths: paths,
        });
        const analyzed = analysis.files.map((f, i) => ({
          ...f,
          path: paths[i] ?? f.path,
          name: f.name || paths[i]?.split(/[\\/]/).pop() || `File ${i + 1}`,
        }));
        setFiles(prev => {
          const existing = new Set(prev.map(f => f.path));
          return [...prev, ...analyzed.filter(f => !existing.has(f.path))];
        });
        if (analysis.avg_bpm > 0) setBpm(Math.round(analysis.avg_bpm));
      } catch {
        // Analysis failed — add files with no metadata
        const fallback: FileInfo[] = paths.map(p => ({
          path: p,
          name: p.split(/[\\/]/).pop() || p,
          duration_s: 0,
          bpm: 0,
          energy: 0,
        }));
        setFiles(prev => {
          const existing = new Set(prev.map(f => f.path));
          return [...prev, ...fallback.filter(f => !existing.has(f.path))];
        });
      }
    } catch (e) {
      console.error('File picker:', e);
    } finally {
      setAnalyzing(false);
    }
  };

  const removeFile = (path: string) => {
    setFiles(prev => prev.filter(f => f.path !== path));
  };

  // ── Training ─────────────────────────────────────────────────────────────

  const startTraining = async () => {
    setTrainError(null);
    setProgress({ phase: 'loading', percent: 0, message: 'Starting…' });
    try {
      const id = await invoke<string>('start_style_training', {
        config: {
          name: name.trim() || 'My Style',
          category,
          description: description.trim(),
          audio_files: files.map(f => f.path),
          genres,
          mood: moods,
          bpm,
          is_instrumental: vocalType === 'instrumental',
          quality,
          acestep_dir: aceStepDir || DEFAULT_ACESTEP_DIR,
          python_exe: pythonExe || null,
        },
      });
      setStyleId(id);
      localStorage.setItem(SETTINGS_KEY, aceStepDir);
      if (pythonExe) localStorage.setItem(PYTHON_KEY, pythonExe);
    } catch (e) {
      setTrainError(String(e));
      setProgress(null);
    }
  };

  // Poll progress while training
  useEffect(() => {
    if (!styleId || !progress) return;
    if (progress.phase === 'done' || progress.phase === 'failed' || progress.phase === 'cancelled') return;

    const poll = setInterval(async () => {
      try {
        const p = await invoke<TrainingProgress>('get_training_progress', { styleId });
        setProgress(p);
        if (p.phase === 'done' || p.phase === 'failed' || p.phase === 'cancelled') {
          clearInterval(poll);
          return;
        }
        // Stall detection: if progress.json hasn't been updated in 3 minutes,
        // the training process has silently crashed — surface an error.
        const now = Date.now() / 1000;
        if (p.ts && (now - p.ts) > 180) {
          setProgress({
            ...p,
            phase: 'failed',
            message: 'Training stopped unexpectedly. Click "← Try Again" to restart.',
            error: `Progress stalled at phase "${p.phase}" (${p.percent}%). The training process may have crashed silently.`,
          });
          clearInterval(poll);
        }
      } catch {
        // Progress file may not exist yet — keep polling
      }
    }, 1500);
    pollRef.current = poll;
    return () => clearInterval(poll);
  }, [styleId, progress?.phase]);

  const handleCancelTraining = async () => {
    if (styleId) {
      try { await invoke('cancel_training', { styleId }); } catch { /* ignore */ }
    }
    // Immediately reflect cancelled state — don't wait for the process to respond.
    // The process may have already crashed without updating progress.json.
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    setProgress({ phase: 'cancelled', percent: 0, message: 'Training cancelled.' });
  };

  // ── Preview ───────────────────────────────────────────────────────────────

  const generatePreview = useCallback(async () => {
    if (!styleId) return;
    setPreviewLoading(true);
    setPreviewPath(null);
    setPreviewSrc(null);
    try {
      const loraDir = await invoke<string>('get_style_lora_path', { styleId });
      await invoke('ensure_musicgen_server', { modelId: null });
      const result = await invoke<{ mp3: string }>('generate_music', {
        endpoint:        `${MUSIC_SERVER_URL}/generate`,
        apiKey:          '',
        prompt:          genres.length ? genres.slice(0, 3).join(', ') : 'pop music',
        lyrics:          '',
        duration:        30,
        inferSteps:      30,
        guidance:        5.0,
        title:           `Preview — ${name}`,
        candidates:      1,
        masteringPreset: 'draft',
        loraPath:        loraDir,
        loraScale:       loraStrength,
      });
      setPreviewPath(result.mp3);
      setPreviewSrc(convertFileSrc(result.mp3));
    } catch (e) {
      console.error('Preview generation:', e);
    } finally {
      setPreviewLoading(false);
    }
  }, [styleId, genres, name, loraStrength]);

  useEffect(() => {
    if (step === 6 && styleId && !previewPath && !previewLoading) {
      generatePreview();
    }
  }, [step]);

  const togglePreviewPlay = () => {
    const a = audioRef.current;
    if (!a) return;
    if (previewPlaying) { a.pause(); setPreviewPlaying(false); }
    else { a.play().catch(() => {}); setPreviewPlaying(true); }
  };

  // ── Step rendering ────────────────────────────────────────────────────────

  const renderStep = () => {
    switch (step) {
      case 1: return (
        <div className="ssw-step-body">
          <h2 className="ssw-step-title">{t('sound.step1Title', 'Name Your Sound Style')}</h2>
          <p className="ssw-step-desc">{t('sound.step1Desc', "Give your style a name you'll recognize. You can always rename it later.")}</p>

          <label className="ssw-label">{t('sound.styleName', 'Style Name')} <span className="ssw-required">*</span></label>
          <input
            className="ssw-input"
            placeholder={t('sound.styleNamePlaceholder', 'e.g. My Dark Trap Beat, Sunny Indie Vibe, Studio Session #1')}
            value={name}
            onChange={e => setName(e.target.value)}
            maxLength={60}
            autoFocus
          />

          <label className="ssw-label">{t('sound.category', 'Category')}</label>
          <div className="ssw-category-grid">
            {CATEGORIES.map(c => (
              <button
                key={c}
                className={`ssw-category-btn ${category === c ? 'ssw-category-btn--active' : ''}`}
                onClick={() => setCategory(c)}
              >
                {c}
              </button>
            ))}
          </div>

          <label className="ssw-label">{t('sound.notes', 'Notes')} <span className="ssw-optional">{t('sound.optional', '(optional)')}</span></label>
          <textarea
            className="ssw-textarea"
            placeholder={t('sound.notesPlaceholder', 'What makes this style unique? What vibe or feeling do you want to capture?')}
            value={description}
            onChange={e => setDescription(e.target.value)}
            rows={3}
          />

          <button className="ssw-settings-link" onClick={() => {
            setShowSettings(s => !s);
            if (!showSettings && pyOptions.length === 0) detectPythons();
          }}>
            {showSettings ? '▲' : '▼'} {t('sound.advancedSettings', 'Advanced Settings')}
          </button>
          {showSettings && (
            <div className="ssw-settings-panel">
              <label className="ssw-label">{t('sound.aceStepDir', 'ACE-Step 1.5 Directory')}</label>
              <input
                className="ssw-input ssw-input--mono"
                value={aceStepDir}
                onChange={e => setAceStepDir(e.target.value)}
                placeholder={DEFAULT_ACESTEP_DIR}
              />
              <p className="ssw-settings-hint">
                Folder containing <code>acestep/</code> — usually <code>F:\ACE-Step-1.5-0.1.7</code>
              </p>

              <div className="ssw-py-section">
                <div className="ssw-py-header">
                  <span className="ssw-label">{t('sound.pythonEnv', 'Python Environment for Training')}</span>
                  <button
                    className="ssw-py-scan-btn"
                    onClick={detectPythons}
                    disabled={pyDetecting}
                  >
                    {pyDetecting ? <><span className="ssw-spinner" /> {t('sound.scanning', 'Scanning…')}</> : t('sound.scan', '⟳ Scan')}
                  </button>
                </div>

                {pyOptions.length > 0 && (
                  <div className="ssw-py-list">
                    {pyOptions.map(opt => (
                      <button
                        key={opt.path}
                        className={`ssw-py-option ${pythonExe === opt.path ? 'ssw-py-option--active' : ''} ${opt.compatible ? 'ssw-py-option--ok' : 'ssw-py-option--warn'}`}
                        onClick={() => { setPythonExe(opt.path); setPyTested(opt); localStorage.setItem(PYTHON_KEY, opt.path); }}
                        title={opt.path}
                      >
                        <div className="ssw-py-option-label">
                          <span className="ssw-py-dot">{opt.compatible ? '●' : '○'}</span>
                          {opt.label}
                        </div>
                        {opt.issue && <div className="ssw-py-option-issue">{opt.issue}</div>}
                        {opt.compatible && <div className="ssw-py-option-ok">transformers {opt.transformers_version} ✓</div>}
                      </button>
                    ))}
                  </div>
                )}

                <label className="ssw-label" style={{ marginTop: 8 }}>{t('sound.orEnterPath', 'Or enter path manually')}</label>
                <div className="ssw-py-manual-row">
                  <input
                    className="ssw-input ssw-input--mono"
                    style={{ flex: 1 }}
                    value={pythonExe}
                    onChange={e => { setPythonExe(e.target.value); setPyTested(null); }}
                    placeholder={t('sound.pythonPlaceholder', 'python  (or full path to python.exe)')}
                  />
                  <button
                    className="ssw-py-test-btn"
                    onClick={testCurrentPython}
                    disabled={!pythonExe || pyDetecting}
                  >
                    {t('sound.test', 'Test')}
                  </button>
                </div>

                {pyTested && (
                  <div className={`ssw-py-result ${pyTested.compatible ? 'ssw-py-result--ok' : 'ssw-py-result--fail'}`}>
                    {pyTested.compatible ? (
                      <>✓ Compatible — transformers {pyTested.transformers_version}, PyTorch {pyTested.has_torch ? '✓' : '✗'}</>
                    ) : (
                      <>
                        <div>✗ Not compatible: {pyTested.issue}</div>
                        {pyTested.py_version !== 'unknown' && (
                          <button
                            className="ssw-py-fix-btn"
                            onClick={fixEnvironment}
                            disabled={pyFixing}
                          >
                            {pyFixing
                              ? <><span className="ssw-spinner" /> Installing…</>
                              : '⚡ Fix: Install Compatible Packages'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}

                {pyFixMsg && (
                  <div className={`ssw-py-fix-msg ${pyFixMsg.startsWith('Failed') ? 'ssw-py-result--fail' : 'ssw-py-result--ok'}`}>
                    {pyFixMsg}
                  </div>
                )}

                <p className="ssw-settings-hint" style={{ marginTop: 4 }}>
                  Training requires <strong>transformers 4.36–4.39</strong>. If your Python has a newer version,
                  click <em>Fix</em> to install the right version, or choose a different Python environment.
                </p>
              </div>
            </div>
          )}
        </div>
      );

      case 2: return (
        <div className="ssw-step-body">
          <h2 className="ssw-step-title">{t('sound.step2Title', 'Upload Your Reference Audio')}</h2>
          <p className="ssw-step-desc">
            {t('sound.step2Desc', 'Upload 2–10 audio files that represent the sound you want to capture. The AI will learn from these — so the better the examples, the better your style.')}
          </p>

          <div className="ssw-upload-tips">
            <div className="ssw-tip">{t('sound.tip1', '✓ Use clear, high-quality recordings')}</div>
            <div className="ssw-tip">{t('sound.tip2', '✓ Similar style across all files works best')}</div>
            <div className="ssw-tip">{t('sound.tip3', '✓ Aim for at least 2 minutes of audio total')}</div>
            <div className="ssw-tip">{t('sound.tip4', '✕ Avoid files with lots of background noise')}</div>
          </div>

          <button
            className="ssw-upload-btn"
            onClick={handlePickFiles}
            disabled={analyzing}
          >
            {analyzing
              ? <><span className="ssw-spinner" /> {t('sound.analyzingAudio', 'Analyzing audio…')}</>
              : t('sound.addAudioFiles', '+ Add Audio Files (MP3, WAV)')}
          </button>

          {files.length > 0 && (
            <>
              <div className="ssw-file-list">
                {files.map(f => (
                  <div key={f.path} className="ssw-file-row">
                    <div className="ssw-file-icon">♪</div>
                    <div className="ssw-file-info">
                      <div className="ssw-file-name">{f.name}</div>
                      <div className="ssw-file-meta">
                        {f.duration_s > 0 && <span>{fmtDur(f.duration_s)}</span>}
                        {f.bpm > 0 && <span>{Math.round(f.bpm)} BPM</span>}
                      </div>
                    </div>
                    <button
                      className="ssw-file-remove"
                      onClick={() => removeFile(f.path)}
                      title={t('sound.remove', 'Remove')}
                    >✕</button>
                  </div>
                ))}
              </div>

              <div className={`ssw-totals ${canAdvanceStep2 ? 'ssw-totals--ok' : 'ssw-totals--warn'}`}>
                <span>{files.length} file{files.length !== 1 ? 's' : ''}</span>
                <span>Total: {fmtDur(totalDuration)}</span>
                {!canAdvanceStep2 && <span className="ssw-totals-hint">{t('sound.needMoreFiles', 'Need 2+ files and 2+ min total')}</span>}
              </div>
            </>
          )}
        </div>
      );

      case 3: return (
        <div className="ssw-step-body">
          <h2 className="ssw-step-title">{t('sound.step3Title', 'Describe Your Sound')}</h2>
          <p className="ssw-step-desc">
            {t('sound.step3Desc', "These labels help the AI understand your style. We've pre-filled what we detected — adjust anything that doesn't fit.")}
          </p>

          {bpm > 0 && (
            <div className="ssw-bpm-row">
              <label className="ssw-label">{t('sound.tempo', 'Tempo')}</label>
              <div className="ssw-bpm-display">
                <input
                  type="number"
                  className="ssw-bpm-input"
                  min={40} max={220}
                  value={bpm}
                  onChange={e => setBpm(Math.max(40, Math.min(220, Number(e.target.value))))}
                />
                <span className="ssw-bpm-unit">{t('sound.bpm', 'BPM')}</span>
              </div>
            </div>
          )}

          <label className="ssw-label">{t('sound.genres', 'Genres')} <span className="ssw-optional">{t('sound.pickAny', '(pick any that apply)')}</span></label>
          <div className="ssw-tag-grid">
            {GENRE_OPTIONS.map(g => (
              <button
                key={g}
                className={`ssw-tag ${genres.includes(g) ? 'ssw-tag--active' : ''}`}
                onClick={() => setGenres(prev => prev.includes(g) ? prev.filter(x => x !== g) : [...prev, g])}
              >
                {g}
              </button>
            ))}
          </div>

          <label className="ssw-label">{t('sound.mood', 'Mood')} <span className="ssw-optional">{t('sound.pickAny', '(pick any that apply)')}</span></label>
          <div className="ssw-tag-grid">
            {MOOD_OPTIONS.map(m => (
              <button
                key={m}
                className={`ssw-tag ${moods.includes(m) ? 'ssw-tag--active' : ''}`}
                onClick={() => setMoods(prev => prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m])}
              >
                {m}
              </button>
            ))}
          </div>

          <label className="ssw-label">{t('sound.vocals', 'Vocals')}</label>
          <div className="ssw-vocal-row">
            {(['vocals', 'instrumental', 'both'] as const).map(v => (
              <button
                key={v}
                className={`ssw-vocal-btn ${vocalType === v ? 'ssw-vocal-btn--active' : ''}`}
                onClick={() => setVocalType(v)}
              >
                {v === 'vocals' ? '♪ Has Vocals' : v === 'instrumental' ? '♫ Instrumental' : '◎ Both'}
              </button>
            ))}
          </div>
        </div>
      );

      case 4: return (
        <div className="ssw-step-body">
          <h2 className="ssw-step-title">{t('sound.step4Title', 'Choose Training Quality')}</h2>
          <p className="ssw-step-desc">
            {t('sound.step4Desc', 'Higher quality takes longer but captures more nuance from your audio. You can always train a better version later.')}
          </p>
          <div className="ssw-quality-grid">
            {QUALITY_OPTIONS.map(q => (
              <button
                key={q.id}
                className={`ssw-quality-card ${quality === q.id ? 'ssw-quality-card--active' : ''}`}
                onClick={() => setQuality(q.id)}
              >
                <div className="ssw-quality-name">{q.label}</div>
                <div className="ssw-quality-time">{q.time}</div>
                <div className="ssw-quality-desc">{q.desc}</div>
                <div className="ssw-quality-detail">{q.detail}</div>
              </button>
            ))}
          </div>
          <div className="ssw-quality-note">
            {t('sound.gpuNote', "Training uses your GPU. Make sure you're not using the GPU for other heavy tasks while training.")}
          </div>
        </div>
      );

      case 5: return (
        <div className="ssw-step-body">
          <h2 className="ssw-step-title">
            {!progress ? t('sound.readyToTrain', 'Ready to Train') :
             progress.phase === 'done' ? t('sound.trainingComplete', 'Training Complete!') :
             progress.phase === 'failed' ? t('sound.trainingFailed', 'Training Failed') :
             progress.phase === 'cancelled' ? t('sound.trainingCancelled', 'Training Cancelled') :
             t('sound.trainingInProgress', 'Creating Your Sound Style…')}
          </h2>

          {!progress && !trainError && (
            <>
              <div className="ssw-train-summary">
                <div className="ssw-train-summary-row">
                  <span>{t('sound.styleName', 'Style Name')}</span><strong>{name || t('sound.myStyle', 'My Style')}</strong>
                </div>
                <div className="ssw-train-summary-row">
                  <span>{t('sound.referenceAudio', 'Reference Audio')}</span><strong>{files.length} {files.length !== 1 ? t('sound.files', 'files') : t('sound.file', 'file')} ({fmtDur(totalDuration)} {t('sound.total', 'total')})</strong>
                </div>
                <div className="ssw-train-summary-row">
                  <span>{t('sound.quality', 'Quality')}</span><strong>{QUALITY_OPTIONS.find(q => q.id === quality)?.label}</strong>
                </div>
                <div className="ssw-train-summary-row">
                  <span>{t('sound.estimatedTime', 'Estimated Time')}</span><strong>{QUALITY_OPTIONS.find(q => q.id === quality)?.time}</strong>
                </div>
              </div>
              <button className="ssw-start-btn" onClick={startTraining}>
                ▶ {t('sound.startTraining', 'Start Training')}
              </button>
            </>
          )}

          {trainError && (
            <div className="ssw-train-error">
              <div className="ssw-train-error-title">{t('sound.couldNotStart', 'Could not start training')}</div>
              <pre className="ssw-train-error-body">{trainError}</pre>
              <button className="ssw-start-btn" onClick={startTraining}>{t('sound.tryAgain', 'Try Again')}</button>
            </div>
          )}

          {progress && progress.phase === 'env_error' && (
            <div className="ssw-env-error">
              <div className="ssw-env-error-icon">⚠</div>
              <div className="ssw-env-error-title">{t('sound.pythonEnvIssue', 'Python Environment Issue')}</div>
              <div className="ssw-env-error-body">{progress.message}</div>
              <div className="ssw-env-error-actions">
                <button
                  className="ssw-start-btn"
                  style={{ background: 'none', border: '1px solid var(--color-accent)', color: 'var(--color-accent)' }}
                  onClick={() => { setProgress(null); setStyleId(null); setShowSettings(true); detectPythons(); setStep(1); }}
                >
                  {t('sound.openSettingsFix', 'Open Settings to Fix Python →')}
                </button>
                {pythonExe && (
                  <button
                    className="ssw-py-fix-btn"
                    style={{ marginTop: 10 }}
                    onClick={async () => {
                      setPyFixing(true);
                      setPyFixMsg('Installing packages…');
                      try {
                        await invoke('install_training_deps', { pythonExe });
                        setPyFixMsg('Done! Click Start Training again.');
                        setProgress(null);
                        setStyleId(null);
                      } catch (e) {
                        setPyFixMsg(`Failed: ${String(e)}`);
                      } finally {
                        setPyFixing(false);
                      }
                    }}
                    disabled={pyFixing}
                  >
                    {pyFixing ? <><span className="ssw-spinner" /> {t('sound.installing', 'Installing…')}</> : `⚡ ${t('sound.autoFix', 'Auto-Fix Python at:')} ${pythonExe.split(/[\\/]/).pop()}`}
                  </button>
                )}
                {pyFixMsg && <div className="ssw-py-fix-msg">{pyFixMsg}</div>}
              </div>
            </div>
          )}

          {progress && progress.phase !== 'env_error' && (
            <div className="ssw-progress-area">
              <div className="ssw-phase-label">
                {t(`sound.phase.${progress.phase}`, PHASE_LABELS[progress.phase] ?? progress.phase)}
              </div>
              <div className="ssw-progress-bar-wrap">
                <div
                  className={`ssw-progress-bar ${progress.phase === 'failed' ? 'ssw-progress-bar--fail' : progress.phase === 'done' ? 'ssw-progress-bar--done' : ''}`}
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <div className="ssw-progress-pct">{progress.percent}%</div>
              <div className="ssw-progress-msg">{progress.message}</div>
              {progress.step != null && progress.loss != null && (
                <div className="ssw-progress-stats">
                  Step {progress.step} · Loss {progress.loss.toFixed(4)}
                </div>
              )}

              {progress.phase === 'failed' && (
                <details className="ssw-error-details">
                  <summary>Error details</summary>
                  <pre className="ssw-error-pre">{progress.error ?? 'No details available'}</pre>
                </details>
              )}

              {progress.phase !== 'done' && progress.phase !== 'failed' && progress.phase !== 'cancelled' && (
                <button className="ssw-cancel-btn" onClick={handleCancelTraining}>
                  ✕ {t('sound.cancelTraining', 'Cancel Training')}
                </button>
              )}

              {progress.phase === 'done' && (
                <div className="ssw-done-note">
                  {t('sound.styleCreated', 'Your Sound Style has been created. Next, listen to a preview!')}
                </div>
              )}
            </div>
          )}
        </div>
      );

      case 6: return (
        <div className="ssw-step-body">
          <h2 className="ssw-step-title">{t('sound.step6Title', 'Test Your Sound Style')}</h2>
          <p className="ssw-step-desc">
            {t('sound.step6Desc', 'Listen to a short demo generated with your new style. Adjust the strength and regenerate until it sounds right.')}
          </p>

          <div className="ssw-preview-area">
            {previewLoading && (
              <div className="ssw-preview-loading">
                <span className="ssw-spinner" />
                {t('sound.generatingPreview', 'Generating preview (30 seconds)…')}
              </div>
            )}

            {previewSrc && !previewLoading && (
              <div className="ssw-preview-player">
                <audio
                  ref={audioRef}
                  src={previewSrc}
                  onEnded={() => setPreviewPlaying(false)}
                />
                <button className="ssw-play-btn" onClick={togglePreviewPlay}>
                  {previewPlaying ? t('sound.pause', '⏸ Pause') : t('sound.playPreview', '▶ Play Preview')}
                </button>
              </div>
            )}

            {!previewSrc && !previewLoading && (
              <div className="ssw-preview-empty">
                {t('sound.previewNotAvailable', 'Preview not available. You can skip this step.')}
              </div>
            )}
          </div>

          <div className="ssw-strength-row">
            <div className="ssw-strength-header">
              <span className="ssw-label">{t('sound.styleStrength', 'Style Strength')}</span>
              <span className="ssw-strength-value">{Math.round(loraStrength * 100)}%</span>
            </div>
            <input
              type="range"
              className="ssw-strength-slider"
              min={0} max={1} step={0.05}
              value={loraStrength}
              onChange={e => setLoraStrength(Number(e.target.value))}
            />
            <div className="ssw-strength-hints">
              <span>{t('sound.subtleInfluence', 'Subtle influence')}</span>
              <span>{t('sound.fullStyle', 'Full style')}</span>
            </div>
          </div>

          <button
            className="ssw-regen-btn"
            onClick={generatePreview}
            disabled={previewLoading}
          >
            {previewLoading ? <><span className="ssw-spinner" /> {t('sound.generating', 'Generating…')}</> : t('sound.regeneratePreview', '↺ Regenerate Preview')}
          </button>
        </div>
      );

      case 7: return (
        <div className="ssw-step-body ssw-step-body--center">
          <div className="ssw-done-icon">✦</div>
          <h2 className="ssw-step-title">"{name || t('sound.yourStyle', 'Your Style')}" {t('sound.isReady', 'is Ready!')}</h2>
          <p className="ssw-step-desc">
            {t('sound.step7Desc', 'Your Sound Style has been saved. You can now select it in the Music Studio to use it when creating songs.')}
          </p>
          <div className="ssw-done-info">
            <div className="ssw-done-row">
              <span>{t('sound.category', 'Category')}</span>
              <strong>{category}</strong>
            </div>
            {genres.length > 0 && (
              <div className="ssw-done-row">
                <span>{t('sound.genres', 'Genres')}</span>
                <strong>{genres.slice(0, 4).join(', ')}{genres.length > 4 ? '…' : ''}</strong>
              </div>
            )}
            <div className="ssw-done-row">
              <span>{t('sound.trainedOn', 'Trained on')}</span>
              <strong>{files.length} {files.length !== 1 ? t('sound.audioFiles', 'audio files') : t('sound.audioFile', 'audio file')}</strong>
            </div>
            <div className="ssw-done-row">
              <span>{t('sound.quality', 'Quality')}</span>
              <strong>{QUALITY_OPTIONS.find(q => q.id === quality)?.label}</strong>
            </div>
          </div>
          <button className="ssw-finish-btn" onClick={() => {
            if (styleId) {
              onClose({ id: styleId, style_dir: '', name, lora_dir: '', status: 'ready' });
            } else {
              onClose();
            }
          }}>
            {t('sound.useThisStyle', 'Use This Style Now')}
          </button>
        </div>
      );

      default: return null;
    }
  };

  // ── Navigation ────────────────────────────────────────────────────────────

  const canGoNext = () => {
    switch (step) {
      case 1: return name.trim().length > 0;
      case 2: return canAdvanceStep2;
      case 3: return true;
      case 4: return true;
      case 5: return progress?.phase === 'done' || progress?.phase === 'failed' || progress?.phase === 'cancelled';
      case 6: return true;
      default: return false;
    }
  };

  const handleNext = () => {
    if (canGoNext()) setStep(s => s + 1);
  };

  const handleBack = () => {
    if (step > 1 && step !== 5) setStep(s => s - 1);
  };

  const isTraining = progress && progress.phase !== 'done' && progress.phase !== 'failed' && progress.phase !== 'cancelled';

  return (
    <div className="ssw-overlay" onClick={e => { if (e.target === e.currentTarget && !isTraining) onClose(); }}>
      <div className="ssw-modal">
        {/* Header */}
        <div className="ssw-header">
          <div className="ssw-header-title">
            <span className="ssw-header-icon">✦</span>
            {t('sound.createYourOwnSound', 'Create Your Own Sound')}
          </div>
          {!isTraining && (
            <button className="ssw-close-btn" onClick={() => onClose()} title={t('sound.close', 'Close')}>✕</button>
          )}
        </div>

        {/* Step bar */}
        <StepBar current={step} />

        {/* Step content */}
        <div className="ssw-content">
          {renderStep()}
        </div>

        {/* Footer nav */}
        <div className="ssw-footer">
          {step > 1 && step < 7 && !isTraining && (
            <button className="ssw-btn ssw-btn--back" onClick={handleBack}>{t('sound.back', '← Back')}</button>
          )}
          <div style={{ flex: 1 }} />
          {step < 7 && step !== 5 && (
            <button
              className={`ssw-btn ssw-btn--next ${!canGoNext() ? 'ssw-btn--disabled' : ''}`}
              onClick={handleNext}
              disabled={!canGoNext()}
            >
              {step === 6 ? t('sound.skipToSave', 'Skip to Save →') : t('sound.next', 'Next →')}
            </button>
          )}
          {step === 5 && progress?.phase === 'done' && (
            <button className="ssw-btn ssw-btn--next" onClick={handleNext}>
              {t('sound.listenToPreview', 'Listen to Preview →')}
            </button>
          )}
          {step === 5 && (progress?.phase === 'failed' || progress?.phase === 'cancelled' || progress?.phase === 'env_error') && (
            <button className="ssw-btn ssw-btn--back" onClick={() => { setProgress(null); setStyleId(null); setTrainError(null); }}>
              {t('sound.tryAgainBack', '← Try Again')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

