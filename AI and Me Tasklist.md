# AI and Me — Master Task List
## Everything left to build, in order of importance.

> **What this is:** A complete ordered list of every remaining feature for the IDE's
> Cognitive Operating Environment (COE) — the human+AI collaboration layer. Items are
> ordered by impact: finishing half-open systems first, then quality improvements,
> then experience polish, then large future work.
>
> **Project standard:** A first-time user opens More AI, loads a workspace, runs an agent,
> and gets a result faster, cleaner, and more accurate than Cursor or VS Code Copilot.
> The agent never wastes tool calls orienting itself, never silently hangs, never loses
> its findings to context pruning, and always knows what the project is about.
> The human always knows what the agent is doing, why, and what it will cost.
>
> **The deeper standard:** The agent arrives at every session as a participant, not a blank
> slate. It has earned knowledge of the project. It knows the sharp edges. It remembers
> what was tried and what failed. It can see whether its past work held up.

---

## STATUS KEY
- `[ ]` Not started
- `[~]` In progress
- `[x]` Complete

---

---

## PHASE 1 — Finish What's Started
*These close out half-open systems. High value, relatively low effort. Each one completes a loop already 80% built.*

---

### 1-A — Debate Outcome Memory (completes Debate Mode)
*Debate Mode is built. It debates, diffs, and applies. But the outcome disappears. This makes it permanent.*

- [x] **1-A-1** After a debate concludes, store the outcome in `session_summaries` and the UUID event ledger
  - Claims Agent A made that Agent B upheld → written as `OUTCOME_CONFIRMED` ledger events
  - Claims Agent A made that Agent B disproved → written as `OUTCOME_REGRESSION` events
  - Claims Agent A revised after challenge → stored with a revision note
  - Claims withdrawn → stored as "initially proposed but incorrect — reason: X"
- [x] **1-A-2** Upheld claims auto-promoted to `long_term_lessons` with confidence 0.85
  - These are the most reliable findings the system produces — two independent agents with full tool access agreed
- [x] **1-A-3** Over time: per-model reliability profile from debate outcomes
  - Track which models make durable claims vs. claims that collapse under adversarial challenge
  - Stored in `model_scores.db` as a new `debate_outcomes` column on `model_runs`

---

### 1-B — Reorientation Events + SyncScore Sparkline (completes the L/Sync system)
*SyncScore is computed per session. Clarification loops are tracked. The missing pieces: reorientation detection and the trend view.*

- [x] **1-B-1** Detect reorientation events — when the agent abandons its current direction
  - Trigger: agent uses `search_index` or `git_diff` after > 10 tool calls on the same file cluster
  - Pattern: agent went deep into a set of files, then pivoted and started fresh on a different cluster
  - Log as `REORIENTATION_EVENT` in `agent_event_ledger` with the turn number
  - Contributes −10 to SyncScore per event (agent lost its way)
- [x] **1-B-2** SyncScore trend sparkline in the Agent Notes panel
  - Show last 5 sessions as a small sparkline: "↗ 68 → 73 → 78 → 81 → 84"
  - Color: green if trending up, amber if flat, red if declining
  - Sessions with SyncScore < 50 get a ⚠ marker — "this session had rough collaboration"
  - Allows the human to see over time whether their sessions with the agent are improving

---

### 1-C — Momentum Score (completes the M/Momentum system)
*Backtracking detection, clarification density, and momentum-adaptive compression are all done. The missing piece: the actual momentum score stored per session.*

- [x] **1-C-1** Compute `momentum_score` per session and store it in `session_summaries`
  - Forward signals (each adds +points): first time a file is read, successful `write_file`, new `agent_note` posted
  - Friction signals (each subtracts): re-reading a file already in cache (backtrack), re-running same command, injected mid-run corrections, `search_index` called on files already fully read
  - Score range 0–100; stored as `momentum_score INTEGER` in `session_summaries`
  - Column added via `ALTER TABLE` in `agent_memory.rs` (same immutable-migration-safe pattern as sync_score)
- [x] **1-C-2** Show momentum score alongside SyncScore in the Agent Notes panel after session ends
  - Two pills: `Sync: 78/100` and `Momentum: 82/100`

---

### 1-D — Audit Quality Score (completes the audit system)
*Structured audit output, audit report card, and audit-aware system prompt are all done. The missing piece: did the agent actually run a good audit?*

- [x] **1-D-1** After each audit-detected run, auto-evaluate the session quality
  - Checklist: did agent call `get_diagnostics`? `git_diff`? `search_index`? `outline_file`? Post `agent_note`s? Produce structured report format?
  - Each check = points. Score shown as `Audit Quality: 7/10`
  - Missing items listed: "Missing: structured report format, git_diff not called"
- [x] **1-D-2** Display audit quality score in the stats bar after the run completes
  - Only shown for runs classified as audit tasks (same detection logic as C6-1)
  - Amber if < 6/10, green if ≥ 8/10

---

### 1-E — Post-Session Agent Retrospective (completes the G4 memory loop)
*The agent takes notes, writes lessons, and summarizes sessions. This adds the self-evaluation: what did I do well, what did I miss?*

- [x] **1-E-1** After each session ends (agent:done or user stop), agent runs a brief self-evaluation pass
  - Questions the agent evaluates:
    - What did I do? (summarize actions from tool call log)
    - What did I confirm? (cross-reference with agent_notes flagged as findings)
    - What could I have done more efficiently? (e.g., read 12 files when git_diff showed only 3 mattered)
    - What should the next agent know? (extract as lesson candidates)
  - Sent as a separate, short agent call after the main session — not mixed into the main conversation
- [x] **1-E-2** Retrospective written to `.more_ai/retrospectives/YYYY-MM-DD_HH-MM.md`
  - Human-readable, editable, version-controlled
  - Example filename: `retrospectives/2026-05-27_14-32.md`
- [x] **1-E-3** Retrospective highlights surfaced in the Agent Notes UI under "Latest Retrospective"
  - Collapsible section at the bottom of the 📝 NOTES tab
  - Shows: date, key finding, efficiency note, lesson extracted
  - "Read full retrospective" link opens the .md file in the IDE editor

---

### 1-F — Outcome Signal Collector (completes the consequence loop)
*The agent records what it does. It should also learn whether what it did held up. This closes the loop.*

- [x] **1-F-1** Outcome signal collector — runs 24 hours after each session ends
  - Implemented as a background check triggered at app startup when pending outcomes exist
  - Checks: did `cargo check` / `tsc` pass in a subsequent session? Were any files the agent touched reverted by a human commit? Did the user start another session on the same task within 48h?
  - Outcome written back to the `session_summaries` row as one of: `confirmed` / `regressed` / `followed_up` / `unknown`
  - Also logged to `agent_event_ledger` as `OUTCOME_CONFIRMED` or `OUTCOME_REGRESSION`
- [x] **1-F-2** Outcome badge shown per session entry in the Agent Notes panel
  - `✅ Confirmed working` — no regressions, cargo/tsc passed after
  - `⚠ Possibly reverted` — files the agent modified were later changed by a human commit
  - `🔄 Followed up` — user opened another session on the same task within 48h
  - `❓ Unknown` — 24h window not yet elapsed, or no signal available
- [x] **1-F-3** Feed confirmed outcomes into `model_scores.db`
  - Enables long-term tracking: which models produce durable changes vs. changes that get reverted?
  - New column `outcome` on `model_runs` table: `'confirmed' | 'regressed' | 'unknown'`

---

---

## PHASE 2 — Agent Quality
*These make every single run better. Each one removes friction or improves output quality directly.*

---

### 2-A — Intent Narration Before Tool Calls
*The agent is already instructed to state intent. This enforces it in the UI so the human always sees it clearly.*

- [x] **2-A-1** Extract and surface the one-sentence intent the agent writes before each tool call
  - The system prompt already instructs: "briefly state what you are about to look for before each tool call"
  - Parse the text stream for the sentence immediately preceding a tool_use block
  - Display it prominently above the tool call chip — not buried in the raw text flow
- [x] **2-A-2** Intent sentence shown in a distinct style: italic, teal, slightly larger than tool chip text
  - Example: *"I'm going to read agent_tools.rs to find where execute_tool is defined."*
  - Then below it: the `📄 read_file` chip
  - This makes the agent's reasoning visible without requiring the human to read raw output

---

### 2-B — Summarize Large Tool Results
*A single large file read can consume 25% of the context budget. This prevents that.*

- [x] **2-B-1** If any tool result exceeds 10 KB, run a summarization pass before appending to messages
  - Send the oversized result to the model with a short prompt: "Summarize the key facts in this file relevant to the task: [task]. Keep to 800 words max."
  - Store the summary in context; full result available via re-read if needed
  - Does NOT apply to `write_file` results (those are short confirmations)
- [x] **2-B-2** Visual indicator when a result was summarized
  - Tool chip shows: `📄 read_file — summarized (42 KB → 800 chars)` in amber
  - Agent is told: "[Note: this result was summarized due to size. Request a re-read with a specific offset if you need the full content.]"

---

### 2-C — "You Missed X" Correction Flow
*The human can already inject mid-run corrections. This gives structured correction a first-class UI.*

- [x] **2-C-1** User can highlight a section of any agent response and click "Correct this"
  - Highlighted text + a correction text box appears inline
  - User types: "This is wrong — the actual issue is in the Tauri command registration, not the tool handler"
  - Correction is sent as a new structured turn:
    *"Your previous finding about [highlighted text] needs correction. [user correction]. Please revise your analysis with this in mind."*
- [x] **2-C-2** Correction events logged as `USER_CORRECTION` in `agent_event_ledger`
  - Tracks which models need correction most often (feeds into trust calibration)
  - Correction count shown in session SyncScore computation (already wired in L1-2)

---

### 2-D — Per-File Write Confirmation
*Global `allow_write` is already a toggle. This adds optional per-file granularity for users who want maximum control.*

- [x] **2-D-1** Optional "confirm each write" mode — separate toggle from `allow_write`
  - When enabled: each `write_file` call opens a diff preview before committing
  - Shows: old content vs. proposed new content, file path, agent's stated reason for the change
  - Two buttons: `✅ Apply this change` and `❌ Skip this file`
  - Agent is told the result: "User approved write to [file]" or "User skipped [file] — continue without modifying it"
- [x] **2-D-2** Diff preview rendered as a unified diff with color-coded lines (+ green, − red)
  - Scrollable for large files
  - "Apply All Remaining" button to approve all pending writes at once if the human trusts the batch

---

---

## PHASE 3 — Human Experience
*Onboarding, history, and sharing. These matter most to new users and to teams.*

---

### 3-A — Session History Browser
*Every agent session is already summarized in agent_memory.db. This makes it browsable.*

- [x] **3-A-1** Save the full agent session (messages, tool calls, results) to `agent_memory.db` or a new `agent_sessions.db`
  - Each session: id, date, model(s), workspace_path, task prompt, full message array (JSON), tool_call_count, cost, sync_score, outcome
  - Written at session end alongside the existing session_summary row
- [x] **3-A-2** "Session History" panel in the IDE right panel (new tab alongside 📝 NOTES)
  - List of past sessions, newest first
  - Each row: date, model, task (truncated), cost, sync badge, outcome badge
  - Click a session → expand to see the full conversation replay
- [x] **3-A-3** Session search — search past sessions by date range, model, workspace, or keyword in task prompt
  - Simple SQLite LIKE search across `task` and `key_findings` columns

---

### 3-B — Export Session as HTML
*A completed audit or investigation should be shareable without requiring the recipient to run More AI.*

- [x] **3-B-1** "Export session" button on any completed session in Session History
  - Generates a self-contained HTML file: full conversation, tool calls (collapsed by default), results
  - Styled cleanly — not raw JSON; readable as a report
  - Human's messages in one style; agent's in another; tool chips shown as collapsible rows
- [x] **3-B-2** If the session produced a structured audit report (C6-2), include it at the top of the HTML as a formatted summary
  - Severity sections rendered with color-coded left borders — same visual as in the IDE

---

### 3-C — First-Run Welcome Screen
*New users get a blank IDE with no context. This guides them through the first 60 seconds.*

- [x] **3-C-1** Detect first launch via a `first_run` flag in the main DB (set to false after completion)
  - Show a single full-screen welcome overlay on first app open
- [x] **3-C-2** Welcome screen content:
  - What More AI is (2 sentences)
  - What the IDE agent does (2 sentences)
  - What they need to get started: API key + a workspace folder
  - A "Get Started →" button that dismisses the overlay and focuses the API key settings
  - Never shown again once completed or dismissed

---

### 3-D — API Key Onboarding Flow
*Currently: user must find Settings → Services, know which providers exist, and figure out the format. This guides them.*

- [x] **3-D-1** Guided step-by-step API key setup panel — triggered from the first-run welcome or from an "Add API Key" button
  - Step 1: Choose provider (Anthropic / OpenAI / OpenRouter / Ollama)
  - Step 2: Instructions for getting the key from that provider (brief, with link)
  - Step 3: Paste the key → "Test key… ✅ Valid" or "❌ Invalid — check the key and try again"
  - Step 4: Done — show which models are now available
- [x] **3-D-2** Show which models are best for agent tasks vs. chat alongside the key setup
  - "For agent tasks: Claude Sonnet 4.x is the recommended starting point"
  - "For fast chat: Claude Haiku or GPT-4o mini"

---

### 3-E — First-Agent Tooltip Overlay
*After setup, the new user faces the agent panel with no guidance. This is the "first flight" experience.*

- [x] **3-E-1** Tooltip overlay shown on first agent session open (after workspace is set)
  - Step 1 tooltip on model picker: "Pick a model — for agents, use Claude Sonnet or GPT-4o"
  - Step 2 tooltip on prompt box: "Type what you want to know about your code"
  - Step 3 tooltip on Run button: "Click Run Agent — the agent will read your code and reply"
  - Progress dots at the bottom; "Skip" link
- [x] **3-E-2** Dismissed automatically after first successful agent run completes
  - Flag stored in localStorage: `ide_first_agent_complete = true`

---

---

## PHASE 4 — Advanced Intelligence
*These are large, standalone efforts. Each one is a project in itself. Ordered by foundational value.*

---

### 4-A — LSP Integration (Language Server Protocol)
*Gives the agent semantic understanding of code — not text searching, but actual symbol resolution.*

> **Note:** This requires implementing a full JSON-RPC client over stdio in Rust.
> Plan as a multi-session standalone project. Start with rust-analyzer; add typescript-language-server second.

- [ ] **4-A-1** Spawn `rust-analyzer` as a background process when a Rust workspace is opened
  - Managed by Tauri backend; killed when workspace closes or app exits
  - Communicate via JSON-RPC over stdio (implement a minimal LSP client in Rust)
  - Initialize with workspace root; wait for `initialized` notification before accepting requests
- [ ] **4-A-2** Spawn `typescript-language-server` for TypeScript/JavaScript workspaces
  - Detected from presence of `tsconfig.json` or `package.json` in workspace root
- [ ] **4-A-3** New agent tool: `find_definition(symbol, file?)`
  - Asks LSP for the definition location of a symbol
  - Returns: file path + line number + the declaration text
  - Replaces "grep for function name and hope" — exact, semantic
- [ ] **4-A-4** New agent tool: `find_references(symbol, file?)`
  - Returns all usages of a symbol across the workspace
  - Exact and semantic — not regex-based
- [ ] **4-A-5** New agent tool: `get_hover(file, line, column)`
  - Returns type information and documentation for a symbol at a position
  - Enables the agent to understand types without reading full type definition files
- [ ] **4-A-6** LSP diagnostics feed into the existing `get_diagnostics` tool
  - Real-time errors from rust-analyzer / typescript-language-server (no subprocess spawn wait)
  - Returns structured: `{ file, line, col, severity, message, code }`

---

### 4-B — Local Embedding Index + Semantic Search
*Natural language concept search across the codebase — "find all the auth handling" not "grep for 'auth'".*

> **Note:** Requires choosing and bundling a small local embedding model. Design as a standalone project.
> The hybrid `search_concepts` fallback (multi-keyword TF scoring) is already shipped and working.

- [ ] **4-B-1** Build a lightweight local embedding index using the workspace index (already built in C1-1)
  - Use a small local embedding model (e.g., all-MiniLM-L6-v2 via a Python sidecar)
  - Index stored in `.more_ai/embeddings.bin`
  - Rebuilt incrementally when `workspace_index.json` changes (mtime-based)
- [ ] **4-B-2** New agent tool: `semantic_search(query, top_k?)`
  - Natural language query → ranked list of most relevant code sections
  - "Find all places that handle API authentication" → top 5 most relevant file/line ranges
  - Falls back to `search_concepts` (already implemented) when embeddings index is not available

---

### 4-C — Multi-Agent Orchestration + Agent Personas
*For complex tasks: one orchestrator breaks the problem, workers execute in parallel, orchestrator synthesizes.*

> **Note:** Prerequisite — Phase 29 (Unified Agent Interface) must be designed and built first.
> Personas (4-C-2) can be built independently as a lighter first step.

- [x] **4-C-1** Specialized agent personas selectable from the IDE toolbar
  - `🔍 Auditor` — security/bug focus, strict structured output, always uses diagnostics + git_diff
  - `🏗 Architect` — reviews for structure, patterns, scalability; produces architecture diagrams in text
  - `✏ Refactor` — finds and proposes cleanup opportunities; always produces a before/after diff
  - `📖 Explainer` — explains code in plain language for onboarding; no tool calls, just reads + explains
  - Each persona: distinct system prompt + tool budget override + auto-enables relevant settings
- [ ] **4-C-2** Orchestrator + Worker pattern for complex tasks
  - Orchestrator agent receives the task, breaks it into subtasks with clear handoff contracts
  - Worker agents execute each subtask in parallel (one per subtask)
  - Results aggregated by orchestrator into a final unified report
  - Human approves the orchestrator's plan before workers are dispatched (Plan-First integration)

---

### 4-D — Mouse Hover Context (Opt-In)
*The COE becomes aware of where the human's attention is within the application.*

> **Note:** Application-specific only — More AI UI elements only, never OS-level mouse tracking.
> Privacy-sensitive: opt-in toggle, OFF by default.

- [x] **4-D-1** Within the More AI application, detect where the mouse has been hovering for 3+ seconds
  - Threshold: 3 seconds minimum (avoids noise from casual mouse movement)
  - Tracked for: IDE editor lines, agent response paragraphs, model picker, settings panels
- [x] **4-D-2** Hovering over a line in the IDE editor → inject that line as focus context into the next agent turn
  - *"User is focused on line 847 of agent_tools.rs"*
- [x] **4-D-3** Hovering over a specific agent response paragraph → inject as "user is reading this section"
  - Agent can proactively follow up: *"I notice you're reading the section on execute_tool — is there something specific you'd like to clarify?"*
- [x] **4-D-4** Opt-in toggle in Settings: "Allow hover context" — OFF by default
  - When OFF: no mouse tracking of any kind
  - When ON: tracking limited to More AI's own UI elements only

---

---

## PHASE 5 — Future Infrastructure
*Database and schema maintenance. Low urgency — existing name-based lookups work fine.*

---

### 5-A — API Catalog Token Budget Column
- [x] **5-A-1** Add `max_output_tokens` column to `api_catalog` table (migration 0295)
  - Enables evidence-based token budget per model instead of name-pattern matching
  - Seed values: Claude 4/3.7 → 64000, Claude 3.5 → 8192, GPT-4o/4.1 → 16384, o1/o3/o4 → 32768
  - `model_max_output_tokens()` in `agent_tools.rs` falls back to name-matching if column is NULL

---

---

## COMPLETION CHECKLIST

When all items above are checked off:

- [x] All Phase 1 items complete (systems fully closed)
- [x] All Phase 2 items complete (agent quality improvements)
- [x] All Phase 3 items complete (human experience)
- [~] All Phase 4 items complete (advanced intelligence) — 4-A (LSP) and 4-B (embeddings) and 4-C-2 (orchestration) deferred as standalone projects
- [x] All Phase 5 items complete (infrastructure)
- [x] Final full cargo check passes with zero warnings
- [x] Final tsc --noEmit passes clean
- [x] All changes committed to git *(2026-05-27 — 3 commits: AI-and-Me sprint b7c7e74, spokesperson fix defbc53, Update Manual sprint 0c44ca2)*

---

## DEFERRED (planned as standalone multi-session projects)
- **4-A** LSP Integration — full JSON-RPC client over stdio in Rust; start with rust-analyzer
- **4-B** Local Embedding Index — Python sidecar with all-MiniLM-L6-v2; semantic_search tool
- **4-C-2** Orchestrator + Worker — requires Phase 29 (Unified Agent Interface) first

---

*Created: 2026-05-27*
*Sprint completed: 2026-05-27*
*Replaces: Best of both worlds tasklist.MD (archived)*
