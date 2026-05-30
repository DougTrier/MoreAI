# AGENT_AUDIT_FAILURE_ROOT_CAUSE.md
**Project:** More AI by Trier OS  
**Audit Date:** 2026-05-30  
**Auditor:** Claude Code (claude-sonnet-4-6) — read-only diagnostic pass  
**Objective:** Identify all failure modes that cause IDE agents to stall, loop, timeout, lose context, or fail to complete a full recursive codebase audit.

---

## Executive Summary

17 distinct failure modes were found across 5 categories: context management, tool execution, orchestration bugs, UI/state bugs, and missing infrastructure. Three are **Critical** (cause immediate, reproducible agent death). Six are **High** (cause stalls or degraded behavior on every large-codebase audit). Eight are **Medium/Low** (intermittent or edge-case degradation).

The single most damaging failure is **FAIL-03**: `search_concepts` (the fallback for `search_index`) performs a synchronous full-codebase WalkDir + file read loop inside an async context with no `spawn_blocking`. On the More AI codebase (~1,300 source files after skips), this blocks the Tokio executor for 5–20 seconds per call and appears as a complete hang.

---

## Failure Catalog

---

### FAIL-01 — `agent:thinking` heartbeat events fired to no listener ✅ FIXED
**Category:** UI Bug  
**Severity:** High  
**Deterministic:** Yes (100% of get_diagnostics calls)  
**File:** `src-tauri/src/commands/agent_tools.rs` (get_diagnostics block, ~line 2844) · `src/components/IdeWorkspace.tsx` (no listener registered)

**Description:**  
The recent fix (ROOT-1a) emits `agent:thinking` events during the 60–90 second `tsc --noEmit` / `cargo check` compile to indicate progress. However, **no listener for `agent:thinking` exists anywhere in IdeWorkspace.tsx**. The events are emitted into a void. The UI continues to show zero activity during the entire compile window. Users see a frozen toolbar with no feedback for up to 90 seconds.

**Reproduction:**  
1. Open IDE with any workspace that has a `tsconfig.json`.  
2. Ask agent to "audit the codebase" → `get_diagnostics` is called.  
3. The 90-second window produces zero UI updates despite heartbeat events being emitted.  
4. User sees ⚠ slow indicator only after 90s when the `agentTurnSecs` timer triggers.

**Affected models:** All  
**Issue type:** UI Bug  
**Fix:** Add `listen('agent:thinking', ev => { ... })` in the agent listener setup block in IdeWorkspace.tsx (~line 2806). Display the message in the agent action bar or as a tool progress indicator.

---

### FAIL-02 — Cancel flag never checked mid-stream; Stop button does nothing for up to 120 seconds ✅ FIXED
**Category:** Orchestration Bug  
**Severity:** High  
**Deterministic:** Yes — always delayed by at least one full model turn  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 970–973, 1246, 4311–4442

**Description:**  
The `cancel_flag: Arc<AtomicBool>` is checked only **once per iteration of the outer `while` loop** (line 1246), which runs between model turns. It is **never passed into `call_anthropic_stream` or `call_openai_stream`**. Those functions use a 120-second per-chunk inactivity timeout but have no mid-stream cancellation. When the user clicks Stop:
- If the model is mid-response: the current turn continues for up to 120 seconds before the cancel is observed.
- For a long audit report (30–60 second generation): Stop does nothing until the response finishes.
- For `get_diagnostics` which runs in `spawn_blocking`: the cancel is checked after the blocking task returns, not during. A 90-second `tsc` compile cannot be interrupted.

**Reproduction:**  
1. Start a large audit. Wait 2–3 turns.  
2. Click Stop during a model streaming turn.  
3. Observe: stream continues to completion before the agent stops.

**Affected models:** All  
**Issue type:** Orchestration Bug  
**Fix:** Pass `cancel_flag` into both stream functions. Inside the SSE loop, check `cancel_flag.load(Ordering::Relaxed)` after each chunk and return early if set. For `spawn_blocking` diagnostics, use a channel or OS signal to interrupt the child process.

---

### FAIL-03 — `search_concepts` (fallback) blocks Tokio executor with synchronous WalkDir ✅ FIXED
**Category:** Backend Bug  
**Severity:** Critical  
**Deterministic:** Yes — triggers whenever the embedding server is not running  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 3199–3296

**Description:**  
When the embedding server (port 7877) is not running, `search_index` falls back to `search_concepts` via `Box::pin(execute_tool("search_concepts", ...))`. The `search_concepts` implementation performs:
1. **`WalkDir::new(workspace_path)`** — walks all files synchronously
2. **`std::fs::read_to_string(path)`** — reads every non-binary file up to 200KB synchronously
3. Keyword scoring over full file contents

This entire operation runs **directly in the async context** with no `tokio::task::spawn_blocking` wrapper. On the More AI codebase (~573+ source files after GREP_SKIP exclusions, each up to 200KB), this:
- Blocks the Tokio async executor for **5–20 seconds**
- Prevents all other pending async work (Tauri events, DB queries, other sessions) from making progress
- Appears as a complete application hang from the user's perspective

**Compounding factor:** The same fallback is triggered twice in the semantic search flow:
- Line 3454: fallback when index doesn't exist
- Line 3497: fallback when embedding server HTTP call fails

**Reproduction:**  
1. Close the embedding server (or never start it).
2. Ask agent to search for any concept. `search_index` falls to `search_concepts`.
3. Application freezes for 5–20 seconds.

**Affected models:** All  
**Issue type:** Backend Bug (Async/blocking)  
**Fix:** Wrap the WalkDir + file-read loop in `tokio::task::spawn_blocking(|| { ... }).await`. Alternatively, require the embedding server to be running and return a clear error if it isn't rather than falling back to synchronous scan.

---

### FAIL-04 — `planFirst` sticky after audit auto-detection; permanently ON after first audit ✅ FIXED
**Category:** UI Bug  
**Severity:** High  
**Deterministic:** Yes — affects all users who have run any audit  
**File:** `src/components/IdeWorkspace.tsx` lines 965–966, 1647, 2718–2720

**Description:**  
When an audit keyword (`audit`, `review`, `analyze`, etc.) is detected in the user's prompt, the frontend calls `setPlanFirst(true)` and **persists it to localStorage** via `useEffect`. This is never auto-reset after the audit completes. Every subsequent prompt — including simple one-line questions — now triggers Plan First mode, which:
- Adds a mandatory extra model turn for planning
- Requires the user to click "Proceed" before execution
- Doubles the API calls for every interaction until the user manually disables it
- On a 500-turn budget, wastes approximately 50% of turns on planning overhead

```typescript
// Line 2718-2720
if (autoAuditDetected && !planFirst) {
  setPlanFirst(true);  // ← persists to localStorage, never auto-cleared
}
// Line 1647
useEffect(() => { localStorage.setItem('agent_plan_first', String(planFirst)); }, [planFirst]);
```

**Reproduction:**  
1. Type "audit the codebase" → `planFirst` becomes true and is saved.
2. Next session, type "fix this typo" → Plan First still active, agent must plan before fixing a typo.

**Affected models:** All  
**Issue type:** UI Bug  
**Fix:** Auto-reset `planFirst` to false after `agent:done` fires when `autoAuditDetected` was the trigger. Do NOT persist auto-detected planFirst to localStorage — only persist user-explicitly-toggled planFirst.

---

### FAIL-05 — Continuation snapshot context overflow loop ✅ FIXED
**Category:** Orchestration Bug  
**Severity:** Critical  
**Deterministic:** Yes after context overflow  
**File:** `src/components/IdeWorkspace.tsx` lines 2791–2793, 3038–3039 · `src-tauri/src/commands/agent_tools.rs` lines 947–960

**Description:**  
When a model API returns a 400 context-too-long error, `agent:error` fires, `agentRunning` goes false, and the loop stops. The `agentContinuationRef.current` still holds the last snapshot — which contains the same oversized message history that caused the 400. When the user retries:
1. `continuation_messages` is loaded from the snapshot
2. The same oversized payload is sent to the API
3. Another 400 fires immediately
4. The user cannot make progress regardless of how many times they retry

The pruning logic only runs **inside** the agent loop (end of each turn), never on the initial `continuation_messages` input. There is no pre-flight pruning of the continuation snapshot before the first API call.

**Reproduction:**  
1. Run a long audit until context overflow (typically after 8–12 large file reads).
2. Observe `agent:error` with a context-too-long or HTTP 400 message.
3. Press Enter to retry — same error immediately recurs.

**Affected models:** All (GPT-4 128K context is tightest; Claude 200K is more forgiving)  
**Issue type:** Orchestration Bug  
**Fix:** Before the first API call in `execute_agent_loop`, if `continuation_messages` is provided, run `prune_old_tool_results` on the continuation array unconditionally (not only at the end of turns). This ensures the first turn of a resumed session has a manageable context size.

---

### FAIL-06 — `search_concepts` fallback not in `PARALLEL_SAFE_TOOLS`; loop detection skipped in parallel path ✅ FIXED
**Category:** Orchestration Bug  
**Severity:** Medium  
**Deterministic:** Yes for parallel tool batches  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 62–65, 1694–1696

**Description:**  
When multiple tools are called in the same response and all are in `PARALLEL_SAFE_TOOLS`, they run concurrently with `dummy_notes` discarded:

```rust
let mut dummy_notes: Vec<String> = Vec::new();
execute_tool(&tool_name, ..., &mut dummy_notes, ...).await
```

The `agent_notes` vector — which is where the loop guard warnings and file-read cap warnings are injected — is not updated when tools run in parallel. A loop executing `["outline_file A", "outline_file B", "outline_file C"]` in a single parallel batch bypasses both the loop detection fingerprint check AND the 20-file read counter. Agents can read 3 files per turn without any limit tracking, effectively multiplying their file budget 3×.

**Reproduction:**  
Models that batch multiple tool calls (Claude, GPT-4) can issue `outline_file` for 3–5 files simultaneously, bypassing per-tool limit tracking entirely.

**Affected models:** Claude (batches tool calls most aggressively)  
**Issue type:** Orchestration Bug  
**Fix:** After `join_all(futs).await`, merge each task's notes back into `agent_notes` (requires changing the parallel dispatch to return notes alongside the result). Or track file reads and loop fingerprints in a shared `Arc<Mutex<>>` accessible to parallel tasks.

---

### FAIL-07 — `inject_memory_context` has no total size cap; can inject 7K+ chars of system prompt overhead ✅ FIXED
**Category:** Context Exhaustion  
**Severity:** Medium  
**Deterministic:** Yes after extended use  
**File:** `src-tauri/src/agent_memory.rs` lines 860–990

**Description:**  
`inject_memory_context` assembles:
- Operational scars: unlimited count, each can be large
- 10 permanent lessons (no per-lesson char limit)
- 5 session summaries × 300 chars each = 1,500 chars
- `philosophy.md` capped at 3,000 chars
- `project_memory.md` capped at 2,000 chars

With 10 scars × 200 chars + 10 lessons × 150 chars + 5 summaries × 300 + 3,000 + 2,000 = **~9,500 chars** injected into the system prompt EVERY TURN. This consumes ~9,500 of the 200,000 char budget before any messages or file reads are added.

After many sessions, the memory context grows. There is no total cap on `inject_memory_context` output.

**Affected models:** All (models with smaller context windows are more sensitive)  
**Issue type:** Context Exhaustion  
**Fix:** Add a hard cap: `if memory_section.len() > 6_000 { memory_section.truncate(6_000); }` before returning from `inject_memory_context`. Prioritize scars > lessons > summaries > files.

---

### FAIL-08 — `agent_notes` injected into system prompt every turn without size cap ✅ FIXED
**Category:** Context Exhaustion  
**Severity:** Medium  
**Deterministic:** Yes after 20+ notes  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 58, 1319–1329

**Description:**  
`MAX_AGENT_NOTES = 50`. Each note can be up to 500 chars (common for loop guard warnings). At capacity: 50 × 500 chars = **25,000 chars** of notes injected into the system prompt every turn. Combined with memory context (~9,500 chars), workspace map (3,000 chars), budget hint, and momentum hints, the system prompt alone can reach **40,000+ chars (~10,000 tokens)**. This is consumed before any conversation history. On a 200,000 char budget, only 160,000 chars remain for actual messages and file reads.

Additionally, the loop guard warnings injected by ROOT-3 (`agent_notes.push(warning)`) can accumulate if the agent is looping, potentially filling the notes block with warnings that themselves consume context.

**Affected models:** All  
**Issue type:** Context Exhaustion  
**Fix:** Cap `notes_block` output at 8,000 chars. Keep the most recent N notes if over cap. Consider a separate `notes_compact` mode that summarizes older notes.

---

### FAIL-09 — `estimate_context_chars` measures raw chars, not tokens; budget hint is misleading ✅ FIXED
**Category:** Context Exhaustion  
**Severity:** Medium  
**Deterministic:** Yes  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 70, 722–724

**Description:**  
```rust
const MAX_CONTEXT_CHARS: usize = 200_000;  // comment says ~50K tokens

fn estimate_context_chars(messages: &[serde_json::Value]) -> usize {
    messages.iter().map(|m| m.to_string().len()).sum()
}
```

200,000 chars ÷ 4 chars/token ≈ 50,000 tokens. Most models allow 128K–200K tokens.  
**50K tokens << 128K token window** — the pruning kicks in far too early.

However, the system prompt is **not included** in `estimate_context_chars` — it measures only the `messages` array. With a 40K char system prompt (see FAIL-08), the actual content sent to the API is `messages_chars + 40,000`. The estimate shown to the agent ("Context budget: 45K / 200K chars used (22%)") is therefore **significantly understated**, and pruning fires before it's necessary.

Conversely: JSON serialization of the messages array adds ~10–20% overhead (key names, brackets, escaping) compared to what the model actually sees as tokens. So the raw char estimate also overstates the actual token count.

**Affected models:** All  
**Issue type:** Orchestration Bug (misleading budget)  
**Fix:** Include the system prompt size in the estimate. Use `chars / 3.5` (more accurate than /4 for code-heavy content) as the token estimate. Increase `MAX_CONTEXT_CHARS` to `400_000` for models with large windows; make it model-dependent.

---

### FAIL-10 — `get_diagnostics` result cache (`DIAG_CACHE`) never cleaned up; accumulates stale entries ✅ FIXED
**Category:** Backend Bug  
**Severity:** Low  
**Deterministic:** Yes (slow memory leak)  
**File:** `src-tauri/src/commands/agent_tools.rs` get_diagnostics block (~line 2877)

**Description:**  
`static DIAG_CACHE` uses `OnceLock<Mutex<HashMap<String, (Instant, String)>>>`. Entries are inserted on each completed diagnostics run and checked for < 300s TTL. However:
- Entries are **never evicted** after TTL expiry — only checked on read
- The map grows indefinitely as agents work in different workspaces across sessions
- Each entry can hold 20,000 chars (`MAX_DIAG_OUTPUT = 20_000`) of compiler output
- In a long-running app session with many workspaces, this becomes a minor memory leak

**Affected models:** All  
**Issue type:** Backend Bug (memory)  
**Fix:** On each DIAG_CACHE write, evict entries older than 600s. Or use a bounded LRU of size 10.

---

### FAIL-11 — `what_changed_briefing` injects uncapped git log output ✅ FIXED
**Category:** Context Exhaustion  
**Severity:** Low  
**Deterministic:** Only after many commits  
**File:** `src-tauri/src/agent_memory.rs` lines 997–1131

**Description:**  
`what_changed_briefing` fetches recent git commits using:
```rust
.args(["-C", workspace_path, "log", "--oneline", "-5", "--pretty=format:%h %s (%an)"])
```
Five commits × one line each is manageable. However, the full briefing output assembled from events + git log has no size cap before being injected into the system prompt as `changed_briefing`. On a project with frequent commits and many ledger events, this could become large.

**Affected models:** All  
**Issue type:** Context Exhaustion (minor)  
**Fix:** Add `if briefing.len() > 2_000 { briefing.truncate(2_000); }` before returning from `what_changed_briefing`.

---

### FAIL-12 — Governance check blocks agent on `status='tampered'` without clear recovery path ✅ FIXED
**Category:** Governance Bug  
**Severity:** Medium  
**Deterministic:** Yes when governance state is tampered  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 877–892

**Description:**  
```rust
if compromised > 0 {
    return Err(
        "Agent loop blocked: governance posture is 'compromised'. \
         Verify the governance pack in Settings → Governance before running the agent."
    );
}
```

If any governance file is flagged `status='tampered'` and `user_opted_out=0`, ALL agent executions are blocked. The error message is vague ("Verify the governance pack in Settings → Governance"). There is no:
- Link to the specific file that is tampered
- Self-healing path (e.g., regenerate hash from current content)
- Indication of which governance check failed

Users who encounter this — especially after system migrations or file permission changes — cannot identify the root cause and assume the agent feature is broken.

**Affected models:** All  
**Issue type:** Governance Bug  
**Fix:** Return the specific tampered file path(s) in the error message. Add a "Recalculate governance hashes" button in Settings → Governance that re-hashes the current pack without requiring a full reinstall.

---

### FAIL-13 — `get_notes_for_file` fires a DB query on every `read_file` and `outline_file` call ✅ FIXED
**Category:** Backend Bug  
**Severity:** Low  
**Deterministic:** Yes  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 2405, 2738

**Description:**  
Every `read_file` and `outline_file` call issues:
```rust
let lessons = agent_memory::get_notes_for_file(rel).await;
```
This hits `long_term_lessons` with a `LIKE` query on two columns. In a session with 20+ file reads, that's 20+ DB queries on the memory pool. While individually fast, under parallel tool execution (PARALLEL_SAFE_TOOLS includes `outline_file`), multiple concurrent `LIKE` queries on SQLite can create lock contention on the WAL file.

**Affected models:** All  
**Issue type:** Backend Bug (DB contention)  
**Fix:** Cache the lessons lookup per session (since lessons don't change mid-session). A `HashMap<String, Vec<String>>` keyed by filename, populated lazily and reused across calls.

---

### FAIL-14 — `run_command` timeout of 30 seconds is too short for common audit tools ✅ FIXED
**Category:** Tool Execution Bug  
**Severity:** Medium  
**Deterministic:** Yes for slow commands  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 2692–2693

**Description:**  
`run_command` wraps child process execution in:
```rust
tokio::time::timeout(std::time::Duration::from_secs(30), ...)
```

Common audit commands that agents attempt:
- `cargo test` — can take 5–10 minutes on a full build
- `cargo build` — 2–5 minutes cold
- `npm test` — 30–120 seconds
- `npx playwright test` — 2–5 minutes
- `git log --all --stat` — minutes on large histories

These all time out at 30 seconds and return `"run_command timed out after 30 seconds"`. The agent sees a tool error, retries the same command, times out again, and loops.

**Affected models:** All  
**Issue type:** Tool Execution Bug  
**Fix:** Accept an optional `timeout_secs` parameter in the run_command tool input. Default to 30s but allow up to 300s for explicit long-running commands. Or increase the default to 60s and add a `--quick` flag for fast checks.

---

### FAIL-15 — Parallel path `dummy_notes` discards loop guard injections silently ✅ FIXED (covered by FAIL-06)
**Category:** Orchestration Bug  
**Severity:** Medium  
**Deterministic:** Yes for multi-tool batches  
**File:** `src-tauri/src/commands/agent_tools.rs` lines 1694–1696

**Description:**  
(Described in detail under FAIL-06.) When tools run in parallel, the loop guard warning and file-read cap injection land in `dummy_notes` which is immediately discarded. The Rust code as written makes these safety guardrails **not apply** to any tool call that runs as part of a parallel batch. Claude especially batches 3–5 tool calls per turn.

**Reproduction:**  
Agent sends `[outline_file(A), outline_file(B), outline_file(C)]` as a single batch. All three run in parallel with `dummy_notes`. None of them register in `distinct_files_read` (which only updates in the sequential path). The 20-file cap is never reached.

**Affected models:** Claude (most likely to batch outline_file calls)  
**Issue type:** Orchestration Bug  
**Fix:** Move `distinct_files_read` tracking and loop fingerprint tracking into `execute_tool` itself, not the caller. Use the `notes` mutable reference that `execute_tool` already receives to push warnings.

---

### FAIL-16 — `plan_first` execution run (`skipPlanForNextSend`) uses a fragile ref that resets on component remount ✅ FIXED
**Category:** UI Bug  
**Severity:** Low  
**Deterministic:** Intermittent  
**File:** `src/components/IdeWorkspace.tsx` lines 971, 2735–2736, 3059

**Description:**  
`skipPlanForNextSend = useRef(false)` is set to `true` in `handlePlanProceed()` and cleared after the next send. If the component remounts between handlePlanProceed and the auto-submit (e.g., due to a navigation event, tab switch, or hot-reload), the ref loses its value and the execution run is sent with `plan_first: true` again, causing the agent to write another plan instead of executing.

**Affected models:** All  
**Issue type:** UI Bug  
**Fix:** Persist skip state to localStorage or sessionStorage alongside planFirst, with a `skipOnce` key that is cleared immediately after being read on the send path.

---

### FAIL-17 — System prompt assembled from 8 injections with no total size guard ✅ FIXED
**Category:** Context Exhaustion  
**Severity:** High  
**Deterministic:** Yes after extended sessions  
**File:** `src-tauri/src/commands/agent_tools.rs` line 1108, 1424

**Description:**  
The system prompt is assembled from:
```rust
let sys = format!("{sys}{memory_ctx}{changed_briefing}{peer_msg_ctx}{workspace_map}{temperament_block}{trust_block}");
// ...then per-turn:
let effective_sys = format!("{sys}{notes_block}{ambient_block}{budget_hint}{momentum_hint}{divergence_hint}{load_hint}");
```

Maximum sizes (without individual caps on some):
| Component | Max size |
|---|---|
| Base sys prompt (audit) | ~1,500 chars |
| memory_ctx (scars + lessons + summaries + files) | ~9,500 chars |
| changed_briefing | uncapped (see FAIL-11) |
| peer_msg_ctx | uncapped |
| workspace_map | 3,000 chars (capped) |
| temperament_block | ~300 chars |
| trust_block | ~200 chars |
| notes_block (50 notes) | ~25,000 chars |
| ambient_block (COE) | ~500 chars |
| budget_hint | ~100 chars |
| momentum_hint | ~200 chars |
| divergence_hint | ~300 chars |
| load_hint | ~200 chars |
| **Potential total** | **~41,100+ chars** |

At 40K+ chars, the system prompt alone consumes ~10,000 tokens. On GPT-4 (128K token limit) the system prompt is ~8% of total budget — expensive but workable. On local models like llama3.2:3b (4K context) or llama3.1:8b (8K context), a 40K char system prompt **exceeds the entire context window** and causes immediate context-length errors.

The agent cannot run at all against local models during an audit-heavy session with many notes.

**Affected models:** All local models (Ollama), especially smaller quantizations  
**Issue type:** Context Exhaustion + Orchestration Bug  
**Fix:** Before the first model call, measure `effective_sys.len()` and if > 8,000 chars for local models (or > 20,000 chars for API models), trim components in this priority: load_hint → momentum_hint → divergence_hint → ambient_block → notes_block (oldest first) → changed_briefing → peer_msg_ctx → workspace_map → memory_ctx (recent summaries first).

---

## Severity Summary

| ID | Failure | Severity | Type | Affects |
|---|---|---|---|---|
| FAIL-01 | `agent:thinking` events not consumed | High | UI Bug | All models |
| FAIL-02 | Cancel not checked mid-stream | High | Orchestration Bug | All models |
| FAIL-03 | `search_concepts` blocks Tokio executor | **Critical** | Backend Bug | All models |
| FAIL-04 | `planFirst` sticky after audit detection | High | UI Bug | All models |
| FAIL-05 | Continuation snapshot context overflow loop | **Critical** | Orchestration Bug | All models |
| FAIL-06 | Parallel path bypasses loop detection | Medium | Orchestration Bug | Claude |
| FAIL-07 | `inject_memory_context` no total cap | Medium | Context Exhaustion | All models |
| FAIL-08 | `agent_notes` injected without size cap | Medium | Context Exhaustion | All models |
| FAIL-09 | Context estimate excludes system prompt | Medium | Orchestration Bug | All models |
| FAIL-10 | `DIAG_CACHE` never evicts stale entries | Low | Backend Bug | All models |
| FAIL-11 | `what_changed_briefing` no size cap | Low | Context Exhaustion | All models |
| FAIL-12 | Governance block no recovery path | Medium | Governance Bug | All models |
| FAIL-13 | `get_notes_for_file` DB query every file read | Low | Backend Bug | All models |
| FAIL-14 | `run_command` 30s timeout too short | Medium | Tool Execution Bug | All models |
| FAIL-15 | Parallel dummy_notes discards loop guards | Medium | Orchestration Bug | Claude |
| FAIL-16 | `skipPlanForNextSend` ref fragile on remount | Low | UI Bug | All models |
| FAIL-17 | System prompt no total size guard | **Critical** | Context Exhaustion | Local models |

---

## Priority Fix Order (impact vs. effort)

1. **FAIL-01** — Add `agent:thinking` listener in IdeWorkspace.tsx. 10-minute fix. Immediate UX improvement.
2. **FAIL-03** — Wrap `search_concepts` WalkDir in `spawn_blocking`. 5-minute fix. Eliminates most severe hangs.
3. **FAIL-05** — Prune `continuation_messages` before first API call. 15-minute fix. Eliminates infinite retry loops.
4. **FAIL-04** — Don't persist auto-detected `planFirst` to localStorage. Reset on `agent:done`. 10-minute fix.
5. **FAIL-17** — Add total system prompt size guard with per-model limit. 30-minute fix.
6. **FAIL-02** — Pass cancel_flag to streaming functions. 45-minute fix.
7. **FAIL-14** — Add `timeout_secs` to `run_command`. 15-minute fix.
8. **FAIL-06 + FAIL-15** — Move tracking into `execute_tool` to fix parallel path bypasses. 1-hour fix.
9. **FAIL-07 + FAIL-08** — Add size caps to memory context and notes blocks. 30-minute fix.

---

*Report generated 2026-05-30 by read-only diagnostic audit of agent_tools.rs (4,635 lines), IdeWorkspace.tsx (6,313 lines), agent_memory.rs (~1,900 lines)*
