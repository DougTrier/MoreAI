// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * VoiceWorkspace.tsx — Voice Studio
 * ===================================
 * Three features live here:
 *
 * 1. Extract Vocals (Gate 13.1) — separates clean vocals from any music file
 *    using audio-separator (MDX-Net / RoFormer). All processing is local;
 *    model weights download once on first use then work offline (AI-13).
 *
 * 2. Voice Library — named voice profiles backed by a reference audio clip.
 *    Profiles are stored in AppData and selectable in the Music tab as
 *    ACE-Step reference_audio_path conditioning.
 *
 * 3. Train Voice Model (Gate 13.2) — builds a HuBERT + FAISS kNN voice
 *    model from reference audio clips. Used by Gate 13.3 (voice conversion)
 *    to map any audio's phonemes to the target speaker's voice. No fairseq
 *    required — works on Python 3.12 with transformers + faiss-cpu.
 *
 * -- TAURI COMMANDS --
 *   extract_vocals               — start a vocal isolation job
 *   get_extract_progress         — poll extraction progress JSON
 *   cancel_extract               — write cancel sentinel + kill process
 *   list_cached_vocal_models     — which model weights are already cached
 *   list_voice_profiles          — load saved profiles
 *   save_voice_profile           — copy audio + write profile.json
 *   delete_voice_profile         — remove profile directory
 *   get_voice_profiles_dir       — resolve AppData/voice_profiles path
 *   train_voice_model            — start HuBERT feature extraction job
 *   get_train_progress           — poll training progress JSON
 *   cancel_train                 — write cancel sentinel + kill process
 *   list_trained_voice_models    — list completed voice models
 *   delete_trained_voice_model   — remove voice model directory
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { convertFileSrc } from '@tauri-apps/api/core';
import { open as dialogOpen } from '@tauri-apps/plugin-dialog';
import { useTranslation } from '../i18n';
import type { CoeCapabilityDecisionSummary } from '../lib/coeCapabilityRegistry';
import { registerCoeSurfaceAdapter } from '../lib/coeSurfaceContract';
import {
  COE_VOICE_ACTIONS,
  buildCoeVoiceSafeSummary,
  formatSpellingForSpeech,
  formatSpellingForTts,
  parseCoeSpeechMode,
  type CoeSpeechMode,
  type CoeVoiceSnapshot,
} from '../lib/coeVoiceDocumentContract';
import './VoiceWorkspace.css';

// ── Model catalogue ───────────────────────────────────────────────────────────

interface VocalModel {
  filename: string;
  label:    string;
  arch:     string;
  sdr:      number;
  sizeMb:   number;
  note:     string;
  badge?:   string;
}

const VOCAL_MODELS: VocalModel[] = [
  {
    filename: 'vocals_mel_band_roformer.ckpt',
    label:    'Mel-Band RoFormer',
    arch:     'Mel-Band RoFormer',
    sdr:      12.60,
    sizeMb:   448,
    note:     'Best quality-to-size ratio. No hollow artifacts. Recommended for most users.',
    badge:    'RECOMMENDED',
  },
  {
    filename: 'melband_roformer_big_beta4.ckpt',
    label:    'Mel-Band RoFormer Big',
    arch:     'Mel-Band RoFormer',
    sdr:      12.52,
    sizeMb:   1000,
    note:     'Larger model capacity. Marginal gains on complex arrangements.',
  },
  {
    filename: 'mel_band_roformer_kim_ft_unwa.ckpt',
    label:    'Mel-Band RoFormer (Fine-Tuned)',
    arch:     'Mel-Band RoFormer',
    sdr:      12.44,
    sizeMb:   950,
    note:     'Community fine-tune with broad genre coverage.',
  },
  {
    filename: 'model_bs_roformer_ep_368_sdr_12.9628.ckpt',
    label:    'BS-RoFormer EP-368',
    arch:     'BS-RoFormer',
    sdr:      12.10,
    sizeMb:   1400,
    note:     'Band-Split transformer. SDX23 competition model. Extremely clean separation.',
    badge:    'MAX QUALITY',
  },
  {
    filename: 'model_bs_roformer_ep_317_sdr_12.9755.ckpt',
    label:    'BS-RoFormer EP-317',
    arch:     'BS-RoFormer',
    sdr:      11.77,
    sizeMb:   1400,
    note:     'Earlier BS-RoFormer checkpoint. Excellent artifact-free output.',
  },
  {
    filename: 'htdemucs_ft.yaml',
    label:    'HTDemucs Fine-Tuned',
    arch:     'Demucs v4',
    sdr:      10.79,
    sizeMb:   800,
    note:     'Meta AI model. Natural, phase-coherent sound. Best for remixing multi-stems.',
  },
  {
    filename: 'MDX23C-8KFFT-InstVoc_HQ.ckpt',
    label:    'MDX23C InstVoc HQ',
    arch:     'MDX-Net',
    sdr:      10.56,
    sizeMb:   448,
    note:     'Aggressive vocal removal. Very clean instrumental output. Good for karaoke.',
  },
  {
    filename: 'Kim_Vocal_2.onnx',
    label:    'Kim Vocal 2',
    arch:     'MDX-Net ONNX',
    sdr:      10.18,
    sizeMb:   65,
    note:     'Tiny and fast. Good for older or lower-end hardware.',
    badge:    'FASTEST',
  },
];

const SDR_MIN = 10.0;
const SDR_MAX = 13.0;
const sdrPct  = (sdr: number) => Math.round(((sdr - SDR_MIN) / (SDR_MAX - SDR_MIN)) * 100);
const sdrColor = (sdr: number) =>
  sdr >= 12.4 ? 'var(--color-success)' :
  sdr >= 11.5 ? 'var(--color-accent)'  :
  sdr >= 10.5 ? 'var(--color-warning)' : 'var(--color-text-dim)';

function fmtSize(mb: number): string {
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`;
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface VoiceProfile {
  id:             string;
  name:           string;
  description:    string;
  tags:           string[];
  audio_filename: string;
  audio_path:     string;
  duration_secs:  number;
  created_at:     number;
}

interface ExtractProgress {
  phase:       string;
  percent:     number;
  message:     string;
  output_path: string | null;
  error:       string | null;
  log:         string | null;
}

interface VoiceModelInfo {
  name:          string;
  clip_count:    number;
  feature_count: number;
  feature_dim:   number;
  model_id:      string;
  created_at:    number;
  dir_path:      string;
}

interface TrainProgress {
  phase:   string;
  percent: number;
  message: string;
  error:   string | null;
  log:     string | null;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const VOICE_TAGS = [
  'male', 'female', 'non-binary',
  'deep', 'bass', 'baritone', 'tenor', 'soprano', 'alto',
  'raspy', 'smooth', 'breathy', 'powerful',
  'young', 'mature',
  'american', 'british', 'australian', 'southern',
];

const POLL_MS = 800;

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtDur(secs: number): string {
  if (!secs) return '';
  const m = Math.floor(secs / 60), s = Math.floor(secs % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function fmtDate(ts: number): string {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleDateString();
}

function voiceEmoji(tags: string[]): string {
  if (tags.includes('male'))   return '🎤';
  if (tags.includes('female')) return '🎙';
  return '🔊';
}

type RightView = 'welcome' | 'addVoice' | 'detail' | 'extract' | 'trainVoice' | 'modelDetail' | 'voiceChanger' | 'sfxGenerator';

interface CloneProgress {
  status: string;
  percent: number;
  audio_path: string | null;
  error: string | null;
}

interface SfxProgress {
  status: string;
  percent: number;
  output_paths: string[] | null;
  error: string | null;
}

interface VoiceChangerStartResponse {
  status: string;
  inference_backend: string;
  demo_mode: boolean;
  message: string;
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function VoiceWorkspace() {
  const { t } = useTranslation();
  const [profiles, setProfiles]     = useState<VoiceProfile[]>([]);
  const [selected, setSelected]     = useState<VoiceProfile | null>(null);
  const [rightView, setRightView]   = useState<RightView>('welcome');
  const [loading, setLoading]       = useState(true);

  // Add-form state
  const [formName,      setFormName]      = useState('');
  const [formDesc,      setFormDesc]      = useState('');
  const [formTags,      setFormTags]      = useState<string[]>([]);
  const [formAudioPath, setFormAudioPath] = useState('');
  const [formAudioSrc,  setFormAudioSrc]  = useState('');
  const [formError,     setFormError]     = useState('');
  const [saving,        setSaving]        = useState(false);

  // Extraction state
  const [extractInputPath,  setExtractInputPath]  = useState('');
  const [extractInputName,  setExtractInputName]  = useState('');
  const [extractRunning,    setExtractRunning]     = useState(false);
  const [extractProgress,   setExtractProgress]   = useState<ExtractProgress | null>(null);
  const extractPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Vocal model picker state
  const [selectedVocalModel,   setSelectedVocalModel]   = useState(VOCAL_MODELS[0].filename);
  const [modelPickerOpen,      setModelPickerOpen]      = useState(false);
  const [cachedVocalModels,    setCachedVocalModels]    = useState<Set<string>>(new Set());

  // Voice model training state (Gate 13.2)
  const [voiceModels,          setVoiceModels]          = useState<VoiceModelInfo[]>([]);
  const [selectedVoiceModel,   setSelectedVoiceModel]   = useState<VoiceModelInfo | null>(null);
  const [trainName,            setTrainName]            = useState('');
  const [trainFiles,           setTrainFiles]           = useState<string[]>([]);
  const [trainRunning,         setTrainRunning]         = useState(false);
  const [trainProgress,        setTrainProgress]        = useState<TrainProgress | null>(null);
  const trainPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Voice cloning state (Gate 13.4 / Phase 4A)
  const [cloneText,            setCloneText]            = useState('');
  const [cloneLanguage,        setCloneLanguage]        = useState('en');
  const [cloneRunning,         setCloneRunning]         = useState(false);
  const [cloneProgress,        setCloneProgress]        = useState<CloneProgress | null>(null);

  // Voice changer state (Phase 4B)
  const [changerInputId,       setChangerInputId]       = useState(-1);
  const [changerOutputId,      setChangerOutputId]      = useState(-1);
  const [audioInputs,          setAudioInputs]          = useState<{id:number, name:string}[]>([]);
  const [audioOutputs,         setAudioOutputs]         = useState<{id:number, name:string}[]>([]);
  const [audioDevicesLoading,  setAudioDevicesLoading]  = useState(false);
  const [audioDeviceError,     setAudioDeviceError]     = useState('');
  const [changerRunning,       setChangerRunning]       = useState(false);
  const [changerVoice,         setChangerVoice]         = useState('');
  const [changerDemoMessage,   setChangerDemoMessage]   = useState('');

  // SFX state (Phase 4C)
  const [sfxPrompt,            setSfxPrompt]            = useState('');
  const [sfxDuration,          setSfxDuration]          = useState(5);
  const [sfxVariations,        setSfxVariations]        = useState(1);
  const [sfxRunning,           setSfxRunning]           = useState(false);
  const [sfxProgress,          setSfxProgress]          = useState<SfxProgress | null>(null);
  const [coeVoiceNotice,       setCoeVoiceNotice]       = useState('');
  const [coeSpeechMode,        setCoeSpeechMode]        = useState<CoeSpeechMode>(() => {
    try { return parseCoeSpeechMode(localStorage.getItem('coe_speech_mode')); } catch { return 'normal'; }
  });

  const previewRef = useRef<HTMLAudioElement>(null);

  const coeVoiceSnapshot = useMemo<CoeVoiceSnapshot>(() => ({
    profileCount: profiles.length,
    selectedProfileName: selected?.name ?? null,
    selectedView: rightView,
    voiceModelCount: voiceModels.length,
    selectedVoiceModelName: selectedVoiceModel?.name ?? null,
    extractRunning,
    trainRunning,
    cloneRunning,
    sfxRunning,
    audioDeviceError: audioDeviceError || null,
    speechMode: coeSpeechMode,
  }), [
    audioDeviceError,
    cloneRunning,
    coeSpeechMode,
    extractRunning,
    profiles.length,
    rightView,
    selected?.name,
    selectedVoiceModel?.name,
    sfxRunning,
    trainRunning,
    voiceModels.length,
  ]);

  useEffect(() => {
    const onSpeechMode = (event: Event) => {
      setCoeSpeechMode(parseCoeSpeechMode((event as CustomEvent<{ mode?: unknown }>).detail?.mode, coeSpeechMode));
    };
    const onSpeechModeChanged = (event: Event) => {
      setCoeSpeechMode(parseCoeSpeechMode((event as CustomEvent<{ mode?: unknown }>).detail?.mode, coeSpeechMode));
    };
    window.addEventListener('coe:speech-mode', onSpeechMode);
    window.addEventListener('coe:speech-mode-changed', onSpeechModeChanged);
    return () => {
      window.removeEventListener('coe:speech-mode', onSpeechMode);
      window.removeEventListener('coe:speech-mode-changed', onSpeechModeChanged);
    };
  }, [coeSpeechMode]);

  useEffect(() => {
    return registerCoeSurfaceAdapter({
      surfaceId: 'voice',
      actions: COE_VOICE_ACTIONS,
      contextProvider: (base) => ({
        ...base,
        surfaceLabel: 'Voice Studio',
        selectedItem: selected
          ? { kind: 'voice_profile', id: selected.id, label: selected.name }
          : selectedVoiceModel
            ? { kind: 'voice_model', label: selectedVoiceModel.name, path: selectedVoiceModel.dir_path }
            : null,
        safeSummary: buildCoeVoiceSafeSummary(coeVoiceSnapshot),
        availableActions: COE_VOICE_ACTIONS,
        lastError: audioDeviceError || null,
        metadata: {
          ...base.metadata,
          voice: coeVoiceSnapshot,
        },
      }),
      actionHandlers: {
        'voice.ask_state': (request, context) => ({
          status: 'success',
          actionId: request.actionId,
          surfaceId: context.surfaceId,
          message: buildCoeVoiceSafeSummary(coeVoiceSnapshot),
        }),
        'voice.set_speech_mode': (request, context) => {
          const mode = parseCoeSpeechMode(request.input?.mode, 'normal');
          window.dispatchEvent(new CustomEvent('coe:speech-mode', { detail: { mode } }));
          setCoeVoiceNotice(`COE set DugBee speaking mode to ${mode}. This applies to every model or agent speaking through DugBee.`);
          return {
            status: 'success',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: `DugBee speaking mode set to ${mode}.`,
          };
        },
        'voice.spell_text': (request, context) => {
          const text = String(request.input?.text ?? request.intent ?? '').trim();
          setCoeVoiceNotice('COE routed spelling through DugBee spelling cadence.');
          if (text) window.dispatchEvent(new CustomEvent('coe:speak-text', { detail: { text: formatSpellingForTts(text), displayText: formatSpellingForSpeech(text), mode: 'spelling' } }));
          return {
            status: text ? 'success' : 'needs_approval',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: text ? 'Spelling request sent to DugBee.' : 'COE needs the word or phrase to spell.',
          };
        },
        'voice.transcribe_dictation': (request, context) => {
          setCoeVoiceNotice('COE routes dictated text cleanup and save-as-document work through Doc Creator so file writes require confirmation.');
          window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'doccreator' }));
          return {
            status: 'needs_approval',
            actionId: request.actionId,
            surfaceId: context.surfaceId,
            message: 'Dictation save work is governed by Doc Creator confirmation.',
            needsApprovalReason: 'Saving a transcript may create files and must be confirmed in Doc Creator.',
          };
        },
      },
    });
  }, [
    audioDeviceError,
    coeVoiceSnapshot,
    selected,
    selectedVoiceModel,
  ]);

  useEffect(() => {
    const handleCoeCapabilityHandoff = (event: Event) => {
      const detail = (event as CustomEvent<CoeCapabilityDecisionSummary>).detail;
      if (!detail || detail.path !== 'delegate' || detail.primarySurfaceId !== 'voice') return;
      setCoeVoiceNotice(
        detail.taskType === 'voice_work'
          ? `${detail.capabilityName ?? 'COE'} is using Voice Studio context. Review the current voice profile, model, and audio settings before starting jobs.`
          : 'COE routes dictation save work through Doc Creator so file writes require confirmation.',
      );
      if (detail.taskType === 'transcription') {
        window.dispatchEvent(new CustomEvent('navigate:tab', { detail: 'doccreator' }));
      }
    };
    window.addEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
    return () => window.removeEventListener('coe:capability-handoff', handleCoeCapabilityHandoff);
  }, []);

  // ── Profile loading ──────────────────────────────────────────────────────

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    try {
      const list = await invoke<VoiceProfile[]>('list_voice_profiles');
      setProfiles(list);
    } catch (e) {
      console.error('list_voice_profiles failed:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadVoiceModels = useCallback(async () => {
    try {
      const list = await invoke<VoiceModelInfo[]>('list_trained_voice_models');
      setVoiceModels(list);
    } catch (e) {
      console.error('list_trained_voice_models failed:', e);
    }
  }, []);

  useEffect(() => { loadProfiles(); }, [loadProfiles]);
  useEffect(() => { loadVoiceModels(); }, [loadVoiceModels]);

  useEffect(() => {
    invoke<string[]>('list_cached_vocal_models', {
      filenames: VOCAL_MODELS.map(m => m.filename),
    }).then(cached => setCachedVocalModels(new Set(cached))).catch(() => {});
  }, []);

  // ── Extraction polling ───────────────────────────────────────────────────

  const stopExtractPoll = useCallback(() => {
    if (extractPollRef.current) {
      clearInterval(extractPollRef.current);
      extractPollRef.current = null;
    }
  }, []);

  const startExtractPoll = useCallback(() => {
    stopExtractPoll();
    extractPollRef.current = setInterval(async () => {
      try {
        const prog = await invoke<ExtractProgress>('get_extract_progress');
        setExtractProgress(prog);
        if (prog.phase === 'done' || prog.phase === 'error' || prog.phase === 'cancelled') {
          stopExtractPoll();
          setExtractRunning(false);
        }
      } catch (e) {
        console.error('get_extract_progress failed:', e);
      }
    }, POLL_MS);
  }, [stopExtractPoll]);

  useEffect(() => () => stopExtractPoll(), [stopExtractPoll]);

  // ── Training polling (Gate 13.2) ─────────────────────────────────────────

  const stopTrainPoll = useCallback(() => {
    if (trainPollRef.current) {
      clearInterval(trainPollRef.current);
      trainPollRef.current = null;
    }
  }, []);

  const startTrainPoll = useCallback(() => {
    stopTrainPoll();
    trainPollRef.current = setInterval(async () => {
      try {
        const prog = await invoke<TrainProgress>('get_train_progress');
        setTrainProgress(prog);
        if (prog.phase === 'done' || prog.phase === 'error' || prog.phase === 'cancelled') {
          stopTrainPoll();
          setTrainRunning(false);
          if (prog.phase === 'done') loadVoiceModels();
        }
      } catch (e) {
        console.error('get_train_progress failed:', e);
      }
    }, POLL_MS);
  }, [stopTrainPoll, loadVoiceModels]);

  useEffect(() => () => stopTrainPoll(), [stopTrainPoll]);

  // ── Extraction handlers ──────────────────────────────────────────────────

  const handlePickExtractInput = async () => {
    try {
      const result = await dialogOpen({
        title:   'Select Music File to Extract Vocals From',
        filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aiff', 'aac'] }],
        multiple: false,
      });
      if (!result || typeof result !== 'string') return;
      setExtractInputPath(result);
      const base = result.split(/[\\/]/).pop() ?? '';
      setExtractInputName(base);
      setExtractProgress(null);
    } catch (e) {
      console.error('file picker error:', e);
    }
  };

  const handleStartExtract = async () => {
    if (!extractInputPath) return;
    setExtractRunning(true);
    setExtractProgress({ phase: 'starting', percent: 2, message: 'Starting…', output_path: null, error: null, log: null });
    try {
      await invoke('extract_vocals', { inputPath: extractInputPath, modelFile: selectedVocalModel });
      startExtractPoll();
    } catch (e) {
      setExtractRunning(false);
      setExtractProgress({ phase: 'error', percent: 0, message: 'Failed to start', output_path: null, error: String(e), log: null });
    }
  };

  const handleCancelExtract = async () => {
    try { await invoke('cancel_extract'); } catch {}
    stopExtractPoll();
    setExtractRunning(false);
    setExtractProgress(prev => prev ? { ...prev, phase: 'cancelled', message: 'Cancelled.' } : null);
  };

  const handleUseExtracted = (outputPath: string) => {
    setFormAudioPath(outputPath);
    setFormAudioSrc(convertFileSrc(outputPath));
    const base = outputPath.split(/[\\/]/).pop() ?? '';
    const stem = base.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ');
    if (!formName) setFormName(stem);
    setRightView('addVoice');
  };

  // ── Library handlers ─────────────────────────────────────────────────────

  const handleShowAdd = () => {
    setSelected(null);
    setFormName('');
    setFormDesc('');
    setFormTags([]);
    setFormAudioPath('');
    setFormAudioSrc('');
    setFormError('');
    setRightView('addVoice');
  };

  const handleSelectVoice = (p: VoiceProfile) => {
    setSelected(p);
    setRightView('detail');
    setCloneText('');
    setCloneProgress(null);
  };

  const handlePickAddAudio = async () => {
    try {
      const result = await dialogOpen({
        title:   'Select Reference Audio',
        filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a'] }],
        multiple: false,
      });
      if (!result || typeof result !== 'string') return;
      setFormAudioPath(result);
      setFormAudioSrc(convertFileSrc(result));
      if (!formName) {
        const base = result.split(/[\\/]/).pop() ?? '';
        const stem = base.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ');
        setFormName(stem);
      }
    } catch (e) {
      setFormError(String(e));
    }
  };

  const handleTagToggle = (tag: string) => {
    setFormTags(prev =>
      prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
    );
  };

  const handleSave = async () => {
    if (!formName.trim())  { setFormError('Name is required.');                    return; }
    if (!formAudioPath)    { setFormError('Please select a reference audio file.'); return; }
    setFormError('');
    setSaving(true);
    try {
      const profile = await invoke<VoiceProfile>('save_voice_profile', {
        name:            formName.trim(),
        description:     formDesc.trim(),
        tags:            formTags,
        sourceAudioPath: formAudioPath,
      });
      await loadProfiles();
      setSelected(profile);
      setRightView('detail');
    } catch (e) {
      setFormError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await invoke('delete_voice_profile', { id });
      setSelected(null);
      setRightView('welcome');
      await loadProfiles();
    } catch (e) {
      console.error('delete_voice_profile failed:', e);
    }
  };

  // ── Training handlers (Gate 13.2) ────────────────────────────────────────

  const handleShowTrainVoice = () => {
    setTrainName('');
    setTrainFiles([]);
    setTrainProgress(null);
    setRightView('trainVoice');
  };

  const handlePickTrainFiles = async () => {
    try {
      const result = await dialogOpen({
        title:   'Select Voice Reference Audio Clips',
        filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a'] }],
        multiple: true,
      });
      if (!result) return;
      const files = Array.isArray(result) ? result : [result];
      setTrainFiles(prev => {
        const combined = [...prev, ...files];
        const unique   = combined.filter((f, i) => combined.indexOf(f) === i);
        return unique;
      });
    } catch (e) {
      console.error('file picker error:', e);
    }
  };

  const handleRemoveTrainFile = (path: string) => {
    setTrainFiles(prev => prev.filter(f => f !== path));
  };

  const handleStartTrain = async () => {
    if (!trainName.trim() || trainFiles.length === 0) return;
    setTrainRunning(true);
    setTrainProgress({ phase: 'starting', percent: 2, message: 'Starting…', error: null, log: null });
    try {
      await invoke('train_voice_model', {
        name:       trainName.trim(),
        audioFiles: trainFiles,
      });
      startTrainPoll();
    } catch (e) {
      setTrainRunning(false);
      setTrainProgress({ phase: 'error', percent: 0, message: 'Failed to start', error: String(e), log: null });
    }
  };

  const handleCancelTrain = async () => {
    try { await invoke('cancel_train'); } catch {}
    stopTrainPoll();
    setTrainRunning(false);
    setTrainProgress(prev => prev ? { ...prev, phase: 'cancelled', message: 'Cancelled.' } : null);
  };

  const handleSelectVoiceModel = (m: VoiceModelInfo) => {
    setSelectedVoiceModel(m);
    setRightView('modelDetail');
  };

  const handleDeleteVoiceModel = async (name: string) => {
    try {
      await invoke('delete_trained_voice_model', { name });
      setSelectedVoiceModel(null);
      setRightView('welcome');
      await loadVoiceModels();
    } catch (e) {
      console.error('delete_trained_voice_model failed:', e);
    }
  };

  // ── Cloning handlers (Phase 4A) ──────────────────────────────────────────

  const handleStartClone = async () => {
    if (!selected || !cloneText.trim()) return;
    setCloneRunning(true);
    setCloneProgress({ status: 'Starting…', percent: 2, audio_path: null, error: null });

    const sessionId = `clone-${Date.now()}`;
    const unlistenProgress = await invoke<() => void>('plugin:event|listen', {
      event: `voice:progress:${sessionId}`,
      handler: (event: any) => {
        const payload = event.payload;
        setCloneProgress(prev => prev ? {
          ...prev,
          status: payload.status ?? 'Working…',
          percent: payload.step ? Math.min(100, Math.round((payload.step / payload.total) * 100)) : (prev.percent || 10)
        } : null);
      }
    }).catch(() => () => {});

    const unlistenDone = await invoke<() => void>('plugin:event|listen', {
      event: `voice:done:${sessionId}`,
      handler: (event: any) => {
        setCloneRunning(false);
        setCloneProgress({ status: 'Done', percent: 100, audio_path: event.payload.audio_path, error: null });
        unlistenProgress();
        unlistenDone();
        unlistenError();
      }
    }).catch(() => () => {});

    const unlistenError = await invoke<() => void>('plugin:event|listen', {
      event: `voice:error:${sessionId}`,
      handler: (event: any) => {
        setCloneRunning(false);
        setCloneProgress(prev => prev ? { ...prev, status: 'Error', error: event.payload.error } : null);
        unlistenProgress();
        unlistenDone();
        unlistenError();
      }
    }).catch(() => () => {});

    try {
      await invoke('generate_voice_clone', {
        sessionId,
        text: cloneText.trim(),
        profileId: selected.id,
        language: cloneLanguage
      });
    } catch (e) {
      setCloneRunning(false);
      setCloneProgress(prev => prev ? { ...prev, status: 'Failed', error: String(e) } : null);
      unlistenProgress();
      unlistenDone();
      unlistenError();
    }
  };

  const handleStopClone = async () => {
    try { await invoke('stop_voice_server'); } catch {}
    setCloneRunning(false);
    setCloneProgress(prev => prev ? { ...prev, status: 'Cancelled', error: 'User cancelled.' } : null);
  };

  // ── Voice Changer Handlers (Phase 4B) ────────────────────────────────────

  const handleLoadAudioDevices = async () => {
    setAudioDevicesLoading(true);
    setAudioDeviceError('');
    setChangerDemoMessage('');
    try {
      const devices = await invoke<{inputs: {id:number, name:string}[], outputs: {id:number, name:string}[]}>('get_audio_devices');
      setAudioInputs(devices.inputs);
      setAudioOutputs(devices.outputs);
      setChangerInputId(devices.inputs.length > 0 ? devices.inputs[0].id : -1);
      setChangerOutputId(devices.outputs.length > 0 ? devices.outputs[0].id : -1);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setAudioInputs([]);
      setAudioOutputs([]);
      setChangerInputId(-1);
      setChangerOutputId(-1);
      setAudioDeviceError(message || t('voice.audioDevicesUnavailable', 'Audio devices are unavailable.'));
      console.debug('Audio device scan unavailable:', e);
    } finally {
      setAudioDevicesLoading(false);
    }
  };

  const handleStartVoiceChanger = async () => {
    if (changerInputId < 0 || changerOutputId < 0) return;
    if (changerVoice.trim()) {
      const message = t(
        'voice.changerTargetUnavailableMsg',
        'Voice changer is demo-only in this build. Real RVC inference is not implemented, so target voices and presets cannot be applied.',
      );
      setChangerDemoMessage(message);
      alert(message);
      return;
    }
    try {
      setChangerDemoMessage(t('voice.changerDemoStartingMsg', 'Starting demo passthrough...'));
      const result = await invoke<VoiceChangerStartResponse>('start_voice_changer', {
        inputDeviceId: changerInputId,
        outputDeviceId: changerOutputId,
        voiceProfilePath: null,
        presetVoice: null,
      });
      setChangerRunning(true);
      setChangerDemoMessage(
        result.message ||
          t('voice.changerDemoActiveMsg', 'DEMO MODE: amplitude-only passthrough is active. No target voice is applied.'),
      );
    } catch (e) {
      console.error('start_voice_changer error:', e);
      const message = String(e);
      setChangerDemoMessage(message);
      alert(message);
    }
  };

  const handleStopVoiceChanger = async () => {
    try {
      await invoke('stop_voice_changer');
    } catch (e) {
      console.error('stop_voice_changer error:', e);
    } finally {
      setChangerRunning(false);
      setChangerDemoMessage('');
    }
  };

  // ── SFX Handlers (Phase 4C) ──────────────────────────────────────────────

  const handleStartSfx = async () => {
    if (!sfxPrompt.trim()) return;
    setSfxRunning(true);
    setSfxProgress({ status: 'Starting…', percent: 2, output_paths: null, error: null });

    const sessionId = `sfx-${Date.now()}`;
    const unlistenProgress = await invoke<() => void>('plugin:event|listen', {
      event: `sfx:progress:${sessionId}`,
      handler: (event: any) => {
        const payload = event.payload;
        setSfxProgress(prev => prev ? {
          ...prev,
          status: payload.status ?? 'Working…',
          percent: payload.step ? Math.min(100, Math.round((payload.step / payload.total) * 100)) : (prev.percent || 10)
        } : null);
      }
    }).catch(() => () => {});

    const unlistenDone = await invoke<() => void>('plugin:event|listen', {
      event: `sfx:done:${sessionId}`,
      handler: (event: any) => {
        setSfxRunning(false);
        setSfxProgress({ status: 'Done', percent: 100, output_paths: event.payload.output_paths, error: null });
        unlistenProgress();
        unlistenDone();
        unlistenError();
      }
    }).catch(() => () => {});

    const unlistenError = await invoke<() => void>('plugin:event|listen', {
      event: `sfx:error:${sessionId}`,
      handler: (event: any) => {
        setSfxRunning(false);
        setSfxProgress(prev => prev ? { ...prev, status: 'Error', error: event.payload.error || event.payload.msg } : null);
        unlistenProgress();
        unlistenDone();
        unlistenError();
      }
    }).catch(() => () => {});

    try {
      await invoke('generate_sfx', {
        sessionId,
        prompt: sfxPrompt.trim(),
        durationSecs: sfxDuration,
        variations: sfxVariations
      });
    } catch (e) {
      setSfxRunning(false);
      setSfxProgress(prev => prev ? { ...prev, status: 'Failed', error: String(e) } : null);
      unlistenProgress();
      unlistenDone();
      unlistenError();
    }
  };

  const handleStopSfx = async () => {
    try { await invoke('stop_sfx_server'); } catch {}
    setSfxRunning(false);
    setSfxProgress(prev => prev ? { ...prev, status: 'Cancelled', error: 'User cancelled.' } : null);
  };

  // ── Render ───────────────────────────────────────────────────────────────

  const extractDone = extractProgress?.phase === 'done' && !!extractProgress.output_path;
  const extractErr  = extractProgress?.phase === 'error';
  const trainDone   = trainProgress?.phase === 'done';
  const trainErr    = trainProgress?.phase === 'error';

  return (
    <div className="vs-root">

      {/* ── Left Panel ── */}
      <aside className="vs-left">
        <div className="vs-left-header">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="vs-left-title">
              <span className="vs-left-title-icon">🎙</span>
              {t('voice.studioTitle', 'Voice Studio')}
            </div>
            <button className="vs-add-btn" onClick={handleShowAdd}>{t('voice.addBtn', '+ Add')}</button>
          </div>
          <div className="vs-left-actions">
            <button
              className={`vs-tool-btn ${rightView === 'extract' ? 'vs-tool-btn--active' : ''}`}
              onClick={() => setRightView('extract')}
              title={t('voice.extractTitle', 'Extract vocals from a music file')}
            >
              {t('voice.extract', 'Extract')}
            </button>
            <button
              className={`vs-tool-btn ${rightView === 'trainVoice' ? 'vs-tool-btn--active' : ''}`}
              onClick={handleShowTrainVoice}
              title={t('voice.trainTitle', 'Build a voice model from audio clips')}
            >
              {t('voice.train', 'Train')}
            </button>
            {/* Voice Changer tab removed — RVC inference not yet implemented */}
            <button
              className={`vs-tool-btn ${rightView === 'sfxGenerator' ? 'vs-tool-btn--active' : ''}`}
              onClick={() => setRightView('sfxGenerator')}
              title={t('voice.sfxTitle', 'AI Sound FX Generator')}
            >
              {t('voice.soundFx', 'Sound FX')}
            </button>
          </div>
          {coeVoiceNotice && (
            <div
              data-testid="voice-coe-banner"
              style={{
                marginTop: 8,
                padding: '7px 9px',
                borderRadius: 8,
                border: '1px solid rgba(245,158,11,0.35)',
                background: 'rgba(245,158,11,0.09)',
                color: '#f8d38a',
                fontSize: 11,
                lineHeight: 1.35,
              }}
            >
              <strong style={{ color: '#fbbf24' }}>COE:</strong> {coeVoiceNotice}
              <button
                onClick={() => setCoeVoiceNotice('')}
                style={{ float: 'right', background: 'transparent', border: 'none', color: '#f8d38a', cursor: 'pointer' }}
                aria-label="Dismiss COE voice notice"
              >
                x
              </button>
            </div>
          )}
        </div>

        <div className="vs-library-scroll">
          {/* Voice Profiles */}
          <div className="vs-section-label">{t('voice.profilesLabel', 'Voice Profiles')}</div>
          {loading && (
            <div className="vs-empty">
              <div className="vs-empty-hint">{t('common.loading', 'Loading…')}</div>
            </div>
          )}
          {!loading && profiles.length === 0 && (
            <div className="vs-empty">
              <div className="vs-empty-icon">🎙</div>
              <div className="vs-empty-hint">{t('voice.noProfiles', 'No profiles yet. Upload a clip or extract vocals.')}</div>
            </div>
          )}
          {profiles.map(p => (
            <div
              key={p.id}
              className={`vs-voice-card ${selected?.id === p.id && rightView === 'detail' ? 'vs-voice-card--active' : ''}`}
              onClick={() => handleSelectVoice(p)}
            >
              <div className="vs-voice-avatar">{voiceEmoji(p.tags)}</div>
              <div className="vs-voice-meta">
                <div className="vs-voice-name">{p.name}</div>
                <div className="vs-voice-desc">
                  {p.description || p.tags.slice(0, 3).join(', ') || t('common.noDescription', 'No description')}
                </div>
              </div>
              {p.duration_secs > 0 && (
                <div className="vs-voice-dur">{fmtDur(p.duration_secs)}</div>
              )}
            </div>
          ))}

          {/* Voice Models (Gate 13.2) */}
          <div className="vs-section-label vs-section-label--spaced">{t('voice.modelsLabel', 'Voice Models')}</div>
          {voiceModels.length === 0 && (
            <div className="vs-empty">
              <div className="vs-empty-hint">
                {t('voice.noModelsYet', 'No voice models yet. Click')} <strong>Train</strong> {t('voice.toBuilOne', 'to build one.')}
              </div>
            </div>
          )}
          {voiceModels.map(m => (
            <div
              key={m.dir_path}
              className={`vs-voice-card ${selectedVoiceModel?.dir_path === m.dir_path && rightView === 'modelDetail' ? 'vs-voice-card--active' : ''}`}
              onClick={() => handleSelectVoiceModel(m)}
            >
              <div className="vs-voice-avatar vs-voice-avatar--model">🧠</div>
              <div className="vs-voice-meta">
                <div className="vs-voice-name">{m.name}</div>
                <div className="vs-voice-desc">
                  {m.clip_count} clip{m.clip_count !== 1 ? 's' : ''} · {m.feature_count.toLocaleString()} features
                </div>
              </div>
              <div className="vs-voice-dur">{fmtDate(m.created_at)}</div>
            </div>
          ))}
        </div>
      </aside>

      {/* ── Right Panel ── */}
      <main className="vs-right">

        {/* Extract Vocals View */}
        {rightView === 'extract' && (
          <>
            <div className="vs-panel-header">
              <span style={{ fontSize: 18 }}>🎵</span>
              <div className="vs-panel-title">{t('voice.extractPanelTitle', 'Extract Vocals from Music')}</div>
              <div className="vs-panel-subtitle">
                {t('voice.extractPanelSubtitle', 'Isolates clean vocals using MDX-Net / RoFormer. Model downloads once, then works fully offline.')}
              </div>
            </div>

            <div className="vs-panel-body">
              <div className="vs-form">

                <div className="vs-field">
                  <label className="vs-label">{t('voice.musicFileLabel', 'Music File')}</label>
                  <div
                    className={`vs-upload-zone ${extractInputPath ? 'vs-upload-zone--filled' : ''}`}
                    onClick={!extractRunning ? handlePickExtractInput : undefined}
                    style={extractRunning ? { cursor: 'default', opacity: 0.7 } : undefined}
                  >
                    <div className="vs-upload-icon">🎸</div>
                    {!extractInputPath ? (
                      <div className="vs-upload-hint">{t('voice.selectMusicFileHint', 'Click to select a music file (MP3, WAV, FLAC, M4A…)')}</div>
                    ) : (
                      <div className="vs-upload-filename">✓ {extractInputName}</div>
                    )}
                  </div>
                </div>

                {!extractRunning && (
                  <div className="vs-field">
                    <label className="vs-label">{t('voice.modelLabel', 'Separation Model')}</label>
                    <div className="vs-model-picker">
                      <button
                        className="vs-model-selected"
                        onClick={() => setModelPickerOpen(o => !o)}
                        type="button"
                      >
                        {(() => {
                          const m = VOCAL_MODELS.find(x => x.filename === selectedVocalModel) ?? VOCAL_MODELS[0];
                          return (
                            <>
                              <div className="vs-model-selected-left">
                                <span className="vs-model-selected-name">{m.label}</span>
                                <span className="vs-model-selected-arch">{m.arch}</span>
                              </div>
                              <div className="vs-model-selected-right">
                                <span className="vs-model-sdr-pill" style={{ color: sdrColor(m.sdr) }}>
                                  {m.sdr.toFixed(2)} SDR
                                </span>
                                {cachedVocalModels.has(m.filename)
                                  ? <span className="vs-model-ready-pill">{t('voice.modelReady', 'Ready')}</span>
                                  : <span className="vs-model-dl-pill">~{fmtSize(m.sizeMb)}</span>
                                }
                                <span className="vs-model-chevron">{modelPickerOpen ? '▲' : '▼'}</span>
                              </div>
                            </>
                          );
                        })()}
                      </button>

                      {modelPickerOpen && (
                        <div className="vs-model-list">
                          {VOCAL_MODELS.map(m => (
                            <button
                              key={m.filename}
                              className={`vs-model-option ${selectedVocalModel === m.filename ? 'vs-model-option--active' : ''}`}
                              onClick={() => { setSelectedVocalModel(m.filename); setModelPickerOpen(false); }}
                              type="button"
                            >
                              <div className="vs-model-option-row1">
                                <span className="vs-model-option-name">{m.label}</span>
                                {m.badge && <span className="vs-model-badge">{m.badge}</span>}
                                <span className="vs-model-option-sdr" style={{ color: sdrColor(m.sdr) }}>
                                  {m.sdr.toFixed(2)} SDR
                                </span>
                              </div>
                              <div className="vs-model-sdr-track">
                                <div
                                  className="vs-model-sdr-fill"
                                  style={{ width: `${sdrPct(m.sdr)}%`, background: sdrColor(m.sdr) }}
                                />
                              </div>
                              <div className="vs-model-option-row2">
                                <span className="vs-model-option-arch">{m.arch}</span>
                                <span className="vs-model-option-size">
                                  {cachedVocalModels.has(m.filename)
                                    ? '✓ Cached — Ready'
                                    : `~${fmtSize(m.sizeMb)} download on first use`}
                                </span>
                              </div>
                              <div className="vs-model-option-note">{m.note}</div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {extractInputPath && !extractRunning && !extractDone && (
                  <div className="vs-form-actions">
                    <button className="vs-btn-save" onClick={handleStartExtract}>
                      {t('voice.extractVocalsBtn', 'Extract Vocals')}
                    </button>
                    <button className="vs-btn-cancel" onClick={() => {
                      setExtractInputPath('');
                      setExtractInputName('');
                      setExtractProgress(null);
                    }}>
                      {t('voice.clearBtn', 'Clear')}
                    </button>
                  </div>
                )}

                {(extractRunning || (extractProgress && extractProgress.phase !== 'idle')) && (
                  <div className="vs-extract-progress">
                    <div className="vs-extract-progress-header">
                      <span className="vs-extract-phase-label">{extractProgress?.message || 'Working…'}</span>
                      {extractRunning && (
                        <button className="vs-btn-cancel-sm" onClick={handleCancelExtract}>{t('voice.cancelBtn', 'Cancel')}</button>
                      )}
                    </div>
                    <div className="vs-progress-track">
                      <div
                        className={`vs-progress-fill ${extractDone ? 'vs-progress-fill--done' : ''} ${extractErr ? 'vs-progress-fill--error' : ''}`}
                        style={{ width: `${extractProgress?.percent ?? 0}%` }}
                      />
                    </div>
                    <div className="vs-extract-pct">{extractProgress?.percent ?? 0}%</div>

                    {extractErr && (
                      <div className="vs-extract-log">
                        <div className="vs-extract-log-header">
                          <span className="vs-extract-log-title">{t('voice.errorLogTitle', 'Error Log')}</span>
                          <button
                            className="vs-extract-log-copy"
                            onClick={() => {
                              const txt = [extractProgress?.error, extractProgress?.log]
                                .filter(Boolean).join('\n\n--- stderr ---\n');
                              navigator.clipboard.writeText(txt || 'no log');
                            }}
                          >
                            {t('voice.copyLogBtn', 'Copy Log')}
                          </button>
                        </div>
                        {extractProgress?.error && (
                          <pre className="vs-extract-log-body">{extractProgress.error}</pre>
                        )}
                        {extractProgress?.log && (
                          <pre className="vs-extract-log-body vs-extract-log-body--stderr">{extractProgress.log}</pre>
                        )}
                        {!extractProgress?.error && !extractProgress?.log && (
                          <pre className="vs-extract-log-body">{t('voice.extractionFailedMsg', 'Extraction failed — no details available.')}</pre>
                        )}
                      </div>
                    )}

                    {extractDone && extractProgress?.output_path && (
                      <div className="vs-extract-result">
                        <div className="vs-extract-result-label">{t('voice.vocalsExtractedLabel', 'Vocals extracted')}</div>
                        <audio
                          src={convertFileSrc(extractProgress.output_path)}
                          controls
                          style={{ width: '100%', marginTop: 8 }}
                        />
                        <div className="vs-form-actions" style={{ marginTop: 12 }}>
                          <button
                            className="vs-btn-save"
                            onClick={() => handleUseExtracted(extractProgress.output_path!)}
                          >
                            {t('voice.useAsRefBtn', 'Use as Voice Reference')}
                          </button>
                          <button className="vs-btn-cancel" onClick={() => {
                            setExtractInputPath('');
                            setExtractInputName('');
                            setExtractProgress(null);
                          }}>
                            {t('voice.extractAnotherBtn', 'Extract Another')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!extractRunning && !extractDone && (
                  <div className="vs-info-box" style={{ marginTop: 24 }}>
                    <div className="vs-info-box-title">{t('voice.howItWorksTitle', 'How it works')}</div>
                    <div className="vs-info-box-body">
                      {t('voice.extractHowWorksText', 'RoFormer / MDX-Net splits audio into a vocals stem and instrumental stem using a neural network trained for music source separation. Only the vocals stem is kept. The first run downloads model weights (~200–450 MB) and caches them locally — subsequent runs are instant and fully offline.')}
                    </div>
                  </div>
                )}

              </div>
            </div>
          </>
        )}

        {/* Train Voice Model View (Gate 13.2) */}
        {rightView === 'trainVoice' && (
          <>
            <div className="vs-panel-header">
              <span style={{ fontSize: 18 }}>🧠</span>
              <div className="vs-panel-title">{t('voice.trainPanelTitle', 'Build Voice Model')}</div>
              <div className="vs-panel-subtitle">
                {t('voice.trainPanelSubtitle', 'Extracts HuBERT speech features from your clips and builds a kNN search index for voice conversion.')}
              </div>
            </div>

            <div className="vs-panel-body">
              <div className="vs-form">

                <div className="vs-field">
                  <label className="vs-label">{t('voice.modelNameLabel', 'Model Name')}</label>
                  <input
                    className="vs-input"
                    placeholder={t('voice.modelNamePlaceholder', 'e.g. My Voice, Singer Name…')}
                    value={trainName}
                    onChange={e => setTrainName(e.target.value)}
                    disabled={trainRunning}
                  />
                </div>

                <div className="vs-field">
                  <label className="vs-label">
                    {t('voice.refAudioClipsLabel', 'Reference Audio Clips')}
                    {trainFiles.length > 0 && (
                      <span className="vs-file-count-badge">{trainFiles.length} file{trainFiles.length !== 1 ? 's' : ''}</span>
                    )}
                  </label>

                  {trainFiles.length > 0 && (
                    <div className="vs-train-files-list">
                      {trainFiles.map(f => (
                        <div key={f} className="vs-train-file-item">
                          <span className="vs-train-file-icon">🎵</span>
                          <span className="vs-train-file-name">{f.split(/[\\/]/).pop()}</span>
                          {!trainRunning && (
                            <button
                              className="vs-train-file-remove"
                              onClick={() => handleRemoveTrainFile(f)}
                              title="Remove"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {!trainRunning && (
                    <button className="vs-upload-zone vs-upload-zone--btn" onClick={handlePickTrainFiles} type="button">
                      <div className="vs-upload-icon">➕</div>
                      <div className="vs-upload-hint">
                        {trainFiles.length === 0
                          ? t('voice.selectAudioClipsHint', 'Click to select audio clips (WAV, MP3, FLAC…)')
                          : t('voice.addMoreClipsHint', 'Click to add more clips')}
                      </div>
                    </button>
                  )}
                </div>

                {trainFiles.length > 0 && !trainRunning && (trainProgress?.phase !== 'done') && (
                  <div className="vs-form-actions">
                    <button
                      className="vs-btn-save"
                      onClick={handleStartTrain}
                      disabled={!trainName.trim() || trainFiles.length === 0}
                    >
                      {t('voice.buildModelBtn', 'Build Voice Model')}
                    </button>
                    <button className="vs-btn-cancel" onClick={() => {
                      setTrainFiles([]);
                      setTrainProgress(null);
                    }}>
                      {t('voice.clearBtn', 'Clear')}
                    </button>
                  </div>
                )}

                {(trainRunning || (trainProgress && trainProgress.phase !== 'idle')) && (
                  <div className="vs-extract-progress">
                    <div className="vs-extract-progress-header">
                      <span className="vs-extract-phase-label">{trainProgress?.message || 'Working…'}</span>
                      {trainRunning && (
                        <button className="vs-btn-cancel-sm" onClick={handleCancelTrain}>{t('voice.cancelBtn', 'Cancel')}</button>
                      )}
                    </div>
                    <div className="vs-progress-track">
                      <div
                        className={`vs-progress-fill ${trainDone ? 'vs-progress-fill--done' : ''} ${trainErr ? 'vs-progress-fill--error' : ''}`}
                        style={{ width: `${trainProgress?.percent ?? 0}%` }}
                      />
                    </div>
                    <div className="vs-extract-pct">{trainProgress?.percent ?? 0}%</div>

                    {trainErr && (
                      <div className="vs-extract-log">
                        <div className="vs-extract-log-header">
                          <span className="vs-extract-log-title">{t('voice.errorLogTitle', 'Error Log')}</span>
                          <button
                            className="vs-extract-log-copy"
                            onClick={() => {
                              const txt = [trainProgress?.error, trainProgress?.log]
                                .filter(Boolean).join('\n\n--- stderr ---\n');
                              navigator.clipboard.writeText(txt || 'no log');
                            }}
                          >
                            {t('voice.copyLogBtn', 'Copy Log')}
                          </button>
                        </div>
                        {trainProgress?.error && (
                          <pre className="vs-extract-log-body">{trainProgress.error}</pre>
                        )}
                        {trainProgress?.log && (
                          <pre className="vs-extract-log-body vs-extract-log-body--stderr">{trainProgress.log}</pre>
                        )}
                      </div>
                    )}

                    {trainDone && (
                      <div className="vs-extract-result">
                        <div className="vs-extract-result-label">
                          {t('voice.trainSuccessMsg', 'Voice model built successfully — ready for voice conversion (Gate 13.3).')}
                        </div>
                        <div className="vs-form-actions" style={{ marginTop: 12 }}>
                          <button className="vs-btn-save" onClick={() => {
                            setTrainName('');
                            setTrainFiles([]);
                            setTrainProgress(null);
                          }}>
                            {t('voice.buildAnotherBtn', 'Build Another')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!trainRunning && !trainDone && (
                  <div className="vs-info-box" style={{ marginTop: 24 }}>
                    <div className="vs-info-box-title">{t('voice.howItWorksTitle', 'How it works')}</div>
                    <div className="vs-info-box-body">
                      {t('voice.trainHowWorksText', 'HuBERT (Hidden-Unit BERT) extracts self-supervised speech representations from your audio clips — the same feature space used by RVC v2. A FAISS nearest-neighbor index maps any source audio\'s phonemes to the target voice\'s characteristics. First run: downloads HuBERT base model (~94 MB) from HuggingFace — cached offline for all future builds. Tips: Use 30–120 seconds of clean audio with minimal background noise.')}
                    </div>
                  </div>
                )}

              </div>
            </div>
          </>
        )}

        {/* Voice Model Detail View */}
        {rightView === 'modelDetail' && selectedVoiceModel && (
          <>
            <div className="vs-panel-header">
              <div className="vs-panel-title">{selectedVoiceModel.name}</div>
              <div className="vs-panel-subtitle">
                {selectedVoiceModel.clip_count} clip{selectedVoiceModel.clip_count !== 1 ? 's' : ''} ·{' '}
                {selectedVoiceModel.feature_count.toLocaleString()} features ·{' '}
                {selectedVoiceModel.feature_dim}-dim · Built {fmtDate(selectedVoiceModel.created_at)}
              </div>
            </div>
            <div className="vs-panel-body">

              <div className="vs-detail-hero">
                <div className="vs-detail-avatar" style={{ background: 'linear-gradient(135deg, #6366f1 0%, #06b6d4 100%)' }}>🧠</div>
                <div className="vs-detail-info">
                  <h2>{selectedVoiceModel.name}</h2>
                  <p>
                    HuBERT voice model · {selectedVoiceModel.feature_count.toLocaleString()} indexed speech frames
                  </p>
                </div>
              </div>

              <div className="vs-detail-meta-grid">
                <div className="vs-detail-meta-item">
                  <div className="vs-detail-meta-label">Reference Clips</div>
                  <div className="vs-detail-meta-value">{selectedVoiceModel.clip_count}</div>
                </div>
                <div className="vs-detail-meta-item">
                  <div className="vs-detail-meta-label">Feature Vectors</div>
                  <div className="vs-detail-meta-value">{selectedVoiceModel.feature_count.toLocaleString()}</div>
                </div>
                <div className="vs-detail-meta-item">
                  <div className="vs-detail-meta-label">Feature Dim</div>
                  <div className="vs-detail-meta-value">{selectedVoiceModel.feature_dim}</div>
                </div>
                <div className="vs-detail-meta-item">
                  <div className="vs-detail-meta-label">Base Model</div>
                  <div className="vs-detail-meta-value" style={{ fontSize: 11 }}>
                    {selectedVoiceModel.model_id.split('/').pop()}
                  </div>
                </div>
              </div>

              <div className="vs-detail-actions">
                <button
                  className="vs-btn-delete"
                  onClick={() => handleDeleteVoiceModel(selectedVoiceModel.name)}
                >
                  Delete Model
                </button>
              </div>

              <div className="vs-info-box" style={{ marginTop: 24 }}>
                <div className="vs-info-box-title">Using this Model</div>
                <div className="vs-info-box-body">
                  Gate 13.3 (Voice Conversion) will use this model to transform any extracted vocals to
                  sound like <em>"{selectedVoiceModel.name}"</em>. The kNN algorithm matches source
                  phoneme frames to the nearest target voice frames and reconstructs audio with the
                  target speaker's timbre and vocal characteristics.
                </div>
              </div>

            </div>
          </>
        )}

        {/* Add New Voice View */}
        {rightView === 'addVoice' && (
          <>
            <div className="vs-panel-header">
              <span style={{ fontSize: 18 }}>✨</span>
              <div className="vs-panel-title">{t('voice.addPanelTitle', 'Add Voice Profile')}</div>
              <div className="vs-panel-subtitle">{t('voice.addPanelSubtitle', 'Upload 10–60 seconds of clean speech or extracted vocals')}</div>
            </div>
            <div className="vs-panel-body">
              <div className="vs-form">

                <div className="vs-field">
                  <label className="vs-label">{t('voice.voiceNameLabel', 'Voice Name')}</label>
                  <input
                    className="vs-input"
                    placeholder={t('voice.voiceNamePlaceholder', 'e.g. Deep Male Baritone')}
                    value={formName}
                    onChange={e => setFormName(e.target.value)}
                  />
                </div>

                <div className="vs-field">
                  <label className="vs-label">{t('voice.descriptionLabel', 'Description')}</label>
                  <textarea
                    className="vs-textarea"
                    placeholder={t('voice.descriptionPlaceholder', 'Describe the voice style, tone, accent…')}
                    value={formDesc}
                    onChange={e => setFormDesc(e.target.value)}
                  />
                </div>

                <div className="vs-field">
                  <label className="vs-label">{t('voice.tagsLabel', 'Tags')}</label>
                  <div className="vs-tag-grid">
                    {VOICE_TAGS.map(tag => (
                      <button
                        key={tag}
                        className={`vs-tag-toggle ${formTags.includes(tag) ? 'vs-tag-toggle--on' : ''}`}
                        onClick={() => handleTagToggle(tag)}
                        type="button"
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="vs-field">
                  <label className="vs-label">{t('voice.refAudioLabel', 'Reference Audio')}</label>
                  <div
                    className={`vs-upload-zone ${formAudioPath ? 'vs-upload-zone--filled' : ''}`}
                    onClick={handlePickAddAudio}
                  >
                    <div className="vs-upload-icon">🎵</div>
                    {!formAudioPath ? (
                      <>
                        <div className="vs-upload-hint">{t('voice.selectAudioHint', 'Click to select WAV, MP3, FLAC, or OGG')}</div>
                        <div className="vs-upload-hint" style={{ marginTop: 4, fontSize: 11, opacity: 0.6 }}>
                          {t('voice.audioQualityTip', 'Best results: 10–60 sec of clear speech, minimal background noise')}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="vs-upload-filename">
                          ✓ {formAudioPath.split(/[\\/]/).pop()}
                        </div>
                        {formAudioSrc && (
                          <div className="vs-upload-preview" onClick={e => e.stopPropagation()}>
                            <audio ref={previewRef} src={formAudioSrc} controls />
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {formError && <div className="vs-error-msg">{formError}</div>}

                <div className="vs-form-actions">
                  <button className="vs-btn-save" onClick={handleSave} disabled={saving}>
                    {saving ? t('voice.savingLabel', 'Saving…') : t('voice.saveProfileBtn', 'Save Voice Profile')}
                  </button>
                  <button className="vs-btn-cancel" onClick={() => setRightView('welcome')}>
                    {t('voice.cancelBtn', 'Cancel')}
                  </button>
                </div>

              </div>
            </div>
          </>
        )}

        {/* Voice Detail View */}
        {rightView === 'detail' && selected && (
          <>
            <div className="vs-panel-header">
              <div className="vs-panel-title">{selected.name}</div>
              {selected.duration_secs > 0 && (
                <div className="vs-panel-subtitle">{fmtDur(selected.duration_secs)} reference clip</div>
              )}
            </div>
            <div className="vs-panel-body">

              <div className="vs-detail-hero">
                <div className="vs-detail-avatar">{voiceEmoji(selected.tags)}</div>
                <div className="vs-detail-info">
                  <h2>{selected.name}</h2>
                  <p>{selected.description || t('voice.noDescriptionMsg', 'No description provided.')}</p>
                </div>
              </div>

              {selected.tags.length > 0 && (
                <div className="vs-detail-tags">
                  {selected.tags.map(t => (
                    <span key={t} className="vs-tag">{t}</span>
                  ))}
                </div>
              )}

              <div className="vs-detail-player">
                <div className="vs-detail-player-label">{t('voice.refAudioLabel', 'Reference Audio')}</div>
                <audio src={convertFileSrc(selected.audio_path)} controls />
              </div>

              <div className="vs-detail-actions">
                <button className="vs-btn-delete" onClick={() => handleDelete(selected.id)}>
                  {t('voice.deleteProfileBtn', 'Delete Profile')}
                </button>
              </div>

              {/* Text-to-Speech (Clone) Section */}
              <div className="vs-info-box" style={{ marginTop: 24, padding: 0, overflow: 'hidden' }}>
                <div className="vs-info-box-title" style={{ padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                  <span style={{ marginRight: 8 }}>🗣️</span> {t('voice.cloneSection', 'Text-to-Speech (Voice Clone)')}
                </div>
                <div className="vs-form" style={{ padding: '20px' }}>
                  <div className="vs-field">
                    <label className="vs-label">{t('voice.textToSpeakLabel', 'Text to Speak')}</label>
                    <textarea
                      className="vs-textarea"
                      placeholder={t('voice.textToSpeakPlaceholder', 'Type something for this voice to say...')}
                      value={cloneText}
                      onChange={e => setCloneText(e.target.value)}
                      disabled={cloneRunning}
                      style={{ minHeight: 80 }}
                    />
                  </div>

                  <div className="vs-field" style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
                    <div style={{ flex: 1 }}>
                      <label className="vs-label">{t('voice.languageLabel', 'Language')}</label>
                      <select 
                        className="vs-input" 
                        value={cloneLanguage} 
                        onChange={e => setCloneLanguage(e.target.value)}
                        disabled={cloneRunning}
                        style={{ appearance: 'auto', paddingRight: 12 }}
                      >
                        <option value="en">English</option>
                        <option value="es">Spanish</option>
                        <option value="fr">French</option>
                        <option value="de">German</option>
                        <option value="it">Italian</option>
                        <option value="pt">Portuguese</option>
                        <option value="pl">Polish</option>
                        <option value="tr">Turkish</option>
                        <option value="ru">Russian</option>
                        <option value="nl">Dutch</option>
                        <option value="cs">Czech</option>
                        <option value="ar">Arabic</option>
                        <option value="zh-cn">Chinese (Simplified)</option>
                        <option value="ja">Japanese</option>
                        <option value="ko">Korean</option>
                      </select>
                    </div>
                    <div style={{ flex: 1, display: 'flex', alignItems: 'flex-end', height: 60 }}>
                      {!cloneRunning ? (
                        <button
                          className="vs-btn-save"
                          onClick={handleStartClone}
                          disabled={!cloneText.trim()}
                          style={{ width: '100%', height: 38 }}
                        >
                          {t('voice.generateSpeechBtn', 'Generate Speech')}
                        </button>
                      ) : (
                        <button
                          className="vs-btn-cancel"
                          onClick={handleStopClone}
                          style={{ width: '100%', height: 38 }}
                        >
                          {t('voice.stopBtn', 'Stop')}
                        </button>
                      )}
                    </div>
                  </div>

                  {(cloneRunning || cloneProgress) && (
                    <div className="vs-extract-progress" style={{ marginTop: 16, background: 'rgba(0,0,0,0.2)' }}>
                      <div className="vs-extract-progress-header">
                        <span className="vs-extract-phase-label">{cloneProgress?.status || 'Working…'}</span>
                      </div>
                      
                      {!cloneProgress?.audio_path && !cloneProgress?.error && (
                        <div className="vs-progress-track">
                          <div
                            className="vs-progress-fill"
                            style={{ width: `${cloneProgress?.percent ?? 0}%` }}
                          />
                        </div>
                      )}

                      {cloneProgress?.error && (
                        <div className="vs-extract-log" style={{ marginTop: 12 }}>
                          <div className="vs-extract-log-header">
                            <span className="vs-extract-log-title" style={{ color: 'var(--color-error)' }}>{t('voice.errorLabel', 'Error')}</span>
                          </div>
                          <pre className="vs-extract-log-body">{cloneProgress.error}</pre>
                        </div>
                      )}

                      {cloneProgress?.audio_path && (
                        <div className="vs-extract-result" style={{ marginTop: 12, border: 'none', background: 'transparent', padding: 0 }}>
                          <audio
                            src={convertFileSrc(cloneProgress.audio_path)}
                            controls
                            autoPlay
                            style={{ width: '100%' }}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="vs-info-box" style={{ marginTop: 24 }}>
                <div className="vs-info-box-title">Using this Voice in Music</div>
                <div className="vs-info-box-body">
                  In the <strong>Music</strong> tab, find the <strong>Voice Style</strong> dropdown
                  and select <em>"{selected.name}"</em>. ACE-Step will condition the generated vocals
                  to match the timbre and style of this reference clip.
                </div>
              </div>

            </div>
          </>
        )}

        {/* Voice Changer Demo View */}
        {rightView === 'voiceChanger' && (
          <>
            <div className="vs-panel-header">
              <span style={{ fontSize: 18 }}>🎤</span>
              <div className="vs-panel-title">{t('voice.changerDemoPanelTitle', 'Voice Changer Demo (RVC unavailable)')}</div>
              <div className="vs-panel-subtitle">
                {t('voice.changerDemoPanelSubtitle', 'Real RVC voice conversion is not implemented in this build. This page can only run an amplitude-only passthrough demo with no target voice selected.')}
              </div>
            </div>

            <div className="vs-panel-body">
              <div className="vs-form">
                <div className="vs-info-box" style={{ borderColor: 'var(--color-warning, #f59e0b)', marginBottom: 18 }}>
                  <div className="vs-info-box-title">
                    {t('voice.changerDemoBoundaryTitle', 'Demo Boundary')}
                  </div>
                  <div className="vs-info-box-body">
                    {t('voice.changerDemoBoundaryText', 'No RVC model, preset voice, or profile-backed conversion is applied here. Starting this feature only proves the local audio loop with amplitude-only passthrough.')}
                  </div>
                </div>

                <div className="vs-field">
                  <label className="vs-label">{t('voice.microphoneLabel', 'Microphone (Input)')}</label>
                  <select 
                    className="vs-input" 
                    value={changerInputId} 
                    onChange={e => setChangerInputId(Number(e.target.value))}
                    disabled={changerRunning}
                    style={{ appearance: 'auto' }}
                  >
                    {audioInputs.map(dev => (
                      <option key={dev.id} value={dev.id}>{dev.name}</option>
                    ))}
                    {audioInputs.length === 0 && (
                      <option value="-1">
                        {audioDevicesLoading
                          ? t('voice.loadingDevicesMsg', 'Loading devices...')
                          : audioDeviceError
                            ? t('voice.devicesUnavailableMsg', 'Devices unavailable')
                            : t('voice.noInputDevicesMsg', 'No input devices found')}
                      </option>
                    )}
                  </select>
                </div>

                <div className="vs-field">
                  <label className="vs-label">{t('voice.speakerLabel', 'Speaker/Headphones (Output)')}</label>
                  <select 
                    className="vs-input" 
                    value={changerOutputId} 
                    onChange={e => setChangerOutputId(Number(e.target.value))}
                    disabled={changerRunning}
                    style={{ appearance: 'auto' }}
                  >
                    {audioOutputs.map(dev => (
                      <option key={dev.id} value={dev.id}>{dev.name}</option>
                    ))}
                    {audioOutputs.length === 0 && (
                      <option value="-1">
                        {audioDevicesLoading
                          ? t('voice.loadingDevicesMsg', 'Loading devices...')
                          : audioDeviceError
                            ? t('voice.devicesUnavailableMsg', 'Devices unavailable')
                            : t('voice.noOutputDevicesMsg', 'No output devices found')}
                      </option>
                    )}
                  </select>
                </div>

                {audioDeviceError && !changerRunning && (
                  <div className="vs-error-msg">
                    {t('voice.audioDeviceErrorPrefix', 'Audio device scan failed')}: {audioDeviceError}
                    <button
                      className="vs-btn-cancel"
                      onClick={handleLoadAudioDevices}
                      disabled={audioDevicesLoading}
                      style={{ marginLeft: 12 }}
                    >
                      {audioDevicesLoading ? t('common.loading', 'Loading...') : t('common.retry', 'Retry')}
                    </button>
                  </div>
                )}

                {changerDemoMessage && !changerRunning && (
                  <div className="vs-error-msg">
                    {changerDemoMessage}
                  </div>
                )}

                <div className="vs-field">
                  <label className="vs-label">{t('voice.changerDemoTargetVoiceLabel', 'Target Voice (unavailable)')}</label>
                  <select
                    className="vs-input"
                    value={changerVoice}
                    onChange={e => setChangerVoice(e.target.value)}
                    disabled
                    style={{ appearance: 'auto' }}
                  >
                    <option value="">{t('voice.changerDemoSelectPrompt', 'Demo passthrough only (no target voice)')}</option>
                    <optgroup label={t('voice.presetsLabel', 'Presets')}>
                      <option value="professional" disabled>{t('voice.changerPresetBroadcastUnavailable', 'Unavailable - Professional Broadcast')}</option>
                      <option value="robotic" disabled>{t('voice.changerPresetRoboticUnavailable', 'Unavailable - Robotic AI')}</option>
                      <option value="deepened" disabled>{t('voice.changerPresetDeepenedUnavailable', 'Unavailable - Deepened Pitch')}</option>
                      <option value="brightened" disabled>{t('voice.changerPresetBrightenedUnavailable', 'Unavailable - Brightened Pitch')}</option>
                    </optgroup>
                    {profiles.length > 0 && (
                      <optgroup label={t('voice.yourProfilesLabel', 'Your Voice Profiles')}>
                        {profiles.map(p => (
                          <option key={p.id} value={p.id} disabled>
                            {t('voice.profileUnavailablePrefix', 'Unavailable -')} {p.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>

                <div className="vs-form-actions" style={{ marginTop: 24 }}>
                  {!changerRunning ? (
                    <button 
                      className="vs-btn-save" 
                      onClick={handleStartVoiceChanger}
                      disabled={changerInputId < 0 || changerOutputId < 0 || Boolean(changerVoice.trim())}
                      style={{ background: 'var(--color-success)', borderColor: 'var(--color-success)' }}
                    >
                      <span style={{ marginRight: 8 }}>▶</span> {t('voice.changerDemoStartBtn', 'Start Demo Passthrough')}
                    </button>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', width: '100%', gap: 16 }}>
                      <div className="vs-extract-progress" style={{ background: 'rgba(var(--color-success-rgb), 0.1)', borderColor: 'var(--color-success)', marginBottom: 0 }}>
                        <div className="vs-extract-progress-header">
                          <span className="vs-extract-phase-label" style={{ color: 'var(--color-success)' }}>
                            {t('voice.changerDemoActiveLabel', 'Demo passthrough active')}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--color-text-dim)', marginTop: 8 }}>
                          {changerDemoMessage ||
                            t('voice.changerDemoRunningBody', 'No RVC conversion is running. Audio is passed through with amplitude-only demo processing; no target voice is applied.')}
                          {' '}
                          {t('voice.headphonesReminder', 'Wear headphones to avoid feedback loops.')}
                        </div>
                      </div>
                      <button 
                        className="vs-btn-cancel" 
                        onClick={handleStopVoiceChanger}
                        style={{ border: '1px solid var(--color-error)', color: 'var(--color-error)' }}
                      >
                        <span style={{ marginRight: 8 }}>■</span> {t('voice.changerDemoStopBtn', 'Stop Demo')}
                      </button>
                    </div>
                  )}
                </div>

                <div className="vs-info-box" style={{ marginTop: 32 }}>
                  <div className="vs-info-box-title">{t('voice.changerDemoNotesTitle', 'Demo Passthrough Notes')}</div>
                  <div className="vs-info-box-body">
                    {t('voice.changerDemoNotesText', 'For real voice conversion, RVC inference still needs to be wired and reviewed. This demo uses the local Python backend via PyAudio only to test device capture, output routing, and feedback behavior.')}
                  </div>
                </div>

              </div>
            </div>
          </>
        )}

        {/* Sound FX Generator View */}
        {rightView === 'sfxGenerator' && (
          <>
            <div className="vs-panel-header">
              <span style={{ fontSize: 18 }}>💥</span>
              <div className="vs-panel-title">{t('voice.sfxPanelTitle', 'AI Sound FX Generator')}</div>
              <div className="vs-panel-subtitle">
                {t('voice.sfxPanelSubtitle', 'Describe a sound in text to generate high-fidelity audio clips via AudioLDM 2.')}
              </div>
            </div>

            <div className="vs-panel-body">
              <div className="vs-form">
                <div className="vs-field">
                  <label className="vs-label">{t('voice.sfxPromptLabel', 'Sound Description Prompt')}</label>
                  <textarea
                    className="vs-textarea"
                    placeholder={t('voice.sfxPromptPlaceholder', 'e.g. Cinematic bass drop, heavy metal door slamming shut, alien spaceship taking off...')}
                    value={sfxPrompt}
                    onChange={e => setSfxPrompt(e.target.value)}
                    disabled={sfxRunning}
                    style={{ minHeight: 80 }}
                  />
                </div>

                <div className="vs-field" style={{ display: 'flex', gap: 16 }}>
                  <div style={{ flex: 1 }}>
                    <label className="vs-label">{t('voice.durationLabel', 'Duration (Seconds)')}</label>
                    <input
                      type="number"
                      className="vs-input"
                      value={sfxDuration}
                      onChange={e => setSfxDuration(Number(e.target.value))}
                      disabled={sfxRunning}
                      min={1}
                      max={30}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label className="vs-label">{t('voice.variationsLabel', 'Variations')}</label>
                    <select
                      className="vs-input"
                      value={sfxVariations}
                      onChange={e => setSfxVariations(Number(e.target.value))}
                      disabled={sfxRunning}
                      style={{ appearance: 'auto' }}
                    >
                      <option value="1">{t('voice.clip1', '1 Clip')}</option>
                      <option value="3">{t('voice.clips3', '3 Clips (Batch)')}</option>
                      <option value="5">{t('voice.clips5', '5 Clips (Batch)')}</option>
                    </select>
                  </div>
                </div>

                <div className="vs-form-actions" style={{ marginTop: 24 }}>
                  {!sfxRunning ? (
                    <button
                      className="vs-btn-save"
                      onClick={handleStartSfx}
                      disabled={!sfxPrompt.trim()}
                    >
                      {t('voice.generateSfxBtn', 'Generate Sound FX')}
                    </button>
                  ) : (
                    <button
                      className="vs-btn-cancel"
                      onClick={handleStopSfx}
                    >
                      {t('voice.cancelGenerationBtn', 'Cancel Generation')}
                    </button>
                  )}
                </div>

                {(sfxRunning || sfxProgress) && (
                  <div className="vs-extract-progress" style={{ marginTop: 24 }}>
                    <div className="vs-extract-progress-header">
                      <span className="vs-extract-phase-label">{sfxProgress?.status || 'Working…'}</span>
                    </div>
                    
                    {!sfxProgress?.output_paths && !sfxProgress?.error && (
                      <div className="vs-progress-track">
                        <div
                          className="vs-progress-fill"
                          style={{ width: `${sfxProgress?.percent ?? 0}%` }}
                        />
                      </div>
                    )}

                    {sfxProgress?.error && (
                      <div className="vs-extract-log" style={{ marginTop: 12 }}>
                        <div className="vs-extract-log-header">
                          <span className="vs-extract-log-title" style={{ color: 'var(--color-error)' }}>{t('voice.errorLabel', 'Error')}</span>
                        </div>
                        <pre className="vs-extract-log-body">{sfxProgress.error}</pre>
                      </div>
                    )}

                    {sfxProgress?.output_paths && sfxProgress.output_paths.length > 0 && (
                      <div className="vs-extract-result" style={{ marginTop: 12 }}>
                        <div className="vs-extract-result-label">{t('voice.generatedSfxLabel', 'Generated Sound FX:')}</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
                          {sfxProgress.output_paths.map((path, idx) => (
                            <div key={idx} style={{ background: 'rgba(0,0,0,0.2)', padding: 12, borderRadius: 8 }}>
                              <div style={{ marginBottom: 8, fontSize: 13, color: 'var(--color-text-dim)' }}>
                                {t('voice.variationLabel', 'Variation')} {idx + 1}
                              </div>
                              <audio
                                src={convertFileSrc(path)}
                                controls
                                style={{ width: '100%' }}
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

              </div>
            </div>
          </>
        )}

        {/* Welcome State */}
        {rightView === 'welcome' && (
          <div className="vs-welcome">
            <div className="vs-welcome-icon">🎙</div>
            <div className="vs-welcome-title">Voice Studio</div>
            <div className="vs-welcome-hint">
              <strong style={{ color: 'var(--color-text-primary)' }}>Extract</strong> — isolate clean
              vocals from any music file using MDX-Net / RoFormer. Works fully offline after a one-time
              model download.
              <br /><br />
              <strong style={{ color: 'var(--color-text-primary)' }}>Train</strong> — build a HuBERT
              voice model from audio clips. Used by Voice Conversion (Gate 13.3) to map any audio's
              phonemes to your target voice.
              <br /><br />
              <strong style={{ color: 'var(--color-text-primary)' }}>+ Add</strong> — save a reference
              audio clip as a named voice profile for ACE-Step conditioning in the Music tab.
            </div>
          </div>
        )}

      </main>
    </div>
  );
}
