# Enterprise Security Review

Last updated: June 21, 2026

This review is the release-facing security posture summary for More AI by Trier OS. It ties the threat model, AV/EDR guide, runtime manifest, database health report, redacted diagnostics, and fallback criteria into one buyer/admin-readable artifact.

## Review Evidence

- `docs/SECURITY_THREAT_MODEL.md`
- `docs/ENTERPRISE_AV_EDR_AND_NETWORK_GUIDE.md`
- `docs/AV_EDR_RECOVERY_RUNBOOKS.md`
- `docs/DUGBEE_REQUEST_STATE_MACHINE.md`
- `docs/FALLBACK_ACCEPTANCE_CRITERIA.md`
- `docs/SUPPLY_CHAIN_REVIEW.md`
- Static source review for process launches, HTTP clients, sidecar binding/auth, database health, and secret scanning surfaces.

## Priority Model

Findings are prioritized by exploitability and user impact:

| Priority | Meaning | Release action |
|---|---|---|
| P0 | Could expose API keys, silently lose keys, launch high-risk OS tools without consent, or make release validation misleading. | Must be mitigated or explicitly blocked before release. |
| P1 | Could break DugBee/provider reliability, trigger AV/EDR, leak operational metadata, or block enterprise deployment. | Must have clear controls, fallback, and documentation before release. |
| P2 | Improves reviewability, observability, supply-chain readiness, or admin confidence. | Must be documented with follow-up owner if not fully automated. |

## Tauri Command Audit

| Surface | Main risks | Current controls | Residual risk |
|---|---|---|---|
| API keys | Raw key logging, raw key return to React, DPAPI/key DB failure | Keys are isolated in `keys.db`; React receives hints/health, not key material; verify-after-write decrypts saved rows; redacted diagnostics exclude raw keys. | Full release static secret scan must pass before signing. |
| Database commands | Corruption, readonly/WAL blockage, recovery DB confusion | Database Health reports primary files, WAL/SHM, recovery DBs, write probes, and key-store state; empty recovery after previous key rows is warned. | Clean-machine and Bitdefender passes remain manual evidence gates. |
| DugBee OS launch | Shell/admin/remote tool launch, AV/EDR alerting | Backend blocks known high-risk shell/admin/remote targets; frontend risk categories and confirmation copy identify EDR-visible launches; Safe Mode disables OS launching. | Non-Windows `open`/`xdg-open` paths rely on OS URL/file association policy and are documented for EDR review. |
| Process launch commands | Misuse of command runners, shell injection, broad task/process scans | Release-critical DugBee launch path is gated; sidecar launches use dedicated modules; invariant scanner flags raw shell execution patterns; command-capable agent features remain permission-governed surfaces. | Any future command-capable feature needs the same command-safety review before release. |
| File/path commands | Path traversal, broad filesystem access, unsafe opener targets | Tauri FS scope is `$HOME/**`; database paths resolve through app-data APIs; launcher/openers are scoped to user-triggered actions. | Commands that open user paths should keep canonicalization and scope grants visible in review. |
| Provider/network commands | SSRF, over-broad endpoint use, leaked auth headers | Catalog providers use known HTTPS endpoints and stable key refs; custom providers are user-entered; scan failures do not delete keys; Safe Mode blocks external scans. | Custom endpoint SSRF review remains a required enterprise policy review. |

## External HTTP Client Audit

| Requirement | Status |
|---|---|
| HTTPS for external providers | Provider catalog, DugBee live domains, model/provider APIs, social APIs, and most downloads use HTTPS. Local-only runtimes use `http://127.0.0.1` or localhost by design. |
| Plain HTTP external calls | Static invariant covers non-localhost plain HTTP. DugBee IP geolocation over `http://ip-api.com` has been removed from the active path. |
| Timeouts | Provider scans, sidecar probes, DugBee live context, runtime downloads, and most adapters use explicit timeouts. |
| User-Agent | OpenStreetMap/Nominatim has a More AI contact-aware User-Agent. Download clients that require User-Agent identify More AI. |
| Redirects | Large download flows document redirects/CDN behavior where used. Provider API calls use direct endpoints. |
| Redacted errors | User-facing paths classify 10013, DNS, TLS, timeout, auth, and rate-limit failures without echoing API keys. Diagnostic export excludes raw prompts and secrets. |

## Sidecar Server Audit

| Requirement | Status |
|---|---|
| Bind address | Active sidecars bind to `127.0.0.1` by default. Music accepts an explicit host argument but defaults to `127.0.0.1`; LAN binding is not the release default. |
| Auth token | Active sidecars use `X-More-AI-Token` session auth middleware or Rust `auth_client` for calls. |
| CORS | Browser-facing sidecars restrict CORS to Tauri/local origins. Non-browser sidecars rely on token auth and localhost binding. |
| Request size limits | Heavy media/model routes remain the main review area; user-triggered workflows and local binding reduce remote exposure. |
| Log redaction | Sidecars should log status, engine, and health details, not raw API keys. Bee TTS diagnostics expose engine/storage status only. |
| Shutdown behavior | Rust launchers stop managed sidecars through dedicated process management paths; no user prompt or key material is required for shutdown. |

## Database And Privacy Classification

| File | Classification | Recovery posture |
|---|---|---|
| `keys.db` | Secret-bearing encrypted key store | Isolated pool, verify-after-write, key-store health, sentinel, quarantine warning, recovery wording. |
| `more_ai.db` | Local app registry, chats, model/provider metadata | Main app DB with migrations, health probes, WAL/SHM inspection, recovery reporting. |
| `memory.db` | Local memory/conversation context | App-owned pool, included in health and privacy review. |
| `model_scores.db` | Run logs, summaries, audit events | Dedicated DB, hash-chain checkpoints, included in health report. |
| `provenance.db` | Code provenance and revision diffs | Dedicated DB, hash-chain checkpoints, included in health report. |

WAL/SHM sidecars are expected. AV/EDR should trust the app-data DB folder rather than quarantine SQLite sidecars. Redacted diagnostics do not read raw key values.

## Mock/Fake Data Review

Production paths must not depend on mock provider success. Test fixtures and scripts may use `mock`, `fake`, or fixture data when isolated under tests, e2e, or development tooling. Known preserved stubs, such as WorkflowCoach, remain disabled from UI until designed for production. The internal `test_adapter` remains available for isolated tests and compatibility but is not offered as a selectable Add Model provider in the production UI.

## Secret Scanning Coverage

Current controls:

- `commands/secrets.rs` scans text/files for AWS keys, generic API-key assignments, and private key blocks.
- Invariant scanning includes hardcoded secret checks and plain-HTTP checks.
- Redacted enterprise diagnostics explicitly excludes raw API keys, private prompts, chat transcripts, local document contents, and environment secrets.
- `npm run test:enterprise-secret-redaction` scans source, docs, scripts, startup/log/test-result roots, and any extra paths passed through `MOREAI_SECRET_SCAN_ROOTS`.

Release evidence should include scans over:

- Source files.
- Startup reports and frontend startup JSON.
- App logs collected for release validation.
- Exported enterprise diagnostic bundles.

## Dependency And Supply Chain Review

Current controls:

- `docs/SUPPLY_CHAIN_REVIEW.md` defines npm, Cargo, Python wheelhouse, runtime manifest, license, and SBOM evidence expectations.
- `src-tauri/resources/dependency_manifest.json` lists bundled, managed, guided, and inventory-only runtime dependencies with ownership and license notes.
- `docs/RELEASE_BUILD_PROCESS.md` requires release builds through `scripts/build-release.ps1`, not direct Tauri builds.
- `docs/OFFLINE_INSTALLER_EXPORT_SPEC.md` defines offline export expectations for runtimes, model weights, voice assets, media tools, and manifests.
- The installer must remain self-contained for Python runtime and packages except model weights and approved CUDA replacement.

Release evidence still needed before signing:

- npm lockfile review.
- Cargo dependency/license review.
- Python wheelhouse/license review.
- SBOM artifact for app, Rust, npm, and Python runtime layers.

## Release Decision

The security posture is enterprise-reviewable when:

- P0 controls are implemented and visible in UI or diagnostics.
- P1 controls have fallback messages and admin documentation.
- Verification gates in `Enterprise Hardening Task List.md` are checked with actual evidence, not intention.
- Remaining P2 items have an owner, artifact, or runbook.
