# Enterprise AV, EDR, And Network Guide

Last updated: June 21, 2026

This guide documents the enterprise security posture needed for More AI release validation. It is intentionally operational: it names the local files, processes, and network domains that can be reviewed or allowlisted without exposing API keys, prompts, or private workspace data.

## Local Trust Entries

Allow or monitor these as first-class More AI components:

| Component | Path or identity | Reason |
|---|---|---|
| Installed app | `MoreAI.exe` from the installed application directory | Tauri shell, IPC host, local orchestration, and UI startup. |
| App data databases | `%APPDATA%\com.trier.moreai\*.db`, `*.db-wal`, `*.db-shm`, `*.live-recovery.db`, `keys.meta` | SQLite state, encrypted key refs, live recovery, and redacted key-store sentinel. |
| Extracted Python runtime | `%USERPROFILE%\.more_ai\python_embed\` | Bundled Python 3.11 runtime extracted from the installer on first use. |
| Python sidecars | Python processes launched from the extracted runtime | Local feature servers bound to `127.0.0.1` only. |
| Local model runtimes | Ollama, BitNet/llama.cpp, and selected local runners when configured | Local inference and model discovery. |

Do not allowlist broad drive roots. Prefer the installed app directory, the app-data database directory, and the extracted runtime directory.

## Bitdefender Firewall Application Access

Bitdefender file exclusions and Bitdefender Firewall application access are separate controls. A file or folder can be excluded from antivirus scanning while outbound API traffic is still blocked by Bitdefender Firewall.

For production validation, confirm `MoreAI.exe` is allowed in Bitdefender Total Security > Protection > Firewall > Application access. For dev validation only, the debug executable at `G:\More AI by Trier OS\src-tauri\target\debug\MoreAI.exe`, `node.exe`, and `msedgewebview2.exe` may also need to be allowed because Tauri dev mode uses those processes.

If provider scanning reports Windows socket error 10013 or the UI says the network was blocked by Windows, firewall, antivirus, or EDR policy, check Bitdefender Application access before treating the API key as failed. A successful scan or provider-backed request after unblocking `MoreAI.exe` confirms the key store and provider path are still usable.

## In-App Setup Guide

Settings > Database Storage now includes an Enterprise AV / EDR Setup card for admins and support. It summarizes the required trust entries, outbound-domain posture, quarantine recovery workflow, Safe Mode, unified health, and redacted diagnostic export.

Use that card during validation instead of copying raw paths into tickets by hand. It does not display API keys, raw prompts, local document contents, or environment secrets.

## Safe Mode

Safe Mode is available under Settings > DugBee. When enabled:

- External provider scans are blocked.
- DugBee provider-backed brain requests and external live-context requests are blocked.
- DugBee OS launching is blocked.
- Local chat, local diagnostics, local-only DugBee skills, and text responses remain available.

Safe Mode is intended for AV/EDR incident response, travel mode, and customer environments where outbound network traffic must be reviewed before use.

## Redacted Diagnostics

The Enterprise AV / EDR Setup card can export a redacted diagnostic bundle to the app-data diagnostics folder. The bundle includes:

- App name and version.
- Key-store health status, not raw keys.
- Database Health report, including DB/WAL/SHM/recovery file status.
- Support notes for common AV/EDR failures.

The bundle excludes raw API keys, prompts marked private, chat transcripts, local document contents, and environment secrets.

## Installer And Runtime Downloads

The release installer is expected to be self-contained for the app shell, embedded Python runtime, required Python packages, server scripts, and governance resources.

Allowed post-install downloads:

| Download class | Required? | Trigger |
|---|---:|---|
| AI model weights | Optional, feature-dependent | User chooses a model or Starter Pack download. |
| PyTorch CUDA replacement | Optional | NVIDIA GPU onboarding when the user chooses GPU acceleration. CPU torch remains bundled. |
| P2P Nostr relay traffic | Optional | User enables P2P Collaborate or peer discovery. |

Production use must not require `pip install`, package-index access, or Python installation after setup.

## Provider API Domains

Provider calls are user-triggered by saving a key, scanning models, testing connections, or sending a request through a configured provider. API keys are stored in `keys.db` and are not returned to React.

| Provider | Domains |
|---|---|
| OpenAI | `https://api.openai.com` |
| Anthropic | `https://api.anthropic.com` |
| Google Gemini OpenAI-compatible endpoint | `https://generativelanguage.googleapis.com` |
| DeepSeek | `https://api.deepseek.com` |
| xAI | `https://api.x.ai` |
| Groq | `https://api.groq.com` |
| Mistral | `https://api.mistral.ai` |
| OpenRouter | `https://openrouter.ai` |
| Custom providers | User-entered endpoint; validate separately. |

Provider scan failures must not delete or disable saved keys. Socket error 10013, DNS failure, TLS inspection failure, timeout, provider auth failure, and provider rate limit should be reported as scan/network states.

## DugBee External Domains

DugBee local questions, timers, spelling, math, app navigation, and database health answers do not require internet. The domains below are contacted only for live external context or web views.

| Capability | Domain | Required? | Trigger |
|---|---|---:|---|
| Current weather and forecast | `https://wttr.in` | Optional | User asks for weather/forecast with explicit or saved location. |
| Yesterday weather | `https://wttr.in` | Optional | User asks for historical weather with explicit or saved location. |
| Weather alerts | `https://api.weather.gov` | Optional, US only | User asks for alerts or background alert monitor runs with saved location. |
| Weather radar web view | `https://www.windy.com` | Optional | User asks for radar/weather map. |
| News headlines | `https://feeds.bbci.co.uk` | Optional | User asks DugBee for news headlines. |
| Distance/geocoding | `https://nominatim.openstreetmap.org` | Optional | User asks distance between explicit places. |

DugBee must not use plain HTTP IP geolocation. Saved location lives in the user AppData profile and can be cleared from Settings > My Profile.

## P2P Collaborate Domains

P2P peer discovery uses Nostr WebSocket relays for SDP signaling:

- `wss://relay.damus.io`
- `wss://nos.lol`
- `wss://relay.nostr.band`

P2P is optional and is non-functional without internet unless an enterprise provides a private relay path.

## AV And EDR Validation Notes

- Treat malformed command lines as release risk. Use `docs/AV_SAFE_VERIFICATION_RUNBOOK.md` for Codex-safe verification.
- If `keys.db` is unavailable, the app surfaces a key-store degraded warning and provider keys cannot be saved or read until the file/security issue is fixed.
- If `keys.live-recovery.db` is active but empty after a profile previously stored keys, More AI warns that security software may have quarantined or removed key files.
- DugBee blocks high-risk system tools such as command shells, Registry Editor, MMC management consoles, and Remote Desktop from backend launch.
- Database Health is redacted: it checks files, WAL/SHM sidecars, recovery files, process key-store state, and startup logs without reading raw key material.

## macOS And Linux Opener Posture

Windows is the release-critical AV/EDR target for the current installer. On macOS and Linux, app/file launch requests use the host opener (`open` on macOS, `xdg-open` on Linux) for user-triggered targets. Enterprise admins should treat those launches as OS-mediated handoff events:

- More AI should not wrap them through a shell.
- The target must remain user-triggered.
- EDR should monitor the opener handoff and the spawned target application.
- Shells, remote-access tools, admin consoles, and unknown executables should retain confirmation or blocking policy consistent with Windows.
