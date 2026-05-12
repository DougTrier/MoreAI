# Executor Contract — v1.0.0

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

> **Status:** Locked — v1.0.0 approved 2026-05-03
> This document specifies how the Executor consumes a Compiled Skill artifact, dispatches steps to Workers, and writes to the State Store.

---

## Purpose

The Executor is the engine that takes a Compiled Skill artifact (a sealed, validated JSON DAG) and drives it to completion. The Executor enforces deterministic execution, applies runtime policies, handles retries, writes checkpoints, and guarantees the execution lineage is recorded. Natural language is never executed directly; only Compiled Skills are passed to the Executor.

---

## Section 1 — Step Lifecycle State Machine

A step in a Compiled Skill can be in one of the following states during execution. The Executor manages transitions strictly.

| State | Meaning | Allowed Transitions | State Store Write |
|-------|---------|---------------------|-------------------|
| `pending` | Step is waiting for its dependencies to complete or for the executor to pick it up. | → `running`, `blocked`, `skipped` | `status="pending"`, `created_at` |
| `running` | Step has been dispatched to a Worker and is executing. | → `complete`, `failed` | `status="running"`, `started_at` |
| `complete` | Step finished successfully (and passed its quality gate, if any). Output is ready. | (Terminal state) | `status="complete"`, `completed_at`, `output_hash`, `output_ref` |
| `failed` | Step encountered an error during execution or failed its quality gate. | → `retrying`, `skipped` (if fallback), `running` (if user fixes) | `status="failed"`, `error` details, `completed_at` |
| `retrying` | Step failed but has retry attempts remaining. Waiting to dispatch again. | → `running`, `failed` | `status="retrying"`, `retry_count` incremented |
| `blocked` | Step cannot run due to a pre-dispatch policy violation, cost ceiling, or resource limit. | → `running` (if override applied), `skipped` | `status="blocked"`, `error` (block reason) |
| `skipped` | Step's execution is bypassed because a dependency failed/aborted or it was explicitly skipped by a fallback. | (Terminal state) | `status="skipped"`, `skip_reason`, `completed_at` |

**State Machine Rules:**
- A step cannot transition directly from `pending` to `complete`.
- `complete` and `skipped` are terminal states for a given execution run.
- `failed` can be terminal (if aborting) or intermediate (if user pauses to fix and resumes).

---

## Section 2 — Idempotency Key Mechanics

Every step execution must be strictly trackable and deduplicable to prevent unintended side effects on retries.

**Key Generation:**
The idempotency key is a plaintext string concatenation: `workflow_run_id + ":" + step_id`. 
Example: `run_7f3a9c1e:step_4`.

**Write-Once Artifact Detection:**
When a worker attempts to write an artifact to the filesystem or context registry, it includes the idempotency key. If an artifact with the exact same key and destination already exists from a prior attempt, the Executor treats this as a write-once violation (if content differs) or a no-op (if content matches). Different content requires a new versioned artifact path.

**Retry Detection:**
If a step transitions to `retrying` and fires again, the Executor checks if the step previously yielded an `output_ref`. For idempotent steps, if the `input_hash` is identical, the prior `output_ref` is returned immediately.

**Idempotent vs. Non-Idempotent Steps:**
- `idempotent`: Repeated executions with the same inputs yield the same outputs or have no additional side effects (e.g., `read_file`, `summarize_text`). The Executor uses the idempotency key to return cached results on retries.
- `non_idempotent`: Generative tasks where new execution is intended to produce new variance (e.g., `generate_image`, `generate_text` without seed). The idempotency key is sent to the worker, but the Executor does not cache or short-circuit based on prior failed attempt outputs. Any partial or failed output from the first attempt is kept with `status: "failed"` in `workflow_run_artifacts` (for lineage tracing), but its `output_ref` is not exposed to downstream steps. Downstream steps only receive `output_ref` from `complete` steps.

**External API Calls:**
When dispatching to external APIs (e.g., `keyword_research_pro` via Ahrefs), the Executor maps the idempotency key to the external provider's idempotency header (e.g., `Idempotency-Key: run_7f3a9c1e:step_4`).

---

## Section 3 — Intent Write Phase

Before any step is dispatched to its Worker, the Executor must declare its intent synchronously.

**Intent Log Entry Fields:**
The intent log writes a single entry per dispatch attempt, structured as follows:
- `timestamp`: ISO-8601 time the entry was written.
- `status`: `"about_to_do"` or `"blocked_from_doing"`.
- `about_to_do`: Object containing `{ action, model, execution_context, estimated_cost }`.
- `allowed_to_do`: Object declaring resource permissions `{ read_paths[], write_paths[], vram_required }`.
- `blocked_reason`: Present only if blocked (`null` otherwise), containing `{ rule, explanation }`.

**Blocked Conditions:**
A step's intent log entry status becomes `blocked_from_doing` if:
- **Policy Violation:** Dynamic runtime policy forbids the action (e.g., "no cloud models for this private context").
- **Resource Unavailable:** VRAM budget is exceeded or Bridge Node is offline.
- **Quality Gate Fail:** A required upstream dependency failed its quality gate.
- **Cost Ceiling:** The `estimated_cost` exceeds the user's active session cost cap.

**Synchronicity:**
The Intent Log write is **strictly synchronous**. The database write must be committed before the Executor dispatches the step to the Worker. If the log write fails, the step does not run.

---

## Section 4 — DAG Execution Rules

The Compiled Skill provides a statically validated DAG. The Executor walks this graph.

**Readiness:**
A step is ready to run when all `step_ids` listed in its `depends_on` array have reached the `complete` state.

**Parallel Execution:**
Steps run in parallel if they have no mutual dependencies and their inputs are available. The Executor dispatches them concurrently up to the `max_concurrency` limit.

**Concurrency Limit:**
The Executor enforces a dynamic concurrency limit. By default, it is constrained by the Resource Manager's VRAM budget (for local steps) and a configurable global cap (default 5) for cloud steps to respect rate limits.

**Parallel Sibling Failure:**
If step A and step B are running in parallel, and step A fails, step B continues to run to completion. Failure of A only aborts steps that explicitly depend on A.

**Dependency Failure:**
If step A fails (and exhausts retries/fallbacks) or is aborted, any step B that has `depends_on: ["A"]` is immediately transitioned to `skipped`. The execution branch is pruned.

**Run Termination:**
The entire run transitions to `failed` when no `pending` or `running` steps remain and at least one required step is `failed` (and not `skipped`).

---

## Section 5 — Checkpoint Write Rule

The Checkpoint Rule enforces the invariant: "Only verified state can advance."

**When to write a checkpoint:**
A checkpoint is written (marking the step `complete` in the State Store) only after the Worker returns a successful result AND the conditional quality gate is satisfied.

**Conditional Checkpoint Logic:**
- If the step has **no quality gate**: The checkpoint is written immediately upon Worker success.
- If the step has a **quality gate**: The output is passed to the `score_content` worker.
  - **PASS** (Score >= `min_score`): The checkpoint is written. The step transitions to `complete`.
  - **FAIL** (Score < `min_score`): The checkpoint is NOT written. The step is marked `failed` (with a quality gate failure reason).

**State on PASS:**
Writes `status="complete"`, `completed_at`, `output_hash` (SHA-256 of output artifact), and `output_ref` (path/URI to the artifact). Downstream steps are unblocked.

**State on FAIL:**
Writes `status="failed"` and records the score and failure dimensions in `error`. The `output_ref` is NOT exposed to downstream steps. Downstream steps remain `pending` or transition to `skipped` if the run aborts.

**User Options on FAIL:**
The DAG pauses. The user can:
1. Accept the output manually (override the gate) → step transitions to `complete`. This requires a governance write to the Intent Log before advancing:
   ```json
   {
     "status": "user_override",
     "override_type": "quality_gate_bypass",
     "step_id": "step_4",
     "gate_score": 0.50,
     "gate_required": 0.75,
     "authorized_by": "user"
   }
   ```
2. Retry the step (auto-retry loops up to N times before pausing).
3. Abort the run.

**Resuming from Checkpoint:**
Because the State Store durably records every `complete` step and its `output_ref`, a paused or crashed run can be resumed. The Executor loads the DAG, marks all `complete` steps as already resolved, feeds their `output_ref`s to the downstream dependencies, and queues the first `pending` steps. **Validation Rule:** Before feeding an `output_ref` to a downstream step, the Executor must validate that the file still exists at that path. If an `output_ref` is stale (file missing), the step transitions back to `failed` with the reason "checkpoint_artifact_missing" instead of silently feeding a null path downstream.

---

## Section 6 — Executor ↔ State Store Contract

The Executor performs specific CRUD operations against the State Store.

```text
Operation: Write Run Initialization
Trigger:   User clicks "Run" on a Compiled Skill.
Table:     workflow_runs
Fields:    run_id, workflow_id, triggered_by, status="running", created_at, compilation_hash
Timing:    Before any step is evaluated.

Operation: Write Step Intent
Trigger:   A step's dependencies are met and it is evaluated for dispatch.
Table:     intent_log
Fields:    run_id, step_id, timestamp, status ("about_to_do" or "blocked_from_doing"),
           about_to_do { action, model, execution_context, estimated_cost },
           allowed_to_do { read_paths[], write_paths[], vram_required },
           blocked_reason { rule, explanation } (null if not blocked)
Timing:    Synchronous, immediately prior to dispatch.

Operation: Update Step Running
Trigger:   Worker dispatch succeeds.
Table:     workflow_run_steps
Fields:    status="running", started_at, input_hash
Timing:    Immediately after Worker receives the payload.

Operation: Write Step Artifact
Trigger:   Worker returns an artifact payload.
Table:     workflow_run_artifacts
Fields:    run_id, step_id, artifact_key, size_bytes, output_hash, created_at
Timing:    Before quality gate evaluation.

Operation: Write Step Checkpoint (Complete)
Trigger:   Worker succeeds AND quality gate passes (if configured).
Table:     workflow_run_steps
Fields:    status="complete", completed_at, output_hash, output_ref
Timing:    End of step lifecycle. Unblocks downstream.

Operation: Update Step Failed
Trigger:   Worker throws error, or quality gate fails.
Table:     workflow_run_steps
Fields:    status="failed" (or "retrying"), completed_at, error
Timing:    On failure trap.

Operation: Finalize Run
Trigger:   All steps are terminal (`complete` or `skipped`), or run is aborted.
Table:     workflow_runs
Fields:    status ("complete", "failed", "cancelled"), updated_at
Timing:    When DAG is fully resolved.
```

---

## Section 7 — Acceptance Tests

### Must ACCEPT (Must-Pass)

1. Executor receives a linear 3-step DAG where all steps succeed → Run completes, all steps marked `complete`, checkpoints written.
2. Executor runs two independent steps in parallel; both succeed → Both run concurrently, run completes.
3. Step fails, has `retry(3)` configured → Executor transitions step to `retrying`, dispatches again, succeeds on attempt 2 → Step marked `complete`.
4. Step fails all retries but has `fallback(action_B)` → Executor dispatches action_B, succeeds → Step marked `complete`.
5. Step with a quality gate produces output; score is 0.85 (min 0.75) → Quality gate passes, checkpoint written.
6. Execution is paused mid-run (app closed) and resumed → Executor skips previously `complete` steps using cached `output_ref`s and resumes at first `pending` step.
7. Step with `idempotent` class fires a retry; prior `input_hash` matches existing artifact → Executor skips worker, returns prior artifact.
8. Step execution exceeds local VRAM budget → Intent Log records `blocked_from_doing`, step marked `blocked`.
9. Step tries to route private context to a cloud model, caught by dynamic policy → Intent Log records `blocked_from_doing`, step marked `blocked`.
10. Sibling step A fails and aborts, sibling step B is running → Step B runs to completion, run overall fails, downstream dependencies of A are `skipped`.

### Must REJECT (Must-Fail)

1. Executor receives an uncompiled Skill Draft JSON → `EXC-E-001` (Cannot execute uncompiled artifact).
2. Intent Log synchronous write fails (e.g., SQLite lock) → `EXC-E-002` (Step dispatch aborted due to log failure).
3. Step outputs artifact, but quality gate fails (score 0.50, min 0.75) → `EXC-E-003` (Checkpoint withheld, step marked `failed`).
4. Step dependencies are not met, but step attempts to run → `EXC-E-004` (DAG violation).
5. Non-idempotent step attempts to return a cached result on retry → `EXC-E-005` (Cannot cache non_idempotent).
6. Step execution attempts to write an output to an absolute path outside the workspace → `EXC-E-006` (Path boundary violation).
7. Step declares `execution_context: local` but runtime detects 0 VRAM and requires 8GB → `EXC-E-008` (Resource mismatch at runtime).
8. Concurrency limit is exceeded by a step spawn request → `EXC-E-009` (Spawn rejected, step remains `pending`).
9. Dependent step executes before its parent step checkpoint is fully committed to the State Store → `EXC-E-010` (State Store commit race condition).

---

## Error Code Registry (Executor)

| Code | Trigger condition |
|------|-------------------|
| `EXC-E-001` | Attempted to execute an uncompiled or invalid artifact |
| `EXC-E-002` | Intent log write failed |
| `EXC-E-003` | Quality gate failed; checkpoint withheld |
| `EXC-E-004` | DAG execution sequence violated |
| `EXC-E-005` | Attempted to cache a non-idempotent step |
| `EXC-E-006` | Step attempted to write outside allowed workspace boundaries |
| ~~`EXC-E-007`~~ | *Retired — demoted to warning; see EXC-W-003* |
| `EXC-E-008` | Runtime resource validation failed against declared requirements |
| `EXC-E-009` | Concurrency limit exceeded |
| `EXC-E-010` | Parent checkpoint uncommitted prior to dependent dispatch |

| Code | Trigger condition |
|------|-------------------|
| `EXC-W-001` | Sibling step failed, pruning downstream branches |
| `EXC-W-002` | Step retrying due to transient worker error |
| `EXC-W-003` | Idempotency key may not have been honored by external API |

---

## Change Log

| Version | Date | Change |
|---------|------|--------|
| 1.0.0 | 2026-05-03 | Initial contract — locked after 8-issue review pass |

---

*More AI by Trier OS — Built by Doug Trier*
