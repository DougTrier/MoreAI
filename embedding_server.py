# Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
#
# embedding_server.py — Local Embedding Server (4-B)
# ===================================================
# FastAPI server exposing semantic embedding and search via
# sentence-transformers (all-MiniLM-L6-v2, ~80 MB, CPU only).
#
# Endpoints:
#   GET  /           — health check
#   POST /embed      — embed a list of text chunks, return vectors
#   POST /build      — build an embedding index from workspace_index.json
#   POST /search     — query an existing index, return top-k results
#
# Port: 7871 (fixed)

import sys
import os
import json
import pickle
import argparse
import numpy as np
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import uvicorn

app = FastAPI(title="MoreAI Embedding Server")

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
app.add_middleware(
    CORSMiddleware,
    allow_origins=["tauri://localhost", "http://tauri.localhost", "http://localhost:1420", "http://127.0.0.1:1420"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Model (loaded once on startup) ────────────────────────────────────────────

_model = None

def get_model():
    global _model
    if _model is None:
        from sentence_transformers import SentenceTransformer
        cache_dir = Path.home() / ".cache" / "more_ai" / "sentence_transformers"
        cache_dir.mkdir(parents=True, exist_ok=True)
        _model = SentenceTransformer("all-MiniLM-L6-v2", cache_folder=str(cache_dir))
    return _model


# ── Request / response models ─────────────────────────────────────────────────

class EmbedRequest(BaseModel):
    texts: list[str]

class BuildRequest(BaseModel):
    workspace_root: str          # path to workspace root
    index_path: str | None = None # where to save; defaults to <workspace>/.more_ai/embeddings.json

class SearchRequest(BaseModel):
    query: str
    index_path: str
    top_k: int = 5

class SearchResult(BaseModel):
    score: float
    path: str
    chunk: str


# ── Endpoints ─────────────────────────────────────────────────────────────────

@app.get("/")
def health():
    return {"status": "ok", "service": "embedding_server", "model": "all-MiniLM-L6-v2"}


@app.post("/embed")
def embed(req: EmbedRequest):
    if not req.texts:
        return {"embeddings": []}
    model = get_model()
    vecs = model.encode(req.texts, normalize_embeddings=True, show_progress_bar=False)
    return {"embeddings": vecs.tolist()}


@app.post("/build")
def build_index(req: BuildRequest):
    """Build embedding index from workspace_index.json."""
    ws = Path(req.workspace_root)
    index_json_path = ws / ".more_ai" / "workspace_index.json"
    if not index_json_path.exists():
        raise HTTPException(status_code=404, detail=f"workspace_index.json not found at {index_json_path}")

    with open(index_json_path, "r", encoding="utf-8") as f:
        workspace_index = json.load(f)

    entries = workspace_index.get("entries", {})
    if not entries:
        raise HTTPException(status_code=422, detail="workspace_index.json has no entries — run index_workspace first")

    # Build (path, chunk) pairs from outlines
    paths: list[str] = []
    chunks: list[str] = []
    for rel_path, entry in entries.items():
        outline = entry.get("outline", "")
        if not outline.strip():
            continue
        # Split outline into ≤512-char chunks (sentence-transformers max is 256 tokens)
        chunk_size = 400
        for i in range(0, len(outline), chunk_size):
            chunk = outline[i : i + chunk_size].strip()
            if chunk:
                paths.append(rel_path)
                chunks.append(f"{rel_path}\n{chunk}")

    if not chunks:
        raise HTTPException(status_code=422, detail="No indexable content found in workspace entries")

    model = get_model()
    print(f"[embedding] encoding {len(chunks)} chunks...", flush=True)
    embeddings = model.encode(chunks, normalize_embeddings=True, show_progress_bar=False, batch_size=64)

    # Save as JSON-serialisable structure (numpy is not JSON-serialisable directly)
    out_path = Path(req.index_path) if req.index_path else ws / ".more_ai" / "embeddings.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "paths": paths,
        "chunks": [c.split("\n", 1)[-1][:300] for c in chunks],  # store outline snippet, not full file path prefix
        "embeddings": embeddings.tolist(),
        "model": "all-MiniLM-L6-v2",
        "chunk_count": len(chunks),
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f)

    return {"status": "ok", "chunks_indexed": len(chunks), "index_path": str(out_path)}


@app.post("/search")
def search(req: SearchRequest):
    index_path = Path(req.index_path)
    if not index_path.exists():
        raise HTTPException(status_code=404, detail=f"Embedding index not found: {index_path}")

    with open(index_path, "r", encoding="utf-8") as f:
        idx = json.load(f)

    embeddings = np.array(idx["embeddings"], dtype=np.float32)
    paths: list[str] = idx["paths"]
    chunks: list[str] = idx["chunks"]

    model = get_model()
    q_vec = model.encode([req.query], normalize_embeddings=True, show_progress_bar=False)[0]

    # Cosine similarity (vectors are L2-normalized, so dot product = cosine)
    scores = embeddings @ q_vec

    top_k = min(req.top_k, len(scores))
    top_indices = np.argsort(scores)[::-1][:top_k]

    results = [
        SearchResult(
            score=float(scores[i]),
            path=paths[i],
            chunk=chunks[i],
        )
        for i in top_indices
        if scores[i] > 0.1  # filter noise
    ]
    return {"results": [r.model_dump() for r in results]}


# ── Entry point ───────────────────────────────────────────────────────────────

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=7871)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
