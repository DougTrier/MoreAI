# Build Metrics - More AI by Trier OS

**Version:** 1.0.8  
**Updated:** 2026-06-24
**Project started:** 2026-05-12 (first commit: `c21a131`)  
**Platform:** Tauri 2 (Rust + WebView2) + React 19 + TypeScript + SQLite  
**Maintained by:** Doug Trier / Trier OS

This snapshot was refreshed from the live repository, fresh `dist/assets` output from `npm run build`, `package.json`, `npm ls --depth=0`, `npm run e2e`, `node scripts\scan_ipc.cjs`, direct tracked-source counts, the 2026-06-14 pre-installer verification pass, and the 2026-06-18 DB stabilization pass. The current release artifacts include the shared Python runtime, ACE-Step music runtime, Playwright browser archive when present, BitNet engine when present, and release manifest resources injected by `scripts\build-release.ps1`.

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
| SQLite migration files | 288 |
| Latest migration | `0311_repair_model_selection_view_v2.sql` |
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
| `index-CS6OqMkC.js` | 2,653,091 | 2.53 | Current app shell JS |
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
| `index-D08msNG8.css` | 117,060 | 0.11 | Current app shell CSS |
| `IdeWorkspace-BJB_-Opf.css` | 233,174 | 0.22 | Deferred IDE workspace CSS |
| `ChatWorkspace-DoDCvkgK.css` | 79,584 | 0.08 | Deferred chat workspace CSS |

### Phase 12 Performance Delta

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
| Production dependencies | 19 |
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

Root Python sidecar/agent files total 18 files and 9,375 lines.

---

## Model Execution / Voice Runtime Notes

| Area | Current Behavior |
|---|---|
| OpenRouter fan-out | Backend execution gates OpenRouter routes through a shared six-lane semaphore. Large swarms still run, but OpenRouter calls queue instead of launching all at once. |
| OpenRouter 429 handling | A `429` is returned by OpenRouter or its upstream provider, but More AI can trigger it by sending too many OpenRouter requests simultaneously. The engine now reduces that burst pressure. |
| CPP / BitNet voice models | llama.cpp / BitNet-style models reserved as DugBee Spokesperson are hidden from normal Chat selection while serving the voice lane. Voice/Talk To can still target them explicitly. |
| Local model chat routing | Ollama models stream through the native Ollama gateway path instead of the OpenAI-compatible fallback path, avoiding bad `/api/v1/chat/completions` URLs. |
| Runtime ownership | Ollama is a managed external runtime for this release: More AI installs, starts, stops, repairs, scans, and imports it, but does not bundle the Ollama engine. llama.cpp / BitNet is the More AI-owned CPU-safe runtime when `bitnet_engine\llama-server.exe` is present. |
| DugBee TTS warm-up | Bee TTS may report `null` during startup and briefly fall back to Web Speech while the polished voice loads. This can resolve after warm-up; the UI should continue to show readiness rather than treating the first warning as permanent failure. |
| Bee TTS storage diagnostics | Bee `/health` and `/diagnostics` expose the TTS storage root, write probe, Piper voice directory, and voice preference files separately from SQLite DB Health so voice-cache failures do not masquerade as database failures. |
| DugBee database health answers | DugBee answers database/startup-health questions locally from `get_database_health_report`, including key-store degradation, recovery files, startup DB signals, and recommended fixes without depending on a model route. |

---

## Final Push DugBee / IDE Note

Update date: 2026-06-21.

This source pass added shared DugBee wake normalization, continuation-only `ok` handling, a visible pending-answer state for provider handoffs, voice-chat pending/reply logging, and a center IDE Agent Console for the no-file-active state. IDE Autopilot is now a visible session posture over the governed agent loop: it enables Manual Agent mode, file writes, terminal commands, auto-approved command prompts, no per-file write confirmation, and a minimum 500-tool-call budget. Autopilot also injects explicit continuation and Playwright/browser verification guidance into the agent system prompt when active, records redacted run traces, lazy-starts selected local IDE models, and keeps hard-stop/workspace boundaries intact. The IDE now also supports workspace-bounded drag/drop file import to the open project root or targeted Explorer folder, an explicit Monaco right-click Paste command, and a collapsible model band for reclaiming vertical editor space.

Final-push lightweight validation run after these edits: `node scripts\test_dugbee_wake_ide_contract.cjs`, `node scripts\test_runtime_dependency_contract.cjs`, `node scripts\test_ide_release_blockers_contract.cjs`, full `src/i18n/*.json` parse validation, package JSON parse validation, and targeted dormant-header mojibake scan. No new production asset sizes, browser Playwright runs, npm build, cargo build, release packaging, or clean-machine validation were executed for this final-push note. The measured counts above remain the last build-metrics snapshot until the release validation commands are run again.

---

## DugBee Model Intelligence Checkpoint

Update date: 2026-06-24.

This source pass extends DugBee and Settings > Local LLM toward the outcome-first model guidance described in `01 06232026 DugBee Task.md`.

Implemented in this checkpoint:

- DugBee now has a direct hardware-aware model recommendation path for questions such as "best AI for my computer," "best agent for my computer," "best local LLM for my system," and "best LLM for my system."
- The recommendation answer is built from the enriched local model catalog, hardware-fit scoring, and configured online catalog rows. It returns local picks and online LLM options across chat, tools/agents, coding, documents, vision, image, audio/music, and video categories.
- The curated local model manifest now carries first-class registry metadata: creator, model family, release date, registry summary, training notes, runtime target, hardware guidance, license notes, source/provenance URLs, deprecation fields, IDE tool mode, and a per-capability evidence matrix.
- The manifest differentiates coding-in-chat from IDE tool use. Qwen2.5-Coder is treated as code-chat capable but native-tool unverified for exact local IDE routes, while DeepSeek-Coder-V2 is treated as code-chat plus guarded printed-tool fallback unless certification proves native tools.
- Settings > Local LLM now exposes visible capability pills and Advanced details so normal users can see what a local model can do without immediately reading GGUF/runtime/vendor details.
- The Local LLM layout was widened for the 1920x1080 Settings view, with two-column/tile improvements and button styling scoped to avoid the old white default-button look.
- The `Tell it what you want` control text was repaired in the unified agent bar path, including the visible shortcut label.
- `01 06232026 DugBee Task.md` was created from the DugBee design specification audit and now tracks the remaining first-class registry, certification, speech-normalization, one-click install, and IDE Agent Mode guardrail work.

Known remaining gaps after this checkpoint:

- DugBee recommendations are still text responses, not structured install/compare cards.
- The "Local Models" registry is still a manifest/enriched-catalog foundation, not a complete persistent model-intelligence database with source ingestion and certification history for every model.
- Capability facts are mostly curated, source-reported, inferred, or operator-observed. Exact-route certification and tool-call probes are still future work.
- IDE Agent Mode still needs a proactive warning when the user selects a chat-only or unverified-tool model and should recommend a certified tool-calling model or switch to Chat Coding mode.
- Speech/model-name normalization such as Queen/Quinn/Q Win -> Qwen and Oh Llama/Olama -> Ollama remains unimplemented.

Validation for this checkpoint:

- `node scripts\test_dugbee_request_fallback_contract.cjs`: passed 25 checks.
- `node scripts\test_curated_model_manifest_contract.cjs`: passed.
- `npm run typecheck`: passed.
- `cargo check --lib`: passed.
- Full `src/i18n/*.json` parse validation: passed after the English string update.
- `git diff --check`: passed after the code changes, with only existing line-ending/file-mode warnings from Git.

No fresh production `npm run build`, Playwright run, release packaging run, installer rebuild, asset-size measurement, or clean-machine validation was executed for this checkpoint. The source/asset counts above remain the last measured snapshot until the next full metrics refresh.

---

## Swarm Transcript Claim-Grounding Audit

Audit date: 2026-06-21.

Input reviewed: exported Chat Swarm conversation from 2026-06-21, current `docs\ENGINEERING_SPEC.md`, this metrics file, `src\App.tsx`, `src\lib\uiMap.ts`, `src\i18n\manual_body_en.json`, and representative workspace implementations for Knowledge Base, Playbooks, Scheduler, Swarm, Catalog, Manual, Voice, and Work Ledger.

Result: the transcript's broad product claims are mostly grounded in current app surfaces and Manual language. The app really exposes local-first model orchestration, multi-model Chat, Swarm Mode, Orchestra, COE/DugBee, Manual, Model Registry/Catalog, OpenRouter/API routes, Ollama/llama.cpp/BitNet local routes, Knowledge Base, Playbooks, Scheduler, Debug Context, Work Ledger/Savings, and creative/document workspaces.

Qualification required before using model-generated descriptions in release copy:

| Claim Category | Audit Result | Release Wording Rule |
|---|---|---|
| Current surfaces | Grounded when mounted in `App.tsx` and/or visible in the current Manual. | Say the surface exists; do not imply every runtime behind it is already installed or healthy. |
| Runtime-dependent features | Grounded but conditional for local models, voice/TTS, music/video/image/doc sidecars, API routes, OpenRouter, and P2P. | Say "when configured," "when runtime is ready," or "with a configured provider key" as appropriate. |
| Knowledge Base / Local RAG | Grounded as a local document index/search and RAG workspace. | Clarify that retrieval is local, while answer generation follows the selected model route and may use an API model if the user chooses one. |
| YAML Smart Contracts / Playbooks | Grounded as Playbooks editor/compiler/analyzer/optimizer UI and backend commands. | Do not imply arbitrary workflow execution is guaranteed without compiled step support, approval, and runtime health. |
| Scheduler circuit breaker | Grounded for Scheduler/model-update policy and suspension behavior. | Keep it scoped to Scheduler; do not frame it as a global hallucination or safety breaker for all model output. |
| Savings / cost claims | Grounded as Work Ledger and pricing-provenance-backed estimates. | Use "estimate," "ledger," or "proof view"; do not claim guaranteed cash savings. |
| Security/governance claims | Partly grounded by permission modes, audit/provenance DBs, policy defaults, and no-money harnesses. | Tie claims to the specific gate that passed; installed-build and enterprise claims still need clean-machine evidence. |
| Removed surfaces | Not current for 3D Studio, Game Asset Studio, and Avatar Studio. | Do not mention these as available product surfaces, even though legacy files or vendor assets remain in the repo. |
| Aspirational recommendations | Not current for items such as voice biometrics, human-in-the-loop escalation, or automatic cloud STT fallback unless separately implemented. | Present as possible future work only. |

No build, Playwright, npm, cargo, release packaging, or clean-machine run was executed for this documentation-only audit. The latest automated verification evidence remains the dated entries below.

---

## Clean-Machine / First-Run Release Gates

These gates are measurable release-candidate checks for the compilation/runtime promise. They are acceptance targets, not proof of a completed clean-machine run; they were not executed as part of the 2026-06-10 metrics refresh.

| Gate | Scenario | Pass Condition |
|---|---|---|
| CM-00 database health | Clean install or upgrade profile startup. | No database recovery dialog appears; Settings > Local LLM > Database Health reports no active live-recovery DB on clean profiles, no modified-applied-migration error, no degraded `keys.db`, and no readonly/locked WAL/SHM diagnostic. |
| CM-01 clean install | Install on a clean Windows user profile with no terminal commands. | Installer completes, first launch reaches the app/onboarding shell, required app data directories and SQLite databases are created automatically, and no setup stack trace is shown. |
| CM-02 DugBee voice readiness | First launch on a clean machine. | DugBee polished voice assets are ready within the configured grace window, or fallback is clearly labeled; diagnostics show the exact TTS engine in use. |
| CM-03 runtime inventory | Open Settings / diagnostics after first launch. | Runtime manifest reports WebView2/browser prerequisites, embedded Python and wheels, DugBee voice assets, FFmpeg/media tools, Ollama, llama.cpp/BitNet, ComfyUI/image runner, and GPU-driver guidance with both health state (`running`, `ready`, `warning`, `missing`, `unsupported`, or inventory-only guidance) and ownership state (`bundled_more_ai`, `managed_external`, `guided_external`, `host_platform`, or `inventory_only`), with one guided action for every missing dependency tied to a visible feature. |
| CM-04 first-run scan before download | Launch with existing local AI assets seeded. | More AI scans Ollama, llama.cpp/BitNet, Hugging Face cache, LM Studio, ComfyUI, and More AI model folders before downloading; usable models are imported once into the correct registries/selectors. |
| CM-04A local asset inventory | Launch with Hugging Face, LM Studio, ComfyUI, and More AI model folders populated. | First-run inventory reports asset rows and state counts using `ready_chat`, `ready_gguf`, `ready_image`, `ready_audio`, `ready_video`, `needs_runtime`, `inventory_only`, and `unsupported`; only `ready_chat` assets enter runnable selectors automatically, while external GGUF files show the More AI BitNet import action. |
| CM-04B Model Setup Center | Open Settings -> Local LLM / Download Models on clean, offline, existing-model, low-RAM, CPU-only, GPU, and provider-key profiles. | One intent-first Model Setup Center recommends chat, code, image, music, video, voice, document, IDE, and swarm paths from the curated model manifest, runtime dependency manifest, hardware scoring, local inventory, configured provider-key status, and network availability. Primary cards keep source/vendor complexity behind Advanced details and expose only real setup actions. |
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
| Runtime manifest | Runtime ID, display name, feature owner, explicit ownership mode, bundled/managed/guided install mode, required/optional flag, current version, expected version or version range, install path or discovery source, health check command/endpoint, installed size, license/provenance, last verified date, current health status, and repair/setup action. |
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
npm run e2e:first-run-onboarding
npm run e2e
npm run test:release-packaging
npm run test:db-health
npm run test:migrations
npm run test:phase10-regression
npm run audit:manual
npm run audit:i18n
npm run audit:jsx-i18n
node scripts\scan_ipc.cjs
node scripts\test_frontend_lazy_tabs_contract.cjs
node scripts\test_monaco_editor_contract.cjs
node scripts\test_ide_agent_audit_contract.cjs
node scripts\test_renderer_boundary_contract.cjs
node scripts\test_model_setup_center_contract.cjs
node scripts\measure_frontend_performance.cjs
```

Current verification checks run through 2026-06-14:

- `npm run typecheck`: passed
- `npm run lint`: passed
- `npm run build`: passed; Vite reported non-fatal large-chunk and static/dynamic import warnings
- `npm run e2e`: passed full Playwright traversal; 230 passed and 6 skipped
- `node scripts\scan_ipc.cjs`: 1,740 registered Rust handlers, 962 frontend literal invokes, 0 missing handlers
- Current `dist/assets` inspected after a fresh production frontend build: 255 asset files, 22.261 MiB JS, 0.964 MiB CSS
- Current migrations inspected: 288 SQL migrations, latest `0311_repair_model_selection_view_v2.sql`
- Current CSP and capability files inspected directly
- Current Monaco worker/language-service wiring inspected directly
- `cargo check`: passed from `src-tauri`; full Rust unit/integration suites remain separate from this pre-installer gate

Phase 7 Model Setup Center verification run on 2026-06-14:

- `npm run test:model-setup-center`: passed
- `npm run test:local-model-inventory`: passed
- `npm run test:model-management`: passed
- `npm run test:runtime-dependencies`: passed
- `npm run test:clean-machine-acceptance`: passed

Phase 8 First-Run Onboarding verification run on 2026-06-14:

- `npm run e2e:first-run-onboarding`: passed; 8 Playwright profiles covered no local models, existing Ollama, existing LM Studio GGUF, existing Hugging Face GGUF, no GPU, offline, skipped Starter Pack, and returning user.
- `npm run test:first-run-onboarding`: passed.
- `npm run test:clean-machine-acceptance`: passed.
- `npm run test:model-management`: passed.
- `npm run typecheck`: passed.
- First visible startup progress is asserted within 2 seconds in the first-run Playwright harness; longer backend work remains visible through startup phase rows.
- Production EXE/MSI builds must continue using real runtime/model commands only. The first-run profiles in `e2e/mock-tauri.ts` are test-only and are not release fixtures.

Phase 9 Installer Packaging verification run on 2026-06-14:

- `npm run test:release-packaging`: passed.
- `npm run typecheck`: passed.
- `cargo check`: passed from `src-tauri`.
- Installer art was regenerated for NSIS and Wix/MSI branding assets under `src-tauri\installer-assets`.
- `release-resources-manifest.json` and `release-artifacts.json` are expected under `src-tauri\target\release\bundle` after release builds.
- NSIS EXE remains the recommended installer. MSI remains blocked as an equal installer until clean external-machine Wix/MSI visual validation and launch-from-finish validation pass.
- Release packaging guards production `src` and `src-tauri\src` against E2E-only globals and `mock-tauri` references so compiled EXE/MSI builds do not ship fake model success paths.

DB Stabilization verification run on 2026-06-18:

- `npm run test:db-health`: passed; covers shared SQLite opening, same-connection write probes, stable recovery names, redacted DB diagnostics, key-store degraded state, non-panicking side DB access, Settings DB Health UI exposure, cleanup preview, DugBee local DB/startup-health answers, and a live Python/sqlite3 filesystem-pressure fixture for WAL, locked/busy, and readonly behavior.
- `npm run test:migrations`: passed; covers 288 migrations, duplicate-version blocking, documented gap tolerance, and modified-applied-migration startup guidance.
- `npm run test:release-packaging`: passed after adding DB health and migration gates to the release process.
- `npm run test:clean-machine-acceptance`: passed after adding DB Health and migration contract expectations to the clean-machine runbook.
- `npm run typecheck`: passed after Settings DB Health UI wiring.
- `cargo check`: passed from `src-tauri` after a Rust target cleanup/rebuild; Rust unit test execution remains separate from this DB contract evidence because the local Windows Rust test harness still exits with `STATUS_ENTRYPOINT_NOT_FOUND` before DB test code runs.

Phase 10 Regression Wall verification run on 2026-06-14:

- `npm run test:model-selectability`: passed.
- `npm run test:local-model-inventory`: passed.
- `npm run e2e:model-selection`: passed with 4 tests.
- `npm run test:phase10-regression`: passed.
- The wall includes model selection, model management, local inventory, Model Setup Center, release packaging, first-run onboarding, clean-machine acceptance, manual audit, i18n audit, JSX literal audit, model-selection E2E, and first-run onboarding E2E.
- Manual audit remains strict green across 71 visible chapters and all 11 manual body files.
- i18n strict audit remains key-complete across all 11 language files.
- JSX literal audit remains advisory with 1939 potential unwrapped literals; this is tracked as translation-quality work rather than a missing-key failure.

Phase 11 Documentation and Manual Truth verification run on 2026-06-14:

- `node scripts\refresh_manual_currentness.cjs`: regenerated all 11 manual body files with 71 visible sections each.
- `npm run audit:manual`: passed; same-as-English manual bodies 0, English headers in non-English manual bodies 0, stale-pattern hits 0.
- `npm run audit:i18n`: passed strict coverage; all supported language files have 3,562 keys, 0 missing keys, and 0 extra keys.
- `npm run audit:jsx-i18n`: advisory run completed with 1,939 potential unwrapped JSX literals.
- `npm run test:setup-language`: passed.
- English and Chinese manual spot checks confirmed current first-run/model setup wording, Ollama managed-external wording, BitNet/llama.cpp CPU-safe wording, and the compiled EXE/MSI no-mock rule.

Phase 12 Pre-Installer Build Verification run on 2026-06-14:

- `npm run typecheck`: passed.
- `npm run lint`: passed after fixing one unused catch parameter in `src\components\GgufBrowserPanel.tsx`.
- `npm run test:release-packaging`: passed.
- `npm run test:phase10-regression`: passed after the model-selection E2E matrix was serialized and the generic Playwright bridge default was restored to returning-user mode unless a first-run profile is explicitly requested.
- `npm run e2e:smoke`: passed with 4 tests.
- `npm run e2e`: passed full traversal with 230 passed and 6 skipped.
- `cargo check`: passed from `src-tauri`.
- `npm run build`: passed. Accepted warnings are known chunking/performance warnings: mixed static/dynamic imports for manual/Tauri modules and large deferred chunks for Monaco, IDE, Chat, Mermaid, Wardley, and the app shell.
- No automated verification step executed live paid provider calls; money-sensitive model routes stayed behind no-money test bridges, dry-run contracts, or local-only inventory scans.

Phase 13 IDE / Orchestra release-blocker verification run on 2026-06-16:

- `cargo check`: passed from `src-tauri`.
- `npm run typecheck`: passed.
- `node scripts\test_ide_release_blockers_contract.cjs`: passed.
- `npm run e2e:ide-release-blockers`: passed with 4 Playwright tests.
- `npm run e2e:smoke`: passed with 4 Playwright tests after serializing the smoke spec to avoid cold Vite lazy-chunk contention.
- `npm run e2e:model-selection`: passed with 4 Playwright tests.
- `npm run build`: passed after the IDE Orchestra changes. Accepted warnings remain the known Vite chunking/performance warnings: mixed static/dynamic imports for manual/Tauri modules and large deferred chunks for Monaco, IDE, Chat, Mermaid, Wardley, and the app shell.
- Conductor/Orchestra workers now dispatch through the governed IDE agent loop instead of staged worker completions. The orchestrator remains tool-free for planning, audit, repair dispatch, and synthesis.
- Recursive worker-to-subagent delegation is implemented as the governed `delegate_subagent` tool with inherited permissions, max-depth limits, budget clamps, cancellation registry reuse, and `agent:subagent_started` / `agent:subagent_completed` visibility events.
- IDE Conductor runs now render a live progress message while backend workers, tools, repairs, audits, and subagents are active, then replace it with the final audited report.
- A bounded audit-out repair pass is implemented: worker evidence is audited by the orchestrator, rejected results can dispatch governed repair workers, and final session status is `completed` only when worker/repair execution completed and the final audit accepted the result.
- Governed `run_command` execution now emits periodic `agent:thinking` progress while commands run, reports non-zero shell exits as tool errors with stdout/stderr preserved, kills descendant processes on timeout/cancel, and lets Stop cancel command-approval waits.
- After the command hardening, `cargo check` and `node scripts\test_ide_release_blockers_contract.cjs` passed again. `cargo test governed_command --lib` compiled the test binary but failed to launch it in this dev environment with `STATUS_ENTRYPOINT_NOT_FOUND`, so executable governed-command unit runtime is not counted as green here.
- Remaining IDE release blocker is installed-build live-provider/local-model validation on a clean machine. The no-money harness proves routing, permissions, recursive delegation wiring, audit-out UI, and regression guards without spending provider money.

Earlier frontend-splitting validation already completed before this release-readiness documentation refresh:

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

As of the 2026-06-14 packaging audit, NSIS EXE is the recommended installer. MSI remains release-blocked as an equal installer until Wix/MSI text bleed-through and launch-from-finish behavior are fixed and visually validated at 100%, 125%, and 150% Windows scaling.

Installed-build blocker note from 2026-06-15, updated 2026-06-16: Chat works on the tested installed machine, but the release candidate remains blocked until the IDE fixes are proven in an installed build. The local source build now routes Conductor/Orchestra workers through governed full-tool IDE agents, exposes recursive `delegate_subagent` tooling with inherited permissions and max-depth limits, performs an orchestrator audit-out pass, can dispatch repair workers, hardens governed command progress/cancel/error reporting, and refreshes agent-created files in the IDE tree under the focused no-money/static harness. Remaining release gates are live installed-build validation with a configured free provider route or local model, IDE run_command behavior under real provider/tool traffic, recursive delegation exercised by a real provider/local model, and MSI/EXE clean-machine relaunch verification.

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

New release builds now also emit:

```text
src-tauri\target\release\bundle\release-resources-manifest.json
src-tauri\target\release\bundle\release-artifacts.json
```

`release-artifacts.json` records installer sizes, SHA-256 hashes, `recommended_installer: "nsis_exe"`, and `msi_release_status: "blocked_pending_visual_and_launch_validation"`.

---

## Current Build Commands

```powershell
# Development
npm run tauri dev

# Type check only
npm run typecheck

# Production frontend build
npm run build

# Release packaging contract
npm run test:release-packaging

# No-money regression wall
npm run test:phase10-regression

# Manual and language audits
npm run audit:manual
npm run audit:i18n
npm run audit:jsx-i18n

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

*More AI by Trier OS v1.0.8 - Build Metrics - Updated 2026-06-24*
