# More AI — Deferred Architecture Task List

> **Origin:** Extracted from `More AI Audit Task List.MD` (archived 2026-05-25).
> These two items were actioned in the audit cycle but not completed to their full
> architectural vision. They are scoped, planned, and ready for a dedicated session.
>
> **Status convention:**
> - `[ ]` Not started
> - `[~]` In progress
> - `[x]` Complete
>
> **Build rule:** Every task ends with `cargo check` (0 errors, 0 warnings) before
> the next task begins.

---

## ARCH-001 — Full Agent Command Policy Engine
**Origin:** AUDIT-CRIT-001 (partial fix 2026-05-25)
**Priority:** Critical — affects trust boundary between AI and OS

### What is already done
- `AGENT_CMD_DENYLIST` blocks ~12 credential-exfiltration and destructive patterns in `agent_tools.rs`
- Every agent shell command emits `[AGENT-AUDIT] run_command: cwd=... cmd=...` to stderr
- 30-second `tokio::time::timeout` enforced on both `run_command` and `execute_terminal_command`

### What remains (the full policy engine)

The current model is **deny-selected, allow-everything-else**. The full engine must be
**deny-by-default, allow-explicitly** — AI agents have zero shell access unless a policy
entry permits it.

---

### Task ARCH-001-A — DB schema: `agent_command_policies` table
**File:** new migration (next available after 0283)
**What:** Create the policy store that the engine evaluates at runtime.

```sql
CREATE TABLE IF NOT EXISTS agent_command_policies (
    id              TEXT PRIMARY KEY,
    -- Pattern matched against the raw command string (glob or regex prefix)
    command_pattern TEXT NOT NULL,
    -- 'allow' | 'deny' | 'require_approval'
    action          TEXT NOT NULL CHECK(action IN ('allow','deny','require_approval')),
    -- Who this policy applies to: 'all' | agent session_id | model_id
    actor_scope     TEXT NOT NULL DEFAULT 'all',
    -- Human-readable reason shown in approval UI
    reason          TEXT NOT NULL DEFAULT '',
    -- Append to audit chain when this policy fires (1=yes, 0=no)
    audit_chain     INTEGER NOT NULL DEFAULT 1,
    -- ISO-8601 created/updated timestamps
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
-- Seed: default deny-all for AI agents; explicit allows for safe read-only commands
```

**Default seed rows (INSERT OR IGNORE):**
| pattern | action | reason |
|---|---|---|
| `*` | `deny` | Default deny-all — AI has no shell access unless explicitly permitted |
| `git status` | `allow` | Safe read-only git inspection |
| `git log *` | `allow` | Safe read-only git log |
| `git diff *` | `allow` | Safe read-only diff |
| `cargo check` | `allow` | Safe build validation |
| `cargo clippy` | `allow` | Safe lint |
| `ls *` | `allow` | Safe directory listing |
| `cat *` | `require_approval` | File read requires human approval |

**Success:** Migration applies, table exists, seed rows present. `cargo check` 0/0.

---

### Task ARCH-001-B — `PolicyEngine` struct in `agent_tools.rs`
**File:** `src-tauri/src/commands/agent_tools.rs`
**What:** A lightweight evaluator that takes a command + actor and returns a `PolicyDecision`.

```rust
pub enum PolicyDecision {
    Allow,
    Deny { reason: String },
    RequireApproval { token: String, reason: String },
}

pub async fn evaluate_command_policy(
    cmd: &str,
    actor_session_id: &str,
    pool: &SqlitePool,
) -> PolicyDecision { ... }
```

Evaluation order:
1. Fetch all rows from `agent_command_policies` where `actor_scope IN ('all', actor_session_id)`
2. Match `command_pattern` against `cmd` using glob (`fnmatch`-style prefix match)
3. Most-specific match wins (longer pattern beats shorter); `deny` beats `allow` on tie
4. If no row matches: implicit `Deny { reason: "No policy entry — deny by default" }`
5. On `RequireApproval`: issue a UUID approval token, store in `INTENT_STORE` (reuse the external_apps token pattern from MED-002), return it to caller

**Success:** Unit test: `evaluate_command_policy("git status", ...)` → `Allow`.
`evaluate_command_policy("rm -rf /", ...)` → `Deny`. `cargo check` 0/0.

---

### Task ARCH-001-C — Wire `PolicyEngine` into `run_command`
**File:** `src-tauri/src/commands/agent_tools.rs` → `execute_tool` → `run_command`

Replace the current denylist check with a `PolicyEngine` call:

```rust
// OLD: static AGENT_CMD_DENYLIST check
// NEW:
let decision = evaluate_command_policy(&cmd, session_id, pool).await;
match decision {
    PolicyDecision::Allow => { /* proceed */ }
    PolicyDecision::Deny { reason } => return Err(format!("Policy denied: {reason}")),
    PolicyDecision::RequireApproval { token, reason } => {
        // Emit approval request event to UI; block until approval or timeout
        app.emit("agent:approval_required", json!({
            "token": token, "cmd": cmd, "reason": reason
        }))?;
        // Wait for approval (30s timeout)
        ...
    }
}
```

**Success:** An AI agent that attempts `cat /etc/passwd` gets `PolicyDecision::Deny`
from the DB policy and never reaches `std::process::Command`. `cargo check` 0/0.

---

### Task ARCH-001-D — Per-command audit chain append
**File:** `src-tauri/src/commands/agent_tools.rs`
**What:** The current fix writes to stderr only. Wire `append_internal` (already imported
from MED-007 fix) to also write to the cryptographic audit chain for every command that
the policy engine allows or rejects.

Fields to record:
- `entry_type`: `"agent_cmd_allow"` | `"agent_cmd_deny"` | `"agent_cmd_approval_required"`
- `payload_ref`: `cwd::cmd` (first 500 chars)
- `payload_hash`: SHA-256 of `format!("{cwd}::{cmd}")`
- `governance_hash`: pass current governance hash (fetch from `governance_state` table)
- `actor`: `session_id`

Policy rows with `audit_chain = 0` skip the append (for high-frequency safe commands like
`git status` where chain noise outweighs value).

**Success:** After an AI runs an allowed command, a new row appears in `audit_chain` with
`entry_type='agent_cmd_allow'`. `cargo check` 0/0.

---

### Task ARCH-001-E — `manage_command_policies` Tauri commands + UI stub
**File:** new `src-tauri/src/commands/agent_policy.rs`
**What:** CRUD commands so the governance UI can display and edit policies.

```rust
#[tauri::command] pub async fn list_agent_policies(state) -> Result<Vec<AgentCommandPolicy>, String>
#[tauri::command] pub async fn add_agent_policy(state, input: AgentCommandPolicyInput) -> Result<String, String>
#[tauri::command] pub async fn update_agent_policy(state, id, input) -> Result<(), String>
#[tauri::command] pub async fn delete_agent_policy(state, id) -> Result<(), String>
#[tauri::command] pub async fn reset_agent_policies_to_defaults(state) -> Result<(), String>
```

Register all 5 commands in `lib.rs` invoke handler.

**Success:** `list_agent_policies` returns the seeded default rows. `cargo check` 0/0.

---

### Task ARCH-001-F — Final integration test
**What:** Manual smoke test:
1. Start app
2. Open IDE agent, send a prompt that causes the model to call `run_command("cat .env")`
3. Verify: command is blocked at policy engine (not just denylist), audit chain row appears,
   stderr `[AGENT-AUDIT]` still fires
4. Open Governance UI → Agent Policies tab, add an `allow` for `cat .env`, retry
5. Verify: approval token path or allow path fires correctly
6. Final `cargo check` 0/0

---

## ARCH-002 — `execute_prompt` Repository Layer + Pipeline DAG
**Origin:** AUDIT-MED-020 (partial fix 2026-05-25)
**Priority:** High — affects testability and future headless extraction

### What is already done
- 9-gate `run_pre_flight_checks()` extracts the entire pre-flight section (middleware pattern ✅)
- `PreFlightResult` struct carries computed pre-flight data cleanly to the execution stage
- `emit_exec_trace()` is a module-level helper shared across all execution paths

### What remains (Repository layer + pipeline)

`execute_prompt` still has ~1800 lines of inline DB reads, DB writes, and adapter
dispatch in a single sequential function. The remaining work has two parts:

**Part A — Repository layer:** All DB interaction behind a trait so the function can
be tested without a live SQLite database.

**Part B — Pipeline state machine:** Make the execution stages explicit so they can be
observed, paused, retried, or extracted to a headless context (e.g. MCP or CLI).

---

### Task ARCH-002-A — `PromptRepository` trait
**File:** new `src-tauri/src/commands/engine_repository.rs`
**What:** A trait that abstracts every DB read and write that `execute_prompt` performs
after the pre-flight gate.

```rust
#[async_trait::async_trait]
pub trait PromptRepository: Send + Sync {
    // Reads
    async fn fetch_model(&self, id: &str) -> Result<Option<ModelRow>, String>;
    async fn fetch_swarm_turn_number(&self, conversation_id: &str) -> Result<i64, String>;
    async fn fetch_conversation_history(&self, conv_id: &str, model_label: &str, turn: i64)
        -> Result<Vec<(String, String)>, String>;

    // Writes
    async fn create_session(&self, input: &CreateSessionInput) -> Result<(), String>;
    async fn write_swarm_message(&self, conv_id: &str, turn: i64, prompt: &str) -> Result<(), String>;
    async fn write_execution_metrics(&self, input: &MetricsInput) -> Result<(), String>;
    async fn update_session_status(&self, session_id: &str, status: &str, completed_at: Option<&str>)
        -> Result<(), String>;
    async fn write_session_response(&self, input: &ResponseInput) -> Result<(), String>;
    async fn finalize_session(&self, session_id: &str, status: &str) -> Result<(), String>;
}

/// Production implementation backed by `SqlitePool`
pub struct SqlitePromptRepository {
    pub pool: sqlx::SqlitePool,
}

#[async_trait::async_trait]
impl PromptRepository for SqlitePromptRepository { ... }
```

**Success:** `SqlitePromptRepository` compiles and implements all trait methods.
Existing `execute_prompt` is unchanged at this point. `cargo check` 0/0.

---

### Task ARCH-002-B — Extract session-creation + model-fetch into repository calls
**File:** `src-tauri/src/commands/engine.rs`
**What:** Replace the inline `sqlx::query(...)` calls in the post-pre-flight setup block
(session INSERT, swarm_message INSERT, model SELECT, metrics INSERT) with repository
method calls on a `SqlitePromptRepository`.

Before:
```rust
sqlx::query("INSERT INTO sessions ...").bind(...).execute(&*state.pool).await?;
```

After:
```rust
let repo = SqlitePromptRepository { pool: (*state.pool).clone() };
repo.create_session(&CreateSessionInput { ... }).await?;
```

This is a mechanical substitution — no logic changes.

**Success:** `execute_prompt` no longer contains any raw `sqlx::query` calls in the
session-creation and model-fetch section. `cargo check` 0/0.

---

### Task ARCH-002-C — Extract response-persistence into repository calls
**File:** `src-tauri/src/commands/engine.rs` → receiver task (lines ~1600–2100)
**What:** The receiver task writes `session_responses` and updates `sessions` inline.
Move these to `repo.write_session_response(...)` and `repo.finalize_session(...)`.

Because the repository is passed into the spawned task, it must be `Arc<dyn PromptRepository + Send + Sync>`.

**Success:** The receiver task contains zero raw `sqlx::query` calls. `cargo check` 0/0.

---

### Task ARCH-002-D — `ExecutionPipeline` state machine enum
**File:** `src-tauri/src/commands/engine.rs` (or new `engine_pipeline.rs`)
**What:** Make the execution stages explicit with a named enum. This is the "pipeline DAG"
the audit asked for.

```rust
pub enum ExecutionStage {
    PreFlight,               // run_pre_flight_checks() — already extracted ✅
    SessionCreated,          // session row written, swarm_message written
    ModelsResolved {         // model rows fetched, expanded_runs built
        model_count: usize,
    },
    TokensRegistered,        // cancel tokens registered in one lock scope
    Dispatching {            // adapter tasks and receiver tasks spawned
        task_count: usize,
    },
    Completing,              // waiting for all receiver tasks to finish
    Done { status: String }, // session stamped complete/partial/error
}
```

`execute_prompt` transitions through these stages explicitly:

```rust
let mut stage = ExecutionStage::PreFlight;
// pre-flight ...
stage = ExecutionStage::SessionCreated;
// create session ...
stage = ExecutionStage::ModelsResolved { model_count };
// ... etc.
```

The stage value is logged with `tracing::info!` at each transition, making hangs
attributable to a specific stage in production logs.

**Success:** `tracing::info!` messages appear for each stage transition during a test run.
`cargo check` 0/0.

---

### Task ARCH-002-E — Headless execution path (`execute_prompt_headless`)
**File:** `src-tauri/src/commands/engine.rs`
**What:** A version of `execute_prompt` that takes a `PromptRepository` + a `notify: impl Fn(StreamEvent)` callback
instead of `AppHandle`, so it can be called from MCP stdio or CLI without Tauri.

```rust
pub async fn execute_prompt_headless<R, N>(
    repo: Arc<R>,
    input: ExecutePromptInput,
    notify: N,
) -> Result<String, String>
where
    R: PromptRepository + 'static,
    N: Fn(StreamEvent) + Send + Sync + 'static,
{ ... }
```

`execute_prompt` (Tauri command) becomes a thin wrapper that constructs
`SqlitePromptRepository`, wraps `app.emit(...)` in a `notify` closure, and calls
`execute_prompt_headless`.

This is the prerequisite for `mcp_stdio.rs` to call the full governed engine without
copying its logic (resolves the HIGH-019 partial fix).

**Success:** `execute_prompt_headless` compiles. `execute_prompt` is unchanged externally.
`cargo check` 0/0.

---

### Task ARCH-002-F — Wire `execute_prompt_headless` into `mcp_stdio.rs`
**File:** `src-tauri/src/mcp_stdio.rs` → `tool_chat`
**What:** Replace `tool_chat`'s own HTTP client + key decryption + prompt construction
with a call to `execute_prompt_headless`. This closes AUDIT-HIGH-019's "not done" item.

```rust
// OLD: tool_chat builds its own reqwest client, decrypts keys, calls API
// NEW:
let result = execute_prompt_headless(
    Arc::new(McpSqliteRepository::new(pool_clone)),
    input,
    |event| { /* write to stdout as JSON-RPC */ },
).await?;
```

**Success:** MCP `tool_chat` goes through the full governance pipeline (pre-flight,
trust profile, audit chain) instead of its own direct API call. `cargo check` 0/0.

---

### Task ARCH-002-G — Final integration test
**What:** Manual smoke test:
1. Run app; execute a normal chat session — verify behaviour identical to pre-refactor
2. Run `cargo test` for any existing unit tests — no regressions
3. Trigger an MCP `tool_chat` call — verify governance posture check fires (tracing log
   visible with `RUST_LOG=info`)
4. Final `cargo check` 0/0

---

## Completion criteria for this task list

| Task | Estimated size | Risk |
|---|---|---|
| ARCH-001-A: migration | Small | Low |
| ARCH-001-B: PolicyEngine struct | Medium | Low |
| ARCH-001-C: wire into run_command | Small | Medium |
| ARCH-001-D: audit chain append | Small | Low |
| ARCH-001-E: CRUD commands | Medium | Low |
| ARCH-001-F: integration test | N/A | — |
| ARCH-002-A: PromptRepository trait | Medium | Low |
| ARCH-002-B: session/model fetch | Medium | Medium |
| ARCH-002-C: response persistence | Medium | Medium |
| ARCH-002-D: ExecutionPipeline enum | Small | Low |
| ARCH-002-E: headless execution | Large | Medium |
| ARCH-002-F: MCP wiring | Medium | High |
| ARCH-002-G: integration test | N/A | — |

**ARCH-001** can be done in a single focused session (~3–4 hours).
**ARCH-002** should be split: A–D in one session (repository foundation), E–F in a second
(headless extraction). The headless path (E–F) is the highest-risk task and should be
done on a feature branch with a full regression test before merging to master.

---

*Created 2026-05-25. Extracted from `More AI Audit Task List.MD` at archive.*
