"""
More AI — Universal Text-to-Video Server
=========================================
Supports CogVideoX, Wan 2.1, LTX-Video, and HunyuanVideo via a single server.
Runs on port 7862.  Auto-started by the More AI app.

Endpoints:
  GET  /          health check  (includes model_type, pipeline_loaded)
  POST /generate  prompt → SSE stream of progress + final video path

SSE event types:
  {"type":"progress","step":N,"total":M,"elapsed_s":T}
  {"type":"done","video_path":"/abs/path.mp4","elapsed_s":T}
  {"type":"error","message":"..."}
"""

import argparse as _argparse
import json
import logging
import os
import threading
import time
import uuid

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("video_server")

PORT = 7862

_ap = _argparse.ArgumentParser(add_help=False)
_ap.add_argument("--model-dir", default="", help="Local path to model weights directory")
_ap.add_argument("--model-id",  default="THUDM/CogVideoX-5b", help="HF model ID (fallback if model-dir empty)")
_args, _ = _ap.parse_known_args()

MODEL_DIR = _args.model_dir.strip()
MODEL_ID  = _args.model_id.strip() or "THUDM/CogVideoX-5b"
log.info(f"Model dir: {MODEL_DIR!r}  |  Model ID: {MODEL_ID!r}")

# ── Results directory ─────────────────────────────────────────────────────────

_RESULTS_DIR = os.path.join(
    os.environ.get("LOCALAPPDATA", os.path.expanduser("~")),
    "more-ai-by-trier-os", "video_output"
)
os.makedirs(_RESULTS_DIR, exist_ok=True)

# ── Model-type detection ──────────────────────────────────────────────────────

def _detect_model_type(source: str) -> str:
    s = source.lower().replace("-", "").replace("_", "").replace("/", "")
    if "cogvideo"  in s: return "cogvideox"
    if "wan"       in s: return "wan"
    if "ltxvideo"  in s: return "ltx"
    if "ltx"       in s: return "ltx"
    if "hunyuan"   in s: return "hunyuan"
    return "cogvideox"  # safe default

# ── Lazy pipeline ─────────────────────────────────────────────────────────────

_pipeline      = None
_model_type: str = "cogvideox"
_pipeline_lock = threading.Lock()


def _load_pipeline():
    global _pipeline, _model_type
    import torch

    source     = MODEL_DIR if MODEL_DIR and os.path.isdir(MODEL_DIR) else MODEL_ID
    _model_type = _detect_model_type(source)
    has_cuda   = torch.cuda.is_available()
    bf16_dtype = torch.bfloat16
    f16_dtype  = torch.float16
    f32_dtype  = torch.float32

    log.info(f"Loading {_model_type!r} pipeline from: {source}  (CUDA={has_cuda})")

    if _model_type == "cogvideox":
        from diffusers import CogVideoXPipeline
        dtype = bf16_dtype if has_cuda else f32_dtype
        pipe  = CogVideoXPipeline.from_pretrained(source, torch_dtype=dtype)

    elif _model_type == "wan":
        from diffusers import WanPipeline
        dtype = bf16_dtype if has_cuda else f32_dtype
        pipe  = WanPipeline.from_pretrained(source, torch_dtype=dtype)

    elif _model_type == "ltx":
        from diffusers import LTXPipeline
        dtype = bf16_dtype if has_cuda else f32_dtype
        pipe  = LTXPipeline.from_pretrained(source, torch_dtype=dtype)

    elif _model_type == "hunyuan":
        from diffusers import HunyuanVideoPipeline
        from diffusers.models import HunyuanVideoTransformer3DModel
        # Transformer loaded separately to allow bfloat16 offload
        transformer = HunyuanVideoTransformer3DModel.from_pretrained(
            source, subfolder="transformer", torch_dtype=bf16_dtype
        )
        pipe = HunyuanVideoPipeline.from_pretrained(
            source, transformer=transformer, torch_dtype=f16_dtype
        )
    else:
        from diffusers import CogVideoXPipeline
        pipe = CogVideoXPipeline.from_pretrained(source, torch_dtype=f32_dtype)

    # Memory optimisations (skip for HunyuanVideo which manages its own offload)
    if _model_type != "hunyuan":
        if has_cuda:
            pipe.enable_model_cpu_offload()
        else:
            pipe.enable_sequential_cpu_offload()

    if hasattr(pipe, "vae"):
        if hasattr(pipe.vae, "enable_tiling"):  pipe.vae.enable_tiling()
        if hasattr(pipe.vae, "enable_slicing"): pipe.vae.enable_slicing()

    _pipeline = pipe
    log.info(f"{_model_type!r} pipeline ready.")
    return pipe


def get_pipeline():
    global _pipeline
    if _pipeline is not None:
        return _pipeline
    with _pipeline_lock:
        if _pipeline is None:
            _load_pipeline()
    return _pipeline


# Model-specific defaults ──────────────────────────────────────────────────────

_MODEL_DEFAULTS = {
    "cogvideox": dict(frames=49, fps=8,  steps=50, guidance=6.0),
    "wan":       dict(frames=81, fps=16, steps=50, guidance=5.0),
    "ltx":       dict(frames=97, fps=24, steps=50, guidance=3.0),
    "hunyuan":   dict(frames=61, fps=15, steps=30, guidance=None),
}


def _defaults():
    return _MODEL_DEFAULTS.get(_model_type, _MODEL_DEFAULTS["cogvideox"])


# ── Generation helper ─────────────────────────────────────────────────────────

def _run_pipeline(pipe, prompt: str, num_steps: int, num_frames: int,
                  guidance: float | None, seed: int, step_holder: dict) -> list:
    import torch

    def step_cb(pipe, step, timestep, cb_kwargs):
        step_holder["step"] = step
        return cb_kwargs

    has_cuda = torch.cuda.is_available()
    dev      = "cuda" if has_cuda else "cpu"
    gen      = torch.Generator(device=dev)
    gen.manual_seed(seed)

    kwargs: dict = dict(
        prompt=prompt,
        num_frames=num_frames,
        num_inference_steps=num_steps,
        generator=gen,
    )

    if _model_type in ("cogvideox", "wan"):
        kwargs["num_videos_per_prompt"] = 1

    if _model_type != "hunyuan" and guidance is not None:
        kwargs["guidance_scale"] = guidance

    if _model_type == "hunyuan":
        kwargs["height"] = 320
        kwargs["width"]  = 512

    # Attach step callback — fall back gracefully if the pipeline doesn't support it
    try:
        output = pipe(
            **kwargs,
            callback_on_step_end=step_cb,
            callback_on_step_end_tensor_inputs=["latents"],
        )
    except TypeError:
        output = pipe(**kwargs)

    return output.frames[0]


# ── FastAPI app ───────────────────────────────────────────────────────────────

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

app = FastAPI(title="More AI Video Server", version="2.0.0")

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
        "status":          "ok",
        "model_dir":       MODEL_DIR,
        "model_id":        MODEL_ID,
        "model_type":      _model_type,
        "pipeline_loaded": _pipeline is not None,
    }


class GenerateRequest(BaseModel):
    prompt:     str   = Field(description="Text description of the video")
    num_steps:  int   = Field(default=0,   ge=0, le=200, description="0 = model default")
    num_frames: int   = Field(default=0,   ge=0, le=200, description="0 = model default")
    fps:        int   = Field(default=0,   ge=0, le=60,  description="0 = model default")
    guidance:   float = Field(default=0.0, ge=0, le=20,  description="0 = model default")
    seed:       int   = Field(default=-1,  description="-1 for random")


@app.post("/generate")
def generate(req: GenerateRequest):
    """
    Returns an SSE stream:
      data: {"type":"progress","step":N,"total":M,"elapsed_s":T}
      data: {"type":"done","video_path":"/abs/path.mp4","elapsed_s":T}
      data: {"type":"error","message":"..."}
    """
    job_id = uuid.uuid4().hex[:12]

    def event_stream():
        import torch
        t0 = time.time()

        # Resolve effective params (0 → model default)
        defs      = _defaults()
        steps     = req.num_steps  if req.num_steps  > 0 else defs["steps"]
        frames    = req.num_frames if req.num_frames > 0 else defs["frames"]
        fps       = req.fps        if req.fps        > 0 else defs["fps"]
        guidance  = req.guidance   if req.guidance   > 0 else defs["guidance"]
        seed      = req.seed if req.seed >= 0 else int(time.time()) % (2 ** 31)

        step_holder:  dict = {"step": 0}
        result_holder: dict = {}
        error_holder:  dict = {}

        def run_generation():
            try:
                pipe = get_pipeline()
                frames_out = _run_pipeline(
                    pipe, req.prompt, steps, frames, guidance, seed, step_holder
                )
                result_holder["frames"] = frames_out
            except Exception as exc:
                import traceback
                error_holder["message"] = str(exc)
                error_holder["tb"]      = traceback.format_exc()

        thread = threading.Thread(target=run_generation, daemon=True)
        thread.start()

        while thread.is_alive():
            elapsed = round(time.time() - t0, 1)
            yield f"data: {json.dumps({'type':'progress','step':step_holder['step'],'total':steps,'elapsed_s':elapsed})}\n\n"
            time.sleep(1.0)

        thread.join()

        if error_holder:
            yield f"data: {json.dumps({'type':'error','message':error_holder['message']})}\n\n"
            return

        try:
            from diffusers.utils import export_to_video
            out_path = os.path.join(_RESULTS_DIR, f"{job_id}.mp4")
            export_to_video(result_holder["frames"], out_path, fps=fps)
            elapsed = round(time.time() - t0, 1)
            log.info(f"Video saved: {out_path}  ({elapsed}s)")
            yield f"data: {json.dumps({'type':'done','video_path':out_path,'elapsed_s':elapsed})}\n\n"
        except Exception as exc:
            import traceback
            yield f"data: {json.dumps({'type':'error','message':str(exc),'tb':traceback.format_exc()})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
