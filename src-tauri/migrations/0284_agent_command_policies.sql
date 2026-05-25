-- ARCH-001: Full Agent Command Policy Engine
-- Replaces the static AGENT_CMD_DENYLIST with a DB-backed, deny-by-default policy table.
-- Action values: 'allow' | 'deny' | 'require_approval'
-- actor_scope: 'all' (reserved for future per-agent scoping)
-- audit_chain: 1 = write to audit chain on match, 0 = silent

CREATE TABLE IF NOT EXISTS agent_command_policies (
    id              TEXT PRIMARY KEY,
    command_pattern TEXT NOT NULL,
    action          TEXT NOT NULL CHECK(action IN ('allow','deny','require_approval')),
    actor_scope     TEXT NOT NULL DEFAULT 'all',
    reason          TEXT NOT NULL DEFAULT '',
    audit_chain     INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_cmd_policies_pattern ON agent_command_policies(command_pattern);

-- Default seed: deny-all wildcard (lowest precedence via ORDER BY specificity)
INSERT OR IGNORE INTO agent_command_policies (id, command_pattern, action, actor_scope, reason, audit_chain, created_at, updated_at)
VALUES
    ('policy-default-deny',  '*',          'deny',             'all', 'Default deny-all policy', 1, datetime('now'), datetime('now')),
    ('policy-allow-git-st',  'git status', 'allow',            'all', 'Safe read-only git command', 0, datetime('now'), datetime('now')),
    ('policy-allow-git-log', 'git log *',  'allow',            'all', 'Safe read-only git command', 0, datetime('now'), datetime('now')),
    ('policy-allow-git-dif', 'git diff *', 'allow',            'all', 'Safe read-only git command', 0, datetime('now'), datetime('now')),
    ('policy-allow-cargo-ch','cargo check','allow',            'all', 'Safe Rust build check', 0, datetime('now'), datetime('now')),
    ('policy-allow-cargo-cl','cargo clippy','allow',           'all', 'Safe Rust lint check', 0, datetime('now'), datetime('now')),
    ('policy-allow-ls',      'ls *',       'allow',            'all', 'Safe directory listing', 0, datetime('now'), datetime('now')),
    ('policy-allow-ls-bare', 'ls',         'allow',            'all', 'Safe directory listing', 0, datetime('now'), datetime('now')),
    ('policy-allow-pwd',     'pwd',        'allow',            'all', 'Safe path query', 0, datetime('now'), datetime('now')),
    ('policy-allow-echo',    'echo *',     'allow',            'all', 'Safe echo output', 0, datetime('now'), datetime('now')),
    ('policy-approve-cat',   'cat *',      'require_approval', 'all', 'File read — requires user approval', 1, datetime('now'), datetime('now'));
