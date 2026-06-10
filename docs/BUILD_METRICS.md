# Build Metrics - More AI by Trier OS

**Version:** 1.0.8  
**Updated:** 2026-06-09
**Project started:** 2026-05-12 (first commit: `c21a131`)  
**Platform:** Tauri 2 (Rust + WebView2) + React 19 + TypeScript + SQLite  
**Maintained by:** Doug Trier / Trier OS

This snapshot was refreshed from the live repository, current `dist/assets` output, `package.json`, `npm ls --depth=0`, `node scripts\scan_ipc.cjs`, and direct source-tree counts. Release installers were not regenerated during this documentation/code update.

---

## Source Code Snapshot

The active measured set excludes `node_modules`, `dist`, Rust build targets (`src-tauri/target*`), `.git`, Playwright output, test result output, `vendor`, and Python cache folders.

| Metric | Count |
|---|---:|
| TypeScript files (`.ts`) | 74 |
| React/TSX files (`.tsx`) | 195 |
| Rust files in active source set | 359 |
| Rust files under `src-tauri/src` | 357 |
| CSS files | 138 |
| SQL files | 293 |
| Python files in active source set | 33 |
| CommonJS scripts | 45 |
| JSON config/catalog/i18n files | 64 |
| Markdown docs/task files | 126 |
| **Active measured files** | **1,485** |

| Line Metric | Lines |
|---|---:|
| TypeScript lines | 16,789 |
| TSX lines | 93,544 |
| Rust lines | 170,011 |
| CSS lines | 50,582 |
| SQL lines | 7,471 |
| Python lines in active source set | 11,897 |
| CommonJS script lines | 5,992 |
| JSON lines | 52,332 |
| **Active measured source lines** | **408,618** |
| Markdown documentation/task lines | 7,540 |
| Root Python sidecar/agent subset | 18 files / 9,345 lines |

---

## Architecture Snapshot

| Metric | Current |
|---|---:|
| Workspaces / `TabId` routes | 39 |
| Top-level TSX component files in `src/components` | 173 |
| Registered Rust Tauri handlers | 1,726 |
| Distinct frontend literal invokes | 948 |
| Frontend invokes missing Rust handlers | 0 |
| Rust command modules in `src-tauri/src/commands` | 265 |
| SQLite migration files | 284 |
| Latest migration | `0307_pricing_provenance.sql` |
| Playwright spec files | 12 |
| i18n JSON files | 24 |
| Manual body translation files | 11 |

**Current navigation structure**

| Category | Count | Workspaces |
|---|---:|---|
| Create | 7 | Music Studio, Voice Studio, Video Editor, Picture Editor, Growth, Doc Creator, Doc Extractor |
| Build | 8 | IDE, Skill Builder, Orchestra, Swarm, Scheduler, Multi-App, Folder Watchers, Playbooks |
| Platform | 5 | Agents, Model Catalog, Settings, Email Reputation, Manual |
| Top-level / direct surfaces | 5+ | Chat, AI Colosseum, AI WebView, P2P Collaborate, Today's Brief |
| Deep-nav and hub surfaces | 14+ | Knowledge, Translation, Bridge, MCP, Metrics, OpenRouter, Run Intelligence, Unified Agent, External Apps, Red Team, Agent Builder, Daily Briefing, Decision Journal, Editor |

---

## Frontend Build Output

Current production assets show the Phase 12 frontend split: the app shell is much smaller, while Monaco, IDE, chat, and visualization code are deferred into route/workspace chunks.

| Asset | Bytes | MiB | Notes |
|---|---:|---:|---|
| `index-B6xipJ-8.js` | 2,525,112 | 2.41 | Current app shell JS |
| `IdeWorkspace-C6EYtZoL.js` | 4,027,081 | 3.84 | Deferred IDE workspace |
| `ChatWorkspace-BM14MLTo.js` | 960,751 | 0.92 | Deferred chat workspace |
| `ts.worker-BH9nVgjN.js` | 7,010,226 | 6.69 | Monaco TypeScript worker |
| `css.worker-DBVD8oXr.js` | 1,030,360 | 0.98 | Monaco CSS worker |
| `html.worker-CwpTb9lJ.js` | 693,161 | 0.66 | Monaco HTML worker |
| `wardley-L42UT6IY-DwgDw1-o.js` | 612,514 | 0.58 | Deferred visualization dependency |
| `index-_49d8aHM.css` | 110,418 | 0.11 | Current app shell CSS |
| `IdeWorkspace-DIOWx-14.css` | 234,542 | 0.22 | Deferred IDE workspace CSS |
| `ChatWorkspace-BnbI9Mbd.css` | 79,452 | 0.08 | Deferred chat workspace CSS |

### Phase 12 Performance Delta

| Metric | Before Phase 12 | Current / After Phase 12 |
|---|---:|---:|
| Main JS bundle | 9.358 MiB | 2.408 MiB |
| Main CSS bundle | 0.914 MiB | 0.105 MiB |
| Total JS shipped | 23.539 MiB | 23.904 MiB |
| Total CSS shipped | 0.915 MiB | 0.946 MiB |
| App shell ready average | 2,864 ms | 2,459 ms |
| DOMContentLoaded | 1,602 ms | 320 ms |
| JS heap used | 21.12 MiB | 12.27 MiB |
| DOM nodes at shell load | 12,020 | 480 |

The total JS footprint is intentionally similar because heavy functionality was deferred, not removed. The user-visible improvement is that the initial shell no longer mounts every major workspace at startup.

---

## Monaco / IDE State

Monaco is now fully local and worker-backed inside the Tauri app. The IDE uses bundled workers for editor, TypeScript/JavaScript, JSON, CSS/SCSS/LESS, and HTML services.

Current capabilities:

- Local Monaco package configuration via `loader.config({ monaco })`
- Bundled worker routing through `globalThis.MonacoEnvironment.getWorker`
- TypeScript and JavaScript diagnostics enabled
- TypeScript compiler options set for JSX, strict mode, ES2020, JSON modules, Node-style resolution, and `noEmit`
- JSON validation enabled
- CSS, SCSS, and LESS validation enabled
- HTML formatting options configured

The old `unsafe-eval` and `worker-src data:` assumptions are no longer current.

---

## Dependencies

### npm manifest counts

| Group | Count |
|---|---:|
| Production dependencies | 23 |
| Dev dependencies | 12 |

### Installed package snapshot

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

### Rust backend

Key crates remain Tauri 2, Tokio, SQLx, Reqwest 0.12, rustls, aes-gcm, argon2, sha2, keyring, zeroize, serde, serde_json, sysinfo, uuid, cpal, p256, dirs, and zip.

---

## Security Snapshot

| Item | Current State |
|---|---|
| CSP script policy | `script-src 'self'` |
| CSP worker policy | `worker-src 'self' blob:` |
| CSP object policy | `object-src 'none'` |
| CSP frame policy | `frame-ancestors 'none'` |
| `unsafe-eval` | Removed from production CSP |
| `worker-src data:` | Removed |
| Devtools | `false` in `tauri.conf.json` |
| Asset protocol scope | App data dirs, `$HOME/.more_ai/**`, `$HOME/.cache/more_ai/**`, and user audio/video/picture dirs |
| Filesystem capability | App/cache dirs plus standard user directories: Downloads, Documents, Desktop, Video, Picture |
| Root drive filesystem globs | Removed |
| Blanket `$HOME/**` filesystem access | Removed |
| Python sidecar binding | Local loopback by default for active sidecars |
| Python sidecar auth | 13 active sidecars accept per-session `x-more-ai-token` auth |
| API key exposure | Keys are resolved in Rust and not returned to React |
| Agent write denylist | Sensitive app config, package manifests, CI config, credentials, and capability files remain blocked |
| Audit chain | Agentic decisions remain recorded through SHA-256 chain/checkpoint mechanisms |
| Command policy | `0306_agent_policy_require_approval_default.sql` sets approval-required policy defaults |
| Pricing provenance | `0307_pricing_provenance.sql` records pricing refresh/source metadata for honest model-cost display |

Current CSP in `src-tauri/tauri.conf.json`:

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

---

## Local AI Servers / Sidecars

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

Root Python sidecar/agent files total 18 files and 9,345 lines.

---

## Model Execution / Voice Runtime Notes

| Area | Current Behavior |
|---|---|
| OpenRouter fan-out | Backend execution gates OpenRouter routes through a shared six-lane semaphore. Large swarms still run, but OpenRouter calls queue instead of launching all at once. |
| OpenRouter 429 handling | A `429` is returned by OpenRouter or its upstream provider, but More AI can trigger it by sending too many OpenRouter requests simultaneously. The engine now reduces that burst pressure. |
| CPP / BitNet voice models | llama.cpp / BitNet-style models reserved as DugBee Spokesperson are hidden from normal Chat selection while serving the voice lane. Voice/Talk To can still target them explicitly. |
| Local model chat routing | Ollama models stream through the native Ollama gateway path instead of the OpenAI-compatible fallback path, avoiding bad `/api/v1/chat/completions` URLs. |
| DugBee TTS warm-up | Bee TTS may report `null` during startup and briefly fall back to Web Speech while the polished voice loads. This can resolve after warm-up; the UI should continue to show readiness rather than treating the first warning as permanent failure. |

---

## Clean-Machine / First-Run Release Gates

These gates are measurable release-candidate checks for the compilation/runtime promise. They were added as acceptance targets during this documentation pass; they were not executed as part of the 2026-06-09 metrics refresh.

| Gate | Scenario | Pass Condition |
|---|---|---|
| CM-01 clean install | Install on a clean Windows user profile with no terminal commands. | Installer completes, first launch reaches the app/onboarding shell, required app data directories and SQLite databases are created automatically, and no setup stack trace is shown. |
| CM-02 DugBee voice readiness | First launch on a clean machine. | DugBee polished voice assets are ready within the configured grace window, or fallback is clearly labeled; diagnostics show the exact TTS engine in use. |
| CM-03 runtime inventory | Open Settings / diagnostics after first launch. | Runtime manifest reports WebView2/browser prerequisites, embedded Python and wheels, DugBee voice assets, FFmpeg/media tools, Ollama, llama.cpp/BitNet, ComfyUI/image runner, and GPU-driver guidance as `installed`, `missing`, `needs_approval`, or `unsupported`, with one guided action for every missing dependency tied to a visible feature. |
| CM-04 first-run scan before download | Launch with existing local AI assets seeded. | More AI scans Ollama, llama.cpp/BitNet, Hugging Face cache, LM Studio, ComfyUI, and More AI model folders before downloading; usable models are imported once into the correct registries/selectors. |
| CM-05 no local models | Launch with no usable local models or provider keys. | App does not open into an empty AI dead end; it shows the approved Starter Pack notice, chooses one Ollama starter and one CPU-safe llama.cpp/BitNet fallback from hardware fit, and exposes progress plus Skip and Cancel controls. |
| CM-06 hardware-fit warning | Attempt to install a model beyond detected RAM/VRAM/disk comfort. | Model catalog shows `good`, `acceptable`, `risky`, or `unsupported`; risky choices show a plain-language warning with the reason and let the user continue when the runtime can still attempt the model. |
| CM-07 selector hygiene | Inspect Chat, DugBee, IDE, Picture Editor, and setup selectors after scan/import. | Primary selectors show only installed and runnable models for that surface; duplicates are collapsed; voice-only or reserved service models are hidden from normal Chat. |
| CM-08 API-assisted setup | Configure hosted provider keys while local model setup is skipped, canceled, or deferred. | Hosted/API models become available only for configured providers; missing keys produce a setup action instead of unusable model rows, and the local Starter Pack remains available as a guided path. |
| CM-09 offline export | Export and install a selected offline package on a disconnected clean machine. | The single exported installer includes selected runtimes, selected models, migrations, voice assets, media tools, manifest files, and license/size metadata, then runs without internet for supported local features. |
| CM-10 setup language | Trigger missing-runtime, model-not-found, provider-key, and local-runner failures from normal UI surfaces. | Each surface shows a plain-language setup action, no raw stack trace, and keeps advanced details behind Diagnostics or Details. |

---

## Runtime / Model Manifest Expectations

Every release candidate should ship both a runtime manifest and a curated model manifest. The app should refresh these from a trusted More AI source when online and keep bundled fallback copies for offline install and first-run recovery.

| Manifest | Required Fields |
|---|---|
| Runtime manifest | Runtime ID, display name, feature owner, bundled/managed/guided install mode, required/optional flag, current version, expected version or version range, install path or discovery source, health check command/endpoint, installed size, license/provenance, last verified date, current status, and repair/setup action. |
| Model manifest | Stable model ID, display name, provider/source, runtime target, capabilities, input/output modalities, download size, installed size, RAM/VRAM/GPU/CPU/disk guidance, hardware-fit rules, quality tier, best-for tags, source URL, license notes, checksum or provenance, last verified date, deprecation status, and recommended replacement. |
| Starter Pack subset | One hardware-fit Ollama chat starter, one CPU-safe llama.cpp/BitNet fallback, independent DugBee voice assets, selector registration targets, expected download size range, and rollback/repair metadata. |

Manifest acceptance metrics:

- Starter Pack and recommended model entries should have a `last_verified` date no older than 30 days at release time.
- Optional catalog rows should have a `last_verified` date no older than 90 days unless explicitly marked deprecated or community/unverified.
- Offline fallback manifests must validate against the same schema as the refreshed online manifests.
- A model cannot appear in a primary selector unless its manifest capability, runtime status, hardware fit, and installed/discovered state make it runnable on that surface.
- A visible feature cannot report `ready` unless all required runtime manifest entries for that feature are installed or a hosted/API substitute is configured.

---

## Testing / Verification State

Current command availability:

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

Document refresh checks run on 2026-06-09:

- `node scripts\scan_ipc.cjs`: 1,726 registered Rust handlers, 948 frontend literal invokes, 0 missing handlers
- Current `dist/assets` inspected for app shell and deferred workspace chunk sizes
- Current migrations inspected: 284 SQL migrations, latest `0307_pricing_provenance.sql`
- Current CSP and capability files inspected directly
- Current Monaco worker/language-service wiring inspected directly

Phase 12 validation already completed before this documentation refresh:

- `npm run typecheck`
- `npm run lint`
- `npm run build`
- `npm run e2e:smoke`
- `node scripts\measure_frontend_performance.cjs`
- `node scripts\test_frontend_lazy_tabs_contract.cjs`
- `git diff --check`

---

## Release Installer Note

The last archived release-output note remains v1.0.8:

| Artifact | Last Archived Size | Path |
|---|---:|---|
| MSI installer | 1,039 MB | `src-tauri/target/release/bundle/msi/More AI by Trier OS_1.0.8_x64_en-US.msi` |
| NSIS EXE installer | 1,023 MB | `src-tauri/target/release/bundle/nsis/More AI by Trier OS_1.0.8_x64-setup.exe` |

Those installers were not rebuilt as part of the 2026-06-09 documentation/code update.

---

## Current Build Commands

```powershell
# Development
npm run tauri dev

# Type check only
npm run typecheck

# Production frontend build
npm run build

# Production Tauri release build on Windows
.\scripts\build-release.ps1

# Smoke E2E
npm run e2e:smoke
```

---

*More AI by Trier OS v1.0.8 - Build Metrics - Updated 2026-06-09*
