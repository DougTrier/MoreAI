# CLI Agent Communication Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Revised:** 2026-05-20 (v0.3 — adapter-pending markers on Copilot, ChatGPT Desktop, AntiGravity)  
**Author:** Doug Trier / Trier OS  
**Status:** Planning  

> **Core thesis:** This is not "just another CLI." It is the execution bus of the platform — a governed intelligence fabric connecting internal agents, external AI applications, peer nodes, local runtimes, and human operators through a single deterministic, auditable command transport system.
>
> The architectural difference between "AI chaos" and "operational intelligence infrastructure" is that everything here is governed, permissioned, auditable, replayable, and revocable.

---

## Table of Contents

1. [Five Trust Domains](#1-five-trust-domains)
2. [Command Protocol & Envelope](#2-command-protocol--envelope)
3. [Governance Pipeline](#3-governance-pipeline)
4. [CLI Execution Mode Toggle](#4-cli-execution-mode-toggle)
5. [Phase 1 — Internal Agent CLI Fabric](#5-phase-1--internal-agent-cli-fabric)
6. [Phase 2 — Human Operator Terminal](#6-phase-2--human-operator-terminal)
7. [Phase 3 — External Desktop App Bridge](#7-phase-3--external-desktop-app-bridge)
8. [Phase 4 — P2P CLI Federation](#8-phase-4--p2p-cli-federation)
9. [Phase 5 — AI Application Mesh](#9-phase-5--ai-application-mesh)
10. [Phase 6 — Governed Autonomous Execution](#10-phase-6--governed-autonomous-execution)
11. [Database Schema](#11-database-schema)
12. [Port Map](#12-port-map)
13. [Build Order](#13-build-order)

---

## 1. Five Trust Domains

The most important architectural decision: **CLI commands do not all carry equal trust.** Each domain has its own transport, authentication model, permission ceiling, and governance requirements.

| Domain | Trust Level | Source | Transport | Auth |
|---|---|---|---|---|
| **Internal** | Highest | More AI agents (in-process) | Tokio mpsc | None — same process |
| **Operator** | High | Human at keyboard | Local socket + terminal binary | Session token |
| **External App** | Medium | Claude Desktop, Copilot, ChatGPT, etc. | WebSocket / MCP / Named Pipe | Auth token + capability profile |
| **P2P** | Conditional | Remote More AI peers | WebRTC DataChannel | Trust signature + governance scope |
| **Federated** | Lowest by default | Remote automation, CI, webhooks | HTTPS + HMAC | Signed webhook payload |

**These domains never share a trust level.** An External App command cannot acquire Internal trust even if authenticated. A P2P command always passes through the local governance gate regardless of the remote peer's trust level.

---

## 2. Command Protocol & Envelope

All five domains use the same JSON command envelope. The `trust_domain` field determines which governance path is taken.

```json
{
  "command_id":    "cmd-uuid-v4",
  "trace_id":      "trace-uuid-v4",
  "session_id":    "session-uuid",
  "source_agent":  "more-ai/swarm",
  "target_agent":  "more-ai/ide",
  "trust_domain":  "internal",
  "intent":        "compile_workspace",
  "command":       "run",
  "flags": {
    "task":        "compile current workspace",
    "timeout_s":   "60"
  },
  "payload":       null,
  "permissions":   ["fs:read", "shell:build"],
  "permission_ceiling": "transactional",
  "governance_hash":    "sha256:...",
  "provenance_sig":     null,
  "timestamp":     "2026-05-20T23:00:00Z",
  "expires_at":    "2026-05-20T23:01:00Z"
}
```

**Field rules:**
- `trace_id` — propagated across all hops; links distributed command chains in the audit log
- `permissions` — explicit list of capability claims; governance layer validates each against the policy
- `permission_ceiling` — hard cap; no downstream hop may exceed this tier
- `provenance_sig` — required for P2P and Federated domains; null is acceptable for Internal and Operator
- `expires_at` — commands older than 60 seconds are rejected (replay protection)

**Response envelope:**
```json
{
  "command_id":  "cmd-uuid-v4",
  "trace_id":    "trace-uuid-v4",
  "status":      "completed",
  "result":      "...",
  "stream":      false,
  "error":       null,
  "audit_entry": "sha256:...",
  "completed_at":"2026-05-20T23:00:01Z"
}
```

---

## 3. Governance Pipeline

Every CLI command — regardless of domain — passes through this pipeline before execution. The pipeline is fail-closed: any stage failure blocks execution entirely.

```
CLI Command Received
        │
        ▼
┌───────────────┐
│  1. Intent    │  Parse command → resolve target → classify intent
│  Resolution   │  (what is this command trying to do?)
└──────┬────────┘
       │
       ▼
┌───────────────┐
│  2. Trust     │  Validate trust_domain, auth token/sig, expiry,
│  Validation   │  replay check (command_id not seen before)
└──────┬────────┘
       │ fail → BLOCKED (trust violation)
       ▼
┌───────────────┐
│  3. Governance│  Load governance folder (~/.more_ai/governance/)
│  Policy Check │  Validate ANTIGRAVITY hash, data boundary policy,
│               │  model trust policy, execution limits
└──────┬────────┘
       │ fail → BLOCKED (policy violation)
       ▼
┌───────────────┐
│  4. Boundary  │  Path-outside-working-directory check
│  Evaluation   │  External resource access check
│               │  Agent skill boundary rules (Internal/External/Destructive)
└──────┬────────┘
       │ fail → BLOCKED (boundary violation)
       ▼
┌───────────────┐
│  5. Risk      │  Consult risk_predictor → RiskLevel (Low/Medium/High/Critical)
│  Scoring      │  Critical → always blocked
│               │  High → requires Approval mode or above
└──────┬────────┘
       │
       ▼
┌───────────────┐
│  6. Approval  │  Check current CLI execution mode (see Section 4)
│  Gate         │  If mode requires approval → surface SkillApprovalDialog
│               │  If mode is LISTEN → reject with "read-only mode"
└──────┬────────┘
       │ denied → BLOCKED (user declined)
       ▼
┌───────────────┐
│  7. Execution │  Dispatch to target handler
│  Dispatch     │  Cancellation token issued (cancellable mid-flight)
└──────┬────────┘
       │
       ▼
┌───────────────┐
│  8. Provenance│  Record to cli_commands table (full envelope + result)
│  Logging      │  Append to audit_chain (SHA-256 hash chain entry)
│               │  Emit trace event to execution_traces
└───────────────┘
```

---

## 4. CLI Execution Mode Toggle

The toggle is not binary. Six operational modes give the user precise control over autonomy level.

| Mode | Code | Behavior |
|---|---|---|
| **OFF** | `off` | CLI Bus fully disabled. All bridges stop, ports close, pipes removed, P2P CLI channel closed. Nothing can send or receive commands. |
| **LISTEN** | `listen` | Receive-only. Commands are logged but not executed. Useful for auditing what agents would do before enabling execution. |
| **APPROVAL** | `approval` | Every command — including Internal — requires user confirmation before execution. Maximum human oversight. |
| **TRUSTED** | `trusted` | Internal and Operator commands execute automatically. External App and P2P commands require approval. |
| **FEDERATED** | `federated` | Internal, Operator, and approved External Apps execute automatically. P2P commands allowed with per-command approval for Destructive/External boundary skills. |
| **FULL AUTO** | `full_auto` | Autonomous execution enabled for all trust domains within configured governance limits. Human still notified; never silently bypassed. |

**Default mode on first enable:** `trusted` — Internal agents work freely, external sources require a tap.

**Settings panel — CLI section:**

```
┌──────────────────────────────────────────────────────────────┐
│  CLI Agent Communication Bus                                 │
│                                                              │
│  Execution Mode:  [ TRUSTED ▾ ]                              │
│  ┌──────────────────────────────────────────────────────┐    │
│  │ OFF · LISTEN · APPROVAL · TRUSTED · FEDERATED · AUTO │    │
│  └──────────────────────────────────────────────────────┘    │
│                                                              │
│  Per-transport:                                              │
│  ├─ Internal Bus           [ ON  ]  always-on when mode≠OFF  │
│  ├─ Operator Terminal      [ ON  ]  Port: 7876 socket        │
│  ├─ Local WebSocket        [ ON  ]  ws://127.0.0.1:7876      │
│  ├─ MCP Server             [ ON  ]  Port: 7875               │
│  ├─ Claude Desktop         [ ON  ]  Connected ●  Mode: Coop  │
│  ├─ Copilot Bridge         [ OFF ]  Not detected             │
│  ├─ ChatGPT Desktop        [ OFF ]  Not detected             │
│  ├─ AntiGravity Desktop    [ OFF ]  Not detected             │
│  ├─ LM Studio              [ OFF ]  Not detected             │
│  ├─ Ollama                 [ ON  ]  Connected ●  Mode: Deleg │
│  ├─ Cursor                 [ OFF ]  Not detected             │
│  └─ P2P CLI                [ ON  ]  2 peers · Mode: Shared   │
│                                                              │
│  Auth Token:  ●●●●●●●●●●●●4f2a       [ Regenerate ]         │
│  Command Log (last 50):               [ View Full Log ]      │
└──────────────────────────────────────────────────────────────┘
```

Mode and per-transport toggles persisted to `app_config` table. Auth token in `keys.db` (ref: `cli_auth_token`).

---

## 5. Phase 1 — Internal Agent CLI Fabric

**Priority: Highest. Everything else builds on this.**

### Purpose

Every subsystem inside More AI (Swarm, Orchestra, IDE, Skills, Knowledge Base, Unified Agent, Browser, Voice, Scheduler, P2P session) can call any other subsystem through a single typed command bus — without hardcoded cross-module calls.

### Architecture

```
Any More AI Agent
        │
        ▼  CLICommand { target: "@more-ai/ide", command: "compile", ... }
┌───────────────────┐
│   CLI Router      │  parse → resolve target → governance pipeline
│   (cli_router.rs) │
└──────┬────────────┘
       │
       ▼
┌───────────────────┐
│ Execution         │  route to registered handler
│ Dispatcher        │
└──────┬────────────┘
       │
  ┌────▼─────────────────────────────────────────────┐
  │  Target Handlers (auto-registered at startup)    │
  │  @more-ai/swarm    → execute_prompt (swarm)      │
  │  @more-ai/ide      → IDE compile/edit commands   │
  │  @more-ai/skills   → run_skill                   │
  │  @more-ai/orchestra→ create_orchestra_run        │
  │  @more-ai/scheduler→ create_scheduled_job        │
  │  @more-ai/unified  → resolve_intent              │
  │  @more-ai/knowledge→ rag_chat                    │
  │  @more-ai/translate→ translate_text              │
  │  @more-ai/browser  → ai_webview commands         │
  │  @more-ai/voice    → voice/tts commands          │
  │  @more-ai/music    → music generation            │
  └──────────────────────────────────────────────────┘
```

### Rust Implementation

**`src-tauri/src/commands/cli_bus.rs`**

```rust
pub struct CLIBusState {
    pub mode:          Arc<RwLock<CLIMode>>,
    pub subscriptions: Mutex<HashMap<String, Vec<mpsc::Sender<CLICommand>>>>,
    pub pending:       Mutex<HashMap<String, oneshot::Sender<CLIResult>>>,
}

pub enum CLIMode { Off, Listen, Approval, Trusted, Federated, FullAuto }

pub struct CLICommand {
    pub command_id:        String,
    pub trace_id:          String,
    pub session_id:        String,
    pub source_agent:      String,
    pub target_agent:      String,
    pub trust_domain:      TrustDomain,
    pub intent:            String,
    pub command:           String,
    pub flags:             HashMap<String, String>,
    pub payload:           Option<String>,
    pub permissions:       Vec<String>,
    pub permission_ceiling:ActionTier,
    pub governance_hash:   String,
    pub provenance_sig:    Option<String>,
    pub timestamp:         DateTime<Utc>,
    pub expires_at:        DateTime<Utc>,
}
```

**Tauri commands registered:**
- `cli_send` — dispatch a CLICommand to a named target
- `cli_subscribe` / `cli_unsubscribe` — register/deregister agent handlers
- `cli_get_log` — paginated audit log
- `cli_get_roster` — all connected targets and their status
- `cli_set_mode` — change execution mode (APPROVAL / TRUSTED / etc.)
- `cli_get_mode` — current mode
- `cli_enable_transport` / `cli_disable_transport` — per-transport toggle
- `cli_get_pending_approvals` — commands waiting for human decision
- `cli_approve` / `cli_deny` — resolve a pending approval

---

## 6. Phase 2 — Human Operator Terminal

**Purpose:** A first-class operator console — not just for developers. Real people managing AI workflows need a command surface that's as natural as a terminal.

### Terminal Binary (`more-ai` CLI)

Ships with the installer. Added to system PATH. Wraps the local WebSocket bridge (port 7876).

```bash
# Status and introspection
more-ai status
more-ai roster
more-ai audit verify
more-ai governance check

# Swarm and workflow
more-ai swarm run "write unit tests for main.rs"
more-ai workflow run nightly-build
more-ai scheduler list

# Agent management
more-ai p2p peers
more-ai p2p connect alice@nostr:pub_key
more-ai browser navigate https://example.com

# Execution control
more-ai mode set trusted
more-ai mode get
more-ai cancel <session_id>
```

### In-App Terminal Panel

A terminal emulator embedded in the IDE workspace — like VS Code's integrated terminal but routing to the CLI Bus instead of the OS shell. Can be toggled via a panel button.

Commands typed here run through the full governance pipeline and stream output back inline. History persisted to `app_config`. Tab-completion for agent targets and command verbs.

---

## 7. Phase 3 — External Desktop App Bridge

> **Integration surface note:** Claude Desktop (7A), LM Studio (7E), Ollama (7F), and the coding tools (7G) have stable, public integration surfaces and will ship on schedule. Copilot (7B), ChatGPT Desktop (7C), and AntiGravity Desktop (7D) are designed but marked **⚠ Adapter Pending** — their public bridge surfaces are limited, undocumented, or subject to change. Those adapters will ship when the vendor provides a reliable external integration mechanism.

### External App Modes

Each external application connection operates in exactly one of four modes. Mode is negotiated during registration and can be changed in Settings.

| Mode | Behavior | Trust domain |
|---|---|---|
| **Passive** | More AI observes outputs from the external app only. No commands sent. Useful for learning from Copilot suggestions. | External (read) |
| **Cooperative** | Bidirectional — More AI and the external app can both send commands to each other with approval gate. | External |
| **Delegated** | The external app may request More AI to execute pre-approved task types. Executes automatically within approved scope. | External |
| **Federated** | The external app becomes a swarm participant — it can receive model routing, execute tasks as a swarm branch, and contribute results back. | External → Internal on approved tasks |

### External Adapter Pattern

Every external app integration is built from the same five components:

```
┌─────────────────────────────────────────────┐
│  External App Adapter                        │
│  ┌──────────┐  Parses app's native format   │
│  │  Parser  │  into CLICommand envelopes    │
│  └─────┬────┘                               │
│        │                                    │
│  ┌─────▼──────────┐  WebSocket / MCP /      │
│  │  Transport     │  Named Pipe / LSP       │
│  │  Adapter       │  adapter per app        │
│  └─────┬──────────┘                         │
│        │                                    │
│  ┌─────▼──────────┐  What this app can do   │
│  │  Capability    │  and what it cannot     │
│  │  Registry      │  (declared, not inferred)│
│  └─────┬──────────┘                         │
│        │                                    │
│  ┌─────▼──────────┐  Trust level, approved  │
│  │  Trust Profile │  command types, mode,   │
│  └─────┬──────────┘  auth token             │
│        │                                    │
│  ┌─────▼──────────┐  `more-ai external      │
│  │  Connector     │   register <app>`       │
│  └────────────────┘                         │
└─────────────────────────────────────────────┘
```

Registration CLI:
```bash
more-ai external register claude-desktop
more-ai external capabilities claude-desktop
more-ai external mode set claude-desktop cooperative
```

---

### 7A — Claude Desktop (MCP Server)

**Transport:** MCP stdio or SSE (port 7875)  
**Default mode:** Cooperative  
**Capability registry:** chat, code-review, knowledge-query, skill-execution, swarm-branch

Auto-configuration: When Claude Desktop detected at `%APPDATA%\Claude\`, More AI offers one-click setup that appends the MCP entry to `claude_desktop_config.json`.

```json
{
  "mcpServers": {
    "more-ai": {
      "url": "http://127.0.0.1:7875/mcp",
      "token": "<cli_auth_token>"
    }
  }
}
```

**MCP tools exposed:**
| Tool | Routes to |
|---|---|
| `more_ai_swarm` | Swarm Mode |
| `more_ai_skill` | Skill execution |
| `more_ai_knowledge` | Knowledge Base RAG query |
| `more_ai_translate` | Translation |
| `more_ai_ide_apply` | Apply code edit to open file |
| `more_ai_cli` | Raw CLI passthrough (Delegated+ only) |

---

### 7B — GitHub Copilot ⚠ Adapter Pending

**Transport:** VS Code Language Server Protocol (port 7877) + extension API  
**Default mode:** Passive → user upgrades to Cooperative  
**Capability registry:** code-suggestion, code-review, inline-completion

> **Status: Adapter Pending Available Bridge Surface.** GitHub Copilot does not currently expose a public API for programmatic integration outside VS Code's extension host. The LSP and extension-API approach requires a companion VS Code extension that GitHub may restrict at any time. The adapter is designed but will only ship when Copilot's external integration surface is stable enough to build against reliably.

More AI registers as a VS Code Language Server. A companion VS Code extension (`more-ai-copilot`) bridges Copilot context into More AI's knowledge base and IDE workspace.

In Passive mode: Copilot suggestions are observed and fed into the Code Brain index.  
In Cooperative mode: `@more-ai code-review` works inside Copilot chat.

Detection: `%USERPROFILE%\.vscode\extensions\github.copilot*`

---

### 7C — ChatGPT Desktop ⚠ Adapter Pending

**Transport:** Windows Named Pipe `\\.\pipe\more-ai-chatgpt`  
**Default mode:** Passive  
**Capability registry:** chat, reasoning, image-analysis

> **Status: Adapter Pending Available Bridge Surface.** ChatGPT Desktop has no public programmatic API. The named-pipe bridge relies on a companion PowerShell script that either injects prompts via clipboard/UI automation or, if OpenAI ships a Desktop App Actions protocol, uses that. Neither integration point is stable. This adapter ships as best-effort; OpenAI may break or formalize the surface at any time.

Settings → CLI → ChatGPT generates `chatgpt-more-ai-bridge.ps1` and places it on the Desktop. User configures it as a system prompt injection or runs it manually.

Future: If OpenAI ships Desktop App Actions, the adapter is updated to use that protocol as the primary transport.

---

### 7D — AntiGravity Desktop ⚠ Adapter Pending

**Transport:** Named Pipe `\\.\pipe\more-ai-antigravity` (Windows) / Unix socket (macOS/Linux)  
**Default mode:** Federated (same-vendor, shared governance)  
**Capability registry:** full — shares the same CLICommand envelope natively

> **Status: Adapter Pending Available Bridge Surface.** AntiGravity Desktop's IPC surface is not yet publicly documented or stable. The architecture is designed for first-party integration once AntiGravity exposes a named-pipe or socket API. This is a same-vendor integration — the CLI envelope will be native rather than translated — but cannot be built until AntiGravity's bridge surface is available.

Deep integrations planned (no translation layer needed):
- Shared `~/.more_ai/governance/` folder → same ANTIGRAVITY compliance hash
- AntiGravity skill definitions importable into More AI Skill Builder
- Model registry read-only sync via the pipe

---

### 7E — LM Studio

**Transport:** Local WebSocket (LM Studio already exposes an OpenAI-compatible REST server)  
**Default mode:** Delegated  
**Capability registry:** local-inference, model-management

More AI treats LM Studio as both an **external app** (CLI bridge for task delegation) and a **model source** (its OpenAI-compat endpoint already works with the existing adapter). The CLI layer adds bidirectional orchestration: More AI can ask LM Studio which models it has loaded and route inference there, and LM Studio can ask More AI to handle tasks that need external APIs.

---

### 7F — Ollama

**Transport:** Ollama REST API (`http://127.0.0.1:11434`) + CLI subprocess  
**Default mode:** Delegated  
**Capability registry:** local-inference, model-pull, model-list

Ollama is already partially integrated (the app has an Ollama toggle). The CLI layer adds:
- `@more-ai/ollama model-pull llama3.2` — pull a model through More AI governance
- `@ollama/inference run` — explicit routing to Ollama for a task
- Status subscription: Ollama model load events surface in the CLI roster

---

### 7G — Cursor / Windsurf / Continue.dev / Aider / Open Interpreter

**Transport:** VS Code extension API (Cursor/Continue.dev/Windsurf) or stdin/stdout subprocess (Aider/Open Interpreter)  
**Default mode:** Cooperative  
**Capability registry:** code-edit, code-generation, agentic-execution (Aider/Open Interpreter)

These are grouped because they share a pattern: they're all AI-augmented coding tools. The adapter for each:

| App | Transport | Key integration |
|---|---|---|
| Cursor | VS Code extension API (same as Copilot) | More AI knowledge as Cursor context |
| Windsurf | VS Code extension API | Bidirectional task delegation |
| Continue.dev | Continue config (`~/.continue/config.json`) | More AI as a Continue context provider |
| Aider | stdin/stdout subprocess bridge | More AI governance wrapping Aider execution |
| Open Interpreter | HTTP API or subprocess | More AI as governance layer for OI; OI as execution engine for More AI agents |

**Open Interpreter is particularly valuable in Federated mode** — OI can execute code in any language on the local machine; More AI provides governance, audit logging, and approval gating that OI lacks natively.

---

## 8. Phase 4 — P2P CLI Federation

**Purpose:** Two or more More AI instances connected via P2P Collaborate can share agent execution, orchestration, model access, workflow state, and distributed swarms.

### P2P Execution Domains

| Domain | What's shared |
|---|---|
| **Shared Swarm** | Distributed swarm branches run on both peers; Conductor on initiating peer merges results |
| **Shared Workspace** | Live collaborative execution — both peers see the same task queue |
| **Shared Compute** | Route inference to peer's VRAM/CPU when local is saturated |
| **Shared Frontier Access** | Route to peer-owned API keys/models the local peer doesn't have |
| **Shared Memory** | Controlled context federation — peer shares relevant knowledge index excerpts |

### P2P Command Requirements

Every P2P CLI command **must** carry all of these fields. Commands missing any field are rejected:

| Field | Purpose |
|---|---|
| `provenance_sig` | Ed25519 signature of the command envelope by the issuing peer's identity key |
| `trust_sig` | Agreed trust signature from the P2P session handshake |
| `governance_scope` | Which governance rules the issuing peer claims to have checked |
| `execution_intent` | Human-readable intent declaration (logged, shown in approval UI) |
| `permission_ceiling` | Hard ceiling — local governance may enforce a lower ceiling but never higher |
| `audit_hash` | SHA-256 of the full command envelope, linked into local audit_chain |

### Trust Negotiation (at P2P invite time)

The invite token now carries a `cli_trust_level` field:

| Level | CLI behavior |
|---|---|
| `observer` | Remote can receive result broadcasts only; cannot issue commands |
| `supervised` | Remote can issue commands; every command requires local approval (default) |
| `shared` | Full bidirectional CLI — both peers pre-approved each other's commands within governance limits |
| `federated` | Remote peer participates as a full swarm node — can receive routing, execute branches, report results |

### P2P CLI Panel (in P2PCollaborateWorkspace)

New panel showing:
- Live command stream between peers (color-coded by direction)
- Current trust level (editable)
- Toggle: Accept incoming CLI commands (yes/no)
- Approval queue for incoming commands in `supervised` mode
- Shared compute status (peer's VRAM/CPU available)

---

## 9. Phase 5 — AI Application Mesh

**This is where the platform becomes the interoperability layer between AI ecosystems.**

The vision: Claude talks to Copilot. Copilot talks to More AI. More AI talks to local Ollama. A P2P peer contributes a swarm branch. A browser agent feeds results to the execution engine. All of it governed, all of it auditable.

### Mesh Routing

The CLI Router gains a **mesh routing table** — a graph of known agents, their capabilities, and their current connectivity. When a command comes in with an unresolved target, the router finds the best available agent:

```
Request: "I need code review"
Router checks mesh:
  → @more-ai/skills: code-review ✓ (local, available)
  → @claude-desktop/chat: code-review ✓ (connected, Cooperative)
  → @peer://alice/skills: code-review ✓ (P2P, supervised)

Select: @more-ai/skills (lowest latency, no external approval needed)
Fallback: @claude-desktop if More AI returns error
```

### Capability Discovery Protocol

When a new agent connects (any transport), it announces its capabilities:

```json
{
  "agent_id":     "claude-desktop-01",
  "label":        "Claude Desktop",
  "transport":    "mcp",
  "capabilities": ["chat", "code-review", "reasoning", "image-analysis"],
  "trust_domain": "external",
  "mode":         "cooperative",
  "latency_ms":   12
}
```

This populates the **CLI Roster** — the live map of all agents across all transports.

### Mesh Topology (example)

```
                    More AI (local)
                    ┌─────────────┐
           ┌────────┤  CLI Router ├────────┐
           │        └──────┬──────┘        │
    MCP    │               │               │ P2P
    ▼               Internal               ▼
Claude Desktop      │                  Peer: Alice
                 Swarm ─ IDE             │
                  │       │           Peer Swarm
                Skills  Knowledge     Peer IDE
                         │
                     Ollama (local)
```

---

## 10. Phase 6 — Governed Autonomous Execution

**The endgame: agents that act autonomously within pre-declared, user-approved boundaries. Not "AI that does things" — AI with a permission contract that can be audited, paused, and rolled back.**

### Execution Contracts

Before any autonomous session, an **Execution Contract** is declared and approved:

```
Contract: nightly-code-review
  Scope: src/ directory
  Allowed actions: read files, run linter, run tests, open GitHub issues
  Forbidden: write files, push git, external HTTP (except GitHub API)
  Duration: 30 minutes max
  Approval: User approved 2026-05-20 23:00
  Revocation: Any time via "more-ai cancel nightly-code-review"
```

This maps directly to the existing `agent_contracts` table (migration 0103). The CLI layer makes contracts the mandatory gateway for FULL AUTO mode.

### Revocation

Every autonomous execution is cancellable:
- From the terminal: `more-ai cancel <session_id>`
- From the Settings → CLI panel: one-click "Stop All"
- From the P2P CLI panel: stop commands to/from a specific peer
- Master mode switch to OFF stops everything instantly

---

## 11. Database Schema

**Migration 0223 — `cli_bus`:**
```sql
CREATE TABLE cli_commands (
    id                TEXT PRIMARY KEY,
    trace_id          TEXT NOT NULL,
    session_id        TEXT NOT NULL,
    from_agent        TEXT NOT NULL,
    target_agent      TEXT NOT NULL,
    trust_domain      TEXT NOT NULL,   -- internal|operator|external|p2p|federated
    intent            TEXT NOT NULL,
    command           TEXT NOT NULL,
    flags_json        TEXT NOT NULL DEFAULT '{}',
    payload           TEXT,
    permissions_json  TEXT NOT NULL DEFAULT '[]',
    permission_ceiling TEXT NOT NULL DEFAULT 'read_only',
    governance_hash   TEXT NOT NULL DEFAULT '',
    provenance_sig    TEXT,
    result            TEXT,
    status            TEXT NOT NULL DEFAULT 'pending',  -- pending|approved|denied|dispatched|completed|error|cancelled
    error_message     TEXT NOT NULL DEFAULT '',
    issued_at         TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_cli_commands_trace  ON cli_commands(trace_id);
CREATE INDEX IF NOT EXISTS idx_cli_commands_session ON cli_commands(session_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_cli_commands_domain  ON cli_commands(trust_domain, issued_at DESC);
```

**Migration 0224 — `cli_roster`:**
```sql
CREATE TABLE cli_roster (
    id                TEXT PRIMARY KEY,
    agent_label       TEXT NOT NULL,
    target_prefix     TEXT NOT NULL UNIQUE,
    transport         TEXT NOT NULL,   -- internal|websocket|mcp|pipe|p2p
    capabilities_json TEXT NOT NULL DEFAULT '[]',
    trust_domain      TEXT NOT NULL,
    mode              TEXT NOT NULL DEFAULT 'passive',
    auth_ref          TEXT,
    host              TEXT NOT NULL DEFAULT '127.0.0.1',
    port              INTEGER,
    online            INTEGER NOT NULL DEFAULT 0,
    latency_ms        INTEGER,
    last_seen_at      TEXT,
    connected_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
```

**Migration 0225 — `cli_integrations`:**
```sql
CREATE TABLE cli_integrations (
    id              TEXT PRIMARY KEY,
    app_name        TEXT NOT NULL UNIQUE,  -- claude-desktop, copilot, chatgpt, etc.
    enabled         INTEGER NOT NULL DEFAULT 0,
    mode            TEXT NOT NULL DEFAULT 'passive',
    transport       TEXT NOT NULL,
    detected        INTEGER NOT NULL DEFAULT 0,
    detection_path  TEXT,
    auth_ref        TEXT,
    last_seen_at    TEXT,
    updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
```

---

## 12. Port Map

| Port | Service | Active when |
|---|---|---|
| 7875 | CLI MCP Server (SSE) | CLI enabled + MCP transport ON |
| 7876 | CLI WebSocket Bridge (Operator + External) | CLI enabled + WebSocket ON |
| 7877 | Copilot / VS Code LSP Bridge | CLI enabled + Copilot transport ON |

Named pipes (Windows):
- `\\.\pipe\more-ai-chatgpt` — ChatGPT Desktop
- `\\.\pipe\more-ai-antigravity` — AntiGravity Desktop
- `\\.\pipe\more-ai-operator` — terminal binary ↔ app

Unix sockets (macOS/Linux):
- `~/.more_ai/sockets/antigravity.sock`
- `~/.more_ai/sockets/operator.sock`

---

## 13. Build Order

| Phase | What | Unlocks |
|---|---|---|
| **1** | Internal Agent CLI Bus (cli_bus.rs, CLIBusState, all internal handlers) | Foundation for all other phases |
| **2** | Human Operator Terminal (WebSocket bridge + terminal binary) | Operator control surface; foundation for external apps |
| **3A** | Claude Desktop MCP Server | Highest external value; MCP is already supported |
| **3E** | LM Studio + Ollama bridges | Already have REST endpoints; adapter is thin |
| **4** | P2P CLI Federation (DataChannel + trust negotiation) | Needs Phase 1; extends existing P2P |
| **3G** | Cursor / Continue.dev / Aider / OI | Higher complexity; deliver after foundation stable |
| **3B** | Copilot LSP Bridge ⚠ | Adapter pending available bridge surface — ship when Copilot's extension API is stable |
| **3C** | ChatGPT Desktop (Named Pipe) ⚠ | Adapter pending available bridge surface — ship if/when OpenAI ships Desktop App Actions |
| **3D** | AntiGravity Desktop bridge ⚠ | Adapter pending available bridge surface — ship when AntiGravity exposes named-pipe API |
| **5** | AI Application Mesh (roster + routing + discovery) | Needs all transports to be meaningful |
| **6** | Governed Autonomous Execution (contracts + FULL AUTO) | Endgame; needs all prior phases |
| **Terminal** | `more-ai` CLI binary | Thin wrapper on WebSocket; deliver with Phase 2 |
| **Browser ext** | Chrome/Edge extension | Separate project; connects via WebSocket |

---

## Most Important Technical Rule

> Never allow raw shell execution, unrestricted external execution, or uncontrolled agent chaining. Every command — no matter the source — must remain governed, permissioned, auditable, replayable, and revocable.

The measure of this system's quality is not how much agents can do. It is how precisely the user can define what they are allowed to do, and how clearly they can see what they did.

---

*CLI Roadmap v0.3 — More AI by Trier OS — 2026-05-20*  
*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*
