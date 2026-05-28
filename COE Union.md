# COE Union — Cognitive Operating Environment
## Full Vision + Task List

> "We do everything together."
> — Doug Trier, May 2026

---

## Vision

COE transforms the AI spokesperson from a per-feature tool into a **persistent companion** that
travels with the user across every part of the application. When COE is ON, the AI is never "put
down" — it moves with you, sees what you see, speaks when relevant, and collaborates in real time
across every tab: Chat, IDE, Music, Web, Collaborate, Games, Voice, and beyond.

The single ⚡ COE button in the top-right header (right of About) activates this global layer.

---

## What Is Already Built (Shipped)

| Component | Status | Notes |
|---|---|---|
| COE toggle button — global header | ✅ Shipped 2026-05-27 | Right of "About"; glow + pulse animation when active |
| COE info modal | ✅ Shipped 2026-05-27 | ℹ️ button next to COE; explains vision |
| `coe_active` localStorage key | ✅ Shipped | Shared across App.tsx + IdeWorkspace via StorageEvent |
| IDE active-file + cursor-line injection | ✅ Shipped | Injected into every agent turn when `coe_active = true` |
| DugBee voice conversation (D4) | ✅ Shipped | Wake word, PTT, conversation mode, TTS |
| DugBee Ambient Intelligence (D10) | ✅ Shipped | "Catch me up" — aggregates screen, meeting, work-assist context |
| D9 Screen Awareness | ✅ Shipped | Detects active application, summarises screen |
| Voice silence fix | ✅ Shipped 2026-05-27 | 10 s patience window → 3 s (more natural back-and-forth) |

---

## What Needs to Be Built

---

### COE-1 — Application Tab Awareness

**Goal:** When the user switches tabs, COE knows which tab they're in and can comment
intelligently — once per tab, not repeatedly.

**Tasks:**

- [ ] **COE-1-1** Emit a global `coe:tab_changed` event from App.tsx whenever `activeTab` changes
  - Payload: `{ tab: string, label: string, timestamp: number }`
  - Only emit when `coeActive === true`

- [ ] **COE-1-2** In `BeeStrip.tsx`, listen for `coe:tab_changed`
  - Track `lastGreetedTab: string` in a ref — never greet the same tab twice in a row
  - Cooldown: 60 seconds minimum between tab-change greetings (even for different tabs)
  - If DugBee is currently speaking or processing: queue the greeting, don't interrupt

- [ ] **COE-1-3** Tab greeting messages (natural, not robotic)
  - Chat → *"Back in Chat — want to continue where we left off, or start something new?"*
  - IDE → *"Write Code tab — want me to pick up where the agent left off?"*
  - Music → *"Music Studio — what are we making?"*
  - Web → *"AI Web — want to research something together?"*
  - Collaborate → *"Collaborate tab — joining a session or starting one?"*
  - Colosseum → *"Colosseum — running a match or just watching?"*
  - Platform → *"Platform settings — need help with something specific?"*
  - Only greet if `coeActive === true` and DugBee's brain is active

- [ ] **COE-1-4** "Don't repeat" guard
  - Store `{ tab: string, greetedAt: number }` in a ref
  - If user returns to a tab within 5 minutes of the last greeting: stay silent
  - Longer than 5 min: greet again (user was away long enough to benefit from context reset)

---

### COE-2 — Full App Context Feed

**Goal:** When COE is ON, the AI spokesperson gets a live context packet every turn that
describes the full application state — not just the IDE file.

**Tasks:**

- [ ] **COE-2-1** Create `coe_context.rs` — `CoeContextPacket` struct
  ```rust
  pub struct CoeContextPacket {
      pub active_tab: String,
      pub ide_file: Option<String>,
      pub ide_cursor_line: Option<i64>,
      pub ide_agent_running: bool,
      pub ide_last_agent_summary: Option<String>,
      pub chat_active_session_id: Option<String>,
      pub chat_last_message_preview: Option<String>,
      pub voice_active: bool,
      pub ambient_summary: Option<String>,
      pub timestamp: String,
  }
  ```

- [ ] **COE-2-2** Tauri command `get_coe_context() -> CoeContextPacket`
  - Reads from `WorkspaceContextStore` (existing, in `agent_tools.rs`)
  - Reads from `AmbientContextPacket` (existing, in `ambient_context.rs`)
  - Combines into a single CoeContextPacket

- [ ] **COE-2-3** Inject `CoeContextPacket` into DugBee's brain prompt when `coe_active = true`
  - In `voice_conductor.rs` or `bee.rs`, call `get_coe_context()` before each brain call
  - Prepend a structured system block:
    ```
    [COE CONTEXT]
    Active tab: IDE — Write Code
    Active file: src/commands/agent_tools.rs (line 847)
    Agent: running — 12 tool calls, last action: "Reading IdeWorkspace.tsx"
    Chat: session active, last message 3 min ago
    ```
  - Keep it under 200 tokens — brief and structured, not verbose

- [ ] **COE-2-4** Frontend: push tab change to backend when `coeActive` changes or tab switches
  - Call `update_workspace_context` with `active_tab` field on every tab switch when COE is ON

---

### COE-3 — AI Cursor (Visual Guidance)

**Goal:** When the AI wants to guide the user to something in the UI, it can move a
second cursor pointer to that element. The AI cursor is a distinct visual (different color,
branded pointer) that animates to the target position.

**Tasks:**

- [ ] **COE-3-1** `AiCursor.tsx` — transparent full-screen overlay component (pointer-events: none)
  - Renders a single animated cursor at position `{ x, y }`
  - Style: small circular glow in accent color with DugBee bee icon (16×16) at center
  - Animates smoothly via CSS transition (0.3s ease) when position changes
  - Only rendered when `coeActive === true` and `aiCursorPos` is non-null

- [ ] **COE-3-2** Global `AiCursor` state in App.tsx
  - `aiCursorPos: { x: number; y: number } | null`
  - `aiCursorTarget: string | null` — aria-label or element description for context
  - Exposed via a simple `window.setCoeAiCursor(pos, target)` helper so any component can animate the cursor

- [ ] **COE-3-3** Element locator utility `coeLocate(selector: string): { x, y } | null`
  - Takes a CSS selector or aria-label
  - Returns the center coordinates of the element using `getBoundingClientRect()`
  - Used by DugBee response parser to extract `[POINT: selector]` directives

- [ ] **COE-3-4** DugBee response parser — detect pointer directives
  - AI response can include `[POINT: #btn-about]` or `[POINT: .ide-mode-btn:first-child]`
  - BeeStrip strips these from spoken text but calls `coeLocate` + `window.setCoeAiCursor`
  - Cursor appears, holds for 3 seconds, then fades

- [ ] **COE-3-5** System prompt addition for COE-aware brains
  - When `coe_active = true`, add to DugBee's system prompt:
    ```
    You can guide the user visually by including [POINT: selector] in your response.
    Use CSS selectors or button text. Example: [POINT: #btn-coe] or [POINT: "Orchestrate"].
    Strip this from your spoken text — it is visual-only.
    ```

---

### COE-4 — Spokesperson Session Persistence

**Goal:** The spokesperson AI doesn't reset when the user changes tabs. It has a persistent
session that carries full conversation history across the entire app.

**Tasks:**

- [ ] **COE-4-1** `coe_session.rs` — persistent COE conversation store
  - Table `coe_turns` in `more_ai.db` (new migration)
  - Columns: `id, session_id, role (user/assistant), content, tab_context, timestamp`
  - A COE session starts when COE is turned ON and ends when turned OFF

- [ ] **COE-4-2** COE session ID managed in App.tsx
  - On COE enable: generate UUID, store in state + localStorage as `coe_session_id`
  - On COE disable: call `end_coe_session` command, clear session ID

- [ ] **COE-4-3** DugBee brain calls include COE session history
  - Last N turns (configurable, default 10) prepended to brain prompt as conversation context
  - This gives the spokesperson memory of what was said 3 tabs ago

- [ ] **COE-4-4** "What did we talk about?" voice command
  - Intent in `bee.rs`: "what did we talk about" / "catch me up on our conversation" / "what was that you said earlier"
  - Retrieves last 5 COE turns from DB, summarises, speaks

---

### COE-5 — Voice Response Latency Improvement

**Goal:** Conversation feels natural — response within 1–2 seconds of the user finishing speaking,
not 5–10 seconds.

**Current state:** Web Speech API fires `onresult` immediately when the user stops speaking.
The latency is AI model inference time, not our code. The 10s → 3s silence fix (shipped) helps
the patience window but not the inference speed.

**Tasks:**

- [ ] **COE-5-1** Brain pre-warm — on COE enable, ping the active brain
  - Call `dugbee_ping_brain` on COE enable to wake the model from idle
  - For Ollama: a single `/api/generate` with 1-token prompt loads the model into VRAM

- [ ] **COE-5-2** Streaming TTS — don't wait for full response before speaking
  - Current: full response text assembled → single TTS call → spoken
  - Target: sentence-by-sentence streaming — speak first sentence while rest generates
  - Requires TTS server to accept sentence chunks and queue them with no gap

- [ ] **COE-5-3** Local-first routing for COE turns
  - COE conversational turns are short — "What would you like to do here?" — not deep reasoning
  - Force COE ambient turns to local brain (BitNet / fastest Ollama model) even when a premium
    brain is selected for normal DugBee responses
  - Only escalate to premium brain if the user explicitly asks a complex question

- [ ] **COE-5-4** Silence end-detection tuning — per-user calibration
  - Allow user to set their preferred silence threshold in Voice settings: 0.8s / 1.5s / 3s
  - Default: 1.5s (good for most speakers; previous default was 10s)
  - Stored in `localStorage('coe_silence_ms')`

---

### COE-6 — Per-Tab COE Collaboration Modes

**Goal:** COE knows what to do in each tab and behaves differently — collaborating, not just watching.

**Tasks:**

- [ ] **COE-6-1** **Chat tab** — COE injects spokesperson persona into chat context
  - When COE is ON in Chat, the spokesperson is always one of the responding models
  - It speaks with the user's chosen voice and has memory of the COE session

- [ ] **COE-6-2** **Music tab** — COE narrates generation progress
  - When music is generating, spokesperson says: *"Generating 30 seconds — using ACE Step with jazz style. Should be ready in about 45 seconds."*
  - On completion: *"Done — want to hear it, or should I tweak the prompt?"*

- [ ] **COE-6-3** **AI Web tab** — COE co-browses
  - When user navigates to a page, spokesperson can summarise it: *"That's a documentation page for SQLx. Want me to find the part about migrations?"*
  - Uses existing `webview2_extract_text` tool

- [ ] **COE-6-4** **Colosseum tab** — COE provides match commentary
  - When a match is running, spokesperson provides brief commentary on agent performance
  - "Model A is taking a more aggressive approach — 3 tool calls in 2 turns. Model B is slower but thorough."

- [ ] **COE-6-5** **Collaborate (P2P) tab** — COE announces peer joins/leaves
  - *"Your peer just joined — they're viewing the same file you are."*
  - *"Peer left the session."*

---

## Implementation Order (Recommended)

| Priority | Phase | Effort | Payoff |
|---|---|---|---|
| 1 | COE-1 Tab Awareness | 2–3 hours | Immediate — user feels companion effect first launch |
| 2 | COE-5-1 Brain pre-warm | 30 min | Cuts first-response latency by 1–2s |
| 3 | COE-5-4 Silence threshold setting | 1 hour | User-tunable, fixes the "forever wait" perception |
| 4 | COE-2 Full App Context Feed | 3–4 hours | IDE + tab context in every DugBee turn |
| 5 | COE-4 Spokesperson Session Persistence | 4–5 hours | Memory across tabs — feels like a real companion |
| 6 | COE-3 AI Cursor | 4–6 hours | Visual guidance — the "wow" feature |
| 7 | COE-6 Per-Tab Collaboration Modes | 6–8 hours | Deep per-tab intelligence |
| 8 | COE-5-2 Streaming TTS | 4–6 hours | Sub-second first-word latency |

---

## Shipped This Session (2026-05-27)

- ✅ COE button moved to global app header (right of About)
- ✅ ℹ️ info button with full COE vision description
- ✅ `StorageEvent` broadcast — IdeWorkspace syncs with header button instantly
- ✅ COE removed from IDE agent perms bar (global header is canonical)
- ✅ Voice silence patience window: 10 s → 3 s (natural conversation cadence)

---

*Created: 2026-05-27*
*Owner: Doug Trier / Trier OS*
