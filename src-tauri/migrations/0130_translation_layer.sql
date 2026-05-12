CREATE TABLE IF NOT EXISTS logic_registry (
    logic_id     TEXT    PRIMARY KEY,
    domain       TEXT    NOT NULL,
    name         TEXT    NOT NULL,
    version      TEXT    NOT NULL DEFAULT 'v1',
    status       TEXT    NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','deprecated')),
    canonical_ir TEXT    NOT NULL,
    approved_at  TEXT,
    approved_by  TEXT,
    deprecated_by TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS language_implementations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    logic_id    TEXT    NOT NULL REFERENCES logic_registry(logic_id),
    language    TEXT    NOT NULL,
    source_code TEXT    NOT NULL,
    hash        TEXT    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(logic_id, language)
);

CREATE TABLE IF NOT EXISTS logic_test_cases (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    logic_id         TEXT    NOT NULL REFERENCES logic_registry(logic_id),
    label            TEXT    NOT NULL,
    input_json       TEXT    NOT NULL,
    expected_output  TEXT    NOT NULL,
    language         TEXT,
    created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS validation_runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    logic_id    TEXT    NOT NULL REFERENCES logic_registry(logic_id),
    round       INTEGER NOT NULL CHECK(round IN (1,2,3)),
    result      TEXT    NOT NULL CHECK(result IN ('pass','fail','pending')),
    notes       TEXT,
    run_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS failure_memory (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    logic_id       TEXT    NOT NULL,
    language       TEXT    NOT NULL,
    failure_type   TEXT    NOT NULL,
    failure_detail TEXT    NOT NULL,
    recorded_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_logic_registry_domain    ON logic_registry(domain, status);
CREATE INDEX IF NOT EXISTS idx_lang_impl_logic          ON language_implementations(logic_id);
CREATE INDEX IF NOT EXISTS idx_test_cases_logic         ON logic_test_cases(logic_id);
CREATE INDEX IF NOT EXISTS idx_validation_runs_logic    ON validation_runs(logic_id, round);
