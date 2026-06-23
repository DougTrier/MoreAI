# 01 IDE Enhancements Task List

Purpose: turn the IDE audit into a release-focused, checkoff-style plan for making More IDE feel world class without cluttering the app or regressing the release path.

This list uses `IDE Full Audit.MD` as a guideline, but it is not a blind copy of every requested feature. The priority is daily usefulness, trust, agent reliability, and high-value differentiation.

## Decision Rules

- Deal breaker: blocks normal coding, agent trust, project understanding, or recovery when something goes wrong.
- High value: makes More IDE meaningfully better than a normal editor or agent chat.
- Defer: useful feature, but expensive, clutter-prone, or not needed for a strong first production release.
- Surgical implementation: add features as compact panels, command palette actions, collapsible regions, or existing tabs before creating new permanent UI.
- Governance first: agents must know the open project folder, respect project rules, and leave durable work history.

## Audit Reality Check

- [x] Treat Git UI, find/replace, problems/diagnostics, and a reliable terminal as first-class IDE essentials.
- [x] Treat background/resumable agents, project memory, tool registry, visual verification, and governance-aware workflows as More IDE differentiators.
- [x] Do not treat debugger/DAP, notebooks, multi-root workspaces, full extension marketplace, minimap, breadcrumbs, snippets, CodeLens, or remote containers as first-release blockers.
- [x] Keep audit items that improve real workflows; defer items that mostly chase VS Code parity without improving More AI's agent-first experience.
- [x] Preserve current working areas in design: API keys, local model startup, DugBee weather answers, TTS fallback, Autopilot repair loop, Playwright readiness, and IDE layout fixes.

## P0 Release Safety And UX Guardrails

- [x] Keep the right-side IDE panel compact and remove duplicate conversation/input surfaces.
- [x] Split the center Agent view into separate scrollable conversation and tool-call panes so long tool runs do not bury what the agent is saying.
- [x] Keep Hard Stop beside Run Agent wherever the user launches agent work.
- [x] Keep Editor and Agent modes obvious, with Monaco always visible in Editor mode when a file is selected.
- [x] Keep model band collapsible for vertical space.
- [x] Keep primary IDE shell panels resizable and persisted: left Explorer, right rail, terminal height, and orchestra width.
- [x] Preserve panel proportions per workspace instead of globally in localStorage.
- [x] Ensure new IDE features are reachable through existing tabs, the command palette, or compact toolbar buttons.
- [x] Move governed IDE tools and plugin/package management into center workspace tabs: `Editor | Agent | Tools | Plugins`.
- [x] Ensure new IDE shell/tooling features do not require internet unless explicitly using an online API/model.
- [x] Ensure local models and agents know the open folder from the Explorer as the active project root.
- [x] Ensure agent commands default to the active project root instead of an unknown process directory.
- [x] Ensure agent output never teaches the user to code when Autopilot is supposed to act.
- [x] Add static contract checks for each new IDE capability before marking it done.

## P1 Daily-Use Deal Breakers

### Project Root Awareness

- [x] Inject the active Explorer folder into every agent prompt as the canonical project root.
- [x] Require `run_command`, file tools, Playwright loops, and session tools to resolve relative paths from the active project root.
- [x] Add a session-scoped current agent working folder that starts at the open Explorer folder, can move recursively into child folders, and blocks parent/sibling traversal without explicit user authorization.
- [x] Keep `read_file`, `list_dir`, `grep`, `outline_file`, `write_file`, and `run_command` scoped to the current agent working folder while preserving the open Explorer folder as the hard workspace boundary.
- [x] Update the session working folder after successful child-project creation or explicit child `working_dir`/`cd` usage so follow-up writes/builds land in the project the agent created.
- [x] Show the active project root in the Agent Console header.
- [x] Show the active project root/current working directory in the terminal header.
- [x] Add a visible warning only when no project folder is open.
- [x] Add a contract test that blocks generic `ls -l` probing when a project root is already known and `list_dir('.')` is available.

### Persistent Project Memory

- [x] Create durable per-project agent memory foundation in the existing memory/governed-tool path, not loose user-visible files.
- [x] Store current goal, last known working state, important files, commands run, blockers, and next suggested step.
- [x] Load project memory automatically when the folder opens.
- [x] Show memory as a compact "Project Memory" panel with edit, archive, and clear controls.
- [x] Let agents append governed notes/memory without forcing those notes into the visible chat transcript.
- [x] Add a contract test proving an agent can resume from project memory after reload.

### Agent Autopilot Reliability

- [x] Reject placeholder tool examples like `<file-path>`, `<function-name>`, and `message_next_agent` spam before they enter the transcript.
- [x] Convert valid JSON tool blocks into real tool calls when the local model cannot emit native tool calls.
- [x] Recover the first safe action from small multi-call JSON batches instead of rejecting the whole batch and spiraling.
- [x] Remove forbidden tool names from Autopilot repair prompts so weak local models do not echo them back into the loop.
- [x] Show a visible Agent Console blocker when no project folder is open before an agent run.
- [x] Mark Qwen Coder 14B-and-smaller local models as tool-calling uncertain instead of silently treating them as fully agent-ready.
- [x] Restrict tool-calling-uncertain local models to the core coding toolset so SOP, handoff, ledger, memory, browser, and tool-authoring surfaces cannot distract simple coding runs.
- [x] Start fresh coding requests with a clean backend agent context unless the user explicitly asks to continue.
- [x] Classify `make`, `build`, `program`, and `develop` prompts as coding work instead of short chat questions.
- [x] In Autopilot ON mode, continue until task completion, hard stop, budget exhaustion, or a true safety boundary.
- [x] Reject scaffold-only/Hello World completions for app/game/tool requests and continue until there is meaningful implementation work plus verification when available.
- [x] Surface a short reason when Autopilot stops or rejects a shallow completion.
- [x] Add a "continue from last step" repair path that sends project root, memory, last tool result, and next required action.
- [x] Add a contract test based on the Qwen pinball failure transcript.

### Git Panel

- [x] Provide governed backend agent tools for `git_status` and `git_diff`.
- [x] Add a compact Git tab or panel in the IDE side area.
- [x] Show current branch, dirty count, staged count, and untracked count.
- [x] Show changed files grouped by staged, unstaged, and untracked.
- [x] Add file diff viewer with side-by-side and inline modes.
- [x] Add stage, unstage, discard with confirmation, and open file actions.
- [x] Add commit message box and commit button.
- [x] Add branch switch/create with clear safety labels.
- [x] Add conflict detection and read-only conflict summary before allowing resolution tools.
- [x] Add contract tests for status parsing, staged/unstaged display, and no accidental destructive git actions.

### Find And Replace

- [x] Provide governed backend search tools through `grep` and `search_index`.
- [x] Add workspace search with file globs, exclude globs, case sensitivity, whole word, and regex.
- [x] Add replace preview before applying changes.
- [x] Add replace selected result and replace all with confirmation.
- [x] Add click-to-open result navigation into Monaco.
- [x] Add current-file find/replace integration using Monaco actions.
- [x] Add search result count badges in Explorer.
- [x] Add contract tests for search, preview, and replace confirmation.

### Problems And Diagnostics

- [x] Provide governed backend diagnostics through `get_diagnostics` and live LSP diagnostic merge.
- [x] Show a compact Monaco diagnostics status count in the editor status area.
- [x] Add a Problems panel fed by Monaco diagnostics, TypeScript diagnostics, and available LSP diagnostics.
- [x] Show errors, warnings, info, file path, line, column, and source.
- [x] Add click-to-open navigation.
- [x] Add Explorer badges for files with problems.
- [x] Add bottom status count for errors and warnings.
- [x] Normalize Rust, TypeScript, JSON, Markdown, and generic command-output diagnostics.
- [x] Add contract tests for diagnostics rendering and navigation.

### Integrated Terminal

- [x] Provide a basic integrated terminal panel.
- [x] Keep terminal cwd tied to the active project root for user commands.
- [x] Keep user terminal separate from agent `run_command` execution traces.
- [x] Make terminal height resizable and persisted.
- [x] Upgrade terminal from basic output area to persistent terminal sessions.
- [x] Support multiple terminal tabs per project.
- [x] Support kill, restart, clear, copy, and search.
- [x] Show command exit status and duration.
- [x] Add contract tests for terminal cwd, session persistence, and safe stop behavior.

### Copy, Export, And Conversation Handling

- [x] Allow selecting and copying arbitrary text from any Agent Console response.
- [x] Add copy button per message.
- [x] Add copy conversation button.
- [x] Add save conversation as Markdown.
- [x] Save exported Markdown with timestamp, project root, user prompts, agent responses, and tool-call names.
- [x] Save full agent tool inputs/results and model names in exported Markdown.
- [x] Add contract tests for message copy and Markdown export.

## P2 More IDE Differentiators

### Agent Tool Registry

- [x] Define a local agent tool storage location managed by the app.
- [x] Store tool name, description, script, source, and approval timestamp.
- [x] Store tool version, author/model, permissions, tests, hash, and changelog.
- [x] Let agents create tools only inside the governed tool workspace.
- [x] Require a tool manifest and permission declaration before a tool can be enabled.
- [x] Add import tool package flow for tools shared by another user.
- [x] Add export tool package flow for sharing.
- [x] Add enable, disable, update, rollback, and delete controls.
- [x] Surface basic trust meanings for local, imported, promoted, and revoked tools in the Plugins page.
- [x] Add per-tool trust labels: local, imported, unsigned, signed, tested, blocked.
- [x] Add test/run sandbox for a tool before enabling it.
- [x] Add audit trail for every tool execution.
- [x] Add contract tests for tool import/export, manifest validation, and blocked permissions.

### Background And Resumable Agents

- [x] Add live agent run trace in the Agent center view.
- [x] Persist session-scoped agent run traces to `.more_ai/agent-traces/`.
- [x] Add durable agent task records separate from transient chat.
- [x] Let agents run in background with visible status.
- [x] Add pause, resume, stop, and restart from checkpoint.
- [x] Persist last prompt, selected model, project root, open files, memory snapshot, and last tool result.
- [x] Add completion notification inside the app.
- [x] Add failure notification with "repair and continue".
- [x] Add handoff summary for the next agent.
- [x] Add contract tests for reload recovery and resume behavior.

### Agent Task Board

- [x] Add a compact task board for active IDE work.
- [x] Show planned, running, blocked, needs review, and done states.
- [x] Let agents update task status through governed tools.
- [x] Link each task to files changed, commands run, screenshots, and tests.
- [x] Allow the user to promote a chat request into a durable task.
- [x] Add contract tests for task persistence and task-to-agent context injection.

### AI Inline Autocomplete

- [x] Add opt-in Monaco inline completion provider labeled with the selected IDE model.
- [x] Trigger suggestions through Monaco inline completion lifecycle.
- [x] Show completions as ghost text in Monaco.
- [x] Accept full completion with Tab, dismiss with Escape, and support partial accept where practical through Monaco defaults.
- [x] Scope completions to active workspace/editor context and selected context label.
- [x] Keep inline autocomplete opt-in for slow local models.
- [x] Add contract tests for trigger, ghost text rendering, accept, and dismiss behavior.

### Visual Verification Center

- [x] Add a visual evidence panel for UI and app-building tasks.
- [x] Store registered/Playwright screenshots, before/after comparisons, viewport size, route, and timestamp.
- [x] Add quick "open latest screenshot" and "compare last two" actions.
- [x] Add basic visual issue labels: blank screen, overflow, overlap, unreadable text, low contrast.
- [x] Let agents cite visual evidence before marking UI work complete.
- [x] Add contract tests for screenshot registration and evidence display.

### Governance-Aware Coding SOP

- [x] Keep governance files read-only to agents through allowlisted read tools and protected write paths.
- [x] Add a compact SOP viewer in the IDE.
- [x] Do not inject the full IDE Coding Template into agent prompts; this avoids confusing weak local models.
- [x] Add a compact, task-specific governance hint system that does not overwhelm local models.
- [x] Add project-specific overrides without editing the global governance file.
- [x] Add visible rule chips for write mode and command mode.
- [x] Add visible rule chips for network mode and destructive action mode.
- [x] Add contract tests proving governance read tools exist and governance write paths are protected.

### Context References

- [x] Add existing context scope controls for Current File, Entire Project, Custom, and None.
- [x] Support `@file` references in agent prompts.
- [x] Support `@folder` references.
- [x] Support `@symbol` references with cursor symbol context and LSP tool guidance when LSP data is available.
- [x] Support `@selection` from Monaco.
- [x] Support `@diagnostics` and `@problems`.
- [x] Support `@git-diff` and `@changed-files`.
- [x] Add autocomplete/reference chips for references in the agent prompt box.
- [x] Add contract tests for reference parsing and context injection.

### Model And Agent Orchestration

- [x] Add domain/language reliability profile foundation for model suggestions.
- [x] Add first-release task-aware model suggestions based on language, project size, and available local/API models.
- [x] Route cheap first for routine tasks and escalate only when needed.
- [x] Show why a model was chosen in one short line.
- [x] Add model health and latency badges to the IDE model bar.
- [x] Track per-model tool success rate, edit success rate, and "stopped early" rate.
- [x] Surface those scores so users and agents can avoid models that repeatedly stall on a task type.

### Debate Review Visibility

- [x] Make Debate Mode discoverable from the Agent center view after a run produces changes.
- [x] Add a "Debate Review" button to launch adversarial review on the latest agent changes.
- [x] Show Debate Mode as a named option alongside Conductor, Orchestra, and Swarm where appropriate.
- [x] Add adversarial model selection so Agent B can use a different model.
- [x] Add a referee synthesis pass that summarizes agreed changes vs disputed changes.

### DugBee Voice IDE Control

- [x] Add "DugBee, explain this function" for the active symbol/current file.
- [x] Add "DugBee, what did the agent change?" to summarize the latest run/diff.
- [x] Add "DugBee, find all uses of [symbol]" to trigger references/search and summarize results.
- [x] Add "DugBee, run the tests" through governed command approval/autopilot policy.
- [x] Confirm wake-word variants remain reliable while the IDE is active.

## P3 Competitive Polish

- [x] Add image preview for common image files in the editor area.
- [x] Add workspace health panel in the center Tools page.
- [x] Add Markdown preview split view.
- [x] Add snippets for common project types.
- [x] Add breadcrumbs for file path and symbol path.
- [x] Add optional minimap setting, off by default.
- [x] Add local file history for edited files.
- [x] Add peek definition and peek references where LSP supports it.
- [x] Add quick fixes where LSP code actions are available.
- [x] Add language-specific run buttons for common projects.
- [x] Add project health summary: dependencies, package manager, test commands, build commands, and likely entry points.

## P4 Heavy Platform Features To Defer

- [x] Defer Debug Adapter Protocol support for breakpoints, variables, call stack, stepping, and debug console.
- [x] Defer multi-root workspaces.
- [x] Defer notebook/Jupyter-style cells.
- [x] Defer full extension marketplace.
- [x] Defer remote containers or remote SSH development.
- [x] Defer full CRDT multi-user editor collaboration.
- [x] Defer cloud-hosted team workspaces.

## World-Class Features Worth Inventing

- [x] Agent skill bench: agents can propose a reusable tool, test it, document it, and submit it to the local registry for user approval.
- [x] Center Tools and Plugins bench: governed tools, tool readiness, workspace health, and workspace tool packages live in large clean center panels.
- [x] Agent conversation/tool split: keep agent text readable while tool calls/results remain inspectable below.
- [x] Session black box trace foundation: record session-scoped tool calls, phases, and timing to `.more_ai/agent-traces/`.
- [x] Build confidence meter: combines tests, typecheck, lint, screenshots, diagnostics, and agent self-checks into one release readiness score.
- [x] Full project black box recorder foundation: records enough context to reproduce agent failures without exposing secrets.
- [x] Cost and capability planner: forecasts whether a task should use local, cheap API, premium API, or swarm.
- [x] Refactor flight recorder foundation: shows changed files, model/session context, and reversible workspace tool/file-history checkpoints.
- [x] "Ask the codebase" memory graph: durable map of project modules, ownership, decisions, TODOs, and recurring failure points.
- [x] Visual UI rule auditor: detects text overlap, clipped buttons, one-note palettes, tiny tap targets, and inconsistent spacing.
- [x] Agent competency profiles: per-model strengths, weaknesses, and preferred task types based on real local outcomes.
- [x] Human approval simulator: before asking the user, the agent must explain why it cannot safely proceed and what exact choice is needed.

## Not First-Release Deal Breakers

- [x] Full debugger/DAP support is deferred.
- [x] Notebook support is deferred.
- [x] Multi-root workspace support is deferred.
- [x] Full extension marketplace is deferred.
- [x] Full real-time multiplayer editing is deferred.
- [x] CodeLens everywhere is deferred.
- [x] Minimap enabled by default is deferred.
- [x] Breadcrumbs as a mandatory UI element is deferred.
- [x] Snippet library parity with VS Code is deferred.
- [x] Remote container development is deferred.

## Acceptance Gates

- [x] No regression in API key save/test flows. Evidence: `node scripts\test_add_model_enterprise_contract.cjs`.
- [x] No regression in OpenRouter catalog key reflection. Evidence: `node scripts\test_catalog_pricing_contract.cjs`, `node scripts\test_model_management_contract.cjs`, `node scripts\test_model_selectability_matrix.cjs`.
- [x] No regression in local model startup behavior. Evidence: `node scripts\test_local_provider_routing_contract.cjs`, `node scripts\test_coe_latency_contract.cjs`, `node scripts\test_local_model_inventory_contract.cjs`.
- [x] No regression in DugBee weather and news handling. Evidence: `node scripts\test_coe_live_context_contract.cjs`, `node scripts\test_dugbee_request_fallback_contract.cjs`.
- [x] No regression in TTS fallback mode. Evidence: `node scripts\test_bee_voice_contract.cjs`, `node scripts\test_first_run_onboarding_contract.cjs`.
- [x] No regression in Monaco editing, paste, drag/drop import, or file save.
- [x] No duplicate IDE chat/input panels.
- [x] No feature added as a permanent large panel unless it is collapsible or resizable.
- [x] TypeScript typecheck passes.
- [x] Rust `cargo check` passes.
- [x] IDE release blocker contract passes.
- [ ] UI screenshot audit is run when Doug approves the exact Playwright/dev command. Pending exact command approval per `AGENTS.md`.
- [x] Documentation is updated when implementation changes the user workflow.

## Recommended Implementation Order

- [x] Phase 1: project root awareness, persistent project memory, Autopilot stop repair, and copy/export.
- [x] Phase 2: Problems panel, find/replace, and Git panel.
- [x] Phase 3: persistent terminal sessions and context references.
- [x] Phase 4: agent tool registry and background/resumable agents.
- [x] Phase 5: visual verification center and build confidence meter.
- [x] Phase 6: competitive polish features.
- [x] Phase 7: debugger/DAP, notebooks, multi-root, and remote development are explicitly deferred as not-first-release deal breakers.

---
## Superseded Audit Summary - June 21, 2026

The detailed Claude audit notes were folded into the active checklist above on June 23, 2026.

Current carry-forward items from that audit:
- Copy/export now covers IDE agent messages, model/session metadata, and tool-call details.
- Project root awareness is implemented for prompts, tool execution, terminal sessions, and workspace-scoped memory.
- Agent skill bench now includes governed manifests, permissions, trust labels, test/run controls, enable/disable, rollback, delete, promote, and audit-chain execution records.
- Domain reliability, model suggestions, task-type routing, stopped-early scoring, and competency profiles are implemented as first-release foundations.
- AI inline autocomplete, Debate Review visibility/synthesis, DugBee IDE voice commands, and the visual UI rule auditor are implemented.
- Debugger, notebooks, multi-root, remote containers, and full marketplace remain intentionally deferred.
