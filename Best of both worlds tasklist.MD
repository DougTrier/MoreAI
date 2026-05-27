# Best of Both Worlds — Task List
## Goal: World-class experience for the Human AND the AI Agent from the first double-click to open.

> **The Standard:** A first-time user opens More AI, loads a workspace, runs an agent on it, and gets a
> result that is faster, cleaner, and more accurate than what they would get from Cursor or VS Code Copilot.
> The AI agent never wastes tool calls orienting itself, never silently hangs, never loses its findings to
> context pruning, and always knows what the project is about. The human always knows what the agent is
> doing, why, and what it will cost.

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
- [ ] **A1-3** "Your first workspace" prompt on IDE open when no workspace is set
  - Inline callout: "Open a folder to get started — the agent needs a workspace to read and search files"
  - Button: "Open Workspace Folder" directly in the empty-state panel
- [ ] **A1-4** First-agent guided experience (tooltip overlay)
  - Step 1: "Pick a model — for agents, use Claude Sonnet or GPT-4o"
  - Step 2: "Type what you want to know about your code"
  - Step 3: "Click Run Agent"
  - Dismissible after first successful run

### A2 — Model Selection Guidance
- [ ] **A2-1** Add capability badge to every model in the IDE model picker
  - `🤖 Agent-Ready` — models known to support reliable multi-turn tool use
  - `⚡ Fast` — low-latency, good for simple questions
  - `🧠 Reasoning` — thinking models (DeepSeek-R1, o1/o3/o4)
  - `⚠ Not recommended for agents` — models too small or unreliable for tool chains
  - Badge data lives in the `api_catalog` table (add `agent_capability` column)
- [ ] **A2-2** Warning toast when user selects a low-capability model for agent mode
  - "This model may struggle with multi-step tool use. For best results, try Claude Sonnet or GPT-4o."
  - Dismissible, with "Use anyway" option
- [ ] **A2-3** Recommended model auto-suggestion on first IDE open
  - If user has an Anthropic key → suggest claude-sonnet-4-6
  - If user has OpenAI key → suggest gpt-4o
  - If local only → suggest largest available Ollama model that supports tool use

---

## SECTION B — Human UX Improvements
*What the human sees, understands, and controls.*

### B1 — Cost Visibility
- [ ] **B1-1** Display estimated cost per agent run in the stats bar
  - Formula: `(input_tokens / 1_000_000 × input_price) + (output_tokens / 1_000_000 × output_price)`
  - Store model pricing in `api_catalog` (add `price_in_per_mtok` and `price_out_per_mtok` columns)
  - Show as `~$0.08` next to token counts while running; exact on completion
- [ ] **B1-2** Cumulative session cost tracker
  - Small badge in the IDE header: `Session: ~$0.34`
  - Resets when "New Session" is clicked
- [ ] **B1-3** Cost warning before long runs
  - If estimated input context already > 50K tokens at run start, show:
    "This run may cost approximately $0.50+. Continue?"
  - Threshold configurable in Settings

### B2 — Plan-First Mode (No Surprises)
- [ ] **B2-1** Add a "Plan First" toggle to the agent toolbar
  - When ON: before executing any tools, agent describes its full approach in one turn and pauses
  - User sees: "I plan to: 1) run git_status, 2) run get_diagnostics, 3) outline 12 key files, 4) write a report. Proceed?"
  - Two buttons appear: `✅ Proceed` and `✏ Edit Plan`
  - When `Proceed` clicked → agent continues with tool execution
- [ ] **B2-2** Auto-enable Plan First when prompt contains "audit", "review", or "analyze"
  - These are expensive, long-running tasks — user should confirm approach before spending tokens
- [ ] **B2-3** Show estimated tool call count and cost in the plan output before execution

### B3 — Agent Narration (Transparency)
- [ ] **B3-1** Require the agent to write a one-sentence intent before every tool call
  - System prompt already says "briefly state what you are about to look for" — enforce it in the UI
  - Display the intent line prominently above the tool call chip (not buried in raw text)
- [ ] **B3-2** High-level progress summary in the stats bar while running
  - Instead of just a timer, show the current phase:
    "🔍 Orienting…" → "🧪 Running diagnostics…" → "📖 Reading 4 files…" → "✍ Writing report…"
  - Derived from the most recent tool call type
- [ ] **B3-3** Collapsible tool call groups in the message UI
  - Group sequential tool calls of the same type: "Read 8 files ▾" instead of 8 individual chips
  - Expand to see individual calls; collapsed by default when > 3 calls of same type

### B4 — Write-Mode Safety
- [ ] **B4-1** Prominent write-mode indicator when `allow_write` is enabled
  - Red border or badge on the agent toolbar: `⚠ WRITE MODE — agent can modify files`
  - Never subtle — new users must not accidentally enable this without understanding
- [ ] **B4-2** Per-file write confirmation option (separate from the global allow_write toggle)
  - When enabled, each `write_file` call pops a diff preview before committing
  - Shows: old content vs. new content, file path, agent's stated reason
- [ ] **B4-3** Write-mode auto-disable after session ends
  - Never persist `allow_write=true` across app restarts; require explicit re-enable each session

### B5 — UX Polish for Waiting
- [ ] **B5-1** "What is the agent doing right now?" explainer below the stats bar during long waits
  - Shows last tool call name + input in plain English: "Reading agent_tools.rs (52 KB)…"
  - Replaces the raw "[tool_call: read_file]" event display
- [ ] **B5-2** Auto-stop suggestion when `agentTurnSecs > 90`
  - Currently shows ⚠ slow — upgrade to also show: "This turn has taken 90s. Stop and retry?"
  - Two buttons: `Keep Waiting` and `Stop & Save`
- [ ] **B5-3** Empty state for the agent message area
  - When no messages yet: show example prompts the agent is good at
    - "Audit this codebase for bugs and security issues"
    - "Review the recent git changes and summarize what changed"
    - "Find all TypeScript type errors and explain how to fix them"
    - "Explain the architecture of this project"

---

## SECTION C — Agent Efficiency
*Making the AI agent faster, cheaper, and smarter per run.*

### C1 — Workspace Index (Eliminate the Orientation Tax)
- [ ] **C1-1** Run `outline_file` on all source files at workspace open and cache results
  - Triggered automatically when workspace path is set or changed
  - Stored in `.more_ai/workspace_index.json` (excluded from git via .gitignore update)
  - Cache invalidated per-file using mtime — only re-indexes changed files
  - Progress shown in status bar: "Indexing workspace… 47/183 files"
- [ ] **C1-2** Inject workspace index summary into agent system prompt at session start
  - First turn gets: "Workspace contains 183 files. Key modules: [list of top-level dirs + file counts + main entry points]"
  - Agent knows the map before reading a single file
- [ ] **C1-3** New tool: `search_index(query)` — keyword search across cached outlines
  - Faster than grep for "where is X defined?" questions
  - Searches cached outline entries, returns file + declaration matches
  - Operates on the pre-built index — zero file I/O

### C2 — Parallel Tool Execution
- [ ] **C2-1** Execute multiple tool calls from a single turn in parallel using `futures::future::join_all`
  - The model already returns multiple tool_uses in one response — we loop sequentially today
  - For read-only tools (read_file, outline_file, grep, git_status) → run concurrently
  - For write tools (write_file, run_command) → still run sequentially (order matters)
  - Expected speedup: 3–5× on multi-file reads within a single turn
- [ ] **C2-2** Parallel tool result aggregation — collect all results then append to messages in order
  - Tool result events still emitted in received order for UI consistency

### C3 — Persistent Project Memory
- [ ] **C3-1** Save `agent_note` contents to `.more_ai/project_memory.md` at session end
  - Agent notes from every past session accumulate here
  - File is human-readable and editable — the user can correct or add entries manually
- [ ] **C3-2** Read `.more_ai/project_memory.md` into agent system prompt at session start
  - Injected as "## Project Memory (from prior sessions)" block
  - Agent immediately knows: project conventions, past bugs found, architecture decisions
  - Cap at 4000 chars to avoid bloating context; truncate oldest entries first
- [ ] **C3-3** New tool: `update_project_memory(content)` — agent rewrites the memory file
  - Agent can consolidate, correct, or expand the memory during a session
  - Protected path — goes through governance denylist check first
- [ ] **C3-4** Show memory badge in IDE header: `🧠 Project Memory: 23 notes`
  - Clickable — opens a sidebar showing current memory file content
  - User can edit or clear it manually

### C4 — Smarter Context Management
- [ ] **C4-1** Proactive context budget display in the system prompt each turn
  - Inject: "Context used: 87,420 / 200,000 chars. Budget remaining: ~57 more tool calls."
  - Agent makes informed decisions about which files to read vs. which to skip
- [ ] **C4-2** Summarize large tool results before storing in context
  - If a tool result exceeds 10KB, run a fast summarization pass before appending to messages
  - Summary stored in context; full result available via re-read if needed
  - Prevents single large files from consuming 25% of the context budget
- [ ] **C4-3** File cache returns summary on repeated reads (not full content)
  - Current: second `read_file` of same path returns full cached content with a header
  - Fix: second read returns a 500-char summary + "use read_file with offset=N for a specific section"
  - Prevents re-bloating context when the agent revisits a file

### C5 — Model Output Token Budgets
- [ ] **C5-1** Detect model max output tokens from `api_catalog` and set `max_tokens` accordingly
  - Claude 3.7 Sonnet → 64,000 output tokens
  - Claude 3.5 Sonnet / Haiku → 8,192
  - GPT-4o / GPT-4.1 → 16,384
  - Default fallback → 8,192
  - Prevents synthesis truncation on models that support long output
- [ ] **C5-2** Add `max_output_tokens` column to `api_catalog` table (migration 0285)

### C6 — Structured Audit Output
- [ ] **C6-1** When prompt is detected as an audit task, inject a required report format into the system prompt
  - Required sections: `## Errors`, `## Warnings`, `## Code Quality`, `## Security`, `## Recommendations`
  - Each finding tagged with: severity (🔴 Critical / 🟡 Warning / 🔵 Info), file, line if known
- [ ] **C6-2** Parse structured audit output and render it as a formatted report card in the UI
  - Collapsible sections, color-coded by severity
  - "Copy as Markdown" and "Export as JSON" buttons on the report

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
- [ ] **E2-2** Checkpoint writes — persist continuation snapshot to `.more_ai/checkpoint.json` every 10 turns
  - On crash/force-quit, next session can detect and offer to resume
  - "Your last session was interrupted. Resume from turn 34?" on workspace open
- [ ] **E2-3** Retry on transient stream errors (not on 4xx — only on 5xx, timeout, connection reset)
  - Max 2 automatic retries with exponential backoff before surfacing error to user
  - Show: "Network hiccup — retrying (1/2)…" in the stats bar
- [ ] **E2-4** Budget auto-scaling based on task detection
  - Short questions (< 50 chars, no "audit"/"review" keywords) → cap at 20 tool calls
  - Audit/review tasks → default to full 500 tool call budget
  - Write tasks → cap at 50 tool calls unless explicitly raised
  - Prevents a simple "what does this function do?" from burning through 200 tool calls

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
- [ ] **F3-1** Thumbs up/down on agent responses
  - Stored in `model_scores.db` (already exists)
  - Used to influence model selection recommendations over time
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

### Sprint 1 — Foundation (Human + Agent basics, high ROI)
1. `B1-1` Cost display in stats bar (`~$0.08`)
2. `A2-1` Model capability badges
3. `C2-1` Parallel tool execution (`join_all`)
4. `C5-1` Model-aware max output tokens
5. `B5-3` Empty-state with example prompts
6. `B4-1` Prominent write-mode indicator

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
