"""
More AI - Voice Changer Demo Server
===================================
RVC voice conversion is not implemented in this build. This sidecar only
supports an explicit amplitude-only passthrough demo with no target voice.
Runs on port 7865. Auto-started by the More AI app.

Endpoints:
  GET  /          health check
  GET  /devices   list available audio input/output devices
  POST /start     start the demo passthrough stream (PyAudio)
  POST /stop      stop the conversion stream
"""

import argparse
import logging
import secrets
import threading

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("voice_changer")

PORT = 7865

ap = argparse.ArgumentParser(add_help=False)
ap.add_argument("--model-dir", default="", help="Local path to model weights directory")
ap.add_argument("--token", default="", help=argparse.SUPPRESS)
args, _ = ap.parse_known_args()

MODEL_DIR = args.model_dir.strip()

# Global state

_stream_active = False
_stream_thread = None
_current_model = None

# Demo pipeline boundary

def get_devices():
    try:
        import pyaudio
        p = pyaudio.PyAudio()
        inputs = []
        outputs = []
        for i in range(p.get_device_count()):
            info = p.get_device_info_by_index(i)
            if info.get('maxInputChannels') > 0:
                inputs.append({"id": i, "name": info.get('name')})
            if info.get('maxOutputChannels') > 0:
                outputs.append({"id": i, "name": info.get('name')})
        p.terminate()
        return {"inputs": inputs, "outputs": outputs}
    except Exception as e:
        log.error(f"Failed to get audio devices: {e}")
        return {"inputs": [], "outputs": [], "error": str(e)}

def _run_audio_stream(input_idx, output_idx, voice_profile_path):
    global _stream_active
    import pyaudio
    import numpy as np

    p = pyaudio.PyAudio()
    
    CHUNK = 1024
    FORMAT = pyaudio.paFloat32
    CHANNELS = 1
    RATE = 16000

    try:
        in_stream = p.open(format=FORMAT, channels=CHANNELS, rate=RATE, input=True,
                           input_device_index=input_idx if input_idx >= 0 else None,
                           frames_per_buffer=CHUNK)
        out_stream = p.open(format=FORMAT, channels=CHANNELS, rate=RATE, output=True,
                            output_device_index=output_idx if output_idx >= 0 else None,
                            frames_per_buffer=CHUNK)

        log.info("Audio stream started.")
        while _stream_active:
            data = in_stream.read(CHUNK, exception_on_overflow=False)
            # DEMO ONLY: no RVC inference or target voice is applied here.
            # This amplitude change proves the audio loop, not voice conversion.
            audio_data = np.frombuffer(data, dtype=np.float32)
            processed = audio_data * 0.8
            out_stream.write(processed.tobytes())

    except Exception as e:
        log.error(f"Audio stream error: {e}")
    finally:
        try:
            in_stream.stop_stream()
            in_stream.close()
        except: pass
        try:
            out_stream.stop_stream()
            out_stream.close()
        except: pass
        p.terminate()
        log.info("Audio stream stopped.")
        _stream_active = False

# ── FastAPI app ───────────────────────────────────────────────────────────────

from fastapi import FastAPI
from pydantic import BaseModel, Field

app = FastAPI(title="More AI Voice Changer Demo", version="1.0.0")

# Session token auth - same boundary as other More AI sidecars.
_SESSION_TOKEN = args.token.strip()

try:
    from starlette.middleware.base import BaseHTTPMiddleware
    from starlette.responses import Response as _SR
    class _TokenAuth(BaseHTTPMiddleware):
        async def dispatch(self, request, call_next):
            if request.method == "OPTIONS":
                return await call_next(request)
            provided = request.headers.get("x-more-ai-token", "")
            if not _SESSION_TOKEN:
                return _SR("Voice changer auth token is not configured", status_code=503)
            if not provided:
                return _SR("Missing voice changer auth token", status_code=401)
            if not secrets.compare_digest(provided, _SESSION_TOKEN):
                return _SR("Invalid or stale voice changer auth token", status_code=401)
            return await call_next(request)
    app.add_middleware(_TokenAuth)
except Exception:
    raise RuntimeError("Voice changer auth middleware is required")

@app.get("/")
def health():
    # AUD-HIGH-011: report real inference backend availability.
    # RVC inference is not wired; the stream only multiplies amplitude by 0.8.
    return {
        "status": "ok",
        "active": _stream_active,
        "inference_backend": "unavailable",
        "demo_mode": True,
        "inference_note": "DEMO MODE: RVC inference is not implemented. No target voice is applied; audio is amplitude-only passthrough.",
    }

@app.get("/devices")
def devices():
    return get_devices()

class StartRequest(BaseModel):
    input_device_id: int
    output_device_id: int
    voice_profile_path: str = Field(default="")
    preset_voice: str = Field(default="")

@app.post("/start")
def start_stream(req: StartRequest):
    global _stream_active, _stream_thread

    if _stream_active:
        return {"status": "already running"}

    # AUD-HIGH-011: if a voice profile is requested but RVC is not wired,
    # reject production start rather than silently ignoring the profile.
    if req.voice_profile_path or req.preset_voice:
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=503, content={
            "status": "unavailable",
            "error": "Voice profile requested but RVC inference is not yet implemented. "
                     "The stream would only reduce amplitude without applying the selected voice. "
                     "Start without a target voice only for the explicit demo passthrough."
        })

    _stream_active = True
    _stream_thread = threading.Thread(target=_run_audio_stream, args=(
        req.input_device_id, req.output_device_id, req.voice_profile_path
    ), daemon=True)
    _stream_thread.start()

    return {
        "status": "started",
        "inference_backend": "unavailable",
        "demo_mode": True,
        "message": "DEMO MODE: amplitude-only passthrough is active. No voice profile, preset, or RVC conversion is applied.",
    }

@app.post("/stop")
def stop_stream():
    global _stream_active
    _stream_active = False
    return {"status": "stopped"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
