#!/usr/bin/env python3
# Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

"""
extract_vocals.py — Vocal isolation via audio-separator (MDX-Net / UVR5)
=========================================================================
Separates vocals from any audio or music file. Reports progress via a
JSON file so the Tauri layer can display live updates. Checks for a
cancel-sentinel file before each major step.

Model weights (MDX23C-8KFFT-InstVoc_HQ.ckpt) download once on first run
to ~/.cache/audio-separator-models — fully offline on every subsequent run.

Args:
  --input          Path to input audio file (wav, mp3, flac, m4a, ogg, etc.)
  --output_dir     Directory to write the extracted vocals WAV
  --progress_file  Path where this script writes progress JSON
  --cancel_file    Path of cancel-sentinel; if this file exists, abort
  --output_name    Stem for the output filename (default: "vocals")
"""

import sys
import os
import json
import time
import shutil
import argparse
import subprocess


def _ensure_ffmpeg():
    """Add static-ffmpeg binaries to PATH so audio-separator can find ffmpeg.
    If static-ffmpeg isn't installed, try to install it first. Falls back silently
    if system ffmpeg is already present."""
    try:
        import static_ffmpeg
        static_ffmpeg.add_paths()
        return
    except ImportError:
        pass
    # Not installed — install it (one-time, ~60 MB)
    result = subprocess.run(
        [sys.executable, "-m", "pip", "install", "--quiet", "static-ffmpeg>=2.5"],
        capture_output=True,
    )
    if result.returncode == 0:
        try:
            import static_ffmpeg
            static_ffmpeg.add_paths()
        except Exception:
            pass


def write_progress(path: str, phase: str, percent: int, message: str,
                   output_path: str | None = None, error: str | None = None):
    data: dict = {
        "phase":   phase,
        "percent": percent,
        "message": message,
        "ts":      time.time(),
    }
    if output_path:
        data["output_path"] = output_path
    if error:
        data["error"] = error
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f)
    except Exception:
        pass


def cancelled(cancel_file: str) -> bool:
    return os.path.exists(cancel_file)


def main():
    parser = argparse.ArgumentParser(description="Extract vocals from audio")
    parser.add_argument("--input",         required=True)
    parser.add_argument("--output_dir",    required=True)
    parser.add_argument("--progress_file", required=True)
    parser.add_argument("--cancel_file",   required=True)
    parser.add_argument("--output_name",   default="vocals")
    parser.add_argument("--model_file",    default="vocals_mel_band_roformer.ckpt",
                        help="Model filename to use for separation")
    args = parser.parse_args()

    pf = args.progress_file
    os.makedirs(args.output_dir, exist_ok=True)

    write_progress(pf, "starting", 3, "Initializing vocal extractor…")

    # Ensure FFmpeg is on PATH before audio-separator checks for it
    _ensure_ffmpeg()

    if cancelled(args.cancel_file):
        write_progress(pf, "cancelled", 0, "Cancelled.")
        sys.exit(0)

    # ── Step 1: Ensure audio-separator is installed ─────────────────────────
    try:
        from audio_separator.separator import Separator  # type: ignore
        write_progress(pf, "loading", 15, "audio-separator ready — loading model…")
    except ImportError:
        write_progress(pf, "installing", 8,
                       "Installing audio-separator (one-time setup, ~200 MB)…")
        import subprocess
        result = subprocess.run(
            [sys.executable, "-m", "pip", "install", "--quiet",
             "audio-separator[cpu]>=0.23.3", "static-ffmpeg>=2.5"],
            capture_output=True, text=True,
        )
        if result.returncode != 0:
            write_progress(pf, "error", 0, "pip install failed",
                           error=(result.stderr or result.stdout)[:1000])
            sys.exit(1)
        try:
            from audio_separator.separator import Separator  # type: ignore
        except ImportError as exc:
            write_progress(pf, "error", 0,
                           "Import failed after install", error=str(exc))
            sys.exit(1)
        write_progress(pf, "loading", 18, "audio-separator installed — loading model…")

    if cancelled(args.cancel_file):
        write_progress(pf, "cancelled", 0, "Cancelled.")
        sys.exit(0)

    # ── Step 2: Load model ──────────────────────────────────────────────────
    # MDX23C-8KFFT-InstVoc_HQ.ckpt: best MDX-Net model for vocals vs. instrumentals.
    # Weights cache to ~/.cache/audio-separator-models after first download.
    # Use stable cross-drive cache path — won't change regardless of which drive Python runs from
    model_cache_dir = os.path.join(os.path.expanduser("~"), ".cache", "audio-separator-models")
    os.makedirs(model_cache_dir, exist_ok=True)

    primary_model  = args.model_file
    fallback_model = "MDX23C-8KFFT-InstVoc_HQ.ckpt"

    write_progress(pf, "model_loading", 20,
                   f"Loading {primary_model} (first run downloads model, cached after)…")
    try:
        separator = Separator(
            output_dir=args.output_dir,
            model_file_dir=model_cache_dir,
            output_format="wav",
            normalization_threshold=0.9,
            output_single_stem="Vocals",
        )
        separator.load_model(model_filename=primary_model)
    except Exception as exc_primary:
        if primary_model != fallback_model:
            write_progress(pf, "model_loading", 22,
                           f"Model load failed, trying fallback…")
            try:
                separator = Separator(
                    output_dir=args.output_dir,
                    model_file_dir=model_cache_dir,
                    output_format="wav",
                    normalization_threshold=0.9,
                    output_single_stem="Vocals",
                )
                separator.load_model(model_filename=fallback_model)
            except Exception as exc_fb:
                write_progress(pf, "error", 0, "Model load failed", error=str(exc_fb))
                sys.exit(1)
        else:
            write_progress(pf, "error", 0, "Model load failed", error=str(exc_primary))
            sys.exit(1)

    write_progress(pf, "separating", 40, "Separating vocals from music…")

    if cancelled(args.cancel_file):
        write_progress(pf, "cancelled", 0, "Cancelled.")
        sys.exit(0)

    # ── Step 3: Separate ────────────────────────────────────────────────────
    try:
        output_files = separator.separate(args.input)
    except Exception as exc:
        # Retry without output_single_stem if the installed version doesn't support it
        try:
            separator2 = Separator(
                output_dir=args.output_dir,
                model_file_dir=model_cache_dir,
                output_format="wav",
                normalization_threshold=0.9,
            )
            separator2.load_model(model_filename=PRIMARY_MODEL)
            output_files = separator2.separate(args.input)
        except Exception as exc2:
            write_progress(pf, "error", 0, "Separation failed", error=str(exc2))
            sys.exit(1)

    write_progress(pf, "finalizing", 90, "Locating vocals output…")

    # ── Step 4: Find the vocals stem ────────────────────────────────────────
    # separator.separate() may return bare filenames (no directory prefix).
    # Resolve each against output_dir so os.path.exists() works correctly.
    def resolve(f: str) -> str:
        if os.path.isabs(f) and os.path.exists(f):
            return f
        candidate = os.path.join(args.output_dir, os.path.basename(f))
        if os.path.exists(candidate):
            return candidate
        return f  # fall through; existence check below will catch it

    output_files = [resolve(f) for f in output_files]

    # Also scan output_dir for any .wav files created during this run
    # (catches cases where separate() returns empty or wrong paths)
    dir_wavs = [
        os.path.join(args.output_dir, fn)
        for fn in os.listdir(args.output_dir)
        if fn.lower().endswith(".wav") and fn != "progress.json"
    ]
    for dw in dir_wavs:
        if dw not in output_files:
            output_files.append(dw)

    log_lines = [f"output_files ({len(output_files)}): {output_files}",
                 f"dir_wavs: {dir_wavs}"]

    vocals_file = None
    for f in output_files:
        fname = os.path.basename(f).lower()
        if "vocal" in fname and "instrument" not in fname:
            vocals_file = f
            break

    if vocals_file is None and output_files:
        vocals_file = output_files[0]

    log_lines.append(f"vocals_file: {vocals_file}")
    log_text = "\n".join(log_lines)

    if vocals_file is None or not os.path.exists(vocals_file):
        write_progress(pf, "error", 0, "No vocals output file found",
                       error=f"output_dir contents: {os.listdir(args.output_dir)}\n{log_text}")
        sys.exit(1)

    # Rename to clean output name
    ext = os.path.splitext(vocals_file)[1] or ".wav"
    final_path = os.path.join(args.output_dir, f"{args.output_name}{ext}")
    if os.path.abspath(vocals_file) != os.path.abspath(final_path):
        shutil.move(vocals_file, final_path)
    else:
        final_path = vocals_file

    # Remove instrumental track — save disk space
    for f in output_files:
        if os.path.exists(f) and os.path.abspath(f) != os.path.abspath(final_path):
            try:
                os.remove(f)
            except Exception:
                pass

    write_progress(pf, "done", 100, "Vocals extracted successfully",
                   output_path=final_path)


if __name__ == "__main__":
    main()
