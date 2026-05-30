# GTP Code Aduit

> Complete recursive read-only code audit for `g:\More AI by Trier OS`  
> Audit date: 2026-05-30  
> Auditor: Cline / AI code audit pass  
> Note: File name intentionally follows the requested spelling: **`GTP Code Aduit.md`**.

---

## 1. Executive Summary

This repository is a large local-first AI/Tauri application containing:

- React/TypeScript frontend under `src/`
- Tauri/Rust backend under `src-tauri/src/`
- Multiple Python FastAPI sidecars at repository root, such as `bee_server.py`, `browser_server.py`, `doc_extractor_server.py`, `musicgen_server.py`, `threed_server.py`, etc.
- A separate Rust HTTPS bridge service under `more-ai-bridge/`
- Playwright end-to-end tests under `e2e/`
- Governance, setup, and security documentation under `governance/` and `docs/`
- Large generated/cache/vendor footprints, especially `.build-cache/`, `src-tauri/target-antigravity/`, and `vendor/`

The codebase shows clear evidence of ongoing hardening work: governance gates, audit-chain logging, command policy controls, sidecar token-auth patterns, path-boundary checks, Tauri capabilities, and security documentation all exist. However, several high-impact risks remain, especially around local sidecar exposure, permissive filesystem capabilities, executable agent tooling, generated/cache bloat, and inconsistent enforcement of the sidecar token-auth pattern.

### Overall Risk Rating

**Medium-High** for a local AI orchestration app with filesystem, shell, browser, network, model-download, and Python sidecar capabilities.

The application is not a simple frontend. It includes privileged local operations and agent execution flows. The security posture depends heavily on boundary checks, token propagation, Tauri permissions, command policy defaults, and safe defaults in sidecars.

---

## 2. Audit Scope and Methodology

### Scope Covered

The audit was performed recursively and read-only across the visible project tree, with focused inspection of:

- Project manifests and configuration:
  - `package.json`
  - `tsconfig.json`
  - `vite.config.ts`
  - `src-tauri/Cargo.toml`
  - `more-ai-bridge/Cargo.toml`
  - `src-tauri/tauri.conf.json`
  - `src-tauri/capabilities/default.json`
  - `.env.example`
- Frontend React/TypeScript source under `src/`
- Rust/Tauri command/backend source under `src-tauri/src/`
- Rust bridge service under `more-ai-bridge/src/`
- Python sidecar servers and scripts at root and under `scripts/`
- E2E tests under `e2e/`
- Governance/security documentation
- File inventory including generated/cache/vendor directories

### Read-Only Commands / Inspections Used

- Repository inventory via Git tracked file listing and status
- Manifest/config file reads
- Definition listing for key source roots
- Static grep/search for high-risk patterns:
  - `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `exec`
  - `localStorage`, `sessionStorage`
  - `Command::new`, `std::process::Command`, `subprocess`, `shell=True`
  - `0.0.0.0`, CORS settings, localhost services
  - `api_key`, `secret`, `password`, `token`, `private_key`
  - filesystem write/delete patterns
  - `unwrap`, `expect`, `panic`, `todo`, `unimplemented`
  - mock/stub/placeholder indicators
- Targeted file reads for concrete evidence

### Limitations

- This was a read-only audit except for creation of this requested markdown report.
- Full build/test execution was intentionally not performed because the user requested a read-only audit and builds may create artifacts.
- One attempted multiline Python scan was mangled by Windows shell quoting and did not produce a usable result. Subsequent native PowerShell and tool-based searches were used instead.
- Some tool search functions returned zero results where PowerShell searches later found many matches; findings below rely on direct file reads and successful PowerShell search output.
- Vendored/generated/cache files were inventoried but not line-by-line audited as first-party source. They should be reviewed with dependency/SBOM tooling separately.

---

## 3. Repository Inventory Observations

### File Volume

The project tree is very large. A recursive inventory excluding common build folders still reported approximately:

- `TOTAL_FILES`: 39,244
- Top contributor: `.build-cache` with approximately 37,036 files
- Large language/file categories included:
  - `.py`: 20,095
  - `.h`: 9,887
  - `.rs`: 409
  - `.tsx`: 205
  - `.ts`: 38
  - `.md`: 298
  - `.json`: 632

### Finding AUDIT-MED-001: Generated/cache content dominates repository tree

**Severity:** Medium  
**Category:** Maintainability / supply-chain / auditability  
**Evidence:** Inventory showed `.build-cache` contributes roughly 37k files. Git listing also includes `vendor/wry` and `vendor/TripoSR` style vendored/generated content.

**Why it matters:**

- Large generated/cache directories reduce audit signal-to-noise.
- Security reviews become slower and less reliable.
- Dependency vulnerability tracking becomes harder when vendored code is mixed with first-party code.
- Accidental commits of binary or generated content can bloat history.

**Recommendation:**

- Ensure `.build-cache/`, Playwright reports, test outputs, and Rust target folders are ignored and not tracked.
- Keep vendored code clearly separated and documented.
- Add a repo hygiene check that fails CI if generated/cache paths are tracked unexpectedly.
- Consider a `THIRD_PARTY.md` or SBOM process for vendored code.

---

## 4. Frontend React/TypeScript Audit

### Positive Findings

- TypeScript strict mode is enabled in `tsconfig.json`:
  - `strict: true`
  - `noUnusedLocals: true`
  - `noUnusedParameters: true`
  - `noFallthroughCasesInSwitch: true`
- The frontend uses Tauri `invoke` to centralize privileged work in Rust commands rather than directly performing privileged browser operations.
- No direct evidence of `dangerouslySetInnerHTML` was found in successful direct searches.
- React rendering generally appears to rely on JSX/text interpolation, reducing direct XSS surface.

### Finding AUDIT-MED-002: Heavy use of `localStorage` for application/session state

**Severity:** Medium  
**Category:** Privacy / persistence / state integrity  
**Evidence:** Successful search output showed many uses, including:

- `src/App.tsx`
  - `localStorage.getItem('more_ai_role')`
  - `localStorage.getItem('coe_session_id')`
  - `localStorage.setItem('coe_session_id', sessionId)`
- `src/components/BeeStrip.tsx`
  - `localStorage.getItem('bee_talk_to_active')`
  - `localStorage.setItem('bee_talk_to_active', brainId)`
- `src/components/ChatWorkspace.tsx`
  - selected model IDs, active swarm IDs, conversation IDs, local context settings
- `src/components/BitNetModelBrowser.tsx`
  - BitNet context and custom tag persistence

**Why it matters:**

`localStorage` is persistent, unencrypted, and shared by same-origin frontend code. In a Tauri app this may be acceptable for harmless UI preferences, but it is risky for:

- session IDs
- model routing state
- conversation IDs
- privacy-sensitive workspace state
- security mode toggles

**Recommendation:**

- Classify every `localStorage` key as one of:
  - harmless UI preference
  - privacy-sensitive state
  - security-sensitive state
- Move security-sensitive or privacy-sensitive values into Rust-side storage, SQLite, or keyring-backed storage as appropriate.
- Add a central typed storage wrapper with explicit key registry and comments explaining sensitivity.
- Add tests ensuring secrets/API keys are never stored in `localStorage`.

### Finding AUDIT-MED-003: Frontend can invoke many privileged backend commands

**Severity:** Medium  
**Category:** Privilege boundary / Tauri command surface  
**Evidence:** Successful search showed extensive `invoke(...)` usage across components, including commands such as:

- `save_text_file`
- `start_ollama_server`
- `stop_ollama_server`
- `restart_ollama_service`
- `download_bitnet_gguf`
- `download_bitnet_engine`
- `rollback_bitnet_engine`
- `browser_install_playwright`
- `browser_run_agent`
- `browser_save_session_profile`
- `open_external_url`

**Why it matters:**

In Tauri apps, the frontend is the command dispatcher. If any XSS, dependency compromise, WebView injection, or untrusted content rendering occurs, the frontend command surface becomes a local privilege bridge.

**Recommendation:**

- Maintain a command threat model table for every Tauri command:
  - command name
  - caller components
  - filesystem/network/process capabilities
  - auth/approval requirements
  - path validation strategy
- Require explicit approval for commands that write files, download executables/models, start processes, or open external URLs.
- Add command-level unit tests for boundary cases.

### Finding AUDIT-LOW-004: Very large React components reduce auditability

**Severity:** Low-Medium  
**Category:** Maintainability / reliability  
**Evidence:** Static file summary showed large components, including:

- `src/components/ColosseumWorkspace.tsx`: ~6,663 lines
- `src/components/IdeWorkspace.tsx`: ~6,313 lines
- `src/components/ChatWorkspace.tsx`: ~4,116 lines
- `src/components/VoiceControlCenter.tsx`: ~3,047 lines
- `src/components/SettingsWorkspace.tsx`: ~2,877 lines

**Why it matters:**

Large components make it harder to isolate state, test behavior, and audit security-sensitive logic.

**Recommendation:**

- Split large workspaces into hooks, pure components, service adapters, and typed state stores.
- Extract security-sensitive flows into small, heavily tested modules.
- Add component-level smoke tests for high-risk UI flows.

---

## 5. Tauri Configuration and Capabilities Audit

### Finding AUDIT-HIGH-005: Tauri filesystem capability grants broad drive access

**Severity:** High  
**Category:** Local filesystem exposure  
**Evidence:** `src-tauri/capabilities/default.json` grants:

```json
"fs:allow-read-file",
"fs:allow-read-dir",
"fs:allow-write-file",
"fs:allow-write-text-file",
"fs:allow-mkdir",
"fs:allow-exists",
"fs:allow-stat"
```

and scope includes:

```json
{ "path": "C:/**" },
{ "path": "D:/**" },
{ "path": "E:/**" }
```

It also includes Desktop, Documents, Downloads, Videos, and Pictures.

**Why it matters:**

This grants the frontend/Tauri FS plugin extremely broad filesystem reach, including full drive roots. If the frontend is compromised or a plugin API is misused, local file confidentiality and integrity are at risk.

**Recommendation:**

- Remove root drive scopes (`C:/**`, `D:/**`, `E:/**`) unless absolutely required.
- Prefer app data directories and user-selected paths through dialog grants.
- Use narrow per-feature scopes.
- Require explicit user confirmation for writes outside app-owned directories.
- Add tests or a policy review checklist for Tauri capability changes.

### Finding AUDIT-HIGH-006: Asset protocol scope is global

**Severity:** High  
**Category:** Local file exposure / asset serving  
**Evidence:** `src-tauri/tauri.conf.json`:

```json
"assetProtocol": {
  "enable": true,
  "scope": ["**"]
}
```

**Why it matters:**

Global asset scope can expose local files through asset URLs if any code path lets untrusted or overly broad paths be converted to asset URLs.

**Recommendation:**

- Restrict asset scope to app-owned output/cache/media directories.
- Audit all `convertFileSrc` usage and any user-provided path-to-preview flows.
- Ensure preview features only serve files selected by the user or generated by the app.

### Finding AUDIT-MED-007: CSP permits `unsafe-eval`

**Severity:** Medium  
**Category:** XSS hardening / WebView security  
**Evidence:** `src-tauri/tauri.conf.json` CSP includes:

```json
"script-src 'self' blob: 'unsafe-eval'"
```

**Why it matters:**

`unsafe-eval` weakens CSP protections. Some dependencies such as Monaco or development tooling may require it, but production builds should avoid it when possible.

**Recommendation:**

- Confirm whether `unsafe-eval` is needed in production.
- If only needed for dev, use separate dev/prod CSP configuration.
- Document the dependency requiring it and review upgrades that remove the need.

### Finding AUDIT-MED-008: Devtools enabled in Tauri window config

**Severity:** Medium  
**Category:** Production hardening  
**Evidence:** `src-tauri/tauri.conf.json` window config:

```json
"devtools": true
```

**Why it matters:**

Devtools are useful in development but can increase attack and support risk in production releases.

**Recommendation:**

- Disable devtools for production builds.
- Gate devtools behind debug/profile configuration.

---

## 6. Rust/Tauri Backend Audit

### Positive Findings

- `src-tauri/src/commands/agent_tools.rs` includes a workspace path resolver:

```rust
fn resolve_path(workspace: &str, rel: &str) -> Result<std::path::PathBuf, String> {
    let ws = std::path::Path::new(workspace).canonicalize()?;
    ...
    if !resolved.starts_with(&ws) {
        return Err(format!("Path '{rel}' is outside workspace boundary"));
    }
    Ok(resolved)
}
```

- Agent writes are gated by `allow_write`.
- Agent terminal commands are gated by `allow_terminal` and DB-backed policy evaluation.
- Agent command execution has a timeout and audit-chain entries.
- `server_auth.rs` generates a random per-session token for Python sidecars.
- `engine.rs` has explicit pre-flight gates for models, governance, antigravity compliance, and trust checks.

### Finding AUDIT-HIGH-009: Agent shell execution remains a high-risk capability

**Severity:** High  
**Category:** Command execution / local privilege  
**Evidence:** `src-tauri/src/commands/agent_tools.rs` supports `run_command`:

```rust
std::process::Command::new("cmd")
    .args(["/C", &cmd_str])
    .current_dir(&full_wd_str)
    .output()
```

or on non-Windows:

```rust
std::process::Command::new("sh")
    .args(["-c", &cmd_str])
```

Mitigations exist:

- `allow_terminal` must be enabled
- `evaluate_command_policy(...)` defaults to deny if policy DB unavailable
- audit-chain entries are written
- 30-second timeout is used

**Why it matters:**

Even with policy controls, arbitrary shell strings are difficult to secure. Pattern matching allowlists can be bypass-prone if broad policies are added.

**Recommendation:**

- Prefer structured command execution over shell strings.
- Replace `cmd /C` / `sh -c` for allowed commands with explicit executable + argument arrays where possible.
- Keep default `* = deny` and require user approval for destructive/network/package-manager commands.
- Add tests for command policy bypass attempts using separators, redirection, nested shells, PowerShell, encoded commands, and path tricks.

### Finding AUDIT-MED-010: Path resolver may allow non-canonical new-file edge cases

**Severity:** Medium  
**Category:** Filesystem boundary / symlink/path traversal hardening  
**Evidence:** `resolve_path` canonicalizes existing paths but not new paths:

```rust
let resolved = if candidate.exists() {
    candidate.canonicalize()?
} else {
    candidate
};

if !resolved.starts_with(&ws) { ... }
```

**Why it matters:**

For new files, `candidate` may contain `..` components or be under a symlinked parent that is not canonicalized. The `starts_with` check may not fully protect every edge case unless parent canonicalization is applied.

**Recommendation:**

- For new files, canonicalize the nearest existing parent directory, then append the final file name.
- Reject paths containing parent traversal after normalization.
- Add tests for:
  - `../outside.txt`
  - nested symlinks
  - Windows drive prefix tricks
  - UNC paths
  - mixed slash/backslash traversal

### Finding AUDIT-MED-011: Protected write denylist is useful but narrow

**Severity:** Medium  
**Category:** Governance/secrets protection  
**Evidence:** `WRITE_DENYLIST` includes `.env`, governance, and DB files:

```rust
const WRITE_DENYLIST: &[&str] = &[
    ".env", ".env.local", ".env.production", ...,
    "governance/hashes.json", "governance/determinism.md", "governance/",
    "keys.db", "more_ai.db", "model_scores.db", "provenance.db", "memory.db",
];
```

**Why it matters:**

This blocks important paths, but secrets and policy files often appear in additional locations:

- `.npmrc`
- `.pypirc`
- SSH keys
- cloud credentials
- `.cargo/credentials.toml`
- `src-tauri/capabilities/*.json`
- Tauri config
- GitHub workflow files

**Recommendation:**

- Expand denylist or move to a policy file with tests.
- Include Tauri security config, CI workflows, package manager credential files, and common secret locations.
- Require explicit human approval for writing files under `.github/`, governance, capabilities, and config roots.

### Finding AUDIT-LOW-012: Rust `expect` / `unwrap` occurrences should be triaged

**Severity:** Low-Medium  
**Category:** Reliability  
**Evidence:** Search output showed multiple `expect(...)` and `unwrap(...)`-like patterns in Rust, including bridge startup and command code.

**Why it matters:**

`expect` is acceptable at startup for unrecoverable config errors but can crash long-running services if used in request paths.

**Recommendation:**

- Audit all `unwrap`/`expect` occurrences.
- Allow in tests and startup-only code with clear messages.
- Replace request-path panics with typed errors.

---

## 7. Python Sidecar Server Audit

### Positive Findings

- Most Python sidecars bind to `127.0.0.1`, reducing LAN exposure.
- Many sidecars implement `CAT-5-002` token middleware checking `x-more-ai-token` when a token is provided.
- Several sidecars have explicit CORS origin lists for Tauri/dev origins.

### Finding AUDIT-HIGH-013: Some sidecars do not implement the session token middleware

**Severity:** High  
**Category:** Local service authentication  
**Evidence:** Token search found token middleware in many sidecars, including:

- `bee_server.py`
- `browser_server.py`
- `dmarc_server.py`
- `doc_extractor_server.py`
- `embedding_server.py`
- `image_server.py`
- `musicgen_server.py`
- `sfx_server.py`
- `translation_server.py`
- `video_server.py`
- `voice_server.py`

But no equivalent token middleware was found in:

- `avatar_server.py`
- `threed_server.py`
- `game_asset_server.py`
- `voice_changer_server.py`

Concrete examples:

- `avatar_server.py` has FastAPI/CORS setup but no token-auth block in inspected lines.
- `threed_server.py` has FastAPI/CORS setup but no token-auth block in inspected lines.

**Why it matters:**

Even localhost-only services can be called by other local processes or potentially by browser content able to reach localhost endpoints. Sidecars often expose powerful model generation, file output, subprocess, or browser/model functionality.

**Recommendation:**

- Apply the same `x-more-ai-token` middleware to every sidecar.
- Fail closed: if launched without a token in production, reject requests or exit.
- Add an automated test that starts each sidecar and verifies unauthenticated requests are rejected.

### Finding AUDIT-HIGH-014: `musicgen_server.py` binds to `0.0.0.0`

**Severity:** High  
**Category:** Network exposure  
**Evidence:** `musicgen_server.py`:

```python
uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="info")
```

**Why it matters:**

Binding to `0.0.0.0` exposes the sidecar to the local network unless blocked by firewall. For an AI generation server, this increases unauthorized use and DoS risk.

**Recommendation:**

- Change default host to `127.0.0.1`.
- Require an explicit `--host 0.0.0.0` or config flag for LAN mode.
- In LAN mode require strong auth and clear UI warning.

### Finding AUDIT-HIGH-015: `threed_server.py` executes generated Python code with `exec`

**Severity:** High  
**Category:** Code execution / sandboxing  
**Evidence:** `threed_server.py`:

```python
namespace = {
    "trimesh": trimesh,
    "math": math,
    "np": np,
    "numpy": np,
    "segments": segments,
}
exec(src, namespace)  # local LLM output, not user input
```

**Why it matters:**

LLM output is untrusted code. Executing generated Python with access to imported modules can allow filesystem, network, CPU/memory abuse, or sandbox escape depending on available builtins/modules.

**Recommendation:**

- Replace generated-code execution with a constrained declarative DSL or validated mesh-operation schema.
- If execution is unavoidable, run in a separate sandboxed process with:
  - no network
  - strict timeout
  - memory/CPU limits
  - restricted builtins
  - temporary isolated working directory
  - no access to secrets or user files
- Add regression tests for malicious generated code attempts.

### Finding AUDIT-MED-016: Wildcard CORS appears on localhost sidecars

**Severity:** Medium  
**Category:** Browser-to-localhost attack surface  
**Evidence:** Examples include:

- `bee_server.py`:
  ```python
  allow_origins=["*"],
  ```
- `doc_extractor_server.py`:
  ```python
  app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
  ```
- `embedding_server.py`:
  ```python
  allow_origins=["*"],
  ```

**Why it matters:**

Wildcard CORS allows any browser origin to attempt requests to local sidecars. Token auth helps where present, but wildcard CORS still expands attack surface and may leak endpoint behavior.

**Recommendation:**

- Restrict CORS to Tauri/dev origins:
  - `tauri://localhost`
  - `http://tauri.localhost`
  - `http://localhost:1420`
- Require token auth before performing expensive work.
- Avoid returning detailed errors to unauthenticated callers.

### Finding AUDIT-HIGH-017: `claude_agent.py` exposes unrestricted autonomous shell/file tools

**Severity:** High  
**Category:** Dangerous developer utility / command injection  
**Evidence:** `claude_agent.py` includes:

```python
subprocess.run(command, shell=True, ...)
```

and also defines unrestricted `write_file`, `edit_file`, and grep command execution using shell string interpolation:

```python
f'grep -r "{pattern}" "{directory}" ...'
```

The system prompt says the agent has full access to modify code and execute commands.

**Why it matters:**

This script intentionally grants an LLM broad shell and filesystem access. It can be useful for development but is risky if run with untrusted prompts or if prompt injection reaches the agent.

**Recommendation:**

- Move this script under a clearly marked `devtools/unsafe/` directory or remove from production distributions.
- Add a large warning banner and require an explicit `--i-understand-full-access` flag.
- Replace shell-string grep with safe argument arrays.
- Add path allowlists and command approval controls similar to the Tauri agent policy system.

---

## 8. Rust Bridge Service Audit (`more-ai-bridge`)

### Positive Findings

- HTTPS is used with self-signed certificate generation.
- Bearer-token authentication is required.
- Allowed model enforcement exists.
- Per-IP request rate limiting and daily token limiting exist.
- Upstream timeout exists.

### Finding AUDIT-MED-018: Bridge bearer-token comparison is not constant-time

**Severity:** Medium  
**Category:** Authentication hardening  
**Evidence:** `more-ai-bridge/src/main.rs`:

```rust
if auth != format!("Bearer {}", state.config.api_key) {
    return Err((StatusCode::UNAUTHORIZED, "Invalid API key"));
}
```

**Why it matters:**

For local/LAN use this may be low practical risk, but auth token comparison should avoid timing leakage where feasible.

**Recommendation:**

- Use a constant-time comparison crate or compare hashed tokens with constant-time equality.
- Ensure the configured API key has sufficient entropy.

### Finding AUDIT-MED-019: Bridge private key file permissions are not hardened

**Severity:** Medium  
**Category:** TLS/private-key storage  
**Evidence:** `more-ai-bridge/src/main.rs` writes cert and key with standard file write calls:

```rust
std::fs::write(&cert_path, &cert_pem)?;
std::fs::write(&key_path, &key_pem)?;
```

**Why it matters:**

Default permissions may be too broad on Unix-like systems. Private TLS keys should be user-readable only.

**Recommendation:**

- On Unix, create key files with `0600` permissions.
- On Windows, consider setting ACLs or documenting storage expectations.

### Finding AUDIT-LOW-020: Bridge TLS certificate only includes `localhost`

**Severity:** Low-Medium  
**Category:** Deployment usability/security  
**Evidence:** `CertificateParams::new(vec!["localhost".to_string()])`.

**Why it matters:**

If bridge config binds to a LAN IP or hostname, the cert SAN may not match the actual host clients use.

**Recommendation:**

- Generate SANs based on configured host, localhost, and optionally user-approved LAN names/IPs.
- Surface certificate fingerprint and host binding clearly in UI/docs.

---

## 9. Dependency and Supply-Chain Audit

### Finding AUDIT-MED-021: No obvious lint/test/security scripts in `package.json`

**Severity:** Medium  
**Category:** CI quality gates  
**Evidence:** `package.json` scripts:

```json
"scripts": {
  "dev": "node scripts/clear-dev-ports.cjs",
  "build": "tsc && vite build",
  "preview": "vite preview",
  "tauri": "tauri"
}
```

**Why it matters:**

There is no standard `test`, `lint`, `typecheck`, `audit`, or `e2e` script despite Playwright tests existing.

**Recommendation:**

Add scripts such as:

```json
"typecheck": "tsc --noEmit",
"e2e": "playwright test",
"audit:npm": "npm audit --audit-level=moderate",
"lint": "eslint ."
```

Also add Rust checks in CI:

```bash
cargo check
cargo test
cargo clippy -- -D warnings
cargo audit
```

### Finding AUDIT-MED-022: Vendored/generated third-party code requires explicit dependency governance

**Severity:** Medium  
**Category:** Supply chain  
**Evidence:** Git listing included `vendor/wry/...` and `vendor/TripoSR`; inventory showed large non-first-party footprints.

**Why it matters:**

Vendored code may not be covered by normal package manager vulnerability scanning.

**Recommendation:**

- Maintain a vendored dependency manifest with upstream source, commit, license, and update process.
- Scan vendored code with SCA/SBOM tooling.
- Avoid modifying vendored sources directly unless patches are tracked.

---

## 10. Tests and Governance Audit

### Positive Findings

- E2E tests exist for multiple domains:
  - `e2e/smoke.spec.ts`
  - `e2e/features.spec.ts`
  - `e2e/pentest.spec.ts`
  - `e2e/traversal.spec.ts`
  - `e2e/governance-pack.spec.ts`
  - `e2e/email-reputation.spec.ts`
  - `e2e/doccreator.spec.ts`
  - `e2e/piceditor.spec.ts`
- Governance documentation exists under `governance/`.
- Security documentation exists in `SECURITY.md` and `governance/SECURITY.md`.

### Finding AUDIT-MED-023: Tests exist but are not wired into standard package scripts

**Severity:** Medium  
**Category:** CI/test reliability  
**Evidence:** Playwright tests exist but `package.json` has no `test` or `e2e` script.

**Recommendation:**

- Add `npm test` or `npm run e2e` scripts.
- Add CI workflow that runs:
  - frontend typecheck
  - Rust check/test/clippy
  - selected Playwright smoke/pentest tests
  - dependency audits

### Finding AUDIT-LOW-024: Multiple task-list/audit markdown files suggest audit debt tracking is manual

**Severity:** Low  
**Category:** Process  
**Evidence:** Numerous task-list files exist, including `01 Audit Task list.md`, `Phase 45 Tasklist.md`, `Tooltips and Buttons Tasklist.md`, etc.

**Recommendation:**

- Consolidate audit findings into a tracked issue system or a single `AUDIT_FINDINGS.md` with IDs/status/owner/date.
- Link findings to tests or PRs.

---

## 11. Git / Working Tree Observations

### Finding AUDIT-LOW-025: Working tree contains many modified and untracked files

**Severity:** Low-Medium  
**Category:** Release hygiene  
**Evidence:** `git status --short` showed many modified files, including:

- Rust backend files under `src-tauri/src/commands/`
- frontend files such as `src/App.tsx`, `src/components/BeeStrip.tsx`, `src/components/DocCreatorWorkspace.tsx`
- multiple Python sidecars
- untracked files such as `01 Audit Task list.md`, `address Stub issues.MD`, new e2e specs, and `src-tauri/src/server_auth.rs`

**Why it matters:**

Large uncommitted deltas make audit and release validation harder. Security fixes can be mixed with unrelated changes.

**Recommendation:**

- Split changes into focused commits.
- Run a release-readiness checklist before shipping.
- Require clean working tree for release builds.

---

## 12. Prioritized Remediation Plan

### Priority 0 — Immediate / High Impact

1. **Restrict Tauri filesystem scopes**
   - Remove `C:/**`, `D:/**`, `E:/**` from `src-tauri/capabilities/default.json` unless absolutely required.
   - Replace with user-selected paths and app-owned directories.

2. **Restrict asset protocol scope**
   - Change `assetProtocol.scope` from `["**"]` to explicit generated/media/cache directories.

3. **Apply sidecar token auth consistently**
   - Add `x-more-ai-token` middleware to `avatar_server.py`, `threed_server.py`, `game_asset_server.py`, and `voice_changer_server.py`.
   - Make missing token a startup error in production.

4. **Change `musicgen_server.py` default bind host**
   - Replace `0.0.0.0` with `127.0.0.1` by default.
   - Add explicit LAN mode only if needed.

5. **Address `threed_server.py` generated-code execution**
   - Replace `exec` with a safe DSL/schema or run in a sandboxed child process with strict isolation.

### Priority 1 — Short Term

6. **Harden agent shell execution**
   - Prefer structured command execution over shell strings.
   - Add command-policy bypass tests.

7. **Improve new-file path canonicalization**
   - Canonicalize nearest existing parent for new file writes.
   - Add traversal/symlink tests.

8. **Reduce production CSP/devtools exposure**
   - Remove `unsafe-eval` from production if possible.
   - Disable production devtools.

9. **Add package scripts and CI gates**
   - `typecheck`, `e2e`, `lint`, `audit`, Rust `clippy`, Rust `cargo audit`.

10. **Classify and centralize frontend storage**
    - Create a typed registry for `localStorage` keys.
    - Move sensitive state out of browser storage.

### Priority 2 — Medium Term

11. **Refactor largest React workspaces**
    - Split very large files into testable modules.

12. **Create vendored dependency governance**
    - Track upstream commit/license/update process for vendored code.

13. **Expand protected write denylist**
    - Include package credentials, CI workflows, Tauri config, capabilities, and cloud credentials.

14. **Harden bridge token and key handling**
    - Constant-time token comparison.
    - Restrict private key file permissions.

---

## 13. Suggested Security Regression Tests

Add or extend tests for:

1. Tauri filesystem scope cannot read/write arbitrary drive root files.
2. Asset protocol cannot serve files outside allowed preview/generated directories.
3. Every Python sidecar rejects unauthenticated requests.
4. Sidecars bind only to `127.0.0.1` by default.
5. Agent write path rejects:
   - `../outside.txt`
   - symlink traversal
   - absolute paths outside workspace
   - Windows drive/UNC tricks
6. Agent command policy rejects bypass attempts:
   - `git status && del file`
   - `powershell -EncodedCommand ...`
   - nested `cmd /C`
   - redirection to protected files
7. `threed_server.py` generated mesh path cannot execute filesystem/network operations.
8. No API keys or bearer tokens are persisted to `localStorage`.
9. Production Tauri config does not enable devtools or broad CSP eval unless explicitly justified.

---

## 14. Final Assessment

The codebase is ambitious and includes meaningful governance/security architecture, especially around model execution pre-flight checks, audit trails, command policies, and local sidecar token auth. The highest-risk issues are not basic coding mistakes; they are capability-boundary issues caused by the app’s core mission: local AI orchestration with filesystem, shell, browser, media generation, and model-management powers.

The most important next step is to reduce broad default privileges:

- narrow Tauri filesystem and asset scopes,
- make sidecar authentication universal and fail-closed,
- avoid LAN binding by default,
- sandbox or eliminate generated-code execution,
- keep agent shell execution tightly policy-controlled.

If those items are remediated, the overall posture improves substantially from **Medium-High** toward **Medium** for a privileged local AI application.
