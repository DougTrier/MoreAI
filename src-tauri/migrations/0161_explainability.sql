-- Phase 6 Task 11: Operational Explainability (Comprehensibility Engine)
CREATE TABLE IF NOT EXISTS explainability_log (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    decision_id     TEXT NOT NULL,
    decision_type   TEXT NOT NULL,
    -- replay_skip|branch_throttle|confidence_decay|governance_tier_change|budget_extension|resource_block
    actor           TEXT NOT NULL DEFAULT 'system',
    justification   TEXT NOT NULL,  -- Human-readable reason
    evidence        TEXT NOT NULL DEFAULT '{}',  -- JSON: supporting data
    governance_tier TEXT NOT NULL DEFAULT 'standard',
    -- minimal|standard|elevated|maximum
    comprehensible  INTEGER NOT NULL DEFAULT 1,
    -- 0 = failed comprehensibility gate → defaulted to strictest tier
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS governance_audit_dashboard (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    period_start    TEXT NOT NULL,
    period_end      TEXT NOT NULL,
    total_decisions INTEGER NOT NULL DEFAULT 0,
    comprehensible  INTEGER NOT NULL DEFAULT 0,
    incomprehensible INTEGER NOT NULL DEFAULT 0,
    governance_tier_changes TEXT NOT NULL DEFAULT '{}',
    -- JSON: {minimal: n, standard: n, elevated: n, maximum: n}
    top_decision_types TEXT NOT NULL DEFAULT '[]',
    generated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_el_decision ON explainability_log(decision_id);
CREATE INDEX IF NOT EXISTS idx_el_type     ON explainability_log(decision_type);
CREATE INDEX IF NOT EXISTS idx_el_comp     ON explainability_log(comprehensible);
