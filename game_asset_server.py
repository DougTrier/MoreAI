"""
More AI — AI Game Asset Server
================================
Generates sprite sheets, seamless textures, UI elements, and synthetic datasets.
Uses Stable Diffusion via the diffusers library. Runs fully local after first download.
Runs on port 7869. Auto-started by the More AI app.

Endpoints:
  GET  /                 health check (includes demo_mode flag)
  POST /generate_sprite  → SSE stream — sprite sheet (N×M tile grid)
  POST /generate_texture → SSE stream — seamless texture
  POST /generate_ui      → SSE stream — UI element batch
  POST /generate_dataset → SSE stream — synthetic dataset batch
  GET  /assets           list generated asset files in output dir

Demo mode: when diffusers/torch are not installed, the server returns
           placeholder images so the UI always works.

Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
"""

import json
import logging
import os
import random
import secrets
import sys as _sys
import threading
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("game_asset_server")

PORT           = 7869
SERVER_VERSION = "20260503-1"

# ── Output directory ──────────────────────────────────────────────────────────

_OUT_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "more-ai-by-trier-os" / "game_assets"
_OUT_DIR.mkdir(parents=True, exist_ok=True)

# ── Model state ───────────────────────────────────────────────────────────────

_model_lock = threading.Lock()
_pipeline   = None
DEMO_MODE   = False

def _load_pipeline():
    global _pipeline, DEMO_MODE
    try:
        import torch
        from diffusers import StableDiffusionPipeline

        has_cuda = torch.cuda.is_available()
        device   = "cuda" if has_cuda else "cpu"
        dtype_t  = torch.float16 if has_cuda else torch.float32

        log.info(f"Loading SD pipeline on {device}…")
        pipe = StableDiffusionPipeline.from_pretrained(
            "stabilityai/stable-diffusion-2-1-base",
            torch_dtype=dtype_t,
            safety_checker=None,
        )
        pipe = pipe.to(device)
        if has_cuda:
            pipe.enable_attention_slicing()
        _pipeline = pipe
        DEMO_MODE = False
        log.info("SD pipeline ready ✓")
    except Exception as e:
        log.warning(f"SD pipeline not available ({e}) — running in demo mode")
        DEMO_MODE = True

def get_pipeline():
    global _pipeline
    with _model_lock:
        if _pipeline is None and not DEMO_MODE:
            _load_pipeline()
    return _pipeline

# Kick off lazy load in background on startup
threading.Thread(target=_load_pipeline, daemon=True).start()

# ── PIL helpers ───────────────────────────────────────────────────────────────

def _make_placeholder(width: int, height: int, label: str = "DEMO"):
    """Return a placeholder PNG bytes (no PIL required — pure PPM fallback → PNG if PIL present)."""
    try:
        from PIL import Image, ImageDraw
        img = Image.new("RGB", (width, height), color=(30, 30, 50))
        draw = ImageDraw.Draw(img)
        draw.rectangle([2, 2, width-3, height-3], outline=(100, 100, 160), width=2)
        draw.text((width//2 - 20, height//2 - 6), label, fill=(140, 140, 200))
        import io
        buf = io.BytesIO()
        img.save(buf, "PNG")
        return buf.getvalue()
    except Exception:
        # Minimal 1×1 white PNG bytes
        return (
            b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01'
            b'\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00'
            b'\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82'
        )

def _tile_images(images, cols: int, rows: int, cell_w: int, cell_h: int):
    from PIL import Image
    grid = Image.new("RGBA", (cols * cell_w, rows * cell_h))
    for idx, img in enumerate(images):
        r, c = divmod(idx, cols)
        grid.paste(img.resize((cell_w, cell_h)), (c * cell_w, r * cell_h))
    return grid

def _make_seamless(img):
    """Simple wrap-blend to make an image seamless."""
    from PIL import Image
    import numpy as np
    arr = np.array(img).astype(float)
    h, w = arr.shape[:2]
    bw = w // 8  # blend width
    bh = h // 8

    for i in range(bw):
        alpha = i / bw
        arr[:, i] = arr[:, i] * alpha + arr[:, w - bw + i] * (1 - alpha)
        arr[:, w - bw + i] = arr[:, i]
    for j in range(bh):
        alpha = j / bh
        arr[j, :] = arr[j, :] * alpha + arr[h - bh + j, :] * (1 - alpha)
        arr[h - bh + j, :] = arr[j, :]

    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

def _generate_images(pipe, prompt: str, count: int, width: int, height: int, seed: Optional[int] = None):
    import torch
    generator = torch.Generator().manual_seed(seed or random.randint(0, 2**31))
    images = []
    for _ in range(count):
        result = pipe(
            prompt,
            num_inference_steps=25,
            guidance_scale=7.5,
            width=width,
            height=height,
            generator=generator,
        )
        images.append(result.images[0])
        generator.manual_seed(random.randint(0, 2**31))
    return images

# ── FastAPI ───────────────────────────────────────────────────────────────────

app = FastAPI(title="More AI Game Asset Server", version=SERVER_VERSION)

# CAT-5-002: Token auth middleware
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
            if request.method == "OPTIONS":
                return await call_next(request)
            provided = request.headers.get("x-more-ai-token", "")
            if not _SESSION_TOKEN:
                return _SR("Game Asset auth token is not configured", status_code=503)
            if not provided:
                return _SR("Missing Game Asset auth token", status_code=401)
            if not secrets.compare_digest(provided, _SESSION_TOKEN):
                return _SR("Invalid or stale Game Asset auth token", status_code=401)
            return await call_next(request)
    app.add_middleware(_TokenAuth)
except Exception:
    raise RuntimeError("Game Asset auth middleware is required")

class SpriteRequest(BaseModel):
    session_id: str
    prompt:     str
    cols:       int = 4
    rows:       int = 4
    cell_size:  int = 128
    style:      str = ""
    seed:       Optional[int] = None

class TextureRequest(BaseModel):
    session_id: str
    prompt:     str
    size:       int = 512
    seamless:   bool = True
    seed:       Optional[int] = None

class UIRequest(BaseModel):
    session_id:   str
    prompt:       str
    element_type: str = "button"
    count:        int = 6
    width:        int = 256
    height:       int = 64
    seed:         Optional[int] = None

class DatasetRequest(BaseModel):
    session_id:    str
    description:   str
    count:         int = 10
    output_format: str = "coco_json"
    width:         int = 256
    height:        int = 256
    seed:          Optional[int] = None


def _sse(data: dict) -> str:
    return f"data: {json.dumps(data)}\n\n"


@app.get("/")
def health():
    return {
        "status": "ok",
        "version": SERVER_VERSION,
        "demo_mode": DEMO_MODE,
        "output_dir": str(_OUT_DIR),
    }


@app.post("/generate_sprite")
async def generate_sprite(req: SpriteRequest):
    async def stream():
        try:
            total = req.cols * req.rows
            yield _sse({"status": "generating", "step": 0, "total": total, "msg": "Generating sprite frames…"})

            if DEMO_MODE:
                time.sleep(0.5)
                from PIL import Image
                import io
                frames = []
                for i in range(total):
                    frames.append(Image.new("RGBA", (req.cell_size, req.cell_size), (
                        random.randint(40, 80), random.randint(40, 80), random.randint(80, 140), 255
                    )))
                    yield _sse({"status": "generating", "step": i + 1, "total": total, "msg": f"Frame {i+1}/{total}"})
            else:
                pipe = get_pipeline()
                style_tag = f", {req.style} style" if req.style else ""
                full_prompt = f"{req.prompt}{style_tag}, game sprite, pixel art, clean background, isolated character"
                frames_pil = _generate_images(pipe, full_prompt, total, req.cell_size, req.cell_size, req.seed)
                frames = frames_pil
                for i, _ in enumerate(frames):
                    yield _sse({"status": "generating", "step": i + 1, "total": total, "msg": f"Frame {i+1}/{total}"})

            from PIL import Image
            import io
            grid = _tile_images(frames, req.cols, req.rows, req.cell_size, req.cell_size)
            fname = f"sprite_{uuid.uuid4().hex[:8]}.png"
            path  = _OUT_DIR / fname
            grid.save(str(path), "PNG")

            yield _sse({"status": "done", "file_path": str(path), "file_name": fname,
                        "width": req.cols * req.cell_size, "height": req.rows * req.cell_size,
                        "frames": total, "demo_mode": DEMO_MODE})
        except Exception as e:
            yield _sse({"status": "error", "error": str(e)})

    return StreamingResponse(stream(), media_type="text/event-stream")


@app.post("/generate_texture")
async def generate_texture(req: TextureRequest):
    async def stream():
        try:
            yield _sse({"status": "generating", "step": 1, "total": 3, "msg": "Generating texture…"})

            if DEMO_MODE:
                time.sleep(0.5)
                from PIL import Image
                import random as rnd
                img = Image.new("RGB", (req.size, req.size))
                pixels = img.load()
                r0, g0, b0 = rnd.randint(40,100), rnd.randint(40,100), rnd.randint(40,100)
                for x in range(req.size):
                    for y in range(req.size):
                        pixels[x,y] = (
                            r0 + rnd.randint(-15,15),
                            g0 + rnd.randint(-15,15),
                            b0 + rnd.randint(-15,15),
                        )
            else:
                pipe = get_pipeline()
                full_prompt = f"{req.prompt}, seamless tileable texture, game texture, PBR material, 4k quality"
                imgs = _generate_images(pipe, full_prompt, 1, req.size, req.size, req.seed)
                img = imgs[0]

            yield _sse({"status": "generating", "step": 2, "total": 3, "msg": "Making seamless…"})
            if req.seamless:
                img = _make_seamless(img)

            fname = f"texture_{uuid.uuid4().hex[:8]}.png"
            path  = _OUT_DIR / fname
            img.save(str(path), "PNG")

            yield _sse({"status": "done", "file_path": str(path), "file_name": fname,
                        "size": req.size, "seamless": req.seamless, "demo_mode": DEMO_MODE})
        except Exception as e:
            yield _sse({"status": "error", "error": str(e)})

    return StreamingResponse(stream(), media_type="text/event-stream")


@app.post("/generate_ui")
async def generate_ui(req: UIRequest):
    async def stream():
        try:
            yield _sse({"status": "generating", "step": 0, "total": req.count, "msg": f"Generating {req.count} UI elements…"})
            files = []

            for i in range(req.count):
                if DEMO_MODE:
                    time.sleep(0.2)
                    from PIL import Image, ImageDraw
                    img = Image.new("RGBA", (req.width, req.height), (20, 20, 40, 255))
                    draw = ImageDraw.Draw(img)
                    draw.rounded_rectangle([4, 4, req.width-5, req.height-5], radius=8,
                                           fill=(60, 80, 160, 220), outline=(100, 130, 220), width=2)
                else:
                    pipe = get_pipeline()
                    full_prompt = f"{req.prompt}, game UI {req.element_type}, {i+1} variation, flat design, dark theme, isolated on dark background"
                    imgs = _generate_images(pipe, full_prompt, 1, req.width, req.height, req.seed)
                    img = imgs[0]

                fname = f"ui_{req.element_type}_{i+1:02d}_{uuid.uuid4().hex[:6]}.png"
                path  = _OUT_DIR / fname
                img.save(str(path), "PNG")
                files.append(str(path))
                yield _sse({"status": "generating", "step": i+1, "total": req.count, "msg": f"Element {i+1}/{req.count}"})

            yield _sse({"status": "done", "files": files, "count": len(files), "demo_mode": DEMO_MODE})
        except Exception as e:
            yield _sse({"status": "error", "error": str(e)})

    return StreamingResponse(stream(), media_type="text/event-stream")


@app.post("/generate_dataset")
async def generate_dataset(req: DatasetRequest):
    async def stream():
        try:
            yield _sse({"status": "generating", "step": 0, "total": req.count, "msg": f"Generating {req.count} dataset images…"})

            dataset_dir = _OUT_DIR / f"dataset_{uuid.uuid4().hex[:8]}"
            dataset_dir.mkdir(exist_ok=True)
            images_dir = dataset_dir / "images"
            images_dir.mkdir(exist_ok=True)

            annotations = []
            files = []

            for i in range(req.count):
                variation_prompt = f"{req.description}, variation {i+1}, high quality, consistent style"

                if DEMO_MODE:
                    time.sleep(0.2)
                    from PIL import Image
                    img = Image.new("RGB", (req.width, req.height),
                                   (random.randint(30,80), random.randint(30,80), random.randint(60,120)))
                else:
                    pipe = get_pipeline()
                    imgs = _generate_images(pipe, variation_prompt, 1, req.width, req.height, req.seed)
                    img = imgs[0]

                fname = f"image_{i+1:04d}.png"
                fpath = images_dir / fname
                img.save(str(fpath), "PNG")
                files.append(str(fpath))

                annotations.append({
                    "id": i + 1,
                    "file_name": fname,
                    "prompt": variation_prompt,
                    "width": req.width,
                    "height": req.height,
                })
                yield _sse({"status": "generating", "step": i+1, "total": req.count, "msg": f"Image {i+1}/{req.count}"})

            # Export metadata
            if req.output_format == "coco_json":
                meta = {
                    "info": {"description": req.description, "version": "1.0"},
                    "images": annotations,
                    "annotations": [],
                    "categories": [{"id": 1, "name": req.description}],
                }
                meta_path = dataset_dir / "annotations.json"
                with open(meta_path, "w") as f:
                    json.dump(meta, f, indent=2)
            elif req.output_format == "yolo":
                meta_path = dataset_dir / "dataset.yaml"
                with open(meta_path, "w") as f:
                    f.write(f"path: {dataset_dir}\ntrain: images\nnc: 1\nnames: ['{req.description}']\n")
            elif req.output_format == "csv":
                meta_path = dataset_dir / "labels.csv"
                with open(meta_path, "w") as f:
                    f.write("file_name,label,prompt\n")
                    for a in annotations:
                        f.write(f"{a['file_name']},{req.description},{a['prompt']}\n")
            else:
                meta_path = dataset_dir / "metadata.json"
                with open(meta_path, "w") as f:
                    json.dump(annotations, f, indent=2)

            yield _sse({
                "status": "done",
                "dataset_dir": str(dataset_dir),
                "image_count": len(files),
                "format": req.output_format,
                "metadata_file": str(meta_path),
                "demo_mode": DEMO_MODE,
            })
        except Exception as e:
            yield _sse({"status": "error", "error": str(e)})

    return StreamingResponse(stream(), media_type="text/event-stream")


@app.get("/assets")
def list_assets():
    files = []
    for p in sorted(_OUT_DIR.rglob("*.png"), key=lambda f: f.stat().st_mtime, reverse=True)[:200]:
        files.append({
            "name":     p.name,
            "path":     str(p),
            "size_kb":  round(p.stat().st_size / 1024, 1),
            "modified": p.stat().st_mtime,
        })
    return {"assets": files, "output_dir": str(_OUT_DIR)}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
