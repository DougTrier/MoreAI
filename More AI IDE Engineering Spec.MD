# More AI IDE — Engineering Specification
*Owner: Doug Trier / Trier OS*
*Created: 2026-06-07*
*Source: Full static audit of IdeWorkspace.tsx, agent_tools.rs, agent_orchestrator.rs, lsp_client.rs, code_brain.rs, engine.rs, models.rs, IdeEditor.tsx, IdeModuleLoader.tsx*

---

## Overview

The More AI IDE is the **Write Code / AI IDE** workspace under the BUILD dropdown. It is a full-featured, AI-native development environment that combines a Monaco-based code editor with a persistent multi-model agent loop, governance-gated file/command execution, long-term memory, multi-agent orchestration, LSP integration, and real-time peer collaboration.

This document describes every capability, feature, and tool in the IDE as it exists today.

---

## Table of Contents

1. [UI Architecture](#1-ui-architecture)
2. [Agent Tools](#2-agent-tools)
3. [Execution Engine](#3-execution-engine)
4. [Agent Orchestrator (Conductor)](#4-agent-orchestrator)
5. [LSP Integration](#5-lsp-integration)
6. [Code Brain](#6-code-brain)
7. [Monaco Editor](#7-monaco-editor)
8. [Dynamic Module System](#8-dynamic-module-system)
9. [Memory System](#9-memory-system)
10. [Model Management](#10-model-management)
11. [Governance & Policy Engine](#11-governance--policy-engine)
12. [Session History & Retrospective](#12-session-history--retrospective)
13. [Peer Collaboration](#13-peer-collaboration)
14. [Execution Modes](#14-execution-modes)
15. [Observability & Metrics](#15-observability--metrics)
16. [Capability Status Summary](#16-capability-status-summary)

---

## 1. UI Architecture

**Primary file:** `src/components/IdeWorkspace.tsx` (3,000+ lines)

### Panels

| Panel | Location | Description |
|-------|----------|-------------|
| File Explorer | Left sidebar | Directory tree with live peer presence badges, expandable to 20 levels, lazy-loaded |
| Code Editor | Center | Monaco editor — see §7 |
| IDE Model Bar | Top-right of editor | Model picker, instance counts, swarm presets, cost tier badges |
| Agent Output / Chat | Center-bottom | Streaming tool calls, messages, write proposals, ratings |
| Orchestra Panel | Right side (optional) | Multi-agent grid — see §4 |
| Terminal / Output | Bottom | Live tool call output, diagnostics, compile results |
| Conductor Files | Bottom (collapsible) | DIRECTIVES.md + private conductor context files |
| Session History | Overlay | Historical sessions with retrospective scores — see §12 |
| Project Context | Right panel | Phase 27 developer context injection |
| Digital Twin | Right panel | Phase 35 industrial hardware context |

### Resizable Layout

All panel boundaries are user-resizable and persist to `localStorage`:

| Boundary | Min | Max |
|----------|-----|-----|
| Sidebar width | 140 px | 500 px |
| Prompt width | 200 px | 600 px |
| Terminal height | 80 px | 600 px |
| Orchestra panel width | configurable | configurable |
| Conductor files height | configurable | configurable |

### IDE Model Bar

- **Local model picker** — Ollama/BitNet models detected on the local machine
- **Online API models** — Anthropic, OpenAI, OpenRouter, and other configured providers
- **Instance counts** — 1–8 parallel instances per model (persisted per model ID)
- **Swarm presets** — named teams of models saved/loaded/deleted (see §10)
- **Cost tier badges** — color-coded: `free` / `cheap` / `mid` / `premium`
- **Capability badges** — `🧠 Reasoning` / `🤖 Agent-Ready` / `⚡ Fast` / `⚠ Limited`
- **Bee sound toggle** — optional audio feedback

### Agent Control Toolbar

| Control | Default | Effect |
|---------|---------|--------|
| Write mode | OFF | Enables `write_file` tool |
| Terminal mode | OFF | Enables `run_command` tool |
| Plan-First mode | OFF | Agent writes plan before executing (see §14) |
| Max tool calls | 500 | Hard cap on tool invocations per session |
| Auto-approve commands | OFF | Skip per-command approval dialogs |
| Per-file write confirm | OFF | Require UI confirmation for each file write |

---

## 2. Agent Tools

**Primary file:** `src-tauri/src/commands/agent_tools.rs` (5,300+ lines)

The agent loop is tool-calling: the LLM declares a tool use, the backend executes it, the result is returned to the LLM. The loop runs until the agent emits a final text response with no further tool calls (or `max_tool_calls` is reached).

### Always-Available Tools

These tools are available in every agent session regardless of mode:

#### `read_file(path)`
- Reads a workspace file (50 KB cap per call)
- Auto-prepends relevant long-term memory lessons for that file path
- File content is deduplicated within a session (cached, not re-read)
- *Source: agent_tools.rs:3298*

#### `list_dir(path)`
- Lists directory contents with file sizes
- Sorted: folders first, files alphabetically
- *Source: agent_tools.rs:3332*

#### `grep(pattern, path?, glob?, max_results?)`
- Regex search across the workspace
- Default max 50 results (configurable up to 100)
- Supports glob filtering (`*.ts`, `*.rs`, etc.)
- 20-level depth limit; skips `node_modules`, `.git`, `__pycache__`, etc.
- Lines truncated at 300 characters
- *Source: agent_tools.rs:3360*

#### `outline_file(path)`
- Returns a code structure skeleton (function/class/import signatures) without bodies
- Much faster than `read_file` for orientation in large files
- Auto-prepends relevant long-term memory lessons
- *Source: agent_tools.rs:3725*

#### `search_index(query, max_results=10)`
- Keyword search against the pre-built workspace index (`.more_ai/workspace_index.json`)
- Instant results — queries the cached outline index, no disk I/O
- *Source: agent_tools.rs:4186*

#### `search_concepts(query, top_k=5)`
- TF-scored keyword concept search with stop-word filtering
- Returns file snippets ranked by term frequency
- Complements `search_index` for broader discovery
- *Source: agent_tools.rs:4276*

#### `git_status`
- Returns `git status --porcelain` output for the workspace
- *Source: agent_tools.rs:3751*

#### `git_diff(base=HEAD, path?)`
- Returns stat summary + full diff (30 KB cap)
- Pass `path` to narrow scope to a specific file or directory
- *Source: agent_tools.rs:3771*

#### `get_diagnostics(tool=auto)`
- Runs compiler diagnostics and returns structured output
- **Auto-detection:** Rust workspace → `cargo check`; TypeScript → `tsc --noEmit`
- 90-second timeout per run; result cached for 5 minutes
- Heartbeat events every 10 s during long compile (`image:generation_progress`)
- Merges live LSP diagnostics from running language servers
- *Source: agent_tools.rs:3818*

#### `agent_note(note, note_type?)`
- Writes a checkpoint note to working memory (survives context pruning)
- Types: `note` / `warning` / `lesson` / `discovery` / `reminder` / `confirmed`
- Max 50 notes per session; emoji-prefixed for visibility in the agent output
- *Source: agent_tools.rs:4029*

#### `update_project_memory(content)`
- Writes to `.more_ai/project_memory.md` — the long-term project notebook
- Content is injected at the start of every future session
- *Source: agent_tools.rs:4250*

#### `define_session_tool(name, description, script)`
- Agent-authored dynamic tool — defines a new shell-backed tool at runtime (Phase J1)
- Requires UI user approval before registration
- Name must be alphanumeric + underscore; script executed as a shell command
- *Source: agent_tools.rs:4401*

### Conditional Tools (Require Explicit Enable)

These tools are disabled by default and must be enabled via the Agent Control Toolbar:

#### `write_file(path, content)` *(requires Write mode ON)*
- Creates or overwrites a workspace file
- **Governance denylist:** blocks writes to `.env*`, `secrets.*`, `governance/*`, `.more_ai/*`, `more_ai.db`, and other protected paths
- Pre-write audit chain entry: SHA-256 of prior content logged before every write (AUD-MED-007)
- Automatic provenance recording on every write (CAT-10-002)
- **Per-file confirmation mode (2-D):** emits `agent:write_confirm` and waits for UI approval before writing
- *Source: agent_tools.rs:3447*

#### `run_command(command, working_dir?)` *(requires Terminal mode ON)*
- Executes a shell command in the workspace
- **Policy engine:** DB-backed deny-by-default (`agent_command_policies` table, ARCH-001); static allowlist for known-safe commands
- Process tree termination: `taskkill /T /F` (Windows), `pkill -TERM -P` (Unix)
- Output cap: 50 KB combined stdout + stderr
- Timeout: configurable (default 90 s); heartbeat every 10 s
- Cancellable via `cancel_flag: Arc<AtomicBool>`
- Truncation marker appended when output exceeds limit
- *Source: agent_tools.rs:3534*

### Agent Loop Configuration

| Parameter | Value | Source |
|-----------|-------|--------|
| Max turns | 500 default, 5,000 hard ceiling | HARD_MAX_TURNS |
| Consecutive-call guard | Detects identical repeated tool calls | ROOT-3 |
| Backtrack detection | > 3× re-reads of the same file = backtrack event | M1-2 |
| Divergence tracking | Agent directory vs. user's active directory | N1-1 |
| Context pruning | Old tool results compressed to 500-char summary | PRUNED_RESULT_KEEP |
| Working memory injection | Up to 50 notes re-injected each turn | agent_notes |

### System Prompt Assembly (Per Turn)

The agent system prompt is assembled from these blocks each turn:

1. Base prompt (user input)
2. Agent memory context (lessons + scars + project memory)
3. Changed files briefing (recent git activity)
4. Peer message context (if P2P swarm active)
5. Workspace map summary (file count, largest files, project type)
6. **Project temperament** — inferred from DIRECTIVES.md: `conservative` / `safety-critical` / `velocity-focused` / `audit-heavy` / `exploratory`
7. **Domain trust hint** — historical success rates: *"89% success on Rust across 23 sessions"*
8. DIRECTIVES.md enforcement (project owner hard rules, private from workers)
9. Governance context (real-time governance folder content)

---

## 3. Execution Engine

**Primary file:** `src-tauri/src/commands/engine.rs` (2,400+ lines)

### Pre-Flight Gates (in order)

Before any prompt is executed, these checks run:

1. Non-empty model list
2. Model health gate (`selection_status` check)
3. Governance state validation (folder must exist and be valid)
4. Agent contract validation
5. Antigravity compliance check
6. Governance folder size guard (200 KB)
7. Real-time context assembly
8. Trust profile validation (Phase 4E)
9. Dynamic Router decision event (observability only)

### Streaming Architecture

Each model run spawns two concurrent tasks:

- **Adapter task** — calls `adapter.stream_prompt()`, emits `AdapterEvent`s on a bounded `mpsc::channel(100)`
- **Receiver task** — drains the channel, emits `stream:chunk` / `stream:done` / `stream:error` Tauri events to the frontend

Backpressure: warning logged at 75% channel capacity (`tracing::error!`).

### Supported Adapters

| Adapter | Models | Streaming | Notes |
|---------|--------|-----------|-------|
| OpenAI-compatible | OpenAI, OpenRouter, Groq, DeepSeek, Mistral | ✅ | `stream_options.include_usage=true` |
| Anthropic | Claude family | ✅ | Native tool use via `content.type="tool_use"` |
| Ollama | Local GGUF/GGML | ✅ | No token counts; bytes/4 estimation |
| Test | Development | — | Controlled output for tests |

### Token Counting

- Actual `tokens_in` / `tokens_out` from `AdapterEvent::Usage` (where available)
- Ollama fallback: `response_bytes / 4`
- Pre-computed estimate from input text length for display before response

### Instance Expansion

If a model has `instance_count = 3`, the engine spawns 3 separate streaming tasks for that model, each receiving the same prompt independently. All 3 responses appear in the IDE output simultaneously.

---

## 4. Agent Orchestrator

**Primary file:** `src-tauri/src/commands/agent_orchestrator.rs` (600+ lines)

The orchestrator is a **read-only analysis pipeline** — it decomposes a task into subtasks, dispatches multiple worker models in parallel, and synthesizes a final report. Workers cannot write files or run commands.

### Commands

| Command | Description |
|---------|-------------|
| `orchestrate_task(task, modelId, capabilityId, workspaceRoot)` | Planning phase: LLM decomposes task into structured JSON plan |
| `execute_orchestration(sessionId, cloudConsent, workerModelIds)` | Dispatch workers in parallel |
| `get_orchestration_status(sessionId)` | Poll: planning → awaiting_approval → executing → synthesizing → done |
| `cancel_orchestration(sessionId)` | Abort all workers |

### Concurrency Limits

| Constraint | Value |
|-----------|-------|
| Max total concurrent workers | 6 |
| Max concurrent local-model workers | 1 (VRAM-aware) |
| Max concurrent per cloud provider | 4 |

### Worker Model Assignment

Workers are auto-assigned based on cost tier unless the user specifies models manually:

- **Budget tier** → local models preferred, cheap online fallback
- **Balanced tier** → mid-tier online first, local fallback
- **Performance tier** → premium online first
- **Manual tier** → user-specified model

The conductor auto-builds a diverse team (up to 3 workers from different providers where possible).

### Cloud Consent Gate

When workers send workspace content to cloud models, the user must explicitly confirm `cloudConsent = true`. This flag is surfaced in the Orchestra Panel UI.

---

## 5. LSP Integration

**Primary file:** `src-tauri/src/commands/lsp_client.rs` (200+ lines)

### Supported Language Servers

| Language | Server |
|----------|--------|
| Rust | rust-analyzer |
| TypeScript / JavaScript | tsserver |

### Communication

- JSON-RPC 2.0 over stdio
- Content-Length framing per LSP specification
- Spawns language server process on demand

### Captured Data

All LSP data is persisted to SQLite:

| Table | Contents |
|-------|----------|
| `lsp_diagnostics` | File path, line/col range, severity, message, code, source |
| `lsp_symbols` | Symbol names, kinds, containers, file paths |
| `lsp_references` | Cross-file dependency graph (file → file, symbol → symbol) |

### Events Handled

- `textDocument/publishDiagnostics` — live error/warning markers in Monaco
- `window/showMessage` — server notifications
- `window/logMessage` — server log output

### Integration Points

- `get_diagnostics` tool merges live LSP diagnostics with compiler output
- Operational knowledge graph updated from symbol and reference data
- `LspServerStatus` per-language running state

---

## 6. Code Brain

**Primary file:** `src-tauri/src/commands/code_brain.rs` (150+ lines)

### Solution Cache (Frequency-Weighted)

- `check_solution_cache(fingerprint)` — frequency-weighted cache lookup
- Hit count tracking + confidence weighting
- Lifecycle states: `ACTIVE` / `DEPRECATED`
- Each solution includes:
  - `discourse_summary` — plain English explanation
  - `associated_dependencies` — package/version context
  - `tradeoff_matrix` — scored on: simplicity, robustness, bundle_size, DX, type_safety, testability

### Truth Layer Architecture

A three-layer system providing solution versioning:
- `truth_layer_immutable_id` — pointer to immutable source of truth
- Allows solutions to evolve as dependencies change without losing history
- ACTIVE vs. DEPRECATED lifecycle states

### Project DNA Scan

- `scan_project_dna(project_path)` — detects primary framework, language, package versions
- Returns `ProjectDnaProfile` with `dominant_patterns` recognition
- **Status: Phase 10 — currently stubbed.** Returns `Err("unavailable")` until full LLM-based repository scanning is implemented.

### P2P Pattern Sharing

- `share_p2p_pattern_outcome(pattern_fingerprint, outcome)` — cross-instance sharing
- **Status: unavailable** — requires real P2P authenticated transport (Phase 10).

---

## 7. Monaco Editor

**Primary file:** `src/components/IdeEditor.tsx`

### Supported Languages (20+)

| Category | Languages |
|----------|-----------|
| Systems | Rust, C, C++ |
| Web | TypeScript, JavaScript, HTML, CSS, SCSS, Less |
| Scripting | Python, Ruby, Shell, PowerShell |
| JVM | Java, Kotlin |
| Other | Go, Swift, C#, SQL, JSON, YAML, TOML, Markdown, XML, Dockerfile, Makefile |

### Built-In Services

- Syntax highlighting for all supported languages
- **TypeScript/JavaScript:** full IntelliSense, type checking, formatting
- **JSON:** schema validation
- **HTML/CSS/SCSS:** validation
- Code formatting on demand
- Diagnostics visualization (markers from LSP + compiler)
- Read-only mode (workspace files displayed but not editable from within IDE view)

### Callbacks to IdeWorkspace

| Callback | Data |
|----------|------|
| `onCursorChange(line, col)` | Current cursor position |
| `onSelectionChange(text)` | Currently selected text |
| `onDiagnosticsChange(CoeIdeDiagnostic[])` | Live diagnostic updates |
| `onSave()` | Ctrl+S trigger (hooks into write confirmation flow) |

### TypeScript Compiler Configuration

```json
{
  "strict": true,
  "jsx": "react-jsx",
  "target": "ESNext",
  "allowJs": true
}
```

---

## 8. Dynamic Module System

**Primary file:** `src/components/IdeModuleLoader.tsx`

### Purpose

Agents can write `.js` plugin modules to `<workspace>/ide-modules/` that extend the IDE with custom panels — without any app rebuild.

### Module Format

```javascript
export const metadata = {
  id: 'my-panel',
  title: 'My Panel',
  icon: '🔧',
  panel: 'bottom_tab' | 'right_tab'
};

export default function init(api) {
  const { React, useState, useEffect, invoke, workspacePath, activeFile } = api;
  return function MyPanel() { /* React component */ };
}
```

### Runtime API Available to Modules

| API | Description |
|-----|-------------|
| `React`, `useState`, `useEffect`, `useRef`, `useCallback`, `useMemo` | React hooks |
| `invoke(command, args)` | Full Tauri IPC access |
| `workspacePath` | Current workspace root |
| `activeFile` | Currently selected file |
| `fileContent` | Content of the active file |
| `terminalRun(cmd)` | Execute a shell command |

### Lifecycle

- Modules load on workspace open (or manual refresh)
- Registry at `<workspace>/ide-modules/registry.json`
- Per-module error isolation — one broken module does not crash the IDE

---

## 9. Memory System

The IDE maintains three tiers of memory across and within sessions.

### Tier 1 — Project Memory (Cross-Session, Persistent)

- **Location:** `.more_ai/project_memory.md`
- **Written by:** `update_project_memory` tool
- **Read by:** Injected at the start of every new session
- **Content:** Agent-authored project notes, architectural decisions, known landmines

### Tier 2 — Per-File Lessons (Cross-Session)

- **Written by:** Agent memory subsystem during past sessions
- **Read by:** Automatically prepended to `read_file` and `outline_file` results for that file path
- **Content:** File-specific warnings, patterns, known issues

**Types of stored memory:**
- `lessons` — positive patterns that worked
- `scars` — failure patterns to avoid
- `summaries` — project-level synthesis

### Tier 3 — Session Working Memory (Within-Session)

- **Written by:** `agent_note` tool
- **Read by:** Re-injected into system prompt every turn (survives context pruning)
- **Capacity:** Up to 50 notes per session
- **Types:** `note` / `warning` / `lesson` / `discovery` / `reminder` / `confirmed`
- **Format:** Emoji-prefixed for visibility

### Context Pruning Strategy

As sessions grow long:
- Recent 10 messages kept intact
- Old tool results compressed to first 500 characters + `[context-pruned]` marker
- Working memory notes are always fully retained (never pruned)

---

## 10. Model Management

**Primary file:** `src-tauri/src/commands/models.rs` (1,900+ lines)

### Model Record Schema

```rust
ModelRecord {
  id, display_name, provider_type, endpoint_url, model_name,
  source_class,           // local_llm | online_api | peer
  enabled,
  supports_streaming,
  supports_vision,
  max_context_tokens,
  cost_tier,              // free | cheap | mid | premium
  input_cost_per_mtok,
  output_cost_per_mtok,
  role_badges,            // conductor, planner, debug, reviewer, ...
  offering_id,            // API catalog gateway ID
  selection_status,       // selectable | unavailable | disabled | ...
  created_at, updated_at, last_verified_at
}
```

### Source Classes

| Class | Examples |
|-------|---------|
| `local_llm` | Ollama, LM Studio, vLLM, BitNet, Bridge |
| `online_api` | Anthropic, OpenAI, OpenRouter, Groq, DeepSeek |
| `peer` | P2P swarm models from connected peers |

### Model Commands

| Command | Description |
|---------|-------------|
| `list_models()` | All registered models |
| `create_model(ModelInput)` | Register new model |
| `update_model(id, ModelInput)` | Modify existing |
| `delete_model(id)` | Remove |
| `toggle_model_enabled(id, enabled)` | Enable/disable |
| `test_model_connection(id)` | Verify reachability |
| `probe_models(provider_type)` | Auto-detect local models |
| `get_model_instance_count(feature, modelId)` | Get IDE instance count |
| `set_model_instance_count(feature, modelId, count)` | Set instances (1–8) |

### Role Badges (Earned via Colosseum)

Models earn badges through automated Colosseum evaluation matches:
`conductor` / `planner` / `debug` / `reviewer` / `auditor` / `researcher` / `architect`

### Swarm Presets

Named saved teams of models with instance counts:

| Command | Description |
|---------|-------------|
| `list_swarm_presets()` | All saved swarms |
| `save_swarm_preset(name, members)` | Create named team |
| `update_swarm_preset(id, members)` | Modify |
| `delete_swarm_preset(id)` | Remove |

The IDE model bar detects model/instance-count drift from a loaded preset and shows a warning.

---

## 11. Governance & Policy Engine

### Governance Folder

- **Location:** `~/.more_ai/governance/`
- **Enforcement:** All prompt execution gated on folder existence and validity
- **Content:** MoreAI Governance.md, SECURITY.md, STANDARDS.md, DETERMINISM.md, GATES.md, CALIBRATION.md, INCIDENT.md, LICENSING.md, PRIVACY.md

### Write Denylist (Hard-Coded)

The following path patterns are always blocked from agent writes, regardless of permissions:

```
.env, .env.local, .env.*.local
secrets.json, secrets.yaml, secrets.toml
governance/*
.more_ai/*
more_ai.db
```

### Agent Command Policy Engine (ARCH-001)

- **Table:** `agent_command_policies` (SQLite)
- **Default:** deny
- **Allowlist:** static set of known-safe commands
- **Pattern matching:** GLOB patterns for flexible policy
- **Audit:** every policy decision logged with reason

### Audit Chain (AUD-MED-007 / AUD-CRIT-008)

Before every file write:
- SHA-256 hash of prior content computed and logged
- Audit chain entry created: `{ path, bytes, prev_hash, governance_hash, type: "agent_write_file" }`
- Append-only immutable log — cannot be modified after write

### Provenance Recording (CAT-10-002)

Every file write records authorship: which agent session, which model, which turn created or modified the file.

---

## 12. Session History & Retrospective

**Source:** `IdeWorkspace.tsx:1230`

### Session History Entry

```typescript
SessionHistoryEntry {
  session_id, date, task, model, turn_count, tool_call_count,
  sync_score, momentum_score, audit_quality, outcome,
  files_modified: string[],
  key_findings: string[],
  workspace_path,
  has_messages: boolean
}
```

### Retrospective Metrics (AI-and-Me Phase 1)

| Metric | Description |
|--------|-------------|
| `sync_score` | Collaboration quality (agent + human alignment) |
| `momentum_score` | Forward progress vs. friction and backtracking |
| `reorientation_count` | File cluster divergences (agent lost vs. found) |
| `audit_quality` | Quality of tools used (outlines, search vs. blind reads) |

### Session Browser Features

- Filterable list with text search
- Expandable detail view per session
- Export to HTML

---

## 13. Peer Collaboration

### File-Level Peer Presence

- Real-time indicators showing which connected peers are viewing which files
- Colored badges with peer name abbreviations in the file tree
- Updates via CRDT sync (Yjs-based)

### Peer Message Context

When connected to a P2P swarm, recent peer messages are injected into the agent system prompt, enabling coordinated multi-user AI sessions where each user's agent is aware of others' recent activity.

---

## 14. Execution Modes

### Standard Mode (Manual)

- All selected models receive the same prompt simultaneously
- Each responds independently
- No conductor; user reads all responses

### Conductor Mode

- One model (the conductor) orchestrates the others
- Conductor has access to `DIRECTIVES.md` — private, not shown to workers
- Workers receive tasks from the conductor, not the user's raw prompt
- Conductor synthesizes worker responses into a final output

### Plan-First Mode (B2-1)

1. Agent generates a **plan only** (no tool execution)
2. UI shows: `[Plan Approved]` / `[Edit]` / `[Proceed]` buttons
3. User can modify the plan before execution begins
4. On subsequent sends from the same prompt, plan phase is skipped (`skipPlanForNextSend` flag)

### Debate Mode (Sprint 10)

Full state machine for adversarial pair programming:

```
idle → creating → phase2 → phase3 → review → applying → idle
```

| Phase | Description |
|-------|-------------|
| Creating | Set up two agent instances + isolated git worktree |
| Phase 2 | Agent A proposes solution changes |
| Phase 3 | Agent B critiques + offers counterproposal |
| Review | Full diff presented to user for selection |
| Applying | User-chosen solution applied to main branch |

---

## 15. Observability & Metrics

### Per-Session Live Metrics (Displayed in IDE)

| Metric | Source |
|--------|--------|
| `agentElapsedSecs` | Wall clock time since session start |
| `agentTurnSecs` | Time for current turn |
| `agentTurnCount` | Total turns executed |
| `agentTotalIn` / `agentTotalOut` | Cumulative token counts |
| `agentToolCallCount` | Total tool invocations |
| `agentNoteCount` | Working memory entries |
| `sessionTotalCost` | Estimated session cost |
| `lastSyncScore` | Current collaboration sync metric |
| `saturationLevel` | Cognitive load: `normal` / `elevated` / `overloaded` |

### Cognitive Load Alerts

- **Backtrack alert (M1-2):** shown when agent re-reads the same file > 3 times
- **Divergence alert (N1-1):** shown when agent's active directory diverges from user's
- **Saturation banner:** elevated when `promptRewriteCountRef` is high

### Domain Reliability Profiles (Q1-2/Q1-3)

Per model + domain combination:
- `{ domain, total_runs, success_rate, avg_tokens }`
- Injected as a trust hint into the system prompt
- Example: *"89% success rate on Rust across 23 sessions"*

### Uncertainty Tracking (K1-2)

- Parser detects `<uncertain reason="...">` tags in agent responses
- Renders amber inline callouts with **Investigate →** button
- Accumulates `uncertainty_count` per session as a quality signal

---

## 16. Capability Status Summary

| Capability | File | Status |
|-----------|------|--------|
| File Explorer (tree + peer presence) | IdeWorkspace.tsx:374 | ✅ Implemented |
| Monaco Editor (20+ languages) | IdeEditor.tsx | ✅ Implemented |
| Agent tool: read_file | agent_tools.rs:3298 | ✅ Implemented |
| Agent tool: list_dir | agent_tools.rs:3332 | ✅ Implemented |
| Agent tool: grep | agent_tools.rs:3360 | ✅ Implemented |
| Agent tool: outline_file | agent_tools.rs:3725 | ✅ Implemented |
| Agent tool: search_index | agent_tools.rs:4186 | ✅ Implemented |
| Agent tool: search_concepts | agent_tools.rs:4276 | ✅ Implemented |
| Agent tool: git_status / git_diff | agent_tools.rs:3751 | ✅ Implemented |
| Agent tool: get_diagnostics (cargo + tsc) | agent_tools.rs:3818 | ✅ Implemented |
| Agent tool: agent_note (working memory) | agent_tools.rs:4029 | ✅ Implemented |
| Agent tool: update_project_memory | agent_tools.rs:4250 | ✅ Implemented |
| Agent tool: write_file (governance-gated) | agent_tools.rs:3447 | ✅ Implemented |
| Agent tool: run_command (policy-gated) | agent_tools.rs:3534 | ✅ Implemented |
| Agent tool: define_session_tool | agent_tools.rs:4401 | ✅ Implemented |
| Streaming execution engine | engine.rs:926 | ✅ Implemented |
| Multi-model parallel dispatch | engine.rs | ✅ Implemented |
| Model instance counts (1–8) | models.rs | ✅ Implemented |
| Swarm presets (save/load/delete) | models.rs | ✅ Implemented |
| Orchestrator (read-only, parallel workers) | agent_orchestrator.rs | ✅ Implemented |
| LSP integration (rust-analyzer, tsserver) | lsp_client.rs | ✅ Implemented |
| Code Brain solution cache | code_brain.rs | ✅ Implemented |
| Code Brain Project DNA scan | code_brain.rs | ⏸ Phase 10 — stubbed |
| Code Brain P2P pattern sharing | code_brain.rs | ⏸ Phase 10 — stubbed |
| Governance gate + denylist | engine.rs + agent_tools.rs | ✅ Implemented |
| ARCH-001 command policy engine | agent_tools.rs | ✅ Implemented |
| Audit chain (pre-write hash) | agent_tools.rs | ✅ Implemented |
| Provenance recording | agent_tools.rs | ✅ Implemented |
| Agent memory (lessons + scars) | agent_memory | ✅ Implemented |
| Session working memory | agent_tools.rs:4029 | ✅ Implemented |
| Project memory (.more_ai/project_memory.md) | agent_tools.rs:4250 | ✅ Implemented |
| Session history browser | IdeWorkspace.tsx:1230 | ✅ Implemented |
| Retrospective metrics (sync/momentum) | IdeWorkspace.tsx | ✅ Implemented |
| Plan-First mode | IdeWorkspace.tsx:1133 | ✅ Implemented |
| Conductor mode | IdeWorkspace.tsx:1091 | ✅ Implemented |
| Debate mode (adversarial pair) | IdeWorkspace.tsx:1194 | ✅ Implemented |
| Dynamic module system (agent plugins) | IdeModuleLoader.tsx | ✅ Implemented |
| Workspace indexer | agent_tools.rs | ✅ Implemented |
| Peer presence in file tree | IdeWorkspace.tsx:622 | ✅ Implemented |
| Peer message context injection | IdeWorkspace.tsx | ✅ Implemented |
| Cognitive load alerts (backtrack/diverge) | IdeWorkspace.tsx | ✅ Implemented |
| Domain reliability profiles | IdeWorkspace.tsx | ✅ Implemented |
| Uncertainty tag parsing + callouts | IdeWorkspace.tsx | ✅ Implemented |
| Project temperament injection | agent_tools.rs:1405 | ✅ Implemented |
| DIRECTIVES.md enforcement | agent_tools.rs:1448 | ✅ Implemented |

---

*This document describes the IDE as audited on 2026-06-07 against commit `0befb2f` + working tree on branch `codex-remediation`.*
