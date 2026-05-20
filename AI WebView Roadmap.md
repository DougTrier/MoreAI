# AI WebView — Roadmap

**Feature location:** Top-level nav tab — "AI WebView"
**Current state:** Agent web browsing handled via Playwright (retained for app UI testing only — not agent use)
**Vision:** An AI-native operational browsing environment built into More AI where the user and AI agents share the same viewport, control passes instantly between human and agent, every agent action is governed by an explicit permission tier, and the system compounds operational intelligence over time through observation, semantic modeling, and workflow memory.

---

## What This Is — And What It Is Not

This is not a stealth browser. It is not a scraper framework. It is not browser automation.

This is a **governed human-agent operational workspace** — a shared execution surface where:

- The browser is real (the user's actual Edge/WebView2 installation)
- The user is real (always present, always interruptible, always in control)
- The environment is real (actual profile, cookies, history, GPU, TLS identity)
- The workflow is collaborative (agent proposes, user approves, both observe)

The detection-resistance characteristics emerge naturally from these properties — not from spoofing, patching, or simulation. Most stealth frameworks try to *simulate* legitimacy. This architecture *inherits* it from the user's actual environment.

**Do not frame this as "stealth browsing."**
The correct framing: **AI co-navigation** · **shared operational browser** · **AI-native operational environment**

---

## Architectural Invariants (Non-Bypassable)

These are hard rules enforced in Rust before any action is dispatched. They cannot be overridden by agent instructions, swarm tasks, or configuration. They protect user trust, product integrity, and legal defensibility.

**INV-1: The agent never acts invisibly.**
No hidden tabs. No background interaction. No invisible transactions. No silent form submission. No detached headless mode. Every agent action is visible to the user before and during execution. This invariant is what keeps the system in "co-pilot" territory and out of "autonomous actor" territory.

**INV-2: Permission tiers are enforced in Rust before dispatch.**
Every action is classified by tier before it reaches the browser. Tier escalation cannot be bypassed by the agent, the swarm, or any external caller.

```
READ_ONLY      → inspect, extract, screenshot         → automatic, no user approval
INTERACTIVE    → navigate, click, scroll              → shown to user, 3s cancel window
FORM_FILL      → type into fields, edit values        → explicit user acknowledgement required
TRANSACTIONAL  → submit forms, confirm dialogs        → hard user confirmation, no timeout
```

**INV-3: Observation Mode is the default for first contact with any domain.**
The agent does not take actions on a domain it has never observed. First session = observe only. Autonomy is earned, not assumed.

**INV-4: COM interface is the primary control path. CDP is instrumentation only.**
Agent actions are dispatched via the native `ICoreWebView2` COM interface, not a CDP WebSocket. CDP is only opened when active debugging is needed (developer use). This keeps the process topology identical to a normal embedded application — not a remote-controlled browser.

**INV-5: Transactional actions on financial, government, or healthcare portals require explicit user re-authentication.**
Even if the user has previously approved TRANSACTIONAL tier for a domain, these categories require a fresh user confirmation for each submission. The list is user-configurable, not hardcoded.

---

## Architecture

Three independent layers. Each is replaceable without affecting the others.

```
┌─────────────────────────────────────────────────────────┐
│  LAYER 1 — VIEWPORT (React + WebView2)                  │
│  Address bar · Tab strip · Nav controls · Action feed   │
│  Permission tier indicator · Control state display      │
└──────────────────────┬──────────────────────────────────┘
                       │ Tauri events + invoke()
┌──────────────────────▼──────────────────────────────────┐
│  LAYER 2 — CONTROL BUS (Rust)                           │
│  ICoreWebView2 COM interface (primary)                  │
│  CDP WebSocket (instrumentation/debug only)             │
│  Permission enforcer · Action classifier · Dispatcher   │
│  Semantic page model store · Domain confidence store    │
└──────────────────────┬──────────────────────────────────┘
                       │ governed action structs
┌──────────────────────▼──────────────────────────────────┐
│  LAYER 3 — INTENT TRANSLATION ENGINE (Rust)             │
│  Bézier mouse paths · Gaussian keystroke timing         │
│  Scroll physics · Reading pauses · Per-session seeding  │
│  (Only reached after permission tier clears)            │
└─────────────────────────────────────────────────────────┘
```

### Why COM-Primary Changes the Detection Profile

When a browser is controlled via CDP, detection stacks see:
- DevTools Protocol attachment in process tree
- Specific V8 runtime flags enabled by the debugger
- Event loop latency characteristics under instrumentation
- CDP-specific header patterns in WebSocket traffic

When the same browser is controlled via `ICoreWebView2` COM:
- Process topology is identical to a normal embedded application
- No debugger attachment signatures
- Agent behavior resembles accessibility tooling or enterprise desktop automation
- The control relationship is internal to the application process, not an external debug harness

This is not a minor tuning detail. It is a fundamental architectural distinction.

### The Inherited Legitimacy Advantage

WebView2 uses the user's actual Edge installation:
- Browser age and install history: real
- Cookies and local storage: real (accumulated from actual use)
- TLS fingerprint and certificate store: real
- GPU stack, codec paths, hardware acceleration: real
- Font enumeration: real (user's actual installed fonts)
- Browsing history pattern: real (prior user sessions)
- Extension environment: real

This is structurally stronger than any framework that ships its own Chromium, because those frameworks must *simulate* legitimacy. We inherit it.

### Technology Decisions

| Concern | Decision | Rationale |
|---|---|---|
| Renderer | WebView2 (already in Tauri) | Zero additional binary; real browser fingerprint |
| Primary control | `ICoreWebView2` COM interface | No CDP attachment signals; resembles embedded app |
| Secondary control | CDP (optional, debug only) | Full DOM/network access when needed |
| CDP client | `chromiumoxide` (Rust) | Async, full coverage, only loaded when CDP mode active |
| Intent math | Pure Rust (`rand` crate only) | No dependencies; fully deterministic from seed |
| Page model store | `more_ai.db` — `webview_page_models` table | Semantic maps persist across sessions |
| Domain confidence | `more_ai.db` — `webview_domain_confidence` table | Confidence scores compound over time |
| Playwright | Retained in `e2e/` for app UI testing | Not modified, not touched by this feature |

---

## Phase W1 — AI WebView Tab + Basic Browser UI

*Goal: A navigable WebView2 panel exists as a top-level tab. User can browse the real web from inside More AI.*

### W1.1 — Top-level nav tab ✅
- [x] Add "AI WebView" pill to `src/App.tsx` top-level nav (after Collaborate)
- [x] Route `activeTab === 'webview'` to `AIWebViewWorkspace` component
- [x] `i18n` key `app.tab.webview` added to all 11 locale files
- [x] All i18n JSON files validated — zero parse errors

### W1.2 — AIWebViewWorkspace component ✅
- [x] `src/components/AIWebViewWorkspace.tsx` created with copyright header
- [x] Split-pane layout: browser panel (left/main) + agent action feed (right sidebar, collapsible)
- [x] Permission tier indicator visible at all times (badge showing current tier ceiling)
- [x] Control state indicator: "You are in control" / "Agent is browsing" always visible

### W1.3 — Browser chrome UI ✅
- [x] Address bar with URL display and manual navigation (Enter to navigate)
- [x] Back / Forward / Reload buttons wired to Tauri invoke
- [x] Security indicator (🔒 HTTPS / ⚠ HTTP)
- [x] Page title display in tab strip
- [x] Loading progress indicator

### W1.4 — WebView2 navigable panel ✅
- [x] Rust command `webview_navigate(url: String)` — validates URL against domain policy, then navigates
- [x] Rust commands: `webview_go_back()`, `webview_go_forward()`, `webview_reload()`
- [x] Tauri event `webview:navigation_committed` → React updates address bar + title
- [x] Tauri event `webview:page_loaded` → React clears loading indicator
- [x] Tauri event `webview:title_changed` → React updates tab title

### W1.5 — Basic tab management ✅
- [x] Up to 8 browser tabs (beyond that, oldest inactive tab closes)
- [x] New tab opens a local home page (search bar + recent sites + bookmarks)
- [x] Tab close button; active tab highlighted
- [x] Tabs preserved in React state — switching tabs restores URL

### W1.6 — Phase W1 Acceptance ✅
- [x] User can type a URL, press Enter, and navigate to real external sites
- [x] Back/Forward/Reload work correctly
- [x] Multiple tabs open without conflict
- [x] Permission tier badge visible at all times
- [x] Zero Rust warnings, zero TypeScript errors

---

## Phase W2 — COM + CDP Control Bus (Rust)

*Goal: Rust controls the WebView2 instance via the native ICoreWebView2 COM interface. CDP is available as optional instrumentation. Permission tier enforcer sits here.*

### W2.1 — ICoreWebView2 COM interface (primary) ✅
- [x] `WebviewController` struct wraps WebView2 via Tauri's `WebviewWindowBuilder` (which wraps `ICoreWebView2` internally)
- [x] State managed as `Arc<Mutex<AiWebViewState>>` in Tauri state
- [x] Navigation via `WebviewWindow::navigate()` — no CDP needed
- [x] JavaScript execution via `WebviewWindow::eval()` — returns result string
- [x] DOM query via `eval()` running `document.querySelectorAll` — returns JSON
- [x] Event subscription via `on_navigation`, `on_document_title_changed`, `on_page_load`

### W2.2 — Permission tier enforcer ✅
- [x] `ActionTier` enum: `ReadOnly`, `Interactive`, `FormFill`, `Transactional`
- [x] `AgentActionKind` enum — all action types classified with `.tier()` method
- [x] `webview_check_tier(action_kind)` — enforces tier ceiling before dispatch
- [x] `webview_set_permission_ceiling(tier)` — user-controlled ceiling gate
- [x] Tier rank comparison via `tier_rank()` — no bypass path

### W2.3 — DOM inspection commands ✅
- [x] `webview_find_elements(selector)` → `Vec<ElementInfo>` (tag, text, rect, attributes)
- [x] `webview_get_page_text()` → visible text stripped of scripts/styles, with word count
- [x] `webview_screenshot()` → viewport metadata (visual capture in W2 Phase 2 via CapturePreview)
- [x] `webview_get_interactive_elements()` → buttons, inputs, links, selects visible in viewport
- [x] All DOM commands are `ReadOnly` tier — no user approval needed

### W2.4 — CDP instrumentation (secondary, opt-in)
- [ ] CDP WebSocket connection via `chromiumoxide` opened only when developer instrumentation requested
- [ ] `webview_enable_cdp()` command — gated behind developer mode setting
- [ ] When CDP is active: network request monitoring, response body inspection, performance timeline
- [ ] CDP session closed when developer mode disabled
- [ ] INV-4 enforced: CDP never open during normal agent operation

### W2.5 — Page state machine ✅
- [x] States: `idle` | `loading` | `complete` (navigating/interactive/error derivable from is_loading + url)
- [x] `webview_get_page_state()` command returns current page state
- [x] `webview:page_loaded` event fired when page finishes loading
- [ ] Full state machine with `navigating` / `interactive` / `error` states and Tauri event emission

### W2.6 — Phase W2 Acceptance (partial)
- [x] Agent can query DOM and receive element data — no CDP session open
- [x] Permission enforcer implemented — blocks FormFill without ceiling grant
- [ ] CDP opens and closes cleanly (W2.4 deferred)
- [x] Zero TypeScript errors

---

## Phase W3 — Observation Mode

*Goal: The agent can watch and learn from a browsing session without taking any action. Builds the semantic page model that all future autonomous operation depends on. First contact with any domain is always Observation Mode.*

### W3.1 — Observation session
- [ ] `ObservationSession` struct: domain, start_time, page_models: Vec<PageModel>, interaction_log: Vec<ObservedInteraction>
- [ ] `webview_start_observation(domain: String)` command — sets browser to observe-only mode
- [ ] In observation mode: all agent action commands return `Err("Observation mode active — no actions permitted")`
- [ ] `webview_stop_observation()` — finalizes and stores page models
- [ ] INV-3 enforced: first session on any unknown domain automatically enters Observation Mode

### W3.2 — Semantic page model construction
- [ ] On `DOMContentLoaded`: extract `PageModel`
  - [ ] `title`, `url`, `canonical_url`
  - [ ] `headings: Vec<{level, text, selector}>`
  - [ ] `interactive_elements: Vec<{tag, type, label, selector, rect, role}>`
  - [ ] `forms: Vec<{selector, fields: Vec<FieldModel>, submit_selector}>`
  - [ ] `navigation_landmarks: Vec<{role, label, selector}>`
  - [ ] `async_load_regions: Vec<selector>` — regions that change after initial load
  - [ ] `page_hash` — structural hash of DOM skeleton (excludes dynamic content)
- [ ] `PageModel` serialized to JSON, stored in `webview_page_models` table keyed by `(domain, url_pattern)`
- [ ] Multiple models per domain (homepage, login page, listing page, detail page) stored separately

### W3.3 — Observed interaction logging (human-driven)
- [ ] While user browses in Observation Mode, DOM mutation observer tracks:
  - [ ] Elements clicked (selector, text, timestamp)
  - [ ] Fields typed into (selector, field label — NOT content)
  - [ ] Navigation events (from_url, to_url, trigger)
  - [ ] Modals/overlays that appeared (selector, content summary)
  - [ ] Dynamic regions that loaded asynchronously
- [ ] Observations stored in `webview_interaction_log` table
- [ ] Content of typed fields is NEVER stored (privacy invariant)

### W3.4 — Workflow pattern recognition
- [ ] After 2+ observations on the same domain, `detect_workflow_pattern(domain)` runs
- [ ] Identifies repeated sequences: login flow, search flow, pagination flow, checkout flow
- [ ] Workflow patterns stored in `webview_workflows` table with confidence score
- [ ] Patterns surfaced to agent as available named workflows: "I know how to log in to this site"

### W3.5 — DOM drift detection
- [ ] On each new visit to a known page, compute current `page_hash`
- [ ] Compare against stored model's `page_hash`
- [ ] If hash differs: diff semantic models (element-level), classify change:
  - [ ] `minor` — cosmetic / content change, model still usable
  - [ ] `moderate` — interactive elements moved or relabeled, model needs update
  - [ ] `breaking` — critical selectors missing, workflow likely broken
- [ ] `webview:drift_detected` Tauri event emitted with drift classification and details
- [ ] Agent pauses on `breaking` drift and asks user for guidance
- [ ] On `moderate` drift: agent flags uncertainty before attempting workflow

### W3.6 — Phase W3 Acceptance
- [ ] First visit to any new domain automatically enters Observation Mode
- [ ] PageModel accurately captures interactive elements and form structure
- [ ] After 3 user sessions on a site, workflow patterns are detected and stored
- [ ] DOM drift correctly identified when site structure changes
- [ ] Observation Mode blocks all agent actions

---

## Phase W4 — Intent Translation Engine (Rust)

*Goal: Every agent action is translated through a behavioral simulation before reaching the browser. No raw synthetic events reach the COM interface.*

### W4.1 — Session profile seeding
- [ ] `IntentSession` struct: created once per browser session, holds per-session random seed
- [ ] From seed: WPM mean (160–320), WPM variance, mouse speed factor, error rate (0.5–3%), scroll momentum, hover dwell range
- [ ] `IntentSession` stored as Tauri state — survives page navigations, reset on new session
- [ ] Two sessions with identical tasks produce different timing signatures (verified via log comparison)

### W4.2 — Mouse movement simulation
- [ ] `intent_move_mouse(target_x, target_y)` — Bézier path from current position to target
  - [ ] Control points randomized from session speed factor and move distance
  - [ ] Velocity profile: ease-in → peak → ease-out with Gaussian jitter at each step
  - [ ] Micro-tremor: ±1–3px noise per step at simulated 60fps
  - [ ] Overshoot on fast long-distance moves: 5–12% past target, correction arc back
- [ ] Dispatched via COM `ICoreWebView2::ExecuteScript` — synthetic `MouseEvent` objects
- [ ] Current position tracked in `IntentSession`

### W4.3 — Click simulation
- [ ] `intent_click(selector)` — find element via COM → move mouse → dwell (50–400ms) → mousedown → hold (80–250ms) → mouseup
- [ ] `intent_double_click(selector)` — two clicks with realistic inter-click timing (80–180ms)
- [ ] `intent_right_click(selector)` — right button path
- [ ] Random sub-pixel offset within element bounds (not always center)

### W4.4 — Keyboard input simulation
- [ ] `intent_type(text)` — per-character delays from session Gaussian WPM model
  - [ ] Burst-and-pause rhythm: bursts of 3–8 characters, occasional 100–400ms natural pauses
  - [ ] Error injection at session error rate: substitution → backspace → correction
  - [ ] Shift key timing for uppercase/symbols modeled separately
- [ ] `intent_key(key)` — single key (Enter, Tab, Escape, arrows) with realistic timing
- [ ] `intent_clear_and_type(selector, text)` — click → select-all → type

### W4.5 — Scroll simulation
- [ ] `intent_scroll(direction, distance_px)` — physics-based momentum
  - [ ] Acceleration: ramp up over first 20% of distance
  - [ ] Peak velocity: session-seeded
  - [ ] Deceleration: logarithmic curve
  - [ ] Overshoot: 5–15% past target, ease back
- [ ] `intent_scroll_to_element(selector)` — scroll until element centered in viewport

### W4.6 — Reading pause simulation
- [ ] `intent_reading_pause()` — called automatically after page load
  - [ ] Duration: `clamp(word_count / 250 * 60_000ms, 800ms, 8_000ms)`
- [ ] Short gaze pauses (200–600ms) inserted between sequential actions on same page
- [ ] Longer pause (1–3s) before submitting a form or clicking a CTA

### W4.7 — Phase W4 Acceptance
- [ ] Mouse paths are visibly curved in screenshot sequences — no straight-line moves
- [ ] Two identical tasks produce observably different timing (log comparison confirms)
- [ ] No COM errors from any intent action
- [ ] Reading pause proportional to page word count

---

## Phase W5 — Agent Integration & Permission Tiers

*Goal: Agents in Chat and Swarm dispatch tasks to the AI WebView. Every action passes through the permission tier enforcer. Users see and control what the agent does.*

### W5.1 — Semantic action API
- [ ] Agent action types defined in Rust with tier classification:
  - [ ] `Navigate { url }` → `Interactive`
  - [ ] `Click { selector }` → `Interactive`
  - [ ] `Scroll { direction, distance }` → `Interactive`
  - [ ] `ExtractText { selector? }` → `ReadOnly`
  - [ ] `ExtractTable { selector }` → `ReadOnly`
  - [ ] `Screenshot {}` → `ReadOnly`
  - [ ] `ReadPage {}` → `ReadOnly`
  - [ ] `WaitForElement { selector, timeout_ms }` → `ReadOnly`
  - [ ] `TypeField { selector, text }` → `FormFill`
  - [ ] `ClearAndType { selector, text }` → `FormFill`
  - [ ] `SubmitForm { selector }` → `Transactional`
  - [ ] `ClickConfirm { selector }` → `Transactional`
- [ ] All actions serializable as JSON for audit log

### W5.2 — Action queue with tier gating
- [ ] `WebviewActionQueue` — ordered queue in Tauri state
- [ ] Before enqueue: classify tier → check domain confidence → check approval state
- [ ] `ReadOnly` actions: execute immediately, no queue delay
- [ ] `Interactive` actions: queued, shown to user, 3s cancel window before execution
- [ ] `FormFill` actions: queued, shown with explicit acknowledge button, no timeout
- [ ] `Transactional` actions: queued, hard confirmation modal, explicit typed confirmation for new domains
- [ ] INV-2 enforced: queue processor checks tier gate before every dequeue

### W5.3 — Action feed UI
- [ ] Scrollable feed of pending, executing, and completed actions in right sidebar
- [ ] Pending: action description + tier badge + countdown (Interactive) or Acknowledge button (FormFill/Transactional)
- [ ] Executing: animated spinner + action description
- [ ] Completed: checkmark + extracted data preview
- [ ] Failed: red X + plain-English reason
- [ ] "Skip" button on pending actions
- [ ] "Cancel All" button clears queue, returns to user control

### W5.4 — Dispatch from Chat
- [ ] Agent in Chat calls `webview_dispatch_task(task_description: String)`
- [ ] LLM generates action sequence from task description and stored page model (if domain known)
- [ ] Extraction results auto-appended to Chat context
- [ ] Agent reports findings with source URLs

### W5.5 — Dispatch from Swarm
- [ ] Swarm lane assignable to "Web Research" role
- [ ] Swarm coordinator issues web tasks, receives structured results, passes to analysis lanes
- [ ] All swarm-issued actions go through the same tier enforcer — no privileged path

### W5.6 — Phase W5 Acceptance
- [ ] Interactive action shows 3s countdown and is cancellable
- [ ] FormFill action shows Acknowledge button and waits indefinitely
- [ ] Transactional action shows confirmation modal and does not proceed without it
- [ ] Swarm-issued actions go through the same gates as user-issued actions
- [ ] Chat receives extracted data after research task completion

---

## Phase W6 — Confidence-Gated Autonomy

*Goal: The agent earns autonomy per domain over time. Trust is measurable, explainable, and revocable. The system never assumes it can do more than it has demonstrated it can do safely.*

### W6.1 — Domain confidence store
- [ ] `DomainConfidence` struct: `{ domain, observation_sessions, successful_actions, failed_actions, last_drift_classification, max_earned_tier, user_overrides }`
- [ ] Stored in `webview_domain_confidence` table in `more_ai.db`
- [ ] Loaded at browser session start for all domains in history
- [ ] Updated after every action completion or failure

### W6.2 — Confidence scoring
- [ ] Score computed from: `(successful_actions * 1.0) - (failed_actions * 2.0) + (observation_sessions * 0.5)`
- [ ] Score thresholds determine maximum earned tier:
  - [ ] Score < 2.0 → ceiling: `ReadOnly`
  - [ ] Score 2.0–5.0 → ceiling: `Interactive`
  - [ ] Score 5.0–10.0 → ceiling: `FormFill`
  - [ ] Score > 10.0 + explicit user grant → ceiling: `Transactional`
- [ ] `breaking` drift event resets ceiling to `ReadOnly` for that domain
- [ ] `moderate` drift event drops ceiling one tier

### W6.3 — Autonomy progression UX
- [ ] First run on new domain: agent states "This is my first time on this site. I will observe only."
- [ ] After observation + 2 successful Interactive actions: "I have learned how to navigate this site. I can now [list of known workflows]."
- [ ] Tier ceiling visible in browser chrome as badge
- [ ] User can manually grant or revoke a tier ceiling for any domain in Settings → AI WebView

### W6.4 — Suggested action mode (second run)
- [ ] Before second-run autonomy: agent shows action plan as suggestions, not executions
- [ ] Each suggestion: "I plan to [click X / navigate to Y / fill field Z]. Approve?"
- [ ] Batch approval available: "Approve all READ_ONLY and INTERACTIVE for this session"
- [ ] Individual override: "Skip this step" or "I'll do this one"

### W6.5 — Confidence recovery
- [ ] After `breaking` drift: agent re-enters Observation Mode for that domain
- [ ] After observing updated page model: confidence resumes from previous score × 0.5 (not reset to zero)
- [ ] Recovery is automatic — no user action needed to resume progression

### W6.6 — Phase W6 Acceptance
- [ ] First visit to new domain enters Observation Mode automatically
- [ ] Confidence score increases correctly after successful actions
- [ ] Drift event correctly drops tier ceiling
- [ ] User can manually adjust tier ceiling per domain
- [ ] Batch approval flow works cleanly

---

## Phase W7 — Shared Control (Co-Pilot Model)

*Goal: User and agent share the browser. Control transfers instantly. The agent observes and learns from user corrections. INV-1 enforced throughout.*

### W7.1 — Control state machine
- [ ] States: `user_control` | `agent_queued` | `agent_executing` | `transferring`
- [ ] `webview:control_state` event emitted on every transition
- [ ] In `user_control`: action queue paused; user has full browser interaction
- [ ] In `agent_executing`: user viewport shows action; user can intercept
- [ ] INV-1 enforced: no state exists in which agent acts without visible indicator

### W7.2 — Take Over
- [ ] Persistent "Take Over" button visible when agent is in any active state
- [ ] Click: immediately pauses queue, emits `webview:user_took_control`, switches to `user_control`
- [ ] In-progress action completes before pause (never interrupts mid-type or mid-click)
- [ ] Toast: "You have control. The agent is paused."

### W7.3 — Hand Back
- [ ] "Hand Back to Agent" button visible when user has taken over
- [ ] On click: agent receives `webview:user_actions_summary` — diff of what changed while user had control
  - [ ] Navigation events (url changes)
  - [ ] Elements clicked (selector, label)
  - [ ] Fields changed (selector, label — NOT content)
  - [ ] Summary excludes all field values (privacy)
- [ ] Agent updates action queue: skips steps user already completed
- [ ] Agent states: "I can see you [navigated to X / filled the email field]. Continuing from here."

### W7.4 — Pending action preview (INV-1 implementation)
- [ ] Next queued action always shown prominently: "About to [action] in 3s"
- [ ] Visual countdown bar
- [ ] "Skip" and "Cancel All" always accessible
- [ ] No action executes without the user seeing it first

### W7.5 — Agent learning from user corrections
- [ ] When user takes over and takes different actions than agent planned:
  - [ ] Agent detects divergence between planned vs actual action sequence
  - [ ] Stores correction in `webview_corrections` table: `(domain, planned_action, actual_action, context_hash)`
  - [ ] On next visit to similar context, agent recalls correction and adjusts plan
  - [ ] Correction visible to user: "Last time you corrected me on this step. I'll do it your way."

### W7.6 — Phase W7 Acceptance
- [ ] Take Over / Hand Back cycle works cleanly without page disruption
- [ ] Agent correctly skips steps user already completed
- [ ] Agent references prior corrections on subsequent visits
- [ ] Pending action countdown visible and cancellable
- [ ] INV-1: no agent action ever executes without user visibility

---

## Phase W8 — Research, Extraction & DOM Drift Intelligence

*Goal: Structured data from the web flows into Chat, IDE, and Swarm. The agent handles site changes intelligently using the semantic models built during Observation Mode.*

### W8.1 — Page reader
- [ ] `ReadPage` → `{ title, url, headings[], paragraphs[], links[], forms[], tables[] }`
- [ ] Headings hierarchy preserved (H1 → H2 → H3)
- [ ] Links: anchor text + resolved absolute URL
- [ ] Forms: field names, types, labels, submit button text

### W8.2 — Table extractor
- [ ] `ExtractTable` → `Vec<Vec<String>>` with header row labeled separately
- [ ] Merged cells handled gracefully
- [ ] Result injectable into Chat as formatted markdown table

### W8.3 — Multi-page research flows
- [ ] Agent navigates across multiple pages in one task (follow links, paginate, drill into detail)
- [ ] Each page visit logged in session history
- [ ] Cumulative extraction across pages — result object built incrementally
- [ ] Result size limit: 50,000 characters before summarization forced

### W8.4 — Drift-aware execution
- [ ] Before executing a stored workflow, agent compares current `page_hash` to stored model
- [ ] `minor` drift: agent proceeds, notes the change
- [ ] `moderate` drift: agent flags uncertainty, shows which elements it's unsure about, proceeds with user's approval
- [ ] `breaking` drift: agent halts, enters Observation Mode for that page, informs user
- [ ] Agent reports: "This page looks different from when I last visited. [Specific change]. I'm re-learning it."

### W8.5 — Semantic landmark recovery
- [ ] On `moderate` drift: agent attempts semantic recovery before halting
  - [ ] Stored selector fails → try semantic search: find element with same `role`, `aria-label`, or text content
  - [ ] If recovery succeeds: update stored model, continue
  - [ ] If recovery fails: `breaking` drift protocol
- [ ] Recovery attempts logged in `webview_drift_recoveries` table

### W8.6 — Screenshot annotation
- [ ] Agent annotates screenshots: bounding boxes around found elements, labels
- [ ] Annotated screenshots attachable to Chat messages

### W8.7 — Research report generation
- [ ] After multi-page task: structured report — summary, findings, sources with URLs, data tables
- [ ] Report injected into Chat as formatted message
- [ ] Report saveable to IDE as new document

### W8.8 — Phase W8 Acceptance
- [ ] Agent researches a topic across 5 sites and returns a coherent report
- [ ] Tables extracted accurately
- [ ] Breaking drift halts execution and re-enters Observation Mode
- [ ] Semantic landmark recovery succeeds on moderate drift

---

## Phase W9 — Privacy, Security & Isolation

*Goal: Sessions are isolated, auditable, and safe. Credentials never cross session boundaries. Every agent action is logged.*

### W9.1 — Session isolation
- [ ] Each new agent browsing session: fresh browser context (separate cookies, localStorage, sessionStorage)
- [ ] Sessions never share cookies across tasks unless user explicitly persists
- [ ] `webview_new_session()` clears context and resets `IntentSession` seed

### W9.2 — Credential safety
- [ ] Agent never receives DOM content from `<input type="password">` fields
- [ ] Password fields masked in all extraction results
- [ ] Agent can call `intent_type` on a password field (to fill it) but cannot read it back
- [ ] User-entered passwords during `user_control` never appear in `webview:user_actions_summary`

### W9.3 — URL policy
- [ ] Per-domain allowlist and blocklist (user-configurable pattern matching)
- [ ] Agent navigation attempts blocked by blocklist → `webview:navigation_blocked` event
- [ ] Internal app URLs (`localhost`, `tauri://`) always blocked from agent navigation
- [ ] 1-second URL preview shown to user before agent navigates

### W9.4 — Audit trail
- [ ] Every agent action logged to `webview_action_log` in `more_ai.db`:
  - `timestamp`, `action_type`, `tier`, `domain`, `selector_or_url`, `success`, `session_id`, `confidence_score_at_time`
- [ ] Extracted text content NOT stored (only action metadata)
- [ ] Log visible in Settings → AI WebView → Audit Log
- [ ] Auto-prunes entries older than 30 days

### W9.5 — Domain trust configuration
- [ ] Per-domain trust levels: `trusted` | `standard` | `restricted` | `blocked`
- [ ] `trusted`: all tiers available at current confidence level
- [ ] `standard`: default behavior
- [ ] `restricted`: ceiling forced to `Interactive` regardless of confidence score
- [ ] `blocked`: navigation refused entirely
- [ ] Trust levels configurable in Settings → AI WebView → Domain Trust

### W9.6 — INV-5 implementation (high-stakes domain confirmation)
- [ ] User-configurable list of high-stakes domains (financial, government, healthcare)
- [ ] Transactional actions on these domains require a fresh confirmation even if domain confidence is high
- [ ] Confirmation shows domain name and action description explicitly

### W9.7 — Phase W9 Acceptance
- [ ] Two agent sessions do not share cookies
- [ ] Password field values never appear in any extraction result or event payload
- [ ] Blocked URL emits event and halts agent
- [ ] Audit log shows accurate action history with tier recorded
- [ ] Domain trust levels enforced correctly

---

## Phase W10 — Polish & Power Features

*Goal: The AI WebView is a browser users would actually choose to use day-to-day, not just an agent tool.*

### W10.1 — Browser history
- [ ] Per-session history in `webview_history` table (url, title, visited_at, agent_or_user)
- [ ] History panel: searchable, grouped by date, shows agent vs user indicator
- [ ] Click history entry to navigate

### W10.2 — Bookmarks
- [ ] User can bookmark pages (`Ctrl+D` or star button)
- [ ] Stored in `webview_bookmarks` table
- [ ] Simple list view (no folders for v1)
- [ ] Agent can access bookmarks as research context

### W10.3 — Find on page
- [ ] `Ctrl+F` opens find bar
- [ ] `ExecuteScript` runs `window.find()` or equivalent
- [ ] Next/Previous match navigation

### W10.4 — Keyboard shortcuts
- [ ] `Ctrl+L` — focus address bar
- [ ] `Ctrl+T` — new tab
- [ ] `Ctrl+W` — close tab
- [ ] `Ctrl+R` — reload
- [ ] `Alt+Left/Right` — back/forward
- [ ] `Escape` — cancel navigation / close find bar

### W10.5 — Download management
- [ ] Downloads intercepted via `ICoreWebView2::add_DownloadStarting`
- [ ] User prompted with save-dialog (Tauri dialog plugin)
- [ ] Download progress shown in browser chrome
- [ ] Completed download shown in notification

### W10.6 — i18n completeness
- [ ] All user-visible strings wrapped in `t()`
- [ ] Keys added to all 11 locale files
- [ ] All JSON files validated after every edit

### W10.7 — Phase W10 Acceptance
- [ ] History, bookmarks, find-on-page all functional
- [ ] All keyboard shortcuts work
- [ ] Downloads save correctly
- [ ] Zero i18n validation errors

---

## What Is NOT in This Roadmap

Explicitly out of scope. Do not add.

- **Chrome extension support** — too much attack surface; not a goal
- **Cross-device sync** — browser state is local only
- **Custom rendering engine** — WebView2 is the renderer; non-negotiable
- **Proxy configuration** — enterprise use case, deferred
- **Mobile / cross-platform** — Windows only for v1
- **Bundled Chromium binary** — we use what's already installed; no separate download

---

## Phase Summary

| Phase | Name | Key Deliverable |
|---|---|---|
| W1 | Browser UI | Navigable WebView2 panel as top-level "AI WebView" tab |
| W2 | COM + CDP Control Bus | COM-primary Rust control; permission tier enforcer in Rust |
| W3 | Observation Mode | Agent watches, builds semantic page model; DOM drift detection |
| W4 | Intent Translation | All agent actions humanized through behavioral simulation |
| W5 | Agent Integration & Permission Tiers | Chat + Swarm dispatch; tier-gated action queue |
| W6 | Confidence-Gated Autonomy | Agent earns trust per domain; autonomy compounds over time |
| W7 | Shared Control | Take Over / Hand Back; agent learns from user corrections |
| W8 | Research, Extraction & Drift Intelligence | Structured data into Chat/IDE/Swarm; drift-aware execution |
| W9 | Privacy, Security & Isolation | Session isolation; audit trail; domain trust levels |
| W10 | Polish | History, bookmarks, shortcuts, downloads, i18n |

---

## Architectural Invariant Summary

| ID | Invariant | Enforced In |
|---|---|---|
| INV-1 | Agent never acts invisibly | Rust dispatcher + React UI |
| INV-2 | Permission tiers enforced before dispatch, no bypass | Rust enforcer |
| INV-3 | First contact with any domain = Observation Mode only | Domain confidence store |
| INV-4 | COM is primary control; CDP is opt-in instrumentation only | WebviewController struct |
| INV-5 | High-stakes domains require fresh confirmation per transaction | Rust enforcer |

---

*Created: 2026-05-20*
*Revised: 2026-05-20 — COM-primary architecture, Observation Mode, Confidence-Gated Autonomy, DOM Drift Intelligence, Permission Tier Invariants, Architectural Invariant table*
*Author: Doug Trier / Trier OS*
