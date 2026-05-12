"""
More AI — AI Sound FX Generator Server
======================================
Handles text-to-audio generation for sound effects using AudioLDM 2 or similar.
Runs on port 7866. Auto-started by the More AI app.

Endpoints:
  GET  /        health check
  POST /generate  start an SSE stream for generating a sound effect
"""

import argparse
import asyncio
import json
import logging
import os
import sys

from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("sfx_server")

PORT = 7866

ap = argparse.ArgumentParser(add_help=False)
ap.add_argument("--model-dir", default="", help="Local path to model weights")
args, _ = ap.parse_known_args()

app = FastAPI(title="More AI SFX Generator", version="1.0.0")

@app.get("/")
def health():
    return {"status": "ok"}

class GenerateSFXRequest(BaseModel):
    prompt: str
    duration_secs: int = 5
    variations: int = 1

async def sfx_stream_generator(req: GenerateSFXRequest, session_id: str):
    """
    Simulated generation pipeline for AudioLDM 2 / AudioGen.
    Yields SSE progress events.
    """
    try:
        total_steps = 20 * req.variations
        yield f"data: {json.dumps({'status': 'Loading model into memory...', 'step': 0, 'total': total_steps})}\n\n"
        await asyncio.sleep(2)
        
        output_paths = []
        out_dir = os.path.join(os.path.expanduser("~"), ".more_ai", "sfx_output")
        os.makedirs(out_dir, exist_ok=True)

        for v in range(req.variations):
            yield f"data: {json.dumps({'status': f'Generating variation {v+1}/{req.variations}...', 'step': v*20 + 2, 'total': total_steps})}\n\n"
            
            for step in range(20):
                await asyncio.sleep(0.1)  # Simulate diffusers steps
                current_step = (v * 20) + step + 1
                yield f"data: {json.dumps({'status': f'Denoising (Var {v+1})...', 'step': current_step, 'total': total_steps})}\n\n"
            
            # Simulate saving file
            filename = f"sfx_{session_id}_v{v}.wav"
            out_path = os.path.join(out_dir, filename)
            
            # In a real app we'd save torchaudio output here. 
            # We'll just write a dummy text file to ensure the path exists for the scaffold.
            with open(out_path, "wb") as f:
                f.write(b"RIFF dummy header")
                
            output_paths.append(out_path)

        yield f"data: {json.dumps({'status': 'done', 'step': total_steps, 'total': total_steps, 'output_paths': output_paths})}\n\n"
        
    except Exception as e:
        log.error(f"SFX generation error: {e}")
        yield f"data: {json.dumps({'status': 'error', 'error': str(e)})}\n\n"

@app.post("/generate")
async def generate_sfx(req: GenerateSFXRequest, request: Request):
    session_id = request.query_params.get("session_id", "default")
    return StreamingResponse(
        sfx_stream_generator(req, session_id),
        media_type="text/event-stream"
    )

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
