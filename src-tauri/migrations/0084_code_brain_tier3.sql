-- 17. Two-tier classification engine

-- Tier 1: automated heuristic rules (regex/substring → predicted category)
CREATE TABLE IF NOT EXISTS code_brain_heuristic_rules (
    id TEXT PRIMARY KEY,
    pattern TEXT NOT NULL,           -- substring or regex to match against error text
    is_regex INTEGER NOT NULL DEFAULT 0,
    category TEXT NOT NULL,          -- e.g. 'MISSING_DEPENDENCY', 'INFINITE_RENDER'
    subcategory TEXT,
    confidence_initial REAL NOT NULL DEFAULT 0.7,
    match_count INTEGER DEFAULT 0,
    correction_count INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Tier 2: developer confirm/correct events per failure
CREATE TABLE IF NOT EXISTS code_brain_community_classifications (
    id TEXT PRIMARY KEY,
    failure_id TEXT NOT NULL,        -- FK → code_brain_failures.id
    contributor_session TEXT NOT NULL,
    predicted_category TEXT NOT NULL,
    confirmed_category TEXT NOT NULL, -- same as predicted on CONFIRM, different on CORRECT
    action TEXT NOT NULL CHECK(action IN ('CONFIRM', 'CORRECT')),
    domain TEXT NOT NULL DEFAULT 'general',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 18. Domain-scoped Bayesian credibility weights
CREATE TABLE IF NOT EXISTS code_brain_domain_credibility (
    id TEXT PRIMARY KEY,
    contributor_session TEXT NOT NULL,
    domain TEXT NOT NULL,
    credibility_weight REAL NOT NULL DEFAULT 0.5, -- posterior, capped at 0.35 total influence
    correct_count INTEGER DEFAULT 0,
    incorrect_count INTEGER DEFAULT 0,
    exploration_bonus REAL DEFAULT 0.1, -- fades as contributor matures
    last_activity DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(contributor_session, domain)
);

-- 19. Adversarial Multi-Model Verification runs
CREATE TABLE IF NOT EXISTS code_brain_verification_runs (
    id TEXT PRIMARY KEY,
    pattern_fingerprint TEXT NOT NULL,
    researcher_verdict TEXT,         -- JSON: { model, classification, rationale }
    critic_verdict TEXT,
    adversary_verdict TEXT,
    consensus_reached INTEGER DEFAULT 0,
    is_deadlock INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'RUNNING', 'CONSENSUS', 'DEADLOCK')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 20. Wikipedia provenance model
CREATE TABLE IF NOT EXISTS code_brain_provenance (
    id TEXT PRIMARY KEY,
    pattern_fingerprint TEXT NOT NULL,
    source_url TEXT,
    source_title TEXT,
    source_type TEXT CHECK(source_type IN ('RFC', 'GITHUB_ISSUE', 'BLOG', 'SPEC', 'DISCUSSION', 'OTHER')),
    quality_class TEXT NOT NULL DEFAULT 'C' CHECK(quality_class IN ('A', 'B', 'C')),
    dispute_flag INTEGER DEFAULT 0,
    dispute_notes TEXT,
    change_events TEXT,              -- JSON array of { ts, actor_session, change_summary }
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 22. Shapley-lite contribution credits
CREATE TABLE IF NOT EXISTS code_brain_contribution_credits (
    id TEXT PRIMARY KEY,
    resolution_id TEXT NOT NULL,     -- logical ID for the resolved pattern event
    contributor_session TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('reporter', 'classifier', 'repro_provider', 'solver')),
    credit_share REAL NOT NULL,      -- reporter=0.4, classifier=0.3, repro_provider=0.2, solver=0.1
    domain TEXT NOT NULL DEFAULT 'general',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Seed 8 default heuristic rules (Feature 17, Tier 1 baseline)
INSERT OR IGNORE INTO code_brain_heuristic_rules (id, pattern, is_regex, category, subcategory, confidence_initial) VALUES
('rule_001', 'Cannot find module', 0, 'MISSING_DEPENDENCY', 'import_resolution', 0.85),
('rule_002', 'Maximum update depth exceeded', 0, 'INFINITE_RENDER', 'react_state_loop', 0.90),
('rule_003', 'Can''t perform a React state update on an unmounted component', 0, 'MEMORY_LEAK', 'missing_cleanup', 0.88),
('rule_004', 'race condition', 0, 'RACE_CONDITION', 'async_timing', 0.70),
('rule_005', 'ECONNREFUSED', 0, 'NETWORK_ERROR', 'connection_refused', 0.80),
('rule_006', 'is not a function', 0, 'TYPE_ERROR', 'undefined_call', 0.75),
('rule_007', 'useEffect.*async', 1, 'ASYNC_EFFECT', 'missing_abort_controller', 0.72),
('rule_008', 'borrow.*does not live long enough', 0, 'RUST_BORROW', 'lifetime_error', 0.92);
