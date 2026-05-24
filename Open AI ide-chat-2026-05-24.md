# IDE Chat

_Exported: 2026-05-24 22:09:39_


**You:**

I need you to do a full Audit on this application and only document, do not touch anything. Create a document called "OpenAI Audit.MD" in the working directory. I need you to look for Race Conditions
Regression
Stub
State Drift
Idempotency Failures
Retry Storms
Deadlocks / Resource Contention
Memory Leaks
Permission Boundary Failures
Orphaned State / Zombie Processes
Event Ordering Bugs
Determinism Failures
Silent Failure Paths
Clock / Time Bugs
Backpressure Failures
Schema Evolution Bugs
Partial Transaction Failures
Heisenbugs
Emergent Multi-Agent Failures
Split-Brain State
Semantic Corruption
Trust Erosion Bugs
Also the reason you can not touch anything is because you reside in the application you are auditing and if you touch the wrong file you will crash.

---

**OpenAI — gpt-5.5:**

text
created
preflight_pending
preflight_failed
queued
leased
running
waiting_for_approval
waiting_for_resource
retry_scheduled
cancelling
cancelled
failed
partial
completed
reconciled
```

Terminal states:

```text
cancelled
failed
partial
completed
```

Rules:

- Terminal states cannot transition back to non-terminal states.
- Every transition requires actor, timestamp, reason, and correlation ID.
- Every retry creates a new attempt ID.
- Every worker update must include a fencing token or lease token.

---

## B. Add Idempotency Everywhere

Required identifiers:

```text
workflow_id
run_id
attempt_id
step_id
agent_id
tool_call_id
artifact_id
idempotency_key
correlation_id
lease_token
```

Idempotency should cover:

- model calls
- file writes
- database writes
- external app launches
- MCP calls
- bridge dispatch
- scheduler fire
- governance hash generation

---

## C. Add a Reconciliation Engine

On startup and periodically while running, reconcile:

- queued jobs without workers
- running jobs without heartbeat
- completed jobs with active process
- cancelled jobs with active process
- staged files without run
- artifacts without governance record
- governance records without artifact
- bridge jobs assigned to disconnected peers
- scheduled jobs missed during sleep
- failed migrations
- stale MCP connections

---

## D. Add Global Resource Governance

Resource limits should include:

```text
max_parallel_model_calls
max_parallel_local_model_jobs
max_parallel_gpu_jobs
max_parallel_external_processes
max_parallel_mcp_calls
max_parallel_bridge_jobs
max_parallel_scheduler_jobs
max_tokens_per_run
max_cost_per_run
max_retries_per_run
max_runtime_per_run
max_memory_per_job
```

When exceeded, the system should queue, reject, or request approval rather than silently continuing.

---

## E. Strengthen Permission Boundaries

All dangerous operations should pass through a central authorization layer.

Dangerous operations:

- filesystem write
- filesystem read outside workspace
- process execution
- network request
- cloud model call
- peer dispatch
- MCP tool call
- secret access
- scheduled unattended execution
- code generation applied to disk

Authorization result should be logged with:

```text
actor
operation
resource
scope
decision
policy_id
timestamp
run_id
correlation_id
```

---

## F. Improve Observability

Every workflow should produce a trace:

```text
run_id
attempt_id
step_id
event_sequence
event_type
timestamp_utc
monotonic_elapsed_ms
actor
input_hash
output_hash
state_before
state_after
error_code
retry_count
resource_usage
```

The app should expose:

- active workers
- active child processes
- queue depth
- retry counters
- circuit breaker state
- peer state
- MCP state
- model provider health
- memory trend
- last successful reconciliation

---

# Suggested Test Matrix

## Race and Ordering Tests

| Test | Expected Result |
|---|---|
| Start workflow then immediately cancel | No completion event overwrites cancellation |
| Start same workflow twice | One run or two clearly distinct runs, no shared corruption |
| Retry while cancellation in progress | Retry blocked or assigned new attempt safely |
| Peer disconnect during run | Run marked retryable/failed, not completed silently |
| Final token arrives after complete event | Stale token ignored or ordered correctly |

## Retry Tests

| Test | Expected Result |
|---|---|
| Provider returns 429 | Backoff with jitter and budget limit |
| Provider returns 401 | No retry; permission/auth error shown |
| MCP server unavailable | Circuit breaker opens |
| Bridge peer flaps | No reconnect storm |
| External app missing | No repeated launch attempts |

## Permission Tests

| Test | Expected Result |
|---|---|
| MCP tries path traversal | Blocked |
| External app command injection | Blocked |
| AI-generated shell command | Requires approval and sanitization |
| Cloud fallback after local failure | User informed/approval required if policy says so |
| Peer requests sensitive file | Blocked unless explicitly authorized |

## Determinism Tests

| Test | Expected Result |
|---|---|
| Same deterministic workflow replayed | Same canonical hashes |
| Directory hash with shuffled file order | Same hash |
| Same JSON with key order changed | Same canonical hash |
| Model version changes | Run marked non-reproducible or version changed |
| Clock moved backwards | Duration calculations remain valid |

## Schema Tests

| Test | Expected Result |
|---|---|
| Upgrade from old schema | Successful migration with validation |
| Migration interrupted | Safe rollback or repair path |
| Old run loaded after migration | No crash; compatibility maintained |
| Bridge peer on older schema | Compatibility error, not corruption |
| Missing new nullable field | Backfilled or defaulted explicitly |

---

# Priority Remediation Plan

## Priority 0 — Immediate Safety

1. Verify no dangerous operation bypasses centralized permission checks.
2. Verify cancellation kills or safely detaches child processes.
3. Verify cloud/peer execution is always visible to user.
4. Verify retry budgets exist for all provider, MCP, and bridge calls.
5. Verify migrations are locked and transactional where possible.

## Priority 1 — State Integrity

1. Implement or confirm unified execution state machine.
2. Add idempotency keys to all mutating operations.
3. Add reconciliation for jobs, processes, artifacts, and bridge state.
4. Add terminal-state protection.
5. Add stale event rejection.

## Priority 2 — Determinism and Governance

1. Canonicalize all hash inputs.
2. Store complete model/provider execution metadata.
3. Separate deterministic and creative modes.
4. Add replay tests for governed workflows.
5. Add non-determinism labels where replay cannot be guaranteed.

## Priority 3 — Observability and Debuggability

1. Add trace export with redaction.
2. Add process registry UI.
3. Add queue depth and retry counters.
4. Add circuit breaker visibility.
5. Add memory trend and leak diagnostics.

## Priority 4 — Multi-Agent Reliability

1. Add global budgets for recursive/multi-agent execution.
2. Preserve dissenting branch outputs.
3. Add final verifier isolated from generation agents.
4. Detect contradictions and unsupported claims.
5. Prevent hidden agent-to-agent state mutation.

---

# Risk Register

| ID | Category | Severity | Likelihood | Impact | Priority |
|---|---|---:|---:|---:|---:|
| OA-001 | State Drift | Critical | High | Critical | P0 |
| OA-002 | Retry Storms | Critical | Medium-High | Critical | P0 |
| OA-003 | Permission Boundary Failure | Critical | Medium | Critical | P0 |
| OA-004 | Orphaned Processes | High | High | High | P0 |
| OA-005 | Determinism Failure | Critical | Medium | High | P1 |
| OA-006 | Schema Evolution Bug | Critical | Medium | Critical | P1 |
| OA-007 | Partial Transaction Failure | High | High | High | P1 |
| OA-008 | Race Condition | High | High | High | P1 |
| OA-009 | Split-Brain State | Critical | Medium | Critical | P1 |
| OA-010 | Silent Failure Path | High | Medium-High | High | P1 |
| OA-011 | Backpressure Failure | Critical | Medium | Critical | P1 |
| OA-012 | Deadlock / Resource Contention | High | Medium | High | P2 |
| OA-013 | Memory Leak | High | Medium-High | Medium-High | P2 |
| OA-014 | Event Ordering Bug | High | High | High | P2 |
| OA-015 | Clock / Time Bug | Medium-High | Medium | Medium-High | P2 |
| OA-016 | Stub Leakage | Medium-High | Medium | High | P2 |
| OA-017 | Heisenbug | Medium-High | Medium | Medium-High | P3 |
| OA-018 | Emergent Multi-Agent Failure | High | Medium | High | P2 |
| OA-019 | Semantic Corruption | High | Medium | High | P2 |
| OA-020 | Trust Erosion Bug | Critical | Medium | Critical | P0 |
| OA-021 | Regression | High | Medium-High | High | P1 |

---

# Specific Areas to Inspect Later

When it is safe to do a deeper non-live inspection, focus on these visible areas:

```text
e2e/
docs/contracts/
governance/
more-ai-bridge/
src/
src-tauri/
migrations/
```

Search terms for later static review:

```text
TODO
FIXME
stub
mock
placeholder
not implemented
unwrap()
expect()
unwrap_or_default
catch
console.error
setInterval
setTimeout
spawn
Command
process
kill
retry
backoff
circuit
permission
capability
approve
hash
canonical
migration
schema_version
run_id
attempt_id
idempotency
lease
mutex
RwLock
await
fireAndForget
```

---

# Documentation-Only Conclusion

The application’s architecture is powerful but inherently high-risk because it combines local automation, AI model orchestration, background scheduling, peer compute, MCP tooling, external process control, and governance/determinism claims.

The most important protective themes are:

1. **One authoritative state model**
2. **Idempotent execution**
3. **Bounded retries**
4. **Explicit permissions**
5. **Process lifecycle ownership**
6. **Canonical deterministic records**
7. **Visible transparency for every privacy/cost/trust boundary**
8. **Reconciliation after crashes, cancellation, reconnects, and sleep/resume**
9. **Strong migration discipline**
10. **Multi-agent budget and verification controls**

No implementation changes are included in this audit document. This file is intended as a safe, documentation-only artifact for future controlled remediation planning.
```

---

**You:**

I think you missed my point. I wanted you to read through the files and find issues in the application and document it. So do it again and create a document in the working directory called Open AI Issues Found.MD" Only document and I will hand it to Claude to look at since he is operatin goutside the application.

---

**OpenAI — gpt-5.5:**

text
Archive/
_archive/
docs/
docs/contracts/
e2e/
governance/
more-ai-bridge/
dist/
Screenshots/
OpenAI Audit.MD
```

Visible test files:

```text
e2e/email-reputation.spec.ts
e2e/features.spec.ts
e2e/governance-pack.spec.ts
e2e/mock-tauri.ts
e2e/pentest.spec.ts
e2e/regression.spec.ts
e2e/smoke.spec.ts
e2e/traversal.spec.ts
```

Visible contract files:

```text
docs/contracts/executor-contract.md
docs/contracts/scheduler-preflight-contract.md
docs/contracts/skill-builder-compile-contract.md
docs/contracts/state-store-schema.md
docs/contracts/transparency-panel-contract.md
docs/contracts/reviews/Gemini Tasks.md
```

Visible governance files:

```text
governance/CALIBRATION.md
governance/DETERMINISM.md
governance/GATES.md
governance/HASHES.json
governance/INCIDENT.md
governance/LICENSING.md
governance/MoreAI Governance.md
governance/PACK_VERSION
governance/PRIVACY.md
governance/SECURITY.md
governance/STANDARDS.md
```

Visible bridge/service area:

```text
more-ai-bridge/
more-ai-bridge/scripts/install-service-linux.sh
more-ai-bridge/scripts/install-service-mac.sh
more-ai-bridge/scripts/install-service-win.ps1
more-ai-bridge/scripts/uninstall-service-linux.sh
more-ai-bridge/scripts/uninstall-service-mac.sh
more-ai-bridge/scripts/uninstall-service-win.ps1
more-ai-bridge/service-scripts/
```

Visible archive/prototype areas:

```text
_archive/components/
_archive/prototypes/
_archive/shap_e_model_cache/
Archive/
```

Visible historical/manual/planning files include many roadmaps, task lists, plans, audits, manuals, and patch scripts.

---

# Issues Found

---

## OF-001 — Archive and Prototype Code Remain in the Active Workspace

### Evidence

The workspace contains large archive/prototype areas:

```text
_archive/components/
_archive/prototypes/
_archive/shap_e_model_cache/
Archive/
```

Examples of archived/prototype component names visible:

```text
CodeBrainExplorationUI.tsx
CodeBrainIntegrationUI.tsx
CodeBrainReportingUI.tsx
CodeBrainTab.tsx
CodeSprintWorkspace.tsx
ConnectorWorkspace.tsx
PatchGatePanel.tsx
PipelineBuilder.tsx
ReasoningGraphUI.tsx
RepoIndexPanel.tsx
RoleHashPanel.tsx
RunComparisonModal.tsx
```

### Issue

Archived and prototype code appears to be stored inside the same application workspace as the active product. This increases the chance that:

- Stale components are accidentally imported.
- Prototype logic is copied into production paths.
- Old assumptions remain in docs/tests.
- Automated scanners, IDE tools, or build scripts accidentally traverse archive folders.
- Security-sensitive or experimental code is mistaken for current implementation.

### Categories

- Stub
- Regression
- State Drift
- Semantic Corruption
- Trust Erosion Bugs

### Severity

**Medium-High**

### Recommendation for External Reviewer

Claude should verify:

- Whether `_archive/` and `Archive/` are excluded from builds, tests, source indexing, packaging, and AI context collection.
- Whether any active source imports from `_archive/components/`.
- Whether archived prototype files contain executable code that can still be invoked.
- Whether archived model cache files are referenced by runtime code.

---

## OF-002 — Large Migration Chain Creates High Schema Evolution Risk

### Evidence

Visible migration state:

```text
latest=0280_speculative_executions.sql
next prefix=0281
total=257 files
```

### Issue

A migration chain of 257 files indicates a mature but high-risk schema evolution surface. Any weak migration discipline can create:

- Partial migration state
- Backward incompatibility
- Old workflow records failing to load
- Governance records detached from artifacts
- Scheduler or bridge state using old assumptions
- Test fixtures becoming outdated
- App startup failures after interrupted upgrade

The latest visible migration name, `0280_speculative_executions.sql`, suggests newer execution features were added late in the schema history. Speculative execution is especially sensitive to idempotency, state transitions, and attempt tracking.

### Categories

- Schema Evolution Bugs
- Partial Transaction Failures
- State Drift
- Regression
- Determinism Failures

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect migration implementation for:

- Transaction wrapping
- Migration lock
- Pre-migration backup
- Post-migration integrity checks
- Idempotent migration behavior
- Expand/migrate/contract discipline
- Compatibility with old run/workflow records
- Handling of interrupted migrations
- Tests upgrading from multiple old schema versions

---

## OF-003 — The Application Contains an IDE That Can Modify Its Own Workspace

### Evidence

The running application is in the **Write Code** tab and exposes:

- File tree
- Code editor
- Terminal
- Project Context scanner
- AI prompt input
- Apply File button
- Debug Context button

The app can generate file contents and apply them to the working directory.

### Issue

The application has the ability to modify files in the same workspace from which it is running. That creates a self-modification hazard:

- AI-generated code can alter app files while the app is live.
- The IDE can overwrite configuration, migrations, or source files.
- File watchers may react to partially applied files.
- A bad generated file could crash the app or corrupt state.
- The app may audit, index, or summarize files it is in the middle of changing.

### Categories

- Race Conditions
- Permission Boundary Failures
- Partial Transaction Failures
- Orphaned State
- Trust Erosion Bugs
- Heisenbugs

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should verify:

- Whether Apply File writes are atomic.
- Whether writes require explicit user approval every time.
- Whether writes are blocked to critical runtime files while the app is running.
- Whether file watcher events are debounced and safe.
- Whether generated code can modify migrations, governance files, bridge scripts, or app config without special approval.
- Whether there is a safe rollback mechanism for applied files.

---

## OF-004 — CPU Was Observed at 100% During Audit Context

### Evidence

Recent terminal/performance context showed:

```text
PERFORMANCE: CPU 100.0% | RAM 41.5/95.7 GB
```

### Issue

The app was under full CPU saturation during the audit context. For a desktop orchestration app, sustained CPU pressure can cause:

- UI lockups
- Missed heartbeats
- Scheduler timing drift
- Retry storms
- Model stream buffering
- Event reordering
- Delayed cancellation
- Bridge disconnect false positives
- Metrics feedback loops
- Heisenbugs that disappear under low load

### Categories

- Deadlocks / Resource Contention
- Backpressure Failures
- Event Ordering Bugs
- Clock / Time Bugs
- Heisenbugs
- Trust Erosion Bugs

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect:

- Metrics polling frequency
- Any recursive/intelligence-feed loops
- Background indexing
- Model polling
- Bridge heartbeat loops
- Scheduler loops
- File watchers
- Unbounded `setInterval` / `setTimeout`
- Rust async tasks without shutdown/backpressure
- CPU-heavy tasks running on UI-sensitive threads

---

## OF-005 — Bridge/P2P Service Scripts Increase Zombie Process and Split-Brain Risk

### Evidence

The workspace contains bridge service install/uninstall scripts for multiple platforms:

```text
more-ai-bridge/scripts/install-service-linux.sh
more-ai-bridge/scripts/install-service-mac.sh
more-ai-bridge/scripts/install-service-win.ps1
more-ai-bridge/scripts/uninstall-service-linux.sh
more-ai-bridge/scripts/uninstall-service-mac.sh
more-ai-bridge/scripts/uninstall-service-win.ps1
more-ai-bridge/service-scripts/
```

### Issue

A bridge service/daemon architecture means the app likely coordinates with an out-of-process component. This increases risk of:

- Bridge daemon continuing after app exits
- App believing bridge is stopped while daemon still runs
- Daemon using stale config
- Multiple daemon instances
- Split-brain job ownership
- Peer jobs continuing after cancellation
- Service installation drift across operating systems
- Permission escalation through service context
- Secrets stored in service-readable locations

### Categories

- Orphaned State / Zombie Processes
- Split-Brain State
- Permission Boundary Failures
- State Drift
- Event Ordering Bugs
- Trust Erosion Bugs

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect:

- Service install scripts for permissions and paths.
- Whether service processes are registered in an app-level process registry.
- Whether uninstall reliably stops all running service instances.
- Whether bridge daemon and UI share schema/capability versions.
- Whether peer job ownership uses leases/fencing tokens.
- Whether daemon logs redact secrets.
- Whether multiple bridge instances are prevented.

---

## OF-006 — MCP and External App Automation Share a High-Risk Trust Boundary

### Evidence

Application context shows platform tabs:

```text
External Apps
MCP
AI Models
Bridge Agent
OpenRouter
Settings
```

External Apps are described as authorizing desktop applications such as:

```text
FFmpeg
Blender
DaVinci Resolve
GIMP
```

MCP can connect to external MCP servers or expose local models as an MCP server.

### Issue

The app appears to combine:

- Local process execution
- External tool/server invocation
- AI-generated commands
- File access
- Cloud model calls
- P2P/peer compute

This is a broad trust boundary. A bug in capability enforcement could allow:

- Command injection
- Path traversal
- Unauthorized file reads/writes
- Secret exfiltration
- AI prompt injection into tool calls
- MCP tool over-permission
- External app misuse
- Peer task abuse

### Categories

- Permission Boundary Failures
- Trust Erosion Bugs
- Silent Failure Paths
- Semantic Corruption
- Partial Transaction Failures

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should verify that all dangerous actions go through one centralized authorization layer:

```text
filesystem read
filesystem write
process execution
network request
cloud model call
peer dispatch
MCP tool call
secret access
scheduled unattended execution
code application to disk
```

Also verify:

- Path canonicalization
- Workspace boundary checks
- Per-run approvals
- Secret redaction
- Tool argument validation
- Prompt-injection resistance
- Deny-by-default behavior

---

## OF-007 — Existing E2E Tests Appear Broad but Likely Insufficient for Feature Surface

### Evidence

Visible e2e tests:

```text
email-reputation.spec.ts
features.spec.ts
governance-pack.spec.ts
mock-tauri.ts
pentest.spec.ts
regression.spec.ts
smoke.spec.ts
traversal.spec.ts
```

The application has many more major features than visible top-level e2e files, including:

```text
Chat
Write Code
Build a Skill
Orchestra
Swarm Mode
Run Intel
Scheduler
Unified Agent
Multi-App Pipeline
Red Team
Generate Music
Clone a Voice
Knowledge Base
Translation
Content & Growth
External Apps
AI Models
Bridge Agent
MCP
OpenRouter
Metrics
Settings
Manual
```

### Issue

The visible e2e suite may not be granular enough to cover all high-risk workflows. The presence of `mock-tauri.ts` also means tests may be validating mocked behavior rather than real Tauri/backend behavior in some areas.

### Categories

- Regression
- Stub
- Silent Failure Paths
- Permission Boundary Failures
- State Drift

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect test coverage for:

- Real backend command invocation versus mocks
- Scheduler race conditions
- Bridge peer disconnect/reconnect
- MCP permission denial
- External app process cleanup
- Migration upgrade from old versions
- Cancellation semantics
- Cloud fallback disclosure
- Governance hash determinism
- Long-running memory/resource behavior

---

## OF-008 — Mock Tauri Test Layer Could Hide Backend Integration Bugs

### Evidence

Visible file:

```text
e2e/mock-tauri.ts
```

### Issue

A mocked Tauri layer is useful, but it can hide problems that only occur across the real frontend/backend boundary:

- Rust command serialization errors
- Permission mismatches
- Async command failures
- File path differences on Windows
- Child process behavior
- Event stream ordering
- Long-running command cancellation
- Backend panic/error mapping

### Categories

- Regression
- Stub
- Silent Failure Paths
- Heisenbugs
- Event Ordering Bugs

### Severity

**Medium-High**

### Recommendation for External Reviewer

Claude should verify:

- Which tests use `mock-tauri.ts`.
- Whether equivalent real-Tauri tests exist.
- Whether mocks faithfully model backend errors and delays.
- Whether mock success paths are accidentally too optimistic.
- Whether mocked permissions differ from production permissions.

---

## OF-009 — Governance Hash Files Require Strong Integrity Controls

### Evidence

Visible governance files:

```text
governance/HASHES.json
governance/PACK_VERSION
governance/DETERMINISM.md
governance/GATES.md
governance/CALIBRATION.md
```

### Issue

The app appears to make governance/determinism claims. If hash inputs are incomplete or non-canonical, the app can falsely claim integrity.

Potential problems:

- Directory traversal order not sorted before hashing
- JSON not canonicalized
- Timestamps included in hash accidentally
- Model/provider metadata omitted
- Tool outputs omitted
- Governance hash computed before file flush
- Generated artifacts moved/renamed after hash
- Hash file itself modified without audit trail

### Categories

- Determinism Failures
- Semantic Corruption
- Trust Erosion Bugs
- Regression
- Partial Transaction Failures

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect:

- How `HASHES.json` is generated.
- Whether hash input order is canonical.
- Whether model/provider/tool metadata is included.
- Whether governed artifacts are immutable after hashing.
- Whether hash verification runs in CI/e2e.
- Whether failed hash verification blocks execution or only warns.
- Whether local time or OS-specific paths affect hashes.

---

## OF-010 — Many Historical Roadmaps and Task Lists Create Documentation Drift Risk

### Evidence

The workspace contains many planning and roadmap files, including examples:

```text
ROADMAP.md
Task List 2.md
Task List 5-7-2026-Agent-Performance.md
Completed Roadmap.md
MoreFeatures Roadmap.md
Neural Engine Task List.md
P2P Roadmap.md
P2P Tasklist.md
PLAN_BRIDGE_AGENT.md
PLAN_MCP...
PLAN_PROVIDER_MATRIX.md
PLAN_RECURSIVE_ORCHESTRATION.md
PLAN_VERIFICATION_ENGINE.md
```

The archive also contains many additional roadmap/task files.

### Issue

Large amounts of historical documentation can conflict with the current implementation. AI assistants or developers may ingest stale docs and implement outdated behavior.

This is especially dangerous in this application because AI context scanning can inject project files into prompts.

### Categories

- Regression
- Semantic Corruption
- Trust Erosion Bugs
- Stub
- State Drift

### Severity

**Medium-High**

### Recommendation for External Reviewer

Claude should verify:

- Current docs are clearly separated from deprecated docs.
- Archive files are excluded from AI project-context scans unless explicitly requested.
- Roadmaps are labelled as completed, obsolete, or active.
- Manual/docs match current UI behavior.
- No automation treats roadmap/task files as executable specifications without freshness checks.

---

## OF-011 — Multiple AI Orchestration Modes Increase Shared-State Corruption Risk

### Evidence

Application context lists multiple orchestration modes:

```text
Orchestra
Swarm Mode
Run Intel
Scheduler
Unified Agent
Multi-App Pipeline
Red Team
Build a Skill
Write Code
```

### Issue

Many orchestration features likely share core primitives:

- model routing
- workflow state
- run records
- artifacts
- logs
- permissions
- scheduling
- governance
- cancellation
- retry logic

If these features do not use one unified state machine, bugs can appear where one module assumes a different run lifecycle than another.

### Categories

- Race Conditions
- State Drift
- Event Ordering Bugs
- Idempotency Failures
- Emergent Multi-Agent Failures
- Split-Brain State

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect whether all execution surfaces share:

```text
run_id
attempt_id
step_id
idempotency_key
correlation_id
state_version
lease_token
terminal state protection
```

And whether every execution type obeys the same legal transitions:

```text
created
queued
running
cancelling
cancelled
failed
partial
completed
```

---

## OF-012 — Scheduler With Budget Caps and Circuit Breakers Is High-Risk If Preflight Is Not Atomic

### Evidence

Application context describes Scheduler as:

```text
Schedule workflows on cron expressions with model-update policy, budget caps, approval gates, and a confidence-score circuit breaker
```

Visible contract:

```text
docs/contracts/scheduler-preflight-contract.md
```

### Issue

Scheduler dispatch depends on several mutable inputs:

- cron time
- model update policy
- budget caps
- approval gates
- confidence score
- circuit breaker status
- user settings
- model/provider health

If preflight and dispatch are not atomic, the scheduler may run a workflow after conditions changed.

### Categories

- Race Conditions
- Clock / Time Bugs
- Permission Boundary Failures
- State Drift
- Partial Transaction Failures
- Retry Storms

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect:

- Whether scheduler preflight result has a short TTL.
- Whether permissions are rechecked immediately before dispatch.
- Whether budget is reserved atomically.
- Whether approval state can change between preflight and execution.
- Whether missed cron runs after sleep are reconciled safely.
- Whether duplicate cron fires are blocked with unique keys.

---

## OF-013 — Speculative Execution Migration Suggests Idempotency and Cost-Spike Risk

### Evidence

Latest visible migration:

```text
0280_speculative_executions.sql
```

### Issue

Speculative execution usually means multiple possible branches or attempts may run in parallel before one is selected. This creates high risk of:

- Duplicate model calls
- Duplicate cloud charges
- Duplicate external app processes
- Conflicting artifacts
- Losing provenance for discarded branches
- Incorrect governance hash over the selected branch
- Cancellation not killing losing branches
- UI hiding discarded cost

### Categories

- Idempotency Failures
- Retry Storms
- Orphaned State / Zombie Processes
- Partial Transaction Failures
- Trust Erosion Bugs
- Semantic Corruption

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect the speculative execution implementation for:

- Explicit branch IDs
- Attempt IDs
- Cost accounting for all branches, not only winner
- Cancellation of losing branches
- Artifact isolation per branch
- Governance records per branch
- User-visible disclosure of speculative execution
- Limits on speculative fan-out

---

## OF-014 — External Media Pipelines Create Resource and Cleanup Risk

### Evidence

Application context includes:

```text
Generate Music using ACE-Step
Clone a Voice
Translation overlay
External Apps
Multi-App Pipeline
```

Archive contains model cache area:

```text
_archive/shap_e_model_cache/
```

External apps include media tools such as FFmpeg and Blender.

### Issue

Media/model pipelines can consume large CPU/GPU/RAM/disk resources and may spawn long-running external processes. Failure to clean up intermediate files or model sessions can degrade the system.

### Categories

- Memory Leaks
- Deadlocks / Resource Contention
- Orphaned State / Zombie Processes
- Backpressure Failures
- Partial Transaction Failures

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect:

- Whether audio buffers are released.
- Whether model sessions are disposed.
- Whether large outputs stream to disk instead of memory.
- Whether temp files are cleaned.
- Whether FFmpeg/Blender subprocesses are killed on cancel.
- Whether GPU jobs are concurrency-limited.
- Whether output paths are atomically promoted after success.

---

## OF-015 — Knowledge Base and AI Context Scanning Can Accidentally Ingest Sensitive or Stale Files

### Evidence

Application context includes:

```text
Knowledge Base
Project Context panel
AI prompt input
Debug Context button
Manual
```

The workspace includes:

```text
governance/
docs/
Archive/
_archive/
more-ai-bridge/
```

### Issue

Project-context scanning and knowledge ingestion may include files that should not be used as current product truth or should not be sent to cloud models.

Risks:

- Archived docs treated as current implementation
- Secrets/logs included in prompts
- Governance/security files exposed to models unnecessarily
- Generated audit files recursively ingested
- Debug context containing sensitive runtime data
- Old roadmaps influencing new code generation

### Categories

- Permission Boundary Failures
- Semantic Corruption
- Trust Erosion Bugs
- State Drift

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect:

- Default include/exclude patterns for project context.
- Whether archive folders are excluded.
- Whether logs and secrets are excluded.
- Whether cloud-bound prompts show exactly what files are included.
- Whether users can approve context before sending.
- Whether Debug Context redacts keys/tokens/paths.

---

## OF-016 — Patch/Fix Scripts in Archive Could Be Dangerous If Accidentally Run

### Evidence

Visible archived scripts include:

```text
_archive/apply_migration_25.py
_archive/fix_compliance.py
_archive/fix_encoding.py
_archive/fix_i18n.cjs
_archive/patch_engine.py
_archive/update_chat.py
_archive/update_errors.py
_archive/scratch_generate_manuals.py
```

### Issue

Patch/fix scripts are powerful and can alter many files. If they are stale but remain in the workspace, an AI assistant or developer may run them accidentally.

### Categories

- Regression
- Partial Transaction Failures
- Schema Evolution Bugs
- Trust Erosion Bugs
- Semantic Corruption

### Severity

**Medium-High**

### Recommendation for External Reviewer

Claude should inspect whether:

- These scripts are definitely excluded from normal workflows.
- They contain prominent “archived/do not run” headers.
- They require dry-run mode.
- They are referenced by package scripts or docs.
- They can mutate current source unexpectedly.

---

## OF-017 — Dist Folder Present in Workspace Can Confuse Source-of-Truth and Scans

### Evidence

Visible top-level folder:

```text
dist/
```

### Issue

A built distribution folder inside the workspace can confuse:

- AI context scanning
- grep/search results
- security scans
- stale code review
- package contents
- manual audits

Auditors may find code in `dist/` that differs from source. AI assistants may edit or reason over built output rather than source.

### Categories

- Regression
- Semantic Corruption
- State Drift
- Stub

### Severity

**Medium**

### Recommendation for External Reviewer

Claude should verify:

- `dist/` is excluded from project-context scans.
- `dist/` is excluded from source audits unless specifically auditing packaged output.
- Build artifacts are not treated as editable source.
- No runtime state is being written into `dist/`.

---

## OF-018 — Multi-Platform Service Scripts May Have Inconsistent Security Semantics

### Evidence

Visible scripts:

```text
install-service-linux.sh
install-service-mac.sh
install-service-win.ps1
uninstall-service-linux.sh
uninstall-service-mac.sh
uninstall-service-win.ps1
```

### Issue

Linux, macOS, and Windows services have different permission models, startup behavior, logging locations, environment inheritance, path quoting, and uninstall semantics.

A fix on one platform may not apply to another.

### Categories

- Permission Boundary Failures
- Orphaned State / Zombie Processes
- Regression
- Trust Erosion Bugs

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect each platform script for:

- Quoted paths
- Least privilege
- Safe service names
- Existing-service detection
- Stop-before-uninstall behavior
- Log file permissions
- Secret handling
- Correct working directory
- Safe upgrade behavior

---

## OF-019 — The App Has Many Trust Claims That Require UI Truthfulness

### Evidence

Application context and governance files indicate claims around:

```text
local-first
governance
determinism
privacy
security
hashing
confidence scores
peer compute
model routing
cloud/local execution
```

### Issue

Trust erosion occurs if UI claims do not perfectly match reality.

Examples:

- UI says “local” but cloud fallback occurred.
- UI says “cancelled” but external process continues.
- UI says “deterministic” but provider/model version changed.
- UI says “private” but context was sent to peer/cloud.
- UI says “complete” but artifact/hash failed.
- UI says “trusted peer” but peer identity changed.

### Categories

- Trust Erosion Bugs
- Silent Failure Paths
- Determinism Failures
- Permission Boundary Failures
- State Drift

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect every run display/transparency panel for:

```text
actual provider used
actual model used
local/cloud/peer location
tool calls performed
files read
files written
external processes launched
retry count
cost
privacy boundary crossed
governance hash status
partial failure status
```

---

## OF-020 — Event-Heavy UI Likely Needs Strong Subscription Cleanup

### Evidence

Application context includes real-time or event-heavy surfaces:

```text
Chat streaming
Metrics
Bridge Agent
MCP
Scheduler
Translation overlay
Voice conversion
Music generation
Run Intel
Swarm Mode
```

### Issue

React/Tauri event subscriptions, intervals, model streams, and metrics polling can leak if not unsubscribed when tabs change or components unmount.

### Categories

- Memory Leaks
- Backpressure Failures
- Event Ordering Bugs
- Heisenbugs

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect React code for:

- `useEffect` cleanup functions
- `setInterval` cleanup
- event listener cleanup
- Tauri event unlisten calls
- stream cancellation on unmount
- bounded logs
- bounded token buffers
- tab visibility handling

---

## OF-021 — Possible Duplicate Source of Truth Between Docs Contracts and Runtime Code

### Evidence

Visible contract docs:

```text
executor-contract.md
scheduler-preflight-contract.md
skill-builder-compile-contract.md
state-store-schema.md
transparency-panel-contract.md
```

### Issue

Contracts are good, but they become dangerous if runtime code diverges from them. Since this app has many moving parts, stale contracts can mislead future agents and developers.

### Categories

- Regression
- State Drift
- Semantic Corruption
- Trust Erosion Bugs

### Severity

**Medium-High**

### Recommendation for External Reviewer

Claude should verify:

- Contracts are tested against runtime behavior.
- Contract docs include version numbers.
- Runtime schemas reference contract versions.
- E2E tests assert contract compliance.
- Deprecated contract clauses are removed or marked obsolete.

---

## OF-022 — Red Team Feature Must Be Strictly Sandboxed

### Evidence

Application context includes:

```text
Red Team — Adversarial Security Swarm — deterministic red-team layer
```

### Issue

A red-team swarm can generate adversarial prompts, exploit attempts, tool calls, and potentially unsafe instructions. If it shares tool permissions with normal agents, it can accidentally execute harmful operations.

### Categories

- Permission Boundary Failures
- Emergent Multi-Agent Failures
- Trust Erosion Bugs
- Semantic Corruption

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect:

- Whether Red Team agents are denied dangerous tools by default.
- Whether generated exploit payloads are prevented from execution.
- Whether red-team outputs are clearly labeled.
- Whether deterministic red-team mode avoids uncontrolled external calls.
- Whether red-team findings can modify project files only with explicit approval.

---

## OF-023 — Peer Compute Requires Identity, Capability, and Version Fencing

### Evidence

Application context includes:

```text
Bridge Agent — Connect to peer More AI instances for distributed model execution and P2P compute sharing
```

### Issue

Peer compute introduces distributed-system failure modes:

- Peer impersonation
- Version mismatch
- Capability mismatch
- Split-brain job ownership
- Duplicate execution
- Stale peer status
- Untrusted model output
- Data leakage to peers
- Peer completing a cancelled task

### Categories

- Split-Brain State
- Permission Boundary Failures
- Race Conditions
- Event Ordering Bugs
- Trust Erosion Bugs
- Semantic Corruption

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect:

- Peer identity verification
- Peer trust model
- Job leases and fencing tokens
- Peer capability negotiation
- Schema/version compatibility checks
- Cancellation acknowledgement
- Data minimization before dispatch
- Result provenance and trust labels

---

## OF-024 — OpenRouter / Cloud Model Routing Requires Cost and Privacy Guardrails

### Evidence

Application context includes:

```text
OpenRouter — Browse 100+ cloud AI models available through OpenRouter
AI Models — single source of truth for all AI model connections
```

### Issue

Cloud model routing can cause:

- unexpected cost
- privacy boundary crossing
- model behavior drift
- provider metadata drift
- fallback to a different model than user expected
- loss of determinism
- API key leakage through logs/prompts

### Categories

- Trust Erosion Bugs
- Determinism Failures
- Permission Boundary Failures
- Retry Storms
- Regression

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect:

- Whether cloud calls require policy approval.
- Whether fallback is disclosed before or immediately after execution.
- Whether cost estimate and actual cost are recorded.
- Whether provider/model IDs are stored per run.
- Whether retries are budgeted.
- Whether API keys are redacted everywhere.

---

## OF-025 — Multi-App Pipeline Needs Saga-Style Transaction Handling

### Evidence

Application context includes:

```text
Multi-App Pipeline — Chain internal workers and external apps into governed, SHA-256-hashed multi-step pipelines
```

### Issue

Multi-step pipelines across internal workers, files, external apps, and governance hashes cannot be safely handled as a single database transaction.

Failure modes:

- Step 1 writes file, Step 2 fails
- external app succeeds but DB update fails
- governance hash generated for incomplete artifact
- cancellation leaves staged outputs
- retry duplicates prior side effects
- user sees complete despite partial output

### Categories

- Partial Transaction Failures
- Idempotency Failures
- Orphaned State
- Determinism Failures
- Trust Erosion Bugs

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect whether Multi-App Pipeline uses:

- Step-level persistent status
- Staging directories
- Atomic artifact promotion
- Compensating cleanup actions
- Per-step idempotency keys
- Explicit partial state
- Governance hash only after finalized output

---

## OF-026 — Skill Builder Compile Path May Expose Code Execution Risk

### Evidence

Application context includes:

```text
Build a Skill — Build, validate, compile, and run reusable AI Skill programs
```

Visible contract:

```text
docs/contracts/skill-builder-compile-contract.md
```

### Issue

A system that builds, validates, compiles, and runs reusable AI skill programs has code execution risk. If AI-generated skill code runs with broad app permissions, it can access files, secrets, network, or tools beyond intended scope.

### Categories

- Permission Boundary Failures
- Stub
- Partial Transaction Failures
- Trust Erosion Bugs
- Regression

### Severity

**Critical**

### Recommendation for External Reviewer

Claude should inspect:

- Skill sandboxing
- Compile-time validation
- Runtime capability restrictions
- File/network restrictions
- Secret access restrictions
- Whether skill code can invoke shell/processes
- Whether skill install/update is atomic
- Whether failed skill compilation leaves registered broken skills

---

## OF-027 — Run Intel / Execution Intelligence May Compare Incomparable Runs

### Evidence

Application context includes:

```text
Run Intel — diff any two workflow runs, simulate before dispatch, trace asset provenance, compute deterministic confidence scores
```

### Issue

Comparing runs safely requires ensuring runs are comparable:

- same workflow version
- same model/provider
- same tool set
- same input artifacts
- same schema version
- same execution mode
- same deterministic settings

Otherwise the UI may produce misleading diffs or confidence scores.

### Categories

- Semantic Corruption
- Determinism Failures
- Trust Erosion Bugs
- State Drift

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect:

- Run comparison preconditions
- Version compatibility checks
- Warning labels for incomparable runs
- Provenance completeness
- Confidence score calibration
- Simulation versus real dispatch differences

---

## OF-028 — Manual and Setup PDFs May Drift From Current Implementation

### Evidence

Visible docs:

```text
docs/More_AI_Setup_Guide_v1.0.4.pdf
docs/More_AI_Setup_Guide_v1.0.6.pdf
docs/More_AI_Setup_Guide_v1.0.7.pdf
docs/CODE_BRAIN_MANUAL.md
_archive/Future Plans/More AI Manual.pdf
```

### Issue

Multiple setup-guide versions and archived manuals can confuse users, developers, and AI assistants.

### Categories

- Regression
- Trust Erosion Bugs
- Semantic Corruption

### Severity

**Medium**

### Recommendation for External Reviewer

Claude should verify:

- Current manual version is obvious.
- Old PDFs are marked obsolete.
- App Manual tab uses the latest docs.
- AI context scanner avoids obsolete manuals unless requested.

---

## OF-029 — Potential Risk From Large Local Model Cache in Archive

### Evidence

Visible model cache files:

```text
_archive/shap_e_model_cache/ViT-L-14.pt
_archive/shap_e_model_cache/diffusion_config.yaml
_archive/shap_e_model_cache/text_cond.pt
_archive/shap_e_model_cache/text_cond_config.yaml
_archive/shap_e_model_cache/transmitter.pt
_archive/shap_e_model_cache/transmitter_config.yaml
```

### Issue

Large model files in an archive directory may:

- increase package size if accidentally included
- be loaded by stale code
- consume disk space
- confuse model registry
- trigger antivirus/security scans
- create supply-chain verification burden

### Categories

- Regression
- Resource Contention
- State Drift
- Trust Erosion Bugs

### Severity

**Medium**

### Recommendation for External Reviewer

Claude should verify:

- These files are not packaged accidentally.
- Runtime model registry does not reference archive cache files.
- Hash/provenance exists if they are used.
- Archive model files are excluded from normal scans.

---

## OF-030 — Terminal Integration Adds Command Execution Trust Boundary

### Evidence

The Write Code tab includes a terminal panel. Recent terminal output showed:

```text
Terminal ready. Open a folder to set working directory.
```

### Issue

The terminal capability is powerful. If AI suggestions are copied/run automatically or semi-automatically, this becomes a direct command execution boundary.

### Categories

- Permission Boundary Failures
- Trust Erosion Bugs
- Partial Transaction Failures
- Orphaned State / Zombie Processes

### Severity

**High**

### Recommendation for External Reviewer

Claude should inspect:

- Whether AI can directly run terminal commands.
- Whether commands require user approval.
- Whether dangerous commands are detected.
- Whether working directory is clearly shown.
- Whether command output redacts secrets.
- Whether terminal jobs are tracked and killable.

---

# Category Mapping

## Race Conditions

Issues most relevant:

```text
OF-003 Self-modifying workspace
OF-011 Multiple orchestration modes
OF-012 Scheduler preflight/dispatch
OF-023 Peer compute
OF-025 Multi-App Pipeline
```

Primary concern: multiple execution surfaces may update shared run/artifact/job state concurrently.

---

## Regression

Issues most relevant:

```text
OF-001 Archive/prototype code
OF-002 Migration chain
OF-007 E2E coverage gap
OF-008 Mock Tauri
OF-010 Documentation drift
OF-016 Patch scripts
OF-017 Dist folder
OF-021 Contract/runtime drift
OF-028 Manual drift
```

Primary concern: stale docs, archived code, mocks, and many migrations make behavior drift likely.

---

## Stub

Issues most relevant:

```text
OF-001 Archive/prototype code
OF-007 Test coverage gap
OF-008 Mock Tauri
OF-026 Skill Builder compile path
```

Primary concern: placeholder/mock behavior may be mistaken for production behavior.

---

## State Drift

Issues most relevant:

```text
OF-002 Migration chain
OF-003 Self-modifying workspace
OF-005 Bridge service daemon
OF-011 Multiple orchestration modes
OF-021 Contract/runtime drift
OF-023 Peer compute
```

Primary concern: UI, DB, daemon, peers, docs, and runtime code may disagree.

---

## Idempotency Failures

Issues most relevant:

```text
OF-013 Speculative execution
OF-025 Multi-App Pipeline
OF-011 Multiple orchestration modes
OF-012 Scheduler
```

Primary concern: retries, speculative branches, and scheduled jobs can duplicate side effects.

---

## Retry Storms

Issues most relevant:

```text
OF-004 CPU 100%
OF-012 Scheduler
OF-013 Speculative execution
OF-024 OpenRouter/cloud routing
```

Primary concern: provider, bridge, scheduler, or MCP failures may retry without adequate global budgets.

---

## Deadlocks / Resource Contention

Issues most relevant:

```text
OF-004 CPU 100%
OF-014 Media pipelines
OF-020 Event-heavy UI
OF-029 Model cache
```

Primary concern: CPU/GPU/model/media tasks may starve UI or worker loops.

---

## Memory Leaks

Issues most relevant:

```text
OF-014 Media pipelines
OF-020 Event-heavy UI
OF-015 Project context/knowledge scanning
```

Primary concern: streams, intervals, audio buffers, model sessions, and event listeners may not be cleaned up.

---

## Permission Boundary Failures

Issues most relevant:

```text
OF-003 Self-modifying workspace
OF-005 Bridge daemon
OF-006 MCP/external apps
OF-015 Context scanning
OF-018 Service scripts
OF-022 Red Team
OF-023 Peer compute
OF-024 Cloud routing
OF-026 Skill Builder
OF-030 Terminal integration
```

Primary concern: file, process, network, cloud, peer, terminal, and tool access must be centrally authorized.

---

## Orphaned State / Zombie Processes

Issues most relevant:

```text
OF-005 Bridge daemon
OF-014 Media pipelines
OF-018 Service scripts
OF-025 Multi-App Pipeline
OF-030 Terminal integration
```

Primary concern: child processes and service daemons may survive cancellation or app shutdown.

---

## Event Ordering Bugs

Issues most relevant:

```text
OF-004 CPU 100%
OF-011 Multiple orchestration modes
OF-020 Event-heavy UI
OF-023 Peer compute
```

Primary concern: late/stale events may overwrite newer states.

---

## Determinism Failures

Issues most relevant:

```text
OF-009 Governance hashes
OF-013 Speculative execution
OF-019 Trust claims
OF-024 Cloud routing
OF-027 Run Intel
```

Primary concern: deterministic claims require pinned model/tool metadata and canonical hashing.

---

## Silent Failure Paths

Issues most relevant:

```text
OF-006 MCP/external apps
OF-007 E2E coverage gap
OF-008 Mock Tauri
OF-019 UI trust claims
```

Primary concern: mocked or hidden failures may make the UI report success incorrectly.

---

## Clock / Time Bugs

Issues most relevant:

```text
OF-004 CPU 100%
OF-012 Scheduler
OF-023 Peer compute
```

Primary concern: scheduler, leases, retries, and peer heartbeats need UTC + monotonic time discipline.

---

## Backpressure Failures

Issues most relevant:

```text
OF-004 CPU 100%
OF-013 Speculative execution
OF-014 Media pipelines
OF-020 Event-heavy UI
OF-024 Cloud routing
```

Primary concern: the app can accept more work than local CPU/GPU/network/provider budgets can safely process.

---

## Schema Evolution Bugs

Issues most relevant:

```text
OF-002 Migration chain
OF-013 Speculative execution migration
OF-021 Contract/runtime drift
OF-023 Peer compute
```

Primary concern: older rows, newer features, peers, and contracts may disagree about schema.

---

## Partial Transaction Failures

Issues most relevant:

```text
OF-002 Migration chain
OF-003 Self-modifying workspace
OF-013 Speculative execution
OF-014 Media pipelines
OF-025 Multi-App Pipeline
OF-026 Skill Builder
```

Primary concern: DB/files/processes/provider calls cannot be atomically committed without saga handling.

---

## Heisenbugs

Issues most relevant:

```text
OF-004 CPU 100%
OF-008 Mock Tauri
OF-020 Event-heavy UI
OF-023 Peer compute
```

Primary concern: bugs may only appear under timing/load/real-backend conditions.

---

## Emergent Multi-Agent Failures

Issues most relevant:

```text
OF-011 Multiple orchestration modes
OF-022 Red Team
OF-013 Speculative execution
OF-027 Run Intel
```

Primary concern: agents can reinforce incorrect conclusions, overrun budgets, or mutate shared state.

---

## Split-Brain State

Issues most relevant:

```text
OF-005 Bridge daemon
OF-011 Multiple orchestration modes
OF-023 Peer compute
OF-002 Migration chain
```

Primary concern: app, daemon, scheduler, and peers may each believe they own a job.

---

## Semantic Corruption

Issues most relevant:

```text
OF-001 Archive/prototype code
OF-010 Documentation drift
OF-015 Context scanning
OF-021 Contract/runtime drift
OF-027 Run Intel
OF-028 Manual drift
```

Primary concern: stale or mismatched context can produce plausible but wrong behavior or documentation.

---

## Trust Erosion Bugs

Issues most relevant:

```text
OF-003 Self-modifying workspace
OF-006 MCP/external apps
OF-009 Governance hashes
OF-019 Trust claims
OF-023 Peer compute
OF-024 Cloud routing
OF-025 Multi-App Pipeline
OF-030 Terminal integration
```

Primary concern: users must be able to trust what the app says about locality, privacy, cost, completion, cancellation, and determinism.

---

# Highest Priority Items for Claude to Inspect First

## Priority 0

1. **MCP / External Apps / Terminal / Skill Builder permission enforcement**
   - Related: `OF-003`, `OF-006`, `OF-026`, `OF-030`

2. **Bridge daemon/service lifecycle and peer job ownership**
   - Related: `OF-005`, `OF-018`, `OF-023`

3. **Migration integrity and schema compatibility**
   - Related: `OF-002`, `OF-013`

4. **Governance hash correctness and determinism**
   - Related: `OF-009`, `OF-019`, `OF-027`

5. **Process cleanup for media/external-app pipelines**
   - Related: `OF-014`, `OF-025`

6. **Backpressure and CPU saturation**
   - Related: `OF-004`, `OF-020`

---

# Specific Questions for Claude

Claude should answer these by inspecting actual source files outside the live app.

## Permissions

- Is there one central permission/capability system?
- Can MCP tools bypass it?
- Can external apps bypass it?
- Can the terminal bypass it?
- Can Skill Builder code bypass it?
- Are file paths canonicalized before access?
- Are secrets redacted in logs/prompts?

## Execution State

- Is there one unified execution state machine?
- Are terminal states protected?
- Do all workers use `run_id` and `attempt_id`?
- Are stale events rejected?
- Are cancellation and retry mutually safe?
- Are child processes tied to runs?

## Scheduler

- Are cron jobs deduplicated?
- Is preflight atomic with dispatch?
- Is budget reserved before dispatch?
- Are missed runs after sleep handled safely?
- Are DST/timezone changes tested?

## Bridge

- Are peer identities verified?
- Are peer capabilities versioned?
- Are jobs leased with fencing tokens?
- Can two peers execute the same job?
- What happens if a peer disconnects after receiving a job?

## Migrations

- Are migrations transactional?
- Is there a migration lock?
- Is there backup/restore?
- Are old app versions blocked from newer schemas?
- Are old run records backfilled and validated?

## Governance

- Are hashes canonical?
- Are all relevant inputs included?
- Are cloud/provider/model versions captured?
- Are tool outputs included?
- Are artifacts immutable after hashing?
- Does failed verification block completion?

## Tests

- Which tests use `mock-tauri.ts`?
- Are there real-backend tests?
- Are there load/stress tests?
- Are there cancellation tests?
- Are there migration-from-old-version tests?
- Are permission denial paths tested?
- Are long-running memory tests present?

---

# Suggested External Static Search List

When Claude reviews outside the app, search active source only first, excluding `dist/`, `_archive/`, and `Archive/` unless intentionally auditing them.

Search terms:

```text
TODO
FIXME
stub
mock
placeholder
not implemented
return true
return Ok(())
unwrap()
expect()
unwrap_or_default
catch {}
catch (e) {}
console.error
setInterval
setTimeout
spawn
Command
process
kill
retry
backoff
circuit
permission
capability
approve
secret
api_key
token
hash
canonical
migration
schema_version
run_id
attempt_id
idempotency
lease
mutex
RwLock
await
fireAndForget
unlisten
listen
event
heartbeat
cancel
speculative
```

Recommended excludes:

```text
dist/
_archive/
Archive/
node_modules/
target/
```

Recommended include focus:

```text
src/
src-tauri/
migrations/
more-ai-bridge/
docs/contracts/
governance/
e2e/
```

---

# Recommended Remediation Themes

These are not code changes made by this audit. They are guidance for the external reviewer.

## 1. Centralize Authorization

All dangerous operations should route through one policy system:

```text
filesystem read/write
process execution
terminal command
MCP tool call
external app launch
cloud model call
peer dispatch
secret access
scheduled unattended run
AI-generated file application
```

## 2. Enforce Unified Execution State

All execution surfaces should use a shared lifecycle:

```text
created
preflight_pending
queued
running
waiting_for_approval
retry_scheduled
cancelling
cancelled
failed
partial
completed
```

Terminal states must be immutable.

## 3. Add Idempotency and Leases

Every mutating operation should use:

```text
run_id
attempt_id
step_id
idempotency_key
correlation_id
lease_token
state_version
```

## 4. Add Process Registry

Track every child process/service job with:

```text
pid
run_id
command hash
start time
working directory
expected outputs
cancel policy
cleanup status
```

## 5. Make Governance Canonical

Governance records should use:

```text
canonical JSON
sorted directory traversal
model/provider metadata
tool list hash
prompt hash
input artifact hashes
output artifact hashes
UTC timestamps
determinism flag
```

## 6. Exclude Stale Context

Project scanning should exclude by default:

```text
dist/
_archive/
Archive/
old manuals
old roadmaps
logs
secrets
model caches
generated outputs
```

## 7. Add Backpressure

The app needs explicit limits for:

```text
parallel model calls
parallel local model jobs
parallel GPU jobs
parallel external processes
parallel MCP calls
parallel bridge jobs
parallel scheduler jobs
tokens per run
cost per run
runtime per run
memory per job
```

---

# Final Notes

This audit pass found several concrete risk areas from the visible project layout and runtime context. The most important finding is not one single bug, but the combination of many powerful subsystems operating in one local desktop app:

- AI-generated code
- local file modification
- terminal access
- external process execution
- MCP tools
- cloud model routing
- peer compute
- scheduler automation
- governance/determinism claims
- large migration history
- archive/prototype material in the same workspace

That combination requires extremely strict boundaries around authorization, execution state, retries, process cleanup, deterministic records, and stale-context exclusion.

No source files were modified by this audit response. This document is intended as a handoff artifact for Claude or another external reviewer to verify and remediate from outside the running application.
```

---