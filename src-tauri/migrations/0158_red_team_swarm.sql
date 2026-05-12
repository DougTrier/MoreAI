-- Phase 6 Task 8: Autonomous Security Hardening (Red Team Swarm)
CREATE TABLE IF NOT EXISTS vulnerability_patterns (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    pattern_type    TEXT NOT NULL,
    -- injection|loop_bomb|data_exposure|privilege_escalation|resource_exhaustion|logic_drift
    pattern_key     TEXT NOT NULL UNIQUE,
    description     TEXT NOT NULL DEFAULT '',
    attack_vector   TEXT NOT NULL DEFAULT '',  -- The actual pattern/payload that triggered it
    severity        TEXT NOT NULL DEFAULT 'warning',  -- critical|error|warning
    discovery_method TEXT NOT NULL DEFAULT 'deterministic',  -- deterministic|llm_adversary
    confirmed_attack INTEGER NOT NULL DEFAULT 0,  -- 1 if this actually bypassed a check
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    last_seen_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS red_team_sweep_log (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    sweep_type      TEXT NOT NULL DEFAULT 'scheduled',
    outputs_scanned INTEGER NOT NULL DEFAULT 0,
    attacks_generated INTEGER NOT NULL DEFAULT 0,
    new_patterns_found INTEGER NOT NULL DEFAULT 0,
    duration_ms     INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_vp_type     ON vulnerability_patterns(pattern_type);
CREATE INDEX IF NOT EXISTS idx_vp_severity ON vulnerability_patterns(severity);
CREATE INDEX IF NOT EXISTS idx_vp_attack   ON vulnerability_patterns(confirmed_attack);
