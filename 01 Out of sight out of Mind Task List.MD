# 01 Out of Sight Out of Mind Task List
**Date:** 2026-06-25
**Source:** Deep sanity-check audit — self-directed, looking for things that passed all tests but carry latent risk.
**Approach:** Safe and surgical — one item, one commit, one verify pass.

These are the things that *look* fine because they compile, all tests pass, and nothing is obviously broken — but are quietly waiting to cause problems in production.

---

## Working Rules
- Touch only the minimum code required for each item.
- Run `cargo check` + `tsc --noEmit` before and after every change.
- One task = one commit. Check off immediately when done.
- Never batch two tasks into one commit.

---

## CATEGORY 1 — Static RwLock Poison Hazard 🔴 HIGH

### ✅ OSM-01 — `voice_conductor.rs` has 14+ `RwLock::read/write().unwrap()` on a permanent static

**Files:** `src-tauri/src/commands/voice_conductor.rs:248, 400, 418, 427, 440, 451, 457, 463, 469, 479, 486, 497, 516, 526, 542`

The `conductor()` function returns `&'static RwLock<VoiceConductorInner>`. Every read/write call uses `.unwrap()`. If any thread panics while holding this lock, every subsequent voice/TTS operation for the rest of the session crashes permanently — no recovery path, no user-visible message, just silent failure.

**Fix:** Replace every `.read().unwrap()` / `.write().unwrap()` with `.read().unwrap_or_else(|e| e.into_inner())` / `.write().unwrap_or_else(|e| e.into_inner())` (poison recovery pattern). This lets the state continue functioning even after a poisoned lock rather than cascading.

**Verify:**
- [ ] `cargo check` passes
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib` passes

---

### ✅ OSM-02 — `port_registry.rs` has 8+ `RwLock::read/write().unwrap()` on a permanent static

**Files:** `src-tauri/src/commands/port_registry.rs:95, 108, 133, 153, 161, 167, 179, 195`

Same pattern as OSM-01 — the `registry()` function returns `&'static RwLock<PortRegistry>`. Poison of this lock would break all sidecar port assignment and cleanup for the session.

**Fix:** Same poison-recovery pattern as OSM-01: replace `.unwrap()` with `.unwrap_or_else(|e| e.into_inner())` on all read/write calls in this file.

**Verify:**
- [ ] `cargo check` passes
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib` passes

---

## CATEGORY 2 — Unvalidated Path to Shell Tools 🔴 HIGH

### ✅ OSM-03 — `cargo check` and `npx tsc` workspace path not canonicalized before shell use

**File:** `src-tauri/src/commands/agent_tools.rs:5428–5465`

```rust
let ws = workspace_path.to_string();  // line 5428 — raw, no canonicalize
...
cargo_cmd.current_dir(&rust_dir)  // line 5445 — rust_dir = ws or ws + "/src-tauri"
npx_cmd.current_dir(&ws)          // line 5463 — ws used directly
```

The git commands were canonicalized in TASK-22, but `cargo check` and `npx tsc` still use the raw `workspace_path` string. Same risk: user-provided working directory could point at a malicious repository or outside the workspace root.

**Fix:** Add `std::path::Path::new(workspace_path).canonicalize()` at line 5428, same pattern used for git commands at lines 5264 and 5284. Use `canonical_ws` for both `cargo` and `npx` current_dir.

**Verify:**
- [ ] `cargo check` passes
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib` passes

---

## CATEGORY 3 — MCP Server Wildcard CORS 🟠 MEDIUM

### ✅ OSM-04 — MCP server returns `Access-Control-Allow-Origin: *` on all responses

**File:** `src-tauri/src/commands/mcp_server.rs:348, 366, 378`

The MCP server binds to `127.0.0.1` (loopback only) and requires a Bearer token for protected methods — both are correct. However, `Access-Control-Allow-Origin: *` on all responses means any local web page (or browser extension) that discovers the MCP port can pre-flight an authenticated request and read the auth token hint response, then probe the exposed methods.

**Fix:** Change the CORS origin from `*` to `tauri://localhost` (production) or `http://localhost:1420` (dev) — the only origins that should legitimately call this server. Add an `Origin` header check in `handle_connection` that returns `403` for non-Tauri origins on non-OPTIONS requests.

**Verify:**
- [ ] `cargo check` passes
- [ ] Confirm MCP server still receives requests from the Tauri WebView after the change

---

## CATEGORY 4 — SQL Column Name Interpolation 🟠 MEDIUM

### ✅ OSM-05 — `code_brain.rs` interpolates a column name directly into SQL

**File:** `src-tauri/src/commands/code_brain.rs:867–874`

```rust
let col = match agent_role.as_str() {
    "researcher" => "researcher_verdict",
    "critic"     => "critic_verdict",
    "adversary"  => "adversary_verdict",
    _            => return Err(...)
};
sqlx::query(&format!(
    "UPDATE code_brain_verification_runs SET {} = ? ...", col
))
```

The whitelist check at lines 860–864 prevents SQL injection on the column name, but the pattern is fragile — a future contributor editing the match might add a branch that doesn't go through the whitelist. The `?` binding pattern cannot be used for column names in SQLite, but the approach can be made explicit.

**Fix:** Convert to a set of explicit `sqlx::query()` calls (one per column) inside the match arms instead of composing the SQL string dynamically. Eliminates the need for any interpolation at all.

**Verify:**
- [ ] `cargo check` passes
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib` passes

---

### ✅ OSM-06 — `maintenance.rs` SQL DELETE uses formatted datetime strings

**File:** `src-tauri/src/maintenance.rs:329, 336, 361, and adjacent`

```rust
let runs_cutoff = format!("datetime('now', '-{} months')", cfg.retention_months_runs);
sqlx::query(&format!("DELETE FROM model_runs WHERE started_at < {runs_cutoff}"))
```

`retention_months_runs` is `i64` from the DB so injection is impossible, but the format-string-into-query pattern is an anti-pattern that bypasses SQLx's binding layer entirely. The datetime function should be in the query itself with a bound integer parameter.

**Fix:** Rewrite as:
```rust
sqlx::query("DELETE FROM model_runs WHERE started_at < datetime('now', '-' || ? || ' months')")
    .bind(cfg.retention_months_runs)
```
Apply the same fix to all four format-string DELETE queries in this file.

**Verify:**
- [ ] `cargo check` passes
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib` passes

---

## CATEGORY 5 — Pervasive eprintln!/println! in Release Builds 🟠 MEDIUM

### ✅ OSM-07 — 376 `eprintln!/println!` in production Rust commands — invisible in release

**Files (highest density):**
- `src-tauri/src/commands/bitnet_server.rs` — `[MUTEX-POISON]` diagnostic prints
- `src-tauri/src/commands/agent_tools.rs` — audit failure messages
- `src-tauri/src/commands/agent_orchestrator.rs` — DB persist failures
- `src-tauri/src/commands/agent_router.rs` — analytics failures
- `src-tauri/src/api_catalog.rs` — seed diagnostics
- `src-tauri/src/antigravity_gate.rs` — governance restore errors

In a Tauri desktop app there is no terminal in release builds. All these messages are silently dropped. When something goes wrong in production (audit failures, mutex poison events, DB persist errors), there is zero log trace.

**Fix (incremental):** Replace the highest-value clusters first:
1. `bitnet_server.rs` `[MUTEX-POISON]` prints → `tracing::error!`
2. `agent_tools.rs` audit failure prints → `tracing::warn!`
3. `api_catalog.rs` seed prints → `tracing::info!` / `tracing::error!`
4. `antigravity_gate.rs` governance restore prints → `tracing::error!`

Use the same `tracing::info!` / `tracing::error!` pattern established in `agent_memory.rs` (TASK-20). Bin target `src-tauri/src/bin/more_ai.rs` is exempt — it's a CLI binary and stderr is correct there.

**Verify:**
- [ ] `cargo check` passes
- [ ] Zero new `clippy::print_stderr` or `clippy::print_stdout` warnings

---

## CATEGORY 6 — Dead / Orphaned Server Files 🟡 LOW

### ✅ OSM-08 — `avatar_server.py`, `threed_server.py`, `game_asset_server.py` live in project root but are removed features

**Files:** `avatar_server.py`, `threed_server.py`, `game_asset_server.py`

CLAUDE.md documents that 3D/avatar/game are permanently removed. `threed_server.py` and `avatar_server.py` are not embedded via `include_str!` anywhere in Rust, and are not referenced in any Tauri command. They are dead files at the project root alongside the 14 live servers, which causes confusion and would be bundled into `python_env.zip` if the build script is not careful.

Note: `game_asset_server.py` IS referenced from Rust (`commands/sfx.rs`? — verify), but the feature is UI-removed.

**Fix:** Move `avatar_server.py`, `threed_server.py` to `_archive/` (they are already gitignored there). Confirm `game_asset_server.py` is still needed before moving it — it was just audited and received `_TokenAuth`. If it has no corresponding Rust command, move it too.

**Verify:**
- [ ] `cargo check` passes (no broken `include_str!` references)
- [ ] `grep -rn "avatar_server\|threed_server" src-tauri/src/` returns no references to the moved files

---

### ✅ OSM-09 — `MIGRATION_GAPS.md` says "Next available: 0312" but highest is now 0317

**File:** `src-tauri/migrations/MIGRATION_GAPS.md:66`

Six new migrations (0312–0317) have been added since the document was last updated. The "Next available migration number" comment is stale and will cause the next developer to create a conflicting migration.

**Fix:** Update the final line from `**Next available migration number: 0312**` to `**Next available migration number: 0318**`.

**Verify:**
- [ ] `node scripts/check_migration_gaps.cjs` still passes
- [ ] The document is accurate

---

## CATEGORY 7 — Integer Overflow Guards 🟡 LOW

### ✅ OSM-10 — `recording.rs` and `streaming.rs` cast buffer sizes to `u32` without overflow guard

**Files:**
- `src-tauri/src/commands/p2p/recording.rs:725, 734, 761, 770`
- `src-tauri/src/commands/p2p/streaming.rs` (same pattern)

```rust
let buf = MFCreateMemoryBuffer(nv12.len() as u32)  // nv12 = width * height * 3/2
```

For standard resolutions (up to 4K: ~12 MB) the cast is safe. But if the screen capture API ever returns a pathological resolution, `nv12.len()` could theoretically exceed `u32::MAX` (4 GB), causing a silent wrap-around that allocates a tiny buffer and then overflows it in `copy_nonoverlapping`.

**Fix:** Add a pre-check before each cast:
```rust
let len_u32 = u32::try_from(nv12.len())
    .map_err(|_| "Frame buffer exceeds 4 GB — refusing to encode".to_string())?;
let buf = MFCreateMemoryBuffer(len_u32)...
```

**Verify:**
- [ ] `cargo check` passes
- [ ] No regressions in P2P recording/streaming

---

## CATEGORY 8 — Incomplete Logging Infrastructure 🟡 LOW

### ✅ OSM-11 — `api_catalog.rs` startup messages go to stdout — invisible in release

**File:** `src-tauri/src/api_catalog.rs:495, 504, 742, 749`

`api_catalog` runs at every app startup to seed the model catalog. Its success/failure messages (`println!("[api_catalog] Seed complete...")` / `eprintln!(...)`) are discarded in release builds. Catalog seed failures are silent.

This is a subset of OSM-07 but flagged separately because `api_catalog` runs at startup and its failures are particularly hard to diagnose.

**Fix:** Replace the 4 print macros with `tracing::info!` / `tracing::error!` (same pattern as `agent_memory.rs`). Since `tracing` is already imported in the crate, no new dependency needed.

**Verify:**
- [ ] `cargo check` passes

---

### ✅ OSM-12 — `antigravity_gate.rs` governance restore failures use `eprintln!`

**File:** `src-tauri/src/antigravity_gate.rs:92, 95`

The governance file restore path (triggered when tampered governance files are detected) writes its failure report to stderr — invisible in production. A governance restore failure should be a high-visibility event.

**Fix:** Replace `eprintln!` with `tracing::error!` in both restore-failure paths.

**Verify:**
- [ ] `cargo check` passes
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib` — antigravity tests still pass

---

## CATEGORY 9 — fractal_swarm / unified_agent SQL Pattern 🟡 LOW

### ✅ OSM-13 — `fractal_swarm.rs` and `unified_agent.rs` use `sqlx::query(&format!(...))` — verify values are internal-only

**Files:**
- `src-tauri/src/commands/fractal_swarm.rs:544`
- `src-tauri/src/commands/unified_agent.rs:571`

These two files use the same format-string SQL pattern as OSM-05/OSM-06. Before fixing, verify what values are interpolated. If any interpolated value is user-supplied (not a compile-time constant or an internal enum), convert to bound parameters or explicit match arms.

**Fix:** Read each callsite, identify the interpolated value, and either:
a) If internal enum/constant — add a comment documenting why it's safe, OR
b) If user-derived — rewrite to bound parameters or explicit match arms.

**Verify:**
- [ ] `cargo check` passes

---

## CATEGORY 10 — .gitignore Coverage Gaps 🟡 LOW

### ✅ OSM-14 — `.gitignore` is missing patterns for common sensitive development artifacts

**File:** `.gitignore`

Current `.gitignore` covers `.env`, `*.key`, `*.db`, `*.pem`, `*.crt`, `*.pfx`. Missing:

- `*.lock` (pip freeze lock files — we just created `requirements_main.lock` and `requirements_music.lock` which ARE intentional, but other lock files should be reviewed)
- `screenshots/` / `Screenshots/` — the `Screenshots/` directory is untracked and is a developer artifact that should be ignored
- `*.bak` / `*.tmp` — common editor artifacts
- `src-tauri/src/commands/*.rs.bak` — partial edit backups

**Fix:** Add to `.gitignore`:
```
Screenshots/
screenshots/
*.bak
*.tmp
```

Note: Do NOT add `*.lock` as a blanket rule — `requirements_main.lock` and `requirements_music.lock` are intentionally tracked.

**Verify:**
- [ ] `git status` no longer shows `Screenshots/` as untracked

---

## CATEGORY 11 — Stale Documentation 🟡 LOW

### ✅ OSM-15 — `MIGRATION_GAPS.md` status line is stale (separate from OSM-09)

**File:** `src-tauri/migrations/MIGRATION_GAPS.md:7–9`

The document says:
> **Status as of 2026-06-18:** 288 migration files are present. The highest applied migration file is `0311_...`

As of today there are 294 migration files and the highest is `0317_dugbee_voice_event_log.sql`.

**Fix:** Update the status line to reflect current counts and the correct highest migration. While editing, also update the "Next available" per OSM-09 (these two can be one commit together).

**Verify:**
- [ ] Document is accurate
- [ ] `node scripts/check_migration_gaps.cjs` passes

---

## Summary

| ID | Category | Severity | Short Description |
|----|----------|----------|-------------------|
| OSM-01 | Static RwLock Poison | 🔴 HIGH | `voice_conductor.rs` 14+ `.unwrap()` on static RwLock — session-wide TTS failure on first panic |
| OSM-02 | Static RwLock Poison | 🔴 HIGH | `port_registry.rs` 8+ `.unwrap()` on static RwLock — port assignment breaks for the session |
| OSM-03 | Unvalidated Path | 🔴 HIGH | `cargo check` / `npx tsc` workspace path not canonicalized (same gap as git commands fixed in TASK-22) |
| OSM-04 | CORS Over-Permissive | 🟠 MEDIUM | MCP server returns `Access-Control-Allow-Origin: *` — any local page can probe it |
| OSM-05 | SQL Interpolation | 🟠 MEDIUM | `code_brain.rs` column name in `format!()` SQL — fragile whitelist pattern |
| OSM-06 | SQL Interpolation | 🟠 MEDIUM | `maintenance.rs` 4× DELETE queries built with format strings instead of bound params |
| OSM-07 | Invisible Logging | 🟠 MEDIUM | 376 `eprintln!/println!` in production commands — all discarded in release builds |
| OSM-08 | Dead Files | 🟡 LOW | `avatar_server.py` + `threed_server.py` are removed features sitting in project root |
| OSM-09 | Stale Doc | 🟡 LOW | `MIGRATION_GAPS.md` says next available is 0312, actual is 0318 |
| OSM-10 | Integer Overflow | 🟡 LOW | `recording.rs` / `streaming.rs` cast frame buffer `usize` to `u32` without overflow guard |
| OSM-11 | Invisible Logging | 🟡 LOW | `api_catalog.rs` startup seed messages discarded in release |
| OSM-12 | Invisible Logging | 🟡 LOW | `antigravity_gate.rs` governance restore failures discarded in release |
| OSM-13 | SQL Interpolation | 🟡 LOW | `fractal_swarm.rs` + `unified_agent.rs` — verify format-string SQL values are internal-only |
| OSM-14 | gitignore Gap | 🟡 LOW | Missing patterns for `Screenshots/`, `*.bak`, `*.tmp` |
| OSM-15 | Stale Doc | 🟡 LOW | `MIGRATION_GAPS.md` status block shows wrong file count and highest migration |

**Total: 15 items — ✅ ALL 15 COMPLETE**

Completed 2026-06-25.

---

*Generated from deep codebase inspection — 2026-06-25*
*Read-only audit. Zero files were modified during the scan.*
