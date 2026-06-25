"""
More AI — Universal Voice Cloning Server (Gate 13.5)
=====================================================
Voice cloning is intentionally unavailable in this release until the isolated
XTTS runtime is reviewed and bundled.

Preserved backend boundary:

  XTTSv2    (Coqui TTS - unavailable until python_voice_env.zip exists)
  Chatterbox is explicitly unavailable in this release until a separate
  reviewed runtime is bundled.

Backend selection:
  POST /clone              → reports XTTS unavailable
  POST /chatterbox_clone   → reports Chatterbox unavailable
  POST /auto_clone         → reports XTTS unavailable

Runs on port 7864. Auto-started by the More AI app.

Endpoints:
  GET  /                  health check
  POST /clone             text + voice_profile_path → SSE unavailable error
  POST /chatterbox_clone  text + voice_profile_path → SSE unavailable error
  POST /auto_clone        text + voice_profile_path → SSE unavailable error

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
_chatterbox_model = None     # Chatterbox is not packaged in this release
_pipeline_lock    = threading.Lock()

XTTS_UNAVAILABLE_REASON = (
    "XTTS voice cloning is not packaged in this release. Voice profiles still "
    "work as Music tab reference voices. Enable speech generation only after a "
    "reviewed python_voice_env.zip runtime is bundled."
)

CHATTERBOX_UNAVAILABLE_REASON = (
    "Chatterbox TTS is not packaged in this release. chatterbox-tts 0.1.7 "
    "pins PyTorch 2.6.0 and requires a separately reviewed runtime before it can be enabled."
)

# ── XTTSv2 pipeline ───────────────────────────────────────────────────────────

def _load_xtts_pipeline():
    """
    XTTS is intentionally unavailable for this packaged runtime.
    Runtime pip install is not permitted in local-first offline operation.
    """
    raise RuntimeError(XTTS_UNAVAILABLE_REASON)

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

# ── Chatterbox pipeline (unavailable until isolated runtime ships) ───────────

def _load_chatterbox_pipeline():
    """
    Chatterbox is intentionally unavailable for this packaged runtime.
    Runtime pip install is not permitted in local-first offline operation.
    """
    log.warning(CHATTERBOX_UNAVAILABLE_REASON)
    return None

def get_chatterbox_pipeline():
    log.warning(CHATTERBOX_UNAVAILABLE_REASON)
    return None

def chatterbox_available() -> bool:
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
except Exception as exc:
    raise RuntimeError("Sidecar auth middleware is required") from exc

@app.get("/")
def health():
    return {
        "status":               "ok",
        "service":              "voice_server",
        "model_dir":            MODEL_DIR,
        "xtts_loaded":          _tts_model is not None,
        "xtts_available":       False,
        "xtts_status":          "unavailable",
        "xtts_reason":          XTTS_UNAVAILABLE_REASON,
        "chatterbox_loaded":    False,
        "chatterbox_available": False,
        "chatterbox_status":    "unavailable",
        "chatterbox_reason":    CHATTERBOX_UNAVAILABLE_REASON,
        "default_backend":      None,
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
    def event_stream():
        log.warning(XTTS_UNAVAILABLE_REASON)
        yield f"data: {json.dumps({'type':'error','message':XTTS_UNAVAILABLE_REASON,'backend':'xtts_v2','status':'unavailable'})}\n\n"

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
    Chatterbox TTS is not packaged in this release.
    Returns an SSE error with the same event envelope used by generation endpoints.
    """
    def event_stream():
        log.warning(CHATTERBOX_UNAVAILABLE_REASON)
        yield f"data: {json.dumps({'type':'error','message':CHATTERBOX_UNAVAILABLE_REASON,'backend':'chatterbox','status':'unavailable'})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ── /auto_clone — compatibility alias for XTTSv2 ────────────────────────────

class AutoCloneRequest(BaseModel):
    text:               str   = Field(description="Text to synthesize")
    voice_profile_path: str   = Field(description="Reference audio WAV")
    language:           str   = Field(default="en")
    exaggeration:       float = Field(default=0.5, ge=0.0, le=1.0)
    cfg_weight:         float = Field(default=0.5, ge=0.0, le=1.0)

@app.post("/auto_clone")
def auto_clone(req: AutoCloneRequest):
    """
    Compatibility endpoint. Voice cloning is unavailable in this release
    until a reviewed XTTS runtime is bundled.
    """
    return clone(CloneRequest(
        text=req.text,
        voice_profile_path=req.voice_profile_path,
        language=req.language,
    ))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
