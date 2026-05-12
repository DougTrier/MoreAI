-- Phase 22 — Platform Intelligence & User Growth
-- =================================================

-- 22B: Model upgrade suggestions from catalog scans
CREATE TABLE IF NOT EXISTS model_suggestions (
    id          TEXT PRIMARY KEY,
    category    TEXT NOT NULL,
    current     TEXT,
    suggested   TEXT NOT NULL,
    reason      TEXT NOT NULL,
    source      TEXT NOT NULL DEFAULT 'openrouter',
    score       REAL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    dismissed   INTEGER NOT NULL DEFAULT 0
);

-- 22C: User progression milestones (singleton row, id always = 1)
CREATE TABLE IF NOT EXISTS user_progression (
    id              INTEGER PRIMARY KEY DEFAULT 1,
    chat_done       INTEGER NOT NULL DEFAULT 0,
    multimodel_done INTEGER NOT NULL DEFAULT 0,
    ide_done        INTEGER NOT NULL DEFAULT 0,
    skill_done      INTEGER NOT NULL DEFAULT 0,
    system_done     INTEGER NOT NULL DEFAULT 0,
    growth_done     INTEGER NOT NULL DEFAULT 0,
    feedback_done   INTEGER NOT NULL DEFAULT 0,
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO user_progression (id) VALUES (1);

-- 22D: Orchestra role assignments (4 fixed roles)
CREATE TABLE IF NOT EXISTS orchestra_roles (
    role       TEXT PRIMARY KEY,
    model_id   TEXT,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO orchestra_roles (role) VALUES ('researcher'),('writer'),('critic'),('publisher');

-- 22D: Orchestra run history
CREATE TABLE IF NOT EXISTS orchestra_runs (
    id         TEXT PRIMARY KEY,
    goal       TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'running',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_orch_runs_created ON orchestra_runs(created_at DESC);

-- 22D: Per-step output for each orchestra run
CREATE TABLE IF NOT EXISTS orchestra_steps (
    id             TEXT PRIMARY KEY,
    run_id         TEXT NOT NULL REFERENCES orchestra_runs(id) ON DELETE CASCADE,
    role           TEXT NOT NULL,
    step_index     INTEGER NOT NULL,
    output_summary TEXT NOT NULL,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_orch_steps_run ON orchestra_steps(run_id, step_index);
