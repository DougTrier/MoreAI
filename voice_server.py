"""
More AI — Universal Voice Cloning Server
========================================
Supports local XTTSv2 inference for voice cloning.
Runs on port 7864. Auto-started by the More AI app.

Endpoints:
  GET  /          health check
  POST /clone     text + voice_profile_path -> SSE stream of progress + final wav path

SSE event types:
  {"type":"progress","step":N,"total":M,"elapsed_s":T}
  {"type":"done","audio_path":"/abs/path.wav","elapsed_s":T}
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

# ── Lazy pipeline ─────────────────────────────────────────────────────────────

_tts_model = None
_pipeline_lock = threading.Lock()

def _load_pipeline():
    global _tts_model
    import torch
    from TTS.api import TTS

    has_cuda = torch.cuda.is_available()
    log.info(f"Loading XTTSv2 pipeline... (CUDA={has_cuda})")
    
    # We use the built-in TTS API for Coqui XTTSv2
    # If model_dir is provided, we could load from path, otherwise use the auto-download mechanism.
    # The default repo ID for XTTS v2 is "tts_models/multilingual/multi-dataset/xtts_v2"
    model_name = "tts_models/multilingual/multi-dataset/xtts_v2"
    
    _tts_model = TTS(model_name, gpu=has_cuda)
    log.info("XTTSv2 pipeline ready.")
    return _tts_model

def get_pipeline():
    global _tts_model
    if _tts_model is not None:
        return _tts_model
    with _pipeline_lock:
        if _tts_model is None:
            _load_pipeline()
    return _tts_model

# ── FastAPI app ───────────────────────────────────────────────────────────────

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

app = FastAPI(title="More AI Voice Server", version="1.0.0")

@app.get("/")
def health():
    return {
        "status":          "ok",
        "model_dir":       MODEL_DIR,
        "model_type":      "xtts_v2",
        "pipeline_loaded": _tts_model is not None,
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

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
