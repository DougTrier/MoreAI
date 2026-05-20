# Optimization Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** Planning  

> Three separate questions — smarter, faster, optimized — with a different answer for each.
> **Smarter** means the system makes better decisions on your behalf.  
> **Faster** means less time between intent and result.  
> **Optimized** means more output per token, per dollar, per watt.
>
> Every item here is local-first, governance-aligned, and builds on infrastructure already in the codebase.

---

## Table of Contents

0. [Pre-Build Audit Rule](#pre-build-audit-rule--read-before-you-write-a-single-line)

**Make It Smarter**
1. [O1 — Intent Decomposer + Parallel Router](#o1--intent-decomposer--parallel-router)
2. [O2 — Failure Pattern Memory](#o2--failure-pattern-memory)
3. [O3 — Semantic Context Distillation](#o3--semantic-context-distillation)
4. [O4 — Dynamic Skill Specialization](#o4--dynamic-skill-specialization)
5. [O5 — Adaptive Replanning](#o5--adaptive-replanning)

**Make It Faster**
6. [O6 — Speculative Execution Pipeline](#o6--speculative-execution-pipeline)
7. [O7 — Prompt Cache Maximizer](#o7--prompt-cache-maximizer)
8. [O8 — Streaming Merge Pipeline](#o8--streaming-merge-pipeline)
9. [O9 — Local Model Hot Cache](#o9--local-model-hot-cache)
10. [O10 — Sub-Query Deduplication](#o10--sub-query-deduplication)

**Make It More Optimized**
11. [O11 — Token Efficiency Analyzer](#o11--token-efficiency-analyzer)
12. [O12 — Adaptive Quantization Advisor](#o12--adaptive-quantization-advisor)
13. [O13 — Context Window Budget Manager](#o13--context-window-budget-manager)
14. [O14 — Prompt Template Learning](#o14--prompt-template-learning)
15. [O15 — Inference Result Micro-Cache](#o15--inference-result-micro-cache)

[Build Order](#build-order) · [Database Schema](#database-schema)

---

## Pre-Build Audit Rule — Read Before You Write a Single Line

> **This rule applies to every phase in this roadmap without exception.**

This codebase is 192,000+ lines across 265+ Rust files, 175+ TypeScript files, 210+ migrations, and 1,100+ registered Tauri commands. The building blocks for almost every optimization phase here already exist somewhere in that codebase. Before writing any new code, audit what already exists — because reimplementing something that already works introduces duplicate logic, divergent behavior, and maintenance debt. The goal is to build **on top of** existing infrastructure, not **beside it**.

### What to check before starting any phase

| What you need | Where to look first |
|---|---|
| A new Tauri command | Grep `src-tauri/src/commands/` for similar commands. Check `mod.rs` for what's already registered. 1,100+ commands exist — the pattern you need is likely already there. |
| A new SQLite table | Read `src-tauri/migrations/` — 222 migrations already exist. Check if the data you need is already captured in an existing table before adding a new one. |
| A new React component | Check `src/components/` — 145+ components. The UI pattern you need (streaming output, approval dialog, settings toggle, toolbar, workspace panel) almost certainly already exists. |
| Prompt assembly / API calls | Read the existing provider command handlers in `src-tauri/src/commands/`. The request builder, token tracking, and streaming pipeline are already built — O7 (Prompt Cache Maximizer) extends this, not replaces it. |
| Swarm / multi-model execution | Read `src-tauri/src/commands/engine.rs` and `swarm.rs`. Session management, streaming, and result merging already exist. O1, O2, O8, O10 all extend this engine. |
| Model scoring / outcome data | Read `model_scores.db` schema and `src-tauri/src/commands/scores.rs`. The run-log infrastructure for O11, O12, O14 is already collecting data. |
| Provenance / audit logging | Read `provenance.db` and `src-tauri/src/commands/provenance.rs`. Accept/reject signals for O2, O4, O14 are already recorded here. |
| Ollama / local model management | Read the existing Ollama command handlers before building O9 (Hot Cache). The model-list and pull commands already exist. |
| Qwen 1.5B / local inference | Check the existing local server infrastructure before wiring up O3 (Semantic Distillation). The server pattern (FastAPI + `get_python()`) is already established. |
| Skill catalog | Read `src-tauri/migrations/0220_agent_skills.sql` and the skills command handler. O4 (Dynamic Skill Specialization) extends the existing 73-skill catalog. |
| i18n strings | All 11 locale files must be updated together. Validate JSON after every write (see CLAUDE.md). |

### The audit process for each phase

1. **Read the phase spec** — understand what it needs to do.
2. **Grep for related terms** in `src-tauri/src/` and `src/` before writing anything.
3. **Read the relevant existing files** in full — not just the function signatures.
4. **Identify reuse points** — what existing commands, tables, components, or state can this phase call or extend rather than replace?
5. **Write only the delta** — the new logic that genuinely does not exist yet.
6. **Register new commands** in `lib.rs` immediately — never leave a command unregistered.
7. **Add the migration** as a new numbered `.sql` file — never edit an existing migration.

### Why this matters especially for optimization work

Optimization phases are the most likely place to accidentally re-implement something. O7 (Prompt Cache) touches the same code path as every existing API call. O10 (Sub-Query Deduplication) needs to hook into the same I/O layer that all swarm agents already use. O13 (Context Budget Manager) extends the same context assembly pipeline that already exists. In every case, the right move is to read the existing code first, find the seam where the optimization fits, and insert exactly there — not to rewrite the surrounding system.

The 30 minutes spent reading before writing will always save more than 30 minutes of rework.

---

# MAKE IT SMARTER

---

## O1 — Intent Decomposer + Parallel Router

> Complex requests are automatically broken into optimal parallel sub-tasks, each routed to the model best suited for that specific piece.

### The problem today

The current swarm runs multiple models on the **same prompt**. That is useful for consensus and diversity — but it is not the same as decomposition. When the prompt is complex ("review my PR"), every model tries to do everything, and the synthesis is a merge of overlapping outputs.

### What this does differently

The Intent Decomposer splits the request into **non-overlapping sub-tasks** before any model sees it, then routes each sub-task to the model that historically performs best for it.

```
User: "Review my PR #142"
                │
                ▼
    ┌─── Intent Decomposer ───┐
    │                         │
    │  Identifies sub-tasks:  │
    │  1. Security scan        │  → routes to: security-specialist model
    │  2. Logic correctness    │  → routes to: reasoning model (Sonnet/Gemini)
    │  3. Test coverage gap    │  → routes to: test-aware model
    │  4. Documentation check  │  → routes to: fast cheap model (Haiku)
    │  5. Dependency risk      │  → routes to: knowledge model
    └─────────────────────────┘
                │
        All 5 run in parallel
                │
                ▼
    ┌─── Result Merger ───────┐
    │  Structured synthesis   │
    │  Conflicts surfaced     │
    │  Confidence per section │
    └─────────────────────────┘
```

### Why this is faster AND smarter simultaneously

- Sub-tasks run in parallel → total time ≈ slowest sub-task, not sum of all
- Each sub-task is smaller → fewer tokens, lower cost per sub-task
- Each model gets only the context relevant to its sub-task
- The synthesis model receives structured inputs, not competing free-form outputs

### Decomposition catalog

The system ships with a decomposition catalog for common intent types. Each entry defines:

```json
{
  "intent": "code_review",
  "subtasks": [
    { "id": "security",     "prompt_template": "...", "preferred_skill": "code-security" },
    { "id": "logic",        "prompt_template": "...", "preferred_skill": "code-review" },
    { "id": "tests",        "prompt_template": "...", "preferred_skill": "test-analysis" },
    { "id": "docs",         "prompt_template": "...", "preferred_skill": "documentation" }
  ],
  "merger": "structured-synthesis",
  "fallback": "single-model-full"
}
```

The catalog is stored in `more_ai.db` and **editable by the user** — if you want to add a sub-task ("always include performance impact") or remove one, you edit the catalog entry.

### Builds on

Existing swarm engine (`execute_prompt`) · DNA model selection (I1) · Skill catalog (migration 0220)

---

## O2 — Failure Pattern Memory

> The system learns why outputs fail and proactively restructures requests before they fail again.

### The problem today

When an agent output is rejected, the system logs it and moves on. The same failure can happen again tomorrow with no memory of yesterday's lesson.

### What this does

Every rejected output is analyzed for **failure type**:

| Failure type | Signal | Example |
|---|---|---|
| Wrong format | Output edited to restructure | Returned prose, user wanted bullet list |
| Wrong depth | Output re-run with different instructions | Too verbose / too terse |
| Missing context | Output re-run after adding context | Model didn't know about the constraint |
| Wrong model choice | User switched models | This model type consistently fails this task |
| Ambiguous prompt | User rephrased before re-run | Original request had multiple valid interpretations |

These patterns accumulate in `failure_patterns` table. Before every future agent launch, the system checks for matching patterns and **pre-applies the correction** — restructuring the prompt, adjusting depth instructions, pre-loading the missing context, or swapping the model before the first attempt.

### What the user sees

Nothing, most of the time. First-attempt acceptance rate climbs over time. In the Alignment Mirror panel: "Proactive corrections applied: 7 this week — 5 prevented likely failures."

### Builds on

`provenance.db` (accept/reject signals already tracked) · Alignment Mirror (I4) · DNA model selection (I1)

### Migration

**Migration 0233 — `failure_patterns`:**
```sql
CREATE TABLE failure_patterns (
    id              TEXT PRIMARY KEY,
    pattern_hash    TEXT NOT NULL,        -- hash of (intent_type + context_fingerprint)
    failure_type    TEXT NOT NULL,        -- format|depth|context|model|ambiguity
    correction      TEXT NOT NULL,        -- JSON: what to do differently
    confidence      REAL NOT NULL DEFAULT 0.5,
    hit_count       INTEGER NOT NULL DEFAULT 1,
    last_seen       TEXT NOT NULL DEFAULT (datetime('now')),
    dismissed       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_fp_hash ON failure_patterns(pattern_hash, dismissed);
```

---

## O3 — Semantic Context Distillation

> Before sending context to a model, compress it semantically — not truncation, actual distillation of decision-relevant meaning.

### The problem today

Context sent to models is often raw: full file contents, complete conversation history, verbose documentation. Most of it is noise for the specific sub-task at hand. More tokens = higher cost, higher latency, diluted attention.

### What this does

A lightweight local model (Qwen 2.5-1.5B — already in the stack for metadata tasks) acts as a **context distiller**. Before a task launches, it reads the full context and produces a semantic summary that:

- Preserves all decision-relevant facts
- Removes boilerplate, comments, repetition
- Highlights the parts most relevant to the specific intent
- Adds structure (headings, bullet points) to help the main model navigate it quickly

**Example:**

```
Original context: 2,800 tokens
  (full auth.rs file + last 3 agent conversations + project README)

Distilled context: 640 tokens
  "Relevant to this security review:
   - Key rotation at line 142 uses AES-256-GCM (correct)
   - Session token stored in plaintext app_config (RISK — line 89)
   - argon2 hash migration incomplete — new records use v2, old records v1
   - Last 3 agent runs: fixed key expiry, refactored rotation, added test"
```

The main model receives the distilled version. Qwen 1.5B runs in ~80ms on CPU — cheaper than the latency saved by sending fewer tokens to the main model.

### When distillation is applied

| Context size | Behavior |
|---|---|
| < 1,000 tokens | No distillation — pass through as-is |
| 1,000–4,000 tokens | Optional distillation (enabled by intent type) |
| > 4,000 tokens | Always distilled unless user disables |
| > model context limit | Must distill — hard requirement |

### Governance alignment

- Distillation model (Qwen 1.5B) runs locally — context never leaves the device
- User can inspect the distilled context before the main model sees it (Settings → Intelligence → Show Distillation)
- Distillation is disabled for literal tasks ("translate this exactly", "format this exactly") — only applied to analytical tasks

### Builds on

Qwen 2.5-1.5B local server (already in stack) · Context Window Budget Manager (O13)

---

## O4 — Dynamic Skill Specialization

> An agent that handles the same domain 50+ times becomes genuinely better at your specific codebase — not by retraining, but by accumulated context.

### What this does

When an agent handles the same task type (code review, translation, architecture analysis) enough times in the same project context, the system builds a **specialization profile** for that agent-in-this-project combination:

```
Agent: code-review
Project: More AI by Trier OS
Specialization profile (built from 127 code review runs):

  Codebase patterns to always check:
  - All Rust commands must handle SqlitePool errors explicitly (not .unwrap())
  - Keys never returned to frontend — check for any command that returns key material
  - Migrations are immutable — flag any edit to .sql files
  - All i18n keys must exist in all 11 locale files

  Style preferences observed:
  - Prefer explicit error types over Box<dyn Error>
  - Comments only for non-obvious logic
  - No trailing semicolons on last match arm

  Common failure patterns to pre-check:
  - Missing governance_hash validation on CLI commands
  - OnceLock pools not initialized before first use
```

This profile is prepended to every future code review in this project. The agent doesn't need to rediscover these patterns — it already knows them.

### How specialization accumulates

Every accepted output contributes patterns. Every correction adds a "check for this" rule. The profile is human-readable and editable — the user can add their own rules, remove wrong ones, or reset it entirely.

### Builds on

Alignment Mirror (I4) · `provenance.db` · Failure Pattern Memory (O2) · Project memory system (`memory.db`)

---

## O5 — Adaptive Replanning

> If step N of a multi-step task fails, the system replans steps N+1 onward with the new information — instead of aborting the whole task.

### The problem today

Multi-step agent tasks (Playbooks, Orchestra Mode, multi-skill pipelines) fail atomically: if step 3 fails, the whole run stops. The user restarts from the beginning.

### What this does

When a step fails, the **Adaptive Planner** receives the failure reason plus the completed steps and generates a **revised plan for the remaining steps**. The completed work is preserved. Only the path forward changes.

```
Original plan (5 steps):
  ✓  1. Read codebase structure
  ✓  2. Identify test coverage gaps  
  ✗  3. Run existing tests (FAILED: test runner not found)
  ?  4. Generate new tests
  ?  5. Validate and commit

Adaptive replan (after step 3 failure):
  ✓  1. Read codebase structure  [kept]
  ✓  2. Identify test coverage gaps  [kept]
  →  3a. Determine correct test runner from package.json  [new]
  →  3b. Run tests with correct runner  [replanned]
  →  4. Generate new tests  [kept, context updated]
  →  5. Validate and commit  [kept]
```

The user sees the replanning happen in real time. They can approve the new plan or abort. The replanning uses a fast reasoning model (Haiku/Flash) — it is not expensive.

### Governance alignment

- Replanning is subject to the same approval gates as the original plan
- If a replan would require permissions not in the original Execution Contract, it is blocked and the user is asked to approve the expanded scope
- Replan history is stored and linked to the original trace — full audit trail

### Builds on

Playbooks system · Execution Contracts (I8) · CLI governance pipeline

---

# MAKE IT FASTER

---

## O6 — Speculative Execution Pipeline

> Start executing likely next steps before the user confirms them. If the prediction is right, the result is instant.

### What this does

Based on Execution DNA patterns (I1), the system identifies actions with high prediction confidence (> 85%) and begins executing them **speculatively in the background** while the user is still reviewing the current result.

```
User: just accepted a code review output
DNA predicts with 91% confidence: user will next ask to "apply the suggested fixes"

Speculative executor: already running "apply fixes" in background
                      using shadow execution (I2) infrastructure

User: clicks "Apply Fixes"
Result: instant — already done
```

If the prediction is wrong, the speculative result is silently discarded. No side effects, no cost to the user beyond the API call.

### Safety constraints

Speculative execution is strictly limited to:
- **ReadOnly and Interactive tier actions only** — speculative execution never writes, pushes, or executes shell commands
- Actions where the user has Auto-approval mode enabled for that skill
- Actions with prediction confidence > the user-configured threshold (default 85%)

Transactional and Destructive actions are **never** speculatively executed. The user must explicitly initiate them.

### Builds on

Execution DNA (I1) · Shadow Swarm (I2) · Skill permission tiers

---

## O7 — Prompt Cache Maximizer

> Structure every prompt to maximize provider-side cache hit rates. Users never think about it. They just get lower latency and lower cost automatically.

### The problem today

Anthropic (and other providers) support prompt caching — if the same prefix appears in a request, they return it from cache at ~90% lower cost and ~5× lower latency. But this only works if prompts are structured with stable content first and variable content last.

Most AI tools send prompts in whatever order is convenient. Cache hit rates are near zero.

### What this does

The **Prompt Cache Maximizer** restructures every outbound prompt into cache-optimal order:

```
Cache-optimal prompt structure (stable → variable):

  Layer 1 (most stable, longest TTL):
    System prompt + governance rules + user preferences (Alignment Mirror packet)

  Layer 2 (stable within a session):
    Project context + codebase fingerprint + working thread (I6)

  Layer 3 (stable for this task):
    Relevant files + prior conversation context (distilled by O3)

  Layer 4 (unique to this request — never cached):
    User's current message + task-specific instructions
```

The maximizer is a **compile step** in the prompt assembly pipeline — it takes the logical components and reorders them for optimal cache utilization. The model sees the same content; the order is optimized for the provider's cache.

### Impact

| Metric | Without cache maximizer | With cache maximizer |
|---|---|---|
| Cache hit rate | ~5–15% (accidental) | 70–90% (engineered) |
| Cost on cached layers | 100% | 10% (Anthropic cache pricing) |
| Latency on cached layers | 100% | ~20% |
| Monthly saving (typical usage) | — | $15–40 depending on volume |

### Per-provider implementation

| Provider | Cache mechanism | Implementation |
|---|---|---|
| Anthropic | `cache_control: {type: "ephemeral"}` on content blocks | Add cache_control to stable layers in request builder |
| OpenAI | Automatic prefix caching (no flag needed) | Stable prefix ordering alone is sufficient |
| Ollama / local | No network cache — but KV cache reuse within session | Stable prefix ordering improves KV cache reuse |

### Builds on

Existing API request builder (each provider's command handler) · Semantic Context Distillation (O3) · Temporal Context Windows (I6)

---

## O8 — Streaming Merge Pipeline

> Show the synthesis building in real time as swarm results arrive. The user sees progress, not a blank screen followed by a completed result.

### The problem today

The swarm today waits for all models to finish, then synthesizes, then displays. For a 4-model swarm with synthesis, the user sees nothing for 15–30 seconds, then gets the full result.

### What this does

As each model in a swarm streams its output, the **Streaming Merge Pipeline** begins constructing the synthesis in real time:

```
Timeline:

  0s    Swarm launched — 4 models start
  3s    Model 1 (Haiku) finishes streaming  → partial synthesis shown
  7s    Model 2 (Sonnet) finishes streaming → synthesis updated, conflicts highlighted
  11s   Model 3 (Gemini) finishes streaming → synthesis refined
  15s   Model 4 (Opus) finishes streaming   → final synthesis
  16s   Synthesis complete (was 30s before)

User experience: sees content building from second 3 onward, not waiting until second 30.
```

The synthesis itself is incremental — each new model result is merged into the existing partial synthesis rather than re-synthesizing everything from scratch.

### Confidence indicators

While synthesis is in progress, each section shows a confidence indicator:
- **One model agrees**: low confidence — shown in muted color
- **Two models agree**: medium confidence
- **Three+ models agree**: high confidence — shown fully
- **Models conflict**: flagged with a "models disagree on this point" indicator

### Builds on

Existing swarm streaming infrastructure (`stream:chunk:` events) · React streaming components

---

## O9 — Local Model Hot Cache

> Keep the models you're about to need already loaded in memory. Cold start time goes from 8–15 seconds to zero.

### The problem today

Ollama models load on demand. A Qwen 14B cold load takes 8–15 seconds on most hardware. If the DNA layer predicts you're about to need a model and it's not loaded, you wait.

### What this does

The **Hot Cache Manager** runs as a background Tokio task. It reads the DNA prediction stream (I1) and, when a model is predicted with > 70% confidence within the next 15 minutes, asks Ollama to pre-load it.

```
DNA: "Based on patterns, user will likely run a swarm involving llama3.2 in the next 12 minutes"
Hot Cache: POST /api/pull { model: "llama3.2", keep_alive: "15m" }
Ollama: loads model into VRAM/RAM now, holds it for 15 minutes

User starts swarm: instant — model already loaded
```

### VRAM-aware pre-loading

The Hot Cache Manager checks available VRAM before pre-loading. It uses the existing `sysinfo` crate (already a dependency) to query GPU memory:

- If VRAM headroom > model size: pre-load
- If VRAM headroom < model size but RAM available: pre-load to RAM (slower than VRAM but faster than cold disk)
- If insufficient: skip pre-load, log prediction for DNA feedback

### Eviction policy

Models are evicted from hot cache in order:
1. Models with lowest prediction confidence
2. Models not used in the last 30 minutes
3. Models not predicted by DNA for the next 15 minutes

### Builds on

Execution DNA (I1) · Existing Ollama integration · `sysinfo` crate (existing dep)

---

## O10 — Sub-Query Deduplication

> When multiple agents in a swarm would make the same request, make it once and share the result.

### The problem today

In a 4-model swarm doing code review, all 4 models read the same files, fetch the same URLs, query the same knowledge base entries. This happens 4 times. The cost and latency is 4× what it needs to be.

### What this does

A **Sub-Query Cache** intercepts all I/O operations initiated by swarm agents — file reads, knowledge base queries, browser fetches, tool calls — and deduplicates them within a trace:

```
Trace: swarm run xyz

Model 1: read auth.rs         → cache miss → read file → cached as (trace_xyz, "read:auth.rs")
Model 2: read auth.rs         → cache hit  → instant return from cache
Model 3: read auth.rs         → cache hit  → instant return from cache
Model 4: read auth.rs         → cache hit  → instant return from cache

Model 1: rag_query "argon2"   → cache miss → query KB → cached
Model 2: rag_query "argon2"   → cache hit  → instant
```

The cache is **scoped to a single trace** — it never leaks data between runs. When the trace completes, the cache is cleared.

### Impact

For a 4-model swarm with shared context:
- File I/O: 4 reads → 1 read + 3 cache hits (3× speedup on I/O)
- KB queries: 4 queries → 1 query + 3 hits (significant for large knowledge bases)
- Tool calls (web fetch, etc.): deduplication eliminates redundant external calls

### Builds on

Existing swarm engine · File read commands · RAG query pipeline

---

# MAKE IT MORE OPTIMIZED

---

## O11 — Token Efficiency Analyzer

> Find and eliminate waste in your historical prompts. Show the real cost of verbosity.

### What this does

Analyzes all historical prompts in `model_scores.db` to identify systematic inefficiency:

- Context that is always present but never referenced in accepted outputs (not needed)
- Prompt preambles that repeat what the system prompt already says
- Overly verbose instructions where shorter formulations produce the same outcome
- Context blocks that are included but consistently ignored by the model

### What the user sees

Settings → Intelligence → Token Efficiency:

```
Token Efficiency Analysis — Last 30 days

  Average prompt size:     2,847 tokens
  Estimated optimal size:  1,340 tokens  (-53%)
  Estimated monthly saving: $22.40 at current usage

  Top inefficiencies found:
  ┌──────────────────────────────────────────────────────────┐
  │ 1. System prompt duplicated in 84% of prompts (+340 tok) │
  │    → System prompt already injected; remove from user msg │
  │                                          [ Apply Fix ]    │
  │                                                           │
  │ 2. Full README included for non-project tasks (+280 tok) │
  │    → Only include README for architecture-level tasks     │
  │                                          [ Apply Fix ]    │
  │                                                           │
  │ 3. 47 prompts include "Please" phrasing (+12 tok avg)     │
  │    → Models don't respond better to politeness            │
  │                                          [ Apply Fix ]    │
  └──────────────────────────────────────────────────────────┘
```

"Apply Fix" writes a context assembly rule that is applied going forward. The user always reviews before applying.

### Governance alignment

- Analysis reads from local `model_scores.db` only
- No prompt content sent anywhere — only token counts and pattern statistics analyzed
- "Apply Fix" rules are stored locally and visible in Settings — user can remove any rule at any time

---

## O12 — Adaptive Quantization Advisor

> The right quantization level for each task type on your specific hardware. Not a one-size-fits-all recommendation — a personalized model configuration.

### The problem today

Most users run models at whatever quantization they downloaded. Q4_K_M is common but not always optimal — sometimes Q5 produces meaningfully better results; sometimes Q3 is indistinguishable and frees 4GB of VRAM.

### What this does

Cross-references:
- Your acceptance rates per model per task type (from `model_scores.db`)
- Your hardware profile (VRAM, RAM, CPU from `sysinfo`)
- Available quantization variants for each model in your Ollama catalog

Produces **per-task-type quantization recommendations**:

```
Model: Qwen 14B        Hardware: RTX 3090 (24GB VRAM)

  Task: Translation
    Current: Q4_K_M    Acceptance: 94%
    Available: Q3_K_M  (predicted acceptance: 93%)
    Recommendation: Switch to Q3_K_M for translation
    Why: -1% acceptance rate, -3.2GB VRAM, -28% inference time
    [ Apply for Translation ]

  Task: Code Review  
    Current: Q4_K_M    Acceptance: 78%
    Available: Q5_K_M  (predicted acceptance: 84%)
    Recommendation: Switch to Q5_K_M for code review
    Why: +6% acceptance rate, +2.1GB VRAM, +15% inference time
    [ Apply for Code Review ]

  VRAM budget after changes: 4.2GB freed for concurrent model loading
```

### Builds on

Execution DNA model outcomes (I1) · `sysinfo` (existing dep) · Ollama model catalog

---

## O13 — Context Window Budget Manager

> Actively manage context spend across long tasks so you never hit the limit and never waste tokens on irrelevant content.

### The problem today

Context windows are managed passively — fill until full, then truncate from the oldest end. This loses recent history that may be critical and keeps old history that is irrelevant.

### What this does

The **Budget Manager** treats the context window as a resource with an explicit budget, managed by priority:

```
Context window: 128,000 tokens available

  Allocation:
  ├── System prompt + governance:    2,400 tok  (fixed — never evicted)
  ├── Alignment Mirror packet:         640 tok  (fixed — never evicted)
  ├── Current task instructions:     1,200 tok  (fixed — never evicted)
  ├── Active working thread (I6):    3,800 tok  (high priority)
  ├── Relevant files (distilled):   12,000 tok  (managed — distill on pressure)
  ├── Prior conversation (distilled): 8,400 tok  (managed — summarize on pressure)
  ├── Speculative context (DNA):     2,600 tok  (low priority — first to evict)
  └── Available headroom:           97,000 tok  (for model response)

  Budget pressure events:
  - At 70% full: distill prior conversation (O3)
  - At 85% full: evict speculative context
  - At 95% full: distill relevant files, keep only highest-relevance sections
  - Never: evict system prompt, governance, current task instructions
```

The user sees a context budget indicator in the workspace status bar. Hovering shows the breakdown. No manual management needed — the system handles all pressure events automatically.

### Builds on

Semantic Context Distillation (O3) · Temporal Context Windows (I6) · Execution DNA (I1)

---

## O14 — Prompt Template Learning

> Identify which prompt formulations consistently produce accepted outputs for each model and task type, then auto-apply them.

### What this does

Analyzes accepted vs rejected outputs to identify **which prompt patterns are predictive of success** for each model+task combination:

```
Finding: For code review tasks with Claude Sonnet 4.x

  Prompts that include:
    "Focus on security implications" → 89% acceptance
    "Consider error handling paths"  → 84% acceptance
    "Check for resource leaks"       → 81% acceptance

  Prompts that don't include any of the above → 71% acceptance

  Auto-apply rule created:
    Code review + Claude Sonnet → prepend security/error/resource preamble
    Expected acceptance improvement: +13–18%
```

### What the user sees

Settings → Intelligence → Learned Templates shows all auto-apply rules. Each rule shows the acceptance rate delta, how many runs it is based on, and a toggle to enable/disable it. Rules are human-readable and editable.

### Important constraint

Template learning applies to **prompt formulation** only — never to governance, permissions, or approval gates. It makes the model more likely to produce a good result on the first attempt; it does not change what the model is allowed to do.

### Builds on

`provenance.db` (accept/reject signals) · `model_scores.db` (per-model outcome data) · Failure Pattern Memory (O2)

---

## O15 — Inference Result Micro-Cache

> Cache the results of common, deterministic sub-tasks. Don't make the same API call twice for the same content.

### What this does

Caches LLM responses for sub-tasks that are:
1. **Deterministic** — same input reliably produces equivalent output (file summarization, documentation extraction, translation of stable strings, schema analysis)
2. **Content-addressed** — cache key is a hash of the exact input content
3. **Bounded freshness** — cache entry is invalidated when the source content changes (file modification timestamp, URL content hash)

```
Task: "Summarize auth.rs for context injection"
  First call:  LLM called, response cached with key hash(auth.rs contents)
  Next 50 calls: instant cache hit — no API call, no cost, no latency
  auth.rs modified: cache entry invalidated, next call refreshes

Task: "Translate UI string 'Save changes' to Japanese"  
  First call:  LLM called, cached with key hash("Save changes" + "ja")
  All future calls: instant cache hit until the source string changes
```

### Cache scope and size

- **In-process cache** for within-session deduplication (Sub-Query Deduplication, O10)
- **Persistent micro-cache** in SQLite for cross-session reuse (this feature)
- Default cache size: 500MB (configurable)
- Eviction: LRU + freshness expiry

### What is never cached

- Outputs that include the current date/time
- Outputs for user-facing messages (only sub-task outputs)
- Any output where temperature > 0 was specifically requested for diversity
- Any output from a task type the user has marked as "always fresh"

### Migration

**Migration 0234 — `inference_micro_cache`:**
```sql
CREATE TABLE inference_micro_cache (
    id              TEXT PRIMARY KEY,
    input_hash      TEXT NOT NULL UNIQUE,   -- hash of (model + prompt + stable context)
    model_id        TEXT NOT NULL,
    task_type       TEXT NOT NULL,
    result          TEXT NOT NULL,
    source_hash     TEXT NOT NULL DEFAULT '', -- hash of source content (for invalidation)
    hit_count       INTEGER NOT NULL DEFAULT 0,
    size_bytes      INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    last_hit        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_imc_hash   ON inference_micro_cache(input_hash);
CREATE INDEX IF NOT EXISTS idx_imc_source ON inference_micro_cache(source_hash);
CREATE INDEX IF NOT EXISTS idx_imc_lru    ON inference_micro_cache(last_hit ASC);
```

---

## Build Order

Start with items that deliver value immediately without depending on other phases.

| Phase | Category | Depends on | Effort | Immediate impact |
|---|---|---|---|---|
| **O7** | Faster | Existing request builder | Low | Lower cost + latency on day one |
| **O10** | Faster | Existing swarm engine | Low | Eliminates redundant I/O immediately |
| **O15** | Optimized | SQLite only | Low-Med | Eliminates redundant API calls |
| **O11** | Optimized | `model_scores.db` (existing) | Low | Surfaces waste, user applies fixes |
| **O2** | Smarter | `provenance.db` (existing) | Med | Reduces first-attempt failures |
| **O14** | Optimized | `provenance.db` + `model_scores.db` | Med | Improves first-attempt acceptance |
| **O8** | Faster | Existing swarm streaming | Med | Users see results 2–3× sooner |
| **O13** | Optimized | O3 (distillation) | Med | Never hits context limit again |
| **O3** | Smarter | Qwen 1.5B (existing) | Med | Cuts token count 40–60% on large context |
| **O9** | Faster | Ollama + DNA (I1) | Med | Eliminates model cold-start latency |
| **O12** | Optimized | DNA outcomes (I1) | Med | Right quant per task = free speed |
| **O4** | Smarter | I4 (Alignment Mirror) | Med-High | Agents know your codebase natively |
| **O1** | Smarter | Existing swarm + O3 | High | Qualitative leap in complex task output |
| **O5** | Smarter | Playbooks system | High | Multi-step tasks recover instead of abort |
| **O6** | Faster | DNA (I1) + Shadow (I2) | High | Instant results for predicted next actions |

**Ship O7 first** — it is the highest ROI for the lowest effort in the entire roadmap. Prompt cache optimization requires no new UI, no new data collection, and no user-facing change. It just saves money and reduces latency from day one.

---

## Database Schema Summary

| Migration | Table | Phase |
|---|---|---|
| 0233 | `failure_patterns` | O2 — Failure Pattern Memory |
| 0234 | `inference_micro_cache` | O15 — Inference Result Micro-Cache |

All other phases in this roadmap use existing tables or in-memory state.

---

## Governance Alignment Summary

All 15 phases are local-first with no external data transmission for any intelligence feature.

| Phase | What it touches externally | Guard |
|---|---|---|
| O6 Speculative Execution | API calls for predicted actions | ReadOnly/Interactive only; user-configurable confidence threshold |
| O7 Prompt Cache | Provider-side cache (Anthropic/OpenAI) | Standard API call — provider already receives prompts |
| O9 Hot Cache | Ollama local API | Local only — no external network |
| O12 Quantization Advisor | Ollama model pull (if switching quant) | User must confirm before any model pull |
| All others | No external calls | Local SQLite + in-process only |

---

*Optimization Roadmap v1.0 — More AI by Trier OS — 2026-05-20*  
*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*
