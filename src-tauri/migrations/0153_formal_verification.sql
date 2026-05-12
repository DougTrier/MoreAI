-- Phase 6 Task 5: Formal Verification Gates
CREATE TABLE IF NOT EXISTS invariant_rules (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    name            TEXT NOT NULL UNIQUE,
    description     TEXT NOT NULL DEFAULT '',
    rule_type       TEXT NOT NULL DEFAULT 'forbidden_transition',
    -- rule_type: forbidden_transition|required_precondition|schema_constraint|privilege_check
    assertion_expr  TEXT NOT NULL,
    -- Human-readable logical assertion (e.g. "schema.DROP_COLUMN is forbidden")
    severity        TEXT NOT NULL DEFAULT 'block',
    -- block|warn|log
    is_active       INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS verification_results (
    id              TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
    run_id          TEXT NOT NULL,
    run_type        TEXT NOT NULL DEFAULT 'dag',
    -- dag|playbook|workflow|pipeline
    rule_id         TEXT NOT NULL,
    rule_name       TEXT NOT NULL,
    passed          INTEGER NOT NULL,   -- 1=pass, 0=fail
    severity        TEXT NOT NULL,
    violation_detail TEXT,
    checked_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_vr_run ON verification_results(run_id);
CREATE INDEX IF NOT EXISTS idx_vr_rule ON verification_results(rule_id);
CREATE INDEX IF NOT EXISTS idx_vr_passed ON verification_results(passed);
CREATE INDEX IF NOT EXISTS idx_ir_type ON invariant_rules(rule_type);
CREATE INDEX IF NOT EXISTS idx_ir_active ON invariant_rules(is_active);

-- Seed standard forbidden state transitions per ANTIGRAVITY.md
INSERT OR IGNORE INTO invariant_rules
    (id, name, description, rule_type, assertion_expr, severity)
VALUES
    ('seed-priv-esc',  'no_privilege_escalation',
     'Execution may not grant itself elevated permissions',
     'forbidden_transition',
     'action.type IN (''sudo'',''setuid'',''chmod_777'',''grant_admin'') IS FORBIDDEN',
     'block'),
    ('seed-mass-del',  'no_mass_deletion',
     'Batch deletes affecting more than 100 rows require explicit approval',
     'forbidden_transition',
     'action.type = ''delete'' AND action.row_count > 100 IS FORBIDDEN',
     'block'),
    ('seed-drop-col',  'no_schema_drop_column',
     'DROP COLUMN operations are forbidden without a migration guard',
     'schema_constraint',
     'sql.contains(''DROP COLUMN'') WITHOUT migration_guard IS FORBIDDEN',
     'block'),
    ('seed-drop-tbl',  'no_schema_drop_table',
     'DROP TABLE operations are always blocked in non-test environments',
     'schema_constraint',
     'sql.contains(''DROP TABLE'') IN env != ''test'' IS FORBIDDEN',
     'block'),
    ('seed-net-change', 'no_network_config_change',
     'Network configuration changes require an explicit intent nonce',
     'required_precondition',
     'action.type = ''network_config_change'' REQUIRES intent_nonce IS PRESENT',
     'block'),
    ('seed-exec-arb',  'no_arbitrary_exec',
     'Shell execution of arbitrary strings from external sources is forbidden',
     'privilege_check',
     'action.type = ''shell_exec'' AND action.source = ''external'' IS FORBIDDEN',
     'block'),
    ('seed-cred-log',  'no_credential_logging',
     'Token/password/secret values must never appear in execution logs',
     'schema_constraint',
     'log.content MATCHES /password|secret|token|api_key/ IS FORBIDDEN',
     'warn');
