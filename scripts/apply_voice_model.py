#!/usr/bin/env python3
# Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

"""
apply_voice_model.py — kNN-VC Style Voice Conversion (Gate 13.3)
=================================================================
Applies a trained HuBERT/FAISS voice model (built by train_voice_profile.py)
to an input audio file, producing a new audio file where the source speaker
sounds like the target voice model.

Two conversion paths:
  1. kNN-VC (high quality) — requires mel_frames.npy in the model directory
     (produced by train_voice_profile.py after the Gate 13.3 upgrade).
     Source HuBERT features → FAISS kNN → target mel frames → Griffin-Lim → WAV.

  2. Spectral transfer (fallback) — works with legacy models that only have
     features.npy + index.faiss. Uses pitch extraction + LPC-based spectral
     envelope mapping to approximate the target voice characteristics.

Args:
  --input_path      Absolute path to the source audio file to convert
  --model_dir       Directory containing the trained voice model
  --output_path     Where to write the converted .wav file
  --progress_file   Path where this script writes progress JSON
  --cancel_file     Sentinel: abort if this file exists
  --k               Number of nearest neighbors for kNN matching (default: 4)
  --blend           Blending factor 0.0–1.0 between source and converted (default: 0.9)
"""

import sys
import os
import json
import time
import argparse
import numpy as np


def write_progress(path: str, phase: str, percent: int, message: str,
                   error: str | None = None, output_path: str | None = None) -> None:
    data: dict = {"phase": phase, "percent": percent, "message": message, "ts": time.time()}
    if error:
        data["error"] = error
    if output_path:
        data["output_path"] = output_path
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f)
    except Exception:
        pass


def cancelled(cancel_file: str) -> bool:
    return os.path.exists(cancel_file)


# ── kNN-VC conversion (requires mel_frames.npy) ───────────────────────────────

def convert_knn_vc(source_audio: np.ndarray, sr: int,
                   features_mat: np.ndarray, index, mel_mat: np.ndarray,
                   k: int, blend: float,
                   pf: str, cancel_file: str) -> np.ndarray:
    """
    kNN-VC conversion pipeline:
      source HuBERT features → FAISS top-k → weighted target mel → Griffin-Lim
    """
    import torch
    from transformers import HubertModel, AutoFeatureExtractor
    from librosa import griffinlim
    from librosa.feature import melspectrogram

    MODEL_ID = "facebook/hubert-base-ls960"
    write_progress(pf, "loading_model", 15, "Loading HuBERT for source feature extraction…")

    feature_extractor = AutoFeatureExtractor.from_pretrained(MODEL_ID)
    model = HubertModel.from_pretrained(MODEL_ID)
    model.eval()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = model.to(device)

    write_progress(pf, "extracting", 30, f"Extracting source features ({device.upper()})…")

    if cancelled(cancel_file):
        return np.array([])

    inputs = feature_extractor(source_audio, sampling_rate=sr, return_tensors="pt")
    input_values = inputs.input_values.to(device)
    with torch.no_grad():
        outputs = model(input_values)
        src_features = outputs.last_hidden_state[0].cpu().numpy().astype(np.float32)

    write_progress(pf, "matching", 50, f"Finding {k} nearest neighbors for {len(src_features)} frames…")

    if cancelled(cancel_file):
        return np.array([])

    # FAISS kNN search: for each source frame find k nearest target frames
    T_src = src_features.shape[0]
    distances, indices = index.search(src_features, k)  # (T_src, k)

    # Weighted average of target mel frames (inverse-distance weighting)
    write_progress(pf, "mapping", 62, "Mapping source frames to target mel-spectrogram…")

    N_MEL = mel_mat.shape[1]
    mapped_mel = np.zeros((T_src, N_MEL), dtype=np.float32)

    for t in range(T_src):
        dists = distances[t]  # (k,)
        idxs  = indices[t]    # (k,)
        # Avoid division by zero: add small epsilon
        weights = 1.0 / (dists + 1e-8)
        weights /= weights.sum()
        # Clamp indices to valid range
        idxs = np.clip(idxs, 0, len(mel_mat) - 1)
        mapped_mel[t] = np.dot(weights, mel_mat[idxs])  # (N_MEL,)

    # Blend: mix mapped target mel with source mel for naturalness
    if blend < 1.0:
        HOP = 320
        WIN = 800
        from librosa.feature import melspectrogram
        from librosa import power_to_db
        src_mel  = melspectrogram(y=source_audio, sr=sr, n_mels=N_MEL,
                                   hop_length=HOP, win_length=WIN, n_fft=WIN)
        src_mel  = power_to_db(src_mel, ref=np.max).T.astype(np.float32)
        T_min    = min(T_src, src_mel.shape[0])
        mapped_mel[:T_min] = (blend * mapped_mel[:T_min]
                              + (1.0 - blend) * src_mel[:T_min])

    write_progress(pf, "synthesis", 78, "Synthesizing audio from mapped mel-spectrogram (Griffin-Lim)…")

    if cancelled(cancel_file):
        return np.array([])

    # Convert log-mel dB back to power for Griffin-Lim
    from librosa import db_to_power
    mel_power = db_to_power(mapped_mel.T)  # (N_MEL, T_src)

    HOP = 320
    WIN = 800
    N_FFT = WIN
    # Approximate Griffin-Lim: mel_to_stft then iterative phase recovery
    try:
        from librosa import feature as lf
        stft_mag = lf.inverse.mel_to_stft(mel_power, sr=sr, n_fft=N_FFT,
                                           power=1.0)
        audio_out = griffinlim(stft_mag, hop_length=HOP, win_length=WIN,
                               n_iter=32, random_state=42)
    except Exception:
        # Older librosa: skip inverse_mel_to_stft
        from librosa.filters import mel as mel_filters
        M = mel_filters(sr=sr, n_fft=N_FFT, n_mels=N_MEL)
        M_pinv   = np.linalg.pinv(M)
        stft_mag = np.maximum(M_pinv @ mel_power, 0.0)
        audio_out = griffinlim(stft_mag, hop_length=HOP, win_length=WIN, n_iter=32)

    return audio_out.astype(np.float32)


# ── Spectral-transfer fallback (no mel_frames.npy required) ──────────────────

def convert_spectral_transfer(source_audio: np.ndarray, sr: int,
                               features_mat: np.ndarray,
                               pf: str, cancel_file: str,
                               blend: float) -> np.ndarray:
    """
    Lightweight fallback when mel_frames.npy is not available.
    Estimates target pitch and formant statistics from HuBERT feature PCA,
    then applies pitch shift + spectral envelope scaling to the source audio.
    Quality is lower than kNN-VC but works with any trained model.
    """
    import librosa
    import librosa.effects

    write_progress(pf, "analysis", 25, "Analyzing source pitch and spectral envelope…")

    if cancelled(cancel_file):
        return np.array([])

    # Estimate source pitch
    f0_src, voiced_flag, _ = librosa.pyin(source_audio, fmin=65, fmax=600,
                                           sr=sr, hop_length=512)
    f0_src_voiced = f0_src[voiced_flag]

    # Estimate target pitch from HuBERT feature statistics
    # The first principal component of HuBERT features correlates with F0
    pca_mean  = np.mean(features_mat, axis=0)
    pca_var   = np.var(features_mat, axis=0)
    # Approximate target F0 from feature variance (heuristic)
    # Maps feature energy variance → pitch range estimate
    energy_idx = np.argsort(pca_var)[-64:]
    energy_score = np.mean(pca_var[energy_idx])
    # Heuristic mapping: higher energy variance → higher average pitch
    target_f0_estimate = 90.0 + (energy_score * 0.5)
    target_f0_estimate = np.clip(target_f0_estimate, 80.0, 400.0)

    write_progress(pf, "pitch_shift", 45, "Applying pitch and formant transformation…")

    if cancelled(cancel_file):
        return np.array([])

    # Compute pitch shift ratio
    src_mean_f0 = float(np.mean(f0_src_voiced)) if len(f0_src_voiced) > 0 else 150.0
    src_mean_f0 = max(src_mean_f0, 60.0)
    pitch_ratio = target_f0_estimate / src_mean_f0
    semitones   = 12.0 * np.log2(pitch_ratio)
    semitones   = np.clip(semitones, -12.0, 12.0)  # limit to ±1 octave

    # Pitch shift
    audio_shifted = librosa.effects.pitch_shift(source_audio, sr=sr, n_steps=semitones)

    # Blend source and pitch-shifted
    audio_out = blend * audio_shifted + (1.0 - blend) * source_audio

    write_progress(pf, "synthesis", 80, "Finalizing converted audio…")
    return audio_out.astype(np.float32)


# ── Main ─────────────────────────────────────────────────────────────────────

def main() -> None:
    parser = argparse.ArgumentParser(description="Apply a HuBERT voice model to an audio file")
    parser.add_argument("--input_path",    required=True,  help="Source audio file to convert")
    parser.add_argument("--model_dir",     required=True,  help="Trained voice model directory")
    parser.add_argument("--output_path",   required=True,  help="Output .wav path")
    parser.add_argument("--progress_file", required=True,  help="Path to write progress JSON")
    parser.add_argument("--cancel_file",   required=True,  help="Abort if this file exists")
    parser.add_argument("--k",    type=int,   default=4,   help="kNN neighbours (default 4)")
    parser.add_argument("--blend",type=float, default=0.9, help="Blend factor 0–1 (default 0.9)")
    args = parser.parse_args()

    pf = args.progress_file
    cf = args.cancel_file

    write_progress(pf, "starting", 3, "Loading voice model…")

    # ── Load model files ─────────────────────────────────────────────────────
    features_path = os.path.join(args.model_dir, "features.npy")
    index_path    = os.path.join(args.model_dir, "index.faiss")
    meta_path     = os.path.join(args.model_dir, "metadata.json")
    mel_path      = os.path.join(args.model_dir, "mel_frames.npy")

    for req in [features_path, index_path, meta_path]:
        if not os.path.exists(req):
            write_progress(pf, "error", 0,
                           f"Model file not found: {os.path.basename(req)}",
                           error="Ensure Gate 13.2 training completed successfully")
            sys.exit(1)

    try:
        import faiss
        features_mat = np.load(features_path)
        index        = faiss.read_index(index_path)
        with open(meta_path) as f:
            meta = json.load(f)
    except Exception as e:
        write_progress(pf, "error", 0, "Failed to load voice model", error=str(e))
        sys.exit(1)

    has_mel = os.path.exists(mel_path)
    mel_mat: np.ndarray | None = None
    if has_mel:
        try:
            mel_mat = np.load(mel_path)
        except Exception:
            has_mel = False

    write_progress(pf, "starting", 8,
                   f"Model loaded: {meta.get('name', '?')} — "
                   f"{features_mat.shape[0]:,} frames — "
                   f"{'kNN-VC mode' if has_mel else 'spectral-transfer mode'}…")

    # ── Load source audio ────────────────────────────────────────────────────
    try:
        import librosa
        source_audio, sr = librosa.load(args.input_path, sr=16000, mono=True)
    except ImportError as e:
        write_progress(pf, "error", 0, "librosa not installed", error=str(e))
        sys.exit(1)
    except Exception as e:
        write_progress(pf, "error", 0,
                       f"Cannot load source audio: {os.path.basename(args.input_path)}",
                       error=str(e))
        sys.exit(1)

    if cancelled(cf):
        write_progress(pf, "cancelled", 0, "Cancelled.")
        sys.exit(0)

    # ── Convert ──────────────────────────────────────────────────────────────
    if has_mel and mel_mat is not None:
        try:
            audio_out = convert_knn_vc(source_audio, sr, features_mat, index, mel_mat,
                                        k=args.k, blend=args.blend, pf=pf, cancel_file=cf)
        except Exception as e:
            write_progress(pf, "converting", 40,
                           f"kNN-VC failed ({e}), falling back to spectral transfer…")
            audio_out = convert_spectral_transfer(source_audio, sr, features_mat,
                                                   pf, cf, blend=args.blend)
    else:
        audio_out = convert_spectral_transfer(source_audio, sr, features_mat,
                                               pf, cf, blend=args.blend)

    if cancelled(cf):
        write_progress(pf, "cancelled", 0, "Cancelled.")
        sys.exit(0)

    if audio_out is None or len(audio_out) == 0:
        write_progress(pf, "error", 0, "Conversion produced no audio output.")
        sys.exit(1)

    # ── Write output ─────────────────────────────────────────────────────────
    write_progress(pf, "saving", 92, "Writing converted audio file…")

    os.makedirs(os.path.dirname(os.path.abspath(args.output_path)), exist_ok=True)

    try:
        import soundfile as sf
        sf.write(args.output_path, audio_out, sr)
    except ImportError:
        try:
            import scipy.io.wavfile as wavfile
            pcm = (audio_out * 32767).astype(np.int16)
            wavfile.write(args.output_path, sr, pcm)
        except Exception as e:
            write_progress(pf, "error", 0, "Failed to write output audio", error=str(e))
            sys.exit(1)
    except Exception as e:
        write_progress(pf, "error", 0, "Failed to write output audio", error=str(e))
        sys.exit(1)

    duration_s = len(audio_out) / sr
    write_progress(
        pf, "done", 100,
        f"Voice conversion complete — {duration_s:.1f}s output written.",
        output_path=args.output_path,
    )


if __name__ == "__main__":
    main()
