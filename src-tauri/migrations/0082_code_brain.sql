-- 1. Code Brain Solutions Cache (Frequency-weighted solution cache + Lifecycle + Three-layer truth)
CREATE TABLE IF NOT EXISTS code_brain_solutions (
    id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL UNIQUE, -- Hash of the problem or semantic footprint
    solution_code TEXT NOT NULL,
    
    -- Frequency & Confidence Weights
    hit_count INTEGER DEFAULT 1,
    confidence_weight REAL DEFAULT 1.0,
    
    -- Lifecycle state: ACTIVE, DECAYING, ARCHIVED, DEPRECATED
    lifecycle_state TEXT DEFAULT 'ACTIVE',
    
    -- Three-layer architecture
    truth_layer_immutable_id TEXT, -- Points to an audit log or immutable genesis record
    recommendation_score REAL DEFAULT 0.0,
    discourse_summary TEXT, -- Transparent evidence/notes for the user
    
    -- Dependency matching for obsolescence triggers
    associated_dependencies TEXT, -- JSON array of {"package": "react", "version": "18.2.0"}
    
    -- 7. Trade-off Matrix dimensions (0.0 to 10.0 scale)
    tradeoff_simplicity REAL DEFAULT 5.0,
    tradeoff_robustness REAL DEFAULT 5.0,
    tradeoff_bundle_size REAL DEFAULT 5.0,
    tradeoff_dx REAL DEFAULT 5.0,
    tradeoff_type_safety REAL DEFAULT 5.0,
    tradeoff_testability REAL DEFAULT 5.0,
    
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 3. Project DNA Profiling
CREATE TABLE IF NOT EXISTS project_dna_profiles (
    id TEXT PRIMARY KEY,
    project_path TEXT NOT NULL UNIQUE,
    primary_framework TEXT,
    language TEXT,
    package_versions TEXT, -- JSON dictionary of all dependencies
    dominant_patterns TEXT, -- JSON array of detected architectural patterns
    last_scanned_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
