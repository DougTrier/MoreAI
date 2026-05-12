-- Phase 34: Adversarial Security Swarm
-- Stores security reports produced by the deterministic adversary layer.

CREATE TABLE IF NOT EXISTS security_reports (
    id           TEXT PRIMARY KEY,
    session_id   TEXT,                           -- linked session / run (optional)
    content_hash TEXT NOT NULL,                  -- SHA-256(audited content)
    content_type TEXT NOT NULL DEFAULT 'text',   -- 'code' | 'plan' | 'query' | 'text' | 'config'
    verdict      TEXT NOT NULL DEFAULT 'pass',   -- 'pass' | 'hold' | 'reject'
    blocking_count INTEGER NOT NULL DEFAULT 0,
    warning_count  INTEGER NOT NULL DEFAULT 0,
    report_json  TEXT NOT NULL,                  -- full SecurityReport as JSON
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_security_reports_session ON security_reports(session_id);
CREATE INDEX IF NOT EXISTS idx_security_reports_verdict ON security_reports(verdict);
CREATE INDEX IF NOT EXISTS idx_security_reports_time    ON security_reports(created_at DESC);
