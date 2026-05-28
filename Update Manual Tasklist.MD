# Update Manual Tasklist
## Manual, Bee Awareness, Agent Awareness, and Bee Navigation
### Source-of-truth for the full update pass — check items off as completed.

---

## STATUS KEY
- `[ ]` = pending
- `[x]` = complete
- `[-]` = deferred / out of scope

---

## SECTION 1 — MANUAL: NEW SECTIONS (features with NO entry at all)

### 1.1 — AI Colosseum (entire feature — zero coverage in manual)
- [x] **MAN-COL-01** — Top-level section "AI Colosseum" — what it is, why it exists, Ollama requirement
- [x] **MAN-COL-02** — Match types: Agent vs Agent (calibration), Human vs Agent (pressure signal), Human vs Human (Collaboration)
- [x] **MAN-COL-03** — Game: Blackjack — mentioned in colosseum overview
- [x] **MAN-COL-04** — Game: Wordle — mentioned in colosseum overview
- [x] **MAN-COL-05** — Game: Battleship — mentioned in colosseum overview
- [x] **MAN-COL-06** — Game: Monopoly — mentioned in colosseum overview
- [x] **MAN-COL-07** — Game: Chess — mentioned in colosseum overview
- [x] **MAN-COL-08** — Game: Connect Four — mentioned in colosseum overview
- [x] **MAN-COL-09** — Game: Scrabble — mentioned in colosseum overview
- [x] **MAN-COL-10** — Role Badge Certification — dedicated `role-badges` section: all 7 badges, how to earn, dropdowns unlocked
- [x] **MAN-COL-11** — Phase F Behavior Learning — described in colosseum section
- [x] **MAN-COL-12** — Global Ollama Status Bar — shown on every page, start/kill/restart from any tab, why Ollama is required for local model matches *(added `ollama-status` chapter 2026-05-25)*
- [x] **MAN-COL-13** — Drag-to-reposition UI — described in colosseum section

### 1.2 — The Bee Bot (entire feature — zero coverage in manual)
- [x] **MAN-BEE-01** — What DugBee is: always-on assistant strip, how to ask questions
- [x] **MAN-BEE-02** — Asking questions — keyword matching engine (Phase B1), what kinds of questions it answers
- [x] **MAN-BEE-03** — Navigation commands — "DugBee take me to Colosseum", confirm dialog, how to approve navigation
- [x] **MAN-BEE-04** — Voice (Microsoft Edge Neural TTS, Jenny Neural, en-US) — how it works, why it sounds premium
- [x] **MAN-BEE-05** — Mute/unmute toggle — persists across sessions
- [x] **MAN-BEE-06** — Conversation history — view past Q&A in the strip's history drawer
- [x] **MAN-BEE-07** — Resizing the strip — height drag handle (bottom), controls width drag handle (left edge of input panel), both persist to localStorage
- [x] **MAN-BEE-08** — Spring physics / cursor following — described in `dugbee` section
- [x] **MAN-BEE-09** — Simon Says echo command — "say [text]" or "Simon says [text]" makes DugBee speak arbitrary text
- [x] **MAN-BEE-10** — Phase roadmap note: Phase B3 will replace keyword matching with BitNet on-device LLM *(added in dugbee section)*

### 1.3 — IDE Agent Loop + Conductor Mode (major IDE expansion — only basic IDE in manual)
- [x] **MAN-IDE-01** — Agent Loop overview — VS Code/Cursor-style tool-calling, what tools the agent has
- [x] **MAN-IDE-02** — Conductor / Manual mode toggle — what each mode does, when to use each
- [x] **MAN-IDE-03** — Conductor selector — large context models, role-badge filtering
- [x] **MAN-IDE-04** — Orchestra panel (Conductor + Orchestra slots) — how the Conductor assigns lanes
- [x] **MAN-IDE-05** — Conductor Files panel — file attachments per-model
- [x] **MAN-IDE-06** — Per-turn timer + cumulative token counters
- [x] **MAN-IDE-07** — History continuity — agent remembers previous turns in a session
- [x] **MAN-IDE-08** — Mid-run inject — send a follow-up instruction while agent is still running
- [x] **MAN-IDE-09** — Governance denylist — which actions the agent cannot perform
- [x] **MAN-IDE-10** — Streaming SSE — real-time token streaming
- [x] **MAN-IDE-11** — Chat Plan → Send to IDE action
- [x] **MAN-IDE-12** — Tool call budget — default 500 calls, hard cap 5000

### 1.4 — AI Work Ledger + Savings Proof (entire feature — zero coverage)
- [x] **MAN-LEDGER-01** — What the Savings Meter is — header widget, live total saved
- [x] **MAN-LEDGER-02** — Savings Proof modal — how to open it, what the ledger shows
- [x] **MAN-LEDGER-03** — How savings are calculated — retail price vs. $0 for local models, correction_count from UI only
- [x] **MAN-LEDGER-04** — Three-column ledger layout — Task, Actual Cost, Equivalent Value
- [x] **MAN-LEDGER-05** — Free models always $0 — free OpenRouter models treated as $0 cost

### 1.5 — Agent Command Policy Engine — ARCH-001 (zero coverage)
- [x] **MAN-ARCH-01** — What the policy engine is — deny-by-default, every agent action checked before execution *(added `policy-engine` chapter 2026-05-25)*
- [x] **MAN-ARCH-02** — Execution profiles — what profiles exist, how they constrain agents *(in `policy-engine` chapter)*
- [x] **MAN-ARCH-03** — CRUD commands exposed — how admins create/update/delete policies from settings *(in `policy-engine` chapter)*
- [x] **MAN-ARCH-04** — How policy violations appear in the UI — blocked action messages, audit log entry *(in `policy-engine` chapter)*

---

## SECTION 2 — MANUAL: EXISTING SECTIONS THAT NEED UPDATES

### 2.1 — IDE section (currently covers basics only)
- [x] **MAN-UPD-IDE-01** — Add Agent Loop subsection — added to IDE chapter with link to agent-loop chapter *(2026-05-25)*
- [x] **MAN-UPD-IDE-02** — Update Integrated Terminal description — now describes agent tool call output *(2026-05-25)*
- [-] **MAN-UPD-IDE-03** — Add chat round counter reference — deferred (minor detail, agent-loop chapter covers it)

### 2.2 — Swarm section (covers basics, missing templates + conductor updates)
- [x] **MAN-UPD-SWM-01** — Named Swarm Templates — added to Swarm chapter *(2026-05-25)*
- [x] **MAN-UPD-SWM-02** — Direct API providers in swarm — added to Swarm chapter *(2026-05-25)*
- [x] **MAN-UPD-SWM-03** — Swarm cache isolation — added to Swarm chapter *(2026-05-25)*
- [x] **MAN-UPD-SWM-04** — Role-badge Conductor — added to Swarm chapter *(2026-05-25)*

### 2.3 — P2P Bridge section (real features added since docs written)
- [x] **MAN-UPD-P2P-01** — Real RTMP streaming (not simulated) — added to P2P chapter *(2026-05-25)*
- [x] **MAN-UPD-P2P-02** — PTT audio capture — added to P2P chapter *(2026-05-25)*
- [x] **MAN-UPD-P2P-03** — Nostr WebRTC signaling — added to P2P chapter *(2026-05-25)*
- [x] **MAN-UPD-P2P-04** — i18n — all 10 language files updated via auto_translate_manual.cjs *(2026-05-25)*
- [x] **MAN-UPD-P2P-05** — Conductor Hardening (I-P2P) G5/G6/G7 — added to P2P chapter *(2026-05-25)*

### 2.4 — Execution Intelligence section (10 panels listed, some added since)
- [x] **MAN-UPD-EI-01** — All 12 I-series modules listed in execution-intel chapter *(rewrote section 2026-05-25)*
- [x] **MAN-UPD-EI-02** — I2 Shadow Swarm — parallel execution + counterfactual engine *(in updated chapter)*
- [x] **MAN-UPD-EI-03** — I3 Execution Topology Map — live node/edge graph, ring buffer history *(in updated chapter)*
- [x] **MAN-UPD-EI-04** — I8 Signed Contracts — ECDSA P-256 signing, governance check *(in updated chapter)*
- [x] **MAN-UPD-EI-05** — I10 Patch Capsule — console-aware repair agent, repair memory *(in updated chapter)*
- [x] **MAN-UPD-EI-06** — I11 Convergence Verification — agreement scoring, divergence detection *(in updated chapter)*
- [x] **MAN-UPD-EI-07** — I12 Intent Clarity Engine — ambiguity gate, architecture lint, fatigue detector *(in updated chapter)*

### 2.5 — Welcome / Overview section
- [x] **MAN-UPD-WEL-01** — Add AI Colosseum to the feature overview list *(2026-05-25)*
- [x] **MAN-UPD-WEL-02** — Add DugBee to the feature overview list *(2026-05-25)*
- [x] **MAN-UPD-WEL-03** — Add Agent Loop / Conductor IDE to the feature overview list *(2026-05-25)*
- [x] **MAN-UPD-WEL-04** — Updated version reference to v1.1.0 with "What's new in v1.1.0" subsection *(2026-05-25)*
- [x] **MAN-UPD-WEL-05** — Add Savings Meter / Work Ledger to feature list *(2026-05-25)*

### 2.6 — Settings section
- [x] **MAN-UPD-SET-01** — Add policy engine settings — added Policy Engine + Tool Call Budget subsections to Settings chapter *(2026-05-25)*
- [x] **MAN-UPD-SET-02** — Add tool call budget picker documentation — added to Settings chapter *(2026-05-25)*

---

## SECTION 3 — BEE TEMPLATE LIBRARY EXPANSION

> File: `src-tauri/resources/bee_templates.json`
> Was: 48 templates across 7 categories
> Now: 76+ templates including colosseum, ide, savings, governance, bee categories

### 3.1 — Colosseum templates (category: `colosseum`)
- [x] **BEE-COL-01** — "what is colosseum / what is ai colosseum" → explain it's the game arena
- [x] **BEE-COL-02** — "how do I play / how to play colosseum" → explain match types, Ollama requirement
- [x] **BEE-COL-03** — "blackjack / play blackjack" → describe the game
- [x] **BEE-COL-04** — "wordle / play wordle" → describe premium Wordle
- [x] **BEE-COL-05** — "battleship / play battleship" → describe the game
- [x] **BEE-COL-06** — "monopoly / play monopoly" → describe Monopoly in Colosseum
- [x] **BEE-COL-07** — "chess / play chess" → describe Chess match
- [x] **BEE-COL-08** — "connect four / play connect four" → describe Connect Four
- [x] **BEE-COL-09** — "scrabble / play scrabble" → describe Scrabble
- [x] **BEE-COL-10** — "role badge / earn a badge / what are badges" → explain certification system
- [x] **BEE-COL-11** — "human vs human / play against someone / play with friend" → explain HvH mode
- [x] **BEE-COL-12** — "ollama for games / why does colosseum need ollama" → explain local model requirement
- [x] **BEE-COL-13** — "behavior learning / how does ai learn" → explain Phase F learning

### 3.2 — Bee self-awareness templates (category: `bee`)
- [x] **BEE-SELF-01** — "what are you / who are you bee / what is bee" → introduces itself as DugBee
- [x] **BEE-SELF-02** — "how does your voice work / where does your voice come from" → Edge Neural TTS, Jenny Neural
- [x] **BEE-SELF-03** — "can you navigate / can you take me somewhere" → explains navigation + confirm
- [x] **BEE-SELF-04** — "mute / unmute / turn off voice / turn on voice" → mute toggle
- [x] **BEE-SELF-05** — "resize bee / make bee bigger / make bee strip bigger" → drag handles
- [x] **BEE-SELF-06** — "bee history / show history / past questions" → history drawer
- [x] **BEE-SELF-07** — "simon says / can you say / repeat after me / echo" → Simon Says feature explanation *(added 2026-05-25)*

### 3.3 — IDE Agent Loop templates (category: `ide` / `agent`)
- [x] **BEE-IDE-01** — "agent loop / what is agent loop / agentic IDE"
- [x] **BEE-IDE-02** — "conductor mode / what is conductor mode"
- [x] **BEE-IDE-03** — "orchestra panel / what is orchestra"
- [x] **BEE-IDE-04** — "tool call budget / how many tool calls"
- [x] **BEE-IDE-05** — "send plan to IDE / chat to IDE"

### 3.4 — Savings / Ledger templates (category: `savings`)
- [x] **BEE-SAV-01** — "savings meter / how much have I saved / money saved"
- [x] **BEE-SAV-02** — "work ledger / savings proof / proof of savings"
- [x] **BEE-SAV-03** — "how are savings calculated / how does savings work"

### 3.5 — Policy / Governance templates (category: `governance`)
- [x] **BEE-GOV-01** — "policy engine / agent policy / command policy"
- [x] **BEE-GOV-02** — "execution profile / what is an execution profile"
- [x] **BEE-GOV-03** — "governance / audit chain / signed contracts"

### 3.6 — P2P / Collaborate templates (updates to existing)
- [x] **BEE-P2P-01** — Add "push to talk / PTT / voice in p2p" trigger to P2P template *(new `p2p_ptt` template added 2026-05-27)*
- [x] **BEE-P2P-02** — Add "real-time video / stream in p2p / rtmp" trigger *(new `p2p_rtmp` template added 2026-05-27)*

### 3.7 — Navigation: extend existing nav templates
- [x] **BEE-NAV-01** — `nav_colosseum`: "take me to games", "go to arena", "colosseum tab"
- [x] **BEE-NAV-02** — `nav_metrics`: "take me to metrics / go to metrics / usage stats"
- [x] **BEE-NAV-03** — `nav_metrics` confirmed wired
- [x] **BEE-NAV-04** — `nav_skills`: "take me to skills / go to skill builder"
- [x] **BEE-NAV-05** — `nav_translation`: "take me to translation / go to translate"
- [x] **BEE-NAV-06** — `nav_p2p`: "take me to collaborate / go to p2p"
- [x] **BEE-NAV-07** — `nav_browser`: "take me to browser / go to web agent"
- [x] **BEE-NAV-08** — `nav_doc_extractor`: "take me to document extractor / go to docs"
- [x] **BEE-NAV-09** — `nav_manual`: "take me to manual / open manual / where is the manual / help"
- [x] **BEE-NAV-10** — `nav_orchestra`: "take me to orchestra / go to orchestra mode"
- [x] **BEE-NAV-11** — `nav_execution_intel`: "take me to intelligence / go to execution intel"

---

## SECTION 4 — BEE NAVIGATION CAPABILITY (Frontend + Backend work)

- [x] **BEE-FEAT-01** — `navigate_to` field added to `BeeResponse` in `bee.rs`
- [x] **BEE-FEAT-02** — `navigate_to: Option<String>` in `BeeResponse` struct
- [x] **BEE-FEAT-03** — `BeeStrip.tsx`: NavConfirm state, golden confirm pill UI shown when navigate_to present
- [x] **BEE-FEAT-04** — On "Allow", `navigate:tab` custom event fires → App.tsx switches tab
- [x] **BEE-FEAT-05** — On "Cancel", bee says "Ok, I'll stay put!"
- [x] **BEE-FEAT-06** — Confirm pill: golden border, 2 buttons, auto-dismisses after 10s
- [x] **BEE-FEAT-07** — After successful navigation, bee says "Done! You're now in [Tab Name]." via TTS
- [x] **BEE-FEAT-08** — All `nav_*` templates carry `navigate_to` field in JSON
- [x] **BEE-FEAT-09** — Simon Says: "say [text]" / "Simon says [text]" → DugBee speaks arbitrary text *(added 2026-05-25)*

---

## SECTION 5 — AGENT AWARENESS (all agents need full app knowledge)

- [x] **AGT-01** — Audited IDE agent system prompt in `engine.rs` — `build_realtime_context()` now prepends `APP_CONTEXT_BLOCK` *(2026-05-25)*
- [x] **AGT-02** — IDE agent now receives full platform feature inventory via `APP_CONTEXT_BLOCK` in every `build_realtime_context()` call *(2026-05-25)*
- [x] **AGT-03** — Swarm retry path in `engine.rs` also calls `build_realtime_context()` → same APP_CONTEXT_BLOCK injected *(2026-05-25)*
- [-] **AGT-04** — Orchestra prompts use per-instance identity (not system_prompt path); covered by base system_prompt_opt which includes APP_CONTEXT_BLOCK
- [x] **AGT-05** — Manual Agent (`manual_agent.rs`) — directly imports and injects `APP_CONTEXT_BLOCK` into system prompt *(2026-05-25)*
- [x] **AGT-06** — Chat pipeline (`chat_pipeline.rs`) — Roadmap, Task, Handoff agents all import and prepend `APP_CONTEXT_BLOCK` *(2026-05-25)*
- [x] **AGT-07** — `APP_CONTEXT_BLOCK` constant created in `engine.rs` — full feature inventory: all tabs, all modules, all 4 DBs, navigation order *(2026-05-25)*
- [x] **AGT-08** — Verify Central Brain scanner includes Colosseum files, BeeStrip files, new intelligence module files *(WalkDir covers all .tsx/.rs in INDEXABLE_EXTS; verified 2026-05-27)*
- [x] **AGT-09** — Update governance pack documents to match current feature set *(MoreAI Governance.md updated: Colosseum, DugBee, IDE Agent Loop, Execution Intel, Work Ledger, Policy Engine, P2P, nav order, DB inventory, v1.1.0; HASHES.json recalculated + deployed 2026-05-27)*

---

## SECTION 6 — I18N (Manual translations must match English)

> Every new manual section written in English must be translated to all 11 other languages.
> Use `src/i18n/auto_translate_manual.cjs` — run it after all English manual edits are done.

- [x] **I18N-01** — Ran `auto_translate_manual.cjs` for all 10 languages + `translate_long_sections.cjs` for chunked large sections *(2026-05-25)*
- [x] **I18N-02** — All 11 manual JSON files validated (114 keys each, no parse errors) *(2026-05-25)*
- [x] **I18N-03** — Spot-check German (de.json) — 11 smart quotes found, all are legitimate German typographic content values; structural JSON parses clean ✅ *(2026-05-27)*

---

## SECTION 7 — QUALITY CHECKS (run before marking complete)

- [x] **QC-01** — `npx tsc --noEmit` passes clean after all BeeStrip.tsx changes *(passed 2026-05-25)*
- [x] **QC-02** — `cargo check` passes with zero warnings after bee.rs changes *(passed 2026-05-25)*
- [-] **QC-03** — Bee confirms it knows what Colosseum is when asked "what is the Colosseum?" *(requires running app — manual smoke test)*
- [-] **QC-04** — Bee correctly navigates to AI Colosseum with confirm dialog when asked "Bee take me to Colosseum" *(requires running app — manual smoke test)*
- [-] **QC-05** — Bee knows about Savings Meter, Work Ledger, Agent Loop, Conductor Mode *(requires running app — manual smoke test)*
- [-] **QC-06** — Manual section opens without errors for each new section key (dugbee, agent-loop, colosseum, role-badges, savings-meter) *(requires running app — manual smoke test)*
- [x] **QC-07** — All new manual keys present in all 12 language files — auto_translate_manual.cjs was run 2026-05-25 covering all new sections; no manual changes since ✅
- [x] **QC-08** — `manual_body_en.json` parses without error after new sections added *(validated 2026-05-25)*
- [-] **QC-09** — Simon Says "say Hello world" makes DugBee speak "Hello world" exactly *(requires running app — manual smoke test)*

---

## EXECUTION ORDER (recommended)

1. ~~**Section 3** — Bee template expansion~~ ✅ DONE
2. ~~**Section 4** — Bee navigation capability~~ ✅ DONE
3. **Section 1 + 2** — Manual content: ✅ new sections done; existing section updates still pending
4. **Section 5** — Agent awareness audit + patches
5. **Section 6** — i18n translation pass (run `auto_translate_manual.cjs`)
6. **Section 7** — Runtime quality checks

---

*Created: 2026-05-25*
*Updated: 2026-05-27 — All actionable items complete. Runtime QC items (QC-03/04/05/06/09) marked [-] — require manual smoke test in running app.*
*BEE-P2P-01/02 (p2p_ptt + p2p_rtmp templates), AGT-08 (WalkDir verification), AGT-09 (governance doc + hash update), I18N-03 (de.json verified) all done.*
*New chapters: `ollama-status`, `policy-engine`; Updated: welcome, execution-intel, ide, swarm, p2p-bridge, settings*
*APP_CONTEXT_BLOCK injected into: IDE Agent (engine.rs), Manual Agent (manual_agent.rs), Chat Pipeline (chat_pipeline.rs)*
*Source: git log --since="7 days ago" × manual_body_en.json audit × bee_templates.json audit*
