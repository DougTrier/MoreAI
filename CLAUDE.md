# CLAUDE.md — More AI by Trier OS
## Project-level rules for Claude Code. Read this every session.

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

## OTHER STANDING RULES

- **No mock/fake data** in production code. `mockTauriIPC` in `e2e/` is IPC bridge infrastructure only.
- **Zero Rust warnings** before any commit. Run `cargo fix` then handle remainder manually.
- **SQLx migrations are immutable.** Never edit a `.sql` file after it has been applied.
- **Keys are isolated in `keys.db`** (separate from `more_ai.db`). `key_store.rs` uses its own pool.
- **Windows PasswordVault bypassed** — use AES-256-GCM SQLite on Windows (`#[cfg(windows)] return false` in `try_store_in_vault`).
- **Pre-authorized to make all edits** without asking permission first.
