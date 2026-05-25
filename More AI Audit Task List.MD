# More AI — Security & Architecture Audit Task List

> **Status:** Compiling findings from multiple frontier model audits. Do NOT begin remediation until all audits are in and this list is finalized.
>
> **Audits completed so far:**
> - [x] GPT-5.5 Deep Static Audit (`GPT55_DEEP_AUDIT.md`) — 2026-05-24
> - [ ] Pending additional frontier model audits
>
> **Scoring (GPT-5.5 baseline):**
> | Dimension | Score |
> |---|---|
> | Systemic Risk | 8 / 10 |
> | Determinism Confidence | 4 / 10 |
> | Governance Integrity | 3 / 10 |
> | Process Isolation | 2 / 10 |
> | Multi-Agent Safety | 4 / 10 |
> | Trust Transparency | 4 / 10 |

---

## 🔴 CRITICAL

### AUDIT-CRIT-001 — Unrestricted shell execution via Tauri command
- **Audit ref:** GPT55-CRIT-001
- **File:** `src-tauri/src/commands/terminal.rs` → `execute_terminal_command`
- **Risk:** Any renderer path can run arbitrary OS commands (`cmd /C` or `sh -c`) with no policy engine, no allowlist, no approval token, no audit log, no cancellation handle.
- **Scenario:** `execute_terminal_command("G:\\More AI by Trier OS", "type .env")` or any destructive shell command from IPC.
- **Impact:** Full local compromise, secret exfiltration, destructive filesystem writes, process spawning, governance file tampering.
- **Remediation direction:** Route all terminal execution through a capability/policy authority with explicit user-intent tokens, command classification, sandboxed cwd, audit/provenance logging, deny-by-default AI access, timeout/cancellation handles, and per-command approval.
- **Affects:** Trust · Privacy · Cost · Orchestration · Governance
- [ ] **TODO**

---

### AUDIT-CRIT-002 — MCP stdio server exposes unrestricted host filesystem R/W
- **Audit ref:** GPT55-CRIT-002
- **File:** `src-tauri/src/mcp_stdio.rs` → `tool_write_file`, `tool_read_file`, `tool_list_directory`
- **Risk:** `write_file`, `read_file`, and `list_directory` use raw `std::fs` on caller-supplied paths with no workspace boundary, no secrets denylist, no approval gate.
- **Scenario:** Launch with `--mcp-stdio`; call `write_file` targeting `governance/HASHES.json` or `read_file` targeting `.env`.
- **Impact:** Self-modifying code without approval, secret disclosure, repository corruption, context poisoning, governance/provenance tampering.
- **Remediation direction:** Enforce configured workspace roots, canonicalize paths, deny secrets/governance/generated audit paths, require approvals for writes, log immutable provenance, disable unrestricted tools by default.
- **Affects:** Determinism · Trust · Privacy · Orchestration · Governance
- [ ] **TODO**

---

### AUDIT-CRIT-003 — HTTP MCP tool calls bypass registered allow-list
- **Audit ref:** GPT55-CRIT-003
- **File:** `src-tauri/src/commands/mcp.rs` → `call_mcp_tool`, `list_mcp_tools`, `test_mcp_connection`
- **Risk:** `call_mcp_tool(url, auth_type, auth_token, tool_name, arguments)` constructs client from caller parameters directly — does not load `mcp_connections`, check `active`, enforce `allowed_tools`, or require a connection id.
- **Scenario:** Store connection allowing only `safe_tool`; invoke `call_mcp_tool` directly with same URL and `tool_name="dangerous_write"`.
- **Impact:** Tool allow-lists become advisory only; malicious prompts can call filesystem/GitHub/Slack/shell MCP tools if reachable.
- **Remediation direction:** Change execution API to accept `connection_id`; fetch active connection from DB; enforce `allowed_tools`; redact tokens; log each call with argument/result hashes; require approval for dangerous classes.
- **Affects:** Trust · Cost · Privacy · Orchestration · Governance
- [ ] **TODO**

---

### AUDIT-CRIT-004 — Absolute-path save APIs bypass workspace filesystem boundary
- **Audit ref:** GPT55-CRIT-004
- **Files:** `src-tauri/src/commands/fs.rs` → `save_text_file`, `save_binary_file`; `src/utils/docExport.ts`
- **Risk:** Backend save functions accept caller-supplied `path`, create parent dirs, and write with `fs::write` — no `enforce_boundary`, no canonicalization, no denylist.
- **Scenario:** Invoke `save_text_file` with a startup-script path or overwrite `.env`/`governance/HASHES.json`.
- **Impact:** Persistent compromise, repository tampering, binary droppers, overwrite of trusted files.
- **Remediation direction:** Gate or remove absolute save APIs; enforce canonical workspace/capability boundary, path denylist, extension controls, and provenance logging for all writes.
- **Affects:** Determinism · Trust · Privacy · Governance
- [ ] **TODO**

---

## 🟠 HIGH

### AUDIT-HIGH-001 — Scheduler due-job check is non-atomic (no claim/fencing)
- **Audit ref:** GPT55-HIGH-001
- **File:** `src-tauri/src/commands/scheduler.rs` → `check_due_jobs`, `record_scheduled_run`
- **Risk:** `check_due_jobs` selects active due jobs but does not atomically mark them claimed/running. Two concurrent callers can both receive the same `job_id`.
- **Impact:** Duplicate model calls, duplicate external app actions, double spend, false scheduler history.
- **Remediation direction:** Implement atomic `claim_due_jobs` with compare-and-set, idempotency key, lease/fencing token, and transactional next-run handling.
- **Affects:** Determinism · Cost · Orchestration · Governance
- [ ] **TODO**

---

### AUDIT-HIGH-002 — Scheduler run recording is non-transactional (state drift)
- **Audit ref:** GPT55-HIGH-002
- **File:** `src-tauri/src/commands/scheduler.rs` → `record_scheduled_run`
- **Risk:** Inserts `scheduled_runs`, updates job stats, recomputes confidence, and advances `next_run_at` as separate queries. Later failures silently ignored with `.ok()`.
- **Impact:** Job fires again on restart, broken circuit-breaker confidence, wrong history, repeated cost.
- **Remediation direction:** Wrap run insert, stats update, confidence update, and next-run advancement in one transaction; add reconciliation for inconsistent rows.
- **Affects:** Determinism · Cost · Orchestration
- [ ] **TODO**

---

### AUDIT-HIGH-003 — Speculative execution has racey concurrent limit, no idempotency key
- **Audit ref:** GPT55-HIGH-003
- **File:** `src-tauri/src/commands/speculative_executor.rs` → `trigger_speculative_execution`
- **Risk:** Counts running rows then inserts without a transaction or unique key on `(trigger_type, context_fingerprint, predicted_action)`. Concurrent triggers both see capacity and both start identical work.
- **Impact:** Duplicate local model work, stale artifacts, wrong hit/miss stats, possible duplicate paid calls.
- **Remediation direction:** Add transactionally enforced idempotency keys, unique constraints, branch/attempt IDs, and explicit branch reconciliation.
- **Affects:** Determinism · Cost · Orchestration
- [ ] **TODO**

---

### AUDIT-HIGH-004 — Speculative background tasks continue after miss/expiry, no cancellation
- **Audit ref:** GPT55-HIGH-004
- **File:** `src-tauri/src/commands/speculative_executor.rs` → `trigger_speculative_execution`, `claim_speculative_result`
- **Risk:** Background task updates DB only if row is still `running`; miss path changes DB status but does not cancel the in-flight HTTP/model request.
- **Impact:** Resource exhaustion (CPU/VRAM), latency spikes, misleading stats, inability to stop unwanted inference.
- **Remediation direction:** Store cancellation tokens/JoinHandles by speculative id; cancel HTTP/inference on miss/expiry/shutdown; add backpressure.
- **Affects:** Cost · Orchestration
- [ ] **TODO**

---

### AUDIT-HIGH-005 — `.env` files intentionally included in context ingestion
- **Audit ref:** GPT55-HIGH-005
- **File:** `src-tauri/src/commands/fs.rs` → `is_text_file`, `collect_workspace_context`
- **Risk:** `env` is in text extensions; `.env` is explicitly allowed past hidden-file skip. Whole-project context collection reads `.env` into model context.
- **Scenario:** Put `OPENROUTER_API_KEY=...` in `.env`; call `collect_workspace_context`; returned entries include `.env` content sent to cloud models.
- **Impact:** API keys, tokens, DB URLs, local credentials disclosed or persisted in traces.
- **Remediation direction:** Deny `.env`, secrets, key files, logs, generated audits, and governance hashes by default; explicit opt-in with redaction and provider-bound policy.
- **Affects:** Privacy · Trust · Governance
- [ ] **TODO**

---

### AUDIT-HIGH-006 — OpenRouter catalog sync auto-enables all fetched models
- **Audit ref:** GPT55-HIGH-006
- **File:** `src-tauri/src/commands/openrouter.rs` → `sync_openrouter_catalog`
- **Risk:** Every fetched model is inserted with `enabled=1`. Catalog refresh silently expands execution surface without user approval.
- **Impact:** Unexpected cloud calls, unplanned spend, privacy exposure, nondeterministic routing as external catalog changes.
- **Remediation direction:** Separate catalog cache from enabled registry; require explicit enablement and cost-tier policy.
- **Affects:** Cost · Determinism · Trust · Privacy
- [ ] **TODO**

---

### AUDIT-HIGH-007 — P2P peer inference grants are session-id only, not peer-bound leases
- **Audit ref:** GPT55-HIGH-007
- **Files:** `src-tauri/src/commands/p2p/transport.rs`, `identity.rs`, `session.rs`
- **Risk:** `granted_inference_sessions` is a global `HashSet<String>` keyed only by `session_id`. Inbound payload supplies session_id and model/prompt and posts to local Ollama if granted.
- **Impact:** Unauthorized local CPU/GPU use, wrong attribution, private prompt processing for untrusted peers, cost/resource abuse.
- **Remediation direction:** Bind grants to `(session_id, remote_peer_public_key, model/capability, expiry, nonce, budget)`; require signed requests; revoke on close; audit all grant/use decisions.
- **Affects:** Trust · Cost · Privacy · Governance
- [ ] **TODO**

---

### AUDIT-HIGH-008 — P2P ping loops accumulate without cancellation on reconnect
- **Audit ref:** GPT55-HIGH-008
- **File:** `src-tauri/src/commands/p2p/transport.rs` → `webrtc_create_offer`, `webrtc_create_answer`, DataChannel `on_open`/`on_close`
- **Risk:** Each channel `on_open` spawns `tokio::spawn(loop { sleep(5s); send ping })` with no stored JoinHandle/cancellation token. Close handler does not clear peer connection, channels, or grants.
- **Impact:** Background task growth, false latency, stale federation state, split UI/backend state.
- **Remediation direction:** Add connection generation IDs, cancellation tokens, explicit reset, grant revocation on close.
- **Affects:** Determinism · Orchestration · Trust
- [ ] **TODO**

---

### AUDIT-HIGH-009 — Bridge spawns Python worker without timeout, cancellation, or PID ownership
- **Audit ref:** GPT55-HIGH-009
- **File:** `more-ai-bridge/src/main.rs` → `generate_music_cmd`
- **Risk:** `tokio::process::Command::new("python")...spawn()` — no timeout, no kill-on-drop, no cancellation, stderr not drained, output path is relative `./outputs/music`.
- **Impact:** Zombie Python processes, disk growth, stuck commands, orphaned assets, nondeterministic artifact locations.
- **Remediation direction:** Absolute output dirs, drain stderr, timeout + kill-on-drop, expose cancellation, record PID/run-id/artifact hash.
- **Affects:** Determinism · Cost · Orchestration
- [ ] **TODO**

---

### AUDIT-HIGH-010 — Audit chain append is non-transactional, races the global head
- **Audit ref:** GPT55-HIGH-010
- **File:** `src-tauri/src/commands/audit_chain.rs` → `append_internal`, `verify_internal`
- **Risk:** Reads `audit_chain_head`, computes position + hash, inserts entry, updates head — four separate statements with no transaction or lock.
- **Scenario:** Two concurrent appends read the same head; both compute the same next position/previous hash.
- **Impact:** Broken audit chains, lost provenance, false tamper evidence, audit gaps during high-concurrency orchestration.
- **Remediation direction:** Wrap head read + entry insert + head update in `BEGIN IMMEDIATE` transaction; enforce unique `chain_position`; reject stale head; add reconciliation.
- **Affects:** Determinism · Trust · Governance
- [ ] **TODO**

---

### AUDIT-HIGH-011 — Migration 82 history deliberately deleted at startup
- **Audit ref:** GPT55-HIGH-011
- **File:** `src-tauri/src/db.rs` → `init_db`
- **Risk:** `DELETE FROM _sqlx_migrations WHERE version = 82` before `sqlx::migrate!` because migration 82 was modified — violates the immutability rule.
- **Impact:** Startup migration failures on existing installs, schema inconsistency, weakened governance claims.
- **Remediation direction:** Never mutate `_sqlx_migrations` in app startup. Add forward-only repair migrations and documented reconciliation scripts. Remove the DELETE.
- **Affects:** Determinism · Trust · Governance
- [ ] **TODO**

---

## 🟡 MEDIUM

### AUDIT-MED-001 — External app registration is non-transactional (partial capability state)
- **Audit ref:** GPT55-MED-001
- **File:** `src-tauri/src/commands/external_apps.rs` → `register_external_app`
- **Risk:** Upserts `external_apps`, deletes `app_capabilities`, then loops inserts — all outside a transaction. Interruption after delete leaves app authorized with missing capabilities.
- **Remediation direction:** Transactionally upsert app plus full capability set; stage then swap; add reconciliation checks.
- [ ] **TODO**

---

### AUDIT-MED-002 — External app execution logging is self-reported, not tied to enforced execution
- **Audit ref:** GPT55-MED-002
- **File:** `src-tauri/src/commands/external_apps.rs` → `preflight_app_actions`, `log_app_execution`
- **Risk:** Caller can log success without execution, or execute without logging. Preflight and log are separate calls with no enforcement link.
- **Remediation direction:** Create one `execute_app_action` path that owns preflight, approval, execution, output capture, and append-only log.
- [ ] **TODO**

---

### AUDIT-MED-003 — Governance HASHES.json is static and not enforced by write paths
- **Audit ref:** GPT55-MED-003
- **Files:** `governance/HASHES.json`, `src-tauri/src/commands/fs.rs`, `mcp_stdio.rs`, `audit_chain.rs`
- **Risk:** Write paths can overwrite governance files; audit entries accept optional/empty `governance_hash`. Governance integrity becomes convention, not enforcement.
- **Remediation direction:** Treat governance pack as immutable at runtime; verify `HASHES.json` before sensitive operations; bind verified pack hash into all run/audit records.
- [ ] **TODO**

---

### AUDIT-MED-004 — Raw `ALTER TABLE ADD COLUMN` migrations are not idempotent
- **Audit ref:** GPT55-MED-004
- **Files:** `migrations/0007_session_context.sql`, `0008_governance.sql`, `0009_source_class.sql`, `0010_boundary_decision.sql`, `0013–0017_*.sql`, `0021_*.sql`
- **Risk:** Bare `ALTER TABLE ... ADD COLUMN` without `IF NOT EXISTS`. Column already present from a partial migration → startup fails with duplicate-column error.
- **Remediation direction:** Add schema reconciliation/preflight or wrap in `IF NOT EXISTS`; add forward-only repair migrations; never delete migration ledger rows.
- [ ] **TODO**

---

## 🔵 LOW

### AUDIT-LOW-001 — PDF export uses nested timeouts for iframe cleanup
- **Audit ref:** GPT55-LOW-001
- **File:** `src/utils/docExport.ts` → `saveAsPdf`
- **Risk:** Nested `setTimeout` for iframe creation and removal — cleanup is best-effort if component unmounts mid-print.
- **Remediation direction:** Event-based cleanup with finally-style DOM removal.
- [ ] **TODO**

---

## 📋 FINDINGS TO CROSS-REFERENCE ACROSS AUDITS

The following findings were called out as the most dangerous architectural patterns. Future audit reports should confirm, expand, or contradict these:

| # | Pattern | GPT-5.5 Verdict |
|---|---|---|
| 1 | No single mandatory capability/policy authority for dangerous ops | Confirmed Critical |
| 2 | SQLite as coordination substrate with read-then-write (not CAS) state transitions | Confirmed Critical |
| 3 | Process ownership: spawned shell/Python/model work has timeout but no durable PID or cancellation | Confirmed High |
| 4 | Audit/provenance: high-risk actions can occur without cryptographic authority-generated log entry | Confirmed High |
| 5 | Secrets (.env) flow into model context by design | Confirmed High |
| 6 | OpenRouter catalog discovery = execution enablement | Confirmed High |
| 7 | P2P inference grants not bound to authenticated peer identity | Confirmed High |

---

## 🗂️ AUDIT LOG

| Date | Model | Audit File | Findings |
|---|---|---|---|
| 2026-05-24 | GPT-5.5 | `GPT55_DEEP_AUDIT.md` | 4 Critical · 11 High · 4 Medium · 1 Low |
| TBD | TBD | pending | — |
| TBD | TBD | pending | — |

---

*Last updated: 2026-05-24. Do not begin remediation until audit log is complete.*
