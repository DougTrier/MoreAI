# More Features Roadmap

Features identified for future development, sourced from competitive analysis, user feedback, and architectural planning.

---

## BUILD ORDER — Active Queue

These four items are locked and sequenced. Work proceeds in order.

---

## 1. Token Compression Middleware (NEXT — HIGH PRIORITY)

**Source:** Competitive analysis vs. OpenHuman (May 2026) + cost reduction imperative

**Summary:**
Pre-send prompt compression pipeline built into the Rust backend in `engine.rs`. Runs before every API call, regardless of provider. Strips boilerplate, HTML tags, duplicate whitespace, and condenses file paths before the payload is transmitted.

**Why this has immediate ROI:**
- Reduces API spend on every single request — the effect compounds across every user session
- If the user routes to a local model (BitNet, Ollama), nothing leaves the machine and compression still reduces token budget pressure
- If the user routes to an external API (Claude, GPT, Gemini), the payload is physically smaller — less proprietary data transmitted, lower cost, lower latency

**Implementation path:**
- Middleware step in `engine.rs` before the HTTP call fires
- Configurable per-provider (some models benefit more than others)
- Log pre/post token counts to `model_scores.db` so the Value Ledger can show the user actual savings
- No external dependencies — pure Rust string processing + regex

**Estimated complexity:** Medium — a few hundred lines in `engine.rs`, plumbing into the existing prompt assembly path.

---

## 2. Browser Web Agent — Phase 1: Read-Only (HEADLINE FEATURE)

**Source:** Competitive analysis of browser-use, OpenManus, Open Interpreter (May 2026)

**Summary:**
A local-first web agent that allows any model in the registry — Ollama, BitNet, OpenRouter, or direct API — to browse the web through a controlled browser execution layer. Phase 1 is read-only: navigation, observation, screenshots, and text extraction only. No form interaction. Full proof logging from day one.

**Architecture (100% our own code — no third-party agent libraries):**

```
Local LLM (any model in registry)
  → engine.rs tool-calling path
  → browser_server.py (FastAPI, port 7870)
  → Playwright Python (Chromium)
  → Page observation (screenshot + indexed element list)
  → Proof entry in audit_chain + session_responses
  → BrowserWorkspace.tsx (React UI)
```

**Phase 1 tool surface (read-only):**
- `open_url` — Navigate to a URL
- `observe_page` — Returns resized screenshot (base64) + numbered interactive element list
- `extract_text` — Full visible text from current page
- `screenshot` — Capture current state as proof artifact
- `close_browser` — End session cleanly

**Proof capture (per-action):**
- Screenshot before and after every meaningful state change
- URL history, page title, action type, timestamp, model ID, session ID, result
- All entries written to `audit_chain` (existing hash-chain infrastructure)
- Final `BrowserProofReport`: objective → steps → screenshots → extracted content → failures → result

**Why Python + Playwright (not Node.js, not CDP raw):**
- Python runtime is already bundled in `python_env.zip`
- FastAPI server pattern is already established (8 other servers use it)
- Playwright Python is mature; raw CDP is a future performance upgrade, not day-one requirement
- Zero new runtime dependencies — fits inside the existing installer packaging rule

**What this unlocks:**
- A local Ollama model can research the web and summarize results with full privacy
- No cloud dependency for browsing — the model runs locally, the browser runs locally
- Every task leaves a replayable proof trail
- Foundation for Phase 2 interactions

**Estimated complexity:** Medium-High — new Python server (~400 lines) + new Rust command module + new React workspace.

---

## 3. Named Swarm Templates (QUICK WIN — 1 day)

**Source:** Competitive analysis of CrewAI patterns (May 2026) — adapted to Trier OS swarm terminology

**Summary:**
The swarm preset infrastructure already exists (migrations 0182 and 0197, `swarm_presets.rs`, named swarm config DB table). It ships empty. This feature populates it with a library of ready-to-run named Swarm Templates that users can launch with one click — no configuration required.

**Swarm Templates to ship:**

| Template Name | Roles / Lanes | Expected Output |
|---|---|---|
| **Code Builder Swarm** | Planner → Coder → Critic → Tester | Working code + test cases + review notes |
| **Security Audit Swarm** | Scanner → Exploiter → Reporter → Patcher | Vulnerability report + patch proposals |
| **Documentation Swarm** | Extractor → Writer → i18n → Publisher | Docs in all supported languages |
| **Release Candidate Swarm** | Tester → Performance → Security → Changelog | Release-ready artifact + signed changelog |
| **Research Swarm** | Researcher → Analyst → Synthesizer → Editor | Structured research brief |
| **Refactor Swarm** | Auditor → Refactorer → Validator → Reviewer | Clean code + diff + proof of equivalence |
| **Red Team Swarm** | Builder → Adversary → Auditor → Gatekeeper | Security report with pass/fail gates |
| **UI Polish Swarm** | Designer → Coder → Accessibility → Reviewer | Polished UI component + a11y report |

**Implementation path:**
- Each template is a row in `swarm_configurations` with a JSON lanes spec
- Seeded at startup alongside `api_catalog` — same pattern, same infrastructure
- Templates appear in `SwarmModeWorkspace` under a "Swarm Templates" section
- User can clone and customize any template

**Estimated complexity:** Low — data seeding + minimal UI addition to existing workspace.

---

## 4. Browser Web Agent — Phase 2: Controlled Interactions

**Source:** Extension of item 2 (Browser Web Agent Phase 1)

**Summary:**
Extends the read-only browser agent with controlled interaction capabilities: clicking, typing, and key presses — each with risk classification and approval gating before execution.

**Additional Phase 2 tools:**

| Tool | Risk Tier | Approval Required |
|---|---|---|
| `click` | LOW–HIGH | HIGH if target matches: submit / buy / delete / send / post / upload / confirm |
| `type_text` | MEDIUM | Never sent to model context (credentials protected) |
| `press_key` | LOW | No (Enter, Tab, Escape, arrows) |
| `download_file` | MEDIUM | Notify user; hash artifact on receipt |
| `scroll` | LOW | No |

**Risk classification rules (enforced in Rust, not model-controlled):**
- **LOW** — read, navigate, scroll, observe
- **MEDIUM** — type into fields, download files, interact with logged-in sessions
- **HIGH** — submit forms, post content, make purchases, delete data, upload files

**Approval gate design:**
- HIGH-risk actions pause execution and emit a Tauri event to the frontend
- `BrowserApprovalModal.tsx` surfaces the pending action, current screenshot, and target element
- User accepts or rejects — decision logged to `audit_chain`
- If rejected, agent receives a `UserDenied` result and can propose an alternative

**Session profiles:**
- Browser sessions stored per-task in `browser_sessions` table (new migration)
- Cookies and session tokens **never** included in model context — isolation enforced at server level
- Playwright trace export for full step-by-step replay

**Estimated complexity:** Medium — extension of Phase 1 server and workspace, new approval modal, new migration.

---

## Backlog (Planned, Not Sequenced)

---

## Obsidian Memory Vault (LOW PRIORITY — partially built)

**Summary:**
Export/mirror layer that writes `.md` files to a designated folder on the user's hard drive (e.g., `Documents\Trier_OS_Vault`) whenever `memory.db` is updated. Enables human-readable audit of retained context and compatibility with Obsidian/Logseq.

**Status:** `memory.db` already exists. This is a UI/export feature on top of existing infrastructure.

---

## Async Auto-Fetch Loops (PLANNED — see Phase 26/27)

**Summary:**
Background fetchers that autonomously index local Git repos, local file directories, and optionally cloud sources (GitHub, Slack) when the user opts in. Data pulled directly to local SQLite — no cloud middlemen.

**Status:** This is Phase 26 (Social Context Hub) and Phase 27 (Developer Context Profile) in the existing roadmap. Already planned, not yet built.

---

## Checkpointed Execution Graph — UI Layer (PLANNED)

**Summary:**
A DAG renderer in `ExecutionIntelligenceWorkspace` that visualizes the node chain (plan → vote → execute → validate → proof) with live step states and navigation. No new backend required — all data already exists across 206 migrations. This is purely a frontend rendering task.

**Status:** Data model complete. UI not yet built.
