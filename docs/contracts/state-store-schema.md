# State Store Schema Contract — v1.0.0

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

> **Status:** Locked — v1.0.0 approved 2026-05-03
> This document specifies the SQLite schema, migration rules, hash field definitions, caching rules, lineage queries, and retention policy for the More AI by Trier OS State Store.

---

## Purpose

The State Store is a SQLite database (using sqlx in the Rust backend) that serves as the single source of truth for all execution history, compiled skill artifacts, context objects, and audit records. It enforces the conditional checkpoint rule ("Only verified state can advance"), enables the Asset Provenance Lineage Graph, and provides the foundation for the Transparency Panel and Execution Intelligence Layer.

---

## Section 1 — Table Definitions

All tables use TEXT for UUIDs. All timestamps are ISO-8601 TEXT (`YYYY-MM-DDTHH:MM:SSZ`). SQLite boolean is stored as INTEGER (0/1). Foreign keys are enforced (`foreign_keys = ON` set at pool init in `db.rs`).

### `skill_registry` — Migration 0026

Compiled Skill artifact registry. One row per registered skill version. **Never subject to retention deletion.**

```sql
CREATE TABLE IF NOT EXISTS skill_registry (
    skill_id                TEXT    PRIMARY KEY,
    name                    TEXT    NOT NULL,
    description             TEXT,
    version                 TEXT    NOT NULL,
    status                  TEXT    NOT NULL DEFAULT 'registered'
                                    CHECK(status IN ('registered', 'deprecated')),
    compiled_skill_json     TEXT    NOT NULL,
    compilation_hash        TEXT    NOT NULL UNIQUE,
    policy_snapshot_id      TEXT    NOT NULL,
    worker_registry_version TEXT    NOT NULL,
    created_at              TEXT    NOT NULL,
    deprecated_at           TEXT
);

CREATE INDEX IF NOT EXISTS idx_skill_registry_name   ON skill_registry(name);
CREATE INDEX IF NOT EXISTS idx_skill_registry_status ON skill_registry(status);
```

Column rationale:
- `compiled_skill_json` — the full sealed JSON artifact (NOT NULL: a registry entry without an artifact is meaningless)
- `compilation_hash` — SHA-256 of the artifact; UNIQUE enforces no duplicate compilations
- `deprecated_at` — NULL until deprecated; allows soft-delete while preserving history
- `description` — nullable; not all skills have a description at compile time

---

### `workflow_runs` — Migration 0027

One row per skill execution. Top-level execution record.

```sql
CREATE TABLE IF NOT EXISTS workflow_runs (
    run_id                   TEXT     PRIMARY KEY,
    skill_id                 TEXT     NOT NULL
                                      REFERENCES skill_registry(skill_id),
    triggered_by             TEXT     NOT NULL
                                      CHECK(triggered_by IN ('user', 'scheduler', 'swarm')),
    status                   TEXT     NOT NULL DEFAULT 'running'
                                      CHECK(status IN ('running', 'complete', 'failed', 'cancelled')),
    execution_profile        TEXT     NOT NULL DEFAULT 'balanced'
                                      CHECK(execution_profile IN ('fastest', 'cheapest', 'highest_quality', 'private_first', 'balanced')),
    compilation_hash         TEXT     NOT NULL,
    governance_hash          TEXT,
    model_versions_json      TEXT,
    model_fingerprint_hash   TEXT,
    confidence_manifest_json TEXT,
    cost_cents_actual        INTEGER,
    created_at               TEXT     NOT NULL,
    updated_at               TEXT
);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_skill_id   ON workflow_runs(skill_id);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_status     ON workflow_runs(status);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_created_at ON workflow_runs(created_at);
```

Column rationale:
- `governance_hash` — nullable; filled after policy pre-flight, not at INSERT time
- `model_versions_json` — nullable; filled when run completes (model selection happens during execution)
- `model_fingerprint_hash` — SHA-256 of `model_versions_json`; enables comparability check for Confidence Score delta
- `confidence_manifest_json` — nullable; filled on completion by Phase 24D
- `execution_profile` — maps to UX-9 Execution Priority Profile; 'balanced' is the V1 default

---

### `workflow_run_steps` — Migration 0028

One row per step per run. Tracks the full step lifecycle.

```sql
CREATE TABLE IF NOT EXISTS workflow_run_steps (
    id           INTEGER  PRIMARY KEY AUTOINCREMENT,
    run_id       TEXT     NOT NULL
                          REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
    step_id      TEXT     NOT NULL,
    status       TEXT     NOT NULL DEFAULT 'pending'
                          CHECK(status IN ('pending', 'running', 'complete', 'failed', 'retrying', 'blocked', 'skipped')),
    created_at   TEXT     NOT NULL,
    started_at   TEXT,
    completed_at TEXT,
    input_hash   TEXT,
    output_hash  TEXT,
    output_ref   TEXT,
    error_json   TEXT,
    retry_count  INTEGER  NOT NULL DEFAULT 0,
    skip_reason  TEXT,
    from_cache   INTEGER  NOT NULL DEFAULT 0,

    UNIQUE(run_id, step_id)
);

CREATE INDEX IF NOT EXISTS idx_wrs_run_id     ON workflow_run_steps(run_id);
CREATE INDEX IF NOT EXISTS idx_wrs_status     ON workflow_run_steps(run_id, status);
CREATE INDEX IF NOT EXISTS idx_wrs_input_hash ON workflow_run_steps(input_hash);
```

Column rationale:
- `id INTEGER AUTOINCREMENT` — surrogate PK for join performance; logical identity is `UNIQUE(run_id, step_id)`
- `output_hash` / `output_ref` — written ONLY on checkpoint (quality gate PASS); NULL when step is failed or pending
- `error_json` — JSON object `{code, message, score?, min_score?}`; richer than a plain TEXT column
- `from_cache` — INTEGER boolean; `1` = Transparency Panel shows [cached]
- `skip_reason` — NULL unless status = 'skipped'
- `input_hash` index — powers cache lookup query (Section 4)

---

### `workflow_run_artifacts` — Migration 0029

Output artifacts produced by steps. Written before quality gate evaluation.

```sql
CREATE TABLE IF NOT EXISTS workflow_run_artifacts (
    artifact_id         TEXT    PRIMARY KEY,
    run_id              TEXT    NOT NULL
                                REFERENCES workflow_runs(run_id) ON DELETE CASCADE,
    step_id             TEXT    NOT NULL,
    artifact_key        TEXT    NOT NULL,
    file_path           TEXT,
    size_bytes          INTEGER,
    output_hash         TEXT    NOT NULL,
    artifact_status     TEXT    NOT NULL DEFAULT 'active'
                                CHECK(artifact_status IN ('active', 'failed')),
    parent_artifact_ids TEXT    NOT NULL DEFAULT '[]',
    created_at          TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wra_run_id      ON workflow_run_artifacts(run_id);
CREATE INDEX IF NOT EXISTS idx_wra_step        ON workflow_run_artifacts(run_id, step_id);
CREATE INDEX IF NOT EXISTS idx_wra_output_hash ON workflow_run_artifacts(output_hash);
```

Column rationale:
- `artifact_status = 'failed'` — non-idempotent steps that fail keep their partial artifact for lineage tracing; `output_ref` in `workflow_run_steps` is NOT populated for failed artifacts, so downstream steps cannot consume them
- `parent_artifact_ids` — JSON array of `artifact_id` strings; powers the Lineage Graph recursive query (Section 5)
- `file_path` / `size_bytes` — nullable; some artifacts are URIs, not local files
- No FK to `workflow_run_steps` on `(run_id, step_id)` — artifacts can exist for steps in mid-lifecycle; CASCADE on `workflow_runs` is sufficient

---

### `intent_log` — Migration 0030

Pre-dispatch intent entries. One row per dispatch attempt (retries add new rows).

```sql
CREATE TABLE IF NOT EXISTS intent_log (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id               TEXT    NOT NULL,
    step_id              TEXT    NOT NULL,
    timestamp            TEXT    NOT NULL,
    status               TEXT    NOT NULL
                                 CHECK(status IN ('about_to_do', 'blocked_from_doing', 'user_override')),
    about_to_do_json     TEXT    NOT NULL,
    allowed_to_do_json   TEXT    NOT NULL,
    blocked_reason_json  TEXT,
    override_json        TEXT
);

CREATE INDEX IF NOT EXISTS idx_intent_run_step ON intent_log(run_id, step_id);
CREATE INDEX IF NOT EXISTS idx_intent_run_id   ON intent_log(run_id);
```

Column rationale:
- **No FK to `workflow_run_steps`** — the intent log is an audit record that must survive even if a run is deleted. It is not subject to retention CASCADE (see Section 6).
- `id INTEGER AUTOINCREMENT` — natural audit ordering by insertion; one row per attempt means retries are individually recorded
- `blocked_reason_json` — NULL when `status = 'about_to_do'`; `{rule, explanation}` when blocked
- `override_json` — NULL unless `status = 'user_override'`; records the full governance override payload

---

### `context_registry` — Migration 0031

Context objects injected into skill executions at runtime. Three built-in types in V1.

```sql
CREATE TABLE IF NOT EXISTS context_registry (
    context_id   TEXT    PRIMARY KEY,
    context_type TEXT    NOT NULL
                         CHECK(context_type IN ('brand_profile', 'session_summary', 'audience_profile', 'performance_signal')),
    name         TEXT    NOT NULL,
    data_json    TEXT    NOT NULL,
    session_id   TEXT    REFERENCES sessions(id),
    created_at   TEXT    NOT NULL,
    updated_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_context_type       ON context_registry(context_type);
CREATE INDEX IF NOT EXISTS idx_context_session_id ON context_registry(session_id);
```

Column rationale:
- `session_id` — FK to the existing `sessions` table (migration 0002); non-NULL only for `session_summary` rows; NULL for brand/audience/performance types
- `data_json` — the full context payload; not split into columns because schema varies by type
- `updated_at` — nullable; populated on first mutation. Absence means object has never been modified.
- `performance_signal` type is reserved for Phase 20 (Model Intelligence) but defined now to avoid a schema migration

---

### Existing tables (referenced, not redefined)

The following tables were defined in migrations 0001–0025 and are referenced by the State Store schema:

| Table | Migration | Purpose |
|-------|-----------|---------|
| `sessions` | 0002 | Chat sessions — FK target for `context_registry.session_id` |
| `session_responses` | 0003 | Chat response records |
| `models` | 0001 | Model registry |
| `campaigns` | 0025 | Campaign execution records |

---

## Section 2 — Hash Fields Specification

All hashes use **SHA-256**. Before hashing any JSON value, it must be serialized to canonical form: alphabetically sorted keys, no extraneous whitespace. This is implemented in Rust as:

```rust
let sorted: BTreeMap<_, _> = obj.iter().collect();
let canonical = serde_json::to_string(&sorted)?;
let hash = hex::encode(Sha256::digest(canonical.as_bytes()));
```

| Field | Table | What is hashed |
|-------|-------|---------------|
| `input_hash` | `workflow_run_steps` | Canonical sorted-key JSON of `{action, inputs}` — action name is included so the same inputs to a different action do not produce a cache hit |
| `output_hash` | `workflow_run_artifacts` | Raw bytes of the output artifact file; for text/JSON outputs, the UTF-8 byte representation |
| `compilation_hash` | `skill_registry` | Defined in Compile Contract v1.0.0 — SHA-256 of canonical sorted-key JSON of the compiled skill artifact |
| `governance_hash` | `workflow_runs` | SHA-256 of canonical sorted-key JSON of `{policy_snapshot_id, execution_profile, triggered_by, created_at}` — proves what policies governed this run |
| `model_fingerprint_hash` | `workflow_runs` | SHA-256 of canonical sorted-key JSON of `model_versions_json` — enables single equality check for run comparability in Confidence Score delta |

---

## Section 3 — Conditional Checkpoint Rule (SQL Implementation)

"Only verified state can advance." — ROADMAP Phase 11B

**Writing a checkpoint (quality gate PASS):**
```sql
UPDATE workflow_run_steps
SET   status = 'complete',
      completed_at = ?,         -- ISO-8601 timestamp
      output_hash  = ?,         -- SHA-256 of artifact
      output_ref   = ?          -- path/URI to artifact
WHERE run_id = ? AND step_id = ?;
```

**Fields NOT written on quality gate FAIL** — `output_hash` and `output_ref` remain NULL:
```sql
UPDATE workflow_run_steps
SET   status      = 'failed',
      completed_at = ?,
      error_json  = ?           -- {code, message, score, min_score}
WHERE run_id = ? AND step_id = ?;
```

**Run status progression:**
```sql
-- Finalize to 'complete' when all steps are terminal and none failed
UPDATE workflow_runs SET status = 'complete', updated_at = ? WHERE run_id = ?;

-- Finalize to 'failed' when any required step hard-failed
UPDATE workflow_runs SET status = 'failed',   updated_at = ? WHERE run_id = ?;
```

**Resuming from last checkpoint:**
The Executor queries for all steps that are still pending or in a resumable failed state, with all their dependencies complete:

```sql
-- Load all step statuses for a run
SELECT step_id, status, output_ref, output_hash
FROM   workflow_run_steps
WHERE  run_id = ?;

-- Steps to re-queue: those whose dependency step_ids all have status='complete'
-- Dependency resolution is done in the Rust executor loop (DAG is in compiled_skill_json).
-- Before feeding output_ref to a downstream step, validate the file still exists:
-- If file missing → transition step to 'failed' with reason 'checkpoint_artifact_missing'
```

---

## Section 4 — Caching Rules (SQL Implementation)

Only `idempotent` steps are eligible for cache hits. `non_idempotent` steps always re-execute.

**Cache lookup** — run before intent log write for idempotent steps:
```sql
SELECT output_ref, output_hash
FROM   workflow_run_steps
WHERE  step_id    = ?       -- same action name is encoded in input_hash via Section 2
  AND  input_hash = ?
  AND  status     = 'complete'
ORDER BY completed_at DESC
LIMIT 1;
```

**Cache hit validity:** If a row is returned, the Executor validates that `output_ref` still exists on disk (for file-path refs). If missing, the row is ignored and execution proceeds normally — this is a stale cache, not an error.

**Recording a cache hit:**
```sql
UPDATE workflow_run_steps
SET   status      = 'complete',
      completed_at = ?,
      output_hash  = ?,
      output_ref   = ?,
      from_cache   = 1        -- INTEGER boolean; Transparency Panel shows [cached]
WHERE run_id = ? AND step_id = ?;
```

**No new artifact row is written on a cache hit** — the artifact already exists in `workflow_run_artifacts` from the original run. The Transparency Panel reads `from_cache = 1` to annotate the step.

---

## Section 5 — Lineage Graph Queries

Phase 24C (Asset Provenance / Lineage Graph). All queries run against the `workflow_run_artifacts` table using the `parent_artifact_ids` JSON array column, which is populated by the Executor when a step consumes prior step outputs.

**Given a `workflow_run_id`, return all artifacts produced:**
```sql
SELECT artifact_id, step_id, artifact_key, file_path, output_hash, size_bytes, artifact_status
FROM   workflow_run_artifacts
WHERE  run_id = ?
ORDER  BY created_at ASC;
```

**Given a `step_id + workflow_run_id`, return input artifacts consumed:**
```sql
SELECT a.artifact_id, a.artifact_key, a.file_path, a.output_hash
FROM   workflow_run_artifacts a
WHERE  a.run_id  = ?
  AND  a.step_id IN (
           -- Parent step IDs come from the compiled skill DAG (depends_on list)
           -- resolved in application layer and passed as a bound list
       );
```

**Given an `artifact_id`, return full ancestry (recursive):**
```sql
WITH RECURSIVE lineage(artifact_id, run_id, step_id, artifact_key, depth) AS (
    -- Base case: the target artifact
    SELECT artifact_id, run_id, step_id, artifact_key, 0
    FROM   workflow_run_artifacts
    WHERE  artifact_id = ?

    UNION ALL

    -- Recursive step: walk parent_artifact_ids JSON array
    SELECT a.artifact_id, a.run_id, a.step_id, a.artifact_key, l.depth + 1
    FROM   workflow_run_artifacts a
    JOIN   lineage l ON json_each.value = l.artifact_id
    JOIN   json_each(
               (SELECT parent_artifact_ids FROM workflow_run_artifacts WHERE artifact_id = l.artifact_id)
           )
    WHERE  l.depth < 50       -- guard against circular references (impossible in a DAG, but defensive)
)
SELECT * FROM lineage ORDER BY depth ASC;
```

---

## Section 6 — Retention Policy

Default retention: **90 days** for run history and session data.

**Tables subject to retention:**

| Table | Retention | Cascade |
|-------|-----------|---------|
| `workflow_runs` | 90 days from `created_at` | CASCADE deletes `workflow_run_steps`, `workflow_run_artifacts` |
| `sessions` (existing) | 90 days from `updated_at` | Per existing migration cascade rules |

**Intent log retention exception:** `intent_log` has no FK to `workflow_runs` (intentional — see Section 1). It must be cleaned up separately:
```sql
DELETE FROM intent_log WHERE run_id IN (
    SELECT run_id FROM workflow_runs WHERE created_at < datetime('now', '-90 days')
);
DELETE FROM workflow_runs WHERE created_at < datetime('now', '-90 days');
```

**SQL DELETE pattern (run on app launch or scheduled nightly):**
```sql
-- Step 1: clean intent_log first (no cascade from workflow_runs)
DELETE FROM intent_log
WHERE  run_id IN (
    SELECT run_id FROM workflow_runs
    WHERE  created_at < datetime('now', '-90 days')
);

-- Step 2: workflow_runs CASCADE deletes steps and artifacts
DELETE FROM workflow_runs
WHERE  created_at < datetime('now', '-90 days');
```

**NEVER deleted regardless of retention:**
- `skill_registry` — all rows are permanent; deprecated skills are soft-deleted via `status = 'deprecated'`
- `context_registry` — user-owned objects; deleted only by explicit user action
- Any `workflow_runs` row where a governance audit hold is required (Phase 21 will add `audit_hold` flag)

---

## Section 7 — Migration Rules

The project uses sqlx migrations with the following **locked rules** (see memory: `feedback_migrations_immutable.md`):

1. **Never edit a `.sql` migration file after it has been applied.** Even a comment change causes a fatal checksum crash on startup.
2. New changes always go in a **new numbered migration file**.
3. The naming convention matches the existing project: `NNNN_description.sql` (sequential integers, zero-padded to 4 digits).

**Migration naming convention:** `NNNN_description.sql`
- `0001_models.sql` through `0025_campaigns.sql` — existing applied migrations
- `0026_skill_registry.sql` through `0031_context_registry.sql` — State Store tables (this release)

**One migration per table** was chosen over a combined migration for the following reasons:
- Surgical rollback: if a single table definition needs adjustment, a new targeted migration is added without touching sibling tables
- Consistent with the existing project convention (every prior migration is one logical operation)
- Easier to read in `git log` and `_sqlx_migrations` audit table

---

## Error Code Registry (State Store)

| Code | Trigger condition |
|------|-------------------|
| `SST-E-001` | SQLite constraint violation (FK, UNIQUE, CHECK) |
| `SST-E-002` | Stale checkpoint detected — `output_ref` file missing at resume time |
| `SST-E-003` | Hash mismatch — stored `output_hash` does not match recomputed hash of artifact file |
| `SST-E-004` | Retention delete attempted on a protected record (`skill_registry`, audit-held run) |
| `SST-W-001` | Cache lookup returned a stale entry (file missing) — proceeding with fresh execution |
| `SST-W-002` | `parent_artifact_ids` JSON is malformed — lineage graph will be incomplete for this artifact |

---

## Change Log

| Version | Date | Change |
|---------|------|--------|
| 1.0.0 | 2026-05-03 | Initial contract — written by Claude, supersedes G-002 draft. Aligned to migrations 0026–0031. |

---

*More AI by Trier OS — Built by Doug Trier*
