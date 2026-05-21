# AI WebView Roadmap — More AI by Trier OS

**Created:** 2026-05-20  
**Author:** Doug Trier / Trier OS  
**Status:** W1–W2 Complete · W3–W10 Planned  

> **Goal:** Transform More AI's embedded browser from a governed navigation surface into an intelligent agent that can observe, understand, extract, and act within the web — all within the same governance framework as every other More AI capability.

---

## Table of Contents

1. [W1 — Governed Browser UI](#w1--governed-browser-ui-complete)
2. [W2 — Permission Tiers + DOM Inspection](#w2--permission-tiers--dom-inspection-complete)
3. [W3 — Observation Mode](#w3--observation-mode)
4. [W4 — Intent Translation Layer](#w4--intent-translation-layer)
5. [W5 — Agent Integration](#w5--agent-integration)
6. [W6 — Confidence-Gated Autonomy](#w6--confidence-gated-autonomy)
7. [W7 — Shared Control](#w7--shared-control)
8. [W8 — Research Extraction Pipeline](#w8--research-extraction-pipeline)
9. [W9 — Privacy Audit Layer](#w9--privacy-audit-layer)
10. [W10 — Polish and Production](#w10--polish-and-production)
11. [Build Order](#build-order)

---

## W1 — Governed Browser UI ✅ COMPLETE

An embedded WebView (Tauri WebView2) with:
- Navigation controls (address bar, back/forward, reload)
- Trust indicator showing the current domain's governance status
- Sandboxed execution — no access to More AI's local ports or internal surfaces from the browser context
- Navigation history logged to `browser_sessions` table (migration 0208)

---

## W2 — Permission Tiers + DOM Inspection ✅ COMPLETE

Fine-grained permission model for what More AI agents can see and do in the browser:

| Tier | Can see | Can do |
|---|---|---|
| **Passive** | Page URL, title | Nothing |
| **Inspect** | URL, title, selected text, meta tags | Nothing |
| **Cooperative** | Full DOM (text), structured tables | Nothing — agent proposes, human confirms |
| **Governed Auto** | Full DOM + form metadata | Governed actions within approved profiles |

DOM inspection commands: capture structured content from the active page. Tables persist to `browser_session_memory` (migration 0209). Per-domain governance profiles in `browser_governance_profiles` (migration 0212). Action log in `browser_action_log` (migration 0209). Approval log in `browser_approval_log` (migration 0211).

---

## W3 — Observation Mode

**Purpose:** Agent passively monitors the browser — no commands, no actions — and builds a running context model of what the user is doing. This context feeds the agent's awareness and is available for query.

### What observation captures

- Active URL and domain on every navigation event
- Page title and document language
- Approximate page type (search results, article, product page, dashboard, documentation, forum)
- On-page headings (H1–H3) — structural summary without full content
- Approximate reading time estimate
- Session duration per domain

### What observation does NOT capture

- Form field values (ever, without explicit Cooperative tier approval)
- Passwords, payment fields, authentication tokens
- Content of pages not yet visited
- Browser history before observation started

### Observation context panel

A collapsible panel in the More AI UI showing:
- Current page type + domain
- Key headings extracted
- Time on page
- "Aware since: [timestamp]"

### Technical implementation

- Tauri WebView content event hooks inject a minimal content script that reports `document.title`, `location.href`, and heading tags only
- Events routed to `@more-ai/browser` handler in the CLI Bus (Phase 1 prerequisite) or direct Tauri state in pre-CLI builds
- No HTTPS interception — observes the rendered DOM only

### Database

Uses existing `browser_session_memory` (migration 0209). No new migration needed.

---

## W4 — Intent Translation Layer

**Purpose:** Convert user natural language requests ("find me the pricing page," "extract the table of specs") into structured browser actions that can be previewed before execution.

### Translation pipeline

```
User natural language input
        │
        ▼
Intent Classifier (Rust deterministic first pass)
  → page_navigation | content_extraction | form_interaction | search
        │
        ▼
Action Builder (generates CLICommand envelope targeting @more-ai/browser)
        │
        ▼
Preview Panel (shows: what will happen, which page, what permissions required)
        │
        ▼
User confirms → Governance Pipeline → Execution
```

### Intent types

| Intent | Example | Permissions required |
|---|---|---|
| Navigate | "Go to the pricing page" | None — navigation always allowed |
| Extract | "Get the pricing table from this page" | Inspect tier |
| Search | "Search for OpenWrt ath79 target docs" | None |
| Fill form | "Fill in the contact form with my business name" | Cooperative tier + approval |
| Monitor | "Tell me when this page changes" | Observe + background check |

### Technical notes

- Intent classification is deterministic (keyword + pattern matching) for common cases; LLM intent parsing only for ambiguous inputs
- Action Builder produces a `CLICommand` envelope — not direct DOM manipulation
- All intents route through the Governance Pipeline (risk scoring, boundary check, approval gate)

---

## W5 — Agent Integration

**Purpose:** Connect W3 Observation Mode and W4 Intent Translation to the full More AI agent stack, so any agent can read browser context and issue governed browser actions.

### Browser as an agent surface

After W5, any More AI agent can:
- **Read:** Current page URL, title, type, extracted headings (via Observation context)
- **Act:** Issue a `CLICommand` to `@more-ai/browser` with navigation or extraction intent
- **Chain:** Use extracted browser content as input to subsequent swarm/skills/knowledge base operations

### Agent capabilities added

| Agent | New capability |
|---|---|
| Swarm | Include current page content as context in prompts |
| Skills | A `browser_extract_table` skill returns structured data from any page |
| Knowledge Base | RAG ingestion from live browser context (governed, requires user confirmation) |
| Unified Agent | "Tell it what you want" → agent can drive browser as part of multi-step workflow |

### CLI Bus integration

Browser commands join the Internal CLI Bus roster as `@more-ai/browser`. Target handlers:
- `@more-ai/browser:navigate` — load a URL
- `@more-ai/browser:extract` — structured content extraction
- `@more-ai/browser:search` — submit a search
- `@more-ai/browser:screenshot` — capture page as image (for vision models)
- `@more-ai/browser:observe` — current observation context (read-only)

All dispatched via the Internal CLI Bus governance pipeline.

---

## W6 — Confidence-Gated Autonomy

**Purpose:** Browser actions that touch form fields or interact with live services require a confidence score above a configurable threshold before executing without approval.

### Confidence factors

| Factor | Weight | Notes |
|---|---|---|
| Domain familiarity | High | Has agent acted on this domain before? |
| Action type | High | Navigation = lowest risk; form fill = highest |
| Field sensitivity | High | Password/payment fields always require approval regardless of score |
| User confirmation history | Medium | User has confirmed this action type N times before |
| Observation session length | Low | More context = higher confidence |

### Confidence thresholds (configurable per profile)

| Threshold | Behavior |
|---|---|
| < 0.6 | Always requires approval |
| 0.6–0.8 | Approval required for Destructive/Form actions; auto for navigation/extract |
| 0.8–0.95 | Auto for all Inspect/Cooperative tier; approval for form fills only |
| > 0.95 | Governed Auto — all pre-approved action types execute without prompt |

### Connection to Phase 20B

Confidence-gated autonomy maps directly to Phase 20B Execution Profiles:
- `< 0.6` = Manual Gate profile
- `0.6–0.8` = Supervised profile
- `> 0.95` = Full Auto profile (within declared contract)

The browser's `browser_governance_profiles` table stores per-domain thresholds.

---

## W7 — Shared Control

**Purpose:** Human and agent co-navigate. The agent can suggest actions while the human retains continuous override authority.

### Shared control modes

| Mode | Description |
|---|---|
| **Human Leads** | Agent observes and annotates. All navigation user-driven. |
| **Agent Suggests** | Agent shows next-step recommendations in a sidebar; human confirms each. |
| **Co-Navigate** | Agent and human both active; agent handles low-confidence steps, human handles high-confidence or sensitive steps. |
| **Agent Drives** | Full Governed Auto within declared contract; human monitors. One-click override always visible. |

### Override surface

A persistent **Stop** button is always visible when any agent-driven browser activity is active:
- Single click: pause all browser agent actions (agent enters LISTEN mode for browser)
- Confirm pause: agent relinquishes control, browser returns to human-only mode
- No action taken without human click resumes

This is not optional. The override button is part of the governed browser frame, not the page content.

### Trust revocation

Any domain can be demoted from Governed Auto → Manual Gate at any time via right-click on the trust indicator. The change is immediate, audited, and persisted to `browser_governance_profiles`.

---

## W8 — Research Extraction Pipeline

**Purpose:** Turn any web page or document link into structured, queryable content in More AI's Knowledge Base — with attribution, freshness tracking, and re-fetch scheduling.

### Extraction pipeline

```
User: "Add this page to the Knowledge Base"
        │
        ▼
Content extractor → title, main body, tables, code blocks, links
        │
        ▼
Metadata enrichment → author, publish date, domain trust score, content type
        │
        ▼
Deduplication check → content hash against existing KB entries
        │
        ▼
User preview → "This will add N chunks (~X words) to Knowledge Base. Confirm?"
        │
        ▼
KB ingestion → chunked + embedded (existing knowledge_index table)
```

### What gets extracted

- Main article/document text (after boilerplate removal)
- Tables (structured, not image-based)
- Code blocks with language annotation
- Headings structure (document outline)
- Outbound links (optional — user chooses depth)

### What does NOT get extracted without explicit approval

- Login-gated content
- Content behind CAPTCHA or bot detection
- Form submissions
- Content on domains with governance profile set to Passive or below

### Freshness tracking

Extracted KB entries record:
- `source_url` — original page
- `fetched_at` — extraction timestamp
- `content_hash` — for change detection
- `re_fetch_schedule` — optional: "check for updates weekly"

If a re-fetch finds a changed hash, user is notified: "This source has changed since last import. Review update?"

---

## W9 — Privacy Audit Layer

**Purpose:** Verify that no private data (credentials, PII, payment information) has been captured in agent context or Knowledge Base entries, and surface any policy violations.

### Automatic detection

At ingestion time, all extracted content passes through a privacy scanner:
- Credential patterns: passwords, API keys, Bearer tokens, private SSH keys
- PII patterns: SSNs, credit card numbers, passport numbers, exact DOBs
- Sensitive domain patterns: health portals, financial services, government sites

Any hit → extraction blocked with a specific reason. User can override with explicit acknowledgment.

### Audit panel

Settings → Privacy → Web Agent Audit shows:
- All browser sessions with agent activity
- Per-session: pages visited, content extracted, actions taken
- Content hash of any extracted material (not the content itself)
- "Delete all browser context" — purges `browser_session_memory` entries

### Data minimization

Observation context is not persisted unless the user explicitly adds it to the Knowledge Base. Session context TTL: 24 hours unless extended.

### Governance integration

Browser agent actions appear in the full audit_chain (Phase 37) with:
- Domain visited
- Action type
- Permission tier active
- Governance profile applied
- Result (extracted / blocked / user-confirmed)

---

## W10 — Polish and Production

**Purpose:** Remove friction, improve reliability, and prepare the AI WebView for a production user experience.

### Reliability improvements

- Automatic retry on network timeout (max 3 attempts, exponential backoff)
- Graceful degradation: if extraction fails, fall back to title + URL only
- Connection health indicator in browser frame (green/yellow/red)
- Offline detection: agent actions disabled with clear "No network connection" message

### UX improvements

- Bookmark/Save shortcut: one-click to add current page to Knowledge Base
- Quick extract: highlight text on page → right-click → "Add to More AI" (sends selection to KB)
- Browser history in More AI: last 50 pages with agent activity shown in Settings → Browser
- Page type badges in observation panel (Article / Documentation / Product / Dashboard / Search)

### Performance

- DOM extraction runs in a background worker thread (does not block UI)
- Content scripts unloaded from pages after 30s inactivity to reduce memory footprint
- Large page content (> 50 KB text) is chunked automatically during extraction

### Integration completeness

- W10 is the gate that enables **W3–W9 to be considered "shipped"**
- All error states are user-visible (not silent failures)
- All agent browser actions appear in the CLI command log

---

## Build Order

| Phase | Prerequisite | Unlocks |
|---|---|---|
| W3 — Observation Mode | W2 ✅ | Passive browser awareness |
| W4 — Intent Translation | W3 | Natural language → browser action |
| W5 — Agent Integration | W4 + CLI Bus Phase 1 | Swarm/Skills can use browser |
| W6 — Confidence-Gated Autonomy | W5 + Phase 20B | Safe auto-execution |
| W7 — Shared Control | W6 | Co-navigation UX |
| W8 — Research Extraction | W3 + Knowledge Base | Web → KB ingestion |
| W9 — Privacy Audit | W8 | Privacy compliance |
| W10 — Polish | W3–W9 | Production-ready |

W8 can be built in parallel with W5–W7. W9 follows W8. W10 is the final integration pass.

---

## Database

| Table | Migration | Purpose |
|---|---|---|
| `browser_sessions` | 0208 | Navigation history |
| `browser_action_log` | 0209 | All agent browser actions |
| `browser_session_memory` | 0209 | Extracted content (Observe + Cooperative) |
| `browser_approval_log` | 0211 | Human approvals/denials |
| `browser_governance_profiles` | 0212 | Per-domain permission tiers |

W3–W10 extend these tables via ALTER or use existing JSON fields. No new migrations required for W3–W7. W8 adds freshness tracking columns (ALTER on knowledge_index or separate browser_kb_sources table — decide at implementation time).
