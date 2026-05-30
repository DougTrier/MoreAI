# GTP Audit Task List
**Source:** G:\More AI by Trier OS\GTP Code Aduit.md  
**Audit date:** 2026-05-30  
**Fixer:** Claude Code

---

## Priority 0 — Immediate / High Impact

### [GCAT-1] musicgen_server.py binds to 0.0.0.0
**Severity:** High  
**Finding:** AUDIT-HIGH-014  
**Source:** `musicgen_server.py:699` — `uvicorn.run(app, host="0.0.0.0", ...)`  
**Fix:** Change default bind host to `127.0.0.1`. Use `--host 0.0.0.0` flag for explicit LAN mode.  
**Status:** [x] FIXED — musicgen_server.py:699 now uses argparse with `--host` defaulting to `127.0.0.1`. LAN mode requires explicit `--host 0.0.0.0`.

---

### [GCAT-2] Wildcard CORS on all Python sidecars
**Severity:** High  
**Finding:** AUDIT-MED-016  
**Source:** `bee_server.py`, `doc_extractor_server.py`, `embedding_server.py` and others use `allow_origins=["*"]`  
**Fix:** Restrict CORS to `tauri://localhost`, `http://tauri.localhost`, `http://localhost:1420`, `http://127.0.0.1:1420`  
**Status:** [x] FIXED — bee_server.py, doc_extractor_server.py, embedding_server.py: wildcard `["*"]` replaced with explicit Tauri origins. Other servers have no CORS at all or already correct origins. avatar_server.py already had explicit origins.

---

### [GCAT-3] avatar_server.py and voice_changer_server.py missing token auth
**Severity:** High  
**Finding:** AUDIT-HIGH-013  
**Source:** Both files have FastAPI/CORS but no `_TokenAuth` middleware  
**Note:** Both servers are permanently removed from app UI per CLAUDE.md, but files still exist and can be started manually.  
**Fix:** Add `_TokenAuth` middleware to both files.  
**Status:** [x] FIXED — avatar_server.py and voice_changer_server.py both now have `_TokenAuth` BaseHTTPMiddleware that validates `x-more-ai-token` header.

---

### [GCAT-4] devtools enabled unconditionally in tauri.conf.json
**Severity:** Medium  
**Finding:** AUDIT-MED-008  
**Source:** `src-tauri/tauri.conf.json:22` — `"devtools": true`  
**Fix:** Gate devtools to debug/dev builds only. In `tauri.conf.json` remove the window-level `devtools: true`; enable only via build profile flag or in `tauri.conf.json.development` if Tauri supports profile overrides.  
**Status:** [x] FIXED — tauri.conf.json: `devtools: false`. lib.rs setup(): `#[cfg(debug_assertions)]` block calls `win.open_devtools()` so dev builds still have full devtools; release builds have none.

---

### [GCAT-5] Asset protocol scope is global ("**")
**Severity:** High  
**Finding:** AUDIT-HIGH-006  
**Source:** `src-tauri/tauri.conf.json` `"assetProtocol": { "scope": ["**"] }`  
**Fix:** Restrict to app-owned directories (app data dir, generated media, cache).  
**Status:** [x] FIXED — tauri.conf.json assetProtocol scope changed from `["**"]` to app data dir + home `.more_ai` + Audio/Video/Picture dirs. No longer grants access to arbitrary filesystem paths.

---

### [GCAT-6] Tauri filesystem capability grants full drive access
**Severity:** High  
**Finding:** AUDIT-HIGH-005  
**Source:** `src-tauri/capabilities/default.json` — `C:/**`, `D:/**`, `E:/**`  
**Fix:** Remove root drive globs. Add only the specific paths the app actually needs.  
**Status:** [x] FIXED — capabilities/default.json: removed `C:/**`, `D:/**`, `E:/**`. Added `$HOME/**` (covers most user workspace selections). Kept $APPDATA, $DOWNLOAD, $DOCUMENT, $DESKTOP, $VIDEO, $PICTURE.

---

## Priority 1 — Short Term

### [GCAT-7] Path resolver does not canonicalize parent for new file writes
**Severity:** Medium  
**Finding:** AUDIT-MED-010  
**Source:** `agent_tools.rs::resolve_path` — for non-existing files, uses raw candidate without parent canonicalization  
**Fix:** Canonicalize nearest existing parent directory, then append filename. Reject `..` components.  
**Status:** [x] FIXED — agent_tools.rs::resolve_path(): (1) rejects paths containing `/../`, `../`, `/..` or bare `..` before canonicalization; (2) for new files, walks up to nearest existing ancestor, canonicalizes it, then reattaches remaining path components.

---

### [GCAT-8] Write denylist too narrow — missing CI/config/credential files
**Severity:** Medium  
**Finding:** AUDIT-MED-011  
**Source:** `agent_tools.rs::WRITE_DENYLIST`  
**Fix:** Add: `.npmrc`, `.yarnrc`, `.cargo/credentials`, `src-tauri/capabilities/`, `src-tauri/tauri.conf.json`, `.github/`, `Cargo.toml`, `package.json`  
**Status:** [x] FIXED — agent_tools.rs WRITE_DENYLIST expanded with: .npmrc, .yarnrc, .pypirc, .netrc, .cargo/credentials, .ssh/, .aws/credentials, .azure/, .gcloud/, src-tauri/capabilities/, src-tauri/tauri.conf.json, .github/, .gitlab-ci.yml, .circleci/, package.json, Cargo.toml, pyproject.toml, requirements.txt.

---

### [GCAT-9] Bridge bearer-token comparison is not constant-time
**Severity:** Medium  
**Finding:** AUDIT-MED-018  
**Source:** `more-ai-bridge/src/main.rs:181` — `if auth != format!("Bearer {}", ...)`  
**Fix:** Use constant-time comparison (SHA-256 hash both sides, compare hashes).  
**Status:** [x] FIXED — more-ai-bridge/src/main.rs:181: `Sha256::digest(auth)` vs `Sha256::digest(expected)` — constant-time GenericArray comparison eliminates timing leakage. sha2 was already a dependency.

---

### [GCAT-10] No test/lint/typecheck scripts in package.json
**Severity:** Medium  
**Finding:** AUDIT-MED-021 / AUDIT-MED-023  
**Source:** `package.json` — only `dev`, `build`, `preview`, `tauri` scripts  
**Fix:** Add `typecheck`, `e2e`, `lint` scripts.  
**Status:** [x] FIXED — package.json: added `typecheck` (tsc --noEmit), `e2e` (playwright test), `e2e:smoke`, `lint` (eslint src).

---

### [GCAT-11] unsafe-eval in CSP — document the requirement
**Severity:** Medium (acknowledged)  
**Finding:** AUDIT-MED-007  
**Source:** `src-tauri/tauri.conf.json` CSP `script-src ... 'unsafe-eval'`  
**Fix:** Add a CLAUDE.md comment explaining that `unsafe-eval` is required by Monaco editor and cannot be removed without replacing the editor. No code change needed — documentation only.  
**Status:** [x] FIXED — CLAUDE.md: "SECURITY ARCHITECTURE NOTES" section added documenting unsafe-eval/Monaco requirement, filesystem scope rationale, and devtools gating.

---

### [GCAT-12] claude_agent.py lacks warning header about full shell access
**Severity:** Medium  
**Finding:** AUDIT-HIGH-017  
**Source:** `claude_agent.py` — uses `subprocess.run(command, shell=True, ...)`  
**Fix:** Add a prominent warning block at the top and require `--i-understand-full-access` flag before running.  
**Status:** [x] FIXED — claude_agent.py: exits with warning banner unless `--i-understand-full-access` flag is present. Flag is stripped before task parsing.
