# Engineering Specification - More AI by Trier OS

**Version:** 1.0.8  
**Date:** 2026-06-24
**Author:** Doug Trier / Trier OS  
**Classification:** Internal - Current Application State

This document is the current-state engineering reference for the live More AI by Trier OS repository. It replaces the older 2026-05-30 reconstruction snapshot, which contained stale counts and stale security assumptions.

Source of truth used for this refresh:

- Live repository under `G:\More AI by Trier OS`
- `src\App.tsx`
- `src\components\IdeEditor.tsx`
- `src-tauri\tauri.conf.json`
- `src-tauri\capabilities\default.json`
- `src-tauri\migrations`
- Fresh `dist\assets` from `npm run build`
- `package.json` and `npm ls --depth=0`
- `npm run typecheck`
- `npm run lint`
- `npm run build`
- `npm run e2e`
- `node scripts\scan_ipc.cjs`

---

## 1. Product Overview

More AI by Trier OS is a local-first governed AI execution platform delivered as a Tauri 2 desktop application. It is not a cloud-only chatbot wrapper. The app coordinates local models, external API providers, local Python sidecars, governed agent execution, peer collaboration, creation tools, an IDE, and a voice-facing DugBee/COE layer.

Core invariants:

- Local-first by default.
- API keys stay in Rust/backend storage, not React.
- Provider calls route through Rust adapters and registries.
- Real-time model output flows through Tauri events.
- Governance and permission checks fail closed.
- Python sidecars are optional and must degrade gracefully if unavailable.
- User file access is scoped, not root-drive wide.
- Agents must leave audit/provenance records for meaningful actions.

---

## 2. Current Tech Stack

| Layer | Current Technology |
|---|---|
| Desktop shell | Tauri 2 |
| Frontend | React 19, TypeScript 5.8.3, Vite 7.3.2 |
| Editor | Monaco Editor 0.53.0 via `@monaco-editor/react` 4.7.0 |
| Backend | Rust, Tokio, SQLx, Reqwest 0.12, rustls |
| Data | SQLite databases in OS app data directories |
| Crypto/keying | aes-gcm, argon2, sha2, keyring, zeroize, p256 |
| UI/visualization | Recharts, Mermaid |
| Documents | `docx` |
| Testing | Playwright 1.59.1, TypeScript, ESLint, Rust tests |
| Python sidecars | FastAPI/Uvicorn style local services |

Application identifier: `com.trieross.more-ai`

Default window:

- Width: 1400
- Height: 900
- Minimum width: 1200
- Minimum height: 760

---

## 3. Current Architecture

```text
React/Tauri WebView shell
  -> 39 workspace routes
  -> lazy-loaded heavy workspaces
  -> Tauri invoke calls and event listeners

Tauri 2 Rust bridge
  -> 1,740 registered handlers
  -> 962 distinct frontend literal invokes
  -> 0 missing frontend-to-Rust handlers
  -> provider adapters, model registry, governance, DB pools, sidecar lifecycle

Data layer
  -> more_ai.db
  -> keys.db
  -> model_scores.db
  -> provenance.db
  -> memory.db

Local services
  -> 13 active token-authenticated Python sidecars
```

Current repository counts:

| Metric | Current |
|---|---:|
| Workspaces / `TabId` routes | 39 |
| Top-level TSX component files in `src/components` | 173 |
| Registered Rust Tauri handlers | 1,740 |
| Distinct frontend literal invokes | 962 |
| Missing frontend-to-Rust handlers | 0 |
| Rust command modules in `src-tauri/src/commands` | 287 |
| Rust files under `src-tauri/src` | 360 |
| SQLite migration files | 288 |
| Latest migration | `0311_repair_model_selection_view_v2.sql` |
| Playwright spec files | 12 |
| i18n JSON files | 24 |
| Manual body translation files | 11 |

---

## 4. Source Code Metrics

The active measured set is based on tracked repository files and excludes `node_modules`, `dist`, Rust build targets (`src-tauri/target*`), `.git`, Playwright output, test result output, `vendor`, archive folders, Python cache folders, and the generated `.more_ai/workspace_index.json`.

| File Type | Files | Lines |
|---|---:|---:|
| `.ts` | 75 | 17,050 |
| `.tsx` | 195 | 95,156 |
| `.rs` | 362 | 174,217 |
| `.css` | 138 | 50,649 |
| `.sql` | 294 | 7,483 |
| `.py` in active source set | 33 | 11,943 |
| `.cjs` | 52 | 6,649 |
| `.json` | 595 | 66,849 |
| `.md` docs/task files | 134 | 8,070 |
| **Measured code/docs set** | **1,878** | **438,066 lines** |
| Root Python sidecar/agent subset | 18 | 9,375 |

---

## 5. Directory Map

```text
More AI by Trier OS/
  src/
    App.tsx                         App shell, tab routing, lazy route imports
    App.css                         Design tokens and global styling
    components/                     173 top-level TSX component files
      ChatWorkspace.tsx
      IdeWorkspace.tsx
      IdeEditor.tsx
      ModelRegistry.tsx
      SettingsWorkspace.tsx
      ColosseumWorkspace.tsx
      DocCreatorWorkspace.tsx
      PictureEditorWorkspace.tsx
      AIWebViewWorkspace.tsx
      P2PCollaborateWorkspace.tsx
      ...
    i18n/                           24 JSON files, including 11 manual body files
    types/
    utils/

  src-tauri/
    src/
      lib.rs                        App setup, state init, invoke handler registration
      main.rs                       Tauri entry point
      db.rs                         Main SQLite pool initialization
      key_store.rs                  API key encryption/storage
      score_store.rs                Model run metrics
      provenance_store.rs           Code provenance and hash chain
      adapters/                     Provider adapters
      commands/                     287 Rust command modules
      memory/                       Reasoning memory subsystem
    migrations/                     288 SQL migrations, latest 0311
    capabilities/default.json       Tauri capability scope
    tauri.conf.json                 App config, CSP, asset protocol

  e2e/                              12 Playwright specs
  scripts/                          Contracts, scanners, test helpers
  governance/                       Governance docs/config
  more-ai-bridge/                   Bridge support code
```

---

## 6. Frontend Architecture

### 6.1 Workspace Routing

Current app routing is centered in `src\App.tsx`. The current `TabId` union contains 39 routes:

`p2p`, `webview`, `colosseum`, `journal`, `briefing`, `chat`, `ide`, `ai`, `music`, `voice`, `skills`, `growth`, `knowledge`, `translation`, `bridge`, `mcp`, `metrics`, `settings`, `manual`, `openrouter`, `orchestra`, `swarm`, `execution`, `scheduler`, `agent`, `apps`, `multiapp`, `adversary`, `webagent`, `docextractor`, `doccreator`, `piceditor`, `emailrep`, `folderwatchers`, `playbooks`, `agents`, `catalog`, `editor`.

Primary navigation grouping:

| Category | Count | Workspaces |
|---|---:|---|
| Create | 7 | Music Studio, Voice Studio, Video Editor, Picture Editor, Growth, Doc Creator, Doc Extractor |
| Build | 8 | IDE, Skill Builder, Orchestra, Swarm, Scheduler, Multi-App, Folder Watchers, Playbooks |
| Platform | 5 | Agents, Model Catalog, Settings, Email Reputation, Manual |
| Top-level/direct surfaces | 5+ | Chat, AI Colosseum, AI WebView, P2P Collaborate, Today's Brief |
| Deep-nav/hub surfaces | 14+ | Knowledge, Translation, Bridge, MCP, Metrics, OpenRouter, Run Intelligence, Unified Agent, External Apps, Red Team, Agent Builder, Daily Briefing, Decision Journal, Editor |

### 6.2 Lazy Loading and Cold Start

Heavy workspaces are lazy-loaded from `App.tsx` with `React.lazy`. This includes chat, IDE, settings, metrics, music, voice, manual, OpenRouter, skill builder, growth, knowledge, translation, bridge, MCP, orchestration, agents, catalog, document/image tools, P2P, WebView, video, ledger, and Colosseum surfaces.

`mountedTabs` is session-only. On startup, `App.tsx` removes the legacy `app_mounted_tabs` localStorage key. This prevents previous sessions from forcing every visited workspace to remount during a cold start.

Current `MODEL_AWARE_TABS`:

`chat`, `ide`, `orchestra`, `swarm`, `music`, `voice`, `growth`, `multiapp`, `skills`, `doccreator`, `piceditor`.

### 6.3 Current Build Assets

| Asset | Bytes | MiB | Role |
|---|---:|---:|---|
| `index-CS6OqMkC.js` | 2,653,091 | 2.53 | App shell JS |
| `IdeWorkspace-nAtzi-NO.js` | 3,906,881 | 3.73 | Deferred IDE workspace |
| `ChatWorkspace-DYxQPHqN.js` | 962,362 | 0.92 | Deferred chat workspace |
| `index-CIzz4Q8R.js` | 406,905 | 0.39 | Deferred dependency chunk |
| `index-C0ssU7OU.js` | 6,860 | 0.01 | Deferred helper chunk |
| `ts.worker-Ct8xGfhc.js` | 6,034,986 | 5.76 | Monaco TypeScript worker |
| `css.worker-DvvB8wZy.js` | 1,030,946 | 0.98 | Monaco CSS worker |
| `html.worker-DQ8-lMZb.js` | 693,661 | 0.66 | Monaco HTML worker |
| `json.worker-CZ0dlvk8.js` | 383,595 | 0.37 | Monaco JSON worker |
| `editor.worker-CZyr7Ur9.js` | 252,315 | 0.24 | Monaco editor worker |
| `wardley-L42UT6IY-DyttIvvf.js` | 612,514 | 0.58 | Deferred visualization dependency |
| `mermaid.core-Fm7Uc3Nm.js` | 588,196 | 0.56 | Deferred Mermaid dependency |
| `index-D08msNG8.css` | 117,060 | 0.11 | App shell CSS |
| `IdeWorkspace-BJB_-Opf.css` | 233,174 | 0.22 | Deferred IDE workspace CSS |
| `ChatWorkspace-DoDCvkgK.css` | 79,584 | 0.08 | Deferred chat workspace CSS |

Phase 12 performance result:

| Metric | Before Phase 12 | Current asset output / last measured runtime result |
|---|---:|---:|
| Main JS bundle | 9.358 MiB | 2.53 MiB |
| Main CSS bundle | 0.914 MiB | 0.11 MiB |
| Total JS shipped | 23.539 MiB | 22.261 MiB |
| Total CSS shipped | 0.915 MiB | 0.964 MiB |
| App shell ready average | 2,864 ms | 2,459 ms |
| DOMContentLoaded | 1,602 ms | 320 ms |
| JS heap used | 21.12 MiB | 12.27 MiB |
| DOM nodes at shell load | 12,020 | 480 |

Total JS stayed similar because code was deferred, not removed. Current `npm run build` also reports expected Vite warnings for large deferred chunks and modules imported both statically and dynamically. Initial-load pressure is substantially lower than the pre-split baseline.

---

## 7. Monaco / IDE Contract

`src\components\IdeEditor.tsx` uses the local `monaco-editor` package through `@monaco-editor/react`.

The IDE configures local bundled Monaco workers:

- `editor.worker`
- `typescript/ts.worker`
- `json.worker`
- `css.worker`
- `html.worker`

`globalThis.MonacoEnvironment.getWorker` routes worker labels to the correct worker constructors:

- `json` -> JSON worker
- `css`, `scss`, `less` -> CSS worker
- `html`, `handlebars`, `razor` -> HTML worker
- `typescript`, `javascript` -> TypeScript worker
- fallback -> editor worker

Language services currently enabled:

- TypeScript diagnostics
- JavaScript diagnostics
- TypeScript compiler options for JSX, strict mode, ES2020, JSON modules, Node-style resolution, and `noEmit`
- Eager model sync for TS/JS
- JSON validation
- CSS/SCSS/LESS validation
- HTML formatting settings

Current implication: the production CSP does not require `unsafe-eval` and does not require `worker-src data:`.

---

### 7.1 IDE Orchestra Contract

Orchestra is a full-tooling IDE execution mode, not a parallel completion fan-out.

Required behavior:

1. The orchestrator is orchestration-only. It plans, assigns workers, monitors progress, synthesizes, performs the final audit, and commands repairs when the audit finds issues. It does not directly read files, write files, or run shell commands.
2. Worker models run as real governed agents with the same core tool capabilities as Manual Agent: workspace reads, search, outlines, diagnostics, governed writes, governed shell commands, notes, and session tools when allowed by the IDE permissions.
3. Worker agents may delegate to subagents recursively up to the configured depth limit. The intended release contract is a maximum depth of five nested agent levels unless the user explicitly lowers it.
4. The session pattern is: orchestrate in, execute with worker agents, audit out. The orchestrator's final answer is not complete until it has audited the workers' result and either accepted it or dispatched repair work.
5. All worker tool use must remain visible and auditable through IDE events. The user must see progress, command waits, write confirmations when enabled, failures, and the final audit result.
6. No paid/provider-spending swarm route may execute without explicit user-controlled model selection and visible cost/spend awareness.

Current implementation status as of 2026-06-16:

- `execute_conductor_session` now dispatches Conductor/Orchestra workers through the governed IDE `execute_agent_loop` path instead of staged worker `model_completion` calls.
- The orchestrator remains tool-free for planning, audit, repair dispatch, and synthesis.
- Worker and repair agents inherit the IDE permission flags for governed reads, writes, terminal commands, per-file confirmation, tool budgets, and visible `agent:*` progress events.
- Governed `run_command` execution emits periodic `agent:thinking` progress while a child process runs, reports non-zero shell exits as tool errors with stdout/stderr preserved, kills descendant processes on timeout/cancel, and lets Stop cancel command-approval waits.
- Recursive worker-to-subagent delegation is implemented as the governed `delegate_subagent` IDE tool. Delegated subagents inherit parent permissions, are capped by max depth, emit `agent:subagent_started` / `agent:subagent_completed`, and cannot elevate write or terminal access.
- A bounded audit-out repair pass is implemented: the orchestrator audits worker evidence, rejected results can dispatch governed repair agents, and final status is `completed` only when execution completed and the final audit accepted the result.
- The IDE Conductor path renders a live progress message while the backend runs and listens for worker, repair, audit, tool, and subagent events before replacing that progress message with the final audited report.
- Remaining release blocker: installed-build validation. Do not claim the full Orchestra contract is release-ready until the recursive delegation path, audit-out repair, hardened command progress/cancel behavior, and file-tree refresh pass on an installed EXE/MSI build with real logs and a configured free provider route or local model route.

---

## 8. Rust Backend

Current Rust backend state:

- 1,740 registered Tauri handlers.
- 962 distinct frontend literal invokes.
- 0 missing frontend-to-Rust handlers according to `node scripts\scan_ipc.cjs`.
- 287 Rust modules under `src-tauri/src/commands`.
- 360 Rust source files under `src-tauri/src`.
- Shared app state includes model execution, DB pools, memory pool, key storage, governance, and sidecar lifecycle support.

Core backend responsibilities:

- Model registry and provider routing.
- Streaming execution through Tauri events.
- Local model/Ollama integration.
- OpenAI/OpenAI-compatible, Anthropic, Google, OpenRouter, DeepSeek, and other provider paths through adapters.
- OpenRouter execution throttling: OpenRouter routes share a six-request backend semaphore so large swarms queue provider calls instead of launching an unbounded burst.
- Native Ollama streaming: normalized Ollama offerings use the Ollama-native gateway path and avoid OpenAI-compatible fallback URLs.
- Voice-reserved CPP handling: llama.cpp / BitNet-style models serving DugBee Spokesperson are not normal Chat candidates while occupying the voice lane.
- Governance and permission enforcement.
- Agent filesystem, shell, audit, and memory command boundaries.
- Sidecar process launch, liveness checks, and authenticated localhost clients.
- Database migrations and schema-backed features.

Operational rate-limit rule:

- A `429` from OpenRouter is a provider/upstream rate-limit response, not a local validation error.
- More AI can still cause that provider response by sending a very large OpenRouter burst, such as dozens of OpenRouter models in one swarm turn.
- Backend throttling reduces that burst pressure by limiting OpenRouter calls in flight and queueing the rest for a bounded window.
- Direct API providers and local models are not delayed by this OpenRouter-specific semaphore.

### 8.1 First-Run Bootstrap Contract

More AI must not launch into an empty AI experience on a clean machine. The first-run bootstrap path should run before the user reaches model-dependent surfaces and should produce one of three states: usable imported local AI, guided Starter Pack setup, or a user-chosen hosted/API path while local setup is skipped, canceled, or deferred.

Bootstrap order:

1. Create required app data directories and SQLite databases.
2. Load bundled runtime and model manifests before network refresh.
3. Detect hardware profile: CPU, RAM, GPU vendor, VRAM, available disk, OS, architecture, and supported acceleration.
4. Inventory runtimes before downloads: WebView2/browser prerequisites, embedded Python and wheels, DugBee voice assets, FFmpeg/media tools, Ollama, llama.cpp/BitNet, ComfyUI/image runner, and GPU-driver guidance.
5. Scan existing models before downloads: Ollama, llama.cpp/BitNet folders, Hugging Face caches, LM Studio servers/folders, ComfyUI checkpoints, and More AI managed model folders.
6. Normalize identity, classify capability, score hardware fit, and import only usable models into the correct registries/selectors.
7. Skip Starter Pack downloads only when at least one usable local model can satisfy the first-run chat path.
8. If no usable local AI path exists, show the approved Starter Pack notice and select one Ollama starter plus one CPU-safe llama.cpp/BitNet fallback from the hardware-fit score. Configured hosted/API keys may keep Chat usable, but they do not remove the need to offer the local Starter Pack path.
9. Keep DugBee voice setup independent from local chat model downloads so voice readiness is not blocked by large LLM downloads.
10. Show setup progress plus Skip and Cancel controls. If skipped or canceled, explain that a local model or API key is needed for the best AI experience.
11. Refresh selectors after every import, download, repair, or key-status change.

Selector invariant: primary model selectors should show runnable choices only. Unavailable, unsupported, duplicate, deprecated, or reserved service models belong in setup/diagnostic areas with a plain-language reason and repair path.

Local model inventory must separate discovered assets from runnable models. First-run inventory rows use these states: `ready_chat` for models already runnable through an owned or managed local runtime, `ready_gguf` for compatible GGUF files that need the More AI BitNet import action before selection, `ready_image`, `ready_audio`, and `ready_video` for workspace-specific assets waiting on the matching runner, `needs_runtime` when the runner cannot be proven from the file alone, `inventory_only` for generic weights that must not enter selectors yet, and `unsupported` for partial/corrupt/incomplete assets.

Phase 8 implementation status on 2026-06-14:

- The app shell renders a first-run progress strip before heavy first-run scans finish. It reports native bridge, WebView ready, first visible UI, database ready, runtime inventory, first-run AI check, and first interactive shell phases.
- The hardware/runtime inventory and first-run bootstrap commands are deferred until after first paint so slow clean machines show progress instead of a blank window.
- The Settings > Local LLM Starter Pack surface is now a first-run wizard with explicit choices: use existing local models, install the CPU-safe starter, install the full local Starter Pack, use hosted/API models, or skip for now.
- Large model downloads, hosted/API setup, and local GGUF imports require an explicit user action. Test-only Playwright fixtures may simulate responses, but compiled EXE/MSI builds must call the real Tauri commands and must not ship mock/fake model success paths.
- CPU-only and no-dedicated-GPU profiles prefer the instruction-tuned llama.cpp / BitNet starter first, with Ollama presented as optional/full local setup.
- The first-run Playwright profile suite covers no local models, existing Ollama, existing LM Studio GGUF, existing Hugging Face GGUF, no GPU, offline, skipped Starter Pack, and returning user startup.

### 8.1.1 User-Facing Setup Language

Visible setup, model, runtime, and provider failures must be written for ordinary users first. Normal UI surfaces should show one plain-language setup action, such as opening Model Setup, choosing an API model, repairing voice assets, or retrying a local runner check. They should not expose raw stack traces, Python package paths, ports, localhost URLs, traceback text, or provider internals by default.

Advanced details stay available for support and engineering, but advanced details must be hidden behind Diagnostics or Details and should include the original technical message only when the user asks for it or a diagnostic export is requested.

DugBee and COE should explain model/runtime choices in normal human language: what the feature can do now, what is missing, why a recommendation fits the user's hardware, and what button or setup path fixes it. A visible feature is acceptable only when it is usable now or clearly guided to one approved setup path.

### 8.1A Runtime Ownership Contract

For this release, Ollama is a More AI-managed external runtime, not a fully bundled More AI engine. More AI may install, start, stop, repair, scan, and import Ollama models so users do not have to open the Ollama desktop app or use a terminal, but installer/UI/docs must not claim the Ollama engine is bundled inside More AI.

The bundled More AI CPU-safe runtime path is llama.cpp / BitNet when `bitnet_engine\llama-server.exe` is present in the release resources or extracted managed runtime. This path is the preferred ownership model for CPU-only and low-resource fallback because More AI controls the packaged runtime and can run compatible GGUF/BitNet models without requiring LM Studio or Ollama to be open.

Runtime dependency reports must expose both health state and ownership state:

| Runtime | Ownership State | Required Wording |
|---|---|---|
| Ollama | Managed external | More AI manages install/start/repair/import; Ollama is not bundled in this release. |
| llama.cpp / BitNet | Bundled More AI runtime when present | More AI owns the CPU-safe local runtime path and can start it for compatible GGUF/BitNet models. |
| ComfyUI / image runner | Managed or guided external | Local image generation needs a verified runner; missing runners get setup guidance. |
| GPU acceleration | Inventory-only guidance | More AI detects hardware and gives fit guidance; vendor drivers remain user/vendor provided. |

Bundling Ollama in a later release requires a separate legal/license, update, install-size, and rollback task. It must not be mixed into this release by wording alone.

### 8.2 Runtime And Model Manifest Contract

Every release build should include bundled fallback manifests and support trusted online refresh. Manifests are product data, not decoration: readiness, downloads, selector visibility, offline export, and diagnostics should derive from them.

Runtime manifest required fields:

| Field | Requirement |
|---|---|
| Identity | Stable runtime ID, display name, runtime type, feature owner, and required/optional flag. |
| Packaging | Bundled, managed installer, guided installer, or user-provided discovery mode. |
| Versioning | Current version, expected version or accepted range, source URL, checksum or provenance, license notes, and last verified date. |
| Discovery | Install path, managed download path, process/port/health endpoint, and platform constraints. |
| Health | Status enum: `installed`, `missing`, `needs_approval`, `warming`, `repairable`, `unsupported`, or `unknown`. |
| Remediation | One guided setup, repair, update, or diagnostics action for every missing dependency tied to a visible feature. |

Model manifest required fields:

| Field | Requirement |
|---|---|
| Identity | Stable model ID, display name, provider/source, normalized family/name, and duplicate-collapse keys. |
| Runtime | Runtime target: Ollama, llama.cpp, BitNet, Hugging Face, LM Studio, ComfyUI, direct API, OpenRouter, or another approved runner. |
| Capability | Chat, reasoning, code, vision, image generation, embeddings, audio, music, video, voice, moderation, and input/output modality tags. |
| Footprint | Download size, installed size, RAM, VRAM, GPU, CPU, disk, OS, and acceleration guidance. |
| Selection | Hardware-fit rules, quality tier, best-for tags, surface registration targets, reserved/service-lane status, and fallback priority. |
| Provenance | Source URL, license notes, checksum or provider provenance, last verified date, deprecation status, and recommended replacement. |

Manifest freshness gates:

- Starter Pack and recommended rows should be verified within 30 days of release.
- Optional rows should be verified within 90 days of release unless explicitly marked deprecated, community, or unverified.
- Bundled offline manifests and refreshed online manifests must validate against the same schema.
- Deprecated models must not be silently recommended; they should name a replacement when one exists.

### 8.2.1 DugBee Model Intelligence Contract

DugBee is the user-facing model advisor. Users should be able to ask outcome-first questions such as "what is the best AI for my computer," "best agent for my system," or "best local LLM for coding" without knowing model names, quantization formats, runtime names, or tool-calling vocabulary.

Current 2026-06-24 implementation state:

- `dugbee_recommend_models_for_system` builds a direct DugBee answer from the enriched local catalog, latest hardware profile or live hardware detection, and configured online catalog rows.
- The answer includes local and online LLM options where available and ranks local models by capability evidence plus hardware fit.
- Recommendation categories currently include local chat, local agent/tools, local coding, local documents, local vision, local image, local audio/music, local video, and online chat/tools/code/documents/vision.
- `App.tsx` and `bee.rs` both fast-path model-recommendation language so DugBee can answer without an unnecessary model turn when the question is about the best model/agent/LLM/AI for the user's computer or system.
- The curated model manifest includes per-model registry metadata: creator, model family, release date, registry summary, training notes, runtime target, source URL, license notes, hardware guidance, deprecation state, IDE tool mode, tool-calling status, and `capability_matrix` evidence.
- Qwen2.5-Coder and DeepSeek-Coder-V2 are intentionally distinguished. Coding skill in chat is not treated as proof of native IDE tool calling. Qwen remains source-reported/unverified for native tools and should use guarded fallback until exact-route probes pass; DeepSeek is treated as code-chat plus guarded printed-tool fallback unless certification proves more.

Required next-state contract:

- The model registry must store facts, not guesses. Missing evidence is `unknown`, not "probably works."
- Local model entries must distinguish chat-only, code-chat, guarded printed-tool fallback, native tool calling, and certified native tool calling.
- IDE Agent Mode must not silently accept a selected model that cannot tool call. If a user combines Agent Mode with a chat-only or unverified-tool model, the UI must warn before execution, recommend the best tool-capable/certified alternative for the detected hardware, and offer Chat Coding mode as a safe fallback.
- Write-capable IDE Agent Mode should require either exact-route native-tool certification or an explicitly supported guarded-fallback route. Models with neither path should be blocked from write-capable Agent Mode until certified.
- DugBee speech/model normalization must eventually map common ASR variants to canonical model/provider names, including Qwen, Ollama, Claude, DeepSeek, Llama, Mistral, Gemini, OpenRouter, Hugging Face, and LM Studio.
- One-click model installation must be explicit-approval only: verify runtime, verify source, download/import, validate, register, run certification, save results, and update future recommendations.
- Beginner mode should describe purpose, privacy/cost, local/online status, download size, expected performance, and one clear next action; advanced details should expose runtime, quantization, context, source, license, checksums, and certification evidence.

The active task list for this contract is `01 06232026 DugBee Task.md`.

### 8.3 Clean-Machine Acceptance Gates

Release candidates should be judged against these measurable first-run gates:

| Gate | Pass Condition |
|---|---|
| Clean install | A normal Windows user can install and launch More AI with no terminal commands, no PATH edits, and no manual dependency hunting. |
| Database bootstrap | Required databases and migrations are created automatically before model-dependent surfaces need them; DB Health reports main, keys, score, operational memory, provenance, and agent memory stores without active recovery on clean profiles. |
| Runtime inventory | Diagnostics can say exactly which required runtimes are installed, missing, warming, unsupported, or need approval, and what action fixes each missing item. |
| Existing model import | Seeded Ollama, llama.cpp/BitNet, Hugging Face, LM Studio, ComfyUI, and More AI model folders are scanned before downloads and imported without duplicates. |
| Model Setup Center | Settings exposes one intent-first Model Setup Center for chat, code, image, music, video, voice, document, IDE, and swarm. It is fed by the curated model manifest, runtime dependency manifest, hardware scoring, local inventory, configured provider-key status, and network availability. Source/vendor/size/license details stay behind Advanced details so normal users can choose by intended use first. |
| No-model first run | A machine with no usable local models gets the Starter Pack notice, hardware-fit starter choices, progress, Skip, and Cancel instead of an empty model selector. |
| Hardware honesty | Oversized local model choices show a reasoned warning based on RAM/VRAM/disk/GPU fit while still allowing user override when the runtime can attempt it. |
| Voice readiness | DugBee polished voice is ready within the configured grace window or fallback is clearly labeled with the actual engine in diagnostics. |
| Selector hygiene | Chat, DugBee, IDE, Picture Editor, and setup selectors expose only models that are runnable for that surface now, while reserved service models stay out of normal Chat. |
| Offline export | A generated offline installer carries selected runtimes, selected models, migrations, voice assets, media tools, manifests, sizes, and licenses, then works without internet for supported local features. |

---

## 9. Data Model

### 9.1 Databases

| Database | Purpose |
|---|---|
| `more_ai.db` | Main app data: sessions, models, skills, governance, API catalog, migrations, project state |
| `keys.db` | Isolated API key references, encrypted/vault markers, and machine-unique encryption material |
| `model_scores.db` | Model run metrics, quality scores, rolling summaries |
| `operational_memory.db` | DugBee, COE, and operational memory tables |
| `provenance.db` | Code authorship, line diffs, hash chain records |
| `agent_memory.db` | IDE agent working memory, session summaries, peer notes, and long-term lessons |

All persistent SQLite stores use the shared open/write-probe path in `src-tauri/src/db.rs`. Primary databases use WAL mode for concurrency; stable `*.live-recovery.db` files use DELETE journal mode to reduce WAL/SHM exposure when security software blocks sidecars. DB Health is exposed in Settings and through `get_database_health_report`; diagnostics are redacted and do not read API key rows or encrypted key material. DugBee answers database/startup-health questions locally from the same health report instead of calling a model. Bee TTS storage is diagnosed separately through Bee `/health` and `/diagnostics` fields so voice cache/file-write problems are not mistaken for SQLite failures.

### 9.2 Migrations

Current migration count: 288.

Latest migrations:

| Migration | Purpose |
|---|---|
| `0300_doc_profiles.sql` | Doc Creator profile table |
| `0301_doc_schematics.sql` | Doc Creator documents, versions, schematic sessions |
| `0302_doc_profile_enhancements.sql` | Extended doc profile fields |
| `0303_p2p_merge_sessions.sql` | P2P merge session state |
| `0304_codex_api_normalize_catalog.sql` | Normalized Codex/OpenAI catalog support |
| `0305_backfill_normalized_catalog.sql` | Backfill normalized catalog rows |
| `0306_agent_policy_require_approval_default.sql` | Approval-required default for agent command policy |
| `0307_pricing_provenance.sql` | Pricing refresh/source provenance for model catalog honesty |
| `0308_external_app_api_contract.sql` | External app API contract and integration metadata |
| `0309_conductor_events_expand_types.sql` | Conductor event type expansion |
| `0310_conductor_events_audit_repair_types.sql` | Follow-up conductor event repair types without editing 0309 |
| `0311_repair_model_selection_view_v2.sql` | Compatibility view repair for upgraded profiles after 0310 |

Migration invariant: applied migrations are immutable. Add a new numbered migration instead of editing an old one. `npm run test:migrations` blocks duplicate migration versions, keeps documented historical gaps legal, and verifies the startup diagnostic explains modified-applied-migration failures.

---

## 10. Security Model

### 10.1 Renderer Boundary

Current production CSP in `src-tauri\tauri.conf.json`:

```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
font-src https://fonts.gstatic.com;
img-src 'self' data: asset: http://asset.localhost https://asset.localhost;
media-src 'self' blob: asset: http://asset.localhost https://asset.localhost;
connect-src 'self' http://127.0.0.1:* asset: http://asset.localhost https://asset.localhost;
frame-src 'self' blob: data: asset: http://asset.localhost https://asset.localhost;
worker-src 'self' blob:;
object-src 'none';
base-uri 'none';
frame-ancestors 'none'
```

Important current facts:

- Production `script-src` is `self`.
- `unsafe-eval` is not allowed.
- `worker-src data:` is not allowed.
- `worker-src 'self' blob:` supports bundled Monaco workers.
- `frame-src` allows app-owned, blob, data, and asset frames needed by embedded local surfaces.
- Devtools are `false` in `tauri.conf.json`.

### 10.2 Asset Protocol Scope

Current asset protocol scope:

- `$APPDATA/more-ai-by-trier-os/**`
- `$APPDATA/More AI by Trier OS/**`
- `$APPDATA/com.trieross.more-ai/**`
- `$HOME/.more_ai/**`
- `$HOME/.cache/more_ai/**`
- `$AUDIO/**`
- `$VIDEO/**`
- `$PICTURE/**`

### 10.3 Filesystem Capability

Current Tauri filesystem capability scope:

- `$HOME/.more_ai/**`
- `$HOME/.cache/more_ai/**`
- `$APPDATA/more-ai-by-trier-os/**`
- `$APPDATA/More AI by Trier OS/**`
- `$APPDATA/com.trieross.more-ai/**`
- `$DOWNLOAD/**`
- `$DOCUMENT/**`
- `$DESKTOP/**`
- `$VIDEO/**`
- `$PICTURE/**`

The former root-drive globs and blanket `$HOME/**` access are no longer current.

### 10.4 Key and Agent Boundaries

Current security constraints:

- API keys are resolved in Rust and not returned to React.
- Key material uses machine-unique AES-256-GCM/key-store paths.
- Key byte buffers are zeroized where applicable.
- Sensitive agent writes are blocked by denylist patterns covering credentials, package manifests, CI, capabilities, and app config.
- Agent command policy now has an approval-required default through migration 0306.
- Agentic decisions continue to flow through audit/provenance mechanisms.

---

## 11. Python Sidecars

Current root Python sidecar/agent files: 18 files, 9,375 lines.

| Server | Port | Primary Surface | Token Auth | Current Status |
|---|---:|---|---|---|
| `musicgen_server.py` | 7861 | Music Studio | Yes | Active |
| `video_server.py` | 7862 | Video/internal generation | Yes | Active |
| `voice_server.py` | 7864 | Voice Studio | Yes | Active |
| `voice_changer_server.py` | 7865 | Voice Studio | Yes | Active |
| `sfx_server.py` | 7866 | SFX/internal generation | Yes | Active |
| `translation_server.py` | 7868 | Translation | Yes | Active |
| `browser_server.py` | 7870 | AI WebView | Yes | Active |
| `image_server.py` | 7871 | Picture Editor | Yes | Active |
| `doc_extractor_server.py` | 7872 | Doc Extractor | Yes | Active |
| `dmarc_server.py` | 7873 | Email Reputation | Yes | Active |
| `embedding_server.py` | 7877 | IDE semantic search | Yes | Active |
| `bee_server.py` | dynamic | DugBee / Voice / COE | Yes | Active |

Sidecar invariant: active sidecars must bind locally by default and authenticate calls with the per-session `x-more-ai-token` header when launched through the app.

---

## 12. Agent / Audit Continuity

The IDE agent audit path has been hardened for long-running audits:

- `CHECKPOINT_EVERY_TURNS` is 5.
- `AUDIT_FILE_READ_CHECKPOINT` is 20.
- Long audits save progress every 20 distinct file reads through `agent_note` checkpointing.
- The previous hidden hard stop that could interrupt full audits has been removed.
- `scripts\test_ide_agent_audit_contract.cjs` covers this behavior.

Operational expectation: agents should be able to perform large audits with explicit checkpoints and resume-friendly notes instead of failing silently halfway through a repository.

---

## 13. DugBee / COE / Voice Surface

Current voice-facing architecture has three separate concerns:

- DugBee is the user-facing assistant/persona surface.
- Model selection controls which LLM produces text.
- TTS/voice selection controls how the response is spoken.

Important product requirement from current work:

- The model should answer the user's question directly instead of objecting that it is "not DugBee" when it is selected as the backing model.
- Wake words or persona labels should not be passed as confusing user intent when a different model is selected for TTS or chat.
- Voice response latency should aim for a short first-audio delay, with streaming/pipelined TTS preferred over waiting for a full long response.
- Bee TTS startup can take close to a minute on some machines. A temporary `/speak returned null` warning during warm-up should be treated as a readiness state, not as proof that the polished voice is unavailable.
- Fallback Web Speech should be presented as temporary fallback/warming behavior unless the Bee TTS server actually fails readiness after the configured grace window.
- Fallback is not startup success. Installed startup evidence must distinguish DB ready, frontend shell ready, DugBee mounted, Talk To mounted, and Bee TTS `ready`; Web Speech fallback is allowed as a visible degraded state but must not satisfy release readiness.
- Bee TTS executable code is read from bundled Tauri resources in release or the source checkout in dev/no-bundle. Writable Bee voice assets live under `%USERPROFILE%\.more_ai\bee`, while logs live under the app-data `logs` folder.
- DugBee and COE weather questions route through the shared live-context commands. The old direct Bee alert path must not call `dugbee_skills::get_weather_alerts` directly.
- Saved location is the default context for weather and radar. Manual location phrases override saved location. If neither is available, DugBee should open a generic weather radar map instead of blocking the user.
- Weather alerts preserve NWS taxonomy for watches, warnings, advisories, outlooks, floods, severe thunderstorms, tornadoes, and winter storms.
- Background weather alert checks start after the shell has had time to settle and use an in-flight guard so weather polling cannot block startup readiness.
- Weather alert popups render in the native top layer and include a direct NWS details action.
- Conversation/voice control state should remain user-controlled; the app should not silently turn off microphone or conversation mode after a single command.
- CPP/BitNet-style voice runtime models can be selected by Talk To/Spokesperson, but should be excluded from normal Chat choices while reserved for the voice lane.

Known related areas:

- `bee_server.py`
- Bee/DugBee frontend strip and model routing
- COE context packet and prompt injection
- Voice server and voice changer server

### 13.1 Final-Push DugBee / IDE Contract

2026-06-21 final-push changes tighten the production behavior around voice continuation and IDE autonomy:

- DugBee wake matching now uses a shared frontend helper for app navigation and the Bee strip. It normalizes common ASR variants including Dug Bee, Doug Bee, Dugg Bee, Duff Bee, Duffy Bee, Dug Be, Dugby, Dub Bee, Duck Bee, More AI, and COE.
- `ok` / `okay` is continuation-only. It can answer a pending DugBee prompt, but it must not globally wake DugBee or act as a generic leading filler from idle.
- Any two-word phrase ending in `bee` can be considered a DugBee candidate only at the start of a command and only when the first word is a known/close ASR variant. The special `bug bee` case requires clear command context. This is intentionally conservative to avoid false wakes.
- DugBee stores a short pending-answer latch for provider handoff prompts, including the last prompt, pending action type, expected answer type, and expiration. While the latch is active, replies such as `yes`, `go ahead`, `continue`, or `yes use ChatGPT` are routed to the pending handoff instead of becoming unrelated prompts. The voice chat log records both the pending question and the accepted short answer.
- One-shot API escalation remains cost-conscious: DugBee asks for an available provider, routes through the backend handoff resolver, answers the pending question once, then returns to the local DugBee/TTS state.
- Chat/swarm response readback remains opt-in. DugBee should not speak every model card by default; explicit requests such as `DugBee, read response 1` continue to use the readback bridge.
- IDE Autopilot is an explicit session posture over the existing governed agent loop. Turning it on enables Manual Agent mode, file writes, terminal commands, automatic command approvals, no per-file write confirmation, and a minimum 500-tool-call budget for the session.
- Autopilot does not remove the hard-stop or backend workspace boundary model. File writes and commands still flow through `execute_agent_loop` and existing Rust permission checks.
- When Autopilot is active, the agent system prompt instructs the agent to continue until complete, verified, or genuinely blocked, and to use bundled/workspace Playwright verification for UI tasks when terminal access is available.
- Autopilot records a redacted machine-readable run trace for each session and stores workspace traces under `.more-ai/agent-traces/` when a workspace is open.
- Local IDE model selection is lazy. Ollama models are warmed through the Ollama prewarm path; BitNet/llama.cpp models start the managed local brain only after selection or agent execution, not at general app startup.
- When no file is active in the IDE, the center editor area becomes an Agent Console with recent agent messages, status chips, an Autopilot button, and a large prompt composer. Opening a file still preserves the editor-first experience.
- The IDE model band can collapse to a slim summary row with a caret so the editor and agent canvas can reclaim vertical space while still showing selected model context.
- IDE drag/drop imports files into the active workspace root or the Explorer folder under the cursor. Dropped files are written through workspace-bounded Rust commands, capped at 50 MB, denylist-aware, and non-overwriting; duplicate names receive a copy-style suffix.
- Monaco exposes an explicit app-styled right-click Paste command that inserts clipboard text at the current selection/cursor while preserving normal keyboard paste/save behavior.

2026-06-24 DugBee/model-intelligence update:

- DugBee can answer hardware-aware model recommendation questions from the registry path without making a normal model call.
- The Local LLM setup surface now presents per-model capability evidence and Advanced details for creator, family, release date, training notes, runtime, source, and IDE tool mode.
- The immediate IDE follow-up is to make Agent Mode warn when a selected model is chat-only or tool-call unverified, then recommend the best tool-capable route or let the user continue in Chat Coding mode.

### 13.2 Swarm / Model Claim Grounding Contract

On 2026-06-21, the exported Chat Swarm transcript was audited against the current app surface, Manual language, `App.tsx` routing, `uiMap.ts`, key workspaces, runtime notes, and release-gate docs. The broad product description given by the swarm is mostly grounded: the app does expose Chat swarms, Swarm Mode, Orchestra, IDE, Skill Builder, Playbooks, Folder Watchers, Scheduler, AI WebView, Knowledge Base, Model Registry/Catalog, OpenRouter/API routes, local Ollama/llama.cpp/BitNet routes, DugBee/COE, Manual, Debug Context, Work Ledger/Savings, and creative/document workspaces.

The risk is not that every broad feature reference is false. The risk is that model participants can convert a visible surface, Manual chapter, command module, or test harness into an overconfident claim of fully ready runtime behavior. Model-facing prompts, Manual Agent answers, onboarding text, and release notes must therefore follow this grounding rule:

- A visible workspace may be described as present when it is mounted in `App.tsx` or documented in the current Manual.
- A runtime-dependent capability may be described as available only when its runtime, provider key, model, or sidecar is installed/configured and the relevant health check is green.
- A test-harness capability may be described as verified only for the named harness; it must not be promoted to installed-build or enterprise readiness without clean-machine evidence.
- A blocked or removed feature must not be resurrected by model narration. 3D Studio, Avatar Studio, and Game Asset Studio remain removed from the app UI even though legacy files or vendor assets may still exist in the repository.
- Cost, savings, pricing, model quality, and catalog facts must be labeled as estimates or provenance-backed metadata unless backed by the Work Ledger, pricing provenance, or provider catalog data visible in the current build.
- "Enterprise ready," "production ready," "fully governed," "offline," "local-only," and "no cloud" are release claims, not style words. They require the specific release gates and runtime caveats listed in this spec.

Grounded examples from the 2026-06-21 audit:

| Claim Area | Current Evidence | Required Qualification |
|---|---|---|
| Local-first Tauri/React/Rust app | `src\App.tsx`, Tauri config, Rust command registry, current docs | Local-first does not mean no network; API, OpenRouter, P2P relay, web, and model downloads are explicit opt-in paths. |
| Multi-model Chat and Swarm | Chat workspace, Swarm Mode workspace, swarm builder/dispatch commands | Swarm output is model-generated and may disagree; it is not a proof system without verifier/audit gates. |
| COE/DugBee screen-aware layer | COE command bar, Talk To selector, `uiMap.ts`, Manual COE chapter | Screen awareness is based on app surface/context packets and permission mode; it is not unrestricted OS automation. |
| Knowledge Base / Local RAG | `KnowledgeWorkspace.tsx`, `rag_chat`, local document indexing/search UI | Retrieval/indexing is local, but answer generation can use the selected model route; if that route is an API model, context may leave the machine by user configuration. |
| YAML Smart Contracts / Playbooks | `PlaybooksWorkspace.tsx`, playbook parser/compiler commands, `uiMap.ts` | Playbooks can be edited, compiled, analyzed, and optimized; execution readiness depends on the compiled steps and approval/runtime setup. |
| Scheduler confidence circuit breaker | Scheduler UI and backend scheduler policy code | Circuit behavior is a scheduler feature, not a global guarantee for every model answer. |
| Debug Context | Chat/IDE Debug Context button and console capture contract | Debug context is explicitly attached by the user; it is not silently injected. |
| Savings / Work Ledger | `SavingsMeter`, `WorkLedgerPanel`, pricing provenance migration | Savings are estimates versus a configured baseline and must be presented as estimates/proof ledger, not guaranteed cash savings. |
| Voice / TTS / voice cloning | Voice workspace, Bee TTS sidecar, voice server/changer server | Voice quality, cloning, STT/TTS, and barge-in are runtime/hardware dependent and must expose fallback state. |

Known overclaim patterns from the transcript audit:

- Treating Manual or `uiMap.ts` feature descriptions as proof of clean-machine readiness.
- Saying "all retrieval is local" without noting that the selected answer model may be an API route.
- Referring to aspirational or recommended capabilities such as voice biometrics, cloud STT fallback, or human-in-the-loop escalation as if they already ship.
- Presenting removed 3D/Game/Avatar studios as current product surfaces.
- Describing "production-grade guardrails" without naming the specific approval gate, audit chain, permission mode, or no-money/installed-build gate that has actually passed.

This claim-grounding contract should be included in future Manual Agent, Swarm, COE, and release-summary prompts so model participants can praise the platform without overstating runtime truth.

---

## 14. P2P / Networking

Current P2P and networking architecture includes:

- P2P collaboration workspace.
- Merge session persistence through migration 0303.
- Bridge node concepts and peer routes.
- LAN SDP handling and WAN/NAT behavior documented in repair-task work.

Security expectations:

- Local peers must not silently bypass governance.
- Peer actions must remain auditable.
- WAN/NAT traversal behavior must be explicit, not magic background exposure.
- Port binding should be local by default unless user intent is explicit.

---

## 15. Testing and Verification

Current Playwright specs:

- `codex-remediation.spec.ts`
- `coe-awareness.spec.ts`
- `coe-phase15.spec.ts`
- `doccreator.spec.ts`
- `email-reputation.spec.ts`
- `first-run-onboarding.spec.ts`
- `features.spec.ts`
- `governance-pack.spec.ts`
- `pentest.spec.ts`
- `piceditor.spec.ts`
- `regression.spec.ts`
- `smoke.spec.ts`
- `traversal.spec.ts`

Current verification commands:

```powershell
npm run typecheck
npm run lint
npm run build
npm run e2e:smoke
npm run e2e:first-run-onboarding
npm run e2e
npm run test:release-packaging
npm run test:phase10-regression
npm run audit:manual
npm run audit:i18n
npm run audit:jsx-i18n
node scripts\scan_ipc.cjs
node scripts\test_frontend_lazy_tabs_contract.cjs
node scripts\test_monaco_editor_contract.cjs
node scripts\test_ide_agent_audit_contract.cjs
node scripts\test_renderer_boundary_contract.cjs
node scripts\measure_frontend_performance.cjs
```

Current verification checks performed through 2026-06-18:

- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: passed; Vite reported non-fatal large-chunk and static/dynamic import warnings.
- `npm run e2e`: passed full Playwright traversal; 230 passed and 6 skipped.
- `node scripts\scan_ipc.cjs`: 1,740 registered Rust handlers, 962 frontend literal invokes, 0 missing handlers.
- Current `dist/assets` inspected after a fresh production frontend build: 255 asset files, 22.261 MiB JS, 0.964 MiB CSS.
- Current migrations inspected: 288 SQL migrations, latest `0311_repair_model_selection_view_v2.sql`.
- Current CSP and Tauri capability files inspected directly.
- Current Monaco worker/language-service wiring inspected directly.
- `cargo check`: passed from `src-tauri`; full Rust unit/integration suites remain separate from this pre-installer gate.

Previously completed frontend-splitting gate:

- `npm run typecheck`
- `npm run lint`
- `npm run build`
- `npm run e2e:smoke`
- `node scripts\measure_frontend_performance.cjs`
- `node scripts\test_frontend_lazy_tabs_contract.cjs`
- `git diff --check`

Phase 8 first-run onboarding verification performed on 2026-06-14:

- `npm run e2e:first-run-onboarding`: passed; 8 first-run profiles covered visible startup progress, no local model, existing Ollama, existing LM Studio GGUF, existing Hugging Face GGUF, no GPU, offline, skipped Starter Pack, and returning-user shell readiness.
- `npm run test:first-run-onboarding`: passed.
- `npm run test:clean-machine-acceptance`: passed.
- `npm run test:model-management`: passed.
- `npm run typecheck`: passed.

Phase 9 installer packaging verification performed on 2026-06-14:

- `npm run test:release-packaging`: passed.
- `npm run typecheck`: passed.
- `cargo check`: passed from `src-tauri`.
- Release packaging now emits `release-resources-manifest.json` and `release-artifacts.json` under `src-tauri\target\release\bundle`.
- `release-artifacts.json` records NSIS EXE as the recommended installer and keeps MSI blocked as an equal installer until external-machine Wix/MSI visual and launch-from-finish validation pass.
- The packaging contract scans production `src` and `src-tauri\src` code so E2E-only globals and the mock Tauri bridge cannot leak into compiled EXE/MSI paths.

Phase 10 regression wall performed on 2026-06-14:

- `npm run test:phase10-regression`: passed.
- The wall runs no-money model selection, model management, local inventory, Model Setup Center, release packaging, first-run onboarding, clean-machine acceptance, manual audit, i18n audit, JSX literal audit, model-selection Playwright, and first-run onboarding Playwright coverage.
- `npm run e2e:model-selection`: passed with 4 tests.
- `npm run e2e:first-run-onboarding`: passed with 8 first-run profiles.
- Manual audit remained strict green across 71 visible chapters and all 11 manual body files.
- i18n strict audit remained key-complete across all 11 language files.
- JSX literal audit remains advisory with 1939 potential unwrapped literals; this is not a release claim that every legacy UI literal has been translated.

Phase 11 documentation and manual truth verification performed on 2026-06-14:

- `node scripts\refresh_manual_currentness.cjs`: regenerated all 11 `manual_body_*.json` files with 71 visible sections each.
- `npm run audit:manual`: passed; 71 visible chapters, 71 English body keys, all 11 manual body files complete, same-as-English manual bodies 0, English headers in non-English manual bodies 0, stale-pattern hits 0.
- `npm run audit:i18n`: passed strict key coverage; every supported language file has 3,562 keys with 0 missing and 0 extra keys.
- `npm run audit:jsx-i18n`: completed as advisory with 1,939 potential unwrapped JSX literals; this remains legacy UI translation-quality work.
- `npm run test:setup-language`: passed.
- English and Chinese manual body spot checks confirmed current first-run/model setup wording, Ollama managed-external wording, BitNet/llama.cpp CPU-safe wording, and the compiled-build no-mock rule.

Phase 12 pre-installer verification performed on 2026-06-14:

- `npm run typecheck`: passed.
- `npm run lint`: passed after fixing an unused catch parameter in `src\components\GgufBrowserPanel.tsx`.
- `npm run test:release-packaging`: passed.
- `npm run test:phase10-regression`: passed after serializing the model-selection E2E matrix and keeping generic Playwright traversal in returning-user mode unless a first-run profile is explicitly requested.
- `npm run e2e:smoke`: passed with 4 tests.
- `npm run e2e`: passed with 230 passed and 6 skipped.
- `cargo check`: passed from `src-tauri`.
- `npm run build`: passed. Accepted warnings are limited to known chunking/performance warnings: mixed static/dynamic imports for manual/Tauri modules and large deferred chunks for Monaco, IDE, Chat, Mermaid, Wardley, and the app shell.
- No automated verification step executed live paid provider calls; money-sensitive model routes remained behind no-money test bridges, dry-run contracts, or local-only inventory scans.

Phase 13 IDE / Orchestra release-blocker verification performed on 2026-06-16:

- `cargo check`: passed from `src-tauri`.
- `npm run typecheck`: passed.
- `node scripts\test_ide_release_blockers_contract.cjs`: passed.
- `npm run e2e:ide-release-blockers`: passed with 4 tests.
- `npm run e2e:smoke`: passed with 4 tests after serializing the smoke spec to avoid cold Vite lazy-chunk contention.
- `npm run e2e:model-selection`: passed with 4 tests.
- `npm run build`: passed. Accepted warnings remain limited to known chunking/performance warnings.
- After the 144E command hardening, `cargo check` and `node scripts\test_ide_release_blockers_contract.cjs` passed again. `cargo test governed_command --lib` compiled but the local Windows test binary failed to launch with `STATUS_ENTRYPOINT_NOT_FOUND`, so executable governed-command unit runtime is not counted as green in this environment.
- The focused no-money IDE suite verifies Conductor selectable-worker assignment, governed permission flags, audit verdict surfacing, command approval visibility, Auto-Approve command behavior, and file-tree refresh after agent writes.
- Remaining release verification must happen on an installed build with real logs and either a configured free provider route or a local model route.

DB stabilization verification performed on 2026-06-18:

- `npm run test:db-health`: passed; covers shared SQLite opening, write probes, stable live-recovery names, redacted DB diagnostics, Settings DB Health UI, cleanup preview, key-store degraded state, side-DB non-panic access, DugBee local DB/startup-health answers, and a live Python/sqlite3 filesystem-pressure fixture for WAL, locked/busy, and readonly behavior.
- `npm run test:migrations`: passed; covers 288 migrations, duplicate-version blocking, documented gap tolerance, and modified-applied-migration startup guidance.
- `npm run test:bee-voice`: passed; covers DugBee voice/TTS contracts and Bee TTS storage diagnostics separate from SQLite DB health.
- `npm run test:release-packaging`: passed; release packaging remains guarded against test-only mock paths and includes DB/migration release gates.
- `npm run test:clean-machine-acceptance`: passed; clean-machine runbook expectations include DB Health and migration evidence.
- `npm run test:dugbee-nav`: passed.
- `npm run typecheck`: passed.
- `cargo check`: passed from `src-tauri` after a Rust target cleanup/rebuild.
- `cargo test db_health --lib` compiled before and after target cleanup, but the local Windows test binary failed to launch with `STATUS_ENTRYPOINT_NOT_FOUND`, so Rust unit-test runtime is not counted as green in this environment.
- Installed EXE clean-profile launch and upgrade-profile launch remain real-machine gates before another release claim.

---

## 16. Build and Development

Development:

```powershell
npm install
npm run tauri dev
```

Frontend build:

```powershell
npm run build
```

Type checking:

```powershell
npm run typecheck
```

Lint:

```powershell
npm run lint
```

Smoke E2E:

```powershell
npm run e2e:smoke
```

Windows release build:

```powershell
.\scripts\build-release.ps1
```

Release note: the last archived installer sizes remain from v1.0.8 and were not regenerated during this documentation refresh.

Compiled-build integrity rule: release EXE/MSI builds must call real Tauri commands, real runtime manifests, and real setup/import/download flows. Mock model success paths are allowed only in test-only locations such as `e2e\` and contract scripts.

---

## 17. Current Dependency Snapshot

Manifest counts:

| Group | Count |
|---|---:|
| Production dependencies | 23 |
| Dev dependencies | 12 |

Installed package versions:

| Package | Installed Version |
|---|---|
| `react` | 19.2.5 |
| `react-dom` | 19.2.5 |
| `vite` | 7.3.2 |
| `@vitejs/plugin-react` | 4.7.0 |
| `typescript` | 5.8.3 |
| `@tauri-apps/api` | 2.11.0 |
| `@tauri-apps/cli` | 2.10.1 |
| `@tauri-apps/plugin-dialog` | 2.7.0 |
| `@tauri-apps/plugin-fs` | 2.5.1 |
| `@tauri-apps/plugin-opener` | 2.5.3 |
| `monaco-editor` | 0.53.0 |
| `@monaco-editor/react` | 4.7.0 |
| `@react-three/fiber` | 9.6.1 |
| `@react-three/drei` | 10.7.7 |
| `three` | 0.184.0 |
| `recharts` | 3.8.1 |
| `lucide-react` | 1.14.0 |
| `react-markdown` | 10.1.0 |
| `react-syntax-highlighter` | 16.1.1 |
| `mermaid` | 11.15.0 |
| `docx` | 9.6.1 |
| `@playwright/test` | 1.59.1 |

---

## 18. Current Hotspots for Future Audits

Future audits should pay special attention to:

- Model dropdown routing and fallback correctness.
- DugBee persona/model/TTS separation.
- DugBee model-intelligence routing, including local/online recommendation honesty, capability evidence, and model-name speech normalization.
- IDE Agent Mode model/tool mismatch warnings, especially chat-code models that cannot reliably use tools.
- Local Ollama and llama.cpp availability guards.
- Sidecar startup and stale-port recovery.
- P2P WAN/NAT behavior and user consent boundaries.
- Agent audit checkpoint persistence.
- Installed-build IDE reliability: Conductor/Orchestra full-tool worker assignment, audit-out, and source-build command hardening are locally verified in the no-money/static harness as of 2026-06-16, but recursive subagent delegation, real installed-build provider/tool execution, multi-agent run_command progress/cancel behavior, and live file-tree refresh must still be validated on an installed EXE/MSI build.
- Large deferred chunks and Monaco worker regressions.
- Any reintroduction of blanket filesystem or CSP permissions.

---

*More AI by Trier OS v1.0.8 - Engineering Specification - Updated 2026-06-24*
*Copyright 2026 Doug Trier / Trier OS. All Rights Reserved.*
