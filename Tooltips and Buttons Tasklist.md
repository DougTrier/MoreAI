# Tooltips & Buttons Tasklist
## Polish Pass — Navigation Awareness, Tooltips, Agent Knowledge, Creator Info

> **Goal:** Every button and tab has a tooltip. Every agent in the app knows the full navigation
> map, how to get anywhere, and what every surface does. The app's Manual and creator identity
> (Doug Trier / Trier OS) are baked into agent knowledge. Polish items flagged for discussion
> before any removal or change.
>
> **Rule:** Items marked 🗣️ DISCUSS require a conversation before implementation.

---

## STATUS KEY
- `[ ]` Not started
- `[~]` In progress
- `[x]` Complete
- `🗣️` Discuss before touching

---

---

## SECTION 1 — Master Navigation Map (Agent Knowledge)

**Problem:** Agents have no knowledge of the app's tab structure. When a user says "take me to AI
WebView," the agent thinks it doesn't exist. The fix is a permanent navigation map injected into
every agent system prompt.

### 1-A — Navigation Map Constant

- [x] **1-A-1** ~~Create `src/lib/appNavMap.ts`~~ Updated `src/lib/uiMap.ts` — the existing nav map file. Added all missing tabs (p2p, webview, colosseum, editor, folderwatchers, playbooks, emailrep, docextractor, agents, catalog), corrected NAV_SECTIONS to match the actual top-nav bar structure (standalone + dropdown), fixed "left sidebar" description, added `CREATOR_IDENTITY` export, injected both into `buildUIAwarenessBlock` and `buildAgentSpatialContext`.
  ```ts
  // Tab IDs match the TabId type in App.tsx
  export const APP_NAV_MAP = `
  ## More AI — Full Navigation Map

  ### Top Navigation Bar (always visible)
  - **CHAT** — Multi-model AI chat. Send prompts to one or more AI models simultaneously.
    Navigate: click "Chat" tab at top.
  - **BUILD** (dropdown menu) — All agent and automation workspaces:
    - Write Code / AI IDE → code agent workspace with file tools
    - Build a Skill → Skill Builder for saved agent workflows
    - Orchestra → Sequential multi-agent roles
    - Swarm Mode → 20+ parallel agents
    - Scheduler → Calendar & Cron automated runs
    - Multi-App → Pipeline Engine for chained workspaces
    - Folder Watchers → Automated file drop triggers
    - Playbooks → YAML Smart Contracts
  - **AI COLOSSEUM** — Cognitive Arena. Agents compete in games to calibrate capability scores.
    Sub-tabs: Arena, Games, Agents, Matches, Analytics, Leaderboard, Settings.
  - **AI WEBVIEW** — Shared Operational Browser. A real browser (WebView2) where you and the AI
    co-navigate. Supports READ ONLY and "You are in control" modes. Enter any URL.
  - **COLLABORATE** — P2P Session. Real-time encrypted human-to-human chat + shared agent chat.
    Connect via invite code or join with a 6-character session code.
  - **CREATE** (dropdown menu) — Content creation workspaces:
    - Music → Music Studio (AI music generation)
    - Voice → Voice Studio (voice cloning + TTS)
    - Doc Extractor → Folder-to-Excel document extraction
    - Video Editor → Session Polish video editing
    - Grow Content → Growth Engine content generation
  - **PLATFORM** (dropdown menu) — Configuration and infrastructure:
    - Agents LLM/API (Connections) → Connect AI providers, add API keys
    - Catalog (Model Index) → Browse all available models
    - Settings → App configuration
    - Email Reputation (DMARC Monitor) → Email domain health
    - Manual → Built-in app documentation

  ### Global Toolbar (visible on every tab)
  - **Today's Brief** ⭐ — AI-generated daily briefing of app activity and pending items
  - **⚡** (lightning) — Quick action shortcut
  - **Go Live** 🟢 — Start a live collaborative session
  - **Record** 🔴 — Record the current session
  - **Tell it what you want** — Natural language command bar (orchestrates all workspaces)
  - **Everything** 🚀 — All-models broadcast mode
  - **Brain** 🧠 — DugBee brain selector and session settings
  - **− N +** — Instance count (how many parallel copies of the active model to run)
  - **Start Local Server** — Launch the local Ollama/BitNet inference server
  - **Coach** 💡 — AI coaching mode

  ### Top Right Controls
  - **Total Savings / PROOF** — Running tally of cost saved vs. commercial alternatives
  - **Buy Me a Coffee** — Support the creator
  - **GitHub Sponsors** — Sponsor via GitHub
  - **TALK TO** — Select which AI brain DugBee (the bee voice assistant) uses
  - **About** — App info, version, creator details
  - **⚡ COE** — Cognitive Operating Environment toggle. When ON, DugBee follows you
    across every tab, greets each workspace, and maintains a persistent session.
  - **ℹ️** — COE information panel
  - **US EN** — Language selector
  - **Manual** — Open the built-in app manual

  ### Navigation Commands (use these when asked to navigate)
  To navigate: dispatch window event or respond with [ACTION: navigate:TABID]
  Tab IDs: chat | ide | colosseum | webview | p2p | music | voice | swarm | orchestra |
           scheduler | multiapp | watcher | playbooks | platform | settings | briefing
  `;
  ```

- [x] **1-A-2** Inject nav map + creator identity into all agent system prompts — done via `uiMap.ts` update. `buildUIAwarenessBlock` (Chat, IDE) and `buildAgentSpatialContext` (Swarm, Orchestra) both now include the full nav map and CREATOR_IDENTITY. BrainPanel uses `buildFullNavGuide` directly — all covered.

- [x] **1-A-3** `[ACTION: navigate:TABID]` directive — BrainPanel already had it; updated to list all 22 valid tab IDs. DugBee QUICK_NAV and `ROUTE_TO_TAB` expanded: added `webview`, `multiapp`, `folderwatchers`, `playbooks`, `agents`, `catalog`, `emailrep`, `docextractor`, `editor`, `scheduler`. Fixed `navigate_to` in `nav_doc_extractor` template (`doc-extractor` → `docextractor`). Added 9 new nav templates to `bee_templates.json`: webview, multiapp, folderwatchers, playbooks, catalog, emailrep, docextractor, editor, and a dedicated docextractor entry.

---

## SECTION 2 — Tooltips: Top Navigation Tabs

**Standard:** Every nav button gets `title="..."` with a one-sentence description.
Dropdown items already have subtitles — confirm they show on hover.

### 2-A — Primary Tab Bar

- [x] **2-A-1** `CHAT` tab → already had correct title
- [x] **2-A-2** `BUILD` tab → added `title="Build — AI IDE, Skill Builder, Swarm, Scheduler, and automation workspaces"`
- [x] **2-A-3** `AI COLOSSEUM` tab → updated title to `"AI Colosseum — calibrate AI agents through competitive games and cognitive pressure testing"`
- [x] **2-A-4** `AI WEBVIEW` tab → updated title to `"AI WebView — shared browser where you and the AI co-navigate the web together"` + updated label from "AI Web" to "AI WebView" in nav pill and sub-tab
- [x] **2-A-5** `COLLABORATE` tab → updated title to `"Collaborate — real-time encrypted P2P session with human chat and shared agent chat"`
- [x] **2-A-6** `CREATE` tab → added `title="Create — Music Studio, Voice Studio, Video Editor, Doc Extractor, and Growth Engine"`
- [x] **2-A-7** `PLATFORM` tab → added `title="Platform — AI connections, model catalog, settings, and infrastructure"`

### 2-B — BUILD Dropdown Items

- [x] **2-B-1 through 2-B-8** — All BUILD sub-tabs already have `title` set via the `NAV_CATS` array in App.tsx (lines ~130–138). Every sub-tab button renders `title={t.title}` from the tab definition. All descriptions confirmed present and accurate.

### 2-C — CREATE Dropdown Items

- [x] **2-C-1 through 2-C-5** — All CREATE sub-tabs already have `title` set via `NAV_CATS` (lines ~120–125). Confirmed present.

### 2-D — PLATFORM Dropdown Items

- [x] **2-D-1 through 2-D-5** — All PLATFORM sub-tabs already have `title` set via `NAV_CATS` (lines ~144–148). Confirmed present.

---

## SECTION 3 — Tooltips: Global Toolbar Buttons

These buttons appear on every tab. Many have no tooltip at all.

- [x] **3-1** Today's Brief ⭐ → updated `title="Today's Brief — AI-generated summary of your app activity, pending runs, and daily context"`
- [x] **3-2** ⚡ (Guided Mode) → confirmed this IS the Guided Mode button (only visible on Chat tab). Updated title to `"⚡ Guided Mode — simplified step-by-step experience for quick-start tasks"`
- [x] **3-3** Go Live 🟢 → added `title="Go Live — start a live RTMP stream to YouTube, Twitch, or another configured platform"` in StreamingToolbar.tsx
- [x] **3-4** Record 🔴 → added `title="Record — capture this session as a screen recording (MP4). Saved to your chosen location."` in StreamingToolbar.tsx
- [x] **3-5** Tell it what you want → updated `title="Tell it what you want — describe any task in plain English and the app routes it to the right workspace automatically (Ctrl+Shift+G)"` in UnifiedAgentBar.tsx
- [x] **3-6** 🚀 Everything / Role switcher → updated `title="Role: {label} — {sub}. Click to switch roles and filter which features are visible."`
- [x] **3-7** Brain 🧠 → updated `title="Brain — open the Central Brain panel to orchestrate actions across all tabs and configure DugBee's active intelligence"`
- [x] **3-8** − N + (Ollama slots) → updated `title="Concurrent model slots — number of Ollama requests that can run in parallel (OLLAMA_NUM_PARALLEL)"`
- [x] **3-9** Start Local Server → already had dynamic titles: Stop/Start with slot count ✅
- [x] **3-10** Coach 💡 → updated `title="Coach — AI Workflow Coach provides step-by-step guidance and recommendations as you use the app"`

---

## SECTION 4 — Tooltips: Top Right Controls

- [x] **4-1** Total Savings / PROOF → updated PROOF button `title="PROOF — see the run-by-run ledger of every AI task, token count, and estimated cost saved vs. commercial alternatives"` in SavingsMeter.tsx
- [x] **4-2** Buy Me a Coffee → updated `title="Buy Me a Coffee — support Doug Trier's continued development of More AI by Trier OS"`
- [x] **4-3** GitHub Sponsors → updated `title="GitHub Sponsors — sponsor More AI by Trier OS on GitHub to support development"`
- [x] **4-4** TALK TO dropdown → updated `title="TALK TO: {label} — choose which AI brain DugBee uses for voice conversations"` in TalkToSelector.tsx
- [x] **4-5** About → already had `title="About More AI by Trier OS — version info and credits"` ✅
- [x] **4-6** ⚡ COE button → already had dynamic title: "COE ON — AI companion traverses the full app..." ✅
- [x] **4-7** ℹ️ (COE info) → updated `title="COE info — learn what the Cognitive Operating Environment does and how to use it"`
- [x] **4-8** US EN (Language) → already had dynamic title showing current language ✅
- [x] **4-9** Manual → updated `title="Manual — open the full in-app documentation covering every feature"`

---

## SECTION 5 — Tooltips: Chat Tab Buttons

### 5-A — Model Source Filter Pills
- [x] **5-A-1** API (labeled "AI Web" in UI) → added `title="API — direct cloud AI models using your own API keys (Anthropic, OpenAI, Google, DeepSeek, etc.)"`
- [x] **5-A-2** Local → added `title="Local — models running on your machine via Ollama (no internet required after download)"`
- [x] **5-A-3** OpenRouter → already had `title="Select OpenRouter models — access 200+ models through a single API key"` ✅
- [x] **5-A-4** Peer → added `title="Peer — models shared by a connected P2P Collaborate session partner"`
- [x] **5-A-5** ⚡ Swarms → already had `title="Load or manage saved swarm presets"` ✅
- [x] **5-A-6** Clean (CleanModeToggle) → confirmed: already has dynamic title "Enable Clean Mode (context pruning + smart routing + cache)" / "Clean Mode ON" ✅

### 5-B — Message Action Bar
- [x] **5-B-1** Copy → already had `title="Copy entire conversation to clipboard"` ✅
- [x] **5-B-2** Save MD → already had `title="Save conversation as Markdown file"` ✅
- [x] **5-B-3** Save PDF → already had `title="Print / Save conversation as PDF"` ✅
- [x] **5-B-4** New Conversation → updated `title="New Conversation — clear this conversation and start fresh"`
- [x] **5-B-5** Prior Chats → already had `title="Attach previous chats as context for agents"` ✅
- [x] **5-B-6** Round N → already had dynamic `title="{N} round(s) in this conversation"` ✅
- [x] **5-B-7** Plan → already had `title="Convert this conversation into a structured Plan → Roadmap → Task List → Handoff"` ✅
- [x] **5-B-8** Debate → already had `title="Have the models formally debate each other..."` ✅
- [x] **5-B-9** Synthesize → updated `title="Synthesize — merge multiple model responses into one unified judge consensus answer"`
- [x] **5-B-10** Continue All → already had dynamic `title="Have the models continue..." / "Waiting for all models..."` ✅

### 5-C — Bottom Bar
- [x] **5-C-1** + (attachment) → updated `title="Attach — add images, documents, or files to your message"`
- [x] **5-C-2** Copy icon → already had `title="Copy entire conversation to clipboard"` ✅
- [x] **5-C-3** LOW badge (RiskAssessmentBadge) → component has its own tooltips internally ✅
- [x] **5-C-4** Turn Into Skill → TurnIntoSkillButton has its own title internally ✅
- [x] **5-C-5** Send → already had `title="Send (Enter)"` ✅
- [x] **5-C-6** + Create Swarm → already had `title="Save this model lineup as a named swarm preset"` ✅
- [x] **5-C-7** Spokesperson badge → already had `title="Voice Spokesperson — synthesizes all Chat responses and speaks back to you"` ✅

---

## SECTION 6 — Tooltips: AI Colosseum

- [x] **6-1** Arena sub-tab → `title="Arena — overview of active matches, agent profiles, and system health"`
- [x] **6-2** Games sub-tab → `title="Games — play Blackjack, Wordle, Chess, Battleship and more to calibrate agent capability"`
- [x] **6-3** Agents sub-tab → `title="Agents — view and manage calibrated agent profiles and their capability scores"`
- [x] **6-4** Matches sub-tab → `title="Matches — history of all completed and in-progress agent matches"`
- [x] **6-5** Analytics sub-tab → `title="Analytics — drift curves and performance trends across calibration runs"`
- [x] **6-6** Leaderboard sub-tab → `title="Leaderboard — ranked agents by calibration score and match performance"`
- [x] **6-7** Settings sub-tab → `title="Settings — configure Colosseum match rules and agent assignment"`
- [x] **6-8** PLAY button (each game) → `title="Play ${g.name} — start a match using this game to calibrate the active agent"` (includes game name)
- [x] **6-9** Refresh → `title="Refresh — reload the Colosseum arena data"`
- [x] **6-10** View Full Profile → `title="View Full Profile — see complete capability scores and match history for this agent"` (both sidebar instances)

---

## SECTION 7 — Tooltips: AI WebView

- [x] **7-1** ← (back) → `title="Back — navigate to the previous page"`
- [x] **7-2** → (forward) → `title="Forward — navigate to the next page"`
- [x] **7-3** ↺ (refresh) → `title="Refresh — reload the current page"`
- [x] **7-4** URL/search bar → `title="Address bar — enter a URL or search phrase. The AI can also navigate here."`
- [x] **7-5** + (new tab) → `title="New tab — open an additional browser tab"`
- [x] **7-6** Open in Pop-out → `title="Pop-out — open this page in a separate floating window"`
- [x] **7-7** READ ONLY tier badge → `title="Read Only — the AI can observe but cannot click or navigate"` (on tier span)
- [x] **7-8** You are in control badge → `title="You are in control — you drive navigation; the AI observes and assists"` (on control span)
- [x] **7-9** Local home badge → `title="Local home — return to the AI WebView home page with quick-start links"` (on security span)
- [x] **7-10** Agent Action Feed / Hide → `title="Agent Action Feed — log of AI navigation actions and observations on this page"`

---

## SECTION 8 — Tooltips: Collaborate (P2P)

- [x] **8-1** Generate Invite Code → `title="Generate Invite Code — create a session code to share with a collaborator"`
- [x] **8-2** Join (session) → `title="Join Session — enter a 6-character code to connect to a collaborator's session"`
- [x] **8-3** Connect (friend) → `title="Connect — connect to this friend for a direct P2P session"`
- [x] **8-4** + New Document → `title="New Document — create a shared document visible to both participants"`
- [x] **8-5** Human Chat / Clear → `title="Human Chat — encrypted real-time messages between you and your collaborator"` (on Clear btn)
- [x] **8-6** Agent Chat / Clear → `title="Agent Chat — share an AI agent session with your collaborator"` (on Clear btn)
- [x] **8-7** Hold to Talk → `title="Hold to Talk — hold this button to speak; release to send your voice message"`
- [x] **8-8** Always On → `title="Always On — keep the microphone open continuously instead of push-to-talk"` (on label)
- [x] **8-9** Model source pills → Local/AI Web/OpenRouter/Peer all titled in P2PModelBar.tsx; same text as Chat tab

---

## SECTION 9 — Tooltips: Platform Tab

- [x] **9-1** Connect AI card → `title="Connect AI — add API keys for Anthropic, OpenAI, Google, DeepSeek, and more"`
- [x] **9-2** Browse Models card → `title="OpenRouter — browse 200+ models from the marketplace and add them to Chat"`
- [x] **9-3** Bridge Agent card → `title="Bridge Agent — run a distributed inference relay node on your LAN"`
- [x] **9-4** MCP Servers card → `title="MCP Servers — connect agents to external tools: databases, GitHub, Slack, web search"`
- [x] **9-5** Ext. Apps card → `title="External Apps — authorize desktop apps (FFmpeg, Blender, etc.) as governed AI pipeline workers"`
- [x] **9-6** Usage & Cost card → `title="Usage & Cost — view token usage, latency, cost estimates, and model performance across all sessions"`

---

## SECTION 10 — Agent Knowledge: Creator & Manual

**Problem:** Agents don't know who built this app, where to find information about the creator,
or how to reference the built-in Manual.

### 10-A — Creator Identity Block

- [x] **10-A-1** Created `CREATOR_IDENTITY` constant in `src/lib/uiMap.ts` — exported and injected into all agent context blocks:
  ```ts
  export const CREATOR_IDENTITY = `
  ## About the Creator
  - **Name:** Doug Trier
  - **Company:** Trier OS
  - **App:** More AI by Trier OS
  - **GitHub:** https://github.com/DougTrier
  - **Mission:** Build the most capable local-first AI platform for individuals and small teams.
  - **Philosophy:** "We do everything together." — Human and AI as one organism.
  - **Contact / Support:** Buy Me a Coffee button in the app header, or GitHub Sponsors.
  - The app is free and open-source. Revenue supports continued development.
  `;
  ```

- [x] **10-A-2** `CREATOR_IDENTITY` already flows into Chat and IDE via `buildUIAwarenessBlock('chat'/'ide')` in `uiMap.ts:542` — both workspaces already call this. No additional wiring needed.

### 10-B — Manual Knowledge

- [x] **10-B-1** `bee_manual_fts` FTS5 table added via migration `0298_bee_manual_fts.sql`. `ManualWorkspace.tsx` seeds the table after loading i18n body JSON (HTML stripped by `stripHtml()`). Supports all languages via re-seeding on lang change.

- [x] **10-B-2** `search_manual(query)` Tauri command added to `manual_agent.rs`. Returns top 3 FTS hits (section_id, title, 32-word snippet). Registered in `lib.rs`. Available to agents and frontend.

- [x] **10-C-1** DugBee voice intents added to `bee.rs` `dispatch_skill()`:
  - Creator identity: 17 phrases → speaks Doug Trier / Trier OS summary
  - Open manual: 16 phrases → navigate_to: "manual"
  - "how do I..." / "how to..." / "how can I..." prefix → navigate to Manual with helpful message

---

## SECTION 11 — 🗣️ Polish Discussion Items

> **These items need a discussion before any change is made.**
> Present the question, discuss, then implement the agreed approach.

### 11-A — Buttons to Review for Function / Redundancy

- 🗣️ **11-A-1** **⚡ lightning bolt** (global toolbar, left of Go Live)
  - Question: What does this button actually do today? Is it wired up? If not, should it be removed or given a function?

- 🗣️ **11-A-2** **Record** button
  - Question: Is session recording fully functional? What does it record (transcript, screen, audio)? If partially functional, what's the scope?

- 🗣️ **11-A-3** **Go Live** button ✅ Audited — fully wired (RTMP H.264+AAC, YouTube/Twitch/Kick supported)
  - Question: What does "Go Live" do exactly? Is this different from Collaborate/P2P? Is it fully wired?
  - [x] **11-A-3-FB** Add Facebook Live streaming (RTMPS over TLS port 443) — implemented: `native-tls` TLS wrapping via `Arc<Mutex<TlsStream>>` halves, `run_rtmps_stream()` function, `platform_endpoint()` now returns Facebook endpoint with `use_tls=true`, `start_stream` routes accordingly

- 🗣️ **11-A-4** **Coach 💡** button
  - Question: What does Coach mode do exactly? Is it fully implemented or a stub?

- 🗣️ **11-A-5** **Everything 🚀** button
  - Question: This broadcasts to all models — does it work properly across all model types (API + local + OpenRouter simultaneously)?

- 🗣️ **11-A-6** **Video Editor** (Create dropdown) ✅ Discussed
  - Decision: Build core editor fully (trim/cut, crop/resize, transitions, export presets) + real plugin slot system with defined API contract and in-app info panel. No stubs. Full plan in Section 12.

- 🗣️ **11-A-7** **Grow Content** (Create dropdown)
  - Question: Is the Growth Engine fully functional? If partial, what works?

- 🗣️ **11-A-8** **Folder Watchers** (Build dropdown) ✅ Audited
  - Watcher infrastructure fully built: notify crate fires on file drop, DB-backed config, activity log persists, pipeline trigger link wired (preflight_pipeline → approve_pipeline_run)
  - Gap: value depends on having a real Content Pipeline defined with a matching pipeline_id — the specific example pipelines from the original plan (meetings → transcript, receipts → CSV, video → captions) have never been created and tested
  - Action: add to Human Testing list; confirm end-to-end with a real pipeline before marking production-ready

- 🗣️ **11-A-9** **Multi-App Pipeline** (Build dropdown) ✅ Audited — INCOMPLETE, needs build work
  - Infrastructure complete: pipeline definition CRUD, preflight (authorization checks, SHA-256 hash chain, time estimates), run lifecycle (approve/cancel/list/get), lineage hash on completion
  - Critical gap: no execution bridge — after approve_pipeline_run is called the run sits as "approved" forever. No background task picks up approved runs and dispatches steps to workers (music/voice/video/etc.) or calls advance_pipeline_step to track progress. The Skill Executor (executor.rs) is a separate system and does not connect to Multi-App Pipeline.
  - [x] **11-A-9-FIX** Build the pipeline execution bridge: background task or command that picks up approved pipeline_runs, walks the DAG respecting depends_on order, dispatches each step to the correct internal worker or external app, and calls advance_pipeline_step to report progress/completion

- 🗣️ **11-A-10** **Round N counter** (Chat bottom bar) ✅ Closed — display-only span, fully functional
  - Shows "Round N" where N = number of conversation turns. Not interactive. Already covered by 5-B-6. No action needed.

### 11-B — Potential UI Simplifications to Discuss

- 🗣️ **11-B-1** The bottom Chat bar has many buttons (Copy, Save MD, Save PDF, New Conversation, Prior Chats, Round, Plan, Debate, Synthesize, Continue All). Could some be collapsed into a `•••` overflow menu to reduce visual noise?

- [x] **11-B-2** Brain, `− N +` instance count, and Local Server now hidden on tabs where they have no effect (Collaborate, AI WebView, Colosseum, Platform, Settings, Folder Watchers, Scheduler, Playbooks, Video Editor, Doc Extractor, Email Reputation). Visible only on: Chat, IDE, Orchestra, Swarm, Music, Voice, Grow Content, Multi-App, Skill Builder. Implemented via `MODEL_AWARE_TABS` set in App.tsx wrapping the Brain button and `ollama-start-group` div.

- [x] **11-B-3** AI WebView READ ONLY vs You are in control — audited: these are two orthogonal dimensions (permission tier vs who is driving) and must remain separate. Fix is to make them actionable:
  - Replace static READ ONLY badge with a tier dropdown (ReadOnly / Interactive / FormFill / Transactional)
  - Replace static "You are in control" badge with "🐝 Let AI Browse" / "↩ Take Back Control" buttons
  - Full implementation tracked in Phase 45 Tasklist.md (tasks 45D-1 through 45D-4)

- [x] **11-B-4** Chat, IDE, and Collaborate model selections are **intentionally independent and must each persist separately** — with one caveat for local models.
  - Architectural decision: these tabs serve different workflows that run in parallel. Chat = planning models. IDE = Conductor + coding agents. Collaborate = peer session + assistant. Cross-tab state bleed would destroy active lineups.
  - **API models** (Anthropic, OpenAI, OpenRouter, etc.) → fully independent per tab, each persists to its own localStorage key.
  - **Local (Ollama) model** → single shared selection across ALL tabs. Ollama loads one model into VRAM at a time — selecting a different local model per tab would silently evict the other tab's model. One local model for the whole app.
  - **Local (BitNet/CPP) model** → same rule. One BitNet model shared across all tabs.
  - **Local model conflict detection** — a local model can only perform one job at a time:
    - Job slots: Spokesperson voice synthesis, Chat/Swarm lane, IDE coding model, Collaborate agent
    - If a local model is already occupied (e.g., Ollama is the Spokesperson) and the user tries to add it to a swarm or manually add it to chat → block with notification:
      > "Local LLM can only perform one job at a time. Select another local model (BitNet or Ollama) or use an API AI Agent if you have one."
    - Two natural fallback slots exist: Ollama and BitNet are independent, so if one is the Spokesperson the other is still free. API models have no restriction.
  - Each tab's API selection must survive tab switches AND app restarts (localStorage per-tab keys).
  - [x] **11-B-4-AUDIT** Persistence audit complete:
    - IDE ✅ already fully persisted (`ide_local_model_ids`, `ide_online_model_ids`, `ide_peer_model_id`)
    - Chat ❌ was NOT persisted — fixed: now reads/writes `chat_local_model_ids`, `chat_online_model_ids`, `chat_peer_model_id` on mount/change
    - Collaborate (P2PModelBar) ❌ was NOT persisted — fixed: now reads/writes `p2p_local_model_ids`, `p2p_online_model_ids`, `p2p_peer_model_id` on mount/change
  - [x] **11-B-4-CONFLICT** Implement local model conflict detection:
    - Track which job each local model is assigned to (Spokesperson, Chat, IDE, Collaborate, Swarm) in a shared context or localStorage
    - On any attempt to assign a local model to a new job: check if it already has a job → show conflict notification with the two alternatives
    - Notification must name the specific conflict (e.g., "Ollama is currently your Spokesperson") and suggest the free local slot or API fallback

---

## SECTION 12 — Video Editor Overhaul

**Problem:** The Video Editor ("Session Polish") is a stub. It shows recordings and has an empty timeline
with a few buttons, but no actual editing capability. The user wants a real, useful video editor focused
on the most popular features — not a full NLE, but the things content creators actually need every day.

**Approach:** Keep the existing session recording foundation (My Recordings sidebar, timeline tracks).
Build real editing features on top using web-native APIs + FFmpeg (already available as an external app).

**User requirements (from discussion 2026-05-28):**
- Trim clips (cut from start/end, split in middle)
- Crop / resize (aspect ratio presets for major platforms)
- Quality settings / export presets (YouTube 1080p, TikTok 9:16, LinkedIn, Shorts)
- Create Shorts / vertical clips from horizontal recordings (auto-reframe crop or manual)
- Transitions (a handful of quality ones: fade, cut, slide, zoom) — NOT a full transition library
- Plugin-compatible transitions (allow user to drop in transition presets from other apps)
- Auto-captions via Whisper (already wired up — confirm it writes to the Text track)
- AI Polish (auto color grade + audio normalize — already has a button, confirm it works)

**What to keep:** Session recording list, Whisper caption button, Generate Music integration.
**What to build:** Everything else below.

### 12-A — Core Editing Engine

- [x] **12-A-1** Wire FFmpeg as the render backend
  - Check if `ExternalAppsWorkspace` already has FFmpeg registered; if not, add it as a pre-authorized app
  - All video processing goes through a `video_edit_session` Tauri command that shells to FFmpeg
  - Input: recorded .webm / .mp4 from the recordings folder
  - Output: render to `~/Videos/MoreAI/exports/`

- [x] **12-A-2** Trim / Cut tool
  - Drag handles on the Video track clip to set in/out points
  - Split-at-playhead: right-click clip → Split here
  - Delete segment between two split points (ripple delete)

- [x] **12-A-3** Crop / Resize
  - Aspect ratio picker: 16:9 (YouTube), 9:16 (Shorts/TikTok), 1:1 (Instagram), 4:5 (LinkedIn), Custom
  - Visual crop overlay on the preview: drag to reframe
  - "Auto-center" button: center the crop on the most active screen region (simple brightness heuristic)

### 12-B — Export Presets (Platform Quality Settings)

- [x] **12-B-1** Export preset panel — one click to set codec + bitrate + resolution for each platform:
  | Preset | Resolution | Bitrate | Codec |
  |---|---|---|---|
  | YouTube HD | 1920×1080 | 8 Mbps | H.264 |
  | YouTube 4K | 3840×2160 | 35 Mbps | H.264 |
  | TikTok / Shorts | 1080×1920 | 6 Mbps | H.264 |
  | Instagram Reel | 1080×1920 | 6 Mbps | H.264 |
  | LinkedIn | 1920×1080 | 5 Mbps | H.264 |
  | Twitter/X | 1280×720 | 5 Mbps | H.264 |
  | Custom | user inputs | user inputs | H.264 / H.265 |

- [x] **12-B-2** "Create a Short" one-click workflow
  - Opens clip with 9:16 crop overlay pre-selected
  - Auto-reframe: crops center of frame by default, user drags to adjust
  - Exports at TikTok/Shorts preset without extra steps

### 12-C — Transitions

- [x] **12-C-1** Built-in transition library (quality over quantity — 5 core transitions):
  - **Cut** (default — no effect, instant cut)
  - **Fade to Black / Fade from Black** (opacity ramp via FFmpeg overlay)
  - **Cross Dissolve** (blend between two clips)
  - **Slide Left / Slide Right** (one clip slides out as next slides in)
  - **Zoom In** (push zoom transition between clips)

- [x] **12-C-2** Transition insertion UI
  - Click the gap between two clips on the timeline → transition picker appears
  - Set duration (0.3s, 0.5s, 1s, custom)
  - Preview the transition in the main viewer before committing

- [x] **12-C-3** Plugin-compatible transition import
  - Support: drop a `.lut` file (for color-grade transitions) or `.json` preset file into a `transitions/` folder
  - App auto-detects and adds it to the transition picker
  - Document the preset format in the Manual (simple JSON: `{ name, ffmpeg_filter }`)

### 12-D — Timeline Polish

- [x] **12-D-1** Playhead scrubbing — click anywhere on the timeline ruler to jump the preview
- [x] **12-D-2** Zoom timeline — scroll to zoom in/out on the timeline for precision editing
- [x] **12-D-3** Text track — add title cards (text + font + duration) to the Text track
  - Timed text overlays: set in/out point, type text, choose position (top / center / bottom)
- [x] **12-D-4** Confirm Auto-Caption (Whisper) writes segments to the Text track as timed captions
  - If it only generates a transcript, wire it to insert timed text segments on the Text track
- [x] **12-D-5** Confirm AI Polish runs FFmpeg loudnorm + basic color correction
  - If stub, implement: audio normalize (loudnorm) + slight contrast/saturation boost via FFmpeg

### 12-F — Plugin Slot System

**Design:** A dedicated "Plugins" panel in the Video Editor with a fixed grid of empty slots. Users build plugins in the IDE using Agents, then drop the plugin file into a slot. Each slot shows plugin name, version, and one-line description once assigned.

- [x] **12-F-1** Define the plugin API contract
  - A plugin is a single `.json` manifest + optional `.js` or FFmpeg filter string
  - Contract: plugin receives `{ clip_path, in_point, out_point, timeline_json }` and returns `{ ffmpeg_args: string[], preview_label: string }`
  - Document the full contract spec in the Manual and in a `PLUGIN_CONTRACT.md` in the repo

- [x] **12-F-2** Plugin slot UI — empty grid in the Video Editor sidebar
  - 6 empty slots by default (expandable)
  - Each slot: "+" button to assign a plugin file, name/version/description shown once assigned
  - Remove button on each assigned slot (unassigns, does not delete the file)
  - Slots persist to `~/.more_ai/video_plugins/` on disk

- [x] **12-F-3** Plugin info button (ℹ️) in the plugin panel header
  - Opens a side panel explaining: what a plugin is, the API contract (inputs/outputs), how to build one using the IDE + Agents
  - Includes a "Generate Plugin Scaffold" button that opens the IDE with a pre-filled Agent prompt that writes a working starter plugin template

- [x] **12-F-4** Plugin execution — when a clip is exported, each assigned plugin's FFmpeg args are injected into the render pipeline in slot order
  - Validate plugin manifest before executing (check required fields, sanitize FFmpeg args)
  - If a plugin errors, skip it and show a warning — never block the export

- [x] **12-F-5** Plugin sharing — export/import a plugin slot as a `.zip` (manifest + any assets)
  - "Share Plugin" button on each filled slot
  - "Import Plugin" button opens file picker, validates manifest, places in next empty slot

### 12-E — Tooltips for Video Editor Buttons

- [x] **12-E-1** Auto-Caption (Whisper) → `title="Auto-Caption — transcribe speech to timed captions using local Whisper; captions appear on the Text track"`
- [x] **12-E-2** AI Polish → `title="AI Polish — normalize audio levels and apply subtle color correction to the entire video"`
- [x] **12-E-3** Export Video → `title="Export Video — render and save the final video using the selected platform preset"`
- [x] **12-E-4** Generate Music (Music track) → `title="Generate Music — open Music Studio to create a background score for this video"`

---

| Priority | Section | Effort | Impact |
|---|---|---|---|
| 1 | 1-A Navigation Map constant + agent injection | 2 hrs | Highest — fixes agent blindness immediately |
| 2 | 1-A-3 ACTION:navigate directive in DugBee | 1 hr | Voice can navigate on command |
| 3 | 2-A–2-D Tab tooltips | 1 hr | Quick polish win |
| 4 | 3-1–3-10 Global toolbar tooltips | 1 hr | Quick polish win |
| 5 | 4-1–4-9 Top right tooltips | 30 min | Quick polish win |
| 6 | 5-A–5-C Chat tab tooltips | 1 hr | Most-used tab |
| 7 | 6–9 All other tab tooltips | 2 hrs | Complete coverage |
| 8 | 10-A Creator identity injection | 30 min | Agent knows who built this |
| 9 | 10-B Manual search tool | 2 hrs | Agent can answer "how do I" questions |
| 10 | 10-C DugBee voice intents | 30 min | Voice navigation complete |
| 11 | 11 Polish discussion items | 🗣️ | Discuss first |
| 12 | 12-A–12-D Video Editor real features | 3–4 days | Core editing capability |
| 12F | 12-F Plugin slot system + API contract + info panel | 1–2 days | Extensibility ecosystem |

---

*Created: 2026-05-28*
*Owner: Doug Trier / Trier OS*

---

## SECTION 13 — DugBee Enhancements

### 13-A — Weather Intelligence (D11-WEATHER)

**Current state:** `get_weather()` calls wttr.in for current conditions only. No forecast, no historical, no alerts.

**APIs to add (all free, no key):**
- `wttr.in/{loc}?format=j1` — JSON with 3-day forecast
- `wttr.in/{loc}?date={YYYY-MM-DD}&format=j1` — historical (yesterday)
- `api.weather.gov/alerts/active?point={lat},{lon}` — NOAA emergency alerts (US only)

- [x] **13-A-1** Add `get_weather_forecast(location, days: u8)` to `dugbee_skills.rs`
  - wttr.in format=j1 → parse `weather[0..days]` array → speak: "Today: 72°F sunny. Tomorrow: 68°F with rain expected."
  - Intent triggers: "tomorrow's weather", "forecast for this week", "what's the weather tomorrow", "will it rain tomorrow", "5 day forecast"

- [x] **13-A-2** Add `get_weather_yesterday(location)` to `dugbee_skills.rs`
  - wttr.in `date=YYYY-MM-DD` (yesterday) → parse and humanize
  - Intent triggers: "what was the weather yesterday", "yesterday's weather", "was it cold yesterday", "what was the temp yesterday"

- [x] **13-A-3** Add `get_weather_alerts(lat, lon)` to `dugbee_skills.rs`
  - NOAA `api.weather.gov/alerts/active?point={lat},{lon}` → JSON → parse `features[].properties.{headline, severity, event, description}`
  - Speak: "⚠️ Severe Thunderstorm Warning in effect until 9 PM. Damaging winds possible."
  - Intent triggers: "any weather alerts", "weather warnings", "tornado warning", "severe weather", "emergency weather", "is there a weather alert", "any storm warnings"

- [x] **13-A-4** Wire all three into `bee_get_response` intent dispatch in `bee.rs`

### 13-B — AI Alarm Clock (D11-ALARM)

**Design decisions (2026-05-28):**
- Alarm fires only while app is running (no Task Scheduler integration for now)
- On fire: DugBee plays alarm sound then speaks "Good morning, it's [time]" (or relevant time-of-day greeting)
- Set by voice only: "DugBee, wake me at 7:30" / "set an alarm for 6 AM" / "remind me in 2 hours"
- No UI panel needed

- [x] **13-B-1** Add `AlarmStore` in `dugbee_skills.rs` — `Vec<Alarm>` in a `OnceLock<Mutex<>>`, each alarm is `{ id, fire_at: DateTime<Local>, label: Option<String>, fired: bool }`
- [x] **13-B-2** Add `set_alarm(time_str: &str)` that parses natural time ("7:30 AM", "6 PM", "in 2 hours") into `DateTime<Local>` using chrono
- [x] **13-B-3** Add background ticker: `spawn_blocking` loop every 30s, checks `AlarmStore` for any `fire_at <= now && !fired`, fires matching alarms
- [x] **13-B-4** On fire: emit `bee:alarm_fired` Tauri event → frontend plays alarm sound + calls DugBee TTS with "Good morning, it's {time}" (or "Good afternoon / evening" based on hour)
- [x] **13-B-5** Add intent triggers in `bee.rs`: "wake me at", "set an alarm for", "alarm at", "remind me in", "alarm for", "alarm in" → parse time → call `set_alarm`
- [x] **13-B-6** Add cancel intent: "cancel alarm", "cancel my alarm", "stop alarm" → clear `AlarmStore`
