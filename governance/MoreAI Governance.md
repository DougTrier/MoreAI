# More AI by Trier OS — Governance Guide

This file is the primary reference for AI-assisted development on More AI by Trier OS.
Read this before writing any code. It overrides general defaults.

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

---

## What More AI by Trier OS Is

More AI by Trier OS is a local-first AI orchestration IDE. One prompt streams to all selected
AI models simultaneously — streaming, side by side, independently. Chat Mode and IDE Mode share
one backend engine. The Model Registry is the single source of truth for every connected endpoint.

It is a desktop application. It is not a web app. It is not SaaS. It does not require a cloud
backend to function. Local LLMs work with no internet connection.

**Core Product Promise: One download. One install. Everything works. No internet required.**
Cloud APIs (OpenAI, Anthropic, etc.) are optional add-ons for users who want them — not requirements.
A user with zero internet access must get the full More AI experience.

---

## Stack (Non-Negotiable)

| Layer | Technology |
|---|---|
| Desktop shell | Tauri v2 |
| Frontend | React + TypeScript |
| Styling | Custom CSS — no Tailwind unless explicitly approved |
| Backend | Rust + Tokio async runtime |
| Streaming | Tauri event system (emit/listen) — NEVER HTTP polling |
| Storage | SQLite via sqlx |
| AI protocol | OpenAI-compatible adapter layer |
| Bridge agent | Rust + Axum (standalone binary) |

Do not introduce any new runtime dependencies without discussion.
Do not use Electron. Do not use Node.js as the backend. The backend is Rust.

---

## Architecture Invariants (Hard Rules)

These rules are non-negotiable. Violating them produces a FAIL on the compliance check.

**AI-1: No provider logic in React.**
All AI provider calls, API key handling, endpoint routing, and stream management live in Rust.
React receives only Tauri events and renders them. React never knows what provider a model uses.

**AI-2: No HTTP polling for stream updates.**
All streaming uses Tauri's `emit` / `listen` event system. React listens for events.
Never use `setInterval`, `fetch` loops, or WebSocket polling to retrieve stream chunks.

**AI-3: Model Registry is the sole source of truth.**
No hardcoded endpoint URLs anywhere in the codebase. Every model connection is read from
the `models` SQLite table via the registry at runtime.

**AI-4: One failed model cannot affect any other.**
Each model runs as an independent Tokio task. Error handling is per-task. One timeout,
one connection failure, or one API error must never cancel or delay other active tasks.

**AI-5: Session Log always writes.**
The session row is created before any model tasks are spawned. Responses and errors are
persisted as they arrive. A crash mid-session still produces a recoverable partial record.

**AI-6: API keys never touch React.**
API keys are stored encrypted in SQLite. They are read in the Rust layer only. They are
never serialized into a Tauri event, never passed to a React component, never logged.

**AI-7: No blocking on the slowest model.**
The UI must begin rendering streaming tokens as soon as the first model starts responding.
A model that takes 30 seconds must not freeze or delay the panels of models that respond in 2.

**AI-8: Streaming is mandatory for all model calls.**
Even models that do not support true SSE streaming must emit token chunks progressively.
Do not accumulate a full response and emit it at once. Fake streaming is not acceptable.

**AI-9: Check off each task in TASK_LIST.md before advancing.**
Mark the current task `[x]` complete before starting the next task, sub-task, or phase.
No skipping. No batching. One task done → one box checked → next task begins.

**AI-10: Governance is enforced by the application, not trusted to model memory.**
The application reads the active Governance Folder before and after every task. The Rust backend
must inject this governance context directly into the model request as a `system` or `developer`
message (where the provider protocol supports it). The application must never rely on the model
to self-police or remember to read governance files. When implemented, governance file hashes
must be calculated and stored alongside the session record to guarantee auditability.

**AI-11: Top-level tabs enforce UX separation of concerns.**
- **AI Tab:** Centralized model administration (add, edit, delete, configure APIs).
- **Chat / IDE Sidebars:** Used ONLY for selecting which active models participate in the current prompt.
Do not place full model-management configuration forms inside the Chat or IDE workspaces.

**AI-12: TASK_LIST integrity is mandatory.**
No phase or subtask may be marked complete unless:
- It has been implemented
- It has passed its acceptance criteria
- It has been verified in the running application when applicable
Out-of-order completion (e.g., marking Step 2 complete before Step 1) is a FAIL.

**AI-13: Local-first is non-negotiable. Internet is never required.**
Every feature in More AI must work with zero internet connection. This is not a preference — it is a
hard product invariant. Cloud APIs are opt-in bonuses only.
- All AI models run locally (Ollama, ACE-Step, RVC v2, Chatterbox, audio-separator, etc.)
- Model weights download once on first use, then cache to AppData — never re-fetched per session
- Python servers auto-install deps once, then work fully offline thereafter
- No feature may gate on a live internet connection — if it calls a cloud API, that API must be optional
- Service Health / status indicators show local service state only — not cloud API connectivity
A feature that fails without internet is a compliance violation, not a missing feature.

**AI-14: Governance layers must never recursively invoke themselves.**
Governance mechanisms must operate strictly sequentially or hierarchically. A governance layer cannot trigger another dynamic governance loop that loops back to the first.

**AI-15: Replay systems cannot block primary execution paths.**
All deterministic replay and ablation testing must execute asynchronously in the background. The primary user-facing execution must never be paused waiting for replay validation.

**AI-16: Explainability failure escalates governance, never lowers it.**
If the adaptive governance system cannot generate a human-readable justification for a decision, it must default to the strictest static governance tier.

**AI-17: Confidence scores cannot increase without replay validation.**
Trace confidence scores must naturally decay over time and can only be incremented after a background replay engine mathematically proves stability under perturbation.

**AI-18: Adaptive governance may reduce scrutiny, but never bypass invariant enforcement.**
Even Tier 1 (lowest risk) operations must still pass the formal assertion-based verification gates. Adaptive intensity only reduces expensive operations like replay and causal attribution, never baseline safety checks.

**AI-19: Operator visibility must always exceed system autonomy.**
The operator must always have access to a dashboard explaining why the system made autonomic routing, throttling, or governance decisions.

**AI-20: All optimizer actions must remain reversible.**
If the Autonomous Optimizer rewrites a YAML playbook or prunes an execution branch, it must retain the original CRC-verified checkpoint to allow immediate operator rollback.

**AI-21: Resource governors always outrank swarm schedulers.**
If the `ResourceBudgetManager` detects VRAM or memory pressure exceeding limits, it has absolute authority to pause or kill tasks requested by the DAG Compiler, regardless of swarm priority.

**AI-23: Agents must check DIRECTIVES.md in the project directory before every task and after every completed step.**
If a `DIRECTIVES.md` file exists in the active project root, the agent must:
1. Read the full file at the start of every task and after completing any step.
2. Output an acknowledgement listing each directive found, marking it `[ACKNOWLEDGED]`.
3. Check off (`[x]`) any directive that has been completed in the same file, in-place, before moving to the next task.
4. If the user updates `DIRECTIVES.md` mid-run (while auto mode is active), the agent must detect the change on its next step boundary, re-read the file, and acknowledge the new directives before continuing.
5. A directive marked `[DONE]` or `[x]` by the agent must never be re-executed unless the user explicitly removes the mark.
6. If no `DIRECTIVES.md` exists, the agent must note its absence in the acknowledgement block and continue.

This file is the primary mid-run communication channel between the user and agents operating in autonomous/auto mode. It is not optional — ignoring it is a governance violation.

**AI-22: The application is for everyone — not just developers. Never require the user to touch a terminal.**
More AI is built to bring AI to the masses. The end user must never be asked to open a terminal, PowerShell, Command Prompt, or run any shell command. Every operation the app depends on — starting Ollama, installing Python packages, downloading model weights, running local servers — must happen automatically inside the application with no user action beyond a click.

Rules derived from this principle:
- If a dependency (Ollama, Python, ffmpeg, etc.) is not running, the app starts it automatically.
- If a model is not installed, the app provides a one-click download/install flow from within the UI, not an instruction to open a terminal.
- If an error is unrecoverable without user action, the UI explains what happened in plain English and offers a guided resolution path — never a stack trace, command-line snippet, or raw error code.
- Status messages during background operations (Ollama starting, model downloading, environment initializing) are shown in the UI with a progress indicator, not assumed invisible.
- "Run this command" is never an acceptable user-facing instruction. If a command must run, the app runs it.

This invariant applies to every feature, every phase, and every future sprint. When reviewing code, any code that asks a non-technical user to open a terminal or copy-paste a command is a compliance violation.

---

## Database Pattern

More AI uses SQLite via `sqlx` in the Rust layer. The database file lives in the OS
app data directory, resolved by Tauri at runtime. Never hardcode a database path.

```rust
// Correct — use Tauri's app handle to resolve the data dir
let db_path = app_handle.path().app_data_dir()?.join("more_ai.db");

// Wrong — never hardcode
let db_path = PathBuf::from("C:/Users/Doug/more_ai.db");
```

**Migrations:**
- All schema changes go through numbered migration files in `src-tauri/migrations/`
- Never modify an existing migration file — always create a new numbered one
- Migration files are named `NNN_description.sql` (e.g. `001_create_models.sql`)
- The migration runner executes all pending migrations on app startup

**API keys (SEC-18):**
- Windows: DPAPI user-bound encrypted envelopes in isolated SQLite. Legacy hostname-derived
  AES records are rewrapped at startup. The unreliable OS credential vault path remains bypassed.
- macOS / Linux: OS credential vault primary (Keychain / Secret Service via the `keyring`
  crate); AES-256-GCM SQLite fallback when no vault is available.
- The `api_key_ref` field in the `models` table is a lookup reference only — never the key.
- The key store backend is selected at runtime. No other code should care which backend is active.
- Decrypted key lives in memory only for the duration of the outbound HTTP request, then dropped.

---

## File Header Standard

Every `.rs`, `.tsx`, `.ts`, and `.css` file must begin with the standard header. No exceptions.

### Rust file header

```rust
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! adapter_openai.rs — OpenAI-Compatible Streaming Adapter
//! =========================================================
//! Implements the ModelAdapter trait for all OpenAI-compatible endpoints.
//! Covers: OpenAI, Ollama, LM Studio, vLLM, llama.cpp, and any server
//! that speaks the OpenAI Chat Completions streaming format (SSE).
//!
//! Emits Tauri events per chunk: { session_id, model_id, chunk, status, timestamp }
//! All errors are caught per-task and emitted as error events — never panic.
```

### React / TypeScript file header

```tsx
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ResponsePanel.tsx — Streaming Model Response Panel
 * ===================================================
 * Displays the live streaming response for a single AI model within
 * the side-by-side workspace. Listens for Tauri events keyed to its
 * model_id and renders tokens as they arrive. Shows streaming indicator,
 * completion state, error state, and retry button independently.
 *
 * -- TAURI EVENTS CONSUMED --
 *   stream:chunk:{session_id}:{model_id}   — incoming token chunk
 *   stream:done:{session_id}:{model_id}    — model finished streaming
 *   stream:error:{session_id}:{model_id}   — model error with message
 *
 * -- PROPS --
 *   modelId      — registry model ID
 *   sessionId    — current session ID
 *   displayName  — human-readable model name
 *   onRetry      — callback to retry this model only
 */
```

### CSS file header

```css
/* Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved. */

/*
 * response-panel.css — Response Panel Styles
 * ===========================================
 * Styles for the streaming response panel component.
 * Uses design tokens from design-system.css — no raw color values.
 */
```

---

## Tauri Command Conventions

### Defining a command

```rust
#[tauri::command]
async fn execute_prompt(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    prompt: String,
    model_ids: Vec<String>,
    session_id: String,
) -> Result<(), String> {
    // Implementation
}
```

### Emitting events to React

```rust
// Emit a stream chunk
app.emit(&format!("stream:chunk:{}:{}", session_id, model_id), ChunkPayload {
    session_id: session_id.clone(),
    model_id: model_id.clone(),
    chunk: token.clone(),
    timestamp: chrono::Utc::now().to_rfc3339(),
})?;
```

### Listening in React

```tsx
import { listen } from '@tauri-apps/api/event';

useEffect(() => {
  const unlisten = listen<ChunkPayload>(
    `stream:chunk:${sessionId}:${modelId}`,
    (event) => {
      setTokens(prev => prev + event.payload.chunk);
    }
  );
  return () => { unlisten.then(f => f()); };
}, [sessionId, modelId]);
```

---

## Model Registry Data Model

```rust
pub struct ModelConfig {
    pub id: String,                    // UUID
    pub display_name: String,          // Human-readable name shown in UI
    pub provider_type: ProviderType,   // openai_compatible | anthropic | google | ollama | bridge
    pub endpoint_url: String,          // Base URL of the API endpoint
    pub api_key_ref: String,           // Reference ID into the encrypted key store
    pub model_name: String,            // Model identifier sent to the API (e.g. "gpt-4o")
    pub enabled: bool,                 // Whether this model is active in the current session
    pub supports_streaming: bool,      // Whether to use SSE streaming or fallback
    pub created_at: String,            // ISO 8601 timestamp
    pub updated_at: String,            // ISO 8601 timestamp
}
```

---

## Session Data Model

```rust
pub struct Session {
    pub id: String,                    // UUID
    pub prompt: String,                // The user's original prompt
    pub selected_models: Vec<String>,  // Model IDs active when prompt was submitted
    pub status: SessionStatus,         // running | complete | partial | cancelled
    pub created_at: String,
    pub completed_at: Option<String>,
}

pub struct SessionResponse {
    pub id: String,
    pub session_id: String,
    pub model_id: String,
    pub content: String,               // Full accumulated response
    pub chunks_received: u32,
    pub status: ResponseStatus,        // streaming | complete | error | cancelled
    pub error_message: Option<String>,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub latency_ms: Option<u64>,
}
```

---

## Mandatory Context Refresh Rule (HARD RULE — NOT A PREFERENCE)

Before starting **every task, test, phase, or sub-task**, the AI agent **must**:

1. Re-read `MoreAI Governance.md` in full
2. Output the acknowledgement block below

**This is required even if the file was read earlier in the same session.**

There are no exceptions. A long build session does not exempt any step.
Context drift is a real failure mode — this rule exists to prevent it.

| What triggers a required re-read | Examples |
|---|---|
| Starting a new phase | Beginning Phase 1A after Phase 0 |
| Starting a sub-task within a phase | Moving from 1A shell to 1A CSS |
| Running any test or verification step | Acceptance test, `cargo build`, `npm run build` |
| Resuming after any interruption | After a break, after a failed step, after any user feedback |
| Before any file is created or modified | No file may be touched without a fresh acknowledgement |
| After completing any step in auto mode | Check `DIRECTIVES.md` in the project root for new user instructions before proceeding |

**If the acknowledgement block is absent, the task output is invalid and must not be applied.**

**AI-9: Task check-off is mandatory before advancing.**
You must mark each task `[x]` in `TASK_LIST.md` as complete before starting the next task.
Do not move to the next task, sub-task, or phase until the current item is checked off.
No skipping. No batching check-offs at the end of a phase. One task completes → one box checked → next task begins.

---

## AI Task Gate (MANDATORY)

Before starting any task, output this acknowledgement block in full:

### MoreAI Governance.md Acknowledgement
- `MoreAI Governance.md` re-read this step: YES
- Architecture model understood (Tauri v2 + Rust + React + SQLite)
- Streaming model confirmed (Tauri events only — no polling)
- All AI-1 through AI-23 invariants acknowledged
- No provider logic will be placed in React
- API keys will not touch the React layer (SEC-18: Windows — DPAPI user-bound envelopes in isolated SQLite; macOS/Linux — OS vault with SQLite fallback)
- Model Registry is the sole source of truth
- Local-first confirmed — this feature works with zero internet connection (AI-13)
- AI-22 confirmed — no terminal instructions will be given to end users
- Context Refresh Rule acknowledged — this file was re-read before this task
- DIRECTIVES.md checked in project root — directives acknowledged and checked off (or noted absent)

If this acknowledgement is not present, the task is invalid and must not proceed.

---

Before completing any task, output this compliance check:

### MoreAI Governance.md Compliance Check
- `MoreAI Governance.md` was re-read at task start: PASS / FAIL
- No provider logic in React components (AI-1): PASS / FAIL
- No HTTP polling introduced (AI-2): PASS / FAIL
- No hardcoded model endpoints (AI-3): PASS / FAIL
- No API keys in Tauri events or React state (AI-6): PASS / FAIL
- No blocking on slowest model (AI-7): PASS / FAIL
- Session Log writes regardless of model outcome (AI-5): PASS / FAIL
- File headers present on all new/modified files: PASS / FAIL
- No new migration files modified (new ones only): PASS / FAIL
- Feature works with zero internet connection (AI-13 local-first): PASS / FAIL
- No terminal instructions given to end users (AI-22): PASS / FAIL
- DIRECTIVES.md checked and directives acknowledged/checked off (AI-23): PASS / FAIL

**Overall Status: PASS / FAIL**

---

## Design System

### Color Tokens (Dark Mission-Control Theme)

```css
--color-bg-primary:      #0a0b0f;   /* App background */
--color-bg-surface:      #111318;   /* Cards, panels */
--color-bg-elevated:     #1a1d26;   /* Hover states, active panels */
--color-bg-input:        #15181f;   /* Input fields */
--color-border:          #252936;   /* Panel borders */
--color-border-active:   #3d4263;   /* Active/focused borders */
--color-accent:          #5b6ef5;   /* Primary accent — electric blue-violet */
--color-accent-hover:    #7b8ef8;   /* Accent hover */
--color-accent-glow:     rgba(91, 110, 245, 0.2); /* Glow effects */
--color-success:         #34d399;   /* Completion indicators */
--color-error:           #f87171;   /* Error states */
--color-warning:         #fbbf24;   /* Warning states */
--color-streaming:       #60a5fa;   /* Active streaming indicator */
--color-text-primary:    #e8eaf0;   /* Main text */
--color-text-secondary:  #8b90a8;   /* Muted labels */
--color-text-dim:        #4b5066;   /* Placeholders, disabled */
```

### Typography

```css
--font-sans: 'Inter', 'Outfit', system-ui, sans-serif;
--font-mono: 'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace;
```

### Animation Standards

```css
/* Standard transition for all interactive elements */
transition: all 0.15s ease;

/* Streaming pulse animation */
@keyframes streaming-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
```

---

## What More AI Can Do

The following capabilities are available to AI agents operating inside More AI. Each is backed by a Tauri command callable from the agent tool manifest.

| Capability | Tauri Command(s) | Notes |
|---|---|---|
| **Live Repo Index** | `index_repo`, `query_repo_symbols`, `get_index_status` | Local tree-sitter parse of .rs/.tsx; zero network |
| **Auto Compile/Test Loop** | `run_compile_loop`, `get_compile_loop_status` | Detects changed file type, runs tsc/cargo/playwright |
| **Code Sprint** | `run_code_sprint`, `get_sprint_history` | Orchestrates repo index → patch → compile → invariant scan |
| **File Reservation** | `claim_file_reservation`, `release_file_reservation`, `list_active_reservations` | Prevents multi-agent write conflicts |
| **Patch Gate** | `validate_sprint_plan`, `validate_patch_diff`, `record_patch_attempt` | Enforces diff-only patches; no full-file rewrites |
| **Invariant Scanner** | `scan_file_invariants`, `scan_multiple_files` | Enforces 10 hard rules (AI-1 through AI-13 subset) per file |
| **Loop Detector** | `record_tool_call`, `check_loop_status` | Detects agent repetition loops; emits `loop_detector:loop_detected` |
| **Third-Party Connectors** | `create_connector`, `list_connectors`, `test_connector`, `delete_connector` | HTTPS-only; SSRF-blocked; credentials via key_store |
| **Translation Layer** | `register_logic_id`, `approve_logic_id`, `get_logic_id`, `check_logic_gate`, `run_validation_protocol` | Immutable approved logic IDs; 3-round validation |
| **Dynamic Role Hash** | `get_role_library`, `run_role_hash`, `get_role_manifest` | Pre-flight role assignment for multi-agent sessions |
| **Copilot Arbitration** | `copilot_arbitrate`, `copilot_is_available` | Windows-only UIA adapter; feature-flagged; off by default |
| **Context Bus** | `get_context_bus_messages` | Shared operational memory across all subsystems |
| **Semantic Cache** | *(internal)* | Exact + semantic response caching; 0.92 cosine threshold |
| **Execution Traces** | `get_execution_traces`, `get_pipeline_traces`, `get_swarm_traces` | Full telemetry for every model call and workflow step |
| **Intent Classifier** | `classify_intent` | Returns `ExecutionIntent` with task_type, complexity, shape |
| **Dynamic Router** | `route_request` | Routes to best-fit model by mode (Fast/Quality/Local/etc.) |
| **Knowledge Graph** | `add_node`, `add_edge`, `get_related_nodes` | SQLite adjacency-list graph of all operational entities |
| **Workflow Lessons** | *(auto-generated)* | Post-session reflection records; feeds learned execution |
| **Predictive Prewarmer** | *(async)* | Predicts and preloads models/KB for next session |
| **Risk Predictor** | `assess_pre_execution_risk` | Pre-execution risk badge; Critical level blocks dispatch |
| **Autonomous Optimizer** | *(proposal event)* | Proposes parameter adjustments; requires user approval |
| **AI Colosseum** | `colosseum_*` commands | Arena for Agent vs Agent, Human vs Agent, Human vs Human matches across 7 games (Blackjack, Wordle, Battleship, Monopoly, Chess, Connect Four, Scrabble); Role Badge Certification unlocks role-specific model dropdowns; Phase F Behavior Learning |
| **DugBee Bot** | `bee_get_response` | Always-on assistant strip; keyword template engine + DugBee OS skills; WebRTC Edge Neural TTS (Jenny Neural); navigation with confirm dialog; history drawer; Simon Says; spring physics cursor-following |
| **IDE Agent Loop** | `execute_agent_loop`, `inject_into_agent_loop`, `respond_to_write_confirm` | VS Code-style tool-calling agentic loop; Conductor + Orchestra mode; per-file confirm; persona selector; hover context injection; intent narration; write confirm diff dialog; retrospective notes |
| **Execution Intelligence** | `get_execution_intel_*` | 12 I-series modules: Shadow Swarm (I2), Topology Map (I3), Signed Contracts (I8), Patch Capsule (I10), Convergence Verification (I11), Intent Clarity Engine (I12), and more |
| **AI Work Ledger** | `get_savings_summary`, `get_savings_ledger` | Savings Meter header widget; Savings Proof modal; retail cost vs $0 for local models; correction_count from UI only; free models always $0 |
| **Policy Engine** | `create_policy`, `update_policy`, `delete_policy`, `get_policies`, `evaluate_policy` | ARCH-001 deny-by-default command policy; execution profiles; every agent action checked pre-execution; CRUD from settings |
| **P2P Collaborate** | `p2p_*` commands | Peer-to-peer session via Nostr WebRTC signaling; shared chat + document editor; real RTMP streaming; push-to-talk (PTT) WebRTC audio; Conductor Hardening (I-P2P G5/G6/G7) |
| **Savings Meter** | *(header widget)* | Live running total of cost savings vs retail cloud API prices; click to open Savings Proof modal |

Agents must never call these as if they are cloud APIs. All calls go through the Tauri invoke bridge to Rust. No network required for any of the above.

---

## What Is Not Built

Do not build these without explicit approval. Do not add code for these.

- **Voting engine** — no multi-agent voting protocol exists yet
- **Enterprise multi-user authentication** — single-user desktop only; no RBAC or identity provider integration
- **Multi-tenant SaaS infrastructure** — More AI is a local desktop app, not a hosted service
- **External plugin marketplace** — the IDE Module System handles agent-installed panels, but no public marketplace exists
- **3D Studio / threed** — permanently removed; do not add back
- **Game Asset Studio** — permanently removed; do not add back
- **Avatar Studio** — permanently removed; do not add back

---

## Navigation Order (Top Nav Tabs)

Chat → Build → AI Colosseum → AI Web → Collaborate → Create → Platform

Do not reorder these. Do not add tabs without explicit approval.

---

## Database Inventory (Four SQLite Files)

| File | Pool Owner | Purpose |
|---|---|---|
| `more_ai.db` | `AppState.pool` (via `db::init_db`) | Main registry: models, chats, migrations, api_catalog, swarm configs |
| `keys.db` | `key_store` global pool | Encrypted API keys. Never in main DB. |
| `model_scores.db` | `score_store` global pool | Inference run logs, quality summaries, audit events, hash-chain checkpoints |
| `provenance.db` | `provenance_store` global pool | Code block authorship, revision diffs, hash-chain checkpoints |
| `memory.db` | `AppState.memory_pool` | Project memory, conversation context |

---

## Current Version

1.1.0 — Production release. 29 workspaces, 62-chapter manual, 12 languages. AI Colosseum, DugBee Bot, IDE Agent Loop, Execution Intelligence (I0–I12), AI Work Ledger, Policy Engine, P2P RTMP/PTT added.
See CHANGELOG.md for full version history.
