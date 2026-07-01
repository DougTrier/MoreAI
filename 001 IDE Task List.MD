# More AI IDE Task List

Goal: build a world-class IDE experience for More AI, not a basic editor. The target is a local-first coding workspace with tooling quality comparable to Cursor or VS Code, plus first-class local model support, safe automation, and source control that can at least commit locally and eventually push to GitHub.

## Current Implementation Status

- [x] 2026-06-30 backend pass: normal project manifests are no longer hard-blocked by IDE write governance, while secrets, databases, governance files, release config, and system-sensitive paths remain protected.
- [x] Agent-facing native file lifecycle tools now exist for rename, move, copy, delete, create folder, and delete folder with workspace guardrails.
- [x] Destructive delete file/folder operations now require the existing `agent:write_confirm` confirmation surface even when normal writes are auto-approved.
- [x] Safe Cargo/npm/pnpm/yarn environment probes bypass missing-manifest refusals, so setup discovery does not fail just because a project has not been created yet.
- [x] App-side Git helper now resolves common Windows Git install locations before falling back to PATH for Git status/diff tooling.
- [x] Static IDE release-blocker contract and Rust compile check passed for this backend pass.
- [x] IDE agents now receive a startup capability packet with workspace root, runtime/provider, tool inventory, write/run permissions, output budget, context window, and rolling-context offload guidance.
- [x] Source Control now has a central IDE tab beside Editor/Agent/Tools/Plugins, reusing the Git status/diff/stage/commit panel instead of hiding it inside Tools.
- [x] 2026-06-30 validation pass: IDE release-blocker contract, `cargo check`, frontend `npm run typecheck`, and `git diff --check` passed.
- [x] Chat/Agent startup context now tells coding models what tools they have before work begins instead of making each model infer capabilities by trial and error.
- [x] Local Git commit is possible through the IDE agent/tool path when Git is available and the user approves the needed actions; the polished Source Control workflow still needs full UI verification.
- [x] 2026-06-30 Source Control pass: IDE now detects Git availability, resolves common Windows Git install paths, can initialize a workspace repo, save local repo identity, add a starter `.gitignore`, and create a first local backup commit from the Source Control tab.
- [x] 2026-06-30 command-runner pass: `run_command` now supports explicit `auto`, `direct`, `powershell`, `cmd`, and `sh` modes, direct argument arrays, structured JSON results, clear auto-mode refusal for shell control operators, and focused Rust coverage for output draining, non-zero exits, timeout, cancellation, direct args, explicit shell chaining, and Windows descendant cleanup.
- [x] 2026-06-30 preview pass: `.html` / `.htm` files can now be previewed in a sandboxed split pane inside the IDE editor, backed by live editor content, empty/error states, and the IDE release-blocker contract.
- [x] 2026-06-30 local preview pass: IDE editor now has a guarded localhost-only preview pane for project dev servers, with shorthand port support, internal sidecar port blocking, persisted URL/open state, and contract coverage.
- [x] 2026-06-30 render-verification pass: IDE agents now have a read-only `verify_html_render` tool that reports static HTML, visual element, CSS animation, and canvas draw-call evidence before claiming generated UI work rendered.
- [x] 2026-06-30 viewport-proof pass: IDE agents now have a guarded `verify_viewport_screenshot` tool that opens loopback-only project previews through the governed browser server and returns a saved PNG screenshot path.
- [x] 2026-06-30 clean-stop update: checklist reconciled after the completed command-runner, Source Control, startup capability, preview, and static render-verification work.
- [x] 2026-06-30 source-control hardening pass: mutating Git commands now require runtime approval even if DB policy rows are stale, session tools cannot bypass that guard, broad Git defaults reset to approval-required, and the legacy direct AI commit command is disabled.
- [x] 2026-06-30 rolling-context checkpoint pass: context pruning now writes durable checkpoints to project memory and `.more_ai/rolling_context_checkpoints.md`, emits `agent:rolling_context_checkpoint`, and is covered by the IDE release-blocker contract.
- [x] 2026-06-30 model-identity pass: IDE agent events now carry model IDs/names into assistant text, tool calls, run timeline, failures, and exported conversation markdown, with static contract coverage.
- [x] 2026-06-30 model-resource pass: IDE selected-model cards now show runtime, load lane, context budget, VRAM/offload evidence when available, load preference, TTFR/not-measured status, and >8B CPU-only warnings, with static contract and TypeScript verification.
- [x] 2026-06-30 live-resource pass: IDE selected-model cards now poll a non-persistent live resource snapshot, report CPU/RAM/VRAM pressure with NVIDIA/WMI VRAM evidence, and warn when system load is high.
- [x] 2026-06-30 context-override pass: selected IDE model cards can save or reset per-model context windows and safe working budgets through a narrow model-registry command that feeds the next agent startup packet.
- [x] 2026-06-30 per-run telemetry pass: IDE Agent stats now show output token speed and rolling safe-context budget consumption from observed run tokens against the selected model budget.
- [x] 2026-06-30 code-intelligence fallback pass: `outline_file` now understands plain browser JavaScript, Python decorators/classes/functions, and static HTML structure/selectors, and LSP definition/reference/hover failures return symbol-aware outline/grep fallback guidance instead of dead-ending the agent.
- [x] 2026-06-30 honest-routing pass: IDE model routing now distinguishes native tool agents, printed JSON fallback agents, guarded trials, chat-coding companions, and missing/blocked routes consistently across swarm save, Agent Mode execution, startup role labels, Tools summary, and right-rail chips.
- [x] 2026-06-30 true-telemetry pass: IDE Agent turns now emit true turn duration, time-to-first-output timing, and provider-reported active context tokens when Anthropic, Ollama, or OpenAI-compatible runtimes expose them, with stats-bar UI and contract coverage.
- [x] 2026-06-30 GitHub remote pass: Source Control now detects remotes and Git helper tools, can save GitHub HTTPS/SSH remotes, fetch, pull fast-forward, push with user confirmation, and block pushes when tracked secrets, local databases, generated state, or oversized files are present.
- [x] 2026-06-30 PR handoff pass: Source Control can create local branches and open the configured GitHub remote/current branch in GitHub's compare/new-PR page without storing GitHub tokens in the app.
- [x] 2026-06-30 IDE prompt simplification pass: when the editor is active, the right rail now hands users to the central Chat Coding or Agent Console instead of exposing a duplicate runnable prompt and duplicate Send/Run controls.
- [x] 2026-06-30 local model setup pass: Beginner Local LLM setup now ranks Granite 4.1 8B first for IDE code work, detects already-installed/registered/local asset matches, hides duplicate setup/download actions for owned models, and shows started/indeterminate/error progress for model downloads.
- [x] 2026-06-30 llama.cpp offload pass: llama.cpp launch profiles now expose an explicit 8B large-model GPU recommendation threshold, keep 5B+ auto GPU preference, emit large CPU-lane warnings, and include the large-model flag in launch telemetry.
- [x] 2026-06-30 prompt-clarity pass: central Chat Coding and Agent Mode prompts now have explicit labels, helper text, and accessibility labels so they are visually distinct from global COE/DugBee command bars.
- [x] 2026-06-30 orchestration contract pass: Manual, Conductor, Debate, and Swarm modes now have visible role separation; Conductor workers run through the governed IDE agent loop, surface worker/audit/repair progress, preserve changed-file evidence, and are guarded by file-reservation/write-permission checks in the static release-blocker contract.
- [x] 2026-06-30 media-boundary pass: IDE agents now get an explicit media truth rule, a media capability status tool, and a `verify_image_file` metadata/preview-readiness tool so procedural/script assets are not mislabeled as native AI image generation.
- [x] 2026-06-30 core-control accessibility pass: central/right-rail Run Agent, Apply File, Apply All, Plan First, Open Folder, and Add File controls now have explicit labels/titles, disabled-state guardrails, visible focus styling, and static release-blocker coverage.
- [x] 2026-06-30 Hard Stop responsiveness pass: Hard Stop now clears visible active-run state immediately before backend cancellation awaits, and the focused Playwright long-running-agent cancellation scenario passed.
- [x] 2026-06-30 focused IDE sweep pass: `npm run typecheck`, `node scripts\test_ide_release_blockers_contract.cjs`, `playwright e2e/ide-release-blockers.spec.ts`, `playwright e2e/ide-world-class-layout.spec.ts`, and `playwright e2e/ide-complete-audit.spec.ts` passed after reconciling the Conductor full-tooling prompt route.
- [x] 2026-06-30 IDE edge-contract pass: focused no-money Playwright coverage now proves the beginner Start Coding path, Apply File edge paths for nested folders/spaces/Windows separators/Unicode names, create/rename/delete lifecycle UI, Write Files/Run Commands/Auto-Approve permission forwarding, and basic IDE performance artifact capture.
- [x] 2026-06-30 Conductor permission pass: Conductor worker and repair agent launches now carry the Auto-Approve Commands permission into governed `AgentLoopInput`, matching Manual Agent Mode.
- [x] 2026-06-30 Project Context layering pass: the Project Context drawer now stacks above the app chrome, its close control is accessible, and the static release-blocker contract guards this regression.
- [x] 2026-06-30 routing + Project Context edge pass: the focused IDE sweep now passes 32/32, missing Ollama tags stay selected for Chat Coding but cannot start Agent Mode, and Project Context covers empty/large/skipped-path edge scans.
- [x] Focused Playwright IDE sweep is complete and clean: 32/32 focused no-money IDE tests passed across release blockers, world-class layout, complete traversal, edge contracts, and model routing.
- [x] 2026-06-30 icon-close accessibility pass: IDE picker, banner, tab, onboarding, and orchestration close controls now have explicit button types and accessible labels guarded by the release-blocker contract.
- [x] 2026-06-30 live GPT 5.5 Agent Mode smoke: `F:\Agent IDE test` shows a native tool agent created `agent-mode-smoke/`, verified the HTML, initialized a local Git repository, and created a local-only commit with no remote or push.
- [x] 2026-06-30 live GPT 5.5 Chat Coding smoke: `F:\Agent IDE test\ide-chat-2026-06-30.md` shows Chat Coding correctly reported queued-files capability, produced `chat-mode-smoke.html` and `chat-mode-notes.md`, and confirmed the files only after they appeared in the workspace.
- [x] 2026-06-30 live GPT 5.5 follow-up: the same smoke exposed `run_command` rough edges where `direct` Git did not resolve the installed Git executable and `auto`/CMD split `git commit -m "agent-mode smoke test"` incorrectly; fixed with direct command-string parsing, shared Git-path resolution for governed commands, and simple Git auto-routing guarded by focused Rust tests plus the IDE release-blocker contract.
- [x] Remaining live launch work complete: rebuilt app startup smoke passed with an isolated profile and live filesystem Project Context timing is recorded. Evidence: `G:\More AI by Trier OS\test-results\db-startup-smoke\db-startup-smoke-20260630-194138.json` and `G:\More AI by Trier OS\test-results\project-context-live-timing\project-context-live-timing.json`.

## Clean Stopping Point - 2026-06-30

- [x] Command runner reliability baseline is implemented: explicit shell modes, direct argument arrays, structured command results, timeout/cancel handling, and focused Rust coverage.
- [x] Local source-control baseline is implemented: central Source Control tab, Git detection, local repo setup, starter `.gitignore`, local identity, staging, commit support, and local backup commit flow.
- [x] Static HTML preview is implemented in the central IDE editor with live-buffer preview and sandboxing.
- [x] Guarded localhost preview is implemented for local dev servers with loopback-only URL validation and internal sidecar port blocking.
- [x] The current static IDE release-blocker contract covers the above completed preview/source-control/command-runner work.
- [x] Agent-visible static render verification is implemented for local HTML/canvas files.
- [x] Agent-visible viewport screenshot proof is implemented for loopback-only project preview URLs and records browser PNG artifacts.
- [x] Source-control approval hardening is implemented: mutating Git commands are gated at runtime, legacy direct AI commit is disabled, and reset defaults no longer broadly allow unknown Git commands.
- [x] Rolling-context checkpointing is implemented: pruning saves typed checkpoint notes, appends the workspace checkpoint log, and emits visible checkpoint activity.
- [x] First model-resource visibility pass is implemented: selected IDE models show their runtime, loaded lane, context budget, load preference, and local llama.cpp VRAM/offload evidence when the runtime emits it.
- [x] First live-resource visibility pass is implemented: selected IDE models show live CPU/RAM/VRAM pressure and a high-load warning without opening Task Manager.
- [x] First IDE context tuning pass is implemented: selected model cards can save/reset the model context window and safe budget used by future agent startup packets.
- [x] First per-run telemetry pass is implemented: the Agent stats bar shows observed output tok/s and rolling safe-context budget consumption during and after runs.
- [x] First honest-routing pass is implemented: native tool calling, printed JSON fallback, guarded trial, chat-coding companion, and blocked/missing model routes now share one classifier and visible labels.
- [x] First true-telemetry pass is implemented: each completed Agent turn reports real turn duration, TTFT, and provider-reported prompt/context usage when available.
- [x] First GitHub remote pass is implemented: the Source Control tab can configure a GitHub remote, show helper-tool availability, fetch/pull/push, and block unsafe pushes before contacting the remote.
- [x] First PR handoff pass is implemented: the Source Control tab can create a branch and open GitHub's compare/new-PR page for the current branch and configured GitHub remote.
- [x] First secure GitHub PR pass is implemented: Source Control can save or clear an optional GitHub token in encrypted `keys.db`, keep browser PR handoff available for users without tokens, and create pull requests through GitHub's API after user confirmation.
- [x] First prompt-surface cleanup pass is implemented: editor-side right rail prompting is replaced with a central-console handoff, keeping the rail focused on selections, context scope, pending files, and workspace health.
- [x] First local-model setup pass is implemented: beginner setup picks curated hardware-aware recommendations, labels already-owned models, hides duplicate setup actions for owned models, and exposes visible progress/error/retry/cancel states.
- [x] First large-model offload pass is implemented: llama.cpp launch profiles now have an explicit 8B GPU recommendation threshold with telemetry and warnings when the user forces CPU/RAM.
- [x] First prompt-clarity pass is implemented: Chat Coding and Agent Mode prompt boxes now say what kind of work they perform, what permissions they imply, and expose distinct aria labels.
- [x] First orchestration contract pass is implemented: Manual, Conductor, Debate, Review/Debate, and Swarm modes are visible; Conductor workers receive governed tool permissions, shared workspace context, visible live assignments, audit/repair feedback, and file-reservation conflict protection.
- [x] First media-boundary pass is implemented: IDE agents can ask `media_capability_status`, verify image file metadata/dimensions with `verify_image_file`, and are instructed not to call procedural SVG/canvas/HTML output native AI image generation.
- [x] First core-control accessibility pass is implemented: key IDE actions expose accessible labels, disabled reasons/titles, disabled hover suppression, and visible keyboard focus rings.
- [x] First icon-close accessibility pass is implemented: picker, banner, file tab, onboarding, and orchestration close controls expose screen-reader labels instead of relying on icon text or title-only affordances.
- [x] Focused no-money IDE Playwright sweep is passing: release blockers, multi-viewport layout, local model picker advisory behavior, central Conductor prompt execution, command approval, auto-apply, partial-success recovery, hard stop, and complete core traversal are covered.
- [x] Focused IDE edge-contract sweep is passing: beginner Start Coding, Apply File edge paths, overwrite/long-path/case-only proposals, package setup proposals, file create/read/update/rename/move/copy/delete lifecycle evidence, permission forwarding, Project Context scan/review/history/deactivate, Project Context drawer layering/focus trapping, and no-money performance artifacts are covered.
- [x] Focused Playwright IDE sweep and first-pass UI/setup polish are complete; remaining work is live smoke, rebuilt-installer validation, and broader app-wide accessibility polish.

## Ordered Checklist

- [x] 1. Fix governance so normal project files are not blocked.
  - [x] Allow safe creation and editing of common project files such as `package.json`, `vite.config.*`, `tsconfig.json`, `.gitignore`, `.env.example`, `README.md`, and source files.
  - [x] Keep true protected files blocked: secrets, real `.env` values, key databases, audit databases, governance pack files, application profile databases, and system paths.
  - [x] Add clear user-facing explanations when a write is blocked.

- [x] 2. Fix command execution reliability.
  - [x] Permit safe version checks such as `node --version`, `npm --version`, `git --version`, `python --version`, and `cargo --version` without requiring a project manifest.
  - [x] Make shell mode explicit: direct executable, PowerShell, CMD, SH, or conservative auto mode.
  - [x] Fix quoting behavior for `node -e`, `node -p`, `python -c`, PowerShell `-Command`, PowerShell `-File`, `cmd /c`, redirects, and paths with spaces. (PowerShell mode now uses `-EncodedCommand` base64 UTF-16LE to eliminate nested-quote issues; `node -e`/`python -c`/paths-with-spaces use `direct` mode with `args` array)
  - [x] Add direct executable mode with an argument array so `node -e`, `python -c`, version checks, and paths with spaces do not require shell quoting.
  - [x] Do not require agents to use short path workarounds such as `C:\Progra~1\Git\cmd\git.exe` when a normal executable path can be resolved by the app.
  - [x] Handle multi-step commands safely; auto mode refuses shell control operators with a clear structured result, while explicit shell modes allow intentional chaining.
  - [x] Return structured command results with command, working directory, shell mode, stdout, stderr, combined output, exit code, duration, timeout/cancel flags, and whether the command was refused by policy.
  - [x] Fix the live Git command edge found in `F:\Agent IDE test`: `run_command` direct mode should resolve Git from the app's known Windows Git paths or clearly suggest the `args` form, and auto/CMD should not corrupt quoted commit messages. Verified with `cargo test direct_command_parser_preserves_quoted_git_commit_message`, `cargo test governed_command_direct_mode_splits_command_string_when_args_omitted`, `cargo test auto_mode_routes_simple_git_commands_to_direct_execution`, and `node scripts\test_ide_release_blockers_contract.cjs`.

- [x] 3. Add native file lifecycle tools.
  - [x] Add `rename_file`.
  - [x] Add `move_file`.
  - [x] Add `delete_file`.
  - [x] Add `copy_file`.
  - [x] Add folder create/delete support with strict workspace guardrails.
  - [x] Require confirmation or elevated permission for destructive operations.

- [x] 4. Add dependable local preview.
  - [x] Provide a one-click sandboxed preview for static `.html` / `.htm` files inside the central IDE editor surface.
  - [x] Keep preview content tied to the live editor buffer so newly generated or unsaved agent edits can be inspected before leaving the IDE.
- [x] Allow scoped localhost preview for agent verification without exposing internal app URLs.
- [x] Add static HTML/canvas verification so the agent can prove generated local UI files have renderable DOM/visual/canvas evidence before claiming success.
- [x] Add screenshot capture verification so the agent can prove the UI actually rendered in a browser/webview viewport.
- [x] Add a clear "Preview failed" state with actionable repair steps for the embedded HTML preview.

- [x] 5. Improve diagnostics and language intelligence baseline.
  - [x] Detect TypeScript, React, Vite, Node, and Rust/Tauri diagnostics through workspace files (`package.json`, `tsconfig.json`, `Cargo.toml`, and `src-tauri/Cargo.toml`).
  - [x] Start or connect to LSP services where available through managed `auto_start_lsp` and Tauri LSP commands.
  - [x] Make `find_definition`, `find_references`, `get_hover`, symbols, and compiler diagnostics available to IDE agents.
  - [x] If LSP is unavailable, state that clearly and fall back to `get_diagnostics`, outline, search, and grep-based intelligence instead of dead-ending the agent.
  - [x] Add richer parser/search fallback for plain JavaScript browser projects, Python, and static HTML when no LSP server exists.

- [x] 6. Add source control basics.
  - [x] Add a central Source Control tab beside Editor, Agent, Tools, and Plugins.
  - [x] Detect whether Git is installed.
  - [x] Detect Git in PATH and common Windows install locations such as `C:\Program Files\Git\cmd\git.exe`.
  - [x] If Git is missing, offer a guided Git setup flow instead of leaving the agent to improvise with `winget`. (Install Git… button opens approval modal showing exact winget command)
  - [x] If Git is missing, show a Source Control setup state with a Git for Windows link instead of failing silently.
  - [x] Use the existing More AI approval pattern for setup actions, similar to the observed "Allow for this session" approval surface. (mirrors the cmd approval overlay pattern)
  - [x] Require explicit user approval before installing Git or modifying PATH, and show exactly what installer or command will run. (modal shows `winget install --id Git.Git -e --source winget` and requires Allow & Install click)
  - [x] After install, refresh app-side PATH detection or use the resolved Git executable directly so the user does not need to restart.
  - [x] Detect whether the current workspace is a Git repository.
  - [x] Show changed files, staged files, branch name, last commit, and remote status.
  - [x] Add local `git init` setup when the user asks.
  - [x] Add default repo identity setup for local-only commits, with editable `user.name` and `user.email`.
  - [x] Add a starter `.gitignore` that excludes `.more_ai/`, local databases, keys, logs, generated caches, build outputs, and temporary agent state.
  - [x] Add stage/unstage/discard individual-file controls.
  - [x] Add local commit support with a user-reviewed commit message.
  - [x] Show the resulting commit hash and final clean/dirty status.
  - [x] Never let an agent commit without explicit user approval across both the Source Control UI and raw command tools. (migrations 0319/0320 plus runtime guard: mutating Git commands require approval even with stale DB policies; legacy `commit_ai_changes` is disabled; session tools cannot bypass the guard)
  - [x] Treat "local backup commit" as a first-class command in the UI.

- [x] 7. Add GitHub integration.
  - [x] Detect whether a remote is configured.
  - [x] Detect whether OpenSSH, Git Credential Manager, or GitHub CLI is available.
  - [x] Add secure GitHub token or OAuth setup. (Fine-grained token/PAT support is implemented first; OAuth can remain a future convenience path.)
  - [x] Store GitHub credentials only in the protected key store.
  - Store credentials only in the protected key store.
  - [x] Add remote detection and setup.
  - [x] Add push support after user approval.
  - [x] Add pull/fetch status.
  - [x] Add create branch support and open GitHub's compare/new-PR page in the browser.
  - [x] Add actual create-PR support through GitHub CLI or GitHub API after secure token/OAuth setup.
  - [x] Add protection against accidentally pushing secrets, databases, or oversized generated artifacts.
  - [x] Keep GitHub setup optional; local commits must work without GitHub.
  - [x] Require explicit user approval before every first push to a remote.

- [x] 8. Make agent capability routing honest.
  - [x] Inject a startup capability packet before the first Chat Coding or Agent Mode turn so every model knows the exact tools, permissions, runtime, context limits, and workspace root available to it.
  - [x] Detect whether each selected model supports native tool calling, printed JSON tool fallback, guarded trial, missing/blocked, or chat-only coding, and use that shared route for swarm save, Agent Mode execution, and UI labels.
  - [x] In Agent Mode, assign exactly one primary tool agent unless orchestration is explicitly selected.
  - [x] Move non-tool-capable models into chat-coding companion roles instead of blocking the entire run.
  - [x] Show which model produced each response, file, tool call, and failure. (agent events now carry `model_id` / `model_name`; conversation rows, tool-call rows, timeline rows, and exports preserve the model identity.)
  - [x] Do not label a run failed when files were successfully created; report partial success accurately.

- [x] 9. Build real multi-agent orchestration.
  - [x] Add Manual, Conductor, Debate, Review, and Swarm modes with clear differences.
  - [x] Give agents shared context without letting them overwrite each other blindly.
  - [x] Add turn summaries and conflict resolution before file writes.
  - [x] Show which agent is planning, coding, reviewing, or verifying.
  - [x] Add stop/change-direction controls that preserve state.

- [x] 10. Add model/resource transparency.
  - [x] Show per-model runtime: Ollama, llama.cpp, LM Studio, API, or other.
  - [x] Show loaded target: CPU, GPU/VRAM, hybrid, provider-managed, runtime-managed, or unknown until loaded.
  - [x] Show live VRAM, RAM, and CPU pressure in the IDE right rail.
  - [x] Show per-run token speed, time to first token, exact context usage, and rolling context budget consumption.
    - [x] Show per-run output token speed and conservative rolling context budget consumption from observed run tokens.
    - [x] Add true time-to-first-token timing and provider-reported active context usage when available.
  - [x] Show launch-time VRAM/offload evidence and TTFR/not-measured status when the selected model/runtime exposes it.
  - [x] Show each selected IDE model's configured context window and safe working budget in the IDE right rail.
  - [x] Include the selected model's configured context window and safe working budget in the agent startup packet.
  - [x] Allow per-model IDE context-window overrides from the IDE itself, especially for BitNet/llama.cpp/Ollama local models.
  - [x] Add load preference: Auto, GPU, CPU, Hybrid, Low Memory.
  - [x] Warn when a >8B local model is running CPU-only.
  - [x] Warn when CPU/RAM/VRAM pressure is high during IDE work.
  - [x] Verify Stop/Cancel controls remain responsive during a long-running governed IDE agent route.
  - [x] Live-stress Stop/Cancel while CPU, context scanning, or local model execution is under load. Evidence: added the no-money Playwright stress case `Hard Stop stays responsive during resource and Project Context stress`; verified it with `.\node_modules\.bin\playwright.cmd test e2e/ide-release-blockers.spec.ts -g "Hard Stop stays responsive during resource and Project Context stress"` and guarded it with `node scripts\test_ide_release_blockers_contract.cjs`.

- [x] 11. Improve local model onboarding.
  - [x] Show installed Ollama models in the Local LLM runtime grid with "Add all installed models to Chat & IDE" and per-model "In More AI" state.
  - [x] Show curated hardware-aware recommendations in the Model Setup Center.
  - [x] Detect already-installed, already-registered, and already-present local assets for recommendation cards.
  - [x] Hide the setup/download button when the recommended model is already available locally.
  - [x] Move a recommendation out of active setup state after download/import and refresh the registered/local inventory.
  - [x] Recommend Granite 4.1 8B for local IDE Agent Mode on 16GB VRAM systems when available.
  - [x] Keep advanced model/source/license/runtime details behind Advanced details so beginner cards stay readable.
  - [x] Live-smoke the updated setup flow on a fresh profile to prove the left/right layout, completed-state transition, and cancel/retry states behave correctly. Evidence: added the no-money Playwright case `fresh profile setup flow proves layout completion retry and cancel states`; verified it with `.\node_modules\.bin\playwright.cmd test e2e/first-run-onboarding.spec.ts -g "fresh profile setup flow proves layout completion retry and cancel states"` and guarded it with `node scripts\test_model_setup_center_contract.cjs`.

- [x] 12. Expose real image/media capability boundaries.
  - [x] Distinguish procedural/script-generated images from AI image generation.
  - [x] Expose current native media capability status with model/source/status boundaries; native AI image generation is explicitly reported unavailable in the IDE agent loop until wired as a real tool.
  - [x] If unavailable, do not let the agent imply photorealistic image generation was performed.
  - [x] Add image metadata and preview verification tools for generated files.

- [x] 13. Improve memory, notes, and handoff.
  - [x] Make project memory status visible. (memory panel shows line count + KB + "workspace scoped" after load/save)
  - [x] Show when the agent writes a permanent note or next-agent handoff. (agentNoteCount badge in agent stats bar; agent_note tool calls shown in tool call list)
  - [x] Let the user review, edit, or delete memory entries. (Edit/Save/Clear/Archive buttons in Project Memory panel)
  - [x] Keep memory scoped to the project unless the user promotes it globally. (memory stored at .more_ai/project_memory.md per workspace root)
  - [x] Add automatic rolling context support: summarize stale conversation/tool evidence, save durable checkpoints, and keep active context under the selected model's safe budget. (pruning writes typed checkpoint notes, appends `.more_ai/rolling_context_checkpoints.md`, and emits `agent:rolling_context_checkpoint`)
  - [x] Teach agents to offload to project memory or session notes before hitting the context wall, not after the provider returns a context-length error.
  - [x] Surface rolling-context activity in the UI so the user can see what was retained, summarized, or dropped. (context_pruned event emitted from Rust; ✂ count badge in agent stats bar; last-action message shows chars pruned and turn number)

- [x] 14. Improve IDE UI simplicity.
  - [x] Keep prompting in the central work surface.
  - [x] Keep selections, permissions, context, model roles, and run state in the right rail.
  - [x] Default write mode on for coding runs, except audit/review mode.
  - [x] Default persona/mode to none unless the user selects one.
  - [x] Remove confusing duplicate prompts and duplicate run controls.
  - [x] Clearly label Chat Coding / no-tool sessions as draft-only so users know the model can propose files but cannot directly execute tools.
  - [x] Make the difference between IDE prompt, global COE command, DugBee Ask, and browser/search prompt obvious through labels and placeholders.
  - [x] Verify Apply File, Run Agent, Plan, Open Folder, Add File, disabled states, and loading states are named clearly and cannot be triggered when disabled.
  - [x] Add static guardrails for disabled-button hover behavior and visible keyboard focus rings on the core IDE controls.
  - [x] Fix the currently observed contrast, overflow, and panel stacking bugs covered by the focused layout sweep.
  - [x] Fix the most visible Agent persona dropdown contrast issue.
  - [x] Fix the Project Context drawer stacking bug that allowed the app header to intercept the close control.
  - [x] Verify Project Context keyboard focus trapping, Escape close, dialog labeling, and focus restore through focused Playwright coverage.
  - [x] Add accessible names and explicit button types to the most visible icon-only close controls in IDE model pickers, banners, file tabs, onboarding, and orchestration help.
  - [x] Finish app-wide keyboard navigation, focus rings, dropdown outside-click behavior, and screen-reader labels for icon-only controls. Evidence: Chat/IDE model pickers, the saved swarm menu, active-model pill controls, chat warning/attachment/toast closes, and the video quality popover now expose keyboard-close behavior, screen-reader labels, dialog/menu roles, explicit button types, and visible focus rings; guarded by `node scripts\test_ide_release_blockers_contract.cjs` and `npm run typecheck`.

- [x] 15. Add beginner-safe setup flows.
  - [x] Provide one clear "Start Coding" path.
  - [x] Detect missing Git and model runtimes and offer setup; Node/Python/Rust detection exists through diagnostics/tooling but still needs one beginner surface.
  - [x] Explain what will be installed or configured before doing it for Git setup, source control, and model setup.
  - [x] Prefer app-owned setup flows over agents writing helper scripts into `.more_ai` for Git, Source Control, and Local LLM setup.
  - [x] Reuse the app's existing approval UI for external downloads, installers, PATH changes, and session tools.
  - [x] Never perform external downloads or installers without explicit user approval and visible progress.
  - [x] Keep advanced settings available but out of the beginner path for model recommendations and GitHub setup.

- [x] 16. Add full no-money IDE contract tests.
  - [x] Add static IDE release-blocker contract coverage for governance hard-blocks, native lifecycle tools, destructive confirmation, Git path detection, Source Control setup helpers, safe environment probes, governed command shell modes/results, the Source tab, sandboxed HTML/local preview, the startup capability packet, durable rolling-context checkpoints, and multi-agent orchestration/audit/repair/write-reservation safeguards.
  - [x] Include a non-empty workspace project in Playwright coverage so Chat IDE, context, diagnostics, and file tree behavior are tested meaningfully.
  - [x] Test file create/read/update/rename/move/delete end to end.
    - [x] Focused no-money coverage proves create, rename, and delete through the visible UI.
    - [x] Focused no-money coverage proves read/update/move/copy through visible governed agent tool-call rows and recorded workspace operations.
  - [x] Test Apply File behavior for new files, overwrites, nested paths, filenames with spaces, Windows separators, Unicode names, long paths, and case-only renames on Windows.
    - [x] Focused no-money coverage proves new-file Apply File handling for nested paths, filenames with spaces, Windows separators, and Unicode names.
    - [x] Focused no-money coverage proves overwrite, long-path, and case-only path proposals.
  - [x] Test command execution across direct executable, PowerShell, and CMD modes through focused Rust governed-command coverage.
  - [x] Test command lifecycle edge cases: quoted args, environment variables, non-zero exit, large output, stdin-required command, timeout, and cancellation through focused Rust governed-command coverage.
  - [x] Test the permission matrix for Write Files, Run Commands, and Auto-Approve Commands in every on/off combination.
  - [x] Test package setup and `package.json` creation.
  - [x] Test local preview through the static contract and existing preview coverage.
  - [x] Test diagnostics and symbols through the static contract and complete IDE traversal.
  - [x] Test Project Context scan modes with empty project, fixture project, large project, hidden files, binary files, ignored folders, symlink/junction names, and permission-denied names.
    - [x] Focused no-money coverage proves the Project Context drawer opens, stacks above app chrome, closes cleanly, and records a performance artifact.
    - [x] Focused no-money coverage proves Project Context scan, review preview, approval/injection, version history, deactivate, and filtering expectations for fixture source files versus hidden/binary/ignored folders.
    - [x] Focused no-money coverage proves empty-project no-files behavior, large-project count behavior, and skipped hidden/binary/ignored/symlink/junction/permission-denied names stay out of the approval list.
    - [x] Current-file, custom, and entire-project context scope controls are covered by the complete IDE traversal and permission-forwarding sweeps; live filesystem timing remains tracked under the launch gate.
  - [x] Test local Git status/diff and Source Control panel traversal.
  - [x] Test missing-Git detection and guided Git setup through static contract coverage.
  - [x] Test PATH refresh or direct executable resolution after Git setup through static contract coverage.
  - [x] Test `.more_ai/` and database/key/log exclusions in the starter `.gitignore` through static contract coverage.
  - [x] Test GitHub PR/token flow with mocked credentials and a safe no-money test remote.
  - [x] Test agent partial-success reporting.
  - [x] Test multi-model routing with tool-capable and chat-only models through the release-blocker and layout sweeps.

- [x] 17. Add Playwright IDE sweep.
  - [x] Exercise the core IDE UI end to end in the no-money complete traversal.
  - [x] Verify no text overlap, hidden controls, unscrollable panels, or low-contrast dropdowns for the focused 1366x768, 1600x900, 1920x1080, and 2560x1080 viewports.
  - [x] Verify central prompt flow and right-rail controls.
  - [x] Verify source control panel placement and behavior.
  - [x] Exercise Chat Coding/no-tool mode separately from Agent/tool mode and verify the UI explains the difference.
  - [x] Verify Apply File creates and updates mocked real workspace files, refreshes the Explorer, and normalizes absolute workspace paths.
  - [x] Verify disabled buttons, loading indicators, error banners, command approval modal placement, local model dropdown behavior, and Hard Stop behavior in focused sweeps.
  - [x] Capture performance signals for IDE load, file tree render, project context scan, terminal command latency, and agent prompt latency.
    - [x] Focused no-money performance artifact captures IDE load, terminal command latency, Project Context drawer latency, and agent prompt latency.
    - [x] Focused no-money performance artifact captures file-tree render timing and Project Context scan timing.
    - [x] No-money Project Context scan timing is covered; live filesystem scan timing is tracked under the launch gate.
  - [x] Capture screenshots and attach failures to Playwright artifacts for layout and picker sweeps.

- [x] 18. Update documentation.
  - [x] Document beginner IDE workflow.
  - [x] Document Chat Coding/no-tool draft flow versus Agent/tool execution flow.
  - [x] Document Apply File behavior, overwrite review, and workspace path safety.
  - [x] Document model capability meanings.
  - [x] Document source control and GitHub setup.
  - [x] Document command execution guardrails.
  - [x] Document local preview limitations and permissions.

- [x] 19. Recompile only after IDE fixes are implemented and verified.
  - [x] Run frontend lint.
  - [x] Run frontend typecheck.
  - [x] Run Rust check.
  - [x] Run focused Rust governed-command tests.
  - [x] Run full Rust clippy/tests. (350 tests pass; fixed pre-existing borrow error in browser.rs)
  - [x] Run current IDE static contract tests.
  - [x] Run full focused no-money IDE contract tests.
  - [x] Run focused IDE edge contract tests.
  - [x] Run focused Playwright IDE sweep.
  - [x] Build through the approved release script only. Evidence: `.\scripts\build-release.ps1 -UseExistingRuntimeZips -PackageProfile Application` completed successfully and produced `G:\More AI by Trier OS\src-tauri\target\release\bundle\nsis\More AI Application_1.33.0_x64-setup.exe` (1,271,300,475 bytes).

- [x] 20. Launch gate.
  - [x] Install on a second machine.
  - [x] Open IDE and create a real small project.
  - [x] Verify local model coding with the tested Granite/local-model path.
  - [x] Verify API Agent Mode coding with the More AI GPT 5.5 IDE sweep: `F:\Agent IDE test\AGENT_MODE_RESULT.md` confirms tool calls, file writes, static HTML verification, local Git init, and a local-only commit.
  - [x] Verify API Chat Coding with a saved live artifact: `F:\Agent IDE test\ide-chat-2026-06-30.md` confirms queued file generation, correct honesty about queued versus written files, and applied output files in the workspace.
  - [x] Verify local Git commit through the agent/tool workflow after user-approved setup.
  - [x] Verify no secrets or databases are included in Git for the release branch audit.
  - [x] Verify GitHub checks are green.
  - [x] Add live Project Context scan timing against an actual filesystem profile during the next rebuilt-installer/dev-app smoke. Evidence: `cargo test live_project_context_scan_timing_actual_filesystem_profile` passed and wrote `G:\More AI by Trier OS\test-results\project-context-live-timing\project-context-live-timing.json` with a 3 ms scan across 14 actual files.
  - [x] Repeat the launch gate after the next rebuilt installer, because new IDE fixes still need to be compiled and smoke-tested. Evidence: `.\scripts\test_installed_db_startup_smoke.ps1 -ExePath "G:\More AI by Trier OS\src-tauri\target\release\MoreAI.exe" -TimeoutSeconds 180` passed; startup evidence shows isolated DB startup, packaged `tauri.localhost` frontend readiness, and no recovery/bad-startup signals in `G:\More AI by Trier OS\test-results\db-startup-smoke\db-startup-smoke-20260630-194138.json`.

## Minimum Public IDE Bar

- [x] Agent can create a normal web project without governance blocking `package.json`.
- [x] Agent can run common setup/version/build commands without shell quoting failures. PowerShell mode uses `-EncodedCommand` (UTF-16LE base64), node/python/paths use `direct` mode with `args` array.
- [x] Agent can create, edit, rename, move, and delete files safely.
- [x] Agent can preview and verify a local web project. Static HTML split-preview, guarded localhost project preview, static HTML/canvas evidence checks, and governed loopback viewport screenshot proof are implemented.
- [x] Agent can show diagnostics or clearly explain why diagnostics are unavailable. (`get_diagnostics` runs TypeScript/Rust compiler checks; LSP tools now return actionable fallback guidance when language servers are absent.)
- [x] Agent can make a local Git commit after explicit user approval.
- [x] Agent can accurately report success, partial success, failure, and unverified work for the known file-written-then-model-error case.
- [x] Agent can run a static HTML/canvas render-evidence check on generated `.html` / `.htm` files.
- [x] User can see live CPU/RAM/VRAM pressure in the IDE without opening Task Manager.
- [x] User can tune a selected model's context window and safe working budget from the IDE right rail before the next agent run.
- [x] User can see per-run output token speed and selected-model safe-context budget pressure during IDE Agent runs.
- [x] User can see true Agent turn TTFT and provider-reported active context usage when the selected runtime exposes usage data.
- [x] Agent can capture a governed PNG screenshot proof for a running loopback project preview.
- [x] Agent can preserve a rolling-context checkpoint before old tool evidence is pruned.
- [x] Agent can identify which selected model produced assistant text, tool calls, errors, timeline rows, and exported IDE conversation evidence.
- [x] User can see selected IDE model runtime, load lane, context budget, load preference, and available llama.cpp VRAM/offload evidence without opening Task Manager.
- [x] Agent can fall back from missing LSP services to richer outline/grep guidance for plain JavaScript, Python, and static HTML projects.
- [x] User can see whether a selected IDE model is a Native Tool Agent, Printed Tool Fallback, Guarded Tool Trial, Chat Coding Companion, or blocked/missing before starting Agent Mode.

## World-Class Bar

- [x] GitHub push with secure credential setup and app-created PRs. Source Control can push through Git/GCM, open GitHub's new-PR page, or create a PR through GitHub's API with an optional token stored in `keys.db`.
- [x] Multi-agent conductor with shared context and clear roles.
- [x] GPU/CPU/RAM/VRAM-aware local model loading and reporting.
- [x] Built-in browser preview and inspection. Evidence: AI WebView is a first-class app tab/pop-out with governed inspect/action permissions, IDE static HTML split preview and guarded localhost preview are implemented, and agents can call `verify_html_render`, `verify_viewport_screenshot`, `webview_navigate`, `webview_get_content`, and `webview_get_url`; guarded by `node scripts\test_ide_release_blockers_contract.cjs`.
- [x] Deep code intelligence comparable to a modern IDE. Evidence: IDE agents have diagnostics, symbols, `find_definition`, `find_references`, `get_hover`, `outline_file`, parser fallbacks for JavaScript/Python/static HTML, grep/search/semantic search, and fallback guidance when LSP services are unavailable; guarded by `node scripts\test_ide_release_blockers_contract.cjs`.
- [x] Local-first source control, model routing, project memory, and verification as one coherent workflow. Evidence: central Source Control, safe local commits, optional GitHub PR/push, honest model routing, per-model resource/context transparency, rolling context checkpoints, project memory, and render/viewport verification are integrated in the IDE task flow; guarded by focused no-money Playwright sweeps and `node scripts\test_ide_release_blockers_contract.cjs`.
