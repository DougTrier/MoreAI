# Best of Both Worlds — Task List
## ⚠ ARCHIVED 2026-05-27 — Superseded by `AI and Me Tasklist.md`
## All remaining open items have been migrated. This file is read-only history.

---

## Goal: World-class experience for the Human AND the AI Agent from the first double-click to open.

> **The Standard:** A first-time user opens More AI, loads a workspace, runs an agent on it, and gets a
> result that is faster, cleaner, and more accurate than what they would get from Cursor or VS Code Copilot.
> The AI agent never wastes tool calls orienting itself, never silently hangs, never loses its findings to
> context pruning, and always knows what the project is about. The human always knows what the agent is
> doing, why, and what it will cost.
>
> **The Deeper Standard (added 2026-05-27):** The agent arrives at every session as a participant, not a
> blank slate. It has earned knowledge of the project. It knows the sharp edges. It remembers what was
> tried and what failed. It can see whether its past work held up. And the human can trust that the agent
> they talk to today has the context of every agent that came before it — locally stored, privately owned,
> never dependent on Anthropic's memory decisions.
>
> **The Correct Frame for Everything in This Document (2026-05-27):**
> *"You are not the tool. The computer is the tool. The human controls it physically. The agent controls
> it digitally. Together they are in a symbiotic state — like one organism. The human can do it alone,
> the agent cannot do it alone. It takes both."* — Doug Trier
>
> Every feature in this document exists to make that symbiotic state more effective. Not to make the AI
> more powerful in isolation. Not to make the UI prettier for the human in isolation. To make the
> collaboration itself operate at a higher level than either participant can reach alone.
> That is the real goal. Everything else is in service of it.

---

## STATUS KEY
- `[ ]` Not started
- `[~]` In progress
- `[x]` Complete
- `[!]` Blocked / needs decision

---

## SECTION A — First Run & Onboarding
*The experience from double-click to first successful agent result.*

### A1 — Welcome & Setup Wizard
- [ ] **A1-1** Show a first-run welcome screen on first launch (detect via a `first_run` flag in DB)
  - Covers: what More AI is, what the IDE agent does, what models are needed
  - Single page, dismissible, never shown again once completed
- [ ] **A1-2** API key onboarding flow — guided step-by-step per provider (Anthropic, OpenAI, OpenRouter)
  - Show which models are best for agent tasks vs. chat
  - Validate the key live before saving ("Testing key… ✅ Valid")
- [x] **A1-3** "Your first workspace" prompt on IDE open when no workspace is set *(2026-05-27)*
  - Inline callout: "Open a folder to get started — the agent needs a workspace to read and search files"
  - Button: "Open Workspace Folder" directly in the empty-state panel
- [ ] **A1-4** First-agent guided experience (tooltip overlay)
  - Step 1: "Pick a model — for agents, use Claude Sonnet or GPT-4o"
  - Step 2: "Type what you want to know about your code"
  - Step 3: "Click Run Agent"
  - Dismissible after first successful run

### A2 — Model Selection Guidance
- [x] **A2-1** Add capability badge to every model in the IDE model picker *(2026-05-27)*
  - `🤖 Agent-Ready` — models known to support reliable multi-turn tool use
  - `⚡ Fast` — low-latency, good for simple questions
  - `🧠 Reasoning` — thinking models (DeepSeek-R1, o1/o3/o4)
  - `⚠ Limited` — very small models unlikely to handle multi-step tool chains
  - Derived from model_name string via `modelCapabilityBadge()` helper — no DB migration needed
- [x] **A2-2** Warning banner when active agent model is limited-capability *(2026-05-27)*
  - Inline amber banner in agent empty state: "⚠ {model} is a very small model — consider Claude Sonnet or GPT-4o"
  - Appears when first active model has `cap-badge--limited` badge
- [x] **A2-3** Auto-suggest best capable model when entering agent mode *(2026-05-27)*
  - useEffect triggers on agentSubMode='agent': if no Agent-Ready/Reasoning model selected → auto-adds best available
  - Priority: claude-sonnet → gpt-4o → any agent-ready online model

---

## SECTION B — Human UX Improvements
*What the human sees, understands, and controls.*

### B1 — Cost Visibility
- [x] **B1-1** Display estimated cost per agent run in the stats bar
  - Formula: `(input_tokens / 1_000_000 × input_price) + (output_tokens / 1_000_000 × output_price)`
  - Pricing loaded from `list_api_catalog` at IDE mount (catalog already has `input_cost_per_mtok` / `output_cost_per_mtok`)
  - Shows `~$0.008` while running, `$0.008` on completion (3 decimal places below $0.10, 2 above)
  - Local/Ollama models show no cost (no pricing data → widget hidden)
- [x] **B1-2** Cumulative session cost tracker
  - Small badge in the IDE header: `Session: ~$0.34`
  - Resets when "New Session" is clicked
- [x] **B1-3** Large context warning before long runs *(2026-05-27)*
  - If estimated context > 50K tokens (chars/4), shows blocking dialog before send
  - Three choices: "Send anyway", "Start fresh conversation", "Cancel"
  - "Start fresh" clears agent history then pre-fills prompt for immediate send

### B2 — Plan-First Mode (No Surprises)
- [x] **B2-1** Add a "Plan First" toggle to the agent toolbar *(2026-05-27)*
  - When ON: before executing any tools, agent describes its full approach in one turn and pauses
  - Purple toggle button (○ Plan / 🗺 Plan) with pulse animation; stored in localStorage
  - Two buttons appear in approval bar: `✅ Proceed` and `✏ Edit Plan`
  - When `Proceed` clicked → auto-sends execution prompt with plan_first disabled
- [x] **B2-2** Auto-enable Plan First when prompt contains "audit", "review", or "analyze" *(2026-05-27)*
  - Keywords: audit, review, analyze, analyse, scan, inspect, assess
  - Auto-enables the toggle and sets shouldPlanFirst=true for the current run
- [x] **B2-3** Show estimated tool call count in the plan output *(2026-05-27)*
  - System prompt instructs agent to include ~N tool call estimate in its plan

### B3 — Agent Narration (Transparency)
- [ ] **B3-1** Require the agent to write a one-sentence intent before every tool call
  - System prompt already says "briefly state what you are about to look for" — enforce it in the UI
  - Display the intent line prominently above the tool call chip (not buried in raw text)
- [ ] **B3-1** Require the agent to write a one-sentence intent before every tool call
  - System prompt already says "briefly state what you are about to look for" — enforce it in the UI
  - Display the intent line prominently above the tool call chip (not buried in raw text)
- [x] **B3-2** High-level progress summary in the stats bar while running *(2026-05-27)*
  - Phase pill: 🔍 Orienting / 🗺 Mapping / 📖 Reading / ✍ Writing / ⚡ Running / 📝 Noting / 🌐 Browsing
  - Derived from the most recent tool_call event; updates live
- [x] **B3-3** Collapsible tool call groups in the message UI *(2026-05-27)*
  - Consecutive same-type calls > 3 → collapsed group header: "📄 read_file × 8 ✓ all"
  - Expand to see each call with its path/pattern; nested rows collapse individually

### B4 — Write-Mode Safety
- [x] **B4-1** Prominent write-mode indicator when `allow_write` is enabled
  - Pulsing red `⚠ WRITE MODE` badge appears to the left of the Write files checkbox
  - Red left-border added to the entire perms bar (`ide-agent-perms--write-on`)
  - Animated pulse (2s ease-in-out) ensures visibility — impossible to miss
- [ ] **B4-2** Per-file write confirmation option (separate from the global allow_write toggle)
  - When enabled, each `write_file` call pops a diff preview before committing
  - Shows: old content vs. new content, file path, agent's stated reason
- [x] **B4-3** Write-mode auto-disable after session ends
  - Never persist `allow_write=true` across app restarts; require explicit re-enable each session

### B5 — UX Polish for Waiting
- [x] **B5-1** "What is the agent doing right now?" explainer below the stats bar during long waits *(2026-05-27)*
  - Shows last tool call name + input in plain English: "Reading agent_tools.rs (52 KB)…"
  - Replaces the raw "[tool_call: read_file]" event display
- [x] **B5-2** Auto-stop suggestion when `agentTurnSecs > 90` *(2026-05-27)*
  - Currently shows ⚠ slow — upgrade to also show: "This turn has taken 90s. Stop and retry?"
  - Two buttons: `Keep Waiting` and `Stop & Save`
- [x] **B5-3** Empty state for the agent message area
  - 6 clickable example prompts: audit, git review, type errors, architecture, dead code, file explanation
  - Click-to-use: example text inserted into prompt box automatically
  - Includes tip about model selection and write-mode

---

## SECTION C — Agent Efficiency
*Making the AI agent faster, cheaper, and smarter per run.*

### C1 — Workspace Index (Eliminate the Orientation Tax)
- [x] **C1-1** Run `outline_file` on all source files at workspace open and cache results *(2026-05-27)*
  - Triggered automatically when workspace path is set or changed
  - Stored in `.more_ai/workspace_index.json`; cache invalidated per-file using mtime
  - Progress shimmer bar shown below file tree: "🗂 Indexing 47/183 — filename…"
- [x] **C1-2** Inject workspace index summary into agent system prompt at session start *(2026-05-27)*
  - `load_workspace_summary()` builds "Workspace Map (N files)" with dir counts + entry points
  - Agent knows the full file map before calling any tools; capped at 3000 chars
- [x] **C1-3** New tool: `search_index(query)` — keyword search across cached outlines *(2026-05-27)*
  - Keyword-frequency scored; returns top-10 files with outline previews; zero file I/O
  - Added to PARALLEL_SAFE_TOOLS; shown in audit protocol step 4

### C2 — Parallel Tool Execution
- [x] **C2-1** Execute multiple tool calls from a single turn in parallel using `futures::future::join_all`
  - Parallel-safe tools: `outline_file`, `grep`, `git_status`, `git_diff`, `get_diagnostics`, `list_dir`
  - Sequential path kept for: `read_file` (cache), `write_file`, `run_command`, `agent_note`
  - If ALL tool calls in a batch are parallel-safe → run concurrently; otherwise sequential
  - tool_call events emitted in order first, results collected after join_all, emitted in order
  - Expected speedup: 3–5× on multi-file outline/grep batches within a single turn
- [x] **C2-2** Parallel tool result aggregation — collect all results then append to messages in order
  - Results zipped back with original call order; Anthropic and OpenAI message formats both handled

### C3 — Persistent Project Memory
- [x] **C3-1** Save `agent_note` contents to `.more_ai/project_memory.md` at session end
  - Agent notes from every past session accumulate here
  - File is human-readable and editable — the user can correct or add entries manually
- [x] **C3-2** Read `.more_ai/project_memory.md` into agent system prompt at session start
  - Injected as "## Project Memory (from prior sessions)" block
  - Agent immediately knows: project conventions, past bugs found, architecture decisions
  - Cap at 4000 chars to avoid bloating context; truncate oldest entries first
- [x] **C3-3** New tool: `update_project_memory(content)` — agent rewrites the memory file *(2026-05-27)*
  - Writes full content to `.more_ai/project_memory.md`; no allow_write needed
  - Agent can consolidate, correct, or expand the persistent long-term project memory
- [x] **C3-4** Show memory badge in IDE header: `🧠 Project Memory: 23 notes` *(2026-05-27)*
  - 🧠 badge in perms bar shows lessons · ⚡ scars · 📋 session summaries
  - `get_memory_badge()` Tauri command queries agent_memory.db at IDE mount

### C4 — Smarter Context Management
- [x] **C4-1** Proactive context budget display in the system prompt each turn *(2026-05-27)*
  - Inject: "Context used: 87,420 / 200,000 chars. Budget remaining: ~57 more tool calls."
  - Agent makes informed decisions about which files to read vs. which to skip
- [ ] **C4-2** Summarize large tool results before storing in context
  - If a tool result exceeds 10KB, run a fast summarization pass before appending to messages
  - Summary stored in context; full result available via re-read if needed
  - Prevents single large files from consuming 25% of the context budget
- [x] **C4-3** File cache returns summary on repeated reads (not full content) *(2026-05-27)*
  - Second `read_file` of same path returns a 500-char summary + total char count + offset hint
  - Prevents re-bloating context when agent revisits a file it already read

### C5 — Model Output Token Budgets
- [x] **C5-1** Detect model max output tokens from model name and set `max_tokens` accordingly
  - Claude 4 / Claude 3.7 → 64,000 output tokens
  - Claude 3.5 / older → 8,192
  - GPT-4.1 / GPT-4o → 16,384
  - o1 / o3 / o4 reasoning models → 32,768
  - Default fallback → 8,192
  - `model_max_output_tokens()` function in `agent_tools.rs`; passed to both Anthropic and OpenAI stream calls
- [ ] **C5-2** Add `max_output_tokens` column to `api_catalog` table (migration — future; current impl uses name-based lookup)

### C6 — Structured Audit Output
- [x] **C6-1** When prompt is detected as an audit task, inject a required report format into the system prompt *(2026-05-27)*
  - Required sections: `## 🔴 Errors`, `## 🟡 Warnings`, `## 🔵 Code Quality`, `## 🔒 Security`, `## 💡 Recommendations`
  - Severity tags: 🔴 Critical · 🟡 Warning · 🔵 Info; search_index added to audit protocol
- [x] **C6-2** Parse structured audit output and render it as a formatted report card in the UI *(2026-05-27)*
  - `parseAuditReport()` detects the format; `AuditReportCard` renders collapsible severity sections
  - Color-coded borders per severity; Copy MD button; replaces raw text in completed assistant messages

---

## SECTION D — Agent Intelligence
*Moving from text-searching to code-understanding.*

### D1 — LSP Integration (Language Server Protocol)
- [ ] **D1-1** Spawn `rust-analyzer` as a background process when a Rust workspace is opened
  - Managed by the Tauri backend; killed when workspace closes or app exits
  - Communicate via JSON-RPC over stdio
- [ ] **D1-2** Spawn `typescript-language-server` for TypeScript/JavaScript workspaces
  - Detect from presence of `tsconfig.json` or `package.json`
- [ ] **D1-3** New agent tool: `find_definition(symbol, file?)`
  - Asks LSP for the definition location of a symbol
  - Returns: file path + line number + the declaration text
  - Replaces the "grep for function name and hope" pattern
- [ ] **D1-4** New agent tool: `find_references(symbol, file?)`
  - Returns all usages of a symbol across the workspace
  - Exact, semantic — not regex-based
- [ ] **D1-5** New agent tool: `get_hover(file, line, column)`
  - Returns type information and documentation for a symbol at a position
  - Enables the agent to understand types without reading full type definition files
- [ ] **D1-6** LSP diagnostics feed into `get_diagnostics`
  - Real-time diagnostics from the language server (no subprocess spawn wait)
  - Returns structured: `{ file, line, col, severity, message, code }`

### D2 — Semantic Code Search
- [ ] **D2-1** Build a lightweight local embedding index using the workspace index (C1-1)
  - Use a small local embedding model (or hash-based similarity as a fallback)
  - Stored in `.more_ai/embeddings.bin`
- [ ] **D2-2** New agent tool: `semantic_search(query, top_k?)`
  - Natural language query → ranked list of most relevant code sections
  - "Find all places that handle API authentication" → returns top 5 most relevant file/line ranges
  - Agent uses this instead of constructing regex patterns for concept-level questions
- [ ] **D2-3** Hybrid search fallback: if no embeddings, run multi-keyword grep ranked by term frequency
  - Poor-man's semantic search — still 5× better than single-pattern grep for concept queries

---

## SECTION E — Reliability & Resilience
*Things that prevent the agent from failing silently.*

### E1 — Already Complete ✅
- [x] **E1-1** Per-chunk streaming timeout (120s) — Anthropic and OpenAI streams
- [x] **E1-2** Cancel/stop mechanism — `AgentCancelState` + `cancel_agent_loop` Tauri command
- [x] **E1-3** Stop button in stats bar and actions area, both wired to backend
- [x] **E1-4** Stall warning at 90s (⚠ slow badge on turn timer)
- [x] **E1-5** Continuation snapshot — full message state saved on stop/error for seamless resume
- [x] **E1-6** File-read deduplication cache — no re-reading same file in same session
- [x] **E1-7** Context pruning — old tool results trimmed at 200K chars to prevent OOM

### E2 — Remaining Reliability Work
- [ ] **E2-1** Auto-stop suggestion when stall detected (B5-2 above) — "Stop & Save" button at 90s
- [x] **E2-2** Checkpoint writes — persist continuation snapshot to `.more_ai/checkpoint.json` every 10 turns *(2026-05-27)*
  - tokio::spawn fire-and-forget write; never blocks the agent loop
  - Creates `.more_ai/` dir if absent; overwrites each time (latest wins)
- [x] **E2-3** Retry on transient stream errors *(2026-05-27)*
  - Max 2 retries; 1s then 4s backoff; emits `agent:status` retry notice before each
  - Triggers on: connection reset, 502, 503, 524, timed out / timeout
  - 4xx and other errors pass through immediately (no retry)
- [x] **E2-4** Budget auto-scaling based on task detection *(2026-05-27)*
  - Short query (< 80 chars, no audit/write keywords) → capped at 20 tool calls
  - Write task (non-audit) → capped at 50 tool calls
  - Audit/review tasks → full user budget (agentMaxToolCalls)
  - Respects user's budget select — auto-scale only trims, never exceeds

---

## SECTION F — The "World Class" Polish Layer
*The details that separate a great product from a good one.*

### F1 — Session History & Replay
- [ ] **F1-1** Save every agent session (messages, tool calls, results) to `memory.db` or a new `agent_sessions.db`
  - Browsable in a "Session History" panel in the IDE
  - Sessions searchable by date, model, workspace, keywords
- [ ] **F1-2** "Share session" — export a full agent session as a self-contained HTML file
  - Shows the full conversation, tool calls, and results in a readable format
  - Useful for sharing audit results with a team

### F2 — Multi-Agent Orchestration (Future)
- [ ] **F2-1** Orchestrator + Worker pattern for complex tasks
  - Orchestrator agent breaks the task into subtasks
  - Worker agents execute each subtask in parallel
  - Results aggregated by orchestrator into final report
  - Prerequisite: Phase 29 (Unified Agent Interface) must be complete first
- [ ] **F2-2** Specialized agent personas selectable from the toolbar
  - `🔍 Auditor` — security/bug focus, strict structured output
  - `🏗 Architect` — reviews for structure, patterns, scalability
  - `✏ Refactor` — finds and proposes cleanup opportunities
  - `📖 Explainer` — explains code in plain language for onboarding
  - Each persona has a distinct system prompt and tool budget

### F3 — Agent Learning & Feedback
- [x] **F3-1** Thumbs up/down on agent responses *(2026-05-27)*
  - 👍/👎 buttons appear on completed (non-streaming) assistant messages
  - Stored in `agent_response_ratings` table in `model_scores.db`
  - `rate_agent_response` Tauri command; UNIQUE(session_id, message_id) allows re-rating
  - Inline confirmation: "Thanks for the feedback!" / "Got it — noted."
- [ ] **F3-2** "You missed X" correction flow
  - User can highlight a section of agent output and type a correction
  - Correction is injected as a new turn with structured context: "Your previous finding about X was incomplete — Y was also affected"
- [ ] **F3-3** Audit quality score
  - After each audit run, auto-evaluate: did the agent use diagnostics? did it use git_diff? did it write notes? did it produce a structured report?
  - Show a quality score: `Audit Quality: 8/10 — missing: structured report format`
  - Displayed in the stats bar after the run completes

---

## PRIORITY BUILD ORDER

Based on impact vs. effort, build in this sequence:

### Sprint 1 — Foundation (Human + Agent basics, high ROI) ✅ COMPLETE
1. `B1-1` ✅ Cost display in stats bar (`~$0.008`)
2. `A2-1` [ ] Model capability badges
3. `C2-1` ✅ Parallel tool execution (`join_all`)
4. `C5-1` ✅ Model-aware max output tokens
5. `B5-3` ✅ Empty-state with example prompts
6. `B4-1` ✅ Prominent write-mode indicator

### Sprint 2 — Memory & Orientation (Eliminate the amnesia)
7. `C1-1` Workspace index at session open (outline_file all files, cached)
8. `C1-2` Inject workspace summary into system prompt
9. `C3-1` Persist agent_notes to `.more_ai/project_memory.md`
10. `C3-2` Read project memory into system prompt at session start
11. `C4-1` Context budget display in sys prompt each turn
12. `E2-2` Crash checkpoint (save every 10 turns)

### Sprint 3 — Plan & Transparency (Human understands what's happening)
13. `B2-1` Plan-first mode toggle
14. `B3-2` High-level phase display in stats bar
15. `B3-3` Collapsible tool call groups
16. `B5-2` Auto-stop suggestion at 90s stall
17. `E2-3` Retry on transient errors
18. `E2-4` Budget auto-scaling by task type

### Sprint 4 — Intelligence (Code understanding, not text searching)
19. `D1-1` rust-analyzer LSP integration
20. `D1-2` typescript-language-server LSP integration
21. `D1-3` `find_definition` tool
22. `D1-4` `find_references` tool
23. `D1-5` `get_hover` tool
24. `D2-3` Hybrid semantic search (multi-keyword ranked grep as fallback)

### Sprint 5 — World Class Polish
25. `C6-1` Structured audit report format
26. `C6-2` Audit report card UI rendering
27. `F1-1` Session history storage and browser
28. `A1-1` First-run welcome screen
29. `A1-3` First workspace prompt
30. `F3-1` Thumbs up/down rating on responses

---

---

## SECTION G — Agent Memory System
*Giving the agent continuity of consequence. The agent should arrive knowing the project,  
not rediscovering it. Built locally — not dependent on Anthropic.*

> **Design principle:** Human long-term memory doesn't store everything. It stores what mattered.  
> Details fade. Patterns survive. This system mirrors that: recent = detailed, old = lessons only.

### G1 — Three-Tier Local Memory Database
- [x] **G1-1** Create `agent_memory.db` (separate pool, like `keys.db`) with four tables:
  - `working_memory` — current session notes (agent_note tool calls; written to DB as they happen)
  - `session_summaries` — one row per completed session, 90-day retention
    - Columns: `session_id`, `date`, `task`, `model`, `workspace_path`, `files_modified`, `key_findings`, `outcome`, `summary`, `turn_count`, `tool_call_count`, `expires_at`
  - `long_term_lessons` — permanent, decay-weighted insights
    - Columns: `lesson`, `source_session`, `times_confirmed`, `times_contradicted`, `confidence_score`, `files_relevant`, `last_validated`, `active`
    - **Memory governance built in from day one:** confidence_score drops 0.20 per contradiction, expired at <0.25
    - Auto-promoted when same finding appears in 3+ session summaries
  - `agent_event_ledger` — UUID event ledger (see G3-0)
  - NOT a SQLx migration — schema created directly in `agent_memory.rs` (same pattern as score_store.rs)
- [x] **G1-2** Auto-write session summary at session end (triggered when no tool_uses returned)
  - Written from: task prompt, agent_notes, files_modified_this_session, turn_count, tool_call_count
  - Also written on user-cancel (partial session, prefixed with [Stopped])
  - Auto-promotes lessons from repeated findings; prunes expired Tier-2 rows
- [x] **G1-3** Auto-promote lessons: same finding in 3+ session_summaries → promoted to long_term_lessons at confidence 0.70
  - Text overlap score: shared words / max(len_a, len_b) > 0.40 = "same lesson"
  - Existing lesson: confidence + 0.10 (reinforcement)
- [x] **G1-4** Prune Tier 2: expires_at checked at session end; old sessions deleted AFTER lesson extraction

### G2 — Memory Injection at Session Start
- [x] **G2-1** At IDE agent session start, inject all three tiers into the system prompt:
  ```
  ## Your Memory of This Project
  
  ### Permanent Lessons (always relevant):
  1. Tauri commands need registration in lib.rs — easy to miss after adding to a module.
  2. SQLx migrations are immutable — never edit a .sql file after it's been applied.
  3. Both stop buttons must be checked when modifying cancel logic (stats bar + actions area).
  
  ### Recent Sessions (last 5):
  [2026-05-27] Fixed streaming timeout + cancel mechanism. cargo check passed.
  Fix confirmed working — 12 subsequent agent runs with no timeouts reported.
  [2026-05-25] Added outline_file, git_diff, get_diagnostics tools. All compile clean.
  ```
- [x] **G2-2** Inject Tier 2 (recent 5 sessions) — capped at 300 chars per summary
- [x] **G2-3** Inject Tier 3 (active lessons, sorted by confidence DESC) — always included, stays small by design
- [x] **G2-4** Active file + cursor line injected into every agent prompt via COE ambient context *(2026-05-27)*
  - WorkspaceContextStore tracks active file path + current cursor line; injected at every agent turn when `coe_active=true`
  - *"User currently has agent_tools.rs open at line 847"*
  - Agent uses this to answer targeted questions without asking "which file do you mean?"
- [ ] **G2-5** Mouse hover context — application-specific, opt-in (from conversation 2026-05-27)
  - Within the More AI application, detect where the mouse has been hovering for 3+ seconds
  - Hovering over a line in the IDE editor → inject that line as focus context
  - Hovering over a specific agent response paragraph → inject that as "user is reading this"
  - Hovering over a UI element (model pill, settings panel) → surface relevant agent help
  - Threshold: 3 seconds minimum (avoids noise from casual mouse movement)
  - Can proactively trigger a question from the agent: *"I notice you're focused on line 847
    of agent_tools.rs — is there something specific about execute_tool you'd like to discuss?"*
  - Opt-in toggle in Settings: "Allow hover context" (privacy-conscious default: OFF)
  - Application-specific only — More AI UI elements only, never OS-level mouse tracking
- [x] **G2-6** "What changed while you were gone" briefing — auto-generated from ledger at session start:
  ```
  Since your last session (2 days ago):
  - 6 files modified: agent_tools.rs, IdeWorkspace.tsx, lib.rs, IdeWorkspace.css...
  - Last git commit: "docs: Best of both worlds task list" by Doug Trier
  - cargo check: ✅ passing (last checked at session start)
  - Your streaming timeout fix: exercised 12 times, 0 timeouts
  ```
  - Pulls from: git log, git status, provenance.db, model_scores.db

### G3 — UUID Event Ledger + Consequence Visibility
> **Design (from conversation 2026-05-27):** Not "what changed in the last 2 days" — that's fuzzy.
> A UUID-tagged event ledger is queryable. Every significant event gets a UUID anchor point.
> The agent can query between any two UUIDs, making consequence visibility precise and temporal.

- [x] **G3-0** Create `agent_event_ledger` table in `agent_memory.db`
  - Every significant event gets a UUID, timestamp, type, and payload:
    ```
    UUID: a3f9c2d1 | 2026-05-25 09:14 | SESSION_START  | model: claude-sonnet-4-6 | task: "..."
    UUID: b7e1a890 | 2026-05-25 09:47 | FILE_MODIFIED  | agent_tools.rs (+streaming timeout)
    UUID: c2d8f341 | 2026-05-25 09:48 | CARGO_CHECK    | result: ✅ PASS
    UUID: d4a1b209 | 2026-05-25 09:51 | SESSION_END    | turns: 12, tool_calls: 34
    UUID: e9f3c710 | 2026-05-25 10:02 | GIT_COMMIT     | "fix: streaming timeout" by Doug
    ```
  - Event types: SESSION_START, SESSION_END, FILE_MODIFIED, CARGO_CHECK, GIT_COMMIT,
    AGENT_NOTE_POSTED, OUTCOME_CONFIRMED, OUTCOME_REGRESSION, USER_CORRECTION
- [x] **G3-1** New agent tool: `query_ledger(from_uuid?, to_uuid?, event_type?)`
  - Agent can ask: *"Show me everything that happened after session UUID:a3f9c2d1"*
  - Agent can ask: *"Did cargo_check pass in the 24 hours after session UUID:a3f9c2d1?"*
  - This is how consequence visibility works: anchored to a UUID, not a vague time window
- [ ] **G3-2** Outcome signal collector — runs 24 hours after each session ends:
  - Did `cargo check` pass in any subsequent session?
  - Were any files the agent touched reverted by a human commit? (regression signal)
  - Did the user open another session on the same task shortly after? (fix worked signal)
  - Outcome written back to the session_summary row and the ledger as an OUTCOME_* event
- [ ] **G3-3** Outcome display in Agent Notes UI — each session entry shows its outcome badge:
  - `✅ Confirmed working` / `⚠ Possibly reverted` / `❓ Unknown` / `🔄 Followed up`
- [ ] **G3-4** "What changed while you were gone" briefing — auto-generated from ledger at session start:
  ```
  Since your last session (UUID: d4a1b209, 2 days ago):
  - 6 files modified: agent_tools.rs, IdeWorkspace.tsx, lib.rs...
  - 1 git commit by Doug: "fix: streaming timeout"
  - cargo check: ✅ passing
  - Your streaming timeout fix (UUID: b7e1a890): exercised 12 times, 0 timeouts
  - Outcome signal: CONFIRMED WORKING (logged 24h post-session)
  ```
- [ ] **G3-5** Feed outcome signals into `model_scores.db` (already exists)
  - Enables long-term tracking of which models produce durable vs. fragile changes

### G4 — Agent Retrospective (Post-Session Self-Evaluation)
- [ ] **G4-1** After each session, agent runs a brief self-evaluation pass:
  - What did I do? (summarize actions from tool call log)
  - What did I get right? (cross-reference with agent_notes flagged as findings)
  - What could I have done more efficiently? (e.g., read 12 files when git_diff would have shown 3 mattered)
  - What should the next agent know? (extract as lesson candidates)
- [ ] **G4-2** Retrospective written to `.more_ai/retrospectives/YYYY-MM-DD_HH-MM.md`
  - Human-readable, editable, version-controlled
- [ ] **G4-3** Retrospective highlights surfaced in Agent Notes UI under "Latest Retrospective"

---

## SECTION H — Agent-to-Agent Communication
*Agents leaving knowledge for each other. Institutional memory that no single session can hold.*

### H1 — Agent Notes Forum (Tab on Chat / Plan Page)
- [x] **H1-1** New "Agent Notes" tab on the Chat/Plan page *(built as 📝 NOTES tab in IDE right panel, 2026-05-27)*
  - Each agent (model) has its own notes column — like a forum with one thread per model
  - Notes show: author model, date, task context, note text, files relevant
  - Human can read, pin, edit, or delete any note
  - All agents read ALL notes at session start (not just their own model's notes)
- [x] **H1-2** Structured note types with visual tags: *(2026-05-27)*
  - `⚠ WARNING` — "Don't do X, it causes Y"
  - `💡 LESSON` — "I learned that in this project, X means Y"
  - `🔍 DISCOVERY` — "I found that file X does something unexpected"
  - `📌 REMINDER` — "Always check X before doing Y in this codebase"
  - `✅ CONFIRMED` — "Approach X was validated and works"
- [x] **H1-3** Context-aware note surfacing in the IDE (the "librarian" feature) *(2026-05-27)*
  - When agent opens a file → notes tagged with that file float to top of agent context
  - When agent is about to call `write_file` → warnings tagged with write operations surface
  - When agent greps for a symbol → notes mentioning that symbol are surfaced
  - This is the forum (browse everything) PLUS the librarian (right note at the right moment)
- [x] **H1-4** Agent can post permanently via `post_agent_note(note, note_type?, files?)` tool *(2026-05-27)*
  - Different from `agent_note` (session working memory): this writes to `long_term_lessons` in `agent_memory.db`
  - Persists indefinitely and is recalled in ALL future agent sessions when reading related files
  - note_type enum: lesson | warning | discovery | scar; confidence_score=0.90 on creation
  - Returns a confirmation with the 8-char UUID of the saved lesson

### H2 — Inter-Session Agent Messaging
- [x] **H2-1** "To the next agent" message at session end *(2026-05-27)*
  - Optional: after agent:done, agent is asked "Is there anything you want to tell the next agent?"
  - Agent writes a direct professional note: peer-to-peer, not general notes
  - Example: *"To whoever works on this next: execute_tool takes notes: &mut Vec<String> now.
    Don't forget to pass it through. I made this mistake and got a compile error."*
  - Stored separately from general forum notes — displayed first at next session start
- [x] **H2-2** "Unread messages" badge in IDE header when inter-agent messages are waiting *(2026-05-27)*
  - Cleared after agent reads them at session start

---

## SECTION I — IDE Agent Debate Mode
*The WOW feature. Two agents on the same problem, required to disagree. Evidence-based.*

> **Context:** A `Debate →` button already exists in Chat mode (ChatWorkspace.tsx line 1477).
> It sends structured challenge/defend/acknowledge prompts to all active models simultaneously.
> What's needed: extending this to the IDE Agent with full tool access — so agents can challenge
> each other's findings with actual evidence from the codebase, not just text arguments.
>
> **Safety architecture (from conversation 2026-05-27):** Two agents with unrestricted tool-calling
> on real local data without user intervention is dangerous — they can overwrite each other's changes,
> leave files in half-modified state, or run conflicting commands. The solution is a **sandboxed
> git worktree** where both agents operate freely on a *copy* of the workspace. No changes touch the
> real workspace until the human explicitly approves them. The sandbox actually improves debate
> quality too — agents are more aggressive and exploratory when they know they're not touching
> production. The `EnterWorktree` capability already exists in the harness.

### I0 — Debate Sandbox (prerequisite for I1)
- [x] **I0-1** On "Debate This" click, create an isolated git worktree in a temp directory *(2026-05-27)*
  - Complete copy of the workspace at the current HEAD commit
  - Both agents receive `workspace_path` pointing to the worktree, not the real workspace
  - Worktree is the only thing they can read, write, or execute against
  - Real workspace: untouched until human approves
- [x] **I0-2** Sandbox status indicator in the UI while debate is running *(2026-05-27)*
  - *"🏖 Sandboxed — agents are working on a copy of your workspace"*
  - Reassures user that nothing real is at risk
- [x] **I0-3** At debate conclusion, present the human with a sandboxed diff *(2026-05-27)*
  - *"Agent A made 2 changes. Agent B made 3 changes. Here's what each proposed:"*
  - Buttons: **Apply A's changes** / **Apply B's changes** / **Apply nothing** / **Manual merge**
  - Only the human's choice reaches the real workspace
- [x] **I0-4** Auto-delete the worktree after human decision (or after 30 minutes with no decision) *(2026-05-27)*

### I1 — Structured Debate Protocol
- [x] **I1-1** "Debate This" button in the IDE agent panel — appears after any agent completes a run *(2026-05-27)*
  - Requires at least 2 models selected in the IDE model bar
  - Disabled if only 1 model selected (tooltip: "Select a second model to enable debate")
- [x] **I1-2** Debate protocol — 3 phases, full tool-calling in the sandbox throughout: *(2026-05-27)*
  - **Phase 1 (Agent A):** Produces findings (already done — the completed run is Phase 1)
  - **Phase 2 (Agent B):** Gets Agent A's findings + full sandbox tool access. System prompt:
    *"Challenge this. Read the actual code to verify or disprove Agent A's claims.
    Quote specific lines. Find evidence that contradicts or qualifies its conclusions.
    You are not trying to agree — you are trying to find what was missed or wrong."*
  - **Phase 3 (Agent A):** Gets Agent B's evidence-based challenge. Must respond:
    defend with new evidence, concede where wrong, or refine its position.
    Cannot simply restate the original answer.
  - Resolution: if 3rd model available → synthesizes. If not → human adjudicates.
- [x] **I1-3** Debate UI — side-by-side view of Agent A position vs Agent B challenge *(2026-05-27)*
  - Color-coded: claims Agent B confirmed (green), challenged (amber), disproved (red)
  - Visual diff of any code changes each agent proposed in the sandbox
  - "Accept A" / "Accept B" / "Merge both" / "Neither" decision buttons
- [ ] **I1-4** Debate outcome stored in session summary and ledger:
  - Claims upheld under challenge → promoted to high-confidence findings in memory
  - Claims revised → stored with revision note
  - Claims withdrawn → stored as "initially proposed but incorrect — reason: X"
  - Over time: per-model reliability profile (which models make durable findings?)

---

## SECTION J — Agent Self-Extension (Dynamic Tool Authoring)
*The agent improves its own capabilities during a task.*

> **Principle:** If the agent is doing the same 5-step sequence repeatedly, it should be able  
> to define a tool that encapsulates that pattern for the rest of the session. One-time human  
> confirmation. No persistent code changes. Session-scoped only.

- [ ] **J1-1** New tool: `define_session_tool(name, description, script)`
  - Agent proposes a tool as a shell script or sequence of existing tool calls
  - Human sees a confirmation dialog: *"The agent wants to define a tool called
    'find_unregistered_commands' that will grep for Tauri command declarations and cross-reference
    with lib.rs. Allow for this session?"*
  - If approved: tool is registered for the remainder of the session only
  - If denied: agent continues without it
- [ ] **J1-2** Session-scoped tool registry — in-memory only, cleared at session end
  - No persistent changes to agent_tools.rs
  - Tool appears in the IDE tool call UI with a ⚡ "session tool" badge
- [ ] **J1-3** Successful session tools can be "promoted" by the human to permanent tools
  - One-click: *"Save this tool permanently?"*
  - Generates a PR-ready code block for adding it to agent_tools.rs
  - Human reviews and applies — agent never self-modifies source code directly

---

## SECTION K — Agent Confidence & Uncertainty Signaling
*The agent knows when it's guessing. The human should too. And memory converts uncertainty into earned confidence.*

> **Key insight (from conversation 2026-05-27):** An agent's 40% confidence on an architectural
> question today can become 95% confidence in More AI — because local memory stores the outcome.
> If a session record says "tried approach X, failed because Y, switched to Z and it worked,"
> that question is no longer uncertain. Memory doesn't just add context. It converts uncertainty
> into verified, earned knowledge. This is the deepest value of the memory system.

- [x] **K1-1** Confidence tagging in agent responses *(2026-05-27)*
  - Agent instructed to wrap uncertain claims in `<uncertain reason='...'>...</uncertain>` tags
  - System prompt example: `<uncertain reason='have not seen the full call chain'>This may be recursive</uncertain>`
  - High-confidence claims backed by file evidence need no markup
- [x] **K1-2** UI renders uncertainty tags as amber inline callouts *(2026-05-27)*
  - `renderAgentText()` parser replaces `<uncertain>` blocks with amber underlined spans
  - Hover tooltip shows the reason; ⚠ prefix distinguishes from confident text
- [x] **K1-3** Uncertainty rate tracked in `model_scores.db` *(2026-05-27)*
  - Over time: which models are well-calibrated (uncertain when wrong, confident when right)?
  - Feeds into model recommendation system
- [x] **K1-4** Human can escalate a low-confidence finding into a joint investigation *(2026-05-27)*
  - Clicking the ⚠ callout offers: *"Investigate this together →"*
  - Opens a focused agent run: *"Your previous response flagged low confidence on X.
    Let's verify it now. Use your tools and memory to find the definitive answer."*
  - Outcome stored in memory — that finding is never uncertain again for this project

---

## SECTION L — Synchronization Metrics
*Quantitative measurement of collaboration quality — the "FPS" of a Cognitive Operating Environment.*

> **ChatGPT (2026-05-27):** "This may actually be the single biggest missing system. You discussed
> synchronization quality, but it is not yet architecturally implemented. The COE currently cannot
> measure how synchronized collaboration actually is. This becomes your equivalent of FPS in games,
> latency in networking, or throughput in distributed systems."

Synchronization quality is the core health metric of the COE. Without it, all the other systems are
producing outputs that we cannot measure. With it, we can see whether the human-AI collaboration
is improving session over session — and which improvements actually moved the needle.

- [x] **L1-1** Define the Synchronization Score (SyncScore 0–100) per session *(2026-05-27)*
  - Composite of: clarification count (fewer = better), reorientation events, context reacquisition
    frequency, divergence incidents, workflow interruption rate, friction density
  - Stored as `sync_score` on `session_summaries` in `agent_memory.db`
  - Displayed in Agent Notes panel after session ends: "Session sync quality: 78/100"
- [x] **L1-2** Track clarification loops — agent asks for clarification or human corrects the agent *(2026-05-27)*
  - Every mid-run injection that starts with "no," "wait," "actually," "I meant," or "that's wrong"
    is classified as a clarification event
  - Stored in `agent_event_ledger` as `CLARIFICATION_EVENT`
  - Running count shown in stats bar for sessions with ≥ 2 clarification events
- [ ] **L1-3** Track reorientation events — when the agent abandons its current direction
  - Detected when: agent uses `search_index` or `git_diff` after > 10 tool calls on the same file
    cluster (pattern: agent went deep, pivoted, and started fresh)
  - Logged as `REORIENTATION_EVENT` in ledger with turn number
- [ ] **L1-4** SyncScore trend display in Agent Notes UI
  - Last 5 sessions shown as a sparkline: "↗ Improving (68 → 73 → 78)"
  - Allows the human to see whether their collaboration style with the agent is improving over time
  - Sessions with low SyncScore (< 50) marked with ⚠ for review

---

## SECTION M — Cognitive Momentum Tracking
*The session has rhythm. The COE should preserve it — not interrupt it.*

> **ChatGPT (2026-05-27):** "High-performing engineering sessions have rhythm. When momentum is high
> → compress responses, increase autonomy. When momentum collapses → slow down, summarize, reorient,
> reduce noise. This is a major future layer. Backtracking detection, hesitation analysis, repeated
> reopen patterns, clarification-loop metrics, context-switch density, momentum collapse detection."

The COE already detects stalls (B5-2 at 90s). This section is about detecting the *pattern* of
a session — whether it is building forward or cycling in place.

- [ ] **M1-1** Momentum score per session — computed from tool call velocity and direction
  - Forward signals: each new file touched for the first time, successful `write_file`, new `agent_note`
  - Friction signals: re-reading the same file (already detected by C4-3), re-running same command,
    using `search_index` after already reading that file, injected mid-run corrections
  - `momentum_score` stored per-session in `session_summaries`
- [x] **M1-2** Backtracking detection — same file opened > 3 times in one session *(2026-05-27)*
  - Already tracked partially via `file_cache` — extend to count re-read hits per file
  - When a file has been read > 3 times, emit `workspace:backtrack` event with the file path
  - Frontend shows a subtle indicator in stats bar: "🔁 3× IdeWorkspace.tsx"
  - Agent system prompt gets a note: "[Momentum note: you have re-read X 3 times — consider using
    search_index or agent_note to avoid re-reading]"
- [x] **M1-3** Clarification-loop density — ratio of corrections to tool calls *(2026-05-27)*
  - High ratio (> 1 correction per 10 tool calls) = collaboration friction
  - Agent receives adaptive system prompt hint when friction is high:
    "[Momentum: 2 corrections received in last 8 turns — consider confirming your interpretation
    before proceeding with more tool calls]"
- [x] **M1-4** Momentum-adaptive response compression *(2026-05-27)*
  - When `momentum_score` is high (fast-moving session with few backtracks):
    agent responses are shortened — key finding first, details collapsed
  - When momentum is low (multiple backtracks, corrections, re-reads):
    agent produces a summary reorientation: "Here is what I know so far, here is what I'm unsure
    about, here is my next step — does that match your goal?"
  - Implemented as a flag in the system prompt per turn: `[Momentum: HIGH — be brief]` or
    `[Momentum: LOW — summarize and reorient before continuing]`

---

## SECTION N — Divergence Detection
*The most common cause of failed collaboration is unspoken model divergence.*

> **ChatGPT (2026-05-27):** "The system detects collaboration divergence. Then surfaces: 'Possible
> synchronization drift detected. You and the agent appear focused on different abstraction layers.'
> That is extraordinarily useful. Because many failed collaborations happen due to unspoken model
> divergence."

The human thinks they are debugging a runtime crash. The agent is auditing the architecture.
Both are making progress on the wrong problem. This section makes that visible.

- [x] **N1-1** Detect agent vs. human focus layer divergence *(2026-05-27)*
  - Human focus signals: which file the user has open (C2 ambient context), recent cursor position,
    any file they manually opened in the IDE editor during the session
  - Agent focus signals: which files the agent has been reading and writing in the last 5 tool calls
  - Divergence = human is focused on files the agent has not touched in > 15 turns
  - Logged as `DIVERGENCE_EVENT` in ledger when detected
- [x] **N1-2** Surface divergence in the IDE as a non-blocking notification *(2026-05-27)*
  - Appears in the stats bar below the running indicator: "⚡ Possible focus drift —
    agent working on src-tauri/, you have IdeWorkspace.tsx open"
  - Dismissible; does not interrupt the agent loop
  - Human can click "Realign →" to inject a message: "I want to focus on [active file].
    Can you redirect to that?"
- [x] **N1-3** Agent-side divergence awareness in system prompt *(2026-05-27)*
  - When a `DIVERGENCE_EVENT` is detected, inject into the next agent turn:
    "[Attention: the user currently has {human_file} open. Your last 5 tool calls have been in
    {agent_files}. Confirm whether this is intentional or whether you should redirect.]"
  - Agent can then either continue (intentional) or pivot (course correction)

---

## SECTION O — Cognitive Load Estimation
*The best collaborators regulate cognitive pressure. The COE should too.*

> **ChatGPT (2026-05-27):** "The environment estimates human cognitive saturation. Signals: long
> pauses, prompt rewrites, excessive tab switching, repeated rereading, escalating clarification
> requests, or rapid context switching. Now the COE adapts: shorter responses, visual summaries,
> reduced interruptions, deferred suggestions, or architecture condensation."

This is exclusively about protecting the human from overwhelm — not about the agent.
The COE is a collaborative environment. Collaboration requires reading the other participant's state.

- [x] **O1-1** Detect user saturation signals in the frontend *(2026-05-27)*
  - Signal 1: Prompt rewrite — user types, clears, retypes > 2 times before sending (tracked via
    textarea onChange events; cleared on send)
  - Signal 2: Long hesitation — prompt text sits unchanged in the textarea for > 120s without sending
  - Signal 3: Escalating correction density — > 2 clarification injections in the last 8 turns
  - Signal 4: Rapid context switching — user opens > 4 different files in < 30s during agent run
  - Saturation state stored as `saturation_level: 'normal' | 'elevated' | 'overloaded'`
    in React state; not persisted
- [x] **O1-2** Adaptive agent verbosity when overloaded *(2026-05-27)*
  - When `saturation_level === 'elevated'`, inject into system prompt:
    "[User context: the user may be experiencing high cognitive load. Keep responses concise.
    Lead with the conclusion. Defer elaboration unless asked.]"
  - When `saturation_level === 'overloaded'`, inject:
    "[User context: high cognitive load detected. Produce a single-paragraph summary only.
    No bullet lists. No tool call logs. Offer to continue with more detail when they're ready.]"
- [x] **O1-3** Defer non-urgent agent suggestions when overloaded *(2026-05-27)*
  - Agent-generated suggestions that are not required for the current task (style recommendations,
    non-critical cleanup suggestions, optional improvements) are held back and displayed only after
    the session ends if `saturation_level` reached 'overloaded' at any point
  - Held suggestions appear in Agent Notes panel under "Deferred suggestions from last session"

---

## SECTION P — Longitudinal Project Personality
*Projects develop temperament. The agent should adapt to it.*

> **ChatGPT (2026-05-27):** "Projects themselves develop personalities. Examples: highly
> experimental, conservative, safety-critical, velocity-focused, research-oriented, deterministic,
> audit-heavy, performance-obsessed. The COE should gradually infer the personality of the project.
> That changes how agents reason, how much risk they tolerate, how much verification they require,
> and how aggressively they propose changes."

This is distinct from user preferences (philosophy.md) and from model behavior.
It is a property of the *project itself* — inferred from evidence, not declared.

- [x] **P1-1** Infer project temperament from session history *(2026-05-27)*
  - Signals: ratio of `audit` prompts to `write` prompts, average session length, frequency of
    `git_diff` calls, frequency of `get_diagnostics` calls, times human applied write-mode,
    number of scars accumulated, average `sync_score`, frequency of plan-first mode usage
  - Output: a `ProjectTemperament` struct stored in `.more_ai/project_personality.json`:
    ```json
    {
      "temperament": "conservative",
      "confidence": 0.78,
      "signals": {
        "audit_to_write_ratio": 2.3,
        "avg_diagnostics_per_session": 4.1,
        "scar_count": 3,
        "plan_first_rate": 0.82
      },
      "inferred_at": "2026-05-27"
    }
    ```
  - Temperament options: `experimental | conservative | safety-critical | velocity-focused |
    audit-heavy | exploratory`
  - Computed at session end; requires ≥ 5 sessions before reporting (not enough data otherwise)
- [x] **P1-2** Temperament-driven agent behavior adjustment *(2026-05-27)*
  - `conservative` → agent uses `get_diagnostics` before every `write_file`; asks for confirmation
    on any structural change; flags uncertainty more frequently
  - `velocity-focused` → agent compresses planning, shortens pre-write validation, prefers
    direct implementation over multi-step investigation
  - `audit-heavy` → agent auto-enables structured audit format, produces higher-detail reports,
    uses `search_index` before every file cluster it reads
  - `safety-critical` → agent never uses `write_file` without proposing a rollback plan first;
    explicitly asks human to verify every significant change
  - Injected into system prompt as: "[Project temperament: conservative. Prioritize verification
    over speed. Always run diagnostics before writing.]"
- [x] **P1-3** Human can override or correct the inferred temperament *(2026-05-27)*
  - Notes panel → 🧠 Project Temperament section (no Settings page needed — lives beside the feature)
  - Shows current inferred temperament + confidence % + top 3 signals
  - Dropdown to override: "Actually this project is ___"
  - Override stored in `project_personality.json` and takes precedence over inference

---

## SECTION Q — Trust Calibration Engine (Domain-Level)
*Not just "which model is better overall" but "where is each model historically reliable for THIS project."*

> **ChatGPT (2026-05-27):** "The COE should learn where the agent is historically reliable and
> where it is historically weak. Example: strong on Rust concurrency, weak on GPU drivers,
> unreliable on CSS layout, highly accurate on SQL migrations, inconsistent on security assumptions.
> Now confidence becomes evidence-weighted. The environment understands not just 'what the AI knows'
> but 'where collaboration quality is historically strongest.'"

This extends `model_scores.db` with domain tagging. Every run is tagged with the primary
subsystem/language/task-domain. Over time, per-domain reliability profiles emerge per model.

- [x] **Q1-1** Add domain tagging to `model_runs` in `model_scores.db` *(2026-05-27)*
  - Schema upgrade: `ALTER TABLE model_runs ADD COLUMN domain TEXT` (e.g. "rust", "typescript",
    "css", "sql", "security", "architecture", "debugging", "refactor", "documentation")
  - Domain inferred from: file types read/written in the session, task prompt keywords, which tools
    were called (grep pattern content, write_file extension)
  - `detect_run_domain()` helper in `agent_tools.rs` at session end: returns primary domain string
- [x] **Q1-2** Per-model domain reliability profile *(2026-05-27)*
  - New view `model_domain_reliability` in `model_scores.db`:
    ```sql
    SELECT model_name, domain,
           COUNT(*) AS runs,
           AVG(success) AS success_rate,
           AVG(audit_score) AS avg_audit_score,
           SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END) AS thumbs_up,
           SUM(CASE WHEN rating = -1 THEN 1 ELSE 0 END) AS thumbs_down
    FROM model_runs
    LEFT JOIN agent_response_ratings USING (...)
    GROUP BY model_name, domain
    HAVING COUNT(*) >= 3
    ```
  - Feeds the agent capability card shown in IDE model picker (A2-1 badges will evolve from static
    name-matching to evidence-based reliability for this specific project)
- [x] **Q1-3** Surface domain reliability in the IDE model picker *(2026-05-27)*
  - When a model has ≥ 5 runs in a domain that matches the current workspace (detected from file
    types), show domain-specific reliability: "Claude Sonnet — 94% success on Rust for this project"
  - Shown as a sub-line below the model name in the online picker
  - Only appears when evidence is available (≥ 3 runs in matching domain); otherwise falls back
    to the static `modelCapabilityBadge()` from A2-1
- [x] **Q1-4** Evidence-weighted confidence injection into system prompt *(2026-05-27)*
  - When domain reliability data exists for the active model + current workspace domain:
    inject into system prompt: "[Trust profile for this session domain (rust): you have an 89%
    success rate across 23 sessions here. Areas of historical weakness: CSS transitions (62% in 4
    runs). Areas of strength: async Rust (94% in 11 runs).]"
  - Agent uses this to calibrate its own certainty before making domain-specific claims

---

## UPDATED PRIORITY BUILD ORDER

### Sprint 1 — Foundation (unchanged)
1. `B1-1` Cost display · `A2-1` Model badges · `C2-1` Parallel tools · `C5-1` Output tokens · `B5-3` Empty state · `B4-1` Write-mode indicator

### Sprint 2 — Memory (The agent that knows the project) ✅ COMPLETE
7. `G1-1` ✅ Create `agent_memory.db` with 3-tier schema + UUID ledger
8. `G1-2` ✅ Auto-write session summary at session end + on cancel
9. `G2-1` ✅ Memory injection at session start (all 3 tiers)
10. `G2-6` ✅ "What changed while you were gone" briefing from ledger + git log
11. `C3-1` ✅ Persist agent_notes to `.more_ai/project_memory.md`
12. `C3-2` ✅ Read project_memory.md into agent system prompt at session start
13. `G3-0` ✅ UUID event ledger table with indices
14. `G3-1` ✅ `query_ledger` agent tool + Tauri commands for UI

### Sprint 3 — Agent-to-Agent Communication ✅ COMPLETE
13. `H1-1` ✅ Agent Notes forum (built as 📝 NOTES tab in IDE right panel)
14. `H1-2` ✅ Structured note types with visual tags (WARNING / LESSON / DISCOVERY / REMINDER / CONFIRMED)
15. `H1-3` ✅ Context-aware note surfacing in IDE (librarian — file open, write-mode, symbol grep triggers)
16. `H2-1` ✅ "To the next agent" inter-session messaging · `H2-2` ✅ Unread badge in IDE header
17. `G4-1` Post-session agent retrospective *(deferred)*
18. `G3-2` Outcome signal collector (24h post-session) *(deferred)*

### Sprint 4 — COE (Cognitive Operating Environment) ✅ COMPLETE
19. ✅ COE toggle — amber glow / pulse animation, activates ambient context injection per turn
20. ✅ C1 Design Philosophy Layer — `create_philosophy_template` + `read_philosophy_file` commands; `philosophy.md` injected into agent system prompt when present
21. ✅ Operational Scars — `is_scar` flag on `long_term_lessons`; `mark_as_scar` / `unmark_scar` commands; permanent confidence=1.0, never decays; red scar UI with ⚠ Operational Scar badge
22. ✅ C2 Ambient Context — `WorkspaceContextStore` (active file + cursor line) updated by frontend, injected at every agent turn when `coe_active=true` (closes G2-4)
23. ✅ C3 WebView2 agent tools — `webview2_navigate`, `webview2_screenshot`, `webview2_extract_text` Tauri commands
24. ✅ Startup crash bugfix — `kill_all_app_ports()` `our_pid` guard prevents self-kill of in-process MCP / CLI Operator ports (7875/7876)

### Sprint 5 — Transparency & Plan ✅ COMPLETE
25. `B2-1` ✅ Plan-First mode toggle — purple, pulse animation, Proceed/Edit approval bar
26. `B2-2` ✅ Auto-enable on audit/review keywords · `B2-3` ✅ ~N tool count in plan
27. `B3-2` ✅ Phase pill in stats bar — 🔍/🗺/📖/✍/⚡/📝/🌐, updates per tool call
28. `B3-3` ✅ Collapsible tool call groups — >3 consecutive same-type → group header
29. `K1-1` ✅ Confidence tagging in system prompt · `K1-2` ✅ Amber uncertain callouts
30. `E2-2` ✅ Crash checkpoint every 10 turns → `.more_ai/checkpoint.json`
31. `E2-3` ✅ Retry on transient errors (max 2, 1s/4s backoff)
32. `E2-4` ✅ Budget auto-scaling (short→20, write→50, audit→full)

### Sprint 5.5 — Quick-Win Polish ✅ COMPLETE
33. `B4-3` ✅ Write-mode never persists — `agentAllowWrite` initialized to `false` every session (no localStorage restore)
34. `B5-1` ✅ Plain-English action display — `toolCallToAction()` maps tool + input → human description; shown in stats bar; cleared on done
35. `B5-2` ✅ Stop & Save button at 90s stall — amber pulsing button replaces just the ⚠ text; wired to `handleStopAgent`
36. `B1-2` ✅ Session total cost — accumulates in `agent:done` listener; shown in done stats bar; reset on new conversation
37. `C4-1` ✅ Context budget hint in system prompt — `[Context budget: ~87K / 200K chars used (44%)]` injected into `effective_sys` each turn
38. `C3-4` ✅ Memory badge in perms bar — `get_memory_badge()` Tauri command; 🧠 N · N ⚡ · N📋 with per-segment color coding

### Sprint 6 — Workspace Intelligence ✅ COMPLETE
39. `C1-1` ✅ index_workspace command — outline all files, mtime-cached, progress events, .more_ai/workspace_index.json
40. `C1-2` ✅ load_workspace_summary injected into system prompt — dir counts + entry points each session start
41. `C1-3` ✅ search_index agent tool — keyword search across outline cache, zero I/O, parallel-safe
42. `C3-3` ✅ update_project_memory agent tool — agent rewrites .more_ai/project_memory.md
43. `C4-3` ✅ Repeat read_file returns 500-char summary — prevents context re-bloat on revisited files
44. `C6-1` ✅ Structured audit format in system prompt — exact emoji-tagged section headers required
45. `C6-2` ✅ AuditReportCard component — parseAuditReport detects format; collapsible severity sections + Copy MD

### Sprint 7 — Quick Wins ✅ COMPLETE
46. `A1-3` ✅ Workspace-required empty state — clear 3-step instructions when no workspace set
47. `A2-1` ✅ Capability badges in model pickers — `modelCapabilityBadge()` derives 🤖/⚡/🧠/⚠ from model_name; shown in both local + online tables
48. `A2-2` ✅ Capability warning banner — inline amber banner in agent empty state when active model is Limited
49. `A2-3` ✅ Auto-suggest best model on agent mode enter — picks claude-sonnet → gpt-4o → first agent-ready online model
50. `B1-3` ✅ Large context confirmation dialog — blocks send at >50K estimated tokens; offers "send anyway" / "start fresh" / "cancel"
51. `F3-1` ✅ Thumbs rating on agent messages — 👍/👎 on completed assistant messages; stored in `agent_response_ratings` (model_scores.db)
52. `H1-4` ✅ `post_agent_note` agent tool — permanently writes to `long_term_lessons`; recalled in future sessions; 4 note types

### Sprint 8 — Collaboration Intelligence (COE Phase 2) ✅ COMPLETE 2026-05-27
*The new sections from the ChatGPT COE analysis. These turn the IDE from a capable tool into a genuine Cognitive Operating Environment.*

53. `L1-1` + `L1-2` ✅ SyncScore per session + clarification loop detection (agent_memory.db + ledger)
54. `L1-3` + `L1-4` — Reorientation events + SyncScore trend sparkline in Notes panel
55. `M1-2` ✅ Backtracking detection — file re-read >3× emits `workspace:backtrack`; stats bar indicator
56. `M1-3` + `M1-4` ✅ Clarification-loop density + momentum-adaptive response compression (system prompt)
57. `N1-1` through `N1-3` ✅ Divergence detection: agent vs. human focus; `agent:divergence` event; banner + agent injection
58. `O1-1` through `O1-3` ✅ Cognitive load signals (promptRewrites); adaptive verbosity; `user_context_hint` field

### Sprint 9 — Project Intelligence ✅ COMPLETE 2026-05-27
59. `P1-1` through `P1-3` ✅ Project temperament inference + behavior adjustment + manual override in Notes panel
60. `Q1-1` + `Q1-2` ✅ Domain tagging in model_runs + per-model domain reliability profile (`get_model_domain_profile`)
61. `Q1-3` + `Q1-4` ✅ Domain reliability sub-line in model pickers + evidence-weighted trust injected into system prompt
62. `K1-3` + `K1-4` ✅ Uncertainty rate tracked in model_scores.db + "Investigate →" button on ⚠ uncertain callouts

### Sprint 10 — Intelligence & Debate ✅ COMPLETE 2026-05-27
63. `I0-1` through `I0-4` + `I1-1` through `I1-3` ✅ Debate Mode: git worktree sandbox + 3-phase protocol (B challenges A, A defends) + side-by-side UI + diff + apply/discard. I1-4 (ledger storage) deferred.
64. `D1-1` through `D1-5` LSP integration — DEFERRED (requires full LSP client library; multi-day effort)
65. `J1-1` through `J1-3` ✅ Dynamic tool authoring: define_session_tool agent tool + approval dialog + session registry + ⚡ badge + promote-to-permanent code block
66. `D2-3` ✅ Hybrid concept search: search_concepts tool (multi-keyword TF scoring, no ML required)

---

## COMPLETED (Already Shipped)
- [x] Per-chunk streaming timeout (120s) — no more silent hangs
- [x] Cancel/Stop button — properly kills backend loop via `AgentCancelState`
- [x] Stall detection — ⚠ slow badge at 90s per turn
- [x] `outline_file` tool — file skeleton without bodies (RS, TS, PY, GO)
- [x] `git_status` tool — see what changed before auditing
- [x] `git_diff` tool — read exactly what changed (30KB capped)
- [x] `get_diagnostics` tool — cargo check / tsc --noEmit (90s timeout)
- [x] `agent_note` tool — working memory that survives context pruning
- [x] Audit-aware system prompt (auto-detects audit keywords, injects protocol)
- [x] Live tool call counter in stats bar (🔧 N/500)
- [x] Notes count in stats bar (📝 N, green)
- [x] Notes injected into system prompt each turn
- [x] Context pruning at 200K chars
- [x] File-read deduplication cache
- [x] Continuation snapshot (resume after stop/error seamlessly)
- [x] **B1-1** Cost display in stats bar — `~$X.XXX` live, `$X.XXX` on done (2026-05-27)
- [x] **B4-1** Write-mode indicator — pulsing red `⚠ WRITE MODE` badge + left border (2026-05-27)
- [x] **B5-3** Empty state — 6 clickable example prompts, tip about model selection (2026-05-27)
- [x] **C2-1** Parallel tool execution — `join_all` for read-only batches (3-5× speedup) (2026-05-27)
- [x] **C2-2** Parallel result aggregation — emitted in call order (2026-05-27)
- [x] **C5-1** Model-aware `max_tokens` — Claude 4→64K, GPT-4o→16K, o3/o4→32K (2026-05-27)
- [x] **G1-1/G1-2/G1-3/G1-4** `agent_memory.db` — 3-tier memory + UUID ledger, decay-weighted lessons (2026-05-27)
- [x] **G2-1/G2-2/G2-3** Memory injection at session start — permanent lessons + recent sessions + project memory file (2026-05-27)
- [x] **G2-6** "What changed while you were gone" briefing — ledger events + git log since last session (2026-05-27)
- [x] **G3-0/G3-1** UUID event ledger — SESSION_START/END/FILE_MODIFIED/AGENT_NOTE + `query_ledger` tool (2026-05-27)
- [x] **C3-1/C3-2** `.more_ai/project_memory.md` — persisted from agent_notes + injected at session start (2026-05-27)
- [x] **B2-1/B2-2/B2-3** Plan-First mode — purple toggle with pulse; auto-enables on audit keywords; agent writes plan first then stops for human approval; Proceed/Edit buttons; tool count ~N in plan prompt (2026-05-27)
- [x] **B3-2** Phase pill in stats bar — 🔍 Orienting / 🗺 Mapping / 📖 Reading / ✍ Writing / ⚡ Running / 📝 Noting / 🌐 Browsing; live per tool call (2026-05-27)
- [x] **B3-3** Collapsible tool call groups — consecutive same-type calls > 3 → collapsed group header with count + done/error; expand for individual calls (2026-05-27)
- [x] **K1-1/K1-2** Confidence tagging — system prompt instructs `<uncertain reason='...'>` markup; `renderAgentText()` renders amber inline callouts with ⚠ and hover tooltip (2026-05-27)
- [x] **E2-2** Crash checkpoint — `.more_ai/checkpoint.json` written every 10 turns via fire-and-forget tokio::spawn (2026-05-27)
- [x] **E2-3** Retry on transient errors — max 2 retries; 1s/4s backoff; triggers on 502/503/524/connection reset/timeout; emits agent:status notice (2026-05-27)
- [x] **E2-4** Budget auto-scaling — short query →20, write task →50, audit → full user budget (2026-05-27)
- [x] **H1-1/H1-2/H1-3** Agent Notes forum (📝 NOTES tab in IDE right panel) — structured note types (WARNING/LESSON/DISCOVERY/REMINDER/CONFIRMED) + context-aware surfacing — librarian surfaces relevant notes on file open, write-mode, and symbol grep (2026-05-27)
- [x] **H2-1/H2-2** Inter-agent messaging — "to the next agent" peer note at session end + unread badge in IDE header; stored in `peer_messages` table, dismissed after agent reads at session start (2026-05-27)
- [x] **COE toggle** — amber glow/pulse animation (`@keyframes coe-pulse`, 2.4s ease-in-out); activates COE ambient context injection at every agent turn (2026-05-27)
- [x] **C1 Design Philosophy Layer** — `create_philosophy_template` + `read_philosophy_file` Tauri commands; `philosophy.md` written to `.more_ai/` and injected into agent system prompt when present; Edit button in Notes panel opens file in IDE editor (2026-05-27)
- [x] **Operational Scars** — `is_scar` boolean on `long_term_lessons`; `mark_as_scar` / `unmark_scar` Tauri commands; scar confidence pinned to 1.0 permanently, never decays; surfaces first in memory injection with constitutional warning; red scar UI with ⚠ Operational Scar badge + 🔒 Permanent label (2026-05-27)
- [x] **C2 Ambient Context / G2-4** — `WorkspaceContextStore` (HashMap keyed by session_id) updated by frontend via `update_workspace_context` command; active file path + cursor line injected into every agent system prompt turn when `coe_active=true` (2026-05-27)
- [x] **C3 WebView2 agent tools** — `webview2_navigate`, `webview2_screenshot`, `webview2_extract_text` Tauri commands; agent can browse and read web content from within the IDE session (2026-05-27)
- [x] **Startup crash bugfix** — `kill_all_app_ports()` self-kill prevention: `let our_pid = std::process::id()` guard skips any port whose PID matches the running tauri-app.exe; fixes MCP Server (7875) and CLI Operator (7876) which are in-process Rust tokio tasks whose port appears under our own PID in netstat (2026-05-27)
- [x] **B4-3** Write-mode never persists — `agentAllowWrite` state initialized to `false` on every app open; explicit enable required each session; safety-first (2026-05-27)
- [x] **B5-1** Plain-English action description — `toolCallToAction()` maps tool name + input JSON → human sentence (e.g. "Reading IdeWorkspace.tsx…"); shown as italic teal text in stats bar while running; cleared to `''` on `agent:done` (2026-05-27)
- [x] **B5-2** Stop & Save at 90s stall — amber pulsing `💾 Stop & Save` button appears beside the ⚠ slow indicator when `agentTurnSecs > 90`; wired to `handleStopAgent`; saves continuation context so work can resume (2026-05-27)
- [x] **B1-2** Session cost tracker — `sessionTotalCost` accumulates across all runs via `agent:done` listener using payload `total_input_tokens` / `total_output_tokens` + `catalogPricing`; shown in done-state stats bar as `Session: $X.XXX`; resets on New Conversation (2026-05-27)
- [x] **C4-1** Context budget hint — `[Context budget: ~87K / 200K chars used (44%) — pruning auto-starts at 100%]` injected into `effective_sys` each turn; derived from `estimate_context_chars()` in `agent_tools.rs`; agent self-regulates file reads near budget (2026-05-27)
- [x] **C3-4** Memory badge in perms bar — `get_memory_badge()` Tauri command reads `long_term_lessons` and `session_summaries` counts from `agent_memory.db`; 🧠 N · N ⚡ (scars, amber) · N📋 (sessions, teal) displayed in IDE perms bar; fetched at mount (2026-05-27)
- [x] **C1-1** Workspace index — `index_workspace` Tauri command walks workspace, calls `extract_outline()` on each indexable file, mtime-invalidates cache; saves to `.more_ai/workspace_index.json`; emits `workspace:index_progress` events; auto-triggered from frontend on workspace path change; progress shimmer bar in IDE sidebar (2026-05-27)
- [x] **C1-2** Workspace map in system prompt — `load_workspace_summary()` reads index, builds "Workspace Map (N files indexed)" block with per-directory file counts + entry points; injected into `effective_sys` before memory context; capped at 3000 chars; agent arrives knowing the full file map (2026-05-27)
- [x] **C1-3** search_index agent tool — keyword-frequency search across all indexed file outlines; scored + ranked; returns top-10 files with 400-char outline previews; zero file I/O; added to PARALLEL_SAFE_TOOLS; included in audit protocol step 4 (2026-05-27)
- [x] **C3-3** update_project_memory agent tool — overwrites `.more_ai/project_memory.md` with new content; no allow_write flag required (memory-space path); all future sessions will read the updated memory at start (2026-05-27)
- [x] **C4-3** Repeat read_file returns 500-char summary — cached file second read returns first 500 chars + total char count + offset hint instead of full content; prevents context re-bloat when agent revisits a file (2026-05-27)
- [x] **C6-1** Structured audit format — audit system prompt now requires exact section headers (🔴 Errors / 🟡 Warnings / 🔵 Code Quality / 🔒 Security / 💡 Recommendations) with severity tag format per finding (2026-05-27)
- [x] **C6-2** AuditReportCard — `parseAuditReport()` detects structured audit output; `AuditReportCard` component renders collapsible per-severity sections with color-coded left borders; finding rows inherit severity color; Copy MD button; renders in place of raw text for completed assistant audit messages (2026-05-27)
- [x] **A1-3** Workspace-required empty state — when no workspace is set, agent empty state shows a 3-step callout (📁 A workspace folder is required) with exact steps to open one; subtitle and example prompts hidden until workspace is set (2026-05-27)
- [x] **A2-1** Model capability badges — `modelCapabilityBadge(model_name)` helper derives 🤖 Agent-Ready / ⚡ Fast / 🧠 Reasoning / ⚠ Limited from model name string (no DB); badges shown inline in both local model table and online model table rows in IDE model picker (2026-05-27)
- [x] **A2-2** Capability warning banner — amber inline banner renders in agent empty state when first active model has `cap-badge--limited` badge; "⚠ {model} is a very small model — consider Claude Sonnet or GPT-4o" (2026-05-27)
- [x] **A2-3** Auto-suggest best model — `useEffect` fires on `agentSubMode='agent'`; if no Agent-Ready or Reasoning model in selection, auto-adds best online model (claude-sonnet priority → gpt-4o → first agent-ready); silently selects without blocking the user (2026-05-27)
- [x] **B1-3** Large context confirmation — `handleSendAgentLoop(skipLargeContextCheck)` checks estimated tokens (chars/4) before each new run; if >50K → shows blocking modal with "Send anyway" / "Start fresh conversation" / "Cancel"; fresh-start option clears history and re-fills prompt (2026-05-27)
- [x] **F3-1** Thumbs rating on agent messages — 👍/👎 buttons appear below every completed (non-streaming) assistant message; stored in `agent_response_ratings` table in `model_scores.db` via `rate_agent_response` Tauri command; UNIQUE(session_id, message_id) allows re-rating; inline feedback text shown (2026-05-27)
- [x] **H1-4** `post_agent_note` agent tool — permanently writes to `long_term_lessons` in `agent_memory.db`; different from `agent_note` (session-only); accepts note + note_type (lesson/warning/discovery/scar) + files; confidence_score=0.90 on creation; recalled in all future sessions when agent reads related files (2026-05-27)
- [x] **L1-1** SyncScore 0–100 per session — `compute_sync_score()` in `agent_tools.rs`; stored as `sync_score` in `session_summaries` (agent_memory.db) via 3 new columns (`sync_score`, `clarification_count`, `backtrack_count`); displayed as progress-bar pill in Notes panel header (green/amber/red) (2026-05-27)
- [x] **L1-2** Clarification loop detection — inject queue drain detects "no,", "wait,", "actually,", "I meant", "that's wrong", etc.; each match → `CLARIFICATION_EVENT` in ledger + `clarification_count++`; contributes −15 per event to SyncScore (2026-05-27)
- [x] **M1-2** Backtracking detection — `file_read_counts: HashMap<String, u32>` tracks per-file reads; at 4th read emits `workspace:backtrack` Tauri event; frontend shows "🔁 4× filename" banner (auto-clears in 8s); backtrack_count stored in session summary (2026-05-27)
- [x] **M1-3/M1-4** Momentum-adaptive response compression — `effective_sys` per-turn injection: HIGH momentum (0 friction) → `[Momentum: HIGH — be brief]`; LOW momentum (≥3 events) → `[Momentum: LOW — summarize and reorient]`; triggers after turn 3 to allow warmup (2026-05-27)
- [x] **N1-1/N1-2/N1-3** Divergence detection — `agent_recent_files: VecDeque<5>` tracks agent's sliding window; compares dominant agent dir vs. human's `active_file` dir from `WorkspaceContextStore`; 3 consecutive divergent turns → emits `agent:divergence` Tauri event; throttled at ≤1 emit per 5 turns; frontend shows purple banner "⚡ Focus drift — you have {file} open" (auto-clears in 12s); divergence also injected into `effective_sys` (2026-05-27)
- [x] **O1-1/O1-2/O1-3** Cognitive load estimation — prompt `onChange` tracks edit cycles (>2s between edits = new cycle); `saturationLevel: 'normal'|'elevated'|'overloaded'` in React state; passed as `user_context_hint` field to `AgentLoopInput`; Rust injects load-adaptive instructions into `effective_sys` (2026-05-27)
