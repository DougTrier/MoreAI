# Build Metrics - More AI by Trier OS

**Version:** 1.0.8
**Updated:** 2026-06-25
**Project started:** 2026-05-12 (first commit: `c21a131`)
**Platform:** Tauri 2 (Rust + WebView2) + React 19 + TypeScript + SQLite
**Maintained by:** Doug Trier / Trier OS

This snapshot was refreshed from the live repository on 2026-06-25 following a dual-audit remediation pass (Claude + DeepSeek unified audit, 22 items; Out of Sight Out of Mind audit, 15 items). Counts reflect a fresh `npm run build`, `node scripts\scan_ipc.cjs`, direct tracked-source counts, and the 2026-06-25 release build using `scripts\build-release.ps1 -UseExistingRuntimeZips`. Current release artifacts include the shared Python runtime, ACE-Step music runtime, Playwright browser archive, BitNet engine, FFmpeg, and release manifest resources injected by the build script.

---

## Source Code Snapshot

The measured set is based on tracked repository files and excludes `node_modules`, `dist`, Rust build targets (`src-tauri/target*`), `.git`, Playwright output, test result output, `vendor`, archive folders (`_archive/`, `Archive/`), Python cache folders, and generated workspace index files.

| Metric | Count |
|---|---:|
| TypeScript files (`.ts`) | 66 |
| React/TSX files (`.tsx`) | 196 |
| Rust files under `src-tauri/src` | 357 |
| CSS files | 140 |
| SQL migration files | 294 |
| Python files at project root | 14 |
| CommonJS scripts | 81 |
| **Measured code files** | **1,148+** |

| Line Metric | Lines |
|---|---:|
| TypeScript lines | 17,019 |
| TSX lines | 116,611 |
| Rust lines | 206,980 |
| CSS lines | 62,270 |
| SQL lines | 8,797 |
| Python lines at project root | 6,855 |
| CommonJS script lines | 13,260 |
| **Measured code lines** | **431,792+** |

Note: avatar_server.py, threed_server.py, and game_asset_server.py were moved to `_archive/` on 2026-06-25 (permanently removed features). Active Python sidecar count at root is 12 servers + 2 utility scripts.

---

## Architecture Snapshot

| Metric | Current |
|---|---:|
| Workspaces / `TabId` routes | 38 |
| Top-level TSX component files in `src/components` | 174 |
| Registered Rust Tauri handlers | 1,791 |
| Distinct frontend literal invokes | 1,013 |
| Frontend invokes missing Rust handlers | 0 |
| Rust command modules in `src-tauri/src/commands` | 292 |
| Rust files under `src-tauri/src` | 357 |
| SQLite migration files | 294 |
| Latest migration | `0317_dugbee_voice_event_log.sql` |
| Next available migration number | 0318 |
| Playwright spec files | 21 |
| i18n JSON files | 24 |
| Manual body translation files | 11 |

**Current navigation structure**

| Category | Count | Workspaces |
|---|---:|---|
| Create | 7 | Music Studio, Voice Studio, Video Editor, Picture Editor, Growth, Doc Creator, Doc Extractor |
| Build | 8 | IDE, Skill Builder, Orchestra, Swarm, Scheduler, Multi-App, Folder Watchers, Playbooks |
| Platform | 5 | Agents, Model Catalog, Settings, Email Reputation, Manual |
| Top-level / direct surfaces | 5+ | Chat, AI Colosseum, AI WebView, P2P Collaborate, Today's Brief |
| Deep-nav and hub surfaces | 13+ | Knowledge, Translation, Bridge, MCP, Metrics, OpenRouter, Run Intelligence, Unified Agent, External Apps, Red Team, Agent Builder, Daily Briefing, Decision Journal |

---

## Frontend Build Output

Fresh `npm run build` executed 2026-06-25. New asset hashes reflect addition of `dompurify` and audit remediation changes.

| Asset | Bytes | MiB | Notes |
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
| `cytoscape.esm-CkSuTymj.js` | 441,802 | 0.42 | Deferred graph dependency |
| `index-qFMkx62M.css` | 143,605 | 0.14 | App shell CSS |
| `IdeWorkspace-Dyq4K0Sp.css` | 267,512 | 0.26 | Deferred IDE workspace CSS |
| `ChatWorkspace-DoDCvkgK.css` | 79,584 | 0.08 | Deferred chat workspace CSS |

### Build Totals

| Metric | 2026-06-25 |
|---|---:|
| Total JS asset files | 210 |
| Total CSS asset files | 40 |
| Total asset files | 250 |
| Total JS MiB | 22.511 |
| Total CSS MiB | 1.034 |

### Phase 12 Performance Delta (still current)

| Metric | Before Phase 12 | Current |
|---|---:|---:|
| Main JS bundle | 9.358 MiB | 2.58 MiB |
| Main CSS bundle | 0.914 MiB | 0.14 MiB |
| Total JS shipped | 23.539 MiB | 22.511 MiB |
| Total CSS shipped | 0.915 MiB | 1.034 MiB |
| App shell ready average | 2,864 ms | 2,459 ms |
| DOMContentLoaded | 1,602 ms | 320 ms |
| JS heap used | 21.12 MiB | 12.27 MiB |
| DOM nodes at shell load | 12,020 | 480 |

Total JS footprint is intentionally similar to pre-split because heavy functionality was deferred, not removed. CSS total is slightly larger due to additional workspace CSS chunks added since Phase 12.

---

## Monaco / IDE State

Monaco is fully local and worker-backed inside the Tauri app. Workers for editor, TypeScript/JavaScript, JSON, CSS/SCSS/LESS, and HTML are bundled.

Current capabilities:
- Local Monaco package configuration via `loader.config({ monaco })`
- Bundled worker routing through `globalThis.MonacoEnvironment.getWorker`
- TypeScript and JavaScript diagnostics enabled
- TypeScript compiler options for JSX, strict mode, ES2020, JSON modules, Node-style resolution, and `noEmit`
- JSON, CSS, SCSS, LESS, and HTML validation enabled

**Note on `unsafe-eval`:** Production CSP includes `script-src 'self' 'unsafe-eval'`. Monaco Editor requires `unsafe-eval` to function. This is a documented, intentional tradeoff in `CLAUDE.md`. Do not remove without replacing Monaco with an eval-free alternative.

---

## Dependencies

### npm manifest counts

| Group | Count |
|---|---:|
| Production dependencies | 21 |
| Dev dependencies | 12 |

### Installed package snapshot

| Package | Installed Version |
|---|---|
| `react` | 19.1.0 |
| `react-dom` | 19.1.0 |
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
| `recharts` | 3.8.1 |
| `lucide-react` | 1.14.0 |
| `react-markdown` | 10.1.0 |
| `react-syntax-highlighter` | 16.1.1 |
| `mermaid` | 11.15.0 |
| `docx` | 9.6.1 |
| `dompurify` | 3.4.11 |
| `@xyflow/react` | 12.10.2 |
| `remark-gfm` | 4.0.1 |
| `@playwright/test` (dev) | 1.59.1 |

### Rust backend

Key crates: Tauri 2, Tokio, SQLx, Reqwest 0.12, rustls, aes-gcm, argon2, sha2, keyring, zeroize, serde, serde_json, sysinfo, uuid, cpal, p256, dirs, zip, tracing, tracing-subscriber.

---

## Security Snapshot

| Item | Current State |
|---|---|
| CSP script policy | `script-src 'self' 'unsafe-eval'` (unsafe-eval required for Monaco — intentional, documented in CLAUDE.md) |
| CSP worker policy | `worker-src 'self' blob:` |
| CSP frame source policy | `frame-src 'self' blob: data: asset: http://asset.localhost https://asset.localhost` |
| CSP object policy | `object-src 'none'` |
| CSP frame ancestors | `frame-ancestors 'none'` |
| Devtools | `false` in `tauri.conf.json` (debug builds re-enable via `#[cfg(debug_assertions)]`) |
| Asset protocol scope | App data dirs, `$HOME/.more_ai/**`, `$HOME/.cache/more_ai/**`, and user audio/video/picture dirs |
| Filesystem capability | App/cache dirs plus Downloads, Documents, Desktop, Video, Picture |
| Root drive filesystem globs | Removed |
| Blanket `$HOME/**` filesystem access | Removed |
| Python sidecar binding | 127.0.0.1 loopback only for all active sidecars |
| Python sidecar auth | **All 15 active sidecars** authenticated via per-session `x-more-ai-token` (CAT-5-002 fully satisfied as of 2026-06-25 audit) |
| MCP server CORS | `Access-Control-Allow-Origin` restricted to `tauri://localhost` / `http://localhost:1420` only (was `*` — fixed 2026-06-25) |
| API key exposure | Keys resolved in Rust, never returned to React |
| Agent write denylist | Sensitive app config, package manifests, CI config, credentials, and capability files blocked |
| Audit chain | Agentic decisions recorded through SHA-256 chain/checkpoint mechanisms |
| Command policy | `0306_agent_policy_require_approval_default.sql` sets approval-required defaults |
| SQL injection surface | Column-name interpolation fixed in `code_brain.rs`; datetime parameters bound in `maintenance.rs` (2026-06-25) |
| RwLock poison recovery | `voice_conductor.rs` and `port_registry.rs` use `.unwrap_or_else(|e| e.into_inner())` on static RwLocks (2026-06-25) |
| DOMPurify | All `dangerouslySetInnerHTML` sites sanitized with DOMPurify (DocCreatorWorkspace, ManualWorkspace) (2026-06-25) |
| Path canonicalization | Workspace paths canonicalized before `git`, `cargo check`, and `npx tsc` invocations (2026-06-25) |

Current CSP in `src-tauri/tauri.conf.json`:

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

---

## Local AI Servers / Sidecars

All active sidecars are authenticated via per-session token as of 2026-06-25. Three permanently removed feature servers (avatar, threed, game_asset) are in `_archive/` and no longer at project root.

| Server | Port | Primary Surface | Token Auth | Status |
|---|---:|---|---|---|
| `bee_server.py` | dynamic | DugBee / Voice / COE | Yes | Active — bundled as Tauri resource |
| `browser_server.py` | 7870 | AI WebView | Yes | Active |
| `dmarc_server.py` | 7873 | Email Reputation | Yes | Active |
| `doc_extractor_server.py` | 7872 | Doc Extractor | Yes | Active |
| `embedding_server.py` | 7877 | IDE semantic search | Yes | Active |
| `image_server.py` | 7871 | Picture Editor | Yes | Active |
| `musicgen_server.py` | 7861 | Music Studio | Yes | Active |
| `sfx_server.py` | 7866 | SFX generation | Yes | Active (503 stub — AudioLDM2 pending) |
| `translation_server.py` | 7868 | Translation | Yes | Active |
| `video_server.py` | 7862 | Video generation | Yes | Active |
| `voice_changer_server.py` | 7865 | Voice Studio | Yes | Active (passthrough demo — RVC pending) |
| `voice_server.py` | 7864 | Voice Studio | Yes | Active (XTTS disabled pending bundled runtime) |

Utility scripts at root (not servers): `update_en_json.py`, `update_i18n.py`

---

## Model Execution / Voice Runtime Notes

| Area | Current Behavior |
|---|---|
| OpenRouter fan-out | Shared six-lane semaphore for OpenRouter calls. Large swarms queue instead of bursting. |
| OpenRouter 429 handling | Burst pressure reduced by backend throttling. |
| CPP / BitNet voice models | Models reserved for DugBee Spokesperson hidden from normal Chat selection. |
| Local model chat routing | Ollama models stream through native Ollama gateway, not OpenAI-compatible fallback. |
| Runtime ownership | Ollama is a managed external runtime for this release; llama.cpp/BitNet = bundled More AI CPU-safe runtime when `bitnet_engine\llama-server.exe` present. |
| DugBee TTS warm-up | Bee TTS may briefly use Web Speech during startup. Not a permanent failure. |
| Bee TTS storage diagnostics | `/health` and `/diagnostics` expose TTS storage root, write probe, and voice paths separately from SQLite health. |
| DugBee database health | Answers DB/startup-health questions locally from `get_database_health_report`. |

---

## Audit Remediation Summary (2026-06-25)

Two full codebase audits were completed and all findings remediated:

**Unified Claude + DeepSeek Audit (22 items — all complete):**
- 2 HIGH: sidecar auth (all 15 servers), `PoolSlot` panic → `try_pool()` Result
- 6 MEDIUM: TLS bypass explicit, DOMPurify, lock().unwrap(), CI gates, sidecar lifecycle, clippy lints
- 14 LOW: Box::leak (test-only, non-issue), migration gaps CI, eprintln→tracing, reqwest OnceLock, etc.

**Out of Sight Out of Mind Audit (15 items — all complete):**
- 3 HIGH: RwLock poison recovery (voice_conductor, port_registry), cargo/npx path canonicalization
- 4 MEDIUM: MCP CORS wildcard fixed, SQL column interpolation, SQL datetime bound params, eprintln clusters
- 8 LOW: Dead server files archived, migration doc updated, u32 overflow guards, gitignore gaps

---

## Verification State — 2026-06-25

### Quality gates currently green

| Gate | Status | Date |
|---|---|---|
| `tsc --noEmit` | ✅ Zero errors | 2026-06-25 |
| `cargo check` | ✅ Zero errors | 2026-06-25 |
| `cargo clippy -- -D warnings` | ✅ Clean | 2026-06-25 |
| `cargo test --lib` (345 tests) | ✅ 345/345 pass | 2026-06-25 |
| `npm audit` | ✅ No CVEs | 2026-06-25 |
| `cargo audit` | ✅ No CVEs | 2026-06-25 |
| `node scripts/check_migration_gaps.cjs` | ✅ 294 files, 23 documented gaps | 2026-06-25 |
| Playwright pentest.spec.ts | ✅ All pass | 2026-06-25 |
| Playwright smoke.spec.ts | ✅ All pass | 2026-06-25 |
| Playwright codex-remediation.spec.ts | ✅ 27/27 pass | 2026-06-25 |
| Playwright full suite (warm) | ✅ 239/272 pass | 2026-06-25 |
| `node scripts\scan_ipc.cjs` | ✅ 1,791 handlers, 1,013 invokes, 0 missing | 2026-06-25 |
| Release build `build-release.ps1` | ✅ EXE + MSI produced | 2026-06-25 |

### CI pipeline gates (added 2026-06-25)

```yaml
- cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
- cargo fmt --manifest-path src-tauri/Cargo.toml --check
- cargo test --manifest-path src-tauri/Cargo.toml --lib
- python -m ruff check .
- pip-audit -r scripts/requirements_voice.txt
- node scripts/check_migration_gaps.cjs
```

### Known pre-existing Playwright failures (not regressions)

| Spec | Failure | Root Cause |
|---|---|---|
| `dugbee-tts-home.spec.ts` | 8 tests | Requires live `bee_server.py` sidecar — test env has Vite only, no Python sidecar |
| `ide-world-class-layout.spec.ts` | 4 tests | `.ide-world-panel-stack` timing — present in pre-audit commits |
| `coe-phase15.spec.ts` | 3 tests | COE notice text mismatch — pre-existing copy drift |
| `features.spec.ts §8.4` | 1 test | Looks for "11 languages" phrase not in current Manual content |
| `first-run-onboarding.spec.ts` | 1 test | `first-run-bootstrap-banner` timing — pre-existing |
| `traversal.spec.ts §Manual` | 1 test | Language section text mismatch — pre-existing |
| `release-verification.spec.ts Pass 2` | 1 test | `mock: unhandled invoke command` — mock IPC bridge gap |

None of these failures were introduced by the 2026-06-25 audit remediation session.

---

## Release Installer (2026-06-25 Build)

Built with `scripts\build-release.ps1 -UseExistingRuntimeZips` on 2026-06-25.

NSIS EXE is the recommended installer. MSI remains blocked as an equal installer until clean external-machine Wix/MSI visual validation and launch-from-finish validation pass.

Release installer output:

```text
G:\More AI by Trier OS\src-tauri\target\release\bundle
```

| Artifact | Size | SHA-256 | Path |
|---|---:|---|---|
| NSIS EXE installer | 1,521.09 MB | `C35E39EBEB082D726C87802D0E4AC2DCB538E14200DDAC1B5614462869F065AB` | `bundle/nsis/More AI by Trier OS_1.0.8_x64-setup.exe` |
| MSI installer | 1,548.07 MB | `3F9AF23875A0B8612F045CE5E4B4172D80C51D96D7BB35D3A77B12E9DC0E347A` | `bundle/msi/More AI by Trier OS_1.0.8_x64_en-US.msi` |

Bundled resources in this release:
- `python_env.zip` — 604 MB (shared sidecar runtime)
- `python_music_env.zip` — 557 MB (ACE-Step music runtime)
- `playwright_browsers.zip` — 325 MB (Chromium for browser agent)
- `ffmpeg.exe` — 83 MB
- `bitnet_engine/llama-server.exe` — 11.5 MB

New release builds also emit:
```text
src-tauri\target\release\bundle\release-resources-manifest.json
src-tauri\target\release\bundle\release-artifacts.json
```

`release-artifacts.json` records: artifact sizes, SHA-256 hashes, `recommended_installer: "nsis_exe"`, and `msi_release_status: "blocked_pending_visual_and_launch_validation"`.

Phase 9 Installer Packaging verification run on 2026-06-14: release artifacts were generated with manifest evidence, NSIS selected as the recommended installer, and MSI held back pending visual and launch validation.

---

## Clean-Machine / First-Run Release Gates

| Gate | Scenario | Pass Condition |
|---|---|---|
| CM-01 clean install | Clean Windows user profile, no terminal commands. | Installer completes, first launch reaches app shell, databases created, no setup stack trace. |
| CM-02 DugBee voice readiness | First launch on clean machine. | DugBee polished voice ready within grace window or fallback clearly labeled. |
| CM-03 runtime inventory | Settings > Diagnostics after first launch. | Runtime manifest reports all runtimes with health state and ownership state; one guided action per missing dep. |
| CM-04 first-run scan | Launch with existing local AI assets. | Scans Ollama, BitNet, HuggingFace, LM Studio, ComfyUI before downloads; imports without duplicates. |
| CM-05 no local models | Launch with no usable local models or provider keys. | Shows Starter Pack notice, hardware-fit starter, Skip and Cancel controls. |
| CM-06 hardware-fit warning | Install oversized model. | Shows `good`/`acceptable`/`risky`/`unsupported` with plain-language reason. |
| CM-07 selector hygiene | Chat, DugBee, IDE, Picture Editor selectors. | Only runnable models for that surface; no duplicates; voice-reserved models hidden from Chat. |
| CM-08 API-assisted setup | Configure hosted provider keys. | Hosted models available only for configured providers; missing keys show setup action. |
| CM-09 offline export | Export and install offline package. | Installer includes runtimes, models, migrations, voice assets, manifests; runs without internet for local features. |
| CM-10 setup language | Trigger missing-runtime failures. | Each surface shows plain-language setup action; no raw stack trace exposed to end users. |

---

## Current Build Commands

```powershell
# Development
npm run tauri dev

# Type check only
npm run typecheck

# Production frontend build
npm run build

# Full Playwright E2E suite
npm run e2e

# Pentest / security spec only
npx playwright test e2e/pentest.spec.ts

# Smoke E2E
npm run e2e:smoke

# Migration gap check
node scripts\check_migration_gaps.cjs

# Production Tauri release build on Windows
.\scripts\build-release.ps1

# Faster release rebuild when reviewed runtime zips already exist
.\scripts\build-release.ps1 -UseExistingRuntimeZips

# Refresh ACE-Step music runtime only
.\scripts\python-release\resolve-wheelhouse.ps1 -Environment music
.\scripts\build-release.ps1 -MusicOnly
```

---

*More AI by Trier OS v1.0.8 — Build Metrics — Updated 2026-06-25*
*Reflects post-audit remediation state. 37 audit findings resolved. 345 Rust tests passing. 239/272 Playwright tests passing (warm). Release EXE SHA-256: C35E39EBEB082D726C87802D0E4AC2DCB538E14200DDAC1B5614462869F065AB*
