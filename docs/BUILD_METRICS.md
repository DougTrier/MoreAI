# Build Metrics - More AI by Trier OS

**Version:** 1.0.8  
**Updated:** 2026-06-10
**Project started:** 2026-05-12 (first commit: `c21a131`)  
**Platform:** Tauri 2 (Rust + WebView2) + React 19 + TypeScript + SQLite  
**Maintained by:** Doug Trier / Trier OS

This snapshot was refreshed from the live repository, fresh `dist/assets` output from `npm run build`, `package.json`, `npm ls --depth=0`, `npm run e2e`, `node scripts\scan_ipc.cjs`, direct tracked-source counts, and the 2026-06-10 release packaging pass. The current release artifacts include the shared Python runtime, ACE-Step music runtime, Playwright browser archive when present, BitNet engine when present, and release manifest resources injected by `scripts\build-release.ps1`.

---

## Source Code Snapshot

The measured set is based on tracked repository files and excludes `node_modules`, `dist`, Rust build targets (`src-tauri/target*`), `.git`, Playwright output, test result output, `vendor`, archive folders, Python cache folders, and the generated `.more_ai/workspace_index.json`.

| Metric | Count |
|---|---:|
| TypeScript files (`.ts`) | 75 |
| React/TSX files (`.tsx`) | 195 |
| Rust files in measured source set | 362 |
| Rust files under `src-tauri/src` | 360 |
| CSS files | 138 |
| SQL files | 294 |
| Python files in active source set | 33 |
| CommonJS scripts | 52 |
| JSON config/catalog/i18n files | 595 |
| Markdown docs/task files | 134 |
| **Measured code/docs files** | **1,878** |

| Line Metric | Lines |
|---|---:|
| TypeScript lines | 17,050 |
| TSX lines | 95,156 |
| Rust lines | 174,217 |
| CSS lines | 50,649 |
| SQL lines | 7,483 |
| Python lines in active source set | 11,943 |
| CommonJS script lines | 6,649 |
| JSON lines | 66,849 |
| **Measured code/docs lines** | **438,066** |
| Markdown documentation/task lines | 8,070 |
| Root Python sidecar/agent subset | 18 files / 9,375 lines |

---

## Architecture Snapshot

| Metric | Current |
|---|---:|
| Workspaces / `TabId` routes | 39 |
| Top-level TSX component files in `src/components` | 173 |
| Registered Rust Tauri handlers | 1,740 |
| Distinct frontend literal invokes | 962 |
| Frontend invokes missing Rust handlers | 0 |
| Rust command modules in `src-tauri/src/commands` | 287 |
| SQLite migration files | 285 |
| Latest migration | `0308_external_app_api_contract.sql` |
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
| `index-CXb633EZ.js` | 2,529,900 | 2.41 | Current app shell JS |
| `IdeWorkspace-jRmE0S_q.js` | 3,913,929 | 3.73 | Deferred IDE workspace |
| `ChatWorkspace-ctNYrWAL.js` | 961,004 | 0.92 | Deferred chat workspace |
| `ts.worker-Ct8xGfhc.js` | 6,034,986 | 5.76 | Monaco TypeScript worker |
| `css.worker-DvvB8wZy.js` | 1,030,946 | 0.98 | Monaco CSS worker |
| `html.worker-DQ8-lMZb.js` | 693,661 | 0.66 | Monaco HTML worker |
| `json.worker-CZ0dlvk8.js` | 383,595 | 0.37 | Monaco JSON worker |
| `editor.worker-CZyr7Ur9.js` | 252,315 | 0.24 | Monaco editor worker |
| `wardley-L42UT6IY-C_UIqO6y.js` | 612,514 | 0.58 | Deferred visualization dependency |
| `mermaid.core-BHMDRqOH.js` | 588,196 | 0.56 | Deferred Mermaid dependency |
| `index-BFJo00wo.css` | 111,205 | 0.11 | Current app shell CSS |
| `IdeWorkspace-Clk-RhI2.css` | 232,498 | 0.22 | Deferred IDE workspace CSS |
| `ChatWorkspace-BnbI9Mbd.css` | 79,452 | 0.08 | Deferred chat workspace CSS |

### Phase 12 Performance Delta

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

The total JS footprint is intentionally similar because heavy functionality was deferred, not removed. Current `npm run build` also reports expected Vite warnings for large deferred chunks and modules imported both statically and dynamically. The user-visible improvement is that the initial shell no longer mounts every major workspace at startup.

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

### Rust backend

Key crates remain Tauri 2, Tokio, SQLx, Reqwest 0.12, rustls, aes-gcm, argon2, sha2, keyring, zeroize, serde, serde_json, sysinfo, uuid, cpal, p256, dirs, and zip.

---

## Security Snapshot

| Item | Current State |
|---|---|
| CSP script policy | `script-src 'self'` |
| CSP worker policy | `worker-src 'self' blob:` |
| CSP frame source policy | `frame-src 'self' blob: data: asset: http://asset.localhost https://asset.localhost` |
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
| External app API contract | `0308_external_app_api_contract.sql` records external app API contract metadata |

Current CSP in `src-tauri/tauri.conf.json`:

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

Root Python sidecar/agent files total 18 files and 9,375 lines.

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

These gates are measurable release-candidate checks for the compilation/runtime promise. They are acceptance targets, not proof of a completed clean-machine run; they were not executed as part of the 2026-06-10 metrics refresh.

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
npm run e2e
node scripts\scan_ipc.cjs
node scripts\test_frontend_lazy_tabs_contract.cjs
node scripts\test_monaco_editor_contract.cjs
node scripts\test_ide_agent_audit_contract.cjs
node scripts\test_renderer_boundary_contract.cjs
node scripts\measure_frontend_performance.cjs
```

Document refresh checks run on 2026-06-10:

- `npm run typecheck`: passed
- `npm run lint`: passed
- `npm run build`: passed; Vite reported non-fatal large-chunk and static/dynamic import warnings
- `npm run e2e`: passed full Playwright traversal; 218 passed and 6 skipped
- `node scripts\scan_ipc.cjs`: 1,740 registered Rust handlers, 962 frontend literal invokes, 0 missing handlers
- Current `dist/assets` inspected after a fresh production frontend build: 254 asset files, 22.974 MiB JS, 0.946 MiB CSS
- Current migrations inspected: 285 SQL migrations, latest `0308_external_app_api_contract.sql`
- Current CSP and capability files inspected directly
- Current Monaco worker/language-service wiring inspected directly
- Rust `cargo` test suites were not rerun during this 2026-06-10 documentation refresh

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

The current v1.0.8 installers were rebuilt on 2026-06-10 using `scripts\build-release.ps1 -UseExistingRuntimeZips` after refreshing the ACE-Step music runtime and applying the installed-machine hardening pass for Ollama readiness, FFmpeg download recovery, and hidden Windows child processes. This supersedes the older app-shell-size installer note.

Release installer output folder:

```text
G:\More AI by Trier OS\src-tauri\target\release\bundle
```

| Artifact | Current Size | SHA-256 | Path |
|---|---:|---|---|
| MSI installer | 1525.89 MB | `B875B0B81B1D775674F4ADC48120257769C646C7C632336101C689CDEFBE77FB` | `src-tauri/target/release/bundle/msi/More AI by Trier OS_1.0.8_x64_en-US.msi` |
| NSIS EXE installer | 1504.90 MB | `7B480EAAEC8FCC7B0C664BE69D74A5ABD726E89382B569EFD7BED2DEBB5A312C` | `src-tauri/target/release/bundle/nsis/More AI by Trier OS_1.0.8_x64-setup.exe` |
| ACE-Step music runtime | 570.05 MB | `0238AD8021A7472F895844468AEF106DC4330D60494D592D415BB1128C5DB6DD` | `src-tauri/resources/python_music_env.zip` |

The ACE-Step runtime zip was inspected and contains `Lib\site-packages\acestep\pipeline_ace_step.py`. ACE-Step runtime packaging is separate from Ollama and Hugging Face model discovery; large ACE-Step model weights remain managed/on-demand unless a dedicated offline export includes them.

Installer branding requirement: the EXE/MSI icon must use the More AI icon assets from `src-tauri/icons`, and installer UI branding must use the More AI artwork in `src-tauri/installer-assets`. See `docs/RELEASE_BUILD_PROCESS.md` for the repeatable build process, output locations, branding requirements, and rationale.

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

# Faster release rebuild when reviewed runtime zips already exist
.\scripts\build-release.ps1 -UseExistingRuntimeZips

# Refresh ACE-Step music runtime only
.\scripts\python-release\resolve-wheelhouse.ps1 -Environment music
.\scripts\build-release.ps1 -MusicOnly

# Smoke E2E
npm run e2e:smoke
```

---

*More AI by Trier OS v1.0.8 - Build Metrics - Updated 2026-06-10*
