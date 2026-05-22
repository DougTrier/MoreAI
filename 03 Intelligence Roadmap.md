# Platform Intelligence Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Revised:** 2026-05-21 (v1.3 — 4 deferred gaps migrated from CLI Roadmap: G8 runtime watchdog added to I0 wiring map; G5/G6/G7 Conductor P2P Hardening added as I-P2P section)
**Author:** Doug Trier / Trier OS  
**Status:** Planning  

> **Core thesis:** A tool that gets smarter every time you use it — not by sending your data anywhere, but by learning from every decision, every approval, every correction, and every completed run, entirely on your machine. Every phase here builds on data the system is already collecting. The intelligence layer is the interface on top of it.
>
> **Governance alignment:** Every phase here is local-first. No cloud training. No telemetry. No governance tied to external systems. All data stays in the existing SQLite files (`model_scores.db`, `provenance.db`, `memory.db`, `more_ai.db`). Every phase goes through the existing ANTIGRAVITY governance gate and audit chain.

---

## Table of Contents

0. [Pre-Build Audit Rule](#pre-build-audit-rule--read-before-you-write-a-single-line)
1. [I0 — Intelligence Wiring Audit](#i0--intelligence-wiring-audit)
2. [I1 — Execution DNA](#i1--execution-dna)
3. [I2 — Shadow Swarm](#i2--shadow-swarm)
4. [I3 — Execution Topology Map](#i3--execution-topology-map)
5. [I4 — Alignment Mirror](#i4--alignment-mirror)
6. [I5 — AI Work Ledger](#i5--ai-work-ledger)
7. [I6 — Temporal Context Windows](#i6--temporal-context-windows)
8. [I7 — Execution Debt Tracker](#i7--execution-debt-tracker)
9. [I8 — Signed Execution Contracts](#i8--signed-execution-contracts)
10. [I9 — Cognitive Load Balancing](#i9--cognitive-load-balancing)
11. [I10 — Patch Capsule](#i10--patch-capsule)
12. [I11 — Convergence Verification Layer](#i11--convergence-verification-layer)
13. [I12 — Intent Clarity Engine](#i12--intent-clarity-engine)
14. [I-P2P — Conductor P2P Hardening](#i-p2p--conductor-p2p-hardening)
15. [Build Order](#build-order)
16. [Database Schema](#database-schema)

---

## Pre-Build Audit Rule — Read Before You Write a Single Line

> **This rule applies to every phase in this roadmap without exception.**

This codebase is 192,000+ lines across 265+ Rust files, 175+ TypeScript files, 210+ migrations, and 1,100+ registered Tauri commands. The building blocks for almost every phase in this roadmap already exist somewhere in that codebase. Before writing any new code for any phase here, audit what already exists — because reimplementing something that already works introduces duplicate logic, divergent behavior, and maintenance debt. The goal is to build **on top of** existing infrastructure, not **beside it**.

### What to check before starting any phase

| What you need | Where to look first |
|---|---|
| A new Tauri command | Grep `src-tauri/src/commands/` for similar commands. Check `mod.rs` for what's already registered. 1,100+ commands exist — the pattern you need is likely already there. |
| A new SQLite table | Read `src-tauri/migrations/` — 222 migrations already exist. Check if the data you need is already captured in an existing table before adding a new one. |
| A new React component | Check `src/components/` — 145+ components. The UI pattern you need (streaming output, approval dialog, settings toggle, toolbar, workspace panel) almost certainly already exists. |
| Swarm / agent execution | Read `src-tauri/src/commands/engine.rs` and `swarm.rs`. The streaming, multi-model, and session infrastructure is already built. |
| Context / memory storage | Check `memory.db` (`AppState.memory_pool`), `model_scores.db`, and `provenance.db`. Read the existing schema before adding columns or tables. |
| Audit / provenance logging | Read `src-tauri/src/commands/provenance.rs` and `score_store.rs`. The hash chain and run logging infrastructure already exists. |
| P2P / WebRTC | Read `src-tauri/src/commands/p2p/`. Discovery, signaling, DataChannel, PTT, session state — all built. |
| Browser / WebView | Read `src-tauri/src/commands/ai_webview.rs`. W1+W2 already implemented including the eval callback bridge. |
| Skill execution | Read `src-tauri/src/commands/skills.rs`. The 73-skill catalog with Auto/Ask/Blocked tiers already exists. |
| Local Python model server | Check `src-tauri/src/commands/servers.rs` and the existing server startup pattern before writing a new one. |
| i18n strings | All 11 locale files must be updated together. Validate JSON after every write (see CLAUDE.md). |

### The audit process for each phase

1. **Read the phase spec** — understand what it needs to do.
2. **Grep for related terms** in `src-tauri/src/` and `src/` before writing anything.
3. **Read the relevant existing files** in full — not just the function signatures.
4. **Identify reuse points** — what existing commands, tables, components, or state can this phase call or extend rather than replace?
5. **Write only the delta** — the new logic that genuinely does not exist yet.
6. **Register new commands** in `lib.rs` immediately — never leave a command unregistered.
7. **Add the migration** as a new numbered `.sql` file — never edit an existing migration.

### Why this matters at this codebase's scale

A codebase of this size has inevitably solved most common sub-problems already. An audit that takes 30 minutes saves hours of rework and prevents the kind of logic divergence that creates subtle, hard-to-diagnose bugs. Every phase in this roadmap was designed with existing infrastructure in mind — but the specifics of what to reuse will only be visible by reading the code, not by reading this roadmap.

---

## I0 — Intelligence Wiring Audit

> The most urgent work in the intelligence layer is not writing new code. It is connecting the code that was already written.

### The Problem

The platform has 11 intelligence modules already built and registered:

```
risk_predictor.rs      invariant_engine.rs     invariant_scanner.rs
flight_recorder.rs     dynamic_router.rs        learned_execution.rs
predictive_prewarmer.rs context_bus.rs          context_compressor.rs
semantic_cache.rs      behavior_tracker.rs
```

All 11 are declared in `commands/mod.rs`, wired into `lib.rs`, and visible to the frontend. Most are stub implementations — placeholder functions that compile, return `Ok(())`, and log nothing. They are scaffolding without walls.

The entropy that the ChatGPT conversation describes — orchestration failure, context failure, ambiguity failure, coordination failure — is **already the failure mode of the existing intelligence layer**. We built the interfaces and never connected them to execution.

Building I1–I12 on top of disconnected stubs compounds the problem. This phase ships first and completes before any I1+ work begins.

---

### Wiring Map — What Each Module Must Connect To

| Module | Current state | Must connect to | Feeds phase |
|---|---|---|---|
| `risk_predictor.rs` | Stub — returns placeholder scores | CLI bus `apply_governance_policy` — replace hard-coded scoring | I7 Debt Tracker, I11 Convergence |
| `invariant_engine.rs` | Stub — declarations exist, enforcement does not | CLI bus pre-execution gate on every `@more-ai/ide` write command | I12 Architectural Integrity |
| `invariant_scanner.rs` | Stub — scanner defined, never scheduled | `scheduler.rs` — register as post-commit background job | I12 Architectural Integrity |
| `flight_recorder.rs` | Stub — record() is a no-op | Wrap every CLI bus command dispatch entry + exit | I1 DNA, I5 Work Ledger, I7 Debt |
| `dynamic_router.rs` | Stub — static switch mirrors `dispatch_operator_target` | Replace static switch in operator terminal and MCP server dispatch | I1 DNA model selector |
| `learned_execution.rs` | Stub — learning writes silently dropped | Subscribe to `provenance.db` write events; update `dna_model_outcomes` | I1 DNA, I4 Mirror |
| `predictive_prewarmer.rs` | Stub — returns empty pre-warm plan | Call on DNA pattern match → pre-load context for predicted next action | I1 DNA, I6 Context |
| `context_bus.rs` | Stub — bus dispatches nothing | Wire into `engine.rs` prompt assembly — replace ad-hoc per-agent context build | I6 Temporal Context |
| `context_compressor.rs` | Stub — returns input unchanged | Call before every external API call that exceeds 50K tokens | I6, I9 Cognitive Load |
| `semantic_cache.rs` | Stub — always returns miss | Check before every external API call; write on accepted completion | I1 DNA, I5 Work Ledger |
| `behavior_tracker.rs` | Stub — track() is a no-op | Called on every accept/reject signal from the UI approval gate | I4 Alignment Mirror |
| **Runtime Watchdog** *(G8 from CLI Roadmap)* | `max_runtime_secs` column exists on `conductor_sessions`; nothing acts on it — detection is manual (call `conductor_get_health_report`) | Register a background task in `scheduler.rs` that fires every 60 s, queries active sessions exceeding `max_runtime_secs`, sets `status = 'paused'`, and emits a `blocked` event with `reason: runtime_exceeded` | I7 Debt Tracker (session overruns are execution debt) |

---

### Wiring Audit Process (for each module)

1. **Read the stub** — understand what the function signatures promised
2. **Read the connection point** — the target module that should be calling it
3. **Write only the delta** — the real implementation of the stub logic
4. **Wire the call site** — replace the placeholder call or add the missing one
5. **`cargo check` — zero warnings**
6. **Verify in the command log** — confirm the module writes real data to a real table

---

### Wire-Up: `risk_predictor.rs`

**Target connection:** `commands/cli_bus.rs` function `apply_governance_policy`

Currently `apply_governance_policy` contains its own inline risk scoring logic. `risk_predictor.rs` was built to centralize this — it never got called. The fix:

```rust
// In cli_bus.rs apply_governance_policy, replace inline scoring with:
let risk = crate::commands::risk_predictor::score_command(&cmd).await;
```

`risk_predictor::score_command` should take a `&CLICommand` and return a `RiskLevel` enum (Low/Medium/High/Critical). The inline scoring logic moves into `risk_predictor.rs` and the bus calls it instead. Zero behavior change — the logic is identical, just in the right place.

---

### Wire-Up: `flight_recorder.rs`

**Target connection:** `commands/cli_bus.rs` dispatch entry/exit — wraps `log_command` and `update_command`

The `cli_commands` table already stores everything the flight recorder needs. The flight recorder's job is to emit structured trace events that the DNA layer and topology map can consume. The fix:

```rust
// In cli_bus.rs, after insert into cli_commands:
crate::commands::flight_recorder::record_dispatch(&cmd, pool).await;

// After result:
crate::commands::flight_recorder::record_completion(&cmd.command_id, &status, pool).await;
```

`flight_recorder::record_dispatch` reads the new `cli_commands` row and emits a structured `FlightEvent` to the `flight_events` table (new, Migration 0235). Downstream consumers (DNA, topology, heatmap) read from `flight_events` — not directly from `cli_commands`.

---

### Wire-Up: `behavior_tracker.rs`

**Target connection:** Tauri frontend approval gate → `behavior_tracker::record_signal`

Every time the user clicks Accept, Reject, or Edit on an agent output, the frontend calls `provenance.rs` commands. That call chain should also call `behavior_tracker::record_signal(signal_type, run_id, intent_hash, pool)`. This is the raw signal intake for I4 Alignment Mirror — without it, the mirror has no data.

---

### Wire-Up: `context_bus.rs`

**Target connection:** `commands/engine.rs` prompt assembly — replace per-engine ad-hoc context build

Currently each engine assembles its own context string inline. `context_bus.rs` was designed to centralize this — aggregate memory, DNA context, alignment mirror packet, temporal thread, and project context into one `ContextPacket` that every engine receives. The fix:

```rust
// In engine.rs execute_prompt, replace inline context assembly with:
let ctx = crate::commands::context_bus::assemble_context(session_id, pool).await?;
// ctx.inject_into_prompt(&mut system_prompt);
```

This single wiring point makes every subsequent intelligence layer improvement (I1 DNA, I4 Mirror, I6 Temporal) automatically available to every agent — they inject into `context_bus::assemble_context` and every engine gets them for free.

---

### Wire-Up: `semantic_cache.rs`

**Target connection:** `commands/engine.rs` before `reqwest` call to any external provider

Currently every API call goes direct. The semantic cache was built to check for a semantically equivalent prior result before spending tokens. The fix:

```rust
// In engine.rs, before API call:
if let Some(cached) = crate::commands::semantic_cache::lookup(intent_hash, model_id, pool).await {
    return Ok(cached); // saved tokens, zero latency
}
// ... API call ...
// After accepted result:
crate::commands::semantic_cache::store(intent_hash, model_id, &result, pool).await;
```

---

### Wire-Up: Runtime Watchdog *(CLI Roadmap G8)*

**Target connection:** `commands/scheduler.rs` — register a recurring 60-second background job

The `max_runtime_secs` governance column was built in CLI Roadmap Phase 9B and stored on every `conductor_sessions` row. `conductor_get_health_report` detects runtime overruns correctly. But detection is reactive — a session only knows it exceeded its runtime if someone calls the health report. Nothing automatically pauses it.

The fix is one background job:

```rust
// In scheduler.rs — register at startup alongside existing scheduled jobs:
scheduler.add_job("conductor_runtime_watchdog", Duration::seconds(60), async move {
    let now = now_utc();
    // Find active sessions that have exceeded their runtime ceiling
    let overruns = sqlx::query!(
        "SELECT id, max_runtime_secs, created_at FROM conductor_sessions
         WHERE status = 'active'
           AND max_runtime_secs > 0
           AND (strftime('%s', 'now') - strftime('%s', created_at)) > max_runtime_secs"
    )
    .fetch_all(&pool).await?;

    for session in overruns {
        // Pause the session (not hard-abort — operator can review and extend)
        sqlx::query!(
            "UPDATE conductor_sessions SET status = 'paused' WHERE id = ?",
            session.id
        )
        .execute(&pool).await?;

        // Emit a blocked event so the audit trail records the auto-pause
        emit_event_raw(&pool, &session.id, "system", "watchdog", "blocked",
            &json!({"reason": "runtime_exceeded",
                    "max_runtime_secs": session.max_runtime_secs,
                    "detected_at": now}).to_string()
        ).await?;
    }
});
```

**Why pause, not abort:** The session's work may be 95% complete. A hard abort destroys that. Pausing lets the operator review, extend the ceiling with `conductor_set_manual_ceiling("max_runtime_secs", ...)`, and resume — or checkpoint and abort if they choose. The "Back to Green" protocol already covers both paths.

---

### Wire-Up Priority Order

| Priority | Module | Reason |
|---|---|---|
| **1st** | `risk_predictor.rs` | Everything downstream depends on correct risk scoring |
| **2nd** | `flight_recorder.rs` | DNA + topology + heatmap all feed from trace events |
| **3rd** | `behavior_tracker.rs` | Alignment Mirror (I4) is dead without behavioral signals |
| **4th** | `context_bus.rs` | Single wiring point that makes all context injection automatic |
| **5th** | `dynamic_router.rs` | Replaces static dispatch — prerequisite for I1 model selection |
| **6th** | `semantic_cache.rs` | Direct cost savings; proof the cache layer works |
| **7th** | `invariant_engine.rs` + `invariant_scanner.rs` | Architectural integrity (I12) depends on these |
| **8th** | `learned_execution.rs` + `predictive_prewarmer.rs` | I1 DNA is the consumer; wire after DNA is live |
| **9th** | `context_compressor.rs` | Valuable but non-blocking — activate when context overflow becomes measurable |
| **10th** | Runtime Watchdog *(G8)* | Activates existing `max_runtime_secs` enforcement — scheduler.rs already exists |

---

### Migration for I0

**Migration 0235 — `flight_events`** (new table for structured trace events; `cli_commands` remains unchanged):

```sql
CREATE TABLE IF NOT EXISTS flight_events (
    id              TEXT PRIMARY KEY,
    command_id      TEXT NOT NULL,
    trace_id        TEXT NOT NULL,
    event_type      TEXT NOT NULL,      -- dispatch|completion|approval|rejection|error
    source_agent    TEXT NOT NULL,
    target_agent    TEXT NOT NULL,
    trust_domain    TEXT NOT NULL,
    intent          TEXT NOT NULL DEFAULT '',
    risk_level      TEXT NOT NULL DEFAULT 'low',
    latency_ms      INTEGER,
    token_cost_est  REAL,
    outcome         TEXT,               -- accepted|rejected|error|pending
    recorded_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fe_command  ON flight_events(command_id);
CREATE INDEX IF NOT EXISTS idx_fe_trace    ON flight_events(trace_id);
CREATE INDEX IF NOT EXISTS idx_fe_target   ON flight_events(target_agent, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_fe_recent   ON flight_events(recorded_at DESC);
```

---

## I1 — Execution DNA

> The system learns how you work and pre-stages what you need before you ask. Not next-token prediction — next-workflow prediction.

### What it is

Every agent run, swarm, skill execution, CLI command, and browser action leaves a structured trace. Over time, More AI builds a **behavioral fingerprint** — not just what was asked, but in what order, with what tools, following what patterns, producing what outcomes.

The fingerprint has three layers:

| Layer | What it tracks | Used for |
|---|---|---|
| **Sequence patterns** | Action A reliably precedes action B | Pre-stage B when A starts |
| **Context patterns** | Opening file X predicts needing context Y | Pre-load Y when X is opened |
| **Outcome patterns** | Model M on task type T has 94% acceptance rate | Auto-select M for T |

### What changes for the user

- Open a file with a compile error → 3 fix candidates already loaded before you type
- Start a new PR → relevant tickets, open bugs, and last 5 related PRs already surfaced
- Begin a swarm run → the best model for this task type already selected based on your history
- Open a browser tab on GitHub → context for that repo already active in the swarm

### What changes for agents

Agents receive **pre-staged context** from the DNA layer before they even start:
- Relevant prior runs on this file / repo / domain
- Your historical acceptance rate for different approaches to this problem type
- Pre-ranked model candidates based on your past outcomes for this intent

### How it works

```
Every CLI bus event → DNA Recorder
        │
        ▼
dna_sequences table (rolling 90-day window)
        │
        ▼
Pattern Engine (runs on idle CPU, not in the hot path)
        │
        ├── Sequence Predictor  → predict_next_action(current_context)
        ├── Context Predictor   → prefetch_context(file/url/task)
        └── Model Selector      → best_model_for(intent, history)
        │
        ▼
DNA Context Packet → injected into every agent launch
```

The Pattern Engine runs as a background Tokio task. It never blocks execution. If it produces no prediction, nothing changes — agents behave exactly as they do today.

### Governance alignment

- All data local (`model_scores.db` + new `dna.db`)
- Pattern engine has no network access — reads and writes local SQLite only
- DNA context packet is advisory only — agents can ignore it; governance gates are unchanged
- DNA data never included in any external API call (stripped before prompt assembly)
- User can clear DNA at any time: Settings → Intelligence → Reset Execution DNA

### Migrations

**Migration 0228 — `dna_sequences`:**
```sql
CREATE TABLE dna_sequences (
    id              TEXT PRIMARY KEY,
    trigger_hash    TEXT NOT NULL,   -- hash of (action_type + context_fingerprint)
    trigger_type    TEXT NOT NULL,   -- file_open|task_start|swarm_launch|browser_nav|cli_command
    trigger_context TEXT NOT NULL DEFAULT '{}',
    predicted_next  TEXT NOT NULL DEFAULT '[]',  -- JSON array of predicted actions
    confidence      REAL NOT NULL DEFAULT 0.0,
    outcome         TEXT NOT NULL DEFAULT 'pending',  -- accepted|rejected|ignored
    recorded_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dna_trigger ON dna_sequences(trigger_hash, recorded_at DESC);

CREATE TABLE dna_model_outcomes (
    id          TEXT PRIMARY KEY,
    intent_hash TEXT NOT NULL,   -- hash of task intent type
    model_id    TEXT NOT NULL,
    acceptance_rate REAL NOT NULL DEFAULT 0.0,
    run_count   INTEGER NOT NULL DEFAULT 0,
    avg_latency_ms INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(intent_hash, model_id)
);
```

---

## I2 — Shadow Swarm

> Every important execution runs a silent parallel version with a different configuration. The fallback is already done before you need it.

### What it is

When a swarm, skill, or agent task is marked as significant (cost > threshold, output will be committed, or user has opted in), a **shadow execution** runs simultaneously with a different configuration:
- Different model or model combination
- Different temperature or sampling
- Different swarm shape (2-model vs 4-model, different roles)

The shadow result is never shown unless:
1. The primary execution fails or produces a low-confidence result
2. The user explicitly requests a comparison
3. The primary result was rejected and the system offers an alternative

### What agents get from this

- Zero-latency fallback — the backup is already done
- Side-by-side comparison available on demand: "Show me what the other approach got"
- Over time, the DNA layer learns which shadow configurations consistently outperform primary — and promotes them

### The counterfactual engine

With shadow runs logged, the system can answer:

```
more-ai shadow compare --session last-week --intent code-review
```

"If you had used Claude Opus instead of Gemini 2.5 Pro for last week's 14 code reviews, 
acceptance rate would have been 91% vs your actual 73%. Estimated cost delta: +$0.40."

This is the first system that lets you **audit your model choices with evidence**.

### Shadow modes

| Mode | Triggers on | What runs in shadow |
|---|---|---|
| **Auto** | Tasks scored High/Critical by risk predictor | Best alternative model for intent |
| **Comparative** | User explicitly requests | User-selected config vs primary |
| **Counterfactual** | Post-hoc analysis only | Replayed from trace data |
| **OFF** | — | Shadow disabled (default for low-cost tasks) |

### Governance alignment

- Shadow executions go through the **same governance gates** as primary — same permission ceiling, same skill boundaries, same approval requirements
- Shadow results stored in `shadow_runs` table (new), linked to primary run via `trace_id`
- Shadow API calls count against cost tracking; user can set a shadow budget limit
- Shadow mode is configurable per intent type — never forced on

### Migration

**Migration 0229 — `shadow_runs`:**
```sql
CREATE TABLE shadow_runs (
    id              TEXT PRIMARY KEY,
    primary_run_id  TEXT NOT NULL,
    trace_id        TEXT NOT NULL,
    config_json     TEXT NOT NULL DEFAULT '{}',  -- model, temperature, swarm shape
    result          TEXT,
    acceptance      TEXT NOT NULL DEFAULT 'pending',  -- accepted|rejected|not_shown
    latency_ms      INTEGER,
    cost_usd        REAL NOT NULL DEFAULT 0.0,
    run_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shadow_primary ON shadow_runs(primary_run_id);
CREATE INDEX IF NOT EXISTS idx_shadow_trace   ON shadow_runs(trace_id);
```

---

## I3 — Execution Topology Map

> A live, interactive graph of everything running in the intelligence fabric. The first time you see your AI thinking on a graph, you cannot go back to a chat box.

### What it is

A full-screen visualization panel (new workspace tab: **Intelligence Map**) showing every active agent, skill, integration, model, data flow, and P2P peer as a live graph.

```
Nodes:        Agents, skills, models, integrations, P2P peers
Edges:        Active data flows and CLI commands between them
Colors:        Green=active  Yellow=waiting  Red=blocked  Gray=idle
Animation:    Pulses on active data flow; glows on pending approval
```

### What you can do with it

- **Click any node** → inspect current state, input, output, permissions, trust domain
- **Click any edge** → see exactly what data is flowing, with full command envelope
- **Zoom out** → see the entire mesh including P2P peers
- **Zoom in** → trace a single CLI command from origin through every hop to result
- **Time scrub** → replay the last N minutes of execution as an animation
- **Filter** → show only Internal / External / P2P / Browser nodes

### Why agents get better because of this

The map is not just a viewer. It is an **execution surface**:

- Drag a task from one agent to another to re-route it
- Right-click a blocked node → "Approve pending command" without leaving the map
- Right-click an edge → "Pause this data flow" (injects a governance gate mid-flight)
- Select a cluster → "Run shadow comparison on this subgraph"

### Architecture

```
CLI Bus events (already emitted) → Topology Event Stream (SSE)
        │
        ▼
topology_snapshots table (ring buffer, last 1000 events)
        │
        ▼
React component: TopologyMap.tsx
Uses: @react-three/fiber (Three.js — already a dependency)
Layout: force-directed graph (d3-force or similar)
Update: SSE subscription → incremental node/edge updates
```

Three.js is already in the dependency tree for this project. The CLI bus already emits all the events needed. This is a visualization layer — no new data collection required.

### Governance alignment

- Read-only visualization by default; write actions (re-route, approve, pause) go through the same approval gate as any CLI command
- No new data leaves the system — the map reads from the CLI bus event stream
- Time scrub reads from `cli_commands` table only — no additional recording needed

---

## I4 — Alignment Mirror

> The AI becomes more "you" over time — not by training on your data, but by learning from your decisions.

### What it is

Every time you accept, reject, edit, or re-run an agent output, you are expressing a preference. The **Alignment Mirror** collects those signals and builds a **local preference profile** — not a fine-tuned model, but a structured map of what quality means to you specifically.

### What it learns

| Signal | What it means |
|---|---|
| Output accepted as-is | This approach, this style, this level of detail was right |
| Output accepted after edit | Accepted concept, wrong execution — stores the diff as a style signal |
| Output rejected + re-run | Wrong approach — stores what was rejected and what was eventually accepted |
| Output accepted but model changed | You preferred a different model for this intent — updates DNA model selector |
| Approval denied | This action type needs more caution for this context |

### What changes for agents

The Alignment Mirror emits a **preference packet** injected into every agent system prompt:

```
User preference signals (from Alignment Mirror):
- Code review style: concise over thorough (87% acceptance on concise)
- Variable naming: descriptive (edits avg +2.3 chars toward longer names)
- Test coverage: always expected (rejected 23% of outputs missing tests)
- Risk posture: conservative (approval rate for High-risk actions: 31%)
- Preferred explanation depth: one-line for known patterns, paragraph for novel ones
```

No prompt injection for things the mirror hasn't observed. The packet grows over time as more signals are collected. Agents that receive a richer mirror packet make fewer mistakes.

### What the user sees

Settings → Intelligence → Alignment Mirror shows a **living preferences panel** — not settings you configure, but preferences the system observed from your behavior. You can confirm, dismiss, or override any entry. Dismissed signals are not re-observed.

### Governance alignment

- All preference data stays in `alignment_mirror` table in `more_ai.db`
- Mirror packet is stripped before any external API call — your preferences are never sent to model providers
- Mirror never influences governance decisions (permissions, approval gates, skill boundaries) — only agent output style
- User can reset the mirror at any time: Settings → Intelligence → Reset Alignment Mirror

### Migration

**Migration 0230 — `alignment_mirror`:**
```sql
CREATE TABLE alignment_mirror (
    id              TEXT PRIMARY KEY,
    signal_type     TEXT NOT NULL,   -- accepted|edited|rejected|model_changed|approval_denied
    intent_hash     TEXT NOT NULL,
    context_hash    TEXT NOT NULL,
    original_output TEXT,
    edited_output   TEXT,
    preference_key  TEXT NOT NULL,   -- e.g. "code_review_style", "variable_naming"
    preference_value TEXT NOT NULL,
    confidence      REAL NOT NULL DEFAULT 0.5,
    observed_at     TEXT NOT NULL DEFAULT (datetime('now')),
    dismissed       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_mirror_intent ON alignment_mirror(intent_hash, dismissed, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_mirror_key    ON alignment_mirror(preference_key, dismissed);
```

---

## I5 — AI Work Ledger

> The first system that answers "is our AI investment actually working?" — with real numbers from real usage, not benchmarks.

### What it is

A running economic ledger that tracks not just API cost ($) but **value delivered** — human time saved, errors caught before production, quality outcomes, and model efficiency. Built entirely on data the system already collects in `model_scores.db` and `provenance.db`.

### What it measures

| Metric | How calculated | Data source |
|---|---|---|
| API cost | Tokens × provider rate | `model_scores.db` |
| Estimated time saved | Task type × baseline human time | `model_scores.db` + DNA task catalog |
| Error intercept rate | Bugs caught by agents / bugs found post-commit | `provenance.db` + git integration |
| Model efficiency | Acceptance rate × cost | `model_scores.db` |
| Rework rate | Rejected + re-run count / total runs | `model_scores.db` |
| Execution debt balance | Unverified high-risk outputs | `cli_commands` + I7 (Debt Tracker) |

### Weekly and monthly reports

```
Week of 2026-05-20 — AI Work Summary

  Time saved:      ~34 hours  (research: 18h, code review: 11h, translation: 5h)
  Errors intercepted:  7 bugs before commit  (3 in security-sensitive paths)
  API cost:        $4.12  (↓18% vs last week — model selection improved)
  Best model this week: Claude Sonnet 4.6 (94% acceptance on code review)
  Least efficient:  GPT-4o on translation tasks (61% acceptance — consider switching)
  Execution debt:   3 unverified outputs in src/auth/  [ Review Now ]

  ROI estimate:  ~$1,200 in equivalent contractor hours for $4.12 in API cost.
```

### What agents get

The Work Ledger feeds back into the DNA layer's model selector — models with high acceptance rates for a given intent are ranked higher in future selections. The Ledger is both a report for the human and a continuous feedback signal for the system.

### Governance alignment

- All data from existing local DBs — no new collection required
- Time-saved estimates use configurable baselines (Settings → Intelligence → Ledger Baselines) — never claimed as fact, always labeled "estimate"
- ROI figures are local estimates for the user's reference — never transmitted anywhere
- Error intercept rate requires the git integration (Phase 8.2) to be meaningful — gracefully degrades without it

---

## I6 — Temporal Context Windows

> You never have to re-explain what you're working on. The system knows your current working thread and maintains it across every tool.

### What it is

Context windows today are defined by token count and reset between sessions. **Temporal context** is defined by **working session + relevance** — the system tracks what you're actively working on and maintains a curated context thread that persists across the IDE, browser, swarm, terminal, and P2P session.

### How it works

```
Session Detector monitors:
  ├── Files opened/edited in the last N minutes
  ├── CLI commands issued in the current working thread
  ├── Browser pages visited on cooperative+ domains
  ├── Agent outputs accepted in this session
  └── P2P session context (if peer collaboration active)
        │
        ▼
Working Thread Model:
  - Open problems (tasks started, not resolved)
  - Closed problems (resolved in this session)
  - Stalled problems (started > 30min ago, no recent activity)
  - Related entities (files, repos, URLs, models, agents)
        │
        ▼
Temporal Context Packet (auto-injected into every agent launch):
  "Current working thread: auth system refactor (3h 20min active)
   Files in scope: auth.rs, key_store.rs, lib.rs
   Open problem: argon2 hash migration not yet tested
   Last agent output (accepted): refactored key rotation logic
   Browser context: OWASP session management best practices (read 12min ago)"
```

### What changes for agents

An agent receiving temporal context already knows:
- What problem is currently open
- What's already been tried
- What was already accepted so it doesn't duplicate it
- What the human was reading just before asking

The agent's first response is qualitatively different from one that starts cold with only the user's current prompt.

### What changes for the user

- Start a new conversation mid-task → no need to re-explain the context
- Switch from IDE to browser and back → context thread is continuous
- Resume work the next morning → system surfaces "you left these 3 problems open yesterday"

### Governance alignment

- Working thread is built from locally-stored data only (CLI bus, browser session memory, provenance.db, memory.db)
- Temporal context packet is stripped of sensitive content before external API calls (same stripping rules as memory.db injection today)
- User can inspect and edit the current working thread: Settings → Intelligence → Active Context
- Working thread data pruned after 7 days of inactivity (configurable)

### Migration

**Migration 0231 — `working_threads`:**
```sql
CREATE TABLE working_threads (
    id              TEXT PRIMARY KEY,
    thread_key      TEXT NOT NULL UNIQUE,  -- hash of primary task context
    label           TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'open',  -- open|stalled|closed
    entities_json   TEXT NOT NULL DEFAULT '[]',
    open_problems   TEXT NOT NULL DEFAULT '[]',
    closed_problems TEXT NOT NULL DEFAULT '[]',
    last_activity   TEXT NOT NULL DEFAULT (datetime('now')),
    started_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wt_status   ON working_threads(status, last_activity DESC);
```

---

## I7 — Execution Debt Tracker

> AI decisions accumulate risk over time the same way code accumulates technical debt. This makes it visible, measurable, and actionable.

### What it is

Every agentic action that was:
- Approved under time pressure (approval granted in < 3 seconds)
- Completed but never verified (output accepted, no downstream test or review)
- Executed by a model with known lower confidence on this task type
- Touches a security-sensitive path (auth, keys, migrations, external APIs)

...is tagged as **execution debt**. The debt accumulates in a tracker, prioritized by risk, and surfaced for resolution.

### What the debt tracker shows

```
Execution Debt — src/auth/                          Risk: HIGH
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
3 unverified outputs  ·  2 quick-approvals  ·  1 security-path write
Last added: 2026-05-19  ·  Oldest: 2026-05-15

  1. [HIGH]   key_store.rs line 142 — AES key rotation logic
              Added by: swarm run  ·  Model: Gemini 2.5 Pro  ·  Not tested
              [ Schedule Verification Swarm ]  [ Mark Reviewed ]  [ View Output ]

  2. [MEDIUM] auth.rs line 89 — Session timeout update
              Approved in 1.2s (quick-approval)  ·  No review since
              [ Schedule Verification Swarm ]  [ Mark Reviewed ]

  3. [LOW]    mod.rs — pub export added
              Completed  ·  No test coverage on new export
              [ Mark Reviewed ]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Total execution debt: 14 items  ·  3 HIGH · 6 MEDIUM · 5 LOW
```

### How debt is resolved

- **Schedule Verification Swarm** → launches a targeted swarm with "verify this specific output" as the task, with the original context pre-loaded
- **Mark Reviewed** → human confirms they've verified it manually; logged to audit chain
- **Debt auto-clears** when downstream tests pass, a follow-up agent run verifies, or a human review is logged

### What agents get from this

Before a new agent run on a file that has execution debt, the agent receives: "Note: 2 unverified prior outputs exist in this file (HIGH risk). Consider reviewing before adding new changes." The agent can factor this into its approach.

### Governance alignment

- Debt classification is driven by the existing risk predictor (already part of the governance pipeline)
- "Quick approval" threshold is configurable (default: < 3 seconds)
- Security-sensitive path classification uses the same path rules as the skill boundary system
- Debt items never block execution — they are advisory, not gates (users can override)

### Migration

**Migration 0232 — `execution_debt`:**
```sql
CREATE TABLE execution_debt (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL,      -- links to cli_commands
    trace_id        TEXT NOT NULL,
    risk_level      TEXT NOT NULL DEFAULT 'low',  -- low|medium|high|critical
    debt_type       TEXT NOT NULL,      -- unverified|quick_approval|security_path|low_confidence_model
    file_path       TEXT NOT NULL DEFAULT '',
    line_hint       INTEGER,
    description     TEXT NOT NULL,
    model_id        TEXT,
    status          TEXT NOT NULL DEFAULT 'open',  -- open|resolved|dismissed
    resolved_at     TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_debt_status    ON execution_debt(status, risk_level, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_debt_file      ON execution_debt(file_path, status);
```

---

## I8 — Signed Execution Contracts

> Share a governed AI behavior as a verifiable file — not a prompt, not a setting, but a signed contract that declares exactly what the agent will do and what it won't.

### What it is

Phase 6 (CLI Roadmap) defines execution contracts. This extends them to be **exportable, importable, and cryptographically signed** — shareable as `.more-ai-contract` files without any central server or marketplace. Contracts travel via P2P DataChannel, file transfer, or any out-of-band method. Verification is always local.

### What a signed contract contains

```json
{
  "contract_id": "uuid-v4",
  "name": "nightly-security-audit",
  "description": "Runs a nightly security review on src/ — reads, lints, tests, opens GitHub issues. Never writes files or pushes git.",
  "version": "1.0.0",
  "author": "more-ai/local-identity",
  "scope": ["src/"],
  "allowed_skills": ["fs.read", "shell.lint", "shell.test", "github.create_issue"],
  "forbidden_skills": ["fs.write", "git.push", "shell.run_arbitrary", "http.external"],
  "permission_ceiling": "interactive",
  "max_duration_s": 1800,
  "governance_hash": "sha256:...",
  "issued_at": "2026-05-20T00:00:00Z",
  "signature": "ed25519:base64...",
  "public_key": "ed25519:base64..."
}
```

### How sharing works — no web server

```
Alice wants to share the nightly-security-audit contract with Bob:

1. Alice: more-ai contract export nightly-security-audit → nightly-security-audit.more-ai-contract
2. Alice sends the file to Bob (P2P DataChannel, email, Slack, USB — any method)
3. Bob: more-ai contract import nightly-security-audit.more-ai-contract
4. More AI verifies Ed25519 signature against Alice's public key
5. More AI checks that declared skills/permissions are within Bob's local governance policy
6. Bob reviews the contract in Settings → CLI → Execution Contracts
7. Bob approves → contract is active on his instance
```

**Verification is entirely local.** Alice's public key is included in the file. The governance check runs against Bob's local ANTIGRAVITY policy — a contract that asks for permissions Bob's governance policy doesn't allow is rejected outright, regardless of Alice's signature.

### The Ed25519 key

More AI already uses Ed25519 for P2P identity (P2P Collaborate). The same key pair signs contracts. The public key is shareable by design — it's the identity proof, not a secret.

### Governance alignment

- Import runs the full governance policy check — imported contracts can never exceed local permission limits
- Contracts are stored in the existing `agent_contracts` table (migration 0103)
- Signature verified locally using the included public key — no PKI server, no certificate authority
- Users can revoke any imported contract at any time
- Contract file format is plaintext JSON — fully inspectable before import

---

## I9 — Cognitive Load Balancing

> Agents are smart about their work. This makes them smart about you.

### What it is

More AI monitors the human operator's **cognitive bandwidth** — the number of pending decisions, active notifications, open approval requests, and interrupted tasks. When load crosses a configurable threshold, the system throttles new agent launches, batches approvals into digests, and holds non-urgent completions until the operator has capacity.

The agents do not slow down their work. They buffer it appropriately for the human in the loop.

### How load is measured

```
Cognitive Load Score (0–100):

  Pending approvals:      × 8 per item     (max 40)
  Interrupted tasks:      × 6 per task     (max 24)
  Active swarm runs:      × 4 per run      (max 20)
  Unread CLI events:      × 0.5 per event  (max 16)
  ──────────────────────────────────────────────────
  Total load score: sum of above, capped at 100
```

### What happens at each threshold

| Load score | Behavior |
|---|---|
| 0–30 | Normal — all new agent launches proceed immediately |
| 31–55 | Moderate — low-priority agent launches queued; user notified gently |
| 56–75 | High — only critical/user-initiated runs launch; others queue with estimated wait |
| 76–100 | Critical — all non-urgent launches paused; approvals batched into a single digest every 5 minutes |

### What the user sees

System tray icon changes color (green → yellow → orange → red) to reflect load score. A non-intrusive status bar at the bottom of the workspace shows:

```
Load: 67 (High)  ·  4 pending approvals  ·  2 tasks queued  ·  Est. clear: 8min
[ Review Approvals ]  [ Pause All ]  [ Override — Launch Anyway ]
```

"Review Approvals" opens a single digest showing all pending items in priority order — one decision surface instead of 4 separate dialogs.

### What agents get

Agents that are waiting in the queue receive a "human bandwidth low" signal and can use the wait time productively — pre-staging context, running shadow executions, pre-fetching resources — so they are ready to execute the moment the queue clears.

### Governance alignment

- Cognitive load balancing is **advisory to the scheduler only** — it never overrides user-initiated commands or Critical-risk governance gates
- `[ Override — Launch Anyway ]` is always available — the system never locks the user out
- Load scoring uses only local state (pending approvals count, active run count) — no monitoring of human behavior outside the app
- Load thresholds are fully configurable: Settings → Intelligence → Cognitive Load Thresholds

---

## I10 — Patch Capsule

> Reads your build and runtime errors, diagnoses the root cause, and delivers a sealed repair package — diff, apply script, rollback script, and verification proof — that you run manually. Never edits production files directly.

### What it is

The Patch Capsule is a **Console-Aware Repair Agent**. When activated, it reads recent build output, compile errors, and runtime logs, maps failures to source files, and generates a complete, self-contained repair folder. The folder contains everything needed to apply the fix and undo it. The human reviews the diagnosis, runs the patch manually, then runs the verification script. The outcome is recorded into repair memory so future capsules improve over time.

The agent proposes. You decide. The rollback is already written before you run anything.

### What a Patch Capsule looks like

```
repairs/
  2026-05-20_0412_scores_unwrap_fix/
    repair_manifest.json     — ID, timestamp, error signature, touched files, backup hashes
    diagnosis.md             — error, root cause, affected files, risk level, proposed fix
    patch.diff               — the actual code changes
    apply_patch.ps1          — backs up touched files, applies the diff
    rollback.ps1             — restores exact pre-patch state from backup
    verification.ps1         — cargo build + npm build + npx tsc + targeted tests
    touched_files_backup/    — snapshot of each file before the patch
    proof_log.md             — written by verification.ps1 after it runs
```

### How it works

```
User activates Patch Capsule
        │
        ▼
Log Extractor reads:
  ├── cargo build stderr  (Rust compile errors)
  ├── npm / npx tsc       (TypeScript errors)
  ├── app runtime log     (panics, unwrap failures, tauri errors)
  └── last N lines of console output
        │
        ▼
Error Classifier
  ├── stack trace  → source file + line range
  ├── compile error → file + rule
  └── runtime panic → last known call site
        │
        ▼
Repair Planner
  ├── reads affected files in full
  ├── generates root cause hypothesis
  └── proposes fix strategy + risk level
        │
        ▼
Patch Generator
  ├── produces patch.diff
  ├── generates apply_patch.ps1 (backup first, then apply)
  ├── generates rollback.ps1 (restore from backup)
  └── generates verification.ps1 (fixed gates — cargo, npm, tsc, targeted tests)
        │
        ▼
Capsule Builder
  ├── creates repairs/YYYY-MM-DD_HHMM_[slug]/ folder
  ├── writes all files and backup snapshots
  ├── writes repair_manifest.json with file hashes
  └── records capsule in patch_capsules table
        │
        ▼
User reviews diagnosis.md + patch.diff
        │
        ├── Run apply_patch.ps1   (manual)
        ├── Run verification.ps1  (manual)
        └── Run rollback.ps1 if verification fails  (manual)
        │
        ▼
Outcome recorded → repair memory learns
```

The `verification.ps1` script calls **your existing test infrastructure** — `cargo build`, `npm run build`, `npx tsc --noEmit`, and the specific Playwright tests tagged to the affected area. It does not generate new tests. Fixed gates, not AI-authored proof.

### What the user sees

A Patch Capsule panel in the IDE workspace (or CLI output) summarizes the ready capsule:

```
Patch Capsule Ready — 2026-05-20 04:12
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Error:    thread panicked at 'called `Option::unwrap()` on a `None` value'
          src-tauri/src/commands/scores.rs:142
Cause:    model_id returned None when a direct-API model has no score entry yet
Risk:     LOW — isolated to score lookup, no write path affected
Files:    src-tauri/src/commands/scores.rs

Capsule:  repairs/2026-05-20_0412_scores_unwrap_fix/
  ✓ diagnosis.md   ✓ patch.diff   ✓ apply_patch.ps1
  ✓ rollback.ps1   ✓ verification.ps1

[ Open Folder ]  [ View Diff ]  [ Copy Apply Command ]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

### Risk levels and permission ceiling

| Risk Level | What it means | Capsule behavior |
|---|---|---|
| **LOW** | Isolated logic, no security/auth/key path | Capsule generated, panel opens automatically |
| **MEDIUM** | Logic change with downstream effects | Capsule generated, flagged for review |
| **HIGH** | Touches auth, keys, security-sensitive path | Capsule generated, risk banner shown prominently |
| **BLOCKED** | Applied migration files, governance contracts | Capsule NOT generated — manual-only label shown |

| Action | Permission |
|---|---|
| Read console / build logs | Auto |
| Read source files | Auto |
| Generate repair capsule folder | Auto |
| Modify app source files | Manual only (user runs `apply_patch.ps1`) |
| Run verification | Manual (user runs `verification.ps1`) |
| Rollback | Manual (user runs `rollback.ps1`) |
| Modify governance contracts | Blocked |
| Modify applied migration files | Blocked |

### Integration with I7 — Execution Debt Tracker

Every I7 debt item with an associated error signature gains a **[ Generate Patch Capsule ]** action button. When clicked, the Patch Capsule agent is pre-seeded with the debt item's source context, the original run trace, and the file path — skipping the log extraction step entirely. The capsule is generated in the same `repairs/` folder.

This closes the loop between "this output was never verified" (I7 surfaces it) and "here is a sealed fix with rollback" (I10 delivers it).

### What agents learn from this

After each capsule outcome (applied + verified, or rolled back), the result is written to `patch_capsules`:

- Which error class this was (error signature hash)
- Which files were affected
- Whether verification passed on the first attempt
- Whether rollback was needed
- Which model generated the patch
- Repair latency (time from capsule creation to outcome)

Over time the system accumulates **Repair Memory**:

- Error signatures that have known successful fix patterns
- Models that produce higher-quality patches for specific error types (fed back to I1 DNA model selector)
- Files that are patched frequently — correlated with I7 debt as a quality signal
- Patch attempts that required rollback — stored as failure signatures to inform future planner strategy

This does not require a frontier model to get smarter. It requires the platform to accumulate repair telemetry. That is the moat.

### Governance alignment

- Capsule folder is created in the project directory under `repairs/` — never written to app source directly
- All file modifications happen only when the user runs `apply_patch.ps1` manually
- `apply_patch.ps1` creates `touched_files_backup/` before touching anything — rollback is always available
- Verification uses existing test gates only — the script never generates new assertions or bypasses `--no-verify`
- BLOCKED items (migrations, governance contracts) are refused at classification time — no capsule is generated, an explanation is written to the panel instead
- Repair memory stored in `patch_capsules` table in `more_ai.db` — local only, never transmitted

### Migration

**Migration 0234 — `patch_capsules`:**
> **Note:** Migration 0233 is reserved by the CLI Roadmap (Phase 6B — `cli_simulations` table). Patch Capsule uses 0234.
```sql
CREATE TABLE patch_capsules (
    id              TEXT PRIMARY KEY,
    capsule_path    TEXT NOT NULL,              -- relative path: repairs/YYYY-MM-DD_HHMM_slug/
    error_signature TEXT NOT NULL,              -- hash of error class + file + line
    error_text      TEXT NOT NULL,
    root_cause      TEXT NOT NULL DEFAULT '',
    risk_level      TEXT NOT NULL DEFAULT 'low',      -- low|medium|high|blocked
    files_affected  TEXT NOT NULL DEFAULT '[]',       -- JSON array of file paths
    backup_hashes   TEXT NOT NULL DEFAULT '{}',       -- JSON map: file_path → sha256
    patch_hash      TEXT,                             -- sha256 of patch.diff
    model_id        TEXT,                             -- model that generated the patch
    debt_item_id    TEXT,                             -- FK to execution_debt.id if spawned from I7
    status          TEXT NOT NULL DEFAULT 'pending',  -- pending|applied|verified|rolled_back|dismissed
    applied_at      TEXT,
    verified_at     TEXT,
    rolled_back_at  TEXT,
    outcome         TEXT,                             -- pass|fail|partial
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_capsules_status ON patch_capsules(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_capsules_sig    ON patch_capsules(error_signature);
CREATE INDEX IF NOT EXISTS idx_capsules_debt   ON patch_capsules(debt_item_id) WHERE debt_item_id IS NOT NULL;
```

---

## I11 — Convergence Verification Layer

> Multiple agents work independently. Before a major execution commits, ask: did they arrive at the same place? Agreement amplifies confidence. Divergence is the signal to stop.

### The Problem This Solves

Multi-agent swarms can produce:
- Different solutions to the same problem
- Different architectural assumptions
- Different risk assessments
- Different interpretations of the same intent

When agents diverge silently, the one whose output gets accepted carries hidden assumptions that the other agents caught as problems. The result is **undetected architecture drift** — the system looks correct locally while drifting globally.

Most AI failure is not intelligence failure. It is convergence failure.

### What It Does

Before any multi-agent run commits output that touches:
- Schema migrations
- Auth/key paths
- Public API surfaces
- Cross-module contracts
- CLI bus routing rules

...the Convergence Verification Layer runs a **structural agreement check**:

```
Swarm run completes (3 agents, same task)
        │
        ▼
Convergence Analyzer receives all 3 outputs
        │
        ├── Structural similarity score (0–100)
        ├── Assumption alignment check (conflicting assumptions flagged)
        ├── Architecture pattern match (does output align with existing patterns?)
        └── Invariant consistency check (do all outputs respect declared invariants?)
        │
        ▼
Agreement verdict:
  ≥ 85 — Strong convergence → proceed
  60–84 — Partial convergence → surface divergences, request confirmation
  < 60  — Divergence detected → halt, trigger Verifier Swarm
```

### The Verifier Swarm

When divergence is detected, a targeted **Verifier Swarm** is automatically launched:
- 2–3 agents, different from the original run
- Task: "These 3 agents gave different answers. Identify the structural disagreement and recommend the correct approach."
- Output: Structured divergence report + recommended resolution

The verifier swarm output is presented in the UI before the user can commit anything.

```
┌─────────────────────────────────────────────────┐
│  ⚠ Convergence Divergence Detected              │
│                                                  │
│  Task: auth system refactor                      │
│  Agents: Claude, Gemini, Llama                   │
│                                                  │
│  Agreement score: 52 / 100                       │
│                                                  │
│  Divergence points:                              │
│  • Claude: session tokens in keys.db             │
│  • Gemini: session tokens in more_ai.db          │
│  • Llama: session tokens in memory only          │
│                                                  │
│  Verifier recommendation:                        │
│  "keys.db is the correct location per the        │
│   architectural invariant in key_store.rs        │
│   (line 12). Claude's approach is correct."      │
│                                                  │
│  [ Accept Verifier Recommendation ]              │
│  [ Show Full Divergence Report ]                 │
│  [ Override — Accept Agent 1 Output ]            │
└─────────────────────────────────────────────────┘
```

### When convergence checking runs

| Trigger | Check depth |
|---|---|
| Multi-agent swarm on security/auth/migration path | Full convergence + verifier swarm if divergence detected |
| Multi-agent swarm on any committed output | Structural similarity score only |
| Single-agent run (Shadow Swarm active) | Primary vs shadow structural comparison |
| Single-agent run (no shadow) | No convergence check — single output |

### What agents receive

Before a convergence-eligible run, agents receive: "Note: your output will be structurally compared with 2 other agents' responses. Any architectural assumptions you make should be explicit and traceable to the codebase."

This changes how agents write their responses — they become more explicit about assumptions, knowing a verifier will check them.

### Governance alignment

- Convergence check is advisory for most task types; **blocking by default for migration and auth paths** (configurable)
- Verifier swarm goes through the same governance gates as any other swarm run
- User can override with explicit acknowledgment — never silently bypassed
- Divergence reports stored in `convergence_checks` table; linked to original run trace

### Migration

**Migration 0236 — `convergence_checks`:**
```sql
CREATE TABLE IF NOT EXISTS convergence_checks (
    id                  TEXT PRIMARY KEY,
    trace_id            TEXT NOT NULL,
    task_intent         TEXT NOT NULL,
    agent_count         INTEGER NOT NULL DEFAULT 0,
    agreement_score     REAL NOT NULL DEFAULT 0.0,
    verdict             TEXT NOT NULL DEFAULT 'pending',  -- converged|partial|diverged
    divergence_points   TEXT NOT NULL DEFAULT '[]',       -- JSON array
    verifier_run_id     TEXT,                             -- FK to cli_commands if verifier spawned
    verifier_verdict    TEXT,
    user_action         TEXT,                             -- accepted|overridden|dismissed
    checked_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_conv_trace   ON convergence_checks(trace_id);
CREATE INDEX IF NOT EXISTS idx_conv_verdict ON convergence_checks(verdict, checked_at DESC);
```

---

## I12 — Intent Clarity Engine

> The biggest hidden AI cost is solving the wrong problem correctly. Detect ambiguity before execution, not after four hours of rework.

### Three capabilities, one engine

I12 combines three reinforcing capabilities that all operate at the **same moment** — the instant between "user submits intent" and "agents begin executing":

1. **Ambiguity Scoring** — pre-execution confidence scoring with a clarification gate
2. **Architectural Integrity Linting** — system-level drift detection before output is committed
3. **Human Fatigue Detection** — operator signal degradation triggers proactive recovery

They share the same trigger point and the same response surface — a single pre-execution panel that can surface any or all three signals without cluttering the workflow.

---

### Capability 1 — Ambiguity Scoring

Before any agent run begins, the intent is scored for clarity:

```
User submits: "make it faster"
        │
        ▼
Ambiguity Scorer:
  Intent confidence: 47%
  
  Detected ambiguities:
  • "faster" — latency? throughput? startup time? build time?
  • No file/module scope specified — entire codebase in scope?
  • No constraint mentioned — acceptable trade-offs?
  
  Recommended clarification (one question):
  "Which 'faster' matters most — response latency, build speed, or startup time?
   And are you working in a specific file or the whole backend?"
```

```
User submits: "add error handling to the auth flow"
        │
        ▼
Ambiguity Scorer:
  Intent confidence: 91%
  → Proceed automatically
```

The threshold is configurable:
- **Below 60%** — halt and surface one clarification question (not a paragraph, not a form — one question)
- **60–79%** — proceed but flag the ambiguity in the execution log
- **80%+** — proceed silently

**Why one question matters:** The GPT conversation identified this precisely. Asking one question early costs 10 seconds. Discovering you solved the wrong problem costs hours. The clarification gate is the cheapest possible intelligence intervention.

### Scoring approach

The ambiguity score is computed locally from:
- Keyword ambiguity patterns (a curated list of inherently ambiguous terms: "faster", "better", "fix", "clean up", "refactor", etc.)
- Missing scope indicators (no file path, no module name, no function name)
- Missing constraint indicators (no "without changing X", no "only in Y")
- Contradiction with recent context (working on auth for 2h but intent says "video processing")
- Historical clarification rate for similar intents (from `flight_events` — how often this intent type needed rework)

No external model call. No latency. Purely local pattern matching and history lookup.

---

### Capability 2 — Architectural Integrity Linting

Before any output that touches module boundaries is committed, the system checks for system-level drift:

```
Agent proposes: add session validation to engine.rs
        │
        ▼
Architectural Linter:
  ⚠ Duplicate pattern detected:
  • session validation already exists in key_store.rs (line 89)
  • Two competing validation paths would exist after this change
  
  ⚠ Boundary violation risk:
  • engine.rs accessing keys.db directly would bypass the key_store abstraction
  
  Recommendation:
  "Call key_store::validate_session() instead of reimplementing validation in engine.rs"
```

This is different from `invariant_scanner.rs` (which checks code-level invariants like "no unwrap in auth paths"). The architectural linter checks **cross-module structural patterns**:

| Check | What it catches |
|---|---|
| Duplicate orchestration patterns | 2+ modules doing the same coordination job |
| Competing context assembly | Multiple ad-hoc context builders (the current state of the codebase) |
| Security boundary bypass | Direct DB access that should go through an abstraction |
| Schema divergence | Code using column names that don't match the current migration |
| Dead abstraction | An interface (context_bus, semantic_cache) that was built but nothing calls |

The linter reads:
- `commands/mod.rs` (module inventory)
- Recent `flight_events` (which modules are actually being called)
- The codebase's declared invariants (`invariant_engine.rs` invariant list)
- The module dependency graph (inferred from `use crate::commands::*` imports)

**The dead abstraction check is the most important.** It would have caught the I0 wiring problem automatically.

---

### Capability 3 — Human Fatigue Detection

The system monitors soft signals from the operator session:

| Signal | Weight | Explanation |
|---|---|---|
| Retry rate > 3× in last 30 min | High | Multiple re-runs suggests something isn't working and the user is guessing |
| Contradictory consecutive instructions | High | "Make it shorter" followed by "add more detail" — conflicting mental model |
| Correction frequency rising | Medium | More edits per accepted output than the user's baseline |
| Approval latency dropping fast | Medium | Fast approvals signal reduced attention, not improved quality |
| Increasing ambiguity scores | Medium | Prompts getting vaguer as session extends |
| Session length > 4 hours | Low | Baseline fatigue signal |

When the weighted score crosses threshold, the system surfaces a **non-blocking suggestion** — not an alert, not a warning, not a blocker:

```
┌─────────────────────────────────────────────────┐
│  💡 Orchestration quality signal                 │
│                                                  │
│  Retry rate is up 4× in the last 20 minutes.    │
│  Recent prompts are scoring lower for clarity.  │
│                                                  │
│  Suggestions:                                    │
│  • Clarification pass — regenerate the current  │
│    task with a clearer intent before continuing  │
│  • Roadmap checkpoint — review what's done vs   │
│    what's open before the next swarm run         │
│  • Reduce swarm complexity — single-agent run   │
│    for the next 3 tasks                          │
│                                                  │
│  [ Clarification Pass ]  [ Dismiss ]            │
└─────────────────────────────────────────────────┘
```

This is the first system that treats the human as part of the execution quality loop — not just the approver at the end, but an active signal source whose current state affects the system's behavior.

### Governance alignment

- Ambiguity gate is **off by default for known/trusted intents** (CLI commands, file operations) — only activates for open-ended natural language prompts
- Architectural linting is **advisory only** — never blocks execution without user override
- Fatigue detection uses only in-session behavioral signals — no baseline biometric data, no persistent behavioral profile
- All three capabilities can be independently toggled in Settings → Intelligence → Clarity Engine
- Fatigue signals are session-scoped — cleared at session end, never persisted

### Migration

**Migration 0237 — `intent_clarity_log`:**
```sql
CREATE TABLE IF NOT EXISTS intent_clarity_log (
    id                   TEXT PRIMARY KEY,
    session_id           TEXT NOT NULL,
    intent_text          TEXT NOT NULL,
    ambiguity_score      REAL NOT NULL DEFAULT 1.0,    -- 0=clear, 1=maximally ambiguous (inverted from confidence)
    ambiguity_flags      TEXT NOT NULL DEFAULT '[]',   -- JSON array of detected ambiguity patterns
    clarification_asked  INTEGER NOT NULL DEFAULT 0,
    clarification_text   TEXT,
    user_response        TEXT,
    arch_lint_flags      TEXT NOT NULL DEFAULT '[]',   -- JSON array of architectural issues
    fatigue_score        REAL NOT NULL DEFAULT 0.0,    -- 0=fresh, 1=high fatigue signal
    fatigue_signals      TEXT NOT NULL DEFAULT '[]',   -- JSON array of signals that fired
    outcome              TEXT NOT NULL DEFAULT 'proceeded',  -- proceeded|clarified|cancelled
    logged_at            TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_icl_session ON intent_clarity_log(session_id, logged_at DESC);
CREATE INDEX IF NOT EXISTS idx_icl_ambig   ON intent_clarity_log(ambiguity_score DESC, logged_at DESC);
```

---

## I-P2P — Conductor P2P Hardening

> **Origin:** Gaps G5, G6, G7 deferred from CLI Roadmap Phase 9B/9C. Migrated here because all three require P2P transport event hooks — infrastructure that will be live and battle-tested by the time the Intelligence layer reaches this point. Do not build these before I8 (Signed Execution Contracts), which activates the P2P identity layer these corrections depend on.

These three items harden the `conductor_p2p_federation` table and the `conductor_worker_leases` expiry logic against real-world P2P network conditions. None require new migrations — they write to tables already built in CLI Roadmap migrations 0252–0253.

---

### G5 — Clock Skew Tolerance for Heartbeat Lease Expiry

**Problem:** Worker leases expire at `lease_expires_at` computed as `now + heartbeat_interval × 3`. If a P2P peer's system clock drifts by more than `heartbeat_interval` seconds relative to the Joint Master, the peer's heartbeats arrive "late" according to the master's clock, causing valid leases to be incorrectly marked stalled/expired. On a `lite`-tier machine with a 120-second heartbeat interval, 2 minutes of clock drift triggers false zombie detection.

**Fix:**

```rust
// In fractal_swarm.rs conductor_heartbeat — add clock skew tolerance:
const CLOCK_SKEW_TOLERANCE_SECS: i64 = 30;

// When checking expiry on a received heartbeat:
let effective_expiry = (Utc::now() + Duration::seconds(CLOCK_SKEW_TOLERANCE_SECS))
    .format("%Y-%m-%dT%H:%M:%SZ").to_string();

// In the zombie detection queries:
// Replace: AND lease_expires_at < ?
// With:    AND lease_expires_at < datetime(?, '-30 seconds')
// Gives each lease a 30-second grace window on all expiry comparisons.
```

The tolerance constant should be configurable via `conductor_set_manual_ceiling` in a later pass. 30 seconds is safe for LAN peers; P2P peers over WAN may need 60 seconds.

---

### G6 — Capability Envelope Freshness Validation at Dispatch

**Problem:** The Signed Peer Capability Envelope (Phase 9B.0) is stored in `conductor_p2p_federation.peer1_capability_json` and refreshed every 60 seconds while the connection is live. But when a dispatch decision is made, the code reads the stored envelope without checking whether it is stale. If the refresh has failed (network hiccup, peer under load), the master could allocate work to a peer based on capacity numbers that are 5+ minutes old.

**Fix:**

```rust
// In conductor_p2p_elect_master or the dispatch path — add a freshness check:
async fn envelope_is_fresh(pool: &SqlitePool, federation_id: &str) -> bool {
    let row = sqlx::query!(
        "SELECT peer1_envelope_updated_at FROM conductor_p2p_federation WHERE id = ?",
        federation_id
    )
    .fetch_optional(pool).await;

    match row {
        Ok(Some(r)) => {
            // Envelope must have been updated within the last 90 seconds
            let threshold = (Utc::now() - Duration::seconds(90))
                .format("%Y-%m-%dT%H:%M:%SZ").to_string();
            r.peer1_envelope_updated_at
                .map(|t| t > threshold)
                .unwrap_or(false)
        }
        _ => false,
    }
}

// At dispatch time:
if !envelope_is_fresh(pool, &federation_id).await {
    // Fall back to stored hardware tier defaults — do not use envelope capacity numbers
    // Emit a warning event so the operator can see the degraded allocation
}
```

**Why this order matters:** Build after I8 (Signed Execution Contracts) which hardens the Ed25519 identity layer. A fresh envelope without identity verification is still spoofable; a verified-but-stale envelope is safer than an unverified fresh one.

---

### G7 — Auto-Degrade Federation on P2P Transport Disconnect

**Problem:** When a P2P WebRTC DataChannel closes (peer disconnects, network loss, process crash), `conductor_p2p_federation.status` remains `'active'`. The Swarm Observatory's bottleneck analysis uses `status = 'degraded'` to surface failing federations. Until a human runs `conductor_p2p_reconcile`, the federation looks healthy while routing decisions continue to allocate work to an offline peer.

**Fix:** Wire into the existing P2P connection lifecycle events in `p2p_cli_federation.rs`:

```rust
// In the WebRTC DataChannel on_close callback (p2p_cli_federation.rs):
async fn on_p2p_peer_disconnect(pool: &SqlitePool, peer_id: &str) {
    let now = now_utc();
    // Find any active federations involving this peer
    sqlx::query!(
        "UPDATE conductor_p2p_federation
         SET status = 'degraded',
             authority_mode = 'split',
             disconnected_at = ?
         WHERE (master_peer_id = ? OR peer_peer_id = ?)
           AND status = 'active'",
        now, peer_id, peer_id
    )
    .execute(pool).await.ok();

    // Emit a blocked event on the affected master session
    // so the Swarm Observatory audit timeline captures the disconnect
}
```

**Prerequisite:** The P2P DataChannel on_close event must be captured and routed to this handler. The WebRTC DataChannel infrastructure exists in `p2p_cli_federation.rs` — this is an additional callback registration, not new infrastructure.

---

### Build Position for I-P2P

Build I-P2P **after I8 (Signed Execution Contracts)** — G6 envelope freshness depends on the identity layer being hardened first. G5 and G7 can technically be built independently, but bundling all three into one pass is more efficient since they all touch the same tables.

**No new migrations required.** All three write to `conductor_worker_leases` (0252) and `conductor_p2p_federation` (0253), both already applied.

---

## Build Order

| Phase | Depends on | Effort | Why this order |
|---|---|---|---|
| **I0 — Wiring Audit** | All 11 existing stubs + their connection points | Medium | **Mandatory first.** Building I1–I12 on disconnected stubs compounds entropy instead of reducing it. |
| **I5 — AI Work Ledger** | Existing `model_scores.db` + `provenance.db` | Low | Data already collected; this is a reporting layer. Ships fast, proves intelligence layer value. |
| **I7 — Execution Debt Tracker** | CLI bus + `risk_predictor.rs` (wired in I0) | Low | Tags existing runs; no new data collection. I0's risk_predictor wiring is prerequisite. |
| **I12 — Intent Clarity Engine** | I0 wiring + `invariant_engine.rs` wired + `flight_events` table | Medium | Early in the sequence because ambiguity scoring pays back immediately; architectural linting depends on I0 wiring. |
| **I4 — Alignment Mirror** | `behavior_tracker.rs` (wired in I0) + `provenance.db` | Medium | Foundation for I1 model selection. I0's behavior_tracker wiring is prerequisite. |
| **I1 — Execution DNA** | I0 (all wiring) + I4 (model outcomes) + `flight_events` | Medium-High | Pre-staging requires flight_recorder wired (I0) and model outcomes established (I4). |
| **I11 — Convergence Verification** | I0 wiring + existing swarm engine + `invariant_engine.rs` wired | Medium | Depends on `invariant_engine.rs` wiring from I0; needs real flight_events data. |
| **I9 — Cognitive Load Balancing** | CLI bus pending queue + notification system | Low-Medium | Thin layer on existing approval system; ships after I12 since it shares the pre-execution panel. |
| **I6 — Temporal Context Windows** | I0 `context_bus.rs` wired + CLI bus + memory.db | Medium | Builds on context_bus wiring from I0; I1 DNA provides pre-staged context. |
| **I2 — Shadow Swarm** | Existing swarm engine + I1 (config selection) | Medium | I1 model selector chooses the shadow configuration. |
| **I8 — Signed Execution Contracts** | Existing `agent_contracts` + P2P Ed25519 identity | Medium | Ed25519 key already exists in P2P layer; thin signing layer. |
| **I3 — Execution Topology Map** | I0 `flight_recorder.rs` wired + `flight_events` + Three.js | Medium-High | Visualization of what's now a real event stream (after I0 wiring). |
| **I10 — Patch Capsule** | I7 (debt items) + I1 (repair model selection) + log access | Medium | Log reader + capsule generator; verification calls existing test gates. |
| **I-P2P — Conductor P2P Hardening** | I8 (Signed Contracts / P2P identity layer) | Low | G5 + G6 + G7 from CLI Roadmap. Clock skew tolerance, envelope freshness, auto-degrade on disconnect. One pass, three wire-ups. |

**I0 ships first — mandatory.** Then I5 and I7 (immediate visible value from existing data). Then I12 (intent clarity pays back on every run). The rest build on the foundation in sequence.

---

## Database Schema Summary

| Migration | Table(s) | Phase |
|---|---|---|
| 0228 | `dna_sequences`, `dna_model_outcomes` | I1 — Execution DNA |
| 0229 | `shadow_runs` | I2 — Shadow Swarm |
| 0230 | `alignment_mirror` | I4 — Alignment Mirror |
| 0231 | `working_threads` | I6 — Temporal Context Windows |
| 0232 | `execution_debt` | I7 — Execution Debt Tracker |
| **0233** | **`cli_simulations`** | **CLI Roadmap Phase 6B — Command Simulator** ⚠ RESERVED — do not use here |
| 0234 | `patch_capsules` | I10 — Patch Capsule |
| 0235 | `flight_events` | I0 — Intelligence Wiring Audit (flight recorder) |
| 0236 | `convergence_checks` | I11 — Convergence Verification Layer |
| 0237 | `intent_clarity_log` | I12 — Intent Clarity Engine |

Phases I3, I5, I8, I9 require no new migrations — they read from existing tables or use in-memory state.

---

## Governance Alignment Summary

| Phase | Local-first | No external training | Gov gate unchanged | User can reset |
|---|---|---|---|---|
| I0 Wiring Audit | ✓ | ✓ | ✓ (wires existing gates, adds nothing) | n/a |
| I1 Execution DNA | ✓ | ✓ | ✓ | ✓ |
| I2 Shadow Swarm | ✓ | ✓ | ✓ (same gates) | ✓ |
| I3 Topology Map | ✓ | ✓ | ✓ (read-only) | n/a |
| I4 Alignment Mirror | ✓ | ✓ | ✓ (style only) | ✓ |
| I5 Work Ledger | ✓ | ✓ | ✓ | n/a |
| I6 Temporal Context | ✓ | ✓ | ✓ | ✓ |
| I7 Execution Debt | ✓ | ✓ | ✓ (advisory) | ✓ |
| I8 Signed Contracts | ✓ | ✓ | ✓ (local verify) | ✓ |
| I9 Cognitive Load | ✓ | ✓ | ✓ (never blocks) | ✓ |
| I10 Patch Capsule | ✓ | ✓ | ✓ (manual apply only) | ✓ |
| I11 Convergence | ✓ | ✓ | ✓ (blocking only on auth/migration paths) | ✓ |
| I12 Intent Clarity | ✓ | ✓ | ✓ (advisory + one-question gate) | ✓ per capability |
| I-P2P Hardening | ✓ | ✓ | ✓ (defensive only — tightens existing checks) | n/a |

No phase here sends your data anywhere, modifies the governance gates, or requires an internet connection. Every phase can be disabled or reset by the user at any time.

---

*Intelligence Roadmap v1.2 — More AI by Trier OS — 2026-05-21*  
*v1.3: G8 runtime watchdog added to I0 wiring map; G5/G6/G7 Conductor P2P Hardening added as I-P2P section (deferred from CLI Roadmap v2.1)*  
*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*
