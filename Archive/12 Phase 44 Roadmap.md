# Phase 44 Roadmap — CopilotBridge Subsystem

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** Architecture planned — implementation follows CLI Bus Phase 1  

> **Core thesis:** GitHub Copilot is not a competitor — it is a resident agent. Phase 44 turns Copilot into one of More AI's workers: hosted inside the IDE, synced with workspace context, and governed by the same policy layer as every other agent. The user doesn't switch tools. Everything merges.

---

## Overview

Phase 44 implements `copilot_bridge/` — a subsystem that hosts Copilot as a resident agent inside More AI's IDE tab. It exposes Copilot completions as a first-class agent alongside Swarm and Skills, injects workspace context (Phase 27/28 Developer Context) into every Copilot request, and routes all Copilot interactions through the Governance Pipeline and Phase 37 audit chain.

**Why this is not just an iframe:** A browser iframe gives you the Copilot web chat. CopilotBridge gives you Copilot responses grounded in real project context, recorded in the audit chain, and callable from Phase 29 intent routing. It's an integration, not an embed.

---

## Architecture

```
copilot_bridge/
├── auth.rs          — GitHub OAuth 2.0 → tokens in keys.db
├── lsp_host.rs      — Language Server Protocol host (copilot-language-server)
├── chat_channel.rs  — Copilot Chat API integration (streaming responses)
├── completion.rs    — Inline completion request/response bridge
└── workspace_sync.rs — Phase 27/28 context → Copilot workspace state
```

---

## Sub-phases

### 44A — GitHub OAuth Authentication

**Scope:** `copilot` (required for Copilot API), `repo:read` (workspace context sync with Phase 27)

**Token storage:** GitHub OAuth token stored in `keys.db` under key ref `direct_key_github_copilot`. Uses the same `key_store.rs` encrypted vault pattern as all other API credentials. Never stored in `more_ai.db`.

**Auth flow:**
1. Settings → Integrations → GitHub Copilot → "Authorize"
2. Opens system browser to GitHub OAuth consent page
3. Redirect to local loopback callback (`http://127.0.0.1:{ephemeral_port}/callback`)
4. Exchange code for token — stored via `store_key(pool, "direct_key_github_copilot", token)`
5. Token validity check on every session start (GitHub `/user` endpoint)
6. Token refresh handled transparently

**Settings display:** Copilot connected status, GitHub username, plan tier (Free/Individual/Business/Enterprise), last validated timestamp.

### 44B — LSP Host (copilot-language-server)

**Binary:** `copilot-language-server` — the same LSP server used by VS Code, JetBrains Rider, and Neovim Copilot plugins. This is the official Copilot language server binary (distributed by GitHub, installed on first use from `https://github.com/github/copilot-language-server-release`).

**Hosting model:**
- `lsp_host.rs` spawns `copilot-language-server --stdio` as a child process
- JSON-RPC 2.0 over stdio — same protocol as VS Code uses
- More AI acts as the LSP client (sending `initialize`, `textDocument/didOpen`, completion requests)
- Binary cached in `AppData/copilot_bridge/bin/` after first install

**LSP lifecycle:**
- Spawn on IDE tab open (if Copilot authorized)
- `initialize` request: sends workspace root, language IDs, client capabilities
- Keep-alive: ping every 30s; restart on crash with backoff
- Shutdown on IDE tab close or app exit

**Workspace file sync:**
- `textDocument/didOpen` sent for every file in the active editor context
- `textDocument/didChange` sent on content changes (throttled, 500ms debounce)
- Phase 27 `ProjectContext` injected as virtual workspace files (Copilot treats them as context)

### 44C — Inline Completion Bridge

`completion.rs` — bridges More AI's IDE editor (CodeMirror/Monaco) to Copilot inline suggestions:

**Request path:**
1. Editor reports cursor position + file content
2. `request_inline_completion(file_uri, line, col, prefix, suffix) → Vec<CopilotSuggestion>`
3. LSP host sends `getCompletionsCycling` (Copilot's custom LSP method)
4. Suggestions returned with `displayText`, `range`, `uuid`
5. Rendered as ghost text in editor

**Accept/reject:**
- Tab or right-arrow: accept suggestion → `notifyAccepted(uuid)` sent to LSP
- Esc or continue typing: reject → `notifyRejected(uuid)` sent
- Acceptance events logged to Phase 37 audit chain as `CopilotSuggestionAccepted`

**Governance check:** Before any suggestion is rendered, it passes through Phase 34 Layer 1 (deterministic Rust injection pattern scan). A suggestion containing prompt injection patterns is silently discarded and logged as a governance block.

### 44D — Copilot Chat Integration

`chat_channel.rs` — exposes Copilot Chat as a first-class agent in More AI's Swarm tab:

**API:** Copilot Chat API (GitHub's internal API — same backend as VS Code Copilot Chat). Authenticated with the `direct_key_github_copilot` token.

**Context injection:** Every Copilot Chat message is prefixed with:
1. Phase 27 `ProjectContext` (architecture rules, stack, coding style)
2. Phase 28A recursive schema injection (migration numbering, command registry)
3. Active conversation context from Phase 11 Context Registry

This means Copilot Chat responses are grounded in real project knowledge — not generic GitHub Copilot behavior.

**Streaming:** Copilot Chat API uses SSE streaming. `chat_channel.rs` proxies the stream to the frontend as a Tauri event (`copilot:stream-chunk`).

**Phase 29 integration:** Copilot Chat registered as a named worker in Phase 29 Unified Agent Interface:
- Worker ID: `@more-ai/copilot`
- Callable from the intent bar: "Ask Copilot to explain this auth flow"
- Suggestions can be chained to Skills or Swarm in a Phase 29 intent plan

**Audit:** Every Copilot Chat exchange is logged to the Phase 37 audit chain:
- Input message (trimmed)
- Context injected (hash of context, not raw content)
- Response (hash)
- Governance verdict

### 44E — Workspace Sync

`workspace_sync.rs` — keeps Copilot's workspace model synchronized with More AI's developer context:

**Sync sources:**
- Phase 27 `ProjectContext` (re-synced on "Re-scan Project")
- Phase 28A recursive schema (migration files, command registry)
- Open files in More AI IDE editor

**Sync mechanism:**
- Copilot's LSP workspace is initialized with the More AI workspace root
- Phase 27/28 context injected as virtual read-only workspace files:
  - `copilot_context/project_context.md` — derived from `ProjectContext` JSON
  - `copilot_context/migration_summary.md` — last 10 migrations
  - `copilot_context/architecture_rules.md` — from CLAUDE.md + ANTIGRAVITY.md hash
- These files are never written to disk — they are virtual LSP documents sent via `textDocument/didOpen` with `isUntitled: true`

**Why this is powerful:** Copilot's completions are grounded in the exact same project architecture knowledge that More AI's own Swarm uses. A Copilot completion that suggests a new migration file will know the correct next migration number, the correct table naming conventions, and the correct schema pattern — because it has the same context every other More AI agent has.

---

## Settings Surface

**Settings → Integrations → GitHub Copilot:**

| Setting | Default | Notes |
|---|---|---|
| Copilot enabled | Off | Toggle |
| GitHub account | — | OAuth authorize button |
| Inject project context | On | Send Phase 27/28 context to Copilot |
| Inline completions | On | Ghost text in IDE editor |
| Copilot Chat | On | Chat agent in Swarm tab |
| Governance scan | On | Phase 34 L1 scan on all suggestions |
| Audit logging | On | Log all exchanges to Phase 37 chain |

---

## Governance Integration

CopilotBridge does not bypass governance. Every Copilot interaction is subject to:

| Check | Coverage |
|---|---|
| Phase 34 L1 (deterministic) | All suggestions and chat responses scanned for injection patterns |
| Phase 20B Execution Profiles | Copilot suggestions in Full Auto profile execute; in Manual Gate they require approval |
| Phase 37 Audit Chain | All Copilot sessions logged with `CopilotSuggestionAccepted` / `CopilotChatExchange` entry types |
| ANTIGRAVITY.md rules | Copilot cannot suggest code that violates declared governance rules |

This is the key differentiator from VS Code Copilot: there, completions execute instantly. In More AI, completions accepted under a Manual Gate profile go through an approval step — giving the user a chance to audit the suggestion before it lands in the codebase.

---

## Database

No new tables. Uses:

| Table | Migration | Use |
|---|---|---|
| `keys.db` | (key_store) | GitHub OAuth token (`direct_key_github_copilot`) |
| `audit_entries` | 0060 | Copilot session events |
| `project_contexts` | 0038 | Phase 27 context source for workspace sync |

One new column may be needed on `audit_entries` for `entry_type: "CopilotSuggestionAccepted"` — added via ALTER in a new migration (`0234_copilot_audit.sql`) at implementation time.

---

## Module Structure

```
src-tauri/src/commands/copilot_bridge/
├── mod.rs              — pub use, command registration
├── auth.rs             — oauth_authorize, oauth_callback, validate_token, revoke_token
├── lsp_host.rs         — start_lsp, stop_lsp, lsp_send, lsp_status
├── chat_channel.rs     — copilot_chat, cancel_chat, chat_history
├── completion.rs       — request_completion, accept_completion, reject_completion
└── workspace_sync.rs   — sync_workspace, inject_context, workspace_status
```

**Commands exposed to frontend:**
- `copilot_authorize()` — initiate GitHub OAuth
- `copilot_status()` → `CopilotStatus { connected, username, plan, lsp_running }`
- `copilot_chat(message, context_inject)` → SSE stream
- `request_completion(file_uri, line, col, prefix, suffix)` → `Vec<CopilotSuggestion>`
- `accept_completion(uuid)` → `Result<(), String>`
- `reject_completion(uuid)` → `Result<(), String>`
- `sync_workspace()` → `Result<(), String>`
- `revoke_copilot()` → `Result<(), String>`

---

## Build Order

| Sub-phase | Prerequisite | Output |
|---|---|---|
| 44A — Auth | keys.db ✅, key_store.rs ✅ | GitHub token stored and validated |
| 44B — LSP Host | 44A | copilot-language-server running |
| 44C — Completion Bridge | 44B | Inline suggestions in IDE editor |
| 44D — Chat Channel | 44A | Copilot Chat as Swarm worker |
| 44E — Workspace Sync | 44B + Phase 27 ✅ | Context-grounded completions |

44D (Chat) can be built in parallel with 44B–44C (LSP). Auth (44A) is the only hard prerequisite for both paths.

**Dependency on CLI Bus Phase 1:** 44D registers `@more-ai/copilot` as a Phase 29 worker. This requires the Internal CLI Bus (CLI Roadmap Phase 1) to be implemented first. If CLI Bus is not yet available, 44D is accessible via the Swarm tab directly, with Phase 29 integration deferred.

---

## What This Enables

With Phase 44 complete, More AI's IDE has:

1. **Inline Copilot completions** — same as VS Code, but governed and grounded in real project context
2. **Context-aware Chat** — Copilot Chat that knows the migration numbering convention, the command registry pattern, and the current architecture priorities
3. **Unified agent access** — "Ask Copilot, then send its answer to the Swarm for review" — a two-agent pipeline in one Phase 29 intent
4. **Full audit compliance** — every Copilot suggestion accepted by the user is in the audit chain, satisfying any regulated-industry requirement to explain why a code change was made

No other AI platform hosts Copilot as a governed, context-aware, auditable agent rather than a standalone autocomplete tool. More AI does.
