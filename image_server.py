"""
image_server.py — More AI Image Processing Server (port 7871)
=============================================================
Endpoints:
  GET  /            — health check
  GET  /gpu_info    — detect CUDA GPU and VRAM
  POST /remove_background — U2Net background removal (CPU, everyone)
  POST /upscale     — Real-ESRGAN upscale (2x or 4x)
  POST /adjust      — Pillow-based image adjustments
  POST /download_model — trigger model download with SSE progress
"""

import os, sys, io, base64, json, platform
from pathlib import Path
from typing import Optional

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
import uvicorn

# ── App ───────────────────────────────────────────────────────────────────────

app = FastAPI(title="More AI Image Server")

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
MODEL_DIR = Path.home() / ".more_ai" / "image_models"
MODEL_DIR.mkdir(parents=True, exist_ok=True)

SERVER_VERSION = "1.0.0"

# ── Health ────────────────────────────────────────────────────────────────────

@app.get("/")
def health():
    return {"status": "ok", "service": "image_server", "version": SERVER_VERSION}

# ── GPU detection ─────────────────────────────────────────────────────────────

@app.get("/gpu_info")
def gpu_info():
    info = {"gpu_name": "No GPU detected", "vram_gb": 0.0, "has_cuda": False}
    try:
        import torch
        if torch.cuda.is_available():
            idx = torch.cuda.current_device()
            name = torch.cuda.get_device_name(idx)
            vram = torch.cuda.get_device_properties(idx).total_memory / (1024 ** 3)
            info = {"gpu_name": name, "vram_gb": round(vram, 1), "has_cuda": True}
    except Exception:
        # Try nvidia-smi as fallback
        try:
            import subprocess
            result = subprocess.run(
                ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
                capture_output=True, text=True, timeout=5
            )
            if result.returncode == 0:
                parts = result.stdout.strip().split(",")
                if len(parts) >= 2:
                    name = parts[0].strip()
                    vram_str = parts[1].strip().replace(" MiB", "").replace(" MB", "")
                    try:
                        vram = float(vram_str) / 1024
                        info = {"gpu_name": name, "vram_gb": round(vram, 1), "has_cuda": True}
                    except ValueError:
                        pass
        except Exception:
            pass
    return info

# ── Background removal ────────────────────────────────────────────────────────

class ImageRequest(BaseModel):
    image_b64: str
    format: Optional[str] = "png"

@app.post("/remove_background")
def remove_background(req: ImageRequest):
    """
    Remove image background using rembg (U2Net, CPU-compatible).
    Returns PNG with transparent background.
    """
    try:
        from rembg import remove
        img_bytes = base64.b64decode(req.image_b64)
        result = remove(img_bytes)
        b64 = base64.b64encode(result).decode("utf-8")
        return {"image_b64": b64, "format": "png", "success": True}
    except ImportError:
        return {"success": False, "error": "rembg not installed. Run: pip install rembg"}
    except Exception as e:
        return {"success": False, "error": str(e)}

# ── Upscale ───────────────────────────────────────────────────────────────────

class UpscaleRequest(BaseModel):
    image_b64: str
    scale: int = 2   # 2 or 4

@app.post("/upscale")
def upscale_image(req: UpscaleRequest):
    """
    Upscale image using Real-ESRGAN (if available) or Pillow LANCZOS fallback.
    scale=2 uses lightweight model (CPU), scale=4 requires more VRAM.
    """
    try:
        img_bytes = base64.b64decode(req.image_b64)
        from PIL import Image

        # Try Real-ESRGAN first
        try:
            from basicsr.archs.rrdbnet_arch import RRDBNet
            from realesrgan import RealESRGANer
            model_name = "RealESRGAN_x2plus.pth" if req.scale == 2 else "RealESRGAN_x4plus.pth"
            model_path = MODEL_DIR / model_name
            if not model_path.exists():
                raise FileNotFoundError(f"Model not downloaded: {model_name}")
            num_block = 23
            model = RRDBNet(num_in_ch=3, num_out_ch=3, num_feat=64, num_block=num_block, num_grow_ch=32, scale=req.scale)
            upsampler = RealESRGANer(scale=req.scale, model_path=str(model_path), model=model, tile=0, tile_pad=10, pre_pad=0, half=False)
            import numpy as np, cv2
            img_arr = np.frombuffer(img_bytes, np.uint8)
            img_cv = cv2.imdecode(img_arr, cv2.IMREAD_UNCHANGED)
            output, _ = upsampler.enhance(img_cv, outscale=req.scale)
            _, buf = cv2.imencode(".png", output)
            b64 = base64.b64encode(buf.tobytes()).decode()
            return {"image_b64": b64, "format": "png", "success": True, "method": "realesrgan"}
        except Exception:
            pass

        # Pillow LANCZOS fallback
        img = Image.open(io.BytesIO(img_bytes))
        new_w = img.width * req.scale
        new_h = img.height * req.scale
        upscaled = img.resize((new_w, new_h), Image.LANCZOS)
        buf = io.BytesIO()
        upscaled.save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode()
        return {"image_b64": b64, "format": "png", "success": True, "method": "lanczos"}

    except Exception as e:
        return {"success": False, "error": str(e)}

# ── Adjustments ───────────────────────────────────────────────────────────────

class AdjustRequest(BaseModel):
    image_b64: str
    brightness: float = 0.0   # -100 to +100
    contrast:   float = 0.0
    saturation: float = 0.0
    temperature: float = 0.0  # -100 (cool) to +100 (warm) → hue shift
    sharpness:  float = 0.0   # 0 to +100

@app.post("/adjust")
def adjust_image(req: AdjustRequest):
    """Apply Pillow-based image adjustments and return the result."""
    try:
        from PIL import Image, ImageEnhance, ImageFilter
        img_bytes = base64.b64decode(req.image_b64)
        img = Image.open(io.BytesIO(img_bytes)).convert("RGBA")

        # Work on RGB for adjustments
        rgb = img.convert("RGB")

        # Brightness
        if req.brightness != 0:
            factor = 1.0 + req.brightness / 100.0
            rgb = ImageEnhance.Brightness(rgb).enhance(max(0.0, factor))

        # Contrast
        if req.contrast != 0:
            factor = 1.0 + req.contrast / 100.0
            rgb = ImageEnhance.Contrast(rgb).enhance(max(0.0, factor))

        # Saturation
        if req.saturation != 0:
            factor = 1.0 + req.saturation / 100.0
            rgb = ImageEnhance.Color(rgb).enhance(max(0.0, factor))

        # Temperature (warm/cool — shift red/blue channels)
        if req.temperature != 0:
            import numpy as np
            arr = np.array(rgb, dtype=np.float32)
            shift = req.temperature * 0.3
            arr[:, :, 0] = np.clip(arr[:, :, 0] + shift, 0, 255)  # red
            arr[:, :, 2] = np.clip(arr[:, :, 2] - shift, 0, 255)  # blue
            rgb = Image.fromarray(arr.astype(np.uint8))

        # Sharpness
        if req.sharpness > 0:
            factor = 1.0 + req.sharpness / 50.0
            rgb = ImageEnhance.Sharpness(rgb).enhance(factor)

        # Restore alpha
        if img.mode == "RGBA":
            result = Image.new("RGBA", rgb.size)
            result.paste(rgb)
            r, g, b, _ = img.split()
            result.putalpha(img.split()[3])
        else:
            result = rgb

        buf = io.BytesIO()
        result.save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode()
        return {"image_b64": b64, "format": "png", "success": True}

    except Exception as e:
        return {"success": False, "error": str(e)}

# ── Model download with SSE progress ──────────────────────────────────────────

class DownloadRequest(BaseModel):
    model_name: str  # "u2net" | "realesrgan_x2" | "realesrgan_x4"

MODEL_URLS = {
    "u2net":         ("https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net.onnx", "u2net.onnx"),
    "realesrgan_x2": ("https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x2plus.pth", "RealESRGAN_x2plus.pth"),
    "realesrgan_x4": ("https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth", "RealESRGAN_x4plus.pth"),
}

@app.post("/download_model")
def download_model(req: DownloadRequest):
    """Download a model and return SSE progress events."""
    import urllib.request

    if req.model_name not in MODEL_URLS:
        return {"success": False, "error": f"Unknown model: {req.model_name}"}

    url, filename = MODEL_URLS[req.model_name]
    dest = MODEL_DIR / filename

    if dest.exists():
        return {"success": True, "message": f"{filename} already downloaded."}

    def generate():
        try:
            with urllib.request.urlopen(url) as resp:
                total = int(resp.headers.get("Content-Length", 0))
                done = 0
                chunk_size = 65536
                with open(dest, "wb") as f:
                    while True:
                        chunk = resp.read(chunk_size)
                        if not chunk:
                            break
                        f.write(chunk)
                        done += len(chunk)
                        pct = int(done * 100 / total) if total else 0
                        yield f"data: {json.dumps({'percent': pct, 'done': done, 'total': total})}\n\n"
            yield f"data: {json.dumps({'percent': 100, 'complete': True, 'path': str(dest)})}\n\n"
        except Exception as e:
            yield f"data: {json.dumps({'error': str(e)})}\n\n"

    return StreamingResponse(generate(), media_type="text/event-stream")

@app.get("/models")
def list_models():
    """Return which models are already downloaded."""
    models = {}
    for name, (url, filename) in MODEL_URLS.items():
        path = MODEL_DIR / filename
        models[name] = {"downloaded": path.exists(), "path": str(path) if path.exists() else None}
    return models

# ── Entry point ───────────────────────────────────────────────────────────────

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=7871, log_level="warning")
