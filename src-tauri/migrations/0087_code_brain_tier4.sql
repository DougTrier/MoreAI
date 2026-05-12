-- 25. Experimental Branch tracking
CREATE TABLE IF NOT EXISTS code_brain_experimental_branches (
    id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL UNIQUE,
    file_path TEXT NOT NULL,
    copy_count INTEGER DEFAULT 1,
    first_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    promoted_to_pattern BOOLEAN DEFAULT 0
);

-- 26. Variant Chain DAG
CREATE TABLE IF NOT EXISTS code_brain_variants (
    child_fingerprint TEXT PRIMARY KEY,
    parent_fingerprint TEXT NOT NULL,
    constraint_justification TEXT NOT NULL,
    author_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(parent_fingerprint) REFERENCES code_brain_solutions(fingerprint)
);
