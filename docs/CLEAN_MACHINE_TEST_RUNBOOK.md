# Clean-Machine Test Runbook

Last updated: 2026-06-09

This runbook defines the release smoke test for a normal user installing More AI without terminal commands.

## Scripted Release Gate

Run this before a release candidate is accepted:

```powershell
npm run test:clean-machine-acceptance
npm run test:db-health
npm run test:db-upgrade-profile
npm run test:db-installed-startup
npm run test:migrations
```

This gate verifies that the implementation still has the clean-machine hooks this runbook depends on: first-run runtime scanning, model import, duplicate model prevention, Starter Pack setup and cancellation, runtime repair actions, database health diagnostics, migration immutability guidance, upgrade-profile migration behavior, packaged EXE startup DB behavior, image-generation fallback guidance, offline export, unsupported models hidden from primary selectors, and missing optional dependencies showing setup actions instead of stack traces.

`npm run test:db-installed-startup` is the local packaged-EXE DB smoke. It stops More AI, launches `src-tauri\target\release\MoreAI.exe` with `MOREAI_DB_APP_DATA_DIR` pointed at an isolated clean folder under `test-results\db-startup-smoke`, records DB/startup evidence there, and stops the app. It must not move, rename, or delete the current user's live app-data profile.

A release candidate cannot pass this gate while the app still requires the user to hunt for setup instructions. No terminal commands should be needed in the normal user path. The manual profile checks below still provide the final real-machine evidence.

## Test Profiles

- Windows clean machine, no AI runtimes installed.
- Windows machine with Ollama models already installed.
- Windows machine with Hugging Face cache assets.
- Windows machine with ComfyUI already running.
- Low-resource machine with onboard graphics.
- API-only setup with OpenRouter or direct provider keys.
- Offline installer machine with no internet.

## Core Pass

1. Install More AI.
2. Launch More AI.
3. Confirm no startup recovery dialog appears and Settings > Local LLM > Database Health reports the main, keys, score, memory, provenance, and agent memory databases without active live recovery.
4. Confirm DugBee voice status is `warming`, `ready`, or `fallback`, never misleading.
5. Confirm first-run bootstrap scans hardware, local runtimes, and local model folders.
6. If no usable model exists, confirm Starter Pack setup appears with Download, Skip, and Cancel.
7. Download Starter Pack and confirm Ollama and llama.cpp / BitNet models register automatically.
8. Open Chat and confirm only runnable chat-capable models appear.
9. Ask a simple prompt and confirm a local or API model answers.
10. Open Picture Editor and confirm hosted image generation works when a valid key exists.
11. If ComfyUI is running with a supported checkpoint, confirm local image generation can run without manual wiring.
12. Remove an API key and confirm direct-provider models disappear from selectors.
13. Confirm unavailable models appear only in setup or diagnostics with a repair action.

## Failure Rules

The release candidate fails if:

- The user lands in an empty AI experience with no guided next action.
- Startup shows a database recovery dialog, active live-recovery DB, modified applied migration, or degraded key store on a clean profile.
- A model appears selectable but cannot run on that surface.
- A stack trace is shown in a primary user workflow.
- The scripted release gate fails.
- DugBee reports the wrong active voice engine.
- A first-run model download cannot be canceled.
- Pricing or deprecation metadata is missing during a model-selection decision.

## Evidence To Capture

- Screenshot of first-run bootstrap result.
- Screenshot or copied JSON from Database Health.
- Screenshot of clean Chat selector.
- Screenshot of Starter Pack setup or skip state.
- Logs for model import and `models:updated`.
- Offline installer manifest when testing offline export.
