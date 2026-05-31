---
trier_os_pack:        2026.05.06
file:                 SECURITY.md
version:              1.0.0
issued_by:            Trier OS Governance — Doug Trier
issued_at:            2026-05-06T00:00:00Z
required_for_trust:   high
optional_for_trust:   medium
---

# SECURITY — Universal Trier OS Security Posture

This document defines the **minimum security posture** every Trier OS application enforces at runtime. Violations of these rules degrade the application's trust posture and surface visibly to the user.

## 1. Threat model

Every Trier OS application defends against:

- **Credential theft** — API keys, OAuth tokens, signing keys
- **Code injection** — untrusted input reaching `eval`, shell exec, SQL builders
- **Path traversal** — user-provided paths escaping the app's data directory
- **Exfiltration** — sensitive data leaving the device without explicit user consent
- **Supply-chain compromise** — malicious dependency updates
- **Tamper** — modification of governance files, model weights, or audit logs

We do NOT defend against:

- Rooted devices / kernel-level attackers (out of scope for a userland app)
- Physical access to the device (encrypted-at-rest is the user's OS responsibility)

## 2. Key handling — non-negotiable

API keys, OAuth tokens, and any user secrets:

- **MUST** be encrypted at rest using platform-bound protection: Windows DPAPI user-bound envelopes, or AES-256-GCM fallback on platforms where the OS vault is unavailable
- **MUST** be stored in the OS credential vault when reliable (Keychain on macOS, Secret Service on Linux, etc.); Windows uses DPAPI user-bound envelopes in isolated SQLite because its desktop vault path is unreliable for this application
- **MUST NOT** appear in any log output, stack trace, error message, or telemetry payload at any verbosity level
- **MUST NOT** be transmitted over plaintext HTTP under any circumstance
- **MUST** be decrypted only into ephemeral memory bound to a single use; long-lived in-memory key caches are forbidden
- The `key_hint` displayed in UIs **MUST** show at most the last 4 characters of the key

## 3. Network rules

- All cloud API calls **MUST** use TLS with verified certificates
- Certificate pinning is required for high-trust providers (default: disabled, opt-in per provider in app config)
- All outbound network access **MUST** be initiated by an explicit user action or a clearly-labeled background process; silent network calls are forbidden
- A user-controlled "Offline Mode" toggle **MUST** disable all outbound network access while keeping local features functional

## 4. Input validation

- All external string input (user prompts, file paths, URLs, API responses) **MUST** be sanitized before use in:
  - Shell commands (use parameterized exec, never string concatenation)
  - SQL queries (use parameterized binds, never string interpolation)
  - File paths (canonicalize and verify against the app data directory; reject `..` traversal)
  - HTML rendering (escape; never use `dangerouslySetInnerHTML` with untrusted input)
  - URL fetches (allowlist or explicit user confirmation for arbitrary domains)

## 5. Audit logging

Every privileged operation **MUST** emit an audit log entry containing:

- ISO-8601 timestamp
- Actor (`user`, `app:boot`, `worker:name`, etc.)
- Operation (`key_stored`, `model_called`, `governance_modified`, etc.)
- Result (`success`, `failed`, with reason)
- Optional structured detail (never raw secrets)

Audit log entries **MUST** be append-only with a SHA-256 hash chain. Verifying the chain is a built-in command available to the user at any time.

## 6. Dependency policy

- Direct runtime dependencies **MUST** be reviewed before introduction (justification in commit body)
- A weekly automated security audit **MUST** run (`cargo audit`, `npm audit`, equivalent)
- Vulnerabilities with CVSS ≥ 7.0 **MUST** be patched within 7 days, with the build blocked from release until resolved
- Vulnerabilities with CVSS ≥ 4.0 **SHOULD** be patched within 30 days
- Pinned exact versions in lockfiles are required; semver ranges in lockfiles are forbidden

## 7. Vulnerability disclosure

A `SECURITY.md` at the repository root (or a linked file) **MUST** document:

- A private email address for security reports (e.g. `security@<org>.com`)
- Expected response time (default: 72 hours)
- Disclosure timeline (default: 90 days from report to public disclosure unless mutually agreed otherwise)
- A safe-harbor clause for good-faith researchers

## 8. Fall-back behavior on violation

When this file's invariants are violated (detected at runtime):

- Attempting to log a raw key → silently scrub and emit `audit.governance.key_redacted`
- Detecting plaintext HTTP for an API call → block the call; surface error to user with `SEC-3 violation`
- Detecting path traversal → reject the path; emit `audit.security.path_traversal_blocked`

## 9. Non-applicability

These rules apply to the application code under the project's control. They do NOT apply to:

- Models the user explicitly downloads (those have their own licenses + behaviors)
- User-authored scripts the user runs from within the app
- Third-party plugins the user installs (those have their own posture)

The application clearly distinguishes "we built this" from "you ran this" in any audit context.
