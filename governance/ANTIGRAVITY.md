# More AI by Trier OS — Antigravity Agent Guide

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
- The Chat / IDE cloud API connections are user-added bonuses in the AI tab — never prerequisites
A feature that fails without internet is a compliance violation, not a missing feature.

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
- Production: store keys in the OS credential vault — Windows Credential Manager (DPAPI),
  macOS Keychain, or Linux Secret Service. Use the `keyring` crate for cross-platform access.
- Fallback: AES-256-GCM encrypted ciphertext in SQLite, only when no vault is available.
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

1. Re-read `ANTIGRAVITY.md` in full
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

**If the acknowledgement block is absent, the task output is invalid and must not be applied.**

**AI-9: Task check-off is mandatory before advancing.**
You must mark each task `[x]` in `TASK_LIST.md` as complete before starting the next task.
Do not move to the next task, sub-task, or phase until the current item is checked off.
No skipping. No batching check-offs at the end of a phase. One task completes → one box checked → next task begins.

---

## AI Task Gate (MANDATORY)

Before starting any task, output this acknowledgement block in full:

### ANTIGRAVITY.md Acknowledgement
- `ANTIGRAVITY.md` re-read this step: YES
- Architecture model understood (Tauri v2 + Rust + React + SQLite)
- Streaming model confirmed (Tauri events only — no polling)
- All AI-1 through AI-13 invariants acknowledged
- No provider logic will be placed in React
- API keys will not touch the React layer (SEC-18: OS keychain preferred)
- Model Registry is the sole source of truth
- Local-first confirmed — this feature works with zero internet connection (AI-13)
- Context Refresh Rule acknowledged — this file was re-read before this task

If this acknowledgement is not present, the task is invalid and must not proceed.

---

Before completing any task, output this compliance check:

### ANTIGRAVITY.md Compliance Check
- `ANTIGRAVITY.md` was re-read at task start: PASS / FAIL
- No provider logic in React components: PASS / FAIL
- No HTTP polling introduced: PASS / FAIL
- No hardcoded model endpoints: PASS / FAIL
- No API keys in Tauri events or React state: PASS / FAIL
- No blocking on slowest model: PASS / FAIL
- Session Log writes regardless of model outcome: PASS / FAIL
- File headers present on all new/modified files: PASS / FAIL
- No new migration files modified (new ones only): PASS / FAIL
- Feature works with zero internet connection (AI-13 local-first): PASS / FAIL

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

## What Is Not Built in V1

Do not build these. Do not add code for these. Show them as disabled buttons only.

- Full code editor (Monaco or similar)
- Agent chains / multi-turn agent execution
- Visual workflow builder
- Voting engine
- Automatic merge engine
- Enterprise authentication / multi-user
- Multi-tenant SaaS infrastructure
- Plugin marketplace

---

## Current Version

v0.1.0-dev — Foundation in progress.
See ROADMAP.md for phase definitions and TASK_LIST.md for build checklist.
