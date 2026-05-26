# DugBee Roadmap
## The Conversational Operating Layer for More AI

> "DugBee is not thinking everything. DugBee is coordinating environments and roles."
> — ChatGPT architectural review, May 2026

---

## Vision Statement

DugBee starts as a friendly assistant bot and evolves into a **conversational command-and-control environment for intelligent systems**. The goal is not AI that does everything — it is AI that coordinates specialists, preserves human cognitive bandwidth, enforces governance, and makes complex multi-agent orchestration feel like a natural conversation.

The killer workflow:

```
Human idea
→ DugBee assembles specialists
→ Moderated discussion
→ Roadmap generated
→ Task list generated
→ Swarm executes
→ Verifier validates
→ DugBee summarizes outcome
```

That is not "chatting with AI." That is **conversational operational orchestration.**

---

## Design Principles (Non-Negotiable)

| Principle | Rule |
|---|---|
| **DugBee is the moderator, not the executor** | DugBee coordinates, routes, and summarizes. It does not run commands unilaterally. |
| **One voice, one floor controller** | No simultaneous agent speech. Strict turn order always. Human interrupts first. |
| **Hard gate on all destructive operations** | No action outside the application without explicit user approval and read-back. |
| **Conversational provenance** | Every response is attributed (🟣 Claude / 🟢 ChatGPT / 🔵 local). Users always know who said what. |
| **Cognitive bandwidth preservation** | Swarm output is compressed into briefing queue. Humans get digested intelligence, not raw noise. |
| **Governance before autonomy** | Trust levels are earned: Draft Only → Assisted → Trusted → Autonomous. |
| **Approval gate for outward-facing actions** | Social posts, shell commands, file writes, API calls — all narrated before execution, confirmed first. |

---

## Phase Overview

| Phase | Name | Status |
|---|---|---|
| D1 | OS Skills + Info Skills | ✅ Complete |
| D2 | Shell Skill Registry | 🔲 Planned |
| D3 | Agent → DugBee Briefing Bus | 🔲 Planned |
| D4 | Voice Conversation Mode + Wake Word | ✅ Complete |
| D5 | Work Assist — Diagnostics + Repair | 🔲 Planned |
| D6 | Document Generation Agent | 🔲 Planned |
| D7 | Governed Social Campaign Automation | 🔲 Planned |
| D8 | "Assemble the Room" — Multi-Agent Meeting Facilitation | 🔲 Planned |
| D9 | Screen Awareness — Observe-Only Mode | 🔲 Planned |
| D10 | Ambient Operational Intelligence | 🔲 Future |

---

## Phase D1 — OS Skills + Info Skills ✅ COMPLETE

**Shipped:** May 2026

### What it does
- Open applications by voice command (`dugbee_os.rs`)
- Tell time, weather by city, distance between places
- Auto-detect user location from external IP (ip-api.com, cached per session)
- Live news headlines by category (BBC RSS, no API key)
- Spelling, math, definitions via Tauri commands (`dugbee_skills.rs`)

### Key architectural decisions
- Session location cache: `OnceLock<Mutex<Option<UserLocation>>>` — hits ip-api.com once per session only
- BBC RSS parsed with simple `<item>/<title>` scanning — no XML dep needed
- CORS middleware added to `bee_server.py` — this was the root cause fix for "Smooth Voice never worked"

### Commands wired into `bee_get_response`
- "where am I" → auto-location
- "what's the weather [in X]" → auto-location fallback
- "distance from X to Y" → one-place version uses auto-location as origin
- "what's in the news [tech/world/us/sports/science]" → BBC live feed
- "open [app]" → shell launch via OS skills

---

## Phase D2 — Shell Skill Registry 🔲 PLANNED

### Goal
A structured, governed registry of shell execution templates. DugBee can invoke skills by name — never raw shell text.

### Architecture

```
Skill manifest (JSON):
{
  "id": "flush_dns",
  "name": "Flush DNS Cache",
  "tier": 2,
  "command": "ipconfig /flushdns",
  "requires_approval": true,
  "reversible": true,
  "description": "Clears the Windows DNS resolver cache",
  "success_pattern": "Successfully flushed"
}
```

### Safety tiers

| Tier | Type | Approval required? | Examples |
|---|---|---|---|
| 1 | Read-only gather | No | ipconfig /all, Get-Printer, nslookup, ping |
| 2 | Reversible repair | Yes (voice/click) | Flush DNS, restart spooler, clear print queue |
| 3 | Irreversible | Hard gate + read-back | Delete files, disable accounts, GPO edits |
| ❌ BLOCKED | Always blocked | Cannot be approved | Domain join, VM power ops, AD account delete |

### Files to create
- `src-tauri/src/commands/shell_skill_registry.rs` — CRUD + invoke + tier validation
- `src-tauri/resources/shell_skills.json` — default skill manifests
- Migration for `shell_skills` table in `more_ai.db`
- UI: DugBee Settings → Shell Skills panel (view, enable/disable per tier)

---

## Phase D3 — Agent → DugBee Briefing Bus 🔲 PLANNED

### Goal
Internal background agents (swarm workers, scheduler, calibration engine) can push briefings directly to DugBee's queue. DugBee reads them one at a time in Briefing Mode.

### Briefing Contract

```rust
pub struct BriefingEvent {
    pub id: String,
    pub agent_id: String,          // "swarm-worker-3"
    pub role: String,              // "calibration" | "scheduler" | "pipeline"
    pub summary: String,           // ≤2 sentences, conversationally readable
    pub detail_ref: Option<String>,// ID pointing to full result in DB
    pub priority: BriefingPriority,// High | Normal | Low
    pub action_needed: bool,
    pub suggested_replies: Vec<String>,
    pub timestamp: String,
}
```

### How it works
1. Any Rust command can call `vc_push_briefing(event)` to enqueue
2. DugBee Briefing Mode shows `queue_depth` badge in VCC
3. User says "read my briefings" or clicks 📬 → DugBee reads summary aloud
4. Suggested reply chips appear in VCC — user clicks or speaks to respond
5. Detail is available via `detail_ref` for full drill-down

### Files to modify
- `voice_conductor.rs` — `vc_push_briefing()` already exists, wire callers
- `swarm_dispatch.rs`, `scheduler.rs`, `execution_summary.rs` → push briefings on completion
- `VoiceControlCenter.tsx` — briefing queue section with chip replies already built

---

## Phase D4 — Voice Conversation Mode + Wake Word ✅ COMPLETE

**Shipped:** May 2026

### What it does
- **Conversation Mode** (🎙️ button) — mic auto-reopens after every DugBee response
- **Wake Word** — "Hey DugBee" → mic opens for command, no button press needed
- **Push-to-Talk** — default, safest; click to speak, DugBee answers, stops
- **STOP** — red button in VCC, or say "stop listening" / "stop talking" / "be quiet"
- **Agent routing by voice** — "ask Claude X", "ask ChatGPT X" → DugBee speaks response with attribution badge
- **Panel Mode** — "panel with Claude and ChatGPT" → strict three-way turn order

### Voice routing syntax (natural language)

| User says | What happens |
|---|---|
| "ask Claude to review this" | Routes question to Anthropic API, DugBee speaks response |
| "ask ChatGPT for another approach" | Routes to OpenAI API |
| "have the local model summarize this" | Routes to Ollama |
| "panel with Claude and ChatGPT" | Activates Panel Mode, turn order starts |
| "end panel" | Returns to DugBee-only mode |
| "back to DugBee" | Clears active agent routing |
| "stop listening" / "stop talking" / "be quiet" | Emergency STOP — kills TTS + mic |

### Voice attribution (conversational provenance)

| Badge | Agent | Why it matters |
|---|---|---|
| 🟣 Claude says | Anthropic | Swarms can disagree — users need to know the source |
| 🟢 ChatGPT says | OpenAI | Confidence divergence tracking |
| 🔵 local model says | Ollama | Offline vs. cloud output distinction |

Attribution is **not cosmetic** — it is conversational provenance. When agents disagree or a verifier rejects a plan, users need to know which model made which claim.

### Key architectural decisions
- `voice_conductor.rs` — global `OnceLock<RwLock<VoiceConductorInner>>` — no AppHandle needed
- Spoken word limit: 100 words / ~30 seconds. `truncate_to_spoken_limit()` finds sentence boundary.
- All voice system prompts: "2–3 sentences max, no markdown, spoken language"
- Panel Mode: user → agent_a → agent_b → user. `stop_flag` checked between agents so user can interrupt mid-panel.

---

## Phase D5 — Work Assist: Diagnostics + Repair 🔲 PLANNED

### Origin
"I am working through a problem at work in AD or vSphere. I startup More AI and start asking questions and it can guide me step by step while looking at my screen."

### Goal
DugBee can diagnose and optionally repair common IT problems — DNS, printing, disk, services, network — using a gather → analyze → speak → gate → execute loop.

### The loop

```
GATHER (Tier 1, automatic, no approval):
  Run safe read-only commands
  ipconfig /all, nslookup, ping, Get-Printer, Get-Service, etc.
  ↓
ANALYZE (AI, structured prompt):
  Send structured data to Claude
  "Here are the system readings. What's wrong? What's the fix?
   3 sentences, spoken language, no jargon."
  ↓
SPEAK (DugBee reads diagnosis):
  "Your DNS server at 10.1.1.5 isn't responding consistently.
   I recommend flushing DNS. Want me to do that?"
  ↓
APPROVAL GATE (Tier 2+):
  User says "yes" or clicks Confirm
  ↓
EXECUTE (governed shell):
  ipconfig /flushdns
  ↓
VERIFY + REPORT:
  Re-run gather → confirm fix → DugBee speaks result
```

### Planned diagnostic skills

| Skill | Tier | Gather commands | Possible repair |
|---|---|---|---|
| `diagnose_dns` | 1→2 | ipconfig, nslookup, ping 8.8.8.8 | ipconfig /flushdns (T2) |
| `diagnose_printer` | 1→2 | Get-Printer, Get-Service Spooler, Get-PrintJob | Restart-Service Spooler (T2) |
| `diagnose_disk` | 1 | Get-Volume, Get-PSDrive | Report only (no auto-repair) |
| `diagnose_network` | 1→2 | ping, tracert, ipconfig | ipconfig /release + /renew (T2) |
| `diagnose_services` | 1 | Get-Service [name] | Restart-Service [name] (T2 with approval) |
| `diagnose_eventlog` | 1 | Get-EventLog -Newest 20 | Report only |

### Hard-blocked operations (cannot be approved regardless of mode)

- Disable AD accounts
- Delete AD objects
- VM power operations (shutdown, snapshot deletion, vSphere actions)
- Domain join / unjoin
- GPO creation or modification
- DNS/DHCP server record deletion
- Any action that modifies domain-level infrastructure

### Files to create
- `dugbee_skills.rs` — add `diagnose_*` functions
- `bee.rs` — add intent detection for "DNS issue", "printer offline", "can't print", "slow internet"
- `shell_skill_registry.rs` — execute Tier 2 commands after approval
- `bee_templates.json` — add skill_diagnose_* templates for NLU assist

---

## Phase D6 — Document Generation Agent 🔲 PLANNED

### Origin
"DugBee, open Word and write me a paper on the dairy life in summary based on the book I have in this directory."

### Goal
DugBee can read source material from a local directory, summarize it via AI, draft a document, and open it in Word (or write it to a file).

### Pipeline

```
Intent: "write a paper on X from directory Y"
  ↓
fs::list_files(directory) → find .pdf/.txt/.docx/.md
  ↓
fs::read_file() per file → chunked content
  ↓
voice_conductor::query_anthropic(structured_prompt):
  "Summarize this source material into a 3-page paper.
   Topic: X. Format: introduction, body, conclusion.
   Written for general readers."
  ↓
Write output to: ~/Documents/DugBee_Drafts/[topic].md
  ↓
dugbee_os::open_application("winword") → open the file
  ↓
DugBee speaks: "I created a three-page summary in Word
               based on your [source] archive.
               Would you like references added?"
```

### Supported output formats
- `.md` → Markdown (opens in IDE or Notepad)
- `.txt` → Plain text
- `.docx` → Word (via Word COM automation or pandoc)

### Files to create
- `dugbee_skills.rs` — `generate_document(topic, source_dir, format)` function
- `bee.rs` — intent detection: "write a paper", "summarize this book", "draft a report"
- `bee_templates.json` — `skill_document_generate` template

---

## Phase D7 — Governed Social Campaign Automation 🔲 PLANNED

### Origin
"DugBee, open LinkedIn and make a post about More AI every 4 hours talking about features that users can really benefit from. Keep it under 50 words."

### Goal
Governed, scheduled social media posts with campaign memory, approval gates, and audit logging. Not "AI go post" — **Governed Campaign Automation**.

### Automation trust levels

| Level | Description | Approval required? |
|---|---|---|
| Draft Only | AI writes, user reviews and manually posts | Always |
| Assisted | DugBee presents draft, says "post it?" | Per post |
| Trusted Campaign | Pre-approved campaign rules, auto-queue | At campaign setup |
| Autonomous | Fully automatic within hard constraints | Campaign setup only |

Users start at Draft Only and graduate to higher levels by running campaigns in supervised mode.

### Campaign Memory (prevents spam/repetition)

```sql
CREATE TABLE campaign_memory (
    id           INTEGER PRIMARY KEY,
    campaign_id  TEXT NOT NULL,
    platform     TEXT NOT NULL,       -- 'linkedin', 'twitter', 'reddit'
    topic_used   TEXT NOT NULL,
    post_text    TEXT NOT NULL,
    posted_at    TEXT,
    approved_by  TEXT,                -- 'user' | 'auto'
    reactions    INTEGER DEFAULT 0,
    clicks       INTEGER DEFAULT 0
);
```

Before drafting the next post, planner queries: "What topics used in the last 30 posts?" → never repeats within rolling 30-post window.

### Pipeline

```
Campaign intent (voice or UI form):
  "Post about More AI features every 4 hours,
   50 words max, Draft Only mode"
  ↓
Campaign Planner agent:
  - Reads app features from knowledge graph
  - Reads campaign_memory → avoids repetition
  - Creates 8–10 post content calendar
  ↓
Copywriter agent (Claude):
  - Drafts each post to constraints
  - Tone: practical, specific, non-hypey
  ↓
Compliance verifier:
  - Character count, repetition check, tone check
  ↓
[Draft Only / Assisted] → Review queue for human
[Trusted / Autonomous] → Schedule to execution queue
  ↓
Scheduler fires every 4h:
  - Checks approval status
  - Posts via AI Web Agent (browser.rs) — no OAuth needed
  - Logs to audit_chain.rs (timestamp + content + authorization level)
  ↓
DugBee reports: "Posted #3 of 8. Next in 4 hours.
                 Engagement on post #1: 12 reactions."
```

### What DugBee already knows for content
- All app features (from knowledge graph)
- Calibration benchmark results
- Swarm configuration patterns
- Intelligence roadmap milestones
- Cost savings proofs (from money ledger)
- Phase completion history

### Files to create
- `social.rs` — campaign CRUD + scheduling
- `marketing.rs` — copywriter agent integration (already exists, extend)
- `growth.rs` — analytics + engagement tracking (already exists, extend)
- Migration: `campaign_memory` table in `more_ai.db`
- UI: Campaign Manager panel under Platform tab

---

## Phase D8 — "Assemble the Room": Multi-Agent Meeting Facilitation 🔲 PLANNED

### Origin
"DugBee, open Copilot and Claude Desktop. I want you to initiate a conversation between them and assign an agent in Chat to document a roadmap and task list."

### Vision
DugBee becomes the **meeting facilitator** — not the smartest model, not the executor, but the **coordinator, moderator, note-taker trigger, workflow initiator, and conversational operating layer.**

### The killer phrase: "DugBee, assemble the room."

User says what they want to accomplish. DugBee:
1. Opens the needed applications
2. Assigns participants and roles
3. Sets the objective
4. Moderates the conversation with strict turn order
5. Captures outputs
6. Hands off to a documentation agent
7. Delivers the roadmap/task list as an artifact

### Conversation Topology Management

The biggest engineering challenge is preventing chaos when you have:
- Multiple live agents
- Voice
- CLI
- MCP
- Swarms
- Humans

**AI Meeting Governance** controls:

| Control | Mechanism |
|---|---|
| Speaking turns | Voice conductor turn order (already built) |
| Time limits | Per-turn spoken word limit (100 words / ~30s) |
| Delegate agents | Role assignment at session start |
| Summarization checkpoints | DugBee summarizes every 3–5 turns |
| Objective tracking | Session goal stored, progress checked |
| Emergency stop | STOP button / "be quiet" kills everything |

### Session roles

| Role | Agent | Responsibility |
|---|---|---|
| Moderator | DugBee | Floor control, routing, time management |
| Primary speaker | User-selected (Claude/ChatGPT/Ollama) | Main problem-solving intelligence |
| Reviewer | Second agent (optional) | Challenges, alternative approaches |
| Documenter | Internal swarm agent | Captures roadmap + task list in real time |
| Verifier | Calibration engine | Validates outputs against known good patterns |

### Step-by-step orchestration

| Step | System responsible |
|---|---|
| Launch apps | OS Skill Registry (D2) |
| Attach communication channel | CLI Bus + MCP bridge |
| Define session objective | User voice intent → Orchestrator |
| Assign speaking order | DugBee turn manager |
| Assign documentation agent | Internal swarm (existing swarm infrastructure) |
| Capture outputs | Memory system + transcript |
| Generate roadmap | Planner agent |
| Generate task list | Task decomposition agent |
| Store artifacts | Project memory (memory.db) |
| Summarize for user | DugBee spoken summary |

### Files to create
- `voice_conductor.rs` — extend session management with objective tracking
- `meeting_facilitator.rs` — session roles, agenda, transcript capture
- `task_decomposer.rs` — convert discussion output into task list
- `session_transcript.rs` — real-time capture + summarization checkpoints

---

## Phase D9 — Screen Awareness: Observe-Only Mode 🔲 PLANNED

### Origin
"I am working through a problem in AD or vSphere. I startup More AI and start asking questions and it can guide me step by step while looking at my screen."

### Goal
DugBee can optionally observe what application is currently active and provide contextually-aware guidance. **Observe-only first. Never acts on screen content without explicit user request.**

### Progression model

| Mode | DugBee capability | User trigger |
|---|---|---|
| Observe Only | Sees active app, can answer "what am I looking at" | Always available |
| Suggest | Proactively offers guidance when it recognizes a known workflow | User enables in settings |
| Assisted | Walks user step-by-step through a procedure | User explicitly asks |
| Guided Action | Proposes specific commands/clicks with approval gate | User explicitly asks per action |

### Contextual playbooks (examples)

| Active app | DugBee knows |
|---|---|
| Active Directory Users & Computers | Account management, OU structure, group membership, reset password workflow |
| vSphere Client | VM management, snapshot operations, datastore browsing, host health |
| Windows PowerShell | Current context (ISE vs terminal), history, available modules |
| DNS Manager | Zone records, forward/reverse lookup, forwarder config |
| Group Policy Management | GPO linking, scope, WMI filters |

### Hard-blocked actions (screen-aware mode)

Even in Guided Action mode, DugBee **never suggests or executes:**
- Disable AD account
- Delete AD object
- Remove VM snapshot
- Shutdown/restart VM
- Modify domain DNS records
- Create or link GPOs

These require the user to perform the action themselves, with DugBee only describing the steps.

### Files to create
- `screen_observer.rs` — Tauri window focus monitoring (accessible without screenshot)
- `dugbee_skills.rs` — `get_active_application()` + `get_screen_context()` functions
- `playbook_parser.rs` — already exists, extend with AD/vSphere playbooks
- `bee_templates.json` — context-aware templates per application

---

## Phase D10 — Ambient Operational Intelligence 🔲 FUTURE

### Vision
Wake word + AirPods = **carrying an operational intelligence layer with you.**

This is the point where More AI stops feeling like "using software" and starts feeling like having an always-present expert colleague who understands your environment, your tools, and your workflow.

### What becomes natural

- "Hey DugBee, what's wrong with this server?" (while looking at vSphere alert)
- "Hey DugBee, write up what we just decided." (after a call)
- "Hey DugBee, remind me what the ticket said about the DNS issue."
- "Hey DugBee, run the deployment checklist for me."
- "Hey DugBee, assemble the room — I need Claude, ChatGPT, and the local model on this architecture question."

### Requirements before this is possible
- D5 Work Assist complete
- D8 Meeting Facilitation complete
- D9 Screen Awareness complete
- Memory system mature (project_memory.rs + conversation continuity)
- Reliable offline Piper TTS (AirPod latency < 400ms)
- Wake word false-positive rate < 1 per hour

---

## The Three Interaction Models

### 1. Conversational Assistance (available now)
User types or speaks → DugBee responds with information or navigation. Single-turn. No external effects.

### 2. Guided Operational Assistance (D5 + D6)
User describes a problem → DugBee gathers data → analyzes → proposes action → user approves → DugBee executes → reports result. Multi-step. Reversible actions with approval gate.

### 3. Orchestrated Multi-Agent Operations (D7 + D8)
User states intent → DugBee assembles specialists → moderated session → artifacts generated → outcome summarized. Full pipeline. Outward-facing actions require campaign-level governance.

---

## The Governance Stack

All three interaction models run through the same governance layer:

```
┌─────────────────────────────────────────────────────────────┐
│  INTENT LAYER                                               │
│  bee.rs — NLU intent detection, confidence scoring          │
├─────────────────────────────────────────────────────────────┤
│  ROUTING LAYER                                              │
│  voice_conductor.rs — agent selection, turn management      │
├─────────────────────────────────────────────────────────────┤
│  SKILL LAYER                                                │
│  dugbee_skills.rs — safe gather, analysis, report          │
│  shell_skill_registry.rs — tier-checked execution           │
├─────────────────────────────────────────────────────────────┤
│  APPROVAL GATE                                              │
│  DugBee narrates action → waits for "yes" or click         │
│  Tier 3 reads back command text before executing            │
├─────────────────────────────────────────────────────────────┤
│  EXECUTION LAYER                                            │
│  std::process::Command — governed shell execution           │
│  browser.rs — web automation                                │
│  dugbee_os.rs — application launch                          │
├─────────────────────────────────────────────────────────────┤
│  AUDIT LAYER                                                │
│  audit_chain.rs — SHA-256 hash chain of every action        │
│  bee_log_turn — conversation transcript                     │
│  campaign_memory — outbound action history                  │
└─────────────────────────────────────────────────────────────┘
```

---

## Files Modified / Created This Session (May 2026)

| File | Change |
|---|---|
| `src-tauri/src/commands/voice_conductor.rs` | NEW — 16 Tauri commands, Panel Mode, agent routing, briefing queue |
| `src-tauri/src/commands/dugbee_skills.rs` | Auto-location, live news (BBC RSS), news category routing |
| `src-tauri/src/commands/bee.rs` | Agent routing, voice global commands, panel orchestration |
| `src-tauri/src/commands/mod.rs` | voice_conductor, dugbee_os, dugbee_skills, port_registry declared |
| `src-tauri/src/lib.rs` | 16 voice_conductor commands registered |
| `bee_server.py` | CORS middleware added — root cause fix for "Smooth Voice never worked" |
| `src/components/VoiceControlCenter.tsx` | NEW — full Voice Control Center panel UI |
| `src/components/BeeStrip.tsx` | VCC button, conversation mode, wake word, attribution badge, STOP wiring |
| `src/components/BeeStrip.css` | New button styles (conv mode, VCC, attribution badge) |
| `src-tauri/resources/bee_templates.json` | skill_news_help, skill_location_help added |

---

## Next Actions

### Immediate (next session)
- [ ] `cargo build` to verify full compilation
- [ ] Test CORS fix — Smooth Voice should work for the first time
- [ ] Test wake word "Hey DugBee" in app
- [ ] Test "ask Claude [question]" voice routing
- [ ] Test Panel Mode with two agents

### Phase D2 (next milestone)
- [ ] Shell Skill Registry — Rust CRUD + JSON manifests
- [ ] Tier 1/2/3 enforcement + approval gate
- [ ] Wire `diagnose_dns` as first D5 skill

### Phase D5
- [ ] `diagnose_dns()` — gather + AI analyze + approval gate for flush
- [ ] `diagnose_printer()` — spooler check + queue + restart approval
- [ ] Intent detection in `bee.rs` for diagnostic phrases

---

*DugBee Roadmap — Last updated 2026-05-26*
*Document captures architectural decisions from design conversations with Claude and ChatGPT across May 2026.*
