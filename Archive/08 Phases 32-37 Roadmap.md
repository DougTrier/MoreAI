# Phases 32–37 Roadmap — Governance & Security Stack

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** All phases implemented in code — roadmap documents the architecture  

> **Core thesis:** The governance stack is what separates More AI from every other AI tool. Others optimize for developer speed. More AI is the platform you can bring to a regulated industry, hand to a compliance officer, and let them read the audit trail. Phases 32–37 are the complete implementation of that promise.

---

## Stack Overview

```
Phase 37 — Cryptographic Audit Chain (tamper-evident record of everything)
    ↑ feeds
Phase 36 — Negotiated Autonomy Protocol (agent asks for more mid-task)
    ↑ proposal basis from
Phase 33 — Pre-Execution Plan Simulation (dry run before multi-step runs)
    ↑ pattern data from        ↑ risk scores from
Phase 32 — Reasoning Memory    Phase 34 — Adversarial Security Swarm
    Layer (system-level        (Builder + Adversary agents; two-layer check)
    operational patterns)
    ↑
Phase 19B — MCP Server         Phase 20B — Bounded Autonomy
Integration (MCP Host +        Guardrails (Execution Profiles +
MCP Server bidirectional)      EU AI Act compliance mode)
```

---

## Phase 32 — Reasoning Memory Layer

**Status:** Implemented (migration 0055)

### Purpose

System-level self-knowledge. Not user data — the system learns about its own behavior.

**What it stores:** Patterns the system discovers about its own operational characteristics.

Examples:
- "3D server fails when Video server holds the GPU simultaneously"
- "Claude Sonnet outperforms GPT-4o-mini on this user's code tasks by 23%"
- "Workflow runs with 5+ steps on this machine exhaust VRAM above 12 GB"
- "PDF extraction takes 3x longer than expected when input > 50 pages"

**This is NOT the Context Registry (Phase 11).** Phase 11 stores user context. Phase 32 stores system operational intelligence. Different schema, different purpose.

### Architecture

- `reasoning_memory` table (migration 0055) — pattern entries with confidence scores, observation counts, timestamps
- Auto-detected patterns are **advisory until user-confirmed** in Settings → Intelligence
- Confirmed patterns feed: Smart Router (better model selection) and Phase 33 simulation (pattern-aware risk scoring)

### Pattern types

| Pattern type | Example | Usage |
|---|---|---|
| `resource_conflict` | GPU contention between servers | Prevents concurrent operations that would OOM |
| `model_performance` | Model A > Model B for this user's task type | Router preference |
| `workflow_failure` | Step N fails when X precondition unmet | Simulation pre-check |
| `latency_anomaly` | Operation X takes 5x expected time | User warning |
| `cost_pattern` | Task type X averages $0.023/run | Cost estimation |

### Critical Rule

All patterns start as advisory. User reviews and confirms in Settings → Intelligence. Confirmed patterns become authoritative. This is never autonomous behavior modification.

### Database: migration 0055 (`reasoning_memory`)

---

## Phase 33 — Pre-Execution Plan Simulation

**Status:** Implemented (migration 0056)

### Purpose

Before any multi-step workflow executes, a dry-run simulation estimates cost, time, risk, and checks against Phase 32 patterns. The user sees this as an approval screen: "Here's the plan. Here are the risks. Here's the cost. Approve?"

**Default trigger:** Shown for workflows with 3+ steps. Single-step runs skip it entirely.

### Simulation is purely deterministic Rust

No LLM calls in the simulation path. The simulation reads:
- Workflow step graph
- Phase 32 patterns (resource conflicts, failure patterns)
- VRAM budget (estimated from active servers + incoming model sizes)
- Policy constraints (governance folder + ANTIGRAVITY rules)
- Historical run data for this task type

### SimulationReport structure

```json
{
  "workflow_id": "...",
  "steps": [
    {
      "step": "analyze_firmware",
      "model": "deepseek-v4-pro",
      "estimated_tokens": 4200,
      "estimated_cost": "$0.0042",
      "estimated_duration_s": 12,
      "risk_level": "low",
      "policy_check": "PASS",
      "pattern_matches": []
    }
  ],
  "total_cost_estimate": "$0.0087",
  "total_duration_estimate": "24s",
  "risk_level": "low",
  "blocking_issues": [],
  "approval_required": false
}
```

### Risk levels and behavior

| Risk level | Behavior |
|---|---|
| LOW | Simulation shown briefly; auto-proceeds after 3s unless user stops |
| MEDIUM | Simulation shown; "Approve" button required |
| HIGH | Simulation shown; manual approval required; reason must be logged |
| CRITICAL | Blocked entirely. Cannot be approved. Requires plan revision. |

### Blocking conditions (always CRITICAL → blocked)

- Step requests permission beyond `permission_ceiling`
- Pattern match: known resource conflict that would cause crash
- Governance hash mismatch (ANTIGRAVITY.md tampered)
- Cost estimate exceeds user-configured monthly cap
- Step targets a path outside declared working directory

### Database: migration 0056 (`plan_simulation`, `preflight_reports`)

---

## Phase 19B — MCP Server Integration

**Status:** Implemented (inside Bridge Agent)

### Purpose

More AI implements MCP (Model Context Protocol) bidirectionally: as both a Host (calling external MCP servers) and a Server (exposing local models to external clients).

**Why this matters:** MCP is the 2026 universal AI interoperability standard. Without it, More AI agents are isolated from the broader tooling ecosystem. With it, agents can call any of 2000+ published MCP servers — PostgreSQL, GitHub, Slack, filesystem, web search — as tools.

### MCP Host mode

- More AI agents call external MCP servers
- Per-connection tool allow-lists (only approved tools callable)
- `mcp_connections` table stores connections, credentials (via `keys.db`), and allow-lists
- Governance Folder enforcement applies to all external MCP calls

### MCP Server mode

- External MCP clients (Claude Desktop, Cursor, VS Code Continue) connect to local More AI models
- Exposes local Ollama models, swarm, skills, and knowledge base as MCP tools
- Same governance policy layer as direct prompts — no bypass

### Integration point

Lives inside the Bridge Agent (Phase 19A). Uses the same Axum server with a `/mcp` JSON-RPC endpoint.

### Database

`mcp_connections` table in `more_ai.db` (external connection registry). MCP credentials stored in `keys.db` (SEC-18 key store pattern).

---

## Phase 20B — Bounded Autonomy Guardrails

**Status:** Implemented

### Purpose

Explicit, user-configurable autonomy limits on every workflow and skill. Before any autonomous execution, the user declares what the agent is allowed to do — enforced at the Rust command layer, not at the UI layer.

### Execution Profiles

| Profile | Behavior | When to use |
|---|---|---|
| **Full Auto** | All steps run autonomously within declared scope | High-trust, low-risk, repetitive workflows |
| **Supervised** | Low-risk steps auto; high-risk steps require approval | Default for most agentic tasks |
| **Manual Gate** | Every step requires approval | New or sensitive workflows |
| **Time-Boxed** | Steps auto within window; fail-safe to DENIED after timeout (default 15 min) | Background tasks that should self-terminate |

### EU AI Act Compliance Mode

When enabled (Settings → Governance → EU AI Act):
- Governance hash recorded per session (SHA-256 of active ANTIGRAVITY.md)
- Human oversight required for any `risk_level: high` step
- Audit export available as PDF/Markdown for regulatory submission
- Blocks Full Auto profile for steps with `risk_level >= high`

### Enforcement

Enforcement is in the Rust command layer. The profile setting cannot be bypassed by UI manipulation. A `risk_level: high` step in a Full Auto profile with EU compliance mode enabled will fail with a governance block error — not silently proceed.

### Profile storage

Per-skill and per-workflow, persisted in `more_ai.db`. The profile for a given execution is immutable after the workflow starts — cannot be escalated mid-run.

---

## Phase 34 — Adversarial Security Swarm

**Status:** Implemented (migration 0057)

### Purpose

For every self-build or high-stakes agentic task: a Builder Agent and an Adversary Agent run in parallel. The Adversary's sole mandate is finding security holes, logic drift, and prompt injection before any output passes the Quality Gate.

### Two-layer architecture

**Layer 1 — Deterministic Rust (always runs):**
- Policy check against governance rules
- Injection pattern detection (prompt injection, jailbreak patterns)
- Known CVE class matching for synthesized code
- Path traversal detection in file operations
- No LLM calls — deterministic, fast, cannot be tricked

**Layer 2 — LLM adversary (opt-in, for `risk_level: high`):**
- Semantic logic drift detection
- Intent misalignment check ("does this code do what the spec says?")
- Cross-model adversarial challenge: adversary model is different provider from builder model

### Verdicts

| Verdict | Meaning | Action |
|---|---|---|
| `pass` | No issues found | Output proceeds to human review or execution |
| `hold` | Non-critical issues found | Human must review issues before proceeding |
| `reject` | Critical finding | Output discarded entirely; cannot be overridden |

### EU AI Act connection

EU AI Act Article 9 requires high-risk AI systems to identify and reduce foreseeable risks before execution. The `SecurityReport` stored per session satisfies that audit requirement. Every Phase 28 self-build and Phase 42 firmware plan routes through Phase 34 automatically.

### Database: migration 0057 (`adversarial_reviews`, `security_reports`)

---

## Phase 37 — Cryptographic Audit Chain

**Status:** Implemented (migration 0060, `model_scores.db`)

### Purpose

Every significant agentic event is permanently recorded in a tamper-evident SHA-256 hash chain. Like git commits, but for AI decisions: each entry chains to the previous, making any tampering detectable.

### Chain structure

```
Entry N-1: [prev_hash + action_type + payload_hash + timestamp] → entry_hash_N-1
                                                                          │
Entry N:   [entry_hash_N-1 + action_type_N + payload_hash_N + ts_N] → entry_hash_N
                                                                          │
Entry N+1: [entry_hash_N + action_type_N+1 + ...]                  → entry_hash_N+1
```

Any tampering with any past entry breaks all subsequent hashes — verifiable with `verify_audit_chain(session_id)`.

### Entry types

| Entry type | Triggered by |
|---|---|
| `SessionStart` | Any agentic session begins |
| `GovernanceSnapshot` | ANTIGRAVITY.md hash recorded at session start |
| `SimulationRun` | Phase 33 simulation result |
| `AdversaryReport` | Phase 34 security verdict |
| `ExecutionProfileSet` | Phase 20B profile declared for this run |
| `NegotiationProposal` | Phase 36 agent proposes deal modification |
| `NegotiationResponse` | Human accepts/declines/counters |
| `SkillCompiled` | Phase 12 Skill Builder output |
| `WorkflowStepComplete` | Each step in a multi-step workflow |
| `AASContextLoaded` | Phase 35 AAS constraints injected |
| `SelfEvolutionApplied` | Phase 28 self-build applied |
| `FirmwarePlanApproved` | Phase 42 firmware plan human approval |
| `SessionComplete` | Session finishes (success, partial, cancelled) |

### Export formats

- **Markdown** — human-readable audit report
- **JSON** — machine-processable (for integration with external compliance tools)
- **PDF** — regulatory submission (EU AI Act Article 12/13/14/17)

### Regulatory scope

| EU AI Act article | Requirement | Coverage |
|---|---|---|
| Article 12 | Record-keeping for high-risk AI systems | Full chain export |
| Article 13 | Transparency and provision of information | GovernanceSnapshot + SimulationRun entries |
| Article 14 | Human oversight | NegotiationProposal/Response + ExecutionProfile entries |
| Article 17 | Quality management system | AdversaryReport + SecurityReport entries |

### Database

- `audit_entries` table in `more_ai.db` (migration 0060)
- Hash chain checkpoints also persisted to `model_scores.db` (separate file, independent tamper evidence)

---

## Governance Stack — Dependency Map

```
Phase 37 (Audit Chain)
    └── depends on: 11 ✅, 20B, 33, 34, 36

Phase 36 (Negotiated Autonomy)
    └── depends on: 20B, 33, 29 ✅

Phase 34 (Adversarial Swarm)
    └── depends on: 12 ✅, 33, 20B

Phase 33 (Plan Simulation)
    └── depends on: 32

Phase 32 (Reasoning Memory)
    └── depends on: (none — foundational)

Phase 20B (Bounded Autonomy)
    └── depends on: (none — extends governance layer already present)

Phase 19B (MCP Integration)
    └── depends on: Phase 19A (Bridge Agent core)
```

All phases in this stack are implemented. Phase 36 (Negotiated Autonomy Protocol) has its own separate roadmap document covering the UI and negotiation flow in detail.
