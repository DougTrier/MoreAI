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

Goal: DugBee and COE use the best available location context with clear confidence labels. No guessing. No wrong-location answers.

Governing rule: DugBee should never claim exact location without a trusted source. "I don't know your ZIP yet" is better than a wrong answer.

- [x] Add `LocationContextService` with ranked source resolution:
  - Saved user profile: home ZIP, city/state, timezone; highest confidence.
  - OS/browser geolocation: permission-based, includes accuracy radius.
  - Manual query override: "weather in Chicago" overrides for that request only.
  - IP fallback: city-level only, low confidence, never treated as home.
- [x] Add a shared location context type with confidence labels:
  ```ts
  { source, lat, lon, accuracyMeters, city, state, zip, timezone, confidence, verifiedAt }
  ```
- [x] Add saved location profile controls in Settings / Preferences for home ZIP, city/state, and timezone.
- [x] Add location privacy and retention rules:
  - Treat precise lat/lon, address, and home ZIP as sensitive data.
  - Store precise location only when the user explicitly saves it.
  - Default permissioned geolocation to session-only unless the user opts in.
  - Redact precise location from COE memory, logs, debug context, and exported reports unless explicitly approved.
  - Never infer or save "home" from IP fallback.
- [x] Add permission-based current location:
  - Request only when the user asks for location-dependent information.
  - Show why location is needed before requesting permission.
  - Store consent preference without silently upgrading to always-on tracking.
- [x] Add geo lookup tools to DugBee's tool layer:
  - `geo.resolve_place`: name/address to lat/lon.
  - `geo.reverse_geocode`: lat/lon to address/ZIP.
  - `geo.lookup_zip`: ZIP to city/state/timezone.
  - `geo.lookup_area_code`: area code to commonly associated region(s).
- [x] Add area-code ambiguity handling:
  - Area codes can span overlays, mobile number portability, and multiple cities.
  - DugBee must say "commonly associated with" rather than claiming a person or device is located there.
- [x] Prevent agents from asserting exact location without a trusted source. If confidence is IP-fallback only, the agent must say so naturally.
- [x] Add contract tests for source ranking, manual override, IP-fallback language, redaction, and exact-location refusal.

Completion note: Phase 14A implementation completed on 2026-06-06. Added `coeLocationContext.ts` for ranked location source resolution, confidence labels, manual request overrides, one-time OS/browser geolocation context, area-code ambiguity language, geo tool contracts, exact-location refusal, and location redaction. Added an AppData-backed Rust location profile store (`location_profile.json`) so saved ZIP/city/state/timezone live in the user's OS app-data directory rather than the project repo. Added Settings / My Profile controls for saving and clearing the location profile. DugBee now intercepts ZIP/current-location/area-code questions before shell skills or model fallback, preventing "Network Configuration" and guessed-location responses. COE memory, Rust session storage, and Debug Context capture now scrub precise coordinates, home ZIP phrases, and street addresses before those details reach memory/log attachments. Verified with `npm run test:coe-location`, `npm run test:coe-memory`, `npm run test:coe-latency`, `npm run typecheck`, `cargo check`, `npm run build`, and `git diff --check`. Build passes with existing Vite dynamic-import/chunk-size warnings.

---

## Phase 14B: Dual-Channel Agent Output And Speech Policy

Goal: Voice stays conversational. Code, diffs, tool payloads, and structured output go to the right panel. The user never hears a code dump.

Note: More AI already separates work output and chat in several places. This phase adds enforcement before anything reaches DugBee TTS.

- [x] Define two output channels formally:
  - Work channel: code, diffs, files, test output, logs, raw tool payloads, and structured data go to the IDE/panel only.
  - Speech channel: short natural-language summary goes to DugBee TTS only.
- [x] Add a speech policy filter applied to all DugBee/COE/agent responses before TTS:
  - Block code blocks, raw JSON, raw tables, file diffs, stack traces, shell output, and long logs.
  - Allow natural summaries, brief filenames/function names, and test verdicts.
  - If a response is mostly blocked content, speak only a short status such as "Done, I wrote the changes in the editor."
- [x] Add a live-tool speech guard so weather/news/location tool payloads must pass through a response composer before TTS.
- [x] Add coding speech style guidance for coding agents:
  - Summarize what is happening in plain English.
  - Do not read code aloud unless the user explicitly asks.
  - Keep spoken coding updates short unless the user asks for detail.
- [x] Add tests proving no code block, raw JSON blob, diff, stack trace, or raw tool payload can be passed to TTS.

Completed 2026-06-07:
- Added `src/lib/coeSpeechPolicy.ts` as the formal dual-channel contract and TTS filter.
- Wired `BeeStrip` and `ChatWorkspace` so full work output remains visible while DugBee/COE receives speech-safe summaries only.
- Added `npm run test:coe-speech` to prove code blocks, raw JSON, diffs, stack traces, shell output, tables, logs, and raw tool payloads cannot pass into TTS.
- Verification passed: `npm run test:coe-speech`, `npm run test:coe-voice-doc`, `npm run test:coe-latency`, `npm run typecheck`, and `npm run build`.

---

## Phase 14C: Weather, News, And Events Tools

Goal: Weather, news, and local event answers route through real-time tools, not LLM memory. Responses are natural, sourced, fresh, and low latency.

- [x] Add weather tool layer:
  - `weather.current`: conditions, temperature, feels-like, humidity, wind.
  - `weather.forecast`: per-day outlook with high/low, conditions, and precipitation.
  - `weather.precipitation_risk`: probability plus timing window.
  - Recommended first provider: Open-Meteo, because it is free and does not require an API key.
- [x] Add weather intent router:
  - "What's it like outside?" -> `weather.current`.
  - "Tomorrow?" -> `weather.forecast` day 1, using intent carryover when available.
  - "10 day outlook?" -> `weather.forecast` days 1-10.
  - "Is it going to rain?" -> `weather.precipitation_risk`.
  - "Do I need a jacket?" -> weather tool data plus human judgment layer.
- [x] Add weather response composer:
  - Turns tool output into natural language for speech and readable text for chat.
  - Never reads raw JSON, raw tables, or data dumps aloud.
  - Includes the location confidence when location is uncertain.
- [x] Add news and events tools:
  - `news.topics_today`: top headlines with source, timestamp, and URL when available.
  - `news.local_events`: events near the best available location context.
  - `news.location_search`: news for a specific place/topic.
  - If no configured provider exists, explain the missing provider instead of inventing news.
- [x] Add freshness and source labels:
  - Weather responses include observed/generated time and provider.
  - News responses include publisher/source and published timestamp.
  - If weather/news data is stale, DugBee says so naturally.
- [x] Add cache policy for low latency without stale answers:
  - Current weather cache: short TTL.
  - Forecast cache: medium TTL.
  - Geocode/ZIP cache: longer TTL.
  - News cache: short TTL with source timestamp preserved.
- [x] Add tests for current weather, tomorrow, 10-day outlook, rain risk, jacket judgment, news provider unavailable, source labels, freshness labels, and no raw JSON to TTS.

Completed 2026-06-07:
- Added `src/lib/coeLiveContextContract.ts` for deterministic weather/news/events intent routing, source/freshness labels, cache policy, and speech-safe answer composition.
- Added `src-tauri/src/commands/live_context.rs` and registered `lookup_weather_live_context` so weather comes from Open-Meteo instead of LLM memory.
- Wired `BeeStrip` to intercept weather/news/events before model fallback, use saved AppData location or one-time permissioned location, cache fresh weather answers, and refuse to invent news/events when no provider is configured.
- Added `npm run test:coe-live-context`.
- Verification passed: `npm run test:coe-live-context`, `npm run test:coe-location`, `npm run test:coe-speech`, `npm run typecheck`, `cargo check`, and `npm run build`.

---

## Phase 14D: Session Intent Carryover

Goal: Multi-turn conversations feel like one conversation. "What about tomorrow?" knows it refers to the last topic without re-stating context.

This is a small implementation with a large UX payoff.

- [ ] Pass the last 3 resolved intents as context to every DugBee/COE turn:
  ```ts
  { recentIntents: [{ tool: "weather.current", topic: "weather", locationRef: "home", resolvedAt: "..." }] }
  ```
- [ ] Add intent carryover rules:
  - "What about tomorrow?" inherits the last topic when safe.
  - "And the day after?" continues the sequence.
  - Explicit new topic clears carryover.
  - New COE session clears carryover.
  - Sensitive location carryover respects Phase 14A privacy rules.
- [ ] Support carryover for weather follow-ups, location follow-ups, coding context, news topics, and "what else?" style continuations.
- [ ] Add tests proving a three-turn weather conversation resolves correctly without re-stating the topic.
- [ ] Add tests proving explicit topic changes clear the carryover and do not leak stale location/tool context.

---

## Phase 14D.5: Push-To-Interrupt For Coding Agents

Goal: Get the coding safety valve before full voice barge-in. Stop and change direction quickly.

Build this before Phase 14E. This is simpler than full-duplex VAD, but it still needs safe cancellation across the frontend, Rust commands, model streams, and tool chains.

- [ ] Add visible "Stop / Change Direction" button in the IDE agent toolbar:
  - Appears while an agent/tool run is active.
  - Single click requests cancellation and preserves partial work.
- [ ] Add keyboard shortcut while an agent is running:
  - `Escape` or `Ctrl+.` maps to the same cancellation path.
- [ ] Add cancellation propagation:
  - Frontend marks the active run as cancellation-requested.
  - Rust/model/tool layers receive a cancellation token or safe checkpoint signal where supported.
  - Unsupported long-running actions report that cancellation will occur at the next safe checkpoint.
- [ ] On interrupt, checkpoint current partial work and ask: "Stopped. What would you like to change?"
- [ ] Support coding runs, long COE turns, and multi-step tool chains.
- [ ] Add tests proving interrupt mid-run preserves partial work, accepts a correction, and starts the next run from the correction.

---

## Phase 14E: Full-Duplex Voice Barge-In

Goal: Speak over DugBee mid-response. DugBee stops, listens, and responds to the correction.

This is the most technically complex Phase 14 item. It requires VAD running alongside TTS playback on Windows WebView2. Build all prior Phase 14 work first.

- [ ] Add Voice Activity Detection running in parallel with TTS playback:
  - Candidate: Silero VAD via ONNX or WebRTC VAD.
  - Target detection latency: under 200 ms.
- [ ] Add conversation state machine:
  ```text
  listening -> thinking -> speaking
  speaking + user_speech_detected -> stop_tts -> listening -> thinking -> responding
  coding + user_interrupt -> cancel_or_pause_at_checkpoint -> listening
  ```
- [ ] On barge-in detected:
  - Stop TTS immediately.
  - Cancel or pause active model stream when possible.
  - Send cancellation to active tools/agents.
  - Preserve partial work using the Phase 14D.5 checkpoint path.
  - Treat new speech as a correction to the interrupted intent, not as a new unrelated request.
- [ ] Add correction context format:
  ```text
  User interrupted: [what was being said]
  Correction: [new input]
  ```
- [ ] Add graceful degradation: if VAD is unavailable, fall back to Phase 14D.5 push-to-interrupt without breaking the UI.
- [ ] Add test matrix for barge-in during weather response, coding explanation, long TTS playback, and rapid repeated barge-in.

---

## Phase 14F: Documentation And User Education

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
- [ ] Add "How location, weather, news, and freshness labels work."
- [ ] Add "How speech summaries differ from work output."
- [ ] Add "How to stop or change direction during coding."
- [ ] Add screenshots after the command bar, model selector, live-context tools, and interrupt controls are implemented.

---

## Phase 14G: Guided Provider And Model Onboarding

Goal: Help non-technical users activate capabilities conversationally while keeping manual Settings as the authoritative advanced-user path.

Core principle: The user chooses the capability they want. COE explains what is missing, guides setup, validates readiness, then returns to the original task.

- [ ] Keep Settings as the canonical manual configuration surface:
  - Advanced users can still add API keys, provider URLs, local runtimes, and model paths directly.
  - COE-guided setup must write through the same Settings/provider/model store, not create a parallel configuration system.
  - Manual settings always override COE recommendations.
- [ ] Add Provider / Model Onboarding as a COE capability:
  - Detect when a requested capability is unavailable or partially configured.
  - Explain the missing requirement in plain language.
  - Offer guided setup instead of dropping the user into an unfamiliar settings page.
  - Preserve the pending user intent through setup and resume it afterward.
- [ ] Add capability readiness detection:
  - Chat providers: OpenAI, Anthropic, Google, DeepSeek, OpenRouter, Ollama, llama.cpp / BitNet.
  - Image generation providers: local image backend, OpenAI Images, Stability-style providers, ComfyUI-compatible endpoints.
  - Video generation providers: local/ComfyUI video workflows and online providers when configured.
  - Music generation providers: local music model/runtime readiness and online providers when configured.
  - Voice / TTS providers: local DugBee TTS, ASR, transcription, and voice model readiness.
- [ ] Add conversational provider setup flows:
  - "I want ChatGPT" -> explain OpenAI account/API key requirement and guide setup.
  - "I want Claude" -> explain Anthropic account/API key requirement and guide setup.
  - "I want Gemini" -> explain Google AI Studio/API key requirement and guide setup.
  - "I want image generation" -> present local and online setup choices.
  - "I want local image generation" -> inspect hardware and recommend compatible local models.
- [ ] Add guided external-page handoff:
  - Open the correct provider signup/API-key/documentation page only after user confirmation.
  - Explain what the user should expect to see on the external site.
  - Never scrape, store, or expose provider credentials from external pages.
  - Return the user to the correct More AI setup field when they are ready to paste a key.
- [ ] Add API key and provider validation:
  - Detect pasted keys only inside approved Settings/onboarding fields.
  - Validate the key against the intended provider with a low-cost or no-cost readiness check when possible.
  - Mark the capability as ready only after validation succeeds.
  - Redact keys from logs, Debug Context, COE memory, and exported reports.
- [ ] Add hardware-aware local model recommendations:
  - Inspect GPU vendor, VRAM, system RAM, CPU, disk space, OS, installed runtimes, and existing models.
  - Recommend the best local model for chat, code, image, video, music, or voice tasks.
  - Include estimated disk size, memory load, speed expectation, and quality tradeoff.
  - Do not recommend models that exceed safe hardware limits unless clearly labeled as experimental.
- [ ] Show at least three setup choices when available:
  - Recommended: best balance for this machine and task.
  - Fast / lightweight: lower resource usage or quicker first result.
  - Highest quality supported: best quality that fits within safe local or online constraints.
- [ ] Add confirmation and safety gates:
  - Require confirmation before opening external signup pages.
  - Require confirmation before saving API keys.
  - Require confirmation before downloading large models.
  - Require confirmation before spending API credits or starting paid online generation.
  - Show estimated size/cost/risk before the user commits.
- [ ] Add pending-intent continuation:
  - Store the original user goal, selected setup path, and current setup step in session memory.
  - After setup succeeds, ask whether to continue the original task.
  - If setup fails or the user cancels, explain what remains missing and offer manual Settings.
- [ ] Add user-facing readiness labels:
  - Not configured.
  - Needs key.
  - Key saved, not validated.
  - Ready.
  - Local runtime missing.
  - Model download required.
  - Provider unavailable.
- [ ] Add tests for guided onboarding:
  - Missing provider triggers guided setup instead of generic failure.
  - Manual Settings remains authoritative.
  - Pending intent survives setup and returns to the original task.
  - Hardware-aware recommendations respect VRAM/RAM/disk constraints.
  - Large downloads, key saves, external pages, and credit-spending actions require confirmation.
  - API keys and provider credentials are redacted from logs, memory, Debug Context, and reports.

## Phase 14H: COE Active At Startup — DugBee Welcome Layer

**Goal:** When More AI opens, a non-technical user is greeted by DugBee and guided into the
application conversationally. COE is active from the first second — but as a companion, not
an automation. The user never has to understand what COE, capability registries, or intent
routing are. They just understand: *helpful companion.*

**Source reference:** `C:\Users\Doug\Desktop\keep it simple and easy.txt` — full conversation
between Doug and ChatGPT capturing the vision, the success metric, the three-layer startup
architecture, and the BitNet escalation model. Read this before implementing.

**The core distinction (critical):**

> **COE Active** = context, routing, awareness, guidance — safe from first second
> **COE Acting** = delegation, automation, file creation, external actions — gated, requires intent

COE at startup is always Active. It never Acts without explicit user direction.

---

### 14H-1 — Startup Welcome Flow

- [ ] **14H-1-A** On first launch and on every startup, DugBee greets the user before they touch
  anything. Greeting fires within 1 second of the app opening (pre-warm from Phase 13 enables this).

  **First-time launch greeting:**
  ```
  Welcome to More AI.
  I'm DugBee.
  I can help you set up AI providers, build projects, create documents,
  generate images, make music, write code, or answer questions about
  anything you see on screen.

  What would you like to do today?
  [ Guided Tour ]  [ Build Something ]  [ Set Up AI ]  [ Just Explore ]
  ```

  **Returning user greeting (has prior activity):**
  ```
  Welcome back, Doug.

  You have:
  • 2 active projects
  • 1 unfinished document
  • Claude configured and ready
  • Local image generation ready

  What would you like to work on?
  ```

- [ ] **14H-1-B** The four startup buttons route to specific COE-guided flows:
  - **Guided Tour** → DugBee narrates the app tab by tab, explains what each surface does, no setup required
  - **Build Something** → DugBee asks "What are you trying to create?" then routes to the right workspace
  - **Set Up AI** → triggers Phase 14G guided provider onboarding flow
  - **Just Explore** → dismisses greeting, user browses freely; DugBee remains available in the strip

- [ ] **14H-1-C** Greeting is voice-first (spoken by DugBee TTS) and text-simultaneously displayed.
  User can respond by voice or by clicking a button. No response required — clicking anywhere
  outside the greeting dismisses it and they explore freely.

- [ ] **14H-1-D** COE remains active after greeting dismissal. It watches the screen, is available
  in the DugBee strip, and can be invoked at any time. It does not pop up uninvited again until
  the next app launch.

---

### 14H-2 — Three-Layer Startup Architecture (BitNet First Responder)

The startup brain is **not** the user's selected Talk To model. It is a two-tier system that
keeps the welcome fast, cheap, and fully offline.

**The architecture:**

```
User speaks or types
        ↓
BitNet (Reception Desk)
  - Navigation
  - "What does this button do?"
  - "Where is image generation?"
  - "How do I create a document?"
  - Guided tour narration
  - Capability discovery
  - Provider setup guidance
  - Simple factual questions from UI map + Manual
        ↓
Can BitNet answer confidently?
  YES → Answer instantly (local, offline, free, < 500ms)
  NO  → Escalate to Talk To model / COE Brain
        ↓
Full model (Specialists)
  - "Help me build a SaaS app"
  - "Review this architecture"
  - "Help me debug this Rust compile error"
  - Multi-step project planning
  - Complex reasoning and orchestration
```

**The analogy to implement against:**
- BitNet = Reception Desk
- Claude / GPT / Gemini = Specialists
- COE = Manager who routes between them

- [ ] **14H-2-A** On startup, COE Brain defaults to BitNet (local, always-available) regardless
  of the user's Talk To selection. This ensures instant response with zero API cost.

- [ ] **14H-2-B** BitNet answers from three sources only (all pre-loaded, no model inference needed
  for most answers):
  - COE UI Map (Phase 0) — full app navigation, button descriptions, surface labels
  - Manual / built-in help content — feature descriptions, how-to guides
  - Capability Registry (Phase 5B) — what each workspace can do

- [ ] **14H-2-C** Escalation trigger: if BitNet's confidence is low (response would require
  reasoning, planning, code analysis, or complex orchestration), COE silently escalates to
  the user's configured Talk To model or COE Brain. The user sees no gap — DugBee just responds.
  The user never needs to know which model answered.

- [ ] **14H-2-D** Escalation is invisible by default. Optional: show a subtle model badge in the
  DugBee strip when a heavy model is handling the turn (power users appreciate this; off by default).

---

### 14H-3 — Non-Technical User Experience Contract

These are the acceptance criteria from the design conversation. Every decision in this phase
must pass all of them.

- [ ] **14H-3-A** A user who has never heard of "Ollama", "VRAM", "quantization", "GGUF", or
  "context window" can accomplish something meaningful within their first hour.

- [ ] **14H-3-B** The user never has to learn what COE, the Capability Registry, Intent Routing,
  or the Conductor are. They are internal architecture. The user sees only: *helpful companion.*

- [ ] **14H-3-C** The greeting is conversational, not intrusive:
  - ✅ "Welcome back. You have 2 active projects. What would you like to work on?"
  - ✅ "Would you like a quick tour?"
  - ❌ "Here is a 5-minute tutorial."
  - ❌ "Let me explain every feature."
  - ❌ Any forced walkthrough that can't be skipped in one click

- [ ] **14H-3-D** The "watch, don't ask" acceptance test — run this before shipping:
  Find a non-technical user (small business owner, teacher, mechanic, artist, office worker).
  Say: *"Build something you've always wanted."* Then don't help. Watch.
  - If they say: "I didn't know where anything was, but DugBee walked me through it." → PASS
  - If they say: "I just told it what I wanted and it helped me get there." → PASS
  - If they get stuck on provider setup, model selection, or any terminology → FAIL, redesign that flow

- [ ] **14H-3-E** COE never Acts (writes files, calls APIs, generates content, executes commands)
  during the startup welcome flow without explicit user direction. Welcome is observation and
  guidance only.

---

### 14H-4 — Returning User Context

- [ ] **14H-4-A** On subsequent launches, DugBee's greeting is shorter and context-aware:
  - Shows active project names (not just counts)
  - Shows unfinished documents or sessions
  - Shows configured vs. unconfigured capability readiness
  - Offers "Continue [last task]" as the first option when a recent session exists

- [ ] **14H-4-B** "Quiet mode" option: user can opt into a silent startup (no greeting, COE still
  active in background). Accessible in Settings → DugBee → Startup Behavior.

- [ ] **14H-4-C** Greeting text and behavior should feel natural across sessions — not identical
  each time. Vary the phrasing slightly while keeping the structure consistent.

---

### 14H-5 — Tests

- [ ] Greeting fires within 1 second on fresh install (with BitNet pre-warmed by Phase 13)
- [ ] Greeting fires within 1 second on cold start (BitNet warm time < 1s for this use case)
- [ ] All four startup buttons route to the correct flows
- [ ] Returning user greeting correctly reads active projects and configured providers
- [ ] BitNet handles navigation/help questions without escalating
- [ ] Escalation to Talk To model fires for reasoning/planning requests
- [ ] COE never generates content, writes files, or calls APIs during the welcome flow
- [ ] Greeting can be dismissed in one click/tap at any point
- [ ] "Quiet mode" setting suppresses greeting without disabling COE
- [ ] API keys and provider credentials are never mentioned or logged during welcome

---

## Phase 15: Test Plan

- [ ] Add unit tests for COE state transitions.
- [ ] Add contract tests for COE Brain inherit/override/restore behavior.
- [ ] Add contract tests for location source ranking, privacy redaction, and exact-location refusal.
- [ ] Add contract tests for speech policy filtering so code blocks, raw JSON, diffs, stack traces, and raw tool payloads never reach TTS.
- [ ] Add contract tests for weather/news freshness labels, source labels, cache policy, and provider-unavailable fallbacks.
- [ ] Add contract tests for session intent carryover and stale-context clearing.
- [ ] Add contract tests for provider/model onboarding readiness detection, manual Settings precedence, credential redaction, pending-intent continuation, and confirmation gates.
- [ ] Add Playwright tests for global COE command bar across Chat, IDE, Music, WebView, Collaborate, Settings, and Manual.
- [ ] Add Playwright tests for no-mic typed COE usage.
- [ ] Add Playwright tests for IDE draft vs apply.
- [ ] Add Playwright tests for Music lyric/style drafting.
- [ ] Add Playwright tests for WebView inspect/action permission.
- [ ] Add Playwright tests for guided provider setup from Chat/COE, including key paste validation and returning to the original task.
- [ ] Add Playwright tests for stop/cancel behavior.
- [ ] Add Playwright console-clean gate that fails on `console.error`, React hook warnings, unhandled promise rejections, and runtime exceptions.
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
