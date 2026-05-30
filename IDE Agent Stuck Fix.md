# IDE Agent Stuck — Root Cause Analysis & Fix List
**Date:** 2026-05-30  
**Diagnosis:** Claude Code

---

## Why Agents Get Stuck During Audits — 8 Root Causes

### ROOT-1 (Critical) — `get_diagnostics` runs `tsc --noEmit` silently for 60-90 seconds
The audit system prompt tells the agent to call `get_diagnostics` **first**. When the workspace is `G:\More AI by Trier OS`:
- No `Cargo.toml` at root → Rust not detected
- `tsconfig.json` IS at root → TypeScript detected
- `tsc --noEmit` on 219 TypeScript files takes **60–90 seconds**
- During this entire time: **zero visible progress**, no events emitted, agent appears completely hung
- The 90-second timeout is right at the cliff edge — users see the ⚠ slow indicator and think the agent crashed

**Fix:** Emit a `get_diagnostics` progress event every 10 seconds during compilation. Also detect Rust correctly when `src-tauri/Cargo.toml` exists even if workspace root has no Cargo.toml.

---

### ROOT-2 (Critical) — Context window overflow from recent large file reads
- `MAX_FILE_READ = 50,000` chars per read_file call
- `KEEP_RECENT_MSGS = 10` — last 10 messages are **NEVER pruned**
- If agent reads 10 large files in 10 turns: **10 × 50KB = 500KB unpruned**
- `MAX_CONTEXT_CHARS = 200,000` — the pruning trigger is already exceeded by unpruned recent messages alone
- When context exceeds model's actual window (128K for GPT-4, 200K for Claude): API returns 400 or silently truncates
- Agent then re-reads files it thinks it missed → **infinite re-read loop**

**Fix:** Apply a per-message hard cap (10KB) on recent messages too when total context > 180K. Don't exempt recent messages from all pruning.

---

### ROOT-3 (High) — Loop detector is disconnected from the agent loop
- `loop_detector.rs` exists with `record_tool_call` + `check_loop_status`
- These are only registered as **frontend-callable Tauri commands**
- They are **never called from inside `run_agent_loop`**
- An agent that repeatedly calls the same tool (e.g., `search_index("component")` 20 times) runs indefinitely up to 500 turns

**Fix:** Call `record_tool_call` inside the execute_tool dispatch and wire a loop-detected check that injects a strong warning into the agent's next message.

---

### ROOT-4 (High) — `outline_file` has no output size limit
- `extract_outline` returns ALL declarations, no cap
- `IdeWorkspace.tsx` (6,313 lines) → hundreds of function/hook declarations → potentially 15-25KB outline
- `agent_tools.rs` (4,452 lines) → same issue
- Each uncapped outline consumes significant context budget

**Fix:** Cap `extract_outline` output at 8KB. If truncated, add a note showing how many items were cut.

---

### ROOT-5 (High) — System prompt says "Be thorough and verbose"
The audit system prompt actively instructs: `"Be thorough and verbose — explain your reasoning as you go."` 
On a 219-file + 354-file codebase this causes agents to:
- Write paragraphs explaining each tool call → fills context with prose
- Read more files trying to be "thorough"
- Never stop and report findings

**Fix:** Change to "Be concise. Use search_index and outline_file instead of reading whole files. Limit full reads to the 5 most critical files. Report findings as you find them."

---

### ROOT-6 (Medium) — No hard cap on total files read per session
An agent doing a "full audit" of the codebase will try to read every file it finds relevant. With 354 Rust files + 219 TypeScript files, the agent can queue hundreds of reads. No guardrail stops it.

**Fix:** Track `files_read_this_session` count. After 20 distinct file reads, inject: `[AUDIT LIMIT: 20 files read. You must now summarize findings and produce your final report. Do not read more files.]`

---

### ROOT-7 (Medium) — No `get_diagnostics` result cache
An agent can call `get_diagnostics` multiple times in one session. Each call re-runs `tsc --noEmit` (90s). If an agent calls it 3 times during an audit, that's 4.5 minutes of silent waiting.

**Fix:** Cache the diagnostics result per session in a `HashMap<session_id, (timestamp, result)>`. Return cached if < 5 minutes old.

---

### ROOT-8 (Low) — The audit protocol forces `get_diagnostics` as step 3, even for non-TS/non-Rust projects
When the workspace is a pure documentation folder or a Python project, `get_diagnostics` returns an error. The agent then tries to re-run it or gets confused about why the audit can't proceed.

**Fix:** Make step 3 `get_diagnostics` conditional: only inject it into the audit protocol when `tsconfig.json` or `src-tauri/Cargo.toml` is detected in the workspace.

---

## Fix Status

| ID | Fix | Status |
|---|---|---|
| ROOT-1a | get_diagnostics: emit heartbeat events during compile | [x] FIXED — emits agent:thinking every 10s during tsc/cargo |
| ROOT-1b | get_diagnostics: detect src-tauri/Cargo.toml for Rust | [x] FIXED — checks both root and src-tauri/Cargo.toml; runs cargo from correct dir |
| ROOT-2 | Context overflow: cap recent messages at 10KB each when total > 180K | [x] FIXED — two-pass pruning: old→500 chars, then recent→10KB when >90% limit |
| ROOT-3 | Wire loop_detector into agent dispatch loop | [x] FIXED — in-memory fingerprint tracker; injects ⚠ LOOP GUARD warning after 3 identical consecutive calls |
| ROOT-4 | Cap outline_file output at 8KB | [x] FIXED — extract_outline caps at 8,000 chars with truncation note |
| ROOT-5 | Fix system prompt: concise over verbose for audits | [x] FIXED — "Be concise" replaces "Be thorough and verbose"; one-sentence tool rationale |
| ROOT-6 | Add 20-file read cap with forced-report injection | [x] FIXED — distinct_files_read counter; injects ⚠ AUDIT LIMIT at 20 distinct files |
| ROOT-7 | Cache get_diagnostics results per session (5-min TTL) | [x] FIXED — static DIAG_CACHE with 300s TTL; returns immediately on cache hit |
| ROOT-8 | Make get_diagnostics conditional in audit protocol | [x] FIXED — audit protocol only mentions get_diagnostics when tsconfig/Cargo.toml detected |
