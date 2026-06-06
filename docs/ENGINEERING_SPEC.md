# Engineering Specification - More AI by Trier OS

**Version:** 1.0.8  
**Date:** 2026-06-06  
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
- `dist\assets`
- `package.json`
- `npm ls --depth=0`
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
| Editor | Monaco Editor 0.55.1 via `@monaco-editor/react` 4.7.0 |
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
  -> 1,714 registered handlers
  -> 932 distinct frontend literal invokes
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
| Top-level TSX component files in `src/components` | 171 |
| Registered Rust Tauri handlers | 1,714 |
| Distinct frontend literal invokes | 932 |
| Missing frontend-to-Rust handlers | 0 |
| Rust command modules in `src-tauri/src/commands` | 262 |
| Rust files under `src-tauri/src` | 354 |
| SQLite migration files | 283 |
| Latest migration | `0306_agent_policy_require_approval_default.sql` |
| Playwright spec files | 10 |
| i18n JSON files | 24 |
| Manual body translation files | 11 |

---

## 4. Source Code Metrics

The active measured set excludes `node_modules`, `dist`, `src-tauri/target`, `.git`, Playwright output, test result output, and Python cache folders.

| File Type | Files | Lines |
|---|---:|---:|
| `.ts` | 48 | 7,459 |
| `.tsx` | 193 | 85,356 |
| `.rs` | 368 | 198,161 |
| `.css` | 137 | 48,929 |
| `.sql` | 292 | 7,460 |
| `.py` in active source set | 15 | 2,552 |
| `.cjs` | 16 | 1,254 |
| `.json` | 899 | 70,970 |
| **Active measured set** | **1,968** | **422,141** |
| Root Python sidecar/agent files | 16 | 7,727 |
| **Active measured + root sidecars** | **1,984** | **429,868** |

---

## 5. Directory Map

```text
More AI by Trier OS/
  src/
    App.tsx                         App shell, tab routing, lazy route imports
    App.css                         Design tokens and global styling
    components/                     171 top-level TSX component files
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
      commands/                     262 Rust command modules
      memory/                       Reasoning memory subsystem
    migrations/                     283 SQL migrations, latest 0306
    capabilities/default.json       Tauri capability scope
    tauri.conf.json                 App config, CSP, asset protocol

  e2e/                              10 Playwright specs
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
| `index-CDitm1O9.js` | 2,229,852 | 2.13 | App shell |
| `IdeWorkspace-x0K0JPlq.js` | 4,011,655 | 3.83 | Deferred IDE workspace |
| `ChatWorkspace-B95pEb4Z.js` | 961,937 | 0.92 | Deferred chat workspace |
| `ts.worker-BH9nVgjN.js` | 7,010,226 | 6.69 | Monaco TypeScript worker |
| `css.worker-DBVD8oXr.js` | 1,030,360 | 0.98 | Monaco CSS worker |
| `html.worker-CwpTb9lJ.js` | 693,161 | 0.66 | Monaco HTML worker |
| `wardley-L42UT6IY-D9Df52U6.js` | 612,514 | 0.58 | Deferred visualization dependency |

Phase 12 performance result:

| Metric | Before Phase 12 | Current / After Phase 12 |
|---|---:|---:|
| Main JS bundle | 9.358 MiB | 2.126 MiB |
| Main CSS bundle | 0.914 MiB | ~0.084 MiB |
| Total JS shipped | 23.539 MiB | 23.528 MiB |
| Total CSS shipped | 0.915 MiB | 0.915 MiB |
| App shell ready average | 2,864 ms | 2,459 ms |
| DOMContentLoaded | 1,602 ms | 320 ms |
| JS heap used | 21.12 MiB | 12.27 MiB |
| DOM nodes at shell load | 12,020 | 480 |

Total JS stayed similar because code was deferred, not removed. Initial-load pressure is substantially lower.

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

- 1,714 registered Tauri handlers.
- 932 distinct frontend literal invokes.
- 0 missing frontend-to-Rust handlers according to `node scripts\scan_ipc.cjs`.
- 262 Rust modules under `src-tauri/src/commands`.
- 354 Rust source files under `src-tauri/src`.
- Shared app state includes model execution, DB pools, memory pool, key storage, governance, and sidecar lifecycle support.

Core backend responsibilities:

- Model registry and provider routing.
- Streaming execution through Tauri events.
- Local model/Ollama integration.
- OpenAI/OpenAI-compatible, Anthropic, Google, OpenRouter, DeepSeek, and other provider paths through adapters.
- Governance and permission enforcement.
- Agent filesystem, shell, audit, and memory command boundaries.
- Sidecar process launch, liveness checks, and authenticated localhost clients.
- Database migrations and schema-backed features.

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

Current migration count: 283.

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

Current root Python sidecar/agent files: 16 files, 7,727 lines.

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
node scripts\scan_ipc.cjs
node scripts\test_frontend_lazy_tabs_contract.cjs
node scripts\test_monaco_editor_contract.cjs
node scripts\test_ide_agent_audit_contract.cjs
node scripts\test_renderer_boundary_contract.cjs
node scripts\measure_frontend_performance.cjs
```

Document refresh checks performed on 2026-06-06:

- `node scripts\scan_ipc.cjs`: 1,714 registered Rust handlers, 932 frontend literal invokes, 0 missing handlers.
- Current `dist/assets` inspected for app shell and deferred chunk sizes.
- Current migrations inspected: 283 SQL migrations, latest `0306_agent_policy_require_approval_default.sql`.
- Current CSP and Tauri capability files inspected directly.
- Current Monaco worker/language-service wiring inspected directly.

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
| `monaco-editor` | 0.55.1 |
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

*More AI by Trier OS v1.0.8 - Engineering Specification - Updated 2026-06-06*  
*Copyright 2026 Doug Trier / Trier OS. All Rights Reserved.*
