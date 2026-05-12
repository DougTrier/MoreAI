-- 0026_skill_registry.sql
-- Compiled Skill artifact registry. One row per registered skill version.
-- The compiled_skill_json is the sealed, validated DAG artifact produced by
-- the Skill Builder Compiler (docs/contracts/skill-builder-compile-contract.md).
-- compilation_hash is the SHA-256 of canonical sorted-key JSON of the artifact —
-- locked in the Compile Contract. This table is NEVER subject to retention deletion.

CREATE TABLE IF NOT EXISTS skill_registry (
    skill_id                TEXT    PRIMARY KEY,           -- UUID assigned at compile time
    name                    TEXT    NOT NULL,
    description             TEXT,
    version                 TEXT    NOT NULL,              -- semver e.g. "1.0.0"
    status                  TEXT    NOT NULL DEFAULT 'registered'
                                    CHECK(status IN ('registered', 'deprecated')),
    compiled_skill_json     TEXT    NOT NULL,              -- full sealed JSON artifact
    compilation_hash        TEXT    NOT NULL UNIQUE,       -- SHA-256 of artifact (immutable)
    policy_snapshot_id      TEXT    NOT NULL,              -- policy version at compile time
    worker_registry_version TEXT    NOT NULL,              -- worker registry version at compile
    created_at              TEXT    NOT NULL,              -- ISO-8601
    deprecated_at           TEXT                          -- NULL until deprecated
);

CREATE INDEX IF NOT EXISTS idx_skill_registry_name    ON skill_registry(name);
CREATE INDEX IF NOT EXISTS idx_skill_registry_status  ON skill_registry(status);
