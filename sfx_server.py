"""
More AI — AI Sound FX Generator Server
======================================
Handles text-to-audio generation for sound effects.
Runs on port 7866. Auto-started by the More AI app.

STATUS: AudioLDM 2 / AudioGen model integration is pending.
        The /generate endpoint returns HTTP 503 with a clear message
        rather than silently writing a dummy file. This prevents the
        app from appearing to work when it doesn't.

Endpoints:
  GET  /        health check (returns status and integration state)
  POST /generate  503 — model not yet integrated
"""

import argparse
import json
import logging

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("sfx_server")

PORT = 7866

ap = argparse.ArgumentParser(add_help=False)
ap.add_argument("--model-dir", default="", help="Local path to model weights")
args, _ = ap.parse_known_args()

app = FastAPI(title="More AI SFX Generator", version="1.0.0")

_SFX_UNAVAILABLE_MSG = (
    "SFX generation is not yet available. "
    "AudioLDM 2 / AudioGen model integration is in progress. "
    "Check the More AI roadmap for the target release."
)

@app.get("/")
def health():
    return {
        "status": "ok",
        "sfx_available": False,
        "message": _SFX_UNAVAILABLE_MSG,
    }

from pydantic import BaseModel

class GenerateSFXRequest(BaseModel):
    prompt: str
    duration_secs: int = 5
    variations: int = 1

async def sfx_unavailable_stream():
    """
    Yields a single SSE error event so the frontend's SSE consumer
    sees a proper error instead of an empty stream or a silent bad WAV.
    """
    import json
    yield f"data: {json.dumps({'status': 'error', 'error': _SFX_UNAVAILABLE_MSG})}\n\n"

@app.post("/generate")
async def generate_sfx(req: GenerateSFXRequest, request: Request):
    """
    Returns an SSE stream with a single error event.
    The frontend SFX panel should display this message to the user.
    Using SSE (not plain 503) so existing SSE consumers handle it gracefully.
    """
    log.warning(
        "SFX /generate called (prompt=%r) — returning unavailable; "
        "AudioLDM 2 not yet integrated.",
        req.prompt,
    )
    return StreamingResponse(
        sfx_unavailable_stream(),
        media_type="text/event-stream",
        status_code=200,  # SSE stream must be 200; error is in payload
    )

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
