-- Phase 6 Task 4: Deterministic Replay Sandbox
CREATE TABLE IF NOT EXISTS replay_scenarios (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    source_run_id   TEXT NOT NULL,
    run_type        TEXT NOT NULL DEFAULT 'workflow',  -- workflow|swarm|pipeline|session
    status          TEXT NOT NULL DEFAULT 'pending',   -- pending|running|completed|failed
    temperature_delta REAL NOT NULL DEFAULT 0.1,
    replay_count    INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    completed_at    TEXT
);

CREATE TABLE IF NOT EXISTS replay_step_results (
    id                  TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    replay_id           TEXT NOT NULL,
    step_id             TEXT NOT NULL,
    step_type           TEXT NOT NULL,
    original_output_hash TEXT NOT NULL,
    replay_output_hash   TEXT,
    is_deterministic    INTEGER,     -- NULL=pending, 1=stable, 0=non-deterministic
    variance_score      REAL NOT NULL DEFAULT 0.0,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Aggregated non-determinism patterns (Task 4.4)
CREATE TABLE IF NOT EXISTS nondeterministic_patterns (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    step_type       TEXT NOT NULL,
    pattern_key     TEXT NOT NULL UNIQUE,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    variance_score  REAL NOT NULL DEFAULT 0.5,
    flagged_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    last_seen_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_replay_source ON replay_scenarios(source_run_id);
CREATE INDEX IF NOT EXISTS idx_replay_status ON replay_scenarios(status);
CREATE INDEX IF NOT EXISTS idx_rsr_replay ON replay_step_results(replay_id);
CREATE INDEX IF NOT EXISTS idx_rsr_det ON replay_step_results(is_deterministic);
CREATE INDEX IF NOT EXISTS idx_ndp_type ON nondeterministic_patterns(step_type);
