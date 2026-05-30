"""
More AI — AI Avatar & Motion Studio Server
==========================================
Generates lip-synced talking-head videos and extracts motion-capture data from video.
Uses SadTalker / MuseTalk (avatar) and MediaPipe Holistic (motion capture).
Runs fully local after first model download.
Runs on port 7870. Auto-started by the More AI app.

Endpoints:
  GET  /                   health check (includes demo_mode flag)
  POST /generate_avatar    → SSE stream — photo + audio → lip-synced mp4
  POST /extract_motion     → SSE stream — video → BVH / JSON animation
  POST /run_pipeline       → SSE stream — script → voice → avatar pipeline
  GET  /outputs            list generated files in output dir

Demo mode: when SadTalker/MuseTalk are not installed, the server produces
           a static-image video (photo + audio merged via ffmpeg or Pillow).
           When MediaPipe is not installed, a minimal BVH stub is returned.
           The UI always works — demo_mode badge shown when real models absent.

Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
"""

import json
import logging
import os
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("avatar_server")

PORT           = 7870
SERVER_VERSION = "20260503-1"

# ── Output directory ──────────────────────────────────────────────────────────

_OUT_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "more-ai-by-trier-os" / "avatar_studio"
_OUT_DIR.mkdir(parents=True, exist_ok=True)

# ── Model state ───────────────────────────────────────────────────────────────

_model_lock   = threading.Lock()
DEMO_MODE     = False
_mediapipe_ok = False

def _check_models():
    global DEMO_MODE, _mediapipe_ok
    try:
        import sadtalker  # noqa
        log.info("SadTalker found ✓")
        DEMO_MODE = False
    except Exception:
        try:
            from musetalk.utils.utils import load_all_model  # noqa
            log.info("MuseTalk found ✓")
            DEMO_MODE = False
        except Exception:
            log.warning("SadTalker / MuseTalk not installed — using demo mode")
            DEMO_MODE = True

    try:
        import mediapipe  # noqa
        _mediapipe_ok = True
        log.info("MediaPipe found ✓")
    except Exception:
        log.warning("MediaPipe not installed — motion capture will use stub output")

threading.Thread(target=_check_models, daemon=True).start()

# ── Helpers ───────────────────────────────────────────────────────────────────

def _ffmpeg_available() -> bool:
    try:
        r = subprocess.run(["ffmpeg", "-version"], capture_output=True, timeout=5)
        return r.returncode == 0
    except Exception:
        return False

def _demo_avatar(image_path: str, audio_path: str, output_path: Path) -> Path:
    """
    Demo fallback: create a video from a static image + audio using ffmpeg
    when SadTalker / MuseTalk are not installed.
    """
    out = output_path.with_suffix(".mp4")
    if _ffmpeg_available():
        cmd = [
            "ffmpeg", "-y",
            "-loop", "1", "-i", image_path,
            "-i", audio_path,
            "-c:v", "libx264", "-c:a", "aac",
            "-shortest", "-pix_fmt", "yuv420p",
            str(out),
        ]
        subprocess.run(cmd, capture_output=True, timeout=120)
        if out.exists():
            return out

    # Pillow-only fallback: single-frame PNG rendered as a 1-second placeholder
    try:
        from PIL import Image, ImageDraw, ImageFont
        img_path = Path(image_path)
        if img_path.exists():
            img = Image.open(img_path).convert("RGB").resize((512, 512))
        else:
            img = Image.new("RGB", (512, 512), (30, 30, 50))
        draw = ImageDraw.Draw(img)
        draw.text((10, 10), "Demo Avatar", fill=(255, 200, 100))
        preview = output_path.with_suffix(".jpg")
        img.save(str(preview))
        return preview
    except Exception:
        pass

    placeholder = output_path.with_suffix(".txt")
    placeholder.write_text(f"Demo avatar — models not installed.\nInput: {image_path}")
    return placeholder


def _demo_motion(video_path: str, output_path: Path, fmt: str) -> Path:
    """Generate a minimal BVH stub when MediaPipe is not installed."""
    if fmt == "json":
        out = output_path.with_suffix(".json")
        data = {
            "source": video_path,
            "demo": True,
            "frames": [
                {"frame": i, "joints": {"hips": [0, i * 0.01, 0], "spine": [0, 1.0, 0]}}
                for i in range(30)
            ],
        }
        out.write_text(json.dumps(data, indent=2))
        return out

    out = output_path.with_suffix(".bvh")
    bvh = (
        "HIERARCHY\nROOT Hips\n{\n  OFFSET 0.00 0.00 0.00\n"
        "  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\n"
        "  End Site\n  {\n    OFFSET 0.00 0.10 0.00\n  }\n}\n"
        "MOTION\nFrames: 30\nFrame Time: 0.033333\n"
    )
    for i in range(30):
        bvh += f"0.00 {i * 0.01:.4f} 0.00 0.00 0.00 0.00\n"
    out.write_text(bvh)
    return out


def _mediapipe_motion(video_path: str, output_path: Path, fmt: str) -> Path:
    """Extract pose keypoints from video using MediaPipe Holistic."""
    import mediapipe as mp
    import cv2

    mp_holistic = mp.solutions.holistic
    cap = cv2.VideoCapture(video_path)
    frames_data = []

    with mp_holistic.Holistic(min_detection_confidence=0.5, min_tracking_confidence=0.5) as holistic:
        while cap.isOpened():
            ret, frame = cap.read()
            if not ret:
                break
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            results = holistic.process(rgb)
            pose = []
            if results.pose_landmarks:
                for lm in results.pose_landmarks.landmark:
                    pose.append({"x": lm.x, "y": lm.y, "z": lm.z, "visibility": lm.visibility})
            frames_data.append({"pose": pose})
    cap.release()

    if fmt == "json":
        out = output_path.with_suffix(".json")
        out.write_text(json.dumps({"frames": frames_data}, indent=2))
        return out

    # BVH — simplified, using hips (landmark 23) and spine approximate
    out = output_path.with_suffix(".bvh")
    bvh = (
        "HIERARCHY\nROOT Hips\n{\n  OFFSET 0.00 0.00 0.00\n"
        "  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation\n"
        "  End Site\n  {\n    OFFSET 0.00 0.10 0.00\n  }\n}\n"
        f"MOTION\nFrames: {len(frames_data)}\nFrame Time: 0.033333\n"
    )
    for fd in frames_data:
        if fd["pose"] and len(fd["pose"]) > 23:
            h = fd["pose"][23]
            bvh += f"{h['x']:.4f} {h['y']:.4f} {h['z']:.4f} 0.00 0.00 0.00\n"
        else:
            bvh += "0.00 0.00 0.00 0.00 0.00 0.00\n"
    out.write_text(bvh)
    return out

# ── SSE helpers ───────────────────────────────────────────────────────────────

def _sse(obj: dict) -> str:
    return f"data: {json.dumps(obj)}\n\n"

# ── FastAPI app ───────────────────────────────────────────────────────────────

app = FastAPI(title="More AI Avatar Studio", version=SERVER_VERSION)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:1420", "tauri://localhost", "http://tauri.localhost"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# GCAT-3: Session token auth — same pattern as all other More AI sidecars
import sys as _sys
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
            if _SESSION_TOKEN and request.headers.get("x-more-ai-token", "") != _SESSION_TOKEN:
                return _SR("Unauthorized", status_code=401)
            return await call_next(request)
    app.add_middleware(_TokenAuth)
except Exception:
    pass

# Serve generated files for preview
app.mount("/outputs", StaticFiles(directory=str(_OUT_DIR)), name="outputs")

@app.get("/")
def health():
    return {
        "status": "ok",
        "version": SERVER_VERSION,
        "demo_mode": DEMO_MODE,
        "mediapipe": _mediapipe_ok,
        "ffmpeg": _ffmpeg_available(),
    }

@app.get("/outputs_list")
def outputs_list():
    files = sorted(_OUT_DIR.iterdir(), key=lambda f: f.stat().st_mtime, reverse=True)
    return [
        {
            "name": f.name,
            "path": str(f),
            "size": f.stat().st_size,
            "ext":  f.suffix.lower(),
        }
        for f in files if f.is_file()
    ]


# ── POST /generate_avatar ────────────────────────────────────────────────────

class AvatarRequest(BaseModel):
    session_id: str
    image_path: str
    audio_path: str
    style:      Optional[str] = "realistic"
    enhancer:   Optional[str] = "gfpgan"

@app.post("/generate_avatar")
def generate_avatar(req: AvatarRequest):
    def stream():
        yield _sse({"status": "generating", "message": "Preparing talking avatar…"})
        time.sleep(0.2)

        job_id  = uuid.uuid4().hex[:8]
        out_dir = _OUT_DIR / "avatars"
        out_dir.mkdir(exist_ok=True)
        out_path = out_dir / f"avatar_{job_id}"

        if DEMO_MODE:
            yield _sse({"status": "generating", "message": "Demo mode — merging image + audio…"})
            try:
                result_path = _demo_avatar(req.image_path, req.audio_path, out_path)
                yield _sse({
                    "status":    "done",
                    "file_path": str(result_path),
                    "file_name": result_path.name,
                    "demo_mode": True,
                    "session_id": req.session_id,
                })
            except Exception as e:
                yield _sse({"status": "error", "error": str(e)})
            return

        # Real inference via SadTalker
        try:
            yield _sse({"status": "generating", "message": "Running SadTalker inference…"})
            from sadtalker.inference import inference  # type: ignore
            result = inference(
                source_image=req.image_path,
                driven_audio=req.audio_path,
                result_dir=str(out_dir),
                enhancer=req.enhancer if req.enhancer != "none" else None,
                still=False,
            )
            out_file = Path(result)
            yield _sse({
                "status":    "done",
                "file_path": str(out_file),
                "file_name": out_file.name,
                "demo_mode": False,
                "session_id": req.session_id,
            })
        except Exception as e:
            log.exception("Avatar generation failed")
            # Fall back to demo
            try:
                result_path = _demo_avatar(req.image_path, req.audio_path, out_path)
                yield _sse({
                    "status":    "done",
                    "file_path": str(result_path),
                    "file_name": result_path.name,
                    "demo_mode": True,
                    "session_id": req.session_id,
                    "warning":   str(e),
                })
            except Exception as e2:
                yield _sse({"status": "error", "error": str(e2)})

    return StreamingResponse(stream(), media_type="text/event-stream")


# ── POST /extract_motion ─────────────────────────────────────────────────────

class MotionRequest(BaseModel):
    session_id: str
    video_path: str
    output_format: Optional[str] = "bvh"

@app.post("/extract_motion")
def extract_motion(req: MotionRequest):
    def stream():
        yield _sse({"status": "generating", "message": "Extracting motion data…"})
        time.sleep(0.2)

        job_id  = uuid.uuid4().hex[:8]
        out_dir = _OUT_DIR / "motion"
        out_dir.mkdir(exist_ok=True)
        out_path = out_dir / f"motion_{job_id}"

        if not _mediapipe_ok:
            yield _sse({"status": "generating", "message": "Demo mode — generating stub animation…"})
            try:
                result_path = _demo_motion(req.video_path, out_path, req.output_format or "bvh")
                yield _sse({
                    "status":        "done",
                    "file_path":     str(result_path),
                    "file_name":     result_path.name,
                    "output_format": req.output_format,
                    "demo_mode":     True,
                    "session_id":    req.session_id,
                })
            except Exception as e:
                yield _sse({"status": "error", "error": str(e)})
            return

        try:
            yield _sse({"status": "generating", "message": "Running MediaPipe Holistic pose extraction…"})
            result_path = _mediapipe_motion(req.video_path, out_path, req.output_format or "bvh")
            yield _sse({
                "status":        "done",
                "file_path":     str(result_path),
                "file_name":     result_path.name,
                "output_format": req.output_format,
                "demo_mode":     False,
                "session_id":    req.session_id,
            })
        except Exception as e:
            log.exception("Motion capture failed")
            try:
                result_path = _demo_motion(req.video_path, out_path, req.output_format or "bvh")
                yield _sse({
                    "status":        "done",
                    "file_path":     str(result_path),
                    "file_name":     result_path.name,
                    "output_format": req.output_format,
                    "demo_mode":     True,
                    "session_id":    req.session_id,
                    "warning":       str(e),
                })
            except Exception as e2:
                yield _sse({"status": "error", "error": str(e2)})

    return StreamingResponse(stream(), media_type="text/event-stream")


# ── POST /run_pipeline ───────────────────────────────────────────────────────

class PipelineRequest(BaseModel):
    session_id:  str
    script:      str
    voice_file:  Optional[str] = None
    image_file:  Optional[str] = None
    style:       Optional[str] = "realistic"

@app.post("/run_pipeline")
def run_pipeline(req: PipelineRequest):
    """
    Character Animation Pipeline: script → (voice synthesis) → avatar video
    Voice synthesis step is skipped if voice_file is already provided.
    """
    def stream():
        yield _sse({"status": "generating", "message": "Starting character animation pipeline…"})

        job_id  = uuid.uuid4().hex[:8]
        out_dir = _OUT_DIR / "pipeline"
        out_dir.mkdir(exist_ok=True)

        # Step 1: Voice synthesis (if no voice file provided)
        audio_path = req.voice_file
        if not audio_path:
            yield _sse({"status": "generating", "message": "Step 1/2: Synthesising voice from script…"})
            try:
                import pyttsx3  # type: ignore
                tts_out = str(out_dir / f"pipeline_voice_{job_id}.wav")
                engine = pyttsx3.init()
                engine.save_to_file(req.script[:500], tts_out)
                engine.runAndWait()
                audio_path = tts_out
            except Exception as e:
                yield _sse({"status": "generating", "message": f"TTS unavailable ({e}), using silence…"})
                # Create a silent audio file via ffmpeg
                silence_out = str(out_dir / f"pipeline_silence_{job_id}.wav")
                if _ffmpeg_available():
                    subprocess.run(
                        ["ffmpeg", "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
                         "-t", "5", silence_out],
                        capture_output=True, timeout=15,
                    )
                    audio_path = silence_out if Path(silence_out).exists() else None

        # Step 2: Avatar generation
        yield _sse({"status": "generating", "message": "Step 2/2: Generating talking avatar…"})
        image_path = req.image_file
        out_path   = out_dir / f"pipeline_{job_id}"

        if not image_path:
            # Generate a placeholder portrait
            try:
                from PIL import Image, ImageDraw
                img = Image.new("RGB", (512, 512), (40, 40, 70))
                draw = ImageDraw.Draw(img)
                draw.ellipse([156, 80, 356, 280], fill=(200, 170, 140))
                draw.rectangle([176, 280, 336, 480], fill=(100, 120, 180))
                temp_img = str(out_dir / f"pipeline_portrait_{job_id}.png")
                img.save(temp_img)
                image_path = temp_img
            except Exception:
                pass

        try:
            if image_path and audio_path:
                result_path = _demo_avatar(image_path, audio_path, out_path)
            else:
                result_path = out_path.with_suffix(".txt")
                result_path.write_text("Pipeline demo — missing image or audio input.")
            yield _sse({
                "status":     "done",
                "file_path":  str(result_path),
                "file_name":  result_path.name,
                "demo_mode":  DEMO_MODE,
                "session_id": req.session_id,
            })
        except Exception as e:
            yield _sse({"status": "error", "error": str(e)})

    return StreamingResponse(stream(), media_type="text/event-stream")


# ── Entry point ───────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
