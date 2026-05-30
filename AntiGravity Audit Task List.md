# AntiGravity Audit Task List
**Source:** G:\More AI by Trier OS\AntiGravity Code Audit.MD  
**Auditor:** Gemini 3.1 Pro  
**Date:** 2026-05-30  
**Fixer:** Claude Code

---

## Actionable Findings

### [AGCAT-1] claude_agent.py search_files() uses shell string interpolation — command injection risk
**Severity:** High  
**Finding:** #1 (extended), #3  
**Source:** `claude_agent.py:106-108` — `grep -r "{pattern}" "{directory}"` built as shell string with `shell=True`  
**Risk:** If `pattern` or `directory` contains shell metacharacters (`;`, `&&`, `$(...)`, backticks, unescaped quotes), arbitrary commands execute. The `--i-understand-full-access` gate applies to the whole script run but not to individual tool calls within a session.  
**Fix:** Replace shell string grep with argument array (no `shell=True`). `run_bash()` must keep `shell=True` for general commands — that is the tool's purpose — but `search_files()` can be safe.  
**Status:** [x] FIXED — claude_agent.py:search_files() now uses argument array `["grep", "-r", pattern, directory, ...]` with `shell=False`. Pattern and directory are passed as discrete arguments, not interpolated into a shell string.

---

### [AGCAT-2] agent_memory.rs git commands pass unsanitized workspace_path to Command::new
**Severity:** Low / Moderate  
**Finding:** #3  
**Source:** `src-tauri/src/agent_memory.rs:1079` and `:1917-1918`  
**Risk:** `workspace_path` is passed as `-C <path>` to git. If the path contains git flag-like strings (e.g. `--upload-pack=malicious`), it could be misinterpreted as a git flag rather than a path.  
**Fix:** Validate `workspace_path` is a non-empty path to an existing directory using `std::path::Path::new(workspace_path).is_dir()` before passing to git. Also pass `--` before the path if the git subcommand supports it to prevent flag injection.  
**Status:** [x] FIXED — agent_memory.rs:1078 now gates git log behind `is_dir()` check; agent_memory.rs:1910 (check_git_revert) also validates with `is_dir()` before using as current_dir. Flag-like strings (e.g. `--upload-pack=x`) fail is_dir() and are rejected.

---

## Informational Findings (no action required)

- **#2 SQL injection** — All sqlx queries use `?` binding; `format!` in maintenance.rs uses integer dates only. No risk. ✅
- **#4 Cryptography** — aes-gcm, argon2, sha2, rustls all correct. Positive finding. ✅  
- **#5 Architecture** — SHA-256 hash chain + governance + audit trail are solid. Positive finding. ✅
