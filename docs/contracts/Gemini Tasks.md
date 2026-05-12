# Gemini Collaboration Tasks
# More AI by Trier OS — Contract Spec Work

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

---

## How This Works

Both Claude and Gemini run natively in Google Antigravity and can read/write files directly.

Gemini's workflow:
1. Read `Gemini Roadmap.md` to see the current active task
2. Load the context files listed in that task directly (no copy-paste needed)
3. Write the output file directly to the path specified in the task
4. Claude reads it directly and writes a review to `docs/contracts/reviews/<filename>-review.md`
5. Gemini reads the review, applies corrections, updates the spec

Claude reviews every Gemini output before it becomes a locked contract.
If Gemini and Claude disagree on a decision, Doug arbitrates.

**Output format all Gemini tasks must follow:**
- Markdown document matching the style of `skill-builder-compile-contract.md`
- Copyright header: `*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*`
- `Status: Draft — pending Claude review` at the top
- A Change Log table at the bottom
- No implementation code (Rust/TypeScript) — specs only
- Deliver as a single file, named as specified in each task

---

## Spec Writing Order (locked)

| # | Contract | Assigned | Status |
|---|----------|----------|--------|
| 1 | Skill Builder Compile Contract | Claude | ✅ Complete — `docs/contracts/skill-builder-compile-contract.md` |
| 2 | Executor Contract | Gemini | ✅ Complete — `docs/contracts/executor-contract.md` |
| 3 | State Store + Conditional Checkpointing Schema | Claude | ✅ Complete — `docs/contracts/state-store-schema.md` |
| 4 | Transparency Panel / Intent Log Data Contract | Claude | ⬜ Queued |
| 5 | Scheduler Preflight Contract | Claude | ⬜ Queued |

---

## Active Tasks

---

### Task G-001 — Executor Contract
**Output file:** `docs/contracts/executor-contract.md`
**Status:** Ready
**Priority:** 1 (complete before G-002)

---

**Prompt for Gemini:**

You are writing a formal technical contract spec for the More AI by Trier OS project.
I am pasting two documents for context: the full ROADMAP.md and the Skill Builder
Compile Contract (docs/contracts/skill-builder-compile-contract.md). Read both
completely before writing anything.

Your task is to write the **Executor Contract v1.0.0** as a Markdown document.

The Executor is the component that takes a Compiled Skill artifact (produced by the
Compiler defined in the Compile Contract) and dispatches its steps to Workers in
dependency order. Your contract must specify the following sections precisely:

---

**Section 1 — Step Lifecycle State Machine**

Define the complete set of states a step can be in, and the valid transitions between
them. Every state must have:
- A name
- What it means
- What transitions are allowed out of it
- What gets written to the State Store when entering this state

The states must include at minimum: `pending`, `running`, `complete`, `failed`,
`retrying`, `blocked`, `skipped`. You may add states if needed — justify each addition.

---

**Section 2 — Idempotency Key Mechanics**

The idempotency key is locked as: `workflow_run_id + step_id`.

Specify exactly:
- How the key is generated (concatenation format, hash or plain string?)
- How it is used for write-once artifact detection
- What happens when a retry detects a prior output with the same key
- The distinction between `idempotent` steps (return prior result) and
  `non_idempotent` steps (always re-execute, idempotency key not used for caching)
- How external API calls carry the idempotency key when the target API supports it

---

**Section 3 — Intent Write Phase**

Before any step dispatches to its Worker, the Executor must write an Intent Log entry.
Define the exact fields written to the Intent Log at dispatch time:
- What is written (step_id, action, declared execution_context, declared inputs
  (names only, not values), declared resource requirements, policy check result,
  estimated cost if available)
- The three Intent Log states: `about_to_do`, `allowed_to_do`, `blocked_from_doing`
- What constitutes a "blocked" intent (policy violation, resource unavailable,
  quality gate fail from previous step, cost ceiling exceeded)
- Whether the Intent Log write is synchronous (must complete before dispatch)
  or fire-and-forget

---

**Section 4 — DAG Execution Rules**

The Compiled Skill artifact contains a validated DAG. Specify:
- How the Executor determines which steps are ready to run (all depends_on complete)
- Whether eligible steps run in parallel or sequentially (refer to ROADMAP.md Phase 11
  for the answer — the roadmap is explicit on this)
- What happens when a parallel step fails while siblings are still running
  (do siblings continue? abort? depends on failure handling declaration?)
- The maximum concurrency limit (is there one? should there be?)
- How the Executor handles a step whose `depends_on` step failed

---

**Section 5 — Checkpoint Write Rule**

This rule is locked in ROADMAP.md Phase 11B. Your job is to specify its exact
implementation contract:
- When does the Executor write a checkpoint (mark a step as `complete` in the
  State Store)?
- What is the exact condition for the conditional checkpoint (quality gate
  configured vs not configured)?
- What gets written on a PASS vs what is withheld on a FAIL?
- On a FAIL: what state is the step left in? What options does the user have?
- Can a run resume from the last checkpoint after a FAIL + user fix? How?

---

**Section 6 — Executor ↔ State Store Contract**

Specify the exact read/write operations the Executor performs against the State Store
at each phase of a run. Use this structure for each operation:

```
Operation: [name]
Trigger:   [what causes this write/read]
Table:     [which table]
Fields:    [which fields are written/read]
Timing:    [before dispatch / after complete / on failure / etc.]
```

---

**Section 7 — Acceptance Tests**

Write 10 must-pass and 10 must-fail test scenarios for the Executor. Format them the
same way as the Compile Contract's acceptance tests.

Must-pass: things the Executor must handle correctly.
Must-fail: things the Executor must reject or error on (not silently ignore).

---

**Format requirements:**
- File header with copyright line
- `Status: Draft — pending Claude review`
- Match the heading style and table format of the Compile Contract
- Error codes for Executor errors should use prefix `EXC-E-xxx`, warnings `EXC-W-xxx`
- Change Log table at the bottom with version 1.0.0 and today's date
- No Rust or TypeScript code — spec only

---

### Task G-002 — State Store + Conditional Checkpointing Schema
**Output file:** `docs/contracts/state-store-schema.md`
**Status:** Waiting on G-001 (the Executor Contract defines what the State Store must store)
**Priority:** 2

---

**Prompt for Gemini:**

You are writing a formal technical contract spec for the More AI by Trier OS project.
I am pasting three documents for context: the full ROADMAP.md, the Skill Builder
Compile Contract, and the completed Executor Contract. Read all three completely
before writing anything.

Your task is to write the **State Store Schema Contract v1.0.0** as a Markdown document.

The State Store is a SQLite database (using sqlx in the Rust backend). It is the
single source of truth for all execution history, skill registry entries, context
objects, and audit artifacts. Your contract must specify:

---

**Section 1 — Table Definitions**

Write the complete SQL CREATE TABLE statements for every table. Include:
- `skill_registry` — compiled skill artifacts, registration metadata
- `workflow_runs` — one row per skill run, with run-level metadata
- `workflow_run_steps` — one row per step per run, with step lifecycle state
- `workflow_run_artifacts` — output artifacts produced by steps
- `intent_log` — pre-action intent entries (from Executor Contract Section 3)
- `context_registry` — brand_profile, session_summary, audience_profile,
  performance_signal objects
- `session_log` — chat session records (existing — reference ROADMAP.md Phase 2/3
  for the existing schema shape)

For each table specify:
- All columns with types and constraints
- Primary keys and foreign keys
- NOT NULL vs nullable decisions with rationale
- Default values where applicable
- Which columns are indexed and why

---

**Section 2 — Hash Fields Specification**

The roadmap defines several hash fields. Specify the exact content of each:
- `input_hash` in `workflow_run_steps` — what exactly is hashed? (input values?
  input names + values? serialization format?)
- `output_hash` in `workflow_run_artifacts` — what exactly is hashed?
- `compilation_hash` in `skill_registry` — (already defined in Compile Contract —
  reference it, don't redefine)
- `governance_hash` in `workflow_runs` — what does this hash cover?

Serialization rule: all hashes use canonical alphabetically-sorted-key JSON
before hashing. Define the exact algorithm (SHA-256).

---

**Section 3 — Conditional Checkpoint Rule (SQL Implementation)**

The checkpoint rule from ROADMAP.md Phase 11B is: "Only verified state can advance."

Specify the exact SQL operations:
- What does "writing a checkpoint" mean in SQL terms? (which fields, which values)
- What is the SQL write that marks a step `complete` after a quality gate PASS?
- What fields are explicitly NOT written when a quality gate FAILS?
- How does the `workflow_run` table status field change as steps complete/fail?
- Define the SQL query that resumes a run from the last complete checkpoint

---

**Section 4 — Caching Rules (SQL Implementation)**

The roadmap defines two caching categories:
- Deterministic steps (transcribe_audio, read_file, sanitize_content, etc.) → always cacheable
- Creative steps (generate_text, generate_image, etc.) → never cacheable by default

Specify:
- How cache lookup works in SQL (query against input_hash + action + model_version)
- What columns are checked for a cache hit
- What constitutes a valid cache hit vs stale cache
- How a cache hit is recorded in the run record (so the Transparency Panel can show [cached])
- The column that marks a step output as `from_cache: true`

---

**Section 5 — Lineage Graph Queries**

Phase 24C (Asset Provenance / Lineage Graph) requires the ability to trace any
output artifact back through its full causality chain. Specify the SQL queries
that power the Lineage Graph:
- Given an `artifact_id`, return its full ancestry (recursive query)
- Given a `workflow_run_id`, return all artifacts produced
- Given a `step_id + workflow_run_id`, return input artifacts consumed

---

**Section 6 — Retention Policy**

The roadmap specifies 90-day default retention for run history and session summaries.
Specify:
- Which tables are subject to retention policy
- The SQL DELETE pattern for expired records
- Cascade rules (deleting a workflow_run deletes its steps and artifacts)
- What is NEVER deleted regardless of retention policy (skill_registry entries,
  governance hashes, audit exports)

---

**Section 7 — Migration Rules**

The project uses sqlx migrations. The rules are locked:
- Never edit a .sql migration file after it has been applied
- Even a comment change causes a fatal checksum crash on startup
- New changes always go in a new migration file

Specify the migration file naming convention and the initial migration set
(one migration per table, or one combined migration — justify your choice).

---

**Format requirements:**
- File header with copyright line
- `Status: Draft — pending Claude review`
- Match the heading style and table format of the Compile Contract
- Include actual SQL (CREATE TABLE statements are spec-level, not implementation)
- Change Log table at the bottom with version 1.0.0 and today's date

---

## Completed Tasks

*(Tasks move here once Claude has reviewed and the contract is locked.)*

---

*More AI by Trier OS — Built by Doug Trier*
