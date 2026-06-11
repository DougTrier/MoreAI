// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * MusicWorkspace.tsx — AI Music Studio
 * =====================================
 * Suno-inspired layout for AI-assisted song creation using local LLMs only.
 * Left panel: AI chat for lyrics/styles + editable fields + Create.
 * Right panel: Songs library with full lyrics viewer.
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { convertFileSrc } from '@tauri-apps/api/core';
import { MUSIC_SERVER_URL } from '../lib/constants';
import { listen } from '../lib/tauriEvents';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { registerCoeSurfaceAdapter } from '../lib/coeSurfaceContract';
import type { CoeCapabilityDecisionSummary } from '../lib/coeCapabilityRegistry';
import {
  buildCoeMusicBackendFailureExplanation,
  buildCoeMusicDraftPrompt,
  buildCoeMusicSafeSummary,
  canApplyMusicDraft,
  classifyCoeMusicRequest,
  COE_MUSIC_ACTIONS,
  type CoeMusicDraftTarget,
  type CoeMusicSnapshot,
} from '../lib/coeMusicContract';
import SoundStyleWizard from './SoundStyleWizard';
// ProviderMatrix removed from Music Studio — engine status panel used instead
import { useTranslation } from '../i18n';
import './MusicWorkspace.css';

// History entry passed to the music server chat endpoint
interface HistoryEntry { role: 'user' | 'assistant'; content: string; }

interface LoraInfo { filename: string; path: string; }

interface SoundStyleInfo {
  id: string;
  style_dir: string;
  name: string;
  category: string;
  genres: string[];
  mood: string[];
  bpm: number;
  quality: string;
  status: string;
  lora_dir: string;
  ref_track_count: number;
  created_at: number;
}

const KNOWN_LORAS: { name: string; repo: string }[] = [
  { name: 'Raspy Vocal & Instrumental (5 LoRAs)',  repo: 'm125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs' },
  { name: 'Acoustic Guitar + Merge LoRA',           repo: 'DisturbingTheField/ACE-Step-v1.5-acoustic-guitar-and-a-merge-LoRA' },
];

// ── Types ────────────────────────────────────────────────────────────────────

interface AiMsg { role: 'user' | 'assistant'; content: string; streaming?: boolean; }

interface PendingMusicDraft {
  target: CoeMusicDraftTarget;
  value: string;
  source: string;
  reason: string;
  bpm?: string;
}

interface Song {
  id: string;
  title: string;
  styles: string;
  lyrics: string;
  audioPath: string | null;   // mp3 path — absolute OS path
  wavPath:   string | null;   // 24-bit WAV lossless path
  score:     number | null;   // 0–1 quality score from server
  modelId:   string | null;   // which ACE-Step model generated this
  coverHue: number;
  createdAt: string;
}

type Quality = 'draft' | 'balanced' | 'production' | 'commercial';

interface QualityConfig {
  steps: number;
  candidates: number;
  preset: string;
  label: string;
  time: string;
}

interface MusicModel {
  id: string;
  label: string;
  vram: string;
  note: string;
}

const MUSIC_MODELS: MusicModel[] = [
  { id: 'ACE-Step/ACE-Step-v1-3.5B',    label: 'v1 · 3.5B',         vram: '8GB',  note: 'Original'         },
  { id: 'ACE-Step/acestep-v15-turbo',    label: 'v1.5 · 2B Turbo',   vram: '<4GB', note: 'Fastest'          },
  { id: 'ACE-Step/acestep-v15-base',     label: 'v1.5 · 2B Base',    vram: '<4GB', note: ''                 },
  { id: 'ACE-Step/acestep-v15-sft',      label: 'v1.5 · 2B SFT',     vram: '<4GB', note: 'Recommended'      },
  { id: 'ACE-Step/acestep-v15-xl-base',  label: 'v1.5 · 5B XL Base', vram: '16GB', note: ''                 },
  { id: 'ACE-Step/acestep-v15-xl-sft',   label: 'v1.5 · 5B XL SFT',  vram: '16GB', note: 'Best quality'     },
  { id: 'ACE-Step/acestep-v15-xl-turbo', label: 'v1.5 · 5B XL Turbo',vram: '20GB', note: 'Fast + quality'   },
];

const MODEL_SIZE_GB: Record<string, number> = {
  'ACE-Step/ACE-Step-v1-3.5B':     8,
  'ACE-Step/acestep-v15-turbo':     4,
  'ACE-Step/acestep-v15-base':      4,
  'ACE-Step/acestep-v15-sft':       4,
  'ACE-Step/acestep-v15-xl-base':  16,
  'ACE-Step/acestep-v15-xl-sft':   16,
  'ACE-Step/acestep-v15-xl-turbo': 20,
};

type EngineStatus = 'idle' | 'loading' | 'ready' | 'error';

interface AudioServiceConfig {
  endpoint: string;
  apiKey: string;
  duration: number;
  quality: Quality;
  guidance: number;
  modelId: string;
}

const QUALITY_CONFIG: Record<Quality, QualityConfig> = {
  draft:      { steps: 30,  candidates: 1, preset: 'draft',      label: '⚡ Draft',      time: '~3 min'  },
  balanced:   { steps: 60,  candidates: 1, preset: 'stream',     label: '◎ Balanced',    time: '~8 min'  },
  production: { steps: 80,  candidates: 2, preset: 'broadcast',  label: '✦ Production',  time: '~15 min' },
  commercial: { steps: 100, candidates: 3, preset: 'commercial', label: '★ Commercial',  time: '~25 min' },
};

const GENRE_PRESETS: { name: string; styles: string; bpm: string }[] = [
  { name: 'Pop',       styles: 'pop, catchy hooks, bright synths, polished vocals',        bpm: '120' },
  { name: 'Country',   styles: 'country, acoustic guitar, pedal steel, twang vocals',      bpm: '95'  },
  { name: 'Hip-Hop',   styles: 'hip-hop, trap, 808 bass, rap flow, hard drums',            bpm: '90'  },
  { name: 'Cinematic', styles: 'cinematic, orchestral, epic strings, emotional, no vocals', bpm: '72'  },
  { name: 'Lo-Fi',     styles: 'lo-fi, chill beats, vinyl crackle, mellow piano, cozy',   bpm: '80'  },
  { name: 'EDM',       styles: 'edm, electronic dance, synthesizer, energetic drop',       bpm: '128' },
  { name: 'R&B',       styles: 'r&b, smooth vocals, soulful, groove, warm bass',           bpm: '92'  },
  { name: 'Rock',      styles: 'rock, electric guitar, powerful drums, anthemic chorus',   bpm: '130' },
  { name: 'Ambient',   styles: 'ambient, atmospheric, ethereal pads, peaceful, no vocals', bpm: '65'  },
];

const SONGS_KEY   = 'more_ai_music_songs';
const SERVICE_KEY = 'more_ai_music_service';

function loadService(): AudioServiceConfig {
  try {
    const s = localStorage.getItem(SERVICE_KEY);
    const b = s ? JSON.parse(s) : {};
    // Migrate old 'fast'/'high' quality values to new preset names
    const qualityMap: Record<string, Quality> = { fast: 'draft', high: 'production' };
    const rawQ = b.quality ?? 'balanced';
    const quality: Quality = (rawQ in QUALITY_CONFIG)
      ? rawQ as Quality
      : (qualityMap[rawQ] ?? 'balanced');
    return {
      endpoint: b.endpoint ?? `${MUSIC_SERVER_URL}/generate`,
      apiKey:   b.apiKey   ?? '',
      duration: (!b.duration || b.duration === 60) ? 240 : b.duration,
      quality,
      guidance: b.guidance ?? 5.0,
      modelId:  b.modelId  ?? 'ACE-Step/ACE-Step-v1-3.5B',
    };
  } catch {
    return { endpoint: `${MUSIC_SERVER_URL}/generate`, apiKey: '', duration: 240, quality: 'balanced', guidance: 5.0, modelId: 'ACE-Step/ACE-Step-v1-3.5B' };
  }
}
function saveService(cfg: AudioServiceConfig) { localStorage.setItem(SERVICE_KEY, JSON.stringify(cfg)); }

function fmtDuration(secs: number) {
  const m = Math.floor(secs / 60), s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

const STYLE_SUGGESTIONS = [
  'acoustic guitar', 'piano ballad', 'lo-fi beats', 'cinematic strings',
  'synthwave', 'soulful vocals', 'upbeat pop', 'indie folk', 'jazz fusion',
  'hip-hop', 'electronic', 'r&b', 'country', 'rock anthem', 'ambient',
];

// ── Helpers ──────────────────────────────────────────────────────────────────

function loadSongs(): Song[] {
  try {
    const raw: any[] = JSON.parse(localStorage.getItem(SONGS_KEY) ?? '[]');
    return raw.map(s => ({ ...s, wavPath: s.wavPath ?? null, score: s.score ?? null, modelId: s.modelId ?? null }));
  } catch { return []; }
}
function saveSongs(songs: Song[]) {
  localStorage.setItem(SONGS_KEY, JSON.stringify(songs));
}

// ── Lyrics Section Renderer ───────────────────────────────────────────────────

const SECTION_RE = /^\[([^\]]+)\]$|^\(([^)]+)\)$|^(Verse|Chorus|Bridge|Intro|Outro|Pre-Chorus|Hook|Instrumental|Break|Refrain|Tag)[\s\d]*:?\s*$/i;

function LyricsView({ text }: { text: string }) {
  const lines = text.split('\n');
  const sections: { label: string; lines: string[] }[] = [];
  let cur: { label: string; lines: string[] } | null = null;

  for (const raw of lines) {
    const t = raw.trim();
    const m = t.match(SECTION_RE);
    if (m) {
      if (cur) sections.push(cur);
      cur = { label: (m[1] ?? m[2] ?? m[3] ?? t).trim(), lines: [] };
    } else if (t) {
      if (!cur) cur = { label: '', lines: [] };
      cur.lines.push(t);
    }
  }
  if (cur) sections.push(cur);

  if (sections.length === 0) return <pre className="ms-lyrics-plain">{text}</pre>;

  return (
    <div className="ms-lyrics-view">
      {sections.map((s, i) => (
        <div key={i} className="ms-lyrics-section">
          {s.label && <div className="ms-lyrics-label">{s.label.toUpperCase()}</div>}
          <div className="ms-lyrics-lines">
            {s.lines.map((l, j) => <div key={j} className="ms-lyrics-line">{l}</div>)}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── VRAM requirements per model (MB) ─────────────────────────────────────────

const MODEL_VRAM_MB: Record<string, number> = {
  'ACE-Step/ACE-Step-v1-3.5B':     8192,
  'ACE-Step/acestep-v15-turbo':     3072,
  'ACE-Step/acestep-v15-base':      4096,
  'ACE-Step/acestep-v15-sft':       4096,
  'ACE-Step/acestep-v15-xl-base':  16384,
  'ACE-Step/acestep-v15-xl-sft':   16384,
  'ACE-Step/acestep-v15-xl-turbo': 20480,
};

// Tiers shown in the guide table
const VRAM_TIERS: { label: string; min: number; max: number; models: string[] }[] = [
  { label: '1–3 GB',  min: 0,     max: 3071,  models: [] },
  { label: '4–7 GB',  min: 3072,  max: 7167,  models: ['ACE-Step/acestep-v15-turbo','ACE-Step/acestep-v15-base','ACE-Step/acestep-v15-sft'] },
  { label: '8–11 GB', min: 7168,  max: 11263, models: ['ACE-Step/ACE-Step-v1-3.5B','ACE-Step/acestep-v15-turbo','ACE-Step/acestep-v15-base','ACE-Step/acestep-v15-sft'] },
  { label: '12–15 GB',min: 11264, max: 15359, models: ['ACE-Step/ACE-Step-v1-3.5B','ACE-Step/acestep-v15-turbo','ACE-Step/acestep-v15-base','ACE-Step/acestep-v15-sft'] },
  { label: '16–19 GB',min: 15360, max: 19455, models: ['ACE-Step/ACE-Step-v1-3.5B','ACE-Step/acestep-v15-turbo','ACE-Step/acestep-v15-base','ACE-Step/acestep-v15-sft','ACE-Step/acestep-v15-xl-base','ACE-Step/acestep-v15-xl-sft'] },
  { label: '20+ GB',  min: 19456, max: 999999,models: MUSIC_MODELS.map(m => m.id) },
];

// ── VRAM Guide ────────────────────────────────────────────────────────────────

interface GpuVramDetail { name: string; dedicated_mb: number; source: string; }

function VramGuide({ config, onModelChange, initialGpus }: {
  config: AudioServiceConfig;
  onModelChange: (id: string) => void;
  initialGpus?: GpuVramDetail[];
}) {
  const { t } = useTranslation();
  const [gpus, setGpus] = useState<GpuVramDetail[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // If startup already detected GPUs, use that data immediately
    if (initialGpus && initialGpus.length > 0) {
      setGpus(initialGpus);
      setLoading(false);
      return;
    }
    // Otherwise fetch now (covers first render before startup fetch completes)
    invoke<GpuVramDetail[]>('get_vram_detail')
      .then(setGpus)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [initialGpus]);

  // Use the highest-VRAM GPU (dedicated first)
  const bestGpu = [...gpus].sort((a, b) => b.dedicated_mb - a.dedicated_mb)[0] ?? null;
  const userVramMb = bestGpu?.dedicated_mb ?? 0;
  const userVramGb = userVramMb > 0 ? (userVramMb / 1024).toFixed(1) : null;

  const selectedModelInfo  = MUSIC_MODELS.find(m => m.id === config.modelId);
  const requiredMb = MODEL_VRAM_MB[config.modelId] ?? 0;
  const isCompatible = userVramMb === 0 || requiredMb <= userVramMb;

  // Which tier does the user fall into?
  const userTierIdx = userVramMb > 0
    ? VRAM_TIERS.findIndex(tier => userVramMb >= tier.min && userVramMb <= tier.max)
    : -1;

  return (
    <div className="ms-vram-guide">
      {/* ── Header ── */}
      <div className="ms-vram-header">
        <span className="ms-vram-header-title">{t('music.vramGuideTitle', 'Hardware Guide')}</span>
        <span className="ms-vram-gpu-chip">
          {loading
            ? t('music.detectingGpu', 'Detecting GPU…')
            : bestGpu
              ? <><span className="ms-vram-gpu-name">{bestGpu.name}</span><span className="ms-vram-gpu-mb">{userVramGb} GB VRAM</span>{bestGpu.source === 'wmi' && <span className="ms-vram-wmi-note" title="WMI caps at 4 GB — actual VRAM may be higher">est.</span>}</>
              : t('music.gpuNotDetected', 'GPU not detected')}
        </span>
      </div>

      {/* ── Tier table ── */}
      <div className="ms-vram-tiers">
        {VRAM_TIERS.map((tier, i) => {
          const isUserTier = i === userTierIdx;
          const hasModels  = tier.models.length > 0;
          return (
            <div key={tier.label} className={`ms-vram-tier ${isUserTier ? 'ms-vram-tier--you' : ''} ${!hasModels ? 'ms-vram-tier--none' : ''}`}>
              <span className="ms-vram-tier-label">{tier.label}</span>
              <span className="ms-vram-tier-models">
                {hasModels
                  ? tier.models.length === MUSIC_MODELS.length
                    ? t('music.allModels', 'All models')
                    : MUSIC_MODELS.filter(m => tier.models.includes(m.id)).map(m => m.label).join(', ')
                  : t('music.insufficientVram', 'Insufficient — upgrade GPU')}
              </span>
              {isUserTier && <span className="ms-vram-tier-you">{t('music.youIndicator', '◄ You')}</span>}
            </div>
          );
        })}
      </div>

      {/* ── Model selector ── */}
      <div className="ms-vram-model-header">
        <span className="ms-vram-model-title">{t('music.selectModel', 'Select Model')}</span>
        {selectedModelInfo && <span className="ms-vram-current-model">{selectedModelInfo.label}</span>}
      </div>
      <div className="ms-vram-model-grid">
        {MUSIC_MODELS.map(m => {
          const req = MODEL_VRAM_MB[m.id] ?? 0;
          const fits = userVramMb === 0 || req <= userVramMb;
          const active = config.modelId === m.id;
          return (
            <button
              key={m.id}
              className={`ms-vram-model-btn ${active ? 'ms-vram-model-btn--active' : ''} ${!fits ? 'ms-vram-model-btn--warn' : ''}`}
              onClick={() => onModelChange(m.id)}
              title={!fits ? `Needs ~${Math.round(req/1024)} GB VRAM — you have ~${Math.round(userVramMb/1024)} GB` : m.label}
            >
              <span className="ms-vram-model-btn-label">{m.label}</span>
              <span className="ms-vram-model-btn-vram">{m.vram}</span>
              {!fits && <span className="ms-vram-model-btn-over">!</span>}
              {m.note && fits && <span className="ms-vram-model-btn-note">{m.note}</span>}
            </button>
          );
        })}
      </div>

      {/* ── Incompatibility warning ── */}
      {!isCompatible && userVramMb > 0 && (
        <div className="ms-vram-warning">
          ⚠ <strong>{selectedModelInfo?.label}</strong> needs ~{Math.round(requiredMb/1024)} GB VRAM but your GPU has ~{Math.round(userVramMb/1024)} GB.
          {t('music.vramWarning', 'Generation may fail with out-of-memory errors. Consider switching to a 2B model.')}
        </div>
      )}
    </div>
  );
}

// ── Error Panel ───────────────────────────────────────────────────────────────

function ErrorPanel({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(error).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="ms-error-panel">
      <div className="ms-error-panel-header">
        <span className="ms-error-panel-title">{t('music.generationError', 'Generation Error')}</span>
        <button className="ms-error-panel-dismiss" onClick={onDismiss} title="Dismiss">✕</button>
      </div>
      <pre className="ms-error-panel-body">{error}</pre>
      <div className="ms-error-panel-footer">
        <button className="ms-error-copy-btn" onClick={handleCopy}>
          {copied ? t('music.copiedLabel', '✓ Copied!') : t('music.copyError', 'Copy Error')}
        </button>
        <span className="ms-error-panel-hint">{t('music.errorHint', 'Paste the copied text to share the full details.')}</span>
      </div>
    </div>
  );
}

// ── Audio Service Config Dialog ───────────────────────────────────────────────

function AudioServiceDialog({ config, onSave, onClose }: {
  config: AudioServiceConfig;
  onSave: (c: AudioServiceConfig) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [endpoint, setEndpoint] = useState(config.endpoint);
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [duration, setDuration] = useState(config.duration);
  const [modelId, setModelId] = useState(config.modelId ?? 'ACE-Step/ACE-Step-v1-3.5B');
  const [restarting, setRestarting] = useState(false);
  const [restartMsg, setRestartMsg] = useState('');
  const [restartOk, setRestartOk] = useState<boolean | null>(null);
  const unlistenRestartRef = useRef<(() => void) | null>(null);

  // Clean up the progress listener if the dialog is closed mid-restart
  useEffect(() => {
    return () => { unlistenRestartRef.current?.(); };
  }, []);

  const handleSave = () => {
    const c: AudioServiceConfig = {
      endpoint: endpoint.trim() || `${MUSIC_SERVER_URL}/generate`,
      apiKey:   apiKey.trim(),
      duration,
      quality:  config.quality,
      guidance: config.guidance,
      modelId,
    };
    saveService(c);
    onSave(c);
    onClose();
  };

  const handleRestart = async () => {
    setRestarting(true);
    setRestartMsg('Stopping old server...');
    setRestartOk(null);

    const { listen } = await import('../lib/tauriEvents');
    const unlisten = await listen<{ msg: string }>('music:progress', e => {
      setRestartMsg(e.payload.msg);
    });
    unlistenRestartRef.current = unlisten;

    try {
      await invoke('restart_music_server', { modelId });
      setRestartOk(true);
      setRestartMsg('Audio engine restarted successfully');
    } catch (e) {
      setRestartOk(false);
      setRestartMsg(String(e));
    } finally {
      setRestarting(false);
      unlisten();
      unlistenRestartRef.current = null;
    }
  };

  return (
    <div className="ms-dialog-overlay" onClick={onClose}>
      <div className="ms-dialog" onClick={e => e.stopPropagation()}>
        <div className="ms-dialog-header">
          <span className="ms-dialog-title">{t('music.audioSettings', 'Audio Model Settings')}</span>
          <button className="ms-dialog-close" onClick={onClose}>✕</button>
        </div>
        <div className="ms-dialog-body">
          <div className="ms-dialog-hint">
            Run a local <strong>ACE-Step server</strong> for on-device vocal song generation (RTX recommended), or use a HuggingFace Inference API URL.
          </div>
          <label className="ms-dialog-label">{t('music.serverEndpoint', 'Server endpoint')}</label>
          <input className="ms-dialog-input" value={endpoint} onChange={e => setEndpoint(e.target.value)} placeholder={`${MUSIC_SERVER_URL}/generate`} />
          <label className="ms-dialog-label">{t('music.apiKeyLabel', 'API key')} <span style={{ opacity: 0.5 }}>{t('music.apiKeyHint', '(leave blank for local server)')}</span></label>
          <input className="ms-dialog-input" type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder={t('music.apiKeyPlaceholder', 'hf_…')} />

          <label className="ms-dialog-label">{t('music.generationModel', 'Generation Model')}</label>
          <div className="ms-model-grid">
            {MUSIC_MODELS.map(m => (
              <button
                key={m.id}
                className={`ms-model-card ${modelId === m.id ? 'ms-model-card--active' : ''}`}
                onClick={() => setModelId(m.id)}
              >
                <span className="ms-model-label">{m.label}</span>
                <span className="ms-model-vram">{m.vram}</span>
                {m.note && <span className="ms-model-note">{m.note}</span>}
              </button>
            ))}
          </div>
          <div className="ms-dialog-hint" style={{ marginTop: 4 }}>
            {t('music.modelChangeHint', 'Changing model restarts the engine. First run downloads weights from HuggingFace — see the Hardware Guide panel for your GPU\'s compatible models.')}
          </div>

          <label className="ms-dialog-label">
            {t('music.songLengthLabel', 'Song Length — seconds')}&nbsp;
            <span style={{ opacity: 0.55, fontWeight: 400 }}>
              ({Math.floor(duration / 60)}:{String(duration % 60).padStart(2, '0')} — max 4:00)
            </span>
          </label>
          <input className="ms-dialog-input" type="number" min={30} max={240} value={duration}
            onChange={e => setDuration(Math.max(30, Math.min(240, Number(e.target.value))))} />
          <div className="ms-dialog-setup">
            {t('music.setupHint', 'Local setup is automatic — More AI installs ACE-Step and launches the server on first use.')}
          </div>
          <div className="ms-dialog-restart-row">
            <button
              className="ms-dialog-restart-btn"
              onClick={handleRestart}
              disabled={restarting}
            >
              {restarting ? <><span className="ms-create-spinner" /> {t('music.restarting', 'Restarting…')}</> : `↺ ${t('music.restartEngine', 'Restart Audio Engine')}`}
            </button>
            {restartMsg && (
              <div className={`ms-dialog-restart-msg ${restartOk === true ? 'ms-dialog-restart-ok' : restartOk === false ? 'ms-dialog-restart-err' : ''}`}>
                {restartMsg}
              </div>
            )}
          </div>
        </div>
        <div className="ms-dialog-footer">
          <button className="ms-dialog-cancel" onClick={onClose}>{t('music.cancel', 'Cancel')}</button>
          <button className="ms-dialog-save" onClick={handleSave}>{t('music.save', 'Save')}</button>
        </div>
      </div>
    </div>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────

export default function MusicWorkspace({ isActive = true, initialGpus }: { isActive?: boolean; initialGpus?: GpuVramDetail[] }) {
  const { t } = useTranslation();

  // AI chat
  const [aiMessages, setAiMessages] = useState<AiMsg[]>([]);
  const [aiInput, setAiInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const createPreviewRef = useRef<HTMLDivElement>(null);

  // Song fields
  const [lyrics, setLyrics] = useState('');
  const [styles, setStyles] = useState('');
  const [songTitle, setSongTitle] = useState('');
  const [bpm, setBpm] = useState('');
  const [songKey, setSongKey] = useState('');
  const [vocalStyle, setVocalStyle] = useState<'auto' | 'vocals' | 'instrumental'>('auto');
  const [coeMusicNotice, setCoeMusicNotice] = useState('');
  const [pendingMusicDraft, setPendingMusicDraft] = useState<PendingMusicDraft | null>(null);

  // Library
  const [songs, setSongs] = useState<Song[]>(loadSongs);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedStylesId, setCopiedStylesId] = useState<string | null>(null);

  // Create
  const [isCreating, setIsCreating] = useState(false);
  const [createPhase, setCreatePhase] = useState<'lyrics' | 'starting' | 'audio' | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createStream, setCreateStream] = useState('');
  const [audioStatus, setAudioStatus] = useState('');
  const [genPct, setGenPct] = useState<number | null>(null);
  const [genCandidate, setGenCandidate] = useState<{ n: number; of: number } | null>(null);

  // Audio service config
  const [serviceConfig, setServiceConfig] = useState<AudioServiceConfig>(loadService);
  const [connectOpen, setConnectOpen] = useState(false);

  // Engine status (for the inline load panel)
  const [engineStatus, setEngineStatus] = useState<EngineStatus>('idle');
  const [engineMsg, setEngineMsg] = useState('');
  const [modelCached, setModelCached] = useState<boolean | null>(null); // null = not yet checked

  // Lyrics AI backend — 'engine' uses the music server's Qwen model, 'ollama' uses local Ollama
  const [lyricsBackend, setLyricsBackend] = useState<'engine' | 'ollama'>('engine');
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [selectedOllamaModel, setSelectedOllamaModel] = useState('');

  // Pre-warm the selected Ollama lyrics model when it changes.
  const prevLyricsModelRef = useRef('');
  useEffect(() => {
    if (selectedOllamaModel && selectedOllamaModel !== prevLyricsModelRef.current) {
      invoke('prewarm_ollama_model', { modelName: selectedOllamaModel }).catch(() => {});
    }
    prevLyricsModelRef.current = selectedOllamaModel;
  }, [selectedOllamaModel]);

  const handleLoadEngine = async (modelId?: string): Promise<boolean> => {
    const id = modelId ?? serviceConfig.modelId;
    setEngineStatus('loading');
    setEngineMsg('Preparing audio engine…');
    try {
      await invoke('ensure_musicgen_server', { modelId: id });
      setEngineStatus('ready');
      setEngineMsg('');
      return true;
    } catch (e: any) {
      setEngineStatus('error');
      setEngineMsg(String(e));
      return false;
    }
  };

  // LoRA
  const [loras, setLoras] = useState<LoraInfo[]>([]);
  const [loraPath, setLoraPath] = useState<string | null>(null);
  const [loraScale, setLoraScale] = useState(0.8);
  const [loraLoading, setLoraLoading] = useState(false);

  // Sound Styles
  const [soundStyles, setSoundStyles] = useState<SoundStyleInfo[]>([]);
  const [selectedStyleId, setSelectedStyleId] = useState<string | null>(null);
  const [showWizard, setShowWizard] = useState(false);

  // Voice Profiles
  const [voiceProfiles, setVoiceProfiles] = useState<{ id: string; name: string; audio_path: string }[]>([]);
  const [selectedVoiceId, setSelectedVoiceId] = useState<string | null>(null);

  // Audio player
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playingId, setPlayingId]   = useState<string | null>(null);
  const [isPlaying, setIsPlaying]   = useState(false);
  const [progress, setProgress]     = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioSrc, setAudioSrc]     = useState<string | null>(null);

  // Register once — stable setter refs, no stale closure risk.
  useEffect(() => {
    const unl = listen<{ msg: string }>('music:progress', e => {
      const msg = e.payload.msg;
      setAudioStatus(msg);
      setEngineMsg(msg);
      // ONLY "Engine ready" means the server is actually accepting requests.
      // "Audio packages ready (done)" / "Audio packages installed (done)" fire during
      // pip install — long before the server starts — and must NOT trigger 'ready'.
      if (msg === 'Engine ready') {
        setEngineStatus('ready');
        setEngineMsg('');
      }
    });
    return () => { unl.then(f => f()); };
  }, []);

  useEffect(() => {
    const unl = listen<{ phase: string; pct: number; candidate: number; of: number }>(
      'music:gen_progress', e => {
        const { phase, pct, candidate, of: ofN } = e.payload;
        if (phase === 'idle') {
          setGenPct(null);
          setGenCandidate(null);
        } else {
          setGenPct(phase === 'mastering' ? 100 : pct);
          setGenCandidate(ofN > 1 ? { n: candidate, of: ofN } : null);
        }
      }
    );
    return () => { unl.then(f => f()); };
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [aiMessages]);

  useEffect(() => {
    const el = createPreviewRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [createStream]);

  const refreshLoras = useCallback(async () => {
    try { setLoras(await invoke<LoraInfo[]>('list_loras')); }
    catch { setLoras([]); }
  }, []);

  useEffect(() => { refreshLoras(); }, [refreshLoras]);

  const refreshSoundStyles = useCallback(async () => {
    try { setSoundStyles(await invoke<SoundStyleInfo[]>('list_sound_styles')); }
    catch { setSoundStyles([]); }
  }, []);

  const refreshVoiceProfiles = useCallback(async () => {
    try { setVoiceProfiles(await invoke<{ id: string; name: string; audio_path: string }[]>('list_voice_profiles')); }
    catch { setVoiceProfiles([]); }
  }, []);

  useEffect(() => { refreshSoundStyles(); }, [refreshSoundStyles]);
  useEffect(() => { if (isActive) refreshVoiceProfiles(); }, [isActive, refreshVoiceProfiles]);

  // Check HuggingFace cache whenever selected model changes
  useEffect(() => {
    setModelCached(null);
    invoke<boolean>('check_model_cached', { modelId: serviceConfig.modelId })
      .then(setModelCached)
      .catch(() => setModelCached(null));
  }, [serviceConfig.modelId]);

  // Probe Ollama on mount — auto-switch Lyrics AI if models are available.
  useEffect(() => {
    invoke<{ name: string }[]>('list_local_ollama_models')
      .then(data => {
        const models = data.map(m => m.name);
        setOllamaModels(models);
        if (models.length > 0) {
          setSelectedOllamaModel(prev => prev || models[0]);
          setLyricsBackend('ollama');
        }
      })
      .catch(() => { /* Ollama not running — stay on engine backend */ });
  }, []);

  const handleImportLora = async () => {
    setLoraLoading(true);
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        multiple: false,
        filters: [{ name: 'LoRA Weights', extensions: ['safetensors'] }],
      });
      if (selected && typeof selected === 'string') {
        await invoke('import_lora', { sourcePath: selected });
        await refreshLoras();
      }
    } catch (e) { console.error('Import LoRA:', e); }
    finally { setLoraLoading(false); }
  };

  // ── AI chat ──────────────────────────────────────────────────────────────

  const chatViaOllama = (
    prompt: string,
    onChunk: (text: string) => void,
  ): Promise<string> => {
    const sessionId = crypto.randomUUID();
    return new Promise<string>((resolve, reject) => {
      const pChunk = listen<string>(`ollama:lyrics:chunk:${sessionId}`, evt => {
        onChunk(evt.payload);
      });
      const pDone = listen<string>(`ollama:lyrics:done:${sessionId}`, evt => {
        Promise.all([pChunk, pDone]).then(([ul1, ul2]) => { ul1(); ul2(); });
        resolve(evt.payload);
      });
      invoke('chat_ollama_model', { modelName: selectedOllamaModel, prompt, sessionId })
        .catch(e => {
          Promise.all([pChunk, pDone]).then(([ul1, ul2]) => { ul1(); ul2(); });
          reject(e);
        });
    });
  };

  const buildAiPrompt = (raw: string): string => {
    const lyricsMode = /lyric|song|verse|chorus|bridge|write.*song|generate.*song|create.*lyric/i.test(raw);
    const stylesMode = /style|genre|vibe|sound like|musical|mood|tag/i.test(raw);
    if (lyricsMode) {
      return `${raw.trim()}\n\nWrite a complete song with real lyric lines — not just section labels. Put each section label alone on its own line in square brackets (e.g. [Verse 1]), then write 4 actual lines of lyrics underneath it. Sections: [Intro], [Verse 1], [Pre-Chorus], [Chorus], [Verse 2], [Bridge], [Outro]. Output only the song, no explanations.`;
    }
    if (stylesMode) {
      return `${raw.trim()}\n\nRespond with only a comma-separated list of concise music style tags (e.g., "indie pop, dreamy vocals, lo-fi guitar"). No explanations — just the tags on one line.`;
    }
    return raw.trim();
  };

  const handleAiSend = useCallback(async () => {
    if (!aiInput.trim() || isGenerating) return;
    const userText = aiInput.trim();
    setAiInput('');
    setIsGenerating(true);

    const history: HistoryEntry[] = aiMessages.map(m => ({ role: m.role, content: m.content }));

    setAiMessages(prev => [
      ...prev,
      { role: 'user', content: userText },
      { role: 'assistant', content: '...', streaming: true },
    ]);

    const setReply = (content: string, streaming = false) =>
      setAiMessages(prev => {
        const copy = [...prev];
        copy[copy.length - 1] = { role: 'assistant', content, streaming };
        return copy;
      });

    try {
      const useOllama = lyricsBackend === 'ollama' && !!selectedOllamaModel;

      if (useOllama) {
        const reply = await chatViaOllama(
          buildAiPrompt(userText),
          (chunk) => setReply(chunk, true),
        );
        setReply(reply, false);
      } else {
        // Engine path — skip invoke if already ready (prevents fake "downloading" flash on repeat sends)
        if (engineStatus !== 'ready') {
          setEngineStatus('loading');
          setEngineMsg('Starting audio engine...');
          try {
            await invoke('ensure_musicgen_server', { modelId: serviceConfig.modelId });
            setEngineStatus('ready');
            setEngineMsg('');
          } catch (e: any) {
            const errStr = String(e);
            setEngineStatus('error');
            setEngineMsg(errStr);
            setReply(`Engine failed to start:\n\n${errStr}\n\nSwitch Lyrics AI to an Ollama model above — no download needed.`, false);
            return;
          }
        }
        const reply = await invoke<string>('chat_music_server', {
          message: buildAiPrompt(userText),
          history,
        });
        setReply(reply, false);
      }
    } catch (e) {
      setReply(`Error: ${String(e)}`, false);
    } finally {
      setIsGenerating(false);
    }
  }, [aiInput, isGenerating, aiMessages, lyricsBackend, selectedOllamaModel, engineStatus, serviceConfig.modelId]);

  const handleCancelAi = () => {
    setIsGenerating(false);
    setAiMessages(prev => {
      const copy = [...prev];
      if (copy.length && copy[copy.length - 1].streaming) {
        copy[copy.length - 1] = { ...copy[copy.length - 1], content: '(cancelled)', streaming: false };
      }
      return copy;
    });
  };

  const currentMusicDraftValue = useCallback((target: CoeMusicDraftTarget): string => {
    if (target === 'lyrics') return lyrics;
    if (target === 'styles') return styles;
    return songTitle;
  }, [lyrics, songTitle, styles]);

  const setMusicDraftValue = useCallback((target: CoeMusicDraftTarget, value: string) => {
    if (target === 'lyrics') setLyrics(value);
    else if (target === 'styles') setStyles(value);
    else setSongTitle(value);
  }, []);

  const musicDraftLabel = (target: CoeMusicDraftTarget): string => {
    if (target === 'lyrics') return 'Lyrics';
    if (target === 'styles') return 'Styles';
    return 'Song Title';
  };

  const applyMusicDraft = useCallback((
    target: CoeMusicDraftTarget,
    value: string,
    source = 'COE',
    confirmed = false,
    extra?: { bpm?: string },
  ): 'applied' | 'needs_confirmation' | 'empty' => {
    const draft = value.trim();
    if (!draft) {
      setCoeMusicNotice(`${source} did not provide draft text for ${musicDraftLabel(target)}.`);
      return 'empty';
    }
    const policy = canApplyMusicDraft(target, currentMusicDraftValue(target), confirmed);
    if (!policy.allowed) {
      setPendingMusicDraft({ target, value: draft, source, reason: policy.reason, bpm: extra?.bpm });
      setCoeMusicNotice(`${source} prepared a ${musicDraftLabel(target)} draft. Confirm before replacing the existing text.`);
      return 'needs_confirmation';
    }
    setMusicDraftValue(target, draft);
    if (target === 'styles' && extra?.bpm) setBpm(extra.bpm);
    setPendingMusicDraft(null);
    setCoeMusicNotice(`${source} placed a draft in ${musicDraftLabel(target)}. Review it before creating audio.`);
    return 'applied';
  }, [currentMusicDraftValue, setMusicDraftValue]);

  const applyPendingMusicDraft = useCallback(() => {
    if (!pendingMusicDraft) return;
    applyMusicDraft(
      pendingMusicDraft.target,
      pendingMusicDraft.value,
      pendingMusicDraft.source,
      true,
      { bpm: pendingMusicDraft.bpm },
    );
  }, [applyMusicDraft, pendingMusicDraft]);

  const handleCopyAiDraft = useCallback((target: CoeMusicDraftTarget, value: string) => {
    applyMusicDraft(target, value, 'Lyrics AI');
  }, [applyMusicDraft]);

  const handleGenrePreset = useCallback((preset: { name: string; styles: string; bpm: string }) => {
    if (styles.trim()) {
      setPendingMusicDraft({
        target: 'styles',
        value: preset.styles,
        source: `${preset.name} genre preset`,
        reason: 'The Styles field already contains user text. Confirm before replacing it with a genre preset.',
        bpm: preset.bpm,
      });
      setCoeMusicNotice(`${preset.name} preset is ready. Confirm before replacing the current Styles text.`);
      return;
    }
    setStyles(preset.styles);
    setBpm(preset.bpm);
    setCoeMusicNotice(`${preset.name} preset filled Styles and BPM. Review before creating audio.`);
  }, [styles]);

  const handleAiKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleAiSend(); }
  };

  // ── Create ───────────────────────────────────────────────────────────────

  // Merge UI controls into a single style prompt string for the model
  const buildFinalStyle = () => {
    const parts = [styles.trim()].filter(Boolean);
    if (bpm) parts.push(`${bpm} bpm`);
    if (songKey) parts.push(songKey);
    if (vocalStyle === 'vocals') parts.push('clear vocals, professional singer');
    if (vocalStyle === 'instrumental') parts.push('instrumental, no vocals, no singing');
    return parts.join(', ');
  };

  const handleCreate = async () => {
    if (isCreating) return;
    setIsCreating(true);
    setCreateError(null);
    setCreateStream('');
    setGenPct(null);
    setGenCandidate(null);

    // COE-6-2: notify DugBee that music generation is starting
    if (localStorage.getItem('coe_active') === 'true') {
      const styleHint = styles.trim() || 'your style';
      const dur = serviceConfig.duration ?? 30;
      window.dispatchEvent(new CustomEvent('coe:music_event', {
        detail: { type: 'generating', style: styleHint, duration: dur }
      }));
    }

    // ── Phase 1: Start music server ──────────────────────────────────────
    setCreatePhase('starting');
    if (engineStatus !== 'ready') {
      setEngineStatus('loading');
      setEngineMsg('Starting audio engine...');
      try {
        await invoke('ensure_musicgen_server', { modelId: serviceConfig.modelId });
        setEngineStatus('ready');
        setEngineMsg('');
      } catch (e: any) {
        const errStr = String(e);
        setEngineStatus('error');
        setEngineMsg(errStr);
        setCreateError(`Could not start the music engine:\n\n${errStr}`);
        setIsCreating(false); setCreatePhase(null);
        return;
      }
    }

    // ── Phase 2: Generate lyrics via music server if none provided ────────
    let finalLyrics = lyrics.trim();
    if (!finalLyrics) {
      setCreatePhase('lyrics');
      setCreateStream('Writing lyrics…');
      try {
        finalLyrics = await invoke<string>('generate_lyrics_music_server', {
          title: songTitle.trim(),
          styles: styles.trim(),
        });
        setCreateStream(finalLyrics);
      } catch (e) {
        setCreateError(`Lyrics generation failed: ${String(e)}`);
        setIsCreating(false); setCreatePhase(null); setCreateStream('');
        return;
      }
    }

    setCreateStream('');

    // ── Phase 3: Generate audio ───────────────────────────────────────────
    setCreatePhase('audio');
    const firstLine = finalLyrics.replace(/^\[.+\]\n?/gm, '').split('\n').find(l => l.trim()) ?? '';
    const finalStyle = buildFinalStyle();
    const audioPrompt = [finalStyle, firstLine.slice(0, 120)].filter(Boolean).join('. ');

    let audioPath: string | null = null;
    let wavPath:   string | null = null;
    let score:     number | null = null;
    let audioError: string | null = null;
    const qc = QUALITY_CONFIG[serviceConfig.quality];
    try {
      const isV15 = serviceConfig.modelId.includes('v15');
      // Resolve active lora path: trained Sound Style takes priority over raw LoRA file
      let activeLoraPath = loraPath;
      if (isV15 && selectedStyleId) {
        const activeStyle = soundStyles.find(s => s.id === selectedStyleId);
        if (activeStyle?.lora_dir) activeLoraPath = activeStyle.lora_dir;
      }
      const result = await invoke<{ mp3: string; wav: string | null; score: number }>('generate_music', {
        endpoint:         serviceConfig.endpoint,
        apiKey:           serviceConfig.apiKey,
        prompt:           audioPrompt || (songTitle || 'ambient music'),
        lyrics:           finalLyrics,
        duration:         serviceConfig.duration,
        inferSteps:       qc.steps,
        guidance:         serviceConfig.guidance,
        title:            songTitle.trim() || null,
        candidates:       qc.candidates,
        masteringPreset:  qc.preset,
        loraPath:             (isV15 && activeLoraPath) ? activeLoraPath : null,
        loraScale:            loraScale,
        referenceAudioPath:   selectedVoiceId
          ? (voiceProfiles.find(v => v.id === selectedVoiceId)?.audio_path ?? null)
          : null,
      });
      audioPath = result.mp3;
      wavPath   = result.wav ?? null;
      score     = result.score ?? null;
    } catch (e) {
      // Fetch the server generation log and append it so the full error context is copyable
      let logTail = '';
      try {
        const raw = await invoke<string>('get_generation_log');
        const lines = raw.trim().split('\n');
        logTail = '\n\n--- Server Log (last 40 lines) ---\n' + lines.slice(-40).join('\n');
      } catch { /* log unavailable — ignore */ }
      audioError = `Audio generation failed:\n\n${String(e)}${logTail}\n\nLyrics were saved. You can retry by clicking Create Track again.`;
    }

    if (audioError) setCreateError(audioError);

    const newSong: Song = {
      id: crypto.randomUUID(),
      title: songTitle.trim() || 'Untitled Song',
      styles: styles.trim(),
      lyrics: finalLyrics,
      audioPath,
      wavPath,
      score,
      modelId: serviceConfig.modelId,
      coverHue: Math.floor(Math.random() * 360),
      createdAt: new Date().toISOString(),
    };
    const updated = [newSong, ...songs];
    setSongs(updated);
    saveSongs(updated);
    setSelectedSongId(newSong.id);
    setIsCreating(false);
    setCreatePhase(null);
    setAudioStatus('');

    // COE-6-2: notify DugBee that generation is done
    if (localStorage.getItem('coe_active') === 'true') {
      window.dispatchEvent(new CustomEvent('coe:music_event', {
        detail: { type: 'done', hasAudio: !!audioPath }
      }));
    }

    if (audioPath) playSong(newSong, audioPath);
  };

  const handleCancelCreate = () => {
    setIsCreating(false);
    setCreatePhase(null);
    setCreateStream('');
  };

  // ── Audio player ──────────────────────────────────────────────────────────

  const playSong = useCallback((song: Song, overridePath?: string) => {
    const path = overridePath ?? song.audioPath;
    if (!path) return;

    // Toggle play/pause if this song is already loaded
    if (playingId === song.id && audioRef.current) {
      if (isPlaying) { audioRef.current.pause(); setIsPlaying(false); }
      else { audioRef.current.play().catch(() => {}); setIsPlaying(true); }
      return;
    }

    const src = convertFileSrc(path);

    // Update React state for player bar UI
    setPlayingId(song.id);
    setAudioSrc(src);
    setProgress(0); setCurrentTime(0); setAudioDuration(0);
    setIsPlaying(true);

    // Drive the DOM element directly — don't wait for React to re-render
    const audio = audioRef.current;
    if (audio) {
      audio.src = src;
      audio.load();
      audio.play().catch(e => console.error('[MusicWorkspace] play failed:', e));
    }
  }, [playingId, isPlaying]);

  const copyLyrics = (song: Song) => {
    navigator.clipboard.writeText(song.lyrics).then(() => {
      setCopiedId(song.id);
      setTimeout(() => setCopiedId(null), 2000);
    });
  };

  const copyStyles = (song: Song) => {
    navigator.clipboard.writeText(song.styles).then(() => {
      setCopiedStylesId(song.id);
      setTimeout(() => setCopiedStylesId(null), 2000);
    });
  };

  const selectedSong = songs.find(s => s.id === selectedSongId) ?? null;

  const coeMusicSnapshot = useMemo<CoeMusicSnapshot>(() => {
    const selectedSoundStyle = soundStyles.find(s => s.id === selectedStyleId);
    const selectedVoice = voiceProfiles.find(v => v.id === selectedVoiceId);
    return {
      lyrics,
      prompt: aiInput,
      styles,
      genreChips: GENRE_PRESETS.map(g => g.name),
      vocalStyle,
      quality: serviceConfig.quality,
      title: songTitle,
      bpm,
      songKey,
      durationSeconds: serviceConfig.duration,
      guidance: serviceConfig.guidance,
      modelId: serviceConfig.modelId,
      selectedSoundStyleName: selectedSoundStyle?.name ?? null,
      selectedVoiceName: selectedVoice?.name ?? null,
      engineStatus,
      engineMessage: engineMsg || null,
      modelCached,
      isCreating,
      createPhase,
      createError,
      audioStatus: audioStatus || null,
      libraryCount: songs.length,
      selectedSongTitle: selectedSong?.title ?? null,
    };
  }, [
    aiInput,
    audioStatus,
    bpm,
    createError,
    createPhase,
    engineMsg,
    engineStatus,
    isCreating,
    lyrics,
    modelCached,
    selectedSong?.title,
    selectedStyleId,
    selectedVoiceId,
    serviceConfig.duration,
    serviceConfig.guidance,
    serviceConfig.modelId,
    serviceConfig.quality,
    songKey,
    songTitle,
    songs.length,
    soundStyles,
    styles,
    vocalStyle,
    voiceProfiles,
  ]);

  useEffect(() => {
    return registerCoeSurfaceAdapter({
      surfaceId: 'music',
      actions: COE_MUSIC_ACTIONS,
      contextProvider: (base) => ({
        ...base,
        surfaceLabel: 'Music Studio',
        selectedItem: selectedSong
          ? { kind: 'song', id: selectedSong.id, label: selectedSong.title }
          : null,
        userSelection: lyrics.trim() ? lyrics.trim().slice(0, 1200) : null,
        safeSummary: buildCoeMusicSafeSummary(coeMusicSnapshot),
        availableActions: COE_MUSIC_ACTIONS,
        lastError: createError || (engineStatus === 'error' ? engineMsg : null),
        metadata: {
          ...base.metadata,
          music: coeMusicSnapshot,
          lyricsLength: lyrics.trim().length,
          stylesLength: styles.trim().length,
        },
      }),
      actionHandlers: {
        'music.draft_lyrics': (request, context) => {
          const draft = String(request.input?.lyrics ?? request.input?.draft ?? '').trim();
          if (!draft) {
            return {
              status: 'unavailable',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: 'COE needs generated lyric text before Music Studio can place it in the Lyrics field.',
              nextSteps: ['Ask the selected COE Brain to draft lyrics, then apply the returned draft.'],
            };
          }
          const status = applyMusicDraft('lyrics', draft, 'COE', request.confirmed === true);
          if (status === 'needs_confirmation') {
            return {
              status: 'needs_approval',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: 'COE prepared lyrics but needs confirmation before replacing existing lyrics.',
              needsApprovalReason: 'The Lyrics field already contains user text.',
            };
          }
          return {
            status: status === 'applied' ? 'success' : 'failed',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: status === 'applied' ? 'Lyrics draft placed in Music Studio.' : 'No lyrics draft was applied.',
          };
        },
        'music.revise_lyrics': (request, context) => {
          const draft = String(request.input?.lyrics ?? request.input?.draft ?? '').trim();
          if (!draft) {
            return {
              status: 'unavailable',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: 'COE needs revised lyric text before replacing the current Lyrics field.',
            };
          }
          const status = applyMusicDraft('lyrics', draft, 'COE revision', request.confirmed === true);
          return {
            status: status === 'applied' ? 'success' : 'needs_approval',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: status === 'applied'
              ? 'Revised lyrics placed in Music Studio.'
              : 'COE needs confirmation before replacing the current lyrics.',
            needsApprovalReason: status === 'needs_confirmation' ? 'The Lyrics field already contains user text.' : undefined,
          };
        },
        'music.suggest_styles': (request, context) => {
          const styleDraft = String(request.input?.styles ?? request.input?.stylePrompt ?? '').trim();
          if (styleDraft) {
            const status = applyMusicDraft('styles', styleDraft, 'COE style suggestion', request.confirmed === true);
            return {
              status: status === 'applied' ? 'success' : 'needs_approval',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: status === 'applied'
                ? 'Style suggestion placed in Music Studio.'
                : 'COE needs confirmation before replacing the current Styles field.',
              needsApprovalReason: status === 'needs_confirmation' ? 'The Styles field already contains user text.' : undefined,
            };
          }
          setAiInput(buildCoeMusicDraftPrompt('suggest_styles', request.intent ?? 'Suggest styles for this song.', coeMusicSnapshot));
          setCoeMusicNotice('COE prepared a style suggestion prompt. Press the Lyrics AI send button to draft styles.');
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'Style suggestion prompt prepared in Music Studio.',
          };
        },
        'music.suggest_title': (request, context) => {
          const titleDraft = String(request.input?.title ?? '').trim();
          if (titleDraft) {
            const status = applyMusicDraft('title', titleDraft, 'COE title suggestion', request.confirmed === true);
            return {
              status: status === 'applied' ? 'success' : 'needs_approval',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: status === 'applied'
                ? 'Title suggestion placed in Music Studio.'
                : 'COE needs confirmation before replacing the current title.',
              needsApprovalReason: status === 'needs_confirmation' ? 'The Song Title field already contains user text.' : undefined,
            };
          }
          setAiInput(buildCoeMusicDraftPrompt('suggest_title', request.intent ?? 'Suggest song titles.', coeMusicSnapshot));
          setCoeMusicNotice('COE prepared a title suggestion prompt. Press the Lyrics AI send button to draft title ideas.');
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'Title suggestion prompt prepared in Music Studio.',
          };
        },
        'music.explain_backend_failure': (request, context) => ({
          status: 'success',
          actionId: request.actionId,
          surfaceId: context.surfaceId,
          message: buildCoeMusicBackendFailureExplanation(coeMusicSnapshot),
          output: { engineStatus, engineMsg, createError },
        }),
        'music.start_generation': async (request, context) => {
          if (isCreating) {
            return {
              status: 'blocked',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: 'Music generation is already running.',
            };
          }
          if (request.confirmed !== true) {
            setCoeMusicNotice('COE can start Create Track only after you confirm. Press Create Track yourself when ready.');
            return {
              status: 'needs_approval',
              actionId: request.actionId,
              surfaceId: context.surfaceId,
              message: 'COE needs confirmation before starting music generation.',
              needsApprovalReason: 'Create Track may start the local audio engine, use significant compute, and create audio files.',
            };
          }
          await handleCreate();
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'Music generation started through the confirmed Create Track flow.',
          };
        },
      },
    });
  }, [
    applyMusicDraft,
    coeMusicSnapshot,
    createError,
    engineMsg,
    engineStatus,
    handleCreate,
    isCreating,
    lyrics,
    selectedSong,
    styles,
  ]);

  useEffect(() => {
    const handleCoeCapabilityHandoff = (event: Event) => {
      const detail = (event as CustomEvent<CoeCapabilityDecisionSummary>).detail;
      if (!detail || detail.path !== 'delegate' || detail.primarySurfaceId !== 'music') return;

      let kind = classifyCoeMusicRequest(detail.originalUserIntent);
      if (detail.taskType === 'music_creation' && kind === 'unknown') kind = 'draft_lyrics';
      if (kind === 'unknown') kind = 'ask_music_state';

      const prompt = buildCoeMusicDraftPrompt(kind, detail.originalUserIntent, coeMusicSnapshot);
      if (kind === 'explain_backend_failure') {
        setAiMessages(prev => [
          ...prev,
          { role: 'assistant', content: prompt },
        ]);
        setCoeMusicNotice(`${detail.capabilityName ?? 'COE'} explained the current Music backend state without starting generation.`);
        return;
      }

      setAiInput(prompt);
      setCoeMusicNotice(
        kind === 'start_generation'
          ? `${detail.capabilityName ?? 'COE'} prepared a Create Track checklist. Review the settings, then press Create Track yourself when ready.`
          : `${detail.capabilityName ?? 'COE'} prepared a Music draft prompt. Press the Lyrics AI send button, then use Copy to Lyrics/Styles after reviewing the draft.`,
      );
    };

    window.addEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
    return () => window.removeEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
  }, [coeMusicSnapshot]);

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="ms-root">

      {/* ── Left Panel ── */}
      <aside className="ms-left">
        <div className="ms-left-scroll">
          {(coeMusicNotice || pendingMusicDraft) && (
            <div className="ms-coe-banner" data-testid="music-coe-banner">
              <div className="ms-coe-banner-head">
                <span className="ms-coe-pill">COE</span>
                <span>{pendingMusicDraft ? `${pendingMusicDraft.source} needs confirmation` : 'Music draft ready'}</span>
              </div>
              <div className="ms-coe-banner-body">
                {pendingMusicDraft
                  ? `${pendingMusicDraft.reason} Target: ${musicDraftLabel(pendingMusicDraft.target)}.`
                  : coeMusicNotice}
              </div>
              <div className="ms-coe-banner-actions">
                {pendingMusicDraft && (
                  <button className="ms-coe-apply-btn" onClick={applyPendingMusicDraft}>
                    Replace {musicDraftLabel(pendingMusicDraft.target)}
                  </button>
                )}
                <button
                  className="ms-coe-dismiss-btn"
                  onClick={() => { setCoeMusicNotice(''); setPendingMusicDraft(null); }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* AI Generator */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">✦</span>
              <span>{t('music.lyricsAi', 'Lyrics AI')}</span>
              <div className="ms-lyrics-backend-picker">
                <select
                  className="ms-lyrics-backend-select"
                  value={lyricsBackend === 'ollama' ? `ollama:${selectedOllamaModel}` : 'engine'}
                  onChange={e => {
                    const v = e.target.value;
                    if (v === 'engine') { setLyricsBackend('engine'); }
                    else { setLyricsBackend('ollama'); setSelectedOllamaModel(v.slice(7)); }
                  }}
                  title={t('music.aiModelPickerTitle', 'Choose which AI model writes lyrics')}
                >
                  <option value="engine">{t('music.aceStepQwen', 'ACE-Step Qwen')}</option>
                  {ollamaModels.map(m => (
                    <option key={m} value={`ollama:${m}`}>{m}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="ms-chat-messages">
              {aiMessages.length === 0 && (
                <div className="ms-chat-empty">
                  {lyricsBackend === 'ollama' && selectedOllamaModel
                    ? <><strong>{selectedOllamaModel}</strong> {t('music.ollamaReady', 'ready — no engine download needed')}</>
                    : engineStatus === 'ready'
                      ? <>{t('music.engineReadyForLyrics', 'Music engine loaded — Qwen 2.5 ready for lyrics')}</>
                      : ollamaModels.length > 0
                        ? <>{t('music.selectOllamaHint', 'Select an Ollama model above for instant lyrics, or load the engine below')}</>
                        : <>{t('music.installOllamaHint', 'Install')} <strong>Ollama</strong> {t('music.installOllamaHint2', 'for instant lyrics, or load the music engine below')}</>
                  }
                  <br />
                  <span style={{ fontSize: 11, opacity: 0.5 }}>{t('music.aiEmptyExample', 'e.g. "Write a sad song about leaving home"')}</span>
                </div>
              )}
              {aiMessages.map((msg, i) => (
                <div key={i} className={`ms-chat-msg ms-chat-msg--${msg.role}`}>
                  {msg.role === 'user'
                    ? <span className="ms-chat-user-text">{msg.content}</span>
                    : (
                      <div>
                        <pre className="ms-chat-ai-text">
                          {msg.content}
                          {msg.streaming && <span className="ms-cursor">▋</span>}
                        </pre>
                        {!msg.streaming && msg.content && (
                          <div className="ms-chat-copy-row">
                            <button className="ms-copy-btn" onClick={() => handleCopyAiDraft('lyrics', msg.content)}>{t('music.copyToLyrics', 'Copy to Lyrics')}</button>
                            <button className="ms-copy-btn" onClick={() => handleCopyAiDraft('styles', msg.content.split('\n')[0].slice(0, 150))}>{t('music.copyToStyles', 'Copy to Styles')}</button>
                          </div>
                        )}
                      </div>
                    )
                  }
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>

            <div className="ms-chat-input-row">
              <textarea
                className="ms-chat-input"
                placeholder={t('music.aiInputPlaceholder', 'Write lyrics for…  /  Suggest styles for…')}
                value={aiInput}
                onChange={e => setAiInput(e.target.value)}
                onKeyDown={handleAiKeyDown}
                rows={2}
                disabled={isGenerating}
              />
              {isGenerating ? (
                <button className="ms-chat-cancel" onClick={handleCancelAi} title="Cancel (Esc)">
                  ✕
                </button>
              ) : (
                <button
                  className="ms-chat-send"
                  onClick={handleAiSend}
                  disabled={!aiInput.trim()}
                >
                  ↑
                </button>
              )}
            </div>
          </div>

          {/* Lyrics */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">♩</span>
              <span>{t('music.lyrics', 'Lyrics')}</span>
              {lyrics && <button className="ms-clear-btn" onClick={() => setLyrics('')}>{t('common.clear', 'Clear')}</button>}
            </div>
            <textarea
              className="ms-field-textarea"
              placeholder={t('music.lyricsPlaceholder', 'Write some lyrics or leave blank — the AI will generate them when you Create')}
              value={lyrics}
              onChange={e => setLyrics(e.target.value)}
              rows={8}
            />
          </div>

          {/* Styles */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">◈</span>
              <span>{t('music.styles', 'Styles')}</span>
              {styles && <button className="ms-clear-btn" onClick={() => setStyles('')}>{t('common.clear', 'Clear')}</button>}
            </div>
            <textarea
              className="ms-field-textarea ms-styles-textarea"
              placeholder={t('music.stylesPlaceholder', 'soulful melody, city funk, lush synths, britpop…')}
              value={styles}
              onChange={e => setStyles(e.target.value)}
              rows={2}
            />
            <div className="ms-style-chips">
              {STYLE_SUGGESTIONS.slice(0, 8).map(s => (
                <button
                  key={s}
                  className="ms-style-chip"
                  onClick={() => setStyles(prev => prev ? `${prev}, ${s}` : s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          {/* Music Details */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">♬</span>
              <span>{t('music.musicDetails', 'Music Details')}</span>
              <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--color-text-dim)' }}>{t('music.optional', 'Optional')}</span>
            </div>
            <div className="ms-details-row">
              <div className="ms-details-field">
                <label className="ms-details-label">{t('music.bpmLabel', 'BPM')}</label>
                <input
                  className="ms-details-input ms-details-input--bpm"
                  type="number" min={60} max={200} placeholder={t('music.autoPlaceholder', 'Auto')}
                  value={bpm}
                  onChange={e => setBpm(e.target.value)}
                />
              </div>
              <div className="ms-details-field ms-details-field--grow">
                <label className="ms-details-label">{t('music.keyLabel', 'Key')}</label>
                <select
                  className="ms-details-select"
                  value={songKey}
                  onChange={e => setSongKey(e.target.value)}
                >
                  <option value="">{t('music.autoOption', 'Auto')}</option>
                  <optgroup label={t('music.majorKey', 'Major')}>
                    {['C','G','D','A','E','B','F#','F','Bb','Eb','Ab','Db'].map(k => (
                      <option key={k} value={`${k} major`}>{k} {t('music.majorKey', 'Major')}</option>
                    ))}
                  </optgroup>
                  <optgroup label={t('music.minorKey', 'Minor')}>
                    {['A','E','B','F#','C#','G#','D','G','C','F','Bb','Eb'].map(k => (
                      <option key={k} value={`${k} minor`}>{k} {t('music.minorKey', 'Minor')}</option>
                    ))}
                  </optgroup>
                </select>
              </div>
            </div>
            <div className="ms-details-vocal-row">
              <span className="ms-details-label">{t('music.vocalsLabel', 'Vocals')}</span>
              <div className="ms-vocal-btns">
                {(['auto', 'vocals', 'instrumental'] as const).map(v => (
                  <button
                    key={v}
                    className={`ms-vocal-btn ${vocalStyle === v ? 'ms-vocal-btn--active' : ''}`}
                    onClick={() => setVocalStyle(v)}
                  >
                    {v === 'auto' ? t('music.vocalAuto', 'Auto') : v === 'vocals' ? `♪ ${t('music.vocalVocals', 'Vocals')}` : `♫ ${t('music.vocalInstrumental', 'Instrumental')}`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Genre Quick-Fill */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">◈</span>
              <span>{t('music.genre', 'Genre')}</span>
              <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--color-text-dim)' }}>{t('music.quickFill', 'Quick-fill')}</span>
            </div>
            <div className="ms-genre-chips">
              {GENRE_PRESETS.map(g => (
                <button
                  key={g.name}
                  className="ms-genre-chip"
                  onClick={() => handleGenrePreset(g)}
                  title={g.styles}
                >
                  {g.name}
                </button>
              ))}
            </div>
          </div>

          {/* Quality Controls */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">◉</span>
              <span>{t('music.outputQuality', 'Output Quality')}</span>
            </div>
            <div className="ms-quality-presets ms-quality-presets--4">
              {(Object.keys(QUALITY_CONFIG) as Quality[]).map(q => (
                <button
                  key={q}
                  className={`ms-quality-btn ${serviceConfig.quality === q ? 'ms-quality-btn--active' : ''}`}
                  onClick={() => { const c = { ...serviceConfig, quality: q }; setServiceConfig(c); saveService(c); }}
                >
                  <span className="ms-quality-label">{QUALITY_CONFIG[q].label}</span>
                  <span className="ms-quality-time">{QUALITY_CONFIG[q].time}</span>
                  {q !== 'draft' && q !== 'balanced' && (
                    <span className="ms-quality-candidates">{QUALITY_CONFIG[q].candidates}{t('music.multipleAttempts', '× takes')}</span>
                  )}
                </button>
              ))}
            </div>
            <div className="ms-guidance-row">
              <div className="ms-guidance-header">
                <span className="ms-guidance-title">{t('music.vocalStrength', 'Vocal Strength')}</span>
                <span className="ms-guidance-value">{serviceConfig.guidance.toFixed(1)}</span>
              </div>
              <input
                type="range"
                className="ms-guidance-slider"
                min={1} max={10} step={0.5}
                value={serviceConfig.guidance}
                onChange={e => { const c = { ...serviceConfig, guidance: Number(e.target.value) }; setServiceConfig(c); saveService(c); }}
              />
              <div className="ms-guidance-hints">
                <span>{t('music.subtleNatural', 'Subtle / Natural')}</span>
                <span>{t('music.strongPrecise', 'Strong / Precise')}</span>
              </div>
            </div>
          </div>

          {/* Song Duration */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">⏱</span>
              <span>{t('music.duration', 'Duration')}</span>
              <span style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 700, color: 'var(--color-accent)', fontVariantNumeric: 'tabular-nums' }}>
                {Math.floor(serviceConfig.duration / 60)}:{String(serviceConfig.duration % 60).padStart(2, '0')}
              </span>
            </div>
            <input
              type="range"
              className="ms-guidance-slider"
              min={30} max={240} step={15}
              value={serviceConfig.duration}
              onChange={e => { const c = { ...serviceConfig, duration: Number(e.target.value) }; setServiceConfig(c); saveService(c); }}
            />
            <div className="ms-guidance-hints">
              <span>0:30</span>
              <span>2:00</span>
              <span>4:00</span>
            </div>
          </div>

          {/* Sound Styles */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">✦</span>
              <span>{t('music.soundStyles', 'Sound Styles')}</span>
              <span className="ms-lora-v15-badge">{t('music.v15Only', 'v1.5 only')}</span>
            </div>
            {!serviceConfig.modelId.includes('v15') ? (
              <div className="ms-lora-v1-notice">
                {t('music.v15Required', 'Sound Styles require a v1.5 model — switch in the Hardware Guide below.')}
              </div>
            ) : (
              <>
                {/* Trained styles */}
                {soundStyles.length > 0 && (
                  <div className="ms-lora-list">
                    <button
                      className={`ms-lora-item ${!selectedStyleId && !loraPath ? 'ms-lora-item--active' : ''}`}
                      onClick={() => { setSelectedStyleId(null); setLoraPath(null); }}
                    >
                      ✕ {t('music.noStyle', 'None')}
                    </button>
                    {soundStyles.map(s => (
                      <div key={s.id} className="ms-lora-item-row">
                        <button
                          className={`ms-lora-item ms-lora-item--file ${selectedStyleId === s.id ? 'ms-lora-item--active' : ''}`}
                          onClick={() => {
                            if (selectedStyleId === s.id) { setSelectedStyleId(null); }
                            else { setSelectedStyleId(s.id); setLoraPath(null); }
                          }}
                          title={s.status === 'training' ? t('music.stillTraining', 'Still training…') : s.lora_dir || s.name}
                          disabled={s.status === 'training' || !s.lora_dir}
                        >
                          <span>{s.name}</span>
                          {s.status === 'training' && <span style={{ opacity: 0.6, marginLeft: 4 }}>⏳</span>}
                          {s.status === 'ready' && s.lora_dir && <span style={{ opacity: 0.5, marginLeft: 4, fontSize: 10 }}>{s.quality}</span>}
                        </button>
                        <button
                          className="ms-lora-delete-btn"
                          title={t('music.deleteStyle', 'Delete style')}
                          onClick={async () => {
                            await invoke('delete_sound_style', { styleId: s.id });
                            if (selectedStyleId === s.id) setSelectedStyleId(null);
                            await refreshSoundStyles();
                          }}
                        >✕</button>
                      </div>
                    ))}
                  </div>
                )}

                {soundStyles.length === 0 && (
                  <div className="ms-lora-v1-notice" style={{ marginBottom: 0 }}>
                    {t('music.noSoundStyles', 'No Sound Styles yet. Create one from your own audio!')}
                  </div>
                )}

                {/* Strength slider when a style or raw LoRA is active */}
                {(selectedStyleId || loraPath) && (
                  <div className="ms-guidance-row" style={{ marginTop: 8 }}>
                    <div className="ms-guidance-header">
                      <span className="ms-guidance-title">{t('music.styleStrength', 'Style Strength')}</span>
                      <span className="ms-guidance-value">{Math.round(loraScale * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      className="ms-guidance-slider"
                      min={0} max={1} step={0.05}
                      value={loraScale}
                      onChange={e => setLoraScale(Number(e.target.value))}
                    />
                    <div className="ms-guidance-hints"><span>{t('music.subtleStrength', 'Subtle')}</span><span>{t('music.fullStyle', 'Full style')}</span></div>
                  </div>
                )}

                {/* Create button */}
                <button
                  className="ms-lora-import-btn"
                  style={{ background: 'var(--color-accent)', color: '#fff', border: 'none' }}
                  onClick={() => setShowWizard(true)}
                >
                  ✦ {t('music.createOwnStyle', 'Create Your Own Sound Style')}
                </button>

                {/* Raw LoRA import for advanced users */}
                <details className="ms-lora-advanced">
                  <summary className="ms-lora-advanced-toggle">{t('music.advancedLoRA', 'Advanced: Raw LoRA files')}</summary>
                  <div className="ms-lora-advanced-body">
                    <div className="ms-lora-list" style={{ marginBottom: 6 }}>
                      {loras.length === 0 && (
                        <div style={{ fontSize: 11, color: 'var(--color-text-dim)', padding: '4px 0' }}>
                          {t('music.noLoRAsImported', 'No raw LoRA files imported')}
                        </div>
                      )}
                      {loras.map(l => (
                        <div key={l.filename} className="ms-lora-item-row">
                          <button
                            className={`ms-lora-item ms-lora-item--file ${loraPath === l.path ? 'ms-lora-item--active' : ''}`}
                            onClick={() => { setLoraPath(loraPath === l.path ? null : l.path); setSelectedStyleId(null); }}
                            title={l.path}
                          >
                            {l.filename.replace(/\.safetensors$/i, '')}
                          </button>
                          <button
                            className="ms-lora-delete-btn"
                            onClick={async () => {
                              await invoke('delete_lora', { filename: l.filename });
                              await refreshLoras();
                              if (loraPath === l.path) setLoraPath(null);
                            }}
                          >✕</button>
                        </div>
                      ))}
                    </div>
                    <button className="ms-lora-import-btn" onClick={handleImportLora} disabled={loraLoading}>
                      {loraLoading ? <><span className="ms-create-spinner" /> {t('music.importing', 'Importing…')}</> : t('music.importSafetensors', '+ Import .safetensors')}
                    </button>
                    <div className="ms-lora-sources">
                      <div className="ms-lora-sources-title">{t('music.huggingfaceLoRAs', 'HuggingFace LoRAs:')}</div>
                      {KNOWN_LORAS.map(l => (
                        <div key={l.repo} className="ms-lora-source-item">
                          <span className="ms-lora-source-name">{l.name}</span>
                          <button
                            className="ms-lora-source-copy"
                            onClick={() => navigator.clipboard.writeText(`https://huggingface.co/${l.repo}`)}
                          >{t('music.copy', 'Copy')}</button>
                        </div>
                      ))}
                    </div>
                  </div>
                </details>
              </>
            )}
          </div>

          {/* Voice Style */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">🎙</span>
              <span>{t('music.voiceStyle', 'Voice Style')}</span>
              <span style={{ fontSize: 10, color: 'var(--color-text-dim)', marginLeft: 'auto' }}>{t('music.optional', 'Optional')}</span>
            </div>
            <select
              className="ms-model-select"
              style={{ width: '100%', marginBottom: 4 }}
              value={selectedVoiceId ?? ''}
              onChange={e => setSelectedVoiceId(e.target.value || null)}
            >
              <option value="">{t('music.defaultVoice', '— None (default ACE-Step voice) —')}</option>
              {voiceProfiles.map(v => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
            </select>
            {voiceProfiles.length === 0 && (
              <div style={{ fontSize: 11, color: 'var(--color-text-dim)', marginTop: 2 }}>
                {t('music.addVoiceProfilesHint', 'Add voice profiles in the Voice tab')}
              </div>
            )}
          </div>

          {/* Song Title */}
          <div className="ms-section">
            <div className="ms-section-header">
              <span className="ms-section-icon">♪</span>
              <span>{t('music.songTitle', 'Song Title')}</span>
              <span style={{ fontSize: 10, color: 'var(--color-text-dim)', marginLeft: 'auto' }}>{t('music.optional', 'Optional')}</span>
            </div>
            <input
              className="ms-field-input"
              placeholder={t('music.untitledSong', 'Untitled Song')}
              value={songTitle}
              onChange={e => setSongTitle(e.target.value)}
            />
          </div>

          {isCreating && createStream && (
            <div className="ms-create-preview" ref={createPreviewRef}>
              <pre className="ms-create-preview-text">{createStream}<span className="ms-cursor">▋</span></pre>
            </div>
          )}

          {isCreating ? (
            <div>
              <div className="ms-create-phases">
                <span className={`ms-phase ${createPhase === 'starting' || createPhase === 'lyrics' ? 'ms-phase--active' : createPhase === 'audio' ? 'ms-phase--done' : ''}`}>
                  {createPhase === 'audio' ? '✓' : (createPhase === 'starting' || createPhase === 'lyrics') ? <span className="ms-create-spinner" /> : '1'}
                  {' '}{createPhase === 'lyrics' ? t('music.writingLyrics', 'Writing lyrics…') : t('music.startingModel', 'Starting model…')}
                </span>
                <span className="ms-phase-sep">→</span>
                <span className={`ms-phase ${createPhase === 'audio' ? 'ms-phase--active' : ''}`}>
                  {createPhase === 'audio' ? (genPct === null ? <span className="ms-create-spinner" /> : null) : '2'}{' '}
                  {createPhase === 'audio' && genPct !== null ? (
                    <span className="ms-gen-progress">
                      <span className="ms-gen-progress-bar">
                        <span className="ms-gen-progress-fill" style={{ width: `${genPct}%` }} />
                      </span>
                      <span className="ms-gen-progress-label">
                        {genPct < 100
                          ? `${genPct}%${genCandidate ? ` · Take ${genCandidate.n}/${genCandidate.of}` : ''}`
                          : t('music.mastering', 'Mastering…')}
                      </span>
                    </span>
                  ) : (audioStatus || t('music.generatingAudio', 'Generating audio…'))}
                </span>
              </div>
              <button className="ms-create-btn ms-create-btn--cancel" onClick={handleCancelCreate}>
                ✕ {t('music.cancel', 'Cancel')}
              </button>
            </div>
          ) : (
            <button
              className="ms-create-btn"
              onClick={handleCreate}
            >
              <span>♫</span> {t('music.createTrack', 'Create Track')}
            </button>
          )}

          {createError && <ErrorPanel error={createError} onDismiss={() => setCreateError(null)} />}

          <div className="ms-create-note">
            <span title="Lyrics and audio are both generated by the music server">{t('music.serviceCredit', 'Lyrics + Audio: ACE-Step')}</span>
            <span className="ms-create-note-sep">·</span>
            <button className="ms-service-link" onClick={() => setConnectOpen(true)}>
              {serviceConfig.endpoint.includes('localhost') ? t('music.serverConfig', 'Server ⚙') : t('music.hfConfig', 'HuggingFace ⚙')}
            </button>
          </div>
        </div>
      </aside>

      {/* ── Right Panel ── */}
      <main className="ms-main" style={{ display: 'flex', flexDirection: 'column' }}>
        <div className="ms-main-content">

        {/* Song detail viewer */}
        {selectedSong ? (
          <div className="ms-detail">
            <div className="ms-detail-header">
              <div
                className="ms-detail-cover"
                style={{ background: `linear-gradient(135deg, hsl(${selectedSong.coverHue},60%,28%), hsl(${(selectedSong.coverHue + 70) % 360},65%,18%))` }}
              />
              <div className="ms-detail-meta">
                <div className="ms-detail-title">{selectedSong.title}</div>
                {selectedSong.styles && <div className="ms-detail-styles">{selectedSong.styles}</div>}
                {selectedSong.score != null && (
                  <div className="ms-detail-score" title="Audio quality score (0–1)">
                    <span className="ms-detail-score-bar" style={{ width: `${Math.round(selectedSong.score * 100)}%` }} />
                    <span className="ms-detail-score-label">{t('music.qualityLabel', 'Quality')} {Math.round(selectedSong.score * 100)}%</span>
                  </div>
                )}
                {selectedSong.modelId && (
                  <div className="ms-detail-model-badge">
                    {MUSIC_MODELS.find(m => m.id === selectedSong.modelId)?.label ?? selectedSong.modelId}
                  </div>
                )}
              </div>
              <div className="ms-detail-actions">
                {selectedSong.audioPath && (
                  <button
                    className={`ms-detail-btn ${playingId === selectedSong.id && isPlaying ? 'ms-detail-btn--playing' : ''}`}
                    onClick={() => playSong(selectedSong)}
                  >
                    {playingId === selectedSong.id && isPlaying ? `⏸ ${t('music.pause', 'Pause')}` : `▶ ${t('music.play', 'Play')}`}
                  </button>
                )}
                <button className="ms-detail-btn" onClick={() => copyLyrics(selectedSong)}>
                  {copiedId === selectedSong.id ? `✓ ${t('music.copied', 'Copied')}` : t('music.copyLyrics', 'Copy Lyrics')}
                </button>
                {selectedSong.styles && (
                  <button className="ms-detail-btn" onClick={() => copyStyles(selectedSong)}>
                    {copiedStylesId === selectedSong.id ? `✓ ${t('music.copied', 'Copied')}` : t('music.copyStyles', 'Copy Styles')}
                  </button>
                )}
                {selectedSong.wavPath && (
                  <button
                    className="ms-detail-btn"
                    onClick={() => revealItemInDir(selectedSong.wavPath!).catch(e => console.error('reveal failed:', e))}
                    title={t('music.wavFolderTitle', 'Open folder — WAV + MP3 are saved here')}
                  >
                    {t('music.wavFolder', 'WAV + Folder')}
                  </button>
                )}
                {!selectedSong.wavPath && selectedSong.audioPath && (
                  <button
                    className="ms-detail-btn"
                    onClick={() => revealItemInDir(selectedSong.audioPath!).catch(e => console.error('reveal failed:', e))}
                    title={t('music.openFolderTitle', 'Open the folder containing this song')}
                  >
                    {t('music.openFolder', 'Open Folder')}
                  </button>
                )}
                <button
                  className="ms-detail-btn"
                  onClick={() => { setLyrics(selectedSong.lyrics); setStyles(selectedSong.styles); setSongTitle(selectedSong.title); }}
                >
                  {t('music.edit', 'Edit')}
                </button>
                <button className="ms-detail-btn ms-detail-btn--back" onClick={() => setSelectedSongId(null)}>
                  ← {t('music.library', 'Library')}
                </button>
              </div>
            </div>
            <div className="ms-detail-lyrics">
              <LyricsView text={selectedSong.lyrics} />
            </div>
          </div>
        ) : (
          <>
            <div className="ms-main-header">
              <div>
                <h2 className="ms-main-title">{t('music.mySongs', 'My Songs')}</h2>
                <span className="ms-main-count">{songs.length} {t('music.trackCount', songs.length !== 1 ? 'tracks' : 'track')}</span>
              </div>
              {songs.length > 0 && (
                <button
                  className="ms-clear-library"
                  onClick={() => { setSongs([]); saveSongs([]); setSelectedSongId(null); }}
                >
                  {t('music.clearLibrary', 'Clear Library')}
                </button>
              )}
            </div>

            {songs.length === 0 ? (
              <div className="ms-empty-library">
                <div className="ms-empty-icon">♫</div>
                <div className="ms-empty-title">{t('music.noSongsYet', 'No songs yet')}</div>
                <div className="ms-empty-sub">
                  {t('music.noSongsHint', 'Use the AI Generator to write lyrics, add style tags, then hit')} <strong>{t('music.create', 'Create')}</strong>.<br />
                  {t('music.noSongsLocal', 'Your local model writes the final song — no internet required.')}
                </div>
              </div>
            ) : (
              <div className="ms-song-list">
                {songs.map(song => (
                  <div
                    key={song.id}
                    className={`ms-song-card ${selectedSongId === song.id ? 'ms-song-card--active' : ''}`}
                    onClick={() => setSelectedSongId(song.id)}
                  >
                    <div
                      className="ms-song-cover"
                      style={{ background: `linear-gradient(135deg, hsl(${song.coverHue},60%,28%), hsl(${(song.coverHue + 70) % 360},65%,18%))` }}
                    >
                      <span className="ms-song-cover-icon">♫</span>
                    </div>
                    <div className="ms-song-info">
                      <div className="ms-song-title">{song.title}</div>
                      {song.styles && <div className="ms-song-styles">{song.styles}</div>}
                      <div className="ms-song-lyrics-preview">
                        {song.lyrics.replace(/^\[.+\]\n?/gm, '').split('\n').find(l => l.trim()) ?? ''}
                      </div>
                    </div>
                    <div className="ms-song-actions" onClick={e => e.stopPropagation()}>
                      {song.audioPath && (
                        <button
                          className={`ms-action-btn ${playingId === song.id && isPlaying ? 'ms-action-btn--active' : ''}`}
                          title={playingId === song.id && isPlaying ? t('music.pause', 'Pause') : t('music.play', 'Play')}
                          onClick={() => playSong(song)}
                        >
                          {playingId === song.id && isPlaying ? '⏸' : '▶'}
                        </button>
                      )}
                      <button
                        className="ms-action-btn"
                        title={t('music.copyLyrics', 'Copy lyrics')}
                        onClick={() => copyLyrics(song)}
                      >
                        {copiedId === song.id ? '✓' : '⎘'}
                      </button>
                      <button
                        className="ms-action-btn ms-action-btn--delete"
                        title={t('music.removeTitle', 'Remove')}
                        onClick={() => {
                          const updated = songs.filter(s => s.id !== song.id);
                          setSongs(updated);
                          saveSongs(updated);
                          if (selectedSongId === song.id) setSelectedSongId(null);
                          if (playingId === song.id) { setPlayingId(null); setIsPlaying(false); }
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        </div>{/* /ms-main-content */}

        {/* ── VRAM Guide + Model Selector ── */}
        <VramGuide
          config={serviceConfig}
          initialGpus={initialGpus}
          onModelChange={(id) => {
            const c = { ...serviceConfig, modelId: id };
            setServiceConfig(c);
            saveService(c);
            setEngineStatus('idle');
            setEngineMsg('');
            setModelCached(null);
          }}
        />
      </main>

      {/* ── Hidden audio element ── */}
      <audio
        ref={audioRef}
        src={audioSrc ?? undefined}
        onTimeUpdate={() => {
          const a = audioRef.current;
          if (!a || !a.duration) return;
          setCurrentTime(a.currentTime);
          setProgress((a.currentTime / a.duration) * 100);
        }}
        onEnded={() => setIsPlaying(false)}
        onLoadedMetadata={() => { if (audioRef.current) setAudioDuration(audioRef.current.duration); }}
        style={{ display: 'none' }}
      />

      {/* ── Player bar ── */}
      {playingId && audioSrc && (() => {
        const song = songs.find(s => s.id === playingId);
        return (
          <div className="ms-player-bar">
            <button
              className="ms-player-play"
              onClick={() => {
                const a = audioRef.current;
                if (!a) return;
                if (isPlaying) { a.pause(); setIsPlaying(false); }
                else { a.play(); setIsPlaying(true); }
              }}
            >
              {isPlaying ? '⏸' : '▶'}
            </button>
            <div className="ms-player-info">
              <span className="ms-player-title">{song?.title ?? t('music.nowPlaying', 'Now Playing')}</span>
              <div className="ms-player-progress-row">
                <input
                  type="range"
                  className="ms-player-progress"
                  min={0} max={100} value={progress}
                  onChange={e => {
                    const a = audioRef.current;
                    if (!a) return;
                    a.currentTime = (Number(e.target.value) / 100) * a.duration;
                    setProgress(Number(e.target.value));
                  }}
                />
                <span className="ms-player-time">{fmtDuration(currentTime)} / {fmtDuration(audioDuration)}</span>
              </div>
            </div>
            <button className="ms-player-close" onClick={() => {
              audioRef.current?.pause();
              setPlayingId(null); setIsPlaying(false); setAudioSrc(null);
            }}>✕</button>
          </div>
        );
      })()}

      {/* ── Audio service config dialog ── */}
      {connectOpen && (
        <AudioServiceDialog
          config={serviceConfig}
          onSave={setServiceConfig}
          onClose={() => setConnectOpen(false)}
        />
      )}

      {/* ── Sound Style Wizard ── */}
      {showWizard && (
        <SoundStyleWizard
          onClose={async (newStyle) => {
            setShowWizard(false);
            await refreshSoundStyles();
            if (newStyle) {
              // Auto-select the newly created style
              setSelectedStyleId(newStyle.id);
              setLoraPath(null);
            }
          }}
        />
      )}

      {/* ── Engine Status Panel (right column) ── */}
      <aside className="ms-engine-aside">
        <div className="ms-engine-aside-header">
          <span className="ms-engine-aside-icon">🎵</span>
          <span className="ms-engine-aside-title">{t('music.engineTitle', 'Music Engine')}</span>
          {engineStatus === 'ready' && <span className="ms-engine-aside-badge ms-engine-aside-badge--ready">● {t('music.engineReady', 'Ready')}</span>}
          {engineStatus === 'loading' && <span className="ms-engine-aside-badge ms-engine-aside-badge--loading">● {t('music.engineActive', 'Active')}</span>}
          {engineStatus === 'error' && <span className="ms-engine-aside-badge ms-engine-aside-badge--error">● {t('music.engineError', 'Error')}</span>}
          {engineStatus === 'idle' && <span className="ms-engine-aside-badge ms-engine-aside-badge--idle">● {t('music.engineNotLoaded', 'Not loaded')}</span>}
        </div>

        <div className="ms-engine-aside-body">
          {/* Model info */}
          <div className="ms-engine-aside-model">
            <span className="ms-engine-aside-model-label">{t('music.selectedModel', 'Selected model')}</span>
            <span className="ms-engine-aside-model-name">
              {MUSIC_MODELS.find(m => m.id === serviceConfig.modelId)?.label ?? serviceConfig.modelId}
            </span>
            <span className="ms-engine-aside-model-size">
              ~{MODEL_SIZE_GB[serviceConfig.modelId] ?? '?'} GB · {MUSIC_MODELS.find(m => m.id === serviceConfig.modelId)?.vram ?? ''} VRAM
            </span>
          </div>

          {/* Status content */}
          {engineStatus === 'idle' && (
            <div className="ms-engine-aside-idle">
              {modelCached === null && (
                <p className="ms-engine-aside-desc">{t('music.checkingCache', 'Checking local cache...')}</p>
              )}
              {modelCached === true && (
                <p className="ms-engine-aside-desc">
                  {t('music.cachedLocally', 'Model weights are cached locally — engine will start in seconds, no download needed.')}
                </p>
              )}
              {modelCached === false && (
                <p className="ms-engine-aside-desc">
                  {t('music.firstRunMsg', 'First run: model weights (~{{size}} GB) will download from HuggingFace. Subsequent starts take seconds.').replace('{{size}}', String(MODEL_SIZE_GB[serviceConfig.modelId] ?? '?'))}
                </p>
              )}
              <button className="ms-engine-aside-load-btn" onClick={() => handleLoadEngine()}>
                {modelCached === false
                  ? t('music.downloadLoadBtn', '⬇ Download & Load (~{{size}} GB)').replace('{{size}}', String(MODEL_SIZE_GB[serviceConfig.modelId] ?? '?'))
                  : t('music.loadEngine', '▶ Load Engine')}
              </button>
              <p className="ms-engine-aside-hint">{t('music.autoLoadHint', 'Or just hit Create Track — it will load automatically.')}</p>
            </div>
          )}

          {engineStatus === 'loading' && (
            <div className="ms-engine-aside-loading">
              <div className="ms-engine-aside-progress-row">
                <span className="ms-engine-aside-spinner" />
                <span className="ms-engine-aside-progress-msg">{engineMsg || t('music.startingEngine', 'Starting engine...')}</span>
              </div>
              <div className="ms-engine-aside-progress-bar">
                <div className="ms-engine-aside-progress-bar-fill" />
              </div>
              <p className="ms-engine-aside-desc">
                {engineMsg?.includes('HuggingFace') || engineMsg?.includes('Download') || engineMsg?.includes('download')
                  ? t('music.downloadingWeights', 'Downloading model weights — this only happens once. Cached locally after first run.')
                  : t('music.loadingIntoVram', 'Loading model into VRAM — takes 15-60 seconds depending on model size.')}
              </p>
            </div>
          )}

          {engineStatus === 'ready' && (
            <div className="ms-engine-aside-ready">
              <div className="ms-engine-aside-ready-row">
                <span className="ms-engine-ready-dot" />
                <span>{t('music.readyToGenerate', 'Engine loaded and ready to generate.')}</span>
              </div>
              <button className="ms-engine-aside-change-btn" onClick={() => { setEngineStatus('idle'); setEngineMsg(''); }}>
                {t('music.switchModel', 'Switch model')}
              </button>
            </div>
          )}

          {engineStatus === 'error' && (
            <div className="ms-engine-aside-error">
              <p className="ms-engine-aside-error-msg">{engineMsg}</p>
              <p className="ms-engine-aside-desc">
                {t('music.engineErrorDesc', 'Check your internet connection — model weights (~{{size}} GB) download from HuggingFace on first run.').replace('{{size}}', String(MODEL_SIZE_GB[serviceConfig.modelId] ?? '?'))}
              </p>
              <button className="ms-engine-aside-load-btn" onClick={() => handleLoadEngine()}>
                {t('music.retry', '↺ Retry')}
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
