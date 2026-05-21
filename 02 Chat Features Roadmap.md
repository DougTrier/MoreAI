# Chat Features Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** Planned — implementation follows CLI Bus Phase 1  

> **Core thesis:** Chat is the entry point for every idea. Most AI chat tools stop there — the idea lives and dies in the conversation. Chat Pipeline turns the conversation into a structured, executable plan that the orchestrator can run. The user never writes a prompt template. They just talk.

---

## Feature 1 — Chat Pipeline (Structured Chat-to-Orchestrator Pipeline)

### Overview

The Chat tab gains a single **`[ Plan ]`** button. Pressing it converts a conversation into a staged artifact pipeline: Roadmap → Task List → Orchestrator Handoff. The user stays in natural language throughout. The system handles structure, propagation, and artifact synchronization.

**Two-tab design:**

| Tab | Name | Purpose |
|---|---|---|
| Tab 1 | Chat | Normal conversation — unchanged. Step 1 of the pipeline. |
| Tab 2 | Plan | Three-pane artifact view. Generated from Tab 1. View-only. |

---

### Tab 1 — Chat (unchanged + Plan button)

The existing chat interface is untouched. One addition: a `[ Plan ]` button in the chat header.

**When the user presses `[ Plan ]`:**

A small modal appears with two choices:

| Choice | Behavior |
|---|---|
| **Move Chat to Plan** | Current Tab 1 conversation becomes Step 1 input. Tab 2 opens and starts generating artifacts from existing transcript. Chat continues in Tab 1 as normal. |
| **Start from Scratch** | Current chat saved to history. Tab 1 cleared. Tab 2 opens fresh. User begins a new conversation specifically for planning. |

After either choice, Tab 2 becomes active.

---

### Tab 2 — Plan (Three-Pane Artifact View)

Three panes side by side. Each pane is an artifact generated from the pipeline.

```
┌──────────────────────────────────────────────────────────────────────────┐
│  Plan   Based on: "Bee bot offline wake word" — May 20, 14:32            │
│                                           [ Lock All & Send to Orchestrator ] │
├────────────────────┬──────────────────────┬─────────────────────────────┤
│   ROADMAP.md       │   TASK_LIST.md        │   ORCHESTRATOR_INTAKE.md    │
│   (Step 2)         │   (Step 3)            │   (Step 4)                  │
│                    │                       │                             │
│   [rendered MD]    │   [rendered MD]       │   [rendered MD]             │
│                    │                       │                             │
│                    │                       │                             │
│                    │                       │                             │
│   ── ── ── ── ──  │   ── ── ── ── ──      │   ── ── ── ── ──            │
│   Save MD          │   Save MD             │   Save MD                   │
│   Copy             │   Copy                │   Copy                      │
│   Send to Chat     │   Send to Chat        │   Send to Chat              │
│   Lock Version     │   Lock Version        │   Lock Version              │
│   Compare Prev     │   Compare Prev        │   Compare Prev              │
└────────────────────┴──────────────────────┴─────────────────────────────┘
```

**Separator bars are draggable.** Pane widths are persisted to `localStorage` as percentages so the layout survives app restarts and window resizes.

```json
// localStorage key: more_ai_plan_pane_widths
{ "roadmap": 33, "tasklist": 37, "handoff": 30 }
```

Default on first open: equal thirds. After any drag: saved immediately.

---

### Pipeline Flow

**Tab 1 is Step 1. Tab 2 panes are Steps 2–4.**

```
Tab 1 — Chat (Step 1: Discovery)
        │
        │ streams partial transcript
        ▼
Step 2 — Roadmap Agent
        │ watches Tab 1
        │ drafts ROADMAP.md continuously
        │ cannot finalize until Tab 1 is locked
        ▼
Step 3 — Task Agent
        │ watches Step 2 stable sections
        │ builds TASK_LIST.md incrementally
        │ cannot finalize until Step 2 is locked
        ▼
Step 4 — Handoff Agent
        │ watches Step 2 + Step 3
        │ builds ORCHESTRATOR_INTAKE.md
        │ cannot finalize until Step 3 is locked
        ▼
[ Lock All & Send to Orchestrator ]
        │
        ▼ Phase 29 resolve_intent
        ▼ Phase 33 Plan Simulation (dry-run)
        ▼ Phase 37 Audit Chain (SessionStart)
        ▼ Execution
```

**Key rule:** Downstream agents can draft from live upstream context, but cannot finalize until upstream is locked.  
**Speed benefit:** By the time the user finishes talking, Steps 2–4 are already drafted and waiting for approval.

---

### Artifacts

**Step 2 — ROADMAP.md**

What we're building and why. Generated from the Tab 1 conversation.

```markdown
# Roadmap: Bee Bot Offline Wake Word

## Goal
Add offline wake-word detection so the Bee Bot works without network.

## Why
Current wake word requires cloud round-trip. Users in industrial settings
may have no reliable internet. Local detection removes this dependency.

## Phases
- Phase A: Evaluate local wake-word engines (Porcupine, openWakeWord, Whisper-tiny)
- Phase B: Integrate chosen engine into bee_bot.rs subprocess
- Phase C: Settings UI for wake word configuration
- Phase D: Power management — microphone listener in low-power mode
```

**Step 3 — TASK_LIST.md**

Discrete executable tasks, each with an ID. Generated from Step 2.

```markdown
# Task List: Bee Bot Offline Wake Word

TASK-101: Research wake-word engines — benchmark Porcupine vs openWakeWord on Windows
TASK-102: Add wake_word_engine field to bee_bot config schema
TASK-103: Implement openWakeWord subprocess bridge in bee_bot.rs
TASK-104: Add microphone permission check on wake-word enable
TASK-105: Add Settings → Bee Bot → Wake Word section
TASK-106: Add low-power mic listener mode (background thread, minimal CPU)
TASK-107: Write integration test: wake word triggers agent conversation start
```

**Step 4 — ORCHESTRATOR_INTAKE.md**

The complete handoff pack. Generated from Steps 2 + 3. This is what `[ Lock All & Send to Orchestrator ]` sends to Phase 29.

```markdown
# Orchestrator Intake: Bee Bot Offline Wake Word

## Summary
Add offline wake-word detection to bee_bot.rs. No cloud round-trip required.

## Stack context
- Target file: src-tauri/src/commands/bee_bot.rs
- Config schema: bee_bot_config table (more_ai.db)
- Settings UI: Settings → Bee Bot section

## Task sequence
TASK-101 → TASK-102 → TASK-103 → TASK-104 → TASK-105 → TASK-106 → TASK-107

## Acceptance criteria
- Wake word triggers agent start without network
- Settings UI shows wake word enable/disable + word configuration
- Integration test passes

## Execution profile
Supervised (default) — high-risk steps require approval

## Rollback
TASK-103 failure: revert bee_bot.rs changes, disable wake_word_enabled flag
```

---

### Refinement Loop

**Artifacts are not edited directly. They are refined through conversation.**

When the user wants to change something:

1. Open any pane in Tab 2
2. Click **`Send to Chat`** — pastes the artifact into Tab 1 chat: *"Here's the current ROADMAP.md — what needs to change?"*
3. User replies naturally in Tab 1
4. Pipeline detects which sections changed
5. Downstream artifacts regenerate (full regeneration in v1; incremental in v2)

**Example:**

```
User in Tab 1:
"Actually I want to support both Porcupine and openWakeWord — let the user pick"

ROADMAP.md patches:
+ Phase A updated: evaluate both, expose selection in settings

TASK_LIST.md regenerates affected tasks:
+ TASK-102 updated: add wake_word_engine enum (porcupine | openwakeword)
+ TASK-103 split into TASK-103a (openWakeWord) and TASK-103b (Porcupine)
+ TASK-105 updated: settings dropdown for engine selection

ORCHESTRATOR_INTAKE.md updates:
+ Task sequence updated
+ Acceptance criteria updated
```

The user stayed in natural language. The system handled propagation.

---

### Pane Controls

Each pane has the following controls (below the rendered artifact):

| Control | Action |
|---|---|
| **Save MD** | Save artifact to disk as `{artifact_name}_{timestamp}.md` |
| **Copy** | Copy full artifact content to clipboard |
| **Send to Chat** | Paste artifact into Tab 1 with a clarification prompt |
| **Lock Version** | Freeze this version. Downstream can still regenerate; this version is saved. |
| **Compare Prev** | Diff view: current version vs. last locked version |

**Tab 2 header controls:**

| Control | Action |
|---|---|
| Breadcrumb | "Based on: {chat title} — {timestamp}" — shows which conversation this plan is derived from |
| **Lock All & Send to Orchestrator** | Finalizes all three artifacts → Phase 29 `resolve_intent` → Phase 33 simulation → execution |

---

### Version Tracking

Each artifact regeneration creates a new version. Versions are persisted so the user can always compare and revert.

Each version records:
- Content (full MD)
- Content hash (SHA-256)
- Which Tab 1 message caused the regeneration
- Timestamp

This gives a complete history: *"The task list changed at 14:47 because the user said 'support both wake word engines'."*

Phase 37 audit chain records each artifact version with causality — satisfying audit requirements for planning decisions.

---

### Governance Integration

The Chat Pipeline does not bypass governance. It extends it upstream:

| Gate | Where it applies |
|---|---|
| Phase 20B Execution Profile | Declared at "Lock All & Send to Orchestrator" — before any command runs |
| Phase 33 Plan Simulation | Runs on ORCHESTRATOR_INTAKE before execution starts |
| Phase 34 Adversary L1 | Scans TASK_LIST for scope violations before handoff |
| Phase 37 Audit Chain | All pipeline sessions logged: `PipelineSessionStart`, `ArtifactGenerated`, `ArtifactLocked`, `PipelineSentToOrchestrator` |

---

### Database

New tables (migration number assigned at implementation time):

```sql
CREATE TABLE IF NOT EXISTS pipeline_sessions (
    id              TEXT PRIMARY KEY,
    title           TEXT,               -- derived from first Step 1 message
    source_chat_id  TEXT,               -- if "Move Chat to Plan", ref to chat session
    step1_transcript TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'active',  -- active | locked | sent
    locked_at       DATETIME,
    sent_at         DATETIME,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS pipeline_artifacts (
    id              TEXT PRIMARY KEY,
    session_id      TEXT NOT NULL REFERENCES pipeline_sessions(id),
    step            INTEGER NOT NULL,   -- 2, 3, or 4
    artifact_type   TEXT NOT NULL,      -- roadmap | task_list | handoff
    content_md      TEXT NOT NULL,
    content_hash    TEXT NOT NULL,
    version         INTEGER NOT NULL DEFAULT 1,
    caused_by_msg   TEXT,               -- Step 1 message that triggered this version
    locked          INTEGER NOT NULL DEFAULT 0,
    created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_pipeline_artifacts_session ON pipeline_artifacts(session_id, step);
```

---

### Commands (Rust)

New commands in `src-tauri/src/commands/chat_pipeline.rs`:

```rust
create_pipeline_session(source_chat_id?: String, transcript?: String) → PipelineSession
get_pipeline_session(session_id: String) → PipelineSession
list_pipeline_sessions() → Vec<PipelineSession>
delete_pipeline_session(session_id: String) → Result<(), String>

// Streaming generation
generate_artifact(session_id: String, step: u8) → SSE stream

// Artifact management
get_artifacts(session_id: String) → Vec<PipelineArtifact>
lock_artifact(session_id: String, step: u8) → PipelineArtifact
send_artifact_to_chat(session_id: String, step: u8) → String  // returns prefilled chat message

// Handoff
lock_and_send_to_orchestrator(session_id: String, execution_profile: String) → IntentPlanId
```

---

### Build Order

| Step | Task | Prerequisite |
|---|---|---|
| 1 | `pipeline_sessions` + `pipeline_artifacts` DB migration | — |
| 2 | `chat_pipeline.rs` — create/get/list/delete session | Migration |
| 3 | `generate_artifact` — Step 2 (Roadmap Agent, SSE) | Step 2 |
| 4 | `generate_artifact` — Step 3 (Task Agent, SSE) | Step 3 |
| 5 | `generate_artifact` — Step 4 (Handoff Agent, SSE) | Step 4 |
| 6 | Tab 2 React component — 3-pane layout, draggable separators, localStorage widths | Step 5 |
| 7 | `[ Plan ]` button in Tab 1 chat header + modal | Step 6 |
| 8 | Pane controls (Save, Copy, Send to Chat, Lock, Compare) | Step 6 |
| 9 | `lock_and_send_to_orchestrator` → Phase 29 handoff | Phase 29 ✅ |
| 10 | Phase 33 simulation gate at handoff | Phase 33 ✅ |
| 11 | Phase 37 audit entries for pipeline events | Phase 37 ✅ |

**v2 (after v1 ships):**
- Incremental invalidation — only regenerate affected downstream sections on Step 1 change
- Concurrent real-time drafting — Step 2 drafts as user types in Step 1 (streaming pipeline mode)

---

## Feature 2 — (Reserved)

Future chat features appended here as they are designed.
