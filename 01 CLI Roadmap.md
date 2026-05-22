# CLI Agent Communication Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Revised:** 2026-05-21 (v2.1 — Phase 10 Swarm Observatory specced and built: 7 read-only query commands, conductor tree, budget heatmap, bottleneck analysis, audit timeline, live summary)  
**Author:** Doug Trier / Trier OS  
**Status:** 🏁 CLOSED AND ARCHIVED — All buildable phases complete. 3 phases remain blocked on external vendors (3B-lsp, 3C-pipe, 3D-pipe). 4 deferred hardening gaps migrated to `03 Intelligence Roadmap.md` v1.3 (G8 → I0; G5/G6/G7 → I-P2P).

> **Archived copy:** `Archive/01 CLI Roadmap.md`  
> **Deferred gaps now in:** `03 Intelligence Roadmap.md` — I0 Wiring Map (G8) and I-P2P section (G5, G6, G7)

### ✅ Build Checkpoints

| Phase | Status | Shipped |
|---|---|---|
| **1** — Internal Agent CLI Fabric | ✅ **DONE** | `cli_bus.rs`, migrations 0223–0225, wired to lib.rs, 13 Tauri commands |
| **MVP** — `@more-ai/ide compile_workspace` vertical slice | ✅ **DONE** | `cargo build` handler in cli_bus, full governance pipeline proven |
| **2** — Human Operator Terminal | ✅ **DONE** | `cli_operator.rs` (WS on port 7876), `more-ai` CLI binary, 5 Tauri commands |
| **6B** — Command Simulator | ✅ **DONE** | `cli_simulator.rs`, migration 0233, 4 Tauri commands, 7-field output, FULL AUTO gate live |
| **3A** — More AI MCP Server | ✅ **DONE** | `mcp_server.rs`, HTTP port 7875, 6 MCP tools, Claude Desktop + Cursor config injection, auto-start on launch |
| **3B-config** — Copilot + ChatGPT startup rules | ✅ **DONE** | `cli_config_inject.rs`, 6 Tauri commands, Copilot workspace + user scope, ChatGPT staging, AntiGravity (3D), auto-regenerate on mode change |
| **3C** — External Context Broker | ✅ **DONE** | `context_broker.rs`, migration 0238, 6 Tauri commands, `more_ai_context` MCP tool (7th tool), TTL + revoke, crash-ready state persistence |
| **4** — P2P CLI Federation | ✅ **DONE** | `p2p_cli_federation.rs`, migrations 0239–0241, 11 Tauri commands, 4 trust levels, approval queue, audit-hash provenance, CLI Bus bridge |
| **5** — AI Application Mesh | ✅ **DONE** | `mesh_router.rs`, migration 0242, 8 Tauri cmds, 12 internal agents seeded, three-level fallback routing |
| **6** — Governed Autonomous Execution | ✅ **DONE** | `execution_contracts.rs`, migration 0243, 7 Tauri cmds, FULL AUTO two-gate (Simulator + Contract) |
| **9** — Conductor Mode | ✅ **DONE** | `conductor_mode.rs`, migrations 0244–0246, 15 Tauri cmds, swarm-bound, audit-out chain, depth-4 hierarchy |
| **7** — Browser Intelligence | ✅ **DONE** | `browser_cli.rs`, migrations 0247–0249, 25 Tauri cmds, browser mesh, governance profiles, playbooks, LLM proxy |
| **8** — Integration Surfaces (+ 3E + 3G) | ✅ **DONE** | `integration_surfaces.rs`, migration 0250, 11 Tauri cmds, 30+ integrations seeded, HMAC webhooks, IDE config injection |
| **9B** — Hardware-Adaptive Fractal Swarm Governance | ✅ **DONE** | Signed capability envelopes, hardware-adaptive ceilings, heartbeat leases, cascading abort, role types, recursive budget propagation, audit artifacts — migrations 0251–0253, 9 Tauri cmds |
| **9C** — Swarm Fault Recovery System | ✅ **DONE** | 4 gap closures + health report + session healing + checkpoints — migration 0254, 6 Tauri cmds |
| **10** — Swarm Observatory | ✅ **DONE** | 7 read-only query commands — conductor tree, agent lineage, budget heatmap, execution DAG, audit timeline, bottleneck analysis, live summary; `swarm_observatory.rs`, no new migrations |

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
10A. [Phase 6B — Command Simulator](#10a-phase-6b--command-simulator)
11. [Database Schema](#11-database-schema)
12. [Port Map](#12-port-map)
13. [Build Order](#13-build-order)
14. [Phase 7 — Browser Intelligence Infrastructure](#14-phase-7--browser-intelligence-infrastructure)
15. [Phase 8 — Other Integration Surfaces](#15-phase-8--other-integration-surfaces)
16. [Integration Security Model](#16-integration-security-model)
17. [Phase 9 — Conductor Mode: Orchestrator-Worker IDE](#17-phase-9--conductor-mode-orchestrator-worker-ide)
18. [Phase 9B — Hardware-Adaptive Fractal Swarm Governance](#18-phase-9b--hardware-adaptive-fractal-swarm-governance)
19. [Phase 9C — Swarm Fault Recovery System](#19-phase-9c--swarm-fault-recovery-system)
20. [Phase 10 — Swarm Observatory](#20-phase-10--swarm-observatory)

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

### 7A — More AI MCP Server

**Transport:** MCP stdio or SSE (port 7875)  
**Default mode:** Cooperative  
**Capability registry:** chat, code-review, knowledge-query, skill-execution, swarm-branch

More AI runs a local MCP server on port 7875 that any MCP-compatible client can connect to — Claude Desktop, Cursor, custom agents, or anything else that speaks the MCP protocol. More AI offers one-click setup for detected clients:

- **Claude Desktop:** auto-appends the MCP entry to `%APPDATA%\Claude\claude_desktop_config.json`
- **Cursor:** auto-appends to `.cursor/mcp.json` in the active workspace
- **Manual:** Settings → CLI → MCP Server shows the connection string for any other client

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

### 7D-X — External Context Broker (Phase 3C)

> External desktop agents get almost the same working picture as internal agents — but through a permission-filtered, trust-scoped context packet, not raw app state.

**The paradigm shift:** Once every AI desktop app (Claude Desktop, Copilot, ChatGPT, Cursor, Windsurf) connects to the CLI fabric, the three-tier swarm becomes real:

```
CLI Desktop AI Agent Swarm  (free/flat-rate cognition lanes)
         ↕
Online AI Agent Swarm       (high-power reasoning lanes)
         ↕
Local AI Agent Swarm        (private/cheap execution lanes)
         ↕
More AI                     (governance / router / memory / orchestrator)
```

The cost structure: desktop agents handle planning/review/context; online APIs handle reasoning; local models handle private execution. More AI stays the source of truth and the execution authority.

**The Context Broker is what makes this real.** Without it, external agents get your intent but not your operational context — they're flying blind compared to internal agents. The broker closes that gap with trust.

```
Internal Agent State
        │
        ▼
Context Broker
  ├── collect  — workspace, roadmap, task list, file reservations, audit excerpts
  ├── compress — distill to token budget
  ├── redact   — strip API keys, secrets, personal data
  ├── filter   — apply trust-domain permission filter (External cannot see Internal-only state)
  ├── package  — structured ContextPacket JSON
  ├── log      — what was shared, with which agent identity, at what time
  └── expire   — packet TTL (default: 30 min, configurable)
        │
        ▼
External Agent receives:
  current roadmap excerpt
  active task + acceptance criteria
  allowed CLI commands for this session
  capability profile (what this agent may request)
  recent errors (if relevant to task)
  file reservations (what not to touch)
  governance constraints summary
  handoff format instructions
```

**Context packet structure:**
```json
{
  "packet_id":     "uuid",
  "issued_to":     "copilot@workspace",
  "trust_domain":  "external",
  "expires_at":    "2026-05-21T10:30:00Z",
  "task": {
    "title":              "Implement CLI command simulator",
    "role":               "Reviewer — propose patches only",
    "scope":              ["src-tauri/src/commands/cli_bus.rs"],
    "acceptance_criteria": ["..."],
    "known_constraints":  ["No new crate dependencies", "Governance fail-closed"]
  },
  "workspace": {
    "project":        "More AI by Trier OS",
    "active_files":   ["..."],
    "file_reservations": ["..."],
    "current_errors": []
  },
  "roadmap_excerpt":    "...",
  "allowed_actions":    ["review", "suggest_patch", "request_cli_command"],
  "forbidden_actions":  ["write_files_directly", "shell_exec"],
  "handoff_format":     "Return cli-command block or markdown review",
  "governance_hash":    "sha256:..."
}
```

**CLI command:**
```bash
more-ai context export --scope current-task --target claude-desktop
more-ai context export --scope workspace --target copilot --ttl 60
```

**MCP tool (Phase 3A gains a 7th tool):**
The MCP server exposes `more_ai_context` — external MCP clients can pull the current context packet on demand:
```json
{ "name": "more_ai_context", "arguments": { "scope": "current-task" } }
```

**What each external agent sees vs. what they don't:**

| Context item | Internal agents | External agents |
|---|---|---|
| Active task + scope | ✓ full | ✓ permission-filtered |
| File contents | ✓ direct read | ✓ excerpt (declared scope only) |
| Roadmap | ✓ full | ✓ current phase excerpt |
| API keys | ✓ via key_store | ✗ never |
| Memory.db | ✓ direct | ✗ never |
| Audit log | ✓ full | ✓ recent relevant entries only |
| Other agents' outputs | ✓ in-process | ✗ unless explicitly shared |
| Governance hash | ✓ | ✓ |
| File reservations | ✓ | ✓ (so they know what not to touch) |

**External agents never acquire Internal trust.** The packet gives them operational context — not authority. Every action they propose still routes through the governance pipeline.

**Implementation:** `commands/context_broker.rs` — builds on `context_bus.rs` (I0 wiring) with a new external serialization + TTL layer. Target: `@more-ai/context`. Migration 0238: `context_packets` table (id, issued_to, scope, packet_json, expires_at, revoked).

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
- Current trust level (editable inline)
- Toggle: Accept incoming CLI commands (yes/no)
- Approval queue for incoming commands in `supervised` mode
- Shared compute status (peer's VRAM/CPU available)

---

### Command Envelope (Wire Format)

The `P2pCliCommandEnvelope` is the JSON structure sent between peers. All six provenance fields are required:

```json
{
  "command_id":          "cmd-uuid-v4",
  "peer_id":             "peer-uuid",
  "command":             "compile_workspace",
  "target_agent":        "@more-ai/ide",
  "flags_json":          "{}",
  "execution_intent":    "Compile workspace to verify all modules compile clean",
  "permission_ceiling":  "execute_governed",
  "provenance_sig":      "local:sha256-of-cmd-id-and-timestamp",
  "trust_sig":           "sha256-of-peer-id-and-session",
  "governance_scope":    "local:governance_pipeline:v1",
  "audit_hash":          "sha256-of-all-above-fields",
  "issued_at":           "2026-05-21T14:30:00Z"
}
```

Any field missing → command rejected before reaching governance gate.  
`audit_hash` must equal `sha256(command_id|peer_id|command|target_agent|execution_intent|permission_ceiling|provenance_sig|trust_sig|governance_scope|issued_at)` — tampering is detectable.

---

### Governance Pipeline for Inbound Commands

```
P2P command arrives
      ↓
1. Validate all 6 provenance fields present
      ↓
2. Verify audit_hash (tamper detection)
      ↓
3. Look up peer's trust config + cli_enabled flag
      ↓
4. Check inbound permission_ceiling ≤ configured ceiling for this peer
      ↓
5. Route by trust level:
   observer   → reject (observers cannot issue commands)
   supervised → write to p2p_cli_approvals queue → return queued_for_approval
   shared     → dispatch through local CLI Bus → return completed/failed
   federated  → dispatch through local CLI Bus + register swarm participation
      ↓
6. Log full command to p2p_cli_commands (all directions, all outcomes)
```

---

### Approval Queue (Supervised Mode)

When a peer's trust level is `supervised`, every inbound command lands in the approval queue before execution:

```
┌──────────────────────────────────────────────────────┐
│  P2P Approval Queue               2 pending          │
│                                                      │
│  ┌──────────────────────────────────────────────┐    │
│  │ From: Alice's More AI (supervised)           │    │
│  │ Command: compile_workspace                   │    │
│  │ Target: @more-ai/ide                         │    │
│  │ Intent: Verify Phase 4 compiles clean        │    │
│  │ Ceiling: execute_governed                    │    │
│  │ Governance: local:governance_pipeline:v1     │    │
│  │ Hash: a7f3c2e1... ✓                          │    │
│  │                                              │    │
│  │  [ Approve ]           [ Reject ]            │    │
│  └──────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────┘
```

After approval, the command routes through the local CLI Bus governance pipeline identically to any internal command — the approval is the trust gate, not a bypass of it.

---

### Database Schema (Phase 4)

**Migration 0239** — Extends `p2p_peers` with CLI trust columns:
```sql
ALTER TABLE p2p_peers ADD COLUMN cli_trust_level TEXT NOT NULL DEFAULT 'supervised';
ALTER TABLE p2p_peers ADD COLUMN cli_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE p2p_peers ADD COLUMN cli_permission_ceiling TEXT NOT NULL DEFAULT 'read_only';
ALTER TABLE p2p_peers ADD COLUMN cli_governance_scope TEXT NOT NULL DEFAULT 'local';
ALTER TABLE p2p_peers ADD COLUMN cli_trust_set_at TEXT;
```

**Migration 0240** — `p2p_cli_commands` table:
```sql
CREATE TABLE p2p_cli_commands (
    id TEXT PRIMARY KEY, peer_id TEXT NOT NULL,
    direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
    trust_level TEXT NOT NULL DEFAULT 'supervised',
    trust_domain TEXT NOT NULL DEFAULT 'p2p',
    command TEXT NOT NULL, target_agent TEXT NOT NULL, intent TEXT NOT NULL,
    -- Six mandatory provenance fields
    provenance_sig TEXT NOT NULL, trust_sig TEXT NOT NULL,
    governance_scope TEXT NOT NULL, execution_intent TEXT NOT NULL,
    permission_ceiling TEXT NOT NULL, audit_hash TEXT NOT NULL,
    -- Execution state
    status TEXT NOT NULL DEFAULT 'pending', result TEXT,
    error_message TEXT NOT NULL DEFAULT '',
    approval_id TEXT,  -- FK to p2p_cli_approvals if supervised
    local_cmd_id TEXT, -- FK to cli_commands when dispatched locally
    issued_at TEXT NOT NULL, resolved_at TEXT
);
```

**Migration 0241** — `p2p_cli_approvals` table (supervised mode queue):
```sql
CREATE TABLE p2p_cli_approvals (
    id TEXT PRIMARY KEY,
    p2p_cmd_id TEXT NOT NULL REFERENCES p2p_cli_commands(id) ON DELETE CASCADE,
    peer_id TEXT NOT NULL, peer_label TEXT NOT NULL,
    command TEXT NOT NULL, target_agent TEXT NOT NULL,
    execution_intent TEXT NOT NULL, permission_ceiling TEXT NOT NULL,
    governance_scope TEXT NOT NULL, audit_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    rejection_reason TEXT NOT NULL DEFAULT '',
    reviewed_at TEXT, received_at TEXT NOT NULL
);
```

---

### Tauri Commands (Phase 4)

| Command | Purpose |
|---|---|
| `p2p_cli_set_trust` | Set trust level + permission ceiling for a peer |
| `p2p_cli_get_trust` | Get trust config for a specific peer |
| `p2p_cli_list_peers` | List CLI trust config for all known P2P peers |
| `p2p_cli_receive` | Receive an inbound P2P CLI command envelope — full provenance + trust gating |
| `p2p_cli_approve` | Approve a queued command (supervised mode) → dispatches to local CLI Bus |
| `p2p_cli_reject` | Reject a queued command with reason |
| `p2p_cli_list_approvals` | List all pending approvals (supervised mode queue) |
| `p2p_cli_send` | Send a governed CLI command to a connected peer |
| `p2p_cli_list_commands` | Command history for a peer (or all peers) |
| `p2p_cli_compute_status` | Local compute availability for federated routing |
| `p2p_cli_build_envelope` | Build and preview a command envelope before sending |

**Implementation:** `commands/p2p_cli_federation.rs` — migrations 0239–0241

---

## 9. Phase 5 — AI Application Mesh ✅ DONE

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

## 10. Phase 6 — Governed Autonomous Execution ✅ DONE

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

## 10A. Phase 6B — Command Simulator

> **"Before anything executes, the user should be able to click Simulate Command."**  
> — Identified through adversarial review. FULL AUTO mode is not enabled until Command Simulator is complete.

### Why This Matters

The CLI Bus can dispatch to six trust domains, eight phase targets, and 40+ workers in Conductor Mode. Without simulation, the user has no way to know what a command will actually touch before it runs. The Command Simulator turns every command from an opaque action into a transparent, reviewable decision — making FULL AUTO safe enough to enable.

This is not a new feature. All the infrastructure already exists: `plan_simulation`, `risk_predictor`, `preflight_reports`, and `replay_sandbox`. Phase 6B is the wiring that exposes them through the CLI surface.

### Simulate Button

Appears in three places:
1. **Approval Dialog** — next to Approve/Deny on every pending command in APPROVAL mode
2. **Conductor Mode Panel** — above the Send button when composing a directive to a worker
3. **Operator Terminal** — `--simulate` flag on any `more-ai` CLI invocation

### Simulation Output Panel

```
┌─────────────────────────────────────────────────────────────────────┐
│  ◉ Command Simulation                             [×] Close         │
│                                                                     │
│  Command:    @more-ai/ide  compile_workspace                        │
│  Issuer:     Conductor (Orchestrator-1 / claude-opus-4-7)           │
│  Target:     Worker-3 (deepseek-v4-pro)                             │
│                                                                     │
│  ┌─── Impact ──────────────────────────────────────────────────┐   │
│  │  Files touched (read):   src/**, Cargo.toml, tauri.conf.json│   │
│  │  Files touched (write):  none                               │   │
│  │  Shell commands:         cargo build (read + build only)    │   │
│  │  External requests:      none                               │   │
│  │  Estimated duration:     45–90 seconds                      │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
│  ┌─── Permissions ─────────────────────────────────────────────┐   │
│  │  Requested:     fs:read, shell:build                        │   │
│  │  Granted by contract:  ✓ fs:read    ✓ shell:build           │   │
│  │  Ceiling:       transactional                               │   │
│  │  Blocked:       fs:write (not in contract scope)            │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
│  ┌─── Risk Assessment ─────────────────────────────────────────┐   │
│  │  Risk Score:    LOW  ●                                      │   │
│  │  Rollback:      ✓ Available (no writes; nothing to undo)    │   │
│  │  Approval gate: Not required (TRUSTED mode, internal src)   │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
│  ┌─── Audit Chain Preview ─────────────────────────────────────┐   │
│  │  cmd-abc123  →  compile_workspace  →  Worker-3              │   │
│  │  trace-xyz   →  conductor_session_01                        │   │
│  │  hash chain entry will be appended to model_scores.db       │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
│  [ Run Command ]    [ Deny ]    [ Edit & Re-Simulate ]             │
└─────────────────────────────────────────────────────────────────────┘
```

### Seven Output Fields

| Field | Source | What it shows |
|---|---|---|
| **Files touched** | `preflight_reports` | Read vs. write, exact paths resolved from flags |
| **Shell commands** | `plan_simulation` | Exact shell invocations with sanitized args |
| **External requests** | `boundary_evaluator` | Any HTTP/WebSocket/DNS calls the command will make |
| **Estimated duration** | `plan_simulation` historical median | p50 runtime from past runs of same command+target |
| **Permissions** | Contract diff engine | Requested vs. granted vs. blocked — any gap surfaced as a warning |
| **Risk score** | `risk_predictor` | LOW/MEDIUM/HIGH/CRITICAL with the factors that drove the score |
| **Rollback available** | Write-operation tracker | "No writes = trivially rollback" / "writes = snapshot available" |

### Existing Infrastructure Wire-Up

| Simulator field | Existing component | File |
|---|---|---|
| Files touched | Derived from command flags/payload; stored in `cli_simulations.files_read_json` / `files_write_json` | `src-tauri/src/commands/cli_simulator.rs` (migration 0233) |
| Shell commands | Derived from command intent; stored in `cli_simulations.shell_cmds_json` | `src-tauri/src/commands/cli_simulator.rs` (migration 0233) |
| Risk score | `risk_predictor` scoring engine | `src-tauri/src/commands/risk_predictor.rs` |
| Audit chain preview | `audit_chain` table + `model_scores.db` hash chain | `src-tauri/src/commands/audit_chain.rs` |
| Rollback | `replay_sandbox` snapshot system | `src-tauri/src/commands/execution_replay.rs` |

Phase 6B adds one new table:

**Migration 0233 — `cli_simulations`:**
```sql
CREATE TABLE cli_simulations (
    id               TEXT PRIMARY KEY,
    command_id       TEXT NOT NULL,
    trace_id         TEXT NOT NULL,
    session_id       TEXT NOT NULL,
    target_agent     TEXT NOT NULL,
    intent           TEXT NOT NULL,
    files_read_json  TEXT NOT NULL DEFAULT '[]',
    files_write_json TEXT NOT NULL DEFAULT '[]',
    shell_cmds_json  TEXT NOT NULL DEFAULT '[]',
    ext_requests_json TEXT NOT NULL DEFAULT '[]',
    permissions_json TEXT NOT NULL DEFAULT '{}',
    risk_score       TEXT NOT NULL DEFAULT 'low',
    rollback_avail   INTEGER NOT NULL DEFAULT 1,
    est_duration_ms  INTEGER,
    audit_preview    TEXT,
    result_action    TEXT,   -- run|deny|edited
    simulated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cli_sim_command ON cli_simulations(command_id);
CREATE INDEX IF NOT EXISTS idx_cli_sim_trace   ON cli_simulations(trace_id);
```

### Hard Rule: Simulator Precedes FULL AUTO

The `cli_set_mode(FullAuto)` Tauri command performs a preflight check:

```rust
if mode == CLIMode::FullAuto {
    let sim_ready = db::cli_simulator_ready(&pool).await?;
    if !sim_ready {
        return Err(AppError::GovernanceBlock(
            "Command Simulator must be active before enabling FULL AUTO mode".into()
        ));
    }
}
```

`cli_simulator_ready` returns `true` only when:
1. At least one `cli_simulations` row exists (simulator has been exercised)
2. The `preflight_reports` table has at least one entry for the current session
3. An active `agent_contracts` row exists covering the intended command scope

If any condition is false, the mode toggle fails with a visible error in the Settings panel.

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

**Migration 0247 — `browser_governance_profiles`:** (defined inline in Phase 7.2 above)

**Migration 0248 — `browser_session_memory`:** (defined inline in Phase 7.4 above)

**Migration 0249 — `browser_playbooks`:** (defined inline in Phase 7.5 above)

**Migration 0250 — `cli_integrations` extensions + 30+ integration seeds:** (defined inline in Phase 8 above)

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

> **Adversarial review principle applied:** Build the smallest vertical slice that validates the entire pipeline end-to-end before adding breadth. Every phase that follows is additive — not corrective.

### ★ MVP Vertical Slice — First Working Thing

Before Phase 2 ships, this slice must be demonstrable:

```
┌──────────────────────────────────────────────────────────────────┐
│  MVP Vertical Slice — "The whole pipe in one command"            │
│                                                                  │
│  1. Internal CLI Bus (Phase 1) is running                        │
│  2. User types in the Operator Terminal:                         │
│                                                                  │
│       more-ai send @more-ai/ide compile_workspace                │
│                                                                  │
│  3. Command envelope created, trace_id assigned                  │
│  4. Governance pipeline runs (all 8 stages)                      │
│  5. Risk scored LOW → no approval required (TRUSTED mode)        │
│  6. Dispatched to @more-ai/ide handler                           │
│  7. cargo build runs → success                                   │
│  8. Audit log entry written to cli_commands + audit_chain        │
│  9. Terminal shows: ✓ compile_workspace [completed] 47s          │
│                      └─ trace: abc123  audit: sha256:…           │
│                                                                  │
│  If this works — the entire CLI fabric is proven.                │
│  Everything else is breadth.                                     │
└──────────────────────────────────────────────────────────────────┘
```

First command target: `@more-ai/ide compile_workspace`  
Why: zero external dependencies, tests the full governance path, produces a real observable artifact (build output).

---

### Full Build Sequence

| Phase | What | Integration type | Hard dependency | Unlocks |
|---|---|---|---|---|
| **1** ✅ | Internal Agent CLI Bus (cli_bus.rs, CLIBusState, all internal handlers) | Internal | None — first brick | Foundation for all other phases |
| **MVP** ✅ | Operator Terminal → `compile_workspace` → governance → audit log | Internal + WebSocket | Phase 1 | Validation that the whole pipe works |
| **2** ✅ | Human Operator Terminal (WebSocket bridge + terminal binary) | WebSocket | Phase 1 + MVP | Operator control surface; foundation for external apps |
| **6B** ✅ | Command Simulator (preflight panel, 7-field output, Simulate button) | Internal | Phase 1 + plan_simulation | Required before FULL AUTO; safer Conductor Mode |
| **3A** ✅ | More AI MCP Server | MCP config injection | Phase 2 | Highest external value; any MCP client can connect |
| **3B-config** ✅ | Copilot + ChatGPT Desktop startup rules files + AntiGravity (3D) | Startup config injection | Phase 2 | Ships immediately after Phase 2; no bridge needed |
| **3C** ✅ | External Context Broker — permission-filtered context packets for desktop agents | CLI Bus + context_bus | Phase 3A + 3B | Makes every external agent a useful swarm participant |
| **3E** ✅ | LM Studio + Ollama bridges | WebSocket / REST | Phase 2 | Already have REST endpoints; adapter is thin |
| **4** ✅ | P2P CLI Federation (DataChannel + trust negotiation) | P2P DataChannel | Phase 1 | Needs Phase 1; extends existing P2P |
| **3G** ✅ | Cursor / Continue.dev / Aider / OI | Startup rules + LSP/extension | Phase 2 | Higher complexity; deliver after foundation stable |
| **3B-lsp** | Copilot LSP Bridge (live context sync) | LSP / VS Code extension | Phase 3G | Enhancement over config injection; ships when extension API stable |
| **3C-pipe** | ChatGPT Desktop Named Pipe | Named pipe | Phase 3B-config | Ships if/when OpenAI adds Desktop App Actions |
| **3D-pipe** | AntiGravity Native Named Pipe | Named pipe | Phase 3D-config | Ships when AntiGravity exposes IPC surface |
| **7.1** ✅ | Browser Extension (Chrome/Edge) — Passive + Cooperative | WebSocket bridge | Phase 2 | Highest browser value; ships after Phase 2 |
| **7.3** ✅ | Browser Skill Catalog — navigate, extract, capture, fill | Skill catalog entry | Phase 7.1 | Thin layer on top of extension |
| **7.2** ✅ | Browser Governance Profiles (per-domain permission tiers) | DB migration 0247 | Phase 7.1 | Needed before Cooperative/Delegated modes |
| **7.5** ✅ | Browser Action Replay (record + replay + simulate) | Browser playbooks | Phase 7.2 + 7.3 | Needs extension + skill catalog |
| **7.7** ✅ | Live Context Streaming (page-type parsers) | Extension event push | Phase 7.1 | High value; builds on extension |
| **7.4** ✅ | Browser Session Memory | DB migration 0248 | Phase 7.1 + 7.2 | After extension + governance profiles |
| **7.6** ✅ | Multi-Browser Mesh (Chrome/Edge/Firefox routing) | CLI roster entries | Phase 7.1 | After extension is stable |
| **7.8** | Browser AI Overlay / Side Panel | Extension side panel only — no Rust backend | Phase 7.2 | Extension-only; not blocked by this backend |
| **7.9** ✅ | Local LLM Browser Proxy (port 7878) | OpenAI-compat proxy config | Phase 7.6 | Config surface + enable/disable wired |
| **8.1** ✅ | GitHub + Outlook/Gmail integrations | API + OAuth | Phase 2 | High value communication integrations |
| **8.5** ✅ | OS integrations (tray, notifications, clipboard) | OS API | Phase 2 | Low friction; ships alongside Phase 2 |
| **8.3** ✅ | n8n / Zapier webhook bridges | Signed webhook + HMAC | Phase 4 | After Federated trust domain ships |
| **8.2** ✅ | Jira / Linear / Notion / Figma | REST API | Phase 3E | Mid-term development tool integrations |
| **8.4** ✅ | Enterprise systems (ServiceNow, SAP, Salesforce) | REST/OData | Phase 5 | Late-stage; enterprise customer milestone |
| **5** ✅ | AI Application Mesh (roster + routing + discovery) | All transports | Phases 3A–3G + 4 | Needs all integrations to be meaningful |
| **6** ✅ | Governed Autonomous Execution (contracts + FULL AUTO) | — | Phase 6B (Simulator) | Endgame; simulator is the gate, not optional |
| **Terminal** ✅ | `more-ai` CLI binary | WebSocket wrapper | Phase 2 | Thin wrapper; deliver with Phase 2 |
| **9** ✅ | Conductor Mode — Orchestrator-Worker IDE | Internal CLI Bus + IDE panel | Phases 1, 6, 6B + `file_reservation` + `patch_gate` | Capstone; Simulator required before Conductor FULL AUTO allowed |

---

## 14. Phase 7 — Browser Intelligence Infrastructure ✅ DONE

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
-- Migration 0247 — browser_governance_profiles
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

**Migration 0248 — `browser_session_memory`:**
```sql
CREATE TABLE browser_session_memory (
    id              TEXT PRIMARY KEY,
    domain          TEXT NOT NULL,
    url             TEXT NOT NULL,
    title           TEXT NOT NULL DEFAULT '',
    page_type       TEXT NOT NULL DEFAULT 'unknown',
    -- github_pr | github_issue | jira_ticket | linear_issue |
    -- confluence_page | stackoverflow | npm_package | rust_crate |
    -- hf_model | article | generic
    content_summary TEXT NOT NULL DEFAULT '',
    content_json    TEXT NOT NULL DEFAULT '{}',
    governance_mode TEXT NOT NULL DEFAULT 'cooperative',
    session_id      TEXT NOT NULL DEFAULT '',
    visited_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bsm_domain     ON browser_session_memory(domain, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_bsm_session    ON browser_session_memory(session_id, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_bsm_page_type  ON browser_session_memory(page_type, visited_at DESC);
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

## 15. Phase 8 — Other Integration Surfaces ✅ DONE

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

## 17. Phase 9 — Conductor Mode: Orchestrator-Worker IDE ✅ DONE

> **Core thesis: Orchestrate our way in. Audit our way out.**

The delegation tree grows top-down — Master assigns Sub-Orchestrators, Sub-Orchestrators spawn Workers, Workers execute. Then the verification tree collapses bottom-up — Workers complete, their Sub-Orchestrator audits them, the tier above audits that Sub-Orchestrator's approval, the Master audits everything, then the human gets the final gate. The same tree. Opposite directions. Every node accountable to the node above it.

```
          IN (delegation)                    OUT (audit)
          ───────────────                    ────────────
Master    ──assigns──►  Sub-Orch A     Sub-Orch A  ◄──approves──  Master
                           │                 │
Sub-Orch A ──assigns──►  Workers      Workers ──complete──►  Sub-Orch A
```

This is the feature that turns More AI from a parallel suggestion tool into a **coordinated multi-model build system**. It is the capstone of the CLI Roadmap — everything in Phases 1–8 is infrastructure that Phase 9 exposes as a usable IDE surface.

---

### Core Design Rules (Non-Negotiable)

| Rule | Why |
|---|---|
| **Orchestrator is code-blind** | It coordinates; it does not build. It issues CLI commands to Workers and reads their status. It never claims a file reservation, never calls `ide:apply_edit`, never issues `fs:write`. Enforced at the CLI Bus governance layer — not just a UI convention. |
| **Agent assignment lives in the panel** | Not in Swarm settings. Not in Model Registry. The user assigns models to roles directly inside the Conductor dual-panel window, inline, with free-text role labels. |
| **Separate from Swarm Mode** | Swarm = broadcast the same prompt to N models simultaneously (parallel responses, user synthesizes). Conductor = one Orchestrator directing N Workers with distinct lanes (coordinated execution, Orchestrator synthesizes). Both features exist and serve different jobs. |
| **Workers own their lanes** | Each Worker declares a role (e.g. "Rust Backend", "TypeScript UI"). Workers in different lanes do not interfere. The `file_reservation` system enforces this at the data layer. |

---

### Swarm-Bound Architecture

**The Conductor has no model list of its own.** It reads directly from the active Swarm configuration. This is not a convenience — it is the architectural rule that keeps cost control, key management, and model selection in one place.

```
User clicks "Open Conductor"
  ↓
Read:  swarm_configurations (active Swarm config)
       system_profiles      (hardware scan + selected cost tier)
       api_catalog + models (confirmed keys + performance_rank)
       can_orchestrate flag (per model)
  ↓
Filter by cost tier:
  Cheap    → cost_tier IN ('cheap', 'free')   + local models
  Mid      → cost_tier IN ('cheap','mid')
  High-End → all tiers available
  ↓
Auto-propose:
  Highest performance_rank + can_orchestrate = 1  →  Orchestrator slot
  Remaining models (sorted by performance_rank)   →  Worker slots
  ↓
User reviews layout, overrides any slot if desired, then runs
```

If the user hasn't added a model to their Swarm, it does not appear in Conductor. Period. The Swarm button and manual model additions remain the single entry point for model selection across the entire platform.

---

### Tier-Aware Role Assignment

| Tier | Orchestrator Auto-Pick | Worker Pool | Hierarchical Spawning |
|---|---|---|---|
| **High-End** | Claude Opus 4.7, o3, Gemini 3.5 Flash, DeepSeek V4 Pro | Any model in Swarm | ✅ Full — up to depth 4 |
| **Mid** | Claude Sonnet 4.6, Gemini 2.5 Pro, GPT-4.1, Grok 3 | Mid + Cheap models | ✅ Up to depth 2 |
| **Cheap** | Claude Haiku 4.5, DeepSeek V4 Flash, Llama 3.3 70B (Groq) | Cheap/free models only | ❌ Flat only — no sub-orchestrators |

**Cheap tier flat-only rule:** Sub-orchestrator spawning costs tokens at every level of the hierarchy. At cheap tier the user is explicitly optimizing for cost — hierarchical overhead would defeat the purpose. Flat orchestration with up to 8 workers is the ceiling.

---

### Current Orchestrator-Capable Models (from your active catalog)

These are the models in your `api_catalog` that carry `can_orchestrate = 1`. The list is seeded from the catalog — not hardcoded in the Conductor.

| Model | Provider | Cost Tier | Orchestrator Grade |
|---|---|---|---|
| Claude Opus 4.7 | Anthropic | Premium | ⭐ Master Orch — best complex coordination |
| Claude Sonnet 4.6 | Anthropic | Mid | ⭐ Master or Sub-Orch |
| Claude Sonnet 4.5 | Anthropic | Mid | Sub-Orch or Worker |
| Claude Haiku 4.5 | Anthropic | Cheap | Light Orch (cheap tier only) |
| o3 | OpenAI | Premium | ⭐ Master Orch — strong reasoning |
| o4-mini | OpenAI | Cheap | Light Orch |
| GPT-4.1 | OpenAI | Mid | Sub-Orch or Worker |
| GPT-4o | OpenAI | Mid | Sub-Orch or Worker |
| Gemini 3.5 Flash | Google | Mid | ⭐ Sub-Orch — fastest agentic model, beats Gemini 3.1 Pro on coding |
| Gemini 3 Flash Preview | Google | Mid | Sub-Orch — built specifically for agentic + tool-use |
| Gemini 2.5 Pro | Google | Premium | Master or Sub-Orch |
| Gemini 2.5 Flash | Google | Mid | Sub-Orch or Worker |
| DeepSeek V4 Pro | DeepSeek | Mid | ⭐ Sub-Orch — 1M context, 75% discount active |
| DeepSeek V4 Flash | DeepSeek | Cheap | Light Orch (cheap tier) |
| Grok 3 | xAI | Mid | Sub-Orch or Worker |
| Mistral Large | Mistral | Mid | Sub-Orch or Worker |
| Llama 3.3 70B (Groq) | Groq | Cheap | Light Orch — very fast inference |
| Owl Alpha (OpenRouter) | OpenRouter | Mid | Sub-Orch — built specifically for agentic workloads |

**Worker-only models** (no `can_orchestrate` — used as execution workers only):
GPT-4.1 Mini, GPT-4o Mini, Gemini 2.5 Flash-Lite, Gemini 2.0 Flash, Grok 3 Mini, Mistral Small, DeepSeek R1 70B (Groq)

---

### Dual-Panel Layout

```
┌──────────────────────────────────┬─────────────────────────────────────┐
│  Panel A — Conductor             │  Panel B — Worker Feed              │
│  ──────────────────              │  ─────────────                      │
│  [Conductor Profile: Full ▾]     │  [ View: All ▾ ]  [ Filter: Active ]│
│  [Assign Agents ▾]               │                                     │
│                                  │  ┌───────────────────────────────┐  │
│  You: Build Voice Studio         │  │ 🔵 Claude [Rust Backend]       │  │
│       Gate 13.2                  │  │ Writing: rvc_trainer.rs        │  │
│                                  │  │ Files reserved: 3              │  │
│  Orch: Analyzing. Assigning:     │  │ Status: In progress            │  │
│  • Claude → rvc_trainer.rs       │  └───────────────────────────────┘  │
│  • GPT → RvcTrainingPanel.tsx    │  ┌───────────────────────────────┐  │
│  • DeepSeek → rvc_server.py      │  │ 🟡 GPT [TypeScript UI]         │  │
│  • Gemini → Review pass          │  │ Waiting on Claude migration    │  │
│                                  │  │ Status: Blocked (by design)    │  │
│  [ Proceed ]  [ Edit Plan ]      │  └───────────────────────────────┘  │
│                                  │  ┌───────────────────────────────┐  │
│  Orch: → Claude: own             │  │ 🟢 DeepSeek [Python Servers]   │  │
│  rvc_trainer.rs. Reserve now.    │  │ Writing: rvc_server.py         │  │
│  → GPT: hold until migration     │  │ Status: In progress            │  │
│  ships. → DeepSeek: own          │  └───────────────────────────────┘  │
│  rvc_server.py.                  │  ┌───────────────────────────────┐  │
│                                  │  │ 🔵 Gemini [Review]             │  │
│  [ All Workers ]  [ Stop ]       │  │ Waiting for others to complete │  │
│                                  │  │ Status: Ready                  │  │
└──────────────────────────────────┴─────────────────────────────────────┘
```

---

### Agent Assignment Panel

Clicking **[Assign Agents ▾]** opens an inline drawer at the top of Panel A:

```
┌────────────────────────────────────────────────────┐
│  Conductor Agents                        [+ Add]   │
│                                                    │
│  Orchestrator (exactly 1)                          │
│  ┌──────────────────────────────────────────────┐  │
│  │  Claude Sonnet 4.6     [Orchestrator]  [×]   │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│  Workers                                           │
│  ┌──────────────────────────────────────────────┐  │
│  │  Claude Opus 4.7       [Rust Backend]  [×]   │  │
│  │  GPT-5.5               [TypeScript UI] [×]   │  │
│  │  DeepSeek 4 Pro        [Python Servers][×]   │  │
│  │  Gemini 3.1 Pro        [Review]        [×]   │  │
│  └──────────────────────────────────────────────┘  │
│                                                    │
│  [ + Add Worker ]          [ Save as Profile... ]  │
└────────────────────────────────────────────────────┘
```

**Rules:**
- Orchestrator slot accepts exactly one model — must have `can_orchestrate = 1`
- Worker slots are populated from the active Swarm configuration only — no model outside the Swarm appears here
- Cost tier filter is applied before the panel opens — models outside the selected tier are dimmed and unselectable
- Role labels are free-text — the user names each lane
- Worker count is unlimited within the active Swarm (see scale section below)
- Saved as a named **Conductor Profile** — reloaded instantly on future sessions
- **[Auto-Assign]** button proposes the optimal layout based on `performance_rank` + `can_orchestrate` + cost tier — user can override any slot

---

### Orchestrator Hard Constraints (CLI Bus Enforcement)

These are not UI guidelines — they are enforced at the CLI Bus governance layer. The Orchestrator's trust profile is registered at session creation with these capabilities blocked:

| Capability | Orchestrator | Worker |
|---|---|---|
| `file_reservation` claim | ❌ Blocked | ✅ Allowed |
| `fs:write` permission | ❌ Blocked | ✅ Allowed (within lane) |
| `ide:apply_edit` command | ❌ Blocked | ✅ Allowed |
| `shell:exec` command | ❌ Blocked | ✅ Allowed (governed) |
| `cli_send` to Workers | ✅ Core capability | ✅ Can send to Orchestrator |
| `ide:file_status` (read-only) | ✅ Allowed | ✅ Allowed |
| `intent_log` read (all workers) | ✅ Allowed | Own entries only |
| `@more-ai/swarm` (sub-swarm) | ✅ Allowed | ✅ Allowed |

The Orchestrator knows *what* every worker is doing. It can read their `intent_log` entries and `conductor_events`. It cannot do any of it itself.

---

### Worker Reporting Flow

Workers report back through two channels — the existing `intent_log` and a new `conductor_events` stream:

```
Worker accepts a task from Orchestrator
  │
  ├─→ Writes intent_log: status='about_to_do', about_to_do_json={action, file, ...}
  │     (existing governance infrastructure — no new work)
  │
  ├─→ Claims file_reservation for each file it will touch
  │     (existing file_reservation.rs — no new work)
  │
  ├─→ Executes via patch_gate (diff-only writes)
  │
  ├─→ Emits conductor_event: { event_type='task_done', file, handoff_to, notes }
  │
  └─→ Releases file_reservation
        Orchestrator sees event in Panel B
        Orchestrator decides: signal next Worker, or request review pass
```

---

### Can the Orchestrator Handle 40 Agents?

**Flat orchestration — practical limits:**

| Workers | Status | Why |
|---|---|---|
| 1–8 | ✅ Ideal | Full state fits comfortably in Orchestrator context; decision latency low |
| 9–15 | ⚠️ Manageable | Context overhead grows; minor coordination lag |
| 16–25 | ⚠️ Strained | Orchestrator tracks too much state; dependency graph gets complex |
| 26–40 | ❌ Not recommended flat | Context window pressure; coordination decisions slow and error-prone |

**The answer for 40 agents: hierarchical orchestration.**

```
User
  └─→ Master Orchestrator (1 model — user talks to this one)
          │
          ├─→ Sub-Orchestrator: Backend Team
          │       ├─→ Worker: Rust commands
          │       ├─→ Worker: Database / migrations
          │       ├─→ Worker: API handlers
          │       └─→ Worker: Unit tests
          │
          ├─→ Sub-Orchestrator: Frontend Team
          │       ├─→ Worker: React components
          │       ├─→ Worker: CSS / styles
          │       ├─→ Worker: TypeScript types
          │       └─→ Worker: i18n strings
          │
          ├─→ Sub-Orchestrator: Python Servers
          │       ├─→ Worker: Voice server
          │       ├─→ Worker: Music server
          │       └─→ Worker: Translation server
          │
          └─→ Sub-Orchestrator: Quality
                  ├─→ Worker: Security audit
                  ├─→ Worker: Performance review
                  └─→ Worker: Documentation
```

**Math:** 1 Master + 4 Sub-Orchestrators + 15 Workers = 20 agents.  
Scale each sub-team to 10 workers → **1 + 4 + 40 = 45 agents total.**

**Why this works:** The Master Orchestrator coordinates 4 sub-orchestrators — trivially easy. Each sub-orchestrator coordinates 10 workers — well within context limits. Coordination complexity stays bounded at every level. Failure in one sub-team doesn't cascade to others.

**Panel B in hierarchical mode** shows a two-level view:
- Top level: sub-orchestrator team cards (Backend, Frontend, Servers, Quality)
- Expand any card: individual worker feeds for that team
- Master Orchestrator reads sub-orchestrator summaries, not raw worker events directly

---

### The Audit-Out Chain

When the last worker in a sub-team completes, the Orchestrator that spawned them automatically transitions from **coordinator** to **auditor**. This is not a separate mode — it is the natural second half of the Orchestrator's role.

```
All workers complete
      ↓
Sub-Orchestrator enters Audit Phase
  Reads: intent_log (what each worker declared before acting)
  Reads: patch_gate records (exact diffs of what each worker changed)
  Reads: adversarial_swarm results (if a Review worker ran)
  Produces: audit verdict + summary report
      ↓
Verdict propagates up to the tier above
  PASS             → summary travels up, next tier begins its audit
  PASS WITH NOTES  → summary travels up with flagged concerns attached
  REVISE           → targeted re-run: named worker gets specific revision
                     instructions, re-claims file reservation, re-executes
                     only the failed lane — rest of team unaffected
  FAIL             → full failure report escalates to Master
                     Master decides: re-run sub-team or abort session
```

**Audit verdicts are hash-chain entries.** Every PASS, REVISE, and FAIL is appended to `audit_chain` with the auditing agent's ID, the workers it reviewed, and the timestamp. Full provenance from every Worker to the final human gate.

#### The Accountability Stack

The Orchestrator is causally responsible for its workers because it wrote their specs. If a worker produced bad code following a bad instruction, the fault traces to the Orchestrator's spec — the audit catches this because the Orchestrator compares the worker's actual diff against the intent it declared upfront.

| Failure mode | Where the audit catches it |
|---|---|
| Worker missed an edge case | Sub-Orch Audit #1 — compares diff vs spec |
| Worker followed spec but spec was incomplete | Sub-Orch Audit #1 — Sub-Orch recognizes its own spec gap |
| Two workers created conflicting changes | Upper Sub-Orch Audit #2 — sees both diffs together |
| Sub-team shipped but integration broke another team | Master Audit #3 — sees all sub-team outputs together |
| Everything above was approved but something still wrong | Independent Review Agent — no stake in any of it |

#### The Chinese Wall Rule

The Review Sub-Orchestrator must not have been a Worker in the same session. An agent that participated in building the code has cognitive stake in it being correct — it will miss the same things the worker missed because it shares the same assumptions.

When auto-assigning roles, Conductor **recommends** placing the Review agent on a different provider than the primary workers. Claude writes, Gemini reviews. DeepSeek writes, Claude reviews. This is surfaced as a suggestion in the assignment panel — not a hard block, but the default proposed layout follows this rule.

#### Audit Verdicts in the Spawn Tracker

```
┌──────────────────────────────────────────────────────────┐
│  Spawn Tracker                                           │
│  Spawned 23 │ Working 4 │ In Audit 6 │ Done 9 │ Revise 4│
│                                                          │
│  ▼ [Claude] Master                      ● Auditing      │
│    ▼ [GPT] Backend Lead                 ✓ Audit PASS     │
│      ├ [Claude] rvc_trainer.rs          ✓ Audit PASS     │
│      ├ [DeepSeek] rvc_server.py         ↺ REVISE → W2   │
│      └ [Claude] rvc_tests.rs            ✓ Audit PASS     │
│    ▼ [Gemini] Frontend Lead             ● Auditing       │
│      ├ [GPT] RvcTrainingPanel.tsx       ✓ Audit PASS     │
│      └ [Claude] VoiceWorkspace.tsx      ● Working        │
│    ▼ [Gemini] Review Lead               ⏳ Waiting        │
│      └ [Claude] Independent Audit       ⏳ Waiting        │
│                                                          │
│  Audit Chain: 14 entries   [ View ]  [ Export ]         │
└──────────────────────────────────────────────────────────┘
```

`↺ REVISE → W2` means the Sub-Orchestrator sent a targeted revision back to Worker 2 only. Workers 1 and 3 are unaffected. Only the failed lane re-executes.

#### Existing Infrastructure That Already Handles This

| Audit chain requirement | Already built |
|---|---|
| Record every verdict with agent identity | `audit_chain.rs` — append-only SHA-256 chain |
| What did the worker declare before acting? | `intent_log` — status='about_to_do' written pre-execution |
| What did the worker actually change? | `patch_gate.rs` — diff-only writes, exact record |
| Adversarial independent review | `adversarial_swarm.rs` (Phase 34) |
| Re-run specific lane on REVISE | `file_reservation.rs` — re-claim and re-execute |
| Catch infinite REVISE loops | `loop_detector.rs` — detects repetitive patterns |

**Audit columns in `conductor_events` (migration 0246):**
- `audit_verdict TEXT` — `pass | pass_with_notes | revise | fail`
- `revision_target_worker_id TEXT` — populated on REVISE verdicts
- `revision_instructions TEXT` — what the specific worker must fix

---

### Conductor Profiles

Saved configurations allow instant session setup. Stored in the `app_config` table.

```
Conductor Profiles
  ● Full Build Team     Claude orch + 4 workers (full lanes)
  ○ Quick Review        Claude orch + Gemini review only
  ○ Backend Sprint      Claude orch + 3 backend workers
  ○ Hierarchical 40     Claude Master + 4 sub-orchestrators + 40 workers
  [ + New Profile ]
```

Each profile stores: orchestrator model, worker slot list (model_id + role_label), default handoff rules, and per-worker governance constraints (e.g. "Review worker is read-only always").

---

### Database Schema

**Migration 0244 — `can_orchestrate` column on `models` table:**
```sql
ALTER TABLE models ADD COLUMN can_orchestrate INTEGER NOT NULL DEFAULT 0;
```
Populated by `api_catalog::seed()` at startup — set to `1` for all models confirmed to support structured tool/function calling. Seeded values match the orchestrator-capable model list above. Local models added manually get this flag set via the model add flow when tool-calling is confirmed.

**Catalog corrections (no dedicated migration — applied at runtime via `api_catalog.rs` seed function):**
- Opus model ID corrected to `claude-opus-4-7` (previously `claude-opus-4-5`)
- New seeded entries: `gemini-3.5-flash` (google, mid, can_orchestrate=1), `gemini-3-flash-preview` (google, mid, can_orchestrate=1), `openrouter/owl-alpha` (openrouter, mid, can_orchestrate=1)
- These are handled by the seed function in `api_catalog.rs`, not a SQL migration, so they are applied on every cold start.

**Migration 0245 — `conductor_sessions`:**
```sql
CREATE TABLE conductor_sessions (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL DEFAULT '',
    orchestrator_model_id TEXT NOT NULL,
    worker_config_json    TEXT NOT NULL DEFAULT '[]',
    -- [{model_id, role_label, trust_profile, is_sub_orchestrator}]
    hierarchy_mode        INTEGER NOT NULL DEFAULT 0,  -- 0=flat, 1=hierarchical
    parent_session_id     TEXT,   -- set for sub-team sessions in hierarchical mode
    status                TEXT NOT NULL DEFAULT 'active',
    -- active|paused|completed|aborted
    task_description      TEXT NOT NULL DEFAULT '',
    created_at            TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at          TEXT,
    FOREIGN KEY (parent_session_id) REFERENCES conductor_sessions(id)
);
```

**Migration 0246 — `conductor_events`:**
```sql
CREATE TABLE conductor_events (
    id                          TEXT PRIMARY KEY,
    session_id                  TEXT NOT NULL
                                REFERENCES conductor_sessions(id) ON DELETE CASCADE,
    worker_model_id             TEXT NOT NULL,
    role_label                  TEXT NOT NULL DEFAULT '',
    event_type                  TEXT NOT NULL CHECK(event_type IN (
        'task_assigned','file_claimed','task_started',
        'task_done','handoff_requested','blocked',
        'review_requested','review_passed','review_failed','error'
    )),
    detail_json                 TEXT NOT NULL DEFAULT '{}',
    audit_verdict               TEXT
                                CHECK(audit_verdict IS NULL OR audit_verdict IN (
                                    'pass','pass_with_notes','revise','fail'
                                )),
    revision_target_worker_id   TEXT,
    revision_instructions       TEXT NOT NULL DEFAULT '',
    occurred_at                 TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_conductor_events_session
    ON conductor_events(session_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_conductor_events_worker
    ON conductor_events(worker_model_id, occurred_at DESC);
```

---

### Tauri Commands

| Command | Purpose |
|---|---|
| `conductor_create_session` | Create session with orchestrator + worker config |
| `conductor_assign_worker` | Add or reassign a worker in an active session |
| `conductor_remove_worker` | Remove a worker from the session |
| `conductor_get_session` | Full session state + current worker statuses |
| `conductor_get_events` | Paginated Panel B event feed |
| `conductor_send_to_worker` | Orchestrator issues a directed CLI command to a specific worker |
| `conductor_broadcast` | Orchestrator issues a command to all workers simultaneously |
| `conductor_pause_session` | Pause all workers (pending reservations held, no new work starts) |
| `conductor_resume_session` | Resume from pause |
| `conductor_abort_session` | Cancel all active file reservations; abort all workers cleanly |
| `conductor_save_profile` | Save current session configuration as a named profile |
| `conductor_load_profile` | Load a saved profile into a new session |
| `conductor_list_profiles` | List all saved conductor profiles |
| `conductor_get_swarm_models` | Read active Swarm config + filter by cost tier + `can_orchestrate` — returns the model pool available for this session |
| `conductor_auto_assign` | Propose Orchestrator + Worker layout from active Swarm using `performance_rank` + `can_orchestrate` + tier |

---

### UI Component

**`src/components/ConductorWorkspace.tsx`** — primary workspace  
**`src/components/ConductorWorkspace.css`** — styles  
**`src/components/ConductorAgentPanel.tsx`** — Panel A (user ↔ Orchestrator conversation)  
**`src/components/ConductorWorkerFeed.tsx`** — Panel B (live worker status feed)  
**`src/components/ConductorAssignDrawer.tsx`** — inline agent assignment panel

The workspace lives in the **Build** navigation category, adjacent to Swarm Mode. It is a separate tab — not a mode of Swarm Mode.

---

### External Conductor Sidecar (Phase 9 Resilience Layer)

> *"You IDE crashes but your CLI Router persists and the external application agents do all the repairs. Back in business."* — Doug Trier

This is not a backup system. This is a fundamentally different class of software reliability.

Standard AI tooling architecture:

```
UI crashes → everything stops → user starts over
```

More AI Conductor Mode architecture:

```
UI crashes → conductor sidecar persists → external agents continue repairing
           → task queue survives → execution resumes → UI reconnects to live session
```

The difference: **state lives outside the UI process.** The Tauri window is a viewport onto a conductor that was never in it.

---

#### External Conductor Sidecar

The conductor can run as a standalone process — `more-ai conductor start --mode safe` — launched from the CLI operator terminal. When running in sidecar mode:

- All conductor session state persists to SQLite (`conductor_sessions`, `conductor_events`, `intent_log`)
- The Tauri UI connects to the sidecar via the existing CLI Bus (Phase 1 WebSocket)
- If the Tauri process crashes, the conductor does not notice — it is a separate OS process
- When the UI restarts, it calls `conductor_get_session` and reconnects to the live session
- External desktop AI agents (Claude Desktop, Copilot, ChatGPT) continue receiving task routing via MCP + context broker during the outage

```
┌─────────────────────────────────────────────────────────────────┐
│                     OS Process Boundary                         │
│                                                                 │
│  ┌─────────────────────┐      ┌──────────────────────────────┐  │
│  │   Tauri UI          │      │  more-ai conductor sidecar   │  │
│  │   (viewport only)   │◄────►│  (persistent execution)      │  │
│  └─────────────────────┘      │                              │  │
│         ↑ crashes             │  CLI Bus (port 7876)         │  │
│         | UI gone             │  MCP Server (port 7875)      │  │
│         | sidecar             │  Context Broker              │  │
│         | keeps running       │  SQLite state (all dbs)      │  │
│                               └──────────────────────────────┘  │
│                                          │                       │
│                              ┌───────────┴────────────┐         │
│                         External Agents keep working   │         │
│                         Claude Desktop  │  Copilot     │         │
│                         ChatGPT         │  Cursor      │         │
└─────────────────────────────────────────────────────────────────┘
```

**Sidecar start command:**
```bash
more-ai conductor start --mode safe --session-id <id>
```

Flags:
- `--mode safe` — conservative: requires approval for any file write, no autonomous shell execution
- `--mode supervised` — approve once per task category, then auto-proceed for similar tasks
- `--mode autonomous` — full governed autonomous execution (requires Phase 6 + active Execution Contract)
- `--reconnect` — reconnect to an existing conductor session by ID (auto-discovers active sessions)

---

#### Self-Healing Execution Layers

Each layer handles a different failure class. They are independent — a Layer 2 repair does not require Layer 3 to be healthy.

| Layer | Trigger | Response | What it can't fix |
|---|---|---|---|
| **L1 — UI Crash** | Tauri process exits unexpectedly | Conductor continues; UI reconnects on restart; session state intact | Intentional user quit |
| **L2 — Agent Failure** | Worker returns error or times out | Router reroutes to next-available agent; failed worker's file reservations released; Orchestrator notified | No agents available at all |
| **L3 — Model Timeout** | Inference call exceeds SLA threshold | Dynamic Router applies model fallback chain; latency logged | No fallback model configured |
| **L4 — Patch Failure** | `patch_gate` rejects a worker's diff | Rollback capsule activated; file restored; Orchestrator receives specific failure reason | Corruption pre-dating the session |
| **L5 — Repeated Failure** | Same failure class ≥3 times in session | Escalation with diagnosis; human approval required; never silent loop | Human unavailable (session pauses) |

**Key invariant:** Self-healing repairs execution. It never silently changes intent. If the task cannot be recovered within its declared constraints, the session surfaces the exact failure with a diagnosis — it does not invent a workaround and proceed.

---

#### Recovery Swarm

When L5 triggers, a Recovery Swarm is assembled from available external agents. This is the "IDE crashed and agents repaired it" scenario made concrete:

```
L5 triggered — session paused for diagnosis
      ↓
Recovery Swarm assembles:
  • Claude Desktop (MCP) — reads conductor_events for failure context
  • Copilot (startup rules) — reads context packet for workspace state
  • Local Ollama — provides cheap repair suggestions without API cost
      ↓
Recovery Swarm produces: diagnosis + ranked repair options
      ↓
Options surfaced via:
  • Conductor reconnect panel (if UI recovers)
  • CLI operator terminal (if UI is still down)
  • Context packet issued to Claude Desktop (fully headless)
      ↓
Human approves one option
      ↓
Conductor resumes with selected repair path
```

The human always approves the recovery option. The swarm diagnoses and ranks — it does not decide.

---

#### Predictive Resilience

Before a failure happens, the conductor monitors leading indicators and surfaces warnings:

| Signal | Warning threshold | What it predicts |
|---|---|---|
| Memory pressure | RSS > 80% of system RAM | L1 UI crash likely within this session |
| Event loop latency | >500ms average over 30s | Agent timeout cascade risk (L3) |
| File reservation age | Any reservation held >10 minutes | Worker stall → file lock contention |
| Failure rate trend | >2 failures in last 10 commands | L5 escalation within 5–10 more commands |
| Context window fill | >85% of model's limit | Orchestrator coherence degradation risk |

These are surfaced as a **Session Health** indicator in the Conductor Panel header — not a modal, not a blocking warning. A small colored dot with a tooltip. Orange = monitor. Red = act now.

---

#### The Resilient Operational Fabric

This changes what the software category is. Not "AI assistant" — operational infrastructure.

| Old paradigm | Resilient operational fabric |
|---|---|
| App crashes → task lost | App crashes → conductor resumes |
| Model unavailable → blank screen | Model unavailable → fallback chain fires |
| Agent fails → user retries manually | Agent fails → rerouted automatically |
| Patch rejected → user investigates | Patch rejected → rollback capsule + diagnosis |
| UI is the product | UI is a viewport onto the execution layer |

The user experience becomes: *"I lost the UI for 20 seconds. The swarm repaired the workspace. My task queue survived. The orchestrator resumed. Nothing was lost."*

That is a completely different class of software reliability than most AI tooling today.

---

### Build Dependencies

Phase 9 requires:
- **Phase 1 (Internal Agent CLI Bus)** — `cli_send` is how the Orchestrator commands Workers
- **Phase 6 (Governed Autonomous Execution)** — Execution Contracts define what each Worker is allowed to do
- **External Conductor Sidecar** — additionally requires Phase 2 (Operator Terminal binary) for `more-ai conductor start`
- **Existing infrastructure (already built):**
  - `file_reservation.rs` (migration 0127) — multi-agent write locking
  - `patch_gate.rs` (migration 0128) — diff-only write enforcement
  - `loop_detector.rs` (migration 0126) — circular dependency detection
  - `intent_log` (migration 0030) — Worker pre-action declarations
  - `audit_chain.rs` (migration 0060) — per-worker action audit trail
  - `context_broker.rs` (Phase 3C) — context packets issued to external agents during outage
  - `mcp_server.rs` (Phase 3A) — external agents continue receiving routing via MCP
  - `cli_config_inject.rs` (Phase 3B) — external agents continue governed execution via startup rules

Phase 9 is the capstone. Build it last in the CLI Roadmap sequence — after Phase 1 and Phase 6 are stable.

---

> Never allow raw shell execution, unrestricted external execution, or uncontrolled agent chaining. Every command — no matter the source — must remain governed, permissioned, auditable, replayable, and revocable.

The measure of this system's quality is not how much agents can do. It is how precisely the user can define what they are allowed to do, and how clearly they can see what they did.

---

---

## 18. Phase 9B — Hardware-Adaptive Fractal Swarm Governance

> **Core thesis: The moat is not swarm size. The moat is orchestration stability.**
>
> Anyone can theoretically spawn 500 agents. Very few systems can coordinate them, bound them, audit them, recover them, economically sustain them, and prevent orchestration collapse. Phase 9B makes More AI that system.

### Why This Phase Exists

Phase 9 specced the Conductor Mode architecture with a depth-4 ceiling and 8-worker soft recommendation. Those are **UI guidelines**, not enforced constraints. Once recursive orchestration goes live — conductor spawning conductors, P2P peers merging hierarchies, 460+ agents across two machines — soft guidance is not enough.

Distributed systems fail in predictable ways. Phase 9B closes all four of them before they happen:

| Failure mode | What happens without a fix | Phase 9B answer |
|---|---|---|
| **Recursive runaway** | Conductor A spawns B → B spawns C → ... → token explosion, scheduler collapse, VRAM starvation | Hard ceilings at the CLI Bus, not the UI |
| **Zombie workers** | Worker crashes / hangs / loses P2P transport while holding file reservations → swarm slowly deadlocks | Heartbeat leases with automatic expiry |
| **Cascade abort gap** | Aborting a Master session doesn't kill its sub-team sessions → orphaned workers keep running | Recursive cascading abort through the session tree |
| **Conductor split-brain** | Two P2P peers both have conductors; one goes offline mid-session → authority conflict, audit chain ambiguity | Joint Master election + peer-scoped authority + graceful degradation |

A fifth concern — **460 agents all burning frontier tokens** — is addressed by worker role types that route cheap work to cheap models, reducing token burn dramatically.

---

### 9B.0 — Signed Peer Capability Envelope

> **"The Joint Master should not blindly assume both machines can contribute equally."**

When two More AI instances connect via P2P Collaborate, each peer publishes a **Signed Capability Envelope** — a self-describing advertisement of exactly what that machine can contribute to the joint swarm. The Joint Master uses this to allocate work intelligently rather than assuming symmetry.

```json
{
  "peer_id":                 "peer-uuid-v4",
  "hardware_profile":        "Pro",
  "available_worker_budget": 6,
  "max_depth":               3,
  "max_fan_out":             6,
  "reserved_headroom_pct":   20,
  "trust_level":             "federated",
  "allowed_role_types":      ["standard", "synthesis", "verifier", "cache", "execution_only"],
  "current_load_pct":        42,
  "expires_at":              "2026-05-21T14:30:00Z",
  "signature":               "sha256-hmac-of-payload-signed-with-p2p-trust-key"
}
```

The `signature` is computed using the HMAC key from the existing P2P trust handshake (`p2p_cli_trust`). If the envelope is tampered with in transit, the Joint Master rejects it.

#### Intelligent Allocation by Capability

The envelope makes role assignment empirical, not assumed:

| Scenario | Without envelope | With envelope |
|---|---|---|
| Friend 1 is Elite, Friend 2 is Standard | Joint Master splits work 50/50 | Joint Master routes model-heavy synthesis + verifier to Friend 1; cache + deterministic + test review to Friend 2 |
| Friend 2 is at 85% load | Joint Master keeps sending tasks | `current_load_pct: 85` seen — Joint Master throttles new assignments to Friend 2 |
| Friend 2 disconnects during session | Work was partially assigned; re-routing is guesswork | Joint Master already has Friend 2's `max_depth`; re-routes unstarted tasks locally within its own ceiling |

**Example allocation for an Elite + Standard P2P pair:**

```
Friend 1 (Elite tier):
  → Build roles         (reasoning-heavy, frontier model)
  → Synthesis roles     (reads all sibling outputs, requires broad context)
  → Verifier roles      (audit + diff review, mid-to-frontier model)
  → Model-heavy tasks   (architecture decisions, complex reasoning chains)

Friend 2 (Standard tier):
  → Cache roles         (lookup, retrieval — cheap or local model)
  → Execution-only      (deterministic shell commands — no LLM cost)
  → Documentation       (structured output, lightweight model)
  → Test review         (pattern matching, not deep reasoning)
```

Each machine does what its hardware warrants. The swarm operates at actual combined capacity — not at the weakest peer's assumed uniform contribution.

#### Envelope Lifecycle

```
P2P connection established
  → each peer computes envelope from current hardware_scan + swarm_headroom
  → signed envelope published to partner via P2P DataChannel
  → Joint Master stores envelopes in conductor_p2p_federation
      (peer1_capability_json, peer2_capability_json)
  → envelope refreshed every 60 seconds (load and headroom can change)
  → if refresh fails 3 consecutive times:
      status → 'degraded'
      treat partner as Standard fallback (safe assumption, not crisis)
  → on reconnect: new envelope exchanged before resuming assignments
```

---

### The Hardware-Adaptive Ceiling Model

> **"Should fan-out and depth be based on the user's computer specs?"**
> — Yes. Always. They already know their hardware.

More AI already has everything needed to make this automatic:

```
hardware_scan.rs    →  knows VRAM, RAM, CPU tier, GPU model
swarm_headroom.rs   →  already reserves headroom so user can browse/work
system_profiles     →  already assigns Elite / Pro / Standard / Lite tier
```

Phase 9B wires these together: when a Conductor session is created, it **reads the active system profile and current headroom**, computes governance ceilings from a lookup table, stores them in the session row, and hands them to the CLI Bus as hard constraints.

The user never sees a configuration screen for this. It just works.

#### Ceiling Lookup Table

| Hardware Tier | Max Depth | Max Fan-Out Per Conductor | Max Concurrent Sessions | Token Budget (default) |
|---|---|---|---|---|
| **Elite** (high-end GPU, 32GB+ RAM) | 4 | 10 | 3 | $5.00/session |
| **Pro** (mid GPU, 16–32GB RAM) | 3 | 6 | 2 | $2.00/session |
| **Standard** (low GPU / CPU, 8–16GB RAM) | 2 | 4 | 1 | $1.00/session |
| **Lite** (CPU only, <8GB RAM) | 1 (flat) | 3 | 1 | $0.25/session |

**Dynamic tightening:** If current free headroom drops below 20% mid-session (e.g., user opened a heavy browser tab), the governance layer enters `ResourcePressure` mode:
- No new worker assignments accepted
- Existing workers continue unaffected
- `ResourcePressure` indicator appears in the Conductor panel header
- When headroom recovers: new assignments resume automatically

**User can tighten, never loosen.** A Pro-tier user can manually set max fan-out to 3 if they want. They cannot set it to 8 — that requires Elite hardware. The governance layer enforces the hardware ceiling as the absolute maximum regardless of user setting.

#### P2P Combined Ceiling

When two peers federate their conductors, the combined ceiling is computed from **both hardware profiles**:

```
Joint_max_fan_out = min(peer1.max_fan_out, peer2.max_fan_out) * 2
Joint_max_depth   = min(peer1.max_depth,   peer2.max_depth)
```

The depth doesn't multiply (hierarchy is still bounded) but fan-out doubles because both machines contribute workers. This is how 40 workers on each machine becomes 80+ across the pair — bounded, computed, not assumed.

---

### 9B.1 — CLI Bus Enforcement (Hard Ceilings)

Two new governance checks injected into the CLI Bus pipeline — the same pipeline every command already passes through:

**At `conductor_create_session`:**
```rust
// Compute depth of this session in the hierarchy.
let actual_depth = compute_session_depth(pool, parent_session_id).await?;
if actual_depth >= session_limits.max_depth {
    return Err(GovernanceBlock(
        format!("Conductor depth ceiling ({}) reached for {} hardware tier",
                session_limits.max_depth, tier)
    ));
}
```

**At `conductor_assign_worker`:**
```rust
let current_fan_out = count_active_workers(pool, session_id).await?;
if current_fan_out >= session_limits.max_fan_out {
    return Err(GovernanceBlock(
        format!("Fan-out ceiling ({}) reached. Upgrade hardware tier or reduce workers.",
                session_limits.max_fan_out)
    ));
}
```

**At every command dispatch (token budget):**
```rust
let session_spend = total_estimated_cost(pool, session_id).await?;
if session_spend >= session_limits.max_token_budget_usd {
    return Err(GovernanceBlock(
        "Token budget ceiling reached. Session paused for approval."
    ));
}
```

All three blocks surface as visible errors in the Conductor panel — not silent drops. The user sees exactly which ceiling was hit and why.

---

### 9B.2 — Worker Heartbeat + Lease Expiry (Zombie Prevention)

Every active worker slot holds a **lease** — a timestamp-bounded permission to hold file reservations and issue commands. If the worker doesn't renew it, the lease expires and the system cleans up automatically.

```
Worker starts       →  lease granted (expires in heartbeat_interval × 3)
Worker heartbeats   →  lease renewed (expiry pushed forward)
Worker completes    →  lease released explicitly
Worker crashes/hangs→  lease expires naturally
                    →  file reservations auto-released
                    →  conductor_event emitted (event_type = 'error', detail: stall)
                    →  orchestrator notified
                    →  L5 escalation if same worker has stalled ≥3 times this session
```

**Heartbeat interval by tier:**

| Tier | Heartbeat interval | Lease expiry |
|---|---|---|
| Elite / Pro | 30 seconds | 90 seconds |
| Standard | 60 seconds | 180 seconds |
| Lite | 120 seconds | 360 seconds |

P2P workers use the **slower** of the two peers' heartbeat intervals (network latency buffer).

The Conductor panel header shows a live lease health indicator — a small count of `active / stalled / expired` leases. Nothing intrusive; visible when something goes wrong.

---

### 9B.3 — Cascading Abort Propagation

`conductor_abort_session` gains a `cascade: bool` parameter. When `cascade = true`, the abort walks the entire sub-session tree using a recursive CTE — one SQL statement, no application-layer loops:

```sql
WITH RECURSIVE sub_sessions AS (
    SELECT id FROM conductor_sessions WHERE id = :root_id
    UNION ALL
    SELECT cs.id FROM conductor_sessions cs
    JOIN sub_sessions ss ON cs.parent_session_id = ss.id
)
UPDATE conductor_sessions
SET status = 'aborted', completed_at = datetime('now')
WHERE id IN (SELECT id FROM sub_sessions);
```

After the UPDATE:
1. All file reservations held by any worker in the tree are released (join on `session_id`)
2. A `conductor_event` row is inserted for each session with `event_type = 'error'`, detail noting cascade abort
3. A single audit chain entry records the abort with the root session ID as the trace

The user sees: **"Master session aborted — 4 sub-sessions + 23 workers cleanly stopped."**

This is guaranteed clean because the FK chain (`parent_session_id REFERENCES conductor_sessions(id)`) is already in migration 0245.

---

### 9B.4 — Worker Role Types (Swarm Economics)

The key insight from the scaling analysis:

> *"Without role compression, 460 agents become 460 full thinkers."*
> *10 frontier conductors + 200 midsize workers + 5,000 tiny deterministic workers is feasible.*
> *460 frontier agents is economically impossible.*

Worker role types solve this by routing each agent to the **minimum model tier that can do its job**:

| Role Type | What it does | Model suggestion | Governance enforcement |
|---|---|---|---|
| `standard` | General purpose — reasoning + implementation | Any tier | None beyond trust_profile |
| `synthesis` | Reads all sibling outputs, produces a summary | Mid tier or higher | Cannot claim file reservations; read-only access to sibling intent_logs |
| `verifier` | Audit-only pass — reviews diffs against spec | Any tier | `fs:write` **hard-blocked** at CLI Bus; `file_reservation` **hard-blocked** |
| `cache` | Checks semantic_cache.rs before dispatching | Cheap tier preferred | Automatically queries cache first; LLM call skipped on cache hit |
| `execution_only` | Deterministic shell commands only; no reasoning | N/A (no LLM) | No LLM calls allowed; only pre-approved command templates |

**Cost impact of role types in a 10-worker session:**

```
Without role types: 10 workers × frontier token rate = $$$
With role types:
  1 standard worker  (reasoning)     — mid-tier
  2 standard workers (implementation)— mid-tier
  2 synthesis nodes                  — cheap
  2 verifier nodes                   — cheap (or local Ollama)
  2 cache nodes                      — near-zero (cache hit rate > 70% on repeated patterns)
  1 execution_only node              — $0 (no LLM)

Result: 60–80% reduction in frontier token burn for the same work output.
```

Role type is stored in the `worker_config_json` array (already in `conductor_sessions`):
```json
{
  "model_id": "claude-haiku-4-5",
  "role_label": "Security Audit",
  "role_type": "verifier",
  "trust_profile": "read_only",
  "is_sub_orchestrator": false
}
```

The Conductor auto-assign logic (`conductor_auto_assign`) gains awareness of role types — it now proposes:
- Highest `performance_rank` + `can_orchestrate` → Orchestrator
- 1–2 synthesis slots → cheapest capable model
- 1 verifier slot → cheapest model (it's just reading diffs)
- Remaining → mid-tier workers matched to role labels

---

### 9B.5 — P2P Conductor Federation

This is the hardest sub-problem. Two peers each have active Conductor sessions. They connect via P2P Collaborate. How do their conductors relate?

**Design principle:** Avoid full distributed consensus (Raft/Paxos). That complexity is not necessary for two cooperating users who trust each other. Instead: **authority is owned by one peer at a time, with explicit handoff, and graceful degradation on disconnect.**

#### Joint Master Election

When a P2P connection is established between two users who both have active Conductor sessions:

```
1. The peer who initiated the P2P session becomes the Joint Master (default)
2. The other peer's conductor becomes the Peer Sub-Orchestrator
3. Both agree at handshake time — the cli_trust_level 'federated' is required
4. The user can swap Master designation from the P2P CLI panel
```

This is stored in a new `conductor_p2p_federation` table (migration 0253):
```sql
CREATE TABLE conductor_p2p_federation (
    id                      TEXT PRIMARY KEY,
    master_session_id       TEXT NOT NULL,   -- the Joint Master's conductor_sessions.id
    peer_session_id         TEXT NOT NULL,   -- the Peer Sub-Orch's conductor_sessions.id
    master_peer_id          TEXT NOT NULL,   -- p2p_peers.id of the master
    peer_peer_id            TEXT NOT NULL,   -- p2p_peers.id of the sub-orch
    status                  TEXT NOT NULL DEFAULT 'active'
                            CHECK(status IN ('active','degraded','disconnected','closed')),
    authority_mode          TEXT NOT NULL DEFAULT 'master_leads'
                            CHECK(authority_mode IN ('master_leads','peer_leads','split')),
    -- 'split' = both autonomous; commands are advisory only
    combined_max_fan_out    INTEGER NOT NULL DEFAULT 0,
    combined_max_depth      INTEGER NOT NULL DEFAULT 0,
    peer1_hardware_tier     TEXT NOT NULL DEFAULT 'standard',
    peer2_hardware_tier     TEXT NOT NULL DEFAULT 'standard',
    peer1_capability_json   TEXT NOT NULL DEFAULT '{}',   -- Signed Capability Envelope (9B.0)
    peer2_capability_json   TEXT NOT NULL DEFAULT '{}',
    peer1_envelope_updated_at TEXT,
    peer2_envelope_updated_at TEXT,
    established_at          TEXT NOT NULL DEFAULT (datetime('now')),
    disconnected_at         TEXT,
    reconciliation_json     TEXT NOT NULL DEFAULT '{}'
);
```

#### Authority Scope

**What the Joint Master can do:**
- Direct the Peer Sub-Orchestrator to assign tasks to its own workers
- Read the Peer Sub-Orch's `conductor_events` feed (with P2P trust gate)
- Issue a cascade abort across the whole joint hierarchy

**What the Peer Sub-Orchestrator cannot do:**
- Write files on the Master's machine (cross-peer writes require explicit approval)
- Modify the Master's file reservations
- Issue commands directly to the Master's workers (must go through Master Conductor)

**Authority boundary = machine boundary.** Each peer's workers operate on that peer's files only. The conductors coordinate task decomposition and result synthesis — but execution is always local to each machine. This avoids all split-brain issues at the execution level.

#### On Disconnect

If the Peer Sub-Orchestrator loses connection:
1. `conductor_p2p_federation.status` → `'degraded'`
2. `authority_mode` → `'split'` (both peers go autonomous)
3. Peer's workers that had cross-peer task assignments are flagged `'blocked'` with detail "peer disconnected"
4. File reservations on each machine remain intact (no cross-machine reservations existed)
5. On reconnect: a reconciliation summary shows what each peer did independently; user approves merge or discards conflict

If the Joint Master loses connection:
1. Same flow — Peer goes to autonomous mode with its own workers
2. No work is lost; both sides have full audit trails
3. On reconnect: Master reviews what happened in its absence; applies the same REVISE/PASS verdicts

#### Split-Brain Prevention

The design avoids split-brain by construction:
- **No shared mutable state** — file reservations are always machine-local
- **No merged audit chains** — each peer has its own chain; summaries are shared, not the chain itself
- **No cross-machine file writes without explicit approval** — enforced at the CLI Bus trust gate
- **Authority is unambiguous** — there is always exactly one Joint Master at any time (not two)

---

### 9B.6 — Resource Pressure Monitor

A background task spawned alongside each Conductor session:

```
Every 30 seconds:
  1. Read current VRAM/RAM free from hardware_scan
  2. Compare to headroom threshold (same threshold as swarm_headroom.rs)
  3. If free < 20%:
     - Set conductor_sessions.resource_pressure_mode = 'restricted'
     - Block new conductor_assign_worker calls
     - Emit conductor_event: { event_type: 'blocked', detail: 'ResourcePressure: headroom < 20%' }
     - Show orange indicator in Conductor panel header
  4. If free recovers to > 30%:
     - Set resource_pressure_mode = 'normal'
     - New worker assignments resume
     - Show green indicator
```

This is the same headroom logic that already governs the swarm — the Conductor just subscribes to the same signal.

---

### 9B.7 — Recursive Budget Propagation

> **Child teams cannot spend unlimited budgets from their parent's allocation.**

Without budget propagation, a single unconstrained sub-conductor can drain the entire session's token budget while the parent conductor believes $2.00 still remains. Recursive Budget Propagation ensures every child team inherits a proportional fraction — no sub-tree can exhaust the whole pool.

#### How It Works

When a Conductor spawns a sub-session, the child's `max_token_budget_usd` is set to a fraction of the parent's **remaining** budget at the time of spawning:

```
child_budget = parent_remaining_budget × (1 / (expected_sub_sessions + 1))

Example:
  Parent session budget = $2.00, already spent = $0.50
  Parent remaining = $1.50
  Parent plans to spawn 5 sub-sessions
  child_budget = $1.50 / (5 + 1) = $0.25

  Parent keeps $0.25 as its own continued-work buffer
  Each of 5 children gets $0.25
  Total committed = 5×$0.25 + $0.25 = $1.50 = remaining ✓
```

The child's budget is stored in the existing `conductor_sessions.max_token_budget_usd` column — no schema change is needed. It is set at session creation by the parent conductor, not by the user.

#### Budget Exhaustion at the CLI Bus

When a session's `estimated_total_cost_usd` reaches `max_token_budget_usd`:
1. All further LLM dispatch for that session is **hard-blocked** at the CLI Bus
2. A `conductor_event` is written: `{ event_type: 'blocked', detail: 'budget_exhausted' }`
3. The Conductor panel shows: **"Sub-team budget exhausted — $0.25/$0.25 used. Approve additional $X or abort sub-team."**
4. Parent conductor receives the budget-exhaustion event and can allocate additional funds from its own remaining balance — with user approval at the Conductor panel

#### Propagation Through the Fractal Tree

The rule applies recursively at every level. No node at any depth can overspend:

```
Master session:     $5.00 (Elite tier default)
  ├── Sub-conductor A:  $0.80 (inherits from Master)
  │     ├── Worker team 1:  $0.13
  │     ├── Worker team 2:  $0.13
  │     └── Worker team 3:  $0.13
  └── Sub-conductor B:  $0.80
        ├── Worker team 4:  $0.13
        └── Worker team 5:  $0.13
Master buffer:      $0.80
Total committed:    ≤ $5.00  ✓
```

At 460+ agents across a P2P session, budget constraints propagate all the way to the leaf nodes. No individual worker can overspend — and no sub-conductor can silently burn the Master's full allocation. **This is what prevents the token explosion that kills most recursive agent frameworks.**

---

### 9B.8 — Audit Artifact

> **"Governance adapts to hardware, but the audit proves the adaptation."**

Every governed conductor session produces an immutable **Audit Artifact** — a structured record proving that the governance system did exactly what it said it would do, in exactly the way the hardware warranted. This is the cryptographic proof that the system is not "AI chaos with a nice UI."

The audit artifact is written at session completion (or abort) as a `conductor_event` row with `event_type = 'audit_artifact'`, and its hash is appended to `audit_chain.rs`.

#### Audit Artifact Structure

```json
{
  "session_id":       "cs-uuid-v4",
  "artifact_version": 1,

  "hardware_evidence": {
    "scan_hash":              "sha256 of hardware_scan output at session start",
    "tier_assigned":          "Pro",
    "vram_gb_measured":       16,
    "ram_gb_measured":        32,
    "headroom_pct_at_start":  68
  },

  "governance_proof": {
    "ceilings_applied": {
      "max_depth":               3,
      "max_fan_out":             6,
      "max_token_budget_usd":    2.00,
      "heartbeat_interval_secs": 30
    },
    "source": "system_profiles tier lookup — not hardcoded"
  },

  "assignment_log": [
    { "worker_id": "w-001", "role_type": "synthesis",  "allowed": true,  "reason": "within fan-out ceiling" },
    { "worker_id": "w-002", "role_type": "verifier",   "allowed": true,  "reason": "within fan-out ceiling" },
    { "worker_id": "w-009", "role_type": "standard",   "allowed": false, "reason": "fan-out ceiling (6) reached" }
  ],

  "budget_evidence": {
    "budget_allocated_usd":    2.00,
    "budget_consumed_usd":     1.43,
    "budget_remaining_usd":    0.57,
    "calls_blocked_by_budget": 0
  },

  "runtime_evidence": {
    "started_at":      "2026-05-21T13:00:00Z",
    "completed_at":    "2026-05-21T13:42:00Z",
    "runtime_secs":    2520,
    "abort_triggered": false,
    "abort_reason":    null
  },

  "p2p_evidence": {
    "federated":                       true,
    "peer_capability_envelope_hash":   "sha256 of partner's signed capability envelope",
    "peer_tier":                       "Standard",
    "roles_assigned_to_peer":         ["cache", "execution_only", "documentation"]
  },

  "artifact_hash": "sha256 of this JSON blob (computed before this field is written)"
}
```

#### What the Audit Proves

| Claim | Evidence field |
|---|---|
| "Ceilings were set by hardware, not hardcoded" | `hardware_evidence.scan_hash` + `governance_proof.source` |
| "Fan-out ceiling was enforced" | `assignment_log` — shows the exact denied worker and the reason |
| "P2P roles were allocated by capability" | `p2p_evidence.roles_assigned_to_peer` + `peer_capability_envelope_hash` |
| "Token budget was respected" | `budget_evidence.budget_consumed_usd ≤ budget_allocated_usd` |
| "Abort was clean and cascaded correctly" | `runtime_evidence.abort_triggered: true` + `abort_reason` + cross-reference to cascading abort event |

#### Chain of Custody

The `artifact_hash` is appended to the `audit_chain.rs` hash chain — the same chain targeted by Phase 37 (Cryptographic Audit Chain). This makes every audit artifact:
- **Tamper-evident**: retroactive modification breaks the hash chain
- **Exportable**: the chain can be verified by a third party without access to the live system
- **Regulatorily meaningful**: for EU AI Act Art. 12/13/14/17 compliance

Phase 9B generates the governed-session events. Phase 37 builds the infrastructure that makes those events legally verifiable. The two phases are designed to compose.

---

### Database Schema

**Migration 0251 — Governance columns on `conductor_sessions`:**
```sql
ALTER TABLE conductor_sessions ADD COLUMN max_depth           INTEGER NOT NULL DEFAULT 4;
ALTER TABLE conductor_sessions ADD COLUMN max_fan_out         INTEGER NOT NULL DEFAULT 8;
ALTER TABLE conductor_sessions ADD COLUMN max_token_budget_usd REAL NOT NULL DEFAULT 2.0;
ALTER TABLE conductor_sessions ADD COLUMN max_runtime_secs   INTEGER NOT NULL DEFAULT 3600;
ALTER TABLE conductor_sessions ADD COLUMN heartbeat_interval_secs INTEGER NOT NULL DEFAULT 30;
ALTER TABLE conductor_sessions ADD COLUMN actual_depth        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conductor_sessions ADD COLUMN hardware_tier_at_start TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE conductor_sessions ADD COLUMN resource_pressure_mode TEXT NOT NULL DEFAULT 'normal'
    CHECK(resource_pressure_mode IN ('normal','warning','restricted'));
ALTER TABLE conductor_sessions ADD COLUMN estimated_total_cost_usd REAL NOT NULL DEFAULT 0.0;
```

**Migration 0252 — `conductor_worker_leases`:**
```sql
CREATE TABLE conductor_worker_leases (
    id                  TEXT PRIMARY KEY,
    session_id          TEXT NOT NULL REFERENCES conductor_sessions(id) ON DELETE CASCADE,
    worker_model_id     TEXT NOT NULL,
    role_type           TEXT NOT NULL DEFAULT 'standard'
                        CHECK(role_type IN ('standard','synthesis','verifier','cache','execution_only')),
    last_heartbeat_at   TEXT NOT NULL DEFAULT (datetime('now')),
    lease_expires_at    TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'active'
                        CHECK(status IN ('active','stalled','expired','released')),
    stall_count         INTEGER NOT NULL DEFAULT 0,
    granted_at          TEXT NOT NULL DEFAULT (datetime('now')),
    released_at         TEXT
);
CREATE INDEX IF NOT EXISTS idx_cwl_session  ON conductor_worker_leases(session_id, status);
CREATE INDEX IF NOT EXISTS idx_cwl_expiry   ON conductor_worker_leases(lease_expires_at, status);
```

**Migration 0253 — `conductor_p2p_federation`:**
```sql
CREATE TABLE conductor_p2p_federation (
    id                      TEXT PRIMARY KEY,
    master_session_id       TEXT NOT NULL REFERENCES conductor_sessions(id),
    peer_session_id         TEXT NOT NULL,   -- remote peer's session ID
    master_peer_id          TEXT NOT NULL,   -- p2p_peers.id
    peer_peer_id            TEXT NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'active'
                            CHECK(status IN ('active','degraded','disconnected','closed')),
    authority_mode          TEXT NOT NULL DEFAULT 'master_leads'
                            CHECK(authority_mode IN ('master_leads','peer_leads','split')),
    combined_max_fan_out    INTEGER NOT NULL DEFAULT 0,
    combined_max_depth      INTEGER NOT NULL DEFAULT 0,
    peer1_hardware_tier     TEXT NOT NULL DEFAULT 'standard',
    peer2_hardware_tier     TEXT NOT NULL DEFAULT 'standard',
    -- Signed Peer Capability Envelopes (9B.0): stored as received JSON blobs.
    -- Refreshed every 60 seconds by the live P2P connection. On 3 consecutive
    -- refresh failures the partner transitions to 'degraded' and these fields
    -- hold the last known-good envelope for fallback ceiling calculations.
    peer1_capability_json   TEXT NOT NULL DEFAULT '{}',
    peer2_capability_json   TEXT NOT NULL DEFAULT '{}',
    peer1_envelope_updated_at TEXT,
    peer2_envelope_updated_at TEXT,
    established_at          TEXT NOT NULL DEFAULT (datetime('now')),
    disconnected_at         TEXT,
    reconciliation_json     TEXT NOT NULL DEFAULT '{}'   -- summary of divergence on reconnect
);
CREATE INDEX IF NOT EXISTS idx_cpf_master ON conductor_p2p_federation(master_session_id);
CREATE INDEX IF NOT EXISTS idx_cpf_status ON conductor_p2p_federation(status);
```

---

### Tauri Commands

| Command | Purpose |
|---|---|
| `conductor_get_governance_profile` | Read computed ceilings for current hardware tier + live headroom |
| `conductor_set_manual_ceiling` | User tightens a ceiling (cannot exceed hardware max) |
| `conductor_heartbeat` | Worker posts a heartbeat — renews its lease |
| `conductor_get_worker_leases` | All active leases for a session: status, expiry, stall count |
| `conductor_abort_cascade` | Abort a session and recursively abort all sub-sessions |
| `conductor_get_resource_pressure` | Current headroom vs. active session's governance limits |
| `conductor_p2p_elect_master` | Initiate Joint Master negotiation with a connected peer |
| `conductor_p2p_federation_status` | Show the joint conductor tree with peer: authority mode, combined ceilings, online status |
| `conductor_p2p_reconcile` | After reconnect: review divergence summary, approve merge or discard |

---

### Conductor Panel Additions

**Session Health Bar** (always visible at top of Conductor Panel A):
```
┌─────────────────────────────────────────────────────────┐
│  Session Health                                          │
│  Depth: 2/3  Fan-out: 5/6  Cost: $0.42/$2.00  ● Normal │
│  Leases: 5 active  0 stalled  ───────────────────────── │
│  Hardware: Pro tier  Headroom: 68% free                  │
└─────────────────────────────────────────────────────────┘
```

The depth and fan-out gauges fill up toward their hardware-computed ceilings. When they hit 80%, the bar turns yellow. At ceiling, it turns red and new assignments are blocked with a clear message.

**P2P Federation Card** (visible when a peer session is linked):
```
┌─────────────────────────────────────────────────────────┐
│  P2P Federation — Alice's More AI            ● Active   │
│  Authority: You are Joint Master                        │
│  Combined ceiling: depth 3, fan-out 12                  │
│  Alice's workers: 6 active  ─  Your workers: 5 active  │
│  [ Swap Master ]  [ View Alice's Feed ]  [ Reconcile ]  │
└─────────────────────────────────────────────────────────┘
```

---

### Build Dependencies

Phase 9B requires:
- **Phase 9 (Conductor Mode)** — adds columns to `conductor_sessions`, adds role types to worker config JSON, extends existing commands
- **Phase 5 (AI Application Mesh)** — `cli_mesh_agents` table used for heartbeat routing
- **Phase 4 (P2P CLI Federation)** — `p2p_peers`, `p2p_cli_commands` used for Joint Master negotiation
- **Easy Button / Hardware Scan** — `system_profiles` table (migration 0181), `hardware_scan.rs`, `swarm_headroom.rs`

**Existing infrastructure that Phase 9B activates (no new code needed for these):**
- `file_reservation.rs` — lease expiry triggers auto-release (just needs the trigger)
- `loop_detector.rs` — stall escalation feeds into existing L5 logic
- `semantic_cache.rs` — `cache` role type automatically invokes this
- `audit_chain.rs` — cascade abort appends one entry per session aborted
- Phase 9's `context_broker.rs` P2P connection — already exists for routing; federation just adds the Joint Master layer on top

---

### The Strategic Takeaway

With Phase 9B complete, the architecture can honestly claim:

> **Governed recursive orchestration with deterministic operational control** across hardware tiers, P2P peers, and multi-vendor model pools.

That is not "AI chat." That is distributed execution infrastructure. The comparison set shifts from Copilot and ChatGPT to Kubernetes, distributed CI/CD, and HPC cluster management.

And because it's **local-first + federated** (not centralized), it avoids the failure modes of every SaaS agent platform:
- No single point of failure
- No billing collapse at scale (user pays per model call, not platform tax)
- No data leaving the machine without explicit cross-peer approval
- Governance lives at the edge, not in a cloud control plane

---

---

## 19. Phase 9C — Swarm Fault Recovery System

> **Core thesis: Great outcomes require planning for failure. The system must know how to recover, not just how to run.**

Phase 9B built the governance fabric. Phase 9C answers the next question every serious operator asks: *"When something goes wrong at scale — a zombie worker, an exhausted budget, a disconnected peer, a role violation — how do I get the system back to a working state cleanly and provably?"*

This phase closes 4 identified gaps from a self-critical adversarial review of Phase 9B, then adds recovery infrastructure: health reports, automated healing, and lightweight session checkpoints so the system can always answer "where were we, and can we get back there?"

---

### 9C.0 — Self-Critical Failure Analysis

The following table documents every known failure mode, its detection signal, the recovery path, and what "back to green" looks like. This is a **living document** — every new failure discovered in testing should be added here.

| Failure Mode | Severity | Detection Signal | Recovery Path | Back to Green |
|---|---|---|---|---|
| **Token budget exhausted mid-session** | HIGH | `check_token_budget` blocks dispatch; `conductor_get_health_report` shows `budget_critical` | Approve additional budget via `conductor_set_manual_ceiling` OR abort sub-session cascade | `estimated_total_cost_usd < max_token_budget_usd` and all dispatch unblocked |
| **Budget never accumulated** (Gap 1) | HIGH | Sessions always show $0 spent | Wire `conductor_record_cost` into LLM dispatch path | `estimated_total_cost_usd` increments correctly after every model call |
| **Child session ignores parent budget** (Gap 2) | HIGH | Child gets full tier-default budget regardless of parent state | `conductor_create_session` computes child share from parent remaining | Child `max_token_budget_usd ≤ parent_remaining / (siblings + 2)` |
| **Verifier writes files; execution_only calls LLM** (Gap 3) | HIGH | No enforcement; role stored but not checked | `check_worker_role_permission` blocks at dispatch | Role violations return GovernanceBlock before any write or LLM call |
| **Audit artifact never generated** (Gap 4) | MEDIUM | No `audit_artifact` events in conductor_events | Auto-generate on session abort and completion | Every terminal session has exactly one `audit_artifact` event |
| **Cascade abort race window** | MEDIUM | New child session created during BFS abort | Pre-mark root `abort_pending`; block new child creation | No orphaned sessions after abort; count matches expected |
| **Zombie worker holds reservation** | MEDIUM | `lease_expires_at < now()` + `released_at IS NULL` | `conductor_heal_session` releases expired leases + reservations | All reservations released; `conductor_get_health_report` shows zero zombies |
| **Clock skew breaks P2P leases** | MEDIUM | Remote worker appears stale to local session despite active heartbeats | Use `peer_clock_delta_secs` negotiated at handshake; adjust expiry comparisons | Lease expiry comparisons account for measured clock delta |
| **Capability envelope drift** | MEDIUM | VRAM consumed after envelope sent; Joint Master dispatches model-heavy work to exhausted peer | `conductor_get_resource_pressure` for remote peer (via P2P DataChannel ping) | Resource pressure checked for both local and remote before assignment |
| **Resource pressure (VRAM < 20%)** | LOW | `resource_pressure_mode = 'restricted'`; health report shows `headroom_restricted` | No new workers assigned; existing complete; `conductor_heal_session` checks recovery | `headroom_pct > 30` and `resource_pressure_mode = 'normal'` |
| **P2P disconnect mid-task** | LOW | Federation status → `degraded`; `disconnected_at` set | Each peer continues autonomous; `conductor_p2p_reconcile` on reconnect | Federation `status = 'active'`; reconciliation_json records what diverged |
| **`max_runtime_secs` never enforced** | LOW | Sessions run indefinitely | Background watchdog checks `started_at + max_runtime_secs < now()` | Expired sessions auto-paused; health report shows `runtime_exceeded` |

---

### 9C.1 — Gap 1: Token Budget Accumulation

> **Problem:** `check_token_budget` checks `estimated_total_cost_usd >= max_token_budget_usd` but nothing writes costs. Budget enforcement is structurally correct but functionally inert.

**Fix:** `conductor_record_cost(session_id, cost_usd)` — called after every LLM API response that returns token counts.

**Behavior:**
1. Update `conductor_sessions.estimated_total_cost_usd += cost_usd` for the session
2. Walk the parent chain and update each ancestor session's cost too (costs bubble up the hierarchy so the root conductor always knows total spend)
3. If updated cost ≥ `max_token_budget_usd`: emit `conductor_event` with `event_type = 'blocked'`, detail `budget_exhausted`

The API dispatch layer (wherever model calls happen) must call `conductor_record_cost` with the cost derived from the response's token count × the model's price-per-token from `api_catalog`.

---

### 9C.2 — Gap 2: Recursive Budget Propagation in Session Creation

> **Problem:** A child conductor session created under a Pro-tier parent receives the full Pro-tier default ($2.00) regardless of how much the parent has already spent.

**Fix:** In `conductor_create_session`, when `parent_session_id` is given:

```
parent_remaining = parent.max_token_budget_usd - parent.estimated_total_cost_usd
existing_children = COUNT(active/paused child sessions of this parent)
child_budget = parent_remaining / (existing_children + 2)
               -- +1 for this new child, +1 for parent's own continued-work buffer
child_budget = MAX(child_budget, 0.10)   -- floor: $0.10 minimum (prevent degenerate allocations)
child_budget = MIN(child_budget, tier_default)  -- cap at hardware-tier default
```

The child's `max_token_budget_usd` is set to `child_budget` in the governance column UPDATE after INSERT.

---

### 9C.3 — Gap 3: Role-Type Permission Enforcement

> **Problem:** `WorkerConfig.role_type` is stored in JSON and propagated to `conductor_worker_leases`, but nothing blocks a `verifier` from writing files or an `execution_only` worker from calling an LLM.

**Enforcement rules (CLI Bus level):**

| Role Type | Blocked operations | Permitted operations |
|---|---|---|
| `standard` | None | All (subject to trust_profile) |
| `synthesis` | `file_reservation`, `fs:write`, `ide:apply_edit` | Read sibling intent_logs, emit synthesis events |
| `verifier` | `file_reservation`, `fs:write`, `ide:apply_edit`, `fs:delete` | Read any file, read conductor_events, emit audit verdict |
| `cache` | All LLM dispatch (on cache hit) | Read semantic_cache; LLM only on cache miss |
| `execution_only` | All LLM dispatch (always) | Pre-approved shell command templates only |

**Implementation:** `check_worker_role_permission(pool, session_id, worker_model_id, operation)` returns `Err(GovernanceBlock)` when the operation violates the worker's role_type. The CLI Bus dispatch function calls this after the trust-domain check and before execution.

---

### 9C.4 — Gap 4: Audit Artifact Auto-Generation

> **Problem:** 9B.8 specced audit artifacts written at session termination, but neither abort nor completion paths generate them.

**Fix:** `generate_audit_artifact(pool, session_id)` — called automatically from:
- `conductor_abort_cascade` (once per aborted session)
- A new `conductor_complete_session` command (explicit completion by user or orchestrator)

The artifact is assembled from:
- Latest `system_profiles` row (hardware evidence)
- Session governance columns (ceiling proof)
- All `conductor_events` for this session (assignment log: allowed + denied)
- Budget columns (spend evidence)
- `conductor_p2p_federation` row if applicable (P2P evidence)

Inserted as `conductor_events.event_type = 'audit_artifact'`. The `detail_json` is the full artifact JSON. The artifact's SHA-256 hash is returned and appended to `audit_chain`.

---

### 9C.5 — Session Health Report

`conductor_get_health_report(session_id)` returns a structured summary of all active failure conditions for a session. The Conductor panel's Session Health Bar calls this every 30 seconds.

```json
{
  "session_id":   "cs-uuid",
  "overall":      "green | yellow | red",
  "issues": [
    { "code": "budget_critical",      "detail": "$1.89/$2.00 spent (94%)" },
    { "code": "zombie_workers",       "detail": "2 workers with expired leases" },
    { "code": "stale_reservations",   "detail": "3 file reservations from expired leases" },
    { "code": "headroom_restricted",  "detail": "VRAM headroom at 14% (threshold: 20%)" },
    { "code": "runtime_exceeded",     "detail": "Session running 4210s / 3600s limit" }
  ],
  "recommended_action": "run conductor_heal_session to clear 2 zombies + 3 reservations",
  "active_leases":     5,
  "stalled_leases":    2,
  "expired_leases":    0,
  "budget_pct_used":   94.0,
  "headroom_pct":      14.0
}
```

**Overall status:**
- `green` — no issues; all systems nominal
- `yellow` — one or more warnings (budget > 70%, headroom < 30%, 1+ stalled lease)
- `red` — immediate action needed (budget > 95%, headroom < 20%, zombie workers with reservations)

---

### 9C.6 — Automated Session Healing

`conductor_heal_session(session_id)` performs automated recovery of all self-correctable fault states:

```
1. Find all leases with status = 'expired' AND released_at IS NULL
   → Release their file reservations
   → Mark leases status = 'released'
   → Emit conductor_event: { event_type: 'blocked', detail: 'zombie_cleared' }

2. Find all file reservations where session lease is expired or released
   → Set released_at = now()

3. Read current headroom
   → If headroom > 30% AND resource_pressure_mode != 'normal':
       UPDATE resource_pressure_mode = 'normal'
       Emit: 'headroom_recovered'

4. Return HealResult: { leases_released, reservations_released, pressure_cleared, events_emitted }
```

What healing **cannot** fix (requires human decision):
- Budget exhaustion → must approve more funds or abort
- P2P split-brain → must run `conductor_p2p_reconcile`
- Role violations → must reassign task to appropriate role
- Runtime exceeded → must extend, pause, or abort

---

### 9C.7 — Lightweight Session Checkpoints

A checkpoint is a snapshot of a session's state before a risky operation. If the operation goes wrong, the user can return to the checkpoint by creating a new session pre-populated with the checkpoint's worker config and task description.

Checkpoints are **cheap** — they snapshot only the worker config JSON and session metadata, not file contents (those are tracked in `file_reservations` and source control).

```
Checkpoint reasons:
  'pre_assign'    — before adding a new worker
  'pre_broadcast' — before sending a directive to all workers
  'pre_abort'     — auto-created before cascade abort so you can review what would have been preserved
  'manual'        — user explicitly saves a checkpoint from the Conductor panel
```

**Usage flow:**
1. `conductor_create_checkpoint(session_id, reason)` → returns checkpoint_id
2. Something goes wrong (budget exhausted, wrong workers assigned, cascade abort)
3. `conductor_list_checkpoints(session_id)` → shows all checkpoints with timestamps
4. `conductor_restore_from_checkpoint(checkpoint_id)` → creates a NEW session pre-populated with the checkpoint's worker config (doesn't rewind the original — avoids mutation ambiguity)

---

### Database Schema

**Migration 0254 — `conductor_session_checkpoints`:**
```sql
CREATE TABLE conductor_session_checkpoints (
    id                TEXT    PRIMARY KEY,
    session_id        TEXT    NOT NULL REFERENCES conductor_sessions(id) ON DELETE CASCADE,
    checkpoint_reason TEXT    NOT NULL DEFAULT 'manual',
    session_snapshot  TEXT    NOT NULL DEFAULT '{}',   -- JSON of key conductor_sessions fields
    workers_snapshot  TEXT    NOT NULL DEFAULT '[]',   -- JSON of worker_config_json at this point
    task_description  TEXT    NOT NULL DEFAULT '',
    created_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_csc_session ON conductor_session_checkpoints(session_id, created_at);
```

---

### Tauri Commands

| Command | Purpose |
|---|---|
| `conductor_record_cost` | Accumulate LLM cost against a session (Gap 1 fix); bubbles cost up parent chain |
| `conductor_get_health_report` | Full health status: issues, overall rating, recommended action |
| `conductor_heal_session` | Auto-release expired leases + stale reservations + reset pressure mode |
| `conductor_check_role_permission` | Check if a worker's role_type allows a given operation (Gap 3 infrastructure) |
| `conductor_create_checkpoint` | Snapshot session state before risky operation |
| `conductor_list_checkpoints` | All checkpoints for a session with timestamps and reasons |

> **`conductor_complete_session`** (the explicit session-completion path that triggers audit artifact generation) is added to `conductor_mode.rs` as Phase 9C extends the existing module.

---

### "Back to Green" Protocol

When the Conductor panel shows `overall: red`, follow this decision tree:

```
1. Run conductor_get_health_report
   ├── zombie_workers or stale_reservations?
   │     └── Run conductor_heal_session → auto-clears both
   ├── budget_critical (> 95% spent)?
   │     ├── Option A: conductor_set_manual_ceiling("max_token_budget_usd", new_value)
   │     └── Option B: conductor_abort_cascade(session_id, cascade=true)
   │                   → audit artifact auto-generated → review what completed
   ├── headroom_restricted?
   │     └── Wait for user activity to reduce → conductor_heal_session detects recovery
   ├── runtime_exceeded?
   │     ├── Option A: conductor_set_manual_ceiling("max_runtime_secs", extended_value)
   │     └── Option B: conductor_abort_cascade → checkpoint + restart with reduced scope
   └── p2p_degraded?
         └── Wait for peer reconnect → conductor_p2p_reconcile(federation_id, "merge")

2. After healing, re-run conductor_get_health_report
   └── overall = "green" → session resumes normal operation

3. If manual intervention failed:
   conductor_create_checkpoint(session_id, "pre_abort")
   conductor_abort_cascade(session_id, cascade=true)
   → review audit artifact → create new session from checkpoint
```

**Rule: never delete a failed session's audit trail.** Aborted sessions and their events are retained permanently. The checkpoint + new session pattern means you keep the evidence and start fresh cleanly.

---

### Build Dependencies

Phase 9C requires:
- **Phase 9** — `conductor_mode.rs` (session lifecycle)
- **Phase 9B** — `fractal_swarm.rs` (governance checks, worker leases, cascade abort)
- **Migration 0251** — governance columns on `conductor_sessions`
- **Migration 0252** — `conductor_worker_leases`

Existing infrastructure Phase 9C activates:
- `audit_chain.rs` — audit artifact hash appended here
- `file_reservation.rs` — heal releases reservations via `released_at = now()`
- `semantic_cache.rs` — `cache` role enforcement queries this before LLM dispatch

---

---

## 20. Phase 10 — Swarm Observatory

> **"Without visibility you end up in the wild west."**
>
> Capability without observability is ungoverned. Phase 10 is the read-only lens that makes every governance decision, every budget move, every worker assignment, and every audit event visible to an operator in real time. No new migrations — everything reads from tables already built in Phases 9, 9B, and 9C.

### Problem Statement

After Phases 9 + 9B + 9C, the platform can:
- Spawn deep fractal swarms with hardware-adaptive governance ceilings
- Detect zombie workers, stale reservations, and budget pressure
- Automatically heal degraded sessions and generate EU AI Act audit artifacts

What it **cannot** yet do is **show you any of this at a glance.** A Conductor session is opaque until you know which table to query and which session ID to use. The Observatory removes that gap.

---

### Design Principles

| Principle | Implementation |
|---|---|
| **Read-only** | Every Observatory command is a SELECT — zero side effects, safe to poll continuously |
| **No new tables** | Reads from: `conductor_sessions`, `conductor_worker_leases`, `conductor_events`, `conductor_session_checkpoints`, `conductor_p2p_federation`, `file_reservations`, audit chain |
| **Operator-first output** | Structs designed for direct display in a dashboard panel — human-readable fields, computed heat/status levels |
| **Single call per view** | Each command returns a self-contained payload; UI never needs to join multiple calls |

---

### Command Overview

| Command | Purpose |
|---|---|
| `observatory_conductor_tree` | Full session hierarchy with depth, status, worker count, budget spent, lease health |
| `observatory_agent_lineage` | Spawn chain + event summary for a single session (who created it, what it did, how it ended) |
| `observatory_budget_heatmap` | Cost distribution across the session tree — heat levels `cool/warm/hot/critical` |
| `observatory_execution_dag` | Task flow as directed graph nodes extracted from `conductor_events` |
| `observatory_audit_timeline` | Ordered event log for audit replay, filterable by session + event type |
| `observatory_bottleneck_analysis` | Active failure surface scan: zombie workers, file contention, budget pressure, degraded federations |
| `observatory_live_summary` | Single aggregated dashboard metric call — the "green light / red alert" panel feed |

---

### Command Specifications

#### `observatory_conductor_tree`

**Input:** `root_session_id: Option<String>` — if None, returns all top-level sessions (depth 0)  
**Output:** `Vec<ConductorTreeNode>`

```rust
pub struct ConductorTreeNode {
    pub session_id: String,
    pub parent_session_id: Option<String>,
    pub depth: i64,
    pub role: String,          // "orchestrator" | "worker" | "verifier" | "synthesizer"
    pub status: String,        // "active" | "completed" | "aborted"
    pub worker_count: i64,     // active workers under this session
    pub budget_usd: f64,       // max_token_budget_usd ceiling
    pub spent_usd: f64,        // estimated_total_cost_usd
    pub budget_pct: f64,       // spent / budget * 100
    pub active_leases: i64,
    pub zombie_leases: i64,    // leases with status = 'stalled' or 'expired'
    pub created_at: String,
    pub last_event_at: Option<String>,
}
```

**Data sources:** `conductor_sessions` (self-join on parent_session_id), `conductor_worker_leases` (count by session_id + status)

---

#### `observatory_agent_lineage`

**Input:** `session_id: String`  
**Output:** `AgentLineage`

```rust
pub struct AgentLineage {
    pub session_id: String,
    pub created_by_model: Option<String>,
    pub parent_session_id: Option<String>,
    pub depth: i64,
    pub role: String,
    pub status: String,
    pub total_events: i64,
    pub event_summary: Vec<EventTypeSummary>,  // grouped count by event_type
    pub checkpoints: Vec<CheckpointBrief>,     // id, reason, created_at
    pub final_outcome: Option<String>,         // last event_type before completed/aborted
}

pub struct EventTypeSummary {
    pub event_type: String,
    pub count: i64,
}

pub struct CheckpointBrief {
    pub checkpoint_id: String,
    pub reason: String,
    pub created_at: String,
}
```

**Data sources:** `conductor_sessions`, `conductor_events`, `conductor_session_checkpoints`

---

#### `observatory_budget_heatmap`

**Input:** `root_session_id: Option<String>`  
**Output:** `Vec<BudgetHeatNode>`

```rust
pub struct BudgetHeatNode {
    pub session_id: String,
    pub depth: i64,
    pub budget_usd: f64,
    pub spent_usd: f64,
    pub budget_pct: f64,
    pub heat: String,    // "cool" (< 50%) | "warm" (50–74%) | "hot" (75–94%) | "critical" (≥ 95%)
    pub role: String,
    pub status: String,
}
```

**Heat thresholds:**
- `cool` — spent < 50% of ceiling
- `warm` — spent 50–74%
- `hot` — spent 75–94%
- `critical` — spent ≥ 95% (action required)

---

#### `observatory_execution_dag`

**Input:** `session_id: String, limit: Option<i64>` (default 200)  
**Output:** `ExecutionDag`

```rust
pub struct ExecutionDag {
    pub session_id: String,
    pub nodes: Vec<DagNode>,
    pub edges: Vec<DagEdge>,
}

pub struct DagNode {
    pub id: String,          // event_id
    pub event_type: String,
    pub label: String,       // truncated payload summary
    pub timestamp: String,
    pub actor_id: Option<String>,
}

pub struct DagEdge {
    pub from_id: String,     // prior event_id (by timestamp order)
    pub to_id: String,
}
```

**Logic:** Events ordered by `created_at`; each event's `from_id` is the immediately preceding event in the same session. Produces a linear chain (DAG simplification valid for single-session views; multi-session views can be composed from lineage data).

---

#### `observatory_audit_timeline`

**Input:** `session_id: Option<String>, event_type_filter: Option<String>, limit: Option<i64>` (default 500)  
**Output:** `Vec<AuditTimelineEntry>`

```rust
pub struct AuditTimelineEntry {
    pub event_id: String,
    pub session_id: String,
    pub event_type: String,
    pub payload_summary: String,    // first 200 chars of payload JSON
    pub actor_id: Option<String>,
    pub created_at: String,
}
```

**Use case:** Compliance replay — auditor selects a session, scrolls the complete ordered event log, can filter to a specific event type (e.g., `"budget_warning"`, `"worker_assigned"`, `"audit_artifact_generated"`).

---

#### `observatory_bottleneck_analysis`

**Input:** _(none)_  
**Output:** `BottleneckReport`

```rust
pub struct BottleneckReport {
    pub zombie_workers: Vec<ZombieWorker>,
    pub stale_reservations: Vec<StaleReservation>,
    pub budget_critical_sessions: Vec<String>,   // session_ids at ≥ 95% spend
    pub degraded_federations: Vec<String>,        // federation_ids with status = 'degraded'
    pub pressure_mode_sessions: Vec<String>,      // sessions with resource_pressure_mode != 'normal'
    pub total_issues: i64,
    pub overall_severity: String,    // "none" | "warning" | "critical"
}

pub struct ZombieWorker {
    pub lease_id: String,
    pub session_id: String,
    pub model_id: String,
    pub lease_expires_at: String,
    pub stall_count: i64,
}

pub struct StaleReservation {
    pub reservation_id: String,
    pub session_id: String,
    pub resource_path: String,
    pub reserved_at: String,
}
```

**Severity rules:**
- `none` — zero issues across all categories
- `warning` — any zombie workers, stale reservations, or pressure-mode sessions
- `critical` — any budget-critical sessions or degraded federations

---

#### `observatory_live_summary`

**Input:** _(none)_  
**Output:** `LiveSummary`

```rust
pub struct LiveSummary {
    pub active_sessions: i64,
    pub total_workers: i64,
    pub zombie_workers: i64,
    pub active_federations: i64,
    pub degraded_federations: i64,
    pub budget_critical_sessions: i64,
    pub total_spent_usd: f64,
    pub sessions_with_checkpoints: i64,
    pub overall: String,    // "green" | "yellow" | "red"
    pub snapshot_at: String,
}
```

**Overall logic:**
- `green` — zero zombies, zero critical budgets, zero degraded federations
- `yellow` — any zombies or pressure-mode sessions, no critical budgets/federations
- `red` — any budget-critical sessions or degraded federations

This is the single call the Conductor dashboard panel polls to decide whether to show a green checkmark, yellow caution, or red alert.

---

### Data Sources (no new migrations)

| Table | Used by |
|---|---|
| `conductor_sessions` | tree, lineage, heatmap, live_summary |
| `conductor_worker_leases` | tree, bottleneck, live_summary |
| `conductor_events` | lineage, execution_dag, audit_timeline |
| `conductor_session_checkpoints` | lineage |
| `conductor_p2p_federation` | bottleneck, live_summary |
| `file_reservations` | bottleneck (stale reservations) |

---

### Build Details

**Module:** `src-tauri/src/commands/swarm_observatory.rs`  
**Migrations:** None (read-only)  
**Tauri commands registered (7):**

| Command | Handler |
|---|---|
| `observatory_conductor_tree` | Read session hierarchy |
| `observatory_agent_lineage` | Single-session lineage |
| `observatory_budget_heatmap` | Cost heat levels |
| `observatory_execution_dag` | Event chain as DAG |
| `observatory_audit_timeline` | Ordered audit replay |
| `observatory_bottleneck_analysis` | Active failure surface |
| `observatory_live_summary` | Dashboard aggregation |

---

### Build Dependencies

Phase 10 requires:
- **Phase 9** — `conductor_sessions`, `conductor_events` tables
- **Phase 9B** — `conductor_worker_leases`, `conductor_p2p_federation`, governance columns on sessions
- **Phase 9C** — `conductor_session_checkpoints`, `estimated_total_cost_usd` column
- **Phase 6** — `file_reservations` table (stale reservation scan)

No external crates required beyond those already in Cargo.toml.

---

*CLI Roadmap v2.1 — More AI by Trier OS — 2026-05-21*  
*v1.7: All buildable phases complete — Ph 1–9 + Ph 7 + Ph 8 + Ph 3E + Ph 3G shipped; 3 phases blocked on external vendors (3B-lsp, 3C-pipe, 3D-pipe)*  
*v1.8: Phase 9B Hardware-Adaptive Fractal Swarm Governance spec added — hardware-adaptive ceilings, heartbeat leases, cascading abort, role compression, P2P Joint Master*  
*v1.9: Phase 9B enhanced — Signed Peer Capability Envelope (9B.0), Recursive Budget Propagation (9B.7), Audit Artifact (9B.8); migration 0253 updated with capability JSON columns*  
*v2.0: Phase 9B fully built (cargo-check clean). Phase 9C Swarm Fault Recovery System specced and built: 4 gap closures + health report + session healing + checkpoints; migration 0254*  
*v2.1: Phase 10 Swarm Observatory specced and built: 7 read-only query commands, conductor tree, budget heatmap, bottleneck analysis, audit timeline, live summary; `swarm_observatory.rs`, no new migrations*  
*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*
