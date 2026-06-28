# ChatGTP Playwrite IDE Audit

Date: 2026-06-28
Scope: More AI by Trier OS IDE functions only.

## Executive Summary

The mocked no-money IDE Playwright suite now passes across the main IDE workflows I could exercise safely: model selection, command palette, editor/Monaco controls, markdown preview, file creation, center tabs, terminal, inbox directives, Search/Replace, Git panel, Agent permissions, Conductor assignment, command approval, write-file refresh, and responsive layout.

I also ran a tiny local Ollama smoke test. Ollama itself is reachable and `qwen:latest` returned `IDE_OK`, but `bitnet-b1.58-2b:latest` is advertised by Ollama and fails to load from disk. That is a real user-facing risk if the IDE auto-selects or recommends that local model without validating generation readiness.

## Fix Pass - 2026-06-28

Fixed in this pass:

- Command palette modal now sits above the app header and closes with Escape.
- IDE local model selection now probes actual generation readiness before accepting a local/Ollama model for IDE work.
- IDE context persistence now stores metadata only and rehydrates file content from disk on send.
- Manual context add/remove now uses normalized file paths instead of file names.
- Active Hard Stop now has dedicated long-running-agent Playwright coverage that verifies `kernel_cancel_all_sessions` and `cancel_agent_loop` IPC.
- `ide-complete-audit.spec.ts` has a named package script entry.

Live model evidence:

- Installed `granite4.1:8b` through local Ollama. It returned a native `tool_calls` payload for a fake `write_file` tool and then wrote `F:\Agent IDE test\granite_ide_chat_probe.txt` with `GRANITE_IDE_CHAT_OK`.
- No DeepSeek environment key name was available in this shell. `OPENAI_API_KEY` was available, so I used `gpt-5.5` for one tiny API tool-call smoke. It wrote `F:\Agent IDE test\openai_api_tool_probe.txt` with `OPENAI_IDE_TOOL_OK`.

## Verification Run

Passed:

```powershell
node scripts\test_coe_ide_contract.cjs
node scripts\test_ide_release_blockers_contract.cjs
node scripts\test_monaco_editor_contract.cjs
.\node_modules\.bin\playwright.cmd test ide-complete-audit.spec.ts ide-release-blockers.spec.ts ide-world-class-layout.spec.ts --reporter=list --workers=1
```

Final Playwright result:

```text
10 passed
```

Local model smoke:

```text
Ollama /api/tags: reachable, 12 local models listed after Granite install.
bitnet-b1.58-2b:latest: failed to load model blob.
qwen:latest: returned IDE_OK, done=true, total_duration about 2.7s.
granite4.1:8b: installed successfully, returned native tool_calls for write_file.
```

Online API live smoke:

```text
DeepSeek: skipped because no DeepSeek key name was available to this shell.
OpenAI gpt-5.5: passed native tool-call smoke and wrote OPENAI_IDE_TOOL_OK.
```

## Playwright Coverage Added

New focused spec:

```text
e2e/ide-complete-audit.spec.ts
```

Test harness updates:

```text
e2e/mock-tauri.ts
e2e/helpers.ts
e2e/ide-release-blockers.spec.ts
e2e/ide-world-class-layout.spec.ts
```

The mock harness now covers IDE commands needed by the audit traversal: workspace context collection, terminal execution/cancel, Git status/diff/stage actions, session tools, write confirmation, command approval, and Hard Stop IPC.

## Findings

### P1 - Command Palette Can Render Under The Fixed Header

Evidence: Playwright could see the `Close command palette` button, but normal click was intercepted by the COE/header metrics area. Source cause is z-index ordering: `.app-header` uses `z-index: 2147482000`, while `.ide-command-palette-overlay` uses `z-index: 12000`.

Impact: A user may open the IDE command palette and be unable to click its close button in some viewport/header states. Overlay click outside the palette still works when clicking below the header, but the visible close button is not reliable.

Status: fixed. The overlay z-index now clears the fixed app header, Escape closes the palette, and Playwright verifies Escape plus close-button dismissal.

### P1 - Local Model List Can Contain Broken Models

Evidence: Ollama listed `bitnet-b1.58-2b:latest`, but `/api/generate` failed with an unable-to-load-model blob error. `qwen:latest` responded successfully.

Impact: The IDE may show or pick a local model that looks installed but cannot generate. Users would experience failed agent runs even though the model appears available.

Status: fixed. Local/Ollama IDE model selection now runs a tiny capped generation probe, caches ready/failed state in the UI, and blocks broken models with repair/re-pull guidance.

### P2 - IDE Context Files Persist Full File Contents In localStorage

Source: `src/components/IdeWorkspace.tsx` persists `ide_context_files` with full `content` fields.

Impact: Entire-project or large custom context can exceed localStorage quota, slow startup, or silently drop context because storage failures are caught and ignored. It can also persist sensitive project text longer than the user expects.

Status: fixed. Persisted context is now metadata-only; IDE sends rehydrate file content from disk immediately before execution.

### P2 - Manual Context De-Dupes And Removes By File Name Only

Source: `handleAddContext` prevents duplicates by `f.name === activeFile.name`; `handleRemoveContext` removes by name.

Impact: A user cannot add both `src/config.json` and `tests/config.json`. Removing one duplicate name can remove the wrong context entry.

Status: fixed. Context add/remove identity now uses normalized full paths.

### P2 - Hard Stop Active-Run Path Needs Dedicated Long-Running Test

Status: fixed. A new release-blocker test starts a long-running mocked agent route, verifies Hard Stop becomes enabled, clicks it, verifies the UI reports cancellation, and asserts `kernel_cancel_all_sessions` plus `cancel_agent_loop` were invoked.

### P3 - Broad IDE Test Coverage Was Previously Behind The UI

Before this pass, release-blocker tests covered important agent approval/write refresh flows, but there was no single broad IDE traversal touching model bar, command palette, editor toggles, terminal, inbox, Search/Replace, Git, Plugins, and layout together.

Status: fixed. `e2e:ide-complete-audit` was added to `package.json`; local verification used the repo-local Playwright binary because the global npm shim on this machine failed to resolve `npm-cli.js`.

## Areas Verified As Working In Mocked IDE

- IDE shell loads with mocked Tauri bridge.
- Model band collapses and expands.
- Online API and OpenRouter model popovers open.
- Safe/free model selection is enforced in no-money mode.
- Command palette opens and command labels render.
- File tree opens markdown content.
- Markdown preview toggles.
- Monaco minimap and inline autocomplete toggles render.
- New file overlay creates a workspace file in the mocked bridge.
- Agent, Tools, Plugins, and Editor center tabs render current surfaces.
- Terminal command execution returns mocked output.
- Terminal transcript clear works.
- Inbox directive path appends mocked directive file.
- Workspace Search/Replace finds, previews, and renders replacement text.
- Git panel refreshes, shows branch status, and loads diff text.
- Agent permission toggles for write, run commands, and auto-approve commands render expected state.
- Conductor mode assigns no-money selectable workers.
- Command approval dialog appears, accepts, and resumes.
- Auto-approve command path suppresses the prompt and resumes.
- Agent write-file result refreshes the file explorer.
- Layout remains usable at 1366x768, 1600x900, 1920x1080, and 2560x1080 ultrawide.

## Recommended Next Work

1. Add an app-bound live-provider IDE smoke harness that uses the encrypted key store and records only pass/fail, model id, latency, and sanitized error class.
2. Run the DeepSeek V4 Flash/Pro live smoke once a DeepSeek key is available to the test boundary.
3. Repair or re-pull `bitnet-b1.58-2b:latest`, or keep it blocked from IDE placement until its generation probe passes.
4. Repair the local global npm shim (`npm run ...` currently fails looking for `npm-cli.js`); CI should still use its own clean Node/npm install.
