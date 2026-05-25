# More AI — Deferred Architecture Task List

> **Origin:** Extracted from `More AI Audit Task List.MD` (archived 2026-05-25).
> These two items were actioned in the audit cycle but not completed to their full
> architectural vision. They are scoped, planned, and ready for a dedicated session.
>
> **Status convention:**
> - `[ ]` Not started
> - `[~]` In progress
> - `[x]` Complete
>
> **Build rule:** Every task ends with `cargo check` (0 errors, 0 warnings) before
> the next task begins.

---

## ARCH-001 — Full Agent Command Policy Engine ✅ COMPLETE (2026-05-25)
**Origin:** AUDIT-CRIT-001 (partial fix 2026-05-25)
**Priority:** Critical — affects trust boundary between AI and OS
**Commit:** `be4bee3`

### What is already done
- `AGENT_CMD_DENYLIST` blocks ~12 credential-exfiltration and destructive patterns in `agent_tools.rs`
- Every agent shell command emits `[AGENT-AUDIT] run_command: cwd=... cmd=...` to stderr
- 30-second `tokio::time::timeout` enforced on both `run_command` and `execute_terminal_command`

### What was completed in this session

- [x] **ARCH-001-A** — Migration `0284_agent_command_policies.sql`; deny-by-default with 11 seed rows
- [x] **ARCH-001-B** — `PolicyDecision` enum + `evaluate_command_policy()` in `agent_tools.rs`
  - Matching: exact (score 3) > prefix-wildcard (score 2) > global-`*` (score 1)
- [x] **ARCH-001-C** — `AGENT_CMD_DENYLIST` replaced; approval event emitted
- [x] **ARCH-001-D** — `append_internal` called for `agent_cmd_allow` / `agent_cmd_deny` / `agent_cmd_approval_required`
- [x] **ARCH-001-E** — `agent_policy.rs`: 5 Tauri CRUD commands registered in `lib.rs`
- [x] **ARCH-001-F** — Build verified 0 errors, 0 warnings

---

## ARCH-002 — `execute_prompt` Repository Layer + Pipeline DAG
**Origin:** AUDIT-MED-020 (partial fix 2026-05-25)
**Priority:** High — affects testability and future headless extraction

### What is already done
- 9-gate `run_pre_flight_checks()` extracts the entire pre-flight section (middleware pattern ✅)
- `PreFlightResult` struct carries computed pre-flight data cleanly to the execution stage
- `emit_exec_trace()` is a module-level helper shared across all execution paths

### What was completed in this session

- [x] **ARCH-002-A** — `engine_repository.rs` (new): `PromptRepository` trait + `SqlitePromptRepository`
  - 11 async methods: fetch_model, fetch_swarm_turn_number, create_session, write_swarm_user_message,
    write_execution_metrics, flush_response, finalize_response, update_session_cost,
    write_swarm_assistant_message, finalize_metrics, finalize_session_if_complete, update_session_first_pass
- [x] **ARCH-002-B** — `execute_prompt` setup block wired: session INSERT, swarm INSERT/SELECT,
    model SELECT (returns `ModelRow`), execution_metrics INSERT all via `SqlitePromptRepository`
- [x] **ARCH-002-C** — Receiver task wired via `Arc<dyn PromptRepository>`:
    periodic flush, Done handler response + cost + swarm + metrics + session finalization
- [x] **ARCH-002-D** — `ExecutionStage` enum (6 stages) + `tracing::info!` at every transition
- **Commit:** `9bad1d3`

### What remains (deferred to second session — feature branch)

- [ ] **ARCH-002-E** — `execute_prompt_headless<R, N>` — headless execution path (HIGH RISK)
- [ ] **ARCH-002-F** — Wire `execute_prompt_headless` into `mcp_stdio.rs::tool_chat`
- [ ] **ARCH-002-G** — Integration test: normal chat + MCP `tool_chat` regression

> ⚠️ **ARCH-002-E/F must be done on a feature branch** with a full regression test before
> merging to master. The headless extraction inverts the AppHandle dependency — any mistake
> silently breaks streaming for ALL chat sessions.

---

## Completion criteria for this task list

| Task | Status |
|---|---|
| ARCH-001-A: migration | ✅ |
| ARCH-001-B: PolicyEngine struct | ✅ |
| ARCH-001-C: wire into run_command | ✅ |
| ARCH-001-D: audit chain append | ✅ |
| ARCH-001-E: CRUD commands | ✅ |
| ARCH-001-F: integration test | ✅ (build only) |
| ARCH-002-A: PromptRepository trait | ✅ |
| ARCH-002-B: session/model fetch | ✅ |
| ARCH-002-C: response persistence | ✅ |
| ARCH-002-D: ExecutionPipeline enum | ✅ |
| ARCH-002-E: headless execution | ⬜ Deferred |
| ARCH-002-F: MCP wiring | ⬜ Deferred |
| ARCH-002-G: integration test | ⬜ Deferred |

---

*Created 2026-05-25. ARCH-001 complete. ARCH-002-A/B/C/D complete. E/F/G deferred to feature branch.*
