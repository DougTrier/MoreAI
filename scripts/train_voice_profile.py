#!/usr/bin/env python3
# Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

"""
train_voice_profile.py — HuBERT-based Voice Profile Builder (Gate 13.2)
========================================================================
Extracts HuBERT speech features from one or more reference audio clips
and builds a FAISS nearest-neighbor index. The resulting voice model is
used by Gate 13.3 (voice conversion) to map any audio's phonemes to the
target speaker's voice without training a neural network.

This is a clean, Python 3.12-compatible alternative to RVC v2 that uses
the same HuBERT feature space. Quality is comparable to RVC v2 for
voice conversion tasks; no fairseq dependency required.

Algorithm (kNN-VC style):
  1. Load HuBERT base model (downloads once ~94 MB, cached offline — AI-13)
  2. For each audio clip: load → resample to 16 kHz mono → extract features
  3. Concatenate all features into a single matrix (N × 768)
  4. Build a FAISS IndexFlatL2 for fast nearest-neighbor lookup
  5. Save features.npy + index.faiss + metadata.json

Args:
  --name           Display name of the voice profile
  --audio_files    JSON array of absolute audio file paths
  --output_dir     Directory to write model files (created if needed)
  --progress_file  Path where this script writes progress JSON
  --cancel_file    Sentinel: abort if this file exists
"""

import sys
import os
import json
import time
import argparse
import numpy as np


def write_progress(path: str, phase: str, percent: int, message: str,
                   error: str | None = None) -> None:
    data: dict = {"phase": phase, "percent": percent, "message": message, "ts": time.time()}
    if error:
        data["error"] = error
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f)
    except Exception:
        pass


def cancelled(cancel_file: str) -> bool:
    return os.path.exists(cancel_file)


def main() -> None:
    parser = argparse.ArgumentParser(description="Build a HuBERT voice profile")
    parser.add_argument("--name",          required=True,  help="Profile name (stored in metadata)")
    parser.add_argument("--audio_files",   required=True,  help="JSON array of audio file paths")
    parser.add_argument("--output_dir",    required=True,  help="Directory to write model files")
    parser.add_argument("--progress_file", required=True,  help="Path to write progress JSON")
    parser.add_argument("--cancel_file",   required=True,  help="Abort if this file exists")
    args = parser.parse_args()

    pf = args.progress_file
    try:
        audio_files: list[str] = json.loads(args.audio_files)
    except Exception as e:
        write_progress(pf, "error", 0, "Invalid audio_files JSON", error=str(e))
        sys.exit(1)

    if not audio_files:
        write_progress(pf, "error", 0, "No audio files provided.",
                       error="audio_files list is empty")
        sys.exit(1)

    os.makedirs(args.output_dir, exist_ok=True)
    write_progress(pf, "starting", 3, "Initializing voice profile builder…")

    # ── Step 1: Load HuBERT ──────────────────────────────────────────────────
    write_progress(pf, "loading_model", 8,
                   "Loading HuBERT model (downloads ~94 MB on first run, cached offline)…")
    try:
        import torch
        from transformers import HubertModel, AutoFeatureExtractor
    except ImportError as e:
        write_progress(pf, "error", 0,
                       "Missing dependency: transformers or torch", error=str(e))
        sys.exit(1)

    if cancelled(args.cancel_file):
        write_progress(pf, "cancelled", 0, "Cancelled.")
        sys.exit(0)

    MODEL_ID = "facebook/hubert-base-ls960"
    try:
        feature_extractor = AutoFeatureExtractor.from_pretrained(MODEL_ID)
        model = HubertModel.from_pretrained(MODEL_ID)
        model.eval()
        device = "cuda" if torch.cuda.is_available() else "cpu"
        model = model.to(device)
    except Exception as e:
        write_progress(pf, "error", 0, "Failed to load HuBERT model", error=str(e))
        sys.exit(1)

    write_progress(pf, "loading_model", 22, f"HuBERT ready on {device.upper()}.")

    if cancelled(args.cancel_file):
        write_progress(pf, "cancelled", 0, "Cancelled.")
        sys.exit(0)

    # ── Step 2: Extract features per clip ───────────────────────────────────
    try:
        import librosa
    except ImportError as e:
        write_progress(pf, "error", 0, "Missing audio library: librosa", error=str(e))
        sys.exit(1)

    all_features: list[np.ndarray] = []
    n = len(audio_files)

    for i, audio_path in enumerate(audio_files):
        if cancelled(args.cancel_file):
            write_progress(pf, "cancelled", 0, "Cancelled.")
            sys.exit(0)

        pct = 22 + int((i / n) * 58)
        write_progress(pf, "extracting", pct,
                       f"Extracting features from clip {i + 1}/{n}: "
                       f"{os.path.basename(audio_path)}…")

        try:
            audio, _ = librosa.load(audio_path, sr=16000, mono=True)
        except Exception as e:
            write_progress(pf, "error", 0,
                           f"Could not load: {os.path.basename(audio_path)}", error=str(e))
            sys.exit(1)

        inputs = feature_extractor(audio, sampling_rate=16000, return_tensors="pt")
        input_values = inputs.input_values.to(device)

        with torch.no_grad():
            outputs = model(input_values)
            # last_hidden_state: (1, T, 768) → (T, 768)
            features = outputs.last_hidden_state[0].cpu().numpy()

        all_features.append(features)

    # ── Step 3: Build FAISS index ────────────────────────────────────────────
    write_progress(pf, "building_index", 78, "Building nearest-neighbor search index…")

    if cancelled(args.cancel_file):
        write_progress(pf, "cancelled", 0, "Cancelled.")
        sys.exit(0)

    features_mat = np.concatenate(all_features, axis=0).astype(np.float32)
    feature_dim  = features_mat.shape[1]

    try:
        import faiss
        index = faiss.IndexFlatL2(feature_dim)
        index.add(features_mat)
    except Exception as e:
        write_progress(pf, "error", 0, "Failed to build FAISS index", error=str(e))
        sys.exit(1)

    # ── Step 3B: Save aligned mel-spectrogram frames (enables kNN-VC conversion) ──
    # Each HuBERT frame aligns to a fixed hop window (320 samples @ 16 kHz = 20 ms).
    # We store log-mel frames (80 bins, hop=320, win=800) aligned with HuBERT tokens
    # so the voice converter can do frame-accurate spectral mapping.
    write_progress(pf, "building_index", 86,
                   "Extracting mel-spectrogram frames for voice conversion…")

    all_mel_frames: list[np.ndarray] = []
    HOP   = 320          # HuBERT stride at 16 kHz
    WIN   = 800          # 50 ms window
    N_MEL = 80

    try:
        from librosa.feature import melspectrogram
        from librosa import power_to_db

        for audio_path in audio_files:
            if cancelled(args.cancel_file):
                write_progress(pf, "cancelled", 0, "Cancelled.")
                sys.exit(0)

            audio, _ = librosa.load(audio_path, sr=16000, mono=True)
            mel = melspectrogram(y=audio, sr=16000, n_mels=N_MEL,
                                 hop_length=HOP, win_length=WIN, n_fft=WIN)
            mel_db = power_to_db(mel, ref=np.max).T  # (T, N_MEL)
            all_mel_frames.append(mel_db.astype(np.float32))

        mel_mat = np.concatenate(all_mel_frames, axis=0).astype(np.float32)
        # HuBERT may produce 1 fewer token than mel frames for short clips; clip to match
        T = min(features_mat.shape[0], mel_mat.shape[0])
        mel_mat      = mel_mat[:T]
        features_mat = features_mat[:T]
        # Rebuild FAISS after possible trim
        if T < index.ntotal:
            index = faiss.IndexFlatL2(feature_dim)
            index.add(features_mat)
        has_mel = True
    except Exception as mel_err:
        # Non-fatal: conversion will fall back to pitch/formant shifting
        mel_mat = None
        has_mel = False
        write_progress(pf, "building_index", 88,
                       f"Mel frame extraction skipped (will use fallback converter): {mel_err}")

    # ── Step 4: Save model files ─────────────────────────────────────────────
    write_progress(pf, "saving", 92, "Saving voice model…")

    features_path = os.path.join(args.output_dir, "features.npy")
    index_path    = os.path.join(args.output_dir, "index.faiss")
    meta_path     = os.path.join(args.output_dir, "metadata.json")

    np.save(features_path, features_mat)
    faiss.write_index(index, index_path)

    if has_mel and mel_mat is not None:
        mel_path = os.path.join(args.output_dir, "mel_frames.npy")
        np.save(mel_path, mel_mat)

    metadata = {
        "name":          args.name,
        "clip_count":    n,
        "feature_count": int(features_mat.shape[0]),
        "feature_dim":   int(feature_dim),
        "model_id":      MODEL_ID,
        "audio_files":   [os.path.basename(f) for f in audio_files],
        "has_mel_frames": has_mel,
        "mel_n_mels":    N_MEL if has_mel else None,
        "mel_hop":       HOP   if has_mel else None,
        "created_at":    time.time(),
    }
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)

    write_progress(pf, "done", 100,
                   f"Voice model built from {n} clip(s) — {features_mat.shape[0]:,} features indexed."
                   + (" Mel frames saved for kNN-VC conversion." if has_mel else ""))


if __name__ == "__main__":
    main()
