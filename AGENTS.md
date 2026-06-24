# AGENTS.md — More AI by Trier OS
## Project-level rules for Codex. Read this every session.

---

## COMMAND SAFETY — HARD RULE

Bitdefender has flagged previous malformed or poorly checked Codex-launched command lines in this workspace. The problem is not PowerShell itself or antivirus itself; the problem is submitting incorrect, malformed, over-broad, or insufficiently reviewed commands.

File edits are still pre-authorized, but every shell/PowerShell command must be manually checked for valid syntax, valid quoting, valid paths, and narrow scope before running.

Before any PowerShell or shell command:
- Re-read the exact command before running it.
- Confirm it is syntactically correct, narrowly scoped, and necessary.
- Confirm quoting and paths are valid for PowerShell on Windows.
- Do not use encoded PowerShell commands.
- Do not run malformed commands, encoded PowerShell, destructive commands, install/update commands, release/build packaging scripts, broad process scans/stops, firewall/AV/system changes, external downloads, live paid/API actions, or commands that write outside the workspace unless Doug explicitly approves that exact command.
- Pre-authorized verification/dev commands are allowed after syntax/path/scope preflight when they are needed for the current task: targeted `node scripts\...` audits/contracts, `npm run` checks already defined in `package.json`, Cargo checks/tests, repo-scoped Playwright/browser automation, and local dev servers bound to `127.0.0.1`/localhost. Prefer the narrowest command that proves the change.
- Playwright/browser automation is allowed when it is repo-scoped, uses checked-in config/spec files, and launches only local test servers such as Vite on `127.0.0.1`. Do not browse external sites or perform paid/provider actions through Playwright unless Doug explicitly approves that exact action.
- `npm run tauri -- dev` is allowed when DEV testing the local application, after the command has been preflighted for syntax, path, and scope.
- If a command fails because it was malformed, do not immediately retry variants. Stop, record the malformed command, correct the reasoning, and only then run a preflighted replacement.
- Prefer `apply_patch` for surgical edits.
- Do not use subagents unless they are explicitly given this antivirus/command-safety context.

---

## INSTALLER PACKAGING — HARD RULE

**The Windows installer MUST be self-contained. Zero internet required after install, except AI model weights.**

This means every release build must bundle:
- Python 3.11 embeddable runtime (`python_env.zip`)
- ALL pip packages for ALL servers (torch CPU, torchaudio, aceStep, TTS, fastapi, uvicorn, transformers, accelerate, scipy, soundfile, lameenc, pyloudnorm, argostranslate, langdetect, Pillow, pyttsx3, pyaudio, numpy, pydantic, dnspython)
- All Python server scripts (already embedded via `include_str!()` in Rust)
- All governance pack files (already in resources)

**What is allowed to download at runtime (after install):**
- AI model weights only (ACE Step, XTTSv2, etc.) — these are hardware-specific and too large to bundle
- PyTorch CUDA upgrade (CPU torch is bundled; CUDA variant is swapped in during onboarding if NVIDIA GPU detected)
- P2P Collaborate peer discovery — requires outbound WebSocket connections to Nostr relay servers (`wss://relay.damus.io`, `wss://nos.lol`, `wss://relay.nostr.band`) for SDP signaling. P2P is non-functional without internet unless a private/configured relay path is provided.

**Why:** The current dev flow pip-installs packages at runtime. That is only acceptable in dev. Production users must get a working app from the installer — no Python, no pip, no network required to use any feature.

---

## RELEASE BUILD PROCESS

**Never run `npm run tauri build` directly for a release.**
**Always run `scripts/build-release.ps1` instead.**

That script:
1. Downloads Python 3.11.9 embeddable (if not cached)
2. Bootstraps pip
3. pip installs ALL server dependencies into the embedded Python
4. Zips the result to `src-tauri/resources/python_env.zip`
5. Then runs `npm run tauri build`

The bundled `python_env.zip` is added to `tauri.conf.json` resources so Tauri includes it in the MSI/NSIS installer.

At runtime, each server's `get_python()` extracts `python_env.zip` to `~/.more_ai/python_embed/` on first launch (already implemented for music; all servers should use the same shared utility).

---

## PYTHON SERVERS — INVENTORY

| Server file | Port | Key packages |
|---|---|---|
| `musicgen_server.py` | 7861 | torch, torchaudio, aceStep, soundfile, transformers, scipy, lameenc, pyloudnorm |
| `video_server.py` | 7862 | fastapi, uvicorn |
| `voice_server.py` (TTS) | 7864 | torch, torchaudio, TTS (XTTSv2), fastapi, uvicorn |
| `voice_changer_server.py` | 7865 | pyaudio, numpy, fastapi, uvicorn |
| `sfx_server.py` | 7866 | fastapi, uvicorn, pydantic |
| `threed_server.py` | 7867 | fastapi, uvicorn (3D REMOVED from app UI) |
| `translation_server.py` | 7868 | argostranslate, langdetect, fastapi, uvicorn |
| `doc_extractor_server.py` | 7869 | fastapi, uvicorn, pydantic |
| `dmarc_server.py` | 7873 | fastapi, uvicorn, dnspython |
| `avatar_server.py` | — | Pillow, pyttsx3, fastapi, uvicorn (avatar REMOVED from app UI) |
| `game_asset_server.py` | — | (game REMOVED from app UI) |

Servers marked "REMOVED from app UI" still exist as files but are not launched.

---

## 3D / GAME / AVATAR — PERMANENTLY REMOVED

These features do not exist in the application and are NOT coming back:
- 3D Studio / threed
- Game Asset Studio
- Avatar Studio

**Never add these back to:**
- Playwright tests (`e2e/`)
- Navigation tabs
- Provider matrix entries
- Any new feature that references them

---

## I18N — VALIDATE BEFORE COMMIT

**Every write to any `src/i18n/*.json` file must be validated before committing.**

Run this after every i18n edit:
```powershell
Get-ChildItem "src/i18n/*.json" | ForEach-Object {
    node -e "try{JSON.parse(require('fs').readFileSync('$($_.FullName.Replace('\','/'))', 'utf8'));console.log('OK: $($_.Name)')}catch(e){console.log('ERR: $($_.Name): '+e.message)}"
}
```

**Why:** Smart/typographic quotes (U+201C `"`, U+201D `"`) written as JSON structural delimiters break the TypeScript build with cryptic parse errors. The Edit tool and translation pipelines can silently introduce them. A 2-second Node parse catches it immediately.

**How to fix:** If a file fails, replace `"` (U+201C) and `"` (U+201D) with `"` (U+0022) using:
```powershell
$f = "src/i18n/file.json"
$c = [System.IO.File]::ReadAllText($f, [System.Text.Encoding]::UTF8)
$fixed = $c.Replace([char]0x201C, '"').Replace([char]0x201D, '"')
[System.IO.File]::WriteAllText($f, $fixed, (New-Object System.Text.UTF8Encoding $false))
```
Then re-validate. Note: some files (de.json) legitimately use smart quotes as content inside values — check context before bulk-replacing.

---

## DATABASE INVENTORY

The app uses four SQLite files. Each has its own connection pool managed by the module that owns it.

| File | Pool owner | Purpose |
|---|---|---|
| `more_ai.db` | `AppState.pool` (via `db::init_db`) | Main registry: models, chats, migrations, api_catalog, swarm configs |
| `keys.db` | `key_store` global pool | Encrypted API keys. Never in main DB. |
| `model_scores.db` | `score_store` global pool | Inference run logs, quality summaries, audit events, hash-chain checkpoints |
| `provenance.db` | `provenance_store` global pool | Code block authorship, revision diffs, hash-chain checkpoints |
| `memory.db` | `AppState.memory_pool` | Project memory, conversation context |

**Key architectural rules for the new DBs:**
- `model_scores.db` and `provenance.db` are initialized in `lib.rs` before `init_db`, using the same `OnceLock<SqlitePool>` pattern as `key_store.rs`. Their schemas are created in Rust (not via sqlx migrations) since they are separate files.
- Do NOT add model scoring or provenance tables to `more_ai.db` — they belong in their dedicated files.
- The `api_catalog` table IS in `more_ai.db` (migration `0199_api_catalog.sql`). It is seeded at startup by `api_catalog::seed()` and never modified by user actions.
- `direct_key_{provider_type}` (e.g. `direct_key_anthropic`) is a stable key reference stored in `keys.db` for catalog-materialized model entries. Never use a raw model UUID as the key ref for catalog models.

---

## DEFERRED / PRESERVED FEATURES

- **WorkflowCoach** — `commands/workflow_coach.rs` is a preserved stub (CAT-8-005). `WorkflowCoachPanel` in `App.tsx` is commented out. Commands are registered but do nothing meaningful. Do NOT remove the file or stub commands until WorkflowCoach is fully designed. Do NOT un-comment the UI panel.

---

## SECURITY ARCHITECTURE NOTES

- **`unsafe-eval` in CSP is required** — Monaco Editor (the code editor in IDE tab) requires `unsafe-eval` to function. Do NOT remove it without first replacing Monaco with an eval-free alternative. This is a known, accepted tradeoff documented here so future audits don't flag it as ignorance.
- **`connect-src http://127.0.0.1:*` in CSP is intentional** — allows the WebView to reach active sidecars plus managed local runtimes such as Ollama and BitNet without enumerating every port. Known tradeoff: script injection, if it occurred, could probe other local services.
- **Tauri filesystem scope is `$HOME/**`** — intentional to support user-selected workspace folders anywhere in the home directory. Do not expand back to `C:/**`. If a user reports they cannot open a workspace folder outside their home directory, the solution is to add a runtime scope grant via the dialog plugin, not to re-add root drive globs.
- **devtools gated to debug builds** — `tauri.conf.json` has `devtools: false`. Debug builds re-enable via `#[cfg(debug_assertions)]` in `lib.rs::setup()`. Do NOT change `tauri.conf.json` to `devtools: true` in a release build.

---

## OTHER STANDING RULES

- **No mock/fake data** in production code. `mockTauriIPC` in `e2e/` is IPC bridge infrastructure only.
- **Zero Rust warnings** before any commit. Run `cargo fix` then handle remainder manually.
- **SQLx migrations are immutable.** Never edit a `.sql` file after it has been applied.
- **Keys are isolated in `keys.db`** (separate from `more_ai.db`). `key_store.rs` uses its own pool.
- **Windows PasswordVault bypassed** — use AES-256-GCM SQLite on Windows (`#[cfg(windows)] return false` in `try_store_in_vault`).
- **Pre-authorized to make all edits** without asking permission first.
