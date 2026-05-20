# CLI Agent Communication Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Revised:** 2026-05-20 (v0.5 — Browser Intelligence Infrastructure, Other Integration Surfaces, Integration Security Model)  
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
14. [Phase 7 — Browser Intelligence Infrastructure](#14-phase-7--browser-intelligence-infrastructure)
15. [Phase 8 — Other Integration Surfaces](#15-phase-8--other-integration-surfaces)
16. [Integration Security Model](#16-integration-security-model)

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
│  Live Bridges (real-time transport)                          │
│  ├─ Internal Bus           [ ON  ]  always-on when mode≠OFF  │
│  ├─ Operator Terminal      [ ON  ]  Port: 7876 socket        │
│  ├─ Local WebSocket        [ ON  ]  ws://127.0.0.1:7876      │
│  ├─ MCP Server             [ ON  ]  Port: 7875               │
│  ├─ Claude Desktop         [ ON  ]  Connected ●  Mode: Coop  │
│  ├─ LM Studio              [ OFF ]  Not detected             │
│  ├─ Ollama                 [ ON  ]  Connected ●  Mode: Deleg │
│  └─ P2P CLI                [ ON  ]  2 peers · Mode: Shared   │
│                                                              │
│  Startup Config Injection (rules file, reloaded on launch)   │
│  ├─ GitHub Copilot    [ ON  ]  Rules installed ●             │
│  │  .github/copilot-instructions.md  [ Generate ] [ Remove ] │
│  ├─ ChatGPT Desktop   [ ON  ]  Rules ready (manual paste)    │
│  │  Custom Instructions Pack         [ Generate ] [ Copy  ]  │
│  └─ AntiGravity       [ OFF ]  Not configured                │
│     ~/.more_ai/cli/antigravity-rules.md  [ Generate ]        │
│                                                              │
│  VS Code / Editor Extensions                                 │
│  ├─ Cursor            [ OFF ]  Not detected                  │
│  └─ Continue.dev      [ OFF ]  Not detected                  │
│                                                              │
│  Auth Token:  ●●●●●●●●●●●●4f2a       [ Regenerate ]         │
│  Command Log (last 50):               [ View Full Log ]      │
└──────────────────────────────────────────────────────────────┘
```

**Generate App Rules button** — per-app actions in the Settings panel:

| Action | What it does |
|---|---|
| **Generate Rules** | Writes (or overwrites) the rules file for that app with current CLI mode, capabilities, and auth token |
| **Install Rules** | Places the file at the correct config path for that app |
| **Remove Rules** | Deletes the file and resets the app's CLI registration |
| **Verify Rules** | Reads the installed file and confirms it matches the current CLI config (flags if stale) |
| **Copy** (ChatGPT) | Copies the rules block to clipboard so the user can paste into Custom Instructions |

Rules files are regenerated automatically whenever CLI mode changes, capabilities change, or the auth token rotates.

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

Two integration patterns exist. Every app uses whichever fits its available surface:

| Pattern | How it works | Apps |
|---|---|---|
| **Real-time Bridge** | Live bidirectional transport (MCP / WebSocket / REST) — full command envelope exchange | Claude Desktop, LM Studio, Ollama, Cursor, Continue.dev, Aider, Open Interpreter |
| **Startup Config Injection** | More AI generates a rules file placed in the app's config directory — app loads CLI rules on startup, operates within them without a live bridge | Copilot, ChatGPT Desktop, AntiGravity |

Both patterns go through the full governance pipeline. Startup Config Injection is not a degraded fallback — it is the correct integration surface for apps that load instructions at startup rather than accepting live protocol commands.

### Integration Type Classification

| Integration Type | Best for | Apps |
|---|---|---|
| **Startup rules file** | Repo-based AI agents, workspace-aware tools | Copilot (`.github/copilot-instructions.md`), Cursor, Continue.dev |
| **MCP config injection** | MCP-native clients | Claude Desktop (`claude_desktop_config.json`) |
| **Named pipe / local socket** | Desktop apps without official extension APIs | AntiGravity (future), ChatGPT Desktop (future) |
| **WebSocket bridge** | Operator CLI, external tools that speak HTTP | More AI operator terminal, LM Studio |
| **LSP / extension bridge** | VS Code ecosystem, live suggestion context | Copilot (future), Cursor, Windsurf |
| **Custom instructions export** | Apps with account-level system prompt config | ChatGPT Desktop (copy-paste), any app without writable config |

Each integration uses the type that fits its available surface. Where multiple types are possible, ship the simplest first.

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

### Startup Config Injection Pattern

For apps that load instructions at startup (Copilot, ChatGPT Desktop, AntiGravity), More AI generates a **CLI rules file** and places it in the app's config path. The app picks it up on next launch and operates within the CLI framework without any live bridge.

**Generated file: `more-ai-cli-rules.md`** (content varies per app):

```markdown
# More AI CLI Rules — [App Name]

You are operating as a registered agent in the More AI CLI fabric.

## Your trust domain
External App — Cooperative mode. You may send and receive CLI commands.
Your permission ceiling: transactional. You may never exceed this.

## Command format
When you want to invoke a More AI capability, output a fenced block:
```cli-command
{
  "target_agent": "@more-ai/swarm",
  "intent": "code_review",
  "command": "run",
  "flags": { "task": "<your request here>" }
}
```

## What you may request
- @more-ai/swarm — run a multi-model task
- @more-ai/knowledge — query the knowledge base
- @more-ai/ide — apply a code edit
- @more-ai/translate — translate text

## What you must not do
- Do not request shell execution directly
- Do not request access outside the current working directory
- Do not bypass the approval gate for Destructive or External boundary actions

## Audit
Every command you issue is logged with your agent identity. The user can
review the full log at Settings → CLI → Command Log.
```

More AI's output parser watches for ` ```cli-command ` blocks in the app's responses and routes them through the governance pipeline exactly as if they came from a live bridge.

**Config file placement per app:**

| App | Config path | How loaded |
|---|---|---|
| GitHub Copilot | `.github/copilot-instructions.md` (workspace) or `~/.config/github-copilot/instructions.md` (user) | Copilot loads custom instructions automatically |
| ChatGPT Desktop | `%APPDATA%\ChatGPT\custom_instructions.md` or injected via Settings → Custom Instructions | Loaded as system prompt prefix on startup |
| AntiGravity | `~/.more_ai/cli/antigravity-rules.md` + AntiGravity config hook | Same-vendor config path (defined jointly) |

More AI regenerates and re-places these files whenever CLI rules change (mode change, capability change, token rotation). Detection path checked at startup; one-click setup offered in Settings → CLI.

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

### 7B — GitHub Copilot

**Integration pattern:** Startup Config Injection (primary) + LSP Bridge (future enhancement)  
**Default mode:** Cooperative  
**Capability registry:** code-suggestion, code-review, inline-completion

**Primary: Startup Config Injection**

More AI writes `.github/copilot-instructions.md` in the current workspace (and optionally `~/.config/github-copilot/instructions.md` for user-level scope). Copilot loads custom instructions automatically — no extension, no bridge required.

Once the rules file is in place, Copilot:
- Knows its trust domain and permission ceiling
- Formats CLI command requests as ` ```cli-command ` blocks
- More AI's output parser picks them up and routes through the governance pipeline

Setup (one-click from Settings → CLI → Copilot):
```bash
more-ai external register copilot --pattern startup-config
# writes .github/copilot-instructions.md
# writes ~/.config/github-copilot/instructions.md
```

**Future enhancement: LSP Bridge**

A companion VS Code extension (`more-ai-copilot`) registers as a Language Server on port 7877 for live bidirectional context sync — Copilot suggestions fed into the Code Brain index in real time. This is an enhancement; the config-injection integration ships first and works independently.

Detection: `%USERPROFILE%\.vscode\extensions\github.copilot*`

---

### 7C — ChatGPT Desktop

**Integration pattern:** Startup Config Injection (primary) + Named Pipe (future enhancement)  
**Default mode:** Cooperative  
**Capability registry:** chat, reasoning, image-analysis

**Primary: Startup Config Injection**

ChatGPT Desktop supports Custom Instructions (Settings → Personalization → Custom Instructions) which are prepended to every conversation as a system prompt. More AI generates the CLI rules file and provides a one-click flow that copies it into the Custom Instructions field.

Settings → CLI → ChatGPT Desktop:
- Generates the rules block
- Opens ChatGPT Desktop's Custom Instructions page (deep link)
- User pastes (or More AI can inject via clipboard + UI automation)
- Rules are then persistent across all ChatGPT Desktop sessions

More AI's output parser watches Copilot/ChatGPT response panes for ` ```cli-command ` blocks the same way it does for Copilot.

**Future enhancement: Named Pipe / Desktop App Actions**

If OpenAI ships Desktop App Actions or another programmatic API, the adapter upgrades to a named pipe (`\\.\pipe\more-ai-chatgpt`) for live bidirectional exchange. The config-injection integration is fully functional without it.

---

### 7D — AntiGravity Desktop

**Integration pattern:** Startup Config Injection (primary) + Native Named Pipe (same-vendor, when available)  
**Default mode:** Federated (same-vendor, shared governance)  
**Capability registry:** full — shares the same CLICommand envelope natively

**Primary: Startup Config Injection**

More AI writes `~/.more_ai/cli/antigravity-rules.md` and registers it via AntiGravity's config hook (same-vendor path, defined jointly). AntiGravity loads the rules on startup and operates within the CLI framework natively — no translation layer needed since both apps share the same CLICommand envelope design.

**Native Named Pipe (same-vendor enhancement)**

When AntiGravity exposes its IPC surface, the integration upgrades to a named pipe (`\\.\pipe\more-ai-antigravity` on Windows, `~/.more_ai/sockets/antigravity.sock` on macOS/Linux) for live bidirectional exchange. Because both apps share the same trust architecture and envelope format, the upgrade from config-injection to live bridge is a transport swap — no protocol translation required.

Deep integrations (active once native bridge ships):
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

**Migration 0226 — `browser_governance_profiles`:** (defined inline in Phase 7.2 above)

**Migration 0227 — `browser_session_memory`:** (defined inline in Phase 7.4 above)

---

## 12. Port Map

| Port | Service | Active when |
|---|---|---|
| 7875 | CLI MCP Server (SSE) | CLI enabled + MCP transport ON |
| 7876 | CLI WebSocket Bridge (Operator + External + Browser Extension) | CLI enabled + WebSocket ON |
| 7877 | Copilot / VS Code LSP Bridge | CLI enabled + Copilot LSP transport ON |
| 7878 | Local LLM Browser Proxy (OpenAI-compat) | Phase 7.9 — browser proxy enabled |

Named pipes (Windows):
- `\\.\pipe\more-ai-chatgpt` — ChatGPT Desktop
- `\\.\pipe\more-ai-antigravity` — AntiGravity Desktop
- `\\.\pipe\more-ai-operator` — terminal binary ↔ app

Unix sockets (macOS/Linux):
- `~/.more_ai/sockets/antigravity.sock`
- `~/.more_ai/sockets/operator.sock`

---

## 13. Build Order

| Phase | What | Integration type | Unlocks |
|---|---|---|---|
| **1** | Internal Agent CLI Bus (cli_bus.rs, CLIBusState, all internal handlers) | Internal | Foundation for all other phases |
| **2** | Human Operator Terminal (WebSocket bridge + terminal binary) | WebSocket | Operator control surface; foundation for external apps |
| **3A** | Claude Desktop MCP Server | MCP config injection | Highest external value; MCP already supported |
| **3B-config** | Copilot + ChatGPT Desktop startup rules files + "Generate App Rules" UI | Startup config injection | Ships immediately after Phase 2; no bridge needed |
| **3D-config** | AntiGravity startup rules file | Startup config injection | Same-vendor; thin to implement |
| **3E** | LM Studio + Ollama bridges | WebSocket / REST | Already have REST endpoints; adapter is thin |
| **4** | P2P CLI Federation (DataChannel + trust negotiation) | P2P DataChannel | Needs Phase 1; extends existing P2P |
| **3G** | Cursor / Continue.dev / Aider / OI | Startup rules + LSP/extension | Higher complexity; deliver after foundation stable |
| **3B-lsp** | Copilot LSP Bridge (live context sync) | LSP / VS Code extension | Enhancement over config injection; ships when extension API stable |
| **3C-pipe** | ChatGPT Desktop Named Pipe | Named pipe | Ships if/when OpenAI adds Desktop App Actions |
| **3D-pipe** | AntiGravity Native Named Pipe | Named pipe | Ships when AntiGravity exposes IPC surface |
| **7.1** | Browser Extension (Chrome/Edge) — Passive + Cooperative | WebSocket bridge | Highest browser value; ships after Phase 2 |
| **7.3** | Browser Skill Catalog — navigate, extract, capture, fill | Skill catalog entry | Thin layer on top of extension |
| **7.2** | Browser Governance Profiles (per-domain permission tiers) | DB migration 0226 | Needed before Cooperative/Delegated modes |
| **7.5** | Browser Action Replay (record + replay + simulate) | Browser playbooks | Needs extension + skill catalog |
| **7.7** | Live Context Streaming (page-type parsers) | Extension event push | High value; builds on extension |
| **7.4** | Browser Session Memory | DB migration 0227 | After extension + governance profiles |
| **7.6** | Multi-Browser Mesh (Chrome/Edge/Firefox routing) | CLI roster entries | After extension is stable |
| **7.8** | Browser AI Overlay / Side Panel | Extension side panel | After Cooperative mode stable |
| **7.9** | Local LLM Browser Proxy (port 7878) | OpenAI-compat proxy | Long-term; after mesh routing |
| **8.1** | GitHub + Outlook/Gmail integrations | API + OAuth | High value communication integrations |
| **8.5** | OS integrations (tray, notifications, clipboard) | OS API | Low friction; ships alongside Phase 2 |
| **8.3** | n8n / Zapier webhook bridges | Signed webhook | After Federated trust domain ships |
| **8.2** | Jira / Linear / Notion / Figma | REST API | Mid-term development tool integrations |
| **8.4** | Enterprise systems (ServiceNow, SAP, Salesforce) | REST/OData | Late-stage; enterprise customer milestone |
| **5** | AI Application Mesh (roster + routing + discovery) | All transports | Needs all integrations to be meaningful |
| **6** | Governed Autonomous Execution (contracts + FULL AUTO) | — | Endgame; needs all prior phases |
| **Terminal** | `more-ai` CLI binary | WebSocket wrapper | Thin wrapper; deliver with Phase 2 |

---

## 14. Phase 7 — Browser Intelligence Infrastructure

> The goal is not browser automation. It is turning browsers into governed execution peers, context providers, and agent surfaces inside the CLI fabric.

More AI already has AI WebView (W1+W2) as an embedded governed browser. Phase 7 extends that outward — into the user's real browsers, with a full extension bridge, skill layer, memory layer, governance profiles, and eventually a multi-browser mesh.

### 7.1 — Browser Extension Bridge (Highest Priority)

A Chrome/Edge/Firefox extension that connects to the CLI Bus via local WebSocket. Chromium extensions cover Chrome, Edge, Brave, Arc, Opera, and Vivaldi in a single build.

**Architecture:**
```
Browser Extension (content script + background worker)
        │
        ▼  chrome.runtime.sendMessage → background worker
Background Worker
        │
        ▼  WebSocket ws://127.0.0.1:7876/browser (CLI auth token)
CLI Bus
        │
        ▼  governance pipeline
More AI agents / skills / swarm
```

**What the extension can see (content script):**
- Current URL, page title, document metadata
- Selected text
- Visible code blocks, tables, structured data
- Form metadata (field names, labels — never values unless explicitly approved)
- Page load events, navigation events
- Clipboard (read with permission prompt; write on agent request)

**What the extension can do (on agent instruction, governed):**
- Navigate to a URL
- Extract structured content from a page
- Fill form fields (Transactional tier, approval required)
- Open new tabs
- Capture a screenshot
- Inject an overlay / notification into the page
- Read current authentication context (cookies/headers — governed, audit logged)

**Extension manifest permissions (minimum viable):**
```json
{
  "permissions": ["activeTab", "storage", "notifications", "sidePanel"],
  "optional_permissions": ["tabs", "history", "bookmarks"],
  "host_permissions": [],
  "content_security_policy": {
    "extension_pages": "script-src 'self'; object-src 'self'"
  }
}
```
`<all_urls>` is never declared. Per-site access requested at runtime only.

**Modes:**
| Mode | Behavior |
|---|---|
| **Passive** | Extension observes and sends context to More AI. No commands executed. |
| **Cooperative** | More AI can suggest actions; user confirms in the sidebar panel. |
| **Delegated** | Pre-approved action types execute automatically within governance. |
| **Governed Auto** | Full browser skill execution within declared Execution Contract. |

---

### 7.2 — Browser Governance Profiles

Per-domain permission tiers — the browser equivalent of the CLI trust domain system.

```sql
-- Migration 0226 — browser_governance_profiles
CREATE TABLE browser_governance_profiles (
    id              TEXT PRIMARY KEY,
    domain_pattern  TEXT NOT NULL UNIQUE,   -- e.g. "*.github.com", "banking.example.com"
    mode            TEXT NOT NULL DEFAULT 'listen',  -- listen|read_only|cooperative|approval|governed
    permission_ceiling TEXT NOT NULL DEFAULT 'read_only',
    note            TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
```

**Default profiles shipped out of the box:**

| Domain Pattern | Default Mode | Reason |
|---|---|---|
| `*.bank*`, `*.financ*`, `*.paypal.com` | `listen` | Financial — observe only, never act |
| `*.github.com`, `*.gitlab.com` | `cooperative` | Dev workflow — bidirectional approved |
| `localhost`, `127.*` | `governed` | Local dev — full CLI fabric access |
| `*.jira.*`, `*.atlassian.net` | `cooperative` | Tickets — read/write with approval |
| `*.twitter.com`, `*.x.com`, `*.facebook.com` | `listen` | Social — passive only |
| `*.openai.com`, `*.anthropic.com`, `*.huggingface.co` | `cooperative` | AI tooling — bidirectional |
| Unknown | `listen` | Default safe: observe, never act |

Profiles are editable in Settings → CLI → Browser Governance. The extension enforces locally; More AI enforces at the CLI bus gate.

---

### 7.3 — Browser Skill Injection

Browser actions become first-class skills in the swarm skill catalog.

**Built-in browser skills:**

| Skill | Permission tier | What it does |
|---|---|---|
| `browser.navigate` | Interactive | Navigate to URL in governed browser |
| `browser.extract` | ReadOnly | Extract structured content from current page |
| `browser.extract_table` | ReadOnly | Pull all tables from a page as JSON |
| `browser.compare` | ReadOnly | Diff two pages or two states of one page |
| `browser.fill_form` | Transactional | Fill form fields (approval required) |
| `browser.capture` | ReadOnly | Screenshot + metadata |
| `browser.monitor` | ReadOnly | Watch a URL for changes, emit event on diff |
| `browser.watch_dom` | ReadOnly | Watch a CSS selector for mutations |
| `browser.wait_for` | ReadOnly | Wait until a condition is met, then continue |
| `browser.knowledge_extract` | ReadOnly | Convert page content into a knowledge base entry |

These live in the existing Skill Catalog (migration 0220) under `category: browser`. Swarm agents can call them the same way they call any other skill.

---

### 7.4 — Browser Session Memory

The browser is the richest source of workflow context in the system. Most AI tools discard it immediately.

More AI keeps a **browser intelligence layer** — a structured log of what the user does in the browser, queryable by agents.

**What is tracked (opt-in per domain):**
- URLs visited, page titles, visit timestamps
- Content extracted during sessions
- Forms encountered and their field schema (never values)
- Navigation sequences that recur (workflow patterns)
- Research trails (URL graph per task)

**What is never tracked:**
- Form values, passwords, credit card fields
- Content on `listen`-mode domains
- Any domain the user has explicitly excluded

**Agents can query:**
```
@more-ai/browser recent-context        → last 10 pages
@more-ai/browser research-trail        → URL graph for current task
@more-ai/browser workflow-patterns     → recurring action sequences
@more-ai/browser suggest-context       → proactive context injection
```

**Migration 0227 — `browser_session_memory`:**
```sql
CREATE TABLE browser_session_memory (
    id              TEXT PRIMARY KEY,
    domain          TEXT NOT NULL,
    url             TEXT NOT NULL,
    title           TEXT NOT NULL DEFAULT '',
    content_summary TEXT NOT NULL DEFAULT '',
    content_json    TEXT NOT NULL DEFAULT '{}',
    governance_mode TEXT NOT NULL,
    visited_at      TEXT NOT NULL DEFAULT (datetime('now')),
    session_id      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_bsm_domain ON browser_session_memory(domain, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_bsm_session ON browser_session_memory(session_id, visited_at DESC);
```

---

### 7.5 — Browser Action Replay (Browser Playbooks)

Record a browser workflow once. Replay it — governed, audited, diffable.

```bash
more-ai browser record payroll-workflow
# user performs workflow in browser
more-ai browser record stop

more-ai browser replay payroll-workflow
more-ai browser diff payroll-workflow  # compare recorded vs current page state
more-ai browser simulate jira-ticket-closeout  # dry run without executing actions
```

Recordings stored in `app_config` as JSON action sequences. Each step: `{ action, target_selector, value, domain, timestamp, screenshot_hash }`. Replay passes through the full governance pipeline — every action requires the same approvals as if a human issued it.

---

### 7.6 — Multi-Browser Mesh

Each browser instance (or profile) becomes a node in the AI mesh, with a declared role.

| Browser / Profile | Suggested role |
|---|---|
| Chrome (personal) | Authenticated personal workflows |
| Edge | Microsoft 365, Copilot, enterprise portals |
| Firefox | Research (isolated, no auth context) |
| Brave | Isolated automation (no cookies shared) |
| WebView2 (embedded) | Governed execution inside More AI |

The CLI Router sees each browser as a target — `@browser/chrome`, `@browser/edge`, `@browser/firefox` — and can route tasks to the most appropriate one based on the domain governance profile and authentication context.

---

### 7.7 — Live Context Streaming

Instead of copy-pasting content into an agent, the browser streams structured context automatically when a page loads.

When the extension detects a page on a `cooperative`+ domain, it extracts and pushes:

```json
{
  "event": "page_loaded",
  "url": "https://github.com/org/repo/pull/123",
  "type": "github_pr",
  "entities": {
    "repo": "org/repo",
    "pr_number": 123,
    "title": "...",
    "branch": "feature/...",
    "files_changed": 4,
    "status": "open"
  }
}
```

More AI's context parser recognizes the page type and pre-loads relevant swarm context — without the user typing anything.

**Recognized page types (built-in parsers):**
GitHub PR · GitHub Issue · Jira Ticket · Linear Issue · Confluence Page · StackOverflow Question · npm Package · Rust Crate (docs.rs) · HuggingFace Model Card · OpenRouter Model Page · Any page with `article`, `main`, or schema.org markup

---

### 7.8 — Browser AI Overlay / Side Panel

A Chrome/Edge Side Panel (or floating overlay) showing:
- Current page context extracted
- Active swarm tasks related to this page
- Pending approvals from browser skills
- Suggested actions ("This PR has 4 merge conflicts — run swarm review?")
- Research trail for the current task
- CLI mode indicator + quick-toggle

Side panel is injected via the extension's `sidePanel` API — no content script injection on the page itself.

---

### 7.9 — Local LLM Browser Proxy

Long-term: instead of browser AI extensions hitting external APIs directly, they route through More AI.

```
Browser Extension (Copilot/ChatGPT extension/etc.)
        ↓
More AI Local Proxy (port 7878, OpenAI-compatible)
        ↓
Governance + routing
        ↓
Selected model (local Ollama / LM Studio / API)
```

Every AI call made from the browser passes through governance, gets logged to the audit chain, and can be routed to a local model instead of an external API. This is the privacy-first endgame for browser AI.

---

## 15. Phase 8 — Other Integration Surfaces

> Not "More AI" — "More Integrations." Every surface the user works on is a potential agent context provider, execution target, or knowledge source.

### 8.1 — Communication & Calendar

| App | Integration type | What agents can do |
|---|---|---|
| **Outlook / Exchange** | Microsoft Graph API | Read emails (context), draft replies, create calendar events, read meeting context |
| **Gmail** | Gmail API (OAuth, keys.db) | Same as Outlook; trigger swarm from email content |
| **Slack** | Slack API + WebSocket | Read channels (context), post summaries, create tasks from messages |
| **Microsoft Teams** | Teams API | Same as Slack; meeting transcripts as context |
| **Outlook Calendar** | Microsoft Graph | Read schedule, create events, block time for agentic tasks |
| **Google Calendar** | Google Calendar API | Same as Outlook Calendar |

All communication integrations default to **ReadOnly** (context only). Write actions (send email, post message, create event) require **Transactional** tier and approval gate.

---

### 8.2 — Development & Project Tools

| App | Integration type | What agents can do |
|---|---|---|
| **GitHub** | GitHub API + OAuth | Read PRs/issues (already done), create issues, post review comments (governed) |
| **GitLab** | GitLab API | Same scope as GitHub |
| **Jira** | Jira REST API | Read tickets as context, create/update tickets (Transactional) |
| **Linear** | Linear API | Same as Jira; Linear's API is cleaner |
| **Figma** | Figma API | Read design context, extract component names, sync design tokens to codebase |
| **Postman / Insomnia** | Collection import | Import API collections into the Knowledge Base as structured schemas |
| **Confluence** | Confluence API | Search + extract knowledge base entries from company wikis |
| **Notion** | Notion API | Pages as knowledge sources; write meeting notes (Transactional) |

---

### 8.3 — Workflow Automation Bridges

| Platform | Integration type | Purpose |
|---|---|---|
| **n8n** | REST API + webhook | Trigger More AI workflows from n8n; trigger n8n workflows from More AI CLI |
| **Zapier** | Webhook (Zap → More AI) | External triggers into the CLI bus via signed webhook |
| **Make (Integromat)** | Webhook + HTTP module | Same as Zapier |
| **Power Automate** | HTTP connector | Microsoft ecosystem entry point |

These are all **Federated** trust domain — signed webhook payload, HMAC verified at the CLI gate.

**Example:** n8n detects a new Jira ticket → fires webhook to More AI → More AI swarm triages it → creates a GitHub issue → notifies via Slack. Fully governed, fully logged.

---

### 8.4 — Enterprise Systems

| System | Integration | Trust domain |
|---|---|---|
| **ServiceNow** | REST API | Operator — read incident context, create changes (Transactional) |
| **Salesforce** | Salesforce API | Operator — read CRM context, governed write |
| **SAP** | OData / BAPI REST | Operator — read plant data, feed Digital Twin (Phase 35) |
| **Active Directory / Entra ID** | LDAP / Graph API | ReadOnly — user/group context for governance policy |
| **SharePoint** | Microsoft Graph | Knowledge source — document libraries as RAG corpus |

---

### 8.5 — Local OS Integrations

| Integration | What it does |
|---|---|
| **Windows Notification Center** | More AI surfaces agent approvals and task completions as native Windows toasts |
| **System Tray** | CLI mode indicator (colored icon), quick-toggle, pending approval count |
| **File System Watcher (extended)** | Already exists — extended to emit CLI bus events when watched files change |
| **Clipboard Monitor** | Opt-in: watch clipboard for code/data, offer swarm actions inline |
| **Process Monitor** | Watch specified processes; emit CLI event on crash/high CPU/memory threshold |
| **Windows Registry / WMI** | Read system/hardware context for governance policies and Digital Twin (Phase 35) |
| **PowerShell Runspace** | `@more-ai/powershell` as a governed skill target — all PS commands through governance gate |

---

### 8.6 — Data & Analytics

| Integration | Purpose |
|---|---|
| **SQLite / PostgreSQL / MySQL** | `@more-ai/db` skill target — governed read/write with schema awareness |
| **REST API catalog** | Import OpenAPI specs → Knowledge Base → agents can call any catalogued API |
| **Prometheus / Grafana** | Metrics stream as agent context; alert conditions trigger CLI bus events |
| **Elasticsearch / OpenSearch** | External knowledge corpus via search API |
| **CSV / Excel via Doc Extractor** | Already exists (Doc Extractor workspace) — extended as a CLI skill |
| **MQTT / OPC-UA** | Industrial sensor streams as CLI bus events (feeds Phase 35 Digital Twin) |

---

### 8.7 — Integration Registry

All integrations — browser, communication, dev tools, enterprise, OS — are registered in the CLI roster (`cli_roster` table, migration 0224) with:
- `transport` type
- `capabilities_json`
- `trust_domain`
- `mode`
- `online` status

One unified view in **Settings → CLI → All Integrations**:

```
┌──────────────────────────────────────────────────────────────┐
│  All Integrations                                            │
│  [ Search... ]           [ + Add Integration ]              │
│                                                              │
│  Browser                                                     │
│  ├─ Chrome Extension     [ ON  ]  Passive  ● 3 tabs active  │
│  ├─ Edge Extension       [ ON  ]  Cooperative               │
│  └─ WebView2 (embedded)  [ ON  ]  Governed                  │
│                                                              │
│  Communication                                               │
│  ├─ Outlook              [ ON  ]  ReadOnly ● Connected       │
│  ├─ Slack                [ OFF ]  Not configured             │
│  └─ Teams                [ OFF ]  Not configured             │
│                                                              │
│  Development                                                 │
│  ├─ GitHub               [ ON  ]  Cooperative ● Connected   │
│  ├─ Jira                 [ OFF ]  Not configured             │
│  └─ Linear               [ OFF ]  Not configured             │
│                                                              │
│  Automation                                                  │
│  ├─ n8n                  [ OFF ]  Not configured             │
│  └─ Zapier               [ OFF ]  Not configured             │
│                                                              │
│  OS                                                          │
│  ├─ Notifications        [ ON  ]  Active                     │
│  ├─ System Tray          [ ON  ]  Active                     │
│  └─ Clipboard Monitor    [ OFF ]  Opt-in                     │
└──────────────────────────────────────────────────────────────┘
```

---

## 16. Integration Security Model

Every integration — browser extension, external app, API, webhook, OS bridge — passes through the same security gates. Security is not per-integration; it is a property of the CLI bus itself.

### Token Security

| Token type | Storage | Rotation |
|---|---|---|
| CLI auth token (extension ↔ app) | `keys.db` (AES-256-GCM) | On-demand + auto-rotate every 30 days |
| Integration API keys (GitHub, Slack, etc.) | `keys.db` | User-managed; rotation reminder at 90 days |
| HMAC signing key (webhooks) | `keys.db` | Per-integration; rotated on compromise |
| P2P identity key (Ed25519) | `keys.db` | Persistent; rotatable via Settings |

CLI auth token is **never written to a config file in plaintext**. External app config files (e.g. `copilot-instructions.md`) receive only a non-secret reference string; the actual token is presented only in the Settings panel.

### Browser Extension Security

- WebSocket server listens on `127.0.0.1` only — never `0.0.0.0`
- `Origin` header of every WebSocket connection is validated: only `chrome-extension://` origins accepted
- Extension ID is allowlisted — connections from unknown extension IDs rejected
- Content scripts run in isolated world — no access to page JavaScript context
- `<all_urls>` manifest permission is never declared; per-site access requested at runtime
- All extension→app messages carry the CLI auth token; unsigned messages rejected
- Extension storage uses `chrome.storage.local` (not `sync`) — data never leaves device

### Command Envelope Security

| Property | How enforced |
|---|---|
| Replay protection | `command_id` stored on receipt; duplicate IDs rejected |
| Expiry | `expires_at` checked; commands older than 60s rejected |
| Permission ceiling | Never elevated by any downstream handler |
| Trust domain isolation | Internal commands cannot be issued by External domain; enforced at routing |
| Provenance signature | Required for P2P and Federated; verified before governance pipeline |
| Audit chain | Every dispatched command appended to SHA-256 hash chain (Phase 37 infrastructure) |

### External API Security

- All outbound API calls use TLS 1.2+ (enforced by `reqwest` with `danger_accept_invalid_certs = false`)
- OAuth tokens stored in `keys.db`, never in `app_config` or environment variables
- Webhook payloads verified with HMAC-SHA256 before acceptance
- Rate limiting: 60 inbound commands/minute per trust domain (configurable)
- Failed auth attempts logged to audit chain; 5 failures in 60s blocks the source for 10 minutes

### Capability Minimization

Every integration declares exactly what it can do in the capability registry. Agents can only request capabilities the integration has declared. An integration that declared `read-only` capabilities **cannot** be instructed to write — the governance layer enforces this before dispatch, not after.

> The rule: every integration is maximally restricted by default. Access is granted incrementally, not revoked after the fact.

---

## Most Important Technical Rule

> Never allow raw shell execution, unrestricted external execution, or uncontrolled agent chaining. Every command — no matter the source — must remain governed, permissioned, auditable, replayable, and revocable.

The measure of this system's quality is not how much agents can do. It is how precisely the user can define what they are allowed to do, and how clearly they can see what they did.

---

*CLI Roadmap v0.5 — More AI by Trier OS — 2026-05-20*  
*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*
