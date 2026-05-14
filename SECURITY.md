# Security Policy — More AI by Trier OS

*Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.*

---

## Reporting a Vulnerability

**DO NOT OPEN A PUBLIC ISSUE FOR A SECURITY VULNERABILITY.**

More AI by Trier OS handles API keys for commercial AI services and potentially sensitive
IP in the form of prompts, code, and session history. A disclosed vulnerability could expose
keys, session data, or bridge agent endpoints on remote machines.

To report a vulnerability:
1. Open a **GitHub Security Advisory** (Security tab → Advisories → Report a vulnerability) on the repository
2. Provide: steps to reproduce, file path of the vulnerability, and a suggested mitigation
3. Response SLA: acknowledgement within 48 hours, patch or workaround within 14 days

The security architecture constraints (API key isolation, bridge agent transport rules, CSP policy) are formally documented in [MoreAI Governance.md](MoreAI%20Governance.md) as invariants AI-1, AI-6, and SEC-1 through SEC-25.

---

## Security Architecture Overview

More AI by Trier OS is a local-first desktop application. Its security model is fundamentally
different from a web application or SaaS product:

- There is no server to compromise — the app runs entirely on the user's machine
- There is no multi-tenant boundary — each install is single-user
- The primary threat surfaces are: API key storage, network requests to AI providers,
  and the bridge agent when deployed to remote machines

### Threat Model

- **Trusted:** Local user operating system, OS credential vault (Windows Credential Manager, Keychain, Secret Service)
- **Semi-trusted:** LAN-based bridge nodes (protected via HTTPS, pinning, and Bearer tokens)
- **Untrusted:** External APIs (OpenAI, Anthropic), all remote network traffic, and raw model outputs

---

## API Key Security

### Storage

API keys are encrypted with AES-256-GCM and stored in SQLite on all platforms.
On macOS and Linux the OS credential vault is additionally used where available.
On Windows, the system credential vault is intentionally bypassed — credentials
written to the Windows Credential Manager do not survive process exit reliably,
so AES-256-GCM SQLite is the sole storage mechanism on that platform.

| Property | Implementation |
|---|---|
| **Windows** | AES-256-GCM encrypted SQLite (vault bypassed — see note) |
| **macOS** | Keychain Services (primary); AES-256-GCM SQLite fallback |
| **Linux** | Secret Service API / libsecret (primary); AES-256-GCM SQLite fallback |
| Encryption | AES-256-GCM with per-installation key |
| SQLite column | `api_key_ref` — stores encrypted ciphertext only, never plaintext |
| React access | NEVER — keys are resolved in Rust only |
| Tauri events | Keys are NEVER included in any emitted event payload |
| Logging | Keys are NEVER written to any log file |

> **Windows note:** The Windows Credential Manager (`keyring` crate) does not persist
> credentials between process restarts in this app's process isolation model. The
> `try_store_in_vault` function returns `false` on Windows unconditionally, routing all
> storage through AES-256-GCM SQLite, which is fully durable and equally secure.

### Rules

- **SEC-1:** API keys must never be serialized into a Tauri event payload
- **SEC-2:** API keys must never appear in React state, props, or context
- **SEC-3:** API keys must never be logged at any log level
- **SEC-4:** The `api_key_ref` in the models table is a reference ID only — never the key itself
- **SEC-5:** The decrypted key exists in memory only for the duration of the HTTP request
  and is dropped immediately after. It is never stored in an `Arc`, `Mutex`, or long-lived state.
- **SEC-18:** API secrets are stored encrypted at rest. On Windows this is AES-256-GCM SQLite.
  On macOS/Linux the OS credential vault is preferred with AES-256-GCM SQLite as fallback.
  The rest of the codebase never knows or cares which backend is active.

  ```
  Key storage resolution order (runtime):
    Windows   →  AES-256-GCM encrypted SQLite (always)
    macOS     →  1. Keychain Services  2. AES-256-GCM SQLite
    Linux     →  1. Secret Service (libsecret)  2. AES-256-GCM SQLite
  ```

  Rust crate: `keyring` (cross-platform abstraction) with `aes-gcm` as the
  encryption stack. Windows vault path disabled via `#[cfg(windows)]` guard.

- **SEC-19:** Sensitive data (API keys, decrypted secrets) must be zeroized in memory
  after use where feasible (e.g., using the `zeroize` crate) to prevent memory scraping and crash dump leakage.

---

## Network Security

### Outbound Requests

All outbound network requests are made from the Rust backend, never from React.

| Provider | Protocol | Certificate Validation |
|---|---|---|
| OpenAI | HTTPS | System CA bundle — enforced, no bypass |
| Anthropic | HTTPS | System CA bundle — enforced, no bypass |
| Google (Gemini) | HTTPS | System CA bundle — enforced, no bypass |
| Ollama (local) | HTTP | Localhost only — no certificate required |
| Bridge Agent | HTTPS | Self-signed cert with pinned fingerprint |

**SEC-6:** Certificate validation must never be disabled with `danger_accept_invalid_certs` or
equivalent flags in production builds. Localhost (`127.0.0.1`, `::1`) is the only exception.

### Bridge Agent Transport

The bridge agent (P4) exposes an OpenAI-compatible HTTP endpoint on remote machines.

| Property | Implementation |
|---|---|
| Protocol | HTTPS only — no plain HTTP on non-localhost |
| Certificate | Self-signed cert generated on first run, fingerprint pinned in registry |
| Authentication | API key required on every request (Bearer token) |
| Data persistence | None — bridge is a pure relay, no data written to disk |
| Allowed origins | Configured by the bridge operator — deny-by-default |
| External Access | **NAT traversal, STUN/TURN, and public relays are strictly prohibited** |

**SEC-7:** The bridge agent must reject any request without a valid API key with HTTP 401.
**SEC-8:** The bridge agent must log all requests with: timestamp, source IP, model requested,
token count. It must never log the content of prompts or responses.
**SEC-20:** Bridge requests may optionally include timestamp + nonce headers. Future versions may enforce replay protection via request signing to prevent token reuse from sniffed LAN traffic.
**SEC-21:** Bridge agents strictly enforce: per-IP rate limiting, token usage caps, and request size limits to prevent abuse, denial-of-service, and cost exhaustion.

---

## Prompt and Session Data

### Local Storage

| Data | Location | Encryption |
|---|---|---|
| Sessions (prompts + responses) | SQLite in app data dir | At rest via OS full-disk encryption (user responsibility) |
| Model responses | SQLite in app data dir | At rest via OS full-disk encryption |
| Attachments / file context | In-memory only during session | Never persisted to disk |

**SEC-9:** Prompt content and AI responses are stored in plaintext in SQLite. Users who
require encryption at rest should enable OS-level full-disk encryption (BitLocker, FileVault).
A future version may add application-layer encryption for session content.

**SEC-10:** The IDE Mode context injection (file content sent as prompt context) sends that
file content to the enabled AI providers. Users are responsible for not sending sensitive or
confidential content to cloud AI providers. Local-only mode (Ollama, bridge agent) avoids
this risk entirely.

**SEC-22:** Any process with OS-level access to the user's account can read the SQLite database.
Users operating in shared or untrusted environments should enable full-disk encryption
and OS-level account protections.

---

## Tauri Security Configuration

The Tauri security configuration in `tauri.conf.json` must include:

```json
{
  "security": {
    "csp": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'",
    "dangerousDisableAssetCspModification": false,
    "freezePrototype": true,
    "pattern": {
      "use": "isolation"
    }
  }
}
```

**SEC-11:** The CSP must never include `unsafe-eval`. No `eval()` usage is permitted.
**SEC-12:** Tauri isolation mode must remain enabled — it prevents the WebView from
accessing Tauri internals directly and forces all backend calls through the command API.
**SEC-13:** The `allowlist` / capabilities must be minimal — grant only the permissions
the app actually uses. Do not use wildcard capability grants.

---

## Tauri Capabilities (Principle of Least Privilege)

Only these capabilities are required for V1:

| Capability | Reason |
|---|---|
| `core:app:default` | App metadata |
| `core:event:default` | Tauri event system (streaming) |
| `core:window:default` | Window management |
| `core:path:default` | Resolving app data directory |
| `shell:open` (limited) | Open external links in browser — specific URLs only |

**SEC-14:** HTTP capabilities must not be granted to the WebView. All network calls are
made from Rust via `reqwest`. The WebView has no direct network access.

---

## Environment Variables

| Variable | Required | Purpose |
|---|---|---|
| `ENCRYPTION_KEY_SEED` | Yes (prod) | Seed for API key encryption derivation. Must be 32+ random bytes. App will not start without it. |
| `BRIDGE_AGENT_KEY` | Bridge only | API key for the bridge agent service. Must be 32+ random characters. |
| `NODE_ENV` | Build | Set to `production` in production builds. Suppresses debug tooling. |

**SEC-15:** `.env` files must never be committed to version control.
The `.gitignore` must include: `.env`, `*.env`, `*.db`, `*.key`

---

## Input Validation

**SEC-16:** All user input that flows into a SQL query must use parameterized queries via
`sqlx`'s bind parameter API. Never use string interpolation to construct SQL.

```rust
// Correct
sqlx::query!("SELECT * FROM models WHERE id = ?", model_id)

// Wrong — SQL injection risk
let query = format!("SELECT * FROM models WHERE id = '{}'", model_id);
```

**SEC-17:** Model endpoint URLs must be validated before use:
- Must be a valid URL (parseable by `url::Url`)
- For non-localhost URLs, must use HTTPS scheme
- Must not be a private/internal IP range when running in production mode
  (exception: bridge agents on trusted LAN, explicitly approved by user)

---

## Supply Chain & Binary Security

**SEC-23:** Dependencies must be regularly audited for vulnerabilities using:
- `cargo audit` (Rust)
- `npm audit` (Node)
Production builds must not include known critical vulnerabilities.

**SEC-24:** Release builds should be signed (code signing) where supported.
Future versions may include checksum verification for distributed binaries to detect trojanized desktop apps or bridge binaries.

---

## Audit Logging

**SEC-25:** Audit logs contain metadata only and should not persist sensitive data.
Retention policy is user-controlled; logs should be rotated or purged periodically.

---

## Production Build Hardening

Before shipping any release build:

| Item | Check |
|---|---|
| Debug logging disabled | No sensitive data logged in release build |
| DevTools disabled | Tauri devtools must be disabled in production |
| CSP enforced | Content Security Policy active and tested |
| No `unsafe-eval` | Verified via CSP report |
| API keys tested | Encrypted storage round-trip verified |
| Certificate validation | Confirmed active on all HTTPS endpoints |
| `.env` not bundled | Verified `.env` excluded from build artifacts |
| Bridge agent key rotation | Document process for rotating bridge API keys |

---

## Supported Versions

| Version | Supported |
|---|---|
| Latest release | ✅ |
| Previous minor | ✅ |
| Older releases | ❌ |

---

*More AI by Trier OS — Security Policy*
*Maintained by Doug Trier*
