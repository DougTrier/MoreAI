---
trier_os_pack:        2026.05.06
file:                 PRIVACY.md
version:              1.0.0
issued_by:            Trier OS Governance — Doug Trier
issued_at:            2026-05-06T00:00:00Z
required_for_trust:   high
optional_for_trust:   medium
---

# PRIVACY — Universal Trier OS Privacy Posture

This is the strongest invariant in the Trier OS pack. It defines what users can rely on regarding their data, regardless of which Trier OS product they're using.

## 1. The local-first invariant

**Every Trier OS application MUST function fully with zero internet access.** Cloud APIs are optional add-ons. A user with no network connectivity gets the full local feature set.

This is not a marketing promise — it is an architectural constraint:

- Core features must run against local models, local storage, local compute
- Cloud features (where they exist) are explicitly labeled as such in the UI
- An "Offline Mode" toggle in Settings disables all outbound network access while keeping local features functional
- Failed network calls degrade gracefully; they do not break the application

## 2. Data residency

- User data **MUST** stay on the user's device unless the user takes an explicit action that ships it elsewhere
- Action labels in the UI describing such actions **MUST** be unambiguous: "Send to OpenAI", "Upload to S3", "Share via P2P" — not "Process this" or "Save to cloud"
- Data sent to a cloud provider **MUST** be visible to the user before send (preview pane or audit log)
- If a feature requires uploading user data to function at all, that feature **MUST** be opt-in per session

## 3. Telemetry

- Telemetry is **opt-in only**. Never opt-out.
- The opt-in flow **MUST** display the exact payload that would be sent
- Each telemetry event has a publicly documented schema in `governance/telemetry_schema.json`
- Telemetry payloads **MUST NOT** contain:
  - User prompts, file contents, or generated outputs
  - API keys, OAuth tokens, or any secret material
  - Identifiable system info beyond OS family + app version (no MAC addresses, no usernames, no precise install paths)
- A user can revoke telemetry consent at any time; revocation takes effect on the next event firing

## 4. PII minimization

- Collect only what is needed for the feature to function
- Where aggregate data suffices, prefer aggregate over individual
- Where pseudonymous data suffices, prefer pseudonymous over identifying
- Logs that may incidentally contain PII (file paths, prompts) are stored locally only; never in cloud telemetry

## 5. Right to inspect, export, and delete

Every user **MUST** be able to, from inside the application:

- **Inspect**: see all data the application has stored about them, including conversation history, configurations, audit logs, telemetry queue
- **Export**: download all of the above as a portable archive (JSON or SQLite, plus binary attachments)
- **Delete**: erase all of the above with a single confirmed action

The "delete" action is irreversible and the application warns clearly. Backups for crash recovery (if any) **MUST** also be deleted by this action.

## 6. Third-party data flows

For every cloud provider the application can call:

- A row in `governance/THIRD_PARTY_DATA_FLOWS.json` documents:
  - Provider name + URL
  - What data the provider receives (prompts, images, voice, etc.)
  - What data the provider returns
  - Provider's privacy policy URL
  - Provider's data retention policy
- The application surfaces this information in Settings → Privacy → Third-party providers
- Adding a new cloud provider requires updating this file in the same PR

## 7. Children's data

- Trier OS products are not intended for users under 13
- If a product specifically targets children (e.g. educational tools), it **MUST** comply with COPPA (US), GDPR-K (EU), and equivalent regional rules; that compliance is documented in a project-level supplement

## 8. Encryption at rest

- API keys, OAuth tokens, and similar secrets: Windows DPAPI user-bound envelopes or OS vault with encrypted fallback (per SECURITY.md §2)
- User conversation content, project files: relies on the user's OS-level disk encryption (FileVault, BitLocker, LUKS); the application does not add a second encryption layer for general user data, as that creates a worse UX (lost master password = lost data) without meaningful additional security
- Optional: per-user passphrase-protected vault for explicitly-marked sensitive content (project-level feature, off by default)

## 9. Encryption in transit

- All cloud API calls use TLS with verified certificates (SECURITY.md §3)
- Local IPC (Tauri events, internal Unix sockets) does not require TLS as it never crosses the device boundary
- Bridge agent or P2P features that DO cross the device boundary use authenticated channels (pinned certs or pre-shared secrets)

## 10. Surveillance posture

- The application **MUST NOT**:
  - Listen to the microphone without explicit per-session consent
  - Watch the screen / take screenshots without explicit per-action consent
  - Read the clipboard except in response to a user paste action
  - Track keystrokes outside the application's own input fields
- These prohibitions hold even if a feature could be made better with such access. The trust posture is non-negotiable.

## 11. Government and legal requests

- The application maintainer **MUST NOT** ship a backdoor that bypasses encryption at the request of any party (government, law enforcement, advertiser)
- The maintainer cannot honor a legal request for data the maintainer does not have. By keeping data on the user's device, the maintainer maintains this property by design.
- If a maintainer receives a legal request, they may comply only with what they actually possess (typically: account information from purchases, if any). They publish a transparency report annually documenting the count and nature of requests received and how each was handled.

## 12. Cross-pack interaction

- This file's invariants take precedence over other pack files when they conflict
- A feature that violates PRIVACY but provides better STANDARDS compliance is rejected
- A user opt-out of PRIVACY.md is impossible — privacy floor is non-negotiable. The user can opt in to less-private features (cloud APIs, telemetry, etc.) but cannot opt out of the floor.
