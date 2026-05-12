-- 0033_governance_policies.sql
-- Structured policy store for Phase 8 Governance-as-Data.
-- Each row is one loaded policy loaded from ~/.more_ai/governance/*.policy.json.
-- Policies are reloaded on app start and on-demand (Settings → Governance → Reload).
-- The file_hash detects file-level changes so the cache stays in sync.
-- class: 'static' (pre-flight, evaluated once) | 'dynamic' (per-step, evaluated at dispatch)
-- action: 'block' | 'warn' | 'require_approval' | 'reroute_to_local'

CREATE TABLE IF NOT EXISTS governance_policies (
    policy_id    TEXT PRIMARY KEY,                    -- from the JSON "id" field
    version      TEXT NOT NULL DEFAULT '1.0',
    class        TEXT NOT NULL
                 CHECK(class IN ('static', 'dynamic')),
    trigger_json TEXT NOT NULL,                       -- JSON: { event, condition, values }
    action       TEXT NOT NULL
                 CHECK(action IN ('block', 'warn', 'require_approval', 'reroute_to_local')),
    message      TEXT NOT NULL,
    applies_to_json TEXT,                             -- JSON: { source_class, worker_types, ... }
    description  TEXT,
    source_file  TEXT NOT NULL,                       -- full path to the .policy.json file
    file_hash    TEXT NOT NULL,                       -- SHA-256 of the source file
    loaded_at    TEXT NOT NULL,
    is_active    INTEGER NOT NULL DEFAULT 1           -- 0 = disabled by user
);

CREATE INDEX IF NOT EXISTS idx_gov_policies_class  ON governance_policies(class);
CREATE INDEX IF NOT EXISTS idx_gov_policies_active ON governance_policies(is_active);
