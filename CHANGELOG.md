# Changelog — More AI by Trier OS

All notable changes are documented here. Versions follow [Semantic Versioning](https://semver.org/).

---

## [1.33.0] - 2026-07-01

### IDE

- **World-class IDE hardening** - refined Chat Coding and Agent Mode so users can move between chat, editor, preview, source control, and tool execution without hidden model routing surprises.
- **Model resource visibility** - added clearer local-model runtime/resource reporting so users can see CPU, RAM, VRAM, context, speed, and load-target state before judging model quality.
- **Agent context discipline** - expanded IDE context handoff so chat and tool agents start with visible workspace tools, project memory, context budget, and source-control expectations.

### Release

- **Application installer refresh** - rebuilt the More AI Application installer as the primary `1.33.0` app package while keeping Supplemental as the optional CUDA/Playwright runtime package.

## [1.10.0] - 2026-06-29

### Local Runtimes

- **CUDA-ready llama.cpp packaging** - release builds now bundle the local llama.cpp / BitNet engine folder when present, including CUDA runtime DLLs for NVIDIA systems while keeping large runtime payloads out of normal source Git.
- **GPU load routing** - local GGUF models now expose GPU/CPU/hybrid load preferences and use GPU offload by default for larger llama.cpp models when hardware supports it.
- **Model startup truthfulness** - llama.cpp loading now treats `503 Loading model` as warmup instead of immediate failure, and the UI surfaces resource-lane badges so users can see whether a model is running on GPU, CPU, or hybrid memory.

### IDE

- **Agent routing** - Agent Mode now keeps one tool-capable primary agent and moves non-tool-capable selections into Chat Coding companion roles instead of blocking the whole run.
- **Beginner model recommendation** - Granite 4.1 8B is promoted as the preferred local IDE Agent recommendation for 16 GB VRAM systems after local tool-calling validation.

### Release Safety

- **Migration byte guard** - SQL migration files are pinned to LF line endings so Windows checkouts do not mutate old SQLx migration checksums during release builds.

## [1.0.9] - 2026-06-28

### Security

- **PDF parsing hardening** - rebuilt with the vendored `lopdf` nesting guard so deeply nested PDF objects fail safely instead of risking stack exhaustion during PDF handling.
- **Release metadata** - bumped package, Tauri, Cargo, About modal, installer guidance, and offline export sample versions for the security rebuild.

---

## [1.0.8] — 2026-06-26

### Game Engine — Stability & Agent Reliability

- **Chess agent timeout** — wrapped model call in a 25-second Rust-side `tokio::time::timeout` with random-legal-move fallback; eliminates the frontend 30-second error banner when a slow model is selected for chess matches
- **Battleship pacing** — reduced per-turn model timeout from 15 seconds to 5 seconds; games now complete in a fraction of the prior time with random-shot fallback on slow models
- **CMD window suppression** — all remaining sidecar and utility spawns (`CREATE_NO_WINDOW` flag) hidden from the Windows taskbar; no stray terminal windows during normal use

### Model Selection — Auto-Start Local Servers

- **`prepare_model_server` command** — new fire-and-forget Tauri command that detects the selected model's backend (`ollama`, `llama_cpp`, `lm_studio`, `vllm`) and starts the appropriate server in a background task
- **ModelSelect hook** — selecting any local model anywhere in the app (Chat, IDE, Games, Doc Creator, Colosseum) now immediately boots the backing server; no more "connection refused" on first use after a cold start
- **Colosseum match setup** — replaced the plain native `<select>` dropdowns for agent and advisor model selection with the full `ModelSelect` component (capability badges, health indicators, search, cost tiers)

### Recording — Error Recovery

- **Sink writer failure handling** — when Windows Media Foundation fails to initialize during a recording attempt, the recorder thread now resets `RECORD_STATE.active` and emits a `recording:error` event so the UI resets immediately and a new recording can be started without restarting the app
- **StreamingToolbar** — listens for `recording:error` and resets recording UI state accordingly

### IDE Chat Coding

- **Code block extraction** — chat-only model responses (non-streaming) now have code blocks extracted and surfaced in the IDE panel, matching the behavior of streaming responses

### Doc Creator

- **Local model routing** — fixed all four provider types (Ollama, llama.cpp, LM Studio, vLLM) routing correctly through the local inference path; no-model UX cleaned up; stray HTML tags removed from generated output

### Voice / STT Normalization

- **Transcript normalization** — expanded mishearing correction dictionary: Llama, Ollama, Anthropic, DeepSeek, OpenAI, GPT, LLM, Battleship, Monopoly, Blackjack, Wordle, Mastermind now corrected from common speech-recognition variants

---

## [Unreleased — Pre-1.0.8] — 2026-05-17

### API Catalog — Curated Model Registry

- **`api_catalog` table** (`migration 0199`) — provider-agnostic reference catalog of the 27 best models across 7 providers: Anthropic, OpenAI, Google, DeepSeek, xAI, Mistral, Groq. Seeded and upserted at every app startup so pricing and ranking stay current without user action
- **Stable key resolution** — catalog materializes model entries using a `direct_key_{provider}` stable reference that survives model deletion; direct API models now auto-appear in swarm selection without manual setup
- **`api_catalog.rs`** — `seed()`, `ensure_catalog_models_for_provider()`, `get_catalog_candidates()`, and `list_api_catalog` Tauri command

### Model Score Index

- **`model_scores.db`** — separate SQLite tracking inference performance; tables: `model_runs`, `model_score_summary`, `audit_events`, `chain_checkpoints`
- **Passive run logging** — `score_store::log_run()` records duration, token counts, success flag, cost per run; fires rolling 90-day summary recalculation in background
- **Summary statistics** — p50/p95 latency, success rate, mean audit score, tokens per second, cost efficiency aggregated per model

### Code Provenance

- **`provenance.db`** — separate SQLite logging which AI model wrote which code block; tables: `code_blocks`, `block_revisions`, `chain_checkpoints`
- **Block signing** — every code block gets a SHA-256 content hash and chain signature; tamper-evident at the block level
- **Revision tracking** — `record_revision()` runs a line-by-line diff; `get_change_rate_for_catalog()` surfaces per-model revision pressure as a quality signal

### Database Maintenance

- **`db_maintenance_config` table** (`migration 0200`) — retention policy storage: 12-month rolling window for run logs, 24-month for audit events
- **`maintenance.rs`** — checkpoint-before-prune pattern preserves hash chain integrity when old rows are deleted; VACUUM after each cleanup pass; `should_run_maintenance()` auto-triggers if >30 days since last run

### Full Swarm — Provider & Model Selection Fixes

- **Direct API providers visible** — `list_configured_providers` rewritten to check key existence via engine fallback path; Anthropic, OpenAI, Google Gemini, and DeepSeek now appear as separate checkboxes in Full Swarm
- **Swarm builder uses catalog** — `build_swarm_config` sources direct-provider candidates from `api_catalog` and merges with OpenRouter candidates from the `models` table
- **Bee sound toggle** — adjacent to bee images in Chat and IDE; persisted in localStorage; default on

---

## [1.0.7] — 2026-05-16

### i18n — Full Manual Sync (58 chapters, 11 languages)

- All 10 non-English manual body files brought to parity with English: 13 deprecated ghost chapter keys removed, 20 missing chapters added with native translations
- All 11 files now have exactly 58 chapters, 0 missing, 0 extra
- `easyswarm.status.assistants` orphaned key removed from all 11 locale files
- All 22 i18n JSON files validated clean with Node.js parse check

### Quantization Badges

- Quant tier (Q4, Q5, Q6, Q8) and BitNet badges on OllamaModelPickerModal, ModelSelect dropdown, and ChatWorkspace local models table
- `isBitNet()` utility identifies 1-bit models by tag; purple-pink badge distinguishes BitNet from standard quant tiers

---

## [1.0.6] — 2026-05-15

### Chat Models Catalogue & Ollama Discovery

- **Chat Models catalogue** — `catalogue.rs` command module; curated list of recommended chat models per provider with display name, context window, and cost tier metadata
- **Ollama model discovery** — live Ollama model list fetched on picker open; models merged with catalogue data so locally-pulled models appear alongside recommendations
- **Provider type routing** — fixed local LLM routing to correctly identify Ollama, LM Studio, vLLM, and llama.cpp models by source_class
- **Pricing backfill migration** — `0198_reapply_model_pricing.sql` re-applies known pricing data for Anthropic, OpenAI, DeepSeek, xAI, Google, Groq, Mistral models

---

## [1.0.5] — 2026-05-14

### Resizable Panels

- **ResizeSizeIndicator** — fixed `position: fixed` indicator showing `{width} × {height}` during panel resize; auto-dismisses 900ms after resize stops

---

## [1.0.4] — 2026-05-13

### Easy Button & Auto-Swarm Orchestrator (Gates 1–9)

- Hardware scan → tier assignment (Elite/Pro/Standard/Lite) → task intent → optimal model download + swarm activation
- Users never see quantization names; hardware tier drives selection automatically
- 9 gates from hardware fingerprinting through swarm activation fully implemented

---

## [1.0.3] — 2026-05-10

### Intelligence Roadmap — Complete (I0–I12)

- I0 Wiring Audit: 11 disconnected stubs connected end-to-end
- I1 Intent Classifier, I2 Dynamic Router, I3 Semantic Cache, I4 Context Bus, I5 Execution Traces, I6 Knowledge Graph, I7 Workflow Lessons, I8 Predictive Prewarmer, I9 Risk Predictor, I10 Adaptive Swarm Optimizer, I11 Convergence Verification, I12 Intent Clarity Engine — all implemented and wired
- I-P2P: P2P model bar and peer model discovery integrated into the intelligence layer

---

## [1.0.2] — 2026-05-06

### Optimization Roadmap — Complete (O1–O15)

- O1 Prompt cache (semantic dedup), O2 Token budget negotiation, O3 Speculative execution, O4 Context distillation, O5 Micro-cache, O6 Sub-query cache, O7 Local hot-cache, O8 Prompt template learning, O9 Shadow swarm, O10 Execution debt tracker, O11 Cognitive load estimator, O12 Failure pattern analyzer, O13 Execution DNA, O14 Patch capsule, O15 Temporal context — all implemented
- Migrations 0268–0280

---

## [1.0.1] — 2026-05-01

### Foundation

- AI Colosseum Phase A–C: Blackjack, Wordle, Mastermind, Battleship, UNO, Monopoly, Chess game engines
- Colosseum match runner with model calibration scoring, capability cards, role badge system
- P2P Collaborate: 6-phase WebRTC + Nostr relay signaling, shared document editor
- AOIL / OMAIF governance layer integration
- Money Savings Proof ledger: historical evidence rollup, correction count from UI, free-model $0 entries
- Migration 0203

---

## [1.0.0] — 2026-04-15

### Initial Release

- 30 AI workspaces: Chat, IDE, Skill Builder, Orchestra, Swarm, Unified Agent, Scheduler, Multi-App Pipeline, Red Team, Folder Watchers, Playbooks, Music Studio, Voice Studio, Doc Creator, Doc Extractor, P2P, Knowledge Base, Translation, Growth Engine, Email Reputation, AI Models, OpenRouter, Bridge Agent, MCP, External Apps, Metrics, Settings, Manual, Morning Briefing, AI Colosseum
- 11 supported languages (full UI + 58-chapter manual): English, Spanish, French, German, Chinese, Portuguese, Japanese, Korean, Arabic, Hindi, Turkish
- Tauri 2 + React 19 + Monaco Editor + Rust async backend
- AES-256-GCM encrypted API key storage (isolated SQLite)
- SHA-256 cryptographic audit chain on every agentic decision
- Governance engine with nonce gate, policy checks, and deterministic execution contracts
- Playwright test suite (194 tests, 0 failures)
