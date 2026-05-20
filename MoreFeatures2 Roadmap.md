# More Features 2 Roadmap

Features identified for future development, sourced from competitive analysis, architectural research, and scaling requirements.

**Ordering:** Items are ranked by UX value — the highest user-felt improvement first. Build order may differ due to dependencies; see each item's dependency note.

---

## 1. Sequential Agent Decomposition — Staged Pipeline Swarm

**Source:** Competitive analysis of FreeBuff/Codebuff architecture (May 2026) — concept only; all implementation is original.

**UX value:** Foundation for every other item on this list. Better outputs on every complex task. Without this, items 2–12 have nothing to plug into.

**Summary:**
Our current swarm runs all branches in parallel and merges at the end. That model is fast and works well for exploratory tasks where you want diverse simultaneous opinions. But it has a ceiling: each branch starts blind. No branch knows what the others are doing, what the research says, or what the plan is. They all guess.

The staged pipeline flips the model: agents execute in ordered layers, each layer receiving the output of the previous one as grounded context. The result is a chain of focused specialists where every downstream agent builds on what was already established — not on its own cold interpretation of the original prompt.

**The performance case:**
A parallel swarm produces N independent answers and merges them. A staged pipeline produces one answer that was built, checked, and refined by N specialized agents. For tasks where correctness matters more than diversity of opinion, the staged model wins.

---

### Tier Architecture — How It Scales

The same execution engine powers all three tiers. The difference is depth.

---

#### Tier 1 — Local Pipeline (2 agents)

**Target:** Users with no API keys, running Ollama only.

**Two-agent chain — the minimum viable pipeline:**

```
[Stage 1]  Scout     — Reads the prompt, extracts key constraints,
                       summarizes what's needed. Output: structured brief.

[Stage 2]  Executor  — Receives the Scout's brief as grounded context,
                       produces the final output.
```

**Why 2 and not 1:**
The Scout does not answer the question. It does one job: read the prompt carefully and produce a clean, structured brief that removes ambiguity. The Executor then works from that brief, not the raw user prompt. This eliminates the most common failure mode of solo-model outputs — misreading what was actually asked.

**Resource cost:** Two sequential calls to the same local model. Total latency is roughly 2× a single call, but output quality is meaningfully higher on complex prompts.

**Context pass:** Scout output is injected into Executor's system prompt as `## Task Brief` before execution begins.

---

#### Tier 2 — Global Pipeline (3–10 agents)

**Target:** Users with API keys (Anthropic, OpenAI, OpenRouter, etc.) or a strong local setup.

**Full pipeline with research, planning, parallel execution, and review:**

```
[Stage 1]  Scout         — Analyzes prompt, identifies domain, extracts constraints.
                           1 agent. Cheap/fast model preferred.

[Stage 2]  Architect     — Receives Scout brief. Decomposes goal into numbered
                           subtasks. Assigns each subtask a role. Produces a
                           structured plan: {subtask_id, role, instruction}.
                           1 agent. Reasoning-capable model preferred.

[Stage 3]  Specialists   — Each receives: full Scout brief + Architect plan +
                           their own subtask instruction. Execute in parallel.
                           2–6 agents. Matched by strength (code, creative,
                           factual, math, reasoning).

[Stage 4]  Conductor     — Receives all Specialist outputs. Merges into coherent
                           unified response. Resolves contradictions, fills gaps.
                           1 agent. Strong model preferred.

[Stage 5]  Critic        — Receives Conductor output + original Scout brief.
                           Adversarially identifies errors, gaps, and
                           inconsistencies. Does not produce an answer.
                           1 agent. Independent from Conductor model.

[Stage 6]  Finalizer     — Receives Conductor output + Critic report.
                           Produces the final answer incorporating fixes.
                           1 agent. Same or stronger than Conductor.
```

**Agent count math:**
- 1 Scout + 1 Architect + N Specialists + 1 Conductor + 1 Critic + 1 Finalizer
- Minimum: 1+1+2+1+1+1 = 7
- Maximum: 1+1+6+1+1+1 = 11 (cap Specialists at 6 in Global tier)

**Context discipline:**
Each stage receives exactly the context it needs — no more. Specialists do not see each other's outputs (preventing anchoring). The Conductor sees everything. The Critic only sees the final merged output and the original brief — it must judge the output on its own merits, not defend the Specialists.

---

#### Tier 3 — Custom Pipeline (12–40+ agents)

**Target:** Power users building domain-specific workflows, research tasks, or long-horizon generation.

**DAG execution model — layers are user-composable:**

```
Layer 0:  Intent Analysis     [1 agent]
          Reads raw prompt. Identifies task type, domain, required outputs,
          and quality criteria. Writes a structured IntentManifest.

Layer 1:  Domain Decomposition [2–4 agents, parallel]
          Each domain expert receives the IntentManifest and defines the
          scope of their domain within the task.

Layer 2:  Research Gathering   [1–N agents per domain, parallel]
          Each researcher digs into their domain slice. Can invoke web
          agent, document extractor, or other tools.

Layer 3:  Domain Synthesis     [1 per domain, parallel]
          Each synthesizer collapses the research for its domain into
          a structured finding block.

Layer 4:  Cross-Domain Bridge  [2–3 agents, parallel]
          Identifies dependencies, conflicts, and intersections between
          domain findings.

Layer 5:  Specialist Execution [N agents, parallel]
          Execute the actual task deliverable in their specialty
          (write code, draft copy, produce analysis, etc.).

Layer 6:  Review Panel         [3–5 agents, independent, parallel]
          Each reviewer checks a different quality dimension:
          correctness, completeness, consistency, risk, style.

Layer 7:  Arbitration          [1 agent]
          Receives all Review Panel verdicts. Resolves conflicts.
          Produces a ranked change list.

Layer 8:  Final Assembly       [1 agent]
          Applies the change list to the Specialist outputs.
          Produces the deliverable.
```

**Agent count example:**
1 + 4 + 8 + 4 + 3 + 10 + 5 + 1 + 1 = 37 agents for a large research+code task.

**The 40+ case is not exotic.** A legal document review, a multi-module codebase generation, or a multi-section research report legitimately needs this depth. The DAG ensures that agents are only waiting on what they actually depend on — not on unrelated agents finishing.

---

### Execution Engine Design

The current swarm engine runs all branches in parallel with a conductor merge at the end. The staged pipeline adds two new concepts without breaking existing behavior.

#### New Concepts

**`stage: u8`** — Execution layer. Stage 0 runs first. All agents at stage N wait for all agents at stage N-1 to complete before starting. Agents at the same stage run in parallel (current behavior unchanged within a stage).

**`depends_on: Vec<BranchId>`** — Fine-grained dependency for DAG mode. A branch can declare it waits on a specific subset of prior agents, not the entire prior stage. Enables the Cross-Domain Bridge pattern above. See Item 11 for the execution algorithm that resolves this.

**`context_injection: ContextPassRule`** — Defines exactly what prior outputs get injected into this branch's context, and how:

```
ContextPassRule {
  source_stages: Vec<u8>,          // which stages' output to pull
  source_branch_ids: Vec<String>,  // or specific branches
  inject_as: "brief" | "plan" | "findings" | "output" | "critique",
  truncate_to_tokens: Option<u32>, // enforce a context budget
}
```

**`sub_swarm: Option<SwarmId>`** — A branch can itself be a swarm. For the 40+ case, a "Domain Synthesis" branch can internally run its own 3-agent micro-pipeline. The parent swarm sees only the final output.

#### Existing concepts unchanged

- `role`, `task`, `model_id`, `assignment_mode` — all unchanged
- `convergence_check` — still fires when parallel branches agree early
- `semantic_dedup` — still eliminates near-duplicate task branches
- `context_mode` (full/compressed/utility) — still controls trust during merge
- `score_store.db` provenance — every stage's output is recorded as before

#### Backward compatibility

A swarm with no `stage` values set behaves identically to today — all branches run at stage 0 in parallel, conductor merges at the end. No existing swarms break.

---

### Database Schema Additions

New columns on `swarm_branches`:

```sql
ALTER TABLE swarm_branches ADD COLUMN stage INTEGER NOT NULL DEFAULT 0;
ALTER TABLE swarm_branches ADD COLUMN depends_on TEXT;      -- JSON array of branch IDs
ALTER TABLE swarm_branches ADD COLUMN context_injection TEXT; -- JSON ContextPassRule
ALTER TABLE swarm_branches ADD COLUMN is_sub_swarm INTEGER NOT NULL DEFAULT 0;
ALTER TABLE swarm_branches ADD COLUMN sub_swarm_id TEXT;    -- FK into swarm_runs if sub_swarm
```

New table for stage-level context handoffs:

```sql
CREATE TABLE swarm_stage_handoffs (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES swarm_runs(id),
    from_stage  INTEGER NOT NULL,
    to_stage    INTEGER NOT NULL,
    branch_id   TEXT NOT NULL,
    inject_as   TEXT NOT NULL,
    content     TEXT NOT NULL,
    token_count INTEGER,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
```

---

### Model Assignment by Stage

The Easy Button already assigns models by `task_strength`. The staged pipeline adds a **stage preference** on top:

| Stage role     | Preferred strength | Preferred tier     |
|----------------|--------------------|--------------------|
| Scout          | `classification`   | cheap/fast         |
| Architect      | `reasoning`        | mid/strong         |
| Specialist     | task-specific      | matched to subtask |
| Conductor      | `summarization`    | strong             |
| Critic         | `reasoning`        | strong, diverse    |
| Finalizer      | `reasoning`        | strong             |
| Arbitration    | `reasoning`        | strongest available|

The `swarm_builder.rs` stage-preference map is a new pass after the existing strength→role assignment.

---

### UI Changes

**SwarmModeWorkspace.tsx** — Add a "Pipeline Mode" toggle alongside the existing parallel mode. In pipeline mode:

- Branches are grouped by stage number in the UI
- Active stage highlighted; pending stages grayed
- Context handoff visualized as a connecting line between stages
- Each branch shows `← receives brief from Stage N` in its header

**EasySwarmLocalButton.tsx / FullSwarmButton.tsx** — No change needed. Easy Button auto-assigns stage values based on the selected tier (Local=2-stage, Global=6-stage, Custom=user-defined).

**SwarmPresets** — Allow saving named presets with stage/dependency config included. A user can save "My 12-agent research pipeline" and reuse it.

---

### Implementation Path

1. Add `stage`, `depends_on`, `context_injection` columns (new migration — immutable once applied)
2. Add `swarm_stage_handoffs` table
3. Extend `swarm.rs` execution loop: after each stage completes, collect outputs, apply `ContextPassRule` transforms, inject into next-stage branches before they start
4. Extend `swarm_builder.rs`: add stage-preference pass to model assignment
5. Update `SwarmModeWorkspace.tsx`: Pipeline Mode toggle, stage grouping in UI
6. Easy Button tiers: wire Local→2-stage, Global→6-stage configs automatically

**Estimated complexity:** High — the execution loop change in `swarm.rs` is the core, ~600 lines new/modified. UI is ~400 lines. Schema migration is trivial.

---

## 2. Swarm Branch Watchdog + Typed Recovery Actions

**Source:** Paperclip AI execution semantics and liveness model (May 2026) — concept only; all implementation is original.

**Depends on:** Item 1 (Staged Pipeline) for stage-aware stall detection; Item 4 for budget-aware retry logic.

**UX value:** Eliminates the worst failure mode in the app — a branch silently hanging forever while the user stares at a spinner. Converts a dead end into an actionable four-button decision. Every user with a slow model or flaky API hits this.

**Summary:**
In a staged pipeline, a branch can silently stall — the model timed out, the server crashed, the context overflowed. Today that branch stays in `running` status indefinitely. The user sees a spinner. Nothing moves. The watchdog makes stalls visible, labels them with a provable measurement, and routes them to a typed recovery action that produces an auditable outcome record.

---

### Provability Contract

**The watchdog makes one claim only: "No output has been recorded for this branch in the last N seconds."**

That claim is a direct DB measurement:
```sql
SELECT MAX(created_at) FROM swarm_stage_handoffs WHERE branch_id = ?
```

We are not claiming to know why there is no output. We are not inferring that the model is stuck, errored, or confused. We are stating a fact about what our system has received. The distinction is enforced in code: the stall record's `reason` field is always `'no_output_received'`, never anything interpretive.

The threshold N is a user-configurable policy (default 90 seconds), stored in settings. It is not a claim about model behavior — it is a policy decision about how long the user is willing to wait.

---

### Schema Additions

```sql
CREATE TABLE swarm_branch_stalls (
    id                TEXT PRIMARY KEY,
    run_id            TEXT NOT NULL REFERENCES swarm_runs(id),
    branch_id         TEXT NOT NULL REFERENCES swarm_branches(id),
    stage             INTEGER NOT NULL,
    detected_at       TEXT NOT NULL DEFAULT (datetime('now')),
    last_output_at    TEXT,           -- NULL if branch never produced output
    elapsed_seconds   INTEGER NOT NULL,
    threshold_seconds INTEGER NOT NULL,  -- the policy value at detection time
    reason            TEXT NOT NULL DEFAULT 'no_output_received',
    audit_chain_entry_id TEXT
);

CREATE TABLE swarm_recovery_actions (
    id                TEXT PRIMARY KEY,
    stall_id          TEXT NOT NULL REFERENCES swarm_branch_stalls(id),
    branch_id         TEXT NOT NULL REFERENCES swarm_branches(id),
    actor             TEXT NOT NULL CHECK (actor IN ('system', 'user')),
    action_type       TEXT NOT NULL CHECK (action_type IN (
                          'retry_same',       -- retry on same model
                          'retry_fallback',   -- retry on a different/cheaper model
                          'skip_branch',      -- mark branch skipped, pipeline continues
                          'abort_run'         -- cancel the entire swarm run
                      )),
    fallback_model_id TEXT,           -- populated for retry_fallback
    initiated_at      TEXT NOT NULL DEFAULT (datetime('now')),
    resolved_at       TEXT,
    outcome           TEXT CHECK (outcome IN ('succeeded', 'failed_again', 'skipped', 'aborted')),
    audit_chain_entry_id TEXT
);
```

Both tables write to the audit chain: `StallDetected` and `RecoveryAction` entry types. The hash chain makes both the stall fact and the recovery decision tamper-evident.

---

### Watchdog Logic

The watchdog runs as a background task in Rust, polling every 15 seconds:

```
For each swarm_branch WHERE status = 'running':
  1. Query MAX(created_at) from swarm_stage_handoffs for this branch_id
  2. If elapsed > threshold:
     a. Write swarm_branch_stalls record
     b. Write StallDetected audit chain entry
     c. If budget_status = 'hard_stopped': auto-select 'skip_branch', no user prompt
     d. Else: surface recovery options in UI (retry_same / retry_fallback / skip / abort)
     e. Auto-select 'skip_branch' after user-configurable grace period (default 5 min)
        if user has not responded
```

**No automatic retries without user acknowledgment** unless the user has pre-authorized auto-retry in swarm settings. Autonomous retries that spend money without user awareness violate the budget contract.

---

### UI Changes

**SwarmModeWorkspace.tsx** — When a stall is detected:
- Branch card turns amber with a clock icon and elapsed time
- Recovery action panel appears below: four buttons (Retry Same / Retry Fallback / Skip / Abort)
- Countdown timer shows time remaining before auto-skip fires
- After resolution: branch card shows outcome badge (succeeded / skipped / aborted)

**Stall history:** Accessible from the run detail view — shows all stalls in the run, recovery actions taken, outcomes. Backed by `swarm_branch_stalls` + `swarm_recovery_actions`.

---

### Interaction with Item 1 (Staged Pipeline)

Stage N cannot start until all Stage N-1 branches are in a terminal state (`complete`, `skipped`, `failed`). A stalled branch in Stage N-1 therefore blocks Stage N. The watchdog is what converts a permanent stall into a terminal state so the pipeline can continue.

**Estimated complexity:** Medium — background Rust polling task, two new DB tables, audit chain entry types, UI recovery panel.

---

## 3. Pipeline Template Library

**Depends on:** Item 1 (Staged Pipeline) complete.

**UX value:** "Load Template → Go" removes the biggest friction point for new users and casual users. Nobody should have to design a 9-agent pipeline from scratch to get a good answer. This makes the staged pipeline accessible to everyone.

**Summary:**
Ship a set of built-in named pipeline templates that users can load as starting points for Custom tier swarms. Templates are defined in Rust as compile-time constants (not in the DB) and cloned into user-editable swarm configs when selected.

**Initial template set:**

| Template name    | Stages | Agents | Best for                           |
|------------------|--------|--------|------------------------------------|
| Research Brief   | 4      | 7      | Summarizing a complex topic        |
| Code Generator   | 5      | 9      | Writing a new module with tests    |
| Document Review  | 4      | 8      | Reviewing a doc for gaps/errors    |
| Debate & Decide  | 3      | 6      | Getting a decision with pro/con    |
| Deep Research    | 8      | 24     | Multi-domain research with sources |
| Full Stack Build | 6      | 18     | Frontend + backend + schema gen    |

**UI:** A "Load Template" button in SwarmModeWorkspace opens a template picker. Selecting one pre-populates the stage config, agent count, and role assignments. User edits from there.

**Estimated complexity:** Low — templates are Rust structs serialized to JSON; UI is a modal picker.

---

## 4. Per-Branch Cost Events + Budget Cap Enforcement

**Source:** Paperclip AI control plane architecture (May 2026) — concept only; all implementation is original.

**Depends on:** Item 1 (Staged Pipeline) — branches must exist as first-class records before cost can be attributed per-branch.

**UX value:** A 40-agent run against paid APIs without a cap is genuinely scary. Users who know a hard stop exists use the app more boldly and run larger pipelines with confidence. A safety feature that changes user behavior.

**Summary:**
Today cost is tracked per session and rolled up monthly in `model_scores.db`. That is sufficient for a single-model chat session. It is not sufficient for a 40-agent staged pipeline where one runaway Critic agent on an expensive model can double the cost of the entire run without it being visible. Per-branch cost events give the user granular attribution and give the system the data to enforce a hard stop before the bill escapes.

---

### Provability Contract

This feature has two distinct data quality tiers that must be explicitly labeled in every cost event record — never mixed, never hidden.

**Proved (`proof_source = 'api_response'`):**
- Anthropic, OpenAI, OpenRouter: token counts come from `AdapterEvent::Usage` in the real streaming response. Cost = real tokens × rate stored in the `models` table. This is already how `engine.rs` works. These figures are provable and hash-chainable.

**Inferred (`proof_source = 'byte_estimate'`):**
- Ollama and all local models never return usage data. The existing fallback is `output_bytes / 4`. This is an estimate. It must be labeled as such in the cost event record and displayed with a `~` prefix in the Value Ledger (e.g., `~$0.002`). We never present an estimate as a proof.

**Rate version stamping:**
Prices live in the `models` table and can change. Each cost event must record the rate it used at write time — `input_rate_usd_per_mtok` and `output_rate_usd_per_mtok` — so the calculation is always reproducible from the record alone without relying on the current table state.

---

### Schema Additions

New migration — immutable once applied:

```sql
CREATE TABLE swarm_cost_events (
    id                       TEXT PRIMARY KEY,
    run_id                   TEXT NOT NULL REFERENCES swarm_runs(id),
    branch_id                TEXT NOT NULL REFERENCES swarm_branches(id),
    stage                    INTEGER NOT NULL,
    model_id                 TEXT NOT NULL,
    provider_type            TEXT NOT NULL,
    input_tokens             INTEGER NOT NULL,
    output_tokens            INTEGER NOT NULL,
    input_rate_usd_per_mtok  REAL NOT NULL,  -- rate stamped at event time
    output_rate_usd_per_mtok REAL NOT NULL,
    cost_usd                 REAL NOT NULL,
    proof_source             TEXT NOT NULL CHECK (proof_source IN ('api_response', 'byte_estimate')),
    audit_chain_entry_id     TEXT,           -- FK into audit_entries once chained
    recorded_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_swarm_cost_run    ON swarm_cost_events(run_id);
CREATE INDEX idx_swarm_cost_branch ON swarm_cost_events(branch_id);
```

**Audit chain extension:** Add `CostEvent` as a new `entry_type` in `audit_entries`. Payload hash = SHA-256 of the cost event JSON. This makes the cost record tamper-evident — any retroactive modification to `swarm_cost_events` breaks the chain.

---

### Budget Cap

User-configurable per-run budget stored in swarm settings:

```sql
ALTER TABLE swarm_runs ADD COLUMN budget_cap_usd   REAL;
ALTER TABLE swarm_runs ADD COLUMN budget_warning_pct INTEGER DEFAULT 80;
ALTER TABLE swarm_runs ADD COLUMN budget_status     TEXT DEFAULT 'ok';
-- budget_status: 'ok' | 'warning' | 'hard_stopped'
```

**Enforcement logic (in `swarm.rs`, checked before dispatching each new branch):**
1. Sum all `swarm_cost_events.cost_usd` for this `run_id`
2. If cumulative ≥ `budget_cap_usd` × (`budget_warning_pct` / 100): emit warning, update `budget_status = 'warning'`, surface in UI
3. If cumulative ≥ `budget_cap_usd`: set `budget_status = 'hard_stopped'`, cancel all pending branches, write a `BudgetHardStop` audit chain entry

**The hard stop must check the budget before dispatching any new branch**, not just after it completes. Otherwise a stage with 10 parallel Specialists can overshoot by 10× before the check fires.

---

### Value Ledger Extensions

- Per-run cost breakdown: total, by stage, by branch
- Proof source indicator: `~` prefix on estimated figures
- Budget utilization bar (only shown for runs with a cap set)
- "Most expensive run this month" callout in the ledger summary

---

### Interaction with Item 2 (Watchdog)

Before the watchdog fires a retry recovery action, it must call the budget check. If the retry would push the run over cap, the recovery action is forced to `skip_branch` or `abort_run`. The watchdog and budget cap are not independent — the budget cap is the senior constraint.

**Estimated complexity:** Medium — new DB table, new audit chain entry type, enforcement loop in `swarm.rs`, Value Ledger query additions.

---

## 5. LSP Diagnostic Feedback for Code Pipelines

**Source:** OpenCode client-server architecture analysis (May 2026) — concept only; all implementation is original.

**Depends on:** Item 1 (Staged Pipeline); Item 6 (Stage Artifacts) — diagnostics are attached to artifacts.

**UX value:** For any user doing code generation, this is the difference between "code that compiles" and "code that looks plausible." The Critic works from real compiler errors — proved facts — instead of guessing at correctness. Working code as the default output rather than aspirational code.

**Summary:**
After a coding Specialist produces a code artifact, run it through a language server (rust-analyzer, pyright, typescript-language-server, etc.) before the Critic stage starts. Capture the real diagnostics — errors, warnings, type mismatches — and inject them into the Critic's context. The Critic then reviews code against actual compiler output, not its own assessment of what might be wrong.

---

### Provability Contract

LSP diagnostics are JSON-RPC responses from a real language server. They are not generated by an LLM. The diagnostic record (file, line, column, severity, message, rule code) is real static analysis output — the most provable category of code quality assessment available.

The full JSON-RPC diagnostic array is stored verbatim before injection. Error and warning counts are derived from that stored JSON, not estimated. If the language server fails to run (`ran_successfully = 0`), the Critic receives an explicit note that LSP validation was unavailable — we never substitute a clean bill of health when the check did not run.

---

### Schema Additions

```sql
CREATE TABLE swarm_lsp_diagnostics (
    id               TEXT PRIMARY KEY,
    run_id           TEXT NOT NULL REFERENCES swarm_runs(id),
    branch_id        TEXT NOT NULL REFERENCES swarm_branches(id),
    artifact_id      TEXT NOT NULL REFERENCES swarm_artifacts(id),
    language         TEXT NOT NULL,           -- 'rust', 'typescript', 'python', etc.
    lsp_server       TEXT NOT NULL,           -- 'rust-analyzer', 'pyright', etc.
    diagnostics_json TEXT NOT NULL,           -- verbatim JSON-RPC diagnostic array
    error_count      INTEGER NOT NULL,
    warning_count    INTEGER NOT NULL,
    info_count       INTEGER NOT NULL,
    ran_successfully INTEGER NOT NULL CHECK (ran_successfully IN (0, 1)),
    error_message    TEXT,                    -- populated if ran_successfully = 0
    recorded_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
```

---

### Execution Flow

1. A Specialist branch with a code-focused role produces an artifact
2. Language is detected from fenced code block markers (` ```rust `, ` ```python `, etc.)
3. If a language server for that language is available on the system, it is invoked:
   - Code written to a sandboxed temp directory
   - Language server opened, diagnostics requested via JSON-RPC
   - Response captured verbatim, temp files cleaned up
4. `swarm_lsp_diagnostics` row written with full JSON and counts
5. Before the Critic stage starts, its context injection includes:
   - The code artifact (from Item 6)
   - The diagnostic report formatted as a structured block

**When LSP does not run:**
- Language server for the detected language is not installed on the system
- Pipeline is Local Tier (2-agent) — skipped to avoid latency overhead
- User has disabled LSP validation in swarm preset settings

In all skip cases, the Critic's context includes `## LSP Status: not available` rather than silence.

---

### Language Server Support

Initial set (all available as installable tools on Windows):

| Language | Server | Install |
|---|---|---|
| Rust | rust-analyzer | Bundled with rustup |
| TypeScript / JavaScript | typescript-language-server | npm |
| Python | pyright | pip |
| Go | gopls | go install |

Additional servers can be registered in settings. The LSP invocation layer in Rust uses `lsp-types` crate for the JSON-RPC protocol — no external process manager needed.

---

### UI Changes

**Stage Artifacts panel (Item 6)** — Code artifacts show an LSP badge:
- Green: 0 errors, 0 warnings
- Amber: 0 errors, N warnings
- Red: N errors

**Critic stage card** — Shows "Working from N LSP diagnostics (M errors, K warnings)" when diagnostics are available. If LSP was unavailable: "LSP validation not run."

**Expanded artifact view** — Full diagnostic list rendered inline below the code block, matching IDE-style display (line, column, severity, message).

**Estimated complexity:** Medium — `lsp-types` crate integration in Rust, temp file sandbox, language detection, diagnostic injection into Critic context, UI badge logic.

---

## 6. Stage Artifacts as Named First-Class Records

**Source:** Paperclip AI work products model (May 2026) — concept only; all implementation is original.

**Depends on:** Item 1 (Staged Pipeline) — stages and `swarm_stage_handoffs` must exist first.

**UX value:** Users can see exactly what the Scout found, what the Architect planned, and what each Specialist produced — collapsed by default, expand to drill in. Makes the staged pipeline feel like a transparent, inspectable system rather than a black box.

**Summary:**
Today stage outputs live only as rows in `swarm_stage_handoffs` — the full text of each agent's output, passed forward as context. That table is an execution mechanism, not a queryable archive. There is no way to say "show me exactly what the Scout produced on run X" without reconstructing it from context injection records. Stage artifacts make each agent's output a named, content-hashed, hash-chained record — queryable, diffable, and independently verifiable.

---

### Provability Contract

**An artifact is the verbatim bytes produced by the model.** No synthesis, no summarization, no post-processing before storage. The artifact record contains:
- The full output text, stored as-is
- A SHA-256 hash of that text, computed at write time
- A reference to the audit chain entry that records that hash

**Independent verifiability:** Any reader can SHA-256 hash the stored `content` and compare against `content_hash`. If they match, and the `content_hash` matches the payload hash in the audit chain entry, the record is proved. If anything was modified after writing, the hash breaks.

**Critical UI constraint:** The collapsed "summary" shown per stage in the progressive disclosure UI must be the first 300 characters of the actual artifact content — never an LLM-generated summary. An AI-generated summary of a proved record is an inference layered on top of a proof, which corrupts the proof layer. Expand → full text. Collapse → first 300 chars + "..." Nothing in between is generated.

---

### Schema Additions

```sql
CREATE TABLE swarm_artifacts (
    id                   TEXT PRIMARY KEY,
    run_id               TEXT NOT NULL REFERENCES swarm_runs(id),
    branch_id            TEXT NOT NULL REFERENCES swarm_branches(id),
    stage                INTEGER NOT NULL,
    role                 TEXT NOT NULL,
    artifact_type        TEXT NOT NULL CHECK (artifact_type IN (
                             'brief',         -- Scout output
                             'plan',          -- Architect output
                             'finding',       -- Specialist/Researcher output
                             'merged_output', -- Conductor output
                             'critique',      -- Critic output
                             'final_output'   -- Finalizer output
                         )),
    content              TEXT NOT NULL,       -- verbatim, unmodified model output
    content_hash         TEXT NOT NULL,       -- SHA-256 of content
    proof_source         TEXT NOT NULL CHECK (proof_source IN ('api_response', 'byte_estimate')),
    token_count          INTEGER,
    model_id             TEXT NOT NULL,
    model_name           TEXT NOT NULL,
    audit_chain_entry_id TEXT NOT NULL,       -- required — no artifact without a chain entry
    created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_swarm_artifact_run    ON swarm_artifacts(run_id, stage);
CREATE INDEX idx_swarm_artifact_branch ON swarm_artifacts(branch_id);
```

**Audit chain entry type:** `ArtifactCommit`. Payload hash = SHA-256 of the artifact content. `payload_ref` = `artifact:{artifact_id}`.

**No artifact is written without a chain entry.** The `audit_chain_entry_id` column is NOT NULL. The Rust code writes the chain entry first, captures its ID, then writes the artifact row.

---

### Relationship to `swarm_stage_handoffs`

`swarm_stage_handoffs` continues to exist as the **execution mechanism** — it carries context forward between stages with truncation rules applied by `ContextPassRule`.

`swarm_artifacts` is the **audit record** — full verbatim content, hashed, chained, never truncated. The handoff table is written first (execution path); the artifact table is written in a fire-and-forget async task (audit path), the same pattern used by `score_store.rs:log_run()`.

---

### Progressive Disclosure UI

**Three levels, each backed by a real record:**

```
[Stage N: Scout]  ✓ complete  —  cost: $0.002  —  312 tokens          [v expand]
│ first 300 chars of artifact content...
│
│ [expanded]
│ Full artifact text (scrollable)
│ Content hash: sha256:a3f9...
│ Verified: ✓ chain entry #847
│ Model: claude-haiku-4-5 · api_response · 312 tokens
```

The `✓` in "Verified" is green only if the live SHA-256 of the stored content matches `content_hash` AND `audit_chain_entry_id` resolves to a valid chain entry. If either check fails, the badge shows red with "Tampered."

---

### Value Ledger Integration

- **Stage artifact count per run** — how many distinct agent outputs were produced
- **Artifact provenance rate** — what percentage of artifacts have a verified chain entry (target: 100%)

**Estimated complexity:** Medium — new DB table, async write path mirroring score_store pattern, audit chain entry type, UI expansion panel, verification badge logic.

---

## 7. Stage Boundary Context Compression

**Source:** MiniMax Mini-Agent auto-summarization pattern (May 2026) — concept only; all implementation is original.

**Depends on:** Item 1 (Staged Pipeline) fully complete; Item 6 (Stage Artifacts) for verbatim storage of uncompressed outputs.

**UX value:** Users running 10+ agent pipelines hit silent quality degradation when context overflows — outputs get worse without explanation. Compression makes deep pipelines reliable. An "it stops breaking" feature that enables everything Item 1 promises at scale.

**Summary:**
A 40-agent staged pipeline has a token explosion problem. If every stage passes its full verbatim output to the next, the Conductor at Stage 5 receives the complete text of the Scout's brief, the Architect's plan, and six Specialists' outputs — potentially 100K+ tokens before it writes a single character. Stage boundary compression solves this by running a lightweight distillation pass between stages. The uncompressed artifact is always preserved in full (Item 6). Only the context injected into the next stage is compressed.

---

### The Two-Layer Context Model

```
swarm_artifacts        — verbatim, uncompressed, SHA-256 hashed, audit-chained
                         (the proof record — never modified after write)

swarm_stage_handoffs   — compressed distillation, sized to fit within the next
                         stage's context budget
                         (the execution record — what the next agent actually reads)
```

---

### Compression Strategy by Artifact Type

| Artifact type      | Compression strategy | Target size |
|--------------------|----------------------|-------------|
| `brief` (Scout)    | Extract: constraints, domain, required outputs, quality criteria. Drop: examples, rationale, preamble. | 800 tokens max |
| `plan` (Architect) | Retain: full task list with IDs and assignments. Drop: explanations of why each task exists. | 1,200 tokens max |
| `finding` (Specialist) | Extract: key claims, evidence references, conclusions. Drop: reasoning chains, intermediate steps. | 600 tokens max per specialist |
| `merged_output` (Conductor) | Extract: final answer sections, unresolved gaps. Drop: synthesis narrative. | 2,000 tokens max |
| `critique` (Critic) | Retain: every flagged issue with severity. Drop: positive observations, preamble. | 800 tokens max |

Targets are defaults, configurable per swarm preset.

---

### The Compression Agent

Compression is performed by a dedicated lightweight model call — not by the receiving stage's model, and not by string truncation.

**Why not string truncation?** Truncation drops the end of the text. For a Specialist's `finding`, the conclusion is usually at the end. Truncation systematically destroys the most important part.

**The compression model is always the cheapest available model** with a context window sufficient to hold the full artifact. It receives a fixed system prompt:

```
You are a context distiller. Your only job is to compress the following [artifact_type]
to the essential claims needed by a [next_stage_role]. Preserve every factual claim,
every task ID, every constraint. Remove rationale, examples, and preamble.
Output only the compressed text. No headers. No explanation of what you removed.
Target: [target_tokens] tokens.
```

---

### Provability Contract

The verbatim artifact is always preserved in `swarm_artifacts` before compression runs. If the compression call fails, the system falls back to the first N tokens of the verbatim artifact with a `fallback_truncated` flag set — never a synthetic summary.

---

### Schema Additions

New columns on `swarm_stage_handoffs`:

```sql
ALTER TABLE swarm_stage_handoffs ADD COLUMN artifact_id            TEXT REFERENCES swarm_artifacts(id);
ALTER TABLE swarm_stage_handoffs ADD COLUMN compression_model_id   TEXT;
ALTER TABLE swarm_stage_handoffs ADD COLUMN original_token_count   INTEGER;
ALTER TABLE swarm_stage_handoffs ADD COLUMN compressed_token_count INTEGER;
ALTER TABLE swarm_stage_handoffs ADD COLUMN compression_ratio      REAL;
ALTER TABLE swarm_stage_handoffs ADD COLUMN fallback_truncated     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE swarm_stage_handoffs ADD COLUMN target_token_budget    INTEGER;
```

---

### When Compression Does Not Run

1. **Artifact is already within the target token budget** — passes verbatim, `compression_ratio = 1.0`
2. **Local Tier (2 agents)** — no context explosion risk at this scale; skipped to avoid latency

Default trigger threshold: compress if artifact token count > 70% of target budget.

---

### UI Changes

**Pipeline Mode stage cards:**
- Original tokens → compressed tokens (e.g., `4,200 → 820 tokens`)
- Compression ratio badge (e.g., `5.1×`)
- Amber warning if `fallback_truncated = true`

**Item 9 (Value Ledger)** — compression efficiency row per run: total tokens produced, total tokens injected after compression, effective ratio.

**Estimated complexity:** Medium — compression model invocation in `swarm.rs`, schema additions, UI badge additions, fallback path handling.

---

## 8. Six-Metric Model Quality Scorecard

**Source:** MiniMax Provider-Verifier architecture (May 2026) — concept only; all implementation is original.

**Depends on:** None — independent extension to `model_scores.db` and Easy Button tier assignment logic.

**UX value:** The Easy Button recommends the right model for the task type and demotes models that have been underperforming — users feel this as "the app always picks good models" without needing to know why. Background trust, consistent quality.

**Summary:**
Today `model_scores.db` tracks cost, latency, first-pass rate, and correction count. Those metrics answer "how much did this cost and did the user accept the output?" They do not answer "does this model reliably follow instructions, produce valid tool calls, or stay in its requested language?" The six-metric scorecard adds reliability dimension and feeds it directly into Easy Button tier assignment decisions.

---

### The Six Metrics

| Metric | What it measures | How we compute it |
|---|---|---|
| **query_success_rate** | Does the model eventually produce a usable response? | Successful completions ÷ total attempts per model, rolling 30 days |
| **tool_call_match_rate** | Does the model select the correct tool? | Matched tool selections ÷ total tool-use opportunities in logged runs |
| **tool_call_schema_accuracy** | Does the model produce structurally valid tool payloads? | Schema-valid responses ÷ total tool calls (validated against `api_catalog` at call time) |
| **error_reasoning_rate** | Is the model generating errors or refusals instead of answers? | Error/refusal responses ÷ total completions — lower is better |
| **language_follow_rate** | Does the model respond in the requested language? | Correct-language responses ÷ total completions where a language was specified |
| **scenario_pass_rate** | Does the model produce structurally valid output for the task type? | Scenario-valid outputs ÷ total completions with a detectable expected format |

---

### Provability Contract

Every metric is computed from real logged records — not inferred, not estimated. Classification results (error flag, language match, scenario pass) are stored as boolean columns at write time. They are never inferred on read. If classification was not run (legacy record), those columns are NULL — not defaulted to a value that would corrupt the metric.

---

### Schema Additions

```sql
CREATE TABLE model_tool_calls (
    id                 TEXT PRIMARY KEY,
    run_id             TEXT NOT NULL,
    model_id           TEXT NOT NULL,
    session_id         TEXT NOT NULL,
    tool_name          TEXT NOT NULL,
    payload_json       TEXT NOT NULL,
    schema_valid       INTEGER NOT NULL CHECK (schema_valid IN (0, 1)),
    expected_tool_name TEXT,
    matched_expected   INTEGER,
    recorded_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE model_quality_snapshots (
    id                        TEXT PRIMARY KEY,
    model_id                  TEXT NOT NULL,
    snapshot_date             TEXT NOT NULL,
    sample_count              INTEGER NOT NULL,
    query_success_rate        REAL,
    tool_call_match_rate      REAL,
    tool_call_schema_accuracy REAL,
    error_reasoning_rate      REAL,
    language_follow_rate      REAL,
    scenario_pass_rate        REAL,
    composite_score           REAL,
    computed_at               TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (model_id, snapshot_date)
);
```

**Composite score weights (configurable, these are defaults):**

| Metric | Weight |
|---|---|
| query_success_rate | 0.30 |
| tool_call_schema_accuracy | 0.20 |
| scenario_pass_rate | 0.20 |
| error_reasoning_rate | 0.15 (inverted) |
| tool_call_match_rate | 0.10 |
| language_follow_rate | 0.05 |

---

### Batch Validation Before Tier Promotion

10-scenario benchmark test runs before any new model is assigned to a tier. Scenario set is compile-time constants in Rust — not in DB, not user-editable. Promote only if candidate composite ≥ reference model composite × 0.95.

**Minimum sample requirement:** 20 real runs before a metric is computed (not NULL). Batch validation satisfies the minimum for initial assignment.

---

### Easy Button Integration

- Model demoted if composite drops below tier threshold for 3 consecutive days
- Promotion suggested (user-confirmed) if composite exceeds next tier threshold for 5 consecutive days

| Tier | Min composite score |
|---|---|
| Elite | 0.85 |
| Pro | 0.72 |
| Standard | 0.58 |
| Lite | 0.40 |

---

### UI Surface

**Model detail panel** — new Quality tab: bar chart of six metrics, composite score with tier badge, sample count, 90-day sparkline.

**Easy Button tier view** — composite score indicator per model: green ≥ 0.80, amber 0.60–0.79, red < 0.60.

**Estimated complexity:** Medium-High — new DB tables, write-time classifiers in `engine.rs`, daily snapshot job in `maintenance.rs`, Easy Button logic, UI Quality tab.

---

## 9. Stage-Aware Value Ledger Entries

**Depends on:** Item 1 (Staged Pipeline) complete.

**UX value:** Users see which stages cost money and which earned their cost. Gives cost-conscious users the data to trim expensive custom pipelines over time.

**Summary:**
Today the Value Ledger tracks total swarm cost per run. With staged pipelines, each stage has a distinct cost and quality contribution. The Ledger should reflect this.

**Additions:**
- Per-stage cost breakdown in the run detail view
- Stage efficiency metric: tokens consumed in Stage N vs quality delta it produced
- Critic score shown as its own line (how many issues did the Critic catch that the Conductor missed?)
- "Scout ROI" metric: how much did adding a Scout stage reduce wasted tokens in downstream stages?
- Compression efficiency row (from Item 7): total tokens produced vs. total tokens injected after compression

**Why this matters:** Users running 40-agent pipelines need visibility into which stages are earning their cost and which are redundant. This gives them data to trim custom pipelines over time.

**Estimated complexity:** Low-Medium — Value Ledger already reads from `score_store.db`; add stage granularity to the query and display.

---

## 10. Sub-Swarm Nesting (Custom Tier Enabler)

**Depends on:** Item 1 (Staged Pipeline) fully complete.

**UX value:** Enables the 40+ agent custom case without the parent swarm becoming unmanageable. Narrow audience — power users building domain-specific deep pipelines — but very high value for those users.

**Summary:**
For the 40+ agent case to work without the parent swarm ballooning in complexity, a branch needs to delegate to an inner swarm and receive only its final output. This is the sub-swarm pattern.

**How it works:**
- A branch with `is_sub_swarm = true` is not executed by the normal branch runner
- Instead it spawns a new `swarm_run` with its own branches, stage config, and conductor
- The parent branch is held in `running` state until the child `swarm_run` reaches `complete`
- The child's conductor output becomes the parent branch's `output`
- All child branches are recorded in `swarm_branches` with `run_id = child_run_id` — fully queryable and auditable

**Resource guard:** A sub-swarm cannot itself contain sub-swarms (no recursion beyond depth 1). Prevents runaway nesting and resource exhaustion.

**UI:** A branch marked as sub-swarm shows a "Swarm" icon and a click-to-expand panel revealing the child swarm's stages inline.

**Estimated complexity:** Medium — the branch runner needs a fork path; the UI needs a nested swarm panel.

---

## 11. DAG Dependency State Machine (Execution Refinement)

**Source:** open-multi-agent architecture (May 2026) — concept only; all implementation is original.

**Depends on:** Item 1 (Staged Pipeline) — `depends_on` column must exist.

**UX value:** Makes complex custom pipelines execute correctly when branches have mixed dependency depths. Internal improvement that enables the full Custom tier to work as designed without artificial stage grouping constraints.

**Summary:**
Stage numbers force all branches at stage N to wait for all branches at stage N-1. This is too coarse for complex custom pipelines. A branch that only depends on branch A should not have to wait for branches B and C to finish — especially if B and C are slow or on a different path entirely.

The state machine approach replaces stage-number blocking with dependency-satisfaction blocking: after any branch reaches a terminal state, scan all pending branches and dispatch any whose `depends_on` list is now fully satisfied.

---

### Provability Contract

The dependency satisfaction check is a pure function:

```
dependsOn.all(id => terminalBranches.contains(id))
```

No LLM is involved in routing decisions. Every state transition (pending → running → complete/failed/skipped) is a DB write with a timestamp. The execution order is fully recoverable from the state transition log.

---

### Implementation

In `swarm.rs` — after any branch reaches a terminal state:

```rust
fn on_branch_terminal(branch_id: &str, run_id: &str, pool: &SqlitePool) {
    let terminal_ids = get_terminal_branch_ids(run_id, pool);
    let newly_runnable = get_pending_branches_with_deps_satisfied(run_id, &terminal_ids, pool);
    for branch in newly_runnable {
        dispatch_branch(&branch, pool);
    }
}
```

**No new DB schema needed.** The `depends_on` column already exists from Item 1. This is a refinement to the execution loop only — the stage-number approach remains as a fallback when `depends_on` is empty (preserves full backward compatibility).

**Estimated complexity:** Low — algorithm is a state machine scan; touches `swarm.rs` execution loop only.

---

## 12. Lazy Tool Manifest

**Source:** OpenClaw skill loading architecture (May 2026) — concept only; all implementation is original.

**Depends on:** Item 1 (Staged Pipeline).

**UX value:** With 40+ agents and a rich tool set, all tool specs injected at swarm start consume significant context budget before any agent has written a character. Lazy loading makes all available tools visible to agents without the context cost — users with large tool sets see their full capability instead of a truncated list.

**Summary:**
Instead of injecting every tool's full specification into every agent's context at swarm start, inject a compact manifest (name, ~100-char description, reference ID). When a Specialist needs a specific tool, it calls `load_tool_spec(tool_id)` to fetch the full definition on demand. The manifest costs roughly 200 tokens for 20 tools; full specs can cost 10,000+ tokens for the same set.

---

### Provability Contract

The manifest is derived deterministically from real tool definitions in `api_catalog` and registered tool definitions at swarm startup time. The `load_tool_spec` call is a standard tool invocation, logged like any other tool call. The spec content returned is real DB/file content — not generated. Which specs were loaded during a run is a provable audit record.

---

### Schema Additions

```sql
CREATE TABLE swarm_tool_loads (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES swarm_runs(id),
    branch_id   TEXT NOT NULL REFERENCES swarm_branches(id),
    tool_id     TEXT NOT NULL,
    loaded_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
```

---

### Implementation

1. At swarm start, build compact manifest from `api_catalog` + registered tool definitions
2. Inject manifest as a structured block in every agent's system prompt (replaces full tool specs)
3. Add `load_tool_spec` as a built-in tool available to all agents — returns the full spec for the given `tool_id`
4. Log each `load_tool_spec` call to `swarm_tool_loads`

**When loading does not apply:**
- Local Tier (2 agents) with a small tool set — inject specs directly to avoid the extra round-trip latency
- Trigger threshold: use lazy manifest when total spec size > 2,000 tokens

---

### UI Changes

Run detail view shows tool load count per branch: "Specialist loaded 3 of 12 available tools." Helps users understand which tools are actually used vs. registered but idle.

**Estimated complexity:** Low-Medium — manifest builder at swarm start, `load_tool_spec` tool handler in `swarm.rs`, logging table, per-branch tool load display in UI.

---

*End of MoreFeatures2 Roadmap — v1.3, 2026-05-18*
