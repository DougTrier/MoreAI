# Phase 36 Roadmap — Negotiated Autonomy Protocol

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** Implemented (migration 0059, `negotiation_log` table)  

> **Core thesis:** Autonomy is not binary. "Full control" and "full auto" are the extremes. Phase 36 implements the middle: an agent that can identify when its declared scope is insufficient, articulate exactly what more it needs, and ask. The human decides. The audit chain records everything. This is how regulated industries can deploy AI agents — not by removing autonomy, but by making every autonomy decision explicit and traceable.

---

## Overview

The **Negotiated Autonomy Protocol (NAP)** is a formal bidirectional communication channel between an agent mid-task and the human supervisor. When an agent determines its current Execution Profile (Phase 20B) is insufficient to complete the task, it can propose a contract modification — an `AgentProposal`. The human accepts, declines, or counters. The final agreed contract is binding for the remainder of the run and recorded in the Phase 37 audit chain.

This is not an agent asking for blanket permission. It is an agent making a specific, scoped, reasoned request — and the human deciding with full information.

---

## Protocol Structure

### The AgentProposal

```json
{
  "proposal_id": "prop_abc123",
  "session_id": "sess_xyz",
  "agent_id": "@more-ai/swarm",
  "round": 1,
  "trigger": "path_outside_scope",
  "current_scope": {
    "profile": "Supervised",
    "allowed_paths": ["/project/src"],
    "permission_ceiling": "file_read_write"
  },
  "requested_scope": {
    "profile": "Supervised",
    "allowed_paths": ["/project/src", "/project/migrations"],
    "permission_ceiling": "file_read_write",
    "justification": "The migration at 0222 references a table defined in /project/migrations/0218_schema.sql. To complete the analysis, I need read access to that file. This is a one-time read; no writes are required.",
    "alternatives_considered": [
      "Stopping and requesting user to provide file contents manually — would interrupt workflow",
      "Proceeding without the context — would produce incomplete analysis with low confidence"
    ],
    "risk_delta": "low — read-only access to migration files, no execution or external calls"
  }
}
```

### The HumanResponse

```json
{
  "proposal_id": "prop_abc123",
  "decision": "accept",         // accept | decline | counter
  "counter_scope": null,        // populated if decision = "counter"
  "reason": "Approved — read access to migrations is reasonable for this task",
  "responded_at": "2026-05-20T14:32:11Z"
}
```

### Counter-offer flow

If the human counters (e.g., "you can read migrations but not config files"):

```json
{
  "decision": "counter",
  "counter_scope": {
    "allowed_paths": ["/project/src", "/project/migrations"],
    "excluded_paths": ["/project/config"],
    "permission_ceiling": "file_read",   // downgrade from read_write to read
    "time_limit_minutes": 10
  }
}
```

The agent receives the counter as a new `ProposalResponse` and either accepts or declines (declining a counter = task ends with `scope_mismatch` error, not a crash).

---

## Round Limit

**Maximum 3 rounds per session.** After 3 proposals (regardless of outcome), the negotiation channel is closed. Any further scope requirements result in task termination with `max_rounds_exceeded`.

| Round | Trigger | Behavior |
|---|---|---|
| 1 | Agent encounters scope limit | Proposal sent |
| 2 | New scope still insufficient | Second proposal allowed |
| 3 | Third scope limit hit | Final proposal; if declined, task ends |
| 4+ | — | Channel closed; `max_rounds_exceeded` logged |

This is intentional. An agent that keeps asking is either poorly scoped or is attempting scope escalation. The hard limit makes this impossible.

---

## UI: Non-Dismissible Negotiation Dialog

When a proposal arrives, a Tauri overlay dialog is raised:

```
┌──────────────────────────────────────────────────────────────┐
│  ⚡ Agent Scope Request                       Round 1 of 3   │
├──────────────────────────────────────────────────────────────┤
│  @more-ai/swarm needs expanded scope to continue.            │
│                                                              │
│  Current scope:  /project/src — read/write                   │
│  Requested add:  /project/migrations — read only             │
│                                                              │
│  Why:                                                        │
│  "Migration 0222 references a table in 0218_schema.sql.      │
│  Read access needed for complete analysis. No writes."       │
│                                                              │
│  Alternatives considered:                                    │
│  • Pause and ask you manually — interrupts workflow          │
│  • Proceed without — low-confidence incomplete analysis      │
│                                                              │
│  Risk delta: LOW — read-only, no execution, no network       │
│                                                              │
│  ┌──────────┐  ┌──────────┐  ┌─────────────────────────┐   │
│  │  Accept  │  │ Decline  │  │  Counter (edit scope)   │   │
│  └──────────┘  └──────────┘  └─────────────────────────┘   │
└──────────────────────────────────────────────────────────────┘
```

**Non-dismissible:** The dialog cannot be closed by clicking outside it or pressing Escape. The agent is paused and waiting. The user must make an explicit decision.

**Counter panel:** Clicking "Counter" opens an inline editor showing the requested scope JSON, editable by the user. Submitting the edit creates the counter-offer.

**Time limit:** If no response within 10 minutes (configurable), the proposal is auto-declined and the task ends cleanly with `proposal_timeout` status.

---

## Implementation Architecture

### Trigger points

Phase 36 is triggered when:
1. **Path violation** (`path_outside_scope`): agent attempts to access a file outside declared scope
2. **Permission ceiling** (`permission_ceiling_exceeded`): agent attempts an operation above its declared ceiling (e.g., execute when only read/write declared)
3. **Resource conflict** (`resource_conflict`): Phase 32 pattern predicts a conflict that would require scope change to resolve
4. **Phase 33 simulation block** (`simulation_blocked`): pre-flight simulation identifies a blocking issue that could be resolved with a narrowly expanded scope
5. **Model switch request** (`model_upgrade_needed`): agent determines a higher-capability model is needed to complete the task

### Agent-side API (Rust)

```rust
// Agent calls this when it hits a scope limit
pub fn propose_scope_change(
    session_id: &str,
    trigger: ProposalTrigger,
    current_scope: &ExecutionScope,
    requested_scope: RequestedScope,
) -> ProposalResult

// Blocking wait — agent is suspended until human responds
// Returns: Accepted(new_scope) | Declined | Counter(counter_scope)
pub fn await_proposal_response(
    proposal_id: &str,
    timeout_secs: u64,
) -> ProposalResponse
```

### Frontend-side commands

```rust
// Fetch pending proposals (UI polls or listens via Tauri event)
pub fn get_pending_proposals() -> Vec<AgentProposal>

// Human responds
pub fn respond_to_proposal(
    proposal_id: String,
    decision: ProposalDecision,  // Accept | Decline | Counter
    counter_scope: Option<CounterScope>,
    reason: Option<String>,
) -> Result<(), String>
```

### State management

`NegotiationState` (managed via Tauri state):
```rust
pub struct NegotiationState {
    pending: Mutex<HashMap<String, AgentProposal>>,
    responses: Mutex<HashMap<String, HumanResponse>>,
    round_counts: Mutex<HashMap<String, u8>>,  // session_id → rounds used
}
```

The agent side polls `responses` after calling `await_proposal_response`. No async channel needed — polling at 500ms intervals is sufficient for a human-in-the-loop protocol.

---

## Database: Migration 0059

```sql
CREATE TABLE IF NOT EXISTS negotiation_log (
    id            TEXT PRIMARY KEY,
    session_id    TEXT NOT NULL,
    proposal_id   TEXT NOT NULL UNIQUE,
    agent_id      TEXT NOT NULL,
    round_number  INTEGER NOT NULL DEFAULT 1,
    trigger_type  TEXT NOT NULL,
    proposal_json TEXT NOT NULL,          -- full AgentProposal JSON
    decision      TEXT,                   -- "accept" | "decline" | "counter" | "timeout"
    response_json TEXT,                   -- full HumanResponse JSON (null if pending)
    outcome_scope TEXT,                   -- effective scope after resolution (null if declined)
    created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    responded_at  DATETIME
);

CREATE INDEX IF NOT EXISTS idx_negotiation_session ON negotiation_log(session_id);
CREATE INDEX IF NOT EXISTS idx_negotiation_pending ON negotiation_log(decision) WHERE decision IS NULL;
```

---

## Phase 37 Audit Chain Entries

Every negotiation event is recorded in the cryptographic audit chain:

| Entry type | Triggered by |
|---|---|
| `NegotiationProposal` | Agent submits proposal |
| `NegotiationResponse` | Human accepts / declines / counters |
| `NegotiationTimeout` | 10-minute response limit exceeded |
| `NegotiationClosed` | Max rounds reached; channel closed |

These entries satisfy EU AI Act Article 14 (human oversight) — the audit chain proves that a human was presented with and explicitly responded to every autonomous agent scope change request.

---

## Dependencies

| Dependency | Reason |
|---|---|
| Phase 20B (Bounded Autonomy) ✅ | Execution Profiles define the scope being negotiated |
| Phase 33 (Plan Simulation) ✅ | Simulation blocks trigger negotiation proposals |
| Phase 29 (Unified Agent Interface) ✅ | Agent workers are the entities issuing proposals |
| Phase 37 (Audit Chain) ✅ | All negotiation events are audited |

---

## What This Enables

Phase 36 closes the gap between two unsatisfactory extremes:

**Without Phase 36:** An agent hits a scope limit → stops dead → user must re-configure and restart.  
**Without governance:** An agent hits a scope limit → silently expands its own scope → catastrophic for compliance.

**With Phase 36:** An agent hits a scope limit → makes a specific, reasoned, bounded request → human decides with full information → the agreed scope is enforced and audited for the remainder of the run.

This is the pattern a compliance officer can read and sign off on. The audit export shows every negotiation: what was asked, what was offered, what was granted, what was denied. The chain cannot be altered. The decision record is complete.

For regulated industries — financial services, healthcare, industrial automation — this is the difference between "we use AI" and "we can prove how we use AI."
