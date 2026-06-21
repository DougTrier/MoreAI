# More AI Security Threat Model

Last updated: June 21, 2026

## Scope

This threat model covers the release-critical trust boundaries for More AI by Trier OS:

- React/WebView frontend
- Tauri IPC commands
- Rust backend
- Python sidecar services
- SQLite databases
- API providers and local model runtimes
- DugBee live context and OS actions
- Browser/WebView features
- Installer and app-data recovery behavior

## Primary Assets

| Asset | Location | Protection goal |
|---|---|---|
| API keys | `keys.db`, OS vault marker where applicable, process memory during use | Never log, never return to React, verify after write, expose only hints. |
| User prompts and chats | `more_ai.db`, `memory.db`, transcript stores | Keep local unless user explicitly sends to a provider, peer, bridge, or web action. |
| Model registry and provider metadata | `more_ai.db` | Prevent stale/offline state from deleting keys or hiding usable routes. |
| Audit/provenance records | `model_scores.db`, `provenance.db` | Preserve integrity and recovery visibility. |
| Workspace files | User-selected folders under Tauri FS scope | Do not expand broad filesystem scope; validate paths in IPC commands. |
| Local runtimes | app resources, `%USERPROFILE%\.more_ai\python_embed`, managed sidecars | Bind to localhost, authenticate sidecars where implemented, document runtime downloads. |

## Trust Boundaries

| Boundary | Main risks | Current controls |
|---|---|---|
| React to Tauri IPC | Secret exposure, unsafe command parameters, confused UI states | Tauri command allowlist, key refs instead of raw keys, key-store health command, Add Model save/scan separation. |
| Rust backend to SQLite | Corruption, readonly/WAL failures, quarantined DB files | Write-probed DB open, live recovery DBs, Database Health report, key-store sentinel warning. |
| Rust backend to provider APIs | SSRF, leaked keys, broad outbound bursts | Provider endpoints are curated for catalog flows; custom endpoints require user entry; scan errors are separated; model health checks are bounded. |
| DugBee to OS launcher | AV/EDR false positives, shell/admin tool launch, remote access launch | No cmd/PowerShell wrapper; backend blocks shells, Registry Editor, MMC consoles, and Remote Desktop; frontend refuses blocked targets. |
| DugBee to live context | Privacy leakage, plain HTTP, implicit location | No IP geolocation; saved profile or explicit place is required; DugBee domains are documented. |
| WebView/browser | Untrusted pages, local service probing, CSP tradeoffs | Browser actions are separate from key storage; CSP tradeoffs are documented in AGENTS.md. |
| Python sidecars | Local service exposure, unauthenticated calls, package drift | Release installer bundles Python runtime and packages; servers should bind to `127.0.0.1`; sidecar auth and CORS remain review items. |

## Accepted Tradeoffs

- Monaco requires `unsafe-eval` unless replaced with an eval-free editor.
- `connect-src http://127.0.0.1:*` is intentional so the WebView can reach managed local runtimes.
- Tauri filesystem scope is limited to `$HOME/**`; folders outside home should use runtime scope grants instead of broad drive globs.
- Large AI model weights are downloaded after install by explicit user action unless an offline export includes them.

## Release-Blocking Threats

| Threat | Status |
|---|---|
| API key save appears failed because provider scan was blocked | Mitigated by separate save and scan state. |
| API key write succeeds but encrypted row cannot be decrypted | Mitigated by verify-after-write. |
| `keys.db` is quarantined or replaced by an empty recovery DB | Mitigated by key-store sentinel warning and visible key-store health. |
| DugBee uses IP geolocation over plain HTTP | Mitigated by removing the IP lookup and adding a plain-HTTP invariant. |
| DugBee launches high-risk Windows tools | Mitigated by backend block and frontend refusal for known high-risk aliases. |
| Provider health checks create outbound bursts | Mitigated by bounded health-check concurrency. |

## Remaining Review Items

- Formal audit findings, prioritization rules, and residual risks are tracked in `docs/ENTERPRISE_SECURITY_REVIEW.md`.
- Product-surface fallback acceptance criteria are tracked in `docs/FALLBACK_ACCEPTANCE_CRITERIA.md`.
- Human Windows/Bitdefender pass remains required for key save, provider scan, DugBee live context, TTS, and installer behavior.
- Clean-machine offline install and SBOM/license evidence remain release verification gates before signing.
