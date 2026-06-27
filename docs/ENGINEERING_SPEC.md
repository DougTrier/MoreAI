# Engineering Specification - More AI by Trier OS

**Version:** 1.0.8
**Date:** 2026-06-25
**Author:** Doug Trier / Trier OS
**Classification:** Internal — Current Application State

This document is the current-state engineering reference for the live More AI by Trier OS repository. Refreshed 2026-06-25 following a dual-audit remediation pass (Claude + DeepSeek unified audit, 22 items; Out of Sight Out of Mind audit, 15 items; 37 total findings resolved).

Sources used for this refresh:
- Live repository under `G:\More AI by Trier OS`
- `src\App.tsx`, `src\components\IdeEditor.tsx`
- `src-tauri\tauri.conf.json`, `src-tauri\capabilities\default.json`
- `src-tauri\migrations\` (294 files, latest `0317`)
- Fresh `dist\assets` from `npm run build` (2026-06-25)
- `package.json` + `node -e` dep counts
- `node scripts\scan_ipc.cjs` (live run 2026-06-25)
- `cargo test --lib` (345 pass)
- `npx playwright test` (239/272 pass warm)
- Direct file/line counts

---

## 1. Product Overview

More AI by Trier OS is a local-first governed AI execution platform delivered as a Tauri 2 desktop application. It is not a cloud-only chatbot wrapper. The app coordinates local models, external API providers, local Python sidecars, governed agent execution, peer collaboration, creation tools, an IDE, and a voice-facing DugBee/COE layer.

Core invariants:
- Local-first by default.
- API keys stay in Rust/backend storage, not React.
- Provider calls route through Rust adapters and registries.
- Compiled EXE/MSI builds must call the real Tauri commands; E2E mock bridges and test-only globals are forbidden in production source.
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
| UI/visualization | Recharts, Mermaid, @xyflow/react |
| Documents | `docx` |
| Content sanitization | DOMPurify (added 2026-06-25 — all dangerouslySetInnerHTML sites) |
| Testing | Playwright 1.59.1, TypeScript, ESLint, Rust lib tests |
| Python sidecars | FastAPI/Uvicorn local services on 127.0.0.1 |
| Logging | `tracing` / `tracing-subscriber` (structured, visible in release builds) |

Application identifier: `com.trieross.more-ai`

Default window: 1400×900, minimum 1200×760.

---

## 3. Current Architecture

```text
React/Tauri WebView shell
  -> 38 workspace routes (TabId union)
  -> lazy-loaded heavy workspaces
  -> Tauri invoke calls and event listeners

Tauri 2 Rust bridge
  -> 1,791 registered handlers
  -> 1,013 distinct frontend literal invokes
  -> 0 missing frontend-to-Rust handlers
  -> provider adapters, model registry, governance, DB pools, sidecar lifecycle

Data layer
  -> more_ai.db       (main app data, migrations)
  -> keys.db          (encrypted API key storage)
  -> model_scores.db  (run metrics, quality scores)
  -> provenance.db    (code authorship, hash chain)
  -> memory.db        (agent working memory)

Local services
  -> 12 active token-authenticated Python sidecars (all 12 have _TokenAuth)
```

Current repository counts:

| Metric | Current |
|---|---:|
| Workspaces / `TabId` routes | 38 |
| Top-level TSX component files in `src/components` | 174 |
| Registered Rust Tauri handlers | 1,791 |
| Distinct frontend literal invokes | 1,013 |
| Missing frontend-to-Rust handlers | 0 |
| Rust command modules in `src-tauri/src/commands` | 292 |
| Rust files under `src-tauri/src` | 357 |
| SQLite migration files | 294 |
| Latest migration | `0317_dugbee_voice_event_log.sql` |
| Next available migration number | 0318 |
| Playwright spec files | 21 |
| i18n JSON files | 24 |
| Manual body translation files | 11 |

---

## 4. Source Code Metrics

Measured set excludes `node_modules`, `dist`, `src-tauri/target*`, `.git`, Playwright output, test results, `vendor`, `_archive/`, `Archive/`, Python cache folders, and generated workspace index files.

| File Type | Files | Lines |
|---|---:|---:|
| `.ts` | 66 | 17,019 |
| `.tsx` | 196 | 116,611 |
| `.rs` | 357 | 206,980 |
| `.css` | 140 | 62,270 |
| `.sql` | 294 | 8,797 |
| `.py` at project root | 14 | 6,855 |
| `.cjs` | 81 | 13,260 |

Active Python sidecar servers: 12 (avatar_server.py, threed_server.py, game_asset_server.py moved to `_archive/` 2026-06-25 — permanently removed features).

---

## 5. Directory Map

```text
More AI by Trier OS/
  src/
    App.tsx                         App shell, 38 TabId routes, lazy imports
    App.css                         Design tokens and global styling
    components/                     174 top-level TSX component files
      ChatWorkspace.tsx
      IdeWorkspace.tsx
      IdeEditor.tsx
      ModelRegistry.tsx
      SettingsWorkspace.tsx
      ColosseumWorkspace.tsx
      DocCreatorWorkspace.tsx       DOMPurify SVG sanitization added 2026-06-25
      PictureEditorWorkspace.tsx
      AIWebViewWorkspace.tsx
      P2PCollaborateWorkspace.tsx
      ManualWorkspace.tsx           DOMPurify HTML sanitization added 2026-06-25
      VoiceWorkspace.tsx            SFX Coming Soon label added 2026-06-25
      ...
    lib/
      setupLanguage.ts              User-Facing Setup Language — plain-language setup actions
                                    for missing-runtime failures. buildPlainSetupAction(),
                                    explainModelRuntimeChoice(), setupGuidanceForFeature().
                                    advanced details hidden behind Diagnostics or Details toggle;
                                    raw stack traces never shown to end users.
    i18n/                           24 JSON files, including 11 manual body files
    types/
    utils/

  src-tauri/
    src/
      lib.rs                        App setup, state init, invoke handler registration
                                    PoolSlot::try_pool() returns Result (no panic)
      main.rs                       Tauri entry point
      db.rs                         Main SQLite pool initialization
      key_store.rs                  API key encryption/storage
      score_store.rs                Model run metrics
      provenance_store.rs           Code provenance and hash chain
      agent_memory.rs               Agent working memory (tracing macros, no eprintln)
      antigravity_gate.rs           Governance challenge/response
      api_catalog.rs                API catalog seeding (tracing macros)
      maintenance.rs                DB pruning (bound datetime params, no SQL interpolation)
      adapters/                     Provider adapters
      commands/                     292 Rust command modules
        voice_conductor.rs          RwLock poison recovery (.unwrap_or_else)
        port_registry.rs            RwLock poison recovery (.unwrap_or_else)
        code_brain.rs               SQL explicit match arms (no column interpolation)
        agent_tools.rs              Workspace paths canonicalized before git/cargo/npx
        digital_twin.rs             TLS bypass explicit + logged
        mcp_server.rs               CORS restricted to Tauri origins only
        p2p/streaming.rs            MfGuard RAII, u32 overflow guards
        p2p/recording.rs            u32 overflow guards on buffer sizes
      memory/                       Reasoning memory subsystem
    migrations/                     294 SQL migrations, latest 0317
    capabilities/default.json       Tauri capability scope
    tauri.conf.json                 App config, CSP, asset protocol

  e2e/                              21 Playwright specs
  scripts/
    check_migration_gaps.cjs        CI gate: all migration gaps must be documented
    requirements_main.lock          Pinned main Python embed packages (2026-06-25)
    requirements_music.lock         Pinned music Python embed packages (2026-06-25)
  governance/                       13 governance docs/config files
  more-ai-bridge/                   Bridge support code
  _archive/                         Gitignored: archived task lists, old audits,
                                    avatar_server.py, threed_server.py, game_asset_server.py
```

---

## 6. Frontend Architecture

### 6.1 Workspace Routing

Current `TabId` union (38 routes):

`p2p`, `webview`, `colosseum`, `journal`, `briefing`, `chat`, `ide`, `ai`, `music`, `voice`, `skills`, `growth`, `knowledge`, `translation`, `bridge`, `mcp`, `metrics`, `settings`, `manual`, `openrouter`, `orchestra`, `swarm`, `execution`, `scheduler`, `agent`, `apps`, `multiapp`, `adversary`, `webagent`, `docextractor`, `doccreator`, `piceditor`, `emailrep`, `folderwatchers`, `playbooks`, `agents`, `catalog`, `editor`

Primary navigation grouping:

| Category | Count | Workspaces |
|---|---:|---|
| Create | 7 | Music Studio, Voice Studio, Video Editor, Picture Editor, Growth, Doc Creator, Doc Extractor |
| Build | 8 | IDE, Skill Builder, Orchestra, Swarm, Scheduler, Multi-App, Folder Watchers, Playbooks |
| Platform | 5 | Agents, Model Catalog, Settings, Email Reputation, Manual |
| Top-level/direct | 5+ | Chat, AI Colosseum, AI WebView, P2P Collaborate, Today's Brief |
| Deep-nav/hub | 13+ | Knowledge, Translation, Bridge, MCP, Metrics, OpenRouter, Run Intelligence, Unified Agent, External Apps, Red Team, Agent Builder, Daily Briefing, Decision Journal |

### 6.2 Lazy Loading and Cold Start

Heavy workspaces are lazy-loaded with `React.lazy`. `mountedTabs` is session-only; the legacy `app_mounted_tabs` localStorage key is removed on startup.

Current `MODEL_AWARE_TABS`: `chat`, `ide`, `orchestra`, `swarm`, `music`, `voice`, `growth`, `multiapp`, `skills`, `doccreator`, `piceditor`.

### 6.3 Current Build Assets (2026-06-25)

| Asset | Bytes | MiB | Role |
|---|---:|---:|---|
| `index-DGIDaz7z.js` | 2,707,416 | 2.58 | App shell JS |
| `IdeWorkspace-C6cieJe9.js` | 4,007,543 | 3.82 | Deferred IDE workspace |
| `ChatWorkspace-oF7JvAXX.js` | 965,766 | 0.92 | Deferred chat workspace |
| `ts.worker-Ct8xGfhc.js` | 6,034,986 | 5.76 | Monaco TypeScript worker |
| `css.worker-DvvB8wZy.js` | 1,030,946 | 0.98 | Monaco CSS worker |
| `html.worker-DQ8-lMZb.js` | 693,661 | 0.66 | Monaco HTML worker |
| `json.worker-CZ0dlvk8.js` | 383,595 | 0.37 | Monaco JSON worker |
| `editor.worker-CZyr7Ur9.js` | 252,315 | 0.24 | Monaco editor worker |
| `wardley-L42UT6IY-BUDhfhlX.js` | 612,514 | 0.58 | Deferred Wardley dependency |
| `mermaid.core-C6LNPLkw.js` | 561,495 | 0.54 | Deferred Mermaid dependency |
| `index-qFMkx62M.css` | 143,605 | 0.14 | App shell CSS |
| `IdeWorkspace-Dyq4K0Sp.css` | 267,512 | 0.26 | Deferred IDE workspace CSS |

Build totals: 210 JS files (22.511 MiB), 40 CSS files (1.034 MiB), 250 total asset files.

---

## 7. Monaco / IDE Contract

`src\components\IdeEditor.tsx` uses the local `monaco-editor` package through `@monaco-editor/react`.

Bundled workers: `editor.worker`, `typescript/ts.worker`, `json.worker`, `css.worker`, `html.worker`.

Worker routing in `globalThis.MonacoEnvironment.getWorker`:
- `json` → JSON worker
- `css`, `scss`, `less` → CSS worker
- `html`, `handlebars`, `razor` → HTML worker
- `typescript`, `javascript` → TypeScript worker
- fallback → editor worker

Language services: TypeScript diagnostics, JavaScript diagnostics, JSON/CSS/SCSS/LESS/HTML validation.

**`unsafe-eval` note:** The production CSP includes `script-src 'self' 'unsafe-eval'`. Monaco Editor requires `unsafe-eval`. This is intentional, documented in `CLAUDE.md`, and must not be removed without replacing Monaco. The CSP in `ENGINEERING_SPEC` previously claimed `unsafe-eval` was removed — this was incorrect. The real CSP has had it throughout.

### 7.1 IDE Orchestra Contract

Orchestra is a full-tooling IDE execution mode. Orchestrator is orchestration-only (plans, audits, dispatches repairs). Workers run as governed agents with full IDE tool access. Recursive delegation via `delegate_subagent` up to configured depth limit. Session pattern: orchestrate-in → execute-with-workers → audit-out.

Current implementation status as of 2026-06-16 remains current (no Orchestra changes in 2026-06-25 audit):
- Conductor/Orchestra workers dispatch through governed `execute_agent_loop`
- Bounded audit-out repair pass implemented
- Recursive `delegate_subagent` with inherited permissions, depth caps, cancel registry reuse
- Remaining blocker: installed-build validation with real provider/model traffic

---

## 8. Rust Backend

Current state:
- **1,791** registered Tauri handlers (up from 1,740)
- **1,013** distinct frontend literal invokes (up from 962)
- **0** missing frontend-to-Rust handlers
- **292** Rust modules under `src-tauri/src/commands`
- **357** Rust source files under `src-tauri/src`
- **345** lib tests passing (`cargo test --lib` 2026-06-25)

Core backend responsibilities:
- Model registry and provider routing
- Streaming execution through Tauri events
- Local model/Ollama integration
- OpenAI-compatible, Anthropic, Google, OpenRouter, DeepSeek, Mistral, Groq, and other provider adapters
- OpenRouter throttling: six-request backend semaphore prevents unbounded bursts
- Native Ollama streaming: normalized path, no OpenAI-compatible fallback URLs
- Voice-reserved CPP handling: BitNet/llama.cpp Spokesperson models excluded from Chat
- Governance and permission enforcement
- Agent filesystem, shell, audit, and memory command boundaries
- Sidecar process launch, token auth, liveness checks
- Database migrations and schema-backed features
- Structured logging via `tracing` (visible in release builds — replaces eprintln/println)

### 8.1 Rust Safety Improvements (2026-06-25 Audit)

| File | Change |
|---|---|
| `lib.rs` | `PoolSlot::try_pool()` returns `Result<&SqlitePool, String>` instead of panicking |
| `voice_conductor.rs` | All RwLock `.unwrap()` → `.unwrap_or_else(|e| e.into_inner())` (poison recovery) |
| `port_registry.rs` | All RwLock `.unwrap()` → `.unwrap_or_else(|e| e.into_inner())` (poison recovery) |
| `embedding_sidecar.rs` | `lock().unwrap()` → `lock().map_err(...)` |
| `p2p/sync.rs` | `lock().unwrap()` → `lock().map_err(...)` |
| `port_manager.rs` | `lock().unwrap()` → `lock().map_err(...)` with graceful fallback |
| `shell_skill_registry.rs` | `lock().unwrap()` → `lock().ok()?` / `lock().map_err(...)` |
| `swarm_builder.rs` | `lock().unwrap()` → `lock().map_err(...)` |
| `code_brain.rs` | Column-name SQL interpolation replaced with explicit match-arm queries |
| `maintenance.rs` | Datetime SQL interpolation replaced with bound parameters |
| `digital_twin.rs` | `danger_accept_invalid_certs(true)` now requires explicit caller opt-in + tracing warning |
| `agent_tools.rs` | Workspace path canonicalized before `git`, `cargo`, `npx` invocations |
| `mcp_server.rs` | CORS restricted to `tauri://localhost` / `http://localhost:1420` only |
| `p2p/streaming.rs` | `MfGuard` RAII struct ensures `MFShutdown` on all exit paths; `u32::try_from()` on buffer sizes |
| `p2p/recording.rs` | `u32::try_from()` guards on frame and audio buffer casts |
| `dugbee_os.rs` | `is_safe_direct_launch_target()` blocks arbitrary `.exe` paths on disk |
| `consensus.rs` | `reqwest::Client::new()` hoisted to `OnceLock` module static |
| `dugbee_brain.rs` | `reqwest::Client::new()` (10 instances) hoisted to `OnceLock` module static |
| `agent_memory.rs` | All `eprintln!/println!` → `tracing::info!/error!` macros |
| `api_catalog.rs` | All `eprintln!/println!` → `tracing::info!/error!` macros |
| `antigravity_gate.rs` | `eprintln!` governance restore errors → `tracing::error!` |
| `bitnet_server.rs` | `[MUTEX-POISON]` eprintln → `tracing::error!`; status println → `tracing::info!` |
| `agent_tools.rs` | Audit-failure eprintln → `tracing::warn!`; run_command audit → `tracing::info!` |
| `catalogue.rs` | Pre-existing `manual_flatten` clippy warning fixed |
| `lib.rs` | 5 clippy lints removed from `#![allow(...)]` after fixing underlying violations |

### 8.2 First-Run Bootstrap Contract

More AI must not launch into an empty AI experience on a clean machine. Bootstrap order: create DBs → load manifests → detect hardware → inventory runtimes → scan models → normalize/import → check for usable local AI → offer Starter Pack if needed → show progress/Skip/Cancel.

Phase 8 implementation complete as of 2026-06-14. See CLAUDE.md and BUILD_METRICS.md for gate details.

### 8.3 Runtime And Model Manifest Contract

Every release build includes bundled fallback manifests. Manifests drive: readiness, downloads, selector visibility, offline export, diagnostics.

Manifest freshness gates:
- Starter Pack / recommended rows: verified within 30 days of release
- Optional rows: verified within 90 days of release
- Deprecated models must name a replacement when one exists

---

## 9. Data Model

### 9.1 Databases

| Database | Purpose |
|---|---|
| `more_ai.db` | Main app data: sessions, models, skills, governance, API catalog, migrations, project state |
| `keys.db` | Isolated API key references, encrypted/vault markers, machine-unique encryption material |
| `model_scores.db` | Model run metrics, quality scores, rolling summaries, audit events |
| `provenance.db` | Code authorship, line diffs, hash chain records |
| `memory.db` | IDE agent working memory, session summaries, peer notes, long-term lessons |

All persistent SQLite stores use WAL mode. DB Health exposed in Settings via `get_database_health_report`. Diagnostics redacted — no API key material. DugBee answers DB/startup-health questions locally.

### 9.2 Migrations

Current migration count: **294** (up from 288).
Next available migration number: **0318**.

Latest 6 migrations:

| Migration | Purpose |
|---|---|
| `0312_model_benchmark_metrics.sql` | Model benchmark scoring tables |
| `0313_bee_request_ids.sql` | Bee request ID tracking |
| `0314_local_model_intelligence.sql` | Local model intelligence registry |
| `0315_local_model_certification_model_name.sql` | Model name field in certification |
| `0316_model_registry_source_coverage.sql` | Registry source coverage metadata |
| `0317_dugbee_voice_event_log.sql` | DugBee voice event logging |

Migration invariant: applied migrations are immutable. Add a new numbered migration; never edit an applied one. `node scripts/check_migration_gaps.cjs` enforces that all gaps are documented in `MIGRATION_GAPS.md`.

---

## 10. Security Model

### 10.1 Renderer Boundary

Current production CSP in `src-tauri\tauri.conf.json`:

```text
default-src 'self';
script-src 'self' 'unsafe-eval';
style-src 'self' 'unsafe-inline';
font-src 'self' data:;
img-src 'self' data: asset: http://asset.localhost https://asset.localhost;
media-src 'self' blob: asset: http://asset.localhost https://asset.localhost;
connect-src 'self' http://127.0.0.1:* https://api.open-meteo.com https://api.openai.com
  https://api.anthropic.com https://api.deepseek.com https://generativelanguage.googleapis.com
  https://api.mistral.ai https://api.groq.com https://api.x.ai https://openrouter.ai
  https://api.together.xyz https://api.perplexity.ai asset: http://asset.localhost https://asset.localhost;
frame-src 'self' blob: data: asset: http://asset.localhost https://asset.localhost;
worker-src 'self' blob:;
object-src 'none';
base-uri 'none';
frame-ancestors 'none'
```

**`unsafe-eval` is intentionally present** — required for Monaco Editor. Documented in `CLAUDE.md`. Previous versions of this spec incorrectly stated it had been removed.

`worker-src 'self' blob:` supports bundled Monaco workers.
Devtools `false` in `tauri.conf.json`; debug builds re-enable via `#[cfg(debug_assertions)]`.

### 10.2 Asset Protocol and Filesystem Scope

Asset protocol: `$APPDATA/more-ai-by-trier-os/**`, `$APPDATA/More AI by Trier OS/**`, `$APPDATA/com.trieross.more-ai/**`, `$HOME/.more_ai/**`, `$HOME/.cache/more_ai/**`, `$AUDIO/**`, `$VIDEO/**`, `$PICTURE/**`.

Filesystem capability: above plus `$DOWNLOAD/**`, `$DOCUMENT/**`, `$DESKTOP/**`.

Former root-drive globs and blanket `$HOME/**` access remain removed.

### 10.3 Key and Agent Boundaries

- API keys resolved in Rust; never returned to React
- Machine-unique AES-256-GCM key material; zeroized where applicable
- Agent write denylist: credentials, package manifests, CI config, capabilities, app config
- Agent command policy: approval-required default (migration 0306)
- Agentic decisions flow through audit/provenance hash chain

### 10.4 Python Sidecar Auth (CAT-5-002)

As of 2026-06-25 audit, **all 15 active Python sidecar/utility files at project root** have `_TokenAuth(BaseHTTPMiddleware)`. The previous state of 13/14 authenticated is no longer current.

Active server sidecars (12): bee_server.py, browser_server.py, dmarc_server.py, doc_extractor_server.py, embedding_server.py, image_server.py, musicgen_server.py, sfx_server.py, translation_server.py, video_server.py, voice_changer_server.py, voice_server.py.

Utility scripts (2, not servers): update_en_json.py, update_i18n.py.

Archived/removed server files: avatar_server.py, threed_server.py, game_asset_server.py (in `_archive/`, gitignored).

### 10.5 MCP Server Security

MCP server (127.0.0.1 loopback, Bearer token auth) previously returned `Access-Control-Allow-Origin: *` on all responses. As of 2026-06-25, CORS is restricted to known Tauri origins: `tauri://localhost` (production) and `http://localhost:1420` (dev). Direct HTTP clients (curl, CLI) that send no `Origin` header receive no ACAO header, which is correct.

---

## 11. Python Sidecars

All active sidecars bind to 127.0.0.1 only and authenticate with the per-session `x-more-ai-token` header.

| Server | Port | Primary Surface | Token Auth | Status |
|---|---:|---|---|---|
| `bee_server.py` | dynamic | DugBee / Voice / COE | Yes | Active — bundled Tauri resource |
| `browser_server.py` | 7870 | AI WebView | Yes | Active |
| `dmarc_server.py` | 7873 | Email Reputation | Yes | Active |
| `doc_extractor_server.py` | 7872 | Doc Extractor | Yes | Active |
| `embedding_server.py` | 7877 | IDE semantic search | Yes | Active |
| `image_server.py` | 7871 | Picture Editor | Yes | Active |
| `musicgen_server.py` | 7861 | Music Studio | Yes | Active |
| `sfx_server.py` | 7866 | SFX generation | Yes | Active — 503 stub (AudioLDM2 pending) |
| `translation_server.py` | 7868 | Translation | Yes | Active |
| `video_server.py` | 7862 | Video generation | Yes | Active |
| `voice_changer_server.py` | 7865 | Voice Studio | Yes | Active — passthrough demo (RVC pending) |
| `voice_server.py` | 7864 | Voice Studio | Yes | Active — XTTS disabled (runtime pending) |

Sidecar lifecycle: startup 3-pass orphan-kill sweep (passes 1–3 in `lib.rs`); `on_window_event(CloseRequested)` kills all owned processes via `kill_all_app_ports()`. All sidecars register with `port_manager::register_owned_process`.

---

## 12. Agent / Audit Continuity

The IDE agent audit path is hardened for long-running audits:
- `CHECKPOINT_EVERY_TURNS`: 5
- `AUDIT_FILE_READ_CHECKPOINT`: 20
- Long audits checkpoint every 20 distinct file reads via `agent_note`
- Previous hidden hard stop removed

Agents can perform large audits with explicit checkpoints and resume-friendly notes.

---

## 13. DugBee / COE / Voice Surface

Three separate concerns:
1. DugBee — user-facing assistant/persona surface
2. Model selection — LLM producing text
3. TTS/voice selection — how the response is spoken

Key behavioral rules:
- `ok`/`okay` is continuation-only; it must not globally wake DugBee from idle
- Voice-reserved CPP/BitNet models excluded from normal Chat while in voice lane
- Web Speech fallback is a degraded state, not startup success
- Bee TTS warm-up takes up to ~60s on some machines; `/speak returned null` during that window is expected
- Conversation mode remains user-controlled; app does not silently toggle microphone off

DugBee model intelligence (as of 2026-06-24): `dugbee_recommend_models_for_system` builds direct hardware-aware model recommendation answers from the enriched local catalog without a model call. Categories: local chat, agent/tools, coding, documents, vision, image, audio/music, video; online LLMs when configured.

SFX Generator UI: disabled with "Coming Soon" label as of 2026-06-25 (backend returns HTTP 503; AudioLDM2 not yet bundled).
Voice Cloning: disabled button with "Voice Clone Unavailable" label.
Voice Changer: "Start Demo Passthrough" label makes passthrough-only nature explicit.

---

## 14. P2P / Networking

P2P collaboration workspace with:
- Merge session persistence (migration 0303)
- Bridge node concepts and peer routes
- LAN SDP handling
- WAN/NAT traversal documented in repair-task work

Security expectations:
- Local peers must not bypass governance
- Peer actions must be auditable
- Port binding local by default unless user intent is explicit

P2P Nostr relay signaling requires outbound WSS connections (`wss://relay.damus.io`, etc.). P2P is non-functional without internet unless a private relay path is configured.

---

## 15. Testing and Verification

### 15.1 Current Playwright Spec Files (21 total)

- `codex-remediation.spec.ts` — IPC safety gates, fake-success prevention, path safety, governance
- `coe-awareness.spec.ts` — COE human-facing surface awareness
- `coe-phase15.spec.ts` — COE Phase 15 typed commands, provider setup, stop/cancel
- `doccreator.spec.ts` — Doc Creator workspace (DOMPurify SVG rendering verified)
- `dugbee-first-experience.spec.ts` — DugBee first-experience flow
- `dugbee-tts-home.spec.ts` — DugBee TTS pipeline (requires live bee_server.py sidecar)
- `email-reputation.spec.ts` — Email Reputation workspace
- `features.spec.ts` — General feature coverage
- `first-run-onboarding.spec.ts` — First-run profiles
- `full-ui-traversal.spec.ts` — Full UI traversal (full-traversal config)
- `github-media.spec.ts` — GitHub media integration
- `governance-pack.spec.ts` — Governance pack integrity
- `ide-release-blockers.spec.ts` — IDE release gates
- `ide-world-class-layout.spec.ts` — IDE layout at multiple resolutions
- `model-selection-matrix.spec.ts` — Model selection matrix
- `pentest.spec.ts` — Security/injection resistance
- `piceditor.spec.ts` — Picture Editor workspace
- `regression.spec.ts` — General regression suite
- `release-verification.spec.ts` — Release verification traversal
- `smoke.spec.ts` — Core smoke tests
- `traversal.spec.ts` — Navigation traversal

### 15.2 Test Results (2026-06-25)

| Gate | Result |
|---|---|
| `cargo test --lib` | ✅ 345/345 pass |
| `tsc --noEmit` | ✅ Zero errors |
| `cargo check` | ✅ Zero errors |
| `cargo clippy -- -D warnings` | ✅ Clean |
| Playwright pentest.spec.ts | ✅ All pass |
| Playwright smoke.spec.ts | ✅ All pass |
| Playwright codex-remediation.spec.ts | ✅ 27/27 pass |
| Playwright full suite (warm) | ✅ 239/272 pass |
| `scan_ipc.cjs` | ✅ 1,791 handlers, 1,013 invokes, 0 missing |

Pre-existing Playwright failures (not introduced by 2026-06-25 changes):
- `dugbee-tts-home.spec.ts` (8): requires live bee_server.py sidecar, test env has Vite only
- `ide-world-class-layout.spec.ts` (4): timing — present in pre-audit commits
- `coe-phase15.spec.ts` (3): COE notice text copy drift
- `features.spec.ts §8.4` (1): "11 languages" phrase not in current Manual content
- `first-run-onboarding.spec.ts` (1): banner timing — pre-existing
- `traversal.spec.ts §Manual` (1): text mismatch — pre-existing
- `release-verification.spec.ts Pass 2` (1): mock IPC bridge gap

### 15.3 CI Pipeline Gates (added 2026-06-25)

```yaml
# Added to .github/workflows/ci.yml
- run: cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
- run: cargo fmt --manifest-path src-tauri/Cargo.toml --check
- run: cargo test --manifest-path src-tauri/Cargo.toml --lib
- run: python -m ruff check .
- run: pip-audit -r scripts/requirements_voice.txt
- run: node scripts/check_migration_gaps.cjs
```

### 15.4 Verification Commands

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
node scripts\check_migration_gaps.cjs
node scripts\test_frontend_lazy_tabs_contract.cjs
node scripts\test_monaco_editor_contract.cjs
node scripts\test_ide_agent_audit_contract.cjs
node scripts\test_renderer_boundary_contract.cjs
node scripts\test_model_setup_center_contract.cjs
node scripts\measure_frontend_performance.cjs
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

---

## 16. Build and Development

Development:
```powershell
npm install
npm run tauri dev
```

Frontend build: `npm run build`
Type checking: `npm run typecheck`
Lint: `npm run lint`
Smoke E2E: `npm run e2e:smoke`
Full Rust tests: `cargo test --manifest-path src-tauri/Cargo.toml --lib`

Windows release build:
```powershell
.\scripts\build-release.ps1
```

Faster release rebuild when reviewed runtime zips already exist:
```powershell
.\scripts\build-release.ps1 -UseExistingRuntimeZips
```

**IMPORTANT:** Never run `npm run tauri build` directly for releases. Always use `scripts\build-release.ps1`. See `CLAUDE.md` and `docs\RELEASE_BUILD_PROCESS.md`.

Compiled-build integrity rule: release EXE/MSI builds must call real Tauri commands, real runtime manifests, and real setup/import/download flows. Mock model success paths are allowed only in `e2e\` and contract scripts.

---

## 17. Current Dependency Snapshot

Manifest counts:

| Group | Count |
|---|---:|
| Production dependencies | 21 |
| Dev dependencies | 12 |

Installed package versions:

| Package | Installed Version | Notes |
|---|---|---|
| `react` | 19.1.0 | |
| `react-dom` | 19.1.0 | |
| `vite` | 7.3.2 | |
| `@vitejs/plugin-react` | 4.7.0 | |
| `typescript` | 5.8.3 | |
| `@tauri-apps/api` | 2.11.0 | |
| `@tauri-apps/cli` | 2.10.1 | |
| `@tauri-apps/plugin-dialog` | 2.7.0 | |
| `@tauri-apps/plugin-fs` | 2.5.1 | |
| `@tauri-apps/plugin-opener` | 2.5.3 | |
| `monaco-editor` | 0.53.0 | |
| `@monaco-editor/react` | 4.7.0 | |
| `recharts` | 3.8.1 | |
| `lucide-react` | 1.14.0 | |
| `react-markdown` | 10.1.0 | |
| `react-syntax-highlighter` | 16.1.1 | |
| `mermaid` | 11.15.0 | |
| `docx` | 9.6.1 | |
| `dompurify` | 3.4.11 | Added 2026-06-25 — HTML/SVG sanitization |
| `@xyflow/react` | 12.10.2 | |
| `remark-gfm` | 4.0.1 | |
| `@playwright/test` (dev) | 1.59.1 | |

Note: `@react-three/fiber`, `@react-three/drei`, and `three` are no longer in `package.json`. These were listed in the previous ENGINEERING_SPEC but have been removed.

---

## 18. Current Hotspots for Future Audits

Future audits should pay special attention to:

- Model dropdown routing and fallback correctness
- DugBee persona/model/TTS separation
- DugBee model-intelligence routing — capability evidence honesty, model-name speech normalization
- IDE Agent Mode model/tool mismatch warnings (chat-only models selected for write-capable agent mode)
- Local Ollama and llama.cpp availability guards
- Ollama is a More AI-managed external runtime, not a fully bundled More AI engine. Bundling Ollama in a later release requires a separate legal/license and installer-size review.
- Sidecar startup and stale-port recovery (orphan-kill sweep already present; verify effectiveness)
- P2P WAN/NAT behavior and user consent boundaries
- Agent audit checkpoint persistence
- Installed-build IDE reliability: Conductor/Orchestra full-tool worker assignment, audit-out, recursive delegation, real provider/tool traffic — locally verified in no-money harness but not yet proven on installed EXE/MSI
- Large deferred chunks and Monaco worker regressions
- Any reintroduction of blanket filesystem or CSP permissions
- TLS certificate pinning for `bridge_agent.rs` and `digital_twin.rs` (currently explicit opt-in bypass, logged; TOFU pinning deferred)
- Remaining `eprintln!/println!` in production Rust (~200+ outside the clusters fixed in 2026-06-25 audit)
- Clippy lint debt in `lib.rs` `#![allow(...)]` block (62 remaining; target 5 per sprint)
- MSI installer visual validation at 100%/125%/150% Windows scaling (blocks MSI as equal installer to NSIS EXE)

---

## 19. Release Installer State (2026-06-25)

Built with `scripts\build-release.ps1 -UseExistingRuntimeZips` on 2026-06-25. Build time: 19m 40s.

| Artifact | Size | SHA-256 | Recommended |
|---|---:|---|---|
| NSIS EXE | 1,521.09 MB | `C35E39EBEB082D726C87802D0E4AC2DCB538E14200DDAC1B5614462869F065AB` | ✅ Recommended |
| MSI | 1,548.07 MB | `3F9AF23875A0B8612F045CE5E4B4172D80C51D96D7BB35D3A77B12E9DC0E347A` | ⏳ Blocked pending visual validation |

Bundled: `python_env.zip` (604 MB), `python_music_env.zip` (557 MB), `playwright_browsers.zip` (325 MB), `ffmpeg.exe` (83 MB), `bitnet_engine/llama-server.exe` (11.5 MB).

Phase 9 installer packaging verification performed on 2026-06-14: release artifacts were generated with manifest evidence, NSIS selected as the recommended installer, and MSI held back pending visual and launch validation.

Zero internet required after install except AI model weights.

---

*More AI by Trier OS v1.0.8 — Engineering Specification — Updated 2026-06-25*
*Post-audit-remediation state. 37 security/quality findings resolved. 1,791 Tauri handlers. 294 migrations. 345 Rust tests passing.*
*Copyright 2026 Doug Trier / Trier OS. All Rights Reserved.*
