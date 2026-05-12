-- Phase 6 Task 2: Self-Optimizing YAML Playbooks
CREATE TABLE IF NOT EXISTS playbooks (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    name            TEXT NOT NULL,
    version         TEXT NOT NULL DEFAULT '1.0',
    description     TEXT,
    yaml_content    TEXT NOT NULL,
    checksum        TEXT NOT NULL,
    is_optimized    INTEGER NOT NULL DEFAULT 0,
    original_id     TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS playbook_runs (
    id                  TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    playbook_id         TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'pending',
    started_at          TEXT,
    completed_at        TEXT,
    step_results_json   TEXT NOT NULL DEFAULT '{}',
    error               TEXT,
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_playbooks_name      ON playbooks(name);
CREATE INDEX IF NOT EXISTS idx_playbook_runs_pb    ON playbook_runs(playbook_id);
CREATE INDEX IF NOT EXISTS idx_playbook_runs_stat  ON playbook_runs(status);
