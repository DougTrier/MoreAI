-- Migration 0256 — I7: Execution Debt Tracker
-- =============================================
-- Stores classified execution debt items produced by scanning
-- execution_traces (confidence, rework) and cli_commands (security paths).
-- The UNIQUE(source_id, debt_type) constraint makes the scan idempotent —
-- re-scanning never creates duplicate debt items.
-- Consumers: ExecutionDebtPanel (UI), I10 Patch Capsule (repair integration).

CREATE TABLE IF NOT EXISTS execution_debt (
    id              TEXT PRIMARY KEY,
    source_id       TEXT NOT NULL,
    source_table    TEXT NOT NULL DEFAULT 'execution_traces',
    risk_level      TEXT NOT NULL DEFAULT 'low' CHECK(risk_level IN ('low','medium','high','critical')),
    debt_type       TEXT NOT NULL CHECK(debt_type IN ('unverified','rework','low_confidence_model','security_path')),
    description     TEXT NOT NULL DEFAULT '',
    model_id        TEXT,
    task_type       TEXT,
    status          TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')),
    resolved_at     TEXT,
    resolution_note TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(source_id, debt_type)
);

CREATE INDEX IF NOT EXISTS idx_debt_status  ON execution_debt(status, risk_level, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_debt_risk    ON execution_debt(risk_level, status);
CREATE INDEX IF NOT EXISTS idx_debt_source  ON execution_debt(source_id);
