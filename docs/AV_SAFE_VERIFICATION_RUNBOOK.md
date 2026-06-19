# AV-Safe Verification Runbook

Created: 2026-06-19

This workspace has triggered Bitdefender on Codex-launched command chains. Treat command correctness as a release-risk surface, not a routine detail.

Root cause correction: the issue is malformed, over-broad, or insufficiently checked commands. The problem is not PowerShell itself or antivirus itself. Every command must be valid for Windows PowerShell syntax, valid in its quoting and paths, and narrow enough to explain before it runs.

## Rules

- File edits via `apply_patch` are preferred for normal implementation work.
- Before any PowerShell or shell command, re-read the exact command and confirm it is syntactically correct, correctly quoted, path-valid, narrow, and necessary.
- Do not run malformed commands, encoded PowerShell, `.ps1` scripts, broad npm/test launchers, Playwright/browser automation, dev servers, release/build scripts, process scans/stops, or other process-launching commands unless Doug explicitly approves that exact command.
- Do not count a verification as passed if antivirus blocked, interrupted, quarantined, or partially prevented the run.
- If antivirus flags, stop immediately, record the exact attempted command, and choose a safer route before retrying.
- Do not use subagents unless they receive this AV/command-safety context.

## Command Preflight

Before running a command, write down the exact command and check:

- **Syntax:** The command is valid PowerShell syntax and does not contain accidental regex escapes, unterminated quotes, malformed pipes, or copied prompt text.
- **Quoting:** Paths with spaces are quoted. Regex strings are quoted once and escaped for the tool being called, not double-escaped by habit.
- **Scope:** The command names exact files, exact scripts, or exact package scripts. It does not scan or operate on broad directories unless that breadth is the point and Doug approved it.
- **Side effects:** The command is read-only, a static check, or an approved write/build/run action. Browser, dev-server, app-launch, process-control, and installer commands are high risk.
- **Working directory:** The command runs from the correct folder and does not depend on a guessed current directory.
- **Evidence:** If the command fails due to malformed syntax, do not “fix and fire” repeatedly. Stop, record the bad command, correct the reasoning, then run only after the corrected command passes this preflight.

## Verification Tiers

1. **File edit only**
   - Uses `apply_patch`.
   - Lowest risk.
   - Good for code, docs, contracts, and checklist updates.

2. **Read-only command**
   - Examples: a narrowly scoped `rg` or single-file read.
   - Requires careful pre-check of the exact command.
   - Avoid when the needed context is already available.

3. **Single static test command**
   - Examples: one `npm run test:...`, one `cargo check`, one `python -m py_compile`.
   - Requires Doug approval for the exact command.

4. **Browser/dev-server/runtime command**
   - Examples: Playwright, Vite dev server, Tauri app launch, installed smoke, release scripts.
   - Highest risk.
   - Requires explicit approval and should be run one command at a time with no parallel process launches.

## DugBee/TTS Current Queue

The DugBee TTS checklist keeps the authoritative approved-only queue. Live voice, installed EXE, Playwright, offline Piper, and clean-machine checks remain open until they complete without antivirus interruption.

When automated smoke is unsafe, use `docs\DUGBEE_TTS_LIVE_ACCEPTANCE_CHECKLIST.md` for manual evidence collection instead of asking Codex to launch Playwright, a dev server, PowerShell smoke, or the installed app.

Latest blocked/interrupted attempt: `npm run e2e:smoke`. It starts Vite and Playwright/Chromium and must not be counted as passed evidence from the interrupted run.

Clean static checks completed after this protocol was added:

- `npm run test:bee-voice`
- `npm run test:coe-live-context`
- `npm run test:dugbee-nav`
- `npm run test:dugbee-personality`
- `npm run test:first-run-onboarding`
- `npm run test:release-packaging`
- `npm run test:clean-machine-acceptance`
- `npm run typecheck`
- `cargo check`
- `C:\Users\Doug\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe -m py_compile bee_server.py`

Clean browser smoke completed after command/test preflight:

- `npm run e2e:smoke` passed 8/8 after smoke setup stopped waiting on unrelated lazy workspace compilation and AudioContext close calls were made idempotent.

Remaining high-risk checks:

- `.\scripts\test_installed_db_startup_smoke.ps1` because it is a PowerShell script and launches the installed app.
