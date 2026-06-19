# Changelog — More AI by Trier OS

All notable changes are documented here. Versions follow [Semantic Versioning](https://semver.org/).

---

## [Unreleased] — 2026-05-17

### API Catalog — Curated Model Registry

- **`api_catalog` table** (`migration 0199`) — provider-agnostic reference catalog of the 27 best models across 7 providers: Anthropic, OpenAI, Google, DeepSeek, xAI, Mistral, Groq. Seeded and upserted at every app startup so pricing and ranking stay current without user action
- **Stable key resolution** — catalog materializes model entries into the `models` table using a `direct_key_{provider}` stable reference that survives model deletion; direct API models (Anthropic, OpenAI, Google, DeepSeek) now auto-appear in swarm selection without requiring manual model setup
- **`api_catalog.rs`** — `seed()`, `ensure_catalog_models_for_provider()`, `get_catalog_candidates()`, and `list_api_catalog` Tauri command (foundation for future catalog browser UI)

### Model Score Index

- **`model_scores.db`** — separate SQLite tracking inference performance independent of the main registry; tables: `model_runs`, `model_score_summary`, `audit_events`, `chain_checkpoints`
- **Passive run logging** — `score_store::log_run()` records duration, token counts, success flag, and cost per run; fires rolling 90-day summary recalculation in background
- **Summary statistics** — p50/p95 latency, success rate, mean audit score, tokens per second, cost efficiency (quality / cost ratio) aggregated per model; foundation for future score-weighted swarm selection
- **Dual-auditor scaffold** — `audit_events` table ready to receive scores from two independent auditor models; `score_delta` and `consensus_score` columns enforce disagreement flagging before writing final score

### Code Provenance

- **`provenance.db`** — separate SQLite logging which AI model wrote which code block and all subsequent revisions; tables: `code_blocks`, `block_revisions`, `chain_checkpoints`
- **Block signing** — every code block gets a SHA-256 content hash and a chain signature (hash of catalog_id + content_hash + timestamp + previous signature); tamper-evident at the block level
- **Revision tracking** — `record_revision()` runs a line-by-line diff (inserted / deleted / changed counts) between original and revised content; `get_change_rate_for_catalog()` surfaces per-model revision pressure as a quality signal

### Database Maintenance

- **`db_maintenance_config` table** (`migration 0200`) — retention policy storage: 12-month rolling window for run logs, 24-month for audit events; configurable without code changes
- **`maintenance.rs`** — checkpoint-before-prune pattern preserves hash chain integrity when old rows are deleted; VACUUM after each cleanup pass to reclaim disk space; `should_run_maintenance()` auto-triggers if > 30 days since last run
- **Tauri commands** — `get_db_maintenance_stats` (row counts + last run timestamp), `run_db_maintenance_now` (manual trigger returning freed-space summary); foundation for Settings UI retention controls

### Full Swarm — Provider & Model Selection Fixes

- **Direct API providers now visible** — `list_configured_providers` rewritten to check key existence via the engine's fallback path (model_id when `api_key_ref` is empty); Anthropic, OpenAI, Google Gemini, and DeepSeek now appear as separate checkboxes in the Full Swarm popover
- **Swarm builder uses catalog** — `build_swarm_config` now sources direct-provider candidates from `api_catalog` (never health-status-contaminated) and merges with OpenRouter candidates from the `models` table
- **Provider family diversity** — `provider_family()` checks `provider_type` first so a direct Anthropic key and an OpenRouter Anthropic slug correctly bucket as the same family for deduplication
- **Bee sound toggle** — 🔊/🔇 button placed adjacent to bee images in Chat and IDE workspaces; state persisted in `localStorage` key `bee_sound_enabled`; default on; survives app restarts

---

## [1.0.7] — 2026-05-16

### i18n — Full Manual Sync (58 chapters, 11 languages)

- **Manual body sync** — all 10 non-English manual body files brought to parity with English: 13 deprecated ghost chapter keys removed from every file, 20 missing chapters added with native translations (de, es, fr, pt, ja, ko, zh) and English-fallback content (hi, tr, ar); all 11 files now have exactly 58 chapters, 0 missing, 0 extra
- **Orphaned i18n key removal** — `easyswarm.status.assistants` removed from all 11 locale files; key was never rendered in any component; `easyswarm.status.stop` preserved (still in active use)
- **Manual English chat chapter** — Easy Swarm button documentation added to the chat workspace chapter: Local Swarm button (house icon), Full Swarm button (globe icon), bee audio hover behavior, green pulse active state, stop-on-click behavior
- **i18n validation** — all 22 i18n JSON files (11 locale + 11 manual body) verified clean with Node.js parse check after all edits

### Quantization Badges

- **Quantization badges on all local model selectors** — quant tier (Q4, Q5, Q6, Q8) and BitNet badges shown on OllamaModelPickerModal, ModelSelect dropdown, and ChatWorkspace local models table
- **BitNet detection** — `isBitNet()` utility in `quantUtils.ts` identifies 1-bit models by tag; purple-pink badge (`#a855f7`) distinguishes BitNet from standard quant tiers

---

## [1.0.6] — 2026-05-15

### Chat Models Catalogue & Ollama Discovery

- **Chat Models catalogue** — `catalogue.rs` command module; curated list of recommended chat models per provider with display name, context window, and cost tier metadata
- **Ollama model discovery** — live Ollama model list fetched on picker open; models merged with catalogue data so locally-pulled models appear alongside recommendations
- **Provider type routing** — fixed local LLM routing to correctly identify Ollama, LM Studio, vLLM, and llama.cpp models by source_class; prevents misrouted inference calls
- **Pricing backfill migration** — `0198_reapply_model_pricing.sql`; re-applies known pricing data for Anthropic, OpenAI, DeepSeek, xAI, Google, Groq, Mistral models with `AND input_cost_per_mtok IS NULL` guard to avoid overwriting user overrides

---

## [1.0.5] — 2026-05-14

### Resizable Panels

- **ResizeSizeIndicator** — fixed `position: fixed; bottom: 60px; left: 50%` indicator showing `{width} × {height}` during panel resize; auto-dismisses 900ms after resize stops

---

## [1.0.4] — 2026-05-13

### Easy Button & Auto-Swarm Orchestrator (Gates 1–9)

- **Hardware scan** — `scan_hardware()` Tauri command; reads GPU VRAM total/available, system RAM, CPU core count, disk free space; persists `SystemProfile` to `system_profiles` table; graceful no-GPU path (has_gpu = false, zero VRAM)
- **Headroom calculator** — `calculate_headroom()` command; applies fixed reserves (2 GB VRAM, 8 GB RAM, 2 CPU cores); selects best-fit models from `model_registry.json` for GPU lanes and BitNet RAM lanes; never exceeds budget
- **model_registry.json** — bundled model catalog per intent (code / writing / general); quant VRAM estimates table; BitNet RAM estimates table; GPU and BitNet candidate lists ordered best-first; shipped in installer resources
- **EasySwarmLocalButton** — red house+bee round button (65×65px, `LocalSwarm.png`); intent picker popover (Code / Writing / General); hardware scan → headroom calc → swarm activation flow; `createPortal` popover for z-index isolation; green pulse border when active
- **FullSwarmButton** — globe+bee round button (65×65px, `GlobalSwarm.png`); API provider checklist sourced from `keys.db` (names only, never keys); local GPU + BitNet lanes always pre-checked; `createPortal` popover; green pulse border when active
- **Bee audio** — `bee_swarm.wav` loaded via Web Audio API (AudioContext + BufferSourceNode, looping); unified audio zone on ChatWorkspace and IdeWorkspace wrapper divs; `onMouseEnter` starts audio, `onMouseLeave` stops, `onClick` stops; AudioContext closed on unmount
- **Swarm configuration builder** — `build_swarm_config()` and `activate_easy_swarm()` Tauri commands; checks which selected models are already in local Ollama library; queues downloads for missing models; activates lanes independently (one failure does not block others)
- **VRAM Guard** — background Tokio task polling available VRAM every 5 seconds; emits `vram_guard:pressure` when free VRAM drops below 600 MB; emits `vram_guard:recovered` after 30-second hold above 1.5 GB; non-blocking, runs only when swarm is active
- **BitNet model browser** — `BitNetModelBrowser` component; curated BitNet models from `model_registry.json` with RAM estimates and download status; `pull_ollama_model()` Tauri command streams download progress via events
- **Smart download queue** — GPU lanes downloaded first; disk pre-flight check against SystemProfile; one failed download does not block remaining queue
- **Quick Resume** — `get_last_swarm_config()` returns most recent config; second Easy Button press offers Resume dialog; activates in <3 seconds when all models are already local
- **Buttons placed in 4 workspaces** — Chat, IDE, Swarm, and Orchestra workspaces each have both Easy Swarm buttons in the model selection toolbar
- **i18n** — 28 new keys across all 11 languages: `easyswarm.*`, `bitnet.*`, `vramguard.*`, `download.queue.*`
- **Migrations** — `0181_system_profiles.sql`, `0182_swarm_configurations.sql`, `0197_named_swarm_presets.sql`

---

## [1.0.3] — 2026-05-12

### Manual Overhaul — 46 → 58 Chapters

- **Ghost chapter removal (13 chapters)** — `campaign`, `plan-sim`, `social-hub`, `self-evolution`, `replay-sandbox`, `formal-verification`, `confidence-scoring`, `local-sandbox`, `trusted-peer`, `federated-pool`, `resource-governance`, `causal-attribution`, `explainability-dashboard` — all documented features that no longer exist in the app; removed from chapter list and body JSON
- **Nav link corrections (5 links)** — `adv-swarm`, `red-team-swarm`, `playbooks`, `unified-agent`, `p2p-bridge` all pointed at tab IDs that no longer exist; corrected to their current workspace tab targets
- **New chapters (15)** — full documentation added for every active workspace that had no manual entry:
  - **Decision Journal** — workflow archaeology, annotation, export, and training data usage
  - **AI Skill Builder** — JSON DAG design, 13-point schema validation, SHA-256 compile lock, sandbox execution, template gallery
  - **Orchestra Mode** — 4-role sequential pipeline: Researcher → Writer → Critic → Publisher
  - **Swarm Mode** — 2–20 parallel agent branches, Conductor merge, Verifier 0–100 score
  - **Execution Intelligence** — Diff, Simulate, Provenance, Confidence tools with knowledge graph and agent contracts panel
  - **Workflow Scheduler** — cron scheduling, model policy, budget caps, confidence circuit breaker
  - **Multi-App Pipeline** — chain internal workers with external apps; SHA-256 hash chain per run
  - **Folder Watchers** — file system monitor with configurable triggers and automatic pipeline dispatch
  - **Growth & Content Pipelines** — SEO articles, newsletters, LinkedIn, Twitter/X threads, email sequences
  - **Knowledge Base** — local RAG over PDFs and notes; FAISS embeddings; source-cited chat
  - **Offline Translation** — argostranslate offline engine; auto-detect; live meeting overlay mode
  - **External Apps Registry** — register desktop apps as governed workers with capability contracts
  - **Bridge Agent** — P2P compute sharing via HTTPS with TLS fingerprint pinning; relay architecture
  - **MCP Server Integration** — external MCP server registry; tool explorer; local MCP server mode
  - **OpenRouter Catalog** — 200+ model browser with search, filter, and one-click add to registry
- **Settings body** — removed ghost bullets for Campaign Center and Social Hub from the Settings chapter content
- **`TabId` type** — expanded from 10 values to 29 to cover all navigable workspace tabs

### Repository

- Fresh Git repository initialized; 44-phase build history preserved in `CHANGELOG.md`

---

## [1.0.2] — 2026-05-08

### Agent Performance Layer (23 tasks)

- **Intent Classifier** — `classify_intent` Tauri command; returns `ExecutionIntent` with task_type, complexity, and execution shape before any model is called
- **Dynamic Model Router** — `route_request` command; dispatches to best-fit model by execution mode (Fast / Quality / Local / Cost-optimized / etc.) using learned routing history
- **Execution Traces** — Full telemetry for every model call, pipeline step, and swarm branch. Three trace tables with context compression savings tracking
- **Semantic Cache** — Exact-match + 0.92-cosine-threshold semantic response deduplication; eliminates redundant model calls across sessions
- **Context Bus** — Shared operational memory broadcast across all subsystems; `get_context_bus_messages` Tauri command
- **Agent Contracts** — Typed capability declarations per agent; contract registry with enforcement at dispatch
- **Knowledge Graph** — SQLite adjacency-list graph (`add_node`, `add_edge`, `get_related_nodes`) linking all operational entities across sessions
- **Workflow Lessons** — Automated post-session reflection records; feeds learned execution and future routing decisions
- **Predictive Prewarmer** — Async background worker predicting and preloading models and KB for the next session
- **Risk Predictor** — `assess_pre_execution_risk` with Critical-level execution block; pre-run risk badge in UI
- **Task Fingerprints** — Semantic deduplication layer for repeated task patterns
- **Behavioral Profiles** — Per-user interaction pattern storage for adaptive personalization
- **Adaptive Swarm Optimizer** — Autonomous parameter proposals requiring explicit user approval before application
- **DAG Compiler** — Workflow template compilation and optimization passes
- **Model Capability Registry** — `model_performance_profiles` table; latency, context window, and cost-tier tracking per model
- **Context Compression** — Context savings recorded per trace; feeds downstream routing weight
- **Execution Intelligence Workspace** — Full UI: Execution Traces, Context Bus Viewer, Agent Contracts Panel, Knowledge Graph Explorer, Workflow Lessons Viewer, Predictive Prewarmer, Risk Predictor, Autonomous Optimizer
- **Settings — My Profile** — New settings panel wired to `SettingsWorkspace` nav

### Code Brain (AOIL Sprint — 6 tasks, Tiers 1–6)

- **Live Repo Index** — Background SQLite index of the live project state using tree-sitter parsing. Indexes `.rs`, `.tsx`, and `.ts` symbols (functions, JSX components, Tauri commands, imports, migrations). `index_repo`, `query_repo_symbols`, `get_index_status` commands. Zero network, zero LLM. `RepoIndexPanel` UI.
- **Auto Compile/Test Loop** — `run_compile_loop` detects changed file type and runs `tsc`, `cargo check`, or Playwright accordingly. Up to configurable retry limit. `CompileLoopPanel` UI.
- **Code Sprint** — Orchestrates repo index → patch → compile → invariant scan in a single atomic operation. `run_code_sprint` command.
- **Third-Party Connector Layer** — HTTPS-only connector registry with SSRF prevention, DNS rebinding protection (hostname resolution + re-validation), 1 MB response cap, and credential vault integration. `ConnectorWorkspace` UI.
- **Translation Layer** — Immutable approved logic IDs with 3-round validation protocol. 10 seed logic IDs with 30 language implementations. Append-only enforcement via DB triggers. `TranslationLayerWorkspace` UI.
- **Dynamic Role Hash Protocol** — Pre-flight role assignment for multi-agent sessions. Role library with capability tags and context window requirements. `RoleHashPanel` UI.

### Code Brain (AOIL Sprint — Prior Tiers)

- **Patch Gate** — Diff-only patch validation; rejects full-file rewrites
- **Invariant Scanner** — 13-point hard-rule enforcement (AI-1 through AI-13) per file scan
- **File Reservation** — Multi-agent write conflict prevention via claim/release protocol
- **Loop Detector** — Repetition pattern detection; emits `loop_detector:loop_detected` event

### Copilot Arbitration Bridge (Phase 44 — Sprint 2)

- **Windows UIA Adapter** — Real `IUIAutomation` / `CoInitializeEx` implementation for Windows Copilot integration; feature-flagged off by default
- **Copilot Review Badge** — React component with inline + chat review modes, A/B cohort assignment, shadow review, local confidence signal, and 👍/👎 feedback loop
- **Append-only audit trigger** — `copilot_arbitrations` table protected by `BEFORE UPDATE/DELETE` triggers; audit records are immutable

### Security

- **SSRF DNS rebinding fix** — `connector_layer.rs` now resolves all hostnames via `ToSocketAddrs` and re-validates every resolved IP against the internal-address blocklist — blocking public DNS names that point to private addresses
- **Response size cap** — All connector responses capped at 1 MB via streaming chunk accumulation

### Governance

- **ANTIGRAVITY "What More AI Can Do" section** — 21-capability table documenting every agent-callable Tauri command; required reading before agent dispatch
- **i18n audit** — `RepoIndexPanel`, `CompileLoopPanel`, `RoleHashPanel`, `CopilotReviewBadge` — all UI strings now wrapped in `useTranslation` hook

### Manual

- 8 English manual chapters added: `repo-index`, `compile-loop`, `code-sprint`, `connector-layer`, `translation-layer`, `role-hash`, `copilot-arbitration`, `agent-performance`
- 80 language stub files created (all 11 languages × 8 chapters — pending translation)

---

## [1.0.1] — 2026-05-07

### New Workspaces

- **Email Reputation Monitor** — Local-first DMARC monitoring for sending domains. Eight-tab dashboard: Overview (health score 0–100), Reports (RUA XML upload + IMAP auto-fetch), DNS (live SPF/DKIM/DMARC record lookup), Sources (IP + ASN breakdown), Auth (trend charts, failing sources, forwarding analysis), Alerts (anomaly feed), Recommendations (AI remediation plan + DNS record generator), History (AI summary archive with Save to Knowledge Base). Demo data seeding for immediate exploration. Enforcement progression planner: p=none → p=quarantine → p=reject with explicit safety gate before generating a reject record. All data stored in local SQLite — no third-party DMARC SaaS required. Port 7873.

- **Document Extractor** — 6-step AI pipeline that reads a folder of documents (PDF, DOCX, DOC, TXT) and populates a structured Excel spreadsheet. Step 1: folder scan with SHA-256 manifest. Step 2: Excel template schema ingestion. Step 3: field mapping with extraction hints per field. Step 4: AI extraction run with per-value confidence scoring (0–100 %). Step 5: colour-coded review grid (green/yellow/red) with evidence passage + page reference per cell. Step 6: Excel export with correction feedback loop stored to SQLite. Runs on local Ollama model or any selected cloud model. Port 7872.

### Manual

- **38 chapters** — Two chapters added and fully translated into all 11 languages. `email-rep`: comprehensive guide covering all 8 tabs, DMARC/SPF/DKIM concepts, IMAP setup, enforcement progression, demo data, privacy model. `doc-extractor`: full 6-step wizard walkthrough with confidence scoring, evidence panel, and correction feedback explained.

---

## [1.0.0] — 2026-05-04

**Full platform launch.** 28 workspaces, 11 languages, Monaco IDE with live module system, complete governance engine, all media generation pipelines, 160 Playwright tests — 0 failures.

### Build Workspaces

- **Chat** — Multi-model parallel streaming with shared conversation history. Chain Mode (sequential, each model sees prior), Debate Mode, Continue/Auto-continue, copy full transcript, drag-and-drop file and image attachments, multimodal vision support for Anthropic and OpenAI APIs
- **IDE (Write Code)** — Monaco Editor (VS Code engine) replacing the previous read-only viewer. Syntax highlighting for 30+ languages, minimap, find/replace, bracket colorization, cursor status bar. File tree with right-click context menu (create, rename, delete). Ctrl+S save with dirty-file indicator. Terminal with command history. Directive Inbox for non-interrupting agent messages appended to `DIRECTIVES.md`. Boot ISO button (QEMU pre-fill). Live agent module system: agents write JS panels to `ide-modules/`; modules appear as tabs without any app rebuild
- **Skill Builder** — Design, validate (13-point schema check), compile (SHA-256 hash lock), and run AI Skills. JSON DAG format with typed inputs, outputs, sandbox rules, and governance policies. Library tab with run history. Template gallery
- **Pipelines (Workflow Builder)** — Multi-step AI workflow chains with budget caps and VRAM checks. Pre-flight approval gate
- **Orchestra Mode** — Sequential 4-role pipeline: Researcher → Writer → Critic → Publisher. Run history with per-step output archive
- **Swarm Mode** — 2–20 parallel agent branches. Conductor model merges all outputs. Verifier model scores the merged result 0–100. Full run history with branch-level attribution
- **Run Intelligence** — Four sub-tools: Diff (compare any two run headers and step statuses), Simulate (cost + VRAM estimate before dispatch), Provenance (lineage graph per run), Confidence (deterministic 0–100 score with SHA-256 audit hash)
- **Scheduler** — Cron-expression scheduling with model-update policy, budget caps, per-job run history, approval gates, and a confidence-score circuit breaker that pauses jobs when quality drops
- **Unified Agent** — Natural-language command bar that routes intent to internal workers; shared asset panel; quality gate settings
- **Multi-App Pipeline** — Chain internal workers and registered external apps. Every pipeline run produces a SHA-256 hash chain. Pre-flight plan shown before any step executes
- **Red Team (Adversary)** — Deterministic security scan with zero LLM calls: prompt injection detection, CVE class pattern matching, credential exposure check, dependency risk analysis. SecurityReport saved to audit log

### Create Workspaces

- **Music Studio** — Local music generation via ACE-Step (3.5B model). Reference audio upload for style conditioning. LoRA style management. AI chat sidebar for lyrics and style collaboration. Download generated tracks
- **Voice Studio** — Vocal extraction via Mel-Band RoFormer and MDX-Net (MDX-Net architecture). Named voice profile library with reference audio. HuBERT + FAISS voice model training for real-time voice conversion
> **Legacy - removed on 2026-06-19:** The following launch-era workspace bullets are historical only and are not current application surfaces.
> - **3D Studio** — Text-to-3D and image-to-3D generation via TRELLIS, Hunyuan3D, and SPAR3D. GLB / OBJ / STL export. Three.js inline preview
> - **Game Studio** — Sprite sheets, textures, UI elements, and audio assets via local Stable Diffusion. Demo mode works without model installation
> - **Avatar Studio** — Lip-synced video from photo + audio (SadTalker / MuseTalk). Motion capture extraction from video to BVH or JSON. Idle animation generation
- **Writing Studio** — Screenplay, presentation, blog post, long-form document, and book generation. Export as DOCX, PDF, or Markdown

### Grow Workspaces

- **Knowledge Base** — Local RAG over uploaded PDFs, notes, and code. Embedding and retrieval fully on-device via argostranslate and FAISS. Chat interface with source citation
- **Translation** — Real-time text and meeting translation using argostranslate (offline after model download). Auto-detect source language. Live meeting overlay mode
- **Content & Growth** — YouTube script, SEO article, newsletter, Twitter/X thread, LinkedIn post, and email sequence generation. Multi-format repurposing from a single brief

### Platform Workspaces

- **AI Models (Model Registry)** — Unified model management. Ollama, Anthropic, OpenAI-compatible, OpenRouter, and custom endpoints. API keys stored encrypted via OS credential vault (Windows DPAPI, macOS Keychain, Linux Secret Service) with AES-256-GCM fallback. One-click connection testing. OpenRouter sync and add-to-registry
- **Bridge Agent** — P2P compute sharing via HTTPS with TLS fingerprint pinning. Local server mode + remote node registry. Strict no-NAT-traversal policy
- **MCP** — External MCP server registry (add, test, remove). Tool explorer per server. Local MCP server mode to expose More AI models to other tools
- **External Apps** — Register desktop apps as governed workers with declared capability contracts. Execution log with output paths
- **OpenRouter** — Full catalog browser with search, provider filter, and context-window display. One-click add to local registry. Masked API key management
- **Metrics** — Real-time CPU, RAM, GPU charts (Recharts). Connected Bridge peer status with latency. AI intelligence feed with model upgrade suggestions and dismiss/apply controls. Telemetry event log. Export report
- **Settings** — Governance policies, execution profiles, services API keys, social account integrations, developer context profile (GitHub), agent access tokens, simulation preferences, digital twin configuration, negotiation preferences, audit chain panel, hardware panels (vision, schema, legacy protocol, bridge, firmware revival). Learning progress tracker
- **Manual** — 36-chapter built-in user guide. Available in all 11 supported languages. Searchable, linkable, navigable by chapter

### Platform Capabilities

- **Internationalization** — Full app UI and Manual in 11 languages: English, Spanish, French, German, Chinese, Portuguese, Japanese, Korean, Arabic, Hindi, Turkish. Auto-detected from OS/browser. Manual override persisted to localStorage. Date, number, and currency formatting per locale
- **AI Spatial Awareness** — All 28 tabs report live context to the Central Brain via `reportTabContext`. Every agent system prompt includes current tab identity, available controls, and a full navigation map. Language instruction injected so agents respond in the user's language
- **Governance Engine** — ANTIGRAVITY nonce gate, local governance policy folder (`~/.more_ai/governance/`), data boundary policy with cloud-vs-local path restrictions, per-model trust profiles, and policy compliance scoring
- **IDE Module System** — Agents write JS modules (`ide-modules/*.js` + `registry.json`). Modules export `metadata` and a default `init(api)` returning a React component. Loaded via Blob URL import — no rebuild, no restart. Appear as tabs in the IDE bottom and right panels
- **Cryptographic Audit Chain** — SHA-256 hash chain of agentic decisions. EU AI Act Art. 12/13/14/17 alignment. Every pipeline run produces a traceable provenance record
- **Digital Twin Mirror** — AAS/IEC 63278 integration for industrial environments. IDE context grounded in real plant-floor hardware constraints
- **Negotiated Autonomy Protocol** — Agents can propose mid-task deal modifications. Human accepts, declines, or counters
- **Reasoning Memory Layer** — System-level operational pattern storage. Feeds the router and pre-execution simulation
- **Pre-Execution Plan Simulation** — Dry-run before multi-step operations: VRAM check, policy check, cost and time estimate, approval gate

### Security

- Full 16-point security hardening pass (SEC-1 through SEC-25)
- TLS certificate validation enforced on all outbound requests — no `danger_accept_invalid_certs` in production
- SSRF, path traversal, and command injection prevention in Rust command handlers
- API keys zeroized in memory after use (`zeroize` crate)
- Per-IP rate limiting and token usage caps on Bridge Agent
- CSP: `script-src 'self' blob:; worker-src blob: data:` (blob: required for Monaco workers and IDE module loader)

### Testing

- Playwright suite: 160 tests — 0 failures
- Coverage: workspace traversal, feature validation, smoke, regression, security/pen, guided anchor visibility

---

## [0.1.0-rc6] — 2026-04-30

**Release Candidate 6 — Full platform RC.**

Core execution engine, governance stack, multi-model parallel chat, streaming with cancel/retry, conversation history, multimodal image attachment, Bridge Agent P2P networking, Music Studio (ACE-Step), Voice Studio (Gate 13.1–13.2), GPU management, IDE file browser, and Metrics dashboard.

---

## Earlier Milestones

| Phase | Feature |
|---|---|
| Phase 43 | Full internationalization — 11 languages + Manual translation |
| Phase 42 | AI Firmware & Hardware Revival Engine (flash dump → AI firmware synthesis) |
| Phase 41 | Universal Hardware Bridge — USB/PnP monitor, capability profiles, Device Protocol Sandbox |
| Phase 40 | Legacy Protocol Bridge — RS-232/Modbus/Profibus adapters + autonomous driver synthesis |
| Phase 39 | Technical Schema Extractor — PDF/scan → register maps + protocol specs |
| Phase 38 | Multimodal Hardware Vision — photo → VLM OCR → HardwarePart |
| Phase 37 | Cryptographic Audit Chain — SHA-256 hash chain per agentic decision |
| Phase 36 | Negotiated Autonomy Protocol — bidirectional HAP mid-task deal modification |
| Phase 35 | Industrial Digital Twin Mirror — AAS/IEC 63278 integration |
| Phase 34 | Adversarial Security Swarm — deterministic red-team layer |
| Phase 33 | Pre-Execution Plan Simulation — dry-run approval gate |
| Phase 32 | Reasoning Memory Layer — system-level operational intelligence |
| Phase 31 | Multi-App Workflow Engine — governed pipeline runner |
| Phase 30 | External App Control Layer — capability contracts for desktop apps |
| Phase 29 | Unified Agent Interface — natural-language command bar |
| Phase 28 | Self-Evolution Engine — recursive IDE module injection, UI awareness layer |
| Phase 27 | Developer Context Profile — GitHub read-only scan → IDE system prompt |
| Phase 26 | Social Context Hub — read-only social ingestion → Style Profiles |
| Phase 25 | Workflow Calendar & Scheduler — cron, approval gates, circuit breaker |
| Phase 24 | Execution Intelligence — Diff, Simulate, Provenance, Confidence |
| Phase 23 | Swarm Mode — 2–20 parallel agent branches |
| Phase 22 | Connected Nodes, Intelligence Feed, Learning Pathway, Orchestra Mode |
| Phase 21 | Agent API Tokens + Runtime Performance Monitor |
| Phase 20 | Platform Maturity, RBAC-Lite, Bounded Autonomy |
| Phase 19B | MCP Server Integration |
| Phase 19 | Bridge Agent & Distributed Compute |
| Phase 18 | AI Avatar & Motion Studio |
| Phase 17 | Game & Asset Creation Studio |
| Phase 15–16 | Knowledge Base (local RAG), Real-Time Translation |
| Phase 12–14 | Skill Builder, Workflow Builder, Writing Studio |
| Phase 11 | DAG Executor, State Store, Worker Dispatch, Policy Engine |
| Phase 5 | 3D Generation Studio (TRELLIS / Hunyuan3D) |
| Phase 13 | Voice Studio — vocal extraction (Gate 13.1), HuBERT training (Gate 13.2) |
| Phase 1 | Music Studio — ACE-Step local generation |
