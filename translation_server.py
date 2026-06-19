"""
More AI — Argostranslate Translation Server
============================================
Offline text + document translation using argostranslate.
Runs on port 7868. Auto-started by the More AI app.

Endpoints:
  GET  /                 health check
  GET  /languages        list installed language pairs
  GET  /available        list all downloadable packages
  POST /translate        translate text
  POST /translate_bulk   translate a list of segments
  POST /detect           detect language of text
  POST /install_pack     download + install a language pack

First run: downloads argostranslate + langdetect via pip, then
language packs are downloaded on demand and cached in AppData.
All translation runs fully offline after initial pack download.

Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
"""

import argparse
import json
import logging
import os
import threading
import time
import traceback

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("translation_server")

PORT           = 7868
SERVER_VERSION = "20260503-1"

# ── Argostranslate data directory ─────────────────────────────────────────────

_DATA_DIR = os.path.join(
    os.environ.get("LOCALAPPDATA", os.path.expanduser("~")),
    "more-ai-by-trier-os", "argostranslate"
)
os.makedirs(_DATA_DIR, exist_ok=True)
os.environ["ARGOS_PACKAGES_DIR"] = _DATA_DIR

# ── Lazy argostranslate import ────────────────────────────────────────────────

_argo_lock = threading.Lock()
_argo_ready = False

def _ensure_argo():
    global _argo_ready
    if _argo_ready:
        return
    with _argo_lock:
        if _argo_ready:
            return
        import argostranslate.package
        import argostranslate.translate
        _argo_ready = True

# ── FastAPI app ───────────────────────────────────────────────────────────────

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from typing import Optional, List

app = FastAPI(title="More AI Translation Server", version=SERVER_VERSION)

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

class TranslateRequest(BaseModel):
    text: str
    from_lang: str
    to_lang: str

class BulkSegment(BaseModel):
    text: str
    from_lang: str
    to_lang: str

class BulkRequest(BaseModel):
    segments: List[BulkSegment]

class DetectRequest(BaseModel):
    text: str

class InstallPackRequest(BaseModel):
    from_code: str
    to_code: str


@app.get("/")
def health():
    return {"status": "ok", "version": SERVER_VERSION, "ready": _argo_ready}


@app.get("/languages")
def list_languages():
    """Return installed language pairs."""
    _ensure_argo()
    import argostranslate.translate
    installed = argostranslate.translate.get_installed_languages()
    pairs = []
    for lang in installed:
        for t in lang.translations_to:
            pairs.append({
                "from_code": lang.code,
                "from_name": lang.name,
                "to_code": t.to_lang.code,
                "to_name": t.to_lang.name,
            })
    return {"languages": pairs}


@app.get("/available")
def list_available():
    """Return all packages available for download from the Argostranslate index."""
    _ensure_argo()
    import argostranslate.package
    try:
        argostranslate.package.update_package_index()
    except Exception as e:
        log.warning(f"Index update failed (offline?): {e}")
    available = argostranslate.package.get_available_packages()
    result = []
    for pkg in available:
        result.append({
            "from_code": pkg.from_code,
            "from_name": pkg.from_name,
            "to_code":   pkg.to_code,
            "to_name":   pkg.to_name,
            "size_mb":   round(getattr(pkg, "size", 0) / 1_000_000, 1),
        })
    return {"packages": result}


@app.post("/translate")
def translate(req: TranslateRequest):
    _ensure_argo()
    import argostranslate.translate
    try:
        result = argostranslate.translate.translate(req.text, req.from_lang, req.to_lang)
        if result is None or result == req.text:
            raise HTTPException(status_code=422, detail=f"Language pack {req.from_lang}→{req.to_lang} not installed. Use /install_pack first.")
        return {"translated": result, "from_lang": req.from_lang, "to_lang": req.to_lang}
    except HTTPException:
        raise
    except Exception as e:
        log.error(f"Translation error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/translate_bulk")
def translate_bulk(req: BulkRequest):
    _ensure_argo()
    import argostranslate.translate
    results = []
    for seg in req.segments:
        try:
            t = argostranslate.translate.translate(seg.text, seg.from_lang, seg.to_lang)
            results.append({"translated": t or seg.text, "error": None})
        except Exception as e:
            results.append({"translated": seg.text, "error": str(e)})
    return {"results": results}


@app.post("/detect")
def detect(req: DetectRequest):
    try:
        from langdetect import detect as ld_detect, detect_langs
        lang = ld_detect(req.text)
        probs = detect_langs(req.text)
        confidence = 1.0
        for p in probs:
            if str(p).startswith(lang):
                confidence = float(str(p).split(":")[1])
                break
        return {"lang_code": lang, "confidence": round(confidence, 3)}
    except Exception as e:
        return {"lang_code": "unknown", "confidence": 0.0, "error": str(e)}


@app.post("/install_pack")
def install_pack(req: InstallPackRequest):
    _ensure_argo()
    import argostranslate.package
    try:
        argostranslate.package.update_package_index()
        available = argostranslate.package.get_available_packages()
        pkg = next(
            (p for p in available if p.from_code == req.from_code and p.to_code == req.to_code),
            None
        )
        if pkg is None:
            raise HTTPException(status_code=404, detail=f"No package found for {req.from_code}→{req.to_code}")
        log.info(f"Downloading language pack {req.from_code}→{req.to_code}…")
        pkg.install()
        log.info(f"Pack {req.from_code}→{req.to_code} installed ✓")
        return {"status": "installed", "from_code": req.from_code, "to_code": req.to_code}
    except HTTPException:
        raise
    except Exception as e:
        log.error(f"Install pack error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


# ── Entry point ───────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
