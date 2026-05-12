-- Migration 0136: Dynamic Role Hash Protocol

CREATE TABLE IF NOT EXISTS role_library (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    capability_tags TEXT NOT NULL, -- JSON array
    min_context_window INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS role_manifest (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    roles TEXT NOT NULL, -- JSON array of role names or IDs
    confidence REAL NOT NULL,
    locked_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_role_manifest_session ON role_manifest(session_id);

-- Seed Canonical Roles
INSERT INTO role_library (id, name, description, capability_tags, min_context_window) VALUES
('role_ir_arch', 'IR Architect', 'universal IR schema, translation contracts, scope gating', '["architecture", "schema", "contracts"]', 32000),
('role_lang_front', 'Language Frontend', 'parsers, AST adapters, source normalizers', '["parsing", "ast", "adapters"]', 16000),
('role_semantic_map', 'Semantic Mapper', 'type systems, memory models, behavior preservation', '["types", "memory", "semantics"]', 32000),
('role_code_gen', 'Code Generator', 'emit idiomatic target code, formatters, runtime shims', '["generation", "formatting", "shims"]', 64000),
('role_verifier', 'Verifier / Red Team', 'differential testing, fuzzing, confidence scoring, security', '["testing", "fuzzing", "security"]', 128000),
('role_orchestrator', 'Orchestrator', 'CLI/API surface, docs, pipeline coordination', '["cli", "api", "docs", "pipeline"]', 16000)
ON CONFLICT DO NOTHING;
