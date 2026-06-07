# COE Roadmap Tasklist

Project: More AI by Trier OS  
Purpose: Turn COE from an app-wide toggle into a persistent, selectable, typed-and-voice Cognitive Operating Environment that can help across every surface.

## Ground Rules

- Complete tasks in order unless a later task is explicitly needed to unblock an earlier one.
- Check off each task only after implementation, verification, and a passing targeted test.
- Do not create a second voice server, second TTS port, or competing voice channel for COE.
- COE should use DugBee's existing voice channel when active, then return control to normal DugBee behavior when COE is off.
- COE must support users without microphones through a persistent text input.
- COE must have full app-scope awareness across every visible surface, panel, tab, modal, button, field, status, and action the human can see.
- COE must understand the app by human-facing labels and user language first. Backend tab IDs, component names, command names, and internal route names are implementation details only.
- COE must never act on external web pages, IDE files, OS actions, or app workflows without the correct permission mode.

## Architecture Decision

COE is not a separate assistant from DugBee. COE is the persistent operating mode that drives the DugBee interface.

Recommended model:

- DugBee = visual/voice/avatar/interface layer.
- Talk To selector = existing brain picker for DugBee voice conversations.
- COE = persistent context layer, surface router, memory/session layer, and permissioned action layer.
- COE Brain = optional override model used while COE is active.
- COE Voice = DugBee's existing TTS/audio channel.
- COE Hands = permissioned tools/adapters for IDE, Music, WebView, games, docs, and other surfaces.

When COE turns on:

- If "Use current Talk To model" is enabled, COE uses the currently selected DugBee/Talk To brain.
- If a dedicated COE Brain is configured, COE temporarily routes DugBee through that model.
- The previous DugBee/Talk To selection is stored.
- The global COE command bar becomes active.

When COE turns off:

- COE session state closes.
- DugBee returns to its previous Talk To model and normal behavior.
- COE-specific context/action permissions are disabled.

## Existing Foundation Already Present

- [x] COE toggle exists in the global header.
- [x] COE active state persists through `localStorage` as `coe_active`.
- [x] COE active tab context is synced from React to Rust through `coe_set_active_tab`.
- [x] COE session ID lifecycle exists through `coe_start_session` and `coe_clear_session`.
- [x] COE conversation history exists through `coe_turns`.
- [x] COE context prefix exists through `build_brain_input_prefix`.
- [x] COE visual pointer support exists through `[POINT: selector]` and `AiCursor`.
- [x] DugBee already has a Talk To model selector.
- [x] DugBee can route voice input into Chat through `bee:send-to-chat`.
- [x] Chat already treats DugBee as the voice/routing layer and prevents selected models from saying "I am not DugBee."
- [x] AI WebView emits a COE web navigation event when COE is active.

## Phase 0: Build The Human-Facing App Awareness Map

- [x] Create a canonical COE UI map that describes the full app exactly as a human sees it.
- [x] Inventory every top-level category, tab, sub-tab, sidebar, modal, toolbar, button, input, status chip, dropdown, and major workspace panel.
- [x] Store human-facing labels, synonyms, aliases, and common user phrases for every surface and action.
- [x] Map human labels to backend tab IDs, component IDs, Tauri commands, DOM selectors, and action handlers without exposing those internal names to the user.
- [x] Include visible state in the map: selected tab, disabled buttons, selected model, server status, connection status, active file, current mode, and error banners.
- [x] Include "what the user probably means" aliases. Example: "internet page," "browser," "web page," and "AI WebView" should resolve to the same visible surface when appropriate.
- [x] Include common app-name aliases. Example: "ChatGPT," "Chat GTP," "OpenAI model," and "GPT" should resolve safely to the relevant user-visible model/provider choices.
- [x] Include surface-specific help text so COE can explain what each button does in plain English.
- [x] Include safe action metadata for every action: Ask-only, Guide, Draft, Do-with-confirmation, or blocked.
- [x] Add a COE command to answer "What am I looking at?" using the human-facing UI map.
- [x] Add a COE command to answer "What can I do here?" using the current visible surface.
- [x] Add a COE command to answer "Where is [human phrase]?" and visually point to the matching UI.
- [x] Add Playwright coverage that walks the app and verifies the COE UI map covers all visible navigation surfaces.
- [x] Add a contract test that fails if a visible nav tab/button is added without a COE UI map entry.
- [x] Add a contract test that fails if COE responds with backend-only names for user-facing navigation guidance.

Phase 0 completion note, 2026-06-06: the human-facing UI map now covers all 38 App `TabId` surfaces, the 24 visible top navigation surfaces, persistent global app chrome controls, surface/control aliases, visible-state signals, safety metadata, point targets, component/action references, and real Tauri command mappings where the app shell invokes them. Contract coverage fails if a new App tab lacks COE map coverage, if required global controls are missing, if ChatGPT/GPT/common web aliases stop resolving safely, or if backend-only route names leak into user-facing navigation guidance. Playwright coverage walks the visible navigation surfaces against the COE map.

## Phase 1: Make The COE Promise Match The UI

- [x] Update the COE info modal copy so it clearly says COE can be used by voice or typing.
- [x] Add a short "COE is powered by DugBee's voice channel" explanation.
- [x] Add a short "Choose who COE is" explanation that points to the Talk To / COE Brain selector.
- [x] Add a permission summary explaining Ask, Guide, Draft, Do, and Play modes.
- [x] Add a tooltip to the COE button explaining whether COE is inheriting DugBee's current brain or using a dedicated COE Brain.
- [x] Add Playwright coverage for the updated COE modal text and active/off states.

Phase 1 completion note, 2026-06-06: the COE info modal now explains voice and typed use, DugBee as the communication channel, Talk To inheritance, dedicated COE Brain override, and Ask/Guide/Draft/Do/Play permission modes. The COE toggle tooltip now reports COE off/on state and current COE Brain behavior. Playwright coverage verifies the modal text plus active/off toggle state.

## Phase 2: Add The Persistent COE Command Bar

- [x] Use the unused global header area as a persistent COE command bar.
- [x] Show the command bar only when COE is active, or show a compact inactive prompt that can turn COE on.
- [x] Placeholder text: "Ask COE about this screen..."
- [x] Support `Enter` to submit and `Shift+Enter` for multiline text.
- [x] Add a small mode selector: Ask, Guide, Draft, Do, Play.
- [x] Add a current context chip, such as `Context: Collaborate / P2P`.
- [x] Add an expand button that opens full COE conversation history.
- [x] Add a keyboard shortcut for focusing the COE command bar.
- [x] Add a no-mic acceptance test proving typed COE input works with the microphone disabled.
- [x] Add Playwright coverage for focus, typing, submit, multiline input, and context chip updates.

Completion note: Phase 2 completed on 2026-06-06. Verified with `npm run typecheck`, `npm run test:coe-ui-map`, focused `npm run e2e -- e2e/coe-awareness.spec.ts`, and full `npm run e2e` (`210 passed`, `6 skipped`).

## Phase 3: Define "Who COE Is"

- [x] Add COE Brain settings using the existing Talk To model list as the source of truth.
- [x] Support all current Talk To source types: DugBee local skills, BitNet, Ollama/local models, API providers, catalog models, and desktop/CLI bridge entries.
- [x] Add setting: "Use current Talk To model for COE" as the default.
- [x] Add setting: "Use dedicated COE Brain" for users who want COE to stay on a specific model.
- [x] Persist COE Brain selection separately from normal DugBee Talk To selection.
- [x] On COE enable, store the previous DugBee Talk To selection.
- [x] On COE disable, restore the previous DugBee Talk To selection when COE used a dedicated override.
- [x] Add clear UI state showing "COE Brain: [model]" and "DugBee Voice: active."
- [x] Add a fallback when the selected COE Brain is unavailable: show an error and offer DugBee local skills or another available model.
- [ ] Add Playwright coverage for inherit mode, dedicated model mode, restore-on-disable, and unavailable model fallback.

Completion note: Phase 3 implementation completed on 2026-06-06. Verified with `npm run typecheck`, `npm run test:coe-ui-map`, and `npm run build`. Playwright coverage is intentionally deferred until the end of the COE roadmap per user direction.

## Phase 4: Unify Typed COE And Voice COE Routing

- [x] Route typed COE command bar input through the same brain path used by DugBee voice, not a separate one-off chat path.
- [x] Preserve COE active tab context in both typed and voice turns.
- [x] Log typed COE turns into the same COE session history as voice turns.
- [x] Ensure typed COE responses can optionally be spoken by DugBee TTS.
- [x] Add a "Speak COE replies" toggle.
- [x] Add a "silent typed mode" path for users who want text-only COE.
- [x] Ensure wake words like "DugBee" and "COE" are stripped before sending to models.
- [x] Ensure selected models never correct the user for calling the interface DugBee, Duckbee, the bee, or COE.
- [ ] Add Playwright coverage for typed route, voice route simulation, history logging, and spoken/silent mode toggles.

Completion note: Phase 4 implementation completed on 2026-06-06. Verified with `npm run typecheck`, `cargo check`, `npm run test:coe-ui-map`, and `npm run build`. Playwright coverage is intentionally deferred until the end of the COE roadmap per user direction.

## Phase 5: Add COE Surface Adapter Contract

- [x] Define a shared `CoeSurfaceContext` contract for every workspace.
- [x] Include fields for active tab, surface ID, selected item/file, user selection, safe summary, available actions, permission requirements, and last error.
- [x] Define a shared `CoeSurfaceAction` contract for actions COE can request.
- [x] Define action results with status: success, needs_approval, blocked, unavailable, failed.
- [x] Add a registry where surfaces can register context providers and action handlers.
- [x] Add guardrails so unregistered surfaces degrade to Ask/Guide only.
- [x] Add tests proving unknown surfaces do not crash COE.

Completion note: Phase 5 implementation completed on 2026-06-06. Verified with `npm run typecheck`, `npm run test:coe-ui-map`, `npm run test:coe-surface-contract`, and `npm run build`. Playwright coverage is intentionally deferred until the end of the COE roadmap per user direction.

## Phase 5B: Add COE Capability Registry And Delegation Broker

- [x] Define a shared `CoeCapability` contract for specialist agents, tools, and workspaces.
- [x] Each capability must advertise a human-facing name, aliases, task types, required inputs, output types, permission level, availability state, and safe failure message.
- [x] Register capabilities for image generation, video generation, document creation, transcription, code editing, project audit, web browsing, music creation, voice work, and OS actions as they become available.
- [x] Let COE classify a user request into one of three paths: answer directly, delegate to a known capability, or explain that no safe capability is available.
- [x] When COE delegates, preserve the original user intent, active surface context, selected model/brain, and permission mode.
- [x] Require confirmation before delegated actions that create files, spend API credits, run generation jobs, launch external apps, call OS actions, or change project state.
- [x] Add a capability handoff result format so specialist agents report progress, completion, failure, partial output, and next needed user decision back to COE.
- [x] Add a visible "COE handed this to [agent/tool]" status so the user understands who is doing the work.
- [x] Add fallback behavior when the preferred specialist is unavailable: offer another registered capability or explain exactly what is missing.
- [x] Add tests proving an image/video request routes to a specialist capability instead of failing as "COE cannot do that."
- [x] Add tests proving unavailable capabilities fail safely without fake success.

Completion note: Phase 5B implementation completed on 2026-06-06. Verified with `npm run typecheck`, `npm run test:coe-ui-map`, `npm run test:coe-surface-contract`, `npm run test:coe-capabilities`, and `npm run build`. Playwright coverage is intentionally deferred until the end of the COE roadmap per user direction.

## Phase 6: IDE / Monaco COE Capabilities

- [x] Feed active file, cursor line, selected text, diagnostics, running agent state, and last agent summary into COE context.
- [x] Let COE answer questions about the current file and editor state.
- [x] Let COE draft code changes without applying them.
- [x] Let COE create patch proposals using the existing IDE patch/agent approval path.
- [x] Let COE run audits through the IDE agent workflow without failing halfway from missing context.
- [x] Add clear confirmation before COE writes files, runs shell commands, or changes project state.
- [x] Add "COE, audit this project" acceptance flow with progress, resumability, and final report.
- [x] Add "COE, fix this error" flow that uses the current file/error context.
- [x] Add contract tests for Monaco context capture, patch proposal, no-write Ask mode, and approval-required Do mode; Playwright coverage is deferred to the end-of-roadmap sweep.

Completion note: Phase 6 implementation completed on 2026-06-06. The IDE now registers a COE surface adapter, feeds active file/cursor/selection/Monaco diagnostics/agent state/last agent summary into COE context, prepares no-write Ask/Draft/Patch prompts, routes "COE, audit this project" and "COE, fix this error" handoffs into the existing IDE chat/agent approval lanes, disables write mode and command auto-approval by default, and shows a visible COE IDE handoff banner before the user runs anything. Verified with `npm run typecheck`, `npm run test:coe-ui-map`, `npm run test:coe-surface-contract`, `npm run test:coe-capabilities`, `npm run test:coe-ide`, `node scripts\test_ide_agent_audit_contract.cjs`, and `npm run build`. Playwright coverage is intentionally deferred until the end of the COE roadmap per user direction.

## Phase 7: Music COE Capabilities

- [x] Feed current Music workspace state into COE: lyrics, prompt, style, genre chips, vocal settings, quality, title, and server state.
- [x] Let COE write lyrics into the lyrics field in Draft mode.
- [x] Let COE suggest genres, style prompts, arrangement ideas, and song titles.
- [x] Let COE revise existing lyrics while preserving user intent.
- [x] Let COE explain why music generation failed when the backend is offline.
- [x] Require confirmation before starting generation or overwriting user text.
- [x] Add contract coverage for lyric drafting, style suggestion, safe overwrite prompt, and backend-offline guidance; Playwright coverage is deferred to the end-of-roadmap sweep.

Completion note: Phase 7 implementation completed on 2026-06-06. Music Studio now registers a COE surface adapter, feeds lyrics/prompt/styles/genre chips/vocal mode/quality/title/BPM/key/duration/guidance/model/cache/sound-style/voice-profile/engine/create/library state into COE context, prepares safe Music draft prompts from COE handoffs, supports guarded lyric/style/title draft actions, explains backend/engine failure state without starting generation, blocks COE generation until explicit confirmation, and protects existing Lyrics/Styles/Title text with a visible COE confirmation banner before replacement. Existing Lyrics AI copy buttons and Genre quick-fill now use the same overwrite guardrail. Verified with `npm run typecheck`, `npm run test:coe-ui-map`, `npm run test:coe-surface-contract`, `npm run test:coe-capabilities`, `npm run test:coe-ide`, `npm run test:coe-music`, and `npm run build`. Playwright coverage is intentionally deferred until the end of the COE roadmap per user direction.

## Phase 8: Voice, Transcription, And Document COE Capabilities

- [x] Let COE transcribe dictated text and save it as a document.
- [x] Let COE clean up dictated text into notes, emails, lyrics, scripts, or documentation.
- [x] Add slow dictation/spelling mode for DugBee voice output.
- [x] Detect user intents like "spell that," "how do you spell," "read that slowly," "dictate this," and "say it letter by letter."
- [x] When spelling, speak letters slowly with clear pauses and optional phonetic hints.
- [x] When dictating words, phone numbers, addresses, URLs, commands, file paths, or code, slow the TTS rate and chunk output so a human can write/type it.
- [x] Add controls for "Normal," "Slow," and "Dictation" speaking speed.
- [x] Make slow/dictation mode apply to any model or agent speaking through DugBee, including COE, Chat spokesperson, IDE agents, and document agents.
- [x] Add "save as document" flow that asks for filename and format.
- [x] Route document-writing tasks to Doc Creator or a governed document-save command.
- [x] Add explicit confirmation before writing files.
- [x] Add Playwright/contract tests for text transcription input, cleanup, slow spelling output mode, dictation speed selection, and save-request approval; Playwright coverage is deferred to the end-of-roadmap sweep.

## Phase 9: WebView And Pop-Out Web Surface COE

- [x] Define whether the pop-out WebView runs in the same renderer context, a separate Tauri window, or a webview bridge context.
- [x] Add a mini COE dock or floating COE button inside the pop-out WebView.
- [x] Send safe page context back to the main COE layer: URL, title, navigation state, and user-approved selected text.
- [x] Add explicit permission prompt: "Let COE inspect this page?"
- [x] Add separate explicit permission prompt: "Let COE act on this page?"
- [x] Never inspect password fields, payment fields, private form fields, or hidden DOM by default.
- [x] Block COE action on sensitive pages unless the user explicitly approves.
- [x] Let COE summarize the visible page when inspection is approved.
- [x] Let COE guide the user visually in WebView using pointer/highlight overlays.
- [x] Let COE draft form text without typing it until the user confirms.
- [x] Add Playwright/contract coverage for pop-out context, inspect permission, action permission, sensitive field blocking, and no-permission fallback; Playwright coverage is deferred to the end-of-roadmap sweep.

Completion note: Phase 9 implementation completed on 2026-06-06. AI WebView now registers a COE surface adapter, defines the pop-out as a separate Tauri WebView2 bridge context, injects a status-only COE dock into the detached pop-out, exposes a visible main WebView COE permission dock, sends safe URL/title/navigation/permission/approved-selection context back through `coe:web_context`, requires separate inspect and action approvals, resets page-scoped permissions on navigation, filters hidden DOM and sensitive form fields from WebView inspection paths, blocks page actions until explicit approval, prepares visible-page summary prompts only after inspect approval, shows a non-clicking guide overlay, and drafts form text inside More AI without typing into the external page. Verified with `npm run test:coe-webview`, `npm run test:coe-ui-map`, `npm run test:coe-capabilities`, `npm run test:coe-surface-contract`, `npm run typecheck`, `cargo check`, and `npm run build`. Playwright coverage is intentionally deferred until the end of the COE roadmap per user direction.

## Phase 10: Games And Play Mode

- [x] Define a Play mode contract separate from productivity actions.
- [x] Let COE act as opponent, teammate, coach, narrator, or rules explainer.
- [x] Add per-game state adapters rather than letting COE infer state from raw screen text.
- [x] Add "COE can play but not spend money, install files, or change settings" guardrails.
- [x] Add turn-taking rules so COE does not interrupt or move out of turn.
- [x] Add Playwright/contract tests for starting Play mode, switching roles, and stopping Play mode; Playwright coverage is deferred to the end-of-roadmap sweep.

Completion note: Phase 10 implementation completed on 2026-06-06. AI Colosseum now has a dedicated COE Play mode contract, visible Play dock, role selector for opponent/teammate/coach/narrator/rules explainer, surface adapter registration, capability routing for `game_play`, safe `coe:play_context` emission, per-game public-state adapters for Blackjack, Wordle, Mastermind, Battleship, UNO, Monopoly, Chess, and generic plugins, hidden-state redaction for targets/secrets/decks/opponent hands, real-money/install/settings guardrails, and legal-turn policy checks before any game move can be submitted. Verified with `npm run test:coe-play`, `npm run test:coe-capabilities`, `npm run test:coe-ui-map`, `npm run test:coe-surface-contract`, `npm run typecheck`, and `npm run build`. Playwright remains deferred until the end-of-roadmap sweep per user direction.

## Phase 11: Permission Modes And Safety

- [x] Implement mode semantics:
  - Ask: answer only.
  - Guide: answer plus highlight UI.
  - Draft: prepare text/code/actions without applying.
  - Do: act only after required confirmation.
  - Play: game interaction only.
- [x] Surface the current permission mode in the COE command bar.
- [x] Add per-surface permission caps. Example: WebView defaults to Ask/Guide until inspection is approved.
- [x] Add per-action audit entries for Do mode.
- [x] Add confirmation prompts for file writes, shell commands, web actions, generation starts, external app calls, and OS actions.
- [x] Add a panic/stop button that cancels current COE action.
- [x] Add tests proving blocked actions are blocked and reported clearly.

Completion note: Phase 11 implementation completed on 2026-06-06. COE permission behavior now has a shared mode contract for Ask, Guide, Draft, Do, and Play; capability handoffs are blocked when the selected mode is too low; AI WebView caps remain Ask/Guide until inspect approval, Draft after inspect approval, and Do only after action approval; Do-mode surface actions emit audit entries; risky delegated handoffs require explicit confirmation prompts; and the command bar exposes the current mode plus a Stop COE Action panic signal. Verified with `npm run test:coe-permissions`, `npm run test:coe-surface-contract`, `npm run test:coe-capabilities`, `npm run test:coe-webview`, `npm run test:coe-play`, `npm run test:coe-ui-map`, `npm run typecheck`, and `npm run build`. Build passes with existing Vite dynamic-import/chunk-size warnings.

## Phase 12: COE Memory, History, And Continuity

- [x] Show COE session history in a compact expandable panel.
- [x] Preserve enough cross-tab history for continuity without leaking sensitive surface data.
- [x] Add "What did we talk about?" recall for typed COE and voice COE.
- [x] Add "forget this session" action.
- [x] Add project-scoped memory option only with user approval.
- [x] Add memory redaction for credentials, API keys, passwords, payment data, and private fields.
- [x] Add tests for session history, forget session, redaction, and cross-tab continuity.

Completion note: Phase 12 implementation completed on 2026-06-06. COE now has a compact command-bar session memory panel backed by the shared `coe_turns` store, redacted frontend session summaries, explicit Refresh/Forget Session controls, and a project-scoped memory approval toggle that is off by default. Typed COE and voice COE now answer recall requests such as "What did we talk about?" deterministically from the same sanitized session history. Backend COE session logging now redacts API keys, bearer tokens, passwords, payment-like data, private fields, and local user paths before storage/return, and normalizes `bee` turns to assistant-compatible rows. Verified with `npm run test:coe-memory`, `npm run test:coe-permissions`, `npm run test:coe-surface-contract`, `npm run test:coe-capabilities`, `npm run test:coe-voice-doc`, `npm run typecheck`, `cargo check`, and `npm run build`. Build passes with existing Vite dynamic-import/chunk-size warnings.

## Phase 13: Performance And Latency

- [x] Use a small local router model or deterministic router for simple COE commands when possible.
- [x] Pre-warm the active COE Brain when COE turns on.
- [x] Show "starting local model" state when BitNet/Ollama needs to boot.
- [x] Stream the first useful text response quickly.
- [x] Start TTS after the first complete sentence instead of waiting for the entire response.
- [x] Add cancellation for long COE turns.
- [x] Add metrics for time to first text, time to first audio, total latency, and model startup time.
- [x] Add tests or telemetry assertions for no-hang behavior.

Completion note: Phase 13 implementation completed on 2026-06-06. COE now has a deterministic fast-path classifier for navigation, recall, voice/document, screen-awareness, and echo requests; prewarms the selected COE Brain when COE turns on; shows local-model startup state for BitNet/Ollama-style brains; carries latency turn metadata through BeeStrip and ChatWorkspace; records time-to-first-text, time-to-first-audio, total latency, and model startup events; cancels active COE turns through the existing panic-stop event; and keeps early sentence streaming connected to DugBee TTS. Verified with `npm run test:coe-latency`, `npm run test:coe-memory`, `npm run test:coe-permissions`, `npm run test:coe-voice-doc`, `npm run test:coe-capabilities`, `npm run test:coe-surface-contract`, `npm run typecheck`, and `npm run build`. Build passes with existing Vite dynamic-import/chunk-size warnings.

---

## Phase 14A: Location And Live Context

**Goal:** DugBee and COE always know where the user is, with confidence labels. No guessing. No wrong-location answers.

*Governing rule: DugBee should never claim exact location without a trusted source. "I don't know your ZIP yet" is better than a wrong answer.*

- [ ] **14A-1** Add `LocationContextService` with ranked source resolution:
  1. Saved user profile (home ZIP, city/state, timezone) — highest confidence
  2. OS/browser geolocation (with accuracy radius) — permission-based
  3. Manual query override ("weather in Chicago" → overrides for that request only)
  4. IP fallback — city-level only, marked low confidence
- [ ] **14A-2** Location context type with confidence labels:
  ```ts
  { source, lat, lon, accuracyMeters, city, state, zip, timezone, verifiedAt }
  ```
- [ ] **14A-3** Saved location profile in Settings → Preferences
  - Home ZIP, city/state, timezone — user-entered, highest trust
  - DugBee reads this before any geolocation attempt
- [ ] **14A-4** Permission-based current location (OS geolocation API)
  - Request only when user asks for location-dependent info
  - Store consent preference; do not re-request every session
- [ ] **14A-5** Add geo lookup tools to DugBee's tool layer:
  - `geo.resolve_place` — name/address → lat/lon
  - `geo.reverse_geocode` — lat/lon → address/ZIP
  - `geo.lookup_zip` — ZIP → city/state/timezone
  - `geo.lookup_area_code` — area code → region(s)
- [ ] **14A-6** Prevent agents from asserting exact location without a trusted source. If confidence is IP-fallback only, the agent must say so naturally.

---

## Phase 14B: Weather, News, And Events Tools

**Goal:** Weather, news, and local event answers route through real-time tools, not LLM memory. Responses are natural, not raw JSON.

- [ ] **14B-1** Weather tool layer (routes to a real weather API — Open-Meteo recommended, free, no key):
  - `weather.current` → conditions, temperature, feels-like, humidity, wind
  - `weather.forecast` → per-day outlook (high/low, conditions, precipitation)
  - `weather.precipitation_risk` → probability + timing window
- [ ] **14B-2** Weather intent router — maps natural language to tool:
  - "What's it like outside?" → `weather.current`
  - "Tomorrow?" → `weather.forecast` day 1
  - "10 day outlook?" → `weather.forecast` days 1-10
  - "Is it going to rain?" → `weather.precipitation_risk`
  - "Do I need a jacket?" → `weather.current` + human judgment layer
- [ ] **14B-3** Weather response composer — turns tool output into natural speech:
  - Input: `{ temp: 44, conditions: "light_rain", precip_tonight: 0.78 }`
  - Output: *"It's chilly and damp right now, around 44 degrees, with light rain expected off and on through the evening. I'd grab a jacket, especially if you'll be out after sunset."*
  - Never reads raw JSON or data tables aloud
- [ ] **14B-4** News tools:
  - `news.topics_today` → top headlines, with source and timestamp
  - `news.local_events` → events near user location
  - `news.location_search` → news for a specific place/topic
- [ ] **14B-5** Freshness labels on all live-data responses. If data is > 30 min old, DugBee says so.

---

## Phase 14C: Dual-Channel Agent Output + Speech Policy

**Goal:** Voice stays conversational. Code, diffs, and structured output go to the right panel. The user never hears a code dump.

*Note: More AI already separates work output (code panel) and chat. This phase adds the enforcement layer — the filter that prevents code from ever reaching the TTS pipeline.*

- [ ] **14C-1** Define two output channels formally:
  - **Work channel**: code, diffs, files, test output, structured data → IDE/panel only
  - **Speech channel**: short natural-language summary → DugBee TTS only
- [ ] **14C-2** Speech policy filter — applied to all agent responses before TTS:
  - Block: code blocks (triple-backtick), raw JSON, file diffs, stack traces
  - Allow: natural language summaries, filenames and function names (briefly), test result verdicts
  - If a response is all code → speak only: *"Done — I've written the changes."*
- [ ] **14C-3** Coding speech style guide (injected into agent system prompt when coding):
  - *"I found the issue in the weather router. I'm changing the intent match so 'tomorrow' and 'rain' go to forecast tools."* — not the code itself
  - Keep coding speech short unless the user asks for detail
  - Summarize, don't recite
- [ ] **14C-4** Tests: assert that no code block, JSON blob, or diff is passed to TTS. Regression guard.

---

## Phase 14D: Session Intent Carryover

**Goal:** Multi-turn conversations feel like one conversation. "What about tomorrow?" knows it refers to the last topic without re-stating context.

*This is the cheapest improvement that makes everything feel 10x smarter.*

- [ ] **14D-1** Pass last 3 resolved intents as context to every DugBee turn:
  ```ts
  { recentIntents: [{ tool: "weather.current", location: "home", resolvedAt: ... }] }
  ```
- [ ] **14D-2** Intent carryover rules:
  - "What about tomorrow?" → inherit last topic (weather → `weather.forecast`)
  - "And the day after?" → continue sequence
  - Explicit new topic → clear carryover
  - New COE session → clear carryover
- [ ] **14D-3** Works for: weather follow-ups, location follow-ups, coding context ("that function" → last edited function), news topics ("what else?" → next headline)
- [ ] **14D-4** Test: three-turn weather conversation resolves correctly without re-stating the topic each time

---

## Phase 14D.5: Push-To-Interrupt For Coding Agents

**Goal:** Get the coding safety valve before full voice barge-in. Stop and change direction instantly.

*This is 20 lines of Rust. Build it before Phase 14E (full VAD barge-in).*

- [ ] **14D5-1** Add visible **Stop / Change Direction** button in IDE agent toolbar
  - Appears while agent is actively running
  - Single click: cancels the active agent/tool run, preserves partial work
- [ ] **14D5-2** Keyboard shortcut: `Escape` or `Ctrl+.` while agent is running → same as clicking Stop
- [ ] **14D5-3** On interrupt: emit CancellationToken to the active agent, checkpoint current partial work, ask:
  *"Stopped. What would you like to change?"* — prompt restores, user types or speaks the correction
- [ ] **14D5-4** Works for: coding runs, long COE turns, multi-step tool chains
- [ ] **14D5-5** Test: interrupt mid-run → partial work preserved → correction accepted → new run starts from correction

---

## Phase 14E: Full-Duplex Voice Barge-In (VAD)

**Goal:** Speak over DugBee mid-response. DugBee stops, listens, and responds to the correction.

*This is the most technically complex phase. It requires VAD running simultaneously with TTS output on Windows WebView2. Build all prior phases first.*

- [ ] **14E-1** Add Voice Activity Detection (VAD) running in parallel with TTS playback
  - Recommended: Silero VAD (lightweight, runs in browser via ONNX) or WebRTC VAD
  - Target: < 200ms detection latency
- [ ] **14E-2** Conversation state machine:
  ```
  listening → thinking → speaking
  speaking + user_speech_detected → stop_tts → listening → thinking → responding
  coding + user_interrupt → cancel_or_pause_at_checkpoint → listening
  ```
- [ ] **14E-3** On barge-in detected:
  - Stop TTS immediately (kill current audio)
  - Cancel or pause active model stream
  - Send CancellationToken to active tools/agents
  - Preserve partial work (same checkpoint as 14D5-3)
  - Treat new speech as a correction to the interrupted intent, not a new unrelated request
- [ ] **14E-4** Correction context: pass interrupted response + correction as a pair to the model:
  *"User interrupted: [what was being said]. Correction: [new input]."*
- [ ] **14E-5** Test matrix: barge-in during weather response, barge-in during coding explanation, barge-in during TTS playback of long paragraph, rapid repeated barge-in
- [ ] **14E-6** Graceful degradation: if VAD is unavailable (hardware, permission), fall back to Phase 14D5 push-to-interrupt — do not break the UI

---

## Phase 14: Documentation And User Education

- [ ] Update the Manual with "What is COE?"
- [ ] Add "COE vs DugBee" explanation:
  - DugBee is the voice/avatar/interface.
  - COE is the persistent operating environment.
  - The selected model is the brain speaking through DugBee.
- [ ] Add "How to use COE without a microphone."
- [ ] Add "How to choose who COE is."
- [ ] Add "How COE works in IDE."
- [ ] Add "How COE works in WebView and pop-outs."
- [ ] Add "How COE permissions protect you."
- [ ] Add screenshots after the command bar and model selector are implemented.

## Phase 15: Test Plan

- [ ] Add unit tests for COE state transitions.
- [ ] Add contract tests for COE Brain inherit/override/restore behavior.
- [ ] Add Playwright tests for global COE command bar across Chat, IDE, Music, WebView, Collaborate, Settings, and Manual.
- [ ] Add Playwright tests for no-mic typed COE usage.
- [ ] Add Playwright tests for IDE draft vs apply.
- [ ] Add Playwright tests for Music lyric/style drafting.
- [ ] Add Playwright tests for WebView inspect/action permission.
- [ ] Add Playwright tests for stop/cancel behavior.
- [ ] Add final Playwright report PDF to `docs` after the green run.

## First Vertical Slice Recommendation

Complete these first before broadening COE:

- [x] Phase 1: Update promise/UI copy.
- [x] Phase 2: Add persistent typed COE command bar.
- [x] Phase 3: Implement COE Brain inherit/override/restore.
- [x] Phase 4: Route typed COE through the existing DugBee brain path.
- [x] Phase 5B: Add COE capability registry and delegation broker.
- [x] Phase 6: Add one IDE Ask/Draft flow.
- [x] Phase 7: Add one Music lyric Draft flow.
- [x] Phase 8: Voice, transcription, and document COE capabilities.
- [ ] Phase 15: Add Playwright coverage and save the final report PDF in `docs`.

This proves the core idea: one persistent COE companion, one DugBee voice/interface channel, selectable intelligence, typed fallback, context awareness, safe surface-specific help, and delegation to the right specialist when COE should not perform the task directly.
