#!/usr/bin/env python3
"""
Standalone Sound Style (LoRA) training script for ACE-Step 1.5.
Called by More AI — do not run directly.

Args:
  --audio-dir       Directory containing reference audio files
  --output-dir      Where to write progress.json, tensors/, lora/
  --quality         fast | balanced | high | studio
  --name            Display name for this style
  --genres          Comma-separated genre tags (e.g. "hip-hop, trap")
  --mood            Comma-separated mood tags (e.g. "energetic, dark")
  --bpm             Detected or user-provided BPM (0 = skip)
  --is-instrumental Flag: no vocals in reference audio
  --acestep-dir     Path to ACE-Step 1.5 root (e.g. F:\\ACE-Step-1.5-0.1.7)
"""

import argparse
import json
import os
import subprocess
import sys
import time
import traceback as _tb


# ── Transformers auto-fix ─────────────────────────────────────────────────────
# ACE-Step 1.5 requires transformers>=4.51.0,<4.58.0.
# The function 'layer_type_validation' exists only in this range.
# Fix BEFORE any imports that would cache the wrong version in sys.modules.
# Uses subprocess.Popen (not os.execve) to restart — os.execve on Windows
# does not correctly quote arguments containing spaces.

_TF_MIN_MINOR = 51  # transformers 4.51+
_TF_MAX_MINOR = 58  # transformers < 4.58
_TF_TARGET    = "transformers>=4.51.0,<4.58.0"


def _transformers_minor() -> int:
    """Return the minor version of installed transformers, or -1 if not installed."""
    try:
        import transformers as _t
        parts = _t.__version__.split(".")
        return int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
    except Exception:
        return -1


def _maybe_fix_transformers(output_dir: str) -> None:
    """If transformers is outside 4.51–4.57, fix it and restart."""
    if os.environ.get("_TF_FIXED") == "1":
        return  # already attempted a fix on this run

    minor = _transformers_minor()
    if minor < 0:
        return  # not installed yet — will fail later with a clearer message
    if _TF_MIN_MINOR <= minor < _TF_MAX_MINOR:
        return  # already compatible

    direction = "Upgrading" if minor < _TF_MIN_MINOR else "Downgrading"
    _write(output_dir, "loading", 2,
           f"{direction} transformers (4.{minor} → 4.51–4.57) for ACE-Step 1.5…")

    result = subprocess.run(
        [sys.executable, "-m", "pip", "install",
         _TF_TARGET, "--quiet", "--no-warn-script-location"],
        capture_output=True, text=True
    )
    if result.returncode != 0:
        msg = (
            f"Auto-fix failed: could not install {_TF_TARGET}.\n\n"
            f"pip output:\n{result.stderr[:1000]}\n\n"
            "Manual fix — run this in a terminal:\n"
            f'  "{sys.executable}" -m pip install "{_TF_TARGET}"\n\n'
            f"Python: {sys.executable}"
        )
        _write(output_dir, "env_error", 0, msg, error=msg)
        sys.exit(1)

    # Restart so the freshly installed transformers is imported clean.
    env = os.environ.copy()
    env["_TF_FIXED"] = "1"
    proc = subprocess.Popen([sys.executable] + sys.argv, env=env)
    sys.exit(proc.wait())


# ── Progress helpers ──────────────────────────────────────────────────────────

def _write(output_dir, phase, percent, message, *, step=None, loss=None, error=None):
    data = {"phase": phase, "percent": percent, "message": message, "ts": time.time()}
    if step is not None:
        data["step"] = step
    if loss is not None:
        data["loss"] = round(float(loss), 6)
    if error is not None:
        data["error"] = error
    os.makedirs(output_dir, exist_ok=True)
    tmp   = os.path.join(output_dir, "progress.json.tmp")
    final = os.path.join(output_dir, "progress.json")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, final)


def _cancelled(output_dir):
    return os.path.exists(os.path.join(output_dir, "cancel.json"))


# ── Quality → training params ─────────────────────────────────────────────────

QUALITY_PRESETS = {
    "fast":     {"rank": 16,  "alpha": 32,  "epochs": 5,  "lr": 1e-4, "save_every": 2},
    "balanced": {"rank": 32,  "alpha": 64,  "epochs": 10, "lr": 1e-4, "save_every": 3},
    "high":     {"rank": 64,  "alpha": 128, "epochs": 20, "lr": 5e-5, "save_every": 5},
    "studio":   {"rank": 128, "alpha": 256, "epochs": 50, "lr": 2e-5, "save_every": 10},
}

# ── Main ──────────────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio-dir",       required=True)
    ap.add_argument("--output-dir",      required=True)
    ap.add_argument("--quality",         default="balanced", choices=list(QUALITY_PRESETS))
    ap.add_argument("--name",            default="My Style")
    ap.add_argument("--genres",          default="")
    ap.add_argument("--mood",            default="")
    ap.add_argument("--bpm",             type=float, default=0.0)
    ap.add_argument("--is-instrumental", action="store_true")
    ap.add_argument("--acestep-dir",     required=True)
    args = ap.parse_args()

    os.makedirs(args.output_dir, exist_ok=True)
    _write(args.output_dir, "loading", 0, "Checking Python environment…")

    # ── Auto-fix transformers version if needed ───────────────────────────────
    # This runs BEFORE any ACE-Step imports so the cached module is correct.
    _maybe_fix_transformers(args.output_dir)

    # Inject ACE-Step 1.5 so imports find the right version
    sys.path.insert(0, args.acestep_dir)
    os.environ["TOKENIZERS_PARALLELISM"] = "false"

    if _cancelled(args.output_dir):
        _write(args.output_dir, "cancelled", 0, "Cancelled before loading")
        return

    # ── Import training stack ─────────────────────────────────────────────────
    _write(args.output_dir, "loading", 5, "Loading AI model…")
    try:
        from acestep.handler import AceStepHandler
        from acestep.training.dataset_builder import DatasetBuilder
        from acestep.training.trainer import LoRATrainer
        from acestep.training.configs import LoRAConfig, TrainingConfig
    except ImportError as e:
        tb = _tb.format_exc()
        if "layer_type_validation" in tb:
            msg = _env_error_msg()
        else:
            msg = (
                f"Could not import ACE-Step 1.5 modules: {e}\n\n"
                "Check that:\n"
                "  • The ACE-Step 1.5 directory path is correct\n"
                "  • Required packages are installed: torch, peft, lightning, diffusers\n"
                f"  • Python: {sys.executable}"
            )
        _write(args.output_dir, "failed", 0, msg, error=tb)
        sys.exit(1)

    preset = QUALITY_PRESETS[args.quality]

    # ── Load model ────────────────────────────────────────────────────────────
    _write(args.output_dir, "loading", 8, "Loading AI model (1–2 min first time)…")
    try:
        handler = AceStepHandler()
        _msg, ok = handler.initialize_service(
            project_root=args.acestep_dir,
            config_path="acestep-v15-turbo",
            device="auto",
            use_flash_attention=True,
        )
        if not ok:
            raise RuntimeError(f"initialize_service reported failure: {_msg}")
    except Exception as e:
        tb = _tb.format_exc()
        if "layer_type_validation" in tb or "layer_type_validation" in str(e):
            msg = _env_error_msg()
            _write(args.output_dir, "env_error", 0, msg, error=tb)
        else:
            _write(args.output_dir, "failed", 0, f"Model load failed: {e}", error=tb)
        sys.exit(1)

    if _cancelled(args.output_dir):
        _write(args.output_dir, "cancelled", 0, "Cancelled after loading")
        return

    # ── Scan audio ────────────────────────────────────────────────────────────
    _write(args.output_dir, "scanning", 10, "Scanning your audio files…")
    try:
        # ACE-Step's path_safety module defaults safe_root to os.getcwd().
        # Since we run as a detached subprocess the cwd won't cover the
        # AppData paths we use for audio, tensors, and lora output.
        # Set the safe root to output_dir — every path the trainer touches
        # (audio/, tensors/, lora/) lives under it.
        # NOTE: using the drive root (C:\) does NOT work because
        # path_safety checks startswith(root + os.sep) which produces a
        # double-backslash prefix that real Windows paths never match.
        try:
            from acestep.training.path_safety import set_safe_root as _set_safe_root
            _set_safe_root(os.path.abspath(args.output_dir))
        except Exception:
            pass  # path_safety may not exist in all ACE-Step versions

        db = DatasetBuilder()
        samples, scan_msg = db.scan_directory(args.audio_dir)
        if not samples:
            _write(args.output_dir, "failed", 0,
                   f"No audio files found in {args.audio_dir}.\n"
                   "Make sure the files are MP3 or WAV format.",
                   error=scan_msg)
            sys.exit(1)
        _write(args.output_dir, "scanning", 15, f"Found {len(samples)} audio file(s)…")
    except Exception as e:
        _write(args.output_dir, "failed", 0, f"Scan failed: {e}", error=_tb.format_exc())
        sys.exit(1)

    # Apply user metadata to every sample.
    # ACE-Step requires sample.labeled=True and a non-empty caption string
    # for preprocess_to_tensors(preprocess_mode="lora") to include the sample.
    genres_list = [g.strip() for g in args.genres.split(",") if g.strip()]
    moods_list  = [m.strip() for m in args.mood.split(",")   if m.strip()]

    caption_parts = []
    if args.name:            caption_parts.append(args.name)
    if genres_list:          caption_parts.append(", ".join(genres_list))
    if moods_list:           caption_parts.append(", ".join(moods_list))
    if args.bpm > 0:         caption_parts.append(f"{int(args.bpm)} bpm")
    if args.is_instrumental: caption_parts.append("instrumental")
    caption = "; ".join(caption_parts) if caption_parts else "music"

    for idx in range(len(samples)):
        kwargs = {
            "labeled":          True,
            "caption":          caption,
            "is_instrumental":  args.is_instrumental,
        }
        if genres_list: kwargs["genres"] = genres_list
        if moods_list:  kwargs["moods"]  = moods_list
        if args.bpm > 0: kwargs["bpm"]   = args.bpm
        try:
            db.update_sample(idx, **kwargs)
        except Exception:
            pass  # metadata is best-effort

    if _cancelled(args.output_dir):
        _write(args.output_dir, "cancelled", 0, "Cancelled during scanning")
        return

    # ── Preprocess to tensors ─────────────────────────────────────────────────
    _write(args.output_dir, "preprocessing", 20, "Preparing your audio for training…")
    tensor_dir = os.path.join(args.output_dir, "tensors")
    os.makedirs(tensor_dir, exist_ok=True)
    try:
        tensor_paths, _pmsg = db.preprocess_to_tensors(
            handler, tensor_dir, max_duration=240.0, preprocess_mode="lora"
        )
        if not tensor_paths:
            _write(args.output_dir, "failed", 0,
                   "Preprocessing produced no tensor files.\n"
                   "Check that your audio files are not corrupted.",
                   error=_pmsg)
            sys.exit(1)
        _write(args.output_dir, "preprocessing", 45,
               f"Prepared {len(tensor_paths)} audio segment(s). Starting training…")
    except Exception as e:
        _write(args.output_dir, "failed", 0, f"Preprocessing failed: {e}", error=_tb.format_exc())
        sys.exit(1)

    if _cancelled(args.output_dir):
        _write(args.output_dir, "cancelled", 0, "Cancelled during preprocessing")
        return

    # ── Training ──────────────────────────────────────────────────────────────
    lora_out = os.path.join(args.output_dir, "lora")
    os.makedirs(lora_out, exist_ok=True)

    lora_cfg  = LoRAConfig(r=preset["rank"], alpha=preset["alpha"], dropout=0.1)
    train_cfg = TrainingConfig(
        learning_rate=preset["lr"],
        batch_size=1,
        gradient_accumulation_steps=4,
        max_epochs=preset["epochs"],
        save_every_n_epochs=preset["save_every"],
        output_dir=lora_out,
        gradient_checkpointing=True,
    )

    training_state = {"stop": False}
    trainer = LoRATrainer(handler, lora_cfg, train_cfg)

    steps_per_epoch = max(1, len(tensor_paths))
    total_steps_est = preset["epochs"] * steps_per_epoch
    last_step = 0

    _write(args.output_dir, "training", 50, "Training your Sound Style…")
    try:
        for step, loss, _status in trainer.train_from_preprocessed(
            tensor_dir, training_state=training_state
        ):
            last_step = step
            if _cancelled(args.output_dir):
                training_state["stop"] = True
                _write(args.output_dir, "cancelled", 0, "Training cancelled by user")
                return
            pct = 50 + int(min(step / max(total_steps_est, 1), 1.0) * 46)
            _write(args.output_dir, "training", pct,
                   f"Training… step {step}", step=step, loss=loss)
    except Exception as e:
        _write(args.output_dir, "failed", 0,
               f"Training failed at step {last_step}: {e}", error=_tb.format_exc())
        sys.exit(1)

    # ── Write style metadata ──────────────────────────────────────────────────
    final_lora = os.path.join(lora_out, "final")
    genres_list2 = [g.strip() for g in args.genres.split(",") if g.strip()]
    moods_list2  = [m.strip() for m in args.mood.split(",")   if m.strip()]
    metadata = {
        "name":             args.name,
        "quality":          args.quality,
        "genres":           genres_list2,
        "mood":             moods_list2,
        "bpm":              args.bpm,
        "is_instrumental":  args.is_instrumental,
        "lora_dir":         final_lora,
        "ref_track_count":  len(samples),
        "total_steps":      last_step,
        "created_at":       time.time(),
        "status":           "ready",
    }
    with open(os.path.join(args.output_dir, "style_meta.json"), "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)

    _write(args.output_dir, "done", 100, "Your Sound Style is ready!")


def _env_error_msg() -> str:
    return (
        "Python environment is not compatible with ACE-Step 1.5 training.\n\n"
        "ACE-Step 1.5 requires transformers 4.51–4.57.\n"
        "The 'layer_type_validation' function only exists in this range.\n\n"
        "The auto-fix tried to install the right version but it may not have taken effect.\n\n"
        "Manual fix — run this in a terminal:\n"
        f'  \"{sys.executable}\" -m pip install \"transformers>=4.51.0,<4.58.0\"\n\n'
        "Then click 'Try Again'."
    )


if __name__ == "__main__":
    main()
