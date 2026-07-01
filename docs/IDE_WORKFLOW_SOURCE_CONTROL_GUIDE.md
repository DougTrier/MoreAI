# More AI IDE Workflow and Source Control Guide

This guide is the working contract for the More AI IDE. It is meant to keep the app simple for beginners while preserving the deeper local-first tooling needed by advanced coding users.

## Beginner Start Coding path

The beginner path should feel like one clear runway:

1. Open a project folder.
2. Pick a coding model, or let More AI recommend one for the detected hardware.
3. Choose Chat Coding for draft-only code help, or Agent Mode for governed tool execution.
4. Review proposed file writes before they are applied.
5. Use Source Control for local commits and optional GitHub publishing.

More AI should detect missing Git, Node, Python, Rust, local model runtimes, and model assets. It should explain what will be installed or configured before any setup action starts. External downloads, installers, PATH changes, and session tools must require explicit user approval and visible progress.

## Chat Coding versus Agent Mode

Chat Coding is draft-only. Chat Coding models can explain code, propose changes, and queue files for the user to apply, but they do not directly run workspace tools.

Agent Mode executes governed IDE tools. The primary tool agent can read, write, search, inspect, run approved commands, verify previews, and report evidence. When a selected model is not tool-capable, More AI should keep it as a Chat Coding Companion instead of blocking the whole run.

Agent Mode must show which model produced assistant text, files, tool calls, failures, and verification evidence. A file-written-then-model-error result is partial success, not a failed job.

## Apply File behavior and workspace path safety

Apply File is the boundary between a model proposal and disk state. New files, overwrites, nested paths, filenames with spaces, Windows separators, Unicode names, long paths, and case-only rename scenarios must stay inside the selected workspace root.

Protected paths remain blocked: secrets, real `.env` files, key databases, audit databases, app profile databases, governance pack files, release configuration, generated state, and system-sensitive locations. Destructive delete and folder operations require the write-confirm surface even when normal writes are auto-approved.

The Explorer should refresh after agent, Conductor, or manual file writes so the user never has to reload the app to see what changed.

## Model capability meanings

More AI uses visible route labels so users do not need to know provider internals:

- Native Tool Agent: the model/runtime supports direct structured tool calling.
- Printed Tool Fallback: the model can emit strict JSON actions that More AI interprets through guarded tools.
- Guarded Tool Trial: the model is allowed to try Agent Mode, but its tool support is not certified.
- Chat Coding Companion: the model can discuss, review, or draft code while another model handles tools.
- Missing or blocked route: the exact runtime tag, provider, key, or local asset is unavailable.

Swarm, Manual, Conductor, and Debate modes must use the same routing truth. A selected team should never become agent soup: there is one primary tool agent unless the user explicitly chooses orchestration.

## Source Control and GitHub setup

Source Control belongs in the central IDE tabs beside Editor, Agent, Tools, and Plugins. It should show Git availability, repository status, branch, last commit, changed files, staged files, remote status, and helper tool availability.

Local Git must work without GitHub. More AI can initialize a repo, configure local repo identity, add a starter `.gitignore`, stage files, create local commits, and show the resulting commit hash after user approval.

GitHub is optional. More AI can configure a remote, fetch, pull fast-forward, push after confirmation, open GitHub compare/new-PR in the browser, or create a pull request through the GitHub API. Optional GitHub tokens are stored only in encrypted `keys.db`; raw tokens never belong in project files, logs, exported transcripts, or `more_ai.db`.

Before any push, More AI must block tracked secrets, local databases, generated state, oversized artifacts, and unsafe release payloads.

## Command execution guardrails

IDE command execution supports direct executable, PowerShell, CMD, SH, and conservative auto mode. Direct executable mode uses an argument array and is preferred for version checks, `node -e`, `python -c`, paths with spaces, and other commands that do not need a shell.

Auto mode refuses shell control operators with a structured explanation. Intentional chaining requires an explicit shell mode and still obeys the permission matrix for Write Files, Run Commands, and Auto-Approve Commands.

Every command result should include command, working directory, shell mode, stdout, stderr, combined output, exit code, duration, timeout, cancellation, and whether policy refused the command.

Mutating Git commands must require approval through the Source Control or governed command path. Agents cannot bypass that guard with raw `git add`, `git commit`, branch mutation, reset, clean, push, or pull commands.

## Local preview limitations and permissions

Static `.html` and `.htm` files can be previewed in the central IDE editor through a sandboxed split pane tied to the live buffer.

Local project preview is loopback-only. More AI can open `localhost`, `127.0.0.1`, or `::1` project dev servers and must block internal app sidecar ports. Agents can use render evidence and viewport screenshot tools to prove generated UI rendered before claiming success.

Preview tools verify project output; they do not grant access to external websites, private app internals, provider dashboards, credentials, or unrelated local services.

## Context window and rolling context

Selected IDE model cards should show context window and safe working budget. The same values are included in the agent startup capability packet so the agent knows its limits before it starts.

Agents should offload durable findings into project memory, session notes, or rolling context checkpoints before hitting the context wall. More AI should surface rolling-context activity so the user can see what was retained, summarized, or dropped.

## Live resource badges and load preference

Selected local model cards should show runtime, load lane, live resource badge, launch-time offload evidence, token speed, time to first output, context usage, and TTFR when available.

Load preference should be user-selectable: Auto, GPU, CPU, Hybrid, or Low Memory. Auto should prefer GPU for 5B+ local models and strongly recommend GPU for models larger than 8B. If a large local model is CPU-only, the IDE should warn that performance will be much slower.

Resource information is a trust feature. Users should know whether a slow result came from the model, the runtime, CPU/RAM pressure, VRAM pressure, or a missing/offline provider route.
