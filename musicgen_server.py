"""
More AI — ACE-Step Music Server
================================
Generates full vocal songs from lyrics + style using ACE-Step v1-3.5B.
Runs on port 7861.

Endpoints:
  GET  /           health check
  POST /generate   style+lyrics → JSON { mp3_path, wav_path, score, seed_used, elapsed_s }
  POST /lyrics     title+styles → generated song lyrics (Qwen 1.5B)
  POST /styles     title/theme  → suggested style tags  (Qwen 1.5B)
  POST /chat       multi-turn assistant using the text model

Auto-started by the More AI app — no manual setup needed.
First run downloads ACE-Step weights (~7 GB) and Qwen weights (~2 GB).

Requirements (installed automatically by More AI):
    torch (CUDA)  torchaudio  soundfile  lameenc  fastapi  uvicorn
    ace-step  transformers  accelerate  scipy  pyloudnorm
"""

import time
import logging
import os
import random
import tempfile
import threading
import traceback as _traceback
import uuid
from typing import Optional
import numpy as np
import soundfile as sf
import lameenc

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("acestep")

PORT             = 7861
SERVER_VERSION   = "20260501-13"  # bump this whenever pipeline params change
TEXT_MODEL_ID    = "Qwen/Qwen2.5-1.5B-Instruct"

# Model is set via --model CLI argument (passed by the More AI app)
import argparse as _argparse
_ap = _argparse.ArgumentParser(add_help=False)
_ap.add_argument("--model", default="ACE-Step/ACE-Step-v1-3.5B")
_ap.add_argument("--token", default="")  # CAT-5-002: session auth token
_args, _ = _ap.parse_known_args()
MODEL_ID = _args.model
_SESSION_TOKEN = _args.token
log.info(f"Model: {MODEL_ID}")

# Force temp writes to C:\ — prevents heavy I/O from hitting the USB-attached NVMe (G:),
# which triggers a stornvme null pointer crash under sustained load.
_TMP_BASE    = os.path.join(os.environ.get('SYSTEMDRIVE', 'C:') + os.sep, 'tmp', 'acestep')
_RESULTS_DIR = os.path.join(_TMP_BASE, 'results')
os.makedirs(_TMP_BASE, exist_ok=True)
os.makedirs(_RESULTS_DIR, exist_ok=True)

# Persistent generation log — survives crashes, lets us diagnose 500 errors after the fact
_LOG_FILE = os.path.join(_TMP_BASE, 'generation.log')

def _log(event: str, **kwargs):
    import json
    entry = {"time": time.strftime("%Y-%m-%dT%H:%M:%S"), "event": event, **kwargs}
    try:
        with open(_LOG_FILE, 'a', encoding='utf-8') as f:
            f.write(json.dumps(entry) + '\n')
    except Exception:
        pass
    log.info(f"[gen] {event} {kwargs}")


# ── Mastering presets ─────────────────────────────────────────────────────────
#
# lufs:  integrated loudness target (EBU R128 — streaming/broadcast standards)
# drive: tanh saturation strength — adds analogue warmth, gently compresses peaks
# hpf:   high-pass filter at 30 Hz — removes sub-bass generation artifacts

MASTERING_PRESETS = {
    "draft":      {"lufs": -18.0, "drive": 1.0,  "hpf": False},  # quick preview, minimal processing
    "stream":     {"lufs": -14.0, "drive": 1.1,  "hpf": True},   # Spotify / Apple Music standard
    "broadcast":  {"lufs": -14.0, "drive": 1.15, "hpf": True},   # broadcast / sync licensing
    "commercial": {"lufs": -12.0, "drive": 1.25, "hpf": True},   # commercial release loudness
}


# ── Load ACE-Step ─────────────────────────────────────────────────────────────

import torch
DTYPE = "bfloat16" if torch.cuda.is_available() else "float32"
log.info(f"CUDA: {torch.cuda.is_available()} | dtype: {DTYPE}")


def _resolve_lora_dir(lora_path: str) -> str:
    """Ensure lora_path contains pytorch_lora_weights.safetensors.

    ACE-Step 1.5 trainer saves as adapter/adapter_model.safetensors but the
    installed pipeline's load_lora hardcodes 'pytorch_lora_weights.safetensors'.
    Copy the file on first use so the pipeline can find it.
    """
    import shutil
    target = os.path.join(lora_path, "pytorch_lora_weights.safetensors")
    if os.path.isfile(target):
        return lora_path
    # Look for adapter/adapter_model.safetensors (ACE-Step 1.5 trainer output)
    candidate = os.path.join(lora_path, "adapter", "adapter_model.safetensors")
    if os.path.isfile(candidate):
        shutil.copy2(candidate, target)
        _log("lora_renamed", src=candidate, dst=target)
        return lora_path
    # Fall back: find any .safetensors in the directory
    for fname in os.listdir(lora_path) if os.path.isdir(lora_path) else []:
        if fname.endswith(".safetensors"):
            shutil.copy2(os.path.join(lora_path, fname), target)
            _log("lora_renamed", src=fname, dst=target)
            return lora_path
    return lora_path  # let pipeline fail with its own message


def _is_v15(model_id: str) -> bool:
    return "v15" in model_id or "v1.5" in model_id.lower() or "acestep-v1" in model_id.lower()


def _load_pipeline(model_id: str, device_id: int, dtype: str):
    """Load ACEStepPipeline for v1 or v1.5 models."""
    from acestep.pipeline_ace_step import ACEStepPipeline
    if _is_v15(model_id):
        # v1.5 uses config_path — the short model name (e.g. "acestep-v15-xl-sft")
        config_path = model_id.split("/")[-1]
        log.info(f"Loading ACE-Step v1.5 ({config_path})…")
        try:
            return ACEStepPipeline(config_path=config_path, device_id=device_id, dtype=dtype)
        except TypeError:
            log.warning("config_path not accepted, trying checkpoint_dir")
            return ACEStepPipeline(checkpoint_dir=model_id, device_id=device_id, dtype=dtype)
    else:
        log.info(f"Loading ACE-Step v1 ({model_id})…")
        return ACEStepPipeline(checkpoint_dir=None, device_id=device_id, dtype=dtype)


log.info(f"Loading pipeline for {MODEL_ID}…")
_pipeline = _load_pipeline(MODEL_ID, device_id=0, dtype=DTYPE)
_pipeline_on_cpu = not torch.cuda.is_available()
log.info("ACE-Step ready.")


# ── Generation progress tracking ──────────────────────────────────────────────

_gen_lock     = threading.Lock()
_gen_progress = {"phase": "idle", "step": 0, "total": 0, "candidate": 1, "of": 1}


def _install_step_hook(total_steps: int, candidate: int, of_candidates: int):
    """Wrap the scheduler's step method to count denoising steps."""
    with _gen_lock:
        _gen_progress.update(phase="generating", step=0, total=total_steps,
                              candidate=candidate, of=of_candidates)
    sched = getattr(_pipeline, 'scheduler', None)
    if sched is None or not callable(getattr(sched, 'step', None)):
        return None
    original_step = sched.step
    count = [0]

    def _hooked(*args, **kwargs):
        result = original_step(*args, **kwargs)
        count[0] += 1
        with _gen_lock:
            _gen_progress["step"] = min(count[0], total_steps)
        return result

    sched.step = _hooked
    return (sched, original_step)


def _remove_step_hook(hook_info):
    if hook_info:
        sched, original = hook_info
        sched.step = original


# ── Lazy text model (Qwen 1.5B) ──────────────────────────────────────────────

_text_model     = None
_text_tokenizer = None

def _get_text_model():
    global _text_model, _text_tokenizer
    if _text_model is not None:
        return _text_model, _text_tokenizer
    log.info(f"Loading text model ({TEXT_MODEL_ID})…")
    from transformers import AutoModelForCausalLM, AutoTokenizer
    _text_tokenizer = AutoTokenizer.from_pretrained(TEXT_MODEL_ID)
    device  = "cuda" if torch.cuda.is_available() else "cpu"
    ttype   = torch.bfloat16 if torch.cuda.is_available() else torch.float32
    _text_model = AutoModelForCausalLM.from_pretrained(
        TEXT_MODEL_ID, torch_dtype=ttype, device_map=device
    )
    log.info("Text model ready.")
    return _text_model, _text_tokenizer


def _text_generate(messages: list, max_new_tokens: int = 600) -> str:
    model, tok = _get_text_model()
    text   = tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = tok([text], return_tensors="pt").to(model.device)
    with torch.no_grad():
        out = model.generate(
            **inputs,
            max_new_tokens=max_new_tokens,
            temperature=0.9,
            do_sample=True,
            top_p=0.95,
            pad_token_id=tok.eos_token_id,
        )
    generated = out[0][inputs.input_ids.shape[1]:]
    return tok.decode(generated, skip_special_tokens=True).strip()


# ── Audio quality scoring ─────────────────────────────────────────────────────

def _score_audio(audio: np.ndarray, sr: int) -> float:
    """
    Returns a 0.0–1.0 perceptual quality estimate.
    Rewards healthy RMS energy and good crest factor.
    Penalises near-silence, clipping, and extreme noise.
    """
    flat  = audio.flatten()
    rms   = float(np.sqrt(np.mean(flat ** 2)))
    peak  = float(np.abs(flat).max())
    silence_ratio = float(np.mean(np.abs(flat) < 0.002))

    score = 0.5

    rms_db = 20.0 * np.log10(rms + 1e-9)
    if -22.0 <= rms_db <= -10.0:
        score += 0.25
    elif -28.0 <= rms_db < -22.0 or -10.0 < rms_db <= -6.0:
        score += 0.10

    if silence_ratio > 0.65:
        score -= 0.35
    elif silence_ratio > 0.40:
        score -= 0.15

    clip_ratio = float(np.mean(np.abs(flat) > 0.995))
    if clip_ratio > 0.005:
        score -= 0.20
    elif clip_ratio > 0.001:
        score -= 0.08

    # Crest factor 6–22 dB is the normal music range
    if rms > 1e-8:
        crest_db = 20.0 * np.log10(peak / rms)
        if 6.0 <= crest_db <= 22.0:
            score += 0.25

    return float(max(0.0, min(1.0, score)))


# ── LUFS normalization ────────────────────────────────────────────────────────

def _lufs_normalize(audio: np.ndarray, sr: int, target_lufs: float) -> np.ndarray:
    """
    Adjust integrated loudness to target_lufs (e.g. -14 LUFS for streaming).
    Uses pyloudnorm if available; falls back to RMS approximation.
    Applies a -1.0 dBFS peak ceiling after gain to prevent inter-sample clipping.
    """
    try:
        import pyloudnorm as pyln
        meter    = pyln.Meter(sr)
        loudness = meter.integrated_loudness(audio)
        if np.isfinite(loudness) and loudness < -1.0:
            gain  = target_lufs - loudness
            audio = audio * (10.0 ** (gain / 20.0))
    except ImportError:
        # LUFS ≈ RMS_dBFS − 3 dB for typical programme material
        rms = np.sqrt(np.mean(audio ** 2))
        if rms > 1e-8:
            target_rms = 10.0 ** ((target_lufs + 3.0) / 20.0)
            audio = audio * (target_rms / rms)
    except Exception as exc:
        _log("lufs_normalize_error", error=str(exc))

    # Hard peak ceiling at -1.0 dBFS
    ceil = 10.0 ** (-1.0 / 20.0)
    peak = np.abs(audio).max()
    if peak > ceil:
        audio = audio * (ceil / peak)
    return audio


# ── Post-generation mastering chain ──────────────────────────────────────────

def _master_audio(audio: np.ndarray, sr: int, preset: str = "stream") -> np.ndarray:
    """
    Production mastering pipeline:
      1. Ensure stereo (N, 2)
      2. Remove DC offset
      3. High-pass filter at 30 Hz  (strips sub-bass artifacts — preset-gated)
      4. Tanh saturation             (analogue warmth, transient control)
      5. LUFS integrated loudness normalization to preset target
    """
    cfg = MASTERING_PRESETS.get(preset, MASTERING_PRESETS["stream"])

    if audio.ndim == 1:
        audio = np.column_stack([audio, audio])

    audio = audio - audio.mean(axis=0)

    if cfg["hpf"]:
        try:
            from scipy import signal as sp
            sos   = sp.butter(2, 30.0 / (sr / 2.0), btype='high', output='sos')
            audio = sp.sosfiltfilt(sos, audio, axis=0)
        except ImportError:
            _log("hpf_skipped", reason="scipy not installed")

    drive = cfg["drive"]
    audio = np.tanh(audio * drive) / np.tanh(drive)

    audio = _lufs_normalize(audio, sr, cfg["lufs"])
    return audio


# ── API ───────────────────────────────────────────────────────────────────────

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.exception_handlers import http_exception_handler as _http_exc_handler
from starlette.exceptions import HTTPException as _StarletteHTTP
from pydantic import BaseModel, Field

app = FastAPI(title="More AI ACE-Step", version="4.0.0")

# CAT-5-002: Token auth middleware — rejects requests without valid session token
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response as _StarletteResponse

class _TokenAuth(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        if _SESSION_TOKEN:  # Only enforce if a token was provided at launch
            token = request.headers.get("x-more-ai-token", "")
            if token != _SESSION_TOKEN:
                return _StarletteResponse("Unauthorized", status_code=401)
        return await call_next(request)

app.add_middleware(_TokenAuth)


# ── Exception handlers ────────────────────────────────────────────────────────
# FastAPI's default 500 handler hides the real error. These handlers surface
# the full exception message and Python traceback so callers can diagnose failures.

@app.exception_handler(_StarletteHTTP)
async def _http_passthrough(request: Request, exc: _StarletteHTTP):
    """Let explicit HTTPException responses pass through unchanged."""
    return await _http_exc_handler(request, exc)

@app.exception_handler(Exception)
async def _unexpected_exception(request: Request, exc: Exception):
    """Catch-all for unhandled exceptions — returns message + full traceback."""
    tb = _traceback.format_exc()
    _log("unhandled_exception", path=str(request.url.path), error=str(exc), tb=tb[:4000])
    return JSONResponse(
        status_code=500,
        content={
            "detail":    f"{type(exc).__name__}: {exc}",
            "traceback": tb,
        }
    )


class GenerateRequest(BaseModel):
    inputs:            str   = Field(default="pop",       description="Style / genre tags")
    lyrics:            str   = Field(default="",          description="Song lyrics with [section] labels")
    duration:          int   = Field(default=240, ge=30,  le=240,  description="Seconds (ACE-Step v1 max = 4 min / 240 s)")
    seed:              int   = Field(default=-1,           description="-1 for random; n+i offset used across candidates")
    infer_steps: int   = Field(default=60,  ge=10,  le=200,  description="Denoising steps — more = higher quality, slower")
    guidance:    float = Field(default=5.0, ge=1.0, le=10.0, description="CFG guidance scale — 4–6 optimal for ACE-Step")
    candidates:  int   = Field(default=1,   ge=1,   le=5,    description="Generate N takes, keep the highest-scoring one")
    mastering_preset:  str            = Field(default="stream",  description="draft | stream | broadcast | commercial")
    lora_path:             Optional[str]  = Field(default=None, description="Absolute path to .safetensors LoRA (v1.5 only)")
    lora_scale:            float          = Field(default=0.8, ge=0.0, le=2.0, description="LoRA blending weight")
    reference_audio_path:  Optional[str]  = Field(default=None, description="Absolute path to reference audio for vocal style conditioning")


class LyricsRequest(BaseModel):
    title:  str = Field(default="",    description="Song title (optional)")
    styles: str = Field(default="pop", description="Style tags")


class StylesRequest(BaseModel):
    title: str = Field(default="", description="Song title or theme")


class ChatRequest(BaseModel):
    message: str  = Field(description="User message")
    history: list = Field(default=[], description="Prior turns as [{role, content}]")


@app.get("/")
def health():
    return {"status": "ok", "version": SERVER_VERSION, "model": MODEL_ID, "text_model": TEXT_MODEL_ID}


@app.get("/progress")
def get_progress():
    with _gen_lock:
        p = dict(_gen_progress)
    pct = int(p["step"] * 100 / p["total"]) if p["total"] > 0 else 0
    return {"phase": p["phase"], "step": p["step"], "total": p["total"],
            "pct": pct, "candidate": p["candidate"], "of": p["of"]}


@app.post("/lyrics")
def generate_lyrics(req: LyricsRequest):
    title_part  = f' titled "{req.title}"' if req.title.strip() else ""
    styles_part = f" in the style of: {req.styles}" if req.styles.strip() else ""
    prompt = (
        f"Write a complete song{title_part}{styles_part}.\n\n"
        "STRICT FORMAT RULES — follow exactly:\n"
        "1. Section labels must be LOWERCASE, in square brackets, alone on their own line.\n"
        "   Use only: [intro] [verse] [chorus] [bridge] [outro]\n"
        "2. After each label write 4 short lyric lines (4-8 words each — rhythm matters more than poetry).\n"
        "3. Structure: [intro] → [verse] → [chorus] → [verse] → [chorus] → [bridge] → [chorus] → [outro]\n"
        "4. Output ONLY the lyrics. No title, no commentary, no explanations.\n\n"
        "Example:\n"
        "[intro]\nWaking up to morning light\nSun is breaking through the haze\n"
        "City streets begin to hum\nAnother ordinary day\n\n"
        "[verse]\n..."
    )
    lyrics = _text_generate([{"role": "user", "content": prompt}], max_new_tokens=700)
    return {"lyrics": lyrics}


@app.post("/styles")
def generate_styles(req: StylesRequest):
    about = f' about or titled "{req.title}"' if req.title.strip() else ""
    prompt = (
        f"Give me music style tags for a song{about}.\n"
        "Respond with only a comma-separated list of 5-8 concise music style tags "
        "(e.g., 'indie pop, dreamy vocals, lo-fi guitar'). No explanations, just the tags."
    )
    styles = _text_generate([{"role": "user", "content": prompt}], max_new_tokens=80)
    return {"styles": styles}


@app.post("/chat")
def chat(req: ChatRequest):
    messages = [{"role": m["role"], "content": m["content"]} for m in req.history]
    messages.append({"role": "user", "content": req.message})
    reply = _text_generate(messages, max_new_tokens=500)
    return {"reply": reply}


@app.post("/generate")
def generate(req: GenerateRequest):
    global _pipeline, _pipeline_on_cpu
    t0 = time.time()

    device_label = "cpu" if _pipeline_on_cpu else "cuda"
    vram_free    = None
    if torch.cuda.is_available():
        free, total = torch.cuda.mem_get_info()
        vram_free   = f"{free // 1024**2}/{total // 1024**2} MB"

    _log("generate_start",
         duration=req.duration, style=req.inputs[:80],
         infer_steps=req.infer_steps, guidance=req.guidance,
         candidates=req.candidates, mastering=req.mastering_preset,
         device=device_label, vram=vram_free)

    lyrics = req.lyrics.strip() or (
        "[intro]\n(instrumental intro)\n\n"
        "[verse]\n(verse lyrics)\n\n"
        "[chorus]\n(chorus lyrics)\n\n"
        "[verse]\n(verse lyrics)\n\n"
        "[chorus]\n(chorus lyrics)\n\n"
        "[bridge]\n(bridge)\n\n"
        "[outro]\n(instrumental outro)"
    )

    def _run_one(seed_val: int, candidate_n: int, of_n: int):
        """Run one pipeline pass. Returns (audio_np, sr, seed_val)."""
        with tempfile.TemporaryDirectory(dir=_TMP_BASE) as tmpdir:
            _log("candidate_start", seed=seed_val, infer_steps=req.infer_steps, device=device_label)
            hook = _install_step_hook(req.infer_steps, candidate_n, of_n)
            call_kwargs = dict(
                format="wav",
                audio_duration=float(req.duration),
                prompt=req.inputs,
                lyrics=lyrics,
                infer_step=req.infer_steps,
                guidance_scale=req.guidance,
                scheduler_type="euler",
                cfg_type="apg",
                omega_scale=10.0,
                manual_seeds=[seed_val],
                save_path=tmpdir,
            )
            if req.lora_path and _is_v15(MODEL_ID):
                resolved = _resolve_lora_dir(req.lora_path)
                call_kwargs["lora_name_or_path"] = resolved
                call_kwargs["lora_scale"] = req.lora_scale
                _log("lora_applied", path=resolved, scale=req.lora_scale)
            if req.reference_audio_path:
                call_kwargs["ref_audio_path"] = req.reference_audio_path
                _log("voice_ref_applied", path=req.reference_audio_path)
            # Some pipeline versions don't support optional kwargs — strip and retry.
            # Some pipeline versions don't support optional kwargs, or the LoRA
            # architecture doesn't match the loaded model. Strip and retry.
            _OPTIONAL = ("lora_name_or_path", "lora_scale", "ref_audio_path")
            result = None
            for _attempt in range(len(_OPTIONAL) + 1):
                try:
                    result = _pipeline(**call_kwargs)
                    break
                except TypeError as _exc:
                    _msg = str(_exc)
                    _removed = False
                    for _k in _OPTIONAL:
                        if _k in _msg and _k in call_kwargs:
                            _log("param_unsupported", param=_k, error=_msg)
                            call_kwargs.pop(_k)
                            _removed = True
                            break
                    if not _removed:
                        raise
                except (ValueError, RuntimeError) as _exc:
                    _msg = str(_exc)
                    # LoRA architecture mismatch (trained on v1.5, server on v1).
                    # Drop LoRA and retry so generation still succeeds.
                    if "Target modules" in _msg and "lora_name_or_path" in call_kwargs:
                        _log("lora_arch_mismatch", error=_msg)
                        call_kwargs.pop("lora_name_or_path", None)
                        call_kwargs.pop("lora_scale", None)
                    else:
                        raise
            if result is None:
                raise RuntimeError("Pipeline call failed after stripping optional kwargs")
            wav_path        = result[0]
            audio_np, sr    = sf.read(wav_path, dtype="float32")
            _remove_step_hook(hook)
        return audio_np, sr, seed_val

    def _run_all():
        """Generate req.candidates takes and return the highest-scoring one."""
        best_audio = None
        best_sr    = None
        best_score = -1.0
        best_seed  = None

        for i in range(req.candidates):
            # Fixed seed: offset per candidate for reproducible diversity
            seed_val = (req.seed + i) if req.seed >= 0 else random.randint(0, 2**31 - 1)
            audio_np, sr, used_seed = _run_one(seed_val, i + 1, req.candidates)
            score = _score_audio(audio_np, sr)
            _log("candidate_scored", n=i + 1, of=req.candidates, score=round(score, 3), seed=used_seed)

            if score > best_score:
                best_score = score
                best_audio = audio_np
                best_sr    = sr
                best_seed  = used_seed

        return best_audio, best_sr, best_seed, best_score

    try:
        best_audio, best_sr, best_seed, best_score = _run_all()
    except torch.cuda.OutOfMemoryError:
        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info()
            vram_info   = f"{free // 1024**2} MB free of {total // 1024**2} MB"
        else:
            vram_info = "n/a"
        _log("oom_fallback", vram=vram_info)
        if _pipeline_on_cpu:
            with _gen_lock:
                _gen_progress.update(phase="idle", step=0, total=0)
            raise HTTPException(status_code=500, detail="Out of memory even on CPU — try a shorter duration.")
        torch.cuda.empty_cache()
        _pipeline        = _load_pipeline(MODEL_ID, device_id=-1, dtype="float32")
        _pipeline_on_cpu = True
        try:
            best_audio, best_sr, best_seed, best_score = _run_all()
        except Exception as exc:
            tb = _traceback.format_exc()
            _log("cpu_retry_failed", error=str(exc), tb=tb[:3000])
            with _gen_lock:
                _gen_progress.update(phase="idle", step=0, total=0)
            raise HTTPException(status_code=500, detail=f"Generation failed after CPU fallback: {exc}\n\n{tb}") from exc
    except Exception as exc:
        tb = _traceback.format_exc()
        _log("generate_error", error=str(exc), elapsed=round(time.time() - t0, 1), tb=tb[:3000])
        log.exception("Pipeline failed")
        with _gen_lock:
            _gen_progress.update(phase="idle", step=0, total=0)
        raise HTTPException(status_code=500, detail=f"Generation failed: {exc}\n\n{tb}") from exc

    # Master the best candidate
    with _gen_lock:
        _gen_progress.update(phase="mastering", step=0, total=0)
    _log("mastering", preset=req.mastering_preset)
    mastered = _master_audio(best_audio, best_sr, req.mastering_preset)

    # Stage output files with a short unique ID
    uid      = uuid.uuid4().hex[:12]
    wav_path = os.path.join(_RESULTS_DIR, f"{uid}.wav")
    mp3_path = os.path.join(_RESULTS_DIR, f"{uid}.mp3")

    # 24-bit PCM WAV — lossless archive copy
    _log("saving_wav")
    sf.write(wav_path, mastered, best_sr, subtype='PCM_24')

    # 320 kbps stereo MP3
    _log("encoding_mp3")
    wav_int16 = (mastered * 32767).astype(np.int16)
    enc = lameenc.Encoder()
    enc.set_bit_rate(320)
    enc.set_in_sample_rate(best_sr)
    enc.set_channels(2)
    enc.set_quality(2)
    mp3_bytes = bytes(enc.encode(wav_int16.tobytes())) + bytes(enc.flush())
    with open(mp3_path, 'wb') as fh:
        fh.write(mp3_bytes)

    with _gen_lock:
        _gen_progress.update(phase="idle", step=0, total=0)
    elapsed = round(time.time() - t0, 1)
    _log("generate_complete",
         elapsed=elapsed, mp3_kb=len(mp3_bytes) // 1024,
         score=round(best_score, 3), seed=best_seed)
    log.info(f"Done in {elapsed}s — {len(mp3_bytes) // 1024} KB MP3 | score={best_score:.3f}")

    return {
        "mp3_path":  mp3_path,
        "wav_path":  wav_path,
        "score":     round(best_score, 3),
        "seed_used": best_seed,
        "elapsed_s": elapsed,
    }


class AnalyzeRequest(BaseModel):
    file_paths: list = Field(description="Absolute paths to audio files")


@app.post("/analyze")
def analyze_audio(req: AnalyzeRequest):
    """
    Analyze audio files for BPM, duration, and energy.
    Uses librosa when available; falls back to soundfile for duration only.
    """
    results = []
    for path in req.file_paths:
        try:
            audio_data, sr = sf.read(path, dtype="float32", always_2d=True)
            duration_s = len(audio_data) / sr
            mono = audio_data.mean(axis=1)
            energy = float(np.sqrt(np.mean(mono ** 2)))
            bpm = 0.0
            try:
                import librosa
                y_lb = librosa.load(path, sr=None, mono=True, duration=120.0)[0]
                tempo, _ = librosa.beat.beat_track(y=y_lb, sr=sr)
                bpm = float(tempo)
            except Exception:
                pass
            results.append({
                "path":       path,
                "duration_s": round(duration_s, 2),
                "bpm":        round(bpm, 1),
                "energy":     round(energy, 5),
            })
        except Exception as e:
            results.append({
                "path":       path,
                "duration_s": 0.0,
                "bpm":        0.0,
                "energy":     0.0,
                "error":      str(e),
            })

    total = sum(r["duration_s"] for r in results)
    avg_bpm = (sum(r["bpm"] for r in results) / len(results)) if results else 0.0
    avg_energy = (sum(r["energy"] for r in results) / len(results)) if results else 0.0

    return {
        "files":            results,
        "total_duration_s": round(total, 2),
        "avg_bpm":          round(avg_bpm, 1),
        "avg_energy":       round(avg_energy, 5),
        "file_count":       len(results),
    }


if __name__ == "__main__":
    import uvicorn
    import argparse as _ap
    _p = _ap.ArgumentParser()
    _p.add_argument("--host", default="127.0.0.1", help="Bind host (default 127.0.0.1; use 0.0.0.0 for LAN)")
    _p.add_argument("--port", type=int, default=PORT)
    _p.add_argument("--token", default="")
    _args, _ = _p.parse_known_args()
    uvicorn.run(app, host=_args.host, port=_args.port, log_level="info")
