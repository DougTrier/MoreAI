# Phase 45 Tasklist — AI Co-Navigation
**Created:** 2026-05-28  
**Owner:** Doug Trier / Trier OS  
**Roadmap:** `Archive/13 Phase 45 Roadmap.md`

> DugBee browses the web alongside the user at human-like speed. WebView2 already handles all browser fingerprinting (real Chrome/Edge user-agent, real rendering engine). This phase adds the timing and cursor layer so the AI's actions are indistinguishable from a fast human typist.

---

## STATUS KEY
- `[ ]` Not started  
- `[~]` In progress  
- `[x]` Complete  

---

## 45A — Bee Cursor Injection

- [ ] **45A-1** Write `webview_inject_cursor()` Rust function in `ai_webview.rs`
  - Calls `eval_get_result` with cursor injection JS
  - Creates `<div id="__more_ai_cursor">🐝</div>` at `position:fixed, z-index:2147483647, pointer-events:none`
  - Exposes `window.__moreAiMoveCursor(x, y)` and `window.__moreAiAnimateCursor(x0,y0,x1,y1,cx,cy,ms,callbackId)` in JS
  - No-ops silently if cursor div already exists (idempotent — safe to call on every page load)

- [ ] **45A-2** Write `webview_cursor_move_bezier(x1, y1, config)` Tauri command
  - Reads current cursor position from `AiWebViewState.cursor_pos: (f64, f64)` (add this field)
  - Computes Bezier control point: midpoint + perpendicular offset by `bezier_randomness * distance`
  - Calculates duration from distance and `min_mouse_speed_px_per_sec / speed_factor`
  - Injects animation JS via `eval_get_result`, awaits completion callback
  - Updates `cursor_pos` in shared state on return

- [ ] **45A-3** Auto-inject cursor on every WebView2 page load
  - In `on_page_load` handler (in `ensure_browser_window`): after `PageLoadEvent::Finished`, call `webview_inject_cursor()` if `control_state != UserControl`
  - Cursor is only injected when the agent is active — never shown during normal user browsing

---

## 45B — Human-Speed Action Layer

- [ ] **45B-1** `webview_action_click(selector, label, config)` Tauri command
  - `webview_check_tier("click")` — return error if tier < Interactive
  - `querySelector(selector)` → `getBoundingClientRect()` → compute center x/y
  - Call `webview_cursor_move_bezier` to animate cursor to target
  - Dispatch `mousedown` + `mouseup` + `click` `MouseEvent` at center coords with `bubbles:true, cancelable:true`
  - Emit `webview:agent_action { kind: "click", label, selector, x, y }` event
  - Update `AiWebViewState.control_state` → `AgentExecuting` for duration of action

- [ ] **45B-2** `webview_action_type(selector, text, config)` Tauri command
  - `webview_check_tier("type_field")` — return error if tier < FormFill
  - Move cursor to input element center
  - `element.focus(); element.click();`
  - For each character: inject `keydown` → `InputEvent('input', {data: char})` → `keyup` sequence
  - Timing: `(120.0 / config.speed_factor) + rand(-config.jitter_ms, +config.jitter_ms)` ms per char
  - Deliver timing via `setTimeout` chain in JS; final callback resolves via `eval_get_result`
  - Emit `webview:agent_action { kind: "type", char_count, duration_ms, selector }` event

- [ ] **45B-3** `webview_action_scroll(delta_y, config)` Tauri command
  - `webview_check_tier("scroll")` — tier Interactive
  - For short scrolls (< 600ms): `window.scrollBy({ top: delta_y, behavior: 'smooth' })`
  - For long scrolls: inject momentum loop with exponential decay (each tick = previous * 0.85)
  - Emit `webview:agent_action { kind: "scroll", delta_y }` event

---

## 45C — Anti-Detection Config

- [ ] **45C-1** Add `AgentBrowseConfig` struct to `ai_webview.rs`
  - Fields: `speed_factor: f32` (1.0–3.0, default 2.0), `jitter_ms: u32` (default 30), `bezier_randomness: f32` (0.0–1.0, default 0.25), `min_mouse_speed_px_per_sec: f32` (default 400.0)
  - Derive: `Serialize, Deserialize, Clone, Debug`
  - Add `browse_config: AgentBrowseConfig` to `AiWebViewState`

- [ ] **45C-2** `webview_set_browse_config(config)` Tauri command
  - Validates: `speed_factor` clamped to 1.0–3.0, `jitter_ms` ≤ 100, `bezier_randomness` 0.0–1.0
  - Updates `AiWebViewState.browse_config`
  - Returns updated `WebviewStatus`

---

## 45D — "Let AI Browse" UI

- [ ] **45D-1** Replace static `READ ONLY` tier badge in `AIWebViewWorkspace.tsx` with a dropdown selector
  - Options: Read Only | Interactive | Form Fill | Transactional
  - Selecting a tier calls `invoke('webview_set_permission_ceiling', { tier })`
  - Each option shows a one-line tooltip: what it unlocks
  - Disabled (shows static badge) when `controlState === 'agent_executing'`

- [ ] **45D-2** Replace static `You are in control` control-state badge with two buttons
  - `🐝 Let AI Browse` — calls `invoke('webview_set_browse_config', defaultConfig)` + sets UI into agent mode. Only enabled when permission tier ≥ Interactive
  - `↩ Take Back Control` — calls `invoke('webview_set_permission_ceiling', { tier: 'read_only' })` + resets control state. Always visible when agent is active
  - When `controlState === 'agent_executing'`: show animated `🐝 Agent is browsing...` label + a `⏹ Stop` button

- [ ] **45D-3** Speed selector pill (visible when agent is active)
  - Three buttons: `1x` | `2x` | `3x` — default `2x` highlighted
  - Clicking calls `invoke('webview_set_browse_config', { ...config, speedFactor: N })`
  - Persists to `localStorage('more_ai_browse_speed')`

- [ ] **45D-4** Agent Action Feed — upgrade feed items for 45B actions
  - Cursor move: `🐝 Moving to "{label}"...`
  - Click: `🐝 Clicked "{label}" (${duration}ms)`
  - Type: `🐝 Typed ${charCount} characters into "${fieldLabel}" (${duration}ms)`
  - Scroll: `🐝 Scrolled ${direction} ${Math.abs(delta)}px`
  - Tier blocked: `⚠ Action blocked — requires ${neededTier} tier. Raise the permission ceiling to continue.`

---

## 45E — Agent Goal Loop

- [ ] **45E-1** `webview_agent_step(goal, model_id)` Tauri command
  - Calls `webview_get_page_text` + `webview_get_interactive_elements` to build context
  - Constructs prompt: goal + current URL/title + page text (truncated to 8k tokens) + interactive elements (JSON, top 20)
  - Calls LLM via same provider dispatch as `synthesize_responses` (Anthropic or OpenAI format)
  - Parses response into `AgentStepAction { kind, selector, text, url, reasoning }`
  - Calls `webview_check_tier(action_kind)` — if blocked, returns `TierRequired` error without executing
  - Executes action via 45B commands
  - Returns `AgentStepResult { action_taken, reasoning, is_done, result_summary, next_suggestion }`

- [ ] **45E-2** Frontend step-approval flow in `AIWebViewWorkspace.tsx`
  - "Goal" input field + "Start browsing" button (appears when agent mode is active)
  - After each `webview_agent_step` returns: show `next_suggestion` with `[Approve]` and `[Stop]` buttons
  - At FormFill/Transactional tier: show full approval modal before executing (form fields preview)
  - Compact history of each step's `action_taken` + `reasoning` in the Action Feed
  - `is_done: true` → show result summary + "Goal achieved" indicator

- [ ] **45E-3** Register all new commands in `lib.rs`
  - `webview_cursor_move_bezier`
  - `webview_action_click`
  - `webview_action_type`
  - `webview_action_scroll`
  - `webview_set_browse_config`
  - `webview_agent_step`

---

## 45F — Human Testing

- [ ] **45F-1** Basic cursor injection — open AI WebView, navigate to any page, trigger "Let AI Browse" — confirm 🐝 cursor appears inside the browser window (not the app shell)
- [ ] **45F-2** Bezier movement — trigger a click action on a link — confirm cursor animates along a curved path to the link, not teleports
- [ ] **45F-3** Typing jitter — use `webview_action_type` on a search box — confirm characters appear one at a time with visible irregular timing (not machine-gun)
- [ ] **45F-4** Tier enforcement — at ReadOnly tier, try to click a button — confirm it is blocked with a clear error in the Action Feed
- [ ] **45F-5** Goal loop — set goal "find the contact page", hit Start — confirm agent reads the page, finds a link, moves cursor to it, clicks, updates the Action Feed each step
- [ ] **45F-6** Take back control — while agent is browsing, click "↩ Take Back Control" — confirm cursor disappears, tier resets to ReadOnly, agent stops

---

*Created: 2026-05-28*  
*Owner: Doug Trier / Trier OS*
