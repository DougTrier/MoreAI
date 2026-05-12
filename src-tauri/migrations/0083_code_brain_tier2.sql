-- 10. Failure taxonomy schema
CREATE TABLE IF NOT EXISTS code_brain_failures (
    id TEXT PRIMARY KEY,
    pattern_fingerprint TEXT NOT NULL,
    -- 9. Proof-of-Failure Layer JSON: { pattern_id, environment, repro_case, status }
    proof_of_failure_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'UNVERIFIED', -- 'UNVERIFIED', 'IMPLEMENTATION_ERROR', 'VERIFIED_PATTERN_FLAW'
    
    -- 10. Taxonomy
    error_type TEXT NOT NULL,
    context_framework TEXT,
    context_bundler TEXT,
    symptom TEXT,
    frequency INTEGER DEFAULT 1,
    workaround TEXT,
    
    -- 11. Failure Outcome Transparency
    resolution_method TEXT, -- 'added missing dep', 'switched pattern', 'downgraded dependency', 'unknown'
    
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 12. Velocity Metric & 14. Zero-Knowledge Telemetry fields
-- We add these to code_brain_solutions via ALTER TABLE or just assume they are tracked via usage logs.
-- Let's create a usage log to easily calculate 30-day velocity metrics.
CREATE TABLE IF NOT EXISTS code_brain_usage_logs (
    id TEXT PRIMARY KEY,
    pattern_fingerprint TEXT NOT NULL,
    outcome TEXT NOT NULL, -- 'SUCCESS', 'PARTIAL', 'FAILURE'
    failure_cause TEXT, -- 'timing', 'memory leak', 'edge case', 'performance', 'other'
    resolution_text TEXT,
    telemetry_opt_in BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
