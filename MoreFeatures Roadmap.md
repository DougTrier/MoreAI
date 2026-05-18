# More Features Roadmap

Features identified for future development, sourced from competitive analysis, user feedback, and architectural planning.

---

## Token Compression Middleware (HIGH PRIORITY)

**Source:** Competitive analysis vs. OpenHuman (via Gemini deep-dive, May 2026)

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

**Contrast with OpenHuman:**
OpenHuman uses Composio as a cloud middleman for integrations, routing all user data through an external service. Trier OS compression runs entirely on the local CPU — if combined with a local model, zero data ever leaves the machine.

**Estimated complexity:** Medium — a few hundred lines in `engine.rs`, plumbing into the existing prompt assembly path.

---

## Obsidian Memory Vault (LOW PRIORITY — already partially built)

**Source:** Competitive analysis vs. OpenHuman (via Gemini deep-dive, May 2026)

**Summary:**
Export/mirror layer that writes `.md` files to a designated folder on the user's hard drive (e.g., `Documents\Trier_OS_Vault`) whenever `memory.db` is updated. Enables human-readable audit of retained context and compatibility with Obsidian/Logseq.

**Status:** `memory.db` already exists and stores all context. This is a UI/export feature on top of existing infrastructure.

---

## Async Auto-Fetch Loops (PLANNED — see Phase 26/27)

**Source:** Competitive analysis vs. OpenHuman (via Gemini deep-dive, May 2026)

**Summary:**
Background fetchers that autonomously index local Git repos, local file directories, and optionally cloud sources (GitHub, Slack) when the user opts in. Data pulled directly to local SQLite — no cloud middlemen.

**Status:** This is Phase 26 (Social Context Hub) and Phase 27 (Developer Context Profile) in the existing roadmap. Already planned, not yet built.
