# Scheduler Preflight Contract — v1.0.0

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

> **Status:** Locked — v1.0.0 approved 2026-05-20
> This document defines the Scheduler Preflight — a mandatory pre-run check that evaluates
> every Compiled Skill run before the Executor is invoked. The Preflight checks VRAM, policy
> conformance, budget, context availability, concurrency, and historical block patterns,
> and produces a sealed Preflight Report that determines whether the run may proceed.
>
> **Depends on:** Compile Contract v1.0.0 · Executor Contract v1.0.0 · State Store Schema v1.0.0 · Transparency Panel Contract v1.0.0

---

## Purpose

The Scheduler Preflight is the last gate before a run begins. Where the Compiler rejects
Skill definitions that cannot prove they will execute correctly, the Preflight rejects or
warns about individual run *instances* that cannot proceed safely given the current state of:
- The user's hardware (VRAM availability)
- The active policy (may have changed since the skill was compiled)
- The session cost budget
- The context registry (required context objects must be present)
- Current concurrency (conflicting runs already in progress)
- Historical patterns (prior runs of this skill that hit the same blocks)

The Preflight is not a lint pass — it is a live state check. It reads from the State Store,
the Hardware Scanner, and the Policy Engine. It never dispatches Workers, calls external APIs,
or writes to `intent_log`. It is always fast (target: < 500 ms).

**What the Preflight produces:**
A sealed **Preflight Report** — a structured JSON record that summarizes the result of all
six checks and records the overall verdict: `pass`, `warn`, or `block`. The report is written
to the `preflight_reports` table (Migration 0032) before any run decision is made.

**Enforcement rule:**
A run with `overall_status = 'block'` MUST NOT proceed. The Executor refuses to accept a
run that has an associated Preflight Report with `overall_status = 'block'` and no user
approval on file. This enforcement is checked in the Rust run handler before any write to
`workflow_runs`.

---

## Architecture Overview

```
Run trigger received (user / scheduler / swarm)
  │
  ├─→ Scheduler Preflight (all six checks run in parallel)
  │     │
  │     ├─→ [1] VRAM Check         — Hardware Scanner
  │     ├─→ [2] Policy Check       — Policy Engine + skill_registry
  │     ├─→ [3] Cost Check         — compiled_skill execution_environment + Settings cap
  │     ├─→ [4] Context Check      — context_registry
  │     ├─→ [5] Concurrency Check  — workflow_runs
  │     └─→ [6] History Check      — intent_log (SELECT only)
  │
  │     Aggregate results → overall_status (pass / warn / block)
  │     Write PreflightReport → preflight_reports (Migration 0032)
  │
  ├─→ overall_status = 'pass'
  │     └─→ Run proceeds immediately (no modal for manual trigger)
  │
  ├─→ overall_status = 'warn'
  │     Manual trigger:    User sees Preflight Modal → approves → run proceeds
  │     Scheduler trigger: auto_proceed_on_warn setting determines behavior
  │     Swarm trigger:     Run proceeds; warnings attached to swarm step record
  │
  └─→ overall_status = 'block'
        Manual trigger:    User sees Preflight Modal (blocked view); run does NOT start
        Scheduler trigger: Run held; notification emitted to user
        Swarm trigger:     Swarm step fails with block reason from Preflight Report
```

---

## Section 1 — Preflight Checks (V1)

Checks run in parallel. All six checks are always evaluated — there is no short-circuit on
first failure. The complete report is always produced.

Each check produces a **Check Result** with this shape:

```json
{
  "check_id": "<string>",
  "status":   "<'pass' | 'warn' | 'block'>",
  "message":  "<string, human-readable, rendered directly in the modal>",
  "detail":   "<object | null>"
}
```

---

### Check 1 — VRAM

**What it checks:**
The `execution_environment.max_vram_gb` field of the Compiled Skill artifact against the
available VRAM reported by the Hardware Scanner.

`max_vram_gb` is the sum of all local steps' `required_vram_gb` declarations — computed
by the Compiler and sealed in the artifact. The Preflight does not re-sum per-step values;
it reads the pre-computed `max_vram_gb` directly.

**Status rules:**
| Condition | Status |
|-----------|--------|
| `max_vram_gb = 0` (no local GPU steps) | `pass` (immediate — no hardware check needed) |
| `available_gb >= max_vram_gb` | `pass` |
| `available_gb >= max_vram_gb` AND `utilization_pct >= 80` (tight margin) | `warn` |
| `available_gb < max_vram_gb` | `block` |

**`detail` schema:**
```json
{
  "available_gb":          "<number>",
  "required_gb":           "<number>",
  "steps_requiring_vram":  ["<step_id>"],
  "utilization_pct":       "<integer, 0–100>"
}
```

**`utilization_pct`:** `round((required_gb / available_gb) * 100)`. Warn threshold: >= 80.

**Why total peak demand:** The Executor may dispatch local steps concurrently (within the
concurrency limit). Peak concurrent VRAM demand may equal the sum of all local steps.
Checking only per-step demand would miss the concurrent burst — the Preflight uses the
Compiler's pre-computed `max_vram_gb` (worst-case peak) to be conservative.

---

### Check 2 — Policy

**What it checks:**
(a) Whether the Compiled Skill's `policy_snapshot_id` matches the currently active policy.
(b) If the policy has changed, whether any step's action is NOW statically blocked by the
    current policy (re-evaluates Compile Contract Check 9 against the current policy).

**Status rules:**
| Condition | Status |
|-----------|--------|
| Policy unchanged AND no step newly blocked | `pass` |
| Policy changed BUT no new static blocks | `warn` |
| Policy changed AND at least one step's action is now statically blocked | `block` |

**`detail` schema:**
```json
{
  "compiled_policy_snapshot_id": "<string>",
  "current_policy_snapshot_id":  "<string>",
  "policy_changed":              "<boolean>",
  "newly_blocked_steps": [
    {
      "step_id":   "<string>",
      "action":    "<string>",
      "rule_id":   "<string>",
      "rule_name": "<string>"
    }
  ]
}
```

**Why warn (not block) on policy change alone:**
If the policy changed but no new static blocks exist, the Executor's dynamic runtime checks
(Executor Contract Section 6 — Policy Engine Integration) still enforce the current policy
at dispatch time. Blocking every run when the policy is updated would make policy maintenance
disruptive. The warning surfaces the staleness so the user can choose to recompile.

**Policy block is NOT overridable from the Preflight modal.**
The user must change the policy or recompile the skill. This is the same rule as the
Transparency Panel override eligibility (Transparency Panel Contract Section 4.5).

---

### Check 3 — Cost

**What it checks:**
The `execution_environment.estimated_cost_range` from the Compiled Skill against the user's
active session cost cap from Settings.

**Status rules:**
| Condition | Status |
|-----------|--------|
| `max_usd = 0.00` (all local, no cloud cost) | `pass` (immediate) |
| `max_usd <= session_cap_usd` | `pass` |
| `max_usd > (session_cap_usd × 0.80)` AND `max_usd <= session_cap_usd` | `warn` (within 20% of cap) |
| `max_usd > session_cap_usd` | `block` |

**`detail` schema:**
```json
{
  "estimated_min_usd":   "<number>",
  "estimated_max_usd":   "<number>",
  "session_cap_usd":     "<number>",
  "cap_utilization_pct": "<integer, 0–200+>",
  "over_cap_by_usd":     "<number | null>"
}
```

**`over_cap_by_usd`:** populated only when `status = 'block'`; `max_usd - session_cap_usd`.
**`cap_utilization_pct`:** `round((max_usd / session_cap_usd) * 100)`.

**Cost block IS overridable from the Preflight modal.** The user accepts responsibility
for the overage. The override records the amount over cap in `override_reasons.detail`.

---

### Check 4 — Context

**What it checks:**
Every `reads_context` declaration across all steps of the Compiled Skill, resolved against
the `context_registry` table.

**Resolution logic:**
- Unqualified type reference (e.g., `reads_context: ["brand_profile"]`): any row with
  matching `context_type` satisfies the check.
- Instance-qualified reference (e.g., `reads_context: ["brand_profile:example_orchard"]`):
  requires a row with `context_type = 'brand_profile'` AND `name = 'example_orchard'`.
- `session_summary` type: the system creates a `session_summary` row at run start if none
  exists for the current session — this always resolves to `pass`.
- `reads_context_optional` (optional context declarations): missing contexts produce `warn`,
  not `block`. Steps will execute without the optional context.

**Status rules:**
| Condition | Status |
|-----------|--------|
| All required contexts present | `pass` |
| An optional context is missing | `warn` |
| A required context is missing | `block` |

**`detail` schema:**
```json
{
  "required_contexts": [
    {
      "context_ref":  "<string>",
      "context_type": "<string>",
      "instance_id":  "<string | null>",
      "present":      "<boolean>",
      "optional":     "<boolean>",
      "blocking":     "<boolean>"
    }
  ]
}
```

`blocking = true` when `present = false` AND `optional = false`.

**Context block is NOT overridable from the Preflight modal.**
A missing required context cannot be bypassed — the step would fail at runtime with no
data to read. The user must create the required context object in the Context Registry
before the run can proceed.

---

### Check 5 — Concurrency

**What it checks:**
Whether another run of the same `skill_id` is currently `status = 'running'` in `workflow_runs`.

```sql
SELECT run_id
FROM   workflow_runs
WHERE  skill_id = ?
  AND  status   = 'running';
```

**Status rules:**
| Condition | Status |
|-----------|--------|
| No active runs for this skill | `pass` |
| One or more active runs exist | `warn` |

This check never returns `block`. Concurrent runs of the same skill are permitted.
The warning informs the user that another run is in progress, which may compete for VRAM
or push costs above expectations — but the system does not prevent concurrent execution.

**`detail` schema:**
```json
{
  "active_run_count": "<integer>",
  "active_run_ids":   ["<run_id>"]
}
```

---

### Check 6 — History

**What it checks:**
The last 30 days of completed runs for this `skill_id`, querying `intent_log` for
`blocked_from_doing` entries per step. Surfaces recurring block patterns.

```sql
SELECT
    il.step_id,
    json_extract(il.blocked_reason_json, '$.block_category') AS block_category,
    COUNT(*) AS block_count
FROM   intent_log il
JOIN   workflow_runs wr ON wr.run_id = il.run_id
WHERE  wr.skill_id = ?
  AND  il.status   = 'blocked_from_doing'
  AND  wr.created_at >= datetime('now', '-30 days')
GROUP  BY il.step_id, block_category
ORDER  BY block_count DESC
LIMIT  10;
```

**Status rules:**
| Condition | Status |
|-----------|--------|
| No prior blocks in the last 30 days | `pass` |
| At least one step has been blocked at least once | `warn` |

This check never returns `block`. Historical patterns are informational — they indicate what
has gone wrong before, not what will go wrong now. The current-state checks (VRAM, Policy,
Cost, Context) handle blocking decisions.

**`detail` schema:**
```json
{
  "prior_run_count":          "<integer>",
  "prior_block_count":        "<integer>",
  "frequently_blocked_steps": [
    {
      "step_id":        "<string>",
      "block_category": "<string>",
      "block_count":    "<integer>"
    }
  ],
  "history_window_days": 30
}
```

**Low-confidence flag:** If `prior_run_count < 3`, append to `message`:
"(low confidence — fewer than 3 prior runs)". This also triggers `PRF-W-001`.

---

## Section 2 — Overall Status Aggregation

The Preflight Report's `overall_status` is the most severe status across all six checks.

| Condition | `overall_status` |
|-----------|-----------------|
| All checks return `pass` | `pass` |
| At least one `warn`, none are `block` | `warn` |
| At least one `block` | `block` |

---

### Override Eligibility by Check

| Check ID | Can block? | Overridable? | Reason if non-overridable |
|----------|-----------|-------------|--------------------------|
| `vram` | ✓ | ✓ yes | User accepts hardware risk |
| `policy` | ✓ | ✗ no | Policy violations require policy update or recompilation |
| `cost` | ✓ | ✓ yes | User accepts the cost overage |
| `context` | ✓ | ✗ no | Missing required context cannot be synthesized at runtime |
| `concurrency` | ✗ (warn only) | ✓ yes | — |
| `history` | ✗ (warn only) | ✓ yes | — |

---

### User Approval for `warn` Runs

**Manual trigger:** User sees the Preflight Modal and explicitly clicks "Run ▶" or
"Run with Warnings ▶". Approval is recorded as `user_approved: true`, `approved_at: ISO-8601`.

**Scheduler trigger:** The `auto_proceed_on_warn` field in the scheduled job configuration
determines behavior:
- `auto_proceed_on_warn: true` → run proceeds automatically; `user_approved` set to `true`
  with `authorized_by: "scheduler"`
- `auto_proceed_on_warn: false` (default) → run is held; user notification emitted

**Swarm trigger:** `warn` runs always proceed. Warnings are attached to the swarm step
record in the orchestration layer. `user_approved` is set to `true` with
`authorized_by: "swarm"`.

---

### Override of a `block` Run

When a user overrides a blocking check from the Preflight Modal:
- `user_approved: true` and `approved_at: ISO-8601` are written to the `preflight_reports` row
- `override_reasons` array is populated with one entry per overridden check:
  ```json
  { "check_id": "cost", "reason_provided": "approved by project lead" }
  ```
- Overriding a `policy` or `context` block is not permitted (see table above)
- A `block` report with non-overridable blocking checks has no "Run" button in the modal

---

## Section 3 — Preflight Report Schema

The sealed output of the Scheduler Preflight.

```json
{
  "preflight_id":       "<UUID v4>",
  "skill_id":           "<UUID v4>",
  "compilation_hash":   "<SHA-256 hex, 64 chars>",
  "policy_snapshot_id": "<string, current policy at evaluation time>",
  "evaluated_at":       "<ISO-8601 UTC>",
  "triggered_by":       "<'user' | 'scheduler' | 'swarm'>",
  "overall_status":     "<'pass' | 'warn' | 'block'>",

  "checks": [
    {
      "check_id": "<string>",
      "status":   "<'pass' | 'warn' | 'block'>",
      "message":  "<string>",
      "detail":   "<object | null>"
    }
  ],

  "estimated_total_cost": {
    "min_usd":  "<number>",
    "max_usd":  "<number>",
    "currency": "USD"
  },

  "user_approved":    "<boolean>",
  "approved_at":      "<ISO-8601 UTC | null>",
  "override_reasons": [
    {
      "check_id":        "<string>",
      "reason_provided": "<string | null>"
    }
  ]
}
```

**Field definitions:**

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `preflight_id` | string | ✓ | UUID v4; PK in `preflight_reports` |
| `skill_id` | string | ✓ | The skill being preflighted |
| `compilation_hash` | string | ✓ | Must match `skill_registry.compilation_hash` for this skill_id |
| `policy_snapshot_id` | string | ✓ | Current active policy at evaluation time (may differ from compile-time policy) |
| `evaluated_at` | string | ✓ | ISO-8601 UTC; preflight expiry = evaluated_at + 10 minutes |
| `triggered_by` | string | ✓ | One of: `user`, `scheduler`, `swarm` |
| `overall_status` | string | ✓ | Aggregate per Section 2 |
| `checks` | array | ✓ | Always exactly 6 entries in V1, one per check |
| `estimated_total_cost` | object | ✓ | Copied from `compiled_skill.execution_environment.estimated_cost_range` |
| `user_approved` | boolean | ✓ | `false` until user or scheduler approves |
| `approved_at` | string \| null | ✓ | `null` until approved |
| `override_reasons` | array | ✓ | Empty `[]` unless blocking checks were individually overridden |

---

## Section 4 — `preflight_reports` Table (Migration 0032)

```sql
CREATE TABLE IF NOT EXISTS preflight_reports (
    preflight_id       TEXT    PRIMARY KEY,
    skill_id           TEXT    NOT NULL,
    compilation_hash   TEXT    NOT NULL,
    policy_snapshot_id TEXT    NOT NULL,
    evaluated_at       TEXT    NOT NULL,
    triggered_by       TEXT    NOT NULL
                               CHECK(triggered_by IN ('user', 'scheduler', 'swarm')),
    overall_status     TEXT    NOT NULL
                               CHECK(overall_status IN ('pass', 'warn', 'block')),
    report_json        TEXT    NOT NULL,
    run_id             TEXT,
    user_approved      INTEGER NOT NULL DEFAULT 0,
    approved_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_preflight_skill_id  ON preflight_reports(skill_id);
CREATE INDEX IF NOT EXISTS idx_preflight_run_id    ON preflight_reports(run_id);
CREATE INDEX IF NOT EXISTS idx_preflight_evaluated ON preflight_reports(evaluated_at);
```

**Column rationale:**
- `run_id` — NULL when the run was blocked and never started; populated when the run proceeds.
  Not enforced as a DB FK — preflight records must be independently queriable (e.g., "show me
  all blocked preflight reports for this skill over the last 30 days") regardless of whether
  a corresponding `workflow_runs` row exists.
- `user_approved` — INTEGER boolean for efficient filtering without parsing `report_json`
- `approved_at` — NULL until approval; enables query: "all unapproved blocked reports today"
- `report_json` — full `PreflightReport` JSON including all check details; the individual
  denormalized columns (`overall_status`, `user_approved`, etc.) exist for query performance.
  `report_json` is authoritative; denormalized columns must match.

**Retention:**
Preflight reports follow the same 90-day retention window as `workflow_runs`.
They must be cleaned up before `workflow_runs` (no FK cascade):

```sql
-- Step 1: clean intent_log (no cascade from workflow_runs)
DELETE FROM intent_log
WHERE  run_id IN (SELECT run_id FROM workflow_runs WHERE created_at < datetime('now', '-90 days'));

-- Step 2: clean preflight_reports (no cascade from workflow_runs)
DELETE FROM preflight_reports
WHERE  evaluated_at < datetime('now', '-90 days');

-- Step 3: workflow_runs CASCADE deletes steps and artifacts
DELETE FROM workflow_runs WHERE created_at < datetime('now', '-90 days');
```

---

## Section 5 — Run Handler Enforcement

The Rust `start_workflow_run` command enforces the Preflight gate before any run begins.

**Enforcement sequence:**

```
invoke('start_workflow_run', { skillId, preflightId })
  │
  ├─→ Load PreflightReport WHERE preflight_id = preflightId
  │     Not found → PRF-E-006 (preflight was skipped — not permitted)
  │
  ├─→ Verify report.skill_id == skillId
  │   AND report.compilation_hash == skill_registry[skillId].compilation_hash
  │     Mismatch → PRF-E-007 (preflight was for a different skill version)
  │
  ├─→ Verify (NOW - report.evaluated_at) <= 10 minutes
  │     Stale → PRF-E-008 (report is stale — user must re-run preflight)
  │
  ├─→ Check overall_status:
  │     'pass'  → proceed directly
  │     'warn'  → verify user_approved = 1
  │                 if 0 AND triggered_by = 'user' → PRF-E-009 (approval required)
  │                 if 0 AND triggered_by = 'scheduler'/'swarm' → auto-approve per Section 2
  │     'block' → verify user_approved = 1
  │               AND all blocking checks appear in override_reasons
  │               AND no blocking check is non-overridable (policy, context)
  │                 if not fully covered → PRF-E-005 (run blocked by preflight)
  │
  └─→ INSERT workflow_runs row
       SET preflight_id = preflightId in report_json reference
       Proceed to Executor
```

**Preflight expiry (10 minutes):**
A Preflight Report is valid for 10 minutes after `evaluated_at`. If the user takes longer
than 10 minutes to review the modal and approve the run, the preflight is stale and must
be re-evaluated. This ensures hardware availability, policy state, and concurrency have not
materially changed since the check. The 10-minute window is configurable in a future version.

---

## Section 6 — Preflight Modal (UI Contract)

The Preflight Modal is shown for **manual** run triggers when `overall_status` is `warn`
or `block`. For `pass` status, the modal is NOT shown — the run proceeds immediately.

---

### Modal — `warn` State

```
┌──────────────────────────────────────────────────────────────────┐
│  ▶ Preflight Report — YouTube SEO Package                        │
│  Policy: policy-v1.2  |  Version: [a3f9c21b]  |  Est. $0.02–$0.15│
├──────────────────────────────────────────────────────────────────┤
│  [✓ pass]    VRAM          16.0 GB available, 8.0 GB required    │
│  [⚠ warn]    Policy        Policy updated since compilation       │
│  [✓ pass]    Cost          $0.15 max within $0.50 cap            │
│  [✓ pass]    Contexts      All required contexts present          │
│  [✓ pass]    Concurrency   No conflicting runs                   │
│  [⚠ warn]    History       step_3 blocked 2× in last 30 days     │
├──────────────────────────────────────────────────────────────────┤
│  ⚠ 2 warnings — review before proceeding                         │
│                                            [Cancel]  [Run ▶]     │
└──────────────────────────────────────────────────────────────────┘
```

### Modal — `block` with overridable checks

```
┌──────────────────────────────────────────────────────────────────┐
│  ⛔ Preflight Blocked — YouTube SEO Package                       │
├──────────────────────────────────────────────────────────────────┤
│  [✓ pass]    VRAM          16.0 GB available, 8.0 GB required    │
│  [✓ pass]    Policy        Policy unchanged, no new blocks        │
│  [⛔ block]   Cost          $0.60 exceeds cap $0.50               │
│               Est. over cap by $0.10   [Override Cost ▶]         │
│  [✓ pass]    Contexts      All required contexts present          │
│  [✓ pass]    Concurrency   No conflicting runs                   │
│  [✓ pass]    History       No prior blocks                        │
├──────────────────────────────────────────────────────────────────┤
│  Override reason (optional): [______________________________]    │
│                              [Cancel]  [Run with Override ▶]     │
└──────────────────────────────────────────────────────────────────┘
```

### Modal — `block` with non-overridable checks

```
┌──────────────────────────────────────────────────────────────────┐
│  ⛔ Preflight Blocked — YouTube SEO Package                       │
├──────────────────────────────────────────────────────────────────┤
│  [✓ pass]    VRAM          16.0 GB available, 8.0 GB required    │
│  [⛔ block]   Policy        step_4 blocked by rule POL-003        │
│               "This block cannot be overridden.                  │
│               Update the active policy to permit this action."   │
│  [✓ pass]    Cost          $0.15 max within $0.50 cap            │
│  [✓ pass]    Contexts      All required contexts present          │
│  [✓ pass]    Concurrency   No conflicting runs                   │
│  [✓ pass]    History       No prior blocks                        │
├──────────────────────────────────────────────────────────────────┤
│  [Cancel]                                                         │
└──────────────────────────────────────────────────────────────────┘
```

---

### Check Row Rendering

| Check status | Row style | Icon |
|-------------|-----------|------|
| `pass` | Green label | ✓ pass |
| `warn` | Amber label | ⚠ warn |
| `block` (overridable) | Red label + Override button | ⛔ block |
| `block` (non-overridable) | Red label + static message | ⛔ block |

---

### Preflight Tauri Commands

**Run a preflight check:**
```typescript
invoke('run_preflight', {
  skillId:     '<UUID>',
  triggeredBy: 'user' | 'scheduler' | 'swarm'
}) → PreflightReport
```

**Approve a warn/block report (with optional overrides):**
```typescript
invoke('approve_preflight', {
  preflightId:     '<UUID>',
  overrideReasons: [{ checkId: string, reasonProvided: string | null }]
}) → void
```

**Start a run (enforces preflight gate):**
```typescript
invoke('start_workflow_run', {
  skillId:     '<UUID>',
  preflightId: '<UUID>'
}) → { runId: string }
```

---

## Error Code Registry (Scheduler Preflight)

### ERROR codes

| Code | Trigger condition |
|------|------------------|
| `PRF-E-001` | Preflight report write to `preflight_reports` failed (SQLite error) |
| `PRF-E-002` | `skill_id` not found in `skill_registry` — cannot preflight an unregistered skill |
| `PRF-E-003` | VRAM check failed — Hardware Scanner returned no data or is unavailable |
| `PRF-E-004` | Cost check failed — `estimated_cost_range` missing from Compiled Skill `execution_environment` |
| `PRF-E-005` | `start_workflow_run` called with a `block` Preflight Report with no valid override on file |
| `PRF-E-006` | `start_workflow_run` called without a `preflight_id` — preflight was bypassed (not permitted) |
| `PRF-E-007` | Preflight `compilation_hash` does not match current `skill_registry` entry for this `skill_id` |
| `PRF-E-008` | Preflight report is stale — `evaluated_at` > 10 minutes ago; re-run preflight |
| `PRF-E-009` | `start_workflow_run` called with `triggered_by = 'user'` and `user_approved = 0` for a `warn` report |

### WARNING codes

| Code | Trigger condition |
|------|------------------|
| `PRF-W-001` | History check: `prior_run_count < 3` — pattern detection is low confidence |
| `PRF-W-002` | Preflight evaluation time > 500 ms — performance degraded (check DB query latency) |
| `PRF-W-003` | User approved a preflight report more than 5 minutes after `evaluated_at` — state may have changed since check |

---

## Acceptance Tests

### Must ACCEPT

1. Preflight for a skill with two local steps, `max_vram_gb = 8.0`, Hardware Scanner reports
   16.0 GB available → vram check: `pass`, `utilization_pct: 50`.

2. Preflight for a skill with no local steps (`max_vram_gb = 0`) → vram check: `pass`
   (immediate; Hardware Scanner not queried).

3. Preflight where compiled `policy_snapshot_id = "policy-v1.2"` and current policy is
   also `"policy-v1.2"`, no steps blocked → policy check: `pass`.

4. Preflight where compiled `policy_snapshot_id = "policy-v1.2"`, current policy is
   `"policy-v1.3"`, but no step actions are newly blocked → policy check: `warn`.

5. Preflight where `estimated_max_usd: 0.10`, `session_cap_usd: 0.50` → cost check:
   `pass`, `cap_utilization_pct: 20`.

6. Preflight where `estimated_max_usd: 0.42`, `session_cap_usd: 0.50` (84% utilization)
   → cost check: `warn`.

7. Preflight where all `reads_context` declarations resolve to existing `context_registry` rows
   → context check: `pass`.

8. Preflight with no prior `blocked_from_doing` entries in the last 30 days → history check:
   `pass`, `prior_run_count: 0`.

9. Preflight with `overall_status = 'pass'` and `triggered_by = 'user'` → Preflight Modal
   NOT shown; run proceeds immediately.

10. Preflight with `overall_status = 'warn'` and `triggered_by = 'user'` → Preflight Modal
    shown with warning rows; user clicks "Run ▶" → `user_approved = 1` recorded, run proceeds.

### Must REJECT

1. `run_preflight` called with a `skill_id` not in `skill_registry` → `PRF-E-002`.

2. Preflight where Hardware Scanner is unavailable → vram check cannot complete → `PRF-E-003`;
   the preflight report write fails, run blocked.

3. Preflight where `max_vram_gb = 12.0` and Hardware Scanner reports 4.0 GB available →
   vram check: `block`; `overall_status: 'block'`.

4. Preflight where current policy now statically blocks `step_4` (policy changed since
   compilation) → policy check: `block`; `overall_status: 'block'`; Override button NOT
   shown in modal for the policy row.

5. Preflight where `estimated_max_usd: 0.60` and `session_cap_usd: 0.50` → cost check:
   `block`, `over_cap_by_usd: 0.10`; Override button shown; `overall_status: 'block'`
   until override recorded.

6. Preflight where required `brand_profile:example_orchard` context is absent from
   `context_registry` → context check: `block`; Override button NOT shown; user must
   create the context object.

7. `start_workflow_run` called with a `preflight_id` whose report has `overall_status = 'block'`
   and `user_approved = 0` → `PRF-E-005`; no `workflow_runs` row written.

8. `start_workflow_run` called with a `preflight_id` whose `evaluated_at` is 12 minutes ago
   → `PRF-E-008`; stale report; user must re-run preflight.

9. `start_workflow_run` called without any `preflight_id` → `PRF-E-006`; the Executor never
   runs without a preflight report on file.

10. `start_workflow_run` called with a `preflightId` whose `compilation_hash` does not match
    the current `skill_registry` entry for `skillId` (skill was recompiled after preflight
    was run) → `PRF-E-007`.

---

## Change Log

| Version | Date | Change |
|---------|------|--------|
| 1.0.0 | 2026-05-20 | Initial contract — defines six preflight checks, Preflight Report schema, `preflight_reports` table (Migration 0032), run handler enforcement, Preflight Modal UI contract, Tauri command signatures, and error code registry. |

---

*More AI by Trier OS — Built by Doug Trier*
