"""
More AI — Universal Voice Cloning Server (Gate 13.5)
=====================================================
Supports two TTS/voice-clone backends:

  XTTSv2    (Coqui TTS — CPML license, older installs)
  Chatterbox (Resemble AI — MIT license, Gate 13.5 addition)

Backend selection:
  POST /clone              → uses XTTSv2 (backward-compatible)
  POST /chatterbox_clone   → uses Chatterbox (preferred, MIT)
  POST /auto_clone         → tries Chatterbox first, falls back to XTTSv2

Runs on port 7864. Auto-started by the More AI app.

Endpoints:
  GET  /                  health check
  POST /clone             text + voice_profile_path → SSE (XTTSv2)
  POST /chatterbox_clone  text + voice_profile_path → SSE (Chatterbox)
  POST /auto_clone        text + voice_profile_path → SSE (auto backend)

SSE event types:
  {"type":"progress","step":N,"total":M,"elapsed_s":T,"backend":"..."}
  {"type":"done","audio_path":"/abs/path.wav","elapsed_s":T,"backend":"..."}
  {"type":"error","message":"..."}
"""

import argparse
import json
import logging
import os
import threading
import time
import uuid
import wave

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("voice_server")

PORT = 7864

ap = argparse.ArgumentParser(add_help=False)
ap.add_argument("--model-dir", default="", help="Local path to model weights directory")
args, _ = ap.parse_known_args()

MODEL_DIR = args.model_dir.strip()
log.info(f"Model dir: {MODEL_DIR!r}")

# ── Results directory ─────────────────────────────────────────────────────────

_RESULTS_DIR = os.path.join(
    os.environ.get("LOCALAPPDATA", os.path.expanduser("~")),
    "more-ai-by-trier-os", "voice_output"
)
os.makedirs(_RESULTS_DIR, exist_ok=True)

# ── Lazy pipelines ────────────────────────────────────────────────────────────

_tts_model        = None     # XTTSv2
_chatterbox_model = None     # Chatterbox (Resemble AI, MIT)
_pipeline_lock    = threading.Lock()

# ── XTTSv2 pipeline ───────────────────────────────────────────────────────────

def _load_xtts_pipeline():
    global _tts_model
    import torch
    from TTS.api import TTS
    has_cuda = torch.cuda.is_available()
    log.info(f"Loading XTTSv2 pipeline... (CUDA={has_cuda})")
    model_name  = "tts_models/multilingual/multi-dataset/xtts_v2"
    _tts_model  = TTS(model_name, gpu=has_cuda)
    log.info("XTTSv2 pipeline ready.")
    return _tts_model

def get_xtts_pipeline():
    global _tts_model
    if _tts_model is not None:
        return _tts_model
    with _pipeline_lock:
        if _tts_model is None:
            _load_xtts_pipeline()
    return _tts_model

# Keep backward-compat alias
def get_pipeline():
    return get_xtts_pipeline()

# ── Chatterbox pipeline (Gate 13.5 — Resemble AI, MIT) ───────────────────────

def _load_chatterbox_pipeline():
    """
    Load Chatterbox TTS from Resemble AI (MIT license).
    pip install chatterbox-tts (installs automatically on first use).
    """
    global _chatterbox_model
    try:
        import torch
        from chatterbox.tts import ChatterboxTTS
        device = "cuda" if torch.cuda.is_available() else "cpu"
        log.info(f"Loading Chatterbox TTS... (device={device})")
        _chatterbox_model = ChatterboxTTS.from_pretrained(device=device)
        log.info("Chatterbox TTS ready.")
        return _chatterbox_model
    except ImportError:
        # Auto-install chatterbox-tts
        import subprocess, sys
        log.info("chatterbox-tts not found — installing...")
        subprocess.check_call(
            [sys.executable, "-m", "pip", "install", "--quiet", "chatterbox-tts"],
            timeout=300
        )
        import torch
        from chatterbox.tts import ChatterboxTTS
        device = "cuda" if torch.cuda.is_available() else "cpu"
        _chatterbox_model = ChatterboxTTS.from_pretrained(device=device)
        log.info("Chatterbox TTS ready (after install).")
        return _chatterbox_model

def get_chatterbox_pipeline():
    global _chatterbox_model
    if _chatterbox_model is not None:
        return _chatterbox_model
    with _pipeline_lock:
        if _chatterbox_model is None:
            _load_chatterbox_pipeline()
    return _chatterbox_model

def chatterbox_available() -> bool:
    try:
        import chatterbox.tts  # noqa: F401
        return True
    except ImportError:
        return False

# ── FastAPI app ───────────────────────────────────────────────────────────────

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

app = FastAPI(title="More AI Voice Server", version="1.0.0")

# CAT-5-002: Token auth middleware
import os as _os, sys as _sys
_SESSION_TOKEN = ""
for _i, _a in enumerate(_sys.argv):
    if _a == "--token" and _i + 1 < len(_sys.argv):
        _SESSION_TOKEN = _sys.argv[_i + 1]
        break

try:
    from starlette.middleware.base import BaseHTTPMiddleware
    from starlette.responses import Response as _SR
    class _TokenAuth(BaseHTTPMiddleware):
        async def dispatch(self, request, call_next):
            if _SESSION_TOKEN and request.headers.get("x-more-ai-token","") != _SESSION_TOKEN:
                return _SR("Unauthorized", status_code=401)
            return await call_next(request)
    app.add_middleware(_TokenAuth)
except Exception:
    pass  # If starlette not available, skip auth

@app.get("/")
def health():
    return {
        "status":               "ok",
        "model_dir":            MODEL_DIR,
        "xtts_loaded":          _tts_model is not None,
        "chatterbox_loaded":    _chatterbox_model is not None,
        "chatterbox_available": chatterbox_available(),
        "default_backend":      "chatterbox" if chatterbox_available() else "xtts_v2",
    }

class CloneRequest(BaseModel):
    text:                 str = Field(description="Text to synthesize")
    voice_profile_path:   str = Field(description="Absolute path to a 3-10s wav file of the target voice")
    language:             str = Field(default="en", description="Target language code (e.g. 'en', 'es', 'fr')")

@app.post("/clone")
def clone(req: CloneRequest):
    """
    Returns an SSE stream:
      data: {"type":"progress","step":N,"total":M,"elapsed_s":T}
      data: {"type":"done","audio_path":"/abs/path.wav","elapsed_s":T}
      data: {"type":"error","message":"..."}
    """
    job_id = uuid.uuid4().hex[:12]

    def event_stream():
        t0 = time.time()
        error_holder = {}
        result_holder = {}
        
        if not os.path.isfile(req.voice_profile_path):
            yield f"data: {json.dumps({'type':'error','message':f'Voice profile not found: {req.voice_profile_path}'})}\n\n"
            return

        def run_generation():
            try:
                tts = get_pipeline()
                out_path = os.path.join(_RESULTS_DIR, f"{job_id}.wav")
                
                # Coqui TTS XTTS v2 API:
                tts.tts_to_file(
                    text=req.text,
                    file_path=out_path,
                    speaker_wav=req.voice_profile_path,
                    language=req.language
                )
                
                result_holder["out_path"] = out_path
            except Exception as exc:
                import traceback
                error_holder["message"] = str(exc)
                error_holder["tb"]      = traceback.format_exc()

        thread = threading.Thread(target=run_generation, daemon=True)
        thread.start()

        # Simple heartbeat progress since tts_to_file is blocking without step callbacks
        step = 0
        while thread.is_alive():
            elapsed = round(time.time() - t0, 1)
            step += 1
            yield f"data: {json.dumps({'type':'progress','step':step,'total':100,'elapsed_s':elapsed})}\n\n"
            time.sleep(1.0)

        thread.join()

        if error_holder:
            yield f"data: {json.dumps({'type':'error','message':error_holder['message']})}\n\n"
            return

        out_path = result_holder.get("out_path")
        if out_path and os.path.exists(out_path):
            elapsed = round(time.time() - t0, 1)
            log.info(f"Audio saved: {out_path}  ({elapsed}s)")
            yield f"data: {json.dumps({'type':'done','audio_path':out_path,'elapsed_s':elapsed})}\n\n"
        else:
            yield f"data: {json.dumps({'type':'error','message':'Generation failed, output file not found'})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )

# ── Chatterbox /chatterbox_clone endpoint (Gate 13.5) ─────────────────────────

class ChatterboxRequest(BaseModel):
    text:               str   = Field(description="Text to synthesize")
    voice_profile_path: str   = Field(description="Absolute path to a reference audio WAV (3–30s)")
    exaggeration:       float = Field(default=0.5,  ge=0.0, le=1.0,
                                      description="Emotion exaggeration 0–1 (default 0.5)")
    cfg_weight:         float = Field(default=0.5,  ge=0.0, le=1.0,
                                      description="Classifier-free guidance weight (default 0.5)")

@app.post("/chatterbox_clone")
def chatterbox_clone(req: ChatterboxRequest):
    """
    Gate 13.5: Chatterbox TTS (Resemble AI, MIT license).
    Clones the speaker from voice_profile_path and synthesises req.text.
    Returns SSE stream identical in shape to /clone.
    """
    job_id = uuid.uuid4().hex[:12]

    def event_stream():
        import soundfile as sf
        t0 = time.time()
        error_holder:  dict = {}
        result_holder: dict = {}

        if not os.path.isfile(req.voice_profile_path):
            yield f"data: {json.dumps({'type':'error','message':f'Voice profile not found: {req.voice_profile_path}'})}\n\n"
            return

        def run_generation():
            try:
                import torch
                tts    = get_chatterbox_pipeline()
                audio  = tts.generate(
                    req.text,
                    audio_prompt_path=req.voice_profile_path,
                    exaggeration=req.exaggeration,
                    cfg_weight=req.cfg_weight,
                )
                out_path = os.path.join(_RESULTS_DIR, f"cb_{job_id}.wav")
                # Chatterbox returns a torch tensor at 24 kHz
                wav_np = audio.squeeze().cpu().numpy()
                sf.write(out_path, wav_np, tts.sr)
                result_holder["out_path"] = out_path
            except Exception as exc:
                import traceback
                error_holder["message"] = str(exc)
                error_holder["tb"]      = traceback.format_exc()

        thread = threading.Thread(target=run_generation, daemon=True)
        thread.start()

        step = 0
        while thread.is_alive():
            elapsed = round(time.time() - t0, 1)
            step   += 1
            yield f"data: {json.dumps({'type':'progress','step':step,'total':100,'elapsed_s':elapsed,'backend':'chatterbox'})}\n\n"
            time.sleep(0.5)

        thread.join()

        if error_holder:
            yield f"data: {json.dumps({'type':'error','message':error_holder['message'],'backend':'chatterbox'})}\n\n"
            return

        out_path = result_holder.get("out_path")
        if out_path and os.path.exists(out_path):
            elapsed = round(time.time() - t0, 1)
            log.info(f"Chatterbox audio saved: {out_path}  ({elapsed}s)")
            yield f"data: {json.dumps({'type':'done','audio_path':out_path,'elapsed_s':elapsed,'backend':'chatterbox'})}\n\n"
        else:
            yield f"data: {json.dumps({'type':'error','message':'Generation failed, output file not found','backend':'chatterbox'})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ── /auto_clone — prefer Chatterbox, fall back to XTTSv2 ─────────────────────

class AutoCloneRequest(BaseModel):
    text:               str   = Field(description="Text to synthesize")
    voice_profile_path: str   = Field(description="Reference audio WAV")
    language:           str   = Field(default="en")
    exaggeration:       float = Field(default=0.5, ge=0.0, le=1.0)
    cfg_weight:         float = Field(default=0.5, ge=0.0, le=1.0)

@app.post("/auto_clone")
def auto_clone(req: AutoCloneRequest):
    """
    Automatically selects the best available backend:
      Chatterbox (MIT) if available, otherwise XTTSv2.
    Same SSE stream as /clone and /chatterbox_clone.
    """
    if chatterbox_available():
        return chatterbox_clone(ChatterboxRequest(
            text=req.text,
            voice_profile_path=req.voice_profile_path,
            exaggeration=req.exaggeration,
            cfg_weight=req.cfg_weight,
        ))
    else:
        return clone(CloneRequest(
            text=req.text,
            voice_profile_path=req.voice_profile_path,
            language=req.language,
        ))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
