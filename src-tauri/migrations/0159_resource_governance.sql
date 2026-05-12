-- Phase 6 Task 9: Deterministic Resource Governance
CREATE TABLE IF NOT EXISTS resource_quotas (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    scope           TEXT NOT NULL UNIQUE,
    -- global|agent_type:{type}|session:{id}|phase:{name}
    max_vram_mb     INTEGER NOT NULL DEFAULT 8192,
    max_ram_mb      INTEGER NOT NULL DEFAULT 16384,
    max_cpu_pct     REAL NOT NULL DEFAULT 80.0,
    max_concurrent  INTEGER NOT NULL DEFAULT 4,
    throttle_at_vram_pct REAL NOT NULL DEFAULT 90.0,
    throttle_model  TEXT NOT NULL DEFAULT 'auto',
    -- auto = route to smallest available model
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS resource_snapshots (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    vram_used_mb    REAL NOT NULL DEFAULT 0.0,
    vram_total_mb   REAL NOT NULL DEFAULT 0.0,
    ram_used_mb     REAL NOT NULL DEFAULT 0.0,
    ram_total_mb    REAL NOT NULL DEFAULT 0.0,
    cpu_pct         REAL NOT NULL DEFAULT 0.0,
    active_agents   INTEGER NOT NULL DEFAULT 0,
    throttle_active INTEGER NOT NULL DEFAULT 0,
    throttle_reason TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Seed global default quota
INSERT OR IGNORE INTO resource_quotas (id, scope) VALUES ('default-global', 'global');

CREATE INDEX IF NOT EXISTS idx_rs_created ON resource_snapshots(created_at);
