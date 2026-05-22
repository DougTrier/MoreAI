-- Migration 0266 — I10: Patch Capsule
-- Stores metadata about every generated repair capsule.
-- The actual files live in a repairs/ folder written by create_patch_capsule.
-- Status lifecycle: pending → applied → verified | rolled_back | dismissed
-- Repair memory is built by querying aggregate outcomes from this table.

CREATE TABLE IF NOT EXISTS patch_capsules (
    id              TEXT    PRIMARY KEY,
    capsule_path    TEXT    NOT NULL DEFAULT '',     -- relative: repairs/YYYY-MM-DD_HHMM_slug/
    error_signature TEXT    NOT NULL DEFAULT '',     -- SHA-256 of error_text|files_affected
    error_text      TEXT    NOT NULL DEFAULT '',
    root_cause      TEXT    NOT NULL DEFAULT '',
    risk_level      TEXT    NOT NULL DEFAULT 'low'
                    CHECK(risk_level IN ('low','medium','high','blocked')),
    files_affected  TEXT    NOT NULL DEFAULT '[]',   -- JSON array of file paths
    backup_hashes   TEXT    NOT NULL DEFAULT '{}',   -- JSON map: file_path → sha256
    patch_hash      TEXT    NOT NULL DEFAULT '',     -- SHA-256 of patch.diff content
    model_id        TEXT    NOT NULL DEFAULT '',     -- model that generated the patch
    debt_item_id    TEXT    NOT NULL DEFAULT '',     -- FK to execution_debt.id (if I7 spawned this)
    status          TEXT    NOT NULL DEFAULT 'pending'
                    CHECK(status IN ('pending','applied','verified','rolled_back','dismissed')),
    applied_at      TEXT    NOT NULL DEFAULT '',
    verified_at     TEXT    NOT NULL DEFAULT '',
    rolled_back_at  TEXT    NOT NULL DEFAULT '',
    outcome         TEXT    NOT NULL DEFAULT '',     -- pass|fail|partial (set when verified/rolled_back)
    created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_capsules_status
    ON patch_capsules(status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_capsules_sig
    ON patch_capsules(error_signature);

CREATE INDEX IF NOT EXISTS idx_capsules_debt
    ON patch_capsules(debt_item_id)
    WHERE debt_item_id != '';
