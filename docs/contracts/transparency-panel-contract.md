# Transparency Panel / Intent Log Data Contract — v1.0.0

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

> **Status:** Locked — v1.0.0 approved 2026-05-20
> This document defines the canonical JSON schemas for all four `intent_log` JSON columns,
> the write rules governing when and how the Executor populates them, the SQL query contract
> for the Transparency Panel, and the UI data contract specifying what the panel renders.
> The Scheduler Preflight (Contract #5) depends on the schemas defined here.
>
> **Depends on:** Compile Contract v1.0.0 · Executor Contract v1.0.0 · State Store Schema v1.0.0

---

## Purpose

The Transparency Panel is the user's window into every decision the system makes before
executing a step. Before a Worker receives a payload, the Executor writes a synchronous
intent entry to the `intent_log` table. The Transparency Panel reads these entries and
renders a live audit trail — showing what each step was about to do, what it was permitted
to do, why it was blocked (if applicable), and whether a user override was applied.

**This contract defines:**

1. The canonical JSON schemas for `about_to_do_json`, `allowed_to_do_json`,
   `blocked_reason_json`, and `override_json` — the four JSON columns in the `intent_log`
   table (State Store Migration 0030).
2. The write rules governing when each entry type is written and what validation is required.
3. The SQL queries the Transparency Panel uses to load and display data.
4. The UI data contract specifying exactly what the panel renders for each status type.
5. The override eligibility rules — which blocked conditions the user may override from the panel.

**The Intent Log is a governance record, not a log.** It is not overwritten or updated.
Every dispatch attempt produces a new row. Retries, blocks, and overrides each add new rows
— the audit trail is append-only.

---

## Architecture Overview

```
DAG Executor (step ready)
  │
  ├─→ [Check: is step idempotent + cache hit?]
  │     YES → write about_to_do entry (cost: $0.00), skip dispatch → step = complete
  │     NO  → continue
  │
  ├─→ [Pre-dispatch policy + resource + quality + cost checks]
  │     PASS → write intent entry  (status: "about_to_do")
  │              └─→ dispatch to Worker
  │     FAIL → write blocked entry (status: "blocked_from_doing")
  │              └─→ surface in Transparency Panel
  │                    user clicks Override (if eligible)
  │                    └─→ write override entry (status: "user_override")
  │                          └─→ Executor re-evaluates + dispatches
  │
  └─→ Transparency Panel
        reads intent_log  (WHERE run_id = ?)
        joins workflow_run_steps
        renders live audit trail
```

---

## Section 1 — JSON Column Schemas

All JSON stored in `intent_log` must conform to these schemas. The Executor validates
conformance before writing. A schema validation failure triggers `TRP-E-001` through
`TRP-E-006` (see Error Code Registry) and aborts the write — the step does not dispatch.

Schema validation is performed in Rust using `serde_json::Value` with explicit field
presence checks. No external JSON Schema validator library is required in V1; field-by-field
validation in the write path is sufficient.

---

### 1.1 — `about_to_do_json` Schema

Written for **every** intent log entry regardless of `status`. This is the declaration of
what the step intends to do.

```json
{
  "action":             "<string, non-empty>",
  "model":              "<string | null>",
  "execution_context":  "<'local' | 'cloud' | 'bridge'>",
  "estimated_cost": {
    "min_usd":  "<number, >= 0.00>",
    "max_usd":  "<number, >= min_usd>",
    "currency": "USD"
  },
  "skill_id":           "<UUID v4 string>",
  "compilation_hash":   "<SHA-256 hex string, 64 chars>",
  "policy_snapshot_id": "<string, non-empty>",
  "retry_attempt":      "<integer, >= 0>"
}
```

**Field definitions:**

| Field | Type | Required | Constraint | Notes |
|-------|------|----------|------------|-------|
| `action` | string | ✓ | Non-empty | Worker Registry action ID |
| `model` | string \| null | ✓ | Non-empty if string | `null` for non-AI worker actions (file ops, API calls with no AI model) |
| `execution_context` | string | ✓ | One of: `local`, `cloud`, `bridge` | Must match the Compiled Skill step declaration |
| `estimated_cost.min_usd` | number | ✓ | >= 0.00 | `0.00` for local and CPU-only steps |
| `estimated_cost.max_usd` | number | ✓ | >= `min_usd` | `0.00` for local and CPU-only steps |
| `estimated_cost.currency` | string | ✓ | Always `"USD"` in V1 | Reserved for future multi-currency support |
| `skill_id` | string | ✓ | Non-empty | References `skill_registry.skill_id`; not enforced as a DB FK (audit record must survive run deletion) |
| `compilation_hash` | string | ✓ | 64 hex chars | SHA-256 of the Compiled Skill artifact; same value as `workflow_runs.compilation_hash` for this run |
| `policy_snapshot_id` | string | ✓ | Non-empty | The policy active at **execution time** (may differ from compile-time policy if policy was updated after compilation — see `TRP-W-002`) |
| `retry_attempt` | integer | ✓ | >= 0 | `0` = first attempt; increments with each retry dispatch |

**`compilation_hash` note:** `about_to_do_json.compilation_hash` is the runtime execution-time
hash copied from `workflow_runs.compilation_hash`. The Transparency Panel uses it to verify
the run is executing the expected Compiled Skill version and to surface any policy staleness.

---

### 1.2 — `allowed_to_do_json` Schema

Written for **every** intent log entry. Declares the resource permissions the Executor
has granted to the step before dispatch.

```json
{
  "read_paths":          ["<string>"],
  "write_paths":         ["<string>"],
  "vram_required":       "<number, >= 0>",
  "network_allowed":     "<boolean>",
  "data_classes_allowed":["<string>"]
}
```

**Field definitions:**

| Field | Type | Required | Constraint | Notes |
|-------|------|----------|------------|-------|
| `read_paths` | string[] | ✓ | May be empty `[]` | Workspace-relative paths the step may read |
| `write_paths` | string[] | ✓ | May be empty `[]` | Workspace-relative paths the step may write; absolute paths are never permitted |
| `vram_required` | number | ✓ | >= 0 | GB of VRAM declared; `0` for CPU-only and cloud steps |
| `network_allowed` | boolean | ✓ | — | `true` for cloud and bridge steps; `false` for local-only steps with no external calls |
| `data_classes_allowed` | string[] | ✓ | May be empty `[]` | V1 valid values: `"public"`, `"internal"`, `"confidential"` |

**Why `allowed_to_do_json` is NOT NULL even for blocked entries:**
The Executor evaluates permissions before blocking. A step may be blocked *because* the
declared permissions exceed what policy or resources permit. Recording the requested
permissions alongside the block reason provides the complete governance picture: "the step
wanted this access, and was blocked for this specific reason."

---

### 1.3 — `blocked_reason_json` Schema

Written **only** when `status = 'blocked_from_doing'`. NULL for `about_to_do` and
`user_override` entries. A `blocked_from_doing` entry with a NULL `blocked_reason_json`
is a contract violation (`TRP-E-003`).

```json
{
  "block_category": "<'policy_violation' | 'resource_unavailable' | 'quality_gate_fail' | 'cost_ceiling'>",
  "rule":           "<string, non-empty>",
  "explanation":    "<string, non-empty>",
  "detail":         "<object | null>"
}
```

**`detail` object by `block_category`:**

**`policy_violation`:**
```json
{
  "policy_rule_id":   "<string>",
  "policy_rule_name": "<string>"
}
```

**`resource_unavailable`:**
```json
{
  "resource_type":  "<'vram' | 'bridge_node'>",
  "available_gb":   "<number | null>",
  "required_gb":    "<number | null>",
  "bridge_node_id": "<string | null>"
}
```
(`available_gb` and `required_gb` populated for `vram`; `bridge_node_id` populated for `bridge_node`.)

**`quality_gate_fail`:**
```json
{
  "upstream_step_id":    "<string>",
  "score":               "<number, 0.0–1.0>",
  "min_score":           "<number, 0.0–1.0>",
  "failed_dimensions":   ["<string>"]
}
```

**`cost_ceiling`:**
```json
{
  "estimated_cost_usd": "<number, >= 0>",
  "cap_usd":            "<number, >= 0>"
}
```

**Field definitions:**

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `block_category` | string | ✓ | One of the four categories; drives override eligibility (Section 4.5) |
| `rule` | string | ✓ | Rule identifier — e.g. `"policy:no_cloud_for_private"`, `"cost:cap_exceeded"`, `"resource:vram_insufficient"` |
| `explanation` | string | ✓ | Human-readable; rendered directly in the panel without transformation |
| `detail` | object \| null | — | Category-specific numeric/string detail; null only when no additional detail is available (not recommended) |

**Multiple blocks:** If more than one block condition is true simultaneously, only the
highest-priority condition is recorded. Priority order:
`policy_violation` > `resource_unavailable` > `quality_gate_fail` > `cost_ceiling`.
This is a single-row write per dispatch attempt — one block reason per entry.

---

### 1.4 — `override_json` Schema

Written **only** when `status = 'user_override'`. NULL for `about_to_do` and
`blocked_from_doing` entries. A `user_override` entry with a NULL `override_json`
is a contract violation (`TRP-E-005`).

```json
{
  "override_type":      "<'quality_gate_bypass' | 'cost_cap_override' | 'resource_override'>",
  "step_id":            "<string, non-empty>",
  "authorized_by":      "user",
  "override_timestamp": "<ISO-8601 UTC>",
  "reason_provided":    "<string | null>",
  "detail":             "<object | null>"
}
```

**`detail` object by `override_type`:**

**`quality_gate_bypass`:**
```json
{
  "gate_score":    "<number, 0.0–1.0>",
  "gate_required": "<number, 0.0–1.0>"
}
```

**`cost_cap_override`:**
```json
{
  "estimated_cost_usd": "<number, >= 0>",
  "cap_usd":            "<number, >= 0>"
}
```

**`resource_override`:**
```json
{
  "resource_type": "<'vram' | 'bridge_node'>",
  "available_gb":  "<number | null>",
  "required_gb":   "<number | null>"
}
```

**Field definitions:**

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `override_type` | string | ✓ | Three valid types only — `policy_exception` is intentionally absent (see Section 4.5) |
| `step_id` | string | ✓ | The step being unblocked; must match `intent_log.step_id` of the preceding blocked entry |
| `authorized_by` | string | ✓ | Always `"user"` in V1; reserved for role-based authorization in future versions |
| `override_timestamp` | string | ✓ | ISO-8601 UTC; the moment the user confirmed the override |
| `reason_provided` | string \| null | ✓ | User-supplied justification; `null` if user left the optional reason field blank |
| `detail` | object \| null | — | Type-specific detail mirroring the blocked entry's `detail` for full context |

**Relationship to the blocked entry:**
A `user_override` entry does NOT replace the preceding `blocked_from_doing` entry. Both rows
remain in `intent_log`. The Transparency Panel displays the full sequence:
`blocked_from_doing` → `user_override` → new `about_to_do` (step re-evaluated and dispatched).
The audit trail is always append-only.

---

### 1.5 — Column Population Rules

| `status` | `about_to_do_json` | `allowed_to_do_json` | `blocked_reason_json` | `override_json` |
|----------|--------------------|----------------------|-----------------------|----------------|
| `about_to_do` | Required (full schema) | Required (full schema) | NULL | NULL |
| `blocked_from_doing` | Required (full schema) | Required (full schema) | Required (full schema) | NULL |
| `user_override` | Required (copied from preceding blocked entry) | Required (copied from preceding blocked entry) | NULL | Required (full schema) |

**Note on `user_override` field copying:** For `user_override` entries, `about_to_do_json`
and `allowed_to_do_json` are copied verbatim from the immediately preceding `blocked_from_doing`
entry for the same `(run_id, step_id)`. This allows the panel to display full context for what
was being overridden without requiring an additional JOIN at read time.

---

## Section 2 — Intent Log Write Rules

### 2.1 — `about_to_do` Writes

Written immediately before the Executor dispatches a step to its Worker. Also written for
idempotent cache hits (with `retry_attempt: 0` and `estimated_cost: { min_usd: 0.00, max_usd: 0.00 }`).

**Required pre-conditions:**
- All step IDs in the step's `depends_on` list have `status = 'complete'` in `workflow_run_steps`.
- All four pre-dispatch block checks (Section 1.3) have been evaluated and none triggered.

**Write sequence:**
1. Validate `about_to_do_json` against Section 1.1 schema → abort with `TRP-E-001` if invalid
2. Validate `allowed_to_do_json` against Section 1.2 schema → abort with `TRP-E-002` if invalid
3. Verify `workflow_run_steps.status` for this `(run_id, step_id)` is `'pending'` or `'retrying'`
   → abort with `TRP-E-009` if step is already `'running'` or `'complete'`
4. BEGIN SQLite transaction
5. INSERT into `intent_log` (`status = 'about_to_do'`, `blocked_reason_json = NULL`, `override_json = NULL`)
6. COMMIT transaction
7. If COMMIT succeeds → dispatch step to Worker
8. If COMMIT fails → abort dispatch; surface `EXC-E-002`

---

### 2.2 — `blocked_from_doing` Writes

Written when any pre-dispatch check triggers a block condition.

**Required pre-conditions:**
- Pre-dispatch check has identified at least one block condition.
- `blocked_reason_json` is fully constructed with `block_category`, `rule`, `explanation`, and `detail`.

**Write sequence:**
1. Validate `about_to_do_json` against Section 1.1 schema → abort with `TRP-E-001` if invalid
2. Validate `allowed_to_do_json` against Section 1.2 schema → abort with `TRP-E-002` if invalid
3. Validate `blocked_reason_json` is non-NULL and conforms to Section 1.3 schema
   → abort with `TRP-E-003` if NULL, `TRP-E-004` if `block_category` is invalid
4. BEGIN SQLite transaction
5. INSERT into `intent_log` (`status = 'blocked_from_doing'`, `override_json = NULL`)
6. UPDATE `workflow_run_steps` SET `status = 'blocked'` WHERE `run_id = ?` AND `step_id = ?`
7. COMMIT transaction
8. Surface blocked entry in Transparency Panel

---

### 2.3 — `user_override` Writes

Written when the user confirms an override action from the Transparency Panel. This is the
**only** path that produces a `user_override` entry.

**Required pre-conditions:**
- An existing `blocked_from_doing` entry for `(run_id, step_id)` is present in `intent_log`.
- `block_category` of that entry is NOT `'policy_violation'` → reject with `TRP-E-008` if it is.
- User has confirmed the override in the UI modal (Section 4.6).

**Write sequence:**
1. Retrieve the original `blocked_from_doing` row for `(run_id, step_id)` — copy `about_to_do_json` and `allowed_to_do_json`
2. Determine `override_type` from `block_category`:
   - `quality_gate_fail` → `quality_gate_bypass`
   - `cost_ceiling` → `cost_cap_override`
   - `resource_unavailable` → `resource_override`
3. Construct `override_json` with `override_type`, `step_id`, `authorized_by: "user"`, `override_timestamp`, `reason_provided`, and `detail`
4. Validate `override_json` against Section 1.4 schema → abort with `TRP-E-005` if NULL, `TRP-E-006` if `override_type` is invalid
5. BEGIN SQLite transaction
6. INSERT into `intent_log` (`status = 'user_override'`, `blocked_reason_json = NULL`)
7. UPDATE `workflow_run_steps` SET `status = 'pending'` to re-queue the step
8. COMMIT transaction
9. Emit Tauri event `transparency:override_applied { runId, stepId }`
10. Executor re-evaluates the step → new pre-dispatch checks → new `about_to_do` or new `blocked_from_doing` entry

---

### 2.4 — Synchronicity Invariant

> **The intent log COMMIT must complete before the Worker receives the dispatch payload.**

This invariant was stated in Executor Contract Section 3. This contract adds the enforcement
rule:

The Executor must never pipeline the dispatch and the log write. The write is not
fire-and-forget. The required call sequence is strictly:

```
prepare_intent_entry()
     ↓
db.commit_intent_entry()     ← blocking await; no timeout bypass
     ↓
if commit_result.is_err() { return Err(EXC-E-002) }
     ↓
dispatch_to_worker()         ← only reached after confirmed commit
```

If the database is unavailable at intent write time, the step **does not run**. An unlogged
step is an unaudited step, which violates Invariant 2 (Explicit Intent) of the platform.
Database unavailability at log write time is a fatal execution condition for that step — not
a condition to retry silently.

---

## Section 3 — Transparency Panel Query Contract

All queries run against the `more_ai.db` pool (`AppState.pool`). These are the canonical
queries. No other query shape is used to populate the Transparency Panel — panel components
must not construct ad-hoc variants of these queries.

---

### 3.1 — Full Run Audit Load

Returns every `intent_log` row for a run in chronological order.
Used for the full audit view and export feature.

```sql
SELECT
    id,
    run_id,
    step_id,
    timestamp,
    status,
    about_to_do_json,
    allowed_to_do_json,
    blocked_reason_json,
    override_json
FROM   intent_log
WHERE  run_id = ?
ORDER  BY id ASC;
```

---

### 3.2 — Panel Display Query (Latest Entry per Step, Joined with Step Lifecycle)

The primary query for the live panel view. Returns one row per step in the run, with the
latest intent log entry and the current step lifecycle state.

```sql
SELECT
    wrs.step_id,
    wrs.status          AS step_status,
    wrs.started_at,
    wrs.completed_at,
    wrs.retry_count,
    wrs.from_cache,
    wrs.error_json,
    il.id               AS intent_id,
    il.status           AS intent_status,
    il.timestamp        AS intent_timestamp,
    il.about_to_do_json,
    il.allowed_to_do_json,
    il.blocked_reason_json,
    il.override_json
FROM   workflow_run_steps wrs
LEFT JOIN intent_log il
    ON  il.run_id  = wrs.run_id
    AND il.step_id = wrs.step_id
    AND il.id = (
        SELECT MAX(id)
        FROM   intent_log
        WHERE  run_id  = wrs.run_id
          AND  step_id = wrs.step_id
    )
WHERE  wrs.run_id = ?
ORDER  BY wrs.id ASC;
```

**NULL handling:** A step that has not yet been evaluated returns `NULL` for all `il.*`
columns. The panel renders such rows with status badge `○ Waiting` and no intent fields.

---

### 3.3 — Override Count (Governance Summary)

Returns the number of user overrides applied to a run. Displayed in the run-level header.

```sql
SELECT COUNT(*) AS override_count
FROM   intent_log
WHERE  run_id = ?
  AND  status = 'user_override';
```

A run with `override_count > 0` is flagged in the run-level header with an amber warning
badge. This count is also factored into the governance signal for Phase 37 (Cryptographic
Audit Chain) when that phase is implemented.

---

### 3.4 — Block History for a Specific Step

Returns all intent log entries for a single step in order.
Used when expanding a step's full history in the panel detail view.

```sql
SELECT
    id,
    status,
    timestamp,
    about_to_do_json,
    allowed_to_do_json,
    blocked_reason_json,
    override_json
FROM   intent_log
WHERE  run_id  = ?
  AND  step_id = ?
ORDER  BY id ASC;
```

---

## Section 4 — Transparency Panel UI Data Contract

---

### 4.1 — Run-Level Header

The panel header displays the governance context for the entire run.

| Element | Source | Rendering |
|---------|--------|-----------|
| Skill name | `skill_registry.name` (via `workflow_runs.skill_id`) | Plain text |
| Run status | `workflow_runs.status` | Status badge: `running` = blue, `complete` = green, `failed` = red, `cancelled` = grey |
| Compilation hash | `workflow_runs.compilation_hash` | First 8 chars only, monospace font — e.g. `[a3f9c21b]` |
| Policy snapshot | `about_to_do_json.policy_snapshot_id` from first intent log entry for the run | Plain text |
| Override count | Section 3.3 | If > 0: amber badge `⚠ N override(s)` |
| Triggered by | `workflow_runs.triggered_by` | One of: `user`, `scheduler`, `swarm` |
| Started at | `workflow_runs.created_at` | Local timezone, human-readable |

---

### 4.2 — Step Row Rendering (Compact View)

Each step is rendered as a single row. Layout:

```
[intent badge]  [step_id]  [action name]    [exec context]  [cost]      [step status]
[⛔ BLOCKED]    step_3     generate_text    [☁ cloud]       $0.02–0.20  [blocked]
  └─ cost_ceiling: Step estimated cost $0.20 exceeds session cap $0.15  [Override ▶]
```

**Elements in compact row:**

| Element | Source | Notes |
|---------|--------|-------|
| Intent badge | `il.intent_status` | Section 4.3 |
| Step ID | `wrs.step_id` | Monospace font |
| Action name | `about_to_do_json.action` | Truncated if > 24 chars |
| Exec context badge | `about_to_do_json.execution_context` | `local` = 🖥, `cloud` = ☁, `bridge` = ↔ |
| Cost range | `about_to_do_json.estimated_cost` | `$min–$max`; `$0.00/$0.00` displayed as `free` |
| `[cached]` badge | `wrs.from_cache = 1` | Replaces cost range when step was served from cache |
| Step status badge | `wrs.step_status` | Section 4.3 |
| Block summary line | `blocked_reason_json.explanation` | One line, rendered below compact row when blocked |
| Override button | See Section 4.5 | Only shown for eligible `blocked_from_doing` entries |

---

### 4.3 — Status Badge Rendering Rules

**Intent status badge (what the system declared before dispatch):**

| `intent_status` | Badge style | Badge label |
|----------------|-------------|-------------|
| `about_to_do` | Blue filled | ▶ About to run |
| `blocked_from_doing` | Red filled | ⛔ Blocked |
| `user_override` | Amber filled | ⚠ Override |
| NULL (no entry yet) | Grey outline | ○ Waiting |

**Step lifecycle badge (what happened after dispatch):**

| `step_status` | Badge style | Badge label |
|--------------|-------------|-------------|
| `pending` | Grey outline | — Pending |
| `running` | Blue pulsing | ● Running |
| `complete` | Green filled | ✓ Complete |
| `failed` | Red filled | ✕ Failed |
| `retrying` | Yellow outline | ↻ Retrying |
| `blocked` | Red outline | ⛔ Blocked |
| `skipped` | Grey strikethrough | ⊘ Skipped |

**Policy staleness indicator:**
If `about_to_do_json.policy_snapshot_id` in any row differs from the current active policy
snapshot ID, render a warning icon (⚠) next to the policy snapshot ID in the run header
with tooltip: "Policy has been updated since this skill was compiled. Static checks may be
stale. Recompile recommended." This triggers `TRP-W-002` in the warning log.

---

### 4.4 — Expanded Step Detail View

When a step row is clicked, expand to show the following cards in order.
Cards with all-null fields are omitted (e.g., no blocked card for `about_to_do` entries).

**Card 1 — About to Do:**
```
Action             generate_text
Model              claude-sonnet-4-6
Execution          ☁ cloud
Est. cost          $0.02 – $0.15
Skill version      [a3f9c21b]
Policy snapshot    policy-v1.2
Retry attempt      0
```

**Card 2 — Allowed to Do:**
```
Read paths         workspace/step_1_meta.json
Write paths        workspace/step_2_out.txt
VRAM required      0 GB  (CPU / cloud)
Network            allowed
Data classes       public
```

**Card 3 — Blocked Reason** (shown only when `blocked_reason_json` is non-null):
```
Category           [cost_ceiling]
Rule               cost:cap_exceeded
Explanation        Step estimated cost $0.20 exceeds session cap $0.15
Est. cost          $0.20
Cap                $0.15
```

**Card 4 — Override Applied** (shown only when `override_json` is non-null):
```
Override type      cost_cap_override
Step               step_3
Authorized by      user
Timestamp          2026-05-20 14:31:00 UTC
Reason             approved by project lead
Est. cost          $0.20
Cap                $0.15
```

**Full step history (bottom of expanded view):**
If a step has more than one intent log row (retries, multiple blocks, override sequence),
render a timeline using the Section 3.4 query:

```
[id 12]  2026-05-20 14:28:00  blocked_from_doing  cost:cap_exceeded
[id 14]  2026-05-20 14:31:00  user_override       cost_cap_override  (reason: approved)
[id 15]  2026-05-20 14:31:05  about_to_do         retry_attempt: 0
```

---

### 4.5 — Override Eligibility Rules

**A user MAY initiate an override from the panel for these block categories:**

| `block_category` | `override_type` written | Panel behavior |
|-----------------|------------------------|----------------|
| `quality_gate_fail` | `quality_gate_bypass` | Override button shown. User confirms in modal, step re-queued. |
| `cost_ceiling` | `cost_cap_override` | Override button shown. User confirms in modal, step re-queued. |
| `resource_unavailable` | `resource_override` | Override button shown with risk warning. User confirms, step re-queued. |

**A user MAY NOT override a `policy_violation` block from the Transparency Panel.**

When `block_category = 'policy_violation'`, the panel renders:
- No "Override" button
- Static message: "This step is blocked by policy rule `[rule_id]`. Contact your policy
  administrator or update the active policy to permit this action."

**Why policy violations are not overridable from the panel:**
Invariant 2 (Explicit Intent) and Invariant 3 (Measurable Trust) require that policy
enforcement is not subject to in-run bypass. A policy rule represents a binding governance
decision. Quality gate bypasses and cost cap overrides are legitimate user decisions about
acceptable tradeoffs in their own run. Policy violations are governance boundaries — the
policy must be changed through its own process, not circumvented mid-run.

---

### 4.6 — Override Initiation Sequence

When a user clicks "Override" on an eligible blocked step row:

**1. Confirmation modal** (contents vary by `block_category`):

`quality_gate_fail` modal:
```
⚠  Quality Gate Override
Step "step_4" produced a score of 0.50 (required: 0.75).
Failed dimensions: readability

Overriding will accept this output and allow the run to advance.

Reason (optional): [___________________________]

[Cancel]  [Confirm Override]
```

`cost_ceiling` modal:
```
⚠  Cost Cap Override
Step "step_3" has an estimated cost of $0.20.
Your session cap is $0.15.

Overriding will allow this step to proceed above your cap.

Reason (optional): [___________________________]

[Cancel]  [Confirm Override]
```

`resource_unavailable` modal:
```
⚠  Resource Override
Step "step_2" requires 8.0 GB VRAM. Available: 4.0 GB.

Proceeding may cause the step to fail if hardware is insufficient.

Reason (optional): [___________________________]

[Cancel]  [Confirm Override — I understand the risk]
```

**2. Frontend invokes Tauri command:**
```typescript
invoke('write_user_override_intent', {
  runId:         run_id,
  stepId:        step_id,
  overrideType:  'quality_gate_bypass' | 'cost_cap_override' | 'resource_override',
  reasonProvided: string | null,
  detail: { /* type-specific per Section 1.4 */ }
})
```

**3. Rust handler:**
- Validates eligibility: `block_category != 'policy_violation'` → `TRP-E-008` if violated
- Executes Section 2.3 write sequence
- Emits `transparency:override_applied { runId, stepId }`

**4. Frontend:**
- Listens for `transparency:override_applied`
- Re-runs Section 3.2 query for the run
- Re-renders panel with updated intent entries

---

## Section 5 — Scheduler Preflight Interface

Contract #5 (Scheduler Preflight) will read from the `intent_log` table using the schemas
defined in this contract. The following fields are stable and will not be changed without
a version increment of this contract.

**Fields Contract #5 reads from `about_to_do_json`:**
- `execution_context` — to verify context availability at scheduled dispatch time
- `estimated_cost` — to evaluate against the scheduled run's cost budget before launch

**Fields Contract #5 reads from `allowed_to_do_json`:**
- `vram_required` — to check available VRAM at scheduled dispatch time

**Fields Contract #5 reads from `blocked_reason_json`:**
- `block_category` — to detect historical block patterns for preflight prediction
- `rule` — to flag runs that have previously violated specific rules

**Contract:** The Scheduler Preflight does SELECT-only access to `intent_log`.
It never writes to `intent_log`. It never modifies intent log rows.

---

## Error Code Registry (Transparency Panel)

### ERROR codes

| Code | Trigger condition |
|------|------------------|
| `TRP-E-001` | `about_to_do_json` fails schema validation — missing required field or invalid type/value |
| `TRP-E-002` | `allowed_to_do_json` fails schema validation — missing required field or invalid type |
| `TRP-E-003` | `blocked_reason_json` is NULL for a `blocked_from_doing` entry |
| `TRP-E-004` | `blocked_reason_json.block_category` is not one of the four valid values |
| `TRP-E-005` | `override_json` is NULL for a `user_override` entry |
| `TRP-E-006` | `override_json.override_type` is not one of the three valid values |
| `TRP-E-007` | `about_to_do_json.execution_context` does not match the Compiled Skill step declaration for this step |
| `TRP-E-008` | User attempted to override a `policy_violation` block — not permitted from the panel |
| `TRP-E-009` | Intent log write attempted after step already has `step_status = 'running'` or `'complete'` (synchronicity violation) |
| `TRP-E-010` | Panel query returns `intent_log` rows with `run_id` not matching the requested run (data integrity failure) |

### WARNING codes

| Code | Trigger condition |
|------|------------------|
| `TRP-W-001` | Step has no intent log entries — historical data gap (step ran before intent log was active) |
| `TRP-W-002` | `about_to_do_json.policy_snapshot_id` differs from the current active policy — policy updated since compilation; recompile recommended |
| `TRP-W-003` | `estimated_cost.min_usd = 0.00` and `estimated_cost.max_usd = 0.00` for a cloud step — cost estimation may not be implemented for this action |

---

## Acceptance Tests

### Must ACCEPT

1. An `about_to_do_json` with all required fields present, `execution_context: "cloud"`,
   `model: null` (non-AI action), `estimated_cost: { min_usd: 0.00, max_usd: 0.00, currency: "USD" }`,
   `retry_attempt: 0` → schema validation passes, entry written to `intent_log`.

2. An `allowed_to_do_json` with `read_paths: []`, `write_paths: ["workspace/out.txt"]`,
   `vram_required: 0`, `network_allowed: false`, `data_classes_allowed: ["public"]`
   → schema validation passes.

3. A `blocked_from_doing` entry with `block_category: "cost_ceiling"` and
   `detail: { estimated_cost_usd: 0.20, cap_usd: 0.15 }` → entry written, Override button
   rendered in panel for eligible override.

4. A `user_override` entry for a `quality_gate_fail` block with `override_type: "quality_gate_bypass"`,
   `gate_score: 0.50`, `gate_required: 0.75`, `reason_provided: null`
   → entry written, Executor re-queues step.

5. Panel display query (Section 3.2) for a run with 5 steps → 5 rows returned, each joined
   with the latest `intent_log` entry; a step not yet evaluated returns NULL for all `il.*`
   columns and renders as `○ Waiting`.

6. A step where `workflow_run_steps.from_cache = 1` → panel compact row renders `[cached]`
   in place of the cost range.

7. A run with `override_count = 2` from Section 3.3 query → panel header renders amber badge
   `⚠ 2 override(s)`.

8. `about_to_do_json.policy_snapshot_id = "policy-v1.2"` and current active policy =
   `"policy-v1.2"` → no policy staleness indicator rendered in panel.

### Must REJECT

1. An `about_to_do_json` missing the `action` field → `TRP-E-001`; intent log write aborted,
   step does not dispatch.

2. An `about_to_do_json` with `execution_context: "serverless"` (not in the valid set)
   → `TRP-E-001`.

3. An `about_to_do_json` where `estimated_cost.min_usd: 0.20` and `estimated_cost.max_usd: 0.10`
   (`min_usd` > `max_usd`) → `TRP-E-001`.

4. A `blocked_from_doing` entry where `blocked_reason_json` is null → `TRP-E-003`;
   constraint violation, write aborted.

5. A `blocked_from_doing` entry with `blocked_reason_json.block_category: "gpu_shortage"`
   (not in the four valid values) → `TRP-E-004`.

6. A `user_override` entry where `override_json` is null → `TRP-E-005`.

7. A `user_override` entry with `override_json.override_type: "policy_exception"`
   (not in the three valid values) → `TRP-E-006`.

8. A user clicking Override on a step blocked by `policy_violation` — `write_user_override_intent`
   command called → `TRP-E-008` returned, no row written, modal displays error.

9. An intent log write for a step that already has `step_status = 'running'` in
   `workflow_run_steps` → `TRP-E-009`, write aborted.

10. An `about_to_do_json` where `execution_context: "local"` but the Compiled Skill step
    declaration for this step declares `execution_context: "cloud"` → `TRP-E-007`.

---

## Change Log

| Version | Date | Change |
|---------|------|--------|
| 1.0.0 | 2026-05-20 | Initial contract — defines four JSON column schemas, write rules, query contract, UI data contract, and override eligibility rules. Aligned to State Store Migration 0030. |

---

*More AI by Trier OS — Built by Doug Trier*
