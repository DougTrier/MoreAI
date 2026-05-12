# Skill Builder Compile Contract — v1.0.0

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

> **Status:** Locked — planning phase closed 2026-05-03.
> This document is the root spec. State Store, Quality Gate, Transparency Panel,
> Swarm Mode, and Scheduler all depend on the shape defined here.
> No downstream spec is complete until this contract is ratified.

---

## Purpose

A Skill is a named, sandboxed, reusable capability built from registered Worker actions.
Before a Skill can be registered or executed, it must pass through the Compiler — an
11-check validation gate that rejects any Skill that cannot prove it can do what it declares.

**The Compiler is not a linter. It is a gatekeeper.**

A Skill that fails any check is rejected entirely. There is no partial compilation.
There is no "run it anyway." A rejected Skill has no entry in the Skill Registry,
no run record in the State Store, and no entry in the Intent Log. It does not exist
as an executable unit until it passes all 11 checks.

**What the Compiler produces:**
A sealed, versioned, policy-bound Compiled Skill artifact — a JSON record that the
DAG Executor consumes. The Compiled Skill is the only form of a Skill that the system
will execute. Natural language descriptions, drafts, and unvalidated JSON are never
dispatched to workers.

---

## Compiler Architecture

```
User Intent (natural language)
  ↓
Skill Planner (LLM — generates Skill Draft JSON)
  ↓
Skill Draft JSON (unvalidated — cannot execute)
  ↓
┌─────────────────────────────────────────────────────┐
│  COMPILER (11-check validation gate)                │
│                                                     │
│  Check  1 — Input Schema                           │
│  Check  2 — Worker Allowlist                       │
│  Check  3 — Output Definition                      │
│  Check  4 — Failure Handling                       │
│  Check  5 — Execution Context Declaration          │
│  Check  6 — DAG Acyclicity                         │
│  Check  7 — Context Registry References            │
│  Check  8 — Resource Declaration                   │
│  Check  9 — Policy Pre-flight                      │
│  Check 10 — Idempotency Classification             │
│  Check 11 — Quality Gate Binding                   │
│                                                     │
│  Any check fails → REJECT (error code + message)   │
│  All checks pass → ACCEPT (sealed artifact)        │
└─────────────────────────────────────────────────────┘
  ↓ ACCEPT only
Compiled Skill (sealed JSON artifact — registered in Skill Registry)
  ↓
DAG Executor (dispatches steps to Workers)
```

**Invariant:** Natural language never reaches a Worker directly.
Every execution path passes through the Compiler.

---

## The 11-Check Validation Gate

Checks run in order. The first failure stops compilation and returns the error.
Checks do not run in parallel — ordering matters for error quality.

---

### Check 1 — Input Schema

**What it validates:**
Every input declared in the Skill's `inputs` array must have:
- `name` (string, non-empty, unique within the inputs array)
- `type` (one of: `string`, `number`, `boolean`, `file_path`, `url`, `context_ref`)
- `required` (boolean)

Every input referenced in any step's `input_map` must appear in the `inputs` array.
No undeclared inputs may be used inside a step.

**Failure conditions:**
- `SKB-E-001` — Input referenced in step not declared in inputs array
- `SKB-E-002` — Declared input missing required field (`name`, `type`, or `required`)
- `SKB-E-003` — Duplicate input name in inputs array

**Why this check exists:**
Without declared inputs, the step receives unexpected data types or null values at
runtime. Runtime type failures in workers produce opaque errors. The Compiler catches
this before any API call or model dispatch occurs.

---

### Check 2 — Worker Allowlist

**What it validates:**
Every `action` referenced in every step must exist in the Worker Registry at compile time.
The action must be registered, active (not deprecated or disabled), and permitted for
Skill use (not restricted to internal system use only).

**Failure conditions:**
- `SKB-E-010` — Action not found in Worker Registry
- `SKB-E-011` — Action exists but is deprecated — use replacement action
- `SKB-E-012` — Action exists but is restricted to system use — not callable from Skills

**Why this check exists:**
This is the security boundary. Skills can only call what is explicitly registered and
allowlisted. No raw shell execution. No arbitrary HTTP calls. No importing code.
An action that doesn't exist in the registry cannot be executed — this is enforced
at compile time, not as a runtime policy check.

---

### Check 3 — Output Definition

**What it validates:**
Every step that produces an artifact consumed by a downstream step or declared as a
Skill-level output must have an `output` block with:
- `type` (one of: `text`, `file`, `json`, `audio`, `video`, `image`, `3d_model`)
- `destination` (relative path within the declared workspace — no absolute paths)
- `schema` (required for `json` type — JSON Schema reference or inline schema)

The Skill-level `outputs` array must reference at least one step output by `step_id`.

**Failure conditions:**
- `SKB-E-020` — Step produces artifact consumed downstream but has no output block
- `SKB-E-021` — Output block missing required field (`type` or `destination`)
- `SKB-E-022` — Output destination is an absolute path (not permitted — workspace-relative only)
- `SKB-E-023` — JSON output type declared without schema
- `SKB-E-024` — Skill-level outputs array is empty — skill produces no declared output

**Why this check exists:**
Without declared outputs, downstream steps don't know where to find artifacts.
The State Store cannot record output hashes without knowing where outputs land.
The Lineage Graph (Phase 24C) cannot trace causality without output declarations.

---

### Check 4 — Failure Handling

**What it validates:**
Every step must declare exactly one failure behavior from:
- `retry(n)` — retry up to n times on transient failure (n: 1–10)
- `fallback(action_id)` — on failure, run this alternative action instead
- `abort` — on failure, halt the entire skill run immediately

A step with `retry(n)` may additionally declare a `fallback` that runs if all retries
are exhausted.

**Failure conditions:**
- `SKB-E-030` — Step has no failure handling declared
- `SKB-E-031` — retry count is 0 or exceeds 10
- `SKB-E-032` — fallback action_id not found in Worker Registry
- `SKB-E-033` — fallback action is the same as the step's primary action (infinite loop)

**Why this check exists:**
Without declared failure behavior, a failed step produces undefined execution state.
Does it retry? Does it skip? Does it crash the run? The Compiler forces this decision
to be made at skill-design time, not at 2am when a production run fails.

---

### Check 5 — Execution Context Declaration

**What it validates:**
Every step must declare `execution_context` as one of: `local`, `cloud`, `bridge`.
This declaration is made at compile time and is immutable at runtime.
The Executor does not infer execution context — it reads the declaration.

Additional rules:
- Steps with `execution_context: local` must have `required_vram_gb` declared
  (0 for CPU-only steps, positive integer for GPU steps)
- Steps with `execution_context: cloud` must have `source_class: cloud` declared
- Steps with `execution_context: bridge` must have a `bridge_node_id` or
  `bridge_node_tag` declared

**Failure conditions:**
- `SKB-E-040` — Step missing execution_context declaration
- `SKB-E-041` — Local step missing required_vram_gb
- `SKB-E-042` — Cloud step missing source_class
- `SKB-E-043` — Bridge step missing bridge_node_id or bridge_node_tag

**Why this check exists:**
Phase 11E rule: execution context is declared at compile time, never inferred at runtime.
Runtime context discovery (checking if a local model is available, falling back to cloud
silently) violates Invariant 2 (Explicit Intent). The user must know before dispatch
whether a step will run locally or send data to a cloud provider.

---

### Check 6 — DAG Acyclicity

**What it validates:**
The dependency graph formed by all `depends_on` declarations must be a valid
directed acyclic graph. Kahn's topological sort is run over the steps array.
If the sort cannot complete (cycle detected), compilation fails.

Additional rules:
- Every `step_id` referenced in a `depends_on` array must exist in the steps array
- No step may declare itself in its own `depends_on`
- `step_id` values must be unique within the Skill

**Failure conditions:**
- `SKB-E-050` — Circular dependency detected (cycle includes these step IDs: ...)
- `SKB-E-051` — depends_on references step_id that does not exist
- `SKB-E-052` — Step references itself in depends_on
- `SKB-E-053` — Duplicate step_id in steps array

**Why this check exists:**
A cyclic DAG produces an infinite execution loop. Kahn's algorithm is already used
in Campaign Center and Workflow Builder — the Compiler applies the same check to
Skills to guarantee the execution graph is always finite and deterministic.

---

### Check 7 — Context Registry References

**What it validates:**
Every `reads_context` declaration in any step must reference a valid context type.
V1 valid types: `brand_profile`, `session_summary`, `audience_profile`, `performance_signal`.

If a `reads_context` entry includes an instance identifier
(e.g., `brand_profile:example_orchard`), the Compiler validates that the base type
is valid. Instance existence is validated at execution time, not compile time
(the instance may not exist yet when the Skill is compiled).

**Failure conditions:**
- `SKB-E-060` — Context type not in V1 Context Registry (invalid type name)
- `SKB-E-061` — Malformed context reference (missing base type before colon)

**Why this check exists:**
A step that references a non-existent context type receives null context at runtime.
Null context propagated into a generation step produces subtly wrong output with no
visible error. The Compiler surfaces this immediately.

---

### Check 8 — Resource Declaration

**What it validates:**
This check is an extension of Check 5 with stricter numeric validation:

- `required_vram_gb` for local steps must be a non-negative number
- If `required_vram_gb` exceeds 24, a WARNING is issued (not an error) — high VRAM
  steps are valid but flagged for user awareness
- Cloud steps must not declare `required_vram_gb` (cloud workers manage their own resources)
- Steps with `execution_context: cloud` must not declare private-class data inputs
  unless the Skill's privacy policy explicitly permits cloud processing of that data class

**Failure conditions:**
- `SKB-E-070` — required_vram_gb is negative
- `SKB-E-071` — Cloud step declares required_vram_gb (not applicable for cloud workers)
- `SKB-E-072` — Cloud step receives private-class data input without explicit privacy override

**Warnings:**
- `SKB-W-010` — required_vram_gb exceeds 24 GB — verify hardware availability

**Why this check exists:**
A local step without a VRAM declaration can silently exhaust GPU memory, crashing
the local model server mid-run. The Hardware Scanner (Phase 5A) uses these
declarations to warn users before dispatch if their hardware is insufficient.

---

### Check 9 — Policy Pre-flight

**What it validates:**
The active Policy Schema is loaded at compile time. Every step's declared action
is checked against the static (preflight) rules in the policy.

This is a static check only — it catches actions that are unconditionally blocked
by policy regardless of runtime state. Dynamic policy checks (per-step boundary
enforcement) happen at execution time via the Policy Engine.

**Failure conditions:**
- `SKB-E-080` — Step action is statically blocked by active policy
  (includes: policy rule ID, rule description, action name)

**Why this check exists:**
Catching a policy violation at compile time is better than catching it at runtime —
no wasted model dispatch, no partial state written, no confusing mid-run failure.
The Intent Log shows "blocked at compile time" which is a stronger governance
signal than "blocked at step 4 of 7."

---

### Check 10 — Idempotency Classification

**What it validates:**
Every step must declare `idempotency_class` as one of:
- `idempotent` — safe to retry; same inputs always produce the same or equivalent output
- `non_idempotent` — retry produces different output by design (generative steps)

This declaration must match the Worker Registry's classification for the same action.
If the Worker Registry classifies an action as `non_idempotent` and the Skill declares
it as `idempotent`, compilation fails — the Skill cannot claim stronger idempotency
guarantees than the worker itself provides.

**Failure conditions:**
- `SKB-E-090` — Step missing idempotency_class declaration
- `SKB-E-091` — Step declares idempotency_class that conflicts with Worker Registry
  classification for the same action (Skill says idempotent, Worker says non_idempotent)

**Why this check exists:**
Idempotency key = `workflow_run_id + step_id`. Retries must not duplicate side effects
for idempotent steps, and must intentionally produce new output for non-idempotent steps.
This classification must be explicit — the Executor cannot safely infer it at runtime.

---

### Check 11 — Quality Gate Binding

**What it validates:**
Every step that produces an artifact that is either:
- Consumed by a downstream step, OR
- Declared in the Skill's `outputs` array

...must have a quality gate bound to it. The gate can be:
- Declared on the step directly: `quality_gate: { min_score: 0.75, dimensions: [...] }`
- Inherited from the Skill level: `quality_gate: "inherit"` (uses Skill's default gate)
- Inherited from global settings: `quality_gate: "global"` (uses Settings → Quality Gate default)

A step cannot have `quality_gate: null` if it produces a consumed artifact.
The absence of a quality gate declaration on an artifact-producing step is a compile error,
not a default. Silence is not consent.

**Failure conditions:**
- `SKB-E-100` — Artifact-producing step has no quality_gate declaration
- `SKB-E-101` — quality_gate declared as null on artifact-producing step

**Warnings:**
- `SKB-W-020` — quality_gate: "global" used — output quality depends on user's global
  settings which may be changed independently of this Skill

**Why this check exists:**
This enforces the conditional checkpointing rule: "Only verified state can advance."
A step that produces output consumed by downstream steps must have its output
quality-gated before the checkpoint is written. Without this check, a Skill author
could silently omit quality gates and ship unverified output downstream.

---

## Severity Matrix

| Severity | Code prefix | Compilation result | User action required |
|----------|-------------|-------------------|---------------------|
| `FATAL`  | `SKB-F-xxx` | Rejected — validator cannot continue | Fix structural issue (malformed JSON, null root) |
| `ERROR`  | `SKB-E-xxx` | Rejected — specific rule violation | Fix the declared violation before resubmitting |
| `WARNING`| `SKB-W-xxx` | Accepted with flag — skill runs but is annotated | Review and acknowledge, or resolve |
| `INFO`   | `SKB-I-xxx` | Accepted — optimization opportunity noted | No action required |

**Rules:**
- Any `FATAL` or `ERROR` → compilation fails, no Compiled Skill artifact produced
- Any number of `WARNING` or `INFO` → compilation succeeds, flags attached to artifact
- Warnings are visible in the Skill Builder UI and in the Intent Log before first run
- Warnings are stored in the Compiled Skill artifact — they persist across runs

---

## Error Code Registry (V1)

### FATAL codes

| Code | Trigger condition |
|------|------------------|
| `SKB-F-001` | Skill definition cannot be parsed as JSON |
| `SKB-F-002` | Root object is null or not an object |
| `SKB-F-003` | Missing required top-level field: `name`, `version`, or `steps` |
| `SKB-F-004` | `steps` is not an array or is empty |

### ERROR codes

| Code | Check | Trigger condition |
|------|-------|------------------|
| `SKB-E-001` | 1 | Input referenced in step not declared in inputs array |
| `SKB-E-002` | 1 | Declared input missing `name`, `type`, or `required` |
| `SKB-E-003` | 1 | Duplicate input name |
| `SKB-E-010` | 2 | Action not found in Worker Registry |
| `SKB-E-011` | 2 | Action is deprecated — replacement action in message |
| `SKB-E-012` | 2 | Action is restricted to system use |
| `SKB-E-020` | 3 | Artifact-producing step has no output block |
| `SKB-E-021` | 3 | Output block missing `type` or `destination` |
| `SKB-E-022` | 3 | Output destination is an absolute path |
| `SKB-E-023` | 3 | JSON output type declared without schema |
| `SKB-E-024` | 3 | Skill-level outputs array is empty |
| `SKB-E-030` | 4 | Step has no failure handling declared |
| `SKB-E-031` | 4 | retry count is 0 or exceeds 10 |
| `SKB-E-032` | 4 | fallback action_id not in Worker Registry |
| `SKB-E-033` | 4 | fallback action is same as primary action |
| `SKB-E-040` | 5 | Step missing execution_context |
| `SKB-E-041` | 5 | Local step missing required_vram_gb |
| `SKB-E-042` | 5 | Cloud step missing source_class |
| `SKB-E-043` | 5 | Bridge step missing bridge_node_id or bridge_node_tag |
| `SKB-E-050` | 6 | Circular dependency — affected step IDs in message |
| `SKB-E-051` | 6 | depends_on references nonexistent step_id |
| `SKB-E-052` | 6 | Step references itself in depends_on |
| `SKB-E-053` | 6 | Duplicate step_id in steps array |
| `SKB-E-060` | 7 | Context type not valid for V1 Context Registry |
| `SKB-E-061` | 7 | Malformed context reference |
| `SKB-E-070` | 8 | required_vram_gb is negative |
| `SKB-E-071` | 8 | Cloud step declares required_vram_gb |
| `SKB-E-072` | 8 | Cloud step receives private-class data without privacy override |
| `SKB-E-080` | 9 | Action statically blocked by active policy — rule ID in message |
| `SKB-E-090` | 10 | Step missing idempotency_class |
| `SKB-E-091` | 10 | idempotency_class conflicts with Worker Registry classification |
| `SKB-E-100` | 11 | Artifact-producing step has no quality_gate declaration |
| `SKB-E-101` | 11 | quality_gate explicitly set to null on artifact-producing step |

### WARNING codes

| Code | Trigger condition |
|------|------------------|
| `SKB-W-010` | required_vram_gb exceeds 24 GB |
| `SKB-W-020` | quality_gate: "global" used — depends on user's mutable global settings |
| `SKB-W-030` | Creative step (generate_text, generate_image) produces user-visible output with no explicit quality gate (gate inherited from global) |
| `SKB-W-040` | Cloud step has no cost ceiling declared — will inherit global cap |
| `SKB-W-050` | No session_summary write declared — skill won't contribute to the learning loop |

### INFO codes

| Code | Trigger condition |
|------|------------------|
| `SKB-I-001` | Step output is cacheable — result can be reused when input_hash matches |
| `SKB-I-002` | Steps with no mutual dependencies detected — parallel execution available |
| `SKB-I-003` | Skill has no audience_profile context read — output will not be audience-tailored |

---

## Compiled Skill Schema (Compiler Output)

When all 11 checks pass, the Compiler produces a Compiled Skill artifact.
This is the only form the Executor will consume.

```json
{
  "compiled_skill": {
    "skill_id": "<UUID v4>",
    "name": "YouTube SEO Package",
    "version": "1.0.0",
    "status": "accepted",
    "compiled_at": "<ISO-8601 timestamp>",
    "compiler_version": "1.0.0",
    "compilation_hash": "<SHA-256 of canonical sorted-key JSON of source skill definition>",
    "policy_snapshot_id": "<ID of Policy Schema active at compile time>",
    "worker_registry_version": "<version of Worker Registry checked against>",

    "inputs": [
      {
        "name": "video_url",
        "type": "url",
        "required": true
      }
    ],

    "outputs": [
      {
        "step_id": "step_7",
        "type": "file",
        "destination": "outputs/seo_package/"
      }
    ],

    "steps": [
      {
        "step_id": "step_1",
        "action": "fetch_video_metadata",
        "execution_context": "cloud",
        "source_class": "cloud",
        "idempotency_class": "idempotent",
        "input_map": { "url": "inputs.video_url" },
        "output": {
          "type": "json",
          "destination": "workspace/step_1_meta.json",
          "schema": "video_metadata_v1"
        },
        "failure": { "retry": 3, "fallback": null, "on_exhausted": "abort" },
        "quality_gate": "inherit",
        "depends_on": []
      }
    ],

    "quality_gate_default": {
      "min_score": 0.75,
      "dimensions": ["seo", "readability", "brand"]
    },

    "warnings": [
      {
        "code": "SKB-W-040",
        "step_id": "step_1",
        "message": "Cloud step has no cost ceiling declared — will inherit global cap"
      }
    ],

    "execution_environment": {
      "requires_local": false,
      "requires_cloud": true,
      "requires_bridge": false,
      "max_vram_gb": 0,
      "estimated_cost_range": { "min_usd": 0.02, "max_usd": 0.15 }
    }
  }
}
```

**Seal guarantee:** Once a Compiled Skill is registered, its `compilation_hash` is
immutable. Any modification to the source skill definition requires recompilation —
the old compiled artifact is not updated in place, a new one is produced.

---

## State Store Integration

The Compiled Skill artifact is stored in the State Store at registration time.

```
skill_registry table
  skill_id           UUID (PK)
  name               TEXT
  version            TEXT
  compilation_hash   TEXT
  compiled_at        TIMESTAMP
  compiler_version   TEXT
  policy_snapshot_id TEXT
  worker_registry_v  TEXT
  artifact_json      JSON (full compiled_skill object)
  status             TEXT ("active" | "deprecated" | "withdrawn")
```

When a Skill run begins, the Executor reads the `artifact_json` — not the source
skill definition. The source is archived; the compiled artifact is authoritative.

`workflow_run_steps` records reference the `skill_id` and `compilation_hash` so
every run is traceable to the exact compiled version that executed it.

---

## Policy Engine Integration

At compile time (Check 9), the Compiler loads the static rules from the active
Policy Schema and rejects any action that is unconditionally blocked.

At execution time, the Policy Engine performs dynamic per-step boundary checks
against the runtime state (network availability, current VRAM, active data
classification). These are separate from the compile-time checks — the Policy
Engine enforces both.

The `policy_snapshot_id` in the Compiled Skill artifact records which policy was
active at compile time. If the Policy Schema is updated after compilation, the
Executor will surface a warning: "Policy updated since skill was compiled — static
checks may be stale. Recompile recommended." The Skill will still run (dynamic
checks at runtime cover the gap) but the warning appears in the Intent Log.

---

## Execution Environment Boundary Integration

Check 5 enforces Phase 11E: execution context is declared at compile time.
The Compiled Skill's `execution_environment` summary block lets the Executor, the
Resource Manager, and the UI verify hardware/connectivity requirements before
dispatch — without re-parsing every step's declarations.

The Hardware Scanner (Phase 5A) reads `max_vram_gb` from this block when the user
attempts to run the Skill, and warns if their local hardware is insufficient.

---

## Acceptance Tests

These are the pass/fail cases the Compiler implementation must satisfy.

### Must ACCEPT

1. A Skill with one step, all 11 fields correct, no deps, `quality_gate: "global"` → accepted with `SKB-W-020`
2. A Skill with five steps in a valid linear chain → accepted
3. A Skill with parallel steps (two steps with no mutual deps) → accepted with `SKB-I-002`
4. A Skill with a retry(3) + fallback(action_B) where action_B is in the registry → accepted
5. A Skill where a creative step declares `quality_gate: { min_score: 0.80 }` → accepted clean

### Must REJECT

1. A Skill where step_2 depends_on step_2 (self-loop) → `SKB-E-052`
2. A Skill where step A depends_on step B, step B depends_on step A → `SKB-E-050`
3. A Skill where step_1 calls action `generate_image_v2` not in Worker Registry → `SKB-E-010`
4. A Skill where a local step has no `required_vram_gb` → `SKB-E-041`
5. A Skill where step_3 produces a JSON artifact consumed by step_4, with no output schema → `SKB-E-023`
6. A Skill where step_5 produces the final output with no quality_gate declaration → `SKB-E-100`
7. A Skill with `execution_context` missing on step_2 → `SKB-E-040`
8. A Skill where the inputs array is absent → `SKB-F-003`
9. A Skill that calls an action statically blocked by active policy → `SKB-E-080`
10. A Skill where step idempotency_class says `idempotent` but Worker Registry says `non_idempotent` → `SKB-E-091`

---

## Change Log

| Version | Date | Change |
|---------|------|--------|
| 1.0.0 | 2026-05-03 | Initial contract — locked from planning phase |

---

*More AI by Trier OS — Built by Doug Trier*
