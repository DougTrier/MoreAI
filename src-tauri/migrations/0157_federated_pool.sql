-- Phase 6 Task 7C: Federated Execution & Knowledge Graph (Advanced Research)
-- Only activated when user explicitly opts in via federated_pool_enabled config.

CREATE TABLE IF NOT EXISTS federated_pool_config (
    id                      TEXT PRIMARY KEY DEFAULT 'default',
    enabled                 INTEGER NOT NULL DEFAULT 0,  -- Opt-in only
    differential_privacy    INTEGER NOT NULL DEFAULT 1,
    noise_epsilon           REAL NOT NULL DEFAULT 1.0,   -- DP epsilon budget
    noise_delta             REAL NOT NULL DEFAULT 1e-5,  -- DP delta budget
    min_trust_score         REAL NOT NULL DEFAULT 0.8,
    poisoning_threshold     REAL NOT NULL DEFAULT 0.3,   -- Block patterns above this
    provenance_required     INTEGER NOT NULL DEFAULT 1,
    created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

INSERT OR IGNORE INTO federated_pool_config (id) VALUES ('default');

CREATE TABLE IF NOT EXISTS federated_intelligence_submissions (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    source_node_id  TEXT NOT NULL,
    pattern_type    TEXT NOT NULL,
    -- anonymized pattern payload (differentially private noise applied)
    payload_hash    TEXT NOT NULL,
    trust_score     REAL NOT NULL DEFAULT 1.0,
    provenance_chain TEXT NOT NULL DEFAULT '[]',  -- JSON array of node IDs
    verified        INTEGER NOT NULL DEFAULT 0,
    poisoning_score REAL NOT NULL DEFAULT 0.0,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_fis_source  ON federated_intelligence_submissions(source_node_id);
CREATE INDEX IF NOT EXISTS idx_fis_type    ON federated_intelligence_submissions(pattern_type);
CREATE INDEX IF NOT EXISTS idx_fis_trust   ON federated_intelligence_submissions(trust_score);
