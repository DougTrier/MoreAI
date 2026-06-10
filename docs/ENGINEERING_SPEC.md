# Engineering Specification - More AI by Trier OS

**Version:** 1.0.8  
**Date:** 2026-06-10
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
| UI/visualization | Recharts, Three.js, React Three Fiber, Mermaid |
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
  -> retained legacy/non-primary sidecars for 3D/game/avatar paths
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
| SQLite migration files | 285 |
| Latest migration | `0308_external_app_api_contract.sql` |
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
    migrations/                     285 SQL migrations, latest 0308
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
| `index-CXb633EZ.js` | 2,529,900 | 2.41 | App shell JS |
| `IdeWorkspace-jRmE0S_q.js` | 3,913,929 | 3.73 | Deferred IDE workspace |
| `ChatWorkspace-ctNYrWAL.js` | 961,004 | 0.92 | Deferred chat workspace |
| `ts.worker-Ct8xGfhc.js` | 6,034,986 | 5.76 | Monaco TypeScript worker |
| `css.worker-DvvB8wZy.js` | 1,030,946 | 0.98 | Monaco CSS worker |
| `html.worker-DQ8-lMZb.js` | 693,661 | 0.66 | Monaco HTML worker |
| `json.worker-CZ0dlvk8.js` | 383,595 | 0.37 | Monaco JSON worker |
| `editor.worker-CZyr7Ur9.js` | 252,315 | 0.24 | Monaco editor worker |
| `wardley-L42UT6IY-C_UIqO6y.js` | 612,514 | 0.58 | Deferred visualization dependency |
| `mermaid.core-BHMDRqOH.js` | 588,196 | 0.56 | Deferred Mermaid dependency |
| `index-BFJo00wo.css` | 111,205 | 0.11 | App shell CSS |
| `IdeWorkspace-Clk-RhI2.css` | 232,498 | 0.22 | Deferred IDE workspace CSS |
| `ChatWorkspace-BnbI9Mbd.css` | 79,452 | 0.08 | Deferred chat workspace CSS |

Phase 12 performance result:

| Metric | Before Phase 12 | Current asset output / last measured runtime result |
|---|---:|---:|
| Main JS bundle | 9.358 MiB | 2.41 MiB |
| Main CSS bundle | 0.914 MiB | 0.11 MiB |
| Total JS shipped | 23.539 MiB | 22.974 MiB |
| Total CSS shipped | 0.915 MiB | 0.946 MiB |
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

### 8.1.1 User-Facing Setup Language

Visible setup, model, runtime, and provider failures must be written for ordinary users first. Normal UI surfaces should show one plain-language setup action, such as opening Model Setup, choosing an API model, repairing voice assets, or retrying a local runner check. They should not expose raw stack traces, Python package paths, ports, localhost URLs, traceback text, or provider internals by default.

Advanced details stay available for support and engineering, but advanced details must be hidden behind Diagnostics or Details and should include the original technical message only when the user asks for it or a diagnostic export is requested.

DugBee and COE should explain model/runtime choices in normal human language: what the feature can do now, what is missing, why a recommendation fits the user's hardware, and what button or setup path fixes it. A visible feature is acceptable only when it is usable now or clearly guided to one approved setup path.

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

### 8.3 Clean-Machine Acceptance Gates

Release candidates should be judged against these measurable first-run gates:

| Gate | Pass Condition |
|---|---|
| Clean install | A normal Windows user can install and launch More AI with no terminal commands, no PATH edits, and no manual dependency hunting. |
| Database bootstrap | Required databases and migrations are created automatically before model-dependent surfaces need them. |
| Runtime inventory | Diagnostics can say exactly which required runtimes are installed, missing, warming, unsupported, or need approval, and what action fixes each missing item. |
| Existing model import | Seeded Ollama, llama.cpp/BitNet, Hugging Face, LM Studio, ComfyUI, and More AI model folders are scanned before downloads and imported without duplicates. |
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
| `keys.db` | API keys and machine-unique encryption material |
| `model_scores.db` | Model run metrics, quality scores, rolling summaries |
| `provenance.db` | Code authorship, line diffs, hash chain records |
| `memory.db` | Reasoning memory patterns |

### 9.2 Migrations

Current migration count: 285.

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

Migration invariant: applied migrations are immutable. Add a new migration instead of editing an old one.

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
| `avatar_server.py` | dynamic | Retained sidecar | Yes | Retained; not a primary UI launcher |
| `threed_server.py` | 7867 | 3D generation legacy path | No | Retained; removed from primary UI |
| `game_asset_server.py` | 7869 | Game asset legacy path | No | Retained; removed from primary UI |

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
- Conversation/voice control state should remain user-controlled; the app should not silently turn off microphone or conversation mode after a single command.
- CPP/BitNet-style voice runtime models can be selected by Talk To/Spokesperson, but should be excluded from normal Chat choices while reserved for the voice lane.

Known related areas:

- `bee_server.py`
- Bee/DugBee frontend strip and model routing
- COE context packet and prompt injection
- Voice server and voice changer server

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
npm run e2e
node scripts\scan_ipc.cjs
node scripts\test_frontend_lazy_tabs_contract.cjs
node scripts\test_monaco_editor_contract.cjs
node scripts\test_ide_agent_audit_contract.cjs
node scripts\test_renderer_boundary_contract.cjs
node scripts\measure_frontend_performance.cjs
```

Document refresh checks performed on 2026-06-10:

- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: passed; Vite reported non-fatal large-chunk and static/dynamic import warnings.
- `npm run e2e`: passed full Playwright traversal; 218 passed and 6 skipped.
- `node scripts\scan_ipc.cjs`: 1,740 registered Rust handlers, 962 frontend literal invokes, 0 missing handlers.
- Current `dist/assets` inspected after a fresh production frontend build: 254 asset files, 22.974 MiB JS, 0.946 MiB CSS.
- Current migrations inspected: 285 SQL migrations, latest `0308_external_app_api_contract.sql`.
- Current CSP and Tauri capability files inspected directly.
- Current Monaco worker/language-service wiring inspected directly.
- Rust `cargo` test suites were not rerun during this 2026-06-10 documentation refresh.

Previously completed Phase 12 gate:

- `npm run typecheck`
- `npm run lint`
- `npm run build`
- `npm run e2e:smoke`
- `node scripts\measure_frontend_performance.cjs`
- `node scripts\test_frontend_lazy_tabs_contract.cjs`
- `git diff --check`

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
- Local Ollama and llama.cpp availability guards.
- Sidecar startup and stale-port recovery.
- P2P WAN/NAT behavior and user consent boundaries.
- Agent audit checkpoint persistence.
- Large deferred chunks and Monaco worker regressions.
- Any reintroduction of blanket filesystem or CSP permissions.

---

*More AI by Trier OS v1.0.8 - Engineering Specification - Updated 2026-06-10*
*Copyright 2026 Doug Trier / Trier OS. All Rights Reserved.*
