# Platform Intelligence Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** Planning  

> **Core thesis:** A tool that gets smarter every time you use it — not by sending your data anywhere, but by learning from every decision, every approval, every correction, and every completed run, entirely on your machine. Every phase here builds on data the system is already collecting. The intelligence layer is the interface on top of it.
>
> **Governance alignment:** Every phase here is local-first. No cloud training. No telemetry. No governance tied to external systems. All data stays in the existing SQLite files (`model_scores.db`, `provenance.db`, `memory.db`, `more_ai.db`). Every phase goes through the existing ANTIGRAVITY governance gate and audit chain.

---

## Table of Contents

0. [Pre-Build Audit Rule](#pre-build-audit-rule--read-before-you-write-a-single-line)
1. [I1 — Execution DNA](#i1--execution-dna)
2. [I2 — Shadow Swarm](#i2--shadow-swarm)
3. [I3 — Execution Topology Map](#i3--execution-topology-map)
4. [I4 — Alignment Mirror](#i4--alignment-mirror)
5. [I5 — AI Work Ledger](#i5--ai-work-ledger)
6. [I6 — Temporal Context Windows](#i6--temporal-context-windows)
7. [I7 — Execution Debt Tracker](#i7--execution-debt-tracker)
8. [I8 — Signed Execution Contracts](#i8--signed-execution-contracts)
9. [I9 — Cognitive Load Balancing](#i9--cognitive-load-balancing)
10. [Build Order](#build-order)
11. [Database Schema](#database-schema)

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

## Build Order

| Phase | Depends on | Effort | Why this order |
|---|---|---|---|
| **I5 — AI Work Ledger** | Existing `model_scores.db` + `provenance.db` | Low | Data already collected; this is a reporting layer |
| **I7 — Execution Debt Tracker** | CLI bus + risk predictor (existing) | Low | Tags existing runs; no new data collection |
| **I4 — Alignment Mirror** | `provenance.db` (existing accept/reject signals) | Medium | Foundation for I1 model selection |
| **I1 — Execution DNA** | I4 (model outcomes) + CLI bus audit + browser session memory | Medium-High | Pre-staging requires pattern library |
| **I9 — Cognitive Load Balancing** | CLI bus pending queue + notification system | Low-Medium | Thin layer on existing approval system |
| **I6 — Temporal Context Windows** | CLI bus + browser session memory + memory.db | Medium | Builds on context systems already in place |
| **I2 — Shadow Swarm** | Existing swarm engine + I1 (config selection) | Medium | Parallel execution; I1 chooses shadow config |
| **I8 — Signed Execution Contracts** | Existing agent_contracts + P2P Ed25519 identity | Medium | Ed25519 key already exists in P2P layer |
| **I3 — Execution Topology Map** | CLI bus events + Three.js (existing dep) | Medium-High | All data exists; this is the visualization layer |

**I5 and I7 should ship first** — they require no new data collection, deliver immediate visible value, and prove the intelligence layer concept before the heavier phases.

---

## Database Schema Summary

| Migration | Table(s) | Phase |
|---|---|---|
| 0228 | `dna_sequences`, `dna_model_outcomes` | I1 — Execution DNA |
| 0229 | `shadow_runs` | I2 — Shadow Swarm |
| 0230 | `alignment_mirror` | I4 — Alignment Mirror |
| 0231 | `working_threads` | I6 — Temporal Context Windows |
| 0232 | `execution_debt` | I7 — Execution Debt Tracker |

Phases I3, I5, I8, I9 require no new migrations — they read from existing tables or use in-memory state.

---

## Governance Alignment Summary

| Phase | Local-first | No external training | Gov gate unchanged | User can reset |
|---|---|---|---|---|
| I1 Execution DNA | ✓ | ✓ | ✓ | ✓ |
| I2 Shadow Swarm | ✓ | ✓ | ✓ (same gates) | ✓ |
| I3 Topology Map | ✓ | ✓ | ✓ (read-only) | n/a |
| I4 Alignment Mirror | ✓ | ✓ | ✓ (style only) | ✓ |
| I5 Work Ledger | ✓ | ✓ | ✓ | n/a |
| I6 Temporal Context | ✓ | ✓ | ✓ | ✓ |
| I7 Execution Debt | ✓ | ✓ | ✓ (advisory) | ✓ |
| I8 Signed Contracts | ✓ | ✓ | ✓ (local verify) | ✓ |
| I9 Cognitive Load | ✓ | ✓ | ✓ (never blocks) | ✓ |

No phase here sends your data anywhere, modifies the governance gates, or requires an internet connection. Every phase can be disabled or reset by the user at any time.

---

*Intelligence Roadmap v1.0 — More AI by Trier OS — 2026-05-20*  
*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*
