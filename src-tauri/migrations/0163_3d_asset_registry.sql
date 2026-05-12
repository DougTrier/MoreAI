-- 3D Asset Registry
-- Tracks all locally generated 3D meshes for governance and provenance

CREATE TABLE IF NOT EXISTS threed_assets (
    id TEXT PRIMARY KEY,
    prompt TEXT NOT NULL,
    generator TEXT NOT NULL,
    model_used TEXT NOT NULL,
    output_path TEXT NOT NULL,
    provenance_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    generation_mode TEXT NOT NULL,
    network_used BOOLEAN NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_threed_assets_created_at ON threed_assets(created_at);
