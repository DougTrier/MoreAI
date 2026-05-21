# Voice Studio Phase 13 Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** Gates 13.1–13.2 Complete · Gates 13.3–13.5 Built  

---

## Purpose

Phase 13 makes More AI a complete voice production platform: from raw recorded audio all the way through trained voice cloning, real-time voice conversion, music conditioning, and high-quality TTS synthesis — entirely local, MIT-licensed, no subscriptions.

---

## Stack

| Component | Package | License | Role |
|---|---|---|---|
| Vocal isolation | `audio-separator` (MDX-Net / UVR5) | MIT | Extract clean vocals from any audio |
| Voice profile training | HuBERT + FAISS (kNN-VC style) | MIT / Apache | Build voice model from reference clips |
| Voice conversion | HuBERT + FAISS + Griffin-Lim | MIT / Apache | Apply trained model to source audio |
| Music conditioning | ACE-Step `reference_audio_path` | MIT | Voice model audio → music vocal style |
| Speaking TTS | Chatterbox (Resemble AI) | MIT | Zero-shot TTS voice cloning |
| TTS fallback | XTTSv2 (Coqui) | CPML | Existing TTS backend |

---

## Gate Structure

Each gate is sequential. A gate must be **verified working** before the next opens.

### Gate 13.1 — Vocal Isolation ✅ COMPLETE

Extract clean vocals from any audio file using `audio-separator` (MDX-Net / UVR5 headless).

**Files:**
- `src-tauri/src/commands/voice_extractor.rs` — Rust command layer
- `scripts/extract_vocals.py` — Python subprocess

**Commands:**
- `extract_vocals(input_path, model_file?, python_exe?) → void`
- `get_extract_progress() → ExtractProgress`
- `cancel_extract() → void`
- `list_cached_vocal_models(filenames) → Vec<String>`

**Model:** `vocals_mel_band_roformer.ckpt` (~200 MB, cached in `~/.cache/audio-separator-models/`)

---

### Gate 13.2 — Voice Profile Training ✅ COMPLETE

Build a speaker voice model (HuBERT features + FAISS index + mel frames) from one or more reference audio clips.

**Algorithm:** kNN-VC style — HuBERT base (facebook/hubert-base-ls960, ~94 MB cached) extracts speech features from each clip; FAISS IndexFlatL2 indexes all frames for fast nearest-neighbor lookup during conversion.

**Model output** (`AppData/voice_models/{name}/`):
```
features.npy       — HuBERT feature matrix (N × 768) float32
index.faiss        — FAISS IndexFlatL2 for kNN lookup
mel_frames.npy     — Aligned log-mel frames (N × 80) for kNN-VC conversion
metadata.json      — name, clip_count, feature_count, has_mel_frames, created_at
progress.json      — written by Python, polled by get_train_progress
stderr.log         — Python stderr
```

**Files:**
- `src-tauri/src/commands/voice_trainer.rs` — Rust command layer
- `scripts/train_voice_profile.py` — Python subprocess

**Commands:**
- `train_voice_model(name, audio_files, python_exe?) → void`
- `get_train_progress() → TrainProgress`
- `cancel_train() → void`
- `list_trained_voice_models() → Vec<VoiceModelInfo>`
- `delete_trained_voice_model(name) → void`

---

### Gate 13.3 — Voice Conversion ✅ BUILT

Apply a trained voice model to a source audio file, producing a new audio file where the source speaker sounds like the target.

**Two conversion paths (auto-selected):**

| Path | Requires | Quality | Notes |
|---|---|---|---|
| **kNN-VC** | `mel_frames.npy` in model dir | High | Source HuBERT → FAISS kNN → target mel → Griffin-Lim |
| **Spectral transfer** | `features.npy` + `index.faiss` only | Moderate | Pitch shift + spectral envelope from feature stats; backward-compatible with pre-13.3 models |

**kNN-VC pipeline detail:**
1. Extract HuBERT features from source audio
2. For each source frame: FAISS top-k nearest neighbors in target model (default k=4)
3. Inverse-distance weighted average of target mel-spectrogram frames
4. Optional blend with source mel (default 0.9 → 90% target, 10% source)
5. Griffin-Lim mel-to-waveform reconstruction (32 iterations)

**Output** (`AppData/voice_conversions/{job_id}/`):
```
converted.wav   — 16 kHz mono WAV output
progress.json   — polled by get_convert_progress
stderr.log      — Python stderr
cancel.json     — sentinel for cancellation
```

**Files:**
- `src-tauri/src/commands/voice_converter.rs` — Rust command layer
- `scripts/apply_voice_model.py` — Python subprocess

**Commands:**
- `convert_voice(input_path, model_dir, k?, blend?, python_exe?) → job_id`
- `get_convert_progress() → ConvertProgress`
- `cancel_convert() → void`
- `list_voice_conversions() → Vec<VoiceConversionResult>`
- `delete_voice_conversion(job_id) → void`

---

### Gate 13.4 — Music Integration ✅ BUILT

Use a trained voice model's audio as the `reference_audio_path` conditioning input for ACE-Step music generation. The voice model characterizes the vocal style; ACE-Step generates a full song with that timbre.

**Resolution order for reference path:**
1. `{model_dir}/converted.wav` — if a Gate 13.3 conversion was saved into the model directory, use that (cleanest isolated voice)
2. Original training audio clips from `metadata.json` audio_files list — found in model dir or voice_profiles directory

**File:** `src-tauri/src/commands/voice.rs` — added to existing voice command module

**Command:**
- `get_voice_model_music_ref(model_dir) → String` — returns absolute path suitable for ACE-Step `reference_audio_path`

**Integration with music generation:**
Pass the returned path as `reference_audio_path` in the `POST /generate` request to `musicgen_server.py` (port 7861). The music server already accepts and applies this parameter.

---

### Gate 13.5 — Chatterbox TTS ✅ BUILT

Add Chatterbox TTS (Resemble AI, MIT license) as the preferred speaking-voice clone backend, alongside existing XTTSv2 support.

**Chatterbox advantages over XTTSv2:**
- MIT license (vs. CPML)
- Beat ElevenLabs in blind listening tests
- Adjustable emotion exaggeration and guidance weight
- Faster inference on modern hardware
- 24 kHz output

**Backend selection:**

| Endpoint | Backend | Notes |
|---|---|---|
| `POST /clone` | XTTSv2 | Backward-compatible, unchanged |
| `POST /chatterbox_clone` | Chatterbox | Explicit Chatterbox call |
| `POST /auto_clone` | Chatterbox → XTTSv2 fallback | Recommended endpoint |

**Health check** (`GET /`) now returns:
```json
{
  "xtts_loaded": false,
  "chatterbox_loaded": true,
  "chatterbox_available": true,
  "default_backend": "chatterbox"
}
```

**Auto-install:** `chatterbox-tts` pip package installed on first use if not present. Subsequent runs are fully offline.

**Files:**
- `voice_server.py` — updated with `/chatterbox_clone`, `/auto_clone` endpoints
- `src-tauri/src/commands/voice.rs` — added `generate_chatterbox_clone` command

**Commands:**
- `generate_chatterbox_clone(session_id, text, profile_id, exaggeration?, cfg_weight?, auto_fallback?) → String`
- `generate_voice_clone(...)` — existing XTTSv2 command unchanged

---

## Dependency Tree

```
Gate 13.5  Chatterbox TTS
            │
Gate 13.4  Music Integration (voice → ACE-Step)
            │
Gate 13.3  Voice Conversion (apply model to audio)
            │
Gate 13.2  Voice Profile Training (HuBERT + FAISS + mel)
            │
Gate 13.1  Vocal Isolation (audio-separator) ← START
```

---

## Build Order for UI

The Rust command layer and Python scripts are built (all 5 gates). The remaining work is **frontend panels** connecting these commands:

| UI Panel | Commands needed | Priority |
|---|---|---|
| Voice Converter panel | `convert_voice`, `get_convert_progress`, `cancel_convert`, `list_voice_conversions` | High |
| Music conditioning connector | `get_voice_model_music_ref` → feed to music generator | High |
| Chatterbox option in TTS panel | `generate_chatterbox_clone` | Medium |
| Conversion history list | `list_voice_conversions`, `delete_voice_conversion` | Low |

---

## Python Dependencies

All packages install automatically on first use via pip (or bundled in `python_env.zip` for release builds):

| Package | Gate | Notes |
|---|---|---|
| `audio-separator` | 13.1 | MDX-Net models (~200 MB cached) |
| `torch`, `torchaudio` | 13.2, 13.3 | CPU by default; CUDA if NVIDIA detected |
| `transformers` | 13.2, 13.3 | HuBERT model via HuggingFace |
| `faiss-cpu` | 13.2, 13.3 | kNN index |
| `librosa` | 13.2, 13.3 | Audio loading, mel-spectrogram, Griffin-Lim |
| `numpy` | 13.2, 13.3 | Feature arrays |
| `soundfile` | 13.3 | WAV output |
| `TTS` (Coqui) | 13.5 | XTTSv2 backend |
| `chatterbox-tts` | 13.5 | Chatterbox backend (auto-installed) |
| `fastapi`, `uvicorn` | 13.5 | Voice server |

---

## Data Layout

```
AppData/more-ai-by-trier-os/
├── voice_profiles/          ← Gate 13.1 reference clips + profile metadata
│   └── {uuid}/
│       ├── profile.json
│       └── reference.wav
├── voice_models/            ← Gate 13.2 trained voice models
│   └── {name}/
│       ├── features.npy
│       ├── index.faiss
│       ├── mel_frames.npy   ← Gate 13.3 upgrade
│       ├── metadata.json
│       ├── progress.json
│       └── stderr.log
└── voice_conversions/       ← Gate 13.3 converted audio
    └── {job_id}/
        ├── converted.wav
        ├── progress.json
        └── stderr.log
```

---

## What This Enables

With all 5 gates complete, More AI can:

1. **Import any song → extract clean vocals** (Gate 13.1)
2. **Train a voice model from those vocals or any reference clips** (Gate 13.2)
3. **Convert any audio to sound like the trained voice** (Gate 13.3)
4. **Generate new music conditioned on the trained voice style** (Gate 13.4)
5. **Speak any text in the cloned voice with natural emotion control** (Gate 13.5)

This is a complete, local, MIT-licensed voice production pipeline. No cloud subscription required for any stage after model weights download on first use.
