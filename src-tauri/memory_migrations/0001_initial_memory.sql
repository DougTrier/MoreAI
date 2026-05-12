-- Task 1.1: Operational Memory Database Initialization
-- OMAIF Memory Layers

CREATE TABLE personal_workflow_memory (
    id TEXT PRIMARY KEY NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    confidence REAL NOT NULL,
    reinforcement_count INTEGER NOT NULL,
    last_reinforced_at TEXT NOT NULL,
    decay_rate REAL NOT NULL,
    provenance TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE project_memory (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    confidence REAL NOT NULL,
    governance_scope TEXT NOT NULL,
    provenance TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    team_id TEXT,
    transferable BOOLEAN DEFAULT 0,
    schema_version INTEGER DEFAULT 1
);

CREATE TABLE runtime_memory (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    expires_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE governance_memory (
    id TEXT PRIMARY KEY NOT NULL,
    rule_key TEXT NOT NULL,
    rule_value TEXT NOT NULL,
    tier TEXT NOT NULL, -- 'hard_constraint' | 'strong_preference' | 'weak_preference' | 'deprecated'
    locked BOOLEAN NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE code_brain (
    id TEXT PRIMARY KEY NOT NULL,
    problem_fingerprint TEXT NOT NULL,
    solution_id TEXT NOT NULL,
    outcome TEXT NOT NULL,
    governance_tags TEXT NOT NULL,
    language TEXT NOT NULL,
    architecture_type TEXT NOT NULL,
    success_metrics TEXT NOT NULL,
    confidence REAL NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE asset_memory (
    id TEXT PRIMARY KEY NOT NULL,
    asset_type TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    relationship_type TEXT NOT NULL,
    related_asset_id TEXT NOT NULL,
    confidence REAL NOT NULL,
    provenance TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE memory_audit_log (
    id TEXT PRIMARY KEY NOT NULL,
    operation TEXT NOT NULL, -- 'read' | 'write' | 'reinforce' | 'decay' | 'delete' | 'lock' | 'export'
    memory_table TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    actor TEXT NOT NULL, -- 'user' | 'agent' | 'system'
    previous_value TEXT,
    new_value TEXT,
    timestamp TEXT NOT NULL
);

CREATE TABLE memory_confidence_history (
    id TEXT PRIMARY KEY NOT NULL,
    memory_id TEXT NOT NULL,
    memory_table TEXT NOT NULL,
    confidence_before REAL NOT NULL,
    confidence_after REAL NOT NULL,
    reason TEXT NOT NULL,
    timestamp TEXT NOT NULL
);

-- APPEND-ONLY TRIGGER for memory_audit_log
CREATE TRIGGER prevent_audit_log_update
BEFORE UPDATE ON memory_audit_log
BEGIN
    SELECT RAISE(ABORT, 'memory_audit_log is append-only. Updates are not allowed.');
END;

CREATE TRIGGER prevent_audit_log_delete
BEFORE DELETE ON memory_audit_log
BEGIN
    SELECT RAISE(ABORT, 'memory_audit_log is append-only. Deletes are not allowed.');
END;
